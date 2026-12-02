import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { createUi, MAX_PER_MINUTE } from '../gateway/ui.mjs';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const textResult = (obj) => ({ content: [{ type: 'text', text: `### Result\n${JSON.stringify(obj)}\n### Ran Playwright code\n` }] });

// An upstream that answers the list-mode browser code: 10 candidates per shop and page, the same model at several shops.
function mockUpstream({ delays = {}, statuses = {}, pages = 2 } = {}) {
  const calls = [];
  const DOM = { elkjop: 'www.elkjop.no', komplett: 'www.komplett.no', proshop: 'www.proshop.no', power: 'www.power.no' };
  const item = (site, i) => {
    const model = i % 3 === 0 ? `SHARED${i}` : `${site.toUpperCase()}${i}`;
    const base = { id: String(1000 + i), url: `https://${DOM[site]}/p/${1000 + i}` };
    const price = 100 + i * 10 + (site === 'power' ? 5 : 0);
    if (site === 'power') return { ...base, api: { title: `Thing ${model}`, price, mpn: model } };
    if (site === 'proshop') return { ...base, name: `Thing ${model}`, price: `${price},-`, mpn: model };
    if (site === 'komplett') return { ...base, ld: { name: `Thing ${model}`, mpn: model, offers: [{ price: String(price) }] } };
    return { ...base, dyn: { title: `Thing ${model}`, mpn: model, price: { current: [price] } } };
  };
  return {
    calls,
    async call(slot, name, args) {
      assert.equal(name, 'browser_run_code_unsafe');
      const P = JSON.parse(/const P = (\{.*\});\n/.exec(args.code)[1]);
      calls.push(P);
      assert.equal(P.kind, 'query');
      assert.equal(P.list, true);
      const site = P.sites[0];
      await wait(delays[site] || 0);
      const out = { v: 1, ms: 1, sites: {} };
      if (statuses[site]) out.sites[site] = { status: statuses[site], ms: 1 };
      else {
        const first = P.offset;
        const items = [];
        for (let i = first; i < first + P.limit && i < pages * P.limit; i++) items.push(item(site, i));
        out.sites[site] = { status: 'ok', ms: 1, items, more: first + P.limit < pages * P.limit };
      }
      return textResult(out);
    },
  };
}

async function host(opts = {}) {
  const logs = [];
  const upstream = opts.upstream || mockUpstream();
  const ui = createUi({ ui: { enabled: true, authOff: true }, upstream, log: (m) => logs.push(m), now: opts.now });
  const srv = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (ui.owns(url.pathname)) ui.handle(req, res, url).catch(() => res.end());
    else { res.writeHead(404); res.end(); }
  });
  srv.listen(0, '127.0.0.1');
  await once(srv, 'listening');
  const base = `http://127.0.0.1:${srv.address().port}`;
  const get = (path, headers = {}) => fetch(base + path, { headers: { 'sec-fetch-site': 'same-origin', ...headers } });
  return { base, get, logs, upstream, close: () => { srv.closeAllConnections(); srv.close(); } };
}
const ndjson = async (res) => (await res.text()).split('\n').filter(Boolean).map((l) => JSON.parse(l));

test('search streams one NDJSON line per shop as each answers, merged-ready items with ranks, then done', async () => {
  const h = await host({ upstream: mockUpstream({ delays: { power: 5, proshop: 60, elkjop: 120, komplett: 180 } }) });
  try {
    const r = await h.get('/ui/api/search?q=airfryer');
    assert.equal(r.status, 200);
    assert.ok(r.headers.get('content-type').startsWith('application/x-ndjson'));
    assert.equal(r.headers.get('cache-control'), 'no-store');
    const stamps = [];
    const dec = new TextDecoder();
    let buf = '';
    const t0 = Date.now();
    for await (const chunk of r.body) {
      buf += dec.decode(chunk, { stream: true });
      let i;
      while ((i = buf.indexOf('\n')) >= 0) { stamps.push([JSON.parse(buf.slice(0, i)), Date.now() - t0]); buf = buf.slice(i + 1); }
    }
    assert.deepEqual(stamps.map(([o]) => o.site || 'done'), ['power', 'proshop', 'elkjop', 'komplett', 'done']);
    assert.ok(stamps[0][1] < stamps[3][1] - 80, 'the first shop was streamed before the last one finished');
    const power = stamps[0][0];
    assert.equal(power.status, 'ok');
    assert.equal(power.items.length, 10);
    assert.equal(power.more, true);
    assert.deepEqual(power.items[0], { id: '1000', name: 'Thing SHARED0', price: 105, before: null, url: 'https://www.power.no/p/1000', mpn: 'SHARED0', ean: '', brand: '', rank: 1 });
    assert.equal(power.items[9].rank, 10);
    assert.equal(h.upstream.calls.length, 4, 'one run per shop');
    assert.ok(h.upstream.calls.every((c) => c.offset === 0 && c.limit === 10 && c.value === 'airfryer'));
  } finally { h.close(); }
});

test('search: load more asks only the chosen shops for the next window; ranks continue; the end says more=false', async () => {
  const h = await host();
  try {
    const r = await ndjson(await h.get('/ui/api/search?q=airfryer&sites=power,komplett&offset=10&limit=10'));
    const lines = r.filter((l) => l.site);
    assert.deepEqual(lines.map((l) => l.site).sort(), ['komplett', 'power']);
    for (const l of lines) {
      assert.equal(l.items[0].rank, 11);
      assert.equal(l.more, false);
    }
    assert.deepEqual(h.upstream.calls.map((c) => [c.sites[0], c.offset]).sort(), [['komplett', 10], ['power', 10]]);
  } finally { h.close(); }
});

test('search: failed shops stream their status, the others still answer; failures are not cached', async () => {
  const up = mockUpstream({ statuses: { proshop: 'blocked', elkjop: 'timeout' } });
  const h = await host({ upstream: up });
  try {
    const r = await ndjson(await h.get('/ui/api/search?q=sony'));
    const by = Object.fromEntries(r.filter((l) => l.site).map((l) => [l.site, l]));
    assert.equal(by.proshop.status, 'blocked');
    assert.equal(by.elkjop.status, 'timeout');
    assert.equal(by.power.status, 'ok');
    assert.equal(by.proshop.items, undefined);
    assert.equal(up.calls.length, 4);
    await ndjson(await h.get('/ui/api/search?q=sony'));
    assert.equal(up.calls.length, 4 + 2, 'only the two failed shops were asked again');
    const third = await ndjson(await h.get('/ui/api/search?q=sony'));
    assert.equal(third.filter((l) => l.site).length, 4);
  } finally { h.close(); }
});

test('search: a repeated search (any case or spacing) comes from the cache, per shop and window', async () => {
  const up = mockUpstream();
  const h = await host({ upstream: up });
  try {
    await ndjson(await h.get('/ui/api/search?q=Sony%20%20WH-1000XM5'));
    assert.equal(up.calls.length, 4);
    const again = await ndjson(await h.get('/ui/api/search?q=sony+wh-1000xm5'));
    assert.equal(up.calls.length, 4);
    assert.equal(again.filter((l) => l.status === 'ok').length, 4);
    await ndjson(await h.get('/ui/api/search?q=sony+wh-1000xm5&offset=10'));
    assert.equal(up.calls.length, 8, 'the next window is a different request');
    assert.ok(h.logs.some((l) => /api=search status=200 .* cache=1/.test(l)));
  } finally { h.close(); }
});

test('search: input validation is a 400 JSON error and never reaches the browser', async () => {
  const h = await host();
  try {
    for (const q of ['', '?q=', '?q=a&limit=0', '?q=a&limit=21', '?q=a&limit=x', '?q=a&offset=-1', '?q=a&offset=201', '?q=a&sites=prisjakt', '?q=a&sites=power,power', '?q=a&mode=full', `?q=${'a'.repeat(101)}`, '?q=a%07']) {
      const r = await h.get(`/ui/api/search${q}`);
      assert.equal(r.status, 400, q);
      assert.equal(r.headers.get('cache-control'), 'no-store');
      assert.equal(typeof (await r.json()).error, 'string');
    }
    assert.equal(h.upstream.calls.length, 0);
  } finally { h.close(); }
});

test('search: same-origin rule, GET only, and the rate limit apply like the other API routes', async () => {
  const h = await host();
  try {
    assert.equal((await h.get('/ui/api/search?q=a', { 'sec-fetch-site': 'cross-site' })).status, 403);
    assert.equal((await fetch(`${h.base}/ui/api/search?q=a`)).status, 403);
    const post = await fetch(`${h.base}/ui/api/search?q=a`, { method: 'POST', headers: { 'sec-fetch-site': 'same-origin' } });
    assert.equal(post.status, 405);
    let limited = 0;
    for (let i = 0; i < MAX_PER_MINUTE + 3; i++) {
      const r = await h.get('/ui/api/search?q=');
      if (r.status === 429) limited++;
      await r.arrayBuffer();
    }
    assert.ok(limited >= 1, 'rate limit reached');
  } finally { h.close(); }
});

test('search: at most 2 requests at once; a cached search needs no slot', async () => {
  let release;
  const hold = new Promise((r) => { release = r; });
  const up = mockUpstream();
  const orig = up.call.bind(up);
  up.call = async (...a) => { await hold; return orig(...a); };
  const h = await host({ upstream: up });
  try {
    const a = h.get('/ui/api/search?q=one&sites=power');
    const b = h.get('/ui/api/search?q=two&sites=power');
    await wait(30);
    const c = await h.get('/ui/api/search?q=three&sites=power');
    assert.equal(c.status, 429);
    await c.arrayBuffer();
    release();
    for (const r of [await a, await b]) await r.arrayBuffer();
    const cached = await h.get('/ui/api/search?q=two&sites=power');
    assert.equal(cached.status, 200);
    await cached.arrayBuffer();
  } finally { release(); h.close(); }
});

test('search: log lines carry no query, shop data or arguments', async () => {
  const h = await host();
  try {
    await ndjson(await h.get('/ui/api/search?q=my%20secret%20thing&sites=power'));
    for (const l of h.logs) assert.match(l, /^(ui api=search status=\d+ ms=\d+( shops_ok=\d+)?( cache=1)?|retail site=[a-z]+ status=[a-z_]+ ms=\d+( via=[a-z]+)?)$/);
    const text = h.logs.join('\n');
    assert.match(text, /api=search status=200/);
    assert.ok(!/secret|thing|sites|offset|limit/i.test(text), text);
  } finally { h.close(); }
});

test('the page serves merge.js with a content hash next to app.js, and keeps CSP and headers', async () => {
  const h = await host();
  try {
    const html = await (await h.get('/')).text();
    assert.match(html, /<script src="\/ui\/merge\.js\?v=[0-9a-f]{12}" defer>/);
    assert.match(html, /<script src="\/ui\/app\.js\?v=[0-9a-f]{12}" defer>/);
    // every script and stylesheet the page loads carries a content hash, new ones included
    for (const src of html.match(/(?:src|href)="\/ui\/[^"]+\.(?:js|css)[^"]*"/g)) assert.match(src, /\?v=[0-9a-f]{12}"$/, src);
    assert.match(html, /\/ui\/barcode\.js\?v=[0-9a-f]{12}/);
    assert.ok(html.indexOf('merge.js') < html.indexOf('app.js'), 'merge.js loads first');
    assert.match(html, /<option value="all">All shops<\/option>\s*<option value="elkjop">/);
    const m = await h.get('/ui/merge.js');
    assert.equal(m.status, 200);
    assert.ok(m.headers.get('content-type').startsWith('text/javascript'));
    assert.match(m.headers.get('content-security-policy'), /script-src 'self'/);
    const js = await m.text();
    assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(/.test(js));
    assert.match(html, /id="more"/);
    assert.match(html, /<kbd>l<\/kbd>/);
    // value.js: hashed like merge.js, loaded before the app, CSP-safe (no inline code, no string evaluation)
    assert.match(html, /<script src="\/ui\/value\.js\?v=[0-9a-f]{12}" defer>/);
    assert.ok(html.indexOf('merge.js') < html.indexOf('value.js') && html.indexOf('value.js') < html.indexOf('app.js'));
    const v = await h.get('/ui/value.js');
    assert.equal(v.status, 200);
    assert.ok(v.headers.get('content-type').startsWith('text/javascript'));
    const vjs = await v.text();
    assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function/.test(vjs));
    assert.ok(!/<script(?![^>]*src=)[^>]*>/.test(html), 'no inline scripts');
    assert.ok(!/\son[a-z]+=/.test(html), 'no inline handlers');
  } finally { h.close(); }
});
