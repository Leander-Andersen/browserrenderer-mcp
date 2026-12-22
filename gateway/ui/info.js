// Product info view ("What is this?"). Loaded before app.js; app.js opens it.
//   ProductInfo.merge(lines, code)  what the sources said, one field at a time (pure)
//   ProductInfo.create(deps)        the view: open({ code?, brand?, model?, embedded? }), close()
// Everything shown comes from outside: textContent only, and pictures only from the gateway's own media address.
(function (root) {
  'use strict';

  const ORDER = ['icecat', 'shop:elkjop', 'shop:komplett', 'shop:proshop', 'shop:power'];
  const LABELS = { icecat: 'Icecat', 'shop:elkjop': 'Elkjøp', 'shop:komplett': 'Komplett', 'shop:proshop': 'Proshop', 'shop:power': 'Power' };
  const isShop = (id) => id.startsWith('shop:');
  const rank = (id) => { const i = ORDER.indexOf(id); return i < 0 ? ORDER.length : i; };
  const g14 = (c) => String(c).replace(/\D/g, '').padStart(14, '0');
  const BRAND_OK = /^[\p{L}\p{N}][\p{L}\p{N} .&+'\u2019_-]{0,79}$/u; // what the server accepts
  const MODEL_OK = /^[\p{L}\p{N}][\p{L}\p{N} ._/+()#-]{0,79}$/u;

  // One source's state in plain words.
  function stateText(line) {
    const shop = isShop(line.source);
    switch (line.status) {
      case 'wait': return 'searching';
      case 'ok': return 'found';
      case 'not_found': return shop ? 'not found' : 'does not know this product';
      case 'restricted': return 'not in the free plan for this brand';
      case 'off': return 'turned off';
      case 'setup': return 'not set up';
      case 'limit': return 'limit reached, try again later';
      case 'blocked': return line.retry_in_s ? `paused (bot check), retry in ${Math.max(1, Math.ceil(line.retry_in_s / 60))} min` : 'blocked by the shop (bot check)';
      case 'timeout': return 'did not answer in time';
      default: return 'could not be reached';
    }
  }

  // Lines in the order they arrived -> everything the view shows. Order of preference: Icecat, the shops, then the fallbacks.
  function merge(lines, code) {
    const ok = lines.filter((l) => l.status === 'ok' && l.info).map((l, i) => ({ l, i }))
      .sort((a, b) => rank(a.l.source) - rank(b.l.source) || a.i - b.i).map((x) => x.l);
    const first = (key) => { const l = ok.find((x) => x.info[key]); return l ? { value: l.info[key], source: l.label } : null; };
    const codes = [];
    const addCode = (c, label) => {
      if (!c) return;
      let e = codes.find((x) => g14(x.code) === g14(c));
      if (!e) { e = { code: String(c), sources: [] }; codes.push(e); }
      if (label && !e.sources.includes(label)) e.sources.push(label);
    };
    addCode(code, '');
    const images = [];
    const blocks = [];
    const docs = [];
    const links = [];
    for (const l of ok) {
      const i = l.info;
      for (const c of i.gtins || []) addCode(c, l.label);
      for (const url of i.images || []) if (!images.some((x) => x.url === url)) images.push({ url, label: l.label });
      const count = (i.specGroups || []).reduce((n, g) => n + g.rows.length, 0);
      if (count) blocks.push({ id: l.source, label: l.label, groups: i.specGroups, count });
      for (const d of i.docs || []) docs.push({ ...d, source: l.label });
      if (i.link) links.push({ label: l.label, url: i.link });
    }
    const ice = ok.find((l) => l.source === 'icecat');
    return {
      known: ok.length > 0, hadShop: ok.some((l) => isShop(l.source)),
      name: first('name'), brand: first('brand'), mpn: first('mpn'), category: first('category'), description: first('description'),
      codes, images, blocks, docs, links, attribution: ice ? ice.info.attribution || '' : '',
    };
  }

  // What to type into the search box to find this model in the shops.
  function searchText(brand, model) {
    return brand && !model.toLowerCase().includes(brand.toLowerCase()) ? `${brand} ${model}` : model;
  }

  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  };
  const button = (cls, text, onClick) => {
    const b = el('button', cls, text);
    b.type = 'button';
    b.addEventListener('click', onClick);
    return b;
  };
  const link = (url, text) => {
    let href = '';
    try { const x = new URL(url); if (x.protocol === 'https:') href = x.href; } catch { /* no link */ }
    if (!href) return null;
    const a = el('a', 'open', text);
    a.href = href; a.target = '_blank'; a.rel = 'noopener noreferrer';
    return a;
  };
  const heading = (text, from) => {
    const h = el('h3', 'pinfo-h', text);
    if (from) h.append(' ', el('span', 'pinfo-from', `from ${from}`));
    return h;
  };

  // deps: { root, fetch(params, signal), read(res, handle), say(text), copy(text, what), format(code) -> { text, label }, search(text), back() }
  function create(deps) {
    const box = deps.root;
    let cur = null; // the open product

    // A part of the view is only rebuilt when what it shows changed, so focus and open blocks stay.
    function part(name, data, build) {
      const sig = JSON.stringify(data);
      if (cur.sigs[name] === sig) return;
      cur.sigs[name] = sig;
      const node = cur.parts[name];
      const had = node.contains(document.activeElement) ? document.activeElement.dataset.key : undefined;
      node.replaceChildren();
      build(node);
      node.hidden = !node.childNodes.length;
      if (had !== undefined) { const again = [...node.querySelectorAll('[data-key]')].find((x) => x.dataset.key === had); if (again) again.focus({ preventScroll: true }); }
    }

    function frame(spec) {
      box.replaceChildren();
      box.hidden = false;
      box.classList.toggle('embedded', !!spec.embedded);
      const parts = {};
      const add = (parent, name, cls, tag = 'div') => { parts[name] = el(tag, cls); parent.append(parts[name]); return parts[name]; };
      if (!spec.embedded) {
        const bar = el('div', 'backbar');
        const b = button('link-btn', '← Back ', () => deps.back());
        b.title = 'Back to where you were (Esc or Backspace)';
        b.append(el('kbd', '', 'Esc'));
        bar.append(b);
        box.append(bar);
      } else box.append(el('p', 'pinfo-noshop', `No shop had the code ${spec.code}. This is what other sources know about it.`));
      const top = el('div', 'pinfo-top');
      const id = el('div', 'pinfo-id');
      const h = el('h2', 'pinfo-name');
      h.id = 'pinfo-h'; h.tabIndex = -1;
      id.append(h);
      parts.name = h;
      add(id, 'from', 'pinfo-from', 'p');
      add(id, 'facts', 'pinfo-facts', 'dl');
      add(id, 'act', 'pinfo-act');
      top.append(id);
      add(top, 'pics', 'pinfo-pics'); // after the name in the document; to its left on a wide screen
      box.append(top);
      add(box, 'state', 'foot', 'p');
      add(box, 'desc', 'pinfo-sec');
      add(box, 'specs', 'pinfo-sec');
      add(box, 'docs', 'pinfo-sec');
      add(box, 'sources', 'pinfo-sec');
      add(box, 'attr', 'pinfo-attr', 'p');
      return parts;
    }

    const lineList = () => {
      const got = new Map(cur.lines.map((l) => [l.source, l]));
      for (const id of cur.expect) if (!got.has(id)) got.set(id, { source: id, label: LABELS[id], status: cur.done ? 'error' : 'wait' });
      return [...got.values()].sort((a, b) => rank(a.source) - rank(b.source));
    };

    function renderPics(m) {
      const imgs = m.images.filter((x) => x.url.startsWith('/ui/api/media?') && !cur.bad.has(x.url));
      if (!imgs.some((x) => x.url === cur.pic)) cur.pic = imgs.length ? imgs[0].url : '';
      const waiting = !m.known && !cur.done && !cur.failed;
      part('pics', [imgs, cur.pic, waiting], (node) => {
        if (waiting) { node.append(el('div', 'pinfo-ph skelbox')); return; }
        if (!imgs.length) return;
        const alt = (m.name && m.name.value) || 'Product';
        const img = (x, cls, text) => {
          const i = el('img', cls);
          i.src = x.url; i.alt = text; i.decoding = 'async';
          i.addEventListener('error', () => { if (cur && !cur.bad.has(x.url)) { cur.bad.add(x.url); render(); } });
          return i;
        };
        const at = imgs.findIndex((x) => x.url === cur.pic);
        const fig = el('figure', 'pinfo-fig');
        fig.append(img(imgs[at], 'pinfo-big', `${alt}, picture ${at + 1} of ${imgs.length}`), el('figcaption', 'pinfo-from', `Picture from ${imgs[at].label}`));
        node.append(fig);
        if (imgs.length < 2) return;
        const row = el('div', 'pinfo-thumbs');
        imgs.forEach((x, n) => {
          const b = button('pinfo-thumb', '', () => { cur.pic = x.url; render(); });
          b.dataset.key = x.url;
          b.setAttribute('aria-label', `Show picture ${n + 1} of ${imgs.length}`);
          b.setAttribute('aria-pressed', String(x.url === cur.pic));
          b.append(img(x, '', ''));
          row.append(b);
        });
        node.append(row);
      });
    }

    function renderIdentity(m) {
      const s = cur.spec;
      const model = (m.mpn && m.mpn.value) || s.model || '';
      const brand = (m.brand && m.brand.value) || s.brand || '';
      const busy = !cur.done && !cur.failed;
      const title = (m.name && m.name.value) || (busy ? 'Looking it up' : [s.brand, s.model].filter(Boolean).join(' ') || deps.format(s.code).text);
      if (cur.parts.name.textContent !== title) cur.parts.name.textContent = title;
      part('from', m.name ? m.name.source : '', (node) => { if (m.name) node.textContent = `Name from ${m.name.source}`; });
      part('facts', [m.brand, m.mpn, m.category, m.codes, busy && !m.known], (node) => {
        const row = (name, ...kids) => { const dt = el('dt', 'cap', name); const dd = el('dd'); dd.append(...kids); node.append(dt, dd); };
        const from = (t) => el('span', 'pinfo-from', t);
        const copy = (text, what, key) => {
          const b = button('copy', 'Copy', () => deps.copy(text, what));
          b.dataset.key = key;
          b.setAttribute('aria-label', `Copy ${what}`);
          return b;
        };
        if (m.brand || s.brand) row('Brand', el('span', 'pinfo-val', brand), from(m.brand ? m.brand.source : ''));
        if (model) row('Model', el('span', 'pinfo-val mono', model), copy(model, `model ${model}`, 'model'), from(m.mpn ? m.mpn.source : ''));
        if (m.category) row('Category', el('span', 'pinfo-val', m.category.value), from(m.category.source));
        if (m.codes.length) {
          const ul = el('ul', 'pinfo-codes');
          for (const c of m.codes) {
            const f = deps.format(c.code);
            const li = el('li');
            li.append(el('span', 'pinfo-val mono', f.text), from(f.label), copy(f.text, `${f.label} ${f.text}`, `code:${f.text}`), from(c.sources.join(', ')));
            ul.append(li);
          }
          row(m.codes.length > 1 ? 'Codes' : 'Code', ul);
        }
        if (busy && !m.known) node.append(el('div', 'pinfo-ph skelline'), el('div', 'pinfo-ph skelline'));
      });
      // "no shop had it" is only known once every shop has answered
      const shopsIn = cur.done || lineList().every((l) => !isShop(l.source) || l.status !== 'wait');
      const show = !!model && !m.hadShop && shopsIn;
      part('act', [show, brand, model], (node) => {
        if (!show) return;
        const b = button('secondary', `Search shops for ${model}`, () => deps.search(searchText(brand, model)));
        b.dataset.key = 'search';
        node.append(b);
      });
    }

    function renderDescription(m) {
      part('desc', m.description, (node) => {
        if (!m.description) return;
        node.append(heading('Description', m.description.source), el('p', 'pinfo-desc', m.description.value));
      });
    }

    function renderSpecs(m) {
      part('specs', m.blocks, (node) => {
        if (!m.blocks.length) return;
        node.append(heading('Specifications'));
        const tables = (block) => block.groups.map((g) => {
          const t = el('table', 'pinfo-table');
          // a shop's one unnamed list needs no second title under "<shop> specifications"
          t.append(el('caption', block.id !== 'icecat' && block.groups.length === 1 ? 'vh' : '', g.name || 'Specifications'));
          const body = el('tbody');
          for (const [name, value] of g.rows) {
            const tr = el('tr');
            const th = el('th', '', name);
            th.scope = 'row';
            tr.append(th, el('td', '', value));
            body.append(tr);
          }
          t.append(body);
          return t;
        });
        // Icecat's groups stay in view; each shop keeps its own list, folded, never mixed with another.
        for (const block of m.blocks) {
          if (block.id === 'icecat') {
            const d = el('div', 'pinfo-block');
            d.append(el('p', 'pinfo-from', 'From Icecat'), ...tables(block));
            node.append(d);
            continue;
          }
          const d = el('details', 'catpanel pinfo-block');
          if (cur.open.has(block.id) || (m.blocks.length === 1 && !cur.shut.has(block.id))) d.open = true;
          const sum = el('summary', '', `${block.label} specifications (${block.count})`);
          sum.dataset.key = block.id;
          sum.addEventListener('click', () => {
            if (d.open) { cur.open.delete(block.id); cur.shut.add(block.id); } else { cur.open.add(block.id); cur.shut.delete(block.id); }
          });
          d.append(sum, ...tables(block));
          node.append(d);
        }
      });
    }

    function renderDocs(m) {
      const about = { brand: (m.brand && m.brand.value) || cur.spec.brand || '', model: (m.mpn && m.mpn.value) || cur.spec.model || '' };
      // "No manual found" only once every source has answered.
      const food = cur.lines.some((l) => l.source === 'openfoodfacts' && l.status === 'ok'); // food has no manual to look for
      const show = Boolean(root.ProductDocs) && ((cur.done && !food) || m.docs.length > 0);
      part('docs', [m.docs, about, show, cur.done], (node) => {
        const made = show ? root.ProductDocs.render(m.docs, { ...about, done: cur.done }) : null;
        if (!made) return;
        if (!made.querySelector('h2, h3, h4')) node.append(heading('Documents'));
        node.append(made);
      });
    }

    function renderSources(m) {
      const lines = lineList();
      const waiting = lines.filter((l) => l.status === 'wait').length;
      let state = '';
      if (cur.failed) state = cur.failed;
      else if (!cur.done) state = waiting ? `Asking: ${lines.length - waiting} of ${lines.length} sources have answered` : 'Asking more sources';
      else if (!m.known) {
        const sure = lines.every((l) => l.status === 'not_found');
        state = sure ? 'No source knows this product. Check the code for a typo, or search the shops by name.' : 'No source could say what this is. See each source below.';
      }
      part('state', [state, cur.failed], (node) => {
        if (!state) return;
        node.append(state);
        if (cur.failed) node.append(' ', button('secondary', 'Try again', () => open(cur.spec)));
      });
      part('sources', [lines.map((l) => [l.source, l.status, l.retry_in_s]), m.links], (node) => {
        if (!lines.length) return;
        const ul = el('ul', 'pinfo-sources');
        for (const l of lines) {
          const li = el('li');
          li.dataset.source = l.source;
          li.dataset.state = l.status;
          li.append(`${l.label}: ${stateText(l)}`);
          const at = m.links.find((x) => x.label === l.label);
          const a = at && link(at.url, `Open at ${l.label}`);
          if (a) { a.dataset.key = l.source; li.append(' ', a); }
          ul.append(li);
        }
        node.append(heading('Sources'), ul);
      });
    }

    function render() {
      if (!cur) return;
      const m = merge(cur.lines, cur.spec.code || '');
      renderPics(m);
      renderIdentity(m);
      renderDescription(m);
      renderSpecs(m);
      renderDocs(m);
      renderSources(m);
      part('attr', m.attribution, (node) => { if (m.attribution) node.textContent = `Icecat data: ${m.attribution}`; });
      box.setAttribute('aria-busy', String(!cur.done && !cur.failed));
    }

    function summary() {
      const m = merge(cur.lines, cur.spec.code || '');
      if (!m.known) return 'No source could say what this is';
      const who = cur.lines.filter((l) => l.status === 'ok').map((l) => l.label);
      return `${m.name ? m.name.value : 'Product found'}. Found at ${who.join(', ')}`;
    }

    async function load(me) {
      const s = me.spec;
      const params = {};
      if (s.code) params.code = s.code;
      if (s.brand && BRAND_OK.test(s.brand)) params.brand = s.brand;
      if (s.model && MODEL_OK.test(s.model)) params.model = s.model;
      if (s.embedded) params.sites = ''; // the shops were just asked
      try {
        const res = await deps.fetch(params, me.ctl.signal);
        if (!res.ok) {
          const body = await res.json().catch(() => ({}));
          throw new Error(typeof body.error === 'string' ? body.error : 'The lookup failed.');
        }
        await deps.read(res, (o) => {
          if (cur !== me) return;
          if (o.done) me.done = true;
          else if (o.source) me.lines = [...me.lines.filter((l) => l.source !== o.source), o];
          render();
        });
        if (cur !== me) return;
        if (!me.done) me.failed = 'The answer was cut off.';
      } catch (e) {
        if (cur !== me || me.ctl.signal.aborted) return;
        me.failed = e && e.message ? e.message : 'The lookup failed.';
      }
      render();
      deps.say(me.failed || summary());
    }

    function open(spec) {
      close();
      const expect = spec.code && !spec.embedded ? ORDER : ['icecat'];
      cur = { spec, expect, lines: [], done: false, failed: '', ctl: new AbortController(), sigs: {}, bad: new Set(), pic: '', open: new Set(), shut: new Set() };
      cur.parts = frame(spec);
      render();
      // the search form and the filter panels stay above: start at the details
      if (!spec.embedded) { box.scrollIntoView(); cur.parts.name.focus({ preventScroll: true }); }
      deps.say('Looking up the product');
      load(cur);
    }
    function close() {
      if (cur) cur.ctl.abort();
      cur = null;
      box.hidden = true;
      box.replaceChildren();
    }

    return { open, close, isOpen: () => !!cur, embedded: () => !!(cur && cur.spec.embedded) };
  }

  root.ProductInfo = { create, merge, stateText, searchText, BRAND_OK, MODEL_OK };
}(typeof window !== 'undefined' ? window : globalThis));
