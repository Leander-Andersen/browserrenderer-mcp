// Advanced search on the page: the builder panel (four fields <-> the syntax in the search box) and the note under the results.
// Syntax:  oled 55 (c4 | c5) -refurb "evo"   (words = sent to the shop, not required in the item; | or OR = any of; - or NOT = none of; "..." = exact phrase)
// The server does the real parsing (gateway/query.mjs); the parse here only fills the fields from the box, best effort.
// The pure part (build, parse) is exported as globalThis.QueryAdv for test/ui-browser.test.mjs; the panel wires itself on load.
(() => {
  'use strict';

  const WS = /\s/;

  // Splits on spaces, keeping "quoted phrases" whole (quotes kept). An unclosed quote is dropped.
  function split(text) {
    const out = [];
    let i = 0;
    const s = String(text || '');
    while (i < s.length) {
      if (WS.test(s[i])) { i++; continue; }
      if (s[i] === '"') {
        const j = s.indexOf('"', i + 1);
        if (j < 0) { i++; continue; }
        const body = s.slice(i + 1, j).trim();
        if (body) out.push(`"${body}"`);
        i = j + 1;
        continue;
      }
      let j = i;
      while (j < s.length && !WS.test(s[j]) && s[j] !== '"') j++;
      out.push(s.slice(i, j));
      i = j;
    }
    return out;
  }
  // A word typed into a field must not carry syntax of its own.
  const clean = (w) => (w[0] === '"' ? w : w.replace(/[()|"]/g, '').replace(/^-+/, ''));

  // fields { all, any, none, phrase } (strings) -> the text for the search box
  function build(f) {
    const parts = [];
    for (const w of split(f.all).map(clean)) if (w) parts.push(w);
    const any = split(f.any).map(clean).filter((w) => w && w !== 'OR');
    if (any.length === 1) parts.push(any[0]);
    else if (any.length > 1) parts.push(`(${any.join(' | ')})`);
    for (const w of split(f.none).map(clean)) if (w) parts.push(`-${w}`);
    const ph = String(f.phrase || '').replace(/["()|]/g, ' ').replace(/\s+/g, ' ').trim();
    if (ph) parts.push(`"${ph}"`);
    return parts.join(' ');
  }

  // The text of the search box -> fields. Whatever has no field of its own stays in "all" as typed.
  function parse(text) {
    const f = { all: [], any: [], none: [], phrase: '' };
    const toks = [];
    const s = String(text || '');
    let i = 0;
    while (i < s.length) {
      const c = s[i];
      if (WS.test(c)) { i++; continue; }
      if (c === '"') {
        const j = s.indexOf('"', i + 1);
        if (j < 0) { i++; continue; }
        toks.push({ k: 'phrase', v: s.slice(i + 1, j).trim() });
        i = j + 1;
        continue;
      }
      if (c === '|' || c === '(' || c === ')') { toks.push({ k: c }); i++; continue; }
      let j = i;
      while (j < s.length && !WS.test(s[j]) && !'"|()'.includes(s[j])) j++;
      const w = s.slice(i, j);
      i = j;
      if (w === 'OR') toks.push({ k: '|' });
      else if (w === 'NOT') toks.push({ k: 'not' });
      else if (w[0] === '-') { toks.push({ k: 'not' }); if (w.length > 1) toks.push({ k: 'word', v: w.slice(1) }); } else toks.push({ k: 'word', v: w });
    }
    const q = (t) => (t.k === 'phrase' ? `"${t.v}"` : t.v);
    const isA = (t) => t && (t.k === 'word' || t.k === 'phrase');
    for (let n = 0; n < toks.length; n++) {
      const t = toks[n];
      if (t.k === 'not' && isA(toks[n + 1])) { f.none.push(q(toks[n + 1])); n++; continue; }
      if (t.k === '(') {
        // a group of single words/phrases separated by | fits "any of"; anything else stays as typed
        const body = []; let m = n + 1;
        while (m < toks.length && toks[m].k !== ')') body.push(toks[m++]);
        const simple = m < toks.length && body.length && body.every((x, p) => (p % 2 === 0 ? isA(x) : x.k === '|')) && body.length % 2 === 1;
        if (simple && !f.any.length) { f.any.push(...body.filter(isA).map(q)); n = m; continue; }
        f.all.push(toks.slice(n, m + 1).map((x) => (isA(x) ? q(x) : x.k === '|' ? '|' : x.k === 'not' ? '-' : x.k)).join(' '));
        n = m;
        continue;
      }
      if (t.k === 'phrase' && !f.phrase && t.v) { f.phrase = t.v; continue; }
      if (isA(t)) { f.all.push(q(t)); continue; }
      if (t.k === '|') { f.all.push('|'); }
    }
    return { all: f.all.join(' '), any: f.any.join(' '), none: f.none.join(' '), phrase: f.phrase };
  }

  const api = { build, parse, split };
  globalThis.QueryAdv = api;
  if (typeof document === 'undefined') return;

  const $ = (id) => document.getElementById(id);
  const FIELDS = ['all', 'any', 'none', 'phrase'];

  // ---- the note under the results ----
  const seen = { queries: [], capped: false, filtered: new Map() };
  function render() {
    const line = $('adv-line');
    if (!line) return;
    let t = `Advanced search: shops were searched for ${seen.queries.map((x) => `"${x}"`).join(', ')}; results filtered on your words. Filtering only narrows what each shop returned.`;
    if (seen.capped) t += ' There were more alternatives than the limit of 4 searches per shop, so only the first ones were searched.';
    let n = 0;
    for (const v of seen.filtered.values()) n += v;
    if (n) t += ` ${n} result${n === 1 ? '' : 's'} left out by the filter.`;
    line.textContent = t;
    line.hidden = false;
  }
  api.reset = () => {
    seen.queries = []; seen.capped = false; seen.filtered = new Map();
    const line = $('adv-line');
    if (line) { line.textContent = ''; line.hidden = true; }
  };
  // One NDJSON line of /ui/api/search (a shop's or the final one) that says advanced:true.
  api.show = (o) => {
    if (!o || o.advanced !== true) return;
    if (Array.isArray(o.queries)) seen.queries = o.queries.filter((x) => typeof x === 'string').slice(0, 8);
    if (o.capped === true) seen.capped = true;
    if (o.site && Number.isFinite(o.filtered)) seen.filtered.set(o.site, (seen.filtered.get(o.site) || 0) + o.filtered);
    render();
  };

  // ---- the builder panel ----
  const q = $('q'); const btn = $('adv-btn'); const panel = $('adv-panel');
  if (!q || !btn || !panel) return;
  const input = (n) => $(`adv-${n}`);
  const values = () => Object.fromEntries(FIELDS.map((n) => [n, input(n).value]));
  let writing = false;
  function write() {
    writing = true;
    q.value = build(values());
    q.dispatchEvent(new Event('input', { bubbles: true }));
    writing = false;
  }
  function fill() {
    const f = parse(q.value);
    for (const n of FIELDS) input(n).value = f[n];
  }
  function setOpen(open, focus) {
    panel.hidden = !open;
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) { fill(); input('all').focus(); } else if (focus) btn.focus();
  }
  btn.addEventListener('click', () => setOpen(panel.hidden, true));
  $('adv-close').addEventListener('click', () => setOpen(false, true));
  $('adv-clear').addEventListener('click', () => { for (const n of FIELDS) input(n).value = ''; write(); input('all').focus(); });
  for (const n of FIELDS) input(n).addEventListener('input', write);
  // typing in the search box itself keeps an open panel in step
  q.addEventListener('input', () => { if (!writing && !panel.hidden) fill(); });
  panel.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setOpen(false, true); return; }
    if (e.key === 'Enter' && e.target.tagName === 'INPUT') { e.preventDefault(); $('search').requestSubmit(); }
  });
})();
