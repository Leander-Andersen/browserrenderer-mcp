import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { once } from 'node:events';
import { createAdmin, MAX_BODY, RESTART_CODE, MAX_PER_MINUTE } from '../gateway/admin.mjs';
import { createUi } from '../gateway/ui.mjs';
import { loadConfig } from '../gateway/config.mjs';
import { SETTINGS } from '../gateway/settings.mjs';
import { createMeter } from '../gateway/info-meter.mjs';

const TEAM = 'example.cloudflareaccess.com';
const ADMIN_AUD = 'a'.repeat(64);
const UI_AUD = 'b'.repeat(64);
const b64u = (o) => Buffer.from(typeof o === 'string' ? o : JSON.stringify(o)).toString('base64url');
const KP = (() => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  return { kid: 'k1', privateKey, jwk: { ...publicKey.export({ format: 'jwk' }), kid: 'k1', use: 'sig', alg: 'RS256' } };
})();
const sign = (claims) => {
  const h = b64u({ alg: 'RS256', kid: KP.kid, typ: 'JWT' });
  const p = b64u(claims);
  return `${h}.${p}.${crypto.sign('RSA-SHA256', Buffer.from(`${h}.${p}`), KP.privateKey).toString('base64url')}`;
};
const token = (aud, email = 'admin@example.com') => sign({ iss: `https://${TEAM}`, aud: [aud], email, exp: Math.floor(Date.now() / 1000) + 600 });
const fetchImpl = async () => ({ ok: true, json: async () => ({ keys: [KP.jwk] }) });

function tmpDir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'brmcp-admin-')); }
function envFor(dir, extra = {}) {
  return { BRMCP_HOSTNAME: 'x.example', BRMCP_GATEWAY_DATA_DIR: dir, BRMCP_ACCESS_TEAM: TEAM, BRMCP_ACCESS_AUD: UI_AUD, BRMCP_ADMIN_AUD: ADMIN_AUD, ...extra };
}

async function host({ env = {}, auth = true, exit = () => {}, now } = {}) {
  const dir = tmpDir();
  const logs = [];
  const exits = [];
  const cfg = loadConfig({ env: envFor(dir, env), log: (m) => logs.push(m) });
  const admin = createAdmin({
    cfg, version: '9.9.9', log: (m) => logs.push(m), fetchImpl, now, exit: (c) => { exits.push(c); exit(c); },
    stats: () => ({ pool: { workers: cfg.retailWorkers, busy: 1, connected: 2, queued: 3 }, sessions: 4 }),
  });
  const srv = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (admin.owns(url.pathname)) admin.handle(req, res, url).catch(() => res.end());
    else { res.writeHead(404, { 'content-type': 'application/json' }); res.end('{"error":"not found"}'); }
  });
  srv.listen(0, '127.0.0.1');
  await once(srv, 'listening');
  const base = `http://127.0.0.1:${srv.address().port}`;
  const hdr = (h = {}) => ({ ...(auth ? { 'cf-access-jwt-assertion': token(ADMIN_AUD) } : {}), 'sec-fetch-site': 'same-origin', ...h });
  const get = (p, h) => fetch(base + p, { headers: hdr(h) });
  const post = (p, body, h = {}) => fetch(base + p, {
    method: 'POST', headers: hdr({ 'content-type': 'application/json', ...h }), body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  // POST with exactly the given headers (no Sec-Fetch-Site unless listed)
  const rawPost = (p, body, headers) => new Promise((resolve, reject) => {
    const r = http.request(base + p, { method: 'POST', headers: { 'content-type': 'application/json', 'cf-access-jwt-assertion': token(ADMIN_AUD), ...headers } }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
    r.on('error', reject);
    r.end(JSON.stringify(body));
  });
  return { dir, cfg, logs, exits, base, get, post, rawPost, hdr, close: () => { srv.closeAllConnections(); srv.close(); } };
}
const file = (h) => path.join(h.dir, 'admin-settings.json');
const changes = (h) => (fs.existsSync(path.join(h.dir, 'admin-changes.log')) ? fs.readFileSync(path.join(h.dir, 'admin-changes.log'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

test('without BRMCP_ADMIN_AUD nothing under /admin exists', async () => {
  const dir = tmpDir();
  const cfg = loadConfig({ env: { ...envFor(dir), BRMCP_ADMIN_AUD: '' }, log: () => {} });
  assert.equal(cfg.admin.enabled, false);
  const admin = createAdmin({ cfg, log: () => {} });
  for (const p of ['/admin', '/admin/', '/admin/api/settings', '/admin/admin.js']) assert.equal(admin.owns(p), false, p);
  // a ui without the admin flag reports it
  const ui = createUi({ ui: { enabled: true, authOff: true }, upstream: {}, log: () => {}, admin: cfg.admin.enabled });
  assert.ok(ui);
});

test('admin auth: missing JWT 403, the price page token 403, the admin token 200, every path', async () => {
  const h = await host({ auth: false });
  try {
    for (const p of ['/admin', '/admin/', '/admin/admin.js', '/admin/admin.css', '/admin/app.css', '/admin/api/settings', '/admin/api/status', '/admin/api/changes', '/admin/nothing']) {
      assert.equal((await h.get(p)).status, 403, `${p} without a token`);
      assert.equal((await h.get(p, { 'cf-access-jwt-assertion': token(UI_AUD) })).status, 403, `${p} with the price page token`);
    }
    const r = await h.post('/admin/api/set', { setting: 'BRMCP_MAX_SESSIONS', value: 5 }, { 'cf-access-jwt-assertion': token(UI_AUD) });
    assert.equal(r.status, 403);
    assert.equal(fs.existsSync(file(h)), false);
    assert.equal((await h.get('/admin', { 'cf-access-jwt-assertion': token(ADMIN_AUD) })).status, 200);
    assert.equal((await h.get('/admin/api/settings', { 'cf-access-jwt-assertion': token(ADMIN_AUD) })).status, 200);
    assert.equal((await h.get('/admin/nothing', { 'cf-access-jwt-assertion': token(ADMIN_AUD) })).status, 404);
    // no LAN bypass: a request from loopback with no header is still refused, and a forged token too
    assert.equal((await h.get('/admin', { 'cf-access-jwt-assertion': 'a.b.c' })).status, 403);
  } finally { h.close(); }
});

test('pages carry the strict security headers', async () => {
  const h = await host();
  try {
    for (const p of ['/admin', '/admin/admin.js', '/admin/api/settings']) {
      const r = await h.get(p);
      assert.equal(r.status, 200, p);
      assert.match(r.headers.get('content-security-policy'), /default-src 'none'; script-src 'self'; style-src 'self'/);
      assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    }
    const html = await (await h.get('/admin')).text();
    assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)/i, 'no inline script');
    assert.doesNotMatch(html, /\sstyle=|\son[a-z]+=/i, 'no inline style or handler');
  } finally { h.close(); }
});

test('POST must be same-origin JSON within the size cap', async () => {
  const h = await host();
  try {
    const body = { setting: 'BRMCP_MAX_SESSIONS', value: 7 };
    assert.equal((await h.post('/admin/api/set', body, { 'sec-fetch-site': 'cross-site' })).status, 403);
    assert.equal((await h.post('/admin/api/set', body, { 'sec-fetch-site': 'same-site' })).status, 403);
    assert.equal(await h.rawPost('/admin/api/set', body, {}), 403, 'neither Sec-Fetch-Site nor Origin');
    assert.equal(await h.rawPost('/admin/api/set', body, { origin: 'https://evil.example' }), 403, 'foreign Origin');
    assert.equal(await h.rawPost('/admin/api/set', body, { origin: new URL(h.base).origin }), 200, 'same Origin is fine without Sec-Fetch-Site');
    fs.rmSync(file(h));
    assert.equal((await h.post('/admin/api/set', JSON.stringify(body), { 'content-type': 'text/plain' })).status, 415);
    assert.equal((await h.post('/admin/api/set', JSON.stringify(body), { 'content-type': 'application/x-www-form-urlencoded' })).status, 415);
    assert.equal((await h.post('/admin/api/set', JSON.stringify({ ...body, pad: 'x'.repeat(MAX_BODY) }))).status, 413);
    assert.equal((await h.post('/admin/api/set', '[1,2]')).status, 400);
    assert.equal((await h.post('/admin/api/set', '{not json')).status, 400);
    assert.equal((await h.post('/admin/api/set', { ...body, extra: 1 })).status, 400);
    assert.equal(fs.existsSync(file(h)), false, 'nothing was stored by any refused request');
    // GET on a POST route and POST on a GET route
    assert.equal((await h.get('/admin/api/set')).status, 405);
    assert.equal((await h.post('/admin/api/settings', {})).status, 405);
    assert.equal((await h.get('/admin/api/settings', { 'sec-fetch-site': 'cross-site' })).status, 403);
  } finally { h.close(); }
});

test('set a valid value: stored file, change log with the email, source reporting', async () => {
  const h = await host({ env: { BRMCP_RETAIL_WORKERS: '4' } });
  try {
    let v = await (await h.get('/admin/api/settings')).json();
    const w = () => v.settings.find((s) => s.env === 'BRMCP_RETAIL_WORKERS');
    assert.equal(w().source, 'env');
    assert.equal(w().envValue, 4);
    assert.equal(w().running, 4);
    assert.equal(v.settings.find((s) => s.env === 'BRMCP_FIND_CHARS').source, 'default');
    assert.equal(v.pendingRestart, false);

    const r = await h.post('/admin/api/set', { setting: 'BRMCP_RETAIL_WORKERS', value: 8 });
    assert.equal(r.status, 200);
    v = await r.json();
    assert.equal(w().source, 'admin');
    assert.equal(w().override, 8);
    assert.equal(w().envValue, 4, 'the env file value stays visible');
    assert.equal(w().running, 4);
    assert.equal(w().pending, true);
    assert.equal(v.pendingRestart, true);
    assert.deepEqual(JSON.parse(fs.readFileSync(file(h), 'utf8')), { BRMCP_RETAIL_WORKERS: '8' });
    assert.equal(fs.statSync(file(h)).mode & 0o777, 0o640 & ~process.umask());
    assert.deepEqual(fs.readdirSync(h.dir).filter((f) => f.endsWith('.tmp')), [], 'no temp file left');

    // enum, bool and a string number
    assert.equal((await h.post('/admin/api/set', { setting: 'BRMCP_SNAPSHOT_MODE', value: 'FULL' })).status, 200);
    assert.equal((await h.post('/admin/api/set', { setting: 'BRMCP_ELKJOP_DIRECT', value: true })).status, 200);
    assert.equal((await h.post('/admin/api/set', { setting: 'BRMCP_FIND_CHARS', value: '1234' })).status, 200);
    assert.deepEqual(JSON.parse(fs.readFileSync(file(h), 'utf8')), { BRMCP_RETAIL_WORKERS: '8', BRMCP_SNAPSHOT_MODE: 'full', BRMCP_ELKJOP_DIRECT: 'on', BRMCP_FIND_CHARS: '1234' });

    const log = changes(h);
    assert.equal(log.length, 4);
    assert.deepEqual({ ...log[0], time: undefined }, { time: undefined, email: 'admin@example.com', setting: 'BRMCP_RETAIL_WORKERS', old: 4, new: 8, action: 'set' });
    assert.match(log[0].time, /^\d{4}-\d\d-\d\dT/);
    const shown = (await (await h.get('/admin/api/changes')).json()).changes;
    assert.equal(shown.length, 4);
    assert.equal(shown[0].setting, 'BRMCP_FIND_CHARS', 'newest first');

    // setting the same value again is a no-op without a log line
    assert.equal((await (await h.post('/admin/api/set', { setting: 'BRMCP_RETAIL_WORKERS', value: 8 })).json()).unchanged, true);
    assert.equal(changes(h).length, 4);
  } finally { h.close(); }
});

test('setting a value equal to the file value or default stores nothing; an existing override is removed (logged as reset)', async () => {
  const h = await host({ env: { BRMCP_RETAIL_WORKERS: '5' } });
  try {
    // no override, same as the env file value: unchanged, no file, no log line
    let v = await (await h.post('/admin/api/set', { setting: 'BRMCP_RETAIL_WORKERS', value: 5 })).json();
    assert.equal(v.unchanged, true);
    assert.equal(fs.existsSync(file(h)), false);
    assert.equal(changes(h).length, 0);
    // override to 6, then "set 5" removes it
    await h.post('/admin/api/set', { setting: 'BRMCP_RETAIL_WORKERS', value: 6 });
    v = await (await h.post('/admin/api/set', { setting: 'BRMCP_RETAIL_WORKERS', value: 5 })).json();
    assert.notEqual(v.unchanged, true);
    const s = v.settings.find((x) => x.env === 'BRMCP_RETAIL_WORKERS');
    assert.equal(s.source, 'env');
    assert.equal(s.override, null);
    assert.deepEqual(JSON.parse(fs.readFileSync(file(h), 'utf8')), {});
    assert.deepEqual(changes(h).map((l) => [l.action, l.old, l.new]), [['set', 5, 6], ['reset', 6, 5]]);
    // reset followed by the same value again: still nothing
    assert.equal((await (await h.post('/admin/api/set', { setting: 'BRMCP_RETAIL_WORKERS', value: 5 })).json()).unchanged, true);
    assert.equal(changes(h).length, 2);
  } finally { h.close(); }
  // the built-in default counts too when the env file does not set the value
  const d = await host();
  try {
    const def = (await (await d.get('/admin/api/settings')).json()).settings.find((x) => x.env === 'BRMCP_FIND_CHARS').default;
    assert.equal((await (await d.post('/admin/api/set', { setting: 'BRMCP_FIND_CHARS', value: def })).json()).unchanged, true);
    assert.equal(fs.existsSync(file(d)), false);
    assert.equal(changes(d).length, 0);
  } finally { d.close(); }
});

test('invalid values are refused with 400 and the file is untouched', async () => {
  const h = await host();
  try {
    assert.equal((await h.post('/admin/api/set', { setting: 'BRMCP_MAX_SESSIONS', value: 3 })).status, 200);
    const before = fs.readFileSync(file(h), 'utf8');
    const bad = [
      { setting: 'BRMCP_RETAIL_WORKERS', value: 0 },
      { setting: 'BRMCP_RETAIL_WORKERS', value: 17 },
      { setting: 'BRMCP_RETAIL_WORKERS', value: -1 },
      { setting: 'BRMCP_RETAIL_WORKERS', value: 2.5 },
      { setting: 'BRMCP_RETAIL_WORKERS', value: 'many' },
      { setting: 'BRMCP_RETAIL_WORKERS', value: true },
      { setting: 'BRMCP_RETAIL_WORKERS', value: null },
      { setting: 'BRMCP_RETAIL_WORKERS' },
      { setting: 'BRMCP_SNAPSHOT_MODE', value: 'huge' },
      { setting: 'BRMCP_SNAPSHOT_MODE', value: 3 },
      { setting: 'BRMCP_ELKJOP_DIRECT', value: 'maybe' },
      { setting: 'BRMCP_SCREENSHOT_SCALE', value: 9 },
      { setting: 'BRMCP_SCREENSHOT_SCALE', value: 101 },
      { setting: 'BRMCP_NOPE', value: 1 },
      { setting: '__proto__', value: 1 },
      { setting: 'constructor', value: 1 },
      { setting: 5, value: 1 },
      // read-only settings
      { setting: 'BRMCP_HOSTNAME', value: 'evil.example' },
      { setting: 'BRMCP_BIND', value: '0.0.0.0' },
      { setting: 'BRMCP_PORT', value: 80 },
      { setting: 'BRMCP_ACCESS_AUD', value: 'x'.repeat(20) },
      { setting: 'BRMCP_ADMIN_AUD', value: 'x'.repeat(20) },
      { setting: 'BRMCP_UI_AUTH', value: 'off' },
      { setting: 'BRMCP_ADMIN_AUTH', value: 'off' },
      { setting: 'SMTP_PASS', value: 'x' },
    ];
    for (const b of bad) {
      const r = await h.post('/admin/api/set', b);
      assert.equal(r.status, 400, JSON.stringify(b));
      assert.equal(typeof (await r.json()).error, 'string');
    }
    assert.equal(fs.readFileSync(file(h), 'utf8'), before);
    assert.equal(changes(h).length, 1);
    const ro = await h.post('/admin/api/set', { setting: 'BRMCP_HOSTNAME', value: 'x' });
    assert.match((await ro.json()).error, /read-only/);
    assert.equal((await h.post('/admin/api/reset', { setting: 'BRMCP_HOSTNAME' })).status, 400);
    assert.equal((await h.post('/admin/api/reset', { setting: 'nope' })).status, 400);
  } finally { h.close(); }
});

test('reset removes the override and the source goes back', async () => {
  const h = await host({ env: { BRMCP_MAX_RESULT_CHARS: '5000' } });
  try {
    await h.post('/admin/api/set', { setting: 'BRMCP_MAX_RESULT_CHARS', value: 9000 });
    await h.post('/admin/api/set', { setting: 'BRMCP_PAGE_TEXT_CHARS', value: 100 });
    let v = await (await h.post('/admin/api/reset', { setting: 'BRMCP_MAX_RESULT_CHARS' })).json();
    const s = v.settings.find((x) => x.env === 'BRMCP_MAX_RESULT_CHARS');
    assert.equal(s.source, 'env');
    assert.equal(s.saved, 5000);
    assert.equal(s.pending, false);
    assert.deepEqual(JSON.parse(fs.readFileSync(file(h), 'utf8')), { BRMCP_PAGE_TEXT_CHARS: '100' });
    v = await (await h.post('/admin/api/reset', { setting: 'BRMCP_PAGE_TEXT_CHARS' })).json();
    assert.equal(v.settings.find((x) => x.env === 'BRMCP_PAGE_TEXT_CHARS').source, 'default');
    assert.deepEqual(JSON.parse(fs.readFileSync(file(h), 'utf8')), {});
    const log = changes(h);
    assert.deepEqual(log.map((l) => l.action), ['set', 'set', 'reset', 'reset']);
    assert.equal(log[2].old, 9000);
    assert.equal(log[2].new, 5000);
    // nothing to reset: no log line
    assert.equal((await (await h.post('/admin/api/reset', { setting: 'BRMCP_FIND_CHARS' })).json()).unchanged, true);
    assert.equal(changes(h).length, 4);
  } finally { h.close(); }
});

test('read-only values are shown without secrets', async () => {
  const h = await host({ env: { BRMCP_IDENTITY_FILE: '/etc/x/identity.json', SMTP_PASS: 'hunter2hunter2', SMTP_HOST: 'smtp.example' } });
  try {
    const text = await (await h.get('/admin/api/settings')).text();
    const v = JSON.parse(text);
    const ro = Object.fromEntries(v.readonly.map((r) => [r.env, r.value]));
    assert.equal(ro.BRMCP_HOSTNAME, 'x.example');
    assert.equal(ro.BRMCP_ACCESS_TEAM, TEAM);
    assert.doesNotMatch(ro.BRMCP_ACCESS_AUD, new RegExp(UI_AUD));
    assert.doesNotMatch(ro.BRMCP_ADMIN_AUD, new RegExp(ADMIN_AUD));
    assert.match(ro.BRMCP_ACCESS_AUD, /^bbbbbb\.\.\.bbbb$/);
    assert.ok('BRMCP_NAV_TIMEOUT' in ro && 'BRMCP_VIEWPORT' in ro && 'BRMCP_EVENTS_DIR' in ro && 'BRMCP_PROFILE_MODE' in ro);
    assert.doesNotMatch(text, /hunter2|smtp\.example/);
    assert.doesNotMatch(text, new RegExp(UI_AUD));
    assert.doesNotMatch(text, new RegExp(ADMIN_AUD));
  } finally { h.close(); }
});

test('status reports version, uptime, pool and sessions', async () => {
  let t = 1000000;
  const h = await host({ now: () => t });
  try {
    t += 65000;
    const s = await (await h.get('/admin/api/status')).json();
    assert.equal(s.version, '9.9.9');
    assert.equal(s.uptimeS, 65);
    assert.deepEqual(s.pool, { workers: 5, busy: 1, connected: 2, queued: 3 });
    assert.equal(s.sessions, 4);
    assert.equal(s.pendingRestart, false);
  } finally { h.close(); }
});

test('restart: with nothing pending it is a plain restart (202, logged as restart, no setting)', async () => {
  const h = await host();
  try {
    const r = await h.post('/admin/api/restart', {});
    assert.equal(r.status, 202);
    assert.equal((await r.json()).restarting, true);
    await new Promise((res) => setTimeout(res, 700));
    assert.deepEqual(h.exits, [75]);
    assert.deepEqual(changes(h).map((l) => [l.action, l.setting]), [['restart', null]]);
  } finally { h.close(); }
});

test('restart: with a pending change the injected exit gets code 75 (not 78)', async () => {
  const h = await host();
  try {
    assert.equal(RESTART_CODE, 75);
    await h.post('/admin/api/set', { setting: 'BRMCP_MAX_SESSIONS', value: 6 });
    const r = await h.post('/admin/api/restart', {});
    assert.equal(r.status, 202);
    assert.equal((await r.json()).restarting, true);
    await new Promise((res) => setTimeout(res, 700));
    assert.deepEqual(h.exits, [75]);
    assert.notEqual(h.exits[0], 78);
    assert.deepEqual(changes(h).map((l) => l.action), ['set', 'restart']);
    assert.equal(changes(h)[1].email, 'admin@example.com');
    assert.equal((await h.get('/admin/api/status')).status, 200);
  } finally { h.close(); }
});

test('rate limit on the admin API', async () => {
  let t = 5000000;
  const h = await host({ now: () => t });
  try {
    for (let i = 0; i < MAX_PER_MINUTE; i++) assert.equal((await h.get('/admin/api/status')).status, 200);
    assert.equal((await h.get('/admin/api/status')).status, 429);
    t += 61000;
    assert.equal((await h.get('/admin/api/status')).status, 200);
  } finally { h.close(); }
});

test('BRMCP_ADMIN_AUTH=off: no token needed, identity local-test; refused off loopback', async () => {
  const h = await host({ env: { BRMCP_ADMIN_AUD: '', BRMCP_ADMIN_AUTH: 'off' }, auth: false });
  try {
    assert.equal(h.cfg.admin.enabled, true);
    assert.equal((await h.get('/admin')).status, 200);
    assert.equal((await h.post('/admin/api/set', { setting: 'BRMCP_MAX_SESSIONS', value: 6 })).status, 200);
    assert.equal(changes(h)[0].email, 'local-test');
  } finally { h.close(); }
  assert.throws(() => loadConfig({ env: envFor(tmpDir(), { BRMCP_ADMIN_AUTH: 'off', BRMCP_BIND: '0.0.0.0' }), log: () => {} }), /BRMCP_ADMIN_AUTH=off is only allowed/);
  assert.throws(() => loadConfig({ env: envFor(tmpDir(), { BRMCP_ADMIN_AUTH: 'maybe' }), log: () => {} }), /BRMCP_ADMIN_AUTH must be on or off/);
  assert.throws(() => loadConfig({ env: envFor(tmpDir(), { BRMCP_ADMIN_AUD: 'short' }), log: () => {} }), /BRMCP_ADMIN_AUD/);
  // AUD without the team: disabled
  assert.equal(loadConfig({ env: envFor(tmpDir(), { BRMCP_ACCESS_TEAM: '' }), log: () => {} }).admin.enabled, false);
});

test('loadConfig applies overrides over the environment; bad overrides are ignored', () => {
  const dir = tmpDir();
  const logs = [];
  const f = path.join(dir, 'admin-settings.json');
  const load = (env = {}) => loadConfig({ env: envFor(dir, env), log: (m) => logs.push(m) });
  assert.equal(load().retailWorkers, 5, 'no file');
  assert.deepEqual(logs, []);

  fs.writeFileSync(f, JSON.stringify({ BRMCP_RETAIL_WORKERS: '9', BRMCP_SNAPSHOT_MODE: 'interactive', BRMCP_ELKJOP_DIRECT: 'on', BRMCP_FIND_CHARS: '777' }));
  let c = load({ BRMCP_RETAIL_WORKERS: '2', BRMCP_FIND_CHARS: '5' });
  assert.equal(c.retailWorkers, 9);
  assert.equal(c.snapshotMode, 'interactive');
  assert.equal(c.elkjopDirect, true);
  assert.equal(c.findChars, 777);
  assert.equal(c.settingSources.BRMCP_RETAIL_WORKERS.envValue, 2);
  assert.equal(c.settingSources.BRMCP_RETAIL_WORKERS.override, 9);

  // out of range, wrong type, unknown and read-only keys: each ignored with a log line, the rest still applies
  logs.length = 0;
  fs.writeFileSync(f, JSON.stringify({ BRMCP_RETAIL_WORKERS: '99', BRMCP_SNAPSHOT_MODE: 'huge', BRMCP_FIND_CHARS: 12, BRMCP_MAX_SESSIONS: 'x', BRMCP_ELKJOP_DIRECT: {}, BRMCP_HOSTNAME: 'evil.example', BRMCP_PORT: '1', NOPE: 1 }));
  c = load({ BRMCP_RETAIL_WORKERS: '3' });
  assert.equal(c.retailWorkers, 3, 'out-of-range override ignored (not clamped)');
  assert.equal(c.snapshotMode, 'outline');
  assert.equal(c.findChars, 12);
  assert.equal(c.maxSessions, 20);
  assert.equal(c.elkjopDirect, false);
  assert.deepEqual(c.hostnames, ['x.example']);
  assert.equal(c.port, 8931);
  assert.ok(logs.length >= 6, logs.join('\n'));
  assert.ok(logs.every((l) => !/evil\.example/.test(l)));

  for (const junk of ['{not json', '[]', '"str"', 'null', '', '\u0000\u0001']) {
    logs.length = 0;
    fs.writeFileSync(f, junk);
    c = load();
    assert.equal(c.retailWorkers, 5, JSON.stringify(junk));
    assert.equal(c.maxSessions, 20);
  }
  fs.writeFileSync(f, 'x'.repeat(70000));
  assert.equal(load().retailWorkers, 5);
  fs.rmSync(f);
  fs.mkdirSync(f); // a directory where the file should be: unreadable, ignored
  assert.equal(load().retailWorkers, 5);
});

test('an invalid environment value still stops the service (overrides do not mask it)', () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'admin-settings.json'), JSON.stringify({ BRMCP_MAX_SESSIONS: '5' }));
  assert.throws(() => loadConfig({ env: envFor(dir, { BRMCP_MAX_SESSIONS: '0' }), log: () => {} }), /BRMCP_MAX_SESSIONS must be between 1/);
  assert.throws(() => loadConfig({ env: envFor(dir, { BRMCP_SNAPSHOT_MODE: 'x' }), log: () => {} }), /BRMCP_SNAPSHOT_MODE must be outline, interactive or full/);
  assert.throws(() => loadConfig({ env: envFor(dir, { BRMCP_ELKJOP_DIRECT: 'x' }), log: () => {} }), /BRMCP_ELKJOP_DIRECT must be on or off/);
});

test('the settings table matches the documented env names and defaults', () => {
  const dir = tmpDir();
  const c = loadConfig({ env: envFor(dir), log: () => {} });
  assert.deepEqual(SETTINGS.map((d) => d.env).sort(), [
    'BRMCP_ELKJOP_DIRECT', 'BRMCP_FIND_CHARS', 'BRMCP_INFO_ICECAT', 'BRMCP_INFO_KASSALAPP', 'BRMCP_INFO_KASSALAPP_PER_DAY', 'BRMCP_INFO_OPENFACTS', 'BRMCP_INFO_UPCITEMDB', 'BRMCP_INFO_UPCITEMDB_PER_DAY', 'BRMCP_MAX_RESULT_CHARS', 'BRMCP_MAX_SESSIONS', 'BRMCP_PAGE_TEXT_CHARS', 'BRMCP_RETAIL_QUEUE_MAX',
    'BRMCP_RETAIL_QUEUE_WAIT_MS', 'BRMCP_RETAIL_WORKERS', 'BRMCP_SCREENSHOT_SCALE', 'BRMCP_SESSION_EVICT_IDLE_MS', 'BRMCP_SESSION_IDLE_MS', 'BRMCP_SNAPSHOT_MODE',
    'BRMCP_UI_AUTO_ROWS', 'BRMCP_UI_REQUESTS_PER_MINUTE',
  ]);
  for (const d of SETTINGS) assert.equal(c[d.key], d.def, d.env);
});

test('price page limits: defaults, environment, admin priority and bounds', () => {
  const dir = tmpDir();
  const config = (env = {}) => loadConfig({ env: envFor(dir, env), log: () => {} }).ui;
  assert.equal(config().requestsPerMinute, 240);
  assert.equal(config().autoRows, 8);
  const env = { BRMCP_UI_REQUESTS_PER_MINUTE: '45', BRMCP_UI_AUTO_ROWS: '3' };
  assert.equal(config(env).requestsPerMinute, 45);
  assert.equal(config(env).autoRows, 3);
  fs.writeFileSync(path.join(dir, 'admin-settings.json'), JSON.stringify({ BRMCP_UI_REQUESTS_PER_MINUTE: '90', BRMCP_UI_AUTO_ROWS: '0' }));
  assert.equal(config(env).requestsPerMinute, 90);
  assert.equal(config(env).autoRows, 0);
  assert.throws(() => config({ BRMCP_UI_REQUESTS_PER_MINUTE: '0' }), /BRMCP_UI_REQUESTS_PER_MINUTE/);
  assert.throws(() => config({ BRMCP_UI_AUTO_ROWS: '101' }), /BRMCP_UI_AUTO_ROWS/);
});

test('/ui/api/config reports the admin flag', async () => {
  const get = async (admin) => {
    const ui = createUi({ ui: { enabled: true, authOff: true }, upstream: {}, log: () => {}, admin });
    const srv = http.createServer((req, res) => { const url = new URL(req.url, 'http://x'); ui.handle(req, res, url).catch(() => res.end()); });
    srv.listen(0, '127.0.0.1');
    await once(srv, 'listening');
    try { return await (await fetch(`http://127.0.0.1:${srv.address().port}/ui/api/config`, { headers: { 'sec-fetch-site': 'same-origin' } })).json(); } finally { srv.closeAllConnections(); srv.close(); }
  };
  assert.equal((await get(true)).admin, true);
  assert.equal((await get(false)).admin, false);
  assert.equal((await get(undefined)).admin, false);
});

test('product info sources: rows in the status, settings for on/off, and never the token', async () => {
  const TOKEN = 'FAKE-ICECAT-TOKEN-1234567890';
  const dir = tmpDir();
  const cfg = loadConfig({ env: envFor(dir, { BRMCP_ICECAT_TOKEN: TOKEN, BRMCP_ICECAT_SHOPNAME: 'fake-shop-name' }), log: () => {} });
  const meter = createMeter({ cfg: cfg.info, dataDir: dir, log: () => {} });
  await meter.run('icecat', async () => ({ status: 'error', error: `bad token ${TOKEN} at https://live.icecat.biz/api?app_key=${TOKEN}` }));
  await meter.run('upcitemdb', async () => ({ status: 'ok', info: {} }));
  const admin = createAdmin({ cfg, log: () => {}, fetchImpl, stats: () => ({ sources: meter.view().map((r) => ({ ...r, token: TOKEN })), saved: { entries: 3, bytes: 2048, hitsToday: 1, hits30: 4, token: TOKEN } }) });
  const srv = http.createServer((req, res) => admin.handle(req, res, new URL(req.url, 'http://x')).catch(() => res.end()));
  srv.listen(0, '127.0.0.1');
  await once(srv, 'listening');
  const base = `http://127.0.0.1:${srv.address().port}`;
  const headers = { 'cf-access-jwt-assertion': token(ADMIN_AUD), 'sec-fetch-site': 'same-origin' };
  try {
    for (const p of ['/admin', '/admin/admin.js', '/admin/admin.css', '/admin/app.css', '/admin/api/settings', '/admin/api/status', '/admin/api/changes']) {
      const r = await fetch(base + p, { headers });
      assert.equal(r.status, 200, p);
      const text = await r.text();
      assert.ok(!text.includes(TOKEN) && !text.includes('fake-shop-name'), `no key in ${p}`);
    }
    const post = await fetch(`${base}/admin/api/set`, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ setting: 'BRMCP_ICECAT_TOKEN', value: 'x' }) });
    assert.equal(post.status, 400, 'the token cannot be set here');
    const status = await (await fetch(`${base}/admin/api/status`, { headers })).json();
    assert.deepEqual(status.sources.map((s) => s.id), ['icecat', 'openfacts', 'kassalapp', 'upcitemdb']);
    assert.equal(status.sources[0].configured, true);
    assert.equal(status.sources[0].errors, 1);
    assert.equal(status.sources[3].limit, 90);
    assert.equal(status.sources[3].ok, 1);
    assert.deepEqual(status.saved, { entries: 3, bytes: 2048, hitsToday: 1, hits30: 4 }, 'named fields only');
    assert.ok(!('token' in status.sources[0]), 'named fields only');
  } finally { srv.closeAllConnections(); srv.close(); }
});
