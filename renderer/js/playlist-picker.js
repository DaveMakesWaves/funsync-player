// The "which playlist?" question, shared by the player's + button and the
// library's Add to Playlist (the right-click menu and Select mode), so both
// can make a new playlist on the spot (porkantchickenjungle #470). The
// player's + used to list existing playlists only, and with none it sent the
// user to the Playlists view.

import { Modal } from '../components/modal.js';
import { t } from './i18n.js';

async function createPlaylist(settings, title) {
  const name = await Modal.prompt(title, t('library.createPlaylistFirstLabel'));
  if (!name) return null;
  const playlist = await settings.addPlaylist(name);
  return playlist?.id || null;
}

/**
 * Ask which playlist, with "+ New playlist" at the top of the list. With no
 * playlist yet, name one straight away. Cancelling the name goes back to the
 * list. Adds no video: the caller does, once it has the id.
 *
 * @param {{ getPlaylists: () => Array, addPlaylist: (name: string) => Promise<{id: string}> }} settings
 * @returns {Promise<string|null>} the playlist's id, or null if cancelled.
 */
export async function pickPlaylist(settings) {
  const playlists = settings.getPlaylists();
  if (playlists.length === 0) {
    return createPlaylist(settings, t('library.createPlaylistFirstTitle'));
  }
  const items = playlists.map((pl) => ({
    id: pl.id,
    label: pl.name,
    subtitle: t('library.videoCountSubtitle', { count: pl.videoPaths.length }),
  }));
  return Modal.selectFromList(t('library.addToPlaylistTitle'), items, {
    createLabel: t('library.newPlaylistInlineLabel'),
    onCreateNew: () => createPlaylist(settings, t('playlists.newPlaylist')),
  });
}
