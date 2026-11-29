// Cross-store category map (categories.json: public data, 45 leaf categories in 11 groups) and what each shop
// needs to filter a text search by one of them. The unified id is what the page and the MCP tools send.
import fs from 'node:fs';

const SITES = ['elkjop', 'komplett', 'proshop', 'power'];
let MAP = { categories: [] };
try { MAP = JSON.parse(fs.readFileSync(new URL('./categories.json', import.meta.url), 'utf8')); } catch { /* no map: no categories */ }

const LEAVES = MAP.categories.filter((c) => !c.group && typeof c.id === 'string');
const BY_ID = new Map(LEAVES.map((c) => [c.id, c]));

export const CATEGORY_IDS = LEAVES.map((c) => c.id);
export const isCategory = (id) => typeof id === 'string' && BY_ID.has(id);

// -> { value: id } or { error } (the error lists the valid ids)
export function validateCategory(id) {
  if (typeof id !== 'string' || !isCategory(id)) return { error: `category must be one of: ${CATEGORY_IDS.join(', ')}` };
  return { value: id };
}

// Per-shop filter specs of a category, trimmed to what the browser code needs ([] = the shop has none).
export function categorySpecs(id, site) {
  const c = BY_ID.get(id);
  const list = c && c.shops && Array.isArray(c.shops[site]) ? c.shops[site] : [];
  const out = [];
  for (const s of list) {
    if (!s || typeof s !== 'object') continue;
    if (site === 'elkjop' && Array.isArray(s.names) && s.names.length) out.push({ names: s.names.map(String) });
    else if (site === 'komplett' && typeof s.path === 'string' && /^\/category\/\d+\//.test(s.path)) out.push({ path: s.path });
    else if (site === 'proshop' && typeof s.catid === 'string' && s.catid) out.push({ catid: s.catid });
    else if (site === 'power' && Number.isInteger(s.id)) out.push({ id: s.id });
  }
  return out;
}

export const hasCategory = (id, site) => categorySpecs(id, site).length > 0;
export { SITES as CATEGORY_SITES };

// For the page: groups in map order, each with its leaf categories.
export function categoryTree() {
  const groups = MAP.categories.filter((c) => c.group);
  return groups.map((g) => ({
    id: g.id, name: g.name, name_no: g.name_no,
    items: LEAVES.filter((c) => c.parent === g.id).map((c) => ({ id: c.id, name: c.name, name_no: c.name_no })),
  })).filter((g) => g.items.length);
}
