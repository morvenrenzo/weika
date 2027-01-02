// Electron 主进程：内置静态服务 + WebHID 自动授权 + 系统托盘电量 + 托盘快捷开关灯 + 权威输入统计 + 开机自启
const { app, BrowserWindow, Tray, Menu, nativeImage, nativeTheme, session, ipcMain, shell, protocol, powerMonitor } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { InputStatsStore } = require('./input-stats-store.cjs');
const {
  isProcessElevated,
  queryWinStartupTask,
  registerWinStartupTask,
  removeWinStartupTask,
  launchElevatedExe,
} = require('./windows-autostart.cjs');

const APP_ORIGIN = 'app://weikav'; // 固定源：localStorage / IndexedDB 按 origin 隔离，origin 固定才能持久保存设置

// 自定义协议必须在 app ready 前注册特权（standard + secure 才能承载 WebHID 等需要安全上下文的 API）
protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
]);

const APP_ROOT = app.getAppPath();
const APP_DIR = path.join(APP_ROOT, 'app');
const ICON_ICO = path.join(APP_ROOT, 'build', 'icon.ico');
const TRAY_PNG = path.join(APP_ROOT, 'build', 'tray.png');
const DEMO = process.argv.includes('--demo');
const AUTOSTART_ARG = '--autostart';
const MINIMIZED_ARG = '--minimized';
const DEBUG_DIR = process.env.WEIKAV_DEBUG_DIR || '';
const CUSTOM_TITLEBAR = process.platform === 'win32';
const TITLEBAR_HEIGHT = 40;
const DEFAULT_TITLEBAR_THEME = { color: '#080a10', symbolColor: '#e8ecf6' };

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
};

/* ---------- 内置静态服务（固定源 app://weikav/，端口不再随机、localStorage 可持久） ---------- */
function registerAppProtocol(root) {
  protocol.handle('app', (request) => {
    try {
      const url = new URL(request.url);
      if (url.host !== 'weikav') return new Response('Forbidden', { status: 403 });
      let rel = decodeURIComponent(url.pathname);
      if (rel === '/' || rel === '') rel = '/index.html';
      const filePath = path.join(root, path.normalize(rel));
      if (!filePath.startsWith(root)) return new Response('Forbidden', { status: 403 });
      if (!fs.statSync(filePath).isFile()) return new Response('404 Not Found', { status: 404 });
      const ext = path.extname(filePath).toLowerCase();
      return new Response(fs.readFileSync(filePath), {
        headers: {
          'Content-Type': MIME[ext] || 'application/octet-stream',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        },
      });
    } catch {
      return new Response('404 Not Found', { status: 404 });
    }
  });
}

/* ---------- 旧设置迁移（1.3.6 及以前：随机端口导致每次 origin 变化，设置写在旧 origin 里） ----------
   从 leveldb 原始文件尽力恢复最后一次运行的 settings / inputStats，交给 preload 注入页面后立即落盘到新 origin。
   .log 通常是明文可直扫；.ldb 数据块是 snappy 压缩的，需先解压（内嵌 snappyjs 解压器，MIT）。 */
const { SnappyDecompressor } = require('./vendor/snappy-decompressor.cjs');

function snappyUncompress(raw) {
  const dec = new SnappyDecompressor(new Uint8Array(raw));
  const len = dec.readUncompressedLength();
  if (len === -1) throw new Error('bad snappy length');
  const out = Buffer.alloc(len);
  if (!dec.uncompressToBuffer(out)) throw new Error('bad snappy stream');
  return out;
}

function ldbReadVarint(b, p) {
  let r = 0, shift = 0;
  while (true) { const x = b[p++]; r |= (x & 0x7f) << shift; if (!(x & 0x80)) break; shift += 7; if (shift > 35) break; }
  return [r >>> 0, p];
}

function ldbBlockEntries(block) {
  if (block.length < 4) return [];
  const nRest = block[block.length - 4] | (block[block.length - 3] << 8) | (block[block.length - 2] << 16) | (block[block.length - 1] << 24);
  const dataEnd = block.length - 4 - nRest * 4;
  if (dataEnd <= 0) return [];
  const entries = [];
  let p = 0, key = Buffer.alloc(0);
  while (p < dataEnd) {
    let sh, ns, vl;
    [sh, p] = ldbReadVarint(block, p);
    [ns, p] = ldbReadVarint(block, p);
    [vl, p] = ldbReadVarint(block, p);
    if (p + ns + vl > dataEnd) break;
    const nk = Buffer.concat([key.subarray(0, sh), block.subarray(p, p + ns)]);
    p += ns;
    const val = block.subarray(p, p + vl);
    p += vl;
    key = nk;
    entries.push({ key: key.toString('latin1'), val });
  }
  return entries;
}

function ldbReadBlock(file, handle) {
  const [off, p1] = ldbReadVarint(handle, 0);
  const [size] = ldbReadVarint(handle, p1);
  if (off + size + 5 > file.length) return null;
  const raw = file.subarray(off, off + size);
  const type = file[off + size];
  if (type === 0) return raw;
  if (type === 1) { try { return snappyUncompress(raw); } catch { return null; } }
  return null;
}

function extractLegacyStorage() {
  const out = { settings: null, inputStats: null };
  const valid = (o, minKeys) => o && typeof o === 'object' && !Array.isArray(o) && Object.keys(o).length >= minKeys;
  try {
    const dir = path.join(app.getPath('userData'), 'Local Storage', 'leveldb');
    if (!fs.existsSync(dir)) return out;
    const hits = { settings: [], inputStats: [] };
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.log') || x.endsWith('.ldb'))) {
      let file;
      try { file = fs.readFileSync(path.join(dir, f)); } catch { continue; }
      if (f.endsWith('.log')) {
        scanLegacyValues(file, hits);
        continue;
      }
      // .ldb：footer → index → 数据块逐个解压后扫描
      const foot = file.subarray(file.length - 48);
      const [, m1] = ldbReadVarint(foot, 0);
      const [, m2] = ldbReadVarint(foot, m1);
      const [, m3] = ldbReadVarint(foot, m2);
      const [, m4] = ldbReadVarint(foot, m3);
      const index = ldbReadBlock(file, foot.subarray(m2, m4));
      if (!index) continue;
      for (const e of ldbBlockEntries(index)) {
        const block = ldbReadBlock(file, e.val);
        if (block) scanLegacyValues(block, hits);
      }
    }
    // 取序列号最大（最后一次写入）的有效条目
    const pickLatest = (arr) => arr.slice().sort((a, b) => b.seq - a.seq)[0]?.obj || null;
    out.settings = pickLatest(hits.settings.filter((h) => valid(h.obj, 2)));
    out.inputStats = pickLatest(hits.inputStats.filter((h) => valid(h.obj, 1) && h.obj.v === 1 && h.obj.days && typeof h.obj.days === 'object'));
  } catch { /* 迁移失败不阻塞启动 */ }
  return out;
}

/** 在（可能解压后的）leveldb 字节里找 localStorage key 名，其后紧跟 [内部键 8 字节序列号尾] + JSON 值 */
function scanLegacyValues(buf, sink) {
  for (const keyName of ['weikav-local.settings.v1', 'weikav-local.inputStats.v1']) {
    const needle = Buffer.from(keyName, 'latin1');
    let idx = 0;
    while ((idx = buf.indexOf(needle, idx)) !== -1) {
      idx += needle.length;
      // 内部键尾 8 字节 = [type][seq 小端]，seq 越大写入越晚
      let seq = 0;
      if (buf.length >= idx + 8) {
        try { seq = Number(buf.readBigUInt64LE(idx) >> 8n); } catch { seq = 0; }
      }
      const window = buf.subarray(idx + 8, Math.min(buf.length, idx + 8 + 32768));
      const text = window.toString('latin1');
      const parsed = parseBalancedJson(text);
      if (parsed) sink[keyName.includes('settings') ? 'settings' : 'inputStats'].push({ seq, obj: parsed });
    }
  }
}

/** 从文本开头向后找配平的 "{...}" 并解析（容忍 JSON 前后的垃圾字节） */
function parseBalancedJson(text) {
  const start = text.indexOf('{');
  if (start === -1) return null;
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) {
        try { return JSON.parse(text.slice(start, i + 1)); } catch { return null; }
      }
    }
  }
  return null;
}

/* ---------- 全局状态 ---------- */
let mainWindow = null;
let tray = null;
let legacyStorage = { settings: null, inputStats: null };
let quitting = false;
let trayPngBytes = 0;
let lastTooltip = '';
let menuSignature = '';
let debugTimer = null;
let titlebarTheme = { source: 'dark', resolved: 'dark', ...DEFAULT_TITLEBAR_THEME };

const state = {
  connected: false,
  percent: null,
  charging: false,
  model: '',
  demo: false,
  paused: false,
  nextIn: null,
  lightOn: null,
  intervalSec: 0,
};

/* ---------- 托盘文案 ---------- */
function batteryText() {
  if (!state.connected) return '未连接键盘';
  if (state.percent === null || state.percent === undefined) return '电量读取中…';
  return `电量 ${state.percent}%${state.charging ? ' · 充电中' : ' · 电池供电'}`;
}

function tooltipText() {
  if (!state.connected) return 'WEIKAV Local Driver · 未连接键盘\n点击打开主窗口';
  const lines = [`WEIKAV Local Driver · ${state.model || '键盘'}${state.demo ? '（体验模式）' : ''}`, batteryText()];
  if (state.paused) lines.push('自动刷新：已暂停');
  else if (state.nextIn !== null && state.nextIn !== undefined) lines.push(`下次刷新：约 ${state.nextIn} 秒后`);
  return lines.join('\n');
}

function buildMenu() {
  const items = [];
  if (state.connected) {
    // 倒计时只放在 tooltip 里；菜单内容保持稳定，避免每秒重建托盘菜单
    items.push({ label: `${state.model || '键盘'}${state.demo ? '（体验）' : ''} · ${batteryText()}`, enabled: false });
    if (state.paused) items.push({ label: '自动刷新：已暂停', enabled: false });
  } else {
    items.push({ label: '未连接键盘', enabled: false });
  }
  items.push({ type: 'separator' });
  items.push({ label: '显示主窗口', click: () => showWindow() });
  items.push({ label: '立即刷新电量', enabled: state.connected, click: () => sendCommand('refresh-battery') });
  const lightOff = state.lightOn === false;
  items.push({ label: lightOff ? '开启灯光' : '关闭灯光', enabled: state.connected, click: () => sendCommand(lightOff ? 'light-on' : 'light-off') });
  items.push({ type: 'separator' });
  items.push({ label: '退出 WEIKAV Local Driver', click: () => quitApp() });
  return Menu.buildFromTemplate(items);
}

function refreshTray({ image } = {}) {
  if (!tray) return;
  const tip = tooltipText();
  if (tip !== lastTooltip) {
    tray.setToolTip(tip);
    lastTooltip = tip;
  }
  if (image) tray.setImage(image);
  // 只有会影响菜单内容的字段变化时才重建菜单，避免每秒刷新闪烁
  const sig = JSON.stringify([state.connected, state.percent, state.charging, state.model, state.demo, state.paused, state.lightOn]);
  if (sig !== menuSignature) {
    menuSignature = sig;
    tray.setContextMenu(buildMenu());
  }
  scheduleDebugDump();
}

function scheduleDebugDump() {
  if (!DEBUG_DIR) return;
  clearTimeout(debugTimer);
  debugTimer = setTimeout(dumpDebug, 80);
}

function dumpDebug() {
  if (!DEBUG_DIR) return;
  try {
    fs.mkdirSync(DEBUG_DIR, { recursive: true });
    fs.writeFileSync(
      path.join(DEBUG_DIR, 'native-state.json'),
      JSON.stringify(
        {
          state,
          tooltip: lastTooltip,
          menu: buildMenu().items.map((i) => ({ label: i.label, enabled: i.enabled, type: i.type || 'normal' })),
          trayPngBytes,
          windowVisible: !!mainWindow && mainWindow.isVisible(),
          titlebarTheme,
          inputStats: {
            enabled: inputHookRunning,
            available: inputHookLoaded ? !inputHookUnavailable : null,
            ignoreKeyRepeat: !!desktopConfig.ignoreKeyRepeat,
            total: inputStatsStore ? inputStatsStore.data.total : 0,
            error: inputHookError,
          },
          autoStart: readAutoStartState(),
          at: Date.now(),
        },
        null,
        2,
      ),
    );
  } catch { /* ignore */ }
}

function sendCommand(cmd) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('native:command', cmd);
  }
}

/* ---------- 标题栏主题（Windows 自定义标题栏 + 原生窗口控件叠加层） ---------- */
function safeColor(value, fallback) {
  if (typeof value !== 'string') return fallback;
  const v = value.trim();
  if (/^#[0-9a-f]{3,8}$/i.test(v)) return v;
  if (/^(rgb|hsl)a?\([\d\s.,%\/-]+\)$/i.test(v)) return v;
  return fallback;
}

function applyTitlebarTheme(payload) {
  if (!payload || typeof payload !== 'object') return;
  const source = payload.source === 'light' || payload.source === 'auto' ? payload.source : 'dark';
  const resolved = payload.dark === false || payload.resolved === 'light' ? 'light' : 'dark';
  const prev = resolved === 'dark' ? DEFAULT_TITLEBAR_THEME : { color: '#f2f4fa', symbolColor: '#161926' };
  const color = safeColor(payload.color, prev.color);
  const symbolColor = safeColor(payload.symbolColor, prev.symbolColor);
  titlebarTheme = { source, resolved, color, symbolColor };
  // 同时影响原生菜单 / 弹窗等 Electron 渲染的界面；跟随系统时交还给系统
  nativeTheme.themeSource = source === 'auto' ? 'system' : source;
  if (mainWindow && !mainWindow.isDestroyed() && CUSTOM_TITLEBAR) {
    try { mainWindow.setBackgroundColor(color); } catch { /* ignore */ }
    try {
      mainWindow.setTitleBarOverlay({ color, symbolColor, height: TITLEBAR_HEIGHT });
    } catch { /* ignore */ }
  }
  scheduleDebugDump();
}

/* ---------- 桌面壳配置与开机自启（HKCU\...\Run，普通用户权限，无 UAC 弹窗） ---------- */
const DESKTOP_CONFIG_DEFAULTS = {
  autoStart: false,
  startMinimized: true,
  autoStartElevated: false,
  inputStatsEnabled: true,
  ignoreKeyRepeat: true,
  legacyStatsMigrated: false,
};
let desktopConfig = { ...DESKTOP_CONFIG_DEFAULTS };

function desktopConfigPath() {
  return path.join(app.getPath('userData'), 'desktop-config.json');
}

function loadDesktopConfig() {
  try {
    const p = desktopConfigPath();
    if (!fs.existsSync(p)) return { ...DESKTOP_CONFIG_DEFAULTS };
    const raw = JSON.parse(fs.readFileSync(p, 'utf8'));
    if (!raw || typeof raw !== 'object') return { ...DESKTOP_CONFIG_DEFAULTS };
    return {
      autoStart: !!raw.autoStart,
      startMinimized: raw.startMinimized !== false,
      autoStartElevated: !!raw.autoStartElevated,
      inputStatsEnabled: raw.inputStatsEnabled !== false,
      ignoreKeyRepeat: raw.ignoreKeyRepeat !== false,
      legacyStatsMigrated: !!raw.legacyStatsMigrated,
    };
  } catch {
    return { ...DESKTOP_CONFIG_DEFAULTS };
  }
}

function saveDesktopConfig() {
  try {
    const p = desktopConfigPath();
    fs.mkdirSync(path.dirname(p), { recursive: true });
    const tmp = `${p}.${process.pid}.tmp`;
    const body = JSON.stringify(desktopConfig, null, 2);
    fs.writeFileSync(tmp, body, 'utf8');
    try { fs.renameSync(tmp, p); } catch { fs.writeFileSync(p, body, 'utf8'); try { fs.unlinkSync(tmp); } catch { /* ignore */ } }
  } catch (err) {
    console.warn('[desktop-config] 保存失败：', err?.message || err);
  }
}

function getLoginArgs(startMinimized) {
  const args = app.isPackaged ? [] : [APP_ROOT];
  args.push(AUTOSTART_ARG);
  if (startMinimized) args.push(MINIMIZED_ARG);
  return args;
}

function isAutoStartSupported() {
  return process.platform === 'win32' || process.platform === 'darwin';
}

function clearRegistryLoginItem() {
  try {
    app.setLoginItemSettings({ openAtLogin: false, path: process.execPath, args: getLoginArgs(true) });
    app.setLoginItemSettings({ openAtLogin: false, path: process.execPath, args: getLoginArgs(false) });
    app.setLoginItemSettings({ openAtLogin: false, path: process.execPath, args: [] });
  } catch { /* ignore */ }
}

function readAutoStartState() {
  const supported = isAutoStartSupported();
  const runningElevated = isProcessElevated();
  if (!supported) {
    return {
      supported: false,
      enabled: false,
      startMinimized: desktopConfig.startMinimized,
      elevated: false,
      runningElevated,
      mode: 'none',
      packaged: app.isPackaged,
    };
  }
  let enabled = !!desktopConfig.autoStart;
  let elevated = !!desktopConfig.autoStartElevated;
  let mode = 'registry';
  let pathMatches = true;
  if (process.platform === 'win32') {
    const task = queryWinStartupTask();
    if (task && task.exists) {
      enabled = !!task.enabled;
      elevated = !!task.elevated;
      mode = 'task';
      pathMatches = task.path.toLowerCase() === process.execPath.toLowerCase();
    } else {
      elevated = false;
      try {
        const args = getLoginArgs(desktopConfig.startMinimized);
        const info = app.getLoginItemSettings({ path: process.execPath, args });
        if (typeof info?.openAtLogin === 'boolean') {
          enabled = info.openAtLogin && info.executableWillLaunchAtLogin !== false;
        }
      } catch { /* ignore */ }
    }
  } else {
    elevated = false;
    try {
      const args = getLoginArgs(desktopConfig.startMinimized);
      const info = app.getLoginItemSettings({ path: process.execPath, args });
      if (typeof info?.openAtLogin === 'boolean') {
        enabled = info.openAtLogin && info.executableWillLaunchAtLogin !== false;
      }
    } catch { /* ignore */ }
  }
  return {
    supported: true,
    enabled,
    startMinimized: !!desktopConfig.startMinimized,
    elevated,
    runningElevated,
    pathMatches,
    mode,
    packaged: app.isPackaged,
    execPath: process.execPath,
  };
}

function applyAutoStart(payload = {}) {
  const supported = isAutoStartSupported();
  const prevConfig = { ...desktopConfig };
  if (typeof payload.startMinimized === 'boolean') {
    desktopConfig.startMinimized = payload.startMinimized;
  }
  if (typeof payload.elevated === 'boolean') {
    desktopConfig.autoStartElevated = payload.elevated;
    // 用户开启「管理员权限开机自启」时自动连带启用开机自启
    if (payload.elevated && payload.enabled === undefined) {
      desktopConfig.autoStart = true;
    }
  }
  if (typeof payload.enabled === 'boolean') {
    desktopConfig.autoStart = payload.enabled;
    if (!payload.enabled) desktopConfig.autoStartElevated = false;
  }
  if (!supported) {
    saveDesktopConfig();
    return readAutoStartState();
  }
  let opResult = { ok: true };
  try {
    const args = getLoginArgs(desktopConfig.startMinimized);
    if (desktopConfig.autoStart) {
      if (process.platform === 'win32') {
        const res = registerWinStartupTask({
          exePath: process.execPath,
          args,
          elevated: !!desktopConfig.autoStartElevated,
          allowUac: true,
        });
        opResult = res;
        if (res.ok) {
          clearRegistryLoginItem();
        } else if (!desktopConfig.autoStartElevated) {
          app.setLoginItemSettings({ openAtLogin: true, path: process.execPath, args });
          opResult = { ok: true };
        } else {
          // 管理员授权被取消或失败：回滚配置保持真实系统状态
          desktopConfig = prevConfig;
        }
      } else {
        app.setLoginItemSettings({ openAtLogin: true, path: process.execPath, args });
      }
    } else {
      if (process.platform === 'win32') {
        const res = removeWinStartupTask({ allowUac: true });
        opResult = res;
        if (!res.ok) {
          desktopConfig = prevConfig;
        }
      }
      if (opResult.ok) clearRegistryLoginItem();
    }
  } catch (err) {
    opResult = { ok: false, error: err?.message || String(err) };
    desktopConfig = prevConfig;
    console.warn('[autostart] 设置开机自启失败：', err?.message || err);
  }
  saveDesktopConfig();
  scheduleDebugDump();
  return { ...readAutoStartState(), ok: opResult.ok !== false, cancelled: !!opResult.cancelled, error: opResult.error || '' };
}

function syncAutoStartOnBoot() {
  if (!isAutoStartSupported() || !desktopConfig.autoStart) return;
  try {
    if (process.platform === 'win32') {
      const task = queryWinStartupTask();
      const wantArgs = getLoginArgs(desktopConfig.startMinimized);
      const wantArgStr = wantArgs.map((a) => (/\s/.test(String(a)) ? `"${String(a).replace(/"/g, '\\"')}"` : String(a))).join(' ');
      if (task && task.exists) {
        if (!task.enabled) {
          desktopConfig.autoStart = false;
          desktopConfig.autoStartElevated = false;
          saveDesktopConfig();
          return;
        }
        desktopConfig.autoStartElevated = !!task.elevated;
        saveDesktopConfig();
        // 仅在不需要弹出意外 UAC（普通任务，或当前已是管理员进程）时自动刷新版本路径
        const canSilentlyUpdate = !task.elevated || isProcessElevated();
        if (canSilentlyUpdate && (task.path.toLowerCase() !== process.execPath.toLowerCase() || task.args !== wantArgStr)) {
          const res = registerWinStartupTask({ exePath: process.execPath, args: wantArgs, elevated: !!task.elevated, allowUac: false });
          if (res.ok) clearRegistryLoginItem();
        }
        return;
      }
      const rawInfo = app.getLoginItemSettings({ path: process.execPath, args: wantArgs });
      if (rawInfo?.openAtLogin && rawInfo?.executableWillLaunchAtLogin === false) {
        desktopConfig.autoStart = false;
        saveDesktopConfig();
        return;
      }
      const res = registerWinStartupTask({ exePath: process.execPath, args: wantArgs, elevated: false, allowUac: false });
      if (res.ok) clearRegistryLoginItem();
      else app.setLoginItemSettings({ openAtLogin: true, path: process.execPath, args: wantArgs });
      return;
    }
    const current = readAutoStartState();
    if (!current.enabled) {
      app.setLoginItemSettings({
        openAtLogin: true,
        path: process.execPath,
        args: getLoginArgs(desktopConfig.startMinimized),
      });
    }
  } catch { /* ignore */ }
}

function relaunchAsAdmin() {
  if (process.platform !== 'win32') return { ok: false, error: '仅 Windows 支持管理员权限重启' };
  if (isProcessElevated()) return { ok: true, alreadyElevated: true };
  // 先同步落盘所有输入统计，确保零丢失
  inputStatsStore?.flushSync();
  stopInputHook();
  app.releaseSingleInstanceLock();
  const args = app.isPackaged ? [] : [APP_ROOT];
  if (DEMO) args.push('--demo');
  const res = launchElevatedExe(process.execPath, args);
  if (res.ok) {
    quitting = true;
    setTimeout(() => app.quit(), 120);
    return { ok: true };
  }
  // 用户取消 UAC：恢复单实例锁与键盘统计钩子
  app.requestSingleInstanceLock();
  if (desktopConfig.inputStatsEnabled) setInputStatsEnabled(true);
  return res;
}

/* ---------- 输入统计（主进程权威引擎：只计数不记录按键，长按连发去重 + 原子落盘 + 休眠自恢复） ---------- */
let inputStatsStore = null;
let inputHook = null;
let inputHookLoaded = false;
let inputHookRunning = false;
let inputHookUnavailable = false;
let inputHookError = '';

function sendToRenderer(channel, payload) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  try { mainWindow.webContents.send(channel, payload); } catch { /* ignore */ }
}

function getInputPayload() {
  return {
    data: inputStatsStore ? inputStatsStore.snapshot() : { v: 1, total: 0, days: {} },
    enabled: !!desktopConfig.inputStatsEnabled,
    ignoreKeyRepeat: !!desktopConfig.ignoreKeyRepeat,
    available: inputHookLoaded ? !inputHookUnavailable : null,
    running: inputHookRunning,
    elevated: isProcessElevated(),
    error: inputHookError,
  };
}

function broadcastInputSync() {
  sendToRenderer('native:input-sync', getInputPayload());
  scheduleDebugDump();
}

function loadInputHook() {
  if (inputHookLoaded) return inputHook;
  inputHookLoaded = true;
  try {
    // 原生模块按需加载：未被安全软件允许或平台不支持时，渲染层会回退为页面内计数
    const mod = require('uiohook-napi');
    const hook = mod?.uIOhook;
    if (!hook || typeof hook.start !== 'function') throw new Error('uiohook-napi 模块不可用');
    hook.on('keydown', (e) => {
      if (!inputHookRunning || !inputStatsStore) return;
      inputStatsStore.recordKeyDown(e);
    });
    hook.on('keyup', (e) => {
      if (!inputStatsStore) return;
      inputStatsStore.recordKeyUp(e);
    });
    inputHook = hook;
    inputHookUnavailable = false;
    inputHookError = '';
  } catch (err) {
    inputHook = null;
    inputHookUnavailable = true;
    inputHookError = err?.message || String(err);
    console.warn('[input-stats] 全局键盘监听不可用：', inputHookError);
  }
  return inputHook;
}

function setInputStatsEnabled(enabled) {
  const on = !!enabled;
  desktopConfig.inputStatsEnabled = on;
  saveDesktopConfig();
  if (!on) {
    inputHookRunning = false;
    inputStatsStore?.clearPressedKeys();
    inputStatsStore?.flushSync();
    if (inputHook) {
      try { inputHook.stop(); } catch { /* ignore */ }
    }
    sendToRenderer('native:input-status', { enabled: false, available: inputHookLoaded ? !inputHookUnavailable : false });
    broadcastInputSync();
    return getInputPayload();
  }
  const hook = loadInputHook();
  if (!hook) {
    sendToRenderer('native:input-status', { enabled: true, available: false, error: inputHookError });
    broadcastInputSync();
    return getInputPayload();
  }
  if (!inputHookRunning) {
    try {
      inputStatsStore?.clearPressedKeys();
      hook.start();
      inputHookRunning = true;
    } catch (err) {
      inputHookRunning = false;
      inputHookUnavailable = true;
      inputHookError = err?.message || String(err);
      console.warn('[input-stats] 启动全局键盘监听失败：', inputHookError);
      sendToRenderer('native:input-status', { enabled: true, available: false, error: inputHookError });
      broadcastInputSync();
      return getInputPayload();
    }
  }
  sendToRenderer('native:input-status', { enabled: true, available: true });
  broadcastInputSync();
  return getInputPayload();
}

function updateInputConfig(payload = {}) {
  if (typeof payload.ignoreKeyRepeat === 'boolean') {
    desktopConfig.ignoreKeyRepeat = payload.ignoreKeyRepeat;
    inputStatsStore?.setIgnoreKeyRepeat(desktopConfig.ignoreKeyRepeat);
    saveDesktopConfig();
  }
  if (typeof payload.enabled === 'boolean') {
    return setInputStatsEnabled(payload.enabled);
  }
  broadcastInputSync();
  return getInputPayload();
}

function restartInputHookIfRunning() {
  if (!desktopConfig.inputStatsEnabled || !inputHook || inputHookUnavailable) return;
  inputStatsStore?.clearPressedKeys();
  try {
    inputHook.stop();
  } catch { /* ignore */ }
  inputHookRunning = false;
  try {
    inputHook.start();
    inputHookRunning = true;
  } catch (err) {
    inputHookRunning = false;
    inputHookUnavailable = true;
    inputHookError = err?.message || String(err);
    console.warn('[input-stats] 唤醒后重建全局键盘监听失败：', inputHookError);
  }
  broadcastInputSync();
}

function stopInputHook() {
  inputHookRunning = false;
  inputStatsStore?.clearPressedKeys();
  inputStatsStore?.flushSync();
  if (inputHook) {
    try { inputHook.stop(); } catch { /* ignore */ }
  }
}

function setupPowerMonitor() {
  if (!powerMonitor) return;
  powerMonitor.on('suspend', () => {
    inputStatsStore?.clearPressedKeys();
    inputStatsStore?.flushSync();
  });
  powerMonitor.on('shutdown', () => {
    inputStatsStore?.clearPressedKeys();
    inputStatsStore?.flushSync();
  });
  powerMonitor.on('lock-screen', () => {
    inputStatsStore?.clearPressedKeys();
    inputStatsStore?.flushSync();
  });
  powerMonitor.on('resume', () => {
    // 系统休眠唤醒后重建 WH_KEYBOARD_LL 钩子，防止静默脱钩
    setTimeout(() => restartInputHookIfRunning(), 500);
  });
  powerMonitor.on('unlock-screen', () => {
    setTimeout(() => restartInputHookIfRunning(), 300);
  });
}

/* ---------- 窗口 ---------- */
function showWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  // 每次从托盘唤起主窗口时主动推送一次权威统计快照，保证界面展示最新数字
  broadcastInputSync();
}

function hideToTray() {
  if (!mainWindow) return;
  mainWindow.hide();
}

function quitApp() {
  quitting = true;
  app.quit();
}

function createWindow(url, { startHidden = false } = {}) {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 950,
    minWidth: 1040,
    minHeight: 700,
    show: false,
    backgroundColor: '#0b0d13',
    title: 'WEIKAV Local Driver',
    icon: fs.existsSync(ICON_ICO) ? ICON_ICO : undefined,
    autoHideMenuBar: true,
    // Windows：隐藏系统标题栏，改用与应用主题同步的窗口控件叠加层（页面顶栏可拖拽）
    ...(CUSTOM_TITLEBAR
      ? { titleBarStyle: 'hidden', titleBarOverlay: { ...DEFAULT_TITLEBAR_THEME, height: TITLEBAR_HEIGHT } }
      : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
      backgroundThrottling: false, // 隐藏到托盘后仍按设定间隔轮询电量
    },
  });
  Menu.setApplicationMenu(null);

  mainWindow.once('ready-to-show', () => {
    if (!startHidden) mainWindow.show();
  });
  if (CUSTOM_TITLEBAR) {
    try {
      mainWindow.setTitleBarOverlay({ color: titlebarTheme.color, symbolColor: titlebarTheme.symbolColor, height: TITLEBAR_HEIGHT });
    } catch { /* ignore */ }
    // 屏蔽自定义标题栏拖拽区右键触发的 Windows 原生系统菜单（移动 / 大小 / 最小化等）
    try {
      const WM_INITMENU = 0x0116;
      mainWindow.hookWindowMessage(WM_INITMENU, () => {
        if (!mainWindow || mainWindow.isDestroyed()) return;
        mainWindow.setEnabled(false);
        mainWindow.setEnabled(true);
      });
    } catch { /* ignore */ }
  }
  mainWindow.on('close', (e) => {
    if (!quitting) {
      e.preventDefault();
      hideToTray();
    }
  });
  mainWindow.on('closed', () => { mainWindow = null; });

  // 仅允许本应用窗口内导航；外部链接用系统浏览器打开
  mainWindow.webContents.setWindowOpenHandler(({ url: target }) => {
    if (/^https?:/i.test(target) && !target.startsWith(APP_ORIGIN)) shell.openExternal(target).catch(() => {});
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (e, target) => {
    if (!target.startsWith(APP_ORIGIN)) e.preventDefault();
  });

  // F5 / Ctrl+R 重新加载，F12 开发者工具
  mainWindow.webContents.on('before-input-event', (e, input) => {
    if (input.type !== 'keyDown') return;
    if (input.key === 'F5' || (input.control && input.key.toLowerCase() === 'r')) {
      mainWindow.webContents.reload();
      e.preventDefault();
    } else if (input.key === 'F12') {
      mainWindow.webContents.toggleDevTools();
      e.preventDefault();
    }
  });

  mainWindow.loadURL(url);
}

/* ---------- 托盘 ---------- */
function createTray() {
  const img = fs.existsSync(TRAY_PNG) ? nativeImage.createFromPath(TRAY_PNG) : nativeImage.createEmpty();
  tray = new Tray(img);
  tray.setToolTip(tooltipText());
  lastTooltip = tooltipText();
  tray.setContextMenu(buildMenu());
  tray.on('click', () => {
    if (mainWindow && mainWindow.isVisible() && mainWindow.isFocused()) mainWindow.hide();
    else showWindow();
  });
  tray.on('double-click', () => showWindow());
}

/* ---------- WebHID 授权（Electron 没有浏览器弹窗，直接选择维咖键盘） ---------- */
function setupHidPermission() {
  const ses = session.defaultSession;
  ses.setPermissionCheckHandler((_wc, permission) => permission === 'hid');
  ses.setPermissionRequestHandler((_wc, permission, cb) => cb(permission === 'hid'));
  ses.setDevicePermissionHandler((details) => details.deviceType === 'hid');
  ses.on('select-hid-device', (event, details, callback) => {
    event.preventDefault();
    const list = details.deviceList || [];
    const isWeikav = (d) => Number(d.vendorId) === 0x0c45 || String(d.vendorId).toLowerCase() === '0c45';
    const pick = list.find(isWeikav) || list[0];
    callback(pick ? pick.deviceId : '');
  });
  ses.on('hid-device-added', (_event, _details, callback) => {
    if (typeof callback === 'function') callback();
  });
}

/* ---------- IPC ---------- */
function setupIpc() {
  ipcMain.on('native:theme', (_e, payload) => {
    applyTitlebarTheme(payload);
  });

  ipcMain.on('native:state', (_e, payload) => {
    if (!payload || typeof payload !== 'object') return;
    for (const k of Object.keys(state)) {
      if (k in payload) state[k] = payload[k];
    }
    refreshTray();
  });

  ipcMain.on('native:tray-image', (_e, dataUrl) => {
    if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/png;base64,')) return;
    try {
      const buf = Buffer.from(dataUrl.slice('data:image/png;base64,'.length), 'base64');
      const img = nativeImage.createFromBuffer(buf);
      if (img.isEmpty()) return;
      trayPngBytes = buf.length;
      refreshTray({ image: img });
      if (DEBUG_DIR) {
        try {
          fs.mkdirSync(DEBUG_DIR, { recursive: true });
          fs.writeFileSync(path.join(DEBUG_DIR, 'tray-icon.png'), buf);
        } catch { /* ignore */ }
      }
    } catch { /* ignore */ }
  });

  ipcMain.on('native:window', (_e, action) => {
    if (action === 'hide') hideToTray();
    else if (action === 'show') showWindow();
  });

  ipcMain.on('input-stats:enabled', (_e, enabled) => {
    setInputStatsEnabled(!!enabled);
  });

  ipcMain.handle('input-stats:get', () => getInputPayload());
  ipcMain.handle('input-stats:set-config', (_e, payload) => updateInputConfig(payload));
  ipcMain.handle('input-stats:reset', () => {
    desktopConfig.legacyStatsMigrated = true;
    saveDesktopConfig();
    inputStatsStore?.reset();
    return getInputPayload();
  });
  ipcMain.handle('input-stats:merge-legacy', (_e, raw) => {
    if (!desktopConfig.legacyStatsMigrated) {
      inputStatsStore?.mergeLegacy(raw);
      desktopConfig.legacyStatsMigrated = true;
      saveDesktopConfig();
    }
    return getInputPayload();
  });

  ipcMain.handle('native:autostart-get', () => readAutoStartState());
  ipcMain.handle('native:autostart-set', (_e, payload) => applyAutoStart(payload));
  ipcMain.handle('native:relaunch-admin', () => relaunchAsAdmin());

  // 渲染层首次读取设置时同步取走旧 origin 残留的设置与输入统计（一次性迁移）
  ipcMain.on('native:legacy-storage', (e) => {
    e.returnValue = desktopConfig.legacyStatsMigrated
      ? { settings: legacyStorage.settings, inputStats: null }
      : legacyStorage;
  });
}

/* ---------- 生命周期 ---------- */
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => showWindow());

  app.whenReady().then(async () => {
    desktopConfig = loadDesktopConfig();
    syncAutoStartOnBoot();

    setupHidPermission();
    setupIpc();
    setupPowerMonitor();
    legacyStorage = extractLegacyStorage();

    // 在窗口加载前即初始化权威输入统计并启动全局钩子，消除开机早期漏计
    const statsFile = path.join(app.getPath('userData'), 'input-stats.json');
    const hadStatsFile = fs.existsSync(statsFile);
    inputStatsStore = new InputStatsStore({
      filePath: statsFile,
      ignoreKeyRepeat: desktopConfig.ignoreKeyRepeat,
      onChange: () => broadcastInputSync(),
    });
    if (!desktopConfig.legacyStatsMigrated && !hadStatsFile && legacyStorage.inputStats) {
      inputStatsStore.mergeLegacy(legacyStorage.inputStats);
      desktopConfig.legacyStatsMigrated = true;
      saveDesktopConfig();
    } else if (hadStatsFile && !desktopConfig.legacyStatsMigrated) {
      desktopConfig.legacyStatsMigrated = true;
      saveDesktopConfig();
    }
    if (desktopConfig.inputStatsEnabled) {
      setInputStatsEnabled(true);
      // 开机自启兜底：登录后 5 秒若尚未收到任何按键，自动轻量重建一次键盘钩子，防止登录切换桌面期间空挂
      if (process.argv.includes(AUTOSTART_ARG)) {
        const bootTotal = inputStatsStore.data.total;
        setTimeout(() => {
          if (desktopConfig.inputStatsEnabled && inputHookRunning && inputStatsStore && inputStatsStore.data.total === bootTotal) {
            restartInputHookIfRunning();
          }
        }, 5000);
      }
    }

    try {
      registerAppProtocol(APP_DIR);
    } catch (err) {
      console.error('[protocol]', err);
      app.quit();
      return;
    }
    const url = DEMO ? `${APP_ORIGIN}/index.html?demo=weikav-nut75-usb` : `${APP_ORIGIN}/index.html`;
    const startHidden = process.argv.includes(MINIMIZED_ARG)
      || (process.argv.includes(AUTOSTART_ARG) && desktopConfig.startMinimized);
    if (DEBUG_DIR) console.log('[weikav] loading', url, { startHidden });
    createWindow(url, { startHidden });
    createTray();
    refreshTray();
  });

  app.on('before-quit', () => {
    quitting = true;
    inputStatsStore?.flushSync();
  });
  app.on('window-all-closed', () => {
    // 托盘常驻：窗口只是隐藏时不退出；真退出走 quitApp()
    if (quitting) app.quit();
  });
  app.on('will-quit', () => {
    stopInputHook();
    inputStatsStore?.dispose();
  });
}
