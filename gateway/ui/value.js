// Value score for the merged list: what a product's specs are worth per krone, and the list sorting that uses it.
// Pure logic, no DOM, no AI: the page (app.js) calls it and test/value.test.mjs runs it in node. Everything is
// deterministic, so the breakdown the page shows ("why 7.4 pts?") is exactly the arithmetic done here.
//
// Specs come from text the shops already put in the search results: the product NAME ("27" QHD 180 Hz OLED"),
// plus a short spec text some shops send with the hit (Komplett description, Proshop card text, Power sales
// arguments, Elkjøp attributes). Nothing is fetched per product.
//
//   score  = sum of the part points below (0..100 for monitors and TVs)
//   value  = score / price * 1000      "points per 1 000 kr"          (monitors, TVs: higher is better)
//   value  = price / capacity          "kr per TB / GB / 1 000 mAh"   (storage, RAM, power banks: lower is better)
(() => {
  'use strict';

  // ======================= WEIGHTS: tune the scoring here =======================
  // Points each part can earn at most. A part that is unknown from the text earns 0 (and says "unknown").
  const WEIGHTS = {
    monitor: {
      res: 30,   // pixel count, log-scaled: 1 MP -> 0, FHD 2.1 MP -> 34 %, QHD 3.7 MP -> 62 %, 4K 8.3 MP and up -> 100 %
      hz: 25,    // log-scaled 60 Hz -> 0 % ... 240 Hz -> 100 %; above 240 Hz only a quarter of a step per doubling (cap 130 %)
      panel: 20, // see PANEL_MONITOR below
      size: 10,  // 27-32" (34-49" when ultrawide) -> 100 %, smaller and bigger fall off
      hdr: 8,    // see HDR_LEVEL below
      resp: 4,   // response time: <=1 ms 100 %, 2 ms 80 %, 4 ms 50 %, 5 ms 40 %, 8 ms and up 10 %
      usbc: 2,   // USB-C / Thunderbolt input
      kvm: 1,    // built-in KVM switch
    },
    tv: {
      size: 30,  // 32" -> 0 %, 85" and up -> 100 %, linear
      res: 20,   // see TV_RES below
      panel: 25, // see PANEL_TV below
      hz: 12,    // 50/60 Hz 30 %, 100/120 Hz 80 %, 144 Hz and up 100 %
      hdr: 13,   // formats: Dolby Vision 40 %, HDR10+ 30 %, HDR10 20 %, HLG 10 % (sum capped at 100 %)
    },
    // score / price * 1000 minus this many points first (0 = plain score per krone; raise it to stop
    // the cheapest, worst panels from topping the list)
    valueBaseline: { monitor: 0, tv: 0 },
  };
  // Share of the part's weight each panel type earns (0..1)
  const PANEL_MONITOR = { 'QD-OLED': 1, OLED: 1, 'Mini-LED': 0.85, IPS: 0.7, QLED: 0.65, VA: 0.5, TN: 0.3 };
  const PANEL_TV = { 'QD-OLED': 1, OLED: 1, 'Mini-LED': 0.85, QLED: 0.6, LED: 0.4 };
  const HDR_LEVEL = { trueblack: 1, 1400: 1, 1000: 0.9, 600: 0.7, 500: 0.55, 400: 0.4, 0: 0.2 }; // 0 = "HDR"/"HDR10" without a level
  const TV_RES = { '8K': 1, '4K': 0.9, QHD: 0.5, FHD: 0.3, HD: 0.1 };
  const TV_HDR = { dv: 0.4, hdr10p: 0.3, hdr10: 0.2, hlg: 0.1 };
  // ==============================================================================

  const KIND_LABEL = { monitor: 'Monitor', tv: 'TV', ssd: 'SSD', hdd: 'HDD', sd: 'Memory card', usb: 'USB stick', ram: 'RAM', powerbank: 'Power bank' };
  // Which kinds a unified category id can hold (the Value sort is enabled when every checked category is here).
  const CATEGORY_KINDS = { monitors: ['monitor'], tvs: ['tv'], storage: ['ssd', 'hdd', 'sd', 'usb'], ram: ['ram'], 'chargers-powerbanks': ['powerbank'] };
  const POINT_KINDS = ['monitor', 'tv'];
  const num = (s) => Number(String(s).replace(',', '.'));
  const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
  const r1 = (x) => Math.round(x * 10) / 10;

  // "27” QHD" -> `27" qhd`: one spelling for quotes, times and spaces, lower case.
  const norm = (s) => String(s == null ? '' : s)
    .replace(/[   ]/g, ' ').replace(/[“”″ʺ‶]/g, '"').replace(/[‘’′´`]/g, "'")
    .replace(/[×]/g, 'x').toLowerCase();

  // ---------------- parsing ----------------
  const RES_NAMED = [
    [/\b(?:uwqhd\+?|wqhd\+)\b/, [3440, 1440]], [/\buwfhd\b|\bwfhd\b/, [2560, 1080]], [/\b(?:wqhd|qhd|1440p|2k)\b/, [2560, 1440]],
    [/\b(?:4k|uhd|ultra ?hd|2160p)\b/, [3840, 2160]], [/\b8k\b/, [7680, 4320]], [/\b(?:5k2k|wuhd)\b/, [5120, 2160]], [/\bdqhd\b/, [5120, 1440]], [/\b5k\b/, [5120, 2880]],
    [/\b(?:fhd|full ?hd|1080p)\b/, [1920, 1080]], [/\bwuxga\b/, [1920, 1200]], [/\b(?:hd ready|720p)\b/, [1280, 720]],
  ];
  const sizeOf = (t) => {
    const m = /(?:^|[^\d.,x])(\d{2}(?:[.,]\d)?)\s*(?:"|''|-?\s?tommer?s?\b|-?\s?inch\b|-?\s?in\b(?!\w))/.exec(t)
      || /\b(\d{2}(?:[.,]\d)?)\s*(?:"|'')/.exec(t);
    const v = m ? num(m[1]) : 0;
    return v >= 10 && v <= 120 ? v : 0;
  };
  // [w, h, explicit]: explicit = written as 2560x1440 (beats a name like "HD Ready" or "QHD" from another text)
  const resOf = (t) => {
    for (const m of t.matchAll(/(\d{3,4})\s*(?:x|\*)\s*(\d{3,4})/g)) {
      const w = Number(m[1]); const h = Number(m[2]);
      if (w >= 1000 && h >= 500 && w / h >= 1.2 && w / h <= 4 && w <= 8000) return [w, h, true];
    }
    for (const [re, wh] of RES_NAMED) if (re.test(t)) return [wh[0], wh[1], false];
    return null;
  };
  const hzOf = (t, max) => {
    let best = 0;
    for (const m of t.matchAll(/(\d{2,3})\+?\s*-?\s*hz\b/g)) { const v = Number(m[1]); if (v >= 50 && v <= max && v > best) best = v; }
    return best;
  };
  const panelOf = (t, tv) => {
    if (/\bqd[- ]?oled\b|\bsqd\b|quantum ?dot ?oled/.test(t) && /oled/.test(t)) return 'QD-OLED';
    if (/\boled\b|\bwoled\b/.test(t)) return 'OLED';
    if (/\bmini[- ]?led\b|\bmqled\b|\bneo qled\b|\bmini led\b/.test(t)) return 'Mini-LED';
    if (/\bips\b|\bnano ?ips\b|\bfast ?ips\b/.test(t)) return tv ? 'LED' : 'IPS';
    if (/\bqled\b|\bqd[- ]?led\b|\bquantum dot\b|\bqned\b|\bnanocell\b/.test(t)) return 'QLED';
    if (/\bh?va\b|\bfast va\b/.test(t) && !tv) return 'VA';
    if (/\btn\b/.test(t) && !tv) return 'TN';
    if (tv && /\bled\b|\bdirekte led\b|\bcrystal\b/.test(t)) return 'LED';
    return '';
  };
  const hdrMon = (t) => {
    if (/true ?black/.test(t)) return 'trueblack';
    let m = /displayhdr\s*(?:true ?black\s*)?(\d{3,4})/.exec(t) || /\bhdr\s?(\d{3,4})\b/.exec(t);
    if (m) {
      const n = Number(m[1]);
      if (n >= 1400) return 1400;
      if (n >= 1000) return 1000;
      if (n >= 600) return 600;
      if (n >= 500) return 500;
      if (n >= 400) return 400;
    }
    return /\bhdr\b|\bhdr10\b/.test(t) ? 0 : null;
  };
  const respOf = (t) => {
    let best = 0;
    for (const m of t.matchAll(/(\d{1,2}(?:[.,]\d{1,2})?)\s*ms\b/g)) { const v = num(m[1]); if (v > 0 && v <= 20 && (!best || v < best)) best = v; }
    return best;
  };

  // Parse the display-ish facts out of one text. Missing = 0 / null / ''.
  function parseDisplay(text, tv) {
    const t = norm(text);
    const out = { size: sizeOf(t), res: resOf(t), hz: hzOf(t, tv ? 240 : 600), panel: panelOf(t, tv) };
    if (tv) {
      const hdr = { dv: /dolby ?vision/.test(t), hdr10p: /hdr ?10\s?(?:\+|plus)/.test(t), hdr10: /\bhdr10\b|\bhdr\b/.test(t), hlg: /\bhlg\b/.test(t) };
      out.hdr = hdr.dv || hdr.hdr10p || hdr.hdr10 || hdr.hlg ? hdr : null;
    } else {
      out.hdr = hdrMon(t);
      out.resp = respOf(t);
      out.curved = /\bcurved\b|\bbuet\b|\bkurvet\b|\b\d{3,4}r\b/.test(t);
      out.usbc = /usb[- ]?c\b|thunderbolt/.test(t);
      out.kvm = /\bkvm\b/.test(t);
    }
    return out;
  }

  // "2x16GB" -> 32, "1 TB" -> 1000 (GB), "1000GB" -> 1000. Returns GB or 0.
  function capacityGb(t) {
    const kit = /(\d{1,2})\s*x\s*(\d{1,3})\s*gb\b/.exec(t);
    if (kit) return Number(kit[1]) * Number(kit[2]);
    let best = 0;
    for (const m of t.matchAll(/(\d{1,4}(?:[.,]\d{1,2})?)\s*(tb|gb)\b/g)) {
      const v = num(m[1]) * (m[2] === 'tb' ? 1000 : 1);
      if (v > 0) { best = v; break; }
    }
    return best;
  }
  const mahOf = (t) => {
    const m = /(\d{1,3}(?:[ .]?\d{3})|\d{3,6})\s*mah\b/.exec(t);
    if (m) return Number(m[1].replace(/[ .]/g, ''));
    const a = /(\d{1,3}(?:[.,]\d)?)\s*ah\b/.exec(t);
    return a ? Math.round(num(a[1]) * 1000) : 0;
  };

  // The kind of an item: from its name/text, helped by the category ids that were searched (hint: array of ids).
  const ACCESSORY = /forsikring|veggfeste|wall ?mount|stativ|\barm\b|holder|kabel\b|cable|adapter|deksel|\bcase\b|fjernkontroll|remote|beskytter|protector|skjermfilter|brakett|bracket|\bstand\b|sokkel|tilbeh|hylle|\bmount\b|dockingstasjon|\b3 ?-?\s?[åa]r\b/;
  const ENCLOSURE = /\d-?bay\b|nasync|network storage|nas[- ]?(?:server|enclosure)|\bdock\b|kloner|duplicator|\bdas\b|raid[- ]?(?:enclosure|box)|\bunas\b/;
  // One text -> the storage/RAM/power bank kind it names, or ''.
  function unitKind(t) {
    if (ENCLOSURE.test(t)) return '';
    if (/power ?bank|powerbank|batteribank|ekstern(?:t)? batteri/.test(t) && mahOf(t)) return 'powerbank';
    if (/micro[- ]?sd|sdxc|sdhc|\bsd[- ]?kort|minnekort|memory card/.test(t) && capacityGb(t)) return 'sd';
    if (/usb[- ]?(?:minne|flash|stick|pen|pinne)|minnepenn|minnepinn|flash ?drive|memory stick|jumpdrive|\bdatatraveler|\bcruzer|\bflashminne/.test(t) && capacityGb(t)) return 'usb';
    if (/\bram\b|\bddr[2-5]\b|\bdimm\b/.test(t) && !/\bssd\b|nvme|m\.2|grafikk|graphics/.test(t) && capacityGb(t)) return 'ram';
    if (/\bssd\b|nvme|m\.2|solid state/.test(t) && capacityGb(t)) return 'ssd';
    if (/harddisk|hard ?drive|\bhdd\b|barracuda|ironwolf|\bwd (?:red|blue|black|purple)|ultrastar|skyhawk/.test(t) && capacityGb(t)) return 'hdd';
    return '';
  }
  function kindOf(name, text, hint) {
    const n = norm(name);
    const t = n + ' ' + norm(text);
    const kinds = new Set();
    for (const id of Array.isArray(hint) ? hint : []) for (const k of CATEGORY_KINDS[id] || []) kinds.add(k);
    // storage, RAM, power banks: what the name says first, then the short description
    const uk = unitKind(n) || unitKind(t);
    if (uk && (!kinds.size || kinds.has(uk))) return uk;
    const isTv = /(?:^|[^a-z])tv(?:$|[^a-z])|fjernsyn|television/.test(n) && !/tv[- ]?(?:boks|box|stick|feste|stativ|bord|benk|skap)|projektor|soundbar/.test(n);
    const size = sizeOf(t);
    if (isTv && size >= 24 && (!kinds.size || kinds.has('tv'))) return 'tv';
    if (kinds.has('tv') && !kinds.has('monitor') && size >= 24 && !ACCESSORY.test(n)) return 'tv';
    const monWord = /\bmonitor\b|\bskjerm\b|\bdisplay\b|gaming-?skjerm|spillskjerm/.test(n);
    if ((monWord || kinds.has('monitor')) && !isTv && !ACCESSORY.test(n) && (!kinds.size || kinds.has('monitor'))) return size || resOf(t) ? 'monitor' : '';
    return '';
  }

  // Parse the specs of one item for its kind. sources = [name, specsText, ...]; the first source that knows a fact wins.
  function parseKind(kind, sources) {
    const list = sources.map(norm).filter(Boolean);
    if (kind === 'monitor' || kind === 'tv') {
      const out = { size: 0, res: null, hz: 0, panel: '', hdr: null, resp: 0, curved: false, usbc: false, kvm: false };
      for (const s of list) {
        const p = parseDisplay(s, kind === 'tv');
        for (const k of Object.keys(out)) {
          if (k === 'curved' || k === 'usbc' || k === 'kvm') out[k] = out[k] || p[k] === true;
          else if (k === 'res') { if (p.res && (!out.res || (!out.res[2] && p.res[2]))) out.res = p.res; }
          else if (k === 'panel') { if (p.panel && (!out.panel || (out.panel === 'OLED' && p.panel === 'QD-OLED'))) out.panel = p.panel; }
          else if (!out[k] && p[k]) out[k] = p[k];
        }
      }
      if (out.res) out.res = [out.res[0], out.res[1]];
      return out;
    }
    if (kind === 'powerbank') { for (const s of list) { const v = mahOf(s); if (v) return { mah: v }; } return { mah: 0 }; }
    for (const s of list) { const v = capacityGb(s); if (v) return { gb: v }; }
    return { gb: 0 };
  }

  // ---------------- scoring ----------------
  const pct = (x) => Math.round(x * 100);
  function scoreMonitor(p) {
    const W = WEIGHTS.monitor;
    const parts = [];
    const add = (label, value, share, weight) => parts.push({ label, value, points: share === null ? 0 : r1(share * weight) });
    const px = p.res ? p.res[0] * p.res[1] : 0;
    const known = [p.res, p.hz, p.panel].filter(Boolean).length;
    if (known < 2 || (!p.size && !p.res)) return null;
    add('Resolution', p.res ? `${p.res[0]}×${p.res[1]}` : 'unknown', p.res ? clamp(Math.log(px / 1e6) / Math.log(8.3), 0, 1) : null, W.res);
    const hz = p.hz;
    add('Refresh rate', hz ? `${hz} Hz` : 'unknown', hz ? (hz <= 240 ? clamp(Math.log2(hz / 60) / 2, 0, 1) : Math.min(1.3, 1 + 0.25 * Math.log2(hz / 240))) : null, W.hz);
    add('Panel', p.panel || 'unknown', p.panel ? (PANEL_MONITOR[p.panel] ?? 0.4) : null, W.panel);
    const ultra = p.res && p.res[0] / p.res[1] > 2;
    const [lo, hi] = ultra ? [34, 49] : [27, 32];
    let sz = null;
    if (p.size) sz = p.size >= lo && p.size <= hi ? 1 : p.size < lo ? clamp(0.4 + 0.6 * (p.size - 17) / (lo - 17), 0.3, 1) : clamp(1 - (p.size - hi) * 0.04, 0.5, 1);
    add('Size', p.size ? `${p.size}"${ultra ? ' ultrawide' : ''}` : 'unknown', sz, W.size);
    add('HDR', p.hdr === null ? 'none listed' : p.hdr === 'trueblack' ? 'DisplayHDR True Black' : p.hdr ? `HDR${p.hdr}` : 'HDR', p.hdr === null ? null : (HDR_LEVEL[p.hdr] ?? 0.2), W.hdr);
    if (p.resp) add('Response time', `${p.resp} ms`, p.resp <= 1 ? 1 : p.resp <= 2 ? 0.8 : p.resp <= 4 ? 0.5 : p.resp <= 5 ? 0.4 : p.resp < 8 ? 0.25 : 0.1, W.resp);
    if (p.usbc) add('USB-C', 'yes', 1, W.usbc);
    if (p.kvm) add('KVM', 'yes', 1, W.kvm);
    if (p.curved) parts.push({ label: 'Curved', value: 'yes', points: 0 });
    return parts;
  }
  function scoreTv(p) {
    const W = WEIGHTS.tv;
    const parts = [];
    const add = (label, value, share, weight) => parts.push({ label, value, points: share === null ? 0 : r1(share * weight) });
    const resKey = !p.res ? '' : p.res[0] >= 7000 ? '8K' : p.res[0] >= 3000 ? '4K' : p.res[0] >= 2500 ? 'QHD' : p.res[0] >= 1800 ? 'FHD' : 'HD';
    const known = [p.size, p.res, p.panel, p.hz].filter(Boolean).length;
    if (!p.size || known < 2) return null;
    add('Size', `${p.size}"`, clamp((p.size - 32) / (85 - 32), 0, 1), W.size);
    add('Resolution', resKey || 'unknown', resKey ? TV_RES[resKey] : null, W.res);
    add('Panel', p.panel || 'unknown', p.panel ? (PANEL_TV[p.panel] ?? 0.4) : null, W.panel);
    add('Refresh rate', p.hz ? `${p.hz} Hz` : 'unknown', p.hz ? (p.hz >= 144 ? 1 : p.hz >= 100 ? 0.8 : 0.3) : null, W.hz);
    const f = p.hdr;
    const names = f ? [f.dv && 'Dolby Vision', f.hdr10p && 'HDR10+', f.hdr10 && 'HDR10', f.hlg && 'HLG'].filter(Boolean) : [];
    add('HDR', names.length ? names.join(', ') : 'none listed', f ? clamp((f.dv ? TV_HDR.dv : 0) + (f.hdr10p ? TV_HDR.hdr10p : 0) + (f.hdr10 ? TV_HDR.hdr10 : 0) + (f.hlg ? TV_HDR.hlg : 0), 0, 1) : null, W.hdr);
    return parts;
  }

  // The short spec line shown in the row: `27" · 2560×1440 · 180 Hz · OLED`
  function specLine(kind, p) {
    if (kind === 'monitor' || kind === 'tv') {
      return [p.size ? `${p.size}"` : '', p.res ? `${p.res[0]}×${p.res[1]}` : '', p.hz ? `${p.hz} Hz` : '', p.panel,
        kind === 'monitor' ? (p.hdr === 'trueblack' ? 'HDR True Black' : p.hdr ? `HDR${p.hdr}` : p.hdr === 0 ? 'HDR' : '') : (p.hdr && p.hdr.dv ? 'Dolby Vision' : p.hdr ? 'HDR' : ''),
        p.usbc ? 'USB-C' : ''].filter(Boolean).join(' · ');
    }
    if (kind === 'powerbank') return p.mah ? `${p.mah.toLocaleString('en').replace(/,/g, ' ')} mAh` : '';
    return p.gb ? (p.gb >= 1000 ? `${r1(p.gb / 1000)} TB` : `${p.gb} GB`) : '';
  }

  // Everything the page needs for one price. -> null when the kind or the specs are not enough.
  //   { kind, label, specs: specLine, score, parts, unit, rank (higher = better, for sorting), per (value number), text ("Value 7.4 pts/1000 kr") }
  function evaluate(kind, sources, price) {
    if (!kind || typeof price !== 'number' || !(price > 0)) return null;
    const p = parseKind(kind, sources);
    const base = { kind, label: KIND_LABEL[kind], specs: specLine(kind, p) };
    if (kind === 'monitor' || kind === 'tv') {
      const parts = kind === 'monitor' ? scoreMonitor(p) : scoreTv(p);
      if (!parts) return { ...base, score: null, parts: [], unit: 'pts/1000 kr', rank: null, per: null, text: '' };
      const score = r1(parts.reduce((a, x) => a + x.points, 0));
      const per = r1(Math.max(0, score - WEIGHTS.valueBaseline[kind]) / price * 1000);
      return { ...base, score, parts, unit: 'pts/1000 kr', rank: per, per, text: `Value ${per.toFixed(1)} pts/1000 kr`, hasPoints: true };
    }
    if (kind === 'powerbank') {
      if (!p.mah) return { ...base, score: null, parts: [], unit: 'kr/1000 mAh', rank: null, per: null, text: '' };
      const per = Math.round(price / (p.mah / 1000) * 10) / 10;
      return { ...base, score: null, parts: [{ label: 'Capacity', value: `${p.mah} mAh`, points: 0 }, { label: 'Price', value: `${price} kr`, points: 0 }], unit: 'kr/1000 mAh', rank: -per, per, text: `${per.toFixed(1)} kr per 1 000 mAh`, lowerBetter: true };
    }
    if (!p.gb) return { ...base, score: null, parts: [], unit: 'kr/GB', rank: null, per: null, text: '' };
    const tb = kind === 'ssd' || kind === 'hdd';
    const per = tb ? Math.round(price / (p.gb / 1000)) : Math.round(price / p.gb * 100) / 100;
    const unit = tb ? 'kr/TB' : 'kr/GB';
    return { ...base, score: null, parts: [{ label: 'Capacity', value: tb ? `${p.gb / 1000} TB` : `${p.gb} GB`, points: 0 }, { label: 'Price', value: `${price} kr`, points: 0 }], unit, rank: -per, per, text: tb ? `${per.toLocaleString('en').replace(/,/g, ' ')} kr per TB` : `${per.toFixed(2)} kr per GB`, lowerBetter: true };
  }

  // ---------------- merged rows ----------------
  // row: a merged row of merge.js (shops: [{ name, specs, price }...], price = cheapest). hint: the searched category ids.
  function analyseRow(row, hint) {
    const shops = Array.isArray(row.shops) ? row.shops : [];
    const names = [row.name, ...shops.map((e) => e.name)];
    const texts = shops.map((e) => e.specs || '');
    const kind = kindOf(row.name, texts.join(' ') + ' ' + names.slice(1).join(' '), hint);
    if (!kind) return null;
    return evaluate(kind, [...names, ...texts], row.price);
  }

  // Can the list be sorted by value? -> { ok, kind?, why? }. rows analysed = [analyseRow result | null, ...]
  function valueMode(hint, analysed) {
    const ids = Array.isArray(hint) ? hint : [];
    if (ids.length) {
      const bad = ids.filter((id) => !CATEGORY_KINDS[id]);
      if (bad.length) return { ok: false, why: 'Value needs every checked category to be one of: Monitors, TVs, Storage, Memory (RAM), Chargers & power banks.' };
    }
    const scored = analysed.filter((a) => a && a.rank !== null);
    if (!analysed.length) return { ok: ids.length > 0, kind: '', why: ids.length ? '' : 'Search first, or check a category with a value score (Monitors, TVs, Storage, RAM, Power banks).' };
    const by = new Map();
    for (const a of scored) by.set(a.kind, (by.get(a.kind) || 0) + 1);
    let top = ''; let n = 0;
    for (const [k, v] of by) if (v > n) { top = k; n = v; }
    if (ids.length) return { ok: true, kind: top };
    if (n >= 3 && n >= analysed.length * 0.6) return { ok: true, kind: top };
    return { ok: false, why: 'Value needs results that are mostly one scorable kind (monitors, TVs, SSD/HDD, RAM, power banks). Check a category to enable it.' };
  }

  // ---------------- sorting ----------------
  const SORTS = ['best', 'price_asc', 'price_desc', 'disc_pct', 'disc_kr', 'value'];
  const discOf = (row) => {
    let pct = null; let kr = null;
    for (const e of row.shops || []) {
      if (typeof e.before === 'number' && typeof e.price === 'number' && e.before > e.price) {
        const k = e.before - e.price; const p = 1 - e.price / e.before;
        if (pct === null || p > pct) pct = p;
        if (kr === null || k > kr) kr = k;
      }
    }
    return { pct, kr };
  };
  // rows in best-match order -> new array in the sorted order. Rows without the needed data come last, in best-match order.
  // opts: { hint, analysed: Map(rowId -> analysis), kind }
  function sortRows(rows, mode, opts = {}) {
    const idx = new Map(rows.map((r, i) => [r, i]));
    const keyed = rows.map((r) => {
      let key = null;
      if (mode === 'price_asc') key = typeof r.price === 'number' ? -r.price : null;
      else if (mode === 'price_desc') key = typeof r.price === 'number' ? r.price : null;
      else if (mode === 'disc_pct') key = discOf(r).pct;
      else if (mode === 'disc_kr') key = discOf(r).kr;
      else if (mode === 'value') {
        const a = opts.analysed && opts.analysed.get(r.id);
        key = a && a.rank !== null && (!opts.kind || a.kind === opts.kind) ? a.rank : null;
      }
      return { r, key };
    });
    if (!SORTS.includes(mode) || mode === 'best') return rows.slice();
    keyed.sort((a, b) => {
      if (a.key === null || b.key === null) return a.key === b.key ? idx.get(a.r) - idx.get(b.r) : a.key === null ? 1 : -1;
      return b.key - a.key || idx.get(a.r) - idx.get(b.r);
    });
    return keyed.map((x) => x.r);
  }

  globalThis.PriceValue = {
    WEIGHTS, PANEL_MONITOR, PANEL_TV, HDR_LEVEL, TV_RES, SORTS, CATEGORY_KINDS, POINT_KINDS, KIND_LABEL,
    norm, kindOf, parseKind, parseDisplay, capacityGb, mahOf, evaluate, analyseRow, valueMode, sortRows, discOf, specLine,
  };
})();
