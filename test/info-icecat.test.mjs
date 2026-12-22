import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createIcecat, plainText } from '../gateway/info-icecat.mjs';
import { cleanInfo } from '../gateway/info.mjs';

const fixture = (n) => fs.readFileSync(new URL(`fixtures/icecat/${n}.json`, import.meta.url), 'utf8');
const reply = (body, status = 200, headers = {}) => new Response(body, { status, headers });
function source(cfg, answer) {
  const calls = [];
  const logs = [];
  const s = createIcecat({ cfg, log: (m) => logs.push(m), now: () => Date.UTC(2026, 5, 1), fetchImpl: async (url, o) => { calls.push({ url: new URL(url), ...o }); return answer(calls.length, url, o); } });
  return { s, calls, logs };
}
const ask = (digits, extra = {}) => ({ digits, g14: digits.padStart(14, '0'), search: digits, brand: '', model: '', ...extra });
const DEMO = { token: '', shopname: 'openIcecat-live', lang: 'no' };

test('not set up without a token or a shopname: nothing is fetched', async () => {
  const { s, calls } = source({ token: '', shopname: '', lang: 'no' }, () => reply('{}'));
  assert.deepEqual(await s.lookup(ask('8720389032998')), { status: 'setup' });
  assert.equal(calls.length, 0);
});

test('request: shopname, language and code; a token goes in the header only', async () => {
  const demo = source(DEMO, () => reply(fixture('airfryer')));
  await demo.s.lookup(ask('8720389032998'));
  const u = demo.calls[0].url;
  assert.equal(u.origin + u.pathname, 'https://live.icecat.biz/api');
  assert.deepEqual(Object.fromEntries(u.searchParams), { shopname: 'openIcecat-live', lang: 'no', content: '', GTIN: '8720389032998' });
  assert.equal(demo.calls[0].redirect, 'manual');

  const full = source({ token: 'secret-token', shopname: 'openIcecat-live', lang: 'en' }, () => reply('not json', 500));
  assert.equal((await full.s.lookup(ask('', { g14: '', brand: 'Philips', model: 'NA352/00' }))).status, 'error');
  assert.deepEqual(Object.fromEntries(full.calls[0].url.searchParams), { lang: 'en', content: '', Brand: 'Philips', ProductCode: 'NA352/00' });
  assert.equal(full.calls[0].headers['api-token'], 'secret-token');
  assert.ok(!full.calls[0].url.href.includes('secret-token'));
  assert.ok(!full.logs.join(' ').includes('secret-token'));
});

test('a real answer: names, codes, pictures, spec groups, documents, link and attribution', async () => {
  const { s } = source(DEMO, () => reply(fixture('airfryer')));
  const r = await s.lookup(ask('8720389032998'));
  assert.equal(r.status, 'ok');
  const i = cleanInfo(r.info);
  assert.equal(i.brand, 'Philips');
  assert.equal(i.mpn, 'NA352/00');
  assert.equal(i.category, 'Frityr Gryter');
  assert.deepEqual(i.gtins, ['8720389032998', '8720389033506']);
  assert.ok(i.images.length >= 2 && i.images.every((u) => u.startsWith('https://images.icecat.biz/img/gallery_mediums/')));
  assert.equal(i.specGroups[0].name, 'Egenskaper');
  assert.deepEqual(i.specGroups[0].rows[0], ['Kapasitet', '9 l']);
  assert.ok(!i.description.includes('<'), i.description);
  assert.deepEqual(i.docs.map((d) => d.type), ['manual', 'other', 'other', 'other', 'leaflet']);
  assert.equal(i.docs[0].lang, 'no');
  assert.equal(i.docs[0].size, 23241543);
  assert.match(i.link, /^https:\/\/coc\.icecat\.biz\//);
  assert.equal(i.attribution, 'Database Right data-sheet 2026 Icecat. All rights reserved.');
});

test('energy label, GTINs as objects', async () => {
  const tv = await source(DEMO, () => reply(fixture('tv'))).s.lookup(ask('8806096768037'));
  assert.ok(tv.info.docs.some((d) => d.type === 'energy_label'));
  const ssd = JSON.parse(fixture('ssd'));
  delete ssd.data.GeneralInfo.GTIN; // only the object list is left
  const r = await source(DEMO, () => reply(JSON.stringify(ssd))).s.lookup(ask('740617344783'));
  assert.equal(r.status, 'ok');
  assert.deepEqual(r.info.gtins, ['0740617344783', '740617344783']);
});

test('the answer must list the code; an answer without codes is trusted', async () => {
  const other = await source(DEMO, () => reply(fixture('airfryer'))).s.lookup(ask('8806096768037'));
  assert.deepEqual(other, { status: 'not_found' });
  const none = JSON.parse(fixture('airfryer'));
  delete none.data.GeneralInfo.GTIN;
  delete none.data.GeneralInfo.GTINs;
  assert.equal((await source(DEMO, () => reply(JSON.stringify(none))).s.lookup(ask('8806096768037'))).status, 'ok');
});

test('videos, web pages and text files are not documents', async () => {
  const d = JSON.parse(fixture('airfryer'));
  d.data.Multimedia = [
    { Type: 'video', ContentType: 'video/mp4', URL: 'https://objects.icecat.biz/a.mp4', IsVideo: 1 },
    { Type: 'manual pdf', ContentType: 'text/html', URL: 'https://objects.icecat.biz/a.html' },
    { Type: 'other digital assets', ContentType: 'text/plain', URL: 'https://objects.icecat.biz/a.txt' },
    { Type: 'other digital assets', ContentType: 'image/jpeg', URL: 'https://objects.icecat.biz/a.jpg' },
    { Type: 'Safety Data Sheet', ContentType: 'application/pdf', URL: 'https://objects.icecat.biz/s.pdf' },
    { Type: 'EU Product Fiche', ContentType: 'application/pdf', URL: 'https://objects.icecat.biz/f.pdf' },
  ];
  const r = await source(DEMO, () => reply(JSON.stringify(d))).s.lookup(ask('8720389032998'));
  assert.deepEqual(r.info.docs.map((x) => x.type), ['safety', 'product_sheet']);
});

test('error bodies map to statuses', async () => {
  const st = async (body, code) => (await source(DEMO, () => reply(body, code)).s.lookup(ask('4548736132580'))).status;
  assert.equal(await st(fixture('restricted'), 403), 'restricted');
  assert.equal(await st(fixture('not-found'), 400), 'not_found');
  for (const [c, want] of [[8, 'not_found'], [12, 'restricted'], [14, 'restricted'], [15, 'restricted'], [1, 'error']]) assert.equal(await st(JSON.stringify({ StatusCode: c }), 400), want, `code ${c}`);
  assert.equal(await st('slow down', 429), 'limit');
  assert.equal(await st('<html>', 403), 'error');
});

test('redirects stay on the host; too large and too slow answers are errors', async () => {
  const off = source({ token: 't', shopname: '', lang: 'no' }, () => reply(null, 302, { location: 'https://evil.example/api' }));
  assert.equal((await off.s.lookup(ask('8720389032998'))).status, 'error');
  assert.equal(off.calls.length, 1);
  const on = source(DEMO, (n) => (n === 1 ? reply(null, 302, { location: '/api?moved=1' }) : reply(fixture('airfryer'))));
  assert.equal((await on.s.lookup(ask('8720389032998'))).status, 'ok');
  assert.equal(on.calls[1].url.host, 'live.icecat.biz');
  const big = createIcecat({ cfg: DEMO, maxBytes: 100, fetchImpl: async () => reply(fixture('airfryer')) });
  assert.equal((await big.lookup(ask('8720389032998'))).status, 'error');
  const slow = createIcecat({ cfg: DEMO, timeoutMs: 20, fetchImpl: (u, o) => new Promise((ok, no) => { const t = setTimeout(ok, 5000); o.signal.addEventListener('abort', () => { clearTimeout(t); no(o.signal.reason); }); }) });
  assert.equal((await slow.lookup(ask('8720389032998'))).status, 'error');
});

test('plainText drops tags and decodes entities', () => {
  assert.equal(plainText('<b>To &amp; fro</b><br><br>x&#229;&nbsp;y &bogus; a<3', 100), 'To & fro xå y &bogus; a<3');
});

test('a cancelled lookup is not counted as an error, a refused token says so without showing it', async () => {
  const gone = new AbortController();
  gone.abort();
  const s1 = createIcecat({ cfg: { token: 'SECRET' }, fetchImpl: async (u, o) => { o.signal.throwIfAborted(); } });
  assert.deepEqual(await s1.lookup(ask('8720389032998', { signal: gone.signal })), { status: 'error', skipped: true });
  const s2 = createIcecat({ cfg: { token: 'SECRET' }, fetchImpl: async () => new Response('{"StatusCode":2}', { status: 401 }) });
  const r = await s2.lookup(ask('8720389032998'));
  assert.equal(r.status, 'error');
  assert.match(r.error, /check the token/);
  assert.doesNotMatch(JSON.stringify(r), /SECRET/);
});
