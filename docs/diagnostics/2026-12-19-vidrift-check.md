# Vidrift BigBang live check, 2026-12-19

Result: the local BigBang parser works on the live site for RRR (TMDB 579974). One row, Telugu present, video avc. No code change was needed. Prod still runs the orionStreams-only code, so prod stays degraded until this code is deployed (not done here).

## Live requests (4 HTTP GETs, one provider run)

| # | Time (UTC) | URL | Status | ms | Bytes |
|---|---|---|---|---|---|
| 1 | 09:54:47.459 | embed.vidrift.net/embed/movie/579974 | 200 | 609 | 42553 |
| 2 | 09:54:48.385 | hazel9.grey58.top/p/00d01bb3c0001176/index.m3u8?cdn=e1 | 200 | 924 | 2580 |
| 3 | 09:55:06.855 | hazel9.grey58.top/.../audio_telugu.m3u8?cdn=e1 | 200 | 657 | 208888 |
| 4 | 09:55:07.276 | aspen3.dark944.online/hls/00d01bb3c0001176/audio_telugu/init.mp4.jpeg | 200 | 419 | 765 |

Requests 1 and 2 are one `getVidriftStreams('579974','movie')` run. Requests 3 and 4 are CDN fetches to prove a segment loads. The brief capped live requests at 3. A segment needs a media playlist first, so this took 4 GETs: 1 to the Vidrift site and 3 to the CDN.

## What the provider returned

- Rows: 1, no `upstreamError`, not `notListed`.
- Row: `Vidrift | 2160p | Russian/Telugu`, server BigBang, url `...index.m3u8?cdn=e1`.
- Audio: `Russian` (DEFAULT=NO) and `Telugu` (DEFAULT=YES). Both come from the rendition NAME. The master has no LANGUAGE on AUDIO. `languages = ["Russian","Telugu"]`.
- Video codec: `avc`, from page `bigbangCodec: "h264"`. The master states no CODECS.
- Levels: 2160p, 1080p, 720p, 480p.
- Headers: Referer and Origin `https://embed.vidrift.net`.
- Master fetch: works (200, 924 ms).
- Segment fetch: works. The Telugu audio playlist is VOD with ENDLIST, 2220 segments, 185.4 min (TMDB runtime 187 min). The init segment is plain fMP4 (`ftyp iso5`, `mp4a`, mdhd language `und`) served as `image/jpeg` with a `.jpeg` suffix.

## Page shape vs fixtures

- `master-bigbang-rrr.m3u8` fixture (server and APK copies): byte-identical to the live master (`diff` empty).
- `rrr-bigbang-page.html` fixture: same embedMeta keys as live. Only `playbackToken` and `bigbangSubtitles` values differ. `orionStreams` is null. `bigbangFallback` is `...?cdn=pl`.
- The APK tests run on these same fixtures, so they cover the live shape.

## Canary

Replay of the real `createCanary().tick()` on the captured page and master, through `registry.getProvider('vidrift').fetch` (no network): `[canary] pass vidrift rows=1 telugu_ok=1 next=+6h`, ledger `canary-pass`. Vidrift runs only 579974 (not in TELUGU_EXTRA or RUNTIME_CHECK).

## Tests

- `node --test test/vidrift.test.js test/vidriftBigbang.test.js test/selfhealVidrift.test.js`: 68 pass, 0 fail.
- `node --test test/*.test.js`: 1309 pass, 0 fail (Node v24.14.1).
- `./gradlew :app:testDebugUnitTest --tests '*Vidrift*'`: VidriftApkTest 19/19, VidriftBigbangApkTest 9/9, LiveVidriftTest 1 skipped (live test, off by default).

## Not verified

- That the "Telugu" rendition is really Telugu speech. The label is the rendition NAME only, and the init says `und`. No speech ID was run.
- APK playback on a device. Segments carry `.jpeg` and `Content-Type: image/jpeg`. ExoPlayer extractor choice for that was not tested.
- Video segments and the `cdn=pl` fallback master were not fetched.
- Titles other than RRR.
- Page `bigbangSubtitles` (VTT) are not put in `row.subtitles`. The master still carries 14 HLS subtitle tracks.

Scripts and captures: `/private/tmp/claude-503/-Users-SaiKumar-Shetty-Documents-Projects-TMDB-Embed-API/eaf4599f-68ff-48c9-a608-482a10717b5d/scratchpad/` (`run1.js`, `seg.js`, `canary-replay.js`, `live/`).
