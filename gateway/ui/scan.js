// Scanning for the price compare page, kept out of app.js:
//  1. camera(): reads EAN-13, EAN-8, UPC-A, UPC-E, ITF-14 and QR codes from the phone camera. The browser's BarcodeDetector is used
//     when there is one; otherwise the self-hosted pure-JS decoder /ui/zxing.min.js (@zxing/library, see README) is loaded on the first
//     press of the scan button. No WASM and no network fetch from elsewhere, so the page CSP (script-src 'self') stays as it is.
//  2. watchCamera(): tells the page whether a camera exists at all (no permission prompt) so the button can be shown or hidden.
//  3. createBurst()/wedge(): hardware keyboard-wedge scanners (USB / Bluetooth). They type digits ~1-10 ms apart and usually end with
//     Enter; people type > 50 ms apart. A burst of 8, 12, 13 or 14 digits becomes a search wherever the focus is.
// test/ui-scan.test.mjs covers all of it.
(() => {
  'use strict';

  const CFG = {
    GAP_MS: 50, // a longer pause between two keys starts a new burst (people are slower than this)
    AVG_MS: 100, // an Enter-ended burst must average under this per character
    QUIET_MS: 100, // silence after the last digit: a burst without Enter is judged now
    LENGTHS: [8, 12, 13, 14], // EAN-8, UPC-A, EAN-13, GTIN-14
    MAX_LEN: 16,
    FRAME_MS: 200, // camera decode rate, ~5 fps
    FRAME_W: 800, // frames are scaled down to this width before decoding
    ZXING_SRC: '/ui/zxing.min.js',
  };

  function gs1Valid(d) {
    let sum = 0;
    for (let i = d.length - 2, w = 3; i >= 0; i--, w = 4 - w) sum += Number(d[i]) * w;
    return (10 - (sum % 10)) % 10 === Number(d[d.length - 1]);
  }

  // ---- hardware scanners ----
  // Pure core. key(e) takes { key, target, ctrlKey, altKey, metaKey, repeat, isComposing } and returns true when the caller should
  // preventDefault + stopPropagation the key (only ever for the Enter/Tab that ends a burst that onScan took over).
  // onScan({ code, via: 'enter' | 'tab' | 'quiet', target, before }) -> true to take over the ending Enter/Tab.
  function createBurst({ onScan, now = () => performance.now(), setTimer = (f, ms) => setTimeout(f, ms), clearTimer = (t) => clearTimeout(t), cfg = {} }) {
    const c = { ...CFG, ...cfg };
    let digits = ''; let first = 0; let last = 0; let target = null; let before = ''; let timer = null;
    const reset = () => { digits = ''; target = null; before = ''; if (timer !== null) { clearTimer(timer); timer = null; } };
    const fastEnough = () => digits.length >= 2 && (last - first) / (digits.length - 1) < c.AVG_MS;
    const lengthOk = () => c.LENGTHS.includes(digits.length);
    const valueOf = (t) => (t && typeof t.value === 'string' ? t.value : '');
    function key(e) {
      if (e.ctrlKey || e.altKey || e.metaKey || e.isComposing) { reset(); return false; }
      const k = e.key;
      if (k === 'Shift') return false;
      if (e.repeat) { reset(); return false; }
      const t = now();
      if (typeof k === 'string' && k.length === 1 && k >= '0' && k <= '9') {
        if (digits && (t - last > c.GAP_MS || e.target !== target)) reset();
        if (!digits) { first = t; target = e.target; before = valueOf(e.target); }
        digits += k; last = t;
        if (digits.length > c.MAX_LEN) { reset(); return false; }
        if (timer !== null) clearTimer(timer);
        timer = setTimer(() => {
          timer = null;
          if (lengthOk() && fastEnough() && gs1Valid(digits)) { const s = { code: digits, via: 'quiet', target, before }; reset(); onScan(s); } else reset();
        }, c.QUIET_MS);
        return false;
      }
      if (k === 'Enter' || k === 'Tab') {
        const ok = digits && t - last <= c.QUIET_MS && lengthOk() && fastEnough();
        const s = ok ? { code: digits, via: k === 'Enter' ? 'enter' : 'tab', target, before } : null;
        reset();
        return s ? !!onScan(s) : false;
      }
      reset();
      return false;
    }
    return { key, reset };
  }

  const TEXT_TYPES = ['text', 'search', 'tel', 'url', 'email', 'number', 'password', ''];
  const isTextField = (t) => t && ((t.tagName === 'INPUT' && TEXT_TYPES.includes(t.type)) || t.tagName === 'TEXTAREA');

  // Wires a burst detector to the document. deps: { q (the search box), search(), enabled() }.
  // Where the scanner's digits went decides what happens:
  //  - the search box: the box is set to the clean code and searched (Enter is left to the form, so one search only);
  //  - another text field (brand filter ...): only a burst that ends with Enter/Tab is acted on: the digits are taken back out of
  //    the field (its old value restored), then the code is searched. Without an Enter nothing is touched;
  //  - a select, contenteditable or anything else that interprets typing: nothing happens;
  //  - no field (page body, a button, a checkbox): the code is searched, and the ending Enter does not click the focused button.
  function wedge(deps, cfg) {
    const { q } = deps;
    const burst = createBurst({
      cfg,
      onScan(s) {
        if (deps.enabled && !deps.enabled()) return false;
        const t = s.target;
        const run = () => { q.value = s.code; deps.search(); };
        if (t === q) { q.value = s.code; if (s.via === 'enter') return false; deps.search(); return false; }
        if (t && (t.tagName === 'SELECT' || t.isContentEditable)) return false;
        if (isTextField(t)) {
          if (s.via === 'quiet') return false;
          t.value = s.before;
          t.dispatchEvent(new Event('input', { bubbles: true }));
          run();
          return true;
        }
        run();
        return s.via !== 'quiet';
      },
    });
    document.addEventListener('keydown', (e) => {
      if (burst.key(e)) { e.preventDefault(); e.stopPropagation(); }
    }, true);
    return burst;
  }

  // ---- is there a camera? ----
  async function hasCamera() {
    const md = navigator.mediaDevices;
    if (!md || typeof md.getUserMedia !== 'function' || typeof md.enumerateDevices !== 'function') return false;
    try { return (await md.enumerateDevices()).some((d) => d.kind === 'videoinput'); } catch { return false; }
  }
  function watchCamera(cb) {
    const run = () => { hasCamera().then(cb, () => cb(false)); };
    run();
    const md = navigator.mediaDevices;
    if (md && md.addEventListener) md.addEventListener('devicechange', run);
    return run;
  }

  // ---- camera ----
  let zxingLoad = null;
  function loadZxing() {
    if (globalThis.ZXing) return Promise.resolve(globalThis.ZXing);
    if (!zxingLoad) {
      zxingLoad = new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = CFG.ZXING_SRC;
        s.onload = () => (globalThis.ZXing ? resolve(globalThis.ZXing) : reject(new Error('decoder missing')));
        s.onerror = () => reject(new Error('decoder not loaded'));
        document.head.append(s);
      }).catch((err) => { zxingLoad = null; throw err; });
    }
    return zxingLoad;
  }

  const WANT = ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'itf', 'qr_code'];

  async function nativeDecoder() {
    if (!('BarcodeDetector' in globalThis)) return null;
    const BD = globalThis.BarcodeDetector;
    const supported = BD.getSupportedFormats ? await BD.getSupportedFormats() : WANT;
    const formats = WANT.filter((f) => supported.includes(f));
    if (!formats.some((f) => f !== 'qr_code' && f !== 'itf')) return null; // no usable product-code support: use the fallback
    const det = new BD({ formats });
    return async (video) => {
      const found = await det.detect(video);
      return found.length ? { format: found[0].format, value: String(found[0].rawValue || '') } : null;
    };
  }

  // ImageData -> { format, value } | null, with the zxing global Z and a configured MultiFormatReader.
  function decodeImageData(Z, reader, img) {
    const px = img.data; const n = img.width * img.height;
    const lum = new Uint8ClampedArray(n);
    for (let i = 0, j = 0; i < n; i++, j += 4) lum[i] = (px[j] * 306 + px[j + 1] * 601 + px[j + 2] * 117) >> 10;
    const bitmap = new Z.BinaryBitmap(new Z.HybridBinarizer(new Z.RGBLuminanceSource(lum, img.width, img.height)));
    try {
      const r = reader.decodeWithState(bitmap);
      return { format: String(Z.BarcodeFormat[r.getBarcodeFormat()]).toLowerCase(), value: String(r.getText() || '') };
    } catch { return null; } finally { reader.reset(); }
  }

  function zxingReader(Z) {
    const hints = new Map();
    hints.set(Z.DecodeHintType.POSSIBLE_FORMATS, [Z.BarcodeFormat.EAN_13, Z.BarcodeFormat.EAN_8, Z.BarcodeFormat.UPC_A, Z.BarcodeFormat.UPC_E, Z.BarcodeFormat.ITF, Z.BarcodeFormat.QR_CODE]);
    hints.set(Z.DecodeHintType.TRY_HARDER, true);
    const reader = new Z.MultiFormatReader();
    reader.setHints(hints);
    return reader;
  }

  async function zxingDecoder() {
    const Z = await loadZxing();
    const reader = zxingReader(Z);
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    return async (video) => {
      const vw = video.videoWidth || video.width; const vh = video.videoHeight || video.height;
      if (!vw || !vh) return null;
      const w = Math.min(vw, CFG.FRAME_W); const h = Math.round(vh * (w / vw));
      canvas.width = w; canvas.height = h;
      ctx.drawImage(video, 0, 0, w, h);
      return decodeImageData(Z, reader, ctx.getImageData(0, 0, w, h));
    };
  }

  // The decoder for one camera session: the native BarcodeDetector, falling back to zxing for good on the first detect() error.
  async function makeDecoder() {
    let native = null;
    try { native = await nativeDecoder(); } catch { native = null; }
    if (!native) return zxingDecoder();
    let fallback = null;
    return async (video) => {
      if (!fallback) {
        try { return await native(video); } catch { fallback = zxingDecoder(); }
      }
      return (await fallback)(video);
    };
  }

  // iOS reports videoWidth 0 until loadedmetadata.
  function waitMeta(video, ms = 5000) {
    if (video.readyState >= 1 && video.videoWidth) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => { clearTimeout(t); video.removeEventListener('loadedmetadata', done); resolve(); };
      const t = setTimeout(done, ms);
      video.addEventListener('loadedmetadata', done);
    });
  }

  // Warms up the self-hosted decoder when the browser has no usable BarcodeDetector, so the first decode is not delayed.
  async function preload() {
    let native = null;
    try { native = await nativeDecoder(); } catch { native = null; }
    if (!native) loadZxing().catch(() => {});
  }

  // opts: { video, expandUpcE(d8) -> d12, onOpen(), onClose(), onCode(value, format), onFail(message) }
  // onClose runs whenever the camera has been released, by stop() or by itself (page hidden, error, a code found).
  function camera(opts) {
    let stream = null; let timer = 0; let busy = false; let gen = 0; let wasOpen = false;
    const release = (s) => { if (s) for (const t of s.getTracks()) t.stop(); };
    function stop() {
      gen++; busy = false;
      clearTimeout(timer);
      const s = stream; stream = null;
      release(s);
      opts.video.srcObject = null;
      if (wasOpen) { wasOpen = false; if (opts.onClose) opts.onClose(); }
    }
    const fail = (msg) => { stop(); if (opts.onFail) opts.onFail(msg); };
    async function start() {
      if (busy || stream) return;
      busy = true; const my = ++gen;
      const alive = () => my === gen;
      try {
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw Object.assign(new Error('no camera api'), { name: 'NotFoundError' });
        // getUserMedia must run inside the user gesture (iOS Safari refuses it after a long await), so it is called first, with no await
        // before it. The decoder (maybe a 360 KB script) loads meanwhile.
        let streamP;
        try { streamP = Promise.resolve(navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false })); } catch (e) { streamP = Promise.reject(e); }
        const decodeP = makeDecoder();
        decodeP.catch(() => {}); streamP.catch(() => {});
        const s = await streamP.catch((e) => { decodeP.catch(() => {}); throw e; });
        if (!alive()) { release(s); return; }
        stream = s; wasOpen = true;
        opts.video.srcObject = s;
        if (opts.onOpen) opts.onOpen();
        const v = opts.video;
        v.setAttribute('playsinline', ''); v.playsInline = true; v.muted = true;
        await v.play();
        if (!alive()) return;
        await waitMeta(v);
        if (!alive()) return;
        const decode = await decodeP;
        if (!alive()) return;
        busy = false;
        const tick = async () => {
          if (!alive() || !stream) return;
          try {
            const hit = await decode(opts.video);
            if (!alive()) return;
            if (hit && hit.value) {
              let val = hit.value.trim();
              if (hit.format === 'upc_e' && /^\d{8}$/.test(val) && opts.expandUpcE) val = opts.expandUpcE(val);
              stop();
              opts.onCode(val, hit.format);
              return;
            }
          } catch { /* try the next frame */ }
          timer = setTimeout(tick, CFG.FRAME_MS);
        };
        tick();
      } catch (err) {
        if (!alive()) return;
        const name = err && err.name;
        let msg = 'Could not open the camera.';
        if (name === 'NotAllowedError' || name === 'SecurityError') msg = 'Camera access was blocked. Allow the camera for this site in the browser settings and try again.';
        else if (name === 'NotFoundError' || name === 'OverconstrainedError') msg = 'No camera was found on this device.';
        else if (name === 'NotReadableError') msg = 'The camera is in use by another app.';
        else if (err && /decoder/.test(err.message || '')) msg = 'Could not load the barcode reader for this browser.';
        fail(msg);
      }
    }
    document.addEventListener('visibilitychange', () => { if (document.hidden && (stream || busy)) stop(); });
    return { start, stop, active: () => !!stream || busy };
  }

  globalThis.Scan = { CFG, gs1Valid, createBurst, wedge, hasCamera, watchCamera, camera, preload, loadZxing, zxingReader, decodeImageData };
})();
