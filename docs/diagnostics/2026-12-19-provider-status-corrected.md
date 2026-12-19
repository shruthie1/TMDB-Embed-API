# Provider status, corrected for where each provider resolves, 2026-12-19

Read-only. Read 2026-12-19 09:34 to 09:45Z. No code changed. Other agents were editing server and android files during the read.
Corrects `2026-12-19-provider-inventory.md`, which judged every provider by server `/api/health`.

## Where each provider resolves

Device set: `OnDeviceResolver.names()` (`android/.../resolve/OnDevice.kt:117`), all 11 built in `App.kt:106-119`. Server exclusion: `surfaceOnDevice()` (`lib/routing/providerRoutes.js:85-86,177`, applied at `apiServer.js:986`). VM `data/resolve-config.remote.json` disables none of the 11.

| Path | Providers |
|---|---|
| Device only (server never runs it) | mapple, vaplayer |
| Both (server runs it, APK also runs it on device) | netmirror, hubcloud, castletv, multimovies, showsst, onetouchtv, vidrift, insertunit, vidout |
| Server only | vidrock, gdmirror, cineverse, nexus, plus the 9 disabled |

Server health is no verdict for mapple and vaplayer. For netmirror it is also no verdict: the server path fails every time, the device path plays.

## Signals used

- Device plays: `[learn] playback-report` lines in VM out-logs 12-12..12-19, and `source_stats` in `data/learning.sqlite` (read-only). Prod has no `/api/events` route, so device resolve outcomes are not stored. Only plays are.
- Reports come from the APK: nginx `access.log` shows 10 of 11 report POSTs today and 15 of 15 yesterday with UA `okhttp/4.12.0`. `play_device` (`mobile`/`tv`/`desktop`) is form factor, not APK vs web.
- Field APK: `Chitram-1.2.78.apk` (built 12-07) carries all 11 device provider names.

## Corrected table (15 enabled)

| Provider | Path | Prod status | Telugu | Evidence | Confidence |
|---|---|---|---|---|---|
| netmirror | both, device real | working (device) | yes | Server: 67 runs 12-12..12-19, all `streams ready: 0 (upstream failed: netflix: fetch failed)`, `iosmirror.cc ENOTFOUND`. Device: 17 ok / 2 fail reports; last ok 12-19 08:05Z, 656908, okhttp, `tv.imgcdn.kim/newtv/...m3u8`, Telugu. LKG netmirror rows expired 11-29, so the server could not have served those rows. | confirmed (logs) |
| hubcloud | both | down in prod, fixed locally | yes | Server: 0 rows since 12-15, 43x `no supported public HLS source`, 43x `upstream HTTP N`. Device: last play 12-07. Site moved to v2 `__PA_PLAY__.k` payload (`2026-12-19-hubcloud-v2-payload.md`). VM `hubcloudPage.js` (12-07) and APK 1.2.78 have no v2 decoder (0 `sealSecrets` strings). Local, uncommitted `providers/hubcloud.js` + `lib/mmhub/hubcloudV2.js` + `HubcloudResolver.kt` decode it: `node --test test/hubcloud.test.js` 35/35 pass. | inferred; needs deploy + device |
| castletv | both | working | yes | 33 ok / 10 fail reports; last ok 12-18 14:04Z (tv). Server rows with Telugu 9x today. | confirmed |
| vidrock | server | working | yes | 7 ok / 1 fail reports; ok today 08:59Z. Server 5/6, 6/8. | confirmed |
| vidout | both | working | yes | 12 ok / 3 fail; last ok 12-17. Canary ok 06:08Z today. | confirmed |
| insertunit | both | working | yes (history) | 2 ok today (08:42 okhttp, 08:48 browser). Canary ok 05:58Z. | confirmed |
| multimovies | both | degraded | yes | 1 ok / 7 fail reports; fails at 04:17, 06:19, 08:04, 08:59Z today. Server partial. | confirmed |
| onetouchtv | both | degraded | yes | Server 49 trips; canary ok 06:38Z. Last device play 11-27. | inferred; needs device |
| showsst | both | degraded | yes (history) | Server: 1 pass in 7 days (IP/Turnstile gate inferred). Device path may pass the gate; last device play 11-24 mobile. | needs device |
| vidrift | both | degraded | yes | Canary drift `0 rows for 579974`. Last play 12-05. | needs device |
| gdmirror | server | degraded | yes | Canary ok 09:08Z today, telugu_ok=1; user requests 0 rows 6/6 today. | confirmed |
| cineverse | server | down | yes (history) | Canary drift `no supported playable sources`; last play 12-08. | confirmed |
| nexus | server | down | unknown | Canary 670/670 fail; no plays ever. | confirmed |
| mapple | device only | needs device | yes | Server excludes it. Last ok play 12-12; one fail 12-18 06:35Z (tv). | needs device |
| vaplayer | device only | needs device | yes | Server excludes it; VM canary `no apiToken` is VM-only. Last ok play 11-24. | needs device |

Counts: working 5 (netmirror, castletv, vidrock, vidout, insertunit). Degraded 5 (multimovies, onetouchtv, showsst, vidrift, gdmirror). Down 3 (hubcloud in prod, cineverse, nexus). Needs device 2 (mapple, vaplayer). Disabled 9, not assessed.
Telugu carriers working now: netmirror, castletv, vidout, vidrock.

## Owner statements

- NetMirror works via the APK only: confirmed on the log rung. Server never produced a row in 8 days; the APK played it 11 times in 12-16..12-19, all Telugu identities.
- HubCloud works now: true for the local working tree only. Prod server and APK 1.2.78 both lack the v2 decoder. No prod play since 12-07. Needs a server deploy, an APK release, and one device play to confirm.

## What the earlier inventory got wrong

- netmirror `down`: wrong. Server path is down, device path works and carries Telugu.
- mapple, vaplayer `no server data`: right fact, wrong frame. They are device-only; the verdict needs a device.
- hubcloud `down`: right for prod, but both paths are down and a local fix exists.
- showsst, vidrift, onetouchtv: server verdict only. Device path unmeasured.
- Count "5 working, 3 degraded, 5 down, 2 no data" becomes 5 / 5 / 3 / 2 with netmirror up and gdmirror moved to degraded.

## Not verified

- No device run. Device resolve outcomes are invisible to prod (no `/api/events`). Reports cover plays only.
- Field APK version is inferred from the release folder. Reports carry no version.
- A report does not say whether a row came from the device or the server. NetMirror is device by elimination; for "both" providers the path is unknown.
- No live upstream request was made.
