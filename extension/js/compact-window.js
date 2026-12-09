(function () {
  'use strict';
  var cep = window.__adobe_cep__;
  if (!cep || cep.getExtensionId() !== 'com.frameshelf.ae.quickwindow') return;

  var store = window.FrameShelfStorage;
  function trace(event, detail) {
    if (store && store.logDiagnostic) store.logDiagnostic({
      event: event, detail: detail || '', extension: cep.getExtensionId(),
      width: window.innerWidth, height: window.innerHeight,
      x: window.screenX, y: window.screenY, visibility: document.visibilityState
    });
  }
  trace('quick-window-script-loaded');
  window.addEventListener('error', function (e) { trace('quick-window-error', e.message); });
  window.addEventListener('load', function () { trace('quick-window-page-loaded'); });
  var named = document.getElementById('named');
  var history = document.getElementById('history');
  var dialog = document.getElementById('dialog');
  var chrome = Array.from(document.querySelectorAll('.toolbar,.tabs,.banner,#notice,.progress-track'));
  var expanded = false;
  var expandedHeight = 480;
  var pending = false;
  var lastTarget = null;
  function fit() {
    pending = false;
    var needsRoom = !named.hidden || !history.hidden || dialog.open;
    if (needsRoom && expanded) return;
    if (expanded && !needsRoom) expandedHeight = Math.max(240, window.innerHeight);
    expanded = needsRoom;
    var bars = chrome.reduce(function (height, element) {
      return height + element.getBoundingClientRect().height;
    }, 0);
    var height = needsRoom ? Math.min(expandedHeight, screen.availHeight - 80) : Math.max(76, Math.ceil(bars));
    // CEP can report a rounded size after moving a window between DPI contexts.
    // Request each layout target once; never feed native move/resize events back to AE.
    if (height === lastTarget) return;
    lastTarget = height;
    if (Math.abs(height - window.innerHeight) > 1) {
      trace('quick-window-fit', 'targetHeight=' + height);
      cep.resizeContent(window.innerWidth, height);
    }
  }
  function schedule() {
    if (pending) return;
    pending = true;
    requestAnimationFrame(fit);
  }
  var changes = new MutationObserver(schedule);
  [named, history, dialog].forEach(function (el) {
    changes.observe(el, { attributes:true, attributeFilter:['hidden','open'] });
  });
  // Only content changes can require extra room in the collapsed toolbar.
  chrome.filter(function (el) { return el.matches('.banner,#notice,.progress-track'); })
    .forEach(function (el) {
      changes.observe(el, { attributes:true, attributeFilter:['hidden'], childList:true, characterData:true, subtree:true });
    });
  schedule();
}());
