'use strict';

const ADAPTIVE_THRESHOLD = 5;
const ADAPTIVE_PREFERENCE = 'workbench.infernum.adaptive.threshold';

function adaptivePreference(update, key = ADAPTIVE_PREFERENCE) {
  if (typeof window === 'undefined') return () => {};
  if (window.parent === window) {
    try {
      const saved = localStorage.getItem(key);
      if (saved !== null) update(Number(saved));
    } catch { /* An opaque origin needs the Playground bridge. */ }
    return value => {
      try { localStorage.setItem(key, String(value)); } catch { /* Keep the active preference. */ }
    };
  }
  window.addEventListener('message', event => {
    if (event.source === window.parent && event.data?.type === 'infernum.adaptive.threshold') {
      update(event.data.threshold);
    }
  });
  window.parent.postMessage({type:'infernum.adaptive.preferences', action:'read'}, '*');
  return threshold => window.parent.postMessage({type:'infernum.adaptive.preferences', action:'save', threshold}, '*');
}

function adaptiveWorker() {
  const url = URL.createObjectURL(new Blob([ADAPTIVE_WORKER_SOURCE], {type:'text/javascript'}));
  try { return new Worker(url); } finally { URL.revokeObjectURL(url); }
}

function adaptiveLayouts(key) {
  const storage = `workbench.infernum.adaptive.layout.${key}`;
  if (typeof window === 'undefined') return {read:async () => null, save:() => {}};
  if (window.parent === window) return {
    async read() {
      try { return localStorage.getItem(storage); } catch { return null; }
    },
    save(value) {
      try {
        if (value === null) localStorage.removeItem(storage);
        else localStorage.setItem(storage, value);
      } catch { /* The active layout remains available. */ }
    },
  };
  return {
    read:() => new Promise(resolve => {
      const receive = event => {
        if (event.source === window.parent && event.data?.type === 'infernum.adaptive.layout.result' &&
            event.data.key === key) finish(event.data.value);
      };
      const timeout = setTimeout(() => finish(null), 300);
      function finish(value) {
        clearTimeout(timeout);
        window.removeEventListener('message', receive);
        resolve(value);
      }
      window.addEventListener('message', receive);
      window.parent.postMessage({type:'infernum.adaptive.layout', action:'read', key}, '*');
    }),
    save:value => window.parent.postMessage({type:'infernum.adaptive.layout', action:'save', key, value}, '*'),
  };
}

class AdaptiveSession {
  constructor(algorithm, {seed, spawn = adaptiveWorker, preference = adaptivePreference, layouts = adaptiveLayouts} = {}) {
    this.algorithm = algorithm;
    const querySeed = typeof location === 'undefined' ? null : new URLSearchParams(location.search).get('seed');
    const requested = seed ?? (querySeed?.trim() ? Number(querySeed) : 120);
    this.seed = Number.isSafeInteger(requested) && requested >= 0 && requested <= 0xffffffff ? requested : 120;
    this.spawn = spawn;
    this.onChange = () => {};
    this.state = {
      mode:'ordered', topologySnapshot:null, worldState:null, layoutState:null, runtimeState:null,
      quality:null, disorder:null, threshold:ADAPTIVE_THRESHOLD, offer:false, busy:null, draft:null,
      comparison:null, canUndo:false, message:'', timingMs:null, revision:0,
    };
    this.baseline = null;
    this.dismissed = null;
    this.worker = null;
    this.job = null;
    this.rollback = null;
    this.topologyTimer = null;
    this.topologyChange = null;
    this.state.topologyPending = false;
    this.savePreference = preference(value => this.setThreshold(value, false));
    this.layouts = layouts(`${algorithm}:${this.seed}`);
  }

  publish(updates = {}) {
    const next = {...this.state, ...updates};
    next.disorder = next.quality && AdaptiveQuality.disorder(next.quality, this.baseline, next.threshold);
    const signature = `${next.revision}:${next.disorder?.d}`;
    if (!next.disorder?.shouldOffer) this.dismissed = null;
    next.offer = Boolean(next.disorder?.shouldOffer && this.dismissed !== signature &&
      !next.busy && !next.draft && !next.topologyPending);
    this.state = next;
    this.onChange(this.state);
  }

  setThreshold(value, save = true) {
    if (!Number.isFinite(value) || value < 0) return false;
    if (value !== this.state.threshold) this.publish({threshold:value});
    if (save) this.savePreference(value);
    return true;
  }

  defer() {
    if (!this.state.offer) return;
    this.dismissed = `${this.state.revision}:${this.state.disorder.d}`;
    this.publish({message:''});
    this.saveLayout();
  }

  setActivity(mode) {
    if (!this.state.runtimeState) return;
    this.publish({runtimeState:{...this.state.runtimeState, mode}});
  }

  request(action, payload) {
    return new Promise((resolve, reject) => {
      const worker = this.worker ||= this.spawn();
      this.job = {resolve, reject};
      worker.onmessage = ({data}) => {
        if (worker !== this.worker) return;
        this.job = null;
        if (data.error) reject(new Error(data.error));
        else resolve(data.result);
      };
      worker.onerror = event => {
        if (worker !== this.worker) return;
        this.job = null;
        worker.terminate();
        this.worker = null;
        reject(new Error(event.message || 'Ошибка фонового генератора.'));
      };
      worker.postMessage({action, ...payload});
    });
  }

  stopWorker() {
    this.worker?.terminate();
    this.worker = null;
    this.job?.resolve(null);
    this.job = null;
  }

  clearTopologyChange() {
    clearTimeout(this.topologyTimer);
    this.topologyTimer = null;
    this.topologyChange = null;
  }

  async start() {
    this.publish({busy:'load'});
    try {
      const raw = await this.layouts.read();
      const saved = raw && raw.length < 180000 ? JSON.parse(raw) : null;
      if (saved) {
        const result = await this.request('restore', {algorithm:this.algorithm, seed:this.seed, saved});
        if (!result) return;
        this.baseline = result.baseline;
        this.rollback = result.rollback;
        this.dismissed = Number.isFinite(result.dismissed) ? `1:${result.dismissed}` : null;
        this.publish({...result.current, revision:1, mode:result.mode, comparison:result.comparison,
          busy:null, runtimeState:result.runtimeState, canUndo:Boolean(this.rollback), message:'Раскладка восстановлена.'});
        return;
      }
    } catch { /* Reopen the deterministic starting state if this revision is unavailable. */ }
    await this.reset('ordered');
  }

  async reset(mode = this.state.mode) {
    if (mode !== 'ordered' && mode !== 'overloaded') return;
    if (this.job) this.stopWorker();
    this.clearTopologyChange();
    this.publish({busy:'load', message:'', draft:null, topologyPending:false});
    try {
      const result = await this.request('load', {algorithm:this.algorithm, seed:this.seed, mode});
      if (!result) return;
      this.baseline = result.baseline;
      this.dismissed = null;
      this.rollback = null;
      this.publish({...result.current, mode, runtimeState:result.runtimeState, busy:null, comparison:null,
        canUndo:false, revision:this.state.revision + 1});
      this.layouts.save(null);
    } catch (error) {
      this.publish({busy:null, message:`Город не загружен. ${error.message}`});
    }
  }

  snapshot() {
    const {topologySnapshot, worldState, layoutState, quality, revision, timingMs} = this.state;
    return {topologySnapshot, worldState, layoutState, quality, revision, timingMs};
  }

  saveLayout() {
    const {worldState, layoutState, mode, topologySnapshot} = this.state;
    if (topologySnapshot?.version !== 'demo-1') return;
    const rollback = this.rollback && {worldState:this.rollback.worldState, layoutState:this.rollback.layoutState};
    const dismissed = this.dismissed ? this.state.disorder?.d : null;
    this.layouts.save(JSON.stringify({version:1, mode, worldState, layoutState, rollback, dismissed,
      timingMs:this.state.comparison?.timingMs}));
  }

  async preview() {
    if (this.state.busy || this.state.draft || this.state.topologyPending || !this.state.layoutState) return;
    const snapshot = this.snapshot();
    const baseline = this.baseline;
    this.publish({busy:'rebuild', message:''});
    try {
      const result = await this.request('rebuild', {algorithm:this.algorithm, seed:this.seed, snapshot, baseline});
      if (!result) return;
      if (snapshot.revision !== this.state.revision || this.state.topologyPending) {
        this.publish({busy:null, message:'Топология изменилась. Рассчитайте пересборку заново.'});
        return;
      }
      if (!result.valid || result.topologySnapshot === null ||
          JSON.stringify(result.topologySnapshot) !== JSON.stringify(snapshot.topologySnapshot)) {
        this.publish({busy:null, message:'Новая раскладка не прошла проверку ограничений.'});
        return;
      }
      const before = {...snapshot.quality,
        disorder:AdaptiveQuality.disorder(snapshot.quality, baseline, this.state.threshold)};
      const after = {...result.quality,
        disorder:AdaptiveQuality.disorder(result.quality, result.reference || baseline, this.state.threshold)};
      if (after.q >= before.q) {
        this.publish({busy:null, message:'Улучшение не найдено. Текущая раскладка сохранена.'});
        return;
      }
      this.publish({busy:null, draft:{...result, revision:snapshot.revision, before, after, disorder:after.disorder}});
    } catch (error) {
      this.publish({busy:null, message:`Пересборка не завершена. ${error.message}`});
    }
  }

  apply() {
    const draft = this.state.draft;
    if (!draft || this.state.busy || this.state.topologyPending || draft.revision !== this.state.revision) return false;
    this.rollback = this.snapshot();
    const reference = draft.reference || this.baseline;
    this.baseline = !reference || draft.quality.q < reference.q
      ? {q:draft.quality.q, layoutState:draft.layoutState, baselineKey:draft.quality.baselineKey} : reference;
    const {before, after, movement, timingMs, worldState, layoutState, quality} = draft;
    this.publish({worldState, layoutState, quality, timingMs, draft:null, canUndo:true,
      comparison:{before, after, movement, timingMs}, revision:this.state.revision + 1, message:'Город пересобран.'});
    this.saveLayout();
    return true;
  }

  cancel() {
    if (!this.state.busy && !this.state.draft) return;
    if (this.state.busy === 'growth') return;
    if (this.job) this.stopWorker();
    if (this.state.disorder?.shouldOffer) this.dismissed = `${this.state.revision}:${this.state.disorder.d}`;
    this.publish({busy:null, draft:null, message:'Расчёт отменён.'});
    this.saveLayout();
  }

  undo() {
    if (!this.rollback || this.state.busy || this.state.draft || this.state.topologyPending) return false;
    const {layoutState, quality, timingMs} = this.rollback;
    this.rollback = null;
    const worldState = this.state.worldState;
    const topology = this.state.topologySnapshot;
    const refreshedQuality = quality.baselineKey === this.state.quality.baselineKey ? quality
      : AdaptiveQuality.measure({topology, world:worldState, layout:{...layoutState,
        buildableTiles:worldState.buildableTiles, exploredArea:worldState.exploredArea}});
    this.dismissed = `${this.state.revision + 1}:${AdaptiveQuality.disorder(refreshedQuality, this.baseline,
      this.state.threshold).d}`;
    this.publish({layoutState, quality:refreshedQuality, timingMs, canUndo:false, comparison:null,
      revision:this.state.revision + 1, message:'Предыдущая раскладка восстановлена.'});
    this.saveLayout();
    return true;
  }

  queueTopology(topologySnapshot) {
    if (!this.state.layoutState || this.state.busy === 'load') return;
    if (this.state.busy === 'rebuild') this.stopWorker();
    this.clearTopologyChange();
    this.topologyChange = topologySnapshot;
    this.topologyTimer = setTimeout(() => this.applyTopology(), 80);
    this.publish({topologyPending:true, draft:null,
      busy:this.state.busy === 'growth' ? 'growth' : null, message:'Топология обновляется.'});
  }

  async applyTopology() {
    if (this.state.busy || !this.topologyChange) return;
    const topology = this.topologyChange;
    this.clearTopologyChange();
    const snapshot = this.snapshot();
    this.publish({busy:'growth'});
    try {
      const result = await this.request('growth', {algorithm:this.algorithm, seed:this.seed, snapshot, topology});
      if (!result) return;
      this.baseline = result.baseline;
      this.rollback = null;
      const prior = this.state.runtimeState;
      const runtimeState = {...result.runtimeState, mode:prior.mode, history:prior.history, revision:prior.revision};
      for (const kind of ['services', 'edges']) {
        runtimeState[kind] = Object.fromEntries(Object.entries(runtimeState[kind] || {}).map(([id, value]) =>
          [id, prior[kind]?.[id] ?? value]));
      }
      this.publish({...result.current, runtimeState,
        busy:null, draft:null, comparison:null, topologyPending:Boolean(this.topologyChange), canUndo:false,
        revision:this.state.revision + 1, message:'Топология обновлена.'});
    } catch (error) {
      this.publish({busy:null, topologyPending:Boolean(this.topologyChange), message:`Город сохранён. ${error.message}`});
    }
    if (this.topologyChange) this.applyTopology();
  }
}

globalThis.AdaptiveSession = AdaptiveSession;
