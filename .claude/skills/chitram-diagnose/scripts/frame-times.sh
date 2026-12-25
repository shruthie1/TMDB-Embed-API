#!/usr/bin/env bash
# Sample the real frame times of Chitram's video layer on a phone or TV.
#   frame-times.sh <serial or ip:5555> <out-file> [rounds]
# Each round dumps SurfaceFlinger's last ~128 frames, then waits 2 s.
# Default 14 rounds, about 40 s. Read-only: it sends no keys.
# Then: python3 frame-times.py <out-file>
set -euo pipefail
[ $# -ge 2 ] || { sed -n '2,6p' "$0"; exit 2; }
DEV="$1"; OUT="$2"; ROUNDS="${3:-14}"
[[ "$ROUNDS" =~ ^[0-9]+$ ]] || { echo "rounds must be a number" >&2; exit 2; }
LAYER="SurfaceView - com.chitram.app/com.chitram.app.MainActivity"
# perl alarm: adb can hang on a TV that drops off Wi-Fi.
perl -e 'alarm shift; exec @ARGV' $((ROUNDS * 3 + 30)) adb -s "$DEV" shell \
  "i=0; while [ \$i -lt $ROUNDS ]; do dumpsys SurfaceFlinger --latency '$LAYER'; sleep 2; i=\$((i+1)); done" > "$OUT"
echo "wrote $(wc -l < "$OUT" | tr -d ' ') lines to $OUT"
