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
// The manifest url is absolute. CHITRAM_APK_BASE_URL moves the file to a CDN
// (Vercel static, a bucket behind Cloudflare) with no app change: the app
// follows the url and still checks sha256 and the signing cert, whatever the host.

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

/** Where the app downloads [versionName] from: the CDN base, else this API. */
function apkUrl(versionName, origin, env = process.env) {
    const cdn = String(env.CHITRAM_APK_BASE_URL || '').trim().replace(/\/+$/, '');
    if (cdn) return `${cdn}/${apkName(versionName)}`;
    return `${origin}/api/app/apk/${versionName}.apk`;
}

/**
 * The file a request path names, or null. Only `latest.apk` and
 * `<d.d.d>.apk` are accepted, so no request can leave [dir].
 */
function resolveApk(dir, file, manifest) {
    const m = /^(latest|\d{1,4}\.\d{1,4}\.\d{1,4})(\.apk)?$/.exec(String(file || ''));
    if (!m) return null;
    const version = m[1] === 'latest' ? manifest && manifest.versionName : m[1];
    if (!version) return null;
    const full = path.join(dir, apkName(version));
    if (path.dirname(full) !== path.resolve(dir)) return null;
    return { version, path: full };
}

module.exports = { releasesDir, readManifest, apkUrl, resolveApk, apkName };
