// A mock upstream for the "Check other shops" tests and screenshots: products that a shop SELLS but does not list in its own
// first search window, so the merged row lacks that shop's chip. Power and Proshop lists carry no EAN (such rows merge by model
// number); Komplett and Elkjøp lists do.
//   generic list search ("airfryer"): each shop lists the products with listed[site], in catalogue order
//   lookup by EAN (kind "ean"):       a shop answers with the product when sells[site] is set, else not_found
//   lookup by model/text (kind "query" with another text): products whose model or name contains the text, plus decoys
//     (an accessory with the model in its NAME but another model number, and a same-name different model)
//   fail: { site: status } makes the shop answer that status to a lookup (not to the generic list)
//   lag: ms every lookup takes
const DOM = { elkjop: 'www.elkjop.no', komplett: 'www.komplett.no', proshop: 'www.proshop.no', power: 'www.power.no' };

function withCheck(d12) {
  const s = d12.split('').map(Number).reduce((a, x, i) => a + x * (i % 2 ? 3 : 1), 0);
  return d12 + String((10 - (s % 10)) % 10);
}

// id, model as the shop prints it, brand, name, ean, sells {site: price | [price, before]}, listed {site: true}, models {site: mpn the shop prints}
export const CATALOGUE = [
  { key: 'A', brand: 'Philips', name: 'Philips dual basket airfryer 9L', ean: withCheck('872038903299'), models: { all: 'NA352/00' },
    sells: { komplett: 990, power: 1099, proshop: [899, 1299], elkjop: null }, listed: { komplett: 1, power: 1 } },
  { key: 'B', brand: 'Ninja', name: 'Ninja Dual Zone airfryer ON400EU', ean: withCheck('622356240001'), models: { all: 'ON400EU', komplett: 'on400eu/01' },
    sells: { power: 1799, proshop: 1699, komplett: 1349, elkjop: null }, listed: { power: 1, proshop: 1 } },
  { key: 'D', brand: 'Philips', name: 'Philips Compact Baking Master Kit L airfryer', ean: withCheck('872038903500'), models: { all: 'HD9925/01' },
    sells: { proshop: 1500, power: 1450, komplett: null, elkjop: 1390 }, listed: { proshop: 1, power: 1 } },
  { key: 'E', brand: 'Smeg', name: 'Smeg Airfryer AFC01SBMEU', ean: withCheck('800601590001'), models: { all: 'AFC01SBMEU' },
    sells: { elkjop: 1999, komplett: 2090 }, listed: { elkjop: 1 } },
  { key: 'G', brand: 'Cosori', name: 'Cosori Premium 5.5 Litre airfryer CP-500', ean: withCheck('085427201001'), models: { all: 'CP500' },
    sells: { elkjop: 1300, komplett: 1290, proshop: 1235, power: 1310 }, listed: { elkjop: 1, komplett: 1, proshop: 1, power: 1 } },
];
// Only with checkMock({ chain: true }): listed by Power alone. Komplett finds it by model and prints its EAN; Proshop prints another
// model number (so a model search misses it) and carries no EAN in search, so only a second step by the EAN learned at Komplett reaches it.
export const CHAIN_ITEM = { key: 'H', brand: 'Tefal', name: 'Tefal Easy Fry XXL airfryer', ean: withCheck('301528901001'), models: { all: 'EY801D15', proshop: 'EY801D' },
  sells: { power: 1699, komplett: 1599, proshop: 1549, elkjop: null }, listed: { power: 1 } };
// Only with checkMock({ product: true }): not in any list. Proshop sells it but its page prints another GTIN, so an EAN lookup misses it there
// and only the model number finds it; Elkjøp does not sell it at all.
export const PROD_ITEM = { key: 'P', brand: 'Braun', name: 'Braun MultiQuick 9 stavmikser MQ9087X', ean: withCheck('402100001001'), models: { all: 'MQ9087X' },
  num: 20, sells: { komplett: 899, power: 879, proshop: 849, elkjop: null }, listed: {}, noEan: { proshop: true } };
// Only with checkMock({ many: n }): n products listed by Power alone, the other shops sell them (Komplett by EAN, Proshop by model).
const manyItem = (i) => ({ key: `Z${i}`, num: 100 + i, brand: 'Zeta', name: `Zeta toaster ${i} airfryer`, ean: withCheck(`70000000${String(1000 + i).padStart(4, '0')}`), models: { all: `ZT${1000 + i}X` },
  sells: { power: 500 + i, komplett: 450 + i, proshop: 480 + i, elkjop: null }, listed: { power: 1 } });
const ALL = [...CATALOGUE, CHAIN_ITEM];
// Decoys found by a model-number search: the model in the name only, or another model with the same name.
const DECOYS = [
  { id: '8101', match: 'on400eu', name: 'Tilbehør til Ninja ON400EU airfryer', mpn: 'ACC400', sites: { komplett: 99, elkjop: 120 } },
  { id: '8102', match: 'hd9925', name: 'Philips Compact Baking Master Kit L airfryer', mpn: 'HD9926/01', sites: { komplett: 217 } },
];

const money = (v) => (Array.isArray(v) ? v[0] : v);
const idOf = (p, site) => String(200000 + (p.num ?? ALL.indexOf(p)) * 11 + Object.keys(DOM).indexOf(site));
const mpnOf = (p, site) => p.models[site] || p.models.all;

function listItem(site, p) {
  const id = idOf(p, site); const url = `https://${DOM[site]}/p/${id}`;
  const v = p.sells[site]; const price = money(v); const before = Array.isArray(v) ? v[1] : null; const mpn = mpnOf(p, site);
  if (site === 'power') return { id, url, api: { title: p.name, price, previous: before, mpn, brand: p.brand } };
  if (site === 'proshop') return { id, url, name: p.name, price: `${price},-`, pre: before ? `${before},-` : '', mpn };
  if (site === 'komplett') return { id, url, ld: { name: p.name, mpn, gtin: p.ean, brand: p.brand, offers: [{ price: String(price) }] } };
  return { id, url, dyn: { title: p.name, mpn, gtin: p.ean, brand: p.brand, price: { current: [price], original: before ? [before] : null, discounted: !!before } } };
}
function decoyItem(site, d) {
  const url = `https://${DOM[site]}/p/${d.id}`; const price = d.sites[site];
  if (site === 'power') return { id: d.id, url, api: { title: d.name, price, mpn: d.mpn } };
  if (site === 'proshop') return { id: d.id, url, name: d.name, price: `${price},-`, mpn: d.mpn };
  if (site === 'komplett') return { id: d.id, url, ld: { name: d.name, mpn: d.mpn, offers: [{ price: String(price) }] } };
  return { id: d.id, url, dyn: { title: d.name, mpn: d.mpn, price: { current: [price] } } };
}
function detail(site, p) {
  const id = idOf(p, site); const url = `https://${DOM[site]}/p/${id}`;
  const v = p.sells[site]; const price = money(v); const before = Array.isArray(v) ? v[1] : null; const mpn = mpnOf(p, site);
  const ld = { name: p.name, mpn, gtin: p.ean, brand: p.brand, offers: [{ price: String(price), avail: 'InStock' }] };
  if (site === 'power') return { id, url, api: { title: p.name, price, previous: before, mpn, brand: p.brand, stock: 5 }, ld };
  if (site === 'proshop') return { id, url, ld, dom: before ? { pre: `${before},-` } : {} };
  if (site === 'komplett') return { id, url, ld, md: {} };
  return { id, url, ld, dyn: null };
}

export function checkMock({ lag = 0, fail = {}, total = 1, chain = false, product = false, many = 0 } = {}) {
  const calls = [];
  const CAT = many ? Array.from({ length: many }, (_, i) => manyItem(i)) : product ? [...CATALOGUE, PROD_ITEM] : chain ? ALL : CATALOGUE;
  const mock = {
    calls, fail, lag, active: 0, maxActive: 0,
    lookups: () => calls.filter((c) => c.kind === 'ean' || (c.kind === 'query' && c.limit === 5)),
    async call(slot, name, args) {
      const P = JSON.parse(/const P = (\{.*\});\n/.exec(args.code)[1]);
      calls.push(P);
      const site = P.sites[0];
      const text = (o) => ({ content: [{ type: 'text', text: `### Result\n${JSON.stringify({ v: 1, ms: 1, sites: { [site]: o } })}\n### Ran Playwright code\n` }] });
      const generic = P.kind === 'query' && /^airfryer$/i.test(P.value);
      if (!generic) {
        mock.active++; mock.maxActive = Math.max(mock.maxActive, mock.active);
        try { await new Promise((r) => setTimeout(r, mock.lag)); } finally { mock.active--; }
        if (mock.fail[site]) return text({ status: mock.fail[site], ms: 1 });
      }
      if (P.kind === 'ean') {
        const p = CAT.find((x) => x.sells[site] && !(x.noEan && x.noEan[site]) && P.g14 === x.ean.padStart(14, '0'));
        return text(p ? { status: 'ok', ms: 1, detail: detail(site, p) } : { status: 'not_found', ms: 1 });
      }
      if (generic) {
        const own = CAT.filter((p) => p.listed[site]);
        const items = own.slice(P.offset, P.offset + P.limit).map((p) => listItem(site, p));
        return text({ status: 'ok', ms: 1, items, more: P.offset + P.limit < Math.min(own.length, total * P.limit) });
      }
      const v = String(P.value).toLowerCase();
      const items = [];
      for (const d of DECOYS) if (d.sites[site] && v.includes(d.match)) items.push(decoyItem(site, d));
      for (const p of CAT) if (p.sells[site] && !p.listed[site] && `${p.name} ${mpnOf(p, site)}`.toLowerCase().includes(v)) items.push(listItem(site, p));
      return text(items.length ? { status: 'ok', ms: 1, items: items.slice(0, P.limit), more: false } : { status: 'not_found', ms: 1 });
    },
  };
  return mock;
}
