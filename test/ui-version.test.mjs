// The app version label (bottom-left) comes from /ui/api/config; without a version nothing is shown.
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

async function withPage(version, opts, fn) {
  const ui = createUi({ ui: { enabled: true, authOff: true }, upstream: shopMock(), log: () => {} });
  const srv = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (ui.owns(url.pathname)) ui.handle(req, res, url).catch(() => res.end()); else { res.writeHead(404); res.end(); }
  });
  srv.listen(0, '127.0.0.1');
  await once(srv, 'listening');
  const browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--no-sandbox'] });
  try {
    const page = await (await browser.newContext({ viewport: opts.viewport, colorScheme: opts.scheme })).newPage();
    if (version !== undefined) {
      await page.route('**/ui/api/config', (r) => r.fulfill({ contentType: 'application/json', body: JSON.stringify({ elkDirect: false, categories: [], version }) }));
    }
    await page.goto(`http://127.0.0.1:${srv.address().port}/`);
    await page.waitForTimeout(400);
    await fn(page);
  } finally { await browser.close(); srv.closeAllConnections(); srv.close(); }
}
const label = (page) => page.$eval('#appver', (e) => ({ hidden: e.hidden || getComputedStyle(e).display === 'none', text: e.textContent, box: e.getBoundingClientRect().toJSON(), fg: getComputedStyle(e).color, bg: getComputedStyle(e).backgroundColor }));

test('version: shown bottom-left from the config, light and dark, phone width', { skip }, async () => {
  for (const scheme of ['light', 'dark']) {
    await withPage('0.6.4', { viewport: { width: 360, height: 700 }, scheme }, async (page) => {
      const l = await label(page);
      assert.equal(l.hidden, false);
      assert.equal(l.text, 'v0.6.4');
      assert.ok(l.box.left < 20 && l.box.bottom > 660, JSON.stringify(l.box));
      assert.notEqual(l.fg, l.bg);
    });
  }
});
test('version: a "v" prefix is not doubled; a missing or odd version shows nothing', { skip }, async () => {
  await withPage('v1.2.3', { viewport: { width: 800, height: 600 } }, async (page) => assert.equal((await label(page)).text, 'v1.2.3'));
  await withPage(undefined, { viewport: { width: 800, height: 600 } }, async (page) => assert.equal((await label(page)).hidden, true));
  await withPage('<b>x</b>', { viewport: { width: 800, height: 600 } }, async (page) => assert.equal((await label(page)).hidden, true));
});
