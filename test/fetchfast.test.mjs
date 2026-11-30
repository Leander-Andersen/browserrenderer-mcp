// Fetch fast paths for komplett.no, proshop.no and prisjakt.no (in-page fetch + DOMParser instead of page navigation).
// pageGet runs in a real Chromium against trimmed real pages (test/fixtures/retail/*.html, served through a fake
// fetch), so these need playwright-core and a Chromium (BRMCP_TEST_CHROMIUM, or Playwright's own) and are skipped
// without one. The fallback tests mock the tab and run everywhere.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { pageGet, retailMain } from '../gateway/retail-page.mjs';
import { normalizeDetail, formatProduct, searchResult } from '../gateway/retail.mjs';

const fx = (f) => fs.readFileSync(new URL(`./fixtures/retail/${f}`, import.meta.url), 'utf8');
const EAN = '4548736132580';
const G14 = '0' + EAN;
const run = (ctx, p) => retailMain({ context: () => ctx }, p);
const P = (site, extra) => ({ sites: [site], kind: 'query', value: 'airfryer', need: 'detail', prisjakt: false, perSiteMs: 5000, totalMs: 9000, ...extra });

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

// A browser page whose fetch() answers from `map` ({ url: { body, status?, url?, headers? } }); anything else fails.
// bridge(a) = pageGet(a) running in that page.
async function bridgeFor(map) {
  const page = await lab();
  await page.evaluate((m) => {
    window.__calls = [];
    window.fetch = async (u) => {
      window.__calls.push(String(u));
      const e = m[String(u)];
      if (!e) throw new TypeError('Failed to fetch');
      const r = new Response(e.body, { status: e.status || 200, headers: e.headers || {} });
      Object.defineProperty(r, 'url', { value: e.url || String(u) });
      return r;
    };
  }, map);
  return { bridge: (a) => page.evaluate(pageGet, a), calls: () => page.evaluate(() => window.__calls), close: () => page.close() };
}

// A tab whose in-page fetch is the bridge; navigations are recorded and answered by `nav` when given.
function tabWith(bridge, nav = {}) {
  const t = { gotos: [], pageGets: 0 };
  t.tab = {
    route: async () => {},
    goto: async (u) => { t.gotos.push(u); return { status: () => (nav.status || 200) }; },
    url: () => nav.url || 'about:blank',
    title: async () => nav.title || 'x',
    waitForSelector: async () => true,
    waitForFunction: async () => ({ jsonValue: async () => nav.found || 'found' }),
    $$eval: nav.$$eval || (async () => []),
    evaluate: async (fn, arg) => {
      if (fn === pageGet) { t.pageGets++; return bridge ? bridge(arg) : null; }
      return nav.evaluate ? nav.evaluate(fn, arg) : null;
    },
    close: async () => {},
  };
  return t;
}
const onlyBlank = (gotos) => gotos.every((u) => u.endsWith('/__blank'));

const KO = 'https://www.komplett.no';
const PO = 'https://www.proshop.no';
const PJ = 'https://www.prisjakt.no';
const KPROD = `${KO}/product/1213311/tv-lyd-bilde/hodetelefoner-tilbehoer/hodetelefoner/sony-wh-1000xm5-traadloese-hodetelefoner-over-ear-sort`;
const PPROD = `${PO}/Airfryer/Bosch-Serie-6-MAF671B1/3410509`;

// ---- pageGet on the real pages ----

test('pageGet komplett search: the embedded result list, a miss, and a long list', { skip }, async () => {
  const b = await bridgeFor({
    [`${KO}/search?q=${EAN}`]: { body: fx('komplett.search.ean.html') },
    [`${KO}/search?q=8806097684046`]: { body: fx('komplett.search.none.html') },
    [`${KO}/search?q=airfryer`]: { body: fx('komplett.search.text.html') },
  });
  let r = await b.bridge({ kind: 'k-search', url: `${KO}/search?q=${EAN}` });
  assert.equal(r.s, 200);
  assert.equal(r.ch, false);
  assert.deepEqual(r.k.items[0], {
    id: '1213311', mpn: 'WH1000XM5B.CE7', name: 'Sony WH-1000XM5 trådløse hodetelefoner, Over-Ear  (sort)',
    url: '/product/1213311/tv-lyd-bilde/hodetelefoner-tilbehoer/hodetelefoner/sony-wh-1000xm5-traadloese-hodetelefoner-over-ear-sort',
    brand: 'Sony', gtin: EAN, price: 3790, stock: 'Stocked', desc: '', tag: '', was: null,
  });
  assert.equal(r.k.total, 1);
  r = await b.bridge({ kind: 'k-search', url: `${KO}/search?q=8806097684046` });
  assert.deepEqual(r.k, { total: 0, items: [] });
  r = await b.bridge({ kind: 'k-search', url: `${KO}/search?q=airfryer` });
  assert.deepEqual(r.k.items.map((i) => [i.id, i.price, i.stock]), [['1303793', 990, 'NotInStock'], ['1314510', 799, 'Stocked'], ['1341806', 3890, 'Stocked']]);
  assert.equal(r.k.total, 40);
  await b.close();
});

test('pageGet komplett product: the Product JSON-LD (not the OnlineStore one), the before price and the markdown text', { skip }, async () => {
  const b = await bridgeFor({
    [KPROD]: { body: fx('komplett.product.html'), url: KPROD },
    [`${KO}/md/product/1213311`]: { body: fx('komplett.md.txt') },
  });
  const r = await b.bridge({ kind: 'k-product', url: KPROD, md: `${KO}/md/product/1213311` });
  assert.equal(r.s, 200);
  assert.equal(r.before, '4 490,-');
  assert.equal(r.ld.length, 2, 'the entity-encoded type attribute (ld&#x2B;json) is matched too');
  assert.match(r.md, /^---\r?\ntitle:/);
  const none = await b.bridge({ kind: 'k-product', url: KPROD });
  assert.equal(none.md, null, 'no markdown asked for, none fetched');
  await b.close();
});

test('pageGet proshop: cards, a 404 miss, the product JSON-LD with price, stock and spec rows', { skip }, async () => {
  const b = await bridgeFor({
    [`${PO}/?s=airfryer`]: { body: fx('proshop.search.html') },
    [`${PO}/?s=zzz`]: { body: fx('proshop.notfound.html'), status: 404, url: `${PO}/?s=zzz&l=11` },
    [PPROD]: { body: fx('proshop.product.html') },
  });
  let r = await b.bridge({ kind: 'p-search', url: `${PO}/?s=airfryer` });
  assert.equal(r.cards.length, 3);
  assert.deepEqual(r.cards[0], {
    href: '/Airfryer/Bosch-Serie-6-MAF671B1/3410509', name: 'Bosch Serie 6 MAF671B1', title: 'Bosch Serie 6 MAF671B1 - MAF671B1',
    price: '1 119,00 kr', pre: '1 699,00 kr', stock: 'Bestillingsvare, 12-15 dager til forsendelse', desc: '', badge: '',
  });
  assert.equal(r.cards[1].pre, '');
  assert.equal(r.dom, undefined, 'a list page has no product JSON-LD');
  r = await b.bridge({ kind: 'p-search', url: `${PO}/?s=zzz` });
  assert.equal(r.s, 404);
  assert.equal(r.cards, undefined);
  r = await b.bridge({ kind: 'p-product', url: PPROD, full: true });
  assert.equal(r.ld.length, 1);
  assert.deepEqual([r.dom.pre, r.dom.camp, r.dom.stock], ['1 699,00 kr', '1 119,00 kr', 'På lager']);
  assert.deepEqual(r.dom.specs.slice(0, 2), [['Produsent', 'Bosch'], ['Varenummer', '3410509']]);
  assert.equal(r.dom.specs.length, 4);
  r = await b.bridge({ kind: 'p-product', url: PPROD, full: false });
  assert.deepEqual(r.dom.specs, [], 'spec rows only on request');
  await b.close();
});

test('pageGet prisjakt: the JSON-LD texts and the page title', { skip }, async () => {
  const b = await bridgeFor({ [`${PJ}/search?query=${EAN}`]: { body: fx('prisjakt.search.html') } });
  const r = await b.bridge({ kind: 'ld', url: `${PJ}/search?query=${EAN}` });
  assert.equal(r.ld.length, 2);
  assert.match(r.title, /Søk på Prisjakt/);
  assert.ok(JSON.parse(r.ld[1]).itemListElement[0].item.url.includes('product.php?p=6219512'));
  await b.close();
});

test('pageGet: challenge pages, other statuses and failed requests are reported and never parsed', { skip }, async () => {
  const b = await bridgeFor({
    [`${PO}/?s=a`]: { body: '<!doctype html><title>Just a moment...</title><body>x</body>' },
    [`${PO}/?s=b`]: { body: 'x', status: 403 },
    [`${PO}/?s=c`]: { body: fx('proshop.search.html'), headers: { 'cf-mitigated': 'challenge' } },
  });
  const a = await b.bridge({ kind: 'p-search', url: `${PO}/?s=a` });
  assert.equal(a.ch, true);
  assert.equal(a.cards, undefined);
  const s = await b.bridge({ kind: 'p-search', url: `${PO}/?s=b` });
  assert.equal(s.s, 403);
  assert.equal(s.cards, undefined);
  assert.equal((await b.bridge({ kind: 'p-search', url: `${PO}/?s=c` })).ch, true);
  assert.equal(await b.bridge({ kind: 'p-search', url: `${PO}/?s=d` }), null, 'a failed request');
  await b.close();
});

// ---- the shops end to end through retailMain, fetch only ----

test('komplett: EAN lookup is two fetches (search, product + markdown) and no page navigation', { skip }, async () => {
  const b = await bridgeFor({
    [`${KO}/search?q=${EAN}`]: { body: fx('komplett.search.ean.html') },
    [KPROD]: { body: fx('komplett.product.html'), url: KPROD },
    [`${KO}/md/product/1213311`]: { body: fx('komplett.md.txt') },
  });
  const t = tabWith(b.bridge);
  const out = await run({ request: {}, newPage: async () => t.tab }, P('komplett', { kind: 'ean', value: EAN, g14: G14 }));
  const s = out.sites.komplett;
  assert.equal(s.status, 'ok');
  assert.equal(s.via, 'fetch');
  assert.ok(onlyBlank(t.gotos), 'only the local blank page was loaded: ' + t.gotos);
  assert.deepEqual([s.detail.id, s.detail.url, s.detail.ld.gtin, s.detail.before], ['1213311', KPROD, EAN, '4 490,-']);
  const p = normalizeDetail('komplett', s.detail);
  assert.equal(p.price, 3790);
  assert.equal(p.before, 4490);
  assert.equal(p.inStock, true);
  assert.match(formatProduct(p, 'full'), /1213311/);
  await b.close();
});

test('komplett: EAN the shop does not have is not_found; basic mode never fetches the product', { skip }, async () => {
  const b = await bridgeFor({
    [`${KO}/search?q=8806097684046`]: { body: fx('komplett.search.none.html') },
    [`${KO}/search?q=${EAN}`]: { body: fx('komplett.search.ean.html') },
  });
  const t = tabWith(b.bridge);
  const ctx = { request: {}, newPage: async () => t.tab };
  let out = await run(ctx, P('komplett', { kind: 'ean', value: '8806097684046', g14: '08806097684046' }));
  assert.equal(out.sites.komplett.status, 'not_found');
  out = await run(ctx, P('komplett', { kind: 'ean', value: EAN, g14: G14, need: 'basic' }));
  assert.equal(out.sites.komplett.status, 'ok');
  assert.equal(out.sites.komplett.detail.id, '1213311');
  assert.equal(out.sites.komplett.detail.md, null);
  assert.deepEqual((await b.calls()).filter((u) => u.includes('/product/')), [], 'no product document in basic mode');
  assert.ok(onlyBlank(t.gotos));
  await b.close();
});

test('komplett: a code the shop does not find in the first spelling is retried in the alternative ones', { skip }, async () => {
  const b = await bridgeFor({
    [`${KO}/search?q=8806097684046`]: { body: fx('komplett.search.none.html') },
    [`${KO}/search?q=${EAN}`]: { body: fx('komplett.search.ean.html') },
  });
  const t = tabWith(b.bridge);
  const ctx = { request: {}, newPage: async () => t.tab };
  let out = await run(ctx, P('komplett', { kind: 'ean', value: '8806097684046', alt: [EAN], g14: G14, need: 'basic' }));
  assert.equal(out.sites.komplett.status, 'ok');
  assert.equal(out.sites.komplett.detail.id, '1213311');
  assert.deepEqual((await b.calls()).filter((u) => u.includes('/search')), [`${KO}/search?q=8806097684046`, `${KO}/search?q=${EAN}`]);
  out = await run(ctx, P('komplett', { kind: 'ean', value: '8806097684046', alt: ['8806097684046'], g14: '08806097684046', need: 'basic' }));
  assert.equal(out.sites.komplett.status, 'not_found', 'still not found when no spelling finds it');
  await b.close();
});

test('komplett: text search lists candidates from the embedded list (windows, price, more)', { skip }, async () => {
  const b = await bridgeFor({ [`${KO}/search?q=airfryer`]: { body: fx('komplett.search.text.html') } });
  const t = tabWith(b.bridge);
  const out = await run({ request: {}, newPage: async () => t.tab }, P('komplett', { list: true, offset: 0, limit: 2, need: 'basic' }));
  const s = out.sites.komplett;
  assert.equal(s.via, 'fetch');
  assert.deepEqual(s.items.map((i) => i.id), ['1303793', '1314510']);
  assert.equal(s.more, false, 'only 3 hits on a page of 24');
  assert.equal(s.items[0].url, `${KO}/product/1303793/hjem-fritid/kjoekkenapparater/airfryer/philips-dual-basket-airfryer-9l-na35200-graakobber`);
  const r = searchResult('komplett', out, 0);
  assert.equal(r.items[0].price, 990);
  assert.equal(r.items[0].mpn, 'NA352/00');
  assert.equal(r.items[0].ean, '8720389032998');
  assert.equal(r.items[0].brand, 'Philips');
  const w = await run({ request: {}, newPage: async () => tabWith(b.bridge).tab }, P('komplett', { list: true, offset: 2, limit: 5, need: 'basic' }));
  assert.deepEqual(w.sites.komplett.items.map((i) => i.id), ['1341806']);
  await b.close();
});

test('komplett: ?page=N is asked for when the window reaches past the first 24', { skip }, async () => {
  const b = await bridgeFor({ [`${KO}/search?q=airfryer&page=2`]: { body: fx('komplett.search.text.html') } });
  const t = tabWith(b.bridge);
  const out = await run({ request: {}, newPage: async () => t.tab }, P('komplett', { list: true, offset: 20, limit: 10, need: 'basic' }));
  assert.equal(out.sites.komplett.status, 'ok');
  assert.deepEqual(await b.calls(), [`${KO}/search?q=airfryer&page=2`]);
  await b.close();
});

test('komplett: product id lookup with mode=full gets Product LD, before price, stock and specs', { skip }, async () => {
  const b = await bridgeFor({
    [`${KO}/product/1213311`]: { body: fx('komplett.product.html'), url: KPROD },
    [`${KO}/md/product/1213311`]: { body: fx('komplett.md.txt') },
    [`${KO}/product/9999999`]: { body: 'nope', status: 404 },
  });
  const t = tabWith(b.bridge);
  const ctx = { request: {}, newPage: async () => t.tab };
  const out = await run(ctx, P('komplett', { kind: 'id', value: '1213311', need: 'full' }));
  const p = normalizeDetail('komplett', out.sites.komplett.detail);
  assert.equal(p.price, 3790);
  assert.equal(p.before, 4490);
  assert.ok(p.specs.length > 0, 'specification rows come from the markdown');
  assert.ok(p.stock, 'stock line from the markdown');
  const miss = await run(ctx, P('komplett', { kind: 'id', value: '9999999' }));
  assert.equal(miss.sites.komplett.status, 'not_found');
  assert.ok(onlyBlank(t.gotos));
  await b.close();
});

test('proshop: EAN lookup reads the cards, then checks the product document for the code', { skip }, async () => {
  const b = await bridgeFor({
    [`${PO}/?s=4242005525997`]: { body: fx('proshop.search.html') },
    [PPROD]: { body: fx('proshop.product.html') },
  });
  const t = tabWith(b.bridge);
  const out = await run({ request: {}, newPage: async () => t.tab }, P('proshop', { kind: 'ean', value: '4242005525997', g14: '04242005525997', need: 'full' }));
  const s = out.sites.proshop;
  assert.equal(s.status, 'ok');
  assert.equal(s.via, 'fetch');
  assert.ok(onlyBlank(t.gotos));
  const p = normalizeDetail('proshop', s.detail);
  assert.deepEqual([p.id, p.price, p.before, p.inStock, p.stock, p.ean], ['3410509', 1119, 1699, true, 'På lager', '4242005525997']);
  assert.deepEqual(p.specs[0], ['Produsent', 'Bosch']);
  await b.close();
});

test('proshop: a 404 search is not_found at once, and an empty later page is an empty window', { skip }, async () => {
  const miss = { body: fx('proshop.notfound.html'), status: 404, url: `${PO}/?l=11` };
  const b = await bridgeFor({ [`${PO}/?s=8806097684046`]: miss, [`${PO}/?s=zzz&pn=2`]: miss });
  const t = tabWith(b.bridge);
  const ctx = { request: {}, newPage: async () => t.tab };
  let out = await run(ctx, P('proshop', { kind: 'ean', value: '8806097684046', g14: '08806097684046' }));
  assert.equal(out.sites.proshop.status, 'not_found');
  assert.equal(out.sites.proshop.via, 'fetch');
  out = await run(ctx, P('proshop', { value: 'zzz', list: true, offset: 25, limit: 10, need: 'basic' }));
  assert.deepEqual([out.sites.proshop.status, out.sites.proshop.items, out.sites.proshop.more], ['ok', [], false]);
  assert.ok(onlyBlank(t.gotos));
  await b.close();
});

test('proshop: text search pages (&pn=N), cards with price, before price and stock', { skip }, async () => {
  const b = await bridgeFor({
    [`${PO}/?s=airfryer`]: { body: fx('proshop.search.html') },
    [`${PO}/?s=airfryer&pn=2`]: { body: fx('proshop.search.html') },
  });
  const t = tabWith(b.bridge);
  const out = await run({ request: {}, newPage: async () => t.tab }, P('proshop', { list: true, offset: 0, limit: 3, need: 'basic' }));
  const s = out.sites.proshop;
  assert.deepEqual(s.items.map((i) => [i.id, i.mpn]), [['3410509', 'MAF671B1'], ['3233306', 'ON400EU'], ['3310246', 'NA352/00']]);
  assert.equal(s.more, false, 'a page of 3 is not full');
  const r = searchResult('proshop', out, 0);
  assert.deepEqual([r.items[0].price, r.items[0].before, r.items[1].before], [1119, 1699, null]);
  // a window across pages 1 and 2 asks for both
  await run({ request: {}, newPage: async () => tabWith(b.bridge).tab }, P('proshop', { list: true, offset: 20, limit: 10, need: 'basic' }));
  assert.deepEqual((await b.calls()).slice(-2), [`${PO}/?s=airfryer`, `${PO}/?s=airfryer&pn=2`]);
  await b.close();
});

test('proshop: product id lookup (mode=full) from the product document', { skip }, async () => {
  const b = await bridgeFor({ [`${PO}/3410509`]: { body: fx('proshop.product.html'), url: PPROD }, [`${PO}/1`]: { body: 'x', status: 404 } });
  const t = tabWith(b.bridge);
  const ctx = { request: {}, newPage: async () => t.tab };
  const out = await run(ctx, P('proshop', { kind: 'id', value: '3410509', need: 'full' }));
  assert.equal(out.sites.proshop.detail.url, PPROD);
  assert.equal(out.sites.proshop.detail.dom.specs.length, 4);
  assert.equal((await run(ctx, P('proshop', { kind: 'id', value: '1' }))).sites.proshop.status, 'not_found');
  await b.close();
});

test('prisjakt: search and product documents by fetch; the variant the search pointed at gives the low price', { skip }, async () => {
  const b = await bridgeFor({
    [`${PJ}/search?query=${EAN}`]: { body: fx('prisjakt.search.html') },
    [`${PJ}/product.php?p=6219512&a-116257=Black`]: { body: fx('prisjakt.product.html') },
  });
  const t = tabWith(b.bridge);
  const out = await run({ request: {}, newPage: async () => t.tab }, P('komplett', { sites: [], kind: 'ean', value: EAN, g14: G14, prisjakt: true }));
  const pj = out.prisjakt;
  assert.equal(pj.status, 'ok');
  assert.equal(pj.via, 'fetch');
  assert.deepEqual(pj.detail, { name: 'Sony WH-1000XM5 trådløs over-ear hodetelefoner', url: `${PJ}/product.php?p=6219512&a-116257=Black`, low: 2846, shops: 12 });
  assert.ok(onlyBlank(t.gotos));
  await b.close();
});

// ---- fallbacks to the rendered page (mocked tab, no browser needed) ----

const komplettLd = (gtin) => JSON.stringify([{ '@type': 'Product', name: 'Sony', sku: '1213311', mpn: 'WH', gtin, url: KPROD, offers: { price: '3790' } }]);
const navTab = (fast, extra = {}) => {
  const t = tabWith(async () => fast, { url: KPROD, ...extra });
  t.tab.waitForSelector = async () => true;
  t.tab.$$eval = async () => [komplettLd(EAN)];
  return t;
};
const koEan = P('komplett', { kind: 'ean', value: EAN, g14: G14 });

// via: 'nav' = rendered only, 'mixed' = the fetch answered fine but had nothing usable, so the page was rendered too
for (const [name, fast, via] of [
  ['a blocked status', { s: 403, u: `${KO}/search?q=${EAN}`, ch: false }, 'nav'],
  ['a challenge page', { s: 200, u: `${KO}/search?q=${EAN}`, ch: true }, 'nav'],
  ['a failed request', null, 'nav'],
  ['a page with no embedded list', { s: 200, u: `${KO}/search?q=${EAN}`, ch: false, k: null }, 'mixed'],
  ['an empty list the shop does not confirm as empty', { s: 200, u: `${KO}/search?q=${EAN}`, ch: false, k: { total: null, items: [] } }, 'mixed'],
  ['a redirect to another host', { s: 200, u: 'https://example.com/search', ch: false, k: { total: 0, items: [] } }, 'nav'],
]) {
  test(`komplett: ${name} falls back to the rendered page`, async () => {
    const t = navTab(fast);
    const out = await run({ request: {}, newPage: async () => t.tab }, { ...koEan, need: 'basic' });
    assert.equal(out.sites.komplett.status, 'ok');
    assert.equal(out.sites.komplett.via, via);
    assert.ok(t.gotos.includes(`${KO}/search?q=${EAN}`), 'the search page was opened: ' + t.gotos);
    assert.equal(t.pageGets, 1, 'after one miss the fast path stays off for this tab');
  });
}

test('komplett: a failing product fetch falls back to the product page but keeps the fast search', async () => {
  let n = 0;
  const hit = { s: 200, u: `${KO}/search?q=${EAN}`, ch: false, k: { total: 1, items: [{ id: '1213311', mpn: 'WH', name: 'Sony', url: '/product/1213311/x', brand: 'Sony', gtin: EAN, price: 3790, stock: 'Stocked' }] } };
  const t = tabWith(async () => (++n === 1 ? hit : { s: 429, u: KPROD, ch: false }), { url: KPROD });
  t.tab.$$eval = async () => [komplettLd(EAN)];
  const out = await run({ request: {}, newPage: async () => t.tab }, koEan);
  assert.equal(out.sites.komplett.status, 'ok');
  assert.equal(out.sites.komplett.via, 'mixed');
  assert.deepEqual(t.gotos.filter((u) => !u.endsWith('/__blank')), [`${KO}/product/1213311/x`]);
});

test('proshop: a page without cards or product data, and a challenge, fall back to the rendered page', async () => {
  for (const [fast, via] of [[{ s: 200, u: `${PO}/?s=x`, ch: false, ld: [], cards: [] }, 'mixed'], [{ s: 200, u: `${PO}/?s=x`, ch: true }, 'nav'], [{ s: 500, u: `${PO}/?s=x`, ch: false }, 'nav']]) {
    const t = tabWith(async () => fast, { url: `${PO}/?s=x`, found: 'empty' });
    const out = await run({ request: {}, newPage: async () => t.tab }, P('proshop', { value: 'x' }));
    assert.equal(out.sites.proshop.status, 'not_found');
    assert.equal(out.sites.proshop.via, via);
    assert.ok(t.gotos.includes(`${PO}/?s=x`));
  }
});

test('proshop: id lookup falls back when the fetched product has no JSON-LD', async () => {
  const t = tabWith(async () => ({ s: 200, u: PPROD, ch: false, ld: [], dom: { specs: [] } }), { url: PPROD });
  t.tab.$$eval = async () => [JSON.stringify({ '@type': 'Product', name: 'Bosch', sku: '3410509' })];
  const fastEval = t.tab.evaluate;
  t.tab.evaluate = async (fn, arg) => (fn === pageGet ? fastEval(fn, arg) : { pre: null, camp: null, stock: null, specs: [] });
  const out = await run({ request: {}, newPage: async () => t.tab }, P('proshop', { kind: 'id', value: '3410509' }));
  assert.equal(out.sites.proshop.status, 'ok');
  assert.equal(out.sites.proshop.via, 'mixed');
  assert.equal(out.sites.proshop.detail.id, '3410509');
});

test('prisjakt: a challenge on the search falls back to the rendered page, a failing product fetch keeps the search price', async () => {
  const search = JSON.stringify({ '@type': 'ItemList', itemListElement: [{ '@type': 'ListItem', item: { '@type': 'Product', name: 'Sony', url: `${PJ}/product.php?p=6219512#prices`, offers: { price: 2846 } } }] });
  const t = tabWith(async () => ({ s: 200, u: `${PJ}/search`, ch: true }), { url: `${PJ}/search` });
  let calls = 0;
  t.tab.$$eval = async () => (++calls === 1 ? [search] : []);
  t.tab.waitForSelector = async () => { if (calls >= 1) throw new Error('timeout'); return true; };
  const out = await run({ request: {}, newPage: async () => t.tab }, P('komplett', { sites: [], kind: 'ean', value: EAN, g14: G14, prisjakt: true }));
  assert.equal(out.prisjakt.status, 'ok');
  assert.equal(out.prisjakt.via, 'nav');
  assert.equal(out.prisjakt.detail.low, 2846);
  assert.equal(out.prisjakt.detail.url, `${PJ}/product.php?p=6219512`);
});

test('the fast path never runs when the blank page cannot be loaded', async () => {
  const t = tabWith(async () => { throw new Error('should not be called'); }, { url: KPROD });
  t.tab.goto = async (u) => { if (u.endsWith('/__blank')) throw new Error('nav'); t.gotos.push(u); return { status: () => 200 }; };
  t.tab.$$eval = async () => [komplettLd(EAN)];
  const out = await run({ request: {}, newPage: async () => t.tab }, { ...koEan, need: 'basic' });
  assert.equal(out.sites.komplett.status, 'ok');
  assert.equal(t.pageGets, 0);
});
