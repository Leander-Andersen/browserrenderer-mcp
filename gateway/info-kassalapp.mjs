// Kassalapp (https://kassal.app/api): Norwegian grocery prices, ingredients, allergens and nutrition.
// Their free plan is for non-commercial use: 60 calls a minute and 10 000 a month.
// deps: { cfg: { token }, fetchImpl?, log?, timeoutMs?, maxBytes?, now? }
//   lookup(q)  a source as in info.mjs; an 'ok' answer also has prices: [Price]
//   search({ text, page, signal }) -> { status, items?: [Item], more? }
//        one upstream page of up to 100 rows, ranked (see rank); more = there is a next upstream page
// Price: { store, code, price, unitPrice, date, url, old }   price and unitPrice in NOK or null, date 'YYYY-MM-DD' or '',
//        old = the date is more than 30 days ago or missing (their answers keep prices that are years old).
//        Order: current prices cheapest first, then old ones newest first, then rows without a price.
// Item:  { code, name, brand, category, price, unitPrice, store, date, old }   date and old as in Price, from the newest
//        entry of the price history
// The token only ever travels in the Authorization header: never in a url, a log line or an answer.
import { cleanText, gtin14 } from './retail-page.mjs';
import { checkGtin } from './retail.mjs';
import { plainText } from './info-icecat.mjs';
import { MAX_BYTES, TIMEOUT_MS, USER_AGENT } from './info-sources.mjs';

export const BASE = 'https://kassal.app/api/v1';
export const SEARCH_SIZE = 100;
export const OLD_AFTER_DAYS = 30;
const HOUR_MS = 3600000;
const DAY_MS = 24 * HOUR_MS;
const QUOTA_PAUSE_MS = 12 * HOUR_MS;
const MAX_REDIRECTS = 2;

class SourceError extends Error {}

async function readCapped(res, max) {
  if (Number(res.headers.get('content-length')) > max) {
    res.body?.cancel().catch(() => {});
    throw new SourceError('answer too large');
  }
  const chunks = [];
  let n = 0;
  for await (const chunk of res.body ?? []) {
    n += chunk.length;
    if (n > max) throw new SourceError('answer too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

// -> { status, headers, json }. Redirects are followed by hand and only on the same host, because the token goes with them.
async function getJson(fetchImpl, url, { token, signal, maxBytes }) {
  const host = new URL(url).host;
  let next = url;
  for (let i = 0; i <= MAX_REDIRECTS; i++) {
    const res = await fetchImpl(next, {
      redirect: 'manual', signal,
      headers: { accept: 'application/json', 'user-agent': USER_AGENT, authorization: `Bearer ${token}` },
    });
    if (res.status >= 300 && res.status < 400) {
      res.body?.cancel().catch(() => {});
      let to;
      try { to = new URL(res.headers.get('location'), next); } catch { throw new SourceError('bad redirect'); }
      if (to.protocol !== 'https:' || to.host !== host || to.username || to.password) throw new SourceError('redirect to another site');
      next = to.href;
      continue;
    }
    const text = await readCapped(res, maxBytes);
    let json = null;
    try { json = JSON.parse(text); } catch { /* reported by the caller */ }
    return { status: res.status, headers: res.headers, json };
  }
  throw new SourceError('too many redirects');
}

const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const arr = (v) => (Array.isArray(v) ? v : []);
// Their description files store and current_price as a list in one place and as one object in another.
const one = (v) => obj(Array.isArray(v) ? v[0] : v);
const text = (v, n) => cleanText(typeof v === 'string' ? v : '', n);
const money = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null);
const dateOf = (v) => (typeof v === 'string' && /^\d{4}-\d\d-\d\d/.test(v) && !Number.isNaN(Date.parse(v.slice(0, 10))) ? v.slice(0, 10) : '');
const https = (v) => {
  try { const u = new URL(v); return u.protocol === 'https:' && !u.username && !u.password ? u.href : ''; } catch { return ''; }
};
const brandOf = (p) => text(p.brand, 80) || text(p.vendor, 80);
const categoryOf = (p) => text(arr(p.category).map(obj).sort((a, b) => (Number(b.depth) || 0) - (Number(a.depth) || 0))[0]?.name, 120);

// How long to stay away after a 429; nothing = the meter's own rule.
function retryAfter(r, now) {
  const body = obj(r.json);
  const monthly = [body.code, obj(body.error).code, body.error].includes('monthly_quota_exceeded') || r.headers.get('x-quota-remaining') === '0';
  if (monthly) {
    const wait = Date.parse(r.headers.get('x-quota-reset') ?? '') - now;
    return wait > 0 && wait <= 32 * DAY_MS ? wait : QUOTA_PAUSE_MS;
  }
  const s = Number(r.headers.get('retry-after'));
  return s > 0 ? Math.min(Math.ceil(s) * 1000, HOUR_MS) : 0;
}

// Everything but a 200 (and a lookup's 404) means the same for both calls.
function failure(r, now) {
  if (r.status === 401) return { status: 'error', error: 'key refused' };
  if (r.status === 429) {
    const retryMs = retryAfter(r, now);
    return { status: 'limit', ...(retryMs ? { retryMs } : {}) };
  }
  return { status: 'error', error: r.status === 200 ? 'bad answer' : `HTTP ${r.status}` };
}

const isOld = (date, now) => !date || Math.floor(now / DAY_MS) - Date.parse(date) / DAY_MS > OLD_AFTER_DAYS;

function priceRow(p, now) {
  const store = one(p.store);
  const code = text(store.code, 40);
  if (!code) return null;
  const cur = one(p.current_price);
  const price = money(cur.price);
  const date = price === null ? '' : dateOf(cur.date);
  return {
    store: text(store.name, 80) || code, code, price, unitPrice: price === null ? null : money(cur.unit_price), date,
    url: https(p.url) || https(store.url), old: isOld(date, now),
  };
}

// One row per store: a priced row beats an unpriced one, then the newest date wins.
function priceList(products, now) {
  const byStore = new Map();
  for (const row of products.map((p) => priceRow(p, now)).filter(Boolean)) {
    const have = byStore.get(row.code);
    if (!have || (have.price === null && row.price !== null) || (row.price !== null && row.date > have.date)) byStore.set(row.code, row);
  }
  const rank = (r) => (r.price === null ? 2 : r.old ? 1 : 0);
  return [...byStore.values()].sort((a, b) => rank(a) - rank(b)
    || (rank(a) === 0 ? a.price - b.price : 0)
    || (rank(a) === 1 ? b.date.localeCompare(a.date) || a.price - b.price : 0)
    || a.store.localeCompare(b.store));
}

function productInfo(data, products, g14) {
  // Names and texts differ between stores; the most recently priced row is asked first.
  const newest = [...products].sort((a, b) => dateOf(one(b.current_price).date).localeCompare(dateOf(one(a.current_price).date)));
  const first = (get) => newest.map(get).find(Boolean) ?? '';
  const medicine = products.some((p) => p.is_medicine === true);
  const allergens = arr(data.allergens).map(obj);
  const having = (what) => allergens.filter((a) => a.contains === what).map((a) => text(a.display_name, 80)).filter(Boolean).join(', ');
  const nutrition = arr(data.nutrition).map(obj)
    .filter((n) => typeof n.amount === 'number' && Number.isFinite(n.amount))
    .map((n) => [text(n.display_name, 120), `${n.amount} ${text(n.unit, 20)}`.trim()])
    .filter((x) => x[0]);
  const ingredients = first((p) => plainText(p.ingredients ?? '', 2000));
  const groups = [
    { name: 'Ingredients', rows: ingredients ? [['Ingredients', ingredients]] : [] },
    { name: 'Allergens', rows: [['Contains', having('YES')], ['May contain', having('CAN_CONTAIN_TRACES')]].filter((x) => x[1]) },
    // Not "per 100 g": their documentation does not say what the amounts are for.
    { name: 'Nutrition', rows: nutrition },
  ].filter((g) => g.rows.length);
  return {
    name: first((p) => text(p.name, 200)), brand: first((p) => text(p.brand, 80)) || first((p) => text(p.vendor, 80)), mpn: '',
    category: first(categoryOf), description: medicine ? '' : first((p) => plainText(p.description ?? '', 2000)),
    gtins: [text(data.ean, 20) || g14], specGroups: groups,
    link: first((p) => https(obj(p.kassalapp).url)) || first((p) => https(p.url) || https(one(p.store).url)),
    attribution: 'Kassalapp',
    // No pictures: their FAQ says they do not own the rights to them.
  };
}

function item(p, now) {
  const g = checkGtin(typeof p.ean === 'string' ? p.ean : '');
  const name = text(p.name, 200);
  if (g.error || !name) return null;
  const cur = p.current_price;
  const price = money(typeof cur === 'number' ? cur : one(cur).price);
  // The search answer has no date on the price itself; their history does, in no order we rely on.
  const date = price === null ? '' : arr(p.price_history).reduce((max, h) => { const d = dateOf(obj(h).date); return d > max ? d : max; }, '');
  return {
    code: g.digits.length === 8 ? g.digits : g.search, name, brand: brandOf(p), category: categoryOf(p),
    price, unitPrice: price === null ? null : money(p.current_unit_price ?? one(cur).unit_price),
    store: text(one(p.store).name, 80), date, old: isOld(date, now),
  };
}

const lower = (s) => s.normalize('NFC').toLowerCase();
const wordsOf = (s) => lower(s).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
// How one search word is found in a name, best first. Norwegian compounds put the kind of thing last
// ("lettmelk" is milk, "melkesjokolade" is chocolate), so an ending beats a beginning.
const MATCHES = [(n, w) => n === w, (n, w) => n.endsWith(w), (n, w) => n.startsWith(w), (n, w) => n.includes(w)];
const matchLevel = (names, word) => { const i = MATCHES.findIndex((m) => names.some((n) => m(n, word))); return i < 0 ? MATCHES.length : i; };

// Their hits come in no useful order. Current prices first, then old, then none; then the name match (the worst
// word decides); then names that begin with the first word; ties keep their order.
function rank(items, searched) {
  const words = wordsOf(searched);
  const key = (i) => {
    const names = wordsOf(i.name);
    return [
      i.price === null ? 2 : i.old ? 1 : 0,
      Math.max(0, ...words.map((w) => matchLevel(names, w))),
      words.length && lower(i.name).startsWith(words[0]) ? 0 : 1,
    ];
  };
  return items.map((i) => ({ i, k: key(i) })).sort((a, b) => a.k[0] - b.k[0] || a.k[1] - b.k[1] || a.k[2] - b.k[2]).map((x) => x.i);
}

export function createKassalapp({ cfg = {}, fetchImpl = fetch, log = () => {}, timeoutMs = TIMEOUT_MS, maxBytes = MAX_BYTES, now = Date.now } = {}) {
  const token = cfg.token || '';

  async function call(path, caller, read) {
    const timeout = AbortSignal.timeout(timeoutMs);
    const signal = caller ? AbortSignal.any([caller, timeout]) : timeout;
    try {
      signal.throwIfAborted();
      return read(await getJson(fetchImpl, `${BASE}${path}`, { token, signal, maxBytes }));
    } catch (e) {
      if (caller?.aborted) return { status: 'error', skipped: true };
      const why = timeout.aborted ? 'timeout' : e instanceof SourceError ? e.message : 'could not connect';
      log(`info source=kassalapp failed: ${why}`);
      return { status: 'error', error: why };
    }
  }

  return {
    id: 'kassalapp', label: 'Kassalapp', ready: Boolean(token),

    async lookup(q) {
      if (!token) return { status: 'setup' };
      const g14 = gtin14(q?.g14 || q?.digits);
      if (!g14) return { status: 'not_found', skipped: true };
      // An EAN-8 goes as its 8 digits, everything else in the 13-digit form (a UPC-A keeps its leading zero).
      const code = String(q.digits).length === 8 ? String(q.digits) : g14.replace(/^0/, '');
      return call(`/products/ean/${encodeURIComponent(code)}`, q.signal, (r) => {
        if (r.status === 404) return { status: 'not_found' };
        const data = obj(obj(r.json).data);
        if (r.status !== 200 || !Array.isArray(data.products)) return failure(r, now());
        const products = data.products.map(obj);
        if (gtin14(data.ean) !== g14 || !products.length) return { status: 'not_found' };
        const info = productInfo(data, products, g14);
        if (!info.name) return { status: 'not_found' };
        return { status: 'ok', info, prices: priceList(products, now()) };
      });
    },

    async search({ text: words, page = 1, signal } = {}) {
      if (!token) return { status: 'setup' };
      const query = new URLSearchParams({ search: words, sort: 'date_desc', size: String(SEARCH_SIZE), page: String(page), unique: '1', exclude_without_ean: '1' });
      return call(`/products?${query}`, signal, (r) => {
        const body = obj(r.json);
        if (r.status !== 200 || !Array.isArray(body.data)) return failure(r, now());
        const items = new Map();
        for (const i of body.data.map((p) => item(obj(p), now())).filter(Boolean)) {
          const key = gtin14(i.code);
          if (!items.has(key)) items.set(key, i);
        }
        return { status: 'ok', items: rank([...items.values()], words), more: Boolean(obj(body.links).next) };
      });
    },
  };
}
