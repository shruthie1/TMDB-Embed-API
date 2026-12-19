# Vidrift BigBang on the APK player (Media3 1.5.1), 2026-12-19

Result: the APK's player picks the right extractor for BigBang segments. No APK code change. Media3 sniffs the segment bytes and ignores the image Content-Type and the image suffix. A JVM test runs the real Media3 1.5.1 factory and extractor on captured live bytes and passes.

## What Media3 1.5.1 does

Source: `androidx/media` tag `1.5.1`, the version in `android/app/build.gradle.kts:94-99`.

1. `HlsMediaChunk.load()` loads the EXT-X-MAP init first (`HlsMediaChunk.java:421`). `prepareExtraction` calls `extractorFactory.createExtractor(uri, format, ..., dataSource.getResponseHeaders(), input)` on that first load (`:546`). Later segments reuse the same extractor (`:417`, reusable for fMP4 and TS, `BundledHlsMediaChunkExtractor.java:117`). So the init bytes decide the extractor.
2. `DefaultHlsExtractorFactory.createExtractor` infers 3 types: from the format MIME (`:115`), the Content-Type header, the URI suffix. It puts them first in the try order (`:124-126`), then all of `DEFAULT_EXTRACTOR_ORDER` (MP4, WEBVTT, TS, ADTS, AC3, AC4, MP3; `:59-68`, loop `:127`).
3. `addFileTypeIfValidAndNotPresent` drops any type not in `DEFAULT_EXTRACTOR_ORDER` (`:210`).
4. Each candidate is sniffed on the bytes (`:139`). The first sniff that passes wins. Only if all fail does it use the inferred type or TS (`:154`).

BigBang inputs:

| Input | Value | Inferred type | Effect |
|---|---|---|---|
| Content-Type | `image/jpeg` (audio and video) | `JPEG` (`FileTypes.java:245`) | dropped at `:210` |
| Audio suffix | `init.mp4.jpeg`, `00001.m4s.jpeg` | `JPEG` (`FileTypes.java:323`) | dropped |
| Video suffix | `init.mp4.png` | `PNG` (`FileTypes.java:327`) | dropped |
| Format MIME | null (master has no CODECS) | UNKNOWN | dropped |

The order is then the plain default, MP4 first. The MP4 sniffer accepts the init: brand `iso5` is compatible (`Sniffer.java:49`) and `mvex` marks it fragmented (`Sniffer.java:167`). Result: `FragmentedMp4Extractor`.

The player HTTP stack (`OkHttpDataSource.Factory` in `player/PlayerVm.kt:222`, `:1016`, `:1024`) sets no content-type predicate. No layer rejects `image/jpeg`.

## Live fetches (this run)

| UTC | URL | Status | Time | Bytes | Content-Type |
|---|---|---|---|---|---|
| 10:25:02 | aspen3.dark944.online/hls/00d01bb3c0001176/audio_telugu/00001.m4s.jpeg | 200 | 0.86 s | 2551 | image/jpeg |
| 10:25:03 | hazel9.grey58.top/p/00d01bb3c0001176/video_v480.m3u8?cdn=e1 | 200 | 75.8 s | 174481 | application/vnd.apple.mpegurl |
| 10:26:24 | aspen3.dark944.online/hls/00d01bb3c0001176/video_v480/init.mp4.png | 200 | 0.34 s | 878 | image/jpeg |

2 segments plus 1 playlist. The playlist was needed for the video segment URL. It is outside the 2-segment cap, so it is listed here. The video playlist took 75.8 s: 1854 segments at 6 s, VOD, init `init.mp4.png`, segments `NNNNN.m4s.png`.

Byte shapes: audio init `ftyp iso5`, `mp4a`, `mvex`. Audio segment boxes `styp 24, sidx 52, moof 1040, mdat 1435`. Video init `ftyp iso5`, `avc1`, `avcC`, `mvex`. No fake image header bytes in any of them.

## Test

`android/app/src/test/java/com/chitram/app/VidriftBigbangExtractorTest.kt`, 6 tests, on the captured bytes with `Content-Type: image/jpeg` and the real segment URIs:

- Header gives JPEG; URIs give JPEG and PNG.
- Audio init picks `FragmentedMp4Extractor`.
- Video init (`.png`) picks `FragmentedMp4Extractor`.
- Audio init plus segment 1 through that extractor: `audio/mp4a-latm`, 48000 Hz, 235 samples.
- Video init: `video/avc`, width 852.
- Control: 765 bytes of `A` fall back to `TsExtractor`. This proves the test tells the extractors apart.

Test-only support files:
- `android/app/src/test/java/android/net/JvmTestUri.kt`: a real Uri for JVM tests (the stub returns null for the last path segment).
- `android/app/src/test/java/android/util/Pair.java`: the stub leaves `first` null, which crashed `FragmentedMp4Extractor` on `trex`. Same pattern as the existing `SparseArray.java` shim.

Runs:
- `./gradlew :app:testDebugUnitTest --tests '*Vidrift*' --tests '*InStreamAudio*' --rerun`: VidriftBigbangExtractorTest 6/6, VidriftApkTest 19/19, VidriftBigbangApkTest 9/9, LiveVidriftTest 1 skipped, InStreamAudioTest 11/11.
- Full `:app:testDebugUnitTest --rerun`: 1032 tests, 0 failures, 9 skipped. A parallel gradle run blanked 6 result XMLs, so those 6 suites were rerun alone (109 tests, 0 failures).
- `./gradlew :app:assembleDebug`: BUILD SUCCESSFUL.

## Web player (hls.js 1.7.1)

Same result, no problem. hls.js loads segments as `arraybuffer` (`fragment-loader.ts:366`) and picks the demuxer by probing bytes (`transmuxer.ts:473-480`). `MP4Demuxer.probe` checks for a `moof` box (`mp4demuxer.ts:114`). The audio segment has one. Content-Type and suffix play no part. Web code not changed.

## Not verified

- Playback on a device or emulator. This run is JVM extraction only.
- A video media segment. Only the video init was fetched. The audio segment from the same packager (`Lavf60.16.100`) parses.
- The `cdn=pl` fallback master and titles other than RRR.
- Whether the CDN serves segments to the APK without Referer/Origin. The fetches sent `Referer`/`Origin: https://embed.vidrift.net`, as the resolver does.
- Whether the 75.8 s video playlist load is normal or a one-off. If it repeats on device, start-up for this row is slow. One request, not benchmarked.
- The "Telugu" label is the rendition NAME only. The init says `und`.
