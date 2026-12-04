/**
 * @vitest-environment jsdom
 * jsdom: library.js imports i18n.js, which branches on `typeof window`, and
 * the cards are DOM (notes/CLAUDE.md "Test environments").
 */
// Forum #479 (Tasoga, 2026-12-03): "the video stutters or gets stuck loading
// when scrolling through the library while a video is playing". When the
// backend could not make a card's thumbnail (no ffmpeg in the v0.11.0 Windows
// release), the library loaded the video in a hidden <video> to grab a frame,
// up to four at a time, beside the playing video; and those frames were never
// kept, so every launch did it again. Measured in the sandbox app: 134
// dropped frames and 8 stalls in 17.7 s, against 19 and 1.
//
// Now: no fallback grab while a video plays (inline or in the pop-out); the
// card waits, still, and is asked again when playback stops; a grabbed frame
// is handed to main to keep on disk. The pop-out's playback also gates the
// hover previews, which it never did.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';

const { _setBundlesForTests } = await import('../../renderer/js/i18n.js');
const { Library } = await import('../../renderer/components/library.js');
const { createFallbackGate } = await import('../../renderer/js/thumb-fallback-gate.js');
const { liftAppClass } = await import('./helpers/app-methods.js');

const EN = JSON.parse(fs.readFileSync('renderer/locales/en.json', 'utf8'));
const FRAME = { dataUrl: 'data:image/jpeg;base64,/9j/2Q==', duration: 61 };

let api;
let n = 0;
beforeEach(() => {
  _setBundlesForTests('en', EN, EN);
  api = {
    // The backend cannot make it (Tasoga: "ffprobe not found"); main has none kept.
    generateSingleThumbnail: vi.fn(async () => null),
    readCustomThumbnail: vi.fn(async () => null),
    saveFallbackThumbnail: vi.fn(async () => true),
  };
  window.funsync = api;
});
afterEach(() => { delete window.funsync; document.body.innerHTML = ''; });

/** A real Library (prototype methods intact) without its constructor, with one card. */
function makeLibrary({ playing = false } = {}) {
  const path = `C:\\Lib\\clip-${++n}.mp4`;
  const lib = Object.assign(Object.create(Library.prototype), {
    _settings: { get: () => ({}) },
    _videos: [{ path }],
    _videosByPath: new Map([[path, { path }]]),
    _durationCache: new Map(),
    _isVideoPlaying: playing,
    _deferredThumbs: new Set(),
    _captureVideoFrameViaVideoElement: vi.fn(async () => FRAME),
    _lazyLoadVisibleThumbnails: vi.fn(),
    _stopPreview: vi.fn(),
  });
  lib._fallbackGate = createFallbackGate({ isPlaying: () => lib._isVideoPlaying === true });
  const container = document.createElement('div');
  container.innerHTML = '<div class="library__grid"><div class="library__card"><div class="library__card-thumbnail"><div class="library__card-placeholder"></div></div></div></div>';
  document.body.appendChild(container);
  lib._container = container;
  const card = container.querySelector('.library__card');
  card.dataset.videoPath = path;
  card.dataset.loaded = 'pending';
  return { lib, card, path };
}

describe('the hidden-<video> fallback waits while a video plays (#479)', () => {
  it('playing: no grab, the card keeps a still placeholder and is remembered', async () => {
    const { lib, card, path } = makeLibrary({ playing: true });
    await lib._loadThumbnail(card, path);
    expect(api.generateSingleThumbnail).toHaveBeenCalledTimes(1); // the backend is still asked
    expect(lib._captureVideoFrameViaVideoElement).not.toHaveBeenCalled();
    expect(card.dataset.loaded).toBe('deferred');
    expect(card.querySelector('img')).toBeNull();
    expect(lib._deferredThumbs.has(path)).toBe(true);
    expect(api.saveFallbackThumbnail).not.toHaveBeenCalled();
  });

  it('not playing: the grab runs, the card shows it, and main is asked to keep it', async () => {
    const { lib, card, path } = makeLibrary({ playing: false });
    await lib._loadThumbnail(card, path);
    expect(lib._captureVideoFrameViaVideoElement).toHaveBeenCalledTimes(1);
    expect(card.dataset.loaded).toBe('true');
    expect(card.querySelector('img').getAttribute('src')).toBe(FRAME.dataUrl);
    expect(api.saveFallbackThumbnail).toHaveBeenCalledWith(path, { seekPct: 0.1, width: 320, exact: false }, FRAME.dataUrl, 61);
  });

  it('a frame main kept from an earlier launch is used, with no <video> load', async () => {
    const { lib, card, path } = makeLibrary({ playing: true });
    api.generateSingleThumbnail.mockResolvedValueOnce({ dataUrl: FRAME.dataUrl, duration: 61, fallback: true });
    await lib._loadThumbnail(card, path);
    expect(lib._captureVideoFrameViaVideoElement).not.toHaveBeenCalled();
    expect(card.dataset.loaded).toBe('true');
  });

  it('when playback stops, the deferred cards are queued again and then get their frame', async () => {
    const { lib, card, path } = makeLibrary({ playing: true });
    await lib._loadThumbnail(card, path);
    expect(card.dataset.loaded).toBe('deferred');

    lib.setVideoPlaying(false);
    expect(card.dataset.loaded).toBe('');
    expect(lib._lazyLoadVisibleThumbnails).toHaveBeenCalledWith(lib._container.querySelector('.library__grid'));
    expect(lib._deferredThumbs.size).toBe(0);
    // What the re-queue then does for that card:
    await lib._loadThumbnail(card, path);
    expect(card.dataset.loaded).toBe('true');
  });

  it('starting playback stops a running hover preview and defers waiting grabs', () => {
    const { lib } = makeLibrary({ playing: false });
    const spy = vi.spyOn(lib._fallbackGate, 'deferWaiting');
    lib.setVideoPlaying(true);
    expect(lib._stopPreview).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledTimes(1);
    lib.setVideoPlaying(true); // no transition: nothing again
    expect(lib._stopPreview).toHaveBeenCalledTimes(1);
    expect(lib._lazyLoadVisibleThumbnails).not.toHaveBeenCalled();
  });

  it('a hover preview never starts while a video plays', () => {
    const { lib, path } = makeLibrary({ playing: false });
    lib._ensurePreviewVideo = vi.fn();
    lib.setVideoPlaying(true);
    lib._startPreview(document.createElement('div'), path);
    expect(lib._ensurePreviewVideo).not.toHaveBeenCalled();
  });
});

describe('the pop-out\'s playback reaches the library (#479)', () => {
  const Lifted = liftAppClass(['_syncLibraryPlaying'], {});
  function app({ inlinePaused = true, inlineEnded = false, popoutActive = false, proxy = null } = {}) {
    const a = new Lifted();
    a.library = { setVideoPlaying: vi.fn() };
    a.videoPlayer = { video: { paused: inlinePaused, ended: inlineEnded } };
    a._playerWindowActive = popoutActive;
    a._playerWinProxy = proxy;
    a._syncLibraryPlaying();
    return a.library.setVideoPlaying.mock.calls.at(-1)[0];
  }

  it('the inline player playing counts', () => {
    expect(app({ inlinePaused: false })).toBe(true);
    expect(app({ inlinePaused: true })).toBe(false);
  });

  it('a video playing in the pop-out counts, though the inline <video> is paused', () => {
    expect(app({ popoutActive: true, proxy: { sourcePaused: false, paused: false } })).toBe(true);
  });

  it('a stall in the pop-out still counts as playing; a pause does not', () => {
    expect(app({ popoutActive: true, proxy: { sourcePaused: false, paused: true } })).toBe(true);
    expect(app({ popoutActive: true, proxy: { sourcePaused: true, paused: true } })).toBe(false);
  });

  it('a closed pop-out\'s proxy is ignored', () => {
    expect(app({ popoutActive: false, proxy: { sourcePaused: false, paused: false } })).toBe(false);
  });
});
