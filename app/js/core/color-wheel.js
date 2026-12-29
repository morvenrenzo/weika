// 仿官方驱动的 HSV 圆形色盘 + 明度条 + HEX / RGB 步进调色组件（纯原生零依赖）
import { hexToRgb, rgbToHex } from './ui.js';

export const OFFICIAL_SWATCHES = [
  ['#000000', '纯黑'],
  ['#0000ff', '纯蓝'],
  ['#00ffff', '青色'],
  ['#00ff00', '纯绿'],
  ['#ffff00', '纯黄'],
  ['#ff0000', '纯红'],
  ['#ff00ff', '洋红'],
  ['#ffffff', '纯白'],
];

export function clampByte(v) {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(255, n));
}

export function rgbToHsv(r, g, b) {
  const rn = clampByte(r) / 255;
  const gn = clampByte(g) / 255;
  const bn = clampByte(b) / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;
  let h = 0;
  if (d > 0) {
    if (max === rn) h = 60 * (((gn - bn) / d) % 6);
    else if (max === gn) h = 60 * ((bn - rn) / d + 2);
    else h = 60 * ((rn - gn) / d + 4);
    if (h < 0) h += 360;
  }
  const s = max === 0 ? 0 : d / max;
  const v = max;
  return { h, s, v };
}

export function hsvToRgb(h, s, v) {
  const hh = ((Number(h) % 360) + 360) % 360;
  const ss = Math.max(0, Math.min(1, Number(s) || 0));
  const vv = Math.max(0, Math.min(1, Number(v) || 0));
  const c = vv * ss;
  const x = c * (1 - Math.abs(((hh / 60) % 2) - 1));
  const m = vv - c;
  let r1 = 0, g1 = 0, b1 = 0;
  if (hh < 60) [r1, g1, b1] = [c, x, 0];
  else if (hh < 120) [r1, g1, b1] = [x, c, 0];
  else if (hh < 180) [r1, g1, b1] = [0, c, x];
  else if (hh < 240) [r1, g1, b1] = [0, x, c];
  else if (hh < 300) [r1, g1, b1] = [x, 0, c];
  else [r1, g1, b1] = [c, 0, x];
  return {
    r: Math.round((r1 + m) * 255),
    g: Math.round((g1 + m) * 255),
    b: Math.round((b1 + m) * 255),
  };
}

/** 解析用户输入的 HEX 字符串（支持 #RGB / #RRGGBB / 不带 #） */
export function parseHexInput(text) {
  const raw = String(text || '').trim().replace(/^#/, '');
  if (/^[0-9a-f]{6}$/i.test(raw)) return hexToRgb(raw);
  if (/^[0-9a-f]{3}$/i.test(raw)) {
    const exp = raw.split('').map((c) => c + c).join('');
    return hexToRgb(exp);
  }
  return null;
}

/** 渲染高分屏 HSV 圆形色盘（中心白、外圈高饱和；3 点钟红、逆时针黄→绿→青→蓝→品红，与官方驱动一致） */
function drawWheelCanvas(canvas, logicalSize) {
  const dpr = Math.max(1, Math.min(3, window.devicePixelRatio || 1));
  const px = Math.round(logicalSize * dpr);
  canvas.width = px;
  canvas.height = px;
  canvas.style.width = `${logicalSize}px`;
  canvas.style.height = `${logicalSize}px`;

  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(px, px);
  const data = img.data;
  const cx = px / 2;
  const cy = px / 2;
  const radius = px / 2 - 1;

  for (let y = 0; y < px; y++) {
    const dy = y - cy;
    for (let x = 0; x < px; x++) {
      const dx = x - cx;
      const dist = Math.hypot(dx, dy);
      const idx = (y * px + x) * 4;
      if (dist > radius + 1) {
        data[idx + 3] = 0;
        continue;
      }
      const sat = Math.min(1, dist / radius);
      const angle = Math.atan2(-dy, dx);
      const hue = ((angle * 180) / Math.PI + 360) % 360;
      const { r, g, b } = hsvToRgb(hue, sat, 1);
      // 外边缘 1px 柔和抗锯齿
      const alpha = dist <= radius ? 255 : Math.max(0, Math.round((1 - (dist - radius)) * 255));
      data[idx] = r;
      data[idx + 1] = g;
      data[idx + 2] = b;
      data[idx + 3] = alpha;
    }
  }
  ctx.putImageData(img, 0, 0);
}

/** 生成官方风格调色板 HTML（挂在 lighting.js 的颜色块内） */
export function renderColorPickerHtml({ r = 255, g = 255, b = 255 } = {}) {
  const rr = clampByte(r);
  const gg = clampByte(g);
  const bb = clampByte(b);
  const hex = rgbToHex(rr, gg, bb).toLowerCase();
  return `
    <div class="cpk" data-cpk>
      <div class="cpk-field">
        <span class="cpk-lbl">HEX:</span>
        <div class="cpk-hex-row">
          <input type="text" class="cpk-hex-input" data-cpk-hex value="${hex}" maxlength="7" spellcheck="false" autocomplete="off" aria-label="HEX 颜色值"/>
          <span class="cpk-swatch-preview" data-cpk-preview style="background:${hex}" title="当前颜色 ${hex.toUpperCase()}"></span>
        </div>
      </div>

      <div class="cpk-field">
        <span class="cpk-lbl">RGB:</span>
        <div class="cpk-rgb-grid">
          ${[['r', 'R', rr], ['g', 'G', gg], ['b', 'B', bb]].map(([ch, label, val]) => `
            <div class="cpk-num" data-cpk-ch="${ch}">
              <input type="number" min="0" max="255" step="1" value="${val}" data-cpk-rgb="${ch}" aria-label="${label} 通道"/>
              <div class="cpk-steppers">
                <button type="button" class="cpk-step" data-cpk-step="-1" data-cpk-target="${ch}" aria-label="${label} 减 1">−</button>
                <button type="button" class="cpk-step" data-cpk-step="1" data-cpk-target="${ch}" aria-label="${label} 加 1">+</button>
              </div>
            </div>`).join('')}
        </div>
      </div>

      <div class="cpk-wheel-wrap">
        <div class="cpk-wheel" data-cpk-wheel role="slider" aria-label="色相与饱和度色盘" tabindex="0">
          <canvas data-cpk-canvas></canvas>
          <span class="cpk-handle" data-cpk-wheel-handle></span>
        </div>
      </div>

      <div class="cpk-val-bar" data-cpk-valbar role="slider" aria-label="颜色明度" tabindex="0">
        <span class="cpk-val-handle" data-cpk-val-handle></span>
      </div>

      <div class="cpk-presets" role="group" aria-label="快捷颜色预设">
        ${OFFICIAL_SWATCHES.map(([swHex, name]) => `
          <button type="button" class="cpk-preset ${swHex === hex ? 'on' : ''}" data-cpk-preset="${swHex}" style="--sw:${swHex}" title="${name}" aria-label="${name}"></button>
        `).join('')}
      </div>
    </div>`;
}

/**
 * 挂载并驱动调色板交互（支持指针拖拽色盘 / 明度条、HEX 编辑、RGB 步进与预设点击）
 * @returns {{ setRgb(r,g,b): void, dispose(): void }}
 */
export function mountColorPicker(host, { r = 255, g = 255, b = 255, wheelSize = 172, onChange } = {}) {
  const root = host?.querySelector?.('[data-cpk]') || host;
  if (!root) return { setRgb() {}, dispose() {} };

  const canvas = root.querySelector('[data-cpk-canvas]');
  const wheelEl = root.querySelector('[data-cpk-wheel]');
  const wheelHandle = root.querySelector('[data-cpk-wheel-handle]');
  const valBar = root.querySelector('[data-cpk-valbar]');
  const valHandle = root.querySelector('[data-cpk-val-handle]');
  const hexInput = root.querySelector('[data-cpk-hex]');
  const previewEl = root.querySelector('[data-cpk-preview]');
  const rgbInputs = {
    r: root.querySelector('[data-cpk-rgb="r"]'),
    g: root.querySelector('[data-cpk-rgb="g"]'),
    b: root.querySelector('[data-cpk-rgb="b"]'),
  };

  if (canvas) drawWheelCanvas(canvas, wheelSize);

  const init = rgbToHsv(r, g, b);
  let h = init.h;
  let s = init.s;
  let v = init.v;
  let cur = { r: clampByte(r), g: clampByte(g), b: clampByte(b) };

  const paintUi = ({ skipHex = false, skipRgb = null } = {}) => {
    const hex = rgbToHex(cur.r, cur.g, cur.b).toLowerCase();
    const cssRgb = `rgb(${cur.r}, ${cur.g}, ${cur.b})`;
    if (previewEl) {
      previewEl.style.background = cssRgb;
      previewEl.title = `当前颜色 ${hex.toUpperCase()}`;
    }
    if (hexInput && !skipHex && document.activeElement !== hexInput) {
      hexInput.value = hex;
    }
    for (const ch of ['r', 'g', 'b']) {
      const inp = rgbInputs[ch];
      if (inp && skipRgb !== ch && document.activeElement !== inp) {
        inp.value = String(cur[ch]);
      }
    }
    if (wheelHandle) {
      const rad = (h * Math.PI) / 180;
      const half = wheelSize / 2;
      const px = half + Math.cos(rad) * s * (half - 1);
      const py = half - Math.sin(rad) * s * (half - 1);
      wheelHandle.style.left = `${px}px`;
      wheelHandle.style.top = `${py}px`;
      wheelHandle.style.background = cssRgb;
    }
    if (valBar && valHandle) {
      const full = hsvToRgb(h, s, 1);
      valBar.style.background = `linear-gradient(90deg, #000000, rgb(${full.r}, ${full.g}, ${full.b}))`;
      valHandle.style.left = `${Math.max(0, Math.min(100, v * 100))}%`;
      valHandle.style.background = cssRgb;
    }
    root.querySelectorAll('[data-cpk-preset]').forEach((btn) => {
      btn.classList.toggle('on', btn.dataset.cpkPreset.toLowerCase() === hex);
    });
  };

  const emit = (source = 'drag') => {
    paintUi({
      skipHex: source === 'hex',
      skipRgb: source.startsWith('rgb:') ? source.slice(4) : null,
    });
    onChange?.({ ...cur }, { immediate: source === 'preset' || source === 'step' || source === 'hex' });
  };

  const applyFromRgb = (nr, ng, nb, source = 'external', notify = true) => {
    cur = { r: clampByte(nr), g: clampByte(ng), b: clampByte(nb) };
    const next = rgbToHsv(cur.r, cur.g, cur.b);
    // 保留黑色(v=0)或白灰(s=0)时的色相记忆，拖回明度不会跳回纯红
    if (next.v > 0.001) {
      if (next.s > 0.001) h = next.h;
      s = next.s;
    }
    v = next.v;
    if (notify) emit(source);
    else paintUi();
  };

  const updateFromWheelPoint = (clientX, clientY) => {
    if (!wheelEl) return;
    const rect = wheelEl.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const radius = rect.width / 2;
    const dx = clientX - cx;
    const dy = clientY - cy;
    const dist = Math.hypot(dx, dy);
    s = Math.min(1, dist / Math.max(1, radius));
    const angle = Math.atan2(-dy, dx);
    h = ((angle * 180) / Math.PI + 360) % 360;
    // 若原先是纯黑（v=0），点击色盘时自动拉起明度到 1，确保立刻出颜色
    if (v <= 0.01) v = 1;
    cur = hsvToRgb(h, s, v);
    emit('drag');
  };

  const updateFromValPoint = (clientX) => {
    if (!valBar) return;
    const rect = valBar.getBoundingClientRect();
    v = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
    cur = hsvToRgb(h, s, v);
    emit('drag');
  };

  let dragging = null;
  const onWheelDown = (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    dragging = 'wheel';
    try { wheelEl.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    updateFromWheelPoint(e.clientX, e.clientY);
  };
  const onValDown = (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    dragging = 'val';
    try { valBar.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    updateFromValPoint(e.clientX);
  };
  const onPointerMove = (e) => {
    if (dragging === 'wheel') updateFromWheelPoint(e.clientX, e.clientY);
    else if (dragging === 'val') updateFromValPoint(e.clientX);
  };
  const onPointerUp = () => { dragging = null; };

  const onRootClick = (e) => {
    const preset = e.target.closest('[data-cpk-preset]');
    if (preset) {
      const parsed = hexToRgb(preset.dataset.cpkPreset);
      applyFromRgb(parsed.r, parsed.g, parsed.b, 'preset', true);
      return;
    }
    const stepBtn = e.target.closest('[data-cpk-step]');
    if (stepBtn) {
      const ch = stepBtn.dataset.cpkTarget;
      const delta = Number(stepBtn.dataset.cpkStep) * (e.shiftKey ? 10 : 1);
      if (!ch || !(ch in cur)) return;
      const next = { ...cur, [ch]: clampByte(cur[ch] + delta) };
      applyFromRgb(next.r, next.g, next.b, 'step', true);
    }
  };

  const onRootInput = (e) => {
    if (e.target === hexInput) {
      const parsed = parseHexInput(hexInput.value);
      if (parsed) applyFromRgb(parsed.r, parsed.g, parsed.b, 'hex', true);
      return;
    }
    const ch = e.target?.dataset?.cpkRgb;
    if (ch && ch in cur) {
      if (e.target.value === '') return;
      const next = { ...cur, [ch]: clampByte(e.target.value) };
      applyFromRgb(next.r, next.g, next.b, `rgb:${ch}`, true);
    }
  };

  const onRootBlur = (e) => {
    if (e.target === hexInput) {
      hexInput.value = rgbToHex(cur.r, cur.g, cur.b).toLowerCase();
      return;
    }
    const ch = e.target?.dataset?.cpkRgb;
    if (ch && ch in cur) {
      e.target.value = String(cur[ch]);
    }
  };

  wheelEl?.addEventListener('pointerdown', onWheelDown);
  valBar?.addEventListener('pointerdown', onValDown);
  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', onPointerUp);
  window.addEventListener('pointercancel', onPointerUp);
  root.addEventListener('click', onRootClick);
  root.addEventListener('input', onRootInput);
  root.addEventListener('focusout', onRootBlur);

  paintUi();

  return {
    setRgb(nr, ng, nb) {
      applyFromRgb(nr, ng, nb, 'external', false);
    },
    dispose() {
      wheelEl?.removeEventListener('pointerdown', onWheelDown);
      valBar?.removeEventListener('pointerdown', onValDown);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
      root.removeEventListener('click', onRootClick);
      root.removeEventListener('input', onRootInput);
      root.removeEventListener('focusout', onRootBlur);
    },
  };
}
