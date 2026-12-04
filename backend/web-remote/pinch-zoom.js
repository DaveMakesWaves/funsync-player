// Pinch to zoom a normal video on the phone remote (TedBaxter, forum #475,
// 2026-12-02: "Is it possible to pinch & zoom when playing the video"; he
// plays through the phone remote in a browser, on an iPad and a touchscreen
// laptop). A VR video's Flat view has its own pinch (vr-flat.js); this is
// for every other video, with the phone's own controls (not the browser's
// player, where nothing of ours sits on the video).
//
// - Two fingers pinch: the picture zooms around the point between them
//   (1x to MAX_ZOOM), and moving both pans it.
// - Zoomed in, one finger drags the picture. A press that moves less than
//   DRAG_SLOP_PX is still a tap: the controls' tap and double-tap work as
//   before, zoomed or not. A two-finger touch is never a tap.
// - Pinching back to under SNAP_BACK puts it back as it was.
// - A browser on a computer: Ctrl + scroll or a touchpad pinch (which the
//   browser reports as a Ctrl + wheel) zooms around the pointer.
// - The picture never leaves its frame: the pan is kept inside it.
//
// Zoom is per video and kept nowhere: a new video opens as it is.

export const MAX_ZOOM = 4;
export const SNAP_BACK = 1.05;
export const DRAG_SLOP_PX = 8;
export const WRAP_ZOOMED_CLASS = 'player__video-wrap--zoomed';

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

/** The zoom after a pinch: fingers apart zoom in. 1x to MAX_ZOOM. */
export function zoomFromPinch(startZoom, startDist, dist) {
  if (!(startDist > 0) || !(dist > 0)) return startZoom;
  return clamp(startZoom * (dist / startDist), 1, MAX_ZOOM);
}

/**
 * The pan that keeps the picture's point under `startMid` (when the pinch
 * began) under `mid` now. Points are relative to the centre of the video's
 * own box; the picture is scaled around that centre, then moved by the pan.
 */
export function panKeepingPoint(startPan, startZoom, startMid, mid, zoom) {
  const cx = (startMid.x - startPan.x) / startZoom;
  const cy = (startMid.y - startPan.y) / startZoom;
  return { x: mid.x - zoom * cx, y: mid.y - zoom * cy };
}

/**
 * The pan kept inside the frame. The video's box is `w` x `h`; the picture in
 * it is `pw` x `ph` (letterboxed by `object-fit: contain`, centred; the box
 * itself when not given). Zoomed, the picture may move only as far as it
 * still covers the frame, so no black bar is ever dragged in; an axis where
 * it does not cover the frame yet stays centred.
 */
export function clampPan(pan, zoom, w, h, pw = w, ph = h) {
  const mx = Math.max(0, (zoom * (pw || 0) - (w || 0)) / 2);
  const my = Math.max(0, (zoom * (ph || 0) - (h || 0)) / 2);
  return { x: clamp(pan.x, -mx, mx) || 0, y: clamp(pan.y, -my, my) || 0 };
}

/** The picture's size inside a `w` x `h` box (`object-fit: contain`), or the box when unknown. */
export function pictureSize(videoWidth, videoHeight, w, h) {
  if (!(videoWidth > 0) || !(videoHeight > 0) || !(w > 0) || !(h > 0)) return { pw: w, ph: h };
  const s = Math.min(w / videoWidth, h / videoHeight);
  return { pw: videoWidth * s, ph: videoHeight * s };
}

/** The CSS transform for a zoom and pan; none at 1x. */
export function transformFor(zoom, pan) {
  if (!(zoom > 1)) return '';
  return `translate(${Math.round(pan.x * 10) / 10}px, ${Math.round(pan.y * 10) / 10}px) scale(${Math.round(zoom * 1000) / 1000})`;
}

export class PinchZoom {
  /**
   * @param {object} opts
   * @param {HTMLElement} opts.videoWrap  the player's wrap (gestures land here)
   * @param {HTMLVideoElement} opts.videoEl
   * @param {() => boolean} [opts.suspended]  true while something else owns the
   *   gestures (the Flat view): nothing is done, and the zoom goes back to 1x
   */
  constructor({ videoWrap, videoEl, suspended } = {}) {
    this.videoWrap = videoWrap;
    this.videoEl = videoEl;
    this._suspended = typeof suspended === 'function' ? suspended : () => false;
    this.zoom = 1;
    this.pan = { x: 0, y: 0 };
    this._pointers = new Map();
    this._gesture = null;
    this._unwire = this._wire();
  }

  /** Back to the video as it is. */
  reset() {
    this.zoom = 1;
    this.pan = { x: 0, y: 0 };
    this._apply();
  }

  destroy() {
    this._unwire?.();
    this._unwire = null;
    this.reset();
  }

  /** The video's own box (not its transform): size, and centre on screen. */
  _box() {
    const v = this.videoEl;
    const w = v.offsetWidth || v.clientWidth || this.videoWrap.clientWidth || 0;
    const h = v.offsetHeight || v.clientHeight || this.videoWrap.clientHeight || 0;
    const r = this.videoWrap.getBoundingClientRect();
    return { w, h, cx: r.left + (v.offsetLeft || 0) + w / 2, cy: r.top + (v.offsetTop || 0) + h / 2 };
  }

  _apply() {
    if (this.zoom < SNAP_BACK && !this._gesture) {
      this.zoom = 1;
      this.pan = { x: 0, y: 0 };
    }
    const { w, h } = this._box();
    const { pw, ph } = pictureSize(this.videoEl.videoWidth, this.videoEl.videoHeight, w, h);
    this.pan = clampPan(this.pan, this.zoom, w, h, pw, ph);
    this.videoEl.style.transform = transformFor(this.zoom, this.pan);
    this.videoWrap.classList.toggle(WRAP_ZOOMED_CLASS, this.zoom > 1);
  }

  _wire() {
    const wrap = this.videoWrap;
    const isControl = (t) => t && t !== this.videoEl && t !== wrap && !t.classList?.contains('pcx');
    const local = (p) => {
      const b = this._box();
      return { x: p.x - b.cx, y: p.y - b.cy };
    };

    const down = (e) => {
      if (this._suspended() || isControl(e.target)) return;
      this._pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      this._startGesture();
    };
    const move = (e) => {
      if (!this._pointers.has(e.pointerId) || !this._gesture) return;
      this._pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const g = this._gesture;
      const pts = [...this._pointers.values()];
      if (g.kind === 'pinch' && pts.length >= 2) {
        const mid = local(midpoint(pts[0], pts[1]));
        this.zoom = zoomFromPinch(g.zoom, g.dist, distance(pts[0], pts[1]));
        this.pan = panKeepingPoint(g.pan, g.zoom, g.mid, mid, this.zoom);
        this._apply();
        e.preventDefault();
      } else if (g.kind === 'drag' && pts.length === 1) {
        // At 1x a drag is the page's (a scroll), never ours.
        if (!(this.zoom > 1)) return;
        const dx = pts[0].x - g.x;
        const dy = pts[0].y - g.y;
        if (!g.moved && Math.hypot(dx, dy) < DRAG_SLOP_PX) return;
        g.moved = true;
        this.pan = { x: g.pan.x + dx, y: g.pan.y + dy };
        this._apply();
        e.preventDefault();
      }
    };
    const up = (e) => {
      if (!this._pointers.has(e.pointerId)) return;
      const notATap = !!this._gesture?.moved;
      this._pointers.delete(e.pointerId);
      // A pinch or a drag is not a tap: the controls' tap and double-tap
      // handlers on the wrap (bubble phase) never see its pointerup.
      if (notATap) e.stopImmediatePropagation();
      if (this._pointers.size === 0) {
        this._gesture = null;
        this._apply();          // a pinch that ended under SNAP_BACK goes back to 1x
      } else {
        this._startGesture(notATap);
      }
    };
    // Ctrl + scroll, or a touchpad pinch (a Ctrl + wheel to the page), on a computer.
    const wheel = (e) => {
      if (!e.ctrlKey || this._suspended()) return;
      e.preventDefault();       // ... and the browser does not zoom the page
      // One mouse-wheel notch (deltaY 100) is about 1.28x; a touchpad pinch
      // sends many small deltas, so it follows the fingers smoothly.
      const d = clamp(Number(e.deltaY) || 0, -25, 25);
      const zoom = clamp(this.zoom * Math.exp(-d * 0.01), 1, MAX_ZOOM);
      const at = local({ x: e.clientX, y: e.clientY });
      this.pan = panKeepingPoint(this.pan, this.zoom, at, at, zoom);
      this.zoom = zoom;
      this._apply();
    };
    // iOS Safari zooms the page on a pinch whatever the viewport says;
    // its own gesture events are the way to stop that on the video.
    const gesture = (e) => { if (!this._suspended()) e.preventDefault(); };
    // A window turned or made fullscreen: the frame changed, keep the pan
    // inside it. The phone has no player teardown (a new video builds a new
    // wrap), so a gone wrap takes its window listeners with it here.
    const relayout = () => {
      if (wrap.isConnected === false) { this._unwire?.(); this._unwire = null; return; }
      this._apply();
    };
    // The Flat view took over (its own pinch): back to 1x.
    const observer = typeof MutationObserver === 'function'
      ? new MutationObserver(() => { if (this._suspended() && (this.zoom > 1 || this._pointers.size)) { this._pointers.clear(); this._gesture = null; this.reset(); } })
      : null;

    wrap.addEventListener('pointerdown', down, true);
    wrap.addEventListener('pointermove', move, { capture: true, passive: false });
    wrap.addEventListener('pointerup', up, true);
    wrap.addEventListener('pointercancel', up, true);
    wrap.addEventListener('wheel', wheel, { passive: false });
    wrap.addEventListener('gesturestart', gesture, { passive: false });
    wrap.addEventListener('gesturechange', gesture, { passive: false });
    globalThis.addEventListener?.('resize', relayout);
    globalThis.document?.addEventListener?.('fullscreenchange', relayout);
    observer?.observe(wrap, { attributes: true, attributeFilter: ['class'] });
    return () => {
      wrap.removeEventListener('pointerdown', down, true);
      wrap.removeEventListener('pointermove', move, { capture: true });
      wrap.removeEventListener('pointerup', up, true);
      wrap.removeEventListener('pointercancel', up, true);
      wrap.removeEventListener('wheel', wheel);
      wrap.removeEventListener('gesturestart', gesture);
      wrap.removeEventListener('gesturechange', gesture);
      globalThis.removeEventListener?.('resize', relayout);
      globalThis.document?.removeEventListener?.('fullscreenchange', relayout);
      observer?.disconnect();
    };
  }

  /**
   * One finger: a drag (pans only when zoomed in). Two: a pinch, never a
   * tap. Restarted from where things are when a finger lands or lifts.
   */
  _startGesture(moved = false) {
    const pts = [...this._pointers.values()];
    if (pts.length >= 2) {
      const b = this._box();
      const m = midpoint(pts[0], pts[1]);
      this._gesture = {
        kind: 'pinch',
        zoom: this.zoom,
        pan: { ...this.pan },
        dist: distance(pts[0], pts[1]),
        mid: { x: m.x - b.cx, y: m.y - b.cy },
        moved: true,
      };
    } else if (pts.length === 1) {
      this._gesture = { kind: 'drag', x: pts[0].x, y: pts[0].y, pan: { ...this.pan }, moved };
    }
  }
}

function distance(a, b) { return Math.hypot(a.x - b.x, a.y - b.y); }
function midpoint(a, b) { return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }; }
