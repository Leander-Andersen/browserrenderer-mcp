// Product info view: what a product is. Loaded before app.js; app.js opens it.
//   ProductInfo.merge(lines, code)  what the sources said, one field at a time (pure)
//   ProductInfo.create(deps)        the view: open({ code?, brand?, model?, embedded?, from?, category?, fresh?, lookup? }), close()
// With lookup (a scanned or typed code) the view also holds the prices: lookup = { mount(node), line(o), end({ failed, known }),
// unmount() }. The view reads the stream and hands every line on; what the price part shows is up to app.js.
// Everything shown comes from outside: textContent only, and pictures only from the gateway's own media address.
(function (root) {
  'use strict';

  const SHOP_IDS = ['shop:elkjop', 'shop:komplett', 'shop:proshop', 'shop:power'];
  const ORDER = ['icecat', 'openfacts', ...SHOP_IDS, 'kassalapp', 'upcitemdb'];
  const LABELS = { icecat: 'Icecat', openfacts: 'Open Facts', 'shop:elkjop': 'Elkjøp', 'shop:komplett': 'Komplett', 'shop:proshop': 'Proshop', 'shop:power': 'Power', kassalapp: 'Kassalapp', upcitemdb: 'UPCitemdb' };
  const EATEN = new Set(['food', 'beauty', 'petfood']); // no model number and no manual to look for
  const OLD_MS = 5 * 60000; // an answer older than this says when it was checked
  const QUIET_MS = 200; // an answer that comes at once must not blink through placeholders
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

  // How long ago an ISO time was, or '' when it is recent.
  function ago(at, now) {
    const ms = now - Date.parse(at);
    if (!(ms > OLD_MS)) return '';
    const min = Math.floor(ms / 60000);
    if (min < 60) return `${min} min ago`;
    if (min < 2880) return `${Math.floor(min / 60)} h ago`;
    return `${Math.floor(min / 1440)} days ago`;
  }

  // Lines in the order they arrived -> everything the view shows. Order of preference: ORDER.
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
      box.classList.toggle('lookup', !!spec.lookup);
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
      if (spec.lookup) add(id, 'byline', 'pinfo-byline', 'p'); // the facts come after the prices
      else { add(id, 'facts', 'pinfo-facts', 'dl'); add(id, 'act', 'pinfo-act'); }
      top.append(id);
      add(top, 'pics', 'pinfo-pics'); // after the name in the document; to its left on a wide screen
      box.append(top);
      add(box, 'state', 'foot', 'p');
      add(box, 'age', 'pinfo-age', 'p');
      if (spec.lookup) {
        spec.lookup.mount(add(box, 'price', 'pinfo-price'));
        add(box, 'facts', 'pinfo-facts', 'dl');
        add(box, 'act', 'pinfo-act');
      }
      add(box, 'desc', 'pinfo-sec');
      add(box, 'specs', 'pinfo-sec');
      add(box, 'docs', 'pinfo-sec');
      add(box, 'sources', 'pinfo-sec');
      add(box, 'attr', 'pinfo-attr', 'p');
      return parts;
    }

    // Only places that were asked: their lines, and while the answer runs those the plan says are asked next.
    const lineList = () => {
      const got = new Map(cur.lines.map((l) => [l.source, l]));
      if (!cur.done) for (const id of cur.expect) if (!got.has(id)) got.set(id, { source: id, label: LABELS[id] || id, status: cur.failed ? 'error' : 'wait' });
      return [...got.values()].sort((a, b) => rank(a.source) - rank(b.source));
    };
    const kind = () => (cur.plan && cur.plan.kind) || (cur.lines.find((l) => l.source === 'openfacts' && l.status === 'ok') || {}).kind || '';
    const eaten = () => cur.spec.category === 'grocery' || EATEN.has(kind());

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
      const model = eaten() ? '' : (m.mpn && m.mpn.value) || s.model || '';
      const brand = (m.brand && m.brand.value) || s.brand || '';
      const busy = !cur.done && !cur.failed;
      const title = (m.name && m.name.value) || (busy ? 'Looking it up' : [s.brand, s.model].filter(Boolean).join(' ') || deps.format(s.code).text);
      if (cur.parts.name.textContent !== title) cur.parts.name.textContent = title;
      part('from', m.name ? m.name.source : '', (node) => { if (m.name) node.textContent = `Name from ${m.name.source}`; });
      if (s.lookup) {
        const line = [brand, model && `Model ${model}`].filter(Boolean).join(' · ');
        part('byline', line, (node) => { if (line) node.textContent = line; });
      }
      // a code that no shop table shows gets its barcode here
      const bars = s.lookup && s.code && cur.done && !(cur.plan && cur.plan.prices === 'shops' && m.known) ? deps.format(s.code) : null;
      part('facts', [m.brand, m.mpn, m.category, m.codes, busy && !m.known, eaten(), bars], (node) => {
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
        if (bars && root.Barcode) {
          const svg = el('div', 'barcode');
          root.Barcode.render(svg, bars.text, bars.label);
          if (svg.childNodes.length) row('Barcode', svg);
        }
        if (busy && !m.known) node.append(el('div', 'pinfo-ph skelline'), el('div', 'pinfo-ph skelline'));
      });
      // "no shop had it" is only known at the end, and only worth saying where shops sell such things
      const elsewhere = s.lookup && cur.plan && cur.plan.prices !== 'shops';
      const show = !!model && !m.hadShop && cur.done && !elsewhere;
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
          // the ingredients of food are the details: the first list is open unless it is a shop's
          const lead = m.blocks.length === 1 || (eaten() && block === m.blocks[0]);
          if (cur.open.has(block.id) || (lead && !cur.shut.has(block.id))) d.open = true;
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
      // without a brand and a model there is nothing to search the web for a manual with
      const about = eaten() ? { brand: '', model: '' } : { brand: (m.brand && m.brand.value) || cur.spec.brand || '', model: (m.mpn && m.mpn.value) || cur.spec.model || '' };
      // "No manual found" only once every source has answered.
      const show = Boolean(root.ProductDocs) && ((cur.done && !eaten() && (m.known || !cur.spec.code)) || m.docs.length > 0);
      part('docs', [m.docs, about, show, cur.done], (node) => {
        const made = show ? root.ProductDocs.render(m.docs, { ...about, done: cur.done }) : null;
        if (!made) return;
        if (!made.querySelector('h2, h3, h4')) node.append(heading('Documents'));
        node.append(made);
      });
    }

    function renderAge() {
      const times = cur.lines.map((l) => l.at).filter((t) => t && !Number.isNaN(Date.parse(t))).sort((a, b) => Date.parse(a) - Date.parse(b));
      const text = cur.done && times.length ? ago(times[0], Date.now()) : '';
      part('age', text, (node) => {
        if (!text) return;
        const b = button('secondary', 'Refresh', () => open({ ...cur.spec, fresh: true }));
        b.dataset.key = 'refresh';
        b.title = 'Ask the sources again instead of using saved answers';
        node.append(el('span', '', `Checked ${text}`), b);
      });
    }

    function renderSources(m) {
      const lines = lineList();
      const waiting = lines.filter((l) => l.status === 'wait').length;
      let state = '';
      if (cur.failed) state = cur.failed;
      else if (!cur.done) state = waiting ? `Asking: ${lines.length - waiting} of ${lines.length} sources have answered` : 'Asking more sources';
      else if (!(cur.known ?? m.known)) {
        const sure = lines.every((l) => l.status === 'not_found');
        if (!sure) state = 'No source could say what this is. See each source below.';
        else state = cur.spec.code ? 'Nobody knows this code. Check it for a typo.' : 'No source knows this product. Check the code for a typo, or search the shops by name.';
      }
      const lost = cur.done && !cur.failed && !(cur.known ?? m.known) && !!cur.spec.code;
      part('state', [state, cur.failed, lost], (node) => {
        if (!state) return;
        node.append(state);
        if (cur.failed) node.append(' ', button('secondary', 'Try again', () => open(cur.spec)));
        if (lost) { // the last places to look
          const code = cur.spec.code;
          node.append(' ', link(`https://www.gs1.org/services/verified-by-gs1/results?gtin=${g14(code)}`, 'Look it up at GS1'),
            ' · ', link(`https://duckduckgo.com/?q=${encodeURIComponent(code)}`, 'Search the web for the code'));
        }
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
      renderAge();
      renderSources(m);
      part('attr', m.attribution, (node) => { if (m.attribution) node.textContent = `Icecat data: ${m.attribution}`; });
      box.setAttribute('aria-busy', String(!cur.done && !cur.failed));
    }

    function summary() {
      const m = merge(cur.lines, cur.spec.code || '');
      if (!m.known) return cur.spec.code ? 'Nobody knows this code' : 'No source could say what this is';
      const who = cur.lines.filter((l) => l.status === 'ok').map((l) => l.label);
      return `${m.name ? m.name.value : 'Product found'}. Found at ${who.join(', ')}`;
    }

    // The search form stays above the product: start at the product, unless the user has scrolled since.
    function toTop(me) {
      if (me.spec.embedded || me.settled || (me.y !== null && Math.abs(window.scrollY - me.y) > 2)) return;
      box.scrollIntoView();
      me.y = window.scrollY;
    }

    function take(me, o) {
      if (o.done) { me.done = true; if (typeof o.known === 'boolean') me.known = o.known; }
      else if (o.plan && typeof o.plan === 'object') {
        me.plan = o.plan;
        for (const x of Array.isArray(o.plan.ask) ? o.plan.ask : []) {
          const ids = x === 'shops' ? SHOP_IDS : [SHOP_IDS.includes(`shop:${x}`) ? `shop:${x}` : String(x)];
          for (const id of ids) if (!me.expect.includes(id)) me.expect.push(id);
        }
      } else if (o.source) me.lines = [...me.lines.filter((l) => l.source !== o.source), o];
      else return;
      if (me.spec.lookup) me.spec.lookup.line(o);
    }

    async function load(me) {
      const s = me.spec;
      const params = {};
      if (s.code) params.code = s.code;
      if (s.brand && BRAND_OK.test(s.brand)) params.brand = s.brand;
      if (s.model && MODEL_OK.test(s.model)) params.model = s.model;
      if (s.embedded) params.sites = ''; // the shops were just asked
      if (s.from) params.from = s.from;
      if (s.category) params.category = s.category;
      if (s.fresh) params.fresh = '1';
      s.fresh = false; // Refresh asks again once, not on every later rerun
      try {
        const res = await deps.fetch(params, me.ctl.signal);
        if (!res.ok) {
          const body = await res.json().catch(() => ({}));
          throw new Error(typeof body.error === 'string' ? body.error : 'The lookup failed.');
        }
        await deps.read(res, (o) => {
          if (cur !== me) return;
          take(me, o);
          render();
          if (merge(me.lines, s.code || '').name) { toTop(me); me.settled = true; }
        });
        if (cur !== me) return;
        if (!me.done) me.failed = 'The answer was cut off.';
      } catch (e) {
        if (cur !== me || me.ctl.signal.aborted) return;
        me.failed = e && e.message ? e.message : 'The lookup failed.';
      }
      box.classList.remove('quiet');
      render();
      toTop(me);
      deps.say(me.failed || summary());
      if (s.lookup) s.lookup.end({ failed: !!me.failed, known: me.known ?? merge(me.lines, s.code || '').known });
    }

    function open(spec) {
      close();
      // what the server asks first; the plan lines add the rest
      const expect = spec.category === 'grocery' ? ['openfacts'] : ['icecat'];
      if (spec.code && !spec.from && !spec.category) expect.push('openfacts');
      cur = { spec, expect, plan: null, known: undefined, lines: [], done: false, failed: '', y: null, settled: false, ctl: new AbortController(), sigs: {}, bad: new Set(), pic: '', open: new Set(), shut: new Set() };
      box.classList.add('quiet');
      const me = cur;
      setTimeout(() => { if (cur === me) box.classList.remove('quiet'); }, QUIET_MS);
      cur.parts = frame(spec);
      render();
      // the search form and the filter panels stay above: start at the details
      if (!spec.embedded) { toTop(cur); cur.parts.name.focus({ preventScroll: true }); }
      deps.say('Looking up the product');
      load(cur);
    }
    function close() {
      if (cur) cur.ctl.abort();
      if (cur && cur.spec.lookup) cur.spec.lookup.unmount(); // before the box is emptied: the price part may be borrowed
      cur = null;
      box.hidden = true;
      box.replaceChildren();
    }

    return { open, close, render, isOpen: () => !!cur, embedded: () => !!(cur && cur.spec.embedded), lookup: () => !!(cur && cur.spec.lookup) };
  }

  root.ProductInfo = { create, merge, stateText, searchText, ago, BRAND_OK, MODEL_OK };
}(typeof window !== 'undefined' ? window : globalThis));
