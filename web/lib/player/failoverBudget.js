// When every row has failed, how often the player may re-resolve on its own,
// and which failures it has already reported.
//
// movie/1793054, 2026-12-23 17:06-17:24 UTC (armv7l TV browser): both rows
// were 99 min against a 138 min runtime. Each failed, the player re-resolved
// (refresh=1), the server handed back the same two files, and the cycle ran
// for 18 minutes: 367 fail reports, 519 resolves, nothing played. A re-resolve
// can find new rows, so one is allowed per play; after that the player ends
// on the "no stream works" card, whose Try again is the viewer's choice.

export const MAX_AUTO_RELOADS = 1;

export const NO_STREAM_WORKS = 'No stream works for this title right now. Try again, or pick a source.';

/** take() is true while an automatic re-resolve is still allowed; reset() on a viewer retry or a new play. */
export function createFailoverBudget(max = MAX_AUTO_RELOADS) {
  let used = 0;
  return {
    take() { if (used >= max) return false; used += 1; return true; },
    reset() { used = 0; },
    get used() { return used; },
    get left() { return used < max; },
  };
}

/**
 * True once a stream has really played: 10 s of play (playedTimer) and
 * confirmed good by the runtime check. The budget then comes back, so links
 * that expire an hour into a film re-resolve instead of ending on the card.
 * A row rejected before that (the 1793054 loop) never earns it back.
 */
export function realPlay({ playedEnough = false, confirmed = false, mismatch = false } = {}) {
  return Boolean(playedEnough && confirmed && !mismatch);
}

// The file behind a stream url: host + path of the innermost url. A refresh
// re-signs the same file, so the query (signatures, tokens) is dropped.
function fileOf(url) {
  let cur = url;
  for (let i = 0; i < 3 && cur; i += 1) {
    let u;
    try { u = new URL(cur, 'http://local.invalid'); } catch { return String(cur); }
    const inner = u.searchParams.get('url');
    if (inner && /^https?:/i.test(inner)) { cur = inner; continue; }
    return (u.hostname === 'local.invalid' ? '' : u.hostname.toLowerCase()) + u.pathname;
  }
  return '';
}

/** One row's identity for failure reports: provider and file. */
export function failureKey({ provider, mediaUrl } = {}) {
  return `${provider || ''}|${mediaUrl ? fileOf(mediaUrl) : ''}`;
}

/** first(report) is true only the first time this row fails in this play. */
export function createReportOnce() {
  const seen = new Set();
  return {
    first(r) {
      const k = failureKey(r);
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    },
  };
}
