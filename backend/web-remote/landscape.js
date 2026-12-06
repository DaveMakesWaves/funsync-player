// Web remote, phone held in landscape: the round FunSync logo at the top of
// the side rail, which toggles fullscreen for the whole page and so hides
// the browser's address bar. It is the header's own logo (style.css, with
// the Holiday hat from holiday.css), because the header is hidden in
// landscape. Shown and placed by landscape.css.
//
// REVERT: delete the one <script> line for this file in index.html. Delete
// the <link> for landscape.css too to drop the whole landscape layout.

import { translatePage } from './i18n.js';

const root = document.documentElement;
const request = root.requestFullscreen || root.webkitRequestFullscreen;
const exit = document.exitFullscreen || document.webkitExitFullscreen;

const button = document.createElement('button');
button.type = 'button';
button.className = 'landscape-fs';

const logo = document.createElement('span');
logo.className = 'header__logo';
logo.setAttribute('role', 'img');
button.append(logo);

if (request && exit) {
  logo.setAttribute('aria-label', 'Fullscreen');
  logo.dataset.i18nAriaLabel = 'webRemote.player.fullscreen';
  button.addEventListener('click', () => {
    const active = document.fullscreenElement || document.webkitFullscreenElement;
    const result = active ? exit.call(document) : request.call(root, { navigationUI: 'hide' });
    // A refused request leaves the page as it was; nothing to recover.
    result?.catch(() => {});
  });
} else {
  // No page fullscreen here (iPhone Safari): keep the logo, drop the action.
  button.disabled = true;
  logo.setAttribute('aria-label', 'FunSync');
}

// A sibling of the nav, not a child: the nav is a tablist.
document.getElementById('app').prepend(button);
// translatePage walks the descendants of what it is given, so the label sits
// on the logo inside the button rather than on the button itself. app.js
// translates the whole page again when the locale arrives.
translatePage(button);
