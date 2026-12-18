/**
 * @vitest-environment node
 * No DOM required — skips jsdom construction. See notes/CLAUDE.md
 * "Test environments" before changing this or adding DOM here.
 */
// A phone's or headset's video plays every axis (Xai, Discord, 2026-12-05: a
// FUNSR Pro on serial, HereSphere browsing the FunSync library: "linear
// motion works, multi-axis does not"). The REAL app.js `_loadRemoteAxes`,
// lifted with its real imports: the main script's embedded axes and the
// video's multi-axis files go on both device engines, the file winning a
// channel both have; custom routing is not its business; a newer video stops
// it. The two remote paths call it before their engines start.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { liftAppClass, APP_SRC } from './helpers/app-methods.js';
import { getAxisBySuffix } from '../../renderer/js/multi-axis.js';
import { stripBOM } from '../../renderer/js/funscript-engine.js';
import { extractEmbeddedAxes } from '../../renderer/js/embedded-multi-axis.js';
import { normalizeAssociation, resolveActiveConfig, buildAssociationEntry } from '../../renderer/js/association-shape.js';

const App = liftAppClass(['_loadRemoteAxes'], { getAxisBySuffix, stripBOM, extractEmbeddedAxes, normalizeAssociation, resolveActiveConfig });

const VIDEO = 'E:\\Lib\\Scene.mp4';
const acts = (n) => Array.from({ length: n }, (_, i) => ({ at: i * 100, pos: i % 2 ? 90 : 10 }));
const MAIN = JSON.stringify({ actions: acts(4) });
// Format E: the axes inside the main script (embedded-multi-axis.js reads `axes: [{id, actions}]`).
const EMBEDDED = JSON.stringify({ actions: acts(4), axes: [{ id: 'R0', actions: acts(5) }, { id: 'R1', actions: acts(6) }] });

let files;
function makeApp(associations = {}) {
  const app = new App();
  app.settings = { get: (k) => (k === 'library.associations' ? associations : undefined) };
  app.buttplugSync = { setAxisActions: vi.fn() };
  app.tcodeSync = { setAxisActions: vi.fn() };
  return app;
}
const multi = (axes) => ({ [VIDEO]: buildAssociationEntry('multi', null, { main: 'E:\\Lib\\Scene.funscript', axes }) });

beforeEach(() => {
  files = {
    'E:\\Lib\\Scene.twist.funscript': JSON.stringify({ actions: acts(7) }),
    'E:\\Lib\\Scene.roll.funscript': JSON.stringify({ actions: acts(8) }),
  };
  globalThis.window = { funsync: { readFunscript: vi.fn(async (p) => files[p] ?? null) } };
});

const sent = (engine) => Object.fromEntries(engine.setAxisActions.mock.calls.map(([tcode, a]) => [tcode, a.length]));

describe('_loadRemoteAxes', () => {
  it('the video\u2019s multi-axis files go on both engines', async () => {
    const app = makeApp(multi({ twist: 'E:\\Lib\\Scene.twist.funscript', roll: 'E:\\Lib\\Scene.roll.funscript' }));
    const loaded = await app._loadRemoteAxes(VIDEO, MAIN);
    expect(loaded.sort()).toEqual(['roll', 'twist']);
    expect(sent(app.tcodeSync)).toEqual({ R0: 7, R1: 8 });
    expect(sent(app.buttplugSync)).toEqual({ R0: 7, R1: 8 });
  });

  it('the main script\u2019s embedded axes load too; a file wins a channel both have', async () => {
    const app = makeApp(multi({ twist: 'E:\\Lib\\Scene.twist.funscript' }));
    await app._loadRemoteAxes(VIDEO, EMBEDDED);
    expect(sent(app.tcodeSync)).toEqual({ R1: 6, R0: 7 });   // R1 embedded; R0 from the file, not the embedded 5
  });

  it('no pairing, no embedded axes: nothing is sent', async () => {
    const app = makeApp({});
    expect(await app._loadRemoteAxes(VIDEO, MAIN)).toEqual([]);
    expect(app.tcodeSync.setAxisActions).not.toHaveBeenCalled();
  });

  it('a custom routing pairing is left to its own loader', async () => {
    const app = makeApp({ [VIDEO]: buildAssociationEntry('custom', null, null, { routes: [] }) });
    await app._loadRemoteAxes(VIDEO, MAIN);
    expect(app.tcodeSync.setAxisActions).not.toHaveBeenCalled();
  });

  it('a file that cannot be read is skipped; the rest still load', async () => {
    delete files['E:\\Lib\\Scene.twist.funscript'];
    const app = makeApp(multi({ twist: 'E:\\Lib\\Scene.twist.funscript', roll: 'E:\\Lib\\Scene.roll.funscript' }));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await app._loadRemoteAxes(VIDEO, MAIN)).toEqual(['roll']);
    warn.mockRestore();
  });

  it('a newer video arriving during a read stops it', async () => {
    let current = true;
    window.funsync.readFunscript = vi.fn(async (p) => { current = false; return files[p]; });
    const app = makeApp(multi({ twist: 'E:\\Lib\\Scene.twist.funscript', roll: 'E:\\Lib\\Scene.roll.funscript' }));
    expect(await app._loadRemoteAxes(VIDEO, MAIN, () => current)).toEqual([]);
    expect(app.tcodeSync.setAxisActions).not.toHaveBeenCalled();
  });
});

describe('both remote paths load the axes before their engines start', () => {
  const body = (name) => {
    const at = APP_SRC.indexOf(`  async ${name}(`);
    return APP_SRC.slice(at, APP_SRC.indexOf('\n  }\n', at));
  };
  it('the headset (VR) path', () => {
    const src = body('_onVRVideoChanged');
    const load = src.indexOf('this._loadRemoteAxes?.(matched.path, content');
    expect(load).toBeGreaterThan(src.indexOf('this._clearLocalAxesForRemote?.()'));
    expect(load).toBeLessThan(src.indexOf('this.tcodeSync.start()'));
  });
});
