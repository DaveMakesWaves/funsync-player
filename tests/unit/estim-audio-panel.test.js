/**
 * @vitest-environment jsdom
 * jsdom on purpose: the REAL Devices panel E-stim tab builds its controls in the DOM.
 */
// The Devices panel's E-stim tab (lr_x3, 2026-12-11). What the user can pick and what is saved:
// only named outputs (never Windows' Default), the level raised above 90 % only after a yes (Cancel keeps the
// level it had, lowering never asks), the delay in 25 ms steps within ±2.5 s, and the status line / LED.
import { describe, it, expect, beforeEach } from 'vitest';
import { EstimAudioPanel, estimLedState, estimStatusText } from '../../renderer/components/estim-audio-panel.js';
import { ConnectionPanel } from '../../renderer/components/connection-panel.js';
import EN from '../../renderer/locales/en.json';

function fakeEngine(outputs = [{ id: 'spk', label: 'Speakers' }, { id: 'usb1', label: 'USB Audio' }]) {
  const listeners = new Set();
  return {
    status: 'off', device: null, settings: {}, configured: [], outputs,
    onEvent(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    emit(type) { for (const fn of listeners) fn({ type }); },
    async listOutputs() { return this.outputs; },
    async refresh() {},
    async configure(s) {
      this.configured.push(s);
      this.settings = s;
      const d = this.outputs.find((o) => o.id === s.deviceId);
      this.status = !s.deviceId ? 'off' : d ? 'ready' : 'missing';
      this.device = d || null;
    },
  };
}

function fakeSettings(initial = {}) {
  const store = { estim: initial };
  return { get: (k) => store[k], set: (k, v) => { store[k] = v; }, store };
}

const settle = () => new Promise((r) => setTimeout(r, 0));

async function mount({ engine = fakeEngine(), settings = fakeSettings(), answer = true, now } = {}) {
  const el = document.createElement('div');
  document.body.appendChild(el);
  const asked = [];
  const panel = new EstimAudioPanel({
    element: el, engine, settings,
    getNow: now || (() => ({ hasVideo: true, file: 'C:/v/Scene.mp3' })),
    confirm: async (title, body) => { asked.push({ title, body }); return answer; },
  });
  await settle();
  return { panel, el, engine, settings, asked };
}

describe('E-stim tab: choosing the output', () => {
  beforeEach(() => { document.body.innerHTML = ''; });

  it('offers None and the named outputs only', async () => {
    const { el } = await mount();
    const opts = [...el.querySelectorAll('#estim-output-select option')].map((o) => [o.value, o.textContent]);
    expect(opts).toEqual([['', EN.connection.estim.outputNone], ['spk', 'Speakers'], ['usb1', 'USB Audio']]);
  });

  it('picking an output saves its id and name and hands them to the engine', async () => {
    const { el, engine, settings } = await mount();
    const sel = el.querySelector('#estim-output-select');
    sel.value = 'usb1';
    sel.dispatchEvent(new Event('change'));
    await settle();
    expect(settings.store.estim).toMatchObject({ deviceId: 'usb1', deviceLabel: 'USB Audio', level: 70 });
    expect(engine.configured.at(-1)).toMatchObject({ deviceId: 'usb1' });
    expect(el.querySelector('.connection-panel__status-text').textContent).toBe('Ready: USB Audio');
  });

  it('a saved output that is not connected stays shown as not connected, and nothing else is chosen', async () => {
    const engine = fakeEngine();
    engine.status = 'missing';
    const { el } = await mount({ engine, settings: fakeSettings({ deviceId: 'gone', deviceLabel: 'Old USB' }) });
    const sel = el.querySelector('#estim-output-select');
    expect(sel.value).toBe('gone');
    expect(sel.selectedOptions[0].textContent).toBe('Old USB (not connected)');
    expect(el.querySelector('.connection-panel__status-text').textContent).toBe('Old USB is not connected');
    expect(el.querySelector('.connection-panel__led').classList.contains('connection-panel__led--error')).toBe(true);
  });
});

describe('E-stim tab: the level is a safety cap', () => {
  beforeEach(() => { document.body.innerHTML = ''; });

  const setLevel = async (el, v) => {
    const s = el.querySelector('.connection-panel__safety-slider');
    s.value = String(v);
    s.dispatchEvent(new Event('input'));
    s.dispatchEvent(new Event('change'));
    await settle();
    return s;
  };

  it('raising above 90 asks; Cancel keeps the level it had', async () => {
    const { el, settings, asked } = await mount({ answer: false, settings: fakeSettings({ level: 60 }) });
    const s = await setLevel(el, 95);
    expect(asked).toHaveLength(1);
    expect(asked[0].body).toContain('95%');
    expect(settings.store.estim.level).toBe(60);
    expect(s.value).toBe('60');
  });

  it('raising above 90 with a yes saves it; lowering never asks', async () => {
    const { el, settings, asked } = await mount({ answer: true, settings: fakeSettings({ level: 60 }) });
    await setLevel(el, 95);
    expect(settings.store.estim.level).toBe(95);
    await setLevel(el, 92);
    expect(asked).toHaveLength(1);
    expect(settings.store.estim.level).toBe(92);
  });

  it('from 70 the value shows the warning colour', async () => {
    const { el } = await mount();
    const val = el.querySelector('.connection-panel__safety-value');
    expect(val.textContent).toBe('70%');
    expect(val.classList.contains('connection-panel__safety-value--warn')).toBe(true);
    await setLevel(el, 40);
    expect(val.classList.contains('connection-panel__safety-value--warn')).toBe(false);
  });
});

describe('E-stim tab: delay and the loaded video', () => {
  beforeEach(() => { document.body.innerHTML = ''; });

  it('the delay moves in 25 ms steps and stops at ±2500 ms', async () => {
    const { el, settings } = await mount({ settings: fakeSettings({ delayMs: 2475 }) });
    const [minus, plus] = [...el.querySelectorAll('.connection-panel__setting-row button')];
    plus.click(); await settle();
    expect(settings.store.estim.delayMs).toBe(2500);
    plus.click(); await settle();
    expect(settings.store.estim.delayMs).toBe(2500);
    minus.click(); await settle();
    expect(settings.store.estim.delayMs).toBe(2475);
    expect(el.textContent).toContain('+2475 ms');
  });

  it('says which file this video uses, or that it has none', async () => {
    let now = { hasVideo: true, file: 'C:\\v\\Scene 1.mp4.mp3' };
    const { el, panel, settings } = await mount({ now: () => now, settings: fakeSettings({ deviceId: 'usb1', deviceLabel: 'USB Audio' }) });
    expect(el.querySelector('.estim-panel__now').textContent).toBe('This video: Scene 1.mp4.mp3');
    now = { hasVideo: true, file: null };
    panel.update();
    expect(el.querySelector('.estim-panel__now').textContent).toBe(EN.connection.estim.nowNone);
    now = { hasVideo: false, file: null };
    panel.update();
    expect(el.querySelector('.estim-panel__now').textContent).toBe(EN.connection.estim.nowNoVideo);
    settings.store.estim = {};                         // no output chosen: nothing was looked for
    panel.update();
    expect(el.querySelector('.estim-panel__now').textContent).toBe(EN.connection.estim.nowOff);
  });

  it('status words and LED states for every engine status', () => {
    expect(estimLedState('ready')).toBe('connected');
    expect(estimLedState('checking')).toBe('connecting');
    expect(estimLedState('missing')).toBe('error');
    expect(estimLedState('error')).toBe('error');
    expect(estimLedState('off')).toBe('disconnected');
    expect(estimStatusText('off')).toBe(EN.connection.estim.statusOff);
    expect(estimStatusText('error', 'X')).toBe('X could not be used');
  });
});

describe('Devices panel: the E-stim tab', () => {
  beforeEach(() => { document.body.innerHTML = '<div id="app"></div>'; });

  it('has its tab, its LED follows the engine, and the tab mounts the controls', async () => {
    const engine = fakeEngine();
    const settings = fakeSettings({});
    const panel = new ConnectionPanel({ handyManager: { on() {}, off() {} }, settings: { get: settings.get, set: settings.set, getPlaylists: () => [], getCategories: () => [] }, estimAudio: engine, getEstimNow: () => ({ hasVideo: false, file: null }) });
    const tab = panel._panel.querySelector('#connection-panel__tab-btn-estim');
    expect(tab.querySelector('.connection-panel__tab-label').textContent.trim()).toBe(EN.connection.estim.tab);
    const led = panel._panel.querySelector('[data-tab-led="estim"]');
    await engine.configure({ deviceId: 'usb1', deviceLabel: 'USB Audio' });
    engine.emit('change');
    expect(led.classList.contains('connection-panel__tab-led--connected')).toBe(true);
    panel._switchTab('estim');
    expect(panel._panel.querySelector('#tab-estim').hidden).toBe(false);
    expect(panel._panel.querySelector('#tab-handy').hidden).toBe(true);
    await new Promise((r) => setTimeout(r, 50));
    expect(panel._panel.querySelector('#estim-output-select')).not.toBeNull();
  });
});
