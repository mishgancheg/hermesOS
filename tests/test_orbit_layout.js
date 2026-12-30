const assert = require('node:assert/strict');
const {test} = require('node:test');
const {performance} = require('node:perf_hooks');

require('../static/orbit/adapter.js');
require('../static/orbit/layout.js');

const {layout, routes, evaluate, optimize, project, demoSnapshot, addDemoModule} = Orbit;
const close = (a, b) => Math.abs(a - b) < 1e-4;
const node = (id, parentId, kind = 'service') => ({id, parentId, kind});
const edge = (id, from, to) => ({id, from, to, endpoint: `endpoint:${id}`, type: 'request', weight: 1});
const graphOf = (nodes, edges = []) => ({nodes, edges, revision: 'test'});
const world = positions => ({positions: Object.fromEntries(positions.map(([id, x, y, r = 5, parentId = null]) => [id, {x, y, r, parentId, envelope: r}]))});

function assertClear(result) {
  const positions = Object.entries(result.positions);
  for (let i = 0; i < positions.length; i++) {
    const [id, a] = positions[i];
    assert.ok(Number.isFinite(a.x) && Number.isFinite(a.y));
    assert.ok(a.x - a.r >= result.bounds.minX - 1e-4 && a.x + a.r <= result.bounds.maxX + 1e-4);
    assert.ok(a.y - a.r >= result.bounds.minY - 1e-4 && a.y + a.r <= result.bounds.maxY + 1e-4);
    for (let j = i + 1; j < positions.length; j++) {
      const [other, b] = positions[j];
      assert.ok(Math.hypot(a.x - b.x, a.y - b.y) >= a.r + b.r - 1e-4, `${id} overlaps ${other}`);
    }
    if (a.parentId !== null) {
      const parent = result.positions[a.parentId];
      assert.ok(close(Math.hypot(a.x - parent.x, a.y - parent.y), a.orbitRadius));
      assert.ok(parent.envelope >= a.orbitRadius + a.envelope - 1e-4);
      assert.ok(a.orbitRadius - a.envelope >= parent.r - 1e-4);
    }
  }
  const siblings = new Map();
  for (const [id, pos] of positions) if (pos.parentId !== null) {
    if (!siblings.has(pos.parentId)) siblings.set(pos.parentId, []);
    siblings.get(pos.parentId).push([id, pos]);
  }
  // Circumscribed subtrees also stay clear while their local phases rotate.
  for (const children of siblings.values()) for (let i = 0; i < children.length; i++) {
    for (let j = i + 1; j < children.length; j++) {
      const [id, a] = children[i], [other, b] = children[j];
      assert.ok(Math.hypot(a.x - b.x, a.y - b.y) >= a.envelope + b.envelope - 1e-4, `${id}'s subtree overlaps ${other}'s`);
      if (!close(a.orbitRadius, b.orbitRadius)) {
        assert.ok(Math.abs(a.orbitRadius - b.orbitRadius) >= a.envelope + b.envelope - 1e-4);
      }
    }
  }
}

test('seeded A/B/C layouts are deterministic, distinct and reserve descendant envelopes', () => {
  const graph = project(demoSnapshot(79));
  const unique = new Set();
  const reversed = {...graph, nodes: [...graph.nodes].reverse(), edges: [...graph.edges].reverse()};
  for (const strategy of ['A', 'B', 'C']) {
    const settings = {strategy, seed: 35};
    const result = layout(graph, settings);
    assert.deepEqual(result, layout(graph, settings));
    assert.deepEqual(result, layout(reversed, settings));
    assert.equal(result.positions.hermes.x, 0);
    assert.equal(result.positions.hermes.y, 0);
    assert.equal(Object.keys(result.positions).length, 79);
    assertClear(result);
    unique.add(JSON.stringify(result.positions));
  }
  assert.equal(unique.size, 3);
});

test('sequential or batched new systems keep the 79 previous positions and fit without collision', () => {
  const original = demoSnapshot(79);
  const initial = project(original);
  const before = layout(initial);
  const more = addDemoModule(addDemoModule(original));
  const first = layout(project(addDemoModule(original)), {}, before);
  const batch = layout(project(more), {}, before);
  const sequential = layout(project(more), {}, first);
  for (const result of [first, batch, sequential]) {
    for (const [id, pos] of Object.entries(before.positions)) {
      assert.equal(result.positions[id].x, pos.x, id);
      assert.equal(result.positions[id].y, pos.y, id);
    }
    assertClear(result);
  }
  const remaining = {...initial, nodes: initial.nodes.filter(node => node.id !== 'internet'),
    edges: initial.edges.filter(edge => edge.from !== 'internet' && edge.to !== 'internet')};
  const afterRemoval = layout(remaining, {}, batch);
  assert.equal(afterRemoval.positions.internet, undefined);
  assertClear(afterRemoval);
});

test('ordinary additions use existing ring slots before creating new rings', () => {
  const graph = graphOf([node('hermes', null, 'core'), node('one', 'hermes')]);
  const before = layout(graph);
  const after = layout({...graph, nodes: [...graph.nodes, node('two', 'hermes')]}, {}, before);
  assert.equal(after.rings.length, before.rings.length);
  assert.deepEqual(after.positions.one, before.positions.one);
  assertClear(after);
});

test('unknown kinds and malformed parent pointers remain visible without discarding cross-system links', () => {
  const graph = graphOf([node('hermes', null, 'core'), node('outside', 'missing', 'unsupported'),
    node('a', 'b'), node('b', 'a')], [edge('cycle', 'a', 'b'), edge('back', 'b', 'a')]);
  const result = layout(graph);
  assert.equal(Object.keys(result.positions).length, 4);
  assert.equal(result.positions.outside.parentId, 'hermes');
  assert.equal(routes(graph, result).length, 2);
  assertClear(result);
});

test('parallel and opposite directed channels retain their canonical IDs and distinct geometry', () => {
  const graph = graphOf([node('hermes', null, 'core'), node('qualified/unit', 'hermes', 'llm')], [
    {...edge('request-a', 'hermes', 'unit'), toId: 'qualified/unit'},
    {...edge('request-b', 'hermes', 'unit'), toId: 'qualified/unit'},
    {...edge('response-a', 'unit', 'hermes'), fromId: 'qualified/unit', type: 'response'},
    edge('loop', 'hermes', 'hermes'),
  ]);
  const original = JSON.stringify(graph);
  const result = layout(graph);
  const paths = routes(graph, result);
  assert.equal(paths.length, 4);
  assert.equal(JSON.stringify(graph), original);
  assert.equal(paths[0].canonicalTo, 'unit');
  assert.equal(paths[0].to, 'qualified/unit');
  assert.equal(paths[2].canonicalFrom, 'unit');
  const lanes = paths.slice(0, 3).map(path => path.lane);
  assert.equal(new Set(lanes).size, 3);
  assert.notDeepEqual(paths[0].points, paths[1].points);
  assert.notDeepEqual(paths[0].points, [...paths[2].points].reverse());
  for (const path of paths) {
    assert.equal(path.endpoint, graph.edges.find(edge => edge.id === path.id).endpoint);
    const a = result.positions[path.from], b = result.positions[path.to];
    assert.ok(close(Math.hypot(path.points[0].x - a.x, path.points[0].y - a.y), a.r));
    const last = path.points.at(-1);
    assert.ok(close(Math.hypot(last.x - b.x, last.y - b.y), b.r));
  }
  assert.equal(evaluate(graph, result, paths).overlap, 0);
});

test('six control-geometry penalties are measured individually', () => {
  const h = edge('h', 'left', 'right'), v = edge('v', 'top', 'bottom');
  const segment = (link, points) => ({...link, points: points.map(([x, y]) => ({x, y}))});
  const line = segment(h, [[-30, 0], [30, 0]]);
  const base = [['left', -35, 0], ['right', 35, 0]];
  const items = [
    ['occ', world([...base, ['obstacle', 0, 0]]), [line], 2],
    ['cross', world([...base, ['top', 0, -35], ['bottom', 0, 35]]), [line, segment(v, [[0, -30], [0, 30]])], 1],
    ['overlap', world(base), [line, {...line, id: 'parallel'}], 1],
    ['crowd', world([['left', 0, 0], ['right', 15, 0]]), [], 1],
    ['detour', world(base), [segment(h, [[-30, 0], [0, 60], [30, 0]])], 1],
    ['space', world([['left', -120, 0], ['right', 120, 0]]), [segment(h, [[-115, 0], [115, 0]])], 1],
  ];
  for (const [name, result, paths, expected] of items) {
    const metrics = evaluate(graphOf([], paths), result, paths);
    assert.equal(metrics[name], 1, name);
    assert.equal(metrics.Q, expected, JSON.stringify(metrics));
  }
  const ambiguous = evaluate(graphOf([], [h]), world(base), [line, segment({...h, id: 'other'}, [[-30, 8], [30, 8]])]);
  assert.equal(ambiguous.overlap, 0);
});

test('optimization uses the current graph revision, never worsens Q, and applies the strict threshold', () => {
  const graph = graphOf([node('hermes', null, 'core'), node('left', 'hermes'), node('right', 'hermes'), node('middle', 'hermes')]);
  const current = world([['hermes', 0, 0, 10], ['left', -20, 0, 10, 'hermes'], ['right', 20, 0, 10, 'hermes'], ['middle', 0, 0, 10, 'hermes']]);
  const result = optimize(graph, {}, current);
  assert.equal(result.currentQuality.Q, 5);
  assert.equal(result.qBest, 0);
  assert.equal(result.d, 5);
  assert.equal(result.shouldOffer, false);
  assert.equal(result.proven, true);
  assert.equal(result.revision, graph.revision);
  assert.equal(optimize(graph, {threshold: 4}, current).shouldOffer, true);
  assertClear(result.layout);
  const demo = project(demoSnapshot(79));
  const alternative = optimize(demo, {seed: 15, strategy: 'C'}, layout(demo, {seed: 15, strategy: 'C'}));
  assert.ok(alternative.qBest <= alternative.currentQuality.Q);
  assert.equal(alternative.d, alternative.currentQuality.Q - alternative.qBest);
  assert.equal(alternative.proven, alternative.qBest === 0);
});

test('actual demo graphs at 79, 250 and 1000 nodes reserve space and produce every channel', () => {
  for (const count of [79, 250, 1000]) {
    const graph = project(demoSnapshot(count));
    const start = performance.now();
    const result = layout(graph);
    const geometryDone = performance.now();
    const paths = routes(graph, result);
    const routed = performance.now();
    const quality = evaluate(graph, result, paths);
    const assessed = performance.now();
    const best = optimize(graph, {}, result);
    const optimized = performance.now();
    assert.equal(Object.keys(result.positions).length, count);
    assert.equal(paths.length, graph.edges.length);
    assert.equal(best.routes.length, graph.edges.length);
    assertClear(result);
    assertClear(best.layout);
    assert.ok(best.qBest <= quality.Q);
    assert.equal(quality.Q, 2 * quality.occ + quality.cross + quality.overlap + quality.crowd + quality.detour + quality.space);
    console.log(JSON.stringify({nodes: count, edges: paths.length,
      layoutMs: Math.round(geometryDone - start), routesMs: Math.round(routed - geometryDone),
      qualityMs: Math.round(assessed - routed), optimizeMs: Math.round(optimized - assessed),
      Q: quality.Q, QBest: best.qBest, counts: quality.counts, collisions: 0}));
  }
});
