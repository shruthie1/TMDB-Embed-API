/**
 * Is the viewer's own connection up? Evidence for the stall ladder.
 *
 * A video host that resets the connection and a viewer whose network is down
 * look the same to hls.js: a request with no HTTP status. They need opposite
 * answers. A dead host: move to the next server. A dead link: blame no server,
 * wait, and resume on the same one. `navigator.onLine` alone cannot tell them
 * apart: it stays true on Wi-Fi with no internet behind it.
 *
 * So ask our own origin. /api/ping is answered by the web app itself (no VM,
 * no upstream), is never cached (no-store, a fresh query each time, and the
 * service worker passes unknown /api paths to the network), and has no body.
 * An answer proves the link; no answer in LINK_CHECK_MS counts as no link, so
 * a slow return never blames a server either.
 *
 * Measured 2026-12-26 (headless Chrome, fcxmb.com reset mid-film): hls.js
 * asked for the same segment 118 times in 232 s and the player never moved.
 */

export const LINK_CHECK_URL = '/api/ping';
export const LINK_CHECK_MS = 4000;
// While the link is down, ask again this often (the ladder's hold, useHls's held fatal).
export const LINK_RECHECK_MS = 5000;

/**
 * @returns {Promise<boolean>} true when our origin answered, false otherwise.
 */
export async function linkUp({ fetchImpl = globalThis.fetch, timeoutMs = LINK_CHECK_MS, now = Date.now } = {}) {
  if (globalThis.navigator?.onLine === false) return false;
  if (typeof fetchImpl !== 'function') return true; // no way to check: never block a switch
  const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
  let timer = null;
  const timeout = new Promise((resolve) => { timer = setTimeout(() => { ctrl?.abort(); resolve(false); }, timeoutMs); });
  const ask = (async () => {
    try {
      const res = await fetchImpl(`${LINK_CHECK_URL}?t=${now()}`, {
        method: 'GET', cache: 'no-store', credentials: 'omit', signal: ctrl?.signal,
      });
      return Boolean(res?.ok);
    } catch {
      return false;
    }
  })();
  try {
    return await Promise.race([ask, timeout]);
  } finally {
    clearTimeout(timer);
  }
}
