// 设置页：电量策略、外观、设备管理与扩展说明
import { DEVICE_PROFILES } from '../data/device-profiles.js';
import { RESERVED_DEVICES } from '../data/reserved-devices.js';
import { ICONS, esc, fmtAgo, fmtTime, fmtPollSec, fmtRemain } from '../core/ui.js';
import { formatInputCount } from '../core/input-stats.js';

const POLL_OPTIONS = [
  { val: 30, label: '30 秒' },
  { val: 60, label: '60 秒' },
  { val: 120, label: '2 分钟' },
  { val: 300, label: '5 分钟' },
  { val: 1800, label: '30 分钟' },
  { val: 3600, label: '1 小时' },
  { val: 18000, label: '5 小时' },
  { val: 0, label: '仅手动' },
];

const CAP_LABELS = [
  ['battery', '电量'],
  ['lighting', '灯效'],
  ['keymap', '改键'],
  ['macros', '宏'],
  ['advancedKeys', '高级键'],
];

export const SettingsView = {
  id: 'settings',
  label: '设置',
  icon: ICONS.settings,
  title: '设置',
  subtitle: () => '电量策略 · 外观 · 设备管理',
  needsDevice: false,

  render(ctx) {
    const { state, settings, app } = ctx;
    const dev = state.device;
    const pid = dev ? dev.profile.pid : null;
    const isDesktop = !!app.inputStats?.isDesktop;
    const autoStart = state.autoStart || { supported: false, enabled: false, startMinimized: true };

    return `
      <div class="settings">
        ${isDesktop ? `
        <section class="panel set-panel">
          <div class="panel-head">
            <h3>${ICONS.bolt}<span>系统与启动</span></h3>
            <div class="head-actions">
              <span class="priv-pill ${autoStart.runningElevated ? 'is-admin' : ''}" data-live="priv-pill">${autoStart.runningElevated ? '当前：管理员权限（已突破 UIPI）' : '当前：普通用户权限'}</span>
              ${!autoStart.runningElevated ? `<button class="btn ghost xs" data-action="relaunch-admin" type="button" title="以管理员权限重新启动当前驱动，立即支持提权窗口按键统计"><span>以管理员重启</span></button>` : ''}
            </div>
          </div>

          <div class="set-row">
            <div class="set-label">
              <strong>开机自动启动</strong>
              <span data-live="autostart-desc">${autoStart.enabled && autoStart.elevated ? '已通过 Windows 计划任务以管理员最高权限 0 延迟秒启（开机无 UAC 弹窗）。' : '优先通过当前用户级 Windows 计划任务在登录时 0 延迟秒启（跳过系统 1 分钟启动节流，无 UAC 弹窗）。'}</span>
            </div>
            <button class="switch ${autoStart.enabled ? 'on' : ''}" data-toggle="autoStart" role="switch" aria-checked="${autoStart.enabled}" aria-label="开机自动启动"><i></i></button>
          </div>

          <div class="set-row">
            <div class="set-label">
              <strong>以管理员权限开机自启（突破 UIPI）</strong>
              <span>首次开启时会弹出一次官方 Windows UAC 授权写入最高权限计划任务，之后每次开机 <strong>0 延迟、无弹窗</strong> 以管理员运行，可统计 WeGame、管理员终端等提权窗口内的按键（若游戏反作弊驱动主动屏蔽用户态钩子则以反作弊策略为准）。</span>
            </div>
            <button class="switch ${autoStart.enabled && autoStart.elevated ? 'on' : ''}" data-toggle="autoStartElevated" role="switch" aria-checked="${!!(autoStart.enabled && autoStart.elevated)}" aria-label="以管理员权限开机自启"><i></i></button>
          </div>

          ${autoStart.enabled && autoStart.elevated && autoStart.pathMatches === false ? `
          <div class="set-row set-row-warn">
            <div class="set-label">
              <strong>更新开机自启程序路径</strong>
              <span>检测到你已升级到新版本，点击右侧按钮授权一次 UAC 即可把最高权限自启任务同步到当前版本。</span>
            </div>
            <button class="btn primary xs" data-action="sync-autostart-path" type="button"><span>同步到当前版本</span></button>
          </div>` : ''}

          <div class="set-row ${autoStart.enabled ? '' : 'is-dim'}">
            <div class="set-label">
              <strong>开机自启时隐藏到系统托盘</strong>
              <span>开机时不弹出主窗口，直接在托盘静默连接键盘、显示电量并立即开始输入统计。</span>
            </div>
            <button class="switch ${autoStart.startMinimized ? 'on' : ''}" data-toggle="startMinimized" role="switch" aria-checked="${autoStart.startMinimized}" aria-label="开机自启时隐藏到系统托盘"><i></i></button>
          </div>
        </section>` : ''}

        <section class="panel set-panel">
          <div class="panel-head">
            <h3>${ICONS.battery}<span>电量刷新策略</span></h3>
            <span class="muted">读得准，也读得克制</span>
          </div>

          <div class="set-row">
            <div class="set-label">
              <strong>自动轮询间隔</strong>
              <span>兜底读取电量的频率。设备主动通知（插拔电源 / 休眠唤醒）不受此限制，会即时更新。</span>
            </div>
            <div class="segmented" data-set="pollSec">
              ${POLL_OPTIONS.map((o) => `<button data-val="${o.val}" class="${settings.pollSec === o.val ? 'on' : ''}">${o.label}</button>`).join('')}
            </div>
          </div>

          <div class="set-row">
            <div class="set-label">
              <strong>暂停自动轮询</strong>
              <span>暂停后只在连接时读取一次，之后需要手动点刷新；设备通知仍会更新电量。</span>
            </div>
            <button class="switch ${settings.paused ? 'on' : ''}" data-toggle="paused" role="switch" aria-checked="${settings.paused}" aria-label="暂停自动轮询"><i></i></button>
          </div>

          <div class="set-row">
            <div class="set-label">
              <strong>低电量提醒阈值</strong>
              <span>电量低于该值时弹出提醒（每个低电量周期只提醒一次）。</span>
            </div>
            <div class="segmented" data-set="lowThreshold">
              ${[10, 15, 20, 30].map((v) => `<button data-val="${v}" class="${settings.lowThreshold === v ? 'on' : ''}">${v}%</button>`).join('')}
            </div>
          </div>

          <div class="set-row">
            <div class="set-label">
              <strong>外观主题</strong>
              <span>深色更适合夜间桌面，浅色在明亮环境下更清晰。</span>
            </div>
            <div class="segmented" data-set="theme">
              ${[['dark', '深色'], ['light', '浅色'], ['auto', '跟随系统']].map(([v, l]) => `<button data-val="${v}" class="${settings.theme === v ? 'on' : ''}">${l}</button>`).join('')}
            </div>
          </div>

          <div class="battery-status" data-live="battery-status">
            ${this._statusHtml(ctx)}
          </div>
        </section>

        <section class="panel set-panel">
          <div class="panel-head">
            <h3>${ICONS.keyboard}<span>输入统计</span></h3>
            <span class="muted">只统计次数 · 不记录具体按键 · 不上传</span>
          </div>

          <div class="set-row">
            <div class="set-label">
              <strong>开启输入统计</strong>
              <span>桌面版在主进程系统级统计键盘按键次数（原子落盘 + 休眠唤醒自动恢复），用于概览页的今日 / 昨天 / 本周 / 本月 / 总输入；管理员权限窗口受 Windows 安全隔离限制不计数。关闭后立即停止计数，已有记录保留。</span>
            </div>
            <button class="switch ${settings.inputStatsEnabled !== false ? 'on' : ''}" data-toggle="inputStatsEnabled" role="switch" aria-checked="${settings.inputStatsEnabled !== false}" aria-label="开启输入统计"><i></i></button>
          </div>

          <div class="set-row">
            <div class="set-label">
              <strong>忽略长按连发（推荐）</strong>
              <span>按住同一个键不放（如长按 Backspace 或游戏中按住方向键）时，只按 1 次真实按键计入，避免 Windows 自动连发导致虚增几十次计数。</span>
            </div>
            <button class="switch ${settings.inputIgnoreKeyRepeat !== false ? 'on' : ''}" data-toggle="inputIgnoreKeyRepeat" role="switch" aria-checked="${settings.inputIgnoreKeyRepeat !== false}" aria-label="忽略长按连发"><i></i></button>
          </div>

          <div class="set-row">
            <div class="set-label">
              <strong>清空输入统计</strong>
              <span>把今日、昨天、本周、本月与总输入全部归零；不会影响改键、宏（快捷指令）、灯效等其他设置。</span>
            </div>
            <button class="btn ghost sm" data-action="reset-input-stats">${ICONS.reset}<span>清空统计</span></button>
          </div>

          <div class="battery-status">
            <div class="bs-item"><span class="k">今日输入</span><span class="v big" data-set-stats="today">—</span><span class="h">今天 00:00 起</span></div>
            <div class="bs-item"><span class="k">本周输入</span><span class="v" data-set-stats="week">—</span><span class="h">周一至今</span></div>
            <div class="bs-item"><span class="k">本月输入</span><span class="v" data-set-stats="month">—</span><span class="h">本月 1 日起</span></div>
            <div class="bs-item"><span class="k">总输入</span><span class="v" data-set-stats="total">—</span><span class="h">历史累计</span></div>
            <span class="stats-sync-note">实时同步概览页</span>
          </div>
        </section>

        <section class="panel set-panel">
          <div class="panel-head">
            <h3>${ICONS.chip}<span>设备管理</span></h3>
            <div class="head-actions">
              <button class="btn ghost sm" data-action="demo">${ICONS.light}<span>体验模式</span></button>
              <button class="btn primary sm" data-action="pick-device">${ICONS.plus}<span>通过 WebHID 添加设备</span></button>
            </div>
          </div>

          ${dev ? (() => { const skin = app.skinOf(dev.profile); return `
            <div class="cur-device">
              <button class="cur-thumb cur-style" data-action="open-style" data-model="${esc(dev.profile.model)}" type="button" title="查看 / 切换 ${esc(dev.profile.model)} 键盘配色">
                ${skin.image ? `<img src="${esc(skin.image)}" alt="${esc(dev.profile.model)} 键盘样式"/>` : `<span class="no-art">${esc(dev.profile.model)}</span>`}
                <span class="cur-style-tag">${ICONS.palette}<span>${skin.colorway ? esc(skin.colorway.name) : '换配色'}</span></span>
              </button>
              <div class="cur-meta">
                <strong>${esc(dev.profile.displayName)}${dev.demo ? '（体验）' : ''}</strong>
                <span>VID 0x${dev.profile.vid.toString(16).toUpperCase().padStart(4, '0')} · PID 0x${dev.profile.pid.toString(16).toUpperCase().padStart(4, '0')} · ${dev.profile.keyCount} 键</span>
                <div class="caps">
                  ${CAP_LABELS.filter(([k]) => dev.profile.capabilities?.[k]).map(([, l]) => `<span class="cap on">${l}</span>`).join('')}
                  ${CAP_LABELS.filter(([k]) => !dev.profile.capabilities?.[k]).map(([, l]) => `<span class="cap">${l} · 预留</span>`).join('')}
                </div>
              </div>
              <button class="btn ghost sm" data-action="disconnect">${ICONS.unplug}<span>断开</span></button>
            </div>`; })() : `<div class="empty-line">${ICONS.info}<span>当前未连接设备。可以用数据线或 2.4G 接收器连接键盘，或先进入体验模式。</span></div>`}

          <h4 class="sub-title">已支持型号 <span class="muted">${DEVICE_PROFILES.length} 个设备档案 · 按 VID / PID 自动匹配 · 点击外观可预览 / 选择官方配色</span></h4>
          <div class="table-wrap">
            <table class="dev-table">
              <thead><tr><th>型号</th><th>外观 / 配色</th><th>连接</th><th>VID : PID</th><th>按键</th><th>能力</th><th>状态</th></tr></thead>
              <tbody>
                ${DEVICE_PROFILES.map((p) => {
                  const skin = app.skinOf(p);
                  const cwCount = app.colorwayList(p).length;
                  return `
                  <tr class="${pid === p.pid ? 'active' : ''}">
                    <td><strong>${esc(p.model)}</strong></td>
                    <td>
                      <button class="row-style" data-action="open-style" data-model="${esc(p.model)}" type="button" title="${cwCount ? `查看 ${esc(p.model)} 的 ${cwCount} 款官网配色` : '查看键盘外观'}">
                        <span class="row-thumb is-render">${skin.image ? `<img src="${esc(skin.image)}" alt="${esc(p.model)} 键盘样式" loading="lazy" draggable="false"/>` : `<span class="no-art">${esc(p.model)}</span>`}</span>
                        <span class="row-style-t"><strong>${skin.colorway ? esc(skin.colorway.name) : '默认外观'}</strong><small>${cwCount ? `${cwCount} 款官网配色 ›` : '点击查看 ›'}</small></span>
                      </button>
                    </td>
                    <td><span class="tag ${p.transport === '24g' ? 'tag-24g' : ''}">${p.transport === '24g' ? '2.4G' : 'USB'}</span></td>
                    <td><code>0x${p.vid.toString(16).toUpperCase().padStart(4, '0')} : 0x${p.pid.toString(16).toUpperCase().padStart(4, '0')}</code></td>
                    <td>${p.keyCount}</td>
                    <td class="cap-cell">
                      ${CAP_LABELS.filter(([k]) => p.capabilities?.[k]).map(([, l]) => `<span class="cap on">${l}</span>`).join('')}
                      ${CAP_LABELS.filter(([k]) => !p.capabilities?.[k]).map(([, l]) => `<span class="cap">${l}</span>`).join('')}
                    </td>
                    <td>${pid === p.pid ? '<span class="state on">当前设备</span>' : '<span class="state">可用</span>'}</td>
                  </tr>`;
                }).join('')}
              </tbody>
            </table>
          </div>

          <h4 class="sub-title">预留设备位 <span class="muted">共 ${RESERVED_DEVICES.length} 个 · 追加配置后会自动出现在这里</span></h4>
          <div class="reserved-grid">
            ${RESERVED_DEVICES.map((r) => `
              <div class="reserved-card">
                <div class="rc-head">
                  <span class="rc-ico">${r.capabilities.lighting ? ICONS.light : ICONS.battery}</span>
                  <strong>${esc(r.displayName)}</strong>
                  <span class="tag tag-plan">预留</span>
                </div>
                <p>${esc(r.note || '')}</p>
                <div class="caps">
                  ${CAP_LABELS.filter(([k]) => r.capabilities?.[k]).map(([, l]) => `<span class="cap on">${l}</span>`).join('')}
                </div>
                <div class="rc-meta">电量策略：<code>${esc(r.battery?.strategy || 'notify')}</code> · 默认轮询 ${r.battery?.defaultPollSec ?? 60}s</div>
              </div>`).join('')}
          </div>

          <details class="howto">
            <summary>${ICONS.plus}<span>如何新增一台设备（开发说明）</span></summary>
            <div class="howto-body">
              <p>设备档案全部集中在 <code>app/js/data/device-profiles.js</code>，新增型号只需追加一条配置，界面（型号列表、改键布局、灯效范围、电量显示）会自动适配：</p>
              <pre><code>{
  id: 'weikav-mouse-x1', brand: 'WEIKAV', model: 'Mouse X1',
  displayName: 'Mouse X1 · 2.4G', transport: '24g',
  vid: 0x0C45, pid: 0xFEF9, image: 'assets/keyboards/xxx.png',
  keyCount: 0, rows: [],            // 键盘型号：二维数组，按键为 { v, n, c, kc }
  capabilities: { battery: true, lighting: true, keymap: false },
  battery: {
    strategy: 'keyboardDeviceInfo', // keyboardDeviceInfo / notify / custom
    infoOffset: 17,                 // GET_DEVICE_INFO 响应里电量字节的位置
    chargeOffset: 18,               // 充电状态字节位置
    defaultPollSec: 60,             // 兜底轮询间隔
    // strategy 为 custom 时提供 read(session) => { percent, charging }
  },
  status: 'ready'
}</code></pre>
              <p>若设备使用私有协议，可在 <code>app/js/core/keyboard-session.js</code> 里新增读取方法，并在档案的 <code>battery.read</code> 中调用；轮询频率、后台暂停、失败退避、低电量提醒由 <code>BatteryManager</code> 统一处理。</p>
            </div>
          </details>
        </section>

        <section class="panel set-panel about">
          <div class="panel-head"><h3>${ICONS.info}<span>关于</span></h3><span class="muted">v1.3.15 · 本地运行</span></div>
          <div class="about-grid">
            <div><span class="k">运行方式</span><span class="v">本地静态页面 + 本机 Node 静态服务，浏览器 WebHID 直接与键盘通信；桌面版托盘常驻，输入统计在本机监听键盘按键次数（不记录具体按键）</span></div>
            <div><span class="k">网络</span><span class="v">不发起任何外部请求；设备授权信息由浏览器保存在本地</span></div>
            <div><span class="k">通信协议</span><span class="v">0xAA / 0x55 帧 · 设备信息 0x10 · 灯效读写 0x13 / 0x23 · 键表读写 0x12 / 0x22 · 宏读写 0x15 / 0x25 · 板载配置切换 0x90 · 通知 0xFA</span></div>
            <div><span class="k">尚未实现</span><span class="v">音频律动、SOCD 以外的其它改键类型（DKS / RS / MPT）—— 已在导航与设备档案中预留位置</span></div>
          </div>
        </section>

        <div class="modal-mask" data-live="set-reset-stats-modal" aria-hidden="true">
          <div class="modal-card" role="dialog" aria-modal="true" aria-label="清空输入统计">
            <div class="modal-ico">${ICONS.reset}</div>
            <h3>清空输入统计</h3>
            <p>确定要清空全部输入统计吗？今日、昨天、本周、本月与总输入都会归零，且无法恢复。</p>
            <div class="modal-actions">
              <button class="btn ghost" data-stats-modal="cancel">取消</button>
              <button class="btn danger" data-stats-modal="confirm">${ICONS.check}<span>确定清空</span></button>
            </div>
          </div>
        </div>
      </div>`;
  },

  _statusHtml(ctx) {
    const { state, settings } = ctx;
    const b = state.battery;
    const dev = state.device;
    return `
      <div class="bs-item"><span class="k">上次更新</span><span class="v">${b.lastUpdated ? fmtTime(b.lastUpdated) : '—'}</span><span class="h">${fmtAgo(b.lastUpdated)}</span></div>
      <div class="bs-item"><span class="k">数据来源</span><span class="v">${esc(b.source || '—')}</span><span class="h">${b.fails ? `连续失败 ${b.fails} 次` : '状态正常'}</span></div>
      <div class="bs-item"><span class="k">下次轮询</span><span class="v" data-live="set-next">${!dev || settings.paused || !settings.pollSec ? '不自动轮询' : b.nextPollAt ? fmtRemain((b.nextPollAt - Date.now()) / 1000) : '等待中…'}</span><span class="h">${settings.paused ? '自动轮询已暂停' : !settings.pollSec ? '仅手动刷新' : `每 ${fmtPollSec(settings.pollSec)}`}</span></div>
      <div class="bs-item"><span class="k">当前电量</span><span class="v big">${b.percent === null || b.percent === undefined ? '—' : b.percent + '%'}</span><span class="h">${b.charging ? '充电中' : b.percent === null || b.percent === undefined ? '' : '电池供电'}</span></div>
      <button class="btn ghost sm" data-action="refresh-battery">${ICONS.refresh}<span>立即刷新</span></button>`;
  },

  mount(root, ctx) {
    const { app } = ctx;
    const statsModal = () => root.querySelector('[data-live="set-reset-stats-modal"]');
    const setStatsModal = (open) => {
      const m = statsModal();
      if (!m) return;
      m.classList.toggle('open', open);
      m.setAttribute('aria-hidden', open ? 'false' : 'true');
    };
    const paintStats = () => {
      const sum = app.inputStats?.summary();
      if (!sum) return;
      root.querySelectorAll('[data-set-stats]').forEach((el) => {
        el.textContent = formatInputCount(sum[el.dataset.setStats] || 0);
      });
    };
    const onClick = (e) => {
      // 清空统计确认弹窗
      const sm = e.target.closest('[data-stats-modal]')?.dataset.statsModal;
      if (sm === 'cancel' || e.target === statsModal()) {
        setStatsModal(false);
        return;
      }
      if (sm === 'confirm') {
        setStatsModal(false);
        app.resetInputStats();
        return;
      }
      // 分段选择
      const seg = e.target.closest('.segmented [data-val]');
      if (seg) {
        const host = seg.closest('[data-set]');
        const key = host?.dataset.set;
        if (!key) return;
        const raw = seg.dataset.val;
        const val = key === 'theme' ? raw : Number(raw);
        app.setSetting(key, val);
        return;
      }
      const tog = e.target.closest('[data-toggle]');
      if (tog) {
        const key = tog.dataset.toggle;
        if (key === 'inputStatsEnabled') {
          app.setInputStatsEnabled(!app.settings.inputStatsEnabled);
          return;
        }
        if (key === 'inputIgnoreKeyRepeat') {
          app.setInputIgnoreKeyRepeat(!(app.settings.inputIgnoreKeyRepeat !== false));
          return;
        }
        if (key === 'autoStart') {
          app.setAutoStartOption({ enabled: !app.state.autoStart?.enabled });
          return;
        }
        if (key === 'autoStartElevated') {
          const next = !(app.state.autoStart?.enabled && app.state.autoStart?.elevated);
          app.setAutoStartOption({ enabled: true, elevated: next });
          return;
        }
        if (key === 'startMinimized') {
          app.setAutoStartOption({ startMinimized: !(app.state.autoStart?.startMinimized !== false) });
          return;
        }
        app.setSetting(key, !ctx.settings[key]);
        return;
      }
      const actEl = e.target.closest('[data-action]');
      const act = actEl?.dataset.action;
      if (act === 'refresh-battery') app.refreshBattery();
      if (act === 'reset-input-stats') {
        setStatsModal(true);
        return;
      }
      if (act === 'pick-device') app.openDevicePicker();
      if (act === 'demo') app.startDemo();
      if (act === 'disconnect') app.disconnect();
      if (act === 'open-style') app.openColorwayModal?.(actEl.dataset.model || ctx.state.device?.profile);
      if (act === 'relaunch-admin') app.relaunchAsAdmin?.();
      if (act === 'sync-autostart-path') app.setAutoStartOption?.({ enabled: true, elevated: true });
    };
    root.addEventListener('click', onClick);
    ctx.onDispose(() => root.removeEventListener('click', onClick));
    // 输入统计数字实时更新（只改文本，不重建整页）
    paintStats();
    ctx.onDispose(ctx.bus.on('inputstats', paintStats));

    // 开机自启开关状态实时同步（并在打开设置页时重读一次系统登录项状态）
    const paintAutoStart = (as) => {
      const st = as || app.state.autoStart;
      if (!st) return;
      const btnOn = root.querySelector('[data-toggle="autoStart"]');
      if (btnOn) {
        btnOn.classList.toggle('on', !!st.enabled);
        btnOn.setAttribute('aria-checked', String(!!st.enabled));
      }
      const btnElev = root.querySelector('[data-toggle="autoStartElevated"]');
      if (btnElev) {
        const elevOn = !!(st.enabled && st.elevated);
        btnElev.classList.toggle('on', elevOn);
        btnElev.setAttribute('aria-checked', String(elevOn));
      }
      const btnMin = root.querySelector('[data-toggle="startMinimized"]');
      if (btnMin) {
        btnMin.classList.toggle('on', st.startMinimized !== false);
        btnMin.setAttribute('aria-checked', String(st.startMinimized !== false));
        btnMin.closest('.set-row')?.classList.toggle('is-dim', !st.enabled);
      }
      const priv = root.querySelector('[data-live="priv-pill"]');
      if (priv) {
        priv.classList.toggle('is-admin', !!st.runningElevated);
        priv.textContent = st.runningElevated ? '当前：管理员权限（已突破 UIPI）' : '当前：普通用户权限';
      }
      const desc = root.querySelector('[data-live="autostart-desc"]');
      if (desc) {
        desc.textContent = st.enabled && st.elevated
          ? '已通过 Windows 计划任务以管理员最高权限 0 延迟秒启（开机无 UAC 弹窗）。'
          : '优先通过当前用户级 Windows 计划任务在登录时 0 延迟秒启（跳过系统 1 分钟启动节流，无 UAC 弹窗）。';
      }
    };
    app.refreshAutoStartState();
    ctx.onDispose(ctx.bus.on('autostart', paintAutoStart));
    // 电量变化时刷新状态摘要（只替换这一块，不重建整页）
    ctx.onDispose(ctx.bus.on('battery', () => {
      const box = root.querySelector('[data-live="battery-status"]');
      if (box) box.innerHTML = this._statusHtml(ctx);
    }));
  },
};
