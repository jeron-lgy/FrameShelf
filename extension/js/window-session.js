(function () {
  'use strict';
  var cep = window.__adobe_cep__, store = window.FrameShelfStorage;
  if (!cep || !store) return;
  var id = cep.getExtensionId(), panel = 'com.frameshelf.ae.quickwindow';
  var key = 'quick-window-session', stopped = false, pending, stopWatching, token;
  function trace(event, detail) { store.logDiagnostic({ event: event, extension: id, detail: detail }); }
  function read() {
    try { return store.read(key, null); }
    catch (error) { trace('window-session-read-error', error.message); return null; }
  }
  function stop(reason) {
    if (stopped) return;
    stopped = true;
    clearTimeout(pending);
    if (stopWatching) stopWatching();
    trace('window-stop', reason);
    if (id === 'com.frameshelf.ae.startup') return;
    window.dispatchEvent(new Event('frameshelf-stop'));
    if (id !== panel || reason === 'host-quit') return;
    var current = read();
    if (current && current.token === token) store.write(key, { open: true, closing: token });
  }
  function quit() { stop('host-quit'); }
  cep.addEventListener('applicationBeforeQuit', quit);
  cep.addEventListener('com.adobe.csxs.events.ApplicationBeforeQuit', quit);
  window.addEventListener('beforeunload', function () { stop('beforeunload'); });
  window.addEventListener('unload', function () { stop('unload'); });

  if (id === panel) {
    token = window.cep_node.require('crypto').randomBytes(12).toString('hex');
    store.write(key, { open: true, token: token });
    return;
  }
  if (id !== 'com.frameshelf.ae.startup') return;

  var previous = read();
  stopWatching = store.watch(key, function () {
    // Confirm a close only if the same host stays alive and the panel has not reopened.
    if (stopped) return;
    clearTimeout(pending);
    var state = read();
    if (!state || !state.closing || (previous && previous.closing === state.closing)) return;
    pending = setTimeout(function () {
      if (stopped) return;
      var current = read();
      if (current && current.closing === state.closing) {
        store.write(key, { open: false });
        trace('quick-window-closed');
      }
    }, 1500);
  });
  var restore = previous ? previous.open : !!store.read('config', null);
  trace(restore ? 'quick-window-restore' : 'quick-window-stay-closed');
  if (restore) cep.requestOpenExtension(panel, '');
}());
