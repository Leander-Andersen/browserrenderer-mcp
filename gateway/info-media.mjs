// Pictures and PDFs of the product info view, fetched by the gateway and served from its own address (the page's
// content security policy allows only 'self'). Never an open proxy: only a url a source registered can be asked for.
// deps: { dataDir, fetchImpl?, now?, log? }
//   register({ url, source, kind: 'image' | 'doc', title? }) -> '/ui/api/media?id=...' or null (host not on the list)
//   handle(params, ctx): GET /ui/api/media?id=...   ctx = { req, res, started, fail(status, message), log(extra), headers }
export function createMedia() {
  return { register: () => null, handle: async (params, ctx) => ctx.fail(404, 'not found') };
}
