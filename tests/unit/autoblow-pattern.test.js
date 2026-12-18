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
import { patternChoicePlayer, orgasmChoiceInUse, readPatternChoice, choiceSource, scriptRangeAround, patternChoiceWrites } from '../../renderer/js/pattern-choice.js';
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
  '_patternScriptRange', '_patternWholeScriptRange', '_orgasmFollowScriptNow', '_orgasmLibrarySettings', '_orgasmLibrarySource',
  '_startFillerTest', '_handyTestBusy', '_startHandyTest', '_endHandyTest', '_restoreHandyAfterTest',
  '_pushRemoteOrgasmState', '_orgasmHolds',
  // the Autoblow's pattern path (xander4367 #466)
  '_autoblowPatternQueue', '_engageAutoblowPattern', '_engageAutoblowForOrgasm', '_engageAutoblowForEdge',
  '_releaseAutoblowPattern',
  // parked patterns and the owed put-back (xander4367 #503 / #505, 2026-12-04)
  '_autoblowParkedPatterns', '_restoreOwedAutoblow',
  // the Autoblow's Stroke Range (es.bucktooth035 #514 / #516, 2026-12-10)
  '_autoblowRangeFromSettings',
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
    // Set to a promise: every upload waits for it (the cloud's 3 to 4 s, xander4367's log).
    slowUploads: null,
    uploaded: [],
    uploadScript: vi.fn(async (content) => {
      await new Promise((r) => setTimeout(r, 0));
      if (m.slowUploads) await m.slowUploads;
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

/** The app with an Autoblow, and the Handy connected or not; `parking`: X and Z parked after the video (as app.js builds it). */
async function build({ withHandy = false, parking = false } = {}) {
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
  ab = new AutoblowSync({
    videoPlayer: app.videoPlayer,
    autoblowManager: abm,
    parkedPatterns: parking ? () => app._autoblowParkedPatterns() : null,
  });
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

afterEach(async () => {
  app?._fillerTest?.stop();
  app?._edgeLoop?.deactivate();
  app?.orgasmSwitch?.deactivate();
  // A hold a test left on releases on the pattern queue: let it finish here,
  // or its stop lands in the next test's record.
  await settle();
  ab?.stop();
  engine?.stop();
  handy?._stopHealthCheck();
});

/** Alpha open and playing, its script on the Autoblow and the Autoblow's engine following it. */
async function playAlpha(script = SCRIPT_A) {
  await app._playFromLibrary(fileItem(A), { name: 'a.funscript', textContent: script }, null, []);
  video.fire('loadeddata');
  video.play();
  await settle();
  expect(await ab.uploadScript(script)).toBe(true);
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

// ---------------------------------------------------------------------------
// xander4367 #503 / #505 and his main.log (2026-12-04): Z pressed while X's
// release was still re-uploading the video's script found the engine stopped
// and no hold to take over, so its release put nothing back and the video's
// script never came back (pause and play did not bring it back either).
describe('a put-back still on its way when the next press comes (xander4367\'s log)', () => {
  beforeEach(() => build());

  /** Resolvable gate for the slow uploads. */
  function gate() {
    let open;
    const promise = new Promise((r) => { open = r; });
    return { promise, open };
  }

  it('Z pressed while X\'s release re-uploads: Z takes the put-back on, and its release puts the video\'s script back', async () => {
    await playAlpha();
    configureX();
    usePattern();
    app._onOrgasmHold(true);
    await settle();
    expect(sent).toEqual(['upload:FIN', 'start@0']);
    // X let go: the stop, then the video's script on its way up (slow).
    const slow = gate();
    abm.slowUploads = slow.promise;
    app._onOrgasmHold(false);
    await settle();
    expect(sent.slice(2)).toEqual(['stop']);
    expect(ab.restoreOwed).toBe(true);
    // Z at once, while it travels.
    app._onEdgeHold(true);
    expect(app._edgeStoppedEngines, 'Z owes the video its script').toContain('autoblow');
    slow.open();
    abm.slowUploads = null;
    await settle();
    // X's put-back landed (nothing starts under Z), then Z's pattern.
    expect(sent.slice(3)).toEqual(['stop', 'upload:A', 'upload:EDGE', 'start@0']);
    expect(ab._active).toBe(false);
    video.currentTime = 12;
    app._onEdgeHold(false);
    await settle();
    // Before the fix nothing came after this: the script never came back.
    expect(sent.slice(7)).toEqual(['stop', 'upload:A', 'start@12000']);
    expect(ab._active).toBe(true);
    expect(ab.restoreOwed).toBe(false);
  });

  it('X pressed again during its own slow put-back: the second release puts the script back', async () => {
    await playAlpha();
    configureX();
    app._onOrgasmHold(true);
    await settle();
    const slow = gate();
    abm.slowUploads = slow.promise;
    app._onOrgasmHold(false);
    await settle();
    app._onOrgasmHold(true);
    slow.open();
    abm.slowUploads = null;
    await settle();
    app._onOrgasmHold(false);
    await settle();
    expect(sent.slice(-2)).toEqual(['upload:A', `start@${Math.round(video.currentTime * 1000)}`]);
    expect(ab._active).toBe(true);
  });

  it('a put-back that fails is owed: it is tried again shortly, and a play brings it back', async () => {
    await playAlpha();
    configureX();
    app._onOrgasmHold(true);
    await settle();
    abm.failUpload = true;
    app._onOrgasmHold(false);
    await settle();
    expect(sent.slice(-2)).toEqual(['stop', 'upload-failed']);
    expect(ab._active).toBe(false);
    expect(ab.restoreOwed).toBe(true);
    // Still failing at the retry (1.5 s later): still owed.
    await new Promise((r) => setTimeout(r, 1600));
    await settle();
    expect(sent.at(-1)).toBe('upload-failed');
    expect(ab.restoreOwed).toBe(true);
    // The network is back; the next play (the 'playing' listener) puts it back.
    abm.failUpload = false;
    video.currentTime = 20;
    await app._restoreOwedAutoblow();
    await settle();
    expect(sent.slice(-2)).toEqual(['upload:A', 'start@20000']);
    expect(ab._active).toBe(true);
    expect(ab.restoreOwed).toBe(false);
    // Nothing owed any more: a play does nothing.
    expect(app._restoreOwedAutoblow()).toBeNull();
  });

  it('nothing owed while X or Z is held: a play leaves the pattern alone', async () => {
    await playAlpha();
    configureX();
    app._onOrgasmHold(true);
    await settle();
    expect(app._restoreOwedAutoblow()).toBeNull();
    expect(sent).toEqual(['upload:FIN', 'start@0']);
  });
});

// ---------------------------------------------------------------------------
// Parked patterns (autoblow-park.js): the video's upload carries X's and Z's
// patterns after the video's end, so a press starts the device there and a
// release starts it back at the video's time, with no upload at either
// (xander4367's log: 3 to 4.3 s of standing still at every press).
describe('X and Z parked after the video', () => {
  beforeEach(() => build({ parking: true }));

  /** Alpha (120 s) open and playing, uploaded through the load path with X and Z set up. */
  async function playParked({ edge = true } = {}) {
    configureX();
    if (edge) usePattern();
    video.duration = 120;
    await playAlpha();
    const up = JSON.parse(abm.uploaded.at(-1));
    return { up, slots: ab._parked };
  }

  it('the video\'s upload has the patterns after its end; the video\'s own points unchanged', async () => {
    const { up, slots } = await playParked();
    expect(Object.keys(slots).sort()).toEqual(['edge', 'orgasm']);
    expect(up.actions.slice(0, 3)).toEqual(JSON.parse(SCRIPT_A).actions);
    expect(slots.orgasm.startMs).toBeGreaterThanOrEqual(120000 + 10000);
    expect(slots.edge.startMs).toBeGreaterThan(slots.orgasm.startMs + slots.orgasm.lengthMs);
  });

  it('X: no upload at the press, the device starts on the parked finisher; the release starts it back at the video\'s time', async () => {
    const { slots } = await playParked();
    app._onOrgasmHold(true);
    await settle();
    expect(sent).toEqual([`start@${slots.orgasm.startMs}`]);
    expect(app._orgasmAutoblowStarting).toBe(false);
    expect(ab._active).toBe(false);
    video.currentTime = 33;
    app._onOrgasmHold(false);
    await settle();
    expect(sent.slice(1)).toEqual(['stop', 'start@33000']);
    expect(sent.some((x) => x.startsWith('upload'))).toBe(false);
    expect(ab._active).toBe(true);
  });

  it('Z: no stop and no upload, its parked pattern at once; the release starts the video\'s script back', async () => {
    const { slots } = await playParked();
    app._onEdgeHold(true);
    await settle();
    expect(sent).toEqual([`start@${slots.edge.startMs}`]);
    video.currentTime = 8;
    app._onEdgeHold(false);
    await settle();
    expect(sent.slice(1)).toEqual(['stop', 'start@8000']);
    expect(ab._active).toBe(true);
  });

  it('xander4367\'s sequence, X then Z at once: both parked, nothing to wait behind, and the script comes back', async () => {
    const { slots } = await playParked();
    app._onOrgasmHold(true);
    await settle();
    app._onOrgasmHold(false);
    app._onEdgeHold(true);
    await settle();
    expect(sent).toEqual([`start@${slots.orgasm.startMs}`, 'stop', `start@${slots.edge.startMs}`]);
    video.currentTime = 50;
    app._onEdgeHold(false);
    await settle();
    expect(sent.slice(3)).toEqual(['stop', 'start@50000']);
    expect(ab._active).toBe(true);
  });

  it('released on a paused video: stopped, the script still there; play starts it at the video\'s time', async () => {
    await playParked();
    app._onOrgasmHold(true);
    await settle();
    video.pause();
    await settle();
    app._onOrgasmHold(false);
    await settle();
    expect(sent.at(-1)).toBe('stop');
    video.currentTime = 4;
    video.play();
    await settle();
    expect(sent.at(-1)).toBe('start@4000');
  });

  it('a pattern changed since the upload goes up at the press as before; the release puts the video (with the current patterns) back', async () => {
    await playParked();
    app._settingsMap.set('player.edgePattern', { ...EDGE, speed: (EDGE.speed || 100) + 40 });
    app._onEdgeHold(true);
    await settle();
    expect(sent[0]).toBe('stop');
    expect(sent[1]).toBe('upload:other');
    app._onEdgeHold(false);
    await settle();
    expect(sent.at(-2)).toBe('upload:other');
    // Put back with the patterns parked again: Z's new one this time.
    const up = JSON.parse(abm.uploaded.at(-1));
    expect(up.actions.slice(0, 3)).toEqual(JSON.parse(SCRIPT_A).actions);
    expect(ab.hasParked('edge')).toBe(true);
    sent.length = 0;
    app._onEdgeHold(true);
    await settle();
    expect(sent).toEqual([`start@${ab._parked.edge.startMs}`]);
  });

  // Test run 2026-12-18 T7 (Dave's choice A): every Edge Hold quick pick saves
  // "Follow the script", so Z was uploaded at the press and the Autoblow
  // stood still 3-4 s. On the Autoblow it is now the whole script's range,
  // known at the upload: parked, and the press starts it with no upload.
  it('Z following the script is parked with the whole script range; the press starts it, no upload', async () => {
    configureX();
    usePattern();
    // "Follow the script" in the shared choice, written the way Settings writes it.
    const get = (k) => app._settingsMap.get(k);
    const choice = readPatternChoice('edge', patternChoicePlayer(get));
    for (const w of patternChoiceWrites('edge', { ...choice, rangeMode: 'script' }, patternChoicePlayer(get))) app._settingsMap.set(w.key, w.value);
    expect(readPatternChoice('edge', patternChoicePlayer(get)).rangeMode).toBe('script');
    video.duration = 120;
    // Full strokes for the first minute, a quiet 40-60 stretch after: the
    // range around 90 s (40-60) is not the whole script's (10-90).
    const quiet = JSON.stringify({ actions: [
      { at: 0, pos: 10 }, { at: 600, pos: 90 }, { at: 1200, pos: 10 },
      { at: 80000, pos: 40 }, { at: 80600, pos: 60 }, { at: 81200, pos: 40 }, { at: 100000, pos: 60 },
    ] });
    app.funscriptEngine.getActions = () => JSON.parse(quiet).actions;
    await playAlpha(quiet);
    expect(ab.hasParked('orgasm')).toBe(true);
    expect(ab.hasParked('edge')).toBe(true);
    // Pressed in the quiet stretch: still the parked one (whole range), no upload.
    video.currentTime = 90;
    expect(app._patternScriptRange()).not.toEqual(app._patternWholeScriptRange());
    sent.length = 0;
    app._onEdgeHold(true);
    await settle();
    expect(sent).toEqual([`start@${ab._parked.edge.startMs}`]);
    expect(sent.some((x) => x.startsWith('upload'))).toBe(false);
  });

  it('the video\'s length unknown: nothing is parked (the patterns must start after the whole video), X uploads as before', async () => {
    configureX();
    video.duration = NaN;
    await playAlpha();
    expect(ab.hasParked('orgasm')).toBe(false);
    app._onOrgasmHold(true);
    await settle();
    expect(sent).toEqual(['upload:FIN', 'start@0']);
  });

  it('a hold longer than the parked loop is started again in phase before it runs out, and stops with the release', async () => {
    const intervals = [];
    ab._setInterval = (fn, ms) => { intervals.push({ fn, ms }); return intervals.length; };
    ab._clearInterval = (id) => { intervals[id - 1].cleared = true; };
    let wall = 1_000_000;
    ab._wallNow = () => wall;
    const { slots } = await playParked({ edge: false });
    app._onOrgasmHold(true);
    await settle();
    expect(intervals).toHaveLength(1);
    const { fn, ms } = intervals[0];
    expect(ms % slots.orgasm.loopMs).toBe(0);
    expect(ms).toBeLessThan(slots.orgasm.lengthMs);
    wall += ms + 250;   // 250 ms into the next loop
    fn();
    await settle();
    expect(sent.at(-1)).toBe(`start@${slots.orgasm.startMs + 250}`);
    app._onOrgasmHold(false);
    await settle();
    expect(intervals[0].cleared).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// The Autoblow's Stroke Range (es.bucktooth035, EroScripts #514 / #516,
// 2026-12-10): X's finisher and Z's pattern are squashed into it like the
// video's script, at the press and when parked after the video; a range
// changed after the upload is a different pattern, so it goes up at the press.
describe('the Autoblow Stroke Range on X and Z', () => {
  const RANGE = { min: 20, max: 80 };
  const lastUp = () => JSON.parse(abm.uploaded.at(-1));
  const spread = (actions) => [Math.min(...actions.map((x) => x.pos)), Math.max(...actions.map((x) => x.pos))];

  describe('at the press', () => {
    beforeEach(() => build());

    it('X held: the finisher that goes up is squashed into 20-80, its timings as before', async () => {
      await playAlpha();
      configureX();
      app._settingsMap.set('autoblow.range', RANGE);
      app._onOrgasmHold(true);
      await settle();
      expect(sent).toEqual(['upload:other', 'start@0']);
      expect(spread(lastUp().actions)).toEqual([20, 80]);
      expect(lastUp().actions.map((x) => x.at)).toEqual(JSON.parse(tileFinisherContent(FINISHER)).actions.map((x) => x.at));
      app._onOrgasmHold(false);
      await settle();
    });

    it('X with the range and Output Limits: squashed, then clamped (floor 30 holds)', async () => {
      await playAlpha();
      configureX();
      app._settingsMap.set('autoblow.range', RANGE);
      // The harness's _cutoffFromSettings is a stub (null); this one is the app's answer for a 30-100 limit.
      app._cutoffFromSettings = (key) => (key === 'autoblow' ? { min: 30, max: 100 } : null);
      app._onOrgasmHold(true);
      await settle();
      expect(spread(lastUp().actions)).toEqual([30, 80]);
      app._onOrgasmHold(false);
      await settle();
    });

    it('no range: the finisher goes up exactly as before', async () => {
      await playAlpha();
      configureX();
      app._onOrgasmHold(true);
      await settle();
      expect(sent).toEqual(['upload:FIN', 'start@0']);
      app._onOrgasmHold(false);
      await settle();
    });
  });

  describe('parked after the video', () => {
    beforeEach(() => build({ parking: true }));

    async function playParkedWithRange() {
      configureX();
      usePattern();
      app._settingsMap.set('autoblow.range', RANGE);
      video.duration = 120;
      await playAlpha();
      return { up: JSON.parse(abm.uploaded.at(-1)), slots: ab._parked };
    }

    it('the parked finisher and pattern are squashed; X then starts on it with no upload', async () => {
      const { up, slots } = await playParkedWithRange();
      const fin = up.actions.filter((x) => x.at >= slots.orgasm.startMs && x.at < slots.orgasm.startMs + slots.orgasm.lengthMs);
      expect(spread(fin)).toEqual([20, 80]);
      const edge = up.actions.filter((x) => x.at >= slots.edge.startMs && x.at < slots.edge.startMs + slots.edge.lengthMs);
      expect(Math.min(...edge.map((x) => x.pos))).toBeGreaterThanOrEqual(20);
      expect(Math.max(...edge.map((x) => x.pos))).toBeLessThanOrEqual(80);
      app._onOrgasmHold(true);
      await settle();
      expect(sent).toEqual([`start@${slots.orgasm.startMs}`]);
      app._onOrgasmHold(false);
      await settle();
      expect(sent.some((x) => x.startsWith('upload'))).toBe(false);
    });

    it('the range changed after the upload: the parked finisher is not this one, so X uploads it squashed into the new range', async () => {
      await playParkedWithRange();
      app._settingsMap.set('autoblow.range', { min: 40, max: 60 });
      app._onOrgasmHold(true);
      await settle();
      expect(sent[0]).toBe('upload:other');
      expect(spread(JSON.parse(abm.uploaded.at(-1)).actions)).toEqual([40, 60]);
      app._onOrgasmHold(false);
      await settle();
    });
  });
});
