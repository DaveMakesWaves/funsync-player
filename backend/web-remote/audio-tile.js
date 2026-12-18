// The audio tile on the phone's player (Dave, 2026-12-15: "i cant see the audio visuliser on web remote, i want it
// there so that the screen doesnt go off during playback").
//
// An audio file played in the web remote showed a black 16:9 box, and the phone's screen went off part way through.
// Now it shows the desktop's own visualiser (audio-visualiser.js, a byte copy of renderer/js/audio-visualiser.js:
// change one, change both; a test holds them equal) over the video box, and keep-awake.js holds the screen on while it
// plays. The style button in the control bar steps through the desktop's four styles (loudness strip, spectrum,
// waveform, hypnosis spiral), remembered on the phone. Where the phone cannot read the audio (an iPhone: no
// captureStream on a media element) only the spiral can move, so it is the spiral and the button stays hidden.
//
// With the browser's own controls chosen, nothing is laid over the video (it would hide those controls): the screen
// is still kept on, the picture stays black.
import { AudioVisualiser, VISUALISER_STYLES, normaliseVisualiserStyle } from './audio-visualiser.js';
import { createKeepAwake } from './keep-awake.js';
import { svgIcon } from './icons.js';
import { t } from './i18n.js';

/** The desktop's list (renderer/js/video-load-check.js AUDIO_EXTENSIONS). */
const AUDIO_EXTENSIONS = new Set(['mp3', 'wav', 'ogg', 'oga', 'flac', 'm4a', 'aac', 'opus', 'wma']);
export const VIZ_STYLE_KEY = 'funsync.remote.audioViz';

/** An audio file, by its extension. */
export function isAudioName(path) {
  const m = /\.([a-z0-9]+)$/i.exec(String(path || ''));
  return !!m && AUDIO_EXTENSIONS.has(m[1].toLowerCase());
}

function readStyle(storage) {
  try { return normaliseVisualiserStyle(storage?.getItem(VIZ_STYLE_KEY)); } catch { return 'strip'; }
}

/**
 * Put the visualiser over the video box and keep the screen on while it plays.
 * @param {HTMLElement} videoWrap `.player__video-wrap`
 * @param {HTMLMediaElement} videoEl
 * @param {{overlay?: boolean, storage?: Storage, env?: object, win?: Window, doc?: Document}} [o]
 *   `overlay` false: the browser's own controls are on, so only keep the screen on
 * @returns {{tile: HTMLElement|null, viz: AudioVisualiser|null, keepAwake: object, style: string,
 *   setStyle: (s: string) => void, nextStyle: () => string, canChoose: boolean, destroy: () => void}}
 */
export function attachAudioTile(videoWrap, videoEl, { overlay = true, storage, env, win = window, doc = document } = {}) {
  const store = storage !== undefined ? storage : (() => { try { return win.localStorage; } catch { return null; } })();
  let tile = null;
  let viz = null;
  let style = readStyle(store);
  if (overlay) {
    tile = doc.createElement('div');
    tile.className = 'player__audio-tile';
    const canvas = doc.createElement('canvas');
    canvas.className = 'player__audio-viz';
    canvas.setAttribute('aria-hidden', 'true');
    tile.appendChild(canvas);
    videoEl.after(tile);
    viz = new AudioVisualiser(videoEl, canvas, env, { style, allowUntapped: true });
    if (!viz.canTap) { style = 'spiral'; viz.setStyle('spiral'); }
    tile.classList.toggle('player__audio-tile--spiral', style === 'spiral');
  }
  const keepAwake = createKeepAwake({ host: tile || videoWrap, win, doc });

  const onPlaying = () => { keepAwake.start(); };
  const onStop = () => { keepAwake.stop(); };
  videoEl.addEventListener('playing', onPlaying);
  videoEl.addEventListener('pause', onStop);
  videoEl.addEventListener('ended', onStop);
  videoEl.addEventListener('emptied', onStop);

  // The player view is replaced wholesale when the phone moves on (render() rewrites the page): let go then.
  const watch = win.setInterval?.(() => { if (!videoEl.isConnected) api.destroy(); }, 3000);

  const api = {
    tile,
    viz,
    keepAwake,
    get style() { return style; },
    /** Only with the audio readable: otherwise the spiral is the one that moves. */
    get canChoose() { return !!viz?.canTap; },
    setStyle(s) {
      if (!viz) return;
      style = viz.canTap ? normaliseVisualiserStyle(s) : 'spiral';
      viz.setStyle(style);
      tile.classList.toggle('player__audio-tile--spiral', style === 'spiral');
      try { store?.setItem(VIZ_STYLE_KEY, style); } catch { /* private mode: not remembered */ }
    },
    nextStyle() {
      const i = VISUALISER_STYLES.indexOf(style);
      api.setStyle(VISUALISER_STYLES[(i + 1) % VISUALISER_STYLES.length]);
      return style;
    },
    destroy() {
      win.clearInterval?.(watch);
      videoEl.removeEventListener('playing', onPlaying);
      videoEl.removeEventListener('pause', onStop);
      videoEl.removeEventListener('ended', onStop);
      videoEl.removeEventListener('emptied', onStop);
      keepAwake.destroy();
      viz?.destroy();
    },
  };
  // already playing when attached
  if (!videoEl.paused && !videoEl.ended) onPlaying();
  return api;
}

/**
 * The control bar's style button: each press steps to the next style; its label names the one showing. Hidden where
 * only the spiral can move.
 * @param {{style: string, canChoose: boolean, nextStyle: () => string}} ctl from attachAudioTile
 */
export function buildAudioVizButton(ctl, doc = document) {
  const btn = doc.createElement('button');
  btn.type = 'button';
  btn.className = 'pcx__btn pcx__btn--viz';
  btn.appendChild(svgIcon('audioWaveform', 20));
  const paint = () => {
    const label = `${t('player.audioViz.menu')}: ${t(`player.audioViz.${ctl.style}`)}`;
    btn.setAttribute('aria-label', label);
    btn.title = label;
  };
  btn.hidden = !ctl.canChoose;
  btn.addEventListener('click', (e) => {
    e.stopPropagation();          // the tap is the button's, not the overlay's show / hide
    ctl.nextStyle();
    paint();
  });
  paint();
  return btn;
}
