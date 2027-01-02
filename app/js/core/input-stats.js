// 输入统计：按自然日记录按键次数，汇总今日 / 昨天 / 本周（周一起）/ 本月 / 总输入
// 仅保存每日次数与总数，不记录按下了哪些键；数据保存在本机（localStorage）。
//
// 数据来源：
// - 桌面版（Electron）：主进程用系统级键盘钩子统计整机按键次数，通过 IPC 批量上报增量；
//   钩子不可用（如被安全软件拦截）时自动回退为页面内 keydown 计数。
// - 浏览器版：只统计当前页面内的按键（页面失焦 / 隐藏时不计数）。

export const INPUT_STATS_KEY = 'weikav-local.inputStats.v1';
export const INPUT_STATS_KEEP_DAYS = 400;

/** 本地日期键 YYYY-MM-DD（按用户所在时区的自然日） */
export function dayKey(ts = Date.now()) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** 归一化本地存储中的数据，过滤非法日期与负数 */
export function normalizeInputStats(raw) {
  const out = { total: 0, days: {} };
  if (!raw || typeof raw !== 'object') return out;
  const days = raw.days && typeof raw.days === 'object' ? raw.days : {};
  let sum = 0;
  for (const [k, v] of Object.entries(days)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(k)) continue;
    const n = Math.floor(Number(v) || 0);
    if (n > 0) {
      out.days[k] = n;
      sum += n;
    }
  }
  // 总输入不小于仍在保留期内的每日累计（兼容旧数据 / 手工修正）
  out.total = Math.max(Math.floor(Number(raw.total) || 0), sum);
  return out;
}

/** 只保留最近 keepDays 天的日桶，避免本地存储无限增长（总输入不受影响） */
export function pruneInputStats(data, now = Date.now(), keepDays = INPUT_STATS_KEEP_DAYS) {
  if (!data?.days) return data;
  const cutoff = new Date(now);
  cutoff.setHours(0, 0, 0, 0);
  cutoff.setDate(cutoff.getDate() - (keepDays - 1));
  const cutoffKey = dayKey(cutoff.getTime());
  for (const k of Object.keys(data.days)) {
    if (k < cutoffKey) delete data.days[k];
  }
  return data;
}

/** 汇总数字：今天、昨天、本周（周一 00:00 起）、本月（1 日 00:00 起）、总输入 */
export function computeInputSummary(data, now = Date.now()) {
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const todayKey = dayKey(today.getTime());

  const y = new Date(today);
  y.setDate(y.getDate() - 1);
  const yesterdayKey = dayKey(y.getTime());

  const mon = new Date(today);
  mon.setDate(mon.getDate() - ((today.getDay() + 6) % 7)); // 周一为一周起点
  const weekKey = dayKey(mon.getTime());

  const monthStart = new Date(today.getFullYear(), today.getMonth(), 1);
  const monthKey = dayKey(monthStart.getTime());

  let todayN = 0;
  let yesterdayN = 0;
  let week = 0;
  let month = 0;
  const days = data?.days || {};
  for (const [k, v] of Object.entries(days)) {
    const n = Number(v) || 0;
    if (n <= 0) continue;
    if (k === todayKey) todayN += n;
    if (k === yesterdayKey) yesterdayN += n;
    if (k >= weekKey && k <= todayKey) week += n;
    if (k >= monthKey && k <= todayKey) month += n;
  }
  const total = Math.max(Math.floor(Number(data?.total) || 0), week, month, todayN + yesterdayN);
  return { today: todayN, yesterday: yesterdayN, week, month, total, todayKey };
}

/** 千分位数字，例如 12,345 */
export function formatInputCount(n) {
  const v = Math.max(0, Math.floor(Number(n) || 0));
  try { return v.toLocaleString('zh-CN'); } catch { return String(v); }
}

/**
 * 输入统计管理器：管理开关、数据源（系统级 / 页面内）、持久化与变更通知。
 * 自身不依赖 DOM 视图；视图通过 onChange(summary, status) 或 bus 事件刷新。
 */
export class InputStatsManager {
  constructor({ native = null, now = () => Date.now(), onChange = null } = {}) {
    this.native = native && typeof native.setInputStatsEnabled === 'function' ? native : null;
    this.authoritative = !!(this.native && typeof this.native.getInputStats === 'function' && typeof this.native.onInputSync === 'function');
    this.now = now;
    this.onChange = onChange;
    this.data = this._load();
    this.enabled = false;
    this.ignoreKeyRepeat = true;
    this.elevated = false;
    this.source = this.native ? 'global' : 'page';
    // 桌面端等待主进程回执（null）；浏览器版没有系统级钩子（false）
    this.hookAvailable = this.native ? null : false;
    this._pageAttached = false;
    this._unsubs = [];
    this._saveTimer = null;
    this._emitTimer = null;
    this._dirty = false;
    this._lastDay = dayKey(this.now());

    this._onPageKeyDown = (e) => {
      if (this.ignoreKeyRepeat && e?.repeat) return;
      this.add(1);
    };
    this._onPageHide = () => this.flush();

    if (this.native) {
      if (this.authoritative) {
        this._unsubs.push(this.native.onInputSync((p) => this._onNativeSync(p)));
        this._bootstrapNative();
      } else {
        if (typeof this.native.onInputCount === 'function') {
          this._unsubs.push(this.native.onInputCount((p) => this._onNativeCount(p)));
        }
        if (typeof this.native.onInputStatus === 'function') {
          this._unsubs.push(this.native.onInputStatus((p) => this._onNativeStatus(p)));
        }
      }
    }
    if (typeof window !== 'undefined' && window.addEventListener) {
      window.addEventListener('pagehide', this._onPageHide);
    }
  }

  /** 桌面端初始化：将旧 localStorage 历史无损合并到主进程文件存储，并拉取主进程权威快照 */
  async _bootstrapNative() {
    try {
      const localRaw = this._readLocalRaw();
      if (localRaw && typeof this.native.mergeLegacyInputStats === 'function') {
        const merged = await this.native.mergeLegacyInputStats(localRaw);
        if (merged) {
          this._onNativeSync(merged);
          // 合并成功后清除旧 localStorage 副本，避免后续清空统计后被旧数据复活
          try { if (typeof localStorage !== 'undefined') localStorage.removeItem(INPUT_STATS_KEY); } catch { /* ignore */ }
          return;
        }
      }
      const snap = await this.native.getInputStats();
      if (snap) this._onNativeSync(snap);
    } catch (err) {
      console.warn('[input-stats] 同步主进程统计失败：', err);
    }
  }

  /** 是否为桌面端（拥有系统级键盘监听能力） */
  get isDesktop() {
    return !!this.native;
  }

  _readLocalRaw() {
    try {
      let raw = typeof localStorage !== 'undefined'
        ? JSON.parse(localStorage.getItem(INPUT_STATS_KEY) || 'null')
        : null;
      // 桌面端一次性迁移：首次读到空时取回旧 origin 的输入统计
      if (!raw && typeof window !== 'undefined' && window.weikavLegacy?.inputStats) {
        const legacy = window.weikavLegacy.inputStats;
        if (legacy && typeof legacy === 'object' && legacy.v === 1 && legacy.days && typeof legacy.days === 'object') {
          raw = legacy;
        }
      }
      return raw;
    } catch {
      return null;
    }
  }

  _load() {
    try {
      const raw = this._readLocalRaw();
      if (raw && !this.authoritative && typeof localStorage !== 'undefined') {
        try { localStorage.setItem(INPUT_STATS_KEY, JSON.stringify(raw)); } catch { /* ignore */ }
      }
      return normalizeInputStats(raw);
    } catch {
      return normalizeInputStats(null);
    }
  }

  _write() {
    if (this.authoritative) return; // 桌面端由主进程原子落盘，不在渲染层重复写 localStorage
    try {
      if (typeof localStorage === 'undefined') return;
      pruneInputStats(this.data, this.now());
      localStorage.setItem(INPUT_STATS_KEY, JSON.stringify({
        v: 1,
        total: this.data.total,
        days: this.data.days,
        updatedAt: this.now(),
      }));
    } catch { /* 存储不可用（隐私模式 / 配额）时仅保留内存统计 */ }
  }

  _saveNow() {
    this._dirty = false;
    clearTimeout(this._saveTimer);
    this._saveTimer = null;
    this._write();
  }

  _scheduleSave() {
    if (this.authoritative) return;
    this._dirty = true;
    if (this._saveTimer) return;
    this._saveTimer = setTimeout(() => this._saveNow(), 1200);
  }

  /** 立即落盘（退出 / 隐藏页面时调用） */
  flush() {
    if (this._dirty) this._saveNow();
  }

  _emit() {
    try { this.onChange?.(this.summary(), this.status()); } catch (err) { console.error('[input-stats]', err); }
  }

  _emitNow() {
    clearTimeout(this._emitTimer);
    this._emitTimer = null;
    this._emit();
  }

  _emitLater() {
    if (this._emitTimer) return;
    this._emitTimer = setTimeout(() => {
      this._emitTimer = null;
      this._emit();
    }, 140);
  }

  summary() {
    return computeInputSummary(this.data, this.now());
  }

  status() {
    const source = this.enabled ? (this.native ? this.source : 'page') : 'off';
    return {
      enabled: this.enabled,
      ignoreKeyRepeat: this.ignoreKeyRepeat,
      elevated: this.elevated,
      source,
      desktop: this.isDesktop,
      hookAvailable: this.hookAvailable,
    };
  }

  /** 开启 / 关闭长按连发去重 */
  setIgnoreKeyRepeat(on) {
    const want = !!on;
    this.ignoreKeyRepeat = want;
    if (this.authoritative && typeof this.native.setInputStatsConfig === 'function') {
      this.native.setInputStatsConfig({ ignoreKeyRepeat: want })
        .then((p) => { if (p) this._onNativeSync(p); })
        .catch(() => {});
    }
    this._emitNow();
    return this.status();
  }

  /** 开启 / 关闭统计（关闭只停止计数，历史数据保留） */
  setEnabled(on) {
    const want = !!on;
    this.enabled = want;
    if (want) {
      if (this.native) {
        if (this.hookAvailable === false) {
          this.source = 'page';
          this._attachPage();
        } else {
          this.source = 'global';
          this._detachPage();
        }
        if (this.authoritative && typeof this.native.setInputStatsConfig === 'function') {
          this.native.setInputStatsConfig({ enabled: true, ignoreKeyRepeat: this.ignoreKeyRepeat })
            .then((p) => { if (p) this._onNativeSync(p); })
            .catch(() => this._fallbackToPage());
        } else {
          try { this.native.setInputStatsEnabled(true); } catch { this._fallbackToPage(); }
        }
      } else {
        this.source = 'page';
        this._attachPage();
      }
    } else {
      if (this.native) {
        if (this.authoritative && typeof this.native.setInputStatsConfig === 'function') {
          this.native.setInputStatsConfig({ enabled: false })
            .then((p) => { if (p) this._onNativeSync(p); })
            .catch(() => {});
        } else {
          try { this.native.setInputStatsEnabled(false); } catch { /* ignore */ }
        }
      }
      this._detachPage();
      this.source = this.native ? 'global' : 'page';
    }
    this.flush();
    this._emitNow();
    return this.status();
  }

  _fallbackToPage() {
    this.hookAvailable = false;
    this.source = 'page';
    if (this.enabled) this._attachPage();
  }

  _attachPage() {
    if (this._pageAttached || typeof window === 'undefined' || !window.addEventListener) return;
    window.addEventListener('keydown', this._onPageKeyDown, true);
    this._pageAttached = true;
  }

  _detachPage() {
    if (!this._pageAttached || typeof window === 'undefined' || !window.removeEventListener) return;
    window.removeEventListener('keydown', this._onPageKeyDown, true);
    this._pageAttached = false;
  }

  _onNativeSync(payload) {
    if (!payload || typeof payload !== 'object') return;
    if (payload.data) {
      this.data = normalizeInputStats(payload.data);
    }
    if (typeof payload.ignoreKeyRepeat === 'boolean') {
      this.ignoreKeyRepeat = payload.ignoreKeyRepeat;
    }
    if (typeof payload.elevated === 'boolean') {
      this.elevated = payload.elevated;
    }
    if (payload.available !== null && payload.available !== undefined) {
      this.hookAvailable = !!payload.available;
    }
    if (!this.enabled) {
      this.source = 'global';
      this._detachPage();
    } else if (this.hookAvailable === false) {
      this.source = 'page';
      this._attachPage();
    } else {
      this.source = 'global';
      this._detachPage();
    }
    this._emitNow();
  }

  _onNativeCount(payload) {
    if (this.authoritative) return;
    const n = Math.floor(Number(payload?.count) || 0);
    if (n > 0) this.add(n);
  }

  _onNativeStatus(payload) {
    if (this.authoritative) return;
    if (!payload || typeof payload !== 'object') return;
    if (payload.enabled === false) {
      if (!this.enabled) this.source = this.native ? 'global' : 'page';
      return;
    }
    const avail = !!payload.available;
    this.hookAvailable = avail;
    if (!this.enabled) {
      this.source = this.native ? 'global' : 'page';
      this._detachPage();
    } else if (avail) {
      this.source = 'global';
      this._detachPage();
    } else {
      this.source = 'page';
      this._attachPage();
    }
    this._emitNow();
  }

  /** 记入 n 次按键（按当前本地日期归桶） */
  add(n) {
    const add = Math.floor(Number(n) || 0);
    if (add <= 0) return;
    const ts = this.now();
    const key = dayKey(ts);
    if (key !== this._lastDay) this._lastDay = key;
    this.data.days[key] = (this.data.days[key] || 0) + add;
    this.data.total += add;
    this._scheduleSave();
    this._emitLater();
  }

  /** 日期翻转检查：由界面的定时器每秒调用，跨过 0 点后自动把「今日」归零并刷新 */
  tick() {
    const key = dayKey(this.now());
    if (key !== this._lastDay) {
      this._lastDay = key;
      this._emitNow();
    }
  }

  /** 清空全部统计（今日 / 昨天 / 本周 / 本月 / 总输入归零） */
  reset() {
    this.data = { total: 0, days: {} };
    try { if (typeof localStorage !== 'undefined') localStorage.removeItem(INPUT_STATS_KEY); } catch { /* ignore */ }
    if (this.authoritative && typeof this.native.resetInputStats === 'function') {
      this.native.resetInputStats()
        .then((p) => { if (p) this._onNativeSync(p); })
        .catch(() => {});
    } else {
      this._dirty = true;
      this._saveNow();
    }
    this._emitNow();
  }

  dispose() {
    this.flush();
    for (const off of this._unsubs) {
      try { if (typeof off === 'function') off(); } catch { /* ignore */ }
    }
    this._unsubs = [];
    this._detachPage();
    if (typeof window !== 'undefined' && window.removeEventListener) {
      window.removeEventListener('pagehide', this._onPageHide);
    }
    clearTimeout(this._emitTimer);
    this._emitTimer = null;
  }
}
