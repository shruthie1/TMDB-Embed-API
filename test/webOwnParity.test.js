'use strict';
// The web-own parity harness (tools/webOwnParity.js): the diff finds every lost fact, and one
// replayed server runs end to end when the recordings are on this machine.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { factsOf, diffFacts, lineFor, groupRows, findCase } = require('../tools/webOwnParity');

const row = (n, extra = {}) => ({ provider: 'srv', url: `https://cdn.example/${n}/master.m3u8`, quality: '1080p', languages: ['Telugu', 'Hindi'], subtitles: [{ lang: 'en', url: `https://cdn.example/${n}.vtt` }], ...extra });
const answer = (rows) => ({ status: 200, body: { streams: rows } });

test('same rows, same facts: no difference; own play markers are not a difference', () => {
  const vm = [row(1), row(2)];
  const own = [row(1, { playRoute: 'direct', vmProxy: 'none' }), row(2, { playRoute: 'direct', vmProxy: 'none' })];
  assert.deepStrictEqual(diffFacts(factsOf(own, 'srv'), factsOf(vm, 'srv')), []);
});

test('a lost language, subtitle, quality, header, row and order are each named', () => {
  const vm = [row(1), row(2), row(3, { headers: { Referer: 'https://a.example/' } })];
  const own = [row(2), row(1, { languages: ['Hindi'], subtitles: [], quality: '720p' })];
  const d = diffFacts(factsOf(own, 'srv'), factsOf(vm, 'srv')).join('\n');
  assert.match(d, /rows 2 vs 3/);
  assert.match(d, /own lacks https:\/\/cdn\.example\/3/);
  assert.match(d, /order differs/);
  assert.match(d, /row 1 langs \["Hindi"\] vs \["Hindi","Telugu"\]/);
  assert.match(d, /row 1 subs \[\] vs/);
  assert.match(d, /row 1 quality "720p" vs "1080p"/);
});

test('headers inside a proxy url count as headers; other row fields are compared with values', () => {
  const prox = (h) => `http://fixture.local/m3u8-proxy?url=${encodeURIComponent('https://cdn.example/1/master.m3u8')}&headers=${encodeURIComponent(JSON.stringify(h))}`;
  const vm = [row(1, { url: prox({ Referer: 'https://a.example/' }), languageSource: 'ts-pmt' })];
  const own = [row(1, { url: prox({}) })];
  const d = diffFacts(factsOf(own, 'srv'), factsOf(vm, 'srv')).join('\n');
  assert.match(d, /row 1 headers \{\} vs \{"Referer":"https:\/\/a\.example\/"\}/);
  assert.match(d, /row 1 languageSource absent vs "ts-pmt"/);
});

test('rows of other servers are ignored, and per-row messages are grouped', () => {
  assert.strictEqual(factsOf([row(1), { ...row(2), provider: 'other' }], 'srv').length, 1);
  assert.deepStrictEqual(groupRows(['row1 x', 'row3 x', 'row2 y']), ['rows 1,3 x', 'row 2 y']);
  const line = lineFor('srv', { first: answer([row(1)]), net: { misses: 0 } }, { first: answer([row(1)]), next: answer([row(1)]), net: { misses: 0 } });
  assert.match(line, /^srv\s+same \(1 rows\)$/);
  const lost = lineFor('srv', { first: answer([]), net: { misses: 0 } }, { first: answer([]), next: answer([row(1)]), net: { misses: 0 } });
  assert.match(lost, /vs VM settled: rows 0 vs 1/);
});

const fixtures = path.join(os.homedir(), '.chitram-fixtures');
const replayTool = path.join(fixtures, 'work', 'replay', 'tool', 'intercept.js');
const haveReplay = fs.existsSync(replayTool) && findCase('silverline');

test('one replayed server end to end: own (VERCEL=1, VM unreachable) and VM runs, no network', { skip: haveReplay ? false : 'recordings not on this machine', timeout: 240000 }, () => {
  const save = fs.mkdtempSync(path.join(os.tmpdir(), 'web-own-parity-test-'));
  const r = spawnSync(process.execPath, [path.join(__dirname, '..', 'tools', 'webOwnParity.js'), '--only', 'silverline', '--no-run-a', '--save', save], { encoding: 'utf8', timeout: 230000 });
  assert.strictEqual(r.status, 0, r.stderr);
  const line = r.stdout.split('\n').find((l) => l.startsWith('silverline'));
  assert.ok(line && !/run failed/.test(line), r.stdout);
  const own = JSON.parse(fs.readFileSync(path.join(save, 'silverline.0.own.json'), 'utf8'));
  assert.strictEqual(own.platform, 'vercel');
  assert.strictEqual(own.capabilities.childProcesses, false);
  assert.strictEqual(own.capabilities.persistentMemory, false);
  assert.match(own.first.headers['x-own-streams'], /vm=down/);
  assert.strictEqual(own.net.netAttempts, 0);
  assert.match(r.stdout, /network refused by noNetwork: 0 attempts/);
  fs.rmSync(save, { recursive: true, force: true });
});
