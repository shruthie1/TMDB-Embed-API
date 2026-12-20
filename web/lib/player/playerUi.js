/**
 * Which player UI the real player uses. null: the current layout. 'v2': the
 * 2026-12-20 redesign (docs/diagnostics/2026-12-20-player-redesign.md): plain
 * controls, compact panels, the TV remote model with Back hiding the controls
 * first, and a 5 s auto-hide on TV. Review it at /dev/player-preview (dev
 * only) before switching this to 'v2'.
 */
const SHIPPED = null;

// Dev only: open any page with ?player=v2 to try the redesign in the real
// player (?player=off goes back). Production always uses SHIPPED.
function devOverride() {
  if (process.env.NODE_ENV === 'production' || typeof window === 'undefined') return undefined;
  try {
    const q = new URLSearchParams(window.location.search).get('player');
    if (q === 'v2') window.localStorage.setItem('chitram.devPlayerUi', 'v2');
    if (q === 'off') window.localStorage.removeItem('chitram.devPlayerUi');
    return window.localStorage.getItem('chitram.devPlayerUi') === 'v2' ? 'v2' : undefined;
  } catch { return undefined; }
}

export const PLAYER_UI = devOverride() ?? SHIPPED;
