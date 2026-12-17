"use strict";

const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const vm=require("node:vm");
const {test}=require("node:test");
const Frontier=require("../static/playground-infernum/src/p3-frontier.js");

const world={seed:120,version:1,cityAnchor:[15,16],chunkSize:12};
const flat=()=>({height:15,slope:0,walkable:true,buildable:true});
const layout={buildings:[{id:"hermes",x:15,y:16,size:5}],routes:[],quality:{q:3,d:3}};
const plain=(value)=>JSON.parse(JSON.stringify(value));

function mockChunk(value,cx,cy) {
  const size=value.chunkSize;
  const weights={forest:0,steppe:1,mountain:0};
  return {id:`${value.version}:${value.seed}:${cx}:${cy}`,cx,cy,
    tiles:Array.from({length:size*size},(_,i)=>({x:cx*size+i%size,y:cy*size+Math.floor(i/size),
      height:15,weights,walkable:true,buildable:true})),
    vertices:Array((size+1)**2).fill(15),vertexWeights:Array((size+1)**2).fill(weights),decor:[],
    hydrology:{rivers:[],lakes:[],waterfalls:[],confluences:[]}};
}

test("the starting fog belongs to Hermes, independent of any camera view",()=>{
  const state=Frontier.create(world);
  assert.ok(Frontier.visible(state,15,16));
  assert.ok(Frontier.visible(state,29,16));
  assert.equal(Frontier.visible(state,30,16),false);
  assert.equal(Frontier.visible(state,0,0),false);
  const all=Frontier.visibleChunks(state);
  assert.equal(all.length,9);
  assert.deepEqual(Frontier.visibleChunks(state,[[1,1],[9,9],[-8,-7],[1,1]]),[[1,1]]);
  assert.deepEqual(Frontier.visibleChunks(state),all);
  assert.deepEqual(state.placements,[]);
});

test("a valid planned structure extends fog from its own position without changing the prior city",()=>{
  const state=Frontier.create(world);
  const current=JSON.stringify(layout);
  const options={world,state,layout,kind:"watch",x:27,y:16,provider:{tile:flat}};
  const inspected=Frontier.check(options);
  assert.equal(inspected.ok,true);
  assert.equal(state.revision,0);
  assert.equal(Frontier.visible(state,33,16),false);
  const result=Frontier.place({...options,expectedRevision:0});
  assert.ok(result.ok&&result.revealed>0&&result.placement.planned);
  assert.equal(result.placement.id,"planned-120-1");
  assert.equal(Frontier.visible(result.state,33,16),true);
  assert.equal(Frontier.visible(state,33,16),false);
  assert.equal(result.state.revision,1);
  assert.equal(state.revision,0);
  assert.equal(JSON.stringify(layout),current);
  assert.equal(Frontier.place({...options,state:result.state,expectedRevision:0}).reason,"stale");
  assert.equal(Frontier.place({...options,state:result.state}).reason,"occupied");
  assert.equal(Frontier.layoutClear(result.state,layout),true);
  assert.equal(Frontier.layoutClear(result.state,{...layout,buildings:[...layout.buildings,
    {id:"future",x:27,y:16,footprint:[3,3]}]}),false);
});

test("placement guards unexplored footprints, castle, lanes, slope, lava, obstacles and access",()=>{
  const state=Frontier.create(world);
  const options={world,state,layout,kind:"records",x:23,y:16,provider:{tile:flat}};
  assert.equal(Frontier.check({...options,x:29}).reason,"unexplored");
  assert.equal(Frontier.check({...options,layout:undefined,x:15}).reason,"occupied");
  assert.equal(Frontier.check({...options,layout:{...layout,routes:[{points:[[10,16],[33,16]]}]}}).reason,"connection");
  assert.equal(Frontier.check({...options,layout:{...layout,routes:[{visualPoints:[[90,390],[240,390]]}]}}).reason,"route-obscured");
  assert.equal(Frontier.check({...options,provider:{tile:()=>({...flat(),slope:3.5})}}).reason,"slope");
  assert.equal(Frontier.check({...options,provider:{tile:()=>({...flat(),kind:"lava",buildable:false})}}).reason,"lava");
  assert.equal(Frontier.check({...options,provider:{tile:flat,decor:()=>({walkable:false,buildable:false})}}).reason,"obstacle");
  const barrier=(_world,x)=>({...flat(),walkable:x!==20,buildable:x!==20});
  assert.equal(Frontier.check({...options,provider:{tile:barrier}}).reason,"unreachable");
  const broadSlope=(_world,x)=>({...flat(),height:x*3.1+(x===24 ? .1 : 0)});
  assert.equal(Frontier.check({...options,provider:{tile:broadSlope}}).reason,"slope");
});

test("placement saves are versioned, geometric and isolated by seed",()=>{
  global.TerrainWorld={tile:flat};
  const state=Frontier.create(world);
  const result=Frontier.place({world,state,layout,kind:"watch",x:27,y:16,provider:{tile:flat}});
  assert.ok(result.ok);
  assert.deepEqual(Frontier.create(world,JSON.stringify(result.state)),result.state);
  assert.equal(Frontier.create({...world,seed:121},result.state).revision,0);
  assert.equal(Frontier.create({...world,version:2},result.state).revision,0);
  const corrupt={...result.state,placements:[{...result.placement,x:80}]};
  assert.equal(Frontier.create(world,corrupt).revision,0);
  const duplicate={...result.state,placements:[result.placement,{...result.placement,id:"planned-120-2"}]};
  assert.equal(Frontier.create(world,duplicate).revision,1);
});

test("bounded compressed terrain cache discards stale and broken entries and restores warm chunks",async()=>{
  const original=new Frontier.ChunkCache(world,{limit:2});
  const a=mockChunk(world,0,0),b=mockChunk(world,1,1),c=mockChunk(world,-1,0);
  assert.ok(original.put(a)&&original.put(b)&&original.get(...[0,0])&&original.put(c));
  assert.equal(original.get(1,1),undefined);
  assert.equal(original.put({...c,vertices:[0]}),false);
  const archive=await original.serialize();
  const warm=new Frontier.ChunkCache(world);
  assert.equal(await warm.restore(archive),2);
  assert.deepEqual(warm.get(-1,0),c);
  assert.equal(await new Frontier.ChunkCache({...world,seed:121}).restore(archive),0);
  assert.equal(await new Frontier.ChunkCache({...world,version:2}).restore(archive),0);
  assert.equal(await warm.restore("gz:wrong payload"),0);
  assert.equal(await warm.restore('{"seed":120,"version":1,"terrainVersion":1,"chunks":[null]}'),0);
});

test("P3 worker skips unknown terrain and sends cache hits after a new worker restores",async()=>{
  const dir=path.join(__dirname,"../static/playground-infernum/src");
  function worker() {
    let response,created=0;
    const self={onmessage:(event)=>response({forwarded:event.data.action}),postMessage:(data)=>response(data)};
    const runtime=vm.createContext({self,performance,btoa,atob,Blob,Response,TextDecoder,CompressionStream,DecompressionStream,
      TerrainCity:{terrain:()=>world},TerrainWorld:{tile:flat,chunk:(...args)=>{created++;return mockChunk(...args)}},TerrainDecor:{chunk:()=>[],at:()=>null}});
    for (const file of ["p3-frontier.js","p3-worker.js"]) vm.runInContext(fs.readFileSync(path.join(dir,file),"utf8"),runtime);
    return {send:(action,data={})=>new Promise((resolve)=>{response=resolve;self.onmessage({data:{id:5,seed:120,action,...data}})}),
      created:()=>created};
  }
  const cold=worker();
  assert.equal((await cold.send("p3.plan")).result.world.cityAnchor[0],15);
  assert.equal((await cold.send("city.restore")).forwarded,"city.restore");
  const positions=[[1,1],[20,20]];
  const first=(await cold.send("p3.chunks",{positions})).result;
  assert.deepEqual(plain(first.chunks.map(({cx,cy})=>[cx,cy])),[[1,1]]);
  assert.equal(first.generatedCount,1);
  assert.equal(first.hitCount,0);
  const raw=(await cold.send("p3.cache.serialize")).result.raw;
  const warm=worker();
  assert.equal((await warm.send("p3.cache.restore",{raw})).result.restored,1);
  const after=(await warm.send("p3.chunks",{positions})).result;
  assert.equal(after.hitCount,1);
  assert.equal(warm.created(),0);
  const placed=Frontier.place({world,state:Frontier.create(world),layout,kind:"watch",x:27,y:16,provider:{tile:flat}});
  const newlyVisible=Frontier.visibleChunks(placed.state).find(([cx,cy])=>!Frontier.visibleChunks(Frontier.create(world),[[cx,cy]]).length);
  assert.ok(newlyVisible);
  assert.equal((await warm.send("p3.chunks",{positions:[newlyVisible]})).result.chunks.length,0);
  assert.equal((await warm.send("p3.chunks",{positions:[newlyVisible],frontier:placed.state})).result.chunks.length,1);
});
