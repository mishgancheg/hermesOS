"use strict";

function createAdaptiveEngine(terrain = {}) {
  const VERSION = 1;
  const CHUNK = 12;
  const quality = typeof AdaptiveQuality === "object" ? AdaptiveQuality : globalThis.AdaptiveQuality;
  const DENSITY = quality?.targetDensity ?? .35;
  const DIRECTIONS = [[1,0],[0,1],[-1,0],[0,-1]];
  const WEIGHTS = quality?.objectiveWeights ?? {links:.34, compact:.16, density:.14, visual:.24, movement:.08, growth:.04};
  const key = ([x,y]) => `${x},${y}`;
  const distance = (a,b) => Math.abs(a[0]-b[0])+Math.abs(a[1]-b[1]);
  const center = (building) => [building.x,building.y];
  const project = ([x,y]) => [(x-y)*23,(x+y)*11.5];
  const projectOn = (world, point) => {
    const [x,y]=project(point);
    return [x,y-(terrain.height?.(world,...point) ?? 0)];
  };
  const dimensions=(item)=>item.footprint??[item.size,item.size];

  function hash(seed,x,y,stream=0) {
    let bits = Math.imul(x+499,0x68e31da4)^Math.imul(y+271,0x1b56c4e9)^Math.imul(seed+31*stream,0x165667b1);
    bits = Math.imul(bits^bits>>>15,0x85ebca6b);
    return ((bits^bits>>>13)>>>0)/4294967296;
  }

  function noise(seed,x,y,span,stream) {
    const u=x/span,v=y/span,i=Math.floor(u),j=Math.floor(v),dx=u-i,dy=v-j;
    const a=dx*dx*(3-2*dx),b=dy*dy*(3-2*dy);
    const line=(row) => hash(seed,i,row,stream)*(1-a)+hash(seed,i+1,row,stream)*a;
    return line(j)*(1-b)+line(j+1)*b;
  }

  // Sample the continuous global field. Chunk ownership never influences terrain.
  function tile(world,x,y) {
    if (terrain.tile) return terrain.tile(world,x,y);
    const seed=world.seed;
    const elevation=.53*noise(seed,x,y,13,1)+.31*noise(seed,x,y,5,2)+.16*noise(seed,x,y,2,3);
    const progress=y+(hash(seed,0,0,7)-.5)*12;
    const channel=-8+2.25*Math.sin(progress/7)+1.4*Math.sin(progress/13+2);
    const inChannel=Math.abs(x-channel)<1.17;
    const bridge=inChannel && ((y%12+12)%12===4 || (y%12+12)%12===5);
    const kind=bridge?"bridge":inChannel?"lava":elevation>.765 && Math.max(Math.abs(x),Math.abs(y))>4?"rock":"ground";
    return {kind,elevation,walkable:kind==="ground"||kind==="bridge",buildable:kind==="ground"};
  }

  // Matérn thinning in a fixed neighbourhood gives roughly Poisson-disc spacing
  // without a chunk-dependent insertion order or a stored decoration catalogue.
  function decoration(world,x,y) {
    const rank=hash(world.seed,x,y,73);
    if (rank<.76||!tile(world,x,y).buildable) return null;
    for (let dx=-2;dx<=2;dx++) for (let dy=-2;dy<=2;dy++) {
      if ((dx||dy)&&dx*dx+dy*dy<=5&&hash(world.seed,x+dx,y+dy,73)>rank) return null;
    }
    const variant=hash(world.seed,x,y,76);
    return variant<.48?"rubble":variant<.83?"scrub":"ruin";
  }

  function demoTopology() {
    const service=(id,name,group,size,width,height,units=[]) =>
      ({id,name,short:name,group,size,width,height,asset:id==="internet"?null:id,units});
    const services=[
      service("hermes","Hermes","core",5,174,197,[{id:"coordination",rank:"III",name:"Координация"}]),
      service("archive","Архив","data",3,116,112,[{id:"summarizer",rank:"II",name:"Сводки"}]),
      service("models","Кузница","compute",3,122,115,[{id:"inference",rank:"II",name:"Анализ"}]),
      service("drafts","Черновики","compute",3,115,119,[{id:"draft-runner",rank:"III",name:"Черновые задачи"}]),
      service("telegram","Дозор","network",3,88,132),
      service("feed","Лента","data",3,108,97),
      service("internet","Интернет","network",3,88,76),
    ];
    const pair=(id,from,to,endpoint,weight,phase="base") => [
      {id:`${id}-request`,from,to,endpoint,type:"request",weight,phase},
      {id:`${id}-response`,from:to,to:from,endpoint,type:"response",weight:weight*.8,phase},
    ];
    return {version:"demo-1",demo:true,services,edges:[
      ...pair("chats","hermes","archive","GET /api/chats/state",3.4),
      ...pair("models","hermes","models","GET /api/models",3.8),
      ...pair("drafts","hermes","drafts","GET /api/devils/tasks/{id}",2.5),
      ...pair("collections","hermes","telegram","GET /api/news/collections",3.1),
      ...pair("feed","hermes","feed","GET /api/feed",3),
      ...pair("telegram-link","telegram","internet","Telegram API · публикации",3.2,"final"),
      ...pair("draft-link","drafts","internet","Канал удалённого исполнителя · демо",1.9,"final"),
      ...pair("source-link","feed","internet","Ссылка на источник · демо",1.4,"final"),
    ]};
  }

  function runtime(topology) {
    return {demo:true,revision:0,history:[],services:Object.fromEntries(topology.services.map((service) => [service.id,{
      status:service.id==="internet"?"Внешняя сеть":"Ожидание",units:service.units??[],
    }])),edges:Object.fromEntries(topology.edges.map((edge) => [edge.id,{status:"idle"}]))};
  }

  function bounds(chunks) {
    const xmin=Math.min(...chunks.map(([x])=>x));
    const xmax=Math.max(...chunks.map(([x])=>x));
    const ymin=Math.min(...chunks.map(([,y])=>y));
    const ymax=Math.max(...chunks.map(([,y])=>y));
    return {minX:xmin*CHUNK,maxX:(xmax+1)*CHUNK-1,minY:ymin*CHUNK,maxY:(ymax+1)*CHUNK-1};
  }

  function explored(world,x,y) {
    return world.exploredChunks.some(([cx,cy]) => cx===Math.floor(x/CHUNK)&&cy===Math.floor(y/CHUNK));
  }

  function connectedTiles(world) {
    const origin=world.center??[0,0];
    const queue=[origin],seen=new Set([key(origin)]);
    for (let i=0;i<queue.length;i++) {
      const [x,y]=queue[i];
      for (const [dx,dy] of DIRECTIONS) {
        const next=[x+dx,y+dy],id=key(next);
        if (seen.has(id)||!explored(world,...next)||!tile(world,...next).walkable) continue;
        queue.push(next);seen.add(id);
      }
    }
    return queue;
  }

  function prepareWorld(seed,topology,prior,extra=0) {
    const supplied=terrain.world?.(seed,topology,prior);
    const origin=supplied?.center??[0,0];
    const initial=supplied?.exploredChunks??[[-1,-1],[-1,0],[0,-1],[0,0]];
    const chunks=prior?.seed===seed?prior.exploredChunks.map((item)=>[...item]):initial;
    const occupied=topology.services.reduce((sum,service)=>{
      const [width,height]=dimensions(service);
      return sum+width*height;
    },0);
    const planned=Math.max(24,Math.ceil(occupied*.25));
    const required=Math.ceil((occupied+planned)/DENSITY);
    const world={seed,version:VERSION,chunkSize:CHUNK,exploredChunks:chunks,targetDensity:DENSITY,requiredArea:required,...supplied};
    world.exploredChunks=chunks;
    let extension=0;
    while (true) {
      world.extent=bounds(chunks);
      const links=connectedTiles(world);
      const useful=links.filter((point)=>tile(world,...point).buildable);
      if (useful.length>=required && extension>=extra) return {...world,buildableTiles:useful.length,exploredArea:links.length};
      if (chunks.length>=64) throw new Error("Недостаточно освоенной территории для этой топологии");
      const known=new Set(chunks.map(key));
      const neighbors=new Map();
      for (const [x,y] of chunks) for (const [dx,dy] of DIRECTIONS) {
        const point=[x+dx,y+dy],id=key(point);
        if (!known.has(id)) neighbors.set(id,point);
      }
      const cost=([x,y])=>Math.hypot(x+.5-origin[0]/CHUNK,y+.5-origin[1]/CHUNK)+hash(seed,x,y,71)*.4;
      chunks.push([...neighbors.values()].sort((a,b)=>cost(a)-cost(b))[0]);
      extension++;
    }
  }

  function geometry(service,x,y,world) {
    const footprint=dimensions(service);
    const size=Math.max(...footprint);
    const [sx,sy]=projectOn(world,[x,y]);
    const bottom=sy+size*3.4,top=bottom-service.height,half=service.width*.43;
    const silhouette=[[sx-half*.45,top],[sx+half*.45,top],[sx+half,top+service.height*.26],
      [sx+half,bottom-service.height*.14],[sx+half*.58,bottom],[sx-half*.58,bottom],
      [sx-half,bottom-service.height*.14],[sx-half,top+service.height*.26]];
    const ports=DIRECTIONS.flatMap(([dx,dy])=>{
      const radial=Math.floor((dx?footprint[0]:footprint[1])/2)+1;
      const side=Math.floor((dx?footprint[1]:footprint[0])/2);
      return Array.from({length:2*side+1},(_,i)=>[x+dx*radial-dy*(i-side),y+dy*radial+dx*(i-side)]);
    });
    const elevationPx=terrain.height?.(world,x,y);
    return {id:service.id,x,y,size,footprint,width:service.width,height:service.height,silhouette,ports,
      ...(elevationPx===undefined ? {} : {elevationPx})};
  }

  function occupies(building,[x,y],clearance=0) {
    const [width,height]=dimensions(building);
    return Math.abs(x-building.x)<width/2+clearance && Math.abs(y-building.y)<height/2+clearance;
  }

  function buildable(world,building,placed,viewGap=true) {
    const {x,y}=building;
    const [w,h]=dimensions(building),halfX=Math.floor(w/2),halfY=Math.floor(h/2);
    if (terrain.footprint && !terrain.footprint(world,x,y,[w,h])) return false;
    for (let dx=-halfX;dx<=halfX;dx++) for (let dy=-halfY;dy<=halfY;dy++) {
      if (!explored(world,x+dx,y+dy)||!tile(world,x+dx,y+dy).buildable) return false;
    }
    const [sx,sy]=projectOn(world,[x,y]);
    const separated=placed.every((other)=>{
      const [otherWidth,otherHeight]=dimensions(other);
      if (Math.abs(other.x-x)<(w+otherWidth)/2+1&&Math.abs(other.y-y)<(h+otherHeight)/2+1) return false;
      const [ox,oy]=projectOn(world,center(other));
      const overlapX=Math.abs(sx-ox)<(building.width+other.width)*.42;
      const overlapY=sy>oy?sy-building.height*.64<oy:oy-other.height*.64<sy;
      return !viewGap||!overlapX||!overlapY;
    });
    if (!separated||!viewGap) return separated;
    const all=[...placed,building];
    return all.every((item)=>{
      const peers=all.filter((other)=>other!==item);
      const obstacles=peers.map(rectangle);
      return item.ports.some((point)=>explored(world,...point)&&tile(world,...point).walkable&&
        !peers.some((other)=>occupies(other,point))&&!blockedScreen(projectOn(world,point),obstacles));
    });
  }

  function graphWeights(topology) {
    const weights=new Map();
    for (const edge of topology.edges) {
      const id=[edge.from,edge.to].sort().join("⇄");
      weights.set(id,(weights.get(id)||0)+edge.weight);
    }
    return (a,b)=>weights.get([a,b].sort().join("⇄"))||0;
  }

  function packedParcels(all,service,attempt) {
    const [w,h]=dimensions(service);
    const xStep=Math.max(4,w+1),yStep=Math.max(4,h+1);
    return all.filter(([x,y])=>(x+attempt)%xStep===0&&(y+attempt)%yStep===0);
  }

  function frontier(all,known,placed) {
    const frontierCells=new Map();
    const reach=10;
    for (const building of placed) {
      for (let x=building.x-reach;x<=building.x+reach;x++) {
        const remaining=reach-Math.abs(x-building.x);
        for (let y=building.y-remaining;y<=building.y+remaining;y++) {
          const point=[x,y],id=key(point);
          if (known.has(id)&&distance(point,center(building))>=4) frontierCells.set(id,point);
        }
      }
    }
    return frontierCells.size?[...frontierCells.values()]:all;
  }

  function place(algorithm,topology,world,pinned,attempt=0) {
    const {services}=topology;
    const all=connectedTiles(world);
    const known=new Set(all.map(key));
    const weight=graphWeights(topology);
    const core=services.find((service)=>service.id==="hermes");
    if (!core) throw new Error("В топологии отсутствует Hermes");
    const origin=world.center??[0,0];
    const placed=[];
    for (const service of services) {
      const point=service.id==="hermes"?origin:pinned[service.id];
      if (!point) continue;
      const building=geometry(service,...point,world);
      if (!buildable(world,building,placed,false)) throw new Error(`Закреплённая позиция недоступна: ${service.id}`);
      placed.push(building);
    }
    const clusters=[...new Set(services.filter((service)=>service!==core).map((service)=>service.group))].sort();
    const groupCenters=Object.fromEntries(clusters.map((group,i)=>{
      const angle=(i/clusters.length+hash(world.seed,0,attempt,18)*.12)*2*Math.PI;
      return [group,[origin[0]+Math.round(Math.cos(angle)*8),origin[1]+Math.round(Math.sin(angle)*8)]];
    }));
    const degree=(service)=>services.reduce((sum,item)=>sum+weight(service.id,item.id),0);
    const pending=services.filter((service)=>!placed.some((building)=>building.id===service.id));
    while (pending.length) {
      pending.sort((a,b)=>{
        if (algorithm==="A") return clusters.indexOf(a.group)-clusters.indexOf(b.group)||degree(b)-degree(a);
        if (algorithm==="B") return dimensions(b).reduce((x,y)=>x*y)-dimensions(a).reduce((x,y)=>x*y)||degree(b)-degree(a);
        const pull=(item)=>placed.reduce((sum,building)=>sum+weight(item.id,building.id),0);
        return pull(b)-pull(a)||degree(b)-degree(a);
      });
      const service=pending.shift();
      const assess=(point)=>{
        const [x,y]=point;
        const building=geometry(service,x,y,world);
        if (!buildable(world,building,placed)) return null;
        const nearest=Math.min(...placed.map((item)=>distance(point,center(item))));
        const links=placed.reduce((sum,item)=>sum+distance(point,center(item))*weight(service.id,item.id),0)/Math.max(degree(service),1);
        const around=placed.filter((item)=>distance(point,center(item))<=9).length;
        const compact=distance(point,origin);
        const space=around>3?(around-3)**2:0;
        const common=WEIGHTS.links*links+WEIGHTS.compact*compact+WEIGHTS.density*space;
        const random=hash(world.seed,x,y,50+attempt)*.7;
        let score;
        if (algorithm==="A") score=common+.68*distance(point,groupCenters[service.group]??origin);
        else if (algorithm==="B") score=common+.24*compact;
        else score=common+.52*Math.abs(nearest-7)+2.25*tile(world,x,y).elevation+.25*space;
        return {building,score:score+random};
      };
      const candidates=algorithm==="B"?packedParcels(all,service,attempt):algorithm==="C"?frontier(all,known,placed):all;
      const best=(set)=>set.map(assess).filter(Boolean).sort((a,b)=>a.score-b.score)[0];
      let choice=best(candidates)??(candidates!==all?best(all):null);
      if (!choice) throw new Error(`Нет площадки для ${service.id}`);
      if (algorithm==="C") {
        const neighbors=DIRECTIONS.map(([dx,dy])=>[choice.building.x+dx,choice.building.y+dy]).filter((point)=>known.has(key(point)));
        const relaxed=best(neighbors);
        if (relaxed&&relaxed.score<choice.score) choice=relaxed;
      }
      placed.push(choice.building);
    }
    return placed;
  }

  class Queue {
    constructor() {this.rows=[]}
    push(value) {
      const {rows}=this;
      let i=rows.length;
      rows.push(value);
      while (i) {
        const parent=(i-1)>>1;
        if (rows[parent].score<=value.score) break;
        rows[i]=rows[parent];i=parent;
      }
      rows[i]=value;
    }
    pop() {
      const {rows}=this;
      const root=rows[0],last=rows.pop();
      if (!rows.length) return root;
      let i=0;
      while (i*2+1<rows.length) {
        let next=i*2+1;
        if (next+1<rows.length&&rows[next+1].score<rows[next].score) next++;
        if (last.score<=rows[next].score) break;
        rows[i]=rows[next];i=next;
      }
      rows[i]=last;
      return root;
    }
  }

  function pathKey(a,b) {return [key(a),key(b)].sort().join("⇄")}

  // Multi-source A* keeps port choice inside routing. The search state includes
  // heading because a lane change and a turn have different costs.
  function findPath(starts,targets,free,cost=()=>0,turnPenalty=.16) {
    if (!starts.length||!targets.length) return [];
    const goal=new Set(targets.map(key)),seen=new Map(),heap=new Queue();
    const guess=(point)=>Math.min(...targets.map((entry)=>distance(point,entry)));
    for (const point of starts) heap.push({point,origin:key(point),prev:null,dir:-1,g:0,score:guess(point)});
    while (heap.rows.length) {
      const state=heap.pop();
      const id=`${key(state.point)}:${state.dir}`;
      if (seen.has(id)) continue;
      seen.set(id,state.g);
      if (state.prev&&key(state.point)!==state.origin&&goal.has(key(state.point))) {
        const path=[];
        for (let cursor=state;cursor;cursor=cursor.prev) path.push(cursor.point);
        return path.reverse();
      }
      for (const [dir,[dx,dy]] of DIRECTIONS.entries()) {
        const point=[state.point[0]+dx,state.point[1]+dy];
        if (!free(point,state.point)||seen.has(`${key(point)}:${dir}`)) continue;
        const g=state.g+1+cost(state.point,point)+(state.dir!==-1&&state.dir!==dir ? turnPenalty : 0);
        heap.push({point,origin:state.origin,prev:state,dir,g,score:g+guess(point)});
      }
    }
    return [];
  }

  function rectangle(building) {
    return {left:Math.min(...building.silhouette.map(([x])=>x)),right:Math.max(...building.silhouette.map(([x])=>x)),
      top:Math.min(...building.silhouette.map(([,y])=>y)),bottom:Math.max(...building.silhouette.map(([,y])=>y)),
      polygon:building.silhouette};
  }

  function blockedScreen(point,rectangles,pad=0) {
    const [x,y]=point;
    return rectangles.some((rect)=>{
      if (x<=rect.left-pad||x>=rect.right+pad||y<=rect.top-pad||y>=rect.bottom+pad) return false;
      const points=rect.polygon;
      return points.every(([u,v],i)=> {
        const [px,py]=points[(i+1)%points.length];
        return (px-u)*(y-v)-(py-v)*(x-u)>-pad*Math.hypot(px-u,py-v);
      });
    });
  }

  function visualClear(line,rectangles) {
    for (let i=1;i<line.length;i++) {
      const [x,y]=line[i-1],[u,v]=line[i];
      for (let j=0;j<=4;j++) if (blockedScreen([x+(u-x)*j/4,y+(v-y)*j/4],rectangles)) return false;
    }
    return true;
  }

  function cross([a,b],[c,d]) {
    const dx=b[0]-a[0],dy=b[1]-a[1],ux=d[0]-c[0],uy=d[1]-c[1];
    const det=dx*uy-dy*ux;
    if (Math.abs(det)<.01) return null;
    const x=c[0]-a[0],y=c[1]-a[1];
    const t=(x*uy-y*ux)/det,s=(x*dy-y*dx)/det;
    return t>=0&&t<=1&&s>=0&&s<=1?[a[0]+t*dx,a[1]+t*dy]:null;
  }

  function legs(line) {return line.slice(1).map((point,i)=>[line[i],point])}

  function collinear([a,b],[c,d]) {
    const x=b[0]-a[0],y=b[1]-a[1];
    if (Math.abs(x*(d[1]-c[1])-y*(d[0]-c[0]))>.1||Math.abs(x*(c[1]-a[1])-y*(c[0]-a[0]))>.1) return false;
    const axis=Math.abs(x)>=Math.abs(y)?0:1;
    return Math.min(Math.max(a[axis],b[axis]),Math.max(c[axis],d[axis]))-
      Math.max(Math.min(a[axis],b[axis]),Math.min(c[axis],d[axis]))>2;
  }

  function bridges(routes) {
    for (const [i,route] of routes.entries()) {
      for (const peer of routes.slice(i+1)) {
        if (route.diagnostic||peer.diagnostic) continue;
        for (const a of legs(route.visualPoints)) for (const b of legs(peer.visualPoints)) {
          const point=cross(a,b);
          if (!point) continue;
          for (const entry of [route,peer]) {
            if (!entry.bridges.some(([x,y])=>Math.hypot(x-point[0],y-point[1])<2)) entry.bridges.push(point);
          }
        }
      }
    }
  }

  function routeAll(topology,world,buildings) {
    const byId=Object.fromEntries(buildings.map((item)=>[item.id,item]));
    const physical=new Map(),use=new Map(),uses=new Map();
    const free=([x,y])=>explored(world,x,y)&&tile(world,x,y).walkable&&!buildings.some((building)=>occupies(building,[x,y]));
    const routes=[];
    const natural=terrain.obstacles?.(world)??[];
    const projected=new Map();
    const view=point=>{
      if (!terrain.height) return project(point);
      const id=key(point);
      if (!projected.has(id)) projected.set(id,projectOn(world,point));
      return projected.get(id);
    };
    for (const edge of topology.edges) {
      const source=byId[edge.from],target=byId[edge.to];
      if (!source||!target||source===target) throw new Error(`Недоступны порты ${edge.id}`);
      const corridorId=[source.id,target.id].sort().join("⇄");
      const rectangles=[...buildings.filter((item)=>item!==source&&item!==target),...natural].map(rectangle);
      if (!physical.has(corridorId)) {
        let chosen=null;
        const direct=(point,prior)=>free(point)&&!blockedScreen(view(point),rectangles)&&
          (!prior||visualClear([view(prior),view(point)],rectangles));
        for (const pad of [11,5,0]) {
          const avoids=(point,prior)=>free(point)&&!blockedScreen(view(point),rectangles,pad)&&
            (!prior||visualClear([view(prior),view(point)],rectangles));
          const path=findPath(source.ports.filter((point)=>avoids(point)),target.ports.filter((point)=>avoids(point)),avoids,
            (a,b)=>(use.get(pathKey(a,b))||0)*1.3+(uses.get(key(b))||0)*.23);
          if (path.length>1&&visualClear(path.map(view),rectangles)) {chosen=path;break}
        }
        if (!chosen) throw new Error(`Видимый маршрут недоступен: ${edge.id}`);
        const lower=findPath([chosen[0]],[chosen.at(-1)],direct,()=>0,0);
        physical.set(corridorId,{from:source.id,path:chosen,shortestLength:Math.max(1,lower.length-1)});
        for (const [a,b] of legs(chosen)) {
          use.set(pathKey(a,b),(use.get(pathKey(a,b))||0)+1);
          uses.set(key(b),(uses.get(key(b))||0)+1);
        }
      }
      const {from,path,shortestLength}=physical.get(corridorId);
      const points=from===source.id?path:[...path].reverse();
      const candidates=(edge.type==="request"?[-4,3,-8,7,-12,11,15,-16,0]:[3,-4,7,-8,11,-12,-16,15,0]);
      const workable=[];
      for (const lane of candidates) {
        const visualPoints=points.map((point)=>{const [x,y]=view(point);return [x,y+lane]});
        if (!visualClear(visualPoints,rectangles)) continue;
        const segments=legs(visualPoints);
        const overlaps=routes.filter((peer)=>segments.some((a)=>legs(peer.visualPoints).some((b)=>collinear(a,b)))).length;
        workable.push({lane,visualPoints,overlaps});
        if (!overlaps) break;
      }
      const choice=workable.sort((a,b)=>a.overlaps-b.overlaps)[0];
      if (!choice) throw new Error(`Полоса соединения недоступна: ${edge.id}`);
      routes.push({...edge,corridorId,lane:choice.lane,points,visualPoints:choice.visualPoints,bridges:[],
        sourcePort:points[0],targetPort:points.at(-1),shortestLength});
    }
    bridges(routes);
    return routes;
  }

  function parcels(world,buildings) {
    const {minX,maxX,minY,maxY}=world.extent;
    const sizes=new Map([["3×3",[3,3]]]);
    for (const building of buildings) {
      const size=dimensions(building);
      sizes.set(size.join("×"),size);
    }
    return Object.fromEntries([...sizes].map(([label,footprint])=>{
      const [width,height]=footprint;
      const xStep=Math.max(2,width+1),yStep=Math.max(2,height+1);
      let count=0;
      for (let x=minX+Math.ceil(width/2);x<maxX;x+=xStep) {
        for (let y=minY+Math.ceil(height/2);y<maxY;y+=yStep) {
          if (buildable(world,{x,y,footprint},buildings,false)) count++;
        }
      }
      return [label,count];
    }));
  }

  function degraded(routes,core,world) {
    const [x,y]=projectOn(world,center(core));
    let index=0;
    const result=routes.map((route)=>{
      if (route.phase!=="final"||route.type!=="request") return {...route,bridges:[]};
      const shift=(index++%4-1.5)*12;
      return {...route,diagnostic:true,bridges:[],visualPoints:[route.visualPoints[0],
        [x-29+shift,y-core.height*.68],[x+24+shift,y-core.height*.26],route.visualPoints.at(-1)]};
    });
    bridges(result);
    return result;
  }

  function generate(options={}) {
    const {algorithm="A",seed=120,mode="ordered",pinned={}}=options;
    if (!["A","B","C"].includes(algorithm)||!Number.isInteger(seed)) throw new Error("Укажите алгоритм A, B или C и целый seed");
    const topology=options.topology||options.topologySnapshot||demoTopology();
    const previous=options.previous||options.layoutState;
    const prior=options.world||options.worldState;
    const placement=mode==="degraded"?{...topology,edges:topology.edges.filter((edge)=>edge.phase!=="final")}:topology;
    const started=performance.now();
    let best=null,lastError=null;
    for (let attempt=0;attempt<7;attempt++) {
      try {
        const expansion=prior&&!options.allowExpand?0:Math.max(0,attempt-2);
        const world=prepareWorld(seed,topology,prior,expansion);
        const buildings=place(algorithm,placement,world,pinned,attempt);
        const parcelsByFootprint=parcels(world,buildings);
        if (Object.values(parcelsByFootprint).some((count)=>!count)&&(!prior||options.allowExpand)&&attempt<6) {
          throw new Error("На освоенной земле нет площадки для одного из размеров сооружений");
        }
        const paths=routeAll(topology,world,buildings);
        const routes=mode==="degraded"?degraded(paths,buildings.find((item)=>item.id==="hermes"),world):paths;
        const layout={version:VERSION,algorithm,mode,buildings,routes,pinned,parcelsByFootprint,availableParcels:parcelsByFootprint["3×3"],
          buildableTiles:world.buildableTiles,exploredArea:world.exploredArea};
        const input={topology,world,layout,previous,pinned,
          ...(terrain.tile ? {tile:(x,y)=>tile(world,x,y)} : {}),
          ...(terrain.footprint ? {footprint:(x,y,size)=>terrain.footprint(world,x,y,size)} : {})};
        const metrics=quality?.measure(input);
        if (quality) {
          const validity=quality.validate(input);
          if (!validity.valid) throw new Error(JSON.stringify(validity.errors));
        }
        const output={topology,world,layout,previous,pinned,metrics};
        if (!best||!metrics||metrics.q<best.metrics.q||metrics.q===best.metrics.q&&metrics.objective<best.metrics.objective) best=output;
        if (!metrics||mode==="degraded"&&metrics.q>5||mode==="ordered"&&metrics.q===0&&attempt>=1) break;
      } catch (error) {lastError=error}
    }
    if (!best) throw lastError??new Error("Город не построен");
    return {...best,topologySnapshot:topology,worldState:best.world,layoutState:best.layout,durationMs:performance.now()-started};
  }

  function grow(options) {
    const topology=options.topology||options.topologySnapshot;
    const layout=options.layout||options.layoutState;
    const world=options.world||options.worldState;
    const service=options.service;
    if (options.previousTopology) {
      const ids=new Set(topology.services.map((item)=>item.id));
      const pinned=Object.fromEntries(layout.buildings.filter((item)=>ids.has(item.id)).map((item)=>[item.id,center(item)]));
      return generate({...options,topology,world,previous:layout,pinned,seed:world.seed,mode:"ordered",allowExpand:true});
    }
    if (!service&&!options.edges?.length) throw new Error("Добавьте службу или новую ручку");
    const services=service?[...topology.services,service]:topology.services;
    const edges=[...topology.edges,...(options.edges??[])];
    if (new Set(services.map((item)=>item.id)).size!==services.length||new Set(edges.map((item)=>item.id)).size!==edges.length) {
      throw new Error("Идентификаторы служб и ручек должны быть уникальными");
    }
    const pinned=Object.fromEntries(layout.buildings.map((item)=>[item.id,center(item)]));
    const updated={...topology,version:`${topology.version}+${edges.length}:${services.length}`,services,edges};
    return generate({...options,topology:updated,world,previous:layout,pinned,seed:world.seed,mode:"ordered",allowExpand:true});
  }

  return {version:VERSION,weights:WEIGHTS,demoTopology,runtime,tile,decoration,explored,project,generate,grow,
    footprint:terrain.footprint, obstacles:terrain.obstacles, matchesWorld:terrain.matchesWorld,
    degrade:(options)=>generate({...options,mode:"degraded"})};
}

globalThis.AdaptiveEngine = createAdaptiveEngine();
globalThis.createAdaptiveEngine = createAdaptiveEngine;
