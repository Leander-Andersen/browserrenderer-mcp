// Series of one model in several sizes: a Samsung S95F OLED is the same TV as 55", 65", 77" and 83". Pure logic, no DOM:
// the page (app.js) hands it the merged rows and renders what build() returns; test/series.test.mjs runs it in node.
//
// keyOf(item) reads { brand, series, size } from the model number first (every maker encodes the size and the series in
// it: TQ55S95FATXXC, OLED55C54LA, K-55XR80, 55C8K, 55OLED809/12 ...), the name second (the name minus its size, year and
// colour must be the same words, and must hold a series code). It is conservative: two different series never share a
// key, and what it cannot read has no key at all (accessories, soundbars, unknown brands and plain names stay rows).
// build(rows) folds the rows that share a key into one series unit when at least two sizes are present.
(() => {
  'use strict';

  const BRANDS = {
    samsung: 'Samsung', lg: 'LG', sony: 'Sony', tcl: 'TCL', philips: 'Philips', hisense: 'Hisense', sharp: 'Sharp',
    panasonic: 'Panasonic', xiaomi: 'Xiaomi', loewe: 'Loewe', grundig: 'Grundig', toshiba: 'Toshiba', jvc: 'JVC',
  };
  const ALIAS = { 'samsung electronics': 'samsung', 'lg electronics': 'lg', 'sony bravia': 'sony', 'tcl electronics': 'tcl' };
  const SIZE_MIN = 19; const SIZE_MAX = 110;
  const STD_SIZES = [24, 27, 32, 34, 40, 42, 43, 48, 49, 50, 55, 58, 65, 70, 75, 77, 83, 85, 86, 98, 100];

  // things that carry a TV's model number or size in the name but are not a TV
  const ACCESSORY = /fjernkontroll|veggfeste|veggbrakett|brakett|tv-?benk|tv-?bord|tv-?møbel|tv-?mobel|soundbar|lydplanke|høyttaler|speaker|wall ?mount|remote|\bstand\b|\bkabel\b|\bcable\b|\bantenne\b|gulvstativ|\bmount\b|skjermbeskytter|screen protector|\bfeste\b|\bbatteri\b|\badapter\b|\bdeksel\b|\bcover\b|\bholder\b|\bstativ\b|\bwebcam\b|\bprojektor\b|\bprojector\b|mediaspiller|\bdongle\b|\bstick\b/i;
  const SCREEN = /\btv\b|fjernsyn|\boled\b|\bqled\b|\bqned\b|\buhd\b|\bled\b|\blcd\b|\b4k\b|\b8k\b|skjerm|monitor|\bnanocell\b/i;
  const NOISE = new Set([
    'tv', 'smart', 'tommer', 'tomme', 'tommers', 'inch', 'inches', 'in', '4k', '8k', 'uhd', 'hdr', 'hdr10', 'hdr10+', 'dolby', 'atmos', 'vision', 'led', 'lcd',
    'sort', 'svart', 'black', 'grå', 'gra', 'grey', 'gray', 'hvit', 'white', 'sølv', 'solv', 'silver', 'titan', 'titanium', 'blå', 'blue', 'carbon', 'cm',
    'fjernsyn', 'med', 'with', 'og', 'and', 'ultra', 'hd', 'full', 'google', 'webos', 'tizen', 'android', 'roku', 'vidaa', 'fire', 'smart-tv', 'tv-apparat',
    '2020', '2021', '2022', '2023', '2024', '2025', '2026', '2027',
  ]);
  const PANELS = [[/qd-?oled/i, 'QD-OLED'], [/\boled\b/i, 'OLED'], [/neo\s?qled/i, 'Neo QLED'], [/\bqled\b/i, 'QLED'], [/mini[\s-]?led/i, 'Mini LED'], [/\bqned\b/i, 'QNED'], [/nanocell/i, 'NanoCell']];

  const inRange = (n) => Number.isFinite(n) && n >= SIZE_MIN && n <= SIZE_MAX;
  function snapCm(cm) {
    const inch = cm / 2.54;
    const near = STD_SIZES.reduce((a, b) => (Math.abs(b - inch) < Math.abs(a - inch) ? b : a));
    return Math.abs(near - inch) <= 1 ? near : Math.round(inch);
  }

  function brandOf(item) {
    const raw = String((item && item.brand) || '').trim().toLowerCase();
    const a = ALIAS[raw] || raw;
    if (BRANDS[a]) return a;
    const first = String((item && item.name) || '').trim().split(/[\s,]+/)[0].toLowerCase();
    return BRANDS[first] ? first : '';
  }

  // Model tokens, upper case, cut at "/" ("55OLED809/12" -> "55OLED809").
  const tok = (s) => {
    let t = String(s || '').trim().toUpperCase().replace(/[“”"″']/g, '');
    const slash = t.indexOf('/');
    if (slash >= 4) t = t.slice(0, slash);
    return t;
  };
  const SIZE_FIRST = /^(\d{2,3})([A-Z]{1,2}\d{1,3}[A-Z]{0,3})$/; // TCL 55C8K, Hisense 55U7NQ, 65E7Q

  // One parser per maker: token -> { size, series } or null. Every parser is anchored on the whole token.
  const PARSERS = {
    samsung(t) {
      let m = /^(?:TQ|TU|QE|UE|GQ|QN|UN|QA|HG)(\d{2,3})([A-Z]{1,4})(\d{1,4})(?:([A-Z])(?=[A-Z]|$))?/.exec(t);
      if (m) {
        const digits = m[3];
        // a letter after four digits belongs to the version, not the series (DU8005K -> DU8005)
        return { size: +m[1], series: m[2] + digits + (digits.length < 4 && m[4] ? m[4] : '') };
      }
      m = /^(?:LS(\d{2})([A-Z]{2}\d{3})[A-Z]|S(\d{2})([A-Z]{2}\d{3})[A-Z]{2}$)/.exec(t); // monitors: LS27DG502EUXEN, S27DG602SU
      return m ? { size: +(m[1] || m[3]), series: m[2] || m[4] } : null;
    },
    lg(t) {
      let m = /^OLED(\d{2,3})([A-Z])(\d)/.exec(t);
      if (m) return { size: +m[1], series: m[2] + m[3] };
      m = /^(\d{2,3})(QNED|NANO|UT|UR|UQ|UP|QNED)(\d{2})/.exec(t);
      if (m) return { size: +m[1], series: m[2] + m[3] };
      m = /^(\d{2})([A-Z]{2}\d{2,3}[A-Z]{0,2})(?:[-.][A-Z0-9]{1,4})*$/.exec(t); // monitors: 27GR95QE-B, 27GX704A-B.AEU
      return m ? { size: +m[1], series: m[2] } : null;
    },
    sony(t) {
      const m = /^(?:KD|KE|XRM|XR|K)-?(\d{2,3})([A-Z]{1,3}\d{2}[A-Z]{0,2})/.exec(t);
      return m ? { size: +m[1], series: m[2] } : null;
    },
    tcl(t) { const m = SIZE_FIRST.exec(t); return m ? { size: +m[1], series: m[2] } : null; },
    hisense(t) { const m = SIZE_FIRST.exec(t); return m ? { size: +m[1], series: m[2] } : null; },
    philips(t) {
      let m = /^(\d{2,3})(OLED\d{3}|PUS\d{4}|PML\d{4}|PHS\d{4}|PFS\d{4}|PUT\d{4})$/.exec(t);
      if (m) return { size: +m[1], series: m[2] };
      m = /^(\d{2})([A-Z]\d[A-Z]\d{3,4})[A-Z]{0,2}$/.exec(t); // monitors: 27M1N3200ZS
      return m ? { size: +m[1], series: m[2] } : null;
    },
    sharp(t) { const m = /^(?:4T-C)?(\d{2,3})([A-Z]{2}\d{3,4}[A-Z]?)$/.exec(t); return m ? { size: +m[1], series: m[2] } : null; },
    panasonic(t) { const m = /^(?:TX|TH|TN|TV)-?(\d{2,3})([A-Z]{1,3}\d{2,4}[A-Z]?)/.exec(t); return m ? { size: +m[1], series: m[2] } : null; },
  };

  // Size from the words of a name ("55\"", "55 tommer", "55-inch", "139 cm"): { size, rest } with the size words removed.
  function nameSize(name) {
    const forms = [
      [/(\d{2,3})\s?(?:"|”|″|''|’’)/, (m) => +m[1]],
      [/(\d{2,3})\s?-?\s?(?:tommers?|tomme|tomms?|inch|in)\b/i, (m) => +m[1]],
      [/(\d{2,3})\s?cm\b/i, (m) => snapCm(+m[1])],
    ];
    for (const [re, f] of forms) {
      const m = re.exec(name);
      if (m) { const size = f(m); if (inRange(size)) return { size, rest: name.replace(re, ' ') }; }
    }
    return null;
  }
  const isCode = (w) => /^[a-zæøå]{1,5}\d{1,4}[a-zæøå]{0,3}$/i.test(w) && !NOISE.has(w);
  const yearOf = (s) => { const m = /\b(20[12]\d)\b/.exec(s || ''); return m ? m[1] : ''; };

  function parseTokens(brand, tokens) {
    const p = PARSERS[brand];
    if (!p) return null;
    for (const raw of tokens) {
      const t = tok(raw);
      if (t.length < 5) continue;
      const r = p(t);
      if (r && inRange(r.size)) return r;
    }
    return null;
  }

  // item: { name, mpn, brand, shops?: [{ name, mpn }] } (a merged row, or one shop's candidate).
  // -> { key, brand, series, size, how } or null.
  function keyOf(item) {
    if (!item || typeof item !== 'object') return null;
    const names = [String(item.name || '')];
    const mpns = [item.mpn];
    for (const e of Array.isArray(item.shops) ? item.shops : []) { names.push(String((e && e.name) || '')); mpns.push(e && e.mpn); }
    const all = names.join(' ');
    if (ACCESSORY.test(names[0])) return null;
    const brand = brandOf(item);
    if (!brand) return null;
    if (!SCREEN.test(all) && !mpns.some(Boolean)) return null;
    const tokens = [...mpns.filter(Boolean)];
    for (const n of names) for (const w of n.split(/[\s,;()[\]]+/)) if (/\d/.test(w) && /[A-Za-z]/.test(w)) tokens.push(w);
    const hit = parseTokens(brand, tokens);
    if (hit) return { key: `${brand}|${hit.series}`, brand, series: hit.series, size: hit.size, how: 'model' };
    // the name: same words once the size, the year and the colour are taken out
    if (!SCREEN.test(names[0])) return null;
    const ns = nameSize(names[0]);
    if (!ns) return null;
    const words = ns.rest.toLowerCase().replace(/[(),;]/g, ' ').split(/\s+/).filter(Boolean)
      .filter((w) => w !== brand && !NOISE.has(w) && !/^\d{1,3}$/.test(w));
    const rest = [...new Set(words)];
    if (rest.length > 8 || !rest.some(isCode)) return null;
    const code = rest.find(isCode);
    return { key: `${brand}|~${[...rest].sort().join(" ")}`, brand, series: code.toUpperCase(), size: ns.size, how: 'name' };
  }

  function panelOf(texts) {
    for (const [re, label] of PANELS) if (texts.some((t) => re.test(t))) return label;
    return '';
  }
  // "Samsung S95F OLED (2025)"
  function titleOf(brand, series, members) {
    const texts = [];
    for (const m of members) { texts.push(m.name); for (const e of m.shops || []) texts.push(e.name); }
    const panel = panelOf(texts);
    const year = texts.map(yearOf).find(Boolean) || '';
    return [BRANDS[brand] || brand, series, panel].filter(Boolean).join(' ') + (year ? ` (${year})` : '');
  }

  // The size shown first: 55" if there is one, else the nearest to 55 (a tie goes to the smaller).
  function defaultSize(sizes, pref = 55) {
    let best = null;
    for (const s of sizes) if (best === null || Math.abs(s - pref) < Math.abs(best - pref) || (Math.abs(s - pref) === Math.abs(best - pref) && s < best)) best = s;
    return best;
  }

  // rows (best first, as PriceMerge.view() gives them) -> units in the same order, a series standing where its first row stood:
  //   { type: 'row', row } | { type: 'series', key, brand, series, title, sizes: [n...], members: [{ size, row }], row0 }
  // Only rows with a key, no outlet-only rows, and at least two different sizes make a series; of two rows of the same
  // size the better ranked joins the series and the other stays a row of its own.
  function build(rows) {
    const bySeries = new Map();
    const info = new Map();
    for (const r of rows) {
      const k = r && !r.outletOnly ? keyOf(r) : null;
      info.set(r, k);
      if (!k) continue;
      if (!bySeries.has(k.key)) bySeries.set(k.key, new Map());
      const sizes = bySeries.get(k.key);
      if (!sizes.has(k.size)) sizes.set(k.size, r);
    }
    const units = [];
    const placed = new Set();
    for (const r of rows) {
      const k = info.get(r);
      const sizes = k && bySeries.get(k.key);
      if (!sizes || sizes.size < 2) { units.push({ type: 'row', row: r }); continue; }
      if (sizes.get(k.size) !== r) { units.push({ type: 'row', row: r }); continue; }
      if (placed.has(k.key)) continue;
      placed.add(k.key);
      const members = [...sizes].map(([size, row]) => ({ size, row })).sort((a, b) => a.size - b.size);
      units.push({
        type: 'series', key: `s:${k.key}`, brand: k.brand, series: k.series, sizes: members.map((m) => m.size), members,
        title: titleOf(k.brand, k.series, members.map((m) => m.row)),
      });
    }
    return units;
  }

  globalThis.PriceSeries = { keyOf, build, defaultSize, titleOf, nameSize };
})();
