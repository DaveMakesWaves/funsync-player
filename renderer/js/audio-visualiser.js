// The audio visualiser in the player's audio tile (Dave, 2026-12-10: "for audios instead of the logo can we have an
// audio visuliser that looks on theme with our thme colours").
//
// Four styles, picked by right-clicking the tile (Dave, 2026-12-15: "you should be able to change the audio
// visualiser style by right clicking on it ... i want one of the options to be a hypnosis spinner similar to the
// player on shibbydex but still on theme for funsync"); the choice is the `player.audioVisualiser` setting:
//   - 'strip' (the default): a loudness strip (Dave, 2026-12-11, picked from three renders after the first look,
//     mirrored bars, was "too symmetrical"): the last 10 seconds of loudness as thin columns standing on the bottom
//     edge, scrolling right to left, the newest at the right, older ones fading toward the left. Pauses in the sound
//     show as gaps; paused, the strip sinks to its resting line.
//   - 'spectrum': bars rising from the bottom, bass on the left, treble on the right, a thin peak cap falling slowly
//     above each (the other 2026-12-11 renders, now offered as choices).
//   - 'wave': the sound wave itself, one line across the middle, its size kept steady through loud and quiet talk.
//   - 'spiral': a hypnosis spiral filling the tile: a logarithmic spiral turning at a steady pace so its bands fall
//     inward, the edges fading into the card, a still centre point that breathes 6 times a minute; paused, it slows
//     to a stop. Two arms in the accent on the tile's own background. Why it looks like this, and its
//     photosensitivity limits: the "hypnosis spiral" section below.
// All flat, in the theme's --accent, the library heat strip's look (no glow: notes, "no glow, use the app's own
// visuals").
//
// It TAPS the audio, it never reroutes it: `video.captureStream()` gives a copy of the element's audio, which goes to
// an AnalyserNode and nowhere else. createMediaElementSource() would send every video's sound through Web Audio for
// good (one source per element, no way back), adding output latency to the audio the device scripts sync to.
// Checked in Electron with the app's webPreferences (2026-12-10): a file:// mp3 is readable (not tainted), the
// element keeps playing at its own volume, and a stream captured BEFORE the file loads stays silent, so the tap is
// made on 'playing' for each file.
//
// Only draws while it can be seen: paused (after the picture settles), a hidden page or a hidden player (the pop-out
// playing instead) stop the frame loop. prefers-reduced-motion: about 10 updates a second, and the spiral stands still.

/** The styles, in the menu's order. */
export const VISUALISER_STYLES = Object.freeze(['strip', 'spectrum', 'wave', 'spiral']);
export const DEFAULT_VISUALISER_STYLE = 'strip';
/** A saved or sent style, or the default for anything else. */
export function normaliseVisualiserStyle(style) {
  return VISUALISER_STYLES.includes(style) ? style : DEFAULT_VISUALISER_STYLE;
}

/** Seconds of sound the strip shows. */
export const STRIP_SECONDS = 10;

/**
 * Loudness of a float time-domain block as 0..1: its RMS in dB, -48..0 dBFS mapped to 0..1 (speech and music sit in
 * the upper half; silence and hiss stay near 0).
 * @param {ArrayLike<number>} samples
 * @returns {number}
 */
export function loudness01(samples) {
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  const rms = Math.sqrt(sum / Math.max(1, samples.length));
  if (!(rms > 0)) return 0;
  const db = 20 * Math.log10(rms);
  return Math.max(0, Math.min(1, (db + 48) / 48));
}

/**
 * The strip's memory: one value per column (the loudest moment of that column's slice of time), the column being
 * filled kept apart so the strip can scroll smoothly between whole columns.
 */
export class LoudnessHistory {
  /** @param {number} columns @param {number} [seconds] */
  constructor(columns, seconds = STRIP_SECONDS) {
    this.resize(columns, seconds);
  }

  /** A new column count (the canvas changed size): keeps the newest columns. */
  resize(columns, seconds = this.seconds ?? STRIP_SECONDS) {
    const n = Math.max(1, Math.floor(columns));
    const old = this.cols;
    this.seconds = seconds;
    this.slotMs = (seconds * 1000) / n;
    this.cols = new Float32Array(n);
    if (old) this.cols.set(old.subarray(Math.max(0, old.length - n)), Math.max(0, n - old.length));
    this.current = 0;     // the column being filled (the right edge)
    this.elapsed = 0;     // ms into it
  }

  /** `dtMs` of playback whose loudness was `level` (0..1). */
  push(level, dtMs) {
    this.current = Math.max(this.current, level);
    this.elapsed += dtMs;
    while (this.elapsed >= this.slotMs) {
      this.cols.copyWithin(0, 1);
      this.cols[this.cols.length - 1] = this.current;
      this.current = level;
      this.elapsed -= this.slotMs;
    }
  }

  /** Paused: sink toward the resting line instead of freezing mid-shout. */
  decay(dtMs, perSecond = 1.5) {
    const k = Math.max(0, 1 - perSecond * (dtMs / 1000));
    for (let i = 0; i < this.cols.length; i++) this.cols[i] *= k;
    this.current *= k;
  }

  /** The loudest value it holds (0 = at rest). */
  max() {
    let m = this.current;
    for (let i = 0; i < this.cols.length; i++) if (this.cols[i] > m) m = this.cols[i];
    return m;
  }
}

/** Column width and gap in canvas pixels, and how many columns fit. */
export function stripLayout(widthPx, dpr = 1) {
  const colW = Math.max(1, Math.round(3 * dpr));
  const gap = Math.max(1, Math.round(1 * dpr));
  return { colW, gap, columns: Math.max(20, Math.floor(widthPx / (colW + gap))) };
}

/**
 * Draw the strip: columns standing on the bottom edge, the newest at the right, older ones fainter. Each column keeps
 * a thin resting line, so silence reads as a baseline, not as nothing.
 * @param {CanvasRenderingContext2D} g
 * @param {LoudnessHistory} hist
 * @param {{width: number, height: number, colour: string, dpr?: number, colW: number, gap: number}} o canvas pixels
 */
export function drawStrip(g, hist, { width, height, colour, dpr = 1, colW, gap }) {
  g.clearRect(0, 0, width, height);
  const step = colW + gap;
  const n = hist.cols.length;
  const rest = Math.max(1, Math.round(2 * dpr));
  const room = height - Math.round(2 * dpr);
  // Smooth scroll: everything moves left by how far the live column has filled.
  const shift = (hist.elapsed / hist.slotMs) * step;
  g.fillStyle = colour;
  const draw = (lv, x, age) => {
    if (x + colW < 0 || x > width) return;
    g.globalAlpha = 0.28 + 0.72 * (1 - age);
    const h = Math.max(rest, Math.pow(Math.max(0, Math.min(1, lv)), 1.15) * room);
    g.fillRect(Math.round(x), height - h, colW, h);
  };
  for (let i = 0; i < n; i++) draw(hist.cols[i], width - colW - (n - i) * step - shift, (n - i) / n);
  draw(hist.current, width - colW - shift, 0);
  g.globalAlpha = 1;
}

// ---------- spectrum ----------

/** How many bars a canvas this wide (CSS pixels) gets. */
export function spectrumBandsForWidth(cssWidth) {
  return Math.max(24, Math.min(64, Math.round(cssWidth / 9)));
}

/**
 * The analyser bins each bar covers, spaced evenly in pitch (log frequency) from `loHz` to `hiHz`; every bar gets at
 * least one bin of its own.
 * @returns {Array<[number, number]>} [first bin, end bin) per bar, lowest first
 */
export function bandEdges(n, sampleRate, fftSize, loHz = 40, hiHz = 10000) {
  const hzPerBin = sampleRate / fftSize;
  const maxBin = Math.floor(fftSize / 2);
  const edges = [];
  let prev = Math.max(1, Math.floor(loHz / hzPerBin));
  for (let b = 0; b < n; b++) {
    const f = loHz * Math.pow(hiHz / loHz, (b + 1) / n);
    const end = Math.min(maxBin, Math.max(prev + 1, Math.round(f / hzPerBin)));
    edges.push([prev, end]);
    prev = end;
  }
  return edges;
}

/**
 * Bar levels 0..1 from getByteFrequencyData, with a treble tilt (+2.5 dB per octave above 250 Hz, as analysers do)
 * so a voice's upper bands still move instead of lying flat on the right third.
 * @param {Uint8Array} bytes dB-scaled, 255 = maxDecibels
 * @param {Array<[number, number]>} edges
 * @param {number} hzPerBin
 */
export function spectrumLevels(bytes, edges, hzPerBin) {
  const out = new Float32Array(edges.length);
  const perDb = 255 / 70; // the analyser's default -100..-30 dB range
  for (let b = 0; b < edges.length; b++) {
    const [s, e] = edges[b];
    let sum = 0;
    for (let i = s; i < e; i++) sum += bytes[i] || 0;
    const mean = e > s ? sum / (e - s) : 0;
    const f = ((s + e) / 2) * hzPerBin;
    const tilt = f > 250 ? 2.5 * Math.log2(f / 250) * perDb : 0;
    out[b] = mean > 0 ? Math.max(0, Math.min(1, (mean + tilt) / 255)) : 0;
  }
  return out;
}

/** Bars rise quickly and fall gently: `levels` moves toward `next` by `up` or `down` of the way each frame. */
export function smoothLevels(levels, next, up = 0.6, down = 0.14) {
  for (let i = 0; i < levels.length; i++) {
    const v = next[i] || 0;
    levels[i] += (v - levels[i]) * (v > levels[i] ? up : down);
  }
}

/** Peak hold: jump up to a new level, then fall at `fall` per second after `holdMs`. */
export function updatePeaks(peaks, holds, levels, dtMs, { holdMs = 250, fall = 1.6 } = {}) {
  for (let i = 0; i < peaks.length; i++) {
    const lv = levels[i] || 0;
    if (lv >= peaks[i]) { peaks[i] = lv; holds[i] = holdMs; continue; }
    if (holds[i] > 0) { holds[i] -= dtMs; continue; }
    peaks[i] = Math.max(lv, peaks[i] - fall * (dtMs / 1000));
  }
}

/**
 * Bars from the bottom edge, lowest band on the left, each with a thin peak cap above it.
 * @param {CanvasRenderingContext2D} g
 * @param {ArrayLike<number>} levels 0..1
 * @param {ArrayLike<number>|null} peaks 0..1, or null
 * @param {{width:number,height:number,colour:string,dpr?:number}} o canvas pixels
 */
export function drawSpectrum(g, levels, peaks, { width, height, colour, dpr = 1 }) {
  g.clearRect(0, 0, width, height);
  const n = levels.length;
  const gap = Math.max(1, Math.round(2 * dpr));
  const barW = Math.max(1, (width - gap * (n - 1)) / n);
  const rest = Math.max(1, Math.round(2 * dpr));
  const cap = Math.max(1, Math.round(2 * dpr));
  const room = height - cap - Math.round(2 * dpr); // the cap always fits above the tallest bar
  g.fillStyle = colour;
  for (let i = 0; i < n; i++) {
    const lv = Math.max(0, Math.min(1, levels[i] || 0));
    const h = Math.max(rest, Math.pow(lv, 0.8) * room);
    g.fillRect(i * (barW + gap), height - h, barW, h);
  }
  if (peaks) {
    g.globalAlpha = 0.55;
    for (let i = 0; i < n; i++) {
      const pk = Math.max(0, Math.min(1, peaks[i] || 0));
      if (pk < 0.02) continue;
      const y = height - Math.max(rest, Math.pow(pk, 0.8) * room) - cap - Math.round(1 * dpr);
      g.fillRect(i * (barW + gap), y, barW, cap);
    }
    g.globalAlpha = 1;
  }
}

// ---------- waveform ----------

/**
 * Points for the line (-1..1), `count` of them, from a float time-domain block. The window starts on a rising zero
 * crossing, so the wave does not slide sideways every frame.
 * @param {Float32Array} samples
 * @param {number} count
 * @param {number} gain
 */
export function wavePoints(samples, count, gain = 1) {
  const n = samples.length;
  const span = Math.floor(n / 2);
  let start = 0;
  for (let i = 1; i < n - span; i++) {
    if (samples[i - 1] < 0 && samples[i] >= 0) { start = i; break; }
  }
  const per = span / count;
  const out = new Float32Array(count);
  for (let p = 0; p < count; p++) {
    const a = start + Math.floor(p * per);
    const b = Math.max(a + 1, start + Math.floor((p + 1) * per));
    let s = 0;
    for (let i = a; i < b; i++) s += samples[i] || 0;
    out[p] = Math.max(-1, Math.min(1, (s / (b - a)) * gain));
  }
  return out;
}

/**
 * The wave as one line across the middle, over a faint resting line (a silent stretch still reads as the line).
 * @param {CanvasRenderingContext2D} g
 * @param {ArrayLike<number>} pts -1..1
 * @param {{width:number,height:number,colour:string,dpr?:number}} o canvas pixels
 */
export function drawWave(g, pts, { width, height, colour, dpr = 1 }) {
  g.clearRect(0, 0, width, height);
  const mid = height / 2;
  const amp = height * 0.44;
  g.globalAlpha = 0.25;
  g.fillStyle = colour;
  g.fillRect(0, Math.round(mid - dpr / 2), width, Math.max(1, Math.round(dpr)));
  g.globalAlpha = 1;
  g.strokeStyle = colour;
  g.lineWidth = Math.max(1.5, 2 * dpr);
  g.lineJoin = 'round';
  g.lineCap = 'round';
  g.beginPath();
  const n = pts.length;
  const pad = g.lineWidth;
  for (let i = 0; i < n; i++) {
    const x = pad + (i / Math.max(1, n - 1)) * (width - pad * 2);
    const y = mid - pts[i] * amp;
    if (i === 0) g.moveTo(x, y); else g.lineTo(x, y);
  }
  g.stroke();
}

// ---------- hypnosis spiral ----------

// Shaped by what is known about rotating spirals and attention (Dave, 2026-12-15: "is ther anywya to make the
// hypnosis one more hypnotic with whatever science there is around visual hyposis patterns?"):
//   - LOGARITHMIC, not Archimedean: turning a log spiral is the same as zooming it, so it reads as an endless fall
//     toward the centre. A rotating spiral centred on where you look is seen to expand or contract (Kitaoka &
//     Murakami), and the classic spiral aftereffect work used log spirals (Cavanagh & Favreau 1980).
//   - Steady, unbroken motion, one way only: the spiral aftereffect weakens as the motion gets less continuous
//     (Banks & Kane 1972), so the pace no longer follows the loudness. It never reverses (see the limits below).
//   - A still point at the centre to rest the eyes on: eye fixation is the classic induction (Braid), and the
//     expanding / contracting illusion is strongest when the spiral is centred on the fixation point.
//   - The point grows and shrinks once every 10 s, equal in and out: a pacer for slow breathing at 6 a minute,
//     which reliably raises vagal heart-rate variability (5.5-6 a minute with equal in / out did best in one study).
//   - The edges fade into the card (a vignette): attention narrows to the centre, and less of the screen is striped.
// Photosensitivity limits (the ITC / Ofcom guidance treats more than five light-dark pairs of stripes over a large
// part of the screen as potentially harmful; patterns that flash or change direction are the worst triggers, a
// steady slow drift one way the least): at most five pairs along any ray from the centre point to the farthest
// corner (SPIRAL_ARMS x SPIRAL_TURNS = 4), bands pass any point well under once a second (SPIRAL_MAX_PASS_HZ), no
// flashing, no flicker, no pulsing brightness, and no "brainwave" flicker at 4-12 Hz however hypnotic it is claimed
// to be: that band is exactly where photosensitive seizures are triggered.

/** Spiral arms, and how many times each arm goes round between the centre point and the farthest corner. */
export const SPIRAL_ARMS = 2;
export const SPIRAL_TURNS = 2;
/** The steady turning speed (rad/s): bands pass a point SPIRAL_SPIN * SPIRAL_ARMS / 2 pi times a second (0.38). */
export const SPIRAL_SPIN = 1.2;
/** Never more than this many bands passing any point a second (a hard limit the tests check). */
export const SPIRAL_MAX_PASS_HZ = 1;
/** The centre point's breath: one in-and-out every 10 s (6 a minute). */
export const SPIRAL_BREATH_S = 10;

/** The centre point's radius in canvas pixels, `breath` 0 (out) .. 1 (in). */
export function spiralDotRadius(width, height, breath = 0, dpr = 1) {
  const s = Math.min(width, height);
  const lo = Math.max(3 * dpr, s * 0.012);
  const hi = Math.max(5 * dpr, s * 0.022);
  return lo + (hi - lo) * Math.max(0, Math.min(1, breath));
}

/**
 * The spiral's bands as polygons in canvas pixels: `arms` logarithmic arms (r = r0 e^(k t) at angle t + angle +
 * 2 pi j / arms, from the centre point's edge out past the farthest corner in `turns` turns), each band half the
 * angle between two arms, so accent and background take turns at equal widths on a log scale (each band a fixed
 * share wider than the one inside it). Turning `angle` up moves every band inward by the factor e^(k * turn).
 * @returns {{bands: Array<Array<[number, number]>>, k: number, r0: number, reach: number}}
 */
export function spiralBands({ width, height, angle = 0, arms = SPIRAL_ARMS, turns = SPIRAL_TURNS, r0 = null }) {
  const cx = width / 2;
  const cy = height / 2;
  const reach = Math.hypot(cx, cy) + 2;
  const inner = Math.max(1, r0 ?? spiralDotRadius(width, height));
  const k = Math.log(reach / inner) / (2 * Math.PI * turns);
  const half = Math.PI / arms;
  const tMax = 2 * Math.PI * turns + half + 0.2;
  const dt = 0.03;
  const bands = [];
  for (let j = 0; j < arms; j++) {
    const a0 = angle + (2 * Math.PI * j) / arms;
    const poly = [];
    for (let t = 0; t <= tMax; t += dt) {
      const r = inner * Math.exp(k * t);
      poly.push([cx + r * Math.cos(a0 + t), cy + r * Math.sin(a0 + t)]);
    }
    for (let t = tMax; t >= half; t -= dt) {
      const r = inner * Math.exp(k * (t - half));
      poly.push([cx + r * Math.cos(a0 + t), cy + r * Math.sin(a0 + t)]);
    }
    bands.push(poly);
  }
  return { bands, k, r0: inner, reach };
}

/** `#rgb`, `#rrggbb` or `rgb(a)(...)` with a new alpha, as rgba(); anything else as it came. */
export function withAlpha(colour, a) {
  const s = String(colour || '').trim();
  let m = /^#([0-9a-f]{3})$/i.exec(s);
  if (m) { const [r, g, b] = m[1].split('').map((c) => parseInt(c + c, 16)); return `rgba(${r}, ${g}, ${b}, ${a})`; }
  m = /^#([0-9a-f]{6})/i.exec(s);
  if (m) { const n = parseInt(m[1], 16); return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`; }
  m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/i.exec(s);
  if (m) return `rgba(${m[1]}, ${m[2]}, ${m[3]}, ${a})`;
  return s;
}

/**
 * Draw the spiral: the bands in the accent over the card's own colour, the edges fading into the card, and the
 * still centre point (the card's colour, an accent ring) breathing.
 * @param {CanvasRenderingContext2D} g
 * @param {{width:number,height:number,colour:string,background?:string,angle:number,breath?:number,dpr?:number}} o
 */
export function drawSpiral(g, { width, height, colour, background = '#24242c', angle, breath = 0, dpr = 1 }) {
  g.clearRect(0, 0, width, height);
  const dot = spiralDotRadius(width, height, breath, dpr);
  const { bands, reach } = spiralBands({ width, height, angle, r0: spiralDotRadius(width, height, 0, dpr) });
  g.fillStyle = colour;
  g.globalAlpha = 0.85;
  for (const poly of bands) {
    g.beginPath();
    poly.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
    g.closePath();
    g.fill();
  }
  g.globalAlpha = 1;
  // the vignette: clear around the middle, the card's colour taking over toward the corners
  const cx = width / 2;
  const cy = height / 2;
  const v = g.createRadialGradient(cx, cy, Math.min(width, height) * 0.22, cx, cy, reach);
  v.addColorStop(0, withAlpha(background, 0));
  v.addColorStop(0.55, withAlpha(background, 0.45));
  v.addColorStop(1, withAlpha(background, 0.9));
  g.fillStyle = v;
  g.fillRect(0, 0, width, height);
  // the still point
  g.beginPath();
  g.arc(cx, cy, dot, 0, 2 * Math.PI);
  g.fillStyle = background;
  g.fill();
  g.lineWidth = Math.max(1.5, 2 * dpr);
  g.strokeStyle = colour;
  g.stroke();
}

let sharedCtx = null;
let activeTaps = 0; // the shared context is suspended while no visualiser taps anything

export class AudioVisualiser {
  /**
   * @param {HTMLMediaElement} video the player's element (only tapped, never rerouted)
   * @param {HTMLCanvasElement} canvas
   * @param {object} [env] injectable for tests
   * @param {{style?: string, allowUntapped?: boolean}} [opts] `allowUntapped`: run (draw, turn) even where the
   *   audio cannot be tapped (the web remote on an iPhone: no captureStream on a media element); only the spiral
   *   needs no audio. Off, no tap means not supported (the desktop's logo fallback).
   */
  constructor(video, canvas, env = {}, { style, allowUntapped = false } = {}) {
    const win = env.win || (typeof window !== 'undefined' ? window : globalThis);
    this.video = video;
    this.canvas = canvas;
    this._AC = env.AudioContext || win.AudioContext || win.webkitAudioContext || null;
    this._raf = env.raf || ((f) => win.requestAnimationFrame(f));
    this._caf = env.caf || ((id) => win.cancelAnimationFrame(id));
    this._setTimeout = env.setTimeout || ((f, ms) => win.setTimeout(f, ms));
    this._clearTimeout = env.clearTimeout || ((id) => win.clearTimeout(id));
    this._getStyle = env.getComputedStyle || ((el) => win.getComputedStyle(el));
    this._now = env.now || (() => (win.performance?.now?.() ?? Date.now()));
    this._doc = env.document || win.document;
    const mq = env.reducedMotion ?? win.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
    this._reduced = !!mq;
    this.style = normaliseVisualiserStyle(style);
    this._hist = new LoudnessHistory(stripLayout(300).columns);
    this._levels = null;          // spectrum
    this._peaks = null;
    this._holds = null;
    this._edges = null;
    this._wave = null;            // waveform: the last points drawn
    this._waveGain = 0.1;
    this._angle = 0;              // spiral
    this._spin = 0;
    this._breathT = 0;            // seconds into the centre point's breath
    this._background = '#24242c'; // the card's colour (--novideo-bg), read with the accent
    this._lastDrawAt = null;      // for the time each frame stands for
    this._analyser = null;
    this._source = null;
    this._stream = null;
    this._floats = null;
    this._bytes = null;
    this._frame = null;
    this._timer = null;
    this._lastDraw = 0;
    this._colour = '#e94560';
    this._colourAt = -1e9;
    this._destroyed = false;
    /** The audio can be read (Web Audio and captureStream): the strip, spectrum and waveform need it. */
    this.canTap = !!(this._AC && typeof video?.captureStream === 'function');
    this.supported = this.canTap || !!allowUntapped;
    this._onPlaying = () => { this._connect(); this._run(); };
    this._onStop = () => this._run();           // keep drawing until the picture settles, then stop
    this._onNewSource = () => this._disconnect(); // a new file: the old tap is stale
    if (this.supported) {
      video.addEventListener('playing', this._onPlaying);
      video.addEventListener('pause', this._onStop);
      video.addEventListener('ended', this._onStop);
      video.addEventListener('emptied', this._onNewSource);
      video.addEventListener('loadstart', this._onNewSource);
      if (!video.paused && video.readyState >= 2) this._onPlaying();
    }
    this._draw(true);
  }

  /** Another style (the right-click menu, or the other window's choice): drawn from the next frame. */
  setStyle(style) {
    const s = normaliseVisualiserStyle(style);
    if (s === this.style || this._destroyed) return;
    this.style = s;
    this._lastDrawAt = null;
    this._draw(true);
    this._run(); // paused, it still settles into the new look
  }

  _connect() {
    if (this._analyser || this._destroyed || !this.canTap) return;
    try {
      const stream = this.video.captureStream();
      if (!stream.getAudioTracks().length) return;  // no audio yet: 'playing' comes again
      if (!sharedCtx || sharedCtx.state === 'closed') sharedCtx = new this._AC();
      activeTaps++;
      this._counted = true;
      if (sharedCtx.state === 'suspended') sharedCtx.resume?.().catch?.(() => {});
      const analyser = sharedCtx.createAnalyser();
      analyser.fftSize = 2048;
      analyser.smoothingTimeConstant = 0.55;      // the spectrum's bars follow the sound closely
      const source = sharedCtx.createMediaStreamSource(stream);
      source.connect(analyser);                   // NOT to the destination: the element plays its own sound
      this._stream = stream;
      this._source = source;
      this._analyser = analyser;
      this._floats = new Float32Array(analyser.fftSize);
      this._bytes = new Uint8Array(analyser.frequencyBinCount);
      this._edges = null;
    } catch (err) {
      this.supported = false;
      console.warn('[Audio] visualiser could not tap the audio:', err?.message || err);
      this.onUnsupported?.();
    }
  }

  _disconnect() {
    try { this._source?.disconnect(); } catch { /* already gone */ }
    // Stopping a captured track ends that copy only; the element keeps playing.
    try { for (const tr of this._stream?.getTracks?.() || []) tr.stop(); } catch { /* ignore */ }
    this._source = null;
    this._analyser = null;
    this._stream = null;
    this._floats = null;
    this._bytes = null;
    if (this._counted) {
      this._counted = false;
      activeTaps = Math.max(0, activeTaps - 1);
      if (!activeTaps && sharedCtx && sharedCtx.state === 'running') sharedCtx.suspend?.().catch?.(() => {});
    }
  }

  _visible() {
    if (this._doc?.visibilityState === 'hidden') return false;
    return this.canvas.isConnected && this.canvas.clientWidth > 0 && this.canvas.clientHeight > 0;
  }

  _run() {
    if (this._destroyed || this._frame != null || this._timer != null) return;
    const tick = () => {
      this._frame = null;
      this._timer = null;
      if (this._destroyed) return;
      if (!this.canvas.isConnected) { this.destroy(); return; }
      if (!this._visible()) {
        // hidden (another window plays, a hidden page): look again in a moment, draw nothing
        this._timer = this._setTimeout(tick, 500);
        return;
      }
      const now = this._now();
      if (this._reduced && now - this._lastDraw < 100) { this._frame = this._raf(tick); return; }
      this._lastDraw = now;
      const settled = this._draw(false);
      const playing = !this.video.paused && !this.video.ended;
      if (playing || !settled) this._frame = this._raf(tick);
    };
    this._frame = this._raf(tick);
  }

  /** Draw one frame; returns true when the picture is at rest (nothing playing, settled). */
  _draw(force) {
    const c = this.canvas;
    const dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
    const cssW = c.clientWidth || 300;
    const w = Math.max(1, Math.round(cssW * dpr));
    const h = Math.max(1, Math.round((c.clientHeight || 80) * dpr));
    if (c.width !== w) c.width = w;
    if (c.height !== h) c.height = h;
    const now = this._now();
    // The time this frame stands for, capped: after a hidden spell the picture does not jump.
    const dt = this._lastDrawAt == null ? 0 : Math.max(0, Math.min(150, now - this._lastDrawAt));
    this._lastDrawAt = now;
    const playing = !this.video.paused && !this.video.ended;
    const live = playing && this._analyser;
    if (force || now - this._colourAt > 1000) {
      // the theme can change while it plays (Appearance, the holiday season): read the accent about once a second
      const cs = this._getStyle(c);
      const v = cs.getPropertyValue('--accent').trim();
      if (v) this._colour = v;
      // the card's own colour: the spiral's vignette and centre point fade into it
      const bg = cs.getPropertyValue('--novideo-bg').trim();
      if (bg) this._background = bg;
      this._colourAt = now;
    }
    const g = c.getContext?.('2d');
    const o = { width: w, height: h, colour: this._colour, dpr };
    switch (this.style) {
      case 'spectrum': return this._drawSpectrum(g, o, live, dt, cssW);
      case 'wave': return this._drawWave(g, o, live, cssW);
      case 'spiral': return this._drawSpiral(g, o, live, playing, dt);
      default: return this._drawStrip(g, o, live, playing, dt);
    }
  }

  _drawStrip(g, o, live, playing, dt) {
    const layout = stripLayout(o.width, o.dpr);
    if (this._hist.cols.length !== layout.columns) this._hist.resize(layout.columns);
    if (live) {
      this._analyser.getFloatTimeDomainData(this._floats);
      this._hist.push(loudness01(this._floats), dt);
    } else {
      this._hist.decay(dt);
    }
    if (g) drawStrip(g, this._hist, { ...o, colW: layout.colW, gap: layout.gap });
    return !playing && this._hist.max() < 0.01;
  }

  _drawSpectrum(g, o, live, dt, cssW) {
    const n = spectrumBandsForWidth(cssW);
    if (!this._levels || this._levels.length !== n) {
      this._levels = new Float32Array(n);
      this._peaks = new Float32Array(n);
      this._holds = new Float32Array(n);
      this._edges = null;
    }
    let next = null;
    if (live) {
      const a = this._analyser;
      const rate = a.context?.sampleRate || 48000;
      if (!this._edges) this._edges = bandEdges(n, rate, a.fftSize);
      a.getByteFrequencyData(this._bytes);
      next = spectrumLevels(this._bytes, this._edges, rate / a.fftSize);
    }
    smoothLevels(this._levels, next || new Float32Array(n));
    updatePeaks(this._peaks, this._holds, this._levels, dt);
    if (g) drawSpectrum(g, this._levels, this._peaks, o);
    let m = 0;
    for (let i = 0; i < n; i++) m = Math.max(m, this._levels[i], this._peaks[i]);
    return !live && m < 0.02;
  }

  _drawWave(g, o, live, cssW) {
    const count = Math.max(48, Math.round(cssW / 3));
    let pts = new Float32Array(count);
    if (live) {
      this._analyser.getFloatTimeDomainData(this._floats);
      pts = wavePoints(this._floats, count, 1);
      let sq = 0;
      for (let i = 0; i < count; i++) sq += pts[i] * pts[i];
      const rms = Math.sqrt(sq / count);
      // RMS-normalised with a soft clip: the wave keeps about the same size through loud and quiet talk, and
      // silence (below about -50 dB) stays a flat line instead of amplified hiss.
      this._waveGain += (rms - this._waveGain) * (rms > this._waveGain ? 0.3 : 0.12);
      const gain = 0.6 / Math.max(0.003, this._waveGain);
      for (let i = 0; i < count; i++) pts[i] = Math.tanh(pts[i] * gain);
    } else if (this._wave && this._wave.length === count) {
      for (let i = 0; i < count; i++) pts[i] = this._wave[i] * 0.85; // paused: ease down to the resting line
    }
    this._wave = pts;
    if (g) drawWave(g, pts, o);
    let m = 0;
    for (let i = 0; i < count; i++) m = Math.max(m, Math.abs(pts[i]));
    return !live && m < 0.01;
  }

  _drawSpiral(g, o, live, playing, dt) {
    // A steady pace (unbroken motion makes the stronger effect), one way only. It eases in when play starts and,
    // paused, slows to a stop over a second or two; it never turns back. The loudness does not drive it.
    const target = this._reduced || !playing ? 0 : SPIRAL_SPIN;
    this._spin += (target - this._spin) * Math.min(1, (dt / 1000) * 2);
    if (this._spin < 0.005 && target === 0) this._spin = 0;
    this._angle = (this._angle + this._spin * (dt / 1000)) % (2 * Math.PI);
    // the centre point's breath (6 a minute), only while the spiral turns
    if (this._spin > 0) this._breathT = (this._breathT + dt / 1000) % SPIRAL_BREATH_S;
    const breath = 0.5 - 0.5 * Math.cos((2 * Math.PI * this._breathT) / SPIRAL_BREATH_S);
    if (g) drawSpiral(g, { ...o, background: this._background, angle: this._angle, breath });
    return !playing && this._spin === 0;
  }

  destroy() {
    if (this._destroyed) return;
    this._destroyed = true;
    if (this._frame != null) this._caf(this._frame);
    if (this._timer != null) this._clearTimeout(this._timer);
    this._frame = null;
    this._timer = null;
    const v = this.video;
    v?.removeEventListener?.('playing', this._onPlaying);
    v?.removeEventListener?.('pause', this._onStop);
    v?.removeEventListener?.('ended', this._onStop);
    v?.removeEventListener?.('emptied', this._onNewSource);
    v?.removeEventListener?.('loadstart', this._onNewSource);
    this._disconnect();
  }
}

/** For tests: forget the shared AudioContext. */
export function _resetSharedContextForTests() { sharedCtx = null; activeTaps = 0; }
