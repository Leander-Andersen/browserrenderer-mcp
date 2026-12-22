// Admin page: /admin (HTML) and /admin/api/... (JSON). Lets an admin view and change gateway settings.
// Its own Cloudflare Access application (own AUD, same team): every request must carry a Cf-Access-Jwt-Assertion
// whose aud is BRMCP_ADMIN_AUD (a token for the price page's application is refused). Without BRMCP_ADMIN_AUD
// (and without BRMCP_ADMIN_AUTH=off) nothing under /admin exists: owns() is false and the request falls through
// to the gateway's normal 404.
// Changes go to <data dir>/admin-settings.json (read by config.mjs at startup) and are logged to admin-changes.log.
import fs from 'node:fs';
import path from 'node:path';
import { createAccessVerifier } from './access.mjs';
import { CSP } from './ui.mjs';
import { SETTINGS, SETTING_BY_ENV, readOverrides, strictValue, toText } from './settings.mjs';

export const MAX_BODY = 16 * 1024;
export const MAX_PER_MINUTE = 120;
export const RESTART_CODE = 75; // EX_TEMPFAIL: not 78, so systemd's Restart=on-failure brings the service back
export const CHANGES_FILE = 'admin-changes.log';
const RESTART_DELAY_MS = 300;

const SEC_HEADERS = {
  'content-security-policy': CSP,
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
};
const STATIC = {
  '/admin': ['admin.html', 'text/html; charset=utf-8'],
  '/admin/': ['admin.html', 'text/html; charset=utf-8'],
  '/admin/admin.js': ['admin.js', 'text/javascript; charset=utf-8'],
  '/admin/admin.css': ['admin.css', 'text/css; charset=utf-8'],
  '/admin/app.css': ['app.css', 'text/css; charset=utf-8'],
  '/admin/theme.js': ['theme.js', 'text/javascript; charset=utf-8'],
};
const SOURCE_FIELDS = ['id', 'label', 'on', 'configured', 'today', 'limit', 'paused', 'ok', 'notFound', 'restricted', 'errors', 'found30', 'answered30', 'lastError'];
const SAVED_FIELDS = ['entries', 'bytes', 'hitsToday', 'hits30'];
const trunc = (s) => (s ? `${s.slice(0, 6)}...${s.slice(-4)}` : '');

// opts: { cfg, version, stats () -> { pool, sessions, sources, saved }, exit (code) -> void, log, now?, fetchImpl?, dir? }
export function createAdmin({ cfg, version = null, stats = () => ({}), exit = (code) => process.exit(code), log = () => {}, now = Date.now, fetchImpl, dir = new URL('./ui/', import.meta.url) }) {
  const ac = cfg.admin;
  const verifier = ac.enabled && !ac.authOff ? createAccessVerifier({ team: ac.team, aud: ac.aud, fetchImpl, now }) : null;
  const overridesFile = cfg.overridesFile;
  const changesFile = path.join(cfg.dataDir, CHANGES_FILE);
  const startedAt = now();
  const files = new Map();
  const loadFile = (name) => {
    if (!files.has(name)) { try { files.set(name, fs.readFileSync(new URL(name, dir))); } catch { files.set(name, null); } }
    return files.get(name);
  };
  const hits = [];
  let restarting = false;

  const send = (res, status, body, type, extra = {}) => {
    if (res.headersSent) return;
    res.writeHead(status, { ...SEC_HEADERS, 'content-type': type, ...extra });
    res.end(body);
  };
  const sendJson = (res, status, obj, extra = {}) => send(res, status, JSON.stringify(obj), 'application/json; charset=utf-8', { 'cache-control': 'no-store', ...extra });
  const plain = (res, status, text, extra = {}) => send(res, status, text, 'text/plain; charset=utf-8', { 'cache-control': 'no-store', ...extra });

  const sameOrigin = (req) => {
    const sfs = req.headers['sec-fetch-site'];
    if (sfs !== undefined) return sfs === 'same-origin';
    const o = req.headers.origin;
    if (typeof o !== 'string') return false;
    try { return new URL(o).host.toLowerCase() === String(req.headers.host ?? '').toLowerCase(); } catch { return false; }
  };

  // ---- state ----
  const savedOf = (d, overrides) => {
    const o = Object.hasOwn(overrides, d.env) ? strictValue(d, overrides[d.env]) : null;
    return o && !o.error ? { override: o.value, saved: o.value } : { override: null, saved: cfg.settingSources[d.env].envValue ?? d.def };
  };
  function settingsView() {
    const overrides = readOverrides(overridesFile);
    const list = SETTINGS.map((d) => {
      const src = cfg.settingSources[d.env];
      const { override, saved } = savedOf(d, overrides);
      return {
        env: d.env, key: d.key, group: d.group, label: d.label, help: d.help, type: d.type,
        ...(d.type === 'int' ? { min: d.min, max: d.max } : {}),
        ...(d.type === 'enum' ? { values: d.values } : {}),
        restart: d.restart, default: d.def, envValue: src.envValue, override, saved, running: src.value,
        source: override !== null ? 'admin' : src.envValue !== null ? 'env' : 'default',
        pending: d.restart && saved !== src.value,
      };
    });
    return { settings: list, readonly: readonlyView(), pendingRestart: list.some((s) => s.pending), envFile: '/etc/browserrenderer-mcp/browserrenderer-mcp.env' };
  }
  function readonlyView() {
    const e = process.env;
    const set = (name) => (e[name] && e[name].trim() ? e[name].trim() : '(not set)');
    return [
      ['BRMCP_HOSTNAME', cfg.hostnames.join(', ')],
      ['BRMCP_BIND', cfg.bind],
      ['BRMCP_PORT', String(cfg.port)],
      ['BRMCP_ACCESS_TEAM', cfg.ui.team || '(not set)'],
      ['BRMCP_ACCESS_AUD', cfg.ui.aud ? trunc(cfg.ui.aud) : '(not set)'],
      ['BRMCP_ADMIN_AUD', ac.aud ? trunc(ac.aud) : '(not set)'],
      ['Price page auth', cfg.ui.authOff ? 'OFF (BRMCP_UI_AUTH=off, loopback only)' : cfg.ui.enabled ? 'Cloudflare Access' : 'page disabled'],
      ['Admin page auth', ac.authOff ? 'OFF (BRMCP_ADMIN_AUTH=off, loopback only)' : 'Cloudflare Access (separate application)'],
      ['BRMCP_PROFILE_MODE', set('BRMCP_PROFILE_MODE')],
      ['BRMCP_EXECUTABLE_PATH', set('BRMCP_EXECUTABLE_PATH')],
      ['BRMCP_NO_SANDBOX', set('BRMCP_NO_SANDBOX')],
      ['BRMCP_IDENTITY_FILE', set('BRMCP_IDENTITY_FILE')],
      ['BRMCP_NAV_TIMEOUT', set('BRMCP_NAV_TIMEOUT')],
      ['BRMCP_VIEWPORT', set('BRMCP_VIEWPORT')],
      ['BRMCP_EVENTS_DIR', cfg.eventsDir || 'off'],
    ].map(([env, value]) => ({ env, value }));
  }
  const pendingRestart = () => settingsView().pendingRestart;

  // Named fields only, so a key can never slip into the answer with a new property.
  const sourceRow = (r) => Object.fromEntries(SOURCE_FIELDS.map((k) => [k, r[k] ?? null]));
  const savedAnswers = (v) => (v ? Object.fromEntries(SAVED_FIELDS.map((k) => [k, Number(v[k]) || 0])) : null);

  function statusView() {
    const s = stats() || {};
    return { version, startedAt, uptimeS: Math.floor((now() - startedAt) / 1000), pool: s.pool || null, sessions: s.sessions ?? null, sources: (s.sources || []).map(sourceRow), saved: savedAnswers(s.saved), pendingRestart: pendingRestart(), restarting };
  }

  // ---- change log (NDJSON, append only) ----
  function appendChange(entry) {
    fs.appendFileSync(changesFile, `${JSON.stringify({ time: new Date(now()).toISOString(), ...entry })}\n`, { mode: 0o640 });
  }
  function recentChanges(n = 50) {
    let text;
    try {
      const fd = fs.openSync(changesFile, 'r');
      try {
        const size = fs.fstatSync(fd).size;
        const len = Math.min(size, 262144);
        const buf = Buffer.alloc(len);
        fs.readSync(fd, buf, 0, len, size - len);
        text = buf.toString('utf8');
      } finally { fs.closeSync(fd); }
    } catch { return []; }
    const out = [];
    for (const line of text.split('\n').reverse()) {
      if (!line) continue;
      try { out.push(JSON.parse(line)); } catch { /* partial first line of the window */ }
      if (out.length >= n) break;
    }
    return out; // newest first
  }
  function writeOverrides(obj) {
    const tmp = `${overridesFile}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(obj, null, 2)}\n`, { mode: 0o640 });
    fs.renameSync(tmp, overridesFile);
  }

  // ---- request body ----
  function readJson(req, res) {
    return new Promise((resolve) => {
      const type = String(req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
      if (type !== 'application/json') { plain(res, 415, 'content type must be application/json'); return resolve(null); }
      const len = Number(req.headers['content-length']);
      const tooBig = () => { req.removeAllListeners('data'); plain(res, 413, 'request too large', { connection: 'close' }); res.once('finish', () => req.destroy()); resolve(null); };
      if (Number.isFinite(len) && len > MAX_BODY) return tooBig();
      const chunks = [];
      let n = 0;
      req.on('data', (c) => {
        n += c.length;
        if (n > MAX_BODY) return tooBig();
        chunks.push(c);
      });
      req.on('end', () => {
        if (res.headersSent) return;
        try {
          const v = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('not an object');
          resolve(v);
        } catch { sendJson(res, 400, { error: 'Body must be a JSON object' }); resolve(null); }
      });
      req.on('error', () => resolve(null));
    });
  }
  const bad = (res, msg, status = 400) => sendJson(res, status, { error: msg });
  const onlyKeys = (b, keys) => Object.keys(b).every((k) => keys.includes(k));

  // ---- POST actions ----
  function lookup(body, res, keys) {
    if (!onlyKeys(body, keys)) { bad(res, 'Unexpected field in request'); return null; }
    const name = body.setting;
    if (typeof name !== 'string') { bad(res, 'setting is required'); return null; }
    const d = SETTING_BY_ENV.get(name);
    if (!d) { bad(res, readonlyView().some((r) => r.env === name) ? 'That setting is read-only here; set it in the env file' : 'Unknown setting'); return null; }
    return d;
  }
  const fail500 = (res, e) => { log(`admin write failed: ${String(e && e.code ? e.code : 'error')}`); bad(res, 'Could not save the change (data directory not writable?)', 500); };

  function setting(body, res, who) {
    const d = lookup(body, res, ['setting', 'value']);
    if (!d) return;
    if (!Object.hasOwn(body, 'value')) return bad(res, 'value is required');
    const r = strictValue(d, body.value);
    if (r.error) return bad(res, r.error);
    const overrides = readOverrides(overridesFile);
    const prev = savedOf(d, overrides);
    if (prev.override === r.value) return sendJson(res, 200, { ok: true, unchanged: true, ...settingsView() });
    // A value equal to what the setting would be without an override (env file value, else the built-in default) is not stored:
    // an existing override is removed (logged as a reset), and with no override there is nothing to do.
    const fileValue = cfg.settingSources[d.env].envValue ?? d.def;
    if (r.value === fileValue) {
      if (!Object.hasOwn(overrides, d.env)) return sendJson(res, 200, { ok: true, unchanged: true, ...settingsView() });
      const next = { ...overrides };
      delete next[d.env];
      try {
        appendChange({ email: who, setting: d.env, old: prev.saved, new: fileValue, action: 'reset' });
        writeOverrides(next);
      } catch (e) { return fail500(res, e); }
      log(`admin reset ${d.env}`);
      return sendJson(res, 200, { ok: true, ...settingsView() });
    }
    try {
      appendChange({ email: who, setting: d.env, old: prev.saved, new: r.value, action: 'set' });
      writeOverrides({ ...overrides, [d.env]: toText(d, r.value) });
    } catch (e) { return fail500(res, e); }
    log(`admin set ${d.env}`);
    sendJson(res, 200, { ok: true, ...settingsView() });
  }
  function reset(body, res, who) {
    const d = lookup(body, res, ['setting']);
    if (!d) return;
    const overrides = readOverrides(overridesFile);
    if (!Object.hasOwn(overrides, d.env)) return sendJson(res, 200, { ok: true, unchanged: true, ...settingsView() });
    const prev = savedOf(d, overrides);
    const next = { ...overrides };
    delete next[d.env];
    try {
      appendChange({ email: who, setting: d.env, old: prev.saved, new: cfg.settingSources[d.env].envValue ?? d.def, action: 'reset' });
      writeOverrides(next);
    } catch (e) { return fail500(res, e); }
    log(`admin reset ${d.env}`);
    sendJson(res, 200, { ok: true, ...settingsView() });
  }
  function restart(body, res, who) {
    if (!onlyKeys(body, [])) return bad(res, 'Unexpected field in request');
    if (restarting) return sendJson(res, 202, { ok: true, restarting: true });
    // With nothing pending this is a plain restart (the env file or the host changed); it is logged the same way.
    try { appendChange({ email: who, setting: null, old: null, new: null, action: 'restart' }); } catch (e) { return fail500(res, e); }
    restarting = true;
    log(`admin restart requested exit=${RESTART_CODE}`);
    res.once('finish', () => setTimeout(() => exit(RESTART_CODE), RESTART_DELAY_MS).unref?.());
    sendJson(res, 202, { ok: true, restarting: true });
  }

  const owns = (pathname) => ac.enabled && (pathname === '/admin' || pathname.startsWith('/admin/'));

  async function handle(req, res, url) {
    let who = 'local-test';
    if (verifier) {
      const token = req.headers['cf-access-jwt-assertion'];
      const claims = await verifier.claims(typeof token === 'string' ? token : '');
      if (!claims) return plain(res, 403, 'forbidden');
      const em = typeof claims.email === 'string' ? claims.email : typeof claims.common_name === 'string' ? claims.common_name : '';
      who = em && em.length <= 200 ? em : 'unknown';
    }
    const p = url.pathname;
    const st = STATIC[p];
    if (st) {
      if (req.method !== 'GET') return plain(res, 405, 'method not allowed', { allow: 'GET' });
      const body = loadFile(st[0]);
      if (!body) return plain(res, 404, 'not found');
      return send(res, 200, body, st[1], { 'cache-control': 'no-cache' });
    }
    const GETS = { '/admin/api/settings': () => settingsView(), '/admin/api/status': () => statusView(), '/admin/api/changes': () => ({ changes: recentChanges(50) }) };
    const POSTS = { '/admin/api/set': setting, '/admin/api/reset': reset, '/admin/api/restart': restart };
    const get = Object.hasOwn(GETS, p) ? GETS[p] : null;
    const post = Object.hasOwn(POSTS, p) ? POSTS[p] : null;
    if (!get && !post) return plain(res, 404, 'not found');
    if (req.method !== (get ? 'GET' : 'POST')) return plain(res, 405, 'method not allowed', { allow: get ? 'GET' : 'POST' });
    if (!sameOrigin(req)) return plain(res, 403, 'forbidden');
    const t = now();
    while (hits.length && t - hits[0] >= 60000) hits.shift();
    if (hits.length >= MAX_PER_MINUTE) return bad(res, 'Rate limit reached, try again shortly', 429);
    hits.push(t);
    try {
      if (get) return sendJson(res, 200, get());
      const body = await readJson(req, res);
      if (!body) return;
      return post(body, res, who);
    } catch (e) {
      log(`admin error=${String(e && e.message).slice(0, 80)}`);
      if (!res.headersSent) return bad(res, 'internal error', 500);
      res.end();
    }
  }

  return { owns, handle };
}
