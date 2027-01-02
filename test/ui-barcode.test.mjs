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

// counts the API requests in flight (the server allows two across the price page)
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

// ---- barcode under the code box of the product view ----
const openCode = async (page, code) => { await page.fill('#q', code); await page.press('#q', 'Enter'); await page.waitForSelector('#results:not([hidden])'); await page.waitForSelector('#code-bars svg'); };
const geo = (page) => page.evaluate(() => {
  const r = (s) => { const b = document.querySelector(s).getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height }; };
  const svg = document.querySelector('#code-bars svg');
  const cs = getComputedStyle(svg);
  return { box: r('.b-code'), val: r('#code-val'), bars: r('#code-bars'), svg: r('#code-bars svg'), bg: cs.backgroundColor, fill: svg.querySelector('path').getAttribute('fill'), label: svg.getAttribute('aria-label'), role: svg.getAttribute('role'), text: svg.textContent, crisp: svg.getAttribute('shape-rendering'), scroll: document.documentElement.scrollWidth <= document.documentElement.clientWidth };
});

for (const [name, viewport] of [['1280', { width: 1280, height: 900 }], ['390', { width: 390, height: 844 }]]) {
  for (const scheme of ['light', 'dark']) {
    test(`Barcode: under the code box, as wide as the box content, short, black on white (${name}, ${scheme})`, { skip }, async () => {
      await withPage(checkMock(), async (page) => {
        assert.equal(await page.$eval('#code-bars', (e) => e.hidden), true, 'no code yet: nothing, and no empty space');
        await openCode(page, CATALOGUE[0].ean);
        const g = await geo(page);
        assert.equal(g.label, `Barcode EAN-13 ${CATALOGUE[0].ean}`);
        assert.equal(g.role, 'img');
        assert.equal(g.text, '', 'the digits are not repeated under the bars');
        assert.equal(g.crisp, 'crispEdges');
        assert.ok(g.svg.y >= g.val.y + g.val.h - 1, 'under the code value');
        assert.ok(Math.abs(g.bars.w - g.val.w) <= 1.5, `same width as the code value: ${g.bars.w} vs ${g.val.w}`);
        assert.ok(g.svg.h >= 40 && g.svg.h <= 56, `height ${g.svg.h}`);
        assert.equal(g.bg, 'rgb(255, 255, 255)', 'white background even in dark mode');
        assert.equal(g.fill, '#000');
        assert.equal(g.scroll, true, 'no horizontal scroll');
        assert.ok(g.svg.w / 115 >= 2, 'at least 2 px per module');
      }, { viewport, scheme });
    });
  }
}

test('Barcode: follows the code type selector; hidden without a code', { skip }, async () => {
  const code = CATALOGUE.find((x) => x.key === 'G').ean; // 0854272010013: also a valid UPC-A
  await withPage(checkMock(), async (page) => {
    await openCode(page, code);
    const lab = () => page.$eval('#code-bars svg', (s) => s.getAttribute('aria-label'));
    assert.equal(await lab(), `Barcode EAN-13 ${code}`);
    await page.selectOption('#ctype', 'upca');
    assert.equal(await page.$eval('#code-label', (e) => e.textContent), 'UPC-A');
    assert.equal(await lab(), `Barcode UPC-A ${code.slice(1)}`);
    await page.selectOption('#ctype', 'gtin14');
    assert.equal(await lab(), `Barcode ITF-14 0${code}`);
    await page.selectOption('#ctype', 'ean13');
    assert.equal(await lab(), `Barcode EAN-13 ${code}`);
  });
  await withPage(checkMock(), async (page) => {
    assert.equal(await page.$eval('#code-bars', (e) => e.hidden), true);
    assert.equal(await page.$$eval('#code-bars svg', (e) => e.length), 0);
  });
});
