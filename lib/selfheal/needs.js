'use strict';
// What a human must do for a provider, from state already recorded: the heal
// ledger (lib/selfheal/ledger.js), the canary row (lib/selfheal/canary.js) and
// the request breaker. Pure; read by the admin page (routes/admin.js). No
// alerts or messages (owner rule): the admin page is the only place it shows.
//
// severity  off    disabled by config, nothing to show
//           ok     nothing to do
//           wait   the provider asked us to wait (quota, throttle): no action
//           watch  self-heal is working on it (failing, healing, partial)
//           act    a human must act (blocked, quarantined, drift, key, token)
//
// Cloudflare / captcha, paid tokens and DRM are "blocked", never healed
// (spec 2026-11-21 non-goals). Prod VM1 2026-12-23: nexus was quarantined with
// 683 failed canary runs and nobody saw it; that case is severity act.

const { explain } = require('./classify');

const CAPTCHA_RE = /captcha|turnstile|hcaptcha|recaptcha/i;
const DRM_RE = /\bDRM\b|widevine|playready|ContentProtection/i;
const PAID_RE = /\bpaid\b|subscription|premium|payment required|HTTP 402\b/i;
// A rotated Next.js server action: the token POST stops answering. (The retired
// server's own "<name> token HTTP" text left with it, 2026-12-29.)
const ACTION_RE = /Next-Action|action (?:id|configuration)/i;

function blockedReason(text, canaryKind) {
    if (CAPTCHA_RE.test(text)) return 'blocked: captcha. No heal can pass it; play it on the APK or disable it.';
    if (DRM_RE.test(text)) return 'blocked: DRM. Cannot be played; disable it.';
    if (PAID_RE.test(text)) return 'blocked: needs a paid token. Disable it or add a token by hand.';
    const r = explain({ message: text });
    if (canaryKind === 'blocked' || r.kind === 'blocked') {
        return r.rule === 'http-403'
            ? 'blocked: HTTP 403 from the VM IP. Play it on the APK, or route it through a proxy.'
            : 'blocked: Cloudflare. Play it on the APK, or route it through a proxy.';
    }
    return null;
}

/**
 * p: { name, enabled, ledger: provider_heal_ledger row, canary: provider_canary
 *      row, breaker: { open, misses } }. Returns { severity, state, action }.
 */
function humanAction(p = {}) {
    const l = p.ledger || {};
    const c = p.canary || {};
    const state = l.state && l.state !== 'ok' ? l.state : (c.state || l.state || 'unknown');
    if (p.enabled === false) return { severity: 'off', state: 'disabled', action: null };
    const text = String(l.last_error || c.last_error || '');
    const kind = c.kind || l.kind || null;
    const failing = (l.state && l.state !== 'ok') || (c.state && !['ok', 'partial'].includes(c.state));
    if (!failing) {
        if (c.state === 'partial') return { severity: 'watch', state, action: 'partial: some sources fail; self-heal re-checks in 30 min.' };
        return { severity: 'ok', state, action: null };
    }
    const blocked = blockedReason(text, c.state === 'blocked' ? 'blocked' : kind);
    if (blocked) return { severity: 'act', state, action: blocked };
    const r = text ? explain({ message: text }) : { kind, rule: null };
    if (r.rule === 'moved') {
        if (r.approval) return { severity: 'act', state, action: `moved to ${r.to}, needs approval: not the same brand, path or hop. Check it, then set the host in resolve-config.` };
        return { severity: 'watch', state, action: r.to
            ? `moved to ${r.to}: self-heal adopts it after the title proof. If this stays, set it in resolve-config.`
            : 'moved: the host redirects. Self-heal adopts a same-brand host after the title proof.' };
    }
    if (r.kind === 'down' && r.rule === 'quota') return { severity: 'wait', state, action: 'waiting: daily quota, resets 00:00 UTC. Nothing to do.' };
    if (l.state === 'throttled' || (r.kind === 'down' && r.rule === 'throttle')) return { severity: 'wait', state, action: 'waiting: rate limited. Nothing to do.' };
    if (ACTION_RE.test(text)) return { severity: 'act', state, action: `needs new action id: set ${p.name}.nextAction in resolve-config from the site's page.` };
    if (r.kind === 'token' || kind === 'token') return { severity: 'act', state, action: 'needs a new token: the page no longer gives one. Code change.' };
    if (r.kind === 'key' || kind === 'key') {
        return l.state === 'quarantined' || Number(l.failed) >= 2
            ? { severity: 'act', state, action: 'needs a new key: the key heal found none. Read the site bundle and set the key in resolve-config.' }
            : { severity: 'watch', state, action: 'key failing: self-heal is reading the site bundle.' };
    }
    if (l.state === 'quarantined') {
        return { severity: 'act', state, action: 'quarantined: no candidate host passed. Add a host to the provider candidates in resolve-config, or disable it.' };
    }
    if (l.state === 'drift' || r.kind === 'drift' || kind === 'drift' || c.state === 'dropped-all') {
        return { severity: 'act', state, action: c.state === 'dropped-all'
            ? 'filter drift: the site lists rows, our filter keeps none. Code change.'
            : 'parser drift: the host answers, the page changed. Code change.' };
    }
    if (l.state === 'healing') return { severity: 'watch', state, action: 'healing: a heal was applied; the canary re-checks it.' };
    return { severity: 'watch', state, action: 'failing: self-heal is retrying on back-off.' };
}

/**
 * Attention rows for app failures and app path repairs (client self-heal
 * 2026-12-26, lib/selfheal/deviceRepair.js list()). In-page only, like every
 * row here (owner rule: no alerts or messages).
 * Returns [{ kind: 'alert'|'repair', provider, severity, text, action, since, ... }].
 */
function appRows({ alerts = [], pending = [], mode = 'review' } = {}) {
    const out = [];
    for (const a of alerts) {
        const blocked = a.cls === 'blocked' || a.cls === 'rate';
        out.push({ kind: 'alert', provider: a.provider, severity: a.severity, state: a.repairId ? 'app repair failing' : `app ${a.cls}`, text: a.text,
            step: a.step, code: a.code, cls: a.cls, errors: a.errors, nets: a.nets, since: a.since, ...(a.repairId ? { repairId: a.repairId } : {}),
            action: a.repairId ? `apps fail after the accepted repair. Check it on the ${a.provider} page, or Undo it there.`
                : a.severity === 'act'
                ? (blocked ? 'apps are blocked or rate limited here: no path repair can help. Wait, or disable it.'
                    : `apps on ${a.nets} networks fail here. Open the provider page: an app path repair shows there when an app proves one.`)
                : 'one network so far: watching for a second.' });
    }
    for (const r of pending) {
        const change = Object.keys(r.paths || {}).map((k) => `${k} ${(r.was || {})[k] ?? '?'} to ${r.paths[k]}`).join('; ');
        out.push({ kind: 'repair', id: r.id, provider: r.provider, severity: 'act', state: r.conflict ? 'app repair, conflict' : 'app repair',
            text: `App repair for ${r.provider}: ${change}`, reporters: r.reporters, since: r.firstAt,
            action: `Accept or Reject on the ${r.provider} page. ${r.reporters} report${r.reporters === 1 ? '' : 's'}, not verified${r.conflict ? '; another set names the same field' : ''}${mode === 'auto' ? '' : ' (mode review: nothing is shared without Accept)'}.` });
    }
    return out;
}

module.exports = { humanAction, appRows };
