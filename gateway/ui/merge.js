// Merges the candidate lists of several shops into one "best overall" list. Pure logic, no DOM: the page
// (app.js) feeds it what each shop answered and renders what view() returns; test/merge.test.mjs runs it in node.
//
// Two candidates are the same product when they share a GTIN (compared as 14 digits) or a model number
// (the shop's MPN, else a model-looking word in the name, "NA352/00" and "NA352" being the same model).
// A merged row holds at most one candidate per shop; a second candidate of the same shop with the same
// model (a B-grade demo unit, a bundle) stays a row of its own.
//
// Rank: score = sum over shops of 1 / (the shop's own position of the candidate), so a product several shops
// list, and list high, comes first. Ties: more shops, then the order the rows were first seen in, so rows
// already on the screen keep their place when later answers arrive.
(() => {
  'use strict';

  const SITE_ORDER = ['elkjop', 'komplett', 'proshop', 'power'];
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

  function createMerger() {
    const groups = new Set();
    const byKey = new Map(); // key -> Set of groups
    const seen = new Set(); // "site:id"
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
      for (const k of from.keys) {
        index(into, k);
        byKey.get(k).delete(from);
      }
      groups.delete(from);
      return true;
    };

    // items: [{ id, name, price, before, url, mpn, ean, brand, rank, specs? }] of one shop. Returns true when anything was added.
    function add(site, items) {
      let changed = false;
      for (const it of Array.isArray(items) ? items : []) {
        if (!it || typeof it.price !== 'number' || !it.id || seen.has(`${site}:${it.id}`)) continue;
        seen.add(`${site}:${it.id}`);
        const entry = {
          site, id: String(it.id), name: String(it.name || ''), price: it.price, before: typeof it.before === 'number' ? it.before : null,
          url: it.url || '', mpn: it.mpn || '', ean: it.ean || '', brand: it.brand || '', rank: Math.max(1, Number(it.rank) || 1),
          specs: typeof it.specs === 'string' ? it.specs : '',
        };
        const keys = matchKeys(entry);
        const cands = [];
        for (const k of keys) for (const g of byKey.get(k) || []) if (!cands.includes(g) && !hasSite(g, site)) cands.push(g);
        let g = cands[0];
        if (g) for (const other of cands.slice(1)) absorb(g, other);
        else { g = { id: ++seq, entries: [], keys: new Set() }; groups.add(g); }
        g.entries.push(entry);
        for (const k of keys) index(g, k);
        changed = true;
      }
      return changed;
    }

    // Rows, best first.
    function view() {
      const rows = [];
      for (const g of groups) {
        const byRank = [...g.entries].sort((a, b) => a.rank - b.rank || SITE_ORDER.indexOf(a.site) - SITE_ORDER.indexOf(b.site));
        const shops = [...g.entries].sort((a, b) => a.price - b.price || SITE_ORDER.indexOf(a.site) - SITE_ORDER.indexOf(b.site));
        const cheapest = shops[0];
        let ean = '';
        for (const e of byRank) if (gtin14(e.ean)) { ean = e.ean.replace(/\D/g, ''); break; }
        rows.push({
          id: g.id,
          name: byRank[0].name,
          brand: (byRank.find((e) => e.brand) || {}).brand || '',
          mpn: (byRank.find((e) => e.mpn) || {}).mpn || '',
          ean,
          price: cheapest.price,
          before: cheapest.before,
          cheapest: cheapest.site,
          shops,
          score: g.entries.reduce((s, e) => s + 1 / e.rank, 0),
        });
      }
      rows.sort((a, b) => b.score - a.score || b.shops.length - a.shops.length || a.id - b.id);
      return rows;
    }

    return { add, view, size: () => groups.size };
  }

  globalThis.PriceMerge = { createMerger, matchKeys, normModel, gtin14 };
})();
