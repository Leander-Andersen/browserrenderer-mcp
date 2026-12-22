import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createExtraSources, MAX_BYTES, USER_AGENT } from '../gateway/info-sources.mjs';
import { cleanInfo } from '../gateway/info.mjs';

const CODE = '3017620422003';
const q = (digits = CODE, extra = {}) => ({ digits, g14: digits.padStart(14, '0'), search: '', brand: '', model: '', ...extra });
const reply = (body, status = 200, headers = {}) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers });

function setup(answer, opts = {}) {
  const calls = [];
  const logs = [];
  const fetchImpl = async (url, init) => { calls.push({ url, init }); return answer(url, init); };
  const sources = Object.fromEntries(createExtraSources({ fetchImpl, log: (m) => logs.push(m), ...opts }).map((s) => [s.id, s]));
  return { sources, calls, logs };
}
const IDS = ['upcitemdb', 'openfoodfacts', 'openproductsfacts'];

test('three fallback sources, in order', () => {
  const list = createExtraSources({ cfg: {} });
  assert.deepEqual(list.map((s) => [s.id, s.label, s.fallback]), [
    ['upcitemdb', 'UPCitemdb', true], ['openfoodfacts', 'Open Food Facts', true], ['openproductsfacts', 'Open Products Facts', true],
  ]);
});

test('UPCitemdb: found, without offers or shop pictures', async () => {
  const { sources, calls } = setup(() => reply({
    code: 'OK', total: 2,
    items: [
      { ean: '4006381333931', title: 'Something else' },
      { ean: '0740617344783', upc: '740617344783', title: 'Kingston NV3 2TB', brand: 'Kingston', model: 'SNV3S/2000G', description: 'Kingston NV3 2TB',
        weight: '0.21lb', category: 'SSD', images: ['https://shop.example/a.jpg'], offers: [{ merchant: 'x', price: 1, link: 'https://shop.example' }] },
    ],
  }));
  const r = await sources.upcitemdb.lookup(q('0740617344783'));
  assert.equal(r.status, 'ok');
  assert.equal(calls[0].url, 'https://api.upcitemdb.com/prod/trial/lookup?upc=0740617344783');
  const i = cleanInfo(r.info);
  assert.deepEqual([i.name, i.brand, i.mpn, i.category, i.description], ['Kingston NV3 2TB', 'Kingston', 'SNV3S/2000G', 'SSD', '']);
  assert.deepEqual(i.gtins, ['0740617344783', '740617344783']);
  assert.deepEqual(i.images, []);
  assert.deepEqual(i.specGroups, [{ name: 'Details', rows: [['Weight', '0.21lb']] }]);
  assert.doesNotMatch(JSON.stringify(r), /shop\.example|merchant/);
});

test('UPCitemdb: empty, another code, invalid code, limits', async () => {
  const one = async (body, status) => (await setup(() => reply(body, status)).sources.upcitemdb.lookup(q()));
  assert.equal((await one({ code: 'OK', total: 0, items: [] })).status, 'not_found');
  assert.equal((await one({ code: 'OK', items: [{ ean: '4006381333931', title: 'Other' }] })).status, 'not_found');
  assert.equal((await one({ code: 'INVALID_UPC' }, 400)).status, 'not_found');
  assert.deepEqual(await one({ code: 'EXCEED_LIMIT' }, 429), { status: 'limit' });
  assert.deepEqual(await one({ code: 'TOO_FAST' }, 429), { status: 'limit', retryMs: 60000 });
  assert.deepEqual(await one({ code: 'SERVER_ERR' }, 500), { status: 'error', error: 'HTTP 500' });
});

const FOOD = {
  code: CODE, status: 1,
  product: {
    code: CODE, product_name: 'Nutella', product_name_no: 'Nutella pålegg', brands: 'Ferrero, Nutella', quantity: '400 g',
    categories: 'Spreads, Cocoa and hazelnut spreads', ingredients_text: 'sugar, palm oil', ingredients_text_no: 'sukker, palmeolje',
    nutriments: { 'energy-kcal_100g': 539, fat_100g: '30.9', salt_100g: 0.107, sugars_100g: 'lots' },
    image_front_url: 'https://images.openfoodfacts.org/images/products/301/front.400.jpg',
  },
};

test('Open Food Facts: found, Norwegian texts first, nutrients per 100 g, ODbL credit', async () => {
  const { sources, calls } = setup(() => reply(FOOD));
  const r = await sources.openfoodfacts.lookup(q());
  assert.equal(r.status, 'ok');
  assert.match(calls[0].url, /^https:\/\/world\.openfoodfacts\.org\/api\/v2\/product\/3017620422003\.json\?fields=code,product_name/);
  assert.equal(calls[0].init.headers['user-agent'], USER_AGENT);
  assert.match(USER_AGENT, /^browserrenderer-mcp\/\d+\.\d+\.\d+ \(https:\/\/github\.com\/[^@ ]+\)$/);
  const i = cleanInfo(r.info);
  assert.deepEqual([i.name, i.brand, i.category, i.attribution], ['Nutella pålegg', 'Ferrero', 'Cocoa and hazelnut spreads', 'Open Food Facts (ODbL)']);
  assert.equal(i.link, 'https://world.openfoodfacts.org/product/3017620422003');
  assert.deepEqual(i.images, [FOOD.product.image_front_url]);
  assert.deepEqual(i.specGroups, [
    { name: 'Product', rows: [['Quantity', '400 g']] },
    { name: 'Ingredients', rows: [['Ingredients', 'sukker, palmeolje']] },
    { name: 'Nutrition per 100 g', rows: [['Energy (kcal)', '539 kcal'], ['Fat', '30.9 g'], ['Salt', '0.11 g']] },
  ]);
});

test('Open Products Facts: found, a picture from another host is dropped', async () => {
  const { sources, calls } = setup(() => reply({ code: CODE, status: 1, product: { product_name: 'Batteries', image_front_url: 'https://evil.example/a.jpg' } }));
  const r = await sources.openproductsfacts.lookup(q());
  assert.equal(calls[0].url, 'https://world.openproductsfacts.org/api/v2/product/3017620422003.json');
  assert.equal(r.status, 'ok');
  assert.deepEqual(r.info.images, []);
  assert.equal(r.info.attribution, 'Open Products Facts (ODbL)');
});

test('open databases: unknown code, wrong code in the answer, empty entry, 429', async () => {
  for (const id of ['openfoodfacts', 'openproductsfacts']) {
    const one = async (body, status) => (await setup(() => reply(body, status)).sources[id].lookup(q()));
    assert.equal((await one({ code: CODE, status: 0, status_verbose: 'product not found' }, 404)).status, 'not_found');
    assert.equal((await one({ code: CODE, status: 0 })).status, 'not_found');
    assert.equal((await one({ ...FOOD, code: '4006381333931' })).status, 'not_found');
    assert.equal((await one({ code: CODE, status: 1, product: {} })).status, 'not_found');
    assert.equal((await one('slow down', 429)).status, 'limit');
  }
});

test('every source: bad JSON, too large, network error, foreign redirect', async () => {
  const cases = [
    [() => reply('<html>nope'), 'bad answer'],
    [() => reply('x'.repeat(MAX_BYTES + 1)), 'answer too large'],
    [() => reply('{}', 200, { 'content-length': String(MAX_BYTES + 1) }), 'answer too large'],
    [() => { throw new TypeError('fetch failed https://secret.example'); }, 'could not connect'],
    [() => new Response(null, { status: 302, headers: { location: 'https://evil.example/x' } }), 'redirect to another site'],
  ];
  for (const [answer, why] of cases) {
    for (const id of IDS) {
      const { sources, calls, logs } = setup(answer);
      assert.deepEqual(await sources[id].lookup(q()), { status: 'error', error: why }, `${id}: ${why}`);
      assert.equal(calls.length, 1);
      assert.ok(logs.every((l) => !l.includes('://')));
    }
  }
});

test('a redirect on the same host is followed, a loop is not', async () => {
  let n = 0;
  const once = setup((url) => (n++ ? reply(FOOD) : new Response(null, { status: 301, headers: { location: `${new URL(url).pathname}?moved=1` } })));
  assert.equal((await once.sources.openfoodfacts.lookup(q())).status, 'ok');
  assert.equal(once.calls[1].init.redirect, 'manual');
  const loop = setup((url) => new Response(null, { status: 301, headers: { location: url } }));
  assert.equal((await loop.sources.openfoodfacts.lookup(q())).error, 'too many redirects');
  assert.equal(loop.calls.length, 3);
});

test('timeout, and a caller who gave up is not counted', async () => {
  const hang = (url, { signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
  const alive = setInterval(() => {}, 1000); // AbortSignal.timeout does not keep the process running
  try {
    for (const id of IDS) assert.deepEqual(await setup(hang, { timeoutMs: 20 }).sources[id].lookup(q()), { status: 'error', error: 'timeout' });
    const gone = new AbortController();
    const p = setup(hang).sources.upcitemdb.lookup(q(CODE, { signal: gone.signal }));
    gone.abort();
    assert.deepEqual(await p, { status: 'error', skipped: true });
  } finally { clearInterval(alive); }
});

test('no code, nothing asked; a 14-digit form is sent as 13', async () => {
  const { sources, calls } = setup(() => reply({ code: 'OK', items: [] }));
  for (const id of IDS) assert.deepEqual(await sources[id].lookup({ digits: '', g14: '', brand: 'Sony', model: 'X' }), { status: 'not_found', skipped: true });
  assert.equal(calls.length, 0);
  await sources.upcitemdb.lookup(q('04548736132580'));
  assert.match(calls[0].url, /upc=4548736132580$/);
});
