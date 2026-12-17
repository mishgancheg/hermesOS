"use strict";

const assert = require("node:assert/strict");
const {test} = require("node:test");
globalThis.TerrainAssetCatalog = require("../static/playground-infernum/src/terrain-art/catalog.json");
globalThis.TerrainWorld = {
  tile(world,x,y) {
    const angle=Math.atan2(y,x);
    const biome=angle<-.95?"mountain":angle>1.3?"forest":"steppe";
    const lava=x===-6;
    return {biome,weights:{[biome]:1},height:Math.hypot(x,y),elevation:.2,
      slope:.08,water:false,lava,bank:x===-5 || x===-7,riverDistance:Math.abs(x+6),
      buildable:!lava,walkable:!lava,reserved:Math.hypot(x-4,y-4)<world.protectedRadius};
  },
};
require("../static/playground-infernum/src/terrain-decor.js");
const decor=globalThis.TerrainDecor;
const world=(seed) => ({seed,chunkSize:12,cityAnchor:[4,4],protectedRadius:4});
const coords=[[-1,-1],[-1,0],[0,-1],[0,0],[1,-1],[-1,1],[0,1],[1,1]];
const id=([x,y]) => x+","+y;

test("the same seed owns and generates the same negative-boundary objects in either load order",() => {
  const forward=world(120), backward=world(120);
  const normal=Object.fromEntries(coords.map(([x,y]) => [id([x,y]),decor.chunk(forward,x,y)]));
  const reversed=Object.fromEntries([...coords].reverse().map(([x,y]) => [id([x,y]),decor.chunk(backward,x,y)]));
  assert.deepEqual(normal,reversed);
  const items=Object.values(normal).flat();
  assert.ok(items.length>12);
  assert.equal(new Set(items.map(({id:entity}) => entity)).size,items.length);
  for(const [chunk,objects] of Object.entries(normal)){
    assert.ok(objects.every(({x,y}) => id([Math.floor(x/12),Math.floor(y/12)])===chunk));
  }
});

test("twelve seeds preserve lava, city-reserve and cross-chunk footprint exclusion",() => {
  const signatures=new Set();
  for(const seed of [0,1,7,30,73,120,121,413,506,908,1177,2147483647]){
    const map=world(seed);
    const objects=coords.flatMap(([x,y]) => decor.chunk(map,x,y));
    signatures.add(JSON.stringify(objects));
    assert.ok(objects.some(({blocking}) => blocking));
    for (const [i,item] of objects.entries()) {
      const [width,height]=item.footprint;
      assert.ok(!item.blocking || Math.hypot(item.x-4,item.y-4)>=4);
      assert.ok(!item.blocking || !decor.at(map,4,4).occluder);
      for (let x=Math.floor(item.x-width/2+.5);x<=Math.ceil(item.x+width/2-.5);x++){
        for (let y=Math.floor(item.y-height/2+.5);y<=Math.ceil(item.y+height/2-.5);y++){
          assert.ok(!TerrainWorld.tile(map,x,y).lava, item.id);
        }
      }
      for (const peer of objects.slice(i+1)){
        assert.ok(Math.hypot(peer.x-item.x,peer.y-item.y)>=item.radius+peer.radius, item.id+" : "+peer.id);
      }
    }
    const blocker=objects.find((item) => item.blocking);
    assert.equal(decor.at(map,blocker.x,blocker.y).occluder.id,blocker.id);
    assert.deepEqual(decor.at(map,4,4),{walkable:true,buildable:true,occluder:null});
  }
  assert.equal(signatures.size,12);
});
