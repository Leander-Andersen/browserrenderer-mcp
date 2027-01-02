import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

await import('../gateway/ui/merge.js');
const { createMerger, matchKeys, normModel } = globalThis.PriceMerge;

const it = (id, name, price, rank, extra = {}) => ({ id, name, price, before: null, url: `https://x/${id}`, mpn: '', ean: '', brand: '', rank, ...extra });

// ---- keys ----

test('model numbers: region suffix and punctuation are ignored, short or unit-like words are not models', () => {
  assert.equal(normModel('NA352/00'), 'NA352');
  assert.equal(normModel('NA352'), 'NA352');
  assert.equal(normModel('AF-131267'), 'AF131267');
  assert.equal(normModel('x1'), '');
  assert.deepEqual(matchKeys({ name: 'Philips dual basket airfryer 9L NA352/00 (grå/kobber) 1800W 5.5L', mpn: '', ean: '' }), ['m:NA352']);
  assert.deepEqual(matchKeys({ name: 'Cosori Premium 5.5 Litre', mpn: '', ean: '' }), []);
  assert.deepEqual(matchKeys({ name: 'x', mpn: 'NA352/00', ean: '8720389032998' }), ['g:08720389032998', 'm:NA352']);
  assert.deepEqual(matchKeys({ name: 'x', mpn: 'DUOHEATII', ean: '' }), ['m:DUOHEATII']);
});

// ---- merging ----

test('the same GTIN merges rows from different shops: cheapest price, a marker per shop', () => {
  const m = createMerger();
  m.add('komplett', [it('1303793', 'Philips dual basket airfryer', 990, 1, { ean: '8720389032998' })]);
  m.add('elkjop', [it('774650', 'Philips Airfryer NA352', 1190, 3, { ean: '08720389032998', mpn: 'NA352/00' })]);
  m.add('proshop', [it('3310246', 'Philips NA352 airfryer', 1049, 2, { ean: '8720389032998' })]);
  const v = m.view();
  assert.equal(v.length, 1);
  assert.equal(v[0].price, 990);
  assert.equal(v[0].cheapest, 'komplett');
  assert.deepEqual(v[0].shops.map((s) => s.site), ['komplett', 'proshop', 'elkjop'], 'shops by price');
  assert.equal(v[0].name, 'Philips dual basket airfryer', 'name of the best ranked entry');
  assert.equal(v[0].mpn, 'NA352/00');
  assert.equal(v[0].ean, '8720389032998');
  assert.ok(Math.abs(v[0].score - (1 + 1 / 3 + 1 / 2)) < 1e-9);
});

test('without a GTIN the model number (MPN, or a model-looking word in the name) merges rows', () => {
  const m = createMerger();
  m.add('komplett', [it('1', 'Philips Series 3000 NA352/00 (grå)', 990, 1, { mpn: 'NA352/00' })]);
  m.add('proshop', [it('2', 'Philips dual basket NA352', 1049, 4)]);
  m.add('power', [it('3', 'Chef Matteo Duoheat II airfryer', 998, 1, { mpn: 'DUOHEATII' })]);
  const v = m.view();
  assert.equal(v.length, 2);
  assert.deepEqual(v.find((r) => r.cheapest === 'komplett').shops.map((s) => s.site), ['komplett', 'proshop']);
});

test('different products stay apart; a second row of the same shop with the same model is its own row', () => {
  const m = createMerger();
  m.add('komplett', [
    it('1', 'Philips NA352/00 grå', 990, 1, { mpn: 'NA352/00' }),
    it('2', 'Philips NA352/00 grå B-Grade', 792, 4, { mpn: 'NA352/00' }),
    it('3', 'Philips NA231/00', 799, 2, { mpn: 'NA231/00' }),
  ]);
  m.add('elkjop', [it('9', 'Philips Airfryer NA352', 1190, 2, { mpn: 'NA352' })]);
  const v = m.view();
  assert.equal(v.length, 3);
  const two = v.find((r) => r.shops.length === 2);
  assert.deepEqual(two.shops.map((s) => `${s.site}:${s.id}`).sort(), ['elkjop:9', 'komplett:1'], 'joins the first row, not the B-grade one');
});

test('a late row that links two existing rows merges them when no shop collides', () => {
  const m = createMerger();
  m.add('komplett', [it('1', 'Thing', 100, 1, { ean: '8720389032998' })]);
  m.add('proshop', [it('2', 'Thing', 110, 1, { mpn: 'ABCD1234' })]);
  assert.equal(m.view().length, 2);
  m.add('elkjop', [it('3', 'Thing', 105, 1, { ean: '8720389032998', mpn: 'ABCD1234' })]);
  const v = m.view();
  assert.equal(v.length, 1);
  assert.equal(v[0].shops.length, 3);
});

test('rank: more shops and higher positions first; ties keep the order rows were first seen in', () => {
  const m = createMerger();
  m.add('elkjop', [it('e1', 'Solo A', 100, 1, { mpn: 'SOLOA111' }), it('e2', 'Both', 100, 2, { mpn: 'BOTH2222' }), it('e3', 'Solo C', 100, 3, { mpn: 'SOLOC333' })]);
  assert.deepEqual(m.view().map((r) => r.name), ['Solo A', 'Both', 'Solo C']);
  m.add('power', [it('p1', 'Both', 120, 2, { mpn: 'BOTH2222' })]);
  assert.deepEqual(m.view().map((r) => r.name), ['Both', 'Solo A', 'Solo C'], '1/2+1/2 = 1 ties with 1: more shops wins');
  m.add('proshop', [it('s1', 'Newcomer', 90, 1, { mpn: 'NEW44444' })]);
  const names = m.view().map((r) => r.name);
  assert.deepEqual(names.slice(0, 3), ['Both', 'Solo A', 'Newcomer'], 'tie with Solo A: the older row stays first');
  const again = createMerger();
  again.add('elkjop', [it('e1', 'Solo A', 100, 1, { mpn: 'SOLOA111' })]);
  const before = again.view()[0].id;
  again.add('power', [it('p9', 'Other', 50, 9, { mpn: 'OTHER999' })]);
  assert.equal(again.view()[0].id, before, 'row ids are stable as results arrive');
});

test('unpriced and repeated candidates are ignored; add reports whether anything changed', () => {
  const m = createMerger();
  assert.equal(m.add('power', [{ id: '1', name: 'No price', price: null, rank: 1 }, null, it('', 'No id', 5, 1)]), false);
  assert.equal(m.add('power', [it('7', 'Real', 5, 1)]), true);
  assert.equal(m.add('power', [it('7', 'Real', 5, 1)]), false, 'same shop and id again (a later page) adds nothing');
  assert.equal(m.view().length, 1);
});

test('the cheapest row shows its own before-price', () => {
  const m = createMerger();
  m.add('komplett', [it('1', 'Thing XY-100', 900, 1, { mpn: 'XY-100' })]);
  m.add('power', [it('2', 'Thing XY-100', 800, 1, { mpn: 'XY100', before: 1000 })]);
  const [r] = m.view();
  assert.equal(r.cheapest, 'power');
  assert.equal(r.before, 1000);
});

// ---- shop colours: AA contrast of the text colour on its brand colour, light and dark ----

const css = fs.readFileSync(new URL('../gateway/ui/app.css', import.meta.url), 'utf8');
const hex = (name) => new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})`).exec(css)[1];
const lum = (h) => {
  const c = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

test('shop colours: the text on every brand colour has AA contrast (the chips look the same in light and dark mode)', () => {
  for (const s of ['elkjop', 'komplett', 'proshop', 'power', 'other']) {
    assert.ok(ratio(hex(`s-${s}`), hex(`s-${s}-on`)) >= 4.5, `${s}: ${ratio(hex(`s-${s}`), hex(`s-${s}-on`))}`);
  }
  assert.equal(hex('s-elkjop').toLowerCase(), '#041752');
  assert.equal(hex('s-komplett').toLowerCase(), '#f8b912');
  assert.equal(hex('s-proshop').toLowerCase(), '#be0000');
});

test('shop colours: the row bars are visible (3:1) against the page in light mode, and in dark mode', () => {
  const dark = css.slice(css.indexOf('prefers-color-scheme: dark'));
  const darkBar = (s) => { const m = new RegExp(`--b-${s}:\\s*(#[0-9a-fA-F]{6})`).exec(dark); return m ? m[1] : hex(`b-${s}`); };
  for (const s of ['elkjop', 'proshop', 'power', 'other']) assert.ok(ratio(darkBar(s), '#000000') >= 3, `dark ${s}`);
  for (const s of ['elkjop', 'proshop', 'other']) assert.ok(ratio(hex(`b-${s}`), '#ffffff') >= 3, `light ${s}`);
  // komplett yellow is not 3:1 on white: its bar always sits next to an ink line and the name chip carries the colour
  assert.ok(css.includes('inset 10px 0 0 var(--line)'));
});

// ---- attach: a shop's answer looked up afterwards ("Check other shops") ----

test('attach: adds a shop to an existing row, ranks it far down, refuses a second entry of the shop, and lists the models of the row', () => {
  const m = createMerger();
  m.add('power', [it('p1', 'Ninja Dual Zone ON400EU', 1799, 1, { mpn: 'ON400EU' })]);
  m.add('proshop', [it('s1', 'Ninja Dual Zone ON400EU', 1699, 2, { mpn: 'ON400EU' })]);
  m.add('komplett', [it('k9', 'Other thing', 10, 1)]);
  const row = () => m.view().find((r) => r.shops.some((e) => e.site === 'power'));
  const r0 = row();
  assert.deepEqual([r0.shops.length, r0.price, r0.models, r0.ean], [2, 1699, ['ON400EU'], '']);
  const score0 = r0.score;
  assert.equal(m.attach(r0.id, 'komplett', it('k1', 'Ninja ON400EU airfryer with a longer name', 1349, 1, { mpn: 'on400eu/01', ean: '622356240000', brand: 'Ninja' })), true);
  const r1 = row();
  assert.deepEqual([r1.shops.map((e) => e.site), r1.price, r1.cheapest, r1.name, r1.ean], [['komplett', 'proshop', 'power'], 1349, 'komplett', 'Ninja Dual Zone ON400EU', '622356240000']);
  assert.equal(r1.shops[0].checked, true);
  assert.ok(r1.score > score0 && r1.score < score0 + 0.011, 'it adds almost nothing to the rank');
  assert.equal(m.attach(r0.id, 'komplett', it('k2', 'x', 1, 1)), false, 'one entry per shop');
  assert.equal(m.attach(r0.id, 'elkjop', { id: 'e1', name: 'no price', price: null }), false);
  assert.equal(m.attach(99999, 'elkjop', it('e2', 'x', 5, 1)), false, 'unknown row');
  // the shop's own later page lists the same product: no second row, and nothing changes
  assert.equal(m.add('komplett', [it('k1', 'Ninja ON400EU airfryer with a longer name', 1349, 14, { mpn: 'ON400EU/01', ean: '622356240000' })]), false);
  assert.equal(m.view().length, 2);
});
