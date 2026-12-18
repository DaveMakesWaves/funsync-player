/**
 * @vitest-environment node
 * No DOM required: the engine takes its AudioContext, audio element, devices and timers as fakes
 * (notes/CLAUDE.md "Test environments").
 */
// E-stim audio (lr_x3, Discord #feature-requests, 2026-12-11): a video's e-stim audio file on one chosen sound
// output, in time with the video. ScriptPlayer's feature (AudioFileTimeSource.cs) plus the safety rules it lacks.
// Each test asserts what reaches the output: the gain the device gets, whether the element plays, and which
// output the context is on. Fakes mirror the Web Audio calls the engine makes (setSinkId rejects NotFoundError
// for a missing device, as Electron 45 did in the 2026-12-11 probe).
import { describe, it, expect, beforeEach } from 'vitest';
import {
  estimCandidates, outputChoices, resolveDevice, normaliseEstimSettings, buildUpFactor,
} from '../../renderer/js/estim-audio.js';
import { setup, DEVICES } from './helpers/fake-estim-audio.js';

// --- pure helpers ------------------------------------------------------------------------------------------

describe('estimCandidates: ScriptPlayer\'s names beside the video', () => {
  it('the whole name with an audio extension added first, then the extension swapped', () => {
    const c = estimCandidates('D:/vids/Scene 1.mp4');
    expect(c.slice(0, 2)).toEqual(['D:/vids/Scene 1.mp4.mp3', 'D:/vids/Scene 1.mp4.wav']);
    expect(c).toContain('D:/vids/Scene 1.mp3');
    expect(c.indexOf('D:/vids/Scene 1.mp4.m4a')).toBeLessThan(c.indexOf('D:/vids/Scene 1.mp3'));
    expect(c).toHaveLength(10);
  });
  it('Windows paths keep their folder', () => {
    const c = estimCandidates('C:\\a b\\Scene.mkv');
    expect(c).toContain('C:\\a b\\Scene.mkv.mp3');
    expect(c).toContain('C:\\a b\\Scene.wav');
  });
  // Song.mp3 with Song.flac beside it is one song in two formats: the second one went to the e-stim box
  // (found 2026-12-13 comparing with ScriptPlayer).
  it.each(['mp3', 'wav', 'flac', 'ogg', 'm4a', 'MP3', 'opus'])('an opened .%s takes only the added names, never the same song in another format', (ext) => {
    const p = `C:\\a b\\Song.${ext}`;
    expect(estimCandidates(p)).toEqual(['mp3', 'wav', 'flac', 'ogg', 'm4a'].map((e) => `${p}.${e}`));
  });
  it('nothing for no path or no extension', () => {
    expect(estimCandidates('')).toEqual([]);
    expect(estimCandidates('C:/v/noext')).toEqual([]);
  });
});

describe('outputChoices / resolveDevice: a named output, never Windows\' Default', () => {
  it('leaves out Default, Communications, inputs and id-less entries', () => {
    const c = outputChoices([...DEVICES, { kind: 'audiooutput', deviceId: '', label: '' }]);
    expect(c.map((d) => d.id)).toEqual(['spk', 'usb1']);
  });
  it('finds the saved output by id, else by a label only one output has', () => {
    const c = outputChoices(DEVICES);
    expect(resolveDevice(c, { deviceId: 'usb1' })?.id).toBe('usb1');
    expect(resolveDevice(c, { deviceId: 'old-id', deviceLabel: 'USB Audio (e-stim)' })?.id).toBe('usb1');
    expect(resolveDevice([...c, { id: 'usb2', label: 'USB Audio (e-stim)' }], { deviceId: 'old', deviceLabel: 'USB Audio (e-stim)' })).toBeNull();
    expect(resolveDevice(c, { deviceId: '' })).toBeNull();
    expect(resolveDevice(c, { deviceId: 'gone', deviceLabel: 'Gone' })).toBeNull();
  });
});

describe('normaliseEstimSettings / buildUpFactor', () => {
  it('clamps every value to what the controls allow', () => {
    const s = normaliseEstimSettings({ level: 150, fadeInMs: 0, buildUpPct: -5, delayMs: 37, deviceId: 5 });
    expect(s).toMatchObject({ level: 100, fadeInMs: 100, buildUpPct: 0, delayMs: 25, deviceId: '' });
    expect(normaliseEstimSettings({ delayMs: -9000 }).delayMs).toBe(-2500);
    expect(normaliseEstimSettings(null)).toMatchObject({ level: 70, fadeInMs: 1000, buildUpPct: 0, delayMs: 0 });
  });
  it('a build-up starts at 1 - pct and reaches the full level at the end', () => {
    expect(buildUpFactor(0, 100, 40)).toBeCloseTo(0.6);
    expect(buildUpFactor(50, 100, 40)).toBeCloseTo(0.8);
    expect(buildUpFactor(100, 100, 40)).toBeCloseTo(1);
    expect(buildUpFactor(10, 0, 40)).toBe(1);
    expect(buildUpFactor(10, 100, 0)).toBe(1);
  });
});

// --- the engine --------------------------------------------------------------------------------------------

describe('EstimAudio: off until an output is chosen', () => {
  it('no output set: no context, no element, nothing plays', async () => {
    const w = setup();
    await w.engine.configure({});
    w.engine.load('C:/v/Clip.mp3');
    w.play();
    await w.step();
    expect(w.engine.status).toBe('off');
    expect(w.world.contexts).toHaveLength(0);
    expect(w.world.audios).toHaveLength(0);
  });

  it('no element exists before its routed context (an element alone would play on the default output)', async () => {
    const w = setup();
    w.engine.load('C:/v/Clip.mp3');
    expect(w.world.audios).toHaveLength(0);
    await w.engine.configure({ deviceId: 'usb1', deviceLabel: 'USB Audio (e-stim)' });
    expect(w.world.audios).toHaveLength(1);
    expect(w.audio().sourced).toBe(w.ctx());
    expect(w.audio().src).toBe('file:///C:/v/Clip.mp3');
  });

  it('the context starts on no output at all, then moves to the chosen one', async () => {
    const w = setup();
    await w.engine.configure({ deviceId: 'usb1', deviceLabel: 'USB Audio (e-stim)' });
    expect(w.ctx().opts.sinkId).toEqual({ type: 'none' });
    expect(w.ctx().sinkId).toBe('usb1');
    expect(w.engine.status).toBe('ready');
  });
});

describe('EstimAudio: plays in time, fades in, stops at once', () => {
  let w;
  beforeEach(async () => { w = setup(); await w.ready(); });

  it('play: the file starts at the video time and fades in to the level over the fade-in', async () => {
    w.play(42);
    await w.step();
    expect(w.audio().paused).toBe(false);
    expect(w.audio().currentTime).toBe(42);
    const r = w.ramps();
    expect(r[r.length - 1].v).toBeCloseTo(0.7);                     // 70 % by default
    const start = w.gain().events.find((e) => e.kind === 'set' && e.v === 0 && e.t > 0);
    expect(r[r.length - 1].t - start.t).toBeCloseTo(1.0);           // 1 s fade-in
    expect(w.gain().valueAt(start.t + 0.5)).toBeCloseTo(0.35, 2);   // halfway up
  });

  it('pause: silent within 25 ms, then the element pauses', async () => {
    w.play();
    await w.step();
    w.advance(2000);
    w.video.paused = true;
    w.video.dispatchEvent(new Event('pause'));
    const now = w.ctx().currentTime;
    expect(w.gain().valueAt(now + 0.025)).toBe(0);
    await w.step();
    expect(w.audio().paused).toBe(true);
    expect(w.engine.on).toBe(false);
  });

  it('a seek silences it, and it comes back at the new time with the full fade-in', async () => {
    w.play(10);
    await w.step();
    w.advance(3000);
    w.video.dispatchEvent(new Event('seeking'));
    expect(w.gain().valueAt(w.ctx().currentTime + 0.025)).toBe(0);
    w.video.currentTime = 300;
    w.video.dispatchEvent(new Event('seeked'));
    await w.step();
    expect(w.audio().currentTime).toBe(300);
    const r = w.ramps();
    const last = r[r.length - 1];
    const set0 = [...w.gain().events].reverse().find((e) => e.kind === 'set' && e.v === 0);
    expect(last.v).toBeCloseTo(0.7);
    expect(last.t - set0.t).toBeCloseTo(1.0);
  });

  it('a buffering video (picture stopped, no pause) silences it', async () => {
    w.play();
    await w.step();
    w.advance(2000);
    w.video.readyState = 2;
    await w.step();
    expect(w.engine.on).toBe(false);
    expect(w.gain().valueAt(w.ctx().currentTime + 0.03)).toBe(0);
  });

  it('at any speed but 1x it is silent and says so once; back at 1x it fades in again', async () => {
    w.play();
    await w.step();
    w.video.playbackRate = 1.5;
    w.video.dispatchEvent(new Event('ratechange'));
    await w.step();
    await w.step();
    expect(w.engine.on).toBe(false);
    expect(w.events.filter((e) => e.type === 'rateHeld')).toHaveLength(1);
    w.video.playbackRate = 1;
    await w.step();
    expect(w.engine.on).toBe(true);
    expect(w.ramps().at(-1).v).toBeCloseTo(0.7);
  });

  it('Z: silent while held, fades back in on release', async () => {
    w.play();
    await w.step();
    w.engine.setHeld(true);
    await w.step();
    expect(w.engine.on).toBe(false);
    expect(w.audio().paused).toBe(true);
    w.engine.setHeld(false);
    await w.step();
    expect(w.engine.on).toBe(true);
    const set0 = [...w.gain().events].reverse().find((e) => e.kind === 'set' && e.v === 0);
    expect(w.ramps().at(-1).t - set0.t).toBeCloseTo(1.0);
  });

  it('Stop all: silent at once, and stays silent while a source keeps playing until it is seen paused', async () => {
    w.play();
    await w.step();
    expect(w.engine.stopAll()).toBe(true);
    expect(w.gain().value).toBe(0);
    await w.step();
    await w.step();
    expect(w.engine.on).toBe(false);                  // the video never paused: still silent
    w.video.paused = true;
    await w.step();
    w.play();
    await w.step();
    expect(w.engine.on).toBe(true);                   // a real pause and play: back
  });

  it('the video end and the file end stop it', async () => {
    w.play(10);
    await w.step();
    w.video.ended = true;
    w.video.dispatchEvent(new Event('ended'));
    await w.step();
    expect(w.engine.on).toBe(false);
    w.video.ended = false;
    w.play(599.99);                                    // past the file's end (600 s)
    await w.step();
    expect(w.engine.on).toBe(false);
  });

  it('a headset or the phone (no local player): silent', async () => {
    w.play();
    await w.step();
    w.engine.setPlayer(null);
    await w.step();
    expect(w.engine.on).toBe(false);
    expect(w.audio().paused).toBe(true);
  });
});

describe('EstimAudio: level, build-up, delay, drift', () => {
  it('lowering the level during the fade-in takes it at once; raising ramps up as gently as a fade-in', async () => {
    const w = setup();
    await w.ready();
    w.play();
    await w.step();
    await w.engine.configure({ ...w.engine.settings, level: 30 });
    const now = w.ctx().currentTime;
    expect(w.gain().valueAt(now + 0.05)).toBeCloseTo(0.3);
    expect(w.gain().final).toBeCloseTo(0.3);
    w.advance(200);
    await w.engine.configure({ ...w.engine.settings, level: 80 });
    const r = w.ramps().at(-1);
    expect(r.v).toBeCloseTo(0.8);
    expect(r.t - w.ctx().currentTime).toBeCloseTo(1.0);  // over the 1 s fade-in, never a jump up
    expect(w.gain().valueAt(w.ctx().currentTime + 0.5)).toBeCloseTo(0.55, 2);
    // the ticks during the ramp leave it alone: it arrives at 0.8 one second later, not a creeping re-ramp
    const end = r.t;
    for (let i = 0; i < 5; i++) await w.step();
    expect(w.ramps().at(-1).t).toBeCloseTo(end);
    expect(w.gain().valueAt(end)).toBeCloseTo(0.8);
  });

  it('a build-up starts lower and follows the video time', async () => {
    const w = setup();
    await w.ready();
    await w.engine.configure({ ...w.engine.settings, buildUpPct: 50 });
    w.play(0);
    await w.step();
    expect(w.ramps().at(-1).v).toBeCloseTo(0.7 * 0.5, 2);
    w.advance(1500);
    w.video.currentTime = 300;                          // halfway through 600 s
    w.audio().currentTime = 300;
    await w.step();
    expect(w.gain().final).toBeCloseTo(0.7 * 0.75, 2);
  });

  it('a positive delay plays the audio later; before its 0:00 it waits', async () => {
    const w = setup();
    await w.ready();
    await w.engine.configure({ ...w.engine.settings, delayMs: 500 });
    w.play(0.2);
    await w.step();
    expect(w.engine.on).toBe(false);
    w.video.currentTime = 10;
    await w.step();
    expect(w.engine.on).toBe(true);
    expect(w.audio().currentTime).toBeCloseTo(9.5);
  });

  it('a drift over 150 ms is put back in place with a short re-fade; a small one is left alone', async () => {
    const w = setup();
    await w.ready();
    w.play(10);
    await w.step();
    w.advance(2000);
    w.video.currentTime = 12;
    w.audio().currentTime = 12.1;                       // 100 ms: fine
    await w.step();
    expect(w.audio().currentTime).toBe(12.1);
    w.advance(2000);
    w.video.currentTime = 14;
    w.audio().currentTime = 14.3;                       // 300 ms out
    await w.step();
    expect(w.audio().currentTime).toBe(14);
    const r = w.ramps();
    expect(r.at(-1).v).toBeCloseTo(0.7);
    expect(r.at(-1).t - r.at(-2).t).toBeCloseTo(0.25);  // dip, then a quarter-second fade back
  });
});

describe('EstimAudio: the output going away never means another output', () => {
  it('the chosen output is missing: it never plays, and says so', async () => {
    const w = setup({ present: ['spk'] , devices: DEVICES.filter((d) => d.deviceId !== 'usb1') });
    await w.engine.configure({ deviceId: 'usb1', deviceLabel: 'USB Audio (e-stim)' });
    w.engine.load('C:/v/Clip.mp3');
    w.play();
    await w.step();
    await w.step();
    expect(w.engine.status).toBe('missing');
    expect(w.events.some((e) => e.type === 'deviceMissing')).toBe(true);
    for (const a of w.world.audios) expect(a.plays).toBe(0);
  });

  it('setSinkId refuses (listed but gone): no play, nothing on another output', async () => {
    const w = setup({ present: ['spk'] });               // listed, but setSinkId rejects
    await w.engine.configure({ deviceId: 'usb1', deviceLabel: 'USB Audio (e-stim)' });
    w.engine.load('C:/v/Clip.mp3');
    w.audio()?.dispatchEvent(new Event('canplay'));
    w.play();
    await w.step();
    expect(w.engine.status).toBe('missing');
    expect(w.ctx().sinkId).toEqual({ type: 'none' });
    for (const a of w.world.audios) expect(a.plays).toBe(0);
  });

  it('a device change silences it at once, before the check; unplugged: stays silent and says so', async () => {
    const w = setup();
    await w.ready();
    w.play();
    await w.step();
    w.advance(2000);
    await w.step();
    expect(w.gain().final).toBeCloseTo(0.7);
    w.world.present.delete('usb1');
    w.md.list = DEVICES.filter((d) => d.deviceId !== 'usb1');
    let gainDuringCheck = null;
    const realEnum = w.md.enumerateDevices;
    w.md.enumerateDevices = async () => { gainDuringCheck = w.gain().value; return realEnum(); };
    w.md.dispatchEvent(new Event('devicechange'));
    expect(w.gain().value).toBe(0);                     // hard: no 25 ms tail on a maybe-wrong output
    expect(w.audio().paused).toBe(true);
    await w.step();
    await w.step();
    expect(gainDuringCheck).toBe(0);
    expect(w.engine.status).toBe('missing');
    expect(w.events.some((e) => e.type === 'deviceLost')).toBe(true);
    await w.step();
    expect(w.engine.on).toBe(false);
  });

  it('plugged back in mid-video: stays silent until the player is paused and played again', async () => {
    const w = setup();
    await w.ready();
    w.play();
    await w.step();
    w.world.present.delete('usb1');
    w.md.list = DEVICES.filter((d) => d.deviceId !== 'usb1');
    w.md.dispatchEvent(new Event('devicechange'));
    await w.step();
    await w.step();
    expect(w.engine.status).toBe('missing');
    w.world.present.add('usb1');
    w.md.list = DEVICES;
    w.md.dispatchEvent(new Event('devicechange'));
    await w.step();
    await w.step();
    await w.step();
    expect(w.engine.status).toBe('ready');
    expect(w.engine.on).toBe(false);                   // the video played on: still silent
    w.video.paused = true;
    await w.step();
    w.play();
    await w.step();
    expect(w.engine.on).toBe(true);                    // paused and played: back, with the fade-in
    expect(w.ramps().at(-1).v).toBeCloseTo(0.7);
  });

  it('an unrelated device change: still there, so it fades back in', async () => {
    const w = setup();
    await w.ready();
    w.play();
    await w.step();
    w.md.dispatchEvent(new Event('devicechange'));
    expect(w.gain().value).toBe(0);
    await w.step();
    await w.step();
    expect(w.engine.status).toBe('ready');
    expect(w.engine.on).toBe(true);
    const set0 = [...w.gain().events].reverse().find((e) => e.kind === 'set' && e.v === 0);
    expect(w.ramps().at(-1).t - set0.t).toBeCloseTo(1.0);
    expect(w.events.some((e) => e.type === 'deviceLost')).toBe(false);
  });

  it('the output fails while playing: silent, error said', async () => {
    const w = setup();
    await w.ready();
    w.play();
    await w.step();
    w.ctx().onerror();
    expect(w.gain().value).toBe(0);
    expect(w.engine.status).toBe('error');
    await w.step();
    expect(w.engine.on).toBe(false);
    expect(w.events.some((e) => e.type === 'error')).toBe(true);
  });

  it('found again by its name under a new id', async () => {
    const w = setup({ present: ['spk', 'usb-new'], devices: [...DEVICES.filter((d) => d.deviceId !== 'usb1'), { kind: 'audiooutput', deviceId: 'usb-new', label: 'USB Audio (e-stim)' }] });
    await w.engine.configure({ deviceId: 'usb1', deviceLabel: 'USB Audio (e-stim)' });
    expect(w.engine.status).toBe('ready');
    expect(w.ctx().sinkId).toBe('usb-new');
    expect(w.events.find((e) => e.type === 'deviceIdChanged')).toMatchObject({ id: 'usb-new' });
  });

  it('a file it cannot play is let go and said', async () => {
    const w = setup();
    await w.ready();
    w.audio().dispatchEvent(new Event('error'));
    expect(w.engine.file).toBeNull();
    expect(w.events.find((e) => e.type === 'fileError')).toMatchObject({ file: 'C:/v/Clip.mp3' });
  });
});
