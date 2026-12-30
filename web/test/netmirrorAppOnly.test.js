import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

// Owner rule R8: NetMirror runs only from the app. The browser never asks for
// NetMirror rows itself, whatever an admin sets on its record (surfaces.web).
// Rows the server sends keep working (web/lib/backend.js reads their ids).
const WEB = path.join(__dirname, '..');
const files = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  const p = path.join(dir, e.name);
  if (e.isDirectory()) return files(p);
  return /\.(js|jsx)$/.test(e.name) ? [p] : [];
});
const code = ['lib', 'components', 'app'].flatMap((d) => files(path.join(WEB, d)))
  .map((p) => ({ p: path.relative(WEB, p), src: fs.readFileSync(p, 'utf8') }));

describe('NetMirror never runs in the browser (R8)', () => {
  it('no web code asks the server for NetMirror rows by provider', () => {
    const hits = code.filter(({ src }) => /provider\s*:\s*['"]netmirror['"]/i.test(src)).map(({ p }) => p);
    expect(hits).toEqual([]);
  });

  it('no NetMirror lookup hook exists or is imported', () => {
    expect(fs.existsSync(path.join(WEB, 'lib/player/useNetmirrorSources.js'))).toBe(false);
    const hits = code.filter(({ src }) => /useNetmirrorSources/.test(src)).map(({ p }) => p);
    expect(hits).toEqual([]);
  });
});
