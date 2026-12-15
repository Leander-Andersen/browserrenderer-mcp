import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { createUi } from '../gateway/ui.mjs';
import { createUiUpstream } from '../gateway/ui-upstream.mjs';

// The price page's runs go through the worker pool: parallel requests never share a session.
// The fake session fails the way the real one does when a second call overlaps a running one.
const EAN = '4548736132580';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function shopResult(P) {
  const out = { v: 1, ms: 1, sites: {} };
  for (const s of P.sites) out.sites[s] = { status: 'not_found', ms: 1 };
  if (P.prisjakt) out.prisjakt = { status: 'not_found', ms: 1 };
  return { content: [{ type: 'text', text: `### Result\n${JSON.stringify(out)}\n### Ran Playwright code\n` }] };
}

test('ui: parallel compare requests run through the worker pool without overlap on any session', async () => {
  let running = 0;
  let peak = 0;
  let overlaps = 0;
  let sessions = 0;
  const pool = createUiUpstream({
    workers: 3,
    connect: async () => {
      sessions++;
      let busy = false;
      return {
        async callTool(name, args) {
          if (busy) { overlaps++; return { isError: true, content: [{ type: 'text', text: '### Error\nError: browserBackend.callTool: Target page, context or browser has been closed' }] }; }
          busy = true; running++; peak = Math.max(peak, running);
          try {
            await sleep(15);
            return shopResult(JSON.parse(/const P = (\{.*\});\n/.exec(args.code)[1]));
          } finally { busy = false; running--; }
        },
        async close() {},
      };
    },
  });
  const logs = [];
  const ui = createUi({ ui: { enabled: true, authOff: true }, upstream: pool, log: (m) => logs.push(m) });
  const srv = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (ui.owns(url.pathname)) ui.handle(req, res, url).catch(() => res.end());
    else { res.writeHead(404); res.end(); }
  });
  srv.listen(0, '127.0.0.1');
  await once(srv, 'listening');
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    const eans = [EAN, '5901234123457'];
    const all = await Promise.all(eans.map(async (e) => {
      const r = await fetch(`${base}/ui/api/compare?code=${e}&sites=power,proshop,elkjop,komplett`, { headers: { 'sec-fetch-site': 'same-origin' } });
      assert.equal(r.status, 200);
      return (await r.text()).trim().split('\n').map((l) => JSON.parse(l));
    }));
    for (const lines of all) {
      assert.ok(lines.filter((l) => l.site).length >= 4);
      assert.ok(lines.every((l) => l.status !== 'error'), JSON.stringify(lines));
    }
    assert.equal(overlaps, 0);
    assert.ok(peak >= 2 && peak <= 3, `peak ${peak}`);
    assert.ok(sessions <= 3);
    assert.ok(!logs.some((l) => /kind=backend/.test(l)));
  } finally { srv.close(); srv.closeAllConnections?.(); await pool.closeAll(); }
});
