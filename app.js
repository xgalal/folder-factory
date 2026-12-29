'use strict';
const FF = window.FolderFactory;
const ICO_SIZES = [16, 20, 24, 32, 40, 48, 64, 96, 128, 256];
const $ = id => document.getElementById(id);
const items = [];   // {id, fileName, name, bitmap, canvas(processed), url, meta}
let nextId = 1;

function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(t._h);
  t._h = setTimeout(() => t.classList.remove('show'), 3200);
}

function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return c;
}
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

function processItem(item) {
  const bmp = item.bitmap;
  const scale = Math.min(1, 1024 / Math.max(bmp.width, bmp.height));
  const w = Math.max(1, Math.round(bmp.width * scale));
  const h = Math.max(1, Math.round(bmp.height * scale));
  const work = makeCanvas(w, h);
  const ctx = work.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bmp, 0, 0, w, h);

  const img = ctx.getImageData(0, 0, w, h);
  const removed = FF.removeWhiteBorder(img.data, w, h, 1).removed;
  ctx.putImageData(img, 0, 0);

  const bbox = FF.alphaBBox(img.data, w, h) || { x: 0, y: 0, width: w, height: h };
  const side = Math.round(Math.max(bbox.width, bbox.height) * 1.06);
  const square = makeCanvas(side, side);
  const sctx = square.getContext('2d');
  sctx.imageSmoothingEnabled = true;
  sctx.imageSmoothingQuality = 'high';
  sctx.drawImage(work, bbox.x, bbox.y, bbox.width, bbox.height,
    (side - bbox.width) / 2, (side - bbox.height) / 2, bbox.width, bbox.height);

  item.canvas = square;
  item.removedWhite = removed;
  const seq = (item.seq = (item.seq || 0) + 1);
  square.toBlob(b => {
    if (seq !== item.seq) return;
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
  if (item.removedWhite > 0) meta.push('اتشالت الحدود البيضا ✅');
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

$('downloadAll').addEventListener('click', downloadAll);
$('clearAll').addEventListener('click', () => {
  items.length = 0;
  $('grid').innerHTML = '';
  syncToolbar();
});

if (window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone) $('installBtn').hidden = true;
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
let installPrompt = null;
window.addEventListener('beforeinstallprompt', e => {
  e.preventDefault();
  installPrompt = e;
  $('installBtn').hidden = false;
});
$('installBtn').addEventListener('click', async () => {
  if (!installPrompt) { toast('من قائمة المتصفح ⋮ اختار «تثبيت التطبيق» أو «إضافة إلى الشاشة الرئيسية»'); return; }
  installPrompt.prompt();
  await installPrompt.userChoice;
  installPrompt = null;
});
window.addEventListener('appinstalled', () => { $('installBtn').hidden = true; toast('اتثبّت التطبيق ✅ هتلاقيه على جهازك باللوجو بتاعه'); });
if (/iphone|ipad|ipod/i.test(navigator.userAgent) && !window.navigator.standalone) {
  const b = $('installBtn');
  b.hidden = false;
  b.addEventListener('click', () => toast('من زرار المشاركة اختار «إضافة إلى الشاشة الرئيسية»'));
}
