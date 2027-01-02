// Per source: on/off, an optional daily limit, a limit per minute, counters per day and the last error. Every
// outside lookup goes through run().
// deps: { cfg: { enabled, limits, perMinute?, icecat, kassalapp }, dataDir, now?, log?, debounceMs? }
//   run(id, fn) -> fn()'s { status, info? }, or { status: 'off' | 'limit' } without calling it; never throws ({ status: 'error' })
//   view() -> one row per source for the admin page (never a key)
//   flush() writes pending counters at once (shutdown)
// Days are Europe/Oslo days. The counters live in <dataDir>/info-meter.json; losing that file only loses statistics.
import fs from 'node:fs';
import path from 'node:path';
import { cleanText } from './retail-page.mjs';
import { writeJsonAtomic } from './state.mjs';

export const METER_FILE = 'info-meter.json';
export const KEEP_DAYS = 30;
export const PAUSE_MS = 10 * 60 * 1000;
export const SOURCE_LABELS = { icecat: 'Icecat', openfacts: 'Open Facts databases', kassalapp: 'Kassalapp', upcitemdb: 'UPCitemdb' };
// A little under what each service allows in a minute, so that many users together stay within it.
export const PER_MINUTE = { openfacts: 14, upcitemdb: 5, kassalapp: 55 };

// UPCitemdb's allowance is per day, so running out of it closes the source until tomorrow.
const PAUSE_REST_OF_DAY = new Set(['upcitemdb']);
const FIELDS = ['asked', 'ok', 'notFound', 'restricted', 'errors'];
const COUNTED = { ok: 'ok', not_found: 'notFound', restricted: 'restricted', error: 'errors' };
const MAX_FILE = 256 * 1024;

const osloDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Oslo', year: 'numeric', month: '2-digit', day: '2-digit' });
const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const count = (v) => (Number.isSafeInteger(v) && v > 0 ? v : 0);

export function createMeter({ cfg = {}, dataDir, now = Date.now, log = () => {}, debounceMs = 2000 } = {}) {
  const file = dataDir ? path.join(dataDir, METER_FILE) : null;
  const dayOf = (t) => osloDay.format(new Date(t));
  const isKey = (s) => typeof s === 'string' && s !== '';
  const secrets = [cfg.icecat?.token, cfg.icecat?.shopname, cfg.kassalapp?.token].filter(isKey);
  const hasKey = { icecat: () => isKey(cfg.icecat?.token) || isKey(cfg.icecat?.shopname), kassalapp: () => isKey(cfg.kassalapp?.token) };
  // Error words come from the sources; a url or a key must never end up in them.
  const words = (s) => {
    let t = String(s);
    for (const k of secrets) t = t.replaceAll(k, '***');
    return cleanText(t.replace(/\S*:\/\/\S*/g, '(address)'), 80);
  };
  const state = load();
  let timer = null;

  function load() {
    const out = { days: {}, last: {}, paused: {} };
    if (!file) return out;
    try {
      if (fs.statSync(file).size > MAX_FILE) throw new Error('too large');
      const x = JSON.parse(fs.readFileSync(file, 'utf8'));
      for (const [day, ids] of Object.entries(isObj(x?.days) ? x.days : {})) {
        if (!/^\d{4}-\d\d-\d\d$/.test(day) || !isObj(ids)) continue;
        for (const id of Object.keys(SOURCE_LABELS)) {
          if (!isObj(ids[id])) continue;
          (out.days[day] ??= {})[id] = Object.fromEntries(FIELDS.map((f) => [f, count(ids[id][f])]));
        }
      }
      for (const id of Object.keys(SOURCE_LABELS)) {
        const e = x?.last?.[id];
        if (isObj(e) && typeof e.message === 'string' && typeof e.at === 'string') out.last[id] = { message: words(e.message), at: cleanText(e.at, 30) };
        const p = x?.paused?.[id];
        if (isObj(p)) out.paused[id] = { until: count(p.until), day: typeof p.day === 'string' ? p.day.slice(0, 10) : '' };
      }
    } catch (e) {
      if (e?.code !== 'ENOENT') log('info meter: the counter file is unreadable, starting from zero');
    }
    return out;
  }

  function flush() {
    if (!timer) return;
    clearTimeout(timer);
    timer = null;
    try {
      writeJsonAtomic(file, state);
    } catch (e) {
      log(`info meter: could not save the counters: ${String(e?.code || 'error')}`);
    }
  }
  function save() {
    if (!file || timer) return;
    timer = setTimeout(flush, debounceMs);
    timer.unref?.();
  }

  function prune() {
    const oldest = dayOf(now() - (KEEP_DAYS - 1) * 86400000);
    for (const day of Object.keys(state.days)) if (day < oldest) delete state.days[day];
  }
  function counters(day, id) {
    if (!state.days[day]) { state.days[day] = {}; prune(); }
    return (state.days[day] ??= {})[id] ??= Object.fromEntries(FIELDS.map((f) => [f, 0]));
  }

  const isOn = (id) => cfg.enabled?.[id] !== false;
  const limitOf = (id) => (Number.isInteger(cfg.limits?.[id]) ? cfg.limits[id] : null);
  const perMinute = (id) => (Number.isInteger(cfg.perMinute?.[id]) ? cfg.perMinute[id] : PER_MINUTE[id] ?? null);
  const calls = {}; // id -> times of the calls in the last minute
  const lastMinute = (id) => (calls[id] = (calls[id] ?? []).filter((t) => now() - t < 60000));
  const isPaused = (id) => {
    const p = state.paused[id];
    return Boolean(p) && (p.day === dayOf(now()) || p.until > now());
  };

  function noteError(id, message) {
    state.last[id] = { message: words(message), at: new Date(now()).toISOString() };
  }
  function pause(id, retryMs) {
    if (retryMs > 0) state.paused[id] = { until: now() + retryMs, day: '' };
    else if (PAUSE_REST_OF_DAY.has(id)) state.paused[id] = { until: 0, day: dayOf(now()) };
    else state.paused[id] = { until: now() + PAUSE_MS, day: '' };
  }

  async function run(id, fn) {
    try {
      if (!isOn(id)) return { status: 'off' };
      const day = dayOf(now());
      const c = counters(day, id);
      const limit = limitOf(id);
      if (isPaused(id) || (limit !== null && c.asked >= limit)) return { status: 'limit' };
      // Too many this minute: nothing is sent, and the source is not paused.
      const recent = lastMinute(id);
      const max = perMinute(id);
      if (max !== null && recent.length >= max) return { status: 'limit' };
      const at = now();
      recent.push(at);
      c.asked++; // counted before the answer, so lookups in flight cannot pass the limit together
      let r;
      try {
        r = await fn();
      } catch (e) {
        r = { status: 'error', error: e?.name === 'TimeoutError' || e?.name === 'AbortError' ? 'timeout' : 'failed' };
      }
      if (!isObj(r) || typeof r.status !== 'string') r = { status: 'error', error: 'bad answer' };
      const { error, skipped, retryMs, ...answer } = r;
      if (skipped || answer.status === 'off' || answer.status === 'setup') {
        c.asked--;
        const i = calls[id].indexOf(at);
        if (i >= 0) calls[id].splice(i, 1);
      } else {
        if (Object.hasOwn(COUNTED, answer.status)) c[COUNTED[answer.status]]++;
        if (answer.status === 'error') noteError(id, error || 'failed');
        if (answer.status === 'limit') {
          pause(id, retryMs);
          noteError(id, 'limit reached');
        }
      }
      save();
      return answer;
    } catch {
      log('info meter: lookup failed');
      return { status: 'error' };
    }
  }

  function view() {
    prune();
    const today = dayOf(now());
    return Object.entries(SOURCE_LABELS).map(([id, label]) => {
      const t = state.days[today]?.[id] ?? {};
      const month = { ok: 0, answered: 0 };
      for (const ids of Object.values(state.days)) {
        const c = ids[id];
        if (!c) continue;
        month.ok += c.ok;
        month.answered += c.ok + c.notFound + c.restricted;
      }
      return {
        id, label, on: isOn(id),
        configured: hasKey[id]?.() ?? true,
        today: t.asked ?? 0, limit: limitOf(id), paused: isPaused(id),
        ok: t.ok ?? 0, notFound: t.notFound ?? 0, restricted: t.restricted ?? 0, errors: t.errors ?? 0,
        found30: month.ok, answered30: month.answered,
        lastError: state.last[id] ?? null,
      };
    });
  }

  return { run, view, flush };
}
