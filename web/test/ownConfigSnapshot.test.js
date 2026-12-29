// Recheck N4 (next.config.mjs snapshotServedConfig): a switch-on `next build`
// reads API_ORIGIN/api/resolve-config once and writes it beside the build, so a
// cold instance with the VM down starts from the config as of the deploy
// (lib/web/hostConfig.js). A build that cannot read it fails; it never ships without one.
import { describe, it, expect, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

async function mod() {
  vi.stubEnv('WEB_OWN_STREAMS', '1');
  vi.resetModules();
  return import('../next.config.mjs');
}
afterEach(() => { vi.unstubAllEnvs(); });
const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'own-snap-')), 'own-served-config.json');
const DOC = { version: 99, providers: [{ id: 'hubcloud', state: 'off' }], revision: 'r1' };

describe('build snapshot of the served config', () => {
  it('writes the served document, asked once with no credential', async () => {
    const { snapshotServedConfig } = await mod();
    const asked = [];
    const file = tmp();
    await snapshotServedConfig({ origin: 'http://vm.example:8790/', file,
      fetchImpl: async (u, init) => { asked.push([String(u), init.headers]); return new Response(JSON.stringify(DOC), { status: 200 }); } });
    expect(asked).toEqual([['http://vm.example:8790/api/resolve-config', { accept: 'application/json' }]]);
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual(DOC);
  });

  it('fails loudly on a VM that is down, a bad status or no providers list, and writes nothing', async () => {
    const { snapshotServedConfig } = await mod();
    for (const fetchImpl of [async () => { throw new Error('ECONNREFUSED'); }, async () => new Response('x', { status: 500 }),
      async () => new Response('{"hello":1}', { status: 200 })]) {
      const file = tmp();
      await expect(snapshotServedConfig({ origin: 'http://vm.example', file, fetchImpl })).rejects.toThrow(/build snapshot/);
      expect(fs.existsSync(file)).toBe(false);
    }
    await expect(snapshotServedConfig({ origin: '', file: tmp(), fetchImpl: async () => new Response('{}') })).rejects.toThrow(/API_ORIGIN/);
  });

  it('the snapshot is packed with the own routes; importing the config outside a build asks nothing', async () => {
    const asked = [];
    vi.stubGlobal('fetch', async (u) => { asked.push(String(u)); return new Response('{}'); });
    try {
      const cfg = (await mod()).default;
      const inc = cfg.experimental.outputFileTracingIncludes['/api/streams/**'];
      expect(inc).toContain('./.next-own/served-config.json');
      expect(asked).toEqual([]);
    } finally { vi.unstubAllGlobals(); }
  });
});
