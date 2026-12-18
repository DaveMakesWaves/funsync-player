// The player's audio tile (S033; Dave, 2026-11-26: "Show the audio tile
// instead"). An audio file played over a plain black screen: the title only
// showed while the controls were up. Now the player shows the library's
// audio tile (the title, the "Audio" chip) as a card over the black. It sits
// right after the <video> in the page, so the centre play button, the
// controls and every overlay stay above it, and it lets clicks through to the
// player. The main player (and the mini player, the same element) and the
// pop-out player use it.
//
// In the player the logo makes way for a live visualiser (Dave, 2026-12-10:
// "for audios instead of the logo can we have an audio visuliser that looks
// on theme with our thme colours"): audio-visualiser.js. Its style is picked
// by right-clicking the tile (Dave, 2026-12-15: "you should be able to change
// the audio visualiser style by right clicking on it"): loudness strip,
// spectrum, waveform or hypnosis spiral, the current one ticked. The spiral
// fills the whole card, the title at its foot. Where the audio cannot be
// tapped (no captureStream, no Web Audio) the logo stays and right-click does
// nothing. The library's thumbnails keep the logo: nothing plays there.
//
// The tile lets clicks through (pointer-events: none), so the right-click is
// heard on the player's wrapper and taken only when it lands on the card;
// left clicks still play and pause. The choice is a setting, but the pop-out
// has no settings store: the caller passes the style in and hears each change
// (`onStyleChange`), and `setPlayerAudioVisualiserStyle` applies a change
// made in the other window.
import { buildNoVideoTile } from './no-video-tile.js';
import { AudioVisualiser, VISUALISER_STYLES, normaliseVisualiserStyle } from './audio-visualiser.js';
import { openContextMenu } from './editor-context-menu.js';
import { t } from './i18n.js';

const SPIRAL_CLASS = 'library__thumb-novideo--spiral';

/**
 * Show the audio tile for `name` in the player's video wrapper, or remove it
 * (`name` null / empty).
 * @param {HTMLElement|null} wrapper the player's #video-wrapper
 * @param {string|null} name the file's name (its extension is dropped)
 * @param {{visualiserEnv?: object, style?: string, onStyleChange?: (style: string) => void}} [opts]
 *   `style`: the visualiser's style (the `player.audioVisualiser` setting);
 *   `onStyleChange`: told when the user picks another one from the menu
 * @returns {HTMLElement|null} the tile's host, when shown
 */
export function setPlayerAudioTile(wrapper, name, { visualiserEnv, style, onStyleChange } = {}) {
  if (!wrapper || typeof wrapper.querySelector !== 'function') return null;
  let host = wrapper.querySelector(':scope > .player__audio-tile');
  host?._visualiser?.destroy();
  if (host) host._visualiser = null;
  if (!name) {
    host?.remove();
    return null;
  }
  const video = wrapper.querySelector(':scope > video');
  if (!host) {
    host = wrapper.ownerDocument.createElement('div');
    host.className = 'player__audio-tile';
    if (video) video.after(host);
    else wrapper.prepend(host);
  }
  host._style = normaliseVisualiserStyle(style ?? host._style);
  host._onStyleChange = typeof onStyleChange === 'function' ? onStyleChange : null;
  const tile = buildNoVideoTile(String(name), { audio: true });
  host.replaceChildren(tile);
  attachVisualiser(host, tile, video, visualiserEnv);
  installMenu(wrapper);
  return host;
}

/**
 * The style changed in the other window (or the settings): applied to the
 * tile shown now, and kept for the next file. Nothing is reported back.
 * @param {HTMLElement|null} wrapper
 * @param {string} style
 */
export function setPlayerAudioVisualiserStyle(wrapper, style) {
  const host = wrapper?.querySelector?.(':scope > .player__audio-tile');
  if (!host) return;
  host._style = normaliseVisualiserStyle(style);
  applyStyle(host, host._style);
}

function applyStyle(host, style) {
  const tile = host.querySelector('.library__thumb-novideo');
  tile?.classList.toggle(SPIRAL_CLASS, style === 'spiral' && !!host._visualiser);
  host._visualiser?.setStyle(style);
}

function attachVisualiser(host, tile, video, env) {
  const logo = tile.querySelector('.library__thumb-novideo-logo');
  if (!video || !logo) return;
  const canvas = tile.ownerDocument.createElement('canvas');
  canvas.className = 'library__thumb-novideo-viz';
  canvas.setAttribute('aria-hidden', 'true');
  // the spiral fills the card, so the class goes on before the first draw reads the canvas's size
  if (host._style === 'spiral') tile.classList.add(SPIRAL_CLASS);
  logo.replaceWith(canvas);
  tile.classList.add('library__thumb-novideo--viz');
  const viz = new AudioVisualiser(video, canvas, env, { style: host._style });
  if (!viz.supported) { // the logo stays
    viz.destroy();
    canvas.replaceWith(logo);
    tile.classList.remove('library__thumb-novideo--viz', SPIRAL_CLASS);
    return;
  }
  viz.onUnsupported = () => {
    // the tap failed at play time: back to the logo
    if (canvas.isConnected) canvas.replaceWith(logo);
    tile.classList.remove('library__thumb-novideo--viz', SPIRAL_CLASS);
    viz.destroy();
    if (host._visualiser === viz) host._visualiser = null;
  };
  host._visualiser = viz;
}

/** The right-click on the card, heard once per wrapper. */
function installMenu(wrapper) {
  if (wrapper._audioTileMenu) return;
  wrapper._audioTileMenu = true;
  wrapper.addEventListener('contextmenu', (e) => {
    const host = wrapper.querySelector(':scope > .player__audio-tile');
    if (!host?._visualiser) return;
    const card = host.querySelector('.library__thumb-novideo');
    const r = card?.getBoundingClientRect?.();
    if (!r || !(e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom)) return;
    e.preventDefault();
    e.stopPropagation();
    openVisualiserMenu(host, e.clientX, e.clientY, wrapper.ownerDocument);
  });
}

function openVisualiserMenu(host, x, y, doc) {
  const current = host._style;
  openContextMenu({
    x,
    y,
    doc,
    ariaLabel: t('player.audioViz.menu'),
    items: [
      { heading: t('player.audioViz.menu') },
      ...VISUALISER_STYLES.map((s) => ({
        label: t(`player.audioViz.${s}`),
        checked: s === current,
        onSelect: () => {
          if (s === host._style) return;
          host._style = s;
          applyStyle(host, s);
          host._onStyleChange?.(s);
        },
      })),
    ],
  });
}
