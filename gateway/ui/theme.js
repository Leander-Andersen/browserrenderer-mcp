// Light, dark or the system's own colours. Loaded in the head without defer, so the page never flashes the wrong one.
// The choice is the cookie "theme" (light or dark; no cookie or anything else = System). CSS does the rest from data-theme on
// <html>, so System follows the device live. The buttons are built into #theme-ctl when the page has one.
(() => {
  'use strict';
  const MODES = [['system', 'System'], ['light', 'Light'], ['dark', 'Dark']];
  const YEAR = 31536000;

  function read() {
    let m = null;
    try { m = /(?:^|;\s*)theme=([^;]*)/.exec(document.cookie); } catch { /* cookies off */ }
    return m && (m[1] === 'light' || m[1] === 'dark') ? m[1] : 'system';
  }
  function save(mode) {
    const value = mode === 'system' ? '' : mode;
    const secure = location.protocol === 'https:' ? '; Secure' : '';
    try { document.cookie = `theme=${value}; Path=/; SameSite=Lax; Max-Age=${value ? YEAR : 0}${secure}`; } catch { /* cookies off: this page only */ }
  }

  let mode = read();
  function apply() {
    document.documentElement.setAttribute('data-theme', mode);
    const meta = document.querySelector('meta[name="color-scheme"]');
    if (meta) meta.setAttribute('content', mode === 'system' ? 'light dark' : mode);
    for (const b of document.querySelectorAll('#theme-ctl button')) b.setAttribute('aria-pressed', String(b.dataset.theme === mode));
  }
  function build() {
    const box = document.getElementById('theme-ctl');
    if (!box) return;
    for (const [id, label] of MODES) {
      const b = document.createElement('button');
      b.type = 'button'; b.dataset.theme = id; b.textContent = label;
      b.title = id === 'system' ? 'Colours as on this device' : `${label} colours`;
      b.addEventListener('click', () => { mode = id; save(id); apply(); });
      box.append(b);
    }
    apply();
  }

  apply();
  document.addEventListener('DOMContentLoaded', build);
  // a page brought back by Back keeps its old state; the choice may have changed since (price page <-> admin)
  window.addEventListener('pageshow', (e) => { if (e.persisted) { mode = read(); apply(); } });
})();
