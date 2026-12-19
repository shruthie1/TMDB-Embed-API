'use strict';
// Review 2026-12-19 finding 5: a parser or catalogue miss (drift, not
// listed) is not a failed heal, so it never counts toward quarantine. Only
// failed host/key/token heals count. A quarantined provider whose canary
// reaches its host again (a drift answer) is back in the fan-out.
const { test } = require('node:test');
const assert = require('node:assert');

const { createLedger, QUARANTINE_AFTER } = require('../lib/selfheal/ledger');
const { openStore } = require('../utils/store');

function setup() {
    let t = Date.UTC(2026, 11, 19, 12);
    const lines = [];
    const ledger = createLedger({ store: openStore(':memory:'), now: () => t, log: (l) => lines.push(l) });
    return { ledger, lines, advance: (ms) => { t += ms; } };
}

test('finding 5: drift and not-listed canary fails never quarantine a provider', () => {
    const s = setup();
    for (let i = 0; i < QUARANTINE_AFTER * 2; i++) {
        s.ledger.recordFail('vidrift', { kind: i % 2 ? 'drift' : 'notListed', result: 'reverify-failed' });
        s.advance(25 * 3600 * 1000);
    }
    const r = s.ledger.get('vidrift');
    assert.strictEqual(s.ledger.isQuarantined('vidrift'), false);
    assert.strictEqual(r.failed, 0);
    assert.strictEqual(r.state, 'drift');
    // It still backs off: the canary does not hammer a drifting provider.
    assert.ok(Number(r.next_allowed_at) > 0);
});

test('finding 5: failed host heals still quarantine; a later drift answer releases it', () => {
    const s = setup();
    for (let i = 0; i < QUARANTINE_AFTER; i++) s.ledger.recordFail('castletv', { kind: 'host', result: 'none' });
    assert.strictEqual(s.ledger.isQuarantined('castletv'), true);
    // The canary reached the host; only the parser/catalogue missed.
    const r = s.ledger.recordFail('castletv', { kind: 'drift', result: 'reverify-failed' });
    assert.strictEqual(s.ledger.isQuarantined('castletv'), false);
    assert.strictEqual(r.quarantined_at, null);
    assert.ok(s.lines.some((l) => /castletv released from quarantine/.test(l)), s.lines.join('\n'));
});
