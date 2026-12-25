import { describe, it, expect } from 'vitest';
import * as switchFlow from '../lib/player/switchFlow';
import { SWITCH_NO_LIFE_MS, SWITCH_HARD_MS, beginSourceSwitch, tickSourceSwitch } from '../lib/player/switchFlow';

// Owner decision 2026-12-26: a web-direct row is never retried through the
// proxy, so the switch clock has nothing to wait for or re-arm. A direct row
// is judged by the same 8 s no-life / 20 s hard rules as any other row.
const OLD = { key: 'old' };
const NEW = { key: 'new' };
const T = { id: 'CastleTV-0', provider: 'CastleTV', masterUrl: 'https://vm/m3u8-proxy?url=x', webDirectUrl: 'https://cdn/x.m3u8' };
const begin = () => beginSourceSwitch({ target: T, label: 'CastleTV', streamKey: OLD, now: 0 });

describe('switch clock with no direct->proxy retry', () => {
  it('a hung direct attempt is dead at the 8 s no-life rule, like any row', () => {
    // The old tick took a `direct` flag that held this verdict for the proxy try.
    expect(tickSourceSwitch(begin(), { streamKey: NEW, alive: false, direct: true, now: SWITCH_NO_LIFE_MS - 1 }).verdict).toBe('wait');
    expect(tickSourceSwitch(begin(), { streamKey: NEW, alive: false, direct: true, now: SWITCH_NO_LIFE_MS }).verdict).toBe('dead');
  });

  it('alive with no frame is dead at the 20 s cap', () => {
    expect(tickSourceSwitch(begin(), { streamKey: NEW, alive: true, now: SWITCH_HARD_MS - 1 }).verdict).toBe('wait');
    expect(tickSourceSwitch(begin(), { streamKey: NEW, alive: true, now: SWITCH_HARD_MS }).verdict).toBe('dead');
  });

  it('there is no re-arm for a proxy retry', () => {
    expect(switchFlow.rearmSourceSwitch).toBeUndefined();
  });
});
