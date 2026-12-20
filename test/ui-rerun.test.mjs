// Changing the shop, the categories, Fast Elkjøp or Outlet only reruns the search that is on screen (one search for a run
// of changes). Real browser, real UI code, mock upstream.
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

async function withPage({ elkDirect = false, viewport = { width: 1200, height: 900 }, upstream = shopMock() } = {}, fn) {
  const ui = createUi({ ui: { enabled: true, authOff: true }, upstream, log: () => {}, elkDirect });
  const srv = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (ui.owns(url.pathname)) ui.handle(req, res, url).catch(() => res.end());
    else { res.writeHead(404); res.end(); }
  });
  srv.listen(0, '127.0.0.1');
  await once(srv, 'listening');
  const browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--no-sandbox'] });
  try {
    const page = await (await browser.newContext({ viewport })).newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    await page.goto(`http://127.0.0.1:${srv.address().port}/`);
    await page.waitForSelector('#cat-tree [role="treeitem"]', { state: 'attached' });
    await fn(page, upstream);
    assert.deepEqual(errors, [], 'no page errors or console errors');
  } finally { await browser.close(); srv.closeAllConnections(); srv.close(); }
}
const group = (id) => `#cat-tree [data-group="${id}"]`;
const leaf = (id) => `#cat-tree [data-cat="${id}"]`;

const listReqs = (page) => { const r = []; page.on('request', (q) => { const u = new URL(q.url()); if (u.pathname === '/ui/api/search' && u.searchParams.get('limit') !== '5') r.push(u.searchParams); }); return r; };
const searchFor = async (page, text) => { await page.fill('#q', text); await page.press('#q', 'Enter'); await page.waitForFunction(() => document.querySelector('#more') && document.querySelector('#more-label').textContent !== 'Searching' && document.querySelectorAll('#cands-list > li').length > 0); };
const quiet = (ms) => new Promise((r) => setTimeout(r, ms));

test('changing the shop reruns the search with the new sites, once', { skip }, async () => {
  await withPage({}, async (page) => {
    const reqs = listReqs(page);
    await searchFor(page, 'airfryer');
    const before = reqs.length;
    assert.ok(before >= 1);
    await page.selectOption('#shop', 'power');
    await quiet(1500);
    const added = reqs.slice(before);
    assert.equal(added.length, 1, 'exactly one new search');
    assert.equal(added[0].get('sites'), 'power');
    assert.equal(added[0].get('q'), 'airfryer');
    // same shop again does not search twice when nothing changed afterwards
    await quiet(800);
    assert.equal(reqs.length, before + 1);
  });
});

test('ticking two categories quickly reruns the search once; Clear reruns too', { skip }, async () => {
  await withPage({}, async (page) => {
    const reqs = listReqs(page);
    await searchFor(page, 'airfryer');
    let n = reqs.length;
    await page.click(`${group('audio')} > .crow .tog`);
    await page.click(`${leaf('headphones')} .crow input`);
    await page.click(`${leaf('speakers')} .crow input`);
    await quiet(1800);
    assert.equal(reqs.length, n + 1, 'two ticks, one search');
    const cat = reqs[reqs.length - 1].get('cat') || '';
    assert.ok(cat.includes('headphones') && cat.includes('speakers'), `both categories sent: ${cat}`);
    n = reqs.length;
    await page.click('#cat-clear');
    await quiet(1500);
    assert.equal(reqs.length, n + 1, 'Clear searches again');
  });
});

test('no search on screen: changing the shop does not search', { skip }, async () => {
  await withPage({}, async (page) => {
    const reqs = listReqs(page);
    await page.selectOption('#shop', 'power');
    await quiet(1200);
    assert.equal(reqs.length, 0);
  });
});
