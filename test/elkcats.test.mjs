// Category filter (all four shops) and the Elkjøp direct search path: pure builders, validation, gating, and the
// browser code against mocked tabs. The live behaviour is checked on the production browser separately.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  retailMain, buildRetailCode, mergeLists, elkCatQuery, elkFacetFilter, algoliaBody, keyUntil, parseAlgolia, komplettCatUrl, proshopUrl, powerUrl,
} from '../gateway/retail-page.mjs';
import {
  validateLookup, validateCompare, validateSearch, lookupParams, compareParams, searchParams, createRetailTools, formatLookup,
} from '../gateway/retail.mjs';
import { CATEGORY_IDS, validateCategory, categorySpecs, categoryTree, hasCategory } from '../gateway/categories.mjs';

const fx = (f) => JSON.parse(fs.readFileSync(new URL(`./fixtures/retail/${f}`, import.meta.url), 'utf8'));
const FIX = fx('elkjop.algolia.json');
const P = (site, extra) => ({ sites: [site], kind: 'query', value: 'airfryer', list: true, offset: 0, limit: 10, need: 'basic', prisjakt: false, perSiteMs: 2000, totalMs: 4000, ...extra });
const run = (ctx, p) => retailMain({ context: () => ctx }, p);
const EAN = '4548736132580';
const ELK = ['Hjem, rengjøring og kjøkkenutstyr', 'Kjøkkenapparater', 'Airfryer'];

// ---- pure builders ----

test('Algolia request body is the one the shop\'s own search page sends (captured live)', () => {
  const b = algoliaBody('commerce_b2c_OCNOELK', 'airfryer', 0, 48, null);
  assert.deepEqual(b, { requests: [{
    indexName: 'commerce_b2c_OCNOELK', analyticsTags: ['search-page', 'external'], clickAnalytics: false, facets: ['*'],
    highlightPostTag: '__/ais-highlight__', highlightPreTag: '__ais-highlight__', hitsPerPage: 48, maxValuesPerFacet: 1000, page: 0, query: 'airfryer', ruleContexts: ['desktop'],
  }] });
  const c = algoliaBody('commerce_b2c_OCNOELK', 'airfryer', 2, 48, [ELK]).requests[0];
  assert.deepEqual(c.facetFilters, [['hierarchicalCategories.lvl3:Hjem, rengjøring og kjøkkenutstyr > Kjøkkenapparater > Airfryer']]);
  assert.equal(c.page, 2);
  assert.deepEqual(algoliaBody('i', 'q', 0, 48, [ELK, ['A', 'B']]).requests[0].facetFilters, [[elkFacetFilter(ELK), 'hierarchicalCategories.lvl2:A > B']], 'several categories are ORed inside one inner array');
  assert.equal(elkFacetFilter([]), '');
  assert.equal(elkFacetFilter(['A']), 'hierarchicalCategories.lvl1:A');
});

test('Elkjøp page filter repeats the key once per level with encoded display names', () => {
  assert.equal(elkCatQuery(ELK),
    '&3%7ChierarchicalCategories.lvl1%5B%5D=Hjem%2C%20rengj%C3%B8ring%20og%20kj%C3%B8kkenutstyr&3%7ChierarchicalCategories.lvl1%5B%5D=Kj%C3%B8kkenapparater&3%7ChierarchicalCategories.lvl1%5B%5D=Airfryer');
  assert.equal(elkCatQuery(null), '');
});

test('keyUntil reads validUntil out of the signed key, 0 for anything else', () => {
  const key = btoa('0'.repeat(64) + 'restrictIndices=commerce_*%2Ccontent_*&validUntil=1795960955');
  assert.equal(keyUntil(key), 1795960955);
  assert.equal(keyUntil('!!!'), 0);
  assert.equal(keyUntil(btoa('nothing here')), 0);
  assert.equal(keyUntil(undefined), 0);
});

test('parseAlgolia reads a real (trimmed) response and rejects a changed shape', () => {
  const p = parseAlgolia(FIX);
  assert.equal(p.total, 156);
  assert.equal(p.pages, 4);
  assert.deepEqual(p.hits.map((h) => h.id), ['774650', '861169', '919696']);
  assert.equal(p.hits[0].gtin, '8720389032998');
  assert.match(p.hits[0].url, /^https:\/\/www\.elkjop\.no\/product\/.*\/774650$/);
  for (const bad of [null, {}, { results: [] }, { results: [{ hits: [] }] }, { results: [{ nbHits: 1, hits: [{ articleNumber: 'x' }] }] },
    { results: [{ nbHits: 1, hits: [null] }] }, { results: [{ nbHits: '3', hits: [] }] }]) assert.equal(parseAlgolia(bad), null, JSON.stringify(bad));
  assert.deepEqual(parseAlgolia({ results: [{ nbHits: 0, hits: [] }] }).hits, []);
  assert.equal(p.redirect, '');
  assert.equal(parseAlgolia({ results: [{ nbHits: 2011, hits: [], renderingContent: { redirect: { url: '/tv-lyd-og-smarte-hjem/tv-og-tilbehor/tv' } } }] }).redirect, '/tv-lyd-og-smarte-hjem/tv-og-tilbehor/tv');
});

test('category URL builders, per shop', () => {
  assert.equal(komplettCatUrl('https://www.komplett.no', '/category/10897/tv-lyd-bilde/hodetelefoner-tilbehoer/hodetelefoner', 'sony wh', 1),
    'https://www.komplett.no/category/10897/tv-lyd-bilde/hodetelefoner-tilbehoer/hodetelefoner?q=sony%20wh');
  assert.match(komplettCatUrl('https://www.komplett.no', '/category/738/hjem-fritid/kjoekkenapparater/airfryer', 'x', 3), /\?q=x&page=3$/);
  assert.equal(komplettCatUrl('https://www.komplett.no', '/category/738', 'x', 1), '', 'a slug-less path is refused (the shop would drop q)');
  assert.equal(komplettCatUrl('https://www.komplett.no', '/category/1/a b', 'x', 1), '');
  assert.equal(komplettCatUrl('https://www.komplett.no', 'https://evil.example/category/1/a', 'x', 1), '');
  assert.equal(proshopUrl('https://www.proshop.no', 'sony', 'hovedtelefoner', 1), 'https://www.proshop.no/?s=sony&catid=hovedtelefoner');
  assert.equal(proshopUrl('https://www.proshop.no', 'sony', 'hovedtelefoner', 2), 'https://www.proshop.no/?s=sony&catid=hovedtelefoner&pn=2');
  assert.equal(proshopUrl('https://www.proshop.no', 'sony', null, 1), 'https://www.proshop.no/?s=sony');
  assert.equal(powerUrl('https://www.power.no', 'sony', 1900, 10, 20), 'https://www.power.no/api/v2/productlists?size=10&q=sony&cat=1900&s=5&from=20&o=false&cd=false');
  assert.equal(powerUrl('https://www.power.no', 'sony', null, 5, 0), 'https://www.power.no/api/v2/productlists?size=5&q=sony&s=5&from=0&o=false&cd=false');
});

test('mergeLists: round-robin by rank, duplicates dropped, one list keeps its order', () => {
  const m = mergeLists([[{ id: 'a' }, { id: 'b' }, { id: 'c' }], [{ id: 'b' }, { id: 'x' }], [{ id: 'y' }]], (x) => x.id);
  assert.deepEqual(m.map((x) => x.id), ['a', 'b', 'y', 'x', 'c']);
  assert.deepEqual(mergeLists([[{ id: 1 }, { id: 2 }]], (x) => x.id).map((x) => x.id), [1, 2]);
  assert.deepEqual(mergeLists([], (x) => x), []);
});

test('the embedded program carries every new helper', () => {
  const code = buildRetailCode({ ...P('elkjop'), elkDirect: true, cats: { elkjop: [{ names: ELK }] } });
  for (const f of ['mergeLists', 'elkCatQuery', 'algoliaBody', 'keyUntil', 'parseAlgolia', 'komplettCatUrl', 'proshopUrl', 'powerUrl', 'elkAlgolia']) assert.ok(code.includes(`function ${f}(`), f);
  assert.doesNotThrow(() => new Function(`return (${code})`)());
});

// ---- the category map ----

test('category map: 45 leaves in 11 groups, ids validated, unknown ids list the valid ones', () => {
  assert.equal(CATEGORY_IDS.length, 45);
  assert.equal(categoryTree().length, 11);
  assert.equal(categoryTree().reduce((a, g) => a + g.items.length, 0), 45);
  assert.deepEqual(validateCategory('headphones'), { value: 'headphones' });
  for (const bad of ['', 'nope', 'audio', undefined, 3, null, 'headphones ']) assert.match(validateCategory(bad).error, /category must be one of: .*headphones/);
  assert.ok(!validateCategory('x').error.includes('undefined'));
});

test('category map: every leaf yields usable specs per shop; a shop without one reports none', () => {
  for (const id of CATEGORY_IDS) {
    for (const s of categorySpecs(id, 'komplett')) assert.ok(komplettCatUrl('https://www.komplett.no', s.path, 'x', 1), `${id} ${s.path}`);
    for (const s of categorySpecs(id, 'elkjop')) assert.ok(s.names.length >= 1 && s.names.every((n) => n));
    for (const s of categorySpecs(id, 'proshop')) assert.match(s.catid, /^[A-Za-z0-9_-]+$/);
    for (const s of categorySpecs(id, 'power')) assert.ok(Number.isInteger(s.id));
  }
  assert.deepEqual(categorySpecs('headphones', 'proshop'), [{ catid: 'hovedtelefoner' }]);
  assert.equal(categorySpecs('headphones', 'komplett').length, 3);
  assert.equal(hasCategory('cameras', 'komplett'), false, 'komplett has no camera category');
  assert.equal(hasCategory('cameras', 'power'), true);
  assert.deepEqual(categorySpecs('nope', 'power'), []);
  assert.deepEqual(categorySpecs('air-fryers', 'elkjop'), [{ names: ELK }]);
});

// ---- validation and gating ----

test('validateLookup: category only for query and only known ids; fast must be boolean', () => {
  assert.deepEqual(validateLookup({ site: 'power', query: 'sony', category: 'headphones' }).value.categories, ['headphones']);
  assert.deepEqual(validateLookup({ site: 'power', query: 'sony', category: 'headphones,speakers,headphones' }).value.categories, ['headphones', 'speakers']);
  assert.match(validateLookup({ site: 'power', query: 'sony', category: 'nope' }).error, /category must be one of/);
  assert.match(validateLookup({ site: 'power', ean: EAN, category: 'headphones' }).error, /only applies to query/);
  assert.match(validateLookup({ site: 'power', query: 'x', fast: 'yes' }).error, /fast must be a boolean/);
  assert.deepEqual(validateLookup({ site: 'elkjop', query: 'x' }).value, { site: 'elkjop', kind: 'query', value: 'x', mode: 'normal' }, 'unchanged when the new args are absent');
  assert.equal(validateLookup({ site: 'elkjop', ean: EAN, fast: true }).value.fast, true);
  assert.equal(validateCompare({ ean: EAN, fast: true }).value.fast, true);
  assert.deepEqual(Object.keys(validateCompare({ ean: EAN }).value).sort(), ['ean', 'mode', 'prisjakt', 'sites']);
  assert.match(validateCompare({ ean: EAN, fast: 1 }).error, /fast/);
  assert.deepEqual(validateSearch({ query: 'x', category: 'tvs', fast: true }).value.categories, ['tvs']);
  assert.match(validateSearch({ query: 'x', category: Array.from({ length: 21 }, (_, i) => CATEGORY_IDS[i]).join(',') }).error, /at most 20/);
  assert.match(validateSearch({ query: 'x', category: 'nope' }).error, /category/);
});

test('toggle gating: the direct path is only enabled when the server setting AND the request agree', () => {
  const v = validateLookup({ site: 'elkjop', ean: EAN, fast: true }).value;
  assert.equal(lookupParams(v).elkDirect, undefined);
  assert.equal(lookupParams(v, {}).elkDirect, undefined);
  assert.equal(lookupParams(v, { elkDirect: false }).elkDirect, undefined, 'server off: never');
  assert.equal(lookupParams(v, { elkDirect: true }).elkDirect, true);
  assert.equal(lookupParams({ ...v, fast: undefined }, { elkDirect: true }).elkDirect, undefined, 'request did not ask');
  const c = validateCompare({ ean: EAN, fast: true }).value;
  assert.equal(compareParams(c, { elkDirect: false }).elkDirect, undefined);
  assert.equal(compareParams(c, { elkDirect: true }).elkDirect, true);
  assert.equal(searchParams('elkjop', validateSearch({ query: 'x', fast: true }).value, { elkDirect: false }).elkDirect, undefined);
  assert.equal(searchParams('elkjop', validateSearch({ query: 'x', fast: true }).value, { elkDirect: true }).elkDirect, true);
  // the existing parameter objects are untouched without the new inputs
  assert.deepEqual(Object.keys(searchParams('power', validateSearch({ query: 'x' }).value)).sort(),
    ['kind', 'limit', 'list', 'need', 'offset', 'perSiteMs', 'prisjakt', 'sites', 'totalMs', 'value']);
});

test('searchParams puts the category specs of the one shop into the code parameters', () => {
  const v = validateSearch({ query: 'sony', category: 'headphones' }).value;
  assert.deepEqual(searchParams('proshop', v).cats, { proshop: [{ catid: 'hovedtelefoner' }] });
  const two = searchParams('power', validateSearch({ query: 'sony', category: 'headphones,speakers' }).value).cats.power;
  assert.equal(two.length, new Set(two.map((x) => x.id)).size, 'union of the mapped ids, no duplicates');
  assert.ok(two.length > 2);
  assert.equal(searchParams('power', v).cats.power.length, 2);
  assert.deepEqual(searchParams('komplett', validateSearch({ query: 'x', category: 'cameras' }).value).cats, { komplett: [] });
});

function fakeUpstream() {
  const codes = [];
  return { codes, call: async (name, args) => { codes.push(args.code); return { content: [{ type: 'text', text: `### Result\n${JSON.stringify({ v: 1, ms: 1, sites: { elkjop: { status: 'not_found', ms: 1 }, power: { status: 'not_found', ms: 1 } } })}\n### Ran Playwright code\n` }] }; } };
}
const paramsOf = (code) => JSON.parse(/const P = (\{.*\});\n/.exec(code)[1]);

test('MCP tools: fast is honoured only when the server setting is on; category validated; shop without the category is not asked', async () => {
  for (const [serverOn, expect] of [[false, undefined], [true, true]]) {
    const up = fakeUpstream();
    const t = createRetailTools(up.call, () => {}, { elkDirect: serverOn });
    await t.handle('product_lookup', { site: 'elkjop', ean: EAN, fast: true });
    await t.handle('product_compare', { ean: EAN, sites: ['elkjop'], fast: true });
    assert.equal(paramsOf(up.codes[0]).elkDirect, expect);
    assert.equal(paramsOf(up.codes[1]).elkDirect, expect);
    await t.handle('product_lookup', { site: 'elkjop', ean: EAN });
    assert.equal(paramsOf(up.codes[2]).elkDirect, undefined, 'no flag, no direct path');
  }
  const up = fakeUpstream();
  const t = createRetailTools(up.call, () => {}, { elkDirect: true });
  const bad = await t.handle('product_lookup', { site: 'power', query: 'x', category: 'nope' });
  assert.equal(bad.result.isError, true);
  assert.match(bad.result.content[0].text, /category must be one of: .*air-fryers/);
  assert.equal(up.codes.length, 0);
  const none = await t.handle('product_lookup', { site: 'komplett', query: 'x', category: 'cameras' });
  assert.equal(up.codes.length, 0, 'no_category: the shop is not queried');
  assert.match(none.result.content[0].text, /komplett: not sold in this category/);
  assert.ok(!none.result.isError);
  await t.handle('product_lookup', { site: 'power', query: 'x', category: 'headphones' });
  assert.equal(paramsOf(up.codes[0]).cats.power.length, 2);
  // tool descriptions do not list the category ids
  const { RETAIL_DEFS } = await import('../gateway/retail.mjs');
  assert.ok(!JSON.stringify(RETAIL_DEFS).includes('headphones'));
  assert.equal(formatLookup('komplett', { sites: { komplett: { status: 'no_category' } } }, 'normal').text, 'komplett: not sold in this category');
});

// ---- browser code against mocked tabs ----

const KEY = btoa('0'.repeat(64) + `restrictIndices=commerce_*&validUntil=${Math.floor(Date.now() / 1000) + 3600}`);
const hit = (id) => ({ articleNumber: String(id), productUrl: `https://www.elkjop.no/product/x/y/${id}`, GTIN: '' });
const algoRes = (ids, total) => ({ s: 200, key: KEY, j: { results: [{ nbHits: total ?? ids.length, page: 0, nbPages: 4, hitsPerPage: 48, hits: ids.map(hit) }] } });

function elkTab({ algolia, pageIds }) {
  const gotos = [];
  const algoArgs = [];
  let ids = [];
  const tab = {
    gotos, algoArgs,
    route: async () => {}, goto: async (u) => { gotos.push(u); ids = pageIds ? pageIds(u) : []; return { status: () => 200 }; },
    waitForFunction: async () => ({ jsonValue: async () => 'found' }), title: async () => 'x', url: () => 'https://www.elkjop.no/search?q=airfryer',
    $$eval: async () => ids.map((id) => ({ id: String(id), href: `/product/x/${id}` })),
    evaluate: async (fn, arg) => {
      if (fn && fn.name === 'elkAlgolia') { algoArgs.push(arg); return algolia(arg); }
      if (!arg) return 157;
      const input = JSON.parse(decodeURIComponent(/input=(.*)$/.exec(arg[0])[1]));
      return Object.values(input).map((v) => ({ result: { data: { sku: v.sku, content: { title: `E${v.sku}` }, price: { current: [100, 80] } } } }));
    },
    close: async () => {},
  };
  return tab;
}
const ctxOf = (tab) => ({ request: {}, newPage: async () => tab });

test('elkjop direct path: signed key + Algolia query from the warm tab, no search page navigation, via=api, same item shape', async () => {
  delete globalThis.__brmcpElk;
  const tab = elkTab({ algolia: () => algoRes([1001, 1002, 1003], 156) });
  const out = await run(ctxOf(tab), P('elkjop', { limit: 3, elkDirect: true }));
  assert.deepEqual(tab.gotos, ['https://www.elkjop.no/__blank'], 'only the blank warm-up page was loaded');
  assert.equal(out.sites.elkjop.via, 'api');
  assert.deepEqual(out.sites.elkjop.items.map((i) => i.id), ['1001', '1002', '1003']);
  assert.equal(out.sites.elkjop.items[0].url, 'https://www.elkjop.no/product/x/y/1001');
  assert.equal(out.sites.elkjop.items[0].dyn.title, 'E1001');
  assert.equal(out.sites.elkjop.total, 156);
  assert.equal(out.sites.elkjop.more, true);
  assert.equal(tab.algoArgs[0].key, null, 'the first call fetches the signed key');
  assert.deepEqual(tab.algoArgs[0].body, algoliaBody('commerce_b2c_OCNOELK', 'airfryer', 0, 48, null));
  // the key is kept until it expires: the next run reuses it
  const tab2 = elkTab({ algolia: () => algoRes([1001]) });
  await run(ctxOf(tab2), P('elkjop', { limit: 3, elkDirect: true }));
  assert.equal(tab2.algoArgs[0].key, KEY);
  // an expired key is not reused
  globalThis.__brmcpElk = { key: KEY, until: Math.floor(Date.now() / 1000) + 10 };
  const tab3 = elkTab({ algolia: () => algoRes([1001]) });
  await run(ctxOf(tab3), P('elkjop', { limit: 3, elkDirect: true }));
  assert.equal(tab3.algoArgs[0].key, null);
  delete globalThis.__brmcpElk;
});

test('elkjop direct path: paging uses 48 per page like the page path; a window across two pages makes two queries', async () => {
  delete globalThis.__brmcpElk;
  const tab = elkTab({ algolia: (a) => algoRes(Array.from({ length: 48 }, (_, i) => a.body.requests[0].page * 48 + i + 1000), 157) });
  const out = await run(ctxOf(tab), P('elkjop', { offset: 40, limit: 10, elkDirect: true }));
  assert.deepEqual(tab.algoArgs.map((a) => a.body.requests[0].page), [0, 1]);
  assert.deepEqual(out.sites.elkjop.items.map((i) => i.id), ['1040', '1041', '1042', '1043', '1044', '1045', '1046', '1047', '1048', '1049']);
  assert.equal(out.sites.elkjop.more, true);
  const tab2 = elkTab({ algolia: (a) => algoRes(Array.from({ length: 48 }, (_, i) => a.body.requests[0].page * 48 + i + 1000), 157) });
  const end = await run(ctxOf(tab2), P('elkjop', { offset: 150, limit: 10, elkDirect: true }));
  assert.deepEqual(tab2.algoArgs.map((a) => a.body.requests[0].page), [3]);
  assert.equal(end.sites.elkjop.more, false);
  delete globalThis.__brmcpElk;
});

test('elkjop direct path: EAN lookup picks the product whose GTIN matches', async () => {
  delete globalThis.__brmcpElk;
  const tab = elkTab({ algolia: () => algoRes([1001]) });
  const base = tab.evaluate;
  tab.evaluate = async (fn, arg) => {
    if (fn && fn.name === 'elkAlgolia') return base(fn, arg);
    if (Array.isArray(arg)) return [{ result: { data: { sku: '1001', content: { title: 'Sony' }, classifications: { gtin: '04548736132580' }, price: { current: [3990, 3190] } } } }];
    return null;
  };
  const out = await run(ctxOf(tab), { sites: ['elkjop'], kind: 'ean', value: EAN, g14: `0${EAN}`, need: 'basic', prisjakt: false, perSiteMs: 2000, totalMs: 4000, elkDirect: true });
  assert.equal(out.sites.elkjop.status, 'ok');
  assert.equal(out.sites.elkjop.detail.id, '1001');
  assert.equal(out.sites.elkjop.via, 'api');
  delete globalThis.__brmcpElk;
});

test('elkjop direct path: a query the shop redirects to a category (Algolia redirect rule, "tv") is left to the page', async () => {
  delete globalThis.__brmcpElk;
  const redirected = { s: 200, key: KEY, j: { results: [{ nbHits: 2011, page: 0, nbPages: 42, hits: [hit(1001)], renderingContent: { redirect: { url: '/tv-lyd-og-smarte-hjem/tv-og-tilbehor/tv' } } }] } };
  const tab = elkTab({ algolia: () => redirected, pageIds: () => [3001, 3002] });
  const out = await run(ctxOf(tab), P('elkjop', { value: 'tv', limit: 2, elkDirect: true }));
  assert.deepEqual(out.sites.elkjop.items.map((i) => i.id), ['3001', '3002'], 'what the page shows, not the plain text search');
  assert.equal(out.sites.elkjop.via, 'nav');
  delete globalThis.__brmcpElk;
});

test('elkjop direct path: any failure (status, missing key, shape change, throw) falls back to the page path', async () => {
  for (const bad of [() => ({ s: 500, key: '', j: null }), () => ({ s: 0, key: '', j: null }), () => null, () => ({ s: 200, key: KEY, j: { results: [{ nbHits: 3, hits: [{ articleNumber: 'abc' }] }] } }), () => { throw new Error('boom'); }]) {
    delete globalThis.__brmcpElk;
    const tab = elkTab({ algolia: bad, pageIds: () => [2001, 2002] });
    const out = await run(ctxOf(tab), P('elkjop', { limit: 2, elkDirect: true }));
    assert.deepEqual(out.sites.elkjop.items.map((i) => i.id), ['2001', '2002']);
    assert.ok(tab.gotos.includes('https://www.elkjop.no/search?q=airfryer'), 'the page was loaded');
    assert.equal(out.sites.elkjop.via, 'nav');
    assert.equal(tab.algoArgs.length, 1, 'one failure turns the direct path off for the rest of the run');
  }
  delete globalThis.__brmcpElk;
});

test('elkjop direct path: a rejected key (401/403) is dropped and fetched once more', async () => {
  delete globalThis.__brmcpElk;
  globalThis.__brmcpElk = { key: KEY, until: Math.floor(Date.now() / 1000) + 3600 };
  let n = 0;
  const tab = elkTab({ algolia: (a) => (n++ === 0 ? { s: 403, key: a.key, j: null } : algoRes([1001, 1002])) });
  const out = await run(ctxOf(tab), P('elkjop', { limit: 2, elkDirect: true }));
  assert.equal(tab.algoArgs.length, 2);
  assert.equal(tab.algoArgs[1].key, null);
  assert.equal(out.sites.elkjop.via, 'api');
  delete globalThis.__brmcpElk;
});

test('elkjop without the flag never touches the direct path, whatever else is set', async () => {
  delete globalThis.__brmcpElk;
  const tab = elkTab({ algolia: () => algoRes([1]), pageIds: () => [3001] });
  const out = await run(ctxOf(tab), P('elkjop', { limit: 1 }));
  assert.equal(tab.algoArgs.length, 0);
  assert.equal(out.sites.elkjop.via, 'nav');
});

test('elkjop category: page URL carries every level; the direct path sends the equivalent facetFilters', async () => {
  delete globalThis.__brmcpElk;
  const cats = { elkjop: [{ names: ELK }] };
  const tab = elkTab({ algolia: () => algoRes([1]), pageIds: () => [3001, 3002] });
  await run(ctxOf(tab), P('elkjop', { limit: 2, cats }));
  assert.equal(tab.gotos[0], `https://www.elkjop.no/search?q=airfryer${elkCatQuery(ELK)}`);
  const tab2 = elkTab({ algolia: () => algoRes([1001, 1002]) });
  await run(ctxOf(tab2), P('elkjop', { limit: 2, cats, elkDirect: true }));
  assert.deepEqual(tab2.algoArgs[0].body.requests[0].facetFilters, [[elkFacetFilter(ELK)]]);
  // paging in a category keeps the filter on later pages
  const tab3 = elkTab({ algolia: () => algoRes([1]), pageIds: () => [3001] });
  await run(ctxOf(tab3), P('elkjop', { offset: 50, limit: 2, cats }));
  assert.equal(tab3.gotos[0], `https://www.elkjop.no/search/page-2?q=airfryer${elkCatQuery(ELK)}`);
  delete globalThis.__brmcpElk;
});

test('elkjop with two categories: the direct path asks once with ORed filters; the page path reads one series per category and merges', async () => {
  delete globalThis.__brmcpElk;
  const cats = { elkjop: [{ names: ['A', 'B'] }, { names: ['C', 'D'] }] };
  const tab = elkTab({ algolia: () => algoRes([1001, 1002, 1003, 2001], 4) });
  const out = await run(ctxOf(tab), P('elkjop', { limit: 3, cats, elkDirect: true }));
  assert.equal(tab.algoArgs.length, 1, 'one query holds both categories');
  assert.deepEqual(tab.algoArgs[0].body.requests[0].facetFilters, [['hierarchicalCategories.lvl2:A > B', 'hierarchicalCategories.lvl2:C > D']]);
  assert.deepEqual(out.sites.elkjop.items.map((i) => i.id), ['1001', '1002', '1003']);
  assert.equal(out.sites.elkjop.via, 'api');
  // page path (or the direct path failing): one series per category, round robin, duplicates once
  const lists = { A: [1001, 1002, 1003], C: [1002, 2001, 2002] };
  const pageTab = elkTab({ algolia: () => ({ s: 500, key: '', j: null }), pageIds: (u) => lists[/lvl1%5B%5D=([A-Z])/.exec(u)[1]] });
  const paged = await run(ctxOf(pageTab), P('elkjop', { limit: 4, cats, elkDirect: true }));
  assert.equal(pageTab.gotos.filter((u) => u.includes('/search')).length, 2);
  assert.deepEqual(paged.sites.elkjop.items.map((i) => i.id), ['1001', '1002', '2001', '1003']);
  const w = await run(ctxOf(elkTab({ algolia: () => ({ s: 500, key: '', j: null }), pageIds: (u) => lists[/lvl1%5B%5D=([A-Z])/.exec(u)[1]] })), P('elkjop', { offset: 2, limit: 2, cats }));
  assert.deepEqual(w.sites.elkjop.items.map((i) => i.id), ['2001', '1003']);
  delete globalThis.__brmcpElk;
});

function komplettLd(skus) {
  return JSON.stringify(skus.map((s) => ({ '@type': 'Product', name: `K${s}`, sku: String(s), mpn: `M${s}XYZ`, gtin: '', url: `https://www.komplett.no/product/${s}/x`, offers: { price: 100 } })));
}
test('komplett category: the category page with ?q= (full path); several paths merge by sku', async () => {
  const gotos = [];
  let cur = '';
  const lists = { '/category/1/a/b': [1001, 1002, 1003], '/category/2/c/d': [1002, 2001] };
  const tab = {
    route: async () => {}, goto: async (u) => { if (!u.endsWith('/__blank')) { gotos.push(u); cur = u; } return { status: () => 200 }; },
    waitForSelector: async () => true, title: async () => 'x', url: () => 'https://www.komplett.no/category/1/a/b?q=airfryer',
    $$eval: async () => [komplettLd(lists[new URL(cur).pathname] || [])], close: async () => {},
  };
  const one = await run(ctxOf(tab), P('komplett', { limit: 10, cats: { komplett: [{ path: '/category/1/a/b' }] } }));
  assert.deepEqual(gotos, ['https://www.komplett.no/category/1/a/b?q=airfryer']);
  assert.deepEqual(one.sites.komplett.items.map((i) => i.id), ['1001', '1002', '1003']);
  gotos.length = 0;
  const two = await run(ctxOf(tab), P('komplett', { limit: 10, cats: { komplett: [{ path: '/category/1/a/b' }, { path: '/category/2/c/d' }] } }));
  assert.deepEqual(gotos, ['https://www.komplett.no/category/1/a/b?q=airfryer', 'https://www.komplett.no/category/2/c/d?q=airfryer']);
  assert.deepEqual(two.sites.komplett.items.map((i) => i.id), ['1001', '1002', '2001', '1003']);
  gotos.length = 0;
  const paged = await run(ctxOf(tab), P('komplett', { offset: 25, limit: 10, cats: { komplett: [{ path: '/category/1/a/b' }] } }));
  assert.equal(gotos[0], 'https://www.komplett.no/category/1/a/b?q=airfryer&page=2');
  assert.deepEqual(paged.sites.komplett.items, []);
});

test('a category list shorter than a page still says "more" when the window leaves some behind (komplett, proshop)', async () => {
  const kTab = {
    route: async () => {}, goto: async () => ({ status: () => 200 }), waitForSelector: async () => true, title: async () => 'x',
    url: () => 'https://www.komplett.no/category/1/a/b?q=airfryer', $$eval: async () => [komplettLd(Array.from({ length: 12 }, (_, i) => 1000 + i))], close: async () => {},
  };
  const k = await run(ctxOf(kTab), P('komplett', { limit: 10, cats: { komplett: [{ path: '/category/1/a/b' }] } }));
  assert.equal(k.sites.komplett.items.length, 10);
  assert.equal(k.sites.komplett.more, true, '12 hits, 10 shown');
  const k2 = await run(ctxOf(kTab), P('komplett', { offset: 10, limit: 10, cats: { komplett: [{ path: '/category/1/a/b' }] } }));
  assert.equal(k2.sites.komplett.items.length, 2);
  assert.equal(k2.sites.komplett.more, false);
  const card = (n) => ({ href: `/Cat/Name-${n}/${3000000 + n}`, name: `Name ${n}`, title: `Name ${n} - M${n}`, price: `${n},-`, pre: '', stock: '' });
  const pTab = {
    route: async () => {}, goto: async (u) => (u.endsWith('/__blank') ? null : { status: () => 200 }), waitForFunction: async () => ({ jsonValue: async () => 'found' }), title: async () => 'x',
    url: () => 'https://www.proshop.no/?s=airfryer', $$eval: async (sel) => (sel.startsWith('script') ? [] : Array.from({ length: 12 }, (_, i) => card(i + 1))), evaluate: async () => '', close: async () => {},
  };
  const p = await run(ctxOf(pTab), P('proshop', { limit: 10, cats: { proshop: [{ catid: 'a' }] } }));
  assert.equal(p.sites.proshop.more, true);
});

test('proshop category: one catid per request, series merged by product id, window from the merged list', async () => {
  const gotos = [];
  let cur = '';
  const card = (n) => ({ href: `/Cat/Name-${n}/${3000000 + n}`, name: `Name ${n}`, title: `Name ${n} - M${n}`, price: `${n},-`, pre: '', stock: '' });
  const lists = { a: [1, 2, 3], b: [2, 7] };
  const tab = {
    route: async () => {}, goto: async (u) => { if (u.endsWith('/__blank')) return null; gotos.push(u); cur = /catid=([a-z]+)/.exec(u)[1]; return { status: () => 200 }; },
    waitForFunction: async () => ({ jsonValue: async () => 'found' }), title: async () => 'x', url: () => 'https://www.proshop.no/?s=airfryer',
    $$eval: async (sel) => (sel.startsWith('script') ? [] : lists[cur].map(card)), evaluate: async () => '', close: async () => {},
  };
  const out = await run(ctxOf(tab), P('proshop', { limit: 10, cats: { proshop: [{ catid: 'a' }, { catid: 'b' }] } }));
  assert.deepEqual(gotos, ['https://www.proshop.no/?s=airfryer&catid=a', 'https://www.proshop.no/?s=airfryer&catid=b']);
  assert.deepEqual(out.sites.proshop.items.map((i) => i.name), ['Name 1', 'Name 2', 'Name 7', 'Name 3']);
  assert.equal(out.sites.proshop.more, false);
  gotos.length = 0;
  const single = await run(ctxOf(tab), P('proshop', { limit: 10, cats: { proshop: [{ catid: 'a' }] } }));
  assert.deepEqual(gotos, ['https://www.proshop.no/?s=airfryer&catid=a']);
  assert.equal(single.sites.proshop.items.length, 3);
});

test('power category: cat= on the product API; several ids merge by product id and cut the window', async () => {
  const urls = [];
  const prod = (id) => ({ productId: id, title: `P${id}`, price: 10, url: `/p-${id}/` });
  const lists = { 1900: [1, 2, 3], 2232: [2, 9] };
  const ctx = {
    request: { get: async (u) => { if (/\/outlet$/.test(u)) return { status: () => 200, text: async () => '[]' }; urls.push(u); const list = lists[/cat=(\d+)/.exec(u)[1]]; return { status: () => 200, text: async () => JSON.stringify({ products: list.map(prod), totalProductCount: list.length, isLastPage: true }) }; } },
    newPage: async () => ({ route: async () => {}, close: async () => {} }),
  };
  const one = await run(ctx, P('power', { limit: 10, cats: { power: [{ id: 1900 }] } }));
  assert.match(urls[0], /\/api\/v2\/productlists\?size=10&q=airfryer&cat=1900&s=5&from=0&o=false&cd=false$/);
  assert.deepEqual(one.sites.power.items.map((i) => i.id), ['1', '2', '3']);
  urls.length = 0;
  const two = await run(ctx, P('power', { offset: 1, limit: 3, cats: { power: [{ id: 1900 }, { id: 2232 }] } }));
  assert.equal(urls.length, 2);
  assert.match(urls[0], /cat=1900&s=5&from=0/);
  assert.match(urls[0], /size=4&/, 'every list is read from 0 up to offset + limit');
  assert.deepEqual(two.sites.power.items.map((i) => i.id), ['2', '9', '3']);
  assert.equal(two.sites.power.more, false);
});
