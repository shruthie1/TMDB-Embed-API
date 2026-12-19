# tmdb-embed-api hang watchdog (VM1)

PM2 restarts the app on exit and above 500 MB. It does not restart a hung app: the pid stays alive. This watchdog fills that gap.

Every minute it asks `http://127.0.0.1:8787/api/health` (5 s timeout). After 3 failed checks in a row it runs `pm2 restart tmdb-embed-api --kill-timeout 10000`. At most 3 restarts an hour. It posts to Google Chat on a restart, on a blocked restart, and once on recovery.

It never restarts another PM2 app, never runs `pm2 save`, and never calls pm2 when the PM2 daemon is down.

## Files

| File | Installs to |
|---|---|
| `tmdb-watchdog.sh` | `/usr/local/bin/tmdb-watchdog.sh` |
| `tmdb-watchdog.service` | `/etc/systemd/system/tmdb-watchdog.service` |
| `tmdb-watchdog.timer` | `/etc/systemd/system/tmdb-watchdog.timer` |
| `tmdb-watchdog.env.example` | `/etc/default/tmdb-watchdog` (600) |
| `test-watchdog.sh` | not installed: local test |

## Test locally first

```
scripts/watchdog/test-watchdog.sh
```

Uses a stub health server, a stub webhook and a stub pm2. Expect `passed 28, failed 0`.

## Install (VM1, as root)

Ask the fleet owner first: VM1 runs the Telegram fleet.

1. Copy the files from the laptop:
   ```
   sshpass -e scp scripts/watchdog/tmdb-watchdog.sh root@187.127.137.163:/usr/local/bin/
   sshpass -e scp scripts/watchdog/tmdb-watchdog.{service,timer} root@187.127.137.163:/etc/systemd/system/
   sshpass -e scp scripts/watchdog/tmdb-watchdog.env.example root@187.127.137.163:/etc/default/tmdb-watchdog
   ```
2. On the VM:
   ```
   chmod 755 /usr/local/bin/tmdb-watchdog.sh
   chmod 600 /etc/default/tmdb-watchdog
   ```
3. Edit `/etc/default/tmdb-watchdog`. Set `GCHAT_WEBHOOK_URL`. Set `WATCHDOG_DRY_RUN=1` for the first days.
4. Run one check by hand. It must print nothing or a `healthy` line:
   ```
   /usr/local/bin/tmdb-watchdog.sh --dry-run
   ```
5. Start the timer:
   ```
   systemctl daemon-reload
   systemctl enable --now tmdb-watchdog.timer
   systemctl list-timers tmdb-watchdog.timer
   journalctl -u tmdb-watchdog.service -n 20
   ```
6. After a few clean days, set `WATCHDOG_DRY_RUN=0`. No reload needed: each run reads the file.

Cron instead of systemd:

```
echo '* * * * * root . /etc/default/tmdb-watchdog 2>/dev/null; HOME=/root PM2_HOME=/root/.pm2 /usr/local/bin/tmdb-watchdog.sh >> /var/log/tmdb-watchdog.log 2>&1' > /etc/cron.d/tmdb-watchdog
```

With cron, export the variables in `/etc/default/tmdb-watchdog` (`export GCHAT_WEBHOOK_URL=...`).

## Operate

- Pause during maintenance: `touch /var/lib/tmdb-watchdog/paused`. Resume: `rm` it.
- A deploy (`scripts/deploy-vm.sh`) stops the app for a few seconds. The watchdog needs 3 failed minutes and skips an app PM2 reports `stopped`, so a deploy does not trigger it.
- State: `/var/lib/tmdb-watchdog/` (`fails`, `restarts`, `last-body`).
- Remove: `systemctl disable --now tmdb-watchdog.timer`, then delete the files above.

## Chat messages

| When | Message starts with |
|---|---|
| Restart done | 🔁 `tmdb-embed-api on VM1 failed 3 health checks in a row` |
| Health back after an alert | ✅ `... is healthy again` |
| 3 restarts this hour already | 🚨 `... still down ... Needs a human` (once an hour) |
| App stopped in PM2 | ⚠️ `... is stopped in PM2` (once an hour) |
| App not in PM2, or PM2 daemon down | 🚨 `... Not restarting` (once an hour) |

## PM2 kill_timeout after a reboot

The app is in the fleet's PM2 dump (`/root/.pm2/dump.pm2`). `pm2-root.service` resurrects it at boot. That dump entry has no `kill_timeout`, so after a reboot PM2 uses its 1600 ms default and cuts the 8000 ms drain short. The next `scripts/deploy-vm.sh` restart, or a watchdog restart, sets 10000 ms again.

Do not fix this with `pm2 save` from this repo. The dump belongs to the fleet. Ask the fleet owner to save it while `tmdb-embed-api` runs with `kill_timeout` 10000. Unverified: that `pm2 save` writes the live `kill_timeout` into the dump. Check the dump entry after the save.
