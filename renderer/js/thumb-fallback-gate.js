// When the library may grab a thumbnail frame itself (forum #479, Tasoga,
// 2026-12-03).
//
// The fallback for a card the backend could not thumbnail loads the video in a
// hidden <video> and draws a frame. That is a second video decode, and with up
// to four running at once it competed with the playing video for the decoder:
// measured in the sandbox app (4K in the mini player, 24 uncached clips), the
// fallback path dropped 134 frames and stalled 8 times in 17.7 s, against 19
// and 1 when the backend made the thumbnails. On Tasoga's PC (no ffmpeg in the
// v0.11.0 Windows release) every card took the fallback.
//
// The gate runs one fallback at a time, and none while a video plays: a
// request then answers DEFERRED at once (the card keeps its placeholder and is
// asked again when playback stops, Library.setVideoPlaying). Playback is read
// when a request STARTS, so ones waiting behind a running grab are deferred too
// if a video starts meanwhile.
//
// Pure: no DOM. `isPlaying` is the only thing it reads.

/** The answer for a request the gate did not run because a video plays. */
export const DEFERRED = Object.freeze({ deferred: true });

/**
 * @param {{isPlaying: () => boolean, maxConcurrent?: number}} options
 * @returns {{run: (grab: () => Promise<any>) => Promise<any>, deferWaiting: () => number,
 *   readonly active: number, readonly waiting: number}}
 */
export function createFallbackGate({ isPlaying, maxConcurrent = 1 } = {}) {
  const playing = () => {
    try { return typeof isPlaying === 'function' && isPlaying() === true; } catch { return false; }
  };
  const limit = Number.isInteger(maxConcurrent) && maxConcurrent > 0 ? maxConcurrent : 1;
  let active = 0;
  const waiting = [];

  function pump() {
    while (active < limit && waiting.length > 0) {
      const job = waiting.shift();
      if (playing()) { job.resolve(DEFERRED); continue; }
      active++;
      // The slot is free before the answer goes out, so the next grab may
      // start as soon as this one's caller has its frame.
      const done = (answer) => { active--; job.resolve(answer); pump(); };
      Promise.resolve()
        .then(job.grab)
        // A grab that throws is a failed grab (null), as the fallback's own
        // error path answers; the gate never rejects.
        .then(done, () => done(null));
    }
  }

  return {
    run(grab) {
      if (playing()) return Promise.resolve(DEFERRED);
      return new Promise((resolve) => {
        waiting.push({ grab, resolve });
        pump();
      });
    },
    /** A video started: every request still waiting answers DEFERRED now. */
    deferWaiting() {
      const n = waiting.length;
      while (waiting.length > 0) waiting.shift().resolve(DEFERRED);
      return n;
    },
    get active() { return active; },
    get waiting() { return waiting.length; },
  };
}
