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

// Prisjakt counts in the "cheapest" pick: when it lists a lower price than every shop we check, it wins; a tie goes to our shop.
function pjMock(low) {
  const up = airfryerMock();
  const inner = up.call.bind(up);
  up.call = async (slot, name, args) => {
    const P = JSON.parse(/const P = (\{.*\});\n/.exec(args.code)[1]);
    if (P.prisjakt && (!P.sites || !P.sites.length)) {
      return { content: [{ type: 'text', text: `### Result\n${JSON.stringify({ v: 1, ms: 1, sites: {}, prisjakt: { status: 'ok', ms: 1, detail: { low, shops: 9, url: 'https://www.prisjakt.no/product.php?p=1' } } })}\n### Ran Playwright code\n` }] };
    }
    const r = await inner(slot, name, args);
    if (P.prisjakt) {
      const t = r.content[0].text;
      const j = JSON.parse(/### Result\n(.*)\n/.exec(t)[1]);
      j.prisjakt = { status: 'ok', ms: 1, detail: { low, shops: 9, url: 'https://www.prisjakt.no/product.php?p=1' } };
      r.content[0].text = `### Result\n${JSON.stringify(j)}\n### Ran Playwright code\n`;
    }
    return r;
  };
  return up;
}
const PJ_ON = () => localStorage.setItem('pj', '1');
const done = (page) => page.waitForFunction(() => document.querySelector('#rows > li[data-site="prisjakt"][data-state="ok"]') && document.querySelectorAll('#rows .tag').length > 0);
const tags = (page) => page.$$eval('#rows > li', (l) => l.filter((x) => x.querySelector('.tag')).map((x) => `${x.dataset.site}:${x.querySelector('.tag').textContent}:${x.classList.contains('best')}`));

test('Prisjakt lower than every shop: Prisjakt is the cheapest, our best is "Cheapest of ours"', { skip }, async () => {
  await withPage(pjMock(850), async (page) => {
    if (!(await page.$eval('#pj', (c) => c.checked))) await page.click('#pj');
    await page.fill('#q', '8720389032998');
    await page.press('#q', 'Enter');
    await done(page);
    assert.match(await page.$eval('#best-val', (e) => e.textContent), /^850\s?kr$/);
    assert.match(await page.$eval('#best-shop', (e) => e.textContent), /^Prisjakt \(another shop\) · ours: 990\s?kr at Elkjøp, Komplett, Proshop$/);
    const t = await tags(page);
    assert.ok(t.includes('prisjakt:Cheapest:true'), t.join());
    assert.ok(t.includes('elkjop:Cheapest of ours:false'), t.join());
  });
});

test('Prisjakt equal to or above our cheapest shop: our shop stays the cheapest', { skip }, async () => {
  for (const low of [990, 1200]) {
    await withPage(pjMock(low), async (page) => {
      if (!(await page.$eval('#pj', (c) => c.checked))) await page.click('#pj');
      await page.fill('#q', '8720389032998');
      await page.press('#q', 'Enter');
      await done(page);
      assert.match(await page.$eval('#best-val', (e) => e.textContent), /^990\s?kr$/);
      assert.equal(await page.$eval('#best-shop', (e) => e.textContent), 'Elkjøp, Komplett, Proshop');
      const t = await tags(page);
      assert.ok(!t.some((x) => x.startsWith('prisjakt:')), t.join());
      assert.ok(t.includes('elkjop:Cheapest:true'), t.join());
    });
  }
});
