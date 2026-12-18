/**
 * @vitest-environment node
 * No DOM required: reads the installer script and electron-builder's templates as text.
 * See notes/CLAUDE.md "Test environments" before changing this or adding DOM here.
 */
// The installer's "is FunSync running?" check (installer/installer.nsh, 2026-12-08).
//
// electron-builder 26 finds the app's processes with a PowerShell command that has
// the install folder written into it between single quotes. A folder with an
// apostrophe (C:\Users\O'Brien\AppData\Local\Programs\FunSync Player) ends that
// quoted string early: PowerShell cannot parse the command, the check answers
// "not running", and the installer replaces files the app and its backend still
// have open. installer.nsh replaces builder's check (its customCheckAppRunning
// hook) with the same logic, the folder handed to PowerShell in an environment
// variable instead. Found in the Electron 41 -> 45 / builder 25 -> 26 update test.
import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'fs';
import { join } from 'path';

const ROOT = join(__dirname, '..', '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');
const BUILDER_TEMPLATE = 'node_modules/app-builder-lib/templates/nsis/include/allowOnlyOneInstallerInstance.nsh';

describe('installer: the running-app check survives any install folder', () => {
  const nsh = read('installer/installer.nsh');
  const code = nsh.split(/\r?\n/).filter((l) => !/^\s*;/.test(l)).join('\n');

  it('electron-builder.yml uses it for the NSIS installer', () => {
    const yml = read('electron-builder.yml');
    const nsis = yml.slice(yml.indexOf('\nnsis:'));
    expect(nsis).toMatch(/\n {2}include: installer\/installer\.nsh\b/);
  });

  it('defines the hook electron-builder calls instead of its own check', () => {
    expect(code).toMatch(/!macro customCheckAppRunning\b/);
    // builder skips these when the hook is defined, so the script must bring them itself
    expect(code).toMatch(/!include "getProcessInfo\.nsh"/);
    expect(code).toMatch(/^Var pid$/m);
  });

  it('electron-builder still offers that hook (a builder update that drops it would bring the bug back)', () => {
    if (!existsSync(join(ROOT, BUILDER_TEMPLATE))) return; // no node_modules: nothing to compare
    const t = read(BUILDER_TEMPLATE);
    expect(t).toMatch(/!ifmacrodef customCheckAppRunning\s+!insertmacro customCheckAppRunning/);
    expect(t).toMatch(/!macro IS_POWERSHELL_AVAILABLE/);
  });

  it('never writes the install folder into a PowerShell command', () => {
    const ps = code.split('\n').filter((l) => /PowerShellPath/.test(l) && /nsExec::Exec/.test(l));
    expect(ps.length).toBe(2); // find and kill
    for (const l of ps) {
      expect(l).not.toMatch(/\$INSTDIR/);
      expect(l).toMatch(/\$\$env:FUNSYNC_INSTDIR/);
    }
    expect(code).toMatch(/SetEnvironmentVariable\(t "FUNSYNC_INSTDIR", t "\$INSTDIR"\)/);
    // the variable is set before anything looks for the app
    expect(code.indexOf('SetEnvironmentVariable')).toBeLessThan(code.indexOf('!insertmacro FUNSYNC_FIND_PROCESS'));
  });

  it('keeps builder 26\'s behaviour otherwise: ask, close, force-close, then the manual-close prompt', () => {
    expect(code).toMatch(/MessageBox MB_OKCANCEL\|MB_ICONEXCLAMATION "\$\(appRunning\)" \/SD IDOK/);
    expect(code).toMatch(/!insertmacro FUNSYNC_KILL_PROCESS "\$\{APP_EXECUTABLE_FILENAME\}" 0/);
    expect(code).toMatch(/!insertmacro FUNSYNC_KILL_PROCESS "\$\{APP_EXECUTABLE_FILENAME\}" 1/);
    expect(code).toMatch(/MessageBox MB_RETRYCANCEL\|MB_ICONEXCLAMATION "\$\(appCannotBeClosed\)" \/SD IDCANCEL/);
    // without PowerShell: tasklist / taskkill by the exe's name, as builder
    expect(code).toMatch(/tasklist \/FI "USERNAME eq %USERNAME%" \/FI "IMAGENAME eq \$\{_FILE\}"/);
    // an update waits for the app to quit by itself first
    expect(code).toMatch(/\$\{if\} \$\{isUpdated\}\s+# allow app to exit without explicit kill\s+Sleep 300/);
  });
});
