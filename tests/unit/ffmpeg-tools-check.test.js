/**
 * jsdom: the warning is a DOM element, and app.js's method shows a toast.
 */
// "ffmpeg is missing" (forum #479). No Windows release up to v0.12.0 shipped
// ffmpeg; every thumbnail and every video's details failed and nothing said
// why. At start-up, once the backend listens, the app asks GET
// /api/media/tools and, when ffmpeg or ffprobe cannot be run, shows a toast
// that stays until closed, with a button that opens the ffmpeg folder.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fetchFfmpegTools, missingTools, buildFfmpegWarning } from '../../renderer/js/ffmpeg-tools-check.js';
import { liftAppClass } from './helpers/app-methods.js';
import en from '../../renderer/locales/en.json';

const tEn = (key, vars = {}) => {
  const v = key.split('.').reduce((o, k) => o?.[k], en);
  return typeof v === 'string' ? v.replace(/\{(\w+)\}/g, (_m, k) => vars[k] ?? '') : key;
};
const answer = (body, ok = true) => vi.fn(async () => ({ ok, json: async () => body }));

describe('fetchFfmpegTools', () => {
  it('asks the backend on the given port', async () => {
    const fetchFn = answer({ ffmpeg: true, ffprobe: true, bundled: true });
    expect(await fetchFfmpegTools({ port: 5123, fetchFn })).toEqual({ ffmpeg: true, ffprobe: true, bundled: true });
    expect(fetchFn).toHaveBeenCalledWith('http://127.0.0.1:5123/api/media/tools');
  });

  it('cannot ask: null, never "missing" (a down backend has its own banner)', async () => {
    expect(await fetchFfmpegTools({ port: 5123, fetchFn: vi.fn(async () => { throw new Error('ECONNREFUSED'); }) })).toBeNull();
    expect(await fetchFfmpegTools({ port: 5123, fetchFn: answer({}, false) })).toBeNull();
    expect(await fetchFfmpegTools({ port: 5123, fetchFn: answer({ ffmpeg: 'yes' }) })).toBeNull();
    expect(await fetchFfmpegTools({ port: 0, fetchFn: answer({ ffmpeg: true, ffprobe: true }) })).toBeNull();
  });
});

describe('missingTools', () => {
  it('names what is missing, in order', () => {
    expect(missingTools({ ffmpeg: true, ffprobe: true })).toEqual([]);
    expect(missingTools({ ffmpeg: false, ffprobe: true })).toEqual(['ffmpeg']);
    expect(missingTools({ ffmpeg: true, ffprobe: false })).toEqual(['ffprobe']);
    expect(missingTools({ ffmpeg: false, ffprobe: false })).toEqual(['ffmpeg', 'ffprobe']);
    expect(missingTools(null)).toEqual([]);
  });
});

describe('the warning', () => {
  it('says what is missing, what breaks and what to do; its button opens the folder without closing the toast', () => {
    const openFolder = vi.fn(async () => ({ success: true }));
    const el = buildFfmpegWarning({ missing: ['ffmpeg', 'ffprobe'], t: tEn, openFolder });
    expect(el.textContent).toContain('ffmpeg + ffprobe not found.');
    expect(el.textContent).toContain('Thumbnails, video details and Convert to play will not work.');
    const parent = document.createElement('div');
    const bodyClick = vi.fn();
    parent.addEventListener('click', bodyClick);
    parent.appendChild(el);
    const btn = el.querySelector('button.toast__action');
    expect(btn.textContent).toBe('Open the ffmpeg folder');
    btn.click();
    expect(openFolder).toHaveBeenCalledTimes(1);
    expect(bodyClick).not.toHaveBeenCalled();
  });

  it('no folder to open (an older preload): no button', () => {
    const el = buildFfmpegWarning({ missing: ['ffprobe'], t: tEn });
    expect(el.querySelector('button')).toBeNull();
    expect(el.textContent).toContain('ffprobe not found.');
  });
});

describe("app.js _warnIfFfmpegMissing (the real method)", () => {
  let showToast; let App; let fetchSpy;
  beforeEach(() => {
    showToast = vi.fn();
    fetchSpy = vi.fn();
    globalThis.fetch = fetchSpy;
    App = liftAppClass(['_warnIfFfmpegMissing'], {
      afterBackendReady: (fn) => fn(),
      fetchFfmpegTools: (o) => fetchFfmpegTools({ ...o, fetchFn: fetchSpy }),
      missingTools,
      buildFfmpegWarning,
      showToast,
      t: tEn,
    });
    window.funsync = { ...(window.funsync || {}), openFfmpegFolder: vi.fn(async () => ({ success: true })) };
  });
  const flush = () => new Promise((r) => setTimeout(r, 0));

  it('both found: no toast', async () => {
    fetchSpy.mockResolvedValue({ ok: true, json: async () => ({ ffmpeg: true, ffprobe: true }) });
    const app = new App(); app.backendPort = 5123;
    app._warnIfFfmpegMissing();
    await flush();
    expect(showToast).not.toHaveBeenCalled();
  });

  it('missing: one error toast that stays (duration 0), once per start', async () => {
    fetchSpy.mockResolvedValue({ ok: true, json: async () => ({ ffmpeg: false, ffprobe: false }) });
    const app = new App(); app.backendPort = 5123;
    app._warnIfFfmpegMissing();
    app._warnIfFfmpegMissing();
    await flush();
    expect(showToast).toHaveBeenCalledTimes(1);
    const [el, type, duration] = showToast.mock.calls[0];
    expect(type).toBe('error');
    expect(duration).toBe(0);
    expect(el.textContent).toContain('ffmpeg + ffprobe not found.');
    el.querySelector('button').click();
    await flush();
    expect(window.funsync.openFfmpegFolder).toHaveBeenCalledTimes(1);
  });

  it('the folder cannot be opened: says so with the path', async () => {
    fetchSpy.mockResolvedValue({ ok: true, json: async () => ({ ffmpeg: false, ffprobe: true }) });
    window.funsync.openFfmpegFolder = vi.fn(async () => ({ success: false, path: 'C:\\FunSync\\ffmpeg' }));
    const app = new App(); app.backendPort = 5123;
    app._warnIfFfmpegMissing();
    await flush();
    showToast.mock.calls[0][0].querySelector('button').click();
    await flush(); await flush();
    expect(showToast).toHaveBeenCalledTimes(2);
    expect(showToast.mock.calls[1][0]).toBe('Could not open the folder: C:\\FunSync\\ffmpeg');
  });

  it('the backend cannot be asked: no toast', async () => {
    fetchSpy.mockRejectedValue(new Error('ECONNREFUSED'));
    const app = new App(); app.backendPort = 5123;
    app._warnIfFfmpegMissing();
    await flush();
    expect(showToast).not.toHaveBeenCalled();
  });
});

describe('app.js calls it at start-up through the optional form', () => {
  it('init calls this._warnIfFfmpegMissing?.()', async () => {
    const { APP_SRC } = await import('./helpers/app-methods.js');
    expect(APP_SRC).toContain('this._warnIfFfmpegMissing?.();');
  });
});
