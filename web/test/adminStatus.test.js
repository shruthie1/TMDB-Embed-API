import { describe, it, expect } from 'vitest';
import { failTone, mergeLiveOverview, providerStatus, successRate, successTone } from '../lib/adminStatus';

describe('mergeLiveOverview', () => {
  it('skips a null or nameless provider entry instead of crashing', () => {
    const prev = { providers: [null, { name: 'castletv', enabled: true, window24h: { calls: 7, ok: 5 } }] };
    const live = { providers: [undefined, { foo: 1 }, { name: 'castletv', enabled: false }] };
    const m = mergeLiveOverview(prev, live);
    expect(m.providers).toHaveLength(1);
    expect(m.providers[0]).toMatchObject({ name: 'castletv', enabled: false, window24h: { calls: 7, ok: 5 } });
  });

  it('keeps the previous overview when the live message is not an object', () => {
    const prev = { providers: [{ name: 'a' }] };
    expect(mergeLiveOverview(prev, null)).toBe(prev);
  });
});

describe('shared tones', () => {
  it('reads success unrounded with one set of words', () => {
    expect(successRate({ calls: 45, ok: 7 })).toBeCloseTo(15.556, 2);
    expect(successRate({ calls: 0, ok: 0 })).toBeNull();
    expect(successTone(null)).toBeNull();
    expect(successTone(60)).toEqual({ tone: 'ok', label: 'Good' });
    expect(successTone(25)).toEqual({ tone: 'warn', label: 'Low' });
    expect(successTone(24.9)).toEqual({ tone: 'bad', label: 'Failing' });
  });

  it('reads a fail rate as over 5% Raised and over 20% High', () => {
    expect(failTone(null)).toBeNull();
    expect(failTone(0.05)).toEqual({ tone: 'ok', label: 'Normal' });
    expect(failTone(0.2)).toEqual({ tone: 'warn', label: 'Raised' });
    expect(failTone(0.2001)).toEqual({ tone: 'bad', label: 'High' });
  });
});

describe('health is judged on failed calls, not on missing titles', () => {
  // Live counts of 24 Dec 2026.
  const st = (window24h, canary = { state: 'ok', teluguOk: true }) => providerStatus({ enabled: true, canary, window24h });
  it('mostly empty answers stay healthy', () => {
    expect(st({ calls: 329, ok: 28, empty: 289, error: 12, timeout: 0, teluguRows: 9 }).label).toBe('Healthy');
    expect(successTone(8.5, { calls: 329, ok: 28, error: 12, timeout: 0 })).toEqual({ tone: 'off', label: 'Mostly no match' });
  });
  it('failed calls show, with or without a canary, and count timeouts', () => {
    for (const c of [null, { state: 'ok', teluguOk: true }]) expect(st({ calls: 39, ok: 0, error: 39, timeout: 0 }, c)).toMatchObject({ tone: 'bad', label: 'Calls failing' });
    expect(st({ calls: 84, ok: 25, error: 33, timeout: 0 })).toMatchObject({ tone: 'warn', label: 'Many errors', reasons: ['33 of 84 calls failed'] });
    expect(st({ calls: 10, ok: 5, error: 0, timeout: 5 }).label).toBe('Calls failing');
    expect(st({ calls: 4, ok: 0, error: 4 }).label).toBe('Healthy'); // too few to judge
    expect(successTone(0, { calls: 39, ok: 0, error: 39 }).label).toBe('Failing');
  });
  it('a provider that finds nothing at all is not called healthy', () => {
    expect(st({ calls: 20, ok: 0, error: 0 })).toMatchObject({ tone: 'warn', label: 'Finds nothing' });
    expect(successTone(0, { calls: 20, ok: 0, error: 0 }).label).toBe('Failing');
  });
  it('No Telugu needs the canary and the real calls to agree', () => {
    const c = { state: 'ok', teluguOk: false };
    expect(st({ calls: 317, ok: 45, error: 76, teluguRows: 16 }, c).label).toBe('Healthy');
    expect(st({ calls: 317, ok: 45, error: 0, teluguRows: 0 }, c).label).toBe('No Telugu');
  });
});
