(function () {
  'use strict';
  var cep = window.__adobe_cep__;
  if (!cep || cep.getExtensionId() !== 'com.frameshelf.ae.compact') return;

  var named = document.getElementById('named');
  var history = document.getElementById('history');
  var dialog = document.getElementById('dialog');
  var chrome = Array.from(document.querySelectorAll('.toolbar,.tabs,.banner,#notice,.progress-track'));
  var expanded = false;
  var expandedHeight = 480;
  var pending = false;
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
    if (height !== window.innerHeight) cep.resizeContent(window.innerWidth, height);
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
  var sizes = new ResizeObserver(schedule);
  chrome.forEach(function (el) { sizes.observe(el); });
  schedule();
}());
