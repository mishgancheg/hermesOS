(function (Orbit) {
  'use strict';

  const TAU = Math.PI * 2;
  const clamp = (n, low, high) => Math.max(low, Math.min(high, n));
  const ease = n => { n = clamp(n, 0, 1); return n * n * (3 - 2 * n); };
  const mix = (a, b, t) => a + (b - a) * t;
  const rotate = (x, y, angle) => ({x: x * Math.cos(angle) - y * Math.sin(angle), y: x * Math.sin(angle) + y * Math.cos(angle)});
  const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const validColor = (value, fallback = '#8B919D') => /^#[0-9a-f]{6}$/i.test(value || '') ? value : fallback;
  const shapes = {core: 'pentagon', agent: 'pentagon', llm: 'circle', decision: 'square', service: 'diamond', unknown: 'hexagon'};

  function shape(ctx, x, y, r, kind) {
    ctx.beginPath();
    if (kind === 'circle') {
      ctx.arc(x, y, r, 0, TAU);
      return;
    }
    const sides = kind === 'pentagon' ? 5 : kind === 'hexagon' ? 6 : 4;
    const start = kind === 'square' ? -Math.PI / 4 : -Math.PI / 2;
    for (let i = 0; i < sides; i++) {
      const a = start + i * TAU / sides;
      if (i === 0) ctx.moveTo(x + r * Math.cos(a), y + r * Math.sin(a));
      else ctx.lineTo(x + r * Math.cos(a), y + r * Math.sin(a));
    }
    ctx.closePath();
  }

  function lengths(points) {
    const cumulative = [0];
    for (let i = 1; i < points.length; i++) cumulative.push(cumulative[i - 1] + distance(points[i - 1], points[i]));
    return cumulative;
  }

  function pointAt(points, lens, t) {
    const target = clamp(t, 0, 1) * lens[lens.length - 1];
    let i = 1;
    while (i < lens.length - 1 && lens[i] < target) i++;
    const fraction = (target - lens[i - 1]) / Math.max(0.001, lens[i] - lens[i - 1]);
    return {x: mix(points[i - 1].x, points[i].x, fraction), y: mix(points[i - 1].y, points[i].y, fraction), angle: Math.atan2(points[i].y - points[i - 1].y, points[i].x - points[i - 1].x)};
  }

  function drawLine(ctx, points, fraction = 1, reverse = false, lens = null) {
    if (points.length < 2) return;
    const path = reverse ? [...points].reverse() : points;
    ctx.beginPath();
    ctx.moveTo(path[0].x, path[0].y);
    if (fraction >= 1) {
      for (let i = 1; i < path.length; i++) ctx.lineTo(path[i].x, path[i].y);
    } else {
      const cumulative = !reverse && lens ? lens : lengths(path);
      const target = clamp(fraction, 0, 1) * cumulative[cumulative.length - 1];
      for (let i = 1; i < path.length; i++) {
        if (cumulative[i] >= target) {
          const p = pointAt(path, cumulative, fraction);
          ctx.lineTo(p.x, p.y);
          break;
        }
        ctx.lineTo(path[i].x, path[i].y);
      }
    }
    ctx.stroke();
  }

  function segmentDistance(x, y, a, b) {
    const dx = b.x - a.x, dy = b.y - a.y;
    const t = clamp(((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy || 1), 0, 1);
    return Math.hypot(x - a.x - t * dx, y - a.y - t * dy);
  }

  function pulse(ctx, points, lens, fraction, zoom, intensity) {
    if (fraction < 0 || fraction > 1 || intensity <= 0) return;
    const head = pointAt(points, lens, fraction);
    const tail = pointAt(points, lens, Math.max(0, fraction - Math.min(0.14, 23 / Math.max(1, lens[lens.length - 1] * zoom))));
    ctx.save();
    ctx.globalAlpha *= intensity;
    ctx.lineWidth = 2.8 / zoom;
    ctx.lineCap = 'round';
    const gradient = ctx.createLinearGradient(tail.x, tail.y, head.x, head.y);
    gradient.addColorStop(0, 'rgba(59,211,245,0)');
    gradient.addColorStop(1, '#3BD3F5');
    ctx.strokeStyle = gradient;
    ctx.shadowColor = '#3BD3F5';
    ctx.shadowBlur = 7;
    ctx.beginPath();
    ctx.moveTo(tail.x, tail.y);
    ctx.lineTo(head.x, head.y);
    ctx.stroke();
    ctx.fillStyle = '#F2FFFF';
    ctx.beginPath();
    ctx.arc(head.x, head.y, 2 / zoom, 0, TAU);
    ctx.fill();
    ctx.restore();
  }

  /** A renderer owns only visual state. It never writes to the projected graph. */
  function createRenderer(canvas, options) {
    const ctx = canvas.getContext('2d');
    const settings = options.settings;
    const camera = options.camera;
    const reduced = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;
    let graph = null, layout = null, routes = [], byId = new Map(), adjacent = new Map();
    let raf = 0, disposed = false, last = 0, animationTime = 0, globalAngle = 0, localAngle = 0;
    let width = 1, height = 1, ratio = 1, selection = null, hover = null, transition = null;
    let queued = [], activeBirth = null, signals = [], demoPulseAt = 0, demoPulseIndex = 0;
    let scenePoints = new Map(), sceneEdges = [], view = {cx: 0, cy: 0, zoom: 1};
    let focusId = null, visibleIds = new Set(), basePositions = {};
    const prefersReduced = () => settings.motion === 'reduced' || Boolean(reduced?.matches);
    const animated = () => settings.motion === 'full' && !prefersReduced();
    const invalidate = () => {
      if (!raf && !disposed) raf = requestAnimationFrame(frame);
    };

    function updateFocus(id) {
      focusId = id || null;
      visibleIds = new Set();
      if (focusId && byId.has(focusId)) {
        const stack = [focusId];
        while (stack.length) {
          const parent = stack.pop();
          if (visibleIds.has(parent)) continue;
          visibleIds.add(parent);
          for (const child of adjacent.get(parent) || []) stack.push(child);
        }
      } else {
        focusId = null;
        for (const node of graph?.nodes || []) visibleIds.add(node.id);
      }
      invalidate();
    }

    function signalEdge(id, count = 1) {
      if (!animated() || settings.impulses <= 0) return;
      const duration = 850;
      for (let i = 0; i < Math.min(4, count) && signals.length < 80; i++) {
        signals.push({id, start: animationTime + i * 165, duration});
      }
      invalidate();
    }

    function setScene(nextGraph, nextLayout, nextRoutes, births = [], activity = []) {
      if (layout && layout !== nextLayout && animated()) {
        transition = {from: basePositions, start: animationTime};
      }
      graph = nextGraph;
      layout = nextLayout;
      routes = nextRoutes || [];
      byId = new Map(graph.nodes.map(node => [node.id, node]));
      adjacent = new Map();
      for (const node of graph.nodes) {
        if (!adjacent.has(node.parentId)) adjacent.set(node.parentId, []);
        adjacent.get(node.parentId).push(node.id);
      }
      if (activeBirth && !byId.has(activeBirth.rootId)) activeBirth = null;
      queued = queued.filter(birth => byId.has(birth.rootId));
      if (animated() && settings.effects) {
        queued.push(...births.filter(birth => byId.has(birth.rootId)));
      } else {
        queued = [];
        activeBirth = null;
      }
      const knownEdges = new Set(routes.map(route => route.id));
      signals = signals.filter(signal => knownEdges.has(signal.id));
      for (const signal of activity) if (knownEdges.has(signal.id)) signalEdge(signal.id, signal.count);
      updateFocus(focusId);
      invalidate();
    }

    function resize() {
      const rect = canvas.getBoundingClientRect();
      width = Math.max(1, rect.width);
      height = Math.max(1, rect.height);
      ratio = Math.min(2, globalThis.devicePixelRatio || 1);
      const nextWidth = Math.round(width * ratio), nextHeight = Math.round(height * ratio);
      if (canvas.width !== nextWidth || canvas.height !== nextHeight) {
        canvas.width = nextWidth;
        canvas.height = nextHeight;
      }
      invalidate();
    }

    function framePosition(node, positions, seen = new Set()) {
      if (positions.has(node.id)) return positions.get(node.id);
      const base = basePositions[node.id];
      if (!base || seen.has(node.id)) return null;
      seen.add(node.id);
      const parent = byId.get(node.parentId);
      const parentBase = parent && basePositions[parent.id];
      const parentPoint = parentBase && framePosition(parent, positions, seen);
      let point;
      if (parentPoint) {
        const heading = parentPoint.heading + localAngle;
        const offset = rotate(base.x - parentBase.x, base.y - parentBase.y, heading);
        point = {...base, x: parentPoint.x + offset.x, y: parentPoint.y + offset.y, heading};
      } else {
        point = {...base, heading: globalAngle - localAngle};
      }
      positions.set(node.id, point);
      return point;
    }

    function currentBirths() {
      const hidden = new Set();
      const growing = new Map();
      for (const birth of queued) for (const id of birth.nodeIds) hidden.add(id);
      if (!activeBirth) return {hidden, growing};
      const {rootId, nodeIds, start} = activeBirth;
      const progress = (animationTime - start) / 3600;
      const root = scenePoints.get(rootId);
      if (!root) return {hidden, growing};
      const members = new Set(nodeIds);
      for (const id of members) {
        const p = scenePoints.get(id);
        if (!p) continue;
        let depth = 0, current = byId.get(id);
        const seen = new Set();
        while (current && current.id !== rootId && members.has(current.parentId) && !seen.has(current.id)) {
          seen.add(current.id);
          depth++;
          current = byId.get(current.parentId);
        }
        const startAt = id === rootId ? 0.30 : Math.min(0.76, 0.43 + (depth - 1) * 0.1);
        const factor = ease((progress - startAt) / (id === rootId ? 0.2 : 0.21));
        if (factor === 0) hidden.add(id);
        else growing.set(id, {factor, x: mix(root.x, p.x, factor), y: mix(root.y, p.y, factor)});
      }
      return {hidden, growing};
    }

    function screen(x, y) {
      return {x: (x - view.cx) * view.zoom + width / 2, y: (y - view.cy) * view.zoom + height / 2};
    }

    function onScreen(x, y, r = 0) {
      const p = screen(x, y), pad = r * view.zoom + 16;
      return p.x >= -pad && p.x <= width + pad && p.y >= -pad && p.y <= height + pad;
    }

    function colorFor(node) {
      const group = node.colorGroup || node.group || node.systemId || node.parentId || node.id;
      return validColor(settings.colors?.[group], validColor(settings.colors?.[node.color], validColor(node.color)));
    }

    function ring(parent, radius, grow) {
      if (!parent || !onScreen(parent.x, parent.y, radius)) return;
      ctx.beginPath();
      ctx.arc(parent.x, parent.y, radius * grow, 0, TAU);
      ctx.stroke();
    }

    function adaptedRoute(route, points) {
      const a = layout.positions[route.from], b = layout.positions[route.to];
      const from = points.get(route.from), to = points.get(route.to);
      if (!a || !b || !from || !to) return [];
      const pivot = rotate(a.x, a.y, globalAngle), target = rotate(b.x, b.y, globalAngle);
      const base = route.points || [];
      return base.map((point, index) => {
        const t = index / Math.max(1, base.length - 1);
        const p = rotate(point.x, point.y, globalAngle);
        return {x: p.x + mix(from.x - pivot.x, to.x - target.x, t), y: p.y + mix(from.y - pivot.y, to.y - target.y, t)};
      });
    }

    function drawBirth(birth, zoom) {
      const center = scenePoints.get(birth.rootId), root = byId.get(birth.rootId);
      if (!center || !root || !visibleIds.has(root.id) || !onScreen(center.x, center.y, 100 / zoom)) return;
      const t = (animationTime - birth.start) / 3600;
      const parent = scenePoints.get(root.parentId);
      ctx.save();
      if (t < 0.31 && parent) {
        const path = [parent, center], lens = lengths(path);
        for (let i = 0; i < 10; i++) pulse(ctx, path, lens, (t * 3.65 + i / 10) % 1, zoom, 0.6 * settings.impulses);
      }
      if (t >= 0.12) {
        const bloom = ease((t - 0.12) / 0.13) * (1 - ease((t - 0.30) / 0.20));
        const radius = Math.max(12 / zoom, center.r * 3.2) * (0.25 + bloom * 0.75);
        if (bloom > 0) {
          const gradient = ctx.createRadialGradient(center.x, center.y, 0, center.x, center.y, radius);
          gradient.addColorStop(0, `rgba(255,255,255,${bloom})`);
          gradient.addColorStop(0.23, `rgba(137,237,251,${0.85 * bloom})`);
          gradient.addColorStop(1, 'rgba(59,211,245,0)');
          ctx.fillStyle = gradient;
          ctx.beginPath(); ctx.arc(center.x, center.y, radius, 0, TAU); ctx.fill();
        }
        for (let i = 0; i < 4; i++) {
          const f = (t - 0.23 - i * 0.075) / 0.5;
          if (f < 0 || f > 1) continue;
          ctx.globalAlpha = (1 - f) * 0.78;
          ctx.strokeStyle = i % 2 ? colorFor(root) : '#55D8F3';
          ctx.lineWidth = (1.3 - f * 0.6) / zoom;
          ctx.beginPath(); ctx.arc(center.x, center.y, (center.r + (70 / zoom + center.r * 4) * f), 0, TAU); ctx.stroke();
        }
        for (let i = 0; i < 34; i++) {
          const f = (t - 0.24 - (i % 5) * 0.013) / 0.48;
          if (f < 0 || f > 1) continue;
          const angle = i * 2.39996323;
          const radius = center.r + (18 + i % 11 * 5) / zoom * ease(f);
          ctx.globalAlpha = (1 - f) * .85;
          ctx.fillStyle = i % 3 ? colorFor(root) : '#51D9F5';
          ctx.beginPath(); ctx.arc(center.x + Math.cos(angle) * radius, center.y + Math.sin(angle) * radius, (1.5 - f) / zoom, 0, TAU); ctx.fill();
        }
      }
      ctx.restore();
    }

    function drawLabel(node, p, radius, zoom) {
      const label = String(node.label || node.name || node.id).slice(0, 75);
      const textSize = 12 / zoom;
      ctx.save();
      ctx.font = `500 ${textSize}px system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const y = p.y + radius + 12 / zoom, textWidth = ctx.measureText(label).width;
      ctx.fillStyle = 'rgba(247,246,242,0.93)';
      ctx.beginPath();
      ctx.roundRect(p.x - textWidth / 2 - 5 / zoom, y - 9 / zoom, textWidth + 10 / zoom, 18 / zoom, 5 / zoom);
      ctx.fill();
      ctx.fillStyle = '#334054';
      ctx.fillText(label, p.x, y);
      ctx.restore();
    }

    function draw() {
      if (!graph || !layout) {
        ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
        ctx.clearRect(0, 0, width, height);
        return;
      }
      let transitionProgress = 1;
      if (transition) {
        transitionProgress = ease((animationTime - transition.start) / 650);
        if (transitionProgress >= 1 || !animated()) transition = null;
      }
      basePositions = {};
      for (const [id, point] of Object.entries(layout.positions)) {
        const old = transition?.from[id];
        basePositions[id] = old ? {...point, x: mix(old.x, point.x, transitionProgress), y: mix(old.y, point.y, transitionProgress), r: mix(old.r, point.r, transitionProgress)} : point;
      }
      scenePoints = new Map();
      for (const node of graph.nodes) framePosition(node, scenePoints);
      if (activeBirth && animationTime - activeBirth.start >= 3600) {
        activeBirth = null;
        options.onBirth?.(null);
      }
      if (animated() && settings.effects && !activeBirth && queued.length) {
        activeBirth = {...queued.shift(), start: animationTime};
        options.onBirth?.(byId.get(activeBirth.rootId));
      }
      const birth = currentBirths();
      const shownPoints = new Map(scenePoints);
      for (const [id, point] of birth.growing) shownPoints.set(id, {...scenePoints.get(id), x: point.x, y: point.y});
      const anchor = focusId && scenePoints.get(focusId);
      view = {cx: camera.cx + (anchor?.x || 0), cy: camera.cy + (anchor?.y || 0), zoom: camera.zoom};
      const zoom = view.zoom;
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      ctx.clearRect(0, 0, width, height);
      ctx.setTransform(ratio * zoom, 0, 0, ratio * zoom, ratio * (width / 2 - view.cx * zoom), ratio * (height / 2 - view.cy * zoom));
      const isSelected = id => selection?.type === 'node' && selection.id === id;
      const rendered = new Set();
      for (const node of graph.nodes) {
        const point = shownPoints.get(node.id);
        if (!point || !visibleIds.has(node.id) || birth.hidden.has(node.id)) continue;
        const parent = scenePoints.get(node.parentId);
        // At overview scale, hide descendants of sub-pixel systems. They remain in the Atlas.
        if (settings.detail !== 'all' && parent && parent.envelope * zoom < 11 && node.id !== focusId && !isSelected(node.id) && !node.terminalFailure) continue;
        if (!onScreen(point.x, point.y, point.r + 10 / zoom)) continue;
        rendered.add(node.id);
      }
      if (settings.orbits) {
        ctx.lineWidth = .65 / zoom;
        ctx.strokeStyle = 'rgba(103,115,137,.20)';
        for (const orbit of layout.rings) {
          if (visibleIds.has(orbit.parentId) && !birth.hidden.has(orbit.parentId) && rendered.has(orbit.parentId)) {
            ring(shownPoints.get(orbit.parentId), orbit.radius, birth.growing.get(orbit.parentId)?.factor ?? 1);
          }
        }
      }
      sceneEdges = [];
      if (settings.links) {
        for (const route of routes) {
          const selected = selection?.type === 'edge' ? selection.id === route.id : isSelected(route.from) || isSelected(route.to);
          if ((!visibleIds.has(route.from) || !visibleIds.has(route.to)) && !(selected && (visibleIds.has(route.from) || visibleIds.has(route.to)))) continue;
          if (birth.hidden.has(route.from) || birth.hidden.has(route.to)) continue;
          const from = shownPoints.get(route.from), to = shownPoints.get(route.to);
          if (!from || !to || (!selected && !rendered.has(route.from) && !rendered.has(route.to))) continue;
          if (settings.detail !== 'all' && !selected && Math.min(from.r, to.r) * zoom < 1.45) continue;
          const points = adaptedRoute(route, shownPoints);
          if (points.length < 2) continue;
          const box = points.reduce((box, p) => ({minX: Math.min(box.minX, p.x), minY: Math.min(box.minY, p.y), maxX: Math.max(box.maxX, p.x), maxY: Math.max(box.maxY, p.y)}), {minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity});
          if (box.maxX < view.cx - width/2/zoom || box.minX > view.cx + width/2/zoom || box.maxY < view.cy - height/2/zoom || box.minY > view.cy + height/2/zoom) continue;
          const highlighted = selected || (hover?.type === 'edge' && hover.id === route.id);
          ctx.lineCap = 'round'; ctx.lineJoin = 'round';
          ctx.strokeStyle = highlighted ? '#3C678A' : route.terminalFailure ? 'rgba(177,88,88,.60)' : 'rgba(65,77,91,.39)';
          ctx.lineWidth = (highlighted ? 1.7 : 0.65) / zoom;
          if (selection && !highlighted) ctx.globalAlpha = .46;
          const growth = birth.growing.get(route.to) || birth.growing.get(route.from);
          const fraction = growth?.factor ?? 1;
          const reverse = !!birth.growing.get(route.from) && !birth.growing.get(route.to);
          drawLine(ctx, points, fraction, reverse);
          ctx.globalAlpha = 1;
          let lens = null;
          if (fraction < 1) {
            const path = reverse ? [...points].reverse() : points;
            pulse(ctx, path, lengths(path), fraction, zoom, settings.impulses);
          }
          if (fraction >= 1 && (highlighted || (settings.arrows && Math.min(from.r, to.r) * zoom >= 5))) {
            lens = lengths(points);
            const arrow = pointAt(points, lens, Math.max(0.5, 1 - 4 / Math.max(5, lens.at(-1) * zoom)));
            const size = (highlighted ? 5 : 3.3) / zoom;
            ctx.fillStyle = highlighted ? '#3C678A' : 'rgba(65,77,91,.64)';
            ctx.beginPath();
            ctx.moveTo(arrow.x, arrow.y);
            ctx.lineTo(arrow.x - size * Math.cos(arrow.angle - .45), arrow.y - size * Math.sin(arrow.angle - .45));
            ctx.lineTo(arrow.x - size * Math.cos(arrow.angle + .45), arrow.y - size * Math.sin(arrow.angle + .45));
            ctx.closePath(); ctx.fill();
          }
          for (const signal of signals) {
            if (signal.id !== route.id) continue;
            lens ||= lengths(points);
            pulse(ctx, points, lens, (animationTime - signal.start) / signal.duration, zoom, settings.impulses);
          }
          sceneEdges.push({id: route.id, points});
        }
      }
      if (activeBirth) drawBirth(activeBirth, zoom);
      const labels = [];
      for (const node of graph.nodes) {
        if (!rendered.has(node.id)) continue;
        const point = shownPoints.get(node.id);
        const radius = point.r * (birth.growing.get(node.id)?.factor ?? 1);
        const pixelRadius = radius * zoom;
        if (pixelRadius < 0.25) continue;
        const color = colorFor(node), picked = isSelected(node.id), hovered = hover?.type === 'node' && hover.id === node.id;
        ctx.save();
        if ((picked || hovered) && pixelRadius > 1) {
          ctx.strokeStyle = '#394A65'; ctx.lineWidth = 1.15 / zoom;
          ctx.setLineDash([2 / zoom, 3 / zoom]);
          ctx.beginPath(); ctx.arc(point.x, point.y, radius + 5 / zoom, 0, TAU); ctx.stroke();
          ctx.setLineDash([]);
        }
        if (node.terminalFailure) {
          const phase = animated() ? (animationTime % 1800) / 1800 : 0.3;
          for (let i = 0; i < 2; i++) {
            const f = (phase + i * 0.46) % 1;
            ctx.strokeStyle = `rgba(205,78,88,${(1 - f) * .64})`;
            ctx.lineWidth = 1.25 / zoom;
            ctx.beginPath(); ctx.arc(point.x, point.y, radius + (4 + f * 12) / zoom, 0, TAU); ctx.stroke();
          }
        }
        const fill = node.terminalFailure ? '#C9515C' : color;
        shape(ctx, point.x, point.y, radius, settings.shapes?.[node.kind] || shapes[node.kind] || shapes.unknown);
        ctx.fillStyle = fill;
        if (pixelRadius >= 2.5 && settings.glow > 0) {
          ctx.shadowColor = fill; ctx.shadowBlur = Math.min(22, (4 + pixelRadius * .25) * settings.glow);
        }
        ctx.fill();
        ctx.shadowBlur = 0;
        ctx.strokeStyle = '#FFFFFF'; ctx.lineWidth = Math.min(radius * .35, 1.25 / zoom); ctx.stroke();
        ctx.restore();
        if (picked || hovered || (settings.labels && pixelRadius >= 7)) labels.push({node, point, radius});
      }
      for (const label of labels) drawLabel(label.node, label.point, label.radius, zoom);
      scenePoints = new Map([...shownPoints].filter(([id]) => rendered.has(id)));
    }

    function frame(now) {
      raf = 0;
      const delta = last ? Math.min(50, Math.max(0, now - last)) : 0;
      last = now;
      if (animated()) {
        animationTime += delta;
        globalAngle += delta * settings.rotation / 1000;
        localAngle += delta * settings.localRotation / 1000;
        // Only the isolated demo intentionally simulates recurring confirmed transfers.
        if (graph?.demo && animationTime >= demoPulseAt) {
          const transferring = routes.filter(route => route.status === 'transfer' || route.activity === true);
          if (transferring.length) {
            signalEdge(transferring[demoPulseIndex++ % transferring.length].id);
            if (transferring.length > 1) signalEdge(transferring[demoPulseIndex++ % transferring.length].id);
          }
          demoPulseAt = animationTime + 470;
        }
        signals = signals.filter(signal => signal.start + signal.duration > animationTime);
      } else {
        if (activeBirth) options.onBirth?.(null);
        activeBirth = null; queued = []; signals = []; transition = null;
      }
      draw();
      const moving = animated() && graph && (settings.rotation || settings.localRotation || graph.demo || graph.nodes.some(node => node.terminalFailure) || activeBirth || queued.length || signals.length || transition);
      if (moving) invalidate();
      else last = 0;
    }

    function hit(x, y) {
      const wx = view.cx + (x - width / 2) / view.zoom, wy = view.cy + (y - height / 2) / view.zoom;
      let best = null, min = Infinity;
      for (const [id, point] of scenePoints) {
        const d = Math.hypot(wx - point.x, wy - point.y);
        if (d * view.zoom < Math.max(point.r * view.zoom + 3, 10) && d < min) {best = {type: 'node', id}; min = d;}
      }
      if (best) return best;
      min = 5 / view.zoom;
      for (const edge of sceneEdges) {
        for (let i = 1; i < edge.points.length; i++) {
          const d = segmentDistance(wx, wy, edge.points[i - 1], edge.points[i]);
          if (d < min) {best = {type: 'edge', id: edge.id}; min = d;}
        }
      }
      return best;
    }

    const observer = new ResizeObserver(resize);
    observer.observe(canvas);
    reduced?.addEventListener?.('change', invalidate);
    resize();
    return {
      setScene, setFocus: updateFocus, invalidate, hit,
      setSelection(value) { selection = value; invalidate(); },
      setHover(value) { hover = value; invalidate(); },
      view: () => ({...view, width, height}),
      screen,
      position: id => scenePoints.get(id),
      dispose() {
        disposed = true; cancelAnimationFrame(raf); observer.disconnect();
        reduced?.removeEventListener?.('change', invalidate);
      }
    };
  }
  Orbit.createRenderer = createRenderer;
  Orbit.shapeDefaults = shapes;
})(globalThis.Orbit ||= {});
