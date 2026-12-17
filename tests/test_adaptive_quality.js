"use strict";

const assert = require("node:assert/strict");
const {test} = require("node:test");
require("../static/playground-infernum/src/adaptive-quality.js");
const quality = globalThis.AdaptiveQuality;

const world = {seed:120,version:1,extent:{minX:-30,maxX:30,minY:-30,maxY:30}};
const building = (id,x,y,size=2,width=34,height=30) => ({id,x,y,size,width,height});
const route = (id,from,to,points,options={}) =>
  ({id,from,to,points,type:"request",endpoint:"/demo/"+id,weight:1,...options});

function measured(buildings,routes,changes={}) {
  const topology={version:"test",services:buildings,edges:routes};
  const layout={buildings,routes,buildableTiles:80,availableParcels:4};
  return {topology,layout,world,...changes};
}

const ends=[building("hermes",0,0),building("sink",15,0)];
const main=route("main","hermes","sink",[[2,0],[12,0],[13,0]],{shortestLength:11});
const blocker=(i) => building("tower-"+i,4+i*3,1,1,44,40);

test("foreign projected sprites score continuous hidden runs, including across route vertices", () => {
  const buildings=[...ends,...Array.from({length:3},(_,i) => blocker(i))];
  const segmented={...main,points:[[2,0],[4,0],[5,0],[7,0],[8,0],[10,0],[11,0],[13,0]]};
  const fixture=measured(buildings,[segmented]);
  const score=quality.measure(fixture);
  assert.equal(score.q,6);
  assert.equal(score.counts.occ,3);
  assert.equal(score.length,11);
  assert.equal(quality.validate(fixture).valid,true);
  assert.equal(score.defects.filter(({kind}) => kind==="occ").length,3);
});

test("scores 4, 5 and 6 come from geometry and use a strict configurable threshold", () => {
  const four=[...ends,blocker(0),blocker(1)];
  const five=[...four,building("crowded-a",0,-5,1),building("crowded-b",1,-5,1)];
  const six=[...four,blocker(2)];
  assert.deepEqual([four,five,six].map((buildings) => quality.measure(measured(buildings,[main])).q),[4,5,6]);
  assert.equal(quality.disorder(4,0,5).shouldOffer,false);
  assert.equal(quality.disorder(5,0,5).shouldOffer,false);
  assert.equal(quality.disorder(6,0,5).shouldOffer,true);
  assert.equal(quality.disorder(5,0,4.75).shouldOffer,true);
  assert.equal(quality.disorder(6,0,6).shouldOffer,false);
  for (const invalid of [-1,NaN,Infinity,"5"]) assert.throws(() => quality.disorder(6,0,invalid),RangeError);
});

test("a well placed new service and independent endpoint leave a proven zero unchanged", () => {
  const base=quality.measure(measured(ends,[main]));
  const added=building("added",13,-9);
  const newRoute=route("add","added","sink",[[13,-7],[15,-7],[15,-2]],{shortestLength:7});
  const result=quality.measure(measured([...ends,added],[main,newRoute]));
  assert.equal(base.q,0);
  assert.equal(result.q,0);
  assert.ok(result.length>base.length);
  assert.ok(result.density>base.density);
  assert.equal(quality.disorder(result).d,0);
  assert.equal(quality.disorder(result).proven,true);
  assert.notEqual(result.baselineKey,base.baselineKey);
});

test("crossings, actual crossing bridges, and a continuous overlap are distinguished", () => {
  const sites=[...ends,building("north",7,-7),building("south",7,7)];
  const vertical=route("vertical","north","south",[[7,-5],[7,0],[7,5]]);
  const first=quality.measure(measured(sites,[main,vertical]));
  assert.equal(first.counts.cross,1);
  const gradeSeparated=quality.measure(measured(sites,[main,{...vertical,bridges:[quality.project([7,0])]}]));
  assert.equal(gradeSeparated.counts.cross,0);
  const shared=[...ends];
  const a={...main,visualPoints:[[46,23],[102,51],[181,90.5],[299,149.5]]};
  const b={...main,id:"other",visualPoints:[[46,23],[77,38.5],[150,75],[215,107.5],[299,149.5]]};
  assert.equal(quality.measure(measured(shared,[a,b])).counts.overlap,1);
  const divided={...b,visualPoints:b.visualPoints.map(([x,y]) => [x,y+6])};
  assert.equal(quality.measure(measured(shared,[a,divided])).counts.overlap,0);
});

test("length as cost does not become an absolute visual defect without a measured legal detour", () => {
  const longer={...main,points:[[2,0],[2,5],[13,5],[13,0]]};
  const fixture=measured(ends,[longer]);
  const result=quality.measure(fixture);
  assert.equal(result.length,21);
  assert.equal(result.counts.detour,1);
  assert.equal(quality.measure(measured(ends,[{...longer,shortestLength:20}])).counts.detour,0);
  assert.ok(result.costs.links>quality.measure(measured(ends,[main])).costs.links);
  assert.equal(quality.validate(fixture).valid,true);
});

test("incomparable or unavailable baselines never masquerade as zero disorder", () => {
  const current=quality.measure(measured([...ends,blocker(0)],[main]));
  const stale=quality.measure(measured(ends,[main]));
  assert.equal(quality.disorder(current,stale).d,null);
  assert.equal(quality.disorder(current,null).d,null);
  const estimated=quality.disorder(current,{q:1,baselineKey:current.baselineKey});
  assert.equal(estimated.d,1);
  assert.equal(estimated.proven,false);
  const observed=quality.disorder(current,{q:0,baselineKey:current.baselineKey});
  assert.equal(observed.d,2);
  assert.equal(observed.proven,true);
});

test("hard validation rejects changed identity, direction, blocked cells, missing chunks and moved pins", () => {
  assert.equal(quality.validate(measured(ends,[main])).valid,true);
  const invalid=({layout,topology,world,...rest}) =>
    new Set(quality.validate({topology,layout,world,...rest}).errors.map(({kind}) => kind));
  const fixture=measured(ends,[main]);
  assert.ok(invalid({...fixture,layout:{...fixture.layout,buildings:[ends[1]]}}).has("missing"));
  assert.ok(invalid({...fixture,layout:{...fixture.layout,routes:[{...main,to:"hermes"}]}}).has("direction"));
  assert.ok(invalid({...fixture,layout:{...fixture.layout,routes:[{...main,points:[...main.points].reverse()}]}}).has("ports"));
  const blocked=(x,y) => ({walkable:x!==7 || y!==0,buildable:x!==15 || y!==0});
  const findings=invalid({...fixture,tile:blocked,pinned:{sink:[14,0]}});
  assert.ok(findings.has("blocked-path"));
  assert.ok(findings.has("blocked-footprint"));
  assert.ok(findings.has("pin"));
  assert.ok(invalid({...fixture,world:{...world,chunkSize:10,exploredChunks:[[0,0],[-1,0],[0,-1],[-1,-1]]}}).has("blocked-footprint"));
  const overlap=building("overlap",15,1);
  assert.ok(invalid(measured([...ends,overlap],[main])).has("collision"));
});

test("a stale visual diagnostic does not change hard route validity or movement", () => {
  const buildings=[...ends,blocker(0)];
  const normal={...main,visualPoints:[[46,23],[50,-55],[299,-55],[299,149.5]]};
  const clean=measured(buildings,[normal]);
  const stale={...clean,layout:{...clean.layout,routes:[main]}};
  assert.equal(quality.validate(stale).valid,true);
  assert.equal(quality.measure(clean).counts.occ,0);
  assert.equal(quality.measure(stale).counts.occ,1);
  assert.equal(quality.measure({...stale,previous:clean.layout}).moved,0);
  const shifted={...buildings[2],x:buildings[2].x+3,y:buildings[2].y+4};
  const moved=quality.measure({...measured([...ends,shifted],[main]),previous:clean.layout});
  assert.equal(moved.moved,1);
  assert.equal(moved.maxMovement,5);
  assert.equal(moved.meanMovement,5);
  assert.ok(moved.costs.movement>0);
});
