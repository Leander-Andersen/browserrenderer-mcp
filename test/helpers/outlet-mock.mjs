// A mock upstream that answers the browser code of the outlet feature the way the shops' pages would: one product
// (Samsung S95F, the same EAN and model in every shop) with outlet copies at Elkjøp, Power and Proshop. Used by
// test/ui-outlet.test.mjs.
export const EAN = '8806097077336';
export const MODEL = 'TQ55S95FATXXC';
const NAME = 'Samsung 55" S95F 4K OLED Smart TV (2025)';
const LD = { elkjop: 'https://www.elkjop.no', power: 'https://www.power.no', proshop: 'https://www.proshop.no', komplett: 'https://www.komplett.no' };

const elkOb = (id, alt, pa, g, gt, stores, onl) => ({ id, url: `${LD.elkjop}/product/outlet/samsung/${id}`, ob: { t: NAME, br: 'Samsung', mp: MODEL, ean: EAN, pa, alt, g, gt, ap: 27990, sw: stores.map((s) => s[0]), st: stores, onl, ins: true } });
const powerOut = (oid, price, reason, store, sid) => ({ id: '155550', url: `${LD.power}/tv/p-155550/o-${oid}/`, out: { oid, price, qty: 1, reason, store, sid, url: `/tv/p-155550/o-${oid}/`, normal: 26990 } });
const proDemo = { id: '3323d', url: `${LD.proshop}/TV/Samsung-DEMO/3323d`, name: NAME, mpn: MODEL, price: '22 990,-', pre: '', stock: 'På lager', demo: true, newId: '3323' };

export function outletMock({ delays = {}, statuses = {}, hold = null } = {}) {
  const calls = [];
  return {
    calls,
    async call(slot, name, args) {
      const P = JSON.parse(/const P = (\{.*\});\n/.exec(args.code)[1]);
      calls.push(P);
      if (hold) await hold;
      const site = P.sites[0];
      await new Promise((r) => setTimeout(r, delays[site] || 0));
      const out = { v: 1, ms: 1, sites: {} };
      const done = (o) => { out.sites[site] = o; return { content: [{ type: 'text', text: `### Result\n${JSON.stringify(out)}\n### Ran Playwright code\n` }] }; };
      if (statuses[site]) return done({ status: statuses[site], ms: 1 });
      if (site === 'komplett') {
        if (P.outletOnly || P.outletOf) return done({ status: 'no_outlet', ms: 1 });
        return done({ status: 'ok', ms: 1, items: [{ id: '1303793', url: `${LD.komplett}/product/1303793`, ld: { name: NAME, mpn: MODEL, gtin: EAN, brand: 'Samsung', offers: [{ price: '27490' }], clr: true } }], more: false });
      }
      if (P.outletOf) {
        if (site === 'elkjop') {
          if (!P.elkDirect) return done({ status: 'fast_only', ms: 1 });
          return done({ status: 'ok', ms: 1, items: [elkOb('989412', '906372B01', 20993, 'B01', 'Som ny', [['1526', 'Elkjøp Storo']], false), elkOb('989500', '906372B04', 17990, 'B04', 'Brukt - Synlige skader', [['1513', 'Elkjøp Lagunen']], true)] });
        }
        if (site === 'power') return done({ status: 'ok', ms: 1, items: [powerOut('1', 19990, 'Tidligere utstilling', 'POWER Molde', '1146'), powerOut('2', 21990, 'retur', 'POWER Lørenskog', '1118')] });
        return done({ status: 'ok', ms: 1, items: [proDemo] });
      }
      if (P.outletOnly) {
        if (site === 'elkjop') {
          if (!P.elkDirect) return done({ status: 'fast_only', ms: 1 });
          return done({ status: 'ok', ms: 1, items: [elkOb('989412', '906372B01', 20993, 'B01', 'Som ny', [['1526', 'Elkjøp Storo']], false), elkOb('989500', '906372B04', 17990, 'B04', 'Brukt - Synlige skader', [['1513', 'Elkjøp Lagunen']], true)], more: false, total: 2 });
        }
        if (site === 'power') return done({ status: 'ok', ms: 1, items: [{ id: '155550', url: `${LD.power}/tv/p-155550/o-1/`, api: { id: '155550', title: NAME, mpn: MODEL, brand: 'Samsung', price: 19990, oid: '1', ourl: '/tv/p-155550/o-1/', oreason: 'Tidligere utstilling', ostore: 'POWER Molde', osid: '1146', onormal: 26990 } }], more: false });
        return done({ status: 'ok', ms: 1, items: [proDemo], more: false });
      }
      if (site === 'elkjop') return done({ status: 'ok', ms: 1, items: [{ id: '906372', url: `${LD.elkjop}/product/tv/906372`, dyn: { title: NAME, mpn: MODEL, gtin: EAN, brand: 'Samsung', price: { current: [27990, 22392] } }, cb: { id: '989500', p: 17990 } }], more: false });
      if (site === 'power') return done({ status: 'ok', ms: 1, items: [{ id: '155550', url: `${LD.power}/tv/p-155550/`, api: { id: '155550', title: NAME, mpn: MODEL, brand: 'Samsung', price: 26990 }, outlets: [{ oid: '1', price: 19990, qty: 1, reason: 'Tidligere utstilling', store: 'POWER Molde', sid: '1146', url: '/tv/p-155550/o-1/', normal: 26990 }] }], more: false });
      return done({ status: 'ok', ms: 1, items: [{ id: '3323', url: `${LD.proshop}/TV/Samsung/3323`, name: NAME, mpn: MODEL, price: '26 990,-', pre: '', stock: 'På lager' }, proDemo], more: false });
    },
  };
}
