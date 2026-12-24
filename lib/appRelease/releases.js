'use strict';

// Chitram APK releases for the in-app updater (routes/appUpdate.js).
//
// The files live OUTSIDE the code dir, so a deploy (scripts/deploy-vm.sh swaps
// the whole dir and backs it up) neither wipes nor re-archives them:
//
//   <dir>/manifest.json          written by scripts/publish-apk.sh
//   <dir>/Chitram-<version>.apk  one per published release
//
// <dir> is CHITRAM_RELEASES_DIR, else the code dir's sibling `chitram-releases`
// (VM: /root/tmdb-embed-api -> /root/chitram-releases).
//
// The APK bytes come from GitHub Releases, not the VM (AGENTS.md "In-app
// updates"): the manifest stays here, its `url` names the asset on the fixed
// release `chitram-apk` (uploaded by .github/workflows/chitram-apk-release.yml),
// and /api/app/apk/* answers 302 there. CHITRAM_APK_BASE_URL overrides the
// base. CHITRAM_APK_SOURCE=vm serves <dir>/Chitram-<v>.apk from this API
// instead: an explicit rollback, never a fallback. The app follows the url and
// still checks sha256, size, package and the signing cert, whatever the host.

const fs = require('fs');
const path = require('path');
const { APP_ROOT } = require('../runtime/paths');

const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;
const HEX64 = /^[0-9a-f]{64}$/;

function releasesDir(env = process.env) {
    const fixed = String(env.CHITRAM_RELEASES_DIR || '').trim();
    return fixed ? path.resolve(fixed) : path.resolve(APP_ROOT, '..', 'chitram-releases');
}

function apkName(versionName) {
    return `Chitram-${versionName}.apk`;
}

/**
 * The manifest, validated, or null when there is none or it is malformed.
 * A malformed manifest is logged once per read, never served half-valid.
 */
function readManifest(dir) {
    let raw;
    try { raw = fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'); } catch { return null; }
    let m;
    try { m = JSON.parse(raw); } catch {
        console.warn('[app-update] manifest.json is not JSON');
        return null;
    }
    const versionCode = Number(m.versionCode);
    const minSupported = m.minSupported == null ? 0 : Number(m.minSupported);
    const size = Number(m.size);
    const ok = Number.isInteger(versionCode) && versionCode > 0
        && typeof m.versionName === 'string' && VERSION.test(m.versionName)
        && typeof m.sha256 === 'string' && HEX64.test(m.sha256.toLowerCase())
        && typeof m.certSha256 === 'string' && HEX64.test(m.certSha256.toLowerCase())
        && Number.isInteger(size) && size > 0
        && Number.isInteger(minSupported) && minSupported >= 0;
    if (!ok) {
        console.warn('[app-update] manifest.json is missing or has invalid fields');
        return null;
    }
    return {
        versionCode,
        versionName: m.versionName,
        sha256: m.sha256.toLowerCase(),
        size,
        minSupported,
        notes: typeof m.notes === 'string' ? m.notes.slice(0, 2000) : '',
        certSha256: m.certSha256.toLowerCase(),
    };
}

const DEFAULT_APK_BASE = 'https://github.com/shruthie1/TMDB-Embed-API/releases/download/chitram-apk';

let warnedSource = '';
/** `github` (default) or `vm` (CHITRAM_APK_SOURCE=vm: this API streams the file). */
function apkSource(env = process.env) {
    const v = String(env.CHITRAM_APK_SOURCE || '').trim().toLowerCase();
    if (v === 'vm') return 'vm';
    if (v && v !== 'github' && warnedSource !== v) {
        warnedSource = v;
        console.warn(`[app-update] CHITRAM_APK_SOURCE=${v} is not github or vm; using github`);
    }
    return 'github';
}

/** The remote base the APKs live under: CHITRAM_APK_BASE_URL, else the GitHub release. */
function apkBase(env = process.env) {
    const b = String(env.CHITRAM_APK_BASE_URL || '').trim().replace(/\/+$/, '');
    return b || DEFAULT_APK_BASE;
}

/** Where the app downloads [versionName] from: the remote base, or this API in `vm` mode. */
function apkUrl(versionName, origin, env = process.env) {
    if (apkSource(env) === 'vm') return `${origin}/api/app/apk/${versionName}.apk`;
    return `${apkBase(env)}/${apkName(versionName)}`;
}

/**
 * The file a request path names, or null. Only `latest.apk` and
 * `<d.d.d>.apk` are accepted, so no request can leave [dir].
 */
function apkVersion(file, manifest) {
    const m = /^(latest|\d{1,4}\.\d{1,4}\.\d{1,4})(\.apk)?$/.exec(String(file || ''));
    if (!m) return null;
    return (m[1] === 'latest' ? manifest && manifest.versionName : m[1]) || null;
}

function resolveApk(dir, file, manifest) {
    const version = apkVersion(file, manifest);
    if (!version) return null;
    const full = path.join(dir, apkName(version));
    if (path.dirname(full) !== path.resolve(dir)) return null;
    return { version, path: full };
}

module.exports = { releasesDir, readManifest, apkUrl, apkBase, apkSource, apkVersion, resolveApk, apkName, DEFAULT_APK_BASE };
