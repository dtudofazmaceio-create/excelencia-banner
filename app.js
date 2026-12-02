/* Excelência Studio — gerador de banners a partir do catálogo de atacado
   Tudo roda no navegador; dados guardados no IndexedDB do aparelho. */
{
'use strict';
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const norm = t => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
const slug = t => norm(t).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50) || 'banner';
const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

/* ================= Banco de dados (IndexedDB, com reserva em memória) ================= */
const DB = {
  db: null, mem: null,
  async open() {
    try {
      this.db = await new Promise((res, rej) => {
        const r = indexedDB.open('excelencia-studio', 1);
        r.onupgradeneeded = () => {
          const d = r.result;
          d.createObjectStore('catalogs', { keyPath: 'id' });
          d.createObjectStore('products', { keyPath: 'id' }).createIndex('catalogId', 'catalogId');
          d.createObjectStore('images', { keyPath: 'id' });
          d.createObjectStore('settings', { keyPath: 'key' });
        };
        r.onsuccess = () => res(r.result);
        r.onerror = () => rej(r.error);
      });
    } catch (e) {
      console.warn('IndexedDB indisponível, usando memória', e);
      this.mem = { catalogs: new Map(), products: new Map(), images: new Map(), settings: new Map() };
    }
  },
  _p(r) { return new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); },
  _s(store, mode = 'readonly') { return this.db.transaction(store, mode).objectStore(store); },
  key(store) { return store === 'settings' ? 'key' : 'id'; },
  async get(store, k) { if (this.mem) return this.mem[store].get(k); return this._p(this._s(store).get(k)); },
  async put(store, v) { if (this.mem) { this.mem[store].set(v[this.key(store)], v); return; } return this._p(this._s(store, 'readwrite').put(v)); },
  async del(store, k) { if (this.mem) { this.mem[store].delete(k); return; } return this._p(this._s(store, 'readwrite').delete(k)); },
  async all(store) { if (this.mem) return [...this.mem[store].values()]; return this._p(this._s(store).getAll()); },
  async byCatalog(cid) { if (this.mem) return [...this.mem.products.values()].filter(p => p.catalogId === cid); return this._p(this._s('products').index('catalogId').getAll(cid)); },
  async clear() { for (const s of ['catalogs', 'products', 'images', 'settings']) { if (this.mem) this.mem[s].clear(); else await this._p(this._s(s, 'readwrite').clear()); } }
};

/* ================= Estado ================= */
const DEF_BRAND = { store: '', whats: '', insta: '', cta: 'Peça já o seu pelo WhatsApp', tag: 'Novidade', color: '#5b1a2c', logo: null, proxy: '' };
const DEF_SHOW = { name: true, ref: true, colors: true, sizes: true, thumbs: true, desc: false, tag: true, contact: true, price: false };
const S = { brand: { ...DEF_BRAND }, show: { ...DEF_SHOW }, tpl: 'elegance', fmt: 'story', catalogs: [], catId: null, products: [], sel: new Set(), idx: 0, q: '' };
async function savePrefs() { await DB.put('settings', { key: 'prefs', tpl: S.tpl, fmt: S.fmt, show: S.show, catId: S.catId }); }
async function saveBrand() { await DB.put('settings', { key: 'brand', ...S.brand }); }

/* ================= UI util ================= */
const toast = (() => { let t; return msg => { const el = $('#toast'); el.textContent = msg; el.classList.add('on'); clearTimeout(t); t = setTimeout(() => el.classList.remove('on'), 3200); }; })();
const prog = {
  open(title, sub = 'Isso pode levar alguns segundos.') { $('#progT').textContent = title; $('#progS').textContent = sub; $('#progLog').innerHTML = ''; $('#progActs').innerHTML = ''; this.set(0); $('#progOv').classList.add('on'); },
  log(msg, cls = '') { const d = document.createElement('div'); d.textContent = msg; if (cls) d.className = cls; const l = $('#progLog'); l.appendChild(d); l.scrollTop = l.scrollHeight; },
  set(p) { $('#progBar').style.width = Math.max(0, Math.min(100, p)) + '%'; },
  finish(title, sub, actions = [{ label: 'Fechar' }]) {
    $('#progT').textContent = title; $('#progS').textContent = sub;
    const a = $('#progActs'); a.innerHTML = '';
    actions.forEach(x => { const b = document.createElement('button'); b.className = 'btn' + (x.ghost ? ' ghost' : ''); b.textContent = x.label; b.onclick = () => { if (!x.keep) this.close(); x.fn && x.fn(); }; a.appendChild(b); });
  },
  close() { $('#progOv').classList.remove('on'); }
};

/* ================= Navegação ================= */
const TITLES = { catalogs: 'Catálogos', products: 'Produtos', editor: 'Criar banner', brand: 'Minha marca' };
function go(view) {
  $$('.view').forEach(v => v.classList.toggle('on', v.id === 'v-' + view));
  $$('#nav button, #tabs button').forEach(b => b.classList.toggle('on', b.dataset.view === view));
  $('#topTitle').textContent = TITLES[view];
  if (view === 'catalogs') renderCatalogs();
  if (view === 'products') renderProducts();
  if (view === 'editor') openEditor();
  window.scrollTo(0, 0);
}
$$('#nav button, #tabs button').forEach(b => b.addEventListener('click', () => go(b.dataset.view)));

/* ================= Imagens (cache) ================= */
const imgCache = new Map(); // id -> {img, url}
async function getImg(id) {
  if (!id) return null;
  if (imgCache.has(id)) return imgCache.get(id).img;
  const rec = await DB.get('images', id);
  if (!rec) return null;
  const url = URL.createObjectURL(rec.blob);
  const img = await new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = rej; im.src = url; });
  imgCache.set(id, { img, url });
  return img;
}
async function imgUrl(id) { await getImg(id); return imgCache.get(id)?.url || ''; }
function canvasToBlob(c, type = 'image/jpeg', q = 0.9) { return new Promise(res => c.toBlob(res, type, q)); }
async function storeCanvas(c) {
  // fundo branco para imagens com transparência
  const o = document.createElement('canvas'); o.width = c.width; o.height = c.height;
  const x = o.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, o.width, o.height); x.drawImage(c, 0, 0);
  const blob = await canvasToBlob(o, 'image/jpeg', 0.9);
  const id = uid(); await DB.put('images', { id, blob, w: c.width, h: c.height }); return id;
}
async function storeBlob(blob, maxSide = 2200) {
  const url = URL.createObjectURL(blob);
  try {
    const im = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
    const k = Math.min(1, maxSide / Math.max(im.naturalWidth, im.naturalHeight));
    const c = document.createElement('canvas'); c.width = Math.round(im.naturalWidth * k); c.height = Math.round(im.naturalHeight * k);
    c.getContext('2d').drawImage(im, 0, 0, c.width, c.height);
    return await storeCanvas(c);
  } finally { URL.revokeObjectURL(url); }
}

/* ================= Leitura do catálogo ================= */
const PROXIES = ['https://corsproxy.io/?url={url}', 'https://api.allorigins.win/raw?url={url}', 'https://api.codetabs.com/v1/proxy/?quest={url}'];
async function fetchT(url, ms = 60000) {
  const ac = new AbortController(); const t = setTimeout(() => ac.abort(), ms);
  try { return await fetch(url, { signal: ac.signal, credentials: 'omit' }); } finally { clearTimeout(t); }
}
async function fetchAny(url, log = () => {}, opt = {}) {
  const routes = [{ n: 'direto', u: url }];
  const own = (S.brand.proxy || '').trim();
  if (own) routes.push({ n: 'proxy próprio', u: own.includes('{url}') ? own.replace('{url}', encodeURIComponent(url)) : own + encodeURIComponent(url) });
  if (/^https?:/.test(location.protocol)) routes.push({ n: 'servidor do Studio', u: new URL('proxy.php?url=' + encodeURIComponent(url), location.href).href });
  PROXIES.forEach((p, i) => routes.push({ n: 'rota alternativa ' + (i + 1), u: p.replace('{url}', encodeURIComponent(url)) }));
  for (const r of routes) {
    try {
      const res = await fetchT(r.u, opt.ms || 60000);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const buf = await res.arrayBuffer();
      if (buf.byteLength < 64) throw new Error('resposta vazia');
      const head = new TextDecoder().decode(new Uint8Array(buf, 0, Math.min(200, buf.byteLength)));
      if (/^\s*<\?php/i.test(head)) throw new Error('servidor sem PHP');
      if (opt.expect === 'pdf' && !isPdf(buf)) throw new Error('não veio um PDF');
      if (opt.expect === 'image' && /^\s*</.test(head)) throw new Error('não veio uma imagem');
      if (opt.expect === 'zip' && !(head.charCodeAt(0) === 80 && head.charCodeAt(1) === 75)) throw new Error('não veio um arquivo de backup');
      if (r.n !== 'direto') log(`Acesso liberado pelo ${r.n}.`, 'k');
      return { buf, type: res.headers.get('content-type') || '' };
    } catch (e) { console.info(`Sem acesso (${r.n}) a ${url}:`, e.name === 'AbortError' ? 'tempo esgotado' : e.message); }
  }
  throw new Error(opt.expect === 'pdf' ? 'Não foi possível baixar o PDF deste aparelho.' : 'Não foi possível abrir o link deste aparelho.');
}
const isPdf = buf => { const b = new Uint8Array(buf, 0, Math.min(1024, buf.byteLength)); for (let i = 0; i < b.length - 4; i++) if (b[i] === 37 && b[i + 1] === 80 && b[i + 2] === 68 && b[i + 3] === 70) return true; return false; };
function nameFromUrl(url) {
  try {
    const parts = new URL(url).pathname.split('/').filter(p => p && !/^(pdf|catalogo|catalogos)$/i.test(p));
    let last = parts[parts.length - 1] || 'Catálogo';
    last = last.replace(/\.pdf$/i, '').split('-').filter(w => !(w.length >= 8 && /\d/.test(w) && /[a-z]/i.test(w))).join(' ');
    return last.replace(/\b\w/g, c => c.toUpperCase()) || 'Catálogo';
  } catch { return 'Catálogo'; }
}

async function importUrl(url) {
  url = url.trim();
  prog.open('Baixando o catálogo…', 'Baixando o PDF do catálogo');
  const log = (m, c) => prog.log(m, c);
  const meta = { name: nameFromUrl(url), url, source: 'link' };
  // vai direto ao PDF: o próprio link (se já for o PDF) ou o link + /pdf
  const isPdfUrl = /(\.pdf|\/pdf)\/?(\?.*)?$/i.test(url);
  const pdfCands = isPdfUrl ? [url] : [url.replace(/\/?(\?.*)?$/, '/pdf'), url];
  for (const pu of pdfCands) {
    try {
      const r = await fetchAny(pu, log, { expect: 'pdf' });
      log(`PDF baixado (${(r.buf.byteLength / 1048576).toFixed(1).replace('.', ',')} MB). Separando produtos…`, 'k');
      $('#progS').textContent = 'Separando fotos e informações';
      meta.pdf = pu;
      return await importPdf(r.buf, meta);
    } catch (e) { console.warn(e); if (/PDF|fotos/.test(e.message) && !/baixar/.test(e.message)) log(e.message, 'e'); }
  }
  log('Não foi possível baixar o PDF automaticamente neste aparelho.', 'e');
  const pdfUrl = pdfCands[0];
  prog.finish('Falta só um passo', 'O site do catálogo não liberou o download automático neste aparelho. Baixe o PDF e selecione o arquivo: o sistema faz o resto.', [
    { label: 'Fechar', ghost: true },
    { label: '1 · Baixar o PDF', ghost: true, keep: true, fn: () => { const a = document.createElement('a'); a.href = pdfUrl; a.target = '_blank'; a.rel = 'noopener'; a.download = ''; document.body.appendChild(a); a.click(); a.remove(); } },
    { label: '2 · Selecionar o PDF baixado', fn: () => { pendingMeta = { ...meta, source: 'pdf' }; $('#pdfIn').click(); } }
  ]);
}
let pendingMeta = null;
/* ---------- salvar produtos (do PDF ou da página) ---------- */
async function saveItems(meta, items) {
  $('#progS').textContent = 'Salvando os produtos no aparelho…';
  const cat = { id: uid(), name: meta.name || 'Catálogo', url: meta.url || '', pdf: meta.pdf || '', source: meta.source, created: Date.now(), count: 0, cover: null };
  const saved = new Array(items.length); let done = 0;
  const one = async (it, i) => {
    const ids = [];
    if (it.canvases) for (const c of it.canvases) ids.push(await storeCanvas(c));
    if (it.urls) for (const u of it.urls.slice(0, 6)) {
      try {
        const { buf } = await fetchAny(u, () => { }, { expect: 'image', ms: 30000 });
        const blob = new Blob([buf]); const bm = await createImageBitmap(blob);
        const ok = bm.width >= 200 && bm.height >= 200; bm.close?.();
        if (ok) ids.push(await storeBlob(blob));
      } catch { }
    }
    done++; prog.set(70 + 30 * done / items.length);
    if (ids.length) saved[i] = { ids, it };
  };
  const work = items.map((it, i) => () => one(it, i));
  for (let i = 0; i < work.length; i += 4) await Promise.all(work.slice(i, i + 4).map(f => f()));
  let n = 0;
  for (const s of saved) {
    if (!s) continue; const info = s.it.info;
    const p = { id: uid(), catalogId: cat.id, order: n++, page: s.it.page || null, name: info.name || `Produto ${n}`, ref: info.ref || '', colors: info.colors || [], sizes: info.sizes || [], desc: info.desc || '', price: info.price || '', priceOrig: info.price || '', raw: s.it.raw || [], images: s.ids, main: s.ids[0], crop: { z: 1, x: 0.5, y: 0.35 }, tag: '' };
    if (!cat.cover) cat.cover = s.ids[0];
    await DB.put('products', p);
  }
  if (!n) throw new Error('As fotos dos produtos não puderam ser baixadas.');
  cat.count = n; await DB.put('catalogs', cat);
  prog.log(`${n} produtos prontos.`, 'k');
  await openCatalog(cat.id);
  prog.finish('Catálogo pronto!', `${n} produtos separados com fotos e informações. Confira e gere seus banners.`, [{ label: 'Ver produtos', fn: () => go('products') }]);
  return true;
}

/* ---------- PDF ---------- */
function mul(m, n) { return [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]]; }
function getObj(page, name) {
  return new Promise(res => {
    const store = name.startsWith('g_') ? page.commonObjs : page.objs;
    const t = setTimeout(() => res(null), 8000);
    try { store.get(name, o => { clearTimeout(t); res(o); }); } catch (e) { clearTimeout(t); res(null); }
  });
}
function objToCanvas(o) {
  if (!o) return null;
  const w = o.width, h = o.height; if (!w || !h) return null;
  const c = document.createElement('canvas'); c.width = w; c.height = h; const x = c.getContext('2d');
  if (o.bitmap) { x.drawImage(o.bitmap, 0, 0); return c; }
  if (!o.data) return null;
  const id = x.createImageData(w, h), d = id.data, s = o.data;
  if (o.kind === 3) d.set(s.subarray(0, d.length));
  else if (o.kind === 2) { for (let i = 0, j = 0; j < d.length; i += 3, j += 4) { d[j] = s[i]; d[j + 1] = s[i + 1]; d[j + 2] = s[i + 2]; d[j + 3] = 255; } }
  else if (o.kind === 1) {
    const rb = (w + 7) >> 3;
    for (let yy = 0; yy < h; yy++) for (let xx = 0; xx < w; xx++) { const v = (s[yy * rb + (xx >> 3)] >> (7 - (xx & 7))) & 1 ? 255 : 0, j = (yy * w + xx) * 4; d[j] = d[j + 1] = d[j + 2] = v; d[j + 3] = 255; }
  } else return null;
  x.putImageData(id, 0, 0); return c;
}
// Redesenha a imagem como aparece na página (corrige espelhamento/rotação)
function orient(src, m, bb) {
  const w = src.width, h = src.height;
  const k = Math.min(Math.max(w, h) / Math.max(bb.w, bb.h), 2200 / Math.max(bb.w, bb.h));
  const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(bb.w * k)); c.height = Math.max(1, Math.round(bb.h * k));
  const x = c.getContext('2d'); x.imageSmoothingQuality = 'high';
  x.setTransform(k * m[0] / w, k * m[1] / w, -k * m[2] / h, -k * m[3] / h, k * (m[2] + m[4] - bb.x), k * (m[3] + m[5] - bb.y));
  x.drawImage(src, 0, 0); return c;
}
function sigOf(c) {
  // impressão digital exata da imagem (duas fotos diferentes nunca se confundem)
  const t = document.createElement('canvas'); t.width = t.height = 16; const x = t.getContext('2d', { willReadFrequently: true }); x.drawImage(c, 0, 0, 16, 16);
  const d = x.getImageData(0, 0, 16, 16).data; let h = 2166136261 >>> 0, h2 = 5381;
  for (let i = 0; i < d.length; i++) { if ((i & 3) === 3) continue; h ^= d[i] >> 2; h = Math.imul(h, 16777619) >>> 0; h2 = (Math.imul(h2, 33) + (d[i] >> 2)) >>> 0; }
  return c.width + 'x' + c.height + ':' + h.toString(36) + h2.toString(36);
}
let ocrWorker = null;
function loadScript(src) { return new Promise((res, rej) => { const sc = document.createElement('script'); sc.src = src; sc.onload = res; sc.onerror = () => rej(new Error('não carregou ' + src)); document.head.appendChild(sc); }); }
async function getOcr() {
  if (ocrWorker) return ocrWorker;
  if (!window.Tesseract) await loadScript('https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js');
  ocrWorker = await Tesseract.createWorker('por', 1, {
    workerPath: 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/worker.min.js',
    corePath: 'https://cdn.jsdelivr.net/npm/tesseract.js-core@5.1.1',
    langPath: 'https://cdn.jsdelivr.net/npm/@tesseract.js-data/por/4.0.0_best_int'
  });
  return ocrWorker;
}
// Lê o texto "desenhado" na página (quando o PDF não tem texto selecionável)
async function ocrPage(page, imgs, pageArea) {
  const sc = 2, vp = page.getViewport({ scale: sc });
  const c = document.createElement('canvas'); c.width = Math.round(vp.width); c.height = Math.round(vp.height);
  const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
  await page.render({ canvasContext: ctx, viewport: vp }).promise;
  ctx.fillStyle = '#fff'; imgs.filter(m => m.area < pageArea * 0.7).forEach(m => ctx.fillRect(m.x * sc - 2, m.y * sc - 2, m.w * sc + 4, m.h * sc + 4));
  const w = await getOcr(); const { data } = await w.recognize(c);
  c.width = c.height = 1;
  return (data.lines || []).filter(l => l.confidence > 40 && /[\wÀ-ú$]{2}/.test(l.text)).map(l => {
    const b = l.bbox; return { text: l.text.replace(/\s+/g, ' ').trim(), x: b.x0 / sc, x2: b.x1 / sc, y: b.y1 / sc, size: (b.y1 - b.y0) / sc * 0.85, cx: (b.x0 + b.x1) / 2 / sc };
  });
}
async function extractPage(page, textOnly = false) {
  const vp = page.getViewport({ scale: 1 });
  const ops = textOnly ? { fnArray: [], argsArray: [] } : await page.getOperatorList();
  const O = pdfjsLib.OPS; let ctm = vp.transform.slice(); const st = []; const found = [];
  for (let i = 0; i < ops.fnArray.length; i++) {
    const fn = ops.fnArray[i], a = ops.argsArray[i];
    if (fn === O.save) st.push(ctm.slice());
    else if (fn === O.restore) ctm = st.pop() || ctm;
    else if (fn === O.transform) ctm = mul(ctm, a);
    else if (fn === O.paintFormXObjectBegin) { st.push(ctm.slice()); if (Array.isArray(a[0]) && a[0].length === 6) ctm = mul(ctm, a[0]); }
    else if (fn === O.paintFormXObjectEnd) ctm = st.pop() || ctm;
    else if (fn === O.paintImageXObject || fn === O.paintJpegXObject) found.push({ name: a[0], m: ctm.slice() });
    else if (fn === O.paintInlineImageXObject) found.push({ inline: a[0], m: ctm.slice() });
  }
  const pageArea = vp.width * vp.height, imgs = [];
  for (const f of found) {
    const m = f.m, pts = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([u, v]) => [m[0] * u + m[2] * v + m[4], m[1] * u + m[3] * v + m[5]]);
    const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
    const bb = { x: Math.min(...xs), y: Math.min(...ys) }; bb.w = Math.max(...xs) - bb.x; bb.h = Math.max(...ys) - bb.y;
    if (bb.w < 40 || bb.h < 40 || bb.w * bb.h < pageArea * 0.006) continue;
    const o = f.inline || await getObj(page, f.name);
    const raw = objToCanvas(o); if (!raw || raw.width < 60 || raw.height < 60) continue;
    const canvas = orient(raw, m, bb);
    imgs.push({ canvas, ...bb, area: bb.w * bb.h, cx: bb.x + bb.w / 2, cy: bb.y + bb.h / 2, sig: sigOf(canvas) });
  }
  let tc = { items: [] };
  try { tc = await page.getTextContent(); } catch (e) { console.warn('texto', e); try { tc = await page.getTextContent({ disableNormalization: true }); } catch { } }
  const items = tc.items.filter(it => it.str && it.str.trim()).map(it => {
    const t = pdfjsLib.Util.transform(vp.transform, it.transform);
    const size = Math.hypot(t[2], t[3]) || 10;
    return { str: it.str, x: t[4], y: t[5], size, w: it.width * vp.scale };
  }).sort((a, b) => a.y - b.y || a.x - b.x);
  const lines = [];
  for (const it of items) {
    const L = lines.find(l => Math.abs(l.y - it.y) < Math.max(l.size, it.size) * 0.45 && it.x > l.x - 2 && it.x - l.x2 < Math.max(l.size, it.size) * 4);
    if (L) { L.parts.push(it); L.x2 = Math.max(L.x2, it.x + it.w); L.size = Math.max(L.size, it.size); }
    else lines.push({ y: it.y, x: it.x, x2: it.x + it.w, size: it.size, parts: [it] });
  }
  lines.forEach(l => {
    l.parts.sort((a, b) => a.x - b.x); let s = '', end = null;
    for (const p of l.parts) { if (end !== null && p.x - end > p.size * 0.18 && !s.endsWith(' ')) s += ' '; s += p.str; end = p.x + p.w; }
    l.text = s.replace(/\s+/g, ' ').trim(); l.cx = (l.x + l.x2) / 2; delete l.parts;
  });
  return { w: vp.width, h: vp.height, area: pageArea, imgs, lines: lines.filter(l => l.text) };
}

/* ---------- Interpretação do texto do produto ---------- */
const COLOR_HEX = {
  'off white': '#f3eee4', 'off-white': '#f3eee4', 'azul marinho': '#1f2a4d', 'azul bebe': '#a9cdec', 'azul royal': '#2747b8', 'verde agua': '#7fd1c0', 'verde militar': '#4b5320', 'rosa bebe': '#f6c6d0', 'rosa claro': '#f6c6d0', 'animal print': '#b08a5a', 'oncinha': '#b08a5a',
  preto: '#151515', preta: '#151515', branco: '#ffffff', branca: '#ffffff', nude: '#e3bfa3', bege: '#d9c2a3', pele: '#e0b896', champagne: '#e8d3b0', champanhe: '#e8d3b0', creme: '#efe3c8', perola: '#efe6da', marfim: '#f4ecd8',
  rosa: '#f0a5b5', rose: '#e8b4b0', pink: '#ff4f9a', fucsia: '#c2185b', vermelho: '#c8102e', vermelha: '#c8102e', vinho: '#6d1a2f', marsala: '#8a3b3b', bordo: '#6b1f2b', cereja: '#9b1b30',
  azul: '#2c62c9', marinho: '#1f2a4d', jeans: '#4a6a9a', turquesa: '#30b5b0', verde: '#2e8b57', militar: '#4b5320', oliva: '#6b7a3a', menta: '#a8e0c8',
  lilas: '#c8a2c8', roxo: '#6a3d9a', uva: '#5b2a5e', lavanda: '#b9a7d6', amarelo: '#f2c94c', mostarda: '#d2a12a', laranja: '#f28c28', coral: '#ff7f6e', salmao: '#f4a68c', terracota: '#c0603f',
  chocolate: '#4e2a1e', cafe: '#5b3a29', marrom: '#6b4226', caramelo: '#b5713b', capuccino: '#a47e65', cinza: '#8c8c8c', mescla: '#b5b5b5', chumbo: '#4a4a4a', grafite: '#3b3b3b', dourado: '#c9a44c', prata: '#c0c0c0', estampado: '#c79aa6', estampada: '#c79aa6'
};
const COLOR_KEYS = Object.keys(COLOR_HEX).sort((a, b) => b.length - a.length);
function colorHex(name) { const n = norm(name); for (const k of COLOR_KEYS) if (n.includes(k)) return COLOR_HEX[k]; return null; }
const isColorWord = t => { const n = norm(t); return n.length > 2 && COLOR_KEYS.some(k => n === k || n.startsWith(k + ' ') || n.endsWith(' ' + k)); };
const SIZE_TOKEN = /^(pp|p|m|g|gg|xg|xgg|xxg|eg|egg|exg|g[1-6]|u|un|unico|tu|\d{2}|\d{2}\/\d{2}|[a-d]?\d{2,3}[a-f]?)$/i;
const splitList = t => String(t).split(/\s*(?:,|;|\/|\||•|·|\s-\s|\se\s)\s*/i).map(x => x.trim()).filter(Boolean);
function sizeTokens(t) {
  const n = norm(t).replace(/\b(ao|a|ate)\b/g, ' ao ');
  const range = n.match(/^(pp|p|m|g|gg|xg|eg|g\d|\d{2})\s+ao\s+(pp|p|m|g|gg|xg|eg|egg|g\d|\d{2})$/);
  if (range) return [range[1].toUpperCase() + ' ao ' + range[2].toUpperCase()];
  const toks = n.split(/[\s,;\/|\-–]+/).filter(Boolean);
  if (toks.length && toks.every(x => SIZE_TOKEN.test(x))) return toks.map(x => x === 'unico' ? 'Único' : x.toUpperCase());
  return null;
}
const parsePrice = v => { if (v == null || v === '') return null; let t = String(v).replace(/[^\d.,]/g, ''); if (!t) return null; if (t.includes(',')) t = t.replace(/\./g, '').replace(',', '.'); else if ((t.match(/\./g) || []).length > 1 || /\.\d{3}$/.test(t)) t = t.replace(/\./g, ''); const n = parseFloat(t); return isFinite(n) && n > 0 ? n : null; };
const fmtPrice = n => n == null ? '' : n.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const PRICE_RE = /R\$\s*(\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|\d+(?:,\d{1,2})?)/gi;
const stripPrice = t => t
  .replace(/(pre[cç]o|valor|unit[aá]rio|atacado|varejo|pix|cada)?\s*[:\-]?\s*R\$\s*[\d.]+(,\d{1,2})?/gi, '')
  .replace(/\b\d{1,3}(\.\d{3})*,\d{2}\b/g, '')
  .replace(/\s{2,}/g, ' ').replace(/^[\s:\-|•·]+|[\s:\-|•·]+$/g, '').trim();
const LABEL_RE = /^\s*(ref(?:er[eê]ncia)?|c[oó]d(?:igo)?|sku|cores?|cor(?:es)? dispon[ií]ve(?:l|is)|tamanhos?|tam\.?|grade|numera[cç][aã]o|valor|pre[cç]o)\s*[.:#\-]?\s*$/i;
const LABEL_ANY = /\b(ref(?:er[eê]ncia)?|c[oó]d(?:igo)?|sku|cores?|tamanhos?|tam\.|grade|numera[cç][aã]o|valor|pre[cç]o)\b/i;
const labelKind = t => { const n = norm(t); return /^(ref|refer|cod|sku)/.test(n) ? 'ref' : /^cor/.test(n) ? 'colors' : /^(tam|grade|numera)/.test(n) ? 'sizes' : 'price'; };
function isInfoLine(t) {
  return /R\$\s*\d/.test(t) || LABEL_ANY.test(t) || !!sizeTokens(t) || splitList(t).some(isColorWord) || /^\s*#?\s?[A-Z]{0,3}[\-\s]?\d{3,6}[A-Z]?\s*$/i.test(t) || /^\s*\d{1,3}(\.\d{3})*,\d{2}\s*$/.test(t);
}
function parseInfo(lines) {
  const out = { name: '', ref: '', colors: [], sizes: [], desc: '', price: '' }; const rest = []; let pending = null; const prices = [], loose = [];
  for (const L of lines) {
    for (const m of String(L.text).matchAll(PRICE_RE)) prices.push({ v: m[1], pref: /(varejo|sugerido|revenda|venda|consumidor)/i.test(L.text) });
    if (!/R\$/i.test(L.text)) { const m2 = String(L.text).match(/^\s*(?:pre[cç]o|valor)?\s*:?\s*(\d{1,3}(?:\.\d{3})*,\d{2})\s*$/i); if (m2) loose.push(m2[1]); }
    // rótulo sozinho na linha ("CORES", "Tamanhos:", "REF.") → o valor vem na próxima linha
    if (LABEL_RE.test(L.text)) { pending = labelKind(L.text.trim()); continue; }
    let t = stripPrice(L.text); if (!t || /^(pre[cç]o|valor|r\$)$/i.test(t)) continue;
    let m;
    if (pending) {
      const p = pending; pending = null;
      if (!LABEL_ANY.test(t)) {
        if (p === 'ref') { const r = t.match(/^[#nº°.\s]*([A-Za-z0-9][\w\-.\/]*)/); if (r && !out.ref) { out.ref = r[1]; t = t.slice(r[0].length).trim(); if (!t) continue; } }
        else if (p === 'sizes') { out.sizes.push(...(sizeTokens(t) || splitList(t))); continue; }
        else if (p === 'colors' && t.length < 120) { out.colors.push(...splitList(t)); continue; }
        else if (p === 'price') continue;
      }
    }
    if ((m = t.match(/\b(ref(?:er[eê]ncia)?|c[oó]d(?:igo)?|sku|mod(?:elo)?)\b\.?\s*(?:n[º°o.]*)?\s*[:#\-]?\s*([A-Za-z]{0,4}[\-.]?\d[\w\-.\/]*)/i))) {
      if (!out.ref) out.ref = m[2]; t = t.replace(m[0], '').replace(/^[\s:\-|•·]+|[\s:\-|•·]+$/g, '').trim(); if (!t) continue;
    }
    if ((m = t.match(/\b(cores?|colou?rs?|cor(?:es)? dispon[ií]ve(?:l|is))\b\s*[:\-]?\s*(.*)$/i))) {
      const before = t.slice(0, m.index).trim(); if (before) rest.push({ ...L, text: before });
      if (m[2]) out.colors.push(...splitList(m[2])); else pending = 'colors'; continue;
    }
    if ((m = t.match(/\b(tamanhos?|tam\.?|grade|numera[cç][aã]o|sizes?)\s*[:\-]?\s*(.*)$/i))) {
      const before = t.slice(0, m.index).trim(); if (before) rest.push({ ...L, text: before });
      if (m[2]) out.sizes.push(...(sizeTokens(m[2]) || splitList(m[2]))); else pending = 'sizes'; continue;
    }
    const st = sizeTokens(t); if (st && (st.length > 1 || /^(unico|u|tu)$/i.test(norm(t)))) { out.sizes.push(...st); continue; }
    const cl = splitList(t); if (cl.length && cl.every(isColorWord) && t.length < 80) { out.colors.push(...cl); continue; }
    if (!out.ref && /^#?\s?[A-Z]{0,3}[\-\s]?\d{3,6}[A-Z]?$/i.test(t)) { out.ref = t.replace(/^#\s?/, ''); continue; }
    rest.push({ ...L, text: t });
  }
  const cand = rest.filter(l => /[a-zà-ú]{3}/i.test(l.text) && l.text.length <= 70 && !/(pedido|m[ií]nimo|p[aá]gina|whats|instagram|www\.|\.com|atacado|cat[aá]logo)/i.test(l.text));
  cand.sort((a, b) => b.size - a.size || a.y - b.y);
  if (cand[0]) {
    const top = cand[0]; out.name = top.text;
    const next = rest.find(l => l !== top && Math.abs(l.size - top.size) < 0.6 && l.y > top.y && l.y - top.y < top.size * 1.6 && Math.abs(l.x - top.x) < top.size * 3);
    if (next) { out.name += ' ' + next.text; rest.splice(rest.indexOf(next), 1); }
    rest.splice(rest.indexOf(top), 1);
  }
  out.desc = rest.map(l => l.text).join(' ').replace(/\s+/g, ' ').slice(0, 260).trim();
  const uniq = a => [...new Map(a.map(x => [norm(x), x.trim()])).values()].filter(Boolean);
  out.colors = uniq(out.colors.map(c => c.replace(/^\w/, ch => ch.toUpperCase()))); out.sizes = uniq(out.sizes);
  const pp = prices.find(p => p.pref) || prices[0]; out.price = fmtPrice(parsePrice(pp ? pp.v : loose[0]));
  if (out.name === out.name.toUpperCase() && out.name.length > 3) out.name = out.name.toLowerCase().replace(/(^|\s)\S/g, c => c.toUpperCase());
  return out;
}

const PDFJS = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/';
async function parsePdf(buf) {
  if (!window.pdfjsLib) { try { await loadScript(PDFJS + 'legacy/build/pdf.min.js'); } catch { } }
  if (!window.pdfjsLib) { try { await loadScript('https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js'); window.__pdfjsSrc = 'cdnjs'; } catch { } }
  if (!window.pdfjsLib) throw new Error('Leitor de PDF não carregou. Verifique a internet e tente de novo.');
  pdfjsLib.GlobalWorkerOptions.workerSrc = window.__pdfjsSrc && window.__pdfjsSrc.includes('cdnjs') ? 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js' : PDFJS + 'legacy/build/pdf.worker.min.js';
  prog.log('Abrindo o PDF…');
  const bytes = new Uint8Array(buf);
  const pdf = await pdfjsLib.getDocument({ data: bytes.slice(), isOffscreenCanvasSupported: false, cMapUrl: PDFJS + 'cmaps/', cMapPacked: true }).promise;
  let alt = null; // 2ª tentativa de leitura do texto, com as fontes padrão do leitor
  const altText = async i => {
    if (alt === false) return [];
    try {
      if (!alt) alt = await pdfjsLib.getDocument({ data: bytes.slice(), isOffscreenCanvasSupported: false, cMapUrl: PDFJS + 'cmaps/', cMapPacked: true, standardFontDataUrl: PDFJS + 'standard_fonts/', useSystemFonts: false }).promise;
      const pg = await alt.getPage(i); const r = await extractPage(pg, true); pg.cleanup(); return r.lines;
    } catch (e) { console.warn('texto alt', e); alt = false; return []; }
  };
  const N = pdf.numPages; const pages = []; let ocrUsed = false, ocrFail = false, textLines = 0;
  for (let i = 1; i <= N; i++) {
    $('#progS').textContent = `Separando fotos e informações · página ${i} de ${N}`;
    const page = await pdf.getPage(i);
    let pg = null;
    try { pg = await extractPage(page); } catch (e) { console.warn(e); prog.log(`Página ${i}: não foi possível ler`, 'e'); pg = { imgs: [], lines: [], area: 1, w: 1, h: 1 }; }
    if (!pg.lines.length && pg.imgs.length) pg.lines = await altText(i);
    if (!pg.lines.length && pg.imgs.length) {
      if (!ocrUsed) { prog.log('Os textos deste PDF estão como imagem. Lendo as letras (na 1ª vez baixa o leitor, pode demorar)…'); ocrUsed = true; }
      $('#progS').textContent = `Lendo os textos da página ${i} de ${N}`;
      try { pg.lines = await ocrPage(page, pg.imgs, pg.area); } catch (e) { console.warn('ocr', e); if (!ocrFail) prog.log('Não foi possível ler os textos em imagem: ' + e.message, 'e'); ocrFail = true; }
    }
    textLines += pg.lines.length; pages.push(pg);
    page.cleanup(); prog.set(10 + 60 * i / N); await sleep(0);
  }
  prog.log(textLines ? `Textos lidos: ${textLines} linhas em ${N} páginas.` : 'Nenhum texto encontrado no PDF: os produtos virão sem informações (preencha no editor).', textLines ? 'k' : 'e');
  if (ocrWorker) { try { await ocrWorker.terminate(); } catch { } ocrWorker = null; }
  if (alt) { try { alt.destroy(); } catch { } }
  // elementos que se repetem em muitas páginas (logo, fundo, cabeçalho, rodapé)
  const posKey = (m, p) => m.sig + '@' + Math.round(m.x / p.w * 20) + ',' + Math.round(m.y / p.h * 20) + ',' + Math.round(m.w / p.w * 20);
  const rep = (key) => { const cnt = new Map(); pages.forEach(p => new Set(p[key === 'img' ? 'imgs' : 'lines'].map(x => key === 'img' ? posKey(x, p) : norm(x.text))).forEach(k => cnt.set(k, (cnt.get(k) || 0) + 1))); return cnt; };
  const minRep = Math.max(3, Math.ceil(N * 0.4));
  const imgRep = rep('img'), lineRep = rep('line');
  const groups = [];
  pages.forEach((p, pi) => {
    let imgs = N >= 3 ? p.imgs.filter(m => !(imgRep.get(posKey(m, p)) >= minRep && (m.area < p.area * 0.15 || m.area > p.area * 0.8))) : p.imgs;
    const seen = new Set(); imgs = imgs.filter(m => !seen.has(m.sig) && seen.add(m.sig));
    const lines = N >= 3 ? p.lines.filter(l => lineRep.get(norm(l.text)) < minRep || isInfoLine(l.text)) : p.lines;
    if (!imgs.length) return;
    const sorted = [...imgs].sort((a, b) => b.area - a.area);
    const anchors = sorted.filter(m => m.area >= sorted[0].area * 0.55 && m.area >= p.area * 0.05);
    const refCount = lines.filter(l => /\b(ref(er[eê]ncia)?|c[oó]d(igo)?)\b/i.test(l.text)).length;
    const split = anchors.length >= 2 && refCount >= 2;
    const heads = split ? anchors : [sorted[0]];
    const gs = heads.map(a => ({ page: pi + 1, main: a, imgs: [a], lines: [] }));
    const near = o => gs.reduce((b, g) => { const d = Math.hypot(o.cx - g.main.cx, (o.cy ?? o.y) - g.main.cy); return d < b.d ? { g, d } : b; }, { g: gs[0], d: Infinity }).g;
    imgs.forEach(m => { if (!heads.includes(m)) near(m).imgs.push(m); });
    lines.forEach(l => near({ cx: l.cx, cy: l.y }).lines.push(l));
    gs.forEach(g => { g.imgs = [g.main, ...g.imgs.slice(1).sort((a, b) => a.y - b.y || a.x - b.x)]; g.lines.sort((a, b) => a.y - b.y || a.x - b.x); groups.push(g); });
  });
  groups.forEach(g => g.info = parseInfo(g.lines));
  let keep = groups;
  const withInfo = groups.filter(g => g.info.ref || g.info.colors.length || g.info.sizes.length);
  if (groups.length >= 3 && withInfo.length >= groups.length * 0.6 && withInfo.length < groups.length) {
    prog.log(`${groups.length - withInfo.length} página(s) sem dados de produto (capa, contato) foram ignoradas.`);
    keep = withInfo;
  }
  if (!keep.length) throw new Error('Não encontrei fotos de produtos neste PDF.');
  prog.log(`${keep.length} produtos encontrados no PDF.`, 'k');
  return keep.map(g => ({ page: g.page, info: g.info, raw: g.lines.map(l => l.text).slice(0, 60), canvases: g.imgs.map(m => m.canvas) }));
}
async function importPdf(buf, meta) { return saveItems(meta, await parsePdf(buf)); }

async function importPhotos(files) {
  prog.open('Importando fotos…');
  const cat = { id: uid(), name: 'Fotos avulsas · ' + new Date().toLocaleDateString('pt-BR'), url: '', source: 'fotos', created: Date.now(), count: 0, cover: null };
  let n = 0;
  for (const f of files) {
    try { const id = await storeBlob(f); const base = f.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ');
      await DB.put('products', { id: uid(), catalogId: cat.id, order: n++, name: /^(img|dsc|whatsapp|image|foto)/i.test(base) ? `Produto ${n}` : base, ref: '', colors: [], sizes: [], desc: '', images: [id], main: id, crop: { z: 1, x: 0.5, y: 0.35 }, tag: '' });
      if (!cat.cover) cat.cover = id;
    } catch (e) { prog.log(`${f.name}: não foi possível ler`, 'e'); }
    prog.set(100 * n / files.length);
  }
  cat.count = n; await DB.put('catalogs', cat); await openCatalog(cat.id);
  prog.finish('Fotos importadas!', 'Preencha nome, cores e tamanhos no editor.', [{ label: 'Criar banners', fn: () => { S.idx = 0; go('editor'); } }]);
}

/* ================= Catálogos ================= */
async function loadCatalogs() { S.catalogs = (await DB.all('catalogs')).sort((a, b) => b.created - a.created); }
async function openCatalog(id) {
  S.catId = id; S.sel.clear(); S.idx = 0;
  S.products = (await DB.byCatalog(id)).sort((a, b) => a.order - b.order);
  await loadCatalogs(); savePrefs();
}
async function renderCatalogs() {
  await loadCatalogs();
  const el = $('#clist');
  if (!S.catalogs.length) { el.innerHTML = '<div class="empty"><b>Nenhum catálogo ainda</b>Cole o link do catálogo ao lado para começar.</div>'; return; }
  el.innerHTML = S.catalogs.map(c => `<div class="citem" data-id="${esc(c.id)}">
    <img alt="" data-img="${esc(c.cover || '')}">
    <div class="tx"><b>${esc(c.name)}</b><small>${c.count} produtos · ${new Date(c.created).toLocaleDateString('pt-BR')}${c.id === S.catId ? ' · aberto' : ''}</small></div>
    <div class="acts"><button class="btn sm" data-a="open">Abrir</button>${c.url ? '<button class="btn ghost sm" data-a="re">Atualizar</button>' : ''}<button class="btn danger sm" data-a="del" aria-label="Excluir">Excluir</button></div></div>`).join('');
  $$('img[data-img]', el).forEach(async im => { if (im.dataset.img) im.src = await imgUrl(im.dataset.img); });
}
$('#clist').addEventListener('click', async e => {
  const b = e.target.closest('button[data-a]'); if (!b) return;
  const id = b.closest('.citem').dataset.id, c = S.catalogs.find(x => x.id === id);
  if (b.dataset.a === 'open') { await openCatalog(id); go('products'); }
  if (b.dataset.a === 'del') {
    if (b.dataset.sure !== '1') { b.dataset.sure = '1'; b.textContent = 'Confirmar'; setTimeout(() => { b.dataset.sure = ''; b.textContent = 'Excluir'; }, 3000); return; }
    await deleteCatalog(id); toast('Catálogo excluído'); renderCatalogs();
  }
  if (b.dataset.a === 're') { await deleteCatalog(id); importUrl(c.url); }
});
async function deleteCatalog(id) {
  const ps = await DB.byCatalog(id);
  for (const p of ps) { for (const im of p.images) await DB.del('images', im); await DB.del('products', p.id); }
  const c = await DB.get('catalogs', id); if (c?.cover) await DB.del('images', c.cover).catch(() => { });
  await DB.del('catalogs', id);
  if (S.catId === id) { S.catId = null; S.products = []; S.sel.clear(); savePrefs(); }
}
$('#urlForm').addEventListener('submit', e => { e.preventDefault(); const u = $('#urlIn').value.trim(); if (u) importUrl(u); });
$('#pdfIn').addEventListener('change', async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  prog.open('Lendo o catálogo…');
  const meta = pendingMeta || { name: f.name.replace(/\.pdf$/i, '').replace(/[_-]+/g, ' '), source: 'pdf' }; pendingMeta = null;
  try { await importPdf(await f.arrayBuffer(), meta); }
  catch (err) { console.error(err); prog.log(err.message, 'e'); prog.finish('Não consegui ler este PDF', err.message); }
});
$('#photosIn').addEventListener('change', e => { const fs = [...e.target.files]; e.target.value = ''; if (fs.length) importPhotos(fs); });

/* ================= Produtos ================= */
function filtered() { const q = norm(S.q); return S.products.filter(p => !q || norm(p.name + ' ' + p.ref).includes(q)); }
async function renderProducts() {
  const g = $('#pgrid');
  const cat = S.catalogs.find(c => c.id === S.catId);
  $('#pTitle').textContent = cat ? cat.name : 'Produtos';
  $('#pSub').textContent = cat ? `${S.products.length} produtos · toque na foto para criar o banner` : 'Abra um catálogo para ver os produtos.';
  updateBatchBtn();
  if (!S.products.length) { g.innerHTML = `<div class="empty" style="grid-column:1/-1"><b>Nenhum produto aberto</b>Importe ou abra um catálogo na aba Catálogos.</div>`; return; }
  const list = filtered();
  g.innerHTML = list.map(p => `<div class="pcard${S.sel.has(p.id) ? ' sel' : ''}" data-id="${esc(p.id)}">
    <div class="im" data-a="edit"><img alt="" loading="lazy" data-img="${esc(p.main)}"><span class="nimg">${p.images.length} foto${p.images.length > 1 ? 's' : ''}</span></div>
    <button class="ck" data-a="sel" aria-label="Selecionar"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3"><path d="M5 12l5 5 9-10"/></svg></button>
    <div class="bd"><b>${esc(p.name)}</b><small>${p.ref ? 'Ref. ' + esc(p.ref) : '&nbsp;'}${p.colors.length ? ' · ' + p.colors.length + ' cor' + (p.colors.length > 1 ? 'es' : '') : ''}${p.price ? ' · R$ ' + esc(p.price) : ''}</small>
    <div class="acts"><button class="btn sm" data-a="edit">Criar banner</button><button class="btn danger sm" data-a="del" aria-label="Remover produto" title="Remover">✕</button></div></div></div>`).join('') || '<div class="empty" style="grid-column:1/-1">Nada encontrado.</div>';
  $$('img[data-img]', g).forEach(async im => { im.src = await imgUrl(im.dataset.img); });
}
function updateBatchBtn() { const b = $('#batchBtn'); b.textContent = `Gerar banners (${S.sel.size})`; b.disabled = !S.sel.size; $('#selAll').textContent = S.sel.size && S.sel.size === filtered().length ? 'Limpar seleção' : 'Selecionar todos'; }
$('#pgrid').addEventListener('click', async e => {
  const a = e.target.closest('[data-a]'); if (!a) return; const card = a.closest('.pcard'); const id = card.dataset.id;
  if (a.dataset.a === 'sel') { S.sel.has(id) ? S.sel.delete(id) : S.sel.add(id); card.classList.toggle('sel'); updateBatchBtn(); }
  if (a.dataset.a === 'edit') { S.idx = S.products.findIndex(p => p.id === id); go('editor'); }
  if (a.dataset.a === 'del') {
    if (a.dataset.sure !== '1') { a.dataset.sure = '1'; a.textContent = 'Remover?'; setTimeout(() => { a.dataset.sure = ''; a.textContent = '✕'; }, 3000); return; }
    const p = S.products.find(x => x.id === id); await DB.del('products', id); S.products = S.products.filter(x => x.id !== id); S.sel.delete(id);
    const c = await DB.get('catalogs', p.catalogId); if (c) { c.count = S.products.length; await DB.put('catalogs', c); }
    renderProducts();
  }
});
$('#pSearch').addEventListener('input', debounce(e => { S.q = e.target.value; renderProducts(); }, 150));
$('#selAll').addEventListener('click', () => { const l = filtered(); if (S.sel.size && S.sel.size === l.length) S.sel.clear(); else l.forEach(p => S.sel.add(p.id)); renderProducts(); });

/* ================= Motor de banners ================= */
const FMT = { story: [1080, 1920], portrait: [1080, 1350], square: [1080, 1080] };
const SERIF = '"Playfair Display", Georgia, serif', SANS = 'Montserrat, Arial, sans-serif', SCRIPT = '"Great Vibes", "Brush Script MT", cursive';
const F = (w, size, fam) => `${w} ${Math.max(1, Math.round(size))}px ${fam}`;
let fontsReady = null;
function loadFonts() {
  if (!fontsReady) fontsReady = Promise.all(['500 40px "Playfair Display"', '600 40px "Playfair Display"', '700 40px "Playfair Display"', 'italic 500 40px "Playfair Display"', 'italic 600 40px "Playfair Display"', '400 40px Montserrat', '500 40px Montserrat', '600 40px Montserrat', '700 40px Montserrat', '800 40px Montserrat', '40px "Great Vibes"'].map(f => document.fonts.load(f).catch(() => { }))).catch(() => { });
  return fontsReady;
}
function rr(ctx, x, y, w, h, r) { r = Math.min(r, w / 2, h / 2); ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath(); }
function cover(ctx, img, x, y, w, h, c = { z: 1, x: 0.5, y: 0.35 }, clip) {
  if (!img) return; const iw = img.naturalWidth || img.width, ih = img.naturalHeight || img.height;
  const s = Math.max(w / iw, h / ih) * (c.z || 1), dw = iw * s, dh = ih * s;
  ctx.save(); if (clip) clip(); else { ctx.beginPath(); ctx.rect(x, y, w, h); } ctx.clip();
  ctx.drawImage(img, x + (w - dw) * (c.x ?? 0.5), y + (h - dh) * (c.y ?? 0.35), dw, dh); ctx.restore();
}
function spacedW(ctx, t, sp) { return ctx.measureText(t).width + sp * Math.max(0, [...t].length - 1); }
function spaced(ctx, t, x, y, sp, align = 'left') {
  const w = spacedW(ctx, t, sp); let cx = align === 'center' ? x - w / 2 : align === 'right' ? x - w : x;
  ctx.save(); ctx.textAlign = 'left'; for (const ch of t) { ctx.fillText(ch, cx, y); cx += ctx.measureText(ch).width + sp; } ctx.restore(); return w;
}
function wrap(ctx, text, maxW, maxLines) {
  const words = String(text).split(/\s+/).filter(Boolean), lines = []; let cur = '';
  for (const w of words) { const t = cur ? cur + ' ' + w : w; if (!cur || ctx.measureText(t).width <= maxW) cur = t; else { lines.push(cur); cur = w; } }
  if (cur) lines.push(cur);
  let out = lines;
  if (lines.length > maxLines) { out = lines.slice(0, maxLines); out[maxLines - 1] += ' ' + lines.slice(maxLines).join(' '); }
  return out.map((l, i) => { if (ctx.measureText(l).width <= maxW && !(i === maxLines - 1 && lines.length > maxLines)) return l; let s = l; while (s.length > 1 && ctx.measureText(s + '…').width > maxW) s = s.slice(0, -1); return s.trimEnd() + '…'; });
}
/* blocos de texto empilháveis */
function T(ctx, text, o) {
  if (!text) return null;
  let size = o.size;
  for (; ;) { ctx.font = F(o.w || 400, size, o.fam || SANS); const ls = wrap(ctx, text, o.maxW, 99); if ((ls.length <= (o.lines || 1) && ls.every(l => ctx.measureText(l).width <= o.maxW)) || size <= (o.min || size * 0.6)) break; size -= Math.max(1, size * 0.04); }
  ctx.font = F(o.w || 400, size, o.fam || SANS);
  const lines = wrap(ctx, o.upper ? text.toUpperCase() : text, o.maxW, o.lines || 1), lh = size * (o.lh || 1.12);
  return {
    h: size * 1.05 + (lines.length - 1) * lh, g: o.g, draw(y) {
      ctx.save(); ctx.font = F(o.w || 400, size, o.fam || SANS); ctx.fillStyle = o.color; ctx.textBaseline = 'alphabetic';
      if (o.shadow) { ctx.shadowColor = 'rgba(0,0,0,.45)'; ctx.shadowBlur = size * 0.35; ctx.shadowOffsetY = size * 0.04; }
      lines.forEach((l, i) => { const by = y + size * 0.86 + i * lh; if (o.sp) spaced(ctx, l, o.x, by, o.sp, o.align); else { ctx.textAlign = o.align || 'left'; ctx.fillText(l, o.x, by); } });
      ctx.restore();
    }
  };
}
function chips(ctx, items, o) {
  if (!items || !items.length) return null;
  const fs = o.fs, h = fs * 2.15, pad = fs * 0.85, gap = fs * 0.5, dot = o.dots ? fs * 0.95 : 0;
  ctx.font = F(600, fs, SANS);
  let list = items.slice(0, o.max || 12);
  const wOf = t => ctx.measureText(t).width + pad * 2 + (o.dots && colorHex(t) ? dot + fs * 0.45 : 0);
  const rows = []; let row = [], rw = 0;
  for (const t of list) { const w = Math.min(wOf(t), o.maxW); if (row.length && rw + gap + w > o.maxW) { rows.push({ row, rw }); row = []; rw = 0; } rw += (row.length ? gap : 0) + w; row.push({ t, w }); }
  if (row.length) rows.push({ row, rw });
  const R = rows.slice(0, o.rows || 2);
  return {
    h: R.length * h + (R.length - 1) * gap, g: o.g, draw(y) {
      ctx.save(); ctx.font = F(600, fs, SANS); ctx.textBaseline = 'middle';
      R.forEach((r, ri) => {
        let x = o.align === 'center' ? o.x - r.rw / 2 : o.align === 'right' ? o.x - r.rw : o.x; const yy = y + ri * (h + gap);
        r.row.forEach(({ t, w }) => {
          rr(ctx, x, yy, w, h, h / 2);
          if (o.bg) { ctx.fillStyle = o.bg; ctx.fill(); }
          if (o.border) { ctx.lineWidth = Math.max(1, fs * 0.08); ctx.strokeStyle = o.border; ctx.stroke(); }
          let tx = x + pad; const hex = o.dots && colorHex(t);
          if (hex) { ctx.beginPath(); ctx.arc(tx + dot / 2, yy + h / 2, dot / 2, 0, Math.PI * 2); ctx.fillStyle = hex; ctx.fill(); ctx.lineWidth = Math.max(1, fs * 0.07); ctx.strokeStyle = o.dotRing || 'rgba(0,0,0,.25)'; ctx.stroke(); tx += dot + fs * 0.45; }
          ctx.fillStyle = o.color; ctx.textAlign = 'left';
          let s = t; while (s.length > 1 && ctx.measureText(s).width > w - (tx - x) - pad + fs * 0.3) s = s.slice(0, -1);
          ctx.fillText(s === t ? t : s + '…', tx, yy + h / 2 + fs * 0.04); x += w + gap;
        });
      });
      ctx.restore();
    }
  };
}
function thumbs(ctx, imgs, o) {
  if (!imgs || !imgs.length) return null;
  const n = Math.min(imgs.length, o.max || 4), sz = o.size, gap = o.gap ?? sz * 0.14, tw = n * sz + (n - 1) * gap;
  const labels = o.labels && o.labels.length === imgs.length ? o.labels : null;
  const lh = labels ? sz * 0.26 : 0;
  return {
    h: sz * (o.ratio || 1) + lh, g: o.g, draw(y) {
      let x = o.align === 'center' ? o.x - tw / 2 : o.align === 'right' ? o.x - tw : o.x; const H = sz * (o.ratio || 1);
      for (let i = 0; i < n; i++) {
        const clip = () => { if (o.round) { ctx.beginPath(); ctx.arc(x + sz / 2, y + H / 2, sz / 2, 0, Math.PI * 2); } else rr(ctx, x, y, sz, H, sz * 0.12); };
        ctx.save(); ctx.shadowColor = 'rgba(0,0,0,.25)'; ctx.shadowBlur = sz * 0.12; clip(); ctx.fillStyle = o.ring || '#fff'; ctx.fill(); ctx.restore();
        cover(ctx, imgs[i], x, y, sz, H, { z: 1, x: 0.5, y: 0.3 }, clip);
        if (o.ring) { clip(); ctx.lineWidth = sz * 0.045; ctx.strokeStyle = o.ring; ctx.stroke(); }
        if (labels) { ctx.save(); ctx.font = F(600, sz * 0.15, SANS); ctx.fillStyle = o.labelColor || '#333'; ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic'; let s = labels[i]; while (s.length > 1 && ctx.measureText(s).width > sz) s = s.slice(0, -1); ctx.fillText(s, x + sz / 2, y + H + sz * 0.21); ctx.restore(); }
        x += sz + gap;
      }
    }
  };
}
function header(ctx, d, o) {
  const s = d.s, name = (d.brand.store || '').trim(); if (!d.logo && !name) return null;
  const L = (o.logo || 68) * s, fs = (o.fs || 26) * s, sp = 3 * s;
  ctx.font = F(600, fs, SANS); const up = name.toUpperCase(); const tw = name ? Math.min(spacedW(ctx, up, sp), d.W * 0.7) : 0;
  const total = (d.logo ? L + (name ? 18 * s : 0) : 0) + tw;
  return {
    h: L, g: o.g, draw(y) {
      let x = o.align === 'center' ? o.x - total / 2 : o.align === 'right' ? o.x - total : o.x;
      if (d.logo) { const clip = () => { ctx.beginPath(); ctx.arc(x + L / 2, y + L / 2, L / 2, 0, Math.PI * 2); }; ctx.save(); clip(); ctx.fillStyle = '#fff'; ctx.fill(); ctx.restore(); cover(ctx, d.logo, x, y, L, L, { z: 1, x: 0.5, y: 0.5 }, clip); x += L + (name ? 18 * s : 0); }
      if (name) { ctx.save(); ctx.font = F(600, fs, SANS); ctx.fillStyle = o.color; ctx.textBaseline = 'middle'; if (o.shadow) { ctx.shadowColor = 'rgba(0,0,0,.5)'; ctx.shadowBlur = 10 * s; } spaced(ctx, up, x, y + L / 2, sp, 'left'); ctx.restore(); }
    }
  };
}
function priceB(ctx, d, o) {
  if (!d.price) return null;
  const size = o.size, small = size * 0.46, fam = o.fam || SANS, w = o.w || 700, padX = o.bg ? size * 0.45 : 0, H = o.bg ? size * 1.42 : size * 1.02;
  return {
    h: H, g: o.g, draw(y) {
      ctx.save();
      ctx.font = F(w, small, fam); const w1 = ctx.measureText('R$').width + small * 0.28;
      ctx.font = F(w, size, fam); const w2 = ctx.measureText(d.price).width;
      const bw = w1 + w2 + padX * 2; const x0 = o.align === 'center' ? o.x - bw / 2 : o.align === 'right' ? o.x - bw : o.x;
      if (o.bg) { ctx.save(); if (o.shadow) { ctx.shadowColor = 'rgba(0,0,0,.3)'; ctx.shadowBlur = size * 0.3; } rr(ctx, x0, y, bw, H, o.radius ?? H / 2); ctx.fillStyle = o.bg; ctx.fill(); ctx.restore(); }
      else if (o.shadow) { ctx.shadowColor = 'rgba(0,0,0,.45)'; ctx.shadowBlur = size * 0.3; }
      const base = o.bg ? y + H / 2 + size * 0.35 : y + size * 0.86;
      ctx.fillStyle = o.color; ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
      ctx.font = F(w, small, fam); ctx.fillText('R$', x0 + padX, base - size * 0.36);
      ctx.font = F(w, size, fam); ctx.fillText(d.price, x0 + padX + w1, base);
      ctx.restore();
    }
  };
}
function contactLine(d) { const b = d.brand, p = []; if (b.whats) p.push('WhatsApp ' + b.whats.trim()); if (b.insta) p.push('@' + b.insta.trim().replace(/^@/, '')); return p.join('   ·   '); }
function stack(blocks, y, dir = 'down', gap = 20) {
  const bs = blocks.filter(Boolean); const tot = bs.reduce((a, b, i) => a + b.h + (i ? (b.g ?? gap) : 0), 0);
  let cy = dir === 'up' ? y - tot : dir === 'mid' ? y - tot / 2 : y;
  bs.forEach((b, i) => { if (i) cy += (b.g ?? gap); b.draw(cy); cy += b.h; }); return tot;
}
const H_ = (blocks, gap) => { const bs = blocks.filter(Boolean); return bs.reduce((a, b, i) => a + b.h + (i ? (b.g ?? gap) : 0), 0); };
const gapB = (h, g) => ({ h, g, draw() { } });
function line(ctx, x, w, color, h, align = 'left', g) { return { h, g, draw(y) { ctx.fillStyle = color; ctx.fillRect(align === 'center' ? x - w / 2 : x, y, w, h); } }; }
function vgrad(ctx, y0, y1, stops) { const g = ctx.createLinearGradient(0, y0, 0, y1); stops.forEach(([p, c]) => g.addColorStop(p, c)); return g; }
function shade(hex, amt) { const n = parseInt(hex.replace('#', ''), 16); let r = n >> 16, g = (n >> 8) & 255, b = n & 255; const f = v => Math.max(0, Math.min(255, Math.round(amt < 0 ? v * (1 + amt) : v + (255 - v) * amt))); return '#' + [f(r), f(g), f(b)].map(v => v.toString(16).padStart(2, '0')).join(''); }
function lum(hex) { const n = parseInt(hex.replace('#', ''), 16); return (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255; }

/* ---------- Modelos ---------- */
const TEMPLATES = [
  { id: 'elegance', name: 'Elegance', draw: tElegance },
  { id: 'clean', name: 'Clean', draw: tClean },
  { id: 'romance', name: 'Romântico', draw: tRomance },
  { id: 'vitrine', name: 'Vitrine de cores', draw: tVitrine },
  { id: 'launch', name: 'Lançamento', draw: tLaunch },
  { id: 'editorial', name: 'Editorial', draw: tEditorial }
];

function tElegance(ctx, d) {
  const { W, H, s } = d, gold = '#d9b77e', x = 70 * s, mw = W - 140 * s;
  ctx.fillStyle = '#140b0e'; ctx.fillRect(0, 0, W, H);
  cover(ctx, d.main, 0, 0, W, H, d.crop);
  ctx.fillStyle = vgrad(ctx, 0, H * 0.24, [[0, 'rgba(12,6,9,.62)'], [1, 'rgba(12,6,9,0)']]); ctx.fillRect(0, 0, W, H * 0.24);
  const foot = [
    d.cta && T(ctx, d.cta, { x, maxW: mw, size: 36 * s, fam: SERIF, w: 500, color: gold, lines: 1 }),
    d.contact && T(ctx, d.contact, { x, maxW: mw, size: 25 * s, w: 500, color: 'rgba(255,255,255,.88)', g: 10 * s })
  ];
  const info = [
    d.thumbs && thumbs(ctx, d.refs, { x, size: (d.sq ? 104 : 128) * s, round: true, ring: '#fff', g: 0 }),
    d.tag && T(ctx, d.tag, { x, maxW: mw, size: 26 * s, w: 600, color: gold, upper: true, sp: 6 * s, g: 34 * s }),
    d.name && T(ctx, d.name, { x, maxW: mw, size: (d.sq ? 70 : 86) * s, min: 44 * s, fam: SERIF, w: 600, color: '#fff', lines: 2, lh: 1.06, shadow: true, g: 16 * s }),
    d.ref && T(ctx, 'Ref. ' + d.ref, { x, maxW: mw, size: 27 * s, w: 500, color: gold, g: 12 * s }),
    priceB(ctx, d, { x, size: (d.sq ? 44 : 52) * s, bg: gold, color: '#1a0f12', g: 20 * s }),
    (d.colors || d.sizes) && line(ctx, x, 110 * s, gold, 2 * s, 'left', 26 * s),
    d.colors && chips(ctx, d.colors, { x, maxW: mw, fs: 23 * s, dots: true, bg: 'rgba(255,255,255,.12)', border: 'rgba(255,255,255,.35)', color: '#fff', dotRing: 'rgba(255,255,255,.7)', g: 26 * s }),
    d.sizes && chips(ctx, d.sizes, { x, maxW: mw, fs: 23 * s, border: gold, color: gold, g: 14 * s }),
    d.desc && T(ctx, d.desc, { x, maxW: mw, size: 25 * s, color: 'rgba(255,255,255,.85)', lines: 2, lh: 1.35, g: 20 * s })
  ];
  const fh = H_(foot, 10 * s), ih = H_(info, 20 * s), bottom = H - d.safeB;
  const top = bottom - fh - 44 * s - ih;
  ctx.fillStyle = vgrad(ctx, Math.max(0, top - 260 * s), H, [[0, 'rgba(12,6,9,0)'], [0.35, 'rgba(12,6,9,.72)'], [1, 'rgba(12,6,9,.95)']]); ctx.fillRect(0, Math.max(0, top - 260 * s), W, H);
  stack([header(ctx, d, { x: W / 2, align: 'center', color: '#fff', shadow: true })], d.safeT);
  stack(foot, bottom, 'up', 10 * s);
  stack(info, bottom - fh - 44 * s, 'up', 20 * s);
}

function tClean(ctx, d) {
  const { W, H, s } = d, ink = '#221418', muted = '#8a7a7d';
  ctx.fillStyle = '#faf7f4'; ctx.fillRect(0, 0, W, H);
  const hd = header(ctx, d, { x: W / 2, align: 'center', color: ink, logo: 60 });
  if (d.sq) {
    const px = 50 * s, py = 50 * s, pw = W * 0.52, ph = H - 100 * s;
    rr(ctx, px, py, pw, ph, 26 * s); ctx.save(); ctx.clip(); cover(ctx, d.main, px, py, pw, ph, d.crop); ctx.restore();
    const x = px + pw + 50 * s, mw = W - x - 50 * s;
    const col = [
      hd && header(ctx, d, { x, align: 'left', color: ink, logo: 52, fs: 20 }),
      d.tag && T(ctx, d.tag, { x, maxW: mw, size: 20 * s, w: 600, color: muted, upper: true, sp: 4 * s, g: 40 * s }),
      d.name && T(ctx, d.name, { x, maxW: mw, size: 54 * s, min: 34 * s, fam: SERIF, w: 600, color: ink, lines: 3, lh: 1.08, g: 12 * s }),
      d.ref && T(ctx, 'Ref. ' + d.ref, { x, maxW: mw, size: 22 * s, w: 500, color: muted, g: 10 * s }),
      priceB(ctx, d, { x, size: 40 * s, color: ink, g: 14 * s }),
      d.colors && chips(ctx, d.colors, { x, maxW: mw, fs: 19 * s, dots: true, bg: '#fff', border: '#e4d6d2', color: ink, rows: 3, g: 28 * s }),
      d.sizes && chips(ctx, d.sizes, { x, maxW: mw, fs: 19 * s, border: ink, color: ink, g: 12 * s }),
      d.thumbs && thumbs(ctx, d.refs, { x, size: 92 * s, max: 3, g: 24 * s }),
      d.cta && T(ctx, d.cta, { x, maxW: mw, size: 22 * s, w: 700, color: ink, lines: 2, g: 30 * s }),
      d.contact && T(ctx, d.contact, { x, maxW: mw, size: 19 * s, w: 500, color: muted, lines: 2, g: 8 * s })
    ];
    stack(col, H / 2, 'mid', 18 * s); return;
  }
  const x = W / 2, mw = W - 160 * s;
  const info = [
    d.tag && T(ctx, d.tag, { x, maxW: mw, size: 22 * s, w: 600, color: muted, upper: true, sp: 5 * s, align: 'center' }),
    d.name && T(ctx, d.name, { x, maxW: mw, size: 66 * s, min: 40 * s, fam: SERIF, w: 600, color: ink, lines: 2, lh: 1.06, align: 'center', g: 14 * s }),
    d.ref && T(ctx, 'Ref. ' + d.ref, { x, maxW: mw, size: 24 * s, w: 500, color: muted, align: 'center', g: 10 * s }),
    priceB(ctx, d, { x, size: 54 * s, color: ink, align: 'center', g: 14 * s }),
    d.colors && chips(ctx, d.colors, { x, maxW: mw, fs: 22 * s, dots: true, bg: '#fff', border: '#e4d6d2', color: ink, align: 'center', g: 26 * s }),
    d.sizes && chips(ctx, d.sizes, { x, maxW: mw, fs: 22 * s, border: ink, color: ink, align: 'center', g: 12 * s }),
    d.desc && T(ctx, d.desc, { x, maxW: mw, size: 23 * s, color: muted, lines: 2, lh: 1.35, align: 'center', g: 18 * s })
  ];
  const ctaB = d.cta ? (() => { ctx.font = F(700, 24 * s, SANS); const w = Math.min(ctx.measureText(d.cta).width + 70 * s, mw); const h = 64 * s; return { h, draw(y) { rr(ctx, x - w / 2, y, w, h, h / 2); ctx.fillStyle = ink; ctx.fill(); ctx.save(); ctx.font = F(700, 24 * s, SANS); ctx.fillStyle = '#fff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; let t = d.cta; while (t.length > 1 && ctx.measureText(t).width > w - 50 * s) t = t.slice(0, -1); ctx.fillText(t === d.cta ? t : t + '…', x, y + h / 2); ctx.restore(); } }; })() : null;
  const foot = [ctaB, d.contact && T(ctx, d.contact, { x, maxW: mw, size: 22 * s, w: 500, color: muted, align: 'center', g: 14 * s })];
  const bottom = H - d.safeB, fh = H_(foot, 14 * s), ih = H_(info, 18 * s);
  const py = d.safeT + (hd ? hd.h + 34 * s : 0), pb = bottom - fh - (fh ? 40 * s : 0) - ih - 44 * s, px = 60 * s, pw = W - 120 * s, ph = Math.max(200 * s, pb - py);
  if (hd) hd.draw(d.safeT);
  rr(ctx, px, py, pw, ph, 30 * s); ctx.save(); ctx.clip(); cover(ctx, d.main, px, py, pw, ph, d.crop); ctx.restore();
  if (d.thumbs) { const t = thumbs(ctx, d.refs, { x: px + 26 * s, size: 112 * s, ratio: 1.2, ring: '#fff' }); t && t.draw(py + ph - t.h - 26 * s); }
  stack(info, py + ph + 44 * s, 'down', 18 * s);
  stack(foot, bottom, 'up', 14 * s);
}

function tRomance(ctx, d) {
  const { W, H, s } = d, wine = '#5b1a2c', rose = '#9a5a66';
  ctx.fillStyle = '#f4e1dc'; ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = '#ecd0c9'; [[W * 0.92, H * 0.1, 260], [W * 0.05, H * 0.78, 210], [W * 0.98, H * 0.66, 120]].forEach(([cx, cy, r]) => { ctx.beginPath(); ctx.arc(cx, cy, r * s, 0, Math.PI * 2); ctx.fill(); });
  const arch = (ax, ay, aw, ah, off = 0) => { const r = aw / 2 + off; ctx.beginPath(); ctx.moveTo(ax - off, ay + ah + off); ctx.lineTo(ax - off, ay + aw / 2); ctx.arc(ax + aw / 2, ay + aw / 2, r, Math.PI, 0); ctx.lineTo(ax + aw + off, ay + ah + off); ctx.closePath(); };
  const hd = header(ctx, d, { x: W / 2, align: 'center', color: wine, logo: 62 });
  const script = d.tag && T(ctx, d.tag, { x: W / 2, maxW: W * 0.8, size: (d.sq ? 84 : 112) * s, fam: SCRIPT, color: '#8c3b4a', align: 'center' });
  if (d.sq) {
    const aw = W * 0.44, ax = 56 * s, ay = 56 * s, ah = H - 112 * s;
    ctx.lineWidth = 3 * s; ctx.strokeStyle = '#c79a8f'; arch(ax, ay, aw, ah, 16 * s); ctx.stroke();
    arch(ax, ay, aw, ah); ctx.save(); ctx.clip(); cover(ctx, d.main, ax, ay, aw, ah, d.crop); ctx.restore();
    const cx = ax + aw + (W - ax - aw) / 2, mw = W - ax - aw - 100 * s;
    const col = [
      hd && header(ctx, d, { x: cx, align: 'center', color: wine, logo: 52, fs: 20 }),
      script && T(ctx, d.tag, { x: cx, maxW: mw, size: 76 * s, fam: SCRIPT, color: '#8c3b4a', align: 'center', g: 26 * s }),
      d.name && T(ctx, d.name, { x: cx, maxW: mw, size: 50 * s, min: 32 * s, fam: SERIF, w: 600, color: wine, lines: 3, lh: 1.08, align: 'center', g: 8 * s }),
      d.ref && T(ctx, 'Ref. ' + d.ref, { x: cx, maxW: mw, size: 21 * s, w: 500, color: rose, align: 'center', g: 10 * s }),
      priceB(ctx, d, { x: cx, size: 34 * s, bg: wine, color: '#fff', align: 'center', g: 16 * s }),
      d.colors && chips(ctx, d.colors, { x: cx, maxW: mw, fs: 18 * s, dots: true, bg: '#fff8f6', border: '#e3c3bc', color: wine, align: 'center', rows: 3, g: 24 * s }),
      d.sizes && chips(ctx, d.sizes, { x: cx, maxW: mw, fs: 18 * s, border: wine, color: wine, align: 'center', g: 10 * s }),
      d.thumbs && thumbs(ctx, d.refs, { x: cx, size: 80 * s, round: true, ring: '#fff', align: 'center', max: 4, g: 22 * s }),
      d.cta && T(ctx, d.cta, { x: cx, maxW: mw, size: 26 * s, fam: SERIF, w: 500, color: wine, lines: 2, align: 'center', g: 26 * s }),
      d.contact && T(ctx, d.contact, { x: cx, maxW: mw, size: 18 * s, w: 500, color: rose, lines: 2, align: 'center', g: 8 * s })
    ];
    stack(col, H / 2, 'mid', 16 * s); return;
  }
  const x = W / 2, mw = W - 150 * s;
  const info = [
    d.name && T(ctx, d.name, { x, maxW: mw, size: 62 * s, min: 38 * s, fam: SERIF, w: 600, color: wine, lines: 2, lh: 1.06, align: 'center' }),
    d.ref && T(ctx, 'Ref. ' + d.ref, { x, maxW: mw, size: 24 * s, w: 500, color: rose, align: 'center', g: 10 * s }),
    priceB(ctx, d, { x, size: 44 * s, bg: wine, color: '#fff', align: 'center', g: 16 * s }),
    d.colors && chips(ctx, d.colors, { x, maxW: mw, fs: 22 * s, dots: true, bg: '#fff8f6', border: '#e3c3bc', color: wine, align: 'center', g: 24 * s }),
    d.sizes && chips(ctx, d.sizes, { x, maxW: mw, fs: 22 * s, border: wine, color: wine, align: 'center', g: 12 * s }),
    d.desc && T(ctx, d.desc, { x, maxW: mw, size: 23 * s, color: rose, lines: 2, lh: 1.35, align: 'center', g: 18 * s })
  ];
  const foot = [d.cta && T(ctx, d.cta, { x, maxW: mw, size: 34 * s, fam: SERIF, w: 500, color: wine, align: 'center' }), d.contact && T(ctx, d.contact, { x, maxW: mw, size: 22 * s, w: 500, color: rose, align: 'center', g: 12 * s })];
  const bottom = H - d.safeB, fh = H_(foot, 12 * s), ih = H_(info, 16 * s), sh = script ? script.h * 0.55 : 0;
  const ay = d.safeT + (hd ? hd.h + 30 * s : 0), maxAh = bottom - fh - (fh ? 40 * s : 0) - ih - 30 * s - sh - ay;
  let aw = W * 0.74, ah = maxAh; if (ah < aw * 0.9) { aw = Math.max(W * 0.5, ah / 0.9); }
  const ax = (W - aw) / 2;
  if (hd) hd.draw(d.safeT);
  ctx.lineWidth = 3 * s; ctx.strokeStyle = '#c79a8f'; arch(ax, ay, aw, ah, 18 * s); ctx.stroke();
  arch(ax, ay, aw, ah); ctx.save(); ctx.clip(); cover(ctx, d.main, ax, ay, aw, ah, d.crop); ctx.restore();
  if (d.thumbs) { const t = thumbs(ctx, d.refs, { x: ax + aw + 10 * s, size: 96 * s, round: true, ring: '#fff', align: 'right', max: 4 }); if (t) { ctx.save(); t.draw(ay + ah - t.h * 0.5 - (script ? 40 * s : 0)); ctx.restore(); } }
  let y = ay + ah + 18 * s;
  if (script) { script.draw(y - script.h * 0.45); y += sh; }
  stack(info, y + 16 * s, 'down', 16 * s);
  stack(foot, bottom, 'up', 12 * s);
}

function tVitrine(ctx, d) {
  const { W, H, s } = d, ink = '#2a1a1e', muted = '#8a7479', acc = '#5b1a2c';
  ctx.fillStyle = '#f7f1ed'; ctx.fillRect(0, 0, W, H);
  const refs = d.thumbs ? d.refs : [], labels = d.colorsRaw.length === refs.length ? d.colorsRaw : null;
  const showChips = d.colors && !labels;
  if (d.sq) {
    const pw = W * 0.56, x = pw + 44 * s, mw = W - x - 44 * s;
    cover(ctx, d.main, 0, 0, pw, H, d.crop);
    ctx.fillStyle = acc; ctx.fillRect(pw, 0, 8 * s, H);
    const ts = Math.min(140 * s, (mw - 14 * s) / 2);
    const grid = refs.length ? { h: Math.ceil(Math.min(refs.length, 4) / 2) * (ts * 1.2 + (labels ? ts * 0.26 : 0) + 14 * s) - 14 * s, g: 24 * s, draw(y) { refs.slice(0, 4).forEach((im, i) => { const cx = x + (i % 2) * (ts + 14 * s), cy = y + Math.floor(i / 2) * (ts * 1.2 + (labels ? ts * 0.26 : 0) + 14 * s); const t = thumbs(ctx, [im], { x: cx, size: ts, ratio: 1.2, labels: labels ? [labels[i]] : null }); t.draw(cy); }); } } : null;
    const col = [
      header(ctx, d, { x, align: 'left', color: ink, logo: 50, fs: 19 }),
      d.tag && T(ctx, d.tag, { x, maxW: mw, size: 19 * s, w: 700, color: acc, upper: true, sp: 4 * s, g: 34 * s }),
      d.name && T(ctx, d.name, { x, maxW: mw, size: 46 * s, min: 30 * s, fam: SERIF, w: 600, color: ink, lines: 3, lh: 1.08, g: 10 * s }),
      d.ref && T(ctx, 'Ref. ' + d.ref, { x, maxW: mw, size: 20 * s, w: 500, color: muted, g: 8 * s }),
      priceB(ctx, d, { x, size: 38 * s, color: acc, g: 12 * s }),
      grid,
      showChips && chips(ctx, d.colors, { x, maxW: mw, fs: 18 * s, dots: true, bg: '#fff', border: '#e2d4cf', color: ink, rows: 3, g: 22 * s }),
      d.sizes && chips(ctx, d.sizes, { x, maxW: mw, fs: 18 * s, bg: acc, color: '#fff', g: 18 * s }),
      d.contact && T(ctx, d.contact, { x, maxW: mw, size: 18 * s, w: 600, color: ink, lines: 2, g: 26 * s })
    ];
    stack(col, H / 2, 'mid', 16 * s); return;
  }
  const x = 60 * s, mw = W - 120 * s;
  const hd = header(ctx, d, { x: W / 2, align: 'center', color: ink, logo: 60 });
  const n = Math.min(refs.length, 4), gap = 18 * s, ts = n ? Math.min(210 * s, (mw - (n - 1) * gap) / n) : 0;
  const row = n ? thumbs(ctx, refs, { x: W / 2, size: ts, ratio: 1.25, gap, align: 'center', labels, labelColor: ink }) : null;
  const info = [
    d.tag && T(ctx, d.tag, { x, maxW: mw, size: 22 * s, w: 700, color: acc, upper: true, sp: 5 * s }),
    d.name && T(ctx, d.name, { x, maxW: mw, size: 60 * s, min: 38 * s, fam: SERIF, w: 600, color: ink, lines: 2, lh: 1.06, g: 10 * s }),
    d.ref && T(ctx, 'Ref. ' + d.ref, { x, maxW: mw, size: 24 * s, w: 500, color: muted, g: 8 * s }),
    priceB(ctx, d, { x, size: 52 * s, color: acc, g: 12 * s }),
    showChips && chips(ctx, d.colors, { x, maxW: mw, fs: 22 * s, dots: true, bg: '#fff', border: '#e2d4cf', color: ink, g: 22 * s }),
    d.sizes && chips(ctx, d.sizes, { x, maxW: mw, fs: 22 * s, bg: acc, color: '#fff', g: 16 * s }),
    d.desc && T(ctx, d.desc, { x, maxW: mw, size: 22 * s, color: muted, lines: 2, lh: 1.35, g: 16 * s })
  ];
  const ftxt = [d.cta, d.contact].filter(Boolean).join('   ·   ');
  const bottom = H - d.safeB, ih = H_(info, 16 * s), fh = ftxt ? 70 * s : 0;
  const py = d.safeT + (hd ? hd.h + 28 * s : 0);
  const rowH = row ? row.h + 30 * s : 0;
  const ph = Math.max(220 * s, bottom - fh - (fh ? 34 * s : 0) - ih - 36 * s - rowH - py);
  if (hd) hd.draw(d.safeT);
  rr(ctx, x, py, mw, ph, 24 * s); ctx.save(); ctx.clip(); cover(ctx, d.main, x, py, mw, ph, d.crop); ctx.restore();
  let y = py + ph + 30 * s;
  if (row) { row.draw(y); y += row.h + 6 * s; }
  stack(info, y + 30 * s, 'down', 16 * s);
  if (ftxt) { const yy = bottom - fh; rr(ctx, x, yy, mw, fh, fh / 2); ctx.fillStyle = ink; ctx.fill(); const t = T(ctx, ftxt, { x: W / 2, maxW: mw - 60 * s, size: 22 * s, w: 600, color: '#fff', align: 'center' }); t.draw(yy + (fh - t.h) / 2); }
}

function tLaunch(ctx, d) {
  const { W, H, s } = d, bc = d.brand.color || '#5b1a2c', dark = lum(bc) < 0.6, fg = dark ? '#fff' : '#1a1a1a', soft = dark ? 'rgba(255,255,255,.8)' : 'rgba(0,0,0,.7)';
  ctx.fillStyle = bc; ctx.fillRect(0, 0, W, H);
  cover(ctx, d.main, 0, 0, W, H, d.crop);
  ctx.fillStyle = vgrad(ctx, 0, H * 0.2, [[0, 'rgba(0,0,0,.45)'], [1, 'rgba(0,0,0,0)']]); ctx.fillRect(0, 0, W, H * 0.2);
  const x = 70 * s, mw = W - 140 * s;
  const info = [
    d.name && T(ctx, d.name, { x, maxW: mw, size: (d.sq ? 58 : 72) * s, min: 38 * s, w: 800, color: fg, lines: 2, lh: 1.04, upper: true }),
    d.ref && T(ctx, 'Ref. ' + d.ref, { x, maxW: mw, size: 26 * s, w: 600, color: soft, g: 12 * s }),
    priceB(ctx, d, { x, size: (d.sq ? 54 : 64) * s, w: 800, color: fg, g: 14 * s }),
    d.colors && chips(ctx, d.colors, { x, maxW: mw, fs: 22 * s, dots: true, bg: dark ? 'rgba(255,255,255,.14)' : 'rgba(0,0,0,.08)', border: dark ? 'rgba(255,255,255,.4)' : 'rgba(0,0,0,.25)', color: fg, dotRing: dark ? 'rgba(255,255,255,.8)' : 'rgba(0,0,0,.3)', g: 24 * s }),
    d.sizes && chips(ctx, d.sizes, { x, maxW: mw, fs: 22 * s, border: fg, color: fg, g: 12 * s }),
    d.desc && T(ctx, d.desc, { x, maxW: mw, size: 22 * s, color: soft, lines: 2, lh: 1.35, g: 16 * s })
  ];
  const bottom = H - d.safeB;
  const ctaH = d.cta ? 66 * s : 0, ct = d.contact ? T(ctx, d.contact, { x, maxW: mw, size: 22 * s, w: 600, color: fg }) : null;
  const fh = ctaH + (ct ? ct.h + (ctaH ? 18 * s : 0) : 0), ih = H_(info, 16 * s);
  const top = bottom - fh - (fh ? 40 * s : 0) - ih;
  const tilt = 90 * s, by = top - 70 * s;
  ctx.beginPath(); ctx.moveTo(0, by + tilt); ctx.lineTo(W, by - tilt * 0.2); ctx.lineTo(W, H); ctx.lineTo(0, H); ctx.closePath(); ctx.fillStyle = bc; ctx.fill();
  ctx.beginPath(); ctx.moveTo(0, by + tilt - 22 * s); ctx.lineTo(W, by - tilt * 0.2 - 22 * s); ctx.lineWidth = 5 * s; ctx.strokeStyle = dark ? 'rgba(255,255,255,.85)' : shade(bc, -0.4); ctx.stroke();
  stack([header(ctx, d, { x, align: 'left', color: '#fff', shadow: true, logo: 64 })], d.safeT);
  if (d.tag) {
    ctx.save(); ctx.font = F(800, 30 * s, SANS); const t = d.tag.toUpperCase(); const tw = spacedW(ctx, t, 4 * s) + 56 * s, th = 66 * s;
    ctx.translate(W - 60 * s - tw / 2, by - th * 0.7); ctx.rotate(-0.06);
    ctx.shadowColor = 'rgba(0,0,0,.3)'; ctx.shadowBlur = 18 * s; rr(ctx, -tw / 2, -th / 2, tw, th, 10 * s); ctx.fillStyle = '#fff'; ctx.fill(); ctx.shadowColor = 'transparent';
    ctx.fillStyle = dark ? bc : '#1a1a1a'; ctx.textBaseline = 'middle'; spaced(ctx, t, 0, 2 * s, 4 * s, 'center'); ctx.restore();
  }
  if (d.thumbs) { const tb = thumbs(ctx, d.refs, { x: W - 60 * s, size: (d.sq ? 96 : 120) * s, round: true, ring: '#fff', align: 'right' }); if (tb) tb.draw(by - tb.h - 80 * s); }
  stack(info, top, 'down', 16 * s);
  let y = bottom - fh;
  if (d.cta) { ctx.font = F(800, 25 * s, SANS); const w = Math.min(ctx.measureText(d.cta.toUpperCase()).width + 64 * s, mw); rr(ctx, x, y, w, ctaH, ctaH / 2); ctx.fillStyle = dark ? '#fff' : '#1a1a1a'; ctx.fill(); const t = T(ctx, d.cta, { x: x + w / 2, maxW: w - 44 * s, size: 25 * s, w: 800, color: dark ? bc : '#fff', align: 'center', upper: true }); t.draw(y + (ctaH - t.h) / 2); y += ctaH + 18 * s; }
  if (ct) ct.draw(y);
}

function tEditorial(ctx, d) {
  const { W, H, s } = d, bc = d.brand.color || '#5b1a2c', panel = lum(bc) > 0.55 ? shade(bc, -0.55) : bc, gold = '#e7c79a', soft = 'rgba(255,255,255,.75)';
  ctx.fillStyle = panel; ctx.fillRect(0, 0, W, H);
  const cols = (x, mw, fs) => {
    const items = [d.colors && ['Cores', d.colors.join(' · ')], d.sizes && ['Tamanhos', d.sizes.join(' · ')]].filter(Boolean);
    if (!items.length) return null;
    const cw = items.length === 2 ? (mw - 40 * s) / 2 : mw;
    const blocks = items.map(([k, v]) => [T(ctx, k, { x: 0, maxW: cw, size: fs * 0.8, w: 700, color: gold, upper: true, sp: 3 * s }), T(ctx, v, { x: 0, maxW: cw, size: fs, w: 500, color: '#fff', lines: 3, lh: 1.3 })]);
    const h = Math.max(...blocks.map(b => b[0].h + 10 * s + b[1].h));
    return { h, g: 30 * s, draw(y) { blocks.forEach((b, i) => { const bx = x + i * (cw + 40 * s); ctx.save(); ctx.translate(bx, 0); b[0].draw(y); b[1].draw(y + b[0].h + 10 * s); ctx.restore(); }); } };
  };
  if (d.sq) {
    const pw = W * 0.54; cover(ctx, d.main, 0, 0, pw, H, d.crop);
    const x = pw + 50 * s, mw = W - x - 46 * s;
    const col = [
      header(ctx, d, { x, align: 'left', color: '#fff', logo: 50, fs: 19 }),
      d.tag && T(ctx, d.tag, { x, maxW: mw, size: 19 * s, w: 700, color: gold, upper: true, sp: 4 * s, g: 40 * s }),
      d.name && T(ctx, d.name, { x, maxW: mw, size: 52 * s, min: 32 * s, fam: SERIF, w: 600, color: '#fff', lines: 3, lh: 1.06, g: 12 * s }),
      d.ref && T(ctx, 'Ref. ' + d.ref, { x, maxW: mw, size: 20 * s, w: 500, color: soft, g: 10 * s }),
      priceB(ctx, d, { x, size: 38 * s, color: gold, g: 14 * s }),
      line(ctx, x, 80 * s, gold, 2 * s, 'left', 26 * s),
      cols(x, mw, 21 * s),
      d.thumbs && thumbs(ctx, d.refs, { x, size: 84 * s, round: true, ring: '#fff', max: 3, g: 26 * s }),
      d.cta && T(ctx, d.cta, { x, maxW: mw, size: 24 * s, fam: SERIF, w: 500, color: gold, lines: 2, g: 30 * s }),
      d.contact && T(ctx, d.contact, { x, maxW: mw, size: 18 * s, w: 500, color: soft, lines: 2, g: 8 * s })
    ];
    stack(col, H / 2, 'mid', 14 * s); return;
  }
  const x = 70 * s, mw = W - 140 * s;
  const info = [
    d.tag && T(ctx, d.tag, { x, maxW: mw, size: 22 * s, w: 700, color: gold, upper: true, sp: 5 * s }),
    d.name && T(ctx, d.name, { x, maxW: mw, size: 72 * s, min: 42 * s, fam: SERIF, w: 600, color: '#fff', lines: 2, lh: 1.04, g: 14 * s }),
    d.ref && T(ctx, 'Ref. ' + d.ref, { x, maxW: mw, size: 24 * s, w: 500, color: soft, g: 10 * s }),
    priceB(ctx, d, { x, size: 52 * s, color: gold, g: 14 * s }),
    cols(x, mw, 25 * s),
    d.desc && T(ctx, d.desc, { x, maxW: mw, size: 22 * s, color: soft, lines: 2, lh: 1.35, g: 20 * s })
  ];
  const foot = [line(ctx, x, mw, 'rgba(255,255,255,.25)', 1.5 * s), d.cta && T(ctx, d.cta, { x, maxW: mw, size: 30 * s, fam: SERIF, w: 500, color: gold, g: 22 * s }), d.contact && T(ctx, d.contact, { x, maxW: mw, size: 22 * s, w: 500, color: soft, g: 10 * s })];
  const bottom = H - d.safeB, fh = H_(foot, 10 * s), ih = H_(info, 16 * s);
  const panelTop = Math.min(H * 0.72, bottom - fh - 40 * s - ih - 70 * s);
  cover(ctx, d.main, 0, 0, W, panelTop, d.crop);
  ctx.fillStyle = vgrad(ctx, 0, H * 0.2, [[0, 'rgba(0,0,0,.45)'], [1, 'rgba(0,0,0,0)']]); ctx.fillRect(0, 0, W, H * 0.2);
  stack([header(ctx, d, { x, align: 'left', color: '#fff', shadow: true, logo: 64 })], d.safeT);
  if (d.thumbs) { const t = thumbs(ctx, d.refs, { x: W - 70 * s, size: 118 * s, round: true, ring: panel, align: 'right' }); t && t.draw(panelTop - t.h / 2); }
  stack(info, panelTop + 70 * s, 'down', 16 * s);
  stack(foot, bottom, 'up', 10 * s);
}

/* ---------- dados do banner ---------- */
async function bannerData(p, fmt, k = 1) {
  const [w, h] = FMT[fmt], W = w * k, H = h * k, s = k, story = h / w > 1.6, sq = h / w < 1.1;
  const show = S.show, b = S.brand;
  const main = await getImg(p.main || p.images[0]);
  const refs = show.thumbs ? (await Promise.all(p.images.filter(id => id !== (p.main || p.images[0])).slice(0, 4).map(getImg))).filter(Boolean) : [];
  const logo = b.logo ? await getImg(b.logo) : null;
  const clean = t => stripPrice(String(t || ''));
  const colors = (p.colors || []).map(clean).filter(Boolean), sizes = (p.sizes || []).map(clean).filter(Boolean);
  return {
    W, H, s, story, sq, safeT: story ? 150 * s : 56 * s, safeB: story ? 230 * s : 56 * s,
    main, refs, logo, brand: b, crop: p.crop || { z: 1, x: 0.5, y: 0.35 },
    name: show.name ? clean(p.name) : '', ref: show.ref ? clean(p.ref) : '',
    colors: show.colors && colors.length ? colors : null, colorsRaw: show.colors ? colors : [], sizes: show.sizes && sizes.length ? sizes : null,
    price: show.price ? fmtPrice(parsePrice(p.price)) : '',
    desc: show.desc ? clean(p.desc) : '', tag: show.tag ? (p.tag || b.tag || '').trim() : '',
    thumbs: show.thumbs && refs.length > 0, cta: show.contact ? (b.cta || '').trim() : '', contact: show.contact ? contactLine({ brand: b }) : ''
  };
}
async function renderTo(canvas, p, tplId, fmt, k = 1) {
  await loadFonts();
  const d = await bannerData(p, fmt, k);
  canvas.width = Math.round(d.W); canvas.height = Math.round(d.H);
  const ctx = canvas.getContext('2d'); ctx.imageSmoothingQuality = 'high';
  (TEMPLATES.find(t => t.id === tplId) || TEMPLATES[0]).draw(ctx, d);
  return canvas;
}

/* ================= Editor ================= */
const cur = () => S.products[S.idx];
let renderSeq = 0;
async function drawPreview() {
  const p = cur(); const c = $('#preview'); const seq = ++renderSeq;
  if (!p) { c.width = 1080; c.height = 1920; const x = c.getContext('2d'); x.fillStyle = '#f5e6e2'; x.fillRect(0, 0, 1080, 1920); x.fillStyle = '#7d6a6e'; x.font = F(600, 44, SANS); x.textAlign = 'center'; x.fillText('Importe um catálogo para começar', 540, 960); return; }
  const off = document.createElement('canvas'); await renderTo(off, p, S.tpl, S.fmt, 1);
  if (seq !== renderSeq) return;
  c.width = off.width; c.height = off.height; c.getContext('2d').drawImage(off, 0, 0);
}
const drawPreviewSoon = debounce(drawPreview, 80);
async function drawTplThumbs() {
  const p = cur(); const g = $('#tgrid');
  if (!g.children.length) g.innerHTML = TEMPLATES.map(t => `<button class="tpl" data-t="${t.id}"><canvas width="216" height="384"></canvas>${esc(t.name)}</button>`).join('');
  $$('.tpl', g).forEach(b => b.classList.toggle('on', b.dataset.t === S.tpl));
  if (!p) return;
  for (const b of $$('.tpl', g)) { const off = document.createElement('canvas'); await renderTo(off, p, b.dataset.t, 'story', 0.2); const c = $('canvas', b); c.width = off.width; c.height = off.height; c.getContext('2d').drawImage(off, 0, 0); }
}
$('#tgrid').addEventListener('click', e => { const b = e.target.closest('.tpl'); if (!b) return; S.tpl = b.dataset.t; $$('.tpl').forEach(x => x.classList.toggle('on', x === b)); savePrefs(); drawPreview(); });
$('#fmtSeg').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; S.fmt = b.dataset.fmt; syncFmt(); savePrefs(); drawPreview(); });
const syncFmt = () => $$('#fmtSeg button').forEach(b => b.classList.toggle('on', b.dataset.fmt === S.fmt));

async function openEditor() {
  syncFmt();
  $$('input[data-o]').forEach(i => { i.checked = !!S.show[i.dataset.o]; });
  if (S.idx >= S.products.length) S.idx = 0;
  await fillEditor();
}
async function fillEditor() {
  const p = cur();
  $('#eName').textContent = p ? p.name : 'Nenhum produto';
  $('#eCount').textContent = p ? `${S.idx + 1} de ${S.products.length}${p.ref ? ' · Ref. ' + p.ref : ''}` : 'Importe um catálogo na aba Catálogos';
  $$('[data-f]').forEach(i => { const v = p ? p[i.dataset.f] : ''; i.value = Array.isArray(v) ? v.join(', ') : (v || ''); i.disabled = !p; });
  if (!p) $('#fTag').placeholder = S.brand.tag || 'Novidade'; else $('#fTag').placeholder = S.brand.tag || 'Novidade';
  priceInfo();
  const raw = p?.raw || []; $('#rawBox').hidden = !p; $('#rawTxt').textContent = raw.length ? raw.join('\n') : 'Nenhum texto foi encontrado para este produto no PDF.';
  const c = p?.crop || { z: 1, x: 0.5, y: 0.35 }; $('#cz').value = c.z; $('#cx').value = c.x; $('#cy').value = c.y;
  await renderStrip();
  drawPreview(); drawTplThumbs();
}
async function renderStrip() {
  const p = cur(), el = $('#strip');
  if (!p) { el.innerHTML = ''; return; }
  el.innerHTML = p.images.map(id => `<div class="th${id === p.main ? ' main' : ''}" data-id="${esc(id)}" role="button" tabindex="0" aria-label="Usar como foto principal"><img alt="" data-img="${esc(id)}">${p.images.length > 1 ? '<button class="x" data-x="1" aria-label="Remover foto">✕</button>' : ''}</div>`).join('') + '<label class="add" for="addImg" title="Adicionar foto">+</label>';
  for (const im of $$('img[data-img]', el)) im.src = await imgUrl(im.dataset.img);
}
async function saveCur() { const p = cur(); if (p) await DB.put('products', p); }
$('#strip').addEventListener('click', async e => {
  const th = e.target.closest('.th'); if (!th) return; const p = cur(); const id = th.dataset.id;
  if (e.target.closest('[data-x]')) { p.images = p.images.filter(x => x !== id); if (p.main === id) p.main = p.images[0]; }
  else p.main = id;
  await saveCur(); await renderStrip(); drawPreview(); drawTplThumbs();
});
$('#addImg').addEventListener('change', async e => {
  const p = cur(); const fs = [...e.target.files]; e.target.value = ''; if (!p) return;
  for (const f of fs) { try { p.images.push(await storeBlob(f)); } catch { toast('Não foi possível ler ' + f.name); } }
  await saveCur(); await renderStrip(); drawPreview(); drawTplThumbs();
});
['cz', 'cx', 'cy'].forEach(id => $('#' + id).addEventListener('input', () => { const p = cur(); if (!p) return; p.crop = { z: +$('#cz').value, x: +$('#cx').value, y: +$('#cy').value }; drawPreviewSoon(); saveSoon(); }));
const saveSoon = debounce(saveCur, 400);
const thumbsSoon = debounce(drawTplThumbs, 700);
$$('[data-f]').forEach(i => i.addEventListener('input', () => {
  const p = cur(); if (!p) return; const f = i.dataset.f;
  p[f] = (f === 'colors' || f === 'sizes') ? i.value.split(/[,;]/).map(x => x.trim()).filter(Boolean) : i.value;
  if (f === 'name') $('#eName').textContent = p.name || '—';
  drawPreviewSoon(); saveSoon(); thumbsSoon();
}));
$$('input[data-o]').forEach(i => i.addEventListener('change', () => {
  S.show[i.dataset.o] = i.checked; savePrefs(); drawPreview(); thumbsSoon();
  if (i.dataset.o === 'price' && i.checked && cur() && !parsePrice(cur().price)) toast('Este produto está sem valor. Digite no campo “Valor deste produto”.');
}));
function priceInfo() {
  const p = cur(); const h = $('#priceHint');
  if (!p) { h.textContent = ''; return; }
  h.textContent = p.priceOrig ? `Valor no catálogo: R$ ${p.priceOrig}` : 'Nenhum valor encontrado no catálogo para este produto. Digite o valor.';
  $('#priceReset').disabled = !p.priceOrig || p.priceOrig === p.price;
}
$('#fPrice').addEventListener('blur', async () => { const p = cur(); if (!p) return; const n = parsePrice(p.price); p.price = n ? fmtPrice(n) : ''; $('#fPrice').value = p.price; await saveCur(); priceInfo(); drawPreview(); });
$('#fPrice').addEventListener('input', priceInfo);
$('#priceReset').addEventListener('click', async () => { const p = cur(); if (!p) return; p.price = p.priceOrig || ''; $('#fPrice').value = p.price; await saveCur(); priceInfo(); drawPreview(); thumbsSoon(); });
$('#mkApply').addEventListener('click', async () => {
  const pct = parseFloat(String($('#mkPct').value).replace(',', '.'));
  if (!isFinite(pct)) return toast('Digite a porcentagem. Ex.: 80');
  let n = 0;
  for (const p of S.products) { const base = parsePrice(p.priceOrig); if (!base) continue; p.price = fmtPrice(Math.round(base * (1 + pct / 100) * 100) / 100); await DB.put('products', p); n++; }
  if (!n) return toast('Nenhum produto deste catálogo tem valor do catálogo.');
  toast(pct ? `Valores reajustados em ${String(pct).replace('.', ',')}% (${n} produtos)` : `Valores originais restaurados (${n} produtos)`);
  $('#fPrice').value = cur()?.price || ''; priceInfo(); drawPreview(); drawTplThumbs();
});
$('#prevP').addEventListener('click', () => { if (!S.products.length) return; S.idx = (S.idx - 1 + S.products.length) % S.products.length; fillEditor(); });
$('#nextP').addEventListener('click', () => { if (!S.products.length) return; S.idx = (S.idx + 1) % S.products.length; fillEditor(); });
document.addEventListener('keydown', e => { if (!$('#v-editor').classList.contains('on') || /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) return; if (e.key === 'ArrowLeft') $('#prevP').click(); if (e.key === 'ArrowRight') $('#nextP').click(); });

/* ================= Exportar ================= */
const fileName = (p, tpl, fmt) => `${slug(p.name || p.ref)}${p.ref ? '-ref-' + slug(p.ref) : ''}-${tpl}-${fmt}.jpg`;
async function bannerFile(p, tpl, fmt) { const c = document.createElement('canvas'); await renderTo(c, p, tpl, fmt, 1); const blob = await canvasToBlob(c, 'image/jpeg', 0.93); return new File([blob], fileName(p, tpl, fmt), { type: 'image/jpeg' }); }
function download(blob, name) { const u = URL.createObjectURL(blob); const a = document.createElement('a'); a.href = u; a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(u), 8000); }
const canShareFiles = files => { try { return !!(navigator.canShare && navigator.canShare({ files })); } catch { return false; } };
$('#dlBtn').addEventListener('click', async () => { const p = cur(); if (!p) return toast('Importe um catálogo primeiro'); const f = await bannerFile(p, S.tpl, S.fmt); download(f, f.name); toast('Banner baixado'); });
/* ---------- Compartilhar: WhatsApp (status e conversa), Instagram (stories e feed) ---------- */
const isMobile = () => /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent));
const isIOS = () => /iPhone|iPad|iPod/i.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent));
let shareFiles = null, shareSeq = 0;
function captionFor(p, withPrice) {
  const b = S.brand, L = [];
  L.push('✨ ' + p.name);
  if (p.ref) L.push('Ref. ' + p.ref);
  if (p.colors?.length) L.push('Cores: ' + p.colors.join(', '));
  if (p.sizes?.length) L.push('Tamanhos: ' + p.sizes.join(', '));
  const pr = fmtPrice(parsePrice(p.price)); if (withPrice && pr) L.push('💰 R$ ' + pr);
  const end = [];
  if (b.cta) end.push(b.cta);
  if (b.whats) end.push('📲 WhatsApp ' + b.whats.trim());
  if (b.insta) end.push('📷 @' + b.insta.trim().replace(/^@/, ''));
  return (L.join('\n') + (end.length ? '\n\n' + end.join('\n') : '')).trim();
}
async function openShare() {
  const p = cur(); if (!p) return toast('Importe um catálogo primeiro');
  const seq = ++shareSeq; shareFiles = null;
  $$('.sopt').forEach(b => b.setAttribute('aria-disabled', 'true'));
  $('#shareTip').hidden = true; $('#shareState').textContent = 'Preparando as imagens…';
  $('#captPrice').checked = !!S.show.price; $('#capt').value = captionFor(p, S.show.price);
  $('#shareOv').classList.add('on');
  // as imagens são geradas antes do toque, para o celular abrir o compartilhamento na hora
  const story = await bannerFile(p, S.tpl, 'story');
  const portrait = await bannerFile(p, S.tpl, 'portrait');
  const current = S.fmt === 'story' ? story : S.fmt === 'portrait' ? portrait : await bannerFile(p, S.tpl, S.fmt);
  if (seq !== shareSeq) return;
  shareFiles = { story, portrait, current };
  $$('.sopt').forEach(b => b.setAttribute('aria-disabled', 'false'));
  $('#shareState').textContent = canShareFiles([story]) ? 'Escolha onde publicar.' : 'Neste computador o banner é copiado ou baixado. Para postar no status ou nos Stories, use o sistema no celular.';
}
function closeShare() { $('#shareOv').classList.remove('on'); shareSeq++; }
const TIPS = {
  'wa-status': ['Status do WhatsApp', isIOS() ? 'No menu que abriu, toque em WhatsApp e depois em “Meu status”.' : 'No menu que abriu, toque em WhatsApp e escolha “Meu status” no topo da lista.'],
  'wa-chat': ['WhatsApp', 'Toque em WhatsApp e escolha a conversa ou o grupo. A legenda vai junto; se não aparecer, cole (ela foi copiada).'],
  'ig-story': ['Instagram Stories', 'Toque em Instagram e escolha “Stories”. A legenda foi copiada, se quiser colar.'],
  'ig-feed': ['Instagram Feed', 'Toque em Instagram e escolha “Feed”. Na tela da legenda, toque e segure para colar.'],
  'other': ['Outros apps', 'Escolha o app no menu que abriu.']
};
function showTip(kind, extra) { const t = TIPS[kind]; const el = $('#shareTip'); el.innerHTML = `<b>${esc(t[0])}</b>${esc(extra || t[1])}`; el.hidden = false; }
function copyText(t) { try { return navigator.clipboard.writeText(t).then(() => true, () => false); } catch { return Promise.resolve(false); } }
function copyImage(file) {
  try {
    const png = (async () => { const bm = await createImageBitmap(file); const c = document.createElement('canvas'); c.width = bm.width; c.height = bm.height; c.getContext('2d').drawImage(bm, 0, 0); return canvasToBlob(c, 'image/png'); })();
    return navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]).then(() => true, () => false);
  } catch { return Promise.resolve(false); }
}
function doShare(kind) {
  if (!shareFiles) return;
  const p = cur(), caption = $('#capt').value.trim();
  const f = (kind === 'wa-status' || kind === 'ig-story') ? shareFiles.story : kind === 'ig-feed' ? shareFiles.portrait : shareFiles.current;
  if (canShareFiles([f])) {
    // tudo é disparado no mesmo toque (exigência do iPhone e do Android)
    if (kind !== 'wa-status') copyText(caption);
    const data = { files: [f] };
    if ((kind === 'wa-chat' || kind === 'other') && caption) data.text = caption;
    showTip(kind);
    navigator.share(data).then(() => { toast('Pronto! Banner compartilhado.'); }).catch(e => {
      if (e.name === 'AbortError') return;
      if (data.text) return navigator.share({ files: [f] }).catch(() => toast('Não foi possível compartilhar. Use “Baixar imagem”.'));
      toast('Não foi possível compartilhar. Use “Baixar imagem”.');
    });
    return;
  }
  // computador ou navegador sem compartilhamento de arquivos
  if (kind === 'wa-chat') {
    const w = window.open('https://web.whatsapp.com/', '_blank', 'noopener');
    copyImage(f).then(ok => {
      if (ok) showTip(kind, 'A imagem foi copiada. No WhatsApp Web, abra a conversa, cole com Ctrl+V e escreva ou cole a legenda (botão “Copiar legenda”).');
      else { download(f, f.name); showTip(kind, 'A imagem foi baixada. No WhatsApp Web, abra a conversa e anexe o arquivo baixado.'); }
    });
    if (!w) toast('Abra o WhatsApp Web em outra aba.');
    return;
  }
  download(f, f.name); copyText(caption);
  if (kind === 'wa-status' || kind === 'ig-story') showTip(kind, (isMobile() ? 'Este navegador não permite compartilhar direto. A imagem foi salva: abra o ' + (kind === 'wa-status' ? 'WhatsApp, vá em Atualizações > Meu status' : 'Instagram, toque em + > Story') + ' e escolha a imagem na galeria.' : 'A imagem vertical foi baixada. Status e Stories são postados pelo celular: envie a imagem para o seu celular ou abra este sistema nele.'));
  else if (kind === 'ig-feed') showTip(kind, 'A imagem foi baixada e a legenda copiada. No instagram.com, toque em “Criar”, envie a imagem e cole a legenda.');
  else showTip(kind, 'A imagem foi baixada e a legenda copiada.');
}
$('#shareBtn').addEventListener('click', openShare);
$('#shareX').addEventListener('click', closeShare);
$('#shareOv').addEventListener('click', e => { if (e.target.id === 'shareOv') closeShare(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && $('#shareOv').classList.contains('on')) closeShare(); });
$$('.sopt').forEach(b => b.addEventListener('click', () => doShare(b.dataset.s)));
$('#captPrice').addEventListener('change', e => { const p = cur(); if (p) $('#capt').value = captionFor(p, e.target.checked); });
$('#captCopy').addEventListener('click', async () => { toast(await copyText($('#capt').value) ? 'Legenda copiada' : 'Selecione o texto e copie manualmente'); });

/* lote */
let batchFiles = [];
$('#batchBtn').addEventListener('click', () => {
  batchFiles = []; resetBatchShare();
  $('#bTpl').innerHTML = TEMPLATES.map(t => `<option value="${t.id}"${t.id === S.tpl ? ' selected' : ''}>${esc(t.name)}</option>`).join('');
  $('#bFmt').value = S.fmt; $('#batchBar').style.width = '0';
  $('#batchS').textContent = `${S.sel.size} produto(s) selecionado(s).`;
  $('#batchShare').style.display = canShareFiles([new File([''], 'a.jpg', { type: 'image/jpeg' })]) ? '' : 'none';
  $('#batchOv').classList.add('on');
});
$('#batchClose').addEventListener('click', () => $('#batchOv').classList.remove('on'));
['bTpl', 'bFmt'].forEach(id => $('#' + id).addEventListener('change', () => { batchFiles = []; $('#batchBar').style.width = '0'; resetBatchShare(); }));
async function buildBatch() {
  if (batchFiles.length) return batchFiles;
  const tpl = $('#bTpl').value, fmt = $('#bFmt').value, list = S.products.filter(p => S.sel.has(p.id));
  const btns = [$('#batchZip'), $('#batchShare')]; btns.forEach(b => b.disabled = true);
  const out = [];
  for (let i = 0; i < list.length; i++) { $('#batchS').textContent = `Gerando ${i + 1} de ${list.length}…`; out.push(await bannerFile(list[i], tpl, fmt)); $('#batchBar').style.width = (100 * (i + 1) / list.length) + '%'; await sleep(0); }
  btns.forEach(b => b.disabled = false); $('#batchS').textContent = `${out.length} banner(s) prontos.`;
  return (batchFiles = out);
}
$('#batchZip').addEventListener('click', async () => {
  const files = await buildBatch(); if (!window.JSZip) { files.forEach(f => download(f, f.name)); return; }
  const z = new JSZip(); const used = new Set(); files.forEach(f => { let n = f.name, i = 2; while (used.has(n)) n = f.name.replace('.jpg', `-${i++}.jpg`); used.add(n); z.file(n, f); });
  const blob = await z.generateAsync({ type: 'blob' }); download(blob, `banners-${slug(S.catalogs.find(c => c.id === S.catId)?.name || 'catalogo')}.zip`); toast('ZIP baixado');
});
let shareQueue = null;
const resetBatchShare = () => { shareQueue = null; $('#batchShare').textContent = 'Compartilhar no WhatsApp / Instagram'; };
$('#batchShare').addEventListener('click', async () => {
  // 1º toque: gera os banners; 2º toque: abre o compartilhamento (o celular exige o toque na hora)
  if (!shareQueue) { shareQueue = (await buildBatch()).slice(); $('#batchShare').textContent = 'Tocar para compartilhar'; toast('Banners prontos. Toque em “Tocar para compartilhar”.'); return; }
  const part = shareQueue.slice(0, 10);
  toast('No menu, escolha WhatsApp (conversa ou “Meu status”) ou Instagram.');
  navigator.share({ files: part }).then(() => {
    shareQueue = shareQueue.slice(10);
    if (shareQueue.length) { $('#batchShare').textContent = `Compartilhar os próximos ${Math.min(10, shareQueue.length)}`; toast(`Faltam ${shareQueue.length}. Toque de novo para continuar.`); }
    else { resetBatchShare(); toast('Pronto! Banners compartilhados.'); }
  }).catch(e => { if (e.name !== 'AbortError') toast('Não foi possível compartilhar'); });
});

/* ================= Backup ================= */
const BK_VERSION = 1;
function bkLinkUpdate() {
  const v = $('#bkUrl').value.trim();
  $('#bkLink').value = /^https?:\/\//i.test(v) ? location.origin + location.pathname + '?backup=' + encodeURIComponent(v) : '';
}
$('#bkUrl').addEventListener('input', bkLinkUpdate);
$('#bkCopy').addEventListener('click', async () => { const v = $('#bkLink').value; if (!v) return toast('Cole primeiro o endereço do arquivo de backup'); toast(await copyText(v) ? 'Link copiado' : 'Selecione o link e copie'); });
$('#bkNew').addEventListener('click', async () => {
  await loadCatalogs();
  if (!S.catalogs.length) return toast('Ainda não há catálogos para salvar.');
  $('#bkList').innerHTML = S.catalogs.map(c => `<label style="display:flex;gap:10px;align-items:center;min-height:44px;cursor:pointer"><input type="checkbox" value="${esc(c.id)}" checked style="width:20px;height:20px;accent-color:var(--wine)"><span><b style="font-weight:600">${esc(c.name)}</b> <span class="hint">· ${c.count} produtos</span></span></label>`).join('');
  $('#bkBrand').checked = false;
  $('#bkOv').classList.add('on');
});
$('#bkCancel').addEventListener('click', () => $('#bkOv').classList.remove('on'));
$('#bkGo').addEventListener('click', () => {
  const ids = $$('#bkList input:checked').map(i => i.value);
  if (!ids.length) return toast('Marque pelo menos um catálogo');
  $('#bkOv').classList.remove('on');
  exportBackup(ids, $('#bkBrand').checked).catch(e => { console.error(e); prog.finish('Não foi possível criar o backup', e.message); });
});
async function exportBackup(ids, withBrand) {
  if (!window.JSZip) throw new Error('O compactador não carregou. Verifique a internet.');
  prog.open('Criando backup…', 'Juntando catálogos, fotos e informações');
  const zip = new JSZip(), cats = [], prods = [], imgs = [], seen = new Set();
  const addImg = async id => {
    if (!id || seen.has(id)) return; seen.add(id);
    const r = await DB.get('images', id); if (!r) return;
    const file = `images/${id}.jpg`; zip.file(file, r.blob, { compression: 'STORE' }); imgs.push({ id, w: r.w, h: r.h, file });
  };
  let k = 0;
  for (const id of ids) {
    const c = await DB.get('catalogs', id); if (!c) continue;
    const ps = (await DB.byCatalog(id)).sort((a, b) => a.order - b.order);
    for (const p of ps) { for (const im of p.images) await addImg(im); prods.push(p); }
    await addImg(c.cover); cats.push({ ...c, count: ps.length });
    prog.log(`${c.name}: ${ps.length} produtos`); prog.set(40 * ++k / ids.length);
  }
  const m = { app: 'excelencia-studio', type: 'backup', version: BK_VERSION, created: Date.now(), catalogs: cats, products: prods, images: imgs };
  if (withBrand) { const b = { ...S.brand, proxy: '' }; if (b.logo) await addImg(b.logo); m.brand = b; }
  zip.file('manifest.json', JSON.stringify(m), { compression: 'DEFLATE' });
  $('#progS').textContent = 'Compactando o arquivo…';
  const blob = await zip.generateAsync({ type: 'blob', compression: 'STORE', mimeType: 'application/zip' }, meta => prog.set(40 + meta.percent * 0.6));
  const d = new Date(), stamp = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const name = `backup-excelencia-${cats.length === 1 ? slug(cats[0].name) : cats.length + '-catalogos'}-${stamp}.zip`;
  const file = new File([blob], name, { type: 'application/zip' });
  const mb = (blob.size / 1048576).toFixed(1).replace('.', ',');
  const acts = [{ label: 'Fechar', ghost: true }];
  if (canShareFiles([file])) acts.push({ label: 'Enviar', ghost: true, keep: true, fn: () => navigator.share({ files: [file] }).catch(() => { }) });
  acts.push({ label: 'Baixar backup', keep: true, fn: () => { download(file, name); toast('Backup baixado'); } });
  prog.log(`${prods.length} produtos e ${imgs.length} fotos no arquivo (${mb} MB).`, 'k');
  prog.finish('Backup pronto!', `${cats.length} catálogo(s), ${prods.length} produtos · ${mb} MB. Envie o arquivo para as revendedoras (WhatsApp como documento, e-mail ou Drive) ou publique no site.`, acts);
}
const str = v => typeof v === 'string' ? v.slice(0, 500) : v == null ? '' : String(v).slice(0, 500);
const strList = v => Array.isArray(v) ? v.map(str).filter(Boolean).slice(0, 60) : [];
async function importBackup(buf, source = '') {
  if (!window.JSZip) throw new Error('O compactador não carregou. Verifique a internet.');
  let zip; try { zip = await JSZip.loadAsync(buf); } catch { throw new Error('Este arquivo não é um backup do Excelência Studio.'); }
  const mf = zip.file('manifest.json'); if (!mf) throw new Error('Este arquivo não é um backup do Excelência Studio.');
  let m; try { m = JSON.parse(await mf.async('string')); } catch { throw new Error('O backup está danificado.'); }
  if (m.app !== 'excelencia-studio' || !Array.isArray(m.catalogs) || !Array.isArray(m.products)) throw new Error('Este arquivo não é um backup do Excelência Studio.');
  if (m.version > BK_VERSION) prog.log('Backup feito numa versão mais nova do sistema; alguns detalhes podem não aparecer.');
  if (source) { const logRec = await DB.get('settings', 'backups'); const prev = logRec?.map?.[source]; if (prev && prev === m.created) return { same: true, cats: m.catalogs.length }; }
  const catIds = new Set(m.catalogs.map(c => str(c.id)).filter(Boolean)); let updated = 0;
  for (const id of catIds) if (await DB.get('catalogs', id)) { await deleteCatalog(id); updated++; }
  $('#progS').textContent = 'Guardando as fotos no aparelho…';
  const imgs = Array.isArray(m.images) ? m.images : []; let i = 0;
  for (const im of imgs) {
    const f = im && typeof im.file === 'string' && zip.file(im.file); i++;
    if (!f) continue;
    const blob = await f.async('blob'); const id = str(im.id);
    await DB.put('images', { id, blob: new Blob([blob], { type: 'image/jpeg' }), w: +im.w || 0, h: +im.h || 0 }); imgCache.delete(id);
    if (i % 5 === 0) { prog.set(10 + 75 * i / imgs.length); await sleep(0); }
  }
  $('#progS').textContent = 'Guardando os produtos…';
  let n = 0;
  for (const p of m.products) {
    if (!p || !catIds.has(str(p.catalogId))) continue;
    const images = strList(p.images); if (!images.length) continue;
    const crop = p.crop && typeof p.crop === 'object' ? { z: +p.crop.z || 1, x: isFinite(+p.crop.x) ? +p.crop.x : 0.5, y: isFinite(+p.crop.y) ? +p.crop.y : 0.35 } : { z: 1, x: 0.5, y: 0.35 };
    await DB.put('products', { id: str(p.id) || uid(), catalogId: str(p.catalogId), order: +p.order || n, page: +p.page || null, name: str(p.name), ref: str(p.ref), colors: strList(p.colors), sizes: strList(p.sizes), desc: str(p.desc), price: str(p.price), priceOrig: str(p.priceOrig), raw: strList(p.raw), images, main: images.includes(str(p.main)) ? str(p.main) : images[0], crop, tag: str(p.tag) });
    n++;
  }
  const counts = {}; m.products.forEach(p => { const c = str(p?.catalogId); counts[c] = (counts[c] || 0) + 1; });
  for (const c of m.catalogs) { const id = str(c.id); if (!id) continue; await DB.put('catalogs', { id, name: str(c.name) || 'Catálogo', url: str(c.url), pdf: str(c.pdf), source: 'backup', created: +c.created || Date.now(), restored: Date.now(), count: counts[id] || 0, cover: str(c.cover) || null }); }
  let brandMsg = '';
  if (m.brand && typeof m.brand === 'object') {
    if (!S.brand.store && !S.brand.logo) { for (const k of ['store', 'whats', 'insta', 'cta', 'tag', 'color', 'logo']) if (m.brand[k]) S.brand[k] = str(m.brand[k]); await saveBrand(); fillBrand(); brandMsg = ' A marca do backup foi aplicada.'; }
    else brandMsg = ' Sua marca foi mantida.';
  }
  if (source) { const logRec = (await DB.get('settings', 'backups')) || { key: 'backups', map: {} }; logRec.map = logRec.map || {}; logRec.map[source] = m.created; await DB.put('settings', logRec); }
  const first = m.catalogs.find(c => counts[str(c.id)]); if (first) await openCatalog(str(first.id));
  return { cats: m.catalogs.length, prods: n, updated, brandMsg, created: m.created };
}
function backupDone(r) {
  if (r.same) { prog.finish('Catálogos já atualizados', 'Você já tem a versão mais recente deste backup.', [{ label: 'Ver produtos', fn: () => go('products') }]); return; }
  const when = r.created ? ' Backup de ' + new Date(r.created).toLocaleDateString('pt-BR') + '.' : '';
  prog.log(`${r.prods} produtos restaurados.`, 'k');
  prog.finish('Backup restaurado!', `${r.cats} catálogo(s) e ${r.prods} produtos prontos para gerar banners.${r.updated ? ' ' + r.updated + ' catálogo(s) existente(s) foram atualizados.' : ''}${when}${r.brandMsg || ''}`, [{ label: 'Ver produtos', fn: () => go('products') }]);
}
$('#bkIn').addEventListener('change', async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  prog.open('Restaurando backup…', 'Lendo o arquivo');
  try { backupDone(await importBackup(await f.arrayBuffer())); } catch (err) { console.error(err); prog.log(err.message, 'e'); prog.finish('Não foi possível restaurar', err.message); }
});
async function importBackupUrl(url) {
  prog.open('Recebendo os catálogos…', 'Baixando o backup enviado pela loja');
  try {
    const r = await fetchAny(url, (m, c) => prog.log(m, c), { expect: 'zip', ms: 180000 });
    prog.set(10); prog.log(`Backup baixado (${(r.buf.byteLength / 1048576).toFixed(1).replace('.', ',')} MB).`, 'k');
    backupDone(await importBackup(r.buf, url));
  } catch (err) {
    console.error(err); prog.log(err.message, 'e');
    prog.finish('Não foi possível baixar o backup', 'Baixe o arquivo pelo link e use “Restaurar backup” na aba Catálogos.', [
      { label: 'Fechar', ghost: true },
      { label: '1 · Baixar o arquivo', ghost: true, keep: true, fn: () => { const a = document.createElement('a'); a.href = url; a.target = '_blank'; a.rel = 'noopener'; a.download = ''; document.body.appendChild(a); a.click(); a.remove(); } },
      { label: '2 · Selecionar o arquivo', fn: () => $('#bkIn').click() }
    ]);
  }
}

/* ================= Minha marca ================= */
function fillBrand() {
  $$('[data-b]').forEach(i => { i.value = S.brand[i.dataset.b] || (i.type === 'color' ? '#5b1a2c' : ''); });
  const lp = $('#logoPrev');
  if (S.brand.logo) imgUrl(S.brand.logo).then(u => { lp.innerHTML = `<img alt="Logo" src="${u}">`; });
}
const brandSoon = debounce(saveBrand, 300);
$$('[data-b]').forEach(i => i.addEventListener('input', () => { S.brand[i.dataset.b] = i.value; brandSoon(); }));
$('#logoIn').addEventListener('change', async e => { const f = e.target.files[0]; e.target.value = ''; if (!f) return; if (S.brand.logo) await DB.del('images', S.brand.logo); S.brand.logo = await storeBlob(f, 600); await saveBrand(); fillBrand(); toast('Logo salvo'); });
$('#logoDel').addEventListener('click', async () => { if (S.brand.logo) await DB.del('images', S.brand.logo); S.brand.logo = null; await saveBrand(); $('#logoPrev').innerHTML = '<span style="color:#7d6a6e;font-size:12px">sem logo</span>'; });
$('#wipe').addEventListener('click', async e => {
  const b = e.currentTarget; if (b.dataset.sure !== '1') { b.dataset.sure = '1'; b.textContent = 'Toque de novo para apagar tudo'; setTimeout(() => { b.dataset.sure = ''; b.textContent = 'Apagar todos os dados'; }, 4000); return; }
  await DB.clear(); location.reload();
});

/* ================= App instalável ================= */
let installEvt = null;
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); installEvt = e; const a = $('#installArea'); a.innerHTML = '<button class="btn" id="instBtn">Instalar aplicativo</button>'; $('#instBtn').onclick = async () => { installEvt.prompt(); await installEvt.userChoice; installEvt = null; a.innerHTML = ''; }; });
if ('serviceWorker' in navigator && /^https?:/.test(location.protocol)) { window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => { })); }
if (matchMedia('(display-mode: standalone)').matches || navigator.standalone) $('#installArea').innerHTML = '<p class="hint" style="color:var(--ok)">✓ Você já está usando o aplicativo instalado.</p>';

/* ================= Início ================= */
(async function init() {
  await DB.open();
  const b = await DB.get('settings', 'brand'); if (b) { delete b.key; Object.assign(S.brand, b); }
  const pr = await DB.get('settings', 'prefs');
  if (pr) { S.tpl = pr.tpl || S.tpl; S.fmt = pr.fmt || S.fmt; Object.assign(S.show, pr.show || {}); if (pr.catId && await DB.get('catalogs', pr.catId)) await openCatalog(pr.catId); }
  await loadCatalogs();
  if (!S.catId && S.catalogs[0]) await openCatalog(S.catalogs[0].id);
  fillBrand(); renderCatalogs(); loadFonts();
  // link recebido por parâmetro: index.html?catalogo=URL
  const qs = new URLSearchParams(location.search);
  const bk = qs.get('backup');
  const q = qs.get('catalogo') || qs.get('url');
  if (bk || q) history.replaceState(null, '', location.pathname);
  if (bk) importBackupUrl(bk);
  else if (q) { $('#urlIn').value = q; importUrl(q); }
})();
}
