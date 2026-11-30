// A mock upstream for page tests with TV series: the same model in several sizes (Samsung S95F, LG C5 without a 55",
// Samsung Q7F from 65"), a soundbar and a lone Sony, at Power and Komplett, a second window with one more size.
// Used by test/ui-series.test.mjs and the screenshot script.
const DOM = { komplett: 'www.komplett.no', power: 'www.power.no' };

function ean13(seed) {
  const d = String(5000000000000 + seed * 7919).slice(0, 12).padEnd(12, '0').split('').map(Number);
  const sum = d.reduce((s, x, i) => s + x * (i % 2 ? 3 : 1), 0);
  return d.join('') + String((10 - (sum % 10)) % 10);
}

// [model, brand, name, per shop: [price, before?]]  (in the order Power lists them; Komplett lists the same order)
export const TVS = [
  ['TQ55S95FATXXC', 'Samsung', 'Samsung 55" S95F OLED 4K Smart TV (2025)', { power: [20000, 24990], komplett: [19500] }],
  ['TQ65S95FATXXC', 'Samsung', 'Samsung 65" S95F OLED 4K Smart TV (2025)', { power: [30000], komplett: [31000] }],
  ['HW-Q990F', 'Samsung', 'Samsung HW-Q990F 11.1.4 soundbar', { power: [9000] }],
  ['OLED48C54LA', 'LG', 'LG OLED evo C5 48" 4K Smart TV (2025)', { power: [11000] }],
  ['OLED65C54LA', 'LG', 'LG OLED evo C5 65" 4K Smart TV (2025)', { power: [22000], komplett: [21000] }],
  ['TQ77S95FATXXC', 'Samsung', 'Samsung 77" S95F OLED 4K Smart TV (2025)', { power: [50000] }],
  ['OLED77C54LA', 'LG', 'LG OLED evo C5 77" 4K Smart TV (2025)', { power: [40000], komplett: [41000] }],
  ['TQ65Q7FAAUXXC', 'Samsung', 'Samsung 65" Q7F QLED 4K TV (2025)', { power: [8000] }],
  ['TQ75Q7FAAUXXC', 'Samsung', 'Samsung 75" Q7F QLED 4K TV (2025)', { power: [12000], komplett: [11500] }],
  ['K-65XR80', 'Sony', 'Sony BRAVIA 7 65" Mini LED K-65XR80', { power: [25000] }],
  // second window
  ['TQ83S95FATXXC', 'Samsung', 'Samsung 83" S95F OLED 4K Smart TV (2025)', { power: [70000] }],
];

function raw(site, p, idx, price, before) {
  const [model, brand, name] = p;
  const id = String(300000 + idx * 7 + (site === 'komplett' ? 3 : 1));
  const url = `https://${DOM[site]}/p/${id}`;
  if (site === 'power') return { id, url, api: { title: name, price, previous: before || null, mpn: model, brand } };
  return { id, url, ld: { name, mpn: model, gtin: ean13(idx + 1), brand, offers: [{ price: String(price) }] } };
}

export function tvMock({ total = 2 } = {}) {
  const calls = [];
  const text = (o) => ({ content: [{ type: 'text', text: `### Result\n${JSON.stringify(o)}\n### Ran Playwright code\n` }] });
  return {
    calls,
    async call(slot, name, args) {
      const P = JSON.parse(/const P = (\{.*\});\n/.exec(args.code)[1]);
      calls.push(P);
      const site = P.sites[0];
      if (P.kind === 'ean') {
        const ld = { name: 'Samsung 55" S95F OLED', mpn: 'TQ55S95FATXXC', gtin: P.code || '5905', offers: [{ price: '19500', avail: 'InStock' }] };
        const detail = site === 'power' ? { id: '1', url: 'https://www.power.no/p-1/', api: { title: 'Samsung', price: 20000, stock: 4 }, ld } : site === 'komplett' ? { id: '1', url: 'https://www.komplett.no/product/1', ld, md: {} } : null;
        return text({ v: 1, ms: 1, sites: { [site]: detail ? { status: 'ok', ms: 1, detail } : { status: 'not_found', ms: 1 } } });
      }
      if (!DOM[site]) return text({ v: 1, ms: 1, sites: { [site]: { status: 'ok', ms: 1, items: [], more: false } } });
      const own = TVS.map((p, i) => ({ p, i })).filter(({ p }) => p[3][site]);
      const list = own.map(({ p, i }) => raw(site, p, i, ...p[3][site]));
      const first = site === 'power' ? 10 : 99; // Power's list is long enough for a second window
      const cap = Math.min(list.length, total * P.limit);
      const items = list.slice(P.offset, Math.min(P.offset + (site === 'power' ? Math.min(P.limit, first) : P.limit), cap));
      return text({ v: 1, ms: 1, sites: { [site]: { status: 'ok', ms: 1, items, more: site === 'power' && P.offset + P.limit < cap } } });
    },
  };
}
