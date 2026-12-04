// Thumbnails the library made itself, kept on disk (forum #479, Tasoga,
// 2026-12-03).
//
// When the backend cannot make a card's thumbnail (no ffmpeg in the Windows
// releases up to v0.11.0, or a file ffmpeg refuses), the library grabs a frame
// by loading the video in a hidden <video>. Those frames lived only in the
// renderer's memory, so every launch loaded every such video again: the
// "makes them all again every time" in #479, and a second decoder fighting the
// playing video while it ran. The library now hands each frame it grabbed to
// main, which keeps it here; the next request for the same file, frame and
// size reads it back when the backend fails again.
//
// One JPEG per request, named by a hash of the path, the file's size and mtime
// and the request (seek, width, exact): an edited or replaced file gets a new
// name, so a kept frame is never shown for different content. A sidecar JSON
// holds the duration for the card's badge. The folder sits beside the
// backend's own thumbnail cache (<temp>/funsync_thumbs), which nothing in the
// app clears either: both are rebuilt if the OS empties the temp folder.
//
// Never throws: a failure to read or write is a cache miss.

'use strict';

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const DIR_NAME = 'renderer-fallback-v1';
// A 320 px JPEG is tens of KB; anything this big is not one of ours.
const MAX_JPEG_BYTES = 2 * 1024 * 1024;
const DATA_URL_PREFIX = 'data:image/jpeg;base64,';

function defaultDir() {
  return path.join(os.tmpdir(), 'funsync_thumbs', DIR_NAME);
}

async function fileStamp(p) {
  try {
    const s = await fs.promises.stat(p);
    return s.isFile() ? { size: s.size, mtimeMs: s.mtimeMs } : null;
  } catch {
    return null;
  }
}

/** The request as the backend reads it: same defaults (generate-single-thumbnail). */
function requestOf(opts = {}) {
  const seek = Number(opts?.seekPct);
  const width = Number(opts?.width);
  return {
    seekPct: Number.isFinite(seek) ? seek : 0.1,
    width: Number.isFinite(width) && width > 0 ? Math.round(width) : 320,
    exact: opts?.exact === true,
  };
}

/** The file name (no extension) for one request on one version of one file. */
function fallbackThumbKey(videoPath, stamp, opts = {}) {
  const r = requestOf(opts);
  return crypto.createHash('sha1')
    .update(JSON.stringify([String(videoPath), stamp.size, stamp.mtimeMs, r.seekPct, r.width, r.exact]))
    .digest('hex');
}

/** JPEG bytes from a `data:image/jpeg;base64,` URL, or null when it is not one we keep. */
function jpegBytesOf(dataUrl) {
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith(DATA_URL_PREFIX)) return null;
  // base64 is 4 chars per 3 bytes: refuse before decoding something huge.
  if (dataUrl.length - DATA_URL_PREFIX.length > Math.ceil(MAX_JPEG_BYTES / 3) * 4) return null;
  const bytes = Buffer.from(dataUrl.slice(DATA_URL_PREFIX.length), 'base64');
  // A whole JPEG: starts with SOI, ends with EOI (as the backend checks its own).
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8
      || bytes[bytes.length - 2] !== 0xff || bytes[bytes.length - 1] !== 0xd9) return null;
  return bytes;
}

/**
 * Keep a frame the library grabbed. Returns whether it was written.
 * @param {string} videoPath
 * @param {{seekPct?: number, width?: number, exact?: boolean}} opts the request it answers
 * @param {string} dataUrl a `data:image/jpeg;base64,` URL
 * @param {number} [duration] seconds, for the card's badge
 * @param {{dir?: string}} [where]
 */
async function writeFallbackThumb(videoPath, opts, dataUrl, duration = 0, where = {}) {
  try {
    if (typeof videoPath !== 'string' || !videoPath) return false;
    const bytes = jpegBytesOf(dataUrl);
    if (!bytes) return false;
    const stamp = await fileStamp(videoPath);
    if (!stamp) return false;
    const dir = where.dir || defaultDir();
    await fs.promises.mkdir(dir, { recursive: true });
    const key = fallbackThumbKey(videoPath, stamp, opts);
    const jpg = path.join(dir, `${key}.jpg`);
    const tmp = `${jpg}.${process.pid}-${Date.now()}.part`;
    const secs = Number(duration);
    await fs.promises.writeFile(path.join(dir, `${key}.json`),
      JSON.stringify({ v: 1, duration: Number.isFinite(secs) && secs > 0 ? secs : 0 }));
    // Written to a temp name and renamed: a reader never sees half a JPEG.
    await fs.promises.writeFile(tmp, bytes);
    try {
      await fs.promises.rename(tmp, jpg);
    } catch {
      await fs.promises.rm(tmp, { force: true }).catch(() => {});
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * The kept frame for this request on the file as it is now, or null.
 * @returns {Promise<{dataUrl: string, duration: number}|null>}
 */
async function readFallbackThumb(videoPath, opts, where = {}) {
  try {
    if (typeof videoPath !== 'string' || !videoPath) return null;
    const stamp = await fileStamp(videoPath);
    if (!stamp) return null;
    const dir = where.dir || defaultDir();
    const key = fallbackThumbKey(videoPath, stamp, opts);
    const bytes = await fs.promises.readFile(path.join(dir, `${key}.jpg`));
    if (bytes.length < 4 || bytes.length > MAX_JPEG_BYTES || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
    let duration = 0;
    try {
      const side = JSON.parse(await fs.promises.readFile(path.join(dir, `${key}.json`), 'utf8'));
      if (Number.isFinite(side?.duration) && side.duration > 0) duration = side.duration;
    } catch { /* no badge */ }
    return { dataUrl: DATA_URL_PREFIX + bytes.toString('base64'), duration };
  } catch {
    return null;
  }
}

module.exports = {
  writeFallbackThumb,
  readFallbackThumb,
  fallbackThumbKey,
  defaultFallbackThumbDir: defaultDir,
  MAX_JPEG_BYTES,
};
