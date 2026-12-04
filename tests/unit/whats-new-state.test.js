/**
 * @vitest-environment node
 * No DOM required — skips jsdom construction. See notes/CLAUDE.md
 * "Test environments" before changing this or adding DOM here.
 */
// What's new after an update: which version was seen (electron/whats-new-state.js,
// notes/features/SCOPE-whats-new.md). The REAL module, the real atomic write
// and the real new-install answer (data-backup.js), in a temp userData dir:
// each launch() is one start of the app. Asserted is what the page is told
// and what the next launch reads.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import state from '../../electron/whats-new-state.js';
import dataBackup from '../../electron/data-backup.js';
import * as page from '../../renderer/js/whats-new.js';

const { createWhatsNewState, parseVersion, compareParsed } = state;

let dir;
let log;
const file = () => path.join(dir, 'whats-new.json');
const onDisk = () => JSON.parse(fs.readFileSync(file(), 'utf8'));

async function launch(version, opts = {}, deps = {}) {
  const s = createWhatsNewState({ log, ...deps });
  await s.init({ userDataDir: dir, version, ...opts });
  return s;
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'funsync-whats-new-'));
  log = { warn: vi.fn() };
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('a new install', () => {
  it('shows nothing, and the next update does', async () => {
    const first = await launch('0.12.0', { fresh: true, appliedMigrations: ['x'] });
    expect(first.get()).toEqual({ version: '0.12.0', lastSeen: '0.12.0', pending: false, changed: [] });
    expect(onDisk()).toEqual({ lastSeen: '0.12.0', changed: [] });
    expect((await launch('0.12.0')).get().pending).toBe(false);
    expect((await launch('0.13.0')).get()).toMatchObject({ lastSeen: '0.12.0', pending: true });
  });

  it('is what data-backup calls fresh; a lost config is not one', async () => {
    const boot = () => dataBackup.verifyAndRecover({ userDataDir: dir });
    const launchAsMain = async () => launch('0.12.0', { fresh: (await boot()).fresh === true });
    expect((await launchAsMain()).get().pending).toBe(false);

    // Ran here before (a backups folder), config and whats-new.json gone.
    fs.rmSync(file());
    fs.mkdirSync(dataBackup.resolvePaths(dir).backupDir, { recursive: true });
    expect((await boot()).fellBack).toBe(true);
    expect((await launchAsMain()).get()).toMatchObject({ lastSeen: null, pending: true });
  });
});

describe('an update', () => {
  it('the first build with What\'s new: the last version is not known', async () => {
    expect((await launch('0.12.0')).get()).toEqual({ version: '0.12.0', lastSeen: null, pending: true, changed: [] });
  });

  it('waits for every launch until it is seen, then never again', async () => {
    expect((await launch('0.12.0')).get().pending).toBe(true);
    const second = await launch('0.12.0');
    expect(second.get().pending).toBe(true);
    expect(second.get().pending).toBe(true); // a reload asks again
    expect(await second.markSeen()).toBe(true);
    expect(second.get()).toEqual({ version: '0.12.0', lastSeen: '0.12.0', pending: false, changed: [] });
    expect((await launch('0.12.0')).get().pending).toBe(false);
  });

  it('0.10.0 is newer than 0.9.2', async () => {
    await (await launch('0.9.2')).markSeen();
    expect((await launch('0.10.0')).get()).toMatchObject({ lastSeen: '0.9.2', pending: true });
  });

  it('a pre-release shows its version once, and the final one does not repeat it', async () => {
    await (await launch('0.12.0-experimental.0')).markSeen();
    expect(onDisk().lastSeen).toBe('0.12.0');
    expect((await launch('0.12.0')).get().pending).toBe(false);
  });

  it('an older version shows nothing and never lowers the saved one', async () => {
    await (await launch('0.13.0')).markSeen();
    const older = await launch('0.12.0');
    expect(older.get().pending).toBe(false);
    await older.markSeen(); // Settings > Help
    expect(onDisk().lastSeen).toBe('0.13.0');
    expect((await launch('0.13.0')).get().pending).toBe(false);
  });
});

describe('what a migration changed', () => {
  it('is kept until it is seen: only the first launch is told', async () => {
    await (await launch('0.12.0')).markSeen();
    expect((await launch('0.13.0', { appliedMigrations: ['a'] })).get().changed).toEqual(['a']);
    // Closed before the dialog opened. The store reports nothing now.
    expect((await launch('0.13.0', { appliedMigrations: [] })).get().changed).toEqual(['a']);
    // Another update before it was seen adds its own.
    const later = await launch('0.14.0', { appliedMigrations: ['b', 'a'] });
    expect(later.get()).toMatchObject({ lastSeen: '0.12.0', changed: ['a', 'b'] });
    await later.markSeen();
    expect(onDisk()).toEqual({ lastSeen: '0.14.0', changed: [] });
  });

  it('is kept when the last version is not known either', async () => {
    await launch('0.12.0', { appliedMigrations: ['a'] });
    expect((await launch('0.12.0')).get()).toMatchObject({ lastSeen: null, pending: true, changed: ['a'] });
  });

  it('a restore that runs one again on the same version adds nothing', async () => {
    await (await launch('0.12.0')).markSeen();
    expect((await launch('0.12.0', { appliedMigrations: ['a'] })).get()).toMatchObject({ pending: false, changed: [] });
    expect((await launch('0.13.0')).get().changed).toEqual([]);
  });

  it('going back a version keeps it for the way up again', async () => {
    await (await launch('0.12.0')).markSeen();
    await launch('0.13.0', { appliedMigrations: ['a'] });
    const back = await launch('0.12.0');
    expect(back.get()).toMatchObject({ pending: false, changed: [] });
    await back.markSeen();
    expect((await launch('0.13.0')).get()).toMatchObject({ pending: true, changed: ['a'] });
  });
});

describe('a bad file never stops the app', () => {
  it.each([
    ['not JSON', '{"lastSeen": "0.1'],
    ['empty', ''],
    ['null', 'null'],
    ['the wrong shapes', '{"lastSeen": 12, "changed": "a"}'],
  ])('%s: the last version is not known, and seeing it repairs the file', async (_name, text) => {
    fs.writeFileSync(file(), text);
    const s = await launch('0.12.0');
    expect(s.get()).toEqual({ version: '0.12.0', lastSeen: null, pending: true, changed: [] });
    await s.markSeen();
    expect(onDisk()).toEqual({ lastSeen: '0.12.0', changed: [] });
  });

  it('cannot be read: said in the log, treated as not known', async () => {
    const readFile = async () => { throw Object.assign(new Error('locked'), { code: 'EBUSY' }); };
    expect((await launch('0.12.0', {}, { readFile })).get()).toMatchObject({ lastSeen: null, pending: true });
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('locked'));
  });

  it('cannot be written: startup goes on, and it is seen for this launch only', async () => {
    const writeFile = async () => { throw new Error('disk full'); };
    await launch('0.12.0', { fresh: true }, { writeFile });
    const s = await launch('0.12.0', { appliedMigrations: ['a'] }, { writeFile });
    expect(s.get()).toMatchObject({ pending: true, changed: ['a'] });
    expect(await s.markSeen()).toBe(false);
    expect(s.get().pending).toBe(false);
    expect((await launch('0.12.0')).get().pending).toBe(true);
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('disk full'));
  });

  it('an app version it cannot read shows nothing and saves nothing', async () => {
    const s = await launch('dev');
    expect(s.get().pending).toBe(false);
    await s.markSeen();
    expect(fs.existsSync(file())).toBe(false);
  });
});

describe('main and the page read versions the same way (twins)', () => {
  it.each(['0.12.0', 'v0.12.0', ' 1.2.3 ', '0.12.0-experimental.1', '1.2.3+build', '1.2', '', 'dev', '1.2.3.4', null, 12])('%j', (v) => {
    expect(page.parseVersion(v)).toEqual(parseVersion(v));
  });

  it('and order them the same way', () => {
    const list = [[0, 9, 2], [0, 10, 0], [0, 10, 1], [1, 0, 0]];
    for (const a of list) {
      for (const b of list) expect(Math.sign(page.compareParsed(a, b))).toBe(Math.sign(compareParsed(a, b)));
    }
    expect(compareParsed([0, 9, 2], [0, 10, 0])).toBeLessThan(0);
  });
});
