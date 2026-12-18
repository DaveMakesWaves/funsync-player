// The Devices panel's E-stim tab: the sound output for e-stim audio files, its level, fade-in, build-up and delay
// (renderer/js/estim-audio.js has the rules). Mounted when the tab is first shown.
//
// The level follows the Buttplug e-stim Safety Cap: 70 % by default, the value turns to the warning colour from 70,
// and RAISING it above 90 asks first (Cancel keeps the level it had). Lowering never asks.

import { t } from '../js/i18n.js';
import { ESTIM_DEFAULTS, ESTIM_LIMITS, normaliseEstimSettings } from '../js/estim-audio.js';

const STATUS_LED = { ready: 'connected', checking: 'connecting', missing: 'error', error: 'error', off: 'disconnected' };

/** The tab LED state for an engine status. */
export function estimLedState(status) { return STATUS_LED[status] || 'disconnected'; }

/** The status line for an engine status. */
export function estimStatusText(status, label) {
  const device = label || t('connection.estim.unnamedOutput');
  if (status === 'ready') return t('connection.estim.statusReady', { device });
  if (status === 'checking') return t('connection.estim.statusChecking');
  if (status === 'missing') return t('connection.estim.statusMissing', { device });
  if (status === 'error') return t('connection.estim.statusError', { device });
  return t('connection.estim.statusOff');
}

export class EstimAudioPanel {
  /**
   * @param {object} o
   * @param {HTMLElement} o.element the mount
   * @param {import('../js/estim-audio.js').EstimAudio} o.engine
   * @param {{get: Function, set: Function}} o.settings
   * @param {() => {hasVideo: boolean, file: string|null}} [o.getNow] the loaded video's e-stim file
   * @param {(title: string, body: string, opts: object) => Promise<boolean>} o.confirm
   * @param {(state: string) => void} [o.onLed]
   */
  constructor({ element, engine, settings, getNow, confirm, onLed }) {
    this.el = element;
    this.engine = engine;
    this.settings = settings;
    this.getNow = getNow || (() => ({ hasVideo: false, file: null }));
    this.confirm = confirm;
    this.onLed = onLed || (() => {});
    this._outputs = [];
    this._render();
    this._off = engine.onEvent((e) => { if (e.type === 'change' || e.type.startsWith('device')) this.update(); });
    this.refreshOutputs();
  }

  _saved() { return normaliseEstimSettings(this.settings.get('estim') || ESTIM_DEFAULTS); }

  async _save(partial) {
    const next = { ...this._saved(), ...partial };
    this.settings.set('estim', next);
    await this.engine.configure(next);
    this.update();
  }

  _render() {
    const el = this.el;
    el.innerHTML = '';
    el.classList.add('estim-panel');
    const mk = (tag, cls, text) => {
      const n = document.createElement(tag);
      if (cls) n.className = cls;
      if (text != null) n.textContent = text;
      return n;
    };

    const status = mk('div', 'connection-panel__status');
    this._led = mk('span', 'connection-panel__led');
    this._statusText = mk('span', 'connection-panel__status-text');
    this._statusText.setAttribute('role', 'status');
    status.append(this._led, this._statusText);

    const intro = mk('p', 'connection-panel__hint estim-panel__intro', t('connection.estim.intro'));

    const form = mk('div', 'connection-panel__form');
    const outLabel = mk('label', 'connection-panel__label', t('connection.estim.output'));
    outLabel.htmlFor = 'estim-output-select';
    const row = mk('div', 'connection-panel__input-row');
    this._select = mk('select', 'connection-panel__input');
    this._select.id = 'estim-output-select';
    this._select.setAttribute('aria-describedby', 'estim-output-hint');
    this._select.addEventListener('change', () => this._onPick());
    this._refreshBtn = mk('button', 'connection-panel__btn connection-panel__btn--utility', t('connection.estim.refresh'));
    this._refreshBtn.type = 'button';
    this._refreshBtn.addEventListener('click', () => this.refreshOutputs({ recheck: true }));
    row.append(this._select, this._refreshBtn);
    const outHint = mk('p', 'connection-panel__hint', t('connection.estim.outputHint'));
    outHint.id = 'estim-output-hint';
    form.append(outLabel, row, outHint);

    const section = mk('div', 'connection-panel__section connection-panel__device-safety-section');

    // Level (the safety cap)
    const levelRow = mk('div', 'connection-panel__device-safety');
    const levelLabel = mk('span', null, t('connection.estim.level'));
    this._level = mk('input', 'connection-panel__safety-slider');
    Object.assign(this._level, { type: 'range', min: '0', max: '100', step: '1' });
    this._level.setAttribute('aria-label', t('connection.estim.levelAria'));
    this._levelVal = mk('span', 'connection-panel__safety-value');
    this._level.addEventListener('input', () => this._showLevel(Number(this._level.value)));
    this._level.addEventListener('change', () => this._commitLevel());
    levelRow.append(levelLabel, this._level, this._levelVal);

    // Fade in
    const fadeRow = mk('div', 'connection-panel__device-safety');
    const fadeLabel = mk('span', null, t('connection.estim.fadeIn'));
    this._fade = mk('input', 'connection-panel__safety-slider');
    Object.assign(this._fade, {
      type: 'range', min: String(ESTIM_LIMITS.fadeInMinMs / 1000), max: String(ESTIM_LIMITS.fadeInMaxMs / 1000), step: '0.1',
    });
    this._fade.setAttribute('aria-label', t('connection.estim.fadeInAria'));
    this._fadeVal = mk('span', 'connection-panel__safety-value');
    this._fade.addEventListener('input', () => { this._fadeVal.textContent = this._seconds(Number(this._fade.value)); });
    this._fade.addEventListener('change', () => this._save({ fadeInMs: Math.round(Number(this._fade.value) * 1000) }));
    fadeRow.append(fadeLabel, this._fade, this._fadeVal);

    // Build-up over the video
    const buildRow = mk('div', 'connection-panel__device-safety');
    const buildLabel = mk('span', null, t('connection.estim.buildUp'));
    this._build = mk('input', 'connection-panel__safety-slider');
    Object.assign(this._build, { type: 'range', min: '0', max: '100', step: '5' });
    this._build.setAttribute('aria-label', t('connection.estim.buildUpAria'));
    this._build.setAttribute('aria-describedby', 'estim-build-hint');
    this._buildVal = mk('span', 'connection-panel__safety-value');
    this._build.addEventListener('input', () => this._showBuild(Number(this._build.value)));
    this._build.addEventListener('change', () => this._save({ buildUpPct: Number(this._build.value) }));
    buildRow.append(buildLabel, this._build, this._buildVal);
    this._buildHint = mk('p', 'connection-panel__hint');
    this._buildHint.id = 'estim-build-hint';

    // Delay (ScriptPlayer's audio delay: ±2.5 s in 25 ms steps)
    const delayRow = mk('div', 'connection-panel__setting-row');
    const delayLabel = mk('span', 'connection-panel__setting-label', t('connection.estim.delay'));
    const earlier = mk('button', 'connection-panel__action connection-panel__action--utility', '−');
    earlier.type = 'button';
    earlier.setAttribute('aria-label', t('connection.estim.delayEarlier', { ms: ESTIM_LIMITS.delayStepMs }));
    earlier.title = earlier.getAttribute('aria-label');
    this._delayVal = mk('span', 'connection-panel__setting-value');
    this._delayVal.setAttribute('aria-live', 'polite');
    const later = mk('button', 'connection-panel__action connection-panel__action--utility', '+');
    later.type = 'button';
    later.setAttribute('aria-label', t('connection.estim.delayLater', { ms: ESTIM_LIMITS.delayStepMs }));
    later.title = later.getAttribute('aria-label');
    const reset = mk('button', 'connection-panel__action connection-panel__action--utility', t('connection.estim.delayReset'));
    reset.type = 'button';
    earlier.addEventListener('click', () => this._nudgeDelay(-ESTIM_LIMITS.delayStepMs));
    later.addEventListener('click', () => this._nudgeDelay(ESTIM_LIMITS.delayStepMs));
    reset.addEventListener('click', () => this._save({ delayMs: 0 }));
    delayRow.append(delayLabel, earlier, this._delayVal, later, reset);
    const delayHint = mk('p', 'connection-panel__hint', t('connection.estim.delayHint'));

    section.append(levelRow, fadeRow, buildRow, this._buildHint, delayRow, delayHint);

    this._now = mk('p', 'connection-panel__hint estim-panel__now');
    const safety = mk('p', 'connection-panel__hint estim-panel__safety', t('connection.estim.safety'));

    el.append(status, intro, form, section, this._now, safety);
    this.update();
  }

  _seconds(s) { return t('connection.estim.seconds', { seconds: (Math.round(s * 10) / 10).toFixed(1) }); }

  _showLevel(v) {
    this._levelVal.textContent = `${v}%`;
    this._levelVal.classList.toggle('connection-panel__safety-value--warn', v >= ESTIM_LIMITS.levelWarn);
  }

  _showBuild(v) {
    this._buildVal.textContent = v > 0 ? `${v}%` : t('connection.estim.buildUpOff');
    this._buildHint.textContent = v > 0
      ? t('connection.estim.buildUpHint', { start: 100 - v })
      : t('connection.estim.buildUpOffHint');
  }

  async _commitLevel() {
    const v = Number(this._level.value);
    const prev = this._saved().level;
    if (v > ESTIM_LIMITS.levelConfirm && v > prev) {
      const ok = await this.confirm(
        t('connection.estim.highLevelTitle'),
        t('connection.estim.highLevelBody', { percent: v }),
        { confirmText: t('connection.estim.highLevelConfirm', { percent: v }) },
      );
      if (!ok) {
        // Nothing changes on Cancel: the level it had.
        this._level.value = String(prev);
        this._showLevel(prev);
        return;
      }
    }
    await this._save({ level: v });
  }

  _nudgeDelay(step) {
    const cur = this._saved().delayMs;
    const next = Math.max(-ESTIM_LIMITS.delayMs, Math.min(ESTIM_LIMITS.delayMs, cur + step));
    if (next !== cur) this._save({ delayMs: next });
  }

  async _onPick() {
    const id = this._select.value;
    if (!id) { await this._save({ deviceId: '', deviceLabel: '' }); return; }
    const o = this._outputs.find((x) => x.id === id);
    if (!o) return;                       // the "(not connected)" entry of the saved device: nothing to change
    await this._save({ deviceId: o.id, deviceLabel: o.label });
  }

  /** List the outputs again; `recheck` also looks the saved device up again (Refresh). */
  async refreshOutputs({ recheck = false } = {}) {
    this._outputs = await this.engine.listOutputs();
    if (recheck) await this.engine.refresh();
    this._fillSelect();
    this.update();
  }

  _fillSelect() {
    const s = this._saved();
    const sel = this._select;
    sel.innerHTML = '';
    const none = document.createElement('option');
    none.value = '';
    none.textContent = t('connection.estim.outputNone');
    sel.appendChild(none);
    for (const o of this._outputs) {
      const opt = document.createElement('option');
      opt.value = o.id;
      opt.textContent = o.label || t('connection.estim.unnamedOutput');
      sel.appendChild(opt);
    }
    const current = this.engine.device?.id || s.deviceId;
    if (current && !this._outputs.some((o) => o.id === current)) {
      // The saved device is not here: shown, so the choice is visible, but there is nothing to play on.
      const gone = document.createElement('option');
      gone.value = current;
      gone.textContent = t('connection.estim.outputMissing', { device: s.deviceLabel || t('connection.estim.unnamedOutput') });
      sel.appendChild(gone);
    }
    sel.value = current || '';
  }

  /** Repaint from the saved settings and the engine's state. */
  update() {
    const s = this._saved();
    const st = this.engine.status;
    const led = estimLedState(st);
    this._led.className = 'connection-panel__led';
    if (led !== 'disconnected') this._led.classList.add(`connection-panel__led--${led}`);
    this._statusText.textContent = estimStatusText(st, this.engine.device?.label || s.deviceLabel);
    this.onLed(led);
    if (this._select.options.length && this._select.value !== (this.engine.device?.id || s.deviceId || '')) this._fillSelect();
    if (document.activeElement !== this._level) { this._level.value = String(s.level); this._showLevel(s.level); }
    if (document.activeElement !== this._fade) {
      this._fade.value = String(s.fadeInMs / 1000);
      this._fadeVal.textContent = this._seconds(s.fadeInMs / 1000);
    }
    if (document.activeElement !== this._build) { this._build.value = String(s.buildUpPct); this._showBuild(s.buildUpPct); }
    this._delayVal.textContent = t('connection.estim.delayValue', { ms: s.delayMs > 0 ? `+${s.delayMs}` : String(s.delayMs) });
    const now = this.getNow();
    const name = now.file ? String(now.file).split(/[\\/]/).pop() : '';
    // No output chosen: nothing was looked for, so say how it starts rather than "none found".
    this._now.textContent = !s.deviceId ? t('connection.estim.nowOff')
      : !now.hasVideo ? t('connection.estim.nowNoVideo')
      : name ? t('connection.estim.nowFile', { file: name }) : t('connection.estim.nowNone');
  }

  destroy() { this._off?.(); this.el.innerHTML = ''; }
}
