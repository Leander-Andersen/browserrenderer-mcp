// Dedicated worker for the camera scan: decodes frames with the self-hosted zxing build off the main thread.
// Messages in: { id, buf (ArrayBuffer of RGBA pixels, transferred), width, height, passes }. Messages out: { ready: true } once, then
// { id, hit: { format, value } | null } per frame. The decoding itself is Scan.decodeFrame from scan.js (which loads fine without a page).
'use strict';
importScripts('/ui/zxing.min.js', '/ui/scan.js');
const readers = self.Scan.makeReaders(self.ZXing);
self.onmessage = (e) => {
  const m = e.data || {};
  let hit = null;
  try { hit = self.Scan.decodeFrame(self.ZXing, readers, { data: new Uint8ClampedArray(m.buf), width: m.width, height: m.height }, m.passes || {}); } catch { hit = null; }
  self.postMessage({ id: m.id, hit });
};
self.postMessage({ ready: true });
