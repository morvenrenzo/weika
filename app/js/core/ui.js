// 轻量 UI 工具：图标、转义、时间格式、toast
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function pad2(n) {
  return String(n).padStart(2, '0');
}

export function fmtTime(ts) {
  if (!ts) return '—';
  const d = new Date(ts);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

export function fmtAgo(ts) {
  if (!ts) return '尚未读取';
  const s = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (s < 10) return '刚刚';
  if (s < 60) return `${s} 秒前`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} 分钟前`;
  const h = Math.floor(m / 60);
  return `${h} 小时前`;
}

export function fmtCountdown(ts) {
  if (!ts) return '';
  const s = Math.max(0, Math.ceil((ts - Date.now()) / 1000));
  if (s >= 60) return `${Math.floor(s / 60)}:${pad2(s % 60)}`;
  return `${s}s`;
}

/** 轮询间隔文案：30 秒 / 2 分钟 / 5 分钟 / 30 分钟 / 1 小时 / 5 小时 / 仅手动 */
export function fmtPollSec(sec) {
  const n = Math.round(Number(sec) || 0);
  if (n <= 0) return '仅手动';
  if (n < 60) return `${n} 秒`;
  if (n < 3600) return `${Math.round(n / 60)} 分钟`;
  const h = n / 3600;
  return `${Number.isInteger(h) ? h : +h.toFixed(1)} 小时`;
}

/** 距离下次轮询的中文倒计时：xx 秒后 / xx 分钟后 / x 小时 xx 分后 */
export function fmtRemain(sec) {
  const s = Math.max(0, Math.ceil(Number(sec) || 0));
  if (s < 60) return `${s} 秒后`;
  if (s < 3600) return `${Math.ceil(s / 60)} 分钟后`;
  const totalMin = Math.ceil(s / 60);
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return `${h} 小时${m ? ` ${pad2(m)} 分钟` : ''}后`;
}

/** 顶栏胶囊用的紧凑倒计时：45s / 30m / 1h / 4h59m */
export function fmtRemainShort(sec) {
  const s = Math.max(0, Math.ceil(Number(sec) || 0));
  if (s < 60) return `${s}s`;
  const totalMin = Math.ceil(s / 60);
  if (totalMin < 60) return `${totalMin}m`;
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return `${h}h${m ? `${pad2(m)}m` : ''}`;
}

export function hexToRgb(hex) {
  const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex || '');
  return m ? { r: parseInt(m[1], 16), g: parseInt(m[2], 16), b: parseInt(m[3], 16) } : { r: 255, g: 255, b: 255 };
}

export function rgbToHex(r, g, b) {
  return '#' + [r, g, b].map((v) => Math.max(0, Math.min(255, v | 0)).toString(16).padStart(2, '0')).join('');
}

/* ---------- 图标（20px 线性） ---------- */
const s = (paths, extra = '') => `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" ${extra}>${paths}</svg>`;
export const ICONS = {
  dashboard: s('<rect x="3" y="3" width="7.5" height="8.5" rx="2"/><rect x="13.5" y="3" width="7.5" height="5" rx="2"/><rect x="3" y="15" width="7.5" height="6" rx="2"/><rect x="13.5" y="11.5" width="7.5" height="9.5" rx="2"/>'),
  light: s('<path d="M9 18h6"/><path d="M10 21h4"/><path d="M12 3a6 6 0 0 0-3.6 10.8c.5.4.8 1 .9 1.7h5.4c.1-.7.4-1.3.9-1.7A6 6 0 0 0 12 3Z"/>'),
  keyboard: s('<rect x="2.5" y="6" width="19" height="12" rx="2.2"/><path d="M6.5 10h.01M10 10h.01M13.5 10h.01M17 10h.01M7 14h10"/>'),
  settings: s('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1.03 1.56V21a2 2 0 1 1-4 0v-.09A1.7 1.7 0 0 0 8.9 19.3a1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.7 1.7 0 0 0 .34-1.87 1.7 1.7 0 0 0-1.56-1.03H3a2 2 0 1 1 0-4h.09A1.7 1.7 0 0 0 4.7 8.9a1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.7 1.7 0 0 0 1.87.34H9.1A1.7 1.7 0 0 0 10.13 3V3a2 2 0 1 1 4 0v.09a1.7 1.7 0 0 0 1.03 1.56 1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.7 1.7 0 0 0-.34 1.87v.05A1.7 1.7 0 0 0 20.9 10H21a2 2 0 1 1 0 4h-.09a1.7 1.7 0 0 0-1.51 1Z"/>'),
  battery: s('<rect x="2.5" y="7.5" width="16.5" height="9" rx="2.4"/><path d="M22 11v2"/><path d="M6.5 11v2M9.8 11v2"/>'),
  bolt: s('<path d="M13 2.5 5 13.5h6l-1 8 8-11h-6l1-8Z"/>'),
  plug: s('<path d="M9 2v6M15 2v6"/><path d="M6 8h12v4a6 6 0 0 1-12 0V8Z"/><path d="M12 18v4"/>'),
  wireless: s('<path d="M5 12.5a10 10 0 0 1 14 0"/><path d="M8.2 15.8a5.5 5.5 0 0 1 7.6 0"/><circle cx="12" cy="19" r="1" fill="currentColor" stroke="none"/>'),
  refresh: s('<path d="M20 11a8 8 0 0 0-14.6-4.3L4 8"/><path d="M4 4v4h4"/><path d="M4 13a8 8 0 0 0 14.6 4.3L20 16"/><path d="M20 20v-4h-4"/>'),
  plus: s('<path d="M12 5v14M5 12h14"/>'),
  check: s('<path d="m4.5 12.5 5 5 10-11"/>'),
  warn: s('<path d="M12 3.5 2.8 19h18.4L12 3.5Z"/><path d="M12 10v4.5"/><circle cx="12" cy="16.7" r=".6" fill="currentColor" stroke="none"/>'),
  close: s('<path d="m6 6 12 12M18 6 6 18"/>'),
  usb: s('<path d="M12 21V7"/><path d="m9 10 3-3 3 3"/><circle cx="12" cy="4.5" r="1.6"/><path d="M12 16.5 8 14v-2.5"/><circle cx="8" cy="10.5" r="1.1"/><path d="M12 13.5 16 11V9"/><rect x="15" y="6.6" width="2" height="2.4"/>'),
  chip: s('<rect x="6.5" y="6.5" width="11" height="11" rx="2"/><path d="M9.5 2.5v4M14.5 2.5v4M9.5 17.5v4M14.5 17.5v4M2.5 9.5h4M2.5 14.5h4M17.5 9.5h4M17.5 14.5h4"/>'),
  info: s('<circle cx="12" cy="12" r="9"/><path d="M12 11v5.5"/><circle cx="12" cy="8" r=".7" fill="currentColor" stroke="none"/>'),
  sliders: s('<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2.2"/><circle cx="9" cy="17" r="2.2"/>'),
  palette: s('<path d="M12 3a9 9 0 1 0 0 18c1.3 0 2-.9 2-1.9 0-.9-.6-1.4-.6-2.2 0-1 .8-1.7 1.9-1.7H17a4 4 0 0 0 4-4.1A9 9 0 0 0 12 3Z"/><circle cx="7.8" cy="11.5" r="1" fill="currentColor" stroke="none"/><circle cx="10.3" cy="7.7" r="1" fill="currentColor" stroke="none"/><circle cx="14.8" cy="7.7" r="1" fill="currentColor" stroke="none"/>'),
  reset: s('<path d="M4 12a8 8 0 1 1 2.6 5.9"/><path d="M4 19v-5h5"/>'),
  arrowRight: s('<path d="M5 12h14M13 6l6 6-6 6"/>'),
  sun: s('<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2.2M12 19.3v2.2M4.6 4.6l1.6 1.6M17.8 17.8l1.6 1.6M2.5 12h2.2M19.3 12h2.2M4.6 19.4l1.6-1.6M17.8 6.2l1.6-1.6"/>'),
  moon: s('<path d="M20 14.5A8.5 8.5 0 0 1 9.5 4 8.5 8.5 0 1 0 20 14.5Z"/>'),
  unplug: s('<path d="M9 2v6M15 2v6"/><path d="M6 8h12v4a6 6 0 0 1-12 0V8Z"/><path d="m3 3 18 18"/>'),
  macro: s('<rect x="3" y="4.5" width="18" height="15" rx="3.6"/><path d="M10 8.6v6.8l5.4-3.4z" fill="currentColor" stroke="none"/>'),
  layers: s('<path d="m12 3 9 5-9 5-9-5 9-5Z"/><path d="m3 12 9 5 9-5"/><path d="m3 16 9 5 9-5"/>'),
  edit: s('<path d="M4 20h4L18.5 9.5a2.1 2.1 0 0 0-3-3L5 17v3Z"/><path d="m13.5 6.5 4 4"/>'),
  heart: s('<path d="M12 20.4s-7.5-4.7-9.4-8.8C1.2 8.6 3.1 5 6.6 5c2 0 3.4 1 4.4 2.4h2C14 6 15.4 5 17.4 5c3.5 0 5.4 3.6 4 6.6-1.9 4.1-9.4 8.8-9.4 8.8Z"/>'),
  heartFilled: '<svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" stroke="none"><path d="M12 21.1c-.3 0-.6-.1-.9-.3C9.6 19.8 3.2 15.5 1.7 11.9.1 8.3 2.4 4.2 6.5 4.2c2.1 0 3.9 1.1 5 2.7h1c1.1-1.6 2.9-2.7 5-2.7 4.1 0 6.4 4.1 4.8 7.7-1.5 3.6-7.9 7.9-9.4 8.9-.3.2-.6.3-.9.3Z"/></svg>',
};

/* ---------- Toast ---------- */
let toastHost = null;
export function initToast(host) {
  toastHost = host;
}

let toastSeq = 0;
export function toast(type, message, { duration = 3200 } = {}) {
  if (!toastHost) return;
  const id = ++toastSeq;
  const icon = type === 'ok' ? ICONS.check : type === 'warn' ? ICONS.warn : ICONS.info;
  const el = document.createElement('div');
  el.className = `toast toast-${type}`;
  el.dataset.id = id;
  el.innerHTML = `<span class="toast-icon">${icon}</span><span class="toast-text">${esc(message)}</span>`;
  toastHost.appendChild(el);
  requestAnimationFrame(() => el.classList.add('show'));
  setTimeout(() => {
    el.classList.remove('show');
    setTimeout(() => el.remove(), 260);
  }, duration);
}
