// Region-suffix model codes (retry without the suffix) and outlet-only search (Proshop pages through its own order,
// Elkjøp survives the "tv" redirect rule). Browser-side functions run in a real Chromium; skipped without one.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { retailMain, pageGet, elkAlgolia, elkStores, modelBase, buildRetailCode } from '../gateway/retail-page.mjs';
import { searchResult } from '../gateway/retail.mjs';

const fxText = (f) => fs.readFileSync(new URL(`./fixtures/retail/${f}`, import.meta.url), 'utf8');
const run = (ctx, p) => retailMain({ context: () => ctx }, p);
const P = (site, extra) => ({ sites: [site], kind: 'query', value: 'tv', list: true, offset: 0, limit: 10, need: 'basic', prisjakt: false, perSiteMs: 5000, totalMs: 9000, ...extra });
const ctxOf = (tab) => ({ request: {}, newPage: async () => tab });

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

// ---- modelBase (pure) ----

test('modelBase: region / distribution suffixes are cut, plain text is left alone', () => {
  assert.equal(modelBase('OLED48B6ELC.AEU'), 'OLED48B6ELC');
  assert.equal(modelBase('OLED48B68LA.AEUD'), 'OLED48B68LA');
  assert.equal(modelBase('OLED55C5.AEK'), 'OLED55C5');
  assert.equal(modelBase('OLED65G5.API'), 'OLED65G5');
  assert.equal(modelBase('55OLED809/12'), '55OLED809');
  assert.equal(modelBase('lg OLED48B6ELC.AEU'), 'lg OLED48B6ELC');
  assert.equal(modelBase('  OLED48B6ELC.AEU  '), 'OLED48B6ELC');
  for (const plain of ['OLED48B6ELC', 'kaffemaskin', 'tv', 'kaffe.no', 'ps5.com', 'samsung 55"', 'a1.AB', 'OLED48B6ELC.aeu', '4k tv 55/12', '', '12/34']) assert.equal(modelBase(plain), '', plain);
  assert.equal(modelBase(undefined), '');
});

test('modelBase is embedded in the code run in the browser', () => {
  assert.ok(buildRetailCode(P('proshop')).includes('function modelBase('));
});

// ---- Proshop ----

function proPage(from, n, demoOf) {
  const li = (id, demo) => {
    const href = `/X/Name-${id}${demo ? '-DEMO' : ''}/${id}${demo ? 'd' : ''}`;
    return `<li class="site-productlist-item" product><div><a class="show" href="${href}" title="Name ${id} - M${id}"></a></div><a class="site-product-link" href="${href}"><h2>Name ${id}${demo ? ' *DEMO*' : ''}</h2></a><div class="site-stock-text">På lager</div><span class="site-currency-lg">${1000 + id} kr</span></li>`;
  };
  const cards = Array.from({ length: n }, (_, i) => li(from + i, false));
  if (demoOf) cards.splice(3, 0, li(demoOf, true));
  return `<!doctype html><html><head><title>Søk</title></head><body><ul>${cards.join('')}</ul></body></html>`;
}
// A shop whose search pages answer by the &pn= number (or by `byUrl`: url-prefix -> body).
async function proshop({ pages = {}, byUrl = {} }) {
  const page = await lab();
  await page.evaluate(([m, u]) => {
    window.__urls = [];
    window.fetch = async (url) => {
      url = String(url);
      window.__urls.push(url);
      const key = Object.keys(u).find((k) => url.startsWith(k));
      const n = Number((/[?&]pn=(\d+)/.exec(url) || [0, 1])[1]);
      const body = key ? u[key] : (m[n] === undefined ? '<!doctype html><title>Ingen treff</title>' : m[n]);
      const r = new Response(body, { status: 200 });
      Object.defineProperty(r, 'url', { value: url });
      return r;
    };
  }, [pages, byUrl]);
  const tab = {
    route: async () => {}, goto: async () => ({ status: () => 200 }), url: () => 'about:blank', title: async () => 'x', close: async () => {},
    waitForSelector: async () => true, waitForFunction: async () => ({ jsonValue: async () => 'found' }), $$eval: async () => [],
    evaluate: async (fn, arg) => { if (fn !== pageGet) return null; return page.evaluate(pageGet, arg); },
  };
  return { tab, urls: () => page.evaluate(() => window.__urls), close: () => page.close() };
}

test('proshop outlet only: demo cards on later pages of the shop\'s own order are found', { skip }, async () => {
  const s = await proshop({ pages: { 1: proPage(1000, 25), 2: proPage(2000, 25), 3: proPage(3000, 12, 7777) } });
  const out = await run(ctxOf(s.tab), P('proshop', { value: 'oled tv', outletOnly: true }));
  
assert.equal(out.sites.proshop.status, 'ok', JSON.stringify(out.sites.proshop));
  assert.deepEqual(out.sites.proshop.items.map((i) => i.id), ['7777d']);
  assert.equal(out.sites.proshop.more, false);
  const r = searchResult('proshop', out);
  assert.equal(r.status, 'ok');
  assert.equal(r.items[0].id, '7777d');
  assert.equal((await s.urls()).length, 3);
  await s.close();
});

test('proshop outlet only: no demo card in the scanned pages is not_found; the scan stops at 8 pages', { skip }, async () => {
  const pages = {};
  for (let n = 1; n <= 12; n++) pages[n] = proPage(n * 1000, 25);
  const s = await proshop({ pages });
  const out = await run(ctxOf(s.tab), P('proshop', { value: 'oled tv', outletOnly: true }));
  assert.equal(searchResult('proshop', out).status, 'not_found');
  assert.equal((await s.urls()).length, 8);
  await s.close();
});

test('proshop outlet only: limit / offset window the demo cards; enough demo cards stop the scan and say there is more', { skip }, async () => {
  const pages = { 1: proPage(1000, 25, 5001), 2: proPage(2000, 25, 5002), 3: proPage(3000, 25, 5003) };
  const s = await proshop({ pages });
  const out = await run(ctxOf(s.tab), P('proshop', { value: 'tv', outletOnly: true, limit: 1 }));
  assert.deepEqual(out.sites.proshop.items.map((i) => i.id), ['5001d']);
  assert.equal(out.sites.proshop.more, true);
  assert.equal((await s.urls()).length, 2, 'stopped once one more demo than the window was known');
  const s2 = await proshop({ pages });
  const next = await run(ctxOf(s2.tab), P('proshop', { value: 'tv', outletOnly: true, limit: 1, offset: 1 }));
  assert.deepEqual(next.sites.proshop.items.map((i) => i.id), ['5002d']);
  await s.close();
  await s2.close();
});

// ---- region suffix retry, through the whole job ----

test('model code with a region suffix: a shop that does not find it is asked again without the suffix, same run', { skip }, async () => {
  const s = await proshop({ byUrl: { 'https://www.proshop.no/?s=OLED48B6ELC.AEU': '<!doctype html><title>Ingen treff</title>', 'https://www.proshop.no/?s=OLED48B6ELC': fxText('proshop.search.demo.html') } });
  const out = await run(ctxOf(s.tab), P('proshop', { value: 'OLED48B6ELC.AEU' }));
  assert.equal(out.sites.proshop.status, 'ok');
  assert.equal(out.sites.proshop.items.length, 3);
  const urls = await s.urls();
  assert.ok(urls[0].includes('OLED48B6ELC.AEU') && urls[urls.length - 1].includes('?s=OLED48B6ELC'));
  await s.close();
});

test('plain text that finds nothing is not retried; a shop that found the code is not asked twice', { skip }, async () => {
  const s = await proshop({});
  const out = await run(ctxOf(s.tab), P('proshop', { value: 'kaffe.no' }));
  assert.equal(out.sites.proshop.status, 'not_found');
  const n1 = (await s.urls()).length;
  const s2 = await proshop({ byUrl: { 'https://www.proshop.no/?s=': fxText('proshop.search.demo.html') } });
  await run(ctxOf(s2.tab), P('proshop', { value: 'OLED48B6ELC.AEU' }));
  assert.equal((await s2.urls()).length, 1);
  assert.ok(n1 >= 1);
  await s.close();
  await s2.close();
});

// ---- Elkjøp outlet only on a query the shop redirects ("tv") ----

test('Elkjøp outlet only on "tv": retried without the shop\'s query rules and without the category the outlet records lack', { skip }, async () => {
  const hit = { articleNumber: '999817', productUrl: '/product/lg-75/999817', GTIN: '1018806097077336', t: 'LG 75" QNED', br: 'LG', mp: '75QNED', pa: 13963, alt: '999817B01', b: { g: 'B01', t: 'Pent brukt', a: 17990 }, sw: [], onl: true, ins: false };
  const seen = [];
  const tab = {
    route: async () => {}, goto: async () => ({ status: () => 200 }), url: () => 'https://www.elkjop.no/__blank', title: async () => 'x', close: async () => {},
    evaluate: async (fn, arg) => {
      if (fn === elkStores) return {};
      if (fn !== elkAlgolia) return null;
      const rq = arg.body.requests[0];
      seen.push(rq);
      const key = btoa('0'.repeat(64) + `restrictIndices=commerce_*&validUntil=${Math.floor(Date.now() / 1000) + 3600}`);
      const res = { nbHits: 407, page: 0, nbPages: 9, hitsPerPage: 48, hits: [hit] };
      if (rq.enableRules !== false) res.renderingContent = { redirect: { url: '/tv-lyd-og-smarte-hjem/tv-og-tilbehor/tv' } };
      return { s: 200, key, j: { results: [res] } };
    },
  };
  // the page-side hit shape is the one parseAlgolia reads (ob when b + alt)
  const out = await run(ctxOf(tab), P('elkjop', { value: 'tv', outletOnly: true, elkDirect: true, cats: { elkjop: [{ names: ['TV, lyd og smarte hjem', 'TV og tilbehør', 'TV'] }] } }));
  assert.equal(out.sites.elkjop.status, 'ok', JSON.stringify(out.sites.elkjop));
  assert.equal(out.sites.elkjop.items.length, 1);
  assert.equal(seen.length, 2);
  assert.equal(seen[0].enableRules, undefined);
  assert.equal(seen[1].enableRules, false);
  assert.deepEqual(seen[1].facetFilters, [['hierarchicalCategories.lvl1:Outlet']]);
});
