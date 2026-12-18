/**
 * @vitest-environment jsdom
 * jsdom on purpose: the REAL Library (library.js) resolves what a click
 * plays, and it imports DOM-branching modules (notes/CLAUDE.md "Test
 * environments").
 */
// powerkool, EroScripts #523 (2026-12-18): scripts with no video should "play
// the same way as videos (black screen for the video, but will show the
// heatmap, simulator, and timeline)". Settings > Playback > Player "Play
// scripts without a video in the player": on, a script entry (Filters >
// Scripts, a playlist's script, Play all) plays in the full player over a
// silent track as long as the script; off (the default), the script player
// bar plays it as before.
//
// The REAL app.js load path is lifted (helpers/app-methods.js, the harness of
// play-all-loads-axes.test.js): the library click, Play all, loadVideo, the
// shared content load and loadFunscript, against the REAL Library,
// FunscriptEngine and sync engines. Asserted: what the player is given (a
// blob: track of the right length, no path), the script the engines play,
// and what a video path would have set off and a script must not.
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { liftAppClass } from './helpers/app-methods.js';
import { Library } from '../../renderer/components/library.js';
import { UpNextEngine } from '../../renderer/js/up-next.js';
import { ButtplugSync } from '../../renderer/js/buttplug-sync.js';
import { TCodeSync } from '../../renderer/js/tcode-sync.js';
import { FunscriptEngine, stripBOM } from '../../renderer/js/funscript-engine.js';
import { extractEmbeddedAxes } from '../../renderer/js/embedded-multi-axis.js';
import { getAxisBySuffix } from '../../renderer/js/multi-axis.js';
import { pickVariantIndexOnLoad } from '../../renderer/js/variant-select.js';
import { matchButtplugRoute } from '../../renderer/js/custom-routing-match.js';
import { RemotePlaybackProxy } from '../../renderer/js/remote-playback-proxy.js';
import { pathToFileURL } from '../../renderer/js/path-utils.js';
import { PLAYBACK_RATE_PRESETS } from '../../renderer/js/video-player.js';
import * as PLAYERWIN from '../../renderer/js/player-popout-protocol.js';
import {
  shuffle as shuffleArray, reshuffleAvoidingRepeat, balancedShuffle, reshuffleBalancedAvoidingRepeat,
} from '../../renderer/js/shuffle.js';
import { partitionByWatched } from '../../renderer/js/playlist-progress.js';
import { isPlayableFunscript } from '../../renderer/js/script-player.js';
import { scriptLengthMs, silentTrackSeconds, silentWavParts, SILENT_TRACK_RATE } from '../../renderer/js/silent-track.js';

const LIFTED = [
  '_playAll', '_playQueueItem', '_loadQueueItemContent', '_advanceQueueOnEnded', '_armQueueEndedListener',
  '_reshuffleQueueForWrap', '_playAllOrder', '_scriptKeyOf', '_wrapOrder',
  '_nextQueueStep', '_queueWrapOrder', '_isUpNextPlayable', '_isUnderEnabledSource',
  '_editorAllowsReplace',
  '_playFromLibrary', '_withShuffledStart',
  // Under test (forum #523)
  '_scriptsPlayInPlayer', '_scriptAsVideo', '_playQueueScriptInPlayer',
  '_loadPlayContent', 'loadFunscript', '_loadMultiAxisScripts', '_feedEmbeddedMultiAxis',
  '_applyEmbeddedAxes', '_companionAxisSuffixes', '_releaseCompanionAxis', 'getEmbeddedAxes',
  '_loadCustomRouting', '_readRouteScript', '_readScriptResilient', '_resetCustomRoutingState',
  '_applyCustomRoutingAssignments', '_matchButtplugRoute', '_isDeviceOnMainRoute',
  '_reportCustomRoutingMismatches', '_updateVariantSelector', '_variantLabelText', '_applyPreferredVariant',
  '_getPreferredVariantLabel', '_switchVariant', '_loadSubtitleFromLibrary',
  'loadVideo', '_disarmLoadAutoplay', '_applyPendingResumeSeek', '_setUpNextContext',
  '_syncUpNextSuppression', '_updateQueueUI', '_startPlayback', '_playerWindowPlayback',
  '_routeLoadedVideoToPlayerWindow', '_markCloudUploadsPending', '_resolveCloudUpload',
  '_clearCloudUploadGate', '_showScriptLoadingOverlay', '_hideScriptLoadingOverlay',
  '_initPlayerWindow', '_currentPopoutVideo', '_sendLoadVideoToPopout',
  '_streamPlayerWindowData', '_sendPlayerWindowPlaybackState', '_mirrorPopoutVolume',
];

const ramp = (n, step, base = 0) => Array.from({ length: n }, (_, i) => ({ at: i * step, pos: (base + i * 37) % 100 }));
const script = (actions) => JSON.stringify({ version: '1.0', actions });

const SOLO = 'D:\\Lib\\Generic Funscripts\\Solo Loop.funscript';
const SOLO_ACTIONS = ramp(10, 1000, 5);                    // last action at 9 s
const OTHER = 'D:\\Lib\\Generic Funscripts\\Other.funscript';
const OTHER_ACTIONS = ramp(4, 500, 20);
const BROKEN = 'D:\\Lib\\Generic Funscripts\\Broken.funscript';
const PLAIN = 'D:\\Lib\\Plain.mp4';
const PLAIN_MAIN = 'D:\\Lib\\Plain.funscript';
const PLAIN_ACTIONS = ramp(8, 100, 15);
const NEXT = 'D:\\Lib\\Next.mp4';
const NEXT_MAIN = 'D:\\Lib\\Next.funscript';

const makeDisk = () => new Map([
  [SOLO, script(SOLO_ACTIONS)],
  [OTHER, script(OTHER_ACTIONS)],
  [BROKEN, '{"actions": ['],
  [PLAIN_MAIN, script(PLAIN_ACTIONS)],
  [NEXT_MAIN, script(ramp(3, 100))],
]);

class FakeVideo extends EventTarget {
  constructor() {
    super();
    Object.assign(this, {
      src: '', currentSrc: '', paused: true, ended: false, currentTime: 0, duration: 13,
      volume: 0.8, muted: false, loop: false, playbackRate: 1, error: null,
    });
    this.play = vi.fn(() => {
      if (this.paused) { this.paused = false; this.dispatchEvent(new Event('play')); }
      return Promise.resolve();
    });
    this.pause = vi.fn(() => {
      if (!this.paused) { this.paused = true; this.dispatchEvent(new Event('pause')); }
    });
  }

  fire(type) {
    if (type === 'loadeddata') this.currentSrc = this.src;
    this.dispatchEvent(new Event(type));
  }
}

// jsdom has no createObjectURL: the blob: URLs the app makes, and the Blob behind each.
const blobs = new Map();
class TestURL extends URL {
  static createObjectURL(blob) {
    const url = `blob:funsync/${blobs.size + 1}`;
    blobs.set(url, blob);
    return url;
  }

  static revokeObjectURL() {}
}

let api;
let disk;
let held;
let els;
let video;
let app;
let Lifted;
let toasts = [];
let queueLoadFailures = [];

beforeAll(() => {
  Lifted = liftAppClass(LIFTED, {
    window: { get funsync() { return api; } },
    document: {
      documentElement: { dataset: { theme: 'dark', style: 'classic' } },
      getElementById: (id) => {
        if (!els[id]) els[id] = { id, hidden: false, disabled: false, textContent: '', innerHTML: '', dataset: {} };
        return els[id];
      },
    },
    console: {
      log: () => {},
      warn: (...args) => { if (/^\[Queue\]/.test(String(args[0]))) queueLoadFailures.push(args); },
      error: () => {},
    },
    URL: TestURL,
    File,
    pathToFileURL,
    maybeShowHevcGuidance: () => {},
    isAutoMatch: () => false,
    showToast: (message, level) => { toasts.push([message, level]); },
    t: (key, params) => (params ? `${key} ${JSON.stringify(params)}` : key),
    PLAYERWIN,
    RemotePlaybackProxy,
    PLAYBACK_RATE_PRESETS,
    INLINE_VIZ_OPACITY_DEFAULT: 80,
    shouldOfferResume: () => false,
    formatResumeTime: () => '',
    requestAnimationFrame: (fn) => fn(),
    shuffleArray,
    reshuffleAvoidingRepeat,
    balancedShuffle,
    reshuffleBalancedAvoidingRepeat,
    partitionByWatched,
    stripBOM,
    extractEmbeddedAxes,
    getAxisBySuffix,
    pickVariantIndexOnLoad,
    matchButtplugRoute,
    isPlayableFunscript,
    scriptLengthMs,
    silentTrackSeconds,
    silentWavParts,
  });
});

function buildApp() {
  disk = makeDisk();
  held = new Map();
  els = {};
  blobs.clear();
  api = {
    playerPopoutRelay: vi.fn(),
    playerPopoutReveal: vi.fn(),
    playerPopoutClose: vi.fn(),
    onPlayerPopoutEvent: () => {},
    readFunscript: vi.fn((p) => (held.has(p) ? held.get(p).promise : Promise.resolve(disk.get(p) ?? null))),
    convertFunscript: vi.fn(() => Promise.resolve(null)),
  };
  window.funsync = api;
  video = new FakeVideo();
  const settingsMap = new Map();
  const videoPlayer = {
    video,
    get duration() { return video.duration; },
    get currentTime() { return video.currentTime; },
    get paused() { return video.paused; },
    get ended() { return video.ended; },
    isVRProjecting: false,
    togglePlay: vi.fn(),
    loadSource: vi.fn((url) => { video.src = url; }),
    clearSubtitles: vi.fn(),
    loadSubtitles: vi.fn(),
  };
  const buttplugManager = { connected: true, devices: [{ index: 0, name: 'Stroker', canLinear: true }], sendLinear: vi.fn() };
  const funscriptEngine = new FunscriptEngine({ backendPort: 5123 });
  const target = Object.assign(new Lifted(), {
    videoPlayer,
    progressBar: {
      clearHeatmap() {}, setGaps() {}, setMarkers() {}, setVideoSource: vi.fn(),
      renderHeatmap() {}, renderChapterStrip() {},
    },
    funscriptEngine,
    buttplugManager,
    settings: {
      get: (k) => settingsMap.get(k),
      set: (k, v) => settingsMap.set(k, v),
      addRecentFile: vi.fn(),
    },
    _settingsMap: settingsMap,
    scriptEditor: null,
    _pendingUploads: new Set(),
    _waitingForScript: false,
    _pendingFunscripts: [],
    _playQueue: [],
    _playQueueIndex: -1,
    _userQueue: [],
    _persistUserQueue() {},
    _maybePushCurrentToHistory() {},
    _ensureVideoLoadWatch() {},
    _stopGapSkip() {},
    _startGapSkip() {},
    _feedInlineViz() {},
    _navigateTo: vi.fn(),
    _currentView: vi.fn(() => 'library'),
    _clearMiniplayer() {},
    _updateCategoryDots() {},
    _updateQueuePanelState() {},
    _applyVRFlattenForCurrent() {},
    _autoMatchEroScripts: vi.fn(),
    _loadEmbeddedSubtitles: vi.fn(),
    _updatePlayerWindowButton() {},
    _recordResumePosition() {},
    _isPlaylistContext: () => false,
    getResumeEntry: () => null,
    _maybeOfferResume: async () => null,
    _refreshLoopVideoVisibility() {},
    _showFunscriptBadge() {},
    _formatActionsDuration: () => '0:01',
    _refreshEditorScriptList() {},
    _manualVariantsFor: () => [],
    _planLazyRehome: () => null,
    _pruneStaleManualVariant: async () => {},
    _persistCustomRoutes() {},
    _uploadAndStartSync: async () => {},
    _tryStartButtplugSync() {},
    _tryStartTCodeSync() {},
    _tryStartAutoblowSync: async () => {},
    // The script player bar (the setting off): not under test here.
    _playScriptEntry: vi.fn(async () => true),
    _endScriptEntry: vi.fn(async () => {}),
  });
  target.buttplugSync = new ButtplugSync({ videoPlayer, buttplugManager, funscriptEngine });
  target.buttplugSync.start = vi.fn();
  target.tcodeSync = new TCodeSync({ videoPlayer, tcodeManager: {}, funscriptEngine });
  target.library = new Library({
    settings: target.settings,
    onPlayVideo: (v, fs, sub, variants) => target._playFromLibrary(v, fs, sub, variants),
  });
  target.library._videos = [
    { name: 'Plain.mp4', path: PLAIN, hasFunscript: true, funscriptPath: PLAIN_MAIN },
    { name: 'Next.mp4', path: NEXT, hasFunscript: true, funscriptPath: NEXT_MAIN },
  ];
  target.library._unmatchedFunscripts = [
    { name: 'Solo Loop.funscript', path: SOLO },
    { name: 'Other.funscript', path: OTHER },
    { name: 'Broken.funscript', path: BROKEN },
  ];
  target.library._activeTab = 'scripts';
  target.library._filteredVideos = target.library._scriptItems();
  target.upNextEngine = new UpNextEngine({ videoPlayer, funscriptEngine });
  target.upNextEngine.setSettings('auto', 10);
  target._initPlayerWindow();
  return target;
}

const settle = async () => {
  for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0));
};
const hold = (path) => {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  held.set(path, { promise, resolve: () => { held.delete(path); resolve(disk.get(path) ?? null); } });
  return held.get(path);
};
const scriptItem = (path) => app.library.getVideoByPath(path);
async function click(path) {
  await app.library._playVideo(scriptItem(path) || app.library._videos.find((v) => v.path === path));
  video.fire('loadeddata');
  await settle();
}
const lastBlob = () => blobs.get(video.src);
const playing = () => app.funscriptEngine.getActions().map((a) => a.at);

beforeEach(() => {
  toasts = [];
  queueLoadFailures = [];
  app = buildApp();
});

afterEach(() => {
  expect(queueLoadFailures, 'a queue item\'s load threw').toEqual([]);
  app.upNextEngine.hide();
  delete window.funsync;
  vi.restoreAllMocks();
});

describe('the setting off (the default): the script player bar, as before', () => {
  it('a click on a script hands it to the script player; nothing loads into the player', async () => {
    await click(SOLO);
    expect(app._playScriptEntry).toHaveBeenCalledTimes(1);
    expect(app._playScriptEntry.mock.calls[0][0]).toMatchObject({ path: SOLO });
    expect(app.videoPlayer.loadSource).not.toHaveBeenCalled();
    expect(api.readFunscript).not.toHaveBeenCalled();
  });
});

describe('the setting on: a script plays in the player as a video (forum #523)', () => {
  beforeEach(() => { app._settingsMap.set('player.scriptsInPlayer', true); });

  it('a click opens the player on a silent track as long as the script (plus a second), its name the title', async () => {
    await click(SOLO);
    expect(app._playScriptEntry).not.toHaveBeenCalled();
    expect(app._navigateTo).toHaveBeenCalledWith('player');
    expect(app.videoPlayer.loadSource).toHaveBeenCalledTimes(1);
    const [url, name] = app.videoPlayer.loadSource.mock.calls[0];
    expect(url).toMatch(/^blob:/);
    expect(name).toBe('Solo Loop.funscript');
    expect(els['video-title'].textContent).toBe('Solo Loop');
    const blob = lastBlob();
    expect(blob.type).toBe('audio/wav');
    expect(blob.size).toBe(44 + Math.ceil(silentTrackSeconds(9000) * SILENT_TRACK_RATE));
    expect(silentTrackSeconds(9000)).toBe(10);
  });

  it('the engines play the script itself, read from its file; a Save in the editor writes that file', async () => {
    await click(SOLO);
    expect(playing()).toEqual(SOLO_ACTIONS.map((a) => a.at));
    expect(app._mainScript.path).toBe(SOLO);
    expect(app._currentFunscriptPath).toBe(SOLO);
  });

  it('the track has no path: nothing that takes the playing path for a video file sees the .funscript', async () => {
    await click(SOLO);
    expect(app._currentVideoPath).toBeNull();
    expect(app.settings.addRecentFile).not.toHaveBeenCalled();       // Open recent would load it as a video
    expect(app._loadEmbeddedSubtitles).not.toHaveBeenCalled();       // no ffprobe on a script
    expect(app._autoMatchEroScripts).not.toHaveBeenCalled();         // the script IS what it plays
    expect(app.progressBar.setVideoSource).toHaveBeenLastCalledWith(null); // no seek-preview decoder on silence
    expect(app._currentPopoutVideo()).toBeNull();                    // the pop-out is never sent a file
    expect(els['player-container'].dataset.videoPath).toBe('');
  });

  it('Up Next goes through the list it was clicked in (the folder or filter\'s scripts)', async () => {
    await click(SOLO);
    expect(app._currentPlayContext).toMatchObject({ source: 'library', list: [SOLO, OTHER, BROKEN], index: 0 });
  });

  it('a video after it plays as a video again: its own file, its own script, the seek preview back', async () => {
    await click(SOLO);
    await click(PLAIN);
    expect(app._currentVideoPath).toBe(PLAIN);
    expect(video.src).toMatch(/^file:/);
    expect(playing()).toEqual(PLAIN_ACTIONS.map((a) => a.at));
    expect(app.progressBar.setVideoSource).toHaveBeenLastCalledWith(video.src);
    expect(app._loadEmbeddedSubtitles).toHaveBeenCalledWith(PLAIN);
  });

  it('a script that is not a funscript: says so, and the player is left as it was', async () => {
    await click(PLAIN);
    app.videoPlayer.loadSource.mockClear();
    await click(BROKEN);
    expect(toasts).toEqual([[expect.stringContaining('scriptPlayer.readFailed'), 'error']]);
    expect(app.videoPlayer.loadSource).not.toHaveBeenCalled();
    expect(app._currentVideoPath).toBe(PLAIN);
    expect(playing()).toEqual(PLAIN_ACTIONS.map((a) => a.at));
  });

  it('another click while the script is read wins: the slow read is dropped', async () => {
    const read = hold(SOLO);
    const first = app.library._playVideo(scriptItem(SOLO));
    await settle();
    await click(PLAIN);
    read.resolve();
    await first;
    await settle();
    expect(app.videoPlayer.loadSource).toHaveBeenCalledTimes(1);
    expect(app._currentVideoPath).toBe(PLAIN);
    expect(playing()).toEqual(PLAIN_ACTIONS.map((a) => a.at));
  });

  it('two script clicks: the later one plays', async () => {
    const read = hold(SOLO);
    const first = app.library._playVideo(scriptItem(SOLO));
    await settle();
    await click(OTHER);
    read.resolve();
    await first;
    await settle();
    expect(app.videoPlayer.loadSource).toHaveBeenCalledTimes(1);
    expect(app.videoPlayer.loadSource.mock.calls[0][1]).toBe('Other.funscript');
    expect(playing()).toEqual(OTHER_ACTIONS.map((a) => a.at));
  });

  it('with the player popped out: the script player bar (the pop-out cannot open this window\'s blob:)', async () => {
    app._playerWindowActive = true;
    await click(SOLO);
    expect(app._playScriptEntry).toHaveBeenCalledTimes(1);
    expect(app.videoPlayer.loadSource).not.toHaveBeenCalled();
  });

  it('Play all: the script item plays in the player, autoplays, and at its end the queue goes on to the next video', async () => {
    const item = (path, funscriptPath) => ({ name: path.split('\\').pop(), path, funscriptPath });
    app._playAll([item(PLAIN, PLAIN_MAIN), item(SOLO, SOLO), item(NEXT, NEXT_MAIN)]);
    video.fire('loadeddata');
    await settle();
    expect(app._currentVideoPath).toBe(PLAIN);
    app._playQueueItem(1);
    await settle();
    expect(app._playScriptEntry).not.toHaveBeenCalled();
    expect(video.src).toMatch(/^blob:/);
    expect(app._currentVideoPath).toBeNull();
    expect(playing()).toEqual(SOLO_ACTIONS.map((a) => a.at));
    expect(app._currentPlayContext).toMatchObject({ source: 'queue', index: 1 });
    video.play.mockClear();
    video.fire('loadeddata');
    expect(video.play).toHaveBeenCalled();                           // Play all autoplays it
    video.fire('ended');
    await settle();
    expect(app._playQueueIndex).toBe(2);
    expect(app._currentVideoPath).toBe(NEXT);
  });

  it('Play all: Next pressed while the script is read wins', async () => {
    const item = (path, funscriptPath) => ({ name: path.split('\\').pop(), path, funscriptPath });
    app._playAll([item(PLAIN, PLAIN_MAIN), item(SOLO, SOLO), item(NEXT, NEXT_MAIN)]);
    video.fire('loadeddata');
    await settle();
    const read = hold(SOLO);
    app._playQueueItem(1);
    await settle();
    app._playQueueItem(2);
    read.resolve();
    await settle();
    expect(app._currentVideoPath).toBe(NEXT);
    expect(video.src).toMatch(/^file:/);
  });

  it('Play all with the player shut (a playlist page): the script opens it', async () => {
    const item = (path, funscriptPath) => ({ name: path.split('\\').pop(), path, funscriptPath });
    app._playQueue = [item(SOLO, SOLO)];
    app._currentView = vi.fn(() => 'playlists');
    app._playQueueItem(0);
    await settle();
    expect(app._navigateTo).toHaveBeenCalledWith('player');
    expect(video.src).toMatch(/^blob:/);
  });
});
