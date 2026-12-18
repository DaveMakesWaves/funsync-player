/**
 * @vitest-environment jsdom
 * jsdom on purpose: the REAL ConnectionPanel builds the T-Code axis rows, and
 * i18n.js branches on `typeof window` (notes/CLAUDE.md "Test environments").
 */
// pallokala2 (forum #508): the Devices panel's per-axis Curve and Scale. The
// REAL ConnectionPanel rows with a REAL TCodeSync behind them: what is saved
// (tcode.axes), what the engine is handed, and that a saved value reaches the
// engine at connect without the panel being opened. A vibration channel has
// a Curve but no Scale (an intensity has no middle to scale around).
import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest';
import fs from 'node:fs';
import { _setBundlesForTests } from '../../renderer/js/i18n.js';
import { ConnectionPanel } from '../../renderer/components/connection-panel.js';
import { TCodeSync } from '../../renderer/js/tcode-sync.js';

const EN = JSON.parse(fs.readFileSync('renderer/locales/en.json', 'utf8'));
afterAll(() => _setBundlesForTests('en', EN, EN));
beforeEach(() => { _setBundlesForTests('en', EN, EN); document.body.innerHTML = '<div id="app"></div>'; });

function build(axes = {}) {
  const map = new Map([['tcode.axes', axes]]);
  const settings = {
    get: (k) => map.get(k),
    set: vi.fn((k, v) => map.set(k, structuredClone(v))),
    getPlaylists: () => [], getPlaylist: () => null,
    getCategories: () => [], getCategory: () => null, getVideosByCategory: () => [],
  };
  const tcodeSync = new TCodeSync({
    videoPlayer: { currentTime: 0, paused: true, duration: 60, video: { addEventListener() {}, removeEventListener() {} } },
    funscriptEngine: { isLoaded: false, getActions: () => [] },
    tcodeManager: { connected: false, sendAxes: vi.fn(), stop: vi.fn() },
  });
  const panel = new ConnectionPanel({ handyManager: { on() {}, off() {} }, settings, tcodeSync });
  return { panel, tcodeSync, map };
}
const rowOf = (panel, axis) => panel._panel.querySelector(`.connection-panel__tcode-axis-row[data-axis="${axis}"]`);

describe('Curve and Scale in the Devices panel', () => {
  it('each axis row has a Curve choice, Straight by default; position axes have a Scale at 100%', () => {
    const { panel } = build();
    panel._renderTCodeAxes();
    const l0 = rowOf(panel, 'L0');
    expect(l0.querySelector('.connection-panel__tcode-curve').value).toBe('linear');
    expect([...l0.querySelectorAll('.connection-panel__tcode-curve option')].map((o) => o.textContent))
      .toEqual(['Straight (default)', EN.settingsPanel.playback.smoothPchip, EN.settingsPanel.playback.smoothMakima, EN.settingsPanel.playback.smoothStep]);
    const scale = l0.querySelector('.connection-panel__tcode-scale-row input[type="range"]');
    expect(scale.value).toBe('100');
    expect(scale.title).toBe(EN.connection.tcode.scaleHint);
    // A vibration channel: Curve, no Scale.
    const v0 = rowOf(panel, 'V0');
    expect(v0.querySelector('.connection-panel__tcode-curve')).not.toBeNull();
    expect(v0.querySelector('.connection-panel__tcode-scale-row')).toBeNull();
  });

  it('a Curve picked is saved and handed to the engine; Straight saves nothing', () => {
    const { panel, tcodeSync, map } = build({ R0: { min: 10, max: 90 } });
    panel._renderTCodeAxes();
    const sel = rowOf(panel, 'R0').querySelector('.connection-panel__tcode-curve');
    sel.value = 'pchip';
    sel.dispatchEvent(new Event('change'));
    expect(map.get('tcode.axes').R0).toMatchObject({ min: 10, max: 90, curve: 'pchip' });
    expect(tcodeSync.getAxisCurve('R0')).toBe('pchip');
    sel.value = 'linear';
    sel.dispatchEvent(new Event('change'));
    expect(map.get('tcode.axes').R0.curve).toBeNull();
    expect(tcodeSync.getAxisCurve('R0')).toBe('linear');
  });

  it('Scale moved is saved and handed to the engine; back to 100 saves nothing', () => {
    const { panel, tcodeSync, map } = build();
    panel._renderTCodeAxes();
    const row = rowOf(panel, 'L0');
    const slider = row.querySelector('.connection-panel__tcode-scale-row input[type="range"]');
    slider.value = '150';
    slider.dispatchEvent(new Event('input'));
    expect(map.get('tcode.axes').L0.scale).toBe(150);
    expect(tcodeSync.getAxisScale('L0')).toBe(150);
    expect(row.querySelector('.connection-panel__tcode-scale-row .connection-panel__safety-value').textContent).toBe('150%');
    slider.value = '100';
    slider.dispatchEvent(new Event('input'));
    expect(map.get('tcode.axes').L0.scale).toBeNull();
    expect(tcodeSync.getAxisScale('L0')).toBe(100);
  });

  it('another control in the row keeps them (the row saves only its own fields)', () => {
    const { panel, map } = build({ L0: { curve: 'step', scale: 60 } });
    panel._renderTCodeAxes();
    const row = rowOf(panel, 'L0');
    const invert = row.querySelector('.connection-panel__tcode-axis-invert input');
    invert.checked = true;
    invert.dispatchEvent(new Event('change'));
    expect(map.get('tcode.axes').L0).toMatchObject({ curve: 'step', scale: 60, inverted: true });
  });

  it('saved values reach the engine at connect, panel unopened', () => {
    const { panel, tcodeSync } = build({ L0: { scale: 40 }, R1: { curve: 'makima' } });
    panel._applyTCodeAxisSettings();
    expect(tcodeSync.getAxisScale('L0')).toBe(40);
    expect(tcodeSync.getAxisCurve('R1')).toBe('makima');
    expect(tcodeSync.getAxisCurve('L0')).toBe('linear');
  });

  it('a switched-off axis has them disabled too', () => {
    const { panel } = build({ R2: { enabled: false } });
    panel._renderTCodeAxes();
    const row = rowOf(panel, 'R2');
    expect(row.querySelector('.connection-panel__tcode-curve').disabled).toBe(true);
    expect(row.querySelector('.connection-panel__tcode-scale-row input').disabled).toBe(true);
  });
});
