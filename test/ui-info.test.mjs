// The product details view in a real browser (needs playwright-core and a Chromium; skipped without), and its merge
// rules, which run without one. /ui/api/info is stood in by the protocol in the header of gateway/info.mjs; the shop
// comparison and the search are the real routes over the shop mock.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import vm from 'node:vm';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { createUi } from '../gateway/ui.mjs';
import { checkMock, CATALOGUE } from './helpers/check-mock.mjs';

let chromium = null;
let exe = process.env.BRMCP_TEST_CHROMIUM || '';
try {
  chromium = createRequire(import.meta.url)('playwright-core').chromium;
  if (!exe) exe = chromium.executablePath();
  if (!exe || !fs.existsSync(exe)) chromium = null;
} catch { chromium = null; }
const skip = chromium ? false : 'playwright-core or Chromium not available';

const box = { URL };
vm.runInNewContext(fs.readFileSync(new URL('../gateway/ui/info.js', import.meta.url), 'utf8'), box);
const { merge, stateText, searchText } = box.ProductInfo;
const plain = (v) => JSON.parse(JSON.stringify(v));

const A = CATALOGUE[0];
const UNKNOWN = '4006381333931'; // a valid code no shop sells

test('merge: Icecat first, then the shops, then fallbacks; specs stay apart; codes are listed once', () => {
  const l = (source, label, info) => ({ source, label, status: 'ok', info });
  const specs = (n) => [{ name: 'Specifications', rows: [[n, '1']] }];
  const m = merge([
    l('upc', 'UPCdb', { name: 'fallback', category: 'Kitchen', gtins: ['0072038903299'] }),
    l('shop:power', 'Power', { name: 'power name', mpn: 'P1', images: ['/ui/api/media?id=2'], specGroups: [] }),
    l('shop:komplett', 'Komplett', { name: 'komplett name', description: 'from komplett', specGroups: specs('k') }),
    l('icecat', 'Icecat', { name: 'icecat name', gtins: [A.ean, '4548736132580'], images: ['/ui/api/media?id=1', '/ui/api/media?id=2'], specGroups: specs('i'), attribution: 'By Icecat.' }),
    l('shop:elkjop', 'Elkjøp', { brand: 'Philips', gtins: [A.ean], specGroups: specs('e') }),
    { source: 'shop:proshop', label: 'Proshop', status: 'blocked' },
  ], A.ean);
  assert.deepEqual(plain([m.name, m.brand, m.mpn, m.category, m.description].map((x) => x.source)), ['Icecat', 'Elkjøp', 'Power', 'UPCdb', 'Komplett']);
  assert.deepEqual(plain(m.blocks.map((b) => b.id)), ['icecat', 'shop:elkjop', 'shop:komplett']);
  assert.deepEqual(plain(m.codes.map((c) => c.code)), [A.ean, '4548736132580', '0072038903299']);
  assert.deepEqual(plain(m.images.map((i) => [i.url.at(-1), i.label])), [['1', 'Icecat'], ['2', 'Icecat']]);
  assert.equal(m.attribution, 'By Icecat.');
  assert.equal(m.hadShop, true);
  assert.equal(merge([{ source: 'icecat', status: 'restricted' }], A.ean).known, false);
});

test('source states in plain words; the search text does not repeat the brand', () => {
  assert.equal(stateText({ source: 'icecat', status: 'restricted' }), 'not in the free plan for this brand');
  assert.equal(stateText({ source: 'icecat', status: 'setup' }), 'not set up');
  assert.equal(stateText({ source: 'shop:proshop', status: 'blocked', retry_in_s: 600 }), 'paused (bot check), retry in 10 min');
  assert.equal(searchText('LG', 'OLED48'), 'LG OLED48');
  assert.equal(searchText('Ninja', 'Ninja ON400'), 'Ninja ON400');
});

const PIC = (n) => `<svg xmlns="http://www.w3.org/2000/svg" width="500" height="400"><rect width="500" height="400" fill="${['#369', '#963', '#396'][n % 3]}"/><text x="40" y="200" font-size="80" fill="#fff">${n + 1}</text></svg>`;
const ICE = {
  name: 'Philips 3000 series Airfryer Dual Basket NA352/00', brand: 'Philips', mpn: 'NA352/00', category: 'Airfryers', gtins: [A.ean, '8720389033506'],
  description: 'Two baskets, ready at the same time. '.repeat(8),
  images: ['https://images.icecat.biz/1.jpg', 'https://images.icecat.biz/2.jpg', 'https://images.icecat.biz/3.jpg'],
  specGroups: [{ name: 'Features', rows: [['Capacity', '9 l'], ['A_very_long_unbroken_specification_name_that_must_wrap_on_a_phone', 'x'.repeat(90)]] }, { name: 'Power', rows: [['Power', '2750 W']] }],
  docs: [{ type: 'manual', title: 'User manual', lang: 'no', url: 'https://objects.icecat.biz/m.pdf', size: 1000 }],
  link: 'https://coc.icecat.biz/x', attribution: 'Database Right data-sheet 2026 Icecat. All rights reserved.',
};

// What the server sends for one request: Icecat, then (for a code, unless sites is empty) the shops that have it.
function infoLines(params, answer) {
  const code = params.get('code') || '';
  const g14 = code ? code.padStart(14, '0') : '';
  const r = answer({ g14, model: params.get('model') || '' });
  const info = r.info && { ...r.info, images: r.info.images.map((_, i) => `/ui/api/media?id=${i}`), docs: r.info.docs.map((d, i) => ({ ...d, url: `/ui/api/media?id=d${i}` })) };
  const lines = [{ source: 'icecat', label: 'Icecat', status: r.status, ...(info ? { info } : {}) }];
  const sold = code === A.ean && params.get('sites') !== '';
  if (sold) {
    lines.push({ plan: { kind: 'electronics', prices: 'shops', ask: ['shop:komplett', 'shop:proshop'] } });
    const product = (site) => ({ name: A.name, brand: A.brand, mpn: 'NA352/00', ean: A.ean, price: 990, url: `https://www.${site}.no/p/1` });
    for (const [site, label] of [['komplett', 'Komplett'], ['proshop', 'Proshop']]) {
      const specGroups = site === 'komplett' ? [{ name: 'Specifications', rows: [['Volume', '9 l'], ['Colour', 'Black']] }] : [];
      lines.push({ source: `shop:${site}`, label, status: 'ok', info: { name: A.name, gtins: [A.ean], specGroups, images: [], docs: [] }, offer: { site, status: 'ok', product: product(site) } });
    }
  }
  return [...lines, { done: true, known: sold || r.status === 'ok' }];
}

// icecat: (q) => answer
async function withPage(fn, opts = {}) {
  const up = checkMock({ lag: opts.lag || 0 });
  const media = {
    handle: async (params, ctx) => { ctx.res.writeHead(200, { 'content-type': 'image/svg+xml' }); ctx.res.end(PIC(Number(params.get('id')))); },
  };
  const answer = opts.icecat || ((q) => (q.g14 === A.ean.padStart(14, '0') || q.g14 === UNKNOWN.padStart(14, '0') || q.model ? { status: 'ok', info: q.g14 === UNKNOWN.padStart(14, '0') ? { ...ICE, name: 'Widget 2000', brand: 'Acme', mpn: 'WD-2000', gtins: [UNKNOWN] } : ICE } : { status: 'not_found' }));
  const info = {
    handle(params, ctx) {
      ctx.res.writeHead(200, { 'content-type': 'application/x-ndjson' });
      ctx.res.end(infoLines(params, answer).map((l) => `${JSON.stringify(l)}\n`).join(''));
    },
  };
  const ui = createUi({ ui: { enabled: true, authOff: true }, upstream: up, log: () => {}, info, media });
  const urls = [];
  const srv = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    urls.push(url.pathname + url.search);
    ui.handle(req, res, url).catch(() => res.end());
  });
  srv.listen(0, '127.0.0.1');
  await once(srv, 'listening');
  const base = `http://127.0.0.1:${srv.address().port}/`;
  const browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--no-sandbox'] });
  try {
    const context = await browser.newContext({ viewport: opts.viewport || { width: 1280, height: 800 }, colorScheme: opts.scheme || 'light' });
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base.slice(0, -1) });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    await page.goto(base + (opts.path || ''));
    await fn(page, { up, urls, base });
    assert.deepEqual(errors, [], 'no page errors or console errors');
  } finally { await browser.close(); srv.closeAllConnections(); srv.close(); }
}
const search = async (page, text) => { await page.fill('#q', text); await page.press('#q', 'Enter'); };
const loaded = (page) => page.waitForFunction(() => !document.querySelector('#pinfo').hidden && document.querySelector('#pinfo').getAttribute('aria-busy') === 'false');
const text = (page, sel) => page.$eval(sel, (n) => n.textContent);
const shown = (page, id) => page.$eval(`#${id}`, (n) => !n.hidden);
const noScrollX = (page) => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
const rowA = '#cands-list > li:has(.name:text("dual basket"))';
const settled = (page) => page.waitForFunction(() => document.querySelector('#cands-list > li') && !document.querySelector('#cands-list .chkbtn.busy') && document.querySelector('#more-label').textContent !== 'Searching');

test('details from a result row: everything with its source, Back returns to the same list, row and scroll position', { skip }, async () => {
  await withPage(async (page, h) => {
    await search(page, 'airfryer');
    await settled(page);
    await page.evaluate(() => window.scrollTo(0, 120));
    await page.locator(`${rowA} .dbtn`).scrollIntoViewIfNeeded();
    const y = await page.evaluate(() => window.scrollY);
    assert.ok(y > 0);
    const list = await text(page, '#cands-list');
    await page.click(`${rowA} .dbtn`);
    await loaded(page);
    assert.equal(new URL(page.url()).search, `?info=${A.ean}`);
    assert.equal(h.urls.find((u) => u.startsWith('/ui/api/info')), `/ui/api/info?code=${A.ean}&from=shops`);
    assert.equal(await shown(page, 'cands'), false);
    assert.equal(await page.evaluate(() => document.activeElement.id), 'pinfo-h');
    assert.match(await text(page, '#pinfo-h'), /3000 series/);
    assert.match(await text(page, '.pinfo-facts'), /Brand.*Philips.*Model.*NA352\/00.*Codes.*8720389033506/);
    assert.deepEqual(await page.$$eval('.pinfo-block', (b) => b.map((x) => (x.querySelector('summary') || x.querySelector('.pinfo-from')).textContent)), ['From Icecat', 'Komplett specifications (2)']);
    assert.equal(await page.$eval('details.pinfo-block', (d) => d.open), false, 'shop list folded when Icecat has specs');
    await page.click('details.pinfo-block summary');
    assert.equal(await page.$eval('details.pinfo-block', (d) => d.open), true);
    assert.match(await text(page, '.pinfo-attr'), /Database Right data-sheet 2026 Icecat/);
    assert.match(await text(page, '.pinfo-sources'), /Icecat: found.*Komplett: found.*Proshop: found/);
    assert.match(await text(page, '#live'), /Found at|3000/);

    await page.waitForFunction(() => document.querySelector('.pinfo-big').naturalWidth > 0);
    const first = await page.$eval('.pinfo-big', (i) => i.getAttribute('src'));
    await page.click('.pinfo-thumb[aria-label="Show picture 2 of 3"]');
    assert.notEqual(await page.$eval('.pinfo-big', (i) => i.getAttribute('src')), first);
    assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), 'Show picture 2 of 3');

    await page.click('[data-key="model"]');
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'NA352/00');

    await page.click('#pinfo .backbar button');
    await page.waitForFunction(() => !document.querySelector('#cands').hidden);
    assert.equal(await shown(page, 'pinfo'), false);
    assert.equal(await text(page, '#cands-list'), list);
    assert.equal(await page.evaluate(() => window.scrollY), y);
    assert.match(await page.evaluate(() => document.activeElement.textContent), /dual basket/);
    assert.equal(h.urls.filter((u) => u.startsWith('/ui/api/search?q=airfryer')).length, 1, 'no new search');

    await page.keyboard.press('i');
    await loaded(page);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('#cands').hidden);
    await page.keyboard.press('?');
    assert.match(await text(page, '#help'), /Details of the match or product/);
  });
});

test('details from the product view; reload of ?info= works and Back still leads home to the product', { skip }, async () => {
  await withPage(async (page) => {
    await search(page, 'airfryer');
    await settled(page);
    await page.click(`${rowA} .name`); // a product from the list: the shop comparison first, with the Details button
    await page.waitForFunction(() => /Cheapest/.test(document.querySelector('#rows').textContent));
    await page.click('#details');
    await loaded(page);
    assert.equal(new URL(page.url()).search, `?info=${A.ean}`);
    await page.reload();
    await loaded(page);
    assert.match(await text(page, '#pinfo-h'), /3000 series/);
    assert.equal(await shown(page, 'recent'), false);
    await page.goBack();
    await page.waitForFunction(() => !document.querySelector('#results').hidden && document.querySelector('#pinfo').hidden);
    assert.equal(new URL(page.url()).search + new URL(page.url()).hash, `?q=airfryer#/p/${A.ean}`);
    await page.waitForSelector('#rows > li[data-state="ok"]');
    await page.keyboard.press('i');
    await loaded(page);
    await page.keyboard.press('Backspace');
    await page.waitForFunction(() => !document.querySelector('#results').hidden && document.querySelector('#pinfo').hidden);
  });
});

test('a code no shop has: the details open by themselves under the product, and offer a search by model', { skip }, async () => {
  await withPage(async (page, h) => {
    await page.waitForSelector('#pinfo.embedded[aria-busy="false"]');
    assert.equal(await text(page, '#note'), 'No shop returned this product.');
    assert.match(await text(page, '.pinfo-noshop'), new RegExp(`No shop had the code ${UNKNOWN}`));
    assert.match(await text(page, '#pinfo-h'), /Widget 2000/);
    assert.equal(await shown(page, 'results'), true);
    assert.equal(await page.$eval('#details', (b) => b.hidden), true);
    assert.equal(h.urls.filter((u) => u.startsWith('/ui/api/info')).length, 1);
    assert.match(h.urls.find((u) => u.startsWith('/ui/api/info')), /sites=(&|$)/);
    await page.click('.pinfo-act button:text("Search shops for WD-2000")');
    await page.waitForFunction(() => document.querySelector('#pinfo').hidden);
    assert.equal(await page.inputValue('#q'), 'Acme WD-2000');
    await page.waitForFunction(() => /q=Acme/.test(location.search));
    await page.goBack();
    await page.waitForSelector('#pinfo.embedded[aria-busy="false"]');
  }, { path: `#/p/${UNKNOWN}` }); // a product link: a typed code goes to the lookup view instead
});

test('nobody knows it, or a source fails: said plainly; a row without a code is looked up by brand and model', { skip }, async () => {
  let status = 'not_found';
  await withPage(async (page) => {
    await loaded(page);
    assert.match(await text(page, '#pinfo'), /No source knows this product/);
    assert.match(await text(page, '.pinfo-sources'), /Icecat: does not know this product/);
    status = 'setup';
    await page.goto(page.url().replace('X1', 'X2')); // X1's answer is remembered
    await loaded(page);
    assert.match(await text(page, '#pinfo'), /No source could say what this is/);
    assert.match(await text(page, '.pinfo-sources'), /Icecat: not set up/);
  }, { path: '?info=&brand=Acme&model=X1', icecat: () => ({ status }) });
});

test('no document at any source: the web search for the manual is offered once everyone has answered', { skip }, async () => {
  await withPage(async (page) => {
    await loaded(page);
    assert.match(await text(page, '#pinfo .idocs'), /No manual found/);
    assert.match(await page.getAttribute('#pinfo .idocs-none a', 'href'), /^https:\/\/duckduckgo\.com\/\?q=Acme%20X1/);
  }, { path: '?info=&brand=Acme&model=X1', icecat: () => ({ status: 'not_found' }) });
});

test('phone and desktop widths: no sideways scrolling; documents come from ProductDocs', { skip }, async () => {
  for (const width of [390, 1280]) {
    await withPage(async (page) => {
      await page.evaluate(() => {
        window.ProductDocs.render = (docs, what) => { const d = document.createElement('div'); d.id = 'docs-probe'; d.textContent = `${docs.length} ${docs[0].source} ${what.model}`; return d; };
      });
      await search(page, 'airfryer');
      await settled(page);
      await page.click(`${rowA} .dbtn`);
      await loaded(page);
      assert.equal(await text(page, '#docs-probe'), '1 Icecat NA352/00');
      await page.click('details.pinfo-block summary');
      assert.equal(await noScrollX(page), true, `no horizontal scroll at ${width}`);
      if (process.env.BRMCP_SHOTS) await page.screenshot({ path: `${process.env.BRMCP_SHOTS}/mock-${width}.png`, fullPage: true });
    }, { viewport: { width, height: 844 }, scheme: width === 390 ? 'dark' : 'light' });
  }
});
