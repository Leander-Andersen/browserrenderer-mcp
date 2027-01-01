import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createMeter, METER_FILE, PAUSE_MS, PER_MINUTE, SOURCE_LABELS } from '../gateway/info-meter.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'brmcp-meter-'));
const answer = (status, extra = {}) => async () => ({ status, ...extra });
const row = (m, id) => m.view().find((r) => r.id === id);
const HOUR = 3600000;

function setup({ cfg = {}, dataDir = tmp(), at = '2026-03-10T12:00:00Z' } = {}) {
  const clock = { t: Date.parse(at) };
  const logs = [];
  const meter = createMeter({ cfg, dataDir, now: () => clock.t, log: (m) => logs.push(m) });
  return { meter, clock, logs, dataDir };
}

test('counts per outcome, passes the answer on and keeps the hints to itself', async () => {
  const { meter } = setup();
  assert.deepEqual(await meter.run('icecat', answer('ok', { info: { name: 'x' } })), { status: 'ok', info: { name: 'x' } });
  await meter.run('icecat', answer('not_found'));
  await meter.run('icecat', answer('restricted'));
  assert.deepEqual(await meter.run('icecat', answer('error', { error: 'HTTP 500' })), { status: 'error' });
  await meter.run('icecat', answer('setup'));
  await meter.run('icecat', answer('not_found', { skipped: true }));
  const r = row(meter, 'icecat');
  assert.deepEqual([r.today, r.ok, r.notFound, r.restricted, r.errors], [4, 1, 1, 1, 1]);
  assert.deepEqual([r.found30, r.answered30], [1, 3]);
  assert.deepEqual(r.lastError, { message: 'HTTP 500', at: '2026-03-10T12:00:00.000Z' });
  meter.flush();
});

test('view: known sources, labels, on, set up, limit', () => {
  const { meter } = setup({ cfg: { enabled: { openfacts: false }, limits: { upcitemdb: 90 }, icecat: { token: '', shopname: '' } } });
  assert.deepEqual(meter.view().map((r) => [r.id, r.label, r.on, r.configured, r.limit]), [
    ['icecat', 'Icecat', true, false, null], ['openfacts', 'Open Facts databases', false, true, null],
    ['kassalapp', 'Kassalapp', true, false, null], ['upcitemdb', 'UPCitemdb', true, true, 90],
  ]);
  assert.equal(row(setup({ cfg: { kassalapp: { token: 'k' } } }).meter, 'kassalapp').configured, true);
  assert.equal(row(setup({ cfg: { icecat: { token: 't', shopname: '' } } }).meter, 'icecat').configured, true);
});

test('off and the daily limit answer without calling, also with lookups in flight', async () => {
  const { meter } = setup({ cfg: { enabled: { icecat: false }, limits: { upcitemdb: 2 } } });
  let calls = 0;
  const fn = async () => { calls++; return { status: 'ok' }; };
  assert.deepEqual(await meter.run('icecat', fn), { status: 'off' });
  const all = await Promise.all([1, 2, 3, 4].map(() => meter.run('upcitemdb', fn)));
  assert.deepEqual(all.map((r) => r.status), ['ok', 'ok', 'limit', 'limit']);
  assert.equal(calls, 2);
  assert.equal(row(meter, 'upcitemdb').today, 2);
  meter.flush();
});

test('a new day starts at Oslo midnight and the month total goes on', async () => {
  const { meter, clock } = setup({ cfg: { limits: { upcitemdb: 1 } }, at: '2026-03-10T22:30:00Z' }); // 23:30 in Oslo
  await meter.run('upcitemdb', answer('ok'));
  assert.equal((await meter.run('upcitemdb', answer('ok'))).status, 'limit');
  clock.t += HOUR; // 00:30 next day in Oslo, still the 10th in UTC
  assert.equal(row(meter, 'upcitemdb').today, 0);
  assert.equal((await meter.run('upcitemdb', answer('not_found'))).status, 'not_found');
  assert.deepEqual([row(meter, 'upcitemdb').found30, row(meter, 'upcitemdb').answered30], [1, 2]);
  meter.flush();
});

test('a limit answer pauses UPCitemdb until the next day and the others for 10 minutes', async () => {
  const { meter, clock } = setup();
  await meter.run('upcitemdb', answer('limit'));
  await meter.run('openfacts', answer('limit'));
  assert.equal(row(meter, 'upcitemdb').paused, true);
  assert.equal(row(meter, 'upcitemdb').lastError.message, 'limit reached');
  clock.t += PAUSE_MS - 1000;
  assert.equal((await meter.run('openfacts', answer('ok'))).status, 'limit');
  clock.t += 2000;
  assert.equal((await meter.run('openfacts', answer('ok'))).status, 'ok');
  assert.equal((await meter.run('upcitemdb', answer('ok'))).status, 'limit');
  clock.t += 24 * HOUR;
  assert.equal((await meter.run('upcitemdb', answer('ok'))).status, 'ok');
  // the per-minute limit is short
  await meter.run('upcitemdb', answer('limit', { retryMs: 60000 }));
  clock.t += 61000;
  assert.equal((await meter.run('upcitemdb', answer('ok'))).status, 'ok');
  meter.flush();
});

test('counters, pauses and the last error survive a restart; 30 days are kept', async () => {
  const a = setup();
  await a.meter.run('icecat', answer('ok'));
  await a.meter.run('upcitemdb', answer('limit'));
  a.meter.flush();
  const b = setup({ dataDir: a.dataDir });
  assert.equal(row(b.meter, 'icecat').today, 1);
  assert.equal(row(b.meter, 'upcitemdb').paused, true);
  assert.equal(row(b.meter, 'upcitemdb').lastError.message, 'limit reached');
  b.clock.t += 29 * 24 * HOUR;
  assert.equal(row(b.meter, 'icecat').answered30, 1);
  b.clock.t += 24 * HOUR;
  assert.equal(row(b.meter, 'icecat').answered30, 0);
  await b.meter.run('icecat', answer('ok'));
  b.meter.flush();
  assert.equal(Object.keys(JSON.parse(fs.readFileSync(path.join(a.dataDir, METER_FILE), 'utf8')).days).length, 1);
});

test('writes are debounced', async () => {
  const dataDir = tmp();
  const meter = createMeter({ dataDir, debounceMs: 30 });
  await meter.run('icecat', answer('ok'));
  assert.equal(fs.existsSync(path.join(dataDir, METER_FILE)), false);
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(JSON.parse(fs.readFileSync(path.join(dataDir, METER_FILE), 'utf8')).days !== undefined, true);
});

test('never throws: broken file, unwritable directory, failing or odd lookups', async () => {
  for (const junk of ['{nope', '[]', 'null', '{"days":{"2026-03-10":{"icecat":{"asked":"many"}},"x":1},"last":{"icecat":5},"paused":[]}']) {
    const dataDir = tmp();
    fs.writeFileSync(path.join(dataDir, METER_FILE), junk);
    const { meter } = setup({ dataDir });
    assert.equal(row(meter, 'icecat').today, 0);
    assert.equal((await meter.run('icecat', answer('ok'))).status, 'ok');
    meter.flush();
  }
  const file = path.join(tmp(), 'not-a-dir');
  fs.writeFileSync(file, '');
  const { meter, logs } = setup({ dataDir: file });
  assert.equal((await meter.run('icecat', answer('ok'))).status, 'ok');
  meter.flush();
  assert.ok(logs.some((l) => /could not save/.test(l)));
  assert.deepEqual(await meter.run('icecat', async () => { throw new Error('boom https://a.example?key=1'); }), { status: 'error' });
  assert.equal(row(meter, 'icecat').lastError.message, 'failed');
  assert.deepEqual(await meter.run('icecat', async () => undefined), { status: 'error' });
  assert.deepEqual(await meter.run('icecat', async () => { const e = new Error('x'); e.name = 'TimeoutError'; throw e; }), { status: 'error' });
  assert.equal(row(meter, 'icecat').lastError.message, 'timeout');
  meter.flush();
});

test('the last error never holds a url or a key', async () => {
  const { meter, dataDir } = setup({ cfg: { icecat: { token: 'FAKE-TOKEN-abc', shopname: 'fakeshop' } } });
  await meter.run('icecat', answer('error', { error: 'fakeshop FAKE-TOKEN-abc refused by https://live.icecat.biz/api?app_key=zzz' }));
  meter.flush();
  for (const text of [JSON.stringify(meter.view()), fs.readFileSync(path.join(dataDir, METER_FILE), 'utf8')]) {
    assert.doesNotMatch(text, /FAKE-TOKEN|fakeshop|app_key|https:/);
  }
});

test('the limit per minute: a sliding window that neither counts as asked nor pauses', async () => {
  assert.deepEqual(PER_MINUTE, { openfacts: 14, upcitemdb: 5, kassalapp: 55 });
  const { meter, clock } = setup();
  let calls = 0;
  const fn = async () => { calls++; return { status: 'ok' }; };
  await meter.run('upcitemdb', fn);
  clock.t += 30000;
  const all = await Promise.all([1, 2, 3, 4, 5, 6].map(() => meter.run('upcitemdb', fn)));
  assert.deepEqual(all.map((r) => r.status), ['ok', 'ok', 'ok', 'ok', 'limit', 'limit']);
  assert.equal(calls, 5);
  assert.deepEqual([row(meter, 'upcitemdb').today, row(meter, 'upcitemdb').paused, row(meter, 'upcitemdb').lastError], [5, false, null]);
  clock.t += 30000; // the first call is a minute old, the other four are not
  assert.equal((await meter.run('upcitemdb', fn)).status, 'ok');
  assert.equal((await meter.run('upcitemdb', fn)).status, 'limit');
  // a source without a limit per minute
  for (let i = 0; i < 100; i++) assert.equal((await meter.run('icecat', fn)).status, 'ok');
  meter.flush();
});

test('the limit per minute can be set, and a call that asked nothing does not use it', async () => {
  const { meter } = setup({ cfg: { perMinute: { openfacts: 1 } } });
  await meter.run('openfacts', answer('not_found', { skipped: true }));
  await meter.run('openfacts', answer('setup'));
  assert.equal((await meter.run('openfacts', answer('ok'))).status, 'ok');
  assert.equal((await meter.run('openfacts', answer('ok'))).status, 'limit');
  meter.flush();
});

test('a limit answer from Kassalapp pauses it for the time it gives, else 10 minutes', async () => {
  const { meter, clock } = setup();
  await meter.run('kassalapp', answer('limit', { retryMs: 30000 }));
  clock.t += 29000;
  assert.equal((await meter.run('kassalapp', answer('ok'))).status, 'limit');
  clock.t += 2000;
  assert.equal((await meter.run('kassalapp', answer('ok'))).status, 'ok');
  await meter.run('kassalapp', answer('limit'));
  clock.t += PAUSE_MS - 1000;
  assert.equal(row(meter, 'kassalapp').paused, true);
  clock.t += 2000;
  assert.equal(row(meter, 'kassalapp').paused, false);
  meter.flush();
});

test('the Kassalapp token never ends up in the last error', async () => {
  const { meter } = setup({ cfg: { kassalapp: { token: 'FAKE-KASSAL-123' } } });
  await meter.run('kassalapp', answer('error', { error: 'token FAKE-KASSAL-123 refused' }));
  assert.doesNotMatch(JSON.stringify(meter.view()), /FAKE-KASSAL/);
  meter.flush();
});

test('a counter file with the old source names loads', async () => {
  const dataDir = tmp();
  const c = { asked: 3, ok: 2, notFound: 1, restricted: 0, errors: 0 };
  fs.writeFileSync(path.join(dataDir, METER_FILE), JSON.stringify({
    days: { '2026-03-10': { icecat: c, openfoodfacts: c, openproductsfacts: c } },
    last: { openfoodfacts: { message: 'x', at: '2026-03-10T10:00:00Z' } },
    paused: { openproductsfacts: { until: 9e15, day: '' } },
  }));
  const { meter, logs } = setup({ dataDir });
  assert.deepEqual(meter.view().map((r) => r.id), Object.keys(SOURCE_LABELS));
  assert.equal(row(meter, 'icecat').today, 3);
  assert.equal(row(meter, 'openfacts').today, 0);
  assert.equal((await meter.run('openfacts', answer('ok'))).status, 'ok');
  assert.deepEqual(logs, []);
  meter.flush();
});
