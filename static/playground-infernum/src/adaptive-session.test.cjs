const assert = require('node:assert/strict');
const {test} = require('node:test');

require('./adaptive-quality.js');
require('./adaptive-session.js');

const topology = {version:1, services:[{id:'hermes'}, {id:'feed'}], edges:[{id:'hermes-feed'}]};
const worldState = {seed:120};
const oldLayout = {buildings:[{id:'hermes', x:0}, {id:'feed', x:2}], routes:[{id:'hermes-feed'}]};
const newLayout = {buildings:[{id:'hermes', x:0}, {id:'feed', x:5}], routes:[{id:'hermes-feed'}]};
const runtimeState = {units:[{id:'task', serviceId:'feed'}], history:[{status:'failed'}]};

function setup() {
  const requests = [];
  const writes = [];
  const session = new AdaptiveSession('A', {
    preference:receive => { receive(5); return threshold => writes.push(threshold); },
    spawn:() => {
      const worker = {
        postMessage(message) { requests.push({worker, message}); },
        terminate() { worker.terminated = true; },
      };
      return worker;
    },
  });
  const respond = (result, index = -1) => requests.at(index).worker.onmessage({data:{result}});
  const current = {topologySnapshot:topology, worldState, layoutState:oldLayout, quality:{q:6}, timingMs:10};
  const improved = {...current, layoutState:newLayout, quality:{q:0}, timingMs:20,
    valid:true, movement:{moved:1, maxMovement:3, meanMovement:3}};
  async function load() {
    const loading = session.reset('overloaded');
    assert.equal(requests.at(-1).message.mode, 'overloaded');
    respond({current, runtimeState, baseline:{q:0, layoutState:newLayout}});
    await loading;
  }
  return {session, requests, writes, respond, load, improved};
}

test('a visual rebuild has an explicit, reversible commit and retains runtime state', async () => {
  const {session, requests, load, respond, improved} = setup();
  await load();
  const revision = session.state.revision;
  assert.equal(session.state.offer, true);
  session.defer();
  session.setActivity('transfer');
  const runtime = session.state.runtimeState;
  assert.equal(session.state.offer, false);
  assert.equal(session.state.revision, revision);
  assert.equal(requests.length, 1);

  const preview = session.preview();
  respond(improved);
  await preview;
  assert.equal(session.state.layoutState, oldLayout);
  assert.equal(session.state.draft.disorder.d, 0);
  assert.equal(session.state.draft.before.disorder.d, 6);
  assert.equal(session.apply(), true);
  assert.equal(session.state.layoutState, newLayout);
  assert.equal(session.state.topologySnapshot, topology);
  assert.equal(session.state.runtimeState, runtime);
  assert.equal(session.state.comparison.movement.moved, 1);
  assert.equal(session.state.disorder.d, 0);
  assert.equal(session.undo(), true);
  assert.equal(session.state.layoutState, oldLayout);
  assert.equal(session.state.runtimeState, runtime);
  assert.equal(session.state.disorder.d, 6);
});

test('cancel, validation and topology revisions prevent outdated commits', async () => {
  const {session, requests, load, respond, improved} = setup();
  await load();
  const cancelled = session.preview();
  const worker = requests.at(-1).worker;
  session.cancel();
  await cancelled;
  assert.equal(worker.terminated, true);
  worker.onmessage({data:{result:improved}});
  assert.equal(session.state.draft, null);
  assert.equal(session.state.layoutState, oldLayout);

  for (const result of [{...improved, valid:false}, {...improved, quality:{q:6}},
    {...improved, topologySnapshot:{...topology, edges:[]}}]) {
    const preview = session.preview();
    respond(result);
    await preview;
    assert.equal(session.state.layoutState, oldLayout);
    assert.equal(session.apply(), false);
  }
  const preview = session.preview();
  respond(improved);
  await preview;
  assert.ok(session.state.draft);
  const changedTopology = {...topology, version:2};
  session.queueTopology(changedTopology);
  assert.equal(session.apply(), false);
  assert.equal(session.state.offer, false);
  assert.equal(session.state.topologyPending, true);
  const growth = session.applyTopology();
  assert.equal(requests.at(-1).message.action, 'growth');
  respond({current:{...improved, topologySnapshot:changedTopology},
    baseline:{q:0, layoutState:newLayout}, runtimeState});
  await growth;
  assert.equal(session.state.topologySnapshot, changedTopology);
  assert.equal(session.state.topologyPending, false);
});

test('threshold changes recheck the same layout without starting a worker', async () => {
  const {session, requests, writes, load} = setup();
  await load();
  assert.ok(session.state.offer);
  assert.equal(session.setThreshold(6), true);
  assert.equal(session.state.offer, false);
  assert.equal(session.setThreshold(5.5), true);
  assert.equal(session.state.offer, true);
  assert.equal(session.setThreshold(-1), false);
  assert.equal(session.setThreshold(NaN), false);
  assert.deepEqual(writes, [6, 5.5]);
  assert.equal(requests.length, 1);
  assert.equal(session.state.layoutState, oldLayout);
});
