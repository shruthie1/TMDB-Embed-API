import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  RACE_ROWS, HEDGE_START_MS, hedgeRows, latePlan, lateDueAt, runHedge,
} from '../lib/player/startRace';

// Phone 1.2.108, 656908 (FINDINGS.md F2, 2026-12-26). Play at 0. Atlantic Telugu
// started at +2.8 s and never connected; every Telugu row of the first list was
// on its host, so no hedge ran ("one-row"). A Telugu row on another host joined
// at +4.04 s and waited until Atlantic was cut at +11 s. A late row of the head's
// language on another host now starts while the head shows no sign of life,
// from today's HEDGE_START_MS (APK RowRace.latePlan, same rules).

const row = (id, provider, host, extra = {}) => ({ id, provider, masterUrl: `https://${host}/m.m3u8`, languages: ['Telugu'], progressive: false, ...extra });
const atlantic = row('atl-1080', 'atlantic', 'bcdnt.hakunaymatata.com', { progressive: true });
const atlantic480 = row('atl-480', 'atlantic', 'bcdnt.hakunaymatata.com', { progressive: true });
const mm = row('mm-0', 'multimovies', 'bcdnt.hakunaymatata.com', { progressive: true });
const netmirror = row('netmirror-0', 'netmirror', 'net.example', { languages: ['Hindi', 'Kannada', 'Tamil', 'Telugu'] });
const castle = row('castle', 'castletv', 'castle.example');
const hub = row('hub', 'hubcloud', 'hub.example');
const vid = row('vid', 'vidrock', 'vid.example');

const PLAY_HEAD_MS = 2800;
const LATE_READY_MS = 4040;

afterEach(() => { vi.useRealTimers(); });

describe('latePlan (F2)', () => {
  it('phone timings: the late Telugu row starts at head + HEDGE_START_MS', () => {
    const first = [atlantic, atlantic480, mm];
    expect(hedgeRows(first, { head: atlantic }).why).toBe('one-row');
    const plan = latePlan([...first, netmirror], { head: atlantic, alive: false });
    expect(plan.direct?.id).toBe('netmirror-0');
    expect(plan.probe).toEqual([]); // never probed: it plays as normal
    expect(lateDueAt(PLAY_HEAD_MS, LATE_READY_MS)).toBe(Math.max(LATE_READY_MS, PLAY_HEAD_MS + HEDGE_START_MS));
    const probed = latePlan([...first, castle], { head: atlantic, alive: false });
    expect(probed.probe.map((s) => s.id)).toEqual(['castle']);
  });

  it('a slow but living head is never left', () => {
    expect(latePlan([atlantic, netmirror], { head: atlantic, alive: true })).toMatchObject({ direct: null, probe: [], why: 'head-alive' });
  });

  it('a row the viewer picked is never left', () => {
    expect(latePlan([atlantic, netmirror], { head: atlantic, alive: false, picked: true })).toMatchObject({ direct: null, why: 'viewer-pick' });
  });

  it('only the head\'s language: Telugu before any other', () => {
    const hindi = row('hin', 'vidrift', 'vidrift.example', { languages: ['Hindi'] });
    const plan = latePlan([atlantic, hindi, { ...netmirror, id: 'netmirror-1', languages: ['Hindi'] }], { head: atlantic, alive: false });
    expect(plan.direct).toBe(null);
    expect(plan.probe).toEqual([]);
  });

  it('probeable rows: another host, today\'s parallel limit, never the head\'s host', () => {
    const plan = latePlan([atlantic, atlantic480, mm, castle, hub, vid], { head: atlantic, alive: false });
    expect(plan.direct).toBe(null);
    expect(plan.probe.map((s) => s.id)).toEqual(['castle', 'hub']);
    expect(plan.probe).toHaveLength(RACE_ROWS - 1);
  });

  it('NetMirror below a probeable row is never probed; raced or dead rows are not raced again', () => {
    expect(latePlan([atlantic, castle, netmirror], { head: atlantic, alive: false }).probe.map((s) => s.id)).toEqual(['castle']);
    const plan = latePlan([atlantic, castle, netmirror], { head: atlantic, alive: false, seen: new Set(['castle']), dead: new Set(['netmirror-0']) });
    expect(plan.direct).toBe(null);
    expect(plan.probe).toEqual([]);
  });
});

describe('runHedge startedAt (a late hedge counts from the head)', () => {
  it('probes at once past the start delay and switches at head + HEDGE_SWITCH_MS', async () => {
    vi.useFakeTimers();
    const t0 = Date.now();
    const headAt = t0 - (HEDGE_START_MS + 200);
    const calls = [];
    const fetchImpl = (url) => { calls.push(String(url)); return new Promise(() => {}); };
    const ev = { switched: [] };
    runHedge({ head: atlantic, rows: [castle], fetchImpl, startedAt: headAt, onSwitch: (o) => ev.switched.push(o), onEnd: () => {} });
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toEqual(['https://castle.example/m.m3u8']);
  });
});

describe('wiring', () => {
  it('useResolve runs the late plan; Player calls it when rows change', () => {
    const hook = readFileSync(new URL('../lib/player/useResolve.js', import.meta.url), 'utf8');
    expect(hook).toMatch(/latePlan\(/);
    expect(hook).toMatch(/startHedge\(p\.head, p\.probe, race, q\.headAt/);
    const player = readFileSync(new URL('../components/Player.jsx', import.meta.url), 'utf8');
    expect(player).toMatch(/resolve\.lateHedge\(/);
  });
});
