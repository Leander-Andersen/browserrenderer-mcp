// Merges the candidate lists of several shops into one "best overall" list. Pure logic, no DOM: the page
// (app.js) feeds it what each shop answered and renders what view() returns; test/merge.test.mjs runs it in node.
//
// Two candidates are the same product when they share a GTIN (compared as 14 digits) or a model number
// (the shop's MPN, else a model-looking word in the name, "NA352/00" and "NA352" being the same model).
// A merged row holds at most one candidate per shop; a second candidate of the same shop with the same
// model (a B-grade demo unit, a bundle) stays a row of its own.
//
// Outlet copies (used / demo units of a product, see retail.mjs normalizeCopies) are not shop entries: an item with
// used: true is one copy (or a few, one per store), an ordinary item may carry copies: [...] of its own. Copies hang
// on the row as row.copies; a copy-only row (outlet-only search, or a demo whose new product was not listed) has
// row.outletOnly and its shop chips show each shop's cheapest copy. A used item joins the row of its new product by
// EAN, model, or "<shop>:<new product's id>", never by words in the name alone.
//
// Rank: score = sum over shops of 1 / (the shop's own position of the candidate), so a product several shops
// list, and list high, comes first. Ties: more shops, then the order the rows were first seen in, so rows
// already on the screen keep their place when later answers arrive.
(() => {
  'use strict';

  const SITE_ORDER = ['elkjop', 'komplett', 'proshop', 'power'];
  const CHECKED_RANK = 100; // the rank of a shop entry that was looked up afterwards instead of found in the shop's own list
  // 8-14 digits -> 14 digits, else ''.
  const gtin14 = (s) => {
    const d = typeof s === 'string' || typeof s === 'number' ? String(s).replace(/\D/g, '') : '';
    return d.length >= 8 && d.length <= 14 ? d.padStart(14, '0') : '';
  };
  // "NA352/00" -> "NA352", "AF-131267" -> "AF131267"; '' when too short to be a model.
  const normModel = (s) => {
    if (typeof s !== 'string') return '';
    let t = s.trim().toUpperCase();
    const slash = t.indexOf('/');
    if (slash >= 4) t = t.slice(0, slash);
    t = t.replace(/\.[A-Z]{2,5}$/, ''); // the maker's market suffix: OLED48B6ELC.AEU is OLED48B6ELC
    t = t.replace(/[^A-Z0-9]/g, '');
    return t.length >= 4 ? t : '';
  };
  const UNIT = /^\d+(?:[.,]\d+)?(?:L|W|KG|G|CM|MM|M|GB|TB|MB|HZ|MAH|V|A|MP|KW|ML|CL|MIN|X|PCS|STK|PK|INCH|IN)$/i;
  const mpnOk = (m) => m.length >= 4 && (/\d/.test(m) || m.length >= 6);

  // All the keys a candidate can be matched on: ["g:<gtin14>", "m:<MODEL>", ...].
  function matchKeys(item) {
    const keys = [];
    const g = gtin14(item && item.ean);
    if (g) keys.push(`g:${g}`);
    const m = normModel(item && item.mpn);
    if (m && mpnOk(m)) keys.push(`m:${m}`);
    const name = item && typeof item.name === 'string' ? item.name : '';
    for (const raw of name.split(/[\s,;()[\]]+/)) {
      if (!/[A-Za-z]/.test(raw) || !/\d/.test(raw) || UNIT.test(raw)) continue;
      const t = normModel(raw);
      if (t && /[A-Z]/.test(t) && /\d/.test(t) && !keys.includes(`m:${t}`)) keys.push(`m:${t}`);
      if (keys.length >= 6) break;
    }
    return keys;
  }

  // "v:lg|QNED86|65": the same brand, series and size is the same TV in another variant (region letters, design character, a shop's own
  // spelling). Only a model-based reading counts (PriceSeries is optional: without it rows merge by EAN and model only).
  function seriesKey(item) {
    const S = globalThis.PriceSeries;
    const k = S && S.keyOf ? S.keyOf(item) : null;
    return k && k.how === 'model' ? `v:${k.key}|${k.size}` : '';
  }

  // The keys a used item can be matched on: the strong ones only.
  function usedKeys(item) {
    const keys = [];
    const g = gtin14(item && item.ean);
    if (g) keys.push(`g:${g}`);
    const m = normModel(item && item.mpn);
    if (m && mpnOk(m)) keys.push(`m:${m}`);
    return keys;
  }

  function createMerger() {
    const groups = new Set();
    const byKey = new Map(); // key -> Set of groups
    const seen = new Set(); // "site:id"
    const seenUrl = new Set(); // "site:url" of the new items a shop listed (a shop may list one product twice)
    let seq = 0;

    const index = (g, key) => {
      g.keys.add(key);
      if (!byKey.has(key)) byKey.set(key, new Set());
      byKey.get(key).add(g);
    };
    const hasSite = (g, site) => g.entries.some((e) => e.site === site);
    const absorb = (into, from) => {
      if (into === from || into.entries.some((e) => hasSite(from, e.site))) return false;
      into.entries.push(...from.entries);
      into.used.push(...from.used);
      for (const [k, c] of from.copies) if (!into.copies.has(k)) into.copies.set(k, c);
      for (const k of from.keys) {
        index(into, k);
        byKey.get(k).delete(from);
      }
      groups.delete(from);
      return true;
    };

    const copyOk = (c) => c && typeof c === 'object' && typeof c.price === 'number' && c.id;
    const addCopies = (g, site, list) => {
      for (const c of Array.isArray(list) ? list : []) {
        if (!copyOk(c)) continue;
        const k = `${site}:${c.id}`;
        if (!g.copies.has(k)) g.copies.set(k, { ...c, shop: site });
      }
    };
    const newGroup = () => { const g = { id: ++seq, entries: [], used: [], copies: new Map(), keys: new Set() }; groups.add(g); return g; };

    // items: [{ id, name, price, before, url, mpn, ean, brand, rank, specs?, used?, copies?, clearance? }] of one shop.
    // Returns true when anything was added.
    function add(site, items) {
      let changed = false;
      const sigs = new Set();
      for (const it of Array.isArray(items) ? items : []) {
        if (!it || typeof it.price !== 'number' || !it.id || seen.has(`${site}:${it.id}`)) continue;
        if (it.used !== true) {
          // the same listing twice (same url, else the same model, name and price): the first one stands
          const u = typeof it.url === 'string' && it.url ? `${site}:${it.url}` : '';
          const m = normModel(it.mpn);
          const sig = m ? `${m}|${String(it.name || '').toLowerCase()}|${it.price}` : '';
          if ((u && seenUrl.has(u)) || (sig && sigs.has(sig))) { seen.add(`${site}:${it.id}`); continue; }
          if (u) seenUrl.add(u);
          if (sig) sigs.add(sig);
        }
        seen.add(`${site}:${it.id}`);
        const entry = {
          site, id: String(it.id), name: String(it.name || ''), price: it.price, before: typeof it.before === 'number' ? it.before : null,
          url: it.url || '', mpn: it.mpn || '', ean: it.ean || '', brand: it.brand || '', rank: Math.max(1, Number(it.rank) || 1),
          specs: typeof it.specs === 'string' ? it.specs : '', clearance: it.clearance === true,
        };
        if (it.used === true) {
          // one outlet copy (or the copies of one record): joins its new product's row
          const copies = (Array.isArray(it.copies) ? it.copies : []).filter(copyOk);
          const keys = usedKeys(entry);
          for (const c of copies) if (c.newId) keys.push(`i:${site}:${c.newId}`);
          const cands = [];
          for (const k of keys) for (const g of byKey.get(k) || []) if (!cands.includes(g)) cands.push(g);
          let g = cands[0];
          if (g) for (const other of cands.slice(1)) absorb(g, other);
          else g = newGroup();
          g.used.push(entry);
          addCopies(g, site, copies);
          for (const k of keys) index(g, k);
          changed = true;
          continue;
        }
        const keys = matchKeys(entry);
        const sk = seriesKey(entry);
        if (sk) keys.push(sk);
        const cands = [];
        for (const k of keys) for (const g of byKey.get(k) || []) if (!cands.includes(g) && !hasSite(g, site)) cands.push(g);
        // the copy-only row of this product (a demo unit seen before its new product) joins by id too
        const idKey = `i:${site}:${entry.id}`;
        for (const g of byKey.get(idKey) || []) if (!cands.includes(g) && !hasSite(g, site)) cands.push(g);
        let g = cands[0];
        if (g) for (const other of cands.slice(1)) absorb(g, other);
        else g = newGroup();
        g.entries.push(entry);
        addCopies(g, site, it.copies);
        for (const k of keys) index(g, k);
        index(g, idKey);
        changed = true;
      }
      return changed;
    }

    // Attach one shop's answer to an existing row (the page's "Check other shops": the shop sells the product but ranked it
    // below its search window). item as in add(); the row keeps one entry per shop, so a shop already on the row is refused.
    // The entry is ranked far down (it adds almost nothing to the row's score and never names the row), is marked checked,
    // and its id is remembered so a later page of that shop's own search does not list the product a second time.
    // -> true when the entry was attached.
    function attach(rowId, site, item) {
      let g = null;
      for (const x of groups) if (x.id === rowId) { g = x; break; }
      if (!g || !item || typeof item.price !== 'number' || !item.id || hasSite(g, site) || seen.has(`${site}:${item.id}`)) return false;
      seen.add(`${site}:${item.id}`);
      const entry = {
        site, id: String(item.id), name: String(item.name || ''), price: item.price, before: typeof item.before === 'number' ? item.before : null,
        url: item.url || '', mpn: item.mpn || '', ean: item.ean || '', brand: item.brand || '', rank: CHECKED_RANK,
        specs: '', clearance: false, checked: true,
      };
      g.entries.push(entry);
      for (const k of matchKeys(entry)) index(g, k);
      index(g, `i:${site}:${entry.id}`);
      const sk = seriesKey(entry);
      if (sk) index(g, sk);
      return true;
    }

    // Rows, best first.
    function view() {
      const rows = [];
      for (const g of groups) {
        const outletOnly = g.entries.length === 0;
        const byRank = [...(outletOnly ? g.used : [...g.entries, ...g.used])].sort((a, b) => a.rank - b.rank || SITE_ORDER.indexOf(a.site) - SITE_ORDER.indexOf(b.site));
        // a copy-only row shows each shop's cheapest copy as that shop's chip
        let shopList = g.entries;
        if (outletOnly) {
          const best = new Map();
          for (const e of g.used) if (!best.has(e.site) || e.price < best.get(e.site).price) best.set(e.site, e);
          shopList = [...best.values()];
        }
        const shops = [...shopList].sort((a, b) => a.price - b.price || SITE_ORDER.indexOf(a.site) - SITE_ORDER.indexOf(b.site));
        const cheapest = shops[0];
        // the chip copy of a new product (its cheapest outlet article, no store) is dropped when the records of that article are known
        const all = [...g.copies.values()];
        const detailed = (c) => all.some((o) => o !== c && o.shop === c.shop && String(o.id).startsWith(`${c.id}@`));
        const copies = all.filter((c) => !(c.store === null && !String(c.id).includes('@') && detailed(c))).sort((a, b) => a.price - b.price || SITE_ORDER.indexOf(a.shop) - SITE_ORDER.indexOf(b.shop));
        let outlet = null;
        if (copies.length) {
          const c = copies[0];
          const same = g.entries.find((e) => e.site === c.shop);
          const np = typeof c.newPrice === 'number' ? c.newPrice : same ? same.price : (g.entries.length ? Math.min(...g.entries.map((e) => e.price)) : null);
          outlet = { price: c.price, site: c.shop, newPrice: np, pct: typeof np === 'number' && np > c.price ? Math.round((1 - c.price / np) * 100) : null, count: copies.length };
        }
        const refs = {};
        for (const e of g.entries) refs[e.site] = e.id;
        for (const c of copies) if (c.newId && !refs[c.shop]) refs[c.shop] = c.newId;
        let ean = '';
        // a new product's own code first: an outlet copy may still carry an older one
        for (const e of outletOnly ? byRank : [...byRank.filter((x) => g.entries.includes(x)), ...byRank]) if (gtin14(e.ean)) { ean = e.ean.replace(/\D/g, ''); break; }
        rows.push({
          id: g.id,
          name: byRank[0].name,
          brand: (byRank.find((e) => e.brand) || {}).brand || '',
          mpn: (byRank.find((e) => e.mpn) || {}).mpn || '',
          ean,
          // the normalised model numbers the row's shops give (their mpn fields only, never words of a name): what a model-number check must match
          // each shop's own variant code when the shops print different ones: [{ site, mpn }]
          variants: new Set(g.entries.map((e) => normModel(e.mpn)).filter(Boolean)).size > 1 ? g.entries.filter((e) => e.mpn).map((e) => ({ site: e.site, mpn: e.mpn })) : [],
          models: [...new Set(g.entries.map((e) => normModel(e.mpn)).filter((m) => m && mpnOk(m)))],
          price: cheapest.price,
          before: cheapest.before,
          cheapest: cheapest.site,
          shops,
          score: [...g.entries, ...g.used].reduce((s, e) => s + 1 / e.rank, 0),
          copies, outlet, outletOnly, refs, clearance: g.entries.some((e) => e.clearance),
        });
      }
      rows.sort((a, b) => b.score - a.score || b.shops.length - a.shops.length || a.id - b.id);
      return rows;
    }

    return { add, attach, view, size: () => groups.size };
  }

  globalThis.PriceMerge = { createMerger, matchKeys, normModel, gtin14 };
})();
