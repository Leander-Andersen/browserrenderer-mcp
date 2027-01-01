import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createStore, HITS_FILE, MAX_VALUE, STORE_DIR } from '../gateway/info-store.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'brmcp-store-'));
const HOUR = 3600000;
const DAY = 24 * HOUR;
const fileOf = (dataDir, key) => path.join(dataDir, STORE_DIR, `${crypto.createHash('sha256').update(key).digest('hex')}.json`);
const mode = (p) => fs.statSync(p).mode & 0o777;

function setup({ dataDir = tmp(), at = '2026-03-10T12:00:00Z', clock = { t: Date.parse(at) }, ...opts } = {}) {
  const logs = [];
  const store = createStore({ dataDir, now: () => clock.t, log: (m) => logs.push(m), ...opts });
  return { store, clock, logs, dataDir };
}
const again = (a, opts = {}) => setup({ dataDir: a.dataDir, clock: a.clock, ...opts });

test('entries survive a restart with the time the source answered, in private files', () => {
  const a = setup();
  a.store.put('info:x:07000000000001', { name: 'Melk', list: [1, 2] }, HOUR);
  const at = a.clock.t;
  a.clock.t += 1000;
  const b = again(a);
  assert.deepEqual(b.store.get('info:x:07000000000001'), { value: { name: 'Melk', list: [1, 2] }, at });
  assert.equal(b.store.get('info:x:other'), null);
  assert.equal(mode(path.join(a.dataDir, STORE_DIR)), 0o750);
  assert.equal(mode(fileOf(a.dataDir, 'info:x:07000000000001')), 0o640);
  assert.equal(b.store.view().entries, 1);
  assert.ok(b.store.view().bytes > 0);
  b.store.flush();
});

test('without a data directory everything stays in memory', () => {
  const { store, logs } = setup({ dataDir: null });
  store.put('a', { n: 1 }, HOUR);
  assert.equal(store.get('a').value.n, 1);
  assert.deepEqual([store.view().entries, store.view().hitsToday], [1, 1]);
  store.flush();
  assert.deepEqual(logs, []);
});

test('expired entries are not served, and are removed at start and as they are met', () => {
  const a = setup();
  a.store.put('short', 1, HOUR);
  a.store.put('met', 2, HOUR);
  a.store.put('long', 3, DAY);
  a.clock.t += HOUR;
  assert.equal(a.store.get('met'), null);
  assert.equal(fs.existsSync(fileOf(a.dataDir, 'met')), false);
  const b = again(a);
  assert.equal(fs.existsSync(fileOf(a.dataDir, 'short')), false);
  assert.equal(b.store.view().entries, 1);
  assert.equal(b.store.get('long').value, 3);
  a.clock.t += DAY;
  assert.equal(b.store.view().entries, 0);
  assert.equal(b.store.view().bytes, 0);
  b.store.flush();
});

test('at the entry limit the one used longest ago goes first', () => {
  const a = setup({ maxEntries: 3 });
  for (const k of ['a', 'b', 'c']) { a.store.put(k, k, 10 * DAY); a.clock.t += 2 * HOUR; }
  a.store.get('a');
  a.store.put('d', 'd', 10 * DAY);
  assert.equal(a.store.get('b'), null);
  assert.equal(fs.existsSync(fileOf(a.dataDir, 'b')), false);
  assert.equal(a.store.view().entries, 3);
  a.store.flush();
});

test('the order of use is kept across a restart', async () => {
  const a = setup();
  for (const k of ['a', 'b', 'c']) { a.store.put(k, k, 10 * DAY); a.clock.t += 2 * HOUR; }
  a.store.get('a');
  await new Promise((r) => setTimeout(r, 50)); // the file time is moved in the background
  a.store.flush();
  const b = again(a, { maxEntries: 2 });
  assert.equal(b.store.get('b'), null);
  assert.equal(b.store.get('a').value, 'a');
  assert.equal(b.store.get('c').value, 'c');
  b.store.flush();
});

test('the size limit counts what is saved', () => {
  const a = setup({ maxBytes: 3000 });
  for (const k of ['a', 'b', 'c']) a.store.put(k, 'x'.repeat(1000), DAY);
  assert.equal(a.store.get('a'), null);
  assert.equal(a.store.view().entries, 2);
  assert.ok(a.store.view().bytes <= 3000);
  a.store.put('huge', 'x'.repeat(5000), DAY);
  assert.equal(a.store.get('huge'), null);
  assert.equal(a.store.view().entries, 2);
  a.store.flush();
});

test('a value above the size for one file stays in memory and leaves no older file behind', () => {
  const a = setup();
  a.store.put('big', 'old', DAY);
  a.store.put('big', 'x'.repeat(MAX_VALUE + 1), DAY);
  assert.equal(a.store.get('big').value.length, MAX_VALUE + 1);
  assert.equal(fs.existsSync(fileOf(a.dataDir, 'big')), false);
  a.store.flush();
  assert.equal(again(a).store.get('big'), null);
});

test('broken, foreign and changed files are ignored and do not stop the start', () => {
  const a = setup();
  for (const k of ['good', 'cut', 'edited', 'moved']) a.store.put(k, { price: 10 }, DAY);
  const dir = path.join(a.dataDir, STORE_DIR);
  fs.writeFileSync(fileOf(a.dataDir, 'cut'), fs.readFileSync(fileOf(a.dataDir, 'cut'), 'utf8').slice(0, 20));
  fs.writeFileSync(fileOf(a.dataDir, 'edited'), fs.readFileSync(fileOf(a.dataDir, 'edited'), 'utf8').replace('"price":10', '"price":1'));
  fs.renameSync(fileOf(a.dataDir, 'moved'), fileOf(a.dataDir, 'someone-else'));
  fs.writeFileSync(fileOf(a.dataDir, 'null'), 'null');
  fs.writeFileSync(fileOf(a.dataDir, 'large'), 'x'.repeat(MAX_VALUE * 2));
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'mine');
  fs.writeFileSync(path.join(dir, HITS_FILE), '{nope');
  fs.mkdirSync(fileOf(a.dataDir, 'folder'));
  fs.writeFileSync(`${fileOf(a.dataDir, 'good')}.0123456789ab.tmp`, 'half');
  const b = again(a);
  assert.deepEqual(b.store.get('good').value, { price: 10 });
  for (const k of ['cut', 'edited', 'moved', 'someone-else', 'null', 'large', 'folder']) assert.equal(b.store.get(k), null, k);
  assert.equal(b.store.view().entries, 1);
  assert.equal(fs.readFileSync(path.join(dir, 'notes.txt'), 'utf8'), 'mine');
  assert.equal(fs.existsSync(`${fileOf(a.dataDir, 'good')}.0123456789ab.tmp`), false, 'left over from a crash');
  b.store.flush();
});

test('a file that changes while running is not served', () => {
  const a = setup();
  a.store.put('k', 1, DAY);
  const b = again(a);
  fs.writeFileSync(fileOf(a.dataDir, 'k'), '{}');
  assert.equal(b.store.get('k'), null);
  assert.deepEqual([b.store.view().entries, b.store.view().bytes], [0, 0]);
});

test('symlinks are never followed out of the directory', () => {
  const a = setup();
  a.store.put('k', 'inside', DAY);
  const outside = path.join(tmp(), 'outside.json');
  fs.renameSync(fileOf(a.dataDir, 'k'), outside);
  const before = fs.readFileSync(outside, 'utf8');
  fs.symlinkSync(outside, fileOf(a.dataDir, 'k'));
  const b = again(a);
  assert.equal(b.store.get('k'), null);
  b.store.put('k', 'new', DAY);
  assert.equal(fs.readFileSync(outside, 'utf8'), before);
  assert.equal(fs.lstatSync(fileOf(a.dataDir, 'k')).isFile(), true);
  b.store.flush();

  // the directory itself being a link: nothing is read or written there
  const dataDir = tmp();
  const elsewhere = tmp();
  fs.symlinkSync(elsewhere, path.join(dataDir, STORE_DIR));
  const c = setup({ dataDir });
  c.store.put('k', 1, DAY);
  c.store.get('k');
  c.store.flush();
  assert.deepEqual(fs.readdirSync(elsewhere), []);
  assert.equal(c.logs.length, 1);
});

test('a disk that cannot be written: works from memory and says so once, without keys', () => {
  const file = path.join(tmp(), 'not-a-dir');
  fs.writeFileSync(file, '');
  const a = setup({ dataDir: file });
  for (const k of ['info:secretcode1', 'info:secretcode2']) a.store.put(k, k, DAY);
  assert.equal(a.store.get('info:secretcode1').value, 'info:secretcode1');
  a.store.flush();
  assert.equal(a.logs.length, 1);
  assert.doesNotMatch(a.logs[0], /secretcode/);

  // goes wrong while running
  const b = setup();
  fs.rmSync(path.join(b.dataDir, STORE_DIR), { recursive: true });
  for (const k of ['info:secretcode1', 'info:secretcode2']) b.store.put(k, k, DAY);
  assert.equal(b.store.get('info:secretcode2').value, 'info:secretcode2');
  b.store.flush();
  assert.equal(b.logs.length, 1);
  assert.doesNotMatch(b.logs[0], /secretcode/);
});

test('changing what was put in or got out does not change what is saved', () => {
  const a = setup();
  const value = { list: [1] };
  a.store.put('k', value, DAY);
  value.list.push(2);
  a.store.get('k').value.list.push(3);
  assert.deepEqual(a.store.get('k').value, { list: [1] });
  a.store.put('bad', undefined, DAY);
  const loop = {};
  loop.loop = loop;
  a.store.put('bad', loop, DAY);
  a.store.put('bad', 1, 0);
  assert.equal(a.store.get('bad'), null);
  a.store.flush();
});

test('drop forgets by prefix, on disk too', () => {
  const a = setup();
  for (const k of ['info:a:1', 'info:a:2', 'info:b:1']) a.store.put(k, k, DAY);
  assert.equal(a.store.drop('info:a:'), 2);
  assert.equal(a.store.drop('info:a:'), 0);
  a.store.flush();
  const b = again(a);
  assert.equal(b.store.get('info:a:1'), null);
  assert.equal(b.store.get('info:b:1').value, 'info:b:1');
  b.store.flush();
});

test('hits are counted per Oslo day for 30 days and survive a restart', () => {
  const a = setup({ at: '2026-03-10T22:30:00Z' }); // 23:30 in Oslo
  a.store.put('k', 1, 90 * DAY);
  a.store.get('k');
  a.store.get('k');
  a.store.get('nothing');
  a.clock.t += HOUR; // 00:30 next day in Oslo, still the 10th in UTC
  a.store.get('k');
  assert.deepEqual([a.store.view().hitsToday, a.store.view().hits30], [1, 3]);
  a.store.flush();
  const b = again(a);
  assert.deepEqual([b.store.view().hitsToday, b.store.view().hits30], [1, 3]);
  a.clock.t += 29 * DAY;
  assert.equal(b.store.view().hits30, 1);
  a.clock.t += DAY;
  assert.equal(b.store.view().hits30, 0);
});

test('the hit counts are written debounced', async () => {
  const a = setup({ debounceMs: 30 });
  const file = path.join(a.dataDir, STORE_DIR, HITS_FILE);
  a.store.put('k', 1, DAY);
  a.store.get('k');
  assert.equal(fs.existsSync(file), false);
  await new Promise((r) => setTimeout(r, 120));
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { days: { '2026-03-10': 1 } });
});
