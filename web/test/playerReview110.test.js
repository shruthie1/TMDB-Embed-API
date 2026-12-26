import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import * as race from '../lib/player/startRace';

// Review of app 1.2.110 (2026-12-26), faults 4 and 7 on the web: the late move uses
// the APK's sign of life (RowRace.signOfLife), returns to the head when its target
// fails (RowRace.lateReturn), and a hand pick made after the plan was set still wins.

const src = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');

describe('sign of life (fault 4, same table as the APK)', () => {
  it('any byte, buffer, duration, ready state or frame is life', () => {
    const { signOfLife } = race;
    expect(typeof signOfLife).toBe('function');
    const none = { frame: false, bytes: false, buffered: false, duration: false, ready: false };
    expect(signOfLife(none)).toBe(false);
    for (const k of Object.keys(none)) expect(signOfLife({ ...none, [k]: true })).toBe(true);
  });

  it('Player reads the head bytes from useHls, not only buffer and duration', () => {
    const player = src('../components/Player.jsx');
    const late = player.slice(player.indexOf('resolve.lateHedge({'), player.indexOf('resolve.lateHedge({') + 600);
    expect(late).toMatch(/signOfLife\(/);
    expect(late).toMatch(/headBytesRef\.current === currentSourceIdRef\.current/);
    expect(player).toMatch(/onAnyBytes: \(\) => \{ headBytesRef\.current = currentSourceIdRef\.current; \}/);
    expect(src('../lib/player/useHls.js')).toMatch(/cbRef\.current\.onAnyBytes\?\.\(stream\)/);
  });
});

describe('late target fails (fault 4)', () => {
  const head = { id: 'atl', provider: 'atlantic' };
  it('returns to the head, unless framed, picked by hand or the head failed', () => {
    const { lateReturn } = race;
    expect(typeof lateReturn).toBe('function');
    expect(lateReturn({ failedId: 'nm', lateTo: 'nm', head, dead: new Set(['nm']), framed: false, picked: false })).toBe(head);
    expect(lateReturn({ failedId: 'castle', lateTo: 'nm', head, dead: new Set(), framed: false, picked: false })).toBe(null);
    expect(lateReturn({ failedId: 'nm', lateTo: 'nm', head, dead: new Set(), framed: true, picked: false })).toBe(null);
    expect(lateReturn({ failedId: 'nm', lateTo: 'nm', head, dead: new Set(), framed: false, picked: true })).toBe(null);
    expect(lateReturn({ failedId: 'nm', lateTo: 'nm', head, dead: new Set(['atl']), framed: false, picked: false })).toBe(null);
  });

  it('the failed switch path uses it, and the late move names its head', () => {
    const player = src('../components/Player.jsx');
    const fail = player.slice(player.indexOf('failSwitchRef.current = '), player.indexOf('let alt = advanceTarget('));
    expect(fail).toMatch(/lateReturn\(/);
    expect(src('../lib/player/useResolve.js')).toMatch(/race\.onSwitch\(p\.direct, \{ lateFrom: p\.head \}\)/);
  });
});

describe('hand pick (fault 7)', () => {
  it('the late plan reads the pick at its due time', () => {
    const player = src('../components/Player.jsx');
    const late = player.slice(player.indexOf('resolve.lateHedge({'), player.indexOf('resolve.lateHedge({') + 600);
    expect(late).toMatch(/picked: \(\) => viewerChoseRef\.current \|\| pickedIdRef\.current != null/);
    const hook = src('../lib/player/useResolve.js');
    expect(hook).toMatch(/const picked = \(\) => \(typeof ctx\.picked === 'function' \? ctx\.picked\(\) : Boolean\(ctx\.picked\)\)/);
    expect(hook).toMatch(/!picked\(\)/);
  });
});
