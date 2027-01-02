// The page in a real browser: the sort bar above the results, and the Brand list (check, keyboard, Show all, filter box,
// Clear, URL and Back round trip, phone width). Needs playwright-core and a Chromium; skipped without.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { createUi } from '../gateway/ui.mjs';
import { shopMock } from './helpers/shop-mock.mjs';

let chromium = null;
let exe = process.env.BRMCP_TEST_CHROMIUM || '';
try {
  chromium = createRequire(import.meta.url)('playwright-core').chromium;
  if (!exe) exe = chromium.executablePath();
  if (!exe || !fs.existsSync(exe)) chromium = null;
} catch { chromium = null; }
const skip = chromium ? false : 'playwright-core or Chromium not available';

async function host(upstream) {
  const ui = createUi({ ui: { enabled: true, authOff: true }, upstream, log: () => {} });
  const srv = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (ui.owns(url.pathname)) ui.handle(req, res, url).catch(() => res.end());
    else { res.writeHead(404); res.end(); }
  });
  srv.listen(0, '127.0.0.1');
  await once(srv, 'listening');
  return { url: `http://127.0.0.1:${srv.address().port}/`, close: () => { srv.closeAllConnections(); srv.close(); } };
}
async function withPage(upstream, fn, opts = {}) {
  const h = await host(upstream);
  const browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--no-sandbox'] });
  try {
    const ctx = await browser.newContext({ viewport: opts.viewport || { width: 1200, height: 900 }, colorScheme: opts.scheme || 'light' });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    if (opts.init) await page.addInitScript(opts.init);
    await page.goto(h.url + (opts.path || ''));
    await fn(page, errors, h);
    assert.deepEqual(errors, [], 'no page errors or console errors');
  } finally { await browser.close(); h.close(); }
}

// shopMock for the lists, plus a product answer for the compare view (the code of the Philips airfryer)
function airfryerMock(opts) {
  const up = shopMock(opts);
  const base = up.call.bind(up);
  up.call = async (slot, name, args) => {
    const Pm = JSON.parse(/const P = (\{.*\});\n/.exec(args.code)[1]);
    if (Pm.kind !== 'ean' && Pm.kind !== 'id') return base(slot, name, args);
    const site = Pm.sites[0];
    const ld = { name: 'Philips dual basket airfryer 9L', mpn: 'NA352/00', gtin: '8720389032998', offers: [{ price: '990', avail: 'InStock' }] };
    const detail = site === 'power' ? { id: '1', url: 'https://www.power.no/p-1/', api: { title: 'Philips', price: 1099, stock: 4 }, ld } : site === 'proshop' ? { id: '1', url: 'https://www.proshop.no/x/1', ld, dom: {} } : site === 'komplett' ? { id: '1', url: 'https://www.komplett.no/product/1', ld, md: {} } : { id: '1', url: 'https://www.elkjop.no/product/1', ld, dyn: null };
    return { content: [{ type: 'text', text: `### Result\n${JSON.stringify({ v: 1, ms: 1, sites: { [site]: { status: 'ok', ms: 1, detail } } })}\n### Ran Playwright code\n` }] };
  };
  return up;
}
const productShown = (page) => page.waitForFunction(() => !document.querySelector('#results').hidden && document.querySelectorAll('#rows > li[data-state="ok"]').length === 4);
const settled = (page) => page.waitForFunction(() => document.querySelector('#more') && document.querySelector('#more-label').textContent !== 'Searching' && document.querySelectorAll('#cands-list > li').length > 0);
const searchFor = async (page, text) => { await page.fill('#q', text); await page.press('#q', 'Enter'); await settled(page); };
const rowNames = (page) => page.$$eval('#cands-list > li .name', (n) => n.map((x) => x.textContent));
const brandNames = (page) => page.$$eval('#brand-list .bname', (n) => n.map((x) => x.textContent));
const checked = (page) => page.$$eval('#brand-list input:checked', (n) => n.map((x) => x.dataset.brand));
const brandReqs = (page) => { const r = []; page.on('request', (q) => { if (q.url().includes('/ui/api/search') && new URL(q.url()).searchParams.get('limit') !== '5') r.push(new URL(q.url()).searchParams.get('brand')); }); return r; };
const noHScroll = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth && document.body.scrollWidth <= window.innerWidth);
const MANY = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`Zebra${String.fromCharCode(97 + i)}`, 50 - i]));

// ---- the sort bar ----

test('Sort bar: sits inside the results, under the shop chips and above the first row; not in the search form; hidden before there are results', { skip }, async () => {
  await withPage(airfryerMock({ total: 3 }), async (page) => {
    assert.equal(await page.$eval('#search #sort', () => true).catch(() => false), false, 'no longer in the search form');
    assert.equal(await page.$eval('#sortbar', (b) => b.offsetParent === null), true, 'hidden before a search');
    await searchFor(page, 'airfryer');
    const order = await page.evaluate(() => {
      const pos = (a, b) => (document.getElementById(a).compareDocumentPosition(document.getElementById(b)) & Node.DOCUMENT_POSITION_FOLLOWING ? 1 : 0);
      return { inCands: document.getElementById('cands').contains(document.getElementById('sortbar')), afterHeading: pos('cands-h', 'sortbar'), afterChips: pos('cands-status', 'sortbar'), beforeList: pos('sortbar', 'cands-list'),
        gap: document.getElementById('cands-list').getBoundingClientRect().top - document.getElementById('sortbar').getBoundingClientRect().bottom, vis: document.getElementById('sortbar').offsetParent !== null };
    });
    assert.deepEqual([order.inCands, order.afterHeading, order.afterChips, order.beforeList, order.vis], [true, 1, 1, 1, true]);
    assert.ok(order.gap >= 0 && order.gap < 60, `right above the first row (gap ${order.gap})`);
    // every sort still works from its button, the URL follows, Alt+S still cycles, Back keeps it
    await page.click('#sort [data-sort="price_desc"]');
    assert.equal(await page.evaluate(() => new URLSearchParams(location.search).get('sort')), 'price_desc');
    const prices = await page.$$eval('#cands-list .price .now', (n) => n.map((x) => Number(x.textContent.replace(/[^\d]/g, ''))));
    assert.deepEqual(prices, [...prices].sort((a, b) => b - a));
    await page.keyboard.press('Alt+s');
    assert.equal(await page.$eval('#sort [aria-checked="true"]', (b) => b.dataset.sort), 'disc_pct');
    assert.equal(await page.evaluate(() => localStorage.getItem('sort')), 'disc_pct', 'remembered for the next search');
    await page.click('#sort [data-sort="price_asc"]');
    await page.keyboard.press('j');
    await page.keyboard.press('Enter');
    await productShown(page);
    await page.goBack();
    await page.waitForFunction(() => !document.querySelector('#cands').hidden);
    assert.equal(await page.$eval('#sort [aria-checked="true"]', (b) => b.dataset.sort), 'price_asc');
    assert.equal(await page.$eval('#sortbar', (b) => b.offsetParent !== null), true);
  });
});

test('Sort bar at phone width: shown above the results, buttons wrap, no sideways scroll', { skip }, async () => {
  await withPage(shopMock({ total: 3 }), async (page) => {
    await searchFor(page, 'airfryer');
    assert.equal(await page.$eval('#sortbar', (b) => b.offsetParent !== null), true);
    assert.equal(await noHScroll(page), true);
    const r = await page.$eval('#sortbar', (b) => { const x = b.getBoundingClientRect(); return [x.left, x.right]; });
    assert.ok(r[0] >= 15 && r[1] <= 391 - 15, `inside the 16px gutter: ${r}`);
  }, { viewport: { width: 390, height: 800 } });
});

// ---- the brand list ----

test('Brand list: lists the brands of the results with counts; a check searches again with brand=, the line says what is filtered, Clear brings everything back', { skip }, async () => {
  const up = shopMock({ total: 3 });
  await withPage(up, async (page) => {
    const reqs = brandReqs(page);
    assert.equal(await page.$eval('#brand-panel', (p) => p.hidden), false);
    assert.match(await page.$eval('#brand-empty', (e) => e.textContent), /No brands yet/);
    await searchFor(page, 'airfryer');
    const names = await brandNames(page);
    for (const b of ['Philips', 'Bosch', 'Ninja', 'Smeg', 'Cosori']) assert.ok(names.includes(b), b);
    assert.ok((await page.$$eval('#brand-list .bn', (n) => n.length)) > 3, 'counts');
    assert.equal(await page.$eval('#brand-count', (c) => c.textContent), 'all');
    assert.equal(await page.$eval('#brand-clear', (b) => b.disabled), true);
    assert.equal(await page.$eval('#brand-line', (l) => l.hidden), true);
    // mouse: check Philips and Ninja
    await page.click('#brand-list label:has-text("Philips")');
    await page.click('#brand-list label:has-text("Ninja")');
    assert.match(await page.$eval('#brand-count', (c) => c.textContent), /2 checked: Philips, Ninja/);
    await page.waitForFunction(() => document.querySelector('#brand-line') && !document.querySelector('#brand-line').hidden && document.querySelectorAll('#cands-list > li').length > 0 && document.querySelector('#more-label').textContent !== 'Searching');
    assert.equal(reqs[reqs.length - 1], 'Philips,Ninja');
    assert.equal(await page.$eval('#brand-line', (l) => l.textContent), 'Filtered: Philips, Ninja');
    assert.deepEqual([...new Set(up.calls.filter((c) => c.limit !== 5 && c.kind === 'query').slice(-3).map((c) => c.brands.join(',')))], ['Philips,Ninja'], 'three shops asked; Elkjøp needs Fast Elkjøp for a brand filter');
    assert.match(await page.$eval('#cands', (c) => c.textContent), /needs Fast Elkjøp/);
    const meta = await page.$$eval('#cands-list .meta', (n) => n.map((x) => x.textContent));
    assert.ok(meta.length > 0 && meta.every((m) => /Philips|Ninja/.test(m)), `every row is one of the brands: ${meta}`);
    assert.deepEqual(await checked(page), ['Philips', 'Ninja']);
    assert.ok((await brandNames(page)).includes('Bosch'), 'the list keeps the other brands while two are checked');
    assert.equal(await page.evaluate(() => new URLSearchParams(location.search).get('brand')), 'Philips,Ninja');
    // Clear
    await page.click('#brand-clear');
    await page.waitForFunction(() => document.querySelector('#brand-line').hidden && document.querySelector('#more-label').textContent !== 'Searching' && document.querySelectorAll('#cands-list > li').length > 8);
    assert.equal(reqs[reqs.length - 1], null);
    assert.equal(await page.evaluate(() => new URLSearchParams(location.search).has('brand')), false);
    assert.deepEqual(await checked(page), []);
    assert.equal(await page.$eval('#brand-count', (c) => c.textContent), 'all');
  });
});

test('Brand list keyboard: Alt+B focuses it, arrows move, Space checks, then the search runs; Enter on a box checks too', { skip }, async () => {
  await withPage(shopMock({ total: 3 }), async (page) => {
    const reqs = brandReqs(page);
    await searchFor(page, 'airfryer');
    await page.keyboard.press('Alt+b');
    assert.equal(await page.evaluate(() => document.activeElement.closest('#brand-list') !== null), true);
    const first = await page.evaluate(() => document.activeElement.dataset.brand);
    await page.keyboard.press('ArrowDown');
    const second = await page.evaluate(() => document.activeElement.dataset.brand);
    assert.notEqual(second, first);
    await page.keyboard.press('ArrowUp');
    assert.equal(await page.evaluate(() => document.activeElement.dataset.brand), first);
    await page.keyboard.press('End');
    await page.keyboard.press('Home');
    assert.equal(await page.evaluate(() => document.activeElement.dataset.brand), first);
    assert.equal(await page.$$eval('#cands-list > li[aria-current="true"]', (n) => n.length) >= 0, true);
    await page.keyboard.press('Space');
    assert.deepEqual(await checked(page), [first]);
    await page.waitForFunction((b) => document.querySelector('#brand-line') && document.querySelector('#brand-line').textContent === `Filtered: ${b}` && document.querySelector('#more-label').textContent !== 'Searching', first);
    assert.equal(reqs[reqs.length - 1], first);
    assert.equal(await page.evaluate(() => document.activeElement.closest('#brand-list') !== null), true, 'focus stays in the list');
    await page.keyboard.press('Enter');
    assert.deepEqual(await checked(page), []);
    assert.match(await page.$eval('#help', (h) => h.textContent), /Alt<\/kbd>\+<kbd>B|Alt\+B|Focus the brand list/);
  });
});

test('Brand list: top 12, Show all, type-to-filter, a checked brand outside the top 12 stays visible', { skip }, async () => {
  await withPage(shopMock({ total: 3, extraBrands: MANY }), async (page) => {
    await searchFor(page, 'airfryer');
    assert.equal(await page.$$eval('#brand-list input', (n) => n.length), 12);
    assert.equal(await page.$eval('#brand-all', (b) => b.hidden), false);
    assert.match(await page.$eval('#brand-all', (b) => b.textContent), /^Show all \(\d+\)$/);
    assert.equal(await page.$eval('#brand-find', (f) => f.hidden), false);
    await page.click('#brand-all');
    const total = await page.$$eval('#brand-list input', (n) => n.length);
    assert.ok(total > 12, `all ${total}`);
    assert.equal(await page.$eval('#brand-all', (b) => b.textContent), 'Show top 12');
    await page.click('#brand-all');
    assert.equal(await page.$$eval('#brand-list input', (n) => n.length), 12);
    // the filter box searches the whole list, not only the top
    await page.fill('#brand-filter', 'zebrat');
    assert.deepEqual(await brandNames(page), ['Zebrat']);
    await page.fill('#brand-filter', 'nothing like it');
    assert.equal(await page.$$eval('#brand-list input', (n) => n.length), 0);
    assert.match(await page.$eval('#brand-empty', (e) => e.textContent), /No brand matches "nothing like it"/);
    await page.fill('#brand-filter', 'zebrat');
    await page.click('#brand-list label:has-text("Zebrat")');
    await page.fill('#brand-filter', '');
    assert.ok((await brandNames(page)).includes('Zebrat'), 'a checked brand outside the top 12 is still listed');
    // Esc in the box clears it
    await page.fill('#brand-filter', 'ph');
    await page.focus('#brand-filter');
    await page.keyboard.press('Escape');
    assert.equal(await page.$eval('#brand-filter', (i) => i.value), '');
    // a brand the shops do not have for this query: nothing found, so the brand is dropped and the search repeated
    await page.waitForFunction(() => document.querySelector('#note') && !document.querySelector('#note').hidden && /Nothing found for Zebrat/.test(document.querySelector('#note').textContent));
    assert.deepEqual(await checked(page), []);
    assert.equal(await page.$eval('#brand-line', (l) => l.hidden), true);
    assert.ok((await rowNames(page)).length > 3);
    assert.equal(await page.evaluate(() => new URLSearchParams(location.search).has('brand')), false);
  });
});

test('Brand selection survives a new query; URL, reload and Back round trips; the open product does not re-search', { skip }, async () => {
  const up = airfryerMock({ total: 3 });
  await withPage(up, async (page) => {
    const reqs = brandReqs(page);
    await searchFor(page, 'airfryer');
    await page.click('#brand-list label:has-text("Philips")');
    await page.waitForFunction(() => document.querySelector('#brand-line').textContent === 'Filtered: Philips' && document.querySelector('#more-label').textContent !== 'Searching');
    // Missing-shop checks continue after the list is shown. Count calls once they finish.
    await page.waitForSelector("#cands-list .chkbtn.busy", { state: "detached" });
    const rows = await rowNames(page);
    assert.ok(rows.length > 0 && rows.every((n) => /Philips/.test(n)));
    const nReq = reqs.length;
    const calls = up.calls.length;
    // open a row and come back: the same list, Philips still checked, nobody asked again
    await page.focus('#cands-list > li');
    await page.keyboard.press('Enter');
    await productShown(page);
    await page.click('#brand-list label:has-text("Bosch")');
    assert.equal(up.calls.length, calls, 'a product is open: no new search');
    await page.click('#brand-list label:has-text("Bosch")');
    await page.goBack();
    await page.waitForFunction(() => !document.querySelector('#cands').hidden);
    assert.deepEqual(await checked(page), ['Philips']);
    assert.deepEqual(await rowNames(page), rows);
    assert.equal(reqs.length, nReq);
    assert.equal(await page.$eval('#brand-line', (l) => l.textContent), 'Filtered: Philips');
    // a new query keeps the checked brand and sends it
    await searchFor(page, 'airfryer xl');
    assert.equal(reqs[reqs.length - 1], 'Philips');
    assert.equal(await page.evaluate(() => new URLSearchParams(location.search).get('brand')), 'Philips');
    // a reload lands on the same filtered list with the box checked
    await page.reload();
    await settled(page);
    assert.deepEqual(await checked(page), ['Philips']);
    assert.equal(await page.$eval('#brand-line', (l) => l.textContent), 'Filtered: Philips');
    assert.equal(reqs[reqs.length - 1], 'Philips');
  });
});

test('Brand link: ?q=...&brand=a,b opens the filtered list and ignores a malformed brand', { skip }, async () => {
  const up = shopMock({ total: 3 });
  await withPage(up, async (page) => {
    await settled(page);
    assert.deepEqual((await checked(page)).sort(), ['Ninja', 'Philips']);
    assert.equal(await page.$eval('#brand-line', (l) => l.textContent), 'Filtered: Ninja, Philips');
    assert.deepEqual(up.calls[0].brands, ['Ninja', 'Philips']);
  }, { path: '?q=airfryer&brand=Ninja,Philips,%3Cb%3E' });
});

test('Brand panel at phone width and in dark mode: no sideways scroll, controls inside the 16px gutter', { skip }, async () => {
  for (const scheme of ['light', 'dark']) {
    await withPage(shopMock({ total: 3, extraBrands: MANY }), async (page) => {
      await searchFor(page, 'airfryer');
      await page.click('#brand-panel > summary').catch(() => {});
      if (await page.$eval('#brand-panel', (p) => !p.open)) await page.click('#brand-panel > summary');
      await page.click('#brand-all');
      assert.equal(await noHScroll(page), true, 'no sideways scroll with every brand listed');
      const edge = await page.$$eval('#brand-panel, #brand-panel *', (n) => Math.max(...n.filter((x) => x.offsetParent !== null).map((x) => x.getBoundingClientRect().right)));
      assert.ok(edge <= 391 - 15, `inside the gutter: ${edge}`);
      const minH = await page.$$eval('#brand-list label', (n) => Math.min(...n.map((x) => x.getBoundingClientRect().height)));
      assert.ok(minH >= 34, `touch size ${minH}`);
      assert.equal(await page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches), scheme === 'dark');
    }, { viewport: { width: 390, height: 800 }, scheme });
  }
});

test('Every brand action has a visible control: Clear, Show all, the filter box, the checkboxes; the shortcut is in a tooltip', { skip }, async () => {
  await withPage(shopMock({ total: 3, extraBrands: MANY }), async (page) => {
    await searchFor(page, 'airfryer');
    for (const id of ['brand-clear', 'brand-all']) assert.equal(await page.$eval(`#${id}`, (b) => b.tagName), 'BUTTON');
    assert.match(await page.$eval('#brand-panel > summary', (s) => s.title), /Alt\+B/);
    assert.match(await page.$eval('#help', (h) => h.textContent), /Nothing here is keyboard only[\s\S]*Brand list/);
    assert.equal(await page.$eval('#brand-list', (u) => u.getAttribute('aria-label')), 'Brands');
  });
});
