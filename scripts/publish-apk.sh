#!/usr/bin/env bash
# Publish a signed Chitram APK for the in-app updater (AGENTS.md "In-app updates").
#
#   scripts/publish-apk.sh --dry-run                       # local checks, print the manifest, no VM contact
#   scripts/publish-apk.sh [--version 1.2.93] [--notes "text"] [--min-supported 105] [--force] [--wait 900]
#
# The APK is NOT copied to the VM. Push releases/android/Chitram-<version>.apk
# to main first: .github/workflows/chitram-apk-release.yml uploads it to the
# GitHub release `chitram-apk`. This script then, on VM1
# (lib/appRelease/publish-remote.sh): checks the live API answers 302 to the
# asset, waits up to --wait seconds (default 900) for the asset, downloads it
# anonymously and compares size and sha256 with the local file, and only then
# writes manifest.json atomically. The check runs on the VM because the
# laptop's network intercepts TLS.
#
# Local checks first: package com.chitram.app, versionName matches the file
# name, the signing cert is the pinned release cert. On the VM: the versionCode
# is above the published one (--force to republish the same or lower).
#
# Password: $SSHPASS, else the macOS Keychain (service tmdb-vm1-ssh, account
# root), the same mechanism as scripts/deploy-vm.sh. Never printed.
set -euo pipefail

HOST="${PUBLISH_HOST:-root@187.127.137.163}"
REMOTE_DIR="${PUBLISH_DIR:-/root/chitram-releases}"
PUBLIC_API="${PUBLISH_PUBLIC_API:-https://tmdb-187-127-137-163.sslip.io}"
# Must equal the server's base (lib/appRelease/releases.js DEFAULT_APK_BASE, or CHITRAM_APK_BASE_URL on the VM).
APK_BASE="${PUBLISH_APK_BASE:-https://github.com/shruthie1/TMDB-Embed-API/releases/download/chitram-apk}"
PINNED_CERT="54d3b3574eea76f19ad32a7b8214c2a5a2bf054d4ed58223ecfe7b00e6ed0ee3"
SDK="${ANDROID_SDK_ROOT:-$HOME/Library/Android/sdk}"
export JAVA_HOME="${JAVA_HOME:-/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home}"

DRY_RUN=0; FORCE=0; VERSION=""; NOTES=""; MIN_SUPPORTED=0; WAIT=900; INTERVAL=20
while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) DRY_RUN=1 ;;
    --force) FORCE=1 ;;
    --version) VERSION="$2"; shift ;;
    --notes) NOTES="$2"; shift ;;
    --min-supported) MIN_SUPPORTED="$2"; shift ;;
    --wait) WAIT="$2"; shift ;;
    -h|--help) sed -n '2,22p' "$0"; exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
  shift
done

ROOT="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
cd "$ROOT"
[ -n "$VERSION" ] || VERSION="$(sed -n 's/.*versionName = "\(.*\)".*/\1/p' android/app/build.gradle.kts)"
[[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "bad version: $VERSION" >&2; exit 2; }
[[ "$MIN_SUPPORTED" =~ ^[0-9]+$ ]] || { echo "bad --min-supported: $MIN_SUPPORTED" >&2; exit 2; }
[[ "$WAIT" =~ ^[0-9]+$ ]] || { echo "bad --wait: $WAIT" >&2; exit 2; }
# Passed through ssh's remote shell, so only plain https URL characters.
[[ "$APK_BASE" =~ ^https://[A-Za-z0-9./_-]+$ ]] || { echo "bad PUBLISH_APK_BASE: $APK_BASE" >&2; exit 2; }
[[ "$PUBLIC_API" =~ ^https://[A-Za-z0-9./_:-]+$ ]] || { echo "bad PUBLISH_PUBLIC_API: $PUBLIC_API" >&2; exit 2; }
APK="$ROOT/releases/android/Chitram-${VERSION}.apk"
[ -f "$APK" ] || { echo "missing $APK (build with android/build-release.sh and copy it there)" >&2; exit 2; }

BT="$(ls -d "$SDK"/build-tools/* 2>/dev/null | sort -V | tail -1)"
[ -x "$BT/aapt2" ] && [ -x "$BT/apksigner" ] || { echo "aapt2/apksigner not found under $SDK/build-tools" >&2; exit 2; }

BADGING="$("$BT/aapt2" dump badging "$APK" | sed -n 1p)"  # sed reads all input: no SIGPIPE under pipefail
PKG="$(sed -n "s/^package: name='\([^']*\)'.*/\1/p" <<<"$BADGING")"
CODE="$(sed -n "s/.* versionCode='\([0-9]*\)'.*/\1/p" <<<"$BADGING")"
NAME="$(sed -n "s/.* versionName='\([^']*\)'.*/\1/p" <<<"$BADGING")"
[ "$PKG" = "com.chitram.app" ] || { echo "refusing: package is '$PKG', not com.chitram.app" >&2; exit 3; }
[ "$NAME" = "$VERSION" ] || { echo "refusing: APK versionName $NAME does not match $VERSION" >&2; exit 3; }
CERT="$("$BT/apksigner" verify --print-certs "$APK" | sed -n 's/^Signer #1 certificate SHA-256 digest: //p')"
[ "$CERT" = "$PINNED_CERT" ] || { echo "refusing: signing cert $CERT is not the pinned release cert" >&2; exit 3; }
[ "$MIN_SUPPORTED" -le "$CODE" ] || { echo "refusing: --min-supported $MIN_SUPPORTED is above versionCode $CODE" >&2; exit 3; }
SHA="$(shasum -a 256 "$APK" | cut -d' ' -f1)"
SIZE="$(stat -f %z "$APK" 2>/dev/null || stat -c %s "$APK")"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
MANIFEST="$TMP/manifest.json"
node -e '
const [code, name, sha, size, min, notes, cert] = process.argv.slice(1);
process.stdout.write(JSON.stringify({ versionCode: +code, versionName: name, sha256: sha, size: +size,
  minSupported: +min, notes, certSha256: cert, publishedAt: new Date().toISOString() }, null, 2) + "\n");
' "$CODE" "$NAME" "$SHA" "$SIZE" "$MIN_SUPPORTED" "$NOTES" "$CERT" > "$MANIFEST"

URL="${APK_BASE%/}/Chitram-${NAME}.apk"
ROUTE="${PUBLIC_API%/}/api/app/apk/${NAME}.apk"

echo "APK      $APK"
echo "version  $NAME ($CODE)  size $SIZE  sha256 $SHA"
echo "cert     $CERT (pinned)"
echo "url      $URL"
echo "manifest $HOST:$REMOTE_DIR/manifest.json"
cat "$MANIFEST"

if [ "$DRY_RUN" = "1" ]; then
  echo "dry run: local checks passed; VM not contacted, nothing published"
  exit 0
fi

if [ -z "${SSHPASS:-}" ]; then
  SSHPASS="$(security find-generic-password -a root -s tmdb-vm1-ssh -w 2>/dev/null || true)"
  [ -n "$SSHPASS" ] || { echo "SSHPASS unset and Keychain item tmdb-vm1-ssh not found" >&2; exit 2; }
fi
export SSHPASS
command -v sshpass >/dev/null || { echo "sshpass missing: brew install hudochenkov/sshpass/sshpass" >&2; exit 2; }
SSH_OPTS=(-o StrictHostKeyChecking=no -o ConnectTimeout=25)

# Only the small manifest goes over ssh; the VM fetches the APK from GitHub to check it.
sshpass -e ssh "${SSH_OPTS[@]}" "$HOST" mkdir -p "$REMOTE_DIR"
sshpass -e scp "${SSH_OPTS[@]}" "$MANIFEST" "$HOST:$REMOTE_DIR/.manifest.json.part"
sshpass -e ssh "${SSH_OPTS[@]}" "$HOST" bash -s -- "$REMOTE_DIR" "$NAME" "$CODE" "$SHA" "$SIZE" "$FORCE" "$URL" "$ROUTE" "$WAIT" "$INTERVAL" \
  < "$ROOT/lib/appRelease/publish-remote.sh"

echo "public manifest (fetched on the VM):"
sshpass -e ssh "${SSH_OPTS[@]}" "$HOST" curl -fsS --max-time 10 "${PUBLIC_API%/}/api/app/latest" || echo "(public check failed)"
echo
