// Lookup page: what a product is and what it costs. All shop data is untrusted: it is only ever put into the page with
// textContent / createElement, never as HTML.
(() => {
  'use strict';

  const SHOPS = [
    { id: 'elkjop', name: 'Elkjøp', host: ['elkjop.no', 'www.elkjop.no'] },
    { id: 'komplett', name: 'Komplett', host: ['komplett.no', 'www.komplett.no'] },
    { id: 'proshop', name: 'Proshop', host: ['proshop.no', 'www.proshop.no'] },
    { id: 'power', name: 'Power', host: ['power.no', 'www.power.no'] },
  ];
  const SHOP_NAME = { all: 'All shops', ...Object.fromEntries(SHOPS.map((s) => [s.id, s.name])) };
  const SHOP_IDS = SHOPS.map((s) => s.id);
  const PAGE = 10; // candidates asked of each shop per page
  const PAGE_OUT = 20; // outlet-only: Proshop's demo cards are few among its own order, so a wider window
  const CTYPES = ['auto', 'ean13', 'upca', 'gtin14'];
  const CTYPE_LABEL = { auto: 'Auto', ean13: 'EAN-13', upca: 'UPC-A', gtin14: 'GTIN-14' };
  // A shop the server has paused after its bot check: "paused (bot check), retry in 10 min".
  const pausedText = (s) => `Paused (bot check), retry in ${Math.max(1, Math.ceil(s / 60))} min`;
  const STATUS_TEXT = { checking: 'Checking by model number…', not_found: 'Not found', no_outlet: 'No outlet items', fast_only: 'Needs Fast Elkjøp', blocked: 'Blocked by the shop', timeout: 'Timed out', error: 'Error' };
  const RECENT_MAX = 10;
  const SORT_LABEL = { best: 'Best match', price_asc: 'Price low→high', price_desc: 'Price high→low', disc_pct: 'Discount %', disc_kr: 'Discount kr', value: 'Value' };
  const SORT_IDS = Object.keys(SORT_LABEL);
  const BRAND_TOP = 12; // brands listed before "Show all"
  const BRAND_MAX = 10; // brands per search (the server's limit)
  const BRAND_OK = /^[\p{L}\p{N}][\p{L}\p{N} .&+'\u2019_-]*$/u; // what the server accepts as a brand name
  const brandOk = (n) => typeof n === 'string' && n.length <= 40 && BRAND_OK.test(n);

  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  };

  // ---- storage (may be unavailable) ----
  const store = {
    get(k) { try { return localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch { /* ignore */ } },
  };
  const loadRecent = () => {
    try {
      const a = JSON.parse(store.get('recent') || '[]');
      return Array.isArray(a) ? a.filter((s) => typeof s === 'string').slice(0, RECENT_MAX) : [];
    } catch { return []; }
  };

  // ---- codes ----
  function gs1Valid(d) {
    let sum = 0;
    for (let i = d.length - 2, w = 3; i >= 0; i--, w = 4 - w) sum += Number(d[i]) * w;
    return (10 - (sum % 10)) % 10 === Number(d[d.length - 1]);
  }
  const isCode = (d) => /^\d+$/.test(d) && [8, 12, 13, 14].includes(d.length) && gs1Valid(d);

  // How a code is shown and copied: { text, label, note }.
  function formatCode(digits, type) {
    const g14 = digits.padStart(14, '0');
    const ean13 = g14[0] === '0' ? g14.slice(1) : null;
    if (type === 'gtin14') return { text: g14, label: 'GTIN-14', note: '' };
    if (type === 'ean13') {
      return ean13 ? { text: ean13, label: 'EAN-13', note: '' } : { text: g14, label: 'GTIN-14', note: 'Does not fit EAN-13, shown as GTIN-14.' };
    }
    if (type === 'upca') {
      if (ean13 && ean13[0] === '0') return { text: ean13.slice(1), label: 'UPC-A', note: '' };
      return ean13 ? { text: ean13, label: 'EAN-13', note: 'Does not fit UPC-A, shown as EAN-13.' } : { text: g14, label: 'GTIN-14', note: 'Does not fit UPC-A, shown as GTIN-14.' };
    }
    const label = { 8: 'EAN-8', 12: 'UPC-A', 13: 'EAN-13', 14: 'GTIN-14' }[digits.length] || 'Code';
    return { text: digits, label, note: '' };
  }

  function expandUpcE(d) {
    const n = d[0]; const s = d.slice(1, 7); const chk = d[7]; const last = s[5];
    let body;
    if ('012'.includes(last)) body = `${s[0]}${s[1]}${last}0000${s[2]}${s[3]}${s[4]}`;
    else if (last === '3') body = `${s[0]}${s[1]}${s[2]}00000${s[3]}${s[4]}`;
    else if (last === '4') body = `${s[0]}${s[1]}${s[2]}${s[3]}00000${s[4]}`;
    else body = `${s.slice(0, 5)}0000${last}`;
    return `${n}${body}${chk}`;
  }

  // What the user typed -> { kind: code|article|url|text|error, ... }
  function detect(raw) {
    const t = raw.trim();
    if (!t) return { kind: 'empty' };
    if (/^https?:\/\//i.test(t)) {
      let u;
      try { u = new URL(t); } catch { return { kind: 'error', message: 'That is not a valid URL.' }; }
      const shop = SHOPS.find((s) => s.host.includes(u.hostname.toLowerCase()));
      if (!shop || u.protocol !== 'https:') return { kind: 'error', message: 'Only https links to Elkjøp, Komplett, Proshop or Power are supported.' };
      return { kind: 'url', site: shop.id, url: t };
    }
    const digits = t.replace(/[ -]/g, '');
    if (/^\d+$/.test(digits)) {
      if (isCode(digits)) return { kind: 'code', digits };
      if (/^\d{4,10}$/.test(digits)) return { kind: 'article', id: digits };
      if ([12, 13, 14].includes(digits.length)) return { kind: 'error', message: 'Not a valid product code: the check digit does not match. Check for a typo.' };
    }
    return { kind: 'text', query: t };
  }

  // ---- formatting ----
  function money(n) {
    if (typeof n !== 'number' || !Number.isFinite(n)) return '';
    const fixed = Math.abs(n).toFixed(Number.isInteger(n) ? 0 : 2);
    const [i, f] = fixed.split('.');
    return `${n < 0 ? '-' : ''}${i.replace(/\B(?=(\d{3})+(?!\d))/g, ' ')}${f ? `,${f}` : ''} kr`;
  }
  const safeUrl = (u) => {
    if (typeof u !== 'string') return '';
    try { const x = new URL(u); return x.protocol === 'https:' ? x.href : ''; } catch { return ''; }
  };

  // ---- state ----
  const S = {
    shop: store.get('shopsel') && SHOP_NAME[store.get('shopsel')] ? store.get('shopsel') : 'all',
    ctype: CTYPES.includes(store.get('ctype')) ? store.get('ctype') : 'auto',
    pj: store.get('pj') === '1',
    fast: store.get('fast') !== '0', // the user's wish (on unless they turned it off); only sent when the server allows it (fastOk)
    out: store.get('out') === '1', // outlet only (the user's wish)
    qout: false, pageSize: PAGE, // outlet only / window of the running search
    ocopies: [], ostate: new Map(), octl: null, ofrom: null, ocur: -1, orow: null, // the outlet panel
    fastOk: false,
    infoOk: false, // the server has product details (/ui/api/info)
    groceryOk: false, // ... and the grocery search
    in: 'auto', // automatic identification for codes, electronics for words
    gheld: null, // the grocery list while a product from it is open: { q, y, i }
    sel: new Set(), // checked leaf categories (unified ids)
    cats: new Map(), // unified id -> English name (all leaves the server offers)
    groups: [], // [{ id, name, items: [{ id, name }] }]
    qcat: [], // the categories of the running text search
    bsel: [], // checked brands (names as the server writes them)
    qbrand: [], // the brands of the running text search
    pool: new Map(), // lower case name -> { name, n }: the brands offered for the current query and categories
    bctx: '', bfac: new Map(), bload: new Map(), // pool context; shop -> brand facet of the shop; shop -> brands of the loaded items
    ball: false, bfilter: '', btimer: 0, bretry: false, // Show all, the filter box, the pending re-search, the "nothing found" retry
    treeCur: null, // the tree item that has the roving tabindex
    recent: loadRecent(),
    digits: '', // canonical code of the current results
    rows: new Map(), // site -> { li, result }
    pjRow: null,
    done: false,
    ctl: null,
    histIdx: -1,
    list: null, // the list element keyboard navigation currently uses
    cur: -1,
    navigated: false, // the user moved the cursor in the list themselves
    // text search over one or all shops
    q: '', sites: [], merger: null, shopState: new Map(), candLi: new Map(), offset: 0, loading: false,
    // sort, value score and the way back from a product to the list that was open
    sort: SORT_IDS.includes(store.get('sort')) ? store.get('sort') : 'best', // the user's wish; 'value' only counts while it is available
    qsort: '', // the price sort the running search asked the shops for ('' = their own order)
    vm: { ok: false, why: '' }, analysed: new Map(), openV: new Set(),
    grp: store.get('grp') !== '0', serSel: new Map(), serOpen: new Set(), // sizes of one series folded into a row: the chosen size and the open series, by series key
    lq: null, // the running list search: { q, shop, cat, sort, pj, fast } (what the URL holds)
    saved: null, // the list kept in memory while a product is open: { id, y }
    under: null, // what was open before the product details: { url, y, focus, shown, note }; it is only hidden
    pctl: null, // abort controller of the open product
    chk: new Map(), chkPaused: new Map(), chkQ: [], chkAuto: new Set(), chkJobs: new Set(), dispRows: [], chkCtl: null, // "Check other shops": per row id { sites: Map(site -> state) }, the queue of jobs, the running flag, its abort controller
  };

  const sortGroup = $('sort');
  const sortBtns = [...sortGroup.querySelectorAll('button[data-sort]')];
  const q = $('q'); const shopSel = $('shop'); const ctypeSel = $('ctype'); const pjBox = $('pj'); const fastBox = $('fast'); const outBox = $('out');
  shopSel.value = S.shop; ctypeSel.value = S.ctype; pjBox.checked = S.pj; fastBox.checked = S.fast; outBox.checked = S.out;

  // ---- announcements ----
  let liveTimer = 0;
  function say(text) {
    const live = $('live');
    live.textContent = '';
    clearTimeout(liveTimer);
    liveTimer = setTimeout(() => { live.textContent = text; }, 30);
  }
  function note(text, bad) {
    const n = $('note');
    n.hidden = !text;
    n.textContent = text || '';
    n.className = bad ? 'note bad' : 'note';
    if (text) say(text);
  }

  // ---- recent searches ----
  function renderRecent() {
    const ul = $('recent-list');
    ul.replaceChildren();
    for (const s of S.recent) {
      const li = el('li');
      const b = el('button', '', s);
      b.type = 'button';
      b.title = s;
      b.addEventListener('click', () => { q.value = s; search(); });
      li.append(b);
      ul.append(li);
    }
    renderHistBtn();
    $('recent').hidden = S.recent.length === 0 || !$('results').hidden || !$('cands').hidden || !$('pinfo').hidden || !$('groc').hidden;
  }
  function remember(text) {
    S.recent = [text, ...S.recent.filter((s) => s !== text)].slice(0, RECENT_MAX);
    store.set('recent', JSON.stringify(S.recent));
    renderHistBtn();
  }

  // ---- list navigation (roving tabindex) ----
  const items = () => (S.list ? [...S.list.children] : []);
  function setCur(i, focus) {
    const its = items();
    if (!its.length) return;
    S.cur = Math.max(0, Math.min(its.length - 1, i));
    its.forEach((li, k) => { li.tabIndex = k === S.cur ? 0 : -1; if (k === S.cur) li.setAttribute('aria-current', 'true'); else li.removeAttribute('aria-current'); });
    if (focus) { S.navigated = true; its[S.cur].focus(); }
  }
  function useList(ul, focus) {
    S.list = ul;
    setCur(0, focus);
  }
  const curItem = () => items()[S.cur] || null;

  // ---- views ----
  // The open product (compare view) goes; the list behind it is not touched.
  function clearProduct() {
    if (S.pctl) S.pctl.abort();
    S.pctl = null; S.pused = null; S.pids = null; S.rows = new Map(); S.pjRow = null; S.done = false; S.digits = '';
    if (info.embedded() || info.lookup()) info.close();
    $('details').hidden = false;
    $('results').hidden = true; $('rows').replaceChildren(); $('prod-foot').textContent = ''; $('prod-recheck').hidden = true; S.pcheck = null;
  }
  // Everything goes: product, list, and the list kept in memory.
  function resetView() {
    if (S.ctl) S.ctl.abort();
    S.ctl = null; S.list = null; S.cur = -1; S.navigated = false;
    S.merger = null; S.shopState = new Map(); S.candLi = new Map(); S.loading = false; S.offset = 0; S.sites = [];
    resetChecks();
    S.saved = null; S.lq = null; S.qsort = ''; S.openV.clear(); S.serSel.clear(); S.serOpen.clear(); S.analysed = new Map(); S.qout = false; S.pageSize = PAGE;
    closeOutlet(false);
    info.close(); S.under = null;
    clearProduct();
    groceries.reset(); S.gheld = null;
    $('cands').hidden = true;
    $('cands-list').replaceChildren(); $('cands-status').replaceChildren();
    $('cands-foot').textContent = ''; $('sort-hint').hidden = true; $('brand-line').hidden = true;
    note('');
    renderRecent();
  }

  // One table row = one <li> holding five cells: shop, price, before/discount, stock, link.
  const cell = (cls, label, text) => {
    const c = el('span', `c ${cls}`, text);
    c.dataset.label = label;
    return c;
  };
  const shopName = (site) => SHOP_NAME[site] || 'Prisjakt';
  // The shop's name on its brand colour (never colour alone: the name is always there).
  const shopCell = (site) => {
    const c = cell('c-shop', 'Shop');
    c.append(el('span', `chip-name s-${SHOP_IDS.includes(site) ? site : 'other'}`, shopName(site)));
    return c;
  };

  function skeletonRow(site) {
    const li = el('li');
    li.dataset.site = site;
    li.dataset.state = 'loading';
    li.tabIndex = -1;
    const row = el('div', 'row');
    const st = cell('c-status', 'Status');
    st.append(el('span', 'skel'), el('span', 'status-text', 'Loading'));
    row.append(shopCell(site), st);
    li.append(row);
    li.setAttribute('aria-label', `${shopName(site)}: waiting`);
    li.setAttribute('aria-busy', 'true');
    return li;
  }

  function stockInfo(p) {
    const t = typeof p.stock === 'string' ? p.stock : '';
    const low = /\b(low|few|limited|begrenset|få)\b/i.test(t);
    if (p.inStock === true) return { cls: low ? 'low' : 'in', text: t || 'In stock', say: low ? 'low stock' : 'in stock' };
    if (p.inStock === false) return { cls: 'out', text: t || 'Out of stock', say: 'out of stock' };
    return { cls: 'unk', text: t || 'Stock unknown', say: 'stock unknown' };
  }

  function linkCell(href, name) {
    const c = cell('c-link', 'Link');
    if (href) {
      const a = el('a', 'open', 'Open');
      a.href = href; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.tabIndex = -1;
      a.setAttribute('aria-label', `Open ${name} page`);
      c.append(a);
    } else c.append(el('span', 'none', '—'));
    return c;
  }
  function statusRow(site, text, href = '') {
    const row = el('div', 'row');
    const st = cell('c-status', 'Status');
    st.append(el('span', 'status-text', text));
    row.append(shopCell(site), st, linkCell(href, shopName(site)));
    return row;
  }

  // The visible twin of the c key: a Copy button in the row's link cell.
  function addCopyPrice(row, price, name) {
    const c = row.querySelector('.c-link');
    if (!c || typeof price !== 'number') return;
    const b = el('button', 'copy copy-price', 'Copy');
    b.type = 'button'; b.tabIndex = -1;
    b.title = `Copy the price (c)`;
    b.setAttribute('aria-label', `Copy ${name} price ${money(price)} (c)`);
    c.append(b);
  }

  function fillRow(li, site, r) {
    li.removeAttribute('aria-busy');
    li.dataset.state = r.status;
    let label = `${SHOP_NAME[site]}: `;
    let row;
    if (r.status === 'ok' && r.product) {
      const p = r.product;
      row = el('div', 'row');
      row.append(shopCell(site));
      const price = cell('c-price', 'Price');
      const was = cell('c-was', 'Before');
      if (typeof p.price === 'number') {
        price.append(el('span', 'now', money(p.price)));
        if (typeof p.before === 'number' && p.before > p.price) {
          was.append(el('span', 'was', money(p.before)));
          const pct = Math.round((1 - p.price / p.before) * 100);
          if (pct > 0) was.append(el('span', 'pct', `-${pct}%`));
        } else was.append(el('span', 'none', '—'));
        label += money(p.price);
      } else {
        price.append(el('span', 'missing', 'No price'));
        was.append(el('span', 'none', '—'));
        label += 'no price';
      }
      const si = stockInfo(p);
      const st = cell('c-stock', 'Stock');
      const mark = el('span', `mark ${si.cls}`); mark.setAttribute('aria-hidden', 'true');
      st.append(mark, el('span', '', si.text));
      const href = safeUrl(p.url);
      row.append(price, was, st, linkCell(href, SHOP_NAME[site]));
      addCopyPrice(row, p.price, SHOP_NAME[site]);
      label += `, ${si.say}`;
      li.dataset.url = href;
      li.dataset.price = typeof p.price === 'number' ? String(p.price) : '';
    } else {
      const text = r.status === 'blocked' && r.retry_in_s ? pausedText(r.retry_in_s) : (STATUS_TEXT[r.status] || 'Error');
      // the product was opened from a row with outlet copies at this shop: "Not found" would be wrong
      const used = r.status === 'not_found' && S.pused ? S.pused.get(site) : null;
      const href = used ? safeUrl(used.url) : '';
      row = statusRow(site, used ? `Outlet only, from ${money(used.price)}` : text, href);
      label += used ? `outlet only, from ${money(used.price)}` : text.toLowerCase();
      li.dataset.url = href; li.dataset.price = '';
    }
    li.replaceChildren(row);
    li.setAttribute('aria-label', label);
    say(label);
  }

  function fillPrisjakt(li, r) {
    li.removeAttribute('aria-busy');
    li.dataset.url = ''; li.dataset.price = '';
    let label = 'Prisjakt: ';
    let row;
    if (r && typeof r.low === 'number') {
      li.dataset.state = 'ok';
      row = el('div', 'row');
      const price = cell('c-price', 'Price');
      price.append(el('span', 'now', money(r.low)));
      const was = cell('c-was', 'Before'); was.append(el('span', 'none', '—'));
      const st = cell('c-stock', 'Stock', `Lowest price${typeof r.shops === 'number' ? `, ${r.shops} shops` : ''}`);
      const href = safeUrl(r.url);
      row.append(shopCell('prisjakt'), price, was, st, linkCell(href, 'Prisjakt'));
      addCopyPrice(row, r.low, 'Prisjakt');
      li.dataset.price = String(r.low);
      li.dataset.url = href;
      label += `lowest ${money(r.low)}`;
    } else {
      li.dataset.state = 'not_found';
      row = statusRow('prisjakt', 'Not found');
      label += 'not found';
    }
    li.replaceChildren(row);
    li.setAttribute('aria-label', label);
    say(label);
  }

  // Header: most common name and model across answered shops; code in the chosen format.
  const common = (xs) => {
    const c = new Map();
    for (const x of xs) if (x) c.set(x, (c.get(x) || 0) + 1);
    let best = ''; let n = 0;
    for (const [k, v] of c) if (v > n) { best = k; n = v; }
    return best;
  };
  const DASH = '—';
  function curModel() {
    return common([...S.rows.values()].filter((r) => r.result && r.result.status === 'ok' && r.result.product).map((r) => r.result.product.mpn));
  }
  // Cheapest in-stock shops (falls back to any not known to be out of stock).
  function bestPool() {
    const priced = [...S.rows.values()].filter((r) => r.result && r.result.status === 'ok' && r.result.product && typeof r.result.product.price === 'number');
    const inStock = priced.filter((r) => r.result.product.inStock === true);
    const pool = inStock.length ? inStock : priced.filter((r) => r.result.product.inStock !== false);
    if (!pool.length) return [];
    const min = Math.min(...pool.map((r) => r.result.product.price));
    return pool.filter((x) => x.result.product.price === min);
  }
  function renderHeader() {
    const ok = [...S.rows.values()].filter((r) => r.result && r.result.status === 'ok' && r.result.product).map((r) => r.result.product);
    const name = common(ok.map((p) => p.name));
    $('prod-name').textContent = name || (S.done ? 'No shop returned this product' : 'Looking up');
    const mpn = curModel();
    $('model-val').textContent = mpn || DASH;
    $('copy-model').disabled = !mpn;
    if (S.digits) {
      const f = formatCode(S.digits, S.ctype);
      $('code-label').textContent = f.label;
      $('code-val').textContent = f.text;
      Barcode.render($('code-bars'), f.text, f.label);
      $('prod-foot').textContent = f.note;
    } else Barcode.render($('code-bars'), '', '');
    const best = bestPool();
    const pj = pjCheaper(best);
    const ours = best.length ? best.map((r) => SHOP_NAME[r.result.site] || r.result.site).join(', ') : '';
    $('best-val').textContent = pj !== null ? money(pj) : best.length ? money(best[0].result.product.price) : DASH;
    applyRowSort();
    $('best-shop').textContent = pj !== null
      ? `Prisjakt (another shop)${best.length ? ` · ours: ${money(best[0].result.product.price)} at ${ours}` : ''}`
      : best.length ? ours : (S.done ? 'Not in stock online' : '');
  }
  // Prisjakt's lowest price when it beats every shop we check (a tie goes to our shop, where stock is known); else null.
  function pjCheaper(best) {
    const r = S.pjRow && S.pjRow.result;
    if (!r || typeof r.low !== 'number') return null;
    if (best.length && best[0].result.product.price <= r.low) return null;
    return r.low;
  }

  function markBest() {
    for (const { li } of S.rows.values()) li.classList.remove('best');
    for (const t of document.querySelectorAll('#rows .tag')) t.remove();
    if (S.pjRow) S.pjRow.li.classList.remove('best');
    const best = bestPool();
    const pj = pjCheaper(best);
    if (pj !== null) {
      const li = S.pjRow.li;
      li.classList.add('best');
      const shop = li.querySelector('.c-shop');
      if (shop) shop.append(el('span', 'tag', 'Cheapest'));
      li.setAttribute('aria-label', `${li.getAttribute('aria-label')}, cheapest (at a shop Prisjakt lists)`);
    }
    for (const r of best) {
      if (pj === null) r.li.classList.add('best');
      const shop = r.li.querySelector('.c-shop');
      if (shop) shop.append(el('span', 'tag', pj === null ? 'Cheapest' : 'Cheapest of ours'));
      r.li.setAttribute('aria-label', `${r.li.getAttribute('aria-label')}, ${pj === null ? 'cheapest in stock' : 'cheapest in stock of the shops we check'}`);
    }
    renderHeader();
  }

  // ---- network ----
  async function api(path, params, signal) {
    if (S.fastOk && S.fast) params = { ...params, fast: '1' };
    const url = `${path}?${new URLSearchParams(params)}`;
    const res = await fetch(url, { signal, credentials: 'same-origin', headers: { accept: 'application/json' } });
    if (res.status === 429) throw Object.assign(new Error('Too many searches at once. Wait a moment and try again.'), { busy: true });
    if (res.status === 403) throw new Error('Your session has expired. Reload the page to sign in again.');
    return res;
  }
  // After a cancel: the aborted checks have let go of their requests (the gateway counts two across the price page).
  const idleChecks = () => { const had = S.chkJobs.size > 0; return Promise.allSettled([...S.chkJobs]).then(() => (had ? new Promise((r) => setTimeout(r, 60)) : undefined)); };
  // The same, for what the user asked for: while background checks still hold the two request slots the server answers 429, so wait and ask again.
  async function apiWait(path, params, signal) {
    await idleChecks();
    for (let attempt = 0; ; attempt++) {
      try { return await api(path, params, signal); } catch (e) {
        if (!e.busy || signal.aborted || attempt >= 8) throw e;
        await new Promise((r) => setTimeout(r, 600 * (attempt + 1)));
      }
    }
  }
  async function lookup(params, signal) {
    const res = await apiWait('/ui/api/lookup', params, signal);
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(typeof body.error === 'string' ? body.error : 'The lookup failed.');
    return body;
  }

  // Reads an NDJSON response and calls handle(object) for every complete line as it arrives.
  async function readNdjson(res, handle) {
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    const one = (line) => {
      if (!line.trim()) return;
      let o;
      try { o = JSON.parse(line); } catch { return; }
      handle(o);
    };
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); one(line); }
    }
    one(buf);
  }

  function setBackLabel() {
    $('back').firstChild.textContent = S.lq && detect(S.lq.q).kind === 'text' ? '← Back to results ' : '← Back ';
  }
  // An empty table: one row per shop, and Prisjakt's when it is ticked.
  function shopRows() {
    S.rows = new Map(); S.pjRow = null; S.done = false; S.rsort = null; updateRowSortUi();
    const ul = $('rows');
    ul.replaceChildren();
    for (const s of SHOPS) {
      const li = skeletonRow(s.id);
      S.rows.set(s.id, { li, result: null });
      ul.append(li);
    }
    if (S.pj) { S.pjRow = { li: skeletonRow('prisjakt'), result: null }; ul.append(S.pjRow.li); }
    return ul;
  }
  // The stream is over: a row that never got an answer says so, and the cheapest is marked. pjLater: Prisjakt is asked next.
  function closeRows(pjLater) {
    S.done = true;
    for (const [site, r] of S.rows) if (!r.result) { r.result = { site, status: 'error' }; fillRow(r.li, site, r.result); }
    if (S.pjRow && !S.pjRow.result && !pjLater) fillPrisjakt(S.pjRow.li, null);
    markBest();
  }
  async function compare(digits, ctl) {
    setBackLabel();
    S.digits = digits;
    // The list this row came from had the product at these shops. One that does not know the code, or answers it with another
    // article than the list showed (Power sells some cartridges twice, at two prices), is asked for its own article.
    const { ids = {}, listed = {} } = S.pids || {};
    const other = (p, l) => !!p && !!l && String(p.id) !== l.id && p.price !== l.price;
    const askAgain = (o) => (o.status === 'not_found' ? !!ids[o.site] : o.status === 'ok' && other(o.product, listed[o.site]));
    const again = [];
    const ul = shopRows();
    $('cands').hidden = true; $('results').hidden = false; $('recent').hidden = true;
    $('prod-foot').textContent = '';
    renderHeader();
    useList(ul, true);
    say('Comparing shops');

    const params = { code: digits };
    if (S.pj) params.prisjakt = '1';
    const res = await apiWait('/ui/api/compare', params, ctl.signal);
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new Error(typeof body.error === 'string' ? body.error : 'The comparison failed.');
    }
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    const handle = (line) => {
      let o;
      try { o = JSON.parse(line); } catch { return; }
      if (o.site && S.rows.has(o.site)) {
        if (askAgain(o)) { again.push(o); return; }
        const r = S.rows.get(o.site);
        r.result = o;
        fillRow(r.li, o.site, o);
        renderHeader();
      } else if ('prisjakt' in o && S.pjRow) {
        S.pjRow.result = o.prisjakt;
        fillPrisjakt(S.pjRow.li, o.prisjakt);
        renderHeader();
      }
    };
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n')) >= 0) { handle(buf.slice(0, i)); buf = buf.slice(i + 1); }
    }
    if (buf.trim()) handle(buf);
    for (const o of again) {
      const r = await lookup({ site: o.site, id: ids[o.site] }, ctl.signal).catch((e) => { if (ctl.signal.aborted) throw e; return {}; });
      const row = S.rows.get(o.site);
      row.result = r.product && (!o.product || typeof r.product.price === 'number') ? { site: o.site, status: 'ok', product: r.product } : o;
      fillRow(row.li, o.site, row.result);
    }
    closeRows(false);
    const best = [...S.rows.values()].some((r) => r.result && r.result.status === 'ok');
    if (!best) {
      if (S.under) S.under.noShop = true; else showNoShop(digits);
    }
    else { S.pcheck = { digits, ctl }; autoProduct(digits, ctl).catch(() => {}); }
  }

  // ---- a scanned or typed code: what it is (the product view), then what it costs where such things are sold ----
  // The view reads one stream; the server's plan line says which price part belongs under it.
  const table = $('results'); // the shop table is lent to the product view and goes back before the view is emptied
  const tableHome = [table.parentNode, table.nextElementSibling];
  function lookupPrices(digits) {
    let st = null; let wait = null; let groc = null;
    const shopsPlanned = () => !!st.plan && st.plan.prices === 'shops';
    function offer(site, o) {
      const r = S.rows.get(site);
      r.result = { ...o, site };
      fillRow(r.li, site, r.result);
      renderHeader();
    }
    function buildRows() {
      if (st.rows) return;
      st.rows = true;
      shopRows();
      for (const [site, o] of st.offers) offer(site, o);
      renderHeader();
    }
    function render() {
      const prices = st.plan ? st.plan.prices : '';
      // nobody knows the code: no price part, unless Prisjakt has one
      const lost = st.done && !st.known && !(S.pjRow && S.pjRow.result && typeof S.pjRow.result.low === 'number');
      if (prices === 'shops' && !lost) buildRows();
      wait.hidden = !!st.plan || st.done;
      const food = prices === 'grocery' && !lost;
      groc.hidden = !food;
      if (food) {
        const waiting = !st.done && !st.kstatus;
        const sig = JSON.stringify([waiting, st.prices, st.kstatus]);
        if (sig !== st.sig) {
          st.sig = sig;
          Grocery.renderPrices(groc, { waiting, failed: !['ok', 'not_found'].includes(st.kstatus), prices: st.prices, money });
        }
      }
      table.hidden = !(prices === 'shops' && st.rows && !lost);
      table.classList.toggle('no-model', ['food', 'beauty', 'petfood'].includes(st.plan && st.plan.kind));
      if (table.hidden) { if (S.list === $('rows')) S.list = null; } else if (S.list !== $('rows')) { S.list = $('rows'); setCur(0, false); }
    }
    // Prisjakt's row is asked for separately, and only now: the server has the shops in memory.
    async function prisjakt(ctl) {
      let got = null;
      try {
        const res = await apiWait('/ui/api/compare', { code: digits, prisjakt: '1' }, ctl.signal);
        if (res.ok) await readNdjson(res, (o) => { if ('prisjakt' in o) got = o.prisjakt; });
      } catch { /* shown as not found */ }
      if (ctl.signal.aborted || !S.pjRow) return;
      S.pjRow.result = got;
      fillPrisjakt(S.pjRow.li, got);
      markBest();
    }
    async function followUp(ctl) {
      if (S.pjRow) {
        await prisjakt(ctl);
        if (ctl.signal.aborted) return;
        render();
      }
      if ([...S.rows.values()].some((r) => r.result && r.result.status === 'ok')) {
        S.pcheck = { digits, ctl };
        await autoProduct(digits, ctl);
      }
    }
    return {
      mount(node) {
        st = { ctl: new AbortController(), plan: null, offers: new Map(), prices: [], kstatus: '', done: false, known: true, rows: false, sig: '' };
        S.pctl = st.ctl; S.digits = digits; S.rows = new Map(); S.pjRow = null; S.done = false; S.pcheck = null;
        wait = el('p', 'gp-state gp-wait', 'Looking for prices');
        groc = el('section', 'gbox');
        groc.setAttribute('aria-label', 'Grocery prices');
        $('rows').replaceChildren(); $('prod-recheck').hidden = true; $('prod-foot').textContent = '';
        $('details').hidden = true; // the details are already around the table
        table.classList.add('in-lookup');
        node.append(wait, groc, table);
        render();
      },
      line(o) {
        if (o.plan) st.plan = o.plan;
        else if (o.source) {
          if (o.source === 'kassalapp') { st.kstatus = o.status; if (Array.isArray(o.prices)) st.prices = o.prices; }
          const site = o.source.startsWith('shop:') ? o.source.slice(5) : '';
          if (SHOP_IDS.includes(site)) {
            const got = o.offer && typeof o.offer === 'object' ? o.offer : { status: o.status === 'ok' ? 'error' : o.status, retry_in_s: o.retry_in_s };
            st.offers.set(site, got);
            if (st.rows) offer(site, got);
          }
        } else return; // the done line is handled by end()
        render();
      },
      end({ failed, known }) {
        st.done = true; st.known = failed || known;
        // Prisjakt may know a code nobody else does, so its row is wanted even then
        if (shopsPlanned() && (S.pj || st.known)) buildRows();
        const more = !failed && shopsPlanned() && st.rows;
        if (st.rows) closeRows(more);
        render();
        if (more) followUp(st.ctl).catch(() => {});
      },
      unmount() {
        st.ctl.abort();
        if (S.list === $('rows')) S.list = null;
        table.classList.remove('in-lookup', 'no-model');
        table.hidden = true;
        tableHome[0].insertBefore(table, tableHome[1]);
        $('details').hidden = false;
      },
    };
  }
  function showLookup(digits) {
    closeOutlet(false);
    $('cands').hidden = true; $('recent').hidden = true; $('groc').hidden = true;
    S.list = null; S.cur = -1;
    const category = S.in === 'food' ? 'grocery' : S.in === 'el' ? 'electronics' : undefined;
    info.open({ code: digits, category, lookup: lookupPrices(digits) });
  }

  // ---- groceries by name ----
  const groceries = Grocery.list({
    section: $('groc'), list: $('groc-list'), more: $('groc-more'), foot: $('groc-foot'), money, say,
    fetch: async (params, signal) => {
      const res = await fetch(`/ui/api/grocery?${new URLSearchParams(params)}`, { signal, credentials: 'same-origin', headers: { accept: 'application/json' } });
      if (res.status === 429) throw new Error('Too many searches at once. Wait a moment and try again.');
      if (res.status === 403) throw new Error('Your session has expired. Reload the page to sign in again.');
      return res;
    },
  });
  async function searchGroceries(query, ctl) {
    $('results').hidden = true; $('cands').hidden = true; $('recent').hidden = true;
    const why = await groceries.search(query, ctl.signal);
    if (ctl.signal.aborted) return;
    if (why) { $('groc').hidden = true; note(why, true); q.focus(); return; }
    useList($('groc-list'), false);
    say(`${$('groc-list').children.length} matches. Use the arrow keys and Enter to choose.`);
  }
  async function moreGroceries() {
    if ($('groc').hidden || !S.ctl) return;
    const ctl = S.ctl;
    await runSafe(async () => { const why = await groceries.more(ctl.signal); if (why) note(why, true); }, ctl);
  }
  function holdGroceries(i) {
    S.gheld = { q: S.lq ? S.lq.q : '', y: window.scrollY, i };
    $('groc').hidden = true; S.list = null; S.cur = -1;
  }
  async function chooseGrocery(li) {
    const code = li.dataset.code;
    if (!isCode(code)) { say('This product has no barcode to look it up with'); return; }
    holdGroceries([...$('groc-list').children].indexOf(li));
    navPush(S.lq, code);
    await showProduct(code);
  }
  function restoreGroceries() {
    const held = S.gheld;
    S.gheld = null;
    clearProduct(); note('');
    applySettings(S.lq);
    $('recent').hidden = true; $('groc').hidden = false;
    S.list = $('groc-list');
    const li = S.list.children[held.i];
    window.scrollTo(0, held.y);
    if (li) { S.navigated = true; setCur(held.i, false); li.focus({ preventScroll: true }); }
    say('Back to the results');
  }

  // Auto identifies product codes. For words it uses the existing electronics search.
  const kinds = ['auto', 'el', 'food'];
  const inFood = () => S.groceryOk && S.in === 'food';
  function updateKindUi() {
    // Open Facts can identify grocery codes even without a Kassalapp key for name searches.
    $('kind').hidden = !S.groceryOk && !(S.infoOk && detect(q.value).kind === 'code');
    if ($('kind').hidden) S.in = 'auto';
    for (const b of $('kind').querySelectorAll('button')) {
      const on = b.dataset.kind === S.in;
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on ? 0 : -1;
    }
    document.body.classList.toggle('in-food', inFood());
  }
  function setKind(kind) {
    if ($('kind').hidden || kind === S.in) return;
    S.in = kind;
    updateKindUi();
    // A product opened from a grocery list still has the list's words in the box.
    if (info.lookup() && S.lq && q.value.trim() === S.lq.q) q.value = S.digits;
    const d = detect(q.value);
    if (d.kind === 'text' || d.kind === 'code') search();
  }
  $('kind').addEventListener('click', (e) => { const b = e.target.closest('button[data-kind]'); if (b) setKind(b.dataset.kind); });
  $('kind').addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault(); e.stopPropagation();
    const delta = ['ArrowLeft', 'ArrowUp'].includes(e.key) ? -1 : 1;
    const index = (kinds.indexOf(S.in) + delta + kinds.length) % kinds.length;
    const kind = e.key === 'Home' ? 'auto' : e.key === 'End' ? 'food' : kinds[index];
    setKind(kind);
    $('kind').querySelector(`[data-kind="${kind}"]`).focus();
  });
  $('groc-more').addEventListener('click', () => moreGroceries());
  $('groc-list').addEventListener('click', (e) => { const li = e.target.closest('#groc-list > li'); if (li) chooseGrocery(li); });
  $('groc-list').addEventListener('focusin', (e) => {
    const li = e.target.closest && e.target.closest('#groc-list > li');
    if (li) { S.navigated = true; setCur([...$('groc-list').children].indexOf(li), false); }
  });

  // ---- text search: one merged candidate list over one or all shops ----
  const STATE_TEXT = { wait: 'searching', not_found: 'nothing found', no_category: 'Not sold here', no_outlet: 'no outlet items', fast_only: 'needs Fast Elkjøp', blocked: 'blocked', timeout: 'timed out', error: 'error' };

  function renderStatus() {
    const ul = $('cands-status');
    ul.replaceChildren();
    for (const site of S.sites) {
      const st = S.shopState.get(site);
      const li = el('li', 'shopstate');
      li.append(el('span', `chip-name s-${site}`, SHOP_NAME[site]));
      const text = st.state === 'ok' ? `${st.n} found${st.more ? '' : ', no more'}${st.brandBy ? ', brand matched by name' : ''}` : (st.state === 'blocked' && st.retryS ? `paused (bot check), retry in ${Math.max(1, Math.ceil(st.retryS / 60))} min` : (STATE_TEXT[st.state] || 'error'));
      li.append(el('span', 'chip-state', st.state === 'wait' && st.n ? `${st.n} found, searching more` : text));
      ul.append(li);
    }
  }

  function renderMore() {
    const btn = $('more');
    const canMore = S.sites.some((s) => S.shopState.get(s) && S.shopState.get(s).more);
    btn.hidden = !S.merger || (!canMore && !S.loading) || !!(S.exact && S.exact.other.length && !S.showOthers);
    btn.setAttribute('aria-disabled', S.loading || !canMore ? 'true' : 'false');
    btn.classList.toggle('busy', S.loading);
    $('more-label').textContent = S.loading ? 'Searching' : 'Load more';
    const none = S.merger && S.merger.size() > 0 && !canMore && !S.loading && !(S.exact && S.exact.other.length && !S.showOthers);
    $('cands-foot').textContent = none ? 'No more results.' : '';
  }

  function candSig(g, an, open) {
    return JSON.stringify([g.name, g.mpn, g.brand, g.ean, g.price, g.before, g.shops.map((e) => [e.site, e.price, e.before, e.clearance, e.checked === true, e.mpn, e.variant === true]), chkSig(g), an && [an.specs, an.text, an.score], open, g.outlet, g.outletOnly, g.clearance]);
  }
  // "Resolution 2560×1440 +18.6": why the row got its value, with the same arithmetic value.js did.
  function breakdown(an, g) {
    const d = el('div', 'vbreak');
    for (const p of an.parts) d.append(el('span', 'vl', p.label), el('span', '', String(p.value)), el('span', 'vp', an.hasPoints ? `+${p.points.toFixed(1)}` : ''));
    d.append(el('span', 'vsum', an.hasPoints ? `Score ${an.score.toFixed(1)} ÷ ${money(g.price)} × 1 000 = ${an.per.toFixed(1)} pts per 1 000 kr` : an.text));
    d.append(el('span', 'vnote', 'Read from the product name and the shops\' short descriptions. A part that is not listed earns 0.'));
    return d;
  }
  // A shop's price chip. A dashed one with a check mark was looked up afterwards (Check other shops), not found in the shop's own list.
  function shopChip(e) {
    const c = el('span', e.checked ? 'shopchip checked' : 'shopchip');
    c.append(el('span', `chip-name s-${e.site}`, SHOP_NAME[e.site]), el('span', 'chip-price', money(e.price)));
    if (e.variant) {
      c.classList.add('variant');
      const v = el('span', 'chip-variant', e.mpn ? `variant code ${e.mpn}` : 'variant code');
      v.title = 'Same series and size, different model code (can differ in stand, colour or market)';
      c.append(v); c.title = v.title;
    }
    if (e.checked) { c.append(el('span', 'chip-mark', '\u2713')); c.title = `Looked up at ${SHOP_NAME[e.site]} afterwards: it was not in the shop's own search results`; }
    return c;
  }
  function fillCand(li, g, an, open) {
    const row = el('div', 'cand');
    row.append(el('span', 'name', g.series ? g.series.title : g.name || '(no name)'));
    if (g.series) row.append(sizeBar(g.series));
    const meta = [g.mpn ? `Model ${g.mpn}` : '', g.brand].filter(Boolean).join(' · ');
    if (meta) row.append(el('span', 'meta', meta));
    if (g.variants && g.variants.length > 1) {
      const v = el('span', 'variants', g.variants.map((x) => `${SHOP_NAME[x.site]} ${x.mpn}`).join(' \u00b7 '));
      v.title = 'The model code each shop prints for this TV: variants of one series and size';
      row.append(v);
    }
    if (g.outletOnly || g.clearance) {
      const tags = el('span', 'tags');
      if (g.outletOnly) tags.append(el('span', 'otag', 'Outlet'));
      if (g.clearance) { const t = el('span', 'ctag', 'Clearance'); t.title = 'A new item on clearance, not a used or demo unit'; tags.append(t); }
      row.append(tags);
    }
    if (g.outlet) row.append(outletChip(g));
    if (an && an.specs) row.append(el('span', 'specs', an.specs));
    if (an && an.text) {
      const b = el('button', 'vchip', an.text);
      b.type = 'button'; b.tabIndex = -1; b.setAttribute('aria-expanded', open ? 'true' : 'false');
      b.title = 'How this is scored (v)';
      row.append(b);
      if (open) row.append(breakdown(an, g));
    }
    const chips = el('span', 'shopchips');
    for (const e of g.shops) chips.append(shopChip(e));
    row.append(chips);
    const chk = checkLine(g);
    if (chk) row.append(chk);
    if (detailsSpec(g)) {
      const d = el('button', 'dbtn', 'Details');
      d.type = 'button'; d.tabIndex = -1;
      d.title = 'What this product is: model, codes, pictures, specifications (i)';
      d.setAttribute('aria-label', `Details for ${g.name || g.mpn} (i)`);
      row.append(d);
    }
    const price = el('span', 'price');
    price.append(el('span', 'now', money(g.price)));
    if (typeof g.before === 'number' && g.before > g.price) price.append(el('span', 'was', money(g.before)));
    if (g.shops.length > 1) price.append(el('span', 'from', `Lowest at ${SHOP_NAME[g.cheapest]}`));
    row.append(price);
    if (g.series && g.series.open) row.append(subRows(g.series));
    li.replaceChildren(row);
    const others = g.shops.map((e) => `${SHOP_NAME[e.site]} ${money(e.price)}`).join(', ');
    const oc = g.outlet ? `. ${outletText(g)}, press U for all copies` : '';
    li.setAttribute('aria-label', `${g.series ? `${g.series.title}, ${g.series.sel} inch of ${g.series.sizes.join(', ')}` : g.name}${g.outletOnly ? ' (outlet)' : ''}, ${money(g.price)}${g.shops.length > 1 ? `, lowest at ${SHOP_NAME[g.cheapest]}` : ` at ${SHOP_NAME[g.cheapest]}`}. ${others}${oc}${g.clearance ? '. Clearance' : ''}${an && an.text ? `. ${an.text}` : ''}${an && an.specs ? `. ${an.specs}` : ''}`);
  }

  // ---- Check other shops: look a row's product up at the shops whose own search did not list it ----
  // A shop's search lists only its own top results, so a product it ranks lower has no chip on the row. The button looks the
  // product up there: by the row's EAN/GTIN when a shop gave one (/ui/api/compare, which also tries the other spellings of the
  // code), else by the model number (/ui/api/search?q=<model>, limit 5; a hit that carries a valid EAN teaches the row that EAN, and the shops still missing are then asked once more by it, /ui/api/compare), and then only a hit whose normalised model number
  // (PriceMerge.normModel, the one the merge uses) equals one of the model numbers the row's shops gave counts: a name alone never
  // does, and a hit with another EAN than the row's is refused. The answers fill in as they stream (merger.attach), one request
  // at a time (the gateway allows two at once across the price page and the list, an open product or the outlet panel may hold one).
  const CHK_PAR = 1; const CHK_TRIES = 6; const CHK_WAIT = 1500; // jobs at once, 429 retries and their pause (ms)
  let autoRows = 0; // Stay manual if the gateway cannot tell us its automatic check limit.
  const CHK_TEXT = { not_found: 'not at', no_model: 'no model number for', error: 'error at', timeout: 'timed out at', blocked: 'blocked at', fast_only: 'needs Fast Elkjøp for' };
  // A shop that answered blocked is not asked by itself again for the rest of this list (the row's button still asks it).
  const chkPausedSec = (site) => { const p = S.chkPaused.get(site); return p ? Math.max(1, Math.ceil((p - Date.now()) / 1000)) : 0; };
  const chkNoteBlocked = (site, retryS) => {
    if (S.chkPaused.has(site)) return;
    S.chkPaused.set(site, Date.now() + (retryS > 0 ? retryS : 600) * 1000);
    say(`${SHOP_NAME[site]} is paused for ${Math.max(1, Math.ceil((retryS > 0 ? retryS : 600) / 60))} min after its bot check`);
  };
  const chkBusy = (st) => st === 'queued' || st === 'run';
  const chkStatus = (st) => (CHK_TEXT[st] ? st : 'error');
  function resetChecks() {
    if (S.chkCtl) S.chkCtl.abort();
    S.chk = new Map(); S.chkPaused = new Map(); S.chkQ = []; S.chkCtl = null; S.chkAuto = new Set();
  }
  // A new page of the list (or an open product) starts: the queue is dropped (its shops are unchecked again, the next autoCheck asks
  // for them). A request that is already running is let finish, so the server has let go of it when the page asks for its own.
  function cancelChecks() {
    for (const job of S.chkQ) {
      const cs = S.chk.get(job.id);
      if (!cs) continue;
      for (const site of job.sites) if (cs.sites.get(site) === 'queued') cs.sites.delete(site);
      if (!cs.sites.size) { S.chk.delete(job.id); S.chkAuto.delete(job.id); }
    }
    S.chkQ = [];
  }
  // The selected shops that have no chip on the row.
  function chkMissing(g) {
    if (!g || !S.merger || g.outletOnly || S.qout || S.sites.length < 2) return [];
    return S.sites.filter((site) => !g.shops.some((e) => e.site === site));
  }
  // ... and were not asked yet.
  function chkPending(g) {
    const cs = S.chk.get(g.id);
    return chkMissing(g).filter((site) => !(cs && cs.sites.has(site)));
  }
  // ... and are not being asked right now: what the button (Check again) asks for.
  function chkAskable(g) {
    const cs = S.chk.get(g.id);
    return chkMissing(g).filter((site) => !(cs && chkBusy(cs.sites.get(site))));
  }
  function chkSig(g) {
    const cs = S.chk.get(g.id);
    return [cs ? [...cs.sites] : [], chkMissing(g).length];
  }
  // Under the chips of a row that lacks a shop: "Checking Elkjøp…" while it is looked up (the checks start by themselves),
  // else the button (Check again after a first try), and one line for what was not found.
  function checkLine(g) {
    const cs = S.chk.get(g.id);
    const missing = chkMissing(g);
    if (!missing.length) return null;
    const busy = cs ? missing.filter((site) => chkBusy(cs.sites.get(site))) : [];
    const failed = cs ? [...cs.sites].filter(([site, st]) => !chkBusy(st) && st !== 'ok' && missing.includes(site)) : [];
    const pending = chkPending(g);
    if (!pending.length && !busy.length && !failed.length) return null;
    const d = el('div', 'chk');
    if (busy.length) {
      const b = el('button', 'chkbtn busy', `Checking ${busy.map((x) => SHOP_NAME[x]).join(', ')}…`);
      b.type = 'button'; b.tabIndex = -1; b.setAttribute('aria-disabled', 'true');
      b.title = 'Looking the product up at the other shops';
      d.append(b);
    } else {
      const again = failed.length > 0;
      const b = el('button', 'chkbtn', again ? 'Check again' : 'Check other shops');
      b.type = 'button'; b.tabIndex = -1;
      b.title = `${again ? 'Look again' : 'Look this product up'} at ${missing.map((x) => SHOP_NAME[x]).join(', ')}${again ? '' : ', which did not list it'} (s)`;
      d.append(b);
    }
    if (failed.length) d.append(el('span', 'chknote', failed.map(([site, st]) => (st === 'blocked' && chkPausedSec(site) ? `${SHOP_NAME[site]} ${pausedText(chkPausedSec(site)).toLowerCase()}` : `${CHK_TEXT[st] || CHK_TEXT.error} ${SHOP_NAME[site]}`)).join(' · ')));
    return d;
  }
  // Queue the given shops of a row. -> true when something was queued.
  function enqueueCheck(id, sites, auto) {
    const g = S.merger && S.merger.view().find((r) => r.id === id);
    if (!g) return false;
    const missing = chkMissing(g);
    const cs0 = S.chk.get(id);
    const want = (sites || chkPending(g)).filter((site) => missing.includes(site) && !(cs0 && chkBusy(cs0.sites.get(site))) && !(auto && S.chkPaused.has(site)));
    if (!want.length) return false;
    let cs = cs0;
    if (!cs) { cs = { sites: new Map() }; S.chk.set(id, cs); }
    for (const site of want) cs.sites.set(site, 'queued');
    S.chkQ.push({ id, sites: want, auto: auto === true });
    return true;
  }
  // The button and the key (s): ask for every missing shop that is not being asked.
  function startCheck(id, sites) {
    if (!enqueueCheck(id, sites)) return false;
    const cs = S.chk.get(id);
    say(`Checking ${[...cs.sites].filter(([, st]) => chkBusy(st)).map(([x]) => SHOP_NAME[x]).join(', ')}`);
    renderCands();
    pumpChecks();
    return true;
  }
  // Right after the results are in: queue every row that lacks a shop, top of the list first, up to autoRows rows per search.
  function autoCheck() {
    if (!S.merger || S.qout || S.sites.length < 2) return;
    let n = 0;
    for (const g of S.dispRows || []) {
      if (S.chkAuto.size >= autoRows) break;
      if (S.chk.has(g.id) || !chkPending(g).filter((x) => !S.chkPaused.has(x)).length) continue;
      if (enqueueCheck(g.id, undefined, true)) { S.chkAuto.add(g.id); n++; }
    }
    if (!n) return;
    renderCands();
    pumpChecks();
  }
  // The key (s) and the buttons do the same.
  function checkCurrent() {
    const li = S.list === $('cands-list') ? curItem() : null;
    if (!li) return;
    const id = Number(li.dataset.id);
    const g = S.merger.view().find((r) => r.id === id);
    if (g && startCheck(id, chkAskable(g))) return;
    const cs = S.chk.get(id);
    if (cs && [...cs.sites.values()].some(chkBusy)) { say('Already checking'); return; }
    say(S.sites.length < 2 ? 'Only one shop is selected' : 'Every shop is shown for this row');
  }
  // Up to CHK_PAR jobs at once (the page API allows two requests at a time; the list, an open product or the outlet panel are idle by then).
  function pumpChecks() {
    if (!S.chkCtl) { S.chkCtl = new AbortController(); S.chkCtl.n = 0; }
    const ctl = S.chkCtl;
    while (ctl.n < CHK_PAR && S.chkQ.length && !ctl.signal.aborted) {
      const job = S.chkQ.shift();
      ctl.n++;
      const p = runJob(job, ctl);
      S.chkJobs.add(p);
      p.finally(() => {
        S.chkJobs.delete(p);
        ctl.n--;
        if (S.chkCtl !== ctl || ctl.signal.aborted) return;
        if (S.chkQ.length) pumpChecks(); else if (!ctl.n) S.chkCtl = null;
      });
    }
  }
  async function runJob(job, ctl) {
    try { await runCheck(job, ctl); } catch (e) {
      if (ctl.signal.aborted) return;
      const cs = S.chk.get(job.id);
      if (cs) for (const site of job.sites) if (chkBusy(cs.sites.get(site))) cs.sites.set(site, 'error');
      renderCands();
      say(e && e.message ? e.message : 'The check failed');
    }
  }
  // One shop's answer for a row: attach it (ok) or remember why not. -> true when a chip was added.
  function chkApply(job, site, st, item) {
    const cs = S.chk.get(job.id);
    if (!cs || !chkBusy(cs.sites.get(site))) return false;
    if (st === 'ok' && item && typeof item.price === 'number' && S.merger.attach(job.id, site, item)) cs.sites.set(site, 'ok');
    else cs.sites.set(site, st === 'ok' ? 'not_found' : chkStatus(st));
    renderCands();
    return cs.sites.get(site) === 'ok';
  }
  // A request of a check. The per-client limit (HTTP 429) is waited out and tried again.
  async function chkFetch(path, params, ctl) {
    let res;
    for (let attempt = 0; ; attempt++) {
      try { res = await api(path, params, ctl.signal); break; } catch (e) {
        if (!e.busy || ctl.signal.aborted || attempt >= CHK_TRIES) throw e;
        await new Promise((r) => setTimeout(r, CHK_WAIT * (attempt + 1)));
      }
    }
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new Error(typeof body.error === 'string' ? body.error : 'The check failed.');
    }
    return res;
  }
  // Look the product g ({ ean, models, mpn }) up at the shops in targets: by its EAN (unless skipEan), then by its model number for the
  // shops that did not know the EAN, then once more by an EAN a model hit taught us. Only an EAN or an exact model match counts.
  // io.apply(site, status, item) takes each shop's final answer (true when it is a hit). -> the names of the shops that had it.
  async function crossCheck(g, targets, ctl, io, skipEan) {
    const found = [];
    const done = new Set();
    const pinfo = new Map(); // shop -> seconds until a paused shop is asked again
    const seen = (o) => { if (o.status === 'blocked') { pinfo.set(o.site, Number(o.retry_in_s) > 0 ? Number(o.retry_in_s) : 0); if (io.blocked) io.blocked(o.site, pinfo.get(o.site)); } };
    const finish = (site, st, item) => {
      if (done.has(site)) return;
      done.add(site);
      if (io.apply(site, st, item, pinfo.get(site))) found.push(SHOP_NAME[site]);
    };
    const canModel = g.models.length > 0 && !!g.mpn;
    const code = g.ean.replace(/\D/g, '');
    // One /ui/api/compare step. -> the shops that did not have it, with their statuses.
    const byCode = async (c, sites) => {
      const got = new Map();
      const res = await chkFetch('/ui/api/compare', { code: c, sites: sites.join(',') }, ctl);
      await readNdjson(res, (o) => {
        if (!o.site || !sites.includes(o.site) || got.has(o.site)) return;
        got.set(o.site, o.status);
        seen(o);
        if (o.status !== 'ok') return;
        const p = o.product || {};
        finish(o.site, 'ok', { id: p.id || p.url || `${o.site}:${c}`, name: p.name, price: p.price, before: p.before, url: safeUrl(p.url), mpn: p.mpn, ean: p.ean || c, brand: p.brand, inStock: p.inStock, stock: p.stock });
      });
      return sites.filter((x) => !done.has(x)).map((site) => ({ site, st: got.get(site) || 'error' }));
    };
    let left = [...targets];
    if (!skipEan && code && isCode(code)) {
      const rest = await byCode(code, left);
      left = [];
      for (const { site, st } of rest) { if (st === 'not_found' && canModel) left.push(site); else finish(site, st, null); }
    }
    if (left.length && canModel) {
      let learned = '';
      const got = new Map();
      const res = await chkFetch('/ui/api/search', { q: g.mpn, sites: left.join(','), limit: '5', raw: '1' }, ctl);
      await readNdjson(res, (o) => {
        if (!o.site || !left.includes(o.site) || got.has(o.site)) return;
        const hit = o.status === 'ok' ? (Array.isArray(o.items) ? o.items : []).find((it) => modelHit(g, it)) : null;
        got.set(o.site, o.status === 'ok' ? (hit ? 'ok' : 'not_found') : o.status);
        seen(o);
        if (!hit) return;
        const e = String(hit.ean || '').replace(/\D/g, '');
        if (!learned && e && isCode(e)) learned = e;
        finish(o.site, 'ok', hit);
      });
      const rest = left.filter((x) => !done.has(x)).map((site) => ({ site, st: got.get(site) || 'error' }));
      // Chain: shops whose search carries no EAN (Power, Proshop) are asked again by the EAN a model hit gave.
      const again = rest.filter((x) => x.st === 'not_found').map((x) => x.site);
      if (learned && again.length && !ctl.signal.aborted) {
        const miss = await byCode(learned, again);
        for (const { site, st } of miss) finish(site, st, null);
      }
      for (const { site, st } of rest) finish(site, st, null);
    } else {
      for (const site of left) finish(site, 'no_model', null);
    }
    for (const site of targets) finish(site, 'error', null); // a shop the stream never answered
    return found;
  }
  async function runCheck(job, ctl) {
    const g = S.merger.view().find((r) => r.id === job.id);
    const cs = S.chk.get(job.id);
    if (!g || !cs) return;
    if (job.auto) { // a shop that got paused while this job waited is left for the row's button
      for (const site of job.sites) if (S.chkPaused.has(site) && cs.sites.get(site) === 'queued') cs.sites.delete(site);
      if (!cs.sites.size) { S.chk.delete(job.id); S.chkAuto.delete(job.id); }
      renderCands();
    }
    const targets = job.sites.filter((site) => chkBusy(cs.sites.get(site)) && !g.shops.some((e) => e.site === site));
    if (!targets.length) return;
    for (const site of targets) cs.sites.set(site, 'run');
    renderCands();
    const found = await crossCheck(g, targets, ctl, { apply: (site, st, item) => chkApply(job, site, st, item), blocked: chkNoteBlocked });
    if (ctl.signal.aborted) return;
    const st = S.chk.get(job.id);
    const left = targets.filter((x) => !st || st.sites.get(x) !== 'ok').map((x) => SHOP_NAME[x]);
    if (!found.length && targets.some((x) => st && st.sites.get(x) === 'no_model')) say('No EAN or model number to look up');
    else say(`${found.length ? `Found at ${found.join(', ')}` : 'Nothing found'}${left.length ? `. Not at ${left.join(', ')}` : ''}`);
  }
  // ---- the product view: the shops that did not know the EAN are asked by model number, then by an EAN that gave ----
  // Right after the EAN comparison (again: the button, every shop that has no price). A hit fills the shop's row in; only an exact model match counts (modelHit).
  async function autoProduct(digits, ctl, again) {
    const rec = $('prod-recheck');
    rec.hidden = true;
    const ok = [...S.rows.values()].filter((r) => r.result && r.result.status === 'ok' && r.result.product);
    const miss = [...S.rows].filter(([, r]) => r.result && (again ? r.result.status !== 'ok' && r.result.status !== 'checking' : r.result.status === 'not_found')).map(([site]) => site);
    const mpns = ok.map((r) => r.result.product.mpn).filter((m) => { const n = PriceMerge.normModel(m); return n.length >= 4 && /\d/.test(n); });
    if (!miss.length || !mpns.length) return;
    const g = { ean: digits, models: [...new Set(mpns.map((m) => PriceMerge.normModel(m)))], mpn: mpns[0] };
    for (const site of miss) { const r = S.rows.get(site); fillRow(r.li, site, { status: 'checking' }); r.li.setAttribute('aria-busy', 'true'); }
    say(`Checking ${miss.map((x) => SHOP_NAME[x]).join(', ')} by model number`);
    const io = {
      apply(site, st, item, retryS) {
        if (ctl.signal.aborted) return false;
        const r = S.rows.get(site);
        if (!r) return false;
        const hit = st === 'ok' && item && typeof item.price === 'number';
        r.result = hit ? { site, status: 'ok', product: item } : { site, status: st === 'ok' || st === 'no_model' ? 'not_found' : st, ...(st === 'blocked' && retryS > 0 ? { retry_in_s: retryS } : {}) };
        fillRow(r.li, site, r.result);
        markBest(); renderHeader();
        return hit;
      },
    };
    try { await crossCheck(g, miss, ctl, io, true); } catch (e) {
      if (ctl.signal.aborted) return;
      for (const site of miss) { const r = S.rows.get(site); if (r && r.li.getAttribute('aria-busy') === 'true') io.apply(site, 'error', null); }
    }
    if (ctl.signal.aborted) return;
    rec.hidden = ![...S.rows.values()].some((r) => r.result && r.result.status !== 'ok');
  }
  // The model-number rule: the hit's own model number, normalised like the merge does, is one of the row's, and the two do
  // not carry different EANs. Name-only similarity never counts.
  function modelHit(g, it) {
    if (!it || typeof it.price !== 'number' || !it.id) return false;
    const m = PriceMerge.normModel(it.mpn);
    if (!m || !g.models.includes(m)) return false;
    const a = PriceMerge.gtin14(it.ean); const b = PriceMerge.gtin14(g.ean);
    return !(a && b && a !== b);
  }
  // ---- series: the sizes of one TV or monitor series in one row ----
  const serSize = (u) => (S.serSel.has(u.key) && u.sizes.includes(S.serSel.get(u.key)) ? S.serSel.get(u.key) : (S.merger && !$('cands').hidden && PriceSeries.querySize(u, S.q)) || PriceSeries.defaultSize(u.sizes));
  // The rows with every series folded into one row that is the selected size's row (same id and figures) plus .series / .lk.
  function seriesRows(base) {
    if (!S.grp) return base;
    return PriceSeries.build(base).map((u) => {
      if (u.type === 'row') return u.row;
      const sel = serSize(u);
      return { ...u.members.find((m) => m.size === sel).row, lk: u.key, series: { ...u, sel, open: S.serOpen.has(u.key) } };
    });
  }
  const seriesSig = (u) => JSON.stringify([u.key, u.title, u.sel, u.open, u.members.map((m) => [m.size, m.row.id, m.row.price, m.row.cheapest, m.row.shops.length])]);
  // 48 · 55 · 65 chips (the price of each size is in its tooltip) and the Sizes button that opens every size as a row.
  function sizeBar(u) {
    const bar = el('div', 'sizes');
    const grp = el('span', 'szgroup');
    grp.setAttribute('role', 'group'); grp.setAttribute('aria-label', 'Sizes');
    for (const m of u.members) {
      const b = el('button', 'szchip', `${m.size}"`);
      b.type = 'button'; b.tabIndex = -1; b.dataset.size = String(m.size);
      b.setAttribute('aria-pressed', m.size === u.sel ? 'true' : 'false');
      b.title = `${m.size}": from ${money(m.row.price)} at ${SHOP_NAME[m.row.cheapest]} (left and right arrows change size)`;
      grp.append(b);
    }
    const more = el('button', 'szmore', 'Sizes');
    more.type = 'button'; more.tabIndex = -1;
    more.setAttribute('aria-expanded', u.open ? 'true' : 'false');
    more.title = `Every size of this series as its own row (Space)`;
    bar.append(grp, more);
    return bar;
  }
  function subRows(u) {
    const ul = el('ul', 'subs');
    ul.setAttribute('aria-label', `Sizes of ${u.title}`);
    for (const m of u.members) {
      const r = m.row;
      const li = el('li');
      const b = el('button', 'subrow');
      b.type = 'button'; b.tabIndex = -1; b.dataset.rid = String(r.id); b.dataset.size = String(m.size);
      if (m.size === u.sel) b.classList.add('on');
      b.title = `Compare ${m.size}" in every shop`;
      b.append(el('span', 'ss', `${m.size}"`), el('span', 'sm', r.mpn || r.name));
      const chips = el('span', 'shopchips');
      for (const e of r.shops) chips.append(shopChip(e));
      b.append(chips, el('span', 'sp', money(r.price)));
      li.append(b);
      ul.append(li);
    }
    return ul;
  }
  function serToggle(li) {
    const k = li.dataset.lk;
    if (S.serOpen.has(k)) S.serOpen.delete(k); else S.serOpen.add(k);
    renderCands();
    say(S.serOpen.has(k) ? 'Every size shown' : 'Sizes hidden');
    const again = S.candLi.get(k);
    if (again) { const b = again.querySelector('.szmore'); (b || again).focus({ preventScroll: true }); }
  }
  // size: a number to pick, or +1 / -1 (as a string "+1") to step. focusChip: keep the focus on the chip.
  function serPick(li, size, chip) {
    const k = li.dataset.lk;
    const u = seriesRowsOf(k);
    if (!u || !u.sizes.includes(size) || u.sel === size) return;
    S.serSel.set(k, size);
    renderCands();
    const again = S.candLi.get(k);
    say(`${size} inch, ${again ? again.querySelector('.price .now').textContent : ''}`);
    if (again) { const c = chip && again.querySelector(`.szchip[data-size="${size}"]`); (c || again).focus({ preventScroll: true }); }
  }
  const seriesRowsOf = (k) => { const r = seriesRows(S.merger.view()).find((x) => x.lk === k); return r && r.series; };
  function serStep(li, dir) {
    const u = seriesRowsOf(li.dataset.lk);
    if (!u) return false;
    const to = u.sizes[u.sizes.indexOf(u.sel) + dir];
    if (to === undefined) { say(dir < 0 ? 'Smallest size' : 'Largest size'); return true; }
    serPick(li, to, false);
    return true;
  }
  function setGrp(on) {
    S.grp = on; store.set('grp', on ? '1' : '0');
    if (S.lq) S.lq.grp = on;
    updateGrpUi();
    say(`Group sizes ${on ? 'on' : 'off'}`);
    if (S.merger && !$('cands').hidden) { navReplace(S.lq); renderCands(); }
  }
  function updateGrpUi() {
    const b = $('grp');
    b.setAttribute('aria-pressed', S.grp ? 'true' : 'false');
    b.textContent = `Group sizes: ${S.grp ? 'on' : 'off'}`;
  }

  // "Outlet from 20 993 kr (-25%), 3 copies": the cheapest used or demo unit seen for this product.
  function outletText(g) {
    const o = g.outlet;
    return `Outlet from ${money(o.price)}${o.pct ? ` (\u2212${o.pct}%)` : ''}${o.count > 1 ? `, ${o.count} copies` : ''}`;
  }
  function outletChip(g) {
    const b = el('button', 'ochip');
    b.type = 'button'; b.tabIndex = -1;
    b.title = 'Every outlet copy of this product (u)';
    const mark = el('span', `omark s-${g.outlet.site}`); mark.setAttribute('aria-hidden', 'true');
    b.append(mark, el('span', '', outletText(g)));
    return b;
  }

  // Put the rows in order without moving the row that has keyboard focus (moving a focused node would drop the
  // focus): rows that belong above it are inserted before it, the rest after it.
  function placeRows(ul, want, pinned) {
    if (!pinned || !want.includes(pinned)) {
      want.forEach((li, i) => { if (ul.children[i] !== li) ul.insertBefore(li, ul.children[i] || null); });
      return;
    }
    const at = Math.min([...ul.children].indexOf(pinned), want.length - 1);
    const rest = want.filter((li) => li !== pinned);
    for (const li of rest.slice(0, at)) ul.insertBefore(li, pinned);
    let prev = pinned;
    for (const li of rest.slice(at)) {
      if (prev.nextSibling !== li) ul.insertBefore(li, prev.nextSibling);
      prev = li;
    }
  }

  // ---- sorting ----
  const hintIds = () => (S.merger && S.lq ? S.qcat : [...S.sel].filter((id) => S.cats.has(id)));
  const effSort = () => (S.sort === 'value' && !S.vm.ok ? 'best' : S.sort);
  // Value is offered only when it can be computed; the page says why when not.
  function updateSortUi() {
    const eff = effSort();
    for (const b of sortBtns) {
      const on = b.dataset.sort === eff;
      b.setAttribute('aria-checked', on ? 'true' : 'false');
      b.tabIndex = on ? 0 : -1;
    }
    const v = sortGroup.querySelector('[data-sort="value"]');
    v.setAttribute('aria-disabled', S.vm.ok ? 'false' : 'true');
    v.title = S.vm.ok ? 'Value: points per 1 000 kr, best first' : `Value is not available: ${S.vm.why}`;
    if (S.vm.ok) $('sort-why').hidden = true;
  }
  // Sort group: click picks, arrow keys move the choice (radio group), a disabled Value says why.
  function sortStep(from, dir) {
    const ok = sortBtns.filter((b) => b.getAttribute('aria-disabled') !== 'true');
    return ok[(ok.indexOf(from) + dir + ok.length) % ok.length];
  }
  sortGroup.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-sort]');
    if (!b) return;
    if (b.getAttribute('aria-disabled') === 'true') {
      const w = $('sort-why');
      w.textContent = `Value sort is off: ${S.vm.why}`; w.hidden = false;
      say(w.textContent);
      return;
    }
    setSort(b.dataset.sort);
  });
  sortGroup.addEventListener('keydown', (e) => {
    const b = e.target.closest && e.target.closest('button[data-sort]');
    if (!b || e.ctrlKey || e.metaKey || e.altKey) return;
    const ok = sortBtns.filter((x) => x.getAttribute('aria-disabled') !== 'true');
    let to = null;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') to = sortStep(b.getAttribute('aria-disabled') === 'true' ? ok[ok.length - 1] : b, 1);
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') to = sortStep(b.getAttribute('aria-disabled') === 'true' ? ok[0] : b, -1);
    else if (e.key === 'Home') to = ok[0];
    else if (e.key === 'End') to = ok[ok.length - 1];
    else return;
    e.preventDefault(); e.stopPropagation();
    setSort(to.dataset.sort);
    to.focus();
  });
  function renderHint(rows, eff) {
    const h = $('sort-hint');
    let t = '';
    if (S.sort === 'value' && !S.vm.ok) t = `Value sort is off: ${S.vm.why}`;
    else if (eff !== 'best') {
      t = `Sorted over ${rows.length} loaded results — Load more for more`;
      if (eff === 'value') {
        const n = rows.filter((r) => { const a = S.analysed.get(r.id); return a && a.rank !== null && a.kind === S.vm.kind; }).length;
        const a0 = rows.map((r) => S.analysed.get(r.id)).find((a) => a && a.kind === S.vm.kind);
        t += ` · ${n} scored as ${PriceValue.KIND_LABEL[S.vm.kind] || 'one kind'} (${a0 && a0.lowerBetter ? 'lowest ' + a0.unit : 'highest ' + (a0 ? a0.unit : 'value')} first), ${rows.length - n} without a score last`;
      } else if (eff === 'disc_pct' || eff === 'disc_kr') {
        t += ` · ${rows.filter((r) => PriceValue.discOf(r).pct !== null).length} with a before-price, the rest last`;
      } else if (S.qsort !== eff) t += ` · Search again to ask the shops for ${eff === 'price_asc' ? 'cheapest' : 'dearest'} first`;
    }
    h.hidden = !t;
    h.textContent = t;
  }
  function setSort(id, quiet) {
    if (!SORT_IDS.includes(id)) return;
    S.sort = id; store.set('sort', id);
    if (!quiet) say(`Sort: ${SORT_LABEL[id]}`);
    if (S.lq) S.lq.sort = id;
    if (S.merger && !$('cands').hidden) { navReplace(S.lq); renderCands(); } else updateSortUi();
  }
  function cycleSort() {
    const ok = SORT_IDS.filter((id) => id !== 'value' || S.vm.ok);
    setSort(ok[(Math.max(0, ok.indexOf(S.sort)) + 1) % ok.length]);
  }
  function toggleBreak() {
    const li = S.list === $('cands-list') ? curItem() : null;
    if (!li) return;
    const id = Number(li.dataset.id);
    if (!li.querySelector('.vchip')) { say('No value score for this row'); return; }
    if (S.openV.has(id)) S.openV.delete(id); else S.openV.add(id);
    renderCands();
    say(S.openV.has(id) ? 'Score breakdown shown' : 'Score breakdown hidden');
  }

  // The line above an exact-code result and the button for what the shops returned besides.
  function renderExact(cl) {
    const line = $('exact-line'); const btn = $('others');
    const n = cl ? cl.other.length : 0;
    line.hidden = !cl;
    if (cl) line.textContent = S.showOthers ? `Showing the exact match for ${S.q.trim()}, then the other products the shops returned.` : `Showing the exact match for ${S.q.trim()}.`;
    btn.hidden = !cl || S.showOthers || n === 0;
    btn.textContent = `Show ${n} other product${n === 1 ? '' : 's'} the shops returned`;
  }
  function showOthers() {
    if (!S.exact || S.showOthers) return;
    S.showOthers = true;
    renderCands(); renderMore(); autoCheck();
    say('Other products shown');
  }

  function renderCands() {
    const ul = $('cands-list');
    const base = S.merger.view();
    S.analysed = new Map(base.map((r) => [r.id, PriceValue.analyseRow(r, hintIds())]));
    S.vm = PriceValue.valueMode(hintIds(), base.map((r) => S.analysed.get(r.id)));
    updateSortUi();
    const eff = effSort();
    const sortOpts = { analysed: S.analysed, kind: S.vm.kind };
    // A model-code or EAN search that some shop answered with the product itself: only that product (and its variant codes) is shown,
    // the rest of what the shops returned waits behind a button.
    const cl = S.qout ? null : PriceSeries.classify(base, S.q);
    S.exact = cl;
    let rows;
    if (cl) {
      const sorted = PriceValue.sortRows(base, eff, sortOpts);
      const ex = new Set(cl.exact); const va = new Set(cl.variant);
      const mark = (g, isVar) => {
        const lab = new Set(PriceSeries.variantChips(g, cl.cq, isVar));
        return lab.size ? { ...g, shops: g.shops.map((e) => (lab.has(e) ? { ...e, variant: true } : e)) } : g;
      };
      rows = [...sorted.filter((g) => ex.has(g)).map((g) => mark(g, false)), ...sorted.filter((g) => va.has(g)).map((g) => mark(g, true))];
      if (S.showOthers) {
        let rest = PriceValue.sortRows(seriesRows(sorted.filter((g) => !ex.has(g) && !va.has(g))), eff, sortOpts);
        if (eff === 'best') rest = PriceSeries.promote(rest, S.q);
        rows = rows.concat(rest);
      }
    } else {
      rows = PriceValue.sortRows(seriesRows(base), eff, sortOpts);
      if (eff === 'best' && S.q) rows = PriceSeries.promote(rows, S.q); // a searched model code: its row first, then its series
    }
    renderExact(cl);
    S.dispRows = rows;
    renderHint(rows, eff);
    const act = document.activeElement;
    const pinned = act && act !== document.body && ul.contains(act) ? act.closest('#cands-list > li') : null;
    const curLi = S.navigated ? items()[S.cur] : null;
    const want = [];
    for (const g of rows) {
      const lk = String(g.lk || g.id);
      let li = S.candLi.get(lk);
      if (!li) {
        li = el('li');
        li.tabIndex = -1;
        li.dataset.lk = lk;
        S.candLi.set(lk, li);
      }
      li.dataset.id = String(g.id);
      const an = S.analysed.get(g.id);
      const open = S.openV.has(g.id);
      const sig = candSig(g, an, open) + (g.series ? seriesSig(g.series) : '');
      if (li.dataset.sig !== sig) {
        const inner = act && act !== li && li.contains(act);
        fillCand(li, g, an, open); li.dataset.sig = sig;
        if (inner) li.focus({ preventScroll: true }); // the button that had the focus was replaced
      }
      want.push(li);
    }
    // a row that joined a series (or left it when Group sizes went off) is no longer wanted
    for (const li of [...ul.children]) if (!want.includes(li)) { S.candLi.delete(li.dataset.lk); li.remove(); }
    placeRows(ul, want, pinned);
    if (!want.length || $('cands').hidden) return;
    S.list = ul;
    setCur(curLi ? [...ul.children].indexOf(curLi) : 0, false);
  }

  function handleSearchLine(o) {
    if (o.advanced === true) QueryAdv.show(o);
    if (o.site && S.shopState.has(o.site)) {
      const st = S.shopState.get(o.site);
      if (o.status === 'ok') {
        st.state = 'ok'; st.more = o.more === true;
        if (o.brandBy === 'name') st.brandBy = true;
        const its = Array.isArray(o.items) ? o.items : [];
        st.n += its.length;
        S.merger.add(o.site, its);
        if (Array.isArray(o.brands) && o.brands.length) S.bfac.set(o.site, o.brands.filter((b) => Array.isArray(b) && typeof b[0] === 'string').map((b) => [b[0], Number(b[1]) || 0]));
        const bl = S.bload.get(o.site) || new Map();
        for (const it of its) if (it.brand) bl.set(it.brand, (bl.get(it.brand) || 0) + 1);
        S.bload.set(o.site, bl);
        updatePool();
      } else { st.state = STATE_TEXT[o.status] ? o.status : 'error'; st.more = false; st.retryS = o.status === 'blocked' ? Number(o.retry_in_s) || 0 : 0; }
      renderCands(); renderStatus(); renderMore();
    } else if (o.done) {
      for (const st of S.shopState.values()) if (st.state === 'wait') { st.state = 'error'; st.more = false; }
      S.loading = false;
      renderStatus(); renderMore();
    }
  }

  async function streamSearch(sites, offset, ctl) {
    S.loading = true;
    for (const site of sites) S.shopState.get(site).state = 'wait';
    renderStatus(); renderMore();
    try {
      const sp = { q: S.q, sites: sites.join(','), offset: String(offset), limit: String(S.pageSize) };
      if (S.qout) sp.out = '1';
      if (S.qcat.length) sp.cat = S.qcat.join(',');
      if (S.qbrand.length) sp.brand = S.qbrand.join(',');
      if (S.qsort) sp.sort = S.qsort;
      const res = await apiWait('/ui/api/search', sp, ctl.signal);
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(typeof body.error === 'string' ? body.error : 'The search failed.');
      }
      await readNdjson(res, handleSearchLine);
    } finally {
      if (!ctl.signal.aborted) {
        for (const st of S.shopState.values()) if (st.state === 'wait') { st.state = 'error'; st.more = false; }
        S.loading = false;
        renderStatus(); renderMore();
      }
    }
  }

  async function searchText(query, ctl) {
    S.q = query;
    S.qcat = [...S.sel].filter((id) => S.cats.has(id));
    S.qbrand = S.bsel.filter(brandOk).slice(0, BRAND_MAX);
    S.qsort = S.sort === 'price_asc' || S.sort === 'price_desc' ? S.sort : '';
    S.qout = S.out; S.pageSize = S.qout ? PAGE_OUT : PAGE;
    S.sites = S.shop === 'all' ? SHOP_IDS : [S.shop];
    S.merger = PriceMerge.createMerger();
    S.shopState = new Map(S.sites.map((s) => [s, { state: 'wait', more: false, n: 0 }]));
    S.candLi = new Map(); S.offset = 0; S.navigated = false; S.exact = null; S.showOthers = false;
    resetChecks();
    $('cands-list').replaceChildren();
    $('results').hidden = true; $('recent').hidden = true; $('cands').hidden = false;
    $('cands-h').textContent = `${S.qout ? 'Outlet copies' : 'Matches'} in ${S.sites.length > 1 ? 'all shops' : SHOP_NAME[S.sites[0]]}`;
    $('cat-line').textContent = S.qcat.length ? `Filtered: ${catSummary(S.qcat)}` : '';
    $('cat-line').hidden = !S.qcat.length;
    $('brand-line').textContent = S.qbrand.length ? `Filtered: ${S.qbrand.join(', ')}` : '';
    $('brand-line').hidden = !S.qbrand.length;
    QueryAdv.reset();
    // The brand list belongs to one query + categories: another query starts a new list (a checked brand stays checked).
    const ctx = [S.q.toLowerCase(), S.qcat.join(','), S.shop, S.qout ? 1 : 0].join('|');
    if (ctx !== S.bctx) { S.bctx = ctx; S.pool = new Map(); }
    S.bfac = new Map(); S.bload = new Map();
    renderBrands();
    say(`Searching ${S.sites.length > 1 ? 'all shops' : SHOP_NAME[S.sites[0]]}`);
    await streamSearch(S.sites, 0, ctl);
    if (ctl.signal.aborted) return;
    const rows = S.merger.view();
    // Rule: a checked brand survives a new query or category. When that finds nothing at all, the brands are unchecked and
    // the search is repeated once without them.
    if (!rows.length && S.qbrand.length && !S.bretry) {
      const dropped = S.qbrand.join(', ');
      S.bsel = []; if (S.lq) { S.lq.brand = []; navReplace(S.lq); }
      renderBrands();
      S.bretry = true;
      try { await searchText(query, ctl); } finally { S.bretry = false; }
      if (!ctl.signal.aborted && S.merger && S.merger.size() > 0) note(`Nothing found for ${dropped}: showing every brand.`);
      return;
    }
    if (!rows.length) {
      const states = [...S.shopState.values()].map((x) => x.state);
      $('cands').hidden = true;
      note(states.every((x) => x === 'no_category') ? 'No selected shop sells that category.' : states.every((x) => x === 'no_category' || x === 'no_outlet' || x === 'fast_only') ? (S.qout ? 'No selected shop can list outlet items here (Komplett has none; Elkjøp needs Fast Elkjøp).' : 'No selected shop can search this (Elkjøp needs Fast Elkjøp for a brand filter).') : S.qout && states.every((x) => x === 'not_found' || x === 'no_outlet' || x === 'fast_only') ? 'No outlet or demo items found.' : states.every((x) => x === 'blocked') ? 'The shops blocked the request.' : states.every((x) => x === 'timeout') ? 'The shops did not answer in time.' : states.some((x) => x === 'error') && !states.some((x) => x === 'not_found') ? 'The search failed.' : 'Nothing found.', true);
      q.focus();
      return;
    }
    say(`${rows.length} matches. Use the arrow keys and Enter to choose, L for more.`);
    autoCheck();
    // One shop, one hit, nothing more to show: go straight to the comparison.
    if (S.sites.length === 1 && rows.length === 1 && !S.shopState.get(S.sites[0]).more && !S.under) chooseGroup(rows[0].id);
  }

  async function loadMore() {
    if (!S.merger || S.loading || $('cands').hidden) return;
    const sites = S.sites.filter((s) => S.shopState.get(s).more);
    if (!sites.length) { say('No more results'); return; }
    S.offset += S.pageSize;
    const ctl = new AbortController(); S.ctl = ctl;
    const before = S.merger.size();
    cancelChecks();
    renderCands();
    await runSafe(() => streamSearch(sites, S.offset, ctl), ctl);
    if (!ctl.signal.aborted) { say(`${Math.max(0, S.merger.size() - before)} more matches`); autoCheck(); }
  }

  // ---- the way back: History API; the URL holds the list search (?q=...) and the open product (#/p/<code or site:id>) ----
  const histN = () => (history.state && Number.isInteger(history.state.n) ? history.state.n : 0);
  function urlOf(lq, spec) {
    let search = '';
    if (lq) {
      const p = new URLSearchParams({ q: lq.q });
      if (lq.shop && lq.shop !== 'all') p.set('shop', lq.shop);
      if (lq.cat.length) p.set('cat', lq.cat.join(','));
      if (lq.brand && lq.brand.length) p.set('brand', lq.brand.join(','));
      if (lq.sort && lq.sort !== 'best') p.set('sort', lq.sort);
      if (lq.pj) p.set('pj', '1');
      if (lq.fast === true) p.set('fast', '1'); else if (lq.fast === false) p.set('fast', '0'); // no param: the viewer's own setting
      if (lq.out) p.set('out', '1');
      if (lq.grp === false) p.set('grp', '0');
      if (lq.in && lq.in !== 'auto') p.set('in', lq.in);
      search = `?${p}`;
    }
    return location.pathname + search + (spec ? `#/p/${encodeURIComponent(spec)}` : '');
  }
  const here = () => location.pathname + location.search + location.hash;
  function navPush(lq, spec) {
    const u = urlOf(lq, spec);
    if (u === here()) return;
    try { history.pushState({ n: histN() + 1 }, '', u); } catch { /* no history: the page still works */ }
  }
  function navReplace(lq, spec) {
    try { history.replaceState({ ...(history.state || {}), n: histN() }, '', urlOf(lq, spec)); } catch { /* ignore */ }
  }
  function parseLoc() {
    const p = new URLSearchParams(location.search);
    const text = (p.get('q') || '').slice(0, 300);
    const m = /^#\/p\/(.+)$/.exec(location.hash);
    let spec = '';
    try { spec = m ? decodeURIComponent(m[1]) : ''; } catch { spec = ''; }
    const shop = p.get('shop');
    return {
      spec,
      lq: text.trim() ? {
        q: text, shop: shop && SHOP_NAME[shop] ? shop : 'all', cat: (p.get('cat') || '').split(',').filter(Boolean),
        brand: (p.get('brand') || '').split(',').map((x) => x.trim()).filter(brandOk).slice(0, BRAND_MAX),
        sort: SORT_IDS.includes(p.get('sort')) ? p.get('sort') : 'best', pj: p.get('pj') === '1', fast: p.get('fast') === '1' ? true : p.get('fast') === '0' ? false : null, out: p.get('out') === '1', grp: p.get('grp') !== '0', in: kinds.includes(p.get('in')) ? p.get('in') : 'auto',
      } : null,
    };
  }
  // The settings of a list search back into the form (not saved as the user's own defaults).
  function applySettings(lq) {
    q.value = lq.q;
    S.shop = lq.shop; shopSel.value = lq.shop;
    S.sel = new Set(lq.cat.filter((id) => S.cats.has(id)));
    if ($('cat-tree').children.length) renderTreeState();
    S.bsel = [...(lq.brand || [])]; renderBrands();
    S.sort = lq.sort; updateSortUi();
    S.pj = lq.pj; pjBox.checked = lq.pj;
    if (S.fastOk && lq.fast !== null) { S.fast = lq.fast; fastBox.checked = lq.fast; }
    S.out = lq.out === true; outBox.checked = S.out;
    S.grp = lq.grp !== false; updateGrpUi();
    S.in = lq.in;
    updateKindUi();
  }
  const bkeys = (a) => (a.brand || []).map((x) => x.toLowerCase()).sort();
  const sameSearch = (a, b) => a && b && JSON.stringify([a.q, a.shop, a.cat, bkeys(a), a.pj, a.fast, !!a.out, a.in || '']) === JSON.stringify([b.q, b.shop, b.cat, bkeys(b), b.pj, b.fast, !!b.out, b.in || '']);

  // The list stays in memory (its rows are only hidden) while a product is open.
  function holdList(id) {
    const li = id == null ? (S.list === $('cands-list') ? curItem() : null) : [...$('cands-list').children].find((x) => x.dataset.id === String(id) || x.querySelector(`.subrow[data-rid="${id}"]`));
    const y = window.scrollY;
    S.saved = { id: li ? Number(li.dataset.id) : null, lk: li ? li.dataset.lk : null, y };
    try { history.replaceState({ ...(history.state || {}), n: histN(), y, id: S.saved.id }, ''); } catch { /* ignore */ }
    $('cands').hidden = true; S.list = null; S.cur = -1;
  }
  function restoreList() {
    const sv = S.saved;
    S.saved = null;
    clearProduct(); note('');
    if (S.lq) applySettings(S.lq);
    $('cands').hidden = false; $('recent').hidden = true;
    const ul = $('cands-list');
    S.list = ul;
    renderStatus(); renderMore(); renderCands();
    const li = sv && sv.lk != null ? S.candLi.get(sv.lk) : null;
    if (li && li.parentElement === ul) {
      S.navigated = true;
      setCur([...ul.children].indexOf(li), false);
      window.scrollTo(0, sv.y);
      li.focus({ preventScroll: true });
    }
    say('Back to the results');
    autoCheck();
  }
  // asCode: show it as a looked-up code (also what a grocery row opens) instead of the shop comparison
  async function showProduct(spec, { asCode = false } = {}) {
    if (S.merger && !$('cands').hidden) holdList();
    if (!$('groc').hidden) holdGroceries(Math.max(0, S.cur));
    cancelChecks(); // an open product has the request slots; the list's checks go on when it is back
    clearProduct();
    const own = S.used && S.used.spec === spec ? S.used : null;
    S.pused = own ? own.by : null;
    S.pids = own ? own : null;
    const grocery = !!S.lq && S.lq.in === 'food' && detect(S.lq.q).kind === 'text';
    if ((asCode || grocery) && S.infoOk && /^\d{8,14}$/.test(spec) && isCode(spec)) { note(''); return showLookup(spec); }
    $('cands').hidden = true; $('recent').hidden = true;
    setBackLabel();
    const ctl = new AbortController(); S.pctl = ctl;
    await runSafe(async () => {
      const m = /^(elkjop|komplett|proshop|power):([A-Z\d]{3,20})(?::(\d{8,14}))?$/.exec(spec); // shop:article[:code to fall back on]
      if (/^\d{8,14}$/.test(spec) && isCode(spec)) return compare(spec, ctl);
      if (m) {
        note('Looking up the product...');
        const r = await lookup({ site: m[1], id: m[2] }, ctl.signal);
        note('');
        const code = r.product && r.product.ean ? r.product.ean.replace(/\D/g, '') : '';
        return !isCode(code) && m[3] && isCode(m[3]) ? compare(m[3], ctl) : fromProduct(r, ctl);
      }
      note('That product link is not valid.', true);
      return undefined;
    }, ctl);
  }
  async function chooseGroup(id) {
    const g = S.merger && S.merger.view().find((r) => r.id === id);
    if (!g) return;
    let pick = g.shops[0];
    // an outlet-only row is looked up through its NEW product: the code, else the shop's id of the new product
    if (g.outletOnly) { const site = ['power', 'proshop', 'elkjop'].find((s) => g.refs[s]); if (site) pick = { site, id: g.refs[site] }; }
    const code = g.ean.replace(/\D/g, '');
    let spec = code && isCode(code) ? code : `${pick.site}:${pick.id}`;
    // Elkjøp's outlet copies can carry an older barcode than the new product: its own article number finds the current one.
    if (g.outletOnly && g.refs.elkjop && code && isCode(code)) spec = `elkjop:${g.refs.elkjop}:${code}`;
    const by = new Map(); // each shop's cheapest outlet copy (g.copies is cheapest first)
    for (const c of g.copies) if (!by.has(c.shop)) by.set(c.shop, { price: c.price, url: c.url });
    S.used = { spec, by, ids: g.outletOnly ? {} : g.refs, listed: g.outletOnly ? {} : Object.fromEntries(g.shops.map((s) => [s.site, s])) };
    holdList(id);
    navPush(S.lq, spec);
    await showProduct(spec);
  }
  // ---- product details ("What is this?", info.js): own address ?info=<code> or ?info=&brand=&model= ----
  const info = ProductInfo.create({
    root: $('pinfo'),
    fetch: (params, signal) => S.ready.then(() => apiWait('/ui/api/info', params, signal)),
    read: readNdjson,
    say,
    copy,
    format: (code) => formatCode(code, S.ctype),
    search: (text) => { S.in = 'auto'; q.value = text; search(); }, // the button says shops
    back: () => goBack(),
  });
  // What a result row can be looked up by: its code, else brand and model.
  function detailsSpec(g) {
    const code = String(g.ean || '').replace(/\D/g, '');
    if (isCode(code)) return { code };
    const brand = String(g.brand || ''); const model = String(g.mpn || '');
    return ProductInfo.BRAND_OK.test(brand) && ProductInfo.MODEL_OK.test(model) ? { brand, model } : null;
  }
  const infoUrl = (spec) => `${location.pathname}?${new URLSearchParams(spec.code ? { info: spec.code } : { info: '', brand: spec.brand, model: spec.model })}`;
  function parseInfo() {
    const p = new URLSearchParams(location.search);
    if (!p.has('info')) return null;
    const code = (p.get('info') || '').replace(/[ -]/g, '');
    if (isCode(code)) return { code };
    const spec = detailsSpec({ brand: (p.get('brand') || '').trim(), mpn: (p.get('model') || '').trim() });
    return spec || { bad: true };
  }
  const UNDER = ['results', 'cands', 'recent'];
  // Puts the details over what is open. That view stays as it is, only hidden, so Back finds it unchanged.
  function showDetails(spec) {
    cancelChecks();
    info.open(spec);
  }
  function openDetails(spec, from) {
    if (!spec || info.isOpen()) return;
    spec = { ...spec, from: 'shops' }; // picked from a shop's list: it is electronics
    closeOutlet(false);
    const n = $('note');
    S.under = { url: here(), y: window.scrollY, focus: from || document.activeElement, shown: UNDER.filter((id) => !$(id).hidden), list: S.list, note: n.hidden ? null : { text: n.textContent, bad: n.classList.contains('bad') } };
    for (const id of UNDER) $(id).hidden = true;
    note(''); S.list = null;
    try { history.pushState({ n: histN() + 1 }, '', infoUrl(spec)); } catch { /* no history: the page still works */ }
    showDetails(spec);
  }
  function restoreUnder(u) {
    info.close();
    for (const id of u.shown) $(id).hidden = false;
    S.list = u.list;
    if (u.note) note(u.note.text, u.note.bad);
    if (S.list === $('cands-list')) { renderCands(); renderStatus(); renderMore(); autoCheck(); }
    if (u.noShop) showNoShop(S.digits);
    window.scrollTo(0, u.y);
    if (u.focus && u.focus.isConnected && u.focus.focus) u.focus.focus({ preventScroll: true });
    say('Back');
  }
  function showNoShop(digits) {
    note('No shop returned this product.', true);
    // only where the server has the details, and only while this product is still the one on screen
    S.ready.then(() => {
      if (!S.infoOk || S.under || S.digits !== digits || $('results').hidden || info.isOpen()) return;
      $('details').hidden = true;
      info.open({ code: digits, embedded: true });
    });
  }
  function detailsButton(from) {
    if (!$('results').hidden) { if (S.digits && !info.isOpen()) openDetails({ code: S.digits }, from); return; }
    const li = S.list === $('cands-list') ? curItem() : null;
    const g = li && S.merger.view().find((r) => r.id === Number(li.dataset.id));
    if (!g) return;
    const spec = detailsSpec(g);
    if (spec) openDetails(spec, li); else say('This product has no code or model to look it up with');
  }

  // Back to the list (or the start page) the product was opened from.
  function goBack() {
    if (histN() > 0) { history.back(); return; }
    const { lq } = parseLoc();
    try { history.replaceState({ n: 0 }, '', urlOf(lq)); } catch { /* ignore */ }
    route();
  }
  async function route() {
    const { lq, spec } = parseLoc();
    note('');
    const details = parseInfo();
    if (details) {
      resetView();
      if (details.bad) { note('That product link is not valid.', true); return undefined; }
      $('recent').hidden = true;
      return showDetails(details);
    }
    if (S.under) {
      const u = S.under; S.under = null;
      if (here() === u.url) return restoreUnder(u);
    }
    if (info.isOpen() && !info.embedded()) info.close();
    if (spec) {
      await S.ready;
      if (lq && !sameSearch(S.lq, lq)) { applySettings(lq); S.lq = lq; }
      return showProduct(spec);
    }
    if (lq) {
      if (S.saved && S.merger && sameSearch(S.lq, lq)) { S.lq.sort = lq.sort; S.lq.grp = lq.grp; return restoreList(); }
      if (S.gheld && sameSearch(S.lq, lq) && lq.q === S.gheld.q) return restoreGroceries();
      await S.ready;
      resetView();
      applySettings(lq);
      return search({ push: false });
    }
    resetView();
    q.value = '';
    updateKindUi();
    q.focus();
    return undefined;
  }

  async function fromProduct(r, ctl) {
    if (r.product && r.product.ean) {
      const d = r.product.ean.replace(/\D/g, '');
      if (isCode(d)) return compare(d, ctl);
      note('The shop page has no usable product code.', true);
      return undefined;
    }
    if (r.product) { note('The shop page has no product code, so the other shops cannot be searched.', true); return undefined; }
    note('Nothing found.', true);
    return undefined;
  }

  async function runSafe(fn, ctl) {
    try { await fn(); } catch (e) {
      if (ctl.signal.aborted) return;
      note(e && e.message ? e.message : 'Something went wrong.', true);
    }
  }

  // ---- search ----
  async function search(opts = {}) {
    const text = q.value;
    const d = detect(text);
    S.histIdx = -1;
    if (d.kind === 'empty') { q.focus(); return; }
    resetView();
    if (d.kind === 'error') { note(d.message, true); q.focus(); return; }
    remember(text.trim());
    updateKindUi();
    S.lq = { q: text.trim(), in: S.in, shop: S.shop, cat: [...S.sel].filter((id) => S.cats.has(id)), brand: S.bsel.filter(brandOk).slice(0, BRAND_MAX), sort: S.sort, pj: S.pj, fast: S.fastOk ? S.fast : null, out: S.out, grp: S.grp };
    if (opts.push === false) navReplace(S.lq); else navPush(S.lq);
    const ctl = new AbortController(); S.ctl = ctl;
    q.blur();
    await runSafe(async () => {
      await S.ready; // what the server offers decides the way
      if (ctl.signal.aborted) return undefined;
      if (d.kind === 'code') return S.infoOk ? showLookup(d.digits) : compare(d.digits, ctl);
      if (d.kind === 'text') return inFood() ? searchGroceries(d.query, ctl) : searchText(d.query, ctl);
      note('Looking up the product...');
      // An article number needs a shop: with "All shops" selected it is looked up at the first one.
      const site = S.shop === 'all' ? SHOP_IDS[0] : S.shop;
      const r = d.kind === 'article' ? await lookup({ site, id: d.id }, ctl.signal) : await lookup({ site: d.site, url: d.url }, ctl.signal);
      note('');
      if (r.product) return fromProduct(r, ctl);
      const why = { blocked: 'The shop blocked the request.', timeout: 'The shop did not answer in time.', error: 'The lookup failed.' }[r.status] || 'Nothing found.';
      note(why, true);
      q.focus();
      return undefined;
    }, ctl);
    if (!S.list && !$('note').hidden && !info.isOpen()) q.focus();
  }

  // ---- clipboard ----
  async function copy(text, what) {
    let ok = false;
    try { await navigator.clipboard.writeText(text); ok = true; } catch {
      try {
        const t = el('textarea'); t.value = text; t.style.position = 'fixed'; t.style.opacity = '0';
        document.body.append(t); t.select(); ok = document.execCommand('copy'); t.remove();
      } catch { ok = false; }
    }
    say(ok ? `Copied ${what}` : `Could not copy ${what}`);
    const foot = $('prod-foot');
    if (!$('results').hidden) foot.textContent = ok ? `Copied ${what}` : `Could not copy ${what}`;
  }

  function copyCode(e) {
    if (!S.digits) return;
    if (e) e.preventDefault();
    const f = formatCode(S.digits, S.ctype);
    copy(f.text, `${f.label} ${f.text}`);
  }
  function copyModel(e) {
    const m = curModel();
    if (!m) return;
    if (e) e.preventDefault();
    copy(m, `model ${m}`);
  }

  // ---- camera ----
  // The decoding lives in scan.js (native BarcodeDetector, or the self-hosted zxing fallback loaded on the first press).
  const cam = Scan.camera({
    video: $('video'),
    expandUpcE,
    onOpen: () => showScan(true),
    onClose: () => {
      showScan(false);
      const t = $('scan-torch'); t.hidden = true; t.setAttribute('aria-pressed', 'false');
      $('scan-ring').hidden = true; $('scan-caps').textContent = '';
    },
    onCaps: (c) => {
      $('scan-torch').hidden = !c.torch;
      $('scan-caps').textContent = `Camera: light \u2013 ${c.torch ? 'yes' : 'no'} \u00b7 tap to focus \u2013 ${c.focus ? 'yes' : 'no'}${c.focus ? ' (tap the picture)' : ''}`;
    },
    onCode: (val) => { q.value = val; search(); },
    onFail: (msg) => note(msg, true),
  });
  // The scanner is a full-screen dialog: the page behind is inert and does not scroll, and focus goes back where it was.
  let scanFrom = null; let scanBehind = [];
  function showScan(open) {
    $('scan').hidden = !open;
    document.documentElement.classList.toggle('scanning', open);
    if (open) {
      const a = document.activeElement;
      scanFrom = a && a !== document.body ? a : $('cam'); // iOS does not focus a tapped button
      scanBehind = [...document.body.children].filter((n) => n !== $('scan') && !n.inert);
      for (const n of scanBehind) n.inert = true;
      $('scan-stop').focus();
    } else {
      for (const n of scanBehind) n.inert = false;
      scanBehind = [];
      if (scanFrom) scanFrom.focus({ preventScroll: true });
      scanFrom = null;
    }
  }
  $('scan-torch').addEventListener('click', async () => {
    const b = $('scan-torch'); const want = b.getAttribute('aria-pressed') !== 'true';
    try { b.setAttribute('aria-pressed', String(await cam.torch(want))); } catch {
      b.hidden = true; b.setAttribute('aria-pressed', 'false'); note('The light could not be switched on for this camera.', true);
      $('scan-caps').textContent = 'The light could not be switched on for this camera.'; // the note is behind the scanner
      $('scan-stop').focus();
    }
  });
  let ringTimer = 0;
  $('video').addEventListener('click', (e) => {
    if (!cam.focusAt(e.clientX, e.clientY)) return;
    const v = $('video').getBoundingClientRect(); const ring = $('scan-ring');
    ring.style.left = `${e.clientX - v.left}px`; ring.style.top = `${e.clientY - v.top}px`; ring.hidden = false;
    clearTimeout(ringTimer); ringTimer = setTimeout(() => { ring.hidden = true; }, 700);
  });
  const stopScan = () => cam.stop();
  const startScan = () => cam.start();

  // ---- help overlay ----
  let helpFrom = null;
  function toggleHelp(open) {
    const h = $('help');
    const want = open === undefined ? h.hidden : open;
    if (want) { helpFrom = document.activeElement; h.hidden = false; $('help-close').focus(); }
    else { h.hidden = true; if (helpFrom && helpFrom.focus) helpFrom.focus(); helpFrom = null; }
  }

  // ---- settings ----
  function setShop(id) {
    S.shop = id; shopSel.value = id; store.set('shopsel', id);
    say(`Searching in ${SHOP_NAME[id]}`);
    filterSearchSoon(SHOP_NAME[id], true);
  }
  function setCtype(t) {
    S.ctype = t; ctypeSel.value = t; store.set('ctype', t);
    say(`Code type ${CTYPE_LABEL[t]}`);
    if (S.digits) renderHeader();
    info.render();
  }
  // ---- brand list: the brands of the current results (shop facets and loaded items), checkboxes, re-searches when changed ----
  // The pool only grows while the query and categories stay the same, so checking one brand does not shrink the list.
  function updatePool() {
    for (const site of S.sites) {
      const src = S.bfac.get(site) || [...(S.bload.get(site) || new Map())];
      for (const [name, n] of src) {
        if (!brandOk(name)) continue;
        const k = name.toLowerCase();
        const cur = S.pool.get(k);
        if (!cur) S.pool.set(k, { name, n, by: new Map([[site, n]]) });
        else { cur.by.set(site, Math.max(cur.by.get(site) || 0, n)); cur.n = [...cur.by.values()].reduce((a, b) => a + b, 0); }
      }
    }
    renderBrands();
  }
  const brandSummary = (names) => (names.length > 2 ? `${names.slice(0, 2).join(', ')} +${names.length - 2}` : names.join(', '));
  function renderBrandCount() {
    $('brand-count').textContent = S.bsel.length ? `${S.bsel.length} checked: ${brandSummary(S.bsel)}` : 'all';
    $('brand-clear').disabled = !S.bsel.length;
  }
  function renderBrands() {
    const ul = $('brand-list');
    const act = document.activeElement;
    const focusKey = act && ul.contains(act) && act.dataset ? act.dataset.key : null;
    const selKeys = new Set(S.bsel.map((b) => b.toLowerCase()));
    const all = [...S.pool.values()].sort((a, b) => b.n - a.n || (a.name < b.name ? -1 : 1));
    for (const b of S.bsel) if (!S.pool.has(b.toLowerCase())) all.push({ name: b, n: 0 });
    const f = S.bfilter.trim().toLowerCase();
    let shown;
    if (f) shown = all.filter((b) => b.name.toLowerCase().includes(f));
    else if (S.ball || all.length <= BRAND_TOP) shown = all;
    else shown = all.slice(0, BRAND_TOP).concat(all.slice(BRAND_TOP).filter((b) => selKeys.has(b.name.toLowerCase())));
    $('brand-find').hidden = all.length <= BRAND_TOP;
    const allBtn = $('brand-all');
    allBtn.hidden = all.length <= BRAND_TOP || Boolean(f);
    allBtn.textContent = S.ball ? `Show top ${BRAND_TOP}` : `Show all (${all.length})`;
    allBtn.setAttribute('aria-pressed', S.ball ? 'true' : 'false');
    ul.replaceChildren();
    for (const b of shown) {
      const li = el('li');
      const lab = el('label', 'brow');
      const box = el('input'); box.type = 'checkbox'; box.checked = selKeys.has(b.name.toLowerCase()); box.dataset.brand = b.name; box.dataset.key = b.name.toLowerCase();
      lab.append(box, el('span', 'bname', b.name));
      if (b.n) { const c = el('span', 'bn', String(b.n)); c.title = 'Listings in the shops'; lab.append(c); }
      li.append(lab);
      ul.append(li);
    }
    const e = $('brand-empty');
    const none = !shown.length;
    e.hidden = !none;
    e.textContent = none ? (f ? `No brand matches "${S.bfilter.trim()}".` : 'No brands yet: they are listed from the results of a text search.') : '';
    renderBrandCount();
    if (focusKey) { const nb = [...ul.querySelectorAll('input')].find((x) => x.dataset.key === focusKey); if (nb) nb.focus(); }
  }
  function brandSearchSoon() {
    clearTimeout(S.btimer);
    if ($('cands').hidden || !S.lq || !S.merger) return;
    S.btimer = setTimeout(() => { if (S.lq && !$('cands').hidden) { q.value = S.lq.q; search(); } }, 450);
  }
  // A shop / category / Fast Elkjøp / Outlet change reruns what is on screen after a short pause (one search for a run of
  // ticks). A list search runs again with the new settings; an open product runs its compare again (shop / Fast only).
  function filterSearchSoon(what, product) {
    clearTimeout(S.btimer);
    if (cam.active()) return;
    if (S.lq && S.merger && !$('cands').hidden) {
      S.btimer = setTimeout(() => {
        if (cam.active() || !S.lq || $('cands').hidden) return;
        say(`Searching again: ${what}`);
        q.value = S.lq.q; search();
      }, 600);
    } else if (product && S.digits && !$('results').hidden) {
      S.btimer = setTimeout(() => {
        const d = S.digits;
        if (!d || $('results').hidden || cam.active()) return;
        say(`Comparing again: ${what}`);
        showProduct(d, { asCode: info.lookup() });
      }, 600);
    }
  }
  function toggleBrand(name, on) {
    const k = name.toLowerCase();
    const i = S.bsel.findIndex((x) => x.toLowerCase() === k);
    if (on && i < 0) {
      if (S.bsel.length >= BRAND_MAX) { say(`At most ${BRAND_MAX} brands at once`); renderBrands(); return; }
      S.bsel.push(name);
    } else if (!on && i >= 0) S.bsel.splice(i, 1);
    renderBrandCount();
    say(`${name} ${on ? 'checked' : 'unchecked'}`);
    brandSearchSoon();
  }
  function clearBrands() { S.bsel = []; renderBrands(); say('Brands cleared'); brandSearchSoon(); }
  function openBrands() {
    const d = $('brand-panel');
    if (d.hidden || inFood()) return;
    d.open = true;
    const first = $('brand-list').querySelector('input') || (!$('brand-find').hidden && $('brand-filter')) || $('brand-panel').querySelector('summary');
    if (first) first.focus();
  }
  $('brand-list').addEventListener('change', (e) => { const b = e.target; if (b && b.dataset && b.dataset.brand) toggleBrand(b.dataset.brand, b.checked); });
  $('brand-list').addEventListener('keydown', (e) => {
    const boxes = [...$('brand-list').querySelectorAll('input')];
    const i = boxes.indexOf(e.target);
    if (i < 0 || e.ctrlKey || e.metaKey || e.altKey) return;
    let to = null;
    if (e.key === 'ArrowDown') to = boxes[Math.min(boxes.length - 1, i + 1)];
    else if (e.key === 'ArrowUp') to = boxes[Math.max(0, i - 1)];
    else if (e.key === 'Home') to = boxes[0];
    else if (e.key === 'End') to = boxes[boxes.length - 1];
    else if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); e.target.click(); return; }
    else return;
    e.preventDefault(); e.stopPropagation();
    if (to) to.focus();
  });
  $('brand-clear').addEventListener('click', clearBrands);
  $('brand-all').addEventListener('click', () => { S.ball = !S.ball; renderBrands(); say(S.ball ? 'Showing every brand' : `Showing the top ${BRAND_TOP}`); });
  $('brand-filter').addEventListener('input', () => { S.bfilter = $('brand-filter').value; renderBrands(); });
  $('brand-filter').addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); $('brand-filter').value = ''; S.bfilter = ''; renderBrands(); }
    else if (e.key === 'ArrowDown') { const f = $('brand-list').querySelector('input'); if (f) { e.preventDefault(); e.stopPropagation(); f.focus(); } }
  });

  // ---- category tree (ARIA tree with checkboxes: group boxes are tri-state) ----
  // "Headphones, Soundbars +2": the first two names, then how many more.
  function catSummary(ids) {
    const names = ids.map((id) => S.cats.get(id)).filter(Boolean);
    return names.length > 2 ? `${names.slice(0, 2).join(', ')} +${names.length - 2}` : names.join(', ');
  }
  const treeItems = () => [...$('cat-tree').querySelectorAll('[role="treeitem"]')];
  const visibleItems = () => treeItems().filter((li) => {
    for (let p = li.parentElement && li.parentElement.closest('[role="treeitem"]'); p; p = p.parentElement && p.parentElement.closest('[role="treeitem"]')) {
      if (p.getAttribute('aria-expanded') !== 'true') return false;
    }
    return true;
  });
  function renderTreeState() {
    for (const g of S.groups) {
      const li = $('cat-tree').querySelector(`[data-group="${g.id}"]`);
      if (!li) continue;
      const n = g.items.filter((c) => S.sel.has(c.id)).length;
      const state = n === 0 ? 'false' : (n === g.items.length ? 'true' : 'mixed');
      li.setAttribute('aria-checked', state);
      const box = li.querySelector(':scope > .crow input');
      box.checked = state === 'true'; box.indeterminate = state === 'mixed';
      for (const c of g.items) {
        const cli = li.querySelector(`[data-cat="${c.id}"]`);
        cli.setAttribute('aria-checked', S.sel.has(c.id) ? 'true' : 'false');
        cli.querySelector('input').checked = S.sel.has(c.id);
      }
    }
    const ids = [...S.sel];
    $('cat-count').textContent = ids.length ? `${ids.length} checked: ${catSummary(ids)}` : 'all';
    $('cat-clear').disabled = !ids.length;
  }
  function saveSel() {
    store.set('cats', [...S.sel].join(','));
    renderTreeState();
    if (!S.merger) { S.vm = PriceValue.valueMode(hintIds(), []); updateSortUi(); }
  }
  function toggleLeaf(id, on) {
    if (on === undefined ? S.sel.has(id) : !on) S.sel.delete(id); else S.sel.add(id);
    saveSel();
    say(`${S.cats.get(id)} ${S.sel.has(id) ? 'checked' : 'unchecked'}`);
    filterSearchSoon('categories changed');
  }
  function toggleGroup(gid, on) {
    const g = S.groups.find((x) => x.id === gid);
    if (!g) return;
    const all = g.items.every((c) => S.sel.has(c.id));
    const want = on === undefined ? !all : on;
    for (const c of g.items) { if (want) S.sel.add(c.id); else S.sel.delete(c.id); }
    saveSel();
    say(`${g.name} ${want ? 'checked' : 'unchecked'}`);
    filterSearchSoon('categories changed');
  }
  function clearSel() { S.sel.clear(); saveSel(); say('Categories cleared'); filterSearchSoon('categories cleared'); }
  function setExpanded(li, on) {
    if (li.getAttribute('aria-expanded') === null) return;
    li.setAttribute('aria-expanded', on ? 'true' : 'false');
    const t = li.querySelector(':scope > .crow .tog');
    if (t) { t.textContent = on ? '-' : '+'; t.setAttribute('aria-label', on ? 'Collapse' : 'Expand'); }
  }
  function focusTreeItem(li) {
    if (!li) return;
    for (const x of treeItems()) x.tabIndex = -1;
    li.tabIndex = 0; S.treeCur = li; li.focus();
  }
  function buildTree(groups) {
    const ul = $('cat-tree');
    ul.replaceChildren();
    const row = (item, name, kind, onBox) => {
      const r = el('div', 'crow');
      const tog = el('button', kind === 'group' ? 'tog' : 'tog none', kind === 'group' ? '+' : '');
      tog.type = 'button'; tog.tabIndex = -1; tog.setAttribute('aria-label', 'Expand');
      const box = el('input'); box.type = 'checkbox'; box.tabIndex = -1; box.setAttribute('aria-hidden', 'true');
      box.addEventListener('change', () => onBox(box.checked));
      r.append(tog, box, el('span', 'cname', name));
      // a click on the row toggles the box; the expander only opens and closes
      r.addEventListener('click', (e) => {
        if (e.target === box) return;
        if (e.target === tog) { setExpanded(item, item.getAttribute('aria-expanded') !== 'true'); return; }
        box.click();
      });
      item.append(r);
    };
    for (const g of groups) {
      const li = el('li');
      li.setAttribute('role', 'treeitem'); li.setAttribute('aria-expanded', 'false'); li.setAttribute('aria-checked', 'false');
      li.dataset.group = g.id; li.tabIndex = -1;
      li.setAttribute('aria-label', g.name);
      row(li, g.name_no && g.name_no !== g.name ? `${g.name} (${g.name_no})` : g.name, 'group', (on) => toggleGroup(g.id, on));
      const sub = el('ul'); sub.setAttribute('role', 'group');
      for (const c of g.items) {
        const cli = el('li');
        cli.setAttribute('role', 'treeitem'); cli.setAttribute('aria-checked', 'false'); cli.dataset.cat = c.id; cli.tabIndex = -1;
        cli.setAttribute('aria-label', c.name);
        row(cli, c.name_no && c.name_no !== c.name ? `${c.name} (${c.name_no})` : c.name, 'leaf', (on) => toggleLeaf(c.id, on));
        sub.append(cli);
      }
      li.append(sub);
      ul.append(li);
    }
    // groups holding a checked leaf start open
    for (const g of groups) if (g.items.some((c) => S.sel.has(c.id))) setExpanded(ul.querySelector(`[data-group="${g.id}"]`), true);
    renderTreeState();
    const first = ul.querySelector('[role="treeitem"]');
    if (first) { first.tabIndex = 0; S.treeCur = first; }
  }
  function treeKey(e) {
    const li = e.target.closest && e.target.closest('[role="treeitem"]');
    if (!li || e.target !== li) return;
    const vis = visibleItems();
    const i = vis.indexOf(li);
    const isGroup = li.dataset.group !== undefined;
    const open = li.getAttribute('aria-expanded') === 'true';
    let handled = true;
    switch (e.key) {
      case 'ArrowDown': focusTreeItem(vis[Math.min(vis.length - 1, i + 1)]); break;
      case 'ArrowUp': focusTreeItem(vis[Math.max(0, i - 1)]); break;
      case 'Home': focusTreeItem(vis[0]); break;
      case 'End': focusTreeItem(vis[vis.length - 1]); break;
      case 'ArrowRight':
        if (isGroup && !open) setExpanded(li, true);
        else if (isGroup) focusTreeItem(li.querySelector('[role="treeitem"]'));
        break;
      case 'ArrowLeft':
        if (isGroup && open) setExpanded(li, false);
        else if (!isGroup) focusTreeItem(li.parentElement.closest('[role="treeitem"]'));
        break;
      case ' ': case 'Enter':
        if (isGroup) toggleGroup(li.dataset.group); else toggleLeaf(li.dataset.cat);
        break;
      default: handled = false;
    }
    if (handled) { e.preventDefault(); e.stopPropagation(); }
  }
  function openCats() {
    const d = $('cat-panel');
    if (d.hidden || inFood()) return;
    d.open = true;
    focusTreeItem(S.treeCur && S.treeCur.isConnected ? S.treeCur : $('cat-tree').querySelector('[role="treeitem"]'));
  }
  function setFast(on) {
    if (!S.fastOk) return;
    S.fast = on; fastBox.checked = on; store.set('fast', on ? '1' : '0');
    say(`Fast Elkjøp ${on ? 'on' : 'off'}`);
    filterSearchSoon(`Fast Elkjøp ${on ? 'on' : 'off'}`, true);
  }
  function setOut(on) {
    S.out = on; outBox.checked = on; store.set('out', on ? '1' : '0');
    say(`Outlet only ${on ? 'on' : 'off'}`);
    filterSearchSoon(`Outlet only ${on ? 'on' : 'off'}`);
  }
  function setPj(on) {
    S.pj = on; pjBox.checked = on; store.set('pj', on ? '1' : '0');
    say(`Prisjakt ${on ? 'on' : 'off'}`);
  }

  // ---- outlet panel: every used / demo copy of one product, from the shops that have them ----
  const OUTLET_SHOPS = ['elkjop', 'power', 'proshop'];
  function closeOutlet(restore) {
    if (S.octl) S.octl.abort();
    S.octl = null;
    const o = $('outlet');
    if (o.hidden) return;
    o.hidden = true;
    S.ocopies = []; S.ocur = -1;
    $('outlet-list').replaceChildren(); $('outlet-status').replaceChildren();
    const from = S.ofrom; S.ofrom = null;
    if (restore && from && from.isConnected && from.focus) from.focus({ preventScroll: true });
  }
  // What the new product costs, for the saving column: the copy's own figure, else the same shop's, else the cheapest listed.
  function newPriceOf(c) {
    if (typeof c.newPrice === 'number') return c.newPrice;
    const row = S.orow;
    if (!row || row.outletOnly) return null;
    const same = row.shops.find((e) => e.site === c.shop);
    return same ? same.price : Math.min(...row.shops.map((e) => e.price));
  }
  function availText(c) {
    const bits = [];
    if (c.online === true) bits.push('Online');
    if (c.inStore === true || c.store) bits.push('In store');
    return bits.join(' + ') || 'Unknown';
  }
  function saving(c) {
    const np = newPriceOf(c);
    if (typeof np !== 'number' || np <= c.price) return null;
    return { kr: np - c.price, pct: Math.round((1 - c.price / np) * 100) };
  }
  function renderOutlet() {
    const st = $('outlet-status');
    st.replaceChildren();
    for (const site of OUTLET_SHOPS) {
      const s = S.ostate.get(site);
      if (!s) continue;
      const li = el('li', 'shopstate');
      li.append(el('span', `chip-name s-${site}`, SHOP_NAME[site]));
      const text = s.state === 'ok' ? `${s.n} ${s.n === 1 ? 'copy' : 'copies'}` : (STATE_TEXT[s.state] || 'error');
      li.append(el('span', 'chip-state', s.state === 'wait' ? 'searching' : text));
      st.append(li);
    }
    const ul = $('outlet-list');
    const keep = ul.querySelector('[aria-current="true"]');
    const keepKey = keep ? keep.dataset.key : '';
    const hadFocus = ul.contains(document.activeElement);
    ul.replaceChildren();
    const copies = [...S.ocopies].sort((a, b) => a.price - b.price);
    for (const c of copies) {
      const li = el('li');
      li.dataset.site = c.shop; li.dataset.key = `${c.shop}:${c.id}`; li.tabIndex = -1;
      const url = safeUrl(c.url);
      li.dataset.url = url;
      const row = el('div', 'row orow');
      const shop = cell('c-shop', 'Shop');
      shop.append(el('span', `chip-name s-${c.shop}`, SHOP_NAME[c.shop]));
      const store = cell('c-store', 'Store');
      store.append(el('span', c.store ? '' : 'none', c.store || (c.online === true ? 'Online' : '—')));
      const cond = cell('c-cond', 'Condition');
      cond.append(el('span', c.condition ? '' : 'none', c.condition || '—'));
      const price = cell('c-price', 'Price');
      price.append(el('span', 'now', money(c.price)));
      const sv = saving(c);
      const save = cell('c-save', 'Saving');
      if (sv) { save.append(el('span', 'pct', `−${money(sv.kr)}`), el('span', 'pct', `−${sv.pct}%`)); } else save.append(el('span', 'none', '—'));
      const av = cell('c-avail', 'Available');
      av.append(el('span', '', availText(c)));
      row.append(shop, store, cond, price, save, av, linkCell(url, `${SHOP_NAME[c.shop]} outlet copy`));
      li.append(row);
      li.setAttribute('aria-label', `${SHOP_NAME[c.shop]}, ${c.store || (c.online === true ? 'online' : 'no store')}, ${c.condition || 'condition not stated'}, ${money(c.price)}${sv ? `, saves ${money(sv.kr)} (${sv.pct}%)` : ''}, ${availText(c).toLowerCase()}`);
      ul.append(li);
    }
    const n = copies.length;
    const waiting = [...S.ostate.values()].some((s) => s.state === 'wait');
    $('outlet-foot').textContent = n ? `${n} ${n === 1 ? 'copy' : 'copies'}, cheapest first.` : (waiting ? '' : 'No outlet or demo copies found.');
    const at = keepKey ? copies.findIndex((c) => `${c.shop}:${c.id}` === keepKey) : -1;
    if (n) setOcur(at >= 0 ? at : Math.max(0, Math.min(S.ocur, n - 1)), hadFocus);
  }
  const ocells = () => [...$('outlet-list').children];
  function setOcur(i, focus) {
    const its = ocells();
    if (!its.length) return;
    S.ocur = Math.max(0, Math.min(its.length - 1, i));
    its.forEach((li, k) => { li.tabIndex = k === S.ocur ? 0 : -1; if (k === S.ocur) li.setAttribute('aria-current', 'true'); else li.removeAttribute('aria-current'); });
    if (focus) its[S.ocur].focus();
  }
  async function openOutlet(id, from) {
    const g = S.merger && S.merger.view().find((r) => r.id === id);
    if (!g) return;
    const code = g.ean && isCode(g.ean.replace(/\D/g, '')) ? g.ean.replace(/\D/g, '') : '';
    if (!code && !g.mpn) { say('This product has no code or model to look its outlet copies up with'); return; }
    if (S.octl) S.octl.abort();
    const ctl = new AbortController(); S.octl = ctl;
    S.orow = g; S.ocopies = []; S.ocur = -1;
    S.ostate = new Map(OUTLET_SHOPS.map((s) => [s, { state: 'wait', n: 0 }]));
    S.ofrom = from || document.activeElement;
    $('outlet-name').textContent = `${g.name}${g.mpn ? ` · ${g.mpn}` : ''}`;
    $('outlet').hidden = false;
    renderOutlet();
    $('outlet-close').focus();
    say('Looking for outlet copies');
    const p = {};
    if (code) p.ean = code;
    if (g.mpn) p.model = g.mpn;
    if (g.refs.elkjop) p.elk = g.refs.elkjop;
    if (g.refs.power) p.power = g.refs.power;
    if (g.refs.proshop) p.proshop = g.refs.proshop;
    try {
      const res = await api('/ui/api/outlet', p, ctl.signal);
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(typeof body.error === 'string' ? body.error : 'The outlet lookup failed.');
      }
      await readNdjson(res, (o) => {
        if (ctl.signal.aborted) return;
        if (o.site && S.ostate.has(o.site)) {
          const copies = o.status === 'ok' && Array.isArray(o.copies) ? o.copies : [];
          S.ostate.set(o.site, { state: o.status === 'ok' ? 'ok' : (STATE_TEXT[o.status] ? o.status : 'error'), n: copies.length });
          S.ocopies.push(...copies);
          renderOutlet();
          if (S.ocopies.length && $('outlet').contains(document.activeElement) && document.activeElement === $('outlet-close') && copies.length && S.ocopies.length === copies.length) setOcur(0, true);
        } else if (o.done) {
          for (const [k, s] of S.ostate) if (s.state === 'wait') S.ostate.set(k, { state: 'error', n: 0 });
          renderOutlet();
        }
      });
      if (!ctl.signal.aborted) say(S.ocopies.length ? `${S.ocopies.length} outlet copies` : 'No outlet copies found');
    } catch (e) {
      if (ctl.signal.aborted) return;
      for (const [k, s] of S.ostate) if (s.state === 'wait') S.ostate.set(k, { state: 'error', n: 0 });
      renderOutlet();
      $('outlet-foot').textContent = e && e.message ? e.message : 'The outlet lookup failed.';
    }
  }
  function outletKey(e) {
    if (e.key === 'Escape') { e.preventDefault(); closeOutlet(true); return; }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const li = ocells()[S.ocur] || null;
    if (e.key === 'Tab') {
      e.preventDefault();
      if (document.activeElement === $('outlet-close') && li) li.focus(); else $('outlet-close').focus();
      return;
    }
    if (e.target && e.target.tagName === 'BUTTON' && (e.key === 'Enter' || e.key === ' ')) return;
    if (e.key === 'ArrowDown' || e.key === 'j') { e.preventDefault(); setOcur(document.activeElement && document.activeElement.closest('#outlet-list > li') ? S.ocur + 1 : S.ocur, true); } else if (e.key === 'ArrowUp' || e.key === 'k') { e.preventDefault(); setOcur(document.activeElement && document.activeElement.closest('#outlet-list > li') ? S.ocur - 1 : S.ocur, true); } else if ((e.key === 'Enter' || e.key === 'o') && li && li.dataset.url) { e.preventDefault(); window.open(li.dataset.url, '_blank', 'noopener,noreferrer'); } else if (e.key === 'c' && li) {
      const c = S.ocopies.find((x) => `${x.shop}:${x.id}` === li.dataset.key);
      if (c) { e.preventDefault(); copy(String(c.price), `price ${c.price}`); }
    }
  }

  // ---- product table: sort the shops by clicking a heading (price, discount), and the History list ----
  S.rsort = null; // { key: 'price' | 'pct', dir: 1 | -1 } for the open product; null = the usual shop order
  const rowNum = (li, key) => {
    if (key === 'price') return li.dataset.price ? Number(li.dataset.price) : null;
    const p = li.querySelector('.pct');
    return p ? Number(p.textContent.replace(/[^\d.]/g, '')) : null;
  };
  function updateRowSortUi() {
    for (const b of $('thead').querySelectorAll('button[data-rs]')) {
      const key = b.dataset.rs;
      const on = S.rsort && S.rsort.key === key;
      b.setAttribute('aria-pressed', key === 'shop' ? String(!S.rsort) : String(!!on));
      const arr = b.querySelector('.arr');
      if (arr) arr.textContent = on ? (S.rsort.dir > 0 ? ' \u2191' : ' \u2193') : '';
      if (arr) b.title = `Sort by ${key === 'price' ? 'price' : 'discount'}${on ? (S.rsort.dir > 0 ? ': low to high (click for high to low)' : ': high to low (click for low to high)') : ''}`;
    }
  }
  function applyRowSort() {
    const ul = $('rows');
    if (!S.rsort) {
      const order = [...S.rows.values()].map((r) => r.li).concat(S.pjRow ? [S.pjRow.li] : []);
      if (order.length && order.some((li, i) => ul.children[i] !== li)) placeRows(ul, order, ul.contains(document.activeElement) ? document.activeElement.closest('#rows > li') : null);
      return;
    }
    const { key, dir } = S.rsort;
    const lis = [...ul.children];
    const cur = S.list === ul ? curItem() : null;
    const want = lis.map((li, i) => ({ li, i, n: rowNum(li, key) })).sort((a, b) => {
      if ((a.n === null) !== (b.n === null)) return a.n === null ? 1 : -1; // rows without the number go last
      return a.n === null || a.n === b.n ? a.i - b.i : (a.n - b.n) * dir;
    }).map((x) => x.li);
    if (want.every((li, i) => lis[i] === li)) return;
    const act = document.activeElement;
    placeRows(ul, want, act && ul.contains(act) ? act.closest('#rows > li') : null);
    if (cur) setCur([...ul.children].indexOf(cur), false);
  }
  function sortRows(key) {
    if (key === 'shop') S.rsort = null;
    else if (S.rsort && S.rsort.key === key) S.rsort = { key, dir: -S.rsort.dir };
    else S.rsort = { key, dir: key === 'price' ? 1 : -1 }; // price: cheapest first; discount: biggest first
    updateRowSortUi(); applyRowSort();
    say(S.rsort ? `Shops sorted by ${key === 'price' ? 'price' : 'discount'}, ${key === 'price' ? (S.rsort.dir > 0 ? 'low to high' : 'high to low') : (S.rsort.dir > 0 ? 'small to big' : 'big to small')}` : 'Shops in their usual order');
  }
  $('thead').addEventListener('click', (e) => { const b = e.target.closest('button[data-rs]'); if (b) sortRows(b.dataset.rs); });
  $('rows').addEventListener('click', (e) => {
    const b = e.target.closest('.copy-price');
    const li = b && b.closest('li');
    if (li && li.dataset.price) copy(li.dataset.price, `price ${li.dataset.price}`);
  });

  // History: the recent searches as a button list (the visible twin of the up arrow in the box).
  const histBtn = $('hist-btn'); const histPop = $('hist-pop');
  function renderHistBtn() { histBtn.disabled = S.recent.length === 0; if (!S.recent.length) closeHist(); }
  function closeHist(focus) {
    histPop.hidden = true; histBtn.setAttribute('aria-expanded', 'false');
    if (focus) histBtn.focus();
  }
  function openHist() {
    if (!S.recent.length) return;
    histPop.replaceChildren();
    for (const t of S.recent) {
      const li = el('li'); const b = el('button', '', t);
      b.type = 'button'; b.title = t;
      b.addEventListener('click', () => { closeHist(); q.value = t; search(); });
      li.append(b); histPop.append(li);
    }
    histPop.hidden = false; histBtn.setAttribute('aria-expanded', 'true');
    histPop.querySelector('button').focus();
  }
  histBtn.addEventListener('click', () => { if (histPop.hidden) openHist(); else closeHist(true); });
  histPop.addEventListener('keydown', (e) => {
    const bs = [...histPop.querySelectorAll('button')];
    const i = bs.indexOf(document.activeElement);
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeHist(true); }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); e.stopPropagation(); bs[(i + (e.key === 'ArrowDown' ? 1 : -1) + bs.length) % bs.length].focus(); }
    else if (e.key === 'Tab') closeHist();
  });
  document.addEventListener('click', (e) => { if (!histPop.hidden && !e.target.closest('#qbox')) closeHist(); });

  // ---- events ----
  $('search').addEventListener('submit', (e) => { e.preventDefault(); search(); });
  shopSel.addEventListener('change', () => setShop(shopSel.value));
  $('back').addEventListener('click', () => goBack());
  window.addEventListener('popstate', () => { stopScan(); route(); }); // the camera never stays over a page that changed
  ctypeSel.addEventListener('change', () => setCtype(ctypeSel.value));
  pjBox.addEventListener('change', () => setPj(pjBox.checked));
  $('cat-clear').addEventListener('click', clearSel);
  $('cat-tree').addEventListener('keydown', treeKey);
  $('cat-tree').addEventListener('focusin', (e) => {
    const li = e.target.closest && e.target.closest('[role="treeitem"]');
    if (li && e.target === li && li !== S.treeCur) { for (const x of treeItems()) x.tabIndex = -1; li.tabIndex = 0; S.treeCur = li; }
  });
  fastBox.addEventListener('change', () => setFast(fastBox.checked));
  outBox.addEventListener('change', () => setOut(outBox.checked));
  $('outlet-close').addEventListener('click', () => closeOutlet(true));
  $('outlet').addEventListener('click', (e) => { if (e.target === $('outlet')) closeOutlet(true); });
  $('outlet-list').addEventListener('click', (e) => {
    const li = e.target.closest('#outlet-list > li');
    if (li) setOcur([...$('outlet-list').children].indexOf(li), false);
  });
  $('help-btn').addEventListener('click', () => toggleHelp(true));
  $('help-close').addEventListener('click', () => toggleHelp(false));
  $('help').addEventListener('click', (e) => { if (e.target === $('help')) toggleHelp(false); });
  $('details').addEventListener('click', () => detailsButton($('details')));
  $('copy-code').addEventListener('click', () => copyCode());
  $('copy-model').addEventListener('click', () => copyModel());
  $('recent-clear').addEventListener('click', () => { S.recent = []; store.set('recent', '[]'); renderRecent(); q.focus(); });
  $('scan-stop').addEventListener('click', () => stopScan());
  $('rows').addEventListener('click', (e) => {
    const li = e.target.closest('li');
    if (li) setCur([...$('rows').children].indexOf(li), false);
  });
  $('prod-recheck').addEventListener('click', () => {
    const c = S.pcheck;
    if (c && !c.ctl.signal.aborted) autoProduct(c.digits, c.ctl, true).catch(() => {});
  });
  $('cands-list').addEventListener('click', (e) => {
    const li = e.target.closest('#cands-list > li');
    if (!li) return;
    const chip = e.target.closest('.szchip');
    if (chip) { serPick(li, Number(chip.dataset.size), true); return; }
    if (e.target.closest('.szmore')) { serToggle(li); return; }
    const sub = e.target.closest('.subrow');
    if (sub) { S.serSel.set(li.dataset.lk, Number(sub.dataset.size)); chooseGroup(Number(sub.dataset.rid)); return; }
    if (e.target.closest('.ochip')) { openOutlet(Number(li.dataset.id), li); return; }
    if (e.target.closest('.dbtn')) {
      const g = S.merger && S.merger.view().find((r) => r.id === Number(li.dataset.id));
      if (g) openDetails(detailsSpec(g), li);
      return;
    }
    const cb = e.target.closest('.chkbtn');
    if (cb) {
      const id = Number(li.dataset.id);
      const g = S.merger && S.merger.view().find((r) => r.id === id);
      if (g && cb.getAttribute('aria-disabled') !== 'true') startCheck(id, chkAskable(g));
      return;
    }
    if (e.target.closest('.vchip')) {
      const id = Number(li.dataset.id);
      if (S.openV.has(id)) S.openV.delete(id); else S.openV.add(id);
      renderCands();
      const again = S.candLi.get(li.dataset.lk);
      if (again) again.focus({ preventScroll: true });
      return;
    }
    chooseGroup(Number(li.dataset.id));
  });
  $('cands-list').addEventListener('focusin', (e) => {
    const li = e.target.closest && e.target.closest('#cands-list > li');
    if (li) { S.navigated = true; setCur([...$('cands-list').children].indexOf(li), false); }
  });
  $('grp').addEventListener('click', () => setGrp(!S.grp));
  $('more').addEventListener('click', () => loadMore());
  $('others').addEventListener('click', () => showOthers());
  $('rows').addEventListener('focusin', (e) => {
    const li = e.target.closest && e.target.closest('#rows > li');
    if (li) setCur([...$('rows').children].indexOf(li), false);
  });
  q.addEventListener('input', () => { S.histIdx = -1; updateKindUi(); });

  const isTyping = (t) => t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
  const inCheckbox = (t) => t && t.tagName === 'INPUT' && t.type === 'checkbox';

  function focusBox(select) { q.focus(); if (select) q.select(); }

  function activate() {
    const li = curItem();
    if (!li) return;
    if (S.list === $('cands-list')) { chooseGroup(Number(li.dataset.id)); return; }
    if (S.list === $('groc-list')) { chooseGrocery(li); return; }
    if (li.dataset.url) window.open(li.dataset.url, '_blank', 'noopener,noreferrer');
  }

  document.addEventListener('keydown', (e) => {
    const t = e.target;
    const help = !$('help').hidden;

    if (e.key === 'Escape') {
      if (help) { e.preventDefault(); toggleHelp(false); return; }
      if (!$('outlet').hidden) { e.preventDefault(); closeOutlet(true); return; }
      if (cam.active()) { e.preventDefault(); stopScan(); return; }
      if (t === q) {
        e.preventDefault();
        if (q.value) { q.value = ''; S.histIdx = -1; } else if (!$('results').hidden || !$('cands').hidden || !$('groc').hidden || info.lookup() || !$('note').hidden) resetView();
        return;
      }
      if ((!$('results').hidden || (info.isOpen() && !info.embedded())) && (!isTyping(t) || t.tagName === 'SELECT')) { e.preventDefault(); goBack(); return; }
      if (!isTyping(t) || t.tagName === 'SELECT') { e.preventDefault(); focusBox(true); return; }
      return;
    }
    if (!$('scan').hidden) return; // no shortcut acts on the page behind the scanner
    if (help) {
      if (e.key === 'Tab') { e.preventDefault(); $('help-close').focus(); }
      return;
    }
    if (!$('outlet').hidden) { outletKey(e); return; }
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'k') { e.preventDefault(); focusBox(true); return; }
    if (e.altKey && !e.ctrlKey && !e.metaKey) {
      const m = /^Digit([0-4])$/.exec(e.code);
      if (m) { e.preventDefault(); setShop(m[1] === '0' ? 'all' : SHOPS[Number(m[1]) - 1].id); return; }
      if (e.code === 'KeyS') { e.preventDefault(); cycleSort(); return; }
      if (e.code === 'KeyT') { e.preventDefault(); setCtype(CTYPES[(CTYPES.indexOf(S.ctype) + 1) % CTYPES.length]); return; }
      if (e.code === 'KeyP') { e.preventDefault(); setPj(!S.pj); return; }
      if (e.code === 'KeyG') { e.preventDefault(); setKind(S.in === 'food' ? 'auto' : 'food'); return; }
      if (e.code === 'KeyE') { e.preventDefault(); setFast(!S.fast); return; }
      if (e.code === 'KeyO') { e.preventDefault(); setOut(!S.out); return; }
      if (e.code === 'KeyC') { e.preventDefault(); openCats(); return; }
      if (e.code === 'KeyB') { e.preventDefault(); openBrands(); return; }
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (t && t.closest && t.closest('#cat-tree, #brand-list') && e.key !== '?' && e.key !== '/') return; // the tree and the brand list handle their own keys

    if (t === q) {
      if (e.key === 'ArrowUp' && (q.value === '' || S.histIdx >= 0)) {
        if (!S.recent.length) return;
        e.preventDefault();
        S.histIdx = Math.min(S.recent.length - 1, S.histIdx + 1);
        q.value = S.recent[S.histIdx];
        return;
      }
      if (e.key === 'ArrowDown') {
        if (S.histIdx >= 0) {
          e.preventDefault();
          S.histIdx -= 1;
          q.value = S.histIdx >= 0 ? S.recent[S.histIdx] : '';
          return;
        }
        if (S.list && items().length) { e.preventDefault(); setCur(S.cur < 0 ? 0 : S.cur, true); }
      }
      return;
    }
    if (isTyping(t) && !inCheckbox(t)) return;
    if (t && t.tagName === 'BUTTON' && (e.key === 'Enter' || e.key === ' ')) return;

    switch (e.key) {
      case '/': e.preventDefault(); focusBox(true); break;
      case '?': e.preventDefault(); toggleHelp(true); break;
      case 'ArrowDown': case 'j': if (S.list) { e.preventDefault(); setCur(S.navigated ? S.cur + 1 : Math.max(S.cur, 0), true); } break;
      case 'ArrowUp': case 'k': if (S.list) { e.preventDefault(); if (S.cur <= 0 && e.key === 'ArrowUp') focusBox(true); else setCur(S.navigated ? S.cur - 1 : Math.max(S.cur, 0), true); } break;
      case 'Enter': case 'o': if (S.list && (t === document.body || (t.parentElement && t.parentElement === S.list) || t.closest && t.closest('#rows, #cands-list, #groc-list'))) { e.preventDefault(); activate(); } break;
      case 'ArrowLeft': case 'ArrowRight': {
        const li = S.list === $('cands-list') ? curItem() : null;
        if (li && li.dataset.lk.startsWith('s:') && (t === document.body || t.closest('#cands-list')) && serStep(li, e.key === 'ArrowRight' ? 1 : -1)) e.preventDefault();
        break;
      }
      case ' ': {
        const li = S.list === $('cands-list') ? curItem() : null;
        if (li && li.dataset.lk.startsWith('s:') && t.parentElement === S.list) { e.preventDefault(); serToggle(li); }
        break;
      }
      case 'l':
        if (!$('cands').hidden && !$('more').hidden) { e.preventDefault(); loadMore(); }
        else if (!$('groc').hidden && !$('groc-more').hidden) { e.preventDefault(); moreGroceries(); }
        break;
      case 'c': { const li = curItem(); if (li && li.dataset.price) { e.preventDefault(); copy(li.dataset.price, `price ${li.dataset.price}`); } break; }
      case 'v': if (S.list === $('cands-list')) { e.preventDefault(); toggleBreak(); } break;
      case 's': if (S.list === $('cands-list') && curItem()) { e.preventDefault(); checkCurrent(); } break;
      case 'u': if (S.list === $('cands-list') && curItem()) { e.preventDefault(); openOutlet(Number(curItem().dataset.id), curItem()); } break;
      case 'Backspace': if (!$('results').hidden || (info.isOpen() && !info.embedded())) { e.preventDefault(); goBack(); } break;
      case 'i': e.preventDefault(); detailsButton(); break;
      // the open details have their own Copy buttons; the product behind them is not what is on screen
      case 'e': if (!info.isOpen() || info.embedded() || info.lookup()) copyCode(e); break;
      case 'm': if (!info.isOpen() || info.embedded() || info.lookup()) copyModel(e); break;
      default:
    }
  });

  // ---- start ----
  let camWarm = false;
  const warmCam = () => { if (!camWarm) { camWarm = true; Scan.preload(); } };
  Scan.watchCamera((ok) => {
    $('cam').hidden = !ok;
    // Without a usable BarcodeDetector the self-hosted decoder is fetched while the browser is idle (or on the first touch of the button).
    if (ok && !camWarm) { if (window.requestIdleCallback) requestIdleCallback(warmCam, { timeout: 4000 }); else setTimeout(warmCam, 2000); }
  });
  $('cam').addEventListener('pointerdown', warmCam);
  $('cam').addEventListener('touchstart', warmCam, { passive: true });
  $('cam').addEventListener('click', startScan);
  Scan.wedge({ q, search: () => search(), enabled: () => $('help').hidden && $('outlet').hidden && $('scan').hidden });
  // What the server offers: the category list and whether the direct Elkjøp path is enabled.
  async function loadConfig() {
    try {
      const res = await fetch('/ui/api/config', { credentials: 'same-origin', headers: { accept: 'application/json' } });
      if (!res.ok) return;
      const cfg = await res.json();
      const ver = typeof cfg.version === 'string' && /^[\w.+-]{1,24}$/.test(cfg.version) ? cfg.version : '';
      $('appver').textContent = ver ? `v${ver.replace(/^v/i, '')}` : '';
      $('appver').hidden = !ver;
      $('admin-link').hidden = cfg.admin !== true;
      const limits = cfg.limits;
      if (Number.isSafeInteger(limits?.autoRows) && limits.autoRows >= 0) autoRows = limits.autoRows;
      if (Number.isSafeInteger(limits?.requestsPerMinute)) {
        const rows = autoRows ? `Automatic shop checks cover up to ${autoRows} ${autoRows === 1 ? 'row' : 'rows'} per search.` : 'Automatic shop checks are off.';
        $('help-limits').hidden = false;
        $('help-limits').textContent = `${rows} The price page allows ${limits.requestsPerMinute} API ${limits.requestsPerMinute === 1 ? 'request' : 'requests'} per minute across all users.`;
      }
      S.infoOk = cfg.info === true;
      S.groceryOk = cfg.grocery === true;
      updateKindUi();
      if (Array.isArray(cfg.categories) && cfg.categories.length) {
        S.groups = cfg.categories.map((g) => ({ id: String(g.id), name: String(g.name), name_no: String(g.name_no || ''), items: (Array.isArray(g.items) ? g.items : []).map((c) => ({ id: String(c.id), name: String(c.name), name_no: String(c.name_no || '') })) }));
        for (const g of S.groups) for (const c of g.items) S.cats.set(c.id, c.name);
        S.sel = new Set((store.get('cats') || '').split(',').filter((id) => S.cats.has(id)));
        buildTree(S.groups);
        const panel = $('cat-panel');
        panel.hidden = false;
        panel.open = window.matchMedia && window.matchMedia('(min-width: 721px)').matches;
      }
      $('brand-panel').hidden = false;
      $('brand-panel').open = window.matchMedia && window.matchMedia('(min-width: 721px)').matches;
      S.fastOk = cfg.elkDirect === true;
      $('fast-field').hidden = !S.fastOk;
    } catch { /* the page works without it */ }
  }
  S.ready = loadConfig();
  updateSortUi();
  renderBrands();
  renderRecent();
  q.focus();
  // The address may hold a search (?q=...) and a product (#/p/...): run it, so a reload or a shared link lands where it was.
  try { history.replaceState({ n: histN() }, ''); } catch { /* ignore */ }
  S.ready.then(() => {
    S.vm = PriceValue.valueMode(hintIds(), []); updateSortUi();
    const { lq, spec } = parseLoc();
    if (parseInfo()) { route(); return; }
    if (spec) { if (lq) { applySettings(lq); S.lq = lq; } showProduct(spec); } else if (lq) { applySettings(lq); search({ push: false }); }
  });
})();
