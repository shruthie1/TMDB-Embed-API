// Chart geometry (lib/adminChart.js): ticks, paths with gaps, nearest point.
import { describe, it, expect } from 'vitest';
import { niceMax, yTicks, axisTicks, lonePoints, linePath, areaPath, nearestIndex, timeTicks, sparkPath, chartModel } from '../lib/adminChart';

describe('niceMax and yTicks', () => {
  it('rounds the top up to a readable value', () => {
    expect(niceMax(0)).toBe(1);
    expect(niceMax(7)).toBe(8);
    expect(niceMax(93)).toBe(100);
    expect(niceMax(1234)).toBe(1500);
    expect(niceMax(0.42)).toBe(0.5);
  });
  it('gives evenly spaced ticks from zero', () => {
    expect(yTicks(100, 4)).toEqual([0, 25, 50, 75, 100]);
  });
});

describe('linePath', () => {
  const x = (i) => i * 10;
  const y = (v) => 100 - v;
  it('draws a line through the points', () => {
    expect(linePath([1, 2, 3], x, y)).toBe('M0,99L10,98L20,97');
  });
  it('breaks the line at a missing value instead of drawing zero', () => {
    expect(linePath([1, null, 3, 4], x, y)).toBe('M0,99M20,97L30,96');
  });
  it('an all-missing series draws nothing', () => expect(linePath([null, undefined], x, y)).toBe(''));
});

describe('areaPath', () => {
  it('closes each run down to the base line', () => {
    expect(areaPath([1, 2], (i) => i * 10, (v) => 100 - v, 100)).toBe('M0,100L0,99L10,98L10,100Z');
  });
});

describe('nearestIndex', () => {
  const ts = [0, 100, 200, 300];
  it('finds the closest point', () => {
    expect(nearestIndex(ts, 140)).toBe(1);
    expect(nearestIndex(ts, 160)).toBe(2);
    expect(nearestIndex(ts, -50)).toBe(0);
    expect(nearestIndex(ts, 999)).toBe(3);
    expect(nearestIndex([], 5)).toBe(-1);
  });
});

describe('timeTicks', () => {
  it('labels a day range with IST clock times', () => {
    const t0 = Date.UTC(2026, 11, 23, 8, 30); // 14:00 IST
    const ticks = timeTicks(t0, t0 + 86400000, 4);
    expect(ticks).toHaveLength(4);
    expect(ticks[0].label).toBe('14:00');
  });
  it('labels a multi-day range with dates', () => {
    const t0 = Date.UTC(2026, 11, 1, 0, 0);
    expect(timeTicks(t0, t0 + 7 * 86400000, 3)[0].label).toBe('1 Dec');
  });
});

describe('sparkPath', () => {
  it('fits values to the box, top is the max', () => {
    expect(sparkPath([0, 5, 10], 20, 10)).toBe('M0,10L10,5L20,0');
  });
  it('a flat series sits in the middle', () => expect(sparkPath([3, 3], 10, 10)).toBe('M0,5L10,5'));
  it('fewer than two values draws nothing', () => expect(sparkPath([4], 10, 10)).toBe(''));
});

describe('chartModel', () => {
  it('sorts points by time, drops bad timestamps and keeps nulls', () => {
    // Epoch ms, as the API sends (toMs reads small numbers as seconds).
    const T = 1766565300000;
    const m = chartModel([{ ts: T + 200, a: 1 }, { ts: 'x', a: 9 }, { ts: T + 100, a: null }], [{ key: 'a' }]);
    expect(m.ts).toEqual([T + 100, T + 200]);
    expect(m.values.a).toEqual([null, 1]);
    expect(m.max).toBe(1);
  });
  it('stacked bars use the sum for the top', () => {
    const m = chartModel([{ ts: 1, a: 2, b: 3 }, { ts: 2, a: 1, b: 1 }], [{ key: 'a' }, { key: 'b' }], { stacked: true });
    expect(m.max).toBe(5);
  });
});

describe('axisTicks', () => {
  it('keeps four ticks when every label differs', () => {
    expect(axisTicks(100, String)).toEqual([0, 25, 50, 75, 100]);
  });
  it('drops ticks until no two labels repeat', () => {
    const fmt = (v) => `${Math.round(v)} ms`;
    const ticks = axisTicks(1.5, fmt);
    const labels = ticks.map(fmt);
    expect(new Set(labels).size).toBe(labels.length);
    expect(ticks[ticks.length - 1]).toBe(1.5);
  });
});

describe('lonePoints', () => {
  it('finds values with no neighbour, which a line cannot draw', () => {
    expect(lonePoints([null, 5, null, 2, 3, null, 7])).toEqual([[1, 5], [6, 7]]);
  });
});
