// The theme choice (System / Light / Dark, cookie "theme") and the colours: both dark blocks in app.css are the same, the filled
// action buttons have readable text and stand out from the page in both themes, and the page never paints the wrong theme first.
// The browser tests need playwright-core and a Chromium; skipped without.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { createAdmin } from '../gateway/admin.mjs';
import { createUi } from '../gateway/ui.mjs';
import { loadConfig } from '../gateway/config.mjs';
import { shopMock } from './helpers/shop-mock.mjs';

let chromium = null;
let exe = process.env.BRMCP_TEST_CHROMIUM || '';
try {
  chromium = createRequire(import.meta.url)('playwright-core').chromium;
  if (!exe) exe = chromium.executablePath();
  if (!exe || !fs.existsSync(exe)) chromium = null;
} catch { chromium = null; }
const skip = chromium ? false : 'playwright-core or Chromium not available';

// ---- the CSS variables, read from the real file ----
const css = fs.readFileSync(new URL('../gateway/ui/app.css', import.meta.url), 'utf8');
function vars(selector) {
  const at = css.indexOf(`${selector} {`);
  assert.ok(at >= 0, `no block ${selector}`);
  const body = css.slice(css.indexOf('{', at) + 1, css.indexOf('}', at)).replace(/\/\*[\s\S]*?\*\//g, '');
  const out = {};
  for (const m of body.matchAll(/(--[a-z0-9-]+|color-scheme)\s*:\s*([^;]+);/g)) out[m[1]] = m[2].trim();
  return out;
}
const light = vars('\n:root');
const systemDark = vars(':root:not([data-theme="light"])');
const forcedDark = vars(':root[data-theme="dark"]');
const lum = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

test('CSS: the system-dark and the chosen-dark blocks are the same, and the system one gives way to a chosen light', () => {
  assert.ok(Object.keys(forcedDark).length > 15);
  assert.deepEqual(systemDark, forcedDark);
  assert.match(css, /@media \(prefers-color-scheme: dark\) \{\s*:root:not\(\[data-theme="light"\]\)/);
  assert.equal([...css.matchAll(/@media[^{]*prefers-color-scheme/g)].length, 1);
  assert.equal(vars(':root[data-theme="light"]')['color-scheme'], 'light');
});

test('Action buttons: text is 4.5:1 and the fill 3:1 against the page in both themes, hover too, black or white text whichever is better', () => {
  for (const [theme, v] of [['light', light], ['dark', { ...light, ...forcedDark }]]) {
    for (const name of ['search', 'scan', 'details']) {
      const on = v[`--act-${name}-on`];
      assert.ok(['#000000', '#ffffff'].includes(on), `${theme} ${name} text ${on}`);
      for (const k of [`--act-${name}`, `--act-${name}-hover`]) {
        const fill = v[k];
        assert.ok(ratio(fill, on) >= 4.5, `${theme} ${k} text ${ratio(fill, on).toFixed(2)}`);
        assert.ok(ratio(fill, v['--bg']) >= 3, `${theme} ${k} page ${ratio(fill, v['--bg']).toFixed(2)}`);
        assert.ok(ratio(fill, on) >= ratio(fill, on === '#000000' ? '#ffffff' : '#000000'), `${theme} ${k}: the other text colour is better`);
      }
    }
  }
});

test('The barcode stays black on white whatever the theme', () => {
  const js = fs.readFileSync(new URL('../gateway/ui/barcode.js', import.meta.url), 'utf8');
  assert.match(js, /'fill', '#fff'/);
  assert.match(js, /'fill', '#000'/);
  assert.match(css, /\.barcode \{[^}]*background: #fff;/);
});

// ---- the pages ----
async function withSite(fn, { scheme = 'light', viewport = { width: 1200, height: 900 } } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'brmcp-theme-'));
  const cfg = loadConfig({ env: { BRMCP_HOSTNAME: 'x.example', BRMCP_GATEWAY_DATA_DIR: dir, BRMCP_ADMIN_AUTH: 'off', BRMCP_UI_AUTH: 'off' }, log: () => {} });
  const admin = createAdmin({ cfg, version: '1.2.3', log: () => {}, exit: () => {}, stats: () => ({ pool: { workers: 1, busy: 0, connected: 0, queued: 0 }, sessions: 0, sources: [] }) });
  const ui = createUi({ ui: cfg.ui, upstream: shopMock(), log: () => {}, admin: true, version: '1.2.3' });
  const srv = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (admin.owns(url.pathname)) admin.handle(req, res, url).catch(() => res.end());
    else if (ui.owns(url.pathname)) ui.handle(req, res, url).catch(() => res.end());
    else { res.writeHead(404); res.end(); }
  });
  srv.listen(0, '127.0.0.1');
  await once(srv, 'listening');
  const browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--no-sandbox'] });
  try {
    const context = await browser.newContext({ viewport, colorScheme: scheme });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error' && !/^Failed to load resource/.test(m.text())) errors.push(m.text()); });
    await fn(page, `http://127.0.0.1:${srv.address().port}`, context);
    assert.deepEqual(errors, [], 'no page errors or console errors');
  } finally { await browser.close(); srv.closeAllConnections(); srv.close(); }
}
const look = (page) => page.evaluate(() => ({
  theme: document.documentElement.getAttribute('data-theme'),
  meta: document.querySelector('meta[name="color-scheme"]').content,
  bg: getComputedStyle(document.body).backgroundColor,
  pressed: [...document.querySelectorAll('#theme-ctl button')].filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.textContent),
}));
const cookie = async (context) => (await context.cookies()).find((c) => c.name === 'theme');
const pick = (page, label) => page.click(`#theme-ctl button:text-is("${label}")`);
const WHITE = 'rgb(255, 255, 255)'; const BLACK = 'rgb(0, 0, 0)';

test('System is the default and follows the device live', { skip }, async () => {
  await withSite(async (page, base, context) => {
    await page.goto(base);
    assert.deepEqual(await look(page), { theme: 'system', meta: 'light dark', bg: WHITE, pressed: ['System'] });
    assert.deepEqual(await page.$$eval('#theme-ctl button', (b) => b.map((x) => x.textContent)), ['System', 'Light', 'Dark']);
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.waitForFunction((c) => getComputedStyle(document.body).backgroundColor === c, BLACK);
    assert.equal(await cookie(context), undefined);
  });
});

test('Choosing Dark or Light sets the cookie and beats the device; System deletes it', { skip }, async () => {
  await withSite(async (page, base, context) => {
    await page.goto(base);
    await pick(page, 'Dark');
    assert.deepEqual(await look(page), { theme: 'dark', meta: 'dark', bg: BLACK, pressed: ['Dark'] });
    const c = await cookie(context);
    assert.equal(c.value, 'dark'); assert.equal(c.path, '/'); assert.equal(c.sameSite, 'Lax');
    assert.equal(c.secure, false, 'plain http: no Secure');
    const days = (c.expires - Date.now() / 1000) / 86400;
    assert.ok(days > 364 && days <= 365.01, `${days}`);
    await page.reload();
    assert.equal((await look(page)).bg, BLACK);
    await page.emulateMedia({ colorScheme: 'dark' });
    await pick(page, 'Light');
    assert.deepEqual(await look(page), { theme: 'light', meta: 'light', bg: WHITE, pressed: ['Light'] });
    assert.equal((await cookie(context)).value, 'light');
    await pick(page, 'System');
    assert.equal(await cookie(context), undefined, 'deleted');
    assert.equal((await look(page)).bg, BLACK);
  });
});

test('A bad cookie value means System', { skip }, async () => {
  await withSite(async (page, base, context) => {
    await context.addCookies([{ name: 'theme', value: 'purple"><x', url: base }]);
    await page.goto(base);
    assert.deepEqual(await look(page), { theme: 'system', meta: 'light dark', bg: WHITE, pressed: ['System'] });
  });
});

test('No flash: the theme is on <html> before the stylesheet and before <body> exists', { skip }, async () => {
  await withSite(async (page, base, context) => {
    await context.addCookies([{ name: 'theme', value: 'dark', url: base }]);
    await page.addInitScript(() => {
      new MutationObserver((list, obs) => {
        if (document.documentElement.getAttribute('data-theme')) { window.__first = { body: !!document.body, sheet: !!document.querySelector('link[rel="stylesheet"]') }; obs.disconnect(); }
      }).observe(document, { subtree: true, childList: true, attributes: true });
    });
    for (const p of ['/', '/admin']) {
      await page.goto(base + p);
      assert.deepEqual(await page.evaluate(() => window.__first), { body: false, sheet: false }, p);
    }
  });
});

test('The admin page follows the same choice and has the same control', { skip }, async () => {
  await withSite(async (page, base) => {
    await page.goto(base);
    await pick(page, 'Dark');
    await page.goto(`${base}/admin`);
    await page.waitForSelector('.setting');
    assert.deepEqual(await look(page), { theme: 'dark', meta: 'dark', bg: BLACK, pressed: ['Dark'] });
    await pick(page, 'Light');
    await page.goBack();
    await page.waitForFunction(() => document.documentElement.getAttribute('data-theme') === 'light');
  });
});

test('Phone width: header and control fit without sideways scroll; the three buttons are filled with their colours', { skip }, async () => {
  await withSite(async (page, base) => {
    for (const p of ['/', '/admin']) {
      await page.goto(base + p);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), p);
    }
    await page.goto(base);
    const bg = (sel) => page.$eval(sel, (e) => getComputedStyle(e).backgroundColor);
    const rgb = (h) => `rgb(${[1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)).join(', ')})`;
    assert.equal(await bg('#search button[type="submit"]'), rgb(light['--act-search']));
    assert.equal(await bg('#cam'), rgb(light['--act-scan']));
    assert.equal(await bg('#details'), rgb(light['--act-details']));
    await page.fill('#q', 'airfryer');
    await page.press('#q', 'Enter');
    await page.waitForSelector('#cands-list > li');
    // a Details button on a result row (shown only when the server has product details) takes the same colour
    await page.evaluate(() => { const b = document.createElement('button'); b.className = 'dbtn'; b.textContent = 'Details'; b.id = 'probe'; document.querySelector('#cands-list .cand').append(b); });
    assert.equal(await bg('#probe'), rgb(light['--act-details']));
    for (const sel of ['#hist-btn', '#adv-btn']) assert.equal(await bg(sel), WHITE, `${sel} stays neutral`);
  }, { viewport: { width: 360, height: 640 } });
});
