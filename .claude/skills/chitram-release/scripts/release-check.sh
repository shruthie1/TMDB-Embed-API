#!/usr/bin/env bash
# Read-only check of a published APK, run ON THE VM (the laptop network can
# intercept TLS, so a laptop sha256 proves nothing).
#   release-check.sh [version]      default: versionName in android/app/build.gradle.kts
# Checks: /api/app/latest names the version, /api/app/apk/latest answers 302
# to the GitHub asset, and the downloaded bytes match the committed
# releases/android/Chitram-<version>.apk. Exit 0 only when all three pass.
# Password: $SSHPASS, else the Keychain item that scripts/publish-apk.sh uses.
set -euo pipefail
HOST="${PUBLISH_HOST:-root@187.127.137.163}"
API="${PUBLISH_PUBLIC_API:-https://tmdb-187-127-137-163.sslip.io}"
ROOT="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
V="${1:-$(sed -n 's/.*versionName = "\(.*\)".*/\1/p' "$ROOT/android/app/build.gradle.kts")}"
[[ "$V" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "bad version: $V" >&2; exit 2; }
APK="$ROOT/releases/android/Chitram-$V.apk"
[ -f "$APK" ] || { echo "missing $APK" >&2; exit 2; }
WANT="$(shasum -a 256 "$APK" | cut -d' ' -f1)"
if [ -z "${SSHPASS:-}" ]; then
  SSHPASS="$(security find-generic-password -a root -s tmdb-vm1-ssh -w 2>/dev/null || true)"
  [ -n "$SSHPASS" ] || { echo "SSHPASS unset and Keychain item not found" >&2; exit 2; }
fi
export SSHPASS
OUT="$(sshpass -e ssh -o StrictHostKeyChecking=no -o ConnectTimeout=25 "$HOST" bash -s -- "$API" <<'REMOTE'
A="$1"
echo "latest $(curl -fsS --max-time 10 "$A/api/app/latest" | jq -r '"\(.versionName) \(.versionCode) \(.sha256)"')"
echo "route  $(curl -sS -o /dev/null -w '%{http_code} %{redirect_url}' --max-time 10 "$A/api/app/apk/latest")"
echo "bytes  $(curl -fsSL --max-time 120 "$A/api/app/apk/latest" | sha256sum | cut -d' ' -f1)"
REMOTE
)"
echo "$OUT"; echo "local  $V $WANT"
ok=0
grep -q "^latest $V [0-9]* $WANT$" <<<"$OUT" || { echo "FAIL: manifest is not $V with the local sha256"; ok=1; }
grep -q "^route  302 .*/Chitram-$V.apk$" <<<"$OUT" || { echo "FAIL: /api/app/apk/latest is not a 302 to Chitram-$V.apk"; ok=1; }
grep -q "^bytes  $WANT$" <<<"$OUT" || { echo "FAIL: downloaded bytes differ from the local file"; ok=1; }
[ "$ok" = 0 ] && echo "PASS: $V is live and matches the committed APK"
exit "$ok"
