// Web remote, phone held in landscape: an "FS" logo at the top of the side
// rail that toggles fullscreen for the whole page, which also hides the
// browser's address bar. Styled and shown by landscape.css.
//
// REVERT: delete the one <script> line for this file in index.html. Delete
// the <link> for landscape.css too to drop the whole landscape layout.

const root = document.documentElement;
const request = root.requestFullscreen || root.webkitRequestFullscreen;
const exit = document.exitFullscreen || document.webkitExitFullscreen;

const button = document.createElement('button');
button.type = 'button';
button.className = 'landscape-fs';

const accent = document.createElement('span');
accent.className = 'brand-accent';
accent.textContent = 'F';
button.append(accent, 'S'); // brand initials — intentionally not translated

if (request && exit) {
  button.setAttribute('aria-label', 'Fullscreen');
  button.dataset.i18nAriaLabel = 'webRemote.player.fullscreen';
  button.addEventListener('click', () => {
    const active = document.fullscreenElement || document.webkitFullscreenElement;
    const result = active ? exit.call(document) : request.call(root, { navigationUI: 'hide' });
    // A refused request leaves the page as it was; nothing to recover.
    result?.catch(() => {});
  });
} else {
  // No page fullscreen here (iPhone Safari): keep the logo, drop the action.
  button.disabled = true;
  button.setAttribute('aria-hidden', 'true');
}

// A sibling of the nav, not a child: the nav is a tablist.
document.getElementById('app').prepend(button);
