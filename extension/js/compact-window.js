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
  var waitingForSize = true;
  var positionKey = 'quick-window-geometry';
  var previous;
  try { previous = store.read(positionKey, null); }
  catch (error) { trace('quick-window-read-error', error.message); }
  var initialWidth = previous && previous.width;
  var position, widthTimer, stopTracking;
  var stopped = false;
  function queueWidth() {
    clearTimeout(widthTimer);
    widthTimer = setTimeout(rememberPosition, 250);
  }
  function stop() {
    if (stopped) return;
    stopped = true;
    changes.disconnect();
    clearTimeout(widthTimer);
    window.removeEventListener('resize', initialSize);
    window.removeEventListener('resize', queueWidth);
    if (stopTracking) stopTracking();
    trace('quick-window-stopped');
  }
  window.addEventListener('frameshelf-stop', stop);
  document.addEventListener('visibilitychange', function () {
    if (!stopped) trace('quick-window-visibility');
  });
  function rememberPosition() {
    if (!position || window.innerWidth < 300 || window.innerWidth > screen.availWidth) return;
    if (previous && previous.x === position.x && previous.y === position.y && previous.layout === position.layout && previous.width === window.innerWidth) return;
    var next = { x: position.x, y: position.y, layout: position.layout, width: window.innerWidth };
    try { store.write(positionKey, next); previous = next; }
    catch (error) { trace('quick-window-write-error', error.message); }
  }
  function initialSize() {
    if (!window.innerWidth || !window.innerHeight) return;
    waitingForSize = false;
    window.removeEventListener('resize', initialSize);
    schedule();
    window.addEventListener('resize', queueWidth);
    stopTracking = store.trackWindow(previous, function (point) {
      if (!position) trace('quick-window-position', point.x + ',' + point.y);
      position = point;
      rememberPosition();
    }, function (event, detail) { trace('quick-window-' + event, detail); });
  }
  function fit() {
    pending = false;
    if (stopped || waitingForSize || !window.innerWidth || !window.innerHeight) return;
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
    var width = window.innerWidth > screen.availWidth ? Math.min(440, screen.availWidth) : window.innerWidth;
    if (Number.isInteger(initialWidth) && initialWidth >= 300 && initialWidth <= screen.availWidth) width = initialWidth;
    initialWidth = null;
    if (Math.abs(height - window.innerHeight) > 1 || width !== window.innerWidth) {
      trace('quick-window-fit', 'targetHeight=' + height);
      cep.resizeContent(width, height);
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
  window.addEventListener('resize', initialSize);
  initialSize();
}());
