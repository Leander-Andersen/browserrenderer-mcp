// Kassalapp (https://kassal.app/api): Norwegian grocery prices, ingredients, allergens and nutrition.
// Their free plan is for non-commercial use: 60 calls a minute and 10 000 a month.
// deps: { cfg: { token }, fetchImpl?, log?, timeoutMs?, maxBytes? }
//   lookup(q)  a source as in info.mjs; an 'ok' answer also has prices: [Price]
//   search({ text, page, signal }) -> { status, items?: [Item], more? }
// Price: { store, code, price, unitPrice, date, url }   price and unitPrice in NOK or null, date 'YYYY-MM-DD' or ''
// Item:  { code, name, brand, category, price, unitPrice, store }
// The token only ever travels in the Authorization header: never in a url, a log line or an answer.
export function createKassalapp({ cfg = {} } = {}) {
  return {
    id: 'kassalapp', label: 'Kassalapp', ready: Boolean(cfg.token),
    lookup: async () => ({ status: 'setup' }),
    search: async () => ({ status: 'setup' }),
  };
}
