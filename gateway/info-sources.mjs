// The open product databases (Open Facts) and UPCitemdb. When each is asked, and the shapes: see info.mjs.
// Code lookups only (none of them can search by brand and model), over https to fixed hosts, no key.
// deps: { cfg, fetchImpl?, log?, timeoutMs? } -> [source, ...]
//
// Besides { status, info? } an answer may carry hints for the meter, which removes them again:
//   error    a few plain words about what went wrong (never a url)
//   skipped  nothing was asked (no code, or the caller gave up): do not count it
//   retryMs  how long to pause after 'limit', when it is shorter than the meter's own rule
import fs from 'node:fs';
import { cleanText, gtin14 } from './retail-page.mjs';

export const MAX_BYTES = 2 * 1024 * 1024;
export const TIMEOUT_MS = 10000;
const MAX_REDIRECTS = 2;

let VERSION = '0.0.0';
try { VERSION = String(JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version); } catch { /* keep 0.0.0 */ }
// The open databases ask clients to say who they are. App name, version and the public project page, nothing more.
export const USER_AGENT = `browserrenderer-mcp/${VERSION} (https://github.com/Leander-Andersen/browserrenderer-mcp)`;

class SourceError extends Error {}

async function readCapped(res) {
  if (Number(res.headers.get('content-length')) > MAX_BYTES) {
    res.body?.cancel().catch(() => {});
    throw new SourceError('answer too large');
  }
  const chunks = [];
  let n = 0;
  for await (const chunk of res.body ?? []) {
    n += chunk.length;
    if (n > MAX_BYTES) throw new SourceError('answer too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

// -> { status, json, host }. json is null when the body is not JSON. Redirects are followed by hand, only to the
// same host or one of `hosts`.
async function getJson(fetchImpl, url, signal, hosts = []) {
  const allowed = new Set([new URL(url).host, ...hosts]);
  let next = url;
  for (let i = 0; i <= MAX_REDIRECTS; i++) {
    const res = await fetchImpl(next, { redirect: 'manual', signal, headers: { accept: 'application/json', 'user-agent': USER_AGENT } });
    if (res.status >= 300 && res.status < 400) {
      res.body?.cancel().catch(() => {});
      let to;
      try { to = new URL(res.headers.get('location'), next); } catch { throw new SourceError('bad redirect'); }
      if (to.protocol !== 'https:' || !allowed.has(to.host) || to.username || to.password) throw new SourceError('redirect to another site');
      next = to.href;
      continue;
    }
    const text = await readCapped(res);
    let json = null;
    try { json = JSON.parse(text); } catch { /* reported by the caller */ }
    return { status: res.status, json, host: new URL(next).host };
  }
  throw new SourceError('too many redirects');
}

const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const str = (v) => (typeof v === 'string' ? v.trim() : '');
const failed = (error) => ({ status: 'error', error });
const httpError = (r) => failed(r.status === 200 ? 'bad answer' : `HTTP ${r.status}`);

// ---- UPCitemdb (free trial API: 100 lookups a day and a few a minute, shared by everything on this address) ----
async function upcitemdb(get, code, g14) {
  const r = await get(`https://api.upcitemdb.com/prod/trial/lookup?upc=${code}`);
  const body = obj(r.json);
  // TOO_FAST is the per-minute limit; anything else with 429 is the day's allowance.
  if (r.status === 429) return { status: 'limit', ...(body.code === 'TOO_FAST' ? { retryMs: 60000 } : {}) };
  if (body.code === 'INVALID_UPC' || body.code === 'NOT_FOUND') return { status: 'not_found' };
  if (r.status !== 200 || !Array.isArray(body.items)) return httpError(r);
  const item = body.items.map(obj).find((i) => gtin14(i.ean) === g14 || gtin14(i.upc) === g14);
  if (!item) return { status: 'not_found' };
  // Offers and images are left out: they are other shops' prices and pictures on arbitrary hosts.
  const details = [['Colour', item.color], ['Size', item.size], ['Dimensions', item.dimension], ['Weight', item.weight]].filter((x) => str(x[1]));
  return {
    status: 'ok',
    info: {
      name: item.title, brand: item.brand, mpn: item.model, category: item.category,
      description: str(item.description) === str(item.title) ? '' : item.description,
      gtins: [item.ean, item.upc].filter((x) => gtin14(x)),
      specGroups: details.length ? [{ name: 'Details', rows: details }] : [],
      link: `https://www.upcitemdb.com/upc/${code}`, attribution: 'UPCitemdb',
    },
  };
}

// ---- Open Food / Beauty / Pet Food / Products Facts (open databases, ODbL) ----
// One request to the food database covers all four: it redirects to the sister database that has the code.
const DATABASES = {
  'world.openfoodfacts.org': { kind: 'food', label: 'Open Food Facts' },
  'world.openbeautyfacts.org': { kind: 'beauty', label: 'Open Beauty Facts' },
  'world.openpetfoodfacts.org': { kind: 'petfood', label: 'Open Pet Food Facts' },
  'world.openproductsfacts.org': { kind: 'product', label: 'Open Products Facts' },
};
const KINDS = new Set(Object.values(DATABASES).map((d) => d.kind));
const FIELDS = 'code,product_type,product_name,product_name_no,brands,quantity,categories,ingredients_text_no,ingredients_text,nutriments,image_front_url,allergens_tags,traces_tags';
const NUTRIENTS = [
  ['energy-kj', 'Energy', 'kJ'], ['energy-kcal', 'Energy', 'kcal'], ['fat', 'Fat', 'g'], ['saturated-fat', 'of which saturated', 'g'],
  ['carbohydrates', 'Carbohydrate', 'g'], ['sugars', 'of which sugars', 'g'], ['fiber', 'Fibre', 'g'], ['proteins', 'Protein', 'g'], ['salt', 'Salt', 'g'],
];
const amount = (v) => {
  const n = typeof v === 'number' || (typeof v === 'string' && v.trim()) ? Number(v) : NaN;
  return Number.isFinite(n) && n >= 0 ? String(Math.round(n * 100) / 100) : '';
};
const parts = (v) => str(v).split(',').map((x) => x.trim()).filter(Boolean);

// Tags like "en:sesame-seeds" -> "Sesame seeds".
const tags = (v) => [...new Set((Array.isArray(v) ? v : []).slice(0, 40).map((t) => {
  const w = str(t).replace(/^[a-z]{2,3}:/, '').replace(/[-_]+/g, ' ').trim();
  return w ? w[0].toUpperCase() + w.slice(1) : '';
}).filter(Boolean))].join(', ');

async function openFacts(get, code, g14) {
  const r = await get(`https://world.openfoodfacts.org/api/v2/product/${code}.json?product_type=all&fields=${FIELDS}`, Object.keys(DATABASES));
  const body = obj(r.json);
  if (r.status === 429) return { status: 'limit', retryMs: 60000 }; // their limit is per minute
  if (r.status === 404 || body.status === 0) return { status: 'not_found' };
  if (r.status !== 200 || !body.product) return httpError(r);
  const p = obj(body.product);
  if (gtin14(body.code ?? p.code) !== g14) return { status: 'not_found' };
  const name = str(p.product_name_no) || str(p.product_name);
  const brand = parts(p.brands)[0] ?? '';
  if (!name && !brand) return { status: 'not_found' }; // an empty entry says nothing about the product
  const db = DATABASES[r.host];
  const n = obj(p.nutriments);
  const nutrients = NUTRIENTS.map(([key, label, unit]) => {
    const v = amount(n[`${key}_100g`]);
    return v ? [label === 'Energy' ? `Energy (${unit})` : label, `${v} ${unit}`] : null;
  }).filter(Boolean);
  const groups = [
    { name: 'Product', rows: [['Quantity', str(p.quantity)]] },
    { name: 'Ingredients', rows: [['Ingredients', str(p.ingredients_text_no) || str(p.ingredients_text)]] },
    { name: 'Allergens', rows: [['Contains', tags(p.allergens_tags)], ['May contain', tags(p.traces_tags)]] },
    { name: 'Nutrition per 100 g', rows: nutrients },
  ].map((g) => ({ name: g.name, rows: g.rows.filter((x) => x[1]) })).filter((g) => g.rows.length);
  // Pictures only from the database's own image host.
  let image = '';
  try { const u = new URL(p.image_front_url); if (u.protocol === 'https:' && u.host === r.host.replace(/^world\./, 'images.')) image = u.href; } catch { /* none */ }
  return {
    status: 'ok',
    kind: KINDS.has(p.product_type) ? p.product_type : db.kind,
    label: db.label,
    info: {
      name, brand, category: parts(p.categories).pop() ?? '', gtins: [str(body.code ?? p.code)],
      images: image ? [image] : [], specGroups: groups,
      link: `https://${r.host}/product/${code}`, attribution: `${db.label} (ODbL)`,
    },
  };
}

const SOURCES = [
  { id: 'openfacts', label: 'Open Facts', run: openFacts },
  { id: 'upcitemdb', label: 'UPCitemdb', run: upcitemdb },
];

export function createExtraSources({ fetchImpl = fetch, log = () => {}, timeoutMs = TIMEOUT_MS } = {}) {
  return SOURCES.map(({ id, label, run }) => ({
    id, label,
    async lookup(q) {
      const g14 = gtin14(q?.g14 || q?.digits);
      if (!g14) return { status: 'not_found', skipped: true };
      // The code as typed, without the extra zero a 14-digit form adds (the databases use 13).
      let code = String(q.digits || g14).replace(/\D/g, '');
      if (code.length === 14 && code.startsWith('0')) code = code.slice(1);
      const timeout = AbortSignal.timeout(timeoutMs);
      const signal = q.signal ? AbortSignal.any([q.signal, timeout]) : timeout;
      try {
        return await run((url, hosts) => getJson(fetchImpl, url, signal, hosts), code, g14);
      } catch (e) {
        if (q.signal?.aborted) return { status: 'error', skipped: true };
        const why = timeout.aborted ? 'timeout' : e instanceof SourceError ? e.message : 'could not connect';
        log(`info source=${id} failed: ${cleanText(why, 60)}`);
        return failed(why);
      }
    },
  }));
}
