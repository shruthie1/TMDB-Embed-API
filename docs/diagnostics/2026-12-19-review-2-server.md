# 2026-12-19 server changes: second correctness review

Read-only. Working tree against HEAD 08cc874. No code changed, no git writes, no VM, no upstream requests.
Rung per item: `repro` = local node script run on this tree; `static` = code reading only.

## Baseline

- `node --test test/*.test.js`: tests 1275, pass 1275, fail 0, duration 163.4 s. The first review had 1227, and the last known count was 1254.
- Migration v5 to v7 (repro). A SQLite file at user_version 5, built from MIGRATIONS[0..4] with one `viewer refuted=1` evidence row, opened at v7. The old refutation is now reported as `refuted` only, and `positive` stays empty.
- The VM's v5 statement (scratchpad/vmcopy/utils/store.js, sha256 1ca8aeb1... matches scratchpad/vm.sha from 13:26 today) is byte-identical to this tree's v5 (`provider_heal_state`). The VM upgrade path is safe.
- Non-negotiables. `masterMatchesTitle` is defined at providers/netmirror.js:658 and called at :979. The netmirror diff has no newtv change. No refutation clears a label.

## First-review findings: status

| # | Status | Evidence |
|---|---|---|
| 1 langOk:false strips label | Fixed | ingest.js:88-94 stores positive only. apiServer.js:395-400 does the same. store.js:853-868 makes `refuted` informational. mp4AudioProbe.js:136-145 never nulls a label. A new hole exists: see N1. |
| 2 heal offers unbounded / SSRF | Mostly fixed | titlePage.js:122 caps at 5 per provider with a 6 h TTL. :184 calls `publicBase`. :229 adds a DNS public-address check. The offer slots are at vidrift.js:72-77 and vidbolt.js:176-179. Not done: requiring 2+ reporters. See N4. |
| 3 HubCloud relay 429 parks provider | Fixed | hubcloud.js:136-142. Only the configured origin sets `throttleScope:'provider'`. |
| 4 store growth | Partly fixed | Provider and heal names are allowlisted (ingest.js:121). event_seen, hints and device stats are capped (store.js:564-600). Play events are still unbounded: see N2. |
| 5 drift quarantine | Fixed | ledger.js:38 and :112 mean drift never counts. A drift-fail releases a quarantine (:154). A new hole exists: see N3. |
| 6 lateRows growth | Fixed | multimovies.js:215-228: prune on write, max 500 titles. languagesLater extras are capped at 5000. |
| 7 config change blanks answer | Fixed | changedProviderRows.js:19-23 matches exact ids, and apiServer.js:1456-1464 no longer blanks the answer. Low residue: see N7. |
| 8 NetMirror ENOTFOUND 6 h | Fixed | netmirror.js:281-289. The 6 h mark applies only on `nxdomain`. Other errors get a 60 s skip. |
| 9 GD directory host | Partly fixed | linkedResolver.js now logs an unlisted host once. Its rows are still skipped. Matching narrowed from `*.iqsmartgames.com` to 2 exact hosts (`streams.iqsmartgames.com`, `streams.theneozen.com`). Unverified upstream. |

## New findings, most severe first

### N1. HIGH: one anonymous play event can strip an inherited Telugu label (non-negotiable 1)
- Code: lib/events/ingest.js:88-94 stores every `heardLangs` entry, up to 8, as positive `manifest` evidence. mp4AudioProbe.js:140-143 names an untagged track only when exactly one positive language is missing.
- Repro: provider evidence says Telugu, and the file's single track is untagged. Then one event arrives: `{kind:'play', ok:true, identity:<id>, heardLangs:['Hindi']}`.
  - Before: positive is `['telugu']` and the track becomes Telugu.
  - After: positive is `['telugu','hindi']` and the track language is `null`.
  - The row is permanent (no prune) and applies to every user. The same applies to castle via castleDemux.js:184.
- Fix: never store `heardLangs` from the open endpoint as positive evidence. Keep only `langOk:true` for `wantLang`. In `applyEvidence`, prefer the Telugu or `wantLang` positive when several are missing, rather than skipping.

### N2. HIGH: play events grow source_stats and audio_evidence without bound
- Code: ingest.js:72-95. There is no provider allowlist for `play`. tmdb (1..1e9), provider and identity are all arbitrary. store.js has no prune for either table.
- Repro: 1000 junk play events wrote 1000 `source_stats` rows and 8000 `audio_evidence` rows. That is 9 permanent rows per event.
- Scale: the limit is 120 req/min × 50 events, which gives about 54,000 rows/min per IP. A forged `x-vercel-id` header raises the limit to 600/min (apiServer.js:384-387), which gives about 270,000 rows/min.
- Fix:
  - Allowlist `play.provider` the same way as `provider` and `heal` events.
  - Cap or age-prune `audio_evidence` rows with `detail.by='device'`, and `source_stats`.
  - Add a per-IP daily event cap.

### N3. MEDIUM: a quarantined provider that returns rows plus `upstreamError` stays quarantined indefinitely
- Code: canary.js:119 makes this result `rule:'partial'`. canary.js:237-239 then writes no ledger entry, so only `recordOk` (a full pass) or a drift-fail can release it.
- Repro: MultiMovies was quarantined after 6 host fails. Then it ran 5 canary ticks, 25 h apart, each returning Telugu rows with `upstreamError`. Its state after the 5th tick was still `quarantined`.
- MultiMovies answers partial often, because VidBolt servers go unheard. So a Telugu provider stays out of the fan-out while it works.
- Fix: in the partial branch, release a quarantine (`L.recordOk(name,'canary-partial')`) when the canary got rows.

### N4. MEDIUM: one anonymous offer can still become an adopted host
- Code: titlePage.js:202 accepts a single report. Adoption proof (registry.js:114-139, vidrift.js:85-110) is content that the candidate itself serves.
- Attack: an attacker serves vidrift-shaped `embedMeta` for 579974 and an `#EXTM3U` master. That origin passes validation on the next real heal run, and the result persists in `provider_heal_state`. Every user's vidrift rows then come from the attacker.
- The validation GETs use `redirect:'follow'` (vidrift.js:58) and fetch a page-supplied `masterUrl` without `publicBase`. The DNS check in `takePublicOffers` does not cover redirects, and it does not pin the address.
- Fix: require offers from 2 or more distinct IPs within the TTL. Use `fetchPublic` (redirect as data, pinned DNS) for offer validation.

### N5. MEDIUM: device provider events can push any real provider down the ranking
- Code: ingest.js:128-129 has no per-IP dedupe, unlike play fails (:60-70). lib/mmhub/ranking.js:61-71 `deviceScore` reaches -0.5 after 10 samples.
- Effect: 10 `{kind:'provider',provider:'multimovies',outcome:'error'}` events rank MultiMovies Telugu rows below the other Telugu rows for everyone. The ordering stays inside the language group, so no rows are lost.
- Fix: count at most 1 outcome per IP, per provider, per hour (as `failCounts` does). Or weight `deviceScore` by distinct reporters.

### N6. LOW: a v5 file whose v5 is not `provider_heal_state` silently drops to the JSON store
- Code: store.js:239-250 runs the migrations and commits user_version 7, then the `prepare` call on `provider_heal_state` throws. openStore (:683-694) then falls back to an empty JSON file.
- Repro: a file built with a different v5 logged `FALLING BACK to JSON ... (no such table: provider_heal_state)`.
- The VM is not affected (v5 is identical; see Baseline). A deploy health check would still pass, and all SQLite learning would be invisible.
- Fix: repeat `create table if not exists provider_heal_state` in v6. Or fail the boot when the store warning names a missing table.

### N7. LOW: smaller issues
- Showbox row names. Showbox emits `provider:'Febbox Direct'` (Showbox.js:2062), and the registry name is `showbox`. Exact matching in changedProviderRows therefore never drops changed Showbox rows. This is not Telugu-relevant.
- HubCloud relay 429. A relay 429 still ends the source loop (hubcloud.js:178, `break`/throw on any 429), so later sources on other hosts are never tried. Fix: `continue` when `throttleScope` is not `'provider'`.
- runtime-deps.js:63 builds the require graph from the working tree. deploy-vm.sh ships HEAD.
  - The tree now holds 14 untracked required files (repro, `--check-head`), so a deploy of a clean, valid HEAD is refused.
  - The guard misses a HEAD-only require when the tree has since dropped it.
  - Fix: build the graph from `git show HEAD:<file>`.
- Watchdog FAILS counter. tmdb-watchdog.sh:116-119 keeps counting while the app is `stopped` (:140-143). After a long deliberate stop and a `pm2 start`, the first failed check during boot restarts the app at once. Fix: reset FAILS in the `stopped` branch.

## Checked, no new finding
rateLimit.js (bounded keys, key is `req.ip`). schema.js bounds. events route 413 check. ETag/304 in routes/resolveConfig.js. nexus `throttleScope`. `throttleSeconds` (only provider scope, capped at 86,400 s). dohResolver NXDOMAIN map (DOH_HOSTS only). vidrift BigBang (adds a row, never drops a language). uptime-monitor.yml (posts only on state change, cache restore-keys). Deploy rollback with a v7 DB on the old code (the loop no-ops when v > length; extra tables are harmless). event_seen cap cost: 1000 adds including one cap check at 201k rows took 85 ms (repro).

## Not verified
- Upstream behaviour for N4 and finding 9. No upstream requests were allowed.
- Whether Cloudflare sits in front of nginx, which would put every client in one rate bucket.
- `discoveredAudio` content on a device for N1's honest-device case. The APK filters `knownLanguage`, so N1 is mainly the abuse path.
- Side effect: one `node -e` call that read `lib/mmhub/page.liveCfg()` opened the local `data/learning.sqlite`. It reported v7 already, and nothing was written on purpose.
