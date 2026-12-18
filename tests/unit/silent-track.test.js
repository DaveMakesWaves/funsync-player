/**
 * @vitest-environment node
 * No DOM required — skips jsdom construction. See notes/CLAUDE.md
 * "Test environments" before changing this or adding DOM here.
 */
// The silent track a script with no video plays over in the full player
// (powerkool, forum #523). The <video> element plays it, so its length is the
// script's and its bytes must be a WAV Chromium opens (probed in Electron 45:
// 4000 Hz 8-bit mono PCM gives the exact duration, seeks and ends).
import { describe, it, expect } from 'vitest';
import {
  scriptLengthMs, silentTrackSeconds, silentWavParts, wavHeader,
  SILENT_TRACK_RATE, SILENT_TRACK_TAIL_SEC, SILENT_TRACK_MAX_SEC,
} from '../../renderer/js/silent-track.js';

const script = (actions, extra = {}) => JSON.stringify({ version: '1.0', actions, ...extra });

describe('scriptLengthMs: the last action\'s time', () => {
  it('the largest `at`, in whatever order the actions come', () => {
    expect(scriptLengthMs(script([{ at: 0, pos: 0 }, { at: 90500, pos: 100 }, { at: 1200, pos: 50 }]))).toBe(90500);
  });

  it('a UTF-8 BOM in front is read through', () => {
    expect(scriptLengthMs('\uFEFF' + script([{ at: 4000, pos: 10 }]))).toBe(4000);
  });

  it('a funscript 2.0 axis that runs longer than the main actions sets the length', () => {
    const text = script([{ at: 1000, pos: 0 }], { axes: [{ id: 'R0', actions: [{ at: 7000, pos: 50 }] }] });
    expect(scriptLengthMs(text)).toBe(7000);
  });

  it('not a script, no actions, or junk times: 0', () => {
    for (const bad of ['', 'nope', '{"actions": []}', script([{ at: 'x' }, { pos: 3 }]), null, undefined]) {
      expect(scriptLengthMs(bad)).toBe(0);
    }
  });
});

describe('silentTrackSeconds: the script, a short tail, within bounds', () => {
  it('the script\'s length plus the tail', () => {
    expect(silentTrackSeconds(90500)).toBeCloseTo(90.5 + SILENT_TRACK_TAIL_SEC, 6);
  });

  it('at least a second; at most the cap', () => {
    expect(silentTrackSeconds(0)).toBe(1);
    expect(silentTrackSeconds(-5)).toBe(1);
    expect(silentTrackSeconds(NaN)).toBe(1);
    expect(silentTrackSeconds(1e12)).toBe(SILENT_TRACK_MAX_SEC);
  });
});

describe('the WAV: a header Chromium reads, then silence', () => {
  const ascii = (bytes, at, n) => String.fromCharCode(...bytes.subarray(at, at + n));

  it('a 44-byte mono 8-bit PCM header at the rate, sizes for the samples', () => {
    const h = wavHeader(12345);
    const v = new DataView(h.buffer);
    expect(h.length).toBe(44);
    expect(ascii(h, 0, 4)).toBe('RIFF');
    expect(v.getUint32(4, true)).toBe(36 + 12345);
    expect(ascii(h, 8, 8)).toBe('WAVEfmt ');
    expect(v.getUint32(16, true)).toBe(16);
    expect(v.getUint16(20, true)).toBe(1);                   // PCM
    expect(v.getUint16(22, true)).toBe(1);                   // mono
    expect(v.getUint32(24, true)).toBe(SILENT_TRACK_RATE);
    expect(v.getUint32(28, true)).toBe(SILENT_TRACK_RATE);   // bytes a second
    expect(v.getUint16(32, true)).toBe(1);
    expect(v.getUint16(34, true)).toBe(8);
    expect(ascii(h, 36, 4)).toBe('data');
    expect(v.getUint32(40, true)).toBe(12345);
  });

  it('the rate is one Chromium plays (it refuses under 3000 Hz)', () => {
    expect(SILENT_TRACK_RATE).toBeGreaterThanOrEqual(3000);
  });

  it('the parts make exactly header + samples bytes, every sample the 8-bit zero line (128)', async () => {
    const seconds = 40.25;                                    // over one 64 KB chunk, not a whole number of them
    const parts = silentWavParts(seconds);
    const samples = Math.ceil(seconds * SILENT_TRACK_RATE);
    const blob = new Blob(parts, { type: 'audio/wav' });
    expect(blob.size).toBe(44 + samples);
    const bytes = new Uint8Array(await blob.arrayBuffer());
    expect(new DataView(bytes.buffer).getUint32(40, true)).toBe(samples);
    expect(bytes.subarray(44).every((b) => b === 128)).toBe(true);
  });

  it('one chunk is shared, not one array per second (an hour is 14.4 MB once the Blob copies it, nothing more here)', () => {
    const parts = silentWavParts(3600);
    const chunks = new Set(parts.slice(1).map((p) => p.buffer));
    expect(chunks.size).toBe(1);
    expect(parts.slice(1).reduce((n, p) => n + p.length, 0)).toBe(3600 * SILENT_TRACK_RATE);
  });

  it('a tiny track still has a sample', () => {
    const parts = silentWavParts(0);
    expect(parts.slice(1).reduce((n, p) => n + p.length, 0)).toBe(1);
  });
});
