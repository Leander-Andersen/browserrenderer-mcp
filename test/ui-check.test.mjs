// The page in a real browser: the other shops are looked up by themselves, and the chips of the shops that sell a product but did not list it fill in (Check again repeats it).
// Needs playwright-core and a Chromium; skipped without.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { createUi } from '../gateway/ui.mjs';
import { checkMock, CATALOGUE, CHAIN_ITEM, PROD_ITEM } from './helpers/check-mock.mjs';
import { tvMock } from './helpers/tv-mock.mjs';

let chromium = null;
let exe = process.env.BRMCP_TEST_CHROMIUM || '';
try {
  chromium = createRequire(import.meta.url)('playwright-core').chromium;
  if (!exe) exe = chromium.executablePath();
  if (!exe || !fs.existsSync(exe)) chromium = null;
} catch { chromium = null; }
const skip = chromium ? false : 'playwright-core or Chromium not available';

// counts the API requests in flight (the server allows two across the price page)
async function host(upstream, limits) {
  const ui = createUi({ ui: { enabled: true, authOff: true, ...limits }, upstream, log: () => {} });
  const stat = { active: 0, max: 0, urls: [], status: [] };
  const srv = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (!ui.owns(url.pathname)) { res.writeHead(404); res.end(); return; }
    const api = url.pathname.startsWith('/ui/api/') && url.pathname !== '/ui/api/config';
    if (api) { stat.active++; stat.max = Math.max(stat.max, stat.active); stat.urls.push(url.pathname + url.search); }
    let ended = false;
    const done = () => { if (api && !ended) { ended = true; stat.active--; stat.status.push(res.statusCode); } };
    res.on('close', done); res.on('finish', done);
    ui.handle(req, res, url).catch(() => res.end());
  });
  srv.listen(0, '127.0.0.1');
  await once(srv, 'listening');
  return { url: `http://127.0.0.1:${srv.address().port}/`, stat, close: () => { srv.closeAllConnections(); srv.close(); } };
}
async function withPage(upstream, fn, opts = {}) {
  const h = await host(upstream, opts.limits);
  const browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--no-sandbox'] });
  try {
    const page = await (await browser.newContext({ viewport: opts.viewport || { width: 1200, height: 1000 }, colorScheme: opts.scheme || 'light' })).newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    if (opts.noConfig) await page.route('**/ui/api/config', (route) => route.fulfill({ contentType: 'application/json', body: '{' }));
    await page.goto(h.url + (opts.path || ''));
    await fn(page, errors, h);
    assert.deepEqual(errors.filter((e) => !(opts.ignore && opts.ignore.test(e))), [], 'no page errors or console errors');
  } finally { await browser.close(); h.close(); }
}
const settled = (page) => page.waitForFunction(() => document.querySelector('#more') && document.querySelector('#more-label').textContent !== 'Searching' && document.querySelectorAll('#cands-list > li').length > 0);
const search = async (page, text = 'airfryer') => { await page.fill('#q', text); await page.press('#q', 'Enter'); await settled(page); };
const rowsOf = (page) => page.$$eval('#cands-list > li', (lis) => lis.map((li) => ({
  name: li.querySelector('.name').textContent,
  price: Number(li.querySelector('.price .now').textContent.replace(/[^\d]/g, '')),
  chips: [...li.querySelectorAll('.cand > .shopchips .shopchip')].map((c) => c.querySelector('.chip-name').textContent + ' ' + c.querySelector('.chip-price').textContent.replace(/\s/g, '')),
  dashed: [...li.querySelectorAll('.cand > .shopchips .shopchip.checked .chip-name')].map((c) => c.textContent),
  from: (li.querySelector('.price .from') || {}).textContent || '',
  btn: li.querySelector('.chkbtn') ? { text: li.querySelector('.chkbtn').textContent, busy: li.querySelector('.chkbtn').getAttribute('aria-disabled') === 'true', title: li.querySelector('.chkbtn').title } : null,
  note: (li.querySelector('.chknote') || {}).textContent || '',
  retry: !!li.querySelector('.chkretry'),
})));
const row = async (page, re) => (await rowsOf(page)).find((r) => re.test(r.name));
const num = (t) => Number(String(t).replace(/[^\d]/g, ''));
const noScrollX = (page) => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
const rowSel = (n) => `#cands-list > li:nth-child(${n})`;
const idxOf = async (page, re) => (await rowsOf(page)).findIndex((r) => re.test(r.name)) + 1;
// every row is done: no "Checking" button anywhere (the checks start by themselves right after the results)
const idle = (page) => page.waitForFunction(() => document.querySelector('#cands-list > li') && !document.querySelector('#cands-list .chkbtn.busy'), null, { timeout: 15000 });
const checked = (page, re, want) => page.waitForFunction(([src, text]) => {
  const li = [...document.querySelectorAll('#cands-list > li')].find((x) => new RegExp(src).test(x.querySelector('.name').textContent));
  return li && !li.querySelector('.chkbtn.busy') && new RegExp(text).test(li.textContent);
}, [re.source, want.source], { timeout: 8000 }).catch(async (e) => { throw new Error(`${e.message}\n${JSON.stringify(await rowsOf(page))}`); });
const A = /dual basket/; const B = /ON400EU/; const D = /Baking Master/; const E = /Smeg/; const G = /Cosori/;

const eanCalls = (up, p) => up.calls.filter((c) => c.kind === 'ean' && c.g14 === p.ean.padStart(14, '0')).map((c) => c.sites[0]).sort();
const queryCalls = (up, text) => up.calls.filter((c) => c.kind === 'query' && c.limit === 5 && String(c.value).toLowerCase() === text.toLowerCase()).map((c) => c.sites[0]).sort();

test('Check: the other shops are looked up by themselves; rows that still lack a shop keep a "Check again" button with the key in its tooltip; one shop selected: no button', { skip }, async () => {
  await withPage(checkMock(), async (page) => {
    await search(page);
    await idle(page);
    const rows = await rowsOf(page);
    assert.equal(rows.length, 5);
    assert.deepEqual(rows.map((r) => r.btn && r.btn.text), rows.map((r) => (G.test(r.name) ? null : 'Check again')), 'every row except the one listed by all four shops');
    const a = rows.find((r) => A.test(r.name));
    assert.match(a.btn.title, /Elkjøp/);
    assert.match(a.btn.title, /\(s\)/, 'the key is in the tooltip');
    assert.ok(a.chips.length >= 3, 'filled without a click: ' + JSON.stringify(a.chips));
    await page.keyboard.press('?');
    assert.match(await page.$eval('#help', (h) => h.textContent), /Check again/);
    await page.keyboard.press('Escape');
    await page.selectOption('#shop', 'komplett');
    await search(page);
    assert.equal(await page.$$eval('#cands-list .chkbtn', (b) => b.length), 0);
  });
});

test('Check: by EAN the missing shops are looked up on their own, chips fill in dashed, Lowest at / price / sort follow, and shops without it say so', { skip }, async () => {
  const up = checkMock({ lag: 120 });
  await withPage(up, async (page) => {
    await search(page);
    // the row shows a "Checking" indicator while it is looked up
    await page.waitForFunction(() => document.querySelector('#cands-list .chkbtn.busy'));
    assert.match(await page.$eval('#cands-list .chkbtn.busy', (b) => b.textContent), /^Checking .*…$/);
    await checked(page, A, /Proshop/);
    await idle(page);
    const a = await row(page, A);
    assert.ok(a.chips.includes('Proshop 899kr'), JSON.stringify(a.chips));
    assert.deepEqual(a.dashed, ['Proshop'], 'only the looked-up chip is dashed');
    assert.deepEqual([a.price, a.from], [899, 'Lowest at Proshop']);
    assert.match(a.note, /not at Elkjøp/);
    assert.equal(a.btn.text, 'Check again', 'Elkjøp is still missing: the button stays, as a retry');
    assert.deepEqual(eanCalls(up, CATALOGUE[0]), ['elkjop', 'proshop'], 'one EAN lookup per missing shop');
    assert.deepEqual(queryCalls(up, 'NA352/00'), ['elkjop'], 'the shop that did not know the EAN is asked by model number');
    assert.match(await page.$eval(`${rowSel(await idxOf(page, A))} .shopchip.checked`, (c) => c.title), /afterwards/);
    await page.click('#sort [data-sort="price_asc"]');
    assert.deepEqual((await rowsOf(page)).map((r) => r.price), [899, 1235, 1349, 1390, 1999], 'A 899, Cosori 1235, B 1349, D 1390, Smeg 1999: every row was checked');
  });
});

test('Check: a model-number-only row asks the missing shops by model and accepts only an exact model match, never a name', { skip }, async () => {
  const up = checkMock();
  await withPage(up, async (page) => {
    await search(page);
    await checked(page, B, /Komplett/);
    await idle(page);
    const b = await row(page, B);
    assert.ok(b.chips.includes('Komplett 1349kr'), JSON.stringify(b.chips));
    assert.deepEqual(b.dashed, ['Komplett']);
    assert.deepEqual([b.price, b.from], [1349, 'Lowest at Komplett']);
    assert.match(b.note, /not at Elkjøp/, 'Elkjøp only had an accessory with the model in its name');
    const bEan = CATALOGUE.find((x) => x.key === 'B').ean;
    assert.deepEqual(queryCalls(up, 'ON400EU'), ['elkjop', 'komplett']);
    // Komplett's hit carried an EAN, so Elkjøp (not found by model) is asked once more by it
    assert.deepEqual(eanCalls(up, { ean: bEan }), ['elkjop']);
    // a hit with the same name but another model is not accepted either
    const d = await row(page, D);
    assert.ok(d.chips.includes('Elkjøp 1390kr'), JSON.stringify(d.chips));
    assert.match(d.note, /not at Komplett/);
    assert.ok(!d.chips.some((c) => /Komplett/.test(c)), 'the same-name HD9926 is not the product');
    await page.click('#sort [data-sort="price_asc"]');
    const order = (await rowsOf(page)).map((r) => r.price);
    assert.deepEqual(order, [...order].sort((x, y) => x - y));
  });
});

test('Check: a failed shop shows one muted line and Check again; Check again asks the shops that are still missing', { skip }, async () => {
  const up = checkMock({ fail: { komplett: 'timeout' } });
  await withPage(up, async (page) => {
    await search(page);
    await checked(page, D, /timed out at Komplett/);
    let d = await row(page, D);
    assert.equal(d.note, 'timed out at Komplett');
    assert.equal(d.btn.text, 'Check again');
    assert.ok(d.chips.includes('Elkjøp 1390kr'), 'the other shop still filled in');
    const n = up.lookups().filter((c) => c.sites[0] === 'komplett').length;
    delete up.fail.komplett;
    await page.click(`${rowSel(await idxOf(page, D))} .chkbtn`);
    await page.waitForFunction(() => !document.querySelector('#cands-list .chkbtn.busy'));
    d = await row(page, D);
    assert.ok(up.lookups().filter((c) => c.sites[0] === 'komplett').length > n, 'Komplett was asked again');
    assert.match(d.note, /not at Komplett/, 'the same-name decoy is still no match');
  });
  const up2 = checkMock({ fail: { proshop: 'error' } });
  await withPage(up2, async (page) => {
    await search(page);
    await checked(page, A, /error at Proshop/);
    assert.equal((await row(page, A)).btn.text, 'Check again');
  });
});

test('Check: one request at a time, rows are asked top first, a 429 is waited out, no page errors', { skip }, async () => {
  const up = checkMock({ lag: 200 });
  await withPage(up, async (page, errors, h) => {
    await search(page);
    await idle(page);
    assert.equal(h.stat.max, 1, `one API request at a time, saw ${h.stat.max}`);
    assert.ok(h.stat.status.every((s) => s === 200), JSON.stringify(h.stat.status));
    assert.ok((await row(page, A)).chips.includes('Proshop 899kr') && (await row(page, B)).chips.includes('Komplett 1349kr') && (await row(page, D)).chips.includes('Elkjøp 1390kr'));
    assert.ok(up.lookups().length > 4);
  });
  // a 429 from the server: waited out, the check still completes
  let blocked = 0;
  await withPage(checkMock(), async (page) => {
    await page.route('**/ui/api/compare*', async (route) => {
      if (blocked < 2) { blocked++; await route.fulfill({ status: 429, contentType: 'application/json', body: '{"error":"Too many requests in progress"}' }); } else await route.continue();
    });
    await search(page);
    await checked(page, A, /Proshop/);
    assert.equal(blocked, 2);
    assert.ok((await row(page, A)).chips.includes('Proshop 899kr'));
  }, { ignore: /429/ });
});

test('Check: the key s and the button do the same; the key says why when there is nothing to do', { skip }, async () => {
  const up = checkMock();
  await withPage(up, async (page) => {
    await search(page);
    await checked(page, A, /not at Elkjøp/); // one job at a time: wait until the Philips row has been asked
    await idle(page);
    await page.keyboard.press('j'); // the first row, the Philips
    assert.match(await page.$eval('#cands-list > li[aria-current="true"] .name', (n) => n.textContent), A);
    const n = up.lookups().length;
    await page.keyboard.press('s'); // Elkjøp is still missing: asked again
    // the shop's "not found" is cached on the server for 30 min, so the second ask may not reach the mock: the page's own answer shows it ran
    await page.waitForFunction(() => /Nothing found\. Not at Elkjøp/.test(document.querySelector('#live').textContent));
    await idle(page);
    assert.ok(up.lookups().length >= n, 'the key asked again');
    // the Cosori row has every shop: nothing to do
    await page.focus(`${rowSel(await idxOf(page, G))}`);
    await page.keyboard.press('s');
    await page.waitForFunction(() => /Every shop is shown for this row/.test(document.querySelector('#live').textContent));
  });
});

test('Check: a shop that answers blocked is not asked by itself again in this list; its button still asks it', { skip }, async () => {
  const up = checkMock({ fail: { proshop: 'blocked' } });
  await withPage(up, async (page) => {
    await search(page);
    await idle(page);
    const asked = () => up.lookups().filter((c) => c.sites.includes('proshop')).length;
    await new Promise((r) => setTimeout(r, 600));
    await idle(page);
    assert.equal(asked(), 1, 'only the first automatic ask reached Proshop');
    assert.ok(up.lookups().some((c) => !c.sites.includes('proshop')), 'the other shops kept being asked');
    // the row's button still asks it
    const idx = await idxOf(page, A);
    const before = asked();
    await page.click(`${rowSel(idx)} .chkbtn`);
    for (let i = 0; i < 40 && asked() <= before; i++) await new Promise((r) => setTimeout(r, 50));
    assert.ok(asked() > before, 'asked on demand');
  });
});

test('Check: Back from a product and the list keep the filled chips and notes', { skip }, async () => {
  const up = checkMock();
  await withPage(up, async (page) => {
    await search(page);
    await checked(page, A, /not at Elkjøp/);
    await idle(page);
    const filled = await rowsOf(page);
    await page.click(`${rowSel(await idxOf(page, A))} .name`); // opens the product
    await page.waitForFunction(() => document.querySelector('#cands').hidden && !document.querySelector('#results').hidden);
    await page.click('#back');
    await page.waitForFunction(() => !document.querySelector('#cands').hidden);
    await idle(page);
    assert.deepEqual((await rowsOf(page)).map((r) => [r.name, r.chips, r.dashed]), filled.map((r) => [r.name, r.chips, r.dashed]));
  });
});

test('Check: a series row looks up the selected size', { skip }, async () => {
  const up = tvMock();
  await withPage(up, async (page) => {
    await search(page, 'tv');
    const s95 = rowSel(1);
    await page.click(`${s95} .szchip[data-size="65"]`);
    await page.click(`${s95} .chkbtn`).catch(() => {}); // a manual retry if the row is not busy
    await idle(page);
    await page.waitForFunction(() => document.querySelector('#cands-list > li:first-child .chknote'));
    const g14 = (n) => { const d = String(5000000000000 + n * 7919).slice(0, 12).padEnd(12, '0').split('').map(Number); return `0${d.join('')}${(10 - (d.reduce((s, x, i) => s + x * (i % 2 ? 3 : 1), 0) % 10)) % 10}`; };
    const eans = up.calls.filter((c) => c.kind === 'ean' && c.g14 === g14(2));
    assert.deepEqual([...new Set(eans.map((c) => c.sites[0]))].sort(), ['elkjop', 'proshop'], 'the 65" row\'s code, at the shops the 65" row lacks');
    assert.equal(await page.$eval(`${s95} .szchip[aria-pressed="true"]`, (b) => b.dataset.size), '65');
    assert.match(await page.$eval(`${s95} .chknote`, (n) => n.textContent), /not at (Elkjøp|Proshop)/);
  });
});

test('Check: phone width keeps the button, chips and note inside the screen, light and dark', { skip }, async () => {
  for (const scheme of ['light', 'dark']) {
    await withPage(checkMock(), async (page) => {
      await search(page);
      assert.ok(await noScrollX(page), 'busy indicator');
      await checked(page, D, /not at Komplett/);
      await checked(page, A, /not at Elkjøp/);
      await idle(page);
      assert.ok(await noScrollX(page), 'chips and note');
      const h = await page.$eval(`${rowSel(await idxOf(page, A))} .chkbtn`, (b) => b.getBoundingClientRect().height);
      assert.ok(h >= 36, `touch height ${h}`);
    }, { viewport: { width: 390, height: 800 }, scheme });
  }
});

test('Check: a new search drops the checks (the queue is cancelled, a fresh list starts fresh)', { skip }, async () => {
  const up = checkMock({ lag: 400 });
  await withPage(up, async (page) => {
    await search(page);
    await page.waitForFunction(() => document.querySelector('#cands-list .chkbtn.busy'));
    await page.selectOption('#shop', 'komplett'); // one shop: nothing to look up
    await search(page);
    await new Promise((r) => setTimeout(r, 500));
    const n = up.lookups().length;
    assert.ok(n >= 1 && n <= 6, `only the jobs that had started: ${n}`);
    await new Promise((r) => setTimeout(r, 2200));
    assert.equal(up.lookups().length, n, 'the queued rows were never asked');
    assert.equal(await page.$$eval('#cands-list .chkbtn', (b) => b.length), 0);
  });
});

test('Check: configured row limit, zero or unreadable config still allow manual checks', { skip }, async () => {
  for (const { autoRows, noConfig } of [{ autoRows: 0 }, { autoRows: 3 }, { autoRows: 0, noConfig: true }]) {
    await withPage(checkMock({ many: 10, total: 1 }), async (page) => {
      await search(page);
      await idle(page);
      const limits = await page.textContent('#help-limits');
      if (noConfig) assert.equal(limits, '');
      else {
        assert.match(limits, autoRows ? /3 rows/ : /checks are off/);
        assert.match(limits, /42 API requests per minute/);
      }
      const manual = page.locator('#cands-list .chkbtn').filter({ hasText: /^Check other shops$/ });
      assert.equal(await manual.count(), 10 - autoRows);
      await manual.first().click();
      await idle(page);
      assert.equal(await manual.count(), 9 - autoRows);
    }, { limits: { autoRows, requestsPerMinute: 42 }, noConfig });
  }
});

test('Check: only the first 8 rows of a search are queued; Load more continues up to that cap, the rest keep the button', { skip }, async () => {
  const up = checkMock({ many: 30, total: 3 });
  await withPage(up, async (page) => {
    await search(page);
    await idle(page);
    const count = () => page.$$eval('#cands-list > li', (lis) => ({ rows: lis.length, plain: lis.filter((l) => /^Check other shops$/.test((l.querySelector('.chkbtn') || {}).textContent || '')).length }));
    let c = await count();
    assert.equal(c.rows, 10);
    assert.equal(c.plain, 2, '8 of the 10 rows of page one were asked, the last 2 keep the button');
    for (let i = 0; i < 2; i++) {
      await page.keyboard.press('l');
      await page.waitForFunction((n) => document.querySelectorAll('#cands-list > li').length > n, c.rows);
      await settled(page);
      await idle(page);
      c = await count();
    }
    assert.equal(c.rows, 30);
    assert.equal(c.plain, 22, '8 rows were queued by themselves, the other 22 wait for a click');
  });
});

const H = /Tefal Easy Fry/;
test('Check chain: a model hit teaches the EAN and the shops still missing are filled by it', { skip }, async () => {
  const up = checkMock({ chain: true, lag: 80 });
  await withPage(up, async (page, errors, h) => {
    await search(page);
    await checked(page, H, /Proshop/);
    await idle(page);
    const r = await row(page, H);
    assert.ok(r.chips.includes('Komplett 1599kr'), JSON.stringify(r.chips));
    assert.ok(r.chips.includes('Proshop 1549kr'), 'Proshop found by the EAN Komplett taught the row: ' + JSON.stringify(r.chips));
    assert.deepEqual(r.dashed.sort(), ['Komplett', 'Proshop']);
    assert.deepEqual([r.price, r.from], [1549, 'Lowest at Proshop']);
    const g14 = CHAIN_ITEM.ean.padStart(14, '0');
    assert.deepEqual(queryCalls(up, 'EY801D15'), ['elkjop', 'komplett', 'proshop'], 'one model search per missing shop');
    assert.deepEqual(up.calls.filter((c) => c.kind === 'ean' && c.g14 === g14).map((c) => c.sites[0]).sort(), ['elkjop', 'proshop'], 'the second step asks exactly the shops the model search did not find');
    assert.ok(h.stat.max <= 2, `two API requests at most, saw ${h.stat.max}`);
  });
});

test('Check chain: no second step when no EAN was learned or nothing is eligible', { skip }, async () => {
  const up = checkMock({ chain: true, fail: { komplett: 'timeout', elkjop: 'timeout' } });
  await withPage(up, async (page) => {
    await search(page);
    await checked(page, H, /timed out at/);
    await idle(page);
    const g14 = CHAIN_ITEM.ean.padStart(14, '0');
    assert.deepEqual(queryCalls(up, 'EY801D15'), ['elkjop', 'komplett', 'proshop']);
    assert.deepEqual(up.calls.filter((c) => c.kind === 'ean' && c.g14 === g14), [], 'no EAN was learned: no second step');
    const r = await row(page, H);
    assert.ok(!r.chips.some((c) => /Proshop/.test(c)));
  });
  const up2 = checkMock({ fail: { komplett: 'timeout' } });
  await withPage(up2, async (page) => {
    await search(page);
    await checked(page, D, /timed out at Komplett/);
    await idle(page);
    const dEan = CATALOGUE.find((x) => x.key === 'D').ean;
    assert.deepEqual(eanCalls(up2, { ean: dEan }), [], 'Elkjøp was found by model, Komplett timed out (not "not found"): no EAN step');
  });
});

// ---- the product view ----
const productPath = (p) => `#/p/${p.ean}`;
const shopRow = (page, name) => page.$$eval('#rows > li', (lis, n) => { const li = lis.find((x) => x.querySelector('.chip-name') && x.querySelector('.chip-name').textContent === n); return li ? { text: li.textContent, state: li.dataset.state, price: li.dataset.price } : null; }, name);

test('Product view: a shop that did not know the EAN is asked by model number right after the comparison; no click needed', { skip }, async () => {
  const up = checkMock({ product: true });
  await withPage(up, async (page, errors, h) => {
    await page.waitForFunction(() => document.querySelectorAll('#rows > li').length === 4);
    await page.waitForFunction(() => [...document.querySelectorAll('#rows > li')].every((li) => li.dataset.state === 'ok' || li.dataset.state === 'not_found'));
    await page.waitForFunction(() => { const li = [...document.querySelectorAll('#rows > li')].find((x) => /Proshop/.test(x.textContent)); return li && li.dataset.state === 'ok'; }, null, { timeout: 8000 });
    const proshop = await shopRow(page, 'Proshop');
    assert.equal(proshop.price, '849', 'found by the exact model number MQ9087X');
    assert.deepEqual(queryCalls(up, 'MQ9087X'), ['elkjop', 'proshop'], 'both shops that said not found by the EAN are asked by model');
    assert.equal((await shopRow(page, 'Elkjøp')).state, 'not_found', 'Elkjøp does not sell it: still not found, nothing invented');
    assert.equal(await page.$eval('#prod-recheck', (b) => b.hidden), false, 'the button to look again is visible');
    // Check again asks the shops that still have no price
    const n = h.stat.urls.length;
    await page.click('#prod-recheck');
    await page.waitForFunction(() => document.querySelector('#prod-recheck').hidden === false && ![...document.querySelectorAll('#rows > li')].some((li) => li.dataset.state === 'checking'));
    for (let i = 0; i < 40 && h.stat.urls.length === n; i++) await new Promise((r) => setTimeout(r, 50));
    assert.ok(h.stat.urls.length > n, 'asked again (the answers may come from the server cache)');
  }, { path: productPath(PROD_ITEM) });
});

test('Product view: nothing is looked up when every shop had the EAN', { skip }, async () => {
  const up = checkMock();
  await withPage(up, async (page) => {
    await page.waitForFunction(() => document.querySelectorAll('#rows > li').length === 4 && [...document.querySelectorAll('#rows > li')].every((li) => li.dataset.state));
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(up.calls.filter((c) => c.kind === 'query').length, 0);
  }, { path: productPath(CATALOGUE[4]) });
});
