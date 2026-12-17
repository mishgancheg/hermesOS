const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {test} = require('node:test');
const vm = require('node:vm');

const source = join(__dirname, '../static/playground-infernum/src');
const context = vm.createContext({performance,
  TerrainAssetCatalog:JSON.parse(readFileSync(join(source,'terrain-art/catalog.json'),'utf8'))});
for (const name of ['terrain-geography','terrain-hydrology','terrain-world','terrain-decor',
  'adaptive-quality','adaptive-engine','terrain-city']) {
  vm.runInContext(readFileSync(join(source,`${name}.js`),'utf8'),context,{filename:`${name}.js`});
}
const {AdaptiveEngine, AdaptiveQuality, TerrainCity} = context;
const TerrainWorld = vm.runInContext('TerrainWorld',context);
const plain = value => JSON.parse(JSON.stringify(value));

test('existing algorithms use the terrain provider and preserve topology and elevation', () => {
  const topology = AdaptiveEngine.demoTopology();
  for (const [seed,algorithm] of [[120,'A'],[73,'B'],[413,'C']]) {
    const terrain = TerrainCity.terrain(seed);
    const {layout,world,metrics} = AdaptiveEngine.generate({algorithm,seed,topology});
    const hermes=layout.buildings.find(building=>building.id==='hermes');
    assert.deepEqual([hermes.x,hermes.y],plain(terrain.cityAnchor));
    assert.notDeepEqual([hermes.x,hermes.y],plain(terrain.worldOrigin));
    assert.equal(hermes.elevationPx,TerrainWorld.height(terrain,hermes.x,hermes.y));
    assert.equal(AdaptiveEngine.matchesWorld(world),true);
    assert.equal(AdaptiveQuality.validate({layout,world,topology}).valid,true);
    assert.equal(metrics.q,0);
    assert.deepEqual(plain(layout.routes.map(route=>[route.id,route.from,route.to])),
      plain(topology.edges.map(edge=>[edge.id,edge.from,edge.to])));
    for (const building of layout.buildings) {
      assert.equal(TerrainWorld.footprint(terrain,building.x,building.y,building.footprint).buildable,true);
    }
    for (const route of layout.routes) {
      assert.ok(route.points.every(([x,y])=>AdaptiveEngine.tile(world,x,y).walkable));
      const [x,y]=route.points[0];
      assert.ok(Math.abs(route.visualPoints[0][1]-(x+y)*11.5+TerrainWorld.height(terrain,x,y)-route.lane)<1e-8);
    }
  }
});

test('terrain diagnostics rebuild with a fixed anchor, unchanged world and lower disorder', () => {
  const seed = 120;
  const topology=AdaptiveEngine.demoTopology();
  const terrain=TerrainCity.terrain(seed);
  const before=plain(TerrainWorld.chunk(terrain,0,0));
  const ordered=AdaptiveEngine.generate({seed,topology});
  const stale=AdaptiveEngine.degrade({seed,topology,world:ordered.world});
  const rebuilt=AdaptiveEngine.generate({seed,topology,world:stale.world,previous:stale.layout});
  assert.ok(AdaptiveQuality.disorder(stale.metrics,rebuilt.metrics).d>5);
  assert.equal(AdaptiveQuality.disorder(rebuilt.metrics,ordered.metrics).d,0);
  assert.ok(rebuilt.metrics.moved>0);
  assert.deepEqual(plain(stale.world.exploredChunks),plain(rebuilt.world.exploredChunks));
  assert.deepEqual(plain(TerrainWorld.chunk(terrain,0,0)),before);
});
