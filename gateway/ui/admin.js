// Admin page. Plain DOM, no inline script or style (strict CSP). All text goes in through textContent.
(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  };
  const SOURCE = { default: 'default', env: 'env file', admin: 'admin override' };
  let noteTimer = null;
  let current = null;

  function note(text, bad) {
    const n = $('adm-note');
    clearTimeout(noteTimer);
    n.textContent = text;
    n.className = bad ? 'note bad' : 'note';
    n.hidden = !text;
    if (text && !bad) noteTimer = setTimeout(() => { n.hidden = true; }, 8000);
  }

  async function api(path, body) {
    const init = { credentials: 'same-origin', headers: { accept: 'application/json' } };
    if (body !== undefined) {
      init.method = 'POST';
      init.headers['content-type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    let res;
    try { res = await fetch(path, init); } catch { throw new Error('The gateway did not answer.'); }
    let data = null;
    try { data = await res.json(); } catch { /* not JSON */ }
    if (!res.ok) throw new Error((data && data.error) || (res.status === 403 ? 'Not allowed (your Access session may have expired; reload the page).' : `Request failed (${res.status}).`));
    return data;
  }

  const show = (v) => (v === null || v === undefined ? '' : typeof v === 'boolean' ? (v ? 'on' : 'off') : String(v));

  function renderStatus(s) {
    $('adm-ver').textContent = s.version ? `v${String(s.version).replace(/^v/i, '')}` : '';
    const dl = $('adm-status');
    dl.replaceChildren();
    const rows = [
      ['Version', s.version || 'unknown'],
      ['Uptime', fmtUptime(s.uptimeS)],
      ['Retail workers', s.pool ? `${s.pool.busy} busy of ${s.pool.workers} (${s.pool.connected} connected)` : 'n/a'],
      ['Retail queue', s.pool ? `${s.pool.queued} waiting` : 'n/a'],
      ['MCP sessions', s.sessions === null || s.sessions === undefined ? 'n/a' : String(s.sessions)],
    ];
    for (const [k, v] of rows) { dl.append(el('dt', '', k), el('dd', '', v)); }
    renderSources(s.sources || []);
    renderSaved(s.saved);
  }
  function renderSaved(v) {
    const p = $('adm-saved');
    p.hidden = !v;
    if (v) p.textContent = `Saved answers: ${v.entries}, ${(v.bytes / 1048576).toFixed(1)} MB. Answered from here: today ${v.hitsToday}, last 30 days ${v.hits30}.`;
  }
  const utc = (iso) => (typeof iso === 'string' ? iso.replace('T', ' ').replace(/\.\d+Z$/, 'Z') : '');
  function renderSources(sources) {
    const root = $('adm-sources');
    root.replaceChildren();
    for (const s of sources) {
      const card = el('div', 'source');
      card.dataset.source = s.id;
      const head = el('div', 'setting-head');
      const badges = el('span', 'badges');
      badges.append(el('span', s.on ? 'badge admin' : 'badge', s.on ? 'on' : 'off'));
      badges.append(el('span', s.configured ? 'badge' : 'badge pend', s.configured ? 'set up' : 'not set up'));
      if (s.paused) badges.append(el('span', 'badge pend', 'paused, limit reached'));
      head.append(el('h3', 'setting-name', s.label), badges);
      const dl = el('dl', 'kv');
      const rows = [
        ['Asked today', s.limit === null ? `${s.today} (no daily limit)` : `${s.today} of ${s.limit} allowed`],
        ['Found today', String(s.ok)],
        ['Not found today', String(s.notFound)],
      ];
      if (s.restricted) rows.push(['Restricted today', String(s.restricted)]);
      rows.push(
        ['Errors today', String(s.errors)],
        ['Hit rate, 30 days', s.answered30 ? `${Math.round((100 * s.found30) / s.answered30)} % (${s.found30} of ${s.answered30})` : 'no answers yet'],
        ['Last error', s.lastError ? `${s.lastError.message} (${utc(s.lastError.at)})` : 'none'],
      );
      for (const [k, v] of rows) dl.append(el('dt', '', k), el('dd', '', v));
      card.append(head, dl);
      root.append(card);
    }
  }
  function fmtUptime(sec) {
    if (typeof sec !== 'number') return 'n/a';
    const d = Math.floor(sec / 86400); const h = Math.floor((sec % 86400) / 3600); const m = Math.floor((sec % 3600) / 60);
    return `${d ? `${d}d ` : ''}${h || d ? `${h}h ` : ''}${m}m ${sec % 60}s`;
  }

  function renderPending(data) {
    const pend = data.settings.filter((s) => s.pending);
    $('adm-pending').hidden = !pend.length;
    $('adm-nopending').hidden = pend.length > 0;
    $('adm-restart').disabled = !pend.length;
    $('adm-pending-text').textContent = pend.length ? `Saved but not running yet: ${pend.map((s) => s.label).join(', ')}.` : '';
  }

  function renderSettings(data) {
    current = data;
    const root = $('adm-settings');
    root.replaceChildren();
    $('adm-envfile').textContent = data.envFile;
    let group = null;
    let box = null;
    for (const s of data.settings) {
      if (s.group !== group) {
        group = s.group;
        box = el('section', 'group');
        box.id = `adm-${group.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
        const head = el('div', 'sec-head');
        head.append(el('h2', '', group));
        box.append(head);
        root.append(box);
      }
      box.append(renderOne(s));
    }
    const ro = $('adm-readonly');
    ro.replaceChildren();
    for (const r of data.readonly) ro.append(el('dt', '', r.env), el('dd', '', r.value));
    renderPending(data);
  }

  function renderOne(s) {
    const wrap = el('div', 'setting');
    wrap.dataset.env = s.env;
    const head = el('div', 'setting-head');
    const lab = el('label', 'setting-name', s.label);
    const id = `f-${s.env}`;
    lab.htmlFor = id;
    const badges = el('span', '');
    const src = el('span', `badge ${s.source}`, SOURCE[s.source]);
    badges.append(src, document.createTextNode(' '));
    if (s.restart) badges.append(el('span', 'badge restart', 'needs restart'), document.createTextNode(' '));
    if (s.pending) badges.append(el('span', 'badge pend', 'saved, not running yet'));
    head.append(lab, badges);
    wrap.append(head, el('div', 'setting-env', s.env), el('p', 'help', s.help));

    const form = el('form', 'setting-form');
    form.noValidate = true;
    let input;
    if (s.type === 'enum') {
      input = el('select');
      for (const v of s.values) { const o = el('option', '', v); o.value = v; input.append(o); }
      input.value = s.saved;
    } else if (s.type === 'bool') {
      input = el('select');
      for (const v of ['on', 'off']) { const o = el('option', '', v); o.value = v; input.append(o); }
      input.value = s.saved ? 'on' : 'off';
    } else {
      input = el('input');
      input.type = 'text';
      input.inputMode = 'numeric';
      input.autocomplete = 'off';
      input.spellcheck = false;
      input.value = String(s.saved);
    }
    input.id = id;
    const save = el('button', 'primary', 'Save');
    save.type = 'submit';
    const reset = el('button', 'secondary', 'Reset to file value');
    reset.type = 'button';
    reset.disabled = s.source !== 'admin';
    reset.title = s.source === 'admin' ? `Remove the override and use ${show(s.envValue ?? s.default)} (${s.envValue === null ? 'default' : 'env file'})` : 'No admin override to remove';
    form.append(input, save, reset);
    wrap.append(form);
    const err = el('p', 'err');
    err.setAttribute('role', 'alert');
    err.hidden = true;
    wrap.append(err);
    const meta = [`default ${show(s.default)}`, `env file ${s.envValue === null ? 'not set' : show(s.envValue)}`, `running ${show(s.running)}`];
    if (s.type === 'int') meta.push(`range ${s.min} to ${s.max}`);
    wrap.append(el('p', 'meta', meta.join(' | ')));

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      err.hidden = true;
      let value = input.value;
      if (s.type === 'int') {
        if (!/^\d{1,16}$/.test(value.trim())) { err.textContent = `${s.label} must be a whole number between ${s.min} and ${s.max}.`; err.hidden = false; return; }
        value = Number(value.trim());
      } else if (s.type === 'bool') value = value === 'on';
      if (value === s.saved) { note(`${s.label}: no change.`); return; } // nothing to send
      save.disabled = true;
      try {
        const data = await api('/admin/api/set', { setting: s.env, value });
        renderSettings(data);
        refresh(false);
        note(data.unchanged ? `${s.label}: no change.` : `${s.label} saved.${s.restart ? ' It applies after a restart.' : ''}`);
      } catch (ex) { err.textContent = ex.message; err.hidden = false; note(ex.message, true); } finally { save.disabled = false; }
    });
    reset.addEventListener('click', async () => {
      err.hidden = true;
      reset.disabled = true;
      try {
        const data = await api('/admin/api/reset', { setting: s.env });
        renderSettings(data);
        refresh(false);
        note(`${s.label} reset to the ${data.settings.find((x) => x.env === s.env).source === 'env' ? 'env file' : 'default'} value.`);
      } catch (ex) { err.textContent = ex.message; err.hidden = false; note(ex.message, true); }
    });
    return wrap;
  }

  function renderLog(changes) {
    const body = $('adm-log');
    body.replaceChildren();
    $('adm-log-empty').hidden = changes.length > 0;
    for (const c of changes) {
      const tr = el('tr');
      const t = utc(c.time);
      tr.append(el('td', 'mono', t), el('td', '', show(c.email)), el('td', '', show(c.action)), el('td', 'mono', show(c.setting)), el('td', 'mono', show(c.old)), el('td', 'mono', show(c.new)));
      body.append(tr);
    }
  }

  async function refresh(withSettings = true) {
    try {
      const [st, ch] = await Promise.all([api('/admin/api/status'), api('/admin/api/changes')]);
      renderStatus(st);
      renderLog(ch.changes || []);
      if (withSettings) renderSettings(await api('/admin/api/settings'));
    } catch (ex) { note(ex.message, true); }
  }

  // After "Apply and restart" or "Restart gateway": wait until the gateway answers again with a new start time.
  async function restart(btn) {
    if (!window.confirm('Restart the gateway now? Open MCP sessions and running lookups are dropped.')) return;
    let before = null;
    try { before = (await api('/admin/api/status')).startedAt; } catch { /* keep going */ }
    btn.disabled = true;
    try { await api('/admin/api/restart', {}); } catch (ex) { note(ex.message, true); btn.disabled = false; return; }
    note('Restarting the gateway. This page reloads the settings when it is back.');
    const t0 = Date.now();
    const tick = async () => {
      if (Date.now() - t0 > 120000) { note('The gateway has not come back after 2 minutes. Check "systemctl status browserrenderer-gateway".', true); return; }
      try {
        const st = await api('/admin/api/status');
        if (before === null || st.startedAt !== before) { btn.disabled = false; await refresh(true); note(`The gateway is back (v${String(st.version || '').replace(/^v/i, '')}).`); return; }
      } catch { /* still down */ }
      setTimeout(tick, 2000);
    };
    setTimeout(tick, 3000);
  }

  $('adm-refresh').addEventListener('click', () => refresh(true));
  $('adm-restart').addEventListener('click', () => restart($('adm-restart')));
  $('adm-restart-idle').addEventListener('click', () => restart($('adm-restart-idle')));
  refresh(true);
})();
