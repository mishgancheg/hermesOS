"use strict";

globalThis.TerrainDecor = (() => {
  const cache = new WeakMap();
  const pitch = [5.4, 3.1, 1.65];
  const maximumRadius = 2.5;
  const layers = [
    {forest:[["mushroom-canopy",.51],["mushroom-shelves",.36],["dead-tree",.14]],
      steppe:[["ruin",.043],["monolith",.056],["dead-tree",.067]],
      mountain:[["cave-arch",.038],["basalt-columns",.25],["monolith",.08]]},
    {forest:[["mushroom-shelves",.28],["violet-crystal",.18],["dry-roots",.18]],
      steppe:[["monolith",.08],["dry-roots",.11],["scree",.12]],
      mountain:[["basalt-columns",.105],["scree",.20],["violet-crystal",.075]]},
    {forest:[["mushroom-colony",.37],["cinder-grass",.14],["dry-roots",.146]],
      steppe:[["cinder-grass",.20],["scree",.13]],
      mountain:[["scree",.23],["cinder-grass",.054]]},
  ];

  function hash(seed,x,y,stream) {
    let bits=Math.imul(x+137,0x68e31da4)^Math.imul(y+271,0x1b56c4e9)^Math.imul(seed+31*stream,0x165667b1);
    bits=Math.imul(bits^bits>>>15,0x85ebca6b);
    return ((bits^bits>>>13)>>>0)/4294967296;
  }

  function noise(seed,x,y,span,stream) {
    const u=x/span,v=y/span,i=Math.floor(u),j=Math.floor(v),dx=u-i,dy=v-j;
    const a=dx*dx*(3-2*dx),b=dy*dy*(3-2*dy);
    const line=(row) => hash(seed,i,row,stream)*(1-a)+hash(seed,i+1,row,stream)*a;
    return line(j)*(1-b)+line(j+1)*b;
  }

  function source() {
    if (typeof TERRAIN_CATALOG!=="undefined") return TERRAIN_CATALOG.entries;
    return globalThis.TerrainAssetCatalog?.entries ?? [];
  }

  function state(world) {
    if (!cache.has(world)) cache.set(world,{
      objects:new Map(), evaluated:new Map(), accepted:new Map(),
      assets:new Map(source().map((entry) => [entry.id,entry])),
    });
    return cache.get(world);
  }

  function store(items,key,value,limit) {
    if (items.has(key)) items.delete(key);
    items.set(key,value);
    if (items.size>limit) items.delete(items.keys().next().value);
    return value;
  }

  function center(world) {
    const anchor=world.cityAnchor ?? [0,0];
    return Array.isArray(anchor)?anchor:[anchor.x,anchor.y];
  }

  function protectedArea(world,x,y,margin=0) {
    const [u,v]=center(world);
    const reserve=world.protectedRadius ?? 0;
    if (!reserve) return false;
    return Math.hypot(u-x,v-y) < reserve+margin;
  }

  function onFootprint(tile,hasStone) {
    return !tile.lava && !tile.hazards?.includes?.("lava") && (tile.walkable || hasStone);
  }

  function hasSafeGround(world,cx,cy,footprint,stone) {
    const [w,h]=footprint;
    for (let x=Math.floor(cx-w/2+.5);x<=Math.ceil(cx+w/2-.5);x++) {
      for (let y=Math.floor(cy-h/2+.5);y<=Math.ceil(cy+h/2-.5);y++) {
        if (!onFootprint(TerrainWorld.tile(world,x,y),stone)) return false;
      }
    }
    return true;
  }

  function candidate(world,group,ix,iy) {
    const {assets,evaluated}=state(world);
    const id=`terrain-decor:${group}:${ix}:${iy}`;
    if (evaluated.has(id)) return evaluated.get(id);
    const distance=pitch[group];
    const seed=world.seed;
    const x=Math.round((ix+.1+.8*hash(seed,ix,iy,260+group*11))*distance*8)/8;
    const y=Math.round((iy+.1+.8*hash(seed,ix,iy,261+group*11))*distance*8)/8;
    const spot=TerrainWorld.tile(world,Math.round(x),Math.round(y));
    const weights=spot.weights || {[spot.biome]:1};
    const reserved=spot.reserved || spot.cityProtected || protectedArea(world,x,y,2);
    if (spot.lava || reserved && group<2) return store(evaluated,id,null,18000);
    const cluster=noise(seed,x,y,12,271)*.8+noise(seed,x,y,4.5,281+group)*.2;
    const inhabited = .10 + 2.6*(Math.max(0,cluster-.2)/.8)**1.8;
    const slope=(spot.slope ?? 0)/8.6;
    const elevation=spot.elevation ?? 0;
    const bank=spot.bank || typeof spot.riverDistance==="number" && spot.riverDistance<2;
    const options=[];
    let density=0;
    for (const [biome,species] of Object.entries(layers[group])) {
      let suitability=1;
      if (biome==="forest") suitability=Math.max(.08,1.15-slope*1.35-Math.max(0,elevation-.52)*1.6);
      if (biome==="mountain") suitability=Math.min(1.35,.61+slope*.8+elevation*.45);
      if (biome==="steppe") suitability=Math.max(.18,1-slope*1.1);
      const factor=(weights[biome]??0)*suitability*inhabited*(bank ? .58 : 1);
      for (const [asset,chance] of species) {
        const entry=assets.get(asset);
        if (!entry || reserved && (entry.blocking || asset!=="cinder-grass")) continue;
        const variety=chance*factor;
        if (!variety) continue;
        density+=variety;
        options.push({entry,cutoff:density});
      }
    }
    const activity=hash(seed,ix,iy,262+group*11);
    if (!options.length || activity>Math.min(.91,density)*(reserved ? .15 : 1)) {
      return store(evaluated,id,null,18000);
    }
    const type=hash(seed,ix,iy,263+group*11)*density;
    const entry=options.find(({cutoff}) => type<cutoff).entry;
    const scale=.86+.28*hash(seed,ix,iy,264+group*11);
    const itemSize=group===2 ? scale*.67 : scale;
    const footprint=entry.footprint.map((number) => number*itemSize);
    const radius=Math.hypot(...footprint)/2;
    const stone=entry.biome==="mountain";
    if (!hasSafeGround(world,x,y,footprint,stone)) return store(evaluated,id,null,18000);
    const blocking=entry.blocking && group<2;
    const item={
      id,x,y,elevation:spot.height,asset:entry.id,footprint,blocking,radius,
      width:entry.drawWidth*itemSize,height:entry.height*itemSize,anchor:entry.anchor,
      priority:hash(seed,ix,iy,265+group*11),group,
    };
    return store(evaluated,id,item,18000);
  }

  function conflict(a,b) {
    return Math.hypot(a.x-b.x,a.y-b.y)<a.radius+b.radius+(a.group===b.group ? .24 : .12);
  }

  function candidates(world,group,minX,minY,maxX,maxY) {
    const results=[];
    const unit=pitch[group];
    for(let i=Math.floor(minX/unit);i<=Math.floor(maxX/unit);i++) {
      for(let j=Math.floor(minY/unit);j<=Math.floor(maxY/unit);j++) {
        const item=candidate(world,group,i,j);
        if (item && item.x>=minX && item.x<=maxX && item.y>=minY && item.y<=maxY) results.push(item);
      }
    }
    return results;
  }

  function allowed(world,item) {
    const {accepted}=state(world);
    if (accepted.has(item.id)) return accepted.get(item.id);
    const halo=item.radius+maximumRadius+.3;
    for(let group=0;group<=item.group;group++) {
      const around=candidates(world,group,item.x-halo,item.y-halo,item.x+halo,item.y+halo);
      for(const peer of around) {
        if (peer.id===item.id || !conflict(item,peer)) continue;
        // Same-layer priority is independent of neighbor load order. Cross-size
        // conflicts give priority to accepted large objects.
        const wins=peer.priority<item.priority || peer.priority===item.priority && peer.id<item.id;
        if (group===item.group ? wins : allowed(world,peer)) return store(accepted,item.id,false,18000);
      }
    }
    return store(accepted,item.id,true,18000);
  }

  function chunk(world,cx,cy) {
    const {objects}=state(world);
    const id=cx+","+cy;
    if (objects.has(id)) return objects.get(id);
    const size=world.chunkSize ?? 12;
    const x=cx*size,y=cy*size;
    const result=[];
    for (let group=0;group<pitch.length;group++) {
      for(const item of candidates(world,group,x,y,x+size,y+size)) {
        if (Math.floor(item.x/size)===cx && Math.floor(item.y/size)===cy && allowed(world,item)) result.push(item);
      }
    }
    result.sort((a,b) => a.x+a.y-b.x-b.y || (a.id<b.id?-1:1));
    return store(objects,id,result,104);
  }

  const open=Object.freeze({walkable:true,buildable:true,occluder:null});
  function at(world,x,y) {
    if (protectedArea(world,x,y,-maximumRadius)) return open;
    const size=world.chunkSize ?? 12;
    const minX=Math.floor((x-maximumRadius)/size),maxX=Math.floor((x+maximumRadius)/size);
    const minY=Math.floor((y-maximumRadius)/size),maxY=Math.floor((y+maximumRadius)/size);
    for(let cx=minX;cx<=maxX;cx++) for(let cy=minY;cy<=maxY;cy++) {
      const item=chunk(world,cx,cy).find((candidate) => {
        const [width,height]=candidate.footprint;
        return candidate.blocking && Math.abs(candidate.x-x)<width/2+.25 && Math.abs(candidate.y-y)<height/2+.25;
      });
      if (item) return {walkable:false,buildable:false,occluder:item};
    }
    return open;
  }

  return Object.freeze({chunk,at});
})();
