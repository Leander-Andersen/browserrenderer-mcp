// The page in a real browser against the real gateway UI code and a mock shop upstream.
// Needs playwright-core and a Chromium (BRMCP_TEST_CHROMIUM, or Playwright's own); skipped when there is none.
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
async function withPage(upstream, fn, viewport = { width: 1200, height: 900 }) {
  const h = await host(upstream);
  const browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--no-sandbox'] });
  try {
    const page = await (await browser.newContext({ viewport })).newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    await page.goto(h.url);
    await fn(page, errors);
    assert.deepEqual(errors, [], 'no page errors or console errors');
  } finally { await browser.close(); h.close(); }
}
const names = (page) => page.$$eval('#cands-list > li .name', (els) => els.map((e) => e.textContent));
const settled = (page) => page.waitForFunction(() => document.querySelector('#more') && document.querySelector('#more-label').textContent !== 'Searching' && document.querySelectorAll('#cands-list > li').length > 0);

test('All shops is the default; a text search shows one merged list that grows as shops answer', { skip }, async () => {
  const up = shopMock({ delays: { power: 20, proshop: 150, elkjop: 350, komplett: 600 } });
  await withPage(up, async (page) => {
    assert.equal(await page.$eval('#shop', (s) => s.value), 'all');
    assert.equal(await page.$eval('#shop option', (o) => o.textContent), 'All shops');
    await page.fill('#q', 'airfryer');
    await page.press('#q', 'Enter');
    await page.waitForSelector('#cands-list > li');
    const early = (await names(page)).length;
    await settled(page);
    const rows = await page.$$eval('#cands-list > li', (lis) => lis.map((li) => ({ name: li.querySelector('.name').textContent, chips: [...li.querySelectorAll('.shopchip .chip-name')].map((c) => c.textContent), price: li.querySelector('.price .now').textContent })));
    assert.ok(rows.length > early, 'rows were added after the first shop');
    assert.ok(rows[0].name.includes('Philips dual basket'), 'the product four shops list comes first');
    assert.deepEqual(rows[0].chips.sort(), ['Elkjøp', 'Komplett', 'Power', 'Proshop']);
    assert.equal(rows[0].price.replace(/\s/g, ''), '990kr', 'cheapest price of the merged row');
    assert.ok(await page.$eval('#cands-status', (e) => e.textContent.includes('Elkjøp') && e.textContent.includes('found')));
    const chipBg = await page.$eval('#cands-list .shopchip .s-komplett', (e) => getComputedStyle(e).backgroundColor);
    assert.equal(chipBg, 'rgb(248, 185, 18)');
    assert.equal((await page.$$('#cands-list > li')).length <= 40, true);
  });
});

test('Load more (button, L key) fetches the next window from every shop and appends; Enter on the button works too', { skip }, async () => {
  const up = shopMock({ total: 3 });
  await withPage(up, async (page) => {
    await page.fill('#q', 'airfryer');
    await page.press('#q', 'Enter');
    await settled(page);
    const first = (await names(page)).length;
    assert.ok(!(await page.$eval('#more', (b) => b.hidden)));
    await page.keyboard.press('l');
    await page.waitForFunction((n) => document.querySelectorAll('#cands-list > li').length > n, first);
    await settled(page);
    const second = (await names(page)).length;
    assert.ok(second > first, `${second} > ${first}`);
    const lists = () => up.calls.filter((c) => c.kind === 'query' && c.limit !== 5); // the list requests; the automatic checks of the rows (EAN or limit 5) are not counted
    assert.deepEqual([...new Set(lists().map((c) => c.offset))].sort((a, b) => a - b), [0, 10]);
    assert.equal(lists().filter((c) => c.offset === 10).length, 4);
    // the button by keyboard: focus it and press Enter
    await page.focus('#more');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelector('#cands-foot').textContent.includes('No more'));
    const third = await page.$$eval('#cands-list > li', (l) => l.length);
    assert.ok(third > second, `${third} > ${second}`);
    assert.equal(lists().filter((c) => c.offset === 20).length, 4);
    assert.ok(await page.$eval('#more', (b) => b.hidden), 'no shop has more: the button is gone');
    await page.keyboard.press('l');
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(lists().length, 12, 'L with nothing more asks nobody');
  });
});

test('the focused row stays where it is while later answers and Load more reorder the list', { skip }, async () => {
  const up = shopMock({ delays: { power: 10, proshop: 100, elkjop: 300, komplett: 500 }, pageDelays: { komplett: 600, elkjop: 300 } });
  await withPage(up, async (page) => {
    await page.fill('#q', 'airfryer');
    await page.press('#q', 'Enter');
    await page.waitForSelector('#cands-list > li');
    await page.keyboard.press('j'); // first press focuses the first row
    await page.keyboard.press('j');
    await page.keyboard.press('j');
    const focusInfo = () => page.evaluate(() => { const li = document.activeElement.closest('#cands-list > li'); return li ? { id: li.dataset.id, index: [...li.parentElement.children].indexOf(li), name: li.querySelector('.name').textContent } : null; });
    const at = await focusInfo();
    assert.equal(at.index, 2);
    await settled(page);
    const afterAll = await focusInfo();
    assert.deepEqual(afterAll, { ...at, index: Math.min(at.index, afterAll.index) }, 'same row still has focus');
    assert.equal(afterAll.index, at.index, 'and it did not move');
    await page.keyboard.press('l');
    await page.waitForFunction(() => document.querySelector('#more-label').textContent === 'Searching');
    await settled(page);
    const afterMore = await focusInfo();
    assert.equal(afterMore.id, at.id);
    assert.equal(afterMore.index, at.index);
  });
});

test('choosing a row compares the shops by the shared code (no extra lookup); the compare table has shop chips', { skip }, async () => {
  const up = shopMock();
  // compare answers
  const base = up.call.bind(up);
  up.call = async (slot, name, args) => {
    const P = JSON.parse(/const P = (\{.*\});\n/.exec(args.code)[1]);
    if (P.kind !== 'ean') return base(slot, name, args);
    const site = P.sites[0];
    const ld = { name: 'Philips dual basket airfryer 9L', mpn: 'NA352/00', gtin: '8720389032998', offers: [{ price: '990', avail: 'InStock' }] };
    const detail = site === 'power' ? { id: '100001', url: 'https://www.power.no/p-1/', api: { title: 'Philips', price: 1099, stock: 4 }, ld } : site === 'proshop' ? { id: '100001', url: 'https://www.proshop.no/x/1', ld, dom: {} } : site === 'komplett' ? { id: '100001', url: 'https://www.komplett.no/product/1', ld, md: {} } : { id: '100001', url: 'https://www.elkjop.no/product/1', ld, dyn: null };
    return { content: [{ type: 'text', text: `### Result\n${JSON.stringify({ v: 1, ms: 1, sites: { [site]: { status: 'ok', ms: 1, detail } } })}\n### Ran Playwright code\n` }] };
  };
  await withPage(up, async (page) => {
    await page.fill('#q', 'airfryer');
    await page.press('#q', 'Enter');
    await settled(page);
    await page.keyboard.press('j');
    await page.keyboard.press('Enter');
    await page.waitForSelector('#rows > li[data-state="ok"]');
    assert.ok(up.calls.every((c) => c.kind === 'query' || c.kind === 'ean'), 'no lookup by id: the row already had the EAN');
    await page.waitForFunction(() => document.querySelectorAll('#rows > li[data-state="ok"]').length === 4);
    const chips = await page.$$eval('#rows .c-shop .chip-name', (els) => els.map((e) => [e.textContent, getComputedStyle(e).backgroundColor]));
    assert.deepEqual(chips.map((c) => c[0]), ['Elkjøp', 'Komplett', 'Proshop', 'Power']);
    assert.deepEqual(chips.map((c) => c[1]), ['rgb(4, 23, 82)', 'rgb(248, 185, 18)', 'rgb(190, 0, 0)', 'rgb(236, 102, 8)']);
  });
});

test('help overlay lists L; Alt+0 selects All shops; one shop searches only that shop', { skip }, async () => {
  const up = shopMock();
  await withPage(up, async (page) => {
    await page.keyboard.press('?');
    assert.ok((await page.$eval('#help', (h) => h.textContent)).includes('Load more'));
    await page.keyboard.press('Escape');
    await page.keyboard.press('Alt+3');
    assert.equal(await page.$eval('#shop', (s) => s.value), 'proshop');
    await page.keyboard.press('Alt+0');
    assert.equal(await page.$eval('#shop', (s) => s.value), 'all');
    await page.keyboard.press('Alt+2');
    await page.fill('#q', 'airfryer');
    await page.press('#q', 'Enter');
    await settled(page);
    assert.deepEqual([...new Set(up.calls.map((c) => c.sites[0]))], ['komplett']);
    assert.equal(await page.$$eval('#cands-list > li', (l) => l.length), 10);
  });
});

test('phone width: no horizontal scroll, rows stack', { skip }, async () => {
  const up = shopMock();
  await withPage(up, async (page) => {
    await page.fill('#q', 'airfryer');
    await page.press('#q', 'Enter');
    await settled(page);
    const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.ok(over <= 0, `overflow ${over}`);
  }, { width: 390, height: 800 });
});

test('advanced builder: four fields write the syntax into the box and read it back; an advanced search filters and explains itself', { skip }, async () => {
  const up = shopMock();
  await withPage(up, async (page) => {
    assert.equal(await page.$eval('#adv-panel', (p) => p.hidden), true);
    await page.click('#adv-btn');
    assert.equal(await page.$eval('#adv-panel', (p) => p.hidden), false);
    assert.equal(await page.$eval('#adv-btn', (b) => b.getAttribute('aria-expanded')), 'true');
    await page.fill('#adv-all', 'oled 55');
    await page.fill('#adv-any', 'c4 c5');
    await page.fill('#adv-none', 'refurb');
    await page.fill('#adv-phrase', 'evo');
    assert.equal(await page.$eval('#q', (i) => i.value), 'oled 55 (c4 | c5) -refurb "evo"');
    await page.keyboard.press('Escape');
    assert.equal(await page.$eval('#adv-panel', (p) => p.hidden), true);
    assert.equal(await page.evaluate(() => document.activeElement.id), 'adv-btn');
    await page.fill('#q', 'tv (a | b) -x "y z"');
    await page.click('#adv-btn');
    assert.deepEqual(await page.$$eval('#adv-panel input', (is) => is.map((i) => i.value)), ['tv', 'a b', 'x', 'y z']);
    await page.fill('#adv-all', 'airfryer');
    await page.fill('#adv-any', '');
    await page.fill('#adv-phrase', '');
    await page.fill('#adv-none', 'bosch');
    assert.equal(await page.$eval('#q', (i) => i.value), 'airfryer -bosch');
    await page.press('#adv-all', 'Enter');
    await settled(page);
    const list = await names(page);
    assert.ok(list.length > 0);
    assert.ok(list.every((n) => !/bosch/i.test(n)), 'no Bosch rows');
    const line = await page.$eval('#adv-line', (e) => ({ hidden: e.hidden, text: e.textContent }));
    assert.equal(line.hidden, false);
    assert.ok(line.text.includes('Advanced search: shops were searched for "airfryer"; results filtered on your words.'));
    assert.ok(up.calls.filter((c) => c.limit === 10).every((c) => c.value === 'airfryer'), 'the shops got the plain words');
  });
});
