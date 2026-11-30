// The page in a real browser: the sizes of one TV series folded into one row. Needs playwright-core and a Chromium; skipped without.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { createUi } from '../gateway/ui.mjs';
import { tvMock } from './helpers/tv-mock.mjs';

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
    const page = await (await browser.newContext({ viewport: opts.viewport || { width: 1200, height: 900 }, colorScheme: opts.scheme || 'light' })).newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    await page.goto(h.url + (opts.path || ''));
    await fn(page, errors, h);
    assert.deepEqual(errors, [], 'no page errors or console errors');
  } finally { await browser.close(); h.close(); }
}
const settled = (page) => page.waitForFunction(() => document.querySelector('#more') && document.querySelector('#more-label').textContent !== 'Searching' && document.querySelectorAll('#cands-list > li').length > 0);
const search = async (page, text = 'tv') => { await page.fill('#q', text); await page.press('#q', 'Enter'); await settled(page); };
const num = (t) => Number(String(t).replace(/[^\d]/g, ''));
const rowsOf = (page) => page.$$eval('#cands-list > li', (lis) => lis.map((li) => ({
  lk: li.dataset.lk, id: li.dataset.id, name: li.querySelector('.name').textContent,
  price: Number(li.querySelector('.price .now').textContent.replace(/[^\d]/g, '')),
  chips: [...li.querySelectorAll('.cand > .shopchips .shopchip')].map((c) => c.textContent),
  from: (li.querySelector('.price .from') || {}).textContent || '',
  sizes: [...li.querySelectorAll('.szchip')].map((b) => Number(b.dataset.size)),
  sel: Number((li.querySelector('.szchip[aria-pressed="true"]') || { dataset: {} }).dataset.size) || null,
  subs: li.querySelectorAll('.subrow').length,
  expanded: (li.querySelector('.szmore') || { getAttribute: () => null }).getAttribute('aria-expanded'),
})));
const row = async (page, re) => (await rowsOf(page)).find((r) => re.test(r.name));
const opened = (page) => page.waitForFunction(() => document.querySelector('#cands').hidden && /^#\/p\//.test(location.hash));
const noScrollX = (page) => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);

test('Series: rows of one model fold into one row with a size chip per size; 55" is the default, else the nearest size', { skip }, async () => {
  await withPage(tvMock(), async (page) => {
    await search(page);
    const rows = await rowsOf(page);
    assert.deepEqual(rows.map((r) => r.name), ['Samsung S95F OLED (2025)', 'LG C5 OLED (2025)', 'Samsung HW-Q990F 11.1.4 soundbar', 'Samsung Q7F QLED (2025)', 'Sony BRAVIA 7 65" Mini LED K-65XR80']);
    const s95 = rows[0];
    assert.deepEqual([s95.sizes, s95.sel, s95.price, s95.from], [[55, 65, 77], 55, 19500, 'Lowest at Komplett']);
    assert.equal(s95.chips.length, 2, 'both shops of the 55" row');
    assert.deepEqual([rows[1].sizes, rows[1].sel, rows[1].price], [[48, 65, 77], 48, 11000], 'no 55": the nearest is 48');
    assert.deepEqual([rows[3].sizes, rows[3].sel, rows[3].price], [[65, 75], 65, 8000], '65 is nearer to 55 than 75');
    assert.equal(rows[2].sizes.length, 0, 'the soundbar is a plain row');
    assert.equal(rows[4].sizes.length, 0, 'a lone size is a plain row');
    assert.match(await page.$eval('#cands-list > li:first-child .szchip[data-size="77"]', (b) => b.title), /77": from 50\s000\skr at Power/);
    assert.ok(await noScrollX(page));
  });
});

test('Series: a size chip switches price, chips and Lowest at; arrow keys step the size; the price sort follows the chosen size', { skip }, async () => {
  await withPage(tvMock(), async (page) => {
    await search(page);
    await page.click('#cands-list > li:first-child .szchip[data-size="65"]');
    let s = await row(page, /S95F/);
    assert.deepEqual([s.sel, s.price, s.from, s.chips.length], [65, 30000, 'Lowest at Power', 2]);
    assert.equal(await page.evaluate(() => document.activeElement.dataset.size), '65', 'the focus stays on the chip');
    await page.keyboard.press('ArrowRight');
    s = await row(page, /S95F/);
    assert.deepEqual([s.sel, s.price], [77, 50000]);
    assert.equal(s.chips.length, 1);
    await page.keyboard.press('ArrowRight');
    assert.equal((await row(page, /S95F/)).sel, 77, 'the largest size stays');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowLeft');
    assert.deepEqual([(await row(page, /S95F/)).sel, (await row(page, /S95F/)).price], [55, 19500]);

    await page.click('#sort [data-sort="price_asc"]');
    assert.deepEqual((await rowsOf(page)).map((r) => r.price), [8000, 9000, 11000, 19500, 25000], 'sorted by the selected sizes');
    await page.click('#cands-list > li:nth-child(4) .szchip[data-size="77"]');
    await page.click('#sort [data-sort="price_asc"]'); // the row with the focus keeps its place until the sort is asked again
    assert.deepEqual((await rowsOf(page)).map((r) => r.price), [8000, 9000, 11000, 25000, 50000], 'a bigger size moves the series down');
    await page.click('#sort [data-sort="price_desc"]');
    assert.deepEqual((await rowsOf(page)).map((r) => r.price), [50000, 25000, 11000, 9000, 8000]);
  });
});

test('Series: Sizes expands every size as a row (button or Space), a sub-row opens that size, Back restores size and expansion', { skip }, async () => {
  await withPage(tvMock(), async (page) => {
    await search(page);
    assert.equal((await rowsOf(page))[0].subs, 0);
    await page.click('#cands-list > li:first-child .szmore');
    let s = (await rowsOf(page))[0];
    assert.deepEqual([s.expanded, s.subs], ['true', 3]);
    assert.deepEqual(await page.$$eval('#cands-list > li:first-child .subrow .ss', (n) => n.map((x) => x.textContent)), ['55"', '65"', '77"']);
    assert.equal(await page.$eval('#cands-list > li:first-child .subrow.on .ss', (n) => n.textContent), '55"');
    await page.click('#cands-list > li:first-child .szmore');
    assert.equal((await rowsOf(page))[0].subs, 0, 'collapsed');
    // Space on the focused row
    await page.focus('#cands-list > li:first-child');
    await page.keyboard.press('Space');
    assert.equal((await rowsOf(page))[0].subs, 3);
    // open the 65" sub-row: the product of that size
    await page.click('#cands-list > li:first-child .subs li:nth-child(2) .subrow');
    await opened(page);
    const hash65 = await page.evaluate(() => location.hash);
    assert.match(hash65, /^#\/p\/\d{13}$/);
    assert.equal(await page.evaluate(() => document.querySelector('#cands').hidden), true);
    await page.click('#back');
    await page.waitForFunction(() => !document.querySelector('#cands').hidden);
    s = (await rowsOf(page))[0];
    assert.deepEqual([s.sel, s.price, s.expanded, s.subs], [65, 30000, 'true', 3], 'the opened size is selected and the row is still open');
    // Enter on the series row opens the selected size
    await page.focus('#cands-list > li:first-child');
    await page.keyboard.press('Enter');
    await opened(page);
    assert.equal(await page.evaluate(() => location.hash), hash65);
    await page.goBack();
    await page.waitForFunction(() => !document.querySelector('#cands').hidden);
    // a different size gives a different product
    await page.click('#cands-list > li:first-child .szchip[data-size="55"]');
    await page.click('#cands-list > li:first-child .name');
    await opened(page);
    assert.notEqual(await page.evaluate(() => location.hash), hash65);
  });
});

test('Series: Group sizes off shows the flat list, the address and the next visit remember it; on folds again', { skip }, async () => {
  await withPage(tvMock(), async (page, errors, h) => {
    await search(page);
    assert.equal(await page.$eval('#grp', (b) => b.getAttribute('aria-pressed')), 'true');
    assert.ok(!(await page.evaluate(() => location.search)).includes('grp'));
    await page.click('#grp');
    const flat = await rowsOf(page);
    assert.equal(flat.length, 10, 'every product of the window is a row');
    assert.ok(flat.every((r) => r.sizes.length === 0));
    assert.match(await page.evaluate(() => location.search), /grp=0/);
    assert.equal(await page.$eval('#grp', (b) => b.textContent), 'Group sizes: off');
    // reload on that address
    await page.reload();
    await settled(page);
    assert.equal((await rowsOf(page)).length, 10);
    assert.equal(await page.$eval('#grp', (b) => b.getAttribute('aria-pressed')), 'false');
    await page.click('#grp');
    assert.equal((await rowsOf(page)).length, 5);
    assert.ok(!(await page.evaluate(() => location.search)).includes('grp'));
    // the choice is the default of the next search
    await page.click('#grp');
    await page.goto(h.url);
    await search(page);
    assert.equal((await rowsOf(page)).length, 10);
    assert.match(await page.evaluate(() => location.search), /grp=0/);
    assert.match(await page.$eval('#help', (e) => e.textContent), /Group sizes/);
  });
});

test('Series: Load more adds a new size to the series that is already there; the chosen size stays', { skip }, async () => {
  await withPage(tvMock(), async (page) => {
    await search(page);
    await page.click('#cands-list > li:first-child .szchip[data-size="65"]');
    await page.click('#more');
    await page.waitForFunction(() => document.querySelectorAll('#cands-list > li:first-child .szchip').length === 4);
    const s = (await rowsOf(page))[0];
    assert.deepEqual([s.sizes, s.sel, s.price], [[55, 65, 77, 83], 65, 30000]);
    assert.equal((await rowsOf(page)).length, 5);
  });
});

test('Series at phone width: no horizontal scroll with the chips, the expanded sizes and the price sort', { skip }, async () => {
  for (const scheme of ['light', 'dark']) {
    await withPage(tvMock(), async (page) => {
      await search(page);
      assert.ok(await noScrollX(page));
      await page.click('#cands-list > li:first-child .szmore');
      await page.click('#cands-list > li:nth-child(2) .szmore');
      assert.ok(await noScrollX(page), 'expanded');
      await page.click('#more');
      await page.waitForFunction(() => document.querySelectorAll('#cands-list > li:first-child .szchip').length === 4);
      assert.ok(await noScrollX(page), 'four sizes');
      assert.ok(await page.$$eval('.szchip, .szmore, .subrow', (bs) => bs.every((b) => b.getBoundingClientRect().height >= 34)), 'tap targets');
    }, { viewport: { width: 390, height: 844 }, scheme });
  }
});
