// The page in a real browser: "Check other shops" fills in the chips of the shops that sell a product but did not list it.
// Needs playwright-core and a Chromium; skipped without.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { createUi } from '../gateway/ui.mjs';
import { checkMock, CATALOGUE, CHAIN_ITEM } from './helpers/check-mock.mjs';
import { tvMock } from './helpers/tv-mock.mjs';

let chromium = null;
let exe = process.env.BRMCP_TEST_CHROMIUM || '';
try {
  chromium = createRequire(import.meta.url)('playwright-core').chromium;
  if (!exe) exe = chromium.executablePath();
  if (!exe || !fs.existsSync(exe)) chromium = null;
} catch { chromium = null; }
const skip = chromium ? false : 'playwright-core or Chromium not available';

// counts the API requests in flight (the server allows two per client)
async function host(upstream) {
  const ui = createUi({ ui: { enabled: true, authOff: true }, upstream, log: () => {} });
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
  const h = await host(upstream);
  const browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--no-sandbox'] });
  try {
    const page = await (await browser.newContext({ viewport: opts.viewport || { width: 1200, height: 1000 }, colorScheme: opts.scheme || 'light' })).newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    await page.goto(h.url + (opts.path || ''));
    await fn(page, errors, h);
    assert.deepEqual(errors, [], 'no page errors or console errors');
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
const checked = (page, re, want) => page.waitForFunction(([src, text]) => {
  const li = [...document.querySelectorAll('#cands-list > li')].find((x) => new RegExp(src).test(x.querySelector('.name').textContent));
  return li && !li.querySelector('.chkbtn.busy') && new RegExp(text).test(li.textContent);
}, [re.source, want.source], { timeout: 8000 }).catch(async (e) => { throw new Error(`${e.message}\n${JSON.stringify(await rowsOf(page))}`); });
const A = /dual basket/; const B = /ON400EU/; const D = /Baking Master/; const E = /Smeg/; const G = /Cosori/;

test('Check: the button shows only on rows that lack a selected shop, with the key in its tooltip; not with one shop selected', { skip }, async () => {
  await withPage(checkMock(), async (page) => {
    await search(page);
    const rows = await rowsOf(page);
    assert.equal(rows.length, 5);
    assert.deepEqual(rows.map((r) => r.btn && r.btn.text), rows.map((r) => (G.test(r.name) ? null : 'Check other shops')), 'every row except the one listed by all four shops');
    const a = rows.find((r) => A.test(r.name));
    assert.match(a.btn.title, /Elkjøp, Proshop/);
    assert.match(a.btn.title, /\(s\)/, 'the key is in the tooltip');
    assert.equal(a.chips.length, 2, 'nothing is looked up by itself');
    await page.keyboard.press('?');
    assert.match(await page.$eval('#help', (h) => h.textContent), /Check other shops/);
    await page.keyboard.press('Escape');
    // one shop: no button anywhere
    await page.selectOption('#shop', 'komplett');
    await search(page);
    assert.equal(await page.$$eval('#cands-list .chkbtn', (b) => b.length), 0);
  });
});

test('Check: by EAN the missing shops are looked up, the chip fills in dashed, Lowest at / price / sort follow, and shops without it say so', { skip }, async () => {
  const up = checkMock();
  await withPage(up, async (page) => {
    await search(page);
    const before = await row(page, A);
    assert.deepEqual([before.price, before.from], [990, 'Lowest at Komplett']);
    await page.click(`${rowSel(await idxOf(page, A))} .chkbtn`);
    await checked(page, A, /Proshop/);
    const a = await row(page, A);
    assert.ok(a.chips.includes('Proshop 899kr'), JSON.stringify(a.chips));
    assert.deepEqual(a.dashed, ['Proshop'], 'only the looked-up chip is dashed');
    assert.deepEqual([a.price, a.from], [899, 'Lowest at Proshop']);
    assert.match(a.note, /not at Elkjøp/);
    assert.equal(a.btn, null, 'everything is checked: no button');
    assert.equal(a.retry, false);
    const l = up.lookups();
    assert.equal(l.length, 2, 'one lookup per missing shop');
    assert.deepEqual(l.map((c) => c.sites[0]).sort(), ['elkjop', 'proshop']);
    assert.ok(l.every((c) => c.kind === 'ean' && c.g14 === CATALOGUE[0].ean.padStart(14, '0')));
    // the chip's title says why it is dashed
    assert.match(await page.$eval(`${rowSel(await idxOf(page, A))} .shopchip.checked`, (c) => c.title), /afterwards/);
    // sorting sees the new figure
    await page.click('#sort [data-sort="price_asc"]');
    assert.deepEqual((await rowsOf(page)).map((r) => r.price), [899, 1235, 1450, 1699, 1999].map((x) => x), 'A 899 now leads, then Cosori 1235, D 1450, B 1699, Smeg 1999');
  });
});

test('Check: a model-number-only row asks the missing shops by model and accepts only an exact model match, never a name', { skip }, async () => {
  const up = checkMock();
  await withPage(up, async (page) => {
    await search(page);
    const b0 = await row(page, B);
    assert.deepEqual(b0.chips, ['Proshop 1699kr', 'Power 1799kr'], 'Power and Proshop carry no EAN');
    await page.click(`${rowSel(await idxOf(page, B))} .chkbtn`);
    await checked(page, B, /not at Elkjøp/);
    const b = await row(page, B);
    assert.ok(b.chips.includes('Komplett 1349kr'), JSON.stringify(b.chips));
    assert.deepEqual(b.dashed, ['Komplett']);
    assert.deepEqual([b.price, b.from], [1349, 'Lowest at Komplett']);
    assert.match(b.note, /not at Elkjøp/, 'Elkjøp only had an accessory with the model in its name');
    const l = up.lookups();
    // Komplett's hit carried an EAN, so Elkjøp (not found by model) is asked once more by it
    const bEan = CATALOGUE.find((x) => x.key === 'B').ean;
    assert.deepEqual(l.map((c) => [c.kind, c.value, c.limit, c.sites[0]]).sort(), [['ean', bEan, undefined, 'elkjop'], ['query', 'ON400EU', 5, 'elkjop'], ['query', 'ON400EU', 5, 'komplett']]);
    // a hit with the same name but another model is not accepted either
    await page.click(`${rowSel(await idxOf(page, D))} .chkbtn`);
    await checked(page, D, /not at Komplett/);
    const d = await row(page, D);
    assert.ok(d.chips.includes('Elkjøp 1390kr'), JSON.stringify(d.chips));
    assert.match(d.note, /not at Komplett/);
    assert.ok(!d.chips.some((c) => /Komplett/.test(c)), 'the same-name HD9926 is not the product');
    // the price sort uses the new figures: B now 1349 comes before D 1390
    await page.click('#sort [data-sort="price_asc"]');
    const order = (await rowsOf(page)).map((r) => r.price);
    assert.deepEqual(order, [...order].sort((x, y) => x - y));
  });
});

test('Check: a failed shop shows one muted line with Retry; Retry asks only that shop again', { skip }, async () => {
  const up = checkMock({ fail: { komplett: 'timeout' } });
  await withPage(up, async (page) => {
    await search(page);
    await page.click(`${rowSel(await idxOf(page, D))} .chkbtn`);
    await checked(page, D, /timed out at Komplett/);
    let d = await row(page, D);
    assert.equal(d.note, 'timed out at Komplett');
    assert.equal(d.retry, true);
    assert.equal(d.btn, null);
    assert.ok(d.chips.includes('Elkjøp 1390kr'), 'the other shop still filled in');
    const n = up.lookups().length;
    delete up.fail.komplett;
    await page.click(`${rowSel(await idxOf(page, D))} .chkretry`);
    await page.waitForFunction(() => !document.querySelector('#cands-list .chkretry') && !document.querySelector('#cands-list .chkbtn.busy'));
    d = await row(page, D);
    assert.equal(up.lookups().length, n + 1, 'one more lookup, for Komplett only');
    assert.equal(up.lookups().at(-1).sites[0], 'komplett');
    assert.match(d.note, /not at Komplett/, 'the same-name decoy is still no match');
  });
  // an error status the same way
  const up2 = checkMock({ fail: { proshop: 'error' } });
  await withPage(up2, async (page) => {
    await search(page);
    await page.click(`${rowSel(await idxOf(page, A))} .chkbtn`);
    await checked(page, A, /error at Proshop/);
    assert.equal((await row(page, A)).retry, true);
  });
});

test('Check: clicks queue, one lookup request at a time, busy buttons are disabled, no 429', { skip }, async () => {
  const up = checkMock({ lag: 250 });
  await withPage(up, async (page, errors, h) => {
    await search(page);
    h.stat.max = 0; h.stat.status.length = 0; h.stat.urls.length = 0;
    for (const re of [A, B, D]) await page.click(`${rowSel(await idxOf(page, re))} .chkbtn`);
    const mid = await rowsOf(page);
    const busy = mid.filter((r) => r.btn && r.btn.busy);
    assert.ok(busy.length >= 2, 'queued rows already show the busy state');
    assert.match(busy[0].btn.text, /^Checking /);
    // clicking a busy button does nothing
    const before = h.stat.urls.length;
    await page.$eval(`${rowSel(await idxOf(page, D))} .chkbtn.busy`, (b) => b.click()); // a disabled button: Playwright would wait for it
    await page.waitForFunction(() => ![...document.querySelectorAll('#cands-list .chkbtn.busy')].length, null, { timeout: 15000 });
    assert.ok(h.stat.max <= 1, `at most one API request at a time, saw ${h.stat.max}`);
    assert.ok(h.stat.status.every((s) => s === 200), JSON.stringify(h.stat.status));
    assert.ok(h.stat.urls.length - before >= 2);
    assert.ok((await row(page, A)).chips.includes('Proshop 899kr') && (await row(page, B)).chips.includes('Komplett 1349kr') && (await row(page, D)).chips.includes('Elkjøp 1390kr'));
  });
});

test('Check: the key s and the button do the same; the key says why when there is nothing to do', { skip }, async () => {
  const up = checkMock();
  await withPage(up, async (page) => {
    await search(page);
    await page.keyboard.press('j'); // the first row, the Philips
    assert.match(await page.$eval('#cands-list > li[aria-current="true"] .name', (n) => n.textContent), A);
    const re = A;
    await page.keyboard.press('s');
    await page.waitForFunction(() => document.querySelector('#cands-list .shopchip.checked') && !document.querySelector('#cands-list .chkbtn.busy'));
    const r = await row(page, re);
    assert.ok(r.dashed.length >= 1 && r.btn === null, 'the key filled in chips, as the button does');
    await page.keyboard.press('s');
    await page.waitForFunction(() => /Every shop is shown or checked/.test(document.querySelector('#live').textContent));
    assert.equal(up.lookups().length, 2, 'the second press asked nothing');
  });
});

test('Check: Back from a product and the list keep the filled chips and notes', { skip }, async () => {
  const up = checkMock();
  await withPage(up, async (page) => {
    await search(page);
    await page.click(`${rowSel(await idxOf(page, A))} .chkbtn`);
    await checked(page, A, /not at Elkjøp/);
    const filled = await rowsOf(page);
    await page.click(`${rowSel(await idxOf(page, A))} .name`); // opens the product
    await page.waitForFunction(() => document.querySelector('#cands').hidden && !document.querySelector('#results').hidden);
    await page.click('#back');
    await page.waitForFunction(() => !document.querySelector('#cands').hidden);
    assert.deepEqual(await rowsOf(page), filled);
  });
});

test('Check: a series row looks up the selected size', { skip }, async () => {
  const up = tvMock();
  await withPage(up, async (page) => {
    await search(page, 'tv');
    const s95 = rowSel(1);
    await page.click(`${s95} .szchip[data-size="65"]`);
    await page.click(`${s95} .chkbtn`);
    await page.waitForFunction(() => document.querySelector('#cands-list > li:first-child .chknote'));
    const eans = up.calls.filter((c) => c.kind === 'ean');
    assert.deepEqual(eans.map((c) => c.sites[0]).sort(), ['elkjop', 'proshop'], 'only the shops the 65" row lacks');
    assert.equal(new Set(eans.map((c) => c.g14)).size, 1);
    // the code asked for is the 65" row's (TQ65S95FATXXC is Komplett's second TV: tv-mock ean13(2)), not the 55" one (ean13(1))
    assert.equal(await page.$eval(`${s95} .szchip[aria-pressed="true"]`, (b) => b.dataset.size), '65');
    const g14 = (n) => { const d = String(5000000000000 + n * 7919).slice(0, 12).padEnd(12, '0').split('').map(Number); return `0${d.join('')}${(10 - (d.reduce((s, x, i) => s + x * (i % 2 ? 3 : 1), 0) % 10)) % 10}`; };
    assert.equal(eans[0].g14, g14(2));
    assert.notEqual(eans[0].g14, g14(1));
    assert.match(await page.$eval(`${s95} .chknote`, (n) => n.textContent), /not at (Elkjøp|Proshop)/);
  });
});

test('Check: phone width keeps the button, chips and note inside the screen, light and dark', { skip }, async () => {
  for (const scheme of ['light', 'dark']) {
    await withPage(checkMock(), async (page) => {
      await search(page);
      assert.ok(await noScrollX(page), 'button');
      await page.click(`${rowSel(await idxOf(page, D))} .chkbtn`);
      await checked(page, D, /not at Komplett/);
      await page.click(`${rowSel(await idxOf(page, A))} .chkbtn`);
      await checked(page, A, /not at Elkjøp/);
      assert.ok(await noScrollX(page), 'chips and note');
      const h = await page.$eval(`${rowSel(await idxOf(page, A))} .chkbtn, ${rowSel(await idxOf(page, B))} .chkbtn`, (b) => b.getBoundingClientRect().height);
      assert.ok(h >= 36, `touch height ${h}`);
    }, { viewport: { width: 390, height: 800 }, scheme });
  }
});

test('Check: a new search drops the checks', { skip }, async () => {
  await withPage(checkMock({ total: 2 }), async (page) => {
    await search(page);
    await page.click(`${rowSel(await idxOf(page, A))} .chkbtn`);
    await checked(page, A, /not at Elkjøp/);
    await search(page);
    const a = await row(page, A);
    assert.ok(a.btn && a.dashed.length === 0, 'fresh search, fresh row');
  });
});

const H = /Tefal Easy Fry/;
test('Check chain: a model hit teaches the EAN and the shops still missing are filled by it, one request at a time', { skip }, async () => {
  const up = checkMock({ chain: true, lag: 80 });
  await withPage(up, async (page, errors, h) => {
    await search(page);
    const h0 = await row(page, H);
    assert.deepEqual(h0.chips, ['Power 1699kr'], 'only Power lists it');
    await page.click(`${rowSel(await idxOf(page, H))} .chkbtn`);
    await checked(page, H, /not at Elkjøp/);
    const r = await row(page, H);
    assert.ok(r.chips.includes('Komplett 1599kr'), JSON.stringify(r.chips));
    assert.ok(r.chips.includes('Proshop 1549kr'), 'Proshop found by the EAN Komplett taught the row: ' + JSON.stringify(r.chips));
    assert.deepEqual(r.dashed.sort(), ['Komplett', 'Proshop']);
    assert.deepEqual([r.price, r.from], [1549, 'Lowest at Proshop']);
    const l = up.lookups().map((c) => [c.kind, c.sites[0], c.kind === 'ean' ? c.g14 : c.value]);
    const g14 = CHAIN_ITEM.ean.padStart(14, '0');
    assert.deepEqual(l.filter((x) => x[0] === 'query').map((x) => x[1]).sort(), ['elkjop', 'komplett', 'proshop'], 'one model search per missing shop');
    assert.deepEqual(l.filter((x) => x[0] === 'ean').map((x) => [x[1], x[2]]).sort(), [['elkjop', g14], ['proshop', g14]], 'the second step asks exactly the shops the model search did not find');
    assert.ok(h.stat.max <= 1, `one API request at a time, saw ${h.stat.max}`);
  });
});

test('Check chain: no second step when no EAN was learned or nothing is eligible', { skip }, async () => {
  // Komplett and Elkjøp time out: no hit, no EAN; Proshop prints another model number, so nothing asks it by EAN either
  const up = checkMock({ chain: true, fail: { komplett: 'timeout', elkjop: 'timeout' } });
  await withPage(up, async (page) => {
    await search(page);
    await page.click(`${rowSel(await idxOf(page, H))} .chkbtn`);
    await checked(page, H, /timed out at/);
    const l = up.lookups();
    assert.ok(l.every((c) => c.kind === 'query'), 'only the model searches: ' + JSON.stringify(l.map((c) => c.kind)));
    assert.equal(l.length, 3);
    const r = await row(page, H);
    assert.ok(!r.chips.some((c) => /Proshop/.test(c)));
  });
  // D: Elkjøp is found by model (with an EAN), Komplett timed out, which is not "not found": nothing is left to chain
  const up2 = checkMock({ fail: { komplett: 'timeout' } });
  await withPage(up2, async (page) => {
    await search(page);
    await page.click(`${rowSel(await idxOf(page, D))} .chkbtn`);
    await checked(page, D, /timed out at Komplett/);
    assert.ok(up2.lookups().every((c) => c.kind === 'query'), 'no EAN step for a timed-out shop');
  });
});
