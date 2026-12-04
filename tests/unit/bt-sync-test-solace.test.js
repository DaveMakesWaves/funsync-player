// The Bluetooth sync test's Measure with a Lovense Solace (forum #455,
// 2026-12-02): it measures with stop commands, and a stop starts that toy
// moving, so the Solace is left out. With only a Solace connected the dialog
// says why instead of "No answer came back". jsdom: the real dialog.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { openBtSyncTestDialog } from '../../renderer/components/bt-sync-test-dialog.js';
import en from '../../renderer/locales/en.json';

const SOLACE = { index: 0, name: 'Lovense Solace Pro', canLinear: true, canOscillate: true };
const EDGE = { index: 1, name: 'Lovense Edge', canVibrate: true };

function open(devices) {
  const manager = {
    connected: true,
    devices,
    measureRoundTrip: vi.fn(async () => [40, 42, 44]),
    stopDevice: vi.fn(),
  };
  openBtSyncTestDialog({ manager, settings: { get: () => 0, set: vi.fn() } });
  return manager;
}
const flush = () => new Promise((r) => setTimeout(r, 0));

afterEach(() => { document.body.innerHTML = ''; });

describe('sync test Measure with a Lovense Solace', () => {
  it('only a Solace: nothing is measured, and the dialog says why', async () => {
    const manager = open([SOLACE]);
    document.querySelector('.bt-sync-test__measure').click();
    await flush();
    expect(manager.measureRoundTrip).not.toHaveBeenCalled();
    expect(document.querySelector('.bt-sync-test__result').textContent).toBe(en.connection.syncTest.measureSkippedSolace);
    expect(document.querySelector('.bt-sync-test__measure').disabled).toBe(false);
  });

  it('a Solace and another toy: only the other toy is measured', async () => {
    const manager = open([SOLACE, EDGE]);
    document.querySelector('.bt-sync-test__measure').click();
    await flush();
    await flush();
    expect(manager.measureRoundTrip).toHaveBeenCalledTimes(1);
    expect(manager.measureRoundTrip.mock.calls[0][0]).toBe(1);
    expect(document.querySelector('.bt-sync-test__result').textContent).not.toBe(en.connection.syncTest.measureSkippedSolace);
  });
});
