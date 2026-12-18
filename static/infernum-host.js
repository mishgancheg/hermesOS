const adaptivePreference = 'workbench.infernum.adaptive.threshold';
const adaptiveFrames = new WeakMap();
export const infernumWorkerProfiles = Object.freeze(['infernum-adaptive', 'infernum-terrain', 'infernum-citadel', 'infernum-operations']);
const infernumProjectionReads = new WeakMap();

export function makePreviewFrame({title, src, className, profile, onConnect}) {
  const frame = document.createElement('iframe');
  frame.className = className;
  frame.title = title;
  frame.setAttribute('sandbox', 'allow-scripts');
  frame.referrerPolicy = 'no-referrer';
  if (infernumWorkerProfiles.includes(profile)) adaptiveFrames.set(frame, {profile, src, onConnect});
  frame.src = src;
  return frame;
}

function registeredFrame(frame) {
  const registration = adaptiveFrames.get(frame);
  return registration && frame.isConnected && !frame.hasAttribute('srcdoc') &&
    frame.getAttribute('src') === registration.src && frame.getAttribute('sandbox') === 'allow-scripts';
}

window.addEventListener('message', async event => {
  const {type, requestId} = event.data || {};
  if (event.origin !== 'null' || !['infernum.adaptive.preferences', 'infernum.adaptive.layout', 'infernum.projection.read'].includes(type)) return;
  const frames = Array.from(document.querySelectorAll('iframe')).filter(registeredFrame);
  const frame = frames.find(candidate => candidate.contentWindow === event.source);
  if (!frame) return;
  const {profile, onConnect} = adaptiveFrames.get(frame);
  if (type === 'infernum.projection.read') {
    if (profile !== 'infernum-operations' || typeof requestId !== 'string' || !/^p6-[0-9]{1,14}$/.test(requestId)) return;
    onConnect?.();
    let read = infernumProjectionReads.get(frame);
    if (!read || Date.now() - read.started >= 3000) {
      const request = fetch('api/infernum/projection', {cache:'no-store', signal:AbortSignal.timeout(6000)})
        .then(response => response.ok ? response.json() : null).catch(() => null);
      read = {started:Date.now(), request};
      infernumProjectionReads.set(frame, read);
    }
    const value = await read.request;
    if (registeredFrame(frame) && frame.contentWindow === event.source) {
      frame.contentWindow.postMessage({type:'infernum.projection.result', requestId, value}, '*');
    }
    return;
  }
  if (type === 'infernum.adaptive.layout') {
    const {action, key, value} = event.data;
    const patterns = {
      'infernum-terrain': /^terrain:(?:[ABC]|explore):\d{1,10}$/,
      'infernum-citadel': /^p3:(?:(?:A|frontier|cache|camera):\d{1,10}|preferences)$/,
      'infernum-operations': /^(?:p3:(?:(?:A|frontier|cache|camera):\d{1,10}|preferences)|p5:city:\d{1,10}|p8:(?:frontier|city):\d{1,10})$/,
      'infernum-adaptive': /^[ABC]:\d{1,10}$/,
    };
    const pattern = patterns[profile];
    if (typeof key !== 'string' || !pattern.test(key)) return;
    if (action === 'read') onConnect?.();
    const storage = `workbench.infernum.adaptive.layout.${key}`;
    if (action === 'read') {
      let saved = null;
      try { saved = localStorage.getItem(storage); } catch { /* Start from the demo seed. */ }
      frame.contentWindow.postMessage({type:'infernum.adaptive.layout.result', key, value:saved}, '*');
    } else if (action === 'save' && (value === null || typeof value === 'string' &&
        value.length < (key.startsWith('p3:cache:') ? 720000 : 180000))) {
      try {
        if (value === null) localStorage.removeItem(storage);
        else {
          if (key.startsWith('p3:cache:')) {
            const prefix = 'workbench.infernum.adaptive.layout.p3:cache:';
            const other = Object.keys(localStorage).filter(name => name.startsWith(prefix) && name !== storage);
            for (const name of other) localStorage.removeItem(name);
          }
          localStorage.setItem(storage, value);
        }
      } catch { /* The active layout remains available. */ }
    }
    return;
  }
  const preference = {
    'infernum-terrain': 'workbench.infernum.terrain.threshold',
    'infernum-citadel': 'workbench.infernum.citadel.threshold',
    'infernum-operations': 'workbench.infernum.citadel.threshold',
  }[profile] || adaptivePreference;
  if (event.data.action === 'read') {
    let threshold = 5;
    try {
      const saved = localStorage.getItem(preference) ?? localStorage.getItem(adaptivePreference);
      if (saved !== null && Number.isFinite(Number(saved)) && Number(saved) >= 0) threshold = Number(saved);
    } catch { /* The preview can still use the default. */ }
    frame.contentWindow.postMessage({type:'infernum.adaptive.threshold', threshold}, '*');
    return;
  }
  const {threshold} = event.data;
  if (event.data.action !== 'save' || !Number.isFinite(threshold) || threshold < 0) return;
  try { localStorage.setItem(preference, String(threshold)); } catch { /* Keep the active preference. */ }
  for (const candidate of frames) {
    if (candidate !== frame && adaptiveFrames.get(candidate).profile === profile) {
      candidate.contentWindow.postMessage({type:'infernum.adaptive.threshold', threshold}, '*');
    }
  }
});
