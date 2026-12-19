# ShowsSt check, 2026-12-19

Verdict: no IP block and no Turnstile. The prod VM gets a source for Inception now. The 135 nulls are the upstream answering "no source" for that title at that time. The earlier status row ("IP/Turnstile gate inferred") is wrong.

## Evidence

| Check | Result |
|---|---|
| Prod logs, 8 out-files, Dec 12 to Dec 19 (`tr '\r' '\n' < F \| grep -a '\[showsst\]'`) | 142 fetches. 135 `No source url`, 6 `Got N stream(s)`, 6 mirror timeouts. 0 HTTP 403, 0 HTML, 0 challenge. |
| What a prod null is | `No source url` is logged only after `res.ok` and a JSON parse. All 135 were HTTP 200 JSON with `source: null`. A Cloudflare challenge would log `HTTP 403` or a JSON parse error. Neither appears. |
| Prod passes during the "blocked" week | 634649 x3 (Dec 12), 200861 (Dec 13), 1555847 (Dec 15), 27205 (Dec 19 04:08). All HLS on q.vidgold.vip. |
| Inception 27205 on the prod canary | Null on 27 runs, Dec 12 04:33 to Dec 18 21:58. Pass at Dec 19 04:08 (`Mega Knight`, hls). |
| Laptop, request 1, 27205, 09:55:12Z | HTTP 200, `application/json`, `server=cloudflare`, no `cf-mitigated`. Source present: label `Mega Knight`, host `v3.infinix.st`, keys `hx,meta,subtitles,source`. |
| Laptop, request 2, 1376856, 09:55:13Z | HTTP 200 JSON, `source: null`, keys `meta,subtitles,source`. Prod also had 7 nulls for this title. |
| VM, 1 request, 27205, 09:56:11Z | HTTP 200 JSON, no `cf-mitigated`. Source present: `Mega Knight`, `v3.infinix.st`. Same answer as the laptop 59 s earlier. |
| Today's user nulls on prod | 1384528 (x6), 656908 (x2), 1241634 (x1). Titles the catalogue does not hold. These are not gate answers. |

Script: one fetch with the provider's own `apiHeaders` (same as `callMirror`). It printed only the status, headers and body shape. No cookies or tokens were printed.

## Real cost on prod

- Old VM code counts the canary's empty Inception toward the host streak. It started 10 host rediscovers: `[registry] showsst failed 5x..17x in a row ... rediscovering`, then `[upstream] showsst: no candidate host found`. The repo code already stops this: `providers/registry.js` notes drift on the validation-title empty, with no rediscover. The VM does not have this branch yet (`grep` on the VM finds no "empty on validation title").
- Fetch time on prod (`[registry] showsst fetch duration`, n=142): p50 2261 ms, p90 10760 ms, max 20004 ms. The slow tail is the 230930 timeouts (12 s per mirror).

## APK path

- `OnDevice.kt:44,237,365` runs ShowsSt on every start (device-first, 15 s budget). It sends the same headers as the server and fails over on the same mirrors. With no server-IP gate, the device gets the same nulls for titles the catalogue lacks.
- Device results on prod: the store has no `device_provider_stats` table (the events API is not deployed). `source_stats` has 26 ShowsSt rows. The last are: 2026-12-09 desktop, played ok (1456196), and 2026-12-06 mobile, failed (`ERROR_CODE_IO_BAD_HTTP_STATUS`, 1709391). There is no device ShowsSt result after Dec 9.

## Changed

- `providers/showsst.js` `callMirror`: a 2xx Cloudflare challenge page (`Just a moment`, `cf-turnstile`, `challenge-platform`, `cf_chl_`) or a `cf-mitigated` header now throws `HTTP <s> challenge page (cf-mitigated...)`. `classify.js` reads this as `blocked` (wait). Before, a 2xx challenge read as `host/html` and would start a rediscover. This change detects the page only. It does not answer or evade it.
- `providers/showsst.js`: the null log names the mirror: `No source url for <id> (<api> answered JSON, source null)`.
- `test/showsstSelfheal.test.js`: 3 tests. 2xx challenge is blocked. 503 + `cf-mitigated` is blocked. Plain parked HTML stays `host`.
- No change to `classify.js` or the Kotlin resolver. There is no gated answer to classify.

## Proposals (not done)

1. Deploy the repo's `registry.js` and `canary.js`. This stops the empty-Inception rediscover loop on the VM.
2. Correct the ShowsSt row in `docs/diagnostics/2026-12-19-provider-status-corrected.md` to "upstream per-title nulls, no gate".
3. Canary: one null on Inception says the title, not the host. Add a second mainstream title before ShowsSt is called drift. This changes the provider verdict, so it needs a decision.
4. APK: a 2xx challenge page throws `not a JSON object` and shows as an error. Tag it `blocked` the way the server now does. Do this only if such a page appears.
5. `apiServer.js`: no change is needed. There is no gated path to skip.

## Not verified

- Whether the Dec 12 to 18 Inception nulls were an upstream source outage or a soft gate that has since lifted. Today the VM and the laptop get the same answer.
- Device ShowsSt results after Dec 9. No device events are stored on prod.
