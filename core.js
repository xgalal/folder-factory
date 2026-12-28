/* مصنع المجلدات — core: CRC32, RAR5 store writer, ICO builder, white-border removal.
   Pure functions, no DOM, so they can be tested in Node as well as the browser. */
(function (root) {
  'use strict';

  /* ---------- CRC32 (IEEE) ---------- */
  const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c >>> 0;
    }
    return t;
  })();
  function crc32(bytes) {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }

  /* ---------- byte helpers ---------- */
  function vint(v) {
    const out = [];
    let x = v;
    do {
      let b = x % 128;
      x = Math.floor(x / 128);
      if (x > 0) b |= 0x80;
      out.push(b);
    } while (x > 0);
    return Uint8Array.from(out);
  }
  function concat(parts) {
    let len = 0;
    for (const p of parts) len += p.length;
    const out = new Uint8Array(len);
    let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
  }
  function u32le(v) {
    return Uint8Array.from([v & 255, (v >>> 8) & 255, (v >>> 16) & 255, (v >>> 24) & 255]);
  }

  /* ---------- RAR5 writer (store method, Windows host + DOS attributes) ----------
     entries: [{name, data:Uint8Array|null, attr, isDir}]  name uses '/' separators. */
  function rarHeader(body, data) {
    const sized = concat([vint(body.length), body]);
    return concat([u32le(crc32(sized)), sized, data || new Uint8Array(0)]);
  }
  function rarFileEntry(name, data, attr, isDir) {
    const nameBytes = new TextEncoder().encode(name);
    const parts = [
      vint(2),                       // header type: file
      vint(isDir ? 0 : 2),           // header flags: data area present for files
    ];
    if (!isDir) parts.push(vint(data.length));   // packed size
    parts.push(vint(isDir ? 1 : 4));             // file flags: directory / CRC present
    parts.push(vint(isDir ? 0 : data.length));   // unpacked size
    parts.push(vint(attr));                      // DOS attributes
    if (!isDir) parts.push(u32le(crc32(data)));  // data CRC32
    parts.push(vint(isDir ? 0 : 0x400));         // compression info: store, 256K dict
    parts.push(vint(0));                         // host OS: Windows
    parts.push(vint(nameBytes.length), nameBytes);
    return rarHeader(concat(parts), isDir ? null : data);
  }
  function buildRar(entries) {
    const parts = [
      Uint8Array.from([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x01, 0x00]), // Rar! signature v5
      rarHeader(concat([vint(1), vint(4), vint(0)])),                    // main header
    ];
    for (const e of entries) parts.push(rarFileEntry(e.name, e.data, e.attr, e.isDir));
    parts.push(rarHeader(concat([vint(5), vint(4), vint(0)])));          // end header
    return concat(parts);
  }

  /* ---------- desktop.ini ---------- */
  function desktopIni() {
    return new TextEncoder().encode(
      '[.ShellClassInfo]\r\n' +
      'IconResource=icon.ico,0\r\n' +
      'IconFile=icon.ico\r\n' +
      'IconIndex=0\r\n' +
      'ConfirmFileOp=0\r\n' +
      '[ViewState]\r\n' +
      'FolderType=Generic\r\n'
    );
  }

  /* ---------- ICO builder ----------
     images: [{size, rgba:Uint8ClampedArray (size*size*4), png:Uint8Array|null}]
     Sizes < 256 are stored as BMP/DIB like Pillow/Windows tools do; 256 as PNG. */
  function dibEntry(size, rgba) {
    const maskRow = Math.ceil(size / 32) * 4;          // 1bpp AND mask, DWORD-aligned rows
    const pixelBytes = size * size * 4;
    const out = new Uint8Array(40 + pixelBytes + maskRow * size);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, 40, true);                          // BITMAPINFOHEADER size
    dv.setInt32(4, size, true);                         // width
    dv.setInt32(8, size * 2, true);                     // height = XOR + AND
    dv.setUint16(12, 1, true);                          // planes
    dv.setUint16(14, 32, true);                         // bit count
    dv.setUint32(16, 0, true);                          // BI_RGB
    dv.setUint32(20, pixelBytes + maskRow * size, true);
    let o = 40;
    for (let y = size - 1; y >= 0; y--) {               // bottom-up BGRA
      for (let x = 0; x < size; x++) {
        const i = (y * size + x) * 4;
        out[o++] = rgba[i + 2]; out[o++] = rgba[i + 1]; out[o++] = rgba[i]; out[o++] = rgba[i + 3];
      }
    }
    for (let y = size - 1; y >= 0; y--) {               // AND mask: 1 = transparent
      for (let x = 0; x < size; x++) {
        if (rgba[(y * size + x) * 4 + 3] < 128) {
          out[o + y * 0 + (size - 1 - y) * maskRow + (x >> 3)] |= 0x80 >> (x & 7);
        }
      }
    }
    return out;
  }
  function buildIco(images) {
    const entries = images.map(im => ({
      size: im.size,
      data: im.size >= 256 && im.png ? im.png : dibEntry(im.size, im.rgba),
    }));
    const header = new Uint8Array(6 + entries.length * 16);
    const dv = new DataView(header.buffer);
    dv.setUint16(0, 0, true);
    dv.setUint16(2, 1, true);                           // type: icon
    dv.setUint16(4, entries.length, true);
    let offset = header.length;
    entries.forEach((e, idx) => {
      const p = 6 + idx * 16;
      header[p] = e.size >= 256 ? 0 : e.size;
      header[p + 1] = e.size >= 256 ? 0 : e.size;
      header[p + 2] = 0; header[p + 3] = 0;
      dv.setUint16(p + 4, 1, true);
      dv.setUint16(p + 6, 32, true);
      dv.setUint32(p + 8, e.data.length, true);
      dv.setUint32(p + 12, offset, true);
      offset += e.data.length;
    });
    return concat([header, ...entries.map(e => e.data)]);
  }

  /* ---------- white border / background removal ----------
     Flood-fills inward from the edges through near-white, low-saturation pixels
     (white background and its soft shadow), leaving white inside the icon intact.
     Mutates rgba alpha. Returns {removed} pixel count. */
  function removeWhiteBorder(rgba, w, h, strength) {
    const s = strength == null ? 1 : strength;
    const lumThresh = 255 - 26 * s;        // how dark a pixel may be and still count as background
    const satThresh = 34 * s;              // max colour spread for background pixels
    const isBg = (i) => {
      const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2], a = rgba[i + 3];
      if (a < 8) return true;
      const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
      return mn >= lumThresh && (mx - mn) <= satThresh;
    };
    const seen = new Uint8Array(w * h);
    const stack = [];
    const push = (x, y) => {
      if (x < 0 || y < 0 || x >= w || y >= h) return;
      const p = y * w + x;
      if (seen[p]) return;
      seen[p] = 1;
      if (isBg(p * 4)) stack.push(p);
    };
    for (let x = 0; x < w; x++) { push(x, 0); push(x, h - 1); }
    for (let y = 0; y < h; y++) { push(0, y); push(w - 1, y); }
    let removed = 0;
    while (stack.length) {
      const p = stack.pop();
      const x = p % w, y = (p / w) | 0;
      const i = p * 4;
      if (rgba[i + 3] !== 0) { rgba[i + 3] = 0; removed++; }
      push(x + 1, y); push(x - 1, y); push(x, y + 1); push(x, y - 1);
    }
    // Soften the cut edge: pixels next to removed background that are still
    // near-white get partial alpha so no white halo remains at large sizes.
    const alpha = new Uint8Array(w * h);
    for (let p = 0; p < w * h; p++) alpha[p] = rgba[p * 4 + 3];
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const p = y * w + x, i = p * 4;
        if (alpha[p] === 0) continue;
        const nearBg =
          (x > 0 && alpha[p - 1] === 0) || (x < w - 1 && alpha[p + 1] === 0) ||
          (y > 0 && alpha[p - w] === 0) || (y < h - 1 && alpha[p + w] === 0);
        if (!nearBg) continue;
        const mn = Math.min(rgba[i], rgba[i + 1], rgba[i + 2]);
        const mx = Math.max(rgba[i], rgba[i + 1], rgba[i + 2]);
        if (mx - mn <= satThresh + 18 && mn > 200) {
          const t = Math.min(1, Math.max(0, (255 - mn) / 55));
          rgba[i + 3] = Math.round(alpha[p] * t);
        }
      }
    }
    return { removed };
  }


  /* ---------- remove ALL near-white (including enclosed holes inside letters
     like ع / غ counters that edge flood-fill cannot reach) ----------
     Soft alpha near the threshold so edges do not get a hard white fringe. */
  function removeAllWhite(rgba, w, h, strength) {
    const s = strength == null ? 1 : strength;
    const lumThresh = 255 - 30 * s;
    const satThresh = 36 * s;
    let removed = 0;
    for (let p = 0; p < w * h; p++) {
      const i = p * 4;
      const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2], a = rgba[i + 3];
      if (a === 0) continue;
      const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
      if (mx - mn > satThresh) continue;
      if (mn >= lumThresh) {
        // fully background-white
        if (a !== 0) removed++;
        rgba[i + 3] = 0;
      } else if (mn > lumThresh - 45) {
        // transition band: fade alpha proportionally (anti-halo)
        const t = (lumThresh - mn) / 45;
        rgba[i + 3] = Math.round(a * Math.min(1, Math.max(0, t)));
      }
    }
    return { removed };
  }

  /* ---------- alpha bounding box ---------- */
  function alphaBBox(rgba, w, h, thresh) {
    const t = thresh == null ? 8 : thresh;
    let minX = w, minY = h, maxX = -1, maxY = -1;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (rgba[(y * w + x) * 4 + 3] > t) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX < 0) return null;
    return { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 };
  }

  /* ---------- Windows folder name sanitising ---------- */
  function sanitizeFolderName(name) {
    let n = String(name || '').replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim();
    n = n.replace(/[. ]+$/, '');
    if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(n)) n += ' folder';
    return n || 'مجلد جديد';
  }

  const api = { crc32, buildRar, buildIco, desktopIni, removeWhiteBorder, removeAllWhite, alphaBBox, sanitizeFolderName };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.FolderFactory = api;
})(typeof window !== 'undefined' ? window : globalThis);
