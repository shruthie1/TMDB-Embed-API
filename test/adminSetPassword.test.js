'use strict';
// scripts/admin-set-password.js: reads the password from stdin, never prints
// it, writes only a PBKDF2 hash, mode 0600, keeps other users.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'admin-set-password.js');

test('sets a hashed password from stdin without echoing it', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'set-pw-')), 'auth-users.json');
    fs.writeFileSync(file, JSON.stringify({ users: [{ username: 'other', hash: 'a:b' }] }));
    const pw = 'Sup3r-secret-value';
    const r = spawnSync(process.execPath, [SCRIPT, '--user', 'admin', '--file', file], { input: `${pw}\n`, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(!r.stdout.includes(pw) && !r.stderr.includes(pw), 'password never printed');
    const text = fs.readFileSync(file, 'utf8');
    assert.ok(!text.includes(pw), 'password never stored in clear');
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    const doc = JSON.parse(text);
    assert.deepEqual(doc.users.map((u) => u.username), ['other', 'admin']);
    process.env.AUTH_USERS_FILE = file;
    const auth = require('../utils/auth');
    assert.equal(auth.authenticate('admin', pw), true);
    assert.equal(auth.authenticate('admin', 'wrong'), false);
});

test('refuses a short password and leaves the file alone', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'set-pw-')), 'auth-users.json');
    const r = spawnSync(process.execPath, [SCRIPT, '--file', file], { input: 'short\n', encoding: 'utf8' });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /at least 8 characters/);
    assert.ok(!r.stderr.includes('short\n'));
    assert.equal(fs.existsSync(file), false);
});
