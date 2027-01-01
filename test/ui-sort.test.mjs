// The page in a real browser: the Sort control, the value score in the rows, and the way back from a product to the
// list it was opened from (History API, nothing re-queried). Needs playwright-core and a Chromium; skipped without.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { createUi } from '../gateway/ui.mjs';
import { shopMock } from './helpers/shop-mock.mjs';
import { monitorMock } from './helpers/monitor-mock.mjs';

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
// fn(page, errors, h); opts: { viewport, init (runs before the page), path (opened instead of /) }
async function withPage(upstream, fn, opts = {}) {
  const h = await host(upstream);
  const browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--no-sandbox'] });
  try {
    const page = await (await browser.newContext({ viewport: opts.viewport || { width: 1200, height: 900 } })).newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    if (opts.init) await page.addInitScript(opts.init);
    await page.goto(h.url + (opts.path || ''));
    await fn(page, errors, h);
    assert.deepEqual(errors, [], 'no page errors or console errors');
  } finally { await browser.close(); h.close(); }
}
const settled = (page) => page.waitForFunction(() => document.querySelector('#more') && document.querySelector('#more-label').textContent !== 'Searching' && document.querySelectorAll('#cands-list > li').length > 0);
const rowsOf = (page) => page.$$eval('#cands-list > li', (lis) => lis.map((li) => ({
  id: li.dataset.id, name: li.querySelector('.name').textContent, specs: (li.querySelector('.specs') || {}).textContent || '',
  value: (li.querySelector('.vchip') || {}).textContent || '', price: Number(li.querySelector('.price .now').textContent.replace(/[^\d]/g, '')),
  was: li.querySelector('.price .was') ? Number(li.querySelector('.price .was').textContent.replace(/[^\d]/g, '')) : null,
})));
const MONITORS_SEL = () => localStorage.setItem('cats', 'monitors');
const valueOf = (r) => Number(/Value ([\d.]+)/.exec(r.value)[1]);
const sortOpt = (page) => page.$$eval('#sort button', (o) => Object.fromEntries(o.map((x) => [x.dataset.sort, x.getAttribute('aria-disabled') === 'true'])));
const sortVal = (page) => page.$eval('#sort [aria-checked="true"]', (b) => b.dataset.sort);
const pickSort = (page, id) => page.click(`#sort [data-sort="${id}"]`);
// The sort bar sits above the results and is hidden until there are some: before a search the choice is made with Alt+S.
const pickSortBefore = async (page, id) => { for (let i = 0; i < 6 && (await sortVal(page)) !== id; i++) await page.keyboard.press('Alt+s'); assert.equal(await sortVal(page), id); };

test('Sort: six choices, Value is off with a reason while the results are not one scorable kind', { skip }, async () => {
  const up = shopMock();
  await withPage(up, async (page) => {
    assert.deepEqual(await page.$$eval('#sort button', (o) => o.map((x) => x.dataset.sort)), ['best', 'price_asc', 'price_desc', 'disc_pct', 'disc_kr', 'value']);
    assert.equal(await sortVal(page), 'best');
    assert.equal((await sortOpt(page)).value, true, 'Value is disabled before anything is known');
    assert.match(await page.$eval('#sort [data-sort="value"]', (s) => s.title), /Search first, or check a category/);
    await page.fill('#q', 'airfryer');
    await page.press('#q', 'Enter');
    await settled(page);
    assert.equal((await sortOpt(page)).value, true, 'airfryers have no value scorer');
    await page.keyboard.press('Alt+s');
    assert.equal(await sortVal(page), 'price_asc');
    for (let i = 0; i < 6; i++) await page.keyboard.press('Alt+s');
    assert.notEqual(await sortVal(page), 'value', 'Alt+S skips Value while it is off');
    assert.ok(await page.$eval('#help', (h) => h.textContent.includes('Cycle the sort')));
  });
});

test('Sort: price, discount and value reorder the loaded rows; rows without the data go last; the hint says it is not shop-wide', { skip }, async () => {
  const up = monitorMock();
  await withPage(up, async (page) => {
    await page.waitForFunction(() => document.querySelector('#cat-count').textContent.includes('Monitors'));
    assert.equal((await sortOpt(page)).value, false, 'Value is on once a scorable category is checked');
    await page.fill('#q', 'skjerm');
    await page.press('#q', 'Enter');
    await settled(page);
    const best = await rowsOf(page);
    assert.equal(best.length, 12);
    const aoc = best.find((r) => r.name.includes('27G50F'));
    assert.match(aoc.specs, /27" · 1920×1080 · 180 Hz · IPS/);
    assert.match(aoc.value, /^Value \d+\.\d pts\/1000 kr$/);
    assert.equal(best.find((r) => r.name.includes('E27-40')).value, '', 'too little data: no value chip');
    assert.equal(await page.$eval('#sort-hint', (h) => h.hidden), true, 'best match: no hint');

    await pickSort(page, 'price_asc');
    let rows = await rowsOf(page);
    assert.deepEqual(rows.map((r) => r.price), [...rows.map((r) => r.price)].sort((a, b) => a - b));
    assert.equal(await page.$eval('#sort-hint', (h) => h.textContent.startsWith('Sorted over 12 loaded results — Load more for more')), true);
    await pickSort(page, 'price_desc');
    rows = await rowsOf(page);
    assert.deepEqual(rows.map((r) => r.price), [...rows.map((r) => r.price)].sort((a, b) => b - a));

    await pickSort(page, 'disc_pct');
    rows = await rowsOf(page);
    const withWas = rows.filter((r) => r.was);
    assert.ok(withWas.length >= 4);
    assert.deepEqual(rows.slice(0, withWas.length).map((r) => !!r.was), withWas.map(() => true), 'rows with a before-price first');
    const pct = withWas.map((r) => 1 - r.price / r.was);
    assert.deepEqual([...pct].sort((a, b) => b - a), pct);
    assert.deepEqual(rows.slice(withWas.length).map((r) => r.name), best.filter((b) => !rows.slice(0, withWas.length).some((r) => r.id === b.id)).map((r) => r.name), 'the rest in best-match order');
    await pickSort(page, 'disc_kr');
    rows = await rowsOf(page);
    const kr = rows.filter((r) => r.was).map((r) => r.was - r.price);
    assert.deepEqual([...kr].sort((a, b) => b - a), kr);

    await pickSort(page, 'value');
    rows = await rowsOf(page);
    const scored = rows.filter((r) => r.value);
    assert.deepEqual(scored.map(valueOf), scored.map(valueOf).sort((a, b) => b - a), 'highest points per krone first');
    assert.equal(rows[rows.length - 1].value, '', 'no score last');
    assert.match(await page.$eval('#sort-hint', (h) => h.textContent), /scored as Monitor.*without a score last/);
    // remembered
    await page.reload();
    assert.equal(await sortVal(page), 'value');
  }, { init: MONITORS_SEL });
});

test('Sort: the keyboard-focused row keeps its place while the sort changes and while answers stream in', { skip }, async () => {
  const up = monitorMock({ delays: { power: 10, proshop: 150, elkjop: 300, komplett: 450 } });
  await withPage(up, async (page) => {
    await page.fill('#q', 'skjerm');
    await page.press('#q', 'Enter');
    await page.waitForSelector('#cands-list > li');
    await page.keyboard.press('j');
    await page.keyboard.press('j');
    const info = () => page.evaluate(() => { const li = document.activeElement.closest('#cands-list > li'); return li ? { id: li.dataset.id, index: [...li.parentElement.children].indexOf(li) } : null; });
    await page.keyboard.press('Alt+s'); // price low to high, while rows still arrive
    const at = await info();
    assert.equal(at.index, 1);
    await settled(page);
    await new Promise((r) => setTimeout(r, 700));
    assert.deepEqual(await info(), at, 'same row, same place, after every shop answered');
    await page.keyboard.press('Alt+s');
    assert.deepEqual(await info(), at, 'and after another sort change');
    assert.equal(await sortVal(page), 'price_desc');
  });
});

test('Value: v (or a click on the chip) shows how the points are made up, v again hides them', { skip }, async () => {
  const up = monitorMock();
  await withPage(up, async (page) => {
    await page.fill('#q', 'skjerm');
    await page.press('#q', 'Enter');
    await settled(page);
    await page.keyboard.press('j');
    assert.equal(await page.$('#cands-list .vbreak'), null);
    await page.keyboard.press('v');
    const first = await page.$eval('#cands-list > li[aria-current="true"] .vbreak', (d) => d.textContent);
    assert.match(first, /Resolution.*Refresh rate.*Panel.*Size/s);
    assert.match(first, /Score \d+\.\d\s.{1,3}\d.*kr\s.{1,3}1.000 = \d+\.\d pts per 1.000 kr/);
    assert.equal(await page.evaluate(() => document.querySelectorAll('#cands-list .vbreak').length), 1);
    assert.equal(await page.evaluate(() => document.activeElement.closest('#cands-list > li') !== null), true, 'focus stays on the row');
    await page.keyboard.press('v');
    assert.equal(await page.$('#cands-list .vbreak'), null);
    await page.click('#cands-list > li:nth-child(2) .vchip');
    assert.equal(await page.evaluate(() => document.querySelectorAll('#cands-list .vbreak').length), 1);
    assert.equal(await page.$eval('#rows', () => true).catch(() => false), true);
    assert.equal(await page.$eval('#results', (r) => r.hidden), true, 'the chip does not open the product');
    assert.ok(await page.$eval('#help', (h) => h.textContent.includes('made up')));
  }, { init: MONITORS_SEL });
});

test('Price sort picked before searching is asked of the shops (sort= on every request, also Load more); picked later it is client-side only', { skip }, async () => {
  const up = shopMock({ total: 3 });
  await withPage(up, async (page) => {
    const reqs = [];
    page.on('request', (r) => { if (r.url().includes('/ui/api/search') && new URL(r.url()).searchParams.get('limit') !== '5') reqs.push(new URL(r.url()).searchParams.get('sort')); });
    assert.equal(await page.$eval('#sortbar', (b) => b.offsetParent === null), true, 'the sort bar is not shown before there are results');
    await pickSortBefore(page, 'price_asc');
    await page.fill('#q', 'airfryer');
    await page.press('#q', 'Enter');
    await settled(page);
    assert.deepEqual(reqs, ['price_asc']);
    const lists = () => up.calls.filter((c) => c.kind === 'query' && c.limit !== 5); // not the automatic checks of the rows
    assert.ok(lists().length === 4 && lists().every((c) => c.sort === 'price_asc'));
    const rows = await rowsOf(page);
    const prices1 = rows.map((r) => r.price);
    assert.deepEqual(prices1, [...prices1].sort((a, b) => a - b));
    assert.equal(await page.$eval('#sort-hint', (h) => h.textContent.includes('Search again')), false, 'the shops were asked for cheapest first');
    const n1 = rows.length;
    await page.keyboard.press('l');
    await page.waitForFunction((n) => document.querySelectorAll('#cands-list > li').length > n, n1);
    await settled(page);
    assert.ok(lists().length === 8 && lists().every((c) => c.sort === 'price_asc'), 'Load more asks for the same order');
    assert.ok(reqs.length >= 2 && reqs.every((s) => s === 'price_asc'));
    // another price direction after the search: sorted here, with a hint that a new search asks the shops
    await new Promise((r) => setTimeout(r, 300)); // the automatic checks are done
    const calls2 = up.calls.length;
    await pickSort(page, 'price_desc');
    assert.equal(up.calls.length, calls2);
    assert.match(await page.$eval('#sort-hint', (h) => h.textContent), /Search again to ask the shops for dearest first/);
    const prices = (await rowsOf(page)).map((r) => r.price);
    assert.deepEqual(prices, [...prices].sort((a, b) => b - a));
  });
});

// ---- back from a product ----

function airfryerMock() {
  const up = shopMock({ total: 3 });
  const base = up.call.bind(up);
  up.call = async (slot, name, args) => {
    const P = JSON.parse(/const P = (\{.*\});\n/.exec(args.code)[1]);
    if (P.kind !== 'ean' && P.kind !== 'id') return base(slot, name, args);
    const site = P.sites[0];
    const ld = { name: 'Philips dual basket airfryer 9L', mpn: 'NA352/00', gtin: '8720389032998', offers: [{ price: '990', avail: 'InStock' }] };
    const detail = site === 'power' ? { id: '1', url: 'https://www.power.no/p-1/', api: { title: 'Philips', price: 1099, stock: 4 }, ld } : site === 'proshop' ? { id: '1', url: 'https://www.proshop.no/x/1', ld, dom: {} } : site === 'komplett' ? { id: '1', url: 'https://www.komplett.no/product/1', ld, md: {} } : { id: '1', url: 'https://www.elkjop.no/product/1', ld, dyn: null };
    return { content: [{ type: 'text', text: `### Result\n${JSON.stringify({ v: 1, ms: 1, sites: { [site]: { status: 'ok', ms: 1, detail } } })}\n### Ran Playwright code\n` }] };
  };
  return up;
}
const compareShown = (page) => page.waitForFunction(() => !document.querySelector('#results').hidden && document.querySelectorAll('#rows > li[data-state="ok"]').length === 4);
const listShown = (page) => page.waitForFunction(() => !document.querySelector('#cands').hidden && document.querySelector('#results').hidden);
const active = (page) => page.evaluate(() => { const li = document.activeElement && document.activeElement.closest && document.activeElement.closest('#cands-list > li'); return li ? li.dataset.id : null; });

test('Back from a product restores the list exactly: all rows incl. Load more, focus, scroll, settings; no shop is asked again; forward re-opens', { skip }, async () => {
  const up = airfryerMock();
  await withPage(up, async (page) => {
    const searches = [];
    page.on('request', (r) => { if (r.url().includes('/ui/api/search')) searches.push(r.url()); });
    await pickSortBefore(page, 'price_desc');
    await page.fill('#q', 'airfryer');
    await page.press('#q', 'Enter');
    await settled(page);
    await page.waitForSelector('#cands-list .chkbtn.busy', { state: 'detached' });
    // Finish automatic checks on each page so Back cannot resume queued shop requests.
    const n0 = (await rowsOf(page)).length;
    await page.keyboard.press('l');
    await page.waitForFunction((n) => document.querySelectorAll('#cands-list > li').length > n, n0);
    await settled(page);
    await page.waitForSelector('#cands-list .chkbtn.busy', { state: 'detached' });
    const rowsBefore = await rowsOf(page);
    assert.ok(rowsBefore.length > 12);
    for (let i = 0; i < 9; i++) await page.keyboard.press('j');
    const chosen = await active(page);
    const y = await page.evaluate(() => window.scrollY);
    assert.ok(y > 100, `the list was scrolled (${y})`);
    const searchCount = searches.length;
    const callCount = up.calls.length;
    await page.keyboard.press('Enter');
    await compareShown(page);
    assert.match(await page.evaluate(() => location.hash), /^#\/p\/(\d{13}|[a-z]+%3A\d+)$/);
    assert.match(await page.evaluate(() => location.search), /q=airfryer.*sort=price_desc/);
    assert.equal(await page.$eval('#cands', (c) => c.hidden), true);
    assert.match(await page.$eval('#back', (b) => b.textContent), /Back to results/);

    // the visible button
    await page.click('#back');
    await listShown(page);
    assert.deepEqual(await rowsOf(page), rowsBefore, 'every row, with its value, still there');
    assert.equal(await active(page), chosen, 'keyboard focus is on the row that was opened');
    assert.ok(Math.abs((await page.evaluate(() => window.scrollY)) - y) <= 2, 'same scroll position');
    assert.equal(searches.length, searchCount, 'no new /ui/api/search');
    assert.equal(up.calls.filter((c) => c.kind === 'query').length, callCount, 'no shop was asked again');
    assert.equal(await page.$eval('#q', (q) => q.value), 'airfryer');
    assert.equal(await sortVal(page), 'price_desc');
    assert.equal(await page.evaluate(() => location.hash), '');

    // browser Back / Forward (mouse back button, Alt+Left and the phone gesture are the same history step)
    await page.goForward();
    await compareShown(page);
    assert.match(await page.evaluate(() => location.hash), /^#\/p\//);
    await page.goBack();
    await listShown(page);
    assert.equal(await active(page), chosen);
    assert.equal(searches.length, searchCount);

    // keys: Backspace, then Esc
    await page.keyboard.press('Enter');
    await compareShown(page);
    await page.keyboard.press('Backspace');
    await listShown(page);
    assert.equal(await active(page), chosen);
    await page.keyboard.press('Enter');
    await compareShown(page);
    await page.keyboard.press('Escape');
    await listShown(page);
    assert.equal(await active(page), chosen);
    assert.deepEqual(await rowsOf(page), rowsBefore);
    assert.equal(searches.length, searchCount);
    assert.ok(await page.$eval('#help', (h) => h.textContent.includes('Backspace')));
  }, { viewport: { width: 1000, height: 560 } });
});

test('Backspace in the search box still edits the text; Esc in the box still clears it', { skip }, async () => {
  const up = airfryerMock();
  await withPage(up, async (page) => {
    await page.fill('#q', 'airfryer');
    await page.press('#q', 'Enter');
    await settled(page);
    await page.keyboard.press('j');
    await page.keyboard.press('Enter');
    await compareShown(page);
    await page.focus('#q');
    await page.keyboard.press('Backspace');
    assert.equal(await page.$eval('#q', (q) => q.value), 'airfrye');
    assert.equal(await page.$eval('#results', (r) => r.hidden), false, 'still on the product');
  });
});

test('The address holds the search and the product: a reload or a shared link runs it again', { skip }, async () => {
  const up = airfryerMock();
  await withPage(up, async (page, errors, h) => {
    const searches = [];
    page.on('request', (r) => { if (r.url().includes('/ui/api/search')) searches.push(r.url()); });
    // a list link: query, shop, category, sort
    await page.goto(`${h.url}?q=airfryer&shop=komplett&sort=price_asc&cat=air-fryers`);
    await settled(page);
    assert.equal(await page.$eval('#q', (q) => q.value), 'airfryer');
    assert.equal(await page.$eval('#shop', (s) => s.value), 'komplett');
    assert.equal(await sortVal(page), 'price_asc');
    assert.match(await page.$eval('#cat-count', (c) => c.textContent), /Air fryers/);
    const calls = up.calls.filter((c) => c.kind === 'query');
    assert.ok(calls.length >= 1 && calls.every((c) => c.sites[0] === 'komplett' && c.sort === 'price_asc'));
    // choose a row, reload on the product link: the compare comes back, and Back re-runs the list from the address
    await page.keyboard.press('j');
    await page.keyboard.press('Enter');
    await compareShown(page);
    const url = page.url();
    assert.match(url, /\?q=airfryer&shop=komplett&cat=air-fryers&sort=price_asc#\/p\//);
    const before = searches.length;
    await page.reload();
    await page.waitForFunction(() => !document.querySelector('#results').hidden);
    assert.equal(await page.$eval('#cands', (c) => c.hidden), true);
    await page.click('#back');
    await listShown(page);
    assert.ok(searches.length > before, 'no list in memory after a reload: the search ran again');
    assert.equal(await page.$eval('#q', (q) => q.value), 'airfryer');
    assert.equal(await page.$eval('#shop', (s) => s.value), 'komplett');
    // a product link without a list: Back goes to the start page
    await page.goto(`${h.url}#/p/8720389032998`);
    await page.waitForFunction(() => !document.querySelector('#results').hidden);
    assert.match(await page.$eval('#back', (b) => b.textContent), /^← Back\s/);
    await page.keyboard.press('Backspace');
    await page.waitForFunction(() => document.querySelector('#results').hidden && document.querySelector('#cands').hidden);
    assert.equal(await page.evaluate(() => location.hash + location.search), '');
  });
});

test('Back and sort at phone width: no horizontal scroll with the value chip, the specs line and an open breakdown', { skip }, async () => {
  const up = monitorMock();
  await withPage(up, async (page) => {
    await page.fill('#q', 'skjerm');
    await page.press('#q', 'Enter');
    await settled(page);
    await pickSort(page, 'value');
    await page.keyboard.press('j');
    await page.keyboard.press('v');
    const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.ok(over <= 0, `overflow ${over}`);
  }, { viewport: { width: 390, height: 800 }, init: MONITORS_SEL });
});

// ---- the sort group and the visible twin of every shortcut ----
const CLIP = () => { window.__copied = []; Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (t) => { window.__copied.push(t); } }, configurable: true }); };
const copied = (page) => page.evaluate(() => window.__copied.slice());

test('Sort group: every button sorts, the URL follows, the checked one is marked with text, Back keeps it', { skip }, async () => {
  const up = airfryerMock();
  await withPage(up, async (page) => {
    assert.equal(await page.$eval('#sort', (g) => g.getAttribute('role')), 'radiogroup');
    assert.deepEqual(await page.$$eval('#sort button', (b) => b.map((x) => x.textContent)), ['Best match', 'Price ↑', 'Price ↓', 'Discount %', 'Discount kr', 'Value']);
    await page.fill('#q', 'airfryer');
    await page.press('#q', 'Enter');
    await settled(page);
    for (const id of ['price_asc', 'price_desc', 'disc_pct', 'disc_kr', 'best']) {
      await pickSort(page, id);
      assert.equal(await sortVal(page), id);
      assert.equal(await page.$$eval('#sort [aria-checked="true"]', (b) => b.length), 1, 'exactly one is checked');
      assert.equal(await page.evaluate(() => new URLSearchParams(location.search).get('sort')) || 'best', id);
      assert.equal(await page.$eval('#sort [aria-checked="true"]', (b) => getComputedStyle(b, '::before').content), '"✓ "', 'a check mark, not colour alone');
    }
    await pickSort(page, 'price_asc');
    const asc = await rowsOf(page);
    assert.deepEqual(asc.map((r) => r.price), [...asc.map((r) => r.price)].sort((a, b) => a - b));
    await pickSort(page, 'price_desc');
    const desc = await rowsOf(page);
    assert.deepEqual(desc.map((r) => r.price), [...desc.map((r) => r.price)].sort((a, b) => b - a));
    // Back from a product keeps it; the choice is also what the next search uses
    await page.keyboard.press('j');
    await page.keyboard.press('Enter');
    await compareShown(page);
    await page.click('#back');
    await listShown(page);
    assert.equal(await sortVal(page), 'price_desc');
    await page.reload();
    assert.equal(await sortVal(page), 'price_desc');
  });
});

test('Sort group: arrow keys move the choice like a radio group and skip a disabled Value; Value says why when clicked', { skip }, async () => {
  const up = airfryerMock();
  await withPage(up, async (page) => {
    await page.fill('#q', 'airfryer');
    await page.press('#q', 'Enter');
    await settled(page);
    assert.equal(await page.$eval('#sort [data-sort="value"]', (b) => b.getAttribute('aria-disabled')), 'true');
    assert.ok((await page.$eval('#sort [data-sort="value"]', (b) => b.title)).length > 20, 'tooltip gives the reason');
    await page.click('#sort [data-sort="value"]', { force: true });
    assert.equal(await sortVal(page), 'best', 'a disabled Value does not select');
    assert.match(await page.$eval('#sort-why', (w) => (w.hidden ? '' : w.textContent)), /Value sort is off: .+/);
    await page.focus('#sort [aria-checked="true"]');
    await page.keyboard.press('ArrowRight');
    assert.equal(await sortVal(page), 'price_asc');
    assert.equal(await page.evaluate(() => document.activeElement.dataset.sort), 'price_asc', 'focus moves with the choice');
    await page.keyboard.press('ArrowDown');
    assert.equal(await sortVal(page), 'price_desc');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowUp');
    assert.equal(await sortVal(page), 'best');
    await page.keyboard.press('ArrowLeft'); // wraps to the last one that is on
    assert.equal(await sortVal(page), 'disc_kr');
    await page.keyboard.press('Home');
    assert.equal(await sortVal(page), 'best');
    await page.keyboard.press('End');
    assert.equal(await sortVal(page), 'disc_kr');
    assert.equal(await page.$$eval('#sort button[tabindex="0"]', (b) => b.length), 1, 'roving tab stop');
    await page.keyboard.press('Alt+s'); // the shortcut still cycles
    assert.equal(await sortVal(page), 'best');
  });
});

test('Sort group with a scorable category: Value is a normal choice', { skip }, async () => {
  const up = monitorMock();
  await withPage(up, async (page) => {
    await page.waitForFunction(() => document.querySelector('#cat-count').textContent.includes('Monitors'));
    assert.equal(await page.$eval('#sort [data-sort="value"]', (b) => b.getAttribute('aria-disabled')), 'false');
    await page.fill('#q', 'monitor');
    await page.press('#q', 'Enter');
    await settled(page);
    await page.focus('#sort [aria-checked="true"]');
    await page.keyboard.press('End');
    assert.equal(await sortVal(page), 'value');
  }, { init: MONITORS_SEL });
});

test('Product table: Price and Discount headings sort the shops, a second click flips, Shop restores; row Copy buttons copy the price', { skip }, async () => {
  const up = airfryerMock();
  await withPage(up, async (page) => {
    await page.fill('#q', '8720389032998');
    await page.press('#q', 'Enter');
    await compareShown(page);
    const order = () => page.$$eval('#rows > li', (l) => l.map((x) => x.dataset.site));
    assert.deepEqual(await order(), ['elkjop', 'komplett', 'proshop', 'power']);
    await page.click('#thead [data-rs="price"]');
    assert.deepEqual(await order(), ['elkjop', 'komplett', 'proshop', 'power'], 'ascending: the three at 990 first (stable), then power');
    await page.click('#thead [data-rs="price"]');
    assert.equal((await order())[0], 'power', 'descending: power first');
    assert.equal(await page.$eval('#thead [data-rs="price"]', (b) => b.getAttribute('aria-pressed')), 'true');
    await page.click('#thead [data-rs="pct"]');
    assert.equal(await page.$eval('#thead [data-rs="pct"]', (b) => b.getAttribute('aria-pressed')), 'true');
    await page.click('#thead [data-rs="shop"]');
    assert.deepEqual(await order(), ['elkjop', 'komplett', 'proshop', 'power']);
    // Copy price: same text as the c key on that row
    await page.click('#rows > li[data-site="power"] .copy-price');
    assert.deepEqual(await copied(page), ['1099']);
    assert.match(await page.$eval('#rows > li[data-site="power"] .copy-price', (b) => b.title + b.getAttribute('aria-label')), /\(c\)/);
    await page.focus('#rows > li[data-site="komplett"]');
    await page.keyboard.press('c');
    assert.deepEqual(await copied(page), ['1099', '990']);
    // Copy code and model: buttons = e and m
    await page.click('#copy-code');
    await page.click('#copy-model');
    const c = await copied(page);
    assert.equal(c[2], await page.$eval('#code-val', (v) => v.textContent));
    assert.equal(c[3], 'NA352/00');
    assert.match(await page.$eval('#copy-code', (b) => b.title), /\(e\)/);
    assert.match(await page.$eval('#copy-model', (b) => b.title), /\(m\)/);
  }, { init: CLIP });
});

test('History button lists recent searches and runs one (the twin of the up arrow); the Shortcuts button opens help; Load more has a button', { skip }, async () => {
  const up = airfryerMock();
  await withPage(up, async (page) => {
    assert.equal(await page.$eval('#hist-btn', (b) => b.disabled), true, 'nothing to show yet');
    await page.fill('#q', 'airfryer');
    await page.press('#q', 'Enter');
    await settled(page);
    assert.equal(await page.$eval('#hist-btn', (b) => b.disabled), false, 'enabled right after the first search');
    await page.fill('#q', 'philips');
    await page.press('#q', 'Enter');
    await settled(page);
    assert.equal(await page.$eval('#hist-btn', (b) => b.disabled), false);
    await page.click('#hist-btn');
    assert.deepEqual(await page.$$eval('#hist-pop button', (b) => b.map((x) => x.textContent)), ['philips', 'airfryer']);
    assert.equal(await page.$eval('#hist-btn', (b) => b.getAttribute('aria-expanded')), 'true');
    await page.keyboard.press('Escape');
    assert.equal(await page.$eval('#hist-pop', (p) => p.hidden), true);
    assert.equal(await page.$eval('#q', (q) => q.value), 'philips', 'Esc only closed the list');
    await page.click('#hist-btn');
    await page.click('#hist-pop button:has-text("airfryer")');
    await settled(page);
    assert.equal(await page.$eval('#q', (q) => q.value), 'airfryer');
    assert.equal(await page.evaluate(() => new URLSearchParams(location.search).get('q')), 'airfryer');
    await page.click('#help-btn');
    assert.equal(await page.$eval('#help', (h) => h.hidden), false);
    await page.click('#help-close');
    assert.ok(await page.$eval('#more', (b) => /\(l\)/.test(b.title)));
    for (const [sel, key] of [['#shop', 'Alt'], ['#ctype', 'Alt\\+T'], ['#pj', 'Alt\\+P'], ['#sort', 'Alt\\+S']]) assert.match(await page.$eval(sel, (e) => e.title), new RegExp(key));
    assert.match(await page.$eval('#help', (h) => h.textContent), /Nothing here is keyboard only/);
  });
});

test('Phone width: the sort group wraps without sideways scroll in both views, light and dark', { skip }, async () => {
  const up = airfryerMock();
  for (const scheme of ['light', 'dark']) {
    await withPage(up, async (page) => {
      await page.emulateMedia({ colorScheme: scheme });
      const noScroll = () => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
      assert.ok(await noScroll(), 'start page');
      await page.fill('#q', 'airfryer');
      await page.press('#q', 'Enter');
      await settled(page);
      assert.ok(await noScroll(), 'list');
      await page.keyboard.press('j');
      await page.keyboard.press('Enter');
      await compareShown(page);
      assert.ok(await noScroll(), 'compare');
    }, { viewport: { width: 390, height: 800 } });
  }
});
