# Chitram provider configuration in Supabase — 7 December 2026

The owner explicitly chose the existing OTT Supabase project with **separate Chitram tables**. The authenticated CLI identified the project as `Prep Tracker and Chitram` (ref `wvdqcfkzdsdyzzgankzb`). Earlier SQLite-only notes predate this change.

## Data flow

`Supabase config → VM SQLite cache → merged /api/resolve-config → web/APK`

`published candidate → exact-title/protocol verification → local verified heal/outbox → Supabase current + history`

The Supabase `chitram_provider_config` row contains versioned public provider configuration and verified findings; `chitram_provider_config_history` retains each successful publication. Existing OTT, prep and user/account tables were not modified. SQLite schema5 adds `provider_heal_state` for fast local reads, restart restoration and a durable cloud outbox. Existing JSON heals import once and remain a rollback mirror. No stream URLs, browser cookies, bearer/session credentials or fresh VidBolt tokens enter these configuration records. The server-only service key exists only in the VM's mode600 `.env`.

The API's registry list and individual provider lookup both honor database `enabled` values. An explicit local user disable still wins. Providers consume their existing typed configuration at resolve time. An address update cannot install a new extractor executable or remove exact-title checks. Previously unsupported player protocols still require code.

## Freshness and failure paths

- Config version7, application TTL300s, cloud poll60s, HTTP config cache300s. Updates are eventual, not instantaneous; offline clients retain last-good configuration. The APK receives config at its next due read/refresh rather than contacting Supabase with a privileged credential.
- Only actual links published by `multimovies.wtf` can initiate automatic catalog moves. Normal exact-title proof precedes adoption. Six-hour verified site-heal expiry is retained; the database record preserves its verification time and publisher/title/previous-address evidence.
- Compare-and-swap publication prevents a stale writer from overwriting a newer revision. Conflict/network failure retains the outbox and schedules retry. Rebase preserves cloud-only siblings and newer local findings, including changes arriving during a pending HTTP call.
- Local apply occurs before advancing the synced checkpoint. Startup read/write failures cannot stop API boot. Cached lower-version documents cannot undo newer shipped endpoints. Cloud-only operator changes invalidate a heal made against the old field.
- Automatic key/path/host heals share the same persistence path. Their existing verification gates and deliberate client exposure rules remain intact. This does not invent domain discovery for every provider.
- Docker Compose now mounts persistent `chitram-data` at `/app/data`; the image creates that directory with app ownership. The live VM uses PM2, not Docker.

## Live evidence

- Applied additive Supabase migration `migrations/20261207_chitram_provider_config.sql`.
- Both Chitram tables have RLS enabled. Real anonymous REST reads returned401 for both. Service REST read succeeded. An actual stale-revision RPC returned0 without applying a change.
- Supabase revision2 records `previous=https://m1.multimovies.courses`, `publisher=https://multimovies.wtf/`, TMDB1709391. The actual VM reader started at the old address, followed the published destination, proved Hanuman Ansh, and returned all7catalog player entries.
- Current row: version7, ttl300, site `https://m1.multimovies.bar`, HubCloud enabled. The VM's outbox was empty after sync.
- Actual live VM HubCloud API:1row,1080p,12audio renditions,3video rungs, languages Hindi/Tamil/Telugu/Kannada/Gujarati/Malayalam, no providerError. This proves resolution/master metadata, not decoder playback on every device.
- Restarted child configuration reader restored version7/site/HubCloud from persisted state. API health passed. All19non-target PM2 process IDs/PIDs/start times were unchanged.
- Deployed34selected provider/config files plus the Dockerfile ownership fix (35file hashes verified against this checkout) to `/root/tmdb-embed-api`, with source/env/heal backups under `/root/tmdb-embed-api-backups/supabase-20261207-175922/`. Deployment verification caught and corrected a newline-formatting error in `.env`; only the Chitram process was restarted. Credentials and the preexisting environment entries were preserved.
- Website deployment: `chtrm-bxr1lji78-shettysais-projects.vercel.app`, with manual alias `chtrm2.vercel.app` updated. Both public `/resolve-config.json` and `/api/resolve-config` were read back as version7/ttl300/current site. The initial unscoped deployment was rejected; explicit project scope succeeded.

## Verification

- Full API suite:1106passed; new packaging guard also passed separately. Real Docker runtime build succeeded. Two containers using the same owned test volume verified app-user write ownership and SQLite persistence after container recreation; the temporary test volume was removed.
- Full website suite:1350passed across138files. ESLint:0errors,2existing hook-dependency warnings.
- Full native suite:887tests,878passed,9explicit skips,0failures/errors. Installer/artwork checks:19passed.
- Signed universal APK1.2.78/code91 rebuilt with config version7 and five-minute default TTL. Not installed in this follow-up; no connected device. Its physical TV playback and the TV's earlier incorrect clock remain unverified.
- Independent review converged with no remaining high-priority finding after tests for manual cloud edits, storage failures, crash ordering and concurrent sibling preservation.
- No commits or pushes.

Logs (sanitized summaries): `/private/tmp/chitram-cloud-api-final.log`, `chitram-cloud-web-all.log`, `chitram-cloud-apk-final.log`, `chitram-cloud-live-verification.log`, `chitram-cloud-public-evidence.log`, `chitram-cloud-db-current.json`. Full temporary service-key material is removed after deployment, never committed.

All-provider follow-up: [effective live snapshot and capability audit](2026-12-07-all-provider-persistence.md). The added runtime table records all24provider states separately from the authoritative configuration and verified-heal documents.
