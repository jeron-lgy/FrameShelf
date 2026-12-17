'use strict';
const path = require('path');
const { spawn } = require('child_process');
const { createInterface } = require('readline');

function trackWindow(position, changed, diagnostic) {
  const shell = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const valid = position && [position.x, position.y].every(n => Number.isSafeInteger(n) && Math.abs(n) < 100000);
  const coordinates = valid ? '@' + position.x + ',' + position.y : '@0,0';
  const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File',
    path.join(__dirname, 'restore-window.ps1'), String(process.pid), coordinates, 'Frame Shelf · 分层导出',
    '-Deadline', String(Date.now() + 3000)];
  if (!valid) args.push('-ObserveOnly');
  else if (typeof position.layout === 'string' && /^[-0-9:|]+$/.test(position.layout)) {
    args.push('-Layout', '@' + position.layout);
  }
  let child, lines, retryTimer, stopped = false;
  function launch(retry) {
    if (stopped) return;
    let reported = false;
    function failure(error) {
      if (reported || stopped) return;
      reported = true;
      diagnostic('helper-error', error.message);
      if (retry) retryTimer = setTimeout(() => launch(false), 500);
    }
    try {
      child = spawn(shell, args, { windowsHide: true, cwd: process.env.SystemRoot, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) { failure(error); return; }
    const pid = child.pid;
    child.once('error', failure);
    child.once('spawn', () => diagnostic('helper-start', pid));
    let detail = '';
    child.stderr.on('data', data => { detail = (detail + data).slice(-400); });
    child.once('close', code => {
      if (stopped) return;
      diagnostic('helper-exit', { pid, code });
      if (code) failure(new Error(detail || 'Window helper exited with code ' + code));
    });
    lines = createInterface({ input: child.stdout });
    lines.on('line', line => {
      if (stopped) return;
      if (line.startsWith('event:')) return diagnostic(line.slice(6));
      if (!/^-?\d+,-?\d+,[-0-9:|]+$/.test(line)) return;
      const [x, y, layout] = line.split(',');
      changed({ x: Number(x), y: Number(y), layout });
    });
  }
  launch(true);
  return function stop() {
    if (stopped) return;
    stopped = true;
    clearTimeout(retryTimer);
    if (lines) lines.close();
    if (!child) return;
    if (child.exitCode === null && child.pid && !child.killed) {
      diagnostic('helper-stop', { pid: child.pid, requested: child.kill() });
    }
    child.stdout.destroy();
    child.stderr.destroy();
    child.unref();
  };
}
module.exports = { trackWindow };
