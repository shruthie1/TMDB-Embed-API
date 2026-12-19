# Play counts and the admin Plays page (2026-12-19)

## Design

- A play is one playback session. Both players report per source: ok once per stream, fail per abandoned source (web `Player.jsx` reportPlayback call sites, APK `PlayerVm.report`). The server folds reports into sessions (`lib/plays/counter.js`):
  - first report: ok +1, or fail +1 (provisional);
  - later fail: the one fail moves to the newest source;
  - later ok: the fail is taken back, ok +1 on the source that played;
  - anything after an ok: ignored.
- Session key: the web `playId` (new, random per title/episode opened) + title. Without one: IP + client + title, in memory, 30 min sliding. Nothing about the viewer is stored.
- Client: `/api/events` is apk. `/api/playback-report` is web when the body has `client:"web"` or a `mediaUrl` key (every web build sends it), else apk (`legacyBody` never sends it).
- APK fallback dedupe without a Kotlin change: the APK falls back to `/api/playback-report` only after a 404. The legacy body copies tmdb, s, e, provider, ok, startupMs, waitMs and stallMs verbatim. Both routes compute a fingerprint from those fields and mark it in `event_seen` (7 days). The second route does not count.
- Storage: SQLite migration v10, tables `play_day` and `play_title`. 30-day prune runs in the hourly metrics prune. Cap: 200000 rows.
- Titles: TMDB `getDetails` runs at admin read time. Max 4 calls at once, 3 s budget per read. Results are cached in `play_title` (ok 30 d, 404 7 d, error 1 h).
- Admin: `GET /api/admin/plays?range=24h|7d|30d` and `web/app/admin/plays`. Telugu share is the hero figure.
- Backup: `lib/plays/backup.js` runs hourly and pushes once a day: the top 100 titles of yesterday (UTC) go to `chitram_play_daily`. It also deletes rows older than 90 days. If credentials or the table are missing, it logs once and does nothing.

## Row and byte estimates (measured on synthetic load)

Script: scratchpad `measure.js`. 30 days, 3000-title Zipf, 8 providers, 60% apk, 3 app versions.

| sessions/day | play_day rows (30 d) | rows/day | table + indexes |
|---|---|---|---|
| 200 | 5952 | 198 | 0.83 MB |
| 1000 | 29053 | 968 | 4.0 MB |
| 5000 | 36900 | 1230 | 5.4 MB |

- About 140 bytes per row. At low volume, each session is about one row, because the key includes episode and provider. The 200000-row cap bounds the table at about 28 MB.
- Supabase: 100 rows a day. JSON payload is 17.9 to 20.8 KB a day. One row is 136 bytes in Postgres (`pg_column_size`, PGlite 0.2), so 90 days is about 9000 rows, about 1.2 MB plus the index.

## Verification

- `node --test test/*.test.js`: 1397 pass, 0 fail. Baseline before this change: 1366, 2 failing. The other session has since fixed both.
- `cd web && npx vitest run`: 157 files, 1462 pass.
- Live run, local throwaway API on 127.0.0.1:8811 with a temp store. Web fail then ok in one session gave 1 ok and 0 fails. An APK event plus its legacy copy gave 1 play. A request without a session got a 401. Titles came from real TMDB: Ala Vaikunthapurramuloo 2020 and Venom: The Last Dance 2024.
- Supabase SQL ran in PGlite (Postgres WASM) twice, the second time to check it is idempotent. The upsert works and bad rows fail the check constraints.

## Unverified

- Browser render of `/admin/plays`: only checked in jsdom (vitest).
- Real VM volume: no VM access. The estimates above are synthetic.
- Supabase: the migration is not applied and the job has not run against it. PGlite has no Supabase roles or RLS behaviour beyond the plain grants.
- Limits:
  - Two viewers on one NAT watching the same title within 30 min count as one APK play, because the APK has no playId.
  - Old web bundles behind the Vercel egress share IP sessions until they reload.
  - A restart forgets open sessions.
