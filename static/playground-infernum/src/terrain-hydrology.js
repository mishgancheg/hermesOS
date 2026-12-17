"use strict";

const TerrainHydrology = (() => {
  const {hash,clamp,smooth,mix,height,protectedDistance}=TerrainGeography;
  const REGION=72;
  const HALF=32;
  const STEP=2;
  const INFLUENCE=43;
  const cache=new Map();
  const directions=[[-1,-1],[0,-1],[1,-1],[-1,0],[1,0],[-1,1],[0,1],[1,1]];
  const key=(x,y)=>`${x},${y}`;

  class PriorityQueue {
    constructor() {this.items=[]}
    push(item) {
      const {items}=this;
      let index=items.length;
      items.push(item);
      while (index) {
        const parent=(index-1)>>1;
        if (items[parent].score<=item.score) break;
        items[index]=items[parent];index=parent;
      }
      items[index]=item;
    }
    pop() {
      const {items}=this;
      const first=items[0],last=items.pop();
      if (!items.length) return first;
      let index=0;
      while (index*2+1<items.length) {
        let next=index*2+1;
        if (next+1<items.length&&items[next+1].score<items[next].score) next++;
        if (items[next].score>=last.score) break;
        items[index]=items[next];index=next;
      }
      items[index]=last;
      return first;
    }
  }

  function makeGrid(world,cx,cy) {
    const grid=new Map();
    for (let y=cy-HALF;y<=cy+HALF;y+=STEP) for (let x=cx-HALF;x<=cx+HALF;x+=STEP) {
      if (protectedDistance(world,x,y)<world.protectedRadius+5) continue;
      grid.set(key(x,y),{id:key(x,y),x,y,raw:height(world,x,y),level:Infinity,score:Infinity,down:null});
    }
    return grid;
  }

  function nearby(grid,x,y,radius,rate) {
    return [...grid.values()].filter((item)=>Math.hypot(item.x-x,item.y-y)<=radius)
      .sort((a,b)=>rate(b,Math.hypot(b.x-x,b.y-y))-rate(a,Math.hypot(a.x-x,a.y-y)));
  }

  // Priority-flood from a selected terminal depression. The downstream pointer
  // is fixed when a cell is settled. A distance tie-breaker keeps filled flats
  // draining along short paths without changing the continuous ground field.
  function priorityFlood(grid,sink) {
    const queue=new PriorityQueue(),seen=new Set();
    sink.level=sink.raw;sink.score=sink.level;sink.span=0;
    queue.push({...sink});
    while (queue.items.length) {
      const {id}=queue.pop();
      if (seen.has(id)) continue;
      seen.add(id);
      const at=grid.get(id);
      for (const [dx,dy] of directions) {
        const other=grid.get(key(at.x+dx*STEP,at.y+dy*STEP));
        if (!other||seen.has(other.id)) continue;
        const span=at.span+Math.hypot(dx,dy)*STEP;
        const level=Math.max(other.raw,at.level+.002);
        const score=level+span*.07;
        if (score>=other.score) continue;
        Object.assign(other,{down:at,span,level,score});
        queue.push({...other});
      }
    }
  }

  function drain(source) {
    const channel=[];
    for (let cell=source;cell;cell=cell.down) channel.push(cell);
    return channel;
  }

  function surface(path,terminal){
    const amounts=new Map([[path.at(-1).id,terminal]]);
    for (let i=path.length-2;i>=0;i--) {
      const cell=path[i],down=amounts.get(path[i+1].id);
      // The level of the filled basin imposes a downstream gradient on flats;
      // the riverbed is carved under its independently modelled lava surface.
      amounts.set(cell.id,Math.max(down+.07,Math.min(cell.level,cell.raw+2.5)-1.4));
    }
    return amounts;
  }

  function profile(path,levels,flowAt,mandatory=new Set()) {
    const points=path.map((cell)=>{
      const flow=flowAt(cell);
      const width=2*(.53+.62*Math.sqrt(flow));
      return {id:cell.id,x:cell.x,y:cell.y,height:levels.get(cell.id),raw:cell.raw,flow,width};
    });
    const smoothPoints=[points[0]];
    for (let i=1;i<points.length-1;i++) {
      const point=points[i];
      if (mandatory.has(point.id)||points[i-1].height-point.height>=5||point.height-points[i+1].height>=5) {
        smoothPoints.push(point);continue;
      }
      for (const neighbor of [points[i-1],points[i+1]]) {
        smoothPoints.push({...point,x:mix(point.x,neighbor.x,.23),y:mix(point.y,neighbor.y,.23),
          height:mix(point.height,neighbor.height,.23),width:mix(point.width,neighbor.width,.23),flow:point.flow});
      }
    }
    smoothPoints.push(points.at(-1));
    return smoothPoints;
  }

  function lakeFeature(seed,id,sink) {
    const radius=3.7+hash(seed,sink.x,sink.y,89)*1.5;
    const polygon=Array.from({length:28},(_,index)=>{
      const angle=index*Math.PI/14;
      const r=radius*(.86+.25*hash(seed,sink.x+index,sink.y,94)+.13*Math.sin(angle*3+sink.x));
      return [sink.x+Math.cos(angle)*r*1.12,sink.y+Math.sin(angle)*r*.9];
    });
    return {id,x:sink.x,y:sink.y,height:sink.raw+1.6,radius,polygon,kind:"terminal-basin"};
  }

  function fallFeatures(river) {
    const falls=[];
    for (let i=1;i<river.points.length;i++) {
      const top=river.points[i-1],bottom=river.points[i];
      const drop=top.height-bottom.height;
      if (drop<5.4||top.raw-bottom.raw<4.2||falls.some((item)=>Math.hypot(item.top.x-top.x,item.top.y-top.y)<3.8)) continue;
      falls.push({id:`${river.id}/fall-${i}`,riverId:river.id,top,bottom,drop,width:top.width});
    }
    return falls;
  }

  function plan(world,rx,ry) {
    const ox=rx*REGION,oy=ry*REGION;
    const grid=makeGrid(world,ox,oy),seed=world.seed;
    const biasX=(hash(seed,rx,ry,78)-.5)*7,biasY=(hash(seed,rx,ry,79)-.5)*7;
    const sink=nearby(grid,ox-12+biasX,oy-5+biasY,9,(node,gap)=>-node.raw-gap*2.7)
      .find((node)=>protectedDistance(world,node.x,node.y)>world.protectedRadius+8);
    const prefix=`lava/${rx}/${ry}`;
    if (!sink) return {id:prefix,rivers:[],lakes:[],waterfalls:[],confluences:[]};
    priorityFlood(grid,sink);
    const primary=nearby(grid,ox+20+biasX,oy-17+biasY,11,(node,gap)=>node.raw-gap*2.4)
      .find((node)=>node.down&&node.span>=12);
    if (!primary) return {id:prefix,rivers:[],lakes:[],waterfalls:[],confluences:[]};
    const trunk=drain(primary),inTrunk=new Set(trunk.map((node)=>node.id));
    let tributary=null;
    const headwaters=nearby(grid,ox+8-biasX,oy-23+biasY,12,(node,gap)=>node.raw-gap*1.6);
    for (const source of headwaters) {
      if (!source.down||inTrunk.has(source.id)||Math.hypot(source.x-primary.x,source.y-primary.y)<9) continue;
      const course=drain(source);
      const split=course.findIndex((node)=>inTrunk.has(node.id));
      if (split>=3&&course[split]!==sink) {tributary=course.slice(0,split+1);break}
    }
    const lake=lakeFeature(seed,`${prefix}/lake`,sink);
    const levels=surface(trunk,lake.height);
    const junction=tributary?.at(-1);
    const junctionIndex=junction?trunk.indexOf(junction):-1;
    const entryId=`${prefix}/main`;
    const main={id:entryId,sourceId:`${entryId}/source`,basinId:lake.id,
      to:{type:"lake",id:lake.id},points:profile(trunk,levels,
        (node)=>junctionIndex>=0&&trunk.indexOf(node)>=junctionIndex?2:1,new Set(junction?[junction.id]:[]))};
    const rivers=[main],confluences=[];
    if (tributary) {
      const id=`${prefix}/tributary`;
      rivers.push({id,sourceId:`${id}/source`,basinId:lake.id,to:{type:"river",id:entryId,x:junction.x,y:junction.y},
        points:profile(tributary,surface(tributary,levels.get(junction.id)),()=>1)});
      confluences.push({id:`${prefix}/join`,x:junction.x,y:junction.y,height:levels.get(junction.id),
        input:[id,entryId],output:entryId,flow:2});
    }
    return {id:prefix,rivers,lakes:[lake],waterfalls:rivers.flatMap(fallFeatures),confluences};
  }

  function region(world,rx,ry) {
    const config=world.config;
    const cacheId=[world.version,world.seed,world.cityAnchor,world.cityHeight,world.protectedRadius,
      config.rotation,config.warp,config.blendWidth,rx,ry].join(":");
    let value=cache.get(cacheId);
    if (value) cache.delete(cacheId);
    else value=plan(world,rx,ry);
    cache.set(cacheId,value);
    if (cache.size>24) cache.delete(cache.keys().next().value);
    return value;
  }

  function features(world,{minX,maxX,minY,maxY}) {
    const result={rivers:[],lakes:[],waterfalls:[],confluences:[]};
    const fromX=Math.ceil((minX-INFLUENCE)/REGION),toX=Math.floor((maxX+INFLUENCE)/REGION);
    const fromY=Math.ceil((minY-INFLUENCE)/REGION),toY=Math.floor((maxY+INFLUENCE)/REGION);
    for (let ry=fromY;ry<=toY;ry++) for (let rx=fromX;rx<=toX;rx++) {
      const model=region(world,rx,ry);
      for (const key of Object.keys(result)) result[key].push(...model[key]);
    }
    return result;
  }

  function projectedSegment(x,y,a,b) {
    const dx=b.x-a.x,dy=b.y-a.y;
    const t=clamp(((x-a.x)*dx+(y-a.y)*dy)/(dx*dx+dy*dy||1));
    return {distance:Math.hypot(x-a.x-t*dx,y-a.y-t*dy),height:mix(a.height,b.height,t),width:mix(a.width,b.width,t),
      direction:[dx,dy]};
  }

  function insidePolygon(x,y,polygon) {
    let inside=false;
    for (let i=0,j=polygon.length-1;i<polygon.length;j=i++) {
      const [ax,ay]=polygon[i],[bx,by]=polygon[j];
      if ((ay>y)!==(by>y)&&x<(bx-ax)*(y-ay)/(by-ay)+ax) inside=!inside;
    }
    return inside;
  }

  function lakeEdge(x,y,lake) {
    const points=lake.polygon;
    return Math.min(...points.map(([ax,ay],i)=>{
      const [bx,by]=points[(i+1)%points.length];
      return projectedSegment(x,y,{x:ax,y:ay},{x:bx,y:by}).distance;
    }));
  }

  function sample(world,x,y,model=features(world,{minX:x,maxX:x,minY:y,maxY:y})) {
    if (protectedDistance(world,x,y)<world.protectedRadius+1) return null;
    let near=null;
    const consider=(item)=>{if (!near||item.distance<near.distance) near=item};
    for (const lake of model.lakes) {
      if (Math.hypot(x-lake.x,y-lake.y)>lake.radius*2.4) continue;
      const inside=insidePolygon(x,y,lake.polygon),edge=lakeEdge(x,y,lake);
      consider({id:lake.id,type:"lake",height:lake.height,distance:inside?-edge:edge,width:0,direction:[0,0]});
    }
    // Inside a terminal basin the river ends at the lake level. Nearby channel
    // segments cannot introduce a tilted surface over the lake polygon.
    if (near?.distance<=0) return {...near,lava:true,bank:false,carve:1};
    for (const river of model.rivers) {
      for (let i=1;i<river.points.length;i++) {
        const a=river.points[i-1],b=river.points[i];
        if (x<Math.min(a.x,b.x)-5||x>Math.max(a.x,b.x)+5||y<Math.min(a.y,b.y)-5||y>Math.max(a.y,b.y)+5) continue;
        const leg=projectedSegment(x,y,a,b);
        consider({...leg,distance:leg.distance-leg.width/2,id:river.id,type:"river"});
      }
    }
    if (!near) return null;
    return {...near,lava:near.distance<=0,bank:near.distance>0&&near.distance<1.6,
      carve:1-smooth(-.2,2.1,near.distance)};
  }

  return {regionSize:REGION,region,features,sample};
})();
