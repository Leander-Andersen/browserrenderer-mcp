// Barcodes for the product view: EAN-13, UPC-A (the EAN-13 pattern of 0 + the 12 digits), EAN-8 and ITF-14 (for a GTIN-14).
// Pure encoder (encode -> a string of modules, '1' = bar, '0' = space) plus render() that draws it as an inline SVG built through
// the DOM (the page's CSP forbids inline script and style). test/barcode.test.mjs checks the encoder against reference codes.
(() => {
  'use strict';

  const L = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011'];
  const G = ['0100111', '0110011', '0011011', '0100001', '0011101', '0111001', '0000101', '0010001', '0001001', '0010111'];
  const R = ['1110010', '1100110', '1101100', '1000010', '1011100', '1001110', '1010000', '1000100', '1001000', '1110100'];
  // which of the six left digits are L (l) or G (g), by the first digit
  const PARITY = ['llllll', 'llglgg', 'llgglg', 'llgggl', 'lgllgg', 'lggllg', 'lgggll', 'lglglg', 'lglggl', 'lgglgl'];
  // ITF: n = narrow, w = wide, per digit (five elements per digit)
  const ITF = ['nnwwn', 'wnnnw', 'nwnnw', 'wwnnn', 'nnwnw', 'wnwnn', 'nwwnn', 'nnnww', 'wnnwn', 'nwnwn'];
  const WIDE = 3;

  function checkOk(d) {
    let sum = 0;
    for (let i = d.length - 2, w = 3; i >= 0; i--, w = 4 - w) sum += Number(d[i]) * w;
    return (10 - (sum % 10)) % 10 === Number(d[d.length - 1]);
  }

  // The modules of a code, quiet zone not included. label: 'EAN-13' | 'UPC-A' | 'EAN-8' | 'GTIN-14' (what formatCode names it).
  // -> { kind, bits, quiet } or null when the digits do not fit the label or the check digit is wrong.
  function encode(text, label) {
    const d = String(text || '');
    if (!/^\d+$/.test(d)) return null;
    if (label === 'EAN-13' || label === 'UPC-A') {
      const e = label === 'UPC-A' ? `0${d}` : d;
      if ((label === 'UPC-A' ? d.length !== 12 : d.length !== 13) || !checkOk(e)) return null;
      const par = PARITY[Number(e[0])];
      let bits = '101';
      for (let i = 0; i < 6; i++) bits += (par[i] === 'l' ? L : G)[Number(e[i + 1])];
      bits += '01010';
      for (let i = 7; i < 13; i++) bits += R[Number(e[i])];
      return { kind: label, bits: `${bits}101`, quiet: [11, 7] };
    }
    if (label === 'EAN-8') {
      if (d.length !== 8 || !checkOk(d)) return null;
      let bits = '101';
      for (let i = 0; i < 4; i++) bits += L[Number(d[i])];
      bits += '01010';
      for (let i = 4; i < 8; i++) bits += R[Number(d[i])];
      return { kind: label, bits: `${bits}101`, quiet: [7, 7] };
    }
    if (label === 'GTIN-14') {
      if (d.length !== 14 || !checkOk(d)) return null;
      let bits = '1010';
      for (let i = 0; i < 14; i += 2) {
        const a = ITF[Number(d[i])]; const b = ITF[Number(d[i + 1])];
        for (let k = 0; k < 5; k++) {
          bits += '1'.repeat(a[k] === 'w' ? WIDE : 1);
          bits += '0'.repeat(b[k] === 'w' ? WIDE : 1);
        }
      }
      return { kind: 'ITF-14', bits: `${bits}${'1'.repeat(WIDE)}01`, quiet: [14, 14] };
    }
    return null;
  }

  const SVGNS = 'http://www.w3.org/2000/svg';
  const HEIGHT = 56; // viewBox height: only a shape, the page sets the drawn height

  // Fill host with the barcode, or empty it (and hide it) when there is no valid code. -> true when drawn.
  function render(host, text, label) {
    while (host.firstChild) host.removeChild(host.firstChild);
    const enc = encode(text, label);
    host.hidden = !enc;
    if (!enc) return false;
    const w = enc.quiet[0] + enc.bits.length + enc.quiet[1];
    const svg = document.createElementNS(SVGNS, 'svg');
    svg.setAttribute('viewBox', `0 0 ${w} ${HEIGHT}`);
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.setAttribute('shape-rendering', 'crispEdges');
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', `Barcode ${enc.kind} ${text}`);
    svg.setAttribute('class', 'barcode-svg');
    const bg = document.createElementNS(SVGNS, 'rect');
    bg.setAttribute('width', String(w)); bg.setAttribute('height', String(HEIGHT)); bg.setAttribute('fill', '#fff');
    svg.append(bg);
    // one path, a rectangle per run of bars
    let d = '';
    for (let i = 0; i < enc.bits.length;) {
      if (enc.bits[i] !== '1') { i++; continue; }
      let j = i;
      while (enc.bits[j] === '1') j++;
      d += `M${enc.quiet[0] + i} 0h${j - i}v${HEIGHT}h-${j - i}z`;
      i = j;
    }
    const bars = document.createElementNS(SVGNS, 'path');
    bars.setAttribute('d', d); bars.setAttribute('fill', '#000');
    svg.append(bars);
    host.append(svg);
    return true;
  }

  globalThis.Barcode = { encode, render, checkOk };
})();
