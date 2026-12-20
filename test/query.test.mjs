import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { parseQuery, searchTexts, filterItems, matchItem, mergeLines, MAX_TERMS } from '../gateway/query.mjs';
import { createUi } from '../gateway/ui.mjs';

const texts = (q) => searchTexts(parseQuery(q));

test('plain text, codes, URLs and EANs are not advanced', () => {
  for (const q of ['oled 55 c4', 'airfryer', 'wh-1000xm5', 'OLED48B6ELC.AEU', 'NA352/00', 'sony wh-1000xm5 black', '7332543846260', '7332 5438 46260', 'https://www.power.no/p/1?a=b|c', 'or not and', 'x - y', 'a-b', '']) {
    assert.equal(parseQuery(q).advanced, false, q);
  }
  // a hyphen inside a token is no operator; only at the start of a token
  assert.deepEqual(parseQuery('wh-1000xm5 -refurb').not.map((a) => a.v), ['refurb']);
  assert.deepEqual(parseQuery('wh-1000xm5 -refurb').and.map((a) => a.v), ['wh-1000xm5']);
});

test('the example query', () => {
  const p = parseQuery('oled 55 (c4 | c5) -refurb "evo"');
  assert.equal(p.advanced, true);
  assert.deepEqual(p.and.map((a) => a.v), ['oled', '55', 'evo']);
  assert.deepEqual(p.groups, [[[{ v: 'c4', phrase: false }], [{ v: 'c5', phrase: false }]]]);
  assert.deepEqual(p.not, [{ v: 'refurb', phrase: false }]);
  assert.deepEqual(searchTexts(p), { texts: ['oled 55 evo c4', 'oled 55 evo c5'], capped: false });
});

test('NOT, negated phrase, OR without parentheses, uppercase OR', () => {
  assert.deepEqual(parseQuery('tv NOT used').not.map((a) => a.v), ['used']);
  assert.deepEqual(parseQuery('tv -"open box"').not, [{ v: 'open box', phrase: true }]);
  assert.deepEqual(texts('tv -"open box"').texts, ['tv']);
  assert.deepEqual(texts('oled c4 | c5').texts, ['oled c4', 'oled c5']);
  assert.deepEqual(texts('oled c4|c5').texts, ['oled c4', 'oled c5']);
  assert.deepEqual(texts('oled c4 OR c5 OR c6').texts, ['oled c4', 'oled c5', 'oled c6']);
  assert.equal(parseQuery('oled c4 or c5').advanced, false, 'lower case or is a word');
  assert.deepEqual(texts('(oled 55 | qled 65) lg').texts, ['lg oled 55', 'lg qled 65']);
  assert.deepEqual(texts('"wh 1000" black').texts, ['wh 1000 black']);
});

test('malformed, nested or empty input degrades to plain text', () => {
  for (const q of ['tv "unclosed', 'tv (a | b', 'tv a | b)', 'tv ((a | b) c)', 'tv |', '| tv', 'tv a |', 'tv NOT', 'tv -', '(a | )', 'tv -a | b', 'tv ""', '()', 'tv (a | NOT b)']) {
    assert.equal(parseQuery(q).advanced, false, q);
  }
  assert.equal(parseQuery(null).advanced, false);
});

test('only negative words: advanced with no search text', () => {
  const p = parseQuery('-refurb -used');
  assert.equal(p.advanced, true);
  assert.deepEqual(searchTexts(p).texts, []);
});

test('term cap and expansion cap', () => {
  const many = Array.from({ length: MAX_TERMS + 1 }, (_, i) => `w${i}`).join(' ');
  assert.equal(parseQuery(`${many} -x`).advanced, false);
  assert.equal(parseQuery(`${many.split(' ').slice(0, MAX_TERMS - 1).join(' ')} -x`).advanced, true);
  const r = texts('(a|b) (c|d) (e|f)');
  assert.equal(r.texts.length, 4);
  assert.equal(r.capped, true);
  assert.deepEqual(r.texts, ['a c e', 'a c f', 'a d e', 'a d f']);
  assert.equal(texts('(a|b) (c|d)').capped, false);
  assert.equal(texts('(a|a) x').texts.length, 1, 'identical alternatives are searched once');
});

test('Norwegian letters and case', () => {
  const p = parseQuery('ÆØÅ -"Bjørn Ål"');
  assert.deepEqual(p.and.map((a) => a.v), ['æøå']);
  assert.deepEqual(p.not.map((a) => a.v), ['bjørn ål']);
  assert.equal(matchItem(parseQuery('ÆØÅ "grå  skap"'), { name: 'Stort æøå Grå Skap' }), true);
  assert.equal(matchItem(parseQuery('"grå" -Sølv'), { name: 'Grå SØLV' }), false);
});

const items = [
  { id: '1', name: 'LG OLED55C4 TV', mpn: 'OLED55C46LA', brand: 'LG', url: 'u1', rank: 1 },
  { id: '2', name: 'LG OLED55C5 TV', mpn: 'OLED55C56LA', brand: 'LG', url: 'u2', rank: 2 },
  { id: '3', name: 'LG OLED55C4 TV refurbished', mpn: 'X', brand: 'LG', url: 'u3', rank: 3 },
  { id: '4', name: 'Sony Bravia 55', mpn: 'KD55', brand: 'Sony', url: 'u4', rank: 4 },
];
test('filter: AND words, OR groups, NOT words and phrases over name, model and brand', () => {
  const f = (q) => filterItems(parseQuery(q), items).items.map((i) => i.id);
  assert.deepEqual(f('oled 55 (c4 | c5) -refurb'), ['1', '2']);
  assert.deepEqual(f('"oled55c4" -refurbished'), ['1']);
  assert.deepEqual(f('55 -"lg oled55c4"'), ['2', '4']);
  assert.deepEqual(f('tv NOT lg'), ['4'], 'plain words are not required in the item');
  assert.deepEqual(f('55 (sony | kd55)'), ['4']);
  assert.deepEqual(f('"oled55c46la"'), ['1'], 'the model number counts');
  assert.deepEqual(f('"sony" 55'), ['4'], 'so does the brand');
  assert.equal(filterItems(parseQuery('oled -lg'), items).removed, 3);
});

test('filter: plain AND words are left to the shop, only NOT / OR / phrases filter', () => {
  const coffee = [
    { id: 'a', name: 'Philips LatteGo espressomaskin', url: 'a', rank: 1 },
    { id: 'b', name: 'Nespresso Vertuo kapselmaskin', url: 'b', rank: 2 },
    { id: 'c', name: 'Moccamaster kaffetrakter', url: 'c', rank: 3 },
  ];
  const f = (q, list) => filterItems(parseQuery(q), list).items.map((i) => i.id);
  assert.deepEqual(f('kaffemaskin -nespresso', coffee), ['a', 'c']);
  assert.deepEqual(f('oled 55 (c4 | c5) -refurb', items), ['1', '2']);
  const evo = [{ id: 'e', name: 'LG oled evo 65', url: 'e', rank: 1 }, { id: 'f', name: 'LG oled 65', url: 'f', rank: 2 }];
  assert.deepEqual(f('"oled evo" 65', evo), ['e']);
  assert.equal(searchTexts(parseQuery('kaffemaskin -nespresso')).texts[0], 'kaffemaskin', 'the shop still gets the plain word');
});

test('mergeLines: de-duplicates by URL, filters, keeps the best rank, status rules', () => {
  const p = parseQuery('oled (c4 | c5) -refurb');
  const a = { site: 'power', status: 'ok', more: false, items: [items[0], items[2]] };
  const b = { site: 'power', status: 'ok', more: true, items: [{ ...items[0], rank: 1 }, items[1], items[3]] };
  const m = mergeLines('power', [a, b], p);
  assert.deepEqual(m.items.map((i) => i.id), ['1', '2']);
  assert.equal(m.more, true);
  assert.equal(m.filtered, 2);
  const none = mergeLines('power', [{ site: 'power', status: 'ok', more: false, items: [items[3]] }], p);
  assert.equal(none.status, 'not_found');
  assert.equal(none.reason, 'filtered');
  assert.equal(mergeLines('power', [{ site: 'power', status: 'error' }, { site: 'power', status: 'not_found' }], p).status, 'not_found');
  assert.equal(mergeLines('power', [{ site: 'power', status: 'blocked' }], p).status, 'blocked');
  assert.equal(mergeLines('power', [{ site: 'power', status: 'error' }, a], p).status, 'ok');
});

// ---- the endpoint, shops mocked ----
const textResult = (obj) => ({ content: [{ type: 'text', text: `### Result\n${JSON.stringify(obj)}\n### Ran Playwright code\n` }] });
const DOM = { elkjop: 'www.elkjop.no', komplett: 'www.komplett.no', proshop: 'www.proshop.no', power: 'www.power.no' };
// What each query text "finds" (the same at every shop); anything else finds one generic item.
const CATALOG = {
  'oled 55 c4': [['1', 'LG OLED55C4 TV'], ['3', 'LG OLED55C4 TV refurbished'], ['9', 'LG Soundbar']],
  'oled 55 c5': [['2', 'LG OLED55C5 TV'], ['1', 'LG OLED55C4 TV']],
  sony: [['4', 'Sony Bravia 55']],
};
function mockUpstream() {
  const calls = [];
  return {
    calls,
    async call(slot, name, args) {
      const P = JSON.parse(/const P = (\{.*\});\n/.exec(args.code)[1]);
      calls.push(P);
      const site = P.sites[0];
      const list = CATALOG[P.value] || [['7', `Thing ${P.value}`]];
      const mk = ([id, title], i) => {
        const url = `https://${DOM[site]}/p/${id}`;
        if (site === 'power') return { id, url, api: { title, price: 100 + i, mpn: `M${id}` } };
        if (site === 'proshop') return { id, url, name: title, price: `${100 + i},-`, mpn: `M${id}` };
        if (site === 'komplett') return { id, url, ld: { name: title, mpn: `M${id}`, offers: [{ price: String(100 + i) }] } };
        return { id, url, dyn: { title, mpn: `M${id}`, price: { current: [100 + i] } } };
      };
      return textResult({ v: 1, ms: 1, sites: { [site]: { status: 'ok', ms: 1, items: list.map(mk), more: false } } });
    },
  };
}
async function host() {
  const upstream = mockUpstream();
  const ui = createUi({ ui: { enabled: true, authOff: true }, upstream, log: () => {} });
  const srv = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (ui.owns(url.pathname)) ui.handle(req, res, url).catch(() => res.end());
    else { res.writeHead(404); res.end(); }
  });
  srv.listen(0, '127.0.0.1');
  await once(srv, 'listening');
  const base = `http://127.0.0.1:${srv.address().port}`;
  const get = (path) => fetch(base + path, { headers: { 'sec-fetch-site': 'same-origin' } });
  return { upstream, get, close: () => { srv.closeAllConnections(); srv.close(); } };
}
const ndjson = async (res) => (await res.text()).split('\n').filter(Boolean).map((l) => JSON.parse(l));

test('search endpoint: OR fans out per shop, de-duplicates, filters NOT, reports the plain texts', async () => {
  const h = await host();
  try {
    const r = await ndjson(await h.get(`/ui/api/search?q=${encodeURIComponent('oled 55 (c4 | c5) -refurb')}&sites=power,proshop`));
    const lines = r.filter((l) => l.site);
    assert.equal(lines.length, 2);
    for (const l of lines) {
      assert.equal(l.status, 'ok');
      assert.equal(l.advanced, true);
      assert.deepEqual(l.queries, ['oled 55 c4', 'oled 55 c5']);
      assert.deepEqual(l.items.map((i) => i.id).sort(), ['1', '2'], 'id 1 came from both searches once; refurbished and the soundbar are gone');
      assert.equal(l.filtered, 2);
      assert.equal(l.capped, undefined);
    }
    assert.deepEqual(h.upstream.calls.map((c) => `${c.sites[0]}:${c.value}`).sort(), ['power:oled 55 c4', 'power:oled 55 c5', 'proshop:oled 55 c4', 'proshop:oled 55 c5']);
    assert.deepEqual(r[r.length - 1], { done: true, advanced: true, queries: ['oled 55 c4', 'oled 55 c5'] });
  } finally { h.close(); }
});

test('search endpoint: everything filtered away -> not_found with a reason; capped is reported', async () => {
  const h = await host();
  try {
    const r = await ndjson(await h.get(`/ui/api/search?q=${encodeURIComponent('sony -bravia')}&sites=power`));
    const l = r.find((x) => x.site);
    assert.equal(l.status, 'not_found');
    assert.equal(l.reason, 'filtered');
    assert.equal(l.filtered, 1);
    const c = await ndjson(await h.get(`/ui/api/search?q=${encodeURIComponent('(a|b) (c|d) (e|f)')}&sites=komplett`));
    assert.equal(c.find((x) => x.site).capped, true);
    assert.equal(h.upstream.calls.filter((x) => x.value.length === 5).length, 4);
  } finally { h.close(); }
});

test('search endpoint: plain queries send exactly the same text and carry no advanced fields; unparsable input is plain; only-negatives is a 400', async () => {
  const h = await host();
  try {
    for (const q of ['wh-1000xm5', 'OLED48B6ELC.AEU', 'sony  wh-1000xm5', 'tv "unclosed']) {
      const r = await ndjson(await h.get(`/ui/api/search?q=${encodeURIComponent(q)}&sites=power`));
      const l = r.find((x) => x.site);
      assert.equal(l.status, 'ok');
      assert.equal(l.advanced, undefined);
      assert.equal(l.queries, undefined);
      assert.deepEqual(r[r.length - 1], { done: true });
    }
    assert.deepEqual(h.upstream.calls.map((c) => c.value), ['wh-1000xm5', 'OLED48B6ELC.AEU', 'sony  wh-1000xm5', 'tv "unclosed']);
    const bad = await h.get(`/ui/api/search?q=${encodeURIComponent('-refurb')}`);
    assert.equal(bad.status, 400);
    // raw=1 (the page's own model checks) never parses
    const raw = await ndjson(await h.get(`/ui/api/search?q=${encodeURIComponent('A "B" -C')}&sites=power&raw=1`));
    assert.equal(raw.find((x) => x.site).advanced, undefined);
    assert.equal(h.upstream.calls[h.upstream.calls.length - 1].value, 'A "B" -C');
  } finally { h.close(); }
});
