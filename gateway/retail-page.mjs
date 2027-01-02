// Fixed code for the retail tools, executed by upstream browser_run_code_unsafe.
//
// buildRetailCode() assembles ONE async function (page) => {...} out of the top-level functions of this
// file (embedded with Function.prototype.toString) plus the validated parameters, embedded only through
// JSON.stringify. Every function below must therefore be self-contained: it may reference only its own
// locals and the other embedded functions, never imports or module constants.
//
// The code collects RAW, trimmed bits of what the shops serve to an anonymous visitor (JSON-LD, a few
// selector texts, same-origin API JSON). Normalising and formatting happen gateway-side (retail.mjs).

// Strip control/invisible characters, collapse whitespace, cap the length.
export function cleanText(s, max) {
  let t = '';
  if (typeof s === 'string') t = s;
  else if (typeof s === 'number' || typeof s === 'boolean') t = String(s);
  t = t.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, ' ')
    .replace(/\s+/g, ' ').trim();
  return t.length > max ? t.slice(0, Math.max(0, max - 1)).trimEnd() + '…' : t;
}

// "3 790,00 kr" / "Førpris: 23 990,-" / "3790.00" -> 3790 (or null)
export function parseMoney(s) {
  if (typeof s === 'number') return Number.isFinite(s) && s >= 0 ? s : null;
  if (typeof s !== 'string') return null;
  const m = /(\d[\d  .]*)(?:,(\d{1,2}))?/.exec(s.replace(/ /g, ' '));
  if (!m) return null;
  let int = m[1].replace(/[ .]/g, '');
  let frac = m[2];
  if (!frac && /^\d+\.\d{1,2}$/.test(s.trim())) { [int, frac] = s.trim().split('.'); }
  const n = Number(frac ? `${int}.${frac}` : int);
  return Number.isFinite(n) ? n : null;
}

// Any GTIN-8/12/13/14 (digits, or anything holding 8-14 digits) -> 14 digits left-padded with zeros, else ''.
// Shops store the same code with different lengths, so codes are only ever compared in this form.
export function gtin14(s) {
  const d = typeof s === 'string' || typeof s === 'number' ? String(s).replace(/\D/g, '') : '';
  return d.length >= 8 && d.length <= 14 ? d.padStart(14, '0') : '';
}

// JSON-LD script texts -> trimmed schema.org Product objects (@graph, arrays and ItemList entries are walked).
export function trimLd(texts, max, decodeGtin) {
  const cap = typeof max === 'number' && max > 0 ? Math.min(max, 80) : 12;
  const out = [];
  const slim = (n) => {
    const b = n.brand && typeof n.brand === 'object' ? n.brand.name : n.brand;
    let gtin = '';
    for (const k of ['gtin13', 'gtin', 'gtin14', 'gtin12', 'gtin8']) {
      const v = decodeGtin ? decodeGtin(n[k]) : cleanText(n[k], 20).replace(/\D/g, '');
      if (v.length >= 8 && v.length <= 14) { gtin = v; break; }
    }
    const rawOffers = Array.isArray(n.offers) ? n.offers : (n.offers && typeof n.offers === 'object' ? [n.offers] : []);
    const offers = rawOffers.slice(0, 6).filter((o) => o && typeof o === 'object').map((o) => {
      const c = o.eligibleCustomerType;
      const cust = c && typeof c === 'object' ? c['@id'] || c['@type'] : c;
      return {
        name: cleanText(o.name, 60), price: cleanText(o.price, 24), cur: cleanText(o.priceCurrency, 8),
        avail: cleanText(o.availability, 80), cust: cleanText(cust, 80), url: cleanText(o.url, 400),
      };
    });
    const rawProps = Array.isArray(n.additionalProperty) ? n.additionalProperty : (n.additionalProperty ? [n.additionalProperty] : []);
    const props = [];
    for (const p of rawProps) {
      if (!p || typeof p !== 'object' || !p.name) continue;
      props.push([cleanText(p.name, 120), cleanText(p.value, 200)]);
      if (props.length >= 80) break;
    }
    return {
      name: cleanText(n.name, 200), sku: cleanText(n.sku, 40), mpn: cleanText(n.mpn, 80), gtin,
      brand: cleanText(b, 80), description: cleanText(n.description, 700), url: cleanText(n.url, 400), offers, props,
    };
  };
  const walk = (n, depth) => {
    if (!n || typeof n !== 'object' || depth > 5 || out.length >= cap) return;
    if (Array.isArray(n)) { for (const x of n) walk(x, depth + 1); return; }
    if (n['@graph']) walk(n['@graph'], depth + 1);
    const t = n['@type'];
    if ((Array.isArray(t) ? t : [t]).includes('Product')) out.push(slim(n));
    else if (n.itemListElement) walk(n.itemListElement, depth + 1);
    else if (n.item) walk(n.item, depth + 1);
  };
  for (const text of Array.isArray(texts) ? texts : []) {
    if (typeof text !== 'string' || text.length > 400000) continue;
    let j;
    try { j = JSON.parse(text); } catch (e) { continue; }
    walk(j, 0);
  }
  return out;
}

// Raw JSON-LD script texts out of an HTML string (for responses fetched without rendering).
export function ldFromHtml(html) {
  const out = [];
  if (typeof html !== 'string') return out;
  const re = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html)) && out.length < 8) out.push(m[1]);
  return out;
}

// One tRPC product.getDynamicProductData payload (elkjop.no) -> the few fields we use.
export function trimElkDyn(d) {
  if (!d || typeof d !== 'object') return null;
  const c = d.classifications || {};
  const pr = d.price || {};
  const av = d.availability || {};
  const se = d.sellability || {};
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const pair = (a) => (Array.isArray(a) ? [num(a[0]), num(a[1])] : null);
  const outlet = c.isOutletProduct === true || /^10\d{14}$/.test(cleanText(c.gtin, 20));
  const th = av.stockThreshold && typeof av.stockThreshold === 'object' ? av.stockThreshold : null;
  const os = se.onlineStock && typeof se.onlineStock === 'object' ? se.onlineStock : null;
  return {
    sku: cleanText(d.sku, 40),
    title: cleanText(d.content && d.content.title, 200),
    desc: cleanText(d.content && d.content.description, 700),
    gtin: elkEan(c.gtin),
    ...(outlet ? { outlet: {
      parent: cleanText(d.relationships?.parentArticle?.sku, 20),
      inStore: typeof se.isBuyableInStore === 'boolean' ? se.isBuyableInStore : null,
    } } : {}),
    mpn: cleanText(c.manufacturerPartNumber, 80),
    brand: cleanText(d.brand && d.brand.name, 80),
    price: {
      current: pair(pr.current), original: pair(pr.original),
      club: pr.isClubPrice === true, discounted: pr.isDiscounted === true, note: cleanText(pr.disclaimer, 200),
    },
    stores: num(av.availableStoreStockCount),
    storesDisplay: th ? cleanText(th.display, 20) : '',
    storeIn: th ? th.inStock === true : null,
    online: os ? { inStock: os.inStock === true, level: cleanText(os.level, 20) } : null,
    buyable: typeof se.isBuyableOnline === 'boolean' ? se.isBuyableOnline : null,
  };
}

// One /api/v2/products item (power.no) -> the few fields we use.
export function trimPower(p) {
  if (!p || typeof p !== 'object') return null;
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  return {
    id: cleanText(p.productId, 12),
    title: cleanText(p.title, 200),
    brand: cleanText(p.manufacturerName, 80),
    mpn: cleanText(p.productManufactorIdentity, 80),
    art: cleanText(p.elguideId, 40),
    desc: cleanText(p.shortDescription, 600),
    sales: cleanText(String(p.salesArguments || '').split('\n').map((x) => x.trim()).filter(Boolean).join(' | '), 260),
    url: cleanText(p.url, 400),
    price: num(p.price),
    previous: num(p.previousPrice),
    previousNote: cleanText(p.previousPriceDisclaimer, 200),
    club: p.clubCampaignActive === true,
    stock: num(p.stockCount),
    storesStock: num(p.storesStockCount),
    stockStatus: num(p.webStockStatus),
    stockText: cleanText(p.webStockTextShort || p.webStockText, 80),
    canAdd: typeof p.canAddToCart === 'boolean' ? p.canAddToCart : null,
    // Only on an outlet copy (productlists o=true): the copy's own id, page, reason, store and the new product's price.
    ...(p.outletId !== undefined && p.outletId !== null ? {
      oid: cleanText(p.outletId, 12), ourl: cleanText(p.outletUrl, 400), oreason: cleanText(p.outletReason, 80),
      ostore: cleanText(p.outletStoreShort, 80), osid: cleanText(p.outletStoreId, 8), onormal: num(p.outletProductNormalPrice),
    } : {}),
  };
}

// One /api/v2/products/<id>/outlet element (power.no, one copy of a product) -> the few fields we use, or null.
export function trimPowerOutlet(o) {
  if (!o || typeof o !== 'object' || o.outletId === undefined || o.outletId === null) return null;
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const st = o.store && typeof o.store === 'object' ? o.store : {};
  const op = o.outletProduct && typeof o.outletProduct === 'object' ? o.outletProduct : {};
  return {
    oid: cleanText(o.outletId, 12), price: num(o.salesPrice), qty: num(o.quantity),
    reason: cleanText(o.otherReason || op.outletReason, 80), store: cleanText(st.name, 80), sid: cleanText(st.storeId, 8),
    url: cleanText(op.outletUrl, 400), normal: num(op.outletProductNormalPrice),
  };
}

// Documents and the main picture of one /api/v2/products or productlists item (power.no): the EU product sheet and
// the manuals, as paths on the shop's media host. Only collected in full mode; -> { docs, image }.
export function trimPowerDocs(p) {
  const docs = [];
  if (!p || typeof p !== 'object') return { docs, image: '' };
  const fiche = cleanText(p.productFicheFileName, 300);
  if (fiche) docs.push({ fiche: true, path: fiche });
  for (const m of Array.isArray(p.productManuals) ? p.productManuals.slice(0, 30) : []) {
    if (!m || typeof m !== 'object') continue;
    const path = cleanText(m.filepath, 300);
    if (path) docs.push({ path, title: cleanText(m.title, 120), kind: typeof m.manualType === 'number' ? m.manualType : 0, lang: cleanText(m.languageDisplayName, 20) });
  }
  const img = p.productImage && typeof p.productImage === 'object' ? p.productImage : {};
  const jpgs = (Array.isArray(img.variants) ? img.variants : []).filter((v) => v && /\.(jpe?g|png|webp)$/i.test(v.filename || ''));
  const pick = jpgs.find((v) => v.width === 600 && /\.jpe?g$/i.test(v.filename)) || jpgs[0];
  const image = pick && img.basePath ? cleanText(img.basePath + '/' + pick.filename, 400) : '';
  return { docs, image };
}

// Elkjøp outlet records carry a 16 character GTIN: "10" + the grade digit + the EAN-13 of the new product.
// Only unwrap an exact match with a valid GS1 check digit. Never truncate an unknown identifier.
export function elkEan(s) {
  const raw = cleanText(s, 20);
  if (/^10\d{14}$/.test(raw)) {
    const ean = raw.slice(3);
    let sum = 0;
    for (let i = 0; i < ean.length; i++) sum += Number(ean[i]) * (i % 2 ? 3 : 1);
    return sum && sum % 10 === 0 ? ean : '';
  }
  const d = raw.replace(/[ -]/g, '');
  return /^\d+$/.test(d) && [8, 12, 13, 14].includes(d.length) ? d : '';
}

// komplett.no /md/product/{id}: stock line and the Spesifikasjoner list.
export function parseKomplettMd(text) {
  const out = { stock: '', specs: [] };
  if (typeof text !== 'string') return out;
  const t = text.slice(0, 80000).replace(/\r\n?/g, '\n');
  const fm = /^---\n([\s\S]*?)\n---/.exec(t);
  if (fm) {
    const m = /^stock:\s*"?(.*?)"?\s*$/m.exec(fm[1]);
    if (m) out.stock = cleanText(m[1], 80);
  }
  const i = t.indexOf('## Spesifikasjoner');
  if (i >= 0) {
    const rest = t.slice(i + '## Spesifikasjoner'.length);
    const end = rest.search(/\n## /);
    for (const line of (end >= 0 ? rest.slice(0, end) : rest).split('\n')) {
      const m = /^- ([^:]{1,120}):\s*(.+)$/.exec(line);
      if (!m) continue;
      out.specs.push([cleanText(m[1], 120), cleanText(m[2], 200)]);
      if (out.specs.length >= 90) break;
    }
  }
  return out;
}

// prisjakt.no: search-page JSON-LD (ItemList of Products) and product-page JSON-LD (ProductGroup with
// per-variant AggregateOffer). Returns { name, url, searchPrice } from the search and, with the product
// texts, { lowPrice, offerCount } of the variant that the search pointed at (else the cheapest variant).
export function parsePrisjakt(searchTexts, productTexts) {
  const nodes = (texts) => {
    const acc = [];
    const walk = (n, d) => {
      if (!n || typeof n !== 'object' || d > 6 || acc.length > 400) return;
      if (Array.isArray(n)) { for (const x of n) walk(x, d + 1); return; }
      acc.push(n);
      for (const k of ['itemListElement', 'item', 'hasVariant', '@graph']) if (n[k]) walk(n[k], d + 1);
    };
    for (const t of Array.isArray(texts) ? texts : []) {
      if (typeof t !== 'string' || t.length > 600000) continue;
      try { walk(JSON.parse(t), 0); } catch (e) { /* skip */ }
    }
    return acc;
  };
  const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : null; };
  const res = { name: '', url: '', searchPrice: null, lowPrice: null, offerCount: null };
  const hit = nodes(searchTexts).find((n) => n['@type'] === 'Product' && typeof n.url === 'string' && /product\.php\?p=\d+/.test(n.url));
  if (hit) {
    res.name = cleanText(hit.name, 200);
    res.url = cleanText(hit.url, 400).replace(/#.*$/, '');
    res.searchPrice = hit.offers ? num(hit.offers.price) : null;
  }
  if (productTexts) {
    const variants = nodes(productTexts).filter((n) => n['@type'] === 'Product' && n.offers && n.offers['@type'] === 'AggregateOffer');
    const want = res.url;
    let v = variants.find((n) => typeof n.url === 'string' && n.url === want);
    if (!v) {
      for (const n of variants) if (!v || num(n.offers.lowPrice) < num(v.offers.lowPrice)) v = n;
    }
    if (v) { res.lowPrice = num(v.offers.lowPrice); res.offerCount = num(v.offers.offerCount); }
  }
  return res;
}

// ---- category filters and the Elkjøp search API (pure; the shop-specific flow is in retailMain) ----

// Merge result lists of several categories at one shop: round-robin by rank (every list keeps its own order and
// none is pushed to the back); the first sighting of a key wins.
export function mergeLists(lists, keyOf) {
  const seen = new Set();
  const out = [];
  const longest = Math.max(0, ...lists.map((l) => (Array.isArray(l) ? l.length : 0)));
  for (let i = 0; i < longest; i++) {
    for (const l of lists) {
      if (!Array.isArray(l) || i >= l.length) continue;
      const k = String(keyOf(l[i]));
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(l[i]);
    }
  }
  return out;
}

// ---- brands (embedded in the page code too, so these must stay self-contained) ----

// A brand's comparison key: lower case letters and digits only, company suffixes ("LG Electronics", "Dell Inc") dropped.
export function brandKey(s) {
  let w = String(s === null || s === undefined ? '' : s).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(' ').filter(Boolean);
  const drop = ['electronics', 'international', 'inc', 'ltd', 'gmbh', 'corporation', 'corp', 'group', 'as', 'asa', 'ab', 'norge', 'norway', 'technologies', 'technology', 'co'];
  while (w.length > 1 && drop.includes(w[w.length - 1])) w = w.slice(0, -1);
  const k = w.join('');
  const alias = { hewlettpackard: 'hp', hpinc: 'hp', hewlettpackardenterprise: 'hpe', asustek: 'asus', asustekcomputer: 'asus', koninklijkephilips: 'philips', philipsnorge: 'philips' };
  return alias[k] || k;
}

// The name a brand is shown under: "LG Electronics" -> "LG", "SAMSUNG" -> "Samsung", "tcl" -> "TCL".
export function brandCanon(s) {
  const raw = String(s === null || s === undefined ? '' : s).replace(/\s+/g, ' ').trim();
  if (!raw) return '';
  const k = brandKey(raw);
  const known = { lg: 'LG', tcl: 'TCL', msi: 'MSI', hp: 'HP', hpe: 'HPE', aoc: 'AOC', jbl: 'JBL', asus: 'Asus', dell: 'Dell', benq: 'BenQ', tplink: 'TP-Link', dlink: 'D-Link', jvc: 'JVC', ge: 'GE', ibm: 'IBM', oneplus: 'OnePlus', samsung: 'Samsung', sony: 'Sony', philips: 'Philips', apple: 'Apple', microsoft: 'Microsoft', huawei: 'Huawei', xiaomi: 'Xiaomi', lenovo: 'Lenovo', acer: 'Acer', nintendo: 'Nintendo', panasonic: 'Panasonic', hisense: 'Hisense', logitech: 'Logitech', bosch: 'Bosch', siemens: 'Siemens', garmin: 'Garmin' };
  if (known[k]) return known[k];
  const words = raw.split(' ');
  // ALL CAPS longer than four letters and all lower case words are normalised; mixed case ("BenQ", "iPhone") is left alone.
  if (raw === raw.toUpperCase() && raw.length > 4 && /\p{L}/u.test(raw)) return words.map((x) => x.charAt(0).toUpperCase() + x.slice(1).toLowerCase()).join(' ');
  if (raw === raw.toLowerCase() && /\p{L}/u.test(raw)) return words.map((x) => x.charAt(0).toUpperCase() + x.slice(1)).join(' ');
  return raw;
}

// Does an item belong to one of the wanted brands (keys from brandKey)? Its brand field decides; without one the first
// one to three words of its name do ("Samsung 65" TV ..." -> Samsung, "Audio Pro A38" -> Audio Pro).
export function brandMatch(wantKeys, brand, name) {
  const keys = Array.isArray(wantKeys) ? wantKeys : [];
  if (!keys.length) return true;
  if (brand) return keys.includes(brandKey(brand));
  const w = String(name || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(' ').filter(Boolean);
  for (let n = 1; n <= 3 && n <= w.length; n++) if (keys.includes(brandKey(w.slice(0, n).join(' ')))) return true;
  return false;
}

// Facet or filter values { name: count } or [[name, count]] -> [[canonical name, count]] (merged by key, biggest first, at most max).
export function brandFacets(dict, max) {
  const list = Array.isArray(dict) ? dict : (dict && typeof dict === 'object' ? Object.entries(dict) : []);
  const by = new Map();
  for (const e of list) {
    const name = Array.isArray(e) ? e[0] : e;
    const n = Array.isArray(e) ? Number(e[1]) : 0;
    const k = brandKey(name);
    if (!k || k.length > 40 || /^\d+$/.test(k)) continue;
    const cur = by.get(k) || { name: brandCanon(name), n: 0 };
    cur.n += Number.isFinite(n) && n > 0 ? n : 0;
    by.set(k, cur);
  }
  return Array.from(by.values()).sort((a, b) => b.n - a.n || (a.name < b.name ? -1 : 1)).slice(0, max || 60).map((x) => [x.name, x.n]);
}

// elkjop.no search page filter: the category's display names, one hierarchicalCategories.lvl1[] parameter per level.
export function elkCatQuery(names) {
  return (Array.isArray(names) ? names : []).map((n) => '&3%7ChierarchicalCategories.lvl1%5B%5D=' + encodeURIComponent(String(n))).join('');
}

// The same filter the way the site's own search page sends it to Algolia: one facetFilter on level N holding "a > b > c".
export function elkFacetFilter(names) {
  const n = Array.isArray(names) ? names.map(String) : [];
  return n.length ? 'hierarchicalCategories.lvl' + n.length + ':' + n.join(' > ') : '';
}

// The Algolia multi-query body for one commerce results page, as www.elkjop.no's search page builds it
// (page is 0-based; hitsPerPage 48).
export function algoliaBody(index, q, page, hitsPerPage, cats, outlet, brands, noRules) {
  // cats: null, or a list of category name paths (one facet filter each, ORed inside the one inner array)
  // outlet: true = only the outlet records (their own inner array, so it is ANDed with the categories)
  // brands: null, or brand names (ORed in their own inner array); a second request without them and without hits then
  // reads the brand facet of the unfiltered result (the filtered facet only lists the chosen brands)
  // noRules: true = the shop's query rules (a redirect to a category page, e.g. for "tv") are not applied
  const ffs = (Array.isArray(cats) ? cats : []).map(elkFacetFilter).filter(Boolean);
  const bfs = (Array.isArray(brands) ? brands : []).map((b) => 'brand:' + b);
  const mk = (withBrands, hits, facets) => {
    const r = { indexName: index, analyticsTags: ['search-page', 'external'], clickAnalytics: false };
    const all = [];
    if (outlet === true) all.push(['hierarchicalCategories.lvl1:Outlet']);
    if (ffs.length) all.push(ffs);
    if (withBrands && bfs.length) all.push(bfs);
    if (all.length) r.facetFilters = all;
    if (noRules === true) r.enableRules = false;
    Object.assign(r, { facets, highlightPostTag: '__/ais-highlight__', highlightPreTag: '__ais-highlight__', hitsPerPage: hits, maxValuesPerFacet: 1000, page: withBrands ? page : 0, query: q, ruleContexts: ['desktop'] });
    return r;
  };
  const reqs = [mk(true, hitsPerPage, ['*'])];
  if (bfs.length) reqs.push(mk(false, 0, ['brand']));
  return { requests: reqs };
}

// The signed search key is base64 of "<hash>restrictIndices=...&validUntil=<epoch seconds>": -> seconds, or 0.
export function keyUntil(key) {
  try {
    const m = /validUntil=(\d{9,12})/.exec(atob(String(key)));
    return m ? Number(m[1]) : 0;
  } catch (e) { return 0; }
}

// Algolia multi-query response (or the trimmed copy elkAlgolia returns) -> { total, page, pages, hits: [{ id, url, gtin }] },
// or null when the shape is not what we expect (the caller then falls back to the page).
export function parseAlgolia(j) {
  const r = j && Array.isArray(j.results) ? j.results[0] : null;
  if (!r || typeof r !== 'object' || !Array.isArray(r.hits)) return null;
  const n = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const total = n(r.nbHits);
  if (total === null) return null;
  const hits = [];
  let skipped = 0;
  for (const h of r.hits) {
    if (!h || typeof h !== 'object') return null;
    const id = typeof h.articleNumber === 'string' || typeof h.articleNumber === 'number' ? String(h.articleNumber) : '';
    // Article numbers are digits ("906372") or capital letters and digits ("CLI581XLPB": ink, white goods, batteries). Outlet
    // copies always have digits, so refusing letters would leave only the copies. Anything else has no product page we can read.
    if (!/^(?:\d{4,10}|(?=[A-Z0-9]*[A-Z])[A-Z0-9]{3,20})$/.test(id)) { skipped++; continue; }
    const hit = {
      id, url: typeof h.productUrl === 'string' ? h.productUrl.slice(0, 400) : '',
      gtin: elkEan(h.GTIN),
    };
    if (typeof h.sp === 'string' && h.sp) hit.sp = h.sp.slice(0, 260);
    if (typeof h.bn === 'string' && h.bn) hit.bn = h.bn.slice(0, 80);
    // An outlet record (b = its grade) or the new product's cheapest outlet copy (cb); see elkAlgolia for the short names.
    if (h.b && typeof h.b === 'object' && typeof h.alt === 'string') {
      hit.ob = {
        t: typeof h.t === 'string' ? h.t.slice(0, 200) : '', br: typeof h.br === 'string' ? h.br.slice(0, 80) : '', mp: typeof h.mp === 'string' ? h.mp.slice(0, 80) : '',
        ean: hit.gtin, pa: n(h.pa), alt: h.alt.slice(0, 30), g: typeof h.b.g === 'string' ? h.b.g.slice(0, 8) : '', gt: typeof h.b.t === 'string' ? h.b.t.slice(0, 120) : '', ap: n(h.b.a),
        sw: Array.isArray(h.sw) ? h.sw.filter((x) => typeof x === 'string' && /^\d{1,8}$/.test(x)).slice(0, 30) : [],
        onl: typeof h.onl === 'boolean' ? h.onl : null, ins: typeof h.ins === 'boolean' ? h.ins : null,
      };
    } else if (h.cb && typeof h.cb === 'object' && n(h.cb.p) !== null) {
      hit.cb = { id: typeof h.cb.a === 'string' || typeof h.cb.a === 'number' ? String(h.cb.a).slice(0, 12) : '', p: n(h.cb.p) };
    }
    hits.push(hit);
  }
  if (!hits.length && skipped) return null; // nothing readable: the shape changed, let the page do it
  // An Algolia redirect rule (the shop's own page would jump to a category page, e.g. for "tv") is reported as such.
  const rd = r.renderingContent && r.renderingContent.redirect && typeof r.renderingContent.redirect.url === 'string' ? r.renderingContent.redirect.url.slice(0, 200) : '';
  const bf = r.fb && typeof r.fb === 'object' ? r.fb : null; // brand facet { name: count } (elkAlgolia)
  return { total, page: n(r.page), pages: n(r.nbPages), redirect: rd, hits, ...(bf ? { brands: bf } : {}) };
}

// A model code with a distribution / region suffix ("OLED48B6ELC.AEU", "OLED48B68LA.AEUD", "55OLED809/12") -> the same query
// with the suffix cut off, or '' when no word of the query has one. Only a word that has digits AND letters before the
// suffix counts as a model code, so plain text ("kaffe.no", "tv 4k", "ps5") is never rewritten.
export function modelBase(value) {
  if (typeof value !== 'string') return '';
  let changed = false;
  const out = value.trim().split(/\s+/).map((w) => {
    const m = /^(.*\d.*)(\.[A-Za-z]{2,5}|\/\d{2})$/.exec(w);
    if (!m || m[1].length < 4 || !/[A-Za-z]/.test(m[1]) || (m[2][0] === '.' && m[2] !== m[2].toUpperCase())) return w;
    changed = true;
    return m[1];
  }).join(' ');
  return changed ? out : '';
}

// category page URLs of the other shops
// Sort parameters the shops' own sort menus use (observed on the sites): komplett &sort=PriceAsc|PriceDesc, proshop &o=1028|2052,
// power s=1|2 (5 = the normal order), elkjop &sortby=price-asc|price-desc (page) or the Algolia replica index _price-asc|_price-desc.
// sort: 'price_asc' | 'price_desc' | undefined (the shop's own order).
export function komplettCatUrl(base, path, q, pages, sort, brands) {
  if (typeof path !== 'string' || !/^\/category\/\d+(\/[A-Za-z0-9._~%-]+)+$/.test(path)) return '';
  return base + path + '?q=' + encodeURIComponent(q) + (sort === 'price_asc' ? '&sort=PriceAsc' : sort === 'price_desc' ? '&sort=PriceDesc' : '') + komplettBrandQ(brands) + (pages > 1 ? '&page=' + pages : '');
}
// komplett.no takes the chosen manufacturers as one comma separated produsent= parameter (case does not matter).
export function komplettBrandQ(brands) {
  const b = (Array.isArray(brands) ? brands : []).filter((x) => typeof x === 'string' && x);
  return b.length ? '&produsent=' + encodeURIComponent(b.join(',')) : '';
}
export function proshopUrl(base, q, catid, n, sort, brand) {
  return base + '/?s=' + encodeURIComponent(q) + (catid ? '&catid=' + encodeURIComponent(catid) : '') + (brand ? '&b=' + encodeURIComponent(String(brand).toLowerCase().replace(/\s+/g, '-')) : '') + (sort === 'price_asc' ? '&o=1028' : sort === 'price_desc' ? '&o=2052' : '') + (n > 1 ? '&pn=' + n : '');
}
export function powerUrl(base, q, catId, size, from, sort, outlet, brands) {
  return base + '/api/v2/productlists?size=' + size + '&q=' + encodeURIComponent(q) + (catId ? '&cat=' + encodeURIComponent(catId) : '') + '&s=' + (sort === 'price_asc' ? 1 : sort === 'price_desc' ? 2 : 5) + '&from=' + from + '&o=' + (outlet === true ? 'true' : 'false') + '&cd=false' + powerBrandQ(brands);
}
// power.no filter syntax (from the site's own script): attribute>>filterType<>value<>value; brands are filterType 1, case does not matter.
export function powerBrandQ(brands) {
  const b = (Array.isArray(brands) ? brands : []).filter((x) => typeof x === 'string' && x);
  return b.length ? '&f=' + encodeURIComponent('BasicBrand>>1<>' + b.join('<>')) : '';
}
export function elkSortIndex(sort) {
  return 'commerce_b2c_OCNOELK' + (sort === 'price_asc' ? '_price-asc' : sort === 'price_desc' ? '_price-desc' : '');
}
export function elkSortParam(sort) {
  return sort === 'price_asc' ? '&sortby=price-asc' : sort === 'price_desc' ? '&sortby=price-desc' : '';
}

// Runs INSIDE the browser on a tab sitting on www.elkjop.no: the two requests the shop's own search page makes.
// A redirect answer from the shop's search ("tv" -> its TV category page) is asked again without the shop's query rules when a
// brand, outlet or category filter narrows the result anyway (the facet filters do the job the rule's category page would).
export function norulesRetry(err, brands, outletOnly, hasCategory, alreadyNoRules) {
  return !!(err && err.code === 'redirect' && !alreadyNoRules && ((brands && brands.length) || outletOnly || hasCategory));
}

// 1. GET /api/algolia/signed-api-key (same origin; skipped when a still valid key is passed in)
// 2. POST the Algolia multi-query (a.body) with that key
// Returns { s: status, key, j } with j = the first result cut down to the fields we read, or null when a request
// failed. Self-contained on purpose. a = { key: string|null, body: object }
export async function elkAlgolia(a) {
  const tmo = async (url, init, ms) => {
    const c = new AbortController();
    const tm = setTimeout(() => c.abort(), ms);
    try { return await fetch(url, { ...init, signal: c.signal }); } catch (e) { return null; } finally { clearTimeout(tm); }
  };
  let key = typeof a.key === 'string' ? a.key : '';
  if (!key) {
    const kr = await tmo('/api/algolia/signed-api-key', { credentials: 'same-origin' }, 8000);
    if (!kr || kr.status !== 200) return { s: kr ? kr.status : 0, key: '', j: null };
    let kj = null;
    try { kj = await kr.json(); } catch (e) { kj = null; }
    key = kj && typeof kj.apiKey === 'string' ? kj.apiKey : '';
    if (!/^[A-Za-z0-9+/=_-]{40,2000}$/.test(key)) return { s: 0, key: '', j: null };
  }
  const url = 'https://z0fl7r8ubh-dsn.algolia.net/1/indexes/*/queries?x-algolia-agent=' + encodeURIComponent('Algolia for JavaScript (5.56.0); Lite (5.56.0); Browser') +
    '&x-algolia-api-key=' + encodeURIComponent(key) + '&x-algolia-application-id=Z0FL7R8UBH';
  const r = await tmo(url, { method: 'POST', headers: { accept: 'application/json', 'content-type': 'text/plain' }, body: JSON.stringify(a.body), credentials: 'omit' }, 10000);
  if (!r) return null;
  if (r.status !== 200) return { s: r.status, key, j: null };
  let j = null;
  try { j = await r.json(); } catch (e) { j = null; }
  const x = j && Array.isArray(j.results) ? j.results[0] : null;
  if (!x || !Array.isArray(x.hits)) return { s: 200, key, j: null };
  // The brand facet: of the unfiltered second result when the request had one, else of the first.
  const fx = j.results[1] && j.results[1].facets && j.results[1].facets.brand ? j.results[1].facets.brand : (x.facets && x.facets.brand ? x.facets.brand : null);
  const fb = fx && typeof fx === 'object' ? Object.fromEntries(Object.entries(fx).slice(0, 400).filter((e) => typeof e[1] === 'number')) : undefined;
  // A short spec text per hit: the few product attributes the search index holds (by their numeric ids, as observed
  // on monitors, TVs and SSDs) plus the shop's bullet points. Only used to score value; empty when nothing is known.
  const spec = (h) => {
    try {
      const at = h && h.attributes && typeof h.attributes === 'object' ? h.attributes : {};
      const v = (id) => (Array.isArray(at[id]) && (typeof at[id][0] === 'string' || typeof at[id][0] === 'number') ? String(at[id][0]) : '');
      const size = v('32023') || v('31323');
      const gb = v('31396');
      const parts = [size ? size + '"' : '', v('30831') || v('30660'), v('36341') ? v('36341') + ' Hz' : (v('31067') ? v('31067') + ' Hz' : ''), v('30407') || v('34668') || v('31566'), v('30636') || v('34679'), gb ? gb + ' GB' : (v('36279') || '')];
      const bl = Array.isArray(h && h.bulletPoints) ? h.bulletPoints.filter((b) => typeof b === 'string').join('; ') : '';
      return (parts.filter(Boolean).join(' ') + (bl ? ' | ' + bl : '')).slice(0, 260);
    } catch (e) { return ''; }
  };
  // Outlet records (bItem) and the new product's cheapest outlet copy (cheapestBItem) are kept in short form.
  const slimHit = (h) => {
    const o = { articleNumber: h && h.articleNumber, productUrl: h && h.productUrl, GTIN: h && h.GTIN, sp: spec(h), bn: h && typeof h.brand === 'string' ? h.brand.slice(0, 80) : '' };
    try {
      const b = h && h.bItem && typeof h.bItem === 'object' ? h.bItem : null;
      if (b) {
        const amount = (v) => (v && typeof v === 'object' ? v.amount : v);
        Object.assign(o, {
          t: h.title, br: h.brand, mp: h.manufacturerArticleNumber, pa: amount(h.price), alt: h.altArticleNumber,
          b: { g: b.bGrade, t: b.bGradeTitle, a: b.aItemPrice }, sw: Array.isArray(h.storesWithStock) ? h.storesWithStock.map(String).slice(0, 30) : [],
          onl: h.isBuyableOnline, ins: h.isBuyableInStore,
        });
      } else if (h && h.cheapestBItem && typeof h.cheapestBItem === 'object') {
        const c = h.cheapestBItem;
        const pr = c.price && typeof c.price === 'object' ? c.price.amount : c.price;
        o.cb = { a: c.articleNumber, p: pr };
      }
    } catch (e) { /* the plain fields stay */ }
    return o;
  };
  return {
    s: 200, key,
    j: { results: [{ renderingContent: x.renderingContent && x.renderingContent.redirect && typeof x.renderingContent.redirect.url === 'string' ? { redirect: { url: x.renderingContent.redirect.url.slice(0, 200) } } : undefined, nbHits: x.nbHits, page: x.page, nbPages: x.nbPages, hitsPerPage: x.hitsPerPage, fb, hits: x.hits.slice(0, 100).map((h) => slimHit(h)) }] },
  };
}

// Runs INSIDE the browser on a tab sitting on www.elkjop.no: GET /api/stores (the shop's store list, ~230 KB) and
// reduce it to { storeId: displayName }, or null when it fails.
export async function elkStores() {
  const c = new AbortController();
  const tm = setTimeout(() => c.abort(), 8000);
  try {
    const r = await fetch('/api/stores', { credentials: 'same-origin', signal: c.signal });
    if (!r.ok) return null;
    const j = await r.json();
    const list = j && j.data && Array.isArray(j.data.stores) ? j.data.stores : null;
    if (!list) return null;
    const out = {};
    for (const s of list) {
      if (s && (typeof s.id === 'string' || typeof s.id === 'number') && typeof s.displayName === 'string') out[String(s.id)] = s.displayName.slice(0, 80);
    }
    return out;
  } catch (e) { return null; } finally { clearTimeout(tm); }
}

// Runs INSIDE the browser (via tab.evaluate) on a tab sitting on the shop's own origin: one same-origin GET of
// a public HTML document, parsed with DOMParser right there so the (up to 1 MB) HTML never crosses to Node.
// Self-contained on purpose. a = { kind, url, md?, full? }, kind:
//   ld        raw JSON-LD script texts (prisjakt search and product pages)
//   k-search  komplett.no search: the result list the page embeds as JSON
//   k-product komplett.no product: JSON-LD, before price, and the /md/product text (a.md) when asked for
//   p-search  proshop.no search: product cards (or, when the shop jumped to one product, its JSON-LD and DOM bits)
//   p-product proshop.no product: JSON-LD plus DOM bits (a.full adds the spec rows)
// Returns { s: status, u: final url, ch: challenge page seen, ... } or null when the request itself failed.
// Nothing is parsed from a challenge page or from a status other than 200.
export async function pageGet(a) {
  const get = async (url, ms) => {
    const c = new AbortController();
    const tm = setTimeout(() => c.abort(), ms);
    try {
      const r = await fetch(url, { credentials: 'same-origin', signal: c.signal });
      return { r, t: await r.text() };
    } catch (e) { return null; } finally { clearTimeout(tm); }
  };
  const mdP = a.kind === 'k-product' && a.md ? get(a.md, 10000) : null;
  const g = await get(a.url, 10000);
  if (!g) return null;
  const out = { s: g.r.status, u: g.r.url, ch: g.r.headers.get('cf-mitigated') === 'challenge' };
  if (out.s !== 200) return out;
  const doc = new DOMParser().parseFromString(g.t, 'text/html');
  const title = doc.title || '';
  if (/just a moment|attention required|access denied|security checkpoint|captcha|checking your browser/i.test(title)) { out.ch = true; return out; }
  const lds = () => Array.from(doc.querySelectorAll('script[type="application/ld+json"]'), (e) => e.textContent || '').filter((t) => t.length < 600000).slice(0, 8);
  const text = (sel, max) => { const e = doc.querySelector(sel); return e ? (e.textContent || '').trim().slice(0, max || 200) : null; };
  const proDom = () => {
    const specs = [];
    if (a.full) {
      for (const t of doc.querySelectorAll('div.specItemTitle')) {
        const v = t.nextElementSibling;
        if (v) specs.push([(t.textContent || '').trim().slice(0, 200), (v.textContent || '').trim().slice(0, 300)]);
        if (specs.length >= 90) break;
      }
    }
    return { pre: text('.site-currency-pre'), camp: text('.site-currency-campaign'), stock: text('.site-stock-label'), specs };
  };
  if (a.kind === 'ld') {
    out.ld = lds();
    out.title = title.slice(0, 200);
  } else if (a.kind === 'k-search') {
    out.k = null;
    const el = doc.querySelector('komplett-search-results');
    let j = null;
    try { j = JSON.parse((el && el.getAttribute('preloadedSearchResult')) || ''); } catch (e) { j = null; }
    if (j && Array.isArray(j.products)) {
      const num = (v) => (typeof v === 'number' && isFinite(v) ? v : null);
      const mf = Array.isArray(j.facets) ? j.facets.find((f) => f && f.facetType === 'manufacturer') : null;
      out.k = {
        total: num(j.totalNumberOfResultsMatchingQuery),
        ...(mf && Array.isArray(mf.facets) && mf.facets.length ? { brands: mf.facets.slice(0, 200).filter((f) => f && typeof f.name === 'string' && typeof f.productCount === 'number').map((f) => [f.name.slice(0, 60), f.productCount]) } : {}),
        items: j.products.filter((p) => p && typeof p === 'object').slice(0, 80).map((p) => ({
          id: p.materialNumber, mpn: p.manufacturerPartNumber, name: p.name, url: p.url, brand: p.brand, gtin: p.gtin,
          price: p.price ? num(p.price.listPriceNumber) : null, stock: p.stock ? p.stock.availabilityStatus : '',
          desc: typeof p.description === 'string' ? p.description.slice(0, 260) : '',
          tag: p.tag && typeof p.tag.text === 'string' ? p.tag.text.slice(0, 30) : '',
          was: p.price && num(p.price.discountNumber) > 0 && num(p.price.listPriceNumber) > 0 ? num(p.price.listPriceNumber) + num(p.price.discountNumber) : null,
        })),
      };
    }
  } else if (a.kind === 'k-product') {
    out.ld = lds();
    out.before = text('.product-price-before', 80);
    out.md = null;
    if (mdP) {
      const m = await mdP;
      out.md = m && m.r.ok ? m.t.slice(0, 80000) : null;
    }
  } else if (a.kind === 'p-search') {
    out.ld = lds();
    out.cards = Array.from(doc.querySelectorAll('li.site-productlist-item'), (li) => {
      const x = (sel, at) => { const e = li.querySelector(sel); return e ? (at ? e.getAttribute(at) || '' : e.textContent || '') : ''; };
      return {
        href: x('a.site-product-link', 'href'), name: x('h2'), title: x('a.show', 'title'),
        price: x('.site-currency-campaign, .site-currency-lg, .site-currency-attention'), pre: x('.site-currency-pre'), stock: x('.site-stock-text'),
        desc: x('a.site-product-link > div').trim().slice(0, 300),
        badge: Array.from(li.querySelectorAll('span.site-image-badge-default'), (e) => (e.textContent || '').trim().slice(0, 30)).join('|'),
      };
    }).slice(0, 40);
    if (out.ld.length) out.dom = proDom();
  } else if (a.kind === 'p-product') {
    out.ld = lds();
    out.dom = proDom();
  }
  return out;
}

// The program. page = the user's current tab (never navigated); every site gets its own new tab.
// P = { sites, kind: ean|id|query, value (for ean: the EAN-13/GTIN-14 search form), g14 (ean: the code as 14 digits), need: basic|detail|full, prisjakt, perSiteMs, totalMs }.
// Returns { v, ms, sites: { site: { status, ms, detail?, items?, err? } }, prisjakt? }.
export async function retailMain(page, P) {
  const t0 = Date.now();
  const ctx = page.context();
  const ENC = encodeURIComponent;
  const full = P.need === 'full';
  const basic = P.need === 'basic';
  // Candidate lists: LIST = always return candidates (never jump to one product); OFF/LIM = the window of
  // the shop's own result order to return (raw positions, so a later "more" continues where this one ended).
  const LIST = P.list === true;
  const LIM = Number.isInteger(P.limit) && P.limit > 0 ? Math.min(P.limit, 50) : 8;
  const OFF = Number.isInteger(P.offset) && P.offset > 0 ? Math.min(P.offset, 500) : 0;
  const fail = (code) => { const e = new Error(code); e.code = code; return e; };
  const hostOk = (u, host) => {
    try { const x = new URL(u); return x.protocol === 'https:' && x.hostname === host && !x.username && !x.port; } catch (e) { return false; }
  };
  const ready = async (tab, sel, ms) => {
    try { await tab.waitForSelector(sel, { state: 'attached', timeout: ms }); return true; } catch (e) { return false; }
  };
  // Race the result selector against a "nothing found" text marker: 'found' | 'empty' | 'timeout'.
  // lateSrc is a broader marker that only counts once the page finished loading and had 2 s to settle.
  const readyOrEmpty = async (tab, sel, markerSrc, ms, lateSrc) => {
    try {
      const h = await tab.waitForFunction(([s, m, late]) => {
        if (document.querySelector(s)) return 'found';
        const txt = ((document.body && document.body.innerText) || '').slice(0, 4000) + ' ' + document.title;
        if (m && new RegExp(m, 'i').test(txt)) return 'empty';
        if (!window.__rsStart) window.__rsStart = Date.now();
        if (late && document.readyState === 'complete' && Date.now() - window.__rsStart > 2000 && new RegExp(late, 'i').test(txt)) return 'empty';
        return false;
      }, [sel, markerSrc, lateSrc || ''], { timeout: ms, polling: 100 });
      return await h.jsonValue();
    } catch (e) { return 'timeout'; }
  };
  const titleOf = async (tab) => tab.title().catch(() => '');
  const BLOCK_RE = /checkpoint|access denied|forbidden|just a moment|captcha|blocked|attention required/i;
  // A challenge interstitial often finishes by itself (the page is replaced once the shop's own check has passed):
  // wait passively, up to 12 s, for the title to change. Nothing on the page is touched.
  const INTERSTITIAL_RE = /just a moment|checking your browser|one moment|please wait/i;
  const isBlocked = async (tab) => {
    let t = await titleOf(tab);
    if (!BLOCK_RE.test(t)) return false;
    if (INTERSTITIAL_RE.test(t)) {
      const until = Date.now() + 12000;
      while (Date.now() < until) {
        await new Promise((r) => setTimeout(r, 400));
        t = await titleOf(tab);
        if (!BLOCK_RE.test(t)) return false;
      }
    }
    return true;
  };
  // Which way each tab got its data (reported as `via`): rendered navigation, or a plain in-page fetch.
  const NAV = new WeakSet();
  const FAST = new WeakSet();
  const API = new WeakSet();
  const HTTP = new WeakMap(); // last HTTP status >= 400 a tab saw (for the event log)
  const open = async (tab, url) => {
    NAV.add(tab);
    const r = await tab.goto(url, { waitUntil: 'domcontentloaded', timeout: 20000 });
    if (r && r.status() >= 400) HTTP.set(tab, r.status());
    return r ? r.status() : 0;
  };
  const lds = async (tab, max, decodeGtin) => trimLd(await tab.$$eval('script[type="application/ld+json"]', (els) => els.map((e) => e.textContent || '')).catch(() => []), max, decodeGtin);
  const sameFetch = async (tab, url, asText) => tab.evaluate(async ([u, text]) => {
    const c = new AbortController();
    const tm = setTimeout(() => c.abort(), 10000);
    try {
      const r = await fetch(u, { credentials: 'same-origin', signal: c.signal });
      if (!r.ok) return null;
      return text ? await r.text() : await r.json();
    } catch (e) { return null; } finally { clearTimeout(tm); }
  }, [url, asText === true]);
  // Same-origin GET of a document without rendering it: returns { s: status, u: final url, t: text } or null.
  const fetchPage = async (tab, url) => tab.evaluate(async (u) => {
    const c = new AbortController();
    const tm = setTimeout(() => c.abort(), 10000);
    try {
      const r = await fetch(u, { credentials: 'same-origin', signal: c.signal });
      return { s: r.status, u: r.url, t: await r.text() };
    } catch (e) { return null; } finally { clearTimeout(tm); }
  }, url).catch(() => null);
  // pageGet (above) on the shop's origin: the parsed bits of one public document, or null when the fast path
  // can't be trusted (request failed, challenge page, any status but 200/404, foreign host). One miss turns the
  // fast path off for this tab and the caller falls back to rendering the page.
  const fastGet = async (tab, base, host, a, st) => {
    if (st.off) return null;
    let r = null;
    try {
      if (!st.warm) st.warm = await warm(tab, base);
      if (st.warm) r = await tab.evaluate(pageGet, a);
    } catch (e) { r = null; }
    if (!r || r.ch || (r.s !== 200 && r.s !== 404) || !hostOk(r.u, host)) { st.off = true; return null; }
    FAST.add(tab);
    return r;
  };
  // A tiny page on the shop's own origin that never touches the network, so fetch() runs as that origin.
  const warm = async (tab, base) => {
    try {
      await tab.route(base + '/__blank', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>.</title>' }));
      await tab.goto(base + '/__blank', { waitUntil: 'commit', timeout: 5000 });
      return true;
    } catch (e) { return false; }
  };
  const lastDigits = (href) => { const m = /(\d{4,10})\/?(?:[?#].*)?$/.exec(String(href || '')); return m ? m[1] : ''; };

  // ---- elkjop.no ----
  const elkjop = async (tab, q) => {
    const base = 'https://www.elkjop.no';
    const dyn = async (ids) => {
      const input = {};
      ids.forEach((id, i) => { input[String(i)] = { sku: id }; });
      const url = base + '/api/trpc/' + ids.map(() => 'product.getDynamicProductData').join(',') + '?batch=1&input=' + ENC(JSON.stringify(input));
      const arr = await sameFetch(tab, url, false);
      return ids.map((id, i) => trimElkDyn(Array.isArray(arr) && arr[i] && arr[i].result && arr[i].result.data));
    };
    const specsOf = (tab2, html) => tab2.evaluate((h) => {
      const doc = new DOMParser().parseFromString(h, 'text/html');
      const rows = [];
      for (const dl of doc.querySelectorAll('dl')) {
        const dt = dl.querySelector(':scope > dt > span');
        const dd = dl.querySelector(':scope > dd');
        if (dt && dd) rows.push([(dt.textContent || '').trim().slice(0, 200), (dd.textContent || '').trim().slice(0, 300)]);
        if (rows.length >= 90) break;
      }
      return rows;
    }, html).catch(() => []);
    // The document links [href, label] and the main picture, from the fetched document (html) or the rendered one.
    const docsOf = (tab2, html) => tab2.evaluate((h) => {
      const doc = h === null ? document : new DOMParser().parseFromString(h, 'text/html');
      const docs = [];
      for (const a of doc.querySelectorAll('a[href^="/document/"]')) {
        const s = a.querySelector('span');
        docs.push([(a.getAttribute('href') || '').slice(0, 300), ((s || a).textContent || '').trim().slice(0, 120)]);
        if (docs.length >= 40) break;
      }
      const og = doc.querySelector('meta[property="og:image"]');
      return { docs, image: og ? (og.getAttribute('content') || '').slice(0, 400) : '' };
    }, html).catch(() => ({}));
    // Fast path: the product document fetched on the shop's origin (no rendering). null = use the tab instead.
    const productFast = async (id) => {
      if (!(await warm(tab, base))) return undefined;
      const pg = await fetchPage(tab, base + '/product/' + ENC(id));
      if (!pg) return undefined;
      if (pg.s === 404) return null;
      if (pg.s !== 200 || !hostOk(pg.u, 'www.elkjop.no')) return undefined;
      const ld = trimLd(ldFromHtml(pg.t), undefined, elkEan).find((p) => p.sku || p.name);
      if (!ld) return undefined;
      const sku = ld.sku || id;
      const [d] = await dyn([sku]);
      return { id: sku, url: pg.u, ld, dyn: d, specs: full ? await specsOf(tab, pg.t) : [], ...(full ? await docsOf(tab, pg.t) : {}) };
    };
    const product = async (id) => {
      const fast = await productFast(id).catch(() => undefined);
      if (fast !== undefined) return fast;
      const st = await open(tab, base + '/product/' + id);
      if (!(await ready(tab, 'script[type="application/ld+json"]', 15000))) {
        if (await isBlocked(tab)) throw fail('blocked');
        if (st === 404) return null;
        throw fail('timeout');
      }
      const ld = (await lds(tab, undefined, elkEan)).find((p) => p.sku || p.name);
      if (!ld) return null;
      const sku = ld.sku || id;
      const [d] = await dyn([sku]);
      let specs = [];
      if (full) {
        specs = await tab.$$eval('dl', (els) => {
          const rows = [];
          for (const dl of els) {
            const dt = dl.querySelector(':scope > dt > span');
            const dd = dl.querySelector(':scope > dd');
            if (dt && dd) rows.push([(dt.textContent || '').trim().slice(0, 200), (dd.textContent || '').trim().slice(0, 300)]);
            if (rows.length >= 90) break;
          }
          return rows;
        }).catch(() => []);
      }
      return { id: sku, url: tab.url(), ld, dyn: d, specs, ...(full ? await docsOf(tab, null) : {}) };
    };
    if (q.kind === 'id') {
      const d = await product(q.value);
      return d ? { status: 'ok', detail: d } : { status: 'not_found' };
    }
    // The shop shows 48 products per page (/search/page-N?q=...); the window may span two pages.
    // Category filter (q.cat = [{ names }]): on the direct path ONE query holds every category (the facet filters
    // are ORed). The page path has one request series per category (at most 8), merged by article number; with
    // several series every one is read from its first page (at most three) so the merged order is fair.
    const PS = 48;
    const allSpecs = q.cat && q.cat.length ? q.cat : [null];
    let paged = false;
    let firstPage = 1;
    let lastPage = 1;
    // Brands: the direct path filters in the search API (exact). The page path has no brand filter we know of: it reads the
    // first two pages of the search and keeps what matches by brand (the product data's brand, else the name): approx.
    let approx = false;
    const setWindow = () => {
      firstPage = paged ? 1 : Math.floor(OFF / PS) + 1;
      lastPage = paged ? Math.min(3, Math.floor((OFF + LIM - 1) / PS) + 1) : Math.floor((OFF + LIM - 1) / PS) + 1;
      if (approx) { firstPage = 1; lastPage = 2; }
    };
    // Per server process: the signed search key and the store names (kept 24 h).
    const elkStore = () => { try { globalThis.__brmcpElk = globalThis.__brmcpElk || {}; return globalThis.__brmcpElk; } catch (e) { return {}; } };
    // One Algolia query from this tab -> parsed hits (throws when the shape is not what we know).
    const algoliaRaw = async (body) => {
      if (!q.fast.warm) q.fast.warm = await warm(tab, base);
      if (!q.fast.warm) throw fail('warm');
      const store = elkStore();
      let key = store.key && store.until * 1000 - Date.now() > 60000 ? store.key : null;
      let r = await tab.evaluate(elkAlgolia, { key, body });
      if (r && key && (r.s === 401 || r.s === 403)) { store.key = ''; key = null; r = await tab.evaluate(elkAlgolia, { key, body }); }
      if (r && r.key) { store.key = r.key; store.until = keyUntil(r.key); }
      const p = r && r.s === 200 ? parseAlgolia(r.j) : null;
      if (!p) throw fail('shape');
      if (p.redirect) throw fail('redirect'); // the page would show a category instead: let the page do it
      API.add(tab);
      return p;
    };
    // { storeId: name } of the shop's stores (one 230 KB request per day and server process); {} when it can't be had.
    const storeNames = async () => {
      try {
        const store = elkStore();
        if (store.names && Date.now() - store.namesAt < 86400000) return store.names;
        const m = await tab.evaluate(elkStores);
        if (m && Object.keys(m).length) { store.names = m; store.namesAt = Date.now(); return m; }
      } catch (e) { /* names stay unknown */ }
      return {};
    };
    // Direct path (server setting + request flag): the shop's own search API from this tab. null = use the page.
    const algolia = async (group, n) => {
      if (!q.direct || q.fast.aoff) return null;
      const once = async () => {
        // Outlet records carry no product category (only hierarchicalCategories.lvl1 = Outlet), so a category filter would
        // match nothing: outlet-only asks without it and the query text narrows.
        const body = algoliaBody(elkSortIndex(q.sort), q.value, n - 1, PS, group[0] && !q.outletOnly ? group.map((s) => s.names) : null, q.outletOnly, q.brands, q.fast.norules === true);
        const p = await algoliaRaw(body);
        return { total: p.total, brands: p.brands, links: p.hits.map((h) => ({ id: h.id, href: hostOk(h.url, 'www.elkjop.no') ? h.url : '/product/' + h.id, sp: h.sp || '', ...(h.bn ? { bn: h.bn } : {}), ...(h.ob ? { ob: h.ob } : {}), ...(h.cb ? { cb: h.cb } : {}) })) };
      };
      try { return await once(); } catch (e) {
        // A brand, outlet or category filter on a query the shop redirects to a category page ("tv"): ask again without the shop's query rules,
        // the facet filters already narrow the result; the page path would have to read and match every product by name.
        if (norulesRetry(e, q.brands, q.outletOnly, !!group[0], q.fast.norules)) {
          q.fast.norules = true;
          try { return await once(); } catch (e2) { /* the page path below */ }
        }
        q.fast.aoff = true;
        return null;
      }
    };
    // Every outlet copy of one product (the panel): the new product's model as text query among the outlet records;
    // a record belongs to it when its alternative number is the new article number + grade ("906372B01").
    const outletsOf = async () => {
      if (!q.direct) return { status: 'fast_only' };
      const o = q.o;
      const text = o.model || o.ean;
      if (!text) return { status: 'not_found' };
      let p;
      try { p = await algoliaRaw(algoliaBody(elkSortIndex(''), text, 0, 100, null, true)); } catch (e) { q.fast.aoff = true; throw e; }
      const model = String(o.model || '').toUpperCase();
      const mine = p.hits.filter((h) => {
        if (!h.ob) return false;
        if (o.elk) return h.ob.alt.startsWith(o.elk) && /^B\d{2,}$/.test(h.ob.alt.slice(o.elk.length));
        return (model && h.ob.mp.toUpperCase() === model) || (o.ean && gtin14(h.gtin) === gtin14(o.ean));
      });
      const names = await storeNames();
      return { status: 'ok', items: mine.map((h) => ({ id: h.id, url: hostOk(h.url, 'www.elkjop.no') ? h.url : '', ob: { ...h.ob, st: h.ob.sw.map((id) => [id, names[id] || '']) } })) };
    };
    // The tiles render in steps (the first two can be there long before the rest): wait for a full page, or for as many
    // as the page says it found, or until the count has not grown for 2 s.
    const settle = async () => {
      try {
        await tab.evaluate(() => new Promise((res) => {
          const count = () => new Set(Array.from(document.querySelectorAll('a[href*="/product/"]'), (a) => (a.getAttribute('href') || '').match(/\/product\/[^?#]*\/(\d{4,10}|(?=[A-Z0-9]*[A-Z])[A-Z0-9]{3,20})(?:[/?#]|$)/)).filter(Boolean).map((m) => m[1])).size;
          const t0 = Date.now();
          let last = -1;
          let same = 0;
          const tick = () => {
            const n = count();
            const m = /av\s+(\d+)\s+produkter/i.exec((document.body && document.body.innerText) || '');
            if (n >= 48 || (m && n >= Math.min(48, Number(m[1])))) { res(n); return; }
            same = n === last ? same + 1 : 0;
            last = n;
            // a slow page shows its first 2 tiles long before the rest: a short list may not give up after 2 s
            if (same >= (n < 10 ? 20 : 8) || Date.now() - t0 > (n < 10 ? 10000 : 7000)) { res(n); return; }
            setTimeout(tick, 250);
          };
          tick();
        }));
      } catch (e) { /* take what is there */ }
    };
    // One group of categories (a single one on the page path): the links of its pages, { empty: true } when nothing matches.
    const listOf = async (group, first, last) => {
      const links = [];
      const seenIds = new Set();
      let total = null;
      let facets = null;
      const spec = group[0];
      for (let n = first; n <= last && n < first + (paged ? 3 : 2); n++) {
        const viaApi = await algolia(group, n);
        if (viaApi) {
          if (viaApi.brands) facets = viaApi.brands;
          if (!viaApi.links.length && n === first) return { empty: true, total: 0 };
          for (const g of viaApi.links) if (!seenIds.has(g.id)) { seenIds.add(g.id); links.push(g); }
          total = viaApi.total;
          if (!viaApi.links.length) break;
          continue;
        }
        if (q.outletOnly) throw fail('shape'); // outlet records only exist in the search index
        if (group.length > 1) throw fail('paged');
        // The shop sends this query to its own category page whatever the category (a query rule): every further series, and
        // the same query again within a day in this server process, is answered as redirected without loading the page.
        const redirKey = String(q.value || '').trim().toLowerCase();
        if (spec) {
          const rm = elkStore().redir;
          if (q.fast.redir || (rm && rm[redirKey] && Date.now() - rm[redirKey] < 86400000)) { if (n > first) break; return { empty: true, total: 0, redirected: true }; }
        }
        if (q.brands.length && !approx) throw fail('approx');
        // A filtered page first renders the UNFILTERED hits and replaces them when its filtered query answers: wait for
        // that answer (it also tells at once when nothing matches) and for its first hit to be on the page.
        let answered = null;
        // The same for a sorted page: it first shows the hits in the shop's own order.
        if ((spec || q.sort) && typeof tab.waitForResponse === 'function') {
          const mine = (body) => (!spec || /facetFilters/.test(body)) && (!q.sort || body.includes(elkSortIndex(q.sort)));
          answered = tab.waitForResponse((r) => /algolia\.net\/1\/indexes/.test(r.url()) && r.request().method() === 'POST' && mine(r.request().postData() || ''), { timeout: spec ? 12000 : 8000 }).catch(() => null);
        }
        await open(tab, base + (n > 1 ? '/search/page-' + n : '/search') + '?q=' + ENC(q.value) + (spec ? elkCatQuery(spec.names) : '') + elkSortParam(q.sort));
        // A query the shop sends to its own category page ("tv"): the filtered answer never comes. With a category filter that
        // is an empty series, said at once, not a 15 s wait.
        if (spec) {
          const gone = () => { try { return !/^\/search/.test(new URL(tab.url()).pathname); } catch (e) { return false; } };
          let away = gone();
          if (!away && answered && typeof tab.waitForURL === 'function') {
            const moved = tab.waitForURL((u) => !/^\/search/.test(u.pathname), { timeout: 12000, waitUntil: 'commit' }).then(() => true, () => false);
            away = await Promise.race([answered.then(() => false), moved.then((m) => (m ? true : new Promise(() => {})))]);
          }
          if (away) {
            q.fast.redir = true;
            try { const st = elkStore(); st.redir = st.redir || {}; st.redir[redirKey] = Date.now(); const ks = Object.keys(st.redir); if (ks.length > 200) delete st.redir[ks[0]]; } catch (e) { /* memo is optional */ }
            if (n > first) break;
            return { empty: true, total: 0, redirected: true };
          }
        }
        if (answered) {
          const ar = await answered;
          let x = null;
          try { x = ar ? (await ar.json()).results[0] : null; } catch (e) { x = null; }
          if (x && x.nbHits === 0) { if (n > first) break; return { empty: true, total: 0 }; }
          const want = x && Array.isArray(x.hits) ? x.hits.map((h) => String(h && h.articleNumber)).filter((id) => /^(?:\d{4,10}|(?=[A-Z0-9]*[A-Z])[A-Z0-9]{3,20})$/.test(id)).slice(0, 48) : [];
          if (want.length) {
            // every hit of the filtered answer is on the page and the stale unfiltered tiles are gone
            await tab.waitForFunction((ids) => {
              const found = new Set(Array.from(document.querySelectorAll('a[href*="/product/"]'), (a) => (a.getAttribute('href') || '').match(/\/product\/[^?#]*\/(\d{4,10}|(?=[A-Z0-9]*[A-Z])[A-Z0-9]{3,20})(?:[/?#]|$)/)).filter(Boolean).map((m) => m[1]));
              return ids.every((id) => found.has(id)) && found.size <= ids.length + 4;
            }, want, { timeout: 7000, polling: 100 }).catch(() => null);
          }
        }
        const rs = await readyOrEmpty(tab, 'a[href*="/product/"]', '(^|[^0-9])0 resultater|ingen resultater|ingen treff', 15000);
        if (rs !== 'found') {
          if (n > first) break;
          if (rs === 'empty') return { empty: true, total: 0 };
          if (await isBlocked(tab)) throw fail('blocked');
          if (/resultater/i.test(await titleOf(tab))) return { empty: true, total: 0 };
          throw fail('timeout');
        }
        await settle();
        const got = await tab.$$eval('a[href*="/product/"]', (els) => {
          const seen = new Set();
          const out = [];
          for (const a of els) {
            const href = a.getAttribute('href') || '';
            const m = /\/product\/[^?#]*\/(\d{4,10}|(?=[A-Z0-9]*[A-Z])[A-Z0-9]{3,20})(?:[/?#]|$)/.exec(href);
            if (!m || seen.has(m[1])) continue;
            seen.add(m[1]);
            out.push({ id: m[1], href });
            if (out.length >= 60) break;
          }
          return out;
        });
        for (const g of got) if (!seenIds.has(g.id)) { seenIds.add(g.id); links.push(g); }
        if ((LIST || paged) && n === last) {
          try {
            total = await tab.evaluate(() => { const m = /av\s+(\d+)\s+produkter/i.exec((document.body && document.body.innerText) || ''); return m ? Number(m[1]) : null; });
          } catch (e) { total = null; }
        }
      }
      return { links, total, facets };
    };
    if (q.o) return outletsOf();
    if (q.outletOnly && !q.direct) return { status: 'fast_only' };
    const seriesUnits = () => allSpecs.slice(0, 8).map((s) => [s]);
    let units = q.direct ? [allSpecs] : seriesUnits();
    let lists = [];
    for (let attempt = 0; attempt < 2; attempt++) {
      paged = units.length > 1;
      setWindow();
      lists = [];
      let firstErr = null;
      let redo = false;
      for (const g of units) {
        try { lists.push(await listOf(g, firstPage, lastPage)); } catch (e) {
          if (e && (e.code === 'paged' || e.code === 'approx')) { if (e.code === 'approx') approx = true; redo = true; break; }
          if (!paged) throw e;
          firstErr = firstErr || e;
        }
      }
      if (redo) { units = seriesUnits(); continue; }
      if (!lists.length) throw firstErr;
      break;
    }
    const links = paged ? mergeLists(lists.map((l) => l.links || []), (g) => g.id) : (lists[0].links || []);
    let total = null;
    if (lists.every((l) => typeof l.total === 'number')) total = lists.reduce((a, l) => a + l.total, 0);
    const start = OFF - (firstPage - 1) * PS;
    let found = links.slice(start, start + LIM);
    const facets = (lists.find((l) => l.facets) || {}).facets || null;
    const brandsOut = facets ? { brands: facets } : {};
    let approxMore = false;
    if (approx) {
      // the product data of every candidate (one batch each 48) says which brand it is
      const cand = links.slice(0, 96);
      const dd = [];
      for (let i = 0; i < cand.length; i += 48) dd.push(...(await dyn(cand.slice(i, i + 48).map((f) => f.id)).catch(() => cand.slice(i, i + 48).map(() => null))));
      const keep = [];
      cand.forEach((f, i) => {
        if (f.ob ? brandMatch(q.bkeys, f.ob.br, f.ob.t) : brandMatch(q.bkeys, (dd[i] && dd[i].brand) || f.bn, dd[i] && dd[i].title)) { f.dyn0 = dd[i]; keep.push(f); }
      });
      found = keep.slice(OFF, OFF + LIM);
      approxMore = keep.length > OFF + LIM || links.length >= 96;
      total = null;
    }
    if (!found.length) return OFF > 0 ? { status: 'ok', items: [], more: false } : { status: 'not_found', ...(lists.length && lists.every((l) => l.redirected) ? { redirected: true } : {}) };
    if (q.outletOnly) {
      const names = await storeNames();
      const oi = found.filter((f) => f.ob).map((f) => ({ id: f.id, url: new URL(f.href, base).href, ob: { ...f.ob, st: f.ob.sw.map((id) => [id, names[id] || '']) } }));
      return { status: 'ok', items: oi, more: total !== null ? OFF + found.length < total : found.length >= LIM, total, ...brandsOut, ...(approx ? { brandBy: 'name' } : {}) };
    }
    // The search index also lists outlet records among the products: those are used copies (their own record, GTIN and
    // price), never "the product". They stay items with ob (the page turns them into copies of the product's row);
    // only the new products get their product data fetched.
    const newOnes = found.filter((f) => !f.ob);
    const needDyn = newOnes.filter((f) => !f.dyn0);
    const ds = needDyn.length ? await dyn(needDyn.map((f) => f.id)) : [];
    const dynOf = new Map(needDyn.map((f, i) => [f.id, ds[i]]));
    for (const f of newOnes) if (f.dyn0) dynOf.set(f.id, f.dyn0);
    // Rendered results can include outlet units, even when only the retry identifies them.
    // Keep those copies out of new-offer EAN comparisons and the new product's price.
    const setProductData = (item, d) => {
      if (!d?.outlet) { item.dyn = d; return; }
      delete item.dyn;
      delete item.cb;
      delete item.sp;
      item.ob = {
        t: d.title, br: d.brand, mp: d.mpn, ean: d.gtin, pa: d.price.current?.[0], alt: d.outlet.parent, nid: d.outlet.parent,
        gt: 'Outlet', onl: d.buyable, ins: d.outlet.inStore,
      };
    };
    let names = null;
    const items = [];
    for (const f of found) {
      if (f.ob) {
        if (!names) names = await storeNames();
        items.push({ id: f.id, url: new URL(f.href, base).href, ob: { ...f.ob, st: f.ob.sw.map((id) => [id, names[id] || '']) } });
      } else {
        const item = { id: f.id, url: new URL(f.href, base).href, ...(f.sp ? { sp: f.sp } : {}), ...(f.cb ? { cb: f.cb } : {}) };
        setProductData(item, dynOf.get(f.id));
        items.push(item);
      }
    }
    let hit = null;
    if (!LIST) {
      if (q.kind === 'ean') hit = items.find((x) => x.dyn && gtin14(x.dyn.gtin) === q.g14) || null;
      else if (items.length === 1 && !items[0].ob) hit = items[0];
      if (q.kind === 'ean' && !hit) return { status: 'not_found' };
    }
    if (hit) {
      if (full) { const d = await product(hit.id); if (d) return { status: 'ok', detail: d }; }
      return { status: 'ok', detail: { id: hit.id, url: hit.url, dyn: hit.dyn } };
    }
    // Candidates: one more batch for those without a price (an accessory the first batch had no price for).
    const noPrice = items.filter((x) => !x.ob && !(x.dyn && x.dyn.price && x.dyn.price.current && typeof x.dyn.price.current[0] === 'number'));
    if (noPrice.length) {
      const ds2 = await dyn(noPrice.map((x) => x.id)).catch(() => []);
      noPrice.forEach((x, i) => { if (ds2[i]?.price.current) setProductData(x, ds2[i]); });
    }
    const more = approx ? approxMore : (total !== null ? OFF + found.length < total : found.length >= LIM);
    return LIST ? { status: 'ok', items: items.slice(0, LIM), more, total, ...brandsOut, ...(approx ? { brandBy: 'name' } : {}) } : { status: 'ok', items: items.slice(0, LIM) };
  };

  // ---- komplett.no ----
  const komplett = async (tab, q) => {
    if (q.outletOnly || q.o) return { status: 'no_outlet' }; // no used or demo items here (OUTLET there is clearance of new goods)
    const base = 'https://www.komplett.no';
    const fx = (a) => fastGet(tab, base, 'www.komplett.no', a, q.fast);
    const collect = async () => {
      if (!(await ready(tab, 'script[type="application/ld+json"]', 12000))) {
        if (await isBlocked(tab)) throw fail('blocked');
        throw fail('timeout');
      }
      const ld = (await lds(tab)).find((p) => p.sku);
      if (!ld) return null;
      let before = null;
      let md = null;
      if (!basic) {
        const [b, m] = await Promise.all([
          tab.evaluate(() => { const e = document.querySelector('.product-price-before'); return e ? e.textContent : null; }).catch(() => null),
          sameFetch(tab, '/md/product/' + ENC(ld.sku), true),
        ]);
        before = b;
        md = parseKomplettMd(m);
      }
      return { id: ld.sku, url: tab.url(), ld, before: cleanText(before, 80), md };
    };
    const productAt = async (url) => {
      const st = await open(tab, url);
      if (st === 404) return null;
      return collect();
    };
    // Fast path for one product document: undefined = use the rendered page, null = the shop says it doesn't exist.
    const productFast = async (url, id) => {
      const r = await fx({ kind: 'k-product', url, md: basic || !id ? '' : base + '/md/product/' + ENC(id) });
      if (!r) return undefined;
      if (r.s === 404) return null;
      const ld = trimLd(r.ld).find((p) => p.sku);
      if (!ld) return undefined;
      return { id: ld.sku, url: r.u, ld, before: cleanText(r.before, 80), md: basic ? null : parseKomplettMd(typeof r.md === 'string' ? r.md : '') };
    };
    const detailOf = async (url, id) => {
      const f = await productFast(url, id).catch(() => undefined);
      return f !== undefined ? f : productAt(url);
    };
    if (q.kind === 'id') {
      const d = await detailOf(base + '/product/' + ENC(q.value), q.value);
      return d ? { status: 'ok', detail: d } : { status: 'not_found' };
    }
    // The shop lists 24 products per page and ?page=N shows pages 1..N cumulatively (the list ends at the last hit).
    const KPS = 24;
    // A query can request up to 20 candidates. Keep the full page until prices are ordered.
    const cap = LIST ? 80 : q.kind === 'query' ? KPS : 12;
    const pages = Math.ceil((OFF + LIM) / KPS);
    // Category filter: the category page itself takes the query (q.cat = [{ path }], leaves only, full canonical path).
    const specs = q.cat && q.cat.length ? q.cat.slice(0, 16) : [null];
    const multi = specs.length > 1;
    const urlFor = (spec) => (spec ? komplettCatUrl(base, spec.path, q.value, pages, q.sort, q.brands) : base + '/search?q=' + ENC(q.value) + (q.sort === 'price_asc' ? '&sort=PriceAsc' : q.sort === 'price_desc' ? '&sort=PriceDesc' : '') + komplettBrandQ(q.brands) + (pages > 1 ? '&page=' + pages : ''));
    // Fast path for the search: the result list the page embeds. undefined = use the rendered page.
    const searchFast = async (searchUrl) => {
      const r = await fx({ kind: 'k-search', url: searchUrl });
      if (!r || r.s !== 200) return undefined;
      const hit = /\/product\/(\d{4,10})(?:[/?#]|$)/.exec(new URL(r.u).pathname);
      if (hit) {
        const d = await detailOf(r.u, hit[1]);
        if (LIST && d) return { status: 'ok', items: [{ id: d.id, url: d.url, ld: d.ld }], more: false };
        return d ? { status: 'ok', detail: d } : { status: 'not_found' };
      }
      if (!r.k) return undefined;
      const list = r.k.items.filter((i) => /^\d{4,10}$/.test(String(i.id)) && typeof i.url === 'string').map((i) => {
        const url = new URL(i.url, base).href;
        return {
          name: cleanText(i.name, 200), sku: cleanText(i.id, 40), mpn: cleanText(i.mpn, 80), gtin: gtin14(i.gtin) ? cleanText(i.gtin, 20).replace(/\D/g, '') : '',
          brand: cleanText(i.brand, 80), description: '', url: cleanText(url, 400), props: [], spec: cleanText(i.desc, 240), was: typeof i.was === 'number' ? i.was : null, clr: /outlet/i.test(cleanText(i.tag, 30)),
          offers: [{ name: '', price: typeof i.price === 'number' ? String(i.price) : '', cur: 'NOK', avail: i.stock === 'Stocked' ? 'InStock' : '', cust: '', url: '' }],
        };
      }).filter((p) => hostOk(p.url, 'www.komplett.no')).slice(0, cap);
      if (!list.length && (r.k.items.length || r.k.total !== 0)) return undefined;
      return { prods: list, brands: Array.isArray(r.k.brands) && r.k.brands.length ? r.k.brands : null };
    };
    // One list: { final } (a finished answer), or { prods } (the products of the pages shown so far).
    const listOf = async (searchUrl) => {
      const fastRes = await searchFast(searchUrl).catch(() => undefined);
      if (fastRes && fastRes.status) return { final: fastRes };
      if (fastRes) return { prods: fastRes.prods, brands: fastRes.brands };
      await open(tab, searchUrl);
      if (/\/product\/\d+/.test(tab.url())) {
        const d = await collect();
        if (LIST && d) return { final: { status: 'ok', items: [{ id: d.id, url: d.url, ld: d.ld }], more: false } };
        return { final: d ? { status: 'ok', detail: d } : { status: 'not_found' } };
      }
      if (!(await ready(tab, 'script[type="application/ld+json"]', 12000))) {
        if (await isBlocked(tab)) throw fail('blocked');
        throw fail('timeout');
      }
      return { prods: (await lds(tab, cap)).filter((p) => p.sku && hostOk(p.url, 'www.komplett.no')) };
    };
    const lists = [];
    let kBrands = null;
    let firstErr = null;
    for (const spec of specs) {
      const u = urlFor(spec);
      if (!u) continue;
      let L = null;
      try { L = await listOf(u); } catch (e) { if (!multi) throw e; firstErr = firstErr || e; }
      if (!L) continue;
      if (L.final && !multi) return L.final;
      if (L.prods) { lists.push(L.prods); if (L.brands && !kBrands) kBrands = L.brands; }
    }
    if (!lists.length && firstErr) throw firstErr;
    const prods = multi ? mergeLists(lists, (p) => p.sku) : (lists[0] || []);
    if (!prods.length) return { status: 'not_found' };
    // One category can span several shop lists. Round-robin preserves relevance, but interleaves
    // their price ranges. Sort the deduplicated hits before paging, leaving ties stable and unpriced hits last.
    if (q.sort) {
      const price = (p) => parseMoney(p.offers[0]?.price);
      prods.sort((a, b) => {
        const x = price(a), y = price(b);
        if (x === null || y === null) return Number(x === null) - Number(y === null);
        return q.sort === 'price_asc' ? x - y : y - x;
      });
    }
    if (LIST) {
      const slim = (p) => ({ name: p.name, sku: p.sku, mpn: p.mpn, gtin: p.gtin, brand: p.brand, url: p.url, offers: p.offers.slice(0, 1), props: [], description: '', ...(p.spec ? { spec: p.spec } : {}), ...(typeof p.was === 'number' ? { was: p.was } : {}), ...(p.clr ? { clr: true } : {}) });
      const more = (specs[0] !== null && prods.length > OFF + LIM) || (multi ? lists.some((l) => l.length >= pages * KPS) : prods.length >= pages * KPS);
      return { status: 'ok', items: prods.slice(OFF, OFF + LIM).map((p) => ({ id: p.sku, url: p.url, ld: slim(p) })), more, ...(kBrands ? { brands: kBrands } : {}) };
    }
    let hit = null;
    if (q.kind === 'ean') hit = prods.find((p) => gtin14(p.gtin) === q.g14) || null;
    else if (prods.length === 1) hit = prods[0];
    if (q.kind === 'ean' && !hit) return { status: 'not_found' };
    if (hit) {
      if (basic) return { status: 'ok', detail: { id: hit.sku, url: hit.url, ld: hit, before: '', md: null } };
      const d = await detailOf(hit.url, hit.sku);
      return d ? { status: 'ok', detail: d } : { status: 'not_found' };
    }
    return { status: 'ok', items: prods.slice(OFF, OFF + LIM).map((p) => ({ id: p.sku, url: p.url, ld: p })) };
  };

  // ---- proshop.no ----
  const proshop = async (tab, q) => {
    const base = 'https://www.proshop.no';
    const fx = (a) => fastGet(tab, base, 'www.proshop.no', a, q.fast);
    const domOf = (d) => {
      const x = d && typeof d === 'object' ? d : {};
      return {
        pre: x.pre === null || x.pre === undefined ? null : cleanText(x.pre, 200), camp: x.camp === null || x.camp === undefined ? null : cleanText(x.camp, 200),
        stock: x.stock === null || x.stock === undefined ? null : cleanText(x.stock, 200),
        specs: Array.isArray(x.specs) ? x.specs.slice(0, 90).map((r) => [cleanText(r && r[0], 200), cleanText(r && r[1], 300)]) : [],
      };
    };
    const collect = async () => {
      const ld = (await lds(tab)).find((p) => p.sku || p.name);
      if (!ld) return null;
      const dom = await tab.evaluate((withSpecs) => {
        const tx = (s) => { const e = document.querySelector(s); return e ? (e.textContent || '').trim().slice(0, 200) : null; };
        const specs = [];
        if (withSpecs) {
          for (const t of document.querySelectorAll('div.specItemTitle')) {
            const v = t.nextElementSibling;
            if (v) specs.push([(t.textContent || '').trim().slice(0, 200), (v.textContent || '').trim().slice(0, 300)]);
            if (specs.length >= 90) break;
          }
        }
        return { pre: tx('.site-currency-pre'), camp: tx('.site-currency-campaign'), stock: tx('.site-stock-label'), specs };
      }, full);
      return { id: ld.sku || lastDigits(tab.url()), url: tab.url(), ld, dom };
    };
    const productAt = async (url) => {
      const st = await open(tab, url);
      if (!(await ready(tab, 'script[type="application/ld+json"]', 12000))) {
        if (await isBlocked(tab)) throw fail('blocked');
        if (st === 404) return null;
        throw fail('timeout');
      }
      return collect();
    };
    // A product from a fetched document (product page, or a search the shop answered with one product).
    const fromFast = (r) => {
      const ld = trimLd(r.ld).find((p) => p.sku || p.name);
      return ld ? { id: ld.sku || lastDigits(r.u), url: r.u, ld, dom: domOf(r.dom) } : undefined;
    };
    // undefined = use the rendered page, null = the shop says it doesn't exist.
    const productFast = async (url) => {
      const r = await fx({ kind: 'p-product', url, full });
      if (!r) return undefined;
      if (r.s === 404) return null;
      return fromFast(r);
    };
    const detailOf = async (url) => {
      const f = await productFast(url).catch(() => undefined);
      return f !== undefined ? f : productAt(url);
    };
    if (q.kind === 'id') {
      const d = await detailOf(base + '/' + ENC(q.value));
      return d ? { status: 'ok', detail: d } : { status: 'not_found' };
    }
    // The shop lists 25 products per page (&pn=N); the window may span two pages.
    // Category filter (q.cat = [{ catid }]): one request series per catid (the shop takes one per request), merged
    // by product id; with several, every series starts at page 1 (at most four pages each).
    const PPS = 25;
    const catids = q.cat && q.cat.length ? q.cat.slice(0, 24).map((c) => c.catid) : [null];
    // Brands: the shop takes ONE brand per request (b=samsung), so every brand is a series of its own, like a category.
    const combos = catids.flatMap((c) => (q.brands.length ? q.brands.slice(0, 10) : [null]).map((b) => ({ catid: c, brand: b }))).slice(0, 30);
    const filtered = combos[0].catid !== null || combos[0].brand !== null;
    const multi = combos.length > 1;
    // Outlet only: the shop has no demo filter, so its own order is scanned from page 1 (up to 8 pages, 4 per series when
    // there are several) and the demo cards kept; OFF / LIM then window the demo cards, not the raw order.
    const OUTP = q.outletOnly === true;
    const firstPage = multi || OUTP ? 1 : Math.floor(OFF / PPS) + 1;
    const lastPage = OUTP ? (multi ? 4 : 8) : multi ? Math.min(4, Math.floor((OFF + LIM - 1) / PPS) + 1) : Math.floor((OFF + LIM - 1) / PPS) + 1;
    const sel = 'li.site-productlist-item, script[type="application/ld+json"]';
    const EMPTY = 'ingen (treff|produkter|resultater)|0 treff|fant ikke|no results|ingen varer';
    // A demo unit's id is the new product's id + "d" (".../Name-DEMO/3323883d"); its card is badged DEMO.
    const demoId = (href) => { const m = /\/(\d{4,10})d\/?(?:[?#].*)?$/.exec(String(href || '')); return m ? m[1] : ''; };
    const cardsOf = (cards) => (Array.isArray(cards) ? cards : []).filter((c) => lastDigits(c.href) || demoId(c.href)).map((c) => {
      const raw = cleanText(c.name, 200);
      const title = cleanText(c.title, 300);
      // The picture link is titled "<name> - <model>".
      const mpn = raw && title.startsWith(raw + ' - ') ? cleanText(title.slice(raw.length + 3), 80) : '';
      const nid = demoId(c.href);
      const name = nid ? raw.replace(/\s*\*DEMO\*\s*$/i, '') : raw;
      const clr = !nid && /(^|\|)OUTLET(\||$)/i.test(String(c.badge || ''));
      return {
        id: nid ? nid + 'd' : lastDigits(c.href), url: new URL(c.href, base).href, name, mpn, price: cleanText(c.price, 40), pre: cleanText(c.pre, 40), stock: cleanText(c.stock, 80),
        ...(c.desc ? { spec: cleanText(c.desc, 240) } : {}), ...(nid ? { demo: true, newId: nid } : {}), ...(clr ? { clr: true } : {}),
      };
    });
    const readCards = async () => cardsOf(await tab.$$eval('li.site-productlist-item', (els) => els.slice(0, 40).map((li) => {
      const a = li.querySelector('a.site-product-link');
      const img = li.querySelector('a.show');
      const h = li.querySelector('h2');
      const pr = li.querySelector('.site-currency-campaign, .site-currency-lg, .site-currency-attention');
      const st = li.querySelector('.site-stock-text');
      const pre = li.querySelector('.site-currency-pre');
      const ds = li.querySelector('a.site-product-link > div');
      const badge = Array.from(li.querySelectorAll('span.site-image-badge-default'), (e) => (e.textContent || '').trim().slice(0, 30)).join('|');
      return { href: a ? a.getAttribute('href') || '' : '', name: h ? h.textContent || '' : '', title: img ? img.getAttribute('title') || '' : '', price: pr ? pr.textContent || '' : '', pre: pre ? pre.textContent || '' : '', stock: st ? st.textContent || '' : '', desc: ds ? (ds.textContent || '').trim().slice(0, 300) : '', badge };
    })));
    // One search page -> { empty } | { direct: product|null } | { cards }; undefined = the fetch can't answer.
    const searchUrl = (n, catid, brand) => proshopUrl(base, q.value, catid, n, q.sort, brand);
    const fastPage = async (n, catid, brand) => {
      const r = await fx({ kind: 'p-search', url: searchUrl(n, catid, brand), full });
      if (!r) return undefined;
      if (r.s === 404) return { empty: true };
      if (n === firstPage && OFF === 0 && trimLd(r.ld).some((p) => p.sku || p.name)) return { direct: fromFast(r) || null };
      const cards = cardsOf(r.cards);
      return cards.length ? { cards } : undefined;
    };
    const navPage = async (n, catid, brand) => {
      await open(tab, searchUrl(n, catid, brand));
      const rs = await readyOrEmpty(tab, sel, EMPTY, 9000, 'ingen|0 treff|fant ikke|no results');
      if (n > firstPage) {
        if (rs !== 'found') return { empty: true };
      } else if (rs === 'empty') return { empty: true };
      else if (rs !== 'found') {
        if (await isBlocked(tab)) throw fail('blocked');
        const txt = await tab.evaluate(() => (document.body ? document.body.innerText : '').slice(0, 3000)).catch(() => '');
        if (/ingen|0 treff|fant ikke|no results/i.test(txt)) return { empty: true };
        throw fail('timeout');
      }
      if (n === firstPage && OFF === 0) {
        const direct = (await lds(tab)).some((p) => p.sku || p.name);
        if (direct) return { direct: await collect() };
      }
      return { cards: await readCards() };
    };
    const cardOf = (d) => {
      const o = d.ld.offers && d.ld.offers[0] ? d.ld.offers[0] : {};
      return { id: d.id, url: d.url, name: d.ld.name, mpn: d.ld.mpn, price: o.price || '', pre: (d.dom && d.dom.pre) || '', stock: (d.dom && d.dom.stock) || '' };
    };
    // A product page the search jumped to that is a demo unit (its address ends in <id>d) as a card.
    const demoCard = (d) => {
      const nid = demoId(d.url);
      return nid ? { ...cardOf(d), id: nid + 'd', name: cleanText(d.ld.name, 200).replace(/\s*\*DEMO\*\s*$/i, ''), demo: true, newId: nid } : null;
    };
    if (q.o) {
      // Demo units of one product (the panel): search the EAN (or model); the new product's card and its demo card both come back.
      let pg = await fastPage(1, null).catch(() => undefined);
      if (pg === undefined) pg = await navPage(1, null);
      let cards = [];
      if (pg.direct !== undefined) { const c = pg.direct ? demoCard(pg.direct) : null; cards = c ? [c] : []; } else if (pg.cards) cards = pg.cards;
      const want = q.o.proshop || '';
      return { status: 'ok', items: cards.filter((c) => c.demo && (!want || c.newId === want)) };
    }
    const series = [];
    let firstErr = null;
    for (const { catid, brand } of combos) {
      let all1 = [];
      let last1 = 0;
      try {
        for (let n = firstPage; n <= lastPage && (OUTP || n < firstPage + (multi ? 4 : 2)); n++) {
          let pg = await fastPage(n, catid, brand).catch(() => undefined);
          if (pg === undefined) pg = await navPage(n, catid, brand);
          if (pg.empty) {
            if (n > firstPage) break;
            if (multi) break;
            return OFF > 0 ? { status: 'ok', items: [], more: false } : { status: 'not_found' };
          }
          if (pg.direct !== undefined && q.outletOnly) {
            // The shop jumped to one product: only a demo unit counts.
            const c = pg.direct ? demoCard(pg.direct) : null;
            all1 = c ? [c] : []; last1 = 0;
            break;
          }
          if (pg.direct !== undefined) {
            const d = pg.direct;
            if (multi) { if (d) { all1 = [cardOf(d)]; last1 = 0; } break; }
            if (LIST && d) return { status: 'ok', items: [cardOf(d)], more: false };
            return d ? { status: 'ok', detail: d } : { status: 'not_found' };
          }
          last1 = pg.cards.length;
          all1 = all1.concat(brand ? pg.cards.map((c) => ({ ...c, br: brand })) : pg.cards);
          if (OUTP && !multi && (pg.cards.length < PPS || all1.filter((c) => c.demo).length > OFF + LIM)) break;
        }
      } catch (e) { if (!multi) throw e; firstErr = firstErr || e; continue; }
      series.push({ all: all1, last: last1 });
    }
    if (!series.length && firstErr) throw firstErr;
    const all = multi ? mergeLists(series.map((s) => s.all), (c) => c.id) : (series[0] ? series[0].all : []);
    const lastCount = multi ? (series.some((s) => s.last >= PPS || false) ? PPS : 0) : (series[0] ? series[0].last : 0);
    const start = OUTP ? 0 : OFF - (firstPage - 1) * PPS;
    const demos = OUTP ? all.filter((c) => c.demo) : null;
    const win = OUTP ? demos.slice(OFF, OFF + LIM) : all.slice(start, start + LIM);
    const cs = win;
    // Outlet only: more = further demo cards known, or the last scanned page was full (the shop may have more pages).
    const moreOut = OUTP ? demos.length > OFF + LIM || (lastCount >= PPS && all.length >= lastPage * PPS) : false;
    if (!win.length) return OFF > 0 ? { status: 'ok', items: [], more: false } : { status: 'not_found' };
    if (q.kind === 'ean') {
      for (const c of cs.slice(0, 2)) {
        const d = await detailOf(c.url);
        if (d && gtin14(d.ld.gtin) === q.g14) return { status: 'ok', detail: d };
      }
      return { status: 'not_found' };
    }
    if (cs.length === 1 && !LIST) {
      const d = await detailOf(cs[0].url);
      return d ? { status: 'ok', detail: d } : { status: 'not_found' };
    }
    if (LIST) return { status: 'ok', items: cs, more: OUTP ? moreOut : lastCount >= PPS || (filtered && all.length > start + LIM) };
    return { status: 'ok', items: cs };
  };

  // ---- power.no (plain HTTP through the browser context; no page load) ----
  const power = async (tab, q) => {
    const base = 'https://www.power.no';
    const get = async (u) => {
      const r = await ctx.request.get(u, { timeout: 12000, failOnStatusCode: false, maxRedirects: 3 });
      if (r.status() >= 400) HTTP.set(tab, r.status());
      if (r.status() === 403 || r.status() === 429) throw fail('blocked');
      return { status: r.status(), text: await r.text() };
    };
    const jsonOf = (t) => { try { return JSON.parse(t); } catch (e) { return null; } };
    // Full mode: documents come with the same answers that list the products, so they are kept from those.
    const extras = new Map();
    const keep = (raws) => {
      if (!full) return;
      for (const x of Array.isArray(raws) ? raws : []) if (x && x.productId !== undefined) extras.set(cleanText(x.productId, 12), trimPowerDocs(x));
    };
    const detailOf = async (api) => {
      const r = await get(base + '/product/p-' + ENC(api.id) + '/');
      const ld = trimLd(ldFromHtml(r.text)).find((p) => p.sku || p.name) || null;
      return { status: 'ok', detail: { id: api.id, url: base + api.url, api, ld, specs: [], ...(extras.get(api.id) || {}) } };
    };
    if (q.kind === 'id') {
      const a = jsonOf((await get(base + '/api/v2/products?ids=' + ENC(q.value) + '&allowWebStatus8=true')).text);
      const api = Array.isArray(a) && a[0] ? trimPower(a[0]) : null;
      keep(a);
      return api && api.title ? detailOf(api) : { status: 'not_found' };
    }
    if (q.o) {
      // Every outlet copy of one product (the panel): by product id, else by model among the outlet list.
      const pid = /^\d{4,10}$/.test(q.o.power || '') ? q.o.power : '';
      if (pid) {
        const r = await get(base + '/api/v2/products/' + ENC(pid) + '/outlet');
        const a = r.status === 200 ? jsonOf(r.text) : null;
        if (!Array.isArray(a)) return { status: r.status === 404 ? 'not_found' : 'error', err: 'outlet list ' + r.status };
        return { status: 'ok', items: a.slice(0, 60).map(trimPowerOutlet).filter(Boolean).map((c) => ({ id: pid, url: c.url ? base + c.url : '', out: c })) };
      }
      const text = q.o.model || q.o.ean;
      if (!text) return { status: 'not_found' };
      const j2 = jsonOf((await get(powerUrl(base, text, null, 50, 0, '', true))).text);
      const model = String(q.o.model || '').toUpperCase();
      const mine = (j2 && Array.isArray(j2.products) ? j2.products : []).map(trimPower).filter((p) => p && p.oid && (!model || p.mpn.toUpperCase() === model));
      return { status: 'ok', items: mine.map((p) => ({ id: p.id, url: base + (p.ourl || p.url), api: p })) };
    }
    // Category filter (q.cat = [{ id }], descendants included by the shop): one request per id, merged by product id;
    // with several ids every list starts at 0 and the window is cut from the merged order.
    const want = P.limit ? LIM : 5;
    const catIds = q.cat && q.cat.length ? q.cat.slice(0, 24).map((c) => c.id) : [null];
    let j;
    let list;
    let pBrands = null;
    // The shop's brand filter lists every brand of the result with its count (also while one is chosen): summed over the lists.
    const pBrandsOf = (js) => {
      const sum = {};
      for (const x of js) {
        const f = x && Array.isArray(x.filters) ? x.filters.find((y) => y && y.attributeId === 'BasicBrand') : null;
        const d = f && f.valueCountDictionary && typeof f.valueCountDictionary === 'object' ? f.valueCountDictionary : {};
        for (const [k, v] of Object.entries(d).slice(0, 300)) if (typeof v === 'number') sum[k] = (sum[k] || 0) + v;
      }
      return Object.keys(sum).length ? sum : null;
    };
    if (catIds.length > 1) {
      const js = [];
      for (let i = 0; i < catIds.length; i += 6) {
        const got = await Promise.all(catIds.slice(i, i + 6).map(async (id) => jsonOf((await get(powerUrl(base, q.value, id, Math.min(100, OFF + want), 0, q.sort, q.outletOnly, q.brands))).text)));
        for (const j1 of got) if (j1 && Array.isArray(j1.products)) { js.push(j1); keep(j1.products); }
      }
      pBrands = pBrandsOf(js);
      const merged = mergeLists(js.map((x) => x.products.map(trimPower).filter((p) => p && p.title && p.id)), (p) => p.id);
      list = merged.slice(OFF, OFF + want);
      j = {
        isLastPage: js.some((x) => x.isLastPage === false) || merged.length > OFF + want ? false : true,
        totalProductCount: js.every((x) => typeof x.totalProductCount === 'number') ? js.reduce((a, x) => a + x.totalProductCount, 0) : null,
      };
    } else {
      const r = await get(powerUrl(base, q.value, catIds[0], want, OFF, q.sort, q.outletOnly, q.brands));
      j = jsonOf(r.text);
      pBrands = pBrandsOf([j]);
      keep(j && j.products);
      list = (j && Array.isArray(j.products) ? j.products : []).map(trimPower).filter((p) => p && p.title && p.id);
    }
    if (!list.length) return OFF > 0 ? { status: 'ok', items: [], more: false } : { status: 'not_found' };
    if (q.kind === 'ean') {
      for (const api of list.slice(0, 3)) {
        const d = await detailOf(api);
        if (d.detail.ld && gtin14(d.detail.ld.gtin) === q.g14) return d;
      }
      return { status: 'not_found' };
    }
    if (list.length === 1 && !LIST) return detailOf(list[0]);
    // Candidates: one batch request fills the price of those the list gave none for.
    const noPrice = list.filter((p) => p.price === null);
    if (noPrice.length) {
      const b = jsonOf((await get(base + '/api/v2/products?ids=' + noPrice.map((p) => ENC(p.id)).join(',') + '&allowWebStatus8=true').catch(() => ({ text: '' }))).text);
      for (const raw of Array.isArray(b) ? b : []) {
        const t = trimPower(raw);
        const x = t && noPrice.find((p) => p.id === t.id);
        if (x && t.price !== null) { x.price = t.price; x.previous = t.previous; x.club = t.club; }
      }
    }
    const items = list.slice(0, LIM).map((p) => ({ id: p.id, url: base + (p.ourl || p.url), api: p }));
    if (LIST && !q.outletOnly) {
      // The outlet copies of each product on this page (one small request each, in parallel, inside the deadline; a miss is left out).
      const copiesOf = async (it) => {
        try {
          const r = await get(base + '/api/v2/products/' + ENC(it.id) + '/outlet');
          const a = r.status === 200 ? jsonOf(r.text) : null;
          if (Array.isArray(a)) it.outlets = a.slice(0, 40).map(trimPowerOutlet).filter(Boolean);
        } catch (e) { /* no copies shown for this one */ }
      };
      await Promise.race([Promise.all(items.map(copiesOf)), new Promise((res) => setTimeout(res, 7000))]);
    }
    return LIST ? { status: 'ok', items, more: j && j.isLastPage === false, total: j && typeof j.totalProductCount === 'number' ? j.totalProductCount : null, ...(pBrands ? { brands: pBrands } : {}) } : { status: 'ok', items };
  };

  // ---- prisjakt.no (compare only) ----
  const prisjakt = async (tab, q) => {
    const base = 'https://www.prisjakt.no';
    const fx = (u) => fastGet(tab, base, 'www.prisjakt.no', { kind: 'ld', url: u }, q.fast);
    const searchUrl = base + '/search?query=' + ENC(q.value);
    let s = null;
    let searchTexts = null;
    // Fast path: both documents fetched on the shop's origin. A search page without any JSON-LD or title of the
    // site isn't trusted (it's rendered instead).
    const sr = await fx(searchUrl);
    if (sr && sr.s === 200 && Array.isArray(sr.ld) && sr.ld.length && /prisjakt/i.test(sr.title || '')) {
      searchTexts = sr.ld;
      s = parsePrisjakt(searchTexts, null);
    } else {
      await open(tab, searchUrl);
      if (!(await ready(tab, 'script[type="application/ld+json"]', 12000))) {
        if (await isBlocked(tab)) throw fail('blocked');
        throw fail('timeout');
      }
      searchTexts = await tab.$$eval('script[type="application/ld+json"]', (els) => els.map((e) => e.textContent || ''));
      s = parsePrisjakt(searchTexts, null);
    }
    if (!s.url || !hostOk(s.url, 'www.prisjakt.no')) return { status: 'not_found' };
    let r = s;
    const pr = await fx(s.url);
    let productTexts = pr && pr.s === 200 && Array.isArray(pr.ld) && pr.ld.length ? pr.ld : null;
    if (!productTexts) {
      await open(tab, s.url);
      if (await ready(tab, 'script[type="application/ld+json"]', 12000)) {
        productTexts = await tab.$$eval('script[type="application/ld+json"]', (els) => els.map((e) => e.textContent || ''));
      }
    }
    if (productTexts) {
      r = parsePrisjakt(searchTexts, productTexts);
      r.url = s.url;
      r.name = s.name;
    }
    return { status: 'ok', detail: { name: r.name, url: r.url, low: r.lowPrice !== null ? r.lowPrice : r.searchPrice, shops: r.offerCount } };
  };

  const SITES = { elkjop, komplett, proshop, power, prisjakt };

  const job = async (site) => {
    const started = Date.now();
    const budget = Math.max(1000, Math.min(P.perSiteMs, P.totalMs - (Date.now() - t0)));
    let tab = null;
    let timer = null;
    let out;
    try {
      tab = await ctx.newPage();
      // Only documents, scripts, styles and data are needed: skip images, media and fonts.
      await tab.route('**/*', (r) => (['image', 'media', 'font'].includes(r.request().resourceType()) ? r.abort() : r.continue())).catch(() => {});
      const query = (value) => ({
        kind: site === 'prisjakt' ? 'ean' : P.kind, value, g14: P.g14, sort: P.sort === 'price_asc' || P.sort === 'price_desc' ? P.sort : '', fast: { off: false, warm: false },
        cat: P.cats && Array.isArray(P.cats[site]) && P.cats[site].length ? P.cats[site] : null, direct: site === 'elkjop' && P.elkDirect === true,
        outletOnly: P.outletOnly === true, o: P.outletOf && typeof P.outletOf === 'object' ? P.outletOf : null,
        brands: Array.isArray(P.brands) ? P.brands.filter((b) => typeof b === 'string' && b).slice(0, 10) : [],
        bkeys: Array.isArray(P.brands) ? P.brands.map((b) => brandKey(b)).filter(Boolean).slice(0, 10) : [],
      });
      // A code the shop's search did not find is tried in its other spellings (a 12-digit UPC, an EAN-8) before "not found".
      // Elkjøp too: it lists some UPCs as 12 digits and others with a leading 0, and its search only knows the spelling listed.
      const work = (async () => {
        let r = await SITES[site](tab, query(P.value));
        if (P.kind === 'ean' && site !== 'prisjakt' && Array.isArray(P.alt)) {
          for (const v of P.alt.slice(0, 2)) {
            if (!r || r.status !== 'not_found') break;
            r = await SITES[site](tab, query(v));
          }
        }
        // A model code with a region suffix the shop does not know (OLED48B6ELC.AEU): once more without the suffix.
        if (P.kind === 'query' && site !== 'prisjakt' && r && r.status === 'not_found') {
          const base = modelBase(P.value);
          if (base) r = await SITES[site](tab, query(base));
        }
        return r;
      })();
      work.catch(() => {});
      out = await Promise.race([work, new Promise((res) => { timer = setTimeout(() => res({ status: 'timeout' }), budget); })]);
    } catch (e) {
      const msg = String(e && e.message ? e.message : e);
      if (e && e.code === 'blocked') out = { status: 'blocked' };
      else if (e && e.code === 'timeout' || /timeout/i.test(msg)) out = { status: 'timeout' };
      else out = { status: 'error', err: msg.split('\n')[0].slice(0, 160) };
    } finally {
      if (timer) clearTimeout(timer);
      if (tab) await Promise.race([tab.close().catch(() => {}), new Promise((r) => setTimeout(r, 3000))]);
    }
    out.ms = Date.now() - started;
    if (tab && out.status !== 'ok' && HTTP.has(tab)) out.http = HTTP.get(tab);
    if (tab && (FAST.has(tab) || NAV.has(tab) || API.has(tab))) {
      const quick = FAST.has(tab) || API.has(tab);
      out.via = NAV.has(tab) ? (quick ? 'mixed' : 'nav') : (API.has(tab) ? (FAST.has(tab) ? 'mixed' : 'api') : 'fetch');
    }
    return [site, out];
  };

  const names = P.prisjakt ? [...P.sites, 'prisjakt'] : P.sites;
  const done = await Promise.all(names.map(job));
  const res = { v: 1, ms: Date.now() - t0, sites: {} };
  for (const [site, out] of done) {
    if (site === 'prisjakt') res.prisjakt = out;
    else res.sites[site] = out;
  }
  // Keep the raw payload small: drop the bulky optional parts first.
  if (JSON.stringify(res).length > 60000) {
    for (const o of Object.values(res.sites)) {
      if (o.detail) { delete o.detail.specs; if (o.detail.md) o.detail.md.specs = []; if (o.detail.ld) { o.detail.ld.props = []; o.detail.ld.description = ''; } }
    }
  }
  return res;
}

const EMBEDDED = [cleanText, parseMoney, gtin14, trimLd, ldFromHtml, trimElkDyn, trimPower, trimPowerOutlet, trimPowerDocs, elkEan, parseKomplettMd, parsePrisjakt, mergeLists, brandKey, brandCanon, brandMatch, brandFacets, elkCatQuery, elkFacetFilter, algoliaBody, keyUntil, parseAlgolia, modelBase, komplettCatUrl, komplettBrandQ, proshopUrl, powerUrl, powerBrandQ, elkSortIndex, elkSortParam, elkAlgolia, elkStores, pageGet, norulesRetry, retailMain];

// P: validated parameter object (see retail.mjs). Embedded values only ever go through JSON.stringify.
export function buildRetailCode(P) {
  return `async (page) => {
const P = ${JSON.stringify(P)};
${EMBEDDED.map((f) => f.toString()).join('\n')}
return await retailMain(page, P);
}`;
}
