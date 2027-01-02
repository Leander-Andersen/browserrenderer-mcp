// The gateway settings an admin may change, with the validation rules shared by config.mjs (environment),
// the stored admin overrides and the admin API. One table: change a range here and every path follows.
import fs from 'node:fs';

const MAXI = Number.MAX_SAFE_INTEGER;

// type: 'int' (min/max, clamp = env values out of range are clamped instead of rejected), 'enum' (values), 'bool' (on/off).
// restart: true = a change needs a gateway restart to take effect.
export const SETTINGS = [
  { env: 'BRMCP_RETAIL_WORKERS', key: 'retailWorkers', group: 'Retail worker pool', label: 'Retail workers', type: 'int', def: 5, min: 1, max: 16, clamp: true, restart: true,
    help: 'Gateway-owned browser sessions that run price lookups, one run per worker. CPU is the limit: about the number of cores. 1 to 16.' },
  { env: 'BRMCP_RETAIL_QUEUE_MAX', key: 'retailQueueMax', group: 'Retail worker pool', label: 'Retail queue length', type: 'int', def: 100, min: 0, max: 10000, clamp: true, restart: true,
    help: 'Most runs waiting for a free worker. A run that finds the queue full gets "browser is busy". 0 to 10000.' },
  { env: 'BRMCP_RETAIL_QUEUE_WAIT_MS', key: 'retailQueueWaitMs', group: 'Retail worker pool', label: 'Retail queue wait (ms)', type: 'int', def: 90000, min: 1000, max: 3600000, clamp: true, restart: true,
    help: 'How long a run may wait in the queue before it gets "browser is busy". 1000 to 3600000.' },
  { env: 'BRMCP_ELKJOP_DIRECT', key: 'elkjopDirect', group: 'Retail worker pool', label: 'Elkjop direct search', type: 'bool', def: false, restart: true,
    help: 'On: requests that ask for it search elkjop.no with the shop\'s own search API instead of loading the page (falls back to the page on any failure). Off: never used.' },
  { env: 'BRMCP_UI_REQUESTS_PER_MINUTE', key: 'uiRequestsPerMinute', group: 'Price page', label: 'API requests per minute', type: 'int', def: 240, min: 1, max: 1000, restart: true,
    help: 'Shared by all price page users over a rolling minute. Excludes static files, configuration and media. 1 to 1000.' },
  { env: 'BRMCP_UI_AUTO_ROWS', key: 'uiAutoRows', group: 'Price page', label: 'Automatic rows per search', type: 'int', def: 8, min: 0, max: 100, restart: true,
    help: 'Rows checked at other shops automatically, including Load more. 0 to 100. Set 0 for manual checks only.' },
  { env: 'BRMCP_MAX_SESSIONS', key: 'maxSessions', group: 'MCP sessions', label: 'Most MCP sessions', type: 'int', def: 20, min: 1, max: MAXI, restart: true,
    help: 'Most MCP sessions open at once. At the limit a new client evicts the least recently active idle session.' },
  { env: 'BRMCP_SESSION_EVICT_IDLE_MS', key: 'sessionEvictIdleMs', group: 'MCP sessions', label: 'Eviction idle time (ms)', type: 'int', def: 120000, min: 0, max: MAXI, restart: true,
    help: 'A session may be evicted at the limit once idle this long. 0 = any idle session. Sessions with a call in progress are never evicted.' },
  { env: 'BRMCP_SESSION_IDLE_MS', key: 'sessionIdleMs', group: 'MCP sessions', label: 'Session idle timeout (ms)', type: 'int', def: 3600000, min: 1000, max: MAXI, restart: true,
    help: 'Idle MCP sessions are closed after this long, which frees their browser context. At least 1000.' },
  { env: 'BRMCP_SNAPSHOT_MODE', key: 'snapshotMode', group: 'Token footprint', label: 'Snapshot mode', type: 'enum', values: ['outline', 'interactive', 'full'], def: 'outline', restart: true,
    help: 'What browser_snapshot returns when the caller gives no mode.' },
  { env: 'BRMCP_SCREENSHOT_SCALE', key: 'screenshotScalePct', group: 'Token footprint', label: 'Screenshot scale (%)', type: 'int', def: 60, min: 10, max: 100, restart: true,
    help: 'Default browser_take_screenshot downscale in percent. 100 = full size.' },
  { env: 'BRMCP_MAX_RESULT_CHARS', key: 'maxResultChars', group: 'Token footprint', label: 'Max result characters', type: 'int', def: 40000, min: 1000, max: MAXI, restart: true,
    help: 'Any single text part of a tool result longer than this is cut. At least 1000.' },
  { env: 'BRMCP_PAGE_TEXT_CHARS', key: 'pageTextChars', group: 'Token footprint', label: 'Page text characters', type: 'int', def: 8000, min: 1, max: 200000, restart: true,
    help: 'Default max_chars for browser_page_text. 1 to 200000.' },
  { env: 'BRMCP_FIND_CHARS', key: 'findChars', group: 'Token footprint', label: 'Find characters', type: 'int', def: 6000, min: 1, max: 200000, restart: true,
    help: 'Default max_chars for browser_find. 1 to 200000.' },
  { env: 'BRMCP_INFO_ICECAT', key: 'infoIcecat', group: 'Product info', label: 'Icecat lookups', type: 'bool', def: true, restart: true,
    help: 'Ask Open Icecat about a product. Also needs a token or shop name in notify.env.' },
  { env: 'BRMCP_INFO_UPCITEMDB', key: 'infoUpcitemdb', group: 'Product info', label: 'UPCitemdb lookups', type: 'bool', def: true, restart: true,
    help: 'Ask upcitemdb.com only when nobody else knew a product code.' },
  { env: 'BRMCP_INFO_OPENFACTS', key: 'infoOpenfacts', group: 'Product info', label: 'Open Food, Beauty, Pet Food and Products Facts lookups', type: 'bool', def: true, restart: true,
    help: 'Ask the open product databases first, to find out what a product code is.' },
  { env: 'BRMCP_INFO_UPCITEMDB_PER_DAY', key: 'infoUpcitemdbPerDay', group: 'Product info', label: 'UPCitemdb lookups per day', type: 'int', def: 90, min: 0, max: 100, clamp: true, restart: true,
    help: 'Most UPCitemdb lookups in one day. Their free service allows 100. 0 = never ask. 0 to 100.' },
  { env: 'BRMCP_INFO_KASSALAPP', key: 'infoKassalapp', group: 'Product info', label: 'Kassalapp lookups', type: 'bool', def: true, restart: true,
    help: 'Ask kassal.app for grocery prices. Also needs a token in notify.env.' },
  { env: 'BRMCP_INFO_KASSALAPP_PER_DAY', key: 'infoKassalappPerDay', group: 'Product info', label: 'Kassalapp lookups per day', type: 'int', def: 320, min: 0, max: 100000, clamp: true, restart: true,
    help: 'Most Kassalapp lookups in one day. Their free plan allows 10000 a month, about 320 a day. 0 = never ask.' },
];
export const SETTING_BY_ENV = new Map(SETTINGS.map((d) => [d.env, d]));

const unquote = (s) => s.trim().replace(/^(["'])(.*)\1$/, '$2').trim();
const listOr = (xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} or ${xs[xs.length - 1]}`);

// Non-negative integer from text. Throws on anything else; out of range is clamped (clamp) or rejected.
export function parseIntText(name, raw, { min = 0, max = MAXI, clamp = false } = {}) {
  const t = String(raw).trim();
  if (!/^\d+$/.test(t)) throw new Error(`${name} must be a non-negative integer`);
  const n = Number(t);
  if (clamp) return Math.min(max, Math.max(min, n));
  if (n < min || n > max) throw new Error(`${name} must be between ${min} and ${max}`);
  return n;
}

// One setting from environment text. Throws a message naming the variable on a bad value.
export function parseSetting(d, raw) {
  if (d.type === 'int') return parseIntText(d.env, raw, d);
  const v = unquote(String(raw)).toLowerCase();
  if (d.type === 'bool') {
    if (v !== 'on' && v !== 'off') throw new Error(`${d.env} must be on or off`);
    return v === 'on';
  }
  if (!d.values.includes(v)) throw new Error(`${d.env} must be ${listOr(d.values)}`);
  return v;
}

// Strict check of a value given as JSON (admin API) or as stored text (override file): no clamping.
// -> { value } | { error }
export function strictValue(d, input) {
  if (d.type === 'int') {
    let n;
    if (typeof input === 'number') n = input;
    else if (typeof input === 'string' && /^\d{1,16}$/.test(input.trim())) n = Number(input.trim());
    else return { error: `${d.label} must be a whole number` };
    if (!Number.isSafeInteger(n) || n < d.min || n > d.max) return { error: `${d.label} must be a whole number between ${d.min} and ${d.max}` };
    return { value: n };
  }
  if (d.type === 'bool') {
    if (input === true || input === 'on') return { value: true };
    if (input === false || input === 'off') return { value: false };
    return { error: `${d.label} must be on or off` };
  }
  if (typeof input === 'string' && d.values.includes(input.trim().toLowerCase())) return { value: input.trim().toLowerCase() };
  return { error: `${d.label} must be ${listOr(d.values)}` };
}

// A value as it is written in the override file (the same text an env file would hold).
export const toText = (d, value) => (d.type === 'bool' ? (value ? 'on' : 'off') : String(value));

// Overrides file: a flat JSON object { "BRMCP_X": "text" }. Missing file = none. Anything unreadable or
// unknown is ignored with a log line; this never throws.
export function readOverrides(file, log = () => {}) {
  let text;
  try {
    const st = fs.statSync(file);
    if (st.size > 65536) { log('admin overrides ignored: file too large'); return {}; }
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (!e || e.code !== 'ENOENT') log(`admin overrides unreadable: ${String(e && e.code ? e.code : 'error')}`);
    return {};
  }
  let obj;
  try { obj = JSON.parse(text); } catch { log('admin overrides ignored: not valid JSON'); return {}; }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) { log('admin overrides ignored: not an object'); return {}; }
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (!SETTING_BY_ENV.has(k)) { log(`admin override ignored: unknown setting ${k.slice(0, 40)}`); continue; }
    out[k] = v;
  }
  return out;
}

// env (object) + overrides -> { [ENV]: { envValue, override, value } }. envValue is null when the variable is
// unset; an invalid ENV value throws (the service must not start on it); an invalid override is ignored with a log.
export function resolveSettings(env, overrides = {}, log = () => {}) {
  const out = {};
  for (const d of SETTINGS) {
    const raw = env[d.env];
    const envValue = raw === undefined || String(raw).trim() === '' ? null : parseSetting(d, raw);
    let override = null;
    if (Object.hasOwn(overrides, d.env)) {
      const r = strictValue(d, overrides[d.env]);
      if (r.error) log(`admin override ignored: ${d.env} ${r.error.replace(/^.*?must/, 'must')}`);
      else override = r.value;
    }
    out[d.env] = { envValue, override, value: override ?? envValue ?? d.def };
  }
  return out;
}
