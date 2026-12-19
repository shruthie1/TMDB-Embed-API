# Provider healing audit and corrections — 27 Nov 2026

This follows the read-only VM/SQLite inspection and laptop endpoint tests in
`2026-11-27-showsst-vidout.md`. Changes below are local source changes, not a
production deployment or device installation. The current deployment uses
SQLite and JSON heal/config files, not a Supabase healing database.

## Wiring and capability inventory

| Provider | Client configuration | Discovery/recovery boundary |
| --- | --- | --- |
| ShowsSt | Explicit API/player mirror pairs, DNS warm-up, fingerprint and lease; v6 baked fallback | Published per-title embed declaration, then real resolver and title proof; paired adoption persists and expires |
| CastleTV | Bases, key suffix, search/details/video API versions captured per session | Existing host/key recovery; configured alternative bases are now candidates |
| MultiMovies / VidBolt | Native bases/resolvePath, fingerprint and lease | Existing landing/title-page and scraper player discovery; simultaneous player-path moves now use a request-local trial |
| Vidrift | Bases and movie/TV templates now consumed natively, fingerprint and lease | Existing server/title-page recovery; native preferred host is scoped to config identity |
| OneTouchTV | Bases/front/AES parameters now consumed natively, fingerprint and lease | Existing front/metadata verification; candidate verification cannot reuse ordinary metadata/stream caches |
| VaPlayer | Wrapper/API/token-parser config already consumed; corrected default API fallback for moved wrapper | Existing discovery; configured alternate wrappers now candidates; server canary remains APK-only |
| Mapple | Existing typed device config and HostBook; bootstrap session now bound to config | Server healing remains intentionally excluded; device recovery remains active |
| NetMirror | Existing typed domain config and cache invalidation on domain change | Server canary remains intentionally excluded; configured domain list and existing session recovery remain unchanged |
| Insertunit | Existing typed endpoint/parser/header/budget config and fingerprint | Receives configuration updates; no automatic replacement-address discovery is implemented |
| VIDOUT | Existing typed catalogue/header/budget config and fingerprint | Receives configuration updates; no automatic replacement-address discovery is implemented; missing catalogue entry is a title miss |
| Vidrock | VM resolver reads config; now supplies configured alternate bases to discovery | Existing host/key recovery and title proof; no native resolver to wire |
| Cineverse / GD Mirror | VM-only, reads fresh catalogue entries | Inherits catalogue/link discovery; not a generic independent domain-healing implementation |
| Nexus | VM-only catalogue/action resolver | Rate limits/authentication and protocol changes are upstream/manual boundaries, not repaired by hostname substitution |
| 4KHDHub | VM-only/catalogue-backed | Not an omitted native resolver; follows its existing catalogue/extractor configuration |

The catalogue website address itself is not automatically updated from GitHub
lists. This change preserves the earlier decision to leave that address under
manual control. Existing title-page discovery of player hosts remains enabled.
It also preserves the host-only automatic config publishing policy: server key
and path heals are not newly exposed to clients. Clients can consume the typed
fields from an explicitly edited config document.

## Corrections

- ShowsSt retains aggregate status/cause information. HTTP410 triggers host
  healing only after bounded checks confirm **all** API roots also return410.
  A missing title/path or a blocked mirror does not become a host-move signal.
- An explicit `window.__vlApiBase` declaration can identify a hostname that
  does not start with `api.`. No challenge solving or token forgery is involved.
- The candidate API/player pairing is carried through pinned verification,
  adoption, save/restart, config publication and normal requests. Verification
  cannot fall through to a working fallback. A changed player remains paired
  even when the API is an existing secondary or returns to the seed.
- ShowsSt built-ins and web fallback config are version6 and use the two
  published pairs. Older remote/last-good config cannot roll back newer
  backend built-ins; v5 native documents cannot restore retired ShowsSt pairs.
- Native ShowsSt, Vidrift and OneTouch settings enter config shape recognition,
  fingerprints, DNS warm-up and active leases. Existing OnDevice listeners
  cancel stale warm/partial work and reset breakers; obsolete requests cannot
  start another HTTP step or overwrite current cached rows.
- Native new API lists reject malformed, non-HTTPS, credential/query/fragment
  and path-bearing origins; invalid lists fall back safely. OneTouch AES sizes
  and Castle API-version strings are validated. Vidrift templates are validated.
- OneTouch ordinary last-good recovery is isolated by host/front/cipher config.
  Candidate verification bypasses metadata caches and last-good/retry fallback.
- MultiMovies freezes origin/path settings per async call. Pending player paths
  use a separate async-local trial. A move invalidates server lists/throttles/
  health; late AND already-settled old-phase answers cannot write new state,
  launch another server ask, or return rows as a current result. Verification
  asks the plain resolve, without reusing normal server-list/health state.
- CastleTV, Vidrock and VaPlayer configured alternatives now actually reach
  registry discovery and its existing stream/title verification.
- VaPlayer preserves page-declared and explicit API settings, but derives the
  default API for a moved wrapper rather than keeping the bundled old domain.
- Mapple reuses a bootstrap session only under the same configuration.
- Server hit/empty/aggregate caches carry config revisions, including server-
  only heals and expiry. Verification timestamps are excluded: renewing a valid
  heal does not invalidate its own success. In-flight old lookups cannot evict
  a replacement promise, poison caches, or count as failures after config moves.
  Aggregate completion rechecks all provider revisions, drops obsolete rows,
  and returns partial/no-store so a fast stale result cannot be memoized while
  waiting for a slower provider.
- Health reporting considers active breakers, consecutive failures and failed
  canaries instead of labelling a provider healthy from historical successes.
  A later viewer hit can downgrade a failed-canary verdict to degraded; an
  actual canary pass clears it.

## Validation and practical limits

Laptop live checks: both retired ShowsSt mirrors returned410. Current published
q.vidgold.vip and m.vidgold.vip returned three Ranabaali MP4 rows. The old-to-new
registry healing flow successfully discovered and verified the q endpoint from
its public player, with persistence confined to a temporary local file.
File-tag probing worked, with one probe timeout on the second mirror; this does
not prove rendered playback on each client or every stream.

VIDOUT's direct Ranabaali catalogue entry is empty. Its control-title catalogue
and HLS master responded successfully from the Mac; that master declares Telugu
alongside Hindi/Malayalam/Tamil. No global timeout increase was justified.

Automated tests cover mocked real HTTP flows, candidate rejection and the next
normal request, root410 vs title-only410/blocked classification, restart/expiry,
manual config changes, verified pair retention, changed paths and API versions,
changed cipher/front caches, cancellation, obsolete requests, late responses,
concurrent single-flight replacement, aggregate memo races and renewal stability.
The latest unit/build logs are recorded outside the repo under `/private/tmp`.
These fixtures prove implementation behavior; they do not guarantee upstream
uptime or replace phone/TV/web playback verification after deployment.

Config delivery still uses the existing refresh/TTL policy. This change does
not add push notifications, aggressive polling, domain sweeps or VM playback
checks for intentionally device-only providers. No credentials, raw signed
stream responses, DB contents or APK files belong in this report.

## Local release verification

- Full backend suite: 1,039 passed, zero failures/skips.
- Full native suite: 832 tests, zero failures/errors, six skipped (826 passed).
- Artwork/device-installer checks: 16 passed during release build.
- Signed universal APK: 1.2.69, versionCode82; v2 signature verified.
- Archive: ../local/chitram-android/Chitram-1.2.69.apk (outside this source repo).
- Both native and backend changes received a separate read-only review.
- The release has not been deployed, installed or pushed in this task.

Logs: /private/tmp/chitram-1.2.69-provider-healing-verified.log and
/private/tmp/chitram-provider-healing-backend-complete.log.
