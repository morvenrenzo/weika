import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { InputStatsManager, computeInputSummary } from '../app/js/core/input-stats.js';

const require = createRequire(import.meta.url);
const { InputStatsStore, dayKey } = require('../electron/input-stats-store.cjs');

function makeTmpFile(name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'weikav-stats-test-'));
  return { dir, filePath: path.join(dir, name) };
}

test('长按连发过滤：按住同一键触发 50 次 keydown 仅计 1 次，松开再按计第 2 次', () => {
  let now = new Date(2026, 11, 30, 10, 0, 0, 0).getTime();
  const store = new InputStatsStore({ now: () => now, ignoreKeyRepeat: true, emitDelayMs: 0 });

  assert.equal(store.recordKeyDown({ keycode: 17 }), true); // 初次按下 W
  now += 500; // Windows 首次连发延迟
  for (let i = 0; i < 49; i++) {
    assert.equal(store.recordKeyDown({ keycode: 17 }), false);
    now += 33; // ~30Hz 连发
  }
  assert.equal(store.data.total, 1);

  // 同时按下另一个键 Space（keycode 57），互不干扰
  assert.equal(store.recordKeyDown({ keycode: 57 }), true);
  assert.equal(store.data.total, 2);

  // 松开 W 后再次按下 W，应正常计为第 3 次
  store.recordKeyUp({ keycode: 17 });
  now += 40;
  assert.equal(store.recordKeyDown({ keycode: 17 }), true);
  assert.equal(store.data.total, 3);
});

test('丢 keyup 自愈：超过 1500ms 未收到连发时自动识别为新按下', () => {
  let now = new Date(2026, 11, 30, 10, 0, 0, 0).getTime();
  const store = new InputStatsStore({ now: () => now, ignoreKeyRepeat: true, repeatTimeoutMs: 1500, emitDelayMs: 0 });

  assert.equal(store.recordKeyDown({ keycode: 30 }), true);
  // 模拟焦点切入 UAC 导致 keyup 丢失，2 秒后再次按下同一键
  now += 2000;
  assert.equal(store.recordKeyDown({ keycode: 30 }), true);
  assert.equal(store.data.total, 2);
});

test('关闭长按连发去重后，每次 keydown 都计入', () => {
  let now = new Date(2026, 11, 30, 10, 0, 0, 0).getTime();
  const store = new InputStatsStore({ now: () => now, ignoreKeyRepeat: false, emitDelayMs: 0 });

  for (let i = 0; i < 5; i++) {
    assert.equal(store.recordKeyDown({ keycode: 14 }), true);
    now += 33;
  }
  assert.equal(store.data.total, 5);
});

test('跨午夜精准归桶：23:59:59.950 与 00:00:00.050 分别落入两天', () => {
  const beforeMid = new Date(2026, 11, 30, 23, 59, 59, 950).getTime();
  const afterMid = new Date(2026, 11, 31, 0, 0, 0, 50).getTime();
  let now = beforeMid;
  const store = new InputStatsStore({ now: () => now, emitDelayMs: 0 });

  store.recordKeyDown({ keycode: 30 });
  store.recordKeyUp({ keycode: 30 });
  now = afterMid;
  store.recordKeyDown({ keycode: 30 });
  store.recordKeyUp({ keycode: 30 });

  assert.equal(store.data.days[dayKey(beforeMid)], 1);
  assert.equal(store.data.days[dayKey(afterMid)], 1);
  assert.equal(store.data.total, 2);

  const summary = computeInputSummary(store.snapshot(), afterMid);
  assert.equal(summary.today, 1);
  assert.equal(summary.yesterday, 1);
  assert.equal(summary.total, 2);
});

test('原子落盘与主文件损坏自动从 .bak 恢复', () => {
  const { dir, filePath } = makeTmpFile('input-stats.json');
  try {
    const t = new Date(2026, 11, 30, 12, 0, 0).getTime();
    const s1 = new InputStatsStore({ filePath, now: () => t, emitDelayMs: 0 });
    s1.add(10, t);
    assert.equal(s1.flushSync(), true);
    // 再写入一次以生成有效的 .bak 备份
    s1.add(5, t);
    assert.equal(s1.flushSync(), true);
    assert.equal(fs.existsSync(`${filePath}.bak`), true);

    // 模拟异常断电导致主文件损坏
    fs.writeFileSync(filePath, '{corrupted_json', 'utf8');

    const s2 = new InputStatsStore({ filePath, now: () => t, emitDelayMs: 0 });
    assert.equal(s2.recoveredFromBackup, true);
    assert.equal(s2.data.total, 10);
    // 恢复后主文件已自动修复为合法 JSON
    const repaired = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    assert.equal(repaired.total, 10);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('旧 localStorage 数据无损合并：不丢旧记录也不重复叠加', () => {
  const { dir, filePath } = makeTmpFile('input-stats.json');
  try {
    const t = new Date(2026, 11, 30, 12, 0, 0).getTime();
    const store = new InputStatsStore({ filePath, now: () => t, emitDelayMs: 0 });
    store.add(20, t);

    const legacy = { v: 1, total: 613, days: { '2026-12-30': 613, '2026-12-29': 100 } };
    assert.equal(store.mergeLegacy(legacy), true);
    assert.equal(store.data.days['2026-12-30'], 613);
    assert.equal(store.data.days['2026-12-29'], 100);
    assert.equal(store.data.total, 713);

    // 重复合并同一份旧数据不应叠加
    assert.equal(store.mergeLegacy(legacy), false);
    assert.equal(store.data.total, 713);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('浏览器回退模式过滤 KeyboardEvent.repeat', () => {
  const listeners = new Map();
  const prevWindow = globalThis.window;
  globalThis.window = {
    addEventListener(type, fn) { listeners.set(type, fn); },
    removeEventListener(type) { listeners.delete(type); },
  };
  try {
    const mgr = new InputStatsManager({ now: () => new Date(2026, 11, 30, 12, 0, 0).getTime() });
    mgr.setIgnoreKeyRepeat(true);
    mgr.setEnabled(true);
    const onKeyDown = listeners.get('keydown');
    assert.equal(typeof onKeyDown, 'function');

    onKeyDown({ repeat: false });
    onKeyDown({ repeat: true });
    onKeyDown({ repeat: true });
    assert.equal(mgr.summary().today, 1);

    mgr.setIgnoreKeyRepeat(false);
    onKeyDown({ repeat: true });
    assert.equal(mgr.summary().today, 2);
    mgr.dispose();
  } finally {
    globalThis.window = prevWindow;
  }
});
