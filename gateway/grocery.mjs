// GET /ui/api/grocery?q=<text>[&page=1..20]: groceries by name -> { status, items: [Item], more }   (Item: info-kassalapp.mjs)
// deps: { kassalapp, meter, store, log? }; handle(params, ctx): ctx as in info.mjs, plus ctx.json(status, body)
export function createGrocery({ kassalapp }) {
  return {
    ready: kassalapp.ready,
    async handle(params, ctx) { return ctx.json(200, { status: 'setup', items: [], more: false }); },
  };
}
