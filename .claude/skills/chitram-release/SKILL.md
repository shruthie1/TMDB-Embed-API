---
name: chitram-release
description: Use when asked to release, ship, commit and push, deploy the server or web, build or publish a Chitram APK, check that a release is live, or roll one back.
---

# Chitram release

Parts: git, server (VM), web (Vercel), APK. Ship only the parts that changed,
in this order. Each write to git, the VM, Vercel or GitHub needs the owner's
go-ahead. A published APK cannot be pulled back: roll forward.
Background: `AGENTS.md` (deploy and "In-app updates" sections),
`chitram-provider-check`, `chitram-ui-change`.

## 1. Test

```bash
npm test                                  # API, node --test
(cd web && npx vitest run)                # web
export JAVA_HOME=/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home
(cd android && ./gradlew testReleaseUnitTest --no-watch-fs)
```

A failure in `NetmirrorTest`, `ServerParity1219Test`, `HostHealApkTest`,
`HttpCacheTest` or `VidriftApkTest` can be load-only. Rerun that class alone
before you call it a flake, and report both runs:
`(cd android && ./gradlew testReleaseUnitTest --no-watch-fs --tests 'com.chitram.app.NetmirrorTest')`

No Android emulators on this Mac (owner's rule). Use JVM tests or a real device.

## 2. Review

Read the whole diff (`git diff`, `git status`): web and APK changed together,
no secrets, no device addresses. Large change: run the `code-review` skill.

## 3. APK build (only when android/ changed)

1. Bump `versionCode` and `versionName` in `android/app/build.gradle.kts`
   (the name must be new in `releases/android/`).
2. Build (tests, then a signed APK; it prints the path):
   ```bash
   export JAVA_HOME=/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home
   bash android/build-release.sh --no-watch-fs
   cp "<APK path it printed>" releases/android/
   scripts/publish-apk.sh --dry-run          # package, version, pinned cert; no VM contact
   ```
3. Install and play on a TV (phone: its USB serial). Run `chitram-diagnose`'s
   `tv-state.sh` first: never install while someone watches.
   `python3 android/install-apk.py --serial <tv-ip>:5555 --apk releases/android/Chitram-<v>.apk`

## 4. Commit and push (owner's go-ahead)

Work on `main`. Commit the code first, then the APK alone:

```bash
shasum -a 256 releases/android/Chitram-<v>.apk
git add releases/android/Chitram-<v>.apk
git commit -m "release: Chitram APK <v> (versionCode <N>), sha256 <full sha256>"
git push origin main
```

The push starts `chitram-apk-release.yml`, which uploads the APK to the release
`chitram-apk`. Wait for success (no `gh` login needed):

```bash
curl -fsS 'https://api.github.com/repos/shruthie1/TMDB-Embed-API/actions/workflows/chitram-apk-release.yml/runs?per_page=1' \
  | jq -r '.workflow_runs[0] | "\(.head_sha[:7]) \(.status) \(.conclusion)"'
```

## 5. Server (VM)

Ships committed `HEAD` only. The dry run uploads, backs up and stages a copy on
the VM, checks it, and leaves the live dir alone.

```bash
export SSHPASS="$(security find-generic-password -a root -s tmdb-vm1-ssh -w)"
scripts/deploy-vm.sh --dry-run
scripts/deploy-vm.sh                       # swap, restart, health check, auto rollback
```

Keep the `previous dir kept at ...prev-<time>` line: the rollback point.
Never run `pm2 save`: the PM2 dump belongs to the fleet.

## 6. Web (Vercel)

The project builds from the repo root (Root Directory `web`): the site's own stream
search packs the engine. Never deploy from inside `web/`. Use a clean export, run in
Mumbai (`bom1`; Silverline gives US addresses nothing), test, then switch the addresses.

```bash
vercel inspect chtrm2.vercel.app 2>&1 | grep 'Fetched deployment'     # old build, for rollback
D=<empty folder>; git archive HEAD | tar -x -C $D --exclude 'android/*' --exclude 'releases/*' --exclude vercel.json --exclude '.claude/*'
mkdir -p $D/.vercel && cp web/.vercel/project.json $D/.vercel/        # projectName must be chtrm
cd $D && vercel deploy --prod --skip-domain --yes --regions bom1 2>&1 | tee ../vercel-deploy.txt
grep -Eo 'chtrm-[a-z0-9]+-[a-z0-9-]+\.vercel\.app' ../vercel-deploy.txt | head -1
```

Smoke-test that address (`x-own-streams` in the answer says who found each server), then
alias both `chtrm2.vercel.app` and `chtrm.vercel.app` to it and inspect both. A build that
fails in `next/font` is a one-off Google Fonts answer: run it again.

## 7. Publish the APK (owner's go-ahead)

After the workflow succeeded and the server is deployed:

```bash
scripts/publish-apk.sh --dry-run
scripts/publish-apk.sh --notes "Short plain words for viewers."
```

Exit 4: bytes differ. 5: not newer (`--force`). 6: asset not up within
`--wait`. 7: the VM route is not a 302 to the asset.

## 8. Verify

```bash
.claude/skills/chitram-release/scripts/release-check.sh [<v>]
```

On the VM (the laptop network can intercept TLS) it checks `/api/app/latest`,
the 302 from `/api/app/apk/latest` and the download's sha256 against the
committed file: `PASS`, or `FAIL: <which>` and exit 1. Then play one film on
web, phone and TV (`chitram-provider-check` step 3); else `unverified: <reason>`.

## Rollback

- APK: `scripts/publish-apk.sh --version <older> --force` only stops new
  installs. Devices never install a lower versionCode: ship a new, higher
  version with the old code (roll forward).
- Web: `vercel alias set <old build url> chtrm2.vercel.app`, then inspect again.
- Server: a failed health check rolls back by itself. For a healthy but bad
  build, revert the commit and run `deploy-vm.sh` again (preferred). A manual
  swap must move the learning store as the script does; ask the owner first:
  ```bash
  P=/root/tmdb-embed-api.prev-<time>; D=/root/tmdb-embed-api; B=$D.bad-$(date +%s)
  pm2 stop tmdb-embed-api && mv $D $B && mv $P $D
  for f in learning.sqlite learning.sqlite-wal learning.sqlite-shm; do
    if [ -e $B/data/$f ]; then mv -f $B/data/$f $D/data/$f; fi; done
  pm2 restart tmdb-embed-api --kill-timeout 10000 --update-env
  curl -fsS http://127.0.0.1:8787/api/health
  ```

## Common mistakes (real incidents)

- `vercel --prod` and no alias: chtrm2 kept serving the old build.
- Checked the APK sha256 on the laptop: the network intercepted TLS. Check from the VM.
- Same version name, new bytes: the workflow refuses to replace an asset. Bump the version.
- A file that `apiServer.js` needs was untracked: `deploy-vm.sh` exits 3. Commit it.
- `pkill -f apiServer.js` also killed the owner's own local API. Stop your own PID only.
- Called a load-only test failure a bug, or a real bug a flake. Rerun the class alone.
