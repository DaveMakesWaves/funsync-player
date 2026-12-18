// AutoblowSync — Sync engine for Autoblow Ultra / VacuGlide 2
// Both device types support script upload + sync playback (like Handy HSSP).
// Mirrors SyncEngine architecture: video events → API calls.

import {
  isPictureStarved, isProxyStall, proxyStallAgeMs, ProgressWatch,
  StallGrace, STALL_RESYNC_MS, stallSummary,
} from './playback-stall.js';
import { composeParkedScript, parkedJumpTarget, parkedRejumpEveryMs, parkedKey } from './autoblow-park.js';

export class AutoblowSync {
  /**
   * @param {object} opts
   * @param {import('./video-player.js').VideoPlayer} opts.videoPlayer
   * @param {import('./autoblow-manager.js').AutoblowManager} opts.autoblowManager
   * @param {() => Array<{feature: string, content: string, once?: boolean, cutoff?: object|null, range?: object|null}>} [opts.parkedPatterns]
   *   X's and Z's patterns to park after the video in its upload (autoblow-park.js); none without it
   */
  constructor({ videoPlayer, autoblowManager, parkedPatterns = null }) {
    this.player = videoPlayer;
    this.autoblow = autoblowManager;
    this._active = false;
    this._scriptReady = false;

    // N-01: the Autoblow plays on its own cloud clock like the Handy's HSSP,
    // so a stall that fires no 'pause' (a starved source, a seek, a media
    // error, a clock that just stops) left it running ahead of a frozen
    // picture. Why it is held, or null; same meanings as SyncEngine._held.
    this._held = null;
    this._progress = new ProgressWatch();
    this._stallTimer = null;
    this._stallPollMs = 250;
    this._now = () => performance.now();

    // A stop always wins over a late start (fix-up review 2026-11-16). Each
    // syncStart / syncStop is its own IPC call and its own HTTP request in
    // main, so the cloud applies them in the order they ARRIVE: a start sent
    // on 'playing' that answers in 1.5 s lands after a stall's stop sent at
    // 0.7 s, and the device ran through the whole stall on a frozen picture.
    // `_pauseGen` is bumped by everything that means "stand still" (pause,
    // ended, a stall's hold, stop()); `_startSeq` by every start sent;
    // `_answeredSeq` is the newest start whose answer has come back.
    this._pauseGen = 0;
    this._startSeq = 0;
    this._answeredSeq = 0;
    // `_pauseGen` when the last start was sent: equal to `_pauseGen` while
    // that start is what the device runs (no stop asked for since).
    this._runningPauseGen = -1;

    // FN-05 (Dave 2026-11-16): a stall waits STALL_GRACE_MS before it stops
    // the device (see SyncEngine). A hiccup over inside the window left the
    // device ahead by its length: summed per start (`_stallDriftSeq` is a
    // `_startSeq`), and one re-anchor start goes once it reaches
    // STALL_RESYNC_MS.
    this._grace = new StallGrace({
      now: () => this._now(),
      onExpire: (reason) => this._holdAfterGrace(reason),
    });
    this._stallDriftMs = 0;
    this._stallDriftSeq = -1;

    // FT-116, the Autoblow half (block F review, 2026-11-16; also in
    // v0.9.2): each upload is its own IPC call and HTTP PUT, and the cloud
    // keeps the last one to ARRIVE, so an old video's upload landing after
    // the new one's left the old script in the cloud under the new video.
    // Uploads now go one at a time in the order asked for; one superseded
    // before it left is never sent. app.js reads `uploadSeq` to tell "not
    // mine" from "failed".
    this._uploadSeq = 0;
    this._uploadChain = Promise.resolve();

    // A pattern on the device (X's finisher, Z's pattern, a Settings Test;
    // xander4367 #466, 2026-11-30): the Autoblow plays one script from its
    // own clock, so a pattern REPLACES the video's script in the cloud. The
    // video's script (as last sent, limits and filler baked in) is kept in
    // `_videoContent` so the release can send it back; while a pattern holds
    // the device (`_patternOwner`), a video upload is kept there and sent
    // on the release instead of replacing the pattern.
    this._videoContent = null;
    this._patternOwner = null;

    // Parked patterns (xander4367 #503 / #505, his log 2026-12-04;
    // autoblow-park.js): the video's upload carries X's and Z's patterns
    // after the video's end, so a press starts the device there and the
    // release starts it back at the video's time, with no upload at either.
    // `_parked` is the slots of the script now on the device (null when a
    // pattern upload replaced it), `_onDevice` what that is ('video': the
    // video's script, parked patterns or not; 'pattern'), `_videoDirty` a
    // video upload kept during a hold (the device has an older one).
    this._parkedSource = typeof parkedPatterns === 'function' ? parkedPatterns : null;
    this._videoEndMs = null;
    this._parked = null;
    this._onDevice = null;
    this._videoDirty = false;
    this._parkTimer = null;
    this._setInterval = (fn, ms) => setInterval(fn, ms);
    this._clearInterval = (id) => clearInterval(id);
    this._wallNow = () => Date.now();

    // A release putting the video's script back, until the engine runs
    // again (start()). xander4367's log, 2026-12-04: Z pressed while X's
    // release was still re-uploading the video's script found the engine
    // stopped and no hold to take over, so its release put nothing back and
    // the script never came back. A hold begun meanwhile takes this on.
    this._restoreOwed = false;

    // Callbacks
    this.onSyncStatus = null;
  }

  start() {
    if (this._active) return;
    this._active = true;
    this._restoreOwed = false;
    this._held = null;
    this._grace.end();
    this._bindVideoEvents();
    this._startStallWatch();

    if (!this.player.paused && this._scriptReady) {
      if (isPictureStarved(this.player.video)) {
        // Still loading: its 'playing' starts the device (N-01).
        this._held = 'waiting';
      } else {
        const timeMs = this.player.currentTime * 1000;
        this._sendStart(timeMs);
        this._emitStatus('synced');
      }
    }

    console.log('[AutoblowSync] Started');
  }

  stop() {
    this._active = false;
    this._scriptReady = false;
    this._restoreOwed = false;
    this._clearParkTimer();
    this._endStall('stop');   // a grace timer never acts after this (FN-05)
    this._held = null;
    this._pauseGen++;   // a start still in flight re-sends this stop
    this._unbindVideoEvents();
    this._stopStallWatch();
    this.autoblow.syncStop();
    this._emitStatus('idle');
    console.log('[AutoblowSync] Stopped');
  }

  /**
   * Upload a funscript and mark as ready for sync.
   * @param {string} funscriptContent — raw JSON
   * @returns {boolean} success
   */
  async uploadScript(funscriptContent, { videoEndMs } = {}) {
    this._videoContent = funscriptContent;
    // Not given: this engine's player says (this window's video). Given but
    // unknown (0, NaN: a headset or phone that has not said yet): nothing
    // is parked, as the patterns must start after the whole video.
    this._videoEndMs = videoEndMs === undefined ? undefined
      : (Number.isFinite(videoEndMs) && videoEndMs > 0 && videoEndMs !== Infinity ? videoEndMs : null);
    if (this._patternOwner) {
      // A pattern has the device: this script goes up on the pattern's
      // release (endPatternHold). Not ready meanwhile, so nothing starts the
      // pattern at video time; a start() is held by app.js's gate.
      this._scriptReady = false;
      this._videoDirty = true;
      console.log('[AutoblowSync] a pattern has the device — the video script is kept for its release');
      return true;
    }
    // This load starts the engine itself: nothing is owed any more.
    this._restoreOwed = false;
    return this._uploadVideo();
  }

  /**
   * The video's script up on the device, with X's and Z's patterns parked
   * after it when they can be (autoblow-park.js).
   * @returns {Promise<boolean>} false when it failed or a newer upload superseded it
   */
  async _uploadVideo() {
    const composed = this._composeVideo();
    const ok = await this._sendUpload(composed ? composed.content : this._videoContent);
    if (ok === null) return false;   // superseded: not this upload's device
    this._scriptReady = ok;
    if (ok) {
      this._onDevice = 'video';
      this._videoDirty = false;
      this._parked = composed ? composed.slots : null;
      if (composed) {
        const where = Object.entries(composed.slots).map(([f, sl]) => `${f} at ${Math.round(sl.startMs / 1000)} s (${sl.points} points)`).join(', ');
        console.log(`[AutoblowSync] patterns parked after the video: ${where}`);
      }
    }
    return ok;
  }

  /** The video's script with the patterns parked after it, or null (nothing to park, or the video's length unknown). */
  _composeVideo() {
    if (!this._parkedSource || !this._videoContent) return null;
    let endMs = this._videoEndMs;
    if (endMs === undefined) {
      const d = Number(this.player?.duration);
      endMs = Number.isFinite(d) && d > 0 ? Math.round(d * 1000) : null;
    }
    if (endMs == null) return null;
    let patterns = [];
    try { patterns = this._parkedSource() || []; } catch (err) {
      console.warn('[AutoblowSync] the parked patterns could not be read:', err?.message || err);
      return null;
    }
    try {
      return composeParkedScript(this._videoContent, patterns, { videoEndMs: endMs });
    } catch (err) {
      console.warn('[AutoblowSync] the patterns could not be parked:', err?.message || err);
      return null;
    }
  }

  /**
   * One upload on the chain (FT-116): in the order asked for, one superseded
   * before it left never sent.
   * @returns {Promise<boolean|null>} the upload's result, or null when a
   *   newer upload superseded it
   */
  async _sendUpload(content) {
    // Taken before the first await: app.js reads it right after the call.
    const seq = ++this._uploadSeq;
    const prev = this._uploadChain;
    let release;
    this._uploadChain = new Promise((r) => { release = r; });
    try {
      await prev;   // the upload before this one has reached the cloud
      if (seq !== this._uploadSeq) {
        console.log('[AutoblowSync] upload superseded before it left — not sent');
        return null;
      }
      const ok = await this.autoblow.uploadScript(content);
      if (seq !== this._uploadSeq) {
        // A newer upload goes after this one, so the cloud ends on it; this
        // script is not the one to start.
        console.log('[AutoblowSync] upload superseded while it travelled — the newer one follows it');
        return null;
      }
      return ok;
    } finally {
      release();
    }
  }

  /**
   * A pattern takes the device (X's finisher, Z's pattern, a Settings Test).
   * The engine lets go of the video: no pause, seek or stall sends the video
   * script's commands while the pattern plays. `stopDevice` stops the device
   * at once (Z: an edge must not run on through the upload); without it the
   * video's script plays on until the pattern starts (X: no dead gap during
   * the upload, as the Handy's finisher does).
   * @param {{stopDevice?: boolean}} [opts]
   * @returns {{wasActive: boolean}} the hold's token (endPatternHold)
   */
  beginPatternHold({ stopDevice = true } = {}) {
    // A release still putting the video's script back owes it to the video:
    // this hold takes that on (its release puts it back).
    const token = { wasActive: this._active || this._restoreOwed };
    this._restoreOwed = false;
    this._clearParkTimer();
    if (this._active) {
      if (stopDevice) this.stop();
      else this._letGo();
    } else if (stopDevice) {
      this.autoblow.syncStop();
    }
    this._scriptReady = false;
    this._patternOwner = token;
    return token;
  }

  /** stop() without the device stop: the engine lets go, the device runs on. */
  _letGo() {
    this._active = false;
    this._scriptReady = false;
    this._endStall('pattern');
    this._held = null;
    this._pauseGen++;
    this._unbindVideoEvents();
    this._stopStallWatch();
    this._emitStatus('idle');
    console.log('[AutoblowSync] Stopped (a pattern takes the device)');
  }

  /** The hold this pattern took, or null (beginPatternHold). */
  get patternOwner() { return this._patternOwner; }

  /**
   * Upload a pattern on the same chain as the video's uploads (FT-116), so a
   * video upload asked for before it lands first and one asked for after it
   * lands after. Never marks the video's script ready.
   * @returns {Promise<boolean>} false when it failed or a newer upload
   *   superseded it
   */
  async uploadPattern(content) {
    const ok = await this._sendUpload(content);
    this._scriptReady = false;
    if (ok === true) {
      // The pattern replaced the video's script (and what was parked with it).
      this._onDevice = 'pattern';
      this._parked = null;
    } else if (ok === false) {
      // A failed upload: what the cloud holds now is not known, so the
      // release sends the video's script again.
      this._onDevice = null;
      this._parked = null;
    }
    return ok === true;
  }

  /**
   * The parked slot for X ('orgasm') or Z ('edge') when the script on the
   * device has this very pattern parked (`key`: autoblow-park.js
   * parkedKey), else null (it goes up at the press).
   */
  parkedSlot(feature, key) {
    if (this._onDevice !== 'video' || this._videoDirty) return null;
    const slot = this._parked?.[feature];
    return slot && slot.key === key ? slot : null;
  }

  /** parkedSlot for a pattern as the press has it (its content, loop or ending, the limit, the range). */
  parkedSlotFor(feature, content, { once = false, cutoff = null, range = null } = {}) {
    return this.parkedSlot(feature, parkedKey(content, { once, cutoff, range }));
  }

  /** Whether something is parked for X ('orgasm') or Z ('edge') in the script on the device. */
  hasParked(feature) {
    return !!this._parked?.[feature];
  }

  /**
   * Start the device on a parked pattern for this hold: no upload. A hold
   * longer than the parked pattern is started again before it runs out, in
   * phase (autoblow-park.js parkedJumpTarget).
   * @returns {Promise<boolean>} false when the hold is no longer this token's
   */
  async playParked(token, slot) {
    if (!token || this._patternOwner !== token) return false;
    token.parked = slot;
    const t0 = this._wallNow();
    await this.autoblow.syncStart(slot.startMs);
    if (this._patternOwner !== token) return false;
    this._clearParkTimer();
    this._parkTimer = { token, id: this._setInterval(() => {
      if (this._patternOwner !== token) { this._clearParkTimer(); return; }
      Promise.resolve(this.autoblow.syncStart(parkedJumpTarget(slot, this._wallNow() - t0))).catch(() => {});
    }, parkedRejumpEveryMs(slot)) };
    return true;
  }

  _clearParkTimer() {
    if (!this._parkTimer) return;
    this._clearInterval(this._parkTimer.id);
    this._parkTimer = null;
  }

  /** A release's put-back that has not finished: a new hold takes it on (beginPatternHold). */
  get restoreOwed() { return this._restoreOwed; }

  /**
   * Put the video's script back when a release still owes it and nothing
   * else has the device (a failed put-back retried, a play after one;
   * app.js). The engine is the caller's to start.
   * @returns {Promise<boolean>} true when the video's script is on the device
   */
  async restoreVideo() {
    if (!this._restoreOwed || this._patternOwner || this._active || !this._videoContent) return false;
    if (this._onDevice === 'video' && !this._videoDirty) {
      this._scriptReady = true;
      return true;
    }
    return this._uploadVideo();
  }

  /**
   * End a pattern hold. With `restore` (or when the engine was started
   * meanwhile), the video's script goes back up; once it is there and the
   * engine runs on a playing video, the device starts at the current time.
   * Starting a stopped engine is the caller's (app.js's gate decides when).
   * A token that no longer holds the device (X took it over from Z) does
   * nothing.
   * @param {object} token — from beginPatternHold
   * @param {{restore?: boolean}} [opts]
   * @returns {Promise<boolean>} true when the video's script is back up
   */
  async endPatternHold(token, { restore = true } = {}) {
    if (!token || this._patternOwner !== token) return false;
    this._patternOwner = null;
    this._clearParkTimer();
    if (!(restore || this._active) || !this._videoContent) {
      this._scriptReady = false;
      return false;
    }
    // Owed until the engine runs again: a press meanwhile takes it on.
    this._restoreOwed = !this._active;
    let ok;
    if (this._onDevice === 'video' && !this._videoDirty) {
      // A parked pattern played: the video's script never left the device.
      this._scriptReady = true;
      ok = true;
    } else {
      ok = await this._uploadVideo();
      if (!ok) return false;   // failed, or a newer upload owns the device
    }
    if (this._active && !this.player.paused && !isPictureStarved(this.player.video)) {
      this._sendStart(this.player.currentTime * 1000);
      this._emitStatus('synced');
    }
    return ok;
  }

  get scriptReady() { return this._scriptReady; }

  /** Bumped by every uploadScript call before its first await (FT-116). */
  get uploadSeq() { return this._uploadSeq; }

  // --- Video event wiring ---

  _bindVideoEvents() {
    const v = this.player.video;
    this._onPlaying = () => this._handlePlaying();
    this._onPause = () => this._handlePause();
    this._onSeeked = () => this._handleSeeked();
    this._onEnded = () => this._handleEnded();
    // N-01: stalls that fire no 'pause' (see SyncEngine._bindVideoEvents).
    this._onWaiting = () => this._handleStall('waiting');
    this._onStalled = () => this._handleStall('stalled');
    this._onSeeking = () => this._handleStall('seeking');
    this._onError = () => this._handleStall('error');
    v.addEventListener('playing', this._onPlaying);
    v.addEventListener('pause', this._onPause);
    v.addEventListener('seeked', this._onSeeked);
    v.addEventListener('ended', this._onEnded);
    v.addEventListener('waiting', this._onWaiting);
    v.addEventListener('stalled', this._onStalled);
    v.addEventListener('seeking', this._onSeeking);
    v.addEventListener('error', this._onError);
  }

  _unbindVideoEvents() {
    const v = this.player.video;
    if (this._onPlaying) v.removeEventListener('playing', this._onPlaying);
    if (this._onPause) v.removeEventListener('pause', this._onPause);
    if (this._onSeeked) v.removeEventListener('seeked', this._onSeeked);
    if (this._onEnded) v.removeEventListener('ended', this._onEnded);
    if (this._onWaiting) v.removeEventListener('waiting', this._onWaiting);
    if (this._onStalled) v.removeEventListener('stalled', this._onStalled);
    if (this._onSeeking) v.removeEventListener('seeking', this._onSeeking);
    if (this._onError) v.removeEventListener('error', this._onError);
  }

  _handlePlaying() {
    const ep = this._grace.end();
    this._held = null;   // the picture moves
    this._progress.reset();
    if (!this._active || !this._scriptReady) {
      if (ep) this._logStall(ep, { endedBy: 'playing' });
      return;
    }
    // FN-05: a hiccup over inside its grace window: nothing was stopped and
    // the device ran on, ahead by the stall's length. One re-anchor start
    // once those add up to STALL_RESYNC_MS since the last start; nothing
    // below that. Only while our last start is what the device runs.
    if (ep && !ep.held && !ep.seeked && this._startSeq > 0 && this._runningPauseGen === this._pauseGen) {
      if (this._stallDriftSeq !== this._startSeq) {
        this._stallDriftMs = 0;
        this._stallDriftSeq = this._startSeq;
      }
      this._stallDriftMs += ep.lengthMs;
      const reanchor = this._stallDriftMs >= STALL_RESYNC_MS;
      this._logStall(ep, { reanchored: reanchor, driftMs: this._stallDriftMs });
      if (!reanchor) return;
    } else if (ep) {
      this._logStall(ep, { reanchored: true, endedBy: 'playing' });
    }
    const timeMs = this.player.currentTime * 1000;
    this._sendStart(timeMs);
    this._emitStatus('synced');
  }

  _handlePause() {
    if (!this._active) return;
    // A proxy reports a STALL as a 'pause' (the player pop-out, a headset):
    // it gets a stall's grace window, not a pause's instant stop (FN-05).
    if (isProxyStall(this.player.video)) { this._handleStall('proxy'); return; }
    this._endStall('pause');   // a real pause is instant (FN-05)
    this._held = null;
    this._pauseGen++;
    this.autoblow.syncStop();
    this._emitStatus('idle');
  }

  async _handleSeeked() {
    if (!this._active || !this._scriptReady) return;
    if (this.player.paused) return;
    this._progress.reset();
    // FN-05: a seek inside its stall's grace window stopped nothing. A
    // 'playing' still owed starts the device at the new position; a seek
    // done inside the window starts it here, once, with no stop.
    if (this._grace.open) {
      this._grace.note('seeked');
      const starved = isPictureStarved(this.player.video);
      if (starved) this._grace.note('waiting');
      if (starved || this._grace.reason === 'waiting' || this._grace.reason === 'proxy') return;
      this._logStall(this._grace.end(), { reanchored: true, endedBy: 'seeked' });
      await this._sendStart(this.player.currentTime * 1000);
      this._emitStatus('synced');
      return;
    }
    // A 'waiting' hold (N-01) already stopped the device when the seek
    // began, and the element owes a 'playing' that starts it at the new
    // position: starting here too would run it on a picture still loading.
    if (this._held === 'waiting' || this._held === 'error') return;
    const held = this._held;
    // Stop then restart at new position (awaited to avoid race)
    if (!held) await this.autoblow.syncStop();
    if (this._held !== held || this.player.paused) return;   // a hold or pause meanwhile
    this._held = null;
    const timeMs = this.player.currentTime * 1000;
    await this._sendStart(timeMs);
  }

  _handleEnded() {
    if (!this._active) return;
    this._endStall('ended');   // instant (FN-05)
    this._held = null;
    this._pauseGen++;
    this.autoblow.syncStop();
    this._emitStatus('idle');
  }

  /**
   * The picture stopped without a 'pause' (N-01): after the stall's grace
   * window (FN-05; at once for an error, a clock found frozen or a headset's
   * stall), stop the device as a pause does and let whatever ends the stall
   * start it again ('playing', a 'seeked' with no 'playing' owed, or the
   * stall watch). Inside the window nothing is sent.
   * @param {'waiting'|'stalled'|'seeking'|'error'|'frozen'|'proxy'} reason
   */
  _handleStall(reason) {
    if (!this._active) return;
    if (reason !== 'proxy' && this.player.paused) return;   // a pause is _handlePause's
    if (reason === 'stalled') {
      if (!isPictureStarved(this.player.video)) return;   // still playing from its buffer
      reason = 'waiting';
    }
    if (this._held) {
      if (reason === 'waiting') this._held = 'waiting';
      this._grace.note(reason);
      return;
    }
    if (this._grace.open) {
      this._grace.note(reason);
      if (reason === 'error' || reason === 'frozen') this._grace.expire();
      return;
    }
    const ageMs = reason === 'frozen' ? this._progress.frozenAfterMs
      : reason === 'proxy' ? proxyStallAgeMs(this.player.video) : 0;
    if (this._grace.begin(reason, { ageMs, instant: reason === 'error' })) return;
    this._holdNow(reason);
  }

  /** The grace window ran out (its timer, or an error inside it). */
  _holdAfterGrace(reason) {
    if (!this._active) return;
    this._holdNow(reason);
  }

  /** Stop the device for a stall past its window (N-01's hold). */
  _holdNow(reason) {
    this._held = reason;
    this._pauseGen++;
    console.log(`[AutoblowSync] picture stopped (${reason}) — past the grace window, holding the device until it moves`);
    this.autoblow.syncStop();
    this._emitStatus('idle');
  }

  /**
   * Send a start, and make a stop that came in while it travelled win.
   * Never rejects (callers do not await it, and it sits on event handlers).
   *
   * When the answer comes back and nothing stopped the device meanwhile,
   * that is that. Otherwise the stop sent meanwhile may have reached the
   * cloud BEFORE this start, so:
   *  - the device should still stand (paused, ended, held, stopped), or
   *    nothing has started it since: send the stop again;
   *  - a newer start owns it and is still travelling: it left after the
   *    stop and will most likely land after this one, so stand down;
   *  - a newer start already answered: this stale one may have landed
   *    after it and left the device on an old position, so anchor again
   *    where the picture is now. (No 2.5 s correction exists here to
   *    heal that, unlike the Handy.)
   * @param {number} timeMs
   */
  async _sendStart(timeMs) {
    const seq = ++this._startSeq;
    const pauseGen = this._pauseGen;
    this._runningPauseGen = pauseGen;
    try {
      await this.autoblow.syncStart(timeMs);
      const newerAnswered = this._answeredSeq > seq;
      if (seq > this._answeredSeq) this._answeredSeq = seq;
      if (pauseGen === this._pauseGen) return;
      if (this._wantsDeviceStopped() || seq === this._startSeq) {
        console.log('[AutoblowSync] start superseded by a stop while in flight — re-sending stop');
        await this.autoblow.syncStop();
        return;
      }
      if (!newerAnswered) return;
      console.log('[AutoblowSync] a late start may have landed after the newer one — anchoring again');
      await this._sendStart(this.player.currentTime * 1000);
    } catch (err) {
      console.warn('[AutoblowSync] start failed:', err?.message || err);
    }
  }

  /** Paused, ended, held on a stall or stopped: the device should stand. */
  _wantsDeviceStopped() {
    return !this._active || this._held !== null || !!this.player.paused
      || this.player.video?.ended === true;
  }

  // Stall watch: the clock stopped with no event at all (see SyncEngine).
  _startStallWatch() {
    if (this._stallTimer) return;
    this._progress.reset();
    // Bare call: a stored browser timer called as a method throws
    // "Illegal invocation" in Chromium.
    this._stallTimer = setInterval(() => this._checkProgress(), this._stallPollMs);
  }

  _stopStallWatch() {
    if (this._stallTimer) {
      clearInterval(this._stallTimer);
      this._stallTimer = null;
    }
    this._progress.reset();
  }

  _checkProgress() {
    if (!this._active) return;
    const paused = !!this.player.paused;
    const frozen = this._progress.sample(Number(this.player.currentTime), paused, this._now());
    if (paused || !this._scriptReady) return;
    if (frozen && !this._held) this._handleStall('frozen');
    else if (!frozen && this._held === 'frozen') this._handlePlaying();
  }

  /** End a stall (if any) without a start: a pause, an end, stop() (FN-05). */
  _endStall(endedBy) {
    const ep = this._grace.end();
    if (ep) this._logStall(ep, { endedBy });
  }

  /** The one line a stall leaves (FN-05): length, held or not, re-anchored or not. */
  _logStall(ep, opts = {}) {
    if (!ep) return;
    console.log(`[AutoblowSync] ${stallSummary(ep, opts)}`);
  }

  _emitStatus(status) {
    if (this.onSyncStatus) this.onSyncStatus(status);
  }
}
