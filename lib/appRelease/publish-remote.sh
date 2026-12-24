#!/usr/bin/env bash
# VM side of scripts/publish-apk.sh (AGENTS.md "In-app updates"). Fed over ssh
# as `bash -s -- <args>`; test/publishApkRemote.test.js runs it locally.
#
#   DIR       releases dir; holds .manifest.json.part, uploaded just before
#   NAME      versionName, e.g. 1.2.98
#   CODE      versionCode
#   SHA       sha256 of the local APK
#   SIZE      size of the local APK in bytes
#   FORCE     1 to republish the same or a lower versionCode
#   URL       the GitHub release asset the manifest will point at
#   ROUTE     the live /api/app/apk/<NAME>.apk; must answer 302 to URL
#   WAIT      seconds to wait for the asset to appear
#   INTERVAL  seconds between tries
#
# Publishes nothing unless: the live API redirects to URL, the asset downloads
# anonymously from here, its size and sha256 equal the local file, and the
# versionCode is above the published one. The manifest is swapped in last.
set -euo pipefail
DIR="$1"; NAME="$2"; CODE="$3"; SHA="$4"; SIZE="$5"; FORCE="$6"; URL="$7"; ROUTE="$8"; WAIT="$9"; INTERVAL="${10}"
PART="$DIR/.manifest.json.part"
WORK="$(mktemp -d)"
PUBLISHED=0
cleanup() { rm -rf "$WORK"; [ "$PUBLISHED" = 1 ] || rm -f "$PART"; }
trap cleanup EXIT
refuse() { echo "[vm] $1; nothing published" >&2; exit "$2"; }

sha256() { if command -v sha256sum >/dev/null; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi; }

[ -f "$PART" ] || refuse "missing $PART" 2

# 1. The live API must already send clients to URL, or the manifest would
#    point old code at a file this VM no longer has.
GOT_ROUTE="$(curl -sS --max-time 20 -o /dev/null -w '%{http_code} %{redirect_url}' "$ROUTE" || true)"
[ "$GOT_ROUTE" = "302 $URL" ] || refuse "$ROUTE answers '$GOT_ROUTE', not '302 $URL' (deploy the API with the GitHub redirect first, or check CHITRAM_APK_SOURCE)" 7

# 2. Wait for the GitHub workflow to upload the asset, bounded.
START=$SECONDS
while :; do
  CODE_HTTP="$(curl -sS -L --max-time 300 -o "$WORK/apk" -w '%{http_code}' "$URL" 2>"$WORK/err" || true)"
  [ "$CODE_HTTP" = 200 ] && break
  WAITED=$((SECONDS - START))
  if [ "$WAITED" -ge "$WAIT" ]; then
    refuse "$URL is not downloadable after ${WAITED}s (last HTTP $CODE_HTTP $(tr -d '\n' < "$WORK/err")). Check that Chitram-$NAME.apk is pushed to main and the 'Chitram APK release assets' workflow is green" 6
  fi
  echo "[vm] waiting for the GitHub asset: HTTP $CODE_HTTP after ${WAITED}s of ${WAIT}s; next try in ${INTERVAL}s"
  sleep "$INTERVAL"
done

# 3. Same bytes as the local file.
GOT_SIZE="$(wc -c < "$WORK/apk" | tr -d ' ')"
GOT_SHA="$(sha256 "$WORK/apk")"
[ "$GOT_SIZE" = "$SIZE" ] || refuse "GitHub asset is $GOT_SIZE bytes, local file is $SIZE" 4
[ "$GOT_SHA" = "$SHA" ] || refuse "GitHub asset sha256 $GOT_SHA != local $SHA" 4

# 4. No downgrade without --force.
if [ -f "$DIR/manifest.json" ] && [ "$FORCE" != "1" ]; then
  OLD="$(node -e 'try{console.log(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).versionCode||0)}catch{console.log(0)}' "$DIR/manifest.json")"
  [ "$CODE" -gt "$OLD" ] || refuse "published versionCode $OLD >= $CODE; use --force to republish" 5
fi

mv -f "$PART" "$DIR/manifest.json"
PUBLISHED=1
echo "[vm] published $NAME ($CODE): $URL, $GOT_SIZE bytes, sha256 $GOT_SHA verified from this VM"
