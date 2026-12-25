#!/usr/bin/env bash
# One read-only look at what a phone or TV is doing right now.
#   tv-state.sh <serial or ip:5555>
# Run it before you send any key: if someone is watching, stop.
#   focus     the window in front (com.chitram.app, or a launcher)
#   session   media_session PlaybackState: 3 playing, 2 paused, 1 stopped
#   standby   audio_flinger "Standby: no" means audio is going out now
#   cpu       top lines for Chitram and the video decoder
set -euo pipefail
[ $# -eq 1 ] || { sed -n '2,8p' "$0"; exit 2; }
DEV="$1"
echo "== $DEV $(date +%T)"
adb devices | grep -F "$DEV" || { echo "$DEV not listed by adb devices"; exit 3; }
perl -e 'alarm 30; exec @ARGV' adb -s "$DEV" shell '
echo "focus:   $(dumpsys window windows | grep mCurrentFocus | grep -o "u0 [^/ ]*")"
dumpsys media_session | grep -oE "state=PlaybackState \{state=[0-9]+, position=[0-9]+" | grep -v "state=0" | sed "s/^/session: /"
echo "standby: $(dumpsys media.audio_flinger | grep Standby: | tr -d "\r\n")"
top -n 1 -m 60 2>/dev/null | grep -E "com.chitram|media.codec" | sed "s/^/cpu:     /"
true'
