# Uptime and recovery audit, 2026-12-19

Read-only. Measured 2026-12-19 08:04 to 08:06 UTC on VM1 (187.127.137.163) and from the laptop. Nothing changed on the VM.

## Verdict

The API recovers from a crash, an exit and a memory blow-up. It also starts after a reboot. It does not recover from a hang, and nobody is told when it is down. The website keeps browsing when the API is down, but playback needs the API for every provider except OneTouchTV.

AGENTS.md is wrong on one point: `tmdb-embed-api` IS in the PM2 dump, and it came back by itself after the 2026-10-17 reboot.

## 1. VM1 process

| Check | Measured | Command |
|---|---|---|
| Status | online, pid 3713305, up 404170 s (4.7 days, since 2026-12-14 15:48:53 UTC) | `pm2 jlist` |
| restart_time | 59, unstable_restarts 0 | `pm2 jlist` |
| Memory now | RSS 256 MB, heap used 69 MB, limit 524288000 (500 MB) | `/api/health`, `pm2 jlist` |
| kill_timeout (live) | 10000 ms. SHUTDOWN_GRACE_MS not in `.env`, so code default 8000 ms applies | `pm2 jlist`, `grep -c ^SHUTDOWN_GRACE_MS= .env` = 0 |
| VM | up 62 days 15 h, last boot 2026-10-17 16:48. RAM 7940 MB, 3850 MB available. Swap 0. Disk 82 GB free of 96 GB (15%) | `uptime`, `free -m`, `df -h`, `last -x reboot` |
| Kernel OOM kills since 2026-11-01 | 0 | `journalctl -k \| grep -ciE "out of memory\|oom-kill"` |
| PM2 apps on VM | 20 (19 fleet/other + this one) | `pm2 jlist` |

### Why it restarts

From `/root/.pm2/pm2.log` (starts 2026-03-27):

- 113 stops of `tmdb-embed-api` since 2026-10-03. All exit code 0 (112 SIGINT, 1 SIGHUP at the 2026-10-17 reboot). No crash exits.
- 32 are memory-limit restarts (`[PM2][WORKER] Process 12 restarted because it exceeds --max-memory-restart`). Per day: 11-14 1, 11-17 1, 11-19 1, 11-20 6, 11-21 1, 12-09 2, 12-10 3, 12-11 6, 12-12 2, 12-13 6, 12-14 3.
- The other 81 match deploys (`scripts/deploy-vm.sh` runs `pm2 stop` then `pm2 restart`). Bursts: 2026-11-24 23 stops, 2026-11-20 24 stops.
- The last memory restart was 2026-12-14 15:48:53 at current_memory=891781120 (850 MB). Others that day: 678 MB, 597 MB. None in the 4.7 days since.
- Error logs 2026-12-12 to 2026-12-19: 0 `uncaught`/`unhandled`, 0 `heap out of memory`, 0 `EADDRINUSE`.

Not verified: why `restart_time` is 59 when the log shows 108 stops after the reboot. Not verified: whether the 850 MB reading includes child processes (ffmpeg). The heap was 69 MB at audit time, so most RSS is outside the JS heap.

### Start after reboot

- `pm2-root.service`: enabled and active, `ExecStart=pm2 resurrect`.
- `/root/.pm2/dump.pm2` (2026-11-04 19:06): 19 apps, includes `tmdb-embed-api` with script `/root/tmdb-embed-api/apiServer.js`, max_memory_restart 524288000, autorestart true. Only `pm2-logrotate` is live but not in the dump.
- Proof: pm2.log line 37197 `2026-10-17T16:48:44 New PM2 Daemon started`, line 37236 `App [tmdb-embed-api:12] starting`, line 37238 `online`.
- Gap: the dump entry has no `kill_timeout` key. After a resurrect the app gets PM2's default 1600 ms, which cuts the 8000 ms drain short. Any future `pm2 save` by the fleet keeps this app only if it is still registered at that moment.

### Hang detection

None. Crontab has only `pm2-log-trim.sh` (hourly, trims files over 200 MB). No systemd timer, cron or PM2 option probes `/api/health`. nginx has no health check (`proxy_read_timeout 120s`). A stuck event loop keeps the PID alive, so PM2 never restarts it.

`/api/health` is a good liveness probe: it answers from the event loop and returned `200` in 0.0036 s locally. It returns `ok: true` even with `openBreakers: ["netmirror"]`, so it does not report provider health.

### Logs

- pm2-logrotate: daily at 00:00, retain 7, max_size 10M, compress true. No `.gz` files exist (`ls /root/.pm2/logs/*.gz \| wc -l` = 0), so compress is not taking effect. Logs dir: 712 MB for all apps.
- This app: 7 rotated files each for out and error, 2026-12-13 to 2026-12-19. Out logs 213 KB to 1.35 MB per day. A rotated file named `__2026-12-17` holds 2026-12-16.

### TLS and proxy

- Cert for `tmdb-187-127-137-163.sslip.io`: notAfter 2027-03-02 23:02:42 GMT, issuer Let's Encrypt YE2 (`openssl s_client`, one call). Same date on disk.
- `certbot.timer` enabled, last run 2026-12-19 07:39, next 14:08. For this cert: "not yet due for renewal". Renewal starts about 2027-01-31.
- The same certbot run fails 17 fleet certs (`*.paidgirl.site`, all expired Aug to Sep 2026). certbot exits non-zero every run, so its exit code cannot be used as an alert for this cert.
- nginx: active, enabled, config test passes. 443 proxies to `127.0.0.1:8787`, `proxy_buffering off`, read/send timeout 120 s. Port 80 redirects to https.

## 2. DNS: `[doh] iosmirror.cc failed`

Code: `utils/dohResolver.js:66` (`dohLookup`). Used only for NetMirror mirror hosts through `providers/netmirror.js:67` (undici Agent). On DoH failure it falls back to `dns.lookup`.

The fallback runs, but it cannot help. `iosmirror.cc` does not exist:

- `dig iosmirror.cc A @127.0.0.53`: `status: NXDOMAIN`. `getent hosts iosmirror.cc`: empty.
- The out logs show the follow-on error: `[NetMirror] mirror https://iosmirror.cc failed: ENOTFOUND`.
- The other mirrors resolve: net27.cc and netfree.cc through DoH, net79.cc through system DNS. netfree.cc then fails with `ECONNRESET` or `UNABLE_TO_GET_ISSUER_CERT_LOCALLY`. net79.cc sometimes times out.

Counts per log day (`tr '\r' '\n' < FILE | grep -a -c ...`):

| Log day | `[doh] iosmirror.cc failed` | `netmirror fetch error: ... fetch failed` | `mirror iosmirror.cc failed: ENOTFOUND` |
|---|---|---|---|
| 12-12 | 5 | 17 | n/a |
| 12-13 | 3 | 3 | n/a |
| 12-14 | 3 | 7 | n/a |
| 12-15 | 13 | 25 | 13 |
| 12-16 | 26 | 31 | 26 |
| 12-17 | 9 | 11 | 9 |
| 12-18 | 1 | 0 | 1 |
| 12-19 to 08:00 | 4 | 4 | 4 |

The defaults list is `DEFAULT_API_MIRRORS` at `providers/netmirror.js:214`. iosmirror.cc in it costs one failed DoH call (up to 8 s timeout) plus one ENOTFOUND per walk. This is a provider-health issue. It does not affect API uptime.

Not verified: why net27.cc, which resolves, does not end the walk. No `mirror net27.cc failed` line appears, so it likely returns no usable answer without throwing.

## 3. Website

- Next.js 14.2.15 on Vercel, project `chtrm`. Public alias `chtrm2.vercel.app` is set by hand after each deploy. One Vercel cron: `/api/cron/provider-repair` at 00:07 daily.
- Catalogue (`/api/title`, `/api/rows`, `/api/search` and others) are Next routes. They do not use `API_ORIGIN`, so home, search and title pages work when the VM is down.
- Playback paths are rewrites to `API_ORIGIN` (`web/next.config.mjs:20`): `/api/streams`, `/m3u8-proxy`, `/ts-proxy`, `/hybrid`, `/cast`, `/api/resolve-config` (the Android app config) and more.
- `/api/streams` (`web/lib/backend.js:148`): timeout 120 s, retried on network error, 5xx and 429 after 0.8 s and 2.5 s. Not retried on its own timeout. Answers are cached on the device (memory and localStorage): complete 30 min, partial 5 min. A partial answer triggers one `?full=1` call with a 60 s timeout.
- Catalogue JSON (`web/lib/api.js:101`): 10 s timeout, one retry.
- VM down fallback: OneTouchTV resolves in the browser (`web/lib/oneTouchClient.js`, called from `web/lib/backend.js:452`). A title with cached rows still lists them, but those rows play through the VM proxy unless they are direct CDN rows. The service worker never caches `/api/streams`.
- Monitoring: none found. No uptime service, webhook or Google Chat sender in the repo (`rg -il "uptimerobot|betteruptime|healthchecks.io|statuscake|chat.googleapis|webhook"`, no hit). The only GitHub workflow is `docker-publish.yml`.

Live checks, one request each, 2026-12-19 08:05 UTC:

| URL | Status | Time |
|---|---|---|
| `https://chtrm2.vercel.app/` | 200, 23889 bytes | 0.746 s |
| `https://tmdb-187-127-137-163.sslip.io/api/health` | 200 | 0.202 s (TLS done at 0.119 s) |

## 4. Recommendations, by impact then effort

1. **Alert to Google Chat when the API is down.** Impact high, effort low. Today an outage is found only by a viewer. Use an external checker (outside VM1) that polls `https://tmdb-187-127-137-163.sslip.io/api/health` every 1 to 5 min and posts to a Chat webhook after 2 failures. Also poll `https://chtrm2.vercel.app/`. An outside checker also catches a VM, nginx or DNS outage.
2. **Restart on hang.** Impact high, effort low. Add a VM cron or systemd timer that curls `http://127.0.0.1:8787/api/health` with `--max-time 5`. After 3 failures in a row it runs `pm2 restart tmdb-embed-api --kill-timeout 10000` and posts to Chat. Touch only this app.
3. **Fix the reboot gap and correct AGENTS.md.** Impact medium, effort low. The app does start after reboot. Its dump entry lacks `kill_timeout`. Add `kill_timeout: 10000` in an ecosystem file for this app. Any `pm2 save` rewrites the fleet dump, so coordinate it with the fleet owner. Update the AGENTS.md line "NOT in pm2 save".
4. **Find the memory growth.** Impact medium, effort medium. 22 memory restarts in 2026-12-09 to 12-14, up to 850 MB, with a 69 MB heap now. Each restart drops in-flight streams and the in-process caches. Log RSS and child-process count in `/api/health` to see which request grows it.
5. **Remove iosmirror.cc from the NetMirror mirror list.** Impact low for uptime, medium for NetMirror latency. Effort low (`selfheal` config `netmirror.webMirrors` or `providers/netmirror.js:214`). The domain is NXDOMAIN.
6. **Log retention.** Impact low, effort low. 7 days is short for incident review, and 82 GB is free. Raise retain for this app's logs to 30 days and check why compress does not produce `.gz`. pm2-logrotate is shared with the fleet, so any change affects every app.
7. **Cert renewal.** Impact low now. Expiry 2027-03-02, timer active. Add an expiry check to the external monitor (alert under 14 days). certbot's exit code is useless because 17 fleet certs fail every run.
8. **Website fallback when the API is down.** Impact medium, effort medium. Show a clear "streams service is down, retrying" state from a cheap health ping before the 120 s streams timeout. Keep the OneTouchTV browser fallback.

## Not verified

- The cause of each of the 81 non-memory stops. Timing matches deploys, but there is no deploy log on the VM to confirm.
- `restart_time` 59 vs 108 logged stops since the reboot.
- Whether PM2 memory readings include ffmpeg children.
- Behaviour of net27.cc inside the mirror walk.
