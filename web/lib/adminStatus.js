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
 * One badge per provider. The first rule that matches wins, worst first:
 * disabled, quarantined, breaker open, healing, throttled, canary failing
 * (with its kind), heal failing/drift, canary passing without Telugu, not yet
 * checked, healthy. `reasons` lists every rule that matched, so the row can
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
  if (canary.teluguOk === false) reasons.push('canary found no Telugu');

  if (p.enabled === false) return { tone: 'off', label: 'Disabled', reasons };
  if (quarantined) return { tone: 'bad', label: 'Quarantined', reasons };
  if (breaker.open) return { tone: 'bad', label: 'Breaker open', reasons };
  if (hs === 'healing') return { tone: 'warn', label: 'Healing', reasons };
  if (hs === 'throttled') return { tone: 'warn', label: 'Throttled', reasons };
  if (kind) return { tone: 'warn', label: `Canary: ${kind}`, reasons };
  if (hs === 'failing' || hs === 'drift') return { tone: 'warn', label: `Heal: ${hs}`, reasons };
  if (canary.teluguOk === false) return { tone: 'warn', label: 'No Telugu', reasons };
  // No canary run and no calls in 24 h: nothing says it works.
  if (canary.state == null && !(p.window24h?.calls > 0)) return { tone: 'off', label: 'Not checked', reasons };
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
  if (!live) return prev;
  if (!prev) prev = {};
  const byName = new Map((prev.providers || []).map(p => [p.name, p]));
  const providers = (live.providers || []).map(lp => {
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

/** ok/calls as a whole percentage, or null when nothing was called. */
export function successRate(w) {
  if (!w || !w.calls) return null;
  return Math.round((100 * (w.ok || 0)) / w.calls);
}

export const rateTone = (r) => (r == null ? 'none' : r >= 60 ? 'ok' : r >= 25 ? 'warn' : 'bad');

/** ts may be epoch ms, epoch seconds or an ISO string. */
export function toMs(ts) {
  if (ts == null || ts === '') return null;
  if (typeof ts === 'number') return ts < 1e12 ? ts * 1000 : ts;
  const n = Number(ts);
  if (Number.isFinite(n)) return n < 1e12 ? n * 1000 : n;
  const d = Date.parse(ts);
  return Number.isFinite(d) ? d : null;
}

export const fmtMs = (n) => (n == null ? null : n >= 1000 ? `${(n / 1000).toFixed(1)} s` : `${Math.round(n)} ms`);
export const fmtPct = (n) => (n == null ? null : `${Math.round(n * 10) / 10}%`);
export const fmtMB = (n) => (n == null ? null : `${Math.round(n)} MB`);
export const fmtInt = (n) => (n == null ? null : Number(n).toLocaleString('en-IN'));

/** Rates are 0..1 fractions (docs/api/admin.md); null stays null. */
export function asPct(v) {
  if (v == null || !Number.isFinite(Number(v))) return null;
  return Number(v) * 100;
}

export function fmtAgo(ts, now = Date.now()) {
  const t = toMs(ts);
  if (t == null) return null;
  const d = Math.max(0, Math.round((now - t) / 1000));
  if (d < 60) return `${d}s ago`;
  if (d < 3600) return `${Math.floor(d / 60)}m ago`;
  if (d < 86400) return `${Math.floor(d / 3600)}h ago`;
  return `${Math.floor(d / 86400)}d ago`;
}

export function fmtUptime(sec) {
  if (sec == null) return null;
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
}

/** Last error text for the overview row (canary). */
export function lastError(p = {}) {
  return p.canary?.lastError || null;
}

/**
 * providerShare is [{provider, rows, share}], share a 0..1 fraction of all
 * stream rows in range. Sorted largest first for the bars.
 */
export function normaliseShare(share) {
  if (!Array.isArray(share)) return [];
  return share
    .map(r => ({ provider: r.provider, rows: Number(r.rows) || 0, pct: (Number(r.share) || 0) * 100 }))
    .sort((a, b) => b.pct - a.pct || b.rows - a.rows);
}
