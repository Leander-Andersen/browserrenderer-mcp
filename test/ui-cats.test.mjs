// The page API with categories, the fast flag and the event log (mock upstream, no browser).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { createUi } from '../gateway/ui.mjs';
import { shopMock } from './helpers/shop-mock.mjs';

async function host({ elkDirect = false, upstream = shopMock(), version } = {}) {
  const logs = [];
  const events = [];
  const ui = createUi({ ui: { enabled: true, authOff: true }, upstream, log: (m) => logs.push(m), elkDirect, version, events: { write: (e) => events.push(e) } });
  const srv = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (ui.owns(url.pathname)) ui.handle(req, res, url).catch(() => res.end());
    else { res.writeHead(404); res.end(); }
  });
  srv.listen(0, '127.0.0.1');
  await once(srv, 'listening');
  const base = `http://127.0.0.1:${srv.address().port}`;
  const get = (path) => fetch(base + path, { headers: { 'sec-fetch-site': 'same-origin' } });
  return { get, logs, events, upstream, close: () => { srv.closeAllConnections(); srv.close(); } };
}
const lines = async (r) => (await r.text()).split('\n').filter(Boolean).map((l) => JSON.parse(l));

test('/ui/api/config: the package version (null when not given)', async () => {
  for (const version of [undefined, '1.2.3']) {
    const h = await host({ version });
    try {
      const c = await (await h.get('/ui/api/config')).json();
      assert.equal(c.version, version === undefined ? null : version);
    } finally { h.close(); }
  }
});

test('/ui/api/config: the category tree and whether the direct Elkjøp path is allowed', async () => {
  for (const on of [false, true]) {
    const h = await host({ elkDirect: on });
    try {
      const r = await h.get('/ui/api/config');
      assert.equal(r.status, 200);
      const c = await r.json();
      assert.equal(c.elkDirect, on);
      assert.equal(c.categories.length, 11);
      assert.equal(c.categories.reduce((a, g) => a + g.items.length, 0), 45);
      assert.deepEqual(Object.keys(c.categories[0]).sort(), ['id', 'items', 'name', 'name_no']);
    } finally { h.close(); }
  }
});

test('search with cat: comma list validated, per-shop union passed on, shops without any of them say no_category and are not asked', async () => {
  const h = await host();
  try {
    assert.equal((await h.get('/ui/api/search?q=sony&cat=nope')).status, 400);
    assert.equal((await h.get('/ui/api/search?q=sony&cat=headphones,nope')).status, 400);
    assert.equal((await h.get(`/ui/api/search?q=sony&cat=${Array.from({ length: 21 }, (_, i) => `headphones`).join(',')}`)).status, 200, 'duplicates collapse');
    h.upstream.calls.length = 0;
    const out = await lines(await h.get('/ui/api/search?q=sony&cat=headphones,speakers'));
    assert.equal(out.filter((l) => l.site).length, 4);
    for (const c of h.upstream.calls) {
      const site = c.sites[0];
      assert.ok(Array.isArray(c.cats[site]) && c.cats[site].length > 0, site);
    }
    const power = h.upstream.calls.find((c) => c.sites[0] === 'power').cats.power;
    assert.equal(new Set(power.map((x) => x.id)).size, power.length);
    assert.ok(power.length >= 3, 'ids of both categories');
    // no mapping at komplett for cameras: reported, not asked
    h.upstream.calls.length = 0;
    const cam = await lines(await h.get('/ui/api/search?q=canon&cat=cameras&sites=komplett,power'));
    assert.deepEqual(cam.find((l) => l.site === 'komplett'), { site: 'komplett', status: 'no_category' });
    assert.equal(h.upstream.calls.length, 1);
    assert.equal(h.upstream.calls[0].sites[0], 'power');
    assert.ok(h.events.some((e) => e.site === 'komplett' && e.status === 'no_category' && e.endpoint === 'ui-search' && e.q === 'canon'));
    // without cat nothing changes
    h.upstream.calls.length = 0;
    await (await h.get('/ui/api/search?q=plain&sites=power')).text();
    assert.equal(h.upstream.calls[0].cats, undefined);
  } finally { h.close(); }
});

test('search cache key includes the category selection (order does not matter) and the fast flag', async () => {
  const h = await host({ elkDirect: true });
  try {
    const n = () => h.upstream.calls.length;
    await (await h.get('/ui/api/search?q=sony&sites=power&cat=tvs,projectors')).text();
    const a = n();
    await (await h.get('/ui/api/search?q=sony&sites=power&cat=projectors,tvs')).text();
    assert.equal(n(), a, 'same selection in another order is a cache hit');
    await (await h.get('/ui/api/search?q=sony&sites=power&cat=tvs')).text();
    assert.equal(n(), a + 1, 'another selection is not');
    await (await h.get('/ui/api/search?q=sony&sites=power')).text();
    assert.equal(n(), a + 2, 'no category is not');
    await (await h.get('/ui/api/search?q=sony&sites=elkjop')).text();
    const e1 = n();
    await (await h.get('/ui/api/search?q=sony&sites=elkjop&fast=1')).text();
    assert.equal(n(), e1 + 1, 'the fast flag is part of the Elkjøp key');
    await (await h.get('/ui/api/search?q=sony&sites=elkjop&fast=1')).text();
    assert.equal(n(), e1 + 1);
  } finally { h.close(); }
});

test('fast flag: used only when the server setting is on; bad values are 400; all three endpoints take it', async () => {
  for (const on of [false, true]) {
    const h = await host({ elkDirect: on });
    try {
      assert.equal((await h.get('/ui/api/search?q=x&fast=2')).status, 400);
      assert.equal((await h.get('/ui/api/compare?code=4548736132580&fast=yes')).status, 400);
      assert.equal((await h.get('/ui/api/lookup?site=elkjop&id=774650&fast=')).status, 400);
      await (await h.get('/ui/api/search?q=airfryer&sites=elkjop&fast=1')).text();
      await (await h.get('/ui/api/search?q=other&sites=elkjop&fast=0')).text();
      const [a, b] = h.upstream.calls;
      assert.equal(a.elkDirect, on ? true : undefined);
      assert.equal(b.elkDirect, undefined);
    } finally { h.close(); }
  }
  const h = await host({ elkDirect: true });
  try {
    await (await h.get('/ui/api/compare?code=4548736132580&sites=elkjop&fast=1')).text();
    assert.equal(h.upstream.calls.at(-1).elkDirect, true);
    await (await h.get('/ui/api/compare?code=4548736132580&sites=elkjop')).text();
    assert.equal(h.upstream.calls.at(-1).elkDirect, undefined);
    await (await h.get('/ui/api/lookup?site=elkjop&id=774650&fast=1')).text();
    assert.equal(h.upstream.calls.at(-1).elkDirect, true);
  } finally { h.close(); }
});

test('the journal gets the per-shop retail lines (no query); the event log gets request id, endpoint and the search text', async () => {
  const h = await host();
  try {
    await (await h.get('/ui/api/search?q=very%20secret%20thing&sites=power,proshop&cat=tvs')).text();
    assert.ok(h.logs.some((l) => /^retail site=power status=ok ms=\d+/.test(l)));
    assert.ok(h.logs.some((l) => /^retail site=proshop status=ok ms=\d+/.test(l)));
    assert.ok(!h.logs.join('\n').includes('secret'));
    const ev = h.events.filter((e) => e.endpoint === 'ui-search');
    assert.equal(ev.length, 2);
    assert.equal(ev[0].rid, ev[1].rid);
    assert.match(ev[0].rid, /^[0-9a-f]{8}$/);
    assert.ok(ev.every((e) => e.q === 'very secret thing' && e.cat === 'tvs' && e.status === 'ok' && typeof e.items === 'number'));
    h.events.length = 0;
    await (await h.get('/ui/api/compare?code=4548736132580&sites=power')).text();
    assert.equal(h.events[0].endpoint, 'ui-compare');
    assert.equal(h.events[0].q, '4548736132580');
  } finally { h.close(); }
});

test('an upstream failure is logged with its kind and the shop, without any shop text or query', async () => {
  const bad = { calls: [], call: async () => ({ isError: true, content: [{ type: 'text', text: 'Error: browser closed' }] }) };
  const h = await host({ upstream: bad });
  try {
    const out = await lines(await h.get('/ui/api/search?q=secret&sites=power'));
    assert.equal(out[0].status, 'error');
    assert.ok(h.logs.includes('ui retail error site=power kind=backend'), h.logs.join('|'));
    assert.ok(!h.logs.join('\n').includes('secret'));
    assert.equal(h.events[0].kind, 'backend');
  } finally { h.close(); }
});
