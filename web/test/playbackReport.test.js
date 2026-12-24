import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const player = readFileSync(fileURLToPath(new URL('../components/Player.jsx', import.meta.url)), 'utf8');
const api = readFileSync(fileURLToPath(new URL('../lib/api.js', import.meta.url)), 'utf8');

/**
 * The browser is the only thing that knows whether a source really plays.
 *
 * `validated_at` on the resolver means a segment range request returned bytes
 * FROM THE VM - Karuppu's mapple row validated fine and then stalled, while
 * vidking played immediately. Until now that knowledge died with the tab.
 */
describe('reporting a playback outcome', () => {
  it('never lets telemetry break playback', () => {
    // A report must not delay a frame or surface an error: the POST is
    // wrapped, its rejection swallowed, and nothing is awaited.
    const fn = api.match(/export function reportPlayback[\s\S]*?\n}/)[0];
    expect(fn).toMatch(/\.catch\(\(\) => \{\}\)/);
    expect(fn).toMatch(/try \{/);
    expect(fn).not.toMatch(/await /);
  });

  it('gives every report of one title/episode the same random playId, and a new one per title/episode', () => {
    // One play = one session (lib/plays/counter.js). Random per session, never per device.
    expect(player).toMatch(/playIdRef = useRef\(/);
    expect(player).toMatch(/playIdRef\.current = newPlayId\(\)/);
    expect(player).toMatch(/playId: playIdRef\.current/);
    expect(player).toMatch(/const playKey = `\$\{title\.mediaType\}:\$\{title\.tmdbId\}:\$\{season\}:\$\{episode\}`/);
    expect(player).toMatch(/if \(playKeyRef\.current !== playKey\)/);
  });

  it('posts to the local sink with keepalive', () => {
    // Since 2026-11-20 /api/playback-report is served by apiServer.js and
    // feeds the learned ranking (utils/store.js source_stats).
    const fn = api.match(/export function reportPlayback[\s\S]*?\n}/)[0];
    expect(fn).toMatch(/fetch\('\/api\/playback-report'/);
    expect(fn).toMatch(/keepalive: true/);
    expect(fn).not.toMatch(/NO SINK/);
  });

  it('declines to report without a provider or title', () => {
    // A report the resolver cannot key to a cache row is noise.
    const fn = api.match(/export function reportPlayback[\s\S]*?\n}/)[0];
    expect(fn).toMatch(/if \(!provider \|\| !tmdbId\) return;/);
  });

  it('keeps the signature and every call site, so it can be switched back on', () => {
    // The player is the only thing that knows whether a stream actually PLAYED
    // on a real device. Deleting the calls would lose that wiring; only the
    // transport is gone.
    expect(api).toMatch(/export function reportPlayback\(/);
    // 6 direct calls until 2026-11-16; fatal errors now report through
    // recoverBySwitching, so 3 call sites cover the same outcomes.
    // Failures go through reportFailure (one report per row per play,
    // lib/player/failoverBudget.js), which calls reportPlayback.
    expect(player.match(/(reportPlayback|reportFailure)\(/g).length).toBeGreaterThanOrEqual(3);
    expect(player).toMatch(/fatalAction\(data\)/);
  });
});

describe('when the player reports', () => {
  it('reports success on the first frame, not on play', () => {
    // `play` fires when playback is REQUESTED, long before a frame exists.
    // Reporting there would mark a source good that never rendered anything.
    expect(player).toMatch(/addEventListener\('playing', onPlaying\)/);
    expect(player).toMatch(/reportedRef\.current = true/);
  });

  it('reports failure whenever a source is abandoned', () => {
    // recoverBySwitching is the single place a source is given up on, whether
    // that came from a 403 or a stall.
    const fn = player.match(/const recoverBySwitching = useCallback[\s\S]*?\n  \}, \[/)[0];
    expect(fn).toMatch(/reportFailure\(\{[\s\S]*?ok: false/);
  });

  it('reports once per stream, and again after a switch', () => {
    // Without the reset a switched-to source plays but never reports, so it
    // looks untried forever while the abandoned one keeps its failure.
    expect(player).toMatch(/reportedRef\.current = false/);
  });

  it('keeps startupMs on the stream clock, because it is a control input', () => {
    // startupMs is NOT just a stat. The resolver compares it against
    // cachedStartupMaxMs (8000) to decide whether to skip a cached source, and
    // weights it 1.5x in RANK. Measured p50 startup was already 8001ms, so
    // folding the resolve leg in (1.3s cache hit, 14.4s cold) would push
    // ordinary rows past the threshold and skip caches that play fine.
    const fn = player.match(/const reportMetrics = useCallback[\s\S]*?\n  \}, \[/)[0];
    expect(fn).toMatch(/startupMs: streamStartedAt\.current \? Date\.now\(\) - streamStartedAt\.current : 0/);
    // and it must not be the one carrying the request clock
    expect(fn).not.toMatch(/startupMs: requestedAtRef/);
  });

  it('reports the press-to-picture wait as its own field', () => {
    // The number the viewer actually feels. Sent ALONGSIDE startupMs so the
    // two clocks never share a column and the gap between them is the resolve
    // cost; the resolver stores it in wait_ms.
    const fn = player.match(/const reportMetrics = useCallback[\s\S]*?\n  \}, \[/)[0];
    expect(fn).toMatch(/waitMs: requestedAtRef\.current\?\.current/);
    // The field survives on the signature even with no transport, so wiring it
    // to a collector later needs no change at the call sites.
    expect(api).toMatch(/startupMs = 0, waitMs = 0/);
  });

  it('times the wait from the request, and re-stamps on a switch', () => {
    // Stamped in load() so a refresh is its own fresh wait, and in
    // switchSource() so a switch mid-film is not measured against the original
    // press - which would report a several-minute startup.
    const hook = readFileSync(fileURLToPath(new URL('../lib/player/useResolve.js', import.meta.url)), 'utf8');
    const load = hook.match(/const load = useCallback[\s\S]*?\n  \}, \[/)[0];
    expect(load).toMatch(/requestedAt\.current = Date\.now\(\)/);
    const sw = hook.match(/const switchSource = useCallback[\s\S]*?\n  \}, \[/)[0];
    expect(sw).toMatch(/requestedAt\.current = Date\.now\(\)/);
    // and the hook must actually hand it to the player
    expect(hook).toMatch(/requestedAt,/);
  });

  it('reads live values through a ref, not a stale closure', () => {
    // The media listeners are attached once per stream. Closing over props
    // would capture the values from that render and report the wrong provider.
    expect(player).toMatch(/reportCtx\.current = \{/);
    // The success report lives in confirmPlayback (deferred until the runtime
    // check can run); onPlaying hands off to it.
    const onPlaying = player.match(/const onPlaying = \(\) => \{[\s\S]*?\n    \};/)[0];
    expect(onPlaying).toMatch(/confirmPlayback\(\)/);
    const confirm = player.match(/const confirmPlayback = useCallback[\s\S]*?\n  \}, \[/)[0];
    expect(confirm).toMatch(/reportCtx\.current/);
  });

  it('never confirms a play while the runtime check cannot run', () => {
    // Krack 784572: a truncated file confirmed before runtimeMin loaded
    // ranked first forever. ok:true is sent only from confirmPlayback, and
    // only on an 'ok' confirmVerdict, which waits for the full record before a
    // missing runtime counts as absent (test/runtimeCheck.test.js); the
    // duration/poll check retries it.
    const onPlaying = player.match(/const onPlaying = \(\) => \{[\s\S]*?\n    \};/)[0];
    expect(onPlaying).not.toMatch(/ok: true/);
    const confirm = player.match(/const confirmPlayback = useCallback[\s\S]*?\n  \}, \[/)[0];
    expect(confirm).toMatch(/const durationSec = videoRef\.current\?\.duration;\n    const verdict = confirmVerdict\(\{ runtimeMin: playRuntimeMin, durationSec,/);
    expect(confirm).toMatch(/if \(verdict !== 'ok' && verdict !== 'shorter'\) return false;/);
    // A shorter version returns before the ok report (test/runtimeCheck.test.js).
    expect(confirm.indexOf("if (verdict === 'shorter')")).toBeLessThan(confirm.indexOf('ok: true'));
    expect(confirm).toMatch(/ok: true/);
    expect(player.match(/ok: true/g)).toHaveLength(1);
    expect(player).toMatch(/const check = \(\) => \{ if \(!rejectRuntimeMismatch\(\)\) confirmPlayback\(\); \};/);
  });
});

describe('a title with no TMDB runtime still reports its play', () => {
  const page = readFileSync(fileURLToPath(new URL('../app/title/[type]/[id]/page.jsx', import.meta.url)), 'utf8');

  it('confirms through confirmVerdict, with a played timer and the full-record flag', () => {
    // tv/262838 2026-12-23: runtimeVerdict stayed 'unknown', no report was sent.
    const fn = player.match(/const confirmPlayback = useCallback[\s\S]*?\n  \}, \[/)[0];
    expect(fn).toMatch(/confirmVerdict\(\{/);
    expect(fn).toMatch(/runtimeFinal/);
    expect(fn).toMatch(/playedEnoughRef\.current/);
    expect(player).toMatch(/playedEnoughRef\.current = false/);
    expect(player).toMatch(/playedEnoughRef\.current = true;\s*\n\s*confirmPlayback\(\)/);
  });

  it('tells the player when the full record is in', () => {
    expect(page).toMatch(/runtimeFinal=\{full\}/);
  });
});
