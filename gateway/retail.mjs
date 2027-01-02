// Gateway tools product_lookup and product_compare: price / model / stock lookups on four Norwegian
// shops (elkjop.no, komplett.no, proshop.no, power.no) and, on request, prisjakt.no.
//
// Pure parts (validation, code parameters, normalisers, formatters) live here and are unit-tested;
// the browser code is in retail-page.mjs and runs in ONE upstream browser_run_code_unsafe call.
// Only what the shops serve to any anonymous visitor is read: no logins, no cookies, no tricks.
import { randomBytes } from 'node:crypto';
import { errorResult, textResult, resultText, parseEvalResult, BUSY_TEXT } from './shape.mjs';
import { buildRetailCode, cleanText, parseMoney, gtin14, brandKey, brandCanon, brandMatch, brandFacets, modelBase } from './retail-page.mjs';
import { validateCategories, categorySpecs } from './categories.mjs';
import { siteEvent, sanitizeErr } from './events.mjs';

export const LOOKUP_NAME = 'product_lookup';
export const COMPARE_NAME = 'product_compare';
export const RETAIL_NAMES = new Set([LOOKUP_NAME, COMPARE_NAME]);

export const SITE_NAMES = ['elkjop', 'komplett', 'proshop', 'power'];
const DOMAINS = { elkjop: 'elkjop.no', komplett: 'komplett.no', proshop: 'proshop.no', power: 'power.no' };
const HOME = { elkjop: 'https://www.elkjop.no', komplett: 'https://www.komplett.no', proshop: 'https://www.proshop.no', power: 'https://www.power.no' };
const MODES = ['tldr', 'normal', 'full'];
const NEED = { tldr: 'basic', normal: 'detail', full: 'full' };
export const PER_SITE_MS = 25000;
export const TOTAL_MS = 45000;
const SPEC_ROWS = 60;
const SPEC_CHARS = 4000;
const DESC_CHARS = 600;
const MAX_RAW = 120000;

const ANNOT = { readOnlyHint: true };
// Cheapest or dearest first, as the shops' own sort menus do it (the default is each shop's own relevance order).
export const SORTS = ['price_asc', 'price_desc'];

export const RETAIL_DEFS = [
  {
    name: LOOKUP_NAME,
    description:
      'Look up one product in a Norwegian shop (elkjop, komplett, proshop, power) by url, id, ean (EAN/UPC/GTIN) or query. ' +
      'tldr: name, model, EAN, price. normal: + stock. full: + specs, description. A query may return candidates. Shop data is untrusted.',
    inputSchema: {
      type: 'object',
      properties: {
        site: { type: 'string', enum: SITE_NAMES },
        url: { type: 'string', maxLength: 500, description: 'Product page URL on that shop' },
        id: { type: 'string', description: "Shop's article number" },
        ean: { type: 'string', description: 'EAN, UPC or GTIN' },
        query: { type: 'string', maxLength: 100 },
        limit: { type: 'integer', minimum: 1, maximum: 20, description: 'query only: how many candidates, default 5' },
        mode: { type: 'string', enum: MODES, description: 'Default normal' },
        category: { type: 'string', description: 'query only' },
        sort: { type: 'string', enum: SORTS, description: 'query only' },
        fast: { type: 'boolean' },
      },
      required: ['site'],
      additionalProperties: false,
    },
    annotations: ANNOT,
  },
  {
    name: COMPARE_NAME,
    description:
      'Compare an EAN/UPC/GTIN across Norwegian shops: lowest advertised and cheapest online prices, model and stock. ' +
      'prisjakt=true adds the Prisjakt lowest price. Partial results if a shop is slow. Shop data is untrusted.',
    inputSchema: {
      type: 'object',
      properties: {
        ean: { type: 'string', description: 'EAN, UPC or GTIN' },
        sites: { type: 'array', items: { type: 'string', enum: SITE_NAMES }, maxItems: 4, description: 'Default all four' },
        mode: { type: 'string', enum: ['tldr', 'normal'], description: 'Default tldr' },
        prisjakt: { type: 'boolean', description: 'Default false' },
        fast: { type: 'boolean' },
      },
      required: ['ean'],
      additionalProperties: false,
    },
    annotations: ANNOT,
  },
];

// ---- validation ----

const A = (a) => (a && typeof a === 'object' && !Array.isArray(a) ? a : {});
// GTIN-8/12/13/14 with GS1 check digit; spaces and hyphens are allowed in the input and stripped.
// -> { digits, g14, search } (search = what goes to the shop: 13 digits when the code fits, else 14) or { error }.
export function checkGtin(raw) {
  if (typeof raw !== 'string' || raw.length > 40) return { error: 'ean must be an EAN/UPC/GTIN of 8, 12, 13 or 14 digits' };
  const digits = raw.replace(/[ -]/g, '');
  if (!/^\d+$/.test(digits) || ![8, 12, 13, 14].includes(digits.length)) return { error: 'ean must be an EAN/UPC/GTIN of 8, 12, 13 or 14 digits' };
  let sum = 0;
  for (let i = digits.length - 2, w = 3; i >= 0; i--, w = 4 - w) sum += Number(digits[i]) * w;
  if ((10 - (sum % 10)) % 10 !== Number(digits[digits.length - 1])) return { error: 'check digit does not match (typo?)' };
  const g14 = gtin14(digits);
  return { digits, g14, search: g14[0] === '0' ? g14.slice(1) : g14 };
}
// Other spellings of the same code to try at a shop whose search did not find the first one: the shops index a UPC as
// its 12 digits and an EAN-8 as its 8, but `search` is the 13-digit form (a 12-digit UPC or an EAN-8 padded with zeros).
export function altSearches(g) {
  if (!g || !g.g14) return [];
  const bare = g.g14.replace(/^0+/, '');
  const out = [];
  for (const form of [g.digits, ...[8, 12, 13].filter((n) => bare.length <= n).map((n) => bare.padStart(n, '0'))]) {
    if (form && form !== g.search && !out.includes(form)) out.push(form);
  }
  return out.slice(0, 2);
}
const ID_RE = /^\d{4,10}$/;
// Elkjøp also has article numbers in capital letters and digits ("CLI581XLPB").
const ELK_ID_RE = /^(?:\d{4,10}|(?=[A-Z0-9]*[A-Z])[A-Z0-9]{3,20})$/;
const idRule = (site) => (site === 'elkjop' ? [ELK_ID_RE, '4-10 digits, or 3-20 capital letters and digits'] : [ID_RE, '4-10 digits']);
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

// Product id out of a (validated) shop URL, or '' when the URL is not a product page.
export function idFromUrl(site, pathname) {
  let m;
  if (site === 'elkjop') m = /\/product\/(?:[^/]+\/)*(\d{4,10}|(?=[A-Z0-9]*[A-Z])[A-Z0-9]{3,20})\/?$/.exec(pathname);
  else if (site === 'komplett') m = /^\/product\/(\d{4,10})(?:\/|$)/.exec(pathname);
  else if (site === 'proshop') m = /\/(\d{4,10})\/?$/.exec(pathname);
  else if (site === 'power') m = /\/p-(\d{4,10})\/?$/.exec(pathname) || /^\/product\/p-(\d{4,10})\/?$/.exec(pathname);
  return m ? m[1] : '';
}

// -> { value: { site, kind, value, mode } } or { error }
export function validateLookup(args) {
  const a = A(args);
  const known = new Set(['site', 'url', 'id', 'ean', 'query', 'mode', 'limit', 'category', 'sort', 'fast']);
  for (const k of Object.keys(a)) if (!known.has(k)) return { error: `Unknown argument: ${k}` };
  if (!SITE_NAMES.includes(a.site)) return { error: `site must be one of ${SITE_NAMES.join(', ')}` };
  const mode = a.mode === undefined ? 'normal' : a.mode;
  if (!MODES.includes(mode)) return { error: `mode must be one of ${MODES.join(', ')}` };
  const given = ['url', 'id', 'ean', 'query'].filter((k) => a[k] !== undefined);
  if (given.length !== 1) return { error: 'Give exactly one of url, id, ean, query' };
  const kind = given[0];
  const v = a[kind];
  if (typeof v !== 'string') return { error: `${kind} must be a string` };
  if (a.fast !== undefined && typeof a.fast !== 'boolean') return { error: 'fast must be a boolean' };
  const extra = a.fast === true ? { fast: true } : {};
  if (a.category !== undefined) {
    if (kind !== 'query') return { error: 'category only applies to query' };
    const c = validateCategories(a.category);
    if (c.error) return { error: c.error };
    extra.categories = c.value;
  }
  if (a.sort !== undefined) {
    if (kind !== 'query') return { error: 'sort only applies to query' };
    if (!SORTS.includes(a.sort)) return { error: `sort must be one of ${SORTS.join(', ')}` };
    extra.sort = a.sort;
  }
  if (a.limit !== undefined) {
    if (kind !== 'query') return { error: 'limit only applies to query' };
    if (!Number.isInteger(a.limit) || a.limit < 1 || a.limit > 20) return { error: 'limit must be an integer from 1 to 20' };
  }
  if (kind === 'ean') {
    const g = checkGtin(v);
    if (g.error) return { error: g.error };
    return { value: { site: a.site, kind: 'ean', value: g.digits, mode, ...extra } };
  }
  if (kind === 'id') {
    const [re, rule] = idRule(a.site);
    if (!re.test(v)) return { error: `id must be ${rule}` };
    return { value: { site: a.site, kind: 'id', value: v, mode, ...extra } };
  }
  if (kind === 'query') {
    const q = v.trim();
    if (q.length < 1 || q.length > 100) return { error: 'query must be 1-100 characters' };
    if (CONTROL_RE.test(q)) return { error: 'query must not contain control characters' };
    return { value: { site: a.site, kind: 'query', value: q, mode, ...(a.limit !== undefined ? { limit: a.limit } : {}), ...extra } };
  }
  // url: https, exactly the shop's domain (optionally www.), no credentials or port; reduced to the product id.
  let u;
  try { u = new URL(v); } catch { return { error: 'url is not a valid URL' }; }
  const d = DOMAINS[a.site];
  if (v.length > 500 || u.protocol !== 'https:' || u.username || u.password || u.port || (u.hostname !== d && u.hostname !== `www.${d}`)) {
    return { error: `url must be an https URL on ${d}` };
  }
  const id = idFromUrl(a.site, u.pathname);
  if (!id) return { error: `url is not a ${d} product page; try id or query` };
  return { value: { site: a.site, kind: 'id', value: id, mode, ...extra } };
}

// -> { value: { ean, sites, mode, prisjakt } } or { error }
export function validateCompare(args) {
  const a = A(args);
  const known = new Set(['ean', 'sites', 'mode', 'prisjakt', 'fast']);
  for (const k of Object.keys(a)) if (!known.has(k)) return { error: `Unknown argument: ${k}` };
  const g = checkGtin(a.ean);
  if (g.error) return { error: g.error };
  let sites = SITE_NAMES;
  if (a.sites !== undefined) {
    if (!Array.isArray(a.sites) || a.sites.length < 1 || a.sites.length > 4 || a.sites.some((s) => !SITE_NAMES.includes(s))) {
      return { error: `sites must be a non-empty subset of ${SITE_NAMES.join(', ')}` };
    }
    if (new Set(a.sites).size !== a.sites.length) return { error: 'sites must not contain duplicates' };
    sites = SITE_NAMES.filter((s) => a.sites.includes(s));
  }
  const mode = a.mode === undefined ? 'tldr' : a.mode;
  if (mode !== 'tldr' && mode !== 'normal') return { error: 'mode must be tldr or normal' };
  if (a.prisjakt !== undefined && typeof a.prisjakt !== 'boolean') return { error: 'prisjakt must be a boolean' };
  if (a.fast !== undefined && typeof a.fast !== 'boolean') return { error: 'fast must be a boolean' };
  return { value: { ean: g.digits, sites, mode, prisjakt: a.prisjakt === true, ...(a.fast === true ? { fast: true } : {}) } };
}

// Parameters for buildRetailCode (everything in here was validated above).
// The direct Elkjop path and the category filter travel as data too. elkDirect is only ever true when the server
// setting is on (opts.elkDirect) AND the request asked for it (v.fast); without opts nothing here can enable it.
const directOn = (v, opts, sites) => Boolean(opts && opts.elkDirect === true && v && v.fast === true && sites.includes('elkjop'));
const catsFor = (id, sites) => {
  const cats = {};
  for (const s of sites) cats[s] = categorySpecs(id, s);
  return cats;
};
// Elkjøp's search also returns products it has no price for (sorted by price they can fill most of the first page), and candidates
// without a price are left out: read more than asked for.
const readLimit = (v) => (v.kind === 'query' && v.site === 'elkjop' ? (v.sort ? 48 : Math.min(48, (v.limit || 5) + 10)) : v.limit);
export function lookupParams(v, opts) {
  const g = v.kind === 'ean' ? checkGtin(v.value) : null;
  const limit = readLimit(v);
  return {
    sites: [v.site], kind: v.kind, value: g ? g.search : v.value, ...(g ? { g14: g.g14, alt: altSearches(g) } : {}), need: NEED[v.mode], ...(limit ? { limit } : {}), prisjakt: false, perSiteMs: PER_SITE_MS, totalMs: TOTAL_MS,
    ...(directOn(v, opts, [v.site]) ? { elkDirect: true } : {}), ...(v.categories ? { cats: catsFor(v.categories, [v.site]) } : {}), ...(v.sort ? { sort: v.sort } : {}),
  };
}
export function compareParams(v, opts) {
  const g = checkGtin(v.ean);
  return { sites: v.sites, kind: 'ean', value: g.search, g14: g.g14, alt: altSearches(g), need: v.mode === 'normal' ? 'detail' : 'basic', prisjakt: v.prisjakt, perSiteMs: PER_SITE_MS, totalMs: TOTAL_MS, ...(directOn(v, opts, v.sites) ? { elkDirect: true } : {}) };
}

// ---- normalisation ----

export { parseMoney };

const T = (s, max) => cleanText(s, max);
const orNull = (s) => (s ? s : null);
const inStockFromAvail = (avail) => {
  const a = String(avail || '');
  if (/InStock|LimitedAvailability|OnlineOnly/i.test(a)) return true;
  if (/OutOfStock|SoldOut|Discontinued|PreOrder|BackOrder|PreSale/i.test(a)) return false;
  return null;
};
const availName = (avail) => { const m = /([A-Za-z]+)\s*$/.exec(String(avail || '')); return m ? m[1] : ''; };
// "20+ stk. på lager." / "På lager" = in stock; "Forventet på lager 6. des." = not yet.
export const stockTextIn = (t) => {
  if (!t || /forventet|ikke på lager|utsolgt|bestillingsvare/i.test(t)) return t ? false : null;
  return /(^|\s)på lager/i.test(t) ? true : null;
};

function ldPrice(ld, pick) {
  const offers = ld && Array.isArray(ld.offers) ? ld.offers : [];
  const o = pick ? pick(offers) : offers[0];
  return o ? { price: parseMoney(o.price), avail: o.avail } : { price: null, avail: '' };
}
const publicOffer = (offers) =>
  offers.find((o) => /Public/.test(o.cust || '') || /standard/i.test(o.name || '')) || offers.find((o) => !/business/i.test(`${o.name} ${o.cust}`)) || null;

function cleanSpecs(rows) {
  const out = [];
  const seen = new Set();
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!Array.isArray(r)) continue;
    const n = T(r[0], 120);
    const v = T(r[1], 200);
    if (!n || !v) continue;
    const key = `${n}\u0000${v}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push([n, v]);
  }
  return out;
}

// Elkjop dynamic price -> { price, before }: current price, and the original one only when it is a discount.
function elkPrice(dy, fallback) {
  const pr = dy && dy.price ? dy.price : null;
  const cur = pr && pr.current ? pr.current[0] : null;
  const orig = pr && pr.original ? pr.original[0] : null;
  const price = cur ?? fallback ?? null;
  return { price, before: pr && pr.discounted && typeof orig === 'number' && typeof price === 'number' && orig > price ? orig : null };
}

// ---- documents and the picture of a product (full mode only: the raw detail carries them only then) ----

const ELK_LANGS = { no: 'no', norsk: 'no', en: 'en', engelsk: 'en', se: 'sv', svensk: 'sv', dk: 'da', dansk: 'da', fi: 'fi', finsk: 'fi' };
const ELK_TYPES = [
  [/sikkerhetsdatablad/i, 'safety'], [/produktdatablad|produktinformasjonsark/i, 'product_sheet'], [/energimerk/i, 'energy_label'],
  [/installasjon|montering|hurtig|quick/i, 'other'], [/bruksanvisning|brukerveiledning|brukerhåndbok|manual/i, 'manual'], [/brosjyre|brochure/i, 'leaflet'],
];
// A title that only repeats the type says nothing: left empty.
const plainTitle = (t) => (/^(bruksanvisning|product manual|produktdatablad|nordisk energimerke|sikkerhetsdatablad)( 1)?$/i.test(t) ? '' : t);

// "Produktdatablad (engelsk)", "Bruksanvisning 1 Norsk", "Sikkerhetsdatablad SE" behind /document/<id>/<sku>/<name>.PDF.
// The same file is on the shop's media host, which needs no visit to the shop.
function elkDoc(row) {
  if (!Array.isArray(row)) return null;
  const m = /^\/document\/(dv_doc_[A-Za-z0-9_]{4,60})\//.exec(String(row[0]));
  let label = T(row[1], 120);
  if (!m || /vilkår/i.test(label)) return null;
  let lang = '';
  const tail = /\s*(?:\(([a-zæøå]+)\)|\s([a-zæøå]+))$/i.exec(label);
  const word = tail ? (tail[1] || tail[2]).toLowerCase() : '';
  if (Object.hasOwn(ELK_LANGS, word)) { lang = ELK_LANGS[word]; label = label.slice(0, tail.index); }
  const type = (ELK_TYPES.find(([re]) => re.test(label)) || [null, 'other'])[1];
  return { type, title: plainTitle(label), lang, url: `https://media.elkjop.com/assets/document/${m[1]}` };
}

const POWER_MEDIA = 'https://media.power-cdn.net';
const POWER_LANGS = { norwegian: 'no', english: 'en', swedish: 'sv', danish: 'da', finnish: 'fi' };
const powerUrlOf = (p) => (typeof p === 'string' && p.startsWith('/') && !p.startsWith('//') ? POWER_MEDIA + p : String(p || ''));
// power.no manual kinds (from its own page code): 1 manual, 2 installation, 3 dimensions, 4 quick guide, 5 driver.
function powerDoc(x) {
  if (!x || typeof x !== 'object' || !x.path || x.kind === 5) return null;
  const url = T(powerUrlOf(x.path), 500);
  if (x.fiche) return { type: 'product_sheet', title: '', lang: '', url };
  const title = T(x.title, 120);
  let type = x.kind === 1 ? 'manual' : 'other';
  if (/sikkerhet|safety/i.test(title)) type = 'safety';
  else if (/service|reparasjon|repair|garanti|warranty/i.test(title)) type = 'other';
  const lang = String(x.lang || '').toLowerCase();
  return { type, title: plainTitle(title), lang: Object.hasOwn(POWER_LANGS, lang) ? POWER_LANGS[lang] : '', url };
}

// -> { docs?, images? }, each only when there is something.
function shopExtras(rows, toDoc, image) {
  const docs = (Array.isArray(rows) ? rows : []).slice(0, 40).map(toDoc).filter((d) => d && d.url.startsWith('https://'));
  const seen = new Set();
  const own = docs.filter((d) => !seen.has(d.url) && seen.add(d.url));
  return { ...(own.length ? { docs: own } : {}), ...(image && image.startsWith('https://') ? { images: [T(image, 500)] } : {}) };
}

const NORMALIZERS = {
  elkjop(d) {
    const ld = d.ld || null;
    const dy = d.dyn || null;
    const lp = ldPrice(ld, publicOffer);
    const { price, before } = elkPrice(dy, lp.price);
    let inStock = null;
    let stock = null;
    if (dy && dy.online) {
      inStock = dy.online.inStock;
      const parts = [`online ${dy.online.inStock ? (dy.online.level || 'yes') : 'no'}`];
      if (dy.stores !== null && dy.stores !== undefined) parts.push(`${dy.stores} stores`);
      stock = parts.join(', ');
    } else if (dy && dy.storeIn !== null && dy.storeIn !== undefined) {
      inStock = dy.storeIn;
      stock = dy.stores !== null && dy.stores !== undefined ? `${dy.stores} stores` : null;
    } else inStock = inStockFromAvail(lp.avail);
    return {
      id: T(d.id || (ld && ld.sku) || (dy && dy.sku), 40),
      name: T((ld && ld.name) || (dy && dy.title), 200),
      mpn: T((ld && ld.mpn) || (dy && dy.mpn), 80),
      ean: (ld && ld.gtin) || (dy && dy.gtin) || '',
      ...(dy?.outlet || /\/product\/outlet\//.test(d.url) ? { condition: 'Outlet' } : {}),
      brand: T((ld && ld.brand) || (dy && dy.brand), 80),
      price,
      before,
      campaign: orNull(T(dy && dy.price && dy.price.note, 200)),
      inStock, stock,
      url: T(d.url, 400),
      specs: cleanSpecs(d.specs),
      description: T((ld && ld.description) || (dy && dy.desc), 700),
      ...shopExtras(d.docs, elkDoc, String(d.image || '').replace('https://www.elkjop.no/image/', 'https://next-media.elkjop.com/image/')),
    };
  },
  komplett(d) {
    const ld = d.ld || {};
    const lp = ldPrice(ld);
    const md = d.md || {};
    const stockText = T(md.stock, 80);
    let inStock = inStockFromAvail(lp.avail);
    const st = stockTextIn(stockText);
    if (st !== null) inStock = st;
    const before = parseMoney(d.before);
    return {
      id: T(d.id || ld.sku, 40),
      name: T(ld.name, 200), mpn: T(ld.mpn, 80), ean: ld.gtin || '', brand: T(ld.brand, 80),
      price: lp.price,
      before: before !== null && lp.price !== null && before > lp.price ? before : null,
      campaign: null,
      inStock, stock: orNull(stockText),
      url: T(d.url || ld.url, 400),
      specs: cleanSpecs(md.specs && md.specs.length ? md.specs : ld.props),
      description: T(ld.description, 700),
    };
  },
  proshop(d) {
    const ld = d.ld || {};
    const dom = d.dom || {};
    const lp = ldPrice(ld);
    const stockText = T(dom.stock, 80);
    let inStock = inStockFromAvail(lp.avail);
    const st = stockTextIn(stockText);
    if (st !== null) inStock = st;
    const before = parseMoney(dom.pre);
    return {
      id: T(d.id || ld.sku, 40),
      name: T(ld.name, 200), mpn: T(ld.mpn, 80), ean: ld.gtin || '', brand: T(ld.brand, 80),
      price: lp.price,
      before: before !== null && lp.price !== null && before > lp.price ? before : null,
      campaign: null,
      inStock, stock: orNull(stockText || (inStock === false ? availName(lp.avail) : '')),
      url: T(d.url, 400),
      specs: cleanSpecs(dom.specs),
      description: T(ld.description, 700),
    };
  },
  power(d) {
    const api = d.api || {};
    const ld = d.ld || null;
    const stockN = api.stock;
    let inStock = null;
    if (typeof stockN === 'number') inStock = stockN > 0;
    else if (ld) inStock = inStockFromAvail(ldPrice(ld).avail);
    const parts = [];
    if (typeof stockN === 'number') parts.push(`online ${stockN}`);
    if (typeof api.storesStock === 'number') parts.push(`${api.storesStock} in stores`);
    const note = T(api.previousNote, 200);
    return {
      id: T(d.id || api.id, 40),
      name: T(api.title || (ld && ld.name), 200),
      mpn: T(api.mpn || (ld && ld.mpn), 80),
      ean: (ld && ld.gtin) || '',
      brand: T(api.brand || (ld && ld.brand), 80),
      price: typeof api.price === 'number' ? api.price : (ld ? ldPrice(ld).price : null),
      before: typeof api.previous === 'number' && api.previous > (api.price ?? 0) ? api.previous : null,
      campaign: orNull(note),
      inStock, stock: parts.length ? parts.join(', ') : orNull(T(api.stockText, 80)),
      url: T(d.url, 400),
      specs: [],
      description: T(api.desc || (ld && ld.description), 700),
      ...shopExtras(d.docs, powerDoc, d.image ? powerUrlOf(d.image) : ''),
    };
  },
};

// One raw detail object -> normalised product (never throws).
export function normalizeDetail(site, d) {
  const fn = NORMALIZERS[site];
  if (!fn || !d || typeof d !== 'object') return null;
  try {
    const p = fn(d);
    return { site, ...p };
  } catch { return null; }
}

// ---- outlet copies (used / demo units) ----
//
// One copy = { shop, kind: 'used', newKey, newId, price, newPrice, condition, store, storeId, online, inStore, url, id }.
// newKey is the new product's EAN when known, else "<shop>:<the shop's id of the new product>". newPrice = what the new
// product costs (null when unknown). store = the shop's branch (null for online-only), online / inStore = bool | null.
// Clearance (a "OUTLET" badge or tag on a NEW item) is not a copy: it is only the flag `clearance` on the item.

const absUrl = (site, u) => {
  if (typeof u !== 'string' || !u) return '';
  try { return shopUrl(site, new URL(u, HOME[site]).href); } catch { return ''; }
};
const moneyOrNull = (n) => (typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : null);

// Raw item of one shop -> its outlet copies ([] for an ordinary product without any).
export function normalizeCopies(site, it) {
  const out = [];
  if (!it || typeof it !== 'object') return out;
  if (site === 'elkjop') {
    const o = it.ob;
    if (o && typeof o === 'object') {
      const newId = T(o.nid || String(o.alt || '').replace(/B\d{2,}$/, ''), 20); // nid = the new product itself, alt = it + the grade
      const ean = String(o.ean || '').replace(/\D/g, '');
      const stores = Array.isArray(o.st) && o.st.length ? o.st : [['', '']];
      for (const [sid, name] of stores) {
        out.push({
          shop: site, kind: 'used', newKey: ean || `elkjop:${newId}`, newId, price: moneyOrNull(o.pa), newPrice: moneyOrNull(o.ap),
          condition: T(o.gt || o.g, 120), store: name ? T(name, 80) : (sid ? `Store ${T(sid, 8)}` : null), storeId: T(sid, 8),
          online: typeof o.onl === 'boolean' ? o.onl : null, inStore: sid ? true : (typeof o.ins === 'boolean' ? o.ins : null),
          url: absUrl(site, it.url), id: T(`${it.id}${sid ? `@${sid}` : ''}`, 40),
        });
      }
    } else if (it.cb && typeof it.cb === 'object') {
      const dyn = elkPrice(it.dyn, null);
      out.push({
        shop: site, kind: 'used', newKey: `elkjop:${T(it.id, 20)}`, newId: T(it.id, 20), price: moneyOrNull(it.cb.p), newPrice: moneyOrNull(dyn.price),
        condition: '', store: null, storeId: '', online: null, inStore: null, url: '', id: T(it.cb.id || `${it.id}-outlet`, 40),
      });
    }
  } else if (site === 'power') {
    const one = (price, normal, reason, store, sid, url, oid, newId) => out.push({
      shop: site, kind: 'used', newKey: `power:${newId}`, newId, price: moneyOrNull(price), newPrice: moneyOrNull(normal), condition: T(reason, 80),
      store: store ? T(store, 80) : null, storeId: T(sid, 8), online: null, inStore: true, url: absUrl(site, url), id: `o${T(oid, 12)}`,
    });
    const a = it.api;
    if (it.out && typeof it.out === 'object') {
      const c = it.out;
      one(c.price, c.normal, c.reason, c.store, c.sid, c.url || it.url, c.oid, T(it.id, 12));
    } else if (a && a.oid) {
      one(a.price, a.onormal, a.oreason, a.ostore, a.osid, a.ourl || it.url, a.oid, T(a.id || it.id, 12));
    } else if (Array.isArray(it.outlets)) {
      const base = a && typeof a.price === 'number' ? a.price : null;
      for (const c of it.outlets) one(c.price, c.normal ?? base, c.reason, c.store, c.sid, c.url, c.oid, T(it.id, 12));
    }
  } else if (site === 'proshop') {
    if (it.demo) {
      out.push({
        shop: site, kind: 'used', newKey: `proshop:${T(it.newId, 12)}`, newId: T(it.newId, 12), price: parseMoney(it.price), newPrice: null, condition: 'Demo',
        store: null, storeId: '', online: true, inStore: false, url: absUrl(site, it.url), id: T(it.id, 40),
      });
    }
  }
  return out.filter((c) => c.price !== null);
}

// An item that IS an outlet copy (not a new product with copies attached).
const isUsedItem = (site, it) => Boolean(
  (site === 'elkjop' && it.ob) || (site === 'power' && (it.out || (it.api && it.api.oid))) || (site === 'proshop' && it.demo),
);

// One raw candidate -> { site, id, name, price, before, url, mpn, ean, brand, ... }; an outlet copy has used: true and
// its price is the cheapest copy's; before is the new price when known. copies: [...] on anything that has some.
export function normalizeItem(site, it) {
  if (!it || typeof it !== 'object') return null;
  let name = '';
  let price = null;
  let before = null;
  let mpn = '';
  let ean = '';
  let brand = '';
  let specs = '';
  let clearance = false;
  const used = isUsedItem(site, it);
  let id = it.id;
  const copies = normalizeCopies(site, it);
  if (used) {
    const best = copies.length ? copies.reduce((a, c) => (c.price < a.price ? c : a)) : null;
    price = best ? best.price : null;
    before = best && best.newPrice !== null && best.newPrice > best.price ? best.newPrice : null;
    if (site === 'elkjop') { name = it.ob.t; mpn = it.ob.mp; brand = it.ob.br; ean = it.ob.ean; }
    else if (site === 'power') { const a = it.api || {}; name = a.title; mpn = a.mpn; brand = a.brand; specs = a.sales || a.desc; if (a.oid) id = `o${a.oid}`; else if (best) id = best.id; }
    else { name = it.name; mpn = it.mpn; specs = it.spec; }
  } else if (site === 'elkjop') {
    name = (it.dyn && it.dyn.title) || '';
    ({ price, before } = elkPrice(it.dyn, null));
    if (it.dyn) ({ mpn, gtin: ean, brand } = it.dyn);
    specs = it.sp;
  } else if (site === 'komplett') {
    name = it.ld ? it.ld.name : '';
    price = it.ld ? ldPrice(it.ld).price : null;
    if (it.ld) ({ mpn, gtin: ean, brand } = it.ld);
    if (it.ld) { specs = it.ld.spec; if (typeof it.ld.was === 'number' && price !== null && it.ld.was > price) before = it.ld.was; }
    clearance = Boolean(it.ld && it.ld.clr);
  } else if (site === 'proshop') {
    name = it.name;
    price = parseMoney(it.price);
    const pre = parseMoney(it.pre);
    before = pre !== null && price !== null && pre > price ? pre : null;
    mpn = it.mpn;
    brand = it.br;
    specs = it.spec;
    clearance = it.clr === true;
  } else if (site === 'power') {
    name = it.api ? it.api.title : '';
    price = it.api && typeof it.api.price === 'number' ? it.api.price : null;
    before = it.api && typeof it.api.previous === 'number' && price !== null && it.api.previous > price ? it.api.previous : null;
    if (it.api) ({ mpn, brand } = it.api);
    specs = it.api && it.api.sales ? it.api.sales : it.api && it.api.desc;
  }
  const g = String(ean || '').replace(/\D/g, '');
  return {
    site, id: T(id, 40), name: T(name, 200), price, before, url: T(it.url, 400),
    mpn: T(mpn, 80), ean: g.length >= 8 && g.length <= 14 ? g : '', brand: T(brand, 80),
    ...(specs ? { specs: T(specs, 240) } : {}),
    ...(used ? { used: true } : {}), ...(clearance ? { clearance: true } : {}), ...(copies.length ? { copies } : {}),
  };
}

// ---- formatting ----

export function formatPrice(n) {
  if (typeof n !== 'number' || !Number.isFinite(n)) return '?';
  const neg = n < 0;
  const fixed = Math.abs(n).toFixed(Number.isInteger(n) ? 0 : 2);
  const [i, f] = fixed.split('.');
  const g = i.replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  return `${neg ? '-' : ''}${g}${f ? `,${f}` : ''} kr`;
}
// The current (buy-now) price as the main number; a before-price only when higher, inline.
// p.member (set only when a site's member-price semantics are confirmed): a number = what a member pays
// while price is the non-member price; true = the price shown is a members-only price.
export function priceParts(p) {
  const cur = p && p.price;
  const main = formatPrice(cur);
  const bits = [];
  if (typeof cur === 'number' && typeof p.before === 'number' && p.before > cur) {
    const pct = Math.round((1 - cur / p.before) * 100);
    bits.push(`was ${formatPrice(p.before)}${pct > 0 ? `, -${pct}%` : ''}`);
  }
  if (p && typeof p.member === 'number') bits.push(`members ${formatPrice(p.member)}`);
  else if (p && p.member === true) bits.push('members price');
  return [main, bits.map((b) => `(${b})`).join(' ')];
}
export const priceText = (p) => priceParts(p).filter(Boolean).join(' ');
const stockWord = (b) => (b === true ? 'in stock' : b === false ? 'out of stock' : 'stock unknown');

function formatSpecs(specs) {
  const lines = [];
  let chars = 0;
  for (const [n, v] of specs) {
    if (lines.length >= SPEC_ROWS) break;
    const line = `${n}: ${v}`;
    if (chars + line.length + 1 > SPEC_CHARS) break;
    lines.push(line);
    chars += line.length + 1;
  }
  return { lines, cut: lines.length < specs.length };
}

export function formatProduct(p, mode) {
  const out = [`${p.name || '(no name)'} [${p.site}]`];
  out.push(`Model: ${p.mpn || '?'}  EAN: ${p.ean || '?'}`);
  if (p.condition) out.push(`Condition: ${p.condition}`);
  out.push(`Price: ${priceText(p)}`);
  if (mode !== 'tldr') {
    out.push(`Brand: ${p.brand || '?'}  Article no: ${p.id || '?'}`);
    if (p.campaign) out.push(`Note: ${p.campaign}`);
    out.push(`Availability: ${stockWord(p.inStock)}${/^online /.test(p.stock || '') && p.inStock !== null ? ' online' : ''}${p.stock ? ` (${p.stock})` : ''}`);
  }
  out.push(p.url || '');
  if (mode === 'full') {
    const sp = formatSpecs(p.specs);
    if (sp.lines.length) out.push(`Specs (${sp.cut ? `${sp.lines.length} of ${p.specs.length}, cut` : sp.lines.length}):`, ...sp.lines);
    else out.push(p.site === 'power' ? 'Specs: not available for power.no' : 'Specs: none found');
    if (p.description) out.push(`Description: ${T(p.description, DESC_CHARS)}`);
  }
  return out.filter((l) => l !== '').join('\n');
}

const STATUS_TEXT = {
  not_found: 'not found', no_category: 'not sold in this category', no_outlet: 'has no outlet or demo items', fast_only: 'needs Fast Elkjøp', blocked: 'blocked by the site', timeout: 'timed out', error: 'error',
};
const retryText = (s) => (s.retry_in_s ? `${Math.max(1, Math.ceil(s.retry_in_s / 60))} min` : '');
const statusText = (s) => (s.status === 'blocked' && s.paused ? `blocked by the site; paused, not asked again for ${retryText(s) || 'a while'}` : STATUS_TEXT[s.status] || s.status || 'error');
// What the page API serves for a shop that is not ok: the status, plus the pause when the shop is paused after a bot block.
const pauseFields = (s) => (s && s.status === 'blocked' && s.paused && s.retry_in_s ? { paused_until: String(s.paused_until || ''), retry_in_s: s.retry_in_s } : {});

// Lookup of one site -> result text.
// A shop's search answers an unknown model code with its nearest product. True when `asked` is one model code (letters and
// digits, no spaces) that the product does not carry, with or without a region suffix.
export function otherModel(asked, p) {
  const flat = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const q = String(asked || '').trim();
  if (/\s/.test(q) || flat(q).length < 5 || !/[A-Za-z]/.test(q) || !/\d/.test(q)) return false;
  const has = flat(`${p.name} ${p.mpn} ${p.id} ${p.ean}`);
  return ![q, modelBase(q)].some((m) => m && has.includes(flat(m)));
}
export function formatLookup(site, raw, mode, limit = 5, asked = '') {
  const s = raw && raw.sites ? raw.sites[site] : null;
  if (!s) return { text: `${site}: no result`, isError: true };
  if (s.status !== 'ok') return { text: `${site}: ${statusText(s)}${s.err ? ` (${T(s.err, 120)})` : ''}`, isError: s.status === 'error' };
  if (s.detail) {
    const p = normalizeDetail(site, s.detail);
    if (!p) return { text: `${site}: unexpected page data`, isError: true };
    const note = otherModel(asked, p) ? `No exact match for "${T(asked, 60)}" on ${site}. The shop's search only gave this other product:\n` : '';
    return { text: note + formatProduct(p, mode), isError: false };
  }
  const all = (Array.isArray(s.items) ? s.items : []).map((i) => normalizeItem(site, i)).filter(Boolean);
  if (!all.length) return { text: `${site}: not found`, isError: false };
  // Candidates without a price are left out.
  const items = all.filter((i) => typeof i.price === 'number').slice(0, limit);
  if (!items.length) return { text: `${site}: no priced matches`, isError: false };
  const lines = items.map((i) => `${i.id}  ${i.name}  ${priceText(i)}${i.used ? ' [outlet copy]' : ''}  ${i.url}`);
  return { text: `${items.length} candidates on ${site} (article no, name, price, url); look up one with id:\n${lines.join('\n')}`, isError: false };
}

const mostCommon = (xs) => {
  const c = new Map();
  for (const x of xs) if (x) c.set(x, (c.get(x) || 0) + 1);
  let best = '';
  let n = 0;
  for (const [k, v] of c) if (v > n) { best = k; n = v; }
  return best;
};

// "a, b 3 690 kr" when the shops show the same price text, else "a 3 690 kr, b 3 690 kr (was ...)".
function cheapest(who, prods) {
  const texts = who.map((s) => priceText(prods[s]));
  return new Set(texts).size === 1 ? `${who.join(', ')} ${texts[0]}` : who.map((s, i) => `${s} ${texts[i]}`).join(', ');
}

// Store stock alone cannot confirm online availability. A shop can also block checkout
// while reporting positive stock, for example on a discontinued listing.
function compareStock(p, detail, mode) {
  const dy = p.site === 'elkjop' ? detail.dyn : null;
  const api = p.site === 'power' ? detail.api : null;
  const offer = ldPrice(detail.ld, p.site === 'elkjop' ? publicOffer : undefined);
  const storeOnly = /InStoreOnly/i.test(offer.avail);
  const blocked = storeOnly || dy?.buyable === false || api?.canAdd === false;
  const online = !dy?.online && (dy?.storeIn != null || dy?.stores != null) ? null : p.inStock;
  const label = blocked ? 'unavailable online' : online == null ? 'online stock unknown' : stockWord(online) + ' online';
  let stores = storeOnly ? 'in stores only' : '';
  if (dy?.stores != null) stores = dy.stores + (dy.stores === 1 ? ' store' : ' stores');
  else if (dy?.storeIn === true) stores = 'in stores';
  else if (api?.storesStock != null) stores = api.storesStock + ' in stores';
  let note = stores;
  if (mode === 'normal' && p.stock && !blocked) {
    note = dy?.storeIn && dy.stores == null ? p.stock + ', ' + stores : p.stock;
  }
  return { available: online === true && !blocked, label, note };
}

// Compare of several sites -> result text.
export function formatCompare(ean, raw, mode, wantPrisjakt) {
  const sites = raw && raw.sites ? raw.sites : {};
  const order = SITE_NAMES.filter((s) => sites[s]);
  const prods = {};
  for (const s of order) {
    if (sites[s].status === 'ok' && sites[s].detail) prods[s] = normalizeDetail(s, sites[s].detail);
  }
  const ok = order.filter((s) => prods[s]);
  const name = mostCommon(ok.map((s) => prods[s].name)) || (ok[0] ? prods[ok[0]].name : '');
  const model = mostCommon(ok.map((s) => prods[s].mpn));
  const lines = [];
  lines.push(ok.length ? `EAN ${ean}: ${name || '(no name)'}${model ? ` (${model})` : ''}` : `EAN ${ean}: no shop returned a product`);
  const stock = Object.fromEntries(ok.map((s) => [s, compareStock(prods[s], sites[s].detail, mode)]));
  const priced = ok.filter((s) => Number.isFinite(prods[s].price));
  const online = priced.filter((s) => stock[s].available);
  const minPrice = (shops) => Math.min(...shops.map((s) => prods[s].price));
  const winners = (shops, min) => cheapest(shops.filter((s) => prods[s].price === min), prods);
  const advertised = priced.length ? minPrice(priced) : null;
  if (advertised !== null) {
    lines.push(`Lowest advertised: ${winners(priced, advertised)}`);
    lines.push(`Cheapest online: ${online.length ? winners(online, minPrice(online)) : 'none confirmed'}`);
  }
  const w = Math.max(8, ...order.map((s) => s.length));
  // Price column: main numbers right-aligned, the "(was ...)" part after them, the whole padded.
  const pp = {};
  for (const s of ok) pp[s] = priceParts(prods[s]);
  const mw = Math.max(9, ...ok.map((s) => pp[s][0].length));
  const tw = Math.max(9, ...ok.map((s) => pp[s][0].padStart(mw).length + (pp[s][1] ? pp[s][1].length + 1 : 0)));
  for (const s of order) {
    const p = prods[s];
    if (!p) {
      lines.push(`${s.padEnd(w)}  ${statusText(sites[s])}${sites[s].err ? ` (${T(sites[s].err, 100)})` : ''}`);
      continue;
    }
    const parts = [s.padEnd(w), (pp[s][0].padStart(mw) + (pp[s][1] ? ` ${pp[s][1]}` : '')).padEnd(tw), (p.mpn || '?').padEnd(16), stock[s].label];
    if (stock[s].note) parts.push(`(${stock[s].note})`);
    lines.push(parts.join('  ').trimEnd());
    if (mode === 'normal' && p.url) lines.push(`  ${p.url}`);
  }
  if (wantPrisjakt) {
    const pj = raw && raw.prisjakt;
    if (pj && pj.status === 'ok' && pj.detail && typeof pj.detail.low === 'number') {
      const n = pj.detail.shops;
      const lower = advertised !== null && pj.detail.low < advertised ? `, ${formatPrice(advertised - pj.detail.low)} below the lowest advertised price above` : '';
      lines.push(`Prisjakt: lowest ${formatPrice(pj.detail.low)}${typeof n === 'number' ? ` at ${n} shops` : ''}${lower}`);
    } else lines.push(`Prisjakt: ${pj ? statusText(pj) : 'no result'}`);
  }
  return lines.join('\n');
}

// ---- structured results (for the price compare page) ----

const UI_STATUSES = new Set(['not_found', 'no_category', 'no_outlet', 'fast_only', 'blocked', 'timeout', 'error']);
const numOrNull = (n) => (typeof n === 'number' && Number.isFinite(n) ? n : null);

// Normalised product -> the plain object the page API serves (no specs, no description).
export function uiProduct(p) {
  return {
    name: p.name || '', brand: p.brand || '', mpn: p.mpn || '', ean: p.ean || '', id: p.id || '',
    price: numOrNull(p.price), before: numOrNull(p.before),
    member: typeof p.member === 'number' || typeof p.member === 'boolean' ? p.member : null,
    inStock: typeof p.inStock === 'boolean' ? p.inStock : null, stock: p.stock || null, url: p.url || '',
  };
}

// Raw per-site result (from the browser run) -> { site, status, product? }.
export function siteResult(site, s) {
  if (!s || typeof s !== 'object') return { site, status: 'error' };
  if (s.status !== 'ok') return { site, status: UI_STATUSES.has(s.status) ? s.status : 'error', ...pauseFields(s) };
  const p = s.detail ? normalizeDetail(site, s.detail) : null;
  return p ? { site, status: 'ok', product: uiProduct(p) } : { site, status: 'not_found' };
}

// Raw prisjakt result -> { low, shops, url } or null.
export function prisjaktResult(pj) {
  if (!pj || pj.status !== 'ok' || !pj.detail || typeof pj.detail.low !== 'number') return null;
  const url = typeof pj.detail.url === 'string' && /^https:\/\/www\.prisjakt\.no\//.test(pj.detail.url) ? pj.detail.url : '';
  return { low: pj.detail.low, shops: numOrNull(pj.detail.shops), url };
}

// Raw lookup of one site -> { product } | { candidates } | { status }.
export function lookupResult(site, raw) {
  const s = raw && raw.sites ? raw.sites[site] : null;
  if (!s || s.status !== 'ok') return { status: s && UI_STATUSES.has(s.status) ? s.status : 'error', ...pauseFields(s) };
  if (s.detail) {
    const p = normalizeDetail(site, s.detail);
    return p ? { product: uiProduct(p) } : { status: 'error' };
  }
  const items = (Array.isArray(s.items) ? s.items : []).map((i) => normalizeItem(site, i)).filter((i) => i && typeof i.price === 'number').slice(0, 5);
  return items.length ? { candidates: items.map((i) => ({ id: i.id, name: i.name, price: i.price, before: i.before, url: i.url })) } : { status: 'not_found' };
}

// ---- candidate search (the page's text search; one call per shop, streamed by the page API) ----

export const SEARCH_LIMIT_DEFAULT = 10;
export const SEARCH_LIMIT_MAX = 20;
export const SEARCH_OFFSET_MAX = 200;

// -> { value: { query, sites, offset, limit } } or { error }
export function validateSearch(args) {
  const a = A(args);
  const known = new Set(['query', 'sites', 'offset', 'limit', 'category', 'sort', 'fast', 'outlet', 'brand']);
  for (const k of Object.keys(a)) if (!known.has(k)) return { error: `Unknown argument: ${k}` };
  if (a.fast !== undefined && typeof a.fast !== 'boolean') return { error: 'fast must be a boolean' };
  if (a.outlet !== undefined && typeof a.outlet !== 'boolean') return { error: 'outlet must be a boolean' };
  let category;
  if (a.category !== undefined) {
    const c = validateCategories(a.category);
    if (c.error) return { error: c.error };
    category = c.value;
  }
  let brands;
  if (a.brand !== undefined) {
    const b = validateBrands(a.brand);
    if (b.error) return { error: b.error };
    brands = b.value;
  }
  if (typeof a.query !== 'string') return { error: 'query must be a string' };
  const query = a.query.trim();
  if (query.length < 1 || query.length > 100) return { error: 'query must be 1-100 characters' };
  if (CONTROL_RE.test(query)) return { error: 'query must not contain control characters' };
  let sites = SITE_NAMES;
  if (a.sites !== undefined) {
    if (!Array.isArray(a.sites) || a.sites.length < 1 || a.sites.length > 4 || a.sites.some((x) => !SITE_NAMES.includes(x))) {
      return { error: `sites must be a non-empty subset of ${SITE_NAMES.join(', ')}` };
    }
    if (new Set(a.sites).size !== a.sites.length) return { error: 'sites must not contain duplicates' };
    sites = SITE_NAMES.filter((x) => a.sites.includes(x));
  }
  if (a.sort !== undefined && !SORTS.includes(a.sort)) return { error: `sort must be one of ${SORTS.join(', ')}` };
  const offset = a.offset === undefined ? 0 : a.offset;
  if (!Number.isInteger(offset) || offset < 0 || offset > SEARCH_OFFSET_MAX) return { error: `offset must be an integer from 0 to ${SEARCH_OFFSET_MAX}` };
  const limit = a.limit === undefined ? SEARCH_LIMIT_DEFAULT : a.limit;
  if (!Number.isInteger(limit) || limit < 1 || limit > SEARCH_LIMIT_MAX) return { error: `limit must be an integer from 1 to ${SEARCH_LIMIT_MAX}` };
  return { value: { query, sites, offset, limit, ...(category ? { categories: category } : {}), ...(brands ? { brands } : {}), ...(a.sort ? { sort: a.sort } : {}), ...(a.fast === true ? { fast: true } : {}), ...(a.outlet === true ? { outlet: true } : {}) } };
}

export const MAX_BRANDS = 10;
export const MAX_BRAND_CHARS = 40;
const BRAND_RE = /^[\p{L}\p{N}][\p{L}\p{N} .&+'\u2019_-]*$/u;
// A brand selection: "a,b" or an array of names -> { value: [canonical names] } (deduplicated by brand key, in the order
// given: "LG Electronics" and "lg" are one brand) or { error }.
export function validateBrands(raw) {
  const list = Array.isArray(raw) ? raw : (typeof raw === 'string' ? raw.split(',') : null);
  if (!list) return { error: 'brand must be a list of names' };
  const out = [];
  const keys = new Set();
  for (const x of list) {
    if (typeof x !== 'string') return { error: 'brand names must be strings' };
    if (CONTROL_RE.test(x)) return { error: 'brand names must not contain control characters' };
    const t = x.replace(/\s+/g, ' ').trim();
    if (!t) return { error: 'brand names must not be empty' };
    if (t.length > MAX_BRAND_CHARS) return { error: `a brand name is at most ${MAX_BRAND_CHARS} characters` };
    if (!BRAND_RE.test(t)) return { error: 'brand names may only contain letters, digits, spaces and . & + \' _ -' };
    const k = brandKey(t);
    if (!k) return { error: 'brand names must contain a letter or digit' };
    if (!keys.has(k)) { keys.add(k); out.push(brandCanon(t)); }
  }
  if (out.length < 1) return { error: 'brand must not be empty' };
  if (out.length > MAX_BRANDS) return { error: `at most ${MAX_BRANDS} brands at once` };
  return { value: out };
}
// The part of a cache key that stands for a brand selection (order does not matter).
export const brandCacheKey = (brands) => (Array.isArray(brands) && brands.length ? brands.map(brandKey).sort().join('+') : '');

export function searchParams(site, v, opts) {
  return {
    sites: [site], kind: 'query', value: v.query, list: true, offset: v.offset, limit: v.limit, need: 'basic', prisjakt: false, perSiteMs: PER_SITE_MS, totalMs: TOTAL_MS,
    ...(directOn(v, opts, [site]) ? { elkDirect: true } : {}), ...(v.categories ? { cats: catsFor(v.categories, [site]) } : {}), ...(v.sort ? { sort: v.sort } : {}),
    ...(v.brands ? { brands: v.brands } : {}),
    ...(v.outlet ? { outletOnly: true } : {}),
  };
}

// ---- every outlet copy of one product (the panel) ----

export const OUTLET_SITES = ['elkjop', 'power', 'proshop']; // komplett has no used or demo items
const MODEL_RE = /^[\p{L}\p{N}][\p{L}\p{N} ._/+()-]{1,78}$/u;
// -> { value: { ean?, model?, elk?, power?, proshop?, fast? } } or { error }. Needs an ean or a model.
export function validateOutlet(args) {
  const a = A(args);
  const known = new Set(['ean', 'model', 'elk', 'power', 'proshop', 'fast']);
  for (const k of Object.keys(a)) if (!known.has(k)) return { error: `Unknown argument: ${k}` };
  if (a.fast !== undefined && typeof a.fast !== 'boolean') return { error: 'fast must be a boolean' };
  const v = {};
  if (a.ean !== undefined) {
    const g = checkGtin(a.ean);
    if (g.error) return { error: g.error };
    v.ean = g.digits;
  }
  if (a.model !== undefined) {
    if (typeof a.model !== 'string' || !MODEL_RE.test(a.model.trim()) || CONTROL_RE.test(a.model)) return { error: 'model must be 2-80 characters of letters, digits and . _ / + - ( )' };
    v.model = a.model.trim();
  }
  for (const k of ['elk', 'power', 'proshop']) {
    if (a[k] === undefined) continue;
    const [re, rule] = idRule(k === 'elk' ? 'elkjop' : k);
    if (typeof a[k] !== 'string' || !re.test(a[k])) return { error: `${k} must be ${rule}` };
    v[k] = a[k];
  }
  if (!v.ean && !v.model) return { error: 'Give an ean or a model' };
  return { value: { ...v, ...(a.fast === true ? { fast: true } : {}) } };
}

export function outletParams(site, v, opts) {
  const g = v.ean ? checkGtin(v.ean) : null;
  return {
    sites: [site], kind: 'query', value: (g ? g.search : v.model) || '', list: true, offset: 0, limit: 20, need: 'basic', prisjakt: false, perSiteMs: PER_SITE_MS, totalMs: TOTAL_MS,
    outletOf: { ...(g ? { ean: g.search } : {}), ...(v.model ? { model: v.model } : {}), ...(v.elk ? { elk: v.elk } : {}), ...(v.power ? { power: v.power } : {}), ...(v.proshop ? { proshop: v.proshop } : {}) },
    ...(directOn(v, opts, [site]) ? { elkDirect: true } : {}),
  };
}

// Raw run of one shop's outlet copies -> { site, status, copies? }, cheapest first.
export function outletResult(site, raw) {
  const s = raw && raw.sites ? raw.sites[site] : null;
  if (!s || s.status !== 'ok') return { site, status: s && UI_STATUSES.has(s.status) ? s.status : 'error', ...pauseFields(s) };
  const copies = (Array.isArray(s.items) ? s.items : []).flatMap((i) => normalizeCopies(site, i)).sort((x, y) => x.price - y.price).slice(0, 100);
  return { site, status: 'ok', copies };
}

const shopUrl = (site, u) => {
  try {
    const x = new URL(u);
    return x.protocol === 'https:' && (x.hostname === DOMAINS[site] || x.hostname === `www.${DOMAINS[site]}`) && !x.username && !x.password && !x.port ? x.href : '';
  } catch { return ''; }
};

// Raw run of one shop's list -> { site, status, items?, more? }. rank = the shop's own position (1-based, raw order,
// counted across pages), so priced-only filtering never shifts it. Unpriced candidates are left out.
export function searchResult(site, raw, offset = 0, brands = null) {
  const s = raw && raw.sites ? raw.sites[site] : null;
  if (!s || s.status !== 'ok') return { site, status: s && UI_STATUSES.has(s.status) ? s.status : 'error', ...pauseFields(s), ...(s && s.status === 'not_found' && s.redirected === true ? { redirected: true } : {}) };
  const all = (Array.isArray(s.items) ? s.items : []).map((i, idx) => ({ n: normalizeItem(site, i), rank: offset + idx + 1 })).filter((x) => x.n);
  const items = all
    .filter(({ n }) => typeof n.price === 'number' && n.id && n.name)
    .map(({ n, rank }) => ({
      id: n.id, name: n.name, price: n.price, before: n.before, url: shopUrl(site, n.url), mpn: n.mpn, ean: n.ean, brand: brandCanon(n.brand), rank, ...(n.specs ? { specs: n.specs } : {}),
      ...(n.used ? { used: true } : {}), ...(n.clearance ? { clearance: true } : {}), ...(n.copies ? { copies: n.copies } : {}),
    }));
  const more = s.more === true && all.length > 0;
  if (!items.length && !more && offset === 0) return { site, status: 'not_found' };
  // The shop's own brand list (with counts) for the page's brand section, and how the brand filter was applied when it
  // was not the shop's own ("name" = items were kept by their brand / name).
  const bf = s.brands ? brandFacets(s.brands, 60) : null;
  return { site, status: 'ok', items, more, ...(bf && bf.length ? { brands: bf } : {}), ...(s.brandBy === 'name' ? { brandBy: 'name' } : {}) };
}

// ---- product info view (info.mjs) ----

// One shop asked about one code, with the specs and the description.
export function infoParams(site, ean, opts, fast) {
  return { ...compareParams({ ean, sites: [site], mode: 'normal', prisjakt: false, fast }, opts), need: 'full' };
}

// Raw run of one shop -> { status, product? (the whole normalised product), retry_in_s? }.
export function infoResult(site, raw) {
  const s = raw && raw.sites ? raw.sites[site] : null;
  if (!s || s.status !== 'ok') return { status: s && UI_STATUSES.has(s.status) ? s.status : 'error', ...pauseFields(s) };
  const p = s.detail ? normalizeDetail(site, s.detail) : null;
  return p ? { status: 'ok', product: { ...p, url: shopUrl(site, p.url) } } : { status: 'not_found' };
}

// ---- tool handlers ----

// One browser run for validated params -> { raw, rawTextChars } | { error, rawTextChars }.
// callUpstream(name, args, extra) as in server.mjs; log(message) writes one gateway log line.
// events (optional): the event log ({ write(obj) }); run's third argument is the context of the call:
// { endpoint, rid, arg (what was asked for), cat, offset } and goes into every event line of that run.
export function createRetailRunner(callUpstream, log = () => {}, events = null, opts = {}) {
  const guard = opts.guard || null; // shop guard (shopguard.mjs): per-shop gate and pause after a bot block
  const backoff = opts.backoffMs || [500, 1500]; // pause before retry 1 and retry 2 (up to 3 attempts in all)
  const sleep = opts.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  async function run(params, extra, ctx = {}) {
    const emit = (ev) => { if (events) events.write({ endpoint: ctx.endpoint || null, rid: ctx.rid || null, ...ev, ...(ctx.arg ? { q: sanitizeErr(String(ctx.arg)).slice(0, 200) } : {}), ...(ctx.cat ? { cat: ctx.cat } : {}), ...(ctx.brand ? { brand: ctx.brand } : {}), ...(ctx.offset ? { offset: ctx.offset } : {}), ...(params.elkDirect ? { fast: true } : {}), ...(params.outletOnly ? { out: true } : {}), ...(params.outletOf ? { out: 'panel' } : {}) }); };
    const code = buildRetailCode(params);
    const names = [...(params.sites || []), ...(params.prisjakt ? ['prisjakt'] : [])].join(',');
    let res;
    let text = '';
    for (let attempt = 0; ; attempt++) {
      try { res = await callUpstream('browser_run_code_unsafe', { code }, extra); } catch (e) {
        log(`ui retail error site=${names} kind=exception`);
        emit({ site: names, status: 'error', kind: 'exception', err: sanitizeErr(e && e.message), ms: null });
        throw e;
      }
      text = resultText(res);
      // A call can occasionally fail on the browser side (a tab or the browser went away). The lookup only
      // reads public pages, so a retry is safe. A busy queue is not retried (it already waited), nor is a cancel.
      if (!res.isError || extra?.signal?.aborted || text === BUSY_TEXT || attempt >= backoff.length) break;
      log(`ui retail error site=${names} kind=backend retry=${attempt + 1}`);
      emit({ site: names, status: 'error', kind: 'backend', err: sanitizeErr(text), ms: null, retry: true });
      await sleep(backoff[attempt]);
      if (extra?.signal?.aborted) break;
    }
    if (res.isError) {
      if (text === BUSY_TEXT) return { error: BUSY_TEXT, rawTextChars: text.length };
      log(`ui retail error site=${names} kind=backend`);
      emit({ site: names, status: 'error', kind: 'backend', err: sanitizeErr(text), ms: null });
      return { error: 'The browser could not run the lookup (backend error). Try again shortly.', rawTextChars: text.length };
    }
    const obj = parseEvalResult(text);
    if (!obj || typeof obj !== 'object' || !obj.sites || typeof obj.sites !== 'object' || text.length > MAX_RAW) {
      log(`ui retail error site=${names} kind=parse`);
      emit({ site: names, status: 'error', kind: 'parse', err: sanitizeErr(text.slice(0, 300)), ms: null });
      return { error: 'Unexpected result from the browser. Try again.', rawTextChars: text.length };
    }
    for (const [site, s] of Object.entries(obj.sites)) log(`retail site=${site} status=${s && s.status} ms=${s && s.ms}${s && s.via ? ` via=${String(s.via).slice(0, 8)}` : ''}`);
    if (obj.prisjakt) log(`retail site=prisjakt status=${obj.prisjakt.status} ms=${obj.prisjakt.ms}`);
    for (const [site, st] of Object.entries(obj.sites)) emit(siteEvent(site, st));
    if (obj.prisjakt) emit(siteEvent('prisjakt', obj.prisjakt));
    return { raw: obj, rawTextChars: text.length };
  }
  return guard ? (params, extra, ctx) => guard.run(params, extra?.signal, (p) => run(p, extra, ctx)) : run;
}

// opts.elkDirect: the server setting BRMCP_ELKJOP_DIRECT; a request's fast=true only counts when it is on.
export function createRetailTools(callUpstream, log = () => {}, opts = {}) {
  const run = createRetailRunner(callUpstream, log, opts.events || null, { backoffMs: opts.backoffMs, sleep: opts.sleep, guard: opts.guard });
  const rid = () => randomBytes(4).toString('hex');

  async function lookup(args, extra) {
    const v = validateLookup(args);
    if (v.error) return { result: errorResult(v.error) };
    if (v.value.categories && !categorySpecs(v.value.categories, v.value.site).length) {
      return { result: textResult(`${v.value.site}: ${statusText({ status: 'no_category' })}`), rawTextChars: 0, capped: true };
    }
    const r = await run(lookupParams(v.value, opts), extra, { endpoint: 'mcp-lookup', rid: rid(), arg: v.value.value, cat: v.value.categories ? v.value.categories.join(',') : '' });
    if (r.error) return { result: errorResult(r.error), rawTextChars: r.rawTextChars };
    const f = formatLookup(v.value.site, r.raw, v.value.mode, v.value.limit, v.value.kind === 'query' ? v.value.value : '');
    return { result: f.isError ? errorResult(f.text) : textResult(f.text), rawTextChars: r.rawTextChars, capped: true };
  }

  async function compare(args, extra) {
    const v = validateCompare(args);
    if (v.error) return { result: errorResult(v.error) };
    const r = await run(compareParams(v.value, opts), extra, { endpoint: 'mcp-compare', rid: rid(), arg: v.value.ean });
    if (r.error) return { result: errorResult(r.error), rawTextChars: r.rawTextChars };
    return { result: textResult(formatCompare(v.value.ean, r.raw, v.value.mode, v.value.prisjakt)), rawTextChars: r.rawTextChars, capped: true };
  }

  const handlers = { [LOOKUP_NAME]: lookup, [COMPARE_NAME]: compare };
  return {
    handles: (name) => Object.hasOwn(handlers, name),
    handle: (name, args, extra) => handlers[name](args, extra),
  };
}

