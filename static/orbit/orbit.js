(function (Orbit) {
  'use strict';

  const types = {core:'Ядро', agent:'Агентская система', llm:'Спутник LLM', decision:'Модель решений', service:'Модуль / инструмент', unknown:'Неизвестный тип'};
  const statuses = {active:'Активен', running:'В работе', idle:'Дежурит', transfer:'Передача', waiting:'Ожидание', queued:'В очереди', retrying:'Повтор', recovering:'Восстановление', recovered:'Восстановлен', fault:'Ошибка', error:'Ошибка', failed:'Сбой', unavailable:'Нет данных', available:'На связи', ready:'Готов', disabled:'Отключён', stopped:'Остановлен', scheduled:'По расписанию'};
  const directions = {request:'Запрос', response:'Ответ', call:'Вызов', event:'Событие'};
  const defaultSettings = {
    seed:'orbit', strategy:'A', nodeScale:1, orbitScale:1, orbitGap:18, threshold:5,
    rotation:.012, localRotation:.016, glow:.85, impulses:1, orbits:true, links:true,
    labels:false, arrows:true, effects:true, motion:'full', detail:'auto', sensitivity:1,
    minZoom:.015, maxZoom:9, shapes:{...Orbit.shapeDefaults}, colors:{}
  };
  const ranges = {nodeScale:[.45,3], orbitScale:[.5,3], orbitGap:[0,150], threshold:[0,1000000], rotation:[0,.16], localRotation:[0,.2], glow:[0,2], impulses:[0,1.5], sensitivity:[.3,2], minZoom:[.005,.3], maxZoom:[1,15]};
  const geometryFields = ['seed','strategy','nodeScale','orbitScale','orbitGap'];
  const metricNames = {requests:'Запросы', failures:'Ошибки', windowSeconds:'Окно, с', precisionSeconds:'Точность, с', directionSpecific:'Раздельный учёт направлений', attempts:'Попытки', lastObservedAt:'Последнее наблюдение'};
  const qualityNames = {occ:'Окклюзии', cross:'Пересечения', overlap:'Наложения каналов', crowd:'Скученность', detour:'Обходы', space:'Разрыв связей'};
  const clamp = (n, low, high) => Math.max(low, Math.min(high, n));
  const rows = value => Array.isArray(value) ? value : [];
  const asText = value => {
    if (value == null || value === '') return 'Нет данных';
    if (typeof value === 'boolean') return value ? 'Да' : 'Нет';
    return typeof value === 'object' ? JSON.stringify(value) : String(value);
  };
  const stamp = raw => {
    if (!raw) return 'Нет данных';
    const date = new Date(raw);
    return Number.isNaN(date.valueOf()) ? String(raw) : date.toLocaleString('ru-RU', {day:'2-digit', month:'2-digit', hour:'2-digit', minute:'2-digit', second:'2-digit'});
  };

  function validateSettings(raw = {}) {
    const settings = {...defaultSettings, shapes:{...defaultSettings.shapes}, colors:{}};
    for (const [key, [min, max]] of Object.entries(ranges)) {
      if (typeof raw[key] === 'number' && Number.isFinite(raw[key])) settings[key] = clamp(raw[key], min, max);
    }
    for (const key of ['orbits','links','labels','arrows','effects']) if (typeof raw[key] === 'boolean') settings[key] = raw[key];
    if (['A','B','C'].includes(raw.strategy)) settings.strategy = raw.strategy;
    if (['full','reduced','paused'].includes(raw.motion)) settings.motion = raw.motion;
    if (['auto','all'].includes(raw.detail)) settings.detail = raw.detail;
    if (typeof raw.seed === 'string') settings.seed = raw.seed.slice(0, 100) || 'orbit';
    for (const [key, shape] of Object.entries(raw.shapes || {})) {
      if (Object.hasOwn(types, key) && ['pentagon','diamond','square','circle','hexagon'].includes(shape)) settings.shapes[key] = shape;
    }
    for (const [key, color] of Object.entries(raw.colors || {})) {
      if (/^#[0-9a-f]{6}$/i.test(key) && /^#[0-9a-f]{6}$/i.test(color)) settings.colors[key] = color;
    }
    return settings;
  }

  function element(tag, attributes = {}, ...children) {
    const e = document.createElement(tag);
    for (const [key, value] of Object.entries(attributes)) {
      if (value == null) continue;
      if (key === 'class') e.className = value;
      else if (key === 'hidden' || key === 'disabled') e[key] = value;
      else e.setAttribute(key, value);
    }
    for (const child of children.flat()) if (child != null) e.append(child instanceof Node ? child : document.createTextNode(String(child)));
    return e;
  }
  function button(label, click, className = '', attributes = {}) {
    const out = element('button', {type:'button', class:className, ...attributes}, label);
    out.addEventListener('click', click);
    return out;
  }
  function detailList(entries) {
    const list = element('dl', {class:'orbit-details'});
    for (const [name, value] of entries) list.append(element('dt', {}, name), element('dd', {}, asText(value)));
    return list;
  }
  function heading(text) { return element('h3', {class:'orbit-subhead'}, text); }
  function metricList(metrics) {
    const entries = Object.entries(metrics || {}).map(([key, value]) => [metricNames[key] || key, key === 'lastObservedAt' ? stamp(value) : value]);
    return entries.length ? detailList(entries) : element('p', {class:'orbit-note'}, 'Нет доступных метрик.');
  }

  function mount(root, options = {}) {
    if (!root || typeof root.replaceChildren !== 'function') throw new TypeError('ORBIT requires a mount element.');
    const demo = options.demo === true, key = `hermes.orbit.v1.${demo ? 'demo' : 'live'}`;
    let storage = options.storage;
    if (!storage) try { storage = globalThis.localStorage; } catch { storage = null; }
    let saved = {};
    try { saved = JSON.parse(storage?.getItem(key) || '{}') || {}; } catch { saved = {}; }
    const settings = validateSettings(saved.settings), camera = {cx:0, cy:0, zoom:1};
    let graph = null, snapshot = null, layout = null, routes = [], focusId = null, selected = null;
    let panelMode = null, atlasTab = 'hierarchy', treeSearch = '', preview = null, previewing = false, undo = null;
    let worker = null, optimization = null, planning = false, planningError = '', requestNumber = 0;
    let disposed = false, fetching = false, pendingRefresh = null, poll = 0, saveTimer = 0, optimizeTimer = 0;
    let cameraLoaded = false, seenNodes = new Set(), seenEvents = new Set(), emitted = [], lastObserved = null;
    let noticeText = '', activeStatus = 'Подключение', stale = false, statusError = '';
    const nodeById = new Map(), edgeById = new Map();
    const listeners = new AbortController();
    const listen = (target, name, fn, config = {}) => target.addEventListener(name, fn, {...config, signal:listeners.signal});

    const app = element('section', {class:'orbit-app', 'aria-label':'ORBIT · Орбитальная карта'});
    const title = element('h1', {class:'orbit-title'}, element('span', {class:'orbit-emblem', 'aria-hidden':'true'}, '◎'), 'ORBIT');
    const subtitle = element('span', {class:'orbit-subtitle'}, 'Орбитальная карта Hermes');
    const connection = element('span', {class:'orbit-connection', role:'status'}, 'Подключение');
    const crumbs = element('div', {class:'orbit-crumbs', 'aria-label':'Текущая система'});
    const actions = element('div', {class:'orbit-actions'});
    const atlasButton = button('Атлас системы', () => openAtlas(), 'orbit-action', {'aria-expanded':'false'});
    const overviewButton = button('Ядро', () => focus(null), 'orbit-action orbit-overview', {title:'Вернуться к Hermes (H)'});
    const novaButton = demo ? button('✳ Сверхновая · добавить модуль', addModule, 'orbit-primary') : null;
    actions.append(overviewButton, atlasButton);
    if (novaButton) actions.append(novaButton);
    else actions.append(button('Обновить', refresh, 'orbit-action', {title:'Обновить снимок Workbench'}));
    const header = element('header', {class:'orbit-header'}, element('div', {class:'orbit-identity'}, title, subtitle), connection, actions);
    const canvas = element('canvas', {class:'orbit-canvas', tabindex:'0', 'data-orbit-map':'', 'aria-label':'Орбитальная карта. Стрелки перемещают камеру, плюс и минус меняют масштаб. Tab переключает элементы управления, Enter открывает выбранный узел. Полный список узлов в Атласе.'});
    const empty = element('div', {class:'orbit-empty', role:'status'}, 'Загрузка топологии Workbench…');
    const tooltip = element('div', {class:'orbit-tooltip', hidden:true, role:'status'});
    const birthStatus = element('div', {class:'orbit-birth-status', hidden:true, role:'status'});
    const zoomLabel = element('span', {class:'orbit-zoom-label'}, '100%');
    const zoomControls = element('div', {class:'orbit-zoom-controls', 'aria-label':'Управление камерой'},
      button('−', () => zoomBy(1/1.26), 'orbit-icon', {'aria-label':'Уменьшить масштаб'}), zoomLabel,
      button('+', () => zoomBy(1.26), 'orbit-icon', {'aria-label':'Увеличить масштаб'}),
      button('⛶', () => fit(true), 'orbit-icon', {'aria-label':'Показать всю систему', title:'Вписать систему в окно'}));
    const pauseButton = button('Ⅱ', () => setSettings({motion:settings.motion === 'paused' ? 'full' : 'paused'}), 'orbit-icon', {'aria-label':'Приостановить анимацию', title:'Приостановить анимацию'});
    zoomControls.append(pauseButton);
    const panelTitle = element('h2', {class:'orbit-panel-title'});
    const panelBody = element('div', {class:'orbit-panel-body'});
    const panel = element('aside', {class:'orbit-panel', hidden:true, 'aria-label':'Атлас и инспектор'},
      element('header', {class:'orbit-panel-header'}, panelTitle, button('×', closePanel, 'orbit-icon', {'aria-label':'Закрыть панель'})), panelBody);
    const reconfigureBanner = element('div', {class:'orbit-reconfigure-banner', hidden:true});
    const stage = element('div', {class:'orbit-stage'}, canvas, empty, crumbs, tooltip, birthStatus, reconfigureBanner, zoomControls, panel);
    const info = element('div', {class:'orbit-info'});
    const feedback = element('span', {class:'orbit-feedback', role:'status', 'aria-live':'polite'});
    const legend = element('div', {class:'orbit-legend', 'aria-label':'Обозначения'},
      element('span', {}, element('i', {class:'orbit-legend-signal'}), 'Передача'), element('span', {}, element('i', {class:'orbit-legend-failure'}), 'Неустранённый сбой'));
    const foot = element('footer', {class:'orbit-footer'}, info, feedback, legend);
    app.append(header, stage, foot);
    root.replaceChildren(app);

    const renderer = Orbit.createRenderer(canvas, {settings, camera, onBirth(node) {
      birthStatus.hidden = !node;
      birthStatus.textContent = node ? `✳ Сверхновая · ${node.label || node.name}` : '';
    }});

    function say(text) {
      noticeText = text; feedback.textContent = text;
      options.notify?.(text);
    }
    function rootId() { return graph?.nodes.find(node => node.id === 'hermes')?.id || graph?.nodes.find(node => node.kind === 'core')?.id || graph?.nodes[0]?.id || null; }
    function nodeName(id) { return nodeById.get(id)?.label || nodeById.get(id)?.name || id || '—'; }
    function reloadScene(births = [], activity = []) {
      const target = previewing && preview ? preview : {layout, routes};
      if (graph && target.layout) renderer.setScene(graph, target.layout, target.routes, births, activity);
      renderer.setSelection(selected);
      renderer.setFocus(focusId);
    }
    function updateChrome() {
      connection.textContent = demo ? 'ДЕМО · учебная топология' : stale ? 'Снимок устарел' : activeStatus;
      connection.dataset.state = demo ? 'demo' : stale ? 'stale' : graph ? 'ready' : 'loading';
      empty.hidden = !!graph;
      empty.textContent = statusError || (demo ? 'Загрузка демонстрации…' : 'Загрузка топологии Workbench…');
      if (graph) {
        const failures = graph.nodes.filter(node => node.terminalFailure).length;
        info.textContent = `${graph.nodes.length} узл. · ${graph.edges.length} каналов${failures ? ` · ${failures} сбоев` : ''}`;
        if (stale) info.textContent += ` · последний снимок ${stamp(lastObserved)}`;
        else if (!demo) info.textContent += ` · ${stamp(lastObserved)}`;
      } else info.textContent = 'Нет снимка топологии';
      info.title = demo ? 'Все данные и активность этой карты демонстрационные' : statusError || 'Данные из Workbench';
      zoomLabel.textContent = Math.round(camera.zoom * 100) + '%';
      overviewButton.disabled = !graph;
      atlasButton.setAttribute('aria-expanded', String(panelMode === 'atlas'));
      pauseButton.textContent = settings.motion === 'paused' ? '▶' : 'Ⅱ';
      pauseButton.setAttribute('aria-label', settings.motion === 'paused' ? 'Возобновить анимацию' : 'Приостановить анимацию');
      pauseButton.title = pauseButton.getAttribute('aria-label');
      renderCrumbs();
      reconfigureBanner.hidden = !optimization?.shouldOffer || !!preview || panelMode === 'atlas' && atlasTab === 'layout';
      if (!reconfigureBanner.hidden) {
        reconfigureBanner.replaceChildren(element('span', {}, `Q = ${optimization.currentQuality.Q} · D = ${optimization.d}`), button('Реконфигурация', () => openAtlas('layout'), 'orbit-action'));
      }
    }
    function renderCrumbs() {
      crumbs.replaceChildren(button('Hermes', () => focus(null), 'orbit-crumb', {'aria-current':focusId ? null : 'location'}));
      const lineage = [];
      let current = nodeById.get(focusId);
      while (current && !lineage.includes(current.id) && current.id !== rootId()) {
        lineage.unshift(current.id); current = nodeById.get(current.parentId);
      }
      for (const id of lineage) crumbs.append(element('span', {'aria-hidden':'true'}, '/'), button(nodeName(id), () => focus(id), 'orbit-crumb', {'aria-current':id === focusId ? 'location' : null}));
    }

    function persist() {
      if (disposed || !storage) return;
      clearTimeout(saveTimer);
      saveTimer = setTimeout(writeStorage, 180);
    }
    function writeStorage() {
      if (!storage) return;
      try {
        storage.setItem(key, JSON.stringify({settings, camera:{...camera}, focusId, selected, layout, undo, ...(demo && snapshot ? {snapshot} : {})}));
      } catch { /* Storage is optional, including in an embedded preview. */ }
    }
    function validLayout(value) {
      return value?.revision === graph?.revision && value?.positions && graph.nodes.every(node => {
        const p = value.positions[node.id];
        return p && [p.x,p.y,p.r,p.envelope].every(Number.isFinite) && p.r > 0;
      }) && Array.isArray(value.rings) && value.rings.every(r => Number.isFinite(r.radius) && r.radius > 0) && value.bounds &&
        [value.bounds.minX,value.bounds.minY,value.bounds.maxX,value.bounds.maxY].every(Number.isFinite);
    }
    function activitySince(old, next) {
      if (!old || demo) return [];
      const prior = new Map(old.edges.map(edge => [edge.id, edge]));
      const activity = [];
      for (const edge of next.edges) {
        const last = prior.get(edge.id);
        if (!last) continue;
        const changedObservation = edge.lastObservedAt && edge.lastObservedAt !== last.lastObservedAt;
        const counter = edge.metrics?.requests, prev = last.metrics?.requests;
        const delta = edge.metrics?.directionSpecific === true && !edge.metrics?.windowSeconds && Number.isFinite(counter) && Number.isFinite(prev) ? Math.max(0, counter - prev) : 0;
        if ((edge.activity && (!last.activity || changedObservation)) || delta > 0) activity.push({id:edge.id, count:Math.max(1, delta)});
      }
      return activity;
    }
    function confirmedBirths(next) {
      const additions = next.nodes.filter(node => !seenNodes.has(node.id) && !node.terminalFailure && !['failed','fault','error','canceled','cancelled','queued','pending','unavailable'].includes(node.status));
      const addedIds = new Set(additions.map(node => node.id));
      const births = [], claimed = new Set();
      for (const event of next.events || []) {
        if (seenEvents.has(event.id) || event.type !== 'module.created' || event.status !== 'confirmed' || !addedIds.has(event.serviceId)) continue;
        const nodeIds = [...new Set([event.serviceId, ...rows(event.nodeIds)])].filter(id => addedIds.has(id));
        births.push({rootId:event.serviceId, nodeIds});
        for (const id of nodeIds) claimed.add(id);
      }
      // A new canonical, available module in a successful snapshot is itself a
      // confirmation. Unit-roster changes alone are not creation events.
      const children = new Map();
      for (const node of additions) {
        if (!children.has(node.parentId)) children.set(node.parentId, []);
        children.get(node.parentId).push(node.id);
      }
      for (const node of additions) {
        if (claimed.has(node.id) || addedIds.has(node.parentId) || !['agent','service','core'].includes(node.kind)) continue;
        const nodeIds = [], stack = [node.id];
        while (stack.length) {
          const id = stack.pop();
          if (claimed.has(id)) continue;
          claimed.add(id); nodeIds.push(id); stack.push(...(children.get(id) || []));
        }
        births.push({rootId:node.id, nodeIds});
      }
      return births;
    }
    function receive(nextSnapshot) {
      if (disposed) return;
      const next = Orbit.project(nextSnapshot);
      if (next.demo !== demo) throw new Error('Получен снимок другого режима ORBIT.');
      const initial = !graph, geometryChanged = initial || graph.revision !== next.revision;
      const activity = activitySince(graph, next), births = initial ? [] : confirmedBirths(next);
      if (geometryChanged) {
        cancelOptimization(); preview = null; previewing = false; optimization = null;
      }
      graph = next; snapshot = nextSnapshot; lastObserved = graph.observedAt;
      nodeById.clear(); edgeById.clear();
      for (const node of graph.nodes) {nodeById.set(node.id, node); seenNodes.add(node.id);}
      for (const edge of graph.edges) edgeById.set(edge.id, edge);
      for (const event of graph.events || []) if (event.id != null) seenEvents.add(event.id);
      if (initial) {
        layout = validLayout(saved.layout) ? saved.layout : Orbit.layout(graph, settings);
        undo = validLayout(saved.undo?.layout) && saved.undo?.revision === graph.revision ? saved.undo : null;
        if (saved.focusId && nodeById.has(saved.focusId)) focusId = saved.focusId;
        if (saved.selected && (saved.selected.type === 'node' ? nodeById : edgeById).has(saved.selected.id)) selected = saved.selected;
        if (saved.camera && [saved.camera.cx,saved.camera.cy,saved.camera.zoom].every(Number.isFinite)) {
          Object.assign(camera, saved.camera, {zoom:clamp(saved.camera.zoom, settings.minZoom, settings.maxZoom)});
          cameraLoaded = true;
        }
      } else if (geometryChanged) {
        layout = Orbit.layout(graph, settings, layout); undo = null;
      }
      if (focusId && !nodeById.has(focusId)) {focusId = null; camera.cx = 0; camera.cy = 0; fit(false);}
      if (selected && !(selected.type === 'node' ? nodeById : edgeById).has(selected.id)) {
        selected = null;
        if (panelMode === 'inspector') closePanel();
      }
      // Activity/status changes do not recompute the expensive routes. Keep all
      // edge attributes up to date using the same stable edge IDs.
      if (geometryChanged) routes = Orbit.routes(graph, layout);
      else routes = routes.map(route => ({...route, ...edgeById.get(route.id)}));
      reloadScene(births, activity);
      if (initial && !cameraLoaded) fit(false);
      stale = false; statusError = ''; activeStatus = 'Снимок Workbench';
      if (panelMode !== 'atlas' || !['settings','hierarchy'].includes(atlasTab) || geometryChanged) renderPanel();
      updateChrome(); persist();
      if (geometryChanged) scheduleOptimization();
    }
    async function refresh() {
      if (demo || disposed || fetching) return;
      fetching = true;
      pendingRefresh = new AbortController();
      try {
        if (typeof options.readSnapshot !== 'function') throw new Error('Источник топологии Workbench недоступен.');
        const value = await options.readSnapshot({signal:pendingRefresh.signal});
        receive(value);
      } catch (error) {
        if (disposed || error.name === 'AbortError') return;
        stale = true; activeStatus = 'Нет данных'; statusError = String(error.message || 'Не удалось получить снимок Workbench.');
        updateChrome();
        if (graph) feedback.textContent = statusError;
      } finally { fetching = false; pendingRefresh = null; }
    }
    function addModule() {
      if (!demo || !snapshot || disposed) return;
      try { receive(Orbit.addDemoModule(snapshot)); }
      catch (error) { say(String(error.message || 'Не удалось добавить демонстрационный модуль.')); }
    }

    function fit(persistCamera = true) {
      if (!layout) return;
      const rect = canvas.getBoundingClientRect();
      const target = previewing && preview ? preview.layout : layout;
      const p = focusId && target.positions[focusId];
      const extent = p ? {width:p.envelope * 2, height:p.envelope * 2, x:0, y:0} : {
        width:target.bounds.maxX - target.bounds.minX, height:target.bounds.maxY - target.bounds.minY,
        x:(target.bounds.minX + target.bounds.maxX) / 2, y:(target.bounds.minY + target.bounds.maxY) / 2
      };
      camera.cx = extent.x; camera.cy = extent.y;
      camera.zoom = clamp(Math.min((rect.width - 22) / Math.max(20, extent.width), (rect.height - 70) / Math.max(20, extent.height)) * .96, settings.minZoom, settings.maxZoom);
      renderer.invalidate(); updateChrome();
      if (persistCamera) persist();
    }
    function focus(id) {
      if (!graph) return;
      focusId = id && nodeById.has(id) && id !== rootId() ? id : null;
      renderer.setFocus(focusId); fit(true); updateChrome();
    }
    function zoomBy(factor, at = null) {
      const target = clamp(camera.zoom * factor, settings.minZoom, settings.maxZoom);
      if (at) {
        const rect = canvas.getBoundingClientRect();
        camera.cx += (at.x - rect.width / 2) * (1 / camera.zoom - 1 / target);
        camera.cy += (at.y - rect.height / 2) * (1 / camera.zoom - 1 / target);
      }
      camera.zoom = target; zoomLabel.textContent = Math.round(target * 100) + '%';
      renderer.invalidate(); persist();
    }
    function choose(value, open = true) {
      selected = typeof value === 'string' ? {type:'node', id:value} : value;
      renderer.setSelection(selected);
      if (selected && open) panelMode = 'inspector';
      else if (!selected && panelMode === 'inspector') panelMode = null;
      renderPanel(); updateChrome(); persist();
    }
    function openAtlas(tab) {
      if (tab) atlasTab = tab;
      panelMode = panelMode === 'atlas' && !tab ? null : 'atlas';
      renderPanel(); updateChrome();
    }
    function closePanel() { panelMode = null; panel.hidden = true; updateChrome(); }

    function setSettings(patch) {
      const previous = {...settings};
      Object.assign(settings, validateSettings({...settings, ...patch}));
      if (geometryFields.some(key => previous[key] !== settings[key]) && graph) {
        cancelOptimization(); preview = null; previewing = false; optimization = null; undo = null;
        layout = Orbit.layout(graph, settings); routes = Orbit.routes(graph, layout); reloadScene(); fit(false); scheduleOptimization();
      } else if (patch.threshold !== undefined) {
        if (optimization) optimization.shouldOffer = optimization.d > settings.threshold;
      }
      camera.zoom = clamp(camera.zoom, settings.minZoom, settings.maxZoom);
      if (settings.motion !== 'full' || !settings.effects) birthStatus.hidden = true;
      renderer.invalidate(); updateChrome(); persist();
    }

    function cancelOptimization() {
      requestNumber++;
      clearTimeout(optimizeTimer); worker?.terminate(); worker = null; planning = false;
    }
    function scheduleOptimization() {
      clearTimeout(optimizeTimer);
      optimizeTimer = setTimeout(optimize, 400);
    }
    function optimize() {
      if (!graph || !layout || disposed || planning) return;
      const requestId = ++requestNumber, revision = graph.revision, currentLayout = layout;
      const input = {requestId, graph, settings:{...settings}, current:layout};
      planning = true; planningError = '';
      if (panelMode === 'atlas' && atlasTab === 'layout') renderPanel();
      const complete = data => {
        if (disposed || data.requestId !== requestNumber || revision !== graph?.revision || currentLayout !== layout) return;
        worker?.terminate(); worker = null; planning = false;
        if (data.error) planningError = String(data.error);
        else if (data.result?.revision === revision) optimization = data.result;
        if (optimization) optimization.shouldOffer = optimization.d > settings.threshold;
        if (panelMode === 'atlas' && atlasTab === 'layout') renderPanel();
        updateChrome();
      };
      try {
        if (typeof options.createWorker === 'function') {
          worker = options.createWorker();
          worker.onmessage = event => complete(event.data);
          worker.onerror = event => complete({requestId, error:event.message || 'Расчёт недоступен'});
          worker.postMessage(input);
        } else {
          optimizeTimer = setTimeout(() => {
            if (requestId !== requestNumber || disposed) return;
            try { complete({requestId, result:Orbit.optimize(input.graph, input.settings, input.current)}); }
            catch (error) { complete({requestId, error:error.message}); }
          }, 0);
        }
      } catch (error) { complete({requestId, error:error.message}); }
    }
    function startPreview() {
      if (!optimization || optimization.revision !== graph?.revision || !validLayout(optimization.layout)) return;
      preview = {...optimization}; previewing = true; reloadScene(); renderPanel(); updateChrome();
    }
    function showPreview(after) { previewing = after; reloadScene(); renderPanel(); }
    function cancelPreview() { preview = null; previewing = false; reloadScene(); renderPanel(); updateChrome(); }
    function applyPreview() {
      if (!preview || preview.revision !== graph?.revision || !validLayout(preview.layout)) {cancelPreview(); say('Топология изменилась. Выполните расчёт снова.'); return;}
      undo = {revision:graph.revision, layout, strategy:settings.strategy};
      layout = preview.layout;
      settings.strategy = layout.strategy || settings.strategy;
      routes = Orbit.routes(graph, layout);
      preview = null; previewing = false; optimization = null;
      reloadScene(); renderPanel(); updateChrome(); persist(); scheduleOptimization(); say('Раскладка применена.');
    }
    function undoLayout() {
      if (!undo || undo.revision !== graph?.revision || !validLayout(undo.layout)) {say('Откат недоступен для текущей топологии.'); return;}
      cancelOptimization(); preview = null; previewing = false; optimization = null;
      layout = undo.layout; settings.strategy = undo.strategy || settings.strategy; undo = null; routes = Orbit.routes(graph, layout);
      reloadScene(); renderPanel(); updateChrome(); persist(); scheduleOptimization(); say('Предыдущая раскладка восстановлена.');
    }

    function statusText(item) { return item.terminalFailure ? 'Неустранённый сбой' : statuses[item.status] || item.status || 'Нет данных'; }
    function eventList(events) {
      if (!events.length) return element('p', {class:'orbit-note'}, 'Нет доступных записей истории.');
      const list = element('ul', {class:'orbit-event-list'});
      for (const event of events.slice(0, 100)) {
        const row = element('li', {}, element('strong', {}, event.title || event.message || event.type || 'Событие'), element('small', {}, stamp(event.at || event.createdAt || event.date)), event.status ? element('span', {}, statuses[event.status] || event.status) : null);
        list.append(row);
      }
      return list;
    }
    function edgeRow(edge) {
      return button(`${nodeName(edge.from)} → ${nodeName(edge.to)} · ${directions[edge.type] || edge.type || 'Канал'}\n${edge.endpoint || edge.id}`, () => choose({type:'edge', id:edge.id}), 'orbit-list-button');
    }
    function inspector() {
      panelTitle.textContent = 'Инспектор';
      if (!selected) return element('p', {class:'orbit-note'}, 'Выберите узел или канал на карте.');
      const item = selected.type === 'node' ? nodeById.get(selected.id) : edgeById.get(selected.id);
      if (!item) return element('p', {class:'orbit-note'}, 'Объект больше недоступен.');
      const status = element('span', {class:'orbit-status-tag' + (item.terminalFailure ? ' orbit-bad' : '')}, statusText(item));
      if (selected.type === 'edge') {
        return element('div', {class:'orbit-inspector'}, element('p', {class:'orbit-item-type'}, 'Канал'), element('h2', {}, item.endpoint || item.id), status,
          detailList([['ID',item.id],['Источник',nodeName(item.from)],['Получатель',nodeName(item.to)],['Тип',directions[item.type] || item.type],['Вес',item.weight],['Наблюдение',stamp(item.lastObservedAt)],['Источник данных',item.source]]),
          element('div', {class:'orbit-button-row'}, button('Источник', () => choose(item.from), 'orbit-action'), button('Получатель', () => choose(item.to), 'orbit-action')),
          heading('Метрики'), metricList(item.metrics), heading('История'), eventList(rows(item.history)));
      }
      const children = graph.nodes.filter(node => node.parentId === item.id);
      const links = graph.edges.filter(edge => edge.from === item.id || edge.to === item.id);
      const canonicalAction = {archive:['?app=chats','Открыть архив'],models:['?app=settings','Маршруты моделей'],drafts:['?app=devils','Контур разработки'],telegram:['?app=news&tab=collections','Коллекции Telegram'],feed:['?app=news','Открыть ленту']};
      const action = !demo && canonicalAction[item.serviceId];
      const actions = element('div', {class:'orbit-button-row'}, button(children.length ? 'Войти в систему' : 'Приблизить узел', () => {focus(item.id); closePanel();}, 'orbit-primary'),
        item.parentId ? button('Родитель', () => choose(item.parentId), 'orbit-action') : null);
      if (action) actions.append(element('a', {class:'orbit-action', href:action[0]}, action[1]));
      const tasks = rows(item.tasks);
      const taskList = tasks.length ? element('ul', {class:'orbit-event-list'}, tasks.map(task => element('li', {}, task.title || task.name || task.id || asText(task), task.status ? element('small', {}, task.status) : null))) : element('p', {class:'orbit-note'}, item.task ? asText(item.task) : item.tasksAvailable ? 'Нет текущих задач.' : 'Нет данных о задачах.');
      const details = [['ID',item.id], ['Роль',item.role || item.name], ['Тип',types[item.kind] || types.unknown], ['Канонический тип',item.canonicalType], ['Родительская система',nodeName(item.parentId)],['Наблюдение',stamp(item.lastObservedAt)]];
      if (item.rank) details.push(['Ранг LLM',item.rank]);
      if (item.model) details.push(['Модель',item.model]);
      if (rows(item.parentIds).length > 1 || item.canonicalParentId !== item.parentId) details.push(['Канонические родители',rows(item.parentIds).join(', ') || 'Нет'],['Визуальная принадлежность',item.parentId ? nodeName(item.parentId) : 'Ядро']);
      const swatch = element('i', {class:'orbit-dot'}); swatch.style.background = item.color;
      return element('div', {class:'orbit-inspector'}, element('p', {class:'orbit-item-type'}, swatch, types[item.kind] || types.unknown), element('h2', {}, item.label || item.name),
        item.name && item.name !== item.label ? element('p', {class:'orbit-note'}, item.name) : null, status, actions, detailList(details),
        heading('Текущие задачи'), taskList, heading(`Каналы · ${links.length}`), links.length ? element('div', {class:'orbit-stack'}, links.map(edgeRow)) : element('p', {class:'orbit-note'}, 'Нет доступных каналов.'),
        heading('Статистика'), metricList(item.metrics), heading('История'), eventList(rows(item.history)));
    }

    function hierarchy() {
      const content = element('div', {class:'orbit-stack'});
      const search = element('input', {type:'search', placeholder:'Имя, тип или ID узла…', 'aria-label':'Поиск узла'});
      search.value = treeSearch;
      const list = element('div', {class:'orbit-tree'});
      const fill = () => {
        list.replaceChildren();
        const term = treeSearch.toLocaleLowerCase();
        if (!graph) {list.append(element('p', {class:'orbit-note'}, 'Ожидание топологии.')); return;}
        const children = new Map();
        for (const node of graph.nodes) {
          if (!children.has(node.parentId)) children.set(node.parentId, []);
          children.get(node.parentId).push(node);
        }
        const renderNode = (node, depth) => {
          const wrapper = element('div', {class:'orbit-tree-node'});
          const swatch = element('i', {class:'orbit-dot'}); swatch.style.background = node.color;
          const select = button(`${node.label || node.name}${node.rank ? ` · ${node.rank}` : ''}`, () => choose(node.id), 'orbit-tree-name');
          select.prepend(swatch);
          select.title = node.id;
          const sub = children.get(node.id) || [];
          const row = element('div', {class:'orbit-tree-row'}, select, sub.length ? button('↗', () => {focus(node.id); closePanel();}, 'orbit-icon orbit-small', {'aria-label':`Войти в ${node.name}`}) : null);
          if (node.terminalFailure) row.append(element('span', {class:'orbit-error-mark', title:'Неустранённый сбой'}, '●'));
          wrapper.append(row);
          if (!term && sub.length) {
            const section = element('details', {class:'orbit-tree-branch'});
            section.open = depth < 1 || node.id === focusId;
            section.append(element('summary', {}, `${sub.length} дочерних узл.`), ...sub.map(child => renderNode(child, depth + 1)));
            wrapper.append(section);
          }
          return wrapper;
        };
        if (term) {
          const matches = graph.nodes.filter(node => [node.id,node.name,node.label,types[node.kind]].some(value => String(value || '').toLocaleLowerCase().includes(term)));
          list.append(...matches.map(node => renderNode(node, 0)));
          if (!matches.length) list.append(element('p', {class:'orbit-note'}, 'Узлов не найдено.'));
        } else {
          list.append(...(children.get(null) || graph.nodes.filter(node => !node.parentId)).map(node => renderNode(node, 0)));
        }
      };
      search.addEventListener('input', () => {treeSearch = search.value; fill();}); fill();
      content.append(search, list, heading('Обозначения'), detailList([['⬟','Ядро / агентская система'],['●','Спутник LLM'],['■','Модель решений'],['◆','Модуль / инструмент'],['⬢','Неизвестный тип']]));
      return content;
    }
    function statistics() {
      if (!graph) return element('p', {class:'orbit-note'}, 'Ожидание топологии.');
      const kinds = Object.keys(types).map(kind => [types[kind], graph.nodes.filter(node => node.kind === kind).length]);
      return element('div', {class:'orbit-stack'}, heading('Топология'), detailList([['Узлы',graph.nodes.length],['Каналы',graph.edges.length],['Ревизия',graph.revision],['Последний снимок',stamp(graph.observedAt)],...kinds]), heading('Состояние'), detailList([['Неустранённый сбой',graph.nodes.filter(node => node.terminalFailure).length],['Передача подтверждена',graph.edges.filter(edge => edge.activity).length],['Ожидание',graph.nodes.filter(node => ['waiting','queued'].includes(node.status)).length],['Нет данных',graph.nodes.filter(node => node.status === 'unavailable').length]]),
        heading('Геометрия'), optimization ? detailList([['Q',optimization.currentQuality.Q],['Q best',optimization.qBest],['D',optimization.d],...Object.entries(qualityNames).map(([key, label]) => [label,optimization.currentQuality[key]])]) : element('p', {class:'orbit-note'}, planning ? 'Расчёт геометрии…' : 'Геометрическая оценка пока недоступна.'));
    }
    function settingRange(key, label, step, low, high) {
      const [min, max] = ranges[key];
      const output = element('output', {}, settings[key]);
      const input = element('input', {type:'range', min:low ?? min, max:high ?? max, step, 'aria-label':label});
      input.value = settings[key];
      input.addEventListener('input', () => {output.textContent = input.value;});
      input.addEventListener('change', () => setSettings({[key]:Number(input.value)}));
      return element('label', {class:'orbit-setting-range'}, element('span', {}, label, output), input);
    }
    function settingToggle(key, label) {
      const input = element('input', {type:'checkbox'}); input.checked = settings[key];
      input.addEventListener('change', () => setSettings({[key]:input.checked}));
      return element('label', {class:'orbit-setting-toggle'}, input, label);
    }
    function settingSelect(label, choices, value, change) {
      const select = element('select', {'aria-label':label});
      for (const [key, title] of choices) select.append(element('option', {value:key}, title));
      select.value = value; select.addEventListener('change', () => change(select.value));
      return element('label', {class:'orbit-setting-select'}, element('span', {}, label), select);
    }
    function settingsView() {
      const shapeChoices = [['circle','Круг'],['square','Квадрат'],['pentagon','Пятиугольник'],['diamond','Ромб'],['hexagon','Шестиугольник']];
      const colors = [...new Set(graph?.nodes.map(node => node.color) || ['#3F487B','#8877D9','#438C91','#648CD7','#89AA70','#D68181','#B171AC'])];
      const palette = colors.map(color => {
        const input = element('input', {type:'color', 'aria-label':`Цвет группы ${color}`}); input.value = settings.colors[color] || color;
        input.addEventListener('change', () => setSettings({colors:{...settings.colors, [color]:input.value}}));
        const node = graph?.nodes.find(node => node.color === color);
        return element('label', {class:'orbit-setting-select'}, node?.label || color, input);
      });
      const reset = button('Сбросить настройки ORBIT', () => {setSettings(defaultSettings); renderPanel(); say('Настройки ORBIT сброшены.');}, 'orbit-action');
      return element('div', {class:'orbit-settings orbit-stack'},
        heading('Графика и движение'), settingSelect('Анимация', [['full','Полная'],['reduced','Сокращённая'],['paused','Пауза']], settings.motion, value => setSettings({motion:value})),
        settingRange('rotation','Общее вращение',.004), settingRange('localRotation','Локальное вращение',.004), settingRange('glow','Свечение',.05), settingRange('impulses','Импульсы',.05), settingToggle('effects','Эффект сверхновой'),
        heading('Геометрия'), settingRange('nodeScale','Размер фигур',.05), settingRange('orbitScale','Радиусы орбит',.05), settingRange('orbitGap','Зазор между орбитами',1),
        heading('Соединения и подписи'), settingToggle('orbits','Орбитальные кольца'), settingToggle('links','Каналы'), settingToggle('arrows','Стрелки направления'), settingToggle('labels','Названия узлов'), settingSelect('Детализация', [['auto','Автоматически'],['all','Все узлы']], settings.detail, value => setSettings({detail:value})),
        heading('Камера'), settingRange('sensitivity','Чувствительность зума',.1), settingRange('minZoom','Минимальный масштаб',.005), settingRange('maxZoom','Максимальный масштаб',.5),
        heading('Формы типов'), ...Object.entries(types).map(([kind, title]) => settingSelect(title, shapeChoices, settings.shapes[kind], value => setSettings({shapes:{...settings.shapes,[kind]:value}}))),
        heading('Цвета систем'), ...palette, reset);
    }
    function layoutView() {
      const seed = element('input', {type:'text', maxlength:'100', 'aria-label':'Сид раскладки'}); seed.value = settings.seed;
      seed.addEventListener('change', () => setSettings({seed:seed.value}));
      const threshold = element('input', {type:'number', min:'0', max:'1000000', step:'1', 'aria-label':'Порог D'}); threshold.value = settings.threshold;
      threshold.addEventListener('change', () => {setSettings({threshold:Number(threshold.value)}); renderPanel();});
      const content = element('div', {class:'orbit-stack'}, heading('Генерация'),
        settingSelect('Стратегия', [['A','A · Группы по функциям'],['B','B · Компактная'],['C','C · Органический рост']], settings.strategy, value => {setSettings({strategy:value}); renderPanel();}),
        element('label', {class:'orbit-setting-select'}, 'Сид', seed), element('label', {class:'orbit-setting-select'}, 'Порог D', threshold), heading('Реконфигурация'),
        element('p', {class:'orbit-note'}, 'Q = 2 × Nocc + Ncross + Noverlap + Ncrowd + Ndetour + Nspace. D — разница текущей и лучшей найденной оценки. Предложение появляется при D > T.'),
        button(planning ? 'Вычисление…' : 'Оценить раскладку', optimize, 'orbit-primary', {disabled:planning || !graph}));
      if (planningError) content.append(element('p', {class:'orbit-note orbit-bad', role:'status'}, planningError));
      if (optimization) {
        content.append(detailList([['Q сейчас',optimization.currentQuality.Q], [optimization.proven ? 'Q min' : 'Q best',optimization.qBest], ['D',optimization.d],['T',settings.threshold],['Предложение',optimization.shouldOffer ? 'Реконфигурация доступна' : 'Порог не превышен']]));
        if (!preview) content.append(button('Предпросмотр «До / После»', startPreview, 'orbit-action'));
      }
      if (preview) {
        const before = button(`До · Q ${preview.currentQuality.Q}`, () => showPreview(false), 'orbit-action', {'aria-pressed':String(!previewing)});
        const after = button(`После · Q ${preview.quality.Q}`, () => showPreview(true), 'orbit-action', {'aria-pressed':String(previewing)});
        content.append(element('div', {class:'orbit-button-row'}, before, after), element('div', {class:'orbit-button-row'}, button('Применить', applyPreview, 'orbit-primary'), button('Отмена', cancelPreview, 'orbit-action')));
      }
      content.append(button('Откатить последний применённый вариант', undoLayout, 'orbit-action', {disabled:!undo || undo.revision !== graph?.revision}));
      return content;
    }
    function renderPanel() {
      panel.hidden = panelMode == null;
      if (!panelMode) return;
      const scroll = panelBody.scrollTop;
      if (panelMode === 'inspector') panelBody.replaceChildren(inspector());
      else {
        panelTitle.textContent = 'Атлас системы';
        const tabs = [['hierarchy','Иерархия'],['journal','Журнал'],['statistics','Статистика'],['settings','Настройки'],['layout','Орбиты']];
        const tablist = element('nav', {class:'orbit-tabs', 'aria-label':'Разделы Атласа'}, tabs.map(([value, name]) => button(name, () => {atlasTab = value; renderPanel(); updateChrome();}, 'orbit-tab', {'aria-current':value === atlasTab ? 'page' : null})));
        const views = {hierarchy, journal:() => eventList(rows(graph?.history)), statistics, settings:settingsView, layout:layoutView};
        panelBody.replaceChildren(tablist, views[atlasTab]());
      }
      panelBody.scrollTop = scroll;
    }

    const pointers = new Map();
    let drag = null;
    const localPoint = event => {const rect = canvas.getBoundingClientRect(); return {x:event.clientX - rect.left,y:event.clientY - rect.top};};
    const pinchInfo = () => {const [a,b] = [...pointers.values()]; return {x:(a.x+b.x)/2, y:(a.y+b.y)/2, length:Math.hypot(a.x-b.x,a.y-b.y)};};
    listen(canvas, 'pointerdown', event => {
      if (event.button !== 0 && event.pointerType === 'mouse') return;
      const p = localPoint(event); pointers.set(event.pointerId, p); tooltip.hidden = true;
      canvas.setPointerCapture?.(event.pointerId); canvas.focus({preventScroll:true});
      drag = pointers.size >= 2 ? {pinch:pinchInfo(), moved:true} : {origin:p, last:p, moved:false};
      canvas.classList.add('orbit-grabbing');
    });
    listen(canvas, 'pointermove', event => {
      const p = localPoint(event);
      if (pointers.has(event.pointerId)) {
        pointers.set(event.pointerId, p);
        if (pointers.size >= 2) {
          const next = pinchInfo();
          if (drag?.pinch?.length) {
            camera.cx -= (next.x - drag.pinch.x)/camera.zoom;
            camera.cy -= (next.y - drag.pinch.y)/camera.zoom;
            zoomBy(next.length/drag.pinch.length, next);
          }
          drag = {pinch:next,moved:true};
        } else if (drag?.last) {
          if (Math.hypot(p.x-drag.origin.x,p.y-drag.origin.y)>5) drag.moved = true;
          if (drag.moved) {camera.cx -= (p.x-drag.last.x)/camera.zoom; camera.cy -= (p.y-drag.last.y)/camera.zoom; renderer.invalidate(); persist();}
          drag.last = p;
        }
      } else if (event.pointerType === 'mouse') {
        const hit = renderer.hit(p.x,p.y); renderer.setHover(hit);
        tooltip.hidden = !hit;
        if (hit) {
          const item = (hit.type === 'node' ? nodeById : edgeById).get(hit.id);
          tooltip.textContent = item ? `${hit.type === 'node' ? item.label || item.name : item.endpoint || item.id} · ${statusText(item)}` : '';
          tooltip.style.left = `${clamp(p.x+14, 8, Math.max(8, canvas.clientWidth-220))}px`;
          tooltip.style.top = `${clamp(p.y-40, 8, Math.max(8, canvas.clientHeight-46))}px`;
        }
      }
    });
    function endPointer(event) {
      const p = localPoint(event), wasPinch = !!drag?.pinch;
      if (event.type === 'pointerup' && drag && !drag.moved && pointers.size === 1) choose(renderer.hit(p.x,p.y));
      pointers.delete(event.pointerId);
      if (pointers.size === 1 && wasPinch) {const last = [...pointers.values()][0]; drag = {origin:last,last,moved:true};}
      else if (!pointers.size) {drag = null; canvas.classList.remove('orbit-grabbing');}
    }
    listen(canvas, 'pointerup', endPointer); listen(canvas, 'pointercancel', endPointer);
    listen(canvas, 'lostpointercapture', event => {if (pointers.has(event.pointerId)) endPointer(event);});
    listen(canvas, 'pointerleave', () => {tooltip.hidden = true; renderer.setHover(null);});
    listen(canvas, 'dblclick', event => {const p = localPoint(event), hit = renderer.hit(p.x,p.y); if (hit?.type === 'node') {focus(hit.id); closePanel();}});
    listen(canvas, 'wheel', event => {event.preventDefault(); zoomBy(Math.exp(clamp(-event.deltaY,-150,150)*.0025*settings.sensitivity), localPoint(event));}, {passive:false});
    listen(canvas, 'keydown', event => {
      const step = 60/camera.zoom;
      switch (event.key) {
        case 'ArrowLeft': camera.cx -= step; break;
        case 'ArrowRight': camera.cx += step; break;
        case 'ArrowUp': camera.cy -= step; break;
        case 'ArrowDown': camera.cy += step; break;
        case '+': case '=': zoomBy(1.26); break;
        case '-': zoomBy(1/1.26); break;
        case 'Home': case 'h': case 'H': focus(null); break;
        case 'Enter': if (selected) choose(selected); else if (rootId()) choose(rootId()); break;
        case '[': case ']': {
          const nodes = graph?.nodes || []; if (!nodes.length) return;
          const index = nodes.findIndex(node => node.id === selected?.id);
          choose(nodes[(index + (event.key === ']' ? 1 : nodes.length-1)) % nodes.length].id, false); break;
        }
        case 'Escape': if (panelMode) closePanel(); else if (focusId) focus(nodeById.get(focusId)?.parentId); else choose(null); break;
        default: return;
      }
      event.preventDefault(); renderer.invalidate(); persist();
    });
    listen(app, 'keydown', event => {if (event.key === 'Escape' && panelMode) {closePanel(); canvas.focus();}});
    const sizeObserver = new ResizeObserver(() => {if (!cameraLoaded && graph && !drag) fit(false);});
    sizeObserver.observe(stage);
    if (demo) {
      try { receive(saved.snapshot?.demo === true ? saved.snapshot : Orbit.demoSnapshot(79)); }
      catch { saved = {}; receive(Orbit.demoSnapshot(79)); }
    } else { refresh(); poll = setInterval(refresh, 7000); }
    return {
      dispose() {
        if (disposed) return;
        clearTimeout(saveTimer); writeStorage(); disposed = true; clearInterval(poll);
        pendingRefresh?.abort(); cancelOptimization(); listeners.abort(); sizeObserver.disconnect(); renderer.dispose();
      },
      refresh, focus, select:choose, setSettings, optimize,
      getState: () => ({graph, layout, routes, settings:{...settings}, camera:{...camera}, focusId, selected, preview, optimization, undo, stale, noticeText})
    };
  }
  Orbit.mount = mount;
})(globalThis.Orbit ||= {});
