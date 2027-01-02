// Cheapest/dearest first from the shops (sort=price_asc|price_desc) and the short spec text that travels with the hits:
// pure URL builders, validation, the browser code against mocked tabs, and the /ui/api/search plumbing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import {
  retailMain, buildRetailCode, komplettCatUrl, proshopUrl, powerUrl, elkSortIndex, elkSortParam, parseAlgolia,
} from '../gateway/retail-page.mjs';
import { validateLookup, validateSearch, searchParams, lookupParams, searchResult, normalizeItem, SORTS, RETAIL_DEFS } from '../gateway/retail.mjs';
import { createUi } from '../gateway/ui.mjs';

const P = (site, extra) => ({ sites: [site], kind: 'query', value: 'monitor', list: true, offset: 0, limit: 10, need: 'basic', prisjakt: false, perSiteMs: 2000, totalMs: 4000, ...extra });
const run = (ctx, p) => retailMain({ context: () => ctx }, p);

test('sort parameters of the shops: komplett &sort=, proshop &o=, power s=, elkjop sortby / replica index', () => {
  assert.equal(komplettCatUrl('https://www.komplett.no', '/category/738/a/b', 'x', 1, 'price_asc'), 'https://www.komplett.no/category/738/a/b?q=x&sort=PriceAsc');
  assert.equal(komplettCatUrl('https://www.komplett.no', '/category/738/a/b', 'x', 2, 'price_desc'), 'https://www.komplett.no/category/738/a/b?q=x&sort=PriceDesc&page=2');
  assert.equal(komplettCatUrl('https://www.komplett.no', '/category/738/a/b', 'x', 1), 'https://www.komplett.no/category/738/a/b?q=x');
  assert.equal(proshopUrl('https://www.proshop.no', 'sony', 'hovedtelefoner', 1, 'price_asc'), 'https://www.proshop.no/?s=sony&catid=hovedtelefoner&o=1028');
  assert.equal(proshopUrl('https://www.proshop.no', 'sony', null, 2, 'price_desc'), 'https://www.proshop.no/?s=sony&o=2052&pn=2');
  assert.equal(proshopUrl('https://www.proshop.no', 'sony', null, 1), 'https://www.proshop.no/?s=sony');
  assert.equal(powerUrl('https://www.power.no', 'sony', null, 5, 0, 'price_asc'), 'https://www.power.no/api/v2/productlists?size=5&q=sony&s=1&from=0&o=false&cd=false');
  assert.equal(powerUrl('https://www.power.no', 'sony', 1900, 5, 0, 'price_desc'), 'https://www.power.no/api/v2/productlists?size=5&q=sony&cat=1900&s=2&from=0&o=false&cd=false');
  assert.match(powerUrl('https://www.power.no', 'sony', null, 5, 0), /&s=5&/);
  assert.equal(elkSortIndex('price_asc'), 'commerce_b2c_OCNOELK_price-asc');
  assert.equal(elkSortIndex('price_desc'), 'commerce_b2c_OCNOELK_price-desc');
  assert.equal(elkSortIndex(''), 'commerce_b2c_OCNOELK');
  assert.equal(elkSortParam('price_asc'), '&sortby=price-asc');
  assert.equal(elkSortParam('price_desc'), '&sortby=price-desc');
  assert.equal(elkSortParam(undefined), '');
});

test('sort is validated for search and lookup (query only) and reaches the code parameters; other values are refused', () => {
  assert.deepEqual(SORTS, ['price_asc', 'price_desc']);
  const v = validateSearch({ query: 'x', sort: 'price_asc' });
  assert.equal(v.value.sort, 'price_asc');
  assert.equal(searchParams('power', v.value).sort, 'price_asc');
  assert.equal(searchParams('power', validateSearch({ query: 'x' }).value).sort, undefined, 'no sort: parameter object unchanged');
  for (const bad of ['value', 'PRICE_ASC', '', 5, null]) assert.match(validateSearch({ query: 'x', sort: bad }).error, /sort must be one of price_asc, price_desc/, String(bad));
  const l = validateLookup({ site: 'power', query: 'x', sort: 'price_desc' });
  assert.equal(lookupParams(l.value).sort, 'price_desc');
  assert.match(validateLookup({ site: 'power', query: 'x', sort: 'nope' }).error, /sort must be one of/);
  assert.match(validateLookup({ site: 'power', id: '123456', sort: 'price_asc' }).error, /sort only applies to query/);
  assert.ok(JSON.stringify(RETAIL_DEFS).includes('price_asc'), 'the MCP tool offers sort');
  assert.ok(JSON.stringify(RETAIL_DEFS).length <= 1880);
});

test('the embedded program carries the sort helpers and still parses', () => {
  const code = buildRetailCode({ ...P('elkjop'), sort: 'price_asc', elkDirect: true });
  for (const f of ['elkSortIndex', 'elkSortParam']) assert.ok(code.includes(`function ${f}(`), f);
  assert.ok(code.includes('"sort":"price_asc"'));
  assert.doesNotThrow(() => new Function(`return (${code})`)());
});

// ---- the browser code, per shop ----

const KEY = btoa('0'.repeat(64) + `restrictIndices=commerce_*&validUntil=${Math.floor(Date.now() / 1000) + 3600}`);
function elkTab({ sp } = {}) {
  const gotos = []; const algoArgs = [];
  return {
    gotos, algoArgs,
    route: async () => {}, goto: async (u) => { gotos.push(u); return { status: () => 200 }; },
    waitForFunction: async () => ({ jsonValue: async () => 'found' }), title: async () => 'x', url: () => 'https://www.elkjop.no/search?q=monitor',
    $$eval: async () => [{ id: '1001', href: '/product/x/1001' }],
    evaluate: async (fn, arg) => {
      if (fn && fn.name === 'elkAlgolia') {
        algoArgs.push(arg);
        return { s: 200, key: KEY, j: { results: [{ nbHits: 1, page: 0, nbPages: 1, hitsPerPage: 48, hits: [{ articleNumber: '1001', productUrl: 'https://www.elkjop.no/product/x/y/1001', GTIN: '', ...(sp ? { sp } : {}) }] }] } };
      }
      if (!arg) return 1;
      const input = JSON.parse(decodeURIComponent(/input=(.*)$/.exec(arg[0])[1]));
      return Object.values(input).map((v) => ({ result: { data: { sku: v.sku, content: { title: `E${v.sku}` }, price: { current: [100, 80] } } } }));
    },
    close: async () => {},
  };
}
const ctxOf = (tab) => ({ request: {}, newPage: async () => tab });

test('elkjop: the direct path asks the price replica index; the page path adds sortby; no sort leaves both as before', async () => {
  delete globalThis.__brmcpElk;
  for (const [sort, index] of [['price_asc', 'commerce_b2c_OCNOELK_price-asc'], ['price_desc', 'commerce_b2c_OCNOELK_price-desc'], [undefined, 'commerce_b2c_OCNOELK']]) {
    const tab = elkTab();
    await run(ctxOf(tab), P('elkjop', { elkDirect: true, sort }));
    assert.equal(tab.algoArgs[0].body.requests[0].indexName, index);
    delete globalThis.__brmcpElk;
  }
  const page = elkTab();
  await run(ctxOf(page), P('elkjop', { sort: 'price_asc' }));
  assert.equal(page.gotos.at(-1), 'https://www.elkjop.no/search?q=monitor&sortby=price-asc');
  const cat = elkTab();
  await run(ctxOf(cat), P('elkjop', { sort: 'price_desc', cats: { elkjop: [{ names: ['A', 'B'] }] } }));
  assert.match(cat.gotos.at(-1), /^https:\/\/www\.elkjop\.no\/search\?q=monitor&3%7ChierarchicalCategories\.lvl1%5B%5D=A.*&sortby=price-desc$/);
  const plain = elkTab();
  await run(ctxOf(plain), P('elkjop'));
  assert.equal(plain.gotos.at(-1), 'https://www.elkjop.no/search?q=monitor');
});

test('elkjop direct path: the spec text of a hit travels to the item; parseAlgolia keeps it only when present', async () => {
  delete globalThis.__brmcpElk;
  const tab = elkTab({ sp: '27" 2560x1440 180 Hz OLED' });
  const out = await run(ctxOf(tab), P('elkjop', { elkDirect: true }));
  assert.equal(out.sites.elkjop.items[0].sp, '27" 2560x1440 180 Hz OLED');
  delete globalThis.__brmcpElk;
  const tab2 = elkTab();
  const out2 = await run(ctxOf(tab2), P('elkjop', { elkDirect: true }));
  assert.equal('sp' in out2.sites.elkjop.items[0], false);
  delete globalThis.__brmcpElk;
  const raw = { results: [{ nbHits: 1, hits: [{ articleNumber: '1001', productUrl: '', GTIN: '', sp: 'x'.repeat(500) }] }] };
  assert.equal(parseAlgolia(raw).hits[0].sp.length, 260);
  assert.equal('sp' in parseAlgolia({ results: [{ nbHits: 1, hits: [{ articleNumber: '1001' }] }] }).hits[0], false);
  const n = normalizeItem('elkjop', out.sites.elkjop.items[0]);
  assert.equal(n.specs, '27" 2560x1440 180 Hz OLED');
  assert.equal('specs' in normalizeItem('elkjop', out2.sites.elkjop.items[0]), false);
});

function fastTab(bridge) {
  const t = { gotos: [], urls: [] };
  t.tab = {
    route: async () => {}, goto: async (u) => { t.gotos.push(u); return { status: () => 200 }; }, url: () => 'about:blank', title: async () => 'x',
    waitForSelector: async () => true, waitForFunction: async () => ({ jsonValue: async () => 'found' }), $$eval: async () => [],
    evaluate: async (fn, arg) => { if (fn && fn.name === 'pageGet') { t.urls.push(arg.url); return bridge(arg); } return null; },
    close: async () => {},
  };
  return t;
}

test('komplett: the search URL carries sort=PriceAsc/PriceDesc; the hit brings its description and the before price', async () => {
  const k = { total: 1, items: [{ id: '1306140', mpn: 'M', name: 'Philips 27" skjerm', url: '/product/1306140/x/y/z', brand: 'Philips', gtin: '', price: 899, stock: 'Stocked', desc: '1920x1080 IPS, 100hz, 1ms', was: 1690 }] };
  for (const [sort, param] of [['price_asc', '&sort=PriceAsc'], ['price_desc', '&sort=PriceDesc'], [undefined, '']]) {
    const t = fastTab((a) => ({ s: 200, u: a.url, ch: false, k }));
    const out = await run(ctxOf(t.tab), P('komplett', { sort }));
    assert.equal(t.urls[0], `https://www.komplett.no/search?q=monitor${param}`);
    const it = out.sites.komplett.items[0];
    assert.equal(it.ld.spec, '1920x1080 IPS, 100hz, 1ms');
    assert.equal(it.ld.was, 1690);
    const n = normalizeItem('komplett', it);
    assert.deepEqual([n.price, n.before, n.specs], [899, 1690, '1920x1080 IPS, 100hz, 1ms']);
  }
  const cat = fastTab((a) => ({ s: 200, u: a.url, ch: false, k }));
  await run(ctxOf(cat.tab), P('komplett', { sort: 'price_asc', cats: { komplett: [{ path: '/category/738/a/b' }] } }));
  assert.equal(cat.urls[0], 'https://www.komplett.no/category/738/a/b?q=monitor&sort=PriceAsc');
});

test('komplett: sort across category lists before the MCP limit or search window, retaining ties and missing prices', async () => {
  const cats = { komplett: [{ path: '/category/1/a' }, { path: '/category/2/b' }] };
  const item = (id, price) => ({ id, name: id, price, url: `/product/${id}/x` });
  const a = [item('1001', 699), item('1002', 849), item('1003', 1390)];
  const b = [item('2001', 1390), item('1003', 1390), item('2002', 1590), item('2003', null)];
  const ids = async (params) => {
    const t = fastTab(({ url }) => ({ s: 200, u: url, k: { items: url.includes('/category/1/') ? a : b } }));
    const code = buildRetailCode(P('komplett', { cats, ...params }));
    const out = await new Function(`return (${code})`)()({ context: () => ctxOf(t.tab) });
    return out.sites.komplett.items.map((i) => i.id);
  };
  assert.deepEqual(await ids({}), ['1001', '2001', '1002', '1003', '2002', '2003'], 'relevance stays round-robin');
  assert.deepEqual(await ids({ list: false, sort: 'price_asc', limit: 2 }), ['1001', '1002']);
  assert.deepEqual(await ids({ sort: 'price_asc', offset: 2, limit: 3 }), ['2001', '1003', '2002']);
  assert.deepEqual(await ids({ sort: 'price_desc' }), ['2002', '2001', '1003', '1002', '1001', '2003']);
});

test('komplett: sort the full rendered page before selecting up to 20 MCP candidates', async () => {
  const { tab } = fastTab(() => null);
  const page = Array.from({ length: 24 }, (_, i) => ({
    '@type': 'Product', sku: String(1000 + i), url: `https://www.komplett.no/product/${1000 + i}/x`,
    offers: { price: i === 23 ? '1 200,50 kr' : 1000 + i },
  }));
  tab.$$eval = async () => [JSON.stringify(page)];
  const out = await run(ctxOf(tab), P('komplett', { list: false, sort: 'price_desc', limit: 20 }));
  assert.deepEqual(out.sites.komplett.items.map((i) => i.id), Array.from({ length: 20 }, (_, i) => String(1023 - i)));
});

test('proshop: the search URL carries o=1028 (cheapest first) or o=2052; the card text becomes the spec text', async () => {
  const card = { href: '/Skjerm/x/3467941', name: '27" LG OLED monitor', title: '', price: '7 748,00 kr', pre: '', stock: '', desc: 'OLED-skjerm, 2560 x 1440 QHD @ 540 Hz' };
  for (const [sort, param] of [['price_asc', '&o=1028'], ['price_desc', '&o=2052'], [undefined, '']]) {
    const t = fastTab((a) => ({ s: 200, u: a.url, ch: false, ld: [], cards: [card] }));
    const out = await run(ctxOf(t.tab), P('proshop', { sort }));
    assert.equal(t.urls[0], `https://www.proshop.no/?s=monitor${param}`);
    assert.equal(out.sites.proshop.items[0].spec, 'OLED-skjerm, 2560 x 1440 QHD @ 540 Hz');
    assert.equal(normalizeItem('proshop', out.sites.proshop.items[0]).specs, 'OLED-skjerm, 2560 x 1440 QHD @ 540 Hz');
  }
});

test('power: s=1 / s=2 on the product list; the sales arguments become the spec text', async () => {
  const urls = [];
  const prod = (id) => ({ productId: id, title: `P${id}`, price: 10, url: `/p-${id}/`, salesArguments: '27" VA Full HD (1920 x 1080)\n144 Hz oppdateringsfrekvens\n1 ms responstid', shortDescription: 'x' });
  const ctx = {
    request: { get: async (u) => { urls.push(u); return { status: () => 200, text: async () => JSON.stringify({ products: [prod(1), prod(2)], totalProductCount: 2, isLastPage: true }) }; } },
    newPage: async () => ({ route: async () => {}, close: async () => {} }),
  };
  for (const [sort, s] of [['price_asc', 1], ['price_desc', 2], [undefined, 5]]) {
    urls.length = 0;
    const out = await run(ctx, P('power', { sort }));
    assert.match(urls[0], new RegExp(`&s=${s}&from=0`));
    const n = normalizeItem('power', out.sites.power.items[0]);
    assert.equal(n.specs, '27" VA Full HD (1920 x 1080) | 144 Hz oppdateringsfrekvens | 1 ms responstid');
  }
  const sr = searchResult('power', { sites: { power: { status: 'ok', items: [{ id: '1', url: 'https://www.power.no/p-1/', api: { title: 'T', price: 5, sales: '27" IPS' } }] } } });
  assert.equal(sr.items[0].specs, '27" IPS');
  const none = searchResult('power', { sites: { power: { status: 'ok', items: [{ id: '1', url: 'https://www.power.no/p-1/', api: { title: 'T', price: 5 } }] } } });
  assert.equal('specs' in none.items[0], false, 'no spec text: the NDJSON item is exactly what it was');
});

// ---- /ui/api/search ----

const textResult = (obj) => ({ content: [{ type: 'text', text: `### Result\n${JSON.stringify(obj)}\n### Ran Playwright code\n` }] });
async function host() {
  const calls = [];
  const upstream = { calls, async call(slot, name, args) {
    const p = JSON.parse(/const P = (\{.*\});\n/.exec(args.code)[1]);
    calls.push(p);
    return textResult({ v: 1, ms: 1, sites: { [p.sites[0]]: { status: 'ok', ms: 1, items: [{ id: '1000', url: 'https://www.power.no/p/1', api: { title: 'Thing', price: 5 } }], more: false } } });
  } };
  const ui = createUi({ ui: { enabled: true, authOff: true }, upstream, log: () => {} });
  const srv = http.createServer((req, res) => { const url = new URL(req.url, 'http://x'); if (ui.owns(url.pathname)) ui.handle(req, res, url).catch(() => res.end()); else { res.writeHead(404); res.end(); } });
  srv.listen(0, '127.0.0.1');
  await once(srv, 'listening');
  const base = `http://127.0.0.1:${srv.address().port}`;
  return { calls, get: (p) => fetch(base + p, { headers: { 'sec-fetch-site': 'same-origin' } }), close: () => { srv.closeAllConnections(); srv.close(); } };
}

test('/ui/api/search: sort is validated, sent to every shop, and part of the cache key', async () => {
  const h = await host();
  try {
    for (const bad of ['value', 'x', '']) {
      const r = await h.get(`/ui/api/search?q=monitor&sort=${bad}`);
      assert.equal(r.status, 400, bad);
      assert.match((await r.json()).error, /sort must be one of/);
    }
    assert.equal(h.calls.length, 0);
    await (await h.get('/ui/api/search?q=monitor&sites=power&sort=price_asc')).text();
    assert.equal(h.calls.length, 1);
    assert.equal(h.calls[0].sort, 'price_asc');
    await (await h.get('/ui/api/search?q=monitor&sites=power&sort=price_asc')).text();
    assert.equal(h.calls.length, 1, 'same sort: cached');
    await (await h.get('/ui/api/search?q=monitor&sites=power&sort=price_desc')).text();
    assert.equal(h.calls.length, 2, 'another sort: a new request');
    assert.equal(h.calls[1].sort, 'price_desc');
    await (await h.get('/ui/api/search?q=monitor&sites=power')).text();
    assert.equal(h.calls.length, 3, 'no sort: a third cache entry');
    assert.equal(h.calls[2].sort, undefined);
    const lines = (await (await h.get('/ui/api/search?q=monitor&sites=power&sort=price_asc')).text()).split('\n').filter(Boolean).map((l) => JSON.parse(l));
    assert.equal(lines[0].items[0].price, 5);
  } finally { h.close(); }
});

test('parseAlgolia keeps article numbers with letters, skips unreadable ones, and refuses a page of nothing readable', () => {
  const ok = (id) => ({ articleNumber: id, productUrl: `https://www.elkjop.no/product/x/${id}`, GTIN: '' });
  const p = parseAlgolia({ results: [{ nbHits: 3, hits: [ok('1001'), ok('CLI581XLPB'), ok('TN2420'), ok('../x'), ok('1002')] }] });
  assert.deepEqual(p.hits.map((h) => h.id), ['1001', 'CLI581XLPB', 'TN2420', '1002']);
  assert.equal(parseAlgolia({ results: [{ nbHits: 1, hits: [ok('a b')] }] }), null);
  assert.deepEqual(parseAlgolia({ results: [{ nbHits: 0, hits: [] }] }).hits, []);
});
