const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { createStore } = require('../extension/lib/files.cjs');

function temporaryStore(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'frameshelf-lock-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('Live render remains exclusive with an empty shared lock, including after an old release callback', t => {
  const dir = temporaryStore(t), store = createStore(dir);
  const file = path.join(dir, 'render.lock'), release = store.acquireJob();
  fs.truncateSync(file);
  assert.equal(createStore(dir).jobActive(), true);
  assert.throws(() => createStore(dir).acquireJob());
  release();
  const next = store.acquireJob();
  release();
  assert.equal(store.jobActive(), true);
  next();
});

test('A process exit leaving corrupt render and state locks allows reopening without discarding recovery', t => {
  const dir = temporaryStore(t), store = createStore(dir);
  store.write('recovery:project', { pending: true });
  const worker = spawnSync(process.execPath, ['-e', [
    "const fs = require('fs'), path = require('path');",
    "const dir = process.argv[1], store = require(process.argv[2]).createStore(dir);",
    "store.acquireJob();",
    "store.withStateLock(() => { fs.truncateSync(path.join(dir, 'render.lock')); fs.writeFileSync(path.join(dir, 'state.lock'), '{'); process.exit(42); });"
  ].join('\n'), dir, require.resolve('../extension/lib/files.cjs')]);
  assert.equal(worker.status, 42, String(worker.stderr));
  assert.equal(store.jobActive(), false);
  store.acquireJob()();
  store.withStateLock(() => {});
  assert.deepEqual(fs.readdirSync(path.join(dir, 'lock-owners')), []);
  assert.deepEqual(store.read('recovery:project'), { pending: true });
});

test('An old empty or malformed lock predating all AE instances can be reclaimed', { skip: process.platform !== 'win32' }, t => {
  const dir = temporaryStore(t), store = createStore(dir);
  for (const [name, data] of [['render', ''], ['state', '{"pid":0}']]) {
    const file = path.join(dir, name + '.lock');
    fs.writeFileSync(file, data);
    fs.utimesSync(file, new Date(2000, 0, 1), new Date(2000, 0, 1));
  }
  assert.equal(store.jobActive(), false);
  store.acquireJob()();
  store.withStateLock(() => {});
});

test('Even a truncated legacy lock identifying a live owner is preserved', t => {
  const dir = temporaryStore(t), store = createStore(dir), file = path.join(dir, 'render.lock');
  const data = '{"pid":' + process.pid + ',"token":';
  fs.writeFileSync(file, data);
  fs.utimesSync(file, new Date(2000, 0, 1), new Date(2000, 0, 1));
  assert.equal(store.jobActive(), true);
  assert.throws(() => store.acquireJob());
  assert.equal(fs.readFileSync(file, 'utf8'), data);
});
