// Scanning: the keyboard-wedge burst detector (pure, fake clock), the static files, the camera button, the lazy zxing fallback and
// a camera decode end to end in a real browser (fake camera = a canvas stream showing a generated barcode).
// The browser tests need playwright-core and a Chromium; skipped without.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { createUi, CSP } from '../gateway/ui.mjs';
import { checkMock, CATALOGUE } from './helpers/check-mock.mjs';

await import('../gateway/ui/barcode.js');
await import('../gateway/ui/scan.js');
const { Scan, Barcode } = globalThis;

let chromium = null;
let exe = process.env.BRMCP_TEST_CHROMIUM || '';
try {
  chromium = createRequire(import.meta.url)('playwright-core').chromium;
  if (!exe) exe = chromium.executablePath();
  if (!exe || !fs.existsSync(exe)) chromium = null;
} catch { chromium = null; }
const skip = chromium ? false : 'playwright-core or Chromium not available';

const EAN = CATALOGUE[0].ean; // valid EAN-13
const UPCA = '036000291452'; // valid UPC-A

// ---- the burst detector, fake clock ----
function rig(cfg) {
  let t = 1000; const timers = []; const got = [];
  const target = { value: 'old' };
  const burst = Scan.createBurst({
    cfg, now: () => t,
    setTimer: (f, ms) => { const o = { f, at: t + ms }; timers.push(o); return o; },
    clearTimer: (o) => { const i = timers.indexOf(o); if (i >= 0) timers.splice(i, 1); },
    onScan: (s) => { got.push(s); return true; },
  });
  const advance = (ms) => { t += ms; for (const o of [...timers]) if (o.at <= t) { timers.splice(timers.indexOf(o), 1); o.f(); } };
  const type = (str, gap, tg = target) => { let consumed = false; for (const ch of str) { consumed = burst.key({ key: ch, target: tg }); advance(gap); } return consumed; };
  return { burst, got, advance, type, target, key: (k, tg = target) => burst.key({ key: k, target: tg }) };
}

test('Burst: fast digits + Enter is a scan and the Enter is taken over', () => {
  const r = rig();
  r.type(EAN, 5);
  assert.equal(r.key('Enter'), true);
  assert.equal(r.got.length, 1);
  assert.equal(r.got[0].code, EAN);
  assert.equal(r.got[0].via, 'enter');
  assert.equal(r.got[0].before, 'old');
});

test('Burst: every length of 8, 12, 13, 14 counts with Enter, others do not', () => {
  for (const [len, ok] of [[7, false], [8, true], [9, false], [11, false], [12, true], [13, true], [14, true], [15, false]]) {
    const r = rig();
    r.type('1234567890123456'.slice(0, len), 3);
    r.key('Enter');
    assert.equal(r.got.length, ok ? 1 : 0, `length ${len}`);
  }
});

test('Burst: Tab ends a burst too', () => {
  const r = rig();
  r.type(EAN, 5);
  assert.equal(r.key('Tab'), true);
  assert.equal(r.got[0].via, 'tab');
});

test('Burst: human typing (80 ms between keys) is never a scan', () => {
  const r = rig();
  r.type(EAN, 80);
  assert.equal(r.key('Enter'), false);
  r.advance(500);
  assert.equal(r.got.length, 0);
});

test('Burst: a pause over 50 ms starts a new burst', () => {
  const r = rig();
  r.type('4006381', 5); r.advance(70); r.type('333931', 5);
  r.key('Enter');
  assert.equal(r.got.length, 0, 'only 6 digits in the second burst');
});

test('Burst: average speed over 100 ms per key is refused even if no gap is over 50 ms', () => {
  const r = rig({ GAP_MS: 200 });
  r.type(EAN, 120);
  assert.equal(r.key('Enter'), false);
  assert.equal(r.got.length, 0);
});

test('Burst: valid check digit without Enter is a scan after 100 ms of silence', () => {
  const r = rig();
  r.type(EAN, 5);
  assert.equal(r.got.length, 0, 'not yet');
  r.advance(120);
  assert.equal(r.got.length, 1);
  assert.equal(r.got[0].via, 'quiet');
  assert.equal(r.got[0].code, EAN);
});

test('Burst: UPC-A and GTIN-14 without Enter, valid check digit', () => {
  for (const code of [UPCA, '0' + EAN]) {
    const r = rig();
    r.type(code, 4); r.advance(150);
    assert.equal(r.got.length, 1, code);
  }
});

test('Burst: invalid check digit without Enter is not a scan', () => {
  const r = rig();
  r.type(EAN.slice(0, 12) + String((Number(EAN[12]) + 1) % 10), 5);
  r.advance(500);
  assert.equal(r.got.length, 0);
});

test('Burst: a non-digit key, Ctrl/Alt or auto-repeat in the middle cancels the burst', () => {
  for (const mid of [{ key: 'a' }, { key: '5', ctrlKey: true }, { key: '5', altKey: true }, { key: '5', repeat: true }]) {
    const r = rig();
    r.type(EAN.slice(0, 6), 4);
    r.burst.key({ ...mid, target: r.target });
    r.type(EAN.slice(6), 4);
    r.key('Enter'); r.advance(300);
    assert.equal(r.got.length, 0, JSON.stringify(mid));
  }
});

test('Burst: Shift in the middle (some scanners send it) does not cancel', () => {
  const r = rig();
  r.type(EAN.slice(0, 6), 4); r.key('Shift'); r.type(EAN.slice(6), 4);
  r.key('Enter');
  assert.equal(r.got.length, 1);
});

test('Burst: Enter long after the digits (> 100 ms) is not part of the burst', () => {
  const r = rig({ QUIET_MS: 100 });
  r.type('12345678', 5); r.advance(400);
  assert.equal(r.key('Enter'), false);
});

test('Burst: a second burst after the first works, and a burst never fires twice', () => {
  const r = rig();
  r.type(EAN, 4); r.key('Enter'); r.advance(500);
  r.type(UPCA, 4); r.key('Enter'); r.advance(500);
  assert.deepEqual(r.got.map((s) => s.code), [EAN, UPCA]);
});

test('Burst: more than 16 digits is not a code', () => {
  const r = rig();
  r.type('12345678901234567890', 3); r.key('Enter'); r.advance(300);
  assert.equal(r.got.length, 0);
});

test('gs1Valid agrees with the codes used here', () => {
  assert.equal(Scan.gs1Valid(EAN), true);
  assert.equal(Scan.gs1Valid(UPCA), true);
  assert.equal(Scan.gs1Valid('4006381333932'), false);
});

// ---- the page ----
async function host(upstream) {
  const ui = createUi({ ui: { enabled: true, authOff: true }, upstream, log: () => {} });
  const stat = { urls: [] };
  const srv = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (!ui.owns(url.pathname)) { res.writeHead(404); res.end(); return; }
    if (url.pathname.startsWith('/ui/api/') && url.pathname !== '/ui/api/config') stat.urls.push(url.pathname + url.search);
    ui.handle(req, res, url).catch(() => res.end());
  });
  srv.listen(0, '127.0.0.1');
  await once(srv, 'listening');
  return { url: `http://127.0.0.1:${srv.address().port}/`, stat, close: () => { srv.closeAllConnections(); srv.close(); } };
}
async function withPage(fn, { init, viewport = { width: 1200, height: 900 } } = {}) {
  const h = await host(checkMock());
  const browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--no-sandbox'] });
  try {
    const page = await (await browser.newContext({ viewport })).newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    if (init) await page.addInitScript(init);
    await page.goto(h.url);
    await fn(page, h, errors);
    assert.deepEqual(errors, [], 'no page errors or console errors');
  } finally { await browser.close(); h.close(); }
}
const devices = (kinds) => `(() => {
  const kinds = ${JSON.stringify(kinds)};
  const md = navigator.mediaDevices || {};
  const stub = {
    getUserMedia: async () => { throw new DOMException('no', 'NotFoundError'); },
    enumerateDevices: async () => kinds.map((kind) => ({ kind, label: '', deviceId: '' })),
    addEventListener: (t, f) => { window.__devchange = f; }, removeEventListener() {},
  };
  Object.defineProperty(navigator, 'mediaDevices', { value: stub, configurable: true });
})()`;
const searches = (h) => h.stat.urls.filter((u) => u.includes(EAN) || u.includes(UPCA));

test('Static: scan.js and the vendored zxing are served as JavaScript, the licence as text, with the CSP (worker-src self)', async () => {
  const h = await host(checkMock());
  try {
    for (const [p, type] of [['ui/scan.js', 'text/javascript'], ['ui/scan-worker.js', 'text/javascript'], ['ui/zxing.min.js', 'text/javascript'], ['ui/zxing.LICENSE.txt', 'text/plain']]) {
      const r = await fetch(h.url + p);
      assert.equal(r.status, 200, p);
      assert.ok(r.headers.get('content-type').startsWith(type), `${p}: ${r.headers.get('content-type')}`);
      assert.equal(r.headers.get('content-security-policy'), CSP);
    }
    assert.equal(CSP, "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; " +
      "media-src 'self' blob:; worker-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
    assert.ok(!/wasm|unsafe/.test(CSP));
    assert.match(CSP, /worker-src 'self'/);
    const body = Buffer.from(await (await fetch(h.url + 'ui/zxing.min.js')).arrayBuffer());
    assert.equal(createHash('sha256').update(body).digest('hex'), '3ede94153fb0c5b67a12d7adff6decd827c2b22714fdc6faecf27a8f20937ea6', 'vendored file is the published 0.23.0 build');
    assert.ok(!/WebAssembly/.test(body.toString('latin1')), 'no WASM in the vendored decoder');
    assert.match(await (await fetch(h.url + 'ui/zxing.LICENSE.txt')).text(), /Apache License/);
    assert.match(await (await fetch(h.url)).text(), /<script src="\/ui\/scan\.js\?v=[0-9a-f]{12}" defer>/);
  } finally { h.close(); }
});

test('Camera button: hidden with no videoinput, shown with one, follows devicechange', { skip }, async () => {
  await withPage(async (page) => {
    await page.waitForTimeout(150);
    assert.equal(await page.$eval('#cam', (e) => e.hidden), true, 'microphone only: no button');
  }, { init: devices(['audioinput']) });
  await withPage(async (page) => {
    await page.waitForFunction(() => !document.getElementById('cam').hidden);
    assert.equal(await page.$eval('#cam', (e) => e.textContent.trim()), 'Scan barcode');
    assert.equal(await page.$eval('#cam', (e) => getComputedStyle(e).display !== 'none'), true);
  }, { init: devices(['audioinput', 'videoinput']) });
  await withPage(async (page) => {
    await page.waitForTimeout(150);
    assert.equal(await page.$eval('#cam', (e) => e.hidden), true);
    await page.evaluate(() => {
      navigator.mediaDevices.enumerateDevices = async () => [{ kind: 'videoinput', label: '', deviceId: '' }];
      window.__devchange();
    });
    await page.waitForFunction(() => !document.getElementById('cam').hidden);
    await page.evaluate(() => { navigator.mediaDevices.enumerateDevices = async () => []; window.__devchange(); });
    await page.waitForFunction(() => document.getElementById('cam').hidden);
  }, { init: devices([]) });
});

test('Camera: the zxing fallback is only injected when the button is pressed without BarcodeDetector, and a refused camera gives a clear note', { skip }, async () => {
  await withPage(async (page) => {
    await page.waitForFunction(() => !document.getElementById('cam').hidden);
    const zx = () => page.evaluate(() => [...document.scripts].filter((s) => s.src.includes('zxing')).length);
    assert.ok(await zx() <= 1, 'at most the idle preload before the press');
    await page.click('#cam');
    await page.waitForSelector('#note:not([hidden])');
    assert.equal(await zx(), 1, 'loaded on the press');
    assert.equal(await page.evaluate(() => typeof window.ZXing.MultiFormatReader), 'function');
    assert.match(await page.textContent('#note'), /No camera was found/);
    assert.equal(await page.$eval('#scan', (e) => e.hidden), true);
    await page.click('#cam');
    await page.waitForTimeout(300);
    assert.equal(await zx(), 1, 'not injected twice');
  }, { init: `${devices(['videoinput'])}; delete window.BarcodeDetector; delete window.Worker;` });
  await withPage(async (page) => {
    await page.waitForFunction(() => !document.getElementById('cam').hidden);
    await page.click('#cam');
    await page.waitForSelector('#note:not([hidden])');
    assert.equal(await page.evaluate(() => [...document.scripts].filter((s) => s.src.includes('zxing')).length), 0, 'native detector: no fallback');
  }, { init: `${devices(['videoinput'])}; window.BarcodeDetector = class { static async getSupportedFormats() { return ['ean_13', 'qr_code']; } constructor() {} async detect() { return []; } };` });
});

// A fake camera: a canvas stream showing the modules as black bars on white (quiet zone 10 modules, 4 px per module).
function fakeCamera(modules) {
  return `(() => {
    const m = ${JSON.stringify(modules)}; const mod = 4; const q = 10 * mod;
    window.__tracks = [];
    navigator.mediaDevices.getUserMedia = async () => {
      const c = document.createElement('canvas'); c.width = m.length * mod + 2 * q; c.height = 240;
      const x = c.getContext('2d');
      const paint = () => { x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.fillStyle = '#000'; for (let i = 0; i < m.length; i++) if (m[i] === '1') x.fillRect(q + i * mod, 40, mod, 160); };
      paint(); const s = c.captureStream(15); setInterval(paint, 60);
      for (const t of s.getTracks()) { const stop = t.stop.bind(t); t.stop = () => { window.__tracks.push('stopped'); stop(); }; }
      return s;
    };
  })()`;
}

test('Camera: the zxing fallback decodes a generated EAN-13 from a live video, searches it and releases the camera', { skip }, async () => {
  const init = `${devices(['videoinput'])}; delete window.BarcodeDetector; delete window.Worker;`;
  const modules = Barcode.encode(EAN, 'EAN-13').bits;
  assert.equal(modules.length, 95);
  await withPage(async (page, h) => {
    await page.evaluate(fakeCamera(modules));
    await page.waitForFunction(() => !document.getElementById('cam').hidden);
    await page.click('#cam');
    await page.waitForFunction((c) => document.getElementById('q').value === c, EAN, { timeout: 15000 });
    await page.waitForSelector('#results:not([hidden]), #cands:not([hidden])');
    assert.equal(await page.$eval('#scan', (e) => e.hidden), true, 'overlay closed');
    assert.deepEqual(await page.evaluate(() => window.__tracks.length > 0), true, 'camera tracks stopped');
    assert.ok(searches(h).length > 0, 'a search for the code ran');
  }, { init });
});

test('Camera: getUserMedia is called before the decoder script is injected (iOS needs it inside the gesture)', { skip }, async () => {
  const init = `${devices(['videoinput'])}; delete window.BarcodeDetector; delete window.Worker; window.requestIdleCallback = () => 0;`;
  const blank = Array(120).fill('0').join('');
  await withPage(async (page) => {
    await page.evaluate(fakeCamera(blank));
    await page.evaluate(() => {
      window.__order = [];
      const real = navigator.mediaDevices.getUserMedia;
      navigator.mediaDevices.getUserMedia = (...a) => { window.__order.push('gum'); return real(...a); };
      new MutationObserver((ms) => { for (const m of ms) for (const n of m.addedNodes) if (n.tagName === 'SCRIPT' && n.src.includes('zxing')) window.__order.push('script'); }).observe(document.head, { childList: true });
    });
    await page.waitForFunction(() => !document.getElementById('cam').hidden);
    assert.deepEqual(await page.evaluate(() => window.__order), [], 'nothing before the press');
    await page.dispatchEvent('#cam', 'click'); // no pointerdown, so no preload
    await page.waitForSelector('#scan:not([hidden])');
    await page.waitForFunction(() => window.ZXing && window.__order.includes('script'));
    assert.deepEqual(await page.evaluate(() => window.__order), ['gum', 'script']);
    assert.equal(await page.$eval('#video', (v) => v.playsInline && v.muted && v.hasAttribute('playsinline')), true);
  }, { init });
});

test('Camera: pressing the button (pointerdown) preloads the decoder when there is no BarcodeDetector', { skip }, async () => {
  await withPage(async (page) => {
    await page.waitForFunction(() => !document.getElementById('cam').hidden);
    await page.dispatchEvent('#cam', 'pointerdown');
    await page.waitForFunction(() => window.ZXing);
  }, { init: `${devices(['videoinput'])}; delete window.BarcodeDetector; delete window.Worker; window.requestIdleCallback = () => 0;` });
});

test('Camera: a BarcodeDetector whose detect() throws falls back to zxing and still decodes', { skip }, async () => {
  const modules = Barcode.encode(EAN, 'EAN-13').bits;
  const init = `${devices(['videoinput'])}; delete window.Worker; window.__detects = 0; window.BarcodeDetector = class { static async getSupportedFormats() { return ['ean_13', 'qr_code']; } constructor() {} async detect() { window.__detects++; throw new DOMException('not supported', 'NotSupportedError'); } };`;
  await withPage(async (page) => {
    await page.evaluate(fakeCamera(modules));
    await page.waitForFunction(() => !document.getElementById('cam').hidden);
    await page.click('#cam');
    await page.waitForFunction((c) => document.getElementById('q').value === c, EAN, { timeout: 15000 });
    assert.equal(await page.evaluate(() => window.__detects), 1, 'native tried once, then dropped');
    assert.equal(await page.evaluate(() => typeof window.ZXing.MultiFormatReader), 'function');
  }, { init });
});

test('Camera: getSupportedFormats() throwing means the zxing fallback', { skip }, async () => {
  const modules = Barcode.encode(EAN, 'EAN-13').bits;
  const init = `${devices(['videoinput'])}; delete window.Worker; window.BarcodeDetector = class { static async getSupportedFormats() { throw new Error('nope'); } };`;
  await withPage(async (page) => {
    await page.evaluate(fakeCamera(modules));
    await page.waitForFunction(() => !document.getElementById('cam').hidden);
    await page.click('#cam');
    await page.waitForFunction((c) => document.getElementById('q').value === c, EAN, { timeout: 15000 });
  }, { init });
});

test('Camera: Cancel and a hidden page release the camera tracks', { skip }, async () => {
  const init = `${devices(['videoinput'])}; delete window.BarcodeDetector; delete window.Worker;`;
  const blank = Array(120).fill('0').join(''); // a picture with no code in it
  await withPage(async (page) => {
    await page.evaluate(fakeCamera(blank));
    await page.waitForFunction(() => !document.getElementById('cam').hidden);
    await page.click('#cam');
    await page.waitForSelector('#scan:not([hidden])');
    await page.click('#scan-stop');
    assert.equal(await page.$eval('#scan', (e) => e.hidden), true);
    assert.ok(await page.evaluate(() => window.__tracks.length) >= 1, 'stopped on Cancel');
    await page.evaluate(() => { window.__tracks.length = 0; });
    await page.click('#cam');
    await page.waitForSelector('#scan:not([hidden])');
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { value: true, configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await page.waitForSelector('#scan', { state: 'hidden' });
    assert.ok(await page.evaluate(() => window.__tracks.length) >= 1, 'stopped when the page is hidden');
  }, { init });
});

test('Decoder: a QR code with a URL comes out of the vendored zxing as text and format', { skip }, async () => {
  await withPage(async (page) => {
    const r = await page.evaluate(async () => {
      await Scan.loadZxing();
      const Z = window.ZXing;
      const reader = Scan.zxingReader(Z);
      const enc = new Z.BrowserQRCodeSvgWriter();
      // QR: draw through the library's own writer into an SVG, rasterise via canvas
      const svg = enc.write('https://www.komplett.no/product/1234', 220, 220);
      svg.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
      const url = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(svg));
      const img = new Image(); img.src = url; await img.decode();
      const c = document.createElement('canvas'); c.width = 260; c.height = 260;
      const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, 260, 260); x.drawImage(img, 20, 20);
      return Scan.decodeImageData(Z, reader, x.getImageData(0, 0, 260, 260));
    });
    assert.deepEqual(r, { format: 'qr_code', value: 'https://www.komplett.no/product/1234' });
  });
});

// ---- hardware scanner in the page ----
// A busy runner can pause between Playwright key events for longer than
// the scanner's 50 ms gap. Advance browser time explicitly between digits.
const clocks = new WeakSet();
async function typeBurst(page, text, delay, enter = false) {
  if (!clocks.has(page)) {
    await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') });
    clocks.add(page);
  }
  const now = await page.evaluate(() => Date.now());
  await page.clock.pauseAt(new Date(now + 1000));
  try {
    for (const digit of text) {
      await page.keyboard.press(digit);
      await page.clock.runFor(delay || 5);
    }
    if (enter) await page.keyboard.press('Enter');
  } finally {
    await page.clock.resume();
  }
}
const blurAll = (page) => page.evaluate(() => document.activeElement && document.activeElement.blur());

test('Wedge: a scan with the focus on the page body searches the code, once', { skip }, async () => {
  await withPage(async (page, h) => {
    await blurAll(page);
    await typeBurst(page, EAN, 0, true);
    await page.waitForFunction((c) => document.getElementById('q').value === c, EAN);
    await page.waitForSelector('#results:not([hidden]), #cands:not([hidden])');
    await page.waitForTimeout(500);
    const n1 = searches(h).length;
    assert.ok(n1 > 0);
    await page.waitForTimeout(500);
    assert.equal(searches(h).length, n1, 'nothing more arrives');
  });
});

test('Wedge: a scan in the search box makes exactly one search (the form), with a clean code', { skip }, async () => {
  await withPage(async (page, h) => {
    await page.fill('#q', 'x');
    await page.focus('#q');
    await page.evaluate(() => { document.getElementById('q').value = ''; });
    let submits = 0;
    await page.exposeFunction('__submit', () => { submits++; });
    await page.evaluate(() => document.getElementById('search').addEventListener('submit', () => window.__submit()));
    await typeBurst(page, EAN, 0, true);
    await page.waitForSelector('#results:not([hidden]), #cands:not([hidden])');
    await page.waitForTimeout(400);
    assert.equal(submits, 1);
    assert.equal(await page.inputValue('#q'), EAN);
  });
});

test('Wedge: a scan without Enter (valid check digit) searches after 100 ms of silence', { skip }, async () => {
  await withPage(async (page, h) => {
    await blurAll(page);
    await typeBurst(page, UPCA, 0);
    await page.waitForFunction((c) => document.getElementById('q').value === c, UPCA);
    await page.waitForFunction(() => !document.getElementById('results').hidden || !document.getElementById('cands').hidden || !document.getElementById('note').hidden);
    assert.ok(h.stat.urls.length > 0);
  });
});

test('Wedge: slow typing on the page, an invalid code and a short burst do nothing', { skip }, async () => {
  await withPage(async (page, h) => {
    await blurAll(page);
    await typeBurst(page, EAN, 90, true);
    await typeBurst(page, EAN.slice(0, 12) + String((Number(EAN[12]) + 1) % 10), 0);
    await page.waitForTimeout(400);
    await typeBurst(page, '12345', 0, true);
    await page.waitForTimeout(400);
    assert.equal(await page.inputValue('#q'), '');
    assert.equal(h.stat.urls.length, 0);
  });
});

test('Wedge: a scan ending in Enter inside another text field takes the digits back out and searches', { skip }, async () => {
  await withPage(async (page, h) => {
    // With no brand results, typing hides the brand filter and loses focus.
    // Use a visible text field that stays focused for the whole scan.
    await page.click('#adv-btn');
    await page.fill('#adv-all', 'ph');
    await typeBurst(page, EAN, 0, true);
    await page.waitForFunction((c) => document.getElementById('q').value === c, EAN);
    assert.equal(await page.inputValue('#adv-all'), 'ph', 'the field is back to what it was');
    await page.waitForSelector('#results:not([hidden]), #cands:not([hidden])');
  });
});

test('Wedge: digits in another text field without Enter are left alone (no search)', { skip }, async () => {
  await withPage(async (page, h) => {
    await page.evaluate(() => { document.getElementById('brand-find').hidden = false; });
    await page.focus('#brand-filter');
    await typeBurst(page, EAN, 0);
    await page.waitForTimeout(500);
    assert.equal(await page.inputValue('#q'), '', 'the code did not go to the search box');
    assert.equal(h.stat.urls.length, 0);
  });
});

test('Wedge: normal shortcuts still work (Alt+1, slash)', { skip }, async () => {
  await withPage(async (page) => {
    await blurAll(page);
    await page.keyboard.press('/');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'q');
    await blurAll(page);
    await page.keyboard.press('Alt+1');
    assert.equal(await page.inputValue('#q'), '');
  });
});

// ---- the faster camera loop ----
test('passesFor: 1D every frame, TRY_HARDER every 2nd, QR every 3rd', () => {
  const rows = Array.from({ length: 12 }, (_, n) => Scan.passesFor(n));
  assert.ok(rows.every((r) => r.oneD));
  assert.deepEqual(rows.map((r) => r.tryHarder), [false, true, false, true, false, true, false, true, false, true, false, true]);
  assert.deepEqual(rows.map((r) => r.qr), [false, false, true, false, false, true, false, false, true, false, false, true]);
  assert.equal(rows.filter((r) => r.qr).length, 4);
});

test('cropRect: centre band of the visible picture height, whole frame width (object-fit: cover)', () => {
  // view with the same shape as the frame: the whole width, 40% of the height, centred
  assert.deepEqual(Scan.cropRect(1280, 720, 640, 360), { x: 0, y: 216, w: 1280, h: 288 });
  // a wide view of a tall frame: cover crops the frame top and bottom; the band is 40% of what is visible
  assert.deepEqual(Scan.cropRect(720, 1280, 400, 200), { x: 0, y: 568, w: 720, h: 144 });
  // a tall or square view of a wide frame: cover hides the sides, but the whole frame width is still decoded
  assert.deepEqual(Scan.cropRect(1280, 720, 200, 400), { x: 0, y: 216, w: 1280, h: 288 });
  assert.deepEqual(Scan.cropRect(1280, 720, 300, 300), { x: 0, y: 216, w: 1280, h: 288 });
  // no view size yet: the whole frame width
  assert.deepEqual(Scan.cropRect(640, 480, 0, 0), { x: 0, y: 144, w: 640, h: 192 });
  for (const [vw, vh, w, h] of [[1280, 720, 333, 217], [3, 3, 100, 100], [1, 1, 1, 1], [640, 480, 640, 100]]) {
    const c = Scan.cropRect(vw, vh, w, h);
    assert.ok(c.x >= 0 && c.y >= 0 && c.w >= 1 && c.h >= 1 && c.x + c.w <= vw && c.y + c.h <= vh, JSON.stringify([vw, vh, w, h, c]));
  }
});

test('decodeFrame: the 1D pass reads an EAN-13 on every frame type, the QR pass only when asked', { skip }, async () => {
  const bits = Barcode.encode(EAN, 'EAN-13').bits;
  await withPage(async (page) => {
    const r = await page.evaluate(async (m) => {
      await Scan.loadZxing();
      const Z = window.ZXing; const readers = Scan.makeReaders(Z);
      const draw = async (paint, w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, w, h); await paint(x); return x.getImageData(0, 0, w, h); };
      const ean = await draw((x) => { x.fillStyle = '#000'; for (let i = 0; i < m.length; i++) if (m[i] === '1') x.fillRect(40 + i * 4, 20, 4, 80); }, 460, 120);
      const svg = new Z.BrowserQRCodeSvgWriter().write('https://example.test/p/1', 220, 220);
      svg.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
      const im = new Image(); im.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(svg)); await im.decode();
      const qr = await draw((x) => x.drawImage(im, 20, 20), 260, 260);
      const P = (n) => Scan.passesFor(n);
      return { ean: [0, 1].map((n) => Scan.decodeFrame(Z, readers, ean, P(n))), qrOff: Scan.decodeFrame(Z, readers, qr, P(0)), qrOn: Scan.decodeFrame(Z, readers, qr, P(2)) };
    }, bits);
    for (const h of r.ean) assert.deepEqual(h, { format: 'ean_13', value: EAN });
    assert.equal(r.qrOff, null);
    assert.deepEqual(r.qrOn, { format: 'qr_code', value: 'https://example.test/p/1' });
  });
});

test('Camera: the worker decodes a generated EAN-13 off the main thread (no zxing on the page), asks for 1280x720, and the camera stops', { skip }, async () => {
  const modules = Barcode.encode(EAN, 'EAN-13').bits;
  const init = `${devices(['videoinput'])}; delete window.BarcodeDetector; window.__workers = [];
    const W = window.Worker; window.Worker = class extends W { constructor(u, o) { super(u, o); window.__workers.push(String(u)); } };`;
  await withPage(async (page, h) => {
    await page.evaluate(fakeCamera(modules));
    await page.evaluate(() => {
      const real = navigator.mediaDevices.getUserMedia; window.__constraints = null;
      navigator.mediaDevices.getUserMedia = (c) => { window.__constraints = c; return real(c); };
    });
    await page.waitForFunction(() => !document.getElementById('cam').hidden);
    await page.click('#cam');
    await page.waitForFunction((c) => document.getElementById('q').value === c, EAN, { timeout: 15000 });
    assert.ok((await page.evaluate(() => window.__workers)).some((u) => u.includes('/ui/scan-worker.js')), 'a worker was used');
    assert.equal(await page.evaluate(() => typeof window.ZXing), 'undefined', 'zxing runs in the worker, not on the page');
    const c = await page.evaluate(() => window.__constraints);
    assert.deepEqual(c.video.width, { ideal: 1280 });
    assert.deepEqual(c.video.height, { ideal: 720 });
    assert.equal(await page.$eval('#scan', (e) => e.hidden), true);
    assert.ok(await page.evaluate(() => window.__tracks.length) > 0, 'tracks stopped');
    assert.ok(searches(h).length > 0);
  }, { init });
});

test('Camera: the aim box is shown while scanning and the worker file is reachable under the page CSP', { skip }, async () => {
  const init = `${devices(['videoinput'])}; delete window.BarcodeDetector;`;
  await withPage(async (page) => {
    await page.evaluate(fakeCamera(Array(120).fill('0').join('')));
    await page.waitForFunction(() => !document.getElementById('cam').hidden);
    await page.click('#cam');
    await page.waitForSelector('#scan:not([hidden])');
    const r = await page.evaluate(() => { const a = document.querySelector('.scan-aim').getBoundingClientRect(); const v = document.getElementById('video').getBoundingClientRect(); return { a: a.height / v.height, top: (a.top - v.top) / v.height }; });
    assert.ok(Math.abs(r.a - 0.4) < 0.05 && Math.abs(r.top - 0.3) < 0.05, JSON.stringify(r));
    // the picture is square whatever shape the camera delivers (phones give a tall portrait frame)
    const sq = await page.evaluate(() => { const v = document.getElementById('video').getBoundingClientRect(); return { w: v.width, h: v.height }; });
    assert.ok(sq.w > 0 && Math.abs(sq.w - sq.h) <= 1, JSON.stringify(sq));
    await page.click('#scan-stop');
    assert.ok(await page.evaluate(() => window.__tracks.length) >= 1);
  }, { init });
});

// ---- 0.8.5: aim line, light, tap to focus, capability line ----
// Wraps the fake camera's track so it reports `caps` and records every applyConstraints call in window.__applied.
const trackCaps = (caps, settings = {}) => `(() => {
  window.__applied = [];
  const gum = navigator.mediaDevices.getUserMedia;
  navigator.mediaDevices.getUserMedia = async (c) => {
    const s = await gum(c);
    for (const t of s.getTracks()) {
      t.getCapabilities = () => (${JSON.stringify(caps)});
      t.getSettings = () => (${JSON.stringify(settings)});
      t.applyConstraints = async (k) => { window.__applied.push(JSON.parse(JSON.stringify(k))); };
    }
    return s;
  };
})()`;
const openCam = async (page, caps, settings) => {
  await page.evaluate(fakeCamera(Array(120).fill('0').join('')));
  await page.evaluate(trackCaps(caps, settings));
  await page.waitForFunction(() => !document.getElementById('cam').hidden);
  await page.click('#cam');
  await page.waitForSelector('#scan:not([hidden])');
  await page.waitForFunction(() => document.getElementById('scan-caps').textContent !== '');
};
const camInit = `${devices(['videoinput'])}; delete window.BarcodeDetector; delete window.Worker;`;

test('tapPoint: tap maps to 0..1 of the full frame, accounting for object-fit: cover', () => {
  const near = (a, b) => Math.abs(a - b) < 1e-9;
  let p = Scan.tapPoint(1280, 720, 640, 360, 320, 180); // same shape, centre
  assert.ok(near(p.x, 0.5) && near(p.y, 0.5));
  p = Scan.tapPoint(1280, 720, 640, 360, 0, 0);
  assert.ok(near(p.x, 0) && near(p.y, 0));
  // wide frame in a tall view: cover crops left/right; visible width = 720*200/400 = 360 of 1280, centred at 460..820
  p = Scan.tapPoint(1280, 720, 200, 400, 0, 0);
  assert.ok(near(p.x, 460 / 1280) && near(p.y, 0));
  p = Scan.tapPoint(1280, 720, 200, 400, 200, 400);
  assert.ok(near(p.x, 820 / 1280) && near(p.y, 1));
  // tall frame in a wide view: cover crops top/bottom; visible height = 720*200/400 = 360 of 1280 -> 460..820
  p = Scan.tapPoint(720, 1280, 400, 200, 100, 0);
  assert.ok(near(p.x, 0.25) && near(p.y, 460 / 1280));
  p = Scan.tapPoint(720, 1280, 400, 200, 400, 200);
  assert.ok(near(p.x, 1) && near(p.y, 820 / 1280));
  // out of range clamps
  p = Scan.tapPoint(640, 480, 100, 100, -50, 500);
  assert.ok(p.x >= 0 && p.y <= 1);
});

test('capsOf: reads torch, points of interest and focus modes', () => {
  assert.deepEqual(Scan.capsOf(null, null), { torch: false, points: false, singleShot: false, continuous: false, focus: false });
  assert.equal(Scan.capsOf({ torch: true }, {}).torch, true);
  assert.equal(Scan.capsOf({ torch: 'yes' }, {}).torch, false);
  const c = Scan.capsOf({ focusMode: ['manual', 'single-shot', 'continuous'] }, {});
  assert.equal(c.focus, true); assert.equal(c.points, false); assert.equal(c.continuous, true);
  assert.equal(Scan.capsOf({}, { pointsOfInterest: [] }).points, true);
});

test('Camera: the aim box shows one red line across the middle and no white stripes', { skip }, async () => {
  await withPage(async (page) => {
    await openCam(page, {});
    const r = await page.evaluate(() => {
      const a = document.querySelector('.scan-aim'); const cs = getComputedStyle(a); const ln = getComputedStyle(a, '::after');
      return { border: ['Top', 'Bottom', 'Left', 'Right'].map((k) => cs[`border${k}Width`]), lineBg: ln.backgroundColor, lineH: ln.height, lineTop: ln.top, boxH: cs.height, content: ln.content };
    });
    assert.deepEqual(r.border, ['0px', '0px', '0px', '0px'], 'no stripes');
    assert.match(r.lineBg, /^rgba\(255, 0, 0, 0\.\d+\)$/);
    assert.equal(r.lineH, '2px');
    assert.notEqual(r.content, 'none');
    assert.equal(parseFloat(r.lineTop), parseFloat(r.boxH) / 2, 'in the middle of the box');
    await page.click('#scan-stop');
  }, { init: camInit });
});

test('Camera: Light button is hidden without torch and the capability line says so', { skip }, async () => {
  await withPage(async (page) => {
    await openCam(page, { focusMode: ['continuous'] });
    assert.equal(await page.$eval('#scan-torch', (e) => e.hidden), true);
    assert.equal(await page.$eval('#scan-caps', (e) => e.textContent), 'Camera: light \u2013 no \u00b7 tap to focus \u2013 no');
    await page.click('#video', { position: { x: 50, y: 50 } });
    assert.equal(await page.$eval('#scan-ring', (e) => e.hidden), true);
    assert.ok(!(await page.evaluate(() => window.__applied)).some((k) => k.advanced[0].pointsOfInterest || k.advanced[0].focusMode === 'single-shot'), 'nothing asked of the camera');
    await page.click('#scan-stop');
  }, { init: camInit });
});

test('Camera: Light button toggles torch with aria-pressed, and the torch goes off when the camera closes', { skip }, async () => {
  await withPage(async (page) => {
    await openCam(page, { torch: true });
    assert.equal(await page.$eval('#scan-torch', (e) => e.hidden), false);
    assert.match(await page.$eval('#scan-caps', (e) => e.textContent), /^Camera: light \u2013 yes/);
    await page.click('#scan-torch');
    assert.equal(await page.$eval('#scan-torch', (e) => e.getAttribute('aria-pressed')), 'true');
    await page.click('#scan-torch');
    assert.equal(await page.$eval('#scan-torch', (e) => e.getAttribute('aria-pressed')), 'false');
    await page.click('#scan-torch');
    const torches = () => page.evaluate(() => window.__applied.filter((k) => k.advanced[0].torch !== undefined).map((k) => k.advanced[0].torch));
    assert.deepEqual(await torches(), [true, false, true]);
    await page.click('#scan-stop');
    assert.deepEqual(await torches(), [true, false, true, false], 'off on close');
    assert.equal(await page.$eval('#scan-torch', (e) => e.hidden), true);
    assert.equal(await page.$eval('#scan-torch', (e) => e.getAttribute('aria-pressed')), 'false');
  }, { init: camInit });
});

test('Camera: a torch that fails hides the button and shows a note', { skip }, async () => {
  await withPage(async (page) => {
    await openCam(page, { torch: true });
    await page.evaluate(() => { for (const t of document.getElementById('video').srcObject.getTracks()) t.applyConstraints = async () => { throw new Error('nope'); }; });
    await page.click('#scan-torch');
    await page.waitForSelector('#scan-torch', { state: 'hidden' });
    assert.match(await page.$eval('#note', (e) => e.textContent), /light/i);
    await page.click('#scan-stop');
  }, { init: camInit });
});

test('Camera: tap to focus applies pointsOfInterest at the tapped point, then back to continuous', { skip }, async () => {
  await withPage(async (page) => {
    await openCam(page, { focusMode: ['single-shot', 'continuous'], pointsOfInterest: {} });
    assert.equal(await page.$eval('#scan-caps', (e) => e.textContent), 'Camera: light \u2013 no \u00b7 tap to focus \u2013 yes (tap the picture)');
    const box = await page.$eval('#video', (v) => { const r = v.getBoundingClientRect(); return { w: r.width, h: r.height, vw: v.videoWidth, vh: v.videoHeight }; });
    await page.click('#video', { position: { x: box.w / 2, y: box.h / 2 } });
    assert.equal(await page.$eval('#scan-ring', (e) => e.hidden), false, 'focus ring shown');
    const a = (await page.evaluate(() => window.__applied)).filter((k) => k.advanced[0].pointsOfInterest);
    assert.equal(a.length, 1);
    assert.equal(a[0].advanced[0].focusMode, 'single-shot');
    const pt = a[0].advanced[0].pointsOfInterest[0];
    assert.ok(Math.abs(pt.x - 0.5) < 0.01 && Math.abs(pt.y - 0.5) < 0.01, JSON.stringify(pt));
    const want = await page.evaluate(([w, h, vw, vh]) => Scan.tapPoint(vw, vh, w, h, 20, 10), [box.w, box.h, box.vw, box.vh]);
    await page.click('#video', { position: { x: 20, y: 10 } });
    const b = (await page.evaluate(() => window.__applied)).filter((k) => k.advanced[0].pointsOfInterest).pop().advanced[0].pointsOfInterest[0];
    assert.ok(Math.abs(b.x - want.x) < 0.01 && Math.abs(b.y - want.y) < 0.01, JSON.stringify([b, want]));
    await page.waitForFunction(() => window.__applied.some((k) => k.advanced[0].focusMode === 'continuous' && !k.advanced[0].pointsOfInterest && window.__applied.length > 3), null, { timeout: 5000 });
    await page.click('#scan-stop');
  }, { init: camInit });
});

test('Camera: with only single-shot focus a tap refocuses without a point', { skip }, async () => {
  await withPage(async (page) => {
    await openCam(page, { focusMode: ['single-shot'] });
    assert.match(await page.$eval('#scan-caps', (e) => e.textContent), /tap to focus \u2013 yes/);
    await page.click('#video', { position: { x: 30, y: 30 } });
    const ks = (await page.evaluate(() => window.__applied)).filter((k) => k.advanced[0].focusMode === 'single-shot');
    assert.equal(ks.length, 1);
    assert.equal(ks[0].advanced[0].pointsOfInterest, undefined);
    await page.click('#scan-stop');
  }, { init: camInit });
});

// ---- the scanner as a full-screen dialog ----
const boxes = (page) => page.evaluate(() => {
  const r = (s) => { const b = document.querySelector(s).getBoundingClientRect(); return { top: b.top, left: b.left, right: b.right, bottom: b.bottom, w: b.width, h: b.height }; };
  return { W: document.documentElement.clientWidth, H: innerHeight, scan: r('#scan'), video: r('#video'), stop: r('#scan-stop'), torch: r('#scan-torch'), caps: r('#scan-caps'), hint: r('#scan-h'), over: document.getElementById('scan').scrollHeight - document.getElementById('scan').clientHeight };
});

test('Scanner: covers the screen at phone and landscape sizes, with the filters open and the page scrolled; nothing is cut off', { skip }, async () => {
  for (const viewport of [{ width: 360, height: 640 }, { width: 390, height: 844 }, { width: 844, height: 390 }, { width: 640, height: 360 }, { width: 1280, height: 800 }]) {
    await withPage(async (page) => {
      await page.evaluate(() => { for (const d of document.querySelectorAll('details')) { d.hidden = false; d.open = true; } document.body.style.minHeight = '3000px'; });
      await page.evaluate(fakeCamera(Array(120).fill('0').join('')));
      await page.evaluate(trackCaps({ torch: true, focusMode: ['single-shot'] }));
      await page.waitForFunction(() => !document.getElementById('cam').hidden);
      await page.locator('#cam').scrollIntoViewIfNeeded();
      await page.evaluate(() => window.scrollBy(0, 120));
      await page.locator('#cam').dispatchEvent('click');
      await page.waitForFunction(() => document.getElementById('scan-caps').textContent !== '');
      const b = await boxes(page);
      const at = `${viewport.width}x${viewport.height} ${JSON.stringify(b)}`;
      assert.ok(b.scan.top === 0 && b.scan.left === 0 && b.scan.w >= b.W && b.scan.h >= b.H - 0.5, at);
      for (const k of ['video', 'stop', 'torch', 'caps', 'hint']) assert.ok(b[k].w > 0 && b[k].top >= 0 && b[k].left >= 0 && b[k].right <= b.W + 0.5 && b[k].bottom <= b.H + 0.5, `${k} inside ${at}`);
      assert.ok(b.over <= 0, `no scrolling inside: ${at}`);
      assert.ok(Math.abs(b.video.w - b.video.h) <= 1 && b.video.w >= 200, `square ${at}`);
      assert.ok(Math.abs((b.video.top + b.video.bottom) / 2 - b.H / 2) <= 12, `centred ${at}`);
      if (viewport.height > viewport.width) assert.ok(b.stop.top >= b.video.bottom && b.torch.top >= b.video.bottom, `buttons below ${at}`);
      else assert.ok(b.stop.left >= b.video.right || b.stop.top >= b.video.bottom, `buttons clear of the picture ${at}`);
      // the shade around the aim box stays inside the picture (it must not grey out the hint and the buttons)
      assert.equal(await page.$eval('.scan-view', (e) => getComputedStyle(e).overflow), 'hidden');
      // nothing on the page is drawn above it
      assert.equal(await page.evaluate(() => [[2, 2], [innerWidth / 2, innerHeight / 2], [2, innerHeight - 2]].every(([x, y]) => !!document.elementFromPoint(x, y).closest('#scan'))), true);
      await page.click('#scan-stop');
    }, { init: camInit, viewport });
  }
});

test('Scanner: a dialog that takes the focus and gives it back; the page is inert and does not scroll; Esc and Cancel stop the camera', { skip }, async () => {
  await withPage(async (page) => {
    const state = () => page.evaluate(() => ({
      open: !document.getElementById('scan').hidden, focus: document.activeElement.id,
      overflow: getComputedStyle(document.documentElement).overflowY, inert: document.querySelector('main').inert,
    }));
    await openCam(page, { torch: true });
    assert.deepEqual(await page.$eval('#scan', (e) => [e.getAttribute('role'), e.getAttribute('aria-modal'), e.getAttribute('aria-labelledby')]), ['dialog', 'true', 'scan-h']);
    assert.deepEqual(await state(), { open: true, focus: 'scan-stop', overflow: 'hidden', inert: true });
    for (let i = 0; i < 4; i++) { await page.keyboard.press('Tab'); assert.ok(await page.evaluate(() => document.activeElement === document.body || !!document.activeElement.closest('#scan')), 'focus stays inside'); }
    await page.evaluate(() => document.activeElement.blur());
    await page.keyboard.press('?');
    await page.keyboard.press('/');
    assert.equal(await page.$eval('#help', (e) => e.hidden), true, 'no shortcuts behind the scanner');
    await page.keyboard.press('Escape');
    assert.deepEqual(await state(), { open: false, focus: 'cam', overflow: 'visible', inert: false });
    assert.equal(await page.evaluate(() => window.__tracks.length), 1, 'camera stopped by Esc');
    await page.click('#cam');
    await page.waitForSelector('#scan:not([hidden])');
    await page.click('#scan-stop');
    assert.deepEqual(await state(), { open: false, focus: 'cam', overflow: 'visible', inert: false });
    assert.equal(await page.evaluate(() => window.__tracks.length), 2);
  }, { init: camInit });
});
