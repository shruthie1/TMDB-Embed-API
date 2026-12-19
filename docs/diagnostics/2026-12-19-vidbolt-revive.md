# VidBolt revive: O.M (1384528) plays again (2026-12-19)

## Answer

VidBolt is not dead. We asked for it wrongly in two ways:

1. The plain resolve (server `atlas`) now lists `kind:"mp4"` files on `bcdnt.hakunaymatata.com`, with `stream.noReferrer: true`. We kept only `kind:"hls"`, so all 12 files (6 languages, Telugu 1080p and 480p) were thrown away.
2. Server `vega` lists HLS media playlists (no variants). We dropped each one as "master has no variants". Their segments play.

The only row we kept was server `dracula`'s multi-audio master. Its segments really do answer 403 `upstream refused`. That is the row every earlier check tested.

The file CDN wants no Referer. With `Referer: https://vidbolt.xyz/` it answers 429. Without one it answers 206 with MP4 bytes. The VidBolt player sends no Referer because of `noReferrer`.

## Evidence (laptop, 16:39 to 16:57Z, Chrome UA)

| # | Request | Headers | Status, bytes |
|---|---|---|---|
| 1 | `vidbolt.xyz/movie/1384528` (embed) | Referer vidbolt.xyz, Sec-Fetch iframe | 200, 8701 B. Servers: orion, atlas, comet, quantum, vega, dracula, stray. No captcha, no Turnstile |
| 2 | `/player/p-AHXVB5PZ.js` | Referer embed | 200, 74070 B |
| 3 | `/api/resolve?type=movie&id=1384528` | X-VB-Token, Referer embed | 200, 7135 B. server atlas, noReferrer true, 12 `mp4` sources |
| 4 | Telugu 1080p mp4, `Range: bytes=0-31` | no Referer | **206**, `ftypisom...avc1`, file 3701603290 B |
| 5 | same file | Referer + Origin vidbolt.xyz | **429** HTML |
| 6 | `only=vega` | as 3 | 200, 4 `hls` media playlists on `proxy.vidbolt.xyz/m/...?f=.m3u8` (hi, te, ta, ml) |
| 7 | vega Telugu playlist | Referer + Origin vidbolt.xyz | 200, 902295 B, 3515 segments `/s/<id>.mp4`, no variants |
| 8 | its first segment | same | **200**, 108100 B, first byte `0x47` (TS), cf-cache HIT |
| 9 | segment 1700 | same | **200**, 166004 B, `0x47`, cf-cache MISS |
| 10 | segment 2500 | no headers at all | 403 Cloudflare "Attention Required" (curl UA blocked) |
| 11 | `only=stray` | as 3 | 200, 1 English 480p on `stray.vidbolt.xyz/y/` |
| 12 | `only=dracula` | as 3 | 200, 1 multi-audio master on `proxy.vidbolt.xyz` |
| 13 | dracula master | Referer + Origin | 200, 6863 B, 10 audio renditions incl. te |
| 14 | its 360p variant | same | 200, 762251 B |
| 15 | its first segment | same | **403**, 54 B `{"error":"upstream refused","upstream":403}` |
| 16 | Telugu 480p mp4 | Referer vidbolt.xyz | 429 |
| 17 | same, 17 s later | no Referer | 206 `ftypisom` |
| 18 | laptop-minted Telugu 480p mp4, fetched from the VM | no Referer | 206 `ftypisom`. The signed URL is not IP-bound |

VM log (read-only) for every run today: `default=0(atlas) ... vega=4 dracula=1 stray=1`, then `master has no variants ... dropped` x4 or x5, then `first segment refused ... 403`. The `0(atlas)` is the 12 mp4 files filtered out.

The player JS also copies an `api_key` query from the master onto same-origin segment URLs. No source carries `api_key` today, so this does not apply.

## Fix

Server, `providers/multimovies.js`:

- `askVidbolt` keeps `kind:"mp4"` sources and marks them `noReferrer` when the stream says so.
- `streamFromFile` (new): one progressive row, `container:"mp4"`, the listed quality and language, headers `User-Agent` only when `noReferrer`.
- `streamFromMaster` accepts a media playlist as one level at the listed quality, with the listed language. It is not selectable audio.
- The first-bytes check runs on files (`Range: bytes=0-15`) and on a media playlist's first segment, with the row's own headers. A refused row is kept and sinks, as before.
- `mpdLanguagePlan`: when the winning Telugu claim is an mp4 file, its other-quality Telugu twin in the same answer keeps Telugu (atlas lists each language at 1080p and 480p). HLS claims follow the old rule.

GD mirror / VidBolt reuses this provider, so it gets the same rows. `lib/media/segmentVerify.js` already reads mp4 files and media playlists with the row's headers: no change.

APK, `resolve/MultiMoviesResolver.kt` (same rules): `mp4` sources become `progressive` rows, media playlists become one-level rows, `noReferrer` rows send `User-Agent` only, the same first-bytes check and twin rule. Plumbing: `Resolved.progressive` (`StreamHttp.kt`), mapped in `OnDeviceResolver.toSource` (`OnDevice.kt`).

## Proof through the code

One local `getMultimoviesStreams('1384528')` at 16:57:24Z, network limited to the embed, the plain resolve, `only=vega` and Telugu sources (script in the session scratchpad):

- 12 rows. Telugu 1080p and 480p mp4: `languages ["Telugu"]`, `Referer` none, `byteCheck` none.
- The code's own checks: Telugu 480p `206`, 16 B, `000000206674797069736f6d` (ftyp isom). Telugu 1080p `206`, same bytes.
- vega answered hi, kn, ta, kn this time (no Telugu), so its rows were not fetched live through the code. Requests 7 to 9 prove the shape.

Tests: `test/vidboltRevive.test.js` (5, all failed before the fix), `VidboltReviveTest.kt` (5, did not compile before the fix). Older tests that asserted "mp4 sources stay out" and "no variants yields no row" now assert the new behaviour.

## Not verified

- Playback on a phone or TV. media3 must play a 3.7 GB progressive MP4 with `User-Agent` only.
- APK routing. The VM row reaches the APK as `container:"mp4"`. Whether `DirectRoute` plays it direct with no Referer was not checked (out of scope here).
- A vega media playlist end to end through the code.
- The VM SQLite `played_ok_at` history and a web or GitHub search for other scrapers: not done. The VidBolt player source answered the question.
- Server `dracula`'s 403 stays. It is upstream.
