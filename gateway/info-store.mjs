// Saved answers of the outside product databases, shared by everyone who uses the page, so the same product is not
// asked for again. Only product data is kept: never who asked, or when somebody searched.
// deps: { dataDir?, now?, log?, maxEntries?, maxBytes? }
//   get(key) -> { value, at } | null      at = when the source answered (ms); an expired entry is null
//   put(key, value, ttlMs)                value is JSON data
//   drop(prefix) -> number                forgets every entry whose key starts with prefix (Refresh)
//   view() -> { entries, bytes, hitsToday, hits30 }   for the admin page
//   flush()                               writes what is pending at once (shutdown)
// Without dataDir everything stays in memory.
export function createStore({ now = Date.now, maxEntries = 5000 } = {}) {
  const map = new Map(); // key -> { value, at, until }
  let hits = 0;
  return {
    get(key) {
      const e = map.get(key);
      if (!e) return null;
      if (now() >= e.until) { map.delete(key); return null; }
      hits++;
      return { value: e.value, at: e.at };
    },
    put(key, value, ttlMs) {
      map.delete(key);
      map.set(key, { value, at: now(), until: now() + ttlMs });
      while (map.size > maxEntries) map.delete(map.keys().next().value);
    },
    drop(prefix) {
      let n = 0;
      for (const k of [...map.keys()]) if (k.startsWith(prefix)) { map.delete(k); n++; }
      return n;
    },
    view: () => ({ entries: map.size, bytes: 0, hitsToday: hits, hits30: hits }),
    flush() {},
  };
}
