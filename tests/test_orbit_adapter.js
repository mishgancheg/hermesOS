'use strict';

const assert = require('node:assert/strict');
const {test} = require('node:test');
require('../static/orbit/adapter.js');
const {project, demoSnapshot, addDemoModule} = globalThis.Orbit;

const at = '2026-12-19T15:00:00+00:00';
const copy = value => JSON.parse(JSON.stringify(value));
function freeze(value) {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}

// Shape published by workbench/infernum_projection.py, including its endpoint
// aggregate: both directions retain the same rolling HTTP counts.
function liveFixture() {
  const services = [
    ['hermes','Цитадель Hermes','core'], ['archive','Архив хроник','data'],
    ['models','Кузница моделей','compute'], ['drafts','Врата черновиков','compute'],
    ['telegram','Дозор Telegram','network'], ['feed','Хранилище ленты','data'],
    ['internet','Портал Интернет','network'],
  ].map(([id,name,group]) => ({id,name,group,size:id === 'hermes' ? 5 : 3, units:[]}));
  const contracts = [
    ['chats','hermes','archive','GET /api/chats/state'],
    ['models','hermes','models','GET /api/models'],
    ['drafts','hermes','drafts','GET /api/devils/tasks/{id}'],
    ['collections','hermes','telegram','GET /api/news/collections'],
    ['feed','hermes','feed','GET /api/feed'],
    ['telegram-link','telegram','internet','Telegram API · публикации'],
  ];
  const edges = contracts.flatMap(([id,from,to,endpoint]) => [
    {id:`${id}-request`,from,to,endpoint,type:'request',weight:1},
    {id:`${id}-response`,from:to,to:from,endpoint,type:'response',weight:1},
  ]);
  const snapshot = {
    version:1,demo:false,observedAt:at,
    topologySnapshot:{version:'workbench-read-v1',demo:false,services,edges},
    runtimeState:{demo:false,observedAt:at,services:{},edges:{}},
    history:[{id:'history_worker:1',at,serviceId:'archive',source:'history_worker',
      type:'worker.failed',status:'fault',title:'Сбой процесса'}],
  };
  for (const service of services) snapshot.runtimeState.services[service.id] = {
    status:service.id === 'archive' ? 'fault' : 'unavailable', source:'unavailable',
    lastObservedAt:service.id === 'archive' ? at : null,units:[],unitsAvailable:false,metrics:{},
  };
  snapshot.runtimeState.services.feed = {...snapshot.runtimeState.services.feed,status:'idle',metrics:{stories:7}};
  for (const edge of edges) snapshot.runtimeState.edges[edge.id] = {
    status:edge.id.startsWith('chats') ? 'fault' : 'unavailable',requests:edge.id.startsWith('chats') ? 3 : 0,
    failures:edge.id.startsWith('chats') ? 1 : 0,lastObservedAt:edge.id.startsWith('chats') ? at : null,
    windowSeconds:300,precisionSeconds:10,source:'local_http',
  };
  return snapshot;
}

test('live snapshot preserves canonical IDs, channels, runtime, history and absence of telemetry', () => {
  const snapshot = freeze(liveFixture());
  const graph = project(snapshot);
  assert.equal(graph.demo,false);
  assert.equal(graph.observedAt,at);
  assert.equal(graph.nodes.length,7);
  assert.equal(graph.edges.length,12);
  assert.deepEqual(graph.history,snapshot.history);
  assert.deepEqual(graph.events,[]);
  assert.deepEqual(graph.nodes.map(node => node.id),snapshot.topologySnapshot.services.map(service => service.id));
  assert.deepEqual(graph.edges.map(({id,from,to,endpoint,type,weight}) => ({id,from,to,endpoint,type,weight})),
    snapshot.topologySnapshot.edges);
  for (const node of graph.nodes) {
    const state = snapshot.runtimeState.services[node.id];
    assert.deepEqual(node.runtime,state);
    assert.equal(node.status,state.status);
    assert.equal(node.canonicalParentId,null);
    assert.equal(node.parentId,node.id === 'hermes' ? null : 'hermes');
    assert.equal(node.unitsAvailable,false);
    assert.deepEqual(node.units,[]);
    assert.equal(node.rank,null);
    assert.equal(node.terminalFailure,false);
  }
  for (const edge of graph.edges) {
    assert.deepEqual(edge.runtime,snapshot.runtimeState.edges[edge.id]);
    assert.equal(edge.activity,false);
    assert.equal(edge.terminalFailure,false);
    assert.equal(edge.metrics.directionSpecific,undefined);
  }
  const archive = graph.nodes.find(node => node.id === 'archive');
  assert.deepEqual(archive.history,snapshot.history);
  graph.nodes.find(node => node.id === 'feed').metrics.stories = 100;
  graph.history[0].title = 'Изменено';
  assert.equal(snapshot.runtimeState.services.feed.metrics.stories,7);
  assert.equal(snapshot.history[0].title,'Сбой процесса');
});

test('revision ignores runtime telemetry and object/array ordering, reacts to independent channels', () => {
  const snapshot = liveFixture();
  const revision = project(snapshot).revision;
  snapshot.runtimeState.services.feed.status = 'active';
  snapshot.runtimeState.services.feed.metrics.stories++;
  snapshot.history = [];
  snapshot.topologySnapshot.services = snapshot.topologySnapshot.services.reverse().map(service =>
    Object.fromEntries(Object.entries(service).reverse()));
  snapshot.topologySnapshot.edges.reverse();
  assert.equal(project(snapshot).revision,revision);
  const independent = {id:'chats-second',from:'hermes',to:'archive',type:'request',endpoint:'GET /api/chats/catalog',weight:2.5};
  snapshot.topologySnapshot.edges.push(independent);
  const graph = project(snapshot);
  assert.notEqual(graph.revision,revision);
  assert.deepEqual(graph.edges.at(-1).definition,independent);
  assert.equal(graph.edges.at(-1).status,'unavailable');
});

test('unknown types and statuses survive, multi-parent fallback and cycles stay visual', () => {
  const snapshot = liveFixture();
  snapshot.topologySnapshot.services.push(
    {id:'unknown',name:'Неизвестный модуль',type:'future-kind',parentIds:['missing','archive','feed']},
    {id:'cycle-a',name:'A',kind:'service',parentId:'cycle-b'},
    {id:'cycle-b',name:'B',kind:'decision-model',parentId:'cycle-a'},
  );
  snapshot.runtimeState.services.unknown = {status:'future-state'};
  const graph = project(snapshot);
  const byId = Object.fromEntries(graph.nodes.map(node => [node.id,node]));
  assert.equal(byId.unknown.kind,'unknown');
  assert.equal(byId.unknown.canonicalType,'future-kind');
  assert.equal(byId.unknown.status,'future-state');
  assert.equal(byId.unknown.canonicalParentId,'missing');
  assert.deepEqual(byId.unknown.parentIds,['missing','archive','feed']);
  assert.equal(byId.unknown.parentId,'archive');
  assert.equal(byId['cycle-a'].parentId,'hermes');
  assert.equal(byId['cycle-a'].canonicalParentId,'cycle-b');
  assert.equal(byId['cycle-b'].parentId,'cycle-a');
  assert.equal(byId['cycle-b'].kind,'decision');
});

test('units are service-scoped and stable across duplicate IDs; unobserved units stay absent', () => {
  const snapshot = liveFixture();
  const archive = snapshot.topologySnapshot.services.find(item => item.id === 'archive');
  archive.units = [{id:'summarize',name:'Сводка',rank:'II'}];
  assert.equal(project(snapshot).nodes.length,7);
  snapshot.runtimeState.services.archive.unitsAvailable = true;
  snapshot.runtimeState.services.archive.units = [{id:'summarize',name:'Сводка',rank:'II',status:'waiting',model:'local',task:'summary'}];
  const first = project(snapshot).nodes.find(node => node.canonicalId === 'summarize');
  assert.equal(first.kind,'llm');
  assert.equal(first.parentId,'archive');
  assert.equal(first.rank,'II');
  assert.equal(first.status,'waiting');
  assert.equal(first.model,'local');
  snapshot.runtimeState.services.models.unitsAvailable = true;
  snapshot.runtimeState.services.models.units = [{id:'summarize',name:'Анализ',rank:'III',status:'active'}];
  snapshot.topologySnapshot.edges.push({id:'explicit-unit-link',from:'archive',to:'summarize',toServiceId:'archive',
    endpoint:'local',type:'dependency',weight:1});
  const graph = project(snapshot);
  const units = graph.nodes.filter(node => node.canonicalId === 'summarize');
  assert.equal(units.length,2);
  assert.notEqual(units[0].id,units[1].id);
  assert.equal(units.find(node => node.parentId === 'archive').id,first.id);
  assert.equal(graph.edges.at(-1).to,'summarize');
  assert.equal(graph.edges.at(-1).toId,first.id);
});

test('only explicit unresolved terminal evidence is red and recovery clears it', () => {
  const snapshot = liveFixture();
  const state = snapshot.runtimeState.services.archive;
  state.terminalFailure = true;
  state.retriesExhausted = true;
  assert.equal(project(snapshot).nodes.find(node => node.id === 'archive').terminalFailure,true);
  for (const status of ['recovering','retrying','waiting','idle','success','unavailable']) {
    state.status = status;
    assert.equal(project(snapshot).nodes.find(node => node.id === 'archive').terminalFailure,false,status);
  }
  state.status = 'fault';
  state.resolved = true;
  assert.equal(project(snapshot).nodes.find(node => node.id === 'archive').terminalFailure,false);
});

test('demo scales deterministically and preserves known district topology', () => {
  for (const count of [7,79,250,1000]) {
    const snapshot = demoSnapshot(count);
    const graph = project(snapshot);
    const other = project(demoSnapshot(count));
    assert.equal(graph.nodes.length,count);
    assert.equal(graph.demo,true);
    assert.equal(graph.revision,other.revision);
    assert.equal(new Set(graph.nodes.map(node => node.id)).size,count);
    assert.equal(new Set(graph.edges.map(edge => edge.id)).size,graph.edges.length);
    const nodeIds = new Set(graph.nodes.map(node => node.id));
    for (const edge of graph.edges) {
      assert.ok(nodeIds.has(edge.from));
      assert.ok(nodeIds.has(edge.to));
    }
    assert.equal(graph.nodes.filter(node => node.id === 'internet').length,1);
    assert.deepEqual(graph.events,[]);
    if (count < 79) continue;
    assert.ok(graph.nodes.some(node => node.id === 'collector-worker' && node.parentId === 'collector'));
    assert.ok(graph.edges.some(edge => edge.id === 'collector-checkpoint' && edge.from === 'collector-worker'));
    assert.equal(graph.nodes.filter(node => node.terminalFailure).length,2);
    assert.ok(graph.nodes.some(node => node.kind === 'llm' && node.rank === 'I'));
    assert.ok(graph.nodes.some(node => node.kind === 'decision'));
    assert.ok(graph.edges.some(edge => edge.activity));
    assert.ok(graph.edges.filter(edge => edge.from === 'hermes' && edge.to === 'models').length > 1);
  }
});

test('confirmed demo additions are immutable, monotonic and carry the exact new subtree channels', () => {
  const original = freeze(demoSnapshot());
  const prior = project(original);
  const next = addDemoModule(original);
  const graph = project(next);
  assert.equal(graph.nodes.length,82);
  assert.equal(graph.edges.length,prior.edges.length+6);
  const event = graph.events[0];
  assert.equal(event.type,'module.created');
  assert.equal(event.status,'confirmed');
  assert.equal(event.nodeIds.length,3);
  assert.equal(event.edgeIds.length,6);
  assert.deepEqual(graph.nodes.filter(node => event.nodeIds.includes(node.id)).map(node => node.id),event.nodeIds);
  assert.deepEqual(graph.edges.filter(edge => event.edgeIds.includes(edge.id)).map(edge => edge.id),event.edgeIds);
  assert.equal(prior.events.length,0);
  assert.equal(original.topologySnapshot.services.length,79);
  const second = addDemoModule(next);
  assert.equal(project(second).nodes.length,85);
  assert.notEqual(second.events[1].id,event.id);
  // Removing a prior module in a saved demo does not rewind its sequence.
  const saved = copy(second);
  saved.topologySnapshot.services = saved.topologySnapshot.services.filter(service => !second.events[1].nodeIds.includes(service.id));
  saved.topologySnapshot.edges = saved.topologySnapshot.edges.filter(edge => !second.events[1].edgeIds.includes(edge.id));
  const third = addDemoModule(saved);
  assert.notEqual(third.events[2].id,second.events[1].id);
  assert.throws(() => addDemoModule(liveFixture()),TypeError);
  assert.throws(() => project(null),TypeError);
});
