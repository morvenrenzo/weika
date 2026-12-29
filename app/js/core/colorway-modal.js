// 键盘外观与配置弹窗：统一设置外观配色、键帽、轴体与（如有同 PID 歧义）型号校正
// 选完点击「确定保存」一次性落盘，主界面不再常驻堆砌全部配色缩略图。
import { ICONS, esc } from './ui.js';
import { colorwaysFor, resolveSkin } from './colorways.js';
import { DEVICE_PROFILES } from '../data/device-profiles.js';

const SWITCH_PRESETS = ['烟云轴', '雪顶可可轴', '风信子轴', '抹茶拿铁轴', '灰木轴', '冰激凌轴', '线性轴'];
const KEYCAP_PRESETS = ['迷雾键帽', '雾透键帽', '原厂双色 PBT', '侧刻渐变', '双色透光'];

let bound = false;

export function initColorwayModal(app) {
  if (bound) return;
  bound = true;
  const mask = document.getElementById('style-modal');
  if (!mask) return;
  const card = mask.querySelector('.style-card');

  let model = null;
  let draftColorwayId = '';
  let draftSwitch = '';
  let draftKeycap = '';
  let draftProfileId = '';

  const close = () => {
    mask.classList.remove('open');
    mask.setAttribute('aria-hidden', 'true');
  };

  const resolveProfile = () => {
    if (!model) return null;
    return typeof model === 'string'
      ? (DEVICE_PROFILES.find((p) => p.model === model) || { model, image: null })
      : model;
  };

  const paint = () => {
    if (!card || !model) return;
    const profile = resolveProfile();
    const modelName = profile.model;
    const list = colorwaysFor(profile);
    const active = list.find((c) => c.id === draftColorwayId) || null;
    const previewImg = active ? active.image : profile.image;
    const activeName = active ? active.name : '默认官方效果图';

    const curDev = app.state.device;
    const isCurrentDev = !!curDev && !curDev.demo && curDev.profile.model === modelName;
    const ambiguous = isCurrentDev ? (app.state.ambiguous || []) : [];

    const preview = !previewImg
      ? `<div class="style-empty-art"><span>${esc(modelName)}</span><small>暂无产品图</small></div>`
      : `<img src="${esc(previewImg)}" alt="${esc(modelName)} · ${esc(activeName)}" draggable="false"/>`;

    const cards = [
      profile.image ? `
        <button class="style-item ${active ? '' : 'on'}" data-style-pick="default" type="button" aria-pressed="${!active}">
          <span class="style-thumb is-render"><img src="${esc(profile.image)}" alt="默认效果图" draggable="false" loading="lazy"/></span>
          <span class="style-item-name">默认外观</span>
          ${active ? '' : `<span class="style-check">${ICONS.check}</span>`}
        </button>` : '',
      ...list.map((c) => `
        <button class="style-item ${active?.id === c.id ? 'on' : ''}" data-style-pick="${esc(c.id)}" type="button" aria-pressed="${active?.id === c.id}" title="${esc(c.name)}">
          <span class="style-thumb is-render"><img src="${esc(c.image)}" alt="${esc(c.name)}" draggable="false" loading="lazy"/></span>
          <span class="style-item-name">${esc(c.name)}</span>
          ${active?.id === c.id ? `<span class="style-check">${ICONS.check}</span>` : ''}
        </button>`).join(''),
    ].filter(Boolean).join('');

    const specSummary = [activeName, draftKeycap, draftSwitch].filter(Boolean).join(' · ');

    card.innerHTML = `
      <div class="style-head">
        <div class="style-head-t">
          <span class="style-kicker">${ICONS.palette}<span>键盘外观与配置</span></span>
          <h3>${esc(modelName)} 个人外观与硬件规格</h3>
          <p>选择你的机身配色并填写键帽与轴体，点击「确定保存」后将固定展示在概览页。</p>
        </div>
        <button class="style-close" data-style-close type="button" aria-label="关闭">${ICONS.close}</button>
      </div>
      <div class="style-preview is-render">
        <div class="style-stage">${preview}</div>
        <div class="style-preview-bar">
          <span class="style-preview-name">${ICONS.check}<span>${esc(specSummary)}</span></span>
          <span class="style-preview-sub">${active ? '官网配色' : '默认外观'}</span>
        </div>
      </div>
      ${cards ? `
        <div class="style-sec">
          <div class="style-sec-head"><strong>外观配色</strong><span class="muted">共 ${list.length} 款官网配色</span></div>
          <div class="style-grid" role="group" aria-label="可选配色">${cards}</div>
        </div>` : ''}
      <div class="style-specs">
        <div class="style-field">
          <label for="spec-keycap">键帽</label>
          <input type="text" id="spec-keycap" data-spec-input="keycap" value="${esc(draftKeycap)}" maxlength="24" placeholder="例如：雾透键帽（可留空）"/>
          <div class="spec-presets">
            ${KEYCAP_PRESETS.map((n) => `<button type="button" class="spec-preset ${draftKeycap === n ? 'on' : ''}" data-preset-keycap="${esc(n)}">${esc(n)}</button>`).join('')}
          </div>
        </div>
        <div class="style-field">
          <label for="spec-switch">轴体</label>
          <input type="text" id="spec-switch" data-spec-input="switch" value="${esc(draftSwitch)}" maxlength="24" placeholder="例如：烟云轴（可留空）"/>
          <div class="spec-presets">
            ${SWITCH_PRESETS.map((n) => `<button type="button" class="spec-preset ${draftSwitch === n ? 'on' : ''}" data-preset-switch="${esc(n)}">${esc(n)}</button>`).join('')}
          </div>
        </div>
      </div>
      ${ambiguous.length > 1 ? `
        <div class="style-model-row">
          <label for="spec-model-select">同 PID 型号校正</label>
          <select id="spec-model-select" data-spec-model>
            ${ambiguous.map((m) => `<option value="${esc(m.id)}" ${(draftProfileId || curDev.profile.id) === m.id ? 'selected' : ''}>${esc(m.displayName)} · ${m.keyCount} 键</option>`).join('')}
          </select>
        </div>` : ''}
      <div class="style-foot">
        <span class="muted">配色、键帽与轴体属物理外观部件，固件无法自动识别，设置一次后永久保存在本机。</span>
        <div class="style-foot-actions">
          <button class="btn ghost sm" data-style-close type="button">取消</button>
          <button class="btn primary sm" data-style-confirm type="button">${ICONS.check}<span>确定保存</span></button>
        </div>
      </div>`;
  };

  const syncPreviewBar = () => {
    const profile = resolveProfile();
    if (!profile) return;
    const list = colorwaysFor(profile);
    const active = list.find((c) => c.id === draftColorwayId) || null;
    const activeName = active ? active.name : '默认官方效果图';
    const specSummary = [activeName, draftKeycap.trim(), draftSwitch.trim()].filter(Boolean).join(' · ');
    const el = card?.querySelector('.style-preview-name span');
    if (el) el.textContent = specSummary;
    card?.querySelectorAll('[data-preset-keycap]').forEach((b) => {
      b.classList.toggle('on', b.dataset.presetKeycap === draftKeycap.trim());
    });
    card?.querySelectorAll('[data-preset-switch]').forEach((b) => {
      b.classList.toggle('on', b.dataset.presetSwitch === draftSwitch.trim());
    });
  };

  const confirm = async () => {
    const profile = resolveProfile();
    if (!profile) return close();
    const curDev = app.state.device;
    const targetModel = profile.model;
    app.setHardwareConfig(targetModel, {
      colorwayId: draftColorwayId,
      switchName: draftSwitch.trim(),
      keycapName: draftKeycap.trim(),
    });
    if (curDev && !curDev.demo && draftProfileId && draftProfileId !== curDev.profile.id) {
      await app.setProfile(draftProfileId);
    }
    close();
  };

  mask.addEventListener('click', (e) => {
    if (e.target === mask || e.target.closest('[data-style-close]')) return close();
    if (e.target.closest('[data-style-confirm]')) return confirm();
    const pick = e.target.closest('[data-style-pick]');
    if (pick) {
      const id = pick.dataset.stylePick;
      draftColorwayId = id === 'default' ? '' : id;
      paint();
      return;
    }
    const pk = e.target.closest('[data-preset-keycap]');
    if (pk) {
      const val = pk.dataset.presetKeycap;
      draftKeycap = draftKeycap.trim() === val ? '' : val;
      const inp = card?.querySelector('[data-spec-input="keycap"]');
      if (inp) inp.value = draftKeycap;
      syncPreviewBar();
      return;
    }
    const ps = e.target.closest('[data-preset-switch]');
    if (ps) {
      const val = ps.dataset.presetSwitch;
      draftSwitch = draftSwitch.trim() === val ? '' : val;
      const inp = card?.querySelector('[data-spec-input="switch"]');
      if (inp) inp.value = draftSwitch;
      syncPreviewBar();
    }
  });

  mask.addEventListener('input', (e) => {
    const kind = e.target?.dataset?.specInput;
    if (kind === 'keycap') {
      draftKeycap = e.target.value;
      syncPreviewBar();
    } else if (kind === 'switch') {
      draftSwitch = e.target.value;
      syncPreviewBar();
    }
  });

  mask.addEventListener('change', (e) => {
    if (e.target?.matches?.('[data-spec-model]')) {
      draftProfileId = e.target.value;
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && mask.classList.contains('open')) close();
  });

  app.openColorwayModal = (profileOrModel) => {
    if (!profileOrModel) return;
    model = profileOrModel;
    const profile = resolveProfile();
    const skin = resolveSkin(profile, app.settings.colorwayByModel || {});
    const spec = app.hardwareSpecOf(profile);
    draftColorwayId = skin.colorway?.id || '';
    draftSwitch = spec.switchName || '';
    draftKeycap = spec.keycapName || '';
    draftProfileId = app.state.device?.profile?.id || '';
    paint();
    mask.classList.add('open');
    mask.setAttribute('aria-hidden', 'false');
  };
  app.closeColorwayModal = close;
}
