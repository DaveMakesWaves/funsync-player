// macOS "AppleDouble" files: `._Name.ext` (PR #5, EricTheRed241).
//
// macOS writes a `._` file beside every file it copies to a drive that cannot
// hold its extra metadata (exFAT, FAT32, most network shares). `._Video.mp4`
// and `._Video.funscript` are a few KB of resource fork, not a video or a
// script, but they carry the real file's extension, so the library listed
// `._Video.mp4` as a video of its own and, with the folder listed in NTFS
// order, paired `Video.mp4` with `._Video.funscript` (name matching drops the
// punctuation, so both read "video"), which then failed to load.
//
// Only a name that STARTS with `._` is one (`foo._bar.mp4` is an ordinary
// file). They are skipped, never deleted: they belong to the user's Mac.
// Twin: renderer/js/apple-double.js (change one, change both).

/**
 * Is this file name (or the last segment of this path) a macOS AppleDouble file?
 * @param {string} nameOrPath
 * @returns {boolean}
 */
function isAppleDoubleName(nameOrPath) {
  const s = typeof nameOrPath === 'string' ? nameOrPath : '';
  const base = s.slice(Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\')) + 1);
  return base.length > 2 && base.startsWith('._');
}

module.exports = { isAppleDoubleName };
