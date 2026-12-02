// Screenshots of "Check other shops" against the stubbed upstream (check-mock): before and after a check, 1280 and 390 wide,
// light and dark. Usage: BRMCP_TEST_CHROMIUM=<chrome> node test/helpers/check-shots.mjs <outdir>
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { createUi } from '../../gateway/ui.mjs';
import { checkMock } from './check-mock.mjs';

const out = process.argv[2];
fs.mkdirSync(out, { recursive: true });
const { chromium } = createRequire(import.meta.url)('playwright-core');
const exe = process.env.BRMCP_TEST_CHROMIUM || chromium.executablePath();

const up = checkMock({ fail: { komplett: 'timeout' } });
const ui = createUi({ ui: { enabled: true, authOff: true }, upstream: up, log: () => {} });
const srv = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (ui.owns(url.pathname)) ui.handle(req, res, url).catch(() => res.end()); else { res.writeHead(404); res.end(); }
});
srv.listen(0, '127.0.0.1');
await once(srv, 'listening');
const base = `http://127.0.0.1:${srv.address().port}/`;
const browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--no-sandbox'] });
for (const [w, h] of [[1280, 900], [390, 1000]]) {
  for (const scheme of ['light', 'dark']) {
    const page = await (await browser.newContext({ viewport: { width: w, height: h }, colorScheme: scheme })).newPage();
    await page.goto(base);
    await page.fill('#q', 'airfryer');
    await page.press('#q', 'Enter');
    await page.waitForFunction(() => document.querySelector('#more-label').textContent !== 'Searching' && document.querySelectorAll('#cands-list > li').length > 0);
    up.fail.komplett = 'timeout';
    const tag = `${w}-${scheme}`;
    await page.locator('#cands').screenshot({ path: path.join(out, `${tag}-1-before.png`) });
    // A (by EAN) and D (by model; Komplett times out)
    for (const re of ['dual basket', 'Baking Master']) {
      await page.evaluate((src) => [...document.querySelectorAll('#cands-list > li')].find((x) => x.textContent.includes(src)).querySelector('.chkbtn').click(), re);
      await page.waitForFunction((src) => { const li = [...document.querySelectorAll('#cands-list > li')].find((x) => x.textContent.includes(src)); return li && !li.querySelector('.chkbtn.busy') && !li.querySelector('.chkbtn'); }, re);
    }
    await page.locator('#cands').screenshot({ path: path.join(out, `${tag}-2-after.png`) });
    delete up.fail.komplett;
    await page.evaluate(() => [...document.querySelectorAll('#cands-list > li')].find((x) => x.textContent.includes('Baking Master')).querySelector('.chkretry').click());
    await page.waitForFunction(() => !document.querySelector('#cands-list .chkretry'));
    await page.locator('#cands').screenshot({ path: path.join(out, `${tag}-3-retried.png`) });
    await page.close();
  }
}
await browser.close();
srv.closeAllConnections(); srv.close();
console.log('done');
