// What's new after an update: what each release shows, picked by hand
// (notes/features/SCOPE-whats-new.md). Data only; whats-new.js picks from it.
//
// An empty list shows nothing anywhere: no dialog, nothing in Settings > Help.
//
// {
//   version: '0.12.0',           // the version that SHIPS
//   highlights: [{ id }],        // whatsNew.items.<id>.title / .text, in all 8 locales
//   changed: [
//     { id },                    // applies to everyone
//     { id, migration },         // only if that store.js migration changed something here
//   ],
// }
//
// Any item can have `platforms: ['win32']`, and a changed item can have
// `elsewhere`: a SETTINGS_ELSEWHERE id (settings-panel.js) for its Open button.
// A release with nothing to show: { version: '0.12.1', quiet: true }.
//
// When a later release moves, renames or removes something, edit or remove
// its item here: someone who skips versions must never read about something
// that has gone.

export const WHATS_NEW = [];
