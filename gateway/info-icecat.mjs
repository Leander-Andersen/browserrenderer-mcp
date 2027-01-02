// Open Icecat source (https://live.icecat.biz/api). Shapes: see info.mjs.
// deps: { cfg: { token, shopname, lang }, fetchImpl?, log?, timeoutMs?, maxBytes?, now? }
// The token only ever travels in the api-token header: never in a url, a log line or an answer.
import { cleanText, gtin14 } from './retail-page.mjs';

const HOST = 'live.icecat.biz';
const TIMEOUT_MS = 12000;
const MAX_BYTES = 5 * 1024 * 1024;
const MAX_HOPS = 2;
// StatusCode in an error body -> our status. 9 and 12, 14, 15: the brand is only in the paid plan.
const CODES = { 8: 'not_found', 16: 'not_found', 9: 'restricted', 12: 'restricted', 14: 'restricted', 15: 'restricted' };
const DOC_KIND = { 'manual pdf': 'manual', leaflet: 'leaflet', 'eu energy label': 'energy_label', 'eu product fiche': 'product_sheet', 'safety data sheet': 'safety' };

// Shop and database texts may carry HTML: the page shows text only, so the tags go.
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
export function plainText(v, max) {
  if (typeof v !== 'string') return cleanText(typeof v === 'number' ? String(v) : '', max);
  return cleanText(v.slice(0, 20000).replace(/<[^<>]*>/g, ' ').replace(/&(#\d{1,6}|#x[0-9a-f]{1,5}|[a-z]{2,6});/gi, (m, e) => {
    if (e[0] !== '#') return ENTITIES[e.toLowerCase()] ?? m;
    const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1));
    return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : ' ';
  }), max);
}

const A = (v) => (Array.isArray(v) ? v : []);
const O = (v) => (v && typeof v === 'object' ? v : {});
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

// GTIN lists come as strings or as objects, under GTIN and GTINs.
function gtinsOf(g) {
  const out = [];
  for (const x of [...A(g.GTIN), ...A(g.GTINs)]) {
    const v = x && typeof x === 'object' ? x.GTIN ?? x.Value ?? x._ : x;
    const s = typeof v === 'string' || typeof v === 'number' ? String(v) : '';
    if (gtin14(s) && !out.includes(s)) out.push(s);
  }
  return out;
}

function images(d) {
  const gallery = [...A(d.Gallery)].map(O)
    .sort((a, b) => (b.IsMain === 'Y') - (a.IsMain === 'Y') || num(a.No) - num(b.No))
    .map((x) => x.Pic500x500 || x.Pic);
  if (gallery.some(Boolean)) return gallery;
  const i = O(d.Image);
  return [i.Pic500x500 || i.HighPic];
}

// Highest SortNo first, for the groups and for the rows inside them.
const bySort = (list) => [...A(list)].map(O).sort((a, b) => num(b.SortNo) - num(a.SortNo));
const specGroups = (d) => bySort(d.FeaturesGroups).map((g) => ({
  name: O(O(g.FeatureGroup).Name).Value,
  rows: bySort(g.Features).map((f) => [O(O(f.Feature).Name).Value, plainText(f.PresentationValue, 400)]),
}));

function docs(d) {
  const out = [];
  for (const m of A(d.Multimedia).map(O)) {
    const type = String(m.ContentType || '').toLowerCase();
    if (Number(m.IsVideo) || type.startsWith('video') || type.startsWith('text')) continue;
    const kind = DOC_KIND[String(m.Type || '').toLowerCase()];
    const pdf = type === 'application/pdf' || /\.pdf($|\?)/i.test(String(m.URL || ''));
    if (!kind && !pdf) continue;
    out.push({ type: kind || 'other', title: m.Description, lang: m.Language, url: m.URL, size: Number(m.Size) });
  }
  return out;
}

// The product's own Icecat page, when the answer names one.
function pageLink(d) {
  const u = O(O(d.CatalogObjectCloud).ProductPage).URL || O(d.GeneralInfo).ProductViewURL;
  try {
    const x = new URL(u);
    return x.protocol === 'https:' && (x.hostname === 'icecat.biz' || x.hostname.endsWith('.icecat.biz')) ? x.href : '';
  } catch { return ''; }
}

function parse(d, year) {
  const g = O(d.GeneralInfo);
  const summary = O(g.SummaryDescription);
  return {
    name: g.Title,
    brand: g.Brand,
    mpn: g.BrandPartCode,
    category: O(O(g.Category).Name).Value,
    description: plainText(O(g.Description).LongDesc || summary.LongSummaryDescription || summary.ShortSummaryDescription, 2000),
    gtins: gtinsOf(g),
    images: images(d),
    specGroups: specGroups(d),
    docs: docs(d),
    link: pageLink(d),
    attribution: `Database Right data-sheet ${year} Icecat. All rights reserved.`,
  };
}

async function readCapped(res, max) {
  if (Number(res.headers.get('content-length')) > max) throw new Error('too large');
  const chunks = [];
  let size = 0;
  for await (const c of res.body ?? []) {
    size += c.length;
    if (size > max) throw new Error('too large');
    chunks.push(c);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export function createIcecat({ cfg = {}, fetchImpl = fetch, log = () => {}, timeoutMs = TIMEOUT_MS, maxBytes = MAX_BYTES, now = Date.now } = {}) {
  const { token = '', shopname = '', lang = 'no' } = cfg;

  function urlFor(q) {
    const p = new URLSearchParams();
    if (!token) p.set('shopname', shopname);
    p.set('lang', lang);
    p.set('content', '');
    if (q.digits) p.set('GTIN', q.digits);
    else { p.set('Brand', q.brand); p.set('ProductCode', q.model); }
    return `https://${HOST}/api?${p}`;
  }

  // Redirects are followed by hand and never off the host (the token header goes with them).
  async function get(url, signal) {
    const headers = { accept: 'application/json', ...(token ? { 'api-token': token } : {}) };
    for (let hop = 0; ; hop++) {
      const res = await fetchImpl(url, { headers, signal, redirect: 'manual' });
      if (res.status < 300 || res.status >= 400) return res;
      const next = new URL(res.headers.get('location') || '', url);
      if (hop >= MAX_HOPS || next.protocol !== 'https:' || next.host !== HOST) throw new Error('redirect refused');
      url = next.href;
    }
  }

  async function lookup(q) {
    if (!token && !shopname) return { status: 'setup' };
    if (!q.digits && !(q.brand && q.model)) return { status: 'not_found' };
    const timeout = AbortSignal.timeout(timeoutMs);
    let res;
    let body;
    try {
      res = await get(urlFor(q), q.signal ? AbortSignal.any([q.signal, timeout]) : timeout);
      if (res.status === 429) return { status: 'limit' };
      body = O(JSON.parse(await readCapped(res, maxBytes)));
    } catch (e) {
      // the error text may hold the url, so only its kind is logged
      if (q.signal?.aborted) return { status: 'error', skipped: true }; // the user left: not Icecat's fault
      log(`info icecat error=${timeout.aborted ? 'timeout' : String(e && e.name).slice(0, 20)}${res ? ` http=${res.status}` : ''}`);
      return { status: 'error', error: timeout.aborted ? 'timeout' : res ? 'bad answer' : 'could not connect' };
    }
    if (!res.ok || body.msg !== 'OK' || !body.data) {
      const status = CODES[body.StatusCode] || 'error';
      if (status !== 'error') return { status };
      log(`info icecat error=answer http=${res.status} code=${Number(body.StatusCode) || 0}`);
      return { status, error: res.status === 401 || res.status === 403 ? `refused (HTTP ${res.status}), check the token` : `HTTP ${res.status}` };
    }
    const info = parse(O(body.data), new Date(now()).getUTCFullYear());
    // Asked by code, the answer must list that code; an empty list is trusted (the lookup was by code).
    if (q.g14 && info.gtins.length && !info.gtins.some((g) => gtin14(g) === q.g14)) return { status: 'not_found' };
    return { status: 'ok', info };
  }

  return { id: 'icecat', label: 'Icecat', lookup };
}
