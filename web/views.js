'use strict';

/* ==================== MovieView Views (views.js) ==================== */
const ShelfUI = {
  mode: 'all',     // 'all' | 'pinned' | 'root' | 'smart' | 'unfiled'
  root: '',        // root path when mode === 'root'
  subDir: '',      // relative subdir inside root
  folderId: '',    // smart folder id when mode === 'smart'
  filter: 'all',   // 'all' | 'unwatched' | 'watching' | 'done' | 'audio'
  sort: 'name',    // 'name' | 'recent' | 'mtime'
  search: '',
  selectedKeys: new Set(),
  anchorKey: null,
};

function joinDirPath(root, dir) {
  if (!dir) return root;
  const sep = root.includes('\\') ? '\\' : '/';
  const r = root.endsWith('\\') || root.endsWith('/') ? root.slice(0, -1) : root;
  return r + sep + dir.split('/').join(sep);
}

function setEagleDragGhost(e, thumbUrl, label, count) {
  const ghost = document.createElement('div');
  ghost.style.cssText = [
    'position:fixed', 'top:-9999px', 'left:-9999px',
    'width:128px', 'border-radius:8px', 'overflow:hidden',
    'background:#121722', 'border:1.5px solid #38bdf8',
    'box-shadow:0 8px 20px rgba(0,0,0,.6)', 'pointer-events:none',
    'font:600 11px/1.3 "Segoe UI",sans-serif', 'color:#e7edf7',
  ].join(';');
  ghost.innerHTML = `
    <div style="height:66px;background:#070a10;position:relative;display:grid;place-items:center;overflow:hidden">
      ${thumbUrl ? `<img src="${esc(thumbUrl)}" style="width:100%;height:100%;object-fit:cover">` : '<span style="font-size:20px">🎬</span>'}
      ${count > 1 ? `<span style="position:absolute;top:4px;right:4px;background:#38bdf8;color:#06121e;padding:1px 6px;border-radius:10px;font-weight:800;font-size:10.5px">${count}件</span>` : ''}
    </div>
    <div style="padding:4px 6px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(count > 1 ? `${count} 件のファイル` : label)}</div>
  `;
  document.body.appendChild(ghost);
  // Cursor sits cleanly at the top edge above the ghost so target folders remain 100% visible
  e.dataTransfer.setDragImage(ghost, 64, -10);
  setTimeout(() => ghost.remove(), 0);
}

/* ---------- YouTube-style Hover Digest Preview (2s play -> jump -> 2s play...) ---------- */
const HoverPrev = {
  delayTimer: null,
  jumpTimer: null,
  video: null,
  badge: null,
  key: null,
};

function stopHoverPreview() {
  clearTimeout(HoverPrev.delayTimer);
  clearInterval(HoverPrev.jumpTimer);
  HoverPrev.delayTimer = null;
  HoverPrev.jumpTimer = null;
  if (HoverPrev.video) {
    try {
      HoverPrev.video.pause();
      HoverPrev.video.removeAttribute('src');
      HoverPrev.video.load();
    } catch (_) {}
    HoverPrev.video.remove();
    HoverPrev.video = null;
  }
  if (HoverPrev.badge) {
    HoverPrev.badge.remove();
    HoverPrev.badge = null;
  }
  HoverPrev.key = null;
}
window.stopHoverPreview = stopHoverPreview;

function scheduleHoverPreview(item, thumbWrap) {
  if (Store.prefs.hoverPreview === false) return;
  if (!item || item.kind !== 'video' || !item.path) return;
  if (window.__mvInternalDrag) return;
  stopHoverPreview();
  HoverPrev.key = item.key;
  HoverPrev.delayTimer = setTimeout(() => {
    if (HoverPrev.key !== item.key || !thumbWrap.isConnected || window.__mvInternalDrag) return;
    startHoverPreview(item, thumbWrap);
  }, 420);
}

function startHoverPreview(item, thumbWrap) {
  const v = document.createElement('video');
  v.className = 'hover-prev';
  v.muted = true;
  v.playsInline = true;
  v.preload = 'metadata';
  v.crossOrigin = 'anonymous';

  const badge = document.createElement('span');
  badge.className = 'hover-prev-badge';
  badge.textContent = '▶ PREVIEW';

  thumbWrap.appendChild(v);
  thumbWrap.appendChild(badge);
  HoverPrev.video = v;
  HoverPrev.badge = badge;

  let points = [];
  let idx = 0;

  v.addEventListener('playing', () => {
    if (HoverPrev.video === v) v.classList.add('ready');
  });
  v.addEventListener('timeupdate', () => {
    if (HoverPrev.video === v && HoverPrev.badge) {
      HoverPrev.badge.textContent = `▶ ${fmtTime(v.currentTime || 0)}`;
    }
  });
  v.addEventListener('error', () => {
    if (HoverPrev.video === v) stopHoverPreview();
  });
  v.addEventListener('loadedmetadata', () => {
    if (HoverPrev.video !== v) return;
    const dur = Number.isFinite(v.duration) ? v.duration : 0;
    if (dur <= 0) {
      v.play().catch(() => {});
      return;
    }
    if (dur <= 15) {
      v.loop = true;
      v.currentTime = 0;
      v.play().catch(() => {});
      return;
    }
    points = [0.10, 0.26, 0.42, 0.58, 0.74, 0.88].map((r) => Math.max(0, Math.min(dur - 2, Math.floor(dur * r))));
    idx = 0;
    const jumpNext = () => {
      if (HoverPrev.video !== v) return;
      try { v.currentTime = points[idx]; } catch (_) {}
      v.play().catch(() => {});
      idx = (idx + 1) % points.length;
    };
    jumpNext();
    HoverPrev.jumpTimer = setInterval(jumpNext, 2200);
  });

  v.src = mediaUrl(item.path);
}

function releaseMediaIfPlaying(keys) {
  stopHoverPreview();
  const set = new Set(keys);
  const v = $('videoEl');
  if (typeof Player !== 'undefined' && Player.item && set.has(Player.item.key)) {
    if (v) {
      v.pause();
      v.removeAttribute('src');
      v.load();
    }
    Player.item = null;
    $('stageEmpty').classList.remove('hidden');
    $('navPlayer').classList.remove('playing-dot');
  }
}

async function moveItemsToDir(items, destDir, destLabel) {
  if (!IS_TAURI) { toast('ファイルの移動はデスクトップアプリ版で利用できます'); return; }
  const targets = items.filter((it) => it && it.path);
  if (!targets.length) { toast('移動できるファイルが見つかりません'); return; }
  const listHtml = targets.slice(0, 6).map((x) => `<li>${esc(x.name || baseName(x.path))}</li>`).join('')
    + (targets.length > 6 ? `<li>…ほか ${targets.length - 6} 件</li>` : '');
  openModal('ファイルを別のフォルダへ移動', `
    <div>${targets.length} 件のファイルを「<b>${esc(destLabel || destDir)}</b>」へ移動しますか？</div>
    <ul style="margin:6px 0;padding-left:20px;font-size:12px;color:var(--fg-dim)">${listHtml}</ul>
    <div style="font-size:11.5px;color:var(--fg-faint)">PC上の実ファイルを移動します。区間メモ・感想・仮想フォルダ・ピン留めはそのまま引き継がれます。</div>
  `, [
    { label: 'キャンセル', cls: 'ghost' },
    {
      label: '移動する',
      cls: 'pri',
      onClick: async () => {
        releaseMediaIfPlaying(targets.map((x) => x.key));
        let moved = 0;
        let failed = 0;
        for (const it of targets) {
          try {
            const newPath = await tauriInvoke('move_file', { src: it.path, destDir });
            const st = Store.items[it.key];
            if (st) { st.path = newPath; saveItem(st); }
            moved++;
          } catch (err) {
            failed++;
            console.warn('move_file error:', it.path, err);
          }
        }
        if (moved > 0) {
          ShelfUI.selectedKeys.clear();
          ShelfUI.anchorKey = null;
          await scanAllRoots();
          renderShelf();
        }
        toast(failed ? `${moved} 件移動しました（${failed} 件失敗）` : `${moved} 件を「${destLabel || baseName(destDir)}」へ移動しました`);
      },
    },
  ]);
}

function promptMoveItems(items) {
  if (!IS_TAURI) { toast('ファイルの移動はデスクトップアプリ版で利用できます'); return; }
  const dirs = [];
  for (const root of Store.prefs.roots) {
    dirs.push({ full: root, label: baseName(root) || root });
    const subDirs = Array.from(new Set(Library.entries.filter((e) => e.root === root && e.dir).map((e) => e.dir)))
      .sort((a, b) => a.localeCompare(b, 'ja', { numeric: true }));
    for (const d of subDirs) {
      dirs.push({ full: joinDirPath(root, d), label: `${baseName(root)}/${d}` });
    }
  }
  const opts = dirs.map((d) => `<option value="${esc(d.full)}">${esc(d.label)}</option>`).join('');
  openModal('移動先フォルダを選択', `
    <div class="det-sec">
      <label class="det-sec-lbl">${items.length} 件の移動先フォルダ</label>
      ${dirs.length
        ? `<select class="sel" id="moveDestSel" style="width:100%">${opts}</select>`
        : '<div style="font-size:12px;color:var(--fg-dim)">登録フォルダがありません。「PCから選ぶ…」を使ってください。</div>'}
    </div>
  `, [
    { label: 'キャンセル', cls: 'ghost' },
    {
      label: 'PCから選ぶ…',
      onClick: async () => {
        const picked = await tauriInvoke('pick_folder').catch(() => null);
        if (picked) moveItemsToDir(items, picked, baseName(picked) || picked);
      },
    },
    ...(dirs.length ? [{
      label: 'ここへ移動',
      cls: 'pri',
      onClick: () => {
        const dest = $('moveDestSel').value;
        const found = dirs.find((d) => d.full === dest);
        moveItemsToDir(items, dest, found ? found.label : baseName(dest));
      },
    }] : []),
  ]);
}

function deleteItemsFromDisk(items) {
  if (!IS_TAURI) { toast('ファイルの削除はデスクトップアプリ版で利用できます'); return; }
  const targets = items.filter((it) => it && it.path);
  if (!targets.length) { toast('削除できるファイルが見つかりません'); return; }
  const listHtml = targets.slice(0, 6).map((x) => `<li>${esc(x.name || baseName(x.path))}</li>`).join('')
    + (targets.length > 6 ? `<li>…ほか ${targets.length - 6} 件</li>` : '');
  openModal('ファイルをゴミ箱へ削除', `
    <div>${targets.length} 件のファイルを Windows のゴミ箱へ移動しますか？</div>
    <ul style="margin:6px 0;padding-left:20px;font-size:12px;color:var(--fg-dim)">${listHtml}</ul>
    <div style="font-size:11.5px;color:var(--fg-faint)">※ PC上の実ファイルがゴミ箱へ移動されます（必要に応じて Windows のゴミ箱から復元できます）。</div>
  `, [
    { label: 'キャンセル', cls: 'ghost' },
    {
      label: 'ゴミ箱へ移動',
      cls: 'danger',
      onClick: async () => {
        releaseMediaIfPlaying(targets.map((x) => x.key));
        let deleted = 0;
        let failed = 0;
        const delPaths = new Set();
        for (const it of targets) {
          try {
            await tauriInvoke('delete_path', { path: it.path });
            delPaths.add(it.path);
            deleted++;
          } catch (err) {
            failed++;
            console.warn('delete_path error:', it.path, err);
          }
        }
        if (deleted > 0) {
          Library.entries = Library.entries.filter((e) => !delPaths.has(e.path));
          ShelfUI.selectedKeys.clear();
          ShelfUI.anchorKey = null;
          renderShelf();
        }
        toast(failed ? `${deleted} 件削除しました（${failed} 件失敗）` : `${deleted} 件をゴミ箱へ移動しました`);
      },
    },
  ]);
}

/* ---------- Merged All Library Items ---------- */
function getAllLibraryItems() {
  if (!Library.entries.length) {
    return Object.values(Store.items);
  }
  const map = new Map();
  for (const e of Library.entries) {
    const stored = Store.items[e.key];
    map.set(e.key, stored ? { ...e, ...stored, dir: e.dir, root: e.root } : e);
  }
  for (const it of Object.values(Store.items)) {
    if (!map.has(it.key)) map.set(it.key, it);
  }
  return Array.from(map.values());
}

/* ---------- Shared Card Builder ---------- */
function buildMediaCard(item, { selected = false, onSelect, onPlay, draggable = false } = {}) {
  const it = Store.items[item.key] || item;
  const card = document.createElement('div');
  card.className = 'card' + (selected ? ' selected' : '');
  card.dataset.key = it.key;
  if (draggable) card.draggable = true;

  const isAudio = it.kind === 'audio';
  const progPct = (it.duration > 0 && it.pos > 0) ? Math.min(100, Math.round((it.pos / it.duration) * 100)) : 0;
  const durStr = it.duration > 0 ? fmtTime(it.duration) : '';

  card.innerHTML = `
    <div class="card-thumb ${isAudio ? 'audio-cover' : ''}">
      <img data-thumb-key="${esc(it.key)}" alt="" draggable="false" style="display:none">
      <div class="card-ph">
        ${isAudio
          ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg><span>AUDIO</span>'
          : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="2" y="4" width="20" height="16" rx="2"/><path d="m10 9 5 3-5 3z" fill="currentColor" stroke="none"/></svg><span>VIDEO</span>'}
      </div>
      <div class="card-badge-tl">
        <span class="pill-sm ${isAudio ? 'audio' : ''}">${esc((it.ext || it.kind || '').toUpperCase())}</span>
      </div>
      <button class="card-fav ${it.pinned ? 'on' : ''}" title="${it.pinned ? 'ピン留め解除' : 'ホームにピン留め'}">📌</button>
      ${durStr ? `<span class="card-dur">${esc(durStr)}</span>` : ''}
      ${progPct > 0 ? `<div class="card-prog"><i style="width:${progPct}%"></i></div>` : ''}
    </div>
    <div class="card-body">
      <div class="card-title" title="${esc(it.name)}">${esc(stripExt(it.name))}</div>
      <div class="card-meta">
        <span class="card-meta-l">${esc(it.dir || fmtSize(it.size) || (isAudio ? '音声' : '動画'))}</span>
        ${it.clipCount > 0 ? `<span class="card-memo-cnt">📝 ${it.clipCount}</span>` : ''}
      </div>
    </div>
  `;

  const imgEl = card.querySelector('img');
  const wrapEl = card.querySelector('.card-thumb');
  requestThumb(it, imgEl, wrapEl);

  const pinBtn = card.querySelector('.card-fav');
  pinBtn.onclick = (e) => {
    e.stopPropagation();
    const on = togglePin(it);
    pinBtn.classList.toggle('on', on);
    toast(on ? '📌 ホームにピン留めしました' : 'ピン留めを解除しました');
    if (AppState.view === 'home') renderHome();
    if (AppState.view === 'shelf') renderShelf();
  };

  card.onclick = (e) => { if (onSelect) onSelect(it, e); };
  card.ondblclick = () => { stopHoverPreview(); if (onPlay) onPlay(it); };

  if (!isAudio) {
    wrapEl.addEventListener('mouseenter', () => scheduleHoverPreview(it, wrapEl));
    wrapEl.addEventListener('mouseleave', () => { if (HoverPrev.key === it.key) stopHoverPreview(); });
  }

  if (draggable) {
    card.addEventListener('dragstart', (e) => {
      stopHoverPreview();
      window.__mvInternalDrag = true;
      const keys = ShelfUI.selectedKeys.has(it.key) && ShelfUI.selectedKeys.size > 1
        ? Array.from(ShelfUI.selectedKeys)
        : [it.key];
      window.__mvDragKeys = keys;
      const all = getAllLibraryItems();
      for (const k of keys) {
        const found = Store.items[k] || all.find((x) => x.key === k);
        if (found) ensureItem(found);
      }
      e.dataTransfer.setData('text/movieview-keys', JSON.stringify(keys));
      e.dataTransfer.setData('text/movieview-key', it.key);
      e.dataTransfer.effectAllowed = 'copyMove';
      setEagleDragGhost(e, ThumbMem.get(it.key) || '', stripExt(it.name), keys.length);
    });
    card.addEventListener('dragend', () => {
      setTimeout(() => { window.__mvInternalDrag = false; window.__mvDragKeys = null; }, 30);
    });
  }
  return card;
}

/* ---------- Right Detail Panel (Shelf) ---------- */
function renderDetailPane(containerId, item, onRefresh, queueBuilder) {
  const el = $(containerId);
  if (!el) return;
  if (!item) {
    el.innerHTML = `
      <div class="empty-state" style="padding:32px 12px">
        <div class="big">🎬</div>
        <div>作品をクリックすると<br>詳細・感想メモ・仮想フォルダを<br>ここで編集できます</div>
        <div style="font-size:11.5px;color:var(--fg-faint)">ダブルクリックですぐ再生 ／ ドラッグで左の仮想フォルダへ分類</div>
      </div>`;
    return;
  }
  const it = ensureItem(item);
  const isAudio = it.kind === 'audio';
  const thumb = ThumbMem.get(it.key) || '';
  const stLabel = { unwatched: '未視聴', watching: '視聴中', done: '視聴済み' }[statusOf(it)];

  el.innerHTML = `
    <div class="det-preview ${isAudio ? 'audio-cover' : ''}" id="${containerId}_prev">
      ${thumb
        ? `<img src="${esc(thumb)}" alt="">`
        : `<img data-thumb-key="${esc(it.key)}" alt="" style="display:none"><div class="card-ph"><span>${isAudio ? '🎵 AUDIO' : '🎬 VIDEO'}</span></div>`}
      <div class="det-play-ov"><span>▶</span></div>
    </div>
    <div>
      <div class="det-name">${esc(stripExt(it.name))}</div>
      <div class="det-sub" style="margin-top:4px">
        <span>${esc((it.ext || '').toUpperCase())}</span>
        ${it.duration > 0 ? `<span>${fmtTime(it.duration)}</span>` : ''}
        ${it.size > 0 ? `<span>${fmtSize(it.size)}</span>` : ''}
        <span>${stLabel}</span>
        ${it.clipCount > 0 ? `<span style="color:var(--accent)">区間メモ ${it.clipCount}件</span>` : ''}
      </div>
    </div>
    <div class="det-acts">
      <button class="btn pri" id="${containerId}_play">▶ 再生する</button>
      <button class="btn ${it.pinned ? 'on' : ''}" id="${containerId}_pin">${it.pinned ? '📌 ピン留め済' : '📌 ピン留め'}</button>
      ${IS_TAURI && it.path ? `<button class="btn icon" id="${containerId}_rev" title="エクスプローラーで開く">📁</button>` : ''}
    </div>
    ${IS_TAURI && it.path ? `
    <div class="det-acts">
      <button class="btn sm" id="${containerId}_move" style="flex:1">フォルダへ移動…</button>
      <button class="btn sm danger" id="${containerId}_del" style="flex:1">ゴミ箱へ削除</button>
    </div>` : ''}
    <div class="det-sec">
      <div class="det-sec-lbl">
        <span>仮想フォルダ（複数選択可）</span>
        <button class="btn ghost sm" id="${containerId}_addf">＋ 新規</button>
      </div>
      <div class="tag-list" id="${containerId}_tags"></div>
    </div>
    <div class="det-sec">
      <div class="det-sec-lbl"><span>作品全体の感想・メモ（自動保存）</span></div>
      <textarea class="ta" id="${containerId}_revta" rows="7" placeholder="この作品の感想やメモを自由に記入...">${esc(it.review || '')}</textarea>
    </div>
  `;

  if (!thumb) {
    requestThumb(it, el.querySelector('img'), el.querySelector('.det-preview'));
  }

  const playAction = () => {
    const q = queueBuilder ? queueBuilder(it) : { label: '再生', items: [it], index: 0 };
    if (window.playItemWithQueue) window.playItemWithQueue(it, q);
  };
  $(`${containerId}_prev`).onclick = playAction;
  $(`${containerId}_play`).onclick = playAction;
  $(`${containerId}_pin`).onclick = () => {
    const on = togglePin(it);
    toast(on ? '📌 ホームにピン留めしました' : 'ピン留めを解除しました');
    if (onRefresh) onRefresh();
  };
  const revBtn = $(`${containerId}_rev`);
  if (revBtn) {
    revBtn.onclick = () => tauriInvoke('reveal_path', { path: it.path }).catch(() => toast('フォルダを開けませんでした'));
  }
  const moveBtn = $(`${containerId}_move`);
  if (moveBtn) moveBtn.onclick = () => promptMoveItems([it]);
  const delBtn = $(`${containerId}_del`);
  if (delBtn) delBtn.onclick = () => deleteItemsFromDisk([it]);

  $(`${containerId}_addf`).onclick = () => promptNewFolder(null, (f) => {
    setItemFolder(it, f.id, true);
    if (onRefresh) onRefresh();
  });

  const tagsEl = $(`${containerId}_tags`);
  if (!Store.folders.length) {
    tagsEl.innerHTML = `<div style="font-size:11.5px;color:var(--fg-faint);padding:4px 2px">まだ仮想フォルダがありません。「＋ 新規」から作成できます。</div>`;
  } else {
    const ordered = flattenFolders();
    for (const { folder, depth } of ordered) {
      const checked = Array.isArray(it.folders) && it.folders.includes(folder.id);
      const lbl = document.createElement('label');
      lbl.className = 'tag-chk';
      lbl.style.paddingLeft = `${8 + depth * 14}px`;
      lbl.innerHTML = `<input type="checkbox" ${checked ? 'checked' : ''}><span>🏷️ ${esc(folder.name)}</span>`;
      lbl.querySelector('input').onchange = (e) => {
        setItemFolder(it, folder.id, e.target.checked);
        if (onRefresh) onRefresh();
      };
      tagsEl.appendChild(lbl);
    }
  }

  const ta = $(`${containerId}_revta`);
  let saveT = null;
  ta.oninput = () => {
    it.review = ta.value;
    clearTimeout(saveT);
    saveT = setTimeout(() => saveItem(it), 300);
  };
}

function renderMultiDetailPane(containerId, items, onRefresh) {
  const el = $(containerId);
  if (!el) return;
  const count = items.length;
  const allPinned = items.every((x) => (Store.items[x.key] || x).pinned);

  el.innerHTML = `
    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px">
      <div class="det-name">${count} 件を選択中</div>
      <button class="btn ghost sm" id="${containerId}_clr">選択解除</button>
    </div>
    <div style="font-size:11.5px;color:var(--fg-dim);line-height:1.5">
      左の仮想フォルダへドラッグ＆ドロップするか、下のチェックボックスからまとめて分類できます。
    </div>
    <div class="det-acts">
      <button class="btn ${allPinned ? 'on' : ''}" id="${containerId}_pinall" style="flex:1">
        ${allPinned ? '📌 まとめてピン留め解除' : '📌 まとめてホームにピン留め'}
      </button>
    </div>
    ${IS_TAURI ? `
    <div class="det-acts">
      <button class="btn sm" id="${containerId}_moveall" style="flex:1">${count} 件をフォルダへ移動…</button>
      <button class="btn sm danger" id="${containerId}_delall" style="flex:1">${count} 件をゴミ箱へ削除</button>
    </div>` : ''}
    <div class="det-sec">
      <div class="det-sec-lbl">
        <span>仮想フォルダ（一括分類）</span>
        <button class="btn ghost sm" id="${containerId}_addf">＋ 新規</button>
      </div>
      <div class="tag-list" id="${containerId}_tags"></div>
    </div>
  `;

  $(`${containerId}_clr`).onclick = () => {
    ShelfUI.selectedKeys.clear();
    ShelfUI.anchorKey = null;
    if (onRefresh) onRefresh();
  };

  $(`${containerId}_pinall`).onclick = () => {
    const next = !allPinned;
    for (const raw of items) togglePin(raw, next);
    toast(next ? `📌 ${count} 件をピン留めしました` : `${count} 件のピン留めを解除しました`);
    if (onRefresh) onRefresh();
  };

  const moveAllBtn = $(`${containerId}_moveall`);
  if (moveAllBtn) moveAllBtn.onclick = () => promptMoveItems(items);
  const delAllBtn = $(`${containerId}_delall`);
  if (delAllBtn) delAllBtn.onclick = () => deleteItemsFromDisk(items);

  $(`${containerId}_addf`).onclick = () => promptNewFolder(null, (f) => {
    for (const raw of items) setItemFolder(raw, f.id, true);
    toast(`「${f.name}」に ${count} 件を追加しました`);
    if (onRefresh) onRefresh();
  });

  const tagsEl = $(`${containerId}_tags`);
  if (!Store.folders.length) {
    tagsEl.innerHTML = `<div style="font-size:11.5px;color:var(--fg-faint);padding:4px 2px">まだ仮想フォルダがありません。「＋ 新規」から作成できます。</div>`;
  } else {
    for (const { folder, depth } of flattenFolders()) {
      const inCnt = items.filter((raw) => {
        const it = Store.items[raw.key] || raw;
        return Array.isArray(it.folders) && it.folders.includes(folder.id);
      }).length;
      const lbl = document.createElement('label');
      lbl.className = 'tag-chk';
      lbl.style.paddingLeft = `${8 + depth * 14}px`;
      lbl.innerHTML = `<input type="checkbox"><span>🏷️ ${esc(folder.name)}</span><span style="margin-left:auto;font-size:11px;color:var(--fg-faint)">${inCnt}/${count}</span>`;
      const cb = lbl.querySelector('input');
      cb.checked = inCnt === count;
      cb.indeterminate = inCnt > 0 && inCnt < count;
      cb.onchange = () => {
        const add = cb.checked;
        for (const raw of items) setItemFolder(raw, folder.id, add);
        toast(add ? `「${folder.name}」に ${count} 件を追加しました` : `「${folder.name}」から ${count} 件を外しました`);
        if (onRefresh) onRefresh();
      };
      tagsEl.appendChild(lbl);
    }
  }
}

function flattenFolders(parentId = null, depth = 0) {
  const out = [];
  const kids = Store.folders
    .filter((f) => (f.parentId || null) === parentId)
    .sort((a, b) => a.name.localeCompare(b.name, 'ja', { numeric: true }));
  for (const f of kids) {
    out.push({ folder: f, depth });
    out.push(...flattenFolders(f.id, depth + 1));
  }
  return out;
}

function promptNewFolder(parentId, cb) {
  openModal('仮想フォルダを作成', `
    <div class="det-sec">
      <label class="det-sec-lbl">フォルダ名</label>
      <input class="inp" id="newFolderInp" placeholder="例: アニメ / 映画 / ドラマ / ★5" autofocus>
    </div>
  `, [
    { label: 'キャンセル', cls: 'ghost' },
    {
      label: '作成',
      cls: 'pri',
      onClick: () => {
        const v = $('newFolderInp').value.trim();
        if (!v) return;
        const f = createSmartFolder(v, parentId);
        if (f) {
          toast(`「${f.name}」を作成しました`);
          if (cb) cb(f);
        }
      },
    },
  ]);
  setTimeout(() => {
    const inp = $('newFolderInp');
    if (inp) {
      inp.focus();
      inp.onkeydown = (e) => {
        if (e.key === 'Enter') {
          const v = inp.value.trim();
          if (!v) return;
          const f = createSmartFolder(v, parentId);
          closeModal();
          if (f) {
            toast(`「${f.name}」を作成しました`);
            if (cb) cb(f);
          }
        }
      };
    }
  }, 30);
}

/* ==================== 1. HOME VIEW ==================== */
function renderHome() {
  const body = $('homeBody');
  if (!body) return;
  const allItems = Object.values(Store.items);
  const pinned = allItems
    .filter((x) => x.pinned)
    .sort((a, b) => (b.pinnedAt || 0) - (a.pinnedAt || 0));
  const recent = allItems
    .filter((x) => x.lastPlayed > 0)
    .sort((a, b) => b.lastPlayed - a.lastPlayed)
    .slice(0, 8);
  const memos = allItems
    .filter((x) => x.lastMemo && x.lastMemo.text)
    .sort((a, b) => (b.lastMemo.at || 0) - (a.lastMemo.at || 0))
    .slice(0, 9);

  body.innerHTML = '';

  if (!pinned.length && !recent.length && !memos.length) {
    const hero = document.createElement('div');
    hero.className = 'home-hero';
    hero.innerHTML = `
      <div style="font-size:38px">🎬</div>
      <h2>MovieView へようこそ</h2>
      <p>MP4・WebM・MOV などの動画や、MP3・M4A などの音声を再生しながら、タイムライン上に区間メモや作品の感想を残せます。<br>ファイルをここにドラッグ＆ドロップするか、動画棚にフォルダを追加してください。</p>
      <div class="home-hero-acts">
        <button class="btn pri" id="heroOpen">ファイルを開く</button>
        <button class="btn" id="heroFolder">動画棚にフォルダを追加</button>
      </div>
    `;
    body.appendChild(hero);
    hero.querySelector('#heroOpen').onclick = openFileDialog;
    hero.querySelector('#heroFolder').onclick = addShelfFolderDialog;
    return;
  }

  // Section 1: 📌 ピン留め
  if (pinned.length) {
    const sec = document.createElement('section');
    sec.innerHTML = `
      <div class="sec-hdr">
        <h3>📌 ピン留め <span class="sec-cnt">${pinned.length}件</span></h3>
        <button class="btn ghost sm" id="homeAllPin">動画棚で見る →</button>
      </div>
      <div class="home-grid"></div>`;
    sec.querySelector('#homeAllPin').onclick = () => {
      ShelfUI.mode = 'pinned';
      switchView('shelf');
    };
    const grid = sec.querySelector('.home-grid');
    for (let i = 0; i < pinned.length; i++) {
      const it = pinned[i];
      const play = () => window.playItemWithQueue && window.playItemWithQueue(it, { label: 'ピン留め', items: pinned, index: i });
      grid.appendChild(buildMediaCard(it, { onSelect: play, onPlay: play }));
    }
    body.appendChild(sec);
  }

  // Section 2: ▶ 続きを観る
  if (recent.length) {
    const sec = document.createElement('section');
    sec.innerHTML = `<div class="sec-hdr"><h3>▶ 続きを観る <span class="sec-cnt">${recent.length}件</span></h3></div><div class="home-grid"></div>`;
    const grid = sec.querySelector('.home-grid');
    for (let i = 0; i < recent.length; i++) {
      const it = recent[i];
      const play = () => window.playItemWithQueue && window.playItemWithQueue(it, { label: '続きを観る', items: recent, index: i });
      grid.appendChild(buildMediaCard(it, { onSelect: play, onPlay: play }));
    }
    body.appendChild(sec);
  }

  // Section 3: 📝 最近のシーンメモ
  if (memos.length) {
    const sec = document.createElement('section');
    sec.innerHTML = `<div class="sec-hdr"><h3>📝 最近のシーンメモ <span class="sec-cnt">クリックでその位置から再生</span></h3></div><div class="memo-strip"></div>`;
    const strip = sec.querySelector('.memo-strip');
    for (const it of memos) {
      const m = it.lastMemo;
      const tSec = Number.isFinite(m.time) ? m.time : (Number.isFinite(m.start) ? m.start : 0);
      const card = document.createElement('div');
      card.className = 'memo-jump';
      card.innerHTML = `
        <div class="memo-jump-top">
          <span class="clip-range">${fmtTime(tSec)}</span>
          <span class="memo-jump-title">${esc(stripExt(it.name))}</span>
        </div>
        <div class="memo-jump-txt">${esc(m.text)}</div>
      `;
      card.onclick = () => {
        if (window.playItemWithQueue) {
          window.playItemWithQueue(it, { label: 'シーンメモ', items: [it], index: 0 }, tSec);
        }
      };
      strip.appendChild(card);
    }
    body.appendChild(sec);
  }
}

/* ==================== 2. SHELF VIEW (PC Folders + Smart Folders) ==================== */
function getShelfItems() {
  let base = getAllLibraryItems();

  if (ShelfUI.mode === 'pinned') {
    base = base.filter((e) => e.pinned);
  } else if (ShelfUI.mode === 'root') {
    base = base.filter((e) => e.root === ShelfUI.root);
    if (ShelfUI.subDir) {
      base = base.filter((e) => e.dir === ShelfUI.subDir || (e.dir && e.dir.startsWith(ShelfUI.subDir + '/')));
    }
  } else if (ShelfUI.mode === 'unfiled') {
    base = base.filter((e) => !Array.isArray(e.folders) || e.folders.length === 0);
  } else if (ShelfUI.mode === 'smart') {
    const ids = descendantFolderIds(ShelfUI.folderId);
    base = base.filter((e) => Array.isArray(e.folders) && e.folders.some((fid) => ids.has(fid)));
  }

  if (ShelfUI.filter !== 'all') {
    if (ShelfUI.filter === 'audio') base = base.filter((e) => e.kind === 'audio');
    else base = base.filter((e) => statusOf(e) === ShelfUI.filter);
  }

  if (ShelfUI.search) {
    const q = ShelfUI.search.toLowerCase();
    base = base.filter((e) =>
      (e.name || '').toLowerCase().includes(q) ||
      (e.review || '').toLowerCase().includes(q)
    );
  }

  base.sort((a, b) => {
    if (ShelfUI.sort === 'recent') return (b.lastPlayed || 0) - (a.lastPlayed || 0);
    if (ShelfUI.sort === 'mtime') return (b.mtime || 0) - (a.mtime || 0);
    return (a.name || '').localeCompare(b.name || '', 'ja', { numeric: true });
  });
  return base;
}

function renderShelfTree() {
  const body = $('shelfTreeBody');
  if (!body) return;
  body.innerHTML = '';

  const all = getAllLibraryItems();
  const pinnedCnt = all.filter((x) => x.pinned).length;
  const unfiledCnt = all.filter((x) => !Array.isArray(x.folders) || !x.folders.length).length;

  // Top rows: All + Pinned
  const allRow = document.createElement('div');
  allRow.className = 'tree-row' + (ShelfUI.mode === 'all' ? ' active' : '');
  allRow.innerHTML = `<span>🎞️</span><span class="tree-row-name">すべての動画・音声</span><span class="tree-row-cnt">${all.length}</span>`;
  allRow.onclick = () => { ShelfUI.mode = 'all'; ShelfUI.root = ''; ShelfUI.subDir = ''; ShelfUI.folderId = ''; renderShelf(); };
  body.appendChild(allRow);

  const pinRow = document.createElement('div');
  pinRow.className = 'tree-row' + (ShelfUI.mode === 'pinned' ? ' active' : '');
  pinRow.innerHTML = `<span>📌</span><span class="tree-row-name">ピン留め</span><span class="tree-row-cnt">${pinnedCnt}</span>`;
  pinRow.onclick = () => { ShelfUI.mode = 'pinned'; ShelfUI.root = ''; ShelfUI.subDir = ''; ShelfUI.folderId = ''; renderShelf(); };
  body.appendChild(pinRow);

  // ---- Section A: PC Folders (drop = move physical files!) ----
  const pcSec = document.createElement('div');
  pcSec.className = 'tree-sec';
  pcSec.innerHTML = `<span>登録フォルダ（D&Dで実移動）</span><button class="tree-sec-add" title="PCフォルダを追加">＋</button>`;
  pcSec.querySelector('button').onclick = addShelfFolderDialog;
  body.appendChild(pcSec);

  const wirePcDrop = (rowEl, destDir, destLabel) => {
    if (!IS_TAURI) return;
    rowEl.addEventListener('dragover', (e) => {
      if (e.dataTransfer.types.includes('text/movieview-keys') || e.dataTransfer.types.includes('text/movieview-key')) {
        e.preventDefault();
        rowEl.classList.add('drop-over');
      }
    });
    rowEl.addEventListener('dragleave', () => rowEl.classList.remove('drop-over'));
    rowEl.addEventListener('drop', (e) => {
      rowEl.classList.remove('drop-over');
      e.preventDefault();
      e.stopPropagation();
      let keys = [];
      const rawList = e.dataTransfer.getData('text/movieview-keys');
      if (rawList) { try { keys = JSON.parse(rawList); } catch (_) {} }
      if (!Array.isArray(keys) || !keys.length) {
        const single = e.dataTransfer.getData('text/movieview-key');
        if (single) keys = [single];
      }
      const targets = keys.map((k) => all.find((x) => x.key === k) || Store.items[k]).filter((x) => x && x.path);
      if (targets.length) moveItemsToDir(targets, destDir, destLabel);
    });
  };

  const collapsed = (Store.prefs.collapsed && typeof Store.prefs.collapsed === 'object')
    ? Store.prefs.collapsed
    : (Store.prefs.collapsed = {});
  const toggleCol = (ck) => {
    if (collapsed[ck]) delete collapsed[ck];
    else collapsed[ck] = true;
    savePref('collapsed', { ...collapsed });
    renderShelf();
  };

  if (!Store.prefs.roots.length) {
    const hint = document.createElement('div');
    hint.style.cssText = 'padding:4px 8px 8px;font-size:11px;color:var(--fg-faint);line-height:1.5';
    hint.textContent = '「＋」から動画やMP3のフォルダを登録できます。';
    body.appendChild(hint);
  } else {
    for (const root of Store.prefs.roots) {
      const inRoot = Library.entries.filter((e) => e.root === root);
      // Build hierarchical subfolder tree
      const rootNode = { name: baseName(root) || root, dir: '', count: inRoot.length, kids: new Map() };
      for (const e of inRoot) {
        if (!e.dir) continue;
        let cur = rootNode;
        let acc = '';
        for (const part of e.dir.split('/')) {
          acc = acc ? `${acc}/${part}` : part;
          if (!cur.kids.has(part)) cur.kids.set(part, { name: part, dir: acc, count: 0, kids: new Map() });
          cur = cur.kids.get(part);
          cur.count++;
        }
      }

      const walkPc = (node, depth) => {
        const ck = `pc:${root}\u0001${node.dir}`;
        const kids = Array.from(node.kids.values()).sort((a, b) => a.name.localeCompare(b.name, 'ja', { numeric: true }));
        const hasKids = kids.length > 0;
        const isCol = hasKids && !!collapsed[ck];
        const isRoot = depth === 0;

        const row = document.createElement('div');
        row.className = 'tree-row' + (ShelfUI.mode === 'root' && ShelfUI.root === root && ShelfUI.subDir === node.dir ? ' active' : '');
        row.style.paddingLeft = `${6 + depth * 12}px`;
        row.title = isRoot ? root : joinDirPath(root, node.dir);
        row.innerHTML = `
          <span class="tree-car ${hasKids ? 'has' : ''}">${hasKids ? (isCol ? '▸' : '▾') : ''}</span>
          <span>${isRoot ? '📁' : '📂'}</span>
          <span class="tree-row-name">${esc(node.name)}</span>
          <span class="tree-row-cnt">${node.count}</span>
          ${isRoot ? '<span class="tree-row-acts"><button title="一覧から外す">✕</button></span>' : ''}
        `;
        row.onclick = () => { ShelfUI.mode = 'root'; ShelfUI.root = root; ShelfUI.subDir = node.dir; ShelfUI.folderId = ''; renderShelf(); };
        if (hasKids) {
          row.querySelector('.tree-car').onclick = (e) => { e.stopPropagation(); toggleCol(ck); };
        }
        if (isRoot) {
          row.querySelector('.tree-row-acts button').onclick = (e) => {
            e.stopPropagation();
            Store.prefs.roots = Store.prefs.roots.filter((r) => r !== root);
            savePref('roots', Store.prefs.roots);
            Library.entries = Library.entries.filter((x) => x.root !== root);
            if (ShelfUI.mode === 'root' && ShelfUI.root === root) { ShelfUI.mode = 'all'; ShelfUI.root = ''; ShelfUI.subDir = ''; }
            renderShelf();
          };
        }
        wirePcDrop(row, joinDirPath(root, node.dir), isRoot ? (baseName(root) || root) : `${baseName(root)}/${node.dir}`);
        body.appendChild(row);
        if (!isCol) {
          for (const k of kids) walkPc(k, depth + 1);
        }
      };
      walkPc(rootNode, 0);
    }
  }

  // ---- Section B: Smart Folders ----
  const sfSec = document.createElement('div');
  sfSec.className = 'tree-sec';
  sfSec.innerHTML = `<span>仮想フォルダ</span><button class="tree-sec-add" title="仮想フォルダを作成">＋</button>`;
  sfSec.querySelector('button').onclick = () => promptNewFolder(null, () => renderShelf());
  body.appendChild(sfSec);

  const unfRow = document.createElement('div');
  unfRow.className = 'tree-row' + (ShelfUI.mode === 'unfiled' ? ' active' : '');
  unfRow.innerHTML = `<span class="tree-car"></span><span>📥</span><span class="tree-row-name">未分類</span><span class="tree-row-cnt">${unfiledCnt}</span>`;
  unfRow.onclick = () => { ShelfUI.mode = 'unfiled'; ShelfUI.root = ''; ShelfUI.subDir = ''; ShelfUI.folderId = ''; renderShelf(); };
  body.appendChild(unfRow);

  if (!Store.folders.length) {
    const hint = document.createElement('div');
    hint.style.cssText = 'padding:4px 8px 8px;font-size:11px;color:var(--fg-faint);line-height:1.5';
    hint.textContent = '★5 / SF / 格闘技など「＋」で作成し、カードをドラッグして分類できます。';
    body.appendChild(hint);
  } else {
    const walkSf = (parentId, depth) => {
      const kids = Store.folders
        .filter((f) => (f.parentId || null) === parentId)
        .sort((a, b) => a.name.localeCompare(b.name, 'ja', { numeric: true }));
      for (const folder of kids) {
        const subKids = Store.folders.filter((f) => (f.parentId || null) === folder.id);
        const hasKids = subKids.length > 0;
        const ck = `sf:${folder.id}`;
        const isCol = hasKids && !!collapsed[ck];

        const ids = descendantFolderIds(folder.id);
        const cnt = all.filter((x) => Array.isArray(x.folders) && x.folders.some((fid) => ids.has(fid))).length;
        const row = document.createElement('div');
        row.className = 'tree-row' + (ShelfUI.mode === 'smart' && ShelfUI.folderId === folder.id ? ' active' : '');
        row.style.paddingLeft = `${6 + depth * 12}px`;
        row.innerHTML = `
          <span class="tree-car ${hasKids ? 'has' : ''}">${hasKids ? (isCol ? '▸' : '▾') : ''}</span>
          <span>🏷️</span>
          <span class="tree-row-name">${esc(folder.name)}</span>
          <span class="tree-row-cnt">${cnt}</span>
          <span class="tree-row-acts">
            <button data-act="sub" title="サブフォルダを作成">＋</button>
            <button data-act="ren" title="名前変更">✎</button>
            <button data-act="del" title="削除">✕</button>
          </span>
        `;
        row.onclick = () => { ShelfUI.mode = 'smart'; ShelfUI.folderId = folder.id; ShelfUI.root = ''; ShelfUI.subDir = ''; renderShelf(); };
        if (hasKids) {
          row.querySelector('.tree-car').onclick = (e) => { e.stopPropagation(); toggleCol(ck); };
        }

        // Drag & drop cards (single or multi-select) onto smart folder
        row.addEventListener('dragover', (e) => {
          if (e.dataTransfer.types.includes('text/movieview-keys') || e.dataTransfer.types.includes('text/movieview-key')) {
            e.preventDefault();
            row.classList.add('drop-over');
          }
        });
        row.addEventListener('dragleave', () => row.classList.remove('drop-over'));
        row.addEventListener('drop', (e) => {
          row.classList.remove('drop-over');
          let keys = [];
          const rawList = e.dataTransfer.getData('text/movieview-keys');
          if (rawList) {
            try { keys = JSON.parse(rawList); } catch (_) {}
          }
          if (!Array.isArray(keys) || !keys.length) {
            const single = e.dataTransfer.getData('text/movieview-key');
            if (single) keys = [single];
          }
          let added = 0;
          for (const key of keys) {
            const target = Store.items[key] || all.find((x) => x.key === key);
            if (target) {
              setItemFolder(target, folder.id, true);
              added++;
            }
          }
          if (added > 0) {
            toast(added > 1 ? `「${folder.name}」に ${added} 件を追加しました` : `「${folder.name}」に追加しました`);
            renderShelf();
          }
        });

        row.querySelectorAll('.tree-row-acts button').forEach((btn) => {
          btn.onclick = (e) => {
            e.stopPropagation();
            const act = btn.dataset.act;
            if (act === 'sub') {
              promptNewFolder(folder.id, () => renderShelf());
            } else if (act === 'ren') {
              openModal('フォルダ名を変更', `
                <input class="inp" id="renFolderInp" value="${esc(folder.name)}" style="width:100%">
              `, [
                { label: 'キャンセル', cls: 'ghost' },
                {
                  label: '変更',
                  cls: 'pri',
                  onClick: () => {
                    renameSmartFolder(folder.id, $('renFolderInp').value);
                    renderShelf();
                  },
                },
              ]);
            } else if (act === 'del') {
              openModal('仮想フォルダを削除', `
                <div>「${esc(folder.name)}」を削除しますか？<br><span style="color:var(--fg-dim);font-size:12px">※ 動画・音声ファイル自体は削除されません。</span></div>
              `, [
                { label: 'キャンセル', cls: 'ghost' },
                {
                  label: '削除',
                  cls: 'danger',
                  onClick: () => {
                    deleteSmartFolder(folder.id);
                    if (ShelfUI.mode === 'smart' && ShelfUI.folderId === folder.id) {
                      ShelfUI.mode = 'all';
                      ShelfUI.folderId = '';
                    }
                    renderShelf();
                  },
                },
              ]);
            }
          };
        });

        body.appendChild(row);
        if (!isCol) walkSf(folder.id, depth + 1);
      }
    };
    walkSf(null, 0);
  }
}

function renderShelf() {
  renderShelfTree();
  const items = getShelfItems();
  $('shelfCount').textContent = `${items.length} 件`;
  const grid = $('shelfGrid');
  grid.style.setProperty('--card-w', `${Store.prefs.cardSize || 224}px`);
  grid.innerHTML = '';

  let label = '動画棚';
  if (ShelfUI.mode === 'pinned') label = 'ピン留め';
  else if (ShelfUI.mode === 'unfiled') label = '未分類';
  else if (ShelfUI.mode === 'smart') {
    const f = Store.folders.find((x) => x.id === ShelfUI.folderId);
    if (f) label = f.name;
  } else if (ShelfUI.mode === 'root') {
    label = ShelfUI.subDir ? ShelfUI.subDir.split('/').pop() : baseName(ShelfUI.root);
  }

  const buildQ = (it) => ({
    label,
    items,
    index: Math.max(0, items.findIndex((x) => x.key === it.key)),
  });

  const updateShelfSelectionUI = () => {
    grid.querySelectorAll('.card').forEach((c) => c.classList.toggle('selected', ShelfUI.selectedKeys.has(c.dataset.key)));
    const selList = items.filter((x) => ShelfUI.selectedKeys.has(x.key));
    if (selList.length > 1) {
      renderMultiDetailPane('shelfDetailBody', selList, () => renderShelf());
    } else {
      renderDetailPane('shelfDetailBody', selList[0] || null, () => renderShelf(), buildQ);
    }
  };

  if (!items.length) {
    grid.innerHTML = `
      <div class="empty-state" style="grid-column:1/-1">
        <div class="big">📂</div>
        <div>表示できる動画・音声がありません</div>
        <div style="font-size:12px;color:var(--fg-faint)">「＋ フォルダを追加」または「ファイルを開く」で追加してください</div>
      </div>`;
  } else {
    const ordered = [];
    const appendCard = (it, parentGrid = grid) => {
      const idx = ordered.length;
      ordered.push(it);
      const card = buildMediaCard(it, {
        selected: ShelfUI.selectedKeys.has(it.key),
        draggable: true,
        onSelect: (_item, e) => {
          if (e && e.shiftKey && ShelfUI.anchorKey) {
            const aIdx = ordered.findIndex((x) => x.key === ShelfUI.anchorKey);
            if (aIdx >= 0) {
              if (!e.ctrlKey && !e.metaKey) ShelfUI.selectedKeys.clear();
              const lo = Math.min(aIdx, idx);
              const hi = Math.max(aIdx, idx);
              for (let k = lo; k <= hi; k++) ShelfUI.selectedKeys.add(ordered[k].key);
            } else {
              ShelfUI.selectedKeys = new Set([it.key]);
              ShelfUI.anchorKey = it.key;
            }
          } else if (e && (e.ctrlKey || e.metaKey)) {
            if (ShelfUI.selectedKeys.has(it.key)) ShelfUI.selectedKeys.delete(it.key);
            else ShelfUI.selectedKeys.add(it.key);
            ShelfUI.anchorKey = it.key;
          } else {
            ShelfUI.selectedKeys = new Set([it.key]);
            ShelfUI.anchorKey = it.key;
          }
          updateShelfSelectionUI();
        },
        onPlay: () => {
          if (window.playItemWithQueue) window.playItemWithQueue(it, { label, items: ordered, index: idx });
        },
      });
      parentGrid.appendChild(card);
    };

    const useGroups = ShelfUI.sort === 'name' && ShelfUI.mode === 'root';
    if (useGroups) {
      const base = ShelfUI.mode === 'root' ? ShelfUI.subDir : '';
      const grpCol = (Store.prefs.groupCollapsed && typeof Store.prefs.groupCollapsed === 'object')
        ? Store.prefs.groupCollapsed
        : (Store.prefs.groupCollapsed = {});
      const scopeKey = `${ShelfUI.mode === 'root' ? ShelfUI.root : '__all__'}\u0001${base}`;
      const groups = new Map();
      for (const it of items) {
        let g = it.dir || '';
        if (base && g) g = g === base ? '' : g.slice(base.length + 1);
        if (!groups.has(g)) groups.set(g, []);
        groups.get(g).push(it);
      }
      const gKeys = Array.from(groups.keys()).sort((a, b) => a.localeCompare(b, 'ja', { numeric: true }));
      if (gKeys.length > 1) {
        const bar = document.createElement('div');
        bar.className = 'sg-bar';
        bar.innerHTML = `<button class="btn sm" data-sg="close">▸ すべて閉じる</button><button class="btn sm" data-sg="open">▾ すべて開く</button>`;
        bar.querySelector('[data-sg="close"]').onclick = () => {
          for (const g of gKeys) grpCol[`${scopeKey}\u0001${g}`] = true;
          savePref('groupCollapsed', { ...grpCol });
          renderShelf();
        };
        bar.querySelector('[data-sg="open"]').onclick = () => {
          for (const g of gKeys) delete grpCol[`${scopeKey}\u0001${g}`];
          savePref('groupCollapsed', { ...grpCol });
          renderShelf();
        };
        grid.appendChild(bar);
      }
      const normDir = (p) => String(p || '').replace(/[\\/]+$/, '').replace(/\\/g, '/').toLowerCase();
      for (const g of gKeys) {
        const arr = groups.get(g);
        const hasHdr = groups.size > 1 || !!g;
        const gk = `${scopeKey}\u0001${g}`;
        const isCol = hasHdr && !!grpCol[gk];
        const fullSub = base ? (g ? `${base}/${g}` : base) : g;
        const destDir = joinDirPath(ShelfUI.root, fullSub);
        const destLabel = fullSub ? `${baseName(ShelfUI.root)}/${fullSub}` : (baseName(ShelfUI.root) || ShelfUI.root);

        const box = document.createElement('div');
        box.className = 'sgroup-box';

        if (hasHdr) {
          const hdr = document.createElement('div');
          hdr.className = 'sgroup' + (isCol ? ' col' : '');
          hdr.title = (isCol ? 'クリックして開く' : 'クリックして閉じる') + (IS_TAURI ? ' ／ エリア内にファイルをドロップして移動' : '');
          hdr.innerHTML = `<span class="sg-car">${isCol ? '▸' : '▾'}</span><span>📂</span><span>${esc(g || '（このフォルダの直下）')}</span><span class="sg-cnt">${arr.length}件</span>`;
          hdr.onclick = () => {
            if (grpCol[gk]) delete grpCol[gk];
            else grpCol[gk] = true;
            savePref('groupCollapsed', { ...grpCol });
            renderShelf();
          };
          box.appendChild(hdr);
        }

        if (!isCol) {
          const subGrid = document.createElement('div');
          subGrid.className = 'media-grid';
          for (const it of arr) appendCard(it, subGrid);
          box.appendChild(subGrid);
        }

        if (IS_TAURI) {
          const canMoveHere = () => {
            const keys = window.__mvDragKeys;
            if (!Array.isArray(keys) || !keys.length) return false;
            const allNow = getAllLibraryItems();
            return keys.some((k) => {
              const x = allNow.find((m) => m.key === k) || Store.items[k];
              return x && x.path && normDir(dirOf(x.path)) !== normDir(destDir);
            });
          };
          box.addEventListener('dragover', (e) => {
            if (!canMoveHere()) return;
            e.preventDefault();
            box.classList.add('drop-over');
          });
          box.addEventListener('dragleave', (e) => {
            if (e.relatedTarget && box.contains(e.relatedTarget)) return;
            box.classList.remove('drop-over');
          });
          box.addEventListener('drop', (e) => {
            box.classList.remove('drop-over');
            if (!canMoveHere()) return;
            e.preventDefault();
            e.stopPropagation();
            const keys = window.__mvDragKeys || [];
            const allNow = getAllLibraryItems();
            const targets = keys
              .map((k) => allNow.find((x) => x.key === k) || Store.items[k])
              .filter((x) => x && x.path && normDir(dirOf(x.path)) !== normDir(destDir));
            if (targets.length) moveItemsToDir(targets, destDir, destLabel);
          });
        }

        grid.appendChild(box);
      }
    } else {
      for (const it of items) appendCard(it, grid);
    }
  }

  updateShelfSelectionUI();
}

/* ==================== 3. SETTINGS MODAL ==================== */
function openSettingsModal() {
  const themes = [
    { id: 'theater', label: 'シアター', bg: '#0b0e14', acc: '#38bdf8' },
    { id: 'midnight', label: 'ミッドナイト', bg: '#09090d', acc: '#818cf8' },
    { id: 'light', label: 'ライト', bg: '#f2f5fa', acc: '#0284c7' },
    { id: 'warm', label: 'ウォーム', bg: '#15120f', acc: '#f59e0b' },
  ];
  const themeBtns = themes.map((t) => `
    <button class="theme-opt ${Store.prefs.theme === t.id ? 'on' : ''}" data-th="${t.id}">
      <span class="theme-sw" style="background:linear-gradient(135deg,${t.bg} 55%,${t.acc} 55%)"></span>
      <span>${t.label}</span>
    </button>
  `).join('');

  const upd = AppMeta.latest;
  const updDesc = upd
    ? (upd.hasUpdate ? `新しいバージョン v${upd.version} が公開されています` : `最新バージョンです`)
    : 'GitHub Releases から最新バージョンを確認します';

  openModal('設定', `
    <div class="set-row" style="padding-bottom:10px;border-bottom:1px solid var(--line)">
      <div class="set-row-l">
        <b>MovieView v${esc(AppMeta.version)}</b>
        <span id="setUpdDesc">${esc(updDesc)}</span>
      </div>
      <div style="display:flex;gap:6px">
        <button class="btn sm" id="setCheckUpd">🔄 更新を確認</button>
        <button class="btn sm pri" id="setRunUpd" style="display:${upd && upd.hasUpdate ? 'inline-flex' : 'none'}">⬇ v${esc(upd ? upd.version : '')} に更新</button>
      </div>
    </div>

    <div class="det-sec">
      <div class="det-sec-lbl">UI テーマ</div>
      <div class="theme-grid" id="setThemes">${themeBtns}</div>
    </div>

    <div class="set-row">
      <div class="set-row-l">
        <b>再生終了時の動作</b>
        <span>動画・音声の最後まで来たときのデフォルト動作</span>
      </div>
      <select class="sel" id="setEndMode">
        <option value="next" ${Store.prefs.endMode === 'next' ? 'selected' : ''}>⏭ 次を自動再生</option>
        <option value="stop" ${Store.prefs.endMode === 'stop' ? 'selected' : ''}>⏹ 停止</option>
        <option value="loop" ${Store.prefs.endMode === 'loop' ? 'selected' : ''}>🔁 1本ループ</option>
      </select>
    </div>

    <div class="set-row">
      <div class="set-row-l">
        <b>スキップ秒数（← / → キー）</b>
        <span>早戻し・早送りボタンの移動量</span>
      </div>
      <select class="sel" id="setSkipSec">
        <option value="5" ${Number(Store.prefs.skipSec) === 5 ? 'selected' : ''}>5秒</option>
        <option value="10" ${Number(Store.prefs.skipSec) === 10 ? 'selected' : ''}>10秒</option>
        <option value="15" ${Number(Store.prefs.skipSec) === 15 ? 'selected' : ''}>15秒</option>
      </select>
    </div>

    <div class="set-row">
      <div class="set-row-l">
        <b>ホバープレビュー（ダイジェスト再生）</b>
        <span>動画サムネイルにマウスを乗せると2秒ごとに場面を飛ばして無音再生します</span>
      </div>
      <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;font-size:12.5px">
        <input type="checkbox" id="setHoverPrev" ${Store.prefs.hoverPreview !== false ? 'checked' : ''} style="accent-color:var(--accent)">
        <span>有効</span>
      </label>
    </div>

    <div class="set-row">
      <div class="set-row-l">
        <b>データ管理</b>
        <span>サムネイルキャッシュの削除や視聴履歴のクリア</span>
      </div>
      <div style="display:flex;gap:6px">
        <button class="btn sm" id="setClearThumbs">サムネ再生成</button>
        <button class="btn sm danger" id="setClearHist">履歴をクリア</button>
      </div>
    </div>
  `, [{ label: '閉じる', cls: 'pri' }]);

  $('setCheckUpd').onclick = async () => {
    const btn = $('setCheckUpd');
    btn.disabled = true;
    btn.textContent = '確認中…';
    const info = await checkAppUpdate(false);
    btn.disabled = false;
    btn.textContent = '🔄 更新を確認';
    if (info && $('setUpdDesc')) {
      $('setUpdDesc').textContent = info.hasUpdate ? `新しいバージョン v${info.version} が公開されています` : '最新バージョンです';
      const runBtn = $('setRunUpd');
      if (runBtn) {
        runBtn.style.display = info.hasUpdate ? 'inline-flex' : 'none';
        runBtn.textContent = `⬇ v${info.version} に更新`;
      }
    }
  };
  $('setRunUpd').onclick = () => runAppUpdate();

  $('setThemes').querySelectorAll('.theme-opt').forEach((b) => {
    b.onclick = () => {
      const th = b.dataset.th;
      savePref('theme', th);
      applyTheme(th);
      $('setThemes').querySelectorAll('.theme-opt').forEach((x) => x.classList.toggle('on', x === b));
    };
  });

  $('setEndMode').onchange = (e) => {
    savePref('endMode', e.target.value);
    if (window.syncEndModeBtn) window.syncEndModeBtn();
  };

  $('setSkipSec').onchange = (e) => {
    savePref('skipSec', Number(e.target.value) || 5);
    if (window.syncSkipLabels) window.syncSkipLabels();
  };

  $('setHoverPrev').onchange = (e) => {
    savePref('hoverPreview', !!e.target.checked);
    if (!e.target.checked) stopHoverPreview();
  };

  $('setClearThumbs').onclick = async () => {
    ThumbMem.clear();
    ThumbPending.clear();
    if (IS_TAURI) await tauriInvoke('thumbs_clear').catch(() => {});
    toast('サムネイルキャッシュをクリアしました');
  };

  $('setClearHist').onclick = () => {
    for (const it of Object.values(Store.items)) {
      it.lastPlayed = 0;
      it.pos = 0;
      saveItem(it);
    }
    toast('視聴履歴をクリアしました（ピン留め・メモは保持）');
    if (AppState.view === 'home') renderHome();
  };
}

/* ==================== Wire View Controls ==================== */
function initViews() {
  $('shelfRescan').onclick = async () => {
    toast('再スキャン中...');
    await scanAllRoots();
    renderShelf();
    toast(`更新完了 (${Library.entries.length} 件)`);
  };
  $('shelfSearch').oninput = (e) => { ShelfUI.search = e.target.value.trim(); renderShelf(); };
  $('shelfSort').onchange = (e) => { ShelfUI.sort = e.target.value; renderShelf(); };
  $('shelfChips').querySelectorAll('.chip').forEach((c) => {
    c.onclick = () => {
      ShelfUI.filter = c.dataset.f;
      $('shelfChips').querySelectorAll('.chip').forEach((x) => x.classList.toggle('on', x === c));
      renderShelf();
    };
  });

  const syncCardSize = (val) => {
    const v = Math.max(150, Math.min(340, Number(val) || 224));
    savePref('cardSize', v);
    $('shelfSize').value = v;
    $('shelfGrid').style.setProperty('--card-w', `${v}px`);
  };
  $('shelfSize').value = Store.prefs.cardSize || 224;
  $('shelfSize').oninput = (e) => syncCardSize(e.target.value);

  $('shelfGridWrap').addEventListener('wheel', (e) => {
    if (e.ctrlKey) {
      e.preventDefault();
      syncCardSize((Store.prefs.cardSize || 224) + (e.deltaY < 0 ? 18 : -18));
    }
  }, { passive: false });

  // Shelf keyboard shortcuts: Ctrl+A (select all), Esc (clear selection)
  window.addEventListener('keydown', (e) => {
    if (AppState.view !== 'shelf') return;
    if ($('modalBg').classList.contains('show')) return;
    const tag = (e.target && e.target.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
    if ((e.ctrlKey || e.metaKey) && (e.key === 'a' || e.key === 'A')) {
      e.preventDefault();
      const items = getShelfItems();
      ShelfUI.selectedKeys = new Set(items.map((x) => x.key));
      if (items.length) ShelfUI.anchorKey = items[0].key;
      renderShelf();
    } else if (e.key === 'Escape' && ShelfUI.selectedKeys.size > 0) {
      ShelfUI.selectedKeys.clear();
      ShelfUI.anchorKey = null;
      renderShelf();
    }
  });
}

window.initViews = initViews;
window.renderHome = renderHome;
window.renderShelf = renderShelf;
window.openSettingsModal = openSettingsModal;
