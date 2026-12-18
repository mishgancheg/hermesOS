"use strict";

const assert=require("node:assert/strict");
const {test}=require("node:test");
const Frontier=require("../static/playground-infernum/src/p3-frontier.js");
const City=require("../static/playground-infernum/src/p5-city.js");

const world={seed:120,version:1,cityAnchor:[15,16],chunkSize:12};
const flat=()=>({height:15,slope:0,walkable:true,buildable:true});
global.TerrainWorld={tile:flat};
const layout={buildings:[{id:"hermes",x:15,y:16,size:5},{id:"telegram",x:18,y:23,size:3}],routes:[]};
const place=(state,x,y)=>Frontier.place({world,state,layout,kind:"watch",x,y,provider:{tile:flat}});

test("demolition frees the planned footprint and preserves other visibility and process buildings",()=>{
  const first=place(Frontier.create(world),27,16);
  assert.ok(first.ok&&first.revealed>0);
  const second=place(first.state,34,16);
  assert.ok(second.ok&&second.revealed>0);
  const {state}=second;
  const remove=(id,expectedRevision=state.revision)=>Frontier.remove({world,state,id,expectedRevision});
  for (const id of ["hermes","telegram","internet","planned-120-999"]) {
    assert.deepEqual(remove(id),{ok:false,reason:"protected",state});
  }
  assert.equal(remove(first.placement.id,first.state.revision).reason,"stale");

  const removed=remove(first.placement.id);
  assert.equal(removed.ok,true);
  assert.ok(removed.concealed>0);
  assert.deepEqual(removed.state.placements,[second.placement]);
  assert.equal(state.placements.length,2);
  assert.equal(Frontier.visible(removed.state,15,16),true);
  assert.equal(Frontier.visible(removed.state,42,16),true);
  assert.equal(Frontier.visible(removed.state,27,24),false);
  assert.equal(Frontier.visible(state,27,24),true);
  assert.equal(Frontier.check({world,state:removed.state,layout,kind:"watch",x:27,y:16,provider:{tile:flat}}).ok,true);

  const restored=Frontier.create(world,JSON.stringify(removed.state));
  assert.deepEqual(restored,removed.state);
  assert.equal(Frontier.visible(restored,27,24),false);
  const rebuilt=place(restored,27,16);
  assert.equal(rebuilt.placement.id,"planned-120-4");
  assert.deepEqual(Frontier.create(world,JSON.stringify(rebuilt.state)),rebuilt.state);
});

test("P8 copies existing state on use, persists a removal and keeps the previous journal readable",async()=>{
  const first=place(Frontier.create(world),27,16);
  const removed=Frontier.remove({world,state:first.state,id:first.placement.id,expectedRevision:1});
  const stored=new Map([["p3:frontier:120",JSON.stringify(first.state)]]);
  global.adaptiveLayouts=key=>({read:async()=>stored.get(key)??null,save:value=>stored.set(key,value)});
  require("../static/playground-infernum/src/p8-demolition.js");
  const versioned=global.CitadelDemolition.storage;
  const priorOptions={seed:120,storage:global.adaptiveLayouts("p5:city:120")};
  const old=City.createCityJournal(priorOptions);
  await old.ready;
  assert.ok(old.recordPlacement(first));
  const priorJournal=stored.get("p5:city:120");
  const priorFrontier=stored.get("p3:frontier:120");

  const frontierStorage=versioned("frontier",120);
  assert.equal(await frontierStorage.read(),priorFrontier);
  frontierStorage.save(JSON.stringify(removed.state));
  assert.equal(stored.get("p3:frontier:120"),priorFrontier);
  assert.deepEqual(Frontier.create(world,await frontierStorage.read()).placements,[]);

  const options={seed:120,storage:versioned("city",120)};
  const journal=City.createCityJournal(options);
  await journal.ready;
  assert.equal(journal.history[0].kind,"placed");
  assert.ok(journal.recordRemoval(removed));
  assert.equal(journal.recordRemoval(removed),false);
  assert.equal(stored.get("p5:city:120"),priorJournal);
  const reopened=City.createCityJournal(options);
  await reopened.ready;
  assert.deepEqual(reopened.history.map(entry=>entry.kind),["placed","removed"]);
  assert.equal(reopened.history[1].concealed,removed.concealed);
});
