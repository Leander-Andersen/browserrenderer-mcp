// Price compare page: static files plus a small JSON/NDJSON API on top of the retail module.
// Everything here sits behind Cloudflare Access (JWT checked on every request).
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { gtin14 } from './retail-page.mjs';
import { SETTING_BY_ENV } from './settings.mjs';
import { createAccessVerifier } from './access.mjs';
import {
  validateLookup, validateCompare, validateSearch, compareParams, lookupParams, searchParams, createRetailRunner, siteResult, prisjaktResult, lookupResult, searchResult,
  validateOutlet, outletParams, outletResult, OUTLET_SITES, validateBrands, brandCacheKey,
} from './retail.mjs';
import { randomBytes } from 'node:crypto';
import { parseQuery, searchTexts, mergeLines } from './query.mjs';
import { categorySpecs, categoryTree, validateCategories } from './categories.mjs';

export const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; " +
  "media-src 'self' blob:; worker-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const SEC_HEADERS = {
  'content-security-policy': CSP,
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'permissions-policy': 'camera=(self), microphone=(), geolocation=()',
};
const STATIC = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/ui/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/ui/merge.js': ['merge.js', 'text/javascript; charset=utf-8'],
  '/ui/value.js': ['value.js', 'text/javascript; charset=utf-8'],
  '/ui/barcode.js': ['barcode.js', 'text/javascript; charset=utf-8'],
  '/ui/series.js': ['series.js', 'text/javascript; charset=utf-8'],
  '/ui/scan.js': ['scan.js', 'text/javascript; charset=utf-8'],
  '/ui/zxing.min.js': ['zxing.min.js', 'text/javascript; charset=utf-8'], // @zxing/library 0.23.0, pure JS, loaded lazily by scan.js
  '/ui/scan-worker.js': ['scan-worker.js', 'text/javascript; charset=utf-8'], // dedicated worker running the zxing decode off the main thread
  '/ui/zxing.LICENSE.txt': ['zxing.LICENSE.txt', 'text/plain; charset=utf-8'],
  '/ui/query.js': ['query.js', 'text/javascript; charset=utf-8'],
  '/ui/theme.js': ['theme.js', 'text/javascript; charset=utf-8'],
  '/ui/grocery.js': ['grocery.js', 'text/javascript; charset=utf-8'],
  '/ui/grocery.css': ['grocery.css', 'text/css; charset=utf-8'],
  '/ui/info.js': ['info.js', 'text/javascript; charset=utf-8'],
  '/ui/info-docs.js': ['info-docs.js', 'text/javascript; charset=utf-8'],
  '/ui/info-docs.css': ['info-docs.css', 'text/css; charset=utf-8'],
  '/ui/app.css': ['app.css', 'text/css; charset=utf-8'],
  '/ui/icon.svg': ['icon.svg', 'image/svg+xml'],
};
const UI_SLOT = 'ui';
export const MAX_CONCURRENT = 2;
export const MAX_PER_MINUTE = SETTING_BY_ENV.get('BRMCP_UI_REQUESTS_PER_MINUTE').def;
export const CACHE_MS = 600000;
export const CACHE_MAX = 200;
export const NOT_FOUND_MS = 1800000; // a shop's "not found" for one product code is remembered this long

// opts: { ui: cfg.ui, upstream: { call(slot, name, args, extra) }, log, now?, fetchImpl?, dir? }
export function createUi({ ui, upstream, log, elkDirect = false, admin = false, version = null, events = null, guard = null, info = null, media = null, grocery = null, now = Date.now, fetchImpl, dir = new URL('./ui/', import.meta.url) }) {
  const verifier = ui.authOff ? null : createAccessVerifier({ team: ui.team, aud: ui.aud, fetchImpl, now });
  const files = new Map();
  const loadFile = (name) => {
    if (!files.has(name)) { try { files.set(name, fs.readFileSync(new URL(name, dir))); } catch { files.set(name, null); } }
    return files.get(name);
  };
  // index.html refers to the script and stylesheet with a content hash, so a browser or edge cache
  // can never pair a new page with an old script after an update.
  const loadIndex = () => {
    if (!files.has('#index')) {
      let html = loadFile('index.html');
      if (html) {
        html = html.toString('utf8').replace(/(["'])\/ui\/([a-z0-9-]+\.(?:js|css|svg))\1/g, (m, q, f) => {
          const b = loadFile(f);
          return b ? `${q}/ui/${f}?v=${createHash('sha256').update(b).digest('hex').slice(0, 12)}${q}` : m;
        });
      }
      files.set('#index', html);
    }
    return files.get('#index');
  };

  const limits = {
    requestsPerMinute: ui.requestsPerMinute ?? MAX_PER_MINUTE,
    autoRows: ui.autoRows ?? SETTING_BY_ENV.get('BRMCP_UI_AUTO_ROWS').def,
    maxConcurrent: MAX_CONCURRENT,
  };
  const hits = []; // request timestamps within the last minute
  let active = 0;
  const cache = new Map(); // key -> { at, value }
  const cacheGet = (k) => {
    const e = cache.get(k);
    if (!e) return null;
    if (now() - e.at > (e.ttl || CACHE_MS)) { cache.delete(k); return null; }
    cache.delete(k); cache.set(k, e); // most recently used last
    return e.value;
  };
  const cachePut = (k, value, ttl = 0) => {
    cache.set(k, { at: now(), value, ttl });
    while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
  };

  const cacheDrop = (k) => { cache.delete(k); };

  function send(res, status, body, type, extra = {}) {
    if (res.headersSent) return;
    res.writeHead(status, { ...SEC_HEADERS, 'content-type': type, ...extra });
    res.end(body);
  }
  const sendJson = (res, status, obj) => send(res, status, JSON.stringify(obj), 'application/json; charset=utf-8', { 'cache-control': 'no-store' });
  const plain = (res, status, text) => send(res, status, text, 'text/plain; charset=utf-8', { 'cache-control': 'no-store' });

  const sameOrigin = (req) => {
    const sfs = req.headers['sec-fetch-site'];
    if (sfs !== undefined) return sfs === 'same-origin';
    const o = req.headers.origin;
    if (typeof o !== 'string') return false;
    try { return new URL(o).host.toLowerCase() === String(req.headers.host ?? '').toLowerCase(); } catch { return false; }
  };

  const apiLog = (api, status, started, extra = '') => log(`ui api=${api} status=${status} ms=${now() - started}${extra}`);
  // The request's fast flag ("1"/"0") only counts when the server setting BRMCP_ELKJOP_DIRECT is on.
  const fastOf = (params) => {
    const f = params.get('fast');
    if (f === null) return { direct: false };
    if (f !== '1' && f !== '0') return { bad: 'fast must be 0 or 1' };
    return { direct: elkDirect && f === '1' };
  };
  const dkey = (direct) => (direct ? ':d' : '');
  const opts = { elkDirect };
  const runnerFor = (ac) => {
    const run = createRetailRunner((name, a, extra) => upstream.call(extra.slot, name, a, { signal: ac.signal }), log, events, { guard });
    return (params, extra, ctx) => run(params, { ...extra, signal: ac.signal }, ctx);
  };
  const rid = () => randomBytes(4).toString('hex');

  // ---- compare ----
  async function compare(req, res, params, started) {
    const allowed = new Set(['code', 'sites', 'prisjakt', 'fast']);
    for (const k of params.keys()) if (!allowed.has(k)) return fail(res, 'compare', started, 400, `Unknown parameter: ${k.slice(0, 20)}`);
    const fa = fastOf(params);
    if (fa.bad) return fail(res, 'compare', started, 400, fa.bad);
    const { direct } = fa;
    const sitesRaw = params.get('sites');
    const pj = params.get('prisjakt');
    if (pj !== null && pj !== '1' && pj !== '0') return fail(res, 'compare', started, 400, 'prisjakt must be 0 or 1');
    const v = validateCompare({
      ean: params.get('code') ?? undefined,
      ...(sitesRaw ? { sites: sitesRaw.split(',') } : {}),
      mode: 'normal',
      prisjakt: pj === '1',
    });
    if (v.error) return fail(res, 'compare', started, 400, v.error);
    const { ean, sites, prisjakt } = v.value;
    const key = `compare:${ean}:${sites.join(',')}:${prisjakt ? 1 : 0}${dkey(direct)}`;
    const cached = cacheGet(key);
    if (!cached && !acquire()) return fail(res, 'compare', started, 429, 'Too many requests in progress');
    res.writeHead(200, { ...SEC_HEADERS, 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store', 'x-accel-buffering': 'no' });
    res.flushHeaders?.();
    const out = (o) => { if (!res.writableEnded) res.write(`${JSON.stringify(o)}\n`); };
    if (cached) {
      for (const l of cached) out(l);
      out({ done: true });
      res.end();
      return apiLog('compare', 200, started, ` shops_ok=${cached.filter((l) => l.status === 'ok').length} cache=1`);
    }
    const ac = new AbortController();
    res.on('close', () => { if (!res.writableEnded) ac.abort(); });
    const run = runnerFor(ac);
    const reqId = rid();
    const lines = [];
    const emit = (o) => { lines.push(o); out(o); };
    try {
      const g14 = gtin14(ean);
      const jobs = sites.map(async (site) => {
        // A product the lookup just found at this shop (same GTIN) is not fetched a second time.
        const shopKey = `shop:${site}:${g14}${site === 'elkjop' ? dkey(direct) : ''}`;
        const known = cacheGet(shopKey);
        if (known) return emit(known);
        const r = await run(compareParams({ ean, sites: [site], mode: 'normal', prisjakt: false, fast: direct }, opts), { slot: UI_SLOT }, { endpoint: 'ui-compare', rid: reqId, arg: ean }).catch(() => ({ error: 1 }));
        const line = r.error ? { site, status: 'error' } : siteResult(site, r.raw.sites[site]);
        if (line.status === 'ok') cachePut(shopKey, line);
        else if (line.status === 'not_found' && !ac.signal.aborted) cachePut(shopKey, line, NOT_FOUND_MS); // never blocked / timeout / error
        emit(line);
      });
      if (prisjakt) {
        jobs.push((async () => {
          const r = await run(compareParams({ ean, sites: [], mode: 'normal', prisjakt: true }), { slot: UI_SLOT }, { endpoint: 'ui-compare', rid: reqId, arg: ean }).catch(() => ({ error: 1 }));
          emit({ prisjakt: r.error ? null : prisjaktResult(r.raw.prisjakt) });
        })());
      }
      await Promise.all(jobs);
    } finally {
      active--;
    }
    out({ done: true });
    res.end();
    const final = lines.filter((l) => l.site);
    if (!ac.signal.aborted && lines.every((l) => l.status === 'ok' || l.status === 'not_found' || l.prisjakt !== undefined)) cachePut(key, lines);
    apiLog('compare', 200, started, ` shops_ok=${final.filter((l) => l.status === 'ok').length}`);
  }

  // ---- search (text query over several shops; one NDJSON line per shop as it answers) ----
  const intParam = (v) => (v === null ? undefined : /^\d{1,4}$/.test(v) ? Number(v) : NaN);
  async function search(req, res, params, started) {
    const allowed = new Set(['q', 'sites', 'offset', 'limit', 'cat', 'sort', 'fast', 'out', 'brand', 'raw']);
    for (const k of params.keys()) if (!allowed.has(k)) return fail(res, 'search', started, 400, `Unknown parameter: ${k.slice(0, 20)}`);
    const fa = fastOf(params);
    if (fa.bad) return fail(res, 'search', started, 400, fa.bad);
    const { direct } = fa;
    const outRaw = params.get('out');
    if (outRaw !== null && outRaw !== '1' && outRaw !== '0') return fail(res, 'search', started, 400, 'out must be 0 or 1');
    const outlet = outRaw === '1';
    const catRaw = params.get('cat');
    const catV = catRaw === null ? null : validateCategories(catRaw);
    if (catV && catV.error) return fail(res, 'search', started, 400, catV.error.startsWith('at most') ? catV.error : 'Unknown category');
    const brandRaw = params.get('brand');
    const brandV = brandRaw === null ? null : validateBrands(brandRaw);
    if (brandV && brandV.error) return fail(res, 'search', started, 400, brandV.error);
    const sitesRaw = params.get('sites');
    const v = validateSearch({
      query: params.get('q') ?? undefined,
      ...(sitesRaw ? { sites: sitesRaw.split(',') } : {}),
      offset: intParam(params.get('offset')),
      limit: intParam(params.get('limit')),
      ...(catV ? { category: catV.value } : {}),
      ...(brandV ? { brand: brandV.value } : {}),
      ...(params.has('sort') ? { sort: params.get('sort') } : {}),
      ...(direct ? { fast: true } : {}),
      ...(outlet ? { outlet: true } : {}),
    });
    if (v.error) return fail(res, 'search', started, 400, v.error);
    const { query, sites, offset, limit } = v.value;
    // Advanced syntax (AND / OR / NOT / "phrase"): the shops get plain words, the answers are filtered here. raw=1 (the page's
    // automatic checks by model number) never parses. Plain text, codes, URLs and unparsable input stay exactly as they were.
    const adv = params.get('raw') === '1' ? { advanced: false } : parseQuery(query);
    const alt = adv.advanced ? searchTexts(adv) : null;
    if (adv.advanced && !alt.texts.length) return fail(res, 'search', started, 400, 'Add at least one word to search for, not only words to leave out.');
    const advInfo = adv.advanced ? { advanced: true, queries: alt.texts, ...(alt.capped ? { capped: true } : {}) } : null;
    const norm = query.toLowerCase().replace(/\s+/g, ' ');
    const categories = v.value.categories || [];
    const category = [...categories].sort().join(',');
    const sort = v.value.sort || '';
    const brand = (v.value.brands || []).join(',');
    const bkey = brandCacheKey(v.value.brands);
    const keyOf = (site) => `search:${site}:${norm}:${offset}:${limit}:${category}:${sort}${outlet ? ':o' : ''}${bkey ? `:b=${bkey}` : ''}${site === 'elkjop' ? dkey(direct) : ''}`;
    // A shop without a category of that kind is not asked at all; nor is one that has no outlet items (Komplett), nor
    // Elkjøp without its direct path when the search needs it (outlet records, a brand filter).
    const none = categories.length ? sites.filter((s) => !categorySpecs(categories, s).length) : [];
    const skipOut = sites.filter((s) => !none.includes(s) && ((outlet && s === 'komplett') || (s === 'elkjop' && !direct && (outlet || bkey))));
    const skipStatus = (s) => (none.includes(s) ? 'no_category' : s === 'komplett' && outlet ? 'no_outlet' : 'fast_only');
    const hit = new Map(sites.map((s) => [s, none.includes(s) || skipOut.includes(s) ? { site: s, status: skipStatus(s) } : cacheGet(keyOf(s))]));
    const reqId = rid();
    if (events) for (const x of [...none, ...skipOut]) events.write({ endpoint: 'ui-search', rid: reqId, site: x, status: skipStatus(x), ms: 0, q: query.slice(0, 200), cat: category, ...(brand ? { brand } : {}), ...(outlet ? { out: true } : {}) });
    const todo = sites.filter((s) => !hit.get(s));
    if (todo.length && !acquire()) return fail(res, 'search', started, 429, 'Too many requests in progress');
    res.writeHead(200, { ...SEC_HEADERS, 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store', 'x-accel-buffering': 'no' });
    res.flushHeaders?.();
    const out = (o) => { if (!res.writableEnded) res.write(`${JSON.stringify(o)}\n`); };
    const lines = [];
    const emit = (o) => { lines.push(o); out(o); };
    for (const s of sites) if (hit.get(s)) emit(hit.get(s));
    const ac = new AbortController();
    res.on('close', () => { if (!res.writableEnded) ac.abort(); });
    if (todo.length) {
      try {
        const run = runnerFor(ac);
        await Promise.all(todo.map(async (site) => {
          let line;
          if (advInfo) {
            // one search per OR alternative, one after the other (the worker pool still bounds the shops)
            const got = [];
            for (const text of alt.texts) {
              if (ac.signal.aborted) break;
              const r = await run(searchParams(site, { ...v.value, query: text }, opts), { slot: UI_SLOT }, { endpoint: 'ui-search', rid: reqId, arg: text, cat: category, brand, offset }).catch(() => ({ error: 1 }));
              got.push(r.error ? { site, status: 'error' } : searchResult(site, r.raw, offset));
            }
            line = { ...mergeLines(site, got.length ? got : [{ site, status: 'error' }], adv, offset), ...advInfo };
          } else {
            const r = await run(searchParams(site, v.value, opts), { slot: UI_SLOT }, { endpoint: 'ui-search', rid: reqId, arg: query, cat: category, brand, offset }).catch(() => ({ error: 1 }));
            line = r.error ? { site, status: 'error' } : searchResult(site, r.raw, offset);
          }
          if ((line.status === 'ok' || line.status === 'not_found') && !ac.signal.aborted) cachePut(keyOf(site), line);
          emit(line);
        }));
      } finally {
        active--;
      }
    }
    out({ done: true, ...(advInfo || {}) });
    res.end();
    apiLog('search', 200, started, ` shops_ok=${lines.filter((l) => l.status === 'ok').length}${todo.length ? '' : ' cache=1'}`);
  }

  // ---- outlet (every used / demo copy of one product, one NDJSON line per shop) ----
  async function outletApi(req, res, params, started) {
    const allowed = new Set(['ean', 'model', 'elk', 'power', 'proshop', 'fast']);
    for (const k of params.keys()) if (!allowed.has(k)) return fail(res, 'outlet', started, 400, `Unknown parameter: ${k.slice(0, 20)}`);
    const fa = fastOf(params);
    if (fa.bad) return fail(res, 'outlet', started, 400, fa.bad);
    const { direct } = fa;
    const args = {};
    for (const k of ['ean', 'model', 'elk', 'power', 'proshop']) if (params.has(k)) args[k] = params.get(k);
    if (direct) args.fast = true;
    const v = validateOutlet(args);
    if (v.error) return fail(res, 'outlet', started, 400, v.error);
    const o = v.value;
    const keyOf = (site) => `outlet:${site}:${o.ean || ''}:${(o.model || '').toLowerCase()}:${o.elk || ''}:${o.power || ''}:${o.proshop || ''}${site === 'elkjop' ? dkey(direct) : ''}`;
    const sites = OUTLET_SITES;
    const skip = new Map(sites.filter((s) => s === 'elkjop' && !direct).map((s) => [s, { site: s, status: 'fast_only' }]));
    const hit = new Map(sites.map((s) => [s, skip.get(s) || cacheGet(keyOf(s))]));
    const reqId = rid();
    if (events) for (const s of skip.keys()) events.write({ endpoint: 'ui-outlet', rid: reqId, site: s, status: 'fast_only', ms: 0, out: 'panel' });
    const todo = sites.filter((s) => !hit.get(s));
    if (todo.length && !acquire()) return fail(res, 'outlet', started, 429, 'Too many requests in progress');
    res.writeHead(200, { ...SEC_HEADERS, 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store', 'x-accel-buffering': 'no' });
    res.flushHeaders?.();
    const out = (x) => { if (!res.writableEnded) res.write(`${JSON.stringify(x)}\n`); };
    const lines = [];
    const emit = (x) => { lines.push(x); out(x); };
    for (const s of sites) if (hit.get(s)) emit(hit.get(s));
    const ac = new AbortController();
    res.on('close', () => { if (!res.writableEnded) ac.abort(); });
    if (todo.length) {
      try {
        const run = runnerFor(ac);
        await Promise.all(todo.map(async (site) => {
          const r = await run(outletParams(site, o, opts), { slot: UI_SLOT }, { endpoint: 'ui-outlet', rid: reqId, arg: o.model || o.ean }).catch(() => ({ error: 1 }));
          const line = r.error ? { site, status: 'error' } : outletResult(site, r.raw);
          if ((line.status === 'ok' || line.status === 'not_found') && !ac.signal.aborted) cachePut(keyOf(site), line);
          emit(line);
        }));
      } finally {
        active--;
      }
    }
    out({ done: true });
    res.end();
    apiLog('outlet', 200, started, ` shops_ok=${lines.filter((l) => l.status === 'ok').length}${todo.length ? '' : ' cache=1'}`);
  }

  // ---- lookup ----
  async function lookup(req, res, params, started) {
    const allowed = new Set(['site', 'id', 'url', 'query', 'ean', 'mode', 'fast']);
    for (const k of params.keys()) if (!allowed.has(k)) return fail(res, 'lookup', started, 400, `Unknown parameter: ${k.slice(0, 20)}`);
    const fa = fastOf(params);
    if (fa.bad) return fail(res, 'lookup', started, 400, fa.bad);
    const { direct } = fa;
    const args = {};
    for (const k of allowed) if (k !== 'fast' && params.has(k)) args[k] = params.get(k);
    if (direct) args.fast = true;
    if (args.mode === undefined) args.mode = 'normal';
    else if (args.mode !== 'normal' && args.mode !== 'full') return fail(res, 'lookup', started, 400, 'mode must be normal or full');
    const v = validateLookup(args);
    if (v.error) return fail(res, 'lookup', started, 400, v.error);
    const { site, kind, value, mode } = v.value;
    const key = `lookup:${site}:${kind}:${kind === 'query' ? value.toLowerCase().replace(/\s+/g, ' ') : value}:${mode}${site === 'elkjop' ? dkey(direct) : ''}`;
    const cached = cacheGet(key);
    if (cached) { sendJson(res, 200, cached); return apiLog('lookup', 200, started, ' cache=1'); }
    if (!acquire()) return fail(res, 'lookup', started, 429, 'Too many requests in progress');
    const ac = new AbortController();
    res.on('close', () => { if (!res.writableEnded) ac.abort(); });
    let body;
    try {
      const run = runnerFor(ac);
      const r = await run(lookupParams(v.value, opts), { slot: UI_SLOT }, { endpoint: 'ui-lookup', rid: rid(), arg: value });
      body = r.error ? { status: 'error' } : lookupResult(site, r.raw);
    } finally {
      active--;
    }
    if (body.product || body.candidates) cachePut(key, body);
    // Remember the product per shop and GTIN-14 so the compare that follows does not fetch it again.
    const pg = body.product ? gtin14(body.product.ean) : '';
    if (pg) cachePut(`shop:${site}:${pg}${site === 'elkjop' ? dkey(direct) : ''}`, { site, status: 'ok', product: body.product });
    sendJson(res, 200, body);
    apiLog('lookup', 200, started);
  }

  // ---- product info and its pictures / documents (info.mjs, info-media.mjs) ----
  const ctxFor = (api, req, res, started) => ({
    req, res, started, headers: SEC_HEADERS,
    fail: (status, message) => fail(res, api, started, status, message),
    log: (extra = '') => apiLog(api, res.statusCode, started, extra),
  });
  const infoApi = (req, res, params, started) => {
    const ctx = ctxFor('info', req, res, started);
    if (!info) return ctx.fail(404, 'not found');
    return info.handle(params, { ...ctx, runnerFor, guard, opts, acquire, release: () => { active--; }, cacheGet, cachePut, cacheDrop });
  };
  const mediaApi = (req, res, params, started) => {
    const ctx = ctxFor('media', req, res, started);
    return media ? media.handle(params, ctx) : ctx.fail(404, 'not found');
  };
  const groceryApi = (req, res, params, started) => {
    const ctx = ctxFor('grocery', req, res, started);
    if (!grocery) return ctx.fail(404, 'not found');
    return grocery.handle(params, { ...ctx, json: (status, body) => { sendJson(res, status, body); apiLog('grocery', status, started); } });
  };

  function acquire() {
    if (active >= MAX_CONCURRENT) return false;
    active++;
    return true;
  }
  function fail(res, api, started, status, message) {
    sendJson(res, status, { error: message });
    apiLog(api, status, started);
  }

  const owns = (pathname) => ui.enabled && (pathname === '/' || pathname.startsWith('/ui/'));

  async function handle(req, res, url) {
    const started = now();
    if (verifier) {
      const token = req.headers['cf-access-jwt-assertion'];
      if (!(await verifier.verify(typeof token === 'string' ? token : ''))) return plain(res, 403, 'forbidden');
    }
    if (req.method !== 'GET') return plain(res, 405, 'method not allowed');
    const p = url.pathname;
    const st = STATIC[p];
    if (st) {
      const body = st[0] === 'index.html' ? loadIndex() : loadFile(st[0]);
      if (!body) return plain(res, 404, 'not found');
      return send(res, 200, body, st[1], { 'cache-control': 'no-cache' });
    }
    const api = { '/ui/api/compare': 'compare', '/ui/api/lookup': 'lookup', '/ui/api/search': 'search', '/ui/api/outlet': 'outlet', '/ui/api/config': 'config', '/ui/api/info': 'info', '/ui/api/media': 'media', '/ui/api/grocery': 'grocery' }[p];
    if (!api) return plain(res, 404, 'not found');
    if (!sameOrigin(req)) return plain(res, 403, 'forbidden');
    if (api === 'config') return sendJson(res, 200, { elkDirect, outlet: true, version, admin, limits, info: Boolean(info), grocery: Boolean(grocery && grocery.ready), categories: categoryTree() });
    // Pictures come many at a time and never reach a shop, so they do not count against the search limit.
    if (api === 'media') {
      try { return await mediaApi(req, res, url.searchParams, started); } catch (e) {
        log(`ui api=media error=${String(e && e.message).slice(0, 80)}`);
        if (!res.headersSent) return fail(res, api, started, 500, 'internal error');
        return res.end();
      }
    }
    const t = now();
    while (hits.length && t - hits[0] >= 60000) hits.shift();
    if (hits.length >= limits.requestsPerMinute) return fail(res, api, started, 429, 'Rate limit reached, try again shortly');
    hits.push(t);
    try {
      return await { compare, lookup, search, outlet: outletApi, info: infoApi, grocery: groceryApi }[api](req, res, url.searchParams, started);
    } catch (e) {
      log(`ui api=${api} error=${String(e && e.message).slice(0, 80)}`);
      if (!res.headersSent) return fail(res, api, started, 500, 'internal error');
      res.end();
    }
  }

  return { owns, handle };
}
