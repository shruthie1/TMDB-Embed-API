#!/usr/bin/env bash
# Publish a signed Chitram APK for the in-app updater (AGENTS.md "In-app updates").
#
#   scripts/publish-apk.sh --dry-run                       # local checks, print the manifest, no VM contact
#   scripts/publish-apk.sh [--version 1.2.93] [--notes "text"] [--min-supported 105] [--force]
#
# Uploads releases/android/Chitram-<version>.apk to VM1's releases dir
# (default /root/chitram-releases, outside the code dir so deploys keep it),
# checks its sha256 on the VM, then writes manifest.json atomically. The
# manifest goes last, so a client never sees a manifest whose file is missing.
#
# Checks before any upload: package com.chitram.app, versionName matches the
# file name, the signing cert is the pinned release cert, and the versionCode
# is above the published one (--force to republish the same or lower).
#
# Password: $SSHPASS, else the macOS Keychain (service tmdb-vm1-ssh, account
# root), the same mechanism as scripts/deploy-vm.sh. Never printed.
set -euo pipefail

HOST="${PUBLISH_HOST:-root@187.127.137.163}"
REMOTE_DIR="${PUBLISH_DIR:-/root/chitram-releases}"
PUBLIC_LATEST="${PUBLISH_PUBLIC_LATEST:-https://tmdb-187-127-137-163.sslip.io/api/app/latest}"
PINNED_CERT="54d3b3574eea76f19ad32a7b8214c2a5a2bf054d4ed58223ecfe7b00e6ed0ee3"
SDK="${ANDROID_SDK_ROOT:-$HOME/Library/Android/sdk}"
export JAVA_HOME="${JAVA_HOME:-/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home}"

DRY_RUN=0; FORCE=0; VERSION=""; NOTES=""; MIN_SUPPORTED=0
while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) DRY_RUN=1 ;;
    --force) FORCE=1 ;;
    --version) VERSION="$2"; shift ;;
    --notes) NOTES="$2"; shift ;;
    --min-supported) MIN_SUPPORTED="$2"; shift ;;
    -h|--help) sed -n '2,17p' "$0"; exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
  shift
done

ROOT="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
cd "$ROOT"
[ -n "$VERSION" ] || VERSION="$(sed -n 's/.*versionName = "\(.*\)".*/\1/p' android/app/build.gradle.kts)"
[[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "bad version: $VERSION" >&2; exit 2; }
[[ "$MIN_SUPPORTED" =~ ^[0-9]+$ ]] || { echo "bad --min-supported: $MIN_SUPPORTED" >&2; exit 2; }
APK="$ROOT/releases/android/Chitram-${VERSION}.apk"
[ -f "$APK" ] || { echo "missing $APK (build with android/build-release.sh and copy it there)" >&2; exit 2; }

BT="$(ls -d "$SDK"/build-tools/* 2>/dev/null | sort -V | tail -1)"
[ -x "$BT/aapt2" ] && [ -x "$BT/apksigner" ] || { echo "aapt2/apksigner not found under $SDK/build-tools" >&2; exit 2; }

BADGING="$("$BT/aapt2" dump badging "$APK" | head -1)"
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

echo "APK      $APK"
echo "version  $NAME ($CODE)  size $SIZE  sha256 $SHA"
echo "cert     $CERT (pinned)"
echo "target   $HOST:$REMOTE_DIR"
cat "$MANIFEST"

if [ "$DRY_RUN" = "1" ]; then
  echo "dry run: local checks passed; nothing uploaded, VM not contacted"
  exit 0
fi

if [ -z "${SSHPASS:-}" ]; then
  SSHPASS="$(security find-generic-password -a root -s tmdb-vm1-ssh -w 2>/dev/null || true)"
  [ -n "$SSHPASS" ] || { echo "SSHPASS unset and Keychain item tmdb-vm1-ssh not found" >&2; exit 2; }
fi
export SSHPASS
command -v sshpass >/dev/null || { echo "sshpass missing: brew install hudochenkov/sshpass/sshpass" >&2; exit 2; }
SSH_OPTS=(-o StrictHostKeyChecking=no -o ConnectTimeout=25)

sshpass -e ssh "${SSH_OPTS[@]}" "$HOST" mkdir -p "$REMOTE_DIR"
sshpass -e scp "${SSH_OPTS[@]}" "$APK" "$HOST:$REMOTE_DIR/.Chitram-${NAME}.apk.part"
sshpass -e scp "${SSH_OPTS[@]}" "$MANIFEST" "$HOST:$REMOTE_DIR/.manifest.json.part"

# On the VM, values as argv: verify, refuse a downgrade, then swap in place.
sshpass -e ssh "${SSH_OPTS[@]}" "$HOST" bash -s -- "$REMOTE_DIR" "$NAME" "$CODE" "$SHA" "$FORCE" <<'REMOTE'
set -euo pipefail
DIR="$1"; NAME="$2"; CODE="$3"; SHA="$4"; FORCE="$5"
PART="$DIR/.Chitram-$NAME.apk.part"
GOT="$(sha256sum "$PART" | cut -d' ' -f1)"
if [ "$GOT" != "$SHA" ]; then
  echo "[vm] sha256 mismatch: $GOT != $SHA; nothing published" >&2
  rm -f "$PART" "$DIR/.manifest.json.part"; exit 4
fi
if [ -f "$DIR/manifest.json" ] && [ "$FORCE" != "1" ]; then
  OLD="$(node -e 'try{console.log(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).versionCode||0)}catch{console.log(0)}' "$DIR/manifest.json")"
  if [ "$CODE" -le "$OLD" ]; then
    echo "[vm] published versionCode $OLD >= $CODE; use --force to republish" >&2
    rm -f "$PART" "$DIR/.manifest.json.part"; exit 5
  fi
fi
mv -f "$PART" "$DIR/Chitram-$NAME.apk"
mv -f "$DIR/.manifest.json.part" "$DIR/manifest.json"
echo "[vm] published $NAME ($CODE), sha256 verified: $GOT"
ls -l "$DIR"
REMOTE

echo "public manifest:"
curl -fsS --max-time 10 "$PUBLIC_LATEST" || echo "(public check failed: deploy the API with routes/appUpdate.js first)"
echo
