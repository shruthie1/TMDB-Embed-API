/**
 * R3 (fix3-own, 2026-12-30): the web host's own rows win, our server's rows are the fallback.
 *
 * An own row (the host marks it with `playRoute`, lib/web/ownStreams.js playRouteOf) that
 * lands after the server's row of the same server, language and quality goes in front of
 * that row. The server row stays behind it, so a failed own row still falls through to it
 * (R11), and nothing is removed (R9). Returns the index to insert at, or -1 to append.
 */
const langs = (s) => [...new Set((Array.isArray(s?.languages) ? s.languages : []).map((l) => String(l).trim().toLowerCase()))].sort().join(',');

export function ownSlot(list, row) {
  if (!row?.playRoute) return -1;
  return (list || []).findIndex((m) => !m.playRoute && m.provider === row.provider
    && (m.quality || '') === (row.quality || '') && langs(m) === langs(row));
}
