/**
 * @vitest-environment jsdom
 * jsdom on purpose: library.js imports modules that branch on `typeof window`
 * (notes/CLAUDE.md "Test environments").
 */
// A tagging queue (Xai, Discord #feature-requests, 2026-12-04: select videos,
// then step through them: find the post, Get tags, Next). The REAL Library
// `_openTagQueue` with the video options dialog faked to answer Next /
// Previous / Done: the selected videos in the list's order, on Tags, with
// their place in the queue; Previous goes back, never before the first;
// closing ends it and Select mode.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const answers = [];
const opened = [];
vi.mock('../../renderer/components/video-options-dialog.js', () => ({
  openVideoOptionsDialog: vi.fn(async (_host, video, opts) => {
    opened.push({ path: video.path, section: opts.section, queue: { ...opts.queue } });
    return answers.shift() || { kind: 'closed' };
  }),
}));

const { Library } = await import('../../renderer/components/library.js');

const V = (n) => ({ name: `${n}.mp4`, path: `C:\\Lib\\${n}.mp4` });
function makeLib(selected) {
  const lib = Object.create(Library.prototype);
  const videos = [V('A'), V('B'), V('C'), V('D')];
  lib._videos = videos;
  lib._filteredVideos = [videos[3], videos[2], videos[1], videos[0]];   // the list as shown: D C B A
  lib._videosByPath = new Map(videos.map((v) => [v.path, v]));
  lib.getVideoByPath = (p) => lib._videosByPath.get(p);
  lib._selectedPaths = new Set(selected.map((n) => `C:\\Lib\\${n}.mp4`));
  lib._videoOptionsHost = () => ({});
  lib._exitSelectMode = vi.fn();
  lib._applyFilters = vi.fn();
  lib._scanning = false;
  lib._container = null;
  return lib;
}

beforeEach(() => { answers.length = 0; opened.length = 0; });

describe('_openTagQueue', () => {
  it('steps through the selection in the list\u2019s order, on Tags, saying where it is', async () => {
    const lib = makeLib(['A', 'C', 'D']);
    answers.push({ kind: 'queue', step: 1 }, { kind: 'queue', step: 1 }, { kind: 'closed' });
    await lib._openTagQueue();
    expect(opened.map((o) => o.path.split('\\').pop())).toEqual(['D.mp4', 'C.mp4', 'A.mp4']);
    expect(opened.map((o) => o.section)).toEqual(['tags', 'tags', 'tags']);
    expect(opened.map((o) => o.queue)).toEqual([{ index: 0, total: 3 }, { index: 1, total: 3 }, { index: 2, total: 3 }]);
    expect(lib._exitSelectMode).toHaveBeenCalled();
    expect(lib._videoOptionsOpen).toBe(false);
  });

  it('Previous goes back; never before the first', async () => {
    const lib = makeLib(['A', 'B']);
    answers.push({ kind: 'queue', step: 1 }, { kind: 'queue', step: -1 }, { kind: 'queue', step: -1 }, { kind: 'closed' });
    await lib._openTagQueue();
    expect(opened.map((o) => o.queue.index)).toEqual([0, 1, 0, 0]);
  });

  it('the focus goes back to Select, not the page (the button that started it went with Select mode)', async () => {
    const lib = makeLib(['A']);
    document.body.innerHTML = '<div id="lib"><button class="library__select-mode-btn">Select</button><div class="library__grid"></div></div>';
    lib._container = document.getElementById('lib');
    answers.push({ kind: 'closed' });
    await lib._openTagQueue();
    expect(document.activeElement).toBe(lib._container.querySelector('.library__select-mode-btn'));
    expect(lib._applyFilters).toHaveBeenCalled();
  });

  it('closing the dialog ends the queue at once', async () => {
    const lib = makeLib(['A', 'B', 'C']);
    answers.push({ kind: 'closed' });
    await lib._openTagQueue();
    expect(opened).toHaveLength(1);
    expect(lib._exitSelectMode).toHaveBeenCalled();
  });

  it('nothing selected, or a dialog already open: nothing opens', async () => {
    const lib = makeLib([]);
    await lib._openTagQueue();
    const busy = makeLib(['A']);
    busy._videoOptionsOpen = true;
    await busy._openTagQueue();
    expect(opened).toHaveLength(0);
  });
});
