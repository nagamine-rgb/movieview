'use strict';

/* ==================== MovieView Core (app.js) ==================== */
const $ = (id) => document.getElementById(id);
const VIDEO_EXTS = new Set(['mp4', 'm4v', 'webm', 'mov', 'ogv', 'mkv', 'avi']);
const AUDIO_EXTS = new Set(['mp3', 'm4a', 'wav', 'flac', 'ogg', 'aac']);
const CLIP_COLORS = {
  cyan: 'var(--c-cyan)',
  rose: 'var(--c-rose)',
  amber: 'var(--c-amber)',
  emerald: 'var(--c-emerald)',
  violet: 'var(--c-violet)',
};

const IS_TAURI = !!(window.__TAURI_INTERNALS__ || (window.__TAURI__ && window.__TAURI__.core));
function tauriInvoke(cmd, args = {}) {
  if (window.__TAURI__ && window.__TAURI__.core && window.__TAURI__.core.invoke) {
    return window.__TAURI__.core.invoke(cmd, args);
  }
  if (window.__TAURI_INTERNALS__ && window.__TAURI_INTERNALS__.invoke) {
    return window.__TAURI_INTERNALS__.invoke(cmd, args);
  }
  return Promise.reject(new Error('Tauri API unavailable'));
}

/* ---------- Utility Helpers ---------- */
function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

function extOf(name) {
  const i = String(name || '').lastIndexOf('.');
  return i >= 0 ? name.slice(i + 1).toLowerCase() : '';
}

function kindOf(name) {
  const e = extOf(name);
  if (VIDEO_EXTS.has(e)) return 'video';
  if (AUDIO_EXTS.has(e)) return 'audio';
  return null;
}

function baseName(p) {
  return String(p || '').split(/[\\/]/).pop() || '';
}

function stripExt(name) {
  const i = String(name || '').lastIndexOf('.');
  return i > 0 ? name.slice(0, i) : String(name || '');
}

function dirOf(p) {
  const s = String(p || '');
  const i = Math.max(s.lastIndexOf('\\'), s.lastIndexOf('/'));
  return i >= 0 ? s.slice(0, i) : '';
}

function itemKey(kind, name, size) {
  return `${kind === 'audio' ? 'aud' : 'vid'}:${name}:${Number(size) || 0}`;
}

function hashKey(prefix, s) {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ c, 0x85ebca6b) >>> 0;
  }
  return `${prefix}${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

function fmtTime(sec) {
  if (!Number.isFinite(sec) || sec < 0) return '00:00';
  const s = Math.floor(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(r)}` : `${pad(m)}:${pad(r)}`;
}

function parseTime(str) {
  const parts = String(str || '').trim().split(':').map((x) => Number(x));
  if (parts.some((n) => !Number.isFinite(n) || n < 0)) return NaN;
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 1) return parts[0];
  return NaN;
}

function fmtSize(bytes) {
  if (!bytes) return '';
  const u = ['B', 'KB', 'MB', 'GB'];
  let v = bytes;
  let i = 0;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(i >= 2 ? 1 : 0)} ${u[i]}`;
}

function statusOf(item) {
  if (!item) return 'unwatched';
  const d = Number(item.duration) || 0;
  const p = Number(item.pos) || 0;
  if (d > 0 && p >= d - Math.max(5, d * 0.05)) return 'done';
  if (p > 2) return 'watching';
  return 'unwatched';
}

/* ---------- Browser Blob Fallback + Media URL ---------- */
const BrowserBlobs = new Map();

function mediaUrl(path) {
  if (!path) return '';
  if (BrowserBlobs.has(path)) return BrowserBlobs.get(path);
  if (IS_TAURI) {
    const norm = String(path).replace(/\\/g, '/').replace(/^\/+/, '');
    const enc = norm.split('/').map((seg) => encodeURIComponent(seg)).join('/');
    return `http://media.localhost/${enc}`;
  }
  return path;
}

/* ---------- Toast ---------- */
let toastTimer = null;
function toast(msg, ms = 2200) {
  const el = $('toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), ms);
}

/* ---------- Modal ---------- */
function openModal(title, bodyHtml, footerButtons = []) {
  $('modalTitle').textContent = title;
  $('modalBody').innerHTML = bodyHtml;
  const ftr = $('modalFtr');
  ftr.innerHTML = '';
  for (const b of footerButtons) {
    const btn = document.createElement('button');
    btn.className = `btn ${b.cls || ''}`;
    btn.textContent = b.label;
    btn.onclick = () => {
      if (b.onClick) b.onClick();
      if (b.close !== false) closeModal();
    };
    ftr.appendChild(btn);
  }
  $('modalBg').classList.add('show');
}
function closeModal() {
  $('modalBg').classList.remove('show');
}

/* ---------- Persistent Store ---------- */
const DEFAULT_PREFS = {
  theme: 'theater',
  endMode: 'next', // 'next' | 'stop' | 'loop'
  skipSec: 5,
  cardSize: 224,
  leftW: 244,
  rightW: 320,
  rate: 1,
  vol: 1,
  roots: [], // PC folders added to Shelf
  collapsed: {}, // tree collapse states
  groupCollapsed: {}, // main grid subfolder group collapse states
  hoverPreview: true, // YouTube-style hover digest preview
};

const Store = {
  items: {},   // key -> { key, path, name, kind, ext, size, mtime, duration, pos, lastPlayed, fav, favAt, folders:[], review, clipCount, lastMemo:{start,end,text,at} }
  prefs: { ...DEFAULT_PREFS },
  folders: [], // [{ id, name, parentId }]
};

const LS_STORE_KEY = 'movieview_store_v1';
const LS_CLIP_PREFIX = 'movieview_clip_';

let patchQueue = [];
let patchTimer = null;

function queuePatch(ops) {
  if (!ops || !ops.length) return;
  patchQueue.push(...ops);
  clearTimeout(patchTimer);
  patchTimer = setTimeout(flushPatch, 140);
}

async function flushPatch() {
  if (!patchQueue.length) return;
  const ops = patchQueue.splice(0, patchQueue.length);
  if (IS_TAURI) {
    try {
      await tauriInvoke('store_patch', { ops });
    } catch (e) {
      console.error('store_patch failed', e);
    }
  } else {
    try {
      localStorage.setItem(LS_STORE_KEY, JSON.stringify({
        items: Store.items,
        prefs: Store.prefs,
        folders: Store.folders,
      }));
    } catch (_) {}
  }
}

async function loadStore() {
  let raw = null;
  if (IS_TAURI) {
    try {
      raw = await tauriInvoke('store_load');
    } catch (e) {
      console.error('store_load failed', e);
    }
  } else {
    raw = localStorage.getItem(LS_STORE_KEY);
  }
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        Store.items = parsed.items && typeof parsed.items === 'object' ? parsed.items : {};
        // Migrate legacy fav -> pinned
        for (const it of Object.values(Store.items)) {
          if (it && it.fav && !it.pinned) {
            it.pinned = true;
            it.pinnedAt = it.favAt || Date.now();
          }
        }
        Store.prefs = { ...DEFAULT_PREFS, ...(parsed.prefs || {}) };
        if (!Array.isArray(Store.prefs.roots)) Store.prefs.roots = [];
        Store.folders = Array.isArray(parsed.folders) ? parsed.folders : [];
      }
    } catch (e) {
      console.error('store parse error', e);
    }
  }
  applyTheme(Store.prefs.theme);
}

function saveItem(item) {
  if (!item || !item.key) return;
  Store.items[item.key] = item;
  queuePatch([{ op: 'set', path: ['items', item.key], value: item }]);
}

function deleteItem(key) {
  delete Store.items[key];
  queuePatch([{ op: 'del', path: ['items', key] }]);
}

function savePref(k, v) {
  Store.prefs[k] = v;
  queuePatch([{ op: 'set', path: ['prefs', k], value: v }]);
}

function saveFolders() {
  queuePatch([{ op: 'set', path: ['folders'], value: Store.folders }]);
}

function ensureItem(entry) {
  const key = entry.key || itemKey(entry.kind, entry.name, entry.size);
  let it = Store.items[key];
  if (!it) {
    it = {
      key,
      path: entry.path || '',
      name: entry.name || baseName(entry.path),
      kind: entry.kind || kindOf(entry.name || entry.path) || 'video',
      ext: entry.ext || extOf(entry.name || entry.path),
      size: Number(entry.size) || 0,
      mtime: Number(entry.mtime) || 0,
      duration: Number(entry.duration) || 0,
      pos: 0,
      lastPlayed: 0,
      pinned: false,
      pinnedAt: 0,
      folders: [],
      review: '',
      clipCount: 0,
      lastMemo: null,
    };
    Store.items[key] = it;
  } else {
    if (entry.path && it.path !== entry.path) {
      it.path = entry.path;
      saveItem(it);
    }
    if (entry.mtime && !it.mtime) it.mtime = entry.mtime;
    if (!Array.isArray(it.folders)) it.folders = [];
  }
  return it;
}

/* ---------- Per-Media Interval Clips Store ---------- */
async function loadClips(key) {
  const fk = hashKey('c', key);
  let raw = null;
  if (IS_TAURI) {
    try { raw = await tauriInvoke('note_get', { key: fk }); } catch (_) {}
  } else {
    raw = localStorage.getItem(LS_CLIP_PREFIX + fk);
  }
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr : [];
  } catch (_) {
    return [];
  }
}

async function saveClips(key, clips) {
  const fk = hashKey('c', key);
  const norm = clips.map((c) => {
    const t = Number.isFinite(c.time) ? c.time : (Number.isFinite(c.start) ? c.start : 0);
    return { id: c.id, time: t, text: c.text || '', color: c.color || 'cyan', at: c.at || Date.now() };
  });
  const sorted = norm.sort((a, b) => a.time - b.time);
  const json = sorted.length ? JSON.stringify(sorted) : '';
  if (IS_TAURI) {
    try { await tauriInvoke('note_put', { key: fk, json }); } catch (e) { console.error(e); }
  } else {
    if (json) localStorage.setItem(LS_CLIP_PREFIX + fk, json);
    else localStorage.removeItem(LS_CLIP_PREFIX + fk);
  }
  const it = Store.items[key];
  if (it) {
    it.clipCount = sorted.length;
    if (sorted.length) {
      const latest = [...sorted].sort((a, b) => (b.at || 0) - (a.at || 0))[0];
      it.lastMemo = { time: latest.time, text: latest.text, at: latest.at || Date.now() };
    } else {
      it.lastMemo = null;
    }
    saveItem(it);
  }
  return sorted;
}

/* ---------- Smart Folders Helpers (Multi-Tag Membership) ---------- */
function createSmartFolder(name, parentId = null) {
  const clean = String(name || '').trim();
  if (!clean) return null;
  const f = {
    id: 'f_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6),
    name: clean,
    parentId: parentId || null,
  };
  Store.folders.push(f);
  saveFolders();
  return f;
}

function renameSmartFolder(id, name) {
  const clean = String(name || '').trim();
  const f = Store.folders.find((x) => x.id === id);
  if (!f || !clean) return;
  f.name = clean;
  saveFolders();
}

function descendantFolderIds(id) {
  const out = new Set([id]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const f of Store.folders) {
      if (f.parentId && out.has(f.parentId) && !out.has(f.id)) {
        out.add(f.id);
        changed = true;
      }
    }
  }
  return out;
}

function deleteSmartFolder(id) {
  const ids = descendantFolderIds(id);
  Store.folders = Store.folders.filter((f) => !ids.has(f.id));
  saveFolders();
  for (const it of Object.values(Store.items)) {
    if (Array.isArray(it.folders) && it.folders.some((fid) => ids.has(fid))) {
      it.folders = it.folders.filter((fid) => !ids.has(fid));
      saveItem(it);
    }
  }
}

function togglePin(item, forceVal) {
  const it = ensureItem(item);
  const next = typeof forceVal === 'boolean' ? forceVal : !it.pinned;
  it.pinned = next;
  if (next) {
    it.pinnedAt = Date.now();
  }
  saveItem(it);
  return it.pinned;
}

function setItemFolder(item, folderId, checked) {
  const it = ensureItem(item);
  if (!Array.isArray(it.folders)) it.folders = [];
  if (checked) {
    if (!it.folders.includes(folderId)) it.folders.push(folderId);
  } else {
    it.folders = it.folders.filter((id) => id !== folderId);
  }
  saveItem(it);
}

/* ---------- Library Scanner ---------- */
const Library = {
  entries: [], // { path, name, kind, ext, dir, size, mtime, root, key }
  scanning: false,
};

async function scanAllRoots() {
  if (!IS_TAURI) return;
  Library.scanning = true;
  const all = [];
  for (const root of Store.prefs.roots) {
    try {
      const list = await tauriInvoke('scan_library', { root });
      for (const e of list) {
        const key = itemKey(e.kind, e.name, e.size);
        all.push({ ...e, root, key });
        if (Store.items[key] && Store.items[key].path !== e.path) {
          Store.items[key].path = e.path;
          saveItem(Store.items[key]);
        }
      }
    } catch (err) {
      console.warn('scan_library error:', root, err);
    }
  }
  Library.entries = all;
  Library.scanning = false;
}

/* ---------- Thumbnail & Cover Art Queue (Fast Disk Cache + Background Prewarm) ---------- */
const ThumbMem = new Map(); // key -> dataUrl | ''
const ThumbPending = new Set();
const ThumbQueue = [];
let thumbRunning = 0;

function requestThumb(item, imgEl, wrapEl) {
  if (!item || !item.key) return;
  if (ThumbMem.has(item.key)) {
    const url = ThumbMem.get(item.key);
    if (url && imgEl) {
      imgEl.src = url;
      imgEl.style.display = 'block';
      if (wrapEl) {
        const ph = wrapEl.querySelector('.card-ph');
        if (ph) ph.style.display = 'none';
      }
    }
    return;
  }
  if (ThumbPending.has(item.key)) return;
  ThumbPending.add(item.key);

  // Fast path: read disk cache immediately in parallel without waiting on video frame extraction
  if (IS_TAURI) {
    const tk = hashKey('t', item.key);
    tauriInvoke('thumb_get', { key: tk }).then((b64) => {
      if (b64) {
        const url = `data:image/jpeg;base64,${b64}`;
        ThumbMem.set(item.key, url);
        applyThumbToDom(item.key, url, imgEl, wrapEl);
      } else {
        ThumbQueue.push({ item, imgEl, wrapEl });
        pumpThumbQueue();
      }
    }).catch(() => {
      ThumbQueue.push({ item, imgEl, wrapEl });
      pumpThumbQueue();
    });
  } else {
    ThumbQueue.push({ item, imgEl, wrapEl });
    pumpThumbQueue();
  }
}

function pumpThumbQueue() {
  while (thumbRunning < 2 && ThumbQueue.length) {
    const job = ThumbQueue.shift();
    thumbRunning++;
    extractThumbJob(job).finally(() => {
      thumbRunning--;
      pumpThumbQueue();
    });
  }
}

async function extractThumbJob({ item, imgEl, wrapEl }) {
  const tk = hashKey('t', item.key);
  // 1. Audio: extract embedded APIC / covr or folder cover.jpg
  if (item.kind === 'audio') {
    if (IS_TAURI && item.path) {
      try {
        const dataUrl = await tauriInvoke('extract_cover', { path: item.path });
        if (dataUrl) {
          ThumbMem.set(item.key, dataUrl);
          applyThumbToDom(item.key, dataUrl, imgEl, wrapEl);
          return;
        }
      } catch (_) {}
    }
    ThumbMem.set(item.key, '');
    return;
  }

  // 2. Video: capture 16:9 frame via offscreen <video>
  if (!item.path) {
    ThumbMem.set(item.key, '');
    return;
  }
  try {
    const { dataUrl, duration } = await captureVideoFrame(mediaUrl(item.path));
    if (duration && Store.items[item.key] && !Store.items[item.key].duration) {
      Store.items[item.key].duration = duration;
      saveItem(Store.items[item.key]);
    }
    if (dataUrl) {
      ThumbMem.set(item.key, dataUrl);
      applyThumbToDom(item.key, dataUrl, imgEl, wrapEl);
      if (IS_TAURI && dataUrl.startsWith('data:image/jpeg;base64,')) {
        const b64 = dataUrl.slice('data:image/jpeg;base64,'.length);
        tauriInvoke('thumb_put', { key: tk, b64 }).catch(() => {});
      }
      return;
    }
  } catch (_) {}
  ThumbMem.set(item.key, '');
}

let prewarmToken = 0;
async function prewarmThumbs() {
  if (!IS_TAURI || !Library.entries.length) return;
  const tok = ++prewarmToken;
  const list = Library.entries.slice();
  for (const item of list) {
    if (tok !== prewarmToken) return;
    if (ThumbMem.has(item.key) || ThumbPending.has(item.key)) continue;
    // Yield if user is actively loading visible thumbs
    while (thumbRunning > 0 || ThumbQueue.length > 0) {
      if (tok !== prewarmToken) return;
      await new Promise((r) => setTimeout(r, 250));
    }
    const tk = hashKey('t', item.key);
    try {
      const b64 = await tauriInvoke('thumb_get', { key: tk });
      if (b64) {
        ThumbMem.set(item.key, `data:image/jpeg;base64,${b64}`);
        continue;
      }
    } catch (_) {}
    if (item.kind === 'video' && item.path) {
      ThumbPending.add(item.key);
      try {
        const { dataUrl, duration } = await captureVideoFrame(mediaUrl(item.path));
        if (duration && Store.items[item.key] && !Store.items[item.key].duration) {
          Store.items[item.key].duration = duration;
          saveItem(Store.items[item.key]);
        }
        if (dataUrl && dataUrl.startsWith('data:image/jpeg;base64,')) {
          ThumbMem.set(item.key, dataUrl);
          const b64 = dataUrl.slice('data:image/jpeg;base64,'.length);
          await tauriInvoke('thumb_put', { key: tk, b64 }).catch(() => {});
        } else {
          ThumbMem.set(item.key, '');
        }
      } catch (_) {
        ThumbMem.set(item.key, '');
      }
      await new Promise((r) => setTimeout(r, 120));
    }
  }
}

/* ---------- Version & GitHub Release Update Checker ---------- */
const AppMeta = {
  version: '0.4.0',
  repo: 'nagamine-rgb/movieview',
  latest: null, // { version, url, exeUrl }
  checking: false,
};

function cmpVer(a, b) {
  const pa = String(a || '').replace(/^v/, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b || '').replace(/^v/, '').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  }
  return 0;
}

async function checkAppUpdate(silent = false) {
  if (AppMeta.checking) return AppMeta.latest;
  AppMeta.checking = true;
  try {
    const res = await fetch(`https://api.github.com/repos/${AppMeta.repo}/releases/latest`, {
      headers: { Accept: 'application/vnd.github+json' },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const tag = String(data.tag_name || '').replace(/^v/, '');
    const exe = (data.assets || []).find((a) => String(a.name || '').toLowerCase().endsWith('.exe'));
    const info = {
      version: tag,
      url: data.html_url || `https://github.com/${AppMeta.repo}/releases`,
      exeUrl: exe ? exe.browser_download_url : '',
      hasUpdate: !!tag && cmpVer(tag, AppMeta.version) > 0,
    };
    AppMeta.latest = info;
    if ($('btnSettings')) $('btnSettings').classList.toggle('upd-dot', info.hasUpdate);
    if (!silent) {
      toast(info.hasUpdate ? `新バージョン v${info.version} があります` : `最新バージョン (v${AppMeta.version}) です`);
    }
    return info;
  } catch (e) {
    if (!silent) toast('更新の確認に失敗しました');
    return null;
  } finally {
    AppMeta.checking = false;
  }
}

async function runAppUpdate() {
  const info = AppMeta.latest;
  if (!info || !info.hasUpdate) return;
  if (IS_TAURI && info.exeUrl) {
    toast(`v${info.version} をダウンロード中…`, 5000);
    try {
      await tauriInvoke('download_and_run_installer', { url: info.exeUrl });
      toast('インストーラーを起動しました');
      return;
    } catch (e) {
      toast('自動ダウンロードに失敗したため、ブラウザで開きます');
    }
  }
  if (IS_TAURI) tauriInvoke('open_url', { url: info.url }).catch(() => {});
  else window.open(info.url, '_blank');
}

function applyThumbToDom(key, url, imgEl, wrapEl) {
  const targets = document.querySelectorAll(`img[data-thumb-key="${CSS.escape(key)}"]`);
  for (const el of targets) {
    el.src = url;
    el.style.display = 'block';
    const ph = el.parentElement && el.parentElement.querySelector('.card-ph');
    if (ph) ph.style.display = 'none';
  }
  if (imgEl && !imgEl.isConnected) return;
  if (imgEl && url) {
    imgEl.src = url;
    imgEl.style.display = 'block';
    if (wrapEl) {
      const ph = wrapEl.querySelector('.card-ph');
      if (ph) ph.style.display = 'none';
    }
  }
}

function captureVideoFrame(src) {
  return new Promise((resolve, reject) => {
    const v = document.createElement('video');
    v.crossOrigin = 'anonymous';
    v.muted = true;
    v.preload = 'metadata';
    v.playsInline = true;
    let done = false;
    const finish = (res, err) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      v.pause();
      v.removeAttribute('src');
      v.load();
      if (err) reject(err);
      else resolve(res);
    };
    const timer = setTimeout(() => finish({ dataUrl: '', duration: 0 }), 7000);
    v.onerror = () => finish({ dataUrl: '', duration: 0 });
    v.onloadedmetadata = () => {
      const dur = Number.isFinite(v.duration) ? v.duration : 0;
      const target = dur > 3 ? Math.min(Math.max(dur * 0.12, 2), dur - 1) : 0.2;
      try { v.currentTime = target; } catch (_) { finish({ dataUrl: '', duration: dur }); }
    };
    v.onseeked = () => {
      try {
        const w = 320;
        const h = 180;
        const c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        const ctx = c.getContext('2d');
        ctx.fillStyle = '#070a10';
        ctx.fillRect(0, 0, w, h);
        const vw = v.videoWidth || w;
        const vh = v.videoHeight || h;
        const scale = Math.max(w / vw, h / vh);
        const dw = vw * scale;
        const dh = vh * scale;
        ctx.drawImage(v, (w - dw) / 2, (h - dh) / 2, dw, dh);
        const dataUrl = c.toDataURL('image/jpeg', 0.78);
        finish({ dataUrl, duration: Number.isFinite(v.duration) ? v.duration : 0 });
      } catch (e) {
        finish({ dataUrl: '', duration: Number.isFinite(v.duration) ? v.duration : 0 });
      }
    };
    v.src = src;
  });
}

/* ---------- Theme & Resizer ---------- */
function applyTheme(name) {
  const valid = ['theater', 'midnight', 'light', 'warm'].includes(name) ? name : 'theater';
  document.documentElement.setAttribute('data-theme', valid);
}

function setupLeftResizer(handleId, paneId) {
  const handle = $(handleId);
  const pane = $(paneId);
  if (!handle || !pane) return;
  pane.style.width = `${Store.prefs.leftW || 244}px`;
  handle.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    handle.classList.add('drag');
    const startX = e.clientX;
    const startW = pane.getBoundingClientRect().width;
    const onMove = (ev) => {
      const next = Math.max(170, Math.min(420, startW + (ev.clientX - startX)));
      pane.style.width = `${next}px`;
    };
    const onUp = () => {
      handle.classList.remove('drag');
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      savePref('leftW', Math.round(pane.getBoundingClientRect().width));
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  });
}

function setupRightResizer(handleId, paneId) {
  const handle = $(handleId);
  const pane = $(paneId);
  if (!handle || !pane) return;
  pane.style.width = `${Store.prefs.rightW || 320}px`;
  handle.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    handle.classList.add('drag');
    const startX = e.clientX;
    const startW = pane.getBoundingClientRect().width;
    const onMove = (ev) => {
      const next = Math.max(220, Math.min(560, startW + (startX - ev.clientX)));
      for (const pid of ['shelfDetail', 'playerRight']) {
        const el = $(pid);
        if (el) el.style.width = `${next}px`;
      }
    };
    const onUp = () => {
      handle.classList.remove('drag');
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      const w = Math.round(pane.getBoundingClientRect().width);
      savePref('rightW', w);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  });
}

/* ---------- View Navigation ---------- */
const AppState = {
  view: 'home',
  prevView: 'home',
};

function switchView(name) {
  if (!['home', 'shelf', 'player'].includes(name)) return;
  if (window.stopHoverPreview) window.stopHoverPreview();
  if (AppState.view === 'player' && name !== 'player') {
    const v = $('videoEl');
    if (v && !v.paused) {
      v.pause();
    }
  }
  if (AppState.view !== name) {
    if (name === 'player') AppState.prevView = AppState.view;
    AppState.view = name;
  }
  document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
  const target = $(`v-${name}`);
  if (target) target.classList.add('active');
  document.querySelectorAll('.rail-btn[data-view]').forEach((b) => {
    b.classList.toggle('active', b.dataset.view === name);
  });
  if (name === 'home' && window.renderHome) window.renderHome();
  if (name === 'shelf' && window.renderShelf) window.renderShelf();
}

/* ---------- Open Files / Folders ---------- */
let dialogBusy = false;

async function openFileDialog() {
  if (dialogBusy) return;
  if (IS_TAURI) {
    dialogBusy = true;
    try {
      const paths = await tauriInvoke('pick_files');
      if (paths && paths.length) {
        await openPathsFromOS(paths);
      }
    } catch (e) {
      toast('ファイル選択に失敗しました');
    } finally {
      dialogBusy = false;
    }
  } else {
    $('browserFileInp').click();
  }
}

async function addShelfFolderDialog() {
  if (dialogBusy) return;
  if (!IS_TAURI) {
    toast('フォルダ追加はデスクトップアプリ版で利用できます');
    return;
  }
  dialogBusy = true;
  try {
    const dir = await tauriInvoke('pick_folder');
    if (!dir) return;
    if (!Store.prefs.roots.includes(dir)) {
      Store.prefs.roots.push(dir);
      savePref('roots', Store.prefs.roots);
    }
    toast('フォルダをスキャン中...');
    await scanAllRoots();
    toast(`スキャン完了 (${Library.entries.length} 件)`);
    if (AppState.view === 'shelf' && window.renderShelf) window.renderShelf();
    else switchView('shelf');
  } catch (e) {
    toast('フォルダの追加に失敗しました');
  } finally {
    dialogBusy = false;
  }
}

async function openPathsFromOS(paths) {
  const valid = [];
  for (const p of paths) {
    const k = kindOf(p);
    if (!k) continue;
    let size = 0;
    let mtime = 0;
    if (IS_TAURI) {
      try {
        const st = await tauriInvoke('stat_path', { path: p });
        if (!st || !st.exists || st.is_dir) continue;
        size = st.size;
        mtime = st.mtime;
      } catch (_) {}
    }
    const name = baseName(p);
    const it = ensureItem({ path: p, name, kind: k, ext: extOf(name), size, mtime });
    saveItem(it);
    valid.push(it);
  }
  if (!valid.length) {
    toast('対応している動画・音声ファイルが見つかりませんでした');
    return;
  }
  // Build queue: if 1 file opened directly, scan its sibling folder for continuous playback
  let queueItems = valid;
  let queueLabel = valid.length > 1 ? '開いたファイル' : baseName(dirOf(valid[0].path)) || 'フォルダ';
  let startIdx = 0;
  if (valid.length === 1 && IS_TAURI) {
    const parent = dirOf(valid[0].path);
    if (parent) {
      try {
        const ents = await tauriInvoke('list_dir', { path: parent });
        const sibs = ents
          .filter((e) => !e.is_dir && kindOf(e.name))
          .sort((a, b) => a.name.localeCompare(b.name, 'ja', { numeric: true }))
          .map((e) => {
            const sep = parent.includes('\\') ? '\\' : '/';
            const full = parent.endsWith(sep) ? parent + e.name : parent + sep + e.name;
            return ensureItem({
              path: full,
              name: e.name,
              kind: kindOf(e.name),
              ext: extOf(e.name),
              size: e.size,
            });
          });
        if (sibs.length > 1) {
          queueItems = sibs;
          startIdx = Math.max(0, sibs.findIndex((x) => x.key === valid[0].key));
        }
      } catch (_) {}
    }
  }
  if (window.playItemWithQueue) {
    window.playItemWithQueue(queueItems[startIdx], { label: queueLabel, items: queueItems, index: startIdx });
  }
}

/* ---------- Boot ---------- */
async function bootApp() {
  await loadStore();

  // Wire left rail
  $('railLogo').onclick = () => switchView('home');
  document.querySelectorAll('.rail-btn[data-view]').forEach((b) => {
    b.onclick = () => switchView(b.dataset.view);
  });
  $('btnOpenFiles').onclick = openFileDialog;
  $('btnSettings').onclick = () => window.openSettingsModal && window.openSettingsModal();
  $('stageOpenBtn').onclick = openFileDialog;

  // Modal close
  $('modalClose').onclick = closeModal;
  $('modalBg').onclick = (e) => { if (e.target === $('modalBg')) closeModal(); };

  // Browser file input fallback
  $('browserFileInp').onchange = (e) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (!files.length) return;
    const list = [];
    for (const f of files) {
      const k = kindOf(f.name);
      if (!k) continue;
      const fakePath = `local://${f.name}`;
      BrowserBlobs.set(fakePath, URL.createObjectURL(f));
      const it = ensureItem({ path: fakePath, name: f.name, kind: k, ext: extOf(f.name), size: f.size, mtime: f.lastModified });
      saveItem(it);
      list.push(it);
    }
    if (list.length && window.playItemWithQueue) {
      window.playItemWithQueue(list[0], { label: '開いたファイル', items: list, index: 0 });
    }
  };

  // Drag & Drop (External OS Files only; ignore internal card drags)
  let dragCnt = 0;
  const isExternalFileDrag = (e) => {
    if (window.__mvInternalDrag) return false;
    const types = (e.dataTransfer && e.dataTransfer.types) ? Array.from(e.dataTransfer.types) : [];
    if (types.includes('text/movieview-keys') || types.includes('text/movieview-key')) return false;
    return types.includes('Files');
  };
  window.addEventListener('dragenter', (e) => {
    if (isExternalFileDrag(e)) {
      dragCnt++;
      $('dropOv').classList.add('show');
    }
  });
  window.addEventListener('dragleave', () => {
    if (!dragCnt) return;
    dragCnt = Math.max(0, dragCnt - 1);
    if (!dragCnt) $('dropOv').classList.remove('show');
  });
  window.addEventListener('dragover', (e) => {
    if (isExternalFileDrag(e)) {
      e.preventDefault();
    }
  });
  window.addEventListener('drop', (e) => {
    dragCnt = 0;
    $('dropOv').classList.remove('show');
    if (!isExternalFileDrag(e)) return;
    const files = Array.from((e.dataTransfer && e.dataTransfer.files) || []);
    if (!files.length) return;
    e.preventDefault();
    const list = [];
    for (const f of files) {
      const k = kindOf(f.name);
      if (!k) continue;
      const fakePath = `local://${f.name}`;
      BrowserBlobs.set(fakePath, URL.createObjectURL(f));
      const it = ensureItem({ path: fakePath, name: f.name, kind: k, ext: extOf(f.name), size: f.size, mtime: f.lastModified });
      saveItem(it);
      list.push(it);
    }
    if (list.length && window.playItemWithQueue) {
      window.playItemWithQueue(list[0], { label: 'ドロップしたファイル', items: list, index: 0 });
    }
  });

  // Tauri native drag-drop & single-instance open-files
  if (IS_TAURI && window.__TAURI__ && window.__TAURI__.event && window.__TAURI__.event.listen) {
    window.__TAURI__.event.listen('open-files', (ev) => {
      const files = ev.payload && ev.payload.files;
      if (Array.isArray(files) && files.length) openPathsFromOS(files);
    });
    window.__TAURI__.event.listen('tauri://drag-drop', (ev) => {
      $('dropOv').classList.remove('show');
      const paths = ev.payload && ev.payload.paths;
      if (Array.isArray(paths) && paths.length) openPathsFromOS(paths);
    });
  }

  // Resizers
  setupLeftResizer('playerLeftResize', 'playerLeft');
  setupRightResizer('shelfDetailResize', 'shelfDetail');
  setupRightResizer('playerResize', 'playerRight');

  if (window.initViews) window.initViews();
  if (window.initPlayer) window.initPlayer();

  // Initial scan of configured roots + background thumb prewarm
  if (IS_TAURI) {
    tauriInvoke('app_version').then((v) => { if (v) AppMeta.version = v; }).catch(() => {});
    setTimeout(() => checkAppUpdate(true), 2500);
  }
  if (IS_TAURI && Store.prefs.roots.length) {
    scanAllRoots().then(() => {
      if (AppState.view === 'home' && window.renderHome) window.renderHome();
      if (AppState.view === 'shelf' && window.renderShelf) window.renderShelf();
      setTimeout(prewarmThumbs, 1200);
    });
  }

  if (window.renderHome) window.renderHome();

  // Open CLI files if launched via file association
  if (IS_TAURI) {
    try {
      const initFiles = await tauriInvoke('initial_files');
      if (Array.isArray(initFiles) && initFiles.length) {
        await openPathsFromOS(initFiles);
      }
    } catch (_) {}
  }
}

window.addEventListener('DOMContentLoaded', bootApp);
