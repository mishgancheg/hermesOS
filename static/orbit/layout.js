/* Standalone, deterministic world-space geometry. Also loaded by the layout worker. */
(function (scope) {
  'use strict';

  const Orbit = scope.Orbit || (scope.Orbit = {});
  const tau = 2 * Math.PI;
  const epsilon = 1e-6;
  const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
  const angleOf = angle => angle >= 0 && angle < tau ? angle : ((angle % tau) + tau) % tau;
  const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const clamp = (value, min, max, fallback) => Number.isFinite(Number(value)) && value !== null
    ? Math.max(min, Math.min(max, Number(value))) : fallback;

  function hash(value) {
    let result = 2166136261;
    for (const char of String(value)) result = Math.imul(result ^ char.charCodeAt(0), 16777619);
    return (result >>> 0) / 4294967296;
  }

  function options(settings) {
    return {
      seed: String(settings.seed ?? 'orbit'),
      strategy: ['A', 'B', 'C'].includes(settings.strategy) ? settings.strategy : 'A',
      nodeScale: clamp(settings.nodeScale, .45, 3, 1),
      orbitScale: clamp(settings.orbitScale, .5, 3, 1),
      orbitGap: clamp(settings.orbitGap, 0, 150, 18),
      threshold: clamp(settings.threshold, 0, 1000000, 5),
    };
  }

  function geometryKey(config) {
    return JSON.stringify([config.seed, config.strategy, config.nodeScale, config.orbitScale, config.orbitGap]);
  }

  function nodeRadius(node, root, scale) {
    const base = {core: 32, agent: 17, llm: 9, decision: 12, service: 12, unknown: 10};
    const rank = {I: 0, II: 2, III: 4, 1: 0, 2: 2, 3: 4};
    return (root ? 32 : (base[node.kind] || 10) + (node.kind === 'llm' ? rank[node.rank] || 0 : 0)) * scale;
  }

  function tree(graph, config) {
    const nodes = [...graph.nodes].sort((a, b) => compare(a.id, b.id));
    if (!nodes.length) return {root: null, order: []};
    const byId = new Map(nodes.map(node => [node.id, {node, id: node.id, children: [], links: new Map()}]));
    const rootNode = nodes.find(node => String(node.id).toLowerCase() === 'hermes') ||
      nodes.find(node => node.kind === 'core') || nodes.find(node => !byId.has(node.parentId)) || nodes[0];
    const root = byId.get(rootNode.id);
    for (const branch of byId.values()) {
      branch.r = nodeRadius(branch.node, branch === root, config.nodeScale);
      if (branch !== root) branch.parent = byId.get(branch.node.parentId) || root;
    }
    // Repair a cyclic/absent visual container without dropping the actual graph edges.
    const settled = new Set([root]);
    for (const branch of byId.values()) {
      const chain = new Set();
      for (let cursor = branch; !settled.has(cursor); cursor = cursor.parent) {
        if (chain.has(cursor)) {
          cursor.parent = root;
          break;
        }
        chain.add(cursor);
      }
      for (const ancestor of chain) settled.add(ancestor);
    }
    for (const branch of byId.values()) if (branch !== root) branch.parent.children.push(branch);
    const order = [root];
    for (let i = 0; i < order.length; i++) order.push(...order[i].children);
    for (const branch of order) branch.depth = branch.parent ? branch.parent.depth + 1 : 0;
    // Project cross-system relationships to the siblings of their lowest common ancestor.
    for (const edge of graph.edges) {
      let a = byId.get(edge.fromId ?? edge.from), b = byId.get(edge.toId ?? edge.to);
      if (!a || !b || a === b) continue;
      while (a.depth > b.depth) a = a.parent;
      while (b.depth > a.depth) b = b.parent;
      if (a === b) continue;
      while (a.parent !== b.parent) { a = a.parent; b = b.parent; }
      const weight = clamp(edge.weight, 0, 1000000, 1) || 1;
      a.links.set(b, (a.links.get(b) || 0) + weight);
      b.links.set(a, (b.links.get(a) || 0) + weight);
    }
    return {root, order};
  }

  function orderedChildren(children, config) {
    if (config.strategy === 'B') return [...children].sort((a, b) => b.envelope - a.envelope || compare(a.id, b.id));
    const seededOrder = [...children].sort((a, b) => hash(`${config.seed}:${a.id}`) - hash(`${config.seed}:${b.id}`) || compare(a.id, b.id));
    if (config.strategy === 'C') return seededOrder;
    // Keep strongly linked sibling systems next to each other on a ring.
    const remaining = new Set(seededOrder);
    const priority = new Map(seededOrder.map((child, index) => [child, index]));
    const result = [];
    while (remaining.size) {
      let best = remaining.values().next().value, bestWeight = 0;
      const previous = result[result.length - 1];
      if (previous) for (const [peer, weight] of previous.links) {
        if (remaining.has(peer) && (weight > bestWeight || weight === bestWeight && priority.get(peer) < priority.get(best))) {
          best = peer; bestWeight = weight;
        }
      }
      remaining.delete(best);
      result.push(best);
    }
    return result;
  }

  function halfAngle(child, radius, gap) {
    return Math.asin(Math.min(1, (child.envelope + gap / 2) / radius));
  }

  function ringClearance(parent, previous, maxEnvelope, gap) {
    return Math.max(parent.r + maxEnvelope + gap,
      previous ? previous.radius + previous.maxEnvelope + maxEnvelope + gap : 0);
  }

  function angularRoom(entries, radius, gap) {
    if (entries.length < 2) return true;
    for (let i = 0; i < entries.length; i++) {
      const a = entries[i], b = entries[(i + 1) % entries.length];
      if (angleOf(b.angle - a.angle) + epsilon < halfAngle(a.child, radius, gap) + halfAngle(b.child, radius, gap)) return false;
    }
    return true;
  }

  function makeRing(parent, children, previous, config, gap, phaseIndex) {
    const maxEnvelope = Math.max(...children.map(child => child.envelope));
    const minimum = ringClearance(parent, previous, maxEnvelope, gap);
    const target = {A: .80, B: .94, C: .77}[config.strategy] * Math.PI;
    let low = minimum, high = minimum;
    const occupied = radius => children.reduce((sum, child) => sum + halfAngle(child, radius, gap), 0);
    while (occupied(high) > target) high *= 1.5;
    for (let i = 0; i < 24 && high - low > .0001; i++) {
      const mid = (low + high) / 2;
      if (occupied(mid) > target) low = mid; else high = mid;
    }
    const radius = high * {A: 1.04, B: 1, C: 1.06}[config.strategy];
    const halves = children.map(child => halfAngle(child, radius, gap));
    const slack = tau - 2 * halves.reduce((sum, half) => sum + half, 0);
    const weights = children.map(child => config.strategy === 'C' ? .5 + hash(`${config.seed}:gap:${child.id}`) : 1);
    const total = weights.reduce((sum, weight) => sum + weight, 0);
    let angle = tau * hash(`${config.seed}:${parent.id}:${phaseIndex}`);
    const entries = children.map((child, i) => {
      const entry = {child, angle: angleOf(angle + halves[i])};
      angle += 2 * halves[i] + slack * weights[i] / total;
      return entry;
    }).sort((a, b) => a.angle - b.angle);
    return {radius, maxEnvelope, entries};
  }

  function retainRings(parent, children, oldPositions, gap) {
    const groups = new Map();
    for (const child of children) {
      const old = oldPositions?.[child.id];
      if (!old || old.parentId !== parent.id || !(old.orbitRadius > 0) || !Number.isFinite(old.orbitRadius) || !Number.isFinite(old.angle)) continue;
      if (!groups.has(old.orbitRadius)) groups.set(old.orbitRadius, []);
      groups.get(old.orbitRadius).push({child, angle: angleOf(old.angle)});
    }
    const rings = [];
    for (const [oldRadius, entries] of [...groups].sort((a, b) => a[0] - b[0])) {
      entries.sort((a, b) => a.angle - b.angle);
      // A malformed saved layout with duplicate angles cannot keep that ring's slots.
      if (entries.some((entry, i) => i > 0 && entry.angle - entries[i - 1].angle < epsilon)) continue;
      const maxEnvelope = Math.max(...entries.map(entry => entry.child.envelope));
      let low = Math.max(oldRadius, ringClearance(parent, rings[rings.length - 1], maxEnvelope, gap));
      let high = low;
      while (!angularRoom(entries, high, gap)) high *= 1.5;
      for (let i = 0; i < 24 && high - low > .0001; i++) {
        const mid = (low + high) / 2;
        if (angularRoom(entries, mid, gap)) high = mid; else low = mid;
      }
      rings.push({radius: high, maxEnvelope, entries});
    }
    return rings;
  }

  function insertInRing(parent, rings, child, gap) {
    for (let index = 0; index < rings.length; index++) {
      const ring = rings[index], next = rings[index + 1];
      const maxEnvelope = Math.max(ring.maxEnvelope, child.envelope);
      if (ring.radius + epsilon < ringClearance(parent, rings[index - 1], maxEnvelope, gap)) continue;
      if (next && next.radius - ring.radius < maxEnvelope + next.maxEnvelope + gap - epsilon) continue;
      let best = null, bestSlack = -epsilon;
      const half = halfAngle(child, ring.radius, gap);
      for (let i = 0; i < ring.entries.length; i++) {
        const left = ring.entries[i], right = ring.entries[(i + 1) % ring.entries.length];
        const end = right.angle + (i === ring.entries.length - 1 ? tau : 0);
        const start = left.angle + halfAngle(left.child, ring.radius, gap) + half;
        const stop = end - halfAngle(right.child, ring.radius, gap) - half;
        if (stop - start > bestSlack) {
          best = angleOf((start + stop) / 2);
          bestSlack = stop - start;
        }
      }
      if (best !== null) {
        ring.entries.push({child, angle: best});
        ring.entries.sort((a, b) => a.angle - b.angle);
        ring.maxEnvelope = maxEnvelope;
        return true;
      }
    }
    return false;
  }

  function pack(parent, config, previous) {
    const children = orderedChildren(parent.children, config);
    const gap = Math.max(4, config.orbitGap * config.orbitScale);
    const rings = retainRings(parent, children, previous, gap);
    const retained = new Set(rings.flatMap(ring => ring.entries.map(entry => entry.child)));
    const fresh = children.filter(child => !retained.has(child) && !insertInRing(parent, rings, child, gap));
    let offset = 0;
    while (offset < fresh.length) {
      const group = [fresh[offset++]];
      const outer = rings[rings.length - 1];
      let maxEnvelope = group[0].envelope;
      while (offset < fresh.length) {
        const candidate = fresh[offset];
        const prospective = Math.max(maxEnvelope, candidate.envelope);
        const base = ringClearance(parent, outer, prospective, gap);
        const limit = base * (outer ? {A: 1.24, B: 1.12, C: 1.33} : {A: 2.45, B: 1.7, C: 2.25})[config.strategy];
        const occupied = group.reduce((sum, child) => sum + halfAngle(child, limit, gap), halfAngle(candidate, limit, gap));
        if (occupied > {A: .80, B: .94, C: .77}[config.strategy] * Math.PI) break;
        group.push(candidate);
        maxEnvelope = prospective;
        offset++;
      }
      rings.push(makeRing(parent, group, outer, config, gap, rings.length));
    }
    parent.rings = rings;
    const outer = rings[rings.length - 1];
    parent.envelope = outer ? outer.radius + outer.maxEnvelope : parent.r;
  }

  function layout(graph, settings = {}, previous) {
    const config = options(settings);
    const key = geometryKey(config);
    const {root, order} = tree(graph, config);
    const positions = Object.create(null), rings = [];
    const oldPositions = previous && (!previous.geometryKey || previous.geometryKey === key) ? previous.positions : null;
    for (let i = order.length - 1; i >= 0; i--) pack(order[i], config, oldPositions);
    const bounds = {minX: 0, minY: 0, maxX: 0, maxY: 0};
    if (root) positions[root.id] = {x: 0, y: 0, r: root.r, parentId: null, orbitRadius: 0, angle: 0, envelope: root.envelope};
    for (const branch of order) {
      const parent = positions[branch.id];
      bounds.minX = Math.min(bounds.minX, parent.x - parent.r);
      bounds.minY = Math.min(bounds.minY, parent.y - parent.r);
      bounds.maxX = Math.max(bounds.maxX, parent.x + parent.r);
      bounds.maxY = Math.max(bounds.maxY, parent.y + parent.r);
      for (const ring of branch.rings) {
        rings.push({parentId: branch.id, radius: ring.radius});
        bounds.minX = Math.min(bounds.minX, parent.x - ring.radius);
        bounds.minY = Math.min(bounds.minY, parent.y - ring.radius);
        bounds.maxX = Math.max(bounds.maxX, parent.x + ring.radius);
        bounds.maxY = Math.max(bounds.maxY, parent.y + ring.radius);
        for (const {child, angle} of ring.entries) positions[child.id] = {
          x: parent.x + Math.cos(angle) * ring.radius,
          y: parent.y + Math.sin(angle) * ring.radius,
          r: child.r, parentId: branch.id, orbitRadius: ring.radius, angle, envelope: child.envelope,
        };
      }
    }
    bounds.width = bounds.maxX - bounds.minX;
    bounds.height = bounds.maxY - bounds.minY;
    return {positions, rings, bounds, geometryKey: key, revision: graph.revision, strategy: config.strategy, seed: config.seed};
  }

  // Uniform grid for circle/segment and segment/segment candidate tests in world units.
  class Grid {
    constructor(cellSize) {
      this.cellSize = cellSize;
      this.cells = new Map();
    }
    keys(box) {
      const keys = [];
      for (let x = Math.floor(box.minX / this.cellSize); x <= Math.floor(box.maxX / this.cellSize); x++) {
        for (let y = Math.floor(box.minY / this.cellSize); y <= Math.floor(box.maxY / this.cellSize); y++) keys.push(`${x}:${y}`);
      }
      return keys;
    }
    add(box, value) {
      for (const key of this.keys(box)) {
        if (!this.cells.has(key)) this.cells.set(key, []);
        this.cells.get(key).push(value);
      }
    }
    query(box) {
      const found = new Set();
      for (const key of this.keys(box)) for (const value of this.cells.get(key) || []) found.add(value);
      return found;
    }
  }

  function circleBox(p, padding = 0) {
    const r = p.r + padding;
    return {minX: p.x - r, minY: p.y - r, maxX: p.x + r, maxY: p.y + r};
  }

  function segmentBox(a, b, padding = 0) {
    return {minX: Math.min(a.x, b.x) - padding, minY: Math.min(a.y, b.y) - padding,
      maxX: Math.max(a.x, b.x) + padding, maxY: Math.max(a.y, b.y) + padding};
  }

  function indexNodes(positions) {
    const entries = Object.entries(positions).map(([id, p]) => ({...p, id}));
    const extent = entries.reduce((result, p) => ({
      minX: Math.min(result.minX, p.x), minY: Math.min(result.minY, p.y),
      maxX: Math.max(result.maxX, p.x), maxY: Math.max(result.maxY, p.y),
    }), {minX: 0, minY: 0, maxX: 0, maxY: 0});
    const cellSize = Math.max(48, Math.sqrt(Math.max(1, extent.maxX - extent.minX) * Math.max(1, extent.maxY - extent.minY) / Math.max(1, entries.length)) * 1.5);
    const grid = new Grid(cellSize);
    for (const p of entries) grid.add(circleBox(p), p);
    return {entries, grid};
  }

  function pointSegmentDistance(p, a, b) {
    const dx = b.x - a.x, dy = b.y - a.y;
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
    return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
  }

  function routeObstacles(points, grid, from, to, padding = 0) {
    const hits = new Set();
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1], b = points[i];
      for (const node of grid.query(segmentBox(a, b, padding))) {
        if (node.id !== from && node.id !== to && pointSegmentDistance(node, a, b) < node.r + padding - epsilon) hits.add(node.id);
      }
    }
    return hits;
  }

  function quadratic(a, b, bend, laneOffset = 0) {
    const length = Math.max(epsilon, distance(a, b));
    const control = {x: (a.x + b.x) / 2 - (b.y - a.y) / length * bend * 2,
      y: (a.y + b.y) / 2 + (b.x - a.x) / length * bend * 2};
    const steps = Math.max(8, Math.min(24, Math.ceil(length / 75)));
    const times = Array.from({length: steps + 1}, (_, i) => i / steps);
    const ramp = Math.min(.25, 24 / length);
    if (laneOffset) times.push(ramp, 1 - ramp);
    return [...new Set(times)].sort((a, b) => a - b).map(t => {
      const u = 1 - t;
      const offset = laneOffset * Math.min(1, t / ramp, u / ramp);
      return {x: u * u * a.x + 2 * u * t * control.x + t * t * b.x - (b.y - a.y) / length * offset,
        y: u * u * a.y + 2 * u * t * control.y + t * t * b.y + (b.x - a.x) / length * offset};
    });
  }

  function trimStart(points, center) {
    while (points.length > 2 && distance(points[1], center) < center.r) points.shift();
    const a = points[0], b = points[1];
    if (distance(a, center) < center.r && distance(b, center) >= center.r) {
      let low = 0, high = 1;
      for (let i = 0; i < 20; i++) {
        const t = (low + high) / 2;
        if (Math.hypot(a.x + (b.x - a.x) * t - center.x, a.y + (b.y - a.y) * t - center.y) < center.r) low = t;
        else high = t;
      }
      points[0] = {x: a.x + (b.x - a.x) * high, y: a.y + (b.y - a.y) * high};
    }
  }

  function routeLength(points) {
    let length = 0;
    for (let i = 1; i < points.length; i++) length += distance(points[i - 1], points[i]);
    return length;
  }

  function loopPoints(node, lane) {
    const points = [];
    const direction = -Math.PI / 2 + lane * .32;
    const reach = node.r + 18 + Math.abs(lane) * 7;
    const a = {x: node.x + Math.cos(direction - .55) * node.r, y: node.y + Math.sin(direction - .55) * node.r};
    const b = {x: node.x + Math.cos(direction + .55) * node.r, y: node.y + Math.sin(direction + .55) * node.r};
    const c = {x: node.x + Math.cos(direction - .8) * reach * 2, y: node.y + Math.sin(direction - .8) * reach * 2};
    const d = {x: node.x + Math.cos(direction + .8) * reach * 2, y: node.y + Math.sin(direction + .8) * reach * 2};
    for (let i = 0; i <= 16; i++) {
      const t = i / 16, u = 1 - t;
      points.push({x: u ** 3 * a.x + 3 * u * u * t * c.x + 3 * u * t * t * d.x + t ** 3 * b.x,
        y: u ** 3 * a.y + 3 * u * u * t * c.y + 3 * u * t * t * d.y + t ** 3 * b.y});
    }
    return points;
  }

  function routes(graph, result) {
    const positions = result.positions;
    const {grid} = indexNodes(positions);
    const groups = new Map();
    for (const original of graph.edges) {
      const edge = {...original, from: original.fromId ?? original.from, to: original.toId ?? original.to,
        canonicalFrom: original.from, canonicalTo: original.to};
      if (!positions[edge.from] || !positions[edge.to]) continue;
      const pair = [edge.from, edge.to].sort(compare), key = JSON.stringify(pair);
      if (!groups.has(key)) groups.set(key, {pair, edges: []});
      groups.get(key).edges.push(edge);
    }
    const output = new Map();
    for (const {pair: [from, to], edges} of groups.values()) {
      const a = positions[from], b = positions[to];
      const members = [...edges].sort((left, right) => compare(left.id, right.id));
      const laneSpacing = 9;
      const laneReach = (members.length - 1) * laneSpacing / 2;
      let bend = 0;
      if (from !== to) {
        // Search a shared centerline first. Parallel endpoints keep their separate lanes.
        const step = Math.max(22, Math.min(96, distance(a, b) * .10));
        let bestHits = Infinity;
        for (const candidate of [0, step, -step, 2 * step, -2 * step, 4 * step, -4 * step]) {
          const hits = routeObstacles(quadratic(a, b, candidate), grid, from, to, 2 + laneReach).size;
          if (hits < bestHits) { bend = candidate; bestHits = hits; }
          if (!hits) break;
        }
      }
      for (let i = 0; i < members.length; i++) {
        const edge = members[i], lane = i - (members.length - 1) / 2;
        let points;
        if (from === to) points = loopPoints(a, lane);
        else {
          points = quadratic(a, b, bend, lane * laneSpacing);
          trimStart(points, a);
          points.reverse();
          trimStart(points, b);
          if (edge.from === from) points.reverse();
        }
        output.set(edge.id, {...edge, lane, points, length: routeLength(points)});
      }
    }
    return graph.edges.map(edge => output.get(edge.id)).filter(Boolean);
  }

  function crossProduct(ax, ay, bx, by) { return ax * by - ay * bx; }

  function crossing(a, b) {
    const dx = a.b.x - a.a.x, dy = a.b.y - a.a.y;
    const ex = b.b.x - b.a.x, ey = b.b.y - b.a.y;
    const divisor = crossProduct(dx, dy, ex, ey);
    if (Math.abs(divisor) <= epsilon) return null;
    const fx = b.a.x - a.a.x, fy = b.a.y - a.a.y;
    const t = crossProduct(fx, fy, ex, ey) / divisor;
    const u = crossProduct(fx, fy, dx, dy) / divisor;
    if (t < -epsilon || t > 1 + epsilon || u < -epsilon || u > 1 + epsilon) return null;
    return {x: a.a.x + t * dx, y: a.a.y + t * dy};
  }

  function indistinguishableSpan(a, b) {
    const dx = a.b.x - a.a.x, dy = a.b.y - a.a.y;
    const length = Math.hypot(dx, dy), otherLength = distance(b.a, b.b);
    if (length < 6 || otherLength < 6) return null;
    const nx = dx / length, ny = dy / length;
    const ex = b.b.x - b.a.x, ey = b.b.y - b.a.y;
    if (Math.abs((nx * ex + ny * ey) / otherLength) < .985) return null;
    const project = p => (p.x - a.a.x) * nx + (p.y - a.a.y) * ny;
    const b0 = project(b.a), b1 = project(b.b);
    const start = Math.max(0, Math.min(b0, b1)), end = Math.min(length, Math.max(b0, b1));
    if (end - start < 6) return null;
    const p0 = {x: a.a.x + nx * start, y: a.a.y + ny * start};
    const p1 = {x: a.a.x + nx * end, y: a.a.y + ny * end};
    if (pointSegmentDistance(p0, b.a, b.b) > 2 || pointSegmentDistance(p1, b.a, b.b) > 2) return null;
    return {x: (p0.x + p1.x) / 2, y: (p0.y + p1.y) / 2};
  }

  function commonTerminal(point, a, b, positions) {
    for (const id of [a.from, a.to]) {
      if ((id === b.from || id === b.to) && distance(point, positions[id]) <= positions[id].r + 20) return true;
    }
    return false;
  }

  function spaceAllowance(a, b) {
    if (a.id === b.parentId) return Math.max(80, 2.4 * (a.r + (b.envelope || b.r) + 8));
    if (b.id === a.parentId) return Math.max(80, 2.4 * (b.r + (a.envelope || a.r) + 8));
    if (a.parentId === b.parentId) return Math.max(80, 2.4 * ((a.envelope || a.r) + (b.envelope || b.r) + 8));
    return null;
  }

  function linkedSpaceAllowance(a, b, positions) {
    const allowance = spaceAllowance(a, b);
    if (allowance !== null) return allowance;
    // Account for required clearance along each branch of the hierarchy.
    const ancestors = new Map();
    let cursor = a, total = 0;
    while (cursor && !ancestors.has(cursor.id)) {
      ancestors.set(cursor.id, total);
      const parent = positions[cursor.parentId];
      if (!parent) break;
      total += (cursor.envelope || cursor.r) + parent.r + 8;
      cursor = {...parent, id: cursor.parentId};
    }
    cursor = b;
    total = 0;
    const visited = new Set();
    while (cursor && !visited.has(cursor.id)) {
      if (ancestors.has(cursor.id)) return Math.max(100, 1.65 * (total + ancestors.get(cursor.id)));
      visited.add(cursor.id);
      const parent = positions[cursor.parentId];
      if (!parent) break;
      total += (cursor.envelope || cursor.r) + parent.r + 8;
      cursor = {...parent, id: cursor.parentId};
    }
    return Math.max(80, 2.4 * (a.r + b.r + 8));
  }

  function evaluate(graph, result, paths = routes(graph, result)) {
    const positions = result.positions;
    const {entries, grid} = indexNodes(positions);
    const counts = {occ: 0, cross: 0, overlap: 0, crowd: 0, detour: 0, space: 0};
    const crowdedPairs = new Set();
    for (const node of entries) for (const other of grid.query(circleBox(node, 8))) {
      if (compare(node.id, other.id) >= 0) continue;
      if (distance(node, other) < node.r + other.r + 8 - epsilon) crowdedPairs.add(JSON.stringify([node.id, other.id]));
    }
    counts.crowd = crowdedPairs.size;
    const segmentGrid = new Grid(grid.cellSize);
    const crossings = new Set(), overlaps = new Set();
    for (let index = 0; index < paths.length; index++) {
      const route = paths[index];
      const a = positions[route.from], b = positions[route.to];
      if (!a || !b || route.points.length < 2) continue;
      counts.occ += routeObstacles(route.points, grid, route.from, route.to).size;
      if (route.from !== route.to) {
        const direct = distance(route.points[0], route.points[route.points.length - 1]);
        if (routeLength(route.points) > direct * 1.35 + 12) counts.detour++;
        if (distance(a, b) > linkedSpaceAllowance({...a, id: route.from}, {...b, id: route.to}, positions)) counts.space++;
      }
      for (let i = 1; i < route.points.length; i++) {
        const segment = {a: route.points[i - 1], b: route.points[i], index, route};
        const box = segmentBox(segment.a, segment.b, 2);
        for (const other of segmentGrid.query(box)) {
          if (other.index === index) continue;
          const pair = `${other.index}:${index}`;
          if (!crossings.has(pair)) {
            const point = crossing(segment, other);
            if (point && !commonTerminal(point, route, other.route, positions)) crossings.add(pair);
          }
          if (!overlaps.has(pair)) {
            const point = indistinguishableSpan(segment, other);
            if (point && !commonTerminal(point, route, other.route, positions)) overlaps.add(pair);
          }
        }
        segmentGrid.add(box, segment);
      }
    }
    counts.cross = crossings.size;
    counts.overlap = overlaps.size;
    const Q = 2 * counts.occ + counts.cross + counts.overlap + counts.crowd + counts.detour + counts.space;
    return {Q, q: Q, ...counts, counts};
  }

  function optimize(graph, settings = {}, current) {
    const config = options(settings);
    const currentLayout = current?.positions ? current : current?.layout || layout(graph, config);
    const currentRoutes = routes(graph, currentLayout);
    const currentQuality = evaluate(graph, currentLayout, currentRoutes);
    let best = {layout: currentLayout, routes: currentRoutes, quality: currentQuality};
    const strategies = ['A', 'B', 'C'];
    // A bounded deterministic search; a worker can evaluate these without delaying the UI.
    const seeds = graph.nodes.length > 250 ? [config.seed] : [config.seed, `${config.seed}:alternate`];
    for (const seed of seeds) for (const strategy of strategies) {
      if (best.quality.Q === 0) break;
      const candidate = layout(graph, {...config, strategy, seed});
      const candidateRoutes = routes(graph, candidate);
      const quality = evaluate(graph, candidate, candidateRoutes);
      if (quality.Q < best.quality.Q) best = {layout: candidate, routes: candidateRoutes, quality};
    }
    const qBest = best.quality.Q;
    const d = Math.max(0, currentQuality.Q - qBest);
    return {...best, currentQuality, qBest, d, shouldOffer: d > config.threshold, proven: qBest === 0, revision: graph.revision};
  }

  Object.assign(Orbit, {layout, routes, evaluate, optimize});
})(globalThis);
