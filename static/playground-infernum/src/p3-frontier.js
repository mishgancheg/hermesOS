"use strict";

const P3Frontier = (() => {
  const VERSION=1;
  const INITIAL_RADIUS=14;
  const MAX_PLACEMENTS=64;
  const AXES=[[1,0],[0,1],[-1,0],[0,-1]];
  const MODULE_TYPES=[
    {id:"watch",name:"Дозорный пост",asset:"telegram",footprint:[3,3],width:88,height:119,revealRadius:9},
    {id:"works",name:"Ремесленная станция",asset:"drafts",footprint:[3,3],width:99,height:104,revealRadius:8},
    {id:"records",name:"Хранилище записей",asset:"archive",footprint:[3,3],width:99,height:96,revealRadius:8},
  ].map((item)=>Object.freeze({...item,footprint:Object.freeze(item.footprint)}));
  const REASONS={
    "unknown-module":"Выберите проект сооружения.", "stale":"Карта изменилась. Выберите площадку заново.",
    "unexplored":"Всё основание должно быть в открытой области.", "occupied":"Здесь уже стоит сооружение.",
    "connection":"Площадка занята действующей трассой.", "route-obscured":"Сооружение закрывает действующий провод.",
    "lava":"Площадка пересекает лаву.", "slope":"На этом склоне нельзя заложить ровное основание.",
    "terrain":"Грунт этой площадки непригоден.", "obstacle":"На площадке есть естественное препятствие.",
    "unreachable":"К площадке нет открытого проходимого подхода от города.",
    "limit":"В этом черновике загружено максимальное число построек.",
  };
  const ids=new Map(MODULE_TYPES.map((item)=>[item.id,item]));
  const cachedScopes=new WeakMap();
  const EMPTY_LAYOUT=Object.freeze({buildings:[],routes:[]});
  const tileKey=(x,y)=>`${x},${y}`;
  const pointKey=(point)=>tileKey(...point);
  const square=(x)=>x*x;
  const samePoint=(a,b)=>a?.length===2&&b?.length===2&&a[0]===b[0]&&a[1]===b[1];

  function origins(state) {
    return [{x:state.cityAnchor[0],y:state.cityAnchor[1],radius:INITIAL_RADIUS},
      ...state.placements.map(({x,y,revealRadius})=>({x,y,radius:revealRadius}))];
  }

  function visible(state,x,y) {
    return Number.isFinite(x)&&Number.isFinite(y)&&origins(state).some((source)=>
      square(x-source.x)+square(y-source.y)<=square(source.radius));
  }

  function chunkVisible(sources,cx,cy,size) {
    const minX=cx*size,minY=cy*size,maxX=minX+size-1,maxY=minY+size-1;
    return sources.some(({x,y,radius})=>{
      const nearestX=Math.min(maxX,Math.max(minX,x)),nearestY=Math.min(maxY,Math.max(minY,y));
      return square(x-nearestX)+square(y-nearestY)<=square(radius);
    });
  }

  function visibleChunks(state,pairs=null) {
    const size=state.chunkSize,sources=origins(state),result=new Map();
    function consider(x,y) {
      if (Number.isSafeInteger(x)&&Number.isSafeInteger(y)&&chunkVisible(sources,x,y,size)) {
        result.set(tileKey(x,y),[x,y]);
      }
    }
    if (pairs) {
      for (const pair of pairs) if (pair?.length===2) consider(...pair);
    } else for (const {x,y,radius} of sources) {
      for (let cx=Math.floor((x-radius)/size);cx<=Math.floor((x+radius)/size);cx++) {
        for (let cy=Math.floor((y-radius)/size);cy<=Math.floor((y+radius)/size);cy++) consider(cx,cy);
      }
    }
    return [...result.values()];
  }

  function dimensions(item) {return item.footprint??[item.size,item.size]}

  function cells({x,y,footprint:[width,depth]}) {
    const result=[];
    for (let u=x-Math.floor(width/2);u<=x+Math.floor(width/2);u++) {
      for (let v=y-Math.floor(depth/2);v<=y+Math.floor(depth/2);v++) result.push([u,v]);
    }
    return result;
  }

  function rectsOverlap(a,b) {
    const [aw,ah]=dimensions(a),[bw,bh]=dimensions(b);
    return Math.abs(a.x-b.x)<(aw+bw)/2&&Math.abs(a.y-b.y)<(ah+bh)/2;
  }

  function borders({x,y,footprint:[width,depth]}) {
    const halfX=Math.floor(width/2),halfY=Math.floor(depth/2),ports=[];
    for (let u=x-halfX;u<=x+halfX;u++) ports.push([u,y-halfY-1],[u,y+halfY+1]);
    for (let v=y-halfY;v<=y+halfY;v++) ports.push([x-halfX-1,v],[x+halfX+1,v]);
    return ports;
  }

  function props(world,x,y,provider) {
    if (provider?.decor) return provider.decor(world,x,y);
    return typeof TerrainDecor==="undefined"?null:TerrainDecor.at(world,x,y);
  }

  function tile(world,x,y,provider) {
    if (provider?.tile) return provider.tile(world,x,y);
    return TerrainWorld.tile(world,x,y);
  }

  function site(world,kind,x,y,provider) {
    const spec=ids.get(kind);
    if (!spec||!Number.isSafeInteger(x)||!Number.isSafeInteger(y)) return null;
    const height=tile(world,x,y,provider).height;
    return {kind,asset:spec.asset,name:spec.name,x,y,footprint:[...spec.footprint],size:Math.max(...spec.footprint),
      width:spec.width,height:spec.height,elevation:Number.isFinite(height)?height:0,
      revealRadius:spec.revealRadius,planned:true};
  }

  function matches(world,state) {
    return state?.version===VERSION&&state?.seed===world.seed&&state.terrainVersion===world.version&&
      state.chunkSize===world.chunkSize&&samePoint(state.cityAnchor,world.cityAnchor);
  }

  function create(world,saved=null) {
    const state={version:VERSION,terrainVersion:world.version,seed:world.seed,chunkSize:world.chunkSize,
      cityAnchor:[...world.cityAnchor],revision:0,placements:[]};
    if (typeof saved==="string") {
      try {saved=JSON.parse(saved)} catch {return state}
    }
    if (!matches(world,saved)||!Array.isArray(saved.placements)) return state;
    const sparse=saved.sparse===true&&Number.isSafeInteger(saved.revision)&&saved.revision>=0;
    let previous=0;
    for (const [i,row] of saved.placements.slice(0,MAX_PLACEMENTS).entries()) {
      const ordinal=placementOrdinal(row?.id,world.seed);
      if (sparse ? ordinal<=previous||ordinal>saved.revision : ordinal!==i+1) break;
      const spec=ids.get(row.kind);
      if (!spec||![row.x,row.y].every(value=>Number.isSafeInteger(value)&&Math.abs(value)<1_000_000)) break;
      const object=site(world,row.kind,row.x,row.y);
      const footprint=cells(object);
      if ((!sparse&&!footprint.every(([x,y])=>visible(state,x,y)))||
          [...buildingsAt(state,EMPTY_LAYOUT),...state.placements].some((item)=>rectsOverlap(item,object))||
          groundProblem(world,footprint)) break;
      state.placements.push({...object,id:row.id});
      previous=ordinal;
    }
    if (sparse) state.sparse=true;
    state.revision=sparse?saved.revision:state.placements.length;
    return state;
  }

  function placementOrdinal(id,seed) {
    const prefix=`planned-${seed}-`;
    if (typeof id!=="string"||!id.startsWith(prefix)) return 0;
    const suffix=id.slice(prefix.length),ordinal=Number(suffix);
    return Number.isSafeInteger(ordinal)&&ordinal>0&&String(ordinal)===suffix?ordinal:0;
  }

  function projection([x,y],height=0) {return [(x-y)*23,(x+y)*11.5-height]}

  function screenBody(item) {
    const [x,y]=projection([item.x,item.y],item.elevation);
    const floor=y+item.size*3.4,half=item.width*.38;
    return [x-half,floor-item.height*.87,x+half,floor-item.height*.06];
  }

  function lineCrossesRect(a,b,[left,top,right,bottom],minimum=2) {
    const dx=b[0]-a[0],dy=b[1]-a[1];
    let begin=0,end=1;
    for (const [delta,room] of [[-dx,a[0]-left],[dx,right-a[0]],[-dy,a[1]-top],[dy,bottom-a[1]]]) {
      if (!delta) {if (room<0) return false;continue}
      const crossing=room/delta;
      if (delta<0) begin=Math.max(begin,crossing); else end=Math.min(end,crossing);
      if (begin>end) return false;
    }
    return Math.hypot(dx,dy)*(end-begin)>minimum;
  }

  function routeObstruction(layout,site) {
    const body=screenBody(site);
    const [width,depth]=dimensions(site);
    const footprint=[site.x-width/2,site.y-depth/2,site.x+width/2,site.y+depth/2];
    for (const route of layout.routes??[]) {
      const routeCells=route.points??[];
      if (routeCells.some(([x,y])=>Math.abs(x-site.x)<=width/2&&Math.abs(y-site.y)<=depth/2)) return "connection";
      for (let i=1;i<routeCells.length;i++) if (lineCrossesRect(routeCells[i-1],routeCells[i],footprint,0)) return "connection";
      const points=route.visualPoints??[];
      for (let i=1;i<points.length;i++) if (lineCrossesRect(points[i-1],points[i],body)) return "route-obscured";
    }
    return null;
  }

  function buildingsAt(state,layout) {
    const buildings=layout.buildings??[];
    if (buildings.some((item)=>item.id==="hermes")) return buildings;
    const [x,y]=state.cityAnchor;
    return [...buildings,{id:"hermes",x,y,footprint:[5,5]}];
  }

  function layoutClear(state,layout=EMPTY_LAYOUT) {
    return state.placements.every((item)=>!buildingsAt(state,layout).some((building)=>rectsOverlap(item,building))&&
      !routeObstruction(layout,item));
  }

  function scope(world,state,layout,provider) {
    const prior=cachedScopes.get(state);
    if (prior?.world===world&&prior?.layout===layout&&prior?.provider===provider) return prior;
    const occupied=new Set();
    const existing=buildingsAt(state,layout);
    for (const building of [...existing,...state.placements]) {
      for (const [x,y] of cells({...building,footprint:dimensions(building)})) occupied.add(tileKey(x,y));
    }
    const found=existing.find((item)=>item.id==="hermes");
    const entrance={...found,footprint:dimensions(found)};
    const source=origins(state);
    const walkable=new Map();
    const reachable=(x,y,id)=>{
      if (!walkable.has(id)) {
        walkable.set(id,!occupied.has(id)&&source.some(({x:a,y:b,radius})=>square(x-a)+square(y-b)<=square(radius))&&
          tile(world,x,y,provider).walkable&&props(world,x,y,provider)?.walkable!==false);
      }
      return walkable.get(id);
    };
    const fresh={world,layout,provider,reachable,starts:borders(entrance)};
    cachedScopes.set(state,fresh);
    return fresh;
  }

  function approach(world,state,layout,site,area,provider) {
    const refs=scope(world,state,layout,provider),blocked=new Set(area.map(pointKey)),seen=new Set();
    const goal=new Set(borders(site).map(pointKey));
    const queue=[];
    for (const item of refs.starts) {
      const id=pointKey(item);
      if (blocked.has(id)||!refs.reachable(...item,id)) continue;
      queue.push(item);seen.add(id);
    }
    for (let i=0;i<queue.length;i++) {
      const point=queue[i];
      if (goal.has(pointKey(point))) return point;
      for (const [dx,dy] of AXES) {
        const x=point[0]+dx,y=point[1]+dy,id=tileKey(x,y);
        if (blocked.has(id)||seen.has(id)||!refs.reachable(x,y,id)) continue;
        seen.add(id);queue.push([x,y]);
      }
    }
    return null;
  }

  function groundProblem(world,footprint,provider) {
    let low=Infinity,high=-Infinity;
    for (const [u,v] of footprint) {
      const field=tile(world,u,v,provider);
      if (field.lava||field.kind==="lava") return "lava";
      if (field.slope>3.4) return "slope";
      if (!field.buildable||!Number.isFinite(field.height)) return "terrain";
      if (props(world,u,v,provider)?.buildable===false) return "obstacle";
      low=Math.min(low,field.height);high=Math.max(high,field.height);
    }
    return high-low>6?"slope":null;
  }

  function check({world,state,layout=EMPTY_LAYOUT,kind,x,y,provider,expectedRevision}) {
    const no=(reason,product=null,footprint=[])=>({ok:false,reason,site:product,footprint});
    if (!matches(world,state)||expectedRevision!==undefined&&expectedRevision!==state.revision) return no("stale");
    if (state.placements.length>=MAX_PLACEMENTS||state.revision>=Number.MAX_SAFE_INTEGER) return no("limit");
    const spec=ids.get(kind);
    if (!spec||!Number.isSafeInteger(x)||!Number.isSafeInteger(y)) return no("unknown-module");
    const footprint=cells({x,y,footprint:spec.footprint});
    if (!footprint.every(([a,b])=>visible(state,a,b))) return no("unexplored",null,footprint);
    const product=site(world,kind,x,y,provider);
    if ([...buildingsAt(state,layout),...state.placements].some((item)=>rectsOverlap(product,item))) return no("occupied",product,footprint);
    const obstruction=routeObstruction(layout,product);
    if (obstruction) return no(obstruction,product,footprint);
    const ground=groundProblem(world,footprint,provider);
    if (ground) return no(ground,product,footprint);
    const access=approach(world,state,layout,product,footprint,provider);
    if (!access) return no("unreachable",product,footprint);
    return {ok:true,reason:null,site:product,footprint,access};
  }

  function place(options) {
    const {state}=options;
    const inspected=check(options);
    if (!inspected.ok) return {...inspected,state,revealed:0};
    const placement={...inspected.site,id:`planned-${state.seed}-${state.revision+1}`};
    const {x,y,revealRadius}=placement;
    let revealed=0;
    for (let u=x-revealRadius;u<=x+revealRadius;u++) for (let v=y-revealRadius;v<=y+revealRadius;v++) {
      if (square(x-u)+square(y-v)<=square(revealRadius)&&!visible(state,u,v)) revealed++;
    }
    return {...inspected,placement,revealed,state:{...state,revision:state.revision+1,
      placements:[...state.placements,placement]}};
  }

  function remove({world,state,id,expectedRevision}) {
    if (!matches(world,state)||expectedRevision!==state.revision||state.revision>=Number.MAX_SAFE_INTEGER) {
      return {ok:false,reason:"stale",state};
    }
    const placement=state.placements.find(item=>item.id===id);
    if (!placement?.planned||!placementOrdinal(id,state.seed)) return {ok:false,reason:"protected",state};
    const next={...state,sparse:true,revision:state.revision+1,
      placements:state.placements.filter(item=>item!==placement)};
    const {x,y,revealRadius}=placement;
    let concealed=0;
    for (let u=x-revealRadius;u<=x+revealRadius;u++) for (let v=y-revealRadius;v<=y+revealRadius;v++) {
      if (square(x-u)+square(y-v)<=square(revealRadius)&&!visible(next,u,v)) concealed++;
    }
    return {ok:true,placement,concealed,state:next};
  }

  const CACHE_SIZE=700000;
  const CACHE_LIMIT=24;
  const MAX_INFLATED=5_000_000;

  function fromBytes(buffer) {
    let binary="";
    for (let i=0;i<buffer.length;i+=32768) binary+=String.fromCharCode(...buffer.subarray(i,i+32768));
    return btoa(binary);
  }

  function toBytes(base64) {return Uint8Array.from(atob(base64),(character)=>character.charCodeAt(0))}

  async function decompress(raw) {
    if (!raw.startsWith("gz:")) return raw;
    if (typeof DecompressionStream==="undefined") return null;
    const stream=new Blob([toBytes(raw.slice(3))]).stream().pipeThrough(new DecompressionStream("gzip"));
    const reader=stream.getReader(),decoder=new TextDecoder();
    let text="",size=0;
    while (true) {
      const {value,done}=await reader.read();
      if (done) return text+decoder.decode();
      size+=value.length;
      if (size>MAX_INFLATED) {await reader.cancel();return null}
      text+=decoder.decode(value,{stream:true});
    }
  }

  class ChunkCache {
    constructor(world,{limit=CACHE_LIMIT}={}) {
      this.world=world;
      this.limit=Math.max(1,Math.min(CACHE_LIMIT,limit));
      this.items=new Map();
    }

    accepts(chunk) {
      if (!chunk||!Number.isSafeInteger(chunk.cx)||!Number.isSafeInteger(chunk.cy)) return false;
      const {version,seed,chunkSize:size}=this.world;
      const weights=(value)=>value&&[value.forest,value.steppe,value.mountain].every(Number.isFinite);
      const point=(value)=>value&&[value.x,value.y,value.height].every(Number.isFinite);
      const polygon=(value)=>Array.isArray(value)&&value.length>=3&&value.every((pair)=>pair?.length===2&&pair.every(Number.isFinite));
      const x0=chunk.cx*size,y0=chunk.cy*size;
      return chunk.id===`${version}:${seed}:${chunk.cx}:${chunk.cy}`&&Array.isArray(chunk.tiles)&&
        chunk.tiles.length===size*size&&chunk.tiles.every((row,i)=>point(row)&&weights(row.weights)&&
          row.x===x0+i%size&&row.y===y0+Math.floor(i/size))&&
        Array.isArray(chunk.vertices)&&chunk.vertices.length===(size+1)**2&&chunk.vertices.every(Number.isFinite)&&
        Array.isArray(chunk.vertexWeights)&&chunk.vertexWeights.length===(size+1)**2&&chunk.vertexWeights.every(weights)&&
        Array.isArray(chunk.decor)&&chunk.decor.every((item)=>item&&typeof item.asset==="string"&&
          [item.x,item.y,item.height,item.width,item.elevation].every(Number.isFinite))&&
        Array.isArray(chunk.hydrology?.rivers)&&chunk.hydrology.rivers.every((item)=>item&&typeof item.id==="string"&&
          Array.isArray(item.points)&&item.points.length>=2&&item.points.every(point))&&
        Array.isArray(chunk.hydrology?.lakes)&&chunk.hydrology.lakes.every((item)=>point(item)&&polygon(item.polygon))&&
        Array.isArray(chunk.hydrology?.waterfalls)&&chunk.hydrology.waterfalls.every((item)=>item&&point(item.top)&&point(item.bottom));
    }

    get(x,y) {
      const id=tileKey(x,y),chunk=this.items.get(id);
      if (chunk) {this.items.delete(id);this.items.set(id,chunk)}
      return chunk;
    }

    put(chunk) {
      if (!this.accepts(chunk)) return false;
      const id=tileKey(chunk.cx,chunk.cy);
      this.items.delete(id);this.items.set(id,chunk);
      while (this.items.size>this.limit) this.items.delete(this.items.keys().next().value);
      return true;
    }

    async restore(raw) {
      if (typeof raw!=="string"||raw.length>CACHE_SIZE) return 0;
      try {
        const pack=JSON.parse(await decompress(raw));
        if (pack?.version!==VERSION||pack.seed!==this.world.seed||pack.terrainVersion!==this.world.version||!Array.isArray(pack.chunks)) return 0;
        return pack.chunks.slice(-this.limit).filter((chunk)=>this.put(chunk)).length;
      } catch {return 0}
    }

    async serialize() {
      const chunks=[...this.items.values()];
      if (!chunks.length) return "";
      const {seed,version:terrainVersion}=this.world;
      while (chunks.length) {
        const text=JSON.stringify({version:VERSION,seed,terrainVersion,chunks});
        if (typeof CompressionStream!=="undefined") {
          const compressed=new Response(new Blob([text]).stream().pipeThrough(new CompressionStream("gzip")));
          const raw="gz:"+fromBytes(new Uint8Array(await compressed.arrayBuffer()));
          if (raw.length<=CACHE_SIZE) return raw;
        } else if (text.length<=CACHE_SIZE) return text;
        chunks.splice(0,Math.max(1,Math.ceil(chunks.length/5)));
      }
      return "";
    }
  }

  return {version:VERSION,initialRadius:INITIAL_RADIUS,modules:Object.freeze(MODULE_TYPES),reasons:Object.freeze(REASONS),
    origins,visible,visibleChunks,create,check,place,remove,layoutClear,ChunkCache};
})();

if (typeof module==="object"&&module.exports) module.exports=P3Frontier;
else globalThis.P3Frontier=P3Frontier;
