(() => {
  'use strict';

  const orbit = globalThis.Orbit ||= {};
  const primary = {
    hermes: {label:'Ядро Hermes', kind:'core', color:'#3F487B',role:'Координация Workbench'},
    archive: {label:'Хранилище памяти', kind:'service', color:'#8877D9',role:'История и сводки выбранных чатов'},
    models: {label:'Релейный узел', kind:'service', color:'#438C91',role:'Маршрутизация локальных моделей и решений'},
    drafts: {label:'Контур разработки', kind:'service', color:'#648CD7',role:'Очередь изолированных задач Codex'},
    telegram: {label:'Сенсорная система', kind:'service', color:'#89AA70',role:'Сбор явно выбранных источников'},
    feed: {label:'Информационный приёмник', kind:'service', color:'#D68181',role:'Индекс подготовленных публикаций'},
    internet: {label:'Шлюз Интернет', kind:'service', color:'#B171AC',role:'Единая граница внешних каналов'},
  };
  const colors = ['#8877D9', '#438C91', '#648CD7', '#89AA70', '#D68181', '#B171AC'];
  const kinds = {
    core:'core', orchestrator:'agent', agent:'agent', system:'agent',
    llm:'llm', 'language-model':'llm', decision:'decision', 'decision-model':'decision',
    service:'service', module:'service', tool:'service', gateway:'service',
  };
  const rows = value => Array.isArray(value) ? value : [];
  const clone = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
  const own = (obj, key) => obj && Object.hasOwn(obj, key) ? obj[key] : undefined;
  const statusOf = runtime => runtime?.status ?? 'unavailable';
  const knownRank = rank => ['I', 'II', 'III'].includes(rank) ? rank : null;

  function hash(value) {
    let result = 2166136261;
    for (let index = 0; index < value.length; index++) {
      result = Math.imul(result ^ value.charCodeAt(index), 16777619);
    }
    return (result >>> 0).toString(16).padStart(8, '0');
  }

  // A recent HTTP failure, worker error or failed draft is not proof that its
  // hosting module exhausted recovery. The existing live projection publishes
  // no such lifecycle state. Only explicit unresolved terminal evidence is red.
  function terminalFailure(runtime) {
    if (!runtime) return false;
    const status = String(statusOf(runtime)).toLowerCase();
    if (['active','available','idle','ready','transfer','waiting','queued','running',
      'retrying','recovering','recovered','unavailable','scheduled','stopped','disabled',
      'complete','completed','success','succeeded','healthy','ok','cancelled'].includes(status)) return false;
    if (runtime.resolved === true || runtime.recovered === true) return false;
    return ['terminal_failure','terminal-failure','terminal_failed','failed_terminal','unrecoverable'].includes(status) ||
      runtime.terminalFailure === true ||
      (runtime.retriesExhausted === true && ['fault','error','failed','degraded'].includes(status));
  }

  function projectedKind(definition, isUnit) {
    const explicit = definition.kind ?? definition.type;
    if (explicit !== undefined && explicit !== null) {
      return own(kinds, String(explicit).toLowerCase()) ?? 'unknown';
    }
    if (isUnit) return knownRank(definition.rank) ? 'llm' : 'unknown';
    return own(primary, definition.id)?.kind ?? 'unknown';
  }

  function project(snapshot) {
    if (!snapshot?.topologySnapshot || !Array.isArray(snapshot.topologySnapshot.services) ||
        !Array.isArray(snapshot.topologySnapshot.edges)) {
      throw new TypeError('ORBIT requires a Workbench topology snapshot.');
    }
    const topology = snapshot.topologySnapshot;
    const runtime = snapshot.runtimeState || {};
    const demo = snapshot.demo === true;
    const history = clone(rows(snapshot.history ?? runtime.history));
    const nodeHistory = new Map(), edgeHistory = new Map();
    for (const event of history) {
      if (event.serviceId != null) {
        if (!nodeHistory.has(event.serviceId)) nodeHistory.set(event.serviceId, []);
        nodeHistory.get(event.serviceId).push(event);
      }
      if (event.edgeId != null) {
        if (!edgeHistory.has(event.edgeId)) edgeHistory.set(event.edgeId, []);
        edgeHistory.get(event.edgeId).push(event);
      }
    }
    const nodes = [], byId = new Map();
    const unitRecords = [];

    function addNode(definition, state, id = definition.id, serviceId = null, isUnit = false) {
      if (byId.has(id)) throw new TypeError(`Duplicate ORBIT node ID: ${id}`);
      const parentIds = [...new Set([definition.parentId, ...rows(definition.parentIds), serviceId]
        .filter(parent => parent != null))];
      const current = clone(state ?? {});
      const rank = state?.rank ?? definition.rank ?? null;
      const mapped = isUnit ? null : own(primary, definition.id);
      const node = {
        id, canonicalId:definition.id, serviceId:serviceId ?? definition.id,
        name:definition.name ?? definition.id, label:mapped?.label ?? definition.label ?? definition.name ?? definition.id,
        kind:projectedKind({...definition,rank}, isUnit), canonicalType:definition.kind ?? definition.type ?? null,
        role:definition.role ?? mapped?.role ?? null, rank:knownRank(rank), canonicalRank:rank,
        group:definition.group ?? null, size:definition.size ?? null,
        parentIds, canonicalParentId:parentIds[0] ?? null, parentId:null, color:null,
        status:statusOf(state), terminalFailure:terminalFailure(state),
        metrics:clone(state?.metrics ?? {}), history:clone(isUnit
          ? rows(nodeHistory.get(serviceId)).filter(event => event.unitId === definition.id)
          : nodeHistory.get(definition.id) ?? []),
        lastObservedAt:state?.lastObservedAt ?? null, source:state?.source ?? null,
        units:clone(state?.unitsAvailable === false ? [] : rows(state?.units ?? definition.units)),
        unitsAvailable:state?.unitsAvailable ?? (Array.isArray(state?.units) || Array.isArray(definition.units)),
        tasks:clone(rows(state?.tasks)), tasksAvailable:Array.isArray(state?.tasks),
        task:state?.task ?? definition.task ?? null, model:state?.model ?? definition.model ?? null,
        definition:clone(definition), runtime:current,
      };
      nodes.push(node);
      byId.set(id, node);
    }

    for (const service of topology.services) {
      const current = own(runtime.services, service.id);
      addNode(service, current);
      if (current?.unitsAvailable === false) continue;
      // INFERNUM's roster uses service-local unit IDs. Merge the canonical
      // declaration and current unit state, keeping an unambiguous visual key.
      const definitions = new Map(rows(service.units).map(unit => [unit.id, unit]));
      const units = rows(current?.units ?? service.units);
      const seen = new Set();
      for (const unit of units) {
        if (unit.id == null || seen.has(unit.id)) continue;
        seen.add(unit.id);
        unitRecords.push({serviceId:service.id, definition:definitions.get(unit.id) ?? unit, state:unit});
      }
    }
    for (const {definition, state, serviceId} of unitRecords) {
      const id = JSON.stringify([serviceId, definition.id]);
      addNode(definition, state, id, serviceId, true);
    }
    const unitIds = new Map();
    for (const node of nodes) {
      if (node.serviceId === node.id) continue;
      const candidates = unitIds.get(node.canonicalId) ?? [];
      candidates.push(node.id);
      unitIds.set(node.canonicalId,candidates);
    }
    function visualEndpoint(id, serviceId) {
      if (serviceId != null) {
        const scoped = JSON.stringify([serviceId,id]);
        if (byId.has(scoped)) return scoped;
      }
      if (byId.has(id)) return id;
      const candidates = unitIds.get(id);
      return candidates?.length === 1 ? candidates[0] : null;
    }

    // Parentless live services remain peers in the canonical domain. Hermes
    // simply provides the visual container for them. A multi-parent entity
    // occupies the first declared valid container, with all other IDs retained.
    const coreId = byId.has('hermes') ? 'hermes' : null;
    for (const node of nodes) {
      if (node.id === coreId) continue;
      node.parentId = node.parentIds.find(id => id !== node.id && byId.has(id)) ?? coreId;
    }
    // Break only the visual parent cycle, deterministically. Keep domain IDs
    // and channels unchanged, even for cyclic or partially observed hierarchies.
    const checked = new Set();
    for (const node of nodes) {
      const chain = new Map();
      let cursor = node;
      while (cursor && !checked.has(cursor.id)) {
        if (chain.has(cursor.id)) {
          const cycle = [...chain.keys()].slice(chain.get(cursor.id));
          const first = byId.get(cycle.sort()[0]);
          first.parentId = coreId;
          break;
        }
        chain.set(cursor.id, chain.size);
        cursor = byId.get(cursor.parentId);
      }
      for (const id of chain.keys()) checked.add(id);
    }
    for (const node of nodes) {
      let top = node;
      while (top.parentId != null && top.parentId !== coreId) top = byId.get(top.parentId);
      node.color = own(primary, top.id)?.color ?? colors[parseInt(hash(top.id), 16) % colors.length];
    }

    const edges = topology.edges.map(definition => {
      const state = own(runtime.edges, definition.id);
      const metrics = clone(state?.metrics ?? {});
      for (const key of ['requests','failures','windowSeconds','precisionSeconds','lastObservedAt','directionSpecific']) {
        if (Object.hasOwn(state ?? {}, key)) metrics[key] = state[key];
      }
      return {
        id:definition.id, from:definition.from, to:definition.to,
        fromId:visualEndpoint(definition.from,definition.fromServiceId),
        toId:visualEndpoint(definition.to,definition.toServiceId),
        endpoint:definition.endpoint, type:definition.type, weight:definition.weight,
        status:statusOf(state), terminalFailure:terminalFailure(state), activity:state?.status === 'transfer',
        metrics, source:state?.source ?? null, lastObservedAt:state?.lastObservedAt ?? null,
        history:clone(edgeHistory.get(definition.id) ?? []), definition:clone(definition), runtime:clone(state ?? {}),
      };
    });
    const compareId = (a,b) => String(a[0]).localeCompare(String(b[0]));
    const signature = JSON.stringify([
      topology.version, topology.revision,
      nodes.map(node => [node.id,node.name,node.label,node.kind,node.group,node.canonicalRank,node.size,node.parentIds]).sort(compareId),
      edges.map(edge => [edge.id,edge.from,edge.to,edge.fromId,edge.toId,edge.endpoint,edge.type,edge.weight]).sort(compareId),
    ]);
    return {nodes, edges, revision:`${topology.version ?? 'topology'}:${hash(signature)}`, demo,
      observedAt:snapshot.observedAt ?? runtime.observedAt ?? null, history,
      events:clone(rows(snapshot.events ?? runtime.events)), topologyVersion:topology.version ?? null};
  }

  // Entirely synthetic, labelled data. The five primary families reflect
  // Workbench roles, and the Internet gateway is a single shared external node.
  const demoSystems = [
    ['archive','Архив хроник','data',['Сводки чатов','Индекс истории','Фильтр приватности','Хранилище записей','Курсор истории']],
    ['models','Кузница моделей','compute',['Маршрутизация моделей','Локальный вывод','Правила решений','Выбор уровня','Очередь анализа']],
    ['drafts','Врата черновиков','compute',['Изолированные задачи','Проверка изменений','Подготовка черновика','Контроль доступа','Журнал заданий']],
    ['telegram','Дозор Telegram','network',['Сбор коллекции','Обход каналов','Чтение истории','Курсор коллекции','Планировщик сбора']],
    ['feed','Хранилище ленты','data',['Редакционный отбор','Оценка публикаций','Персональные веса','Индекс ленты','Очередь доставки']],
  ];
  // The explicitly fictional district definitions from INFERNUM's P3 preview
  // appear in the ORBIT demo as local systems, including Collector's sublevel.
  // They never enter the live projection, whose registry is smaller.
  const demoDistricts = [
    ['archive','data',[
      ['chat-summary','Архив сводок','service'],
      ['chat-catalog','Каталог чатов','service'],
      ['chat-history','Проверка истории','service','II'],
    ],[
      ['chat-catalog','chat-summary','chat-catalog','GET /api/chats/catalog','transfer'],
      ['chat-history','chat-summary','chat-history','GET /api/chats/history/{chat_id}','fault'],
    ]],
    ['models','compute',[
      ['model-router','Маршрутизатор моделей','agent'],
      ['model-config','Каталог моделей','service'],
      ['model-local','Локальный вывод','service','II'],
      ['model-decision','Правило решения','decision'],
    ],[
      ['model-settings','model-router','model-config','GET /api/models','transfer'],
      ['model-inference','model-router','model-local','Локальный контракт вывода','fault'],
      ['model-gate','model-router','model-decision','Правило оценки · локальный вызов','idle'],
    ]],
    ['drafts','compute',[
      ['draft-queue','Очередь задач','service'],
      ['draft-runner','Исполнитель черновика','agent','III'],
      ['draft-log','Журнал задач','service'],
    ],[
      ['draft-run','draft-queue','draft-runner','POST /api/devils/tasks','fault'],
      ['draft-read','draft-queue','draft-log','GET /api/devils/tasks/{id}','idle'],
    ]],
    ['telegram','network',[
      ['news-collections','Коллекции Telegram','agent'],
      ['news-catalog','Каталог источников','service'],
      ['collector','Сбор коллекции','agent'],
    ],[
      ['news-catalog','news-collections','news-catalog','GET /api/news/catalog','transfer'],
      ['news-collect','news-collections','collector','Сбор коллекции · локальная задача','fault'],
    ]],
    ['collector','network',[
      ['collector-worker','Рабочий сборщик','agent'],
      ['collector-cursor','Хранилище курсоров','service'],
      ['collector-posts','Очередь публикаций','service'],
    ],[
      ['collector-checkpoint','collector-worker','collector-cursor','Чтение и запись курсоров · локальный контракт','fault'],
      ['collector-posts','collector-worker','collector-posts','Передача сохранённых публикаций · локальный контракт','transfer'],
    ]],
    ['feed','data',[
      ['feed-store','Лента публикаций','service'],
      ['feed-editorial','Редакторский проход','agent','II'],
      ['feed-feedback','Оценки владельца','service'],
    ],[
      ['feed-archive','feed-store','feed-editorial','GET /api/feed','fault'],
      ['feed-score','feed-store','feed-feedback','POST /api/story/{story_id}/feedback','idle'],
    ]],
  ];

  function demoService(id, name, kind, group, parentId = null, extra = {}) {
    return {id,name,kind,group,parentId,size:kind === 'core' ? 5 : 3, units:[], ...extra};
  }

  function addService(snapshot, service, state = {}) {
    snapshot.topologySnapshot.services.push(service);
    snapshot.runtimeState.services[service.id] = {status:'idle',source:'demo',lastObservedAt:snapshot.observedAt,
      units:[],unitsAvailable:true,metrics:{},tasks:[],...state};
  }

  function addPair(snapshot, key, from, to, endpoint, seed = 0) {
    for (const [type, source, target] of [['request',from,to],['response',to,from]]) {
      const id = `${key}-${type}`;
      snapshot.topologySnapshot.edges.push({id,from:source,to:target,endpoint,type,weight:1});
      const active = seed % 4 === 1 || (seed % 4 === 2 && type === 'request');
      snapshot.runtimeState.edges[id] = {status:active ? 'transfer' : 'idle',source:'demo',
        windowSeconds:300,precisionSeconds:10,requests:active ? 3 + seed % 7 : 0,failures:0,
        directionSpecific:true,lastObservedAt:snapshot.observedAt};
    }
  }

  function addBranch(snapshot, index, available = 3, newRoot = false) {
    const [system,,group,roles] = demoSystems[index % demoSystems.length];
    const parentId = newRoot ? 'hermes' : system;
    const roleIndex = Math.floor(index / demoSystems.length);
    const name = roles[roleIndex % roles.length] + (roleIndex >= roles.length ? ` ${Math.floor(roleIndex / roles.length) + 1}` : '');
    const id = `demo-module-${index+1}`;
    addService(snapshot, demoService(id, name, 'agent', group, parentId),
      {status:'active',tasks:[{id:`demo-task-${index+1}`,title:'Демонстрационная задача'}]});
    const before = snapshot.topologySnapshot.edges.length;
    addPair(snapshot, `${id}-delegate`, parentId, id, `Демо · ${name} · делегирование`, index);
    const nodeIds = [id];
    if (available >= 2) {
      const satellite = `${id}-llm`;
      addService(snapshot, demoService(satellite, 'Анализ', 'llm', group, id,
        {rank:['I','II','III'][index % 3],model:'Демо · локальная модель'}),
      {status:index % 5 === 2 ? 'waiting' : 'active',task:'Демонстрационный анализ'});
      addPair(snapshot, `${id}-analysis`, id, satellite, 'Демо · локальный вывод', index+1);
      nodeIds.push(satellite);
    }
    if (available >= 3) {
      const decision = `${id}-decision`;
      addService(snapshot, demoService(decision, 'Решение', 'decision', group, id),
        {status:index % 7 === 4 ? 'recovering' : 'idle'});
      addPair(snapshot, `${id}-decision`, id, decision, 'Демо · решение', index+2);
      nodeIds.push(decision);
    }
    return {id,nodeIds,edgeIds:snapshot.topologySnapshot.edges.slice(before).map(edge => edge.id)};
  }

  function demoSnapshot(count = 79) {
    if (!Number.isSafeInteger(count) || count < 7) throw new RangeError('Demo requires at least seven nodes.');
    const observedAt = new Date().toISOString();
    const snapshot = {version:1,demo:true,observedAt,
      topologySnapshot:{version:'orbit-demo-v1',demo:true,services:[],edges:[]},
      runtimeState:{demo:true,observedAt,services:{},edges:{}},history:[],events:[],demoSequence:0};
    addService(snapshot, demoService('hermes','Цитадель Hermes','core','core'), {status:'active'});
    for (const [id,name,group] of demoSystems) addService(snapshot,demoService(id,name,'service',group,'hermes'));
    addService(snapshot, demoService('internet','Портал Интернет','service','network','hermes'), {status:'unavailable'});
    for (const [index,key,source,target,endpoint] of [
      [1,'chats','hermes','archive','GET /api/chats/state'],
      [2,'models','hermes','models','GET /api/models'],
      [3,'drafts','hermes','drafts','GET /api/devils/tasks/{id}'],
      [4,'collections','hermes','telegram','GET /api/news/collections'],
      [5,'feed','hermes','feed','GET /api/feed'],
      [6,'telegram-link','telegram','internet','Telegram API · публикации'],
    ]) addPair(snapshot,key,source,target,endpoint,index);

    for (const [parentId,group,services,edges] of demoDistricts) {
      for (const [id,name,kind,rank] of services) {
        if (snapshot.topologySnapshot.services.length >= count) break;
        addService(snapshot,demoService(id,name,kind,group,parentId,{size:2,rank}),{status:'idle'});
      }
      for (const [id,from,to,endpoint,status] of edges) {
        if (!Object.hasOwn(snapshot.runtimeState.services,from) || !Object.hasOwn(snapshot.runtimeState.services,to)) continue;
        snapshot.topologySnapshot.edges.push({id,from,to,endpoint,type:'request',weight:1});
        snapshot.runtimeState.edges[id] = {status,source:'demo',lastObservedAt:observedAt,directionSpecific:true};
      }
    }
    if (count > 7) addPair(snapshot,'demo-model-health','hermes','models','Демо · доступность модели',7);

    while (snapshot.topologySnapshot.services.length < count) {
      addBranch(snapshot,snapshot.demoSequence++,count-snapshot.topologySnapshot.services.length);
    }
    // Distinct cases make recovery, waiting, a failed channel and an exhausted
    // module observable without equating any of them to actual operations.
    const failures = ['demo-module-3','demo-module-10'];
    for (const id of failures) {
      const state = snapshot.runtimeState.services[id];
      if (!state) continue;
      Object.assign(state,{status:'fault',terminalFailure:true,retriesExhausted:true,metrics:{attempts:3}});
      snapshot.history.push({id:`demo-fault:${id}`,type:'module.terminal_failure',status:'fault',
        serviceId:id,source:'demo',title:'Демо · попытки восстановления исчерпаны',at:observedAt});
    }
    if (snapshot.runtimeState.edges['demo-module-1-analysis-request']) {
      snapshot.runtimeState.edges['demo-module-1-analysis-request'].status = 'fault';
      snapshot.runtimeState.edges['demo-module-1-analysis-request'].failures = 1;
    }
    return snapshot;
  }

  function addDemoModule(snapshot) {
    if (snapshot?.demo !== true || snapshot.topologySnapshot?.version !== 'orbit-demo-v1') {
      throw new TypeError('Module creation is only available in the ORBIT demo.');
    }
    const next = clone(snapshot);
    next.observedAt = next.runtimeState.observedAt = new Date().toISOString();
    // The persistent sequence prevents ID reuse after local deletion or reload.
    const largest = next.topologySnapshot.services.reduce((max, service) => {
      const matched = /^demo-module-(\d+)$/.exec(service.id);
      return matched ? Math.max(max, Number(matched[1])) : max;
    }, 0);
    const index = Math.max(next.demoSequence ?? 0, largest);
    next.demoSequence = index + 1;
    const added = addBranch(next,index,3,true);
    const event = {id:`demo-created:${added.id}`,type:'module.created',status:'confirmed',
      source:'demo',serviceId:added.id,nodeIds:added.nodeIds,edgeIds:added.edgeIds,
      title:'Демо · модуль добавлен',at:next.observedAt};
    next.events = [...rows(next.events),event];
    next.history = [event,...rows(next.history)];
    return next;
  }

  Object.assign(orbit,{project,demoSnapshot,addDemoModule});
})();
