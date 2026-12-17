const views = [
  ['overview', 'Обзор'], ['references', 'Референсы'],
  ['artifacts', 'Артефакты'], ['experiments', 'Эксперименты'],
];
const auxiliaryViews = ['variants', 'compare', 'components', 'decisions'];
const ordering = [
  ['newest','Сначала новые'], ['oldest','Сначала старые'], ['updated','Последнее обновление'],
  ['az','Название А–Я'], ['za','Название Я–А'], ['stage','Порядок этапов'], ['status','Статус'],
  ['type','Тип'], ['actor','Автор'], ['manual','Ручной порядок'],
];

const scores = {
  style: 'Самобытность', retro: 'Атмосфера', readability: 'Читаемость',
  semantics: 'Смысл системы', interaction: 'Управление', mobile: 'На телефоне',
  feasibility: 'Реализуемость', performance: 'Производительность',
};

const labels = {
  draft: 'Черновик', review: 'На ревью', approved: 'Утверждено', rejected: 'Отклонено',
  revision_requested: 'Нужны правки', queued: 'В очереди', running: 'В работе',
  succeeded: 'Выполнено', failed: 'Ошибка', cancelled: 'Отменено', ready: 'Готово',
  not_ready: 'Требует подготовки', staged: 'Пакет подготовлен', promoted: 'Перенесено',
  reverted: 'Откачено', planned: 'Запланирован', active: 'Текущий', completed: 'Завершён',
  pending: 'Ожидает',
  archived: 'В архиве',
};

const formats = {
  preview: 'Прототип', screenshot: 'Скриншот', moodboard: 'Мудборд', docs: 'Документация',
  details: 'Метод и критерии', notes:'Заметки',
  component: 'Компонент', report: 'Отчёт', image: 'Изображение', reference: 'Референс',
};

function node(tag, attrs = {}, ...children) {
  const result = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) {
    if (value !== undefined && value !== null && value !== false) {
      result.setAttribute(name, value === true ? '' : value);
    }
  }
  for (const child of children.flat(Infinity)) {
    if (child !== null && child !== undefined && child !== false) result.append(child);
  }
  return result;
}

function button(text, action, attrs = {}) {
  const control = node('button', {type:'button', ...attrs}, text);
  control.onclick = action;
  return control;
}

function status(value) {
  return value ? node('span', {class:'pg-status', 'data-status':value}, labels[value] || value) : null;
}

function asTime(raw) {
  if (!raw) return '';
  const value = new Date(raw);
  return Number.isNaN(value.getTime()) ? '' : new Intl.DateTimeFormat('ru-RU', {
    day:'numeric', month:'short', hour:'2-digit', minute:'2-digit',
  }).format(value);
}

function queryLink(route) {
  const params = new URLSearchParams({app:'playground'});
  for (const [key, value] of Object.entries(route)) if (value) params.set(key, value);
  return '?' + params.toString();
}

function readRoute() {
  const query = new URLSearchParams(location.search);
  const view = query.get('view');
  const variant = query.get('variant');
  const artifact = query.get('artifact');
  const reference = query.get('reference');
  const stage = query.get('stage');
  const compare = query.get('compare');
  const known = views.some(([key]) => key === view) || auxiliaryViews.includes(view);
  const inferred = compare ? 'compare' : artifact ? 'artifacts' : reference ? 'references' : variant ? 'variants' : null;
  return {project:query.get('project') || ((known || inferred || stage) ? 'infernum' : null),
    view:known ? view : inferred, variant, artifact, reference, stage, compare};
}

function safeURL(value) {
  try {
    const url = new URL(value);
    return ['https:', 'http:'].includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

function artifactURL(item, params = {}) {
  return 'api/playground/artifacts/' + encodeURIComponent(item.id)
    + (Object.keys(params).length ? '?' + new URLSearchParams(params) : '');
}

const adaptivePreference = 'workbench.infernum.adaptive.threshold';
const adaptiveFrames = new WeakMap();
const infernumWorkerProfiles = ['infernum-adaptive', 'infernum-terrain', 'infernum-citadel', 'infernum-operations'];
const infernumProjectionReads = new WeakMap();

window.addEventListener('message', async event => {
  const {type, requestId} = event.data || {};
  if (event.origin !== 'null' || !['infernum.adaptive.preferences', 'infernum.adaptive.layout', 'infernum.projection.read'].includes(type)) return;
  const frames = Array.from(document.querySelectorAll('iframe.pg-iframe')).filter(frame => adaptiveFrames.has(frame));
  const frame = frames.find(candidate => candidate.contentWindow === event.source);
  if (!frame) return;
  const profile = adaptiveFrames.get(frame);
  if (type === 'infernum.projection.read') {
    if (profile !== 'infernum-operations' || typeof requestId !== 'string' || !/^p6-[0-9]{1,14}$/.test(requestId)) return;
    let read = infernumProjectionReads.get(frame);
    if (!read || Date.now() - read.started >= 3000) {
      const request = fetch('api/infernum/projection', {cache:'no-store', signal:AbortSignal.timeout(6000)})
        .then(response => response.ok ? response.json() : null).catch(() => null);
      read = {started:Date.now(), request};
      infernumProjectionReads.set(frame, read);
    }
    const value = await read.request;
    if (frame.isConnected && frame.contentWindow === event.source) {
      frame.contentWindow.postMessage({type:'infernum.projection.result', requestId, value}, '*');
    }
    return;
  }
  if (type === 'infernum.adaptive.layout') {
    const {action, key, value} = event.data;
    const patterns = {
      'infernum-terrain': /^terrain:(?:[ABC]|explore):\d{1,10}$/,
      'infernum-citadel': /^p3:(?:(?:A|frontier|cache|camera):\d{1,10}|preferences)$/,
      'infernum-operations': /^(?:p3:(?:(?:A|frontier|cache|camera):\d{1,10}|preferences)|p5:city:\d{1,10})$/,
      'infernum-adaptive': /^[ABC]:\d{1,10}$/,
    };
    const pattern = patterns[profile];
    if (typeof key !== 'string' || !pattern.test(key)) return;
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
    if (candidate !== frame && adaptiveFrames.get(candidate) === profile) {
      candidate.contentWindow.postMessage({type:'infernum.adaptive.threshold', threshold}, '*');
    }
  }
});

function anchor(text, href, attrs = {}) {
  return href ? node('a', {href, ...attrs}, text) : null;
}

function external(text, href) {
  return anchor(text, safeURL(href), {target:'_blank', rel:'noopener noreferrer'});
}

function field(title, control) {
  control.setAttribute('aria-label', title);
  return node('label', {class:'pg-field'}, node('span', {}, title), control);
}

function input(name, attrs = {}) {
  return node('input', {name, ...attrs});
}

function area(name, value = '', attrs = {}) {
  const control = node('textarea', {name, rows:3, ...attrs});
  control.value = value;
  return control;
}

function select(name, options, value) {
  const control = node('select', {name}, options.map(([key, title]) =>
    node('option', {value:key}, title)));
  if (value !== undefined) control.value = value;
  return control;
}

function paragraph(text) {
  return text ? node('p', {class:'pg-muted pg-wrap'}, text) : null;
}

function textList(values) {
  return Array.isArray(values) && values.length ?
    node('ul', {class:'pg-text-list'}, values.map(value => node('li', {}, value))) : null;
}

function group(title, ...children) {
  return node('section', {class:'pg-group'}, node('h3', {}, title), children);
}

function rows(text) {
  return String(text || '').split('\n').map(line => line.trim()).filter(Boolean);
}

function empty(text) {
  return node('div', {class:'pg-empty'}, paragraph(text));
}

function base64File(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1]);
    reader.onerror = () => reject(new Error('Не удалось прочитать файл.'));
    reader.readAsDataURL(file);
  });
}

function screenshot(item, title, attrs = {}) {
  return node('img', {src:artifactURL(item), alt:title || item.title, loading:'lazy',
    decoding:'async', ...attrs});
}

function imageType(item) {
  return /^image\/(png|jpeg|webp|gif)$/.test(item.mime_type);
}

function scoreTable(values, notes = {}) {
  const entries = Object.entries(values || {}).filter(([key]) => scores[key]);
  return entries.length ? node('dl', {class:'pg-score-table'},
    entries.map(([key, value]) => node('div', {}, node('dt', {}, scores[key]),
      node('dd', {}, typeof value === 'object' && value !== null
        ? String(value.score ?? value.value ?? '—') : String(value)),
      notes[key] || value?.reason ? paragraph(notes[key] || value.reason) : null))) : null;
}

export async function drawPlayground({root, api, notify}) {
  let state;
  let route = readRoute();
  let stageFilter = route.stage;
  let compareMode = 'screenshot';
  let compared = route.compare?.split(',') || [];
  let eventsOpen = false;
  const openedRuns = new Set();
  let pending = 0;
  let poll;
  let loadId = 0;
  const app = node('section', {class:'pg-app', 'aria-label':'Playground'});
  const live = node('p', {class:'pg-live', role:'status', 'aria-live':'polite'});
  const modal = node('dialog', {class:'pg-dialog', 'aria-labelledby':'pg-dialog-title'});
  const stage = () => find('stages', stageFilter || project()?.current_stage_id) || list('stages')[0];
  const project = () => route.project ? state?.project : null;
  const list = key => Array.isArray(state?.[key]) ? state[key] : [];
  const find = (key, id) => id ? list(key).find(item => item.id === id) : undefined;
  const variant = () => find('variants', route.variant);
  const currentView = () => route.view || 'overview';
  const artifactList = id => list('artifacts').filter(item => item.variant_id === id);
  const picture = item => find('artifacts', item.screenshot_id)
    || artifactList(item.id).find(file => file.type === 'screenshot');
  const interactive = item => find('artifacts', item.preview_id)
    || artifactList(item.id).find(file => file.type === 'preview' && file.trusted);
  const routeNow = () => ({project:project()?.id, view:currentView(), stage:stageFilter});
  const preferenceCache = new Map();
  function preferences() {
    const key = 'workbench.playground.board.' + (route.project || 'home');
    if (!preferenceCache.has(key)) {
      let saved;
      try { saved = JSON.parse(localStorage.getItem(key)); } catch {}
      const infernum = route.project === 'infernum';
      preferenceCache.set(key, {search:'', sort:infernum ? 'manual' : 'updated', stages:[], type:'', status:'',
        actor:'', group:infernum ? 'stage' : '', archived:false, ...saved});
    }
    return preferenceCache.get(key);
  }
  function remember(values) {
    const updated = Object.assign(preferences(), values);
    try { localStorage.setItem('workbench.playground.board.' + (route.project || 'home'), JSON.stringify(updated)); } catch {}
  }

  root.classList.add('pg-workspace');
  root.replaceChildren(app, modal, live);
  document.addEventListener('pointerdown', event => {
    const stage = app.querySelector('.pg-stage-control');
    if (stage && !stage.contains(event.target)) stage.dispatchEvent(new Event('pg-close'));
    for (const control of app.querySelectorAll('.pg-more[open], .pg-filter[open]')) {
      if (!control.contains(event.target)) control.open = false;
    }
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') app.querySelector('.pg-stage-control')?.dispatchEvent(new Event('pg-close'));
  });
  app.addEventListener('keydown', event => {
    const control = event.target.closest('.pg-more[open], .pg-filter[open]');
    if (!control || event.key !== 'Escape') return;
    control.open = false;
    control.querySelector('summary').focus();
  });
  window.addEventListener('popstate', () => {
    if (new URLSearchParams(location.search).get('app') !== 'playground') return;
    if (modal.open) modal.close();
    route = readRoute();
    stageFilter = route.stage;
    compared = route.compare?.split(',') || [];
    void load();
  });

  async function load({quiet = false} = {}) {
    const query = route.project ? '?' + new URLSearchParams({project_id:route.project}) : '';
    const id = ++loadId;
    try {
      const received = await api('playground' + query);
      if (id !== loadId) return;
      const changed = !quiet || JSON.stringify(received.runs) !== JSON.stringify(state?.runs)
        || JSON.stringify(received.events) !== JSON.stringify(state?.events)
        || JSON.stringify(received.variants) !== JSON.stringify(state?.variants);
      state = received;
      if (quiet && !changed) return;
      if (quiet && (modal.open || interacting())) {
        app.addEventListener('focusout', refreshAfterFocus, {once:true});
        modal.addEventListener('close', refreshAfterFocus, {once:true});
        return;
      }
      render();
      schedulePoll();
    } catch (error) {
      if (id !== loadId || quiet) return;
      app.replaceChildren(empty(error.message), button('Повторить загрузку', () => load()));
    }
  }

  function interacting() {
    const active = document.activeElement;
    return app.contains(active) && active.matches(':is(a, button, input, select, textarea, summary, iframe)');
  }

  function refreshAfterFocus() {
    setTimeout(() => {
      if (!modal.open && !interacting()) render();
    }, 0);
  }

  function navigate(next, replace = false, focus = false) {
    const crossProject = (next.project || null) !== (route.project || null);
    route = next;
    stageFilter = next.stage || null;
    compared = next.compare?.split(',') || [];
    history[replace ? 'replaceState' : 'pushState'](null, '', queryLink(route));
    if (crossProject) {
      app.replaceChildren(node('p', {class:'pg-muted', role:'status'}, 'Загрузка проекта…'));
      void load();
      return;
    }
    render();
    if (focus) app.querySelector('.pg-content h2')?.focus();
  }

  function routeAnchor(title, next, attrs = {}, before) {
    const link = anchor(title, queryLink(next), attrs);
    link.addEventListener('click', event => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button !== 0) return;
      event.preventDefault();
      before?.();
      navigate(next, false, true);
    });
    return link;
  }

  async function mutate(action, payload, message, done) {
    pending++;
    live.textContent = 'Сохранение…';
    try {
      const result = await api('playground/' + action, 'POST', {
        ...(action === 'project.create' ? {} : {project_id:project().id}),
        request_id:globalThis.crypto?.randomUUID?.() || `ui-${Date.now()}-${Math.random()}`,
        ...payload,
      });
      if (message) notify(message);
      live.textContent = message || 'Сохранено.';
      if (done) await done(result);
      else await load();
      return result;
    } finally {
      pending--;
    }
  }

  async function action(control, work) {
    control.disabled = true;
    live.textContent = 'Выполняется…';
    try {
      await work();
    } catch (error) {
      live.textContent = error.message;
      notify(error.message);
    } finally {
      control.disabled = false;
    }
  }

  function runButton(title, key, payload, message, attrs) {
    return button(title, event => action(event.currentTarget, () => mutate(key, payload, message)), attrs);
  }

  function dialog(title, body, wide = false) {
    if (modal.open) modal.close();
    modal.classList.toggle('pg-dialog-wide', wide);
    const close = button('Закрыть', () => modal.close());
    modal.replaceChildren(node('header', {class:'pg-dialog-head'},
      node('h2', {id:'pg-dialog-title'}, title), close), body);
    modal.showModal();
  }

  function openForm(title, fields, submit, handler) {
    const message = node('p', {class:'pg-error', role:'alert'});
    const save = node('button', {type:'submit', class:'pg-primary'}, submit);
    const form = node('form', {class:'pg-form'}, fields, message, save);
    form.onsubmit = async event => {
      event.preventDefault();
      message.textContent = '';
      save.disabled = true;
      try {
        await handler(new FormData(form));
        if (modal.open) modal.close();
      } catch (error) {
        message.textContent = error.message;
      } finally {
        save.disabled = false;
      }
    };
    dialog(title, form);
  }

  function newProject() {
    openForm('Создать проект', [
      field('Название', input('title', {required:true, maxlength:100})),
      field('Тип проекта', input('type', {placeholder:'Например, анализ данных'})),
      field('Задача', area('description', '', {required:true})),
      field('Цели, по одной на строку', area('goals')),
      field('Ограничения, по одному на строку', area('constraints')),
      field('Критерии приёмки, по одному на строку', area('criteria')),
    ], 'Создать проект', values => mutate('project.create', {
      title:values.get('title'), type:values.get('type') || 'other', description:values.get('description'),
      goals:rows(values.get('goals')), constraints:rows(values.get('constraints')),
      criteria:rows(values.get('criteria')),
    }, 'Проект создан.', async result => {
      route = {project:result.id, view:'overview'};
      stageFilter = null;
      compared = [];
      history.pushState(null, '', queryLink(route));
      await load();
    }));
  }

  function newStage(existing) {
    const candidates = list('stages').filter(item => item.id !== existing?.id);
    openForm(existing ? 'Настроить этап' : 'Добавить этап', [
      field('Название', input('title', {required:true, maxlength:100, value:existing?.title || ''})),
      field('Описание', area('description', existing?.description)),
      candidates.length ? node('fieldset', {}, node('legend', {}, 'Зависимости этапа'),
        node('div', {class:'pg-pick-list'}, candidates.map(item => node('label', {},
          input('depends_on', {type:'checkbox', value:item.id, checked:existing?.depends_on?.includes(item.id)}),
          item.title)))) : null,
    ], existing ? 'Сохранить этап' : 'Добавить этап', values => mutate(existing ? 'stage.update' : 'stage.add', {
      title:values.get('title'), description:values.get('description'), depends_on:values.getAll('depends_on'),
      ...(existing ? {stage_id:existing.id} : {}),
    }, existing ? 'Этап обновлён.' : 'Этап добавлен.'));
  }

  function newRequirement() {
    openForm('Добавить требование', [
      field('Название', input('title', {required:true})), field('Описание', area('description')),
      field('Этап', select('stage_id', [['', 'Весь проект'],
        ...list('stages').map(item => [item.id, item.title])], stageFilter || '')),
    ], 'Добавить требование', values => mutate('requirement.add', {
      title:values.get('title'), description:values.get('description'), stage_id:values.get('stage_id') || null,
    }, 'Требование сохранено.'));
  }

  async function saveFile(file, data = {}, action = 'artifact.upload') {
    if (file.size > 1048576) throw new Error('Допустимый размер файла — до 1 МБ.');
    return mutate(action, {
      filename:file.name, ...(file.type ? {mime_type:file.type} : {}),
      content:await base64File(file), ...data,
    }, null, () => {});
  }

  function newArtifact(selectedVariant, existing, mode = 'upload') {
    const editing = mode === 'update';
    const versioning = mode === 'version';
    const title = editing ? 'Метаданные артефакта' : versioning ? 'Новая версия артефакта' : 'Добавить артефакт';
    function linkOptions(key, placeholder) {
      return [['', placeholder], ...list(key).map(item => [item.id, item.title || item.id])];
    }
    openForm(title, [
      field('Название', input('title', {required:true, value:existing?.title})),
      field('Описание', area('description', existing?.description)),
      !editing ? field('Файл до 1 МБ', input('file', {type:'file', required:true})) : null,
      mode === 'upload' ?
      field('Тип артефакта', select('type', [
        ['attachment', 'Вложение'], ['component', 'Компонент'], ['screenshot', 'Скриншот'],
        ['docs', 'Документация'], ['report', 'Отчёт'], ['image', 'Изображение'],
        ['video', 'Видео'], ['data', 'Данные'], ['code', 'Исходный код'],
      ], 'attachment')) : null,
      !versioning ? field('Лицензия', input('license', {value:existing?.license})) : null,
      !versioning ? field('Теги через запятую', input('tags', {value:Array.isArray(existing?.tags) ? existing.tags.join(', ') : ''})) : null,
      field('Этап', select('stage_id', linkOptions('stages', 'Без этапа'),
        existing?.stage_id || selectedVariant?.stage_id || stageFilter || '')),
      field('Вариант', select('variant_id', linkOptions('variants', 'Без варианта'),
        existing?.variant_id || selectedVariant?.id || '')),
      field('Запуск', select('run_id', linkOptions('runs', 'Без запуска'),
        existing?.run_id || selectedVariant?.run_id || '')),
    ], versioning ? 'Создать версию' : 'Сохранить артефакт', async values => {
      const links = Object.fromEntries(['stage_id','variant_id','run_id'].map(key => [key, values.get(key) || null]));
      const data = {...links, title:values.get('title'), description:values.get('description'),
        ...(existing ? {artifact_id:existing.id} : {}),
        ...(mode === 'upload' ? {type:values.get('type')} : {}),
        ...(!versioning ? {license:values.get('license'), tags:String(values.get('tags') || '')
          .split(',').map(tag => tag.trim()).filter(Boolean)} : {})};
      if (editing) {
        await mutate('artifact.update', data, 'Метаданные сохранены.');
        return;
      }
      const file = values.get('file');
      if (!file?.size) throw new Error('Выберите непустой файл.');
      const result = await saveFile(file, data, versioning ? 'artifact.version' : 'artifact.upload');
      notify(versioning ? 'Версия создана.' : 'Артефакт сохранён.');
      if (!selectedVariant || versioning) {
        route = {...routeNow(), view:'artifacts', artifact:result.id};
        history.pushState(null, '', queryLink(route));
      }
      await load();
    });
  }

  function newReference() {
    openForm('Добавить референс', [
      field('Название', input('title', {required:true})),
      field('Источник', input('url', {type:'url', placeholder:'https://…'})),
      field('Изображение до 1 МБ', input('image', {type:'file', accept:'image/png,image/jpeg,image/webp,image/gif'})),
      field('Визуальные признаки и заметки', area('description')),
      field('Теги через запятую', input('tags')), field('Лицензия', input('license')),
    ], 'Сохранить референс', async values => {
      const file = values.get('image');
      const url = values.get('url');
      if (!file?.size && !safeURL(url)) throw new Error('Добавьте изображение или ссылку на источник.');
      const context = {...(stageFilter ? {stage_id:stageFilter} : {})};
      const item = file?.size ? await saveFile(file, {title:values.get('title'), type:'reference', ...context}) : null;
      await mutate('reference.add', {
        title:values.get('title'), url, description:values.get('description'),
        tags:String(values.get('tags')).split(',').map(tag => tag.trim()).filter(Boolean),
        license:values.get('license'), ...context, ...(item ? {artifact_id:item.id} : {}),
      }, 'Референс сохранён.');
    });
  }

  function comment(context = {}) {
    openForm('Новый комментарий', [field('Комментарий', area('text', '', {required:true}))],
      'Сохранить комментарий', values => mutate('comment.add', {...context, text:values.get('text')},
        'Комментарий сохранён.'));
  }

  function review(item, decision, kind = 'variant') {
    const idField = kind === 'artifact' ? 'artifact_id' : 'variant_id';
    const latest = [...list('reviews')].reverse().find(entry => entry[idField] === item.id);
    const choices = [
      field(decision === 'review' ? 'Комментарий к варианту' : 'Обоснование',
        area('text', '', {required:['rejected', 'revision_requested'].includes(decision)})),
    ];
    if (decision === 'approved' && kind === 'variant') {
      choices.push(field('Область утверждения',
        select('scope', [['direction', 'Художественное направление'], ['component', 'Компонент']])),
      field('Артефакт компонента', select('artifact_id', [['', 'По умолчанию'],
        ...artifactList(item.id).filter(file => ['component', 'preview'].includes(file.type))
          .map(file => [file.id, file.title])])));
    }
    choices.push(node('div', {class:'pg-form-scores'}, Object.entries(scores).map(([key, title]) =>
      field(title, select(key, [['', '—'], ...[1, 2, 3, 4, 5].map(value => [value, value])],
        latest?.scores?.[key] || '')))));
    openForm(`${labels[decision]} · ${item.title}`, choices, 'Сохранить оценку', values => {
      const ratings = Object.fromEntries(Object.keys(scores).filter(key => values.get(key))
        .map(key => [key, Number(values.get(key))]));
      return mutate('review.submit', {
        [idField]:item.id, status:decision, text:values.get('text'), scores:ratings,
        ...(values.get('scope') ? {scope:values.get('scope')} : {}),
        ...(values.get('scope') === 'component' && values.get('artifact_id')
          ? {artifact_id:values.get('artifact_id')} : {}),
      }, 'Оценка сохранена.');
    });
  }

  function orderedSkills(initialIds) {
    const ordered = [...initialIds];
    const items = node('ol', {class:'pg-ordered'});
    const choose = select('skill', [['', 'Выбрать навык…']]);
    choose.setAttribute('aria-label', 'Добавить навык');
    function update() {
      choose.replaceChildren(node('option', {value:''}, 'Выбрать навык…'),
        ...list('skills').filter(item => !ordered.includes(item.id))
          .map(item => node('option', {value:item.id}, item.title)));
      items.replaceChildren(...ordered.map((id, index) => node('li', {},
        node('span', {}, find('skills', id)?.title || id),
        node('span', {class:'pg-row'},
          button('↑', () => {
            [ordered[index - 1], ordered[index]] = [ordered[index], ordered[index - 1]];
            update();
          }, {disabled:index === 0, 'aria-label':'Переместить навык вверх'}),
          button('↓', () => {
            [ordered[index + 1], ordered[index]] = [ordered[index], ordered[index + 1]];
            update();
          }, {disabled:index === ordered.length - 1, 'aria-label':'Переместить навык вниз'}),
          button('×', () => { ordered.splice(index, 1); update(); }, {'aria-label':'Убрать навык'})))));
    }
    choose.onchange = () => {
      if (!choose.value) return;
      ordered.push(choose.value);
      update();
    };
    update();
    return {element:node('fieldset', {}, node('legend', {}, 'Порядок навыков'), items, choose), ordered};
  }

  function newExperiment({base, parent, feedback} = {}) {
    const experiment = base || find('experiments', parent?.experiment_id);
    const selectedSkills = orderedSkills(experiment?.skill_ids || []);
    const inputArtifacts = list('artifacts');
    const preselected = new Set(experiment?.input_ids || []);
    if (parent) for (const item of artifactList(parent.id)) preselected.add(item.id);
    const inputs = node('details', {class:'pg-details'}, node('summary', {}, 'Входные артефакты'),
      inputArtifacts.length
        ? node('div', {class:'pg-pick-list'}, inputArtifacts.map(item =>
          node('label', {}, input('input_ids', {type:'checkbox', value:item.id, checked:preselected.has(item.id)}), item.title)))
        : paragraph('В проекте пока нет артефактов.'));
    openForm(parent ? 'Эксперимент на основе варианта' : 'Новый эксперимент', [
      field('Название', input('title', {required:true, value:experiment ? `${experiment.title} · итерация` : ''})),
      field('Задание кодинговому агенту', area('description', feedback?.text || experiment?.description, {required:true})),
      field('Этап', select('stage_id', [['', 'Без этапа'], ...list('stages').map(item => [item.id, item.title])],
        experiment?.stage_id || stage()?.id || '')),
      field('Seed', input('seed', {type:'number', step:1, value:experiment?.seed ?? ''})),
      selectedSkills.element, inputs,
      field('Параметры, JSON-объект', area('parameters', JSON.stringify(experiment?.parameters || {}, null, 2))),
      node('label', {class:'pg-checkbox'}, input('queue', {type:'checkbox'}), 'Запустить после сохранения'),
    ], 'Сохранить эксперимент', async values => {
      let parameters;
      try {
        parameters = JSON.parse(String(values.get('parameters') || '{}'));
        if (!parameters || typeof parameters !== 'object' || Array.isArray(parameters)) throw new Error();
      } catch {
        throw new Error('Параметры должны быть JSON-объектом.');
      }
      const item = await mutate('experiment.create', {
        title:values.get('title'), description:values.get('description'), stage_id:values.get('stage_id') || null,
        skill_ids:selectedSkills.ordered, input_ids:values.getAll('input_ids'),
        ...(values.get('seed') ? {seed:Number(values.get('seed'))} : {}),
        ...(parent ? {parent_variant_id:parent.id} : {}),
        ...(feedback?.id ? {review_id:feedback.id} : {}), parameters,
      }, 'Эксперимент сохранён.', () => {});
      if (values.has('queue')) {
        await mutate('run.queue', {experiment_id:item.id}, 'Запуск поставлен в очередь.', () => {});
      }
      navigate({project:project().id, view:'experiments'});
      await load();
    });
  }

  function showImage(item, selectedVariant) {
    let scale = 1;
    let x = 0;
    let y = 0;
    let pointer;
    let moved;
    const image = screenshot(item, item.title, {draggable:'false'});
    const frame = node('div', {class:'pg-image-stage', tabindex:0, 'aria-label':'Просмотр изображения'}, image);
    const zoomLabel = node('output', {'aria-live':'polite'}, '100%');
    let annotate = false;
    const regionButton = button('Отметить область', () => {
      annotate = !annotate;
      regionButton.setAttribute('aria-pressed', String(annotate));
      frame.classList.toggle('pg-annotating', annotate);
    }, {'aria-pressed':'false'});
    function move() {
      image.style.transform = `translate(${x}px, ${y}px) scale(${scale})`;
      zoomLabel.textContent = Math.round(scale * 100) + '%';
    }
    function zoom(factor) {
      scale = Math.max(0.5, Math.min(6, scale * factor));
      if (scale === 1) x = y = 0;
      move();
    }
    frame.addEventListener('pointerdown', event => {
      if (event.button !== 0 || !event.isPrimary) return;
      pointer = {id:event.pointerId, x:event.clientX - x, y:event.clientY - y};
      moved = false;
      frame.setPointerCapture(event.pointerId);
    });
    frame.addEventListener('pointermove', event => {
      if (pointer?.id !== event.pointerId || annotate) return;
      const nextX = event.clientX - pointer.x;
      const nextY = event.clientY - pointer.y;
      if (!moved && Math.abs(nextX - x) + Math.abs(nextY - y) < 3) return;
      moved = true;
      x = nextX;
      y = nextY;
      move();
    });
    frame.addEventListener('pointerup', event => {
      if (pointer?.id !== event.pointerId) return;
      pointer = null;
      if (!annotate || !selectedVariant) return;
      const bounds = image.getBoundingClientRect();
      const rx = (event.clientX - bounds.left) / bounds.width;
      const ry = (event.clientY - bounds.top) / bounds.height;
      if (rx < 0 || rx > 1 || ry < 0 || ry > 1) return;
      comment({variant_id:selectedVariant.id, artifact_id:item.id,
        region:{x:Number(rx.toFixed(3)), y:Number(ry.toFixed(3))}});
    });
    frame.addEventListener('pointercancel', () => { pointer = null; });
    frame.addEventListener('wheel', event => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      zoom(event.deltaY < 0 ? 1.15 : 1 / 1.15);
    }, {passive:false});
    frame.onkeydown = event => {
      const offsets = {ArrowLeft:[-28, 0], ArrowRight:[28, 0], ArrowUp:[0, -28], ArrowDown:[0, 28]};
      if (event.key === '+' || event.key === '=') zoom(1.25);
      else if (event.key === '-') zoom(0.8);
      else if (offsets[event.key]) {
        const [dx, dy] = offsets[event.key];
        x += dx;
        y += dy;
        move();
      } else return;
      event.preventDefault();
    };
    const toolbar = node('div', {class:'pg-row pg-view-tools'},
      button('−', () => zoom(0.8), {'aria-label':'Уменьшить'}),
      zoomLabel, button('+', () => zoom(1.25), {'aria-label':'Увеличить'}),
      button('Сбросить', () => { scale = 1; x = y = 0; move(); }),
      selectedVariant ? regionButton : null,
      anchor('Скачать', artifactURL(item, {download:1}), {class:'pg-link'}));
    dialog(item.title, node('div', {class:'pg-media-body'}, toolbar, frame), true);
  }

  function previewFrame(item, options = {}) {
    const frame = node('iframe', {
      class:'pg-iframe', title:item.title, sandbox:'allow-scripts', referrerpolicy:'no-referrer',
      src:artifactURL(item, options),
    });
    if (item.trusted && infernumWorkerProfiles.includes(item.preview_profile)) {
      adaptiveFrames.set(frame,item.preview_profile);
    }
    return frame;
  }

  function openPreview(item, selectedVariant) {
    if (!item.trusted) return;
    const run = find('runs', selectedVariant?.run_id);
    const seed = input('seed', {type:'number', step:1, value:run?.seed ?? '', 'aria-label':'Seed'});
    const viewport = select('viewport', [['desktop', 'Компьютер'], ['mobile', 'Телефон']]);
    viewport.setAttribute('aria-label', 'Размер экрана прототипа');
    let frame;
    let capturePending = null;
    let captureTimeout;
    const panel = node('div', {class:'pg-preview-stage'});
    const isInfernum = selectedVariant && project().id === 'infernum';
    const adaptive = infernumWorkerProfiles.includes(item.preview_profile);
    const scenario = select('scenario', [
      ['hermes', 'Hermes'], ['telegram', 'Сбор Telegram'], ['archive', 'Архив'],
      ['models', 'Маршруты моделей'], ['drafts', 'Черновики Codex'],
    ]);
    scenario.setAttribute('aria-label', 'Узел демо-сценария');
    function mount() {
      capturePending = null;
      clearTimeout(captureTimeout);
      capture.disabled = false;
      const options = {viewport:viewport.value};
      if (seed.value !== '') options.seed = seed.value;
      if (item.preview_profile === 'infernum-operations') {
        const chapters = {p4:'hierarchy', p5:'construction', p6:'systemJournal'};
        if (chapters[item.stage_id]) options.chapter = chapters[item.stage_id];
      }
      panel.classList.toggle('pg-preview-mobile', viewport.value === 'mobile');
      frame = previewFrame(item, options);
      panel.replaceChildren(frame);
    }
    viewport.onchange = mount;
    const capture = button('Сохранить кадр', () => {
      capturePending = `capture-${Date.now()}-${Math.random()}`;
      capture.disabled = true;
      frame.contentWindow.postMessage({type:'playground.capture', requestId:capturePending}, '*');
      captureTimeout = setTimeout(() => {
        capturePending = null;
        capture.disabled = false;
        notify('Прототип не вернул кадр.');
      }, 5000);
    });
    async function receive(event) {
      if (!capturePending || event.source !== frame?.contentWindow ||
          event.data?.type !== 'playground.capture.result' || event.data.requestId !== capturePending) return;
      capturePending = null;
      clearTimeout(captureTimeout);
      try {
        const value = typeof event.data.dataURL === 'string' ? event.data.dataURL : '';
        const content = value.match(/^data:image\/png;base64,([A-Za-z0-9+/=]+)$/)?.[1];
        if (!content || content.length > 1398104) throw new Error('Кадр отсутствует или превышает 1 МБ.');
        await mutate('artifact.upload', {
          filename:'preview.png', mime_type:'image/png', content, title:`Кадр · ${item.title}`,
          ...(selectedVariant ? {variant_id:selectedVariant.id} : {}), type:'screenshot',
        }, 'Кадр сохранён.');
      } catch (error) {
        notify(error.message);
      } finally {
        capture.disabled = false;
      }
    }
    const notes = isInfernum ? button('Записать результат проверки', () => {
      const parts = [viewport.value === 'mobile' ? 'Телефон' : 'Компьютер'];
      if (seed.value) parts.push(`seed ${seed.value}`);
      openForm('Результат проверки', [field('Наблюдения', area('text', '', {required:true}))],
        'Сохранить', values => mutate('comment.add', {
          variant_id:selectedVariant.id, artifact_id:item.id,
          text:parts.join(' · ') + '\n' + values.get('text'),
        }, 'Результат проверки сохранён.'));
    }) : null;
    const toolbar = node('div', {class:'pg-row pg-view-tools'}, viewport,
      isInfernum ? field('Seed', seed) : null, button('Перезапустить', mount),
      isInfernum && !adaptive ? [scenario, button('Показать узел', () => {
        frame.contentWindow.postMessage({type:'playground.select', value:scenario.value}, '*');
      })] : null, isInfernum ? [capture, notes] : null);
    const wide = matchMedia('(min-width: 760px)');
    const setup = node('details', {
      class:'pg-preview-options', open:wide.matches,
    }, node('summary', {}, 'Настройки и проверка'), toolbar);
    dialog(item.title, node('div', {class:'pg-media-body'}, setup, panel), true);
    mount();
    const onResize = event => { setup.open = event.matches; };
    wide.addEventListener('change', onResize);
    window.addEventListener('message', receive);
    modal.addEventListener('close', () => {
      clearTimeout(captureTimeout);
      window.removeEventListener('message', receive);
      wide.removeEventListener('change', onResize);
      frame.remove();
    }, {once:true});
  }

  function artifactCard(item, selectedVariant) {
    const image = imageType(item);
    const show = item.trusted && item.mime_type === 'text/html';
    const text = !show && item.size <= 1048576
      && /^(text\/(plain|markdown|html|css|javascript)|application\/json)$/.test(item.mime_type);
    const format = formats[item.type] || item.type;
    const open = image ? () => showImage(item, selectedVariant) : () => openPreview(item, selectedVariant);
    return node('article', {class:'pg-file'}, image
      ? button([screenshot(item, item.title)], open, {class:'pg-file-image', 'aria-label':`Открыть ${item.title}`})
      : null, node('div', {class:'pg-file-info'},
        node('h3', {}, item.title), node('span', {class:'pg-muted'}, format),
        item.license ? paragraph(item.license) : null,
        node('div', {class:'pg-row'}, show ? button('Открыть прототип', open) : null,
          text ? button('Просмотреть текст', async () => {
            const body = node('pre', {class:'pg-data pg-artifact-text', role:'status'}, 'Загрузка…');
            dialog(item.title, body, true);
            try {
              const response = await fetch(artifactURL(item), {credentials:'same-origin'});
              if (!response.ok) throw new Error();
              body.textContent = await response.text();
              body.removeAttribute('role');
            } catch {
              body.textContent = 'Не удалось прочитать артефакт.';
            }
          }) : null,
          anchor('Скачать', artifactURL(item, {download:1}), {class:'pg-link'}),
          button('Комментарий', () => comment({artifact_id:item.id,
            ...(selectedVariant ? {variant_id:selectedVariant.id} : {})})))),
      node('details', {class:'pg-details pg-file-details'}, node('summary', {}, 'Происхождение'),
        paragraph(typeof item.provenance === 'string' ? item.provenance
          : item.provenance ? JSON.stringify(item.provenance) : ''),
        item.checksum ? node('code', {class:'pg-wrap'}, item.checksum) : null));
  }

  function reviewActions(item, kind = 'variant') {
    return node('div', {class:'pg-row pg-review-actions'},
      button('Утвердить', () => review(item, 'approved', kind), {class:'pg-primary'}),
      button('Запросить правки', () => review(item, 'revision_requested', kind)),
      button('Отклонить', () => review(item, 'rejected', kind)),
      button('На ревью', () => review(item, 'review', kind)));
  }

  function metadata(item) {
    return node('div', {class:'pg-meta'},
      node('span', {}, find('stages', item.stage_id)?.title || 'Без этапа'),
      status(item.archived_at ? 'archived' : item.review_status),
      item.actor ? node('span', {}, authorName(item.actor)) : null,
      item.version ? node('span', {}, `Версия ${item.version}`) : null,
      node('span', {}, asTime(item.created_at)));
  }

  function reviewHistory(entries) {
    return entries.length ? group('История ревью', entries.slice().reverse().map(entry =>
      node('article', {class:'pg-log'}, status(entry.status), paragraph(entry.text),
        scoreTable(entry.scores), node('time', {}, asTime(entry.created_at))))) : null;
  }

  function variantDetails(item) {
    const photo = picture(item);
    const demo = interactive(item);
    const entries = list('reviews').filter(value => value.variant_id === item.id);
    const parent = find('variants', item.parent_variant_id);
    const later = list('variants').filter(value => value.parent_variant_id === item.id);
    const latest = entries.at(-1);
    const run = find('runs', item.run_id);
    const experiment = find('experiments', item.experiment_id);
    const feedback = find('reviews', experiment?.review_id);
    const skills = (run?.skill_ids || experiment?.skill_ids || []).map(id => find('skills', id)?.title || id);
    const artifacts = artifactList(item.id);
    return node('div', {class:'pg-stack'},
      routeAnchor('← Референсы', {project:project().id, view:'references'}, {class:'pg-return'}),
      node('header', {class:'pg-section-head'}, node('h2', {tabindex:-1}, item.title),
        node('div', {class:'pg-row'}, photo ? button('На весь экран', () => showImage(photo, item)) : null,
          demo?.trusted ? button('Открыть прототип', () => openPreview(demo, item), {class:'pg-primary'}) : null,
          menu('Действия с вариантом', button('Новая ветка', () => newExperiment({parent:item})),
            latest?.text ? button('Задание из отзыва', () => newExperiment({parent:item, feedback:latest})) : null,
            button('Добавить артефакт', () => newArtifact(item))))),
      metadata(item),
      photo ? button(screenshot(photo, `Концепт ${item.title}`), () => showImage(photo, item),
        {class:'pg-hero-image', 'aria-label':'Рассмотреть изображение'}) : null,
      paragraph(item.description), reviewActions(item),
      node('div', {class:'pg-row'},
        parent ? button('Сравнить с исходным', () => {
          navigate({project:project().id, view:'compare', compare:[parent.id, item.id].join(',')}, false, true);
        }) : null,
        later.length ? button('Сравнить с новой версией', () => {
          navigate({project:project().id, view:'compare', compare:[item.id, later.at(-1).id].join(',')}, false, true);
        }) : null),
      node('details', {class:'pg-disclosure'}, node('summary', {}, 'Инспектор'),
        node('div', {class:'pg-stack'},
          (parent || later.length) ? group('Версии', [parent, ...later].filter(Boolean).map(version =>
            routeAnchor(`${version.title} · v${version.version || 1}`,
              {project:project().id, view:'variants', variant:version.id}))) : null,
          feedback?.text ? group('Ревью предыдущей версии', paragraph(feedback.text)) : null,
          skills.length ? group('Навыки', textList(skills)) : null,
          run ? group('Данные запуска', runLog(run)) : null,
          item.scores ? group('Оценка эксперимента', scoreTable(item.scores, item.score_notes)) : null,
          reviewHistory(entries), commentsFor({variant_id:item.id}))),
      artifacts.length ? node('details', {class:'pg-disclosure'}, node('summary', {}, 'Артефакты'),
        node('div', {class:'pg-board-grid'}, artifacts.map(file => {
          const to = {project:project().id, view:'artifacts', artifact:file.id};
          return node('article', {class:'pg-board-item'},
            routeAnchor(imageType(file) ? screenshot(file, '', {alt:''}) :
              node('span', {class:'pg-document-cover'}, file.filename), to,
            {class:'pg-board-cover', 'aria-label':file.title}),
            node('h3', {}, routeAnchor(file.title, to)));
        }))) : null);
  }

  function variantsView() {
    const item = variant();
    if (item) return variantDetails(item);
    return board('variants');
  }

  function compareView() {
    const all = list('variants');
    if (!compared.length && variant()?.parent_variant_id) {
      compared = [variant().parent_variant_id, variant().id];
    }
    compared = compared.filter(id => all.some(item => item.id === id));
    const shown = (compared.length ? compared.map(id => find('variants', id)) : all.slice(0, 4));
    const display = [['screenshot', 'Скриншоты'], ['preview', 'Прототипы'], ['details', 'Детали']];
    const makeMode = () => {
      const mode = select('compare-mode', display, compareMode);
      mode.setAttribute('aria-label', 'Режим сравнения');
      return mode;
    };
    const mode = makeMode();
    mode.onchange = () => {
      compareMode = mode.value;
      render();
      app.querySelector('[name="compare-mode"]')?.focus();
    };
    function grid() {
      if (!shown.length) return empty('Для сравнения нужны сохранённые результаты.');
      return node('div', {class:'pg-compare'}, shown.map(item => {
        const photo = picture(item);
        const demo = interactive(item);
        const target = {project:project().id, view:'variants', variant:item.id};
        const body = compareMode === 'details' ? node('div', {class:'pg-card-copy'},
          paragraph(item.description), scoreTable(item.scores, item.score_notes), textList(item.principles))
          : compareMode === 'preview' ? (demo?.trusted ? previewFrame(demo) : empty('Прототип недоступен.'))
          : photo ? button(screenshot(photo, item.title), () => showImage(photo, item), {class:'pg-card-image'})
          : empty('Скриншот отсутствует.');
        return node('article', {class:'pg-card'}, body, node('header', {class:'pg-card-copy pg-row'},
          node('h3', {}, routeAnchor(item.title, target, {}, () => { if (modal.open) modal.close(); })),
          status(item.review_status)));
      }));
    }
    const inline = node('div', {}, grid());
    function fullComparison() {
      const control = makeMode();
      const results = node('div', {});
      let comparison = inline.firstElementChild;
      function moveTo(target) {
        // Moving the live grid preserves the iframe sessions where the browser supports it.
        if (target.moveBefore && comparison.isConnected) target.moveBefore(comparison, null);
        else target.append(comparison);
      }
      control.onchange = () => {
        compareMode = control.value;
        comparison = grid();
        results.replaceChildren(comparison);
      };
      dialog('Сравнение вариантов', node('div', {class:'pg-media-body pg-compare-full'},
        node('div', {class:'pg-row'}, control), results), true);
      moveTo(results);
      modal.addEventListener('close', () => {
        if (inline.isConnected) moveTo(inline);
        else comparison.remove();
        mode.value = compareMode;
      }, {once:true});
    }
    const pane = node('div', {class:'pg-stack'},
      node('div', {class:'pg-section-head'}, node('h2', {tabindex:-1}, 'Сравнение'),
        node('div', {class:'pg-row'}, mode, shown.length > 1
          ? button('На весь экран', fullComparison) : null)),
      all.length ? node('div', {class:'pg-row pg-compare-picker', role:'group', 'aria-label':'Варианты для сравнения'},
        all.map(item => node('label', {class:'pg-checkbox'}, input('variants', {
          type:'checkbox', value:item.id, checked:shown.includes(item), disabled:shown.length >= 4 && !shown.includes(item),
        }), item.title))) : null,
      inline);
    pane.querySelector('.pg-compare-picker')?.addEventListener('change', event => {
      const selected = [...pane.querySelectorAll('input[name="variants"]:checked')].map(control => control.value);
      if (selected.length < Math.min(2, all.length)) {
        event.target.checked = true;
        return;
      }
      compared = selected;
      route.compare = compared.join(',');
      history.replaceState(null, '', queryLink(route));
      render();
      [...app.querySelectorAll('input[name="variants"]')]
        .find(control => control.value === event.target.value)?.focus();
    });
    return pane;
  }

  function commentsFor(context) {
    const comments = list('comments').filter(item => context.variant_id
      ? item.variant_id === context.variant_id
      : context.artifact_id ? item.artifact_id === context.artifact_id
      : !item.variant_id && !item.artifact_id && (item.stage_id || null) === (context.stage_id || null));
    return group('Комментарии', comments.length ? comments.slice().reverse().map(item =>
      node('article', {class:'pg-log'}, paragraph(item.text),
        node('small', {class:'pg-muted'}, [item.actor, asTime(item.created_at)].filter(Boolean).join(' · ')),
        item.region && typeof item.region.x === 'number' && typeof item.region.y === 'number'
          ? node('small', {class:'pg-muted'}, `Область кадра ${Math.round(item.region.x * 100)}%, ${Math.round(item.region.y * 100)}%`)
          : null)) : paragraph('Комментариев пока нет.'),
    button('Добавить комментарий', () => comment(context)));
  }

  function projectInfo() {
    const item = project();
    const selectedStage = stageFilter ? stage() : null;
    const relevant = list('requirements').filter(requirement => !selectedStage || requirement.stage_id === selectedStage.id);
    const decisions = list('decisions').slice().reverse().filter(decision =>
      !selectedStage || !decision.stage_id || decision.stage_id === selectedStage.id);
    return node('div', {class:'pg-stack'},
      node('h2', {tabindex:-1}, selectedStage?.title || 'Обзор проекта'),
      paragraph(selectedStage?.description || item.description),
      selectedStage?.status === 'planned' &&
          (selectedStage.depends_on || []).every(id => find('stages', id)?.status === 'approved')
        ? runButton('Начать этап', 'stage.activate', {stage_id:selectedStage.id}, 'Этап начат.') : null,
      selectedStage?.depends_on?.length ? group('Зависимости',
        textList(selectedStage.depends_on.map(id => find('stages', id)?.title || id))) : null,
      selectedStage?.criteria?.length ? group('Критерии этапа', textList(selectedStage.criteria)) : null,
      node('div', {class:'pg-overview-grid'},
        item.goals?.length ? group('Цели', textList(item.goals)) : null,
        item.constraints?.length ? group('Ограничения', textList(item.constraints)) : null,
        item.criteria?.length ? group('Критерии приёмки', textList(item.criteria)) : null,
        item.open_questions?.length ? group('Открытые вопросы', textList(item.open_questions)) : null,
      ),
      group('Требования', relevant.length ? relevant.map(requirement =>
        node('article', {class:'pg-log'}, node('strong', {}, requirement.title),
          paragraph(requirement.description))) : paragraph('Требований пока нет.'),
      button('Добавить требование', newRequirement)),
      group('Последние решения', decisions.length ? decisions.slice(0, 3).map(decision =>
        node('article', {class:'pg-log'}, node('strong', {},
          decision.title || find('variants', decision.variant_id)?.title || labels[decision.status]),
        paragraph(decision.text), node('time', {}, asTime(decision.created_at)))) :
        paragraph('Решений пока нет.')),
      list('proposals').length ? group('Предложения Hermes', list('proposals').map(proposal =>
        node('article', {class:'pg-log'}, node('strong', {}, proposal.title),
          paragraph(proposal.description), status(proposal.status),
          !proposal.status || proposal.status === 'pending' || proposal.status === 'open'
            ? node('div', {class:'pg-row'}, runButton('Принять предложение', 'proposal.resolve',
              {proposal_id:proposal.id, status:'accepted'}, 'Предложение принято.'),
            runButton('Отклонить предложение', 'proposal.resolve',
              {proposal_id:proposal.id, status:'declined'}, 'Предложение отклонено.')) : null))) : null,
      commentsFor(selectedStage ? {stage_id:selectedStage.id} : {}));
  }

  function authorName(actor) {
    return ({owner:'Вы', hermes:'Hermes', codex:'Codex', system:'Система', runtime:'Исполнитель'})[actor] || actor || '';
  }

  function home() {
    const prefs = preferences();
    const search = input('project-search', {type:'search', value:prefs.search, 'aria-label':'Поиск проектов',
      placeholder:'Поиск проектов'});
    const choices = ordering.filter(([key]) => ['updated','newest','oldest','az','za','status'].includes(key));
    const sort = select('sort-projects', choices, prefs.sort);
    sort.setAttribute('aria-label', 'Сортировка проектов');
    const results = node('div', {});
    function update() {
      remember({search:search.value, sort:sort.value});
      const term = search.value.toLocaleLowerCase().trim();
      const items = list('projects').filter(item =>
        [item.title,item.description,item.type].filter(Boolean).join(' ').toLocaleLowerCase().includes(term));
      results.replaceChildren(items.length ? node('div', {class:'pg-board-grid'}, sortRows(items, sort.value)
        .map(item => {
          const target = {project:item.id};
          const image = item.screenshot_id ? screenshot({id:item.screenshot_id}, '', {alt:''}) : null;
          return node('article', {class:'pg-board-item'},
            node('h2', {}, routeAnchor(item.title, target)),
            node('div', {class:'pg-meta'}, status(item.current_stage_status || item.status),
              node('span', {}, item.current_stage_title || 'Без этапа'),
              node('span', {}, asTime(item.last_activity_at || item.updated_at))),
            paragraph(item.description),
            image ? routeAnchor(image, target, {class:'pg-board-cover', 'aria-label':`Открыть ${item.title}`}) : null);
        })) : empty(term ? 'Проекты не найдены.' : 'Создайте первый проект.'));
    }
    search.oninput = update;
    sort.onchange = update;
    update();
    return node('section', {class:'pg-home'}, node('header', {class:'pg-section-head'},
      node('h1', {}, 'Playground'), button('＋ Новый проект', newProject, {class:'pg-primary'})),
    node('div', {class:'pg-row'}, search, sort), results);
  }

  function sortRows(rows, sort) {
    const collator = new Intl.Collator('ru', {numeric:true, sensitivity:'base'});
    const text = (a, b) => collator.compare(a || '', b || '');
    const stageOrder = list('stage_order');
    const ranks = new Map(list('board_order').map((key, index) => [key, index]));
    const rank = (map, key) => map.get(key) ?? Infinity;
    const stageRank = new Map(stageOrder.map((id, index) => [id, index]));
    const created = (a, b) => text(a.created_at, b.created_at);
    const updated = (a, b) => text(a.last_activity_at || a.updated_at, b.last_activity_at || b.updated_at);
    const reviewStatus = item => labels[item.review_status || item.current_stage_status || item.status]
      || item.review_status || item.status;
    const rules = {
      newest:(a,b) => -created(a,b), oldest:created, updated:(a,b) => -updated(a,b),
      az:(a,b) => text(a.title,b.title), za:(a,b) => text(b.title,a.title),
      stage:(a,b) => rank(stageRank, a.stage_id) - rank(stageRank, b.stage_id),
      status:(a,b) => text(reviewStatus(a), reviewStatus(b)),
      type:(a,b) => text(a.kindLabel,b.kindLabel), actor:(a,b) => text(authorName(a.actor), authorName(b.actor)),
      manual:(a,b) => rank(ranks, a.key) - rank(ranks, b.key),
    };
    const compare = rules[sort] || rules.updated;
    return [...rows].sort((a,b) => compare(a,b) || text(a.title,b.title) || text(a.key || a.id,b.key || b.id));
  }

  function boardRows(view) {
    const collections = [
      ['variant', list('variants'), 'Вариант'],
      ['reference', list('references'), 'Референс'],
      ['artifact', list('artifacts'), 'Артефакт'],
    ];
    return collections.flatMap(([kind, records, kindLabel]) =>
      records.filter(item => {
        if (view === 'references') return kind !== 'artifact';
        if (view === 'artifacts') return kind === 'artifact';
        if (view === 'variants') return kind === 'variant';
        return true;
      }).map(item => {
        const type = kind === 'artifact' && ['preview','component','screenshot','docs','report','image','video','data','code']
          .includes(item.type) ? item.type : kind;
        const preview = kind === 'variant' ? picture(item) : kind === 'reference' ? find('artifacts', item.artifact_id)
          : imageType(item) ? item : item.type === 'preview' && item.variant_id ? picture(find('variants', item.variant_id) || {}) : null;
        const details = kind === 'variant' ? {view:'variants', variant:item.id}
          : kind === 'reference' ? {view:'references', reference:item.id} : {view:'artifacts', artifact:item.id};
        return {...item, key:`${kind}:${item.id}`, kind, type, preview, kindLabel:formats[type] || kindLabel,
          details:{project:project().id, ...details}};
      }));
  }

  function menu(label, ...actions) {
    return node('details', {class:'pg-more'},
      node('summary', {'aria-label':label, title:label}, '⋯'), node('div', {class:'pg-menu'}, actions));
  }

  function itemTile(item, shown, index, prefs) {
    const details = item.details;
    const demo = item.kind === 'variant' ? interactive(item) : item.type === 'preview' && item.trusted ? item : null;
    const cover = item.preview && imageType(item.preview)
      ? screenshot(item.preview, '', {alt:''})
      : node('span', {class:'pg-document-cover'}, node('span', {class:'pg-tag'}, item.kindLabel),
        node('strong', {}, item.filename || item.title),
        item.description ? node('span', {class:'pg-muted'}, item.description) : null);
    const archive = item.archived_at ? 'restore' : 'archive';
    const reviewStatus = item.archived_at ? 'archived' : item.review_status;
    const stageName = find('stages', item.stage_id)?.title || 'Без этапа';
    function move(offset, control) {
      const order = shown.map(row => row.key);
      [order[index], order[index + offset]] = [order[index + offset], order[index]];
      return action(control, async () => {
        await mutate('board.reorder', {order}, 'Порядок сохранён.');
        const tile = [...app.querySelectorAll('[data-board-key]')].find(row => row.dataset.boardKey === item.key);
        const buttons = tile?.querySelectorAll('.pg-manual-actions button');
        const next = buttons?.[offset < 0 ? 0 : 1];
        (next && !next.disabled ? next : tile?.querySelector('.pg-manual-actions button:not(:disabled)'))?.focus();
      });
    }
    return node('article', {class:'pg-board-item', 'data-board-key':item.key},
      routeAnchor(cover, details, {class:'pg-board-cover', 'aria-label':`Открыть ${item.title}`}),
      node('div', {class:'pg-board-caption'},
        node('h3', {}, routeAnchor(item.title, details)),
        menu(`Действия · ${item.title}`, routeAnchor('Открыть', details),
          demo?.trusted ? button('Открыть прототип', () => openPreview(demo, item.kind === 'variant'
            ? item : find('variants', item.variant_id))) : null,
          item.kind === 'artifact' ? anchor('Скачать', artifactURL(item, {download:1})) : null,
          runButton(item.archived_at ? 'Восстановить' : 'Архивировать', `${item.kind}.${archive}`,
            {[`${item.kind}_id`]:item.id}, item.archived_at ? 'Элемент восстановлен.' : 'Элемент в архиве.'))),
      node('div', {class:'pg-meta'}, node('span', {}, stageName), status(reviewStatus),
        item.actor ? node('span', {}, authorName(item.actor)) : null,
        item.version ? node('span', {}, `Версия ${item.version}`) : asTime(item.created_at)),
      prefs.sort === 'manual' ? node('div', {class:'pg-row pg-manual-actions'},
        button('← Раньше', event => move(-1, event.currentTarget), {disabled:index === 0,
          'aria-label':`Переместить раньше · ${item.title}`}),
        button('Позже →', event => move(1, event.currentTarget), {disabled:index === shown.length - 1,
          'aria-label':`Переместить позже · ${item.title}`})) : null);
  }

  function board(view) {
    const prefs = preferences();
    const items = boardRows(view);
    const titles = Object.fromEntries(views);
    const homeTitle = titles[view] || 'Варианты';
    const heading = node('h2', {tabindex:-1}, homeTitle);
    const search = input('board-search', {type:'search', value:prefs.search, placeholder:'Поиск по наработкам',
      'aria-label':'Поиск по наработкам'});
    const sort = select('board-sort', ordering, prefs.sort);
    sort.setAttribute('aria-label', 'Сортировка наработок');
    const result = node('div', {class:'pg-board-results'});
    const stageOptions = [['none','Без этапа'], ...list('stages').map(item => [item.id,item.title])];
    function options(key, title, values) {
      const entries = [...new Map(values)].sort((a,b) => a[1].localeCompare(b[1], 'ru'));
      if (prefs[key] && !entries.some(([value]) => value === prefs[key])) entries.push([prefs[key], prefs[key]]);
      const control = select(key, [['', 'Все'], ...entries], prefs[key]);
      control.onchange = () => { remember({[key]:control.value}); paint(); };
      return field(title, control);
    }
    const filters = node('details', {class:'pg-filter'},
      node('summary', {}, 'Фильтры'), node('div', {class:'pg-filter-panel'},
        node('fieldset', {}, node('legend', {}, 'Этапы'),
          node('div', {class:'pg-pick-list'}, stageOptions.map(([id,title]) => {
            const checkbox = input('board-stage', {type:'checkbox', value:id, checked:prefs.stages.includes(id)});
            checkbox.onchange = () => {
              const next = new Set(prefs.stages);
              if (checkbox.checked) next.add(id); else next.delete(id);
              remember({stages:[...next]}); paint();
            };
            return node('label', {}, checkbox, title);
          }))),
        options('type', 'Тип', [...items.map(item => [item.type,item.kindLabel]),
          ...(items.some(item => item.kind === 'artifact') ? [['artifact','Все артефакты']] : [])]),
        options('status', 'Состояние', items.filter(item => item.review_status)
          .map(item => [item.review_status,labels[item.review_status] || item.review_status])),
        options('actor', 'Автор', items.filter(item => item.actor).map(item => [item.actor,authorName(item.actor)])),
        options('group','Группировка',[['stage','По этапу'],['status','По состоянию']]),
        node('label', {class:'pg-checkbox'}, input('archived', {type:'checkbox', checked:prefs.archived}), 'Показать архив'),
        button('Сбросить фильтры', () => {
          remember({search:'', stages:[], type:'', status:'', actor:'', group:'', archived:false});
          if (stageFilter) navigate({...route, stage:null});
          else render();
        })));
    filters.querySelector('input[name="archived"]').onchange = event => {
      remember({archived:event.target.checked}); paint();
    };
    const count = node('span', {class:'pg-muted', role:'status'});
    function paint() {
      const query = prefs.search.toLocaleLowerCase().trim().split(/\s+/).filter(Boolean);
      const selected = items.filter(item => {
        if (view === 'overview' && item.kind === 'artifact' && item.variant_id
            && !query.length && !prefs.type && !prefs.status && !prefs.actor && !prefs.archived) return false;
        if ((!prefs.archived && item.archived_at) || (stageFilter && item.stage_id !== stageFilter)) return false;
        if (prefs.stages.length && !prefs.stages.includes(item.stage_id || 'none')) return false;
        if ((prefs.type && prefs.type !== item.type && prefs.type !== item.kind)
            || (prefs.status && prefs.status !== item.review_status)
            || (prefs.actor && prefs.actor !== item.actor)) return false;
        const content = [item.title,item.description,item.filename,item.license,item.kindLabel, authorName(item.actor),
          find('stages', item.stage_id)?.title, ...(item.tags || []), labels[item.review_status]]
          .filter(Boolean).join(' ').toLocaleLowerCase();
        return query.every(word => content.includes(word));
      });
      const sorted = sortRows(selected, prefs.sort);
      count.textContent = String(sorted.length);
      if (!sorted.length) {
        result.replaceChildren(empty(items.length ? 'По заданным фильтрам ничего не найдено.' : 'В этом разделе пока пусто.'));
        return;
      }
      const tiles = groupItems => node('div', {class:'pg-board-grid'},
        groupItems.map((item, index) => itemTile(item, groupItems, index, prefs)));
      if (!prefs.group) {
        result.replaceChildren(tiles(sorted));
        return;
      }
      const grouped = Map.groupBy ? Map.groupBy(sorted, keyFor) : sorted.reduce((map,item) =>
        map.set(keyFor(item), [...(map.get(keyFor(item)) || []), item]), new Map());
      function keyFor(item) {
        return (prefs.group === 'stage' ? item.stage_id : item.review_status) || '';
      }
      const buckets = [...grouped.entries()];
      if (prefs.group === 'stage') {
        const order = new Map(list('stage_order').map((key,index) => [key,index]));
        buckets.sort(([a],[b]) => ((order.get(a) ?? Infinity) - (order.get(b) ?? Infinity)));
      }
      result.replaceChildren(paragraph('Сортировка применяется внутри каждой группы.'),
        ...buckets.map(([key, groupItems]) => node('section', {class:'pg-board-group'},
          node('h3', {}, prefs.group === 'stage' ? find('stages', key)?.title || 'Без этапа'
            : labels[key] || 'Без статуса'), tiles(groupItems))));
    }
    search.oninput = () => { remember({search:search.value}); paint(); };
    sort.onchange = () => { remember({sort:sort.value}); paint(); };
    paint();
    return node('div', {class:'pg-stack pg-board'}, node('div', {class:'pg-section-head'},
      node('div', {class:'pg-row'}, heading, count),
      node('div', {class:'pg-row pg-board-tools'}, search, sort, filters)),
    stageFilter ? node('div', {class:'pg-row'}, node('span', {class:'pg-tag'}, find('stages', stageFilter)?.title),
      routeAnchor('Все этапы', {...route, stage:null}, {class:'pg-link'})) : null,
    result);
  }

  function referencesView() {
    const item = find('references', route.reference);
    if (!item) return board('references');
    const image = find('artifacts', item.artifact_id);
    return node('div', {class:'pg-stack'},
      routeAnchor('← Референсы', {project:project().id, view:'references'}, {class:'pg-return'}),
      node('h2', {tabindex:-1}, item.title), metadata(item), paragraph(item.description),
      image && imageType(image) ? button(screenshot(image, item.title), () => showImage(image),
        {class:'pg-hero-image', 'aria-label':'Рассмотреть изображение'}) : null,
      node('div', {class:'pg-row'}, external('Первоисточник ↗', item.url),
        image ? routeAnchor('Открыть артефакт', {project:project().id, view:'artifacts', artifact:image.id}) : null),
      paragraph(item.license), textList(item.tags));
  }

  function artifactDetail(item) {
    const selected = find('variants', item.variant_id);
    const parent = find('artifacts', item.parent_artifact_id);
    const descendants = list('artifacts').filter(file => file.parent_artifact_id === item.id);
    const isPreview = item.trusted && /^(text\/html)(?:$|;)/.test(item.mime_type);
    const isText = !isPreview && item.size <= 1048576 && /^(text\/|application\/json$)/.test(item.mime_type);
    function textPreview() {
      const body = node('pre', {class:'pg-data pg-artifact-text', role:'status'}, 'Загрузка…');
      fetch(artifactURL(item), {credentials:'same-origin'}).then(response => {
        if (!response.ok) throw new Error();
        return response.text();
      }).then(content => {
        body.textContent = content;
        body.removeAttribute('role');
      }).catch(() => { body.textContent = 'Не удалось прочитать артефакт.'; });
      return body;
    }
    const media = isPreview ? node('div', {class:'pg-embedded-preview'}, previewFrame(item))
      : imageType(item) ? button(screenshot(item, item.title), () => showImage(item, selected),
        {class:'pg-hero-image', 'aria-label':'Рассмотреть изображение'})
      : /^video\/(mp4|webm)$/.test(item.mime_type)
        ? node('video', {class:'pg-embedded-preview', controls:true, preload:'metadata', src:artifactURL(item)})
      : isText ? textPreview() : paragraph(item.filename);
    return node('div', {class:'pg-stack'},
      routeAnchor('← Артефакты', {project:project().id, view:'artifacts'}, {class:'pg-return'}),
      node('div', {class:'pg-section-head'}, node('h2', {tabindex:-1}, item.title),
        node('div', {class:'pg-row'},
          isPreview ? button('Открыть прототип', () => openPreview(item, selected), {class:'pg-primary'}) : null,
          imageType(item) ? button('На весь экран', () => showImage(item, selected)) : null,
          anchor('Скачать', artifactURL(item, {download:1}), {class:'pg-link'}),
          menu('Действия с артефактом',
            button('Изменить метаданные', () => newArtifact(selected, item, 'update')),
            button('Создать версию', () => newArtifact(selected, item, 'version')),
            runButton(item.archived_at ? 'Восстановить' : 'Архивировать',
              item.archived_at ? 'artifact.restore' : 'artifact.archive', {artifact_id:item.id},
              item.archived_at ? 'Артефакт восстановлен.' : 'Артефакт в архиве.')))),
      metadata(item), paragraph(item.description), media,
      !item.archived_at ? reviewActions(item, 'artifact') : null,
      node('details', {class:'pg-disclosure'}, node('summary', {}, 'Инспектор'),
        node('div', {class:'pg-stack'}, paragraph(item.license), paragraph(item.provenance),
          item.checksum ? node('code', {class:'pg-wrap'}, item.checksum) : null,
          selected ? routeAnchor(`Вариант · ${selected.title}`,
            {project:project().id, view:'variants', variant:selected.id}) : null,
          parent || descendants.length ? group('Версии', [parent, ...descendants].filter(Boolean).map(file =>
            routeAnchor(`${file.title} · v${file.version || 1}`,
              {project:project().id, view:'artifacts', artifact:file.id}))) : null,
          reviewHistory(list('reviews').filter(entry => entry.artifact_id === item.id)),
          commentsFor({artifact_id:item.id}))));
  }

  function artifactsView() {
    const item = find('artifacts', route.artifact);
    return item ? artifactDetail(item) : board('artifacts');
  }

  function runLog(item) {
    const artifactIds = item.result_ids || item.artifact_ids || [];
    const output = artifactIds.map(id => find('artifacts', id)).filter(Boolean);
    const base = find('experiments', item.experiment_id);
    const active = ['queued', 'running'].includes(item.status);
    const duration = Number.isFinite(item.duration_ms)
      ? new Intl.NumberFormat('ru-RU', {maximumFractionDigits:2}).format(item.duration_ms / 1000) + ' с' : '';
    const started = asTime(item.started_at || item.created_at);
    const finished = asTime(item.finished_at);
    const details = node('details', {class:'pg-details pg-run', open:openedRuns.has(item.id)},
      node('summary', {}, node('span', {}, item.title || base?.title || item.id), status(item.status)),
      node('div', {class:'pg-run-detail'}, node('p', {class:'pg-muted'},
        [started ? `Начало ${started}` : '', finished ? `Завершение ${finished}` : '',
          duration, item.seed !== null && item.seed !== undefined ? `seed ${item.seed}` : ''].filter(Boolean).join(' · ')),
      item.cost !== undefined && item.cost !== null ? paragraph(`Затраты ${typeof item.cost === 'object'
        ? JSON.stringify(item.cost) : item.cost}`) : null,
      item.error ? node('p', {class:'pg-error'}, item.error) : null,
      item.parameters && Object.keys(item.parameters).length ?
        node('pre', {class:'pg-data'}, JSON.stringify(item.parameters, null, 2)) : null,
      item.logs?.length ? node('ol', {class:'pg-timeline'}, item.logs.map(log =>
        node('li', {}, node('time', {}, asTime(log.at)), node('span', {}, log.message || log.text || log.step)))) : null,
      item.steps?.length ? node('details', {class:'pg-details'}, node('summary', {}, 'Шаги и результаты'),
        node('ol', {class:'pg-text-list'}, item.steps.map(step => node('li', {},
          step.title || find('skills', step.skill_id)?.title || step.id,
          step.result_ids?.length ? node('div', {class:'pg-row'}, step.result_ids.map(id => find('artifacts', id))
            .filter(Boolean).map(file => anchor(file.title, artifactURL(file, {download:1}), {class:'pg-link'}))) : null)))) : null,
      output.length ? node('div', {class:'pg-row'}, output.map(file =>
        anchor(file.title, artifactURL(file, {download:1}), {class:'pg-link'}))) : null,
      anchor('Скачать задание для внешнего агента', 'api/playground/runs/' + encodeURIComponent(item.id)
        + '/handoff?' + new URLSearchParams({project_id:project().id}), {class:'pg-link'}),
      node('div', {class:'pg-row'}, active
        ? runButton('Отменить запуск', 'run.cancel', {run_id:item.id}, 'Запуск отменён.')
        : runButton('Повторить запуск', 'run.retry', {run_id:item.id}, 'Повтор поставлен в очередь.'),
      base ? button('Повторить с изменениями', () => newExperiment({base:{...base, seed:item.seed,
        parameters:item.parameters || base.parameters, skill_ids:item.skill_ids || base.skill_ids}})) : null)));
    details.ontoggle = () => {
      if (details.open) openedRuns.add(item.id);
      else openedRuns.delete(item.id);
    };
    return details;
  }

  function skillSet(item) {
    const skillIds = item.skill_ids || item.skills || [];
    return node('article', {class:'pg-log'}, node('strong', {}, item.title), paragraph(item.description),
      node('ol', {class:'pg-text-list'}, skillIds.map(id =>
        node('li', {}, typeof id === 'string' ? find('skills', id)?.title || id : id.title || id.id))),
      skillIds.length ? button('Использовать набор', () =>
        newExperiment({base:{title:item.title, description:item.description, skill_ids:skillIds.map(id => id.id || id)}})) : null);
  }

  function newSkillSet() {
    const selection = orderedSkills([]);
    openForm('Собрать набор навыков', [field('Название', input('title', {required:true})),
      field('Назначение', area('description')), selection.element], 'Сохранить набор', values => {
      if (!selection.ordered.length) throw new Error('Добавьте навыки в набор.');
      return mutate('skill_set.add', {
        title:values.get('title'), description:values.get('description'), skill_ids:selection.ordered,
      }, 'Набор навыков сохранён.');
    });
  }

  function experimentsView() {
    const experiments = list('experiments').filter(item => !stageFilter || item.stage_id === stageFilter);
    const runs = list('runs').filter(item => !stageFilter || item.stage_id === stageFilter);
    const runtime = state.runtime;
    return node('div', {class:'pg-stack'}, node('div', {class:'pg-section-head'},
      node('h2', {tabindex:-1}, 'Эксперименты'), button('Новый эксперимент', () => newExperiment(),
        {class:'pg-primary'})),
    paragraph(typeof runtime === 'string' ? runtime : runtime?.description || runtime?.label),
    group('Задания', experiments.length ? experiments.map(item => node('article', {class:'pg-log'},
      node('div', {class:'pg-section-head'}, node('strong', {}, item.title),
        runButton('Запустить', 'run.queue', {experiment_id:item.id}, 'Запуск поставлен в очередь.')),
      paragraph(item.description),
      item.skill_ids?.length ? node('ol', {class:'pg-text-list'}, item.skill_ids.map(id =>
        node('li', {}, find('skills', id)?.title || id))) : null)) : paragraph('Заданий пока нет.')),
    group('История запусков', runs.length ? runs.slice().reverse().map(runLog) : paragraph('Запусков пока нет.')),
    list('skills').length ? group('Наборы навыков', list('skill_sets').map(skillSet),
      button('Собрать набор', newSkillSet)) : null,
    list('skills').length ? group('Библиотека навыков', list('skills').map(item =>
      node('details', {class:'pg-details'}, node('summary', {}, item.title),
        node('div', {class:'pg-stack pg-skill-details'}, paragraph(item.description || item.purpose),
          textList([item.version, item.license, item.install, item.dependencies, item.limitations,
            item.risk || item.risks, item.keys].filter(Boolean).map(value =>
            Array.isArray(value) ? value.join(', ') : value)),
          external('Источник ↗', item.url))))) : null);
  }

  function componentsView() {
    const library = list('promotions').filter(item => ['promoted', 'staged'].includes(item.status));
    const files = list('artifacts').filter(item => ['component', 'preview'].includes(item.type)
      && (!stageFilter || !item.stage_id || item.stage_id === stageFilter));
    return node('div', {class:'pg-stack'},
      node('div', {class:'pg-section-head'}, node('h2', {tabindex:-1}, 'Компоненты'),
        button('Добавить артефакт', () => newArtifact())),
      files.length ? node('div', {class:'pg-files'}, files.map(item =>
        artifactCard(item, find('variants', item.variant_id)))) : empty('Компоненты появятся после первых экспериментов.'),
      library.length ? group('Пакеты библиотеки', library.map(promotionCard)) : null);
  }

  function requestPromotion(item, preferred) {
    const targets = list('integration_targets');
    openForm('Подготовить перенос', [
      field('Целевое приложение или библиотека',
        select('target_id', targets.map(target => [target.id, target.title]), preferred)),
    ], 'Запросить пакет', values => mutate('promotion.request', {
      approved_version_id:item.id, target_id:values.get('target_id'),
    }, 'Запрос на пакет сохранён.'));
  }

  function promotionCard(item) {
    const version = find('approved_versions', item.approved_version_id);
    const target = find('integration_targets', item.target_id);
    const name = version?.title || find('variants', version?.variant_id)?.title || item.title || item.id;
    const operation = {promotion_id:item.id};
    const next = {
      ready:['Подготовить пакет', 'promotion.stage', 'Пакет подготовлен.'],
      staged:['Подтвердить перенос', 'promotion.promote', 'Версия перенесена.'],
      promoted:['Откатить перенос', 'promotion.revert', 'Перенос откачен.'],
    }[item.status];
    const diff = item.diff || item.plan || item.manifest;
    const pkg = find('artifacts', item.package_id || item.artifact_id);
    return node('article', {class:'pg-log'}, node('div', {class:'pg-section-head'},
      node('strong', {}, name), status(item.status)),
      paragraph(target?.title || item.target_id), paragraph(item.error || item.description),
      diff ? node('details', {class:'pg-details'}, node('summary', {}, 'План и изменения'),
        node('pre', {class:'pg-data'}, typeof diff === 'string' ? diff : JSON.stringify(diff, null, 2))) : null,
      item.changes?.length ? node('details', {class:'pg-details'}, node('summary', {}, 'Изменения файлов'),
        node('ul', {class:'pg-text-list'}, item.changes.map(change =>
          node('li', {class:'pg-wrap'}, `${change.filename} · ${({added:'добавлен', updated:'обновлён',
            unchanged:'без изменений', removed:'удалён'})[change.status] || change.status}`,
            change.before || change.after ? node('pre', {class:'pg-data'},
              [change.before, change.after].filter(Boolean).join('\n')) : null)))) : null,
      item.checks?.length ? node('ul', {class:'pg-text-list'}, item.checks.map(check =>
        node('li', {}, check.name, check.ok ? ' · пройдено' : ' · ошибка', paragraph(check.detail)))) : null,
      pkg ? anchor('Скачать пакет', artifactURL(pkg, {download:1}), {class:'pg-link'}) : null,
      next ? runButton(next[0], next[1], operation, next[2]) : null);
  }

  function decisionsView() {
    const versions = list('approved_versions');
    const targets = list('integration_targets');
    return node('div', {class:'pg-stack'}, node('h2', {tabindex:-1}, 'Решения и интеграция'),
      group('Утверждённые версии', versions.length ? versions.map(item => {
        const selected = find('variants', item.variant_id);
        const approvedArtifact = find('artifacts', item.artifact_id);
        const title = item.title || selected?.title || item.id;
        return node('article', {class:'pg-log'}, node('strong', {}, selected ? routeAnchor(title, {
          project:project().id, view:'variants', variant:selected.id,
        }) : approvedArtifact ? routeAnchor(title, {project:project().id, view:'artifacts', artifact:approvedArtifact.id}) : title),
        paragraph(({component:'Компонент', artifact:'Артефакт'})[item.scope] || 'Художественное направление'),
        paragraph(item.text), ['component','artifact'].includes(item.scope) && targets.length
          ? node('div', {class:'pg-row'},
            button('Передать в приложение', () => requestPromotion(item, 'workbench-staging')),
            targets.some(target => target.id === 'component-library')
              ? button('Добавить в библиотеку компонентов', () => requestPromotion(item, 'component-library')) : null) : null);
      }) : paragraph('Утверждённых версий пока нет.')),
      group('Журнал решений', list('decisions').length ? list('decisions').slice().reverse().map(item =>
        node('article', {class:'pg-log'}, node('strong', {},
          item.title || find('variants', item.variant_id)?.title || labels[item.status] || item.id),
        status(item.status), paragraph(item.text), node('time', {}, asTime(item.created_at)))) :
        paragraph('Журнал пока пуст.')),
      group('Перенос и откат', list('promotions').length ? list('promotions').slice().reverse().map(promotionCard) :
        paragraph('Пакетов переноса пока нет.')));
  }

  function stageMenu(item) {
    const records = list('stages');
    const ordered = list('stage_order').map(id => find('stages', id)).filter(Boolean);
    const levels = new Map();
    for (const entry of (ordered.length ? ordered : records)) {
      levels.set(entry.id, Math.max(-1, ...(entry.depends_on || []).map(id => levels.get(id) ?? -1)) + 1);
    }
    const columns = [];
    for (const entry of (ordered.length ? ordered : records)) {
      const level = levels.get(entry.id);
      (columns[level] ||= []).push(entry);
    }
    const menuId = 'pg-stage-menu';
    const trigger = button([item.title, node('span', {'aria-hidden':'true'}, '▾')], () => {
      if (opened && !hoverOnly) toggle(false);
      else toggle(true);
    }, {'aria-controls':menuId, 'aria-expanded':'false', class:'pg-project-trigger'});
    const chosen = stageFilter || item.current_stage_id;
    const columnView = entries => node('div', {class:'pg-stage-column'}, entries.map(entry => {
      const target = {project:item.id, view:'overview', stage:entry.id};
      return node('div', {class:'pg-stage-entry'},
      routeAnchor([entry.code ? node('span', {class:'pg-stage-code'}, entry.code) : null, entry.title],
        target, {class:'pg-stage-name','aria-current':chosen === entry.id ? 'step' : null}),
      status(entry.status), button('✎', () => {
        toggle(false); newStage(entry);
      }, {class:'pg-stage-edit', 'aria-label':`Изменить этап · ${entry.title}`}));
    }));
    const panel = node('div', {id:menuId, class:'pg-stage-menu', hidden:true},
      node('div', {class:'pg-section-head'}, node('strong', {}, 'Этапы проекта'),
        button('＋ Добавить этап', () => { toggle(false); newStage(); })),
      columns.length ? node('div', {class:'pg-stage-dag', 'aria-label':'Схема зависимостей этапов'}, columns.map(columnView))
        : paragraph('У проекта пока нет этапов.'),
      stageFilter ? routeAnchor('Все этапы', {project:item.id, view:currentView()}) : null);
    const wrapper = node('div', {class:'pg-stage-control'}, trigger, panel);
    let opened = false;
    let hoverOnly = false;
    let hideTimer;
    function toggle(open, byHover = false) {
      clearTimeout(hideTimer);
      opened = open;
      hoverOnly = open && byHover;
      panel.hidden = !open;
      trigger.setAttribute('aria-expanded', String(open));
    }
    wrapper.onpointerenter = event => {
      clearTimeout(hideTimer);
      if (event.pointerType === 'mouse' && !opened) toggle(true, true);
    };
    wrapper.onpointerleave = () => {
      if (hoverOnly) hideTimer = setTimeout(() => {
        if (!wrapper.contains(document.activeElement)) toggle(false);
      }, 110);
    };
    wrapper.onkeydown = event => {
      if (event.key === 'Escape' && opened) {
        event.preventDefault();
        toggle(false);
        trigger.focus();
      } else if (event.key === 'ArrowDown' && event.target === trigger) {
        event.preventDefault();
        toggle(true);
        panel.querySelector('button').focus();
      }
    };
    wrapper.addEventListener('pg-close', () => toggle(false));
    return wrapper;
  }

  function eventsPane() {
    const events = list('events');
    const eventNames = {
      'project.created':'Проект создан', 'experiment.requested':'Запрошен эксперимент',
      'run.started':'Запуск начат', 'run.completed':'Запуск завершён', 'run.failed':'Ошибка запуска',
      'review.submitted':'Оценка сохранена', 'artifact.approved':'Версия утверждена',
      'promotion.requested':'Запрошен пакет переноса', 'promotion.completed':'Версия перенесена',
    };
    const pane = node('details', {class:'pg-events', open:eventsOpen},
      node('summary', {}, 'События и журнал'),
      events.length ? node('ol', {class:'pg-timeline'}, events.map(event =>
        node('li', {}, node('time', {}, asTime(event.at || event.created_at)),
          node('details', {}, node('summary', {}, eventNames[event.type] || event.type || event.title),
            paragraph([event.actor, event.correlation_id].filter(Boolean).join(' · ')),
            event.data && Object.keys(event.data).length ? node('pre', {class:'pg-data'},
              JSON.stringify(event.data, null, 2)) : null)))) : paragraph('Событий пока нет.'));
    pane.ontoggle = () => { eventsOpen = pane.open; };
    return pane;
  }

  function render() {
    const item = project();
    if (!item) {
      app.replaceChildren(home());
      return;
    }
    const current = currentView();
    const routeTo = view => ({...routeNow(), view});
    const currentTab = current === 'variants' || current === 'compare' ? 'references'
      : current === 'components' ? 'artifacts' : current === 'decisions' ? 'overview' : current;
    const tabs = node('nav', {class:'pg-tabs', 'aria-label':'Разделы проекта'},
      views.map(([view, title]) => routeAnchor(title, routeTo(view),
        {'aria-current':view === currentTab ? 'page' : null})));
    const actions = node('div', {class:'pg-row pg-head-actions'},
      current === 'references' ? button('＋ Референс', newReference, {class:'pg-primary'}) : null,
      ['artifacts','overview'].includes(current) ? button('＋ Артефакт', () => newArtifact(), {class:'pg-primary'}) : null,
      current === 'experiments' ? button('＋ Эксперимент', () => newExperiment(), {class:'pg-primary'}) : null,
      menu('Другие разделы',
        list('variants').length > 1 ? routeAnchor('Сравнить варианты', routeTo('compare')) : null,
        routeAnchor('Решения и интеграция', routeTo('decisions')),
        routeAnchor('Библиотека компонентов', routeTo('components'))));
    const header = node('header', {class:'pg-project-bar'},
      node('div', {class:'pg-project-navigation'}, routeAnchor('← Playground', {}, {class:'pg-return'}), stageMenu(item)),
      tabs, actions);
    const viewElement = {
      overview:() => node('div', {class:'pg-stack'}, board('overview'),
        node('details', {class:'pg-disclosure'}, node('summary', {}, 'О проекте'), projectInfo())),
      variants:variantsView, compare:compareView, references:referencesView, artifacts:artifactsView,
      experiments:experimentsView, components:componentsView, decisions:decisionsView,
    }[current]();
    app.replaceChildren(header, node('section', {class:'pg-content', 'aria-label':'Рабочая область проекта'},
      viewElement), eventsPane());
  }

  function schedulePoll() {
    clearTimeout(poll);
    const running = list('runs').some(item => ['queued', 'running'].includes(item.status));
    poll = setTimeout(async () => {
      if (!root.isConnected) return;
      if (!pending && document.visibilityState === 'visible') await load({quiet:true});
      schedulePoll();
    }, running ? 1000 : 8000);
  }

  await load();
  schedulePoll();
}
