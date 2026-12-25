// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import React from 'react';

const lib = vi.hoisted(() => vi.fn());
const tv = vi.hoisted(() => ({ on: false }));
vi.mock('disable-devtool', () => ({ default: lib }));
vi.mock('../../lib/dpad', () => ({ isTv: () => tv.on }));

import DevtoolsGuard from '../../components/DevtoolsGuard';
import { guardOptions, isLocalHost } from '../../lib/devtoolsGuard';

const at = (hostname, replace = vi.fn()) => {
  vi.stubGlobal('location', { hostname, pathname: '/title/movie/1', replace });
  return replace;
};
const settle = () => new Promise(r => setTimeout(r, 20));

beforeEach(() => { lib.mockClear(); tv.on = false; });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('DevtoolsGuard', () => {
  it('runs on the live host and leaves for Home, never the package author\'s', async () => {
    const replace = at('chtrm2.vercel.app');
    render(<DevtoolsGuard />);
    await vi.waitFor(() => expect(lib).toHaveBeenCalledTimes(1));
    const { ondevtoolopen } = lib.mock.calls[0][0];
    ondevtoolopen(6); ondevtoolopen(6); ondevtoolopen(6); ondevtoolopen(6);
    expect(replace.mock.calls).toEqual([['/']]);
  });

  it.each(['localhost', '127.0.0.1', '[::1]', 'app.localhost'])('is off on %s', async (host) => {
    at(host);
    render(<DevtoolsGuard />);
    await settle();
    expect(lib).not.toHaveBeenCalled();
  });

  it('is off on a TV', async () => {
    tv.on = true;
    at('chtrm2.vercel.app');
    render(<DevtoolsGuard />);
    await settle();
    expect(lib).not.toHaveBeenCalled();
  });

  it('a look-alike host is not local', () => {
    expect(isLocalHost('localhost.example.com')).toBe(false);
  });

  it('Home does not reload itself, and a page opened from it still leaves', () => {
    const loc = { pathname: '/', replace: vi.fn() };
    const { ondevtoolopen } = guardOptions(loc);
    for (let i = 0; i < 10; i++) ondevtoolopen(6);
    expect(loc.replace).not.toHaveBeenCalled();
    loc.pathname = '/title/movie/1';   // client-side navigation, no page load
    ondevtoolopen(6);
    expect(loc.replace.mock.calls).toEqual([['/']]);
  });

  it('single slow moments do not end a film', () => {
    vi.useFakeTimers();
    const leave = vi.fn();
    const { ondevtoolopen } = guardOptions({ pathname: '/title/movie/1', replace: leave });
    for (let i = 0; i < 20; i++) { ondevtoolopen(6); vi.advanceTimersByTime(2000); }
    expect(leave).not.toHaveBeenCalled();
    ondevtoolopen(6); vi.advanceTimersByTime(500);
    ondevtoolopen(6);
    expect(leave).toHaveBeenCalledTimes(1);
  });
});
