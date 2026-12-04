/**
 * @vitest-environment node
 * No DOM required — skips jsdom construction. See notes/CLAUDE.md
 * "Test environments" before changing this or adding DOM here.
 */
// Forum #479 (Tasoga, 2026-12-03): the hidden-<video> thumbnail fallback ran
// up to four at a time beside the playing video, which dropped frames and
// stalled. The gate runs one at a time and none while a video plays.
import { describe, it, expect } from 'vitest';
import { createFallbackGate, DEFERRED } from '../../renderer/js/thumb-fallback-gate.js';

function deferred() {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

describe('the thumbnail fallback gate', () => {
  it('runs one grab at a time, in order', async () => {
    const gate = createFallbackGate({ isPlaying: () => false });
    const a = deferred();
    const b = deferred();
    const started = [];
    const pa = gate.run(() => { started.push('a'); return a.promise; });
    const pb = gate.run(() => { started.push('b'); return b.promise; });
    await tick();
    expect(started).toEqual(['a']);
    expect(gate.active).toBe(1);
    expect(gate.waiting).toBe(1);
    a.resolve({ dataUrl: 'A' });
    expect(await pa).toEqual({ dataUrl: 'A' });
    await tick();
    expect(started).toEqual(['a', 'b']);
    b.resolve({ dataUrl: 'B' });
    expect(await pb).toEqual({ dataUrl: 'B' });
    expect(gate.active).toBe(0);
  });

  it('while a video plays, answers DEFERRED at once and never grabs', async () => {
    let grabs = 0;
    const gate = createFallbackGate({ isPlaying: () => true });
    expect(await gate.run(() => { grabs++; return { dataUrl: 'x' }; })).toBe(DEFERRED);
    expect(grabs).toBe(0);
  });

  it('a video that starts while grabs wait defers them, the running one finishes', async () => {
    let playing = false;
    const gate = createFallbackGate({ isPlaying: () => playing });
    const a = deferred();
    let bRan = false;
    const pa = gate.run(() => a.promise);
    const pb = gate.run(() => { bRan = true; return { dataUrl: 'B' }; });
    const pc = gate.run(() => ({ dataUrl: 'C' }));
    await tick();
    playing = true;
    expect(gate.deferWaiting()).toBe(2);
    expect(await pb).toBe(DEFERRED);
    expect(await pc).toBe(DEFERRED);
    a.resolve({ dataUrl: 'A' });
    expect(await pa).toEqual({ dataUrl: 'A' });
    expect(bRan).toBe(false);
  });

  it('playback is read when a waiting grab would start, even without deferWaiting', async () => {
    let playing = false;
    const gate = createFallbackGate({ isPlaying: () => playing });
    const a = deferred();
    const pa = gate.run(() => a.promise);
    const pb = gate.run(() => ({ dataUrl: 'B' }));
    await tick();
    playing = true;
    a.resolve(null);
    await pa;
    expect(await pb).toBe(DEFERRED);
  });

  it('a grab that throws answers null and frees its slot', async () => {
    const gate = createFallbackGate({ isPlaying: () => false });
    expect(await gate.run(() => { throw new Error('decode'); })).toBeNull();
    expect(await gate.run(async () => { throw new Error('decode'); })).toBeNull();
    expect(await gate.run(() => ({ dataUrl: 'ok' }))).toEqual({ dataUrl: 'ok' });
    expect(gate.active).toBe(0);
  });

  it('an isPlaying that throws counts as not playing', async () => {
    const gate = createFallbackGate({ isPlaying: () => { throw new Error('gone'); } });
    expect(await gate.run(() => 'ran')).toBe('ran');
  });
});
