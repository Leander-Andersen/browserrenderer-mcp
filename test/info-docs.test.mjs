// The documents block (gateway/ui/info-docs.js): ordering in node, the elements in a real browser (skipped without).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import '../gateway/ui/info-docs.js';

const { arrange, searchUrl, render } = globalThis.ProductDocs;
const u = (n) => `/ui/api/media?id=${String(n).padStart(32, '0')}`;
const doc = (n, type, lang, extra = {}) => ({ type, lang, url: u(n), title: '', size: null, source: 'Icecat', ...extra });

const DOCS = [
  doc(1, 'other', 'en', { title: 'EU Declaration of conformity', size: 214211 }),
  doc(2, 'leaflet', 'de'),
  doc(3, 'manual', 'en', { title: 'User manual', size: 23241543 }),
  doc(4, 'manual', 'no', { title: 'Bruksanvisning', size: 1318083, source: 'Power' }),
  doc(5, 'manual', 'sv'),
  doc(6, 'energy_label', '', { title: 'EU Energy Label', size: 79514 }),
  doc(7, 'product_sheet', 'no', { source: 'Elkjøp' }),
  doc(8, 'manual', 'en', { size: 23241543, source: 'Other shop' }), // the same file as number 3
  doc(3, 'manual', 'en'), // the same url
  { type: 'manual', lang: 'no', url: 'https://evil.example/x.pdf' },
];

test('order, one of each, other languages wait when the kind is there already', () => {
  const { shown, more } = arrange(DOCS);
  assert.deepEqual(shown.map((d) => d.url), [u(4), u(3), u(7), u(6), u(2), u(1)]);
  assert.deepEqual(more.map((d) => d.url), [u(5)]);
  assert.deepEqual(arrange([doc(1, 'manual', 'fi'), doc(2, 'bogus', 'SE')]).shown.map((d) => [d.type, d.lang]), [['manual', 'fi'], ['other', 'sv']]);
});

test('search link and nothing to show', () => {
  assert.equal(searchUrl('Philips', 'EP2334/10'), 'https://duckduckgo.com/?q=Philips%20EP2334%2F10%20bruksanvisning%20pdf');
  assert.equal(searchUrl('', 'X1'), 'https://duckduckgo.com/?q=X1%20bruksanvisning%20pdf');
  assert.equal(render([], {}), null);
  assert.equal(render(undefined), null);
});

// ---- in the browser ----

let chromium = null;
let exe = process.env.BRMCP_TEST_CHROMIUM || '';
try {
  chromium = createRequire(import.meta.url)('playwright-core').chromium;
  if (!exe) exe = chromium.executablePath();
  if (!exe || !fs.existsSync(exe)) chromium = null;
} catch { chromium = null; }
const skip = chromium ? false : 'playwright-core or Chromium not available';

const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="/app.css"><link rel="stylesheet" href="/info-docs.css"><script src="/info-docs.js" defer></script><script src="/run.js" defer></script></head>
<body><main class="wrap"></main></body></html>`;
const RUN = `const main = document.querySelector('main');
main.append(ProductDocs.render(${JSON.stringify([...DOCS, doc(9, 'other', 'en', { title: `<img src=x onerror=alert(1)> ${'W'.repeat(120)}` })])}, { brand: 'Philips', model: 'EP2334/10' }));
main.append(ProductDocs.render([], { brand: 'LG', model: 'OLED48B6ELC' }));`;

async function withPage(viewport, scheme, fn) {
  const file = (f) => fs.readFileSync(new URL(`../gateway/ui/${f}`, import.meta.url));
  const server = http.createServer((req, res) => {
    const files = { '/': ['text/html', PAGE], '/run.js': ['text/javascript', RUN], '/app.css': ['text/css', file('app.css')], '/info-docs.css': ['text/css', file('info-docs.css')], '/info-docs.js': ['text/javascript', file('info-docs.js')] };
    const hit = files[req.url];
    res.writeHead(hit ? 200 : 404, { 'content-type': `${hit ? hit[0] : 'text/plain'}; charset=utf-8`, 'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'" });
    res.end(hit ? hit[1] : '');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--no-sandbox'] });
  try {
    const page = await (await browser.newContext({ viewport, colorScheme: scheme })).newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('dialog', (d) => { errors.push('dialog'); d.dismiss(); });
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await page.waitForSelector('.idocs');
    await fn(page);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); server.closeAllConnections(); server.close(); }
}

for (const [width, scheme] of [[390, 'light'], [1280, 'dark']]) {
  test(`documents block at ${width} px`, { skip }, async () => {
    await withPage({ width, height: 900 }, scheme, async (page) => {
      const rows = () => page.$$eval('.idocs:first-child .idoc', (lis) => lis.filter((l) => l.offsetParent).map((l) => [...l.querySelectorAll('.idoc-text span')].map((s) => s.textContent)));
      const first = await rows();
      assert.deepEqual(first[0], ['Manual', 'Norwegian · 1.3 MB · Power']);
      assert.deepEqual(first[1], ['Manual', 'English · 22 MB · Icecat']);
      assert.deepEqual(first[2], ['EU product sheet', 'Norwegian · Elkjøp']);
      assert.deepEqual(first[3], ['Energy label', 'under 0.1 MB · Icecat']);
      assert.equal(first.length, 7);
      const open = page.locator('.idoc a', { hasText: 'Open' }).first();
      assert.equal(await open.getAttribute('href'), u(4));
      assert.equal(await open.getAttribute('target'), '_blank');
      assert.equal(await open.getAttribute('rel'), 'noopener');
      assert.equal(await page.locator('.idoc a', { hasText: 'Download' }).first().getAttribute('href'), `${u(4)}&download=1`);
      const more = page.locator('.idocs-more');
      assert.equal(await more.textContent(), 'Show 1 more in other languages');
      await more.click();
      assert.equal((await rows()).length, 8);
      assert.equal(await more.getAttribute('aria-expanded'), 'true');
      await more.click();
      assert.equal((await rows()).length, 7);
      // a manual is there in the first block; the second one has none and offers the web search
      assert.equal(await page.locator('.idocs-none').count(), 1);
      const search = page.locator('.idocs-none a');
      assert.equal(await search.getAttribute('href'), searchUrl('LG', 'OLED48B6ELC'));
      assert.equal(await search.getAttribute('rel'), 'noopener noreferrer');
      assert.equal(await page.locator('.idocs img').count(), 0);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), 'no sideways scroll');
      if (process.env.DOCS_SHOTS) await page.screenshot({ path: `${process.env.DOCS_SHOTS}/docs-${width}-${scheme}.png`, fullPage: true });
    });
  });
}
