// The phone follows the desktop's Interface style (2026-12-03, Dave: "make
// the web remote reflect the theme set on desktop"; the desktop was on
// Holiday and the phone kept its own Modern look). Option (B) of
// notes/features/SCOPE-modern-theme.md, which had shipped (A), Modern for
// every phone.
//
// /api/remote/locale carries `style` ('classic' | 'modern' | 'holiday') and
// `snow` (Holiday's "Falling snow"). They land on <html> exactly as the
// desktop sets them (renderer/js/holiday.js styleAttributes): Classic is
// data-style="classic", Modern data-style="modern", Holiday data-style="modern"
// plus data-season="holiday" and data-snow. holiday.css does the rest, and
// does nothing outside Holiday.
//
// The snow is the desktop's: the same seeded flakes (snowFlakes is a copy of
// the desktop's, held equal by tests/unit/web-remote-holiday.test.js), shown
// by CSS only and never over a video.

export const HOLIDAY_STYLE = 'holiday';
export const SNOW_FLAKES = 28;

const PAGE_COLOUR = {
  holiday: { dark: '#0e1915', light: '#f7f3ec' },
};

/**
 * The <html> attributes for an Interface style. Pure. Anything this page
 * does not know (an older desktop sends none) is null: keep the page's own.
 * @param {unknown} style
 * @returns {{ style: 'classic'|'modern', season: 'holiday'|null } | null}
 */
export function styleAttributes(style) {
  if (style === HOLIDAY_STYLE) return { style: 'modern', season: 'holiday' };
  if (style === 'modern' || style === 'classic') return { style, season: null };
  return null;
}

/** The desktop's falling snow, flake for flake (renderer/js/holiday.js). Pure. */
export function snowFlakes(count = SNOW_FLAKES, seed = 11) {
  let state = seed >>> 0 || 1;
  const rnd = () => {
    state = (state * 1103515245 + 12345) >>> 0;
    return state / 4294967296;
  };
  const out = [];
  for (let i = 0; i < count; i++) {
    const duration = 16 + rnd() * 16;
    out.push({
      x: `${(rnd() * 100).toFixed(2)}%`,
      s: `${(2 + rnd() * 3).toFixed(1)}px`,
      o: (0.35 + rnd() * 0.45).toFixed(2),
      d: `${duration.toFixed(1)}s`,
      delay: `${(-rnd() * duration).toFixed(1)}s`,
      dx: `${Math.round((rnd() - 0.5) * 80)}px`,
    });
  }
  return out;
}

/** Put the snow layer in the page, once. Whether it shows is holiday.css's. */
export function mountSnow(doc = document) {
  if (!doc?.body) return null;
  const existing = doc.querySelector('.holiday-snow');
  if (existing) return existing;
  const layer = doc.createElement('div');
  layer.className = 'holiday-snow';
  layer.setAttribute('aria-hidden', 'true');
  for (const f of snowFlakes()) {
    const flake = doc.createElement('i');
    for (const [k, v] of Object.entries(f)) flake.style.setProperty(`--${k}`, v);
    layer.appendChild(flake);
  }
  doc.body.appendChild(layer);
  return layer;
}

/**
 * Apply the desktop's Interface style and Falling snow to the page. Called
 * once the theme is on <html> (the page colour depends on Dark or Light).
 * @param {unknown} style  'classic' | 'modern' | 'holiday'
 * @param {unknown} snow   false hides the snow; anything else shows it
 * @param {Document} [doc]
 */
export function applyRemoteStyle(style, snow, doc = document) {
  const root = doc?.documentElement;
  const attrs = styleAttributes(style);
  if (!root || !attrs) return;
  root.dataset.style = attrs.style;
  if (attrs.season) {
    root.dataset.season = attrs.season;
    root.dataset.snow = snow === false ? 'off' : 'on';
    mountSnow(doc);
  } else {
    delete root.dataset.season;
    delete root.dataset.snow;
  }
  // The browser's bar colour (a phone's status bar, a home-screen app).
  const colour = attrs.season && PAGE_COLOUR[attrs.season][root.dataset.theme === 'light' ? 'light' : 'dark'];
  const meta = doc.querySelector('meta[name="theme-color"]');
  if (meta && colour) meta.content = colour;
}
