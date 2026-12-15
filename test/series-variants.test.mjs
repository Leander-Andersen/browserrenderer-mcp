// One TV, several variant codes: the series key ignores bundle SKUs, variant and region letters; rows of the same brand + series + size
// merge into one product row; a searched model code puts its row (then its series) first. Live data of 15.12.2026.
import { test } from 'node:test';
import assert from 'node:assert/strict';

await import('../gateway/ui/merge.js');
await import('../gateway/ui/series.js');
const S = globalThis.PriceSeries;
const M = globalThis.PriceMerge;

const id = (name, mpn, brand = 'LG') => { const k = S.keyOf({ name, mpn, brand }); return k ? `${k.key}|${k.size}` : null; };

test('LG QNED86: bundle SKUs and variant letters give one key per size', () => {
  const rows = [
    ['LG 65" QNED86 Evo MiniLED 4K Smart TV (2026)', 'L255065E534-BNDL', 'lg|QNED86|65'],
    ['LG 75" QNED86 Evo MiniLED 4K Smart TV (2026)', '75QNED86B6B.AEU', 'lg|QNED86|75'],
    ['LG 55" QNED86 Evo MiniLED 4k Smart TV (2026)', '55QNED86B6B.AEU', 'lg|QNED86|55'],
    ['LG 55" QNED86 Evo MiniLED 4k Smart TV (2026)', '55QNED86B6A', 'lg|QNED86|55'],
    ['LG 50" QNED86 Evo MiniLED 4k Smart TV (2026)', '50QNED86B6B.AEU', 'lg|QNED86|50'],
  ];
  for (const [n, m, want] of rows) assert.equal(id(n, m), want, `${n} [${m}]`);
  assert.equal(id('LG 43" Flatskjerm-TV LED 4K 43" QNED evo AI QNED8E Mini', '43QNED8EB3F.AEU'), 'lg|QNED8E|43', 'QNED8E is its own series');
  assert.notEqual(id('LG 55" QNED82 TV', '55QNED82B6A'), id('LG 55" QNED86 TV', '55QNED86B6A'));
  assert.equal(S.keyOf({ name: 'LG 65" QNED86 Evo', mpn: 'L255065E534-BNDL', brand: 'LG' }).how, 'model');
});

test('LG OLED: B6E, B68LA and B66LA are one series; B6 is not C6', () => {
  for (const mpn of ['OLED48B6ELC', 'OLED48B6ELC.AEU', 'OLED48B68LA.AEUD', 'OLED48B66LA']) assert.equal(id('LG 48" OLED TV', mpn), 'lg|B6|48', mpn);
  assert.equal(id('LG 48" B6E 4K OLED TV (2026)', ''), 'lg|B6|48', 'the name alone: B6E');
  assert.equal(id('LG 48" OLED B6E 4K TV 2026 - OLED48B6ELC', 'OLED48B6ELC'), 'lg|B6|48');
  assert.equal(id('LG 55" OLED evo C64 4K TV', ''), 'lg|C6|55');
  assert.notEqual(id('LG 48" OLED B6E', ''), id('LG 48" OLED C64', ''));
  assert.ok(!/^lg\|B6\|/.test(id('LG 48" B6E 4K TV', '') || ''), 'a bare letter+digit needs OLED in the name');
});

test('Samsung: the market prefix and the trailing letters do not change the series', () => {
  for (const mpn of ['QE55S85FAE', 'TQ55S85FAE', 'QE55S85FAT', 'GQ55S85FAUXZG']) assert.equal(id('Samsung 55" OLED TV', mpn, 'Samsung'), 'samsung|S85F|55', mpn);
  assert.equal(id('Samsung 55" S85F OLED TV', '', 'Samsung'), 'samsung|S85F|55');
  assert.notEqual(id('Samsung 55" S85F TV', '', 'Samsung'), id('Samsung 55" S90F TV', '', 'Samsung'));
});

test('Sony, Philips, TCL, Hisense: bare series codes read like their model numbers', () => {
  assert.equal(id('Sony BRAVIA 7 55" XR80 Mini LED', 'K-55XR80', 'Sony'), 'sony|XR80|55');
  assert.equal(id('Sony BRAVIA 7 55" XR80 Mini LED', '', 'Sony'), 'sony|XR80|55');
  assert.equal(id('Sony 55" X75WL TV', 'KD55X75WLPAEP', 'Sony'), id('Sony 55" X75WL TV', '', 'Sony'));
  assert.equal(id('Philips 55" OLED809 TV', '55OLED809/12', 'Philips'), id('Philips 55" OLED809 Ambilight TV', '', 'Philips'));
  assert.equal(id('TCL 55" C8K QD-Mini LED TV', '55C8K', 'TCL'), id('TCL 55" C8K TV', '', 'TCL'));
  assert.equal(id('Hisense 65" E7Q QLED', '65E7Q', 'Hisense'), id('Hisense 65" E7Q QLED TV', '', 'Hisense'));
  assert.equal(id('Sony 55" TV with HDR10 and 4K', '', 'Sony'), null, 'HDR10 is not a series');
});

const it = (idn, name, mpn, price, rank, brand = 'LG') => ({ id: idn, name, mpn, price, rank, brand, ean: '' });

test('merge: the same LG OLED 48" B6 at four shops is one row, each shop keeps its own variant code', () => {
  const m = M.createMerger();
  m.add('elkjop', [it('1', 'LG 48" B6E 4K OLED TV (2026)', 'OLED48B6ELC.AEU', 12990, 1)]);
  m.add('komplett', [it('2', 'LG 48" B6E 4K OLED TV (2026)', 'OLED48B6ELC.AEU', 12890, 1)]);
  m.add('power', [it('3', 'LG 48" OLED B6E 4K TV 2026 - OLED48B6ELC', 'OLED48B6ELC', 12790, 1)]);
  m.add('proshop', [it('4', 'LG 48" Flatskjerm-TV OLED 4K OLED48B68LA Smart TV', 'OLED48B68LA.AEUD', 12690, 1)]);
  const rows = m.view();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].shops.length, 4);
  assert.equal(rows[0].price, 12690);
  assert.deepEqual(rows[0].variants.map((v) => v.site).sort(), ['elkjop', 'komplett', 'power', 'proshop']);
  assert.equal(rows[0].variants.find((v) => v.site === 'proshop').mpn, 'OLED48B68LA.AEUD');
  assert.ok(rows[0].models.includes('OLED48B6ELC') && rows[0].models.includes('OLED48B68LA'), 'region suffixes are not part of a model');
});

test('merge: a bundle row joins its siblings by series + size; other series and other sizes stay apart', () => {
  const m = M.createMerger();
  m.add('komplett', [
    it('k65', 'LG 65" QNED86 Evo MiniLED 4K Smart TV (2026)', 'L255065E534-BNDL', 9990, 1),
    it('k75', 'LG 75" QNED86 Evo MiniLED 4K Smart TV (2026)', '75QNED86B6B.AEU', 12990, 2),
    it('k55', 'LG 55" QNED86 Evo MiniLED 4k Smart TV (2026)', '55QNED86B6B.AEU', 6990, 3),
  ]);
  m.add('elkjop', [
    it('e65', 'LG 65" QNED86 4K TV', '65QNED86B6A', 10490, 1),
    it('e55', 'LG 55" QNED82 4K TV', '55QNED82B6A', 5990, 2),
  ]);
  const rows = m.view();
  assert.equal(rows.length, 4, JSON.stringify(rows.map((r) => [r.name, r.shops.length])));
  const r65 = rows.find((r) => /65"/.test(r.name) && /QNED86/.test(r.name));
  assert.deepEqual(r65.shops.map((e) => e.site).sort(), ['elkjop', 'komplett']);
  assert.ok(rows.find((r) => /QNED82/.test(r.name)).shops.length === 1);
  assert.equal(rows.find((r) => /75"/.test(r.name)).shops.length, 1);
});

test('merge: two rows of one shop in the same series + size stay two rows', () => {
  const m = M.createMerger();
  m.add('komplett', [it('a', 'LG 55" QNED86 TV', '55QNED86B6B.AEU', 6990, 1), it('b', 'LG 55" QNED86 TV bundle', 'X1234567Y-BNDL', 7490, 2)]);
  assert.equal(m.view().length, 2);
});

test('search: the searched model comes first, then its series in other sizes', () => {
  const m = M.createMerger();
  m.add('komplett', [
    it('q', 'LG 55" QNED86 4K TV', '55QNED86B6B.AEU', 6990, 1),
    it('o55', 'LG 55" OLED B6E 4K TV', 'OLED55B6ELC', 15990, 2),
    it('o48', 'LG 48" B6E 4K OLED TV', 'OLED48B6ELC.AEU', 12990, 3),
    it('c', 'LG 48" C6 OLED', 'OLED48C64LA', 14990, 4),
  ]);
  const rows = m.view();
  const names = (list) => list.map((r) => r.mpn);
  assert.equal(names(rows)[0], '55QNED86B6B.AEU', 'the merger itself ranks the QNED first');
  for (const text of ['OLED48B6ELC.AEU', 'oled48b6elc', 'OLED48B68LA', 'lg OLED48B6ELC']) {
    const got = names(S.promote(rows, text));
    assert.equal(got[0], 'OLED48B6ELC.AEU', text);
    assert.equal(got[1], 'OLED55B6ELC', `${text}: the same series in another size second`);
    assert.deepEqual(got.slice(2), ['55QNED86B6B.AEU', 'OLED48C64LA'], `${text}: the rest keeps its order`);
  }
  assert.deepEqual(names(S.promote(rows, 'oled tv')), names(rows), 'no model code in the text: unchanged');
  assert.deepEqual(names(S.promote(rows, '55QNED86B6A')).slice(0, 1), ['55QNED86B6B.AEU'], 'another variant code of the same series and size');
});

test('search: promote reads the region suffix and the other shops\' codes', () => {
  const m = M.createMerger();
  m.add('power', [it('p', 'LG 48" OLED B6E', 'OLED48B6ELC', 12790, 5), it('x', 'LG 65" QNED86', '65QNED86B6B', 9000, 1)]);
  m.add('proshop', [it('s', 'LG 48" OLED48B68LA', 'OLED48B68LA.AEUD', 12690, 5)]);
  const rows = m.view();
  assert.equal(rows.length, 2);
  assert.equal(S.promote(rows, 'OLED48B68LA.AEUD')[0].shops.length, 2, 'matched through one shop\'s own variant code');
  const q = S.querySize({ brand: 'lg', series: 'B6', sizes: [48, 55] }, 'OLED48B6ELC.AEU');
  assert.equal(q, 48);
});
