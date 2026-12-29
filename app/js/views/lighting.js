// 灯效页：读取 / 写入设备灯效
import { EFFECTS } from '../data/effects.js';
import { ICONS, esc, hexToRgb, rgbToHex, toast } from '../core/ui.js';
import { renderColorPickerHtml, mountColorPicker } from '../core/color-wheel.js';

const EFFECT_MODE_TYPES = ['爱心呼吸', '背景呼吸', '同时呼吸', '常亮模式'];

const GROUPS = [
  { id: 'base', title: '基础灯效', desc: '1 – 19 号 · 所有型号通用' },
  { id: 'plus', title: '常亮 / 呼吸变体', desc: '28 – 30 号' },
  { id: 'enhanced', title: '进阶灯效', desc: '23 – 27 / 31 – 33 / 254 · 部分型号支持' },
  { id: 'custom', title: '自定义', desc: '128 号 · 配合自定义灯光数据使用' },
];

function groupOf(fx) {
  if (fx.value === 128) return 'custom';
  if ([23, 24, 25, 26, 27, 31, 32, 33, 254].includes(fx.value)) return 'enhanced';
  if ([28, 29, 30].includes(fx.value)) return 'plus';
  return 'base';
}

const LIGHT_OFF = 0; // 官方驱动关灯：写入灯效 mode = 0

const POWER_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v9"/><path d="M6.4 6.6a8 8 0 1 0 11.2 0"/></svg>';

function fxOf(mode) {
  return EFFECTS.find((e) => e.value === mode) || null;
}

function fxLabel(mode) {
  if (mode === LIGHT_OFF) return '灯光已关闭';
  const cur = fxOf(mode);
  return cur ? cur.name : `未知灯效 #${mode}`;
}

function pctOf(v, min, max) {
  if (max === min) return '0%';
  return `${Math.max(0, Math.min(100, Math.round(((v - min) / (max - min)) * 100)))}%`;
}

function tagsOf(cur, fx) {
  const tags = [];
  if (!cur) return tags;
  if (cur.colorable) tags.push('可调色');
  if (cur.speedable) tags.push('可调速');
  if (cur.directionable) tags.push('双向');
  if (cur.secondary) tags.push('双色');
  if (cur.effectModeType) tags.push('多模式');
  if (cur.enhanced) tags.push('进阶');
  return tags;
}

export const LightingView = {
  id: 'lighting',
  label: '灯效',
  icon: ICONS.light,
  title: '灯效',
  subtitle: () => '选择灯效并实时写入设备',
  needsDevice: true,

  render(ctx) {
    const fx = ctx.state.effect;
    const off = fx?.mode === LIGHT_OFF;
    return `
      <div class="lighting ${off ? 'is-light-off' : ''}">
        ${fx ? '' : `<div class="panel loading-panel">${ICONS.refresh}<span>正在读取设备当前灯效…</span></div>`}
        <div id="lighting-body" class="${fx ? '' : 'hidden'}">${fx ? this._bodyHtml(ctx) : ''}</div>
      </div>`;
  },

  _cardHtml(e, fx, favSet) {
    const on = e.value === fx.mode;
    const fav = favSet ? favSet.has(e.value) : false;
    const hue = (e.value * 47 + 18) % 360;
    const rainbow = !e.colorable;
    const cls = ['fx-card', on ? 'selected' : '', fav ? 'is-fav' : '', rainbow ? 'is-rainbow' : 'is-solid', e.speedable ? 'is-anim' : ''].filter(Boolean).join(' ');
    return `<div class="${cls}" role="button" tabindex="0" data-fx="${e.value}" style="--hue:${hue}" title="${esc(e.name)} · 灯效 #${e.value}（点爱心或右键可收藏）" aria-pressed="${on}">
        <span class="fx-beam"><i></i></span>
        <button type="button" class="fx-fav ${fav ? 'on' : ''}" data-fav="${e.value}" aria-pressed="${fav}" aria-label="${fav ? `取消收藏 ${esc(e.name)}` : `收藏 ${esc(e.name)}`}" title="${fav ? '取消收藏' : '收藏灯效'}">${fav ? ICONS.heartFilled : ICONS.heart}</button>
        <span class="fx-foot"><span class="fx-name">${esc(e.name)}</span><span class="fx-val">${e.value}</span></span>
        <span class="fx-badge">${ICONS.check}</span>
      </div>`;
  },

  _offCardHtml(fx) {
    const on = fx.mode === LIGHT_OFF;
    return `<div class="fx-card fx-off-card ${on ? 'selected' : ''}" role="button" tabindex="0" data-fx="${LIGHT_OFF}" title="关闭键盘所有灯光 · 灯效 #0" aria-pressed="${on}">
        <span class="fx-beam fx-off-beam">${POWER_SVG}</span>
        <span class="fx-foot"><span class="fx-name">关闭灯光</span><span class="fx-val">OFF</span></span>
        <span class="fx-badge">${ICONS.check}</span>
      </div>`;
  },

  _groupsHtml(ctx) {
    const fx = ctx.state.effect;
    const favIds = Array.isArray(ctx.settings.favoriteEffects) ? ctx.settings.favoriteEffects : [];
    const favSet = new Set(favIds);
    const favList = favIds.map((id) => fxOf(id)).filter(Boolean);
    const favBlock = favList.length ? `
      <div class="fx-group fx-group-fav">
        <div class="fx-group-head">
          <h4>${ICONS.heartFilled}<span>我的收藏</span></h4>
          <span>常用灯效置顶 · 点击爱心或右键管理</span>
          <i class="fg-line"></i>
          <span class="fg-count">${favList.length}</span>
        </div>
        <div class="fx-grid">${favList.map((e) => this._cardHtml(e, fx, favSet)).join('')}</div>
      </div>` : '';

    return favBlock + GROUPS.map((g) => {
      const list = EFFECTS.filter((e) => groupOf(e) === g.id);
      if (!list.length) return '';
      return `
      <div class="fx-group">
        <div class="fx-group-head"><h4>${g.title}</h4><span>${g.desc}</span><i class="fg-line"></i><span class="fg-count">${list.length + (g.id === 'base' ? 1 : 0)}</span></div>
        <div class="fx-grid">${g.id === 'base' ? this._offCardHtml(fx) : ''}${list.map((e) => this._cardHtml(e, fx, favSet)).join('')}</div>
      </div>`;
    }).join('');
  },

  _previewHtml(fx) {
    if (fx.mode === LIGHT_OFF) {
      return `
        <div class="cp-orb is-off"><i></i>${POWER_SVG}</div>
        <div class="cp-text">
          <span class="cp-kicker">当前灯效 · 灯光已关闭</span>
          <strong class="cp-name" data-live="fx-name">灯光已关闭</strong>
          <div class="cp-tags"><span class="off">关闭灯光 #0</span></div>
        </div>`;
    }
    const cur = fxOf(fx.mode);
    const c = `rgb(${fx.red}, ${fx.green}, ${fx.blue})`;
    const c2 = `rgb(${fx.secondaryRed ?? 0}, ${fx.secondaryGreen ?? 0}, ${fx.secondaryBlue ?? 0})`;
    const rainbow = !(cur ? cur.colorable : true);
    const spd = Math.min(6, Math.max(1, fx.speed || 3));
    const dur = (4.2 - (spd - 1) * 0.5).toFixed(2);
    const tags = tagsOf(cur, fx);
    const orbCls = ['cp-orb', rainbow ? 'is-rainbow' : 'is-solid', cur?.speedable ? 'is-anim' : ''].filter(Boolean).join(' ');
    return `
      <div class="${orbCls}" style="--c:${c};--c2:${c2};--dur:${dur}s"><i></i></div>
      <div class="cp-text">
        <span class="cp-kicker">当前灯效 · #${fx.mode}</span>
        <strong class="cp-name" data-live="fx-name">${esc(cur ? cur.name : `未知灯效 #${fx.mode}`)}</strong>
        <div class="cp-tags">${tags.length ? tags.map((t) => `<span>${t}</span>`).join('') : '<span class="off">固定效果</span>'}</div>
      </div>`;
  },

  _bodyHtml(ctx) {
    const dev = ctx.state.device;
    const fx = ctx.state.effect;
    const cur = fxOf(fx.mode);
    const secHex = rgbToHex(fx.secondaryRed ?? 0, fx.secondaryGreen ?? 0, fx.secondaryBlue ?? 0);
    const lc = dev.profile.lighting || {};
    const bMin = lc.minBrightness || 1;
    const bMax = lc.maxBrightness || 6;
    const sMin = lc.minSpeed || 1;
    const sMax = lc.maxSpeed || 6;

    return `
      <div class="lighting-grid">
        <section class="panel fx-panel">
          <div class="panel-head">
            <h3>${ICONS.palette}<span>灯效列表</span></h3>
            <div class="fx-head-right">
              <span class="muted">共 <strong>${EFFECTS.length + 1}</strong> 项 · 当前 <strong class="accent-text" data-live="fx-cur">${esc(fxLabel(fx.mode))}</strong> · 点爱心或右键收藏</span>
              <button class="light-switch ${fx.mode === LIGHT_OFF ? '' : 'on'}" data-action="light-toggle" role="switch" aria-checked="${fx.mode !== LIGHT_OFF}" title="灯光开关">
                <i></i><span data-live="light-switch-label">${fx.mode === LIGHT_OFF ? '灯光已关' : '灯光已开'}</span>
              </button>
            </div>
          </div>
          <div class="fx-groups" data-live="fx-groups">${this._groupsHtml(ctx)}</div>
        </section>

        <aside class="panel ctrl-panel">
          <div class="ctrl-top">
            <span class="ctrl-kicker">${ICONS.sliders}<span>效果预览与参数</span></span>
            <span class="sync-status" data-live="sync">已同步</span>
          </div>
          <div class="ctrl-preview" data-live="fx-preview">${this._previewHtml(fx)}</div>

          <div class="ctrl-off" data-live="ctrl-off">
            <div class="ctrl-off-ico">${POWER_SVG}</div>
            <strong>灯光已关闭</strong>
            <p>键盘灯光当前处于关闭状态。点击左侧任意灯效，或直接点下方按钮即可重新点亮。</p>
            <div class="ctrl-off-actions">
              <button class="btn ghost sm" data-action="reload">${ICONS.reset}<span>重新读取</span></button>
              <button class="btn primary sm" data-action="light-on">${POWER_SVG}<span>开启灯光</span></button>
            </div>
          </div>

          <div class="ctrl-block" data-when="color" ${cur?.colorable ? '' : 'hidden'}>
            <div class="ctrl-row">
              <label>颜色设置</label>
              <span class="rgb-text" data-live="rgb-text">rgb(${fx.red}, ${fx.green}, ${fx.blue})</span>
            </div>
            <div data-color-picker-host>${renderColorPickerHtml({ r: fx.red, g: fx.green, b: fx.blue })}</div>
          </div>

          <div class="ctrl-block">
            <div class="ctrl-row">
              <label for="brightness">亮度</label>
              <span class="ctrl-val"><b data-live="brightness-val">${fx.brightness}</b><small>/ ${bMax}</small></span>
            </div>
            <input type="range" id="brightness" min="${bMin}" max="${bMax}" step="1" value="${fx.brightness}" data-ctrl="brightness" style="--fill:${pctOf(fx.brightness, bMin, bMax)}"/>
            <div class="ticks"><span>低</span><span>高</span></div>
          </div>

          <div class="ctrl-block" data-when="speed" ${cur?.speedable ? '' : 'hidden'}>
            <div class="ctrl-row">
              <label for="speed">速度</label>
              <span class="ctrl-val"><b data-live="speed-val">${fx.speed}</b><small>/ ${sMax}</small></span>
            </div>
            <input type="range" id="speed" min="${sMin}" max="${sMax}" step="1" value="${fx.speed}" data-ctrl="speed" style="--fill:${pctOf(fx.speed, sMin, sMax)}"/>
            <div class="ticks"><span>慢</span><span>快</span></div>
          </div>

          <div class="ctrl-block" data-when="direction" ${cur?.directionable ? '' : 'hidden'}>
            <div class="ctrl-row"><label>方向</label></div>
            <div class="segmented" data-ctrl="direction">
              <button data-dir="0" class="${fx.direction === 0 ? 'on' : ''}">正向</button>
              <button data-dir="1" class="${fx.direction === 1 ? 'on' : ''}">反向</button>
            </div>
          </div>

          <div class="ctrl-block" data-when="secondary" ${cur?.secondary ? '' : 'hidden'}>
            <div class="ctrl-row">
              <label for="fx-secondary">次级颜色</label>
              <code data-live="sec-hex">${secHex.toUpperCase()}</code>
            </div>
            <div class="color-line">
              <input type="color" id="fx-secondary" value="${secHex}" data-ctrl="secondary" aria-label="次级颜色"/>
              <span class="muted color-note">用于双色交替 / 渐变效果</span>
            </div>
          </div>

          <div class="ctrl-block" data-when="effectModeType" ${cur?.effectModeType ? '' : 'hidden'}>
            <div class="ctrl-row"><label>效果模式</label></div>
            <div class="choice-grid" data-ctrl="effectModeType">
              ${EFFECT_MODE_TYPES.map((n, i) => `<button class="choice ${fx.effectModeType === i ? 'on' : ''}" data-effect-type="${i}">${n}</button>`).join('')}
            </div>
          </div>
        </aside>
      </div>`;
  },

  mount(root, ctx) {
    const { app, state } = ctx;
    const session = () => state.device?.session;
    let applyTimer = null;
    let applying = false;
    let pendingAgain = false;
    let colorPicker = null;
    let lastOnMode = state.effect && state.effect.mode > 0 ? state.effect.mode : (state.lastLightMode || 1);

    const body = () => root.querySelector('#lighting-body');

    const mountColorWheel = () => {
      colorPicker?.dispose();
      colorPicker = null;
      const host = root.querySelector('[data-color-picker-host]');
      if (!host || !state.effect) return;
      colorPicker = mountColorPicker(host, {
        r: state.effect.red,
        g: state.effect.green,
        b: state.effect.blue,
        wheelSize: 172,
        onChange: ({ r, g, b }, { immediate } = {}) => {
          Object.assign(state.effect, { red: r, green: g, blue: b });
          refreshCtrlStateLightText();
          scheduleApply(immediate ? 80 : 180);
        },
      });
    };

    const load = async () => {
      try {
        state.effect = await session().getLedEffect();
        const b = body();
        b.innerHTML = this._bodyHtml(ctx);
        b.classList.remove('hidden');
        root.querySelector('.loading-panel')?.remove();
        bindBody();
        mountColorWheel();
        refreshCtrlState();
      } catch (err) {
        const panel = root.querySelector('.loading-panel');
        if (panel) {
          panel.innerHTML = `${ICONS.warn}<span>读取灯效失败：${esc(err?.message || err)}</span><button class="btn ghost xs" data-action="retry">${ICONS.refresh}<span>重试</span></button>`;
        }
      }
    };

    const syncStatus = (text, cls = '') => {
      const el = root.querySelector('[data-live="sync"]');
      if (!el) return;
      el.textContent = text;
      el.className = `sync-status ${cls}`;
    };

    const refreshCtrlState = () => {
      const fx = state.effect;
      const cur = fxOf(fx.mode);
      const off = fx.mode === LIGHT_OFF;
      const dev = state.device;
      const lc = dev?.profile?.lighting || {};
      const bMin = lc.minBrightness || 1;
      const bMax = lc.maxBrightness || 6;
      const sMin = lc.minSpeed || 1;
      const sMax = lc.maxSpeed || 6;
      if (fx.mode > LIGHT_OFF) lastOnMode = fx.mode;

      root.querySelector('.lighting')?.classList.toggle('is-light-off', off);

      // 灯效卡片选中态
      root.querySelectorAll('.fx-card').forEach((c) => {
        const on = +c.dataset.fx === fx.mode;
        c.classList.toggle('selected', on);
        c.setAttribute('aria-pressed', String(on));
      });

      // 预览区
      const preview = root.querySelector('[data-live="fx-preview"]');
      if (preview) preview.innerHTML = this._previewHtml(fx);

      const hex = rgbToHex(fx.red, fx.green, fx.blue);
      const secHex = rgbToHex(fx.secondaryRed ?? 0, fx.secondaryGreen ?? 0, fx.secondaryBlue ?? 0);
      const setText = (k, v) => { const el = root.querySelector(`[data-live="${k}"]`); if (el) el.textContent = v; };
      setText('fx-cur', fxLabel(fx.mode));
      setText('light-switch-label', off ? '灯光已关' : '灯光已开');
      const lightSwitch = root.querySelector('[data-action="light-toggle"]');
      if (lightSwitch) {
        lightSwitch.classList.toggle('on', !off);
        lightSwitch.setAttribute('aria-checked', String(!off));
      }
      setText('rgb-text', `rgb(${fx.red}, ${fx.green}, ${fx.blue})`);
      setText('sec-hex', secHex.toUpperCase());
      setText('brightness-val', fx.brightness);
      setText('speed-val', fx.speed);

      colorPicker?.setRgb(fx.red, fx.green, fx.blue);
      const secInput = root.querySelector('[data-ctrl="secondary"]');
      if (secInput && document.activeElement !== secInput) secInput.value = secHex;

      const br = root.querySelector('#brightness');
      if (br) {
        br.value = fx.brightness;
        br.style.setProperty('--fill', pctOf(fx.brightness, bMin, bMax));
      }
      const sp = root.querySelector('#speed');
      if (sp) {
        sp.value = fx.speed;
        sp.style.setProperty('--fill', pctOf(fx.speed, sMin, sMax));
      }

      root.querySelectorAll('[data-dir]').forEach((b) => b.classList.toggle('on', +b.dataset.dir === fx.direction));
      root.querySelectorAll('[data-effect-type]').forEach((b) => b.classList.toggle('on', +b.dataset.effectType === fx.effectModeType));
      root.querySelectorAll('[data-when]').forEach((blk) => {
        const when = blk.dataset.when;
        blk.hidden = off || !(when === 'color' ? !!cur?.colorable : when === 'speed' ? cur?.speedable : when === 'direction' ? cur?.directionable : when === 'secondary' ? cur?.secondary : when === 'effectModeType' ? cur?.effectModeType : false);
      });

      state.lastLightMode = lastOnMode;
      app.reportNative?.();
    };

    const applyNow = async () => {
      if (applying) { pendingAgain = true; return; }
      applying = true;
      syncStatus('写入中…', 'is-busy');
      try {
        await session().setLedEffect(state.effect);
        if (state.effect.mode > LIGHT_OFF) {
          lastOnMode = state.effect.mode;
          state.lastLightMode = lastOnMode;
        }
        app.reportNative?.();
        syncStatus('已同步到设备', 'is-ok');
      } catch (err) {
        syncStatus('写入失败', 'is-err');
        toast('warn', `写入灯效失败：${err?.message || err}`);
      } finally {
        applying = false;
        if (pendingAgain) { pendingAgain = false; applyNow(); }
      }
    };

    const scheduleApply = (delay = 180) => {
      syncStatus('待写入…', 'is-pending');
      clearTimeout(applyTimer);
      applyTimer = setTimeout(applyNow, delay);
    };

    const setLightMode = (mode) => {
      const fx = state.effect;
      if (mode === LIGHT_OFF) {
        if (fx.mode > LIGHT_OFF) lastOnMode = fx.mode;
        fx.mode = LIGHT_OFF;
      } else {
        fx.mode = mode;
        lastOnMode = mode;
        const meta = fxOf(mode);
        if (meta && meta.speedable && meta.defaultSpeed && !fx.speed) fx.speed = meta.defaultSpeed;
      }
      state.lastLightMode = lastOnMode;
      refreshCtrlState();
      scheduleApply(60);
    };

    const refreshGroups = () => {
      const box = root.querySelector('[data-live="fx-groups"]');
      if (box && state.effect) box.innerHTML = this._groupsHtml(ctx);
    };

    const toggleFavorite = (mode) => {
      const meta = fxOf(mode);
      if (!meta) return;
      const added = app.toggleFavoriteEffect(mode);
      refreshGroups();
      toast(added ? 'ok' : 'info', added ? `已收藏灯效「${meta.name}」` : `已取消收藏「${meta.name}」`);
    };

    // 右键菜单（挂载至 body 避免受祖先 backdrop-filter 影响 fixed 定位）
    const ctxMenu = document.createElement('div');
    ctxMenu.className = 'fx-ctx-menu';
    ctxMenu.setAttribute('role', 'menu');
    ctxMenu.setAttribute('aria-hidden', 'true');
    document.body.appendChild(ctxMenu);

    const hideCtxMenu = () => {
      ctxMenu.classList.remove('open');
      ctxMenu.setAttribute('aria-hidden', 'true');
    };

    const openCtxMenu = (x, y, mode) => {
      const meta = fxOf(mode);
      if (!meta) return;
      const fav = app.isFavoriteEffect(mode);
      ctxMenu.innerHTML = `
        <div class="fx-ctx-title">${esc(meta.name)} <small>#${meta.value}</small></div>
        <button type="button" class="fx-ctx-item ${fav ? 'is-unfav' : ''}" role="menuitem" data-ctx-fav="${meta.value}">
          ${fav ? ICONS.heartFilled : ICONS.heart}
          <span>${fav ? '取消收藏' : '收藏灯效'}</span>
        </button>`;
      ctxMenu.style.left = `${x}px`;
      ctxMenu.style.top = `${y}px`;
      ctxMenu.classList.add('open');
      ctxMenu.setAttribute('aria-hidden', 'false');
      // 视口防溢出修正
      const rect = ctxMenu.getBoundingClientRect();
      const pad = 10;
      const left = Math.max(pad, Math.min(x, window.innerWidth - rect.width - pad));
      const top = Math.max(pad, Math.min(y, window.innerHeight - rect.height - pad));
      ctxMenu.style.left = `${left}px`;
      ctxMenu.style.top = `${top}px`;
    };

    const onCtxMenuClick = (e) => {
      const btn = e.target.closest('[data-ctx-fav]');
      if (!btn) return;
      e.stopPropagation();
      const mode = +btn.dataset.ctxFav;
      hideCtxMenu();
      toggleFavorite(mode);
    };
    const onGlobalPointerDown = (e) => {
      if (!ctxMenu.classList.contains('open')) return;
      if (!ctxMenu.contains(e.target)) hideCtxMenu();
    };
    const onGlobalKeyDown = (e) => {
      if (e.key === 'Escape' && ctxMenu.classList.contains('open')) hideCtxMenu();
    };
    const viewScroller = document.getElementById('view');
    ctxMenu.addEventListener('click', onCtxMenuClick);
    document.addEventListener('pointerdown', onGlobalPointerDown);
    document.addEventListener('keydown', onGlobalKeyDown);
    window.addEventListener('resize', hideCtxMenu);
    window.addEventListener('blur', hideCtxMenu);
    viewScroller?.addEventListener('scroll', hideCtxMenu, { passive: true });
    ctx.onDispose(() => {
      ctxMenu.removeEventListener('click', onCtxMenuClick);
      document.removeEventListener('pointerdown', onGlobalPointerDown);
      document.removeEventListener('keydown', onGlobalKeyDown);
      window.removeEventListener('resize', hideCtxMenu);
      window.removeEventListener('blur', hideCtxMenu);
      viewScroller?.removeEventListener('scroll', hideCtxMenu);
      ctxMenu.remove();
    });

    const onBodyClick = (e) => {
      const favBtn = e.target.closest('[data-fav]');
      if (favBtn) {
        e.stopPropagation();
        hideCtxMenu();
        toggleFavorite(+favBtn.dataset.fav);
        return;
      }
      const card = e.target.closest('[data-fx]');
      if (card) {
        hideCtxMenu();
        setLightMode(+card.dataset.fx);
        return;
      }
      const sw = e.target.closest('[data-swatch]');
      if (sw) {
        const { r, g, b } = hexToRgb(sw.dataset.swatch);
        Object.assign(state.effect, { red: r, green: g, blue: b });
        refreshCtrlState();
        scheduleApply();
        return;
      }
      const dir = e.target.closest('[data-dir]');
      if (dir) {
        state.effect.direction = +dir.dataset.dir;
        refreshCtrlState();
        scheduleApply();
        return;
      }
      const et = e.target.closest('[data-effect-type]');
      if (et) {
        state.effect.effectModeType = +et.dataset.effectType;
        refreshCtrlState();
        scheduleApply(60);
        return;
      }
      const act = e.target.closest('[data-action]')?.dataset.action;
      if (act === 'light-toggle') { setLightMode(state.effect.mode === LIGHT_OFF ? lastOnMode : LIGHT_OFF); return; }
      if (act === 'light-on') { setLightMode(lastOnMode || 1); return; }
      if (act === 'apply') { clearTimeout(applyTimer); applyNow(); }
      if (act === 'reload') load();
      if (act === 'retry') load();
    };

    const onBodyContextMenu = (e) => {
      const card = e.target.closest('.fx-card[data-fx]');
      if (!card) {
        hideCtxMenu();
        return;
      }
      const mode = +card.dataset.fx;
      if (mode === LIGHT_OFF) {
        hideCtxMenu();
        return;
      }
      e.preventDefault();
      openCtxMenu(e.clientX, e.clientY, mode);
    };

    const onBodyKeyDown = (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      if (e.target.closest('[data-fav]')) return;
      const card = e.target.closest('.fx-card[data-fx]');
      if (!card) return;
      e.preventDefault();
      setLightMode(+card.dataset.fx);
    };

    const onBodyInput = (e) => {
      const el = e.target;
      const ctrl = el.dataset.ctrl;
      if (!ctrl) return;
      const fx = state.effect;
      if (ctrl === 'color') {
        const { r, g, b } = hexToRgb(el.value);
        Object.assign(fx, { red: r, green: g, blue: b });
        refreshCtrlStateLightText();
        scheduleApply(220);
      } else if (ctrl === 'brightness' || ctrl === 'speed') {
        fx[ctrl] = +el.value;
        const lv = root.querySelector(`[data-live="${ctrl}-val"]`);
        if (lv) lv.textContent = el.value;
        const lc = state.device?.profile?.lighting || {};
        const min = ctrl === 'brightness' ? (lc.minBrightness || 1) : (lc.minSpeed || 1);
        const max = ctrl === 'brightness' ? (lc.maxBrightness || 6) : (lc.maxSpeed || 6);
        el.style.setProperty('--fill', pctOf(+el.value, min, max));
        scheduleApply(160);
      } else if (ctrl === 'secondary') {
        const { r, g, b } = hexToRgb(el.value);
        Object.assign(fx, { secondaryRed: r, secondaryGreen: g, secondaryBlue: b });
        const sec = root.querySelector('[data-live="sec-hex"]');
        if (sec) sec.textContent = rgbToHex(r, g, b).toUpperCase();
        refreshCtrlStateLightText();
        scheduleApply(220);
      }
    };

    const refreshCtrlStateLightText = () => {
      const fx = state.effect;
      const b = root.querySelector('[data-live="rgb-text"]');
      if (b) b.textContent = `rgb(${fx.red}, ${fx.green}, ${fx.blue})`;
      // 预览区跟随颜色变化
      const preview = root.querySelector('[data-live="fx-preview"]');
      const orb = preview?.querySelector('.cp-orb');
      if (orb) {
        orb.style.setProperty('--c', `rgb(${fx.red}, ${fx.green}, ${fx.blue})`);
        orb.style.setProperty('--c2', `rgb(${fx.secondaryRed ?? 0}, ${fx.secondaryGreen ?? 0}, ${fx.secondaryBlue ?? 0})`);
      }
    };

    const onChange = (e) => {
      if (e.target.dataset.ctrl === 'effectModeType') {
        state.effect.effectModeType = +e.target.value;
        scheduleApply(60);
      }
    };

    let bound = false;
    function bindBody() {
      if (bound) return;
      bound = true;
      const b = body();
      b.addEventListener('click', onBodyClick);
      b.addEventListener('contextmenu', onBodyContextMenu);
      b.addEventListener('keydown', onBodyKeyDown);
      b.addEventListener('input', onBodyInput);
      b.addEventListener('change', onChange);
      ctx.onDispose(() => {
        colorPicker?.dispose();
        colorPicker = null;
        b.removeEventListener('click', onBodyClick);
        b.removeEventListener('contextmenu', onBodyContextMenu);
        b.removeEventListener('keydown', onBodyKeyDown);
        b.removeEventListener('input', onBodyInput);
        b.removeEventListener('change', onChange);
        clearTimeout(applyTimer);
      });
    }

    // 根节点接住「重试」按钮（read 失败时 body 还没绑定）
    const onRootClick = (e) => {
      if (e.target.closest('[data-action="retry"]')) load();
    };
    root.addEventListener('click', onRootClick);
    ctx.onDispose(() => root.removeEventListener('click', onRootClick));

    if (state.effect) {
      bindBody();
      mountColorWheel();
    } else {
      load();
    }

    // 托盘菜单 / 其他入口改了灯光开关时，同步刷新界面
    ctx.onDispose(ctx.bus.on('effect', () => {
      if (!state.effect) return;
      if (state.effect.mode > LIGHT_OFF) {
        lastOnMode = state.effect.mode;
        state.lastLightMode = lastOnMode;
      }
      if (root.querySelector('#lighting-body') && state.effect) refreshCtrlState();
      syncStatus('已同步到设备', 'is-ok');
    }));
  },
};
