// Advanced text search: AND / OR / NOT / exact phrase on top of shops that only take plain words.
//   oled 55 (c4 | c5) -refurb "evo"
// bare words = sent to the shop, not required in the item; `a | b`, `a OR b` and (...) = any of; `-word` and `NOT word` = leave out; "..." = exact phrase.
// The shops get plain positive words (one search per OR alternative); the gateway then filters what they returned on NOT words, OR groups and exact phrases only.
// Pure functions, no I/O. Input that cannot be parsed (unbalanced quote or parenthesis, a dangling operator) is NOT an
// error: parseQuery says advanced:false and the caller sends the text as plain words, as before.
// Reuse note: product_compare / product_lookup could call parseQuery + searchTexts + filterItems the same way ui.mjs does.

export const MAX_TERMS = 20; // words and phrases in one query
export const MAX_SEARCHES = 4; // shop searches per shop (OR alternatives beyond this are left out)

// What the matching compares: lower case, composed Unicode (æøå), one space between words.
export const normText = (s) => String(s ?? '').normalize('NFC').toLowerCase().replace(/\s+/g, ' ').trim();

const WS = /\s/;
const STOP = new Set(['"', '|', '(', ')']);

// -> array of { k: 'word'|'phrase'|'or'|'not'|'lp'|'rp', v? } or null when a quote is not closed.
function tokenize(text) {
  const out = [];
  let i = 0;
  const n = text.length;
  while (i < n) {
    const c = text[i];
    if (WS.test(c)) { i++; continue; }
    if (c === '"') {
      const j = text.indexOf('"', i + 1);
      if (j < 0) return null;
      const v = normText(text.slice(i + 1, j));
      if (!v) return null;
      out.push({ k: 'phrase', v });
      i = j + 1;
      continue;
    }
    if (c === '|') { out.push({ k: 'or' }); i++; continue; }
    if (c === '(') { out.push({ k: 'lp' }); i++; continue; }
    if (c === ')') { out.push({ k: 'rp' }); i++; continue; }
    let j = i;
    while (j < n && !WS.test(text[j]) && !STOP.has(text[j])) j++;
    const w = text.slice(i, j);
    i = j;
    if (w === 'OR') out.push({ k: 'or' });
    else if (w === 'NOT') out.push({ k: 'not' });
    else if (w === '-' && text[i] !== '"') out.push({ k: 'word', v: '-' }); // a lone dash is just a dash
    else if (w[0] === '-') {
      // only a "-" at the start of a token is an operator (wh-1000xm5 is one word)
      out.push({ k: 'not' });
      if (w.length > 1) out.push({ k: 'word', v: normText(w.slice(1)) });
      // a lone "-" is followed by a phrase (-"a b"); otherwise the parser rejects it
    } else out.push({ k: 'word', v: normText(w) });
  }
  return out;
}

const isAtom = (t) => t && (t.k === 'word' || t.k === 'phrase');
const atom = (t) => ({ v: t.v, phrase: t.k === 'phrase' });

// -> { advanced: false } for plain text (and for anything malformed or too big), else
// { advanced: true, and: [atom], groups: [[[atom]]] (each group: alternatives, each a list of atoms that all must match), not: [atom] }
// atom = { v: normalised text, phrase: boolean }
export function parseQuery(text) {
  const plain = { advanced: false };
  if (typeof text !== 'string') return plain;
  const t = text.trim();
  if (!t || /^https?:\/\//i.test(t) || /^[\d\s-]+$/.test(t)) return plain; // URLs, EANs and article numbers go their own way
  const toks = tokenize(t);
  if (!toks) return plain;
  const and = []; const groups = []; const not = [];
  let marked = false; // any operator seen
  let i = 0;
  while (i < toks.length) {
    const tk = toks[i];
    if (tk.k === 'not') {
      if (!isAtom(toks[i + 1])) return plain;
      not.push(atom(toks[i + 1]));
      marked = true; i += 2;
      if (toks[i] && toks[i].k === 'or') return plain;
    } else if (tk.k === 'lp') {
      const alts = [[]];
      i++;
      let closed = false;
      for (; i < toks.length; i++) {
        const x = toks[i];
        if (isAtom(x)) alts[alts.length - 1].push(atom(x));
        else if (x.k === 'or') { if (!alts[alts.length - 1].length) return plain; alts.push([]); }
        else if (x.k === 'rp') { closed = true; i++; break; }
        else return plain; // nested group, or a NOT inside a group
      }
      if (!closed || !alts[alts.length - 1].length) return plain;
      if (alts.length === 1) and.push(...alts[0]); else groups.push(alts);
      marked = true;
    } else if (isAtom(tk)) {
      if (toks[i + 1] && toks[i + 1].k === 'or') {
        const alts = [[atom(tk)]];
        i++;
        while (toks[i] && toks[i].k === 'or') {
          if (!isAtom(toks[i + 1])) return plain;
          alts.push([atom(toks[i + 1])]);
          i += 2;
        }
        groups.push(alts);
        marked = true;
      } else {
        and.push(atom(tk));
        if (tk.k === 'phrase') marked = true;
        i++;
      }
    } else return plain; // a stray |, OR or )
  }
  if (!marked) return plain;
  const terms = and.length + not.length + groups.reduce((s, g) => s + g.reduce((a, c) => a + c.length, 0), 0);
  if (terms > MAX_TERMS) return plain;
  return { advanced: true, and, groups, not };
}

// The plain texts to send to a shop: the AND atoms plus one choice per OR group (first group varies slowest).
// -> { texts: [string], capped: boolean }; texts is empty when the query has no positive word at all.
export function searchTexts(p, max = MAX_SEARCHES) {
  if (!p || !p.advanced) return { texts: [], capped: false };
  let combos = [[]];
  let capped = false;
  for (const g of p.groups) {
    const next = [];
    for (const base of combos) {
      for (const alt of g) {
        if (next.length >= max) { capped = true; break; }
        next.push([...base, ...alt]);
      }
    }
    combos = next;
  }
  const seen = new Set();
  const texts = [];
  for (const c of combos) {
    const s = [...p.and, ...c].map((a) => a.v).join(' ');
    if (s && !seen.has(s)) { seen.add(s); texts.push(s); }
  }
  return { texts, capped };
}

// Does one item (name, mpn, brand) satisfy the query? Every exact phrase, one alternative of every OR group, no NOT atom.
// Plain AND words are NOT checked here: they went to the shop as the query, and the shop's own search may match more
// than the name (kaffemaskin finds "espressomaskin").
export function matchItem(p, item) {
  const hay = normText(`${item.name || ''} ${item.mpn || ''} ${item.brand || ''}`);
  const has = (a) => hay.includes(a.v);
  if (!p.and.every((a) => !a.phrase || has(a))) return false; // plain words are the shop's job; only phrases are required
  if (!p.groups.every((g) => g.some((alt) => alt.every(has)))) return false;
  return !p.not.some(has);
}

// -> { items: kept, removed: n }
export function filterItems(p, items) {
  const kept = items.filter((it) => matchItem(p, it));
  return { items: kept, removed: items.length - kept.length };
}

// One shop's answers to several searches (each a searchResult line, in the order asked) -> one filtered line.
// Items are merged in order and de-duplicated by URL (else id); status ok if any search was ok, else not_found if any was.
export function mergeLines(site, lines, p, offset = 0) {
  const ok = lines.filter((l) => l.status === 'ok');
  if (!ok.length) {
    const nf = lines.find((l) => l.status === 'not_found');
    return { site, status: nf ? 'not_found' : (lines[0] ? lines[0].status : 'error') };
  }
  const seen = new Map();
  let removed = 0;
  for (const l of ok) {
    const f = filterItems(p, Array.isArray(l.items) ? l.items : []);
    removed += f.removed;
    for (const it of f.items) {
      const k = it.url || `id:${it.id}`;
      const prev = seen.get(k);
      if (!prev) seen.set(k, { ...it });
      else if (it.rank < prev.rank) prev.rank = it.rank;
    }
  }
  const more = ok.some((l) => l.more === true);
  const items = [...seen.values()].sort((a, b) => a.rank - b.rank);
  if (!items.length && !more && offset === 0) return { site, status: 'not_found', ...(removed ? { reason: 'filtered' } : {}), filtered: removed };
  const base = ok[0];
  return { site, status: 'ok', items, more, ...(base.brands ? { brands: base.brands } : {}), ...(base.brandBy ? { brandBy: base.brandBy } : {}), filtered: removed };
}
