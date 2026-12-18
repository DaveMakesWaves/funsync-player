// E-stim audio: play a video's e-stim audio file on a sound output the user chose, in time with the video
// (lr_x3, Discord #feature-requests, 2026-12-11: ScriptPlayer's "e-stim audio device", the one thing they still
// kept ScriptPlayer for).
//
// What ScriptPlayer does (FredTungsten/ScriptPlayer, GPL-3.0, read 2026-12-11; AudioFileTimeSource.cs):
// a chosen output device; on each video, the audio file with the video's name (`Video.mp3`, or `Video.mp4.mp3`)
// played on it; play / pause / seek follow the video; a drift over 150 ms is jumped back into place; an audio
// delay of -2.5 s to +2.5 s in 25 ms steps. Kept here.
//
// What it does not do, and this does (the safety rules; Dave, 2026-12-11: "build the e-stim feature"):
//  - Its own level (0-100 %, 70 by default, like the Buttplug e-stim cap): the file never plays at whatever the
//    system volume is. The main volume and mute do not touch it.
//  - Every start fades in (1 s by default; ScriptPlayer's Funstim mode does the same): on play, after a seek,
//    after Z, after the output came back. A drift correction dips and fades back in a quarter of a second.
//  - It stops at once (a 25 ms ramp, so no click) on pause, a seek, a stall, the video's end, Stop all and Z.
//  - The output must be a named device. Windows' "Default" and "Communications" entries are never offered: the
//    default can move to another device under it. If the chosen device is missing it does not play, and it never
//    plays on another output (ScriptPlayer falls back to the Windows default device: the e-stim signal on the
//    speakers, or the speakers' sound on the e-stim box). Any device change silences it first, then checks.
//  - It plays at 1x only. At another speed it is silent (faster also raises the signal's pitch).
//  - Only with the local player (inline, mini, pop-out): a headset or phone session leaves it silent.
//  - Optional build-up over the video (ScriptPlayer's Funstim "ramp"): the level starts lower and reaches the set
//    level at the end.
//
// The sound goes element -> MediaElementSource -> GainNode -> an AudioContext whose sinkId is the device. The
// element's own output is gone once it has a MediaElementSource, so a closed or failed context is silence, never
// the default output. Gain ramps run on the audio thread, so a busy page cannot stretch a fade.

import { isAudioPath } from './video-load-check.js';

export const ESTIM_AUDIO_EXTS = Object.freeze(['mp3', 'wav', 'flac', 'ogg', 'm4a']);
export const ESTIM_DEFAULTS = Object.freeze({
  deviceId: '', deviceLabel: '', level: 70, fadeInMs: 1000, buildUpPct: 0, delayMs: 0,
});
export const ESTIM_LIMITS = Object.freeze({
  delayMs: 2500, delayStepMs: 25, fadeInMinMs: 100, fadeInMaxMs: 5000, levelWarn: 70, levelConfirm: 90,
});

const STOP_RAMP_S = 0.025;     // a cut with no click
const REFADE_S = 0.25;         // after a drift correction
const TICK_MS = 100;
const DRIFT_LOCAL_S = 0.15;    // ScriptPlayer's limit
const DRIFT_PROXY_S = 0.3;     // the pop-out's clock comes over IPC
const DRIFT_GAP_MS = 1500;     // at most one drift correction per 1.5 s (unless the jump is big)
const BIG_JUMP_S = 1;
const VIRTUAL_IDS = new Set(['default', 'communications']);

/**
 * The e-stim audio files to look for beside a video, in order (ScriptPlayer's FileFinder): the video's whole name
 * with an audio extension added (`Video.mp4.mp3`), then the extension swapped (`Video.mp3`).
 * An audio file opened as the main item gets the added names only (`Song.mp3.mp3`): `Song.flac` beside `Song.mp3`
 * is the same song in another format, and music must never reach an e-stim box by a guess.
 * @param {string} videoPath
 * @returns {string[]}
 */
export function estimCandidates(videoPath) {
  const p = String(videoPath || '');
  if (!p) return [];
  const cut = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'));
  const dir = p.slice(0, cut + 1);
  const base = p.slice(cut + 1);
  const dot = base.lastIndexOf('.');
  if (!base || dot <= 0) return [];
  const stem = base.slice(0, dot);
  const added = ESTIM_AUDIO_EXTS.map((e) => `${p}.${e}`);
  if (isAudioPath(p)) return added;
  return [...added, ...ESTIM_AUDIO_EXTS.map((e) => `${dir}${stem}.${e}`)];
}

/**
 * The outputs to offer: real audio outputs only, never Windows' "Default" / "Communications" entries, never one
 * without an id (no permission to see them).
 * @param {Array<{kind: string, deviceId: string, label: string}>} devices from enumerateDevices()
 * @returns {Array<{id: string, label: string}>}
 */
export function outputChoices(devices) {
  const out = [];
  for (const d of devices || []) {
    if (d?.kind !== 'audiooutput' || !d.deviceId || VIRTUAL_IDS.has(d.deviceId)) continue;
    out.push({ id: d.deviceId, label: String(d.label || '') });
  }
  return out;
}

/**
 * Find the saved output among the present ones: by id, else by its exact label when exactly one output has it
 * (ScriptPlayer keeps the device by name; Chromium ids can change). null = not present.
 * @param {Array<{id: string, label: string}>} choices
 * @param {{deviceId?: string, deviceLabel?: string}} saved
 * @returns {{id: string, label: string} | null}
 */
export function resolveDevice(choices, saved) {
  if (!saved?.deviceId) return null;
  const byId = choices.find((c) => c.id === saved.deviceId);
  if (byId) return byId;
  const label = String(saved.deviceLabel || '');
  if (!label) return null;
  const byLabel = choices.filter((c) => c.label === label);
  return byLabel.length === 1 ? byLabel[0] : null;
}

/** The settings, each clamped to what the controls allow; a missing or broken value is the default. */
export function normaliseEstimSettings(raw) {
  const s = raw && typeof raw === 'object' ? raw : {};
  const num = (v, d) => (Number.isFinite(Number(v)) && v !== '' && v !== null ? Number(v) : d);
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  return {
    deviceId: typeof s.deviceId === 'string' ? s.deviceId : '',
    deviceLabel: typeof s.deviceLabel === 'string' ? s.deviceLabel : '',
    level: clamp(Math.round(num(s.level, ESTIM_DEFAULTS.level)), 0, 100),
    fadeInMs: clamp(Math.round(num(s.fadeInMs, ESTIM_DEFAULTS.fadeInMs)), ESTIM_LIMITS.fadeInMinMs, ESTIM_LIMITS.fadeInMaxMs),
    buildUpPct: clamp(Math.round(num(s.buildUpPct, 0)), 0, 100),
    delayMs: clamp(Math.round(num(s.delayMs, 0) / ESTIM_LIMITS.delayStepMs) * ESTIM_LIMITS.delayStepMs,
      -ESTIM_LIMITS.delayMs, ESTIM_LIMITS.delayMs),
  };
}

/**
 * The share of the level at time `t` with a build-up of `pct` %: 1 - pct at the start, 1 at the end.
 * @param {number} t seconds
 * @param {number} duration seconds (unknown: the full level)
 * @param {number} pct 0..100
 */
export function buildUpFactor(t, duration, pct) {
  const r = Math.min(1, Math.max(0, (Number(pct) || 0) / 100));
  if (!r || !(duration > 0)) return 1;
  const x = Math.min(1, Math.max(0, (Number(t) || 0) / duration));
  return 1 - r + r * x;
}

export class EstimAudio {
  /**
   * @param {object} [env] injectable for tests
   * @param {Function} [env.AudioContext]
   * @param {() => HTMLAudioElement} [env.createAudio]
   * @param {{enumerateDevices: Function, addEventListener?: Function, removeEventListener?: Function}} [env.mediaDevices]
   * @param {(path: string) => string} [env.toUrl]
   * @param {() => number} [env.now] ms
   * @param {Function} [env.setInterval]
   * @param {Function} [env.clearInterval]
   * @param {{log: Function, warn: Function}} [env.log]
   */
  constructor(env = {}) {
    const g = typeof window !== 'undefined' ? window : globalThis;
    this._AC = env.AudioContext || g.AudioContext || null;
    this._createAudio = env.createAudio || (() => new g.Audio());
    this._md = env.mediaDevices || g.navigator?.mediaDevices || null;
    this._toUrl = env.toUrl || ((p) => p);
    this._now = env.now || (() => Date.now());
    this._setInterval = env.setInterval || ((f, ms) => g.setInterval(f, ms));
    this._clearInterval = env.clearInterval || ((id) => g.clearInterval(id));
    this._setTimeout = env.setTimeout || ((f, ms) => g.setTimeout(f, ms));
    this._log = env.log || console;

    this.settings = normaliseEstimSettings({});
    this.status = 'off';          // off | checking | ready | missing | error
    this.device = null;           // {id, label} when ready
    this.file = null;
    this.on = false;              // audio running toward the device (it may still be fading)
    this._player = null;
    this._held = false;           // Z
    this._stopLatch = false;      // Stop all: silent until the player has been seen paused
    this._rateNoted = false;
    this._lastDriftFix = -1e9;
    this._ctx = null;
    this._gain = null;
    this._audio = null;
    this._source = null;
    this._ready = false;          // the file can play (canplay seen)
    this._timer = null;
    this._fadeUntil = 0;
    this._fadeTarget = 0;
    this._gainZero = true;        // a silence is already scheduled: another must not re-read a stale gain value
    this._starting = false;
    this._resolveToken = 0;
    this._listeners = new Set();
    this._destroyed = false;
    this._onPlayerJump = () => this._silence('jump');
    this._onPlayerStop = () => this._silence('pause');
    this._onPlayerGo = () => this._reconcile();
    this._onDeviceChange = () => this._deviceChanged();
    this._md?.addEventListener?.('devicechange', this._onDeviceChange);
  }

  /** @param {(e: {type: string, [k: string]: any}) => void} fn @returns {() => void} unsubscribe */
  onEvent(fn) {
    this._listeners.add(fn);
    return () => this._listeners.delete(fn);
  }

  _emit(type, detail = {}) {
    for (const fn of [...this._listeners]) {
      try { fn({ type, ...detail }); } catch (err) { this._log.warn?.('[Estim] listener failed:', err?.message || err); }
    }
  }

  /** The outputs to offer (see outputChoices). Never throws: no access = []. */
  async listOutputs() {
    try {
      return outputChoices(await this._md?.enumerateDevices?.() || []);
    } catch (err) {
      this._log.warn?.('[Estim] could not list the sound outputs:', err?.message || err);
      return [];
    }
  }

  /**
   * New settings (the Devices panel, or start-up). A new device is looked up and checked before anything plays.
   * @param {object} raw settings.estim
   */
  async configure(raw) {
    const next = normaliseEstimSettings(raw);
    const prev = this.settings;
    this.settings = next;
    const deviceChanged = next.deviceId !== prev.deviceId || next.deviceLabel !== prev.deviceLabel
      || (next.deviceId && this.status === 'off');
    if (deviceChanged) await this._resolve();
    else this._applyLevel(undefined, { lower: next.level < prev.level || next.buildUpPct > prev.buildUpPct });
    this._emit('change');
  }

  /** Look the saved output up again (Refresh, a device change). */
  async refresh() { await this._resolve(); this._emit('change'); }

  async _resolve() {
    const token = ++this._resolveToken;
    const before = this.status;
    this._silence('device-check');
    if (!this.settings.deviceId) {
      this.device = null;
      this.status = 'off';
      this._closeContext();
      return;
    }
    this.status = 'checking';
    const found = resolveDevice(await this.listOutputs(), this.settings);
    if (token !== this._resolveToken || this._destroyed) return;
    if (!found) {
      this.device = null;
      this.status = 'missing';
      if (before !== 'missing') this._emit('deviceMissing', { label: this.settings.deviceLabel });
      return;
    }
    try {
      await this._ensureContext(found.id);
      if (token !== this._resolveToken || this._destroyed) return;
      const wasMissing = this.device === null;
      this.device = found;
      this.status = 'ready';
      if (found.id !== this.settings.deviceId) this._emit('deviceIdChanged', { id: found.id, label: found.label });
      if (wasMissing) this._emit('deviceReady', { label: found.label });
      this._reconcile();
    } catch (err) {
      if (token !== this._resolveToken) return;
      this.device = null;
      this.status = err?.name === 'NotFoundError' ? 'missing' : 'error';
      this._log.warn?.(`[Estim] the output "${found.label}" could not be used: ${err?.name || ''} ${err?.message || err}`);
      this._emit(this.status === 'missing' ? 'deviceMissing' : 'error', { label: found.label, message: err?.message || String(err) });
    }
  }

  async _ensureContext(sinkId) {
    if (!this._AC) throw Object.assign(new Error('no Web Audio'), { name: 'NotSupportedError' });
    if (!this._ctx || this._ctx.state === 'closed') {
      // On no output at all until the chosen device is set: never a moment on the default one.
      let ctx;
      try { ctx = new this._AC({ latencyHint: 'playback', sinkId: { type: 'none' } }); } catch { ctx = new this._AC({ latencyHint: 'playback' }); }
      ctx.onerror = () => this._contextFailed();
      this._ctx = ctx;
      this._gain = ctx.createGain();
      this._gain.gain.value = 0;
      this._gain.connect(ctx.destination);
      this._source = null;
      this._ensureAudio();
    }
    // Rejects for a device that is not there: nothing plays, nothing moves to another output.
    if (this._ctx.sinkId !== sinkId) await this._ctx.setSinkId(sinkId);
    if (this._ctx.state === 'running' && !this.on) await this._ctx.suspend?.();
  }

  _ensureAudio() {
    if (!this._ctx) return;
    if (!this._audio) {
      const a = this._createAudio();
      a.preload = 'auto';
      a.addEventListener?.('canplay', () => { this._ready = true; this._reconcile(); });
      a.addEventListener?.('error', () => this._fileFailed());
      a.addEventListener?.('ended', () => this._silence('end'));
      this._audio = a;
      if (this.file) { a.src = this._toUrl(this.file); a.load?.(); }
    }
    if (!this._source) {
      this._source = this._ctx.createMediaElementSource(this._audio);
      this._source.connect(this._gain);
    }
  }

  _contextFailed() {
    this._log.warn?.('[Estim] the sound output failed; e-stim audio stopped');
    this._silence('context-error', { hard: true });
    this._stopLatch = true;
    this.status = 'error';
    this.device = null;
    this._emit('error', { label: this.settings.deviceLabel, message: 'output failed' });
    this._emit('change');
  }

  _fileFailed() {
    if (!this.file) return;
    const file = this.file;
    this._log.warn?.(`[Estim] could not play the e-stim audio ${file}`);
    this.load(null);
    this._emit('fileError', { file });
  }

  async _deviceChanged() {
    if (!this.settings.deviceId || this._destroyed) return;
    // Silence first, then check: never a moment on the wrong output.
    this._silence('device-change', { hard: true });
    const wasReady = this.status === 'ready';
    await this._resolve();
    if (wasReady && this.status !== 'ready') {
      // Plugged back in mid-video, it does not start by itself: silent until the player has been paused and
      // played again (as after Stop all). Someone re-connecting a box is not asking for the signal back yet.
      this._stopLatch = true;
      this._emit('deviceLost', { label: this.settings.deviceLabel });
    }
    this._emit('change');
  }

  /**
   * The e-stim audio file of the video now loaded (null: none). Silent until the player plays it.
   * @param {string|null} filePath
   */
  load(filePath) {
    const next = filePath || null;
    if (next === this.file) return;
    this._silence('new-file', { hard: true });
    this.file = next;
    this._ready = false;
    this._stopLatch = false;
    // The element exists only with its context (_ensureContext): an element with no MediaElementSource would
    // play on the default output.
    if (this._audio) {
      if (next) { this._audio.src = this._toUrl(next); this._audio.load?.(); }
      else { this._audio.removeAttribute?.('src'); this._audio.load?.(); }
    }
    this._syncTimer();
    if (next) this._log.log?.(`[Estim] e-stim audio for this video: ${next}`);
    this._emit('change');
  }

  /**
   * The player whose clock it follows (the inline player, the pop-out's proxy), or null (a headset or a phone
   * drives playback: silent).
   */
  setPlayer(player) {
    if (player === this._player) return;
    this._unbindPlayer();
    this._silence('player-change');
    this._stopLatch = false;
    this._player = player || null;
    const v = this._player?.video;
    if (v?.addEventListener) {
      for (const t of ['seeking', 'seeked', 'emptied']) v.addEventListener(t, this._onPlayerJump);
      for (const t of ['pause', 'ended', 'waiting', 'ratechange']) v.addEventListener(t, this._onPlayerStop);
      v.addEventListener('playing', this._onPlayerGo);
    }
    this._syncTimer();
  }

  _unbindPlayer() {
    const v = this._player?.video;
    if (!v?.removeEventListener) return;
    for (const t of ['seeking', 'seeked', 'emptied']) v.removeEventListener(t, this._onPlayerJump);
    for (const t of ['pause', 'ended', 'waiting', 'ratechange']) v.removeEventListener(t, this._onPlayerStop);
    v.removeEventListener('playing', this._onPlayerGo);
  }

  /** Z (Edge Hold): silent while held; its release fades back in. */
  setHeld(held) {
    this._held = !!held;
    if (this._held) this._silence('edge');
    else this._reconcile();
  }

  /** Stop all: silent now, and until the player has been seen paused (a pop-out that missed the pause). */
  stopAll() {
    const was = this.on;
    this._stopLatch = true;
    this._silence('stop-all', { hard: true });
    return was;
  }

  _syncTimer() {
    const want = !!(this.file && this._player && this.settings.deviceId) && !this._destroyed;
    if (want && this._timer == null) this._timer = this._setInterval(() => this._reconcile(), TICK_MS);
    else if (!want && this._timer != null) { this._clearInterval(this._timer); this._timer = null; }
  }

  _isLocal() { return typeof this._player?.video?.readyState === 'number'; }

  /** Should it be sounding now? Returns the audio time to play from, or null. */
  _wanted() {
    const p = this._player;
    const v = p?.video;
    if (!p) return null;
    const paused = p.paused ?? v?.paused;
    if (paused !== false) { this._stopLatch = false; return null; }
    if (this._stopLatch) return null;
    if (!this.file || !this._ready || !this._source || this.status !== 'ready' || this._held) return null;
    if (v?.ended === true || v?.seeking === true) return null;
    // a local video that is buffering: its picture stopped without a pause
    if (this._isLocal() && v.readyState < 3) return null;
    const rate = Number(v?.playbackRate ?? p.playbackRate ?? 1);
    if (Math.abs(rate - 1) > 0.001) {
      if (!this._rateNoted) { this._rateNoted = true; this._emit('rateHeld', { rate }); }
      return null;
    }
    this._rateNoted = false;
    const t = Number(p.currentTime ?? v?.currentTime) - this.settings.delayMs / 1000;
    const dur = Number(this._audio?.duration);
    if (!(t >= 0)) return null;
    if (Number.isFinite(dur) && t >= dur - 0.05) return null;
    return t;
  }

  _targetGain(t) {
    const dur = Number(this._player?.duration ?? this._player?.video?.duration);
    return (this.settings.level / 100) * buildUpFactor(t + this.settings.delayMs / 1000, dur, this.settings.buildUpPct);
  }

  _reconcile() {
    if (this._destroyed) return;
    const t = this._wanted();
    if (t == null) { if (this.on) this._silence('not-wanted'); return; }
    if (this._starting) return;
    const now = this._now();
    if (!this.on) { this._start(t, this.settings.fadeInMs / 1000); return; }
    const a = this._audio;
    const drift = Math.abs(Number(a.currentTime) - t);
    const limit = this._isLocal() ? DRIFT_LOCAL_S : DRIFT_PROXY_S;
    if (drift > limit && (drift > BIG_JUMP_S || now - this._lastDriftFix > DRIFT_GAP_MS)) {
      this._lastDriftFix = now;
      const fade = drift > BIG_JUMP_S ? this.settings.fadeInMs / 1000 : REFADE_S;
      this._log.log?.(`[Estim] ${Math.round(drift * 1000)} ms out: back in place`);
      this._rampTo(0, STOP_RAMP_S);
      a.currentTime = t;
      this._fadeIn(this._targetGain(t), fade, STOP_RAMP_S);
      return;
    }
    this._applyLevel(t);
  }

  async _start(t, fadeS) {
    const ctx = this._ctx;
    const a = this._audio;
    if (!ctx || !a || !this._gain || !this._source) return;
    this.on = true;
    this._starting = true;
    this._setGainNow(0);
    try {
      a.currentTime = t;
      if (ctx.state !== 'running') await ctx.resume();
      if (!this.on) return;                          // stopped while resuming
      await a.play();
      if (!this.on) { a.pause(); return; }
      this._fadeIn(this._targetGain(Number(a.currentTime) || t), fadeS, 0);
      this._emit('change');
    } catch (err) {
      this._log.warn?.('[Estim] could not start the e-stim audio:', err?.message || err);
      this._silence('start-failed', { hard: true });
    } finally {
      this._starting = false;
    }
  }

  _fadeIn(target, fadeS, delayS) {
    const now = this._ctx.currentTime + delayS;
    const p = this._gain.gain;
    p.setValueAtTime(0, now);
    p.linearRampToValueAtTime(Math.max(0, target), now + Math.max(0.001, fadeS));
    this._gainZero = false;
    this._fadeUntil = this._now() + (delayS + fadeS) * 1000;
    this._fadeTarget = Math.max(0, target);
  }

  _rampTo(v, s) {
    if (!this._ctx || !this._gain) return;
    const now = this._ctx.currentTime;
    const p = this._gain.gain;
    p.cancelScheduledValues(now);
    p.setValueAtTime(p.value, now);
    p.linearRampToValueAtTime(v, now + s);
    this._gainZero = v === 0;
  }

  _setGainNow(v) {
    if (!this._ctx || !this._gain) return;
    const now = this._ctx.currentTime;
    this._gain.gain.cancelScheduledValues(now);
    this._gain.gain.setValueAtTime(v, now);
    this._gainZero = v === 0;
  }

  /**
   * Follow the level and the build-up while playing. During a fade-in only a LOWER level is taken (at once, cutting
   * the fade short); a higher one waits for the fade to end.
   */
  _applyLevel(t, { lower = false } = {}) {
    if (!this.on || !this._gain || this._starting) return;
    const time = Number.isFinite(t) ? t : (Number(this._audio?.currentTime) || 0);
    const target = this._targetGain(time);
    if (this._now() < this._fadeUntil) {
      if (!(lower && target < this._fadeTarget)) return;
      this._fadeUntil = 0;
      this._rampTo(target, 0.05);
      return;
    }
    const cur = this._gain.gain.value;
    if (Math.abs(cur - target) < 0.002) return;
    // Down at once; up as gently as a fade-in (a raised level is never a jump). The ramp is a fade of its own:
    // the ticks leave it to finish (re-ramping from the current value each tick crept up and never arrived;
    // the live check of 2026-12-11 caught it).
    const s = target < cur ? 0.05 : Math.max(0.25, this.settings.fadeInMs / 1000);
    this._rampTo(target, s);
    this._fadeUntil = this._now() + s * 1000;
    this._fadeTarget = target;
  }

  /**
   * Silent at once. `hard`: also no fade-out ramp (a device change, an error: not even 25 ms on an output that
   * may be the wrong one).
   */
  _silence(why, { hard = false } = {}) {
    const was = this.on;
    this.on = false;
    this._starting = false;
    this._fadeUntil = 0;
    // Already going to 0: leave it. A second ramp would start from AudioParam.value, which lags what was just
    // scheduled (the audio thread has not run yet) and could put the old level back.
    if (this._gain && this._ctx) {
      if (hard) this._setGainNow(0);                   // reads nothing: always safe
      else if (!this._gainZero) this._rampTo(0, STOP_RAMP_S);
    }
    const a = this._audio;
    if (a && !a.paused) {
      if (hard) a.pause();
      else this._setTimeout(() => { if (!this.on && !a.paused) a.pause(); }, STOP_RAMP_S * 1000 + 10);
    }
    if (was) {
      this._log.log?.(`[Estim] silent (${why})`);
      this._emit('change');
    }
  }

  _closeContext() {
    const ctx = this._ctx;
    this._ctx = null;
    this._gain = null;
    this._source = null;
    // The element was tied to the closed context: a new context needs a new element.
    if (this._audio) {
      try { this._audio.pause(); this._audio.removeAttribute?.('src'); this._audio.load?.(); } catch { /* gone */ }
      this._audio = null;
      this._ready = false;
    }
    try { ctx?.close?.(); } catch { /* already closed */ }
  }

  destroy() {
    if (this._destroyed) return;
    this._silence('destroy', { hard: true });
    this._destroyed = true;
    this._unbindPlayer();
    this._player = null;
    if (this._timer != null) { this._clearInterval(this._timer); this._timer = null; }
    this._md?.removeEventListener?.('devicechange', this._onDeviceChange);
    this._closeContext();
    this._listeners.clear();
  }
}
