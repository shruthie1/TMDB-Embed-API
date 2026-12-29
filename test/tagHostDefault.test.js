'use strict';
// Review N10 (rev-web REVIEW.md "Recheck 2"): until a host sets its own profile
// with useCapabilities (only the web's own host does, lib/web/ownHost.js), tag
// work runs as at 7647b6b: ffprobe, and no wait inside the call. Also on the
// root (rollback) Vercel project, where VERCEL=1 makes the runtime serverless.
const test = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('child_process');
const path = require('path');

const TAG_HOST = path.join(__dirname, '..', 'lib', 'media', 'tagHost.js');
const ENVIRONMENT = path.join(__dirname, '..', 'lib', 'runtime', 'environment.js');

function probe(extraEnv, setProfile) {
    const env = { ...process.env, ...extraEnv };
    if (!('VERCEL' in extraEnv)) delete env.VERCEL;
    const src = `const t = require(${JSON.stringify(TAG_HOST)});
const e = require(${JSON.stringify(ENVIRONMENT)});
${setProfile ? 't.useCapabilities({ persistentMemory: false, backgroundTimers: false, childProcesses: false });' : ''}
process.stdout.write(JSON.stringify({ serverless: e.isServerless, canSpawn: t.canSpawn(), inCall: t.finishInCall() }));`;
    return JSON.parse(execFileSync(process.execPath, ['-e', src], { env, encoding: 'utf8' }));
}

test('VM, no profile set: ffprobe, nothing waits in the call', () => {
    assert.deepStrictEqual(probe({}), { serverless: false, canSpawn: true, inCall: false });
});

test('root Vercel project (VERCEL=1), no profile set: same as 7647b6b, ffprobe and no in-call wait', () => {
    assert.deepStrictEqual(probe({ VERCEL: '1' }), { serverless: true, canSpawn: true, inCall: false });
});

test('a host that sets its profile (the web own host) gets the JS reader and the in-call wait', () => {
    assert.deepStrictEqual(probe({ VERCEL: '1' }, true), { serverless: true, canSpawn: false, inCall: true });
    assert.deepStrictEqual(probe({}, true), { serverless: false, canSpawn: false, inCall: true });
});
