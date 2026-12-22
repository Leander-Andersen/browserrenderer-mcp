// GET /ui/api/info through the real page routes, with a mocked browser upstream and mocked sources.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { createUi } from '../gateway/ui.mjs';
import { createInfo } from '../gateway/info.mjs';
import { createShopGuard } from '../gateway/shopguard.mjs';

const EAN = '8720389032998';
const G14 = EAN.padStart(14, '0');
const DOM = { elkjop: 'www.elkjop.no', komplett: 'www.komplett.no', proshop: 'www.proshop.no', power: 'www.power.no' };

// shops: { site: 'ok' | 'not_found' | 'blocked' | 'timeout' | 'hang' }
function mockShops(shops = {}) {
  const calls = [];
  return {
    calls,
    async call(slot, name, args, extra) {
      const P = JSON.parse(/const P = (\{.*\});\n/.exec(args.code)[1]);
      calls.push(P);
      const site = P.sites[0];
      const want = shops[site] || 'not_found';
      if (want === 'hang') await new Promise((ok) => extra.signal.addEventListener('abort', ok));
      const url = `https://${DOM[site]}/p/1`;
      const ld = { name: `${site} fryer`, brand: 'Philips', mpn: 'NA352/00', gtin: EAN, description: '<p>Hot air</p>', offers: [{ price: '1', avail: 'InStock' }] };
      const detail = { elkjop: { id: '1', url, ld, dyn: null, specs: [['Capacity', '9 l']] }, komplett: { id: '1', url, ld, md: { specs: [['Volume', '9 l']] } }, proshop: { id: '1', url: 'https://evil.example/p', ld, dom: { specs: [] } }, power: { id: '1', url, ld, api: {} } }[site];
      const o = want === 'ok' ? { status: 'ok', ms: 1, detail } : { status: want === 'hang' ? 'error' : want, ms: 1 };
      return { content: [{ type: 'text', text: `### Result\n${JSON.stringify({ v: 1, ms: 1, sites: { [site]: o } })}\n### Ran Playwright code\n` }] };
    },
  };
}

const INFO = { name: 'Philips NA352/00', brand: 'Philips', mpn: 'NA352/00', gtins: [EAN], images: ['https://images.icecat.biz/a.jpg', 'https://nope.example/b.jpg'], docs: [{ type: 'manual', title: 'M', url: 'https://objects.icecat.biz/m.pdf' }, { url: 'https://nope.example/x.pdf' }], attribution: 'Icecat.' };
const source = (id, label, fn = () => ({ status: 'not_found' })) => {
  const s = { id, label, calls: [], lookup: async (q) => { s.calls.push(q); return fn(q); } };
  return s;
};

async function host({ shops, icecat = source('icecat', 'Icecat', () => ({ status: 'ok', info: INFO })), extras = [], meter, guard = null, now } = {}) {
  const up = mockShops(shops);
  const logs = [];
  const metered = [];
  const registered = [];
  const media = { register: (x) => { registered.push(x); return x.url.startsWith('https://nope.') ? null : `/ui/api/media?id=${registered.length}`; }, handle: async (p, ctx) => ctx.fail(404, 'x') };
  const info = createInfo({ cfg: {}, media, meter: meter || { run: async (id, fn) => { metered.push(id); try { return await fn(); } catch { return { status: 'error' }; } } }, extraSources: extras, icecat, log: (m) => logs.push(m) });
  const ui = createUi({ ui: { enabled: true, authOff: true }, upstream: up, log: (m) => logs.push(m), info, media, guard, now });
  const srv = http.createServer((req, res) => ui.handle(req, res, new URL(req.url, 'http://x')));
  srv.listen(0, '127.0.0.1');
  await once(srv, 'listening');
  const base = `http://127.0.0.1:${srv.address().port}/ui/api/info?`;
  const get = (qs, init = {}) => fetch(base + qs, { headers: { 'sec-fetch-site': 'same-origin' }, ...init });
  const lines = async (qs) => (await (await get(qs)).text()).trim().split('\n').map((l) => JSON.parse(l));
  return { get, lines, up, logs, metered, registered, icecat, close: () => { srv.closeAllConnections(); srv.close(); } };
}
const by = (lines) => Object.fromEntries(lines.filter((l) => l.source).map((l) => [l.source, l]));
const until = async (f) => { for (let i = 0; i < 200 && !f(); i++) await new Promise((r) => setTimeout(r, 10)); assert.ok(f()); };

test('parameters are checked strictly', async () => {
  const h = await host();
  try {
    for (const qs of ['', 'code=123', `code=${EAN.slice(0, 12)}9`, 'brand=Philips', 'model=NA352', 'brand=Philips&model=%3Cb%3E', `brand=${'a'.repeat(81)}&model=x1`, `code=${EAN}&sites=amazon`, `code=${EAN}&sites=power,power`, `code=${EAN}&fast=yes`, `code=${EAN}&x=1`]) {
      const r = await h.get(qs);
      assert.equal(r.status, 400, qs);
      await r.body?.cancel();
    }
    assert.equal(h.up.calls.length, 0);
    assert.equal(h.icecat.calls.length, 0);
  } finally { h.close(); }
});

test('a code: one line per source, shop specs and description, local media urls, a log line', async () => {
  const h = await host({ shops: { elkjop: 'ok', komplett: 'blocked', proshop: 'ok', power: 'timeout' } });
  try {
    const res = await h.get(`code=${EAN}`);
    assert.equal(res.headers.get('content-type'), 'application/x-ndjson; charset=utf-8');
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.match(res.headers.get('content-security-policy'), /default-src 'none'/);
    const lines = (await res.text()).trim().split('\n').map((l) => JSON.parse(l));
    assert.deepEqual(lines.at(-1), { done: true });
    const l = by(lines);
    assert.deepEqual(Object.keys(l).sort(), ['icecat', 'shop:elkjop', 'shop:komplett', 'shop:power', 'shop:proshop']);
    assert.equal(l['shop:komplett'].status, 'blocked');
    assert.equal(l['shop:power'].status, 'timeout');
    assert.equal(l['shop:elkjop'].label, 'Elkjøp');
    assert.deepEqual(l['shop:elkjop'].info.specGroups, [{ name: 'Specifications', rows: [['Capacity', '9 l']] }]);
    assert.equal(l['shop:elkjop'].info.description, 'Hot air');
    assert.equal(l['shop:elkjop'].info.link, 'https://www.elkjop.no/p/1');
    assert.equal(l['shop:proshop'].info.link, '', 'a link off the shop is dropped');
    assert.deepEqual(l.icecat.info.images, ['/ui/api/media?id=' + (h.registered.findIndex((x) => x.url.endsWith('a.jpg')) + 1)]);
    assert.equal(l.icecat.info.docs.length, 1);
    assert.match(l.icecat.info.docs[0].url, /^\/ui\/api\/media\?id=\d+$/);
    assert.ok(h.up.calls.every((c) => c.kind === 'ean' && c.need === 'full' && c.sites.length === 1 && c.g14 === G14));
    assert.equal(h.up.calls.length, 4);
    assert.deepEqual(h.metered, ['icecat']);
    const log = h.logs.filter((m) => m.startsWith('ui api=info'));
    assert.equal(log.length, 1);
    assert.match(log[0], /status=200 .*icecat=ok/);
    assert.ok(!log[0].includes(EAN) && !log[0].includes('fryer'));
  } finally { h.close(); }
});

test('cache: ok and not_found are kept, problems are asked again; media is registered again on a hit', async () => {
  let t = Date.now();
  const h = await host({ shops: { elkjop: 'ok', komplett: 'blocked', proshop: 'not_found', power: 'timeout' }, now: () => t });
  try {
    await h.lines(`code=${EAN}`);
    const regs = h.registered.length;
    const l = by(await h.lines(`code=${EAN}`));
    assert.equal(h.icecat.calls.length, 1);
    assert.deepEqual(h.up.calls.slice(4).map((c) => c.sites[0]).sort(), ['komplett', 'power']);
    assert.equal(h.registered.length, regs * 2);
    assert.match(l.icecat.info.images[0], /^\/ui\/api\/media/);
    t += 31 * 60000; // not_found is over, ok is not
    await h.lines(`code=${EAN}`);
    assert.deepEqual(h.up.calls.slice(6).map((c) => c.sites[0]).sort(), ['komplett', 'power', 'proshop']);
    t += 25 * 3600000;
    await h.lines(`code=${EAN}`);
    assert.equal(h.icecat.calls.length, 2);
  } finally { h.close(); }
});

test('fallback sources: only when nobody answered ok, one after the other, stop at the first ok', async () => {
  const order = [];
  const extra = (id, status) => source(id, id.toUpperCase(), async () => { order.push(id); return status === 'ok' ? { status, info: INFO } : { status }; });
  const extras = [extra('a', 'setup'), extra('b', 'ok'), extra('c', 'ok')];
  const h = await host({ icecat: source('icecat', 'Icecat', () => ({ status: 'restricted' })), extras });
  try {
    const l = by(await h.lines(`code=${EAN}`));
    assert.deepEqual(order, ['a', 'b']);
    assert.equal(l.a.status, 'setup');
    assert.equal(l.b.status, 'ok');
    assert.equal(l.c, undefined);
    assert.deepEqual(h.metered, ['icecat', 'a', 'b']);
  } finally { h.close(); }
  order.length = 0;
  const known = await host({ shops: { power: 'ok' }, icecat: source('icecat', 'Icecat'), extras });
  try {
    await known.lines(`code=${EAN}`);
    assert.deepEqual(order, []);
  } finally { known.close(); }
});

test('brand and model: no shop is asked; sites= asks no shop either', async () => {
  const h = await host();
  try {
    const l = await h.lines('brand=Philips&model=NA352%2F00');
    assert.deepEqual(l.map((x) => x.source || 'done'), ['icecat', 'done']);
    assert.deepEqual([h.icecat.calls[0].brand, h.icecat.calls[0].model, h.icecat.calls[0].digits], ['Philips', 'NA352/00', '']);
    assert.deepEqual((await h.lines(`code=${EAN}&sites=`)).map((x) => x.source || 'done'), ['icecat', 'done']);
    assert.equal(h.up.calls.length, 0);
    assert.deepEqual((await h.lines(`code=${EAN}&sites=power`)).map((x) => x.source || 'done').sort(), ['done', 'icecat', 'shop:power']);
  } finally { h.close(); }
});

test('second chance: unknown code at Icecat, a shop knows brand and model; accepted only for the same product', async () => {
  const icecat = (answer) => source('icecat', 'Icecat', (q) => (q.digits ? { status: 'not_found' } : { status: 'ok', info: answer }));
  for (const [answer, want] of [
    [{ brand: 'Philips', mpn: 'na352/00', gtins: ['4548736132580'] }, 'ok'],
    [{ brand: 'Philips', mpn: 'other', gtins: [EAN] }, 'ok'],
    [{ brand: 'Philips', mpn: 'NA352/99', gtins: ['4548736132580'] }, 'not_found'],
  ]) {
    const ice = icecat(answer);
    const h = await host({ shops: { komplett: 'ok' }, icecat: ice });
    try {
      const lines = await h.lines(`code=${EAN}`);
      assert.equal(lines.filter((l) => l.source === 'icecat').length, 1);
      assert.equal(by(lines).icecat.status, want, JSON.stringify(answer));
      assert.equal(ice.calls.length, 2);
      assert.deepEqual([ice.calls[1].brand, ice.calls[1].model], ['Philips', 'NA352/00']);
    } finally { h.close(); }
  }
  const restricted = source('icecat', 'Icecat', () => ({ status: 'restricted' }));
  const h = await host({ shops: { komplett: 'ok' }, icecat: restricted });
  try {
    await h.lines(`code=${EAN}`);
    assert.equal(restricted.calls.length, 1);
  } finally { h.close(); }
});

test('a paused shop says so and is not asked', async () => {
  const guard = createShopGuard({ limits: {}, pauseMin: 10, pauseMaxMin: 10 });
  guard.record('proshop', 'blocked');
  const h = await host({ guard });
  try {
    const l = by(await h.lines(`code=${EAN}`));
    assert.equal(l['shop:proshop'].status, 'blocked');
    assert.ok(l['shop:proshop'].retry_in_s > 500);
    assert.ok(!h.up.calls.some((c) => c.sites[0] === 'proshop'));
  } finally { h.close(); }
});

test('a slot is held while info runs and given back once, also when the client leaves or a source fails', async () => {
  const slow = { run: false };
  const icecat = source('icecat', 'Icecat', (q) => (slow.run ? new Promise((ok) => q.signal.addEventListener('abort', () => ok({ status: 'error' }))) : Promise.reject(new Error('boom'))));
  const h = await host({ shops: { elkjop: 'hang' }, icecat });
  try {
    slow.run = true;
    const acs = [new AbortController(), new AbortController()];
    for (const ac of acs) await h.get(`code=${EAN}`, { signal: ac.signal });
    assert.equal((await h.get(`code=${EAN}`)).status, 429, 'two at a time');
    for (const ac of acs) ac.abort();
    await until(() => h.logs.filter((m) => /api=info .*aborted=1/.test(m)).length === 2);
    slow.run = false;
    for (let i = 0; i < 3; i++) {
      const l = by(await h.lines(`code=${EAN}&sites=power`));
      assert.equal(l.icecat.status, 'error');
    }
  } finally { h.close(); }
});

test('refused from another site; 404 without the info module', async () => {
  const h = await host();
  try {
    const r = await h.get(`code=${EAN}`, { headers: { 'sec-fetch-site': 'cross-site' } });
    assert.equal(r.status, 403);
  } finally { h.close(); }
});
