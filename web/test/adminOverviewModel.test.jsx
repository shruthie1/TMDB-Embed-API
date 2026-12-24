import { describe, it, expect } from 'vitest';
import {
  addCall, attentionFacts, isPending, attentionItems, breakerCounts, callMix, latencyCompare, lastChangeOf, playFacts,
  processErrorsText, providerRows, severityCounts, sinceRestart, successCompare, systemFacts, toHourly,
  totals24h, verdict,
} from '../components/admin/overview/model';

const NOW = Date.UTC(2026, 11, 24, 12, 0, 0);
const H = 3600000;

const heal = (name, severity, extra = {}) => ({ name, enabled: true, severity, state: 'failing', action: `${name} action`, ...extra });

describe('attention list', () => {
  it('orders act, then watch, then wait; longest failing first; drops ok, off and junk', () => {
    const heals = { providers: [
      heal('zeta', 'wait'), heal('beta', 'watch'), heal('ok1', 'ok'), heal('off1', 'off'),
      heal('alpha', 'act', { failingSince: NOW - 1 * H }), heal('gamma', 'act', { failingSince: NOW - 9 * H }),
      heal('delta', 'act'), { severity: 'act' }, null, heal('', 'act'), heal('odd', 'panic'),
    ] };
    expect(attentionItems(heals).map((p) => p.name)).toEqual(['gamma', 'alpha', 'delta', 'beta', 'zeta']);
  });

  it('a missing or wrong heals answer gives an empty list, not a crash', () => {
    for (const h of [null, undefined, {}, { providers: null }, { providers: 'x' }]) expect(attentionItems(h)).toEqual([]);
  });

  it('counts every severity, and null when heals is missing', () => {
    expect(severityCounts(null)).toBeNull();
    expect(severityCounts({ providers: [heal('a', 'act'), heal('b', 'act'), heal('c', 'ok'), heal('d', 'off'), heal('e', 'wait'), { severity: 'act' }] }))
      .toEqual({ act: 2, watch: 0, wait: 1, ok: 1, unchecked: 0, off: 1, total: 5 });
    expect(severityCounts({ providers: [heal('mapple', 'ok', { state: 'unknown' }), heal('castletv', 'ok', { state: 'ok' })] }))
      .toMatchObject({ ok: 1, unchecked: 1, total: 2 });
  });

  it('facts come from the row and skip zero values', () => {
    expect(attentionFacts({ consecutiveFails: 6, canaryRuns: 700, canaryFails: 683, requestMisses: 1, nextAttemptAt: NOW + 5 * 60000 }, NOW))
      .toEqual(['6 failed heals in a row', '683 of 700 canary runs failed', '1 request miss in a row', 'Next try in 5m']);
    expect(attentionFacts({ consecutiveFails: 0, canaryRuns: 0, requestMisses: null, nextAttemptAt: NOW - 1000 }, NOW)).toEqual([]);
    expect(attentionFacts({ canaryRuns: 3 }, NOW)).toEqual(['0 of 3 canary runs failed']);
  });

  it('last change reads status, field, value and how', () => {
    expect(lastChangeOf({ lastHeal: { status: 'applied', field: 'base', new: 'https://x.example', how: 'dns', at: 5 } }))
      .toEqual({ text: 'applied base: https://x.example (dns)', at: 5 });
    expect(lastChangeOf({ lastHeal: { status: 'undone', field: 'key' } })).toEqual({ text: 'undone key', at: null });
    expect(lastChangeOf({ lastHeal: null })).toBeNull();
    expect(lastChangeOf({ lastHeal: { field: 'base' } })).toBeNull();
  });
});

describe('providers table rows', () => {
  const p = (name, extra = {}) => ({ name, enabled: true, quarantined: false, breaker: { open: false }, canary: { state: 'ok' }, heal: { state: null },
    window24h: { calls: 10, ok: 7, p50Ms: 900, p95Ms: 4000, teluguRows: 3 }, ...extra });

  it('computes rate, latency, Telugu rows and the status rank', () => {
    const [r] = providerRows([p('vidrock')]);
    expect(r).toMatchObject({ name: 'vidrock', href: '/admin/providers/vidrock', enabled: 'yes', tone: 'ok', label: 'Healthy', rank: 2,
      calls: 10, ok: 7, rate: 70, p50: 900, p95: 4000, telugu: 3, lastError: undefined });
  });

  it('keeps a sent null last error apart from one the server did not send', () => {
    expect(providerRows([p('a', { canary: { state: 'ok', lastError: null } })])[0].lastError).toBeNull();
    expect(providerRows([p('b', { canary: { state: 'ok', lastError: 'HTTP 503' } })])[0].lastError).toBe('HTTP 503');
    expect(providerRows([p('c')])[0].lastError).toBeUndefined();
  });

  it('a missing window24h gives nulls, never zeros; zero calls gives no rate', () => {
    const [a, b] = providerRows([p('a', { window24h: undefined }), p('b', { window24h: { calls: 0, ok: 0, p50Ms: null, p95Ms: null, teluguRows: 0 } })]);
    expect([a.calls, a.rate, a.p95, a.telugu]).toEqual([null, null, null, null]);
    expect([b.calls, b.rate, b.p95, b.telugu]).toEqual([0, null, null, 0]);
  });

  it('ranks failing before warning before healthy before off, and drops unnamed rows', () => {
    const rows = providerRows([
      p('h'), p('d', { enabled: false }), p('q', { quarantined: true }), p('t', { heal: { state: 'throttled' } }), { window24h: {} }, null,
    ]);
    expect(rows.map((r) => [r.name, r.rank, r.enabled])).toEqual([['h', 2, 'yes'], ['d', 3, 'no'], ['q', 0, 'yes'], ['t', 1, 'yes']]);
    expect(providerRows(null)).toEqual([]);
  });

  it('last error comes with the canary run time; long names are kept whole', () => {
    const long = 'a-very-long-provider-name-that-goes-on-and-on-without-a-break';
    const [r] = providerRows([p(long, { canary: { state: 'down', lastError: 'HTTP 429', lastRun: NOW - H } })]);
    expect(r.name).toBe(long);
    expect(r.href).toBe(`/admin/providers/${long}`);
    expect([r.lastError, r.lastErrorAt]).toEqual(['HTTP 429', NOW - H]);
  });

  it('sums window24h across providers; none gives null', () => {
    expect(totals24h([p('a'), p('b', { window24h: { calls: 30, ok: 3, error: 20, timeout: 7, teluguRows: 1 } })]))
      .toEqual({ calls: 40, ok: 10, empty: 0, error: 20, timeout: 7, telugu: 4, rate: 25 });
    expect(totals24h([])).toBeNull();
    expect(totals24h([p('a', { window24h: { calls: 0, ok: 0 } })]).rate).toBeNull();
  });

  it('counts open breakers and quarantine on enabled providers only', () => {
    expect(breakerCounts([p('a', { breaker: { open: true } }), p('b', { quarantined: true }), p('c', { enabled: false, breaker: { open: true } })]))
      .toEqual({ open: 1, quarantined: 1 });
    expect(breakerCounts(undefined)).toBeNull();
  });
});

describe('time series', () => {
  const pt = (ts, calls, ok, p95Ms = null, extra = {}) => ({ ts, calls, ok, empty: 0, error: calls - ok, timeout: 0, teluguRows: 0, p95Ms, ...extra });

  it('folds 5 minute points into hours, sorted, and skips points without a time', () => {
    const base = NOW - 2 * H;
    const out = toHourly({ points: [pt(base + H, 1, 1), pt(base, 2, 1), pt(base + 5 * 60000, 3, 3), { ts: null, calls: 9 }, pt(base + H + 60000, 4, 0)] });
    expect(out.map((r) => [r.ts, r.calls, r.ok, r.error])).toEqual([[base, 5, 4, 1], [base + H, 5, 1, 4]]);
    expect(toHourly(null)).toEqual([]);
  });

  it('p95 is the median hourly p95 of hours with calls, today against yesterday', () => {
    const points = [
      pt(NOW - 30 * H, 5, 5, 1000), pt(NOW - 28 * H, 5, 5, 3000), pt(NOW - 27 * H, 0, 0, 99999),
      pt(NOW - 3 * H, 5, 5, 2000), pt(NOW - 2 * H, 5, 5, 6000), pt(NOW - H, 5, 5, 4000), pt(NOW - H / 2, 0, 0, null),
    ];
    const r = latencyCompare({ points }, NOW);
    expect([r.current, r.previous]).toEqual([4000, 2000]);
    expect(r.spark).toEqual([2000, 6000, 4000, null]);
  });

  it('no earlier day gives previous null, not zero', () => {
    const r = latencyCompare({ points: [pt(NOW - H, 2, 2, 800)] }, NOW);
    expect([r.current, r.previous]).toEqual([800, null]);
    expect(latencyCompare(null, NOW)).toBeNull();
    expect(successCompare({ points: [] }, NOW)).toMatchObject({ current: null, previous: null, spark: [] });
  });

  it('success compares ok over calls for both days', () => {
    const r = successCompare({ points: [pt(NOW - 30 * H, 10, 5), pt(NOW - 2 * H, 10, 9), pt(NOW - H, 10, 7), pt(NOW - H / 2, 0, 0)] }, NOW);
    expect([r.current, r.previous]).toEqual([80, 50]);
    expect(r.spark).toEqual([90, 70, null]);
    expect(r.callSpark).toEqual([10, 10, 0]);
    expect(r.callsPrevious).toBe(10);
    expect(successCompare({ points: [pt(NOW - H, 4, 4)] }, NOW).callsPrevious).toBeNull();
  });
});

describe('plays and verdict', () => {
  const plays = (failRate, plays = 100, extra = {}) => ({ persistent: true, totals: { plays, ok: plays, fails: 0, failRate, teluguShare: 0.75, teluguPlays: 30, knownLangPlays: 40, ...extra } });

  it('play facts keep nulls and set the fail tone', () => {
    expect(playFacts(plays(0.05))).toMatchObject({ plays: 100, failPct: 5, failTone: 'ok', teluguPct: 75, knownLangPlays: 40 });
    expect(playFacts(plays(0.1)).failTone).toBe('warn');
    expect(playFacts(plays(0.21)).failTone).toBe('bad');
    expect(playFacts(plays(null, 0, { teluguShare: null }))).toMatchObject({ plays: 0, failPct: null, failTone: null, teluguPct: null });
    expect(playFacts({ persistent: false, totals: { plays: 0 } }).persistent).toBe(false);
    expect(playFacts(null)).toBeNull();
    expect(playFacts({ totals: 'x' })).toBeNull();
  });

  it('act beats everything; one provider reads singular', () => {
    const v = verdict({ heals: { providers: [heal('a', 'act'), heal('b', 'watch')] }, plays: plays(0.5), providers: [] });
    expect([v.tone, v.title]).toEqual(['bad', '1 provider needs you']);
    expect(verdict({ heals: { providers: [heal('a', 'act'), heal('c', 'act')] } }).title).toBe('2 providers need you');
  });

  it('a high play fail rate is a viewer problem even with no heal problem', () => {
    const v = verdict({ heals: { providers: [heal('b', 'watch')] }, plays: plays(0.25, 40) });
    expect([v.tone, v.title]).toEqual(['bad', 'Viewers are seeing failed plays']);
    expect(v.facts[0]).toMatchObject({ tone: 'bad', text: '25% of 40 plays failed' });
  });

  it('watch, then a raised fail rate, then all clear, then no data', () => {
    expect(verdict({ heals: { providers: [heal('b', 'watch'), heal('c', 'watch')] }, plays: plays(0.01) }).title).toBe('Self-heal is working on 2 providers');
    expect(verdict({ heals: { providers: [] }, plays: plays(0.12) })).toMatchObject({ tone: 'warn', title: 'More plays than usual are failing' });
    expect(verdict({ heals: { providers: [heal('a', 'ok')] }, plays: plays(0.02) })).toMatchObject({ tone: 'ok', title: 'Nothing needs you' });
    expect(verdict({})).toMatchObject({ tone: 'off', title: 'No data' });
    // Plays fine but the problems list failed: never all clear.
    expect(verdict({ heals: null, plays: plays(0.02), providers: [] })).toMatchObject({ tone: 'warn', title: 'Cannot check providers now' });
  });

  it('lists open breakers, quarantine and waiting providers as facts', () => {
    const v = verdict({ heals: { providers: [heal('w', 'wait')] }, providers: [{ name: 'a', breaker: { open: true } }, { name: 'b', quarantined: true }] });
    expect(v.facts.map((f) => f.text)).toEqual(['1 breaker open', '1 quarantined', '1 waiting, nothing to do']);
  });
});

describe('live calls, staleness and system', () => {
  it('a source is pending until it has data or an error, whatever its loading flag', () => {
    expect(isPending({ data: null, error: null, loading: false })).toBe(true);
    expect(isPending({ data: {}, error: null, loading: true })).toBe(false);
    expect(isPending({ data: null, error: 'HTTP 500', loading: false })).toBe(false);
    expect(isPending(undefined)).toBe(true);
  });

  it('adds calls newest first, keeps 20, drops malformed events', () => {
    let list = [];
    for (let i = 0; i < 25; i++) list = addCall(list, { ts: NOW + i, provider: `p${i}`, outcome: 'ok' });
    expect(list).toHaveLength(20);
    expect(list[0].provider).toBe('p24');
    for (const bad of [null, 'x', {}, { provider: 'a' }, { ts: NOW, provider: '' }, { ts: NOW, provider: 5 }]) expect(addCall(list, bad)).toBe(list);
    expect(callMix([{ outcome: 'ok' }, { outcome: 'ok' }, { outcome: 'error' }, { outcome: 'weird' }])).toEqual({ ok: 2, empty: 0, error: 1, timeout: 0 });
  });


  it('system facts show No data as null and flag a non persistent history', () => {
    const s = systemFacts({ uptimeSec: 3600, memory: { rssMB: 412.4 }, store: { mode: 'json-fallback', schemaVersion: null },
      history: { persistent: false, note: 'store is not SQLite' } }, { loadavg: [5.2, 1, 1], cpuCount: 4, processErrors: 0 }, NOW);
    const by = Object.fromEntries(s.rows.map((r) => [r.key, r]));
    expect(by.rss.value).toBe('412 MB');
    expect(by.heap.value).toBeNull();
    expect(by.load).toMatchObject({ value: '5.20 on 4 CPUs', tone: 'warn' });
    expect(by.store).toMatchObject({ value: 'json-fallback', tone: 'warn' });
    expect(by.hist).toMatchObject({ value: 'Not kept', tone: 'warn' });
    expect(by.api.value).toBeNull();
    expect(s.warning).toBe('store is not SQLite');
    expect(systemFacts(null, null, NOW).rows.every((r) => r.value == null)).toBe(true);
  });

  it('history saved time and flush errors', () => {
    const s = systemFacts({ history: { persistent: true, retentionDays: 30, lastFlushAt: NOW - 40000, lastFlushError: null } }, null, NOW);
    expect(s.rows.find((r) => r.key === 'hist').value).toBe('Saved 40s ago, 30 days');
    expect(s.warning).toBeNull();
    const e = systemFacts({ history: { persistent: true, lastFlushError: 'SQLITE_BUSY' } }, null, NOW);
    expect(e.warning).toBe('History flush failed: SQLITE_BUSY');
  });

  it('process errors list their kinds', () => {
    expect(processErrorsText({ processErrors: 3, processErrorsDetail: { uncaughtException: 1, unhandledRejection: 2 } }))
      .toBe('3 (1 uncaught exception, 2 unhandled rejection)');
    expect(processErrorsText({ processErrors: 0, processErrorsDetail: null })).toBe('0');
    expect(processErrorsText({})).toBeNull();
  });

  it('since restart keeps nulls', () => {
    expect(sinceRestart({ totals: { requests: 5 }, providers: [] }).map((r) => r.value)).toEqual([5, null, null, 0]);
    expect(sinceRestart(null).map((r) => r.value)).toEqual([null, null, null, null]);
  });
});
