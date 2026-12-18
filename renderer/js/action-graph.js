// ActionGraph — Canvas-based time x position graph renderer for funscript editing
// OFS (OpenFunscripter) style: centered playhead, speed-colored lines, dark purple bg

export class ActionGraph {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {import('./editable-script.js').EditableScript} editableScript
   */
  constructor(canvas, editableScript) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.script = editableScript;

    // Viewport (visible time window)
    this._viewStartMs = 0;
    this._viewEndMs = 5000; // OFS default: 5s view
    this._videoDurationMs = 0;

    // Playback cursor
    this._cursorMs = 0;

    // Hover state
    this._hoveredIndex = -1;
    this._hoverX = 0;
    this._hoverY = 0;

    // Rubber-band selection
    this._rubberBand = null; // { x1, y1, x2, y2 } in canvas coords

    // Waveform overlay
    this._waveformData = null; // WaveformData from waveform.js
    this._showWaveform = false;

    // Multi-band waveform overlay (Audio Event Detection §2.1)
    this._multiBandData = null;
    this._showMultiBand = false;

    // Voice-activity detection track (Audio Event Detection §2.2)
    this._vadData = null;
    this._showVAD = false;

    // Beat markers
    this._beatMarkers = null; // Float64Array of beat timestamps in ms
    this._showBeatMarkers = false;

    // Fill with pattern preview (pattern library, Round 2): a dashed line
    // drawn over the real one while the drawer is open. Never in the script.
    this._ghost = null; // { points: [{at, pos}] sorted, from, to } | null
    this._reference = null; // [{at, pos}] sorted | null: the stroke behind an axis (setReference)
    // A time range marked for a fill (a rubber band over 0 or 1 points): a
    // shaded band over the whole height while it holds. Never in the script.
    this._timeRange = null; // { from, to, isLive } | null

    // Auto-follow playback cursor
    this._autoFollow = true;

    // Animation
    this._rafId = null;
    this._animating = false;

    // Smooth zoom easing
    this._targetViewDurationMs = null;
    this._zoomCenterMs = 0;
    this._zoomCenterRatio = 0.5;
    this._zoomStartTime = 0;
    this._zoomFromDuration = 0;

    // Idle mode — throttle to ~10fps after 3s of no interaction
    this._lastInteractionTime = performance.now();
    this._idleThresholdMs = 3000;
    this._idleFrameSkip = 0;

    // Spline vs linear rendering
    this._splineMode = true;

    // Drawing constants
    this._padding = { top: 10, right: 20, bottom: 28, left: 40 };
    this._dotRadius = 5;
    this._selectedDotRadius = 6;
    this._hitRadius = 8;

    // OFS Colors
    this._colors = {
      bg: 'rgb(60, 0, 60)',                    // OFS dark purple
      grid: 'rgba(255, 255, 255, 0.08)',
      gridLabel: 'rgba(255, 255, 255, 0.35)',
      dot: '#e94560',                           // red with dark border
      dotBorder: 'rgba(0, 0, 0, 0.8)',
      selectedDot: 'rgb(11, 252, 3)',           // OFS green
      selectedGlow: 'rgba(11, 252, 3, 0.3)',
      selectedLine: 'rgb(3, 194, 252)',         // cyan for selected segments
      overSpeed: 'rgb(200, 140, 255)',          // lilac: faster than the max speed (speedMark)
      hoveredDot: '#ff6b81',
      cursor: '#4caf50',
      rubberBand: 'rgba(3, 252, 207, 0.15)',   // OFS cyan
      rubberBandBorder: 'rgba(3, 252, 207, 0.5)',
      waveform: 'rgba(100, 180, 255, 0.35)',
      beatMarker: 'rgba(255, 140, 50, 0.5)',
      // Fill with pattern preview. The graph keeps its OFS purple in both
      // themes, so one light dashed line over a dark edge reads in either.
      ghostBand: 'rgba(255, 255, 255, 0.07)',
      ghostEdge: 'rgba(255, 255, 255, 0.35)',
      ghostUnder: 'rgba(0, 0, 0, 0.6)',
      ghostLine: 'rgba(255, 255, 255, 0.95)',
      // The stroke behind the axis being edited (setReference): a quiet
      // white line, under the real one, readable on the purple in both themes.
      reference: 'rgba(255, 255, 255, 0.26)',
      // A marked fill range: the rubber band's cyan, fainter, dashed edges.
      timeRange: 'rgba(3, 252, 207, 0.10)',
      timeRangeEdge: 'rgba(3, 252, 207, 0.65)',
    };
  }

  // --- Viewport ---

  get viewStartMs() { return this._viewStartMs; }
  get viewEndMs() { return this._viewEndMs; }
  get viewDurationMs() { return this._viewEndMs - this._viewStartMs; }

  setVideoDuration(durationMs) {
    this._videoDurationMs = durationMs;
    // Keep the window's WIDTH when the duration changes (Dave, 2026-11-18:
    // "if you use it on a video and leave it open when the video closes and
    // open another one it moves wayyyyy faster than the video"). One graph
    // outlives each video, and this used to clamp only the END: a 5 s window
    // left at 7-12 s became 7-8 s for an 8 s video, so the next video
    // scrolled a 1 s window five times too fast, and it shrank further with
    // every video. Slide the window back inside the new duration instead;
    // setViewport narrows it only when the video itself is shorter.
    if (durationMs > 0 && this._viewEndMs > durationMs) {
      const width = this.viewDurationMs;
      this.setViewport(durationMs - width, durationMs);
    }
  }

  setViewport(startMs, endMs) {
    const minDuration = 1000;  // OFS: 1s minimum
    const maxDuration = 300000; // OFS: 300s maximum
    let duration = Math.max(minDuration, Math.min(maxDuration, endMs - startMs));
    this._viewStartMs = Math.max(0, startMs);
    this._viewEndMs = this._viewStartMs + duration;
    if (this._videoDurationMs > 0 && this._viewEndMs > this._videoDurationMs) {
      this._viewEndMs = this._videoDurationMs;
      this._viewStartMs = Math.max(0, this._viewEndMs - duration);
    }
  }

  zoomAt(centerMs, factor) {
    const currentDuration = this.viewDurationMs;
    const newDuration = Math.max(1000, Math.min(300000, currentDuration * factor));

    if (this._animating) {
      // Smooth easing zoom during animation
      this._targetViewDurationMs = newDuration;
      this._zoomCenterMs = centerMs;
      this._zoomCenterRatio = (centerMs - this._viewStartMs) / currentDuration;
      this._zoomStartTime = performance.now();
      this._zoomFromDuration = currentDuration;
    } else {
      // Instant zoom when paused
      const ratio = (centerMs - this._viewStartMs) / currentDuration;
      const newStart = centerMs - newDuration * ratio;
      this.setViewport(newStart, newStart + newDuration);
      this.draw();
    }
  }

  panBy(deltaMs) {
    this.setViewport(this._viewStartMs + deltaMs, this._viewEndMs + deltaMs);
    this.draw();
  }

  centerOnTime(ms) {
    const half = this.viewDurationMs / 2;
    this.setViewport(ms - half, ms + half);
  }

  /** Fit viewport to show all actions (or full video if no actions). */
  fitAll() {
    const actions = this.script.actions;
    if (actions.length > 0) {
      const first = actions[0].at;
      const last = actions[actions.length - 1].at;
      const padding = Math.max(2000, (last - first) * 0.05);
      this.setViewport(first - padding, last + padding);
    } else if (this._videoDurationMs > 0) {
      this.setViewport(0, Math.min(this._videoDurationMs, 5000));
    } else {
      this.setViewport(0, 5000);
    }
    this.draw();
  }

  /** Zoom to a comfortable editing window around the given time. */
  smartZoom(centerMs) {
    const half = 5000; // 10s total window
    this.setViewport(centerMs - half, centerMs + half);
    this.draw();
  }

  // --- Waveform ---

  /**
   * Set waveform peak data for rendering behind action lines.
   * @param {import('./waveform.js').WaveformData|null} data
   */
  setWaveformData(data) {
    this._waveformData = data;
  }

  /** Toggle waveform visibility. */
  setShowWaveform(show) {
    this._showWaveform = !!show;
  }

  get showWaveform() { return this._showWaveform; }

  // --- Multi-band waveform (Audio Event Detection §2.1) ---

  /**
   * Set multi-band peak data. When non-null and `_showMultiBand` is on,
   * the renderer paints N stacked bands (low / mid / high) behind the
   * action graph, independent of the single-trace waveform.
   * @param {import('./waveform.js').MultiBandWaveformData|null} data
   */
  setMultiBandData(data) {
    this._multiBandData = data;
  }

  setShowMultiBand(show) {
    this._showMultiBand = !!show;
  }

  get showMultiBand() { return !!this._showMultiBand; }

  // --- Voice-activity track (Audio Event Detection §2.2) ---

  /** @param {import('./vad.js').VADData|null} data */
  setVADData(data) {
    this._vadData = data;
  }

  setShowVAD(show) {
    this._showVAD = !!show;
  }

  get showVAD() { return !!this._showVAD; }

  // --- Beat markers ---

  /**
   * Set beat marker timestamps for rendering on the graph.
   * @param {Float64Array|null} beats — beat timestamps in ms
   */
  setBeatMarkers(beats) {
    this._beatMarkers = beats;
  }

  /** Toggle beat marker visibility. */
  setShowBeatMarkers(show) {
    this._showBeatMarkers = !!show;
  }

  get showBeatMarkers() { return this._showBeatMarkers; }

  // --- Ghost layer (Fill with pattern preview) ---

  /**
   * Show a preview line over the real one: the Fill with pattern drawer's
   * live result. `points` ({at, pos}, any order) are drawn as a dashed path;
   * `window` ({ from, to } in ms) gets a faint band so the filled stretch
   * reads at a glance. A copy is kept: the script, its selection and undo
   * history are never touched. Empty or null clears it. Call draw() after.
   * @param {Array<{at:number,pos:number}>|null} points
   * @param {{from:number,to:number}|null} [window]
   */
  setGhost(points, window = null) {
    if (!Array.isArray(points) || points.length === 0) {
      this._ghost = null;
      return;
    }
    const pts = points
      .filter((p) => p && Number.isFinite(p.at) && Number.isFinite(p.pos))
      .map((p) => ({ at: p.at, pos: p.pos }))
      .sort((a, b) => a.at - b.at);
    const from = Number(window?.from);
    const to = Number(window?.to);
    this._ghost = {
      points: pts,
      from: Number.isFinite(from) ? from : (pts[0]?.at ?? 0),
      to: Number.isFinite(to) ? to : (pts[pts.length - 1]?.at ?? 0),
    };
  }

  clearGhost() {
    this._ghost = null;
  }

  /**
   * A reference line drawn faintly UNDER the script: the stroke behind the
   * axis being edited (editor work list 2.3, 2026-11-24; FunGen 2's ghost
   * overlay, and acedog #190's "second script layer"), so a roll or twist is
   * shaped against the stroke it goes with. Never selectable, no dots, a copy
   * (the other script is not touched). Null or empty clears it. Call draw() after.
   * @param {Array<{at:number,pos:number}>|null} points
   */
  setReference(points) {
    if (!Array.isArray(points) || points.length < 2) {
      this._reference = null;
      return;
    }
    this._reference = points
      .filter((p) => p && Number.isFinite(p.at) && Number.isFinite(p.pos))
      .map((p) => ({ at: p.at, pos: p.pos }))
      .sort((a, b) => a.at - b.at);
  }

  /** The reference line on show (setReference), or null. */
  get reference() { return this._reference; }

  /** The preview on show (a copy of what setGhost got), or null. */
  get ghost() { return this._ghost; }

  // --- Marked time range (Fill with pattern on a plain time range) ---

  /**
   * Shade a time range the user marked for a fill ({ from, to } in ms) over
   * the whole height, behind the line. `isLive` (optional) is asked on every
   * draw: once it says false the band is gone, so it never outlives the
   * selection or the script it was marked on. Null clears it. Call draw() after.
   * @param {{from:number,to:number}|null} range
   * @param {() => boolean} [isLive]
   */
  setTimeRange(range, isLive = null) {
    const from = Number(range?.from);
    const to = Number(range?.to);
    this._timeRange = range && Number.isFinite(from) && Number.isFinite(to) && to > from
      ? { from, to, isLive: typeof isLive === 'function' ? isLive : null }
      : null;
  }

  clearTimeRange() {
    this._timeRange = null;
  }

  /** The marked range on show ({ from, to }), or null. */
  get timeRange() {
    const r = this._timeRange;
    return r ? { from: r.from, to: r.to } : null;
  }

  _drawTimeRange(ctx, area) {
    const r = this._timeRange;
    const x1 = Math.max(area.x, this.timeToX(r.from));
    const x2 = Math.min(area.x + area.w, this.timeToX(r.to));
    if (!(x2 > x1)) return;
    ctx.save();
    ctx.fillStyle = this._colors.timeRange;
    ctx.fillRect(x1, area.y, x2 - x1, area.h);
    ctx.strokeStyle = this._colors.timeRangeEdge;
    ctx.lineWidth = 1;
    ctx.setLineDash?.([4, 3]);
    for (const t of [r.from, r.to]) {
      const x = this.timeToX(t);
      if (x < area.x || x > area.x + area.w) continue;
      ctx.beginPath();
      ctx.moveTo(x, area.y);
      ctx.lineTo(x, area.y + area.h);
      ctx.stroke();
    }
    ctx.setLineDash?.([]);
    ctx.restore();
  }

  // --- Coordinate mapping ---

  /** Canvas drawing area (excludes padding). Cached — invalidated on resize. */
  _drawArea() {
    if (this._cachedArea) return this._cachedArea;
    const dpr = window.devicePixelRatio || 1;
    const w = this.canvas.width / dpr;
    const h = this.canvas.height / dpr;
    this._cachedArea = {
      x: this._padding.left,
      y: this._padding.top,
      w: w - this._padding.left - this._padding.right,
      h: h - this._padding.top - this._padding.bottom,
    };
    return this._cachedArea;
  }

  timeToX(ms) {
    const area = this._drawArea();
    return area.x + ((ms - this._viewStartMs) / this.viewDurationMs) * area.w;
  }

  xToTime(px) {
    const area = this._drawArea();
    return this._viewStartMs + ((px - area.x) / area.w) * this.viewDurationMs;
  }

  posToY(pos) {
    const area = this._drawArea();
    // Inverted: 100 at top, 0 at bottom
    return area.y + (1 - pos / 100) * area.h;
  }

  yToPos(py) {
    const area = this._drawArea();
    return Math.max(0, Math.min(100, (1 - (py - area.y) / area.h) * 100));
  }

  // --- Binary search utilities ---

  /**
   * Binary search for the leftmost action index where action.at >= targetMs.
   * Returns actions.length if all actions are before targetMs.
   */
  _lowerBound(actions, targetMs) {
    let lo = 0, hi = actions.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (actions[mid].at < targetMs) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  /**
   * Get the visible action index range for the current viewport.
   * Includes 1 extra action on each side for connection line continuity.
   * @returns {{ first: number, last: number }}
   */
  _visibleRange(actions) {
    if (actions.length === 0) return { first: 0, last: -1 };
    const first = Math.max(0, this._lowerBound(actions, this._viewStartMs) - 1);
    const lastRaw = this._lowerBound(actions, this._viewEndMs);
    const last = Math.min(actions.length - 1, lastRaw + 1);
    return { first, last };
  }

  // --- Hit testing ---

  hitTestAction(x, y, radius) {
    radius = radius || this._hitRadius;
    const actions = this.script.actions;
    if (actions.length === 0) return -1;

    // Narrow search to time range around mouse position
    const tMin = this.xToTime(x - radius);
    const tMax = this.xToTime(x + radius);
    const lo = Math.max(0, this._lowerBound(actions, tMin) - 1);
    const hi = Math.min(actions.length - 1, this._lowerBound(actions, tMax) + 1);

    let bestIdx = -1;
    let bestDist = Infinity;

    for (let i = lo; i <= hi; i++) {
      const ax = this.timeToX(actions[i].at);
      const ay = this.posToY(actions[i].pos);
      const dx = x - ax;
      const dy = y - ay;
      const dist = Math.sqrt(dx * dx + dy * dy);
      if (dist < radius && dist < bestDist) {
        bestDist = dist;
        bestIdx = i;
      }
    }

    return bestIdx;
  }

  hitTestRect(rect) {
    const indices = new Set();
    const actions = this.script.actions;
    if (actions.length === 0) return indices;

    const x1 = Math.min(rect.x1, rect.x2);
    const x2 = Math.max(rect.x1, rect.x2);
    const y1 = Math.min(rect.y1, rect.y2);
    const y2 = Math.max(rect.y1, rect.y2);

    // Narrow to time range of the rect
    const tMin = this.xToTime(x1);
    const tMax = this.xToTime(x2);
    const lo = Math.max(0, this._lowerBound(actions, tMin) - 1);
    const hi = Math.min(actions.length - 1, this._lowerBound(actions, tMax) + 1);

    for (let i = lo; i <= hi; i++) {
      const ax = this.timeToX(actions[i].at);
      const ay = this.posToY(actions[i].pos);
      if (ax >= x1 && ax <= x2 && ay >= y1 && ay <= y2) {
        indices.add(i);
      }
    }

    return indices;
  }

  // --- Cursor ---

  setCursorTime(ms) {
    const moved = Math.abs(ms - this._cursorMs) > 0.5;
    this._cursorMs = ms;
    if (!this._autoFollow) return;
    // During playback, center viewport on cursor (OFS centered playhead)
    if (this._animating) {
      this.centerOnTime(ms);
    } else if (moved && (ms < this._viewStartMs || ms > this._viewEndMs)) {
      // Paused, a seek that lands OFF the view brings the view to it: a click
      // on the seek bar left the playhead off-screen until playback started,
      // docked and popped out (verify-1, 2026-11-07), and the editor opened
      // paused at 0:30 showed 0:00-0:10 (TODO, D-01 repro). A step or seek
      // inside the view leaves it where the user put it, and a tick that does
      // not move the playhead (the pop-out's, every 33 ms) never pulls a view
      // the user panned away back.
      this.centerOnTime(ms);
    }
  }

  // --- Hover / Rubber band ---

  setHover(index, x, y) {
    this._hoveredIndex = index;
    this._hoverX = x;
    this._hoverY = y;
  }

  clearHover() {
    this._hoveredIndex = -1;
  }

  setRubberBand(rect) {
    this._rubberBand = rect;
  }

  clearRubberBand() {
    this._rubberBand = null;
  }

  // --- Animation ---

  /** Mark user interaction — exits idle mode. */
  markInteraction() {
    this._lastInteractionTime = performance.now();
  }

  startAnimation() {
    if (this._animating) return;
    this._animating = true;
    this._idleFrameSkip = 0;
    const loop = () => {
      if (!this._animating) return;
      this._updateZoomEasing();

      // Idle mode: skip 5 of every 6 frames (~10fps) after 3s of no interaction
      const idle = performance.now() - this._lastInteractionTime > this._idleThresholdMs;
      if (idle) {
        this._idleFrameSkip = (this._idleFrameSkip + 1) % 6;
        if (this._idleFrameSkip !== 0) {
          this._rafId = requestAnimationFrame(loop);
          return;
        }
      }

      this.draw();
      this._rafId = requestAnimationFrame(loop);
    };
    this._rafId = requestAnimationFrame(loop);
  }

  stopAnimation() {
    this._animating = false;
    this._targetViewDurationMs = null;
    if (this._rafId) {
      cancelAnimationFrame(this._rafId);
      this._rafId = null;
    }
  }

  /** Process smooth zoom interpolation each frame. */
  _updateZoomEasing() {
    if (this._targetViewDurationMs === null) return;

    const elapsed = performance.now() - this._zoomStartTime;
    const duration = 150; // ms
    const t = Math.min(1, elapsed / duration);
    // easeOutExpo
    const ease = t >= 1 ? 1 : 1 - Math.pow(2, -10 * t);

    const currentDuration = this._zoomFromDuration + (this._targetViewDurationMs - this._zoomFromDuration) * ease;
    const newStart = this._zoomCenterMs - currentDuration * this._zoomCenterRatio;
    this.setViewport(newStart, newStart + currentDuration);

    if (t >= 1) {
      this._targetViewDurationMs = null;
    }
  }

  // --- Resize ---

  resize() {
    const rect = this.canvas.parentElement.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = rect.width * dpr;
    this.canvas.height = rect.height * dpr;
    this.canvas.style.width = rect.width + 'px';
    this.canvas.style.height = rect.height + 'px';
    this._cachedArea = null; // invalidate draw area cache
    this.draw();
  }

  // --- Speed to color (OFS's two scales) ---
  //
  // OFS (OFS-lib/Funscript/FunscriptHeatmap.cpp, checked 2026-11-24) has TWO
  // scales, both full at FunscriptHeatmap::MaxSpeedPerSecond = 400 units/s:
  // the heatmap's 6 stops (black, dodger blue, cyan, green, yellow, red) and
  // the timeline LINES' 4 (white, #66ff00, yellow, red). FunSync drew its
  // lines in the heatmap's colours and full at 300: a slow stroke was a black
  // line on the dark graph, and 300 and 700 units/s looked the same.

  /**
   * The heatmap colour (the editor's heatmap bar), OFS's 6 stops.
   * @param {number} speed — |deltaPos| / deltaTime in pos-units per ms
   * @returns {string} CSS color
   */
  static speedToColor(speed) {
    if (!ActionGraph._speedColorLUT) {
      ActionGraph._speedColorLUT = ActionGraph._buildLUT([
        [0, [0, 0, 0]], [1 / 255, [0x1e, 0x90, 0xff]], [0.4, [0, 255, 255]],
        [0.6, [0, 255, 0]], [0.8, [255, 255, 0]], [1, [255, 0, 0]],
      ]);
    }
    return ActionGraph._speedColorLUT[ActionGraph._lutIndex(speed)];
  }

  /**
   * A line's colour, OFS's line scale: white (slow), green, yellow, red at
   * 400 units/s.
   * @param {number} speed — pos-units per ms
   * @returns {string} CSS color
   */
  static lineSpeedToColor(speed) {
    if (!ActionGraph._lineColorLUT) {
      ActionGraph._lineColorLUT = ActionGraph._buildLUT([
        [0, [255, 255, 255]], [1 / 3, [0x66, 0xff, 0]], [2 / 3, [255, 255, 0]], [1, [255, 0, 0]],
      ]);
    }
    return ActionGraph._lineColorLUT[ActionGraph._lutIndex(speed)];
  }

  /** Speed (pos/ms) to a LUT index; full scale at OFS's 400 units/s. */
  static _lutIndex(speed) {
    const n = Number.isFinite(speed) && speed > 0 ? Math.min(1, speed / 0.4) : 0;
    return Math.min(255, Math.floor(n * 255));
  }

  /** 256 colours along [position 0-1, [r, g, b]] stops. */
  static _buildLUT(stops) {
    const lut = new Array(256);
    for (let i = 0; i < 256; i++) {
      const t = i / 255;
      let k = 0;
      while (k < stops.length - 2 && t > stops[k + 1][0]) k++;
      const [p0, c0] = stops[k];
      const [p1, c1] = stops[k + 1];
      const f = p1 > p0 ? Math.min(1, Math.max(0, (t - p0) / (p1 - p0))) : 1;
      const ch = (j) => Math.round(c0[j] + (c1[j] - c0[j]) * f);
      lut[i] = `rgb(${ch(0)},${ch(1)},${ch(2)})`;
    }
    return lut;
  }

  /**
   * The speed limits every graph in this window marks (Settings > Keyboard >
   * Editor speed limits; the editor sets them, the pop-out from SETTINGS).
   * max: a line faster than this many units/s is lilac (OFS's max speed
   * highlight; roa: 400). min: a moving line slower than this is dashed
   * (kinetics: the Handy stops under about 33). 0 / null = not marked.
   * @param {{max?: number, min?: number}} limits
   */
  static setSpeedLimits({ max, min } = {}) {
    const ok = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0);
    ActionGraph.speedLimits = { max: ok(max), min: ok(min) };
  }

  /**
   * How a segment is marked against the limits: 'fast', 'slow' or null.
   * A hold (no movement) is never slow.
   * @param {number} speed — pos-units per ms
   */
  static speedMark(speed) {
    const { max, min } = ActionGraph.speedLimits;
    const perSec = speed * 1000;
    if (max > 0 && perSec > max) return 'fast';
    if (min > 0 && perSec > 0 && perSec < min) return 'slow';
    return null;
  }

  // --- Drawing ---

  draw() {
    const dpr = window.devicePixelRatio || 1;
    const ctx = this.ctx;

    // Defensive auto-resize: if the canvas has zero pixel dimensions but
    // its parent is sized (e.g. the editor was just un-hidden after the
    // pop-out closed and resize() hasn't fired yet), pull the parent's
    // current rect and resync. Without this, every position computed
    // through posToY / timeToX lands at a non-positive area, so all dots
    // / lines / cursor render outside the visible canvas.
    if (this.canvas.width === 0 || this.canvas.height === 0) {
      const parent = this.canvas.parentElement;
      const rect = parent ? parent.getBoundingClientRect() : null;
      if (rect && rect.width > 0 && rect.height > 0) {
        this.canvas.width = rect.width * dpr;
        this.canvas.height = rect.height * dpr;
        this.canvas.style.width = rect.width + 'px';
        this.canvas.style.height = rect.height + 'px';
        this._cachedArea = null;
      }
    }

    const w = this.canvas.width / dpr;
    const h = this.canvas.height / dpr;

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // 1. Background
    ctx.fillStyle = this._colors.bg;
    ctx.fillRect(0, 0, w, h);

    const area = this._drawArea();

    // 2. Waveform (behind everything else)
    if (this._showWaveform && this._waveformData) {
      this._drawWaveform(ctx, area);
    }

    // 2b. Multi-band waveform (3 stacked traces — low / mid / high).
    // Mutually independent of the single-trace waveform so a user can
    // toggle either or both — useful for confirming a slap shows in the
    // high band but is absent from the mid/low bands.
    if (this._showMultiBand && this._multiBandData) {
      this._drawMultiBandWaveform(ctx, area);
    }

    // 2c. Voice-activity detection track — thin coloured strip at the
    // top of the area showing voice-on segments. Sits in the topmost
    // ~12 px so it doesn't compete with the action graph.
    if (this._showVAD && this._vadData) {
      this._drawVAD(ctx, area);
    }

    // 3. Beat markers (behind grid and actions, on top of waveform)
    if (this._showBeatMarkers && this._beatMarkers) {
      this._drawBeatMarkers(ctx, area);
    }

    // 4. Grid lines
    this._drawGrid(ctx, area);

    // 5. Bookmark lines (gold dashed, before connections so they're behind)
    this._drawBookmarks(ctx, area);

    // 5b. A time range marked for a fill, behind the line (gone once it no longer holds)
    if (this._timeRange && this._timeRange.isLive && !this._timeRange.isLive()) this._timeRange = null;
    if (this._timeRange) this._drawTimeRange(ctx, area);

    // The line, its dots, the reference and the fill preview stay in the plot
    // (a dot's width spare at each side): zoomed in, the line to the point
    // past the view's edge ran under the 0-100 scale and, in the stacked
    // tracks view, under the tracks' names (Dave, 2026-11-24).
    const canClip = typeof ctx.clip === 'function' && typeof ctx.rect === 'function';
    if (canClip) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(area.x - 6, 0, area.w + 12, h);
      ctx.clip();
    }

    // 5c. The stroke behind the axis being edited (setReference), under the line
    if (this._reference) this._drawReference(ctx, area);

    // 6. Connection lines (speed-colored, OFS style)
    this._drawConnections(ctx, area);

    // 7. Action dots
    this._drawDots(ctx, area);

    // 7b. Fill with pattern preview, over the real line and its dots
    if (this._ghost) this._drawGhost(ctx, area);

    if (canClip) ctx.restore();

    // 8. Playback cursor (centered during playback)
    this._drawCursor(ctx, area);

    // 9. Heatmap bar at bottom (not on a compact lane)
    if (!this._compact) this._drawHeatmapBar(ctx, area);

    // 10. Rubber-band selection
    if (this._rubberBand) {
      this._drawRubberBand(ctx);
    }

    // 11. Hover tooltip
    if (this._hoveredIndex >= 0) {
      this._drawHoverTooltip(ctx);
    }

    ctx.restore();
  }

  /**
   * A stacked lane's graph (2026-11-24): slim padding, and no scale numbers,
   * time labels or heatmap strip (the main graph under the lanes shows them),
   * so a lane stays readable down to ~30 px. The lane's left edge still lines
   * up with the main graph's (the same left padding).
   */
  setCompact(on = true) {
    this._compact = !!on;
    this._padding = on ? { top: 3, right: 20, bottom: 3, left: 40 } : { top: 10, right: 20, bottom: 28, left: 40 };
    this._cachedArea = null;
  }

  /**
   * The left gutter (the 0-100 scale's column): 40 px, wider in the stacked
   * tracks view, where the track's name sits in it (fixed-order tracks,
   * 2026-11-24). The compact lanes line up with it (alignTo).
   */
  setGutter(px = 40) {
    if (this._compact) return;
    const left = Math.max(0, Math.round(px));
    if (this._padding.left === left) return;
    this._padding = { ...this._padding, left };
    this._cachedArea = null;
  }

  /**
   * Line a compact lane's time axis up with another graph's (the main one):
   * the same moment at the same x on screen. The lanes sit inset in their
   * area (padding, border) and lose width to its scrollbar once more lanes
   * than fit scroll, so fixed padding put a lane's end ~13 px off the main
   * graph's (fit-on-screen pass, 2026-11-24).
   */
  alignTo(other) {
    if (!this._compact || !other?.canvas?.getBoundingClientRect) return;
    const a = this.canvas.getBoundingClientRect();
    const b = other.canvas.getBoundingClientRect();
    if (!a.width || !b.width) return;
    const left = Math.max(0, Math.round(b.left + other._padding.left - a.left));
    const right = Math.max(0, Math.round(a.right - (b.right - other._padding.right)));
    if (left === this._padding.left && right === this._padding.right) return;
    this._padding = { ...this._padding, left, right };
    this._cachedArea = null;
  }

  _drawGrid(ctx, area) {
    ctx.strokeStyle = this._colors.grid;
    ctx.lineWidth = 1;
    ctx.font = '10px sans-serif';
    ctx.fillStyle = this._colors.gridLabel;

    // Horizontal grid (position: 0, 25, 50, 75, 100). One path for all the
    // lines, one stroke (2026-11-25: every graph, the stacked tracks too,
    // draws this each frame during playback; a stroke per line added up).
    ctx.beginPath();
    for (const pos of [0, 25, 50, 75, 100]) {
      const y = this.posToY(pos);
      ctx.moveTo(area.x, y);
      ctx.lineTo(area.x + area.w, y);
    }
    ctx.stroke();
    if (!this._compact) {
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      for (const pos of [0, 25, 50, 75, 100]) ctx.fillText(String(pos), area.x - 6, this.posToY(pos));
    }

    // Vertical grid (time — adaptive intervals)
    const duration = this.viewDurationMs;
    let interval;
    if (duration > 60000) interval = 30000;
    else if (duration > 10000) interval = 5000;
    else if (duration > 2000) interval = 1000;
    else interval = 100;

    const firstTick = Math.ceil(this._viewStartMs / interval) * interval;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';

    ctx.beginPath();
    for (let t = firstTick; t <= this._viewEndMs; t += interval) {
      const x = this.timeToX(t);
      ctx.moveTo(x, area.y);
      ctx.lineTo(x, area.y + area.h);
    }
    ctx.stroke();
    if (!this._compact) {
      for (let t = firstTick; t <= this._viewEndMs; t += interval) ctx.fillText(this._formatTime(t), this.timeToX(t), area.y + area.h + 6);
    }
  }

  _drawWaveform(ctx, area) {
    const data = this._waveformData;
    if (!data || !data.peaks || data.peaks.length === 0) return;

    const { peaks, peaksPerSecond } = data;
    const startIdx = Math.max(0, Math.floor(this._viewStartMs / 1000 * peaksPerSecond));
    const endIdx = Math.min(peaks.length - 1, Math.ceil(this._viewEndMs / 1000 * peaksPerSecond));
    if (startIdx >= endIdx) return;

    const midY = area.y + area.h / 2;
    const maxHalf = area.h / 2;

    ctx.save();
    ctx.fillStyle = this._colors.waveform;
    ctx.beginPath();

    // Top half (forward pass)
    for (let i = startIdx; i <= endIdx; i++) {
      const timeMs = (i / peaksPerSecond) * 1000;
      const x = this.timeToX(timeMs);
      const amp = peaks[i] * maxHalf;
      if (i === startIdx) ctx.moveTo(x, midY - amp);
      else ctx.lineTo(x, midY - amp);
    }

    // Bottom half (reverse pass — mirror)
    for (let i = endIdx; i >= startIdx; i--) {
      const timeMs = (i / peaksPerSecond) * 1000;
      const x = this.timeToX(timeMs);
      const amp = peaks[i] * maxHalf;
      ctx.lineTo(x, midY + amp);
    }

    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  /**
   * Render N stacked horizontal bands. Each band fills a `bandH` slice
   * of `area` (top → bottom: low → mid → high). Each band is drawn as
   * a centered, mirrored amplitude envelope with the band's own colour
   * tint. A thin label is painted at the band's left edge so the user
   * can map a peak to a band without consulting a legend.
   */
  _drawMultiBandWaveform(ctx, area) {
    const data = this._multiBandData;
    if (!data || !data.bands || data.bands.length === 0) return;
    const { bands, peaksPerSecond } = data;

    const bandH = area.h / bands.length;
    const labelFont = '9px ui-monospace, Menlo, Consolas, monospace';

    ctx.save();
    for (let b = 0; b < bands.length; b++) {
      const band = bands[b];
      const peaks = band.peaks;
      if (!peaks || peaks.length === 0) continue;

      const startIdx = Math.max(0, Math.floor(this._viewStartMs / 1000 * peaksPerSecond));
      const endIdx = Math.min(peaks.length - 1, Math.ceil(this._viewEndMs / 1000 * peaksPerSecond));
      if (startIdx >= endIdx) continue;

      const bandY = area.y + bandH * b;
      const midY = bandY + bandH / 2;
      const maxHalf = bandH / 2 - 1;

      ctx.fillStyle = band.color || 'rgba(180, 180, 255, 0.4)';
      ctx.beginPath();
      for (let i = startIdx; i <= endIdx; i++) {
        const x = this.timeToX((i / peaksPerSecond) * 1000);
        const amp = peaks[i] * maxHalf;
        if (i === startIdx) ctx.moveTo(x, midY - amp);
        else ctx.lineTo(x, midY - amp);
      }
      for (let i = endIdx; i >= startIdx; i--) {
        const x = this.timeToX((i / peaksPerSecond) * 1000);
        const amp = peaks[i] * maxHalf;
        ctx.lineTo(x, midY + amp);
      }
      ctx.closePath();
      ctx.fill();

      ctx.font = labelFont;
      ctx.fillStyle = 'rgba(255, 255, 255, 0.55)';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(band.label, area.x + 4, bandY + 2);
    }
    ctx.restore();
  }

  /**
   * Render voice-activity segments as a thin strip at the top of the
   * draw area. Voice-on = filled rect in accent-soft tint; gaps =
   * transparent. 12px tall — barely-noticeable when no voice is
   * detected, clearly visible when active. Sits at the very top of the
   * area so it doesn't compete with action dots / lines.
   */
  _drawVAD(ctx, area) {
    const data = this._vadData;
    if (!data || !data.segments || data.segments.length === 0) return;

    const stripH = 12;
    const stripY = area.y;
    const viewStart = this._viewStartMs;
    const viewEnd = this._viewEndMs;

    ctx.save();
    ctx.fillStyle = 'rgba(11, 252, 3, 0.35)'; // OFS-green accent-soft
    for (const seg of data.segments) {
      if (seg.endMs < viewStart || seg.startMs > viewEnd) continue;
      const x1 = this.timeToX(seg.startMs);
      const x2 = this.timeToX(seg.endMs);
      ctx.fillRect(x1, stripY, Math.max(1, x2 - x1), stripH);
    }

    ctx.font = '9px ui-monospace, Menlo, Consolas, monospace';
    ctx.fillStyle = 'rgba(255, 255, 255, 0.65)';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText('VOICE', area.x + 4, stripY + 1);
    ctx.restore();
  }

  _drawBeatMarkers(ctx, area) {
    const beats = this._beatMarkers;
    if (!beats || beats.length === 0) return;

    ctx.save();
    ctx.strokeStyle = this._colors.beatMarker;
    ctx.lineWidth = 1;

    for (let i = 0; i < beats.length; i++) {
      const timeMs = beats[i];
      if (timeMs < this._viewStartMs || timeMs > this._viewEndMs) continue;

      const x = this.timeToX(timeMs);
      ctx.beginPath();
      ctx.moveTo(x, area.y + area.h - 12);
      ctx.lineTo(x, area.y + area.h);
      ctx.stroke();
    }

    ctx.restore();
  }

  /**
   * Is the visible stretch so dense that a segment averages under
   * DENSE_PX_PER_SEGMENT pixels? Zoomed out on a long, busy script that is
   * thousands of segments, each its own two strokes (and a dot), per lane, per
   * frame: Xai's report (2026-12-04, multi-axis, zoomed out while playing:
   * "massive slowdown ... the video and sound stops"). Measured 2026-12-10 on
   * a 20-minute six-axis script at the widest zoom: 16 fps, frames of 375 ms,
   * the main thread idle (the time is the canvas drawing the strokes).
   */
  _isDense(count, area) {
    const w = area?.w || 0;
    return w > 0 && count > w / ActionGraph.DENSE_PX_PER_SEGMENT;
  }

  _drawConnections(ctx, area = this._drawArea()) {
    const actions = this.script.actions;
    if (actions.length < 2) return;

    const selected = this.script.selectedIndices;

    // Viewport culling — only draw visible slice + 1 on each side
    const { first, last } = this._visibleRange(actions);
    if (first >= last) return;

    const sliceLen = last - first + 1;
    const xs = new Array(sliceLen);
    const ys = new Array(sliceLen);
    for (let i = first; i <= last; i++) {
      xs[i - first] = this.timeToX(actions[i].at);
      ys[i - first] = this.posToY(actions[i].pos);
    }

    // Compute tangents only for spline mode
    const tangents = this._splineMode ? this._monotoneTangents(xs, ys) : null;
    const [yLo, yHi] = this._curveYBounds();

    // Zoomed out past a few pixels a segment: the short segments become one
    // bar per pixel column (lowest to highest point the line reaches there),
    // coloured by the fastest segment in it and drawn in one fill per colour.
    // At that density it looks the same and costs a few dozen draws instead
    // of thousands. A segment wider than DENSE_LONG_PX (a hold, a gap) is
    // still drawn as itself, curve and all.
    const dense = this._isDense(sliceLen - 1, area) ? this._denseColumns(area) : null;

    // Draw each visible segment
    for (let si = 0; si < sliceLen - 1; si++) {
      const i = first + si;
      const bothSelected = selected.has(i) && selected.has(i + 1);
      if (dense && Math.abs(xs[si + 1] - xs[si]) < ActionGraph.DENSE_LONG_PX) {
        const dt = actions[i + 1].at - actions[i].at;
        const sp = dt > 0 ? Math.abs(actions[i + 1].pos - actions[i].pos) / dt : 0;
        const code = bothSelected ? ActionGraph._DENSE_SELECTED
          : ActionGraph.speedMark(sp) === 'fast' ? ActionGraph._DENSE_FAST
            : ActionGraph._lutIndex(sp) & ~3;            // 64 colours, not 256
        dense.add(xs[si], ys[si], xs[si + 1], ys[si + 1], code);
        continue;
      }

      const deltaTime = actions[i + 1].at - actions[i].at;
      const deltaPos = Math.abs(actions[i + 1].pos - actions[i].pos);
      const speed = deltaTime > 0 ? deltaPos / deltaTime : 0;
      const mark = ActionGraph.speedMark(speed);
      let color;
      if (bothSelected) {
        color = this._colors.selectedLine;
      } else if (mark === 'fast') {
        color = this._colors.overSpeed;
      } else {
        color = ActionGraph.lineSpeedToColor(speed);
      }

      const x1 = xs[si], y1 = ys[si], x2 = xs[si + 1], y2 = ys[si + 1];

      const path = new Path2D();
      path.moveTo(x1, y1);

      if (tangents) {
        // Cubic Hermite spline
        const dx = x2 - x1;
        const m1 = tangents[si] * dx;
        const m2 = tangents[si + 1] * dx;
        const steps = 16;
        for (let s = 1; s <= steps; s++) {
          const t = s / steps;
          const t2 = t * t;
          const t3 = t2 * t;
          const h00 = 2 * t3 - 3 * t2 + 1;
          const h10 = t3 - 2 * t2 + t;
          const h01 = -2 * t3 + 3 * t2;
          const h11 = t3 - t2;
          path.lineTo(x1 + dx * t, Math.min(yHi, Math.max(yLo, h00 * y1 + h10 * m1 + h01 * y2 + h11 * m2)));
        }
      } else {
        // Linear mode — straight line
        path.lineTo(x2, y2);
      }

      ctx.strokeStyle = 'rgba(0, 0, 0, 0.6)';
      ctx.lineWidth = 5;
      ctx.stroke(path);

      ctx.strokeStyle = color;
      ctx.lineWidth = 3;
      // Too slow for the device: dashed, in its own colour.
      if (mark === 'slow') ctx.setLineDash?.([6, 5]);
      ctx.stroke(path);
      if (mark === 'slow') ctx.setLineDash?.([]);
    }
    if (dense) dense.draw(ctx);
  }

  /**
   * The per-pixel-column bars of a dense stretch (_drawConnections). `add`
   * takes a segment's two ends and its colour code; the line's lowest and
   * highest y in each column it crosses widen that column's bar (y found
   * along the segment at the column's edges, so a segment two columns wide
   * does not paint its full height in both). `draw` fills every column of one
   * colour as one path: a dark underlay first, like the line's own, then the
   * colour. A column takes the colour of its fastest segment, and a selected
   * segment's colour over any speed.
   */
  _denseColumns(area) {
    const x0 = Math.floor(area.x);
    const cols = Math.max(1, Math.ceil(area.w) + 2);
    const lo = new Float32Array(cols).fill(Infinity);
    const hi = new Float32Array(cols).fill(-Infinity);
    const code = new Int16Array(cols).fill(-1);
    const colors = this._colors;
    const graph = this;
    const lut = () => {
      ActionGraph.lineSpeedToColor(0);           // builds the table once
      return ActionGraph._lineColorLUT;
    };
    return {
      add(xa, ya, xb, yb, c) {
        if (!(Number.isFinite(xa) && Number.isFinite(xb))) return;
        if (xb < xa) { [xa, xb] = [xb, xa]; [ya, yb] = [yb, ya]; }
        const c0 = Math.max(0, Math.floor(xa) - x0);
        const c1 = Math.min(cols - 1, Math.floor(xb) - x0);
        if (c1 < 0 || c0 >= cols || c1 < c0) return;
        const span = xb - xa;
        for (let k = c0; k <= c1; k++) {
          // The segment's y where it enters and leaves this column.
          const left = Math.max(xa, x0 + k);
          const right = Math.min(xb, x0 + k + 1);
          const yl = span > 0 ? ya + (yb - ya) * ((left - xa) / span) : ya;
          const yr = span > 0 ? ya + (yb - ya) * ((right - xa) / span) : yb;
          const a = Math.min(yl, yr); const b = Math.max(yl, yr);
          if (a < lo[k]) lo[k] = a;
          if (b > hi[k]) hi[k] = b;
          if (c > code[k]) code[k] = c;
        }
      },
      draw(ctx) {
        // Whole-pixel bars (the line is 3 px thick: 1.5 above and below),
        // so the picture only changes when a bar does: zoomed out that far
        // the view moves a pixel a few times a second, and in between the
        // last frame's bars are drawn again as one image (graph._denseCache).
        const top = new Int16Array(cols);
        const bottom = new Int16Array(cols);
        for (let k = 0; k < cols; k++) {
          if (code[k] < 0) continue;
          top[k] = Math.floor(lo[k] - 1.5);
          bottom[k] = Math.max(top[k] + 3, Math.ceil(hi[k] + 1.5));
        }
        const dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
        const hCss = graph.canvas ? graph.canvas.height / dpr : 0;
        const c = graph._denseCache;
        const colorKey = `${colors.selectedLine}|${colors.overSpeed}`;
        const same = c && c.x0 === x0 && c.cols === cols && c.dpr === dpr && c.hCss === hCss && c.colorKey === colorKey
          && sameArray(c.code, code) && sameArray(c.top, top) && sameArray(c.bottom, bottom);
        if (same) {
          ctx.drawImage(c.canvas, x0 - 2, 0, cols + 4, hCss);
          return;
        }
        // Drawn into an image of its own when the page can make one; else
        // straight onto the graph (tests, an old engine).
        let target = ctx;
        let off = null;
        if (typeof document !== 'undefined' && hCss > 0) {
          off = (c && c.canvas) || document.createElement('canvas');
          off.width = Math.ceil((cols + 4) * dpr);
          off.height = Math.ceil(hCss * dpr);
          const octx = off.getContext?.('2d');
          if (octx && typeof octx.setTransform === 'function') {
            octx.setTransform(dpr, 0, 0, dpr, -(x0 - 2) * dpr, 0);
            target = octx;
          } else {
            off = null;
          }
        }
        paint(target, top, bottom);
        if (off) {
          graph._denseCache = { canvas: off, x0, cols, dpr, hCss, colorKey, code: code.slice(), top, bottom };
          ctx.drawImage(off, x0 - 2, 0, cols + 4, hCss);
        } else {
          graph._denseCache = null;
        }
      },
    };

    function sameArray(a, b) {
      if (!a || a.length !== b.length) return false;
      for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
      return true;
    }

    function paint(target, top, bottom) {
      const under = new Path2D();
      const byCode = new Map();
      for (let k = 0; k < cols; k++) {
        if (code[k] < 0) continue;
        const x = x0 + k;
        const height = bottom[k] - top[k];
        under.rect(x - 2, top[k] - 1, 5, height + 2);   // the line's dark edge
        let p = byCode.get(code[k]);
        if (!p) { p = new Path2D(); byCode.set(code[k], p); }
        p.rect(x - 1, top[k], 3, height);              // as wide as the line
      }
      target.fillStyle = 'rgba(0, 0, 0, 0.6)';
      target.fill(under);
      const table = lut();
      for (const [cc, p] of [...byCode].sort((a, b) => a[0] - b[0])) {   // faster, then selected, on top
        target.fillStyle = cc === ActionGraph._DENSE_SELECTED ? colors.selectedLine
          : cc === ActionGraph._DENSE_FAST ? colors.overSpeed
            : table[cc];
        target.fill(p);
      }
    }
  }

  /**
   * Compute monotone cubic Hermite tangents using the Fritsch-Carlson method.
   * Guarantees the interpolation never overshoots between data points.
   * @returns {Float64Array} tangent (dy/dx) at each point
   */
  _monotoneTangents(xs, ys) {
    const n = xs.length;
    const tangents = new Float64Array(n);

    if (n < 2) return tangents;
    if (n === 2) {
      const slope = (ys[1] - ys[0]) / (xs[1] - xs[0] || 1);
      tangents[0] = slope;
      tangents[1] = slope;
      return tangents;
    }

    // Step 1: compute slopes between successive points
    const deltas = new Float64Array(n - 1);
    const slopes = new Float64Array(n - 1);
    for (let i = 0; i < n - 1; i++) {
      deltas[i] = xs[i + 1] - xs[i];
      slopes[i] = deltas[i] !== 0 ? (ys[i + 1] - ys[i]) / deltas[i] : 0;
    }

    // Step 2: initial tangents as average of adjacent slopes
    tangents[0] = slopes[0];
    for (let i = 1; i < n - 1; i++) {
      tangents[i] = (slopes[i - 1] + slopes[i]) / 2;
    }
    tangents[n - 1] = slopes[n - 2];

    // Step 3: Fritsch-Carlson monotonicity constraints
    for (let i = 0; i < n - 1; i++) {
      if (Math.abs(slopes[i]) < 1e-10) {
        // Flat segment — zero tangents at both ends
        tangents[i] = 0;
        tangents[i + 1] = 0;
      } else {
        const alpha = tangents[i] / slopes[i];
        const beta = tangents[i + 1] / slopes[i];

        // Clamp to ensure monotonicity (circle constraint)
        const mag = Math.sqrt(alpha * alpha + beta * beta);
        if (mag > 3) {
          const tau = 3 / mag;
          tangents[i] = tau * alpha * slopes[i];
          tangents[i + 1] = tau * beta * slopes[i];
        }
      }
    }

    return tangents;
  }

  /**
   * The drawn curve's y range: the 0 and 100 lines. With Curves on, the
   * Hermite curve can swing past an end stop between two points in range
   * (at a turn the tangent above is the mean of the two slopes, not 0), so
   * every curve point is held to these lines. Drawing only: the script is
   * never touched (fixup-2, 2026-11-17).
   * @returns {[number, number]} [top y, bottom y]
   */
  _curveYBounds() {
    const a = this.posToY(100), b = this.posToY(0);
    return [Math.min(a, b), Math.max(a, b)];
  }

  _drawDots(ctx, area = this._drawArea()) {
    const actions = this.script.actions;
    const selected = this.script.selectedIndices;

    // Viewport culling — only draw visible dots
    const { first, last } = this._visibleRange(actions);

    // Zoomed out so far that the dots only overlap (Xai, 2026-12-04): the
    // unselected ones are left out; the hovered and selected ones below are
    // still drawn, and clicking and selecting work as before.
    const crowded = (area?.w || 0) > 0 && (last - first + 1) > area.w / ActionGraph.DENSE_DOT_PX;

    // Draw non-selected dots first
    for (let i = crowded ? last + 1 : first; i <= last; i++) {
      if (selected.has(i) || i === this._hoveredIndex) continue;
      const x = this.timeToX(actions[i].at);
      const y = this.posToY(actions[i].pos);

      ctx.strokeStyle = this._colors.dotBorder;
      ctx.lineWidth = 1.5;
      ctx.fillStyle = this._colors.dot;
      ctx.beginPath();
      ctx.arc(x, y, this._dotRadius, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    // Draw hovered dot (larger)
    if (this._hoveredIndex >= 0 && this._hoveredIndex >= first && this._hoveredIndex <= last && !selected.has(this._hoveredIndex)) {
      const a = actions[this._hoveredIndex];
      const x = this.timeToX(a.at);
      const y = this.posToY(a.pos);
      ctx.strokeStyle = this._colors.dotBorder;
      ctx.lineWidth = 1.5;
      ctx.fillStyle = this._colors.hoveredDot;
      ctx.beginPath();
      ctx.arc(x, y, this._dotRadius + 2, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    // Draw selected dots on top — only those in visible range. (Not batched
    // into one path when crowded: one fill of thousands of overlapping circles
    // measured slower than drawing each, 2026-12-10.)
    for (const i of selected) {
      if (i < first || i > last || i >= actions.length) continue;
      const x = this.timeToX(actions[i].at);
      const y = this.posToY(actions[i].pos);

      ctx.fillStyle = this._colors.selectedGlow;
      ctx.beginPath();
      ctx.arc(x, y, this._selectedDotRadius + 3, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = this._colors.selectedDot;
      ctx.strokeStyle = this._colors.dotBorder;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(x, y, this._selectedDotRadius, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
  }

  _drawCursor(ctx, area) {
    // During playback, cursor is always at center (OFS centered playhead)
    const x = this.timeToX(this._cursorMs);
    if (x < area.x - 1 || x > area.x + area.w + 1) return;

    ctx.strokeStyle = this._colors.cursor;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x, area.y);
    ctx.lineTo(x, area.y + area.h);
    ctx.stroke();

    // Small triangle at top
    ctx.fillStyle = this._colors.cursor;
    ctx.beginPath();
    ctx.moveTo(x, area.y);
    ctx.lineTo(x - 5, area.y - 6);
    ctx.lineTo(x + 5, area.y - 6);
    ctx.closePath();
    ctx.fill();
  }

  /** Draw a thin heatmap intensity bar at the very bottom of the draw area. */
  _drawHeatmapBar(ctx, area) {
    const actions = this.script.actions;
    if (actions.length < 2) return;

    const barHeight = 6;
    const barY = area.y + area.h - barHeight;
    const barWidth = area.w;

    // Draw in pixel-width segments
    const segments = Math.min(barWidth, 200);
    const segWidth = barWidth / segments;

    // Binary search for starting action index, then scan forward
    const startTime = this.xToTime(area.x);
    let cursor = Math.max(0, this._lowerBound(actions, startTime) - 1);

    ctx.globalAlpha = 0.6;
    for (let s = 0; s < segments; s++) {
      const x = area.x + s * segWidth;
      const timeAtX = this.xToTime(x);

      // Advance cursor to the enclosing interval
      while (cursor < actions.length - 2 && actions[cursor + 1].at < timeAtX) {
        cursor++;
      }

      let speed = 0;
      if (cursor < actions.length - 1 && actions[cursor].at <= timeAtX && actions[cursor + 1].at >= timeAtX) {
        const dt = actions[cursor + 1].at - actions[cursor].at;
        const dp = Math.abs(actions[cursor + 1].pos - actions[cursor].pos);
        speed = dt > 0 ? dp / dt : 0;
      }

      ctx.fillStyle = ActionGraph.speedToColor(speed);
      ctx.fillRect(x, barY, segWidth + 0.5, barHeight);
    }
    ctx.globalAlpha = 1;
  }

  _drawBookmarks(ctx, area) {
    if (typeof this.script.getBookmarks !== 'function') return;
    const bookmarks = this.script.getBookmarks();
    if (bookmarks.length === 0) return;

    ctx.save();
    ctx.setLineDash([6, 4]);
    ctx.lineWidth = 1.5;
    ctx.font = '9px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';

    for (const bm of bookmarks) {
      const x = this.timeToX(bm.at);
      // Skip bookmarks outside current viewport
      if (x < area.x - 10 || x > area.x + area.w + 10) continue;

      // Gold dashed vertical line
      ctx.strokeStyle = 'rgba(255, 215, 0, 0.6)';
      ctx.beginPath();
      ctx.moveTo(x, area.y);
      ctx.lineTo(x, area.y + area.h);
      ctx.stroke();

      // Small label at top
      if (bm.name) {
        ctx.fillStyle = 'rgba(255, 215, 0, 0.8)';
        const label = bm.name.length > 12 ? bm.name.slice(0, 11) + '\u2026' : bm.name;
        ctx.fillText(label, x, area.y - 2);
      }
    }

    ctx.setLineDash([]);
    ctx.restore();
  }

  /**
   * The reference line (setReference): only the visible slice, straight or
   * curved like the real line, thin and faint, no dots.
   */
  _drawReference(ctx, area) {
    const pts = this._reference;
    const { first, last } = this._visibleRange(pts);
    if (!(last > first)) return;
    const n = last - first + 1;
    const xs = new Array(n);
    const ys = new Array(n);
    for (let i = 0; i < n; i++) {
      xs[i] = this.timeToX(pts[first + i].at);
      ys[i] = this.posToY(pts[first + i].pos);
    }
    const tangents = this._splineMode ? this._monotoneTangents(xs, ys) : null;
    const [yLo, yHi] = this._curveYBounds();
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(xs[0], ys[0]);
    for (let i = 0; i < n - 1; i++) {
      const x1 = xs[i], y1 = ys[i], x2 = xs[i + 1], y2 = ys[i + 1];
      if (!tangents) { ctx.lineTo(x2, y2); continue; }
      const dx = x2 - x1;
      const m1 = tangents[i] * dx;
      const m2 = tangents[i + 1] * dx;
      for (let st = 1; st <= 12; st++) {
        const t = st / 12, t2 = t * t, t3 = t2 * t;
        ctx.lineTo(
          x1 + dx * t,
          Math.min(yHi, Math.max(yLo, (2 * t3 - 3 * t2 + 1) * y1 + (t3 - 2 * t2 + t) * m1 + (-2 * t3 + 3 * t2) * y2 + (t3 - t2) * m2)),
        );
      }
    }
    ctx.strokeStyle = this._colors.reference;
    ctx.lineWidth = 2;
    ctx.setLineDash?.([]);
    ctx.stroke();
    ctx.restore();
  }

  /**
   * The Fill with pattern preview (setGhost): a faint band over the filled
   * stretch, then the fill as a dashed light line on a dark underlay, curved
   * like the real line when Curves is on, with small hollow dots once they
   * are far enough apart to tell. Only the visible slice is drawn.
   */
  _drawGhost(ctx, area) {
    const g = this._ghost;
    const pts = g.points;
    ctx.save();

    const bx1 = Math.max(area.x, this.timeToX(g.from));
    const bx2 = Math.min(area.x + area.w, this.timeToX(g.to));
    if (bx2 > bx1) {
      ctx.fillStyle = this._colors.ghostBand;
      ctx.fillRect(bx1, area.y, bx2 - bx1, area.h);
      ctx.strokeStyle = this._colors.ghostEdge;
      ctx.lineWidth = 1;
      for (const t of [g.from, g.to]) {
        const x = this.timeToX(t);
        if (x < area.x || x > area.x + area.w) continue;
        ctx.beginPath();
        ctx.moveTo(x, area.y);
        ctx.lineTo(x, area.y + area.h);
        ctx.stroke();
      }
    }

    const { first, last } = this._visibleRange(pts);
    if (last > first) {
      const n = last - first + 1;
      const xs = new Array(n);
      const ys = new Array(n);
      for (let i = 0; i < n; i++) {
        xs[i] = this.timeToX(pts[first + i].at);
        ys[i] = this.posToY(pts[first + i].pos);
      }
      const tangents = this._splineMode ? this._monotoneTangents(xs, ys) : null;
      const [yLo, yHi] = this._curveYBounds();
      const path = new Path2D();
      path.moveTo(xs[0], ys[0]);
      for (let i = 0; i < n - 1; i++) {
        const x1 = xs[i], y1 = ys[i], x2 = xs[i + 1], y2 = ys[i + 1];
        if (!tangents) { path.lineTo(x2, y2); continue; }
        const dx = x2 - x1;
        const m1 = tangents[i] * dx;
        const m2 = tangents[i + 1] * dx;
        for (let s = 1; s <= 12; s++) {
          const t = s / 12, t2 = t * t, t3 = t2 * t;
          path.lineTo(
            x1 + dx * t,
            Math.min(yHi, Math.max(yLo, (2 * t3 - 3 * t2 + 1) * y1 + (t3 - 2 * t2 + t) * m1 + (-2 * t3 + 3 * t2) * y2 + (t3 - t2) * m2)),
          );
        }
      }
      ctx.strokeStyle = this._colors.ghostUnder;
      ctx.lineWidth = 4;
      ctx.setLineDash?.([]);
      ctx.stroke(path);
      ctx.strokeStyle = this._colors.ghostLine;
      ctx.lineWidth = 2;
      ctx.setLineDash?.([6, 4]);
      ctx.stroke(path);
      ctx.setLineDash?.([]);

      // Dots once the points are at least 6 px apart on average.
      if (n > 1 && (xs[n - 1] - xs[0]) / (n - 1) >= 6) {
        ctx.fillStyle = this._colors.ghostUnder;
        ctx.strokeStyle = this._colors.ghostLine;
        ctx.lineWidth = 1.5;
        for (let i = 0; i < n; i++) {
          ctx.beginPath();
          ctx.arc(xs[i], ys[i], 3, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
      }
    }
    ctx.restore();
  }

  _drawRubberBand(ctx) {
    const r = this._rubberBand;
    const x = Math.min(r.x1, r.x2);
    const y = Math.min(r.y1, r.y2);
    const w = Math.abs(r.x2 - r.x1);
    const h = Math.abs(r.y2 - r.y1);

    ctx.fillStyle = this._colors.rubberBand;
    ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = this._colors.rubberBandBorder;
    ctx.lineWidth = 1;
    ctx.strokeRect(x, y, w, h);
  }

  _drawHoverTooltip(ctx) {
    const action = this.script.actions[this._hoveredIndex];
    if (!action) return;

    const text = `${this._formatTime(action.at)}, pos: ${action.pos}`;
    ctx.font = '11px sans-serif';
    const metrics = ctx.measureText(text);
    const px = 6;
    const py = 4;
    const tw = metrics.width + px * 2;
    const th = 18;

    let tx = this._hoverX - tw / 2;
    let ty = this._hoverY - th - 12;

    // Clamp to canvas bounds
    const dpr = window.devicePixelRatio || 1;
    const cw = this.canvas.width / dpr;
    if (tx < 2) tx = 2;
    if (tx + tw > cw - 2) tx = cw - 2 - tw;
    if (ty < 2) ty = this._hoverY + 12;

    ctx.fillStyle = 'rgba(0, 0, 0, 0.85)';
    ctx.beginPath();
    ctx.roundRect(tx, ty, tw, th, 4);
    ctx.fill();

    ctx.fillStyle = '#fff';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, tx + px, ty + th / 2);
  }

  // --- Helpers ---

  _formatTime(ms) {
    const totalSec = Math.floor(ms / 1000);
    const min = Math.floor(totalSec / 60);
    const sec = totalSec % 60;
    const frac = ms % 1000;

    if (this.viewDurationMs <= 5000) {
      // Show milliseconds for tight zoom
      return `${min}:${String(sec).padStart(2, '0')}.${String(Math.floor(frac / 100))}`;
    }
    return `${min}:${String(sec).padStart(2, '0')}`;
  }

  /**
   * Get canvas-relative coordinates from a MouseEvent.
   */
  getCanvasCoords(e) {
    const rect = this.canvas.getBoundingClientRect();
    return {
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
    };
  }
}

// Until the editor applies the settings: OFS / roa max 400, kinetics min 33.
// The max: the fastest any supported toy moves (device-speed-caps.js FASTEST_DEVICE_CAP, 640).
ActionGraph.speedLimits = { max: 640, min: 33 };

// Zoomed out (Xai, 2026-12-04): under this many pixels a segment on average,
// the short segments are drawn as one bar per pixel column (_denseColumns) and
// the unselected dots are left out (they only overlap at that density).
ActionGraph.DENSE_PX_PER_SEGMENT = 3;
// In a dense stretch, a segment at least this wide (a hold, a gap) is still
// drawn as itself, curved when Curves is on.
ActionGraph.DENSE_LONG_PX = 8;
// Dots closer than this on average (the dot is about 9 px across): unselected
// ones are left out; the selected and the hovered one are still drawn.
ActionGraph.DENSE_DOT_PX = 6;
// Colour codes in a dense column above the 0-255 speed colours.
ActionGraph._DENSE_FAST = 999;
ActionGraph._DENSE_SELECTED = 1000;
