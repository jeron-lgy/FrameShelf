const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const script = fs.readFileSync(require.resolve('../extension/js/window-session.js'), 'utf8');

function session(initial) {
  let value = initial, watcher, callback, opened = 0;
  const store = {
    read: key => key === 'config' ? null : value,
    write(key, next) { value = next; if (watcher) watcher(); },
    watch(key, listener) { watcher = listener; return () => { watcher = null; }; },
    logDiagnostic() {}
  };
  function start(name) {
    const listeners = {};
    const cep = {
      getExtensionId: () => 'com.frameshelf.ae.' + name,
      addEventListener(type, handler) { listeners[type] = handler; },
      requestOpenExtension(id) { assert.equal(id, 'com.frameshelf.ae.quickwindow'); opened++; }
    };
    const window = {
      dispatchEvent(event) { if (listeners[event.type]) listeners[event.type](); },
      __adobe_cep__: cep, FrameShelfStorage: store, cep_node: { require },
      addEventListener(type, handler) { listeners[type] = handler; }
    };
    vm.runInNewContext(script, {
      window, Event, setTimeout(fn) { callback = fn; }, clearTimeout() { callback = null; }
    });
    return listeners;
  }
  return { start, settle() { if (callback) callback(); }, opened: () => opened };
}

test('A manually closed window stays closed after restart', () => {
  const host = session(null);
  host.start('startup');
  assert.equal(host.opened(), 0);
  host.start('quickwindow').beforeunload();
  host.settle();
  host.start('startup');
  assert.equal(host.opened(), 0);
});

test('Exiting AE with a window open restores it once, even after a rapid reopen', () => {
  const host = session({ open: false });
  const startup = host.start('startup');
  host.start('quickwindow').beforeunload();
  const current = host.start('quickwindow');
  host.settle();
  current.beforeunload();
  startup.applicationBeforeQuit();
  host.settle();
  host.start('startup');
  assert.equal(host.opened(), 1);
});

test('Host shutdown stops panel activity only once and keeps the next launch enabled', () => {
  const host = session({ open: false });
  host.start('startup');
  const panel = host.start('quickwindow');
  let stopped = 0;
  panel['frameshelf-stop'] = () => { stopped++; };
  panel.applicationBeforeQuit();
  panel.beforeunload();
  panel.unload();
  host.settle();
  assert.equal(stopped, 1);
  host.start('startup');
  assert.equal(host.opened(), 1);
});

test('Closing the window cancels a pending helper launch retry', () => {
  const source = fs.readFileSync(require.resolve('../extension/lib/window.cjs'), 'utf8');
  const api = {};
  let launches = 0, retry;
  function spawn() { launches++; throw Error('test launch failed'); }
  vm.runInNewContext(source, {
    module: api, process, __dirname,
    require: name => name === 'child_process' ? { spawn } : require(name),
    setTimeout(fn) { retry = fn; return 1; },
    clearTimeout(id) { assert.equal(id, 1); retry = null; }
  });
  const stop = api.exports.trackWindow(null, () => {}, () => {});
  const queued = retry;
  stop();
  stop();
  assert.equal(retry, null);
  queued();
  assert.equal(launches, 1);
});
