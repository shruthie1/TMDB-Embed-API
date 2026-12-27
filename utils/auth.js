const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { fromRoot } = require('../lib/runtime/paths');
const { features } = require('../lib/runtime/environment');

// Path for auth users file. Resolved from the app root, not process.cwd():
// cwd is wherever the process was launched from, which is not the repo root
// on Vercel, and a wrong path here silently creates a fresh default-password
// file instead of reading the real one.
// AUTH_USERS_FILE points tests (and scripts/admin-set-password.js --file) at
// another file; the real one is never touched by the suite.
const AUTH_FILE = process.env.AUTH_USERS_FILE || fromRoot('utils', 'auth-users.json');

// In-memory cache
let usersCache = null;
let lastLoaded = 0;
const LOAD_INTERVAL_MS = 30 * 1000; // reload at most every 30s

// Credentials come from .env (ADMIN_USERNAME, ADMIN_PASSWORD_HASH) or from the
// untracked users file. Nothing is embedded in source: with neither present
// nobody can log in, which beats a default password.
const HASH_RE = /^[0-9a-f]{32}:[0-9a-f]{128}$/;
function envUsers() {
  const hash = (process.env.ADMIN_PASSWORD_HASH || '').trim();
  if (!hash) return null;
  if (!HASH_RE.test(hash)) {
    console.error('[auth] ADMIN_PASSWORD_HASH is not a valid hash; ignoring it. Generate one with scripts/admin-set-password.js --print-hash.');
    return null;
  }
  return [{ username: (process.env.ADMIN_USERNAME || 'admin').trim(), hash }];
}

function ensureAuthFile() {
  if (fs.existsSync(AUTH_FILE)) return;
  console.error('[auth] No ADMIN_PASSWORD_HASH in the environment and no users file: admin login is disabled.');
}

function loadUsers(force=false){
  if (!force && usersCache && (Date.now() - lastLoaded) < LOAD_INTERVAL_MS) return usersCache;
  const fromEnv = envUsers();
  if (fromEnv) { usersCache = fromEnv; lastLoaded = Date.now(); return usersCache; }
  ensureAuthFile();
  if (!fs.existsSync(AUTH_FILE)) { usersCache = []; lastLoaded = Date.now(); return usersCache; }
  try {
    const raw = fs.readFileSync(AUTH_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    usersCache = Array.isArray(parsed.users) ? parsed.users : [];
    lastLoaded = Date.now();
  } catch (e) {
    console.error('[auth] Failed loading users file:', e.message);
    usersCache = [];
  }
  return usersCache;
}

function hashPassword(password, salt){
  salt = salt || crypto.randomBytes(16).toString('hex');
  const derived = crypto.pbkdf2Sync(password, salt, 100000, 64, 'sha512').toString('hex');
  return { hash: `${salt}:${derived}`, salt };
}

function verifyPassword(password, stored){
  if (!stored || !stored.includes(':')) return false;
  const [salt, derived] = stored.split(':');
  const test = crypto.pbkdf2Sync(password, salt, 100000, 64, 'sha512').toString('hex');
  return crypto.timingSafeEqual(Buffer.from(derived,'hex'), Buffer.from(test,'hex'));
}

function findUser(username){
  return loadUsers().find(u => u.username === username);
}

function updatePassword(username, newPassword){
  if (envUsers()) {
    console.error('[auth] Refusing password change: the password comes from ADMIN_PASSWORD_HASH in .env. Change it there.');
    return false;
  }
  const users = loadUsers(true);
  const u = users.find(x => x.username === username);
  if (!u) return false;
  u.hash = hashPassword(newPassword).hash;
  // A password change that cannot be persisted would appear to succeed and
  // then silently revert on the next invocation.
  if (!features.configPersistence) {
    console.error('[auth] Refusing password change: this runtime has no persistent filesystem.');
    return false;
  }
  try {
    fs.writeFileSync(AUTH_FILE, JSON.stringify({ users }, null, 2));
    usersCache = users;
    lastLoaded = Date.now();
    return true;
  } catch (e) {
    console.error('[auth] Failed writing updated password:', e.message);
    return false;
  }
}

// Session issuance & validation
//
// The HMAC secret used to be random per boot, so every restart (every deploy,
// every watchdog restart) logged the admin out. Order now:
//   1. SESSION_SECRET env (at least 32 characters)
//   2. a persisted file, data/session.secret, created once with mode 0600
//      (SESSION_SECRET_FILE overrides the path; data/ is git-ignored)
//   3. random per boot, only when no file can be written (read-only FS) and
//      under `node --test` without SESSION_SECRET_FILE, like utils/store.js.
const SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12h
const SESSION_SECRET_PATH = process.env.SESSION_SECRET_FILE
  || (process.env.NODE_TEST_CONTEXT ? null : fromRoot('data', 'session.secret'));
let sessionSecret = null;
let sessionSecretSource = null;

function loadSessionSecret() {
  if (sessionSecret) return sessionSecret;
  const env = process.env.SESSION_SECRET;
  if (env && env.length >= 32) {
    sessionSecretSource = 'env';
    return (sessionSecret = Buffer.from(env, 'utf8'));
  }
  if (env) console.warn('[auth] SESSION_SECRET is shorter than 32 characters; ignored');
  if (SESSION_SECRET_PATH) {
    try {
      const raw = fs.readFileSync(SESSION_SECRET_PATH, 'utf8').trim();
      if (raw.length >= 64) {
        sessionSecretSource = 'file';
        return (sessionSecret = Buffer.from(raw, 'hex'));
      }
      console.warn('[auth] session secret file is too short; writing a new one');
    } catch (e) {
      if (e.code !== 'ENOENT') console.warn(`[auth] cannot read session secret file: ${e.code || e.message}`);
    }
    try {
      fs.mkdirSync(path.dirname(SESSION_SECRET_PATH), { recursive: true });
      const fresh = crypto.randomBytes(32).toString('hex');
      fs.writeFileSync(SESSION_SECRET_PATH, fresh + '\n', { mode: 0o600 });
      fs.chmodSync(SESSION_SECRET_PATH, 0o600);
      sessionSecretSource = 'file';
      return (sessionSecret = Buffer.from(fresh, 'hex'));
    } catch (e) {
      console.warn(`[auth] cannot persist session secret (${e.code || e.message}); sessions end on restart`);
    }
  }
  sessionSecretSource = 'ephemeral';
  return (sessionSecret = crypto.randomBytes(32));
}

function base64url(input){
  return Buffer.from(input).toString('base64').replace(/=/g,'').replace(/\+/g,'-').replace(/\//g,'_');
}

function sign(payloadB64){
  return base64url(crypto.createHmac('sha256', loadSessionSecret()).update(payloadB64).digest());
}

function issueSession(username){
  const payload = { u: username, exp: Date.now() + SESSION_TTL_MS };
  const payloadB64 = base64url(JSON.stringify(payload));
  const sig = sign(payloadB64);
  return `${payloadB64}.${sig}`;
}

function parseCookies(req){
  const h = req.headers.cookie; if (!h) return {};
  return h.split(';').map(v=>v.trim()).reduce((acc, part)=>{ const eq = part.indexOf('='); if(eq>0){ acc[part.slice(0,eq)] = decodeURIComponent(part.slice(eq+1)); } return acc; },{});
}

function validateSessionToken(token){
  if (!token || !token.includes('.')) return null;
  const [payloadB64, sig] = token.split('.');
  const want = Buffer.from(sign(payloadB64));
  const got = Buffer.from(String(sig || ''));
  if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) return null;
  try {
    const payload = JSON.parse(Buffer.from(payloadB64.replace(/-/g,'+').replace(/_/g,'/'),'base64').toString('utf8'));
    if (typeof payload.exp !== 'number' || Date.now() > payload.exp) return null;
    return payload;
  } catch (e) {
    return null;
  }
}

function authenticate(username, password){
  const user = findUser(username);
  if (!user) return false;
  return verifyPassword(password, user.hash);
}

function getSession(req){
  const cookies = parseCookies(req);
  if (!cookies.session) return null;
  return validateSessionToken(cookies.session);
}

function requireAuth(req, res, next){
  const sess = getSession(req);
  // A session outlives nothing: a user removed from the users file loses
  // access at the next request, not when the 12 h cookie expires.
  if (!sess || !findUser(sess.u)) return res.status(401).json({ success:false, error:'AUTH_REQUIRED' });
  req.session = sess;
  next();
}

module.exports = {
  loadUsers,
  authenticate,
  issueSession,
  requireAuth,
  getSession,
  updatePassword,
  hashPassword,
  SESSION_TTL_MS,
  sessionSecretSource: () => { loadSessionSecret(); return sessionSecretSource; },
  // A key for one other purpose, derived from the session secret (never the secret itself).
  hmacKey: (purpose) => crypto.createHmac('sha256', loadSessionSecret()).update(`chitram-key|${purpose}`).digest(),
  AUTH_FILE
};
