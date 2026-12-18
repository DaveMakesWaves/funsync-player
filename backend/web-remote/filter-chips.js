// Phone filter chips: which chips show, with what text (FT-063).
//
// Pure: no DOM, no module state. app.js `renderFilterChips` draws what this
// returns. The labels were an English literal map, so the chip text and its
// "Remove filter: ..." aria-label stayed English in every language although
// the filter sheet, with the same four words, was translated. They come from
// the filter sheet's own keys now, through the phone's `t`.

/** The "no filter" value per filter; a chip shows only for anything else. */
export const FILTER_DEFAULTS = { tab: 'all', vr: 'all', type: 'all', post: 'any', tagged: 'any', speedDevice: 'any' };

/** The filter sheet's key for each filter value, so chip and sheet agree. */
const LABEL_KEYS = {
  tab: {
    matched: 'webRemote.filterSheet.matchMatched',
    unmatched: 'webRemote.filterSheet.matchUnmatched',
  },
  vr: {
    vr: 'webRemote.filterSheet.vrOnly',
    flat: 'webRemote.filterSheet.vrFlat',
  },
  // Videos or audio files (2026-12-15).
  type: {
    video: 'webRemote.filterSheet.typeVideo',
    audio: 'webRemote.filterSheet.typeAudio',
  },
  // EroScripts post and Tagged (2026-12-10, as the desktop's Filters).
  post: {
    linked: 'webRemote.filterSheet.postLinked',
    unlinked: 'webRemote.filterSheet.postUnlinked',
  },
  tagged: {
    tagged: 'webRemote.filterSheet.taggedYes',
    untagged: 'webRemote.filterSheet.taggedNo',
  },
};

/**
 * @param {{tab?: string, vr?: string, tags?: string[]}} state the phone's `uiState`
 * @param {(key: string, params?: object) => string} t the phone's i18n `t`
 * @param {{tagLabel?: (key: string) => string, deviceLabel?: (id: string) => string}} [options] `tagLabel` gives a
 *   picked tag's chip text (app.js: "Device: the handy", translated); without
 *   it the key is shown. `deviceLabel`: the Device speed chip's device name.
 * @returns {{key: string, value?: string, label: string, ariaLabel: string}[]}
 *   in display order: the match and VR chips, then one chip per picked tag
 *   (`key: 'tag'`, `value`: the tag's key, P1 tags 2026-11-18)
 */
export function chipModel(state, t, { tagLabel, deviceLabel } = {}) {
  const chips = [];
  for (const key of ['tab', 'vr', 'type', 'post', 'tagged']) {
    const value = state?.[key];
    if (!value || value === FILTER_DEFAULTS[key]) continue;
    const labelKey = LABEL_KEYS[key]?.[value];
    const label = labelKey ? t(labelKey) : String(value);
    chips.push({ key, label, ariaLabel: t('webRemote.filterChips.removeAria', { label }) });
  }
  // Device speed (2026-12-10): "Fits Handy 2" / "Too fast for Handy 2", as the desktop's chip.
  const device = state?.speedDevice;
  if (device && device !== FILTER_DEFAULTS.speedDevice) {
    const name = typeof deviceLabel === 'function' ? String(deviceLabel(device)) : String(device);
    const label = t(state?.speedShow === 'tooFast' ? 'webRemote.filterChips.speedTooFast' : 'webRemote.filterChips.speedFits', { device: name });
    chips.push({ key: 'speedDevice', label, ariaLabel: t('webRemote.filterChips.removeAria', { label }) });
  }
  const seen = new Set();
  for (const value of Array.isArray(state?.tags) ? state.tags : []) {
    if (typeof value !== 'string' || !value || seen.has(value)) continue;
    seen.add(value);
    const label = typeof tagLabel === 'function' ? String(tagLabel(value)) : value;
    chips.push({ key: 'tag', value, label, ariaLabel: t('webRemote.filterChips.removeAria', { label }) });
  }
  return chips;
}
