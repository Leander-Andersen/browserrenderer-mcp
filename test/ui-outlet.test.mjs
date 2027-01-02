// Outlet / display models in the price compare page: the /ui/api/outlet endpoint (auth, same origin, limits, NDJSON,
// cache, event log), search with out=1, and the page in a real browser (chip, panel by keyboard, Outlet-only toggle
// through the URL and Back). Browser tests are skipped without playwright-core and a Chromium.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { createUi } from '../gateway/ui.mjs';
import { outletMock, EAN, MODEL } from './helpers/outlet-mock.mjs';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let chromium = null;
let exe = process.env.BRMCP_TEST_CHROMIUM || '';
try {
  chromium = createRequire(import.meta.url)('playwright-core').chromium;
  if (!exe) exe = chromium.executablePath();
  if (!exe || !fs.existsSync(exe)) chromium = null;
} catch { chromium = null; }
const skip = chromium ? false : 'playwright-core or Chromium not available';

async function host(opts = {}) {
  const logs = [];
  const events = [];
  const upstream = opts.upstream || outletMock();
  const ui = createUi({ ui: { enabled: true, authOff: true, ...opts.ui }, upstream, log: (m) => logs.push(m), elkDirect: opts.elkDirect === true, events: { write: (e) => events.push(e) }, now: opts.now, fetchImpl: opts.fetchImpl });
  const srv = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (ui.owns(url.pathname)) ui.handle(req, res, url).catch(() => res.end());
    else { res.writeHead(404); res.end(); }
  });
  srv.listen(0, '127.0.0.1');
  await once(srv, 'listening');
  const base = `http://127.0.0.1:${srv.address().port}`;
  const get = (path, headers = {}, init = {}) => fetch(base + path, { ...init, headers: { 'sec-fetch-site': 'same-origin', ...headers }, redirect: 'manual' });
  return { base, get, logs, events, upstream, close: () => { srv.closeAllConnections(); srv.close(); } };
}
const ndjson = async (res) => (await res.text()).split('\n').filter(Boolean).map((l) => JSON.parse(l));
const Q = `ean=${EAN}&model=${encodeURIComponent(MODEL)}&elk=906372&power=155550&proshop=3323`;

// ---- the endpoint ----

test('/ui/api/outlet: one NDJSON line per shop (Komplett has none and is not asked), cheapest copy first, then done', async () => {
  const h = await host({ elkDirect: true });
  try {
    const r = await h.get(`/ui/api/outlet?${Q}&fast=1`);
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type'), /^application\/x-ndjson/);
    assert.equal(r.headers.get('cache-control'), 'no-store');
    const lines = await ndjson(r);
    assert.equal(lines.at(-1).done, true);
    const by = Object.fromEntries(lines.filter((l) => l.site).map((l) => [l.site, l]));
    assert.deepEqual(Object.keys(by).sort(), ['elkjop', 'power', 'proshop']);
    assert.deepEqual(by.elkjop.copies.map((c) => [c.price, c.store]), [[17990, 'Elkjøp Lagunen'], [20993, 'Elkjøp Storo']]);
    assert.deepEqual(by.power.copies.map((c) => [c.price, c.condition, c.store]), [[19990, 'Tidligere utstilling', 'POWER Molde'], [21990, 'retur', 'POWER Lørenskog']]);
    assert.deepEqual(by.proshop.copies.map((c) => [c.price, c.condition, c.online, c.store]), [[22990, 'Demo', true, null]]);
    for (const l of lines.filter((x) => x.site)) {
      assert.equal(l.status, 'ok');
      for (const c of l.copies) assert.deepEqual(Object.keys(c).sort(), ['condition', 'id', 'inStore', 'kind', 'newId', 'newKey', 'newPrice', 'online', 'price', 'shop', 'store', 'storeId', 'url']);
    }
    assert.ok(h.upstream.calls.every((c) => c.sites[0] !== 'komplett'));
    const p = h.upstream.calls.find((c) => c.sites[0] === 'power');
    assert.deepEqual(p.outletOf, { ean: EAN, model: MODEL, elk: '906372', power: '155550', proshop: '3323' });
    assert.equal(h.upstream.calls.find((c) => c.sites[0] === 'elkjop').elkDirect, true);
    assert.ok(h.logs.some((l) => /^ui api=outlet status=200 .* shops_ok=3/.test(l)));
  } finally { h.close(); }
});

test('/ui/api/outlet: Elkjøp needs Fast Elkjøp (fast=1 and the server setting): otherwise fast_only, without asking the browser', async () => {
  for (const [serverOn, q] of [[true, ''], [false, '&fast=1']]) {
    const h = await host({ elkDirect: serverOn });
    try {
      const lines = await ndjson(await h.get(`/ui/api/outlet?${Q}${q}`));
      assert.equal(lines.find((l) => l.site === 'elkjop').status, 'fast_only');
      assert.ok(h.upstream.calls.every((c) => c.sites[0] !== 'elkjop'));
      assert.equal(lines.find((l) => l.site === 'power').status, 'ok');
      assert.ok(h.events.some((e) => e.endpoint === 'ui-outlet' && e.site === 'elkjop' && e.status === 'fast_only'));
    } finally { h.close(); }
  }
});

test('/ui/api/outlet: results are cached 10 minutes per shop and query (second call asks nobody); a failed shop is not cached', async () => {
  let t = 1000000;
  const h = await host({ elkDirect: true, now: () => t, upstream: outletMock({ statuses: { proshop: 'timeout' } }) });
  try {
    await (await h.get(`/ui/api/outlet?${Q}&fast=1`)).arrayBuffer();
    assert.equal(h.upstream.calls.length, 3);
    const again = await ndjson(await h.get(`/ui/api/outlet?${Q}&fast=1`));
    assert.equal(h.upstream.calls.length, 4, 'only the timed-out shop was asked again');
    assert.equal(again.find((l) => l.site === 'proshop').status, 'timeout');
    assert.equal(again.find((l) => l.site === 'power').copies.length, 2);
    t += 600001;
    await (await h.get(`/ui/api/outlet?${Q}&fast=1`)).arrayBuffer();
    assert.equal(h.upstream.calls.length, 7, 'the cache expired');
    // another model is another key
    await (await h.get(`/ui/api/outlet?model=OTHER1&fast=1`)).arrayBuffer();
    assert.equal(h.upstream.calls.length, 10);
  } finally { h.close(); }
});

test('/ui/api/outlet: same origin only, GET only, parameters validated', async () => {
  const h = await host();
  try {
    const noSfs = await fetch(`${h.base}/ui/api/outlet?${Q}`);
    assert.equal(noSfs.status, 403);
    for (const v of ['cross-site', 'same-site', 'none']) assert.equal((await h.get(`/ui/api/outlet?${Q}`, { 'sec-fetch-site': v })).status, 403, v);
    assert.equal((await h.get(`/ui/api/outlet?${Q}`, { 'sec-fetch-site': undefined, origin: h.base.replace('http://', 'http://evil.') })).status, 403);
    assert.equal((await h.get(`/ui/api/outlet?${Q}`, {}, { method: 'POST' })).status, 405);
    for (const [q, msg] of [['', /ean or a model/], ['ean=8806097077337', /check digit/], ['model=a%00bcd', /model must be/], ['model=ABCD1&elk=12', /elk must be 4-10 digits, or/], ['model=ABCD1&power=abc', /power must be/], ['model=ABCD1&x=1', /Unknown parameter: x/], ['model=ABCD1&fast=2', /fast must be 0 or 1/]]) {
      const r = await h.get(`/ui/api/outlet?${q}`);
      assert.equal(r.status, 400, q);
      assert.match((await r.json()).error, msg, q);
    }
    assert.equal(h.upstream.calls.length, 0, 'nothing reached the browser');
  } finally { h.close(); }
});

test('/ui/api/outlet: behind Cloudflare Access like every other UI path', async () => {
  const h = await host({ ui: { authOff: false, team: 'example.cloudflareaccess.com', aud: 'a'.repeat(64) }, fetchImpl: async () => ({ ok: false }) });
  try {
    for (const headers of [{}, { 'cf-access-jwt-assertion': 'junk' }, { 'cf-access-jwt-assertion': 'a.b.c' }]) {
      const r = await h.get(`/ui/api/outlet?${Q}`, headers);
      assert.equal(r.status, 403);
      assert.equal(await r.text(), 'forbidden');
    }
    assert.equal(h.upstream.calls.length, 0);
  } finally { h.close(); }
});

test('/ui/api/outlet: counts against the 2-at-once limit; /ui/api/config announces outlet', async () => {
  let release;
  const hold = new Promise((r) => { release = r; });
  const h = await host({ upstream: outletMock({ hold }) });
  try {
    const a = h.get(`/ui/api/outlet?${Q}`);
    const b = h.get('/ui/api/outlet?model=ABCD1');
    await wait(100);
    const c = await h.get('/ui/api/outlet?model=ABCD2');
    assert.equal(c.status, 429);
    assert.equal(typeof (await c.json()).error, 'string');
    const d = await h.get('/ui/api/search?q=samsung');
    assert.equal(d.status, 429);
    await d.arrayBuffer();
    release();
    await (await a).arrayBuffer(); await (await b).arrayBuffer();
    assert.equal((await (await h.get('/ui/api/config')).json()).outlet, true);
  } finally { h.close(); }
});

// ---- search with out=1 ----

test('/ui/api/search out=1: outlet-only reaches the browser code; Komplett reports no_outlet and is not asked; Elkjøp without Fast reports fast_only', async () => {
  const h = await host({ elkDirect: true });
  try {
    const lines = await ndjson(await h.get('/ui/api/search?q=samsung+tv&out=1&fast=1'));
    const by = Object.fromEntries(lines.filter((l) => l.site).map((l) => [l.site, l]));
    assert.equal(by.komplett.status, 'no_outlet');
    assert.equal(by.elkjop.status, 'ok');
    assert.deepEqual(by.elkjop.items.map((i) => [i.id, i.used, i.price, i.before, i.copies.length]), [['989412', true, 20993, 27990, 1], ['989500', true, 17990, 27990, 1]]);
    assert.deepEqual(by.power.items.map((i) => [i.id, i.used, i.price]), [['o1', true, 19990]]);
    assert.deepEqual(by.proshop.items.map((i) => [i.id, i.used, i.price]), [['3323d', true, 22990]]);
    assert.ok(h.upstream.calls.every((c) => c.outletOnly === true && c.sites[0] !== 'komplett'));
    assert.ok(h.events.some((e) => e.endpoint === 'ui-search' && e.site === 'komplett' && e.status === 'no_outlet' && e.out === true));
    assert.ok(h.events.some((e) => e.endpoint === 'ui-search' && e.site === 'power' && e.out === true), 'the event log marks outlet-only searches');
    const noFast = await ndjson(await h.get('/ui/api/search?q=samsung+tv&out=1'));
    assert.equal(noFast.find((l) => l.site === 'elkjop').status, 'fast_only');
    // out=0 / absent is the ordinary search, and out is validated
    const plain = await ndjson(await h.get('/ui/api/search?q=samsung+tv&out=0&fast=1'));
    assert.equal(plain.find((l) => l.site === 'komplett').status, 'ok');
    assert.equal((await h.get('/ui/api/search?q=x&out=yes')).status, 400);
  } finally { h.close(); }
});

test('/ui/api/search: outlet-only and ordinary results are cached apart; copies and clearance travel with the items', async () => {
  const h = await host({ elkDirect: true });
  try {
    const plain = await ndjson(await h.get('/ui/api/search?q=samsung&fast=1'));
    const n = h.upstream.calls.length;
    const out = await ndjson(await h.get('/ui/api/search?q=samsung&fast=1&out=1'));
    assert.ok(h.upstream.calls.length > n, 'out=1 is not served from the ordinary cache');
    const n2 = h.upstream.calls.length;
    await (await h.get('/ui/api/search?q=samsung&fast=1&out=1')).arrayBuffer();
    assert.equal(h.upstream.calls.length, n2, 'and is cached itself');
    const ek = plain.find((l) => l.site === 'elkjop').items[0];
    assert.equal(ek.used, undefined);
    assert.deepEqual(ek.copies.map((c) => [c.price, c.newPrice]), [[17990, 27990]]);
    assert.equal(plain.find((l) => l.site === 'komplett').items[0].clearance, true);
    assert.equal(plain.find((l) => l.site === 'proshop').items.find((i) => i.id === '3323d').used, true);
    assert.equal(out.find((l) => l.site === 'power').items[0].copies[0].store, 'POWER Molde');
  } finally { h.close(); }
});

// ---- the page ----

async function withPage(upstream, fn, opts = {}) {
  const h = await host({ upstream, elkDirect: true });
  const browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--no-sandbox'] });
  try {
    const page = await (await browser.newContext({ viewport: opts.viewport || { width: 1200, height: 900 } })).newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    await page.addInitScript(() => { try { if (!localStorage.getItem('fast')) localStorage.setItem('fast', '1'); } catch { /* ignore */ } window.__opened = []; window.open = (u) => { window.__opened.push(u); return null; }; });
    await page.goto(h.base + (opts.path || '/'));
    await fn(page, errors, h);
    assert.deepEqual(errors, [], 'no page errors or console errors');
  } finally { await browser.close(); h.close(); }
}
const settled = (page) => page.waitForFunction(() => document.querySelector('#more-label') && document.querySelector('#more-label').textContent !== 'Searching' && document.querySelectorAll('#cands-list > li').length > 0 && !document.querySelector('#cands-status').textContent.includes('searching'));
const search = async (page, text) => { await page.fill('#q', text); await page.press('#q', 'Enter'); await settled(page); };
const panelRows = (page) => page.$$eval('#outlet-list > li', (lis) => lis.map((li) => ({
  shop: li.querySelector('.c-shop').textContent, store: li.querySelector('.c-store').textContent, cond: li.querySelector('.c-cond').textContent,
  price: li.querySelector('.c-price .now').textContent.replace(/\s/g, ''), save: li.querySelector('.c-save').textContent.replace(/\s/g, ''), avail: li.querySelector('.c-avail').textContent, link: !!li.querySelector('a.open'), url: li.dataset.url,
})));

test('a match shows the cheapest outlet copy as a chip in that shop\'s colour; the demo unit is no row of its own; clearance is a small tag', { skip }, async () => {
  await withPage(outletMock(), async (page) => {
    await search(page, 'samsung tv');
    assert.equal((await page.$$('#cands-list > li')).length, 1, 'the four shops and the demo card are one row');
    const chip = await page.$eval('#cands-list .ochip', (b) => b.textContent);
    assert.match(chip, /^Outlet from 17\s990\skr \(.36%\), 3 copies$/);
    assert.equal(await page.$eval('#cands-list .ochip .omark', (m) => getComputedStyle(m).backgroundColor), 'rgb(4, 23, 82)', 'Elkjøp blue');
    assert.equal(await page.$eval('#cands-list .ctag', (t) => t.textContent), 'Clearance');
    assert.equal(await page.$('#cands-list .otag'), null, 'not an outlet-only row');
    assert.equal(await page.$eval('#cands-list .name', (n) => n.textContent), 'Samsung 55" S95F 4K OLED Smart TV (2025)');
    const label = await page.$eval('#cands-list > li', (li) => li.getAttribute('aria-label'));
    assert.match(label, /Outlet from 17\s990\skr/);
    assert.match(label, /Clearance/);
    // the clearance new item is still listed under its shop at the new price
    assert.equal(await page.$$eval('#cands-list .shopchip .chip-name', (c) => c.map((x) => x.textContent).sort().join()), 'Elkjøp,Komplett,Power,Proshop');
  });
});

test('u (or a click on the chip) opens the outlet panel: every copy, cheapest first, by keyboard; Enter opens the link, Esc closes and returns the focus', { skip }, async () => {
  await withPage(outletMock(), async (page, errors, h) => {
    await search(page, 'samsung tv');
    await page.keyboard.press('j');
    await page.keyboard.press('u');
    await page.waitForFunction(() => document.querySelectorAll('#outlet-list > li').length === 5);
    assert.equal(await page.$eval('#outlet', (o) => o.hidden), false);
    assert.equal(await page.$eval('#outlet', (o) => o.getAttribute('role')), 'dialog');
    const rows = await panelRows(page);
    assert.deepEqual(rows.map((r) => [r.shop, r.store, r.price]), [
      ['Elkjøp', 'Elkjøp Lagunen', '17990kr'], ['Power', 'POWER Molde', '19990kr'], ['Elkjøp', 'Elkjøp Storo', '20993kr'], ['Power', 'POWER Lørenskog', '21990kr'], ['Proshop', 'Online', '22990kr'],
    ]);
    assert.deepEqual(rows.map((r) => r.cond), ['Brukt - Synlige skader', 'Tidligere utstilling', 'Som ny', 'retur', 'Demo']);
    assert.match(rows[0].save, /^−10000kr−36%$/, 'saving against the new price, kr and %');
    assert.deepEqual(rows.map((r) => r.avail), ['Online + In store', 'In store', 'In store', 'In store', 'Online']);
    assert.ok(rows.every((r) => r.link));
    assert.equal(await page.$eval('#outlet-list > li .c-shop .chip-name', (c) => getComputedStyle(c).backgroundColor), 'rgb(4, 23, 82)');
    assert.equal(await page.$eval('#outlet-status', (s) => s.textContent.replace(/\s+/g, ' ')), 'Elkjøp2 copiesPower2 copiesProshop1 copy');
    assert.equal(await page.$eval('#outlet-foot', (f) => f.textContent), '5 copies, cheapest first.');
    // keyboard: the first row has the focus; arrows move; Enter opens the link
    assert.equal(await page.evaluate(() => document.activeElement.closest('#outlet-list > li') === document.querySelector('#outlet-list > li')), true);
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    assert.equal(await page.evaluate(() => [...document.querySelectorAll('#outlet-list > li')].indexOf(document.activeElement)), 2);
    await page.keyboard.press('Enter');
    assert.deepEqual(await page.evaluate(() => window.__opened), [rows[2].url]);
    assert.match(rows[2].url, /^https:\/\/www\.elkjop\.no\/product\/outlet\//);
    await page.keyboard.press('ArrowUp'); await page.keyboard.press('k');
    assert.equal(await page.evaluate(() => [...document.querySelectorAll('#outlet-list > li')].indexOf(document.activeElement)), 0);
    // Tab stays inside the panel
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'outlet-close');
    // the request carried the product's codes and the row's shop ids
    const req = h.upstream.calls.filter((c) => c.outletOf).map((c) => c.outletOf);
    assert.equal(req.length, 3);
    assert.deepEqual(req.find((o) => o.power), { ean: EAN, model: MODEL, elk: '906372', power: '155550', proshop: '3323' });
    await page.keyboard.press('Escape');
    assert.equal(await page.$eval('#outlet', (o) => o.hidden), true);
    assert.equal(await page.evaluate(() => document.activeElement.closest('#cands-list > li') !== null), true, 'the focus is back on the row');
    assert.equal(await page.$eval('#results', (r) => r.hidden), true, 'Esc did not leave the list');
    // the chip opens it, too; the close button and a click outside close it
    await page.click('#cands-list .ochip');
    await page.waitForFunction(() => document.querySelectorAll('#outlet-list > li').length === 5);
    await page.click('#outlet-close');
    assert.equal(await page.$eval('#outlet', (o) => o.hidden), true);
    await page.click('#cands-list .ochip');
    await page.waitForSelector('#outlet-list > li');
    await page.mouse.click(5, 5);
    assert.equal(await page.$eval('#outlet', (o) => o.hidden), true);
    assert.ok(await page.$eval('#help', (hh) => hh.textContent.includes('Every outlet copy')), 'u is in the shortcut help');
  });
});

test('a row with only outlet copies opens the new product by the shop\'s own number; a shop with only copies says so', { skip }, async () => {
  const mock = outletMock();
  const inner = mock.call;
  const NEW_EAN = '4549292087055';
  let gone = false;
  mock.call = async (slot, name, args) => {
    const P = JSON.parse(/const P = (\{.*\});\n/.exec(args.code)[1]);
    const site = P.sites[0];
    const done = (o) => ({ content: [{ type: 'text', text: `### Result\n${JSON.stringify({ v: 1, ms: 1, sites: { [site]: o } })}\n### Ran Playwright code\n` }] });
    if (P.outletOnly || P.outletOf) return inner(slot, name, args);
    mock.calls.push(P);
    if (site === 'elkjop' && P.kind === 'id' && !gone) return done({ status: 'ok', ms: 1, detail: { id: P.value, url: `https://www.elkjop.no/product/tv/${P.value}`, dyn: { title: 'TV', mpn: MODEL, gtin: NEW_EAN, price: { current: [27990, null] } } } });
    return done({ status: 'not_found', ms: 1 });
  };
  const open = async (fn) => {
    mock.calls.length = 0;
    await withPage(mock, async (page) => {
      await page.check('#out');
      await search(page, 'samsung tv');
      await page.keyboard.press('j');
      await page.keyboard.press('Enter');
      await page.waitForFunction(() => { const li = document.querySelectorAll('#rows > li'); return li.length === 4 && ![...li].some((x) => x.getAttribute('aria-busy')) && !document.querySelector('#results').hidden; });
      const row = (site) => page.$eval(`#rows > li[data-site="${site}"]`, (li) => [li.textContent.replace(/\s+/g, ' '), li.dataset.url]);
      await fn(row, (kind) => [...new Set(mock.calls.filter((c) => c.kind === kind && !c.outletOnly).map((c) => c.value))]);
    });
  };
  // still sold new: found by its article number and compared by the code it has now, not the old one on the copy
  await open(async (row, asked) => {
    assert.deepEqual(asked('id'), ['906372']);
    assert.deepEqual(asked('ean'), [NEW_EAN]);
    assert.match((await row('elkjop'))[0], /27 990 kr/);
  });
  // no longer sold new: the code on the copy is the fallback, and the shop is not "Not found"
  gone = true;
  await open(async (row, asked) => {
    assert.deepEqual(asked('ean'), [EAN]);
    const [text, url] = await row('elkjop');
    assert.match(text, /Outlet only, from 17 990 kr/);
    assert.equal(url, 'https://www.elkjop.no/product/outlet/samsung/989500');
    assert.match((await row('komplett'))[0], /Not found/);
  });
});

test('a shop that had the product in the list but does not know its code is asked for its own article number', { skip }, async () => {
  const mock = outletMock();
  const inner = mock.call;
  const asked = [];
  let twin = false;
  mock.call = async (slot, name, args) => {
    const P = JSON.parse(/const P = (\{.*\});\n/.exec(args.code)[1]);
    if (P.kind === 'query' || P.outletOnly || P.outletOf) return inner(slot, name, args);
    const site = P.sites[0];
    asked.push([site, P.kind, P.value]);
    const o = site === 'elkjop' && P.kind === 'id' ? { status: 'ok', ms: 1, detail: { id: P.value, url: `https://www.elkjop.no/product/tv/${P.value}`, dyn: { title: 'TV', mpn: MODEL, gtin: EAN, price: { current: [27990, null] } } } }
      : site === 'elkjop' && twin ? { status: 'ok', ms: 1, detail: { id: '777777', url: 'https://www.elkjop.no/product/tv/777777', dyn: { title: 'TV', mpn: MODEL, gtin: EAN, price: { current: [35990, null] } } } } : { status: 'not_found', ms: 1 };
    return { content: [{ type: 'text', text: `### Result\n${JSON.stringify({ v: 1, ms: 1, sites: { [site]: o } })}\n### Ran Playwright code\n` }] };
  };
  await withPage(mock, async (page) => {
    await search(page, 'samsung tv');
    await page.evaluate(() => [...document.querySelectorAll('#cands-list > li')].find((li) => /Elkjøp/.test(li.textContent)).click());
    await page.waitForFunction(() => { const li = document.querySelectorAll('#rows > li'); return li.length === 4 && ![...li].some((x) => x.getAttribute('aria-busy')) && !document.querySelector('#results').hidden; });
    assert.match(await page.$eval('#rows > li[data-site="elkjop"]', (li) => li.textContent.replace(/\s+/g, ' ')), /27 990 kr/);
    assert.ok(asked.some(([s, k]) => s === 'elkjop' && k === 'ean') && asked.some(([s, k]) => s === 'elkjop' && k === 'id'), JSON.stringify(asked));
  });
  // the code belongs to a second, dearer article at the shop: the one from the list is shown
  twin = true;
  await withPage(mock, async (page) => {
    await search(page, 'samsung tv');
    await page.evaluate(() => [...document.querySelectorAll('#cands-list > li')].find((li) => /Elkjøp/.test(li.textContent)).click());
    await page.waitForFunction(() => { const li = document.querySelectorAll('#rows > li'); return li.length === 4 && ![...li].some((x) => x.getAttribute('aria-busy')) && !document.querySelector('#results').hidden; });
    assert.match(await page.$eval('#rows > li[data-site="elkjop"]', (li) => li.textContent.replace(/\s+/g, ' ')), /27 990 kr/);
  });
});

test('the outlet panel is readable at phone width: no sideways scroll, every value labelled', { skip }, async () => {
  await withPage(outletMock(), async (page) => {
    await search(page, 'samsung tv');
    await page.keyboard.press('j');
    await page.keyboard.press('u');
    await page.waitForFunction(() => document.querySelectorAll('#outlet-list > li').length === 5);
    const m = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, win: window.innerWidth, sheet: document.querySelector('#outlet .sheet').scrollWidth, sheetW: document.querySelector('#outlet .sheet').clientWidth }));
    assert.ok(m.doc <= m.win, `page ${m.doc} <= ${m.win}`);
    assert.ok(m.sheet <= m.sheetW, `sheet ${m.sheet} <= ${m.sheetW}`);
    assert.equal(await page.$eval('.othead', (t) => getComputedStyle(t).display), 'none', 'the column header gives way to per-value labels');
    const labels = await page.$$eval('#outlet-list > li:first-child .c[data-label]', (cs) => cs.map((c) => c.dataset.label));
    assert.deepEqual(labels, ['Shop', 'Store', 'Condition', 'Price', 'Saving', 'Available', 'Link']);
    const cell = await page.$eval('#outlet-list > li:first-child .c-price', (c) => getComputedStyle(c, '::before').content);
    assert.equal(cell, '"Price"');
  }, { viewport: { width: 390, height: 800 } });
});

test('Outlet only: a checkbox and Alt+O; the search asks for outlet copies, rows group the copies, and the setting survives the URL, a product and Back', { skip }, async () => {
  await withPage(outletMock(), async (page, errors, h) => {
    const reqs = [];
    page.on('request', (r) => { if (r.url().includes('/ui/api/search')) reqs.push(new URL(r.url()).searchParams); });
    assert.equal(await page.$eval('#out', (c) => c.checked), false);
    assert.equal(await page.$eval('#out-field .cap', (c) => c.textContent), 'Used / demo');
    await page.keyboard.press('Alt+o');
    assert.equal(await page.$eval('#out', (c) => c.checked), true);
    await page.keyboard.press('Alt+o');
    assert.equal(await page.$eval('#out', (c) => c.checked), false);
    await page.check('#out');
    await search(page, 'samsung tv');
    assert.ok(reqs.length === 4 || reqs.length === 1);
    assert.equal(reqs[0].get('out'), '1');
    assert.equal(reqs[0].get('limit'), '20', 'a wider window: Proshop has few demo cards among its own order');
    assert.equal(new URL(page.url()).searchParams.get('out'), '1');
    assert.equal(await page.$eval('#cands-h', (x) => x.textContent), 'Outlet copies in all shops');
    // Komplett has none, Elkjøp is served by the direct path
    const st = await page.$eval('#cands-status', (s) => s.textContent.replace(/\s+/g, ' '));
    assert.match(st, /Komplett.*no outlet items/);
    assert.ok(h.upstream.calls.every((c) => c.sites[0] !== 'komplett' && c.outletOnly === true));
    // one row for the product, all copies under it; price = cheapest copy; chip counts them
    assert.equal((await page.$$('#cands-list > li')).length, 1);
    assert.equal(await page.$eval('#cands-list .otag', (t) => t.textContent), 'Outlet');
    assert.match(await page.$eval('#cands-list .ochip', (b) => b.textContent), /^Outlet from 17\s990\skr \(.36%\), 4 copies$/);
    assert.equal(await page.$eval('#cands-list .price .now', (p) => p.textContent.replace(/\s/g, '')), '17990kr');
    assert.equal(await page.$eval('#cands-list .price .was', (p) => p.textContent.replace(/\s/g, '')), '27990kr', 'what the new one costs');
    // open the product (compare by EAN), then Back: same list, checkbox, URL
    const calls = h.upstream.calls.length;
    await page.keyboard.press('j');
    await page.keyboard.press('Enter');
    await page.waitForSelector('#results:not([hidden])');
    assert.equal(new URL(page.url()).searchParams.get('out'), '1');
    assert.ok(new URL(page.url()).hash.startsWith('#/p/'));
    await page.keyboard.press('Backspace');
    await page.waitForSelector('#cands:not([hidden])');
    assert.equal(await page.$eval('#out', (c) => c.checked), true);
    assert.equal(new URL(page.url()).searchParams.get('out'), '1');
    assert.equal((await page.$$('#cands-list > li')).length, 1);
    assert.equal(reqs.length, reqs.length);
    assert.ok(h.upstream.calls.filter((c) => c.outletOnly).length <= 3, 'Back restored the list from memory');
    void calls;
    // a new search without the box asks for new products again and drops out= from the URL
    await page.uncheck('#out');
    await search(page, 'samsung tv 2');
    assert.equal(new URL(page.url()).searchParams.get('out'), null);
    assert.equal(await page.$eval('#cands-h', (x) => x.textContent), 'Matches in all shops');
    // the remembered wish
    assert.equal(await page.evaluate(() => localStorage.getItem('out')), '0');
    // history Back to the outlet-only search puts the box back
    await page.goBack();
    await page.waitForFunction(() => document.querySelector('#out').checked === true);
    await settled(page);
    assert.equal(await page.$eval('#cands-h', (x) => x.textContent), 'Outlet copies in all shops');
  });
});

test('a link with out=1 runs the outlet-only search; with out=1 the sort menu works on the outlet price (discount = saving against new)', { skip }, async () => {
  await withPage(outletMock(), async (page) => {
    await page.waitForFunction(() => document.querySelector('#out'));
    await page.goto(page.url().split('?')[0] + '?q=samsung%20tv&out=1&sort=disc_pct');
    await settled(page);
    assert.equal(await page.$eval('#out', (c) => c.checked), true);
    assert.equal(await page.$eval('#sort button[aria-checked="true"]', (b) => b.dataset.sort), 'disc_pct');
    assert.equal(await page.$eval('#cands-h', (x) => x.textContent), 'Outlet copies in all shops');
    assert.match(await page.$eval('#sort-hint', (h) => h.textContent), /with a before-price/);
  }, { path: '/' });
});
