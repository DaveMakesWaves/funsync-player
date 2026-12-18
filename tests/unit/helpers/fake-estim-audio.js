// Fakes for the e-stim audio engine (renderer/js/estim-audio.js): an AudioContext whose setSinkId rejects
// NotFoundError for a device that is not present (as Electron 45 did in the 2026-12-11 probe), an AudioParam that
// computes set / linear-ramp schedules, audio elements, a video, and a rig with a manual engine tick.
import { EstimAudio } from '../../../renderer/js/estim-audio.js';

export class FakeParam {
  constructor(ctx) { this.ctx = ctx; this.events = []; this._v = 0; }
  get value() { return this.valueAt(this.ctx.currentTime); }
  set value(v) { this._v = v; this.events = [{ kind: 'set', v, t: 0 }]; }
  setValueAtTime(v, t) { this.events.push({ kind: 'set', v, t }); this.events.sort((a, b) => a.t - b.t); }
  linearRampToValueAtTime(v, t) { this.events.push({ kind: 'ramp', v, t }); this.events.sort((a, b) => a.t - b.t); }
  cancelScheduledValues(t) { this.events = this.events.filter((e) => e.t < t); }
  /** The value the audio thread would give at time `t` (set / linear ramp only). */
  valueAt(t) {
    let v = this._v; let tPrev = 0;
    for (const e of this.events) {
      if (e.t > t) {
        if (e.kind === 'ramp') return v + (e.v - v) * ((t - tPrev) / (e.t - tPrev || 1));
        break;
      }
      v = e.v; tPrev = e.t;
    }
    return v;
  }
  /** Where the schedule ends up. */
  get final() { return this.events.length ? this.events[this.events.length - 1].v : this._v; }
}

export function makeAudioWorld(present) {
  const world = { contexts: [], audios: [], present: new Set(present) };
  class FakeContext {
    constructor(opts) {
      this.opts = opts;
      this.state = 'running';
      this.currentTime = 0;
      this.sinkId = opts?.sinkId && typeof opts.sinkId === 'object' ? opts.sinkId : '';
      this.destination = { kind: 'destination' };
      this.onerror = null;
      world.contexts.push(this);
    }
    async setSinkId(id) {
      if (!world.present.has(id)) { const e = new Error('Requested device not found'); e.name = 'NotFoundError'; throw e; }
      this.sinkId = id;
    }
    async resume() { this.state = 'running'; }
    async suspend() { this.state = 'suspended'; }
    async close() { this.state = 'closed'; }
    createGain() { const g = { gain: new FakeParam(this), connect: (n) => { g.to = n; } }; this.gain = g; return g; }
    createMediaElementSource(el) {
      if (el.sourced) throw new Error('already has a source');
      el.sourced = this;
      return { connect: (n) => { this.sourceTo = n; } };
    }
  }
  const createAudio = () => {
    const a = new EventTarget();
    Object.assign(a, {
      src: '', currentTime: 0, duration: 600, paused: true, preload: '', plays: 0, sourced: null,
      load() {},
      removeAttribute(n) { if (n === 'src') a.src = ''; },
      async play() { a.plays++; a.paused = false; },
      pause() { a.paused = true; },
    });
    world.audios.push(a);
    return a;
  };
  return { world, FakeContext, createAudio };
}

export function makeVideo() {
  const v = new EventTarget();
  Object.assign(v, { paused: true, currentTime: 0, playbackRate: 1, readyState: 4, ended: false, seeking: false, duration: 600 });
  return v;
}
export const asPlayer = (v) => ({
  video: v,
  get paused() { return v.paused; },
  get currentTime() { return v.currentTime; },
  get duration() { return v.duration; },
});

export const DEVICES = [
  { kind: 'audiooutput', deviceId: 'default', label: 'Default - Speakers' },
  { kind: 'audiooutput', deviceId: 'communications', label: 'Communications - Speakers' },
  { kind: 'audiooutput', deviceId: 'spk', label: 'Speakers' },
  { kind: 'audiooutput', deviceId: 'usb1', label: 'USB Audio (e-stim)' },
  { kind: 'audioinput', deviceId: 'mic', label: 'Microphone' },
];

export function setup({ devices = DEVICES, present = ['spk', 'usb1'] } = {}) {
  const { world, FakeContext, createAudio } = makeAudioWorld(present);
  const md = new EventTarget();
  md.list = devices;
  md.enumerateDevices = async () => md.list;
  let tick = null;
  const timeouts = [];
  let nowMs = 0;
  const engine = new EstimAudio({
    AudioContext: FakeContext,
    createAudio,
    mediaDevices: md,
    toUrl: (p) => `file:///${p}`,
    now: () => nowMs,
    setInterval: (f) => { tick = f; return 1; },
    clearInterval: () => { tick = null; },
    setTimeout: (f) => { timeouts.push(f); return timeouts.length; },
    log: { log() {}, warn() {} },
  });
  const events = [];
  engine.onEvent((e) => events.push(e));
  const video = makeVideo();
  engine.setPlayer(asPlayer(video));
  const api = {
    engine, world, md, video, events,
    ctx: () => world.contexts[world.contexts.length - 1],
    audio: () => world.audios[world.audios.length - 1],
    gain: () => api.ctx().gain.gain,
    /** Let promises settle, run one engine tick, settle again. */
    async step(ms = 100) {
      for (let i = 0; i < 5; i++) await Promise.resolve();
      nowMs += ms;
      if (api.ctx()) api.ctx().currentTime += ms / 1000;
      tick?.();
      for (let i = 0; i < 5; i++) await Promise.resolve();
      while (timeouts.length) timeouts.shift()();
    },
    advance(ms) { nowMs += ms; if (api.ctx()) api.ctx().currentTime += ms / 1000; },
    async ready(file = 'C:/v/Clip.mp3') {
      await engine.configure({ deviceId: 'usb1', deviceLabel: 'USB Audio (e-stim)' });
      engine.load(file);
      api.audio().dispatchEvent(new Event('canplay'));
      await api.step();
    },
    play(t = 10) {
      video.currentTime = t;
      video.paused = false;
      video.dispatchEvent(new Event('playing'));
    },
    ramps: () => api.gain().events.filter((e) => e.kind === 'ramp'),
  };
  return api;
}
