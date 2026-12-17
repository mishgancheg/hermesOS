const assert = require('node:assert/strict');
const {test} = require('node:test');

require('../static/playground-infernum/src/adaptive-quality.js');
require('../static/playground-infernum/src/adaptive-engine.js');

const {generate, degrade, grow, demoTopology, tile, decoration} = AdaptiveEngine;
const algorithms = ['A', 'B', 'C'];
const seed = 120;
const topology = demoTopology();
const locations = layout => Object.fromEntries(layout.buildings.map(({id, x, y}) => [id, [x, y]]));

test('all three algorithms exercise two initial states and opt into a clean new layout', () => {
  const distinct = new Set();
  for (const algorithm of algorithms) {
    const options = {algorithm, seed, topology};
    const ordered = generate(options);
    const overloaded = degrade({...options, world:ordered.world});
    const rebuilt = generate({...options, world:overloaded.world, previous:overloaded.layout});
    assert.deepEqual(generate(options).layout, ordered.layout);
    assert.equal(ordered.metrics.q, 0);
    assert.ok(overloaded.metrics.q > 5);
    assert.ok(overloaded.metrics.counts.occ >= 3);
    assert.equal(rebuilt.metrics.q, 0);
    assert.ok(rebuilt.metrics.moved > 0);
    assert.deepEqual(overloaded.world.exploredChunks, ordered.world.exploredChunks);
    assert.deepEqual(rebuilt.world.exploredChunks, ordered.world.exploredChunks);
    assert.equal(overloaded.metrics.baselineKey, rebuilt.metrics.baselineKey);
    for (const result of [ordered, overloaded, rebuilt]) {
      assert.equal(AdaptiveQuality.validate(result).valid, true);
      assert.deepEqual(locations(result.layout).hermes, [0, 0]);
      assert.deepEqual(result.topology, topology);
      assert.deepEqual(result.layout.routes.map(({id, from, to, endpoint, type}) =>
        ({id, from, to, endpoint, type})), topology.edges.map(({id, from, to, endpoint, type}) =>
        ({id, from, to, endpoint, type})));
    }
    distinct.add(JSON.stringify(locations(ordered.layout)));
  }
  assert.equal(distinct.size, 3);
});

test('normal growth reserves space for rectangles, preserves terrain and keeps existing positions', () => {
  const service = {id:'analytics', group:'analysis', name:'Аналитика', size:6, footprint:[6, 4], width:92, height:96};
  const request = {id:'analytics-request', from:'hermes', to:service.id, type:'request', endpoint:'GET /demo/analytics', weight:2};
  const response = {id:'analytics-response', from:service.id, to:'hermes', type:'response', endpoint:request.endpoint, weight:1.6};
  let expansions = 0;
  for (const algorithm of algorithms) {
    const ordered = generate({algorithm, seed, topology});
    const expanded = grow({...ordered, algorithm, service, edges:[request, response]});
    assert.equal(expanded.metrics.q, 0);
    assert.equal(expanded.metrics.moved, 0);
    const after = locations(expanded.layout);
    for (const [id, position] of Object.entries(locations(ordered.layout))) assert.deepEqual(after[id], position);
    assert.deepEqual(expanded.layout.buildings.find(({id}) => id === service.id).footprint, [6, 4]);
    const {chunkSize, exploredChunks} = ordered.world;
    if (expanded.world.exploredChunks.length > exploredChunks.length) expansions++;
    for (const [cx, cy] of exploredChunks) {
      assert.ok(expanded.world.exploredChunks.some(([x, y]) => x === cx && y === cy));
      for (let x = cx * chunkSize; x < (cx + 1) * chunkSize; x++) {
        for (let y = cy * chunkSize; y < (cy + 1) * chunkSize; y++) {
          assert.deepEqual(tile(expanded.world, x, y), tile(ordered.world, x, y));
          assert.equal(decoration(expanded.world, x, y), decoration(ordered.world, x, y));
        }
      }
    }
  }
  assert.ok(expansions > 0);
});
