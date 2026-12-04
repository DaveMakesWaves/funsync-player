/**
 * @vitest-environment jsdom
 *
 * Pinch to zoom a normal video on the phone remote (TedBaxter, forum #475,
 * 2026-12-02). The real PinchZoom on a wrap like the player's, with the
 * controls' own tap handler (app.js: pointerup, bubble phase) counting taps.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs';
import {
  PinchZoom, zoomFromPinch, panKeepingPoint, clampPan, pictureSize, transformFor,
  MAX_ZOOM, DRAG_SLOP_PX, WRAP_ZOOMED_CLASS,
} from '../../backend/web-remote/pinch-zoom.js';

describe('the numbers', () => {
  it('fingers apart zoom in, together zoom out, between 1x and MAX_ZOOM', () => {
    expect(zoomFromPinch(1, 100, 200)).toBe(2);
    expect(zoomFromPinch(2, 200, 100)).toBe(1);
    expect(zoomFromPinch(1, 100, 50)).toBe(1);
    expect(zoomFromPinch(1, 100, 1000)).toBe(MAX_ZOOM);
    expect(zoomFromPinch(1.5, 0, 100)).toBe(1.5);
  });

  it('the point between the fingers stays under them', () => {
    // At 1x, fingers centred 100 px right of the middle; zoom to 2x there.
    const pan = panKeepingPoint({ x: 0, y: 0 }, 1, { x: 100, y: 0 }, { x: 100, y: 0 }, 2);
    expect(pan).toEqual({ x: -100, y: 0 });
    // That picture point (100 px right at 1x) is at pan + 2 * 100 = 100: still under the fingers.
    expect(pan.x + 2 * 100).toBe(100);
  });

  it('the picture never leaves its frame', () => {
    expect(clampPan({ x: 500, y: -500 }, 2, 400, 200)).toEqual({ x: 200, y: -100 });
    expect(clampPan({ x: 50, y: 20 }, 1, 400, 200)).toEqual({ x: 0, y: 0 });
  });

  it('a letterboxed picture (fullscreen, contain) never drags a black bar in', () => {
    // A 16:9 video in a 4:3 frame: the picture is 800 x 450 in an 800 x 600 box.
    expect(pictureSize(1920, 1080, 800, 600)).toEqual({ pw: 800, ph: 450 });
    // At 2x the picture is 1600 x 900: 400 px of slack each side across, 150 down.
    expect(clampPan({ x: 1000, y: 1000 }, 2, 800, 600, 800, 450)).toEqual({ x: 400, y: 150 });
    // At 1.2x it is 540 high, still inside the 600 px frame: kept centred that way.
    expect(clampPan({ x: 0, y: 80 }, 1.2, 800, 600, 800, 450)).toEqual({ x: 0, y: 0 });
    // Size unknown (not loaded yet): the box.
    expect(pictureSize(0, 0, 800, 600)).toEqual({ pw: 800, ph: 600 });
  });

  it('no transform at 1x', () => {
    expect(transformFor(1, { x: 0, y: 0 })).toBe('');
    expect(transformFor(2, { x: -100, y: 5 })).toBe('translate(-100px, 5px) scale(2)');
  });
});

describe('PinchZoom on the player', () => {
  let wrap, video, overlay, taps, zoom;
  function pointer(type, target, id, x, y) {
    const e = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y });
    Object.defineProperty(e, 'pointerId', { value: id });
    target.dispatchEvent(e);
    return e;
  }

  beforeEach(() => {
    document.body.innerHTML = '';
    taps = 0;
    wrap = document.createElement('div');
    wrap.className = 'player__video-wrap';
    video = document.createElement('video');
    overlay = document.createElement('div');
    overlay.className = 'pcx';
    const button = document.createElement('button');
    button.className = 'pcx__btn';
    overlay.appendChild(button);
    wrap.append(video, overlay);
    document.body.appendChild(wrap);
    // A 400 x 200 video at the top left of the page: its centre is (200, 100).
    for (const [k, v] of Object.entries({ offsetWidth: 400, offsetHeight: 200, offsetLeft: 0, offsetTop: 0 })) {
      Object.defineProperty(video, k, { value: v, configurable: true });
    }
    wrap.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 200, right: 400, bottom: 200 });
    wrap.addEventListener('pointerup', () => { taps++; });
    zoom = new PinchZoom({ videoWrap: wrap, videoEl: video, suspended: () => wrap.classList.contains('player__video-wrap--flat') });
  });

  const pinchOut = () => {
    pointer('pointerdown', overlay, 1, 150, 100);
    pointer('pointerdown', overlay, 2, 250, 100);   // 100 px apart, around the centre
    pointer('pointermove', overlay, 2, 350, 100);   // 200 px apart
    pointer('pointermove', overlay, 1, 50, 100);    // 300 px apart
  };

  it('two fingers apart zoom the video in, and the pinch is not a tap', () => {
    pinchOut();
    expect(zoom.zoom).toBe(3);
    expect(video.style.transform).toMatch(/scale\(3\)/);
    expect(wrap.classList.contains(WRAP_ZOOMED_CLASS)).toBe(true);
    pointer('pointerup', overlay, 2, 350, 100);
    pointer('pointerup', overlay, 1, 50, 100);
    expect(taps).toBe(0);
    expect(zoom.zoom).toBe(3);
  });

  it('an off-centre pinch zooms around the point between the fingers', () => {
    pointer('pointerdown', overlay, 1, 250, 100);
    pointer('pointerdown', overlay, 2, 350, 100);   // midpoint 300: 100 px right of the centre
    pointer('pointermove', overlay, 2, 450, 100);   // 200 px apart, midpoint 350
    pointer('pointermove', overlay, 1, 150, 100);   // 300 px apart, midpoint 300 again
    expect(zoom.zoom).toBe(3);
    // The picture point 100 px right of the centre stays under x = 300: pan = 100 - 3 * 100.
    expect(zoom.pan).toEqual({ x: -200, y: 0 });
  });

  it('a two-finger touch that does not move is not a tap (it would read as a double-tap seek)', () => {
    pointer('pointerdown', overlay, 1, 150, 100);
    pointer('pointerdown', overlay, 2, 250, 100);
    pointer('pointerup', overlay, 2, 250, 100);
    pointer('pointerup', overlay, 1, 150, 100);
    expect(taps).toBe(0);
    expect(zoom.zoom).toBe(1);
  });

  it('zoomed in, one finger drags the picture, inside its frame, and that is not a tap', () => {
    pinchOut();
    pointer('pointerup', overlay, 2, 350, 100);
    pointer('pointerup', overlay, 1, 50, 100);
    pointer('pointerdown', video, 3, 200, 100);
    pointer('pointermove', video, 3, 260, 120);
    expect(zoom.pan).toEqual({ x: 60, y: 20 });
    pointer('pointermove', video, 3, 2000, 2000);    // far past the edge
    expect(zoom.pan).toEqual({ x: 400, y: 200 });    // (3 - 1) * 400 / 2, (3 - 1) * 200 / 2
    pointer('pointerup', video, 3, 2000, 2000);
    expect(taps).toBe(0);
  });

  it('a pillarboxed video (4:3 in the 2:1 frame) pans only as far as its picture covers the frame', () => {
    Object.defineProperty(video, 'videoWidth', { value: 800, configurable: true });
    Object.defineProperty(video, 'videoHeight', { value: 600, configurable: true });
    pinchOut();                                      // 3x: the picture is 800 x 600 in the 400 x 200 box
    pointer('pointerup', overlay, 2, 350, 100);
    pointer('pointerup', overlay, 1, 50, 100);
    pointer('pointerdown', video, 3, 200, 100);
    pointer('pointermove', video, 3, 2000, 2000);
    expect(zoom.pan.x).toBeCloseTo(200, 6);          // (3 * 266.7 - 400) / 2
    expect(zoom.pan.y).toBe(200);                    // (3 * 200 - 200) / 2
    pointer('pointerup', video, 3, 2000, 2000);
  });

  it('zoomed in, a tap that hardly moves is still a tap: the controls and double-tap work', () => {
    pinchOut();
    pointer('pointerup', overlay, 2, 350, 100);
    pointer('pointerup', overlay, 1, 50, 100);
    const before = { ...zoom.pan };
    pointer('pointerdown', video, 3, 200, 100);
    pointer('pointermove', video, 3, 200 + DRAG_SLOP_PX - 3, 100);
    pointer('pointerup', video, 3, 200 + DRAG_SLOP_PX - 3, 100);
    expect(taps).toBe(1);
    expect(zoom.pan).toEqual(before);
  });

  it('at 1x a one-finger drag is left alone (the page scrolls), and a tap is a tap', () => {
    pointer('pointerdown', video, 1, 200, 100);
    const move = pointer('pointermove', video, 1, 200, 160);
    pointer('pointerup', video, 1, 200, 160);
    expect(move.defaultPrevented).toBe(false);
    expect(video.style.transform).toBe('');
    expect(taps).toBe(1);
  });

  it('pinching back in goes back to the video as it was', () => {
    pinchOut();
    pointer('pointermove', overlay, 1, 248, 100);    // nearly together again
    pointer('pointerup', overlay, 2, 350, 100);
    pointer('pointerup', overlay, 1, 248, 100);
    expect(zoom.zoom).toBe(1);
    expect(video.style.transform).toBe('');
    expect(wrap.classList.contains(WRAP_ZOOMED_CLASS)).toBe(false);
  });

  it('a pinch that starts on a control (the seek bar, a button) is the control\'s', () => {
    const btn = overlay.querySelector('.pcx__btn');
    pointer('pointerdown', btn, 1, 150, 100);
    pointer('pointerdown', btn, 2, 250, 100);
    pointer('pointermove', btn, 2, 350, 100);
    expect(zoom.zoom).toBe(1);
  });

  it('Ctrl + scroll (or a touchpad pinch) in a computer\'s browser zooms, and the page does not', () => {
    const e = new WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey: true, deltaY: -50, clientX: 200, clientY: 100 });
    video.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
    expect(zoom.zoom).toBeCloseTo(Math.exp(0.25), 6);  // one notch: about 1.28x
    const plain = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: -50 });
    video.dispatchEvent(plain);
    expect(plain.defaultPrevented).toBe(false);
  });

  it('the Flat view takes over: back to 1x, and its pinch is left to it', async () => {
    pinchOut();
    pointer('pointerup', overlay, 2, 350, 100);
    pointer('pointerup', overlay, 1, 50, 100);
    wrap.classList.add('player__video-wrap--flat');
    await new Promise((r) => setTimeout(r, 0));      // the class observer
    expect(zoom.zoom).toBe(1);
    expect(video.style.transform).toBe('');
    pinchOut();
    expect(zoom.zoom).toBe(1);
  });

  it('the phone player makes one for its own controls; the CSS lets no pinch reach the page', () => {
    const app = fs.readFileSync('backend/web-remote/app.js', 'utf8');
    expect(app).toMatch(/new PinchZoom\(\{ videoWrap, videoEl, suspended: \(\) => videoWrap\.classList\.contains\('player__video-wrap--flat'\) \}\)/);
    const css = fs.readFileSync('backend/web-remote/style.css', 'utf8');
    expect(css).toMatch(/\.player__video-wrap \{\s*touch-action: pan-x pan-y;/);
    expect(css).toMatch(/\.player__video-wrap--zoomed,\s*\.player__video-wrap--flat,\s*\.player__video-wrap--fs,\s*\.player__video-wrap:fullscreen \{\s*touch-action: none;/);
  });
});
