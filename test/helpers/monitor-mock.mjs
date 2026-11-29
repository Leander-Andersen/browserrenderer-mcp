// A mock upstream for page tests with monitors: believable names, spec texts, prices and before-prices, the same
// product at several shops, server-side price sorting, and answers for the compare view. Used by test/ui-sort.test.mjs
// and by the screenshot script.
const DOM = { elkjop: 'www.elkjop.no', komplett: 'www.komplett.no', proshop: 'www.proshop.no', power: 'www.power.no' };

// [model, brand, name, spec text, ean, per shop: [price, before?]]
export const MONITORS = [
  ['27G50F', 'AOC', 'AOC 27" gamingskjerm 27G50F', '1920x1080 IPS, 180 Hz, 0.5 ms, HDR10', '', { komplett: [899, 1190], proshop: [949] }],
  ['27E1N1100A', 'Philips', 'Philips 27" skjerm 27E1N1100A/00', '1920x1080 IPS, 100hz, 1ms, 1300:1, Speakers, VGA/HDMI', '', { komplett: [899, 1690], power: [1049] }],
  ['Q27B36X', 'AOC', 'AOC 27" skjerm Q27B36X', '2560x1440 IPS, 144hz, 0,5ms, 1500:1, HDR10, HDMI/DP', '', { komplett: [1349], elkjop: [1490] }],
  ['27U411B', 'LG', "LG 27U411B 27'' FHD/IPS/144Hz/1ms skjerm", '27" 1920x1080 144 Hz IPS | 27" FHD IPS; 144Hz 1ms FreeSync', '', { elkjop: [1190, 1490], power: [1290] }],
  ['M27UP', 'Gigabyte', '27" GIGABYTE M27UP - 3840x2160 (4K) - 160Hz - IPS - 18W USB-C', '', '', { proshop: [3090, 3590], komplett: [3190] }],
  ['G5C34', 'Samsung', '34" Samsung Odyssey G5 C34G55TWWP - 3440x1440 (UWQHD) - 165Hz - VA', '', '', { proshop: [2490], power: [2590, 2990] }],
  ['MAG272QP', 'MSI', 'MSI MAG 27" gamingskjerm 272QP X24', '2560x1440 QD-OLED, 240hz, 0,03ms, 1,5m:1, 2xHDMI/DP/USB-C(15w)', '', { komplett: [3999, 4990], elkjop: [4290] }],
  ['27GX790B', 'LG', "LG UltraGear 27GX790B 27'' QHD/OLED/540Hz/0.03ms gaming-skjerm", '27" OLED | 27" QHD OLED; 540Hz 0.03ms G-Sync; HDMI 2.1, DP 2.1', '', { elkjop: [11995], proshop: [7748, 9990], power: [8990] }],
  ['E27-40', 'Lenovo', 'Lenovo ThinkVision E27-40 27" monitor', '', '', { elkjop: [1599], power: [1690] }],
  ['PG32UCDM', 'ASUS', '32" ASUS ROG Swift PG32UCDM - 3840x2160 (4K) - 240Hz - QD-OLED - USB-C', '', '', { proshop: [10990], komplett: [11490, 12990] }],
  ['S27DG', 'Samsung', 'Samsung Odyssey OLED G6 G60SF 27" QHD gamingskjerm', '27" OLED QHD (2560 x 1440) | 500 Hz, 0,03 ms GtG', '', { power: [9490], elkjop: [9990] }],
  ['TF27', 'Dell', 'Dell S2725QS 27" 4K skjerm', '27" 3840x2160 120 Hz IPS', '', { komplett: [3090], proshop: [3290] }],
];

function raw(site, p, idx, price, before) {
  const [model, brand, name, spec] = p;
  const id = String(200000 + idx * 7 + 1);
  const url = `https://${DOM[site]}/p/${id}`;
  if (site === 'power') return { id, url, api: { title: name, price, previous: before || null, mpn: model, brand, sales: spec } };
  if (site === 'proshop') return { id, url, name, price: `${price},-`, pre: before ? `${before},-` : '', mpn: model, ...(spec ? { spec } : {}) };
  if (site === 'komplett') return { id, url, ld: { name, mpn: model, brand, offers: [{ price: String(price) }], ...(spec ? { spec } : {}), ...(before ? { was: before } : {}) } };
  return { id, url, ...(spec ? { sp: spec } : {}), dyn: { title: name, mpn: model, brand, price: { current: [price], original: before ? [before] : null, discounted: !!before } } };
}

// pageSize products per window and shop, in the shop's own order (the order of MONITORS) or cheapest/dearest first on sort=
export function monitorMock({ delays = {}, total = 2, sortWorks = { elkjop: true, komplett: true, proshop: true, power: true } } = {}) {
  const calls = [];
  const text = (o) => ({ content: [{ type: 'text', text: `### Result\n${JSON.stringify(o)}\n### Ran Playwright code\n` }] });
  return {
    calls,
    async call(slot, name, args) {
      const P = JSON.parse(/const P = (\{.*\});\n/.exec(args.code)[1]);
      calls.push(P);
      const site = P.sites[0];
      if (P.kind === 'ean') {
        const ld = { name: 'AOC 27" gamingskjerm 27G50F', mpn: '27G50F', gtin: '5905', offers: [{ price: '899', avail: 'InStock' }] };
        const detail = site === 'power' ? { id: '1', url: 'https://www.power.no/p-1/', api: { title: 'AOC', price: 1049, stock: 4 }, ld } : site === 'proshop' ? { id: '1', url: 'https://www.proshop.no/x/1', ld, dom: {} } : site === 'komplett' ? { id: '1', url: 'https://www.komplett.no/product/1', ld, md: {} } : { id: '1', url: 'https://www.elkjop.no/product/1', ld, dyn: null };
        return text({ v: 1, ms: 1, sites: { [site]: { status: 'ok', ms: 1, detail } } });
      }
      await new Promise((r) => setTimeout(r, delays[site] || 0));
      let own = MONITORS.map((p, i) => ({ p, i })).filter(({ p }) => p[5][site]);
      if (P.sort && sortWorks[site]) own = own.sort((a, b) => (a.p[5][site][0] - b.p[5][site][0]) * (P.sort === 'price_asc' ? 1 : -1));
      const list = own.map(({ p, i }) => raw(site, p, i, ...p[5][site]));
      const cap = Math.min(list.length, total * P.limit);
      const items = list.slice(P.offset, Math.min(P.offset + P.limit, cap));
      return text({ v: 1, ms: 1, sites: { [site]: { status: 'ok', ms: 1, items, more: P.offset + P.limit < cap } } });
    },
  };
}
