// Admin formatting rules (lib/adminFormat.js): IST times, relative time,
// change versus the previous period, freshness. Pure, so the page agents can
// rely on one wording everywhere.
import { describe, it, expect } from 'vitest';
import {
  fmtIST, fmtRelative, fmtWhen, changeVs, freshness, fmtCount, fmtPctValue, fmtDuration, istDayKey, istDayLabel, staleText,
} from '../lib/adminFormat';

// 2026-12-24 08:35:00 UTC = 14:05 IST.
const T = Date.UTC(2026, 11, 24, 8, 35, 0);

describe('fmtIST', () => {
  it('prints time in IST with the zone named', () => {
    expect(fmtIST(T)).toBe('14:05 IST');
  });
  it('adds the date when asked', () => {
    expect(fmtIST(T, { date: true })).toBe('24 Dec, 14:05 IST');
  });
  it('accepts seconds and ISO strings, and gives null for nothing', () => {
    expect(fmtIST(T / 1000)).toBe('14:05 IST');
    expect(fmtIST(new Date(T).toISOString())).toBe('14:05 IST');
    expect(fmtIST(null)).toBeNull();
    expect(fmtIST('nonsense')).toBeNull();
  });
  it('crosses midnight in IST, not UTC', () => {
    // 19:00 UTC on the 24th is 00:30 IST on the 25th.
    expect(fmtIST(Date.UTC(2026, 11, 24, 19, 0), { date: true })).toBe('25 Dec, 00:30 IST');
  });
});

describe('fmtRelative', () => {
  it('uses short plain words', () => {
    expect(fmtRelative(T - 4000, T)).toBe('just now');
    expect(fmtRelative(T - 45000, T)).toBe('45s ago');
    expect(fmtRelative(T - 3 * 60000, T)).toBe('3m ago');
    expect(fmtRelative(T - 2 * 3600000, T)).toBe('2h ago');
    expect(fmtRelative(T - 3 * 86400000, T)).toBe('3d ago');
  });
  it('handles the future', () => {
    expect(fmtRelative(T + 5 * 60000, T)).toBe('in 5m');
  });
  it('gives null for nothing', () => expect(fmtRelative(null, T)).toBeNull());
});

describe('fmtWhen', () => {
  it('gives the absolute IST time, the relative time and an ISO value', () => {
    expect(fmtWhen(T - 3 * 60000, T)).toEqual({ abs: '24 Dec, 14:02 IST', rel: '3m ago', iso: new Date(T - 3 * 60000).toISOString() });
    expect(fmtWhen(undefined, T)).toBeNull();
  });
});

describe('IST day keys', () => {
  it('groups by the IST calendar day and names today and yesterday', () => {
    expect(istDayKey(T)).toBe('2026-12-24');
    expect(istDayKey(Date.UTC(2026, 11, 24, 19, 0))).toBe('2026-12-25');
    expect(istDayLabel('2026-12-24', T)).toBe('Today');
    expect(istDayLabel('2026-12-23', T)).toBe('Yesterday');
    expect(istDayLabel('2026-12-20', T)).toBe('Sun 20 Dec');
  });
});

describe('changeVs', () => {
  it('counts: percent change, tone from the better direction', () => {
    expect(changeVs(120, 100, { better: 'up' })).toMatchObject({ dir: 'up', tone: 'good', text: '+20%' });
    expect(changeVs(80, 100, { better: 'up' })).toMatchObject({ dir: 'down', tone: 'bad', text: '-20%' });
    expect(changeVs(80, 100, { better: 'down' })).toMatchObject({ dir: 'down', tone: 'good', text: '-20%' });
  });
  it('rates: change in points, not percent of a percent', () => {
    expect(changeVs(12.5, 10, { kind: 'rate', better: 'down' })).toMatchObject({ dir: 'up', tone: 'bad', text: '+2.5 pts' });
  });
  it('durations: percent change, slower is worse by default', () => {
    expect(changeVs(1500, 1000, { kind: 'ms', better: 'down' })).toMatchObject({ dir: 'up', tone: 'bad', text: '+50%' });
  });
  it('flat and neutral cases', () => {
    expect(changeVs(100, 100)).toMatchObject({ dir: 'flat', tone: 'neutral', text: 'No change' });
    expect(changeVs(5, 4, { better: 'none' })).toMatchObject({ tone: 'neutral' });
  });
  it('a zero previous period is "new", not infinity', () => {
    expect(changeVs(3, 0, { better: 'up' })).toMatchObject({ dir: 'up', text: 'New' });
    expect(changeVs(0, 0)).toMatchObject({ dir: 'flat', text: 'No change' });
  });
  it('never invents a comparison', () => {
    expect(changeVs(5, null)).toBeNull();
    expect(changeVs(null, 5)).toBeNull();
    expect(changeVs(Number.NaN, 5)).toBeNull();
  });
});

describe('freshness', () => {
  it('is live while updates arrive on time', () => {
    expect(freshness(T - 4000, T, { staleAfterMs: 15000 })).toMatchObject({ state: 'live', rel: 'just now' });
  });
  it('turns stale when updates stop', () => {
    expect(freshness(T - 60000, T, { staleAfterMs: 15000 })).toMatchObject({ state: 'stale', rel: '1m ago' });
  });
  it('is "never" before the first update, and "error" when the last refresh failed', () => {
    expect(freshness(null, T)).toMatchObject({ state: 'never' });
    expect(freshness(T - 1000, T, { error: 'HTTP 502' })).toMatchObject({ state: 'error', rel: 'just now' });
  });
});

describe('numbers', () => {
  it('counts use Indian grouping', () => expect(fmtCount(1234567)).toBe('12,34,567'));
  it('percent values keep at most one decimal', () => {
    expect(fmtPctValue(12.345)).toBe('12.3%');
    expect(fmtPctValue(null)).toBeNull();
  });
  it('durations pick a readable unit', () => {
    expect(fmtDuration(850)).toBe('850 ms');
    expect(fmtDuration(1250)).toBe('1.3 s');
    expect(fmtDuration(125000)).toBe('2m 5s');
    expect(fmtDuration(null)).toBeNull();
  });
});

describe('staleText', () => {
  const now = 1_800_000_000_000;
  it('names a failed refresh and the age of the data on screen', () => {
    expect(staleText({ error: 'HTTP 500', updatedAt: now - 300000, now })).toBe('Refresh failed: HTTP 500. Showing data from 5m ago.');
  });
  it('flags old data only past the stale limit', () => {
    expect(staleText({ updatedAt: now - 30000, now, staleAfterMs: 60000 })).toBeNull();
    expect(staleText({ updatedAt: now - 120000, now, staleAfterMs: 60000 })).toBe('Data is from 2m ago. Refresh to update it.');
  });
});
