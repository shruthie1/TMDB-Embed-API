---
name: chitram-provider-check
description: Use when a Chitram stream provider looks dead, blocked, quarantined, breaker-open, slow or untagged, when plays fail on web, phone or TV, when asked to check or revive providers, or before saying a provider or playback fix works.
---

# Chitram provider check

A provider works only when it plays for the client that uses it. The VM, the web
and the APK leave from different IPs, send different headers and take different
routes, so one surface proves nothing about the others.

| Surface | Resolves with | Plays with |
|---|---|---|
| vm | `127.0.0.1:8787` | the row's own headers, from the VM's IP |
| web | the Vercel site, `client=web` | proxied `url`; `directUrl` only if `route.web` is `direct`. No custom headers, CORS needed |
| apk | the VM host, okhttp, no `client` | `directUrl` with `directHeaders`, then the proxied `url` |

## 1. Run the check on all three

`check.mjs` resolves as that client, walks master, variant, Telugu audio, first and
middle segment, then decodes with ffmpeg. It only reads. Run from the repo root:

```bash
S=.claude/skills/chitram-provider-check/check.mjs; ID=579974; P=hubcloud
SSHPASS="$(security find-generic-password -a root -s tmdb-vm1-ssh -w)" sshpass -e \
  ssh root@187.127.137.163 "node --input-type=module - --surface vm --id $ID --provider $P" < $S
node $S --surface web --id $ID --provider $P
node $S --surface apk --id $ID --provider $P
```

- Leave out `--provider` for every provider of the title. Series: `--type series --season 1 --episode 1`.
- Use 2 titles: RRR 579974 (Telugu) and the title that failed.
- Undeployed code: start a local API with a throwaway store, pass `--api` to web and apk,
  and stop it after. The vm surface tests deployed code only: write `unverified: not deployed`.
  ```bash
  T=$(mktemp -d); TMDB_STORE_PATH=$T/t.sqlite CAST_STORE_PATH=$T/c.json PORT=18912 node apiServer.js > $T/api.log 2>&1 &
  ```
- `firstMs` under about 300 is a cached answer (up to 30 min old), not a fresh resolve.
  For a fresh one, read the provider's log lines or wait out the cache.
- Disabled provider: `--file providers/<name>.js` with apk (laptop) and vm (run it in the
  app folder on the VM). It skips the API; web stays `not served (disabled)`.
- One surface sends about 6 requests to a video host, plus one resolve (MultiMovies: about 27).
  The API caches the resolve, so run web and apk back to back. On a short budget the order is:
  the surface that failed, then apk, web, vm. Write the reason in every cell you skip.
- NetMirror: one request in total, on one surface. Bursts poison later results.

| Result | Meaning |
|---|---|
| PLAYS | video and audio decoded |
| NO-AUDIO, NO-DECODE | bytes came, playback is broken |
| FAIL | the line names the step, HTTP status and host |
| TIMEOUT, NOT-RUN | inconclusive: rerun that provider alone, on its own |
| BYTES-ONLY | no ffmpeg there: not proof of play |

`PLAYS` through `proxy` after `direct: FAIL` means the viewer loses that time first. Report it.
`rows: 0` is a miss only if the provider said so; check `providerErrors` and `error`.

## 2. Read the pattern

| vm | web | apk | Look at |
|---|---|---|---|
| fail | fail | fail | provider dead, moved or changed format |
| fail | fail | plays | host blocks the VM's IP |
| plays | fail | plays | web route, CORS or Referer: `lib/routing/providerRoutes.js` |
| plays | plays | fail | `directUrl` or `directHeaders`; the viewer's network |
| plays | plays | plays | client player, ranking or labels; go to step 3 |

`mapple` and `vaplayer` run on the device only: the web gets none by design, and
only step 3 on a device can prove them.

## 3. Play it in the real clients

The script is not a player. Before saying a fix works for viewers:

- Web (undeployed code: `NEXT_DIST_DIR=.next-check-x API_ORIGIN=<local api> npx next dev -p <port>`
  in `web/`): open the title in Chrome, pick that server in Settings, Server, and read
  `video.currentTime` twice, 5 s apart, plus `videoWidth` and the chosen audio track.
  A test play is recorded in analytics: give its time in the report.
- APK: `adb devices -l`, start the title on phone or TV, pick that server, then
  read `adb logcat -d -s Chitram`. No device listed: write `APK device: unverified`.
- Later, look for the title's `playback-report` lines in the VM's pm2 logs.

## 4. Fix

Follow `AGENTS.md` and `CLAUDE.md`: failing test first, never drop audio or language
information, never bypass a challenge page, captcha, token or DRM (verdict BLOCKED).
Then run step 1 again on all three surfaces. Do not enable a provider or deploy
without the user's OK.

## Report

Every cell is filled. `unverified: <reason>` is a valid cell; an empty one is not.

| Provider | VM | Web | APK | Real play (web / device) | Audio | Verdict |
|---|---|---|---|---|---|---|
| hubcloud | PLAYS direct | PLAYS proxy | PLAYS direct | played 5 s / unverified: no device | Telugu | WORKS |

Verdicts: WORKS, FIXED (failed before, plays now), BLOCKED (by what), DEAD (evidence).
