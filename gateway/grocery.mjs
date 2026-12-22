// GET /ui/api/grocery?q=<text>[&page=1..20]: groceries by name -> { status, items: [Item], more }   (Item: info-kassalapp.mjs)
// deps: { kassalapp, meter, store, log?, now? }; handle(params, ctx): ctx as in info.mjs, plus ctx.json(status, body)
// The answer also has at = ISO time the source answered. One upstream request (100 ranked rows) feeds four pages of 25,
// and is saved and shared for 6 hours, so "Load more" asks Kassalapp again only at every fourth page.
export const SAVE_MS = 6 * 3600000;
export const MAX_PAGE = 20;
export const PAGE_SIZE = 25;
const PAGES_PER_ASK = 4;
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

function parseQuery(params) {
  for (const k of params.keys()) if (k !== 'q' && k !== 'page') return { error: `Unknown parameter: ${k.slice(0, 20)}` };
  if (params.getAll('q').length > 1 || params.getAll('page').length > 1) return { error: 'give q and page only once' };
  const raw = params.get('q') ?? '';
  if (CONTROL_RE.test(raw)) return { error: 'q has characters that are not allowed' };
  const q = raw.trim().replace(/\s+/g, ' ');
  if (q.length < 3 || q.length > 100) return { error: 'q must be 3 to 100 characters' };
  const p = params.get('page') ?? '1';
  const page = /^\d{1,2}$/.test(p) ? Number(p) : 0;
  if (page < 1 || page > MAX_PAGE) return { error: `page must be 1 to ${MAX_PAGE}` };
  return { q, page };
}

export function createGrocery({ kassalapp, meter, store = null, log = () => {}, now = Date.now }) {
  return {
    ready: kassalapp.ready,
    async handle(params, ctx) {
      const v = parseQuery(params);
      if (v.error) return ctx.fail(400, v.error);
      const { q, page } = v;
      const reply = (status, items = [], more = false, at = now()) => ctx.json(200, { status, items, more, at: new Date(at).toISOString() });
      if (!kassalapp.ready) return reply('setup');
      const upstream = Math.ceil(page / PAGES_PER_ASK);
      const part = (page - 1) % PAGES_PER_ASK;
      // value = the whole ranked upstream page; more = there is a next one.
      const send = (value, at) => {
        // Rows that were dropped leave fewer than 100; with more to come they are shared out, so no page is empty.
        const size = value.more ? Math.ceil(value.items.length / PAGES_PER_ASK) : PAGE_SIZE;
        const end = (part + 1) * size;
        // No "more" on the last page this route takes.
        const more = page < MAX_PAGE && (end < value.items.length || value.more);
        return reply('ok', value.items.slice(part * size, end), more, at);
      };
      const key = `grocery:${q.toLowerCase()}:${upstream}`;
      const saved = store?.get(key);
      if (saved) return send(saved.value, saved.at);

      const ac = new AbortController();
      ctx.res.on('close', () => { if (!ctx.res.writableEnded) ac.abort(); });
      let r;
      try {
        r = await meter.run('kassalapp', () => kassalapp.search({ text: q, page: upstream, signal: ac.signal }));
      } catch {
        log('grocery search failed');
        r = { status: 'error' };
      }
      if (ac.signal.aborted) return undefined; // nobody is waiting for the answer
      if (r.status !== 'ok') return reply(r.status);
      const value = { items: r.items ?? [], more: Boolean(r.more) };
      store?.put(key, value, SAVE_MS);
      return send(value, now());
    },
  };
}
