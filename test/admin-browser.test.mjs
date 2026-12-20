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
import { shopMock } from './helpers/shop-mock.mjs';

let chromium = null;
let exe = process.env.BRMCP_TEST_CHROMIUM || '';
try {
  chromium = createRequire(import.meta.url)('playwright-core').chromium;
  if (!exe) exe = chromium.executablePath();
  if (!exe || !fs.existsSync(exe)) chromium = null;
} catch { chromium = null; }
const skip = chromium ? false : 'playwright-core or Chromium not available';

async function withPage(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'brmcp-admin-b-'));
  const cfg = loadConfig({ env: { BRMCP_HOSTNAME: 'x.example', BRMCP_GATEWAY_DATA_DIR: dir, BRMCP_ADMIN_AUTH: 'off', BRMCP_UI_AUTH: 'off' }, log: () => {} });
  const exits = [];
  const admin = createAdmin({ cfg, version: '1.2.3', log: () => {}, exit: (c) => exits.push(c), stats: () => ({ pool: { workers: 5, busy: 0, connected: 0, queued: 0 }, sessions: 0 }) });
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
    await fn(page, `http://127.0.0.1:${srv.address().port}`, { dir, exits, problems });
  } finally { await browser.close(); srv.closeAllConnections(); srv.close(); }
}

test('admin page: renders, saves, resets, logs, restart button', { skip }, async () => {
  await withPage(async (page, base, { dir, exits, problems }) => {
    page.on('dialog', (d) => d.accept());
    await page.goto(`${base}/admin`);
    await page.waitForSelector('[data-env="BRMCP_RETAIL_WORKERS"]');
    assert.equal(await page.locator('.setting').count(), 12);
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
