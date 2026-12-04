// ButtplugSync — Reliable sync engine for Buttplug.io devices
// Uses setInterval (not RAF) so it survives tab backgrounding.
// Rate-limited to avoid overwhelming Bluetooth, with dirty-check to skip redundant sends.
//
// Linear strategy:
//   - 'action-boundary' (default): one LinearCmd per funscript action transition,
//     with duration = full stroke length. The device's firmware handles the
//     in-stroke interpolation — no mid-stroke retargeting, much smoother on BLE
//     (Handy / Kiiroo / Fredorch). This matches the semantics of the BLE
//     protocol's "move to X over Y ms" command and avoids the ~10-commands-per-
//     stroke flood the interpolated strategy produces.
//   - 'interpolated' (legacy): re-samples between actions at ~20Hz and sends
//     fresh LinearCmds with the remaining duration. Produces visibly smoother
//     motion on devices that DON'T do their own firmware interpolation, but
//     overwhelms BLE with mid-stroke retargets on devices that do.
//
// Derived-intensity paths (vibration/scalar/rotate inferred from stroke speed)
// stay on the interpolated schedule regardless — those commands don't carry a
// duration and need frequent re-sampling to track stroke speed.

import { getInterpolator, applySpeedLimit, linearInterpolate } from './interpolation.js';
import {
  applyRange,
  applyCutoff,
  applyExtender,
  computeNaturalRange,
  RANGE_EXTENDER_THRESHOLD_PCT,
} from './device-transform-stack.js';
import { clampVideoSyncOffset } from './video-sync-offset.js';
import { AXIS_DEFINITIONS } from './multi-axis.js';
import { StallHold, isProxyStall } from './playback-stall.js';

// Channels starting with A that carry an INTENSITY, not a position: suck (A1)
// and lube (A2) are 'vibrate' axes in multi-axis.js (the valve, A0, is a
// position). They are sent as vibrate / scalar, as suction was while it sat
// on V2. The player feeds them since the block C fix-up (2026-11-06): its
// loader used to drop a `.suck` companion and put lube on V1.
const INTENSITY_AUX_AXES = new Set(
  AXIS_DEFINITIONS.filter((a) => a.type === 'vibrate' && a.tcode.charAt(0) === 'A').map((a) => a.tcode),
);

const TICK_INTERVAL_MS = 40;     // ~25Hz polling — safe for BLE
const MIN_SEND_INTERVAL_MS = 50; // Don't send derived-intensity commands faster than this
const MAX_GAP_MS = 5000;         // Don't send commands for actions more than 5s away
const MIN_POS_DELTA = 0.5;       // Skip sends when position change is < 0.5 (out of 100)
// A speed derived over more time than this since the last send is measured on
// the script instead (the first stroke after a hold or a gap; 2026-11-25).
const MAX_SPEED_WINDOW_MS = 4 * MIN_SEND_INTERVAL_MS;
/** A segment whose ends differ by less than this is a hold (the script stands still). */
const HOLD_FLAT_UNITS = 1;
/** Hybrid's fade during a hold (the setting): full for this long, then down to off over HYBRID_HOLD_FADE_MS. */
export const HYBRID_HOLD_GRACE_MS = 150;
export const HYBRID_HOLD_FADE_MS = 500;

/**
 * How much of Hybrid's position part is left this far into a hold, with
 * "Hybrid fades to off during holds" on (EroScripts #434, 2026-11-23). Pure.
 * @param {number} holdMs
 * @returns {number} 1 → 0
 */
export function hybridHoldFactor(holdMs) {
  if (!(holdMs > HYBRID_HOLD_GRACE_MS)) return 1;
  return Math.max(0, 1 - (holdMs - HYBRID_HOLD_GRACE_MS) / HYBRID_HOLD_FADE_MS);
}

const DEFAULT_LOOKAHEAD_MS = 60;      // BLE round-trip compensation — fire command this far before action
const DEFAULT_MIN_STROKE_MS = 60;     // Floor on stroke duration — clamp sub-BLE-roundtrip strokes up

export class ButtplugSync {
  /**
   * @param {object} opts
   * @param {import('./video-player.js').VideoPlayer} opts.videoPlayer
   * @param {import('./buttplug-manager.js').ButtplugManager} opts.buttplugManager
   * @param {import('./funscript-engine.js').FunscriptEngine} opts.funscriptEngine
   */
  constructor({ videoPlayer, buttplugManager, funscriptEngine }) {
    this.player = videoPlayer;
    this.buttplug = buttplugManager;
    this.funscript = funscriptEngine;

    this._active = false;
    this._intervalId = null;
    this._lastActionIndex = -1;
    this._lastSendTime = 0;       // timestamp of last command sent
    this._lastSentPos = -1;       // last position sent (for dirty check)
    // A hold (EroScripts #434): when it began, the fade step last sent, and the setting.
    this._stillSince = null;
    this._stillStep = null;
    this._hybridHoldFade = false;
    this._actions = null;
    this._vibActions = null;       // separate vibration script actions (multi-axis)
    this._vibActionIndex = -1;
    this._lastVibSendTime = 0;
    this._lastVibSentIntensity = -1;

    // Multi-axis action arrays: tcode → { actions, index, lastSendTime, lastSentValue }
    this._axisActions = new Map();
    // Per-device axis assignment: deviceIndex → tcode (e.g. 'L0', 'R0', 'V0')
    this._axisAssignmentMap = new Map();
    this._invertedDevices = new Set();
    this._vibeModeMap = new Map();          // deviceIndex → 'speed'|'position'|'intensity'
    this._scalarModeMap = new Map();        // deviceIndex → 'speed'|'position'|'intensity'
    this._rotateModeMap = new Map();        // deviceIndex → 'speed'|'position'|'intensity'
    // Flywheel machines. Default 'speed' and NOT 'position': stroke length
    // is mechanically fixed, so a position value would be read as raw power
    // — turning a slow deep stroke into a violent one. Position mode exists
    // only for scripts already converted to power levels.
    this._oscillateModeMap = new Map();
    this._maxIntensityMap = new Map();      // deviceIndex → 0-100 (safety cap for e-stim)
    this._rampUpMap = new Map();            // deviceIndex → true/false
    // Per-device range: linearly remaps script 0-100 into user's
    // configured min-max window. Default {min:0, max:100} = no-op.
    // Applied BEFORE the e-stim safety cap so a 90% range max can still
    // be clipped to a 70% safety ceiling. See device-transform-stack.js
    // §2 for the full composition order.
    this._rangeMap = new Map();             // deviceIndex → {min, max}
    // Per-device output cutoff: a HARD floor/ceiling clamp applied AFTER
    // the range remap. Distinct from _rangeMap — range rescales the whole
    // stroke into a window, cutoff pins out-of-band values to the boundary
    // and leaves in-band values untouched (F4NTY's "commands below 20 are
    // ignored"). Default {min:0, max:100} = no-op. See applyCutoff in
    // device-transform-stack.js and SCOPE-device-cutoff-threshold.md.
    this._cutoffMap = new Map();            // deviceIndex → {min, max}

    // Range Extender state. When enabled, narrow scripts (natural width
    // < threshold) get stretched to 0-100 BEFORE invert/range/safety in
    // the transform stack. Natural range cached per action source so we
    // don't re-scan on every tick.
    this._rangeExtenderEnabled = false;
    this._naturalRange = { min: 0, max: 100 };       // main script
    this._vibScriptNaturalRange = { min: 0, max: 100 };
    // Per-axis natural ranges live on each axis's state entry inside
    // _axisActions, computed when setAxisActions caches the array.
    this._rampUpStartTime = 0;             // timestamp when playback started (for ramp-up calc)
    this._rampUpDuration = 2000;           // ms for ramp-up

    // Interpolation
    this._interpolationMode = 'linear';
    this._interpolator = linearInterpolate;
    this._speedLimit = 0; // 0 = disabled, otherwise pos-units per second
    this._vibInterpolationMode = 'step'; // vibration defaults to step

    // Linear command scheduling. action-boundary fires ONE LinearCmd per
    // funscript action transition; interpolated resends every tick. See
    // module header for the full rationale.
    this._linearStrategy = 'action-boundary';
    this._linearLookaheadMs = DEFAULT_LOOKAHEAD_MS;
    this._minStrokeMs = DEFAULT_MIN_STROKE_MS;

    // Per-device sync offset in ms. NEGATIVE = fire commands earlier
    // (compensate for BLE latency / VR display lag). Applied to every
    // time-read so the sync scheduler thinks the video is slightly
    // further along than it actually is, which causes it to dispatch
    // the action that's coming up.
    this._offsetMs = 0;
    // The current video's own delta (`library.syncOffsets`, #380), added on
    // top of `_offsetMs`. Kept apart so the global slider keeps setting the
    // global value. 0 = no entry = today.
    this._videoOffsetMs = 0;
    // Tracks which action-boundary the linear commands have been dispatched
    // for. Separate from _lastActionIndex (which is also updated by the
    // derived-intensity path) so the two schedules don't clobber each other.
    this._lastLinearSentForIdx = -1;
    // Same per axis — tcode → index we've already sent a LinearCmd for.
    this._axisLastLinearSentIdx = new Map();

    // Custom routing mode — when active, only explicitly assigned devices get commands
    this._customRoutingActive = false;

    // FN-02 (Dave 2026-11-16: "yes everything should shop while a video
    // buffers"). The picture can stop without a 'pause' (a starved source, a
    // seek while playing, an error, a frozen clock, a proxy's stall). Linear
    // devices already stood still on the frozen clock, but vibrate / rotate /
    // oscillate / e-stim outputs kept their last level through it. A stall
    // now turns those off (`stopSustainedOutputs`, never `stopAll`: a
    // stroker is left where it is, no StopDeviceCmd mid-stroke) and sends
    // nothing until the picture moves; 'playing' re-arms as it always has.
    // FN-05: only past a grace window (STALL_GRACE_MS); a hiccup inside it
    // turns nothing off and the outputs carry on as they were.
    this._stall = new StallHold({
      getPlayer: () => this.player,
      onHold: (reason) => this._holdForStall(reason),
      onRelease: () => this._handlePlaying(),
      tag: '[ButtplugSync]',
    });

    // Callbacks
    this.onSyncStatus = null; // (status: 'synced'|'idle') => {}
    this.onCommandSent = null; // () => {} — fires when a command is dispatched (for activity indicator)
  }

  /**
   * Start the sync engine. Call after video and funscript are loaded
   * and a Buttplug device is connected.
   */
  start() {
    if (this._active) return;

    this._active = true;
    this._stall.clear();   // a new player or video: no hold carried over (FN-02)
    this._cacheActions();
    this._bindVideoEvents();

    if (!this.player.paused) {
      this._resetIndex();
      this._resetVibIndex();
      this._lastSentPos = -1;
      this._lastVibSentIntensity = -1;
      this._rampUpStartTime = performance.now();
      this._startScheduler();
    }

    console.log('[ButtplugSync] Started');
  }

  /**
   * Stop the sync engine.
   *
   * Also fires StopDeviceCmd to every connected device. Without this,
   * Vibrate / Rotate / Oscillate outputs persist at their last
   * intensity until the next command — a community-reported bug where
   * devices kept buzzing after switching videos via the queue or Play
   * All. Linear strokes stop on their own at the target position;
   * other outputs need an explicit stop command. Fire-and-forget so a
   * disconnected client doesn't block the transition.
   */
  stop() {
    this._active = false;
    this._stall.clear();
    this._unbindVideoEvents();
    this._stopScheduler();
    this._lastActionIndex = -1;
    this._lastSentPos = -1;
    this._lastSendTime = 0;
    this._vibActionIndex = -1;
    this._lastVibSendTime = 0;
    this._lastVibSentIntensity = -1;
    this._lastLinearSentForIdx = -1;
    this._axisLastLinearSentIdx.clear();

    // Clear the source-change pairing so a later `playing` can't emit a
    // bogus RE-ARMED line for a swap that never completed.
    this._awaitingResume = false;

    this._haltDevices('stop()');

    console.log('[ButtplugSync] Stopped');
  }

  /**
   * Stop every device: each sustained output set to 0 explicitly (vibrate,
   * oscillate, rotate, scalar), then Intiface's stop. Fire-and-forget, so a
   * slow or gone client never holds up the player. `where` goes to the
   * manager for its log.
   *
   * The Lovense Solace (Pro) gets neither: the manager leaves it out
   * (buttplug-manager.js stopStartsMotion). v0.11.0 added the explicit zeros
   * for it (brokenobj #431), on the guess that Intiface's stop did not zero
   * its oscillate speed. That guess was wrong: Intiface turns both into the
   * same command, and brokenobj's check (2026-12-02) showed that command
   * STARTS the toy moving.
   */
  _haltDevices(where) {
    const failed = (what) => (err) => {
      // error, not debug: this is the path that leaves a device running.
      console.error(`[ButtplugSync] ${what} FAILED on ${where} — devices may still be running: ${err?.message || err}`);
    };
    const bp = this.buttplug;
    if (!bp) return;
    if (bp.connected !== false && typeof bp.stopSustainedOutputs === 'function') {
      try { Promise.resolve(bp.stopSustainedOutputs(where)).catch(failed('ZERO-OUTPUTS')); } catch (err) { failed('ZERO-OUTPUTS')(err); }
    }
    if (typeof bp.stopAll === 'function') {
      try { Promise.resolve(bp.stopAll(where)).catch(failed('STOP-ALL')); } catch (err) { failed('STOP-ALL')(err); }
    }
  }

  /**
   * Whether a video is SENDING to the devices right now.
   *
   * An off-clock driver (the pattern Test, a range-slider preview) must not
   * write to devices that playback is driving — two writers on one device
   * leaves whichever loses holding a stale value. A video that is loaded but
   * PAUSED sends nothing (`_handlePause` stopped the scheduler and sent
   * stopAll), so the devices are free then: refusing the Test there was the
   * device-session finding of 2026-11-19 (step 27). A stall mid-play still
   * counts as driving (the player is not paused, or the scheduler runs on).
   * The Test stops itself when play starts (filler-test-player.js).
   */
  isDriving() {
    return !!this._active && (!!this._intervalId || this.player?.paused === false);
  }

  /**
   * Push one position to the devices from OUTSIDE the video clock.
   *
   * Deliberately routed through the same `_sendToDevices` funnel playback
   * uses, so routing, invert, range, cutoff and the safety cap all apply.
   * A test that bypassed the transform stack would tell the user their
   * pattern feels like something it will never feel like.
   *
   * Mirrors playback's two-path split, and the caller is expected to use both:
   * non-linear actuators (vibrate, rotate, oscillate, e-stim) do NOT
   * interpolate — they take an intensity and hold it — so they need the
   * interpolated position resampled every tick. Linear actuators travel to a
   * target over a duration and want one command per keyframe instead. Sending
   * only the keyframes makes a vibrator jump between the extremes with no
   * ramp at all, which is exactly how the first version of the filler test
   * button felt on a Lovense Edge (Dave, 2026-08-21).
   *
   * @param {number} position 0-100
   * @param {number} durationMs time to reach it
   * @param {number} [prevPosition] 0-100, for derived-intensity modes
   * @param {{emitLinear?: boolean}} [opts] emitLinear:false for the tick path
   * @returns {boolean} false when refused (playback owns the devices)
   */
  sendPositionNow(position, durationMs, prevPosition = position, opts = {}) {
    if (this.isDriving()) return false;
    if (!this.buttplug?.connected) return false;
    this._sendToDevices(position, durationMs, prevPosition, {
      sinceLastMs: durationMs,
      emitLinear: opts.emitLinear !== false,
    });
    return true;
  }

  /**
   * Send one LINEAR target from outside the video clock — the keyframe half
   * of the split described on `sendPositionNow`.
   *
   * @returns {boolean} false when refused
   */
  sendLinearNow(position, durationMs, prevPosition = position) {
    if (this.isDriving()) return false;
    if (!this.buttplug?.connected) return false;
    this._sendLinearToDevices(position, durationMs, prevPosition);
    return true;
  }

  /**
   * Move ONE linear device to a position from outside the video clock, for
   * the range-slider live preview.
   *
   * Per-device, unlike `sendLinearNow`, precisely because the range sliders
   * are per-device: dragging device A's minimum should not also jog device B.
   *
   * Applies invert → range → cutoff so 0 and 100 land on the exact boundaries
   * the slider is showing — that IS the feedback being asked for. It
   * deliberately skips the Range Extender, which stretches a script's natural
   * range and has no meaning with no script loaded.
   *
   * @param {number} deviceIndex
   * @param {number} position 0-100, PRE-transform
   * @param {number} durationMs
   * @returns {boolean} false when refused (playback owns the devices, device
   *   gone, or it cannot move linearly)
   */
  previewDevicePosition(deviceIndex, position, durationMs) {
    if (this.isDriving()) return false;
    if (!this.buttplug?.connected) return false;
    const dev = (this.buttplug.devices || []).find((d) => d.index === deviceIndex);
    if (!dev || !dev.canLinear) return false;

    let pos = this._invertedDevices.has(deviceIndex) ? 100 - position : position;
    pos = applyRange(pos, this._rangeMap.get(deviceIndex));
    pos = applyCutoff(pos, this._cutoffMap.get(deviceIndex));
    this.buttplug.sendLinear(deviceIndex, pos, durationMs);
    return true;
  }

  /**
   * Drive ONE flywheel machine (oscillate only) from a position outside the
   * video clock: the Orgasm Switch and Edge Hold loops (Dave, 2026-11-17:
   * machines follow them). Exactly the oscillate branch of _sendToDevices:
   * invert, range and cutoff, the device's oscillate mode ('speed' = the
   * stroke's velocity over `sinceLastMs`), then the Max cap and the ramp-up.
   * The ramp counts from `rampStartMs` (the hold's start), not from the
   * video's start, so a machine never jumps to full speed when a hold
   * begins. Skips the Range Extender, as previewDevicePosition does (it
   * stretches a script's own range; a loop has none).
   *
   * @param {number} deviceIndex
   * @param {number} position 0-100, PRE-transform
   * @param {number} prevPosition 0-100, PRE-transform
   * @param {number} sinceLastMs time since the previous send
   * @param {number} [rampStartMs] performance.now() clock
   * @returns {boolean} false when refused (playback owns the devices, the
   *   device is gone, or it is not an oscillate-only device)
   */
  oscillateNow(deviceIndex, position, prevPosition, sinceLastMs, rampStartMs) {
    if (this._active) return false;
    if (!this.buttplug?.connected) return false;
    const dev = (this.buttplug.devices || []).find((d) => d && d.index === deviceIndex);
    if (!dev || !dev.canOscillate || dev.canLinear) return false;
    const inverted = this._invertedDevices.has(dev.index);
    const range = this._rangeMap.get(dev.index);
    const cutoff = this._cutoffMap.get(dev.index);
    const tf = (v) => applyCutoff(applyRange(inverted ? 100 - v : v, range), cutoff);
    const mode = this._oscillateModeMap.get(dev.index) || 'speed';
    const ms = Number.isFinite(sinceLastMs) && sinceLastMs > 0 ? sinceLastMs : MIN_SEND_INTERVAL_MS;
    let speed = this._computeVibeIntensity(mode, tf(position), tf(prevPosition ?? position), ms);
    const videoRamp = this._rampUpStartTime;
    if (Number.isFinite(rampStartMs)) this._rampUpStartTime = rampStartMs;
    try {
      speed = this._applyScalarSafety(dev.index, speed);
    } finally {
      this._rampUpStartTime = videoRamp;
    }
    this.buttplug.sendOscillate(dev.index, speed);
    return true;
  }

  /**
   * Idle the devices after an off-clock run. Same reasoning as `stop()`:
   * sustained outputs hold their last value until told otherwise.
   */
  stopTestOutput() {
    if (this.isDriving()) return;
    if (this.buttplug?.stopAll) {
      Promise.resolve(this.buttplug.stopAll('a test ended')).catch((err) => {
        console.error(
          `[ButtplugSync] STOP-ALL FAILED after test — devices may still be running: ${err?.message || err}`,
        );
      });
    }
  }

  /**
   * Reload cached actions (e.g. after editor changes).
   */
  reloadActions() {
    this._cacheActions();
    this._lastActionIndex = -1;
    this._lastSentPos = -1;
    this._vibActionIndex = -1;
    this._lastVibSentIntensity = -1;
    this._lastLinearSentForIdx = -1;
    this._axisLastLinearSentIdx.clear();
    for (const [, state] of this._axisActions) {
      state.index = -1;
      state.lastSentValue = -1;
      state.lastSendTime = 0;
    }
  }

  get hasVibScript() {
    return !!this._vibActions;
  }

  /**
   * Set a separate vibration script (multi-axis).
   * When set, vibrate devices use this instead of deriving from the main stroke script.
   * @param {Array<{at: number, pos: number}>} actions
   */
  setVibrationActions(actions) {
    this._vibActions = actions && actions.length >= 2 ? actions : null;
    this._vibActionIndex = -1;
    this._lastVibSentIntensity = -1;
    // Cache natural range so extender can stretch a narrow vib script.
    this._vibScriptNaturalRange = computeNaturalRange(this._vibActions);
  }

  /**
   * Toggle Range Extender (script-side stretch). When enabled, narrow
   * scripts (natural width < 80%) get their action positions stretched
   * to 0-100 BEFORE per-device invert/range/safety transforms apply.
   * See device-transform-stack.js §2 for the composition order and
   * SCOPE-device-settings-expansion.md §4 for the rationale.
   */
  setRangeExtenderEnabled(enabled) {
    this._rangeExtenderEnabled = !!enabled;
  }

  isRangeExtenderEnabled() {
    return this._rangeExtenderEnabled;
  }

  // --- Action cache ---

  _cacheActions() {
    if (this.funscript.isLoaded) {
      this._actions = this.funscript.getActions();
    } else {
      this._actions = null;
    }
    // Cache the main script's natural range whenever actions change.
    // Recomputed on variant switch via reloadActions → _cacheActions.
    //
    // Deliberately the AUTHORED actions, not the played ones. `getActions()`
    // includes gap filler, and the range extender uses this to decide how
    // far to stretch the script — measuring filler would stretch the
    // author's content by a factor derived from content they did not write.
    // The `?? this._actions` fallback is for older injected fakes that
    // predate `getAuthoredActions`. In production `funscript` is always a
    // FunscriptEngine, which has it, so the fallback never fires — and when
    // it does, it reproduces the pre-filler behaviour rather than throwing.
    this._naturalRange = computeNaturalRange(
      this.funscript.isLoaded
        ? (this.funscript.getAuthoredActions?.() ?? this._actions)
        : null,
    );
  }

  // --- Video event wiring ---

  _bindVideoEvents() {
    const video = this.player.video;
    this._onPlaying = () => this._handlePlaying();
    this._onPause = () => this._handlePause();
    this._onSeeked = () => this._handleSeeked();
    this._onEnded = () => this._handleEnded();
    this._onEmptied = () => this._handleSourceChange();
    // FN-02: the picture stops without a 'pause'. Each holds (see _stall).
    this._onWaiting = () => { if (this._active) this._stall.enter('waiting'); };
    this._onStalled = () => { if (this._active) this._stall.enter('stalled'); };
    this._onSeeking = () => { if (this._active) this._stall.enter('seeking'); };
    this._onError = () => { if (this._active) this._stall.enter('error'); };

    video.addEventListener('playing', this._onPlaying);
    video.addEventListener('pause', this._onPause);
    video.addEventListener('seeked', this._onSeeked);
    video.addEventListener('ended', this._onEnded);
    video.addEventListener('emptied', this._onEmptied);
    video.addEventListener('waiting', this._onWaiting);
    video.addEventListener('stalled', this._onStalled);
    video.addEventListener('seeking', this._onSeeking);
    video.addEventListener('error', this._onError);
  }

  _unbindVideoEvents() {
    const video = this.player.video;
    if (this._onPlaying) video.removeEventListener('playing', this._onPlaying);
    if (this._onPause) video.removeEventListener('pause', this._onPause);
    if (this._onSeeked) video.removeEventListener('seeked', this._onSeeked);
    if (this._onEnded) video.removeEventListener('ended', this._onEnded);
    if (this._onEmptied) video.removeEventListener('emptied', this._onEmptied);
    if (this._onWaiting) video.removeEventListener('waiting', this._onWaiting);
    if (this._onStalled) video.removeEventListener('stalled', this._onStalled);
    if (this._onSeeking) video.removeEventListener('seeking', this._onSeeking);
    if (this._onError) video.removeEventListener('error', this._onError);
  }

  /**
   * The video's source was replaced — a manual next/prev, or picking a
   * different video mid-playback.
   *
   * `loadSource()` does `video.src = url; video.load()`, and the HTML media
   * load algorithm sets `paused = true` WITHOUT firing a `pause` event. The
   * video also didn't end, so `ended` doesn't fire either. Neither existing
   * handler ran, and `_tryStartButtplugSync()` then took its `_active` branch
   * into `reloadActions()`, which restarts the scheduler but never stops the
   * device.
   *
   * With a script on the new video the next tick overwrote the value within
   * ~50ms and nobody noticed. WITHOUT one, `_tryStartButtplugSync()` bails at
   * its `isLoaded` check and the device held its last commanded value
   * indefinitely. That is the unfixed half of the community "kept buzzing
   * after switching videos" report — adding stopAll to `stop()` only ever
   * covered the `ended` path (natural end / Play All auto-advance).
   *
   * `emptied` IS fired by the load algorithm whenever an already-loaded
   * source is replaced, which makes it the correct hook. It does not fire on
   * the very first load, when there is nothing to stop anyway.
   *
   * Deliberately does NOT clear `_active` or unbind events: the engine has to
   * re-arm itself for the new video. Both `_handlePlaying()` and
   * `_tryStartButtplugSync()`'s `reloadActions()` branch gate on `_active`,
   * so clearing it here would silence the device until the user reconnected.
   */
  _handleSourceChange() {
    if (!this._active) return;
    this._stall.clear();   // the stopAll below owns every output now
    // Logged at `log` level (forwarded to main.log; `debug` is not) and paired
    // with the RE-ARMED line in _handlePlaying. This hook is new as of
    // 2026-08-06, so if it breaks a previously-working setup the report needs
    // to show whether the stop fired and whether the engine came back.
    const count = this.buttplug?.devices?.length ?? 0;
    console.log(
      `[ButtplugSync] Video source changed — stopping ${count} device(s), ` +
      'holding until the new video plays'
    );
    this._awaitingResume = true;
    this._sourceChangeAt = performance.now();

    this._stopScheduler();
    this.buttplug.stopAll('the video changed');
    this._lastSentPos = -1;
    this._lastVibSentIntensity = -1;
    this._resetIndex();
    this._resetVibIndex();
    this._resetAxisIndices();
    this._lastLinearSentForIdx = -1;
    this._axisLastLinearSentIdx.clear();
    // Re-arm the ramp so the new video eases in from zero rather than picking
    // up at the previous video's intensity. Matters most for a flywheel
    // machine, which has real inertia.
    this._rampUpStartTime = performance.now();
    this._emitStatus('idle');
  }

  _handlePlaying() {
    // 'playing' means the picture moves: a stall hold is over (FN-02). The
    // re-arm below is the one every 'playing' has always run: nothing was
    // stopped on a linear device, so its boundary command is re-sent to the
    // target it already has, and the sustained outputs come back on the next
    // tick (their dirty checks are reset here), eased in by the ramp.
    const stall = this._stall.end('playing');
    if (!this._active) return;
    // FN-05: a hiccup over inside its grace window turned nothing off and
    // moved nowhere: the scheduler is still running on the same targets, so
    // carry on. The re-arm's ramp would take a flywheel or an e-stim box
    // back to zero and up again over 2 s: the stutter the window is for.
    if (stall && !stall.held && !stall.seeked && !this._awaitingResume && this._intervalId) {
      this._emitStatus('synced');
      return;
    }
    this._resetIndex();
    this._resetVibIndex();
    this._resetAxisIndices();
    this._lastSentPos = -1;
    this._lastVibSentIntensity = -1;
    this._lastLinearSentForIdx = -1;
    this._axisLastLinearSentIdx.clear();
    this._rampUpStartTime = performance.now();
    this._startScheduler();
    this._emitStatus('synced');

    // Close the source-change log pair. A STOP line with no matching RE-ARMED
    // line is the exact signature of "devices went dead after I changed video"
    // — the failure mode this hook could plausibly introduce.
    if (this._awaitingResume) {
      this._awaitingResume = false;
      const gap = Math.round(performance.now() - (this._sourceChangeAt || 0));
      console.log(`[ButtplugSync] RE-ARMED after source change (${gap}ms gap)`);
      // Cached actions are refreshed by reloadActions(), which app.js only
      // calls when a script is loaded for the NEW video. If none was, the
      // scheduler is about to drive the previous video's actions against the
      // new timeline. Pre-existing, but this is where it would surface.
      if (this.funscript && !this.funscript.isLoaded && this._actions?.length) {
        console.warn(
          '[ButtplugSync] Re-armed with no funscript loaded for the new video — ' +
          `still holding ${this._actions.length} action(s) from the previous one.`
        );
      }
    }
  }

  _handlePause() {
    if (!this._active) return;
    // A proxy reports a STALL as a 'pause' (the player pop-out, the headset):
    // hold, as the inline element's 'waiting' does, rather than stopAll, so a
    // stroker is not stopped mid-stroke on every pop-out seek (FN-02). Its
    // 'playing' re-arms.
    if (isProxyStall(this.player?.video)) {
      this._stall.enter('proxy');
      return;
    }
    this._stall.clear('pause');
    this._stopScheduler();
    this._haltDevices('pause');
    this._lastSentPos = -1;
    this._lastVibSentIntensity = -1;
    this._emitStatus('idle');
  }

  _handleSeeked() {
    if (!this._active) return;
    this._resetIndex();
    this._lastSentPos = -1;
    this._resetVibIndex();
    this._resetAxisIndices();
    this._lastVibSentIntensity = -1;
    this._lastLinearSentForIdx = -1;
    this._axisLastLinearSentIdx.clear();
    this._rampUpStartTime = performance.now(); // reset ramp-up on seek
  }

  _handleEnded() {
    if (!this._active) return;
    this._stall.clear();
    this._stopScheduler();
    this._haltDevices('ended');
    this._lastSentPos = -1;
    this._lastVibSentIntensity = -1;
    this._emitStatus('idle');
  }

  /**
   * A stall hold began (FN-02): turn every sustained output off and leave
   * position alone. Not `stopAll()`: that is a StopDeviceCmd to a stroker
   * mid-stroke on every seek while playing. Fire-and-forget like stop(), so
   * a slow client does not hold up the event.
   */
  _holdForStall(reason) {
    const timeMs = Math.round((Number(this.player?.currentTime) || 0) * 1000);
    console.log(`[ButtplugSync] picture stopped (${reason}) at ${timeMs}ms — sustained outputs off until it moves`);
    if (!this.buttplug?.connected || typeof this.buttplug.stopSustainedOutputs !== 'function') return;
    // Called now, not deferred: each device's first zero leaves in this task,
    // before any tick a quick 'playing' could run.
    const failed = (err) => {
      // error, not debug: this is the path that leaves a motor running.
      console.error(`[ButtplugSync] stall stop FAILED — outputs may still be running: ${err?.message || err}`);
    };
    try {
      Promise.resolve(this.buttplug.stopSustainedOutputs(`picture stopped: ${reason}`)).catch(failed);
    } catch (err) {
      failed(err);
    }
  }

  // --- Scheduler (setInterval — survives tab backgrounding) ---

  /**
   * Find the action index just before the current video time.
   */
  _resetIndex() {
    if (!this._actions || this._actions.length === 0) {
      this._lastActionIndex = -1;
      return;
    }

    const timeMs = this._currentTimeMs();

    let lo = 0;
    let hi = this._actions.length - 1;
    let result = -1;

    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      if (this._actions[mid].at <= timeMs) {
        result = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }

    this._lastActionIndex = result;
  }

  _resetVibIndex() {
    if (!this._vibActions || this._vibActions.length === 0) {
      this._vibActionIndex = -1;
      return;
    }
    const timeMs = this._currentTimeMs();
    let lo = 0;
    let hi = this._vibActions.length - 1;
    let result = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      if (this._vibActions[mid].at <= timeMs) {
        result = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    this._vibActionIndex = result;
  }

  _resetAxisIndices() {
    const timeMs = this._currentTimeMs();
    for (const [, state] of this._axisActions) {
      let lo = 0, hi = state.actions.length - 1, result = -1;
      while (lo <= hi) {
        const mid = (lo + hi) >>> 1;
        if (state.actions[mid].at <= timeMs) { result = mid; lo = mid + 1; }
        else hi = mid - 1;
      }
      state.index = result;
      state.lastSentValue = -1;
      state.lastSendTime = 0;
    }
  }

  _startScheduler() {
    if (this._intervalId) return;

    this._intervalId = setInterval(() => {
      if (!this._active || this.player.paused) return;
      // FN-02: the picture is not moving. Send nothing: the sustained outputs
      // were turned off when the hold began, and a linear device stands on
      // the frozen clock as it would have anyway.
      if (this._stall.sample()) return;
      this._sendPendingActions();
      if (this._vibActions) this._sendPendingVibActions();
      if (this._axisActions.size > 0) this._sendPendingAxisActions();
    }, TICK_INTERVAL_MS);
  }

  _stopScheduler() {
    if (this._intervalId) {
      clearInterval(this._intervalId);
      this._intervalId = null;
    }
  }

  /**
   * Core scheduling loop — runs every TICK_INTERVAL_MS.
   *
   * Splits into two schedules:
   *   1. Linear: action-boundary OR interpolated, depending on _linearStrategy.
   *      Action-boundary fires ONE LinearCmd per funscript action transition;
   *      the device's firmware handles in-stroke interpolation. Interpolated
   *      resends at tick-rate with remaining duration (legacy).
   *   2. Derived intensity (vibration/scalar/rotate inferred from stroke
   *      speed): always on the interpolated schedule, rate-limited to
   *      MIN_SEND_INTERVAL_MS. These commands have no duration field and
   *      need frequent re-sampling to track the stroke.
   */
  _sendPendingActions() {
    if (!this._actions || this._actions.length < 2) return;
    if (!this.buttplug.connected) return;

    const now = performance.now();
    const timeMs = this._currentTimeMs();

    // ---- Linear scheduling ----
    if (this._linearStrategy === 'action-boundary') {
      this._dispatchLinearAtBoundary(timeMs);
    } else {
      // Legacy interpolated mode — fall through to the same path as derived
      // below but also emit linear from it.
    }

    // ---- Derived intensity + (legacy) interpolated linear ----
    // Rate limit — don't send faster than MIN_SEND_INTERVAL_MS
    if (now - this._lastSendTime < MIN_SEND_INTERVAL_MS) return;

    // Catch up index for position tracking
    while (this._lastActionIndex + 1 < this._actions.length &&
           this._actions[this._lastActionIndex + 1].at <= timeMs) {
      this._lastActionIndex++;
    }

    // The segment the script is in NOW. In Per-stroke (action-boundary) mode
    // _dispatchLinearAtBoundary moves _lastActionIndex up to its lookahead
    // EARLY, so a stroker gets its next keyframe in time; the derived outputs
    // follow the script at the real time and must not take that early step:
    // 60 ms before every action they read the NEXT segment, so a move into a
    // hold settled to 0 a lookahead early, and a 100 ms snap out of a hold on
    // Dave's Lovense Edge (2026-11-25) buzzed for one tick or not at all.
    let currIdx = this._lastActionIndex;
    while (currIdx >= 0 && this._actions[currIdx].at > timeMs) currIdx--;

    // Check we're within the action range
    if (currIdx < 0) return;
    const nextIdx = currIdx + 1;
    const currAction = this._actions[currIdx];
    // After the last action the script stands still at its last position.
    if (nextIdx >= this._actions.length) { this._settleStill(currAction.pos, now); return; }

    const nextAction = this._actions[nextIdx];
    const duration = Math.max(MIN_SEND_INTERVAL_MS, nextAction.at - timeMs);

    // Skip if next action is too far away (avoids very slow moves during gaps);
    // the derived outputs settle as for a hold.
    if (duration > MAX_GAP_MS) { this._settleStill(currAction.pos, now); return; }

    // A hold: the script stands still, so nothing moving is sent, and every
    // speed-derived output would keep its last moving value for the whole
    // hold (EroScripts #434: "the vibrations continue at the position level").
    if (Math.abs(nextAction.pos - currAction.pos) < HOLD_FLAT_UNITS) { this._settleStill(currAction.pos, now); return; }

    // Compute interpolated position at current time
    if (!this._actions || !this._interpolator) return;
    let targetPos = this._interpolator(this._actions, timeMs);
    if (targetPos === null) return;

    // Apply speed limit
    if (this._speedLimit > 0 && this._lastSentPos >= 0) {
      const deltaMs = now - this._lastSendTime;
      targetPos = applySpeedLimit(targetPos, this._lastSentPos, deltaMs, this._speedLimit);
    }

    // Dirty check — skip if position barely changed (but always send first command)
    if (this._lastSentPos >= 0 && Math.abs(targetPos - this._lastSentPos) < MIN_POS_DELTA) return;

    let prevPos = this._lastSentPos >= 0 ? this._lastSentPos : targetPos;
    // In action-boundary mode, skip linear emission here — it was handled above.
    const emitLinear = this._linearStrategy !== 'action-boundary';
    // Elapsed time since the LAST SEND, which is the only correct denominator
    // for a velocity derived from (targetPos - lastSentPos). `duration` above
    // is the time to the NEXT ACTION — right for LinearCmd's "reach this
    // position in N ms", wrong for speed, and mixing them is what made
    // derived intensity ramp within every stroke. See _computeVibeIntensity.
    let sinceLastMs = this._lastSendTime > 0
      ? Math.max(1, now - this._lastSendTime)
      : MIN_SEND_INTERVAL_MS;
    // Out of a hold or a long silence: the last send was the hold's level,
    // sent ONCE at its start (_settleStill), so the time since it spans the
    // whole hold and the first stroke after it read near 0 (a 600 u/s snap out
    // of a 3.9 s hold sent 1 % on Dave's Lovense Edge, 2026-11-25). Measure the
    // stroke itself over the last tick of script time, from no earlier than
    // the action it left (the hold's end), in real time at the playback rate.
    if (this._stillSince != null || sinceLastMs > MAX_SPEED_WINDOW_MS) {
      const backT = Math.max(timeMs - MIN_SEND_INTERVAL_MS, currAction.at);
      const back = backT < timeMs ? this._interpolator(this._actions, backT) : null;
      if (Number.isFinite(back)) {
        const rate = this.player?.playbackRate > 0 ? this.player.playbackRate : 1;
        prevPos = back;
        sinceLastMs = Math.max(1, (timeMs - backT) / rate);
      }
    }
    this._sendToDevices(targetPos, duration, prevPos, { emitLinear, sinceLastMs });
    this._lastSendTime = now;
    this._lastSentPos = targetPos;
    this._stillSince = null;
    this._stillStep = null;
    if (this.onCommandSent) this.onCommandSent();
  }

  /**
   * The script stands still (a hold, a gap, or past its last action). Before
   * 2026-11-23 nothing was sent then, so vibrate / rotate / e-stim kept the
   * last MOVING value for the whole hold: 16 % in Speed mode, 45 % in Hybrid,
   * on the test script (EroScripts #434). Now the outputs are sent as the
   * script stands: Speed 0, Position its level, Hybrid its position part
   * (faded to off over HYBRID_HOLD_FADE_MS when "Hybrid fades to off during
   * holds" is on). Linear is left alone (a stroker simply stays put), and so
   * are flywheel machines (Oscillate): stopping one on every hold would mean
   * a jump back to speed after it, which needs its own ramp first.
   * Sent once per fade step, not every tick.
   * @param {number} pos the script's position, 0-100
   * @param {number} now performance.now()
   */
  _settleStill(pos, now) {
    if (this._lastSentPos < 0) { this._stillSince = null; this._stillStep = null; }
    if (this._stillSince == null) this._stillSince = now;
    const factor = this._hybridHoldFade ? hybridHoldFactor(now - this._stillSince) : 1;
    const step = Math.round(factor * 20);
    if (this._stillStep === step) return;
    this._stillStep = step;
    this._sendToDevices(pos, MIN_SEND_INTERVAL_MS, pos, {
      emitLinear: false, sinceLastMs: MIN_SEND_INTERVAL_MS, holdFactor: factor, still: true,
    });
    this._lastSendTime = now;
    this._lastSentPos = pos;
  }

  /** "Hybrid fades to off during holds" (Devices ▸ Buttplug ▸ Output tuning; player.hybridHoldFade). */
  setHybridHoldFade(on) {
    this._hybridHoldFade = on === true;
    this._stillStep = null; // the next still tick sends at the new setting
  }

  getHybridHoldFade() {
    return this._hybridHoldFade;
  }

  /**
   * Action-boundary linear scheduler. Fires ONE LinearCmd per action
   * transition with the full stroke duration, pre-scheduled by
   * _linearLookaheadMs to compensate for BLE round-trip. The Handy and
   * similar BLE strokers handle their own in-stroke interpolation, so
   * one command per stroke produces the smoothest motion.
   */
  _dispatchLinearAtBoundary(timeMs) {
    if (!this._actions || this._actions.length < 2) return;
    const lookahead = this._linearLookaheadMs || 0;

    // Advance through any action boundaries we've crossed this tick (plus
    // any we're about to cross within the lookahead window).
    while (this._lastActionIndex + 1 < this._actions.length &&
           this._actions[this._lastActionIndex + 1].at - lookahead <= timeMs) {
      this._lastActionIndex++;
    }

    if (this._lastActionIndex < 0) return;
    const nextIdx = this._lastActionIndex + 1;
    if (nextIdx >= this._actions.length) return;

    // Already dispatched for this boundary? Nothing to do until we cross
    // the next one.
    if (this._lastLinearSentForIdx >= nextIdx) return;

    const currentAction = this._actions[this._lastActionIndex];
    const nextAction = this._actions[nextIdx];
    const strokeDuration = nextAction.at - currentAction.at;

    // Skip silent gaps — don't slow-crawl the device to a position that's
    // seconds away.
    if (strokeDuration > MAX_GAP_MS) {
      this._lastLinearSentForIdx = nextIdx;
      return;
    }

    // Coalesce sub-BLE-roundtrip strokes: the device can't honor
    // 20ms "move and arrive" commands over BLE. Floor the duration at
    // _minStrokeMs so the device has time to actually execute.
    const duration = Math.max(this._minStrokeMs || 0, strokeDuration);

    const prevPos = this._lastSentPos >= 0 ? this._lastSentPos : currentAction.pos;
    this._sendLinearToDevices(nextAction.pos, duration, prevPos);
    this._lastLinearSentForIdx = nextIdx;
    // Deliberately do NOT mutate _lastSentPos here — that field feeds the
    // derived-intensity path's dirty check + speed-limit calc, and the
    // derived path tracks interpolated position, not action targets.
    if (this.onCommandSent) this.onCommandSent();
  }

  /**
   * Emit LinearCmd to every linear-capable device that the main stroke
   * script should drive. Separate from _sendToDevices so the derived
   * path can opt out of linear emission (action-boundary gating).
   */
  _sendLinearToDevices(position, durationMs, prevPosition) {
    const devices = this.buttplug.devices;
    // Range Extender is script-side, applied ONCE per send-call so
    // every device sees the same stretched input. Per-device transforms
    // (invert, range) layer on top per the stack order.
    const stretched = applyExtender(
      position, this._naturalRange,
      this._rangeExtenderEnabled, RANGE_EXTENDER_THRESHOLD_PCT,
    );
    for (const dev of devices) {
      if (!dev.canLinear) continue;
      const assigned = this._axisAssignmentMap.get(dev.index);
      if (assigned && assigned !== 'L0') continue;
      if (this._customRoutingActive && !assigned) continue;
      const inverted = this._invertedDevices.has(dev.index);
      let pos = inverted ? 100 - stretched : stretched;
      // Apply per-device range AFTER extender + invert, BEFORE send.
      // Default {0,100} is a true no-op (existing users unaffected).
      // See device-transform-stack.js §2 for composition order rationale.
      pos = applyRange(pos, this._rangeMap.get(dev.index));
      pos = applyCutoff(pos, this._cutoffMap.get(dev.index));
      this.buttplug.sendLinear(dev.index, pos, durationMs);
    }
  }

  /**
   * Send commands to all connected devices.
   * @param {number} position — target position 0–100
   * @param {number} durationMs — time to reach position
   * @param {number} prevPosition — previous position 0–100
   * @param {{emitLinear?: boolean}} [opts] — emitLinear:false skips linear
   *        emission (used when action-boundary scheduler already handled it)
   */
  _sendToDevices(position, durationMs, prevPosition, opts = {}) {
    const emitLinear = opts.emitLinear !== false;
    // Time actually elapsed since the previous send. Derived-intensity modes
    // MUST divide by this, not by `durationMs` — see _computeVibeIntensity.
    // Falls back to the tick interval so older call sites keep working.
    const holdFactor = Number.isFinite(opts.holdFactor) ? opts.holdFactor : 1;
    const still = opts.still === true;
    const sinceLastMs = Number.isFinite(opts.sinceLastMs) && opts.sinceLastMs > 0
      ? opts.sinceLastMs
      : MIN_SEND_INTERVAL_MS;
    const devices = this.buttplug.devices;
    // Range Extender applied once before per-device transforms — same
    // stretched input shared across all devices in this send-call.
    const stretchedPos = applyExtender(
      position, this._naturalRange,
      this._rangeExtenderEnabled, RANGE_EXTENDER_THRESHOLD_PCT,
    );
    const stretchedPrev = applyExtender(
      prevPosition, this._naturalRange,
      this._rangeExtenderEnabled, RANGE_EXTENDER_THRESHOLD_PCT,
    );

    for (const dev of devices) {
      // Skip devices assigned to a specific axis — they're driven by _sendPendingAxisActions
      const assigned = this._axisAssignmentMap.get(dev.index);
      if (assigned && assigned !== 'L0') continue;

      // In custom routing mode, only devices explicitly assigned to L0 get main script
      // (unassigned devices should not receive any commands)
      if (this._customRoutingActive && !assigned) continue;

      const inverted = this._invertedDevices.has(dev.index);
      const range = this._rangeMap.get(dev.index);
      const cutoff = this._cutoffMap.get(dev.index);
      // Invert then range then cutoff on BOTH position and prevPosition so
      // derived calculations (vibe/scalar/rotate velocity, mode logic) see
      // the same transformed values. Without transforming prevPos too, the
      // speed-mode velocity calc would mix raw and ranged units.
      const pos = applyCutoff(applyRange(inverted ? 100 - stretchedPos : stretchedPos, range), cutoff);
      const prevPos = applyCutoff(applyRange(inverted ? 100 - stretchedPrev : stretchedPrev, range), cutoff);

      if (dev.canLinear && emitLinear) {
        this.buttplug.sendLinear(dev.index, pos, durationMs);
      }
      // Only drive vibrate from main script if no separate vib script is loaded
      // `!dev.canOscillate` gives Oscillate precedence on hardware exposing
      // both (some Lovense): it is the more specific actuator, and driving
      // both would fight over one motor.
      if (dev.canVibrate && !dev.canOscillate && !this._vibActions) {
        const mode = this._vibeModeMap.get(dev.index) || 'speed';
        let intensity = this._computeVibeIntensity(mode, pos, prevPos, sinceLastMs, holdFactor);
        if (this._hasSafetyControls(dev)) intensity = this._applyScalarSafety(dev.index, intensity);
        this.buttplug.sendVibrate(dev.index, intensity);
      }
      // E-stim / scalar devices (skip if dedicated vib script is loaded — vib path drives them)
      if (dev.canScalar && !this._vibActions) {
        const mode = this._scalarModeMap.get(dev.index) || 'position';
        let intensity = this._computeVibeIntensity(mode, pos, prevPos, sinceLastMs, holdFactor);
        intensity = this._applyScalarSafety(dev.index, intensity);
        this.buttplug.sendScalar(dev.index, intensity);
      }
      // Flywheel machines. Routed through the SCALAR safety path, not the
      // vibrate one: vibrate has no cap and no ramp, while a machine needs
      // both — full power is dangerous and a flywheel has real inertia.
      // Same treatment e-stim gets, for the same reason.
      //
      // `!dev.canLinear`: position wins on hardware exposing both on one
      // motor (Lovense Solace Pro, Kinky Makers OSSM: feature 0 carries
      // hw_position_with_duration AND oscillate in the Buttplug device
      // config). Driving both sent a LinearCmd per stroke and a speed every
      // tick to the same motor, and they fought (brokenobj #379: "jerky").
      // The position command is the one that follows the script.
      if (dev.canOscillate && !dev.canLinear && !this._vibActions && !still) {
        const mode = this._oscillateModeMap.get(dev.index) || 'speed';
        let speed = this._computeVibeIntensity(mode, pos, prevPos, sinceLastMs);
        speed = this._applyScalarSafety(dev.index, speed);
        this.buttplug.sendOscillate(dev.index, speed);
      }
      // Rotation devices
      if (dev.canRotate) {
        const mode = this._rotateModeMap.get(dev.index) || 'speed';
        if (mode === 'position') {
          const clockwise = pos < 50;
          let speed = pos < 50 ? ((50 - pos) / 50) * 100 : ((pos - 50) / 50) * 100;
          if (this._hasSafetyControls(dev)) speed = this._applyScalarSafety(dev.index, speed);
          this.buttplug.sendRotate(dev.index, speed, clockwise);
        } else {
          let intensity = this._computeVibeIntensity(mode, pos, prevPos, sinceLastMs, holdFactor);
          if (this._hasSafetyControls(dev)) intensity = this._applyScalarSafety(dev.index, intensity);
          const clockwise = pos >= prevPos;
          this.buttplug.sendRotate(dev.index, intensity, clockwise);
        }
      }
    }
  }

  /**
   * Apply e-stim safety: max intensity cap + ramp-up.
   * @param {number} deviceIndex
   * @param {number} intensity — raw intensity 0–100
   * @returns {number} capped and ramped intensity 0–100
   */
  /**
   * Does this device show the Max / Ramp controls in the UI?
   *
   * connection-panel.js renders them for `canScalar || canOscillate`. The
   * cap is applied ONLY where the user can see and change it — otherwise a
   * plain vibrator, which has no slider at all, would be silently held at
   * the 70%% default with no way to raise it. One user's bug must not become
   * everyone's.
   */
  /** Shorthand: cap+ramp when the device shows the controls, else pass through. */
  _safe(dev, value) {
    return this._hasSafetyControls(dev) ? this._applyScalarSafety(dev.index, value) : value;
  }

  _hasSafetyControls(dev) {
    return !!(dev && (dev.canScalar || dev.canOscillate));
  }

  /**
   * Apply the user's Max cap and ramp-up.
   *
   * Named `Scalar` because e-stim was the first thing that needed it, and
   * until 2026-08-16 it was ONLY reached from the scalar and oscillate
   * paths. On a device exposing several outputs that made the single "Max"
   * slider a lie: tintinfernando13's JoyHub Mirage 3 reports Vibrate,
   * Rotate AND E-Stim, he set Max to 65%%, and the suction he was actually
   * complaining about came out of the uncapped vibrate path at full script
   * value with no ramp either. "I've tried changing the percentages, but
   * it's still the same" was literally true.
   *
   * Now reached from vibrate and rotate as well, gated on
   * `_hasSafetyControls`. A control presented per-device must act
   * per-device.
   */
  _applyScalarSafety(deviceIndex, intensity) {
    // Apply max intensity cap
    const maxCap = this._maxIntensityMap.get(deviceIndex);
    const cap = maxCap !== undefined ? maxCap : 70; // default 70% for e-stim
    intensity = Math.min(intensity, cap);

    // Apply ramp-up if enabled
    const rampEnabled = this._rampUpMap.get(deviceIndex);
    if (rampEnabled !== false) { // default on
      const elapsed = performance.now() - this._rampUpStartTime;
      if (elapsed < this._rampUpDuration) {
        const rampFactor = elapsed / this._rampUpDuration;
        intensity *= rampFactor;
      }
    }

    return Math.max(0, Math.min(100, intensity));
  }

  /**
   * Send vibration commands from the dedicated vibration script.
   * The vib funscript uses pos 0-100 as vibration intensity directly.
   */
  _sendPendingVibActions() {
    if (!this._vibActions || this._vibActions.length < 2) return;
    if (!this.buttplug.connected) return;

    const now = performance.now();
    const timeMs = this._currentTimeMs();

    if (now - this._lastVibSendTime < MIN_SEND_INTERVAL_MS) return;

    // Catch up
    while (this._vibActionIndex + 1 < this._vibActions.length &&
           this._vibActions[this._vibActionIndex + 1].at <= timeMs) {
      this._vibActionIndex++;
    }

    if (this._vibActionIndex < 0 || this._vibActionIndex >= this._vibActions.length) return;

    const action = this._vibActions[this._vibActionIndex];
    const intensity = Math.max(0, Math.min(100, action.pos));

    // Dirty check
    if (Math.abs(intensity - this._lastVibSentIntensity) < MIN_POS_DELTA) return;

    const devices = this.buttplug.devices;
    for (const dev of devices) {
      // Skip devices assigned to non-default axes — they're driven by _sendPendingAxisActions
      const assigned = this._axisAssignmentMap.get(dev.index);
      if (assigned && assigned !== 'L0' && assigned !== 'V0') continue;
      if (this._customRoutingActive && !assigned) continue;

      // Range Extender on the vib script uses its own natural range
      // (vib scripts can have different dynamics than the main stroke).
      // Stretched value then feeds the per-device range remap. Vib
      // script doesn't invert (single-axis vib funscripts have no
      // direction concept).
      const stretchedVib = applyExtender(
        intensity, this._vibScriptNaturalRange,
        this._rangeExtenderEnabled, RANGE_EXTENDER_THRESHOLD_PCT,
      );
      const ranged = applyCutoff(
        applyRange(stretchedVib, this._rangeMap.get(dev.index)),
        this._cutoffMap.get(dev.index),
      );
      if (dev.canVibrate) {
        this.buttplug.sendVibrate(
          dev.index,
          this._hasSafetyControls(dev) ? this._applyScalarSafety(dev.index, ranged) : ranged,
        );
      }
      if (dev.canScalar) {
        const scalarIntensity = this._applyScalarSafety(dev.index, ranged);
        this.buttplug.sendScalar(dev.index, scalarIntensity);
      }
    }

    this._lastVibSendTime = now;
    this._lastVibSentIntensity = intensity;
  }

  /**
   * Send pending multi-axis actions to devices assigned to those axes.
   * Each axis has independent action tracking.
   *
   * Linear-family axes (L, A) and custom-routed linear devices go through
   * the action-boundary scheduler for the same smoothness reasons as the
   * main stroke script. Vibration/rotate/scalar axes stay on the
   * interpolated tick-rate schedule (those commands have no duration
   * field and need re-sampling).
   */
  _sendPendingAxisActions() {
    if (!this.buttplug.connected) return;

    const now = performance.now();
    const timeMs = this._currentTimeMs();
    const devices = this.buttplug.devices;

    for (const [tcode, state] of this._axisActions) {
      if (!state.actions || state.actions.length < 2) continue;

      // L, R, V, A, C (custom); A1 / A2 drive an intensity like V.
      const featureType = INTENSITY_AUX_AXES.has(tcode) ? 'V' : tcode.charAt(0);
      const useActionBoundary = this._linearStrategy === 'action-boundary' &&
        (featureType === 'L' || featureType === 'A' || featureType === 'C');

      if (useActionBoundary) {
        this._dispatchAxisLinearAtBoundary(tcode, state, timeMs, devices);
        // Custom-routed axes may include non-linear devices (vibe/rotate/scalar).
        // For those, fall through to the interpolated path below.
        if (featureType !== 'C') continue;
      }

      if (now - state.lastSendTime < MIN_SEND_INTERVAL_MS) continue;

      // Catch up index
      while (state.index + 1 < state.actions.length &&
             state.actions[state.index + 1].at <= timeMs) {
        state.index++;
      }

      if (state.index < 0 || state.index + 1 >= state.actions.length) continue;

      const action = state.actions[state.index];
      const nextAction = state.actions[state.index + 1];
      const duration = Math.max(MIN_SEND_INTERVAL_MS, nextAction.at - timeMs);
      if (duration > MAX_GAP_MS) continue;

      // Linear interpolation for axis position
      const span = nextAction.at - action.at;
      const t = span > 0 ? (timeMs - action.at) / span : 0;
      const value = Math.max(0, Math.min(100, action.pos + t * (nextAction.pos - action.pos)));

      if (state.lastSentValue >= 0 && Math.abs(value - state.lastSentValue) < MIN_POS_DELTA) continue;

      // Range Extender uses THIS AXIS's natural range, not the main
      // script's — each axis stretches independently (a 0-100 main
      // alongside a 40-60 twist keeps main unchanged, stretches twist).
      const stretchedAxis = applyExtender(
        value, state.naturalRange,
        this._rangeExtenderEnabled, RANGE_EXTENDER_THRESHOLD_PCT,
      );

      // Route to devices assigned to this axis
      for (const dev of devices) {
        const assigned = this._axisAssignmentMap.get(dev.index);
        if (assigned !== tcode) continue;

        const inverted = this._invertedDevices.has(dev.index);
        // Invert then range then cutoff; same composition order as the main
        // stroke path. Per-device transforms apply regardless of axis
        // assignment because the user owns the device, not the axis.
        const pos = applyCutoff(
          applyRange(inverted ? 100 - stretchedAxis : stretchedAxis, this._rangeMap.get(dev.index)),
          this._cutoffMap.get(dev.index),
        );

        if (featureType === 'C') {
          // Custom route: send based on device capabilities. Linear was
          // handled above by _dispatchAxisLinearAtBoundary when action-
          // boundary mode is on; skip it here to avoid double-send.
          if (dev.canLinear && !useActionBoundary) this.buttplug.sendLinear(dev.index, pos, duration);
          else if (dev.canVibrate) this.buttplug.sendVibrate(dev.index, this._safe(dev, pos));
          else if (dev.canRotate) this.buttplug.sendRotate(dev.index, this._safe(dev, pos), pos >= 50);
          else if (dev.canScalar) this.buttplug.sendScalar(dev.index, this._applyScalarSafety(dev.index, pos));
          // A flywheel machine (oscillate only) got nothing on a route,
          // though the routing dialog offers it (block C verifier 2; also
          // in v0.9.2). Same capped, ramped scalar-safety path as the main
          // stroke's oscillate. Never on a device that also takes position
          // (FT-051: position wins on one motor).
          else if (dev.canOscillate && !dev.canLinear) this.buttplug.sendOscillate(dev.index, this._applyScalarSafety(dev.index, pos));
        } else if (featureType === 'L' || featureType === 'A') {
          if (dev.canLinear) this.buttplug.sendLinear(dev.index, pos, duration);
          if (dev.canScalar) this.buttplug.sendScalar(dev.index, this._applyScalarSafety(dev.index, pos));
        } else if (featureType === 'R') {
          if (dev.canRotate) {
            const clockwise = pos < 50;
            const speed = pos < 50 ? ((50 - pos) / 50) * 100 : ((pos - 50) / 50) * 100;
            this.buttplug.sendRotate(dev.index, this._safe(dev, speed), clockwise);
          }
        } else if (featureType === 'V') {
          if (dev.canVibrate) this.buttplug.sendVibrate(dev.index, this._safe(dev, pos));
          if (dev.canScalar) this.buttplug.sendScalar(dev.index, this._applyScalarSafety(dev.index, pos));
        }
      }

      state.lastSendTime = now;
      state.lastSentValue = value;
    }
  }

  /**
   * Axis-level action-boundary dispatcher. Mirror of _dispatchLinearAtBoundary
   * for multi-axis scripts. Tracks per-axis "last dispatched index" so each
   * axis schedules independently.
   */
  _dispatchAxisLinearAtBoundary(tcode, state, timeMs, devices) {
    const lookahead = this._linearLookaheadMs || 0;

    while (state.index + 1 < state.actions.length &&
           state.actions[state.index + 1].at - lookahead <= timeMs) {
      state.index++;
    }

    if (state.index < 0) return;
    const nextIdx = state.index + 1;
    if (nextIdx >= state.actions.length) return;

    const lastSentIdx = this._axisLastLinearSentIdx.get(tcode) ?? -1;
    if (lastSentIdx >= nextIdx) return;

    const currentAction = state.actions[state.index];
    const nextAction = state.actions[nextIdx];
    const strokeDuration = nextAction.at - currentAction.at;

    if (strokeDuration > MAX_GAP_MS) {
      this._axisLastLinearSentIdx.set(tcode, nextIdx);
      return;
    }

    const duration = Math.max(this._minStrokeMs || 0, strokeDuration);

    // Apply extender to the action-boundary target. Uses this axis's
    // natural range (cached in state.naturalRange when actions were
    // loaded via setAxisActions).
    const stretchedTarget = applyExtender(
      nextAction.pos, state.naturalRange,
      this._rangeExtenderEnabled, RANGE_EXTENDER_THRESHOLD_PCT,
    );

    for (const dev of devices) {
      const assigned = this._axisAssignmentMap.get(dev.index);
      if (assigned !== tcode) continue;
      if (!dev.canLinear) continue;
      const inverted = this._invertedDevices.has(dev.index);
      const pos = applyCutoff(
        applyRange(
          inverted ? 100 - stretchedTarget : stretchedTarget,
          this._rangeMap.get(dev.index),
        ),
        this._cutoffMap.get(dev.index),
      );
      this.buttplug.sendLinear(dev.index, pos, duration);
    }

    this._axisLastLinearSentIdx.set(tcode, nextIdx);
    // Deliberately do NOT mutate state.lastSentValue — the interpolated
    // fallback path (for non-linear devices on custom axes) uses it for
    // dirty-checking derived intensity commands.
  }

  // --- Per-device settings ---

  setInverted(deviceIndex, inverted) {
    if (inverted) this._invertedDevices.add(deviceIndex);
    else this._invertedDevices.delete(deviceIndex);
  }

  isInverted(deviceIndex) {
    return this._invertedDevices.has(deviceIndex);
  }

  setVibeMode(deviceIndex, mode) {
    this._vibeModeMap.set(deviceIndex, mode);
  }

  getVibeMode(deviceIndex) {
    return this._vibeModeMap.get(deviceIndex) || 'speed';
  }

  /**
   * Set actions for a specific TCode axis (multi-axis companion scripts).
   * @param {string} tcode — e.g. 'L1', 'R0', 'V0'
   * @param {Array<{at: number, pos: number}>|null} actions
   */
  setAxisActions(tcode, actions) {
    if (!actions || actions.length < 2) {
      this._axisActions.delete(tcode);
    } else {
      this._axisActions.set(tcode, {
        actions,
        index: -1,
        lastSendTime: 0,
        lastSentValue: -1,
        // Per-axis natural range cached at set-time. Each axis stretches
        // independently — main 0-100 stays untouched if twist is 40-60.
        naturalRange: computeNaturalRange(actions),
      });
    }
  }

  /** Clear all axis actions (on video change). */
  clearAxisActions() {
    this._axisActions.clear();
  }

  /** Get loaded axis tcodes. */
  getLoadedAxes() {
    return [...this._axisActions.keys()];
  }

  /**
   * Assign a device to a specific axis.
   * @param {number} deviceIndex
   * @param {string|null} tcode — null means 'L0' (main stroke, default)
   */
  setAxisAssignment(deviceIndex, tcode) {
    if (!tcode) {
      this._axisAssignmentMap.delete(deviceIndex);
    } else {
      // Store all assignments including L0 (needed for custom routing to know which
      // devices are explicitly assigned vs unassigned)
      this._axisAssignmentMap.set(deviceIndex, tcode);
    }
  }

  getAxisAssignment(deviceIndex) {
    return this._axisAssignmentMap.get(deviceIndex) || 'L0';
  }

  setScalarMode(deviceIndex, mode) {
    this._scalarModeMap.set(deviceIndex, mode);
  }

  getScalarMode(deviceIndex) {
    return this._scalarModeMap.get(deviceIndex) || 'position';
  }

  /**
   * Per-device oscillate mode. See `_oscillateModeMap` for why the default
   * is 'speed' — 'position' is only correct for pre-converted power scripts.
   */
  setOscillateMode(deviceIndex, mode) {
    this._oscillateModeMap.set(deviceIndex, mode);
  }

  getOscillateMode(deviceIndex) {
    return this._oscillateModeMap.get(deviceIndex) || 'speed';
  }

  setRotateMode(deviceIndex, mode) {
    this._rotateModeMap.set(deviceIndex, mode);
  }

  getRotateMode(deviceIndex) {
    return this._rotateModeMap.get(deviceIndex) || 'speed';
  }

  setMaxIntensity(deviceIndex, maxPercent) {
    this._maxIntensityMap.set(deviceIndex, Math.max(0, Math.min(100, maxPercent)));
  }

  getMaxIntensity(deviceIndex) {
    const v = this._maxIntensityMap.get(deviceIndex);
    return v !== undefined ? v : 70;
  }

  setRampUp(deviceIndex, enabled) {
    this._rampUpMap.set(deviceIndex, !!enabled);
  }

  getRampUp(deviceIndex) {
    const v = this._rampUpMap.get(deviceIndex);
    return v !== undefined ? v : true;
  }

  /**
   * Per-device power range — linearly remap script position 0-100 into
   * the user's configured min-max window. Default {0, 100} = no-op.
   *
   * Degenerate inputs (min >= max, NaN, undefined) are stored but
   * treated as no-op at apply time (see `applyRange` in
   * device-transform-stack.js). UI should prevent collapsed ranges, but
   * defensive storage means a malformed config file won't crash sync.
   */
  setDeviceRange(deviceIndex, min, max) {
    this._rangeMap.set(deviceIndex, { min, max });
  }

  getDeviceRange(deviceIndex) {
    return this._rangeMap.get(deviceIndex) || { min: 0, max: 100 };
  }

  /**
   * Per-device output cutoff — a HARD floor/ceiling clamp applied AFTER
   * the range remap. Unlike `setDeviceRange` (which rescales), this pins
   * out-of-band positions to the boundary and leaves in-band values
   * untouched. Default {0, 100} = no-op. Degenerate inputs are stored but
   * no-op'd at apply time (see `applyCutoff`).
   */
  setDeviceCutoff(deviceIndex, min, max) {
    this._cutoffMap.set(deviceIndex, { min, max });
  }

  getDeviceCutoff(deviceIndex) {
    return this._cutoffMap.get(deviceIndex) || { min: 0, max: 100 };
  }

  /**
   * Drop every per-device entry for `deviceIndex` from the in-memory maps.
   * Called from app.js's `onDeviceRemoved` wiring so that if Intiface
   * recycles the index (e.g. after a full disconnect + reconnect), a
   * freshly-enumerated device at that index won't inherit stale axis,
   * vibe/scalar/rotate mode, inverted flag, intensity cap, or ramp-up
   * setting from whatever used to live at that slot.
   *
   * Persistent settings keyed by device name in `buttplug.deviceSettings`
   * are unaffected — `_loadButtplugDeviceSettings` restores them per-name
   * on reconnect.
   */
  clearDeviceState(deviceIndex) {
    this._axisAssignmentMap.delete(deviceIndex);
    this._invertedDevices.delete(deviceIndex);
    this._vibeModeMap.delete(deviceIndex);
    this._scalarModeMap.delete(deviceIndex);
    this._rotateModeMap.delete(deviceIndex);
    this._maxIntensityMap.delete(deviceIndex);
    this._rampUpMap.delete(deviceIndex);
    this._rangeMap.delete(deviceIndex);
    this._cutoffMap.delete(deviceIndex);
  }

  setInterpolationMode(mode) {
    this._interpolationMode = mode || 'linear';
    this._interpolator = getInterpolator(this._interpolationMode);
  }

  getInterpolationMode() {
    return this._interpolationMode;
  }

  setSpeedLimit(maxSpeed) {
    this._speedLimit = maxSpeed || 0;
  }

  getSpeedLimit() {
    return this._speedLimit;
  }

  /**
   * Set the linear command scheduling strategy.
   * @param {'action-boundary'|'interpolated'} strategy
   */
  setLinearStrategy(strategy) {
    this._linearStrategy = strategy === 'interpolated' ? 'interpolated' : 'action-boundary';
    this._lastLinearSentForIdx = -1;
    this._axisLastLinearSentIdx.clear();
  }

  getLinearStrategy() {
    return this._linearStrategy;
  }

  /**
   * BLE round-trip compensation. Command fires this many ms before the
   * action's wall-clock time so it arrives at the device on-time.
   */
  setLinearLookaheadMs(ms) {
    this._linearLookaheadMs = Math.max(0, Math.min(500, Number(ms) || 0));
  }

  getLinearLookaheadMs() {
    return this._linearLookaheadMs;
  }

  /**
   * Floor on stroke duration. Sub-threshold strokes are stretched up so
   * BLE has time to actually execute them.
   */
  setMinStrokeMs(ms) {
    this._minStrokeMs = Math.max(0, Math.min(500, Number(ms) || 0));
  }

  getMinStrokeMs() {
    return this._minStrokeMs;
  }

  /**
   * Set the per-device sync offset. NEGATIVE values fire commands earlier
   * (compensate for BLE latency / VR display lag). The scheduler reads
   * effective time = real time − offset, so a negative offset increases
   * the effective time, dispatching upcoming actions ahead of schedule.
   *
   * Range typically -1000 to +1000 ms. Live — takes effect immediately
   * without restarting the scheduler.
   */
  setOffsetMs(ms) {
    this._offsetMs = Math.max(-2000, Math.min(2000, Number(ms) || 0));
  }

  getOffsetMs() {
    return this._offsetMs;
  }

  /**
   * The playing video's own delta (Pudknocker #380), added on top of the
   * global offset above. Live, like setOffsetMs. app.js sets it on every
   * video load from `library.syncOffsets`; 0 is today's behaviour.
   */
  setVideoOffsetMs(ms) {
    this._videoOffsetMs = clampVideoSyncOffset(ms);
  }

  /**
   * Effective video time in ms — real player time shifted by the
   * configured offset (global + this video's delta). Centralised so
   * adding/changing the formula affects every read site uniformly.
   */
  _currentTimeMs() {
    return this.player.currentTime * 1000 - this._offsetMs - this._videoOffsetMs;
  }

  /**
   * Compute vibration intensity based on the selected mapping mode.
   * @param {'speed'|'position'|'intensity'} mode
   * @param {number} pos — current position 0–100
   * @param {number} prevPos — previous position 0–100
   * @param {number} durationMs — time between actions
   * @returns {number} intensity 0–100
   */
  /**
   * Derive an intensity 0-100 from position and motion.
   *
   * `elapsedMs` MUST be the time since the previous send — the same interval
   * `pos - prevPos` was measured over. It used to be passed the time to the
   * NEXT ACTION instead, which is a different quantity entirely, and the
   * mismatch made every speed-derived device wrong:
   *
   *   one 0→100 stroke over 1000ms is a constant 100 units/s, but the old
   *   maths reported 1.4% at the start of the stroke rising to 26.7% at the
   *   end — a sawtooth ramp repeating every stroke, instead of a flat 33%.
   *
   * Because the denominator was the gap to the next keyframe, intensity
   * tracked how tightly a script was authored rather than how fast it moved.
   * Widely spaced actions produced near-zero output, so a machine would stop
   * while the editor still showed the script running, and a "25%" section
   * could easily drive harder than a "40%" one (adventurous1, thread #274).
   *
   * @param {'speed'|'position'|'intensity'} mode
   * @param {number} pos
   * @param {number} prevPos
   * @param {number} elapsedMs — time since the previous send
   */
  _computeVibeIntensity(mode, pos, prevPos, elapsedMs, holdFactor = 1) {
    const durationMs = elapsedMs;
    switch (mode) {
      case 'position':
        return Math.max(0, Math.min(100, pos));

      case 'intensity': {
        // holdFactor: Hybrid's position part fades during a hold when that
        // setting is on (1 otherwise, and always while the script moves).
        const base = pos * 0.4 * (Number.isFinite(holdFactor) ? Math.max(0, Math.min(1, holdFactor)) : 1);
        const posDelta = Math.abs(pos - prevPos);
        const speed = durationMs > 0 ? (posDelta / durationMs) * 1000 : 0;
        const speedComponent = Math.min(100, (speed / 300) * 100) * 0.6;
        return Math.min(100, base + speedComponent);
      }

      case 'speed':
      default: {
        const posDelta = Math.abs(pos - prevPos);
        const speed = durationMs > 0 ? (posDelta / durationMs) * 1000 : 0;
        return Math.min(100, (speed / 300) * 100);
      }
    }
  }

  // --- Internal ---

  _emitStatus(status) {
    if (this.onSyncStatus) this.onSyncStatus(status);
  }
}
