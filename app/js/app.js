// 应用控制器：状态、设备连接、设置持久化、视图路由
import { BatteryManager } from './core/battery-manager.js';
import { KeyboardSession, NOTIFY, activeProfileIndex, maxProfilesOf } from './core/keyboard-session.js';
import { DemoHidDevice } from './core/demo-device.js';
import { createDesktopBridge } from './core/desktop-bridge.js';
import { InputStatsManager } from './core/input-stats.js';
import { initColorwayModal } from './core/colorway-modal.js';
import { colorwaysFor, colorwayById, resolveSkin, colorwayFamily } from './core/colorways.js';
import { cloneMacros, defaultMacroUi } from './core/macro-codec.js';
import { DEVICE_PROFILES } from './data/device-profiles.js';
import { RESERVED_DEVICES } from './data/reserved-devices.js';
import { ICONS, esc, initToast, toast, fmtRemain, fmtRemainShort } from './core/ui.js';
import { DashboardView } from './views/dashboard.js';
import { LightingView } from './views/lighting.js';
import { KeymapView } from './views/keymap.js';
import { MacroView } from './views/macro.js';
import { AdvancedView } from './views/advanced.js';
import { DeviceView } from './views/device.js';
import { ProfilesView } from './views/profiles.js';
import { SettingsView } from './views/settings.js';
import { WelcomeView } from './views/welcome.js';

const SETTINGS_KEY = 'weikav-local.settings.v1';
const DEFAULTS = {
  pollSec: 60,
  paused: false,
  lowThreshold: 20,
  theme: 'dark',
  modelOverrides: {},
  colorwayByModel: {},
  hardwareSpecByModel: {},
  favoriteEffects: [],
  macroNames: {},
  profileNames: {},
  inputStatsEnabled: true,
  inputIgnoreKeyRepeat: true,
};

const VIEWS = [DashboardView, LightingView, KeymapView, MacroView, AdvancedView, ProfilesView, DeviceView, SettingsView];

/* ---------- 迷你事件总线 ---------- */
class Bus {
  constructor() { this.map = new Map(); }
  on(ev, fn) {
    if (!this.map.has(ev)) this.map.set(ev, new Set());
    this.map.get(ev).add(fn);
    return () => this.map.get(ev)?.delete(fn);
  }
  emit(ev, payload) {
    for (const fn of [...(this.map.get(ev) || [])]) {
      try { fn(payload); } catch (e) { console.error('[bus]', ev, e); }
    }
  }
}

function loadSettings() {
  try {
    let rawStr = localStorage.getItem(SETTINGS_KEY);
    // 桌面端一次性迁移：1.3.6 及以前 origin 每次启动都变，设置写在旧 origin；首次读到空时取回旧数据并立即落盘
    if (!rawStr && typeof window !== 'undefined' && window.weikavLegacy?.settings) {
      try {
        const legacy = window.weikavLegacy.settings;
        if (legacy && typeof legacy === 'object' && !Array.isArray(legacy) && Object.keys(legacy).length >= 2) {
          rawStr = JSON.stringify(legacy);
          localStorage.setItem(SETTINGS_KEY, rawStr);
        }
      } catch { /* ignore */ }
    }
    const raw = JSON.parse(rawStr || '{}');
    const macroNames = {};
    for (const [model, map] of Object.entries(raw.macroNames || {})) {
      if (map && typeof map === 'object') macroNames[model] = { ...map };
    }
    const profileNames = {};
    for (const [model, map] of Object.entries(raw.profileNames || {})) {
      if (map && typeof map === 'object') profileNames[model] = { ...map };
    }
    const hardwareSpecByModel = {};
    for (const [family, spec] of Object.entries(raw.hardwareSpecByModel || {})) {
      if (spec && typeof spec === 'object') {
        hardwareSpecByModel[family] = {
          switchName: String(spec.switchName || '').trim().slice(0, 24),
          keycapName: String(spec.keycapName || '').trim().slice(0, 24),
        };
      }
    }
    const favSeen = new Set();
    const favoriteEffects = [];
    for (const v of Array.isArray(raw.favoriteEffects) ? raw.favoriteEffects : []) {
      const n = Number(v);
      if (Number.isInteger(n) && n > 0 && !favSeen.has(n)) {
        favSeen.add(n);
        favoriteEffects.push(n);
      }
    }
    return {
      ...DEFAULTS,
      ...raw,
      inputStatsEnabled: raw.inputStatsEnabled !== false,
      inputIgnoreKeyRepeat: raw.inputIgnoreKeyRepeat !== false,
      modelOverrides: { ...(raw.modelOverrides || {}) },
      colorwayByModel: { ...(raw.colorwayByModel || {}) },
      hardwareSpecByModel,
      favoriteEffects,
      macroNames,
      profileNames,
    };
  } catch {
    return { ...DEFAULTS, modelOverrides: {}, colorwayByModel: {}, hardwareSpecByModel: {}, favoriteEffects: [], macroNames: {}, profileNames: {} };
  }
}

function saveSettings(s) {
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(s)); } catch { /* ignore */ }
}

/* ---------- 设备适配工具 ---------- */

/** 当前 HID 设备可对应的型号档案（同一 PID 可能对应多个型号） */
export function profilesForHid(hid) {
  return DEVICE_PROFILES.filter((p) => p.vid === hid.vendorId && p.pid === hid.productId);
}

/** 候选 HID 接口按优先级排序：键盘接口 > 厂商自定义接口 > 其他带输出报告的接口。
 * 同一 VID/PID 的键盘会以多个 HID 接口出现在 WebHID 中，只有其中一个真正响应配置命令
 * （真机 VEGA108 2.4G 实测：usagePage 0xFF90 可通信，0xFFB0 不响应），因此打分相同时
 * 优先 0xFF90，且调用方需依次尝试所有候选直到某个接口成功读回设备信息。 */
function rankHids(list) {
  const score = (d) => {
    let sc = 0;
    for (const c of d.collections || []) {
      const hasOut = (c.outputReports || []).length > 0;
      if (c.usagePage === 0x01 && c.usage === 0x06) sc += 100 + (hasOut ? 50 : 0);
      else if (c.usagePage >= 0xff00) sc += 60 + (hasOut ? 30 : 0) + (c.usagePage === 0xff90 ? 5 : 0);
      else if (hasOut) sc += 20;
    }
    return sc;
  };
  return [...list].sort((a, b) => score(b) - score(a));
}

function chooseBestHid(list) {
  return rankHids(list)[0];
}

function pickProfile(hid, settings) {
  const list = profilesForHid(hid);
  if (!list.length) return null;
  const key = `${hid.vendorId}:${hid.productId}:${(hid.productName || '').trim()}`;
  const overrideId = settings.modelOverrides?.[key];
  if (overrideId) {
    const hit = list.find((p) => p.id === overrideId);
    if (hit) return hit;
  }
  const pn = (hid.productName || '').toLowerCase();
  const byName = list.find((p) => pn.includes(p.model.toLowerCase()));
  if (byName) return byName;
  return list[0];
}

export function profileOverrideKey(hid) {
  return `${hid.vendorId}:${hid.productId}:${(hid.productName || '').trim()}`;
}

/* ---------- 应用单例 ---------- */
class App {
  constructor() {
    this.bus = new Bus();
    this.settings = loadSettings();
    this.state = {
      view: 'dashboard',
      device: null, // { session, profile, hidDevice, transport, info, demo }
      gameMode: null, // 0x11 GET_GAME_MODE 读取的设备设置（睡眠 / 响应时间 / 回报率等）
      macro: null, // 宏编辑状态：{ base, work, selectedId, saving, loaded, ui }
      lastLightMode: 0, // 关灯前使用的灯效编号，用于重新开启时恢复
      battery: { percent: null, charging: false, intervalSec: 60, paused: false, nextPollAt: null, lastUpdated: null, source: '', polling: false, fails: 0 },
      connecting: false,
      profileSwitching: false,
      ambiguous: [],
      autoStart: { supported: false, enabled: false, startMinimized: true, elevated: false, runningElevated: false, pathMatches: true, mode: 'none', loaded: false },
    };
    // 桌面端窗体外壳标记：Windows 使用自绘标题栏区域（顶栏可拖拽，右上角为原生窗口控件叠加层）
    if (typeof window !== 'undefined' && window.weikavNative?.platform === 'win32') {
      document.documentElement.classList.add('native-win');
    }
    this.viewCleanups = [];
    this.battery = new BatteryManager({
      intervalSec: this.settings.pollSec,
      paused: this.settings.paused,
      lowThreshold: this.settings.lowThreshold,
      // 桌面版关闭窗口后只是隐藏到托盘，电量需要继续刷新；浏览器版保持「页面隐藏时暂停」
      pauseWhenHidden: !(typeof window !== 'undefined' && window.weikavNative),
      onUpdate: (snap) => {
        this.state.battery = snap;
        this.bus.emit('battery', snap);
        this.patchShellLive();
      },
      onLowBattery: (percent) => {
        toast('warn', `电量仅剩 ${percent}%，建议尽快充电`, { duration: 6000 });
      },
    });
    this._onHidDisconnect = (e) => {
      if (this.state.device && !this.state.device.demo && this.state.device.hidDevice === e.device) {
        this.handleDeviceLost('设备已断开连接');
      }
    };
    // 设备插入 / 从系统休眠唤醒后重新枚举时自动重连（不必重启软件）
    this._onHidConnect = (e) => {
      const dev = e?.device;
      if (!dev || !profilesForHid(dev).length) return;
      if (this.state.device || this.state.connecting) return;
      this._autoConnectStopped = false;
      this._autoConnectTries = 0;
      this._scheduleAutoConnect(60);
    };
    this._autoConnectTimer = null;
    this._autoConnectTries = 0;
    this._autoConnectStopped = false;
    this._autoConnecting = false;
    this._autoConnectSawPaired = false;
    this._autoConnectLastError = '';
    this._profileNotifyOff = null;
    this._lastAttachError = null;
    // 桌面端（Electron）：电量 / 灯光状态同步到系统托盘；浏览器里为 null
    this.native = createDesktopBridge(this);
    // 输入统计：桌面端由主进程做系统级按键计数，浏览器版回退为页面内按键计数
    this.inputStats = new InputStatsManager({
      native: typeof window !== 'undefined' ? window.weikavNative : null,
      onChange: () => this.bus.emit('inputstats', this.inputStats?.summary()),
    });
  }

  /** 把当前状态同步给桌面壳（托盘图标 / 菜单 / 提示） */
  reportNative() {
    this.native?.sync();
  }

  /** 关闭 / 开启键盘灯光（灯效 mode = 0 即关灯，与官方驱动一致） */
  async setLightPower(on) {
    const dev = this.state.device;
    if (!dev) return false;
    const session = dev.session;
    try {
      let fx = this.state.effect;
      if (!fx) fx = await session.getLedEffect();
      if (on) {
        const target = this.state.lastLightMode || (fx.mode > 0 ? fx.mode : 1);
        this.state.lastLightMode = target;
        fx.mode = target;
      } else {
        if (fx.mode > 0) this.state.lastLightMode = fx.mode;
        fx.mode = 0;
      }
      await session.setLedEffect(fx);
      this.state.effect = fx;
      this.bus.emit('effect', fx);
      this.reportNative();
      toast('info', on ? '已开启键盘灯光' : '已关闭键盘灯光');
      return true;
    } catch (err) {
      toast('warn', `切换灯光失败：${err?.message || err}`);
      return false;
    }
  }

  /* ---------- 启动 ---------- */
  async start() {
    initToast(document.getElementById('toasts'));
    initColorwayModal(this);
    this.applyTheme();
    window.matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => {
      if (this.settings.theme === 'auto') this.applyTheme();
    });
    window.addEventListener('hashchange', () => this._syncViewFromHash());
    // 屏蔽非输入框空白区域的默认右键菜单（保留输入框复制粘贴，灯效卡片自定义右键菜单仍正常弹出）
    document.addEventListener('contextmenu', (e) => {
      if (e.target?.closest?.('input, textarea, [contenteditable="true"]')) return;
      e.preventDefault();
    });
    navigator.hid?.addEventListener('disconnect', this._onHidDisconnect);
    navigator.hid?.addEventListener('connect', this._onHidConnect);

    const params = new URLSearchParams(location.search);
    const hashView = (location.hash || '').replace(/^#\/?/, '');
    if (hashView && VIEWS.some((v) => v.id === hashView)) this.state.view = hashView;
    this.inputStats.setIgnoreKeyRepeat(this.settings.inputIgnoreKeyRepeat !== false);
    this.inputStats.setEnabled(this.settings.inputStatsEnabled !== false);
    this.refreshAutoStartState();

    this.render();

    if (params.has('demo')) {
      const pid = params.get('demo');
      const prof = DEVICE_PROFILES.find((p) => p.id === pid) || DEVICE_PROFILES.find((p) => p.id === 'weikav-nut75-usb');
      await this.startDemo(prof.id);
    } else {
      this._startAutoConnect();
    }
    // 每秒刷新顶栏 / 侧栏的倒计时文本（同时把倒计时同步给托盘提示）
    this.reportNative();
    setInterval(() => {
      this.patchShellLive();
      this.inputStats?.tick(); // 跨过 0 点时把「今日输入」滚动归零
    }, 1000);
  }

  applyTheme() {
    const t = this.settings.theme;
    const dark = t === 'dark' || (t === 'auto' && !window.matchMedia('(prefers-color-scheme: light)').matches);
    const root = document.documentElement;
    root.dataset.theme = dark ? 'dark' : 'light';
    // 桌面端（Windows）：系统标题栏 / 窗口控件跟随应用主题（颜色取自 CSS 变量，避免两处维护）
    try {
      const cs = getComputedStyle(root);
      window.weikavNative?.setTheme?.({
        source: t,
        dark,
        color: cs.getPropertyValue('--winbar-bg').trim(),
        symbolColor: cs.getPropertyValue('--winbar-symbol').trim(),
      });
    } catch { /* ignore */ }
  }

  /* ---------- 设备连接 ---------- */

  /**
   * 启动时自动连接：刚开机 / 刚插上接收器 / 2.4G 唤醒时设备枚举可能比页面慢，
   * 之前只尝试一次，失败就只能重开软件。现在按退避多次重试，并配合 connect 事件自动重连。
   */
  _startAutoConnect() {
    this._autoConnectStopped = false;
    this._autoConnectTries = 0;
    this._autoConnectSawPaired = false;
    this._autoConnectLastError = '';
    this._scheduleAutoConnect(0);
  }

  _scheduleAutoConnect(delay) {
    if (this._autoConnectTimer) clearTimeout(this._autoConnectTimer);
    this._autoConnectTimer = setTimeout(() => {
      this._autoConnectTimer = null;
      this._autoConnectStep();
    }, Math.max(0, Number(delay) || 0));
  }

  _autoConnectDelays() {
    // 覆盖启动后 ~12 秒：等待 USB / 2.4G 接收器枚举、系统权限与设备从休眠中恢复
    return [300, 800, 1500, 2500, 4000, 6000];
  }

  async _autoConnectStep() {
    if (this._autoConnectStopped || this.state.device || this.state.connecting || this._autoConnecting) return;
    this._autoConnectTries++;
    this._autoConnecting = true;
    try {
      const ok = await this.tryAutoConnect();
      if (ok || this.state.device) return;
    } finally {
      this._autoConnecting = false;
    }
    if (this._autoConnectStopped || this.state.device) return;
    const delays = this._autoConnectDelays();
    const next = delays[this._autoConnectTries - 1];
    if (next !== undefined) {
      this._scheduleAutoConnect(next);
      return;
    }
    // 所有重试结束仍未连接：只有在"系统里已有已授权设备但打开失败"时才提示，避免无设备时打扰
    if (this._autoConnectSawPaired && this._autoConnectLastError) {
      toast('warn', `自动连接设备失败：${this._autoConnectLastError}。请检查键盘连接后点击「连接设备」重试`, { duration: 6500 });
    }
  }

  async tryAutoConnect() {
    if (!navigator.hid?.getDevices || this.state.device || this.state.connecting) return false;
    try {
      const devices = await navigator.hid.getDevices();
      const known = devices.filter((d) => profilesForHid(d).length);
      if (!known.length) return false;
      this._autoConnectSawPaired = true;
      // 同一 VID/PID 会以多个 HID 接口出现，只有其中一个响应配置命令：逐个尝试候选接口
      let ok = false;
      for (const hid of rankHids(known)) {
        if (this.state.device) { ok = true; break; }
        ok = await this.attachHid(hid, { silent: true });
        if (ok) break;
      }
      if (ok) {
        this._autoConnectLastError = '';
        this._autoConnectStopped = true;
      }
      return ok;
    } catch (err) {
      this._autoConnectLastError = err?.message || String(err);
      console.warn('[auto connect]', err);
      return false;
    }
  }

  async openDevicePicker() {
    if (!('hid' in navigator)) {
      toast('warn', '当前浏览器不支持 WebHID，请使用 Chrome / Edge 打开本驱动');
      return;
    }
    if (this.state.connecting) return;
    this.state.connecting = true;
    this.patchShellLive();
    try {
      const filters = [];
      const seen = new Set();
      for (const p of DEVICE_PROFILES) {
        const k = `${p.vid}:${p.pid}`;
        if (seen.has(k)) continue;
        seen.add(k);
        filters.push({ vendorId: p.vid, productId: p.pid });
      }
      const picked = await navigator.hid.requestDevice({ filters });
      if (!picked.length) return;
      const ranked = rankHids(picked);
      if (!profilesForHid(ranked[0]).length) {
        toast('warn', '该设备的 VID/PID 尚未收录，可在「设置 › 设备管理」查看如何扩展');
        return;
      }
      this._autoConnectStopped = false;
      // 逐个尝试候选接口（同一 VID/PID 的多个 HID 接口中只有一个响应配置命令），静默连接避免逐个报错
      let connected = false;
      for (const hid of ranked) {
        if (this.state.device) { connected = true; break; }
        connected = await this.attachHid(hid, { silent: true });
        if (connected) break;
      }
      if (connected) {
        if (this.state.device) toast('ok', `已连接 ${this.state.device.profile.displayName}`);
      } else {
        toast('warn', `打开设备失败：${this._autoConnectLastError || '读取设备信息失败'}`);
      }
    } catch (err) {
      if (err?.name !== 'NotFoundError') toast('warn', `打开设备失败：${err?.message || err}`);
    } finally {
      this.state.connecting = false;
      this.patchShellLive();
    }
  }

  /**
   * 打开并连接 HID 设备：open() 与读取设备信息失败时各重试一次（设备刚唤醒 / 刚插上时常见短暂失败）
   * @returns {Promise<boolean>} 是否连接成功
   */
  async attachHid(hid, { silent = false } = {}) {
    const profile = pickProfile(hid, this.settings);
    if (!profile) {
      if (!silent) toast('warn', '暂未识别的设备型号');
      return false;
    }
    let lastErr = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        if (!hid.opened) await hid.open();
      } catch (err) {
        lastErr = err;
        this._lastAttachError = err;
        console.warn('[attach] 打开设备失败', err);
      }
      if (lastErr && !hid.opened) {
        if (attempt === 0) {
          await new Promise((r) => setTimeout(r, 300));
          continue;
        }
        break;
      }
      const ok = await this._attach({
        hidDevice: hid,
        profile,
        transport: profile.transport === '24g' ? '24g' : 'usb',
        demo: false,
        silent,
      });
      if (ok) {
        this.state.ambiguous = profilesForHid(hid).length > 1 ? profilesForHid(hid) : [];
        if (!silent) toast('ok', `已连接 ${profile.displayName}`);
        return true;
      }
      lastErr = this._lastAttachError || new Error('读取设备信息失败');
      if (attempt === 0) await new Promise((r) => setTimeout(r, 300));
    }
    this._autoConnectLastError = lastErr?.message || String(lastErr || '未知错误');
    return false;
  }

  async startDemo(profileId = 'weikav-nut75-usb') {
    const profile = DEVICE_PROFILES.find((p) => p.id === profileId) || DEVICE_PROFILES[0];
    const demoDevice = new DemoHidDevice(profile);
    await this._attach({ hidDevice: demoDevice, profile, transport: profile.transport === '24g' ? '24g' : 'usb', demo: true });
  }

  async _attach({ hidDevice, profile, transport, demo, silent = false }) {
    await this.disconnect({ silent: true, keepView: true });
    this.state.connecting = true;
    this.state.profileSwitching = false;
    this.patchShellLive();
    const session = new KeyboardSession(hidDevice);
    try {
      const info = await session.getDeviceInfo();
      const dev = { session, profile, hidDevice, transport, demo, info };
      this.state.device = dev;
      this.state.effect = null;
      this.state.keymap = null;
      this.state.macro = null;
      this.state.gameMode = null;
      this.state.lastLightMode = 0;
      const list = profilesForHid(hidDevice);
      this.state.ambiguous = list.length > 1 ? list : [];
      // 设备按键 / 快捷键切换板载配置时上报 0xFA / 0x04，自动同步界面状态
      this._profileNotifyOff?.();
      this._profileNotifyOff = session.onNotify((msg) => {
        if (msg?.type === NOTIFY.PROFILE) this._onProfileNotify(dev, msg);
      });
      this.battery.attach(session, profile);
      const bootView = new URLSearchParams(location.search).get('view');
      this.state.view = bootView && VIEWS.some((v) => v.id === bootView) ? bootView : 'dashboard';
      location.hash = `#/${this.state.view}`;
      this.render();
      this.bus.emit('device', dev);
      return true;
    } catch (err) {
      this._lastAttachError = err;
      this._profileNotifyOff?.();
      this._profileNotifyOff = null;
      session.dispose();
      try { if (!demo) await hidDevice.close(); } catch { /* ignore */ }
      if (!demo) {
        if (silent) console.warn('[attach] 读取设备信息失败', err);
        else toast('warn', `读取设备信息失败：${err?.message || err}`);
      } else {
        console.error(err);
      }
      return false;
    } finally {
      this.state.connecting = false;
      this.patchShellLive();
    }
  }

  /** 同一 PID 多型号时，手动指定型号 */
  async setProfile(profileId) {
    const dev = this.state.device;
    if (!dev || dev.demo) return;
    const profile = DEVICE_PROFILES.find((p) => p.id === profileId);
    if (!profile) return;
    const key = profileOverrideKey(dev.hidDevice);
    this.settings.modelOverrides[key] = profile.id;
    saveSettings(this.settings);
    dev.profile = profile;
    this.battery.profile = profile;
    this.state.ambiguous = profilesForHid(dev.hidDevice);
    this.state.effect = null;
    this.state.keymap = null;
    this.state.macro = null;
    this.state.gameMode = null;
    this.bus.emit('device', dev);
    this.render();
    toast('ok', `型号已切换为 ${profile.displayName}`);
  }

  /* ---------- 板载配置 ---------- */

  /** 清除设备读取缓存，使切配置位后各页面重新从设备读取键表 / 灯效 / 宏 / 设备设置 */
  _clearDeviceCaches() {
    this.state.effect = null;
    this.state.keymap = null;
    this.state.macro = null;
    this.state.gameMode = null;
    this.state.lastLightMode = 0;
  }

  /** 板载配置位名称（保存在本地设置，按型号记忆；未命名时为「配置 N」） */
  profileName(index, model = this.state.device?.profile?.model) {
    const i = Number(index);
    if (!model || !Number.isInteger(i) || i < 0) return `配置 ${Number.isFinite(i) ? i + 1 : 1}`;
    const hit = this.settings.profileNames?.[model]?.[i];
    const v = typeof hit === 'string' ? hit.trim() : '';
    return v || `配置 ${i + 1}`;
  }

  /** 重命名板载配置位（只保存本地名称，不写入设备固件）；传空或默认名则恢复「配置 N」 */
  setProfileName(index, name, model = this.state.device?.profile?.model) {
    const i = Number(index);
    if (!model || !Number.isInteger(i) || i < 0) return '';
    const def = `配置 ${i + 1}`;
    const nm = String(name ?? '').trim().replace(/\s+/g, ' ').slice(0, 20);
    const label = nm || def;
    if (!this.settings.profileNames) this.settings.profileNames = {};
    const map = { ...(this.settings.profileNames[model] || {}) };
    if (label === def) delete map[i];
    else map[i] = label;
    if (Object.keys(map).length) this.settings.profileNames[model] = map;
    else delete this.settings.profileNames[model];
    saveSettings(this.settings);
    this.bus.emit('settings', this.settings);
    if (this.state.view === 'profiles') this.render();
    return label;
  }

  /** 切换板载配置位（index 为 0-based）；切完重新读取设备信息并清空各功能缓存 */
  async switchProfile(index) {
    const dev = this.state.device;
    if (!dev) return false;
    const max = maxProfilesOf(dev.info);
    const target = Number(index);
    if (!Number.isInteger(target) || target < 0 || target >= max) return false;
    if (activeProfileIndex(dev.info) === target) return true;
    if (this.state.profileSwitching || this.state.connecting) return false;
    this.state.profileSwitching = true;
    if (this.state.view === 'profiles' || this.state.view === 'dashboard') this.render();
    this.patchShellLive();
    try {
      await dev.session.setProfile(target);
      const info = await dev.session.getDeviceInfo();
      dev.info = info;
      dev.session.profileIndex = info.currentProfile || target + 1;
      this._clearDeviceCaches();
      this.bus.emit('device', dev);
      this.bus.emit('profile', target);
      const label = this.profileName(target, dev.profile.model);
      toast('ok', `已切换到板载配置 ${target + 1}${label !== `配置 ${target + 1}` ? ` · ${label}` : ''}`);
      return true;
    } catch (err) {
      toast('warn', `切换板载配置失败：${err?.message || err}`);
      return false;
    } finally {
      this.state.profileSwitching = false;
      this.patchShellLive();
      if (this.state.view === 'profiles' || this.state.view === 'dashboard') this.render();
    }
  }

  /** 重新读取设备信息（板载配置位数量 / 当前配置位） */
  async refreshProfileState() {
    const dev = this.state.device;
    if (!dev || this.state.profileSwitching || this.state.connecting) return false;
    this.state.profileSwitching = true;
    if (this.state.view === 'profiles') this.render();
    this.patchShellLive();
    try {
      const info = await dev.session.getDeviceInfo();
      dev.info = info;
      this._clearDeviceCaches();
      this.bus.emit('device', dev);
      this.bus.emit('profile', activeProfileIndex(info));
      return true;
    } catch (err) {
      toast('warn', `刷新配置状态失败：${err?.message || err}`);
      return false;
    } finally {
      this.state.profileSwitching = false;
      this.patchShellLive();
      if (this.state.view === 'profiles') this.render();
    }
  }

  /** 设备主动上报切换板载配置（0xFA / 0x04，如键盘快捷键切换）时同步界面 */
  _onProfileNotify(dev, msg) {
    if (!dev || this.state.device !== dev || this.state.profileSwitching) return;
    const raw = Math.max(1, Math.round(Number(msg.currentProfile) || 1));
    if ((Number(dev.info?.currentProfile) || 1) === raw) return;
    dev.info.currentProfile = raw;
    dev.session.profileIndex = raw;
    this._clearDeviceCaches();
    const idx0 = activeProfileIndex(dev.info);
    this.bus.emit('device', dev);
    this.bus.emit('profile', idx0);
    const label = this.profileName(idx0, dev.profile.model);
    toast('info', `设备已切换到板载配置 ${idx0 + 1}${label !== `配置 ${idx0 + 1}` ? ` · ${label}` : ''}`);
    this.render();
  }

  async handleDeviceLost(message) {
    const wasDemo = this.state.device?.demo;
    toast('warn', message);
    await this.disconnect({ silent: true, keepView: true });
    if (!wasDemo) {
      // 断开后保留自动重连能力：无线休眠唤醒 / 瞬断时设备重新枚举会触发 connect 事件
      this._autoConnectStopped = false;
      this._autoConnectTries = 0;
      this._scheduleAutoConnect(1500);
    }
    this.render();
  }

  async disconnect({ silent = false, keepView = false } = {}) {
    const dev = this.state.device;
    if (!dev) return;
    if (!silent) {
      this._autoConnectStopped = true;
      if (this._autoConnectTimer) clearTimeout(this._autoConnectTimer);
      this._autoConnectTimer = null;
    }
    this._profileNotifyOff?.();
    this._profileNotifyOff = null;
    this.battery.detach();
    try { dev.session.dispose(); } catch { /* ignore */ }
    try {
      if (dev.demo) dev.hidDevice.destroy();
      else if (dev.hidDevice.opened) await dev.hidDevice.close();
    } catch { /* ignore */ }
    this.state.device = null;
    this.state.ambiguous = [];
    this.state.effect = null;
    this.state.keymap = null;
    this.state.macro = null;
    this.state.gameMode = null;
    this.state.profileSwitching = false;
    if (!keepView) {
      if (!silent) toast('info', '已断开设备');
      this.state.view = 'dashboard';
      location.hash = '#/dashboard';
      this.render();
    }
    this.bus.emit('device', null);
  }

  /* ---------- 设置 ---------- */
  setSetting(key, value) {
    this.settings[key] = value;
    saveSettings(this.settings);
    if (key === 'pollSec') this.battery.setIntervalSec(value);
    if (key === 'paused') this.battery.setPaused(value);
    if (key === 'lowThreshold') this.battery.setLowThreshold(value);
    if (key === 'theme') this.applyTheme();
    if (key === 'inputStatsEnabled') this.inputStats?.setEnabled(!!value);
    this.bus.emit('settings', this.settings);
    this.render();
  }

  /** 输入统计开关：就地同步开关与状态，不重建当前页面（不打断滚动与正在进行的编辑） */
  setInputStatsEnabled(enabled) {
    const on = !!enabled;
    if (this.settings.inputStatsEnabled === on) return on;
    this.settings.inputStatsEnabled = on;
    saveSettings(this.settings);
    this.inputStats?.setEnabled(on);
    document.querySelectorAll('[data-toggle="inputStatsEnabled"]').forEach((el) => {
      el.classList.toggle('on', on);
      el.setAttribute('aria-checked', String(on));
    });
    this.bus.emit('settings', this.settings);
    toast('info', on ? '已开启输入统计' : '已关闭输入统计');
    return on;
  }

  /** 输入统计：忽略长按连发开关 */
  setInputIgnoreKeyRepeat(enabled) {
    const on = !!enabled;
    if (this.settings.inputIgnoreKeyRepeat === on) return on;
    this.settings.inputIgnoreKeyRepeat = on;
    saveSettings(this.settings);
    this.inputStats?.setIgnoreKeyRepeat(on);
    document.querySelectorAll('[data-toggle="inputIgnoreKeyRepeat"]').forEach((el) => {
      el.classList.toggle('on', on);
      el.setAttribute('aria-checked', String(on));
    });
    this.bus.emit('settings', this.settings);
    toast('info', on ? '已开启长按连发去重（推荐）' : '已关闭长按连发去重');
    return on;
  }

  /** 清空全部输入统计（不影响改键 / 宏 / 灯效等其他设置） */
  resetInputStats() {
    this.inputStats?.reset();
    toast('ok', '已清空输入统计');
  }

  /** 读取系统开机自启状态（桌面端有效） */
  async refreshAutoStartState() {
    const native = typeof window !== 'undefined' ? window.weikavNative : null;
    if (!native || typeof native.getAutoStart !== 'function') {
      this.state.autoStart = { supported: false, enabled: false, startMinimized: true, elevated: false, runningElevated: false, pathMatches: true, mode: 'none', loaded: true };
      return this.state.autoStart;
    }
    try {
      const res = await native.getAutoStart();
      this.state.autoStart = {
        supported: !!res?.supported,
        enabled: !!res?.enabled,
        startMinimized: res?.startMinimized !== false,
        elevated: !!res?.elevated,
        runningElevated: !!res?.runningElevated,
        pathMatches: res?.pathMatches !== false,
        mode: res?.mode || 'registry',
        packaged: !!res?.packaged,
        loaded: true,
      };
      this.bus.emit('autostart', this.state.autoStart);
    } catch {
      this.state.autoStart = { supported: false, enabled: false, startMinimized: true, elevated: false, runningElevated: false, pathMatches: true, mode: 'none', loaded: true };
    }
    return this.state.autoStart;
  }

  /** 更新开机自启 / 管理员最高权限自启 / 静默启动到托盘设置 */
  async setAutoStartOption(patch = {}) {
    const native = typeof window !== 'undefined' ? window.weikavNative : null;
    if (!native || typeof native.setAutoStart !== 'function') return this.state.autoStart;
    try {
      const res = await native.setAutoStart(patch);
      this.state.autoStart = {
        supported: !!res?.supported,
        enabled: !!res?.enabled,
        startMinimized: res?.startMinimized !== false,
        elevated: !!res?.elevated,
        runningElevated: !!res?.runningElevated,
        pathMatches: res?.pathMatches !== false,
        mode: res?.mode || 'registry',
        packaged: !!res?.packaged,
        loaded: true,
      };
      this.bus.emit('autostart', this.state.autoStart);
      if (res?.cancelled) {
        toast('info', '已取消管理员授权，保持原有设置');
      } else if (res?.ok === false) {
        toast('warn', `设置失败：${res.error || '请稍后重试'}`);
      } else if (typeof patch.elevated === 'boolean') {
        toast('ok', this.state.autoStart.elevated
          ? '已开启管理员权限 0 延迟开机自启（下次开机无弹窗）'
          : '已切换为普通用户权限 0 延迟开机自启');
      } else if (typeof patch.enabled === 'boolean') {
        toast('ok', this.state.autoStart.enabled ? '已开启开机自动启动' : '已关闭开机自动启动');
      } else if (typeof patch.startMinimized === 'boolean') {
        toast('info', this.state.autoStart.startMinimized ? '开机自启时将隐藏到系统托盘' : '开机自启时将显示主窗口');
      }
    } catch (err) {
      toast('warn', `设置开机自启失败：${err?.message || err}`);
    }
    return this.state.autoStart;
  }

  /** 以管理员权限重启当前程序（弹一次官方 UAC 窗口，零丢统计） */
  async relaunchAsAdmin() {
    const native = typeof window !== 'undefined' ? window.weikavNative : null;
    if (!native || typeof native.relaunchAsAdmin !== 'function') return false;
    try {
      const res = await native.relaunchAsAdmin();
      if (res?.alreadyElevated) {
        toast('info', '当前已处于管理员权限模式');
        return true;
      }
      if (res?.cancelled) {
        toast('info', '已取消管理员权限重启');
        return false;
      }
      if (!res?.ok) {
        toast('warn', `提权重启失败：${res?.error || '未知错误'}`);
        return false;
      }
      return true;
    } catch (err) {
      toast('warn', `提权重启失败：${err?.message || err}`);
      return false;
    }
  }

  /* ---------- 灯效收藏 ---------- */
  isFavoriteEffect(mode) {
    const n = Number(mode);
    return Array.isArray(this.settings.favoriteEffects) && this.settings.favoriteEffects.includes(n);
  }

  toggleFavoriteEffect(mode) {
    const n = Number(mode);
    if (!Number.isInteger(n) || n <= 0) return false;
    const list = Array.isArray(this.settings.favoriteEffects) ? [...this.settings.favoriteEffects] : [];
    const idx = list.indexOf(n);
    let added = false;
    if (idx >= 0) {
      list.splice(idx, 1);
    } else {
      list.push(n);
      added = true;
    }
    this.settings.favoriteEffects = list;
    saveSettings(this.settings);
    this.bus.emit('settings', this.settings);
    return added;
  }

  refreshBattery() {
    if (!this.state.device) return;
    this.battery.refresh('manual');
  }

  /* ---------- 路由 / 渲染 ---------- */
  navigate(view) {
    const v = VIEWS.find((x) => x.id === view);
    if (!v) return;
    if (v.needsDevice && !this.state.device) {
      toast('info', '请先连接键盘设备');
      return;
    }
    this.state.view = view;
    if (location.hash !== `#/${view}`) location.hash = `#/${view}`;
    this.render();
  }

  _syncViewFromHash() {
    const id = (location.hash || '').replace(/^#\/?/, '');
    const v = VIEWS.find((x) => x.id === id);
    if (!v) return;
    if (v.needsDevice && !this.state.device) return;
    if (this.state.view !== id) {
      this.state.view = id;
      this.render();
    }
  }

  currentView() {
    const v = VIEWS.find((x) => x.id === this.state.view);
    if (v && !v.needsDevice) return v;
    if (!this.state.device) return WelcomeView;
    return v || DashboardView;
  }

  render() {
    // 清理上一个视图的订阅
    for (const fn of this.viewCleanups) {
      try { fn(); } catch { /* ignore */ }
    }
    this.viewCleanups = [];

    this.renderShell();
    const view = this.currentView();
    const host = document.getElementById('view');
    host.scrollTop = 0;
    const ctx = {
      app: this,
      state: this.state,
      settings: this.settings,
      battery: this.battery,
      bus: this.bus,
      toast,
      onDispose: (fn) => this.viewCleanups.push(fn),
    };
    host.innerHTML = view.render(ctx);
    view.mount?.(host, ctx);
    document.getElementById('view-title').textContent = view.title;
    document.getElementById('view-sub').textContent = view.subtitle?.(ctx) || '';
  }

  renderShell() {
    const dev = this.state.device;
    const b = this.state.battery;
    const curViewId = this.currentView().id;
    const nav = VIEWS.map((v) => {
      const active = curViewId === v.id ? 'active' : '';
      const disabled = v.needsDevice && !dev ? 'disabled' : '';
      return `<button class="nav-item ${active} ${disabled}" data-nav="${v.id}" ${disabled ? 'disabled' : ''}>
        <span class="nav-ico">${v.icon}</span><span class="nav-label">${esc(v.label)}</span>
      </button>`;
    }).join('');

    // 侧栏底部设备状态卡：清晰的大号电量 + 当前配色缩略图（整卡可点击切换键盘样式）
    const side = document.getElementById('sidebar');
    const sideSkin = dev ? this.skinOf(dev.profile) : null;
    const sideSpec = dev ? this.hardwareSpecOf(dev.profile) : null;
    const sideHintParts = [sideSkin?.colorway?.name, sideSpec?.switchName].filter(Boolean);
    const sideHintText = sideHintParts.length ? sideHintParts.join(' · ') : '外观与轴体配置';
    side.innerHTML = `
      <div class="brand">
        <div class="brand-mark">W</div>
        <div class="brand-text"><strong>WEIKAV</strong><span>Local Driver</span></div>
      </div>
      <nav class="nav">${nav}</nav>
      <div class="side-foot">
        ${dev ? `
          <div class="side-device ${sideHintParts.length ? 'has-colorway' : ''}" data-action="open-style" role="button" tabindex="0" title="点击修改键盘外观、键帽与轴体配置">
            <div class="side-device-top">
              <span class="dot ${dev.demo ? 'dot-demo' : 'dot-ok'}"></span>
              <span class="side-device-name" title="${esc(dev.profile.displayName)}">${esc(dev.profile.model)}</span>
              <span class="tag ${dev.demo ? 'tag-demo' : ''}">${dev.demo ? '体验' : dev.transport === '24g' ? '2.4G' : 'USB'}</span>
            </div>
            <div class="side-device-main">
              <span class="side-device-thumb" data-live="side-thumb">${sideSkin?.image ? `<img src="${esc(sideSkin.image)}" alt="${esc(dev.profile.model)} 键盘样式" draggable="false"/>` : `<span class="no-art">${esc(dev.profile.model)}</span>`}</span>
              <div class="side-device-bat" data-live="side-bat">${this._sideBatteryHtml(b)}</div>
            </div>
            <div class="side-device-hint">${ICONS.palette}<span data-live="side-style-name">${esc(sideHintText)}</span>${ICONS.arrowRight}</div>
          </div>
          <button class="btn ghost sm block" data-action="disconnect">${ICONS.unplug}<span>断开设备</span></button>
        ` : `
          <button class="btn primary sm block" data-action="pick-device">${ICONS.plus}<span data-live="pick-label">连接设备</span></button>
          <button class="btn ghost sm block" data-action="demo">${ICONS.light}<span>体验模式</span></button>
        `}
      </div>`;

    // 顶栏
    const top = document.getElementById('topbar');
    top.innerHTML = `
      <div class="top-left">
        <h1 id="view-title"></h1>
        <p id="view-sub"></p>
      </div>
      <div class="top-right" data-live="top-right">${this._topRightHtml()}</div>`;

    // 事件（事件委托）
    side.onclick = (e) => {
      const navEl = e.target.closest('[data-nav]');
      if (navEl && !navEl.disabled) return this.navigate(navEl.dataset.nav);
      const act = e.target.closest('[data-action]')?.dataset.action;
      if (act === 'pick-device') this.openDevicePicker();
      if (act === 'demo') this.startDemo();
      if (act === 'disconnect') this.disconnect();
      if (act === 'open-style') this.openColorwayModal?.(this.state.device?.profile);
    };
    side.onkeydown = (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const card = e.target.closest('.side-device');
      if (!card || e.target.closest('[data-action="disconnect"]')) return;
      e.preventDefault();
      this.openColorwayModal?.(this.state.device?.profile);
    };
    top.onclick = (e) => {
      const act = e.target.closest('[data-action]')?.dataset.action;
      if (act === 'refresh-battery') this.refreshBattery();
    };
  }

  /** 电量等级：用于侧栏 / 顶栏 / 弹窗的统一配色 */
  _batLevel(b) {
    if (b.percent === null || b.percent === undefined) return 'none';
    if (b.charging) return 'charging';
    if (b.percent <= 15) return 'low';
    if (b.percent <= 35) return 'mid';
    return 'good';
  }

  /** 侧栏用的横向电池小图标，按电量填充 */
  _batterySvg(pct) {
    const w = Math.max(0, Math.min(20.8, (pct / 100) * 20.8)).toFixed(1);
    return `<svg viewBox="0 0 34 18" width="34" height="18" aria-hidden="true">
      <rect x="1.2" y="2.4" width="26.4" height="13.2" rx="3.4" fill="none" stroke="currentColor" stroke-width="1.6"/>
      <rect x="29" y="6.3" width="3.4" height="5.4" rx="1.4" fill="currentColor"/>
      ${+w > 0 ? `<rect x="3.8" y="5" width="${w}" height="8" rx="1.8" fill="currentColor"/>` : ''}
    </svg>`;
  }

  _sideBatteryHtml(b) {
    const level = this._batLevel(b);
    if (b.percent === null || b.percent === undefined) {
      return `
        <div class="sb-main" data-level="${level}">
          <span class="sb-ico">${this._batterySvg(0)}</span>
          <div class="sb-num"><span class="sb-pct">—</span><span class="sb-state">${b.polling ? '电量读取中…' : '等待读取'}</span></div>
        </div>
        <div class="sb-bar" data-level="${level}"><i style="width:0%"></i></div>`;
    }
    const pct = Math.max(0, Math.min(100, Math.round(b.percent)));
    return `
      <div class="sb-main" data-level="${level}">
        <span class="sb-ico">${this._batterySvg(pct)}</span>
        <div class="sb-num">
          <span class="sb-pct">${pct}<small>%</small></span>
          <span class="sb-state">${b.charging ? `${ICONS.bolt}<span>充电中</span>` : '电池供电'}</span>
        </div>
      </div>
      <div class="sb-bar" data-level="${level}"><i style="width:${pct}%"></i></div>`;
  }

  /* ---------- 键盘外观配色、轴体与键帽配置 ---------- */
  colorwayList(profileOrModel) {
    return colorwaysFor(profileOrModel);
  }

  skinOf(profileOrModel) {
    const profile = typeof profileOrModel === 'string'
      ? { model: profileOrModel, image: null }
      : profileOrModel;
    return resolveSkin(profile, this.settings.colorwayByModel || {});
  }

  /** 当前型号（或型号系列）的自定义键帽与轴体规格 */
  hardwareSpecOf(profileOrModel) {
    const model = typeof profileOrModel === 'string' ? profileOrModel : profileOrModel?.model;
    const key = colorwayFamily(model) || String(model || '').toLowerCase();
    const hit = key ? this.settings.hardwareSpecByModel?.[key] : null;
    return {
      switchName: String(hit?.switchName || '').trim(),
      keycapName: String(hit?.keycapName || '').trim(),
    };
  }

  /** 一次性保存外观配色 + 键帽 + 轴体配置（选完点确定后落盘并刷新主界面） */
  setHardwareConfig(profileOrModel, { colorwayId, switchName, keycapName } = {}) {
    const model = typeof profileOrModel === 'string' ? profileOrModel : profileOrModel?.model;
    if (!model) return false;
    const family = colorwayFamily(model);
    const specKey = family || String(model).toLowerCase();

    if (family && colorwayId !== undefined) {
      if (!this.settings.colorwayByModel) this.settings.colorwayByModel = {};
      const cw = colorwayById(model, colorwayId);
      if (cw) this.settings.colorwayByModel[family] = cw.id;
      else delete this.settings.colorwayByModel[family];
    }

    if (switchName !== undefined || keycapName !== undefined) {
      if (!this.settings.hardwareSpecByModel) this.settings.hardwareSpecByModel = {};
      const prev = this.hardwareSpecOf(model);
      const nextSwitch = switchName !== undefined ? String(switchName || '').trim().slice(0, 24) : prev.switchName;
      const nextKeycap = keycapName !== undefined ? String(keycapName || '').trim().slice(0, 24) : prev.keycapName;
      if (nextSwitch || nextKeycap) {
        this.settings.hardwareSpecByModel[specKey] = { switchName: nextSwitch, keycapName: nextKeycap };
      } else {
        delete this.settings.hardwareSpecByModel[specKey];
      }
    }

    saveSettings(this.settings);
    this.bus.emit('settings', this.settings);
    this.render();
    toast('ok', `已保存 ${model} 外观与配置`);
    return true;
  }

  setColorway(profileOrModel, colorwayId) {
    const model = typeof profileOrModel === 'string' ? profileOrModel : profileOrModel?.model;
    const family = colorwayFamily(model);
    const dev = this.state.device;
    const isCurrent = !!dev && dev.profile.model === model;
    if (!family) {
      return false;
    }
    if (!this.settings.colorwayByModel) this.settings.colorwayByModel = {};
    const cw = colorwayById(model, colorwayId);
    if (cw) this.settings.colorwayByModel[family] = cw.id;
    else delete this.settings.colorwayByModel[family];
    saveSettings(this.settings);
    this.render();
    if (cw) toast('ok', isCurrent ? `已切换键盘配色：${cw.name}` : `已保存 ${model} 配色：${cw.name}，连接该型号时生效`);
    else toast('info', isCurrent ? '已恢复默认键盘外观' : `已恢复 ${model} 默认外观`);
    return true;
  }

  /* ---------- 宏（快捷指令）名称与设备读取 ---------- */

  /** 宏名称保存在本地设置（设备只存宏编号与动作）；按型号系列共享 */
  macroName(id, model = this.state.device?.profile?.model) {
    const key = model || '_';
    const hit = this.settings.macroNames?.[key]?.[id];
    return hit || `M${Number(id) + 1}`;
  }

  setMacroName(id, name, model = this.state.device?.profile?.model) {
    const key = model || '_';
    const def = `M${Number(id) + 1}`;
    const nm = String(name ?? '').trim().slice(0, 20) || def;
    if (!this.settings.macroNames) this.settings.macroNames = {};
    const map = { ...(this.settings.macroNames[key] || {}) };
    if (nm === def) delete map[id];
    else map[id] = nm;
    if (Object.keys(map).length) this.settings.macroNames[key] = map;
    else delete this.settings.macroNames[key];
    saveSettings(this.settings);
    return nm;
  }

  deleteMacroName(id, model = this.state.device?.profile?.model) {
    const key = model || '_';
    const map = this.settings.macroNames?.[key];
    if (!map || !(id in map)) return;
    const next = { ...map };
    delete next[id];
    if (Object.keys(next).length) this.settings.macroNames[key] = next;
    else delete this.settings.macroNames[key];
    saveSettings(this.settings);
  }

  /** 从设备重新读取宏列表并重置编辑状态 */
  async loadMacrosFromDevice({ fresh = true } = {}) {
    const dev = this.state.device;
    if (!dev) return null;
    const raw = await dev.session.getMacros();
    const list = raw.map((m) => ({ id: m.id, name: this.macroName(m.id), actions: m.actions }));
    const prevSel = this.state.macro?.selectedId;
    const selectedId = fresh ? (list[0]?.id ?? null)
      : (list.some((m) => m.id === prevSel) ? prevSel : (list[0]?.id ?? null));
    this.state.macro = {
      base: cloneMacros(list),
      work: cloneMacros(list),
      selectedId,
      saving: false,
      loaded: true,
      ui: defaultMacroUi(),
    };
    return this.state.macro.work;
  }

  /** 改键页「宏」分类用：按需读取一次设备宏（不覆盖已有的未写入修改） */
  async ensureMacros() {
    if (this.state.macro?.work) return this.state.macro.work;
    const dev = this.state.device;
    if (!dev) return null;
    try {
      return await this.loadMacrosFromDevice({ fresh: true });
    } catch (err) {
      toast('warn', `读取快捷指令失败：${err?.message || err}`);
      return null;
    }
  }

  _topRightHtml() {
    const dev = this.state.device;
    const b = this.state.battery;
    if (!dev) {
      return `<span class="pill pill-idle">未连接设备</span>`;
    }
    const modeLabel = dev.demo ? '体验模式' : dev.transport === '24g' ? '2.4G 无线' : 'USB 有线';
    const modeIcon = dev.transport === '24g' ? ICONS.wireless : ICONS.usb;
    return `
      <span class="pill pill-mode">${modeIcon}<span>${modeLabel}</span></span>
      <button class="pill pill-bat" data-action="refresh-battery" data-level="${this._batLevel(b)}" title="点击立即刷新电量">
        ${b.charging ? ICONS.bolt : ICONS.battery}
        <span class="pill-bat-pct" data-live="top-bat-pct">${b.percent === null || b.percent === undefined ? '—' : b.percent + '%'}</span>
        <span class="pill-sub" data-live="poll-countdown"></span>
      </button>`;
  }

  /** 只更新动态文本（电量 / 倒计时 / 状态），不重建视图，避免打断交互 */
  patchShellLive() {
    const b = this.state.battery;
    const dev = this.state.device;
    const sideBat = document.querySelector('[data-live="side-bat"]');
    if (sideBat) sideBat.innerHTML = this._sideBatteryHtml(b);

    const topRight = document.querySelector('[data-live="top-right"]');
    if (topRight && dev) {
      const batPct = topRight.querySelector('.pill-bat-pct');
      if (batPct) batPct.textContent = b.percent === null || b.percent === undefined ? '—' : `${b.percent}%`;
      const batBtn = topRight.querySelector('.pill-bat');
      if (batBtn) batBtn.dataset.level = this._batLevel(b);
      const cd = topRight.querySelector('[data-live="poll-countdown"]');
      if (cd) {
        if (b.paused) cd.textContent = '· 已暂停';
        else if (b.polling) cd.textContent = '· 读取中';
        else if (b.nextPollAt) cd.textContent = `· ${fmtRemainShort(Math.max(0, Math.ceil((b.nextPollAt - Date.now()) / 1000)))}`;
        else cd.textContent = '';
      }
      const setNext = document.querySelector('[data-live="set-next"]');
      if (setNext) {
        if (b.paused || b.intervalSec <= 0) setNext.textContent = '不自动轮询';
        else if (b.nextPollAt) setNext.textContent = fmtRemain((b.nextPollAt - Date.now()) / 1000);
        else setNext.textContent = '等待中…';
      }
      const iconHost = topRight.querySelector('.pill-bat');
      if (iconHost) {
        const want = (b.charging ? 'bolt' : 'battery');
        if (iconHost.dataset.icon !== want) {
          iconHost.dataset.icon = want;
          iconHost.firstElementChild?.remove?.();
          iconHost.insertAdjacentHTML('afterbegin', ICONS[want]);
        }
      }
    } else if (topRight && !dev) {
      topRight.innerHTML = this._topRightHtml();
    }

    const pickLabel = document.querySelector('[data-live="pick-label"]');
    if (pickLabel) pickLabel.textContent = this.state.connecting ? '打开设备选择…' : '连接设备';
    const pickBtns = document.querySelectorAll('[data-action="pick-device"]');
    pickBtns.forEach((btn) => { btn.disabled = !!this.state.connecting; });

    this.reportNative();
  }
}

export const app = new App();

// 调试 / 自动化截图用
if (typeof window !== 'undefined') window.__weikavApp = app;
