# Fire TV home-row tile blank: RCA (2026-11-21)

Device: AFTMM, Fire OS 6, API 25, density 320. Build 1.2.42 / 55.

## Root cause

The blank tile comes from a bug in the Fire OS Appstore (com.amazon.venezia). The APK is not the cause.

1. The home nav and favourites row shows cards built by venezia (VeneziaCardMaker / LibraryCardBuilder).
2. For a sideloaded app, the card image is `SideloadedApp.getImageUri()`:
   - `/data/securedStorageLocation/com.amazon.venezia/com.chitram.app` when venezia's sideloaded-apps row and image file exist. venezia makes that file from `PackageManager.getApplicationIcon()` (mipmap/ic_launcher), redrawn centred on grey.
   - Otherwise `android.resource://com.chitram.app/2131230720`.
3. The launcher image loader (ImageIdCache) accepts http(s), content://, file:// and paths that start with "/". It does not accept `android.resource://`, so it shows its broken-image drawable.
4. On `adb install -r`, venezia `SideloadedAppManagerService` handles PACKAGE_REPLACED with `getApplicationInfo(intent.getPackage())`. `getPackage()` is null for this broadcast. The call always throws, and the log shows "Error while fetching applicaiton info:". venezia then treats the app as not sideloaded and deletes its row and image. It then refreshes the navbar ("metadata change, refreshing Navbar"). The new card gets the android.resource URL, so the tile is blank.
5. The banner and `amazon.*` meta-data play no part. The YouTube (com.home.yt) tile is its icon on grey, not its banner.

The Your Apps grid fails the same way: Glide logs "Load failed for file:android.resource://com.chitram.app/2131230720". It works again only after the row is re-inserted.

## Why it kept regressing

A clean uninstall and reinstall fires PACKAGE_ADDED. That re-creates the row and image, so the tile looked fixed. Every later `install -r` deletes them again. The earlier "nodpi banner" fix worked only because it came with a reinstall. The memory note that says so is wrong.

Ruled out with evidence: launcher cache (blank survives reboot), banner density, resource path shortening (present in every build since 1.0.0), resource ID changes (stable: banner 0x7f040001, ic_launcher 0x7f080000), and compressed PNG entries (all stored).

## Fix

No APK change can stop venezia deleting the row. The repair after each `install -r` (shell, no root):

```
adb shell am broadcast -a com.amazon.tv.action.PACKAGE_ADDED -d package:com.chitram.app \
  -n com.amazon.venezia/com.amazon.mas.client.apps.AppManagerBroadcastReceiver
```

This re-inserts the row and image (log: "AppSideloaded"). The grid then shows the icon: scratchpad `icon/grid_after_bcast.png`. The navbar does not refresh on this broadcast ("non-metadata change reason, not refreshing Navbar"). It refreshes on the next app launch ("Profile library order updated, refreshing Navbar", then "Navbar cards differ ... Old -1060770518 New 459298331", 10:12:33).

Status: the grid is verified, by screenshot. The nav and favourites tile is **unverified**. The home screenshot after the refresh caught YouTube, not home. The owner was then using the TV (YouTube, then Chitram), so I did not press HOME. One open contradiction: after an unexplained TV reboot, the nav tile stayed blank even though the row existed.

To verify: when the TV is idle, press HOME and screenshot. If the tile still fails, read the launcher log tag `Launcher_NavBar_AppImage` for the URL.

## Guard

`android/app/src/test/java/com/chitram/app/FireTvIconTest.kt` runs inside `testReleaseUnitTest`, which `build-release.sh` runs before `assembleRelease`. It fails the release when:
- the manifest icon is not `@mipmap/ic_launcher`, or the banner is not `@drawable/banner`
- `mipmap-{m,h,xh,xxh,xxxh}dpi/ic_launcher.png` is missing or not a 48/72/96/144/192 PNG
- any drawable, anydpi or xml `ic_launcher` shadows the mipmap
- the banner is missing from drawable, hdpi, xhdpi or xxhdpi, is not 16:9, or sits in nodpi

Mutation check: a nodpi banner plus a drawable/ic_launcher gave 2 failures of 4 and exit 1. Both files were removed afterwards.

A build-time check cannot detect the venezia bug, which is on the device. It guards only the resource venezia draws.

## Screenshots (scratchpad `.../8584446a-.../scratchpad/icon/`)

before.png (nav blank), focus2.png (grid blank after install -r), grid_after_bcast.png (grid fixed), home_after_bcast.png and after_reboot.png (nav blank), after_fix_seq.png (caught YouTube, not home).

## Follow-up: renderer, universal installer and approved artwork (27 Nov 2026)

Read the installed Amazon Appstore APK's
`com/amazon/mas/client/apps/SideloadedAppManagerService.redrawIcon`: it scales
both source dimensions to `ICON_HEIGHT`, then centers the square on its own
background. A 320x180 APK icon experiment still rendered square. Existing
Netflix and YouTube APKs also use square application icons with separate wide
banners; Netflix's catalog artwork is not controlled by our manifest.
Consequently a wide launcher PNG or separate TV flavor cannot produce the
Netflix catalog tile. Keep a single universal APK.

The registration-broadcast -> Chitram launch -> HOME sequence was subsequently
verified on the pinned row too (`/private/tmp/chitram-firetv-icon-after.png`).
Those temporary screenshots and decompiled Appstore files are investigative
evidence and are not durable repository assets. Do not force-stop Appstore:
the device rejects it as a protected package. No data reset is required.

`android/install-apk.py` isolates every ADB call to the explicit serial, verifies
embedded APK version/surface, API and CPU compatibility, rejects downgrades,
checks the installed version, then performs registration/launch/HOME only on
Fire TV. Phone and ordinary Android TV paths skip Amazon commands. Installer
unit tests cover these branches and what runs after failures. The release build
runs them before native checks and packaging.

The owner approved the transparent glyph with charcoal contrast edge, previewed
in `android/branding/preview.png`. Shared launcher PNGs now have transparent
padding and a contrast edge; the wide banner and web icons are unchanged.
Resource tests check dimensions, alpha padding, visible glyph and dark/light
pixels at every density, plus manifest and shadowing paths. The font, license,
vector output and deterministic macOS exporter are in `android/branding/`.

Installation is ON HOLD at the owner's request. New artwork is locally rendered
and build-tested only; its final Fire TV and phone appearance remains unverified
until an authorized install. Claude Code consultation failed due to its account
spend limit; no Claude design review is claimed.


## Live installation follow-up (27 Nov 2026)

The owner authorized Fire TV installation and confirmed the new icon worked
after targeted launcher record recreation and a device restart. The pulled
installed APK SHA-256 matched the new signed 1.2.68 (81) archive. Initially,
PACKAGE_ADDED alone logged `Entry with:: com.chitram.appwas not inserted`
and `Table not updated, not sending broadcast`; static reading confirms
image redrawing is skipped when a duplicate row insert fails.

The installer now sends Amazon's custom PACKAGE_REMOVED then PACKAGE_ADDED
to its explicit AppManager receiver. The removal handler deletes only the
matching sideload metadata row and cached image, not the Android installation
or app data. Both jobs use the same serial IntentService. Tests cover the
order, failure at either broadcast, no subsequent launch/HOME on failure,
and no Amazon actions on phones or ordinary Android TV. It does not reboot
automatically: an old in-memory launcher bitmap may still require a restart,
and successful broadcast submission is not proof of visual refresh.

Playback during this verification: Ranabaali, CastleTV 720p, audio lang=te,
first-frame total 7495ms, screenshot showed progress at 24:25. No fatal player
error observed. ShowsSt HTTP410 and VIDOUT timeout persisted in background.
These upstream failures are not fixed by this artwork/installer change.
