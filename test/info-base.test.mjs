import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanInfo, cleanDoc } from '../gateway/info.mjs';
import { loadConfig } from '../gateway/config.mjs';

test('cleanInfo bounds everything and keeps only https urls', () => {
  const i = cleanInfo({
    name: '<b>TV</b>', gtins: ['8806096768037', '8806096768037', '12', 4548736132580],
    images: ['https://a.example/1.jpg', 'http://a.example/2.jpg', 'javascript:alert(1)', 'https://u:p@a.example/3.jpg'],
    specGroups: [{ name: 'Skjerm', rows: [['Type', 'OLED'], ['Empty', ''], null] }, { name: 'none', rows: [] }],
    docs: [{ type: 'manual', url: 'https://a.example/m.pdf', lang: 'NO', size: 10 }, { type: 'x', url: 'https://a.example/x.pdf' }, { url: 'file:///etc/passwd' }],
  });
  assert.deepEqual(i.gtins, ['8806096768037', '4548736132580']);
  assert.deepEqual(i.images, ['https://a.example/1.jpg']);
  assert.deepEqual(i.specGroups, [{ name: 'Skjerm', rows: [['Type', 'OLED']] }]);
  assert.deepEqual(i.docs.map((d) => [d.type, d.lang, d.size]), [['manual', 'no', 10], ['other', '', null]]);
  assert.deepEqual(cleanInfo(null).gtins, []);
  assert.equal(cleanDoc(null), null);
});

test('config: Icecat is not set up unless a token or shopname is given', () => {
  const base = { BRMCP_HOSTNAME: 'localhost' };
  assert.deepEqual(loadConfig({ env: base }).info.icecat, { token: '', shopname: '', lang: 'no' });
  assert.equal(loadConfig({ env: { ...base, BRMCP_ICECAT_TOKEN: 'abc' } }).info.icecat.token, 'abc');
  assert.throws(() => loadConfig({ env: { ...base, BRMCP_ICECAT_LANG: 'norsk!' } }), /BRMCP_ICECAT_LANG/);
});

test('cleanInfo keeps ingredient lists whole, and marks what it cuts', () => {
  const rows = (name, n) => cleanInfo({ specGroups: [{ name, rows: [['x', 'a'.repeat(n)]] }] }).specGroups[0].rows[0][1];
  assert.equal(rows('Ingredients', 4000).length, 4000);
  assert.ok(!rows('Ingredients', 4000).endsWith('…'));
  for (const [name, max] of [['Ingredients', 4000], ['Other', 400]]) {
    const cut = rows(name, max + 1);
    assert.equal(cut.length, max);
    assert.ok(cut.endsWith('…'));
  }
});
