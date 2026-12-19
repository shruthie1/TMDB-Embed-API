#!/usr/bin/env python3
"""Read-only launcher preflight. Never installs, posts recommendations or changes settings."""
import argparse
import importlib.util
import json
from pathlib import Path
import re
import subprocess

spec = importlib.util.spec_from_file_location('chitram_installer', Path(__file__).with_name('install-apk.py'))
installer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(installer)

SOURCES = {
    'legacyRetirement': 'https://community.amazondeveloper.com/t/recommended-by-your-apps-row-on-fire-tv/4244/8',
    'amazonIntegration': 'https://developer.amazon.com/docs/fire-tv/get-started-with-firetv-integration-sdk',
    'allowlisting': 'https://developer.amazon.com/docs/fire-tv/general-troubleshooting-firetv-integration',
}


def run_read(args):
    result = subprocess.run(args, capture_output=True, text=True, timeout=5)
    if result.returncode:
        raise RuntimeError('Read-only device query failed: ' + result.stderr.strip()[:160])
    return result.stdout


def report(profile, launcher, libraries, package):
    fire = profile['kind'] == 'Fire TV'
    library = 'com.amazon.tv.developer.sdk.content' in libraries.splitlines() or any(
        line.strip() == 'library:com.amazon.tv.developer.sdk.content' for line in libraries.splitlines())
    match = re.search(r'versionName=([^\s]+)', package)
    component = next((line.strip() for line in reversed(launcher.splitlines())
                      if re.fullmatch(r'[\w.]+/[\w.$]+', line.strip())), None)
    return {
        'schemaVersion': 1,
        'mode': 'read-only-preflight',
        'device': {k: profile[k] for k in ('kind', 'model', 'sdk')},
        'app': {'package': installer.PACKAGE, 'version': match.group(1) if match else None},
        'observed': {'homeActivity': component, 'amazonContentLibraryDeclared': library},
        'iconHoverPreview': {'status': 'unverified-launcher-controlled',
                             'note': 'A declared API or installed APK does not prove launcher presentation.'},
        'integration': {
            'fireTv': 'Amazon catalog, entitlement integration, app allowlisting and supported device required' if fire else 'not a Fire TV',
            'catalogRegistration': 'not locally verifiable',
            'appAllowlisting': 'not locally verifiable',
            'legacyRecommendationNotifications': 'retired-May-2025; not used',
            'androidTvPreviewChannels': 'requires actual launcher/provider testing' if profile['kind'] == 'Android TV' and profile['sdk'] >= 26 else 'not applicable to this target',
            'browser': 'ordinary websites cannot publish Fire TV launcher previews',
        },
        'sources': SOURCES,
        'sideEffects': [],
    }


def inspect(serial, adb=None, execute=run_read):
    base = [adb or installer.sdk_tool('adb'), '-s', serial]
    profile = installer.device_profile(base, execute)
    launcher = execute(base + ['shell', 'cmd', 'package', 'resolve-activity', '--brief',
                               '-a', 'android.intent.action.MAIN', '-c', 'android.intent.category.HOME'])
    libraries = execute(base + ['shell', 'pm', 'list', 'libraries'])
    package = execute(base + ['shell', 'dumpsys', 'package', installer.PACKAGE])
    return report(profile, launcher, libraries, package)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--serial', required=True, help='Already authorized connected ADB target; no discovery or pairing')
    args = parser.parse_args()
    try:
        print(json.dumps(inspect(args.serial), indent=2))
    except (RuntimeError, OSError, subprocess.TimeoutExpired) as error:
        parser.exit(1, str(error) + '\n')
