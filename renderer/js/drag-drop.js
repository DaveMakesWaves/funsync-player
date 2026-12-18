// DragDrop — File drop handler for video and funscript files
//
// Visual-feedback pass (2026-04-28): pre-2026-04-28 the class accepted a
// `dropZoneElement` but the only call site (`renderer/js/app.js`) passed
// `null`, so the dragenter/dragleave class toggle never landed anywhere
// — drops were entirely silent visually. Now the class internally
// resolves the `#drop-zone-overlay` element if no override is passed,
// detects rejection during `dragover` (so the rejection visual fires
// BEFORE the user releases — Nielsen #5 error prevention), and surfaces
// a toast for unsupported drops.

import { t } from './i18n.js';
import { isAppleDoubleName } from './apple-double.js';

// Twin of electron/media-extensions.js MEDIA_EXTS (media-extensions.test.js
// checks they match): the older formats Convert to play makes playable too.
const VIDEO_EXTENSIONS = [
  '.mp4', '.m4v', '.mkv', '.webm', '.avi', '.mov',
  '.wmv', '.asf', '.mpg', '.mpeg', '.vob', '.ts', '.m2ts', '.mts',
  '.flv', '.f4v', '.3gp', '.3g2', '.ogv', '.divx',
  '.mp3', '.wav', '.ogg', '.flac', '.m4a',
];
const FUNSCRIPT_EXTENSIONS = ['.funscript'];
const SUBTITLE_EXTENSIONS = ['.srt', '.vtt'];
const ALL_ACCEPTED = [...VIDEO_EXTENSIONS, ...FUNSCRIPT_EXTENSIONS, ...SUBTITLE_EXTENSIONS];

export class DragDrop {
  constructor({ dropZoneElement, onVideoFile, onFunscriptFile, onSubtitleFile, onUnsupported }) {
    // Override is allowed but the default is the global overlay.
    this.dropZone = dropZoneElement === undefined
      ? document.getElementById('drop-zone-overlay')
      : dropZoneElement;
    this.onVideoFile = onVideoFile;
    this.onFunscriptFile = onFunscriptFile;
    this.onSubtitleFile = onSubtitleFile || null;
    // Optional toast hook for unsupported drops; if not provided we
    // fall back to a console warning. Wired by app.js to showToast.
    this.onUnsupported = onUnsupported || ((msg) => console.warn(msg));

    // Counter to handle nested dragenter/leave events. Browsers fire
    // dragleave when the cursor moves between child elements; we only
    // want to hide the overlay when it leaves the document entirely.
    this._dragDepth = 0;

    this._bindEvents();
  }

  _bindEvents() {
    document.addEventListener('dragenter', (e) => this._onDragEnter(e));
    document.addEventListener('dragover', (e) => this._onDragOver(e));
    document.addEventListener('dragleave', (e) => this._onDragLeave(e));
    document.addEventListener('drop', (e) => this._onDrop(e));

    const browseBtn = document.getElementById('btn-browse');
    if (browseBtn) {
      browseBtn.addEventListener('click', () => this._openNativeDialog());
    }
  }

  async _openNativeDialog() {
    try {
      const picked = await window.funsync.openFileDialog();
      if (!picked || picked.length === 0) return;
      const files = this._withoutAppleDouble(picked);
      if (files.length === 0) return;

      const ordered = this._videosFirst(files);
      const withScript = this._hasFunscript(ordered);
      for (const fileData of ordered) {
        const ext = this._getExtension(fileData.name);

        if (VIDEO_EXTENSIONS.includes(ext)) {
          this.onVideoFile({
            name: fileData.name,
            path: fileData.path,
            _isPathBased: true,
          }, { withScript });
        } else if (FUNSCRIPT_EXTENSIONS.includes(ext)) {
          const blob = new Blob([fileData.textContent], { type: 'application/json' });
          const file = new File([blob], fileData.name);
          file.path = fileData.path;
          this.onFunscriptFile(file);
        } else if (SUBTITLE_EXTENSIONS.includes(ext) && this.onSubtitleFile) {
          const blob = new Blob([fileData.textContent], { type: 'text/plain' });
          const file = new File([blob], fileData.name);
          this.onSubtitleFile(file);
        } else {
          this.onUnsupported(t('dropZone.unsupportedFileType', { name: fileData.name }));
        }
      }
    } catch (err) {
      console.error('File dialog error:', err);
    }
  }

  /**
   * Show the drop-zone overlay. Toggles the rejection variant based on
   * whether the dragged data includes any supported file types.
   * @param {DragEvent} e
   */
  _showOverlay(e) {
    if (!this.dropZone) return;
    this.dropZone.hidden = false;
    this.dropZone.setAttribute('aria-hidden', 'false');
    this.dropZone.classList.add('drop-zone--active');
    // Detect rejection — items[i].kind === 'file' carries `type` (MIME)
    // but extensions aren't in the dataTransfer until drop. Best we can
    // do during dragover is check `type`. If at least one item looks
    // like an accepted MIME prefix (video/, audio/, text/, application/
    // for funscript), we accept; if every item is something else (image
    // or empty type with file kind), we reject.
    const items = Array.from(e.dataTransfer?.items || []);
    if (items.length > 0 && items.every(item => item.kind === 'file' && this._isObviouslyRejected(item.type))) {
      this.dropZone.classList.add('drop-zone-overlay--reject');
    } else {
      this.dropZone.classList.remove('drop-zone-overlay--reject');
    }
  }

  _hideOverlay() {
    if (!this.dropZone) return;
    this.dropZone.hidden = true;
    this.dropZone.setAttribute('aria-hidden', 'true');
    this.dropZone.classList.remove('drop-zone--active');
    this.dropZone.classList.remove('drop-zone-overlay--reject');
  }

  /**
   * MIME-based heuristic for rejection during dragover (extensions
   * aren't accessible until drop). Returns true if the type is clearly
   * not one of our supported formats. Conservative — when in doubt we
   * accept and let the drop handler do the real extension check.
   */
  _isObviouslyRejected(mime) {
    if (!mime) return false; // empty MIME is common; defer judgement
    return mime.startsWith('image/')
        || mime.startsWith('font/')
        || mime === 'application/zip'
        || mime === 'application/pdf'
        || mime === 'application/x-msdownload';
  }

  /**
   * True only for OS FILE drags. Internal HTML5 element drags (e.g.
   * reordering rows in the queue panel) also bubble to document, but they
   * carry `text/*` data, not `Files`. Without this guard the file
   * drop-zone overlay pops up over the queue during a reorder AND covers
   * the drop target so the row never lands — breaking queue drag-reorder.
   */
  _isFileDrag(e) {
    const types = e?.dataTransfer?.types;
    if (!types) return false;
    return Array.from(types).includes('Files');
  }

  _onDragEnter(e) {
    if (!this._isFileDrag(e)) return; // internal drag (queue reorder etc.)
    e.preventDefault();
    this._dragDepth++;
    this._showOverlay(e);
  }

  _onDragOver(e) {
    if (!this._isFileDrag(e)) return; // let internal drags reach their targets
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    // Re-evaluate rejection on every dragover — the user may drag
    // multiple file types in sequence.
    this._showOverlay(e);
  }

  _onDragLeave(e) {
    if (!this._isFileDrag(e)) return; // internal drag — overlay isn't showing
    e.preventDefault();
    this._dragDepth = Math.max(0, this._dragDepth - 1);
    // Only hide when we've left every nested element AND the drag has
    // truly left the document (relatedTarget null for the latter).
    if (this._dragDepth === 0 || e.relatedTarget === null || !document.contains(e.relatedTarget)) {
      this._dragDepth = 0;
      this._hideOverlay();
    }
  }

  /**
   * Real filesystem path for a dropped File, or '' if there isn't one.
   *
   * Electron removed the non-standard `File.path` in v32 (we are on 41), so
   * a dropped file arrived with `path === undefined` and every path-keyed
   * feature silently switched off — VR format panel, funscript auto-pairing,
   * resume, script variations, queue context, screenshots, remux fallback,
   * editor autosave target. Playback still worked via a blob URL, which is
   * exactly why nobody noticed: the video played, so the drop looked fine.
   * terijapl reported the one visible symptom (#284) — Ctrl+Shift+R saying
   * "no video loaded" on a dropped video.
   *
   * `webUtils.getPathForFile` is the supported replacement, exposed through
   * the preload because `webUtils` itself cannot cross the context bridge.
   *
   * Returns '' rather than throwing for the cases that legitimately have no
   * path (a File constructed in-page, a synthetic drop in tests, a browser
   * build with no preload), so callers keep the old blob behaviour.
   */
  _resolvePath(file) {
    try {
      return window.funsync?.getPathForFile?.(file) || '';
    } catch {
      return '';
    }
  }

  _onDrop(e) {
    if (!this._isFileDrag(e)) return; // internal drag — let the target handle it
    e.preventDefault();
    this._dragDepth = 0;
    this._hideOverlay();

    const dropped = Array.from(e.dataTransfer.files);
    if (dropped.length === 0) return;
    const files = this._withoutAppleDouble(dropped);
    if (files.length === 0) return;

    let acceptedCount = 0;
    let rejectedNames = [];
    const ordered = this._videosFirst(files);
    const withScript = this._hasFunscript(ordered);
    for (const file of ordered) {
      const ext = this._getExtension(file.name);
      const path = this._resolvePath(file);
      if (VIDEO_EXTENSIONS.includes(ext)) {
        // With a real path, hand over the same shape the native dialog
        // produces so the two entry points are indistinguishable
        // downstream. Without one, pass the File through as before: it
        // still plays via a blob URL, just without path-keyed features.
        this.onVideoFile(path
          ? { name: file.name, path, _isPathBased: true }
          : file, { withScript });
        acceptedCount++;
      } else if (FUNSCRIPT_EXTENSIONS.includes(ext)) {
        // app.js reads `file.path` to set the editor's autosave target.
        // Assigning rather than rebuilding keeps `file.text()` working.
        if (path) file.path = path;
        this.onFunscriptFile(file);
        acceptedCount++;
      } else if (SUBTITLE_EXTENSIONS.includes(ext) && this.onSubtitleFile) {
        if (path) file.path = path;
        this.onSubtitleFile(file);
        acceptedCount++;
      } else {
        rejectedNames.push(file.name);
      }
    }
    if (rejectedNames.length > 0) {
      const supportedList = ALL_ACCEPTED.join(', ');
      this.onUnsupported(
        rejectedNames.length === 1
          ? t('dropZone.unsupportedFile', { name: rejectedNames[0], supported: supportedList })
          : t('dropZone.unsupportedFiles', { names: rejectedNames.join(', '), supported: supportedList })
      );
    }
  }

  /**
   * The picked or dropped files without macOS `._` metadata files (PR #5,
   * apple-double.js). Dragging a whole folder's files from an exFAT drive or a
   * Mac share brings `._Video.mp4` / `._Video.funscript` along: loaded, the
   * second video replaced the real one and the script failed to parse. They
   * are left out quietly when anything else came with them; when they were
   * ALL there was, the user is told why nothing opened.
   */
  _withoutAppleDouble(files) {
    const list = Array.from(files);
    const kept = list.filter((f) => !isAppleDoubleName(f?.name || ''));
    const skipped = list.length - kept.length;
    if (skipped > 0) {
      console.info(`[DragDrop] Left out ${skipped} macOS metadata file(s) (names starting with "._")`);
      if (kept.length === 0) {
        this.onUnsupported?.(t('dropZone.appleDoubleOnly', { name: list[0]?.name || '', count: skipped }));
      }
    }
    return kept;
  }

  /**
   * The files in the order they are handed over: videos first, then
   * funscripts, then subtitles, then the rest, each kind in the order given
   * (R3-16, also in v0.9.2). They used to go in the list's own order, which
   * is whatever the file manager or the dialog hands over, and a funscript
   * or subtitle listed before its video landed on the OLD video; then the
   * new video's load replaced the script or cleared the subtitle. Loading
   * the video first gives what came with it the new video to land on.
   */
  _videosFirst(files) {
    const rank = (f) => {
      const ext = this._getExtension(f?.name || '');
      if (VIDEO_EXTENSIONS.includes(ext)) return 0;
      if (FUNSCRIPT_EXTENSIONS.includes(ext)) return 1;
      if (SUBTITLE_EXTENSIONS.includes(ext)) return 2;
      return 3;
    };
    return Array.from(files)
      .map((file, i) => ({ file, i, r: rank(file) }))
      .sort((a, b) => a.r - b.r || a.i - b.i)
      .map(({ file }) => file);
  }

  /**
   * Does this pick or drop carry a funscript? Told to `onVideoFile` with each
   * video (`{ withScript }`), before the script is handed over, so the app
   * can hold the video's autoplay for the script's cloud upload from the
   * start (the O / drag-and-drop upload gate, block F; the library open's
   * FT-112 gate) and does not look for a script of its own.
   */
  _hasFunscript(files) {
    return files.some((f) => FUNSCRIPT_EXTENSIONS.includes(this._getExtension(f?.name || '')));
  }

  _getExtension(filename) {
    const dot = filename.lastIndexOf('.');
    if (dot === -1) return '';
    return filename.slice(dot).toLowerCase();
  }
}
