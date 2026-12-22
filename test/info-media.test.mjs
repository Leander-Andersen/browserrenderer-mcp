// info-media.mjs behind a real loopback server, with a mocked fetch for everything outside.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createMedia, sniff, parseRange } from '../gateway/info-media.mjs';

const PDF = (n = 1000, fill = 65) => Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(n, fill)]);
const JPG = (n = 100) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(n, 7)]);
const DOC = 'https://objects.icecat.biz/objects/a.pdf';
const IMG = 'https://images.icecat.biz/img/a.jpg';

const tmpDir = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'media-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
const until = async (fn) => { for (let i = 0; i < 300; i++) { if (fn()) return; await new Promise((r) => setTimeout(r, 10)); } assert.fail('timed out waiting'); };
const tmpFiles = (dir) => (fs.existsSync(path.join(dir, 'media')) ? fs.readdirSync(path.join(dir, 'media')).filter((f) => f.endsWith('.tmp')) : []);
const binFiles = (dir) => fs.readdirSync(path.join(dir, 'media')).filter((f) => f.endsWith('.bin'));

const reply = (body, type, extra = {}, status = 200) => new Response(body, { status, headers: { 'content-type': type, ...extra } });
// A body the test feeds by hand; an abort of the request errors it, as with the real fetch.
function manual(signal) {
  let c;
  const state = { cancelled: false };
  const stream = new ReadableStream({ start(x) { c = x; }, cancel() { state.cancelled = true; } });
  signal?.addEventListener('abort', () => { state.cancelled = true; try { c.error(new Error('aborted')); } catch { /* closed */ } });
  return { stream, state, push: (b) => c.enqueue(new Uint8Array(b)), end: () => c.close() };
}

async function serve(t, opts) {
  const calls = [];
  const media = createMedia({ ...opts, fetchImpl: async (url, o) => { calls.push(url); return opts.fetchImpl(url, o); } });
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const fail = (status, message) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: message })); };
    media.handle(u.searchParams, { req, res, started: Date.now(), fail, log: () => {}, headers: { 'content-security-policy': "default-src 'none'", 'referrer-policy': 'no-referrer' } });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = async (url, init) => {
    const r = await fetch(base + url, init);
    return { status: r.status, headers: r.headers, body: Buffer.from(await r.arrayBuffer()) };
  };
  return { media, get, base, calls };
}

test('register: only https urls on the exact hosts of that source', () => {
  const m = createMedia({});
  assert.match(m.register({ url: IMG, source: 'icecat', kind: 'image' }), /^\/ui\/api\/media\?id=[0-9a-f]{32}$/);
  assert.ok(m.register({ url: 'https://media.power-cdn.net/documents/fiche/1/1.pdf', source: 'power', kind: 'doc' }));
  assert.ok(m.register({ url: 'https://media.elkjop.com/assets/document/dv_doc_D1', source: 'elkjop', kind: 'doc' }));
  for (const [url, source] of [
    ['http://images.icecat.biz/a.jpg', 'icecat'], ['https://images.icecat.biz:8443/a.jpg', 'icecat'], ['https://u:p@images.icecat.biz/a.jpg', 'icecat'],
    ['https://images.icecat.biz.example.com/a.jpg', 'icecat'], ['https://example.com/a.jpg', 'icecat'], ['https://127.0.0.1/a.jpg', 'icecat'],
    ['https://media.elkjop.com/a', 'icecat'], ['https://images.icecat.biz/a.jpg', 'nobody'], ['https://images.icecat.biz/a.jpg', '__proto__'], ['nonsense', 'icecat'],
  ]) assert.equal(m.register({ url, source, kind: 'image' }), null, `${url} ${source}`);
  assert.equal(m.register({ url: IMG, source: 'icecat', kind: 'html' }), null);
});

test('sniff and parseRange', () => {
  assert.equal(sniff(PDF()), 'application/pdf');
  assert.equal(sniff(JPG()), 'image/jpeg');
  assert.equal(sniff(Buffer.from('<svg xmlns="x">')), '');
  assert.equal(sniff(Buffer.from('<!doctype html>')), '');
  assert.deepEqual(parseRange('bytes=0-1', 10), [0, 1]);
  assert.deepEqual(parseRange('bytes=5-', 10), [5, 9]);
  assert.deepEqual(parseRange('bytes=-3', 10), [7, 9]);
  assert.deepEqual(parseRange('bytes=5-100', 10), [5, 9]);
  assert.equal(parseRange('bytes=10-', 10), false);
  assert.equal(parseRange('bytes=0-1,3-4', 10), null);
  assert.equal(parseRange('bytes=4-2', 10), null);
});

test('serves a document with our own headers, then from the cache; download=1 saves it', async (t) => {
  const dir = tmpDir(t);
  const file = PDF(200000);
  const s = await serve(t, { dataDir: dir, fetchImpl: async () => reply(file, 'application/pdf; charset=x', { 'content-disposition': 'attachment; filename="evil.html"', 'set-cookie': 'a=b' }) });
  const url = s.media.register({ url: DOC, source: 'icecat', kind: 'doc', title: 'Bruksanvisning "ÆØÅ" ../x\r\n' });
  const a = await s.get(url);
  assert.equal(a.status, 200);
  assert.deepEqual(a.body, file);
  assert.equal(a.headers.get('content-type'), 'application/pdf');
  assert.equal(a.headers.get('content-disposition'), 'inline; filename="Bruksanvisning aeoa .. x.pdf"');
  assert.equal(a.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(a.headers.get('cache-control'), 'private, max-age=86400');
  assert.equal(a.headers.get('content-security-policy'), "default-src 'none'");
  assert.equal(a.headers.get('set-cookie'), null);
  await until(() => binFiles(dir).length === 1 && !tmpFiles(dir).length);
  const b = await s.get(`${url}&download=1`);
  assert.deepEqual(b.body, file);
  assert.match(b.headers.get('content-disposition'), /^attachment; /);
  assert.equal(b.headers.get('accept-ranges'), 'bytes');
  assert.equal(b.headers.get('content-length'), String(file.length));
  assert.equal(s.calls.length, 1);
  assert.match(binFiles(dir)[0], /^[0-9a-f]{32}\.bin$/);
  assert.equal(fs.statSync(path.join(dir, 'media')).mode & 0o777 & ~0o750, 0);
});

test('unknown or unusable id is 404', async (t) => {
  const s = await serve(t, { dataDir: tmpDir(t), fetchImpl: async () => assert.fail('no fetch') });
  for (const q of ['', '?id=../../etc', `?id=${'a'.repeat(32)}`]) assert.equal((await s.get(`/ui/api/media${q}`)).status, 404);
});

test('range requests on a cached file', async (t) => {
  const dir = tmpDir(t);
  const file = PDF(100);
  const s = await serve(t, { dataDir: dir, fetchImpl: async () => reply(file, 'application/pdf') });
  const url = s.media.register({ url: DOC, source: 'icecat', kind: 'doc' });
  // not cached yet: the whole file, and no promise of ranges
  const first = await s.get(url, { headers: { range: 'bytes=0-1' } });
  assert.equal(first.status, 200);
  assert.equal(first.headers.get('accept-ranges'), null);
  await until(() => binFiles(dir).length === 1);
  const r = await s.get(url, { headers: { range: 'bytes=2-9' } });
  assert.equal(r.status, 206);
  assert.equal(r.headers.get('content-range'), `bytes 2-9/${file.length}`);
  assert.deepEqual(r.body, file.subarray(2, 10));
  const tail = await s.get(url, { headers: { range: 'bytes=-5' } });
  assert.deepEqual(tail.body, file.subarray(file.length - 5));
  const out = await s.get(url, { headers: { range: 'bytes=5000-' } });
  assert.equal(out.status, 416);
  assert.equal(out.headers.get('content-range'), `bytes */${file.length}`);
});

test('redirects: followed on the same source hosts only, at most three', async (t) => {
  const answers = {
    [DOC]: reply(null, 'text/plain', { location: '/objects/b.pdf' }, 302),
    'https://objects.icecat.biz/objects/b.pdf': reply(null, 'text/plain', { location: 'https://api.icecat.biz/c.pdf' }, 301),
    'https://api.icecat.biz/c.pdf': reply(PDF(), 'application/pdf'),
    'https://objects.icecat.biz/away.pdf': reply(null, 'text/plain', { location: 'https://evil.example/x.pdf' }, 302),
    'https://objects.icecat.biz/http.pdf': reply(null, 'text/plain', { location: 'http://objects.icecat.biz/x.pdf' }, 302),
  };
  const s = await serve(t, { dataDir: tmpDir(t), fetchImpl: async (url, o) => {
    assert.equal(o.redirect, 'manual');
    if (url.includes('loop')) return reply(null, 'text/plain', { location: `${url}x` }, 302);
    return answers[url] || assert.fail(`unexpected ${url}`);
  } });
  const reg = (url) => s.media.register({ url, source: 'icecat', kind: 'doc' });
  assert.equal((await s.get(reg(DOC))).status, 200);
  assert.equal((await s.get(reg('https://objects.icecat.biz/away.pdf'))).status, 502);
  assert.equal((await s.get(reg('https://objects.icecat.biz/http.pdf'))).status, 502);
  s.calls.length = 0;
  assert.equal((await s.get(reg('https://objects.icecat.biz/loop.pdf'))).status, 502);
  assert.equal(s.calls.length, 4);
});

test('wrong bytes, wrong content type, errors: refused and nothing kept', async (t) => {
  const dir = tmpDir(t);
  const cases = [
    ['doc', reply('<!doctype html><script>x</script>', 'application/pdf')],
    ['doc', reply(PDF(), 'text/html')],
    ['doc', reply(JPG(), 'application/pdf')],
    ['image', reply('<svg xmlns="http://www.w3.org/2000/svg"/>', 'image/svg+xml')],
    ['image', reply('<svg xmlns="http://www.w3.org/2000/svg"/>', 'image/png')],
    ['image', reply(PDF(), 'image/jpeg')],
    ['image', reply('', 'image/jpeg')],
    ['image', reply('no', 'image/jpeg', {}, 500)],
  ];
  let i = 0;
  const s = await serve(t, { dataDir: dir, fetchImpl: async () => cases[i][1] });
  for (; i < cases.length; i++) {
    const r = await s.get(s.media.register({ url: `${DOC}?n=${i}`, source: 'icecat', kind: cases[i][0] }));
    assert.equal(r.status, 502, `case ${i}`);
    assert.match(r.headers.get('content-type'), /json/);
  }
  await until(() => !tmpFiles(dir).length);
  assert.equal(binFiles(dir).length, 0);
});

test('size cap: by the declared length and while streaming', async (t) => {
  const dir = tmpDir(t);
  let body;
  const s = await serve(t, { dataDir: dir, limits: { doc: 5000, image: 50 }, fetchImpl: async (url, o) => {
    if (url.includes('declared')) return reply(PDF(100), 'application/pdf', { 'content-length': '999999' });
    if (url.includes('jpg')) return reply(JPG(100), 'image/jpeg', { 'content-length': '104' });
    body = manual(o.signal);
    body.push(PDF(100));
    return reply(body.stream, 'application/pdf');
  } });
  const reg = (url, kind = 'doc') => s.media.register({ url, source: 'icecat', kind });
  assert.equal((await s.get(reg('https://objects.icecat.biz/declared.pdf'))).status, 502);
  assert.equal((await s.get(reg(IMG, 'image'))).status, 502);
  const r = await fetch(s.base + reg(DOC));
  assert.equal(r.status, 200);
  body.push(Buffer.alloc(9000));
  await assert.rejects(r.arrayBuffer()); // cut off, not a short file that looks whole
  await until(() => !tmpFiles(dir).length);
  assert.equal(binFiles(dir).length, 0);
  assert.equal(body.state.cancelled, true);
});

test('two requests for the same id at once: one download, both get the whole file', async (t) => {
  const dir = tmpDir(t);
  let body;
  const s = await serve(t, { dataDir: dir, fetchImpl: async (url, o) => { body = manual(o.signal); body.push(PDF(5000)); return reply(body.stream, 'application/pdf'); } });
  const url = s.media.register({ url: DOC, source: 'icecat', kind: 'doc' });
  const a = await fetch(s.base + url);
  const b = await fetch(s.base + url);
  body.push(Buffer.alloc(70000, 66));
  body.end();
  const [x, y] = await Promise.all([a.arrayBuffer(), b.arrayBuffer()]);
  const whole = Buffer.concat([PDF(5000), Buffer.alloc(70000, 66)]);
  assert.deepEqual(Buffer.from(x), whole);
  assert.deepEqual(Buffer.from(y), whole);
  assert.equal(s.calls.length, 1);
  await until(() => binFiles(dir).length === 1 && !tmpFiles(dir).length);
  assert.deepEqual(fs.readFileSync(path.join(dir, 'media', binFiles(dir)[0])), whole);
});

test('a client that leaves stops the download and removes the temp file', async (t) => {
  const dir = tmpDir(t);
  let body;
  const s = await serve(t, { dataDir: dir, fetchImpl: async (url, o) => { body = manual(o.signal); body.push(PDF(5000)); return reply(body.stream, 'application/pdf'); } });
  const url = s.media.register({ url: DOC, source: 'icecat', kind: 'doc' });
  const leave = async () => {
    const ac = new AbortController();
    const r = await fetch(s.base + url, { signal: ac.signal });
    await r.body.getReader().read();
    return () => ac.abort();
  };
  const one = await leave();
  const two = await leave();
  one();
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(body.state.cancelled, false, 'another client still reads');
  two();
  await until(() => body.state.cancelled && !tmpFiles(dir).length);
  assert.equal(binFiles(dir).length, 0);
});

test('at most four outside downloads at once, the others wait', async (t) => {
  const bodies = [];
  const s = await serve(t, { dataDir: tmpDir(t), fetchImpl: async (url, o) => { const b = manual(o.signal); b.push(PDF(50)); bodies.push(b); return reply(b.stream, 'application/pdf'); } });
  const all = [0, 1, 2, 3, 4, 5].map((n) => s.get(s.media.register({ url: `${DOC}?n=${n}`, source: 'icecat', kind: 'doc' })));
  await until(() => bodies.length === 4);
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(bodies.length, 4);
  for (let i = 0; i < 6; i++) { await until(() => bodies.length > i); bodies[i].end(); }
  assert.deepEqual((await Promise.all(all)).map((r) => r.status), [200, 200, 200, 200, 200, 200]);
});

test('a restart keeps the ids and clears left temp files; the list is bounded', async (t) => {
  const dir = tmpDir(t);
  const file = JPG(300);
  const fetchImpl = async () => reply(file, 'image/jpeg');
  const s = await serve(t, { dataDir: dir, fetchImpl, saveDelayMs: 1 });
  const url = s.media.register({ url: IMG, source: 'icecat', kind: 'image', title: 'Front' });
  await until(() => fs.existsSync(path.join(dir, 'media', 'index.json')));
  fs.writeFileSync(path.join(dir, 'media', 'left.over.tmp'), 'x');
  const again = await serve(t, { dataDir: dir, fetchImpl });
  assert.deepEqual(tmpFiles(dir), []);
  const r = await again.get(url);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, file);
  assert.equal(r.headers.get('content-disposition'), 'inline; filename="Front.jpg"');

  const small = createMedia({ dataDir: tmpDir(t), limits: { index: 2 } });
  const ids = [1, 2, 3].map((n) => small.register({ url: `${IMG}?n=${n}`, source: 'icecat', kind: 'image' }));
  assert.ok(ids.every(Boolean));
  small.flush();
});

test('the cache stays under its limit (least recently used go first) and old files are fetched again', async (t) => {
  const dir = tmpDir(t);
  // the real clock, because reading a file moves its access time on the disk too; `ahead` ages the files
  let ahead = 0;
  const s = await serve(t, { dataDir: dir, now: () => Date.now() + ahead, limits: { cache: 2500 }, fetchImpl: async () => reply(PDF(1000), 'application/pdf') });
  const urls = [1, 2, 3].map((n) => s.media.register({ url: `${DOC}?n=${n}`, source: 'icecat', kind: 'doc' }));
  const get = async (i, files) => {
    await new Promise((r) => setTimeout(r, 40));
    await s.get(urls[i]);
    await until(() => !tmpFiles(dir).length && binFiles(dir).length === files);
  };
  await get(0, 1);
  await get(1, 2);
  await get(0, 2); // used again: number 2 is now the oldest
  await get(2, 2);
  assert.equal(s.calls.length, 3);
  await get(0, 2);
  assert.equal(s.calls.length, 3);
  ahead = 31 * 24 * 3600 * 1000;
  await get(0, 2);
  assert.equal(s.calls.length, 4);
});

test('a data directory that cannot be written: still served, just not cached', async (t) => {
  const dir = tmpDir(t);
  const notADir = path.join(dir, 'file');
  fs.writeFileSync(notADir, 'x');
  const file = PDF(100000);
  const s = await serve(t, { dataDir: notADir, saveDelayMs: 1, fetchImpl: async () => reply(file, 'application/pdf') });
  const url = s.media.register({ url: DOC, source: 'icecat', kind: 'doc' });
  for (let i = 0; i < 2; i++) assert.deepEqual((await s.get(url)).body, file);
  assert.equal(s.calls.length, 2);
  s.media.flush();
});

test('a shop is known by the source name info.mjs uses', () => {
  const media = createMedia({});
  const url = 'https://media.elkjop.com/assets/document/dv_doc_1234';
  assert.match(media.register({ url, source: 'shop:elkjop', kind: 'doc' }) || '', /^\/ui\/api\/media\?id=[0-9a-f]{32}$/);
  assert.equal(media.register({ url, source: 'shop:power', kind: 'doc' }), null);
  assert.equal(media.register({ url, source: 'shop:nowhere', kind: 'doc' }), null);
});
