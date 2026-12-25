import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import PlayerTitle, { forgetPlayerLogos } from '../../components/player/PlayerTitle';
import { HOLD_MS } from '../../lib/logoBook';
import { Loading } from '../../components/player/overlays';
import { loadingView, CHECK_SERVER } from '../../lib/player/loadingModel';

// Title logo in the player (2026-12-25): the TMDB logo in place of the title
// text on the loading screen and in the top bar; the text otherwise.
vi.mock('../../components/Icon', () => ({ default: () => null }));

afterEach(() => { cleanup(); forgetPlayerLogos(); vi.useRealTimers(); });

const LOGO = '/abc.png';

describe('PlayerTitle', () => {
  it('no logo: plain text, no fixed slot, no image', () => {
    const { container } = render(<PlayerTitle title="Devara Part 1" logo={null} variant="load" />);
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('.plogo')).toBeNull();
    expect(container.textContent).toBe('Devara Part 1');
  });

  it('logo: the text holds the fixed slot until the image loads, then the logo shows', () => {
    const { container } = render(<PlayerTitle title="Devara Part 1" logo={LOGO} variant="load" />);
    const slot = container.querySelector('.plogo.plogo-load');
    expect(slot).not.toBeNull();
    expect(slot.classList.contains('is-shown')).toBe(false);
    expect(container.querySelector('.plogo-text').textContent).toBe('Devara Part 1');
    const img = container.querySelector('img.plogo-img');
    expect(img.getAttribute('src')).toBe(`https://image.tmdb.org/t/p/w500${LOGO}`);
    fireEvent.load(img);
    expect(container.querySelector('.plogo').classList.contains('is-shown')).toBe(true);
    // The slot is the same element before and after: nothing re-lays out.
    expect(container.querySelector('.plogo')).toBe(slot);
  });

  it('the film name stays the accessible text; the image is decorative', () => {
    const { container } = render(<PlayerTitle title="RRR" logo={LOGO} variant="bar" />);
    const img = container.querySelector('img');
    fireEvent.load(img);
    expect(img.getAttribute('alt')).toBe('');
    expect(img.getAttribute('aria-hidden')).toBe('true');
    expect(container.querySelector('.plogo-text').textContent).toBe('RRR');
    expect(container.querySelector('.plogo-text').getAttribute('aria-hidden')).toBeNull();
  });

  it('a logo that fails to load falls back to the text', () => {
    const { container } = render(<PlayerTitle title="RRR" logo={LOGO} variant="bar" />);
    // A cached copy without CORS headers fails the first load: retried plain once.
    fireEvent.error(container.querySelector('img'));
    expect(container.querySelector('img').getAttribute('crossorigin')).toBeNull();
    fireEvent.error(container.querySelector('img'));
    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toBe('RRR');
  });

  it('a logo that only loads plain still shows', () => {
    const { container } = render(<PlayerTitle title="RRR" logo={LOGO} variant="bar" />);
    expect(container.querySelector('img').getAttribute('crossorigin')).toBe('anonymous');
    fireEvent.error(container.querySelector('img'));
    fireEvent.load(container.querySelector('img'));
    expect(container.querySelector('.plogo').classList.contains('is-shown')).toBe(true);
  });

  it('a logo that arrives after mount is ignored: the slot never changes under the user', () => {
    const { container, rerender } = render(<PlayerTitle title="RRR" logo={undefined} variant="bar" />);
    rerender(<PlayerTitle title="RRR" logo={LOGO} variant="bar" />);
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('.plogo')).toBeNull();
  });

  // User 2026-12-25: the logo reloaded with the text first on every open.
  it('a logo decoded before shows at once when the bar mounts again, no text first', () => {
    const first = render(<PlayerTitle title="RRR" logo={LOGO} variant="bar" />);
    fireEvent.load(first.container.querySelector('img'));
    first.unmount();
    const { container } = render(<PlayerTitle title="RRR" logo={LOGO} variant="bar" />);
    expect(container.querySelector('.plogo').classList.contains('is-shown')).toBe(true);
    expect(container.querySelector('.plogo').classList.contains('is-holding')).toBe(false);
  });

  it('first open: the slot stays quiet for HOLD_MS, then a slow logo shows the text', () => {
    vi.useFakeTimers();
    const { container } = render(<PlayerTitle title="RRR" logo={LOGO} variant="load" />);
    const slot = container.querySelector('.plogo');
    expect(slot.classList.contains('is-holding')).toBe(true);
    // Screen readers still have the name.
    expect(container.querySelector('.plogo-text').textContent).toBe('RRR');
    act(() => { vi.advanceTimersByTime(HOLD_MS); });
    expect(container.querySelector('.plogo').classList.contains('is-holding')).toBe(false);
    expect(container.querySelector('.plogo').classList.contains('is-shown')).toBe(false);
  });

  it('first open: a logo that decodes inside the hold never shows the text', () => {
    vi.useFakeTimers();
    const { container } = render(<PlayerTitle title="RRR" logo={LOGO} variant="load" />);
    act(() => { vi.advanceTimersByTime(HOLD_MS / 2); });
    fireEvent.load(container.querySelector('img'));
    const slot = container.querySelector('.plogo');
    expect(slot.classList.contains('is-shown')).toBe(true);
    act(() => { vi.advanceTimersByTime(HOLD_MS); });
    expect(container.querySelector('.plogo').classList.contains('is-shown')).toBe(true);
  });

  it('loads through CORS so a dark logo can be tested, and never blocks', () => {
    const { container } = render(<PlayerTitle title="RRR" logo={LOGO} />);
    const img = container.querySelector('img');
    expect(img.getAttribute('crossorigin')).toBe('anonymous');
    expect(img.getAttribute('decoding')).toBe('async');
    expect(img.getAttribute('loading')).toBeNull();
  });
});

describe('Loading overlay title logo', () => {
  const view = loadingView({
    now: 1000, playAt: 0, title: 'Devara Part 1', sources: null, labels: {}, attempts: [],
    checks: [{ id: CHECK_SERVER, label: 'Chitram server', startedAt: 0 }],
  });
  it('shows the logo slot in .ov-name, keeps status and meta text', () => {
    const { container } = render(<Loading view={view} title="Devara Part 1" logo={LOGO} meta="S1 E2" onClose={() => {}} />);
    expect(container.querySelector('.ov-name .plogo-load img')).not.toBeNull();
    expect(container.querySelector('.ov-meta').textContent).toBe('S1 E2');
    expect(container.querySelector('.ov-status').textContent).toBe(view.headline);
  });
  it('the spinner is the loader ring', () => {
    const { container } = render(<Loading view={view} title="Devara Part 1" onClose={() => {}} />);
    const ring = container.querySelector('.ov-spinner');
    expect(ring.classList.contains('loader-ring')).toBe(true);
    expect(ring.getAttribute('aria-hidden')).toBe('true');
    expect(container.querySelector('.ov-name').textContent).toBe('Devara Part 1');
  });
});
