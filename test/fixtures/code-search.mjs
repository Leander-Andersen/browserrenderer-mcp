// What the shops answered for the model-code search OLED48B6ELC.AEU (captured from the live gateway, ids/urls/prices made up).
// One NDJSON line per shop, as /ui/api/search streams them.
export const QUERY = 'OLED48B6ELC.AEU';
export const EAN = '8806096768037';

const it = (site, id, name, price, mpn, ean, rank, brand = 'LG') => ({ id: `${site}-${id}`, name, price, before: null, url: `https://${site}.example/p/${id}`, mpn, ean, brand, rank });

const elk = (id, name, mpn, price, rank, ean = '') => it('elkjop', id, name, price, mpn, ean, rank);
const kom = (id, name, mpn, price, rank, ean = '') => it('komplett', id, name, price, mpn, ean, rank);

export const LINES = {
  power: { site: 'power', status: 'ok', more: false, items: [it('power', '1', 'LG 48" OLED B6E 4K TV 2026 - OLED48B6ELC', 10990, 'OLED48B6ELC', '', 1)] },
  komplett: {
    site: 'komplett', status: 'ok', more: true,
    items: [
      kom('1', "LG 48'' B6E 4K OLED TV 2026", 'OLED48B6ELC.AEU', 11490, 1, EAN),
      kom('2', "LG 55'' B6E 4K OLED TV 2026", 'OLED55B6ELA.AEU', 14990, 2),
      kom('3', "LG 65'' B6E 4K OLED TV 2026", 'OLED65B6ELA.AEU', 21990, 3),
      kom('4', "LG 77'' B6E 4K OLED TV 2026", 'OLED77B6ELA.AEU', 36990, 4),
      kom('5', "LG 83'' B6E 4K OLED TV 2026", 'OLED83B6ELA.AEU', 54990, 5),
      kom('6', "LG 65'' C64 4K OLED TV 2026", 'OLED65C64LA.AEU', 19990, 6),
      kom('7', "LG 65'' C65 4K OLED TV 2026", 'OLED65C65LA.AEU', 23990, 7),
      kom('8', "LG 55'' QNED 4K TV 2026", '55QNED86B6A.AEU', 7990, 8),
    ],
  },
  elkjop: {
    site: 'elkjop', status: 'ok', more: true,
    items: [
      elk('1', 'LG 48" B6E 4K OLED TV (2026)', 'OLED48B6ELC.AEU', 11990, 1, EAN),
      elk('2', 'LG 83" B6E 4K OLED TV (2026)', 'OLED83B6ELA.AEU', 55990, 2),
      elk('3', 'LG 65" B6E 4K OLED TV (2026)', 'OLED65B6ELA.AEU', 22990, 3),
      elk('4', 'LG 77" B6E 4K OLED TV (2026)', 'OLED77B6ELA.AEU', 37990, 4),
      elk('5', 'LG 65" G6 4K OLED evo TV (2026)', 'OLED65G6LA.AEU', 34990, 5),
      elk('6', 'LG 65" C64 4K OLED TV (2026)', 'OLED65C64LA.AEU', 20990, 6),
      elk('7', 'LG 55" B6E 4K OLED TV (2026)', 'OLED55B6ELA.AEU', 15990, 7),
      // listed twice: same page, another id
      { ...elk('4', 'LG 77" B6E 4K OLED TV (2026)', 'OLED77B6ELA.AEU', 37990, 8), id: 'elkjop-4b' },
      { ...elk('2', 'LG 83" B6E 4K OLED TV (2026)', 'OLED83B6ELA.AEU', 55990, 9), id: 'elkjop-2b' },
    ],
  },
  proshop: { site: 'proshop', status: 'ok', more: false, items: [it('proshop', '1', 'LG 48" Flatskjerm-TV OLED 4K OLED48B68LA (2026)', 11290, 'OLED48B68LA.AEUD', '', 1)] },
};

export const ndjson = (sites = ['power', 'komplett', 'elkjop', 'proshop']) => `${sites.map((s) => JSON.stringify(LINES[s])).join('\n')}\n${JSON.stringify({ done: true })}\n`;
