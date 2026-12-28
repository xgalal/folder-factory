'use strict';
const FF = window.FolderFactory;
const ICO_SIZES = [16, 20, 24, 32, 40, 48, 64, 96, 128, 256];
const $ = id => document.getElementById(id);
const items = [];   // {id, fileName, name, bitmap, canvas(processed), url, meta}
let nextId = 1;
const opts = { shape: 'none', bgMode: 'edge', bgFill: 'transparent', offX: 0, offY: 0 };

function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(t._h);
  t._h = setTimeout(() => t.classList.remove('show'), 3200);
}

/* ---------- image processing ---------- */
function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return c;
}
// Stepwise halving keeps small sizes sharp instead of one big jump.
function resizeCanvas(src, size) {
  let cur = src;
  while (cur.width > size * 2) {
    const half = makeCanvas(Math.max(size, Math.round(cur.width / 2)), Math.max(size, Math.round(cur.height / 2)));
    const ctx = half.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(cur, 0, 0, half.width, half.height);
    cur = half;
  }
  const out = makeCanvas(size, size);
  const ctx = out.getContext('2d');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(cur, 0, 0, size, size);
  return out;
}


/* ---------- AI background removal (Transformers.js + MODNet, Apache-2.0) ----------
   Lazy-loaded from CDN only when the user picks the AI mode; the model
   downloads once (~13MB quantized) and is cached by the browser. */
let aiPipelinePromise = null;
function loadAiPipeline() {
  if (!aiPipelinePromise) {
    aiPipelinePromise = (async () => {
      const status = $('aiStatus');
      status.textContent = '⏳ بنحمّل مكتبة الذكاء الاصطناعي…';
      const mod = await import('https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.6.0/+esm');
      const segmenter = await mod.pipeline('background-removal', 'Xenova/modnet', {
        dtype: 'q8',
        progress_callback: p => {
          if (p && p.status === 'progress' && p.file && p.file.endsWith('.onnx')) {
            status.textContent = '⏳ بنحمّل نموذج إزالة الخلفية… ' + Math.round(p.progress || 0) + '% (مرة واحدة بس)';
          }
        },
      });
      status.textContent = '✅ نموذج الذكاء الاصطناعي جاهز';
      return segmenter;
    })().catch(err => { aiPipelinePromise = null; throw err; });
  }
  return aiPipelinePromise;
}

async function runAiRemoval(item) {
  if (item.aiRunning || item.aiBitmap) return;
  item.aiRunning = true;
  const status = $('aiStatus');
  try {
    const segmenter = await loadAiPipeline();
    status.textContent = '🤖 الذكاء الاصطناعي بيشيل الخلفية…';
    const src = makeCanvas(item.bitmap.width, item.bitmap.height);
    src.getContext('2d').drawImage(item.bitmap, 0, 0);
    const output = await segmenter(src);
    const raw = Array.isArray(output) ? output[0] : output;
    const out = makeCanvas(raw.width, raw.height);
    const octx = out.getContext('2d');
    if (raw.channels === 4) {
      octx.putImageData(new ImageData(new Uint8ClampedArray(raw.data), raw.width, raw.height), 0, 0);
    } else {
      // mask only: apply as alpha over the original
      octx.drawImage(src, 0, 0, raw.width, raw.height);
      const img = octx.getImageData(0, 0, raw.width, raw.height);
      for (let p = 0; p < raw.width * raw.height; p++) {
        img.data[p * 4 + 3] = raw.data[p * raw.channels];
      }
      octx.putImageData(img, 0, 0);
    }
    // Guard: MODNet is trained on people/photos and can erase most of a logo.
    // If it kept less than 15% of the original opaque pixels, reject the result.
    const octx2 = out.getContext('2d', { willReadFrequently: true });
    const aiData = octx2.getImageData(0, 0, out.width, out.height).data;
    let aiOpaque = 0;
    for (let p = 3; p < aiData.length; p += 4) if (aiData[p] > 128) aiOpaque++;
    const sctx2 = src.getContext('2d', { willReadFrequently: true });
    const srcData = sctx2.getImageData(0, 0, src.width, src.height).data;
    let srcOpaque = 0;
    for (let p = 3; p < srcData.length; p += 4) if (srcData[p] > 128) srcOpaque++;
    if (srcOpaque > 0 && aiOpaque < srcOpaque * 0.15) {
      item.aiRejected = true;
      status.textContent = '⚠️ الذكاء الاصطناعي مسح معظم الصورة (هو مخصص للصور والأشخاص مش اللوجوهات)، رجعناك لوضع «من الحواف» — جرّب «كل الأبيض» للوجوهات';
      toast('الذكاء الاصطناعي مش مناسب للوجو ده، جرّب كل الأبيض');
    } else {
      item.aiBitmap = await createImageBitmap(out);
      status.textContent = '✅ اتشالت الخلفية بالذكاء الاصطناعي';
    }
    processItem(item);
  } catch (err) {
    status.textContent = '⚠️ معرفناش نشغّل الذكاء الاصطناعي على الجهاز ده، جرّب وضع «كل الأبيض»';
    toast('الذكاء الاصطناعي ما اشتغلش، جرّب وضع كل الأبيض');
  } finally {
    item.aiRunning = false;
  }
}

function shapePath(ctx, side, inset) {
  const c = side / 2, r = side / 2 - inset;
  ctx.beginPath();
  if (opts.shape === 'circle') {
    ctx.arc(c, c, r, 0, Math.PI * 2);
  } else if (opts.shape === 'rounded') {
    const rad = side * 0.22;
    ctx.roundRect(inset, inset, side - inset * 2, side - inset * 2, rad);
  } else if (opts.shape === 'hex') {
    for (let i = 0; i < 6; i++) {
      const a = Math.PI / 3 * i - Math.PI / 2;
      const x = c + r * Math.cos(a), y = c + r * Math.sin(a);
      i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
    }
    ctx.closePath();
  } else {
    ctx.rect(inset, inset, side - inset * 2, side - inset * 2);
  }
}

function processItem(item) {
  const padPct = Number($('padding').value) / 100;
  const strength = Number($('sensitivity').value) / 100;
  const zoom = Number($('zoom').value) / 100;
  let bmp = item.bitmap;
  const effectiveMode = (opts.bgMode === 'ai' && item.aiRejected) ? 'edge' : opts.bgMode;
  if (opts.bgMode === 'ai' && !item.aiRejected) {
    if (item.aiBitmap) bmp = item.aiBitmap;
    else runAiRemoval(item);
  }
  const scale = Math.min(1, 1024 / Math.max(bmp.width, bmp.height));
  const w = Math.max(1, Math.round(bmp.width * scale));
  const h = Math.max(1, Math.round(bmp.height * scale));
  const work = makeCanvas(w, h);
  const ctx = work.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bmp, 0, 0, w, h);

  let removed = 0;
  if (effectiveMode === 'edge' || effectiveMode === 'all') {
    const img = ctx.getImageData(0, 0, w, h);
    removed = effectiveMode === 'all'
      ? FF.removeAllWhite(img.data, w, h, strength).removed
      : FF.removeWhiteBorder(img.data, w, h, strength).removed;
    ctx.putImageData(img, 0, 0);
  }

  const img = ctx.getImageData(0, 0, w, h);
  const bbox = FF.alphaBBox(img.data, w, h) || { x: 0, y: 0, width: w, height: h };
  const side = Math.round(Math.max(bbox.width, bbox.height) * (1 + padPct * 2));
  const square = makeCanvas(side, side);
  const sctx = square.getContext('2d');
  sctx.imageSmoothingEnabled = true;
  sctx.imageSmoothingQuality = 'high';

  const borderW = $('borderOn').checked && opts.shape !== 'none'
    ? Math.round(side * Number($('borderWidth').value) / 100) : 0;

  // background fill behind the icon
  if (opts.bgFill !== 'transparent') {
    if ($('shadowOn').checked) {
      sctx.shadowColor = 'rgba(0,0,0,.45)';
      sctx.shadowBlur = side * 0.04;
      sctx.shadowOffsetY = side * 0.02;
    }
    shapePath(sctx, side, borderW);
    if (opts.bgFill === 'gradient') {
      const g = sctx.createLinearGradient(0, 0, side, side);
      g.addColorStop(0, $('bgColor1').value);
      g.addColorStop(1, $('bgColor2').value);
      sctx.fillStyle = g;
    } else {
      sctx.fillStyle = $('bgColor1').value;
    }
    sctx.fill();
    sctx.shadowColor = 'transparent';
    sctx.shadowBlur = 0;
    sctx.shadowOffsetY = 0;
  }

  // the icon itself, zoomed and offset
  const dw = bbox.width * zoom, dh = bbox.height * zoom;
  if ($('shadowOn').checked && opts.bgFill === 'transparent') {
    sctx.shadowColor = 'rgba(0,0,0,.45)';
    sctx.shadowBlur = side * 0.035;
    sctx.shadowOffsetY = side * 0.018;
  }
  sctx.drawImage(work, bbox.x, bbox.y, bbox.width, bbox.height,
    (side - dw) / 2 + opts.offX * side, (side - dh) / 2 + opts.offY * side, dw, dh);
  sctx.shadowColor = 'transparent';
  sctx.shadowBlur = 0;
  sctx.shadowOffsetY = 0;

  // shape mask
  if (opts.shape !== 'none') {
    sctx.globalCompositeOperation = 'destination-in';
    shapePath(sctx, side, borderW);
    sctx.fill();
    sctx.globalCompositeOperation = 'source-over';
  }
  // border stroke
  if (borderW > 0) {
    shapePath(sctx, side, borderW / 2);
    sctx.lineWidth = borderW;
    sctx.strokeStyle = $('borderColor').value;
    sctx.stroke();
  }

  item.canvas = square;
  item.removedWhite = removed;
  const seq = (item.seq = (item.seq || 0) + 1);
  square.toBlob(b => {
    if (seq !== item.seq) return;   // a newer edit already replaced this preview
    if (item.url) URL.revokeObjectURL(item.url);
    item.url = URL.createObjectURL(b);
    renderItem(item);
  }, 'image/png');
}

async function buildFolderEntries(item, folderName) {
  const images = [];
  for (const size of ICO_SIZES) {
    const c = resizeCanvas(item.canvas, size);
    const ctx = c.getContext('2d', { willReadFrequently: true });
    const rgba = ctx.getImageData(0, 0, size, size).data;
    let png = null;
    if (size === 256) {
      const blob = await new Promise(r => c.toBlob(r, 'image/png'));
      png = new Uint8Array(await blob.arrayBuffer());
    }
    images.push({ size, rgba, png });
  }
  const ico = FF.buildIco(images);
  return [
    { name: folderName + '/desktop.ini', data: FF.desktopIni(), attr: 0x27, isDir: false },
    { name: folderName + '/icon.ico', data: ico, attr: 0x27, isDir: false },
    { name: folderName, data: null, attr: 0x11, isDir: true },
  ];
}

function download(bytes, fileName) {
  const blob = new Blob([bytes], { type: 'application/vnd.rar' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

async function downloadItem(item) {
  const name = FF.sanitizeFolderName(item.name);
  const entries = await buildFolderEntries(item, name);
  download(FF.buildRar(entries), name.replace(/\s+/g, '-') + '.rar');
  toast('نزل مجلد «' + name + '» ✅ فك ضغطه في أي مكان');
}

async function downloadAll() {
  if (!items.length) return;
  const used = new Map();
  let entries = [];
  for (const item of items) {
    let name = FF.sanitizeFolderName(item.name);
    const count = (used.get(name) || 0) + 1;
    used.set(name, count);
    if (count > 1) name = name + ' (' + count + ')';
    entries = entries.concat(await buildFolderEntries(item, name));
  }
  download(FF.buildRar(entries), 'مصنع-المجلدات.rar');
  toast('نزلوا ' + items.length + ' مجلدات في RAR واحد ✅');
}

/* ---------- rendering ---------- */
function renderItem(item) {
  const el = document.querySelector('[data-item="' + item.id + '"]');
  if (!el) return;
  const img = el.querySelector('.preview img');
  if (item.url) img.src = item.url;
  el.querySelector('.fname').textContent = FF.sanitizeFolderName(item.name);
  el.querySelectorAll('.sizes img').forEach(si => { if (item.url) si.src = item.url; });
  const meta = [];
  meta.push('الصورة الأصلية ' + item.bitmap.width + '×' + item.bitmap.height);
  if (item.bitmap.width < 256 || item.bitmap.height < 256) meta.push('⚠️ صغيرة شوية، المقاسات الكبيرة ممكن تبقى مش حادة');
  if ((opts.bgMode === 'edge' || opts.bgMode === 'all') && item.removedWhite > 0) meta.push(opts.bgMode === 'all' ? 'اتشال كل الأبيض بما فيه الفراغات الداخلية ✅' : 'اتشالت الحدود البيضا ✅');
  if (opts.bgMode === 'ai') meta.push(item.aiBitmap ? 'الخلفية اتشالت بالذكاء الاصطناعي 🤖' : 'الذكاء الاصطناعي شغال… ⏳');
  el.querySelector('.meta').textContent = meta.join(' · ');
}

function addCard(item) {
  const el = document.createElement('div');
  el.className = 'item';
  el.dataset.item = item.id;
  el.innerHTML =
    '<div class="preview"><img alt=""><div class="fname"></div></div>' +
    '<div class="sizes">' +
      [16, 32, 48, 64].map(s =>
        '<figure><img width="' + s + '" height="' + s + '" alt=""><figcaption>' + s + '</figcaption></figure>'
      ).join('') +
    '</div>' +
    '<label>اسم المجلد</label>' +
    '<input type="text" dir="auto">' +
    '<div class="row">' +
      '<button class="btn btn-main btn-small dl">تنزيل RAR ⬇</button>' +
      '<button class="btn btn-ghost btn-small rm">حذف</button>' +
    '</div>' +
    '<div class="meta"></div>';
  const input = el.querySelector('input');
  input.value = item.name;
  input.addEventListener('input', () => { item.name = input.value; renderItem(item); });
  el.querySelector('.dl').addEventListener('click', () => downloadItem(item));
  el.querySelector('.rm').addEventListener('click', () => {
    const i = items.indexOf(item);
    if (i >= 0) items.splice(i, 1);
    el.remove();
    syncToolbar();
  });
  const preview = el.querySelector('.preview');
  let drag = null;
  preview.addEventListener('pointerdown', e => {
    drag = { x: e.clientX, y: e.clientY, offX: opts.offX, offY: opts.offY };
    preview.setPointerCapture(e.pointerId);
  });
  preview.addEventListener('pointermove', e => {
    if (!drag) return;
    opts.offX = Math.max(-0.5, Math.min(0.5, drag.offX + (e.clientX - drag.x) / 118));
    opts.offY = Math.max(-0.5, Math.min(0.5, drag.offY + (e.clientY - drag.y) / 118));
    reprocessAll();
  });
  preview.addEventListener('pointerup', () => { drag = null; });
  $('grid').appendChild(el);
}

function syncToolbar() {
  $('toolbar').classList.toggle('show', items.length > 0);
  $('itemsCount').textContent = items.length ? items.length + (items.length === 1 ? ' مجلد جاهز' : ' مجلدات جاهزة') : '';
}

async function addFiles(fileList) {
  const files = [...fileList].filter(f => f.type.startsWith('image/'));
  if (!files.length) { toast('دي مش صورة، جرّب ملف صورة PNG أو JPG'); return; }
  for (const file of files) {
    try {
      const bitmap = await createImageBitmap(file);
      const base = file.name.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ').trim();
      const item = {
        id: nextId++, bitmap,
        name: base && !/^(image|img|upload|download|photo)/i.test(base) ? base : 'مجلد جديد',
        canvas: null, url: null, removedWhite: 0,
      };
      items.push(item);
      addCard(item);
      processItem(item);
    } catch (e) {
      toast('معرفتش أقرا «' + file.name + '»');
    }
  }
  syncToolbar();
  if (files.length) toast('اتضافت ' + files.length + (files.length === 1 ? ' صورة' : ' صور') + '، سمّي ونزّل على طول');
}

/* ---------- wiring ---------- */
const drop = $('drop');
drop.addEventListener('click', () => $('file').click());
$('file').addEventListener('change', e => { addFiles(e.target.files); e.target.value = ''; });
['dragenter', 'dragover'].forEach(ev => drop.addEventListener(ev, e => {
  e.preventDefault(); drop.classList.add('over');
}));
['dragleave', 'drop'].forEach(ev => drop.addEventListener(ev, e => {
  e.preventDefault(); drop.classList.remove('over');
}));
drop.addEventListener('drop', e => addFiles(e.dataTransfer.files));
window.addEventListener('dragover', e => e.preventDefault());
window.addEventListener('drop', e => e.preventDefault());
window.addEventListener('paste', e => {
  const files = [...(e.clipboardData || {}).files || []];
  if (files.length) addFiles(files);
});

let reprocessTimer = null;
function reprocessAll() {
  clearTimeout(reprocessTimer);
  reprocessTimer = setTimeout(() => items.forEach(processItem), 120);
}
function segWire(id, key) {
  $(id).addEventListener('click', e => {
    const btn = e.target.closest('button');
    if (!btn) return;
    $(id).querySelectorAll('button').forEach(b => b.classList.toggle('on', b === btn));
    opts[key] = btn.dataset.shape || btn.dataset.mode || btn.dataset.fill;
    if (opts.bgMode === 'ai') {
      items.forEach(it => { it.aiRejected = false; });
      $('aiStatus').textContent = '⏳ بنجهّز الذكاء الاصطناعي… (مخصص للصور والأشخاص، للوجوهات استخدم «كل الأبيض»)';
    }
    reprocessAll();
  });
}
segWire('shapeSeg', 'shape');
segWire('bgModeSeg', 'bgMode');
segWire('bgFillSeg', 'bgFill');
[['sensitivity', 'sensitivityVal'], ['zoom', 'zoomVal'], ['padding', 'paddingVal'], ['borderWidth', 'borderWidthVal']]
  .forEach(([id, valId]) => $(id).addEventListener('input', e => {
    $(valId).textContent = e.target.value + '%';
    reprocessAll();
  }));
['bgColor1', 'bgColor2', 'borderColor', 'borderOn', 'shadowOn']
  .forEach(id => $(id).addEventListener('input', reprocessAll));
$('resetPos').addEventListener('click', () => {
  opts.offX = 0; opts.offY = 0;
  $('zoom').value = 100; $('zoomVal').textContent = '100%';
  reprocessAll();
});
$('downloadAll').addEventListener('click', downloadAll);
$('clearAll').addEventListener('click', () => {
  items.length = 0;
  $('grid').innerHTML = '';
  syncToolbar();
});
