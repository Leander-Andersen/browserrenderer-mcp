// The lookup page in a real browser: a scanned or typed code (what it is, then its prices) and the grocery search.
// /ui/api/info and /ui/api/grocery are stood in by the protocol in the headers of info.mjs and grocery.mjs; compare is
// the real route over the shop mock. Needs playwright-core and a Chromium; skipped without.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import vm from 'node:vm';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { createInfo } from '../gateway/info.mjs';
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
vm.runInNewContext(fs.readFileSync(new URL('../gateway/ui/grocery.js', import.meta.url), 'utf8'), box);
vm.runInNewContext(fs.readFileSync(new URL('../gateway/ui/info.js', import.meta.url), 'utf8'), box);
const { dateText, cheapest } = box.Grocery;
const { ago } = box.ProductInfo;

test('price dates in plain words; only a current price can be the cheapest; how long ago an answer was checked', () => {
  const now = new Date(2026, 11, 22, 10).getTime();
  assert.equal(dateText('2026-12-22', now), 'today');
  assert.equal(dateText('2026-12-21', now), 'yesterday');
  assert.equal(dateText('2023-04-14', now), '14 Apr 2023');
  assert.equal(dateText('', now), '');
  assert.equal(dateText('soon', now), '');
  assert.equal(cheapest([{ price: 30, old: false }, { price: 10, old: true }, { price: null, old: false }]), 30);
  assert.equal(cheapest([{ price: 10, old: true }]), null);
  const at = (min) => new Date(now - min * 60000).toISOString();
  assert.deepEqual([4, 12, 200, 4000].map((m) => ago(at(m), now)), ['', '12 min ago', '3 h ago', '2 days ago']);
});

const A = CATALOGUE[0];
const FOOD = '7038010000737';
const NOBODY = '4006381333931';
const today = new Date().toISOString().slice(0, 10);
const price = (store, p, extra = {}) => ({ store, code: FOOD, price: p, unitPrice: p === null ? null : p * 4, date: today, url: 'https://kassal.app/vare/1', old: false, ...extra });
const PRICES = [price('Kiwi', 21.9), price('Meny <b>', 29.5, { url: 'javascript:alert(1)' }), price('Spar', 18, { old: true, date: '2023-04-14' }), price('Joker', null, { date: '' })];
const FOOD_INFO = { name: 'Lettmelk 1,0 % 1 l', brand: 'Tine', mpn: 'T-100', category: 'Milk', gtins: [FOOD], images: [], specGroups: [{ name: 'Ingredients', rows: [['Ingredients', 'Milk, vitamin D']] }], docs: [] };

const plan = (kind, prices, ...ask) => ({ plan: { kind, prices, ask } });
const got = (source, label, status, extra = {}) => ({ source, label, status, ...extra });
const done = (known = true) => ({ done: true, known });
const SHOPS = ['shop:elkjop', 'shop:komplett', 'shop:proshop', 'shop:power'];
const offer = (site, p, mpn = A.mpn || 'NA352/00') => got(`shop:${site}`, site, p === null ? 'not_found' : 'ok', {
  offer: p === null ? { site, status: 'not_found' } : { site, status: 'ok', product: { name: 'Philips dual basket airfryer 9L', mpn, ean: A.ean, price: p, before: null, inStock: true, stock: 'In stock', url: `https://www.${site}.no/p/1` } },
  ...(p === null ? {} : { info: { name: 'Philips dual basket airfryer 9L', brand: 'Philips', mpn, gtins: [A.ean] } }),
});

const foodLines = (extra = {}) => [
  got('openfacts', 'Open Food Facts', 'ok', { info: FOOD_INFO, ...extra }), got('icecat', 'Icecat', 'not_found'),
  plan('food', 'grocery', 'kassalapp'),
  got('kassalapp', 'Kassalapp', 'ok', { prices: PRICES, ...extra }),
  done(),
];
const elLines = () => [
  got('openfacts', 'Open Products Facts', 'not_found'), got('icecat', 'Icecat', 'ok', { info: { name: 'Philips Airfryer NA352/00', brand: 'Philips', mpn: 'NA352/00', gtins: [A.ean] } }),
  plan('electronics', 'shops', ...SHOPS),
  offer('power', 1290), offer('komplett', 990), offer('proshop', 1100), offer('elkjop', null),
  done(),
];

const ITEMS = (page) => Array.from({ length: 25 }, (_, i) => {
  const n = (page - 1) * 25 + i + 1;
  if (n === 2) return { code: FOOD, name: 'Item 2 no price', brand: '', category: '', price: null, unitPrice: null, store: null, date: '', old: false };
  if (n === 3) return { code: FOOD, name: 'Item 3 old', brand: 'Tine', category: '', price: 12, unitPrice: null, store: 'Spar', date: '2023-04-14', old: true };
  return { code: FOOD, name: `Item ${n}`, brand: 'Tine', category: 'Milk', price: 20 + n, unitPrice: null, store: 'Kiwi', date: today, old: false };
});

// answer(params) -> lines, or an async function (write) that writes them when it likes
async function withPage(fn, opts = {}) {
  const up = checkMock({});
  const asked = { info: [], grocery: [], compare: [], shopCalls: [] };
  const call = up.call.bind(up);
  up.call = async (slot, name, args) => {
    const P = JSON.parse(/const P = (\{.*\});\n/.exec(args.code)[1]);
    asked.shopCalls.push(P);
    if (!P.prisjakt) return call(slot, name, args);
    const prisjakt = { status: 'ok', ms: 1, detail: { low: 500, shops: 7, url: 'https://www.prisjakt.no/p/1' } };
    return { content: [{ type: 'text', text: `### Result\n${JSON.stringify({ v: 1, ms: 1, sites: {}, prisjakt })}\n### Ran Playwright code\n` }] };
  };
  const answer = opts.answer || ((p) => (p.get('code') === FOOD ? foodLines() : p.get('code') === A.ean ? elLines() : []));
  const info = {
    async handle(params, ctx) {
      asked.info.push(Object.fromEntries(params));
      if (opts.info) return opts.info.handle(params, ctx);
      ctx.res.writeHead(200, { 'content-type': 'application/x-ndjson' });
      const write = (o) => ctx.res.write(`${JSON.stringify(o)}\n`);
      const a = answer(params);
      if (typeof a === 'function') await a(write); else a.forEach(write);
      ctx.res.end();
    },
  };
  const grocery = {
    ready: opts.grocery !== false,
    async handle(params, ctx) {
      asked.grocery.push(Object.fromEntries(params));
      const page = Number(params.get('page') || 1);
      return ctx.json(200, params.get('q') === 'nothing' ? { status: 'ok', items: [], more: false } : { status: 'ok', items: ITEMS(page), more: page < 2 });
    },
  };
  const ui = createUi({ ui: { enabled: true, authOff: true }, upstream: up, log: () => {}, info, grocery });
  const srv = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/ui/api/compare') asked.compare.push(url.search);
    if (ui.owns(url.pathname)) ui.handle(req, res, url).catch(() => res.end()); else { res.writeHead(404); res.end(); }
  });
  srv.listen(0, '127.0.0.1');
  await once(srv, 'listening');
  const base = `http://127.0.0.1:${srv.address().port}/`;
  const browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--no-sandbox'] });
  try {
    const page = await (await browser.newContext({ viewport: opts.viewport || { width: 1200, height: 900 } })).newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    await page.goto(base + (opts.path || ''));
    await fn(page, { asked, base });
    assert.deepEqual(errors, [], 'no page errors or console errors');
  } finally { await browser.close(); srv.closeAllConnections(); srv.close(); }
}
const search = async (page, text) => { await page.fill('#q', text); await page.press('#q', 'Enter'); };
const loaded = (page) => page.waitForFunction(() => !document.querySelector('#pinfo').hidden && document.querySelector('#pinfo').getAttribute('aria-busy') === 'false');
const text = (page, sel) => page.$eval(sel, (n) => n.textContent.replace(/\u00a0/g, ' '));
const visible = (page, sel) => page.$eval(sel, (n) => n.getClientRects().length > 0);
const noScrollX = async (page, what) => assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), true, `no sideways scroll: ${what}`);
const inView = (page, sel) => page.$eval(sel, (n) => { const r = n.getBoundingClientRect(); return r.top >= 0 && r.bottom <= window.innerHeight; });

test('food: one request, the details and a grocery price table, and no shop is asked', { skip }, async () => {
  await withPage(async (page, h) => {
    await search(page, FOOD);
    await loaded(page);
    assert.equal(await text(page, 'h1'), 'Look up');
    assert.match(await text(page, '#pinfo-h'), /Lettmelk/);
    const rows = await page.$$eval('.gprice', (l) => l.map((x) => ({ text: x.textContent, best: x.classList.contains('best'), old: x.classList.contains('old'), link: x.querySelector('a')?.href || '', date: x.querySelector('time')?.getAttribute('datetime') || '' })));
    assert.deepEqual(rows.map((r) => r.best), [true, false, false, false]);
    assert.match(rows[0].text.replace(/\u00a0/g, ' '), /Kiwi Cheapest21,90 kr.*today · Unit price 87,60 kr/);
    assert.match(rows[1].text, /Meny <b>/, 'a store name is text, never markup');
    assert.equal(rows[1].link, '', 'only https links');
    assert.deepEqual([rows[2].old, rows[2].date], [true, '2023-04-14']);
    assert.match(rows[2].text, /14 Apr 2023/);
    assert.match(rows[3].text, /Joker.*sold here, no price/);
    assert.doesNotMatch(await text(page, '.pinfo-price'), /null|NaN|0 kr\b(?<![1-9] ?0 kr)/);
    assert.doesNotMatch(await text(page, '.pinfo-facts'), /Model|T-100/, 'food shows no model');
    assert.match(await text(page, '.pinfo-facts'), /Codes?.*7038010000737/);
    assert.ok(await page.$('.pinfo-facts .barcode svg'), 'the barcode stays');
    assert.match(await text(page, '.pinfo-block'), /Milk, vitamin D/);
    assert.equal(await page.$('#pinfo .idocs'), null, 'no search for a manual');
    assert.equal(await page.$('.pinfo-act button'), null);
    assert.equal(await visible(page, '#results'), false);
    assert.equal(await page.$('.pinfo-age button'), null);
    assert.deepEqual(await page.$$eval('.pinfo-sources li', (l) => l.map((x) => x.dataset.source)), ['icecat', 'openfacts', 'kassalapp'], 'only places that were asked');
    assert.match(await text(page, '.pinfo-sources'), /Open Food Facts: found/);
    assert.deepEqual(h.asked.info, [{ code: FOOD }]);
    assert.equal(h.asked.compare.length, 0);
    assert.equal(h.asked.shopCalls.length, 0);
    assert.equal(new URL(page.url()).search, `?q=${FOOD}`);
    await page.keyboard.press('e');
    await page.click('#pinfo .backbar button');
    await page.waitForFunction(() => document.querySelector('#pinfo').hidden);
    assert.equal(await visible(page, '#results'), false);
  });
});

test('only old prices: all shown with their dates and none marked; no price at all is said plainly', { skip }, async () => {
  let prices = [price('Spar', 18, { old: true, date: '2023-04-14' })];
  await withPage(async (page) => {
    await search(page, FOOD);
    await loaded(page);
    assert.equal(await page.$$eval('.gprice', (l) => l.length), 1);
    assert.equal(await page.$('.gprice.best'), null);
    assert.equal(await visible(page, '.gprice'), true);
    prices = [];
    await search(page, FOOD);
    await page.waitForFunction(() => /No grocery price found/.test(document.querySelector('.pinfo-price')?.textContent));
  }, { answer: () => [plan('food', 'grocery', 'kassalapp'), got('kassalapp', 'Kassalapp', 'ok', { info: FOOD_INFO, prices }), done()] });
});

test('electronics: the shop table is filled from the one stream, without a compare request', { skip }, async () => {
  await withPage(async (page, h) => {
    await search(page, A.ean);
    await loaded(page);
    assert.equal(await text(page, '#best-val'), '990 kr');
    assert.equal(await text(page, '#model-val'), 'NA352/00');
    assert.match(await text(page, '#rows > li.best'), /Komplett.*Cheapest/);
    assert.equal(await page.$eval('#rows > li[data-site="elkjop"]', (l) => l.dataset.state), 'not_found');
    assert.equal(await visible(page, '#details'), false);
    assert.equal(await visible(page, '#results .b-name'), false);
    assert.equal(h.asked.compare.length, 0);
    assert.equal(h.asked.info.length, 1);
    await page.keyboard.press('j');
    await page.keyboard.press('j'); // Elkjøp's row has no price: the next one
    await page.keyboard.press('c');
    await page.waitForFunction(() => /Copied price/.test(document.querySelector('#prod-foot').textContent));
    // Elkjøp had nothing under the code: it is asked by model number, as after a comparison
    await page.waitForFunction(() => document.querySelector('#rows > li[data-site="elkjop"]').dataset.state !== 'checking');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelector('#pinfo').hidden);
    assert.equal(await visible(page, '#results'), false);
    assert.equal(await page.$eval('#results', (n) => n.nextElementSibling.id), 'pinfo', 'the table went back to its place');
  });
});

test('Prisjakt ticked: only its row is asked for, after the stream', { skip }, async () => {
  await withPage(async (page, h) => {
    await page.check('#pj');
    await search(page, A.ean);
    await loaded(page);
    await page.waitForSelector('#rows > li[data-site="prisjakt"][data-state="ok"]');
    assert.equal(await text(page, '#best-val'), '500 kr');
    assert.equal(h.asked.compare.length, 1);
    assert.match(h.asked.compare[0], new RegExp(`code=${A.ean}&prisjakt=1`));
    assert.equal(await text(page, '#rows > li[data-site="komplett"] .c-price .now'), '990 kr', 'the shop rows keep what the stream said');
  });
});

test('the plan changes: no shop rows before it says shops; the price part waits', { skip }, async () => {
  let go;
  const gate = new Promise((r) => { go = r; });
  await withPage(async (page, h) => {
    await search(page, A.ean);
    await page.waitForFunction(() => /Looking for prices/.test(document.querySelector('.pinfo-price')?.textContent));
    assert.equal(await page.$$eval('#rows > li', (l) => l.length), 0);
    assert.equal(await visible(page, '#results'), false);
    go();
    await loaded(page);
    assert.equal(await visible(page, '#results'), true);
    assert.equal(await visible(page, '.gbox'), false);
    assert.equal(h.asked.compare.length, 0);
  }, {
    answer: () => async (write) => {
      write(got('openfacts', 'Open Food Facts', 'not_found'));
      write(plan('unknown', 'grocery', 'kassalapp'));
      await gate;
      write(got('kassalapp', 'Kassalapp', 'not_found'));
      elLines().slice(2).forEach(write);
    },
  });
});

test('nobody knows the code: said plainly with two places left to look, and no price part', { skip }, async () => {
  await withPage(async (page) => {
    await search(page, NOBODY);
    await loaded(page);
    assert.match(await text(page, '#pinfo'), /Nobody knows this code\. Check it for a typo\./);
    const links = await page.$$eval('#pinfo .foot a', (l) => l.map((a) => [a.textContent, a.href, a.rel]));
    assert.deepEqual(links.map((l) => l.slice(0, 2)), [
      ['Look it up at GS1', `https://www.gs1.org/services/verified-by-gs1/results?gtin=0${NOBODY}`],
      ['Search the web for the code', `https://duckduckgo.com/?q=${NOBODY}`],
    ]);
    assert.equal(await visible(page, '.gp-wait'), false);
    assert.equal(await visible(page, '.gbox'), false);
    assert.equal(await visible(page, '#results'), false);
  }, {
    answer: () => [
      got('openfacts', 'Open Food Facts', 'not_found'), got('icecat', 'Icecat', 'not_found'),
      plan('unknown', 'shops', ...SHOPS), offer('power', null), offer('komplett', null), offer('proshop', null), offer('elkjop', null),
      plan('unknown', 'none', 'upcitemdb'), got('upcitemdb', 'UPCitemdb', 'not_found'), done(false),
    ],
  });
});

test('an old saved answer says when it was checked; Refresh asks once with fresh=1; reopening shows no placeholders', { skip }, async () => {
  const at = new Date(Date.now() - 3 * 3600000).toISOString();
  await withPage(async (page, h) => {
    await search(page, FOOD);
    await loaded(page);
    assert.match(await text(page, '.pinfo-age'), /Checked 3 h ago/);
    await page.click('.pinfo-age button');
    await page.waitForFunction(() => document.querySelector('#pinfo').getAttribute('aria-busy') === 'false' && !document.querySelector('.pinfo-age button'));
    assert.deepEqual(h.asked.info, [{ code: FOOD }, { code: FOOD, fresh: '1' }]);
    // the same product again: an answer that comes at once never shows the loading state
    await page.evaluate(() => {
      window.flashed = 0;
      new MutationObserver(() => { for (const n of document.querySelectorAll('.pinfo-ph, .gp-wait')) if (getComputedStyle(n).visibility !== 'hidden' && n.getClientRects().length) window.flashed++; }).observe(document.body, { subtree: true, childList: true });
    });
    await search(page, FOOD);
    await loaded(page);
    assert.equal(await page.evaluate(() => window.flashed), 0);
    assert.equal(h.asked.info.at(-1).fresh, undefined);
  }, { answer: (p) => (p.get('fresh') ? foodLines() : foodLines({ at })) });
});

test('a grocery match can be corrected with a single click, including on sites without grocery name search', { skip }, async () => {
  const source = (id, result) => ({ id, label: id, lookup: async () => result });
  const info = createInfo({
    meter: { run: (id, fn) => fn() },
    icecat: source('icecat', { status: 'not_found' }),
    extraSources: [source('openfacts', { status: 'ok', kind: 'food', info: { name: 'Wrong grocery listing' } })],
    kassalapp: source('kassalapp', { status: 'setup' }),
  });
  await withPage(async (page, h) => {
    const selected = () => page.getAttribute('#kind [aria-checked="true"]', 'data-kind');
    await search(page, A.ean);
    await loaded(page);
    assert.equal(await selected(), 'auto');
    assert.equal(await text(page, '#pinfo-h'), 'Wrong grocery listing');
    assert.equal(h.asked.shopCalls.length, 0);

    await page.click('#kind [data-kind="el"]');
    await loaded(page);
    assert.equal(await selected(), 'el');
    assert.match(await text(page, '#pinfo-h'), /Philips/);
    assert.equal(await visible(page, '#results'), true);
    assert.doesNotMatch(await text(page, '.pinfo-sources'), /openfacts|kassalapp/);
    assert.equal(new URL(page.url()).searchParams.get('in'), 'el');
    assert.deepEqual(h.asked.info, [{ code: A.ean }, { code: A.ean, category: 'electronics' }]);
    await page.reload();
    await loaded(page);
    assert.equal(await selected(), 'el');
    assert.match(await text(page, '#pinfo-h'), /Philips/);

    await page.click('#kind [data-kind="food"]');
    await loaded(page);
    assert.equal(await text(page, '#pinfo-h'), 'Wrong grocery listing');
    assert.equal(await visible(page, '#results'), false);
    assert.doesNotMatch(await text(page, '.pinfo-sources'), /icecat|Komplett/);
    assert.deepEqual(h.asked.info.at(-1), { code: A.ean, category: 'grocery' });
    await page.goBack();
    await page.waitForSelector('#results:not([hidden])');
    assert.equal(await selected(), 'el');

    await page.click('#kind [data-kind="auto"]');
    await loaded(page);
    assert.equal(await text(page, '#pinfo-h'), 'Wrong grocery listing');
    assert.deepEqual(h.asked.info.at(-1), { code: A.ean });
    assert.equal(new URL(page.url()).searchParams.has('in'), false);
  }, { info, grocery: false });
});

test('words: the switch, the grocery list, Load more, Back, Forward, a shared link and Alt+G', { skip }, async () => {
  await withPage(async (page, h) => {
    await page.waitForSelector('#kind:not([hidden])');
    assert.ok(await page.$$eval('#kind button', (b) => b.every((x) => x.getBoundingClientRect().height >= 44)));
    await page.focus('#kind button[aria-checked="true"]');
    assert.equal(await page.getAttribute('#kind :focus', 'data-kind'), 'auto');
    await page.keyboard.press('ArrowRight');
    assert.equal(await page.getAttribute('#kind :focus', 'data-kind'), 'el');
    await page.keyboard.press('ArrowRight');
    assert.equal(await page.$eval('#kind [data-kind="food"]', (b) => b.getAttribute('aria-checked') === 'true' && b === document.activeElement), true);
    assert.equal(await visible(page, '#shop'), false);
    assert.equal(await visible(page, '#out'), false);
    assert.equal(await visible(page, '#cat-panel'), false);
    assert.equal(await visible(page, '#brand-panel'), false);
    assert.equal(await visible(page, '#ctype'), true);
    await search(page, 'airfryer');
    await page.waitForSelector('#groc-list > li');
    assert.equal(new URL(page.url()).search, '?q=airfryer&in=food');
    assert.match(await text(page, '#groc-list > li:nth-child(1)'), /Item 1Tine21 krat Kiwi · today/);
    assert.equal(await text(page, '#groc-list > li:nth-child(2)'), 'Item 2 no price', 'no price or store: neither "0 kr" nor "null"');
    assert.match(await text(page, '#groc-list > li:nth-child(3)'), /14 Apr 2023/);
    await page.click('#groc-more');
    await page.waitForFunction(() => document.querySelectorAll('#groc-list > li').length === 50);
    assert.equal(await visible(page, '#groc-more'), false);
    assert.deepEqual(h.asked.grocery, [{ q: 'airfryer', page: '1' }, { q: 'airfryer', page: '2' }]);

    await page.locator('#groc-list > li').nth(30).scrollIntoViewIfNeeded();
    const y = await page.evaluate(() => window.scrollY);
    await page.locator('#groc-list > li').nth(30).click();
    await loaded(page);
    assert.match(page.url(), new RegExp(`\\?q=airfryer&in=food#/p/${FOOD}$`));
    assert.match(await text(page, '.gprices'), /Kiwi/);
    assert.deepEqual(h.asked.info.at(-1), { code: FOOD, category: 'grocery' });
    assert.equal(await visible(page, '#groc'), false);
    await page.goBack();
    await page.waitForFunction(() => !document.querySelector('#groc').hidden && document.querySelector('#pinfo').hidden);
    assert.equal(await page.$$eval('#groc-list > li', (l) => l.length), 50, 'the list as it was');
    assert.equal(await page.evaluate(() => window.scrollY), y);
    assert.equal(await page.evaluate(() => document.activeElement.textContent.startsWith('Item 31')), true);
    assert.equal(h.asked.grocery.length, 2, 'no new search');
    await page.goForward();
    await loaded(page);
    await page.click('#pinfo .backbar button');
    await page.waitForFunction(() => !document.querySelector('#groc').hidden);

    // a shared link restores the switch, the list and, with #/p/, the product
    await page.evaluate(() => localStorage.clear());
    await page.goto(`${h.base}?q=airfryer&in=food`);
    await page.waitForSelector('#groc-list > li');
    assert.equal(await page.$eval('#kind [data-kind="food"]', (b) => b.getAttribute('aria-checked')), 'true');
    await page.goto(`${h.base}?q=airfryer&in=food#/p/${FOOD}`);
    await page.reload();
    await loaded(page);
    assert.match(await text(page, '#pinfo-h'), /Lettmelk/);
    await page.click('#pinfo .backbar button');
    await page.waitForSelector('#groc-list > li');

    // changing the switch with words in the box searches again
    const before = h.asked.grocery.length;
    await page.keyboard.press('Alt+g');
    await page.waitForSelector('#cands:not([hidden])');
    assert.equal(new URL(page.url()).search, '?q=airfryer');
    assert.equal(await visible(page, '#groc'), false);
    assert.equal(await visible(page, '#shop'), true);
    await page.click('#kind [data-kind="food"]');
    await page.waitForSelector('#groc-list > li');
    assert.equal(h.asked.grocery.length, before + 1);
    await search(page, 'nothing');
    await page.waitForFunction(() => /Nothing found/.test(document.querySelector('#note').textContent));
    assert.equal(await visible(page, '#groc'), false);
    await page.click('#help-btn');
    assert.match(await text(page, '#help'), /Alt\+G/);
  });
});

test('without the grocery search on the server the switch is hidden and words go to the shops', { skip }, async () => {
  await withPage(async (page, h) => {
    await search(page, 'airfryer');
    await page.waitForSelector('#cands-list > li');
    assert.equal(await visible(page, '#kind'), false);
    await page.keyboard.press('Alt+g');
    assert.equal(h.asked.grocery.length, 0);
  }, { grocery: false, path: '?q=x&in=food' });
});

test('phone: nothing scrolls sideways at 360 px; name and first price are on the first screen at 390x844', { skip }, async () => {
  for (const [width, height] of [[360, 760], [390, 844]]) {
    await withPage(async (page) => {
      await page.waitForSelector('#kind:not([hidden])');
      await search(page, A.ean);
      await loaded(page);
      await noScrollX(page, `shops ${width}`);
      if (width === 390) { assert.equal(await inView(page, '#pinfo-h'), true); assert.equal(await inView(page, '#best-val'), true, 'first price in view'); }
      if (process.env.BRMCP_SHOTS) await page.screenshot({ path: `${process.env.BRMCP_SHOTS}/lookup-shops-${width}.png` });
      await search(page, FOOD);
      await page.waitForSelector('.gprice');
      await loaded(page);
      await noScrollX(page, `food ${width}`);
      if (width === 390) { assert.equal(await inView(page, '#pinfo-h'), true); assert.equal(await inView(page, '.gprice .now'), true, 'first price in view'); }
      if (process.env.BRMCP_SHOTS) await page.screenshot({ path: `${process.env.BRMCP_SHOTS}/lookup-food-${width}.png` });
      await page.click('#kind [data-kind="food"]');
      await search(page, 'melk');
      await page.waitForSelector('#groc-list > li');
      await noScrollX(page, `list ${width}`);
      if (process.env.BRMCP_SHOTS) await page.screenshot({ path: `${process.env.BRMCP_SHOTS}/lookup-list-${width}.png` });
    }, { viewport: { width, height } });
  }
});
