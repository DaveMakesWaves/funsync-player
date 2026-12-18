// SafeKey — encrypt/decrypt Handy connection key using Electron safeStorage
const { safeStorage } = require('electron');

// Portable mode: safeStorage is backed by the OS keychain/DPAPI, which is
// bound to the originating machine + user — an encrypted blob carried on a
// USB stick will NOT decrypt on another machine (and the plaintext fallback
// would then return garbage). So in portable mode we deliberately store the
// key as plaintext in the portable `data/` folder. The Handy key is a
// low-sensitivity pairing code, and physical possession of the stick already
// implies access. See SCOPE-portable-install.md §3.
function isPortable() {
  return process.env.FUNSYNC_PORTABLE === '1';
}

/**
 * Encrypt a plaintext string. Returns base64 if safeStorage is available,
 * otherwise (or in portable mode) returns the plaintext unchanged.
 */
function encryptKey(plaintext) {
  if (!plaintext) return '';
  if (isPortable()) return plaintext; // keychain-bound encryption can't travel
  try {
    if (safeStorage.isEncryptionAvailable()) {
      const encrypted = safeStorage.encryptString(plaintext);
      return encrypted.toString('base64');
    }
  } catch {
    // Fall through to plaintext
  }
  return plaintext;
}

/**
 * Decrypt a stored value. If it looks like base64-encoded encrypted data,
 * decrypt it. Otherwise return as-is (plaintext fallback or legacy data).
 */
function decryptKey(stored) {
  if (!stored) return '';
  if (isPortable()) return stored; // stored plaintext in portable mode
  try {
    if (safeStorage.isEncryptionAvailable()) {
      const buf = Buffer.from(stored, 'base64');
      // Validate it's actually encrypted data (not a plain connection key)
      // safeStorage encrypted buffers are longer than typical 8-char keys
      if (buf.length > 16) {
        return safeStorage.decryptString(buf);
      }
    }
  } catch {
    // Decryption failed — probably plaintext legacy data
  }
  return stored;
}

// --- The async API (2026-12-10) ------------------------------------------------
// Electron 45 deprecates safeStorage's synchronous calls and 46 removes them.
// FunSync's own code uses these two; the synchronous pair above stays only for
// the update-test harness (.claude/skills/run-funsync-player/update-test), which
// checks a key written by an older build. The same key store: a value written
// by encryptString (Electron 41) decrypts with decryptStringAsync (checked).

function _asyncApi() {
  return safeStorage
    && typeof safeStorage.isAsyncEncryptionAvailable === 'function'
    && typeof safeStorage.encryptStringAsync === 'function'
    && typeof safeStorage.decryptStringAsync === 'function';
}

/**
 * encryptKey, through safeStorage's async calls. Never rejects: the plain text
 * comes back when encryption is not available or fails (the caller checks).
 * @param {string} plaintext
 * @returns {Promise<string>}
 */
async function encryptKeyAsync(plaintext) {
  if (!plaintext) return '';
  if (isPortable()) return plaintext;
  if (!_asyncApi()) return encryptKey(plaintext);   // an engine without them
  try {
    if (await safeStorage.isAsyncEncryptionAvailable()) {
      const encrypted = await safeStorage.encryptStringAsync(plaintext);
      return Buffer.from(encrypted).toString('base64');
    }
  } catch {
    // Fall through to plaintext
  }
  return plaintext;
}

/**
 * decryptKey, through safeStorage's async calls: `{ value, shouldReEncrypt }`.
 * `value` is the stored text unchanged when it is not decryptable here (plain
 * legacy data, another PC or account, a portable build). Never rejects.
 * @param {string} stored
 * @returns {Promise<{value: string, shouldReEncrypt: boolean}>}
 */
async function decryptKeyAsync(stored) {
  if (!stored) return { value: '', shouldReEncrypt: false };
  if (isPortable()) return { value: stored, shouldReEncrypt: false };
  if (!_asyncApi()) return { value: decryptKey(stored), shouldReEncrypt: false };
  try {
    if (await safeStorage.isAsyncEncryptionAvailable()) {
      const buf = Buffer.from(stored, 'base64');
      // As decryptKey: encrypted buffers are longer than a short plain key.
      if (buf.length > 16) {
        const r = await safeStorage.decryptStringAsync(buf);
        const value = typeof r === 'string' ? r : (r && typeof r.result === 'string' ? r.result : null);
        if (typeof value === 'string') return { value, shouldReEncrypt: !!(r && r.shouldReEncrypt) };
      }
    }
  } catch {
    // Decryption failed — probably plaintext legacy data
  }
  return { value: stored, shouldReEncrypt: false };
}

/** Is encryption available now (the async check)? Never rejects. */
async function encryptionAvailableAsync() {
  if (!safeStorage) return false;
  try {
    if (typeof safeStorage.isAsyncEncryptionAvailable === 'function') return !!(await safeStorage.isAsyncEncryptionAvailable());
    return typeof safeStorage.isEncryptionAvailable === 'function' && !!safeStorage.isEncryptionAvailable();
  } catch {
    return false;
  }
}

module.exports = { encryptKey, decryptKey, encryptKeyAsync, decryptKeyAsync, encryptionAvailableAsync };
