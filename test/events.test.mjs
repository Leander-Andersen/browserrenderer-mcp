import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createEventLog, sanitizeErr, siteEvent, parseSince, readEvents, formatEvents } from '../gateway/events.mjs';
import { createRetailRunner, searchParams, validateSearch } from '../gateway/retail.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'brmcp-ev-'));
const DAY = 86400000;
const T0 = Date.parse('2026-11-29T12:00:00Z');

test('sanitizeErr: URLs lose query and fragment, control characters go, 300 characters at most', () => {
  assert.equal(sanitizeErr('GET https://www.power.no/api/v2/productlists?q=secret&token=abc#x failed'), 'GET https://www.power.no/api/v2/productlists failed');
  assert.equal(sanitizeErr('a\u0000b\n\tc  d'), 'a b c d');
  assert.equal(sanitizeErr('x'.repeat(1000)).length, 300);
  assert.equal(sanitizeErr(undefined), '');
  assert.equal(sanitizeErr({ a: 1 }), '');
  assert.ok(!sanitizeErr('see http://user:pw@example.com/p?k=v').includes('pw'));
});

test('siteEvent: the fields the log carries, nothing else from the raw result', () => {
  const e = siteEvent('power', { status: 'error', via: 'nav', ms: 812, err: 'boom https://x.no/a?b=c', http: 503, items: [], detail: { secret: 1 }, headers: { cookie: 'c' } });
  assert.deepEqual(e, { site: 'power', status: 'error', via: 'nav', ms: 812, items: 0, kind: 'site', err: 'boom https://x.no/a', http: 503 });
  assert.deepEqual(siteEvent('elkjop', { status: 'ok', via: 'api', ms: 5, items: [1, 2], more: true, total: 156 }), { site: 'elkjop', status: 'ok', via: 'api', ms: 5, items: 2, more: true, total: 156 });
  assert.equal(siteEvent('x', { status: 'ok', detail: {} }).items, 1);
  assert.equal(siteEvent('x', null).status, 'error');
  assert.equal(siteEvent('x', { status: 'not_found', ms: 1 }).kind, undefined);
});

test('event log: JSON lines per day, private modes, a timestamp, never throws', () => {
  const dir = path.join(tmp(), 'events');
  let t = T0;
  const log = createEventLog({ dir, now: () => t });
  assert.equal(log.write({ endpoint: 'ui-search', site: 'power', status: 'ok' }), true);
  t += DAY;
  log.write({ endpoint: 'ui-search', site: 'komplett', status: 'timeout' });
  const files = fs.readdirSync(dir).sort();
  assert.deepEqual(files, ['retail-2026-11-29.jsonl', 'retail-2026-11-30.jsonl']);
  const lines = fs.readFileSync(path.join(dir, files[0]), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(lines.length, 1);
  assert.equal(lines[0].ts, '2026-11-29T12:00:00.000Z');
  assert.equal(lines[0].site, 'power');
  assert.equal(fs.statSync(dir).mode & 0o027, 0, 'directory: no group write, nothing for others');
  assert.equal(fs.statSync(path.join(dir, files[0])).mode & 0o007, 0, 'files are not world readable');
  // an unusable directory never throws
  const blocked = createEventLog({ dir: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'brmcp-ev-')), 'f', 'x') , fsImpl: { ...fs, mkdirSync: () => { throw Object.assign(new Error('x'), { code: 'EACCES' }); } } });
  assert.equal(blocked.write({ a: 1 }), false);
  assert.equal(createEventLog({ dir: '' }).write({ a: 1 }), false);
  assert.equal(createEventLog({ dir: 'off' }).enabled, false);
  assert.equal(log.write(null), false);
});

test('event log: 14 days kept (older files removed on start), 20 MB cap per file', () => {
  const dir = tmp();
  for (const d of ['2026-11-01', '2026-11-14', '2026-11-15', '2026-11-29']) fs.writeFileSync(path.join(dir, `retail-${d}.jsonl`), '{}\n');
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'keep');
  const log = createEventLog({ dir, now: () => T0 });
  log.start();
  log.stop();
  assert.deepEqual(fs.readdirSync(dir).sort(), ['notes.txt', 'retail-2026-11-15.jsonl', 'retail-2026-11-29.jsonl']);
  const small = createEventLog({ dir, now: () => T0, maxBytes: 300 });
  let written = 0;
  for (let i = 0; i < 20; i++) if (small.write({ site: 'power', status: 'ok', pad: 'x'.repeat(40) })) written++;
  assert.ok(written >= 2 && written < 20, `${written} lines written before the cap`);
  assert.ok(fs.statSync(path.join(dir, 'retail-2026-11-29.jsonl')).size <= 300);
  assert.equal(small.droppedCount(), 20 - written);
  assert.equal(createEventLog({ dir: path.join(dir, 'nope') }).prune().length, 0);
});

test('runner writes one event per shop with the search text, and runner-level failures with their kind', async () => {
  const lines = [];
  const events = { write: (e) => lines.push(e) };
  const ok = { content: [{ type: 'text', text: `### Result\n${JSON.stringify({ v: 1, ms: 9, sites: {
    power: { status: 'ok', ms: 120, via: 'fetch', items: [{}, {}], more: true },
    elkjop: { status: 'error', ms: 5, err: 'net::ERR https://www.elkjop.no/search?q=tv&k=1', http: 500 },
  } })}\n### Ran Playwright code\n` }] };
  const v = validateSearch({ query: 'my tv', category: 'tvs,projectors', fast: true }).value;
  const run = createRetailRunner(async () => ok, () => {}, events);
  await run(searchParams('elkjop', v, { elkDirect: true }), {}, { endpoint: 'ui-search', rid: 'abc123', arg: 'my tv', cat: 'projectors,tvs', offset: 10 });
  assert.equal(lines.length, 2);
  const power = lines.find((l) => l.site === 'power');
  assert.deepEqual(power, { endpoint: 'ui-search', rid: 'abc123', site: 'power', status: 'ok', via: 'fetch', ms: 120, items: 2, more: true, q: 'my tv', cat: 'projectors,tvs', offset: 10, fast: true });
  const elk = lines.find((l) => l.site === 'elkjop');
  assert.equal(elk.err, 'net::ERR https://www.elkjop.no/search');
  assert.equal(elk.http, 500);
  assert.equal(elk.kind, 'site');
  // runner-level failures
  lines.length = 0;
  const bad = createRetailRunner(async () => ({ isError: true, content: [{ type: 'text', text: 'Error: browser closed' }] }), () => {}, events, { backoffMs: [1, 1] });
  await bad(searchParams('power', v), {}, { endpoint: 'mcp-lookup', rid: 'r1' });
  const junk = createRetailRunner(async () => ({ content: [{ type: 'text', text: 'not a result' }] }), () => {}, events);
  await junk(searchParams('power', v), {}, { endpoint: 'mcp-lookup', rid: 'r2' });
  const boom = createRetailRunner(async () => { throw new Error('socket hang up'); }, () => {}, events);
  await assert.rejects(boom(searchParams('power', v), {}, { endpoint: 'mcp-lookup', rid: 'r3' }));
  assert.deepEqual(lines.map((l) => l.kind), ['backend', 'backend', 'backend', 'parse', 'exception']);
  assert.equal(lines[0].retry, true, 'the first backend error is retried');
  assert.equal(lines[1].retry, true, 'and a second time');
  assert.equal(lines[2].retry, undefined, 'the third attempt is final');
  assert.ok(lines.every((l) => l.status === 'error' && l.site === 'power'));
  // the file never holds anything the runner was not given: no code, no upstream arguments
  assert.ok(!JSON.stringify(lines).includes('browser_run_code'));
});

test('journal lines stay free of queries while the event log has them', async () => {
  const journal = [];
  const lines = [];
  const text = `### Result\n${JSON.stringify({ v: 1, ms: 1, sites: { power: { status: 'ok', ms: 3, items: [] } } })}\n### Ran Playwright code\n`;
  const run = createRetailRunner(async () => ({ content: [{ type: 'text', text }] }), (m) => journal.push(m), { write: (e) => lines.push(e) });
  await run(searchParams('power', validateSearch({ query: 'very secret thing' }).value), {}, { endpoint: 'ui-search', rid: 'x', arg: 'very secret thing' });
  assert.ok(!journal.join('\n').includes('secret'));
  assert.equal(lines[0].q, 'very secret thing');
});

test('reader: --since parsing, filters, compact table', () => {
  assert.equal(parseSince('90s'), 90000);
  assert.equal(parseSince('2h'), 7200000);
  assert.equal(parseSince('7d'), 7 * DAY);
  for (const bad of ['', 'x', '1w', '-5m', '5']) assert.equal(parseSince(bad), null);
  const dir = tmp();
  const log = createEventLog({ dir, now: () => T0 });
  log.write({ endpoint: 'ui-search', rid: 'a1', site: 'power', status: 'error', via: 'fetch', ms: 812, err: 'boom', http: 503, q: 'tv' });
  log.write({ endpoint: 'ui-compare', rid: 'a2', site: 'elkjop', status: 'ok', via: 'api', ms: 90, items: 1 });
  const later = createEventLog({ dir, now: () => T0 + 3 * 3600000 });
  later.write({ endpoint: 'ui-search', rid: 'a3', site: 'power', status: 'ok', via: 'fetch', ms: 100, items: 10, more: true });
  const now = () => T0 + 3 * 3600000 + 1000;
  assert.equal(readEvents(dir, {}, { now }).length, 3);
  assert.equal(readEvents(dir, { site: 'power' }, { now }).length, 2);
  assert.equal(readEvents(dir, { status: 'error' }, { now }).length, 1);
  assert.equal(readEvents(dir, { endpoint: 'ui-compare' }, { now })[0].rid, 'a2');
  assert.deepEqual(readEvents(dir, { sinceMs: 3600000 }, { now }).map((e) => e.rid), ['a3']);
  fs.appendFileSync(path.join(dir, 'retail-2026-11-29.jsonl'), 'not json\n');
  assert.equal(readEvents(dir, {}, { now }).length, 3, 'a damaged line is skipped');
  const table = formatEvents(readEvents(dir, { site: 'power' }, { now }));
  assert.match(table, /11-29 12:00:00\s+ui-search\s+a1\s+power\s+error\s+fetch\s+812ms/);
  assert.match(table, /http=503 q="tv" err="boom"/);
  assert.match(table, /n=10\+/);
  assert.deepEqual(readEvents(path.join(dir, 'missing')), []);
});
