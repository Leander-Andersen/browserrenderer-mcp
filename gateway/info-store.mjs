// Saved answers of the outside product databases, shared by everyone who uses the page, so the same product is not
// asked for again. Only product data is kept: never who asked, or when somebody searched.
// deps: { dataDir?, now?, log?, maxEntries?, maxBytes?, debounceMs? }
//   get(key) -> { value, at } | null      at = when the source answered (ms); an expired entry is null
//   put(key, value, ttlMs)                value is JSON data
//   drop(prefix) -> number                forgets every entry whose key starts with prefix (Refresh)
//   view() -> { entries, bytes, hitsToday, hits30 }   for the admin page
//   flush()                               writes what is pending at once (shutdown)
// Without dataDir everything stays in memory.
// On disk: <dataDir>/lookups/<sha256 of the key>.json, one per entry, and hits.json with a count per Oslo day.
// Only the index is held in memory, plus the text of the most used values. Log lines never name a key.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const STORE_DIR = 'lookups';
export const HITS_FILE = 'hits.json';
export const MAX_VALUE = 512 * 1024; // larger values stay in memory only
export const KEEP_DAYS = 30;
const MAX_FILE = MAX_VALUE + 16 * 1024; // the value plus its key and dates
const HOT_ENTRIES = 200;
const HOT_BYTES = 4 * 1024 * 1024;
const TOUCH_MS = 3600000; // how often a used entry's file time is moved, which keeps the order across restarts
const ENTRY_RE = /^[0-9a-f]{64}\.json$/;
const TMP_RE = /^(?:[0-9a-f]{64}|hits)\.json\.[0-9a-f]{12}\.tmp$/;

const osloDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Oslo', year: 'numeric', month: '2-digit', day: '2-digit' });
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
// Catches a half written or edited file, which must not be served.
const sumOf = (key, at, until, value) => sha(JSON.stringify([key, at, until, value]));
const nameOf = (key) => `${sha(key)}.json`;

// Never follows a symlink and never reads more than the cap.
function readSmall(file, max) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.size > max) throw new Error('not a small file');
    return { text: fs.readFileSync(fd, 'utf8'), size: st.size, mtime: st.mtimeMs };
  } finally {
    fs.closeSync(fd);
  }
}

function parseEntry(text, name) {
  const x = JSON.parse(text);
  const { key, at, until, value, sum } = x ?? {};
  if (typeof key !== 'string' || nameOf(key) !== name || !Number.isFinite(at) || !Number.isFinite(until) || value === undefined) throw new Error('not an entry');
  if (sum !== sumOf(key, at, until, value)) throw new Error('changed');
  return { key, at, until, value };
}

export function createStore({ dataDir, now = Date.now, log = () => {}, maxEntries = 5000, maxBytes = 50 * 1024 * 1024, debounceMs = 2000 } = {}) {
  let dir = dataDir ? path.join(dataDir, STORE_DIR) : null;
  const index = new Map(); // key -> { at, until, size, touched, mem }; first = used longest ago. mem = value text when not on disk
  const hot = new Map(); // key -> value text of entries that are on disk
  let hotBytes = 0;
  let bytes = 0;
  let days = {}; // Oslo day -> hits
  let timer = null;
  let warned = false;
  const dayOf = (t) => osloDay.format(new Date(t));

  function diskFailed(e) {
    if (warned) return;
    warned = true;
    log(`info store: cannot use the disk (${String(e?.code || 'error')}), answers are kept in memory`);
  }

  // Replaces the name itself, so a symlink there is never written through. No fsync: it would block every lookup,
  // and a file cut short by a crash fails its checksum and is not served.
  function writeFile(name, text, time) {
    const tmp = path.join(dir, `${name}.${crypto.randomBytes(6).toString('hex')}.tmp`);
    try {
      const fd = fs.openSync(tmp, 'wx', 0o640);
      try {
        fs.fchmodSync(fd, 0o640);
        fs.writeFileSync(fd, text);
        fs.futimesSync(fd, new Date(time), new Date(time));
      } finally {
        fs.closeSync(fd);
      }
      fs.renameSync(tmp, path.join(dir, name));
    } catch (e) {
      try { fs.unlinkSync(tmp); } catch { /* never made */ }
      throw e;
    }
  }
  function unlink(name) {
    if (!dir) return;
    try { fs.unlinkSync(path.join(dir, name)); } catch (e) { if (e?.code !== 'ENOENT') diskFailed(e); }
  }

  function cool(key) {
    const t = hot.get(key);
    if (t === undefined) return;
    hot.delete(key);
    hotBytes -= t.length;
  }
  function warm(key, text) {
    cool(key);
    hot.set(key, text);
    hotBytes += text.length;
    while (hot.size > HOT_ENTRIES || hotBytes > HOT_BYTES) cool(hot.keys().next().value);
  }

  function forget(key) {
    const e = index.get(key);
    if (!e) return false;
    index.delete(key);
    cool(key);
    bytes -= e.size;
    unlink(nameOf(key));
    return true;
  }
  function add(key, entry) {
    index.set(key, entry);
    bytes += entry.size;
    while (index.size > maxEntries || bytes > maxBytes) forget(index.keys().next().value);
  }

  function load() {
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o750 });
      if (!fs.lstatSync(dir).isDirectory()) throw Object.assign(new Error('not a directory'), { code: 'ENOTDIR' });
    } catch (e) {
      dir = null; // nothing is read from or written to whatever is there
      diskFailed(e);
      return;
    }
    try { fs.chmodSync(dir, 0o750); } catch (e) { diskFailed(e); }
    try {
      const x = JSON.parse(readSmall(path.join(dir, HITS_FILE), 16 * 1024).text);
      for (const [day, n] of Object.entries(x?.days ?? {})) if (/^\d{4}-\d\d-\d\d$/.test(day) && Number.isSafeInteger(n) && n > 0) days[day] = n;
    } catch { /* only statistics */ }
    let names = [];
    try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { diskFailed(e); }
    const found = [];
    for (const d of names) {
      if (!d.isFile()) continue;
      if (TMP_RE.test(d.name)) { unlink(d.name); continue; } // left by a crash
      if (!ENTRY_RE.test(d.name)) continue;
      try {
        const f = readSmall(path.join(dir, d.name), MAX_FILE);
        const e = parseEntry(f.text, d.name);
        if (now() >= e.until) unlink(d.name);
        else found.push({ key: e.key, entry: { at: e.at, until: e.until, size: f.size, touched: f.mtime, mem: null } });
      } catch { /* broken or not ours: left alone, never served */ }
    }
    found.sort((a, b) => a.entry.touched - b.entry.touched);
    for (const f of found) add(f.key, f.entry);
  }

  function valueText(key, e) {
    if (e.mem !== null) return e.mem;
    const t = hot.get(key);
    if (t !== undefined) return t;
    try {
      const name = nameOf(key);
      return JSON.stringify(parseEntry(readSmall(path.join(dir, name), MAX_FILE).text, name).value);
    } catch {
      return null;
    }
  }

  function prune() {
    const oldest = dayOf(now() - (KEEP_DAYS - 1) * 86400000);
    for (const day of Object.keys(days)) if (day < oldest) delete days[day];
  }
  function flush() {
    if (!timer) return;
    clearTimeout(timer);
    timer = null;
    prune();
    try { writeFile(HITS_FILE, JSON.stringify({ days }), now()); } catch (e) { diskFailed(e); }
  }
  function countHit() {
    const day = dayOf(now());
    days[day] = (days[day] ?? 0) + 1;
    if (!dir || timer) return;
    timer = setTimeout(flush, debounceMs);
    timer.unref?.();
  }

  function get(key) {
    const e = index.get(key);
    if (!e) return null;
    if (now() >= e.until) { forget(key); return null; }
    const text = valueText(key, e);
    if (text === null) { // gone or changed on disk since the start
      index.delete(key);
      bytes -= e.size;
      return null;
    }
    index.delete(key);
    index.set(key, e); // used last
    if (e.mem === null) {
      warm(key, text);
      if (now() - e.touched >= TOUCH_MS) {
        e.touched = now();
        fs.lutimes(path.join(dir, nameOf(key)), new Date(e.touched), new Date(e.touched), () => {});
      }
    }
    countHit();
    return { value: JSON.parse(text), at: e.at }; // a fresh copy: the caller cannot change what is saved
  }

  function put(key, value, ttlMs) {
    let text;
    try { text = JSON.stringify(value); } catch { return; }
    if (typeof key !== 'string' || text === undefined || !(ttlMs > 0)) return;
    const at = now();
    const until = at + ttlMs;
    const saved = JSON.parse(text);
    const file = JSON.stringify({ key, at, until, value: saved, sum: sumOf(key, at, until, saved) });
    const size = Buffer.byteLength(file);
    forget(key); // also removes the old file, so it cannot come back after a restart
    if (size > maxBytes) return;
    let onDisk = false;
    if (dir && Buffer.byteLength(text) <= MAX_VALUE && size <= MAX_FILE) {
      try { writeFile(nameOf(key), file, at); onDisk = true; } catch (e) { diskFailed(e); }
    }
    if (onDisk) warm(key, text);
    add(key, { at, until, size, touched: at, mem: onDisk ? null : text });
  }

  function drop(prefix) {
    let n = 0;
    for (const key of [...index.keys()]) if (key.startsWith(prefix) && forget(key)) n++;
    return n;
  }

  function view() {
    for (const [key, e] of [...index]) if (now() >= e.until) forget(key);
    prune();
    return {
      entries: index.size,
      bytes,
      hitsToday: days[dayOf(now())] ?? 0,
      hits30: Object.values(days).reduce((a, b) => a + b, 0),
    };
  }

  if (dir) load();
  return { get, put, drop, view, flush };
}
