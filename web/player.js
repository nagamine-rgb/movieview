'use strict';

/* ==================== MovieView Player (player.js) ==================== */
const Player = {
  item: null,
  clips: [],
  queue: { label: '', items: [], index: -1 },
  activeClipId: null,
  loopClipId: null,
  editingClipId: null,
  selectedColor: 'cyan',
  pendingSeek: null,
  rightOpen: true,
  lastSavePosAt: 0,
  fsHideTimer: null,
  flashTimer: null,
};

const END_MODES = [
  { id: 'next', label: '⏭ 次を自動再生' },
  { id: 'stop', label: '⏹ 停止' },
  { id: 'loop', label: '🔁 1本ループ' },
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
    pill.style.display = 'inline-flex';
    pill.innerHTML = `${esc(q.label || 'リスト')} <b>${q.index + 1} / ${q.items.length}</b>`;
    prevBtn.disabled = q.index <= 0;
    nextBtn.disabled = q.index >= q.items.length - 1;
  } else {
    pill.style.display = 'none';
    prevBtn.disabled = true;
    nextBtn.disabled = true;
  }
}

function syncFavBtn() {
  const btn = $('pFavBtn');
  if (!btn || !Player.item) return;
  const on = !!Player.item.fav;
  btn.textContent = on ? '★ お気に入り済' : '☆ お気に入り';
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
    tagsEl.innerHTML = `<div style="font-size:11.5px;color:var(--fg-faint)">お気に入り画面でスマートフォルダを作成するとここで分類できます。</div>`;
    return;
  }
  for (const { folder, depth } of flattenFolders()) {
    const checked = Array.isArray(it.folders) && it.folders.includes(folder.id);
    const lbl = document.createElement('label');
    lbl.className = 'tag-chk';
    lbl.style.paddingLeft = `${8 + depth * 14}px`;
    lbl.innerHTML = `<input type="checkbox" ${checked ? 'checked' : ''}><span>📁 ${esc(folder.name)}</span>`;
    lbl.querySelector('input').onchange = (e) => {
      setItemFolder(it, folder.id, e.target.checked);
      syncFavBtn();
    };
    tagsEl.appendChild(lbl);
  }
}

/* ---------- Play Item ---------- */
async function playItemWithQueue(item, queue, seekTo = null) {
  if (!item) return;
  const it = ensureItem(item);
  Player.item = it;
  Player.loopClipId = null;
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
  syncFavBtn();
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

  // Load interval memos
  Player.clips = await loadClips(it.key);
  renderClipsAndBands();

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

/* ---------- Timeline & Interval Bands ---------- */
function renderClipsAndBands() {
  const list = $('clipList');
  const bands = $('tlBands');
  const dur = getDuration();
  $('clipTabCnt').textContent = Player.clips.length ? `(${Player.clips.length})` : '';

  // Render list
  list.innerHTML = '';
  if (!Player.clips.length) {
    list.innerHTML = `
      <div class="empty-state" style="padding:28px 10px">
        <div style="font-size:26px;opacity:.5">⏱️</div>
        <div>まだ区間メモがありません</div>
        <div style="font-size:11.5px;color:var(--fg-faint)">下の欄から開始・終了時刻を決めて追加するか、<br>再生中に <b>I</b> / <b>O</b> キーで範囲指定できます</div>
      </div>`;
  } else {
    for (const c of Player.clips) {
      const col = CLIP_COLORS[c.color] || CLIP_COLORS.cyan;
      const card = document.createElement('div');
      card.className = 'clip-card'
        + (Player.activeClipId === c.id ? ' active' : '')
        + (Player.loopClipId === c.id ? ' looping' : '');
      card.dataset.cid = c.id;
      card.style.borderLeftColor = col;
      card.innerHTML = `
        <div class="clip-top">
          <span class="clip-range">${fmtTime(c.start)} 〜 ${fmtTime(c.end)}</span>
          <span class="clip-acts">
            <button data-act="loop" class="${Player.loopClipId === c.id ? 'on' : ''}" title="この区間をループ再生">🔁</button>
            <button data-act="edit" title="編集">✎</button>
            <button data-act="del" title="削除">✕</button>
          </span>
        </div>
        <div class="clip-text">${esc(c.text)}</div>
      `;
      card.onclick = () => {
        seekToSec(c.start);
        const v = $('videoEl');
        if (v.paused) v.play().catch(() => {});
      };
      card.querySelector('[data-act="loop"]').onclick = (e) => {
        e.stopPropagation();
        toggleClipLoop(c.id);
      };
      card.querySelector('[data-act="edit"]').onclick = (e) => {
        e.stopPropagation();
        startClipEdit(c);
      };
      card.querySelector('[data-act="del"]').onclick = async (e) => {
        e.stopPropagation();
        if (!Player.item) return;
        Player.clips = Player.clips.filter((x) => x.id !== c.id);
        if (Player.loopClipId === c.id) Player.loopClipId = null;
        if (Player.editingClipId === c.id) cancelClipEdit();
        Player.clips = await saveClips(Player.item.key, Player.clips);
        renderClipsAndBands();
        toast('区間メモを削除しました');
      };
      list.appendChild(card);
    }
  }

  // Render timeline bands
  bands.innerHTML = '';
  if (dur > 0) {
    for (const c of Player.clips) {
      const left = Math.max(0, Math.min(100, (c.start / dur) * 100));
      const right = Math.max(left, Math.min(100, (c.end / dur) * 100));
      const width = Math.max(0.6, right - left);
      const b = document.createElement('div');
      b.className = 'tl-band'
        + (Player.activeClipId === c.id ? ' active' : '')
        + (Player.loopClipId === c.id ? ' looping' : '');
      b.dataset.cid = c.id;
      b.style.left = `${left}%`;
      b.style.width = `${width}%`;
      b.style.background = CLIP_COLORS[c.color] || CLIP_COLORS.cyan;
      b.title = `${fmtTime(c.start)}〜${fmtTime(c.end)} ${c.text}`;
      b.onclick = (e) => {
        e.stopPropagation();
        seekToSec(c.start);
      };
      bands.appendChild(b);
    }
  }

  syncLoopBtn();
  updateDraftBand();
}

function updateDraftBand() {
  const el = $('tlDraft');
  const dur = getDuration();
  if (!el || !dur) {
    if (el) el.style.display = 'none';
    return;
  }
  const s = parseTime($('inTime').value);
  const e = parseTime($('outTime').value);
  if (!Player.draftActive) { el.style.display = 'none'; return; }
  if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s || (!Player.editingClipId && !$('clipText').value.trim() && s === 0 && e === 15)) {
    el.style.display = 'none';
    return;
  }
  const left = Math.max(0, Math.min(100, (s / dur) * 100));
  const right = Math.max(left, Math.min(100, (e / dur) * 100));
  el.style.left = `${left}%`;
  el.style.width = `${Math.max(0.5, right - left)}%`;
  el.style.display = 'block';
}

function toggleClipLoop(cid) {
  if (Player.loopClipId === cid) {
    Player.loopClipId = null;
    toast('区間ループを解除しました');
  } else {
    const c = Player.clips.find((x) => x.id === cid);
    if (!c) return;
    Player.loopClipId = cid;
    seekToSec(c.start);
    const v = $('videoEl');
    if (v.paused) v.play().catch(() => {});
    toast(`🔁 ${fmtTime(c.start)}〜${fmtTime(c.end)} をループ再生`);
  }
  renderClipsAndBands();
}

function syncLoopBtn() {
  const btn = $('btnLoopClip');
  if (!btn) return;
  btn.classList.toggle('on', !!Player.loopClipId);
  btn.textContent = Player.loopClipId ? '🔁 ループ中' : '🔁 区間ループ';
}

function startClipEdit(c) {
  Player.draftActive = true;
  Player.editingClipId = c.id;
  $('inTime').value = fmtTime(c.start);
  $('outTime').value = fmtTime(c.end);
  $('clipText').value = c.text || '';
  setSelectedColor(c.color || 'cyan');
  $('clipEditBadge').style.display = 'inline';
  $('btnCancelEdit').style.display = 'inline-flex';
  $('btnSaveClip').textContent = '✓ 更新する';
  $('clipText').focus();
  updateDraftBand();
}

function cancelClipEdit() {
  Player.draftActive = false;
  Player.editingClipId = null;
  $('clipEditBadge').style.display = 'none';
  $('btnCancelEdit').style.display = 'none';
  $('btnSaveClip').textContent = '＋ 区間メモを追加';
  $('clipText').value = '';
  updateDraftBand();
}

function setSelectedColor(c) {
  Player.selectedColor = CLIP_COLORS[c] ? c : 'cyan';
  $('colorDots').querySelectorAll('.cdot').forEach((d) => {
    d.classList.toggle('on', d.dataset.c === Player.selectedColor);
  });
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
  let s = parseTime($('inTime').value);
  let e = parseTime($('outTime').value);
  const cur = $('videoEl').currentTime || 0;
  if (!Number.isFinite(s)) s = Math.floor(cur);
  if (!Number.isFinite(e) || e <= s) e = Math.min(dur || (s + 15), s + 15);
  if (dur > 0) {
    s = Math.max(0, Math.min(dur, s));
    e = Math.max(s + 1, Math.min(dur, e));
  }

  if (Player.editingClipId) {
    const idx = Player.clips.findIndex((x) => x.id === Player.editingClipId);
    if (idx >= 0) {
      Player.clips[idx] = { ...Player.clips[idx], start: s, end: e, text, color: Player.selectedColor, at: Date.now() };
    }
    cancelClipEdit();
    toast('区間メモを更新しました');
  } else {
    Player.clips.push({
      id: 'm_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6),
      start: s,
      end: e,
      text,
      color: Player.selectedColor,
      at: Date.now(),
    });
    $('clipText').value = '';
    Player.draftActive = false;
    toast('区間メモを追加しました');
  }

  Player.clips = await saveClips(Player.item.key, Player.clips);
  renderClipsAndBands();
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
  const hit = Player.clips.find((c) => cur >= c.start && cur <= c.end) || null;
  const nextId = hit ? hit.id : null;
  const sub = $('liveSub');
  if (hit) {
    sub.innerHTML = `<span class="live-sub-time">${fmtTime(hit.start)}〜${fmtTime(hit.end)}</span>${esc(hit.text)}`;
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
    $('tlBands').querySelectorAll('.tl-band').forEach((el) => {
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

  // Video events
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
    renderClipsAndBands();
    updateTimelineUI();
  });

  video.addEventListener('play', () => {
    $('btnPlay').textContent = '⏸ 一時停止';
  });
  video.addEventListener('pause', () => {
    $('btnPlay').textContent = '▶ 再生';
    if (Player.item) {
      Player.item.pos = video.currentTime || 0;
      saveItem(Player.item);
    }
  });

  video.addEventListener('timeupdate', () => {
    const cur = video.currentTime || 0;
    // Interval loop check
    if (Player.loopClipId) {
      const lc = Player.clips.find((x) => x.id === Player.loopClipId);
      if (lc && cur >= lc.end) {
        video.currentTime = lc.start;
        return;
      }
    }
    updateTimelineUI();
    syncLiveClip(cur);

    // Periodically persist playback position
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

  // Click video to play/pause, dblclick to fullscreen
  video.addEventListener('click', togglePlay);
  video.addEventListener('dblclick', toggleFullscreen);

  // Topbar buttons
  $('pBack').onclick = () => switchView(AppState.prevView || 'shelf');
  $('pFavBtn').onclick = () => {
    if (!Player.item) return;
    const on = toggleFavorite(Player.item);
    syncFavBtn();
    toast(on ? '★ お気に入りに追加しました' : 'お気に入りを解除しました');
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

  $('btnMarkIn').onclick = () => {
    const t = Math.floor(video.currentTime || 0);
    $('inTime').value = fmtTime(t);
    const out = parseTime($('outTime').value);
    if (!Number.isFinite(out) || out <= t) {
      $('outTime').value = fmtTime(Math.min(getDuration() || (t + 15), t + 15));
    }
    Player.draftActive = true;
    updateDraftBand();
    flashStage(`開始点 ${fmtTime(t)}`);
  };
  $('btnMarkOut').onclick = () => {
    const t = Math.ceil(video.currentTime || 0);
    $('outTime').value = fmtTime(t);
    Player.draftActive = true;
    updateDraftBand();
    $('clipText').focus();
    flashStage(`終了点 ${fmtTime(t)}`);
  };
  $('btnLoopClip').onclick = () => {
    if (Player.loopClipId) {
      toggleClipLoop(Player.loopClipId);
    } else if (Player.activeClipId) {
      toggleClipLoop(Player.activeClipId);
    } else if (Player.clips.length) {
      toggleClipLoop(Player.clips[0].id);
    } else {
      toast('ループする区間メモがまだありません');
    }
  };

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
    const hit = Player.clips.find((c) => sec >= c.start && sec <= c.end);
    tlTip.style.left = `${ratio * 100}%`;
    tlTip.innerHTML = hit
      ? `<b>${fmtTime(sec)}</b> ${esc(hit.text.slice(0, 40))}`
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

  // Composer controls
  $('btnInNow').onclick = () => $('btnMarkIn').click();
  $('btnOutNow').onclick = () => $('btnMarkOut').click();
  const markDraft = () => { Player.draftActive = true; updateDraftBand(); };
  $('inTime').oninput = markDraft;
  $('outTime').oninput = markDraft;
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
    } else if (e.key === 'i' || e.key === 'I') {
      e.preventDefault();
      $('btnMarkIn').click();
    } else if (e.key === 'o' || e.key === 'O') {
      e.preventDefault();
      $('btnMarkOut').click();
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
