(() => {
  const key = 'hermes.orbit.v1.demo';
  let stored = null;
  let session;
  let timer;

  function start(value) {
    if (session) return;
    clearTimeout(timer);
    window.removeEventListener('message', receive);
    stored = typeof value === 'string' ? value : null;
    const storage = {
      getItem: name => name === key ? stored : null,
      setItem(name, next) {
        if (name !== key) return;
        stored = next;
        if (window.parent !== window) window.parent.postMessage({type:'orbit.demo.write', value:next}, '*');
      },
      removeItem(name) {
        if (name !== key) return;
        stored = null;
        if (window.parent !== window) window.parent.postMessage({type:'orbit.demo.write', value:null}, '*');
      },
    };
    session = globalThis.Orbit.mount(document.querySelector('#orbit-demo'), {
      demo:true, storage,
      createWorker() {
        const source = document.querySelector('#orbit-worker-source').textContent;
        const url = URL.createObjectURL(new Blob([source], {type:'text/javascript'}));
        try { return new Worker(url); } finally { URL.revokeObjectURL(url); }
      },
    });
  }

  function receive(event) {
    if (event.source === window.parent && event.data?.type === 'orbit.demo.result') start(event.data.value);
  }

  function capture(event) {
    const {type, requestId} = event.data || {};
    if (event.source !== window.parent || type !== 'playground.capture' ||
        typeof requestId !== 'string' || requestId.length > 160) return;
    const map = document.querySelector('[data-orbit-map]');
    if (!(map instanceof HTMLCanvasElement)) return;
    const image = document.createElement('canvas');
    const scale = Math.min(1, 1200 / Math.max(map.width, map.height));
    image.width = Math.round(map.width * scale);
    image.height = Math.round(map.height * scale);
    const ctx = image.getContext('2d');
    ctx.fillStyle = '#F7F6F2';
    ctx.fillRect(0, 0, image.width, image.height);
    ctx.drawImage(map, 0, 0, image.width, image.height);
    window.parent.postMessage({type:'playground.capture.result', requestId,
      dataURL:image.toDataURL('image/png')}, '*');
  }

  if (window.parent === window) {
    start(null);
  } else {
    window.addEventListener('message', receive);
    window.addEventListener('message', capture);
    window.parent.postMessage({type:'orbit.demo.read'}, '*');
    timer = setTimeout(() => start(null), 800);
  }
  window.addEventListener('pagehide', () => {
    clearTimeout(timer);
    window.removeEventListener('message', receive);
    window.removeEventListener('message', capture);
    session?.dispose();
  }, {once:true});
})();
