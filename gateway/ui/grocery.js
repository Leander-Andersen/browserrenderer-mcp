// Groceries: the price table of one product and the list of a search by name. Loaded before app.js.
//   Grocery.dateText(date, now)         'today', 'yesterday', '14 Apr 2023' or '' (pure)
//   Grocery.cheapest(prices)            the lowest price that is not old, or null (pure)
//   Grocery.renderPrices(node, state)   state = { waiting, failed, prices, money }
//   Grocery.list(deps)                  the result list of a name search (kept in the page while a product is open)
// Everything shown comes from outside: textContent only, links only over https.
(function (root) {
  'use strict';

  const PAGES = 20; // the server's limit
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  const priced = (p) => typeof p.price === 'number' && Number.isFinite(p.price);
  // The server says which prices are old; only a current one can be called the cheapest.
  const cheapest = (prices) => {
    const now = prices.filter((p) => priced(p) && !p.old).map((p) => p.price);
    return now.length ? Math.min(...now) : null;
  };
  // A price's date ('YYYY-MM-DD') in plain words; the days are the viewer's own.
  function dateText(date, now) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date || '');
    if (!m || !MONTHS[m[2] - 1]) return '';
    const day = new Date(now);
    const days = Math.round((Date.UTC(day.getFullYear(), day.getMonth(), day.getDate()) - Date.UTC(+m[1], m[2] - 1, +m[3])) / 86400000);
    if (days === 0) return 'today';
    if (days === 1) return 'yesterday';
    return `${+m[3]} ${MONTHS[m[2] - 1]} ${m[1]}`;
  }

  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  };
  const https = (u) => { try { const x = new URL(u); return x.protocol === 'https:' ? x.href : ''; } catch { return ''; } };

  // A price's day as a <time>, or null without one.
  function dateNode(date) {
    const when = dateText(date, Date.now());
    if (!when) return null;
    const t = el('time', '', when);
    t.dateTime = date;
    t.title = date;
    return t;
  }

  function priceRow(p, min, money) {
    const li = el('li', p.old ? 'gprice old' : 'gprice');
    const store = el('span', 'gp-store', String(p.store || 'Unknown store'));
    if (priced(p) && !p.old && p.price === min) { li.classList.add('best'); store.append(' ', el('span', 'tag', 'Cheapest')); }
    const price = el('span', 'gp-price');
    if (priced(p)) price.append(el('span', 'now', money(p.price)));
    else price.append(el('span', 'gp-none', 'sold here, no price'));
    li.append(store, price);
    const meta = el('span', 'gp-meta');
    const when = dateNode(p.date);
    if (when) meta.append(when);
    if (typeof p.unitPrice === 'number') meta.append(`${when ? ' · ' : ''}Unit price ${money(p.unitPrice)}`);
    if (meta.childNodes.length) li.append(meta);
    const href = https(p.url);
    if (href) {
      const a = el('a', 'open gp-link', 'Open');
      a.href = href; a.target = '_blank'; a.rel = 'noopener noreferrer';
      a.setAttribute('aria-label', `Open ${p.store || 'store'} page`);
      li.append(a);
    }
    return li;
  }

  // The rows come ordered from the server: current prices cheapest first, then old ones, then those without a price.
  function renderPrices(node, { waiting, failed, prices, money }) {
    node.replaceChildren();
    node.append(el('h3', 'pinfo-h', 'Grocery prices'));
    if (waiting) { node.append(el('p', 'gp-state gp-wait', 'Looking for prices')); return; }
    const rows = Array.isArray(prices) ? prices.filter((p) => p && typeof p === 'object') : [];
    if (!rows.length) { node.append(el('p', 'gp-state', failed ? 'Grocery prices could not be fetched.' : 'No grocery price found')); return; }
    const min = cheapest(rows);
    const ul = el('ul', 'gprices');
    ul.setAttribute('aria-label', 'Grocery prices');
    for (const p of rows) ul.append(priceRow(p, min, money));
    node.append(ul);
  }

  const WHY = { not_found: 'Nothing found.', setup: 'The grocery search is not set up.', off: 'The grocery search is turned off.', limit: 'The grocery search has reached its limit, try again later.' };

  // deps: { section, list, more, foot, fetch(params, signal) -> Response, money(n), say(text) }
  function list(deps) {
    let q = ''; let page = 0; let busy = false;
    const row = (item) => {
      const li = el('li');
      li.tabIndex = -1;
      li.dataset.code = String(item.code || '').replace(/\D/g, '');
      const d = el('div', 'gitem');
      const name = String(item.name || '(no name)');
      const brand = String(item.brand || '');
      const price = typeof item.price === 'number' ? deps.money(item.price) : '';
      const store = String(item.store || '');
      const at = price && store ? `at ${store}` : store;
      const when = price ? dateNode(item.date) : null;
      if (item.old) li.className = 'old';
      d.append(el('span', 'gi-name', name));
      if (brand) d.append(el('span', 'gi-brand', brand));
      if (price) d.append(el('span', 'gi-price', price));
      if (at || when) {
        const meta = el('span', 'gi-store', at);
        if (when) meta.append(at ? ' · ' : '', when);
        d.append(meta);
      }
      li.append(d);
      li.setAttribute('aria-label', [name, brand, price, at, when && when.textContent].filter(Boolean).join(', '));
      return li;
    };
    const renderMore = (more) => {
      deps.more.hidden = !more;
      deps.more.textContent = busy ? 'Searching' : 'Load more';
      deps.more.setAttribute('aria-disabled', String(busy));
    };
    // One page. -> '' or the sentence that says why there is nothing.
    async function load(n, signal) {
      busy = true;
      renderMore(n > 1);
      try {
        const res = await deps.fetch({ q, page: String(n) }, signal);
        const body = await res.json().catch(() => ({}));
        if (signal.aborted) return '';
        busy = false;
        if (!res.ok) throw new Error(typeof body.error === 'string' ? body.error : 'The grocery search failed.');
        const items = Array.isArray(body.items) ? body.items : [];
        if (body.status !== 'ok' || (!items.length && n === 1)) {
          renderMore(n > 1);
          return WHY[body.status === 'ok' ? 'not_found' : body.status] || 'The grocery search failed.';
        }
        page = n;
        deps.list.append(...items.map(row));
        const more = body.more === true && n < PAGES;
        renderMore(more);
        deps.foot.textContent = more ? '' : 'No more results.';
        return '';
      } catch (e) {
        if (signal.aborted) return '';
        busy = false;
        renderMore(n > 1);
        throw e;
      }
    }
    function reset() {
      q = ''; page = 0; busy = false;
      deps.section.hidden = true;
      deps.list.replaceChildren();
      deps.foot.textContent = '';
      renderMore(false);
    }
    return {
      reset,
      search(text, signal) {
        reset();
        q = text;
        deps.section.hidden = false;
        deps.say('Searching groceries');
        return load(1, signal);
      },
      async more(signal) {
        if (busy || deps.more.hidden) return '';
        const had = deps.list.children.length;
        const why = await load(page + 1, signal);
        if (!why && !signal.aborted) deps.say(`${deps.list.children.length - had} more matches`);
        return why;
      },
    };
  }

  root.Grocery = { dateText, cheapest, renderPrices, list };
}(typeof window !== 'undefined' ? window : globalThis));
