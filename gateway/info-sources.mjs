// Fallback product sources, asked only when no primary source knew the product. Shapes: see info.mjs.
// deps: { cfg, fetchImpl?, log? } -> [source, ...]
export function createExtraSources() {
  return [];
}
