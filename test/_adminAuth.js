'use strict';

// Test helper: point utils/auth.js at a throwaway users file with one admin,
// so tests can read /api/admin/* without the real utils/auth-users.json.
// Require this BEFORE apiServer.js or utils/auth.js: the users file path is
// read when utils/auth.js loads.

const fs = require('fs');
const os = require('os');
const path = require('path');

const USER = 'admin';
const PASSWORD = 'test-password-123';

function setupAdminAuth() {
    // Pin to the temp users file: an empty value stops dotenv (apiServer.js)
    // from loading the real ADMIN_PASSWORD_HASH from .env.
    process.env.ADMIN_PASSWORD_HASH = '';
    if (!process.env.AUTH_USERS_FILE) {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'admin-auth-'));
        process.env.AUTH_USERS_FILE = path.join(dir, 'auth-users.json');
    }
    const auth = require('../utils/auth');
    // Written before any loadUsers(): a missing file would otherwise be
    // created with the default admin account (ensureAuthFile).
    if (!fs.existsSync(process.env.AUTH_USERS_FILE)) {
        fs.writeFileSync(process.env.AUTH_USERS_FILE, JSON.stringify({ users: [{ username: USER, hash: auth.hashPassword(PASSWORD).hash }] }));
        auth.loadUsers(true);
    }
    return {
        user: USER,
        password: PASSWORD,
        cookie: () => `session=${auth.issueSession(USER)}`,
        headers: () => ({ cookie: `session=${auth.issueSession(USER)}` }),
    };
}

module.exports = { setupAdminAuth, USER, PASSWORD };
