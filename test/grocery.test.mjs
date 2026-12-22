import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createGrocery, SAVE_MS, PAGE_SIZE } from '../gateway/grocery.mjs';
import { createStore } from '../gateway/info-store.mjs';
import { createMeter } from '../gateway/info-meter.mjs';

const ITEM = { code: '7090000000014', name: 'Testmelk', brand: '', category: '', price: 20, unitPrice: 20, store: 'Meny' };

function setup({ search, ready = true, store, meterCfg = {}, ...rest } = {}) {
  let t = Date.parse('2026-12-22T12:00:00Z');
  const asked = [];
  const kassalapp = { ready, search: async (a) => { asked.push(a); return search ? search(a) : { status: 'ok', items: [ITEM], more: true }; } };
  const now = () => t;
  const meter = createMeter({ cfg: meterCfg, now });
  const grocery = createGrocery({ kassalapp, meter, store: store === undefined ? createStore({ now }) : store, now, ...rest });
  const call = async (query, res = new EventEmitter()) => {
    let out = null;
    const ctx = { res, fail: (status, error) => { out = { status, body: { error } }; }, json: (status, body) => { out = { status, body }; } };
    await grocery.handle(new URLSearchParams(query), ctx);
    return out;
  };
  return { grocery, call, asked, later: (ms) => { t += ms; } };
}

test('only q and page, checked strictly', async () => {
  const { call, asked } = setup();
  for (const bad of ['', 'q=ab', 'q=%20ab%20%20', `q=${'x'.repeat(101)}`, 'q=me%0Alk', 'q=melk%00', 'q=melk&x=1', 'q=melk&q=ost',
    'q=melk&page=0', 'q=melk&page=21', 'q=melk&page=1.5', 'q=melk&page=', 'q=melk&page=1&page=2']) {
    assert.equal((await call(bad)).status, 400, bad);
  }
  assert.equal(asked.length, 0);
  assert.equal((await call(`q=${'x'.repeat(100)}&page=20`)).status, 200);
});

test('answers, then serves the saved answer for 6 hours', async () => {
  const { call, asked, later } = setup();
  const first = await call('q=%20Test%20%20Melk%20');
  assert.deepEqual(first, { status: 200, body: { status: 'ok', items: [ITEM], more: true, at: '2026-12-22T12:00:00.000Z' } });
  assert.deepEqual([asked[0].text, asked[0].page], ['Test Melk', 1]);
  later(SAVE_MS - 1);
  assert.deepEqual(await call('q=test+melk&page=1'), first);
  assert.equal(asked.length, 1);
  await call('q=test+melk&page=5');
  assert.equal(asked.length, 2);
  later(1);
  assert.equal((await call('q=test+melk')).body.at, '2026-12-22T18:00:00.000Z');
  assert.equal(asked.length, 3);
});

test('empty lists are saved, failures are not', async () => {
  const empty = setup({ search: () => ({ status: 'ok', items: [], more: false }) });
  await empty.call('q=melk');
  await empty.call('q=melk');
  assert.equal(empty.asked.length, 1);
  for (const status of ['error', 'limit']) {
    const store = createStore();
    const s = setup({ store, search: () => ({ status }) });
    const r = await s.call('q=melk');
    assert.deepEqual([r.body.status, r.body.items, r.body.more], [status, [], false]);
    assert.equal(store.view().entries, 0);
  }
});

test('no key, switched off, daily limit, no store, last page', async () => {
  const none = setup({ ready: false });
  assert.equal(none.grocery.ready, false);
  assert.equal((await none.call('q=melk')).body.status, 'setup');
  assert.equal(none.asked.length, 0);
  assert.equal((await setup({ meterCfg: { enabled: { kassalapp: false } } }).call('q=melk')).body.status, 'off');
  assert.equal((await setup({ meterCfg: { limits: { kassalapp: 0 } } }).call('q=melk')).body.status, 'limit');
  const bare = setup({ store: null });
  assert.equal((await bare.call('q=melk')).body.status, 'ok');
  await bare.call('q=melk');
  assert.equal(bare.asked.length, 2);
  assert.equal((await bare.call('q=melk&page=20')).body.more, false);
});

test('a client that goes away stops the search, and nothing is answered or saved', async () => {
  const store = createStore();
  const res = new EventEmitter();
  let signal;
  const s = setup({
    store,
    search: (a) => { signal = a.signal; res.emit('close'); return { status: 'error', skipped: true }; },
  });
  assert.equal(await s.call('q=melk', res), null);
  assert.equal(signal.aborted, true);
  assert.equal(store.view().entries, 0);
});

const rows = (n, from = 0) => Array.from({ length: n }, (_, i) => ({ ...ITEM, name: `Vare ${from + i}` }));

test('one upstream request feeds four pages; the fifth asks again', async () => {
  const s = setup({ search: ({ page }) => ({ status: 'ok', items: rows(100, (page - 1) * 100), more: page < 2 }) });
  const at = async (page) => {
    const { body } = await s.call(`q=melk&page=${page}`);
    return [body.items.length, body.items[0]?.name, body.more];
  };
  for (const page of [1, 2, 3, 4]) assert.deepEqual(await at(page), [PAGE_SIZE, `Vare ${(page - 1) * 25}`, true]);
  assert.equal(s.asked.length, 1);
  assert.deepEqual(await at(5), [25, 'Vare 100', true]);
  assert.deepEqual(await at(8), [25, 'Vare 175', false]);
  assert.deepEqual(s.asked.map((a) => a.page), [1, 2]);
});

test('short lists: the last one in pages of 25, one with more to come shared over four pages', async () => {
  const last = setup({ search: () => ({ status: 'ok', items: rows(30), more: false }) });
  const sizes = async (s) => {
    const out = [];
    for (const page of [1, 2, 3, 4]) { const { body } = await s.call(`q=melk&page=${page}`); out.push([body.items.length, body.more]); }
    return out;
  };
  assert.deepEqual(await sizes(last), [[25, true], [5, false], [0, false], [0, false]]);
  const dropped = setup({ search: () => ({ status: 'ok', items: rows(97), more: true }) });
  assert.deepEqual(await sizes(dropped), [[25, true], [25, true], [25, true], [22, true]]);
  assert.equal(last.asked.length + dropped.asked.length, 2);
});
