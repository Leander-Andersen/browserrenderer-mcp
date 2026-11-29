import { test } from 'node:test';
import assert from 'node:assert/strict';
import { retailMain, buildRetailCode, trimLd } from '../gateway/retail-page.mjs';
import {
  validateSearch, searchParams, searchResult, validateLookup, lookupParams, formatLookup, normalizeItem, createRetailTools,
} from '../gateway/retail.mjs';

const P = (site, extra) => ({ sites: [site], kind: 'query', value: 'airfryer', list: true, offset: 0, limit: 10, need: 'basic', prisjakt: false, perSiteMs: 2000, totalMs: 4000, ...extra });
const run = (ctx, p) => retailMain({ context: () => ctx }, p);

// ---- validation and parameters ----

test('validateSearch: defaults, bounds and unknown arguments', () => {
  assert.deepEqual(validateSearch({ query: ' airfryer ' }).value, { query: 'airfryer', sites: ['elkjop', 'komplett', 'proshop', 'power'], offset: 0, limit: 10 });
  assert.deepEqual(validateSearch({ query: 'x', sites: ['power', 'elkjop'], offset: 20, limit: 20 }).value, { query: 'x', sites: ['elkjop', 'power'], offset: 20, limit: 20 });
  for (const bad of [{}, { query: '' }, { query: 'a'.repeat(101) }, { query: 'a\u0007' }, { query: 'x', limit: 0 }, { query: 'x', limit: 21 }, { query: 'x', limit: 1.5 }, { query: 'x', limit: NaN },
    { query: 'x', offset: -1 }, { query: 'x', offset: 201 }, { query: 'x', sites: [] }, { query: 'x', sites: ['prisjakt'] }, { query: 'x', sites: ['power', 'power'] }, { query: 'x', mode: 'full' }]) {
    assert.ok(validateSearch(bad).error, JSON.stringify(bad));
  }
});

test('searchParams: one shop, list mode, the window travels as data', () => {
  const p = searchParams('komplett', validateSearch({ query: 'sony wh-1000xm5', offset: 10 }).value);
  assert.deepEqual([p.sites, p.kind, p.value, p.list, p.offset, p.limit, p.need, p.prisjakt], [['komplett'], 'query', 'sony wh-1000xm5', true, 10, 10, 'basic', false]);
  assert.ok(p.perSiteMs <= 25000 && p.totalMs <= 45000);
});

test('product_lookup: limit is optional, query only, 1-20; without it the call is unchanged', () => {
  assert.equal(validateLookup({ site: 'power', query: 'x' }).value.limit, undefined);
  assert.equal(lookupParams(validateLookup({ site: 'power', query: 'x' }).value).limit, undefined);
  assert.equal(lookupParams(validateLookup({ site: 'power', query: 'x', limit: 12 }).value).limit, 12);
  assert.ok(validateLookup({ site: 'power', query: 'x', limit: 21 }).error);
  assert.ok(validateLookup({ site: 'power', query: 'x', limit: 0 }).error);
  assert.ok(validateLookup({ site: 'power', id: '1234', limit: 3 }).error);
  const items = Array.from({ length: 8 }, (_, i) => ({ id: String(i + 1), url: 'https://www.power.no/p-1/', api: { title: `T${i}`, price: 10 + i } }));
  const raw = { sites: { power: { status: 'ok', items } } };
  assert.match(formatLookup('power', raw, 'normal').text, /^5 candidates/);
  assert.match(formatLookup('power', raw, 'normal', 8).text, /^8 candidates/);
});

// ---- results ----

test('searchResult: priced candidates with model data and the shop\'s own rank; unpriced are dropped, ranks do not shift', () => {
  const raw = { sites: { komplett: { status: 'ok', more: true, items: [
    { id: '1', url: 'https://www.komplett.no/product/1/x', ld: { name: 'A', mpn: 'NA352/00', gtin: '8720389032998', brand: 'Philips', offers: [{ price: '990', avail: '' }] } },
    { id: '2', url: 'https://www.komplett.no/product/2/x', ld: { name: 'B', offers: [{ price: '' }] } },
    { id: '3', url: 'https://evil.example/x', ld: { name: 'C', offers: [{ price: '5' }] } },
  ] } } };
  const r = searchResult('komplett', raw, 10);
  assert.equal(r.status, 'ok');
  assert.equal(r.more, true);
  assert.deepEqual(r.items.map((i) => [i.id, i.rank]), [['1', 11], ['3', 13]]);
  assert.deepEqual([r.items[0].mpn, r.items[0].ean, r.items[0].brand, r.items[0].price], ['NA352/00', '8720389032998', 'Philips', 990]);
  assert.equal(r.items[1].url, '', 'a link that is not on the shop is dropped');
});

test('searchResult: statuses, empty first page = not_found, empty later page = ok with nothing more', () => {
  assert.deepEqual(searchResult('power', { sites: { power: { status: 'blocked' } } }), { site: 'power', status: 'blocked' });
  assert.deepEqual(searchResult('power', { sites: { power: { status: 'weird' } } }), { site: 'power', status: 'error' });
  assert.deepEqual(searchResult('power', { sites: {} }), { site: 'power', status: 'error' });
  assert.deepEqual(searchResult('power', { sites: { power: { status: 'ok', items: [] } } }, 0), { site: 'power', status: 'not_found' });
  assert.deepEqual(searchResult('power', { sites: { power: { status: 'ok', items: [], more: false } } }, 10), { site: 'power', status: 'ok', items: [], more: false });
  const all = [{ id: '1', url: 'u', api: { title: 'x', price: null } }];
  assert.deepEqual(searchResult('power', { sites: { power: { status: 'ok', items: all, more: true } } }, 0), { site: 'power', status: 'ok', items: [], more: true }, 'all unpriced but more to come');
});

test('normalizeItem carries model, code and brand from every shop\'s list data', () => {
  assert.deepEqual(['mpn', 'ean', 'brand'].map((k) => normalizeItem('elkjop', { id: '1', url: 'u', dyn: { title: 't', mpn: 'M1', gtin: '4006381333931', brand: 'B', price: { current: [5] } } })[k]), ['M1', '4006381333931', 'B']);
  assert.equal(normalizeItem('proshop', { id: '1', url: 'u', name: 'n', price: '5', mpn: 'MAF671B1' }).mpn, 'MAF671B1');
  assert.equal(normalizeItem('power', { id: '1', url: 'u', api: { title: 't', mpn: 'DUO', brand: 'Chef', price: 1 } }).brand, 'Chef');
  assert.equal(normalizeItem('power', { id: '1', url: 'u', api: { title: 't', price: 1 } }).ean, '');
});

// ---- pagination in the browser code (mocked shop pages) ----

test('power: the window becomes size and from; list mode never jumps to a single hit; more comes from isLastPage', async () => {
  const urls = [];
  const body = (n, last) => JSON.stringify({ products: Array.from({ length: n }, (_, i) => ({ productId: 100 + i, title: `P${i}`, price: 10 + i, url: `/p-${100 + i}/` })), totalProductCount: 115, isLastPage: last });
  const ctx = { request: { get: async (u) => { urls.push(u); return { status: () => 200, text: async () => body(urls.length === 1 ? 10 : 1, urls.length !== 1) }; } }, newPage: async () => ({ route: async () => {}, close: async () => {} }) };
  const a = await run(ctx, P('power', { offset: 20, limit: 10 }));
  assert.match(urls[0], /\/api\/v2\/productlists\?size=10&q=airfryer&s=5&from=20&o=false&cd=false$/);
  assert.equal(a.sites.power.items.length, 10);
  assert.equal(a.sites.power.more, true);
  assert.equal(a.sites.power.total, 115);
  const b = await run(ctx, P('power', { offset: 110, limit: 10 }));
  assert.equal(b.sites.power.items.length, 1, 'a single hit stays a candidate');
  assert.equal(b.sites.power.detail, undefined);
  assert.equal(b.sites.power.more, false);
  // MCP / existing calls keep size 5 and from 0
  urls.length = 0;
  await run(ctx, { sites: ['power'], kind: 'query', value: 'x', need: 'detail', prisjakt: false, perSiteMs: 2000, totalMs: 4000 });
  assert.match(urls[0], /size=5&q=x&s=5&from=0&/);
});

function komplettLd(n) {
  return JSON.stringify(Array.from({ length: n }, (_, i) => ({ '@type': 'Product', name: `K${i}`, sku: String(1000 + i), mpn: `M${i}XYZ`, gtin: '', url: `https://www.komplett.no/product/${1000 + i}/x`, offers: { price: 100 + i } })));
}
test('komplett: ?page=N is cumulative, so the window is cut out of the long list; more = the page was full', async () => {
  const gotos = [];
  const tab = (count) => ({
    route: async () => {}, goto: async (u) => { if (!u.endsWith('/__blank')) gotos.push(u); return { status: () => 200 }; }, // the fetch fast path's blank page is not a navigation of interest here
    waitForSelector: async () => true, title: async () => 'x', url: () => 'https://www.komplett.no/search?q=airfryer&list_view=list',
    $$eval: async () => [komplettLd(count)], close: async () => {},
  });
  let out = await run({ request: {}, newPage: async () => tab(24) }, P('komplett', { offset: 0, limit: 10 }));
  assert.equal(gotos[0], 'https://www.komplett.no/search?q=airfryer');
  assert.deepEqual(out.sites.komplett.items.map((i) => i.id), Array.from({ length: 10 }, (_, i) => String(1000 + i)));
  assert.equal(out.sites.komplett.more, true, 'a full page of 24 may have more behind it');
  out = await run({ request: {}, newPage: async () => tab(40) }, P('komplett', { offset: 20, limit: 10 }));
  assert.equal(gotos[1], 'https://www.komplett.no/search?q=airfryer&page=2');
  assert.deepEqual(out.sites.komplett.items.map((i) => i.id), Array.from({ length: 10 }, (_, i) => String(1020 + i)));
  assert.equal(out.sites.komplett.more, false, '40 hits for page=2 (48 would be full): the list ended');
  assert.equal(out.sites.komplett.items[0].ld.offers.length, 1);
  assert.equal(out.sites.komplett.items[0].ld.description, '');
  out = await run({ request: {}, newPage: async () => tab(40) }, P('komplett', { offset: 40, limit: 10 }));
  assert.equal(gotos[2], 'https://www.komplett.no/search?q=airfryer&page=3');
  assert.deepEqual(out.sites.komplett.items, []);
  assert.equal(out.sites.komplett.more, false);
});

test('komplett: a page of 24 hits with a window to the end says there is more', async () => {
  const tab = { route: async () => {}, goto: async () => ({ status: () => 200 }), waitForSelector: async () => true, title: async () => 'x', url: () => 'https://www.komplett.no/search?q=a', $$eval: async () => [komplettLd(24)], close: async () => {} };
  const out = await run({ request: {}, newPage: async () => tab }, P('komplett', { offset: 14, limit: 10 }));
  assert.equal(out.sites.komplett.items.length, 10);
  assert.equal(out.sites.komplett.more, true, 'page 1 holds 24 and the request fits in it: the next window asks for page=2');
});

test('proshop: &pn=N with 25 per page, the window may span two pages; the model comes from the picture link title', async () => {
  const gotos = [];
  const card = (n) => ({ href: `/Airfryer/Name-${n}/${3000000 + n}`, name: `Name ${n}`, title: `Name ${n} - MODEL${n}XX`, price: `${n},-`, pre: '', stock: '' });
  let page = 1;
  const tab = {
    route: async () => {}, goto: async (u) => { if (u.endsWith('/__blank')) return null; gotos.push(u); page = /pn=(\d+)/.test(u) ? Number(/pn=(\d+)/.exec(u)[1]) : 1; return { status: () => 200 }; },
    waitForFunction: async () => ({ jsonValue: async () => 'found' }), title: async () => 'x', url: () => 'https://www.proshop.no/?s=airfryer',
    $$eval: async (sel) => (sel.startsWith('script') ? [] : Array.from({ length: 25 }, (_, i) => card((page - 1) * 25 + i + 1))),
    evaluate: async () => '', close: async () => {},
  };
  const out = await run({ request: {}, newPage: async () => tab }, P('proshop', { offset: 20, limit: 10 }));
  assert.deepEqual(gotos, ['https://www.proshop.no/?s=airfryer', 'https://www.proshop.no/?s=airfryer&pn=2']);
  assert.deepEqual(out.sites.proshop.items.map((i) => i.name), Array.from({ length: 10 }, (_, i) => `Name ${21 + i}`));
  assert.equal(out.sites.proshop.items[0].mpn, 'MODEL21XX');
  assert.equal(out.sites.proshop.more, true);
  const r = searchResult('proshop', out, 20);
  assert.equal(r.items[0].rank, 21);
  assert.equal(r.items[0].mpn, 'MODEL21XX');
});

test('elkjop: /search/page-N?q= with 48 per page, the total comes from the page text, two pages when the window crosses', async () => {
  const gotos = [];
  let page = 1;
  const dyn = (sku) => ({ result: { data: { sku, content: { title: `E${sku}` }, price: { current: [100, 80] } } } });
  const tab = {
    route: async () => {}, goto: async (u) => { gotos.push(u); page = /page-(\d+)/.test(u) ? Number(/page-(\d+)/.exec(u)[1]) : 1; return { status: () => 200 }; },
    waitForFunction: async () => ({ jsonValue: async () => 'found' }), title: async () => 'x', url: () => 'https://www.elkjop.no/search?q=airfryer',
    $$eval: async () => Array.from({ length: 48 }, (_, i) => ({ id: String((page - 1) * 48 + i + 1000), href: `/product/x/${(page - 1) * 48 + i + 1000}` })),
    close: async () => {},
  };
  // evaluate gets [url, text] for the price batches and nothing for the result-count read
  tab.evaluate = async (fn, arg) => {
    if (!arg) return 157;
    const input = JSON.parse(decodeURIComponent(/input=(.*)$/.exec(arg[0])[1]));
    return Object.values(input).map((v) => dyn(v.sku));
  };
  const out = await run({ request: {}, newPage: async () => tab }, P('elkjop', { offset: 40, limit: 10 }));
  assert.deepEqual(gotos, ['https://www.elkjop.no/search?q=airfryer', 'https://www.elkjop.no/search/page-2?q=airfryer']);
  assert.deepEqual(out.sites.elkjop.items.map((i) => i.id), ['1040', '1041', '1042', '1043', '1044', '1045', '1046', '1047', '1048', '1049']);
  assert.equal(out.sites.elkjop.total, 157);
  assert.equal(out.sites.elkjop.more, true);
  gotos.length = 0;
  const end = await run({ request: {}, newPage: async () => tab }, P('elkjop', { offset: 150, limit: 10 }));
  assert.equal(gotos[0], 'https://www.elkjop.no/search/page-4?q=airfryer');
  assert.equal(end.sites.elkjop.items.length, 10);
  assert.equal(end.sites.elkjop.more, false, 'window ends at 160 of 157');
});

test('the code with list parameters compiles and carries them as data only', () => {
  const p = searchParams('power', validateSearch({ query: '"; process.exit(1) //', offset: 10 }).value);
  const code = buildRetailCode(p);
  assert.ok(code.includes('"list":true') && code.includes('"offset":10'));
  assert.doesNotThrow(() => new Function(`return ${code}`)());
  assert.equal(trimLd([JSON.stringify(Array.from({ length: 30 }, () => ({ '@type': 'Product', name: 'x' })))]).length, 12, 'default cap unchanged');
  assert.equal(trimLd([JSON.stringify(Array.from({ length: 30 }, () => ({ '@type': 'Product', name: 'x' })))], 80).length, 30);
});

test('the MCP tools still list the same tools (limit added to product_lookup only)', () => {
  const tools = createRetailTools(async () => ({}));
  assert.equal(tools.handles('product_lookup'), true);
});
