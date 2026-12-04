/**
 * @vitest-environment node
 * No DOM required — skips jsdom construction. See notes/CLAUDE.md
 * "Test environments" before changing this or adding DOM here.
 */
// Patterns on the Autoblow (xander4367, EroScripts #466, 2026-11-30): with an
// Autoblow Ultra connected, X did nothing, the Settings Test said "Connect a
// device first" and a Z pattern only stopped it. The Autoblow plays one
// uploaded script on its own clock, so a pattern is uploaded (tiled, or an
// ending's end held, the Autoblow's limit baked in) and started; the release
// stops it and puts the video's script back (autoblow-pattern.js).
//
// What runs is REAL: app.js's X, Z and Test methods and its load path
// (helpers/handy-load-app.js), the REAL OrgasmSwitch with app.js's own
// options (lifted), the REAL AutoblowSync, the REAL engage / release
// sequences and the REAL FillerTestPlayer (its clock driven by the test).
// The Autoblow's manager is a recorder with the real AutoblowManager's
// method names (checked against the prototype). The Handy is the REAL
// HandyManager on the fake SDK, or not connected. No network; fake key.
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { createFakeHandySdk, attachFakeCloud } from './helpers/fake-handy-sdk.js';

const h = vi.hoisted(() => ({ sdk: null, uploads: [] }));
vi.mock('../../node_modules/@ohdoki/handy-sdk/dist/handy.esm.js', () => ({
  init: () => h.sdk,
  getEstimatedServerTime: () => 0,
  uploadDataToServer: async (content) => {
    await new Promise((r) => setTimeout(r, 0));
    h.uploads.push(content);
    return `https://scripts.local/upload${h.uploads.length}.csv`;
  },
}));
vi.mock('../../renderer/js/i18n.js', () => ({ t: (k) => k }));

import { HandyManager } from '../../renderer/js/handy-manager.js';
import { SyncEngine } from '../../renderer/js/sync-engine.js';
import { OrgasmSwitch } from '../../renderer/js/orgasm-switch.js';
import { FillerTestPlayer } from '../../renderer/js/filler-test-player.js';
import { AutoblowSync } from '../../renderer/js/autoblow-sync.js';
import { AutoblowManager } from '../../renderer/js/autoblow-manager.js';
import { engageHandyFinisher, releaseHandyFinisher, tileFinisherContent, holdFinisherEnd, HOLD_END_MS } from '../../renderer/js/orgasm-handy-engage.js';
import { engageAutoblowPattern, releaseAutoblowPattern, autoblowPatternContent } from '../../renderer/js/autoblow-pattern.js';
import {
  EDGE_PATTERN_DEFAULTS, edgeHoldAction, normalizePatternSource, patternSourceKey, buildPatternSourceContent, isOneShotPattern,
} from '../../renderer/js/pattern-source.js';
import { makeLoadAppClass, buildLoadApp, fileItem } from './helpers/handy-load-app.js';
import { liftCtorOptions } from './helpers/app-methods.js';
import { patternChoicePlayer, orgasmChoiceInUse, readPatternChoice, choiceSource, scriptRangeAround } from '../../renderer/js/pattern-choice.js';
import { teardownPlayback, isVideoInPip } from '../../renderer/js/pip-guard.js';
import { shouldEnterMiniplayer } from '../../renderer/js/miniplayer.js';

const SCRIPT_A = JSON.stringify({ actions: [{ at: 0, pos: 10 }, { at: 600, pos: 90 }, { at: 1200, pos: 10 }] });
const SCRIPT_B = JSON.stringify({ actions: [{ at: 0, pos: 90 }, { at: 400, pos: 10 }] });
const FINISHER = JSON.stringify({ version: '1.0', actions: [{ at: 0, pos: 0 }, { at: 300, pos: 100 }, { at: 600, pos: 0 }] });
const FIN_KEY = 'C:\\Finishers\\fin.funscript';
const EDGE = { ...EDGE_PATTERN_DEFAULTS, id: 'slow-tip-strokes' };
const A = 'C:\\Lib\\Alpha.mp4';
/** A Gap Filler-shaped sample: its first point after the join (300 ms), 8 s long. */
const SAMPLE = [];
for (let at = 300; at <= 8000; at += 400) SAMPLE.push({ at, pos: SAMPLE.length % 2 ? 30 : 70 });

const NAMES = new Map([
  [SCRIPT_A, 'A'],
  [SCRIPT_B, 'B'],
  [autoblowPatternContent(FINISHER), 'FIN'],
  [autoblowPatternContent(buildPatternSourceContent(EDGE)), 'EDGE'],
]);
const nameOf = (c) => NAMES.get(c) || 'other';

const settle = async (n = 24) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };

const METHODS = [
  '_onEdgeHold', '_edgePatternStart', '_edgePatternStop', '_dropEdgePattern', '_makeEdgeLoop',
  '_resumeHandyAfterEdge', '_restoreHandyAfterOrgasm', '_stopAllDevicesIdle',
  '_onOrgasmHold', '_finishOrgasm', '_maybeToastOrgasmDemotion', '_onGlobalShortcut',
  '_uploadAndStartSync', '_tryStartAutoblowSync',
  '_ownVideoPaused', '_noteAutoblowForEdge', '_rearmAutoblowAfterEdge',
  '_onLeaveView', '_teardownPlayback', '_isOurVideoInPip', '_shouldEnterMiniplayer',
  '_patternScriptRange', '_orgasmFollowScriptNow', '_orgasmLibrarySettings', '_orgasmLibrarySource',
  '_startFillerTest', '_handyTestBusy', '_startHandyTest', '_endHandyTest', '_restoreHandyAfterTest',
  '_pushRemoteOrgasmState', '_orgasmHolds',
  // the Autoblow's pattern path (xander4367 #466)
  '_autoblowPatternQueue', '_engageAutoblowPattern', '_engageAutoblowForOrgasm', '_engageAutoblowForEdge',
  '_releaseAutoblowPattern',
];

let Lifted;
let app;
let video;
let handy;
let engine;
let script;
let clock;
let ab;       // the REAL AutoblowSync
let abm;      // the recording Autoblow manager
let sent;     // what reached the Autoblow, in order

/** A recorder with the real AutoblowManager's method names; each call is one round trip. */
function recordingAutoblow() {
  const m = {
    connected: true,
    failUpload: false,
    uploaded: [],
    uploadScript: vi.fn(async (content) => {
      await new Promise((r) => setTimeout(r, 0));
      if (m.failUpload) { sent.push('upload-failed'); return false; }
      m.uploaded.push(content);
      sent.push(`upload:${nameOf(content)}`);
      return true;
    }),
    syncStart: vi.fn(async (ms) => { sent.push(`start@${Math.round(ms)}`); }),
    syncStop: vi.fn(async () => { sent.push('stop'); }),
  };
  return m;
}

beforeAll(() => {
  Lifted = makeLoadAppClass({
    extra: METHODS,
    deps: {
      edgeHoldAction, normalizePatternSource, patternSourceKey, buildPatternSourceContent,
      EDGE_PATTERN_DEFAULTS, isOneShotPattern,
      patternChoicePlayer, orgasmChoiceInUse, readPatternChoice, scriptRangeAround, choiceSource,
      OrgasmSwitch, engageHandyFinisher, releaseHandyFinisher, FillerTestPlayer,
      engageAutoblowPattern, releaseAutoblowPattern,
      teardownPlayback, isVideoInPip, shouldEnterMiniplayer,
      exitFullscreenForNav: () => {},
    },
  });
});

/** The app with an Autoblow, and the Handy connected or not. */
async function build({ withHandy = false } = {}) {
  h.sdk = createFakeHandySdk();
  h.uploads = [];
  handy = attachFakeCloud(new HandyManager(), h.sdk);
  await handy.init();
  if (withHandy) {
    expect(await handy.connect('TESTKEY01')).toBe(true);
    handy._stopHealthCheck();
    handy._hsspSpacingMs = 0;
    handy._setScriptSpacingMs = 0;
  }
  ({ app, video } = buildLoadApp(Lifted, {
    handyManager: handy,
    buttplugManager: { connected: false, stopAll: vi.fn(), stopSustainedOutputs: vi.fn() },
    tcodeManager: { connected: false, stop: vi.fn() },
    deviceSimulator: { orgasmSwitch: null, edgeLoop: null },
  }));
  script = null;
  app.funscriptEngine = { clear() {}, get isLoaded() { return !!script; }, getRawContent: () => script };
  engine = new SyncEngine({ videoPlayer: app.videoPlayer, handyManager: handy, funscriptEngine: app.funscriptEngine });
  app.syncEngine = engine;
  app.loadFunscript = vi.fn(async (fs) => {
    script = fs.textContent;
    await app._uploadAndStartSync();
  });
  sent = [];
  abm = recordingAutoblow();
  ab = new AutoblowSync({ videoPlayer: app.videoPlayer, autoblowManager: abm });
  app.autoblowManager = abm;
  app.autoblowSync = ab;
  clock = 0;
  app._fillerTest = new FillerTestPlayer({ now: () => clock, setInterval: () => 1, clearInterval: () => {} });
  app._edgeLoop = app._makeEdgeLoop();
  app._edgeLoop._now = () => clock;
  app._edgeLoop.setTimerImpl(() => 1, () => {});
  const options = liftCtorOptions('OrgasmSwitch', { engageHandyFinisher, releaseHandyFinisher }).call(app);
  app.orgasmSwitch = new OrgasmSwitch({ ...options, now: () => clock });
  app.orgasmSwitch.setTimerImpl(() => 1, () => {});
  globalThis.__liftedToasts = [];
}

afterEach(() => {
  app?._fillerTest?.stop();
  app?._edgeLoop?.deactivate();
  app?.orgasmSwitch?.deactivate();
  ab?.stop();
  engine?.stop();
  handy?._stopHealthCheck();
});

/** Alpha open and playing, its script on the Autoblow and the Autoblow's engine following it. */
async function playAlpha() {
  await app._playFromLibrary(fileItem(A), { name: 'a.funscript', textContent: SCRIPT_A }, null, []);
  video.fire('loadeddata');
  video.play();
  await settle();
  expect(await ab.uploadScript(SCRIPT_A)).toBe(true);
  ab.start();
  await settle();
  expect(ab._active).toBe(true);
  sent.length = 0;
}

/** X configured with a finisher file; single-axis, so every device plays it. */
function configureX(plan = {}) {
  app._orgasmPlan = { mode: 'single', handyPath: FIN_KEY, autoblowPath: FIN_KEY, stopsAutoblow: true, ...plan };
  app._orgasmContentCache = new Map([[FIN_KEY, FINISHER]]);
  expect(app.orgasmSwitch.loadScript(FINISHER)).toBe(true);
}

function usePattern() {
  app._settingsMap.set('player.edgeHoldAction', 'pattern');
  app._settingsMap.set('player.edgePattern', EDGE);
}

const toasts = () => (globalThis.__liftedToasts || []).map((x) => x.key);

// ---------------------------------------------------------------------------
describe('the recorder mirrors the real AutoblowManager', () => {
  it('every method it stands in for exists on the real prototype', () => {
    for (const n of ['uploadScript', 'syncStart', 'syncStop']) {
      expect(typeof AutoblowManager.prototype[n], n).toBe('function');
    }
    expect(typeof Object.getOwnPropertyDescriptor(AutoblowManager.prototype, 'connected')?.get).toBe('function');
  });
});

// ---------------------------------------------------------------------------
describe('what goes up for a pattern', () => {
  it('a loop is tiled to ~10 min and clamped to the Autoblow\'s limit', () => {
    const up = JSON.parse(autoblowPatternContent(FINISHER, { cutoff: { min: 20, max: 80 } }));
    const tiled = JSON.parse(tileFinisherContent(FINISHER));
    expect(up.actions.length).toBe(tiled.actions.length);
    expect(up.actions.at(-1).at).toBeGreaterThanOrEqual(600000 - 600);
    expect(Math.min(...up.actions.map((a) => a.pos))).toBeGreaterThanOrEqual(20);
    expect(Math.max(...up.actions.map((a) => a.pos))).toBeLessThanOrEqual(80);
  });

  it('an ending plays once and its last position is carried on', () => {
    expect(autoblowPatternContent(FINISHER, { once: true })).toBe(holdFinisherEnd(FINISHER));
    const up = JSON.parse(autoblowPatternContent(FINISHER, { once: true }));
    expect(up.actions.at(-1)).toEqual({ at: 600 + HOLD_END_MS, pos: 0 });
  });
});

// ---------------------------------------------------------------------------
describe('AutoblowSync while a pattern has the device', () => {
  beforeEach(() => build());

  it('a video upload during the hold is kept, not sent, and goes up on the release', async () => {
    await playAlpha();
    const token = ab.beginPatternHold({ stopDevice: true });
    expect(sent).toEqual(['stop']);
    expect(await ab.uploadPattern(autoblowPatternContent(FINISHER))).toBe(true);
    expect(ab.scriptReady, 'a pattern is never the video\'s script').toBe(false);
    // The next video's script arrives meanwhile (X kept on into the next video).
    expect(await ab.uploadScript(SCRIPT_B)).toBe(true);
    await settle();
    expect(sent).toEqual(['stop', 'upload:FIN']);
    expect(ab.scriptReady).toBe(false);
    expect(await ab.endPatternHold(token, { restore: true })).toBe(true);
    expect(sent).toEqual(['stop', 'upload:FIN', 'upload:B']);
    expect(ab.scriptReady).toBe(true);
  });

  it('a hold another one took over ends as nothing (Z → X: X puts the script back)', async () => {
    await playAlpha();
    const z = ab.beginPatternHold({ stopDevice: true });
    const x = ab.beginPatternHold({ stopDevice: false });
    expect(await ab.endPatternHold(z, { restore: true })).toBe(false);
    expect(ab.patternOwner).toBe(x);
    await settle();
    expect(sent.filter((s) => s.startsWith('upload'))).toEqual([]);
  });

  it('X lets go without a stop: the video\'s script plays on through the upload', async () => {
    await playAlpha();
    ab.beginPatternHold({ stopDevice: false });
    expect(ab._active).toBe(false);
    expect(sent).toEqual([]);
    // Nothing the picture does reaches the device under the pattern.
    video.pause();
    await settle();
    video.play();
    await settle();
    expect(sent).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
describe('X on the Autoblow', () => {
  beforeEach(() => build());

  it('held: the finisher goes up and starts; the release stops it and the video\'s script plays on from now', async () => {
    await playAlpha();
    configureX();
    app._onOrgasmHold(true);
    // The phone says "Starting…" while it uploads.
    expect(app._orgasmAutoblowStarting).toBe(true);
    await settle();
    // No stop first: the video's script ran on until the finisher started.
    expect(sent).toEqual(['upload:FIN', 'start@0']);
    expect(app._orgasmAutoblowStarting).toBe(false);
    expect(ab._active, 'the video engine lets go under the finisher').toBe(false);
    // A pause or seek during the hold sends nothing to it.
    video.pause();
    await settle();
    video.play();
    await settle();
    expect(sent).toEqual(['upload:FIN', 'start@0']);
    video.currentTime = 7;
    app._onOrgasmHold(false);
    await settle();
    expect(sent).toEqual(['upload:FIN', 'start@0', 'stop', 'upload:A', 'start@7000']);
    expect(ab._active).toBe(true);
    // It follows the video again.
    video.pause();
    await settle();
    expect(sent.at(-1)).toBe('stop');
  });

  it('released on a paused video: the script goes back, nothing starts until play', async () => {
    await playAlpha();
    configureX();
    app._onOrgasmHold(true);
    await settle();
    video.pause();
    await settle();
    app._onOrgasmHold(false);
    await settle();
    expect(sent).toEqual(['upload:FIN', 'start@0', 'stop', 'upload:A']);
    video.currentTime = 3;
    video.play();
    await settle();
    expect(sent.at(-1)).toBe('start@3000');
  });

  it('toggle, second press (finished): the Autoblow stops and the video\'s script stays off', async () => {
    await playAlpha();
    configureX();
    app._settingsMap.set('player.orgasmSwitchMode', 'toggle');
    app._onOrgasmHold(true);
    app._onOrgasmHold(false);   // a toggle's key-up does nothing
    await settle();
    expect(sent).toEqual(['upload:FIN', 'start@0']);
    app._onOrgasmHold(true);    // the second press finishes
    app._onOrgasmHold(false);
    await settle();
    expect(sent).toEqual(['upload:FIN', 'start@0', 'stop']);
    expect(ab._active).toBe(false);
    expect(ab.patternOwner).toBeNull();
  });

  it('the upload fails: it says so and the device rests instead of running the video\'s script unfollowed', async () => {
    await playAlpha();
    configureX();
    abm.failUpload = true;
    app._onOrgasmHold(true);
    await settle();
    expect(sent).toEqual(['upload-failed', 'stop']);
    expect(toasts()).toContain('toast.autoblowPatternFailed');
    abm.failUpload = false;
    app._onOrgasmHold(false);
    await settle();
    expect(sent.slice(2)).toEqual(['stop', 'upload:A', `start@${Math.round(video.currentTime * 1000)}`]);
  });

  it('a custom plan that routes nothing to the Autoblow leaves it on the video\'s script', async () => {
    await playAlpha();
    configureX({ mode: 'custom', autoblowPath: null, stopsAutoblow: false });
    app._onOrgasmHold(true);
    await settle();
    app._onOrgasmHold(false);
    await settle();
    expect(sent).toEqual([]);
    expect(ab._active).toBe(true);
  });

  it('pressed again while the release runs: every step in order, and the last release puts the script back', async () => {
    await playAlpha();
    configureX();
    app._onOrgasmHold(true);
    await settle();
    app._onOrgasmHold(false);
    app._onOrgasmHold(true);    // at once, before the release reached the device
    await settle();
    // The first release stops the device and puts nothing back (the new hold has it).
    expect(sent).toEqual(['upload:FIN', 'start@0', 'stop', 'upload:FIN', 'start@0']);
    expect(ab._active).toBe(false);
    app._onOrgasmHold(false);
    await settle();
    expect(sent.slice(5)).toEqual(['stop', 'upload:A', `start@${Math.round(video.currentTime * 1000)}`]);
    expect(ab._active).toBe(true);
  });
});

// ---------------------------------------------------------------------------
describe('Z "Play a pattern" on the Autoblow', () => {
  beforeEach(() => build());

  it('it stops at the press, plays the pattern, and the release puts the video\'s script back', async () => {
    await playAlpha();
    usePattern();
    app._onEdgeHold(true);
    expect(sent[0], 'an edge never runs on through the upload').toBe('stop');
    await settle();
    expect(sent).toEqual(['stop', 'upload:EDGE', 'start@0']);
    video.currentTime = 9;
    app._onEdgeHold(false);
    await settle();
    expect(sent.slice(3)).toEqual(['stop', 'upload:A', 'start@9000']);
    expect(ab._active).toBe(true);
  });

  it('X pressed while Z plays: Z\'s release puts nothing back, X plays, and X\'s release puts it back', async () => {
    await playAlpha();
    usePattern();
    configureX();
    app._onEdgeHold(true);
    await settle();
    app._onOrgasmHold(true);
    await settle();
    expect(sent).toEqual(['stop', 'upload:EDGE', 'start@0', 'stop', 'upload:FIN', 'start@0']);
    app._onOrgasmHold(false);
    await settle();
    expect(sent.slice(6)).toEqual(['stop', 'upload:A', `start@${Math.round(video.currentTime * 1000)}`]);
    expect(ab._active).toBe(true);
  });

  it('"Stop the devices" (the default) is as before: no upload, the script stays on the device', async () => {
    await playAlpha();
    app._onEdgeHold(true);
    await settle();
    video.currentTime = 4;
    app._onEdgeHold(false);
    await settle();
    expect(sent).toEqual(['stop', 'start@4000']);
  });
});

// ---------------------------------------------------------------------------
describe('Settings Test on the Autoblow', () => {
  it('only an Autoblow: it plays the sample (it used to say "Connect a device first")', async () => {
    await build();   // the Handy is not connected
    await playAlpha();
    video.pause();
    await settle();
    sent.length = 0;
    const onEnd = vi.fn();
    const status = app._startFillerTest(SAMPLE, { onProgress: vi.fn(), onEnd });
    expect(status).toBe('started');
    expect(app._fillerTest.running, 'the playhead waits for the Autoblow').toBe(false);
    await settle();
    expect(sent[0]).toBe('stop');
    expect(sent.slice(1)).toEqual(['upload:other', 'start@0']);
    // The sample from its first point, played once, its end held.
    const up = JSON.parse(abm.uploaded.at(-1));
    expect(up.actions[0]).toEqual({ at: 0, pos: 70 });
    expect(up.actions.at(-1).at).toBe(SAMPLE.at(-1).at - SAMPLE[0].at + HOLD_END_MS);
    expect(app._fillerTest.running).toBe(true);
    // Stop: the device stops and gets Alpha's script back; paused, so nothing starts.
    app._fillerTest.stop();
    await settle();
    expect(onEnd).toHaveBeenCalled();
    expect(sent.slice(3)).toEqual(['stop', 'upload:A']);
    video.play();
    await settle();
    expect(sent.at(-1)).toMatch(/^start@/);
  });

  it('the Autoblow cannot play it: it says so and the run ends', async () => {
    await build();
    abm.failUpload = true;
    const status = app._startFillerTest(SAMPLE, {});
    expect(status).toBe('started');
    await settle();
    expect(toasts()).toContain('toast.patternTestAutoblowFailed');
    expect(app._fillerTest.running).toBe(false);
  });

  it('nothing connected at all is still "no-devices"', async () => {
    await build();
    abm.connected = false;
    expect(app._startFillerTest(SAMPLE, {})).toBe('no-devices');
    expect(sent).toEqual([]);
  });
});
