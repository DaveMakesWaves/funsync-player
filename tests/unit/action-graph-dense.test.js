/**
 * @vitest-environment jsdom
 * jsdom on purpose: ActionGraph draws on a real <canvas> element (its 2D
 * context is tests/setup.js's mock) and reads window.devicePixelRatio.
 */
// Xai (Discord #bug-reports, 2026-12-04): the editor with a multi-axis script,
// zoomed out, while playing: "massive slowdown and lag to the point where the
// video and sound stops completely". Measured 2026-12-10 on a 20-minute
// six-axis script at the widest zoom: 16 fps, frames of 375 ms, the main
// thread idle: every segment was two strokes and every point a dot, per lane,
// per frame. Zoomed out past 3 px a segment, the short segments are now one
// bar per pixel column, drawn as one image that is redrawn only when a bar
// changes; overlapping dots are left out. Measured after: 144 fps, 0 frames
// over 50 ms, 0 video frames dropped.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ActionGraph } from '../../renderer/js/action-graph.js';
import { EditableScript } from '../../renderer/js/editable-script.js';

let paths = [];
let OrigPath2D;
let ctx;
beforeEach(() => {
  document.body.innerHTML = '';
  OrigPath2D = globalThis.Path2D;
  paths = [];
  globalThis.Path2D = class {
    constructor() { this.rects = []; this.pts = []; this.arcs = 0; paths.push(this); }
    moveTo(x, y) { this.pts.push([x, y]); }
    lineTo(x, y) { this.pts.push([x, y]); }
    closePath() {}
    arc() { this.arcs++; }
    rect(x, y, w, h) { this.rects.push([x, y, w, h]); }
  };
});
afterEach(() => { globalThis.Path2D = OrigPath2D; });

/** A busy script: a stroke every `periodMs` for `seconds`. */
function busy(seconds, periodMs = 250) {
  const a = [];
  let up = false;
  for (let t = 0; t <= seconds * 1000; t += periodMs) { up = !up; a.push({ at: t, pos: up ? 90 : 10 }); }
  return a;
}

function setup(actions, viewMs) {
  const canvas = document.createElement('canvas');
  const parent = document.createElement('div');
  parent.appendChild(canvas);
  document.body.appendChild(parent);
  canvas.width = 1000;
  canvas.height = 200;
  ctx = canvas.getContext('2d');
  ctx.setLineDash = () => {};
  for (const k of ['stroke', 'fill', 'arc', 'drawImage']) ctx[k].mockClear?.();
  const es = new EditableScript();
  es.loadFromData({ actions });
  const graph = new ActionGraph(canvas, es);
  graph.setViewport(0, viewMs);
  return { graph, es, canvas };
}

const area = (graph) => graph._drawArea();

describe('dense (zoomed out) drawing', () => {
  it('zoomed in: each segment is its own two strokes, as before', () => {
    const { graph } = setup(busy(300), 10000);
    graph._drawConnections(ctx, area(graph));
    expect(ctx.stroke.mock.calls.length).toBeGreaterThan(70);       // ~41 segments x 2
    expect(ctx.drawImage).not.toHaveBeenCalled();
  });

  it('zoomed out on a busy script: no stroke per segment, one image of column bars', () => {
    const { graph } = setup(busy(300), 300000);                      // 1200 segments over ~1000 px
    expect(graph._isDense(1200, area(graph))).toBe(true);
    graph._drawConnections(ctx, area(graph));
    expect(ctx.stroke).not.toHaveBeenCalled();
    expect(ctx.drawImage).toHaveBeenCalledTimes(1);
    const bars = paths.filter((p) => p.rects.length > 0);
    // one dark underlay + one path per colour, a bar per pixel column
    expect(bars.length).toBeLessThan(70);
    const under = bars[0];
    expect(under.rects.length).toBeGreaterThan(900);
  });

  it('a hold wider than 8 px in a dense stretch is still drawn as its own line', () => {
    const a = busy(120);
    const last = a[a.length - 1].at;
    a.push({ at: last + 60000, pos: 50 });                           // a one-minute hold
    a.push(...busy(120).map((p) => ({ at: p.at + last + 60250, pos: p.pos })));
    const { graph } = setup(a, 300000);
    graph._drawConnections(ctx, area(graph));
    expect(ctx.stroke.mock.calls.length).toBe(2);                    // the hold: underlay + colour
  });

  it('a segment two columns wide widens each column by its own part, not its full height', () => {
    const { graph } = setup([{ at: 0, pos: 0 }, { at: 1, pos: 100 }], 300000);
    const cols = graph._denseColumns(area(graph));
    const a = area(graph);
    const x0 = Math.floor(a.x);
    const yTop = graph.posToY(100); const yBottom = graph.posToY(0);
    // from x0+0.5 to x0+2.5: columns 0, 1 and 2 see the line's first quarter, middle and last quarter
    cols.add(x0 + 0.5, yBottom, x0 + 2.5, yTop, 10);
    cols.draw(ctx);
    const colour = paths.find((p) => p.rects.length === 3 && p.rects[0][2] === 3);
    expect(colour).toBeTruthy();
    const heights = colour.rects.map((r) => r[3]);
    const full = yBottom - yTop;
    for (const h of heights) expect(h).toBeLessThan(full * 0.75);   // not the whole height in each
  });

  it('a selected segment takes the selection colour; an over-speed one the over-speed colour', () => {
    const { graph, es } = setup(busy(300), 300000);
    for (let i = 10; i < 20; i++) es.selectedIndices.add(i);
    const styles = [];
    const spy = vi.spyOn(ctx, 'fill').mockImplementation(() => { styles.push(ctx.fillStyle); });
    graph._drawConnections(ctx, area(graph));
    spy.mockRestore();
    expect(styles).toContain(graph._colors.selectedLine);
    const fast = setup([{ at: 0, pos: 0 }, ...busy(300, 50).slice(1)], 300000);   // 1600 units/s
    const s2 = [];
    const spy2 = vi.spyOn(ctx, 'fill').mockImplementation(() => { s2.push(ctx.fillStyle); });
    fast.graph._drawConnections(ctx, area(fast.graph));
    spy2.mockRestore();
    expect(s2).toContain(fast.graph._colors.overSpeed);
  });

  it('nothing changed: the next frame draws the cached image only; an edit repaints', () => {
    const { graph, es } = setup(busy(300), 300000);
    graph._drawConnections(ctx, area(graph));
    const firstPaths = paths.length;
    ctx.fill.mockClear(); ctx.drawImage.mockClear();
    graph._drawConnections(ctx, area(graph));
    expect(ctx.fill).not.toHaveBeenCalled();                         // no repaint
    expect(ctx.drawImage).toHaveBeenCalledTimes(1);
    expect(paths.length).toBe(firstPaths);
    // an edit that moves a point in view
    es.actions[600].pos = es.actions[600].pos > 50 ? 0 : 100;
    ctx.fill.mockClear(); ctx.drawImage.mockClear();
    graph._drawConnections(ctx, area(graph));
    expect(ctx.fill).toHaveBeenCalled();                             // repainted
    expect(ctx.drawImage).toHaveBeenCalledTimes(1);
  });

  it('a new selection or a colour change repaints too', () => {
    const { graph, es } = setup(busy(300), 300000);
    graph._drawConnections(ctx, area(graph));
    es.selectedIndices.add(300); es.selectedIndices.add(301);
    ctx.fill.mockClear();
    graph._drawConnections(ctx, area(graph));
    expect(ctx.fill).toHaveBeenCalled();
    ctx.fill.mockClear();
    graph._drawConnections(ctx, area(graph));
    expect(ctx.fill).not.toHaveBeenCalled();
    graph._colors = { ...graph._colors, selectedLine: '#123456' };
    graph._drawConnections(ctx, area(graph));
    expect(ctx.fill).toHaveBeenCalled();
  });
});

describe('dots when zoomed out', () => {
  it('not crowded: every visible dot is drawn', () => {
    const { graph } = setup(busy(10), 10000);
    graph._drawDots(ctx, area(graph));
    expect(ctx.arc.mock.calls.length).toBe(41);
  });

  it('crowded: the unselected dots are left out; selected and hovered ones are still drawn', () => {
    const { graph, es } = setup(busy(300), 300000);
    es.selectedIndices.add(5); es.selectedIndices.add(6);
    graph.setHover(7, 0, 0);
    graph._drawDots(ctx, area(graph));
    // hovered: 1 arc; each selected: glow + dot = 2 arcs
    expect(ctx.arc.mock.calls.length).toBe(1 + 2 * 2);
  });

  it('clicking a point still finds it when zoomed out (hit testing is unchanged)', () => {
    const { graph, es } = setup(busy(300), 300000);
    const a = es.actions[100];
    expect(graph.hitTestAction(graph.timeToX(a.at), graph.posToY(a.pos), 6)).toBeGreaterThanOrEqual(99);
  });
});
