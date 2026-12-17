"use strict";

const handlePriorP3Message=self.onmessage;
const p3Caches=new Map();

function p3Cache(world) {
  const key=`${world.version}:${world.seed}`;
  if (!p3Caches.has(key)) {
    if (p3Caches.size>=2) p3Caches.delete(p3Caches.keys().next().value);
    p3Caches.set(key,new P3Frontier.ChunkCache(world));
  }
  return p3Caches.get(key);
}

async function p3Reply(request) {
  const started=performance.now();
  const world=TerrainCity.terrain(request.seed);
  if (request.action==="p3.plan") return {world,planMs:performance.now()-started};
  const cache=p3Cache(world);
  if (request.action==="p3.cache.restore") return {restored:await cache.restore(request.raw)};
  if (request.action==="p3.cache.serialize") return {raw:await cache.serialize()};
  const frontier=P3Frontier.create(world,request.frontier);
  const wanted=P3Frontier.visibleChunks(frontier,(request.positions??[]).slice(0,12));
  let hitCount=0,generatedCount=0,buildMs=0;
  const chunks=wanted.map(([cx,cy])=>{
    const saved=cache.get(cx,cy);
    if (saved) {hitCount++;return saved}
    const timestamp=performance.now();
    const chunk={...TerrainWorld.chunk(world,cx,cy),decor:TerrainDecor.chunk(world,cx,cy)};
    buildMs+=performance.now()-timestamp;generatedCount++;
    cache.put(chunk);
    return chunk;
  });
  return {chunks,hitCount,generatedCount,chunkMs:generatedCount?buildMs/generatedCount:0};
}

self.onmessage=(event)=>{
  const {action,id}=event.data;
  if (!["p3.plan","p3.chunks","p3.cache.restore","p3.cache.serialize"].includes(action)) {
    handlePriorP3Message(event);
    return;
  }
  p3Reply(event.data).then((result)=>self.postMessage({id,result}),
    (error)=>self.postMessage({id,error:error.message}));
};
