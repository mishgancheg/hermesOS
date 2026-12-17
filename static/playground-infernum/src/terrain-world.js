"use strict";

const TerrainWorld = (() => {
  const {create,biomeWeights,mix,smooth,hash,protectedDistance}=TerrainGeography;
  const CHUNK=12;
  const AXES=[[1,0],[0,1],[-1,0],[0,-1]];
  const tileCache=new WeakMap();

  function drainage(world,x,y,model) {return TerrainHydrology.sample(world,x,y,model)}

  function groundHeight(world,x,y,model,weights=biomeWeights(world,x,y)) {
    const raw=TerrainGeography.height(world,x,y,weights);
    const river=drainage(world,x,y,model);
    if (!river?.carve) return raw;
    return mix(raw,Math.min(raw,river.height-.9),river.carve);
  }

  function dominant(weights) {
    return Object.keys(weights).reduce((a,b)=>weights[b]>weights[a]?b:a);
  }

  function material(biome,bank,scale) {
    if (bank) return "bank";
    if (biome==="forest") return "forest";
    if (biome==="mountain"||scale>=8.6) return "mountain";
    return "steppe";
  }

  function profile(world,x,y,model,getHeight) {
    const weights=biomeWeights(world,x,y),biome=dominant(weights);
    const river=drainage(world,x,y,model),height=getHeight(x,y);
    const slope=Math.max(...AXES.map(([dx,dy])=>Math.abs(getHeight(x+dx,y+dy)-height)));
    const lava=Boolean(river?.lava),bank=Boolean(river?.bank);
    const cityProtected=protectedDistance(world,x,y)<world.protectedRadius;
    const rock=!lava&&(slope>=11.4||!cityProtected&&weights.mountain>.76&&slope>8.5);
    const walkable=!lava&&!rock&&slope<=8.6;
    const buildable=walkable&&!bank&&slope<=3.4;
    const kind=lava?"lava":rock?"rock":"ground";
    return {x,y,height,elevation:Math.max(0,Math.min(1,height/120)),slope,weights,biome,kind,
      material:lava?"lava":material(biome,bank,slope),variant:Math.floor(hash(world.seed,x,y,141)*4),
      edgeCodes:[hash(world.seed,x,y,143),hash(world.seed,x+1,y,144),hash(world.seed,x,y+1,143),hash(world.seed,x,y,144)]
        .map((item)=>Math.floor(item*4)),
      lava,bank,lavaHeight:lava?river.height:null,direction:river?.direction??null,
      hydrologyId:river?.id??null,riverDistance:river?.distance??Infinity,
      walkable,buildable,reserved:false,cityProtected,hazards:lava?["lava"]:rock?["cliff"]:[]};
  }

  function tile(world,x,y) {
    let rows=tileCache.get(world);
    if (!rows) {rows=new Map();tileCache.set(world,rows)}
    const id=`${x},${y}`;
    if (rows.has(id)) return rows.get(id);
    const model=TerrainHydrology.features(world,{minX:x-2,maxX:x+2,minY:y-2,maxY:y+2});
    const row=profile(world,x,y,model,(u,v)=>groundHeight(world,u,v,model));
    rows.set(id,row);
    if (rows.size>16384) rows.delete(rows.keys().next().value);
    return row;
  }

  function chunk(world,cx,cy) {
    if (!Number.isInteger(cx)||!Number.isInteger(cy)) throw new TypeError("Chunk coordinates must be integers");
    const x0=cx*CHUNK,y0=cy*CHUNK;
    const model=TerrainHydrology.features(world,{minX:x0-4,maxX:x0+CHUNK+4,minY:y0-4,maxY:y0+CHUNK+4});
    const tiles=[],vertices=[],vertexWeights=[],samples=new Map();
    function at(x,y) {
      const id=`${x},${y}`;
      if (!samples.has(id)) samples.set(id,groundHeight(world,x,y,model));
      return samples.get(id);
    }
    for (let y=0;y<CHUNK;y++) for (let x=0;x<CHUNK;x++) tiles.push(profile(world,x0+x,y0+y,model,at));
    for (let y=0;y<=CHUNK;y++) for (let x=0;x<=CHUNK;x++) {
      const vx=x0+x-.5,vy=y0+y-.5;
      vertices.push(at(vx,vy));
      vertexWeights.push(biomeWeights(world,vx,vy));
    }
    return {id:`${world.version}:${world.seed}:${cx}:${cy}`,cx,cy,x0,y0,tiles,vertices,vertexWeights,hydrology:model};
  }

  function footprint(world,x,y,[width,depth],{maxRelief=6,steppeOnly=false}={}) {
    let minHeight=Infinity,maxHeight=-Infinity;
    const halfX=Math.floor(width/2),halfY=Math.floor(depth/2);
    for (let u=x-halfX;u<=x+halfX;u++) for (let v=y-halfY;v<=y+halfY;v++) {
      const sample=tile(world,u,v);
      minHeight=Math.min(minHeight,sample.height);
      maxHeight=Math.max(maxHeight,sample.height);
      if (!sample.buildable||steppeOnly&&sample.weights.steppe<.78) {
        return {buildable:false,reason:sample.kind==="lava"?"lava":"surface",clearance:0,minHeight,maxHeight};
      }
    }
    if (maxHeight-minHeight>maxRelief) return {buildable:false,reason:"relief",clearance:0,minHeight,maxHeight};
    const exits=AXES.filter(([dx,dy])=>{
      const radius=dx?halfX:halfY;
      return tile(world,x+dx*(radius+1),y+dy*(radius+1)).walkable
        &&tile(world,x+dx*(radius+2),y+dy*(radius+2)).walkable;
    });
    return {buildable:exits.length>=2,reason:exits.length>=2?null:"clearance",clearance:exits.length,minHeight,maxHeight};
  }

  function landmarks(world) {
    const [cx,cy]=world.cityAnchor;
    const model=TerrainHydrology.features(world,{minX:-30,maxX:30,minY:-30,maxY:30});
    const location=(id,label,x,y)=>({id,label,x,y});
    const lake=model.lakes.find((item)=>item.id==="lava/0/0/lake");
    const river=model.rivers.find((item)=>item.id==="lava/0/0/main");
    const falls=model.waterfalls.filter((item)=>item.riverId.startsWith("lava/0/0/")).sort((a,b)=>b.drop-a.drop);
    const bend=river?.points[Math.floor(river.points.length*.62)];
    const waterfall=falls[0];
    return [location("overview","Общий обзор",5,5),location("city","Площадка города",cx,cy),
      location("forest","Фиолетовый лес",-12,9),location("steppe","Инфернальная степь",cx+6,cy+6),
      location("mountain","Горное ущелье",12,-15),location("transition","На стыке биомов",0,0),
      ...(bend?[location("river","Изгиб лавовой реки",bend.x,bend.y)]:[]),
      ...(lake?[location("lake","Лавовое озеро",lake.x,lake.y)]:[]),
      ...(waterfall?[location("waterfall","Лавопад",waterfall.top.x,waterfall.top.y)]:[])];
  }

  function exploredChunks(world,radiusChunks=2) {
    const cells=[];
    const [cx,cy]=world.cityAnchor.map((n)=>Math.floor(n/CHUNK));
    for (let y=Math.min(0,cy)-radiusChunks;y<=Math.max(0,cy)+radiusChunks;y++) {
      for (let x=Math.min(0,cx)-radiusChunks;x<=Math.max(0,cx)+radiusChunks;x++) cells.push([x,y]);
    }
    return cells;
  }

  return {version:TerrainGeography.version,chunkSize:CHUNK,create,biomeWeights,height:groundHeight,tile,chunk,
    footprint,landmarks,exploredChunks,hydrology:TerrainHydrology.features};
})();
