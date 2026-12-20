# Disabled providers: videasy, vidlink, vixsrc (2026-12-20)

Verdict: keep all three disabled. None returned a playable stream from the
laptop today. Two code fixes landed (vixsrc metadata, vidlink placeholder
guard), test first. Nothing was enabled; no VM writes.

| Provider | Laptop result (14:03 to 14:06Z) | Cause | Recommendation |
|---|---|---|---|
| videasy | seed 404 on old host; new host 403 Cloudflare "Attention Required" | Upstream moved API host and blocks us at the WAF | Keep disabled |
| vidlink | RRR `null`; 27205 HTTP 200 but all 4 urls are one placeholder | Response has no playable file urls | Keep disabled |
| vixsrc | TLS reset by peer on vixsrc.to | Laptop network blocks the host; origin reported live Oct 2026 | Keep disabled until one test from a network that reaches it |

## 1. Why each was disabled

- Flags: `enableVideasyProvider`, `enableVidlinkProvider`, `enableVixsrcProvider` are `false` in local `utils/user-config.json`, `utils/user-config.example.json` and on prod VM1 (read-only `cat`, 2026-12-20).
- All three went from `true` to `false` in `d67480b` (2026-09-24). The commit body gives no per-provider reason.
- videasy: `lib/runtime/metrics.js:35`, measured 2026-09-21: "burned 8.4s of a 9.5s request to return nothing on every single call". `docs/PENDING-WORK.md:56,126`: dead again 2026-11-20 ("seed 404").
- vidlink: `providers/vidlink.js` header comment: laptop network substitutes a Fortinet cert. `CHANGELOG.md:189`: some CDNs 429 server-side requests.
- vixsrc: no recorded reason. `docs/design/PROVIDER-PLAYER-UX.md:233` notes it parsed audio and captions, then dropped them (a rule 1 problem, now fixed).
- `providers/registry.js` registers all three. `lib/routing/providerRoutes.js` has no row for any of them, so they get `SAFE_DEFAULT` (`web: proxy, apk: direct`).

## 2. Live checks (laptop, residential network)

Budget: at most 3 upstream calls per provider. Every count below is a module run or one curl.

videasy (3 of 3 used)
1. Module run, RRR 579974: `Seed fetch failed: Request failed with status code 404`, 1683 ms.
2. `curl https://api.speedracelight.com/seed?mediaId=579974`: `404 text/plain 19 B "404 page not found"`.
3. `node /tmp/dis3/run/vz.js` (new host, Origin `https://vidy.st`): `GET https://api.wecollege.net/seed?mediaId=579974` returns `403`, 4547 B, `<title>Attention Required! | Cloudflare</title>`. No server call was made after that.

vidlink (3 of 3 used)
1. Module run, RRR: `No quality streams in response`, 4502 ms.
2. `curl .../api/b/movie/<enc 579974>?multiLang=0`: `200 application/json 4 B`, body `null`. RRR is not listed.
3. Same for 27205: `200`, 13020 B, `sourceId: mwVault`, `type: file`, `flags: ["cors-allowed"]`, 16 captions. All four qualities (360/480/1080/2160) have the same url, `https://www.fzmovies.cms/movie-Inception_1080P-.html/season-0/episode-0-r480P`, `linkType: 2`. `.cms` is not a real TLD. The old code would emit four dead rows.

vixsrc (3 of 3 used)
1. Module run, RRR: `No src returned from API`, 309 ms.
2. `curl https://vixsrc.to/api/movie/579974`: `000`, 0 B.
3. `curl -v https://vixsrc.to/`: connects to 104.21.18.123:443, then `LibreSSL ... Connection reset by peer` during the handshake. DNS matches 1.1.1.1. This is a network block on the laptop path, not a dead origin.

## 3. Upstream research

- videasy: [smy778/EncDecEndpoints videasy sample](https://github.com/smy778/EncDecEndpoints/blob/main/samples/videasy.py), updated 2026-10-11 and 2026-10-25. API host is now `api.wecollege.net` with Origin/Referer `https://vidy.st`. Servers are city names (`miami`, `boise`, `delhi` (Hindi), `munich`, ...) at `/{server}/sources`. Title is double URL-encoded and `mediaType` is lowercase. Still `seed` + `enc=2`. The NuvioPlugin/All-in-One-Nuvio copy (2026-07-30) still uses `api.speedracelight.com/seed`, which is now 404. The [kunai PR #435](https://github.com/KitsuneKode/kunai/pull/435) recorded the videasy.to domain being dismantled on 2026-09-21.
- vidlink: the Nuvio copy reads a `playlist` field (HLS) and sends no `multiLang` parameter. It would also return nothing for the mwVault `file` response above. Untested hypothesis: the `?multiLang=0` query selects the mwVault file source. Dropping it may return an HLS playlist source. [Timo-Gich/vidlink-m3u8](https://github.com/Timo-Gich/vidlink-m3u8) says those playlists need `Referer`/`Origin: vidlink.pro`, so they would be proxy-only on web.
- vixsrc: [priva-embed PR #21](https://github.com/Whatyouthink21/priva-embed/pull/21) (2026-10-23) reports the origin live with the same `/api/movie/{id}` → embed → token flow. [SimoneFelici/vixsrc-scraper](https://github.com/SimoneFelici/vixsrc-scraper) anchors the master url on `masterPlaylist = {`. The catalog is Italian-first (StreamingCommunity), so Telugu is unlikely.

## 4. Code changes (test first)

`test/vixsrcMetadata.test.js` (3 tests) and `test/vidlinkPlaceholder.test.js` (3 tests). Before the fix: 5 failed, 1 passed (vidlink `null` body). After: 6 pass.

- `providers/vixsrc.js`
  - The master url is read from the `window.masterPlaylist` block. Before, the first `url:` on the page won.
  - The stream is now built by `lib/media/taggedHlsRow.rowFromMaster`. It keeps the audio renditions with language, channels and default, plus `languages`, `selectableAudio`, `levels` and `videoCodec`. Before, audio and subtitles were parsed, then dropped (rule 1). Untagged audio stays `null`.
  - Subtitle renditions (m3u8, not vtt) are kept as `renditionSubtitles` with their language. `subtitles` stays `[]`, as for insertunit/vidout. A caption loader never fetches an m3u8 as vtt this way.
  - Name format is now `Vixsrc | 1080p` (rowFromMaster). No consumer matches on the old `Vixsrc - 1080p`.
  - Fixtures under `test/fixtures/vixsrc/` are SYNTHETIC (README.txt explains why). Replace them with a recorded copy when a network reaches vixsrc.to.
- `providers/vidlink.js`
  - New pure `streamsFromApi`. It drops entries with `linkType: 2` or a url shared by more than one quality. When every entry is a placeholder, it throws `[Vidlink] placeholder urls only (...)`, so the breaker counts an upstream failure, not streams.
  - It keeps `codecName` as `videoCodec` (hevc/avc vocabulary), `type` as `container`, and the 16 captions as `subtitles` (url, language, srt). Audio languages stay `[]`: upstream states none.
  - Fixture `test/fixtures/vidlink/inception-27205-mwvault.json` is recorded from the laptop. Caption signatures are redacted.
- `providers/videasy.js`: unchanged. A host move alone cannot revive it while the new host returns a Cloudflare block. Respecting that block rules out a workaround.

Full suite: `node --test test/*.test.js` gives `tests 1523, pass 1523, fail 0` (baseline 1517 + 6 new).

## 5. Direct or proxy

Not measured. None of the three produced a real segment url today, so no segment GET was possible either way. Known from headers in code: videasy rows carry `Referer`/`Origin` `player.videasy.net` (new site: `vidy.st`), vidlink rows carry `Referer: vidlink.pro`, and vixsrc rows carry `Referer: <api url>`. All three would default to web proxy (`SAFE_DEFAULT`) until a one-segment test says otherwise.

## 6. Self-heal needs (if ever re-enabled)

| Provider | Canary title | Classifier change needed |
|---|---|---|
| videasy | 27205 (RRR not tested) | `wecollege.net` 403 page matches `http-403` → `blocked`, which is right: no heal. Old-host seed 404 → `base-404` (host move). Heal would need a host list (`api.wecollege.net`, ...) plus the Origin (`vidy.st`) and the server-name table, all from remote config. |
| vidlink | 27205 (RRR returns `null`, not listed) | Add a rule for `placeholder urls only` (today it falls to `drift/unexpected`). It should mean upstream empty, no heal, retry +6 h. Treat `null` body as `notListed`, as for showsst. The enc-dec.app relay is a single point of failure: classify its failure apart from vidlink's. |
| vixsrc | 27205 (Italian catalog; RRR returns no `src`) | TLS `ECONNRESET` matches `RESET_RE` → `down/reset`, which may start a heal. A network-level reset at the handshake should be `blocked` (no heal), or the canary will chase a host move that is not real. |

## 7. Next steps (not done, need a decision or another network)

1. vixsrc: one module run on 27205 from VM1 (read-only GET) to see whether the origin answers there. Then one segment GET with and without Referer to set its route.
2. vidlink: one request without `?multiLang=0` on 27205 to test the HLS-source hypothesis.
3. videasy: none. Revisit only if the `wecollege.net` block lifts.
4. Changes outside this scope, if any is revived: a row in `lib/routing/providerRoutes.js`, a canary entry in `lib/selfheal/canary.js`, the classifier rules above in `lib/selfheal/classify.js`, and the flag in `utils/user-config.json` on VM1.
