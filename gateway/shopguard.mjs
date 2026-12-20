// Per-shop politeness for everything that asks a shop (the price page API and the MCP tools share one guard):
//  - a gate per shop: at most `conc` requests in flight and at least `gapMs` between starts (0 = unlimited / no gap),
//  - a cooldown (circuit breaker): a shop that answers `blocked` is not asked again for a while. The pause starts at
//    `pauseMin` minutes, doubles on each further block up to `pauseMaxMin`, and resets on the next real answer
//    (ok / not_found). While paused the shop is answered at once, without a request, as
//    { status: 'blocked', paused: true, paused_until: ISO, retry_in_s }.

export const DEFAULT_SITE_LIMITS = { proshop: { conc: 1, gapMs: 1500 } };

const delay = (ms, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) return reject(new Error('aborted'));
  const t = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
  const onAbort = () => { clearTimeout(t); reject(new Error('aborted')); };
  signal?.addEventListener('abort', onAbort, { once: true });
});

// opts: { limits: { site: { conc, gapMs } }, pauseMin, pauseMaxMin, now, sleep, log }
export function createShopGuard(opts = {}) {
  const now = opts.now || Date.now;
  const sleep = opts.sleep || delay;
  const log = opts.log || (() => {});
  const pauseMin = opts.pauseMin ?? 10;
  const pauseMaxMin = Math.max(pauseMin, opts.pauseMaxMin ?? 60);
  const limits = { ...DEFAULT_SITE_LIMITS, ...(opts.limits || {}) };
  const gates = new Map(); // site -> { running, lastStart, waiters: [] }
  const pauses = new Map(); // site -> { until, level }

  const limitOf = (site) => {
    const l = limits[site] || {};
    return { conc: l.conc > 0 ? l.conc : Infinity, gapMs: l.gapMs > 0 ? l.gapMs : 0 };
  };
  const gateOf = (site) => {
    if (!gates.has(site)) gates.set(site, { running: 0, lastStart: -Infinity, waiters: [] });
    return gates.get(site);
  };
  const gated = (site) => { const l = limitOf(site); return l.conc !== Infinity || l.gapMs > 0; };

  // Resolves when the caller may start a request to the shop; returns the release function.
  async function enter(site, signal) {
    const g = gateOf(site);
    const { conc, gapMs } = limitOf(site);
    // FIFO: wait for a free slot, then for the gap since the previous start.
    if (g.running >= conc || g.waiters.length) {
      await new Promise((resolve, reject) => {
        const w = { resolve, reject };
        g.waiters.push(w);
        signal?.addEventListener('abort', () => {
          const i = g.waiters.indexOf(w);
          if (i >= 0) { g.waiters.splice(i, 1); reject(new Error('aborted')); }
        }, { once: true });
        if (signal?.aborted) { const i = g.waiters.indexOf(w); if (i >= 0) g.waiters.splice(i, 1); reject(new Error('aborted')); }
      });
    } else {
      g.running++;
    }
    // A slot is ours (running already counted).
    const release = () => {
      g.running--;
      const next = g.waiters.shift();
      if (next) { g.running++; next.resolve(); }
    };
    try {
      const wait = g.lastStart + gapMs - now();
      if (wait > 0) await sleep(wait, signal);
      g.lastStart = now();
    } catch (e) { release(); throw e; }
    return release;
  }

  const pausedInfo = (site) => {
    const p = pauses.get(site);
    if (!p || p.until <= now()) return null;
    return { paused: true, paused_until: new Date(p.until).toISOString(), retry_in_s: Math.max(1, Math.ceil((p.until - now()) / 1000)) };
  };

  function record(site, status) {
    if (status === 'blocked') {
      const p = pauses.get(site);
      if (p && p.until > now()) return; // a run that was already in flight when the pause began
      const level = (p ? p.level : 0) + 1;
      const min = Math.min(pauseMin * 2 ** (level - 1), pauseMaxMin);
      pauses.set(site, { until: now() + min * 60000, level });
      log(`shop paused site=${site} min=${min}`);
    } else if (status === 'ok' || status === 'not_found') {
      pauses.delete(site);
    }
  }

  // Runs fn(params) for the sites of params that are not paused, through the gates. fn returns { raw, ... } | { error, ... }.
  // Paused sites are answered without a request. Statuses of the answered sites feed the cooldown.
  async function run(params, signal, fn) {
    const all = params.sites || [];
    const paused = {};
    const live = [];
    for (const s of all) {
      const info = pausedInfo(s);
      if (info) paused[s] = { status: 'blocked', ...info, ms: 0 }; else live.push(s);
    }
    if (!live.length && !params.prisjakt) return { raw: { v: 1, ms: 0, sites: paused }, rawTextChars: 0 };
    const releases = [];
    try {
      for (const s of [...live].sort()) if (gated(s)) releases.push(await enter(s, signal));
      const r = await fn(live.length === all.length ? params : { ...params, sites: live });
      if (r && r.raw && r.raw.sites) {
        for (const s of live) {
          const st = r.raw.sites[s];
          if (!st) continue;
          record(s, st.status);
          if (st.status === 'blocked') Object.assign(st, pausedInfo(s) || {});
        }
        Object.assign(r.raw.sites, paused);
      } else if (r && r.raw && Object.keys(paused).length) r.raw.sites = { ...(r.raw.sites || {}), ...paused };
      return r;
    } finally {
      for (const rel of releases) rel();
    }
  }

  return { run, record, pausedInfo, enter, stats: () => ({ paused: [...pauses.keys()].filter((s) => pausedInfo(s)) }) };
}

// Guard options from the environment. Per shop (SITE = ELKJOP, KOMPLETT, PROSHOP, POWER):
//   BRMCP_SHOP_CONC_<SITE>  requests in flight at once (0 = unlimited; default 1 for proshop, unlimited for the others)
//   BRMCP_SHOP_GAP_MS_<SITE>  minimum ms between request starts (0 = none; default 1500 for proshop, 0 for the others)
// BRMCP_SHOP_PAUSE_MIN (default 10) and BRMCP_SHOP_PAUSE_MAX_MIN (default 60): length of the pause after a bot block.
export function shopGuardOptions(env = process.env, sites = ['elkjop', 'komplett', 'proshop', 'power']) {
  const num = (name, def, max) => {
    const raw = env[name];
    if (raw === undefined || String(raw).trim() === '') return def;
    if (!/^\d{1,9}$/.test(String(raw).trim())) throw new Error(`${name} must be a whole number`);
    return Math.min(Number(raw), max);
  };
  const limits = {};
  for (const s of sites) {
    const d = DEFAULT_SITE_LIMITS[s] || { conc: 0, gapMs: 0 };
    const S = s.toUpperCase();
    limits[s] = { conc: num(`BRMCP_SHOP_CONC_${S}`, d.conc, 16), gapMs: num(`BRMCP_SHOP_GAP_MS_${S}`, d.gapMs, 600000) };
  }
  const pauseMin = Math.max(1, num('BRMCP_SHOP_PAUSE_MIN', 10, 1440));
  return { limits, pauseMin, pauseMaxMin: Math.max(pauseMin, num('BRMCP_SHOP_PAUSE_MAX_MIN', 60, 1440)) };
}
