# All-provider persistence and live configuration — 7 December 2026

## What was already shared

All backend host adopts and public key/path heals pass through `utils/upstreamBase.save()` and its SQLite/JSON/Supabase outbox. This is not specific to MultiMovies. Tests now explicitly exercise a CastleTV host adopt, Vidrock/OneTouchTV public cryptographic settings, a Vidrift path change, a MultiMovies catalog move, field invalidation and cloud restore together; sibling records survive and a cloud restore does not enqueue itself again.

## Gap corrected

Supabase's authoritative config and verified-heal documents deliberately stay separate so manual configuration can invalidate a heal made against the old setting. They did not provide a single **effective applied** view or include every registered provider's enabled state. Nine disabled legacy providers have no typed resolver-config section.

Added `chitram_provider_runtime`, a separate observed record containing the actual client-visible `/api/resolve-config` snapshot, all registered providers/enabled flags, implemented healing capabilities and observation time. This record is not fed back into operator configuration: flattening a temporary heal into the base would destroy correct invalidation/expiry semantics. Existing primary config/heal/history tables continue to control provider configuration.

`lib/selfheal/cloudConfig.js` captures the runtime view only after configuration applies and its durable checkpoint is saved. A failed runtime observation is retried without republishing a successful config change. A heal arriving during runtime collection remains queued for the next sync. The observer makes no provider/source requests, does not load provider modules, and does not collect raw environment configuration, account details or stream/session credentials.

Migration: `migrations/20261207_chitram_provider_runtime.sql`. The service-only RPC checks the current configuration revision and locks that row while recording the corresponding observation. RLS is enabled; anon/authenticated reads and public function execution are revoked. The row refreshes with the existing minute cloud cadence; it can be stale during an outage and its timestamp makes that visible.

## Capability audit

These are implemented backend contracts, not a claim that every upstream is healthy or every future protocol change can be repaired automatically.

| Providers | Existing automatic repair contract |
| --- | --- |
| CastleTV, Mapple, ShowsSt, VaPlayer | Host discovery/verification; Mapple remains excluded from the proactive canary |
| MultiMovies/VidBolt, Vidrift | Host and published player-path verification |
| OneTouchTV, Vidrock | Host and verified public-key extraction |
| MultiMovies catalog (`mmhub`) | Publisher-proven site move plus exact-title proof |
| Insertunit, VIDOUT, HubCloud, Cineverse, GD mirror, Nexus | Central configuration and existing catalog/stream protocols; no generic unknown-domain adoption |
| NetMirror | Central configuration plus existing bootstrap/session recovery; session credentials are not shared in these config records |
| Nine disabled legacy providers | Recorded as disabled; no new healing capability or activation invented |

Device-local host preference caches remain local. The global verified-heal store described here is the server's verified repair pipeline; this change does not blindly publish unverified device reports.

## Live evidence

- Deployed only `lib/selfheal/cloudConfig.js` and new `runtimeSnapshot.js`; one target-only PM2 restart, API health passed, all19other process IDs/PIDs/start times unchanged.
- Backup: `/root/tmdb-embed-api-backups/runtime-snapshot-20261207-181721/original`.
- Supabase runtime revision3 was compared directly with the live VM's `/api/resolve-config` and `/api/providers`: deep equality passed for the full effective configuration and all24provider names/enabled flags.
-24providers:15enabled,9disabled. Effective Vidrift hosts are `https://embed.vidrift.in`, then `https://embed.vidrift.net`, correctly reflecting the existing verified host over the base configuration order.
- Automatic backend host contracts:8providers; public-key contracts:2; player-path contracts:2. Unknown/unsupported providers explicitly receive no declared auto-heal mode.
- Full API suite1112passed; focused persistence/observer tests16passed. Independent read-only review found no remaining high-priority issues.
- No source sweeping, provider activation, APK change, website rebuild, commit or push in this follow-up. Existing web/APK clients continue reading the same merged config endpoint.

Evidence: `/private/tmp/chitram-all-provider-api.log`, `chitram-all-provider-focused.log`, `chitram-all-provider-live-match.log`, `chitram-provider-runtime-deploy.log`, `chitram-all-provider-db-proof.json`.
