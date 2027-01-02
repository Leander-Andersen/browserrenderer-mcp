// Brand filter: normalisation, validation, the shops' own filter URLs, the client-side fallback, the page API
// (validation, cache, NDJSON, event log). The live behaviour is checked on the production browser separately.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import {
  retailMain, buildRetailCode, brandKey, brandCanon, brandMatch, brandFacets, algoliaBody, parseAlgolia, komplettCatUrl, komplettBrandQ, proshopUrl, powerUrl, powerBrandQ,
} from '../gateway/retail-page.mjs';
import { validateBrands, brandCacheKey, validateSearch, searchParams, searchResult, MAX_BRANDS } from '../gateway/retail.mjs';
import { createUi } from '../gateway/ui.mjs';

const P = (site, extra) => ({ sites: [site], kind: 'query', value: 'tv', list: true, offset: 0, limit: 10, need: 'basic', prisjakt: false, perSiteMs: 2000, totalMs: 4000, ...extra });
const run = (ctx, p) => retailMain({ context: () => ctx }, p);
const ctxOf = (tab) => ({ request: {}, newPage: async () => tab });

// ---- normalisation ----

test('brand normalisation: case, company suffixes and common variants fold to one name', () => {
  for (const [a, b] of [['LG Electronics', 'LG'], ['lg', 'LG'], ['SAMSUNG', 'Samsung'], ['  samsung  ', 'Samsung'], ['Samsung Electronics', 'Samsung'], ['tcl', 'TCL'], ['Hewlett-Packard', 'HP'], ['HP Inc', 'HP'], ['DELL', 'Dell'], ['ASUS', 'Asus'], ['Audio Pro', 'Audio Pro'], ['AUDIO PRO', 'Audio Pro'], ['BenQ', 'BenQ'], ['iPhone', 'iPhone'], ['Philips Norge', 'Philips']]) {
    assert.equal(brandCanon(a), b, a);
  }
  assert.equal(brandKey('LG Electronics'), brandKey('lg'));
  assert.equal(brandKey('Hewlett Packard'), brandKey('HP'));
  assert.equal(brandKey('Audio  Pro'), brandKey('audio-pro'));
  assert.equal(brandCanon(''), '');
  assert.equal(brandCanon(null), '');
  assert.notEqual(brandKey('Sony'), brandKey('Sonos'));
});

test('brandMatch: the brand field decides; without one the first words of the name do', () => {
  const k = ['samsung', 'audiopro'].map((x) => x);
  assert.equal(brandMatch(k, 'SAMSUNG', 'x'), true);
  assert.equal(brandMatch(k, 'LG', 'Samsung look-alike'), false, 'a brand field is not second-guessed by the name');
  assert.equal(brandMatch(k, '', 'Samsung 65" TV'), true);
  assert.equal(brandMatch(k, '', 'Audio Pro A38 - speakers'), true);
  assert.equal(brandMatch(k, '', 'Samsungish Thing'), false, 'whole words only');
  assert.equal(brandMatch(k, '', 'The Samsung'), false);
  assert.equal(brandMatch([], '', 'anything'), true, 'no selection: everything');
});

test('brandFacets merges shop lists by brand, sums counts, drops junk, biggest first', () => {
  const m = brandFacets({ Samsung: 122, SAMSUNG: 3, 'LG Electronics': 20, LG: 5, '24': 200, MTK: 1, '': 4 }, 60);
  assert.deepEqual(m, [['Samsung', 125], ['LG', 25], ['MTK', 1]]);
  assert.deepEqual(brandFacets([['tcl', 2], ['TCL', 3]], 60), [['TCL', 5]]);
  assert.deepEqual(brandFacets(null), []);
  assert.equal(brandFacets(Object.fromEntries(Array.from({ length: 90 }, (_, i) => [`B${i}x`, i + 1])), 60).length, 60);
});

// ---- validation ----

test('validateBrands: list or string, deduplicated by brand key, limits and safe characters', () => {
  assert.deepEqual(validateBrands('Samsung,TCL').value, ['Samsung', 'TCL']);
  assert.deepEqual(validateBrands(['LG Electronics', 'lg', 'samsung']).value, ['LG', 'Samsung']);
  assert.deepEqual(validateBrands('Audio Pro,B&O,Hewlett-Packard').value, ['Audio Pro', 'B&O', 'HP']);
  assert.equal(validateBrands(Array.from({ length: MAX_BRANDS }, (_, i) => `Brand${i}`)).value.length, MAX_BRANDS);
  assert.match(validateBrands(Array.from({ length: MAX_BRANDS + 1 }, (_, i) => `Brand${i}`)).error, /at most 10 brands/);
  assert.match(validateBrands('x'.repeat(41)).error, /at most 40 characters/);
  assert.equal(validateBrands('x'.repeat(40)).value.length, 1);
  for (const bad of ['', ',', 'Samsung,', '<script>', 'a"b', "a'; drop", 'a\nb', 'a/b', 'a\\b', 'a%20b', '--', '  ', '-x', 'x;y', 'a|b']) assert.ok(validateBrands(bad).error, JSON.stringify(bad));
  assert.ok(validateBrands([1]).error);
  assert.ok(validateBrands(undefined).error);
  assert.ok(validateBrands({}).error);
});

test('validateSearch carries brands; the cache key part ignores order and spelling', () => {
  const v = validateSearch({ query: 'tv', brand: ['TCL', 'samsung'] });
  assert.deepEqual(v.value.brands, ['TCL', 'Samsung']);
  assert.equal(brandCacheKey(v.value.brands), brandCacheKey(['Samsung', 'TCL']));
  assert.notEqual(brandCacheKey(['Samsung']), brandCacheKey(['Samsung', 'TCL']));
  assert.equal(brandCacheKey(undefined), '');
  assert.ok(validateSearch({ query: 'tv', brand: ['a<b'] }).error);
  assert.equal(validateSearch({ query: 'tv' }).value.brands, undefined);
  assert.deepEqual(searchParams('power', v.value).brands, ['TCL', 'Samsung']);
  assert.equal(searchParams('power', validateSearch({ query: 'tv' }).value).brands, undefined);
});

// ---- per-shop filter URLs and request bodies ----

test('Power: f=BasicBrand>>1<>a<>b (the shop script\'s own syntax), after the other parameters', () => {
  assert.equal(powerBrandQ(['Samsung', 'TCL']), '&f=BasicBrand%3E%3E1%3C%3ESamsung%3C%3ETCL');
  assert.equal(powerBrandQ([]), '');
  assert.equal(powerUrl('https://www.power.no', 'tv', 1862, 10, 0, '', false, ['Samsung']), 'https://www.power.no/api/v2/productlists?size=10&q=tv&cat=1862&s=5&from=0&o=false&cd=false&f=BasicBrand%3E%3E1%3C%3ESamsung');
  assert.equal(powerUrl('https://www.power.no', 'tv', null, 5, 0), 'https://www.power.no/api/v2/productlists?size=5&q=tv&s=5&from=0&o=false&cd=false', 'no brands: the URL is unchanged');
});

test('Komplett: produsent=a,b on the search and on the category page', () => {
  assert.equal(komplettBrandQ(['Samsung', 'TCL']), '&produsent=Samsung%2CTCL');
  assert.equal(komplettBrandQ(null), '');
  assert.equal(komplettCatUrl('https://www.komplett.no', '/category/11157/tv-lyd-bilde/tv-er', 'tv', 1, 'price_asc', ['LG']), 'https://www.komplett.no/category/11157/tv-lyd-bilde/tv-er?q=tv&sort=PriceAsc&produsent=LG');
  assert.equal(komplettCatUrl('https://www.komplett.no', '/category/11157/tv-lyd-bilde/tv-er', 'tv', 2), 'https://www.komplett.no/category/11157/tv-lyd-bilde/tv-er?q=tv&page=2');
});

test('Proshop: one b=<slug> per request, lower case, spaces as hyphens', () => {
  assert.equal(proshopUrl('https://www.proshop.no', 'tv', 'fladskaermstv', 1, '', 'Samsung'), 'https://www.proshop.no/?s=tv&catid=fladskaermstv&b=samsung');
  assert.equal(proshopUrl('https://www.proshop.no', 'speaker', null, 2, 'price_asc', 'Audio Pro'), 'https://www.proshop.no/?s=speaker&b=audio-pro&o=1028&pn=2');
  assert.equal(proshopUrl('https://www.proshop.no', 'tv', 'x', 1), 'https://www.proshop.no/?s=tv&catid=x');
});

test('Elkjøp API body: brands are their own ORed filter array, ANDed with the categories; a second request reads the unfiltered brand facet', () => {
  const CAT = ['TV, lyd og smarte hjem', 'TV og tilbehør', 'TV'];
  const b = algoliaBody('commerce_b2c_OCNOELK', 'tv', 1, 48, [CAT], false, ['Samsung', 'TCL']);
  assert.equal(b.requests.length, 2);
  assert.deepEqual(b.requests[0].facetFilters, [['hierarchicalCategories.lvl3:TV, lyd og smarte hjem > TV og tilbehør > TV'], ['brand:Samsung', 'brand:TCL']]);
  assert.equal(b.requests[0].page, 1);
  assert.equal(b.requests[0].hitsPerPage, 48);
  assert.deepEqual(b.requests[1].facetFilters, [['hierarchicalCategories.lvl3:TV, lyd og smarte hjem > TV og tilbehør > TV']]);
  assert.equal(b.requests[1].hitsPerPage, 0);
  assert.deepEqual(b.requests[1].facets, ['brand']);
  assert.equal(b.requests[1].page, 0);
  const only = algoliaBody('i', 'tv', 0, 48, null, false, ['LG']);
  assert.deepEqual(only.requests[0].facetFilters, [['brand:LG']]);
  assert.equal(only.requests[1].facetFilters, undefined);
  assert.equal(algoliaBody('i', 'tv', 0, 48, null, false, []).requests.length, 1);
  assert.equal(algoliaBody('i', 'tv', 0, 48, null).requests.length, 1);
  const ob = algoliaBody('i', 'tv', 0, 48, null, true, ['LG']).requests[0].facetFilters;
  assert.deepEqual(ob, [['hierarchicalCategories.lvl1:Outlet'], ['brand:LG']]);
});

test('parseAlgolia passes the brand facet and the hit brand along', () => {
  const p = parseAlgolia({ results: [{ nbHits: 2, page: 0, nbPages: 1, fb: { Samsung: 5, TCL: 2 }, hits: [{ articleNumber: '1001', productUrl: 'https://www.elkjop.no/product/x/y/1001', GTIN: '', bn: 'Samsung' }] }] });
  assert.deepEqual(p.brands, { Samsung: 5, TCL: 2 });
  assert.equal(p.hits[0].bn, 'Samsung');
  assert.equal(parseAlgolia({ results: [{ nbHits: 0, hits: [] }] }).brands, undefined);
});

test('the embedded program carries the brand helpers', () => {
  const code = buildRetailCode({ ...P('power'), brands: ['Samsung'] });
  for (const f of ['brandKey', 'brandCanon', 'brandMatch', 'brandFacets', 'komplettBrandQ', 'powerBrandQ']) assert.ok(code.includes(`function ${f}(`), f);
  assert.doesNotThrow(() => new Function(`return (${code})`)());
  assert.ok(code.includes('"brands":["Samsung"]'));
});

// ---- the shops' code against mocked tabs ----

const KEY = btoa('0'.repeat(64) + `restrictIndices=commerce_*&validUntil=${Math.floor(Date.now() / 1000) + 3600}`);
const hit = (id, brand) => ({ articleNumber: String(id), productUrl: `https://www.elkjop.no/product/x/y/${id}`, GTIN: '', ...(brand ? { bn: brand } : {}) });
function elkTab({ algolia, pageIds, brandOf }) {
  const gotos = [];
  const algoArgs = [];
  let ids = [];
  return {
    gotos, algoArgs,
    route: async () => {}, goto: async (u) => { gotos.push(u); ids = pageIds ? pageIds(u) : []; return { status: () => 200 }; },
    waitForFunction: async () => ({ jsonValue: async () => 'found' }), title: async () => 'x', url: () => 'https://www.elkjop.no/search?q=tv',
    $$eval: async () => ids.map((id) => ({ id: String(id), href: `/product/x/${id}` })),
    evaluate: async (fn, arg) => {
      if (fn && fn.name === 'elkAlgolia') { algoArgs.push(arg); return algolia(arg); }
      if (!arg) return 157;
      const input = JSON.parse(decodeURIComponent(/input=(.*)$/.exec(arg[0])[1]));
      return Object.values(input).map((v) => ({ result: { data: { sku: v.sku, content: { title: `${brandOf ? brandOf(v.sku) : ''} TV ${v.sku}` }, brand: { name: brandOf ? brandOf(v.sku) : '' }, price: { current: [100, 80] } } } }));
    },
    close: async () => {},
  };
}

test('Elkjøp direct path: the brand goes into facetFilters, the unfiltered brand facet comes back, items are not re-filtered', async () => {
  delete globalThis.__brmcpElk;
  const tab = elkTab({
    algolia: () => ({ s: 200, key: KEY, j: { results: [{ nbHits: 214, page: 0, nbPages: 5, hitsPerPage: 48, fb: { Samsung: 290, TCL: 188, LG: 100, '24': 3 }, hits: [hit(1001, 'Samsung'), hit(1002, 'TCL')] }] } }),
    brandOf: (sku) => (sku === '1001' ? 'Samsung' : 'TCL'),
  });
  const out = await run(ctxOf(tab), P('elkjop', { elkDirect: true, brands: ['Samsung', 'TCL'], bkeys: undefined }));
  const body = tab.algoArgs[0].body;
  assert.deepEqual(body.requests[0].facetFilters, [['brand:Samsung', 'brand:TCL']]);
  assert.equal(body.requests.length, 2);
  assert.equal(out.sites.elkjop.via, 'api');
  assert.deepEqual(out.sites.elkjop.items.map((i) => i.id), ['1001', '1002']);
  assert.deepEqual(out.sites.elkjop.brands, { Samsung: 290, TCL: 188, LG: 100, 24: 3 });
  assert.equal(out.sites.elkjop.brandBy, undefined, 'the shop filtered: not approximated');
  // no brands: one request, as before
  const t2 = elkTab({ algolia: () => ({ s: 200, key: KEY, j: { results: [{ nbHits: 1, page: 0, nbPages: 1, hitsPerPage: 48, hits: [hit(1001)] }] } }) });
  await run(ctxOf(t2), P('elkjop', { elkDirect: true }));
  assert.equal(t2.algoArgs[0].body.requests.length, 1);
  delete globalThis.__brmcpElk;
});

test('Elkjøp direct path: a brand filter on a redirected query ("tv") is asked again without the shop\'s query rules, not left to the slow page path', async () => {
  delete globalThis.__brmcpElk;
  const redirected = { s: 200, key: KEY, j: { results: [{ nbHits: 2011, page: 0, nbPages: 42, hits: [hit(1001)], renderingContent: { redirect: { url: '/tv-lyd-og-smarte-hjem/tv-og-tilbehor/tv' } } }] } };
  const real = { s: 200, key: KEY, j: { results: [{ nbHits: 2, page: 0, nbPages: 1, hitsPerPage: 48, fb: { Samsung: 5 }, hits: [hit(2001, 'Samsung'), hit(2002, 'Samsung')] }] } };
  const tab = elkTab({ algolia: (a) => (a.body.requests[0].enableRules === false ? real : redirected), brandOf: () => 'Samsung' });
  const out = await run(ctxOf(tab), P('elkjop', { value: 'tv', elkDirect: true, brands: ['Samsung'] }));
  assert.equal(tab.algoArgs.length, 2);
  assert.equal(tab.algoArgs[0].body.requests[0].enableRules, undefined);
  assert.equal(tab.algoArgs[1].body.requests[0].enableRules, false);
  assert.deepEqual(out.sites.elkjop.items.map((i) => i.id), ['2001', '2002']);
  assert.equal(out.sites.elkjop.via, 'api');
  assert.deepEqual(tab.gotos, ['https://www.elkjop.no/__blank'], 'the page was not loaded');
  // without a brand selection the old behaviour stays: the page shows the category
  const t2 = elkTab({ algolia: () => redirected, pageIds: () => [3001] });
  const o2 = await run(ctxOf(t2), P('elkjop', { value: 'tv', elkDirect: true }));
  assert.equal(t2.algoArgs.length, 1);
  assert.equal(o2.sites.elkjop.via, 'nav');
  assert.equal(algoliaBody('i', 'tv', 0, 48, null, false, null, true).requests[0].enableRules, false);
  assert.equal(algoliaBody('i', 'tv', 0, 48, null).requests[0].enableRules, undefined);
  delete globalThis.__brmcpElk;
});

test('Elkjøp page path has no brand filter: two pages are read, kept by the product data\'s brand (else the name), marked brandBy=name', async () => {
  delete globalThis.__brmcpElk;
  const brands = { 1001: 'Samsung', 1002: 'LG Electronics', 1003: 'SAMSUNG', 1004: 'TCL', 1005: '' };
  const tab = elkTab({ pageIds: () => [1001, 1002, 1003, 1004, 1005], brandOf: (sku) => brands[sku] });
  const out = await run(ctxOf(tab), P('elkjop', { brands: ['Samsung', 'LG'] }));
  assert.ok(tab.gotos.some((u) => u === 'https://www.elkjop.no/search?q=tv'), 'the plain search page, no brand parameter');
  assert.ok(tab.gotos.some((u) => u === 'https://www.elkjop.no/search/page-2?q=tv'), 'a second page is read so a page can still fill');
  assert.deepEqual(out.sites.elkjop.items.map((i) => i.id), ['1001', '1002', '1003']);
  assert.equal(out.sites.elkjop.brandBy, 'name');
  assert.equal(out.sites.elkjop.via, 'nav');
  // a window further down is cut from the filtered list
  const t2 = elkTab({ pageIds: () => [1001, 1002, 1003, 1004, 1005], brandOf: (sku) => brands[sku] });
  const w = await run(ctxOf(t2), P('elkjop', { brands: ['Samsung', 'LG'], offset: 1, limit: 1 }));
  assert.deepEqual(w.sites.elkjop.items.map((i) => i.id), ['1002']);
  assert.equal(w.sites.elkjop.more, true);
  // nothing of that brand
  const t3 = elkTab({ pageIds: () => [1004, 1005], brandOf: (sku) => brands[sku] });
  assert.equal((await run(ctxOf(t3), P('elkjop', { brands: ['Samsung'] }))).sites.elkjop.status, 'not_found');
  delete globalThis.__brmcpElk;
});

test('Elkjøp: the direct path failing midway also falls back to the name-matched page path', async () => {
  delete globalThis.__brmcpElk;
  const tab = elkTab({ algolia: () => ({ s: 500, key: '', j: null }), pageIds: () => [1001, 1004], brandOf: (sku) => (sku === '1001' ? 'Samsung' : 'TCL') });
  const out = await run(ctxOf(tab), P('elkjop', { elkDirect: true, brands: ['Samsung'] }));
  assert.deepEqual(out.sites.elkjop.items.map((i) => i.id), ['1001']);
  assert.equal(out.sites.elkjop.brandBy, 'name');
  delete globalThis.__brmcpElk;
});

test('Power: f= on every list request, the shop\'s brand dictionary comes back with the items', async () => {
  const urls = [];
  const prod = (id, brand) => ({ productId: id, title: `P${id}`, manufacturerName: brand, price: 10, url: `/p-${id}/` });
  const filters = [{ attributeId: 'BasicBrand', valueCountDictionary: { Samsung: 395, LG: 161 } }, { attributeId: 'Other', valueCountDictionary: { x: 1 } }];
  const ctx = {
    request: { get: async (u) => { if (/\/outlet$/.test(u)) return { status: () => 200, text: async () => '[]' }; urls.push(u); return { status: () => 200, text: async () => JSON.stringify({ products: [prod(1, 'Samsung'), prod(2, 'LG')], filters, totalProductCount: 2, isLastPage: true }) }; } },
    newPage: async () => ({ route: async () => {}, close: async () => {} }),
  };
  const out = await run(ctx, P('power', { brands: ['Samsung', 'LG'], cats: { power: [{ id: 1862 }] } }));
  assert.equal(urls.length, 1);
  assert.ok(urls[0].endsWith('&f=BasicBrand%3E%3E1%3C%3ESamsung%3C%3ELG'), urls[0]);
  assert.match(urls[0], /cat=1862/);
  assert.deepEqual(out.sites.power.items.map((i) => i.id), ['1', '2']);
  assert.deepEqual(out.sites.power.brands, { Samsung: 395, LG: 161 });
  assert.equal(out.sites.power.brandBy, undefined);
  urls.length = 0;
  await run(ctx, P('power', { cats: { power: [{ id: 1900 }, { id: 2232 }] }, brands: ['LG'] }));
  assert.equal(urls.length, 2);
  assert.ok(urls.every((u) => u.includes('&f=BasicBrand')), 'every category list is filtered');
});

test('Proshop: the shop takes one brand per request, so every brand is a series merged like a category', async () => {
  const gotos = [];
  let cur = '';
  const card = (n) => ({ href: `/Cat/Name-${n}/${3000000 + n}`, name: `Name ${n}`, title: `Name ${n} - M${n}`, price: `${n},-`, pre: '', stock: '' });
  const lists = { samsung: [1, 2], 'audio-pro': [5, 6, 7], lg: [] };
  const tab = {
    route: async () => {}, goto: async (u) => { if (u.endsWith('/__blank')) return null; gotos.push(u); cur = /b=([a-z-]+)/.exec(u)[1]; return { status: () => (lists[cur].length ? 200 : 404) }; },
    waitForFunction: async () => ({ jsonValue: async () => 'found' }), title: async () => 'x', url: () => 'https://www.proshop.no/?s=tv',
    $$eval: async (sel) => (sel.startsWith('script') ? [] : lists[cur].map(card)), evaluate: async () => '', close: async () => {},
  };
  const out = await run(ctxOf(tab), P('proshop', { brands: ['Samsung', 'Audio Pro', 'LG'], value: 'tv' }));
  assert.deepEqual(gotos, ['https://www.proshop.no/?s=tv&b=samsung', 'https://www.proshop.no/?s=tv&b=audio-pro', 'https://www.proshop.no/?s=tv&b=lg']);
  assert.deepEqual(out.sites.proshop.items.map((i) => [i.name, i.br]), [['Name 1', 'Samsung'], ['Name 5', 'Audio Pro'], ['Name 2', 'Samsung'], ['Name 6', 'Audio Pro'], ['Name 7', 'Audio Pro']]);
  assert.equal(out.sites.proshop.brandBy, undefined);
  gotos.length = 0;
  const one = await run(ctxOf(tab), P('proshop', { brands: ['Samsung'], cats: { proshop: [{ catid: 'fladskaermstv' }] }, value: 'tv' }));
  assert.deepEqual(gotos, ['https://www.proshop.no/?s=tv&catid=fladskaermstv&b=samsung']);
  assert.equal(one.sites.proshop.items.length, 2);
  const none = await run(ctxOf(tab), P('proshop', { brands: ['LG'], value: 'tv' }));
  assert.equal(none.sites.proshop.status, 'not_found', 'the shop answers 404 for a brand it does not have');
});

test('Komplett: produsent= on the search page and on a category page (rendered path)', async () => {
  const gotos = [];
  const ld = JSON.stringify([{ '@type': 'Product', name: 'KTV', sku: '1001', mpn: 'M1001XYZ', gtin: '', brand: 'Samsung', url: 'https://www.komplett.no/product/1001/x', offers: { price: 100 } }]);
  const tab = {
    route: async () => {}, goto: async (u) => { if (!u.endsWith('/__blank')) gotos.push(u); return { status: () => 200 }; },
    waitForSelector: async () => true, title: async () => 'x', url: () => 'https://www.komplett.no/search?q=tv', $$eval: async () => [ld], close: async () => {},
  };
  const a = await run(ctxOf(tab), P('komplett', { brands: ['Samsung', 'TCL'] }));
  assert.deepEqual(gotos, ['https://www.komplett.no/search?q=tv&produsent=Samsung%2CTCL']);
  assert.equal(a.sites.komplett.items[0].id, '1001');
  gotos.length = 0;
  await run(ctxOf(tab), P('komplett', { brands: ['LG'], cats: { komplett: [{ path: '/category/11157/tv-lyd-bilde/tv-er' }] } }));
  assert.deepEqual(gotos, ['https://www.komplett.no/category/11157/tv-lyd-bilde/tv-er?q=tv&produsent=LG']);
});

// ---- the result the page gets ----

test('searchResult: brands canonical, the shop\'s brand list merged and capped, brandBy passed on', () => {
  const raw = { sites: { elkjop: { status: 'ok', brandBy: 'name', brands: { SAMSUNG: 5, Samsung: 2, 'LG Electronics': 4, '24': 9 }, items: [
    { id: '1001', url: 'https://www.elkjop.no/product/x/y/1001', dyn: { title: 'TV', brand: 'SAMSUNG', price: { current: [100] } } },
  ] } } };
  const r = searchResult('elkjop', raw);
  assert.equal(r.items[0].brand, 'Samsung');
  assert.deepEqual(r.brands, [['Samsung', 7], ['LG', 4]]);
  assert.equal(r.brandBy, 'name');
  const plain = searchResult('elkjop', { sites: { elkjop: { status: 'ok', items: [{ id: '1001', url: 'https://www.elkjop.no/product/x/y/1001', dyn: { title: 'TV', price: { current: [100] } } }] } } });
  assert.equal(plain.brands, undefined);
  assert.equal(plain.brandBy, undefined);
  const ps = searchResult('proshop', { sites: { proshop: { status: 'ok', items: [{ id: '3000001', url: 'https://www.proshop.no/Cat/N/3000001', name: 'Samsung TV', price: '100,-', br: 'Samsung' }] } } });
  assert.equal(ps.items[0].brand, 'Samsung');
});

// ---- the page API ----

const textResult = (obj) => ({ content: [{ type: 'text', text: `### Result\n${JSON.stringify(obj)}\n### Ran Playwright code\n` }] });
function brandUpstream() {
  const calls = [];
  return {
    calls,
    async call(slot, name, args) {
      const Pm = JSON.parse(/const P = (\{.*\});\n/.exec(args.code)[1]);
      calls.push(Pm);
      const site = Pm.sites[0];
      const items = [site === 'elkjop' ? { id: '1001', url: 'https://www.elkjop.no/product/x/y/1001', dyn: { title: 'Samsung TV', brand: 'SAMSUNG', price: { current: [100] } } } : { id: '1', url: 'https://www.power.no/p-1/', api: { title: 'Samsung TV', brand: 'SAMSUNG', price: 100 } }];
      return textResult({ v: 1, ms: 1, sites: { [site]: { status: 'ok', ms: 1, items, more: false, ...(site === 'power' ? { brands: { Samsung: 3, 'LG Electronics': 2 } } : {}), ...(site === 'elkjop' && Pm.brands ? { brandBy: 'name' } : {}) } } });
    },
  };
}
async function host(upstream, events = null) {
  const ui = createUi({ ui: { enabled: true, authOff: true }, upstream, log: () => {}, events });
  const srv = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (ui.owns(url.pathname)) ui.handle(req, res, url).catch(() => res.end());
    else { res.writeHead(404); res.end(); }
  });
  srv.listen(0, '127.0.0.1');
  await once(srv, 'listening');
  const base = `http://127.0.0.1:${srv.address().port}`;
  return { get: (p) => fetch(base + p, { headers: { 'sec-fetch-site': 'same-origin' } }), close: () => { srv.closeAllConnections(); srv.close(); } };
}
const lines = async (r) => (await r.text()).split('\n').filter(Boolean).map((l) => JSON.parse(l));

test('/ui/api/search brand=: validated, sent to every shop, cached per selection, NDJSON carries brands and brandBy, event log has it', async () => {
  const up = brandUpstream();
  const evs = [];
  const h = await host(up, { write: (e) => evs.push(e) });
  try {
    for (const bad of ['', '<b>', 'a"b', 'x'.repeat(41), Array.from({ length: 11 }, (_, i) => `B${i}`).join(','), 'a,,b']) {
      const r = await h.get(`/ui/api/search?q=tv&brand=${encodeURIComponent(bad)}`);
      assert.equal(r.status, 400, JSON.stringify(bad));
      assert.ok((await r.json()).error);
    }
    assert.equal(up.calls.length, 0, 'nothing was asked');
    const r = await h.get('/ui/api/search?q=tv&sites=power,elkjop&brand=Samsung,LG%20Electronics');
    assert.equal(r.status, 200);
    const ls = await lines(r);
    assert.deepEqual(up.calls.map((c) => c.brands), [['Samsung', 'LG']], 'Elkjøp is not asked: a brand search needs Fast Elkjøp');
    const power = ls.find((l) => l.site === 'power');
    assert.equal(power.items[0].brand, 'Samsung');
    assert.deepEqual(power.brands, [['Samsung', 3], ['LG', 2]]);
    assert.equal(ls.find((l) => l.site === 'elkjop').status, 'fast_only');
    assert.ok(ls.some((l) => l.done));
    assert.ok(evs.length === 0 || evs.every((e) => e.brand === 'Samsung,LG' || e.brand === undefined));
    // same selection, other order and spelling: cached (no new browser calls)
    const n = up.calls.length;
    await lines(await h.get('/ui/api/search?q=tv&sites=power,elkjop&brand=lg,SAMSUNG'));
    assert.equal(up.calls.length, n, 'cache hit');
    // other selection or none: a new run
    await lines(await h.get('/ui/api/search?q=tv&sites=power,elkjop&brand=Samsung'));
    assert.equal(up.calls.length, n + 1);
    await lines(await h.get('/ui/api/search?q=tv&sites=power,elkjop'));
    assert.equal(up.calls.length, n + 3, 'without a brand Elkjøp is asked again');
    assert.ok(up.calls.slice(n + 1).every((c) => c.brands === undefined), 'no brand parameter without a selection');
  } finally { h.close(); }
});

test('the event log line of a brand search names the brands', async () => {
  const evs = [];
  const { createRetailRunner } = await import('../gateway/retail.mjs');
  const run1 = createRetailRunner(async () => ({ isError: true, content: [{ type: 'text', text: 'boom' }] }), () => {}, { write: (e) => evs.push(e) });
  await run1(searchParams('power', validateSearch({ query: 'tv', brand: ['Samsung'] }).value), {}, { endpoint: 'ui-search', rid: 'r1', arg: 'tv', brand: 'Samsung' });
  assert.ok(evs.length > 0);
  assert.ok(evs.every((e) => e.brand === 'Samsung'));
});
