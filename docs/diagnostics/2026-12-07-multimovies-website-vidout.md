# MultiMovies website and VIDOUT verification — 7 December 2026

## Published website trail

Opened multimovies.wtf through the browser connector. Its visible Visit Site links point to https://m1.multimovies.bar/. The current site's JSON search returns Hanuman Ansh (2026), site id168533, path /movie/hanuman-ansh-168533; this title page returns HTTP200 and contains TMDB1709391 / IMDbtt39390582 metadata.

Seven published players on that page: Cineverse (rozgarlelo.modiplay.xyz), GD mirror (streams.theneozen.com), HubCloud (hdplay4u.tv), Vidrift (embed.vidrift.net), Nexus (www.moviesnexus.fun), VIDOUT (vidout.pages.dev), Vidbolt (vidbolt.xyz). These are page entries, not seven verified playable sources. Credentials/query keys from embed links are not included in this note.

Correction after testing the actual catalog reader: m1.multimovies.courses returns HTTP301. The reader intentionally uses manual redirects, so this DOES break catalog discovery. A separate HTTP client that followed redirects hid this failure. The approved configuration now uses m1.multimovies.bar, the destination published on multimovies.wtf. See the holistic follow-up linked below.

## VidBolt distinction and correction

The root https://vidbolt.xyz/ returns HTTP200 and describes an iframe-only video embed API. Its documentation explicitly says opening the player URL in a new tab will not play. Direct /movie/1709391 and control /movie/27205 requests return404; these direct-navigation 404s must not be labelled evidence of a dead/moved host.

Standalone /api/resolve?type=movie&id=1709391 returns HTTP403, Cloudflare HTML titled Attention Required. Through normal website interaction (Play, then the published Vidbolt button), the browser recorded a resolve request for the same title with HTTP200/application-json. The connector did not provide a response body, so source availability/content was not verified. The page subsequently selected VIDOUT. Also observed HTTP200 for the root's embedded demo title1007757; this does not prove video playback. No cookies/tokens were exported or replayed, no challenge was solved, and no bypass was implemented. Subsequent public player-JS inspection resolved this difference: the iframe issues a fresh __vbTok, and its API request sends X-VB-Token plus the published iframe/fetch request context. Both actual Node and Kotlin resolvers now obtain that fresh token per resolve and return real streams. Tokens are scoped to that API origin, never cached or sent to media CDNs. See the holistic follow-up linked below.

The unrestricted browser-code helper exited during inspection. Continued through supported navigation/click/network tools after re-establishing the session; no server configuration changes.

## User-provided VIDOUT catalog request

Normalized the pasted escaped curl URL to the exact catalog resource already used by both Chitram providers:
https://raw.githubusercontent.com/Watchout2025/api/refs/heads/main/hls/movie/1709391

Tested the supplied browser headers and a minimal User-Agent request. Both returned HTTP200 in about509ms, identical112-byte text/plain bodies with SHA256 5b8345ea3c10f0f951da541283eb3014e14dc0f9571b61f89f328ef72f7dadf9 and Access-Control-Allow-Origin:*. This resource is a plain master-playlist URL, not JSON; the existing movie catalog parser handles this correctly.

Using existing VIDOUT Referer/Origin routing, the returned master answered HTTP200 in383ms, with 1144x480 and1720x720 variants. The first variant answered HTTP200 in375ms, 892 segments, EXT-X-ENDLIST and148.6 minutes, close to the existing150-minute TMDB runtime. No EXT-X-MEDIA audio renditions declared; do not invent language labels. Actual media segments/decoder playback were not tested here.

The live Chitram provider endpoint /api/streams/vidout/movie/1709391?refresh=1 returned HTTP200, count1,720p,languages[] and no providerError in0.95seconds. This is existing functionality; no browser-header patch or timeout inflation is supported by these measurements. The previously captured phone catalog timeout is not reproduced on the laptop/API by this check, and its device-side cause remains unproven. The TV clock and TV playback remain unverified/unfixed.

That initial inspection phase made no production-code, deployment, app-installation or persistent-settings changes; the later local implementation is documented in the holistic follow-up. Signed media URLs and response bodies remain private local temporary data rather than exported credentials.

Current implementation and verification: [MultiMovies holistic follow-up](2026-12-07-multimovies-holistic.md). Earlier observations above are timestamped investigation evidence, not a current availability guarantee.
