// Pictures and PDFs of the product info view, fetched by the gateway and served from its own address (the page's
// content security policy allows only 'self'). Never an open proxy: only a url a source registered can be asked for.
// Icecat also asks sites to serve its files from their own storage instead of linking to theirs.
// deps: { dataDir, fetchImpl?, now?, log? }
//   register({ url, source (a key of MEDIA_HOSTS, or "shop:<site>"), kind: 'image' | 'doc', title? }) -> '/ui/api/media?id=...' or null (host not on the list)
//   handle(params, ctx): GET /ui/api/media?id=...[&download=1]   ctx = { req, res, started, fail(status, message), log(extra), headers }
//
// A download goes to a temp file, and every client that asked for it reads that file as it grows: nothing is held
// in memory, one outside download serves them all, and a slow client does not keep a download slot. Without a
// writable disk the bytes are piped straight to the client.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { once } from 'node:events';
import { promisify } from 'node:util';
import { readJson, writeJsonAtomic } from './state.mjs';

// Exact host names per source. A redirect may only lead to a host of the same source.
export const MEDIA_HOSTS = {
  icecat: ['images.icecat.biz', 'objects.icecat.biz', 'api.icecat.biz'],
  eprel: ['eprel.ec.europa.eu'],
  openfacts: ['images.openfoodfacts.org', 'images.openbeautyfacts.org', 'images.openpetfoodfacts.org', 'images.openproductsfacts.org'],
  elkjop: ['media.elkjop.com', 'next-media.elkjop.com'],
  power: ['media.power-cdn.net'],
};

const MB = 1024 * 1024;
const LIMITS = { image: 10 * MB, doc: 60 * MB, cache: 500 * MB, index: 5000 };
const MAX_AGE_MS = 30 * 24 * 3600 * 1000;
const MAX_DOWNLOADS = 4;
const MAX_REDIRECTS = 3;
const HEADERS_MS = 15000;
const IDLE_MS = 20000;
const CHUNK = 64 * 1024;
const RETRY_DISK_MS = 60000;
const readAt = promisify(fs.read);
const DECLARED = {
  image: ['image/jpeg', 'image/jpg', 'image/pjpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif'],
  doc: ['application/pdf', 'application/x-pdf'],
};
const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/avif': 'avif', 'application/pdf': 'pdf' };

// The real type, from the first bytes. svg and html are not on the list, so they are never served.
export function sniff(b) {
  const at = (i, s) => b.length >= i + s.length && b.toString('latin1', i, i + s.length) === s;
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (at(0, '\x89PNG\r\n\x1a\n')) return 'image/png';
  if (at(0, 'RIFF') && at(8, 'WEBP')) return 'image/webp';
  if (at(0, 'GIF87a') || at(0, 'GIF89a')) return 'image/gif';
  if (at(4, 'ftypavif') || at(4, 'ftypavis')) return 'image/avif';
  if (at(0, '%PDF-')) return 'application/pdf';
  return '';
}
const fits = (kind, type) => (kind === 'doc' ? type === 'application/pdf' : type.startsWith('image/'));

function allowedUrl(raw, source) {
  const hosts = Object.hasOwn(MEDIA_HOSTS, source) ? MEDIA_HOSTS[source] : null;
  if (!hosts || typeof raw !== 'string' || raw.length > 1000) return null;
  let u;
  try { u = new URL(raw); } catch { return null; }
  if (u.protocol !== 'https:' || u.username || u.password || u.port || !hosts.includes(u.hostname)) return null;
  u.hash = '';
  return u;
}

// A safe ASCII file name made from the title.
function fileName(title, kind, type) {
  const base = String(title || '').replace(/æ/gi, 'ae').replace(/ø/gi, 'o').replace(/å/gi, 'a').normalize('NFKD')
    .replace(/[^A-Za-z0-9 ._()-]+/g, ' ').replace(/\s+/g, ' ').replace(/^[ .]+/, '').slice(0, 80).replace(/[ .]+$/, '');
  return `${base || (kind === 'doc' ? 'document' : 'picture')}.${EXT[type]}`;
}

// "bytes=a-b" of a file -> [first, last], null for no or an unusable header (the whole file), false for out of range.
export function parseRange(header, size) {
  const m = /^bytes=(\d{0,15})-(\d{0,15})$/.exec(String(header || '').trim());
  if (!m || (!m[1] && !m[2])) return null;
  if (!m[1]) { const n = Number(m[2]); return n && size ? [Math.max(0, size - n), size - 1] : false; }
  const first = Number(m[1]);
  const last = m[2] ? Number(m[2]) : size - 1;
  if (m[2] && last < first) return null;
  return first >= size ? false : [first, Math.min(last, size - 1)];
}

class MediaError extends Error {
  constructor(message, status = 502) { super(message); this.status = status; }
}

export function createMedia({ dataDir, fetchImpl = (...a) => fetch(...a), now = Date.now, log = () => {}, limits = {}, saveDelayMs = 500 } = {}) {
  const max = { ...LIMITS, ...limits };
  const dir = dataDir ? path.join(dataDir, 'media') : null;
  const indexFile = dir ? path.join(dir, 'index.json') : null;
  const index = new Map(); // id -> { url, source, kind, title }, oldest first
  const jobs = new Map(); // id -> the download in progress
  let saveTimer = null;
  let diskDownUntil = 0;

  // Leftovers of a stop in the middle of a download, then the ids of the last run.
  if (dir) {
    try { for (const f of fs.readdirSync(dir)) if (f.endsWith('.tmp')) fs.rmSync(path.join(dir, f), { force: true }); } catch { /* no directory yet */ }
    try {
      for (const e of readJson(indexFile, [])) {
        if (e && allowedUrl(e.url, e.source)) index.set(idOf(e.url), { url: e.url, source: e.source, kind: e.kind === 'doc' ? 'doc' : 'image', title: String(e.title || '') });
      }
    } catch { log('media: the list of files could not be read, starting empty'); }
  }

  function idOf(url) { return crypto.createHash('sha256').update(url).digest('hex').slice(0, 32); }

  function makeDir() {
    if (!dir || now() < diskDownUntil) return false;
    try { fs.mkdirSync(dir, { recursive: true, mode: 0o750 }); return true; } catch { return false; }
  }
  function flush() {
    clearTimeout(saveTimer);
    saveTimer = null;
    if (!makeDir()) return;
    try { writeJsonAtomic(indexFile, [...index.values()]); } catch { log('media: the list of files could not be saved'); }
  }

  function register({ url, source: from, kind, title } = {}) {
    const source = String(from || '').replace(/^shop:/, ''); // info.mjs names a shop "shop:elkjop"
    const u = allowedUrl(url, source);
    if (!u || (kind !== 'image' && kind !== 'doc')) return null;
    const id = idOf(u.href);
    const entry = { url: u.href, source, kind, title: String(title || '').slice(0, 160) };
    const old = index.get(id);
    index.delete(id); // back to the young end
    index.set(id, entry);
    while (index.size > max.index) index.delete(index.keys().next().value);
    if (!old || old.title !== entry.title || old.kind !== kind) {
      if (dir && !saveTimer) { saveTimer = setTimeout(flush, saveDelayMs); saveTimer.unref?.(); }
    }
    return `/ui/api/media?id=${id}`;
  }

  // ---- outside downloads ----

  let running = 0;
  const queue = [];
  const slot = (signal) => new Promise((resolve, reject) => {
    const take = () => {
      running++;
      let done = false;
      resolve(() => { if (done) return; done = true; running--; queue.shift()?.(); });
    };
    if (running < MAX_DOWNLOADS) return take();
    queue.push(take);
    signal.addEventListener('abort', () => {
      const i = queue.indexOf(take);
      if (i >= 0) { queue.splice(i, 1); reject(new MediaError('The download was stopped')); }
    }, { once: true });
  });

  // One checked download: { type, total, chunks }, or a MediaError. `ac` stops it.
  async function openUpstream(entry, ac) {
    let timer = null;
    const arm = (ms) => { clearTimeout(timer); timer = setTimeout(() => ac.abort(), ms); };
    const stop = () => clearTimeout(timer);
    const limit = max[entry.kind];
    try {
      let url = allowedUrl(entry.url, entry.source);
      let r;
      arm(HEADERS_MS);
      for (let hop = 0; ; hop++) {
        if (!url || hop > MAX_REDIRECTS) throw new MediaError('The file is not available');
        r = await fetchImpl(url.href, { redirect: 'manual', signal: ac.signal, headers: { accept: DECLARED[entry.kind].join(', '), 'accept-encoding': 'identity' } });
        if (r.status < 300 || r.status >= 400) break;
        r.body?.cancel().catch(() => {});
        let next = null;
        try { next = new URL(r.headers.get('location'), url).href; } catch { /* no usable target */ }
        url = allowedUrl(next, entry.source);
      }
      const declared = String(r.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      const encoded = !['', 'identity'].includes(String(r.headers.get('content-encoding') || '').toLowerCase());
      const length = encoded ? 0 : Number(r.headers.get('content-length')) || 0;
      const refuse = (message, status) => { r.body?.cancel().catch(() => {}); return new MediaError(message, status); };
      if (r.status !== 200 || !r.body) throw refuse('The file is not available', r.status === 404 ? 404 : 502);
      if (!DECLARED[entry.kind].includes(declared)) throw refuse('The file is not of the expected type');
      if (length > limit) throw refuse('The file is too large');
      const reader = r.body.getReader();
      const read = async () => { arm(IDLE_MS); const x = await reader.read(); stop(); return x.done ? null : Buffer.from(x.value.buffer, x.value.byteOffset, x.value.byteLength); };
      // The first bytes decide the type before anything is answered.
      let head = Buffer.alloc(0);
      let ended = false;
      while (head.length < 16 && !ended) {
        const c = await read();
        if (c) head = Buffer.concat([head, c]); else ended = true;
      }
      const type = sniff(head);
      if (!type || !fits(entry.kind, type)) { reader.cancel().catch(() => {}); throw new MediaError('The file is not of the expected type'); }
      async function* chunks() {
        let n = 0;
        try {
          for (let c = head; c; c = ended ? null : await read()) {
            n += c.length;
            if (n > limit) throw new MediaError('The file is too large');
            yield c;
          }
          if (length && n !== length) throw new MediaError('The file arrived incomplete');
        } finally { stop(); reader.cancel().catch(() => {}); }
      }
      stop();
      return { type, total: length || null, chunks: chunks() };
    } catch (e) {
      stop();
      throw e instanceof MediaError ? e : new MediaError('The file could not be fetched');
    }
  }

  // ---- the disk cache ----

  const fileOf = (id) => path.join(dir, `${id}.bin`);

  // Removes the files used longest ago until the total fits. `atime` is set by us on every use.
  async function prune() {
    const files = [];
    for (const f of await fs.promises.readdir(dir)) {
      if (!/^[0-9a-f]{32}\.bin$/.test(f)) continue;
      const st = await fs.promises.stat(path.join(dir, f)).catch(() => null);
      if (st) files.push({ f, size: st.size, used: st.atimeMs });
    }
    let total = files.reduce((a, x) => a + x.size, 0);
    for (const x of files.sort((a, b) => a.used - b.used)) {
      if (total <= max.cache) break;
      await fs.promises.rm(path.join(dir, x.f), { force: true });
      total -= x.size;
    }
  }

  // A fresh cached file: { fh, size, type }, else null.
  async function cached(id, kind) {
    if (!dir) return null;
    let fh = null;
    try {
      fh = await fs.promises.open(fileOf(id), 'r');
      const st = await fh.stat();
      const head = Buffer.alloc(16);
      const { bytesRead } = await fh.read(head, 0, 16, 0);
      const type = sniff(head.subarray(0, bytesRead));
      if (now() - st.mtimeMs < MAX_AGE_MS && type && fits(kind, type)) {
        await fh.utimes(new Date(now()), st.mtime).catch(() => {});
        return { fh, size: st.size, type };
      }
    } catch { /* not cached */ }
    await fh?.close().catch(() => {});
    return null;
  }

  // The shared download into the cache. null when the disk cannot be written.
  function startJob(id, entry) {
    if (!makeDir()) return null;
    const tmp = path.join(dir, `${id}.${crypto.randomBytes(6).toString('hex')}.tmp`);
    let fd;
    try { fd = fs.openSync(tmp, 'wx', 0o640); } catch { return null; }
    const job = { tmp, size: 0, done: false, error: null, readers: 0, ac: new AbortController() };
    let wake;
    const renew = () => { job.progress = new Promise((r) => { wake = r; }); };
    const step = () => { const w = wake; renew(); w(); };
    renew();
    let ready;
    let notReady;
    job.ready = new Promise((a, b) => { ready = a; notReady = b; });
    job.ready.catch(() => {});
    jobs.set(id, job);
    (async () => {
      let release = null;
      try {
        release = await slot(job.ac.signal);
        const up = await openUpstream(entry, job.ac);
        job.type = up.type;
        job.total = up.total;
        ready();
        for await (const c of up.chunks) {
          if (job.ac.signal.aborted) throw new MediaError('The download was stopped');
          try {
            for (let off = 0; off < c.length;) off += fs.writeSync(fd, c, off, c.length - off);
          } catch (e) {
            diskDownUntil = now() + RETRY_DISK_MS; // full or broken disk: the next try is piped without it
            throw new MediaError('The file could not be stored');
          }
          job.size += c.length;
          step();
        }
        if (job.ac.signal.aborted) throw new MediaError('The download was stopped');
        fs.renameSync(tmp, fileOf(id));
        const t = new Date(now());
        fs.utimesSync(fileOf(id), t, t);
        job.done = true;
        await prune().catch(() => {});
      } catch (e) {
        job.error = e instanceof MediaError ? e : new MediaError('The file could not be fetched');
        notReady(job.error);
        fs.rmSync(tmp, { force: true });
      } finally {
        fs.closeSync(fd);
        release?.();
        if (jobs.get(id) === job) jobs.delete(id);
        step();
      }
    })();
    return job;
  }

  // ---- answering ----

  const headersOf = (ctx, entry, type, download) => ({
    ...ctx.headers,
    'content-type': type,
    'content-disposition': `${download ? 'attachment' : 'inline'}; filename="${fileName(entry.title, entry.kind, type)}"`,
    'x-content-type-options': 'nosniff',
    'cache-control': 'private, max-age=86400',
  });
  const write = async (res, buf, gone) => {
    if (!res.write(buf)) await once(res, 'drain', { signal: gone }).catch(() => {});
  };

  async function serveFile(ctx, entry, hit, download) {
    const { res, req } = ctx;
    try {
      const range = parseRange(req.headers.range, hit.size);
      if (range === false) {
        res.writeHead(416, { ...ctx.headers, 'content-range': `bytes */${hit.size}` });
        return res.end();
      }
      if (res.destroyed) return undefined;
      const [first, last] = range || [0, hit.size - 1];
      res.writeHead(range ? 206 : 200, {
        ...headersOf(ctx, entry, hit.type, download), 'accept-ranges': 'bytes', 'content-length': last - first + 1,
        ...(range ? { 'content-range': `bytes ${first}-${last}/${hit.size}` } : {}),
      });
      const stream = hit.fh.createReadStream({ start: first, end: last, autoClose: false });
      await new Promise((resolve) => {
        stream.on('error', () => { res.destroy(); resolve(); });
        res.on('close', resolve);
        stream.pipe(res);
      });
      stream.destroy();
    } finally {
      await hit.fh.close().catch(() => {});
    }
  }

  // Reads the growing temp file of a download. The last reader to leave stops the download.
  async function follow(ctx, entry, job, download, gone) {
    const { res } = ctx;
    job.readers++;
    const leave = () => { if (--job.readers === 0 && !job.done) job.ac.abort(); };
    let fd = null;
    try {
      // Opened at once, before anything else can run: the open file stays readable through the rename.
      fd = fs.openSync(job.tmp, 'r');
      const left = new Promise((r) => { if (gone.aborted) r(); else gone.addEventListener('abort', r, { once: true }); });
      await Promise.race([job.ready, left]);
      if (gone.aborted) return;
      res.writeHead(200, { ...headersOf(ctx, entry, job.type, download), ...(job.total ? { 'content-length': job.total } : {}) });
      const buf = Buffer.alloc(CHUNK);
      for (let pos = 0; !gone.aborted;) {
        if (pos < job.size) {
          const { bytesRead } = await readAt(fd, buf, 0, Math.min(CHUNK, job.size - pos), pos);
          pos += bytesRead;
          await write(res, Buffer.from(buf.subarray(0, bytesRead)), gone);
        } else if (job.error) { res.destroy(); return; } // cut off, so the browser does not take it for the whole file
        else if (job.done) { res.end(); return; }
        else await Promise.race([job.progress, left]);
      }
    } finally {
      leave();
      if (fd !== null) fs.closeSync(fd);
    }
  }

  // Without a writable disk: straight from the outside to this one client.
  async function pipeThrough(ctx, entry, download, gone) {
    const { res } = ctx;
    const ac = new AbortController();
    if (gone.aborted) return;
    gone.addEventListener('abort', () => ac.abort(), { once: true });
    const release = await slot(ac.signal);
    try {
      const up = await openUpstream(entry, ac);
      res.writeHead(200, { ...headersOf(ctx, entry, up.type, download), ...(up.total ? { 'content-length': up.total } : {}) });
      try {
        for await (const c of up.chunks) {
          if (gone.aborted) return;
          await write(res, c, gone);
        }
        res.end();
      } catch { res.destroy(); }
    } finally { release(); }
  }

  async function handle(params, ctx) {
    const id = String(params.get('id') || '');
    const entry = /^[0-9a-f]{32}$/.test(id) ? index.get(id) : null;
    if (!entry) return ctx.fail(404, 'not found');
    const download = params.get('download') === '1';
    const left = new AbortController();
    const onClose = () => left.abort();
    ctx.res.on('close', onClose);
    if (ctx.res.destroyed) left.abort();
    try {
      // A download that was just stopped, failed or finished is not joined.
      const live = () => { const j = jobs.get(id); return j && !j.ac.signal.aborted && !j.error && !j.done ? j : null; };
      const hit = live() ? null : await cached(id, entry.kind);
      if (hit) await serveFile(ctx, entry, hit, download);
      else if (!left.signal.aborted) {
        const job = live() || startJob(id, entry);
        if (job) await follow(ctx, entry, job, download, left.signal);
        else await pipeThrough(ctx, entry, download, left.signal);
      }
    } catch (e) {
      if (left.signal.aborted) return;
      if (!ctx.res.headersSent) return ctx.fail(e.status || 502, e instanceof MediaError ? e.message : 'The file could not be fetched');
      ctx.res.destroy();
    } finally {
      ctx.res.off('close', onClose);
    }
    ctx.log(` source=${entry.source} kind=${entry.kind}`);
  }

  return { register, handle, flush };
}
