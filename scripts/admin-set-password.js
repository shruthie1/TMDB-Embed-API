#!/usr/bin/env node
'use strict';

// Set (or add) an admin account's password in the auth users file.
//
//   node scripts/admin-set-password.js [--user admin] [--file utils/auth-users.json]
//   node scripts/admin-set-password.js --env [.env]   (preferred)
//
// --env writes ADMIN_USERNAME and ADMIN_PASSWORD_HASH into the .env file
// (repo .env by default), replacing earlier values. utils/auth.js prefers
// these over the users file. Restart the server after changing .env.
//
// Interactive: asks twice, nothing echoed. Piped: reads the first line of
// stdin, e.g. `printf '%s\n' "$PW" | node scripts/admin-set-password.js`.
// The password is never printed or logged; only the PBKDF2 hash is written
// (utils/auth.js hashPassword: PBKDF2-SHA512, 100k rounds, random salt).
// The file is written atomically with mode 0600. Running servers pick the
// change up within 30 s (utils/auth.js LOAD_INTERVAL_MS); no restart needed.

const fs = require('fs');
const path = require('path');

function parseArgs(argv) {
    const out = { user: 'admin', file: null, env: null };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === '--user') out.user = argv[++i];
        else if (a === '--file') out.file = argv[++i];
        else if (a === '--env') out.env = (argv[i + 1] && !argv[i + 1].startsWith('--')) ? argv[++i] : path.join(__dirname, '..', '.env');
        else if (a === '-h' || a === '--help') out.help = true;
        else throw new Error(`unknown argument: ${a}`);
    }
    if (!out.user || !/^[A-Za-z0-9._-]{1,64}$/.test(out.user)) throw new Error('--user must be 1-64 characters of A-Z a-z 0-9 . _ -');
    return out;
}

function readHidden(prompt) {
    return new Promise((resolve, reject) => {
        const stdin = process.stdin;
        process.stderr.write(prompt);
        let buf = '';
        stdin.setRawMode(true);
        stdin.resume();
        stdin.setEncoding('utf8');
        const onData = (chunk) => {
            for (const ch of chunk) {
                if (ch === '\r' || ch === '\n') { done(); return resolve(buf); }
                if (ch === '\u0003') { done(); return reject(new Error('cancelled')); }
                if (ch === '\u007f' || ch === '\b') buf = buf.slice(0, -1);
                else buf += ch;
            }
        };
        function done() {
            stdin.setRawMode(false);
            stdin.pause();
            stdin.removeListener('data', onData);
            process.stderr.write('\n');
        }
        stdin.on('data', onData);
    });
}

function readStdinLine() {
    return new Promise((resolve, reject) => {
        let buf = '';
        process.stdin.setEncoding('utf8');
        process.stdin.on('data', (c) => { buf += c; });
        process.stdin.on('end', () => resolve(buf.split(/\r?\n/)[0]));
        process.stdin.on('error', reject);
    });
}

async function main() {
    const args = parseArgs(process.argv.slice(2));
    if (args.help) {
        process.stderr.write('usage: node scripts/admin-set-password.js [--user admin] [--file path | --env [.env]]\n');
        return 0;
    }
    if (args.file) process.env.AUTH_USERS_FILE = path.resolve(args.file);
    const { hashPassword, AUTH_FILE } = require('../utils/auth');

    let password;
    if (process.stdin.isTTY) {
        password = await readHidden(`New password for ${args.user}: `);
        const again = await readHidden('Repeat: ');
        if (password !== again) throw new Error('passwords do not match');
    } else {
        password = await readStdinLine();
    }
    if (!password || password.length < 8) throw new Error('password must be at least 8 characters');

    if (args.env) {
        const hash = hashPassword(password).hash;
        password = null;
        const envPath = path.resolve(args.env);
        const lines = fs.existsSync(envPath) ? fs.readFileSync(envPath, 'utf8').split(/\r?\n/) : [];
        const kept = lines.filter((l) => !/^\s*(ADMIN_USERNAME|ADMIN_PASSWORD_HASH)\s*=/.test(l));
        while (kept.length && kept[kept.length - 1] === '') kept.pop();
        kept.push(`ADMIN_USERNAME=${args.user}`, `ADMIN_PASSWORD_HASH=${hash}`, '');
        const tmp = `${envPath}.tmp-${process.pid}`;
        fs.writeFileSync(tmp, kept.join('\n'), { mode: 0o600 });
        fs.renameSync(tmp, envPath);
        fs.chmodSync(envPath, 0o600);
        process.stderr.write(`[admin-set-password] set ADMIN_USERNAME and ADMIN_PASSWORD_HASH in ${envPath}; restart the server\n`);
        return 0;
    }

    let doc = { users: [] };
    if (fs.existsSync(AUTH_FILE)) {
        try { doc = JSON.parse(fs.readFileSync(AUTH_FILE, 'utf8')); } catch (e) { throw new Error(`cannot parse ${AUTH_FILE}: ${e.message}`); }
        if (!Array.isArray(doc.users)) doc.users = [];
    }
    delete doc.info; // the "default credentials" note no longer applies
    const hash = hashPassword(password).hash;
    password = null;
    const existing = doc.users.find((u) => u.username === args.user);
    if (existing) existing.hash = hash;
    else doc.users.push({ username: args.user, hash });

    fs.mkdirSync(path.dirname(AUTH_FILE), { recursive: true });
    const tmp = `${AUTH_FILE}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(doc, null, 2) + '\n', { mode: 0o600 });
    fs.renameSync(tmp, AUTH_FILE);
    fs.chmodSync(AUTH_FILE, 0o600);
    process.stderr.write(`[admin-set-password] ${existing ? 'updated' : 'added'} user "${args.user}" in ${AUTH_FILE}\n`);
    return 0;
}

main().then((code) => process.exit(code), (e) => {
    process.stderr.write(`[admin-set-password] ${e.message}\n`);
    process.exit(1);
});
