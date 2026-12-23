'use strict';

/* ==================== MovieView Player (player.js) ==================== */
const Player = {
  item: null,
  clips: [], // [{ id, time, text, color, at }]
  queue: { label: '', items: [], index: -1 },
  activeClipId: null,
  editingClipId: null,
  selectedColor: 'cyan',
  pendingSeek: null,
  leftOpen: true,
  rightOpen: true,
  lastSavePosAt: 0,
  fsHideTimer: null,
  flashTimer: null,
};

const END_MODES = [
  { id: 'next', label: '⏭ 連続' },
  { id: 'stop', label: '⏹ 停止' },
  { id: 'loop', label: '🔁 ループ' },
];

function flashStage(msg) {
  const el = $('stageFlash');
  if (!el) return;
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(Player.flashTimer);
  Player.flashTimer = setTimeout(() => el.classList.remove('show'), 700);
}

function syncEndModeBtn() {
  const btn = $('btnEndMode');
  if (!btn) return;
  const cur = END_MODES.find((m) => m.id === Store.prefs.endMode) || END_MODES[0];
  btn.textContent = cur.label;
  btn.classList.toggle('on', cur.id !== 'stop');
}

function syncSkipLabels() {
  const s = Number(Store.prefs.skipSec) || 5;
  if ($('btnBack5')) $('btnBack5').textContent = `-${s}s`;
  if ($('btnFwd5')) $('btnFwd5').textContent = `+${s}s`;
}

function syncQueueUI() {
  const pill = $('pQueuePill');
  const prevBtn = $('btnPrev');
  const nextBtn = $('btnNext');
  const q = Player.queue;
  if (q && q.items && q.items.length > 1 && q.index >= 0) {
    // Only show topbar queue pill when left playlist panel is collapsed (avoid duplication)
    pill.style.display = Player.leftOpen ? 'none' : 'inline-flex';
    pill.innerHTML = `${esc(q.label || 'リスト')} <b>${q.index + 1} / ${q.items.length}</b>`;
    prevBtn.disabled = q.index <= 0;
    nextBtn.disabled = q.index >= q.items.length - 1;
  } else {
    pill.style.display = 'none';
    prevBtn.disabled = true;
    nextBtn.disabled = true;
  }
  renderPlaylist();
}

function renderPlaylist() {
  const listEl = $('plList');
  const titleEl = $('plHeaderTitle');
  const cntEl = $('plCount');
  if (!listEl) return;
  const q = Player.queue;
  const items = (q && Array.isArray(q.items)) ? q.items : [];
  titleEl.textContent = (q && q.label) || '再生リスト';
  cntEl.textContent = items.length ? `${Math.max(0, q.index) + 1} / ${items.length}` : '0';

  const filter = ($('plFilter') && $('plFilter').value || '').trim().toLowerCase();
  listEl.innerHTML = '';

  if (!items.length) {
    listEl.innerHTML = `<div class="empty-state" style="padding:24px 10px;font-size:12px">再生リストが空です</div>`;
    return;
  }

  let activeRow = null;
  for (let i = 0; i < items.length; i++) {
    const raw = items[i];
    const it = Store.items[raw.key] || raw;
    const name = stripExt(it.name || '');
    if (filter && !name.toLowerCase().includes(filter)) continue;

    const isCur = i === q.index;
    const row = document.createElement('div');
    row.className = 'pl-item' + (isCur ? ' active' : '');
    row.title = it.name;
    row.innerHTML = `
      <span class="pl-num">${isCur ? '▶' : (i + 1)}</span>
      <span class="pl-name">${esc(name)}</span>
      <span class="pl-meta">
        ${it.clipCount > 0 ? `<span class="pl-memo-b">📝${it.clipCount}</span>` : ''}
        ${it.duration > 0 ? `<span>${fmtTime(it.duration)}</span>` : ''}
      </span>
    `;
    row.onclick = () => {
      if (i === q.index) return;
      playItemWithQueue(items[i], { label: q.label, items, index: i }, 0);
    };
    listEl.appendChild(row);
    if (isCur) activeRow = row;
  }

  if (activeRow) {
    activeRow.scrollIntoView({ block: 'nearest' });
  }
}

function syncPinBtn() {
  const btn = $('pPinBtn');
  if (!btn || !Player.item) return;
  const on = !!Player.item.pinned;
  btn.textContent = on ? '📌 ピン留め済' : '📌 ピン留め';
  btn.classList.toggle('on', on);
}

function renderPlayerReviewTab() {
  const it = Player.item;
  const ta = $('playerReviewTa');
  const tagsEl = $('playerFolderTags');
  if (!it) {
    ta.value = '';
    tagsEl.innerHTML = '';
    return;
  }
  ta.value = it.review || '';
  tagsEl.innerHTML = '';
  if (!Store.folders.length) {
    tagsEl.innerHTML = `<div style="font-size:11.5px;color:var(--fg-faint)">動画棚の左ツリーでスマートフォルダを作成するとここで分類できます。</div>`;
    return;
  }
  for (const { folder, depth } of flattenFolders()) {
    const checked = Array.isArray(it.folders) && it.folders.includes(folder.id);
    const lbl = document.createElement('label');
    lbl.className = 'tag-chk';
    lbl.style.paddingLeft = `${8 + depth * 14}px`;
    lbl.innerHTML = `<input type="checkbox" ${checked ? 'checked' : ''}><span>🏷️ ${esc(folder.name)}</span>`;
    lbl.querySelector('input').onchange = (e) => {
      setItemFolder(it, folder.id, e.target.checked);
    };
    tagsEl.appendChild(lbl);
  }
}

/* ---------- Play Item ---------- */
async function playItemWithQueue(item, queue, seekTo = null) {
  if (!item) return;
  const it = ensureItem(item);
  Player.item = it;
  Player.activeClipId = null;
  Player.editingClipId = null;
  cancelClipEdit();

  if (queue && Array.isArray(queue.items) && queue.items.length) {
    const idx = typeof queue.index === 'number' && queue.index >= 0
      ? queue.index
      : Math.max(0, queue.items.findIndex((x) => x.key === it.key));
    Player.queue = { label: queue.label || '', items: queue.items, index: idx };
  } else {
    Player.queue = { label: '', items: [it], index: 0 };
  }

  switchView('player');
  $('stageEmpty').classList.add('hidden');
  $('navPlayer').classList.add('playing-dot');
  $('pTitle').textContent = stripExt(it.name);
  $('pTitle').title = it.path || it.name;
  $('pRevealBtn').style.display = IS_TAURI && it.path ? '' : 'none';
  syncQueueUI();
  syncPinBtn();
  renderPlayerReviewTab();

  // Audio vs Video stage
  const video = $('videoEl');
  const isAudio = it.kind === 'audio';
  video.classList.toggle('hidden', isAudio);
  $('audioStage').classList.toggle('show', isAudio);
  if (isAudio) {
    $('audioTitle').textContent = stripExt(it.name);
    $('audioSub').textContent = `${(it.ext || 'AUDIO').toUpperCase()}${it.size ? ' ・ ' + fmtSize(it.size) : ''}`;
    renderAudioArt(it);
  }

  // Resume position or explicit jump timestamp
  if (typeof seekTo === 'number' && Number.isFinite(seekTo)) {
    Player.pendingSeek = Math.max(0, seekTo);
  } else if (it.pos > 3 && (!it.duration || it.pos < it.duration - 8)) {
    Player.pendingSeek = it.pos;
  } else {
    Player.pendingSeek = 0;
  }

  it.lastPlayed = Date.now();
  saveItem(it);

  // Load timestamp memos (migrate legacy {start,end} -> {time})
  const rawClips = await loadClips(it.key);
  Player.clips = rawClips
    .map((c) => ({
      id: c.id || ('m_' + Math.random().toString(36).slice(2, 8)),
      time: Number.isFinite(c.time) ? c.time : (Number.isFinite(c.start) ? c.start : 0),
      text: c.text || '',
      color: c.color || 'cyan',
      at: c.at || Date.now(),
    }))
    .sort((a, b) => a.time - b.time);
  renderClipsAndPins();

  // Start playback
  const url = mediaUrl(it.path);
  video.src = url;
  video.playbackRate = Number(Store.prefs.rate) || 1;
  video.volume = Number(Store.prefs.vol) ?? 1;
  $('selRate').value = String(video.playbackRate);
  $('volRange').value = String(video.volume);
  video.load();
  video.play().catch(() => {});
}

async function renderAudioArt(it) {
  const art = $('audioArt');
  art.innerHTML = `<span class="audio-art-ph">🎵</span>`;
  let url = ThumbMem.get(it.key);
  if (url === undefined && IS_TAURI && it.path) {
    try {
      url = (await tauriInvoke('extract_cover', { path: it.path })) || '';
      ThumbMem.set(it.key, url);
    } catch (_) {
      url = '';
    }
  }
  if (url && Player.item && Player.item.key === it.key) {
    art.innerHTML = `<img src="${esc(url)}" alt="">`;
  }
}

function playQueueOffset(delta) {
  const q = Player.queue;
  if (!q || !q.items || !q.items.length) return false;
  const nextIdx = q.index + delta;
  if (nextIdx < 0 || nextIdx >= q.items.length) return false;
  playItemWithQueue(q.items[nextIdx], { label: q.label, items: q.items, index: nextIdx }, 0);
  return true;
}

/* ---------- Timeline & Timestamp Memos (Single Point) ---------- */
function renderClipsAndPins() {
  const list = $('clipList');
  const pins = $('tlPins');
  const dur = getDuration();
  $('clipTabCnt').textContent = Player.clips.length ? `(${Player.clips.length})` : '';

  list.innerHTML = '';
  if (!Player.clips.length) {
    list.innerHTML = `
      <div class="empty-state" style="padding:28px 10px">
        <div style="font-size:26px;opacity:.5">⏱️</div>
        <div>まだタイムスタンプメモがありません</div>
        <div style="font-size:11.5px;color:var(--fg-faint)">下の欄をクリック（または <b>N</b> キー）すると<br>自動で現在時刻が入り、すぐメモを残せます</div>
      </div>`;
  } else {
    for (const c of Player.clips) {
      const col = CLIP_COLORS[c.color] || CLIP_COLORS.cyan;
      const card = document.createElement('div');
      card.className = 'clip-card' + (Player.activeClipId === c.id ? ' active' : '');
      card.dataset.cid = c.id;
      card.style.borderLeftColor = col;
      card.innerHTML = `
        <div class="clip-top">
          <span class="clip-range">${fmtTime(c.time)}</span>
          <span class="clip-acts">
            <button data-act="edit" title="編集">✎</button>
            <button data-act="del" title="削除">✕</button>
          </span>
        </div>
        <div class="clip-text">${esc(c.text)}</div>
      `;
      card.onclick = () => {
        seekToSec(c.time);
        const v = $('videoEl');
        if (v.paused) v.play().catch(() => {});
      };
      card.querySelector('[data-act="edit"]').onclick = (e) => {
        e.stopPropagation();
        startClipEdit(c);
      };
      card.querySelector('[data-act="del"]').onclick = async (e) => {
        e.stopPropagation();
        if (!Player.item) return;
        Player.clips = Player.clips.filter((x) => x.id !== c.id);
        if (Player.editingClipId === c.id) cancelClipEdit();
        Player.clips = await saveClips(Player.item.key, Player.clips);
        renderClipsAndPins();
        renderPlaylist();
        toast('メモを削除しました');
      };
      list.appendChild(card);
    }
  }

  // Render timeline pin markers
  pins.innerHTML = '';
  if (dur > 0) {
    for (const c of Player.clips) {
      const left = Math.max(0, Math.min(100, (c.time / dur) * 100));
      const p = document.createElement('div');
      p.className = 'tl-pin' + (Player.activeClipId === c.id ? ' active' : '');
      p.dataset.cid = c.id;
      p.style.left = `${left}%`;
      p.style.background = CLIP_COLORS[c.color] || CLIP_COLORS.cyan;
      p.title = `${fmtTime(c.time)} ${c.text}`;
      p.onclick = (e) => {
        e.stopPropagation();
        seekToSec(c.time);
      };
      pins.appendChild(p);
    }
  }
}

function startClipEdit(c) {
  Player.editingClipId = c.id;
  $('memoTime').value = fmtTime(c.time);
  $('clipText').value = c.text || '';
  setSelectedColor(c.color || 'cyan');
  $('clipEditBadge').style.display = 'inline';
  $('btnCancelEdit').style.display = 'inline-flex';
  $('btnSaveClip').textContent = '✓ 更新する';
  $('clipText').focus();
}

function cancelClipEdit() {
  Player.editingClipId = null;
  $('clipEditBadge').style.display = 'none';
  $('btnCancelEdit').style.display = 'none';
  $('btnSaveClip').textContent = '＋ メモを追加';
  $('clipText').value = '';
}

function setSelectedColor(c) {
  Player.selectedColor = CLIP_COLORS[c] ? c : 'cyan';
  $('colorDots').querySelectorAll('.cdot').forEach((d) => {
    d.classList.toggle('on', d.dataset.c === Player.selectedColor);
  });
}

function captureNowToComposer(focusInput = false) {
  const t = Math.floor(($('videoEl').currentTime) || 0);
  $('memoTime').value = fmtTime(t);
  if (focusInput) {
    if (!Player.rightOpen) $('pToggleRight').click();
    $('tabClips').click();
    $('clipText').focus();
  }
}

async function saveComposerClip() {
  if (!Player.item) {
    toast('先に動画または音声を開いてください');
    return;
  }
  const text = $('clipText').value.trim();
  if (!text) {
    $('clipText').focus();
    toast('メモ内容を入力してください');
    return;
  }
  const dur = getDuration();
  let t = parseTime($('memoTime').value);
  const cur = $('videoEl').currentTime || 0;
  if (!Number.isFinite(t)) t = Math.floor(cur);
  if (dur > 0) t = Math.max(0, Math.min(dur, t));

  if (Player.editingClipId) {
    const idx = Player.clips.findIndex((x) => x.id === Player.editingClipId);
    if (idx >= 0) {
      Player.clips[idx] = { ...Player.clips[idx], time: t, text, color: Player.selectedColor, at: Date.now() };
    }
    cancelClipEdit();
    toast('メモを更新しました');
  } else {
    Player.clips.push({
      id: 'm_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6),
      time: t,
      text,
      color: Player.selectedColor,
      at: Date.now(),
    });
    $('clipText').value = '';
    toast(`${fmtTime(t)} にメモを追加しました`);
  }

  Player.clips = await saveClips(Player.item.key, Player.clips);
  renderClipsAndPins();
  renderPlaylist();
  syncLiveClip(cur);
}

/* ---------- Playback Helpers ---------- */
function getDuration() {
  const v = $('videoEl');
  if (v && Number.isFinite(v.duration) && v.duration > 0) return v.duration;
  return (Player.item && Player.item.duration) || 0;
}

function seekToSec(sec) {
  const v = $('videoEl');
  const dur = getDuration();
  if (!v || !Number.isFinite(sec)) return;
  const clamped = Math.max(0, dur > 0 ? Math.min(dur, sec) : sec);
  try { v.currentTime = clamped; } catch (_) {}
  updateTimelineUI();
}

function togglePlay() {
  const v = $('videoEl');
  if (!Player.item || !v.src) return;
  if (v.paused) {
    v.play().catch(() => {});
    flashStage('▶ 再生');
  } else {
    v.pause();
    flashStage('⏸ 一時停止');
  }
}

function updateTimelineUI() {
  const v = $('videoEl');
  const cur = v.currentTime || 0;
  const dur = getDuration();
  $('tCur').textContent = fmtTime(cur);
  $('tDur').textContent = fmtTime(dur);
  const pct = dur > 0 ? Math.max(0, Math.min(100, (cur / dur) * 100)) : 0;
  $('tlProg').style.width = `${pct}%`;
  $('tlThumb').style.left = `${pct}%`;
  if (dur > 0 && v.buffered && v.buffered.length) {
    const bEnd = v.buffered.end(v.buffered.length - 1);
    $('tlBuf').style.width = `${Math.min(100, (bEnd / dur) * 100)}%`;
  }
}

function syncLiveClip(cur) {
  // Show timestamp memo for 5 seconds after passing its timestamp
  let hit = null;
  for (let i = Player.clips.length - 1; i >= 0; i--) {
    const c = Player.clips[i];
    if (cur >= c.time && cur <= c.time + 5) {
      hit = c;
      break;
    }
  }
  const nextId = hit ? hit.id : null;
  const sub = $('liveSub');
  if (hit) {
    sub.innerHTML = `<span class="live-sub-time">${fmtTime(hit.time)}</span>${esc(hit.text)}`;
    sub.classList.add('show');
  } else {
    sub.classList.remove('show');
  }

  if (nextId !== Player.activeClipId) {
    Player.activeClipId = nextId;
    $('clipList').querySelectorAll('.clip-card').forEach((el) => {
      const on = el.dataset.cid === nextId;
      el.classList.toggle('active', on);
      if (on && AppState.view === 'player') {
        el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      }
    });
    $('tlPins').querySelectorAll('.tl-pin').forEach((el) => {
      el.classList.toggle('active', el.dataset.cid === nextId);
    });
  }
}

function toggleFullscreen() {
  if (!document.fullscreenElement) {
    document.documentElement.requestFullscreen().catch(() => {});
  } else {
    document.exitFullscreen().catch(() => {});
  }
}

/* ---------- Init Player ---------- */
function initPlayer() {
  const video = $('videoEl');
  syncEndModeBtn();
  syncSkipLabels();

  video.addEventListener('loadedmetadata', () => {
    const dur = Number.isFinite(video.duration) ? video.duration : 0;
    if (Player.item && dur > 0) {
      Player.item.duration = dur;
      saveItem(Player.item);
    }
    if (Player.pendingSeek !== null) {
      const s = Player.pendingSeek;
      Player.pendingSeek = null;
      if (s > 0 && (!dur || s < dur - 2)) {
        try { video.currentTime = s; } catch (_) {}
      }
    }
    renderClipsAndPins();
    renderPlaylist();
    updateTimelineUI();
  });

  video.addEventListener('play', () => {
    $('btnPlay').textContent = '⏸';
  });
  video.addEventListener('pause', () => {
    $('btnPlay').textContent = '▶';
    if (Player.item) {
      Player.item.pos = video.currentTime || 0;
      saveItem(Player.item);
    }
  });

  video.addEventListener('timeupdate', () => {
    const cur = video.currentTime || 0;
    updateTimelineUI();
    syncLiveClip(cur);

    const now = Date.now();
    if (Player.item && now - Player.lastSavePosAt > 4000) {
      Player.lastSavePosAt = now;
      Player.item.pos = cur;
      saveItem(Player.item);
    }
  });

  video.addEventListener('ended', () => {
    if (Player.item) {
      Player.item.pos = getDuration();
      saveItem(Player.item);
    }
    const mode = Store.prefs.endMode || 'next';
    if (mode === 'loop') {
      video.currentTime = 0;
      video.play().catch(() => {});
    } else if (mode === 'next') {
      if (!playQueueOffset(1)) {
        toast('リストの最後まで再生しました');
      }
    }
  });

  video.addEventListener('error', () => {
    if (Player.item) {
      toast('このファイル形式は再生できませんでした');
    }
  });

  video.addEventListener('click', togglePlay);
  video.addEventListener('dblclick', toggleFullscreen);

  // Playlist filter
  $('plFilter').oninput = renderPlaylist;

  // Topbar buttons
  $('pToggleLeft').onclick = () => {
    Player.leftOpen = !Player.leftOpen;
    $('playerLeft').classList.toggle('collapsed', !Player.leftOpen);
    $('playerLeftResize').style.display = Player.leftOpen ? '' : 'none';
    $('pToggleLeft').classList.toggle('on', Player.leftOpen);
    syncQueueUI();
  };
  $('pPinBtn').onclick = () => {
    if (!Player.item) return;
    const on = togglePin(Player.item);
    syncPinBtn();
    toast(on ? '📌 ホームにピン留めしました' : 'ピン留めを解除しました');
  };
  $('pRevealBtn').onclick = () => {
    if (Player.item && Player.item.path && IS_TAURI) {
      tauriInvoke('reveal_path', { path: Player.item.path }).catch(() => toast('フォルダを開けませんでした'));
    }
  };
  $('pToggleRight').onclick = () => {
    Player.rightOpen = !Player.rightOpen;
    $('playerRight').classList.toggle('collapsed', !Player.rightOpen);
    $('playerResize').style.display = Player.rightOpen ? '' : 'none';
    $('pToggleRight').classList.toggle('on', Player.rightOpen);
  };

  // Playback controls
  $('btnPlay').onclick = togglePlay;
  $('btnStop').onclick = () => {
    if (!Player.item) return;
    video.pause();
    try { video.currentTime = 0; } catch (_) {}
    Player.item.pos = 0;
    saveItem(Player.item);
    updateTimelineUI();
    syncLiveClip(0);
    flashStage('⏹ 停止');
  };
  $('btnPrev').onclick = () => playQueueOffset(-1);
  $('btnNext').onclick = () => playQueueOffset(1);
  $('btnBack5').onclick = () => {
    const s = Number(Store.prefs.skipSec) || 5;
    seekToSec((video.currentTime || 0) - s);
    flashStage(`-${s}秒`);
  };
  $('btnFwd5').onclick = () => {
    const s = Number(Store.prefs.skipSec) || 5;
    seekToSec((video.currentTime || 0) + s);
    flashStage(`+${s}秒`);
  };
  $('btnQuickMemo').onclick = () => captureNowToComposer(true);

  $('btnEndMode').onclick = () => {
    const idx = END_MODES.findIndex((m) => m.id === Store.prefs.endMode);
    const next = END_MODES[(idx + 1) % END_MODES.length];
    savePref('endMode', next.id);
    syncEndModeBtn();
    toast(`再生終了時: ${next.label}`);
  };

  $('selRate').onchange = (e) => {
    const r = Number(e.target.value) || 1;
    video.playbackRate = r;
    savePref('rate', r);
    flashStage(`${r}x`);
  };

  $('volRange').oninput = (e) => {
    const v = Number(e.target.value);
    video.volume = v;
    video.muted = v === 0;
    $('btnMute').textContent = video.muted ? '🔇' : '🔊';
    savePref('vol', v);
  };
  $('btnMute').onclick = () => {
    video.muted = !video.muted;
    $('btnMute').textContent = video.muted ? '🔇' : '🔊';
  };
  $('btnFs').onclick = toggleFullscreen;

  // Custom timeline scrubbing & hover tooltip
  const tlWrap = $('tlWrap');
  const tlTrack = $('tlTrack');
  const tlTip = $('tlTip');
  let scrubbing = false;

  const clientXToSec = (clientX) => {
    const rect = tlTrack.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
    return { ratio, sec: ratio * getDuration() };
  };

  tlWrap.addEventListener('pointerdown', (e) => {
    if (!getDuration()) return;
    scrubbing = true;
    tlWrap.setPointerCapture(e.pointerId);
    const { sec } = clientXToSec(e.clientX);
    seekToSec(sec);
  });
  tlWrap.addEventListener('pointermove', (e) => {
    const dur = getDuration();
    if (!dur) return;
    const { ratio, sec } = clientXToSec(e.clientX);
    if (scrubbing) seekToSec(sec);
    // Find closest pin within ~1.5% of duration
    const tol = Math.max(2, dur * 0.015);
    let near = null;
    let bestD = Infinity;
    for (const c of Player.clips) {
      const d = Math.abs(c.time - sec);
      if (d <= tol && d < bestD) { bestD = d; near = c; }
    }
    tlTip.style.left = `${ratio * 100}%`;
    tlTip.innerHTML = near
      ? `<b>${fmtTime(near.time)}</b> ${esc(near.text.slice(0, 40))}`
      : `<b>${fmtTime(sec)}</b>`;
    tlTip.style.display = 'block';
  });
  tlWrap.addEventListener('pointerup', (e) => {
    if (scrubbing) {
      scrubbing = false;
      try { tlWrap.releasePointerCapture(e.pointerId); } catch (_) {}
    }
  });
  tlWrap.addEventListener('pointerleave', () => {
    if (!scrubbing) tlTip.style.display = 'none';
  });

  // Right panel tabs
  document.querySelectorAll('.rp-tab[data-rtab]').forEach((tab) => {
    tab.onclick = () => {
      const k = tab.dataset.rtab;
      document.querySelectorAll('.rp-tab[data-rtab]').forEach((t) => t.classList.toggle('active', t === tab));
      $('paneClips').classList.toggle('active', k === 'clips');
      $('paneReview').classList.toggle('active', k === 'review');
      if (k === 'review') renderPlayerReviewTab();
    };
  });

  // Composer controls: auto-capture current time on focus when adding a new memo
  $('btnTimeNow').onclick = () => captureNowToComposer(false);
  $('clipText').addEventListener('focus', () => {
    if (!Player.editingClipId && !$('clipText').value.trim()) {
      captureNowToComposer(false);
    }
  });
  $('clipText').onkeydown = (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      saveComposerClip();
    }
  };
  $('colorDots').querySelectorAll('.cdot').forEach((d) => {
    d.onclick = () => setSelectedColor(d.dataset.c);
  });
  $('btnSaveClip').onclick = saveComposerClip;
  $('btnCancelEdit').onclick = cancelClipEdit;

  // Player whole-work review auto-save
  let revT = null;
  $('playerReviewTa').oninput = (e) => {
    if (!Player.item) return;
    Player.item.review = e.target.value;
    clearTimeout(revT);
    revT = setTimeout(() => saveItem(Player.item), 300);
  };

  // Fullscreen UI auto-hide
  document.addEventListener('fullscreenchange', () => {
    const on = !!document.fullscreenElement;
    document.body.classList.toggle('fs', on);
    if (!on) document.body.classList.remove('fs-ctl');
  });
  window.addEventListener('mousemove', () => {
    if (!document.body.classList.contains('fs')) return;
    document.body.classList.add('fs-ctl');
    clearTimeout(Player.fsHideTimer);
    Player.fsHideTimer = setTimeout(() => document.body.classList.remove('fs-ctl'), 2200);
  });

  // Keyboard shortcuts
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if ($('modalBg').classList.contains('show')) { closeModal(); return; }
      if (document.fullscreenElement) { document.exitFullscreen().catch(() => {}); return; }
    }
    if (AppState.view !== 'player') return;
    const tag = (e.target && e.target.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return;

    const skip = e.shiftKey ? 30 : (Number(Store.prefs.skipSec) || 5);
    if (e.code === 'Space' || e.key === 'k' || e.key === 'K') {
      e.preventDefault();
      togglePlay();
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      if (e.altKey) playQueueOffset(-1);
      else { seekToSec((video.currentTime || 0) - skip); flashStage(`-${skip}秒`); }
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      if (e.altKey) playQueueOffset(1);
      else { seekToSec((video.currentTime || 0) + skip); flashStage(`+${skip}秒`); }
    } else if (e.key === 'n' || e.key === 'N') {
      e.preventDefault();
      captureNowToComposer(true);
    } else if (e.key === 'm' || e.key === 'M') {
      e.preventDefault();
      $('btnMute').click();
    } else if (e.key === 'f' || e.key === 'F') {
      e.preventDefault();
      toggleFullscreen();
    }
  });
}

window.initPlayer = initPlayer;
window.playItemWithQueue = playItemWithQueue;
window.syncEndModeBtn = syncEndModeBtn;
window.syncSkipLabels = syncSkipLabels;
