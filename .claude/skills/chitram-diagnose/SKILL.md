---
name: chitram-diagnose
description: Use when a Chitram play starts slowly, the picture is choppy, the app or TV freezes, the wrong film plays, the picture's sides are cut, a film keeps playing after Home, or plays are missing from analytics, on the VM, web, phone or Fire TV.
---

# Chitram diagnose

Measure first, then explain. Paste the numbers. Reading code is not proof.
Providers that fail or play nothing: use `chitram-provider-check`. A fix to
the UI: `chitram-ui-change`. Background: `AGENTS.md` "How to find main-thread
stalls" and "Production API on VM1".

## Before you touch a device

1. Run `scripts/tv-state.sh <device>`. If `session` shows `state=3` or the
   audio is not in standby, someone is watching: do not send keys or install.
2. `<device>` is the phone's USB serial or the TV's `<ip>:5555`. Keep real
   addresses and serials out of the repo.
3. No Android emulators on this Mac (owner's rule).

Scripts are in `.claude/skills/chitram-diagnose/scripts/`. All are read-only.

## Symptom to first command

| Symptom | First step | What the number means |
|---|---|---|
| Slow start (device) | A | `total` = Play press to first frame. `sincePlay` = since the row that played was opened. `total` minus `sincePlay` = resolve plus dead rows. |
| Slow start (web) | B | `startupMs`, `provider`, and `reason` on a fail |
| Choppy picture | C | `fps` against the film's rate. 24 fps on 60 Hz alternates 2 and 3 vsyncs. 4, 5 or more = late or dropped frames. |
| Freeze, jank | D | `[freeze] main thread blocked Nms` = Main waited N ms (FreezeMeter, 700 ms or more). `gc waits` = memory cleanup, not a lock. |
| Freeze (viewers) | E | APK `freeze=Nms xK at Screen:Phase`, web `block=Nms` |
| Wrong film | F | `durationSec` far from the TMDB runtime, or `lengthSuspect: true` = probably a namesake |
| Cut sides | G | `size=(2529,1080)` wider than the 1920 screen, `pos=(-304,0)` = sides cut. `mCurrentCrop` = the video's own size. |
| Plays after Home | H | focus on the launcher plus `state=3` or `Standby: no` = still playing |
| Missing plays | I | `rejected=N why=stale:N` = device clock wrong. `clock=+Nm fixed=N` = corrected. `appv=` = the build. |

```bash
K=.claude/skills/chitram-diagnose/scripts; D=<device>
# A
adb -s $D logcat -d -v time | grep 'play: first-frame total='
# B (VM)
pm2 logs tmdb-embed-api --lines 3000 --nostream | grep 'playback-report'
# C
$K/frame-times.sh $D /tmp/ft.txt && python3 $K/frame-times.py /tmp/ft.txt
# D
adb -s $D logcat -d -v time > /tmp/play.txt && python3 $K/freeze-gc.py /tmp/play.txt
# E (VM)
pm2 logs tmdb-embed-api --lines 3000 --nostream | grep -E 'freeze=|block='
# F (production API; one request)
curl -fsS https://tmdb-187-127-137-163.sslip.io/api/streams/movie/<id> \
  | jq '{sameNameFilm, rows: [.streams[] | {provider, durationSec, lengthSuspect}]}'
# G
adb -s $D shell dumpsys SurfaceFlinger | grep -A12 '^+ Layer.*SurfaceView - com.chitram' | grep -E 'size=|mCurrentCrop'
# H: press Home, wait 3 s, then
$K/tv-state.sh $D
# I (VM)
pm2 logs tmdb-embed-api --lines 3000 --nostream | grep '\[events\] batch' | tail -20
```

Run VM lines over ssh as in `chitram-provider-check` step 1.

## More reads, by surface

- VM: `pm2 logs ... --nostream` is read-only. Never restart the fleet.
  Local API log: `tr '\r' '\n' < /tmp/api8790.log | grep -a <text>`.
- Web: Chrome DevTools console and `video.currentTime` twice, 5 s apart.
  The web's jank reaches the VM as `block=` and `longFrames`.
- Phone and TV: `adb -s <device> logcat -d -v time -s Chitram` for app lines.
  `Choreographer ... Skipped N frames`: N / 60 = seconds at 60 Hz.
- Audio: `adb -s <device> shell dumpsys media.audio_flinger | grep Standby:`.
  `Standby: no` = sound goes out now.
- Session: `adb -s <device> shell dumpsys media_session | grep 'state=PlaybackState'`.
  `state=3` playing, `2` paused, `1` stopped.
- Surface size, second view: `adb -s <device> shell dumpsys window windows | grep -A20 'SurfaceView - com.chitram' | grep -E 'Requested|mFrame'`.
- Frame timing: trust `dumpsys SurfaceFlinger --latency`. CPU load from `top`
  is a poor guide to choppy video.
- TV date: `adb -s <device> shell date`. A wrong date breaks TLS, so on-device
  resolves and direct plays fail (`AGENTS.md`). Never relax certificate checks.

## Driving a Fire TV

- `adb shell input keyevent` lands about 1 s late on a Fire TV. Wait between keys.
- In the player, the first Back hides the controls. The second Back leaves.
- `adb devices` says `offline` while port 5555 is open
  (`nc -z -G 3 <ip> 5555`): only a TV restart fixes it. Ask the owner.
- Screenshot: `adb -s <device> shell screencap -p /sdcard/x.png`, then
  `adb -s <device> pull /sdcard/x.png /tmp/x.png` and remove the device copy.

## Read the numbers

- Slow start with `sincePlay` small: the time went before the row opened
  (resolve, dead rows, waits). With `sincePlay` large: the stream itself was slow.
  Read the `play: master`, `play: variant`, `play: seg0` lines between them.
- `gc waits` of 170 to 200 ms in a row, tens of GCs and millions of objects:
  allocation pressure (for example regex over large pages). Fix the allocation.
- A `[freeze]` line names `Screen:Phase`. The next `[freeze] main busy` line
  carries the stack.
- `fps` near 16 for a 24 fps film with many `5`s: frames are being dropped.
  `fps` 24.0 with a clean `2323` pattern: the picture is smooth.

## Common mistakes (real incidents)

- A local server started before a code change lacks the new facts. It showed the
  wrong Leo film while production was right. Compare with production first, then
  restart only your own server, by PID.
- Judged choppiness from CPU load. Measure frame times instead.
- Read `WaitForGcToComplete blocked` as a lock. It is memory cleanup.
- Sent keys while the owner was watching. Run `tv-state.sh` first.
- Pressed Back once and expected to leave the player: it only hid the controls.
- Counted TV plays as complete while the TV clock was wrong: `why=stale` dropped them.
- Bursts of requests to one provider (newtv, NetMirror) poisoned later results.
  Send one request and say it was one.
