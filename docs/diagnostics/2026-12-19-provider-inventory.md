# Provider inventory and prod health, 2026-12-19

Read-only. Health read at 2026-12-19T09:28:31Z. VM logs read 09:28 to 09:40Z.
Other agents were editing server and android files during the read.

Prod runs older code than this repo. Process start 2026-12-14T15:48:53Z
(pm2 `pm_uptime`). On the VM, `providers/registry.js` and `lib/mmhub/canary.js`
are dated 2026-12-07, `providers/showsst.js` 2026-11-24 (md5 differs from local).
Prod `/api/health` has no `throttles` field, which local `apiServer.js:213` adds.
Health shows old behaviour, not today's local fixes.

## 1. How many providers

`providers/registry.js` `providerFunctionMap` registers 24. Prod
`/api/providers` lists the same 24.

| Group | Count | Names |
|---|---|---|
| Standalone | 16 | showbox, 4khdhub, vixsrc, videasy, vidlink, dahmermovies, streamflix, vaplayer, castletv, hdghartv, netmirror, onetouchtv, zxcstreams, showsst, mapple, vidrock |
| MultiMovies family | 8 | multimovies (VidBolt), vidrift, vidout, insertunit, gdmirror, cineverse, nexus, hubcloud |

VidBolt has 6 internal servers, not providers: orion, callisto, luna, vega,
quantum, quasar (`providers/multimovies.js:79`).

Enabled on prod: 15 (7 standalone + 8 MultiMovies). Disabled: 9 (showbox,
4khdhub, vixsrc, videasy, vidlink, dahmermovies, streamflix, hdghartv, zxcstreams).

## 2. Working now on prod (15 enabled)

All 13 breakers in health are closed. `trips` is a lifetime count from SQLite.
"Calls" = `provider X returned N streams` lines, 12-18 / 12-19 to 09:28Z.

| Provider | Verdict | Evidence |
|---|---|---|
| castletv | working | misses 0; 5/6, 1/9 nonzero; logs "has Telugu" 9x today |
| vidrock | working | misses 0; 5/6, 6/8 |
| multimovies (VidBolt) | working, partial | 2/2, 6/6; server degraded "partial RRR", lastOk 08:42 (46 min), Telugu 0 |
| vidout | working | 4/4, 7/7; canary ok 04:58; health `state:down` errStreak 3 is stale (lastObserved 12-17); Telugu 1 |
| insertunit | working | misses 0, trips 0; 4/6, 3/9 |
| onetouchtv | degraded | misses 1, trips 49; 3/5, 1/7 |
| vidrift | degraded | 3/6, 0/9; lastOk 12-17 13:35 (44 h); canary "rows=0 on every canary title" |
| showsst | degraded | 0/6, 0/9; one canary pass 04:08 today. See section 3 |
| netmirror | down | misses 5, trips 62; "netflix: fetch failed" 7x, breaker tripped 7x today |
| nexus | down | misses 4, trips 115; lastOk null, errStreak 26; 0/5, 0/5 |
| hubcloud | down | misses 4; lastOk 12-15 14:40 (3.8 d), "HTTP 404" errStreak 30; 0/6, 0/5 |
| gdmirror | down | lastOk 12-17 15:37 (42 h), "IMDb identity not verified"; 0/6, 0/7 |
| cineverse | down | 0/6, 0/7; health says ok (lastOk 08:42, rows 1) but canary "segment short 721b" |
| mapple | no server data | canary "skip mapple (excluded)"; never invoked server-side in 7 days |
| vaplayer | no server data | canary 28/28 fail "no apiToken on the player page" (apk-only) |

Count: 5 working, 3 degraded, 5 down, 2 no server data.

Telugu carriers: castletv and vidout work now. netmirror, gdmirror and hubcloud
carry Telugu (teluguCount 1 or Telugu rows) but are down.

Health quirk: `multimovies.servers` has duplicate keys by case ("gd mirror" and
"GD mirror", "cineverse" and "Cineverse", "nexus" and "Nexus"). Lowercase keys
are canary results; capitalised keys are request observations. insertunit has no
server entry.

## 3. ShowsSt

Prod host is `https://q.vidgold.vip` (player vidqueen.st), with
`m.vidgold.vip` second. The static file still lists api.vidqueen.st; the move
comes from `data/resolve-config.remote.json`. The 2026-11-27 doc found this
host after api.vidqueen.st and api.vidmario.net returned HTTP 410.

Per log day (file `__12-DD` covers day DD-1):

| Day | fetches | streams | "No source url" | canary fail | rediscover |
|---|---|---|---|---|---|
| 12-12 | 20 | 3 | 17 | 4 | 0 |
| 12-13 | 8 | 1 | 7 | 3 | 0 |
| 12-14 | 12 | 0 | 12 | 4 | 0 |
| 12-15 | 21 | 1 | 20 | 4 | 0 |
| 12-16 | 40 | 0 | 39 | 4 | 5 |
| 12-17 | 21 | 0 | 21 | 4 | 4 |
| 12-18 | 10 | 0 | 10 | 4 | 4 |
| 12-19 to 09:28 | 10 | 1 | 9 | 0 (1 pass) | 0 |

Command: `tr '\r' '\n' < F | grep -ai showsst`, then `grep -c` per pattern.

- Successes: 6 in 7 days, all 1 HLS row `lang=und` (NGCloud, TCloud, Mega Knight).
  Last: 2026-12-19T04:08:57Z, canary on 27205 (Inception).
- First failure in retained logs: 12-12 (logs before that are rotated).
  Most recent: 2026-12-19 today, live log, 9 "No source url".
- 135 "No source url" lines: the host answers HTTP 200 with `source: null`.
- Transport failures are few: 6 timeouts, 4 "exceeded 20000ms deadline",
  all on 12-16.
- Breaker: no showsst trip logged 12-12 to 12-19. `consecutiveMisses` is 0
  because `notListed` empties do not count (local `showsst.js:239`). `trips: 13` is lifetime.
- Self-heal runs: "failed 5x..17x in a row on q.vidgold.vip - rediscovering",
  13 times from 12-16 14:18 to 12-18 21:58. Each ends "no candidate host found".
  Canary labels it `kind=drift rule=empty` every 6 h.

Verdict: upstream gate, not dead. The host is reachable, answers 200, and
serves the same title (27205) that it refused for days. The parser reads a
null `source`, so it is not drift. No host move. The 11-27 and 12-07 docs
show the API returns `source: null` without full browser headers and on
some IPs, and the embed uses Turnstile. A datacenter-IP or Turnstile gate fits.
Rediscovery cannot fix this, so its 13 runs are wasted work.

## Not verified

- No live upstream request was made. The gate cause (IP, Turnstile, headers) is inferred from docs and logs.
- mapple and vaplayer health: the server does not run them.
- Log history before 2026-12-12 is rotated away.
