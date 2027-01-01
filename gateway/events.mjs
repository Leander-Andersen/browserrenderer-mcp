// Local JSON-lines event log of the retail lookups (one line per shop per API / MCP call), so a failure that
// happened once (an intermittent shop error) can be read afterwards. It is a private file on this box: unlike the
// journal it holds the search text / code. It never holds tokens, cookies, headers or JWTs (none are ever passed in).
// Writing never throws and never blocks a lookup. Files: <dir>/retail-YYYY-MM-DD.jsonl, 14 days kept, 20 MB cap each.
import fs from 'node:fs';
import path from 'node:path';

export const KEEP_DAYS = 14;
export const MAX_FILE_BYTES = 20 * 1024 * 1024;
const FILE_RE = /^retail-(\d{4}-\d{2}-\d{2})\.jsonl$/;

const clip = (s, n) => {
  let t = typeof s === 'string' ? s : (typeof s === 'number' || typeof s === 'boolean' ? String(s) : '');
  t = t.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

// A message from the page code: control characters out, URLs reduced to scheme+host+path (no query, no fragment,
// no credentials), at most 300 characters.
export function sanitizeErr(s) {
  const t = clip(s, 2000).replace(/https?:\/\/[^\s"'<>)]+/gi, (u) => {
    try {
      const x = new URL(u);
      return `${x.protocol}//${x.host}${x.pathname}`;
    } catch { return u.replace(/[?#].*$/, ''); }
  });
  return clip(t, 300);
}

const num = (n) => (typeof n === 'number' && Number.isFinite(n) ? n : null);

// One raw per-shop result (as the page code returned it) -> the event fields.
export function siteEvent(site, s) {
  const o = s && typeof s === 'object' ? s : {};
  const status = typeof o.status === 'string' ? clip(o.status, 20) : 'error';
  const ev = { site: clip(site, 12), status, via: typeof o.via === 'string' ? clip(o.via, 8) : null, ms: num(o.ms) };
  if (Array.isArray(o.items)) ev.items = o.items.length;
  else if (o.detail) ev.items = 1;
  if (typeof o.more === 'boolean') ev.more = o.more;
  if (num(o.total) !== null) ev.total = o.total;
  if (!['ok', 'not_found', 'no_category', 'no_outlet', 'fast_only'].includes(status)) ev.kind = 'site';
  if (o.err) ev.err = sanitizeErr(o.err);
  if (num(o.http) !== null) ev.http = o.http;
  return ev;
}

const dayOf = (d) => d.toISOString().slice(0, 10);

// opts: { dir, now?, maxBytes?, keepDays?, fsImpl?, onError? }. dir '' / 'off' = disabled (write() does nothing).
export function createEventLog({ dir, now = Date.now, maxBytes = MAX_FILE_BYTES, keepDays = KEEP_DAYS, fsImpl = fs, onError = () => {} }) {
  const enabled = Boolean(dir) && dir !== 'off';
  const sizes = new Map(); // file -> bytes written or seen
  let ready = false;
  let dropped = 0;

  function ensureDir() {
    if (ready) return true;
    try { fsImpl.mkdirSync(dir, { recursive: true, mode: 0o750 }); ready = true; } catch (e) { onError(e); }
    return ready;
  }

  // Deletes files older than keepDays (by the date in the name). Returns the names removed.
  function prune() {
    if (!enabled) return [];
    const removed = [];
    try {
      const limit = dayOf(new Date(now() - keepDays * 86400000));
      for (const f of fsImpl.readdirSync(dir)) {
        const m = FILE_RE.exec(f);
        if (m && m[1] < limit) { try { fsImpl.unlinkSync(path.join(dir, f)); removed.push(f); sizes.delete(f); } catch (e) { onError(e); } }
      }
    } catch (e) { if (e && e.code !== 'ENOENT') onError(e); }
    return removed;
  }

  // ev: plain object of already-safe fields; ts is added. Returns true when a line was written.
  function write(ev) {
    if (!enabled || !ev || typeof ev !== 'object') return false;
    try {
      if (!ensureDir()) return false;
      const t = new Date(now());
      const file = `retail-${dayOf(t)}.jsonl`;
      const line = `${JSON.stringify({ ts: t.toISOString(), ...ev })}\n`;
      let size = sizes.get(file);
      if (size === undefined) {
        try { size = fsImpl.statSync(path.join(dir, file)).size; } catch { size = 0; }
      }
      if (size + Buffer.byteLength(line) > maxBytes) { dropped++; sizes.set(file, size); return false; }
      fsImpl.appendFileSync(path.join(dir, file), line, { mode: 0o640 });
      sizes.set(file, size + Buffer.byteLength(line));
      return true;
    } catch (e) { onError(e); return false; }
  }

  let timer = null;
  function start() {
    prune();
    if (enabled && !timer) { timer = setInterval(prune, 86400000); if (timer.unref) timer.unref(); }
  }
  function stop() { if (timer) { clearInterval(timer); timer = null; } }

  return { write, prune, start, stop, enabled, droppedCount: () => dropped };
}

// ---- reading (used by bin/brmcp-events) ----

// "90s", "30m", "2h", "7d" -> milliseconds, or null.
export function parseSince(s) {
  const m = /^(\d{1,6})\s*([smhd])$/.exec(String(s).trim());
  return m ? Number(m[1]) * { s: 1000, m: 60000, h: 3600000, d: 86400000 }[m[2]] : null;
}

// Event lines of the files in dir (oldest first) that match { sinceMs, site, status, endpoint }; unreadable lines are skipped.
export function readEvents(dir, { sinceMs = null, site = '', status = '', endpoint = '' } = {}, { now = Date.now, fsImpl = fs } = {}) {
  const out = [];
  let files = [];
  try { files = fsImpl.readdirSync(dir).filter((f) => FILE_RE.test(f)).sort(); } catch { return out; }
  const cutoff = sinceMs === null ? 0 : now() - sinceMs;
  for (const f of files) {
    if (sinceMs !== null && FILE_RE.exec(f)[1] < dayOf(new Date(cutoff))) continue;
    let text = '';
    try { text = fsImpl.readFileSync(path.join(dir, f), 'utf8'); } catch { continue; }
    for (const line of text.split('\n')) {
      if (!line) continue;
      let e;
      try { e = JSON.parse(line); } catch { continue; }
      if (!e || typeof e !== 'object') continue;
      if (sinceMs !== null && !(Date.parse(e.ts) >= cutoff)) continue;
      if (site && e.site !== site) continue;
      if (status && e.status !== status) continue;
      if (endpoint && e.endpoint !== endpoint) continue;
      out.push(e);
    }
  }
  return out;
}

// Compact table, one line per event.
export function formatEvents(evs) {
  const cols = (e) => [
    String(e.ts || '').replace('T', ' ').slice(5, 19), String(e.endpoint || ''), String(e.rid || ''), String(e.site || ''), String(e.status || ''),
    String(e.via || ''), e.ms === null || e.ms === undefined ? '' : `${e.ms}ms`, e.items === undefined ? '' : `n=${e.items}${e.more ? '+' : ''}`,
    [e.http ? `http=${e.http}` : '', e.kind ? `kind=${e.kind}` : '', e.q ? `q="${e.q}"` : '', e.cat ? `cat=${e.cat}` : '', e.err ? `err="${e.err}"` : ''].filter(Boolean).join(' '),
  ];
  const rows = evs.map(cols);
  const w = [];
  for (const r of rows) r.forEach((c, i) => { if (i < 8) w[i] = Math.max(w[i] || 0, c.length); });
  return rows.map((r) => r.map((c, i) => (i < 8 ? c.padEnd(w[i]) : c)).join('  ').trimEnd()).join('\n');
}
