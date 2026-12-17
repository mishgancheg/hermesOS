"use strict";

const assert=require("node:assert/strict");
const {test}=require("node:test");
const City=require("../static/playground-infernum/src/p5-city.js");
const Frontier=require("../static/playground-infernum/src/p3-frontier.js");

const stamp="2026-12-17T02:10:00.000Z";
const world={seed:120,version:1,cityAnchor:[15,16],chunkSize:12};
const building={id:"planned-120-1",name:"Дозорный пост",planned:true,x:11,y:4};
const committed={ok:true,placement:building,state:{placements:[building]},revealed:122};

function store(old=null) {
  let value=old;
  return {read:async()=>value,save:(raw)=>{value=raw},readSync:()=>value};
}

test("journal reloads real placement, rebuild and rollback in the saved order",async()=>{
  const storage=store();
  const fixture={seed:120,storage,clock:()=>stamp};
  const journal=City.createCityJournal(fixture);
  // A placement can finish before the asynchronous preview state read.
  assert.ok(journal.recordPlacement(committed));
  assert.ok(!journal.recordPlacement({...committed,ok:false}));
  await journal.ready;
  assert.ok(journal.recordRebuild({revision:2,moved:4}));
  assert.ok(journal.recordRollback({revision:3}));
  assert.ok(!journal.recordRebuild({revision:"draft"}));
  assert.ok(!journal.recordPlacement(committed));
  const reopened=City.createCityJournal(fixture);
  await reopened.ready;
  assert.deepEqual(reopened.history,journal.history);
  assert.deepEqual(reopened.history.map(entry=>[entry.kind,entry.at]),[["placed",stamp],["rebuilt",stamp],["rollback",stamp]]);
  assert.equal(reopened.history[0].revealed,122);
  assert.equal(reopened.history[1].moved,4);
  const anotherWorld=City.createCityJournal({...fixture,seed:121});
  await anotherWorld.ready;
  assert.deepEqual(anotherWorld.history,[]);
});

test("placement recovery preserves unknown time and enriches a just-committed record exactly once",async()=>{
  const storage=store("invalid saved JSON");
  const journal=City.createCityJournal({seed:120,storage,clock:()=>stamp});
  await journal.ready;
  journal.recover([building]);
  assert.equal(journal.history[0].at,null);
  assert.equal(journal.history[0].revealed,null);
  assert.ok(journal.recordPlacement(committed));
  assert.equal(journal.history[0].at,stamp);
  assert.equal(journal.history[0].revealed,122);
  assert.equal(journal.history.length,1);
  journal.recover([building]);
  assert.equal(journal.history.length,1);
  for (let revision=1;revision<=90;revision++) journal.recordRebuild({revision,moved:0});
  assert.equal(journal.history.length,80);
  const reopened=City.createCityJournal({seed:120,storage,clock:()=>stamp});
  await reopened.ready;
  reopened.recover([building]);
  assert.equal(reopened.history.length,80);
  assert.equal(reopened.history.at(-1).revision,90);
  assert.equal(reopened.history.some(entry=>entry.kind==="placed"),false);
});

test("agent registry keeps the exact demo data and leaves unavailable live roster empty",()=>{
  const topology={services:[{id:"hermes",name:"Hermes",units:[{id:"coordinator",name:"Координация",rank:"III"}]}]};
  const runtime={services:{hermes:{units:[{id:"coordinator",name:"Координация",rank:"III",status:"idle"}]}}};
  const demonstration=City.agentRoster({topology,runtime});
  assert.equal(demonstration.source,"demo");
  assert.deepEqual(demonstration.agents.map(item=>[item.name,item.rank,item.status,item.model,item.task]),
    [["Координация","III","idle","",""]]);

  const live={version:1,demo:false,observedAt:stamp,topologySnapshot:topology,
    runtimeState:{services:{hermes:{unitsAvailable:false,units:[]}}}};
  assert.deepEqual(City.agentRoster({topology,runtime,snapshot:live}),{source:"live",agents:[],observedAt:stamp});
  const withEvidence={...live,agents:[{id:"observed",name:"Наблюдаемый",serviceId:"hermes",model:"local/test",
    status:"running",task:"Обработка отчёта"},{id:"missing",name:"Unknown",serviceId:"unknown"}]};
  const observed=City.agentRoster({topology,runtime,snapshot:withEvidence});
  assert.equal(observed.agents.length,1);
  assert.deepEqual(observed.agents[0],{id:"observed",name:"Наблюдаемый",serviceId:"hermes",serviceName:"Hermes",
    mapId:"hermes",model:"local/test",status:"running",task:"Обработка отчёта",rank:""});
});

test("catalogue recommendation uses current frontier placement rules without mutating world or city",()=>{
  const frontier=Frontier.create(world);
  const layout={buildings:[{id:"hermes",x:15,y:16,footprint:[5,5]}],routes:[{points:[[6,8],[21,8]]}]};
  const prior=JSON.stringify({world,frontier,layout});
  const emergency=(_world,x,y)=>({height:15,slope:0,walkable:true,buildable:y>3||x>16});
  const provider={tile:emergency,decor:()=>null};
  const opts={world,frontier,layout,kind:"watch",provider,frontierApi:Frontier};
  const site=City.suggestSite(opts);
  assert.ok(site&&site.revision===0);
  assert.ok(Frontier.check({...opts,state:frontier,...site}).ok);
  assert.equal(JSON.stringify({world,frontier,layout}),prior);
  assert.equal(City.suggestSite({...opts,kind:"unregistered"}),null);
  assert.equal(City.suggestSite({...opts,provider:{tile:()=>({height:15,slope:8,buildable:false,walkable:false})}}),null);
});
