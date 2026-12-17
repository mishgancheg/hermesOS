"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");

function terrain() {
  const source=path.join(__dirname,"../static/playground-infernum/src");
  const files=["terrain-geography.js","terrain-hydrology.js","terrain-world.js"];
  const code=files.map((file)=>fs.readFileSync(path.join(source,file),"utf8")).join("\n");
  return vm.runInThisContext(`(() => {${code}\nreturn {world:TerrainWorld,hydrology:TerrainHydrology};})()`,
    {filename:"terrain-test-bundle.js"});
}

const {world:Terrain,hydrology:Hydrology}=terrain();
const seeds=[0,1,7,19,73,120,413,779,2026,4294967295];
const axes=[[1,0],[0,1],[-1,0],[0,-1]];
const epsilon=1e-8;
const data=(value)=>JSON.stringify(value);
const close=(a,b,tolerance=epsilon)=>Math.abs(a-b)<=tolerance;

test("three fixed 120 degree sectors blend smoothly in world space",()=>{
  for (const seed of seeds) {
    const world=Terrain.create(seed);
    const {rotation,sectorAngle}=world.config;
    assert.ok(close(sectorAngle*3,2*Math.PI));
    assert.ok(close(rotation,-Math.PI/12));
    const middle=Terrain.biomeWeights(world,0,0);
    assert.ok(Object.values(middle).every((weight)=>close(weight,1/3)));
    for (const [i,biome] of ["steppe","forest","mountain"].entries()) {
      const direction=rotation+(i+.5)*sectorAngle;
      const weights=Terrain.biomeWeights(world,153*Math.cos(direction),153*Math.sin(direction));
      assert.equal(weights[biome],1);
    }
    for (let x=-40;x<=40;x+=4) for (let y=-40;y<=40;y+=5) {
      const weights=Terrain.biomeWeights(world,x,y);
      const adjacent=Terrain.biomeWeights(world,x+.005,y-.005);
      assert.ok(close(Object.values(weights).reduce((sum,value)=>sum+value),1));
      for (const [key,value] of Object.entries(weights)) {
        assert.ok(value>=0&&value<=1&&Math.abs(adjacent[key]-value)<.006);
      }
    }
  }
});

test("ten seeds provide an actual dry connected steppe reserve with four city exits",()=>{
  for (const seed of seeds) {
    const world=Terrain.create(seed);
    const [cx,cy]=world.cityAnchor,radius=world.protectedRadius;
    assert.ok(cx>0&&cy>0&&data(world.worldOrigin)!==data(world.cityAnchor));
    assert.ok(Terrain.footprint(world,cx,cy,[5,5],{steppeOnly:true}).buildable);
    assert.ok(Terrain.footprint(world,cx,cy,[6,4],{steppeOnly:true}).buildable);
    const visited=new Set([`${cx},${cy}`]),queue=[[cx,cy]];
    for (const [x,y] of queue) for (const [dx,dy] of axes) {
      const u=x+dx,v=y+dy,id=`${u},${v}`;
      if (visited.has(id)||Math.hypot(u-cx,v-cy)>=radius-1) continue;
      const tile=Terrain.tile(world,u,v);
      assert.equal(tile.lava,false,`seed=${seed} tile=${id}`);
      if (tile.weights.steppe>=.79&&tile.buildable) {visited.add(id);queue.push([u,v])}
    }
    assert.ok(visited.size>=world.reserve.requiredArea);
    assert.equal(visited.size,world.reserve.eligibleArea);
    assert.ok(world.reserve.footprints["3x3"]>=3&&world.reserve.footprints["5x5"]>=3);
    for (const [dx,dy] of axes) for (let step=0;step<radius;step++) {
      assert.ok(Terrain.tile(world,cx+dx*step,cy+dy*step).walkable);
    }
  }
});

test("negative and positive chunk neighbours share exact corners, weights, routes and material edge codes",()=>{
  for (const seed of [73,120,413]) {
    const world=Terrain.create(seed);
    const left=Terrain.chunk(world,-1,-1),right=Terrain.chunk(world,0,-1),bottom=Terrain.chunk(world,-1,0);
    assert.equal(left.vertices.length,169);
    assert.equal(left.tiles.length,144);
    for (let i=0;i<13;i++) {
      const rightEdge=i*13+12,leftEdge=i*13;
      assert.equal(left.vertices[rightEdge],right.vertices[leftEdge]);
      assert.equal(data(left.vertexWeights[rightEdge]),data(right.vertexWeights[leftEdge]));
      assert.equal(left.vertices[12*13+i],bottom.vertices[i]);
      assert.equal(data(left.vertexWeights[12*13+i]),data(bottom.vertexWeights[i]));
      if (i===12) continue;
      assert.equal(left.tiles[i*12+11].edgeCodes[1],right.tiles[i*12].edgeCodes[3]);
      assert.equal(left.tiles[11*12+i].edgeCodes[2],bottom.tiles[i].edgeCodes[0]);
    }
    const planned=left.hydrology.rivers.find((river)=>river.id==="lava/0/0/main");
    assert.equal(data(planned),data(right.hydrology.rivers.find((river)=>river.id===planned.id)));
    assert.equal(data(planned),data(bottom.hydrology.rivers.find((river)=>river.id===planned.id)));
    for (const tile of [...left.tiles,...right.tiles,...bottom.tiles]) {
      assert.equal(data(tile),data(Terrain.tile(world,tile.x,tile.y)));
    }
  }
});

test("seed, chunk reload, order and explored revisions do not move terrain or resource masks",()=>{
  const first=Terrain.create(120),other=terrain().world,second=other.create(120);
  const direct=[Terrain.chunk(first,-1,-1),Terrain.chunk(first,0,-1)];
  const reversed=[other.chunk(second,0,-1),other.chunk(second,-1,-1)].reverse();
  assert.equal(data(first),data(second));
  assert.equal(data(direct),data(reversed));
  const expanded={...first,explorationRevision:3,visited:[[0,0],[1,1],[2,1],[-2,-1]],layoutId:"demo-1"};
  assert.equal(data(Terrain.chunk(expanded,-1,-1)),data(direct[0]));
  assert.notEqual(data(Terrain.chunk(Terrain.create(73),-1,-1).vertices),data(direct[0].vertices));
  assert.notEqual(data(Hydrology.region(Terrain.create(73),0,0)),data(Hydrology.region(first,0,0)));
});

test("ten finite drainages have linked sources, river endpoints, flat terminal lake and measured falls",()=>{
  for (const seed of seeds) {
    const world=Terrain.create(seed);
    const model=Hydrology.region(world,0,0);
    assert.ok(model.rivers.length>=1&&model.waterfalls.length>=1);
    const lake=model.lakes[0];
    assert.equal(lake.kind,"terminal-basin");
    assert.ok(!Terrain.footprint(world,lake.x,lake.y,[3,3]).buildable);
    for (const [x,y] of [[lake.x,lake.y],[lake.x+1,lake.y],[lake.x,lake.y-1]]) {
      const sample=Terrain.tile(world,x,y);
      assert.equal(sample.hydrologyId,lake.id);
      assert.equal(sample.lavaHeight,lake.height);
      assert.equal(sample.walkable,false);
    }
    for (const river of model.rivers) {
      assert.ok(river.sourceId&&river.points.length>=2);
      const end=river.points.at(-1);
      if (river.to.type==="lake") {
        assert.equal(river.to.id,lake.id);
        assert.ok(close(end.x,lake.x)&&close(end.y,lake.y)&&close(end.height,lake.height));
      } else {
        const trunk=model.rivers.find((item)=>item.id===river.to.id);
        assert.ok(trunk.points.some((point)=>close(point.x,end.x)&&close(point.y,end.y)&&close(point.height,end.height)));
      }
      for (const [i,p] of river.points.entries()) {
        assert.ok(p.width>0&&p.flow>=1);
        if (i>0) {
          const previous=river.points[i-1];
          assert.ok(p.height<=previous.height+epsilon);
          assert.ok(p.flow>=previous.flow);
          assert.ok(Math.hypot(p.x-previous.x,p.y-previous.y)<=4);
          for (let step=0;step<=4;step++) {
            const x=previous.x+(p.x-previous.x)*step/4,y=previous.y+(p.y-previous.y)*step/4;
            assert.ok(Math.hypot(x-world.cityAnchor[0],y-world.cityAnchor[1])>world.protectedRadius+2);
          }
        }
      }
    }
    assert.ok(model.waterfalls.every((item)=>item.drop>=5.4&&close(item.drop,item.top.height-item.bottom.height)));
    for (const node of model.confluences) assert.equal(node.flow,2);
    assert.ok(Terrain.landmarks(world).some((item)=>item.id==="waterfall"));
  }
});
