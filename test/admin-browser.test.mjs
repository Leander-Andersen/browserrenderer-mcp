// The admin page in a real browser: renders under the strict CSP (no violations), saves, resets, shows the log,
// enables the restart button, and the price page shows its Admin link only when the config says admin.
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
import { createMeter } from '../gateway/info-meter.mjs';
import { createStore } from '../gateway/info-store.mjs';
import { shopMock } from './helpers/shop-mock.mjs';

let chromium = null;
let exe = process.env.BRMCP_TEST_CHROMIUM || '';
try {
  chromium = createRequire(import.meta.url)('playwright-core').chromium;
  if (!exe) exe = chromium.executablePath();
  if (!exe || !fs.existsSync(exe)) chromium = null;
} catch { chromium = null; }
const skip = chromium ? false : 'playwright-core or Chromium not available';

async function withPage(fn, env = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'brmcp-admin-b-'));
  const cfg = loadConfig({ env: { BRMCP_HOSTNAME: 'x.example', BRMCP_GATEWAY_DATA_DIR: dir, BRMCP_ADMIN_AUTH: 'off', BRMCP_UI_AUTH: 'off', ...env }, log: () => {} });
  const meter = createMeter({ cfg: cfg.info, dataDir: dir, log: () => {} });
  const store = createStore({ dataDir: dir });
  const exits = [];
  const admin = createAdmin({ cfg, version: '1.2.3', log: () => {}, exit: (c) => exits.push(c), stats: () => ({ pool: { workers: 5, busy: 0, connected: 0, queued: 0 }, sessions: 0, sources: meter.view(), saved: store.view() }) });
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
    const page = await (await browser.newContext({ viewport: { width: 900, height: 900 } })).newPage();
    const problems = [];
    page.on('console', (m) => { if (m.type() === 'error' && !/^Failed to load resource/.test(m.text())) problems.push(m.text()); });
    page.on('pageerror', (e) => problems.push(String(e)));
    await fn(page, `http://127.0.0.1:${srv.address().port}`, { dir, exits, problems, meter, store });
  } finally { meter.flush(); store.flush(); await browser.close(); srv.closeAllConnections(); srv.close(); }
}

test('admin page: renders, saves, resets, logs, restart button', { skip }, async () => {
  await withPage(async (page, base, { dir, exits, problems }) => {
    page.on('dialog', (d) => d.accept());
    await page.goto(`${base}/admin`);
    await page.waitForSelector('[data-env="BRMCP_RETAIL_WORKERS"]');
    assert.equal(await page.locator('.setting').count(), 20);
    assert.equal(await page.inputValue('[data-env="BRMCP_UI_REQUESTS_PER_MINUTE"] input'), '240');
    assert.equal(await page.inputValue('[data-env="BRMCP_UI_AUTO_ROWS"] input'), '8');
    assert.match(await page.textContent('#adm-status'), /1\.2\.3/);
    assert.equal(await page.isDisabled('#adm-restart-idle'), false);
    assert.equal((await page.textContent('#adm-restart-idle')).trim(), 'Restart gateway');
    assert.equal((await page.textContent('#adm-restart')).trim(), 'Apply and restart gateway');
    const box = page.locator('[data-env="BRMCP_RETAIL_WORKERS"]');
    assert.match(await box.textContent(), /default/);

    await box.locator('input').fill('99');
    await box.getByRole('button', { name: 'Save' }).click();
    await page.waitForSelector('[data-env="BRMCP_RETAIL_WORKERS"] .err:not([hidden])');
    assert.match(await box.locator('.err').textContent(), /between 1 and 16/);
    assert.equal(fs.existsSync(path.join(dir, 'admin-settings.json')), false);

    await box.locator('input').fill('7');
    await box.getByRole('button', { name: 'Save' }).click();
    await page.waitForSelector('[data-env="BRMCP_RETAIL_WORKERS"] .badge.admin');
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'admin-settings.json'), 'utf8')), { BRMCP_RETAIL_WORKERS: '7' });
    assert.match(await page.textContent('#adm-pending-text'), /Retail workers/);
    assert.equal(await page.isDisabled('#adm-restart'), false);
    await page.waitForFunction(() => /local-test/.test(document.getElementById('adm-log').textContent));

    await page.selectOption('[data-env="BRMCP_SNAPSHOT_MODE"] select', 'full');
    await page.locator('[data-env="BRMCP_SNAPSHOT_MODE"]').getByRole('button', { name: 'Save' }).click();
    await page.waitForSelector('[data-env="BRMCP_SNAPSHOT_MODE"] .badge.admin');

    await page.locator('[data-env="BRMCP_RETAIL_WORKERS"]').getByRole('button', { name: 'Reset to file value' }).click();
    await page.waitForFunction(() => !document.querySelector('[data-env="BRMCP_RETAIL_WORKERS"] .badge.admin'));
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'admin-settings.json'), 'utf8')), { BRMCP_SNAPSHOT_MODE: 'full' });

    // Reset sends exactly one request: no set follows it
    assert.deepEqual(fs.readFileSync(path.join(dir, 'admin-changes.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l).action), ['set', 'set', 'reset']);
    // Save with the value already shown is not sent at all
    await page.locator('[data-env="BRMCP_SNAPSHOT_MODE"]').getByRole('button', { name: 'Save' }).click();
    await page.waitForFunction(() => /no change/.test(document.getElementById('adm-note').textContent));
    assert.equal(fs.readFileSync(path.join(dir, 'admin-changes.log'), 'utf8').trim().split('\n').length, 3);

    await page.click('#adm-restart');
    await page.waitForFunction(() => /Restarting/.test(document.getElementById('adm-note').textContent));
    await page.waitForTimeout(600);
    assert.deepEqual(exits, [75]);
    assert.deepEqual(problems, [], 'no console errors or CSP violations');
  });
});

test('admin page: product info sources block, on/off through the settings, phone and desktop width', { skip }, async () => {
  const TOKEN = 'FAKE-ICECAT-TOKEN-1234567890';
  await withPage(async (page, base, { dir, meter, store, problems }) => {
    await meter.run('icecat', async () => ({ status: 'error', error: 'HTTP 500' }));
    for (const status of ['ok', 'ok', 'not_found']) await meter.run('upcitemdb', async () => ({ status }));
    await meter.run('openfacts', async () => ({ status: 'limit' }));
    store.put('a', { name: 'x'.repeat(200000) }, 60000);
    store.put('b', { name: 'y' }, 60000);
    store.get('b');
    for (const width of [390, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`${base}/admin`);
      await page.waitForSelector('[data-env="BRMCP_INFO_ICECAT"]');
      await page.waitForSelector('[data-source="kassalapp"]');
      assert.equal(await page.locator('.source').count(), 4);
      assert.equal(await page.textContent('#adm-saved'), 'Saved answers: 2, 0.2 MB. Answered from here: today 1, last 30 days 1.');
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `no sideways scroll at ${width}`);
      if (process.env.BRMCP_TEST_SHOTS) await page.screenshot({ path: path.join(process.env.BRMCP_TEST_SHOTS, `admin-${width}.png`), fullPage: true });
    }
    const text = (id) => page.textContent(`[data-source="${id}"]`);
    assert.match(await text('icecat'), /set up.*HTTP 500 \(\d{4}-/s);
    assert.match(await text('upcitemdb'), /3 of 90 allowed.*Found today2.*Not found today1.*67 % \(2 of 3\)/s);
    assert.match(await text('openfacts'), /paused, limit reached/);
    assert.match(await text('kassalapp'), /not set up.*no answers yet.*none/s);
    assert.ok(!(await page.content()).includes(TOKEN));

    await page.selectOption('[data-env="BRMCP_INFO_UPCITEMDB"] select', 'off');
    await page.locator('[data-env="BRMCP_INFO_UPCITEMDB"]').getByRole('button', { name: 'Save' }).click();
    await page.waitForSelector('[data-env="BRMCP_INFO_UPCITEMDB"] .badge.admin');
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'admin-settings.json'), 'utf8')), { BRMCP_INFO_UPCITEMDB: 'off' });
    assert.deepEqual(problems, [], 'no console errors or CSP violations');
  }, { BRMCP_ICECAT_TOKEN: TOKEN });
});

test('price page: Admin link appears when the config says admin', { skip }, async () => {
  await withPage(async (page, base) => {
    await page.goto(`${base}/`);
    await page.waitForFunction(() => !document.getElementById('admin-link').hidden);
    assert.equal(await page.getAttribute('#admin-link', 'href'), '/admin');
    await page.route('**/ui/api/config', (r) => r.fulfill({ contentType: 'application/json', body: JSON.stringify({ elkDirect: false, categories: [], version: '1.2.3', admin: false }) }));
    await page.goto(`${base}/`);
    await page.waitForTimeout(500);
    assert.equal(await page.$eval('#admin-link', (e) => e.hidden), true);
  });
});
