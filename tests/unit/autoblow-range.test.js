/**
 * @vitest-environment jsdom
 * jsdom on purpose: the REAL ConnectionPanel builds its DOM; i18n.js
 * branches on `typeof window` (notes/CLAUDE.md "Test environments").
 */
// The Autoblow's Stroke Range (es.bucktooth035, EroScripts #514 / #516,
// 2026-12-10): "compress the range to treat {floor} as 0 and {ceiling} as
// 100", on an Autoblow. Floor / Ceiling (Output Limits) is a clamp: a script
// that goes 0-100 under a 30-70 limit spends its strokes pinned at 30 and 70.
// The other devices have a rescale beside the clamp (Handy Stroke Range,
// Buttplug Min / Max, T-Code axis ranges); the Autoblow had none. It plays
// an uploaded script on its own clock, so the rescale is baked into every
// upload (`_autoblowUploadContent`), before the output limits, as the
// per-tick stack orders them (applyRange, then applyCutoff).
//
// Asserted: what the Autoblow is sent (positions and timings), the setting
// the panel stores, and that nothing changes without a range.
import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import {
  rescaleRawScriptContent, limitRawScriptContent, clampRawScriptContent, extendRawScriptContent,
} from '../../renderer/js/device-transform-stack.js';
import { fillRawScriptContent } from '../../renderer/js/filler-engine.js';
import { autoblowPatternContent } from '../../renderer/js/autoblow-pattern.js';
import { parkedKey, parkablePattern, composeParkedScript } from '../../renderer/js/autoblow-park.js';
import { tileFinisherContent } from '../../renderer/js/orgasm-handy-engage.js';
import { liftAppClass } from './helpers/app-methods.js';
import { _setBundlesForTests } from '../../renderer/js/i18n.js';
import { eventBus } from '../../renderer/js/event-bus.js';
import { ConnectionPanel } from '../../renderer/components/connection-panel.js';

const EN = JSON.parse(fs.readFileSync('renderer/locales/en.json', 'utf8'));
afterAll(() => _setBundlesForTests('en', EN, EN));

// A full-stroke script with a few in-between positions.
const SCRIPT = JSON.stringify({
  version: '1.0',
  inverted: false,
  range: 100,
  actions: [
    { at: 0, pos: 0 }, { at: 400, pos: 100 }, { at: 800, pos: 50 }, { at: 1200, pos: 25 }, { at: 1600, pos: 100 }, { at: 2000, pos: 0 },
  ],
});
const posOf = (content) => JSON.parse(content).actions.map((a) => a.pos);
const atOf = (content) => JSON.parse(content).actions.map((a) => a.at);

// ---------------------------------------------------------------------------
describe('rescaleRawScriptContent: the whole stroke squashed into the window', () => {
  it('0 lands on min, 100 on max, the rest in proportion; every timing kept', () => {
    const out = rescaleRawScriptContent(SCRIPT, { min: 20, max: 80 });
    expect(posOf(out)).toEqual([20, 80, 50, 35, 80, 20]);
    expect(atOf(out)).toEqual(atOf(SCRIPT));
  });

  it('the clamp does not: under the same window the strokes are pinned, not squashed', () => {
    // #514's complaint, as numbers: 25 becomes 30 (pinned), where the range gives 35.
    expect(posOf(clampRawScriptContent(SCRIPT, { min: 30, max: 70 }))).toEqual([30, 70, 50, 30, 70, 30]);
    expect(posOf(rescaleRawScriptContent(SCRIPT, { min: 30, max: 70 }))).toEqual([30, 70, 50, 40, 70, 30]);
  });

  it('positions stay whole numbers', () => {
    const out = rescaleRawScriptContent(JSON.stringify({ actions: [{ at: 0, pos: 33 }, { at: 100, pos: 67 }] }), { min: 10, max: 23 });
    for (const p of posOf(out)) expect(Number.isInteger(p)).toBe(true);
    expect(posOf(out)).toEqual([14, 19]);
  });

  it('the script\'s other fields are kept', () => {
    const out = JSON.parse(rescaleRawScriptContent(SCRIPT, { min: 20, max: 80 }));
    expect(out.version).toBe('1.0');
    expect(out.range).toBe(100);
    expect(out.inverted).toBe(false);
  });

  it('no range, 0-100, a collapsed or reversed window, or unreadable content: the SAME string back', () => {
    for (const r of [null, undefined, { min: 0, max: 100 }, { min: 50, max: 50 }, { min: 80, max: 20 }, { min: NaN, max: 80 }, {}]) {
      expect(rescaleRawScriptContent(SCRIPT, r)).toBe(SCRIPT);
    }
    expect(rescaleRawScriptContent('not json', { min: 20, max: 80 })).toBe('not json');
    const empty = JSON.stringify({ actions: [] });
    expect(rescaleRawScriptContent(empty, { min: 20, max: 80 })).toBe(empty);
    expect(rescaleRawScriptContent('', { min: 20, max: 80 })).toBe('');
  });

  it('a stored window outside 0-100 is held inside it', () => {
    expect(posOf(rescaleRawScriptContent(SCRIPT, { min: -50, max: 150 }))).toEqual(posOf(SCRIPT));
    expect(posOf(rescaleRawScriptContent(SCRIPT, { min: -50, max: 50 }))).toEqual([0, 50, 25, 13, 50, 0]);
  });
});

describe('limitRawScriptContent: the range, then the output limits', () => {
  it('a floor still holds on the squashed script (range 20-80, floor 30)', () => {
    const out = limitRawScriptContent(SCRIPT, { range: { min: 20, max: 80 }, cutoff: { min: 30, max: 100 } });
    expect(posOf(out)).toEqual([30, 80, 50, 35, 80, 30]);
  });

  it('only output limits: exactly the clamp it was before the range existed', () => {
    expect(limitRawScriptContent(SCRIPT, { cutoff: { min: 30, max: 70 } })).toBe(clampRawScriptContent(SCRIPT, { min: 30, max: 70 }));
  });

  it('neither: the same string', () => {
    expect(limitRawScriptContent(SCRIPT)).toBe(SCRIPT);
    expect(limitRawScriptContent(SCRIPT, { range: null, cutoff: null })).toBe(SCRIPT);
  });
});

// ---------------------------------------------------------------------------
describe('X / Z patterns on the Autoblow get the same range', () => {
  const FIN = JSON.stringify({ version: '1.0', actions: [{ at: 0, pos: 0 }, { at: 300, pos: 100 }, { at: 600, pos: 0 }] });

  it('a pattern goes up tiled, squashed into the range', () => {
    const up = autoblowPatternContent(FIN, { range: { min: 20, max: 80 } });
    expect(new Set(posOf(up))).toEqual(new Set([20, 80]));
    expect(atOf(up)).toEqual(atOf(tileFinisherContent(FIN)));
  });

  it('no range: exactly what went up before', () => {
    expect(autoblowPatternContent(FIN, { cutoff: { min: 10, max: 90 } }))
      .toBe(clampRawScriptContent(tileFinisherContent(FIN), { min: 10, max: 90 }));
  });

  it('a parked pattern is squashed too, and its key tells a range change apart', () => {
    const parked = parkablePattern(FIN, { range: { min: 20, max: 80 } });
    expect(new Set(parked.actions.map((a) => a.pos))).toEqual(new Set([20, 80]));
    const plain = parkedKey(FIN, { cutoff: null });
    // No range: the key it had before the range existed (parked uploads still match).
    expect(parkedKey(FIN, { cutoff: null, range: null })).toBe(plain);
    expect(plain).toBe(`loop|null|${FIN}`);
    expect(parkedKey(FIN, { range: { min: 20, max: 80 } })).not.toBe(plain);
    expect(parkedKey(FIN, { range: { min: 20, max: 80 } })).not.toBe(parkedKey(FIN, { range: { min: 20, max: 70 } }));
  });

  it('composeParkedScript parks the squashed pattern after the video, keyed with its range', () => {
    const video = JSON.stringify({ actions: [{ at: 0, pos: 10 }, { at: 1000, pos: 90 }] });
    const range = { min: 20, max: 80 };
    const r = composeParkedScript(video, [{ feature: 'orgasm', content: FIN, once: false, cutoff: null, range }], { videoEndMs: 5000 });
    const slot = r.slots.orgasm;
    expect(slot.key).toBe(parkedKey(FIN, { once: false, cutoff: null, range }));
    const after = JSON.parse(r.content).actions.filter((a) => a.at >= slot.startMs);
    expect(Math.min(...after.map((a) => a.pos))).toBe(20);
    expect(Math.max(...after.map((a) => a.pos))).toBe(80);
    // The video's own points are not the pattern's business.
    expect(JSON.parse(r.content).actions.slice(0, 2)).toEqual(JSON.parse(video).actions);
  });
});

// ---------------------------------------------------------------------------
describe('_autoblowUploadContent (every Autoblow upload: this window, VR, phone, routes, the script player)', () => {
  const Lifted = liftAppClass(
    ['_autoblowUploadContent', '_autoblowRangeFromSettings', '_cutoffFromSettings'],
    { extendRawScriptContent, fillRawScriptContent },
  );
  function app(values) {
    const a = new Lifted();
    const map = new Map(Object.entries(values));
    a.settings = { get: (k) => map.get(k) };
    a._fillerOptionsForUpload = () => null;
    return a;
  }

  it('autoblow.range 20-80: the upload is squashed into it', () => {
    expect(posOf(app({ 'autoblow.range': { min: 20, max: 80 } })._autoblowUploadContent(SCRIPT))).toEqual([20, 80, 50, 35, 80, 20]);
  });

  it('range and output limits: squashed, then the floor and ceiling hold', () => {
    const out = app({ 'autoblow.range': { min: 20, max: 80 }, 'autoblow.cutoff': { min: 30, max: 70 } })._autoblowUploadContent(SCRIPT);
    expect(posOf(out)).toEqual([30, 70, 50, 35, 70, 30]);
  });

  it('no range set (every install today): byte for byte what went up before', () => {
    const cutoff = { min: 30, max: 70 };
    expect(app({ 'autoblow.cutoff': cutoff })._autoblowUploadContent(SCRIPT)).toBe(clampRawScriptContent(SCRIPT, cutoff));
    expect(app({})._autoblowUploadContent(SCRIPT)).toBe(SCRIPT);
  });

  it('a stored range that is 0-100, collapsed or damaged changes nothing', () => {
    for (const r of [null, { min: 0, max: 100 }, { min: 60, max: 40 }, { min: 50, max: 50 }, { min: '20', max: 80 }, 'x']) {
      expect(app({ 'autoblow.range': r })._autoblowUploadContent(SCRIPT)).toBe(SCRIPT);
    }
  });

  it('the Handy\'s range is not the Autoblow\'s: handy.range / handy.slideMin never reach it', () => {
    const a = app({ 'handy.slideMin': 20, 'handy.slideMax': 80, 'handy.cutoff': { min: 30, max: 70 } });
    expect(a._autoblowUploadContent(SCRIPT)).toBe(SCRIPT);
  });
});

// ---------------------------------------------------------------------------
describe('Devices > Autoblow > Stroke Range', () => {
  let values;
  function build(saved = {}) {
    values = new Map(Object.entries(saved));
    const settings = {
      get: (k) => values.get(k),
      set: (k, v) => { values.set(k, v); eventBus.emit('settings:changed', { path: k, value: v }); },
      getAll: () => ({}),
    };
    return new ConnectionPanel({
      handyManager: { on() {}, off() {} },
      buttplugManager: { connected: false, devices: [] },
      tcodeManager: { connected: false, setPrecision() {}, listPorts: async () => [] },
      autoblowManager: { connected: false, deviceType: null, syncOffset: vi.fn(async () => true) },
      settings,
    });
  }
  const minS = () => document.querySelector('#ab-range-min-slider');
  const maxS = () => document.querySelector('#ab-range-max-slider');
  const readout = () => document.querySelector('#ab-range-val').textContent;
  function drag(el, v) {
    el.focus();
    el.value = String(v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }

  beforeEach(() => {
    _setBundlesForTests('en', EN, EN);
    eventBus.removeAll('settings:changed');
    document.body.innerHTML = '<div id="app"></div>';
    window.funsync = { setSetting: () => {}, onGlobalShortcut: () => {}, setGlobalShortcuts: async () => [] };
  });

  it('sits above Output Limits, labelled, with a hint that says it squashes rather than cuts', () => {
    build();
    const tab = document.querySelector('#tab-autoblow');
    const labels = [...tab.querySelectorAll('.connection-panel__section-label')].map((l) => l.textContent);
    expect(labels.indexOf('Stroke Range')).toBeGreaterThan(-1);
    expect(labels.indexOf('Stroke Range')).toBeLessThan(labels.indexOf('Output Limits'));
    expect(minS().getAttribute('aria-label')).toBe('Bottom of the stroke range');
    expect(maxS().getAttribute('aria-label')).toBe('Top of the stroke range');
    const hint = [...tab.querySelectorAll('.connection-panel__setting-hint')].map((h) => h.textContent).join(' ');
    expect(hint).toMatch(/Squashes the whole script/);
  });

  it('a fresh install reads 0-100% and stores nothing', () => {
    build();
    expect(minS().value).toBe('0');
    expect(maxS().value).toBe('100');
    expect(readout()).toBe('0-100%');
    expect(values.has('autoblow.range')).toBe(false);
  });

  it('dragging stores {min, max} and the readout follows; back to 0-100 stores null (no rescale)', () => {
    build();
    drag(minS(), 20);
    expect(values.get('autoblow.range')).toEqual({ min: 20, max: 100 });
    drag(maxS(), 80);
    expect(values.get('autoblow.range')).toEqual({ min: 20, max: 80 });
    expect(readout()).toBe('20-80%');
    drag(minS(), 0);
    drag(maxS(), 100);
    expect(values.get('autoblow.range')).toBe(null);
    expect(readout()).toBe('0-100%');
  });

  it('the window never collapses: min dragged past max stops one below it', () => {
    build({ 'autoblow.range': { min: 20, max: 60 } });
    drag(minS(), 75);
    expect(minS().value).toBe('59');
    expect(values.get('autoblow.range')).toEqual({ min: 59, max: 60 });
    drag(maxS(), 10);
    expect(maxS().value).toBe('60');
    expect(values.get('autoblow.range')).toEqual({ min: 59, max: 60 });
  });

  it('a saved range is shown when the panel opens; a damaged one shows 0-100', () => {
    build({ 'autoblow.range': { min: 25, max: 75 } });
    expect(minS().value).toBe('25');
    expect(maxS().value).toBe('75');
    expect(readout()).toBe('25-75%');
    document.body.innerHTML = '<div id="app"></div>';
    build({ 'autoblow.range': { min: 75, max: 25 } });
    expect(readout()).toBe('0-100%');
  });

  it('the Output Limits sliders are untouched by it (two settings, two keys)', () => {
    build({ 'autoblow.cutoff': { min: 10, max: 90 } });
    drag(minS(), 30);
    expect(values.get('autoblow.cutoff')).toEqual({ min: 10, max: 90 });
    expect(document.querySelector('#ab-cutoff-val').textContent).toBe('10-90%');
  });
});
