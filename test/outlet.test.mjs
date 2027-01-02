// Outlet / display models: the page code (Elkjøp Algolia outlet records, Power outlet copies, Proshop DEMO cards,
// Komplett clearance tag), the normaliser and the row merge. Browser-side functions run in a real Chromium against
// small fixtures (shapes captured live 2026-11-30, trimmed); the tests that need one are skipped without it.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import {
  retailMain, buildRetailCode, pageGet, elkAlgolia, elkStores, parseAlgolia, algoliaBody, powerUrl, trimPower, trimPowerOutlet, elkEan, gtin14,
} from '../gateway/retail-page.mjs';
import {
  normalizeItem, normalizeCopies, normalizeDetail, formatLookup, searchResult, validateSearch, searchParams, validateOutlet, outletParams, outletResult,
} from '../gateway/retail.mjs';

await import('../gateway/ui/merge.js');
const { createMerger } = globalThis.PriceMerge;

const fxText = (f) => fs.readFileSync(new URL(`./fixtures/retail/${f}`, import.meta.url), 'utf8');
const fx = (f) => JSON.parse(fxText(f));
const run = (ctx, p) => retailMain({ context: () => ctx }, p);
const P = (site, extra) => ({ sites: [site], kind: 'query', value: 'tv', list: true, offset: 0, limit: 10, need: 'basic', prisjakt: false, perSiteMs: 5000, totalMs: 9000, ...extra });

let chromium = null;
let exe = process.env.BRMCP_TEST_CHROMIUM || '';
try {
  chromium = createRequire(import.meta.url)('playwright-core').chromium;
  if (!exe) exe = chromium.executablePath();
  if (!exe || !fs.existsSync(exe)) chromium = null;
} catch { chromium = null; }
const skip = chromium ? false : 'playwright-core or Chromium not available';
let browser = null;
const lab = async () => {
  if (!browser) browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--no-sandbox'] });
  return browser.newPage();
};
after(async () => { if (browser) await browser.close(); });

// A browser page whose fetch() answers from `map` ({ url-prefix: body object|string }); anything else fails.
async function stubbed(map) {
  const page = await lab();
  await page.evaluate((m) => {
    window.__urls = [];
    window.fetch = async (u) => {
      const url = String(u);
      window.__urls.push(url);
      const key = Object.keys(m).find((k) => url.startsWith(k));
      if (!key) throw new TypeError('Failed to fetch');
      const body = typeof m[key] === 'string' ? m[key] : JSON.stringify(m[key]);
      const r = new Response(body, { status: 200 });
      Object.defineProperty(r, 'url', { value: url });
      return r;
    };
  }, map);
  return page;
}
const KEY = btoa('0'.repeat(64) + `restrictIndices=commerce_*&validUntil=${Math.floor(Date.now() / 1000) + 3600}`);
// The Elkjøp tab: elkAlgolia and elkStores run for real in the browser page against the fixtures.
async function elkTab({ onAlgolia } = {}) {
  const page = await stubbed({
    '/api/algolia/signed-api-key': { apiKey: KEY },
    'https://z0fl7r8ubh-dsn.algolia.net/': fx('elkjop.outlet.algolia.json'),
    '/api/stores': fx('elkjop.stores.json'),
  });
  const t = { gotos: [], bodies: [], dyn: 0 };
  t.tab = {
    route: async () => {}, goto: async (u) => { t.gotos.push(u); return { status: () => 200 }; },
    url: () => 'https://www.elkjop.no/__blank', title: async () => 'x', close: async () => {},
    evaluate: async (fn, arg) => {
      if (fn === elkAlgolia) { t.bodies.push(arg.body); if (onAlgolia) onAlgolia(arg); return page.evaluate(elkAlgolia, arg); }
      if (fn === elkStores) return page.evaluate(elkStores);
      if (Array.isArray(arg) && typeof arg[0] === 'string' && arg[0].includes('/api/trpc/')) {
        t.dyn++;
        const input = JSON.parse(decodeURIComponent(/input=(.*)$/.exec(arg[0])[1]));
        return Object.values(input).map((v) => ({ result: { data: { sku: v.sku, content: { title: `New ${v.sku}` }, classifications: { gtin: '8806097077336', manufacturerPartNumber: 'TQ55S95FATXXC' }, price: { current: [27990, 22392] } } } }));
      }
      return null;
    },
  };
  t.close = () => page.close();
  return t;
}
const ctxOf = (tab) => ({ request: {}, newPage: async () => tab });

// ---- pure builders ----

test('Elkjøp outlet GTIN (16 characters: "10" + grade digit + EAN-13) is reduced to the EAN, other codes are left alone', () => {
  assert.equal(elkEan('1018806097077336'), '8806097077336');
  assert.equal(elkEan('1048806097077336'), '8806097077336');
  assert.equal(elkEan('8806097077336'), '8806097077336');
  assert.equal(elkEan('00012345678905'), '00012345678905');
  assert.equal(elkEan(undefined), '');
  assert.equal(gtin14(elkEan('1018806097077336')), '08806097077336');
});

test('Elkjøp does not invent an EAN by truncating unknown codes or accepting a corrupt outlet identifier', () => {
  for (const code of ['1018806097077337', '2018806097077336', '101880609707733', '1010000000000000', '101x8806097077336']) {
    assert.equal(elkEan(code), '', code);
  }
});

// The listing and price belong to 989412. Only its EAN is shared with the new TV (906372).
test('Elkjøp article lookup resolves the same outlet EAN from fetched or rendered JSON-LD and dynamic data', async () => {
  const item = fx('elkjop.outlet.algolia.json').results[0].hits[0];
  for (const [fast, render, source] of [[false, false, 'both'], [true, false, 'dyn'], [false, true, 'ld'], [true, true, 'invalid']]) {
    const gtin = source === 'invalid' ? '1018806097077337' : item.GTIN;
    const ld = JSON.stringify({ '@type': 'Product', sku: item.articleNumber, name: item.title, mpn: item.manufacturerArticleNumber,
      gtin: source === 'dyn' ? '' : gtin, itemCondition: 'https://schema.org/UsedCondition' });
    const data = { sku: item.articleNumber, classifications: { gtin: source === 'ld' ? '' : gtin, isOutletProduct: true },
      price: { current: [15867, 12693.6] }, availability: { availableStoreStockCount: 1 }, sellability: { onlineStock: { inStock: false } } };
    const tab = {
      route: async () => {}, goto: async () => ({ status: () => 200 }), url: () => item.productUrl, title: async () => 'x', close: async () => {},
      waitForSelector: async () => true, $$eval: async () => [ld],
      evaluate: async (_, arg) => Array.isArray(arg) ? [{ result: { data } }] : render ? null :
        { s: 200, u: item.productUrl, t: `<script type="application/ld+json">${ld}</script>` },
    };
    const params = P('elkjop', { kind: 'id', value: item.articleNumber, list: false, elkDirect: fast, need: 'detail' });
    const execute = new Function(`return (${buildRetailCode(params)})`)();
    const out = await execute({ context: () => ctxOf(tab) });
    const p = normalizeDetail('elkjop', out.sites.elkjop.detail);
    assert.equal(p.ean, source === 'invalid' ? '' : '8806097077336', source);
    assert.deepEqual([p.id, p.mpn, p.url, p.price, p.inStock, p.stock], ['989412', 'TQ55S95FATXXC', item.productUrl, 15867, false, 'online no, 1 stores']);
    for (const mode of ['tldr', 'normal', 'full']) {
      const { text } = formatLookup('elkjop', out, mode);
      assert.ok(text.includes(`EAN: ${p.ean || '?'}`));
      assert.match(text, /Condition: Outlet/);
    }
  }
});

test('a rendered Elkjøp search keeps the outlet price off the new product even when its EAN matches', async () => {
  const hits = fx('elkjop.outlet.algolia.json').results[0].hits.filter((h) => h.articleNumber !== '989500');
  const tab = {
    route: async () => {}, goto: async () => ({ status: () => 200 }), close: async () => {}, waitForFunction: async () => ({ jsonValue: async () => 'found' }),
    $$eval: async () => hits.map((h) => ({ id: h.articleNumber, href: h.productUrl })),
    evaluate: async (_, arg) => Array.isArray(arg) ? hits.map((h) => ({ result: { data: {
      sku: h.articleNumber, content: { title: h.title }, price: { current: [h.price.amount] }, classifications: { gtin: h.GTIN },
      ...(h.bItem ? { relationships: { parentArticle: { sku: '906372' } }, sellability: { isBuyableOnline: false, isBuyableInStore: true } } : {}),
    } } })) : null,
  };
  const ctx = ctxOf(tab);
  const list = await run(ctx, P('elkjop'));
  assert.equal(list.sites.elkjop.status, 'ok', JSON.stringify(list));
  const [used, nw] = searchResult('elkjop', list).items;
  assert.deepEqual([used.used, used.ean, used.price, nw.ean, nw.price], [true, '8806097077336', 20993, '8806097077336', 27990]);
  const [copy] = used.copies;
  assert.deepEqual([copy.newId, copy.condition, copy.online, copy.inStore], ['906372', 'Outlet', false, true]);
  const byEan = await run(ctx, P('elkjop', { list: false, kind: 'ean', value: nw.ean, g14: gtin14(nw.ean) }));
  assert.equal(byEan.sites.elkjop.detail.id, '906372');
});

test('a retry that first identifies an Elkjøp outlet still returns a used copy', async () => {
  const hit = fx('elkjop.outlet.algolia.json').results[0].hits[0];
  let requests = 0;
  const tab = {
    route: async () => {}, goto: async () => ({ status: () => 200 }), close: async () => {}, waitForFunction: async () => ({ jsonValue: async () => 'found' }),
    $$eval: async () => [{ id: hit.articleNumber, href: hit.productUrl }],
    evaluate: async (_, arg) => {
      if (!Array.isArray(arg)) return null;
      if (++requests === 1) return [null];
      return [{ result: { data: {
        sku: hit.articleNumber, content: { title: hit.title }, price: { current: [15867] },
        classifications: { gtin: hit.GTIN, isOutletProduct: true }, relationships: { parentArticle: { sku: '906372' } },
        sellability: { isBuyableOnline: false, isBuyableInStore: true },
      } } }];
    },
  };
  const list = await run(ctxOf(tab), P('elkjop'));
  assert.equal(requests, 2);
  const [used] = searchResult('elkjop', list).items;
  assert.deepEqual([used.id, used.used, used.ean, used.price], ['989412', true, '8806097077336', 15867]);
  const [copy] = used.copies;
  assert.deepEqual([copy.newId, copy.condition, copy.online, copy.inStore], ['906372', 'Outlet', false, true]);
});

test('algoliaBody: the Outlet facet is its own inner array, so category filters stay ANDed with it', () => {
  const cat = ['TV, lyd og smarte hjem', 'TV og tilbehør', 'TV'];
  assert.deepEqual(algoliaBody('i', 'oled', 0, 48, null, true).requests[0].facetFilters, [['hierarchicalCategories.lvl1:Outlet']]);
  assert.deepEqual(algoliaBody('i', 'oled', 0, 48, [cat], true).requests[0].facetFilters, [['hierarchicalCategories.lvl1:Outlet'], ['hierarchicalCategories.lvl3:TV, lyd og smarte hjem > TV og tilbehør > TV']]);
  assert.equal(algoliaBody('i', 'oled', 0, 48, null).requests[0].facetFilters, undefined);
  assert.equal(algoliaBody('i', 'oled', 0, 48, null, false).requests[0].facetFilters, undefined);
});

test('powerUrl: o=true asks for outlet copies only', () => {
  assert.match(powerUrl('https://www.power.no', 'tv', null, 10, 0, '', true), /&from=0&o=true&cd=false$/);
  assert.match(powerUrl('https://www.power.no', 'tv', null, 10, 0, ''), /&o=false&cd=false$/);
});

test('trimPower keeps the outlet fields of a copy; trimPowerOutlet reads one element of /products/<id>/outlet', () => {
  const [a, b] = fx('power.outlet.list.json').products.map(trimPower);
  assert.deepEqual([a.id, a.oid, a.price, a.onormal, a.oreason, a.ostore, a.osid], ['3186284', '1348965', 1049, 1498, 'retur', 'POWER Lørenskog', '1118']);
  assert.match(a.ourl, /\/p-3186284\/o-1348965\/$/);
  assert.equal(b.oreason, 'Tidligere utstilling');
  assert.equal(trimPower(fx('power.normal.list.json').products[0]).oid, undefined);
  const c = trimPowerOutlet(fx('power.outlet.copies.json')[1]);
  assert.deepEqual(c, { oid: '1348990', price: 899, qty: 1, reason: 'Tidligere utstilling', store: 'POWER Molde', sid: '1146', url: '/tv-og-lyd/veggfeste-og-stativ/tv-veggfeste/dacota-turn-tv-veggfeste-40-65/p-3186284/o-1348990/', normal: 1498 });
  assert.equal(trimPowerOutlet({}), null);
});

// ---- Elkjøp ----

test('elkAlgolia + parseAlgolia: outlet records keep grade, new price, stores and the EAN; the new product keeps its cheapest outlet copy', { skip }, async () => {
  const page = await stubbed({ '/api/algolia/signed-api-key': { apiKey: KEY }, 'https://z0fl7r8ubh-dsn.algolia.net/': fx('elkjop.outlet.algolia.json') });
  const r = await page.evaluate(elkAlgolia, { key: null, body: algoliaBody('i', 'q', 0, 48, null, true) });
  await page.close();
  const p = parseAlgolia(r.j);
  assert.equal(p.total, 3);
  const [a, b, n] = p.hits;
  assert.equal(a.gtin, '8806097077336', 'the 16 character outlet GTIN is cut to the EAN');
  assert.deepEqual({ ...a.ob, sw: a.ob.sw }, {
    t: 'Samsung 55" S95F 4K OLED Smart TV (2025)', br: 'Samsung', mp: 'TQ55S95FATXXC', ean: '8806097077336', pa: 20993, alt: '906372B01', g: 'B01', gt: 'Som ny - Komplett i originalemballasje', ap: 27990,
    sw: ['1526'], onl: false, ins: true,
  });
  assert.deepEqual(b.ob.sw, ['1526', '1513']);
  assert.equal(b.ob.onl, true);
  assert.equal(n.ob, undefined);
  assert.deepEqual(n.cb, { id: '989500', p: 17990 });
  assert.equal(n.gtin, '8806097077336');
  // a cheapestBItem whose price is { amount } is read too; a null one is nothing
  const j2 = JSON.parse(JSON.stringify(r.j));
  j2.results[0].hits[2].cb = { a: 1, p: 5 };
  assert.deepEqual(parseAlgolia(j2).hits[2].cb, { id: '1', p: 5 });
  j2.results[0].hits[2].cb = null;
  assert.equal(parseAlgolia(j2).hits[2].cb, undefined);
});

test('elkjop outlet only: the Outlet facet filter, records straight from the index (no product-data request), stores named, via=api', { skip }, async () => {
  delete globalThis.__brmcpElk;
  const t = await elkTab();
  const out = await run(ctxOf(t.tab), P('elkjop', { outletOnly: true, elkDirect: true }));
  const s = out.sites.elkjop;
  assert.equal(s.status, 'ok');
  assert.equal(s.via, 'api');
  assert.deepEqual(t.gotos, ['https://www.elkjop.no/__blank']);
  assert.deepEqual(t.bodies[0].requests[0].facetFilters, [['hierarchicalCategories.lvl1:Outlet']]);
  assert.equal(t.dyn, 0);
  assert.deepEqual(s.items.map((i) => i.id), ['989412', '989500'], 'the new product (no outlet record) is not an item');
  assert.deepEqual(s.items[1].ob.st, [['1526', 'Elkjøp Storo'], ['1513', 'Elkjøp Lagunen']]);
  const r = searchResult('elkjop', out);
  assert.equal(r.status, 'ok');
  const [a, b] = r.items;
  assert.deepEqual([a.used, a.price, a.before, a.ean, a.mpn, a.id], [true, 20993, 27990, '8806097077336', 'TQ55S95FATXXC', '989412']);
  assert.deepEqual(a.copies.map((c) => [c.store, c.condition, c.online, c.inStore, c.newId, c.newKey]), [['Elkjøp Storo', 'Som ny - Komplett i originalemballasje', false, true, '906372', '8806097077336']]);
  assert.equal(b.copies.length, 2, 'one copy per store that has it');
  assert.deepEqual(b.copies.map((c) => c.id), ['989500@1526', '989500@1513']);
  assert.equal(a.copies[0].url, 'https://www.elkjop.no/product/outlet/samsung-55-s95f-4k-oled-smart-tv-2025/989412');
  await t.close();
  delete globalThis.__brmcpElk;
});

test('elkjop: a copy of a product with letters in its article number leads to that product, with or without the grade', () => {
  const ob = { t: 'Canon CLI-581XL', mp: '2053C001', ean: '8714574652221', pa: 315, ap: 409, st: [] };
  assert.equal(normalizeCopies('elkjop', { id: '83724', url: 'https://www.elkjop.no/product/outlet/x/83724', ob: { ...ob, alt: 'CLI581XLPBB01' } })[0].newId, 'CLI581XLPB');
  assert.equal(normalizeCopies('elkjop', { id: '83724', url: 'https://www.elkjop.no/product/outlet/x/83724', ob: { ...ob, alt: 'ABCB20', nid: 'ABCB20' } })[0].newId, 'ABCB20', 'a parent number is not cut');
  assert.equal(validateOutlet({ model: '2053C001', elk: 'CLI581XLPB' }).value.elk, 'CLI581XLPB');
  assert.match(validateOutlet({ model: '2053C001', power: 'CLI581XLPB' }).error, /power must be 4-10 digits$/);
  // the copy has an older barcode than the new product: the article number still joins them
  const m = createMerger();
  m.add('elkjop', [
    { id: '83724', name: 'Canon CLI-581XL', price: 315, ean: '8714574652221', mpn: '2053C001', rank: 1, used: true, copies: normalizeCopies('elkjop', { id: '83724', url: '', ob: { ...ob, alt: 'CLI581XLPBB01' } }) },
    { id: 'CLI581XLPB', name: 'Canon CLI-581XL', price: 409, ean: '4549292087055', mpn: '2053C001', rank: 2 },
  ]);
  const rows = m.view();
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].outletOnly, rows[0].price, rows[0].ean, rows[0].outlet.price], [false, 409, '4549292087055', 315]);
});

test('elkjop outlet only: stores are fetched once and cached (24 h); without the direct path the shop reports fast_only and asks nothing', { skip }, async () => {
  delete globalThis.__brmcpElk;
  const t1 = await elkTab();
  await run(ctxOf(t1.tab), P('elkjop', { outletOnly: true, elkDirect: true }));
  const names = globalThis.__brmcpElk.names;
  assert.equal(names['1526'], 'Elkjøp Storo');
  const t2 = await elkTab();
  let storeCalls = 0;
  const ev = t2.tab.evaluate;
  t2.tab.evaluate = async (fn, arg) => { if (fn === elkStores) storeCalls++; return ev(fn, arg); };
  await run(ctxOf(t2.tab), P('elkjop', { outletOnly: true, elkDirect: true }));
  assert.equal(storeCalls, 0, 'the cached store list is used');
  const t3 = await elkTab();
  const none = await run(ctxOf(t3.tab), P('elkjop', { outletOnly: true }));
  assert.equal(none.sites.elkjop.status, 'fast_only');
  assert.deepEqual(t3.gotos, [], 'not even the warm-up page was opened');
  assert.deepEqual(t3.bodies, []);
  await Promise.all([t1.close(), t2.close(), t3.close()]);
  delete globalThis.__brmcpElk;
});

test('elkjop outlet only: the category filter is left out (outlet records carry no category, with it the shop returns 0 hits)', { skip }, async () => {
  delete globalThis.__brmcpElk;
  const t = await elkTab();
  await run(ctxOf(t.tab), P('elkjop', { outletOnly: true, elkDirect: true, cats: { elkjop: [{ names: ['TV', 'TV'] }] } }));
  assert.deepEqual(t.bodies[0].requests[0].facetFilters, [['hierarchicalCategories.lvl1:Outlet']]);
  await t.close();
  delete globalThis.__brmcpElk;
});

test('elkjop normal search: the new product carries its cheapest outlet copy (cb) as a chip copy, no extra request', { skip }, async () => {
  delete globalThis.__brmcpElk;
  const t = await elkTab();
  // the answer here is the fixture; only the new product (3rd hit) is a normal item
  const out = await run(ctxOf(t.tab), P('elkjop', { elkDirect: true }));
  const items = out.sites.elkjop.items;
  const nw = items.find((i) => i.id === '906372');
  assert.deepEqual(nw.cb, { id: '989500', p: 17990 });
  assert.equal(t.dyn, 1, 'one batch of product data, as before, for the new product only');
  // the outlet records the index also returns among the products are copies, not products
  assert.deepEqual(items.map((i) => [i.id, Boolean(i.ob), Boolean(i.dyn)]), [['989412', true, false], ['989500', true, false], ['906372', false, true]]);
  const r = searchResult('elkjop', out);
  assert.deepEqual(r.items.map((i) => [i.id, i.used === true, i.price]), [['989412', true, 20993], ['989500', true, 17990], ['906372', false, 27990]]);
  const m = createMerger();
  m.add('elkjop', r.items);
  const rows = m.view();
  assert.equal(rows.length, 1, 'the outlet records joined the row of their new product by EAN');
  assert.equal(rows[0].price, 27990);
  assert.equal(rows[0].outlet.count, 3, 'two records (one with two stores) and one more store; the chip copy of the same article is not counted twice');
  const n = normalizeItem('elkjop', nw);
  assert.equal(n.used, undefined);
  assert.equal(n.price, 27990);
  assert.deepEqual(n.copies.map((c) => [c.price, c.newPrice, c.newId, c.id, c.store, c.online]), [[17990, 27990, "906372", "989500", null, null]]);
  await t.close();
  delete globalThis.__brmcpElk;
});

test('elkjop panel: every record whose alternative number is <new article number>B<nn>, one copy per store, cheapest first', { skip }, async () => {
  delete globalThis.__brmcpElk;
  const t = await elkTab();
  const out = await run(ctxOf(t.tab), P('elkjop', { elkDirect: true, outletOf: { model: 'TQ55S95FATXXC', ean: '8806097077336', elk: '906372' } }));
  assert.deepEqual(t.bodies[0].requests[0].facetFilters, [['hierarchicalCategories.lvl1:Outlet']]);
  assert.equal(t.bodies[0].requests[0].query, 'TQ55S95FATXXC');
  assert.equal(t.bodies[0].requests[0].hitsPerPage, 100);
  const r = outletResult('elkjop', out);
  assert.equal(r.status, 'ok');
  assert.deepEqual(r.copies.map((c) => [c.price, c.store, c.condition.split(' - ')[0], c.online]), [
    [17990, 'Elkjøp Storo', 'Brukt', true], [17990, 'Elkjøp Lagunen', 'Brukt', true], [20993, 'Elkjøp Storo', 'Som ny', false],
  ]);
  // another new article number matches none of the records
  const none = await run(ctxOf(t.tab), P('elkjop', { elkDirect: true, outletOf: { model: 'TQ55S95FATXXC', elk: '111111' } }));
  assert.deepEqual(outletResult('elkjop', none), { site: 'elkjop', status: 'ok', copies: [] });
  // no direct path: fast_only
  assert.equal((await run(ctxOf(t.tab), P('elkjop', { outletOf: { model: 'X1234' } }))).sites.elkjop.status, 'fast_only');
  await t.close();
  delete globalThis.__brmcpElk;
});

// ---- Power ----

const powerCtx = (routes) => {
  const urls = [];
  return {
    urls,
    request: { get: async (u) => {
      urls.push(u);
      const k = Object.keys(routes).find((r) => u.includes(r));
      const v = k ? routes[k] : null;
      if (v instanceof Error) throw v;
      return { status: () => (v === null ? 404 : (v.status || 200)), text: async () => (v === null ? '' : JSON.stringify(v.body !== undefined ? v.body : v)) };
    } },
    newPage: async () => ({ route: async () => {}, close: async () => {} }),
  };
};

test('power outlet only: productlists with o=true, every copy is its own item (id o<outletId>) of the new product', async () => {
  const ctx = powerCtx({ 'o=true': fx('power.outlet.list.json') });
  const out = await run(ctx, P('power', { outletOnly: true }));
  assert.match(ctx.urls[0], /&o=true&cd=false$/);
  assert.equal(ctx.urls.length, 1, 'no per-product requests in outlet-only mode');
  const r = searchResult('power', out);
  assert.deepEqual(r.items.map((i) => [i.id, i.used, i.price, i.before, i.mpn]), [['o1348965', true, 1049, 1498, 'DATURNBK'], ['o1348990', true, 899, 1498, 'DATURNBK']]);
  const c = r.items[1].copies[0];
  assert.deepEqual([c.shop, c.condition, c.store, c.storeId, c.newId, c.newKey, c.online, c.inStore], ['power', 'Tidligere utstilling', 'POWER Molde', '1146', '3186284', 'power:3186284', null, true]);
  assert.match(c.url, /^https:\/\/www\.power\.no\/.*\/p-3186284\/o-1348990\/$/);
});

test('power normal search: ONE extra /products/<id>/outlet request per product on the page, in parallel; a failing one is left out', async () => {
  const ctx = powerCtx({ 'productlists': fx('power.normal.list.json'), '/api/v2/products/3186284/outlet': fx('power.outlet.copies.json') });
  const out = await run(ctx, P('power'));
  assert.equal(ctx.urls.length, 2);
  assert.match(ctx.urls[1], /\/api\/v2\/products\/3186284\/outlet$/);
  const r = searchResult('power', out);
  assert.equal(r.items.length, 1);
  assert.equal(r.items[0].used, undefined);
  assert.equal(r.items[0].price, 1498);
  assert.deepEqual(r.items[0].copies.map((c) => [c.price, c.newPrice, c.store, c.condition]), [[1049, 1498, 'POWER Lørenskog', 'retur'], [899, 1498, 'POWER Molde', 'Tidligere utstilling']]);
  // the request fails (or the shop blocks it): the product is still listed, without copies
  for (const bad of [new Error('boom'), { status: 403, body: {} }, { status: 500, body: 'x' }]) {
    const c2 = powerCtx({ 'productlists': fx('power.normal.list.json'), '/outlet': bad });
    const o2 = await run(c2, P('power'));
    assert.equal(o2.sites.power.status, 'ok');
    assert.equal(searchResult('power', o2).items[0].copies, undefined);
  }
  // not in single-product (non-list) lookups
  const c3 = powerCtx({ 'productlists': fx('power.normal.list.json') });
  await run(c3, P('power', { list: false, kind: 'query' }));
  assert.ok(c3.urls.every((u) => !u.endsWith('/outlet')));
});

test('power panel: /products/<id>/outlet lists the copies with store and reason text', async () => {
  const ctx = powerCtx({ '/api/v2/products/3186284/outlet': fx('power.outlet.copies.json') });
  const out = await run(ctx, P('power', { outletOf: { power: '3186284', model: 'DATURNBK' } }));
  const r = outletResult('power', out);
  assert.equal(r.status, 'ok');
  assert.deepEqual(r.copies.map((c) => [c.price, c.store, c.condition, c.newPrice, c.id]), [[899, 'POWER Molde', 'Tidligere utstilling', 1498, 'o1348990'], [1049, 'POWER Lørenskog', 'retur', 1498, 'o1348965']]);
  assert.equal(r.copies[0].online, null, 'online buyability is not known');
  assert.equal(r.copies[0].inStore, true);
  // without a product id: the outlet list searched by model, only that model kept
  const ctx2 = powerCtx({ 'productlists': fx('power.outlet.list.json') });
  const o2 = await run(ctx2, P('power', { outletOf: { model: 'DATURNBK' } }));
  assert.match(ctx2.urls[0], /q=DATURNBK&s=5&from=0&o=true/);
  assert.equal(outletResult('power', o2).copies.length, 2);
  const o3 = await run(powerCtx({ 'productlists': fx('power.outlet.list.json') }), P('power', { outletOf: { model: 'OTHER99' } }));
  assert.deepEqual(outletResult('power', o3).copies, []);
  // 404 for the id
  const o4 = await run(powerCtx({}), P('power', { outletOf: { power: '1234567' } }));
  assert.equal(outletResult('power', o4).status, 'not_found');
});

// ---- Proshop and Komplett (pageGet against the real parser in Chromium, retailMain through a bridge) ----

async function bridgeFor(map) {
  const page = await stubbed(map);
  return { bridge: (a) => page.evaluate(pageGet, a), close: () => page.close() };
}
function pageTab(bridge) {
  const t = { gotos: [] };
  t.tab = {
    route: async () => {}, goto: async (u) => { t.gotos.push(u); return { status: () => 200 }; }, url: () => 'about:blank', title: async () => 'x', close: async () => {},
    waitForSelector: async () => true, waitForFunction: async () => ({ jsonValue: async () => 'found' }), $$eval: async () => [],
    evaluate: async (fn, arg) => (fn === pageGet ? bridge(arg) : null),
  };
  return t;
}
const PO = 'https://www.proshop.no';
const KO = 'https://www.komplett.no';

test('proshop search: the DEMO card keeps id + "d", links to the new id, loses "*DEMO*"; the OUTLET badge is clearance on a NEW item', { skip }, async () => {
  const b = await bridgeFor({ [`${PO}/?s=`]: fxText('proshop.search.demo.html') });
  const t = pageTab(b.bridge);
  const out = await run(ctxOf(t.tab), P('proshop', { value: 'epilator' }));
  const items = out.sites.proshop.items;
  assert.deepEqual(items.map((i) => i.id), ['3323883', '3323883d', '3247114']);
  const demo = items[1];
  assert.deepEqual([demo.demo, demo.newId, demo.name, demo.mpn], [true, '3323883', 'Philips Epilator Lumea IPL 9900 Series BRI977 - hair removal system', 'BRI977/00']);
  assert.equal(items[0].demo, undefined);
  assert.equal(items[2].clr, true);
  assert.equal(items[0].clr, undefined);
  assert.equal(demo.clr, undefined, 'a demo unit is not clearance');
  const r = searchResult('proshop', out);
  const [nw, dm, cl] = r.items;
  assert.equal(nw.used, undefined);
  assert.equal(nw.clearance, undefined);
  assert.deepEqual([dm.used, dm.price, dm.id], [true, 4038.58, '3323883d']);
  assert.deepEqual(dm.copies.map((c) => [c.shop, c.condition, c.store, c.online, c.inStore, c.newId, c.newKey, c.price, c.newPrice]), [['proshop', 'Demo', null, true, false, '3323883', 'proshop:3323883', 4038.58, null]]);
  assert.equal(cl.clearance, true);
  assert.equal(cl.before, 214, 'the "Ord. pris" of the clearance item stays its before-price');
  assert.equal(cl.copies, undefined, 'clearance is never mixed with used copies');
  await b.close();
});

test('proshop outlet only: only the DEMO cards of the window are kept; limit and offset window the demo cards', { skip }, async () => {
  const b = await bridgeFor({ [`${PO}/?s=`]: fxText('proshop.search.demo.html') });
  const out = await run(ctxOf(pageTab(b.bridge).tab), P('proshop', { value: 'epilator', outletOnly: true }));
  assert.deepEqual(out.sites.proshop.items.map((i) => i.id), ['3323883d']);
  const r = searchResult('proshop', out);
  assert.equal(r.status, 'ok');
  assert.equal(r.items.length, 1);
  // the window is over the demo cards, not the shop's raw order
  const one = await run(ctxOf(pageTab(b.bridge).tab), P('proshop', { value: 'epilator', outletOnly: true, limit: 1 }));
  assert.deepEqual(one.sites.proshop.items.map((i) => i.id), ['3323883d']);
  await b.close();
});

test('proshop panel: the demo units of ONE product (card id minus "d"), found by searching its EAN', { skip }, async () => {
  const b = await bridgeFor({ [`${PO}/?s=8720689005944`]: fxText('proshop.search.demo.html') });
  const t = pageTab(b.bridge);
  const out = await run(ctxOf(t.tab), P('proshop', { value: '8720689005944', outletOf: { ean: '8720689005944', proshop: '3323883' } }));
  assert.equal(outletResult('proshop', out).copies.length, 1);
  assert.equal(outletResult('proshop', out).copies[0].condition, 'Demo');
  const other = await run(ctxOf(pageTab(b.bridge).tab), P('proshop', { value: '8720689005944', outletOf: { ean: '8720689005944', proshop: '999999' } }));
  assert.deepEqual(outletResult('proshop', other).copies, []);
  await b.close();
});

test('komplett: search results carry the OUTLET tag as clearance; outlet only reports no_outlet without any request', { skip }, async () => {
  const b = await bridgeFor({ [`${KO}/search?q=`]: fxText('komplett.search.outlet.html') });
  const t = pageTab(b.bridge);
  const out = await run(ctxOf(t.tab), P('komplett', { value: 'sony' }));
  const r = searchResult('komplett', out);
  assert.deepEqual(r.items.map((i) => [i.id, i.clearance, i.copies]), [['1213311', true, undefined], ['1213312', undefined, undefined]]);
  const t2 = pageTab(b.bridge);
  const none = await run(ctxOf(t2.tab), P('komplett', { value: 'sony', outletOnly: true }));
  assert.equal(none.sites.komplett.status, 'no_outlet');
  assert.deepEqual(t2.gotos, [], 'nothing was loaded');
  assert.deepEqual(searchResult('komplett', none), { site: 'komplett', status: 'no_outlet' });
  assert.equal(outletResult('komplett', none).status, 'no_outlet');
  await b.close();
});

// ---- validation and parameters ----

test('validateSearch / searchParams: outlet is a boolean and travels as outletOnly', () => {
  assert.equal(validateSearch({ query: 'tv', outlet: true }).value.outlet, true);
  assert.equal(validateSearch({ query: 'tv' }).value.outlet, undefined);
  assert.match(validateSearch({ query: 'tv', outlet: 'yes' }).error, /outlet must be a boolean/);
  assert.equal(searchParams('power', validateSearch({ query: 'tv', outlet: true }).value).outletOnly, true);
  assert.equal(searchParams('power', validateSearch({ query: 'tv' }).value).outletOnly, undefined);
});

test('validateOutlet / outletParams: needs an EAN or a model; ids are 4-10 digits; fast only counts when the server allows it', () => {
  const ok = validateOutlet({ ean: '8806097077336', model: 'TQ55S95FATXXC', elk: '906372', power: '3186284', proshop: '3323883' });
  assert.deepEqual(ok.value, { ean: '8806097077336', model: 'TQ55S95FATXXC', elk: '906372', power: '3186284', proshop: '3323883' });
  assert.match(validateOutlet({}).error, /ean or a model/);
  assert.match(validateOutlet({ ean: '8806097077337' }).error, /check digit/);
  assert.match(validateOutlet({ model: 'x'.repeat(90) }).error, /model must be/);
  assert.match(validateOutlet({ model: 'a\u0000bcd' }).error, /model must be/);
  assert.match(validateOutlet({ model: 'ABCD1', elk: '12' }).error, /elk must be 4-10 digits, or 3-20 capital letters and digits/);
  assert.match(validateOutlet({ model: 'ABCD1', evil: '1' }).error, /Unknown argument: evil/);
  assert.equal(validateOutlet({ model: 'NA352/00' }).value.model, 'NA352/00');
  const v = validateOutlet({ model: 'ABCD1', elk: '906372', fast: true }).value;
  assert.equal(outletParams('elkjop', v, { elkDirect: true }).elkDirect, true);
  assert.equal(outletParams('elkjop', v, { elkDirect: false }).elkDirect, undefined);
  assert.equal(outletParams('elkjop', validateOutlet({ model: 'ABCD1' }).value, { elkDirect: true }).elkDirect, undefined);
  const p = outletParams('power', ok.value, {});
  assert.deepEqual(p.outletOf, { ean: '8806097077336', model: 'TQ55S95FATXXC', elk: '906372', power: '3186284', proshop: '3323883' });
  assert.equal(p.value, '8806097077336');
  assert.doesNotThrow(() => new Function(`return (${buildRetailCode(p)})`)());
});

test('the embedded program carries the new helpers', () => {
  const code = buildRetailCode(P('elkjop', { outletOnly: true }));
  for (const f of ['trimPowerOutlet', 'elkEan', 'elkStores']) assert.ok(code.includes(`function ${f}(`), f);
  assert.doesNotThrow(() => new Function(`return (${code})`)());
});

// ---- normalising and merging ----

const it = (id, name, price, rank, extra = {}) => ({ id, name, price, before: null, url: `https://x/${id}`, mpn: '', ean: '', brand: '', rank, ...extra });
const copy = (shop, id, price, extra = {}) => ({ shop, kind: 'used', newKey: '', newId: '', price, newPrice: null, condition: 'Brukt', store: null, storeId: '', online: null, inStore: null, url: '', id, ...extra });

test('merge: copies attach to the row of their new product (EAN, model, or the shop id of the new item), not as rows of their own', () => {
  const m = createMerger();
  m.add('elkjop', [it('906372', 'Samsung 55" S95F', 27990, 1, { ean: '8806097077336', mpn: 'TQ55S95FATXXC', copies: [copy('elkjop', '989500', 17990, { newId: '906372', newPrice: 27990 })] })]);
  m.add('proshop', [it('3323', 'Samsung 55 S95F OLED', 26990, 2, { ean: '8806097077336' })]);
  // a used Elkjøp record (outlet-only item) of the same EAN, a Power copy of the same model, a Proshop demo of the Proshop product id
  m.add('elkjop', [it('989412', 'Samsung 55" S95F', 20993, 3, { ean: '8806097077336', mpn: 'TQ55S95FATXXC', used: true, copies: [copy('elkjop', '989412@1526', 20993, { newId: '906372', store: 'Elkjøp Storo' })] })]);
  m.add('power', [it('o1', 'Samsung S95F', 19990, 4, { mpn: 'TQ55S95FATXXC', used: true, copies: [copy('power', 'o1', 19990, { newId: '555', store: 'POWER Molde', inStore: true })] })]);
  m.add('proshop', [it('3323d', 'Samsung 55 S95F OLED', 22990, 5, { used: true, copies: [copy('proshop', '3323d', 22990, { newId: '3323', condition: 'Demo', online: true })] })]);
  const v = m.view();
  assert.equal(v.length, 1);
  const r = v[0];
  assert.equal(r.outletOnly, false);
  assert.deepEqual(r.shops.map((s) => s.site), ['proshop', 'elkjop'], 'the used records are no shop entries');
  assert.deepEqual(r.copies.map((c) => [c.shop, c.price]), [['elkjop', 17990], ['power', 19990], ['elkjop', 20993], ['proshop', 22990]]);
  assert.deepEqual(r.outlet, { price: 17990, site: 'elkjop', newPrice: 27990, pct: 36, count: 4 });
  assert.deepEqual(r.refs, { elkjop: '906372', proshop: '3323', power: '555' });
  assert.equal(r.price, 26990);
  // adding the same used item again changes nothing
  assert.equal(m.add('elkjop', [it('989412', 'Samsung 55" S95F', 20993, 3, { used: true, copies: [] })]), false);
});

test('merge: a demo unit that arrives before its new product joins it later by id; with no new product the row is copy-only', () => {
  const m = createMerger();
  m.add('proshop', [it('3323d', 'Philips IPL 9900', 4038.58, 1, { mpn: 'BRI977/00', used: true, copies: [copy('proshop', '3323d', 4038.58, { newId: '3323', condition: 'Demo', online: true })] })]);
  let v = m.view();
  assert.equal(v.length, 1);
  assert.equal(v[0].outletOnly, true);
  assert.equal(v[0].price, 4038.58);
  assert.equal(v[0].outlet.newPrice, null);
  assert.equal(v[0].outlet.pct, null);
  m.add('proshop', [it('3323', 'Philips IPL 9900', 4574, 2, { mpn: 'BRI977/00' })]);
  v = m.view();
  assert.equal(v.length, 1, 'the new product took the demo unit into its row');
  assert.equal(v[0].outletOnly, false);
  assert.equal(v[0].price, 4574);
  assert.deepEqual(v[0].outlet, { price: 4038.58, site: 'proshop', newPrice: 4574, pct: 12, count: 1 });
});

test('merge: outlet-only rows group copies of every shop under the new product; row price = cheapest copy, before = its new price', () => {
  const m = createMerger();
  const mpn = 'DATURNBK';
  m.add('power', [
    it('o1', 'Dacota Turn', 1049, 1, { mpn, before: 1498, used: true, copies: [copy('power', 'o1', 1049, { newId: '3186284', newPrice: 1498 })] }),
    it('o2', 'Dacota Turn', 899, 2, { mpn, before: 1498, used: true, copies: [copy('power', 'o2', 899, { newId: '3186284', newPrice: 1498 })] }),
  ]);
  m.add('elkjop', [it('7', 'Other TV', 5000, 1, { ean: '8806097077336', before: 7000, used: true, copies: [copy('elkjop', '7', 5000, { newId: '1', newPrice: 7000 })] })]);
  const v = m.view();
  assert.equal(v.length, 2);
  const d = v.find((r) => r.mpn === mpn);
  assert.equal(d.outletOnly, true);
  assert.equal(d.price, 899);
  assert.equal(d.before, 1498);
  assert.equal(d.outlet.count, 2);
  assert.deepEqual(d.shops.map((s) => [s.site, s.price]), [['power', 899]]);
  const other = v.find((r) => r.mpn !== mpn);
  assert.equal(other.outlet.pct, 29);
});

test('merge: ordinary rows are unchanged (no copies, no outlet, never outlet-only)', () => {
  const m = createMerger();
  m.add('komplett', [it('1', 'Sony WH-1000XM5', 2990, 1, { ean: '4548736132580', clearance: true })]);
  const r = m.view()[0];
  assert.deepEqual([r.copies, r.outlet, r.outletOnly, r.clearance], [[], null, false, true]);
});

test('normalizeCopies: Elkjøp records without a store name still give a copy; no price, no copy', () => {
  const ob = { t: 'x', mp: 'M1', pa: 1000, ap: 2000, alt: 'AB123B07', g: 'B07', gt: '', ean: '', sw: ['1999'], st: [['1999', '']], onl: null, ins: true };
  const [c] = normalizeCopies('elkjop', { id: '5', url: 'https://www.elkjop.no/product/outlet/x/5', ob });
  assert.deepEqual([c.store, c.storeId, c.condition, c.newId, c.newKey], ['Store 1999', '1999', 'B07', 'AB123', 'elkjop:AB123']);
  assert.deepEqual(normalizeCopies('elkjop', { id: '5', ob: { ...ob, pa: null } }), []);
  assert.deepEqual(normalizeCopies('elkjop', { id: '5', ob: { ...ob, st: [] } }).map((x) => x.store), [null]);
  assert.deepEqual(normalizeCopies('komplett', { id: '1', ld: {} }), []);
});
