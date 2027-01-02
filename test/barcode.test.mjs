// The barcode encoder against reference encodings written out by hand, digit by digit (L = odd parity, G = even, R = right side).
import { test } from 'node:test';
import assert from 'node:assert/strict';

await import('../gateway/ui/barcode.js');
const B = globalThis.Barcode;
const bits = (...segs) => segs.join('');

test('EAN-13 4006381333931: parity LGLLGG, guards 101 / 01010 / 101', () => {
  const want = bits('101',
    '0001101', '0100111', '0101111', '0111101', '0001001', '0110011', // 0 0 6 3 8 1 as L G L L G G
    '01010',
    '1000010', '1000010', '1000010', '1110100', '1000010', '1100110', // 3 3 3 9 3 1 (R)
    '101');
  const e = B.encode('4006381333931', 'EAN-13');
  assert.equal(e.bits, want);
  assert.equal(e.bits.length, 95);
});

test('UPC-A 036000291452 is EAN-13 0036000291452: the first digit 0 gives all-L on the left', () => {
  const want = bits('101',
    '0001101', '0111101', '0101111', '0001101', '0001101', '0001101', // 0 3 6 0 0 0 (L)
    '01010',
    '1101100', '1110100', '1100110', '1011100', '1001110', '1101100', // 2 9 1 4 5 2 (R)
    '101');
  assert.equal(B.encode('036000291452', 'UPC-A').bits, want);
  assert.equal(B.encode('0036000291452', 'EAN-13').bits, want, 'the same bars');
});

test('EAN-8 96385074: all L on the left, R on the right', () => {
  const want = bits('101', '0001011', '0101111', '0111101', '0110111', '01010', '1001110', '1110010', '1000100', '1011100', '101');
  const e = B.encode('96385074', 'EAN-8');
  assert.equal(e.bits, want);
  assert.equal(e.bits.length, 67);
});

test('EAN-13 5901234123457: the first digit 5 picks the parity LGGLLG', () => {
  const e = B.encode('5901234123457', 'EAN-13').bits;
  const L = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011'];
  // G is the R pattern (the complement of L) read backwards
  const G = (d) => [...L[d]].map((c) => (c === '1' ? '0' : '1')).reverse().join('');
  const left = [[9, 'L'], [0, 'G'], [1, 'G'], [2, 'L'], [3, 'L'], [4, 'G']];
  left.forEach(([d, k], i) => assert.equal(e.slice(3 + i * 7, 10 + i * 7), k === 'L' ? L[d] : G(d), `left digit ${i + 1}`));
  // right: 1 2 3 4 5 7 as the complement of L
  [1, 2, 3, 4, 5, 7].forEach((d, i) => assert.equal(e.slice(50 + i * 7, 57 + i * 7), [...L[d]].map((c) => (c === '1' ? '0' : '1')).join(''), `right digit ${i + 1}`));
});

test('ITF-14 10012345678902: start 1010, stop 11101, wide = 3 modules, bars and spaces interleaved', () => {
  const e = B.encode('10012345678902', 'GTIN-14');
  assert.equal(e.kind, 'ITF-14');
  assert.equal(e.bits.length, 4 + 7 * 18 + 5);
  assert.ok(e.bits.startsWith('1010') && e.bits.endsWith('11101'));
  // first pair 1,0: the bars of 1 (wnnnw) and the spaces of 0 (nnwwn), element by element
  assert.equal(e.bits.slice(4, 22), '111' + '0' + '1' + '0' + '1' + '000' + '1' + '000' + '111' + '0');
});

test('check digit and length are validated; nothing is drawn for a bad code', () => {
  assert.equal(B.encode('4006381333932', 'EAN-13'), null);
  assert.equal(B.encode('40063813339', 'EAN-13'), null);
  assert.equal(B.encode('96385075', 'EAN-8'), null);
  assert.equal(B.encode('036000291453', 'UPC-A'), null);
  assert.equal(B.encode('10012345678903', 'GTIN-14'), null);
  assert.equal(B.encode('', 'EAN-13'), null);
  assert.equal(B.encode('abc', 'EAN-13'), null);
  assert.equal(B.encode('4006381333931', 'Code'), null);
  assert.equal(B.encode('4006381333931', 'UPC-A'), null);
});
