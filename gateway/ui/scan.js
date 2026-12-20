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
    WAIT_MS: 70, // pause between two decode attempts (the next one only starts after the last one finished)
    FRAME_W: 800, // the decoded band is scaled down to this width
    BAND: 0.4, // the decoded band is the middle 40% of the visible picture; the aim box on the page shows the same band
    TRY_HARDER_EVERY: 2, // zxing TRY_HARDER on every 2nd frame
    QR_EVERY: 3, // the QR pass on every 3rd frame
    ZXING_SRC: '/ui/zxing.min.js',
    WORKER_SRC: '/ui/scan-worker.js',
  };
  // The version the page was loaded with (?v=hash on this script), passed on to the worker so it is never an older one.
  const SELF_V = (() => {
    try { const m = /[?&]v=([0-9a-f]+)/.exec(document.currentScript.src); return m ? m[1] : ''; } catch { return ''; }
  })();

  // Pure: the part of the video frame that is decoded. The video is shown with object-fit: cover in a view of viewW x viewH, so only
  // part of the frame is visible; the band is the full frame width and `band` of the visible height, centred.
  // Returns integer { x, y, w, h } in video pixels.
  function cropRect(vw, vh, viewW, viewH, band = CFG.BAND) {
    let visW = vw; let visH = vh;
    if (viewW > 0 && viewH > 0) {
      const scale = Math.max(viewW / vw, viewH / vh);
      visW = Math.min(vw, viewW / scale); visH = Math.min(vh, viewH / scale);
    }
    const y0 = (vh - visH) / 2;
    const h = Math.max(1, Math.round(visH * band));
    const y = Math.round(y0 + (visH - h) / 2);
    // Across, the whole frame width is decoded even where cover hides the sides (a square view of a wide camera): a barcode
    // that runs past the visible edge still reads.
    return { x: 0, y: Math.max(0, Math.min(vh - h, y)), w: vw, h };
  }

  // Pure: where a tap on the video (px, py in CSS pixels from the video element's top-left, view size viewW x viewH) lands in the camera
  // picture, as 0..1 of the full frame. The video is object-fit: cover, so only part of the frame is visible.
  function tapPoint(vw, vh, viewW, viewH, px, py) {
    let visW = vw; let visH = vh;
    if (vw > 0 && vh > 0 && viewW > 0 && viewH > 0) {
      const scale = Math.max(viewW / vw, viewH / vh);
      visW = Math.min(vw, viewW / scale); visH = Math.min(vh, viewH / scale);
    }
    const fx = viewW > 0 ? px / viewW : 0.5; const fy = viewH > 0 ? py / viewH : 0.5;
    const clamp = (n) => Math.max(0, Math.min(1, n));
    const x = vw > 0 ? ((vw - visW) / 2 + clamp(fx) * visW) / vw : 0.5;
    const y = vh > 0 ? ((vh - visH) / 2 + clamp(fy) * visH) / vh : 0.5;
    return { x: clamp(x), y: clamp(y) };
  }

  // Pure: what the camera track can do, from its getCapabilities() / getSettings() (either may be missing).
  function capsOf(caps, settings) {
    const c = caps || {}; const st = settings || {};
    const modes = Array.isArray(c.focusMode) ? c.focusMode : [];
    const points = 'pointsOfInterest' in c || 'pointsOfInterest' in st;
    const singleShot = modes.includes('single-shot');
    return { torch: c.torch === true, points, singleShot, continuous: modes.includes('continuous'), focus: points || singleShot };
  }

  // Pure: which passes run on frame n (counting from 0). The 1D barcode pass runs every frame.
  function passesFor(n) {
    return { oneD: true, tryHarder: n % CFG.TRY_HARDER_EVERY === CFG.TRY_HARDER_EVERY - 1, qr: n % CFG.QR_EVERY === CFG.QR_EVERY - 1 };
  }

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

  const lumOf = (img) => {
    const px = img.data; const n = img.width * img.height;
    const lum = new Uint8ClampedArray(n);
    for (let i = 0, j = 0; i < n; i++, j += 4) lum[i] = (px[j] * 306 + px[j + 1] * 601 + px[j + 2] * 117) >> 10;
    return lum;
  };
  function decodeLum(Z, reader, lum, w, h) {
    const bitmap = new Z.BinaryBitmap(new Z.HybridBinarizer(new Z.RGBLuminanceSource(lum, w, h)));
    try {
      const r = reader.decodeWithState(bitmap);
      return { format: String(Z.BarcodeFormat[r.getBarcodeFormat()]).toLowerCase(), value: String(r.getText() || '') };
    } catch { return null; } finally { reader.reset(); }
  }
  // ImageData -> { format, value } | null, with the zxing global Z and a configured MultiFormatReader.
  function decodeImageData(Z, reader, img) { return decodeLum(Z, reader, lumOf(img), img.width, img.height); }

  const ONE_D = ['EAN_13', 'EAN_8', 'UPC_A', 'UPC_E', 'ITF'];
  function readerFor(Z, formats, hard) {
    const hints = new Map();
    hints.set(Z.DecodeHintType.POSSIBLE_FORMATS, formats.map((f) => Z.BarcodeFormat[f]));
    if (hard) hints.set(Z.DecodeHintType.TRY_HARDER, true);
    const reader = new Z.MultiFormatReader();
    reader.setHints(hints);
    return reader;
  }
  // All formats in one pass with TRY_HARDER (used by the tests and as the simple reader).
  function zxingReader(Z) { return readerFor(Z, [...ONE_D, 'QR_CODE'], true); }

  // The readers of the camera loop: 1D quick, 1D with TRY_HARDER, QR. Built lazily because building them costs time on a phone.
  function makeReaders(Z) {
    const r = {};
    return { oneD: () => (r.oneD ||= readerFor(Z, ONE_D, false)), hard: () => (r.hard ||= readerFor(Z, ONE_D, true)), qr: () => (r.qr ||= readerFor(Z, ['QR_CODE'], false)) };
  }
  // One camera frame (ImageData) with the passes passesFor() chose: 1D (quick or hard), then QR if it is this frame's turn.
  function decodeFrame(Z, readers, img, passes) {
    const lum = lumOf(img);
    let hit = decodeLum(Z, passes.tryHarder ? readers.hard() : readers.oneD(), lum, img.width, img.height);
    if (!hit && passes.qr) hit = decodeLum(Z, readers.qr(), lum, img.width, img.height);
    return hit;
  }

  // Draws the centre band of the video onto a canvas and returns its ImageData (null before the video has a size).
  function makeGrabber() {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    return (video) => {
      const vw = video.videoWidth || video.width; const vh = video.videoHeight || video.height;
      if (!vw || !vh) return null;
      const c = cropRect(vw, vh, video.clientWidth, video.clientHeight);
      const w = Math.min(c.w, CFG.FRAME_W); const h = Math.max(1, Math.round(c.h * (w / c.w)));
      canvas.width = w; canvas.height = h;
      ctx.drawImage(video, c.x, c.y, c.w, c.h, 0, 0, w, h);
      return ctx.getImageData(0, 0, w, h);
    };
  }

  // A dedicated Web Worker running the zxing decoder off the main thread. { ready, decode(img, passes) -> Promise, close() }.
  function spawnWorker() {
    const w = new Worker(CFG.WORKER_SRC + (SELF_V ? `?v=${SELF_V}` : ''));
    const pending = new Map(); let seq = 0; let dead = null;
    const kill = (err) => { dead = dead || err; for (const p of pending.values()) p.reject(dead); pending.clear(); };
    const ready = new Promise((resolve, reject) => {
      w.onmessage = (ev) => {
        const m = ev.data || {};
        if (m.ready) return resolve();
        const p = pending.get(m.id);
        if (p) { pending.delete(m.id); p.resolve(m.hit || null); }
      };
      w.onerror = (ev) => { if (ev && ev.preventDefault) ev.preventDefault(); const e = new Error('decoder worker failed'); kill(e); reject(e); };
      w.onmessageerror = w.onerror;
    });
    ready.catch(() => {});
    return {
      ready,
      decode(img, passes) {
        if (dead) return Promise.reject(dead);
        return new Promise((resolve, reject) => {
          const id = ++seq; pending.set(id, { resolve, reject });
          try { w.postMessage({ id, buf: img.data.buffer, width: img.width, height: img.height, passes }, [img.data.buffer]); } catch (e) { pending.delete(id); reject(e); }
        });
      },
      close() { kill(new Error('closed')); try { w.terminate(); } catch { /* already gone */ } },
    };
  }
  let warmWorker = null; // started by preload(), taken by the next camera session
  function takeWorker() { const w = warmWorker || spawnWorker(); warmWorker = null; return w; }

  // zxing on the main thread (when no Worker can start).
  async function mainDecoder() {
    const Z = await loadZxing();
    const readers = makeReaders(Z);
    const grab = makeGrabber();
    return { decode: async (video, n) => { const img = grab(video); return img ? decodeFrame(Z, readers, img, passesFor(n)) : null; }, close() {} };
  }

  // zxing in a Worker, dropping to the main thread for good if the Worker cannot start or dies.
  async function zxingDecoder() {
    let wk = null;
    if (typeof Worker === 'function') {
      try { wk = takeWorker(); await wk.ready; } catch { if (wk) wk.close(); wk = null; }
    }
    if (!wk) return mainDecoder();
    const grab = makeGrabber();
    let main = null;
    return {
      async decode(video, n) {
        if (!main) {
          const img = grab(video);
          if (!img) return null;
          try { return await wk.decode(img, passesFor(n)); } catch { wk.close(); main = mainDecoder(); }
        }
        return (await main).decode(video, n);
      },
      close() { wk.close(); },
    };
  }

  // The decoder for one camera session, { decode(video, frameNo), close() }: the native BarcodeDetector, falling back to zxing for
  // good on the first detect() error.
  async function makeDecoder() {
    let native = null;
    try { native = await nativeDecoder(); } catch { native = null; }
    if (!native) return zxingDecoder();
    let fallback = null;
    return {
      async decode(video, n) {
        if (!fallback) {
          try { return await native(video); } catch { fallback = zxingDecoder(); }
        }
        return (await fallback).decode(video, n);
      },
      close() { if (fallback) fallback.then((d) => d.close(), () => {}); },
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

  // Warms up the self-hosted decoder (its Worker) when the browser has no usable BarcodeDetector, so the first decode is not delayed.
  async function preload() {
    let native = null;
    try { native = await nativeDecoder(); } catch { native = null; }
    if (native) return;
    if (typeof Worker === 'function' && !warmWorker) {
      try { warmWorker = spawnWorker(); warmWorker.ready.catch(() => { warmWorker = null; }); return; } catch { warmWorker = null; }
    }
    loadZxing().catch(() => {});
  }

  // opts: { video, expandUpcE(d8) -> d12, onOpen(), onClose(), onCode(value, format), onFail(message) }
  // onClose runs whenever the camera has been released, by stop() or by itself (page hidden, error, a code found).
  function camera(opts) {
    let stream = null; let timer = 0; let busy = false; let gen = 0; let wasOpen = false; let dec = null;
    let track = null; let caps = capsOf(null, null); let torchOn = false; let focusTimer = 0;
    const apply = (c) => { try { return Promise.resolve(track.applyConstraints(c)); } catch (e) { return Promise.reject(e); } };
    const release = (s) => { if (s) for (const t of s.getTracks()) t.stop(); };
    function stop() {
      gen++; busy = false;
      clearTimeout(timer); clearTimeout(focusTimer);
      if (torchOn && track) apply({ advanced: [{ torch: false }] }).catch(() => {}); // off before the track is released
      torchOn = false; caps = capsOf(null, null);
      const s = stream; stream = null;
      release(s);
      track = null;
      const d = dec; dec = null; if (d) d.close();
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
        try { streamP = Promise.resolve(navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false })); } catch (e) { streamP = Promise.reject(e); }
        const decodeP = makeDecoder();
        decodeP.then((d) => { if (!alive()) d.close(); }, () => {}); streamP.catch(() => {});
        const s = await streamP.catch((e) => { decodeP.catch(() => {}); throw e; });
        if (!alive()) { release(s); return; }
        stream = s; wasOpen = true;
        opts.video.srcObject = s;
        try { // continuous autofocus where the camera has it
          track = s.getVideoTracks()[0] || null;
          if (track && track.applyConstraints) Promise.resolve(track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] })).catch(() => {});
        } catch { /* not supported */ }
        if (opts.onOpen) opts.onOpen();
        const v = opts.video;
        v.setAttribute('playsinline', ''); v.playsInline = true; v.muted = true;
        await v.play();
        if (!alive()) return;
        await waitMeta(v);
        if (!alive()) return;
        try {
          const st = track && track.getSettings ? track.getSettings() : null;
          caps = capsOf(track && track.getCapabilities ? track.getCapabilities() : null, st);
        } catch { caps = capsOf(null, null); }
        if (opts.onCaps) opts.onCaps({ ...caps });
        const decoder = await decodeP;
        if (!alive()) return;
        dec = decoder;
        busy = false;
        let frame = 0;
        const tick = async () => {
          if (!alive() || !stream) return;
          try {
            const hit = await decoder.decode(opts.video, frame++);
            if (!alive()) return;
            if (hit && hit.value) {
              let val = hit.value.trim();
              if (hit.format === 'upc_e' && /^\d{8}$/.test(val) && opts.expandUpcE) val = opts.expandUpcE(val);
              stop();
              opts.onCode(val, hit.format);
              return;
            }
          } catch { /* try the next frame */ }
          timer = setTimeout(tick, CFG.WAIT_MS);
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
    // Light on/off; resolves to the new state, or rejects (the page then hides the button).
    async function torch(on) {
      if (!track || !caps.torch) throw new Error('no light');
      await apply({ advanced: [{ torch: !!on }] });
      torchOn = !!on;
      return torchOn;
    }
    // Focus where the picture was tapped (clientX/clientY). Returns true when the camera was asked, false when it cannot focus.
    function focusAt(clientX, clientY) {
      if (!track || !caps.focus) return false;
      const v = opts.video; const r = v.getBoundingClientRect();
      const vw = v.videoWidth || v.width; const vh = v.videoHeight || v.height;
      const adv = { focusMode: 'single-shot' };
      if (caps.points) adv.pointsOfInterest = [tapPoint(vw, vh, r.width, r.height, clientX - r.left, clientY - r.top)];
      const mine = track;
      apply({ advanced: [adv] }).then(() => {
        clearTimeout(focusTimer);
        if (caps.continuous) focusTimer = setTimeout(() => { if (track === mine) apply({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {}); }, 2000);
      }, () => {});
      return true;
    }
    document.addEventListener('visibilitychange', () => { if (document.hidden && (stream || busy)) stop(); });
    return { start, stop, torch, focusAt, caps: () => ({ ...caps }), active: () => !!stream || busy };
  }

  globalThis.Scan = { CFG, gs1Valid, createBurst, wedge, hasCamera, watchCamera, camera, preload, loadZxing, zxingReader, decodeImageData, cropRect, tapPoint, capsOf, passesFor, makeReaders, decodeFrame };
})();
