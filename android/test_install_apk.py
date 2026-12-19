import importlib.util
from pathlib import Path
import unittest
import tempfile
import zipfile
from unittest import mock

spec = importlib.util.spec_from_file_location('install_apk', Path(__file__).with_name('install-apk.py'))
installer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(installer)


class InstallTests(unittest.TestCase):
    def runner(self, *, fire=True, fail_install=False, bad_broadcast=False, old_apk=False,
               tv=False, sdk='25', native=False, newer=False, bad_installed=False, feature_tv=False,
               no_appstore=False, launch_status='ok', bad_add=False):
        calls = []
        did_install = False

        def execute(args):
            nonlocal did_install
            calls.append(args)
            if args[0] == 'aapt':
                return ("package: name='com.chitram.app' versionCode='80' versionName='" + ('1.2.58' if old_apk else '1.2.67') + "'\nsdkVersion:'25'\n"
                        + ("native-code: 'arm64-v8a'\n" if native else ''))
            command = args[3:]
            if command[:2] == ['install', '-r']:
                if fail_install:
                    raise RuntimeError('INSTALL_FAILED_UPDATE_INCOMPATIBLE')
                did_install = True
                return 'Performing Streamed Install\nSuccess\n'
            if command[:3] == ['shell', 'dumpsys', 'package']:
                if newer or bad_installed and did_install:
                    return 'versionCode=999\nversionName=9.9.9\n'
                return 'versionCode=80 minSdk=25\nversionName=1.2.67\n'
            if command[-1] == 'ro.product.manufacturer':
                return 'Amazon' if fire else 'OnePlus'
            if command[-1] == 'ro.product.model':
                return 'AFTMM' if fire else 'CPH2447'
            if command[-1] == 'ro.build.version.sdk':
                return sdk
            if command[-1] == 'ro.product.cpu.abilist':
                return 'armeabi-v7a,armeabi'
            if command[-1] == 'ro.build.characteristics':
                return 'tv' if fire or tv else 'nosdcard'
            if command == ['shell', 'pm', 'list', 'features']:
                return 'feature:android.hardware.type.television\n' if feature_tv else 'feature:android.hardware.touchscreen\n'
            if command[:3] == ['shell', 'pm', 'path']:
                return '' if no_appstore else 'package:/system/app/venezia.apk\n'
            if command[:3] == ['shell', 'am', 'broadcast']:
                return 'Error: receiver missing' if bad_broadcast or (bad_add and 'com.amazon.tv.action.PACKAGE_ADDED' in args) else 'Broadcast completed: result=0'
            return f'Status: {launch_status}'
        execute.surface = 'tv' if fire or tv or feature_tv else 'phone'
        return calls, execute

    def install(self, execute):
        with tempfile.TemporaryDirectory() as directory:
            apk = Path(directory) / 'release.apk'
            with zipfile.ZipFile(apk, 'w') as archive:
                archive.writestr('assets/chitram-surface.txt', execute.surface)
            return installer.install('target:5555', apk, 'adb', 'aapt', execute, ('1.2.67', '80'))

    def test_fire_tv_update_repairs_icon_then_launches_then_returns_home(self):
        calls, execute = self.runner()
        version, profile = self.install(execute)
        self.assertEqual(version, ('1.2.67', '80'))
        self.assertEqual(profile['kind'], 'Fire TV')
        commands = [c[3:] for c in calls if c[0] == 'adb']
        self.assertTrue(any(c[:2] == ['install', '-r'] for c in commands))
        self.assertEqual(commands[-4][:3], ['shell', 'am', 'broadcast'])
        self.assertIn('com.amazon.tv.action.PACKAGE_REMOVED', commands[-4])
        self.assertIn('com.amazon.tv.action.PACKAGE_ADDED', commands[-3])
        self.assertEqual(commands[-3][:3], ['shell', 'am', 'broadcast'])
        self.assertIn('package:com.chitram.app', commands[-3])
        self.assertEqual(commands[-2], ['shell', 'am', 'start', '-W', '-n', 'com.chitram.app/.MainActivity'])
        self.assertEqual(commands[-1], ['shell', 'input', 'keyevent', '3'])
        self.assertTrue(all(c[1:3] == ['-s', 'target:5555'] for c in calls if c[0] == 'adb'))

    def test_phone_install_does_not_broadcast_or_change_foreground_activity(self):
        calls, execute = self.runner(fire=False)
        self.assertEqual(self.install(execute)[1]['kind'], 'phone/tablet')
        self.assertFalse(any('am' in c or 'keyevent' in c for c in calls))

    def test_failed_install_does_not_attempt_icon_repair_or_launch(self):
        calls, execute = self.runner(fail_install=True)
        with self.assertRaisesRegex(RuntimeError, 'INSTALL_FAILED'):
            self.install(execute)
        self.assertFalse(any('broadcast' in c or 'start' in c for c in calls))

    def test_failed_repair_is_reported_and_does_not_launch_or_go_home(self):
        calls, execute = self.runner(bad_broadcast=True)
        with self.assertRaisesRegex(RuntimeError, 'not accepted'):
            self.install(execute)
        self.assertFalse(any('start' in c or 'keyevent' in c for c in calls))

    def test_failed_record_removal_does_not_add_or_launch(self):
        calls, execute = self.runner(bad_broadcast=True)
        with self.assertRaisesRegex(RuntimeError, 'PACKAGE_REMOVED'):
            self.install(execute)
        self.assertFalse(any('com.amazon.tv.action.PACKAGE_ADDED' in c or 'start' in c or 'keyevent' in c for c in calls))

    def test_failed_record_recreation_does_not_launch_or_go_home(self):
        calls, execute = self.runner(bad_add=True)
        with self.assertRaisesRegex(RuntimeError, 'PACKAGE_ADDED'):
            self.install(execute)
        self.assertTrue(any('com.amazon.tv.action.PACKAGE_REMOVED' in c for c in calls))
        self.assertFalse(any('start' in c or 'keyevent' in c for c in calls))

    def test_missing_appstore_stops_before_broadcast_launch_and_home(self):
        calls, execute = self.runner(no_appstore=True)
        with self.assertRaisesRegex(RuntimeError, 'Appstore is unavailable'):
            self.install(execute)
        self.assertFalse(any('broadcast' in c or 'start' in c or 'keyevent' in c for c in calls))

    def test_failed_launch_does_not_return_home_or_report_success(self):
        for status in ['timeout', 'Error: activity unavailable']:
            calls, execute = self.runner(launch_status=status)
            with self.assertRaisesRegex(RuntimeError, 'failed to launch'):
                self.install(execute)
            self.assertTrue(any('broadcast' in c for c in calls))
            self.assertTrue(any('start' in c for c in calls))
            self.assertFalse(any('keyevent' in c for c in calls))

    def test_old_embedded_apk_version_blocks_install_even_if_filename_is_current(self):
        calls, execute = self.runner(old_apk=True)
        with self.assertRaisesRegex(RuntimeError, 'differs from this checkout'):
            self.install(execute)
        self.assertEqual(len(calls), 1)

    def test_other_android_tv_does_not_receive_amazon_repair(self):
        calls, execute = self.runner(fire=False, tv=True)
        self.assertEqual(self.install(execute)[1]['kind'], 'Android TV')
        self.assertFalse(any('broadcast' in c or 'start' in c for c in calls))

    def test_tv_feature_detection_works_when_build_properties_omit_tv(self):
        calls, execute = self.runner(fire=False, feature_tv=True)
        self.assertEqual(self.install(execute)[1]['kind'], 'Android TV')
        self.assertFalse(any('broadcast' in c for c in calls))

    def test_unsupported_sdk_cpu_and_downgrade_stop_before_install(self):
        for options, reason in [({'sdk':'24'}, 'minimum Android'), ({'native':True}, 'device CPU'),
                                 ({'newer':True}, 'newer version')]:
            calls, execute = self.runner(**options)
            with self.assertRaisesRegex(RuntimeError, reason):
                self.install(execute)
            self.assertFalse(any('install' in c or 'broadcast' in c for c in calls))

    def test_mismatched_installed_version_stops_before_platform_hooks(self):
        calls, execute = self.runner(bad_installed=True)
        with self.assertRaisesRegex(RuntimeError, 'Installed version'):
            self.install(execute)
        self.assertFalse(any('broadcast' in c or 'start' in c for c in calls))

    def test_wrong_device_artwork_is_rejected_before_install_even_with_matching_version(self):
        for fire in [True, False]:
            calls, execute = self.runner(fire=fire)
            execute.surface = 'phone' if fire else 'tv'
            with self.assertRaisesRegex(RuntimeError, 'does not match'):
                self.install(execute)
            self.assertFalse(any('install' in c or 'broadcast' in c for c in calls))

    def test_automatic_selection_uses_matching_artifact_and_then_installs_it(self):
        for fire, tv, surface in [(True, False, 'tv'), (False, True, 'tv'), (False, False, 'phone')]:
            calls, execute = self.runner(fire=fire, tv=tv)
            with tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                apk = root / 'app/build/outputs/apk/release/app-release.apk'
                apk.parent.mkdir(parents=True)
                with zipfile.ZipFile(apk, 'w') as archive:
                    archive.writestr('assets/chitram-surface.txt', 'universal')
                with mock.patch.object(installer, '__file__', str(root / 'install-apk.py')):
                    installer.install('target:5555', None, 'adb', 'aapt', execute, ('1.2.67', '80'))
                install = next(c for c in calls if 'install' in c)
                self.assertEqual(install[-1], str(apk))
                self.assertEqual(sum(c[-1] == 'ro.build.version.sdk' for c in calls), 1)


if __name__ == '__main__':
    unittest.main()
