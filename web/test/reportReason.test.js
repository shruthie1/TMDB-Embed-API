import { describe, it, expect, beforeEach } from 'vitest';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { reportReason } from '../lib/player/directRoute';

// The live server's dead-host rule, unchanged (lib/media/deadHosts.js).
const require = createRequire(import.meta.url);
const deadHosts = require('../../lib/media/deadHosts.js');

const HOST = 'cdn.example.net';
const report = (file, reason) => deadHosts.noteReport({ ok: false, mediaIdentity: `${HOST}/${file}.m3u8`, reason });

describe('a direct failure before the frame is not host evidence for other viewers', () => {
  beforeEach(() => deadHosts.reset());

  it('direct, no frame: http NNN becomes direct NNN', () => {
    expect(reportReason('http 403', { direct: true, framed: false })).toBe('direct 403');
    expect(reportReason('switch: http 410', { direct: true, framed: false })).toBe('switch: direct 410');
  });

  it('proxied plays, mid-film failures and other reasons are unchanged', () => {
    expect(reportReason('http 403', { direct: false, framed: false })).toBe('http 403');
    expect(reportReason('http 403', { direct: true, framed: true })).toBe('http 403');
    expect(reportReason('runtime mismatch (90m vs 160m)', { direct: true, framed: false })).toBe('runtime mismatch (90m vs 160m)');
    expect(reportReason(undefined, { direct: true, framed: false })).toBe(undefined);
    expect(reportReason('http 403')).toBe('http 403');
  });

  it('two viewers whose direct plays were refused do not mark the host dead', () => {
    report('a', reportReason('http 403', { direct: true, framed: false }));
    report('b', reportReason('http 403', { direct: true, framed: false }));
    expect(deadHosts.isDead(`https://${HOST}/c.m3u8`)).toBeFalsy();
  });

  it('the same reports unchanged (proxied or mid-film) still mark it dead, as before', () => {
    report('a', reportReason('http 403', { direct: false, framed: false }));
    report('b', reportReason('http 403', { direct: true, framed: true }));
    expect(deadHosts.isDead(`https://${HOST}/c.m3u8`)).toBeTruthy();
  });

  it('Player sends every failure report through reportReason, with the failed switch row', () => {
    const src = readFileSync(new URL('../components/Player.jsx', import.meta.url), 'utf8');
    expect(src).toMatch(/reason: reportReason\(r\.reason, reportRouteRef\.current\(row\)\)/);
    expect(src).toMatch(/reason: `switch: \$\{reason\}` \}, failed\);/);
    expect(src.match(/reportPlayback\(/g).length).toBe(2); // reportFailure and the ok report
  });
});
