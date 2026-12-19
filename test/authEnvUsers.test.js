const test = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
function run(env, code) {
    return execFileSync(process.execPath, ['-e', code], {
        cwd: ROOT, encoding: 'utf8',
        env: { PATH: process.env.PATH, AUTH_USERS_FILE: path.join(os.tmpdir(), 'no-such-auth-users.json'), ...env },
    }).trim();
}

test('ADMIN_PASSWORD_HASH in env logs in, refuses runtime change; script --env writes it', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'auth-env-'));
    const envFile = path.join(dir, '.env');
    fs.writeFileSync(envFile, 'OTHER=1\nADMIN_PASSWORD_HASH=old\n');
    const pw = 'test-pass-1234';
    execFileSync(process.execPath, ['scripts/admin-set-password.js', '--user', 'boss', '--env', envFile], { cwd: ROOT, input: pw + '\n', encoding: 'utf8' });
    const text = fs.readFileSync(envFile, 'utf8');
    assert.ok(text.includes('OTHER=1'));
    assert.ok(!text.includes(pw));
    assert.strictEqual((text.match(/ADMIN_PASSWORD_HASH=/g) || []).length, 1);
    assert.strictEqual(fs.statSync(envFile).mode & 0o777, 0o600);
    const hash = text.match(/^ADMIN_PASSWORD_HASH=(.+)$/m)[1];
    const out = run({ ADMIN_USERNAME: 'boss', ADMIN_PASSWORD_HASH: hash }, `
        const a = require('./utils/auth');
        console.log([!!a.authenticate('boss', ${JSON.stringify(pw)}), !!a.authenticate('boss', 'wrong'), a.updatePassword ? a.updatePassword('boss', 'another-pass') : 'n/a'].join(','));`);
    assert.match(out, /^true,false,(false|n\/a)$/);
});

test('no env hash and no users file: nobody can log in', () => {
    const out = run({}, `const a = require('./utils/auth'); console.log(a.loadUsers(true).length, !!a.authenticate('admin', 'change-me'));`);
    assert.strictEqual(out.split('\n').pop(), '0 false');
});

test('malformed ADMIN_PASSWORD_HASH is ignored', () => {
    const out = run({ ADMIN_PASSWORD_HASH: 'plaintext-password' }, `const a = require('./utils/auth'); console.log(a.loadUsers(true).length);`);
    assert.strictEqual(out.split('\n').pop(), '0');
});
