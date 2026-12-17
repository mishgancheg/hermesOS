'use strict';

function captureLayout(generated, start, previous) {
  const {topology, world, layout} = generated;
  const quality = AdaptiveQuality.measure({topology, world, layout, previous});
  return {
    topologySnapshot:topology, worldState:world, layoutState:layout, quality,
    timingMs:performance.now() - start,
  };
}

function validLayout(snapshot) {
  const {topologySnapshot, worldState, layoutState} = snapshot;
  return AdaptiveQuality.validate({topology:topologySnapshot, world:worldState, layout:layoutState}).valid;
}

function baselineFor(layout, current = layout) {
  if (!validLayout({...current, layoutState:layout.layoutState})) return null;
  return {q:layout.quality.q, layoutState:layout.layoutState, baselineKey:current.quality.baselineKey};
}

function loadCity({algorithm, seed, mode}) {
  const start = performance.now();
  const topology = AdaptiveEngine.demoTopology();
  const ordered = captureLayout(AdaptiveEngine.generate({algorithm, seed, topology}), start);
  if (!validLayout(ordered)) throw new Error('Исходная раскладка не прошла проверку.');
  let current = ordered;
  if (mode === 'overloaded') {
    const degradedStart = performance.now();
    current = captureLayout(AdaptiveEngine.degrade({algorithm, seed, topology, world:ordered.worldState,
      ordered:ordered.layoutState}), degradedStart);
    if (!validLayout(current)) throw new Error('Диагностическая раскладка не прошла проверку.');
  }
  return {current, baseline:baselineFor(ordered, current), runtimeState:AdaptiveEngine.runtime(topology)};
}

function rebuildCity({algorithm, seed, snapshot, baseline}) {
  const start = performance.now();
  const options = {algorithm, seed, topology:snapshot.topologySnapshot,
    world:snapshot.worldState, previous:snapshot.layoutState};
  let generated;
  let failure;
  try { generated = AdaptiveEngine.generate(options); } catch (error) { failure = error; }
  if (!generated || snapshot.quality.q > 0 && generated.metrics.q >= snapshot.quality.q) {
    try {
      const expanded = AdaptiveEngine.generate({...options, allowExpand:true});
      if (!generated || expanded.metrics.q < generated.metrics.q) generated = expanded;
    } catch (error) { failure = error; }
  }
  if (!generated) throw failure;
  const rebuilt = captureLayout(generated, start, snapshot.layoutState);
  const {moved, maxMovement, meanMovement} = rebuilt.quality;
  const reference = baseline && validLayout({...rebuilt, layoutState:baseline.layoutState})
    ? {...baseline, baselineKey:rebuilt.quality.baselineKey} : null;
  return {...rebuilt, reference, valid:validLayout(rebuilt), movement:{moved, maxMovement, meanMovement}};
}

function growCity({algorithm, seed, snapshot, topology}) {
  const start = performance.now();
  const current = captureLayout(AdaptiveEngine.grow({algorithm, seed, topology,
    previousTopology:snapshot.topologySnapshot, world:snapshot.worldState, layout:snapshot.layoutState}),
  start, snapshot.layoutState);
  if (!validLayout(current)) throw new Error('Изменения топологии не удалось разместить.');
  if (current.quality.q === 0) {
    return {current, baseline:baselineFor(current), runtimeState:AdaptiveEngine.runtime(topology)};
  }
  const candidate = rebuildCity({algorithm, seed, snapshot:current});
  const best = candidate.valid && candidate.quality.q < current.quality.q ? candidate : current;
  return {current, baseline:baselineFor(best, current) || baselineFor(current), runtimeState:AdaptiveEngine.runtime(topology)};
}

function restoreCity({algorithm, seed, saved}) {
  if (saved.version !== 1 || !['ordered', 'overloaded'].includes(saved.mode)) throw new Error('Версия раскладки изменилась.');
  const topology = AdaptiveEngine.demoTopology();
  const start = performance.now();
  function restore(entry, previous) {
    const world = entry.worldState;
    const layout = entry.layoutState;
    if (world?.version !== AdaptiveEngine.version || world.seed !== seed || world.exploredChunks?.length > 64 ||
        layout?.version !== AdaptiveEngine.version || layout.algorithm !== algorithm ||
        AdaptiveEngine.matchesWorld?.(world) === false) throw new Error('Снимок устарел.');
    const snapshot = captureLayout({topology, world, layout}, start, previous);
    if (!validLayout(snapshot)) throw new Error('Снимок не прошёл проверку.');
    return snapshot;
  }
  const rollback = saved.rollback ? restore(saved.rollback) : null;
  const current = restore(saved, rollback?.layoutState);
  const reference = current.quality.q === 0 ? current : rebuildCity({algorithm, seed, snapshot:current});
  const baseline = baselineFor(reference, current);
  const {moved, maxMovement, meanMovement} = current.quality;
  return {current, rollback, baseline, mode:saved.mode, dismissed:saved.dismissed,
    runtimeState:AdaptiveEngine.runtime(topology), comparison:rollback ? {
      before:{...rollback.quality, disorder:AdaptiveQuality.disorder(rollback.quality.q, baseline?.q ?? null)},
      after:{...current.quality, disorder:AdaptiveQuality.disorder(current.quality, baseline)},
      movement:{moved, maxMovement, meanMovement}, timingMs:saved.timingMs,
    } : null};
}

const adaptiveJobs = {load:loadCity, rebuild:rebuildCity, growth:growCity, restore:restoreCity};

self.onmessage = ({data}) => {
  try {
    const job = adaptiveJobs[data.action];
    if (!Object.hasOwn(adaptiveJobs, data.action)) throw new Error('Неизвестная операция генератора.');
    self.postMessage({result:job(data)});
  } catch (error) {
    self.postMessage({error:error.message});
  }
};
