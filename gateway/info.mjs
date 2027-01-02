// Product info ("What is this?"): who made it, model number, codes, pictures, specs and documents for one product,
// merged on the page from several sources. Page API only: nothing here is returned by the MCP tools, because the
// Open Icecat licence (OPL 1.4, section 10) restricts using its data with AI.
//
// Pieces and the shapes they share:
//   info.mjs          this file: GET /ui/api/info, asks the sources and streams one NDJSON line per source
//   info-icecat.mjs   Open Icecat source
//   info-sources.mjs  Open Facts, and UPCitemdb as the very last step
//   info-meter.mjs    per source on/off, daily counters, last error; every outside lookup goes through meter.run()
//   info-media.mjs    pictures and PDFs served through the gateway (GET /ui/api/media?id=...)
//
//   info-store.mjs    answers kept on disk and shared by everyone (7 days Icecat, 30 days the open databases, 6 hours
//                     Kassalapp, 1 day "not found"); shop answers stay in the 10 minute memory of ui.mjs
//   info-kassalapp.mjs  grocery prices
//
// Identify first, then ask only where the product can be sold. A code goes through these steps:
//   1. identify   Open Facts (one request covers food, beauty, pet food and other products) and Icecat, side by side
//   2. by kind    food | beauty | petfood -> Kassalapp            product -> Kassalapp, then the shops if it has nothing
//                 electronics (Icecat ok or restricted) -> the shops
//                 unknown -> Kassalapp, then the shops, then UPCitemdb, one step at a time, stopping at the first hit
//
// Source: { id, label, lookup(q) -> Promise<{ status, info?, kind?, label?, prices? }> }
//   q = { digits, g14, search, brand, model, signal }   (a code, or brand + model, or both; missing ones are '')
//   status = 'ok' | 'not_found' | 'restricted' (brand not in the free plan) | 'off' | 'setup' (no key) | 'limit' | 'error'
//   The shop lines of this file can also say 'blocked' (bot check; retry_in_s while the shop is paused) and 'timeout'.
//   An 'ok' answer to a code lookup must be for exactly that code; a similar product is 'not_found'.
//   Open Facts (id 'openfacts') adds kind 'food' | 'beauty' | 'petfood' | 'product' and the label of the database that knew it.
// Info: see cleanInfo(). Doc: { type, title, lang, url, size }, type one of DOC_TYPES. Price: see info-kassalapp.mjs.
//
// Lines sent to the page (NDJSON):
//   { source, label, status, info?, at?, prices?, offer? }
//        at = ISO time the source answered; prices = Kassalapp's list; offer = a shop's { site, status, product } exactly as
//        /ui/api/compare sends it, so the page needs no second request for the price. Every url of a picture or document is
//        replaced by the local media url, or dropped when the media store refuses its host.
//   { plan: { kind, prices, ask } }
//        kind = 'food' | 'beauty' | 'petfood' | 'product' | 'electronics' | 'unknown'; prices = 'grocery' | 'shops' | 'none';
//        ask = the source ids asked next. Sent after step 1 and again whenever the next step is another place; the last one counts.
//   { done: true, known }   last; known = some source knew the product
// GET /ui/api/info?code=<GTIN> | brand=&model=  [&sites=elkjop,power (empty: ask no shop)] [&fast=0|1]
//        [&category=electronics|grocery (manual code lookup instead of identification)]
//        [&from=shops (picked from a shop's list: electronics, skip Open Facts and Kassalapp)] [&fresh=1 (ask again, not the saved answers)]
import { randomBytes } from 'node:crypto';
import { cleanText } from './retail-page.mjs';
import { checkGtin, infoParams, infoResult, siteResult, SITE_NAMES } from './retail.mjs';
import { createIcecat, plainText } from './info-icecat.mjs';

export const DOC_TYPES = ['manual', 'leaflet', 'energy_label', 'product_sheet', 'safety', 'other'];
const T = (v, n) => cleanText(typeof v === 'string' || typeof v === 'number' ? String(v) : '', n);
const https = (u) => { try { const x = new URL(u); return x.protocol === 'https:' && !x.username && !x.password ? x.href.slice(0, 1000) : ''; } catch { return ''; } };
const list = (v, n) => (Array.isArray(v) ? v.slice(0, n) : []);

export function cleanDoc(d) {
  const url = https(d && d.url);
  if (!url) return null;
  const size = Number(d.size);
  return { type: DOC_TYPES.includes(d.type) ? d.type : 'other', title: T(d.title, 160), lang: T(d.lang, 8).toLowerCase(), url, size: Number.isFinite(size) && size > 0 ? size : null };
}

// Anything a source found -> the one shape the page knows: bounded, plain text, https urls only.
export function cleanInfo(x) {
  const i = x && typeof x === 'object' ? x : {};
  return {
    name: T(i.name, 200), brand: T(i.brand, 80), mpn: T(i.mpn, 80), category: T(i.category, 120), description: T(i.description, 2000),
    gtins: [...new Set(list(i.gtins, 40).map((g) => String(g).replace(/\D/g, '')).filter((g) => g.length >= 8 && g.length <= 14))].slice(0, 20),
    images: [...new Set(list(i.images, 30).map(https).filter(Boolean))].slice(0, 20),
    specGroups: list(i.specGroups, 40).map((g) => {
      const name = T(g && g.name, 120);
      // An ingredient list must be whole (allergens are named in it). What is still cut ends in "…" (cleanText).
      const max = name === 'Ingredients' ? 4000 : 400;
      return { name, rows: list(g && g.rows, 120).map((r) => [T(r && r[0], 120), T(r && r[1], max)]).filter((r) => r[0] && r[1]) };
    }).filter((g) => g.rows.length),
    docs: list(i.docs, 30).map(cleanDoc).filter(Boolean),
    link: https(i.link), attribution: T(i.attribution, 200),
  };
}

const SHOP_LABEL = { elkjop: 'Elkjøp', komplett: 'Komplett', proshop: 'Proshop', power: 'Power' };
const HOUR = 3600000;
const NOT_FOUND_MS = 30 * 60000; // a shop's "not found" in memory
const TTL = { icecat: 7 * 24 * HOUR, openfacts: 30 * 24 * HOUR, upcitemdb: 30 * 24 * HOUR, kassalapp: 6 * HOUR }; // saved answers
const NOT_FOUND_SAVE_MS = 24 * HOUR;
const FRESH_MS = 60000;
const FRESH_MAX = 1000;
const SLOT_WAIT_MS = 10000;
const SLOT_POLL_MS = 100;
const GROCERY = new Set(['food', 'beauty', 'petfood']);
const KINDS = new Set([...GROCERY, 'product']);
const ANSWERED = new Set(['ok', 'not_found', 'restricted']);
const IDENTIFIED = new Set(['ok', 'restricted']); // Icecat knows the product
const BRAND_RE = /^[\p{L}\p{N}][\p{L}\p{N} .&+'\u2019_-]{0,79}$/u;
const MODEL_RE = /^[\p{L}\p{N}][\p{L}\p{N} ._/+()#-]{0,79}$/u;
const STATUSES = new Set(['ok', 'not_found', 'restricted', 'off', 'setup', 'limit', 'error', 'blocked', 'timeout']);
const PARAMS = new Set(['code', 'brand', 'model', 'sites', 'fast', 'from', 'fresh', 'category']);

function parseQuery(params) {
  for (const k of params.keys()) if (!PARAMS.has(k)) return { error: `Unknown parameter: ${k.slice(0, 20)}` };
  const q = { digits: '', g14: '', search: '', brand: '', model: '' };
  if (params.has('code')) {
    const g = checkGtin(params.get('code'));
    if (g.error) return { error: g.error };
    Object.assign(q, g);
  }
  for (const [k, re] of [['brand', BRAND_RE], ['model', MODEL_RE]]) {
    const v = (params.get(k) ?? '').trim();
    if (v && !re.test(v)) return { error: `${k} has characters that are not allowed, or is too long` };
    q[k] = v;
  }
  if (!q.digits && !(q.brand && q.model)) return { error: 'give a code, or both brand and model' };
  const fast = params.get('fast');
  if (fast !== null && fast !== '0' && fast !== '1') return { error: 'fast must be 0 or 1' };
  const from = params.get('from');
  if (from !== null && from !== 'shops') return { error: 'from must be shops' };
  const category = params.get('category');
  if (category !== null && (!q.digits || from || !['electronics', 'grocery'].includes(category))) {
    return { error: 'category must be electronics or grocery, with a code and without from' };
  }
  const fresh = params.get('fresh');
  if (fresh !== null && fresh !== '0' && fresh !== '1') return { error: 'fresh must be 0 or 1' };
  const raw = params.get('sites');
  const asked = raw === null ? SITE_NAMES : raw.split(',').filter(Boolean);
  if (asked.some((x) => !SITE_NAMES.includes(x)) || new Set(asked).size !== asked.length) return { error: `sites must be a list of ${SITE_NAMES.join(', ')}` };
  // the shops are only asked by code
  return { q, sites: q.digits ? SITE_NAMES.filter((x) => asked.includes(x)) : [], fast: fast === '1', category: from === 'shops' ? 'electronics' : category, fresh: fresh === '1' };
}

// A shop's product (normalizeDetail) -> Info.
function shopInfo(p) {
  return {
    name: p.name, brand: p.brand, mpn: p.mpn, gtins: [p.ean], description: plainText(p.description, 2000),
    images: Array.isArray(p.images) ? p.images : p.image ? [p.image] : [],
    specGroups: p.specs && p.specs.length ? [{ name: 'Specifications', rows: p.specs }] : [],
    docs: p.docs, link: p.url,
  };
}

const day = (v) => (typeof v === 'string' && /^\d{4}-\d\d-\d\d$/.test(v) ? v : '');
const money = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);

// Grocery prices (Price: see info-kassalapp.mjs) -> bounded rows of plain text, numbers and https urls, in the
// source's own order. old = more than 30 days old or without a date.
export function cleanPrices(v) {
  return list(v, 40).filter((p) => p && typeof p === 'object').map((p) => ({
    store: T(p.store, 80), code: T(p.code, 20), price: money(p.price), unitPrice: money(p.unitPrice), date: day(p.date), url: https(p.url), old: p.old === true,
  })).filter((p) => p.store || p.price !== null);
}

// Whatever came back from a source or a run -> a bounded { status, info? }.
function answer(r) {
  const status = r && STATUSES.has(r.status) ? r.status : 'error';
  if (status !== 'ok') return { status, ...(r && r.retry_in_s > 0 ? { retry_in_s: Math.ceil(r.retry_in_s) } : {}) };
  if (!r.info) return { status: 'not_found' };
  return {
    status, info: cleanInfo(r.info),
    ...(KINDS.has(r.kind) ? { kind: r.kind } : {}), ...(r.label ? { label: T(r.label, 40) } : {}),
    ...(Array.isArray(r.prices) ? { prices: cleanPrices(r.prices) } : {}),
  };
}

const iso = (t) => (Number.isFinite(t) ? new Date(t).toISOString() : undefined);
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));

// Lookups of the same thing at the same moment share one outside request. A caller who leaves only stops waiting;
// the request itself is aborted when the last one has left.
function createFlights() {
  const open = new Map(); // key -> { ac, waiting, promise }
  const drop = (key, f) => { if (open.get(key) === f) open.delete(key); };
  function share(key, signal, start, started) {
    if (signal.aborted) return Promise.resolve({ status: 'error' });
    let f = open.get(key);
    if (!f) {
      const own = { ac: new AbortController(), waiting: 0 };
      own.promise = (async () => {
        try { return await start(own.ac.signal); } catch { return { status: 'error' }; } finally { drop(key, own); }
      })();
      f = own;
      open.set(key, f);
      started?.(f.promise);
    }
    f.waiting++;
    return new Promise((resolve) => {
      const leave = () => {
        if (--f.waiting === 0) { drop(key, f); f.ac.abort(); }
        resolve({ status: 'error' });
      };
      signal.addEventListener('abort', leave, { once: true });
      f.promise.then((r) => { signal.removeEventListener('abort', leave); resolve(r); });
    });
  }
  return { share, has: (key) => open.has(key) };
}

// deps: { cfg, media, meter, store?, kassalapp?, extraSources, icecat?, log, fetchImpl?, now?, slotWaitMs? }
// extraSources are looked up by id: 'openfacts' and 'upcitemdb'.
// handle(params, ctx): ctx = { req, res, started, fail(status, message), log(extra) } and what ui.mjs lends for the shops
// ({ runnerFor, guard, opts, acquire, release, cacheGet, cachePut, cacheDrop }).
export function createInfo({ cfg = {}, media, meter, store = null, kassalapp = null, extraSources = [], icecat = null, log = () => {}, fetchImpl, now = Date.now, slotWaitMs = SLOT_WAIT_MS } = {}) {
  const ice = icecat || createIcecat({ cfg: cfg.icecat, fetchImpl, log });
  const openFacts = extraSources.find((s) => s.id === 'openfacts');
  const upc = extraSources.find((s) => s.id === 'upcitemdb');
  const flights = createFlights();
  const forgotten = new Map(); // code -> when fresh=1 last made us forget it

  // The saved answers are a convenience: without them, or when they fail, the source is simply asked.
  const saved = {
    get(key) { try { return store?.get(key) || null; } catch { return null; } },
    put(key, value, ttl) { try { store?.put(key, value, ttl); } catch { log('info: could not save an answer'); } },
    drop(prefix) { try { store?.drop(prefix); } catch { log('info: could not forget an answer'); } },
  };

  // At most once a minute per code, so Refresh cannot be used to hammer a service.
  function mayForget(key) {
    const t = now();
    if (forgotten.has(key) && t - forgotten.get(key) < FRESH_MS) return false;
    forgotten.delete(key);
    forgotten.set(key, t);
    if (forgotten.size > FRESH_MAX) forgotten.delete(forgotten.keys().next().value);
    return true;
  }

  // Pictures and documents go through the gateway; one the media store refuses is left out.
  async function localMedia(info, source) {
    const register = async (url, kind, title) => {
      try { return (await media.register({ url, source, kind, title })) || null; } catch { return null; }
    };
    const images = [];
    for (const url of info.images) { const u = await register(url, 'image', info.name); if (u) images.push(u); }
    const docs = [];
    for (const d of info.docs) { const u = await register(d.url, 'doc', d.title); if (u) docs.push({ ...d, url: u }); }
    return { ...info, images, docs };
  }

  async function handle(params, ctx) {
    const v = parseQuery(params);
    if (v.error) return ctx.fail(400, v.error);
    const { q, sites, category } = v;
    const { res, opts } = ctx;
    const direct = Boolean(v.fast && opts && opts.elkDirect);
    const codeKey = q.g14 || `${q.brand}|${q.model}`.toLowerCase();
    const suffix = (site) => (site === 'elkjop' && direct ? ':d' : '');
    const shopKey = (site) => `info:shop:${site}:${codeKey}${suffix(site)}`;
    const compareKey = (site) => `shop:${site}:${q.g14}${suffix(site)}`; // the key compare() in ui.mjs reads

    const forget = v.fresh && mayForget(codeKey);
    if (forget) {
      for (const id of Object.keys(TTL)) saved.drop(`info:${id}:${codeKey}`);
      for (const site of SITE_NAMES) {
        saved.drop(`info:shop:${site}:${codeKey}`);
        for (const d of ['', ':d']) {
          ctx.cacheDrop?.(`info:shop:${site}:${codeKey}${d}`);
          ctx.cacheDrop?.(`shop:${site}:${q.g14}${d}`);
        }
      }
    }

    const ac = new AbortController();
    res.on('close', () => { if (!res.writableEnded) ac.abort(); });
    const seen = []; // "source=status" for the log line
    const out = (o) => { if (!res.writableEnded && !ac.signal.aborted) res.write(`${JSON.stringify(o)}\n`); };
    const rid = randomBytes(4).toString('hex');
    let found = false;
    let fromSaved = 0;
    let kind = 'unknown';
    const plan = (prices, ask) => out({ plan: { kind, prices, ask } });
    const shopIds = sites.map((s) => `shop:${s}`);

    async function emit(source, label, r) {
      seen.push(`${source.replace('shop:', '')}=${r.status}`);
      if (r.status === 'ok') found = true;
      const { status, info, at, prices, offer } = r;
      out({
        source, label: r.label || label, status, ...(r.retry_in_s ? { retry_in_s: r.retry_in_s } : {}),
        ...(info ? { info: await localMedia(info, source) } : {}), ...(at ? { at } : {}), ...(prices ? { prices } : {}), ...(offer ? { offer } : {}),
      });
    }

    // A database's saved answer, else ask (once for everybody who wants it now) and save.
    async function ask(source, query = q, what = codeKey) {
      if (ac.signal.aborted) return { status: 'error' };
      const key = `info:${source.id}:${what}`;
      const hit = saved.get(key);
      if (hit) { fromSaved++; return { ...answer(hit.value), at: iso(hit.at) }; }
      return flights.share(key, ac.signal, async (signal) => {
        const r = answer(await meter.run(source.id, () => source.lookup({ ...query, signal })));
        if (signal.aborted || !ANSWERED.has(r.status)) return r;
        const ttl = r.status === 'not_found' ? NOT_FOUND_SAVE_MS : TTL[source.id];
        if (ttl) saved.put(key, r, ttl);
        return { ...r, at: iso(now()) };
      });
    }
    const askAndEmit = async (source) => {
      const r = await ask(source);
      await emit(source.id, source.label, r);
      return r;
    };

    // What is already known about a shop: our own memory, the saved "not found", or compare's "not found".
    function shopKnown(site) {
      const hit = ctx.cacheGet(shopKey(site));
      if (hit) return hit;
      const offer = { site, status: 'not_found' };
      const kept = saved.get(shopKey(site));
      if (kept?.value?.status === 'not_found') {
        ctx.cachePut(compareKey(site), offer, NOT_FOUND_MS);
        return { status: 'not_found', at: iso(kept.at), offer };
      }
      const other = ctx.cacheGet(compareKey(site));
      return other?.status === 'not_found' ? { status: 'not_found', offer: other } : null;
    }

    async function runShop(site, signal) {
      let r;
      try {
        const run = ctx.runnerFor({ signal });
        const raw = await run(infoParams(site, q.digits, opts, direct), { slot: 'ui' }, { endpoint: 'ui-info', rid, arg: q.digits });
        if (!raw.error) {
          const s = infoResult(site, raw.raw);
          r = { ...answer(s.status === 'ok' ? { status: 'ok', info: shopInfo(s.product) } : s), offer: siteResult(site, raw.raw.sites?.[site]) };
        }
      } catch { /* reported as an error line */ }
      r ??= { status: 'error', offer: { site, status: 'error' } };
      if (signal.aborted || (r.status !== 'ok' && r.status !== 'not_found')) return r;
      r.at = iso(now());
      const ttl = r.status === 'ok' ? 0 : NOT_FOUND_MS; // 0 = the usual ten minutes: a price must not get old
      ctx.cachePut(shopKey(site), r, ttl);
      ctx.cachePut(compareKey(site), r.offer, ttl); // so the compare that follows does not ask the shop again
      return r;
    }

    // Asks the shops -> Map site -> answer. A browser slot is taken only when a shop really has to be asked.
    async function askShops() {
      const answers = new Map();
      const jobs = [];
      const give = (site, r) => { answers.set(site, r); return emit(`shop:${site}`, SHOP_LABEL[site], r); };
      let todo = [...sites];
      const serveKnown = () => {
        todo = todo.filter((site) => {
          const hit = shopKnown(site);
          if (hit) { fromSaved++; jobs.push(give(site, hit)); }
          return !hit;
        });
      };
      serveKnown();
      let slot = false;
      const until = Date.now() + slotWaitMs;
      while (!ac.signal.aborted && todo.some((site) => !flights.has(shopKey(site))) && !(slot = ctx.acquire()) && Date.now() < until) {
        await sleep(Math.min(SLOT_POLL_MS, slotWaitMs));
        serveKnown(); // somebody else may have asked meanwhile
      }
      const started = [];
      for (const site of ac.signal.aborted ? [] : todo) {
        const key = shopKey(site);
        const r = slot || flights.has(key)
          ? flights.share(key, ac.signal, (signal) => runShop(site, signal), (p) => started.push(p))
          : Promise.resolve({ status: 'timeout', offer: { site, status: 'timeout' } }); // the browser stayed busy
        jobs.push(r.then((x) => give(site, x.offer ? x : { ...x, offer: { site, status: 'error' } })));
      }
      // The slot goes with the browser runs, which may outlive this caller when somebody else waits for them.
      if (slot) {
        if (started.length) Promise.allSettled(started).then(() => ctx.release());
        else ctx.release();
      }
      await Promise.all(jobs);
      return answers;
    }

    // Icecat's "not found" is held back while the shops may still give it a second chance.
    let held = null;
    async function askIce() {
      const r = await ask(ice);
      if (r.status === 'not_found' && q.g14 && sites.length) held = r;
      else await emit(ice.id, ice.label, r);
      return r;
    }
    // Second chance: Icecat may know the product under its model number although not under this code.
    async function settleIce(shops = new Map()) {
      if (!held) return;
      let r = held;
      held = null;
      const hint = sites.map((s) => shops.get(s)?.info).find((i) => i && i.brand && i.mpn && BRAND_RE.test(i.brand) && MODEL_RE.test(i.mpn));
      if (hint) {
        const by = { digits: '', g14: '', search: '', brand: hint.brand, model: hint.mpn };
        const what = `${hint.brand}|${hint.mpn}`.toLowerCase();
        if (forget) saved.drop(`info:${ice.id}:${what}`);
        const again = await ask(ice, by, what);
        const i = again.info;
        if (i && (i.gtins.some((g) => g.padStart(14, '0') === q.g14) || i.mpn.toLowerCase() === hint.mpn.toLowerCase())) r = again;
      }
      await emit(ice.id, ice.label, r);
    }
    // UPCitemdb has a small daily allowance: only ever the very last step.
    async function lastResort() {
      if (found || !upc || ac.signal.aborted) return;
      plan('none', [upc.id]);
      await askAndEmit(upc);
    }

    async function steps() {
      if (!q.digits) { // brand and model: only Icecat can search by them
        const r = await askIce();
        if (IDENTIFIED.has(r.status)) kind = 'electronics';
        plan('none', []);
        return;
      }
      if (category === 'grocery') {
        const open = openFacts && await askAndEmit(openFacts);
        kind = open?.kind || 'product';
        plan(kassalapp ? 'grocery' : 'none', kassalapp ? [kassalapp.id] : []);
        if (kassalapp) await askAndEmit(kassalapp);
        return;
      }
      if (category === 'electronics') {
        kind = 'electronics';
        plan(sites.length ? 'shops' : 'none', [ice.id, ...shopIds]);
        const [, shops] = await Promise.all([askIce(), askShops()]);
        await settleIce(shops);
        await lastResort();
        return;
      }
      // 1. identify
      const [open, iced] = await Promise.all([openFacts ? askAndEmit(openFacts) : null, askIce()]);
      if (ac.signal.aborted) return;
      const openKind = open?.status === 'ok' ? open.kind || 'product' : '';
      kind = GROCERY.has(openKind) ? openKind : IDENTIFIED.has(iced.status) ? 'electronics' : openKind || 'unknown';
      // 2. by kind
      if (GROCERY.has(kind)) await settleIce(); // no shop will be asked
      let toShops = kind === 'electronics';
      if (!toShops) {
        let grocery = null;
        if (kassalapp) {
          plan('grocery', [kassalapp.id]);
          grocery = await askAndEmit(kassalapp);
        }
        toShops = !GROCERY.has(kind) && grocery?.status !== 'ok';
      }
      let shops;
      if (toShops && sites.length && !ac.signal.aborted) {
        plan('shops', shopIds);
        shops = await askShops();
      } else if (kind === 'electronics' || !kassalapp) {
        plan('none', []);
      }
      await settleIce(shops);
      if (kind === 'unknown') await lastResort();
    }

    try {
      res.writeHead(200, { ...ctx.headers, 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store', 'x-accel-buffering': 'no' });
      res.flushHeaders?.();
      await steps();
      // Nobody knows the code: keep the shops' "not found" as long as the databases', so they are not all asked again soon.
      if (!found && q.g14 && category !== 'grocery' && !ac.signal.aborted) {
        for (const site of sites) {
          if (ctx.cacheGet(compareKey(site))?.status === 'not_found' && !saved.get(shopKey(site))) saved.put(shopKey(site), { status: 'not_found' }, NOT_FOUND_SAVE_MS);
        }
      }
      out({ done: true, known: found });
      res.end();
    } finally {
      if (!res.writableEnded) res.end();
      ctx.log(`${seen.length ? ` ${seen.join(' ')}` : ''} saved=${fromSaved} kind=${kind}${ac.signal.aborted ? ' aborted=1' : ''}`);
    }
    return undefined;
  }

  return { handle };
}
