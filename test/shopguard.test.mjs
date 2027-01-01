import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { createShopGuard, shopGuardOptions } from '../gateway/shopguard.mjs';
import { createUi } from '../gateway/ui.mjs';
import { createRetailRunner, createRetailTools, formatLookup, siteResult } from '../gateway/retail.mjs';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const textResult = (obj) => ({ content: [{ type: 'text', text: `### Result\n${JSON.stringify(obj)}\n### Ran Playwright code\n` }] });

// A guard on a fake clock (sleep advances it), so no test waits for real.
function fakeGuard(opts = {}) {
  const c = { t: 1_000_000, logs: [] };
  const g = createShopGuard({ now: () => c.t, sleep: async (ms) => { c.t += ms; await wait(0); }, log: (m) => c.logs.push(m), ...opts });
  return { c, g };
}
// An upstream whose answers per site come from a script; records the sites asked and the peak concurrency per site.
function scripted(answer) {
  const st = { asked: [], running: {}, peak: {}, starts: {} };
  return {
    st,
    async call(slot, name, args) {
      const P = JSON.parse(/const P = (\{.*\});\n/.exec(args.code)[1]);
      st.asked.push([...P.sites]);
      for (const s of P.sites) { st.running[s] = (st.running[s] || 0) + 1; st.peak[s] = Math.max(st.peak[s] || 0, st.running[s]); (st.starts[s] ||= []).push(Date.now()); }
      await wait(15);
      const out = { v: 1, ms: 1, sites: {} };
      for (const s of P.sites) { out.sites[s] = answer(s, P); st.running[s]--; }
      return textResult(out);
    },
  };
}
const ean = { kind: 'ean', value: '8720389032998' };
const compareP = (sites) => ({ sites, kind: 'ean', value: '8720389032998', mode: 'normal' });

test('gate: proshop is one at a time with a minimum gap, other shops are not held back', async () => {
  const { c, g } = fakeGuard({ limits: { proshop: { conc: 1, gapMs: 1500 } } });
  const up = scripted(() => ({ status: 'ok', ms: 1 }));
  const run = createRetailRunner((n, a, e) => up.call(null, n, a, e), () => {}, null, { guard: g });
  const rs = await Promise.all([
    ...Array.from({ length: 4 }, () => run(compareP(['proshop']), {}, {})),
    ...Array.from({ length: 4 }, () => run(compareP(['elkjop']), {}, {})),
  ]);
  assert.ok(rs.every((r) => r.raw));
  assert.equal(up.st.peak.proshop, 1);
  assert.equal(up.st.peak.elkjop, 4, 'other shops keep their parallelism');
  assert.equal(c.t - 1_000_000, 3 * 1500, 'three gaps of 1.5 s for four proshop starts');
});

test('gate: an aborted waiter leaves the queue without starting', async () => {
  const { g } = fakeGuard({ limits: { proshop: { conc: 1, gapMs: 0 } } });
  let release;
  const hold = new Promise((r) => { release = r; });
  const first = g.run({ sites: ['proshop'] }, undefined, () => hold.then(() => ({ raw: { sites: { proshop: { status: 'ok' } } } })));
  const ac = new AbortController();
  let started = false;
  const second = g.run({ sites: ['proshop'] }, ac.signal, async () => { started = true; return { raw: { sites: {} } }; });
  ac.abort();
  await assert.rejects(second, /aborted/);
  release();
  await first;
  assert.equal(started, false);
});

test('cooldown: block pauses 10 min, doubles up to 60, resets on ok or not_found, answers at once while paused', async () => {
  const { c, g } = fakeGuard({});
  let mode = 'blocked';
  const up = scripted((s) => ({ status: mode, ms: 1 }));
  const run = createRetailRunner((n, a, e) => up.call(null, n, a, e), () => {}, null, { guard: g });
  const asked = () => up.st.asked.length;

  let r = await run(compareP(['proshop']), {}, {});
  assert.equal(r.raw.sites.proshop.status, 'blocked');
  assert.equal(r.raw.sites.proshop.paused, true, 'the answer that started the pause says so');
  assert.ok(r.raw.sites.proshop.retry_in_s <= 600 && r.raw.sites.proshop.retry_in_s > 590);
  assert.deepEqual(c.logs, ['shop paused site=proshop min=10']);

  // while paused: instant, no request, other shops unaffected, mixed run only asks the live shops
  r = await run(compareP(['proshop']), {}, {});
  assert.equal(asked(), 1);
  assert.equal(r.raw.sites.proshop.status, 'blocked');
  assert.match(r.raw.sites.proshop.paused_until, /^\d{4}-\d\d-\d\dT/);
  mode = 'ok';
  r = await run(compareP(['proshop', 'power']), {}, {});
  assert.deepEqual(up.st.asked.at(-1), ['power']);
  assert.equal(r.raw.sites.power.status, 'ok');
  assert.equal(r.raw.sites.proshop.status, 'blocked');
  assert.equal(siteResult('proshop', r.raw.sites.proshop).paused_until, r.raw.sites.proshop.paused_until);
  assert.ok(siteResult('proshop', r.raw.sites.proshop).retry_in_s > 0);

  // pause over -> blocked again -> 20 min, then 40, 60 (cap), 60
  const mins = [];
  mode = 'blocked';
  for (let i = 0; i < 4; i++) {
    c.t += 61 * 60000;
    await run(compareP(['proshop']), {}, {});
    mins.push(Number(/min=(\d+)/.exec(c.logs.at(-1))[1]));
  }
  assert.deepEqual(mins, [20, 40, 60, 60]);

  // a real answer resets the level; the next block pauses 10 min again
  c.t += 61 * 60000;
  mode = 'not_found';
  await run(compareP(['proshop']), {}, {});
  mode = 'blocked';
  await run(compareP(['proshop']), {}, {});
  assert.equal(c.logs.at(-1), 'shop paused site=proshop min=10');
  c.t += 11 * 60000;
  mode = 'ok';
  await run(compareP(['proshop']), {}, {});
  mode = 'blocked';
  await run(compareP(['proshop']), {}, {});
  assert.equal(c.logs.at(-1), 'shop paused site=proshop min=10');
});

test('MCP text says the shop is paused and when it retries', () => {
  const raw = { sites: { proshop: { status: 'blocked', paused: true, retry_in_s: 540, paused_until: 'x' } } };
  const f = formatLookup('proshop', raw, 'normal');
  assert.match(f.text, /paused.*9 min/);
  assert.equal(formatLookup('proshop', { sites: { proshop: { status: 'blocked' } } }, 'normal').text, 'proshop: blocked by the site');
});

test('MCP tools share the guard: a pause started elsewhere answers the tool without a request', async () => {
  const { g } = fakeGuard({});
  g.record('proshop', 'blocked');
  const up = scripted(() => ({ status: 'ok', ms: 1 }));
  const tools = createRetailTools((n, a, e) => up.call(null, n, a, e), () => {}, { guard: g });
  const r = await tools.handle('product_lookup', { site: 'proshop', ean: '8720389032998' }, {});
  assert.equal(up.st.asked.length, 0);
  assert.match(r.result.content[0].text, /proshop: blocked by the site; paused, not asked again for 10 min/);
});

test('env options: proshop defaults, overrides, bad values', () => {
  const d = shopGuardOptions({});
  assert.deepEqual(d.limits.proshop, { conc: 1, gapMs: 1500 });
  assert.deepEqual(d.limits.elkjop, { conc: 0, gapMs: 0 });
  assert.equal(d.pauseMin, 10);
  assert.equal(d.pauseMaxMin, 60);
  const o = shopGuardOptions({ BRMCP_SHOP_GAP_MS_PROSHOP: '3000', BRMCP_SHOP_CONC_POWER: '2', BRMCP_SHOP_PAUSE_MIN: '5', BRMCP_SHOP_PAUSE_MAX_MIN: '30' });
  assert.deepEqual([o.limits.proshop.gapMs, o.limits.power.conc, o.pauseMin, o.pauseMaxMin], [3000, 2, 5, 30]);
  assert.throws(() => shopGuardOptions({ BRMCP_SHOP_GAP_MS_PROSHOP: 'fast' }));
});

// ---- the page API: not_found per shop+code is cached, blocked / timeout / error are not ----

async function uiHost(upstream, guard) {
  const ui = createUi({ ui: { enabled: true, authOff: true }, upstream, log: () => {}, guard });
  const srv = http.createServer((req, res) => ui.handle(req, res, new URL(req.url, 'http://x')).catch(() => res.end()));
  srv.listen(0, '127.0.0.1');
  await once(srv, 'listening');
  const base = `http://127.0.0.1:${srv.address().port}`;
  const lines = async (p) => (await (await fetch(base + p, { headers: { 'sec-fetch-site': 'same-origin' } })).text()).split('\n').filter(Boolean).map((l) => JSON.parse(l));
  return { lines, close: () => { srv.closeAllConnections(); srv.close(); } };
}

test('compare: not_found is cached per shop and code, blocked and timeout are not', async () => {
  let status = 'not_found';
  const up = scripted(() => ({ status, ms: 1 }));
  const h = await uiHost(up);
  try {
    const q = '/ui/api/compare?code=8720389032998&sites=power';
    assert.equal((await h.lines(q))[0].status, 'not_found');
    // a different request (other site list) for the same shop + code: answered from the shop cache
    assert.equal((await h.lines('/ui/api/compare?code=8720389032998&sites=power,komplett')).find((l) => l.site === 'power').status, 'not_found');
    assert.equal(up.st.asked.filter((a) => a.includes('power')).length, 1);

    status = 'timeout';
    for (let i = 0; i < 2; i++) assert.equal((await h.lines('/ui/api/compare?code=4006381333931&sites=proshop'))[0].status, 'timeout');
    assert.equal(up.st.asked.filter((a) => a.includes('proshop')).length, 2, 'timeouts are asked again');
    status = 'blocked';
    for (let i = 0; i < 2; i++) assert.equal((await h.lines('/ui/api/compare?code=5901234123457&sites=elkjop'))[0].status, 'blocked');
    assert.equal(up.st.asked.filter((a) => a.includes('elkjop')).length, 2, 'blocked answers are not cached');
  } finally { h.close(); }
});

test('compare API: a paused shop is answered at once with the pause fields', async () => {
  const { g } = fakeGuard({});
  g.record('proshop', 'blocked');
  const up = scripted(() => ({ status: 'ok', ms: 1 }));
  const h = await uiHost(up, g);
  try {
    const [l] = await h.lines('/ui/api/compare?code=8720389032998&sites=proshop');
    assert.equal(l.status, 'blocked');
    assert.ok(l.retry_in_s > 0 && l.paused_until);
    assert.equal(up.st.asked.length, 0);
  } finally { h.close(); }
});
