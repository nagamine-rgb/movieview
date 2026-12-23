'use strict';

/* ==================== MovieView Views (views.js) ==================== */
const ShelfUI = {
  root: '__all__', // '__all__' | root path
  subDir: '',      // relative subdir inside root
  filter: 'all',   // 'all' | 'unwatched' | 'watching' | 'done' | 'audio'
  sort: 'name',    // 'name' | 'recent' | 'mtime'
  search: '',
  selectedKey: null,
};

const FavUI = {
  folderId: '__all__', // '__all__' | '__unfiled__' | folder.id
  sort: 'favAt',       // 'favAt' | 'recent' | 'name'
  search: '',
  selectedKey: null,
};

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
      <img data-thumb-key="${esc(it.key)}" alt="" style="display:none">
      <div class="card-ph">
        ${isAudio
          ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg><span>AUDIO</span>'
          : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="2" y="4" width="20" height="16" rx="2"/><path d="m10 9 5 3-5 3z" fill="currentColor" stroke="none"/></svg><span>VIDEO</span>'}
      </div>
      <div class="card-badge-tl">
        <span class="pill-sm ${isAudio ? 'audio' : ''}">${esc((it.ext || it.kind || '').toUpperCase())}</span>
      </div>
      <button class="card-fav ${it.fav ? 'on' : ''}" title="${it.fav ? 'お気に入り解除' : 'お気に入りに追加'}">${it.fav ? '★' : '☆'}</button>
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

  const favBtn = card.querySelector('.card-fav');
  favBtn.onclick = (e) => {
    e.stopPropagation();
    const on = toggleFavorite(it);
    favBtn.classList.toggle('on', on);
    favBtn.textContent = on ? '★' : '☆';
    toast(on ? '★ お気に入りに追加しました' : 'お気に入りを解除しました');
    if (AppState.view === 'home') renderHome();
    if (AppState.view === 'fav') renderFav();
    if (AppState.view === 'shelf' && ShelfUI.selectedKey === it.key) renderDetailPane('shelfDetailBody', it, () => renderShelf());
  };

  card.onclick = () => { if (onSelect) onSelect(it); };
  card.ondblclick = () => { if (onPlay) onPlay(it); };

  if (draggable) {
    card.addEventListener('dragstart', (e) => {
      e.dataTransfer.setData('text/movieview-key', it.key);
      e.dataTransfer.effectAllowed = 'copy';
    });
  }
  return card;
}

/* ---------- Shared Right Detail Panel (Shelf & Fav) ---------- */
function renderDetailPane(containerId, item, onRefresh, queueBuilder) {
  const el = $(containerId);
  if (!el) return;
  if (!item) {
    el.innerHTML = `
      <div class="empty-state" style="padding:32px 12px">
        <div class="big">🎬</div>
        <div>作品をクリックすると<br>詳細・感想メモ・スマートフォルダを<br>ここで編集できます</div>
        <div style="font-size:11.5px;color:var(--fg-faint)">ダブルクリックですぐ再生</div>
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
      <button class="btn ${it.fav ? 'on' : ''}" id="${containerId}_fav">${it.fav ? '★ お気に入り済' : '☆ お気に入り'}</button>
      ${IS_TAURI && it.path ? `<button class="btn icon" id="${containerId}_rev" title="エクスプローラーで開く">📁</button>` : ''}
    </div>
    <div class="det-sec">
      <div class="det-sec-lbl">
        <span>スマートフォルダ（複数選択可）</span>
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
  $(`${containerId}_fav`).onclick = () => {
    const on = toggleFavorite(it);
    toast(on ? '★ お気に入りに追加しました' : 'お気に入りを解除しました');
    if (onRefresh) onRefresh();
  };
  const revBtn = $(`${containerId}_rev`);
  if (revBtn) {
    revBtn.onclick = () => tauriInvoke('reveal_path', { path: it.path }).catch(() => toast('フォルダを開けませんでした'));
  }

  $(`${containerId}_addf`).onclick = () => promptNewFolder(null, (f) => {
    setItemFolder(it, f.id, true);
    if (onRefresh) onRefresh();
  });

  const tagsEl = $(`${containerId}_tags`);
  if (!Store.folders.length) {
    tagsEl.innerHTML = `<div style="font-size:11.5px;color:var(--fg-faint);padding:4px 2px">まだスマートフォルダがありません。「＋ 新規」から作成できます。</div>`;
  } else {
    const ordered = flattenFolders();
    for (const { folder, depth } of ordered) {
      const checked = Array.isArray(it.folders) && it.folders.includes(folder.id);
      const lbl = document.createElement('label');
      lbl.className = 'tag-chk';
      lbl.style.paddingLeft = `${8 + depth * 14}px`;
      lbl.innerHTML = `<input type="checkbox" ${checked ? 'checked' : ''}><span>📁 ${esc(folder.name)}</span>`;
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
  openModal('スマートフォルダを作成', `
    <div class="det-sec">
      <label class="det-sec-lbl">フォルダ名</label>
      <input class="inp" id="newFolderInp" placeholder="例: 英語リスニング / 映画 / 後で観る" autofocus>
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
  const recent = allItems
    .filter((x) => x.lastPlayed > 0)
    .sort((a, b) => b.lastPlayed - a.lastPlayed)
    .slice(0, 8);
  const favs = allItems
    .filter((x) => x.fav)
    .sort((a, b) => (b.favAt || 0) - (a.favAt || 0))
    .slice(0, 8);
  const memos = allItems
    .filter((x) => x.lastMemo && x.lastMemo.text)
    .sort((a, b) => (b.lastMemo.at || 0) - (a.lastMemo.at || 0))
    .slice(0, 9);

  body.innerHTML = '';

  if (!recent.length && !favs.length && !memos.length) {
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

  // Section 1: 続きを観る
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

  // Section 2: ★ お気に入り
  if (favs.length) {
    const sec = document.createElement('section');
    sec.innerHTML = `
      <div class="sec-hdr">
        <h3>★ お気に入り <span class="sec-cnt">最近追加</span></h3>
        <button class="btn ghost sm" id="homeAllFav">すべて見る →</button>
      </div>
      <div class="home-grid"></div>`;
    sec.querySelector('#homeAllFav').onclick = () => switchView('fav');
    const grid = sec.querySelector('.home-grid');
    for (let i = 0; i < favs.length; i++) {
      const it = favs[i];
      const play = () => window.playItemWithQueue && window.playItemWithQueue(it, { label: 'お気に入り', items: favs, index: i });
      grid.appendChild(buildMediaCard(it, { onSelect: play, onPlay: play }));
    }
    body.appendChild(sec);
  }

  // Section 3: 最近のシーンメモ
  if (memos.length) {
    const sec = document.createElement('section');
    sec.innerHTML = `<div class="sec-hdr"><h3>📝 最近のシーンメモ <span class="sec-cnt">クリックでその位置から再生</span></h3></div><div class="memo-strip"></div>`;
    const strip = sec.querySelector('.memo-strip');
    for (const it of memos) {
      const m = it.lastMemo;
      const card = document.createElement('div');
      card.className = 'memo-jump';
      card.innerHTML = `
        <div class="memo-jump-top">
          <span class="clip-range">${fmtTime(m.start)} 〜 ${fmtTime(m.end)}</span>
          <span class="memo-jump-title">${esc(stripExt(it.name))}</span>
        </div>
        <div class="memo-jump-txt">${esc(m.text)}</div>
      `;
      card.onclick = () => {
        if (window.playItemWithQueue) {
          window.playItemWithQueue(it, { label: 'シーンメモ', items: [it], index: 0 }, m.start);
        }
      };
      strip.appendChild(card);
    }
    body.appendChild(sec);
  }
}

/* ==================== 2. SHELF VIEW ==================== */
function getShelfItems() {
  // Merge Library.entries with Store.items (fallback to Store.items if no roots scanned yet)
  let base = Library.entries.length
    ? Library.entries.map((e) => {
        const stored = Store.items[e.key];
        return stored ? { ...e, ...stored, dir: e.dir, root: e.root } : e;
      })
    : Object.values(Store.items);

  if (ShelfUI.root !== '__all__') {
    base = base.filter((e) => e.root === ShelfUI.root);
    if (ShelfUI.subDir) {
      base = base.filter((e) => e.dir === ShelfUI.subDir || (e.dir && e.dir.startsWith(ShelfUI.subDir + '/')));
    }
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

  const allRow = document.createElement('div');
  allRow.className = 'tree-row' + (ShelfUI.root === '__all__' ? ' active' : '');
  allRow.innerHTML = `<span>🎞️</span><span class="tree-row-name">すべての動画・音声</span><span class="tree-row-cnt">${Library.entries.length || Object.keys(Store.items).length}</span>`;
  allRow.onclick = () => { ShelfUI.root = '__all__'; ShelfUI.subDir = ''; renderShelf(); };
  body.appendChild(allRow);

  if (!Store.prefs.roots.length) {
    const hint = document.createElement('div');
    hint.style.cssText = 'padding:12px 8px;font-size:11.5px;color:var(--fg-faint);line-height:1.6';
    hint.textContent = '右上の「＋ フォルダを追加」から動画やMP3が入ったPCフォルダを登録できます。';
    body.appendChild(hint);
    return;
  }

  const sec = document.createElement('div');
  sec.className = 'tree-sec';
  sec.textContent = '登録フォルダ';
  body.appendChild(sec);

  for (const root of Store.prefs.roots) {
    const inRoot = Library.entries.filter((e) => e.root === root);
    const row = document.createElement('div');
    row.className = 'tree-row' + (ShelfUI.root === root && !ShelfUI.subDir ? ' active' : '');
    row.title = root;
    row.innerHTML = `
      <span>📁</span>
      <span class="tree-row-name">${esc(baseName(root) || root)}</span>
      <span class="tree-row-cnt">${inRoot.length}</span>
      <span class="tree-row-acts"><button title="一覧から外す">✕</button></span>
    `;
    row.onclick = () => { ShelfUI.root = root; ShelfUI.subDir = ''; renderShelf(); };
    row.querySelector('.tree-row-acts button').onclick = (e) => {
      e.stopPropagation();
      Store.prefs.roots = Store.prefs.roots.filter((r) => r !== root);
      savePref('roots', Store.prefs.roots);
      Library.entries = Library.entries.filter((x) => x.root !== root);
      if (ShelfUI.root === root) { ShelfUI.root = '__all__'; ShelfUI.subDir = ''; }
      renderShelf();
    };
    body.appendChild(row);

    // Subfolders inside this root
    const dirs = Array.from(new Set(inRoot.map((x) => x.dir).filter(Boolean)))
      .sort((a, b) => a.localeCompare(b, 'ja', { numeric: true }));
    for (const d of dirs) {
      const depth = d.split('/').length;
      const cnt = inRoot.filter((x) => x.dir === d || x.dir.startsWith(d + '/')).length;
      const sub = document.createElement('div');
      sub.className = 'tree-row' + (ShelfUI.root === root && ShelfUI.subDir === d ? ' active' : '');
      sub.style.paddingLeft = `${10 + depth * 12}px`;
      sub.innerHTML = `<span>📂</span><span class="tree-row-name">${esc(d.split('/').pop())}</span><span class="tree-row-cnt">${cnt}</span>`;
      sub.onclick = () => { ShelfUI.root = root; ShelfUI.subDir = d; renderShelf(); };
      body.appendChild(sub);
    }
  }
}

function renderShelf() {
  renderShelfTree();
  const items = getShelfItems();
  $('shelfCount').textContent = `${items.length} 件`;
  const grid = $('shelfGrid');
  grid.style.setProperty('--card-w', `${Store.prefs.cardSize || 224}px`);
  grid.innerHTML = '';

  const label = ShelfUI.root === '__all__'
    ? '動画棚'
    : (ShelfUI.subDir ? ShelfUI.subDir.split('/').pop() : baseName(ShelfUI.root));

  const buildQ = (it) => ({
    label,
    items,
    index: Math.max(0, items.findIndex((x) => x.key === it.key)),
  });

  if (!items.length) {
    grid.innerHTML = `
      <div class="empty-state" style="grid-column:1/-1">
        <div class="big">📂</div>
        <div>表示できる動画・音声がありません</div>
        <div style="font-size:12px;color:var(--fg-faint)">「＋ フォルダを追加」または「ファイルを開く」で追加してください</div>
      </div>`;
  } else {
    for (const it of items) {
      const card = buildMediaCard(it, {
        selected: ShelfUI.selectedKey === it.key,
        onSelect: () => {
          ShelfUI.selectedKey = it.key;
          grid.querySelectorAll('.card').forEach((c) => c.classList.toggle('selected', c.dataset.key === it.key));
          renderDetailPane('shelfDetailBody', it, () => renderShelf(), buildQ);
        },
        onPlay: () => {
          if (window.playItemWithQueue) window.playItemWithQueue(it, buildQ(it));
        },
      });
      grid.appendChild(card);
    }
  }

  const sel = items.find((x) => x.key === ShelfUI.selectedKey) || null;
  renderDetailPane('shelfDetailBody', sel, () => renderShelf(), buildQ);
}

/* ==================== 3. FAVORITES VIEW ==================== */
function getFavItems() {
  let list = Object.values(Store.items).filter((x) => x.fav);
  if (FavUI.folderId === '__unfiled__') {
    list = list.filter((x) => !Array.isArray(x.folders) || x.folders.length === 0);
  } else if (FavUI.folderId !== '__all__') {
    const ids = descendantFolderIds(FavUI.folderId);
    list = list.filter((x) => Array.isArray(x.folders) && x.folders.some((fid) => ids.has(fid)));
  }
  if (FavUI.search) {
    const q = FavUI.search.toLowerCase();
    list = list.filter((x) =>
      (x.name || '').toLowerCase().includes(q) ||
      (x.review || '').toLowerCase().includes(q)
    );
  }
  list.sort((a, b) => {
    if (FavUI.sort === 'recent') return (b.lastPlayed || 0) - (a.lastPlayed || 0);
    if (FavUI.sort === 'name') return (a.name || '').localeCompare(b.name || '', 'ja', { numeric: true });
    return (b.favAt || 0) - (a.favAt || 0);
  });
  return list;
}

function renderFavTree() {
  const body = $('favTreeBody');
  if (!body) return;
  body.innerHTML = '';

  const allFavs = Object.values(Store.items).filter((x) => x.fav);
  const unfiledCnt = allFavs.filter((x) => !Array.isArray(x.folders) || !x.folders.length).length;

  const mkRow = (id, icon, name, cnt, depth = 0, folder = null) => {
    const row = document.createElement('div');
    row.className = 'tree-row' + (FavUI.folderId === id ? ' active' : '');
    row.style.paddingLeft = `${8 + depth * 14}px`;
    row.innerHTML = `
      <span>${icon}</span>
      <span class="tree-row-name">${esc(name)}</span>
      <span class="tree-row-cnt">${cnt}</span>
      ${folder ? `<span class="tree-row-acts">
        <button data-act="sub" title="サブフォルダを作成">＋</button>
        <button data-act="ren" title="名前変更">✎</button>
        <button data-act="del" title="削除">✕</button>
      </span>` : ''}
    `;
    row.onclick = () => { FavUI.folderId = id; renderFav(); };

    if (folder) {
      // Allow drag & drop of cards onto smart folder (multi-tag add)
      row.addEventListener('dragover', (e) => {
        if (e.dataTransfer.types.includes('text/movieview-key')) {
          e.preventDefault();
          row.classList.add('drop-over');
        }
      });
      row.addEventListener('dragleave', () => row.classList.remove('drop-over'));
      row.addEventListener('drop', (e) => {
        row.classList.remove('drop-over');
        const key = e.dataTransfer.getData('text/movieview-key');
        if (key && Store.items[key]) {
          setItemFolder(Store.items[key], folder.id, true);
          toast(`「${folder.name}」に追加しました`);
          renderFav();
        }
      });

      row.querySelectorAll('.tree-row-acts button').forEach((btn) => {
        btn.onclick = (e) => {
          e.stopPropagation();
          const act = btn.dataset.act;
          if (act === 'sub') {
            promptNewFolder(folder.id, () => renderFav());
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
                  renderFav();
                },
              },
            ]);
          } else if (act === 'del') {
            openModal('スマートフォルダを削除', `
              <div>「${esc(folder.name)}」を削除しますか？<br><span style="color:var(--fg-dim);font-size:12px">※ 動画・音声ファイル自体やお気に入り登録は削除されません。</span></div>
            `, [
              { label: 'キャンセル', cls: 'ghost' },
              {
                label: '削除',
                cls: 'danger',
                onClick: () => {
                  deleteSmartFolder(folder.id);
                  if (FavUI.folderId === folder.id) FavUI.folderId = '__all__';
                  renderFav();
                },
              },
            ]);
          }
        };
      });
    }
    return row;
  };

  body.appendChild(mkRow('__all__', '★', 'すべてのお気に入り', allFavs.length));
  body.appendChild(mkRow('__unfiled__', '📥', '未分類', unfiledCnt));

  const sec = document.createElement('div');
  sec.className = 'tree-sec';
  sec.textContent = 'スマートフォルダ（ドラッグで追加）';
  body.appendChild(sec);

  for (const { folder, depth } of flattenFolders()) {
    const ids = descendantFolderIds(folder.id);
    const cnt = allFavs.filter((x) => Array.isArray(x.folders) && x.folders.some((fid) => ids.has(fid))).length;
    body.appendChild(mkRow(folder.id, '📁', folder.name, cnt, depth, folder));
  }
}

function renderFav() {
  renderFavTree();
  const items = getFavItems();
  $('favCount').textContent = `${items.length} 件`;
  const grid = $('favGrid');
  grid.style.setProperty('--card-w', `${Store.prefs.cardSize || 224}px`);
  grid.innerHTML = '';

  let label = 'お気に入り';
  if (FavUI.folderId === '__unfiled__') label = '未分類';
  else if (FavUI.folderId !== '__all__') {
    const f = Store.folders.find((x) => x.id === FavUI.folderId);
    if (f) label = f.name;
  }

  const buildQ = (it) => ({
    label,
    items,
    index: Math.max(0, items.findIndex((x) => x.key === it.key)),
  });

  if (!items.length) {
    grid.innerHTML = `
      <div class="empty-state" style="grid-column:1/-1">
        <div class="big">★</div>
        <div>お気に入り作品がありません</div>
        <div style="font-size:12px;color:var(--fg-faint)">動画棚やプレイヤーで ☆ を押すとお気に入りに登録されます</div>
      </div>`;
  } else {
    for (const it of items) {
      const card = buildMediaCard(it, {
        selected: FavUI.selectedKey === it.key,
        draggable: true,
        onSelect: () => {
          FavUI.selectedKey = it.key;
          grid.querySelectorAll('.card').forEach((c) => c.classList.toggle('selected', c.dataset.key === it.key));
          renderDetailPane('favDetailBody', it, () => renderFav(), buildQ);
        },
        onPlay: () => {
          if (window.playItemWithQueue) window.playItemWithQueue(it, buildQ(it));
        },
      });
      grid.appendChild(card);
    }
  }

  const sel = items.find((x) => x.key === FavUI.selectedKey) || null;
  renderDetailPane('favDetailBody', sel, () => renderFav(), buildQ);
}

/* ==================== 4. SETTINGS MODAL ==================== */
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

  openModal('設定', `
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
        <b>データ管理</b>
        <span>サムネイルキャッシュの削除や視聴履歴のクリア</span>
      </div>
      <div style="display:flex;gap:6px">
        <button class="btn sm" id="setClearThumbs">サムネ再生成</button>
        <button class="btn sm danger" id="setClearHist">履歴をクリア</button>
      </div>
    </div>
  `, [{ label: '閉じる', cls: 'pri' }]);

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
    toast('視聴履歴をクリアしました（お気に入り・メモは保持）');
    if (AppState.view === 'home') renderHome();
  };
}

/* ==================== Wire View Controls ==================== */
function initViews() {
  // Shelf controls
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
    $('favSize').value = v;
    $('shelfGrid').style.setProperty('--card-w', `${v}px`);
    $('favGrid').style.setProperty('--card-w', `${v}px`);
  };
  $('shelfSize').value = Store.prefs.cardSize || 224;
  $('favSize').value = Store.prefs.cardSize || 224;
  $('shelfSize').oninput = (e) => syncCardSize(e.target.value);
  $('favSize').oninput = (e) => syncCardSize(e.target.value);

  for (const wrapId of ['shelfGridWrap', 'favGridWrap']) {
    $(wrapId).addEventListener('wheel', (e) => {
      if (e.ctrlKey) {
        e.preventDefault();
        syncCardSize((Store.prefs.cardSize || 224) + (e.deltaY < 0 ? 18 : -18));
      }
    }, { passive: false });
  }

  // Favorites controls
  $('favNewFolder').onclick = () => promptNewFolder(null, () => renderFav());
  $('favTreeAdd').onclick = () => promptNewFolder(null, () => renderFav());
  $('favSearch').oninput = (e) => { FavUI.search = e.target.value.trim(); renderFav(); };
  $('favSort').onchange = (e) => { FavUI.sort = e.target.value; renderFav(); };
}

window.initViews = initViews;
window.renderHome = renderHome;
window.renderShelf = renderShelf;
window.renderFav = renderFav;
window.openSettingsModal = openSettingsModal;
