'use strict';

globalThis.TerrainCity = (() => {
  const worlds = new Map();
  const tiles = new WeakMap();
  const occlusions = new WeakMap();
  const footprintSupport = new WeakMap();
  const projection = ([x,y], height = 0) => [(x-y)*23, (x+y)*11.5-height];

  function terrain(seed) {
    if (!worlds.has(seed)) {
      if (worlds.size >= 2) worlds.delete(worlds.keys().next().value);
      worlds.set(seed, TerrainWorld.create(seed));
    }
    return worlds.get(seed);
  }

  function terrainWorld(seed, topology, previous) {
    const base = terrain(seed);
    const center = base.cityAnchor;
    const half = 13;
    const exploredChunks = [];
    for (let x = Math.floor((center[0]-half)/12); x <= Math.floor((center[0]+half)/12); x++) {
      for (let y = Math.floor((center[1]-half)/12); y <= Math.floor((center[1]+half)/12); y++) exploredChunks.push([x,y]);
    }
    if (previous && !matchesWorld(previous)) {
      throw new Error('Визуальная раскладка принадлежит другой версии ландшафта.');
    }
    return {center, cityAnchor:center, worldOrigin:base.worldOrigin, exploredChunks,
      constraintsRevision:`terrain-${base.version}`};
  }

  function matchesWorld(world) {
    const base=terrain(world.seed);
    return world.constraintsRevision===`terrain-${base.version}` &&
      world.center?.every((position,index)=>position===base.cityAnchor[index]) && world.center.length===2;
  }

  function cityTile(world, x, y) {
    const base = terrain(world.seed);
    if (!tiles.has(base)) tiles.set(base, new Map());
    const cache = tiles.get(base);
    const id = `${x},${y}`;
    if (cache.has(id)) return cache.get(id);
    const land = TerrainWorld.tile(base,x,y);
    const decor = TerrainDecor.at(base,x,y);
    const value = {...land, walkable:land.walkable && decor.walkable !== false,
      buildable:land.buildable && decor.buildable !== false};
    cache.set(id,value);
    return value;
  }

  function footprint(world,x,y,size) {
    const base = terrain(world.seed);
    if (!footprintSupport.has(base)) footprintSupport.set(base,new Map());
    const cache = footprintSupport.get(base);
    const key = `${x},${y}:${size}`;
    if (!cache.has(key)) {
      cache.set(key,TerrainWorld.footprint(base,x,y,size).buildable);
    }
    return cache.get(key);
  }

  function terrainOcclusions(world) {
    if (!world?.extent) return [];
    const base = terrain(world.seed);
    const {minX,maxX,minY,maxY} = world.extent;
    if (!occlusions.has(base)) occlusions.set(base,new Map());
    const cache=occlusions.get(base);
    const frame=`${minX},${minY}:${maxX},${maxY}`;
    if (cache.has(frame)) return cache.get(frame);
    const results = new Map();
    const nearCity = (x,y) => Math.abs(x-world.center[0]) <= 25 && Math.abs(y-world.center[1]) <= 25;
    for (let cx = Math.floor(minX/12); cx <= Math.floor(maxX/12); cx++) {
      for (let cy = Math.floor(minY/12); cy <= Math.floor(maxY/12); cy++) {
        for (const obj of TerrainDecor.chunk(base,cx,cy)) {
          if (!obj.blocking || obj.height < 30 || !nearCity(obj.x,obj.y)) continue;
          const [sx,sy]=projection([obj.x,obj.y],obj.elevation);
          const half=obj.width*.36, top=sy-obj.height*.88;
          results.set(obj.id,{id:obj.id,silhouette:[[sx-half*.45,top],[sx+half*.45,top],
            [sx+half,top+obj.height*.28],[sx+half,sy-6],[sx+half*.5,sy],[sx-half*.5,sy],
            [sx-half,sy-6],[sx-half,top+obj.height*.28]]});
        }
      }
    }
    // Sample the exposed front of each steep face in the same projected space as wires.
    for (let x=minX;x<=maxX;x++) for (let y=minY;y<=maxY;y++) {
      if (!nearCity(x,y)) continue;
      const cell=cityTile(world,x,y);
      if (cell.walkable || cell.kind === 'lava') continue;
      const higher=cell.height;
      for (const [dx,dy] of [[1,0],[0,1]]) {
        const lower=cityTile(world,x+dx,y+dy).height;
        if (higher-lower < 11) continue;
        const edge=dx ? [[x+.5,y+.5],[x+.5,y-.5]] : [[x-.5,y+.5],[x+.5,y+.5]];
        const polygon=[...edge.map(point=>projection(point,higher)),
          ...[...edge].reverse().map(point=>projection(point,lower))];
        results.set(`cliff:${x},${y}:${dx},${dy}`,{id:`cliff:${x},${y}:${dx},${dy}`,silhouette:polygon});
      }
    }
    const shapes=[...results.values()];
    if (cache.size>=16) cache.delete(cache.keys().next().value);
    cache.set(frame,shapes);
    return shapes;
  }

  return {terrain, engine:() => createAdaptiveEngine({
    world:terrainWorld, tile:cityTile, height:(world,x,y)=>TerrainWorld.tile(terrain(world.seed),x,y).height,
    footprint, obstacles:terrainOcclusions, matchesWorld,
  })};
})();

globalThis.AdaptiveEngine = TerrainCity.engine();
