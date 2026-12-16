// A model-code or EAN search shows the requested product: detection, normalisation and the exact / variant / other split (pure logic).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LINES, QUERY, EAN } from './fixtures/code-search.mjs';

await import('../gateway/ui/series.js');
await import('../gateway/ui/merge.js');
const { codeQuery, itemExact, classify, variantChips } = globalThis.PriceSeries;

const merged = () => {
  const m = globalThis.PriceMerge.createMerger();
  for (const l of Object.values(LINES)) m.add(l.site, l.items);
  return m.view();
};

test('codeQuery: model codes and GTINs are code searches, words, urls and advanced syntax are not', () => {
  assert.deepEqual(codeQuery(' OLED48B6ELC.AEU '), { kind: 'model', code: 'OLED48B6ELC' });
  assert.deepEqual(codeQuery('oled48b6elc'), { kind: 'model', code: 'OLED48B6ELC' });
  assert.equal(codeQuery('NA352/00').code, 'NA352');
  assert.equal(codeQuery('WH-1000XM5').code, 'WH1000XM5');
  assert.deepEqual(codeQuery('8806096768037'), { kind: 'gtin', code: '8806096768037', g14: '08806096768037' });
  assert.equal(codeQuery('12345678').g14, '00000012345678');
  for (const t of ['', 'lg oled tv', 'airfryer', 'OLED48B6ELC OLED55B6ELA', 'https://www.power.no/p/OLED48B6ELC', 'www.power.no/p-1234', 'brand:lg', '"OLED48B6ELC"', '123456789', '-OLED48B6ELC', 'OLED48B6ELC OR x', 'NOTACODEATALL']) assert.equal(codeQuery(t), null, t);
});

test('itemExact: mpn without region suffix, a model word in the name, or the EAN (zero padded)', () => {
  const cq = codeQuery(QUERY);
  assert.equal(itemExact({ mpn: 'OLED48B6ELC.AEU', name: 'x' }, cq), true);
  assert.equal(itemExact({ mpn: 'OLED48B6ELC', name: 'x' }, cq), true);
  assert.equal(itemExact({ mpn: 'OLED48B6ELC.AEUD', name: 'x' }, cq), true);
  assert.equal(itemExact({ mpn: '', name: 'LG 48" OLED B6E 4K TV 2026 - OLED48B6ELC' }, cq), true);
  assert.equal(itemExact({ mpn: 'OLED48B68LA.AEUD', name: 'LG 48" Flatskjerm-TV OLED 4K OLED48B68LA' }, cq), false);
  assert.equal(itemExact({ mpn: 'OLED55B6ELA.AEU', name: 'LG 55" B6E' }, cq), false);
  const g = codeQuery(EAN);
  assert.equal(itemExact({ ean: EAN }, g), true);
  assert.equal(itemExact({ ean: `0${EAN}` }, g), true);
  assert.equal(itemExact({ ean: '8806096768036' }, g), false);
  assert.equal(itemExact({ mpn: 'OLED48B6ELC', ean: '' }, g), false);
});

test('classify: the live OLED48B6ELC.AEU data gives one exact row (3 shops), the Proshop variant, and the catalogue as other', () => {
  const rows = merged();
  const c = classify(rows, QUERY);
  assert.ok(c);
  const names = (list) => list.map((r) => r.name);
  assert.equal(c.exact.length, 1, JSON.stringify(names(c.exact)));
  const sites = [...c.exact[0].shops.map((s) => s.site), ...c.variant.flatMap((r) => r.shops.map((s) => s.site))].sort();
  assert.deepEqual(sites, ['elkjop', 'komplett', 'power', 'proshop']);
  // every 48" B6 shop item is accounted for, either in the exact row (variant code chips included) or a variant row
  assert.equal(c.exact.length + c.variant.length + c.other.length, rows.length);
  assert.ok(c.other.length >= 8, `other ${c.other.length}`);
  assert.ok(c.other.every((r) => !/48/.test(r.name) || /QNED/.test(r.name)), JSON.stringify(names(c.other)));
  // the proshop code is the variant: labelled on its chip
  const cq = c.cq;
  const all = [...c.exact, ...c.variant];
  const labelled = all.flatMap((r) => variantChips(r, cq, c.variant.includes(r)).map((e) => `${e.site} ${e.mpn}`));
  assert.deepEqual(labelled, ['proshop OLED48B68LA.AEUD']);
});

test('classify: a GTIN search matches by EAN only; no exact row means no classification', () => {
  const rows = merged();
  const c = classify(rows, EAN);
  assert.equal(c.exact.length, 1);
  assert.deepEqual(c.exact[0].shops.map((s) => s.site).sort(), ['elkjop', 'komplett', 'power', 'proshop'].filter((s) => c.exact[0].shops.some((x) => x.site === s)));
  assert.ok(c.exact[0].shops.some((s) => s.site === 'komplett') && c.exact[0].shops.some((s) => s.site === 'elkjop'));
  assert.equal(classify(rows, '8806096768999'), null, 'unknown GTIN');
  assert.equal(classify(rows, 'OLED99X9XXX'), null, 'unknown model');
  assert.equal(classify(rows, 'lg oled 48'), null, 'a text search');
});

test('merge: the same shop listing a product twice (same url, another id) is one candidate', () => {
  const m = globalThis.PriceMerge.createMerger();
  const base = { name: 'LG 77" B6E', price: 100, before: null, mpn: 'OLED77B6ELA.AEU', ean: '', brand: 'LG', rank: 1, url: 'https://x/77' };
  m.add('elkjop', [{ ...base, id: 'a' }, { ...base, id: 'b', rank: 2 }, { ...base, id: 'c', url: 'https://x/other', price: 80, rank: 3 }, { ...base, id: 'd', url: 'https://x/another', rank: 4 }]);
  assert.equal(m.view().reduce((n, r) => n + r.shops.length, 0), 2, 'same url dropped, same model + name + price dropped, a cheaper one with the same model (B-grade) kept');
});
