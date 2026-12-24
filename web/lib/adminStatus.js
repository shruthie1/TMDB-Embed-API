/**
 * Formatting and status rules for the admin pages. Pure, so tests pin them.
 */

/**
 * States from docs/api/admin.md (routes/admin.js):
 *   canary.state: 'ok', a failure kind (down|blocked|host|key|token|drift),
 *                 or null before the first run.
 *   heal.state:   ok|drift|failing|healing|throttled|quarantined, or null when
 *                 the provider has no heal ledger row.
 * Any canary value other than 'ok' and null counts as failing, so a new
 * failure kind added on the server still shows as a failure.
 */
const canaryKind = (c = {}) => (c.state == null || c.state === 'ok' ? null : String(c.state));

/**
 * A call ends ok, empty, error or timeout. Empty means the provider answered
 * and does not have the title, so it is not a failure. Health is judged on
 * errors and timeouts only, from 5 calls up.
 */
export const FAILED_WARN = 0.25;
export const FAILED_BAD = 0.5;
const MIN_CALLS = 5;
const MIN_CALLS_NOTHING = 20;
export const failedCalls = (w) => (w?.error || 0) + (w?.timeout || 0);
/** Failed calls / calls (0..1), or null when there are too few calls to judge. */
export function failedShare(w) {
  return w?.calls >= MIN_CALLS ? failedCalls(w) / w.calls : null;
}
const nothingFound = (w) => w?.calls >= MIN_CALLS_NOTHING && !(w.ok > 0);

/**
 * One badge per provider. The first rule that matches wins, worst first:
 * disabled, quarantined, breaker open, healing, throttled, canary failing
 * (with its kind), heal failing/drift, real calls failing, nothing found, no
 * Telugu from canary or calls, not yet checked, healthy. `reasons` lists every rule that matched, so the row can
 * say why without opening the detail page.
 */
export function providerStatus(p = {}) {
  const reasons = [];
  const heal = p.heal || {};
  const canary = p.canary || {};
  const breaker = p.breaker || {};
  const hs = heal.state == null ? null : String(heal.state);
  const quarantined = p.quarantined || hs === 'quarantined';
  const kind = canaryKind(canary);

  if (quarantined) reasons.push('quarantined');
  if (breaker.open) reasons.push(`breaker open (${breaker.trips ?? 0} trips)`);
  if (hs === 'healing') reasons.push(`healing, attempt ${heal.attempts ?? 0}`);
  if (hs === 'throttled') reasons.push('heal throttled');
  if (kind) reasons.push(`canary: ${kind}`);
  if (hs === 'failing' || hs === 'drift') reasons.push(`heal: ${hs}`);
  // The canary only asks for its own test titles. Telugu rows from real calls outrank it.
  const noTelugu = canary.teluguOk === false && !(p.window24h?.teluguRows > 0);
  if (canary.teluguOk === false) reasons.push(noTelugu ? 'canary found no Telugu' : 'canary test titles had no Telugu, real calls did');
  const failed = failedCalls(p.window24h);
  const share = failedShare(p.window24h);
  if (share >= FAILED_WARN) reasons.push(`${failed} of ${p.window24h.calls} calls failed`);
  const findsNothing = nothingFound(p.window24h);
  if (findsNothing) reasons.push(`0 of ${p.window24h.calls} calls found streams`);

  if (p.enabled === false) return { tone: 'off', label: 'Disabled', reasons };
  if (quarantined) return { tone: 'bad', label: 'Quarantined', reasons };
  if (breaker.open) return { tone: 'bad', label: 'Breaker open', reasons };
  if (hs === 'healing') return { tone: 'warn', label: 'Healing', reasons };
  if (hs === 'throttled') return { tone: 'warn', label: 'Throttled', reasons };
  if (kind) return { tone: 'warn', label: `Canary: ${kind}`, reasons };
  if (hs === 'failing' || hs === 'drift') return { tone: 'warn', label: `Heal: ${hs}`, reasons };
  if (share >= FAILED_BAD) return { tone: 'bad', label: 'Calls failing', reasons };
  if (share >= FAILED_WARN) return { tone: 'warn', label: 'Many errors', reasons };
  if (findsNothing) return { tone: 'warn', label: 'Finds nothing', reasons };
  if (noTelugu) return { tone: 'warn', label: 'No Telugu', reasons };
  // No canary run and no calls in 24 h: nothing says it works.
  if (canary.state == null && !(p.window24h?.calls > 0)) return { tone: 'off', label: 'Not checked', reasons };
  // No canary run, and calls alone do not show it works (under 25% found streams).
  if (canary.state == null && successTone(successRate(p.window24h))?.tone === 'bad') {
    return { tone: 'warn', label: 'Low success', reasons: [...reasons, 'no canary run'] };
  }
  return { tone: 'ok', label: 'Healthy', reasons };
}

/**
 * The SSE `overview` event is a compact shape: per provider only
 * {name, enabled, quarantined, breakerOpen, canaryState, healState,
 * window24h:{calls,ok,error,timeout,teluguRows,p95Ms}}, and no store/history.
 * Merge it into the last full overview so fields the event lacks (canary
 * lastError, p50Ms, device, store) keep their last known value instead of
 * vanishing every 5 s.
 */
export function mergeLiveOverview(prev, live) {
  if (!live || typeof live !== 'object') return prev;
  if (!prev) prev = {};
  // A null or nameless entry (a bad event, an older server) is skipped, never read.
  const named = (p) => p && typeof p === 'object' && typeof p.name === 'string' && p.name !== '';
  const byName = new Map((Array.isArray(prev.providers) ? prev.providers : []).filter(named).map(p => [p.name, p]));
  const providers = (Array.isArray(live.providers) ? live.providers : []).filter(named).map(lp => {
    const old = byName.get(lp.name) || {};
    const full = lp.breaker || lp.canary || lp.heal;   // already the full shape
    if (full) return { ...old, ...lp };
    return {
      ...old,
      name: lp.name,
      enabled: lp.enabled,
      quarantined: lp.quarantined,
      breaker: { ...(old.breaker || {}), open: Boolean(lp.breakerOpen) },
      canary: { ...(old.canary || {}), state: lp.canaryState ?? null },
      heal: { ...(old.heal || {}), state: lp.healState ?? null },
      window24h: { ...(old.window24h || {}), ...(lp.window24h || {}) },
    };
  });
  return { ...prev, ...live, providers };
}

/** ok/calls in percent (0..100, not rounded), or null when nothing was called. */
export function successRate(w) {
  if (!w || !w.calls) return null;
  return (100 * (w.ok || 0)) / w.calls;
}

/**
 * One set of words and cut-offs for every admin page (never colour alone).
 * Provider success, in percent: 60 or more Good, 25 or more Low, else Failing.
 * With the outcome counts, a low rate made of missing titles is not a fault.
 */
export function successTone(pct, w) {
  if (pct == null || !Number.isFinite(Number(pct))) return null;
  if (pct >= 60) return { tone: 'ok', label: 'Good' };
  const share = failedShare(w);
  if (share != null && share < FAILED_WARN && !nothingFound(w)) return { tone: 'off', label: 'Mostly no match' };
  if (pct >= 25) return { tone: 'warn', label: 'Low' };
  return { tone: 'bad', label: 'Failing' };
}

/** Play fail rate (0..1): over 5% Raised, over 20% High. */
export const FAIL_WARN = 0.05;
export const FAIL_BAD = 0.2;
export function failTone(rate) {
  if (rate == null || !Number.isFinite(Number(rate))) return null;
  if (rate > FAIL_BAD) return { tone: 'bad', label: 'High' };
  if (rate > FAIL_WARN) return { tone: 'warn', label: 'Raised' };
  return { tone: 'ok', label: 'Normal' };
}

/** ts may be epoch ms, epoch seconds or an ISO string. */
export function toMs(ts) {
  if (ts == null || ts === '') return null;
  if (typeof ts === 'number') return ts < 1e12 ? ts * 1000 : ts;
  const n = Number(ts);
  if (Number.isFinite(n)) return n < 1e12 ? n * 1000 : n;
  const d = Date.parse(ts);
  return Number.isFinite(d) ? d : null;
}

export function fmtUptime(sec) {
  if (sec == null) return null;
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
}
