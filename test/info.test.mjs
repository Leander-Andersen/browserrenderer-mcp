// GET /ui/api/info through the real page routes, with a mocked browser upstream and mocked sources.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { createUi } from '../gateway/ui.mjs';
import { createInfo, cleanPrices } from '../gateway/info.mjs';
import { createShopGuard } from '../gateway/shopguard.mjs';

const EAN = '8720389032998';
const EAN2 = '4006381333931';
const EAN3 = '3017620422003';
const G14 = EAN.padStart(14, '0');
const DOM = { elkjop: 'www.elkjop.no', komplett: 'www.komplett.no', proshop: 'www.proshop.no', power: 'www.power.no' };
const ALL = Object.keys(DOM);
const HOUR = 3600000;
const DAY = 24 * HOUR;
const pause = (ms = 50) => new Promise((r) => setTimeout(r, ms));

// shops: { site: 'ok' | 'not_found' | 'blocked' | 'timeout' | 'hang' | 'gate' }; 'gate' answers ok after open().
function mockShops(shops = {}) {
  let open;
  const gate = new Promise((ok) => { open = ok; });
  const up = {
    calls: [], open, aborted: 0,
    async call(slot, name, args, extra) {
      const P = JSON.parse(/const P = (\{.*\});\n/.exec(args.code)[1]);
      up.calls.push(P);
      const site = P.sites[0];
      let want = shops[site] || 'not_found';
      if (want === 'hang') await new Promise((ok) => extra.signal.addEventListener('abort', () => { up.aborted++; ok(); }));
      if (want === 'gate') { await gate; want = 'ok'; }
      const url = `https://${DOM[site]}/p/1`;
      const ld = { name: `${site} fryer`, brand: 'Philips', mpn: 'NA352/00', gtin: EAN, description: '<p>Hot air</p>', offers: [{ price: '1', avail: 'InStock' }] };
      const detail = { elkjop: { id: '1', url, ld, dyn: null, specs: [['Capacity', '9 l']] }, komplett: { id: '1', url, ld, md: { specs: [['Volume', '9 l']] } }, proshop: { id: '1', url: 'https://evil.example/p', ld, dom: { specs: [] } }, power: { id: '1', url, ld, api: {} } }[site];
      const o = want === 'ok' ? { status: 'ok', ms: 1, detail } : { status: want === 'hang' ? 'error' : want, ms: 1 };
      return { content: [{ type: 'text', text: `### Result\n${JSON.stringify({ v: 1, ms: 1, sites: { [site]: o } })}\n### Ran Playwright code\n` }] };
    },
  };
  return up;
}

const INFO = { name: 'Philips NA352/00', brand: 'Philips', mpn: 'NA352/00', gtins: [EAN], images: ['https://images.icecat.biz/a.jpg', 'https://nope.example/b.jpg'], docs: [{ type: 'manual', title: 'M', url: 'https://objects.icecat.biz/m.pdf' }, { url: 'https://nope.example/x.pdf' }], attribution: 'Icecat.' };
const PRICE = { store: 'Butikk', code: EAN, price: 19.9, unitPrice: 39.8, date: '2026-12-01', url: 'https://butikk.example/p', old: false };
const source = (id, label, fn) => {
  const s = { id, label, calls: [], lookup: async (q) => { s.calls.push(q); return fn(q); } };
  return s;
};
const says = (status, more = {}) => () => ({ status, ...(status === 'ok' ? { info: INFO } : {}), ...more });
const openfacts = (kind, label = 'Open Food Facts') => says('ok', { kind, label });

function memoryStore(clock) {
  const map = new Map();
  const puts = [];
  return {
    map, puts,
    get(key) {
      const e = map.get(key);
      return e && clock() < e.until ? { value: e.value, at: e.at } : null;
    },
    put(key, value, ttl) { puts.push([key, value.status, ttl]); map.set(key, { value: JSON.parse(JSON.stringify(value)), at: clock(), until: clock() + ttl }); },
    drop(prefix) { let n = 0; for (const k of [...map.keys()]) if (k.startsWith(prefix)) { map.delete(k); n++; } return n; },
  };
}

// of / ice / kass / upc: what each mocked source answers (a function of the query).
async function host({ shops, of = says('not_found'), ice = says('not_found'), kass = says('not_found'), upc = says('not_found'), guard = null, now = Date.now, slotWaitMs } = {}) {
  const up = mockShops(shops);
  const logs = [];
  const metered = [];
  const registered = [];
  const media = { register: (x) => { registered.push(x); return x.url.startsWith('https://nope.') ? null : `/ui/api/media?id=${registered.length}`; }, handle: async (p, ctx) => ctx.fail(404, 'x') };
  const src = { openfacts: source('openfacts', 'Open Facts', of), icecat: source('icecat', 'Icecat', ice), kassalapp: source('kassalapp', 'Kassalapp', kass), upcitemdb: source('upcitemdb', 'UPCitemdb', upc) };
  // as the real meter: the hints are for the meter and are not passed on
  const meter = { run: async (id, fn) => { try { const { error, skipped, retryMs, ...a } = await fn(); metered.push([id, retryMs]); return a; } catch { return { status: 'error' }; } } };
  const store = memoryStore(now);
  const info = createInfo({ cfg: {}, media, meter, store, kassalapp: src.kassalapp, extraSources: [src.openfacts, src.upcitemdb], icecat: src.icecat, log: (m) => logs.push(m), now, slotWaitMs });
  const ui = createUi({ ui: { enabled: true, authOff: true }, upstream: up, log: (m) => logs.push(m), info, media, guard, now });
  const srv = http.createServer((req, res) => ui.handle(req, res, new URL(req.url, 'http://x')));
  srv.listen(0, '127.0.0.1');
  await once(srv, 'listening');
  const base = `http://127.0.0.1:${srv.address().port}/ui/api/`;
  const get = (qs, init = {}, api = 'info') => fetch(`${base}${api}?${qs}`, { headers: { 'sec-fetch-site': 'same-origin' }, ...init });
  const lines = async (qs, api) => (await (await get(qs, {}, api)).text()).trim().split('\n').map((l) => JSON.parse(l));
  const asked = () => ({ openfacts: src.openfacts.calls.length, icecat: src.icecat.calls.length, kassalapp: src.kassalapp.calls.length, shops: up.calls.length, upcitemdb: src.upcitemdb.calls.length });
  return { get, lines, up, logs, metered, registered, src, store, asked, close: () => { up.open(); srv.closeAllConnections(); srv.close(); } };
}
const using = async (opts, fn) => { const h = await host(opts); try { await fn(h); } finally { h.close(); } };
const by = (lines) => Object.fromEntries(lines.filter((l) => l.source).map((l) => [l.source, l]));
const plans = (lines) => lines.filter((l) => l.plan).map((l) => `${l.plan.kind}/${l.plan.prices}/${l.plan.ask.join('+')}`);
const names = (lines) => lines.filter((l) => l.source).map((l) => l.source);
const until = async (f) => { for (let i = 0; i < 300 && !f(); i++) await pause(10); assert.ok(f()); };
const SHOPS = ALL.map((s) => `shop:${s}`).join('+');

test('parameters are checked strictly', () => using({}, async (h) => {
  for (const qs of ['', 'code=123', `code=${EAN.slice(0, 12)}9`, 'brand=Philips', 'model=NA352', 'brand=Philips&model=%3Cb%3E', `brand=${'a'.repeat(81)}&model=x1`, `code=${EAN}&sites=amazon`, `code=${EAN}&sites=power,power`, `code=${EAN}&fast=yes`, `code=${EAN}&x=1`, `code=${EAN}&from=grocery`, `code=${EAN}&fresh=yes`, `code=${EAN}&category=other`, `code=${EAN}&category=grocery&from=shops`, 'brand=A&model=B&category=grocery']) {
    const r = await h.get(qs);
    assert.equal(r.status, 400, qs);
    await r.body?.cancel();
  }
  assert.deepEqual(h.asked(), { openfacts: 0, icecat: 0, kassalapp: 0, shops: 0, upcitemdb: 0 });
}));

// [name, mocks, times asked: openfacts, icecat, kassalapp, shops, upcitemdb, plan lines, known]
const ROUTES = [
  ...['food', 'beauty', 'petfood'].flatMap((k) => [
    [`${k}: Kassalapp only, even with an Icecat hit`, { of: openfacts(k), ice: says('ok'), kass: says('ok', { prices: [PRICE] }) }, [1, 1, 1, 0, 0], [`${k}/grocery/kassalapp`], true],
    [`${k}: still no shop when Kassalapp has nothing`, { of: openfacts(k) }, [1, 1, 1, 0, 0], [`${k}/grocery/kassalapp`], true],
  ]),
  ['product: Kassalapp answers, no shop', { of: openfacts('product'), kass: says('ok') }, [1, 1, 1, 0, 0], ['product/grocery/kassalapp'], true],
  ['product: Kassalapp has nothing, then the shops', { of: openfacts('product') }, [1, 1, 1, 4, 0], ['product/grocery/kassalapp', `product/shops/${SHOPS}`], true],
  ['Icecat hit: the shops only', { ice: says('ok') }, [1, 1, 0, 4, 0], [`electronics/shops/${SHOPS}`], true],
  ['Icecat restricted: the shops only', { ice: says('restricted') }, [1, 1, 0, 4, 0], [`electronics/shops/${SHOPS}`], false],
  ['product with an Icecat hit is electronics', { of: openfacts('product'), ice: says('ok') }, [1, 1, 0, 4, 0], [`electronics/shops/${SHOPS}`], true],
  ['unknown: stops at Kassalapp', { kass: says('ok') }, [1, 1, 1, 0, 0], ['unknown/grocery/kassalapp'], true],
  // (Icecat twice: the shop knew brand and model, so Icecat gets its second chance)
  ['unknown: stops at the shops', { shops: { power: 'ok' } }, [1, 2, 1, 4, 0], ['unknown/grocery/kassalapp', `unknown/shops/${SHOPS}`], true],
  ['unknown: UPCitemdb comes last', {}, [1, 1, 1, 4, 1], ['unknown/grocery/kassalapp', `unknown/shops/${SHOPS}`, 'unknown/none/upcitemdb'], false],
  ['identification failed: treated as unknown', { of: says('limit'), ice: says('error'), kass: says('ok') }, [1, 1, 1, 0, 0], ['unknown/grocery/kassalapp'], true],
  ['Kassalapp not set up: moves on', { kass: says('setup') }, [1, 1, 1, 4, 1], ['unknown/grocery/kassalapp', `unknown/shops/${SHOPS}`, 'unknown/none/upcitemdb'], false],
  ['Kassalapp off: moves on', { of: openfacts('product'), kass: says('off') }, [1, 1, 1, 4, 0], ['product/grocery/kassalapp', `product/shops/${SHOPS}`], true],
];

test('identify first, then ask only where the product can be sold', async (t) => {
  for (const [name, mocks, counts, plan, known] of ROUTES) {
    await t.test(name, () => using(mocks, async (h) => {
      const l = await h.lines(`code=${EAN}`);
      const [o, i, k, s, u] = counts;
      assert.deepEqual(h.asked(), { openfacts: o, icecat: i, kassalapp: k, shops: s, upcitemdb: u });
      assert.deepEqual(plans(l), plan);
      assert.deepEqual(l.at(-1), { done: true, known });
      assert.equal(new Set(names(l)).size, names(l).length, 'one line per source');
      // the plan comes after the identifying answers and before the next step's
      const at = l.findIndex((x) => x.plan);
      assert.ok(l.findIndex((x) => x.source === 'openfacts') < at);
      for (const id of l[at].plan.ask) assert.ok(l.findIndex((x) => x.source === id) > at, id);
    }));
  }
});

test('category overrides a saved grocery match for this request only', () => using({
  of: openfacts('food'), ice: says('ok'), kass: says('ok'), shops: { power: 'ok' },
}, async (h) => {
  const code = `code=${EAN}&sites=power`;
  const auto = await h.lines(code);
  assert.deepEqual(plans(auto), ['food/grocery/kassalapp']);
  const electronics = await h.lines(`${code}&category=electronics`);
  assert.deepEqual(plans(electronics), ['electronics/shops/icecat+shop:power']);
  assert.deepEqual(names(electronics).sort(), ['icecat', 'shop:power']);
  assert.equal(by(electronics)['shop:power'].offer.status, 'ok');
  const grocery = await h.lines(`${code}&category=grocery`);
  assert.deepEqual(names(grocery), ['openfacts', 'kassalapp']);
  assert.deepEqual(plans(await h.lines(code)), plans(auto));
  assert.deepEqual(h.asked(), { openfacts: 1, icecat: 1, kassalapp: 1, shops: 1, upcitemdb: 0 });
}));

test('a forced grocery miss never falls back to electronics', () => using({}, async (h) => {
  const lines = await h.lines(`code=${EAN}&category=grocery`);
  assert.deepEqual(names(lines), ['openfacts', 'kassalapp']);
  assert.deepEqual(lines.at(-1), { done: true, known: false });
}));

test('from=shops: no Open Facts, no Kassalapp; UPCitemdb only when nobody knew', async () => {
  await using({ shops: { power: 'ok' }, of: openfacts('food'), kass: says('ok') }, async (h) => {
    const l = await h.lines(`code=${EAN}&from=shops`);
    assert.deepEqual(h.asked(), { openfacts: 0, icecat: 2, kassalapp: 0, shops: 4, upcitemdb: 0 }); // 2: second chance by model
    assert.deepEqual(plans(l), [`electronics/shops/icecat+${SHOPS}`]);
    assert.ok(l[0].plan, 'the plan comes first');
  });
  await using({}, async (h) => {
    const l = await h.lines(`code=${EAN}&from=shops`);
    assert.deepEqual(h.asked(), { openfacts: 0, icecat: 1, kassalapp: 0, shops: 4, upcitemdb: 1 });
    assert.equal(plans(l).at(-1), 'electronics/none/upcitemdb');
  });
});

test('sites= asks no shop; brand and model asks only Icecat', async () => {
  await using({}, async (h) => {
    const l = await h.lines(`code=${EAN}&sites=`);
    assert.deepEqual(h.asked(), { openfacts: 1, icecat: 1, kassalapp: 1, shops: 0, upcitemdb: 1 });
    assert.deepEqual(plans(l), ['unknown/grocery/kassalapp', 'unknown/none/upcitemdb']);
    await h.lines(`code=${EAN2}&sites=power`);
    assert.deepEqual(h.up.calls.map((c) => c.sites[0]), ['power']);
  });
  await using({ ice: says('ok') }, async (h) => {
    assert.deepEqual(plans(await h.lines(`code=${EAN}&sites=`)), ['electronics/none/']);
    const b = await h.lines('brand=Philips&model=NA352%2F00');
    assert.deepEqual(names(b), ['icecat']);
    assert.deepEqual(h.asked(), { openfacts: 1, icecat: 2, kassalapp: 0, shops: 0, upcitemdb: 0 });
    assert.deepEqual([h.src.icecat.calls[1].brand, h.src.icecat.calls[1].model, h.src.icecat.calls[1].digits], ['Philips', 'NA352/00', '']);
    assert.deepEqual(b.at(-1), { done: true, known: true });
  });
});

test('lines: labels, times, shop specs, local media urls, one log line without the code', () => using(
  { shops: { elkjop: 'ok', komplett: 'blocked', proshop: 'ok', power: 'timeout' }, of: openfacts('product', 'Open Beauty Facts'), ice: says('ok') },
  async (h) => {
    const res = await h.get(`code=${EAN}`);
    assert.equal(res.headers.get('content-type'), 'application/x-ndjson; charset=utf-8');
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.match(res.headers.get('content-security-policy'), /default-src 'none'/);
    const l = by((await res.text()).trim().split('\n').map((x) => JSON.parse(x)));
    assert.equal(l.openfacts.label, 'Open Beauty Facts');
    assert.equal(l.openfacts.kind, undefined);
    assert.ok(Date.parse(l.openfacts.at) && Date.parse(l.icecat.at) && Date.parse(l['shop:elkjop'].at));
    assert.equal(l['shop:komplett'].status, 'blocked');
    assert.equal(l['shop:power'].status, 'timeout');
    assert.equal(l['shop:elkjop'].label, 'Elkjøp');
    assert.deepEqual(l['shop:elkjop'].info.specGroups, [{ name: 'Specifications', rows: [['Capacity', '9 l']] }]);
    assert.equal(l['shop:elkjop'].info.description, 'Hot air');
    assert.equal(l['shop:elkjop'].info.link, 'https://www.elkjop.no/p/1');
    assert.equal(l['shop:proshop'].info.link, '', 'a link off the shop is dropped');
    assert.equal(l.icecat.info.images.length, 1);
    assert.match(l.icecat.info.images[0], /^\/ui\/api\/media\?id=\d+$/);
    assert.equal(l.icecat.info.docs.length, 1);
    assert.ok(h.registered.some((x) => x.source === 'openfacts'));
    assert.ok(h.up.calls.every((c) => c.kind === 'ean' && c.need === 'full' && c.sites.length === 1 && c.g14 === G14));
    const log = h.logs.filter((m) => m.startsWith('ui api=info'));
    assert.equal(log.length, 1);
    assert.match(log[0], /status=200 .*openfacts=ok icecat=ok .*saved=0 kind=electronics/);
    assert.ok(!log[0].includes(EAN) && !log[0].includes('fryer'));
  },
));

test('Kassalapp prices are cleaned, in the order given', async () => {
  const rows = [PRICE, { store: '<b>B</b>', price: -1, unitPrice: '5', date: 'yesterday', url: 'http://x.example', old: 'yes', secret: 1 }, null, { price: null }];
  await using({ of: openfacts('food'), kass: says('ok', { prices: rows }) }, async (h) => {
    const l = by(await h.lines(`code=${EAN}`));
    assert.deepEqual(l.kassalapp.prices, [PRICE, { store: '<b>B</b>', code: '', price: null, unitPrice: null, date: '', url: '', old: false }]);
    assert.deepEqual(by(await h.lines(`code=${EAN}`)).kassalapp.prices, l.kassalapp.prices, 'saved with the answer');
  });
  const many = Array.from({ length: 60 }, (_, i) => ({ store: `s${i}`, price: i, old: i > 5 }));
  assert.equal(cleanPrices(many).length, 40);
  assert.deepEqual(cleanPrices(many).slice(5, 7).map((p) => [p.store, p.old]), [['s5', false], ['s6', true]]);
  assert.deepEqual(cleanPrices('x'), []);
});

test('the meter gets a limit\'s pause as the source gave it', () => using({ kass: says('limit', { retryMs: 12 * DAY }) }, async (h) => {
  await h.lines(`code=${EAN}`);
  assert.deepEqual(h.metered.find((m) => m[0] === 'kassalapp'), ['kassalapp', 12 * DAY]);
}));

test('offer is compare\'s own line, and compare afterwards asks no shop', async () => {
  const shops = { elkjop: 'ok', komplett: 'not_found', proshop: 'ok', power: 'ok' };
  const sort = (a) => [...a].sort((x, y) => x.site.localeCompare(y.site));
  let plain;
  await using({ shops }, async (h) => { plain = sort((await h.lines(`code=${EAN}`, 'compare')).filter((x) => x.site)); });
  await using({ shops, ice: says('ok') }, async (h) => {
    const offers = (await h.lines(`code=${EAN}`)).filter((x) => x.offer).map((x) => x.offer);
    assert.deepEqual(sort(offers), plain);
    assert.deepEqual(sort((await h.lines(`code=${EAN}`, 'compare')).filter((x) => x.site)), plain);
    assert.equal(h.up.calls.length, 4);
  });
});

test('blocked and timeout lines carry an offer and are not remembered; a paused shop is not asked', async () => {
  const guard = createShopGuard({ limits: {}, pauseMin: 10, pauseMaxMin: 10 });
  guard.record('proshop', 'blocked');
  await using({ shops: { power: 'timeout' }, ice: says('ok'), guard }, async (h) => {
    const l = by(await h.lines(`code=${EAN}`));
    assert.equal(l['shop:proshop'].status, 'blocked');
    assert.ok(l['shop:proshop'].retry_in_s > 500);
    assert.equal(l['shop:proshop'].offer.status, 'blocked');
    assert.equal(l['shop:proshop'].offer.retry_in_s, l['shop:proshop'].retry_in_s);
    assert.deepEqual(l['shop:power'].offer, { site: 'power', status: 'timeout' });
    assert.ok(!h.up.calls.some((c) => c.sites[0] === 'proshop'));
    await h.lines(`code=${EAN}`);
    assert.equal(h.up.calls.filter((c) => c.sites[0] === 'power').length, 2);
    assert.equal(h.up.calls.filter((c) => c.sites[0] === 'komplett').length, 1);
  });
});

test('a "not found" that compare just got is not asked again', () => using({ ice: says('ok'), shops: { power: 'ok' } }, async (h) => {
  await h.lines(`code=${EAN}`, 'compare');
  assert.equal(h.up.calls.length, 4);
  const l = by(await h.lines(`code=${EAN}`));
  assert.deepEqual(h.up.calls.slice(4).map((c) => c.sites[0]), ['power'], 'only the hit is read again, for its specs');
  assert.deepEqual(l['shop:komplett'].offer, { site: 'komplett', status: 'not_found' });
  assert.equal(l['shop:komplett'].status, 'not_found');
}));

test('saved answers: how long each is kept', async () => {
  let t = Date.now();
  await using({ now: () => t, of: openfacts('food'), ice: says('restricted'), kass: says('ok') }, async (h) => {
    const first = by(await h.lines(`code=${EAN}`));
    assert.deepEqual(h.store.puts.sort(), [
      [`info:icecat:${G14}`, 'restricted', 7 * DAY],
      [`info:kassalapp:${G14}`, 'ok', 6 * HOUR],
      [`info:openfacts:${G14}`, 'ok', 30 * DAY],
    ]);
    t += 60000;
    const l = by(await h.lines(`code=${EAN}`));
    assert.deepEqual(h.asked(), { openfacts: 1, icecat: 1, kassalapp: 1, shops: 0, upcitemdb: 0 });
    assert.equal(l.openfacts.at, first.openfacts.at, 'the time it answered, not now');
    assert.equal(l.openfacts.label, 'Open Food Facts');
    assert.match(h.logs.at(-1), /saved=3 kind=food/);
    t += 6 * HOUR;
    await h.lines(`code=${EAN}`);
    assert.equal(h.src.kassalapp.calls.length, 2);
  });
  await using({ now: () => t }, async (h) => {
    await h.lines(`code=${EAN}`);
    const kept = Object.fromEntries(h.store.puts.map(([k, status, ttl]) => [k, [status, ttl]]));
    for (const k of ['icecat', 'openfacts', 'kassalapp', 'upcitemdb', ...ALL.map((s) => `shop:${s}`)]) assert.deepEqual(kept[`info:${k}:${G14}`], ['not_found', DAY], k);
    assert.equal(h.store.puts.length, 8);
    t += 31 * 60000; // the shops' own memory is over, the saved "not found" is not
    const l = by(await h.lines(`code=${EAN}`));
    assert.deepEqual(h.asked(), { openfacts: 1, icecat: 1, kassalapp: 1, shops: 4, upcitemdb: 1 });
    assert.deepEqual(l['shop:power'].offer, { site: 'power', status: 'not_found' });
    assert.equal(h.store.puts.length, 8, 'reading does not keep them longer');
  });
  await using({ upc: says('ok') }, async (h) => {
    await h.lines(`code=${EAN}`);
    assert.ok(h.store.puts.some((p) => p[0] === `info:upcitemdb:${G14}` && p[2] === 30 * DAY));
    assert.ok(!h.store.puts.some((p) => p[0].startsWith('info:shop:')), 'somebody knew it: shop answers stay in memory');
  });
  for (const status of ['limit', 'error', 'off', 'setup']) {
    await using({ of: says(status), ice: says(status), kass: says(status), upc: says(status), shops: { elkjop: 'blocked', komplett: 'timeout', proshop: 'blocked', power: 'timeout' } }, async (h) => {
      await h.lines(`code=${EAN}`);
      assert.deepEqual(h.store.puts, [], status);
    });
  }
});

test('shop answers: a price is kept ten minutes, a "not found" thirty', async () => {
  let t = Date.now();
  await using({ now: () => t, ice: says('ok'), shops: { elkjop: 'ok' } }, async (h) => {
    await h.lines(`code=${EAN}`);
    t += 11 * 60000;
    await h.lines(`code=${EAN}`);
    assert.deepEqual(h.up.calls.slice(4).map((c) => c.sites[0]), ['elkjop']);
    t += 20 * 60000;
    await h.lines(`code=${EAN}`);
    assert.equal(h.up.calls.length, 9);
  });
});

test('fresh=1 asks again, but only once a minute per code', async () => {
  let t = Date.now();
  await using({ now: () => t, shops: { power: 'ok' } }, async (h) => {
    await h.lines(`code=${EAN}`);
    const first = h.asked();
    const twice = Object.fromEntries(Object.entries(first).map(([k, v]) => [k, v * 2]));
    t += 5000;
    await h.lines(`code=${EAN}&fresh=1`);
    assert.deepEqual(h.asked(), twice);
    await h.lines(`code=${EAN}&fresh=1`);
    assert.deepEqual(h.asked(), twice, 'served from what is saved');
    t += 61000;
    await h.lines(`code=${EAN}&fresh=1`);
    assert.equal(h.src.openfacts.calls.length, 3);
    assert.equal(h.up.calls.length, 12);
  });
  await using({ now: () => t }, async (h) => {
    await h.lines(`code=${EAN}`);
    await h.lines(`code=${EAN}&fresh=1`);
    assert.equal(h.up.calls.length, 8, 'the saved "not found" of the shops is forgotten too');
    assert.equal(h.src.upcitemdb.calls.length, 2);
  });
});

test('the same code at the same moment: one request per source', async () => {
  let open;
  const gate = new Promise((ok) => { open = ok; });
  const shops = { elkjop: 'gate', komplett: 'gate', proshop: 'gate', power: 'gate' };
  await using({ shops, ice: async () => { await gate; return { status: 'ok', info: INFO }; } }, async (h) => {
    const a = h.lines(`code=${EAN}`);
    const b = h.lines(`code=${EAN}`);
    await until(() => h.src.icecat.calls.length === 1);
    await pause();
    open();
    await until(() => h.up.calls.length === 4);
    await pause();
    h.up.open();
    for (const l of [await a, await b]) assert.equal(by(l)['shop:power'].offer.status, 'ok');
    assert.deepEqual(h.asked(), { openfacts: 1, icecat: 1, kassalapp: 0, shops: 4, upcitemdb: 0 });
  });
});

test('one caller leaving does not cancel the others; the last one does', async () => {
  let signal;
  let finish;
  const ice = (q) => new Promise((ok) => { signal = q.signal; finish = () => ok({ status: 'ok', info: INFO }); q.signal.addEventListener('abort', () => ok({ status: 'error', skipped: true })); });
  await using({ ice }, async (h) => {
    const gone = new AbortController();
    await h.get(`code=${EAN}&sites=`, { signal: gone.signal });
    const stays = h.lines(`code=${EAN}&sites=`);
    await until(() => h.src.icecat.calls.length === 1);
    await pause();
    gone.abort();
    await until(() => h.logs.some((m) => /api=info .*aborted=1/.test(m)));
    assert.equal(signal.aborted, false);
    finish();
    assert.equal(by(await stays).icecat.status, 'ok');
    assert.equal(h.src.icecat.calls.length, 1);
  });
  await using({ ice }, async (h) => {
    const acs = [new AbortController(), new AbortController()];
    for (const ac of acs) await h.get(`code=${EAN}&sites=`, { signal: ac.signal });
    await until(() => h.src.icecat.calls.length === 1);
    await pause();
    acs[0].abort();
    await until(() => h.logs.length === 1);
    assert.equal(signal.aborted, false);
    acs[1].abort();
    await until(() => signal.aborted);
    assert.ok(!h.store.map.has(`info:icecat:${G14}`));
  });
});

test('slots: taken only for the shops, waited for, and given back', () => using({ ice: says('ok'), shops: { elkjop: 'hang' }, slotWaitMs: 100 }, async (h) => {
  const acs = [new AbortController(), new AbortController(), new AbortController()];
  await h.get(`code=${EAN2}&sites=elkjop`, { signal: acs[0].signal });
  await h.get(`code=${EAN3}&sites=elkjop`, { signal: acs[1].signal });
  await until(() => h.up.calls.length === 2);
  // busy: a lookup that asks no shop works, one that needs them answers "timeout" for those
  assert.deepEqual((await h.lines(`code=${EAN}&sites=`)).at(-1), { done: true, known: true });
  const busy = by(await h.lines(`code=${EAN}&sites=power`));
  assert.equal(busy['shop:power'].status, 'timeout');
  assert.deepEqual(busy['shop:power'].offer, { site: 'power', status: 'timeout' });
  assert.equal(h.up.calls.length, 2);
  // somebody who wants what is already being asked needs no slot
  await h.get(`code=${EAN2}&sites=elkjop`, { signal: acs[2].signal });
  await pause();
  assert.equal(h.up.calls.length, 2);
  for (const ac of acs) ac.abort();
  await until(() => h.up.aborted === 2);
  for (const code of [EAN, EAN, EAN]) assert.equal(by(await h.lines(`code=${code}&sites=power&fresh=1`))['shop:power'].status, 'not_found');
  for (const site of ['komplett', 'proshop']) assert.equal(by(await h.lines(`code=${EAN}&sites=${site}`))[`shop:${site}`].status, 'not_found');
}));

test('a slot freed while waiting is used', async () => {
  await using({ ice: says('ok'), shops: { elkjop: 'hang' } }, async (h) => {
    const acs = [new AbortController(), new AbortController()];
    await h.get(`code=${EAN2}&sites=elkjop`, { signal: acs[0].signal });
    await h.get(`code=${EAN3}&sites=elkjop`, { signal: acs[1].signal });
    await until(() => h.up.calls.length === 2);
    const waits = h.lines(`code=${EAN}&sites=power`);
    await pause(150);
    assert.equal(h.up.calls.length, 2);
    acs[0].abort();
    assert.equal(by(await waits)['shop:power'].status, 'not_found');
    acs[1].abort();
  });
});

test('second chance: unknown code at Icecat, a shop knows brand and model; accepted only for the same product', async () => {
  const ice = (answer) => (q) => (q.digits ? { status: 'not_found' } : { status: 'ok', info: answer });
  for (const [answer, want] of [
    [{ brand: 'Philips', mpn: 'na352/00', gtins: ['4548736132580'] }, 'ok'],
    [{ brand: 'Philips', mpn: 'other', gtins: [EAN] }, 'ok'],
    [{ brand: 'Philips', mpn: 'NA352/99', gtins: ['4548736132580'] }, 'not_found'],
  ]) {
    await using({ shops: { komplett: 'ok' }, ice: ice(answer) }, async (h) => {
      const lines = await h.lines(`code=${EAN}`);
      assert.equal(lines.filter((l) => l.source === 'icecat').length, 1);
      assert.equal(by(lines).icecat.status, want, JSON.stringify(answer));
      assert.equal(h.src.icecat.calls.length, 2);
      assert.deepEqual([h.src.icecat.calls[1].brand, h.src.icecat.calls[1].model], ['Philips', 'NA352/00']);
      assert.equal(h.src.upcitemdb.calls.length, 0);
    });
  }
  await using({ shops: { komplett: 'ok' }, ice: says('restricted') }, async (h) => {
    await h.lines(`code=${EAN}`);
    assert.equal(h.src.icecat.calls.length, 1);
  });
});

test('a source that throws is an error line, not a failed lookup', () => using({ ice: () => { throw new Error('boom'); }, kass: says('ok') }, async (h) => {
  const l = await h.lines(`code=${EAN}`);
  assert.equal(by(l).icecat.status, 'error');
  assert.deepEqual(l.at(-1), { done: true, known: true });
}));

test('refused from another site', () => using({}, async (h) => {
  const r = await h.get(`code=${EAN}`, { headers: { 'sec-fetch-site': 'cross-site' } });
  assert.equal(r.status, 403);
}));
