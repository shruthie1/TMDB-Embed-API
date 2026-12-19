#!/usr/bin/env python3
"""Install this checkout's release APK and repair Fire OS sideloaded artwork."""
import argparse
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import zipfile

PACKAGE = 'com.chitram.app'


def sdk_tool(name):
    if shutil.which(name):
        return shutil.which(name)
    sdk = Path(os.environ.get('ANDROID_SDK_ROOT') or os.environ.get('ANDROID_HOME')
               or Path.home() / 'Library/Android/sdk')
    if name == 'adb':
        candidates = [sdk / 'platform-tools/adb']
    else:
        candidates = sorted((sdk / 'build-tools').glob(f'*/{name}'),
                            key=lambda p: tuple(int(x) if x.isdigit() else 0
                                                for x in p.parent.name.split('.')), reverse=True)
    for candidate in candidates:
        if candidate.is_file():
            return str(candidate)
    raise RuntimeError(f'{name} not found; set ANDROID_SDK_ROOT or add it to PATH')


def run(args):
    result = subprocess.run(args, capture_output=True, text=True, timeout=180)
    if result.returncode:
        raise RuntimeError((result.stderr or result.stdout).strip() or 'Command failed')
    return result.stdout


def source_version():
    text = (Path(__file__).parent / 'app/build.gradle.kts').read_text()
    return (re.search(r'versionName\s*=\s*"([^"]+)"', text)[1],
            re.search(r'versionCode\s*=\s*(\d+)', text)[1])


def device_profile(base, execute):
    def prop(name):
        return execute(base + ['shell', 'getprop', name]).strip()
    maker, model = prop('ro.product.manufacturer'), prop('ro.product.model')
    sdk = prop('ro.build.version.sdk')
    if not sdk.isdigit():
        raise RuntimeError('Cannot determine target Android SDK; installation stopped')
    abis = prop('ro.product.cpu.abilist') or prop('ro.product.cpu.abi')
    characteristics = prop('ro.build.characteristics').split(',')
    fire_tv = maker.lower() == 'amazon' and model.startswith('AFT')
    television = fire_tv or 'tv' in characteristics
    if not television:
        features = execute(base + ['shell', 'pm', 'list', 'features'])
        television = bool(re.search(r'^feature:android\.(?:software\.leanback|hardware\.type\.television)(?:=|\s|$)', features, re.MULTILINE))
    kind = 'Fire TV' if fire_tv else 'Android TV' if television else 'phone/tablet'
    return {'kind': kind, 'model': model, 'sdk': int(sdk), 'abis': set(abis.split(',')) - {''}}


def install(serial, apk, adb, aapt, execute=run, expected=None):
    base = [adb, '-s', serial]
    profile = None
    if apk is None:
        profile = device_profile(base, execute)
        apk = Path(__file__).parent / 'app/build/outputs/apk/release/app-release.apk'
    if not Path(apk).is_file():
        raise RuntimeError('Matching release APK is missing; run bash android/build-release.sh first')
    info = execute([aapt, 'dump', 'badging', str(apk)])
    match = re.search(r"package: name='([^']+)' versionCode='(\d+)' versionName='([^']+)'", info)
    if not match or match[1] != PACKAGE:
        raise RuntimeError('APK is not the Chitram release package')
    version = (match[3], match[2])
    if version != (expected or source_version()):
        raise RuntimeError(f'APK version {version[0]} ({version[1]}) differs from this checkout; build the signed release first')
    profile = profile or device_profile(base, execute)
    wanted = 'tv' if profile['kind'] in ('Fire TV', 'Android TV') else 'phone'
    try:
        with zipfile.ZipFile(apk) as archive:
            surface = archive.read('assets/chitram-surface.txt').decode('ascii').strip()
    except (KeyError, zipfile.BadZipFile, UnicodeError) as error:
        raise RuntimeError('APK has no valid device-surface marker; rebuild the universal release') from error
    if surface not in ('universal', wanted):
        raise RuntimeError(f'{surface} APK does not match {profile["kind"]}; select the {wanted} APK')
    minimum = re.search(r"sdkVersion:'(\d+)'", info)
    if not minimum or profile['sdk'] < int(minimum[1]):
        raise RuntimeError('APK minimum Android version is incompatible with the selected device')
    native = re.search(r'^native-code:\s*(.+)$', info, re.MULTILINE)
    if native and not profile['abis'].intersection(re.findall(r"'([^']+)'", native[1])):
        raise RuntimeError('APK native libraries do not support this device CPU')
    previous = execute(base + ['shell', 'dumpsys', 'package', PACKAGE])
    previous_code = re.search(r'versionCode=(\d+)', previous)
    if previous_code and int(previous_code[1]) > int(version[1]):
        raise RuntimeError('Device already has a newer version; refusing to downgrade it')
    output = execute(base + ['install', '-r', str(apk)])
    if not re.search(r'^Success\s*$', output, re.MULTILINE):
        raise RuntimeError('ADB did not confirm successful installation')
    installed = execute(base + ['shell', 'dumpsys', 'package', PACKAGE])
    if not (re.search(rf'versionName={re.escape(version[0])}(?:\s|$)', installed)
            and re.search(rf'versionCode={version[1]}(?:\s|$)', installed)):
        raise RuntimeError('Installed version did not match the APK')
    if profile['kind'] == 'Fire TV':
        repair_fire_tv(base, execute)
    return version, profile


def repair_fire_tv(base, execute=run):
    appstore = execute(base + ['shell', 'pm', 'path', 'com.amazon.venezia'])
    if not appstore.strip().startswith('package:'):
        raise RuntimeError('APK installed, but Amazon Appstore is unavailable for icon repair')
    # Existing rows reject duplicate inserts before redrawing the image. Remove
    # only Amazon's per-package launcher record, then recreate it from the APK.
    # These custom broadcasts do not uninstall the app or clear app data. The
    # receiver queues both operations on the same serial IntentService.
    for action in ('PACKAGE_REMOVED', 'PACKAGE_ADDED'):
        output = execute(base + ['shell', 'am', 'broadcast', '-a', f'com.amazon.tv.action.{action}',
                                 '-d', f'package:{PACKAGE}', '-n',
                                 'com.amazon.venezia/com.amazon.mas.client.apps.AppManagerBroadcastReceiver'])
        if 'Broadcast completed' not in output or re.search(r'Exception|Error:', output):
            raise RuntimeError(f'APK installed, but Amazon icon registration was not accepted ({action})')
    # PACKAGE_ADDED repairs the apps grid. Launching the app refreshes Amazon's
    # navbar metadata; HOME then renders the pinned tile from that new record.
    output = execute(base + ['shell', 'am', 'start', '-W', '-n', f'{PACKAGE}/.MainActivity'])
    if re.search(r'Error:|Exception', output) or not re.search(r'^Status:\s*ok\s*$', output, re.MULTILINE):
        raise RuntimeError('Icon registration sent, but Chitram failed to launch')
    execute(base + ['shell', 'input', 'keyevent', '3'])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--serial', required=True, help='Exact ADB device serial or IP:port')
    parser.add_argument('--apk', type=Path, help='Optional explicit signed APK; defaults to this checkout release')
    args = parser.parse_args()
    if args.apk is not None and not args.apk.is_file():
        parser.error('APK file does not exist')
    try:
        version, profile = install(args.serial, args.apk, sdk_tool('adb'), sdk_tool('aapt'))
        print(f"Installed Chitram {version[0]} ({version[1]}) on {profile['kind']} {profile['model']} (API {profile['sdk']}), {args.serial}.")
        if profile['kind'] == 'Fire TV':
            print('Amazon icon refresh requested; verify the apps grid and pinned home tile. A stale in-memory image may require a Fire TV restart.')
    except (RuntimeError, subprocess.TimeoutExpired, OSError) as error:
        print(str(error), file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
