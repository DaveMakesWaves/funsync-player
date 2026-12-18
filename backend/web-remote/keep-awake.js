// Keep the phone's screen on while an audio file plays in the web remote (Dave, 2026-12-15: "i cant see the audio
// visuliser on web remote, i want it there so that the screen doesnt go off during playback").
//
// A phone turns its screen off on its own timer whatever the page draws: an animation alone does not stop it. Two
// things do:
//   1. the Screen Wake Lock API (navigator.wakeLock), where the browser allows it. It only does on a secure page
//      (https, or localhost), which the web remote on http://<the PC's LAN address>:5123 is not, so it is used when
//      it is there and otherwise left alone;
//   2. a playing video: phones keep the screen on while a video plays on the page. So a tiny looping silent video
//      (keep-awake.mp4: 64 px of black, 2 s, no audio track; the technique NoSleep.js made known) plays while the
//      audio does, inside the audio tile, out of sight. A video with no sound never takes the audio over.
// A video file plays on its own picture and needs none of this: it is used for audio files only.

/**
 * @param {object} o
 * @param {HTMLElement} o.host where the tiny video goes (the audio tile)
 * @param {Window} [o.win]
 * @param {Document} [o.doc]
 * @param {string} [o.src] the looping video's address (relative to the web remote)
 * @returns {{start: () => Promise<string>, stop: () => void, destroy: () => void, readonly mode: string}}
 *   `start` answers how the screen is being kept on: 'wakelock', 'video' or 'none'
 */
export function createKeepAwake({ host, win = window, doc = document, src = 'keep-awake.mp4' } = {}) {
  const nav = win?.navigator;
  const canLock = !!(win?.isSecureContext && nav?.wakeLock && typeof nav.wakeLock.request === 'function');
  let wanted = false;
  let sentinel = null;
  let video = null;
  let mode = 'none';

  async function lock() {
    try {
      const s = await nav.wakeLock.request('screen');
      if (!wanted) { s.release?.(); return false; }   // stopped while asking
      sentinel = s;
      s.addEventListener?.('release', () => { if (sentinel === s) sentinel = null; });
      return true;
    } catch {
      return false;   // refused (power saving, no user gesture yet): the video does it instead
    }
  }

  function theVideo() {
    if (video) return video;
    video = doc.createElement('video');
    video.className = 'player__keep-awake';
    video.muted = true;
    video.defaultMuted = true;
    video.setAttribute('muted', '');
    video.playsInline = true;
    video.setAttribute('playsinline', '');
    video.loop = true;
    video.preload = 'auto';
    video.setAttribute('aria-hidden', 'true');
    video.tabIndex = -1;
    video.src = src;
    host?.appendChild(video);
    return video;
  }

  async function start() {
    wanted = true;
    if (canLock && (sentinel || await lock())) { mode = 'wakelock'; return mode; }
    if (!wanted) return mode;
    try {
      await theVideo().play();
      mode = wanted ? 'video' : 'none';
    } catch {
      mode = 'none';   // the browser would not play it (no gesture yet): the next 'playing' tries again
    }
    if (!wanted) video?.pause?.();
    return mode;
  }

  function stop() {
    wanted = false;
    mode = 'none';
    try { sentinel?.release?.(); } catch { /* already gone */ }
    sentinel = null;
    try { video?.pause?.(); } catch { /* ignore */ }
  }

  // A wake lock is dropped whenever the page is hidden: take it again on the way back.
  const onVisible = () => { if (wanted && doc.visibilityState === 'visible') start(); };
  doc.addEventListener?.('visibilitychange', onVisible);

  function destroy() {
    stop();
    doc.removeEventListener?.('visibilitychange', onVisible);
    try { video?.removeAttribute?.('src'); video?.load?.(); } catch { /* ignore */ }
    video?.remove?.();
    video = null;
  }

  return { start, stop, destroy, get mode() { return mode; } };
}
