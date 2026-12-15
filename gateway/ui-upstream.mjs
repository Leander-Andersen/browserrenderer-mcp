// Retail worker pool: N upstream browser sessions owned by the gateway itself (not one of the public MCP
// sessions), shared by every retail run (the price page and the product_lookup / product_compare tools).
// A worker runs at most ONE call at a time: concurrent browser_run_code_unsafe calls on one session race
// each other's tab open/close ("Target page, context or browser has been closed"). Calls wait in a FIFO
// queue for a free worker. Sessions are opened lazily, closed after idleMs without use, and dropped when
// they report a lost browser/connection (reconnected on next use).
import { errorResult, BUSY_TEXT } from './shape.mjs';

const DEAD = /Target page, context or browser has been closed|Target closed|Browser has been closed|socket|ECONNRESET|ECONNREFUSED|not connected|connection closed|transport closed|fetch failed/i;

// connect() -> Promise<{ callTool(name, args, { timeout, signal }) -> result, close() }>
export function createUiUpstream({
  connect, workers = 3, queueMax = 100, queueWaitMs = 90000, idleMs = 600000, timeoutMs = 120000, log = () => {}, now = Date.now,
}) {
  const pool = Array.from({ length: Math.max(1, workers) }, () => ({ client: null, connecting: null, last: now(), busy: false }));
  const queue = []; // FIFO of waiters { grant(worker), cancel(result), enqueued }
  let closed = false;

  async function open(w) {
    if (w.client) return w.client;
    if (!w.connecting) w.connecting = connect().then((c) => { w.client = c; return c; }).finally(() => { w.connecting = null; });
    return w.connecting;
  }

  function discard(w) {
    const c = w.client;
    w.client = null;
    if (c) c.close().catch(() => {});
  }

  // Hand freed workers to the waiting calls, oldest first (cancelled waiters have already left the queue).
  function dispatch() {
    while (queue.length) {
      const w = pool.find((x) => !x.busy);
      if (!w) return;
      const waiter = queue.shift();
      w.busy = true;
      waiter.grant(w);
    }
  }

  // Resolve to a reserved worker, or to { result } when the caller should get that error result instead.
  function acquire(signal) {
    if (signal?.aborted) return Promise.resolve({ result: errorResult('Request cancelled.') });
    if (closed) return Promise.resolve({ result: errorResult(BUSY_TEXT) });
    const free = queue.length ? null : pool.find((x) => !x.busy);
    if (free) { free.busy = true; return Promise.resolve({ worker: free, waited: 0, depth: 0 }); }
    if (queue.length >= queueMax) { log(`retail queue full depth=${queue.length} workers=${pool.length}`); return Promise.resolve({ result: errorResult(BUSY_TEXT) }); }
    return new Promise((resolve) => {
      const waiter = { enqueued: now() };
      let timer = null;
      const leave = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        const i = queue.indexOf(waiter);
        if (i >= 0) queue.splice(i, 1);
      };
      const onAbort = () => { leave(); resolve({ result: errorResult('Request cancelled.') }); };
      waiter.grant = (worker) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        resolve({ worker, waited: now() - waiter.enqueued, depth: queue.length });
      };
      waiter.cancel = (result) => { leave(); resolve({ result }); };
      timer = setTimeout(() => { log(`retail queue timeout waited_ms=${now() - waiter.enqueued} depth=${queue.length} workers=${pool.length}`); waiter.cancel(errorResult(BUSY_TEXT)); }, queueWaitMs);
      timer.unref?.();
      signal?.addEventListener('abort', onAbort, { once: true });
      queue.push(waiter);
    });
  }

  function release(w) {
    w.busy = false;
    w.last = now();
    dispatch();
  }

  // call(slot, name, args, extra) -> tool result (an error result, never a throw, on backend trouble).
  // slot is accepted for compatibility with the page's caller and ignored: any worker may serve any call.
  async function call(_slot, name, args, extra) {
    const got = await acquire(extra?.signal);
    if (got.result) return got.result;
    const w = got.worker;
    if (got.waited >= 250) log(`retail queue waited_ms=${got.waited} depth=${got.depth} workers=${pool.length}`);
    try {
      if (extra?.signal?.aborted) return errorResult('Request cancelled.');
      let res;
      try {
        const c = await open(w);
        res = await c.callTool(name, args, { timeout: timeoutMs, signal: extra?.signal });
      } catch (e) {
        const msg = String(e && e.message);
        log(`ui upstream call failed: ${msg.slice(0, 120)}`);
        if (!/timed out|abort/i.test(msg)) discard(w);
        return errorResult('Browser backend error.');
      }
      if (res && res.isError && DEAD.test(JSON.stringify(res.content || '').slice(0, 2000))) { log('ui upstream worker lost its browser, dropping it'); discard(w); }
      return res;
    } finally {
      release(w);
    }
  }

  // Close workers idle for idleMs (called by a timer).
  async function sweep() {
    const t = now();
    for (const w of pool) {
      if (w.client && !w.busy && t - w.last >= idleMs) { log('ui upstream closing idle worker'); discard(w); }
    }
  }
  const timer = setInterval(() => { sweep().catch(() => {}); }, Math.min(60000, Math.max(1000, Math.floor(idleMs / 2))));
  timer.unref();

  async function closeAll() {
    closed = true;
    clearInterval(timer);
    for (const waiter of queue.splice(0)) waiter.cancel(errorResult(BUSY_TEXT));
    await Promise.allSettled(pool.map(async (w) => { const c = w.client; w.client = null; if (c) await c.close().catch(() => {}); }));
  }

  const stats = () => ({ workers: pool.length, busy: pool.filter((w) => w.busy).length, connected: pool.filter((w) => w.client).length, queued: queue.length });
  return { call, sweep, closeAll, stats, size: () => pool.filter((w) => w.client).length };
}
