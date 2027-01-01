// The documents block of the product info view.
// ProductDocs.render(docs, { brand, model, done? }) -> (done: false = sources are still answering) an element, or null when there is nothing to show.
//   docs = [{ type, title, lang, url, size, source }], url = the local media url, source = the source's label
// ProductDocs.arrange(docs) and .searchUrl(brand, model) are the parts without DOM (test/info-docs.test.mjs).
(function (root) {
  'use strict';

  const TYPES = [
    ['manual', 'Manual'], ['product_sheet', 'EU product sheet'], ['energy_label', 'Energy label'],
    ['leaflet', 'Leaflet'], ['safety', 'Safety data sheet'], ['other', 'Other document'],
  ];
  const NAME = new Map(TYPES);
  const ORDER = TYPES.map((t) => t[0]);
  const LANGS = {
    no: 'Norwegian', nb: 'Norwegian', nn: 'Norwegian', en: 'English', sv: 'Swedish', da: 'Danish', fi: 'Finnish',
    de: 'German', fr: 'French', nl: 'Dutch', es: 'Spanish', it: 'Italian', pl: 'Polish', pt: 'Portuguese',
  };
  const ALIAS = { se: 'sv', dk: 'da', nor: 'no', eng: 'en', int: '', mul: '', xx: '' };
  // Titles that only say what the type already says.
  const PLAIN = /^(user ?manual|product manual|manual|bruksanvisning|brukerveiledning|eu energy label|energy label|energimerke|leaflet|brochure|product brochure|product fiche|product data ?sheet|produktdatablad|safety data sheet|sikkerhetsdatablad)$/i;

  const langOf = (d) => { const l = String(d.lang || '').toLowerCase().split(/[-_]/)[0]; return Object.hasOwn(ALIAS, l) ? ALIAS[l] : l; };
  const langName = (l) => (l ? (Object.hasOwn(LANGS, l) ? LANGS[l] : l.toUpperCase()) : '');
  // Norwegian, then English, then "no language said", then the rest.
  const rank = (l) => (['no', 'nb', 'nn'].includes(l) ? 0 : l === 'en' ? 1 : l === '' ? 2 : 3);
  const sizeText = (n) => {
    if (!(typeof n === 'number' && n > 0)) return '';
    const mb = n / 1048576;
    return mb < 0.1 ? 'under 0.1 MB' : `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
  };

  // -> { shown, more }: ordered, each document once. Another language waits behind the button only when the same
  // kind of document exists in Norwegian, English or without a language.
  function arrange(docs) {
    const seen = new Set();
    const all = [];
    for (const d of Array.isArray(docs) ? docs : []) {
      if (!d || typeof d.url !== 'string' || !d.url.startsWith('/ui/api/media?')) continue;
      const type = NAME.has(d.type) ? d.type : 'other';
      const lang = langOf(d);
      const same = typeof d.size === 'number' && d.size > 0 ? `${type} ${lang} ${d.size}` : '';
      if (seen.has(d.url) || (same && seen.has(same))) continue;
      seen.add(d.url);
      if (same) seen.add(same);
      all.push({ ...d, type, lang });
    }
    all.sort((a, b) => ORDER.indexOf(a.type) - ORDER.indexOf(b.type) || rank(a.lang) - rank(b.lang));
    const covered = new Set(all.filter((d) => rank(d.lang) < 3).map((d) => d.type));
    const hidden = (d) => rank(d.lang) === 3 && covered.has(d.type);
    return { shown: all.filter((d) => !hidden(d)), more: all.filter(hidden) };
  }

  const searchUrl = (brand, model) => `https://duckduckgo.com/?q=${encodeURIComponent([brand, model, 'bruksanvisning', 'pdf'].filter(Boolean).join(' '))}`;

  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text) e.textContent = text;
    return e;
  };
  function link(text, href, label) {
    const a = el('a', 'idoc-btn', text);
    a.href = href;
    if (label) a.setAttribute('aria-label', label);
    return a;
  }

  function row(d) {
    const li = el('li', 'idoc');
    const text = el('div', 'idoc-text');
    const type = NAME.get(d.type);
    const title = String(d.title || '').trim();
    text.append(el('span', 'idoc-type', type));
    if (title && !PLAIN.test(title) && title.toLowerCase() !== type.toLowerCase()) text.append(el('span', 'idoc-title', title));
    const meta = [langName(d.lang), sizeText(d.size), String(d.source || '')].filter(Boolean);
    if (meta.length) text.append(el('span', 'idoc-meta', meta.join(' · ')));
    const what = [type, ...meta].join(', ');
    const open = link('Open', d.url, `Open in a new tab: ${what}`);
    open.target = '_blank';
    open.rel = 'noopener';
    const save = link('Download', `${d.url}&download=1`, `Download: ${what}`);
    save.setAttribute('download', '');
    const act = el('div', 'idoc-act');
    act.append(open, save);
    li.append(text, act);
    return li;
  }

  function render(docs, about) {
    const brand = String((about && about.brand) || '').trim();
    const model = String((about && about.model) || '').trim();
    const { shown, more } = arrange(docs);
    if (!shown.length && !brand && !model) return null;
    const box = el('section', 'idocs');
    box.append(el('h2', '', 'Documents'));
    if (shown.length) {
      const list = el('ul', 'idocs-list');
      list.append(...shown.map(row));
      box.append(list);
      if (more.length) {
        const extra = more.map(row);
        for (const li of extra) li.hidden = true;
        list.append(...extra);
        const b = el('button', 'secondary idocs-more');
        b.type = 'button';
        const label = (open) => {
          b.textContent = open ? 'Hide other languages' : `Show ${more.length} more in other languages`;
          b.setAttribute('aria-expanded', String(open));
        };
        label(false);
        b.addEventListener('click', () => {
          const open = b.getAttribute('aria-expanded') !== 'true';
          for (const li of extra) li.hidden = !open;
          label(open);
        });
        box.append(b);
      }
    }
    if ((brand || model) && !(about && about.done === false) && !shown.some((d) => d.type === 'manual')) {
      const p = el('p', 'idocs-none', 'No manual found. ');
      const a = el('a', 'open', 'Search the web for the manual');
      a.href = searchUrl(brand, model);
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      p.append(a);
      box.append(p);
    }
    return box;
  }

  root.ProductDocs = { render, arrange, searchUrl };
}(typeof window !== 'undefined' ? window : globalThis));
