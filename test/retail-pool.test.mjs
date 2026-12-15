import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { createUiUpstream } from '../gateway/ui-upstream.mjs';
import { createRetailRunner, createRetailTools } from '../gateway/retail.mjs';
import { BUSY_TEXT } from '../gateway/shape.mjs';

const OK = { content: [{ type: 'text', text: 'ok' }] };
const CLOSED = { isError: true, content: [{ type: 'text', text: '### Error\nError: browserBackend.callTool: Target page, context or browser has been closed' }] };
const text = (r) => r.content[0].text;

// A fake upstream like stock @playwright/mcp: a session that gets a second call while one is running fails the way
// the real one does. Counts sessions, overlaps and peak concurrency overall.
function fakeBrowser({ ms = 10, body = () => OK } = {}) {
  const st = { sessions: 0, closed: 0, running: 0, peak: 0, overlaps: 0, calls: 0 };
  const connect = async () => {
    const id = ++st.sessions;
    let busy = false;
    return {
      id,
      async callTool(name, args, opts) {
        st.calls++;
        if (busy) { st.overlaps++; return CLOSED; }
        busy = true;
        st.peak = Math.max(st.peak, ++st.running);
        try { await wait(ms, undefined, { signal: opts?.signal }); return body(args, id); } finally { busy = false; st.running--; }
      },
      async close() { st.closed++; },
    };
  };
  return { st, connect };
}

// ---- pool ----

test('pool: never more than N runs at once, one per worker', async () => {
  const f = fakeBrowser({ ms: 15 });
  const pool = createUiUpstream({ connect: f.connect, workers: 3 });
  try {
    const rs = await Promise.all(Array.from({ length: 20 }, () => pool.call(null, 'x', {})));
    assert.ok(rs.every((r) => !r.isError));
    assert.equal(f.st.overlaps, 0);
    assert.equal(f.st.peak, 3);
    assert.ok(f.st.sessions <= 3, 'sessions are reused, at most one per worker');
    assert.deepEqual(pool.stats(), { workers: 3, busy: 0, connected: f.st.sessions, queued: 0 });
  } finally { await pool.closeAll(); }
});

test('pool: queue is FIFO', async () => {
  const order = [];
  const f = fakeBrowser({ ms: 5, body: (a) => { order.push(a.n); return OK; } });
  const pool = createUiUpstream({ connect: f.connect, workers: 1 });
  try {
    await Promise.all(Array.from({ length: 8 }, (_, n) => pool.call(null, 'x', { n })));
    assert.deepEqual(order, [0, 1, 2, 3, 4, 5, 6, 7]);
  } finally { await pool.closeAll(); }
});

test('pool: an aborted run leaves the queue at once and never starts', async () => {
  const started = [];
  const f = fakeBrowser({ ms: 40, body: (a) => { started.push(a.n); return OK; } });
  const pool = createUiUpstream({ connect: f.connect, workers: 1 });
  try {
    const ac = new AbortController();
    const first = pool.call(null, 'x', { n: 0 });
    const queued = pool.call(null, 'x', { n: 1 }, { signal: ac.signal });
    const after = pool.call(null, 'x', { n: 2 });
    await wait(5);
    assert.equal(pool.stats().queued, 2);
    ac.abort();
    const r = await queued;
    assert.equal(r.isError, true);
    assert.match(text(r), /cancelled/);
    assert.equal(pool.stats().queued, 1, 'left the queue immediately');
    await Promise.all([first, after]);
    assert.deepEqual(started, [0, 2]);
    // already aborted before the call: never queued
    const pre = AbortSignal.abort();
    assert.match(text(await pool.call(null, 'x', { n: 3 }, { signal: pre })), /cancelled/);
    assert.deepEqual(started, [0, 2]);
  } finally { await pool.closeAll(); }
});

test('pool: full queue and wait timeout give the busy error result, not a throw', async () => {
  const logs = [];
  const f = fakeBrowser({ ms: 80 });
  const pool = createUiUpstream({ connect: f.connect, workers: 1, queueMax: 2, queueWaitMs: 30, log: (m) => logs.push(m) });
  try {
    const rs = await Promise.all([0, 1, 2, 3].map((n) => pool.call(null, 'x', { n })));
    assert.ok(!rs[0].isError, 'the running one finishes');
    // slot 1 and 2 waited in the queue: both timed out; slot 3 found the queue full
    assert.equal(text(rs[3]), BUSY_TEXT);
    assert.equal(text(rs[1]), BUSY_TEXT);
    assert.equal(text(rs[2]), BUSY_TEXT);
    assert.equal(rs[1].isError, true);
    assert.ok(logs.some((l) => /^retail queue full /.test(l)));
    assert.ok(logs.some((l) => /^retail queue timeout waited_ms=\d+ depth=\d+ workers=1$/.test(l)));
    assert.equal(pool.stats().queued, 0);
  } finally { await pool.closeAll(); }
});

test('pool: a run that waited noticeably is logged with depth and workers', async () => {
  const logs = [];
  const f = fakeBrowser({ ms: 300 });
  const pool = createUiUpstream({ connect: f.connect, workers: 1, log: (m) => logs.push(m) });
  try {
    await Promise.all([pool.call(null, 'x', {}), pool.call(null, 'x', {})]);
    const l = logs.filter((m) => m.startsWith('retail queue waited_ms='));
    assert.equal(l.length, 1);
    assert.match(l[0], /^retail queue waited_ms=\d+ depth=0 workers=1$/);
    assert.ok(!logs.some((m) => /"|secret/.test(m)));
  } finally { await pool.closeAll(); }
});

test('pool: a worker that lost its browser is dropped and reconnected on next use', async () => {
  let n = 0;
  let sessions = 0;
  let closed = 0;
  const pool = createUiUpstream({
    workers: 1,
    connect: async () => { const id = ++sessions; return { callTool: async () => (id === 1 && ++n === 2 ? CLOSED : OK), close: async () => { closed++; } }; },
  });
  try {
    assert.ok(!(await pool.call(null, 'x', {})).isError);
    assert.equal((await pool.call(null, 'x', {})).isError, true);
    assert.equal(closed, 1, 'dead session closed');
    assert.equal(pool.stats().connected, 0);
    assert.ok(!(await pool.call(null, 'x', {})).isError);
    assert.equal(sessions, 2, 'reconnected with a fresh session');
  } finally { await pool.closeAll(); }
  // connection loss as a throw is handled the same way
  let made = 0;
  const p2 = createUiUpstream({ workers: 1, connect: async () => { made++; return { callTool: async () => { if (made === 1) throw new Error('ECONNRESET'); return OK; }, close: async () => {} }; } });
  try {
    assert.equal((await p2.call(null, 'x', {})).isError, true);
    assert.ok(!(await p2.call(null, 'x', {})).isError);
    assert.equal(made, 2);
  } finally { await p2.closeAll(); }
});

// ---- retry with backoff ----

test('runner: up to 3 attempts with 500 then 1500 ms backoff, log format kept, not when aborted or busy', async () => {
  const good = { content: [{ type: 'text', text: '### Result\n' + JSON.stringify({ v: 1, ms: 1, sites: { power: { status: 'not_found', ms: 1 } } }) }] };
  const params = { sites: ['power'], kind: 'ean', value: '4548736132580' };
  const mk = (seq, log, sleeps, extra = {}) => {
    let i = 0;
    const calls = () => i;
    const run = createRetailRunner(async () => seq[Math.min(i++, seq.length - 1)], log, null, { sleep: async (ms) => { sleeps.push(ms); extra.onSleep?.(); } });
    return { run, calls };
  };
  // two failures then success
  let logs = [], sleeps = [];
  let t = mk([CLOSED, CLOSED, good], (m) => logs.push(m), sleeps);
  let r = await t.run(params, {});
  assert.ok(r.raw, 'third attempt succeeds');
  assert.equal(t.calls(), 3);
  assert.deepEqual(sleeps, [500, 1500]);
  assert.deepEqual(logs.filter((l) => l.startsWith('ui retail error')), ['ui retail error site=power kind=backend retry=1', 'ui retail error site=power kind=backend retry=2']);
  // always failing: 3 attempts then the backend error
  logs = []; sleeps = [];
  t = mk([CLOSED], (m) => logs.push(m), sleeps);
  r = await t.run(params, {});
  assert.match(r.error, /backend error/);
  assert.equal(t.calls(), 3);
  assert.deepEqual(sleeps, [500, 1500]);
  assert.equal(logs.at(-1), 'ui retail error site=power kind=backend');
  // aborted: no retry
  logs = []; sleeps = [];
  const ac = new AbortController();
  ac.abort();
  t = mk([CLOSED], (m) => logs.push(m), sleeps);
  await t.run(params, { signal: ac.signal });
  assert.equal(t.calls(), 1);
  assert.deepEqual(sleeps, []);
  // aborted during the pause: no further call
  logs = []; sleeps = [];
  const ac2 = new AbortController();
  t = mk([CLOSED], (m) => logs.push(m), sleeps, { onSleep: () => ac2.abort() });
  await t.run(params, { signal: ac2.signal });
  assert.equal(t.calls(), 1);
  // busy: not retried, passed on
  logs = []; sleeps = [];
  t = mk([{ isError: true, content: [{ type: 'text', text: BUSY_TEXT }] }], (m) => logs.push(m), sleeps);
  r = await t.run(params, {});
  assert.equal(r.error, BUSY_TEXT);
  assert.equal(t.calls(), 1);
  assert.deepEqual(logs, []);
});

// ---- the bug itself: many parallel retail runs on a session that fails on overlap ----

test('12 parallel product_compare / product_lookup calls through the pool: no backend errors, no overlap', async () => {
  const raw = (args) => ({ content: [{ type: 'text', text: '### Result\n' + JSON.stringify({ v: 1, ms: 1, sites: { power: { status: 'not_found', ms: 1 } } }) + '\n### Ran Playwright code\n' }] });
  const f = fakeBrowser({ ms: 20, body: raw });
  const logs = [];
  const pool = createUiUpstream({ connect: f.connect, workers: 3, log: (m) => logs.push(m) });
  try {
    const tools = createRetailTools((name, args, extra) => pool.call(null, name, args, { signal: extra?.signal }), (m) => logs.push(m), { backoffMs: [1, 1] });
    const jobs = [];
    for (let i = 0; i < 12; i++) {
      jobs.push(i % 2 ? tools.handle('product_compare', { ean: '4548736132580' }, {}) : tools.handle('product_lookup', { site: 'power', query: `thing ${i}` }, {}));
    }
    const rs = await Promise.all(jobs);
    assert.equal(rs.length, 12);
    for (const r of rs) assert.ok(!r.result.isError, text(r.result));
    assert.equal(f.st.overlaps, 0, 'no two calls ever overlapped on one session');
    assert.ok(f.st.peak <= 3);
    assert.ok(!logs.some((l) => /kind=backend/.test(l)), 'no backend errors, so no retries either');
  } finally { await pool.closeAll(); }
});

test('without the pool the same fake upstream fails (the fake models the real bug)', async () => {
  const f = fakeBrowser({ ms: 20 });
  const one = await f.connect();
  const rs = await Promise.all([one.callTool('x', {}), one.callTool('x', {})]);
  assert.equal(rs.filter((r) => r.isError).length, 1);
});
