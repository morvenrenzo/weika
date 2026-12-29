// 主进程权威输入统计存储：长按连发去重 + 实时自然日归桶 + 原子写盘与 .bak 容灾
// 只统计按键次数，不持久化、不记录任何具体按键内容。
const fs = require('node:fs');
const path = require('node:path');

const INPUT_STATS_KEEP_DAYS = 400;
const DEFAULT_REPEAT_TIMEOUT_MS = 1500;
const DEFAULT_SAVE_DELAY_MS = 1000;
const DEFAULT_EMIT_DELAY_MS = 150;

/** 本地日期键 YYYY-MM-DD（按当前系统时区） */
function dayKey(ts = Date.now()) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** 归一化存储数据，过滤非法日期与负数 */
function normalizeInputStats(raw) {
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
  out.total = Math.max(Math.floor(Number(raw.total) || 0), sum);
  return out;
}

/** 只保留最近 keepDays 天的日桶，避免文件无限增长（总输入不受影响） */
function pruneInputStats(data, now = Date.now(), keepDays = INPUT_STATS_KEEP_DAYS) {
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

/** 从事件提取临时按键标识（仅驻留内存用于防长按连发，绝不落盘或打印） */
function extractKeyId(event) {
  if (!event || typeof event !== 'object') return null;
  const kc = Number(event.keycode);
  if (Number.isFinite(kc) && kc !== 0) return kc;
  const rc = Number(event.rawcode);
  if (Number.isFinite(rc) && rc !== 0) return -rc;
  return null;
}

function tryReadJsonFile(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return null;
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed;
    }
  } catch { /* ignore corrupted file */ }
  return null;
}

class InputStatsStore {
  constructor({
    filePath = null,
    now = () => Date.now(),
    onChange = null,
    ignoreKeyRepeat = true,
    repeatTimeoutMs = DEFAULT_REPEAT_TIMEOUT_MS,
    saveDelayMs = DEFAULT_SAVE_DELAY_MS,
    emitDelayMs = DEFAULT_EMIT_DELAY_MS,
    keepDays = INPUT_STATS_KEEP_DAYS,
  } = {}) {
    this.filePath = filePath;
    this.bakPath = filePath ? `${filePath}.bak` : null;
    this.now = now;
    this.onChange = onChange;
    this.ignoreKeyRepeat = ignoreKeyRepeat !== false;
    this.repeatTimeoutMs = Math.max(200, Number(repeatTimeoutMs) || DEFAULT_REPEAT_TIMEOUT_MS);
    this.saveDelayMs = Math.max(0, Number(saveDelayMs) || DEFAULT_SAVE_DELAY_MS);
    this.emitDelayMs = Math.max(0, Number(emitDelayMs) || DEFAULT_EMIT_DELAY_MS);
    this.keepDays = keepDays;

    // 临时内存按住表：keyId -> 最近一次 keydown 时间戳（不落盘、不记录键值）
    this._pressedKeys = new Map();
    this._dirty = false;
    this._saveTimer = null;
    this._emitTimer = null;
    this.recoveredFromBackup = false;

    this.data = this._load();
  }

  _load() {
    if (!this.filePath) return normalizeInputStats(null);
    const primary = tryReadJsonFile(this.filePath);
    if (primary) return normalizeInputStats(primary);
    const backup = tryReadJsonFile(this.bakPath);
    if (backup) {
      this.recoveredFromBackup = true;
      const norm = normalizeInputStats(backup);
      // 从备份恢复后立刻写回主文件
      this.data = norm;
      this._dirty = true;
      this.flushSync();
      return norm;
    }
    return normalizeInputStats(null);
  }

  setIgnoreKeyRepeat(enabled) {
    const want = !!enabled;
    if (this.ignoreKeyRepeat === want) return;
    this.ignoreKeyRepeat = want;
    if (!want) this._pressedKeys.clear();
  }

  /**
   * 处理一次系统级 keydown：
   * - 开启 ignoreKeyRepeat 时：若该键已在按住表且距离上次 keydown <= repeatTimeoutMs（默认 1500ms），
   *   判定为 Windows 长按自动连发，刷新时间戳但不重复计数；
   * - 若距离上次 keydown > repeatTimeoutMs，说明上次 keyup 可能被 UAC/提权窗口吞掉，自动自愈计入新按下。
   * @returns {boolean} 是否实际计入了本次按键
   */
  recordKeyDown(event) {
    const ts = this.now();
    const keyId = extractKeyId(event);
    if (this.ignoreKeyRepeat && keyId !== null) {
      const prev = this._pressedKeys.get(keyId);
      if (prev !== undefined && (ts - prev) >= 0 && (ts - prev) <= this.repeatTimeoutMs) {
        this._pressedKeys.set(keyId, ts);
        return false;
      }
      this._pressedKeys.set(keyId, ts);
    } else if (keyId !== null) {
      this._pressedKeys.set(keyId, ts);
    }
    this.add(1, ts);
    return true;
  }

  /** 处理一次系统级 keyup，释放按住状态 */
  recordKeyUp(event) {
    const keyId = extractKeyId(event);
    if (keyId !== null) this._pressedKeys.delete(keyId);
  }

  /** 锁屏 / 休眠 / 唤醒 / 重建钩子时清空内存按住表，防止卡键 */
  clearPressedKeys() {
    this._pressedKeys.clear();
  }

  /** 按指定时间戳精准归入自然日桶 */
  add(n, ts = this.now()) {
    const count = Math.floor(Number(n) || 0);
    if (count <= 0) return;
    const key = dayKey(ts);
    this.data.days[key] = (this.data.days[key] || 0) + count;
    this.data.total += count;
    this._scheduleSave();
    this._emitLater();
  }

  /** 无损合并旧版 localStorage 统计（每日取最大值，既不丢旧数据也不重复叠加） */
  mergeLegacy(raw) {
    const legacy = normalizeInputStats(raw);
    if (legacy.total <= 0 && !Object.keys(legacy.days).length) return false;
    let changed = false;
    for (const [k, v] of Object.entries(legacy.days)) {
      const cur = this.data.days[k] || 0;
      if (v > cur) {
        this.data.days[k] = v;
        changed = true;
      }
    }
    const daySum = Object.values(this.data.days).reduce((acc, v) => acc + v, 0);
    const nextTotal = Math.max(this.data.total, legacy.total, daySum);
    if (nextTotal > this.data.total) {
      this.data.total = nextTotal;
      changed = true;
    }
    if (changed) {
      this._dirty = true;
      this.flushSync();
      this._emitNow();
    }
    return changed;
  }

  /** 清空全部统计 */
  reset() {
    this.data = { total: 0, days: {} };
    this._pressedKeys.clear();
    this._dirty = true;
    this.flushSync();
    this._emitNow();
  }

  /** 返回用于 IPC 传输的干净快照 */
  snapshot() {
    return {
      v: 1,
      total: this.data.total,
      days: { ...this.data.days },
      updatedAt: this.now(),
    };
  }

  _scheduleSave() {
    this._dirty = true;
    if (!this.filePath || this._saveTimer) return;
    this._saveTimer = setTimeout(() => {
      this._saveTimer = null;
      this.flushSync();
    }, this.saveDelayMs);
  }

  /** 原子写盘（.tmp -> .bak 备份旧版 -> rename 覆盖主文件） */
  flushSync() {
    if (this._saveTimer) {
      clearTimeout(this._saveTimer);
      this._saveTimer = null;
    }
    if (!this._dirty || !this.filePath) return false;
    this._dirty = false;
    try {
      pruneInputStats(this.data, this.now(), this.keepDays);
      const dir = path.dirname(this.filePath);
      fs.mkdirSync(dir, { recursive: true });
      const payload = JSON.stringify({
        v: 1,
        total: this.data.total,
        days: this.data.days,
        updatedAt: this.now(),
      });
      const tmpPath = `${this.filePath}.${process.pid}.tmp`;
      fs.writeFileSync(tmpPath, payload, 'utf8');
      if (this.bakPath && fs.existsSync(this.filePath)) {
        try {
          // 仅当现主文件可正常解析时才覆盖 .bak，避免坏文件污染备份
          if (tryReadJsonFile(this.filePath)) {
            fs.copyFileSync(this.filePath, this.bakPath);
          }
        } catch { /* ignore backup copy failure */ }
      }
      try {
        fs.renameSync(tmpPath, this.filePath);
      } catch {
        // Windows 偶发杀软短锁文件时兜底直写
        fs.writeFileSync(this.filePath, payload, 'utf8');
        try { fs.unlinkSync(tmpPath); } catch { /* ignore */ }
      }
      return true;
    } catch (err) {
      this._dirty = true;
      console.warn('[input-stats] 落盘失败：', err?.message || err);
      return false;
    }
  }

  _emitNow() {
    if (this._emitTimer) {
      clearTimeout(this._emitTimer);
      this._emitTimer = null;
    }
    try { this.onChange?.(this.snapshot()); } catch (err) { console.error('[input-stats]', err); }
  }

  _emitLater() {
    if (this._emitTimer) return;
    if (this.emitDelayMs <= 0) {
      this._emitNow();
      return;
    }
    this._emitTimer = setTimeout(() => {
      this._emitTimer = null;
      this._emitNow();
    }, this.emitDelayMs);
  }

  dispose() {
    if (this._emitTimer) {
      clearTimeout(this._emitTimer);
      this._emitTimer = null;
    }
    this.flushSync();
    this._pressedKeys.clear();
  }
}

module.exports = {
  INPUT_STATS_KEEP_DAYS,
  dayKey,
  normalizeInputStats,
  pruneInputStats,
  extractKeyId,
  InputStatsStore,
};
