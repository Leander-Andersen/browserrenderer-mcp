// The category tree and the Fast Elkjøp box in a real browser against the real UI code and a mock upstream.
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
const state = (page, sel) => page.$eval(sel, (e) => ({ checked: e.querySelector(':scope > .crow input').checked, mixed: e.querySelector(':scope > .crow input').indeterminate, aria: e.getAttribute('aria-checked') }));
const focused = (page) => page.evaluate(() => { const a = document.activeElement; return a ? (a.dataset.cat || a.dataset.group || a.tagName) : ''; });
const group = (id) => `#cat-tree [data-group="${id}"]`;
const leaf = (id) => `#cat-tree [data-cat="${id}"]`;

test('the tree is on the page before searching: 11 groups, open by default on a wide screen, groups closed', { skip }, async () => {
  await withPage({}, async (page) => {
    assert.equal(await page.$eval('#cat-panel', (d) => d.open), true);
    assert.equal(await page.$$eval('#cat-tree > [role="treeitem"]', (l) => l.length), 11);
    assert.equal(await page.$$eval('#cat-tree [data-cat]', (l) => l.length), 45);
    assert.equal(await page.$eval('#cat-tree', (t) => t.getAttribute('role')), 'tree');
    assert.equal(await page.$eval(group('audio'), (e) => e.getAttribute('aria-expanded')), 'false');
    assert.equal(await page.isVisible(leaf('headphones')), false, 'leaves are hidden while the group is closed');
    assert.match(await page.$eval('#cat-count', (e) => e.textContent), /^all$/);
    const tabStops = await page.$$eval('#cat-tree [role="treeitem"]', (l) => l.filter((x) => x.tabIndex === 0).length);
    assert.equal(tabStops, 1, 'roving tabindex: one tab stop');
  });
});

test('mouse: a group box checks all its leaves, a leaf box makes the group tri-state, Clear resets', { skip }, async () => {
  await withPage({}, async (page) => {
    await page.click(`${group('audio')} > .crow .tog`);
    assert.equal(await page.isVisible(leaf('headphones')), true);
    await page.click(`${group('audio')} > .crow input`);
    const leaves = await page.$$eval(`${group('audio')} [data-cat]`, (l) => l.map((x) => x.dataset.cat));
    assert.ok(leaves.length >= 3);
    for (const id of leaves) assert.deepEqual((await state(page, leaf(id))).aria, 'true');
    assert.deepEqual(await state(page, group('audio')), { checked: true, mixed: false, aria: 'true' });
    await page.click(`${leaf('speakers')} .crow input`);
    assert.deepEqual(await state(page, group('audio')), { checked: false, mixed: true, aria: 'mixed' });
    assert.match(await page.$eval('#cat-count', (e) => e.textContent), new RegExp(`^${leaves.length - 1} checked: `));
    // clicking the label text of a leaf toggles it too
    await page.click(`${leaf('speakers')} .cname`);
    assert.deepEqual(await state(page, group('audio')), { checked: true, mixed: false, aria: 'true' });
    // several groups at once
    await page.click(`${group('tv-video')} > .crow input`);
    assert.ok((await page.$$eval('#cat-tree [aria-checked="true"][data-cat]', (l) => l.length)) > leaves.length);
    await page.click('#cat-clear');
    assert.equal(await page.$$eval('#cat-tree [aria-checked="true"], #cat-tree [aria-checked="mixed"]', (l) => l.length), 0);
    assert.equal(await page.$eval('#cat-count', (e) => e.textContent), 'all');
    assert.equal(await page.$eval('#cat-clear', (b) => b.disabled), true);
  });
});

test('keyboard: Alt+C focuses the tree; arrows move, Right/Left open and close, Space toggles; it is remembered', { skip }, async () => {
  await withPage({}, async (page) => {
    await page.keyboard.press('Alt+KeyC');
    assert.equal(await focused(page), 'computers');
    assert.equal(await page.$eval('#cat-tree', (t) => t.contains(document.activeElement)), true);
    await page.keyboard.press('ArrowDown');
    assert.equal(await focused(page), 'pc-components');
    await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown');
    assert.equal(await focused(page), 'audio');
    await page.keyboard.press('ArrowRight');
    assert.equal(await page.$eval(group('audio'), (e) => e.getAttribute('aria-expanded')), 'true');
    await page.keyboard.press('ArrowRight');
    assert.equal(await focused(page), 'headphones', 'Right on an open group goes to its first leaf');
    await page.keyboard.press('Space');
    assert.equal((await state(page, leaf('headphones'))).aria, 'true');
    assert.equal((await state(page, group('audio'))).aria, 'mixed');
    await page.keyboard.press('ArrowDown');
    assert.equal(await focused(page), 'speakers');
    await page.keyboard.press('ArrowLeft');
    assert.equal(await focused(page), 'audio', 'Left on a leaf goes to its group');
    await page.keyboard.press('ArrowLeft');
    assert.equal(await page.$eval(group('audio'), (e) => e.getAttribute('aria-expanded')), 'false');
    await page.keyboard.press('Space');
    assert.equal((await state(page, group('audio'))).aria, 'true', 'Space on a group checks all of it');
    await page.keyboard.press('End');
    assert.equal(await focused(page), 'smart-home');
    await page.keyboard.press('Home');
    assert.equal(await focused(page), 'computers');
    // typing keys inside the tree do not trigger the page shortcuts
    await page.keyboard.press('j');
    assert.equal(await focused(page), 'computers');
    // Escape goes back to the search box
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'q');
    // remembered
    assert.ok(await page.evaluate(() => localStorage.getItem('cats')).then((v) => v.split(',').length >= 3));
    await page.reload();
    await page.waitForSelector('#cat-tree [role="treeitem"]', { state: 'attached' });
    assert.equal((await state(page, group('audio'))).aria, 'true');
    assert.equal(await page.$eval(group('audio'), (e) => e.getAttribute('aria-expanded')), 'true', 'a group with checked leaves starts open');
  });
});

test('a text search sends the checked categories; the page shows a Filtered line; no selection sends none', { skip }, async () => {
  await withPage({}, async (page, up) => {
    await page.fill('#q', 'sony');
    await page.press('#q', 'Enter');
    await page.waitForSelector('#cands-list > li');
    assert.equal(up.calls.every((c) => c.cats === undefined), true, 'nothing checked: nothing changes');
    assert.equal(await page.$eval('#cat-line', (e) => e.hidden), true);
    await page.click(`${group('audio')} > .crow .tog`);
    await page.click(`${leaf('headphones')} .cname`);
    await page.click(`${leaf('speakers')} .cname`);
    await page.click(`${leaf('soundbars-hifi')} .cname`);
    up.calls.length = 0;
    await page.fill('#q', 'sony wh');
    await page.press('#q', 'Enter');
    await page.waitForSelector('#cands-list > li');
    assert.ok(up.calls.length >= 4);
    for (const c of up.calls) assert.ok(c.cats[c.sites[0]].length >= 1);
    const line = await page.$eval('#cat-line', (e) => ({ hidden: e.hidden, text: e.textContent }));
    assert.deepEqual(line, { hidden: false, text: 'Filtered: Headphones, Speakers +1' });
    // an EAN is not filtered
    up.calls.length = 0;
    await page.fill('#q', '8720389032998');
    await page.press('#q', 'Enter');
    await page.waitForSelector('#results:not([hidden])');
    assert.ok(up.calls.every((c) => c.cats === undefined));
  });
});

test('a shop with none of the checked categories shows "Not sold here"', { skip }, async () => {
  await withPage({}, async (page) => {
    await page.click(`${group('photo')} > .crow .tog`);
    await page.click(`${leaf('cameras')} .cname`);
    await page.fill('#q', 'canon');
    await page.press('#q', 'Enter');
    await page.waitForSelector('#cands-status li');
    await page.waitForFunction(() => /Not sold here/.test(document.querySelector('#cands-status').textContent));
    assert.match(await page.$eval('#cands-status', (e) => e.textContent), /Komplett\s*Not sold here/);
  });
});

test('Fast Elkjøp: hidden when the server does not allow it; with it, Alt+E toggles, it is remembered and sent', { skip }, async () => {
  await withPage({ elkDirect: false }, async (page, up) => {
    assert.equal(await page.$eval('#fast-field', (e) => e.hidden), true);
    await page.keyboard.press('Alt+KeyE');
    assert.equal(await page.evaluate(() => localStorage.getItem('fast')), null, 'Alt+E does nothing when it is not offered');
    await page.fill('#q', 'airfryer'); await page.press('#q', 'Enter');
    await page.waitForSelector('#cands-list > li');
    assert.ok(up.calls.every((c) => c.elkDirect === undefined));
  });
  await withPage({ elkDirect: true }, async (page, up) => {
    assert.equal(await page.$eval('#fast-field', (e) => e.hidden), false);
    assert.equal(await page.$eval('#fast-field .checkbox span', (e) => e.textContent), 'Fast Elkjøp');
    assert.equal(await page.$eval('#fast', (e) => e.checked), true, 'on by default');
    assert.equal(await page.evaluate(() => localStorage.getItem('fast')), null, 'nothing stored until the user chooses');
    await page.fill('#q', 'airfryer'); await page.press('#q', 'Enter');
    await page.waitForSelector('#cands-list > li');
    assert.ok(up.calls.some((c) => c.sites[0] === 'elkjop' && c.elkDirect === true), 'sent without any click');
    assert.ok(up.calls.filter((c) => c.sites[0] !== 'elkjop').every((c) => c.elkDirect === undefined));
    assert.match(page.url(), /fast=1/);
    await page.keyboard.press('Alt+KeyE');
    assert.equal(await page.$eval('#fast', (e) => e.checked), false);
    assert.equal(await page.evaluate(() => localStorage.getItem('fast')), '0');
    await page.goto(page.url().split('?')[0]);
    await page.waitForSelector('#cat-tree [role="treeitem"]', { state: 'attached' });
    assert.equal(await page.$eval('#fast', (e) => e.checked), false, 'an explicit off is remembered');
    // a shared link without fast follows the viewer (off here); one with fast=1 turns it on without storing it
    await page.goto(page.url().split('?')[0] + '?q=airfryer');
    await page.waitForSelector('#cands-list > li');
    assert.equal(await page.$eval('#fast', (e) => e.checked), false);
    await page.goto(page.url().split('?')[0] + '?q=airfryer&fast=1');
    await page.waitForSelector('#cands-list > li');
    assert.equal(await page.$eval('#fast', (e) => e.checked), true);
    assert.equal(await page.evaluate(() => localStorage.getItem('fast')), '0', 'the link does not change the stored choice');
    await page.click('#fast');
    assert.equal(await page.evaluate(() => localStorage.getItem('fast')), '0');
    await page.click('#fast');
    assert.equal(await page.evaluate(() => localStorage.getItem('fast')), '1');
    await page.goto(page.url().split('?')[0]);
    await page.waitForSelector('#cat-tree [role="treeitem"]', { state: 'attached' });
    assert.equal(await page.$eval('#fast', (e) => e.checked), true, 'an explicit on is remembered too');
    // the help overlay lists both shortcuts
    await page.keyboard.press('Escape');
    await page.keyboard.press('?');
    const help = await page.$eval('#help', (e) => e.textContent);
    assert.match(help, /Alt\s*\+\s*C/);
    assert.match(help, /Alt\s*\+\s*E/);
  });
});

test('phone: the tree starts collapsed but opens; nothing overflows sideways', { skip }, async () => {
  await withPage({ viewport: { width: 390, height: 800 } }, async (page) => {
    assert.equal(await page.$eval('#cat-panel', (d) => d.open), false);
    await page.click('#cat-panel > summary');
    assert.equal(await page.isVisible(group('audio')), true);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Alt+KeyC');
    assert.equal(await page.$eval('#cat-panel', (d) => d.open), true, 'Alt+C opens a closed panel');
  });
});
