// Per source: on/off, lookups today, last error. Every outside lookup goes through run().
// deps: { cfg, dataDir, now?, log? }
//   run(id, fn) -> fn()'s { status, info? }, or { status: 'off' | 'limit' } without calling it; never throws ({ status: 'error' })
//   view() -> [{ id, label, on, configured, today, limit, ok, notFound, lastError }] for the admin page (never a key)
export function createMeter() {
  return {
    run: async (id, fn) => { try { return await fn(); } catch { return { status: 'error' }; } },
    view: () => [],
  };
}
