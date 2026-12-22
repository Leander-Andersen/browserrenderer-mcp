// Open Icecat source (https://live.icecat.biz/api). Shapes: see info.mjs.
// deps: { cfg: { token, shopname, lang }, fetchImpl?, log? }
export function createIcecat() {
  return { id: 'icecat', label: 'Icecat', lookup: async () => ({ status: 'setup' }) };
}
