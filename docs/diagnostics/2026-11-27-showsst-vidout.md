# Laptop investigation: ShowsSt HTTP410 and VIDOUT timeout

27 Nov 2026. Read-only HTTP diagnostics from the Mac; no VM deployment or device
installation. Ranabaali TMDB 1389379; control Inception 27205; VIDOUT control
Pushpa 2 857598. No playback-page interaction or challenge solving performed.

## ShowsSt

Both configured `/movie?id=1389379&mode=json` endpoints returned empty HTTP410:
api.vidqueen.st (705ms), api.vidmario.net (587ms), with the existing resolver's
full browser headers. The old vidqueen endpoint returned 410 for Inception too.

The current public embed pages advertise `window.__vlApiBase`:

- https://vidqueen.st/embed/movie/1389379 -> https://q.vidgold.vip
- https://player.vidmario.net/embed/movie/1389379 -> https://m.vidgold.vip

The q endpoint returned HTTP200 with sources for both control and Ranabaali
when using the existing resolver's complete API headers and player origin
https://vidqueen.st. A minimal-header request returned 200 with a null source:
headers still matter. The embed also contains Turnstile integration; this
investigation did not need to execute or bypass it. The m endpoint was
advertised by its own player but was not validated as a working stream source.

Ran the actual backend resolver locally with process-only overrides:
SHOWSST_API_BASE=https://q.vidgold.vip and SHOWSST_ORIGIN=https://vidqueen.st.
It returned three MovieBox MP4 rows (1080p, 480p, 360p) in 3665ms. Background
file-tag probing subsequently relabelled all three rows in 9740ms. This proves
resolution/file metadata access, not rendered playback on TV or web.

Root cause: stale baked-in API/player pairs, not a title-specific 410.
Affected consumers: providers/showsst.js MIRRORS and CONFIG_DEFAULTS;
routes/resolve-config.json showsst.mirrors; Android ShowsstResolver.MIRRORS;
ResolveConfig origins/prewarming consumes those Android constants; tests in
selfhealProviders assert the old list. Server env overrides work; Android
currently constructs ShowsstResolver with its static default mirror list.
Healed unknown hosts derive player from api by replacing `api.` with `player.`;
that inference is invalid for q.vidgold.vip. Any fix must preserve the verified
explicit player pairing across these paths, including remote config/fallback.
No production source/config changes were made by this debugging task.

## VIDOUT

Current vidout.pages.dev player still names the same GitHub catalogue used by
our backend and native resolver. The laptop received:

- Ranabaali catalogue: HTTP200, empty body, 484ms. No direct VIDOUT entry.
- Pushpa 2 catalogue: HTTP200, direct master link, 206ms.
- Pushpa 2 master with VIDOUT Referer: HTTP200, valid HLS, 1023ms, three variants
  and audio declarations hi/ml/ta/te.

The TV's earlier failure occurred at the GitHub catalogue request at its 6000ms
step deadline. It did not reach a VIDOUT master. The laptop does not reproduce
that transport timeout; a transient/device/network difference remains possible.
There is no evidence requiring a global timeout increase or catalogue migration.
For Ranabaali, extending the wait cannot turn its current empty entry into a
stream. Existing usableLink handling already treats an empty entry as no result
in both providers/vidout.js and VidoutResolver.kt. Never infer a language from
the title or treat missing catalogue entries as provider-wide failures.

Artifacts: /private/tmp/chitram-debug-*.txt and the temporary diagnostic scripts.
Do not commit raw stream responses: links can contain signed query parameters.

## Why self-healing did not repair ShowsSt (live VM audit)

Read-only audit of the running `/root/tmdb-embed-api` process, SQLite, its
configuration and logs on 27 Nov 2026, approximately 21:19 IST. No production
writes, restarts, deployments, provider sweeps or DB modifications were made.
The relevant deployed files match the mechanisms described below.

1. The provider logs individual HTTP410 responses but throws a new generic
   `showsst: all 2 mirrors failed for 27205` error, discarding status/cause.
   Canary classification becomes `drift/unexpected`. Its heal gate accepts
   host/key/token only, so it waits six hours instead of attempting a host heal.
   Merely preserving status is insufficient: the classifier also requires
   base-path context before treating 404/410 as a host move. That context must
   be established, not inferred from an arbitrary missing-title route.
2. Viewer failure streaks DO eventually invoke rediscovery despite that class.
   VM logs at 14:42:20 and 15:35:55 UTC say `no candidate host found`. The
   scanner reads the player root and same-origin JS and only accepts origins
   starting `api.` or `api-`. The current embed's explicit `__vlApiBase` names
   q.vidgold.vip, which fails that filter; the homepage does not carry the
   per-embed declaration. Executable local reproduction confirms the saved
   real embed contains the host while apiHostsFromPlayer returns an empty list.
3. Unknown API hosts infer their player origin by replacing `api.` with
   `player.`. This cannot infer vidqueen.st from q.vidgold.vip. Candidates must
   retain the explicit API/player relationship through verification and save.
4. Even an adopted ShowsSt host would not reach this APK automatically:
   SERVED_HOST_HEALS excludes showsst, Android ResolveConfig does not parse
   showsst.mirrors, and OnDevice constructs ShowsstResolver with its baked-in
   MIRRORS. Prewarming/origin lists also consume those constants.
5. `/api/status` labels ShowsSt healthy using aggregate historical success
   counts even while its canary says drift and recent requests fail. This is
   misleading reporting; it is separate from the missing discovery candidate.

Live evidence:

- provider_canary showsst: runs=23, fails=2, state/kind=drift, no heal timestamp
  or method. Last success 27 Nov 04:51 IST; latest failure 17:11 IST; next due
  23:11 IST. Last error is the generic all-mirrors failure.
- provider_health showsst: 576 attempts, 563 historical successes, five recent
  consecutive misses, two breaker trips. Last success 27 Nov 09:21 IST.
- data/provider-heals.json has vidrift only; no ShowsSt record.
- VM built-in, live `/api/resolve-config`, and the configured remote document
  https://chtrm2.vercel.app/resolve-config.json all remain version 5 and name
  the old vidqueen/vidmario API pairs. Remote refresh itself is working.
- VIDOUT provider_canary is ok (12 runs, zero canary failures); its recent VM
  latency EWMA is 747ms. This supports a device-specific/transient timeout,
  rather than a persistent global catalogue outage.

Supabase: no Supabase dependency or executable integration in this checkout's
provider-healing path, no Supabase environment variables in the inspected local
or VM configuration. Web list/progress files mention a planned Supabase sync
in comments only. Healing state actually resides in VM SQLite plus JSON config
files. No separate Supabase account/database was queried because no active
connection for this deployment was found; no claim is made about unrelated
Supabase projects.

Fix coverage must include failure detail propagation, safe host-move
classification, explicit per-embed API discovery, verified API/player pairing,
persistence/expiry/invalidation, config publishing and native config consumers,
plus accurate recent health reporting. Preserve verified-title checks,
request budgets, cancellation and Cloudflare/blocking protections. Test the
next action after each branch; changing one hardcoded hostname is insufficient.

## Local implementation follow-up

The confirmed defects and the cross-provider audit are addressed in local
source changes. See `2026-11-27-provider-healing-audit.md` for the full capability
matrix, recovery branches, tests, and deployment/verification boundaries. The
read-only production observations above remain a historical baseline, not a
claim that these local changes have been deployed.
