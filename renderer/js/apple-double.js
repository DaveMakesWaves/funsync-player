// macOS "AppleDouble" files: `._Name.ext` (PR #5, EricTheRed241).
//
// macOS writes a `._` file beside every file it copies to a drive that cannot
// hold its extra metadata (exFAT, FAT32, most network shares). They carry the
// real file's extension but are a few KB of metadata, not a video, script or
// subtitle. Only a name that STARTS with `._` is one. Skipped, never deleted.
// Twin: electron/apple-double.js (change one, change both).

/**
 * Is this file name (or the last segment of this path) a macOS AppleDouble file?
 * @param {string} nameOrPath
 * @returns {boolean}
 */
export function isAppleDoubleName(nameOrPath) {
  const s = typeof nameOrPath === 'string' ? nameOrPath : '';
  const base = s.slice(Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\')) + 1);
  return base.length > 2 && base.startsWith('._');
}
