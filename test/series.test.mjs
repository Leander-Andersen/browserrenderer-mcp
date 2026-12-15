import { test } from 'node:test';
import assert from 'node:assert/strict';

await import('../gateway/ui/merge.js');
await import('../gateway/ui/series.js');
const S = globalThis.PriceSeries;

// [name, mpn, brand, "brand|series|size"], or null when the item must not be part of a series
const TABLE = [
  ['Samsung 55" S95F OLED 4K Smart TV (2025)', 'TQ55S95FATXXC', 'Samsung', 'samsung|S95F|55'],
  ['Samsung 83" S95F OLED 4K Smart TV (2025)', 'TQ83S95FATXXC', 'Samsung', 'samsung|S95F|83'],
  ['Samsung QN90F Neo QLED 65"', 'QE65QN90FATXXC', 'Samsung', 'samsung|QN90F|65'],
  ['Samsung 75" Q7F QLED 4K TV', 'TQ75Q7FAAUXXC', 'Samsung', 'samsung|Q7F|75'],
  ['Samsung 50" Crystal UHD DU8005 4K Smart TV', 'UE50DU8005KXXC', 'Samsung', 'samsung|DU8005|50'],
  ['Samsung 55" The Frame LS03D', 'QE55LS03DAUXXC', 'Samsung', 'samsung|LS03D|55'],
  ['Samsung 55" Q80D QLED', 'GQ55Q80D', 'Samsung', 'samsung|Q80D|55'],
  ['LG OLED evo C5 55" 4K Smart TV', 'OLED55C54LA', 'LG', 'lg|C5|55'],
  ['LG OLED evo B6 65"', 'OLED65B6ELC', 'LG', 'lg|B6|65'],
  ['LG 55" QNED80 4K TV', '55QNED80A6A', 'LG', 'lg|QNED80|55'],
  ['LG 65" NanoCell 81', '65NANO81T6A', 'LG', 'lg|NANO81|65'],
  ['Sony BRAVIA 7 55" Mini LED', 'K-55XR80', 'Sony', 'sony|XR80|55'],
  ['Sony BRAVIA 7 65" Mini LED', 'K65XR70', 'Sony', 'sony|XR70|65'],
  ['Sony 55" X75WL 4K TV', 'KD55X75WLPAEP', 'Sony', 'sony|X75WL|55'],
  ['TCL 55" C8K QD-Mini LED TV', '55C8K', 'TCL', 'tcl|C8K|55'],
  ['TCL 65" C7K Mini LED', '65C7K', 'TCL', 'tcl|C7K|65'],
  ['Philips 55" OLED 4K Ambilight', '55OLED809/12', 'Philips', 'philips|OLED809|55'],
  ['Philips 65" 4K Ambilight', '65PUS8900/12', 'Philips', 'philips|PUS8900|65'],
  ['Hisense 55" U7 Mini LED', '55U7NQ', 'Hisense', 'hisense|U7NQ|55'],
  ['Hisense 65" E7 QLED', '65E7Q', 'Hisense', 'hisense|E7Q|65'],
  ['Sharp 55" 4K Smart TV', '55HL4465E', 'Sharp', 'sharp|HL4465E|55'],
  ['Panasonic 65" OLED Z95A', 'TV-65Z95A', 'Panasonic', 'panasonic|Z95A|65'],
  ['Samsung Odyssey G5 27" gamingskjerm', 'LS27DG502EUXEN', 'Samsung', 'samsung|DG502|27'],
  ['LG UltraGear 27" OLED monitor', '27GR95QE-B', 'LG', 'lg|GR95QE|27'],
  ['Samsung 55" Crystal UHD U7005H', 'TU55U7005HUXNA', 'Samsung', 'samsung|U7005|55'],
  ['27" Samsung Odyssey OLED G6 S27DG602SU', 'S27DG602SU', 'Samsung', 'samsung|DG602|27'],
  ['27" LG UltraGear 27GX704A-B - QHD', '27GX704A-B.AEU', 'LG', 'lg|GX704A|27'],
  // brand from the name when the shop gives none; model from a name token
  ['Samsung TQ65S95FATXXC 65" OLED TV', '', '', 'samsung|S95F|65'],
  // the name alone: same words once the size is taken out
  ['Samsung 55" S95F OLED Smart TV', '', 'Samsung', 'samsung|S95F|55'],
  ['LG 65 tommer C5 OLED evo TV', '', 'LG', 'lg|C5|65'],
  ['Sony 75-inch X90L TV (sort)', '', 'Sony', 'sony|X90L|75'],
  ['TCL 139 cm C69B QLED TV', '', 'TCL', 'tcl|C69B|55'],
  // negatives
  ['Samsung HW-Q990F 11.1.4 soundbar', 'HW-Q990F', 'Samsung', null],
  ['Samsung Q-series soundbar 55"', 'HW-Q800D', 'Samsung', null],
  ['Samsung veggfeste for TV 55" TQ55S95F', 'WMN-B30', 'Samsung', null],
  ['Samsung fjernkontroll til 55" TV', 'BN59-01432A', 'Samsung', null],
  ['Sony TV-benk for 55" TV KD-55X75WL', 'SU-FS55', 'Sony', null],
  ['Vogels wall mount 55" TV', 'MA3000', 'Vogels', null],
  ['LG OLED55C54LA fjernkontroll Magic Remote', 'AN-MR24GA', 'LG', null],
  ['Samsung Galaxy Tab S9 11"', 'SM-X710', 'Samsung', null],
  ['Samsung 55" smart TV', '', 'Samsung', null],
  ['Unknownbrand 55" C8K TV', '55C8K', 'Unknownbrand', null],
  ['Sony PlayStation 5 Slim', 'CFI-2016', 'Sony', null],
  ['Philips Hue lightstrip for TV 55"', 'LS55', 'Philips', null],
];

test('series key: a table of real-looking model numbers and names', () => {
  assert.ok(TABLE.length >= 30);
  for (const [name, mpn, brand, want] of TABLE) {
    const k = S.keyOf({ name, mpn, brand });
    const got = k ? `${k.brand}|${k.key.split('|').slice(1).join('|')}|${k.size}` : null;
    assert.equal(got, want, `${name} [${mpn}]`);
  }
});

test('series key: different series never share a key, the same series in two sizes does', () => {
  const k = (name, mpn, brand) => S.keyOf({ name, mpn, brand }).key;
  assert.equal(k('a', 'TQ55S95FATXXC', 'Samsung'), k('b', 'TQ77S95FATXXC', 'Samsung'));
  assert.notEqual(k('a', 'TQ55S95FATXXC', 'Samsung'), k('b', 'TQ55S95DATXXC', 'Samsung'));
  assert.notEqual(k('a', 'TQ55S90FATXXC', 'Samsung'), k('b', 'TQ55S95FATXXC', 'Samsung'));
  assert.notEqual(k('a', 'OLED55C54LA', 'LG'), k('b', 'OLED55B64LA', 'LG'));
  assert.notEqual(k('a', '55OLED809/12', 'Philips'), k('b', '55OLED819/12', 'Philips'));
  assert.notEqual(k('a', '55C8K', 'TCL'), k('b', '55C7K', 'TCL'));
  assert.equal(S.keyOf({ name: 'Samsung 55" S95F OLED TV', brand: 'Samsung' }).key, S.keyOf({ name: 'Samsung 65" S95F TV', brand: 'Samsung' }).key, 'a series code in the name is the model key (changed: was a words key)');
  assert.notEqual(S.keyOf({ name: 'Samsung 55" S95F OLED TV', brand: 'Samsung' }).key, S.keyOf({ name: 'Samsung 65" S90F TV', brand: 'Samsung' }).key);
});

test('series key: rows are read from their merged shop entries too', () => {
  const k = S.keyOf({ name: 'Samsung OLED', mpn: '', brand: 'Samsung', shops: [{ name: 'x', mpn: 'TQ55S95FATXXC' }] });
  assert.equal(k.series, 'S95F');
});

test('default size: 55 if present, else nearest to 55, a tie goes to the smaller', () => {
  assert.equal(S.defaultSize([48, 55, 65]), 55);
  assert.equal(S.defaultSize([65, 77, 83]), 65);
  assert.equal(S.defaultSize([43, 50, 65]), 50);
  assert.equal(S.defaultSize([50, 60]), 50);
  assert.equal(S.defaultSize([75, 85]), 75);
});

function merged(items) {
  const m = globalThis.PriceMerge.createMerger();
  for (const [site, list] of Object.entries(items)) m.add(site, list);
  return m;
}
const it = (id, name, mpn, price, rank, extra = {}) => ({ id, name, mpn, price, rank, brand: 'Samsung', ean: '', ...extra });

test('build: rows of one series fold into one unit at the place of the first, others stay rows', () => {
  const m = merged({
    power: [it('1', 'Samsung 55" S95F OLED', 'TQ55S95FATXXC', 20000, 1), it('2', 'Samsung 65" S95F OLED', 'TQ65S95FATXXC', 30000, 3), it('3', 'Samsung HW-Q990F soundbar', 'HW-Q990F', 9000, 2), it('4', 'Samsung 77" S95F OLED', 'TQ77S95FATXXC', 40000, 4)],
    elkjop: [it('a', 'Samsung 55" S95F OLED', 'TQ55S95FATXXC', 19500, 1), it('b', 'Samsung 55" Q7F', 'TQ55Q7FAAUXXC', 8000, 5)],
  });
  const units = S.build(m.view());
  assert.deepEqual(units.map((u) => u.type), ['series', 'row', 'row']);
  const s = units[0];
  assert.deepEqual(s.sizes, [55, 65, 77]);
  assert.equal(s.title, 'Samsung S95F OLED');
  assert.equal(s.members[0].row.price, 19500, 'the 55 inch row is the merged one');
});

test('build: a series needs two sizes; two rows of one size do not both join', () => {
  const m = merged({ power: [it('1', 'Samsung 55" S95F OLED', 'TQ55S95FATXXC', 20000, 1), it('2', 'Samsung 55" S95F OLED demo', 'TQ55S95FATXXC', 18000, 2)] });
  assert.equal(S.build(m.view()).every((u) => u.type === 'row'), true);
  m.add('proshop', [it('9', 'Samsung 65" S95F OLED', 'TQ65S95FATXXC', 30000, 1)]);
  const units = S.build(m.view());
  assert.equal(units.filter((u) => u.type === 'series').length, 1);
});

test('build: later items (Load more) join the series that is already there', () => {
  const m = merged({ power: [it('1', 'Samsung 55" S95F OLED', 'TQ55S95FATXXC', 20000, 1), it('2', 'Samsung 65" S95F OLED', 'TQ65S95FATXXC', 30000, 2)] });
  assert.deepEqual(S.build(m.view())[0].sizes, [55, 65]);
  m.add('power', [it('3', 'Samsung 83" S95F OLED', 'TQ83S95FATXXC', 70000, 11)]);
  const units = S.build(m.view());
  assert.equal(units.length, 1);
  assert.deepEqual(units[0].sizes, [55, 65, 83]);
});

test('build: outlet-only rows are never folded', () => {
  const rows = [{ id: 1, name: 'Samsung 55" S95F', mpn: 'TQ55S95FATXXC', brand: 'Samsung', outletOnly: true, shops: [] }, { id: 2, name: 'Samsung 65" S95F', mpn: 'TQ65S95FATXXC', brand: 'Samsung', outletOnly: true, shops: [] }];
  assert.equal(S.build(rows).every((u) => u.type === 'row'), true);
});
