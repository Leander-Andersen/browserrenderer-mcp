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
// Source: { id, label, fallback?: true, lookup(q) -> Promise<{ status, info? }> }
//   q = { digits, g14, search, brand, model, signal }   (a code, or brand + model, or both; missing ones are '')
//   status = 'ok' | 'not_found' | 'restricted' (brand not in the free plan) | 'off' | 'setup' (no key) | 'limit' | 'error'
//   An 'ok' answer to a code lookup must be for exactly that code; a similar product is 'not_found'.
// Info: see cleanInfo(). Doc: { type, title, lang, url, size }, type one of DOC_TYPES.
// Line sent to the page: { source, label, status, info? } and last { done: true }; every url of a picture or
// document is replaced by the local media url, or dropped when the media store refuses its host.
import { cleanText } from './retail-page.mjs';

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

// deps: { cfg, media, meter, extraSources, log, fetchImpl?, now? }
// handle(params, ctx): ctx = { req, res, started, fail(status, message), log(extra) } and what ui.mjs lends for the shops
// ({ runnerFor, guard, opts, acquire, release, cacheGet, cachePut }).
export function createInfo() {
  return { handle: async (params, ctx) => ctx.fail(501, 'Product info is not available yet') };
}
