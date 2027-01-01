// A mock upstream for page tests: answers the list-mode browser code (search) with believable candidates
// that overlap between shops, so the merged list has multi-shop rows. Used by test/ui-browser.test.mjs
// and by the screenshot script.
const DOM = { elkjop: 'www.elkjop.no', komplett: 'www.komplett.no', proshop: 'www.proshop.no', power: 'www.power.no' };

// [model, brand, name stem, ean (only some shops serve it), per-shop [rank-ish order, price, before]]
const PRODUCTS = [
  ['NA352/00', 'Philips', 'Philips dual basket airfryer 9L', '8720389032998', { komplett: [1, 990], proshop: [4, 1049, 1299], elkjop: [2, 1190], power: [3, 1099] }],
  ['MAF671B1', 'Bosch', 'Bosch Serie 6 MAF671B1', '4242005401349', { proshop: [1, 1119, 1699], elkjop: [5, 1490], power: [7, 1390] }],
  ['ON400EU', 'Ninja', 'Ninja Dual Zone ON400EU', '', { proshop: [2, 1699], power: [1, 1799], komplett: [6, 1749] }],
  ['DZ100', 'Ninja', 'Ninja Dual Zone airfryer DZ100 (sort)', '', { elkjop: [1, 1999], komplett: [9, 2090] }],
  ['DUOHEATII', 'Chef Matteo', 'Chef Matteo Duoheat II airfryer', '', { power: [2, 998, 1498] }],
  ['NA231/00', 'Philips', 'Philips 2000 Series Airfryer NA231/00', '8720389035074', { komplett: [2, 799], proshop: [5, 849] }],
  ['HD9925/01', 'Philips', 'Philips Compact Baking Master Kit L HD9925/01', '', { proshop: [3, 217], elkjop: [3, 249] }],
  ['CP-50', 'Cosori', 'Cosori Premium 5.5 Litre CP-50', '', { proshop: [6, 1235], komplett: [4, 1290] }],
  ['AFC01SBMEU', 'Smeg', 'Smeg Airfryer AFC01SBMEU', '', { elkjop: [4, 3490], power: [4, 3399] }],
  ['OBAK-50', 'ON', 'ON bakepapir for airfryer (50 stk)', '', { komplett: [3, 99], power: [5, 129] }],
];

function raw(site, p, pos, price, before) {
  const [model, brand, name, ean] = p;
  const id = String(100000 + PRODUCTS.indexOf(p) * 7 + 1);
  const url = `https://${DOM[site]}/p/${id}`;
  if (site === 'power') return { id, url, api: { title: name, price, previous: before || null, mpn: model, brand } };
  if (site === 'proshop') return { id, url, name: site === 'proshop' ? name.replace(/ \(sort\)/, '') : name, price: `${price},-`, pre: before ? `${before},-` : '', mpn: model };
  if (site === 'komplett') return { id, url, ld: { name, mpn: model, gtin: ean, brand, offers: [{ price: String(price) }] } };
  return { id, url, dyn: { title: name, mpn: model, gtin: ean, brand, price: { current: [price], original: before ? [before] : null, discounted: !!before } } };
}

// pageSize products of the shop's own ordering per window; a shop lists the generic filler "Accessory n" after its real hits
// extraBrands: { brand: count } added to every facet-giving shop's brand list (power, komplett, elkjop; proshop gives none).
// With P.brands (a brand selection) only products of those brands are listed; proshop's cards then carry the series' brand (br).
export function shopMock({ delays = {}, statuses = {}, pageDelays = {}, total = 2, extraBrands = {} } = {}) {
  const calls = [];
  return {
    calls,
    async call(slot, name, args) {
      const P = JSON.parse(/const P = (\{.*\});\n/.exec(args.code)[1]);
      calls.push(P);
      const site = P.sites[0];
      await new Promise((r) => setTimeout(r, (P.offset > 0 ? pageDelays[site] : delays[site]) || 0));
      const out = { v: 1, ms: 1, sites: {} };
      if (statuses[site]) { out.sites[site] = { status: statuses[site], ms: 1 }; return { content: [{ type: 'text', text: `### Result\n${JSON.stringify(out)}\n### Ran Playwright code\n` }] }; }
      const bk = Array.isArray(P.brands) && P.brands.length ? P.brands.map((b) => b.toLowerCase()) : null;
      const own = PRODUCTS.filter((p) => p[4][site] && (!bk || bk.includes(p[1].toLowerCase()))).sort((a, b) => a[4][site][0] - b[4][site][0]);
      const list = own.map((p) => (site === 'proshop' && bk ? { ...raw(site, p, ...p[4][site]), br: p[1] } : raw(site, p, ...p[4][site])));
      for (let i = 1; i <= (bk ? 0 : 30); i++) {
        const id = String(900000 + i + site.length * 100);
        const n = `Tilbehør ${site} ${i}`;
        const price = 50 + i;
        const url = `https://${DOM[site]}/p/${id}`;
        list.push(site === 'power' ? { id, url, api: { title: n, price, mpn: `ACC${site}${i}`.toUpperCase() } }
          : site === 'proshop' ? { id, url, name: n, price: `${price},-`, mpn: '' }
            : site === 'komplett' ? { id, url, ld: { name: n, offers: [{ price: String(price) }] } }
              : { id, url, dyn: { title: n, price: { current: [price] } } });
      }
      const cap = Math.min(list.length, total * P.limit);
      const items = list.slice(P.offset, Math.min(P.offset + P.limit, cap));
      const facets = {};
      for (const p of PRODUCTS) if (p[4][site]) facets[p[1]] = (facets[p[1]] || 0) + 1;
      for (const [b, n] of Object.entries(extraBrands)) facets[b] = n;
      out.sites[site] = { status: 'ok', ms: 1, items, more: P.offset + P.limit < cap, ...(site !== 'proshop' && P.offset === 0 ? { brands: facets } : {}) };
      if (bk && !items.length && P.offset === 0) out.sites[site] = { status: 'not_found', ms: 1 };
      return { content: [{ type: 'text', text: `### Result\n${JSON.stringify(out)}\n### Ran Playwright code\n` }] };
    },
  };
}
