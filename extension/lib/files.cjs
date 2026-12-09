'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const images = require('./images.cjs');
const core = require('../js/core.js');
function createStore(root) {
  fs.mkdirSync(root, { recursive: true });
  fs.mkdirSync(path.join(root, 'previews'), { recursive: true });
  fs.mkdirSync(path.join(root, 'scratch'), { recursive: true });
  const digest = name => crypto.createHash('sha256').update(name, 'utf8').digest('hex').slice(0, 32);
  const fileFor = name => path.join(root, digest(name) + '.json');
  function activeLock(name) {
    const file = path.join(root, name + '.lock');
    if (!fs.existsSync(file)) return false;
    let owner;
    try { owner = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return true; }
    try { process.kill(owner.pid, 0); return true; }
    catch (e) { if (e.code !== 'ESRCH') return true; }
    // A process which has exited cannot still be rendering or writing this store.
    if (fs.readFileSync(file, 'utf8') === JSON.stringify(owner)) fs.unlinkSync(file);
    return fs.existsSync(file);
  }
  function acquireLock(name) {
    activeLock(name);
    const file = path.join(root, name + '.lock'), token = crypto.randomBytes(12).toString('hex');
    try { fs.writeFileSync(file, JSON.stringify({ pid: process.pid, token }), { flag: 'wx', encoding: 'utf8' }); }
    catch (e) { if (e.code === 'EEXIST') throw new Error(name === 'render' ? '另一个 Frame Shelf 窗口正在渲染，请等待完成。' : '另一窗口正在保存，请稍后重试。'); throw e; }
    return function () { const owner = JSON.parse(fs.readFileSync(file, 'utf8')); if (owner.token !== token) throw new Error('任务锁归属异常。'); fs.unlinkSync(file); };
  }
  function withStateLock(work) { const release = acquireLock('state'); try { return work(); } finally { release(); } }
  function read(name, fallback) {
    const file = fileFor(name);
    if (!fs.existsSync(file)) return fallback;
    try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); }
    catch (error) { throw new Error('记录文件损坏，原文件已保留：' + file); }
  }
  function write(name, value) {
    const file = fileFor(name), temp = file + '.' + crypto.randomBytes(6).toString('hex') + '.tmp';
    const fd = fs.openSync(temp, 'wx');
    try { fs.writeFileSync(fd, JSON.stringify(value, null, 2), 'utf8'); fs.fsyncSync(fd); }
    finally { fs.closeSync(fd); }
    try { fs.renameSync(temp, file); }
    catch (e) { if (fs.existsSync(temp)) fs.unlinkSync(temp); throw e; }
  }
  function stage(outputDirectory) {
    const parent = fs.realpathSync(outputDirectory || path.join(root, 'scratch'));
    if (!fs.statSync(parent).isDirectory()) throw new Error('输出位置不是文件夹。');
    const directory = fs.mkdtempSync(path.join(parent, '.frameshelf-'));
    const token = crypto.randomBytes(12).toString('hex');
    fs.writeFileSync(path.join(directory, 'owner.json'), JSON.stringify({ token, parent }), { encoding: 'utf8', flag: 'wx' });
    return { directory, parent, token };
  }
  function assertStage(job, file) {
    const real = fs.realpathSync(job.directory);
    if (real !== path.resolve(job.directory) || path.dirname(real) !== job.parent || !path.basename(real).startsWith('.frameshelf-')) throw new Error('临时目录归属不符。');
    const owner = JSON.parse(fs.readFileSync(path.join(real, 'owner.json'), 'utf8'));
    if (owner.token !== job.token || owner.parent !== job.parent) throw new Error('临时目录标识不符。');
    if (file && (path.dirname(fs.realpathSync(file)) !== real || fs.lstatSync(file).isSymbolicLink())) throw new Error('输出文件不在本次临时目录内。');
    return real;
  }
  function renderDirectory(job) {
    assertStage(job);
    if (process.platform !== 'win32' || !/[^\x00-\x7f]/.test(job.directory)) return job.directory;
    if (job.alias) return job.alias;
    const candidates = [require('os').tmpdir(), path.join(path.parse(job.directory).root, 'FrameShelfTemp')];
    let failure;
    for (const base of candidates) {
      if (/[^\x00-\x7f]/.test(base)) continue;
      try {
        fs.mkdirSync(base, { recursive: true });
        const container = fs.mkdtempSync(path.join(base, 'frameshelf-'));
        const alias = path.join(container, 'output');
        fs.symlinkSync(job.directory, alias, 'junction');
        if (fs.realpathSync(alias) !== job.directory) throw new Error('目录入口目标校验失败');
        job.alias = alias;
        job.aliasContainer = container;
        logDiagnostic({ event: 'render-path-alias', directory: job.directory, renderDirectory: alias });
        return alias;
      } catch (error) { failure = error; }
    }
    throw new Error('无法创建英文渲染路径入口，请暂用纯英文输出目录。' + (failure ? failure.message : ''));
  }
  function cleanup(job) {
    const real = assertStage(job);
    for (const entry of fs.readdirSync(real, { withFileTypes: true })) if (!entry.isFile()) throw new Error('临时目录中出现意外子目录，已保留供检查。');
    for (const name of fs.readdirSync(real)) fs.unlinkSync(path.join(real, name));
    if (job.alias) {
      if (path.dirname(job.alias) !== job.aliasContainer || path.basename(job.alias) !== 'output' || !fs.lstatSync(job.alias).isSymbolicLink() || fs.realpathSync(job.alias) !== real) throw new Error('渲染目录入口归属不符，已保留。');
      fs.unlinkSync(job.alias);
      fs.rmdirSync(job.aliasContainer);
    }
    fs.rmdirSync(real);
  }
  function publish(job, source, filename, policy) {
    assertStage(job, source);
    if (path.basename(filename) !== filename) throw new Error('最终名称必须是文件名。');
    core.filename(filename, '');
    for (let attempt = 0; attempt < 100; attempt++) {
      const candidate = policy === 'rename' ? core.chooseAvailable(filename, name => fs.existsSync(path.join(job.parent, name))) : filename;
      const target = path.join(job.parent, candidate);
      if (target.length > 240) throw new Error('输出路径过长，请缩短目录或文件名。');
      try {
        fs.linkSync(source, target);
        return { path: target, filename: candidate, bytes: fs.statSync(target).size };
      } catch (error) {
        if (error.code === 'EEXIST' && policy === 'rename') continue;
        if (error.code === 'EEXIST') throw new Error('同名文件已存在：' + candidate);
        throw new Error('无法安全提交输出（' + error.code + '）。请选择支持硬链接的本地 NTFS 目录。原图保留在 ' + source);
      }
    }
    throw new Error('输出名称持续冲突，请更换目录。');
  }
  function availableNames(directory, plan, policy) {
    if (!directory || !fs.statSync(directory).isDirectory()) throw new Error('请选择可用输出目录。');
    const seen = new Set();
    return plan.map(job => {
      const exists = name => seen.has(name.toLowerCase()) || fs.existsSync(path.join(directory, name));
      const filename = policy === 'rename' ? core.chooseAvailable(job.filename, exists) : job.filename;
      if (exists(filename)) throw new Error('已存在同名文件：' + filename);
      seen.add(filename.toLowerCase());
      return Object.assign({}, job, { filename });
    });
  }
  async function waitPreview(job, source, timeoutMs = 60000) {
    assertStage(job);
    if (path.dirname(path.resolve(source)) !== path.resolve(job.directory)) throw new Error('预览文件不在本次临时目录内。');
    const deadline = Date.now() + timeoutMs;
    let previous = '';
    while (Date.now() < deadline) {
      try {
        assertStage(job, source);
        const info = images.inspect(source), stat = fs.statSync(source);
        if (info.kind !== 'PNG') throw new Error('预览不是 PNG。');
        const stamp = stat.size + ':' + stat.mtimeMs;
        if (stamp === previous) return;
        previous = stamp;
      } catch (_) { previous = ''; }
      await new Promise(resolve => setTimeout(resolve, 150));
    }
    throw new Error('等待 AE 预览文件超时；组合已保留，可稍后重试预览。');
  }
  function savePreview(job, source, recordId) {
    assertStage(job, source);
    const info = images.inspect(source);
    if (info.kind !== 'PNG' || (info.bits !== 8 && info.bits !== 16) || Math.max(info.width, info.height) > 1600 || fs.statSync(source).size > 16 * 1024 * 1024) throw new Error('预览图片超出限制：' + info.kind + ' / ' + info.bits + ' 位 / ' + info.width + '×' + info.height + ' / ' + fs.statSync(source).size + ' 字节。');
    const target = path.join(root, 'previews', digest(recordId) + '.png');
    fs.copyFileSync(source, target);
    return target;
  }
  function validateDirectory(value) {
    const directory = String(value || '').trim().replace(/^"(.*)"$/, '$1');
    if (!path.isAbsolute(directory)) throw new Error('请输入完整文件夹路径。');
    if (!fs.existsSync(directory) || !fs.statSync(directory).isDirectory()) throw new Error('文件夹不存在，请检查路径。');
    return path.normalize(directory);
  }
  function logDiagnostic(entry) {
    // Diagnostic failures must never change a completed render into a failed job.
    try {
      const directory = path.join(root, 'logs');
      fs.mkdirSync(directory, { recursive: true });
      const day = new Date().toISOString().slice(0, 10);
      const data = Object.assign({ at: new Date().toISOString(), plugin: '0.20.3', node: process.version, platform: process.platform, windows: require('os').release() }, entry);
      if (entry.directory) data.nodeDirectoryExists = fs.existsSync(entry.directory);
      fs.appendFileSync(path.join(directory, 'render-' + day + '.jsonl'), JSON.stringify(data) + '\n', 'utf8');
    } catch (_) { /* Best-effort diagnostics. */ }
  }
  const sessionCache = new Map();
  function compositionSessions(projectKey) {
    const result = [];
    for (const name of fs.readdirSync(root).sort()) {
      if (!/^[a-f0-9]{32}\.json$/.test(name)) continue;
      const file = path.join(root, name), stat = fs.statSync(file), stamp = stat.mtimeMs + ':' + stat.size;
      let cached = sessionCache.get(name);
      if (!cached || cached.stamp !== stamp) {
        let data;
        try { data = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); }
        catch (_) { throw new Error('记录文件损坏，无法完整汇总工程组合：' + file); }
        cached = { stamp, data }; sessionCache.set(name, cached);
      }
      const data = cached.data;
      if (data && data.projectKey === projectKey && data.compId != null && Array.isArray(data.records) && fileFor(core.sessionKey(projectKey, data.compId)) === file) result.push(JSON.parse(JSON.stringify(data)));
    }
    return result;
  }
  function frameDestination(projectFile, format, now = new Date()) {
    const jpeg = format === 'jpeg';
    if (!projectFile || !path.isAbsolute(projectFile) || !fs.existsSync(projectFile)) throw new Error('请先保存 AE 工程，再保存当前帧。');
    const directory = path.join(path.dirname(projectFile), jpeg ? 'FrameShelf JPG' : 'FrameShelf PNG');
    fs.mkdirSync(directory, { recursive: true });
    const projectName = path.basename(projectFile, path.extname(projectFile));
    const pad = n => String(n).padStart(2, '0');
    const filename = projectName + '_' + pad(now.getDate()) + pad(now.getHours()) + pad(now.getMinutes()) + (jpeg ? '.jpg' : '.png');
    return { directory, filename };
  }
  function imageUrl(file) {
    if (!file || !fs.existsSync(file)) return '';
    const real = fs.realpathSync(file), previewRoot = fs.realpathSync(path.join(root, 'previews'));
    if (path.dirname(real) !== previewRoot || fs.statSync(real).size > 16 * 1024 * 1024) return '';
    return 'data:image/png;base64,' + fs.readFileSync(real).toString('base64');
  }
  async function encodeFrame(stage, file, format) {
    assertStage(stage, file);
    const target = path.join(stage.directory, format === 'jpeg' ? 'frame.jpg' : 'straight.png');
    const exe = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
    await require('util').promisify(require('child_process').execFile)(exe,
      ['-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'encode-frame.ps1')],
      {windowsHide:true, env:Object.assign({}, process.env, {FRAMESHELF_PNG8:format === 'png8' ? '1' : '0', FRAMESHELF_INPUT:file, FRAMESHELF_OUTPUT:target, FRAMESHELF_THUMB:format === 'named' ? path.join(stage.directory, 'slot.png') : ''})});
    return target;
  }
  function readSlotThumbnail(stage) {
    const file = path.join(stage.directory, 'slot.png');
    assertStage(stage, file);
    return 'data:image/png;base64,' + fs.readFileSync(file).toString('base64');
  }
  return { compositionSessions, readSlotThumbnail, encodeFrame, renderDirectory, logDiagnostic, frameDestination, copyPngFile: require('./clipboard.cjs').copyPngFile, root, native: true, read, write, stage, cleanup, publish, availableNames, validateDirectory, waitPreview, savePreview, imageUrl, verify: images.verify,
    normalizeOutput: (job, file, profile) => { assertStage(job, file); return images.normalizeTiffAlpha(file, profile); },
    withStateLock, acquireJob: () => acquireLock('render'), jobActive: () => activeLock('render') };
}
module.exports = { createStore };
