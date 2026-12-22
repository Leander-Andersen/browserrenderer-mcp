// Product info ("What is this?"): who made it, model number, codes, pictures, specs and documents for one product,
// merged on the page from several sources. Page API only: nothing here is returned by the MCP tools, because the
// Open Icecat licence (OPL 1.4, section 10) restricts using its data with AI.
//
// Pieces and the shapes they share:
//   info.mjs          this file: GET /ui/api/info, asks the sources and streams one NDJSON line per source
//   info-icecat.mjs   Open Icecat source
//   info-sources.mjs  fallback sources, asked only when no primary source knew the product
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
//        [&from=shops (picked from a shop's list: electronics, skip Open Facts and Kassalapp)] [&fresh=1 (ask again, not the saved answers)]
import { randomBytes } from 'node:crypto';
import { cleanText } from './retail-page.mjs';
import { checkGtin, infoParams, infoResult, SITE_NAMES } from './retail.mjs';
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
    specGroups: list(i.specGroups, 40).map((g) => ({
      name: T(g && g.name, 120),
      rows: list(g && g.rows, 120).map((r) => [T(r && r[0], 120), T(r && r[1], 400)]).filter((r) => r[0] && r[1]),
    })).filter((g) => g.rows.length),
    docs: list(i.docs, 30).map(cleanDoc).filter(Boolean),
    link: https(i.link), attribution: T(i.attribution, 200),
  };
}

const SHOP_LABEL = { elkjop: 'Elkjøp', komplett: 'Komplett', proshop: 'Proshop', power: 'Power' };
const OK_MS = 24 * 3600000;
const NOT_FOUND_MS = 30 * 60000;
const BRAND_RE = /^[\p{L}\p{N}][\p{L}\p{N} .&+'\u2019_-]{0,79}$/u;
const MODEL_RE = /^[\p{L}\p{N}][\p{L}\p{N} ._/+()#-]{0,79}$/u;
const STATUSES = new Set(['ok', 'not_found', 'restricted', 'off', 'setup', 'limit', 'error', 'blocked', 'timeout']);
const PARAMS = new Set(['code', 'brand', 'model', 'sites', 'fast']);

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
  const raw = params.get('sites');
  const asked = raw === null ? SITE_NAMES : raw.split(',').filter(Boolean);
  if (asked.some((x) => !SITE_NAMES.includes(x)) || new Set(asked).size !== asked.length) return { error: `sites must be a list of ${SITE_NAMES.join(', ')}` };
  // the shops are only asked by code
  return { q, sites: q.digits ? SITE_NAMES.filter((x) => asked.includes(x)) : [], fast: fast === '1' };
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

// Whatever came back from a source or a run -> a bounded { status, info? }.
function answer(r) {
  const status = r && STATUSES.has(r.status) ? r.status : 'error';
  if (status === 'ok') return r.info ? { status, info: cleanInfo(r.info) } : { status: 'not_found' };
  return { status, ...(r && r.retry_in_s > 0 ? { retry_in_s: Math.ceil(r.retry_in_s) } : {}) };
}

// deps: { cfg, media, meter, extraSources, icecat?, log, fetchImpl?, now? }
// handle(params, ctx): ctx = { req, res, started, fail(status, message), log(extra) } and what ui.mjs lends for the shops
// ({ runnerFor, guard, opts, acquire, release, cacheGet, cachePut }).
export function createInfo({ cfg = {}, media, meter, extraSources = [], icecat = null, log = () => {}, fetchImpl } = {}) {
  const ice = icecat || createIcecat({ cfg: cfg.icecat, fetchImpl, log });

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
    const { q, sites } = v;
    const { res, opts } = ctx;
    const direct = Boolean(v.fast && opts && opts.elkDirect);
    const codeKey = q.g14 || `${q.brand}|${q.model}`.toLowerCase();
    const keyOf = (id, what = codeKey) => `info:${id}:${what}${id === 'shop:elkjop' && direct ? ':d' : ''}`;
    // Nothing to ask anyone: no request slot needed.
    const allCached = ctx.cacheGet(keyOf('icecat'))?.status === 'ok' && sites.every((s) => ctx.cacheGet(keyOf(`shop:${s}`)));
    if (!allCached && !ctx.acquire()) return ctx.fail(429, 'Too many requests in progress');

    const ac = new AbortController();
    res.on('close', () => { if (!res.writableEnded) ac.abort(); });
    const seen = []; // "source=status" for the log line
    const out = (o) => { if (!res.writableEnded && !ac.signal.aborted) res.write(`${JSON.stringify(o)}\n`); };
    let found = false;
    async function emit(source, label, r) {
      seen.push(`${source.replace('shop:', '')}=${r.status}`);
      if (r.status === 'ok') found = true;
      out({ source, label, ...r, ...(r.info ? { info: await localMedia(r.info, source) } : {}) });
    }
    // Cached answer, else ask and remember. The info is cached before media registration, which is repeated on a hit.
    async function cached(key, ask) {
      const hit = ctx.cacheGet(key);
      if (hit) return hit;
      if (ac.signal.aborted) return { status: 'error' };
      let r;
      try { r = answer(await ask()); } catch { r = { status: 'error' }; }
      if (!ac.signal.aborted && (r.status === 'ok' || r.status === 'not_found')) ctx.cachePut(key, r, r.status === 'ok' ? OK_MS : NOT_FOUND_MS);
      return r;
    }
    const metered = (source, query, what) => cached(keyOf(source.id, what), () => meter.run(source.id, () => source.lookup({ ...query, signal: ac.signal })));

    try {
      res.writeHead(200, { ...ctx.headers, 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store', 'x-accel-buffering': 'no' });
      res.flushHeaders?.();
      const run = sites.length ? ctx.runnerFor(ac) : null;
      const rid = randomBytes(4).toString('hex');
      const shops = sites.map(async (site) => {
        const r = await cached(keyOf(`shop:${site}`), async () => {
          const raw = await run(infoParams(site, q.digits, opts, direct), { slot: 'ui' }, { endpoint: 'ui-info', rid, arg: q.digits });
          if (raw.error) return { status: 'error' };
          const s = infoResult(site, raw.raw);
          return s.status === 'ok' ? { status: 'ok', info: shopInfo(s.product) } : s;
        });
        await emit(`shop:${site}`, SHOP_LABEL[site], r);
        return r;
      });
      const shopsDone = Promise.all(shops);
      const iceJob = (async () => {
        let r = await metered(ice, q);
        // Second chance: Icecat may know the product under its model number although not under this code.
        if (r.status === 'not_found' && q.g14) {
          const hint = (await shopsDone).map((s) => s.info).find((i) => i && i.brand && i.mpn && BRAND_RE.test(i.brand) && MODEL_RE.test(i.mpn));
          if (hint) {
            const by = { digits: '', g14: '', search: '', brand: hint.brand, model: hint.mpn };
            const again = await metered(ice, by, `${hint.brand}|${hint.mpn}`.toLowerCase());
            const i = again.info;
            if (i && (i.gtins.some((g) => g.padStart(14, '0') === q.g14) || i.mpn.toLowerCase() === hint.mpn.toLowerCase())) r = again;
          }
        }
        await emit(ice.id, ice.label, r);
      })();
      await Promise.all([shopsDone, iceJob]);
      // Fallbacks: one after the other, only while nobody knows the product.
      for (const source of extraSources) {
        if (found || ac.signal.aborted) break;
        await emit(source.id, source.label, await metered(source, q));
      }
      out({ done: true });
      res.end();
    } finally {
      if (!allCached) ctx.release();
      if (!res.writableEnded) res.end();
      ctx.log(`${seen.length ? ` ${seen.join(' ')}` : ''}${allCached ? ' cache=1' : ''}${ac.signal.aborted ? ' aborted=1' : ''}`);
    }
    return undefined;
  }

  return { handle };
}
