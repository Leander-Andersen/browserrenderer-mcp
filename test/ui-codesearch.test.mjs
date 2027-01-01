// The page in a real browser: a model-code or EAN search shows the requested product, the rest of what the shops returned waits behind a button.
// The search answer is the captured live data of test/fixtures/code-search.mjs. Needs playwright-core and a Chromium; skipped without.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { createUi } from '../gateway/ui.mjs';
import { shopMock } from './helpers/shop-mock.mjs';
import { ndjson, QUERY } from './fixtures/code-search.mjs';

let chromium = null;
let exe = process.env.BRMCP_TEST_CHROMIUM || '';
try {
  chromium = createRequire(import.meta.url)('playwright-core').chromium;
  if (!exe) exe = chromium.executablePath();
  if (!exe || !fs.existsSync(exe)) chromium = null;
} catch { chromium = null; }
const skip = chromium ? false : 'playwright-core or Chromium not available';

async function withPage(fn, opts = {}) {
  const ui = createUi({ ui: { enabled: true, authOff: true }, upstream: shopMock(), log: () => {} });
  const srv = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (ui.owns(url.pathname)) ui.handle(req, res, url).catch(() => res.end()); else { res.writeHead(404); res.end(); }
  });
  srv.listen(0, '127.0.0.1');
  await once(srv, 'listening');
  const browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--no-sandbox'] });
  try {
    const page = await (await browser.newContext({ viewport: opts.viewport || { width: 1200, height: 1000 } })).newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    // the list search (not the 5-hit model lookups of Check other shops) answers with the captured data
    await page.route('**/ui/api/search?**', (r) => {
      const u = new URL(r.request().url());
      if (u.searchParams.get('limit') === '5') return r.fallback();
      return r.fulfill({ contentType: 'application/x-ndjson', body: ndjson() });
    });
    await page.goto(`http://127.0.0.1:${srv.address().port}/`);
    await fn(page, errors);
    assert.deepEqual(errors, [], 'no page errors or console errors');
  } finally { await browser.close(); srv.closeAllConnections(); srv.close(); }
}
const settled = (page) => page.waitForFunction(() => document.querySelector('#more-label') && document.querySelector('#more-label').textContent !== 'Searching' && !document.querySelector('#cands').hidden && document.querySelectorAll('#cands-list > li').length > 0 && ![...document.querySelectorAll('#cands-status .chip-state')].some((s) => /searching/.test(s.textContent)));
const search = async (page, text) => { await page.fill('#q', text); await page.press('#q', 'Enter'); await settled(page); };
const rowsOf = (page) => page.$$eval('#cands-list > li', (lis) => lis.map((li) => ({
  name: li.querySelector('.name').textContent,
  chips: [...li.querySelectorAll('.cand > .shopchips .shopchip')].map((c) => c.querySelector('.chip-name').textContent + (c.querySelector('.chip-variant') ? ` [${c.querySelector('.chip-variant').textContent}|${c.querySelector('.chip-variant').title}]` : '')),
})));
const vis = (page, sel) => page.$eval(sel, (e) => !e.hidden && getComputedStyle(e).display !== 'none');

test('code search: only the requested product, variants labelled, the rest behind a button', { skip }, async () => {
  await withPage(async (page) => {
    await search(page, QUERY);
    const rows = await rowsOf(page);
    assert.ok(rows.length >= 1 && rows.length <= 2, JSON.stringify(rows));
    assert.ok(rows.every((r) => /48/.test(r.name) || r.chips.length), JSON.stringify(rows));
    assert.ok(!rows.some((r) => /55|65|77|83|C64|QNED/.test(r.name)), JSON.stringify(rows));
    assert.equal(await page.textContent('#exact-line'), `Showing the exact match for ${QUERY}.`);
    const chips = rows.flatMap((r) => r.chips);
    assert.deepEqual(chips.map((c) => c.split(' ')[0]).sort(), ['Elkjøp', 'Komplett', 'Power', 'Proshop']);
    const variant = chips.filter((c) => c.includes('['));
    assert.equal(variant.length, 1, JSON.stringify(chips));
    assert.match(variant[0], /^Proshop \[variant code OLED48B68LA\.AEUD\|Same series and size, different model code \(can differ in stand, colour or market\)\]$/);
    // exact-code offers first
    assert.ok(!rows[0].chips.some((c) => c.includes('[')) || rows.length === 1);
    assert.equal(await vis(page, '#more'), false, 'Load more hidden');
    const btn = page.locator('#others');
    assert.equal(await btn.evaluate((e) => e.tagName), 'BUTTON');
    const text = await btn.textContent();
    const n = Number(/Show (\d+) other products the shops returned/.exec(text)[1]);
    // komplett 7 others + elkjop 7 distinct others (the two duplicates dropped); two of these (65" B6E, 55" B6E ...) are the same in both shops
    assert.equal(n, 8, text);
    await btn.focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction((c) => document.querySelectorAll('#cands-list > li').length > c, rows.length);
    assert.equal(await vis(page, '#others'), false);
    assert.equal(await vis(page, '#more'), true, 'Load more back');
    const all = await rowsOf(page);
    assert.deepEqual(all.slice(0, rows.length), rows, 'the exact rows stay first');
    assert.ok(all.length > rows.length);
    assert.match(await page.textContent('#exact-line'), /then the other products/);
  });
});

test('code search: duplicates of one shop are listed once', { skip }, async () => {
  await withPage(async (page) => {
    await search(page, QUERY);
    await page.click('#grp'); // every size its own row
    await page.click('#others');
    await page.waitForFunction(() => document.querySelectorAll('#cands-list > li').length > 3);
    const rows = await rowsOf(page);
    const elk77 = rows.filter((r) => /77/.test(r.name)).flatMap((r) => r.chips).filter((c) => /Elkjøp/.test(c));
    const elk83 = rows.filter((r) => /83/.test(r.name)).flatMap((r) => r.chips).filter((c) => /Elkjøp/.test(c));
    assert.equal(elk77.length, 1);
    assert.equal(elk83.length, 1);
  });
});

test('a text search is unchanged: every row, no exact line, no button, Load more', { skip }, async () => {
  await withPage(async (page) => {
    await search(page, 'lg oled 48');
    await page.click('#grp');
    assert.equal(await vis(page, '#exact-line'), false);
    assert.equal(await vis(page, '#others'), false);
    assert.equal(await vis(page, '#more'), true);
    const rows = await rowsOf(page);
    assert.ok(rows.some((r) => /77/.test(r.name)) && rows.some((r) => /C64/.test(r.name)), JSON.stringify(rows.map((r) => r.name)));
  });
});

test('a code that no shop returned as such shows everything as before', { skip }, async () => {
  await withPage(async (page) => {
    await search(page, 'OLED99Z9XLA');
    assert.equal(await vis(page, '#exact-line'), false);
    assert.equal(await vis(page, '#others'), false);
    assert.ok((await rowsOf(page)).length > 3);
  });
});
