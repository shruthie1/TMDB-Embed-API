# Fire TV NetMirror failure — 7 December 2026

Installed universal signed APK 1.2.77/code90 on Fire TV AFTMM/API25 using the repository device-aware installer. Installation verified embedded/installed version and requested Fire OS artwork registration repair; artwork not visually verified.

## Captured failure

Hanuman Ansh, movie TMDB 1709391. Native NetMirror resolves one row including Telugu. Its master playlist loads, but the video media playlist fails. ExoPlayer exception chain: IOException → ExecutionException → SSLHandshakeException → CertificateException → CertPathValidatorException: timestamp check failed. Automatic source refresh resolves NetMirror again, but the same CDN manifest fails again. Cache eviction occurred; repeating token resolution does not resolve the certificate timestamp problem.

ShowsST and VaPlayer also report Chain validation failed. VM is marked paused/unreachable in the captured playback; its underlying exception was not retained, so do not claim the VM pause has the same proven cause. MultiMovies independently reports HTTP403, and CastleTV has no playable title match.

Read-only device evidence: UTC date is 21 November 2026 05:51, while laptop UTC is 7 December 2026 15:56. Both global auto_time and auto_time_zone read 1. Incorrect system time is a concrete device problem consistent with the captured certificate timestamp failure. No trust-all client, TLS bypass, date/settings mutation, root, logout or data clearing was attempted.

Asked permission to restart the Fire TV to attempt normal clock synchronization, then retest. Restart and successful clock synchronization/playback are not yet verified.

## Restart did not restore synchronization

User reports restart does not synchronize. Read-only checks still show 21 November while current UTC is 7 December. Android network_time_update_service is absent, cmd alarm has no shell command implementation, and DATE_SETTINGS has no resolvable activity. Supported date command with current UTC was denied (Operation not permitted); a subsequent date read confirms no change. No root or permission escalation attempted. A temporary phone-hotspot test is the proposed next check; its outcome has not been measured, and home-network blocking is a hypothesis rather than a finding.
