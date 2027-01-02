// Regression: an Elkjøp search page whose product tiles render in steps (2 first, the rest a moment later) used to
// yield only the first 2 items and "no more" (seen live for the query "tv"). Real Chromium, the shop answered by a
// route handler; skipped without Chromium.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { retailMain } from '../gateway/retail-page.mjs';

let chromium = null;
let exe = process.env.BRMCP_TEST_CHROMIUM || '';
try {
  chromium = createRequire(import.meta.url)('playwright-core').chromium;
  if (!exe) exe = chromium.executablePath();
  if (!exe || !fs.existsSync(exe)) chromium = null;
} catch { chromium = null; }
const skip = chromium ? false : 'playwright-core or Chromium not available';
let browser = null;
after(async () => { if (browser) await browser.close(); });

const tiles = (from, to) => Array.from({ length: to - from }, (_, i) => `<a href="/product/tv/x/${100000 + from + i}">TV ${from + i}</a>`).join('');
const PAGE = (late) => `<!doctype html><title>Søk</title><body><div id="g">${tiles(0, 2)}</div><p>157 produkter</p>
<script>setTimeout(function () { document.getElementById('g').insertAdjacentHTML('beforeend', ${JSON.stringify(tiles(2, 48))}); }, ${late});</script></body>`;

test('elkjop page path: waits for the tiles to settle instead of taking the first two', { skip }, async () => {
  if (!browser) browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--no-sandbox'] });
  const ctx = await browser.newContext();
  const handler = async (route) => {
    const u = new URL(route.request().url());
    if (u.pathname === '/search') return route.fulfill({ status: 200, contentType: 'text/html', body: PAGE(900) });
    if (u.pathname.startsWith('/api/trpc/')) {
      const input = JSON.parse(u.searchParams.get('input'));
      const body = Object.values(input).map((v) => ({ result: { data: { sku: v.sku, content: { title: `TV ${v.sku}` }, price: { current: [5000, 4000] } } } }));
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    }
    return route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>.</title>' });
  };
  // the shop is the handler: every new tab gets it, and the program's own "skip images" catch-all route is not installed
  const wrapped = {
    newPage: async () => {
      const page = await ctx.newPage();
      await page.route('https://www.elkjop.no/**', handler);
      return new Proxy(page, { get: (t, k) => (k === 'route' ? async () => {} : (typeof t[k] === 'function' ? t[k].bind(t) : t[k])) });
    },
  };
  const out = await retailMain({ context: () => wrapped }, { sites: ['elkjop'], kind: 'query', value: 'tv', list: true, offset: 0, limit: 10, need: 'basic', prisjakt: false, perSiteMs: 15000, totalMs: 20000 });
  await ctx.close();
  const s = out.sites.elkjop;
  assert.equal(s.status, 'ok');
  assert.equal(s.items.length, 10, 'the full window, not the 2 tiles that were there first');
  assert.equal(s.more, true);
  assert.equal(s.via, 'nav');
});

test('elkjop page path: a slow page (the rest of the tiles after 3.5 s, as under load) still gives the full window', { skip }, async () => {
  if (!browser) browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--no-sandbox'] });
  const ctx = await browser.newContext();
  const handler = async (route) => {
    const u = new URL(route.request().url());
    if (u.pathname === '/search') return route.fulfill({ status: 200, contentType: 'text/html', body: PAGE(3500) });
    if (u.pathname.startsWith('/api/trpc/')) {
      const input = JSON.parse(u.searchParams.get('input'));
      const body = Object.values(input).map((v) => ({ result: { data: { sku: v.sku, content: { title: `TV ${v.sku}` }, price: { current: [5000, 4000] } } } }));
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    }
    return route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>.</title>' });
  };
  const wrapped = {
    newPage: async () => {
      const page = await ctx.newPage();
      await page.route('https://www.elkjop.no/**', handler);
      return new Proxy(page, { get: (t, k) => (k === 'route' ? async () => {} : (typeof t[k] === 'function' ? t[k].bind(t) : t[k])) });
    },
  };
  const out = await retailMain({ context: () => wrapped }, { sites: ['elkjop'], kind: 'query', value: 'tv', list: true, offset: 0, limit: 10, need: 'basic', prisjakt: false, perSiteMs: 20000, totalMs: 25000 });
  await ctx.close();
  assert.equal(out.sites.elkjop.items.length, 10, 'not the 2 tiles that were there first');
});

// A filtered page renders the unfiltered hits first and swaps them when its filtered query answers.
const ALGO = 'https://z0fl7r8ubh-dsn.algolia.net/1/indexes/*/queries';
const FILTERED = (nb, ids, req = { query: 'x', facetFilters: [['hierarchicalCategories.lvl1:A']] }) => `<!doctype html><title>Søk</title><body><div id="g">${tiles(0, 48)}</div>
<script>setTimeout(function () {
  fetch(${JSON.stringify(ALGO)}, { method: 'POST', body: JSON.stringify({ requests: [${JSON.stringify(req)}] }) })
    .then(function (r) { return r.json(); }).then(function () {
      setTimeout(function () { document.getElementById('g').innerHTML = ${JSON.stringify(ids.map((id) => `<a href="/product/x/y/${id}">P ${id}</a>`).join(''))}; }, 500);
    });
}, 200);</script></body>`;

async function filteredRun(nb, ids, req, extra = { cats: { elkjop: [{ names: ['A'] }] } }) {
  if (!browser) browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--no-sandbox'] });
  const ctx = await browser.newContext();
  const handler = async (route) => {
    const u = new URL(route.request().url());
    if (u.hostname.endsWith('algolia.net')) {
      return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ results: [{ nbHits: nb, hits: ids.map((id) => ({ articleNumber: String(id) })) }] }) });
    }
    if (u.pathname === '/search') return route.fulfill({ status: 200, contentType: 'text/html', body: FILTERED(nb, ids, req) });
    if (u.pathname.startsWith('/api/trpc/')) {
      const input = JSON.parse(u.searchParams.get('input'));
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(Object.values(input).map((v) => ({ result: { data: { sku: v.sku, content: { title: `P ${v.sku}` }, price: { current: [100, 80] } } } }))) });
    }
    return route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>.</title>' });
  };
  const wrapped = {
    newPage: async () => {
      const page = await ctx.newPage();
      await page.route('https://www.elkjop.no/**', handler);
      await page.route(`${ALGO}**`, handler);
      return new Proxy(page, { get: (t, k) => (k === 'route' ? async () => {} : (typeof t[k] === 'function' ? t[k].bind(t) : t[k])) });
    },
  };
  const out = await retailMain({ context: () => wrapped }, { sites: ['elkjop'], kind: 'query', value: 'philips', list: true, offset: 0, limit: 10, need: 'basic', prisjakt: false, perSiteMs: 20000, totalMs: 25000, ...extra });
  await ctx.close();
  return out.sites.elkjop;
}

test('elkjop filtered page path: waits for the filtered answer instead of taking the unfiltered tiles', { skip }, async () => {
  const s = await filteredRun(5, [200001, 200002, 200003, 200004, 200005]);
  assert.equal(s.status, 'ok');
  assert.deepEqual(s.items.map((i) => i.id), ['200001', '200002', '200003', '200004', '200005']);
});

test('elkjop filtered page path: a filter nothing matches is not found, whatever the page showed first', { skip }, async () => {
  const s = await filteredRun(0, []);
  assert.equal(s.status, 'not_found');
});

test('elkjop sorted page path: waits for the sorted answer instead of taking the tiles in the shop\'s own order', { skip }, async () => {
  const s = await filteredRun(4, [200009, 200003, 200007, 200001], { indexName: 'commerce_b2c_OCNOELK_price-asc', query: 'x' }, { sort: 'price_asc' });
  assert.equal(s.status, 'ok');
  assert.deepEqual(s.items.map((i) => i.id), ['200009', '200003', '200007', '200001']);
});
