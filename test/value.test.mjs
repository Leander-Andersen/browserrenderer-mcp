import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

await import('../gateway/ui/merge.js');
await import('../gateway/ui/value.js');
const V = globalThis.PriceValue;

// real names collected from the four shops (see the header of the fixture)
const FIX = fs.readFileSync(new URL('./fixtures/value-names.txt', import.meta.url), 'utf8').split('\n')
  .filter((l) => l && !l.startsWith('#'))
  .map((l) => { const [cat, shop, price, kind, name, spec] = l.split(' ## '); return { cat, shop, price: Number(price), kind, name, spec: (spec || '').trim() }; });

const row = (name, price, spec = '', extra = {}) => ({ id: 1, name, price, shops: [{ site: 'x', name, specs: spec, price }], ...extra });
const an = (name, price, spec, cat) => V.analyseRow(row(name, price, spec), cat ? [cat] : []);

// ---- parsers ----

test('monitor names: size, resolution, refresh rate and panel in the spellings the shops use', () => {
  const p = (name, spec = '') => V.parseKind('monitor', [name, spec]);
  let r = p("TCL 27G64 27'' QHD/MiniLED/180Hz/1ms monitor");
  assert.deepEqual([r.size, r.res, r.hz, r.panel, r.resp], [27, [2560, 1440], 180, 'Mini-LED', 1]);
  r = p('27” LG UltraGear 27GX790B-B - OLED monitor', 'OLED-skjerm, gaming, 27", 2560 x 1440 QHD @ 540 Hz, DisplayHDR 500 True Black, 0.02 ms, 2xHDMI, USB-C');
  assert.deepEqual([r.size, r.res, r.hz, r.panel, r.hdr, r.resp, r.usbc], [27, [2560, 1440], 540, 'OLED', 'trueblack', 0.02, true]);
  r = p('Samsung Odyssey OLED G9 G93SD 49" DQHD 240 Hz buet gamingskjerm', '5120x1440 QD-OLED, 144hz, HDRTrueBlack400');
  assert.deepEqual([r.size, r.res, r.hz, r.panel, r.hdr, r.curved], [49, [5120, 1440], 240, 'QD-OLED', 'trueblack', true]);
  r = p('34" Samsung Odyssey G5 C34G55TWWP - 3440x1440 (UWQHD) - 165Hz - VA');
  assert.deepEqual([r.size, r.res, r.hz, r.panel], [34, [3440, 1440], 165, 'VA']);
  r = p('Philips 27" skjerm 27B2N3500J/00', '2560x1440 IPS, 120hz. 4ms, 1000:1, 2xHDMI/DP');
  assert.deepEqual([r.size, r.res, r.hz, r.panel, r.resp], [27, [2560, 1440], 120, 'IPS', 4]);
  r = p('ASUS 32" 4K gamingskjerm', '3840x2160 WOLED, 240/480 hz, HDR400');
  assert.deepEqual([r.res, r.hz, r.panel, r.hdr], [[3840, 2160], 480, 'OLED', 400]);
  r = p('AOC 27G4HRE 27/FHD/IPS/200Hz/1ms');
  assert.deepEqual([r.res, r.hz, r.panel], [[1920, 1080], 200, 'IPS']);
  r = p('BenQ PD2706QN 27" QHD IPS Design Monitor');
  assert.deepEqual([r.size, r.res, r.panel, r.hz], [27, [2560, 1440], 'IPS', 0]);
  r = p('40" Samsung LS40FG756EUXEN - 5120x2160 (5K2K) - 180Hz - VA');
  assert.deepEqual([r.res, r.panel], [[5120, 2160], 'VA']);
  r = p('Monitor 1440p', '');
  assert.deepEqual(r.res, [2560, 1440]);
});

test('a model code like 27G64 is not a size, and 1080p / Full HD / WQHD / 4K / UHD / 3840x2160 are all understood', () => {
  const n = (s) => { const d = V.parseDisplay(V.norm(s), false); return { ...d, res: d.res && d.res.slice(0, 2) }; };
  assert.equal(n('LG 27GP850 skjerm').size, 0);
  assert.deepEqual(n('x 1080p').res, [1920, 1080]);
  assert.deepEqual(n('Full HD-skjerm').res, [1920, 1080]);
  assert.deepEqual(n('WQHD').res, [2560, 1440]);
  assert.deepEqual(n('UHD').res, [3840, 2160]);
  assert.deepEqual(n('Ultra HD').res, [3840, 2160]);
  assert.deepEqual(n('3840 x 2160').res, [3840, 2160]);
  assert.equal(n('27 tommer').size, 27);
  assert.equal(n('27-inch').size, 27);
  assert.equal(n('27″').size, 27);
});

test('tv names: size, resolution, panel, Hz (144+ Hz), HDR formats', () => {
  const p = (name, spec = '') => V.parseKind('tv', [name, spec]);
  let r = p('Samsung 65" QN84H Neo QLED 4K MiniLED Smart TV (2026)', '65" 4K (2160p) 144+ Hz MINI-LED Ja');
  assert.deepEqual([r.size, r.res, r.hz, r.panel], [65, [3840, 2160], 144, 'Mini-LED']);
  r = p('Philips 43" Flatskjerm-TV LED 4K HDR 10+ 43PUS7001/12');
  assert.deepEqual([r.size, r.res, r.panel, r.hdr.hdr10p], [43, [3840, 2160], 'LED', true]);
  r = p("LG 65'' B6E 4K OLED smart TV", '120Hz, 0.1 ms, Dolby Vision, HDR10');
  assert.deepEqual([r.size, r.panel, r.hz, r.hdr.dv, r.hdr.hdr10], [65, 'OLED', 120, true, true]);
  r = p('LG 24" Flatskjerm-TV 24TQ520S-PZ HD Ready Smart LED TV', '24" HD (1366 x 768)');
  assert.deepEqual([r.size, r.res], [24, [1366, 768]]);
});

test('storage, RAM and power bank capacities: 1TB / 1 TB / 1000GB / 2x16GB / 20 000 mAh / 10.000mAh', () => {
  const gb = (s) => V.capacityGb(V.norm(s));
  assert.equal(gb('SSD 1TB'), 1000);
  assert.equal(gb('SSD 1 TB'), 1000);
  assert.equal(gb('SSD 1000GB'), 1000);
  assert.equal(gb('Kingston NV3 SSD 500gb'), 500);
  assert.equal(gb('1,92 TB'), 1920);
  assert.equal(gb('KLEVV DDR5 RAM 32GB (2x16GB) 6000MT/s'), 32);
  assert.equal(gb('Kingston 64GB 2x32GB'), 64);
  assert.equal(V.mahOf(V.norm('SBS 20 000 mAh powerbank')), 20000);
  assert.equal(V.mahOf(V.norm('Andersson 10.000mAh')), 10000);
  assert.equal(V.mahOf(V.norm('Goji 20000mAh')), 20000);
  assert.equal(V.mahOf(V.norm('Belkin 10k 20W PD Powerbank')), 0, '10k alone is not read as a capacity');
});

test('kinds: SSD vs HDD vs USB vs microSD vs RAM vs power bank; NAS boxes, enclosures and chargers are not scored', () => {
  const k = (name, spec = '', hint) => V.kindOf(name, spec, hint);
  assert.equal(k('Samsung T7 ekstern SSD 2 TB (blå)'), 'ssd');
  assert.equal(k('Toshiba Canvio Ready Ekstern HDD 4TB'), 'hdd');
  assert.equal(k('WD Red Pro NAS 16TB'), 'hdd');
  assert.equal(k('Lexar JumpDrive SSD Dual Drive D500 - 256GB - Minnepenn'), 'usb');
  assert.equal(k('HP x911w USB 3.2 minnepinne 1 TB'), 'usb');
  assert.equal(k('Dacota Platinum Micro-Sdhc 256 GB C10 80 Mb med adapter'), 'sd');
  assert.equal(k('SanDisk Extreme PLUS microSDXC-kort (256GB)'), 'sd');
  assert.equal(k('Corsair Vengeance 64GB DDR5 RAM 6000 MT/s CL40'), 'ram');
  assert.equal(k('SBS 20 000 mAh Solcelle powerbank'), 'powerbank');
  assert.equal(k('Ubiquiti UNAS 2 Network Storage Server (sort)', 'UniF Storage with (2) 3.5" HDD bays'), '');
  assert.equal(k('UGREEN NASync DH2300 NAS-Server', '2-bay NAS, 60TB'), '');
  assert.equal(k('Icy Box M.2 NVMe & SATA M.2 SSD kabinett', 'USB 3.2 Gen 2'), '');
  assert.equal(k('Belkin BoostCharge 30W USB PD Wall Charger'), '');
  assert.equal(k('Veggfeste Slim Monitor 13-27" skjerm'), '');
  assert.equal(k('Forsikring - Gaming monitor 3 - år'), '');
  assert.equal(k('LG 65" C5 Pro 4K OLED evo TV (2025)'), 'tv');
  assert.equal(k('Philips 43" Flatskjerm-TV LED 4K'), 'tv');
  assert.equal(k('Lenovo ThinkVision E27-40 27" monitor'), 'monitor');
  // the searched category narrows what a name may be
  assert.equal(k('Samsung 65" TV 4K', '', ['monitors']), '');
  assert.equal(k('Kingston FURY 32GB DDR5', '', ['storage']), '');
});

// ---- the fixture of real names ----

test('fixture: every real name gets the kind we expect, and the scorable kinds get a score', () => {
  const counts = {};
  const bad = [];
  for (const f of FIX) {
    const a = V.analyseRow(row(f.name, f.price, f.spec), [f.cat]);
    const got = a ? a.kind : '-';
    if (got !== f.kind) bad.push(`${f.shop} ${f.name} -> ${got}, expected ${f.kind}`);
    (counts[f.cat] ||= { n: 0, scored: 0, withSpecs: 0 });
    if (f.kind !== '-') { counts[f.cat].n++; if (a && a.rank !== null) counts[f.cat].scored++; if (a && a.specs) counts[f.cat].withSpecs++; }
  }
  assert.deepEqual(bad, []);
  for (const cat of ['monitors', 'tvs', 'storage']) assert.ok(FIX.filter((f) => f.cat === cat).length >= 50, `at least 50 real ${cat} names`);
  for (const [cat, c] of Object.entries(counts)) assert.ok(c.scored / c.n >= 0.95, `${cat}: ${c.scored}/${c.n} scored`);
});

// ---- scoring ----

test('monitor score: better panel, resolution and refresh rate earn more; the breakdown adds up to the score', () => {
  const base = an('27" skjerm', 2000, '2560x1440 IPS 144Hz');
  const oled = an('27" skjerm', 2000, '2560x1440 OLED 144Hz');
  const fhd = an('27" skjerm', 2000, '1920x1080 IPS 144Hz');
  const fast = an('27" skjerm', 2000, '2560x1440 IPS 240Hz');
  assert.ok(oled.score > base.score && base.score > fhd.score && fast.score > base.score);
  for (const a of [base, oled, fhd, fast]) assert.equal(Math.round(a.parts.reduce((s, x) => s + x.points, 0) * 10) / 10, a.score);
  assert.equal(base.hasPoints, true);
  assert.equal(base.unit, 'pts/1000 kr');
  assert.equal(base.per, Math.round(base.score / 2000 * 10000) / 10);
  assert.match(base.text, /^Value \d+\.\d pts\/1000 kr$/);
  const cheap = an('27" skjerm', 1000, '2560x1440 IPS 144Hz');
  assert.ok(Math.abs(cheap.per - 2 * base.per) < 0.2, 'the same specs at half the price are worth twice the points per krone');
});

test('monitor score: weights add up to 100, a top monitor scores near 100, ultrawide size uses 34-49"', () => {
  const W = V.WEIGHTS.monitor;
  assert.equal(Object.values(W).reduce((a, b) => a + b, 0), 100);
  const top = an('27" skjerm USB-C KVM', 9000, '3840x2160 QD-OLED 240Hz HDR TrueBlack 0.03ms KVM USB-C');
  assert.ok(top.score >= 95 && top.score <= 100, String(top.score));
  const a = an('34" 3440x1440 165Hz VA skjerm', 2490);
  assert.equal(a.parts.find((p) => p.label === 'Size').points, W.size, 'a 34" ultrawide is in its sweet spot');
});

test('too little data: no score, and no value text', () => {
  const a = an('Lenovo ThinkVision E27-40 27" monitor', 1500);
  assert.equal(a.rank, null);
  assert.equal(a.text, '');
  assert.equal(V.analyseRow(row('Strøm', 100), []), null);
  assert.equal(an('27" skjerm 1920x1080 IPS', 0), null, 'no price, no value');
});

test('TV score: a bigger, sharper, OLED TV with more Hz and HDR formats scores higher', () => {
  const lo = an('Philips 43" TV LED 1080p', 3000, '60 Hz');
  const hi = an('LG 65" OLED 4K TV', 20000, '120 Hz Dolby Vision HDR10 HLG');
  assert.ok(hi.score > lo.score + 40);
  assert.equal(hi.kind, 'tv');
  assert.equal(hi.parts.find((p) => p.label === 'Panel').points, V.WEIGHTS.tv.panel);
});

test('unit price kinds: kr per TB for SSD and HDD, kr per GB for memory cards, USB sticks and RAM, kr per 1 000 mAh; lower is better', () => {
  const ssd = an('Samsung T7 ekstern SSD 2 TB', 2000);
  assert.equal(ssd.per, 1000); assert.equal(ssd.unit, 'kr/TB'); assert.equal(ssd.lowerBetter, true);
  assert.equal(an('Toshiba Canvio ekstern HDD 4TB', 2000).per, 500);
  assert.equal(an('SanDisk microSD-kort 256GB', 512).per, 2);
  assert.equal(an('Kingston DDR5 RAM 32GB (2x16GB)', 3200).per, 100);
  assert.equal(an('Belkin 20000mAh powerbank', 400).per, 20);
  assert.ok(an('SSD 1TB', 1000).rank > an('SSD 1TB', 1500).rank, 'cheaper per TB ranks higher');
  assert.equal(V.analyseRow(row('Samsung T7 ekstern SSD 2 TB', 2000), ['storage']).kind, 'ssd');
});

test('the specs of several shops fill each other in', () => {
  const r = { id: 1, name: '27" Odyssey G5', price: 3000, shops: [
    { site: 'a', name: '27" Odyssey G5', specs: '', price: 3100 },
    { site: 'b', name: 'Samsung Odyssey G5 27"', specs: '2560x1440 VA 165Hz', price: 3000 },
  ] };
  const a = V.analyseRow(r, ['monitors']);
  assert.equal(a.specs, '27" · 2560×1440 · 165 Hz · VA');
});

// ---- availability and sorting ----

test('valueMode: needs every checked category to be scorable, or results that are mostly one scorable kind', () => {
  assert.equal(V.valueMode(['monitors', 'tvs'], []).ok, true);
  assert.equal(V.valueMode(['monitors', 'headphones'], []).ok, false);
  assert.match(V.valueMode(['headphones'], []).why, /Value needs/);
  assert.equal(V.valueMode([], []).ok, false);
  const mon = (i) => an(`27" skjerm ${i}`, 1000 + i, '2560x1440 IPS 144Hz');
  const m = V.valueMode([], [mon(1), mon(2), mon(3), mon(4), null]);
  assert.deepEqual([m.ok, m.kind], [true, 'monitor']);
  assert.equal(V.valueMode([], [mon(1), null, null, null]).ok, false);
  assert.equal(V.valueMode([], [mon(1), mon(2), null, null, null, null]).ok, false);
});

function rowsOf(list) {
  const m = globalThis.PriceMerge.createMerger();
  m.add('power', list.map(([id, name, price, before], i) => ({ id: String(id), name, price, before: before ?? null, rank: i + 1 })));
  return m.view();
}

test('sorting: price low to high and high to low; ties keep the best-match order', () => {
  const rows = rowsOf([[1, 'A', 500], [2, 'B', 300], [3, 'C', 500], [4, 'D', 900]]);
  assert.deepEqual(V.sortRows(rows, 'price_asc').map((r) => r.name), ['B', 'A', 'C', 'D']);
  assert.deepEqual(V.sortRows(rows, 'price_desc').map((r) => r.name), ['D', 'A', 'C', 'B']);
  assert.deepEqual(V.sortRows(rows, 'best').map((r) => r.name), rows.map((r) => r.name));
});

test('sorting by discount: items without a before-price go last in best-match order', () => {
  const rows = rowsOf([[1, 'A', 500], [2, 'B', 300, 600], [3, 'C', 400], [4, 'D', 900, 1000], [5, 'E', 80, 100]]);
  assert.deepEqual(V.sortRows(rows, 'disc_pct').map((r) => r.name), ['B', 'E', 'D', 'A', 'C']);
  assert.deepEqual(V.sortRows(rows, 'disc_kr').map((r) => r.name), ['B', 'D', 'E', 'A', 'C']);
  assert.deepEqual(V.discOf(rows.find((r) => r.name === 'B')), { pct: 0.5, kr: 300 });
});

test('sorting by value: scored rows first (highest points per krone), the rest last; unit-price kinds lowest first', () => {
  const rows = rowsOf([[1, '27" Lenovo skjerm', 1000], [2, '27" AOC skjerm', 1500], [3, '27" Dell skjerm', 3000], [4, '27" ASUS OLED skjerm', 6000]]);
  const specs = { 1: '', 2: '2560x1440 IPS 144Hz', 3: '3840x2160 IPS 144Hz', 4: '2560x1440 OLED 240Hz' };
  for (const r of rows) r.shops[0].specs = specs[r.shops[0].id];
  const analysed = new Map(rows.map((r) => [r.id, V.analyseRow(r, ['monitors'])]));
  const sorted = V.sortRows(rows, 'value', { analysed, kind: 'monitor' });
  assert.equal(sorted[sorted.length - 1].name, '27" Lenovo skjerm', 'no score goes last');
  const per = sorted.slice(0, 3).map((r) => analysed.get(r.id).per);
  assert.deepEqual([...per].sort((a, b) => b - a), per);
  const ssd = rowsOf([[1, 'SSD A 1TB', 1200], [2, 'SSD B 2TB', 1800], [3, 'SSD C 500GB', 700]]);
  const a2 = new Map(ssd.map((r) => [r.id, V.analyseRow(r, ['storage'])]));
  assert.deepEqual(V.sortRows(ssd, 'value', { analysed: a2, kind: 'ssd' }).map((r) => r.name), ['SSD B 2TB', 'SSD A 1TB', 'SSD C 500GB']);
});
