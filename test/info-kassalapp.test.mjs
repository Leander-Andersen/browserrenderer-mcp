import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createKassalapp, SEARCH_SIZE } from '../gateway/info-kassalapp.mjs';
import { cleanInfo } from '../gateway/info.mjs';

const fixture = (n) => JSON.parse(fs.readFileSync(new URL(`./fixtures/kassalapp/${n}.json`, import.meta.url), 'utf8'));
const EAN = fixture('ean');
const CODE = EAN.data.ean;
const TOKEN = 'secret-test-key';
const NOW = Date.parse('2026-12-22T12:00:00Z');
const q = (digits = CODE, extra = {}) => ({ digits, g14: digits.padStart(14, '0'), search: '', brand: '', model: '', ...extra });
const reply = (body, status = 200, headers = {}) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers });

function setup(answer, opts = {}) {
  const calls = [];
  const logs = [];
  const fetchImpl = async (url, init) => { calls.push({ url, init }); return answer(url, init); };
  const k = createKassalapp({ cfg: { token: TOKEN }, fetchImpl, log: (m) => logs.push(m), now: () => NOW, ...opts });
  // The token goes in the header and nowhere else.
  const clean = (result) => {
    for (const c of calls) {
      assert.ok(!c.url.includes(TOKEN));
      assert.equal(new URL(c.url).host, 'kassal.app');
      assert.equal(c.init.headers.authorization, `Bearer ${TOKEN}`);
    }
    assert.ok(!JSON.stringify([result, logs]).includes(TOKEN));
  };
  return { k, calls, logs, clean };
}
const changed = (f) => { const x = structuredClone(EAN); f(x.data); return x; };
const lookup = async (body, status, headers, query = q()) => {
  const s = setup(() => reply(body, status, headers));
  const r = await s.k.lookup(query);
  s.clean(r);
  return r;
};

test('without a token nothing is asked', async () => {
  const s = setup(() => reply(EAN), { cfg: {} });
  assert.equal(s.k.ready, false);
  assert.deepEqual(await s.k.lookup(q()), { status: 'setup' });
  assert.deepEqual(await s.k.search({ text: 'melk' }), { status: 'setup' });
  assert.equal(s.calls.length, 0);
});

test('lookup: product data, one price per store, current before old before none', async () => {
  const s = setup(() => reply(EAN));
  assert.equal(s.k.ready, true);
  const r = await s.k.lookup(q());
  s.clean(r);
  assert.equal(s.calls[0].url, `https://kassal.app/api/v1/products/ean/${CODE}`);
  assert.equal(s.calls[0].init.redirect, 'manual');
  assert.equal(r.status, 'ok');
  const i = cleanInfo(r.info);
  assert.deepEqual([i.name, i.brand, i.mpn, i.category, i.description, i.attribution], ['Testmelk 1l', 'Testmerke', '', 'Melk', 'Frisk testmelk.', 'Kassalapp']);
  assert.deepEqual(i.gtins, [CODE]);
  assert.equal(i.link, 'https://kassal.app/vare/1-testmelk');
  assert.deepEqual(i.images, []);
  assert.deepEqual(i.specGroups, [
    { name: 'Ingredients', rows: [['Ingredients', 'Melk, vitamin D']] },
    { name: 'Allergens', rows: [['Contains', 'Melk'], ['May contain', 'Nøtter']] },
    { name: 'Nutrition', rows: [['Energi', '264 kJ'], ['Fett', '3.5 g']] },
  ]);
  assert.doesNotMatch(JSON.stringify(r.info), /100 g|images\.example/);
  assert.deepEqual(r.prices.map((p) => [p.code, p.price, p.date, p.old]), [
    ['SPAR_NO', 27.9, '2026-12-20', false], ['MENY_NO', 29.5, '2026-12-22', false],
    ['KIWI', 21.9, '2023-04-14', true], ['COOP_NO', 23.9, '2023-01-30', true],
    ['JOKER_NO', null, '', true],
  ]);
  assert.deepEqual(r.prices[1], { store: 'Meny_No', code: 'MENY_NO', price: 29.5, unitPrice: 29.5, date: '2026-12-22', url: 'https://shop.example/meny_no/1', old: false });
});

test('a price is old after 30 days', async () => {
  const at = async (date) => (await lookup(changed((d) => { d.products = [{ ...d.products[0], current_price: { price: 1, date } }]; }))).prices[0];
  assert.equal((await at('2026-11-22')).old, false);
  assert.equal((await at('2026-11-21')).old, true);
  assert.deepEqual([(await at('soon')).old, (await at(undefined)).date], [true, '']);
});

test('store and current_price as object, list or null', async () => {
  const shaped = (f) => lookup(changed((d) => { d.products = [f(d.products[0])]; }));
  const listed = await shaped((p) => ({ ...p, store: [p.store], current_price: [p.current_price] }));
  assert.deepEqual(listed.prices.map((p) => [p.code, p.price]), [['MENY_NO', 29.5]]);
  const unpriced = await shaped((p) => ({ ...p, current_price: null }));
  assert.deepEqual(unpriced.prices.map((p) => [p.code, p.price, p.unitPrice, p.date]), [['MENY_NO', null, null, '']]);
  assert.deepEqual((await shaped((p) => ({ ...p, store: null }))).prices, []);
  assert.deepEqual((await shaped((p) => ({ ...p, store: [], current_price: [] }))).prices, []);
});

test('brand falls back to the vendor; a medicine has no description; no kassal.app link uses the store', async () => {
  const r = await lookup(changed((d) => {
    for (const p of d.products) { p.brand = null; p.kassalapp = null; }
    d.products[1].is_medicine = true;
  }));
  assert.equal(r.info.brand, 'Testmeieriet AS');
  assert.equal(r.info.description, '');
  assert.equal(r.info.link, 'https://shop.example/meny_no/1');
});

test('unknown, another code, no code, brand and model', async () => {
  assert.deepEqual(await lookup({ message: 'No query results for model [x]' }, 404), { status: 'not_found' });
  assert.equal((await lookup(changed((d) => { d.ean = '4006381333931'; }))).status, 'not_found');
  assert.equal((await lookup(changed((d) => { d.ean = null; }))).status, 'not_found');
  assert.equal((await lookup(changed((d) => { d.products = []; }))).status, 'not_found');
  const s = setup(() => reply(EAN));
  assert.deepEqual(await s.k.lookup({ digits: '', g14: '', brand: 'A', model: 'B' }), { status: 'not_found', skipped: true });
  assert.equal(s.calls.length, 0);
});

test('the code is sent in its usual form', async () => {
  for (const [typed, sent] of [['96385074', '96385074'], ['036000291452', '0036000291452'], [`0${CODE}`, CODE]]) {
    const s = setup(() => reply({}, 404));
    await s.k.lookup(q(typed));
    assert.equal(s.calls[0].url, `https://kassal.app/api/v1/products/ean/${sent}`);
  }
});

test('refused key, server trouble, bad answers', async () => {
  assert.deepEqual(await lookup({ message: 'Unauthenticated.' }, 401), { status: 'error', error: 'key refused' });
  assert.deepEqual(await lookup({}, 500), { status: 'error', error: 'HTTP 500' });
  assert.deepEqual(await lookup('<html>', 200), { status: 'error', error: 'bad answer' });
  const s = setup(() => { throw new Error(`boom ${TOKEN}`); });
  const r = await s.k.lookup(q());
  s.clean(r);
  assert.deepEqual(r, { status: 'error', error: 'could not connect' });
});

test('429: Retry-After capped at an hour; a used-up month waits for the reset', async () => {
  const limit = (headers, body = {}) => lookup(body, 429, headers);
  assert.deepEqual(await limit({ 'retry-after': '30' }), { status: 'limit', retryMs: 30000 });
  assert.deepEqual(await limit({ 'retry-after': '999999' }), { status: 'limit', retryMs: 3600000 });
  assert.deepEqual(await limit({ 'retry-after': 'soon' }), { status: 'limit' });
  assert.deepEqual(await limit({}), { status: 'limit' });
  const month = { code: 'monthly_quota_exceeded' };
  assert.deepEqual(await limit({ 'x-quota-reset': '2027-01-01T00:00:00+00:00', 'retry-after': '30' }, month), { status: 'limit', retryMs: Date.parse('2027-01-01T00:00:00Z') - NOW });
  assert.deepEqual(await limit({ 'x-quota-remaining': '0' }), { status: 'limit', retryMs: 12 * 3600000 });
  for (const reset of ['2020-01-01T00:00:00Z', '2030-01-01T00:00:00Z', 'x']) {
    assert.equal((await limit({ 'x-quota-reset': reset }, { error: month })).retryMs, 12 * 3600000);
  }
});

test('redirects: same host followed, any other refused before the token travels', async () => {
  const same = setup((url) => (url.endsWith('/again') ? reply(EAN) : reply('', 302, { location: '/api/v1/again' })));
  assert.equal((await same.k.lookup(q())).status, 'ok');
  same.clean();
  for (const location of ['https://evil.example/x', 'http://kassal.app/x', 'https://kassal.app.evil.example/x', 'https://u:p@kassal.app/x']) {
    const s = setup(() => reply('', 302, { location }));
    const r = await s.k.lookup(q());
    assert.deepEqual(r, { status: 'error', error: 'redirect to another site' });
    assert.equal(s.calls.length, 1);
    s.clean(r);
  }
  const loop = setup(() => reply('', 302, { location: '/loop' }));
  assert.equal((await loop.k.lookup(q())).error, 'too many redirects');
});

test('size cap, timeout and a caller who gave up', async () => {
  const big = setup(() => reply('x'.repeat(200)), { maxBytes: 100 });
  assert.equal((await big.k.lookup(q())).error, 'answer too large');
  const hang = (url, init) => new Promise((_, no) => init.signal.addEventListener('abort', () => no(init.signal.reason)));
  // The open timer keeps the process alive while only AbortSignal.timeout is pending.
  const keep = setTimeout(() => {}, 5000);
  try {
    assert.deepEqual(await setup(hang, { timeoutMs: 20 }).k.lookup(q()), { status: 'error', error: 'timeout' });
    const ac = new AbortController();
    const waiting = setup(hang).k.lookup(q(CODE, { signal: ac.signal }));
    ac.abort();
    assert.deepEqual(await waiting, { status: 'error', skipped: true });
  } finally { clearTimeout(keep); }
});

test('search: items with a valid code, without duplicates, and whether there is more', async () => {
  const s = setup(() => reply(fixture('search')));
  const r = await s.k.search({ text: 'test melk', page: 2 });
  s.clean(r);
  const url = new URL(s.calls[0].url);
  assert.equal(url.pathname, '/api/v1/products');
  assert.deepEqual(Object.fromEntries(url.searchParams), { search: 'test melk', sort: 'date_desc', size: String(SEARCH_SIZE), page: '2', unique: '1', exclude_without_ean: '1' });
  assert.equal(r.status, 'ok');
  assert.equal(r.more, true);
  assert.deepEqual(r.items, [
    { code: CODE, name: 'Testmelk 1l', brand: 'Testmerke', category: 'Melk', price: 29.5, unitPrice: 59, store: 'Meny', date: '2026-12-22', old: false },
    { code: '70900019', name: 'Liten testvare', brand: 'Testgården', category: '', price: null, unitPrice: null, store: '', date: '', old: true },
  ]);
});

test('search: empty, last page, failures', async () => {
  const one = async (body, status, headers) => {
    const s = setup(() => reply(body, status, headers));
    const r = await s.k.search({ text: 'melk' });
    s.clean(r);
    return r;
  };
  assert.deepEqual(await one({ data: [], links: { next: null } }), { status: 'ok', items: [], more: false });
  assert.deepEqual(await one({}, 401), { status: 'error', error: 'key refused' });
  assert.deepEqual(await one({}, 422), { status: 'error', error: 'HTTP 422' });
  assert.deepEqual(await one({}, 429, { 'retry-after': '5' }), { status: 'limit', retryMs: 5000 });
  assert.deepEqual(await one({ nope: 1 }), { status: 'error', error: 'bad answer' });
});

const hit = (name, i, { price = 10, date = '2026-12-20', history } = {}) => {
  const body = `200000000${String(i).padStart(3, '0')}`;
  const sum = [...body].reverse().reduce((n, d, k) => n + Number(d) * (k % 2 ? 1 : 3), 0);
  return { ean: `${body}${(10 - (sum % 10)) % 10}`, name, current_price: price, price_history: history ?? (date ? [{ price, date: `${date}T06:00:00+01:00` }] : []) };
};
const found = async (text, rows) => (await setup(() => reply({ data: rows, links: { next: null } })).k.search({ text })).items;

test('search: dates come from the newest history entry, old after 30 days', async () => {
  const items = await found('vare', [
    hit('Vare a', 1, { history: [{ price: 1, date: '2023-01-01T00:00:00Z' }, { price: 2, date: '2026-12-01T00:00:00Z' }, { price: 3, date: 'x' }, null] }),
    hit('Vare b', 2, { date: '2026-11-21' }),
    hit('Vare c', 3, { date: '' }),
    hit('Vare d', 4, { price: null }),
  ]);
  assert.deepEqual(items.map((i) => [i.name, i.date, i.old]), [
    ['Vare a', '2026-12-01', false], ['Vare b', '2026-11-21', true], ['Vare c', '', true], ['Vare d', '', true],
  ]);
});

test('search: ranked by price age, then name match, then beginning, then their order', async () => {
  const names = async (text, rows) => (await found(text, rows.map((r, i) => hit(...(Array.isArray(r) ? [r[0], i, r[1]] : [r, i]))))).map((i) => i.name);
  assert.deepEqual(await names('melk', [
    'Kokosmelkpulver', 'Melkesjokolade', 'Lettmelk', 'Kokos melk', ['Melk uten pris', { price: null }], 'Melk 1l', ['Melk gammel', { date: '2023-01-01' }],
    'Saft', 'Helmelk', 'Melkerull',
  ]), ['Melk 1l', 'Kokos melk', 'Lettmelk', 'Helmelk', 'Melkesjokolade', 'Melkerull', 'Kokosmelkpulver', 'Saft', 'Melk gammel', 'Melk uten pris']);
  // every word counts, and the worst one decides; upper case and Norwegian letters
  assert.deepEqual(await names('R\u00d8DKAL \u00c4kta', [
    'R\u00f8dkalsalat \u00e4kta', 'Surr\u00f8dkal \u00e4kta', '\u00c4kta r\u00f8dkal', 'R\u00d8DKAL, \u00c4KTA', 'R\u00f8dkal',
  ]), ['R\u00d8DKAL, \u00c4KTA', '\u00c4kta r\u00f8dkal', 'Surr\u00f8dkal \u00e4kta', 'R\u00f8dkalsalat \u00e4kta', 'R\u00f8dkal']);
});
