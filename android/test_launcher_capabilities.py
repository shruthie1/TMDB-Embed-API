import importlib.util
from pathlib import Path
import unittest

spec = importlib.util.spec_from_file_location('launcher_capabilities', Path(__file__).with_name('launcher-capabilities.py'))
capabilities = importlib.util.module_from_spec(spec)
spec.loader.exec_module(capabilities)


class LauncherCapabilitiesTests(unittest.TestCase):
    def test_present_sdk_does_not_claim_actual_previews_or_registration(self):
        r = capabilities.report({'kind': 'Fire TV', 'model': 'test', 'sdk': 25},
                                'com.amazon.tv.launcher/.MainActivity\n',
                                'library:com.amazon.tv.developer.sdk.content\n', 'versionName=1.2.75\n')
        self.assertTrue(r['observed']['amazonContentLibraryDeclared'])
        self.assertEqual('unverified-launcher-controlled', r['iconHoverPreview']['status'])
        self.assertEqual('not locally verifiable', r['integration']['catalogRegistration'])
        self.assertEqual([], r['sideEffects'])
        self.assertNotIn('serial', r['device'])

    def test_phone_does_not_claim_tv_feature_and_bad_resolver_is_not_an_activity(self):
        r = capabilities.report({'kind': 'phone/tablet', 'model': 'test', 'sdk': 34},
                                'No activity found', '', '')
        self.assertFalse(r['observed']['amazonContentLibraryDeclared'])
        self.assertIsNone(r['observed']['homeActivity'])
        self.assertIsNone(r['app']['version'])
        self.assertEqual('not applicable to this target', r['integration']['androidTvPreviewChannels'])

    def test_android_tv_is_only_eligible_for_further_provider_testing(self):
        r = capabilities.report({'kind': 'Android TV', 'model': 'test', 'sdk': 34}, '', '', '')
        self.assertEqual('requires actual launcher/provider testing', r['integration']['androidTvPreviewChannels'])
