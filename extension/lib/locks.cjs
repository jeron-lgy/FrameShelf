'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function live(pid) {
  try { process.kill(pid, 0); return true; }
  catch (error) { return error.code !== 'ESRCH'; }
}

function remove(file) {
  try { fs.unlinkSync(file); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

function createLocks(root) {
  const markers = path.join(root, 'lock-owners');
  fs.mkdirSync(markers, { recursive: true });
  const legacyChecks = new Map();

  // Older builds wrote directly into the shared file. Without a readable PID,
  // wait until all AE instances that could have created it have exited.
  function possibleLegacyOwner(file, modified) {
    const cached = legacyChecks.get(file);
    if (cached && cached.modified === modified && Date.now() < cached.expires) return cached.busy;
    let busy = true;
    if (process.platform === 'win32') {
      const command = "$ErrorActionPreference='Stop'; $p=@(Get-Process | Where-Object ProcessName -eq 'AfterFX'); foreach ($a in $p) { if (!$a.StartTime) { throw 'unknown start time' }; [DateTimeOffset]::new($a.StartTime).ToUnixTimeMilliseconds() }";
      try {
        const shell = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
        const times = require('child_process').execFileSync(shell, ['-NoProfile', '-NonInteractive', '-Command', command], { windowsHide: true, encoding: 'utf8', timeout: 3000 }).trim();
        busy = times !== '' && times.split(/\s+/).some(value => !/^\d+$/.test(value) || Number(value) <= modified + 1);
      } catch (_) { /* Unknown ownership stays protected. */ }
    }
    legacyChecks.set(file, { modified, busy, expires: busy ? Date.now() + 30000 : Infinity });
    return busy;
  }

  function sharedBusy(file) {
    let data;
    try { data = fs.readFileSync(file, 'utf8'); }
    catch (error) { if (error.code === 'ENOENT') return false; throw error; }
    let pid;
    try { pid = JSON.parse(data).pid; } catch (_) { /* Possibly interrupted JSON. */ }
    if (!Number.isInteger(pid)) {
      const match = /"pid"\s*:\s*(\d+)\s*[,}]/.exec(data);
      if (match) pid = Number(match[1]);
    }
    if (Number.isInteger(pid) && pid > 0 && pid <= 2147483647) return live(pid);
    try { return possibleLegacyOwner(file, fs.statSync(file).mtimeMs); }
    catch (error) { if (error.code === 'ENOENT') return false; throw error; }
  }

  function sameFile(left, right) {
    try {
      const a = fs.statSync(left, { bigint: true }), b = fs.statSync(right, { bigint: true });
      return a.ino !== 0n && a.dev === b.dev && a.ino === b.ino;
    } catch (error) { if (error.code === 'ENOENT') return false; throw error; }
  }

  function inspect(name, file, mine) {
    let abandoned = false;
    const stale = [];
    const prefix = name + '-';
    for (const entry of fs.readdirSync(markers)) {
      if (entry === mine || !entry.startsWith(prefix)) continue;
      const match = /^(\d+)-[0-9a-f]{24}$/.exec(entry.slice(prefix.length));
      if (!match || live(Number(match[1]))) return { busy: true, stale: [] };
      const marker = path.join(markers, entry);
      abandoned = abandoned || sameFile(marker, file);
      stale.push(marker);
    }
    const existed = fs.existsSync(file);
    return { busy: existed && !abandoned && sharedBusy(file), existed, stale };
  }

  function activeLock(name) {
    return inspect(name, path.join(root, name + '.lock')).busy;
  }

  function acquireLock(name) {
    const token = crypto.randomBytes(12).toString('hex');
    const entry = name + '-' + process.pid + '-' + token;
    const marker = path.join(markers, entry), file = path.join(root, name + '.lock');
    const busy = () => new Error(name === 'render' ? '另一个 Frame Shelf 窗口正在渲染，请等待完成。' : '另一窗口正在保存，请稍后重试。');
    // The unique filename identifies a live contender even before its first byte is written.
    const fd = fs.openSync(marker, 'wx');
    try {
      try { fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, token })); }
      finally { fs.closeSync(fd); }
      const status = inspect(name, file, entry);
      if (status.busy) throw busy();
      if (status.existed) remove(file);
      status.stale.forEach(remove);
      // Publish the complete legacy-compatible record without replacing any winner.
      try { fs.linkSync(marker, file); }
      catch (error) { if (error.code === 'EEXIST') throw busy(); throw error; }
    } catch (error) { remove(marker); throw error; }
    let released = false;
    return function release() {
      if (released) return;
      if (sameFile(marker, file)) remove(file);
      remove(marker);
      released = true;
    };
  }
  return { activeLock, acquireLock };
}
module.exports = { createLocks };
