# Disabled providers: hdghartv, zxcstreams, streamflix, and 3 orphan flags (2026-12-20)

Verdict: none can be revived with a code fix. Keep all six disabled. No code changed.

Probes ran from the laptop (residential), 14:03 to 14:20Z. Each provider got at
most 3 upstream requests. Rung: live module run plus DNS and HTTP status.

## Why they are disabled

- Local and VM `utils/user-config.json` agree: all six `enable*` flags are `false`.
  (VM has no `enableVidriftProvider` key; it defaults to enabled. Not in scope.)
- `docs/PENDING-WORK.md:126`: streamflix, hdghartv, zxcstreams failed upstream on
  2026-11-20, flags reverted. `lib/runtime/metrics.js:24` notes hdghartv and
  zxcstreams "went dead unnoticed".
- `providers/registry.js` and `lib/routing/providerRoutes.js` have no special case
  for any of them. Git: only `aacac09` (import) and `da157dd` (error handling).

## Live state

| Provider | Module run on RRR 579974 | Root cause | Telugu value |
|---|---|---|---|
| hdghartv | 0 rows, 2181 ms. Search returned HTML, not JSON | `/api/search` redirects to `https://hdghartv.cc/closed`, title "Service Closed", text "This service has been discontinued." | None. Service gone |
| zxcstreams | 0 rows, 1706 ms. Every token call "fetch failed" | `zxcstream.xyz` and `zxcprime.xyz` are NXDOMAIN. New portal `zxcstream.cc` is a Next.js app: `POST /backend/token` returns 404 HTML (run 3, base forced to zxcstream.cc) | Unknown. English embed source |
| streamflix | 0 rows, 2208 ms. "All 1 CDN base(s) are unreachable" | Catalogue and config are alive (`data.json` 200, 4.1 MB, 5786 items; RRR present as `movies/2022/rrr.mkv`). Both free CDN pools are NXDOMAIN: `download` = `cf.streamflixserver.site`, `movies`/`tv` = `bb.streamflixserver.site` | Low. `movietype`: English 3452, Hindi 1536, Telugu 0. RRR is a Hindi dub. 4944 of 4962 films are mkv |

streamflix: the only live pool is config `premium` (Wasabi S3). The current Nuvio
scraper (D3adlyRocket/Hindi-Nuvio `providers/streamflix.js`) uses it. The app
names it a premium tier, so using it would bypass the app's access control. Not
probed, not used. Owner decision if the tier turns out to be free.

zxcstreams: reviving it means reverse-engineering the new `zxcstream.cc` backend
from its JS bundle. Request budget spent; no public scraper found for the new API.

## Orphan flags (no provider file)

From `CHANGELOG.md`:

- uhdmovies: removed in 1.1.0 (2026-05-16), "dead upstream". Earlier deprecated (line 448).
- lordflix: removed in 1.2.0 (2026-08-19). `snowhouse.lordflix.club` gone from DNS;
  no compatible API successor.
- notorrent: removed in 1.2.0. Taken down by its developer; `addon-osvh.onrender.com` gone.

Not worth bringing back. The flags are harmless. Removing them needs a change to
`utils/user-config.json` and `utils/user-config.example.json` (out of scope).

## Recommendation

| Provider | Action | Reason |
|---|---|---|
| hdghartv | Keep disabled; delete later | Service discontinued by its owner |
| zxcstreams | Keep disabled | Old domains NXDOMAIN, new API unknown, no Telugu value |
| streamflix | Keep disabled | Free CDN pools NXDOMAIN; only the premium tier lives; Telugu 0 |
| uhdmovies, lordflix, notorrent | Keep off | Code removed; upstreams dead |

Direct vs proxy: not measurable. No provider returned a stream.

## If any is revived later

- Silent empty: all three return `[]` on total upstream failure, so `/api/status`
  sees "empty", not "error". hdghartv `fetchJson` turns the HTML into `null`, then
  "not found". streamflix returns `[]` when every base fails DNS. zxcstreams
  returns `[]` when every server call fails. Each should throw with the cause
  (`Unexpected token '<'`, `ENOTFOUND`), which `lib/selfheal/classify.js` already
  maps to `host` (HTML_RE, HOST_RE).
- streamflix drops `movietype` (Hindi, English, Korean). Rule 1: carry it as the
  audio language when revived.
- Canary titles: streamflix 27205 (in catalogue, English) or RRR 579974 (Hindi dub).
  zxcstreams 550 (its own verify id). hdghartv none.
- Classifier: streamflix needs a CDN-pool check (all config bases NXDOMAIN = `host`,
  heal = re-read config). A "Service Closed" page should be a terminal kind, not
  `host`, so the healer does not keep rediscovering.
