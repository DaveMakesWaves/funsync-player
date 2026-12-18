// "ffmpeg is missing" (forum #479, Tasoga, 2026-12-03).
//
// No Windows release up to v0.12.0 shipped ffmpeg (CI downloaded it for Linux
// only). Without it every thumbnail and every video's details failed, the
// library fell back to decoding thumbnails in hidden <video> elements that
// fought the playing video for the decoder, and nothing told the user why.
// The build is fixed; this is the message for any install that still has no
// ffmpeg (a damaged install, antivirus, a copied folder): asked once at
// start-up, once the backend listens, through GET /api/media/tools.

/**
 * Ask the backend whether ffmpeg and ffprobe can be run.
 * @param {{ port: number, fetchFn?: typeof fetch }} o
 * @returns {Promise<{ffmpeg: boolean, ffprobe: boolean, bundled?: boolean}|null>}
 *   null when the backend could not be asked (no warning then: a missing
 *   backend has its own banner).
 */
export async function fetchFfmpegTools({ port, fetchFn = globalThis.fetch } = {}) {
  if (!port || typeof fetchFn !== 'function') return null;
  try {
    const r = await fetchFn(`http://127.0.0.1:${port}/api/media/tools`);
    if (!r?.ok) return null;
    const j = await r.json();
    if (typeof j?.ffmpeg !== 'boolean' || typeof j?.ffprobe !== 'boolean') return null;
    return j;
  } catch {
    return null;
  }
}

/**
 * Which tools are missing, in a fixed order: [] when both run.
 * @param {{ffmpeg: boolean, ffprobe: boolean}|null} tools
 * @returns {string[]}
 */
export function missingTools(tools) {
  if (!tools) return [];
  const out = [];
  if (tools.ffmpeg === false) out.push('ffmpeg');
  if (tools.ffprobe === false) out.push('ffprobe');
  return out;
}

/**
 * The warning's content: what is missing, what that breaks, what to do, and
 * a button that opens the folder the two files belong in.
 * @param {object} o
 * @param {string[]} o.missing
 * @param {(key: string, vars?: object) => string} o.t
 * @param {() => Promise<unknown>} [o.openFolder]
 * @param {Document} [o.doc]
 * @returns {HTMLElement}
 */
export function buildFfmpegWarning({ missing, t, openFolder, doc = document }) {
  const box = doc.createElement('div');
  box.className = 'toast__row ffmpeg-warning';
  const text = doc.createElement('span');
  const title = doc.createElement('strong');
  title.textContent = t('backend.ffmpegMissingTitle', { tools: missing.join(' + ') });
  text.appendChild(title);
  text.appendChild(doc.createTextNode(' ' + t('backend.ffmpegMissingDetail')));
  box.appendChild(text);
  if (typeof openFolder === 'function') {
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = 'toast__action';
    btn.textContent = t('backend.ffmpegMissingOpenFolder');
    btn.addEventListener('click', (e) => {
      // Not a click on the toast's body: that one closes it.
      e.stopPropagation();
      Promise.resolve(openFolder()).catch(() => {});
    });
    box.appendChild(btn);
  }
  return box;
}
