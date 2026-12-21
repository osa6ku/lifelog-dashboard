function renderReleaseNotes(history) {
  const list = Array.isArray(history) && history.length ? history : DEFAULT_RELEASE_NOTES;
  const el = document.getElementById('changelog-body');
  if (!el) return;
  el.innerHTML = list.map(item => `
    <div class="changelog-item">
      <div class="changelog-head">
        <span class="changelog-ver">${esc(item.version)}</span>
        <span class="changelog-date">${esc(item.date || '')}</span>
        <span class="changelog-title">${esc(item.title || '')}</span>
      </div>
      <ul class="changelog-ul">
        ${(item.items || []).map(li => `<li>${esc(li)}</li>`).join('')}
      </ul>
    </div>
  `).join('');
}

async function openReleaseNotesModal() {
  renderReleaseNotes(DEFAULT_RELEASE_NOTES);
  document.getElementById('modal-changelog').classList.add('open');
  try {
    const res = await fetch(`./version.json?ts=${Date.now()}`, { cache: 'no-store' });
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data.history) && data.history.length > 0) {
        renderReleaseNotes(data.history);
      }
    }
  } catch (_) {}
}

const SWIPE_EDGE_GUARD_PX = 28;

function isSwipeGuardExcludedTarget(target) {
  if (!target || typeof target.closest !== 'function') return false;
  return Boolean(target.closest('input, textarea, select, [contenteditable="true"], .allow-x-scroll, .bottom-nav, #modal-image.open, #modal-diary-map.open'));
}

function isSwipeEdgeStart(clientX, innerWidth, isExcluded) {
  if (isExcluded) return false;
  const w = Number(innerWidth || 0);
  return clientX < SWIPE_EDGE_GUARD_PX || (w > 0 && clientX > w - SWIPE_EDGE_GUARD_PX);
}

function shouldPreventSwipeGesture({ type, clientX, startX, startY, clientY, isExcluded, isEdge }) {
  // touchstart では絶対に preventDefault しない（タップ・縦スクロール開始を阻害しないため）
  if (type === 'touchstart') return false;
  if (isExcluded || !isEdge) return false;
  if (type === 'touchmove') {
    const dx = Math.abs(clientX - startX);
    const dy = Math.abs(clientY - startY);
    return dx > 24 && dx > dy * 2;
  }
  return false;
}

function isInsideOpenDiaryEditor(target) {
  if (!target || typeof target.closest !== 'function') return false;
  return Boolean(target.closest('#modal-diary.open, #modal-watch.open, .inline-edit-wrap'));
}

function shouldPreventDiaryEditEdgeSwipe({ type, clientX, startX, startY, clientY, innerWidth, inDiaryEditor }) {
  // touchstart では絶対に preventDefault しない（タップ・縦スクロール・テキスト入力を阻害しないため）
  if (type !== 'touchmove' || !inDiaryEditor) return false;
  const w = Number(innerWidth || 0);
  const edgeStart = startX < SWIPE_EDGE_GUARD_PX || (w > 0 && startX > w - SWIPE_EDGE_GUARD_PX);
  if (!edgeStart) return false;
  const dx = Math.abs(clientX - startX);
  const dy = Math.abs(clientY - startY);
  return dx > 24 && dx > dy * 2;
}

let swipeGuardInstalled = false;
function installNavigationSwipeGuard() {
  if (swipeGuardInstalled || typeof document === 'undefined' || typeof document.addEventListener !== 'function') return;
  swipeGuardInstalled = true;
  let startX = 0;
  let startY = 0;
  let isEdge = false;
  let isExcluded = false;
  let inDiaryEditor = false;

  document.addEventListener('touchstart', (e) => {
    if (!e.touches || e.touches.length !== 1) {
      isEdge = false;
      isExcluded = true;
      inDiaryEditor = false;
      return;
    }
    const t = e.touches[0];
    startX = t.clientX;
    startY = t.clientY;
    isExcluded = isSwipeGuardExcludedTarget(e.target);
    inDiaryEditor = isInsideOpenDiaryEditor(e.target);
    isEdge = isSwipeEdgeStart(
      t.clientX,
      typeof window !== 'undefined' ? window.innerWidth : 0,
      isExcluded
    );
  }, { passive: true });

  document.addEventListener('touchmove', (e) => {
    if (!e.touches || e.touches.length !== 1) return;
    if (typeof isImageGalleryOpen === 'function' && isImageGalleryOpen()) return;
    if (typeof isExpandedDiaryMapOpen === 'function' && isExpandedDiaryMapOpen()) return;
    const t = e.touches[0];
    const innerWidth = typeof window !== 'undefined' ? window.innerWidth : 0;
    const shouldBlock = shouldPreventSwipeGesture({
      type: 'touchmove',
      clientX: t.clientX,
      clientY: t.clientY,
      startX,
      startY,
      isExcluded,
      isEdge,
    }) || shouldPreventDiaryEditEdgeSwipe({
      type: 'touchmove',
      clientX: t.clientX,
      clientY: t.clientY,
      startX,
      startY,
      innerWidth,
      inDiaryEditor,
    });
    if (shouldBlock && e.cancelable) {
      e.preventDefault();
    }
  }, { passive: false });
}

function hasUnsavedDiaryWork() {
  const diaryModal = typeof document !== 'undefined' ? document.getElementById('modal-diary') : null;
  if (diaryModal && diaryModal.classList.contains('open') && typeof hasUnsavedDiaryModalChanges === 'function' && hasUnsavedDiaryModalChanges()) {
    return true;
  }
  if (typeof activeInlineEdit !== 'undefined' && activeInlineEdit && activeInlineEdit.type === 'diary' && typeof hasUnsavedInlineChanges === 'function' && hasUnsavedInlineChanges()) {
    return true;
  }
  return false;
}

let beforeUnloadGuardInstalled = false;
function installUnsavedDiaryBeforeUnloadGuard() {
  if (beforeUnloadGuardInstalled || typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
  beforeUnloadGuardInstalled = true;
  window.addEventListener('beforeunload', (e) => {
    if (!hasUnsavedDiaryWork()) return;
    if (typeof saveDiaryAutoDraftNow === 'function') {
      try { saveDiaryAutoDraftNow(); } catch (_) {}
    }
    e.preventDefault();
    e.returnValue = '';
  });
}

let imeTrackerInstalled = false;
function installImeCompositionTracker() {
  if (imeTrackerInstalled || typeof document === 'undefined' || typeof document.addEventListener !== 'function') return;
  imeTrackerInstalled = true;
  document.addEventListener('compositionstart', (e) => {
    recordImeCompositionStart(e && e.target);
  }, true);
  document.addEventListener('compositionend', (e) => {
    const target = e && e.target;
    recordImeCompositionEnd(target, Date.now());
    if (target && target._pendingAutoResizeMinH && typeof autoResizeTextarea === 'function') {
      const pendingMinH = target._pendingAutoResizeMinH;
      target._pendingAutoResizeMinH = 0;
      autoResizeTextarea(target, pendingMinH);
    }
    if (target && typeof handleLocationImeCompositionEnd === 'function') {
      handleLocationImeCompositionEnd(target);
    }
  }, true);
}

function computeKeyboardOffsetPx(winInnerHeight, vv) {
  if (!vv || typeof vv.height !== 'number' || !winInnerHeight) return 0;
  const offsetTop = typeof vv.offsetTop === 'number' ? vv.offsetTop : 0;
  const raw = Math.round(winInnerHeight - (vv.height + offsetTop));
  // アドレスバー伸縮等（60px以下）をキーボード表示と誤認しないしきい値
  return raw > 60 ? raw : 0;
}

function updateModalFixedActionBarPosition(modalId, barId) {
  if (typeof document === 'undefined') return 0;
  const modal = document.getElementById(modalId);
  const bar = document.getElementById(barId);
  if (!modal) return 0;
  const isOpen = modal.classList && modal.classList.contains('open');
  const vv = typeof window !== 'undefined' ? window.visualViewport : null;
  const winH = typeof window !== 'undefined' ? Number(window.innerHeight || 0) : 0;
  const offsetPx = isOpen ? computeKeyboardOffsetPx(winH, vv) : 0;
  if (modal.style && typeof modal.style.setProperty === 'function') {
    modal.style.setProperty('--diary-kb-offset', `${offsetPx}px`);
    if (isOpen && typeof computeBodyTextareaMaxHeightPx === 'function') {
      modal.style.setProperty('--editor-body-max-h', `${computeBodyTextareaMaxHeightPx({ isInline: false })}px`);
    } else {
      modal.style.setProperty('--editor-body-max-h', '');
    }
  }
  if (bar && bar.classList) {
    bar.classList.toggle('kb-open', offsetPx > 0);
  }
  if (isOpen) {
    const bodyTaId = modalId === 'modal-watch' ? 'w-memo' : (modalId === 'modal-diary' ? 'd-body' : '');
    const bodyTa = bodyTaId ? document.getElementById(bodyTaId) : null;
    if (bodyTa && typeof autoResizeTextarea === 'function') {
      autoResizeTextarea(bodyTa, 124);
      const justFocusedBody = typeof lastBodyEditFocusState !== 'undefined' &&
        lastBodyEditFocusState &&
        lastBodyEditFocusState.el === bodyTa &&
        (Date.now() - lastBodyEditFocusState.at) < 700;
      if (justFocusedBody) {
        const len = String(bodyTa.value || '').length;
        if (bodyTa.selectionEnd === len && typeof bodyTa.scrollHeight === 'number') {
          bodyTa.scrollTop = bodyTa.scrollHeight;
        }
        if (typeof ensureBodyTextareaVisible === 'function') ensureBodyTextareaVisible(bodyTa);
      } else if (document.activeElement === bodyTa && typeof ensureBodyTextareaVisible === 'function') {
        ensureBodyTextareaVisible(bodyTa);
      }
    }
  }
  return offsetPx;
}

function updateDiaryFixedActionBarPosition() {
  return updateModalFixedActionBarPosition('modal-diary', 'diary-fixed-action-bar');
}

function updateWatchFixedActionBarPosition() {
  return updateModalFixedActionBarPosition('modal-watch', 'watch-fixed-action-bar');
}

function updateAllFixedActionBarPositions() {
  updateDiaryFixedActionBarPosition();
  updateWatchFixedActionBarPosition();
  if (typeof document !== 'undefined' && typeof activeInlineEdit !== 'undefined' && activeInlineEdit) {
    const inlineTa = document.getElementById(`inline-ta-${activeInlineEdit.type}-${activeInlineEdit.row}`);
    if (inlineTa && typeof autoResizeTextarea === 'function') {
      autoResizeTextarea(inlineTa, 124);
      if (document.activeElement === inlineTa && typeof ensureBodyTextareaVisible === 'function') {
        ensureBodyTextareaVisible(inlineTa);
      }
    }
  }
}

let diaryViewportTrackerInstalled = false;
function installDiaryKeyboardViewportTracker() {
  if (diaryViewportTrackerInstalled || typeof window === 'undefined') return;
  diaryViewportTrackerInstalled = true;
  const onViewportChange = () => updateAllFixedActionBarPositions();
  if (window.visualViewport && typeof window.visualViewport.addEventListener === 'function') {
    window.visualViewport.addEventListener('resize', onViewportChange);
    window.visualViewport.addEventListener('scroll', onViewportChange);
  }
  if (typeof window.addEventListener === 'function') {
    window.addEventListener('resize', onViewportChange);
  }
}

window.onload = () => {
  installNavigationSwipeGuard();
  installUnsavedDiaryBeforeUnloadGuard();
  installImeCompositionTracker();
  installDiaryKeyboardViewportTracker();
  installImageGalleryListeners();
  installDetailArticleKeyListener();
  if (typeof installDiaryAutoDraftListeners === 'function') {
    installDiaryAutoDraftListeners();
  }
  const today = getLocalTodayIso();
  document.getElementById('w-date').value = today;
  document.getElementById('d-date').value = today;
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register(`./sw.js?v=${encodeURIComponent(APP_VERSION)}`).catch(() => {});
  }
  checkForUpdate();
  if (typeof invalidateStaleOfflineCacheOnVersionMismatch === 'function') {
    invalidateStaleOfflineCacheOnVersionMismatch().catch(() => {});
  }
  if (typeof renderOfflineStatusBar === 'function') renderOfflineStatusBar();
  if (typeof flushOfflineQueue === 'function') flushOfflineQueue();
  switchTab('diary');
};

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('online', () => {
    if (typeof renderOfflineStatusBar === 'function') renderOfflineStatusBar();
    if (typeof flushOfflineQueue === 'function') flushOfflineQueue();
  });
  window.addEventListener('offline', () => {
    if (typeof renderOfflineStatusBar === 'function') renderOfflineStatusBar();
  });
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    checkForUpdate();
    if (typeof renderOfflineStatusBar === 'function') renderOfflineStatusBar();
    if (typeof flushOfflineQueue === 'function') flushOfflineQueue();
  }
});

const FORCE_UPDATE_ATTEMPTS_KEY = 'lifelog_force_update_attempts_v1';
const FORCE_UPDATE_MAX_ATTEMPTS = 2;
const FORCE_UPDATE_WINDOW_MS = 2 * 60 * 1000;

function readForceUpdateAttemptState() {
  try {
    const raw = sessionStorage.getItem(FORCE_UPDATE_ATTEMPTS_KEY);
    if (!raw) return { version: APP_VERSION, count: 0, ts: 0 };
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return { version: APP_VERSION, count: 0, ts: 0 };
    const expired = !parsed.ts || (Date.now() - Number(parsed.ts)) > FORCE_UPDATE_WINDOW_MS;
    if (expired || String(parsed.version || '') !== String(APP_VERSION)) {
      return { version: APP_VERSION, count: 0, ts: 0 };
    }
    return {
      version: String(APP_VERSION),
      count: Math.max(0, Number(parsed.count || 0)),
      ts: Number(parsed.ts || 0),
    };
  } catch (_) {
    return { version: APP_VERSION, count: 0, ts: 0 };
  }
}

function clearForceUpdateAttemptState() {
  try {
    sessionStorage.removeItem(FORCE_UPDATE_ATTEMPTS_KEY);
  } catch (_) { /* ignore */ }
}

function resetUpdateBannerUi() {
  const banner = document.getElementById('update-banner');
  const label = document.getElementById('new-ver-label');
  if (banner) {
    banner.classList.remove('show');
    if (banner.style) banner.style.display = '';
  }
  if (label) label.textContent = '';
}

async function checkForUpdate() {
  try {
    const res = await fetch(`./version.json?t=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) return null;
    const info = await res.json();
    if (info && info.version) {
      if (info.version !== APP_VERSION) {
        const label = document.getElementById('new-ver-label');
        const banner = document.getElementById('update-banner');
        if (label) label.textContent = info.version;
        if (banner) {
          if (banner.style) banner.style.display = '';
          banner.classList.add('show');
        }
      } else {
        // 3-84: バージョン一致時はバナー表示状態と再読込カウンタを確実にリセット
        resetUpdateBannerUi();
        clearForceUpdateAttemptState();
      }
    }
    return info;
  } catch (e) {
    // 取得失敗時は既存バナー状態を変更しない
    return null;
  }
}

async function manualCheckUpdate() {
  const btn = document.getElementById('btn-check-update');
  if (btn) {
    btn.disabled = true;
    btn.textContent = '確認中...';
  }
  await checkForUpdate();
  const res = await forceAppUpdate();
  if (res && res.skipped && btn) {
    btn.disabled = false;
    btn.textContent = '🔄 更新';
  }
}

async function forceAppUpdate() {
  const attemptState = readForceUpdateAttemptState();
  if (attemptState.count >= FORCE_UPDATE_MAX_ATTEMPTS) {
    // 3-84: 無限リロード防止（上限回数到達時は再照合のみ実施して停止）
    await checkForUpdate();
    const btn = document.getElementById('btn-check-update');
    if (btn) {
      btn.disabled = false;
      btn.textContent = '🔄 更新';
    }
    if (typeof showToast === 'function') {
      showToast('更新の再読込上限に達しました。最新化されない場合はページを手動で再読み込みしてください', 'info', null, 4000);
    }
    return { skipped: true, reason: 'max_attempts', count: attemptState.count };
  }
  const nextCount = attemptState.count + 1;
  try {
    if ('caches' in window) {
      const keys = await caches.keys();
      await Promise.all(keys.map(k => caches.delete(k)));
    }
    if ('serviceWorker' in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(regs.map(r => r.unregister()));
    }
    if (typeof clearOfflineCacheOnly === 'function') {
      await clearOfflineCacheOnly();
    }
    sessionStorage.clear();
    sessionStorage.setItem(FORCE_UPDATE_ATTEMPTS_KEY, JSON.stringify({
      version: APP_VERSION,
      count: nextCount,
      ts: Date.now(),
    }));
  } catch (e) { /* ignore */ }
  location.replace(`${location.pathname}?v=${Date.now()}`);
  return { skipped: false, count: nextCount };
}

function switchTab(tab, opts = {}) {
  if (!opts.skipUnsavedCheck && hasUnsavedDiaryWork()) {
    if (!confirm('編集中の未保存内容があります。破棄してタブを切り替えますか？')) return;
    if (typeof clearDiaryAutoDraft === 'function') clearDiaryAutoDraft();
    closeModals(true);
    if (typeof activeInlineEdit !== 'undefined' && activeInlineEdit && activeInlineEdit.type === 'diary') {
      activeInlineEdit = null;
      inlineDiaryLocations = [];
      inlineDiaryOrigCoords = new Map();
    }
  }
  if (activeDetailView && activeDetailView.type !== tab) {
    if (activeDetailView.type === 'diary') closeDiaryDetailView(false);
    else if (activeDetailView.type === 'watch') closeWatchDetailView(false);
  }
  const views = {
    watch: document.getElementById('view-watch'),
    diary: document.getElementById('view-diary'),
    nutrition: document.getElementById('view-nutrition'),
    sleep: document.getElementById('view-sleep'),
    exercise: document.getElementById('view-exercise'),
  };
  const navs = {
    watch: document.getElementById('nav-watch'),
    diary: document.getElementById('nav-diary'),
    nutrition: document.getElementById('nav-nutrition'),
    sleep: document.getElementById('nav-sleep'),
    exercise: document.getElementById('nav-exercise'),
  };
  Object.keys(views).forEach(k => {
    if (views[k]) views[k].style.display = tab === k ? 'block' : 'none';
    if (navs[k]) navs[k].classList.toggle('active', tab === k);
  });
  if (tab === 'watch' && watchData.length === 0) {
    loadWatchData();
  }
  if (tab === 'diary') {
    if (mealData.length === 0) loadMealsData(false);
    if (diaryData.length === 0) loadDiaryData();
    else renderDiary();
  }
  if (tab === 'nutrition') {
    Promise.all([
      mealData.length === 0 ? loadMealsData(false) : Promise.resolve(),
      diaryData.length === 0 ? loadDiaryData(false) : Promise.resolve(),
    ]).then(() => renderNutritionView());
  }
  if (tab === 'sleep') {
    if (typeof ensureHealthDiaryData === 'function') {
      ensureHealthDiaryData(false).then(() => {
        if (typeof renderSleepView === 'function') renderSleepView();
      });
    }
  }
  if (tab === 'exercise') {
    if (typeof ensureHealthDiaryData === 'function') {
      ensureHealthDiaryData(false).then(() => {
        if (typeof renderExerciseView === 'function') renderExerciseView();
      });
    }
  }
}


const GALLERY_SWIPE_MIN_PX = 48;
const GALLERY_SWIPE_CLICK_SUPPRESS_MS = 400;
const fullImageMemCache = {};
const fullImageInflight = new Map();
let imageGalleryState = {
  items: [],
  index: 0,
  renderSeq: 0,
  suppressBackdropClickUntil: 0,
};

function isImageGalleryOpen() {
  if (typeof document === 'undefined') return false;
  const modal = document.getElementById('modal-image');
  return Boolean(modal && modal.classList && modal.classList.contains('open'));
}

function buildDiaryGalleryItems(entry) {
  if (!entry) return [];
  const ids = Array.isArray(entry.imageIds) ? entry.imageIds : [];
  const urls = Array.isArray(entry.imageUrls) ? entry.imageUrls : [];
  const out = [];
  ids.forEach((rawId, idx) => {
    const fileId = String(rawId || '').trim();
    if (!fileId) return;
    const driveUrl = String(urls[idx] || '').trim() || `https://drive.google.com/file/d/${fileId}/view`;
    out.push({
      type: 'photo',
      fileId,
      driveUrl,
      alt: `写真${idx + 1}`,
    });
  });
  const mapPoints = typeof extractMappableDiaryLocations === 'function'
    ? extractMappableDiaryLocations(entry)
    : [];
  if (mapPoints.length > 0) {
    out.push({
      type: 'map',
      diaryRow: Number(entry.row || 0),
      diaryId: String(entry.id || ''),
      diaryTitle: String(entry.title || entry.date || ''),
      points: mapPoints,
    });
  }
  return out;
}

function fetchFullImageDataUrl(fileId) {
  const fid = String(fileId || '').trim();
  if (!fid) return Promise.resolve('');
  if (fullImageMemCache[fid]) return Promise.resolve(fullImageMemCache[fid]);
  if (fullImageInflight.has(fid)) return fullImageInflight.get(fid);
  const p = apiGet({ api: 'thumb', id: fid, full: '1' })
    .then((res) => {
      if (res && res.ok && res.dataUrl) {
        fullImageMemCache[fid] = res.dataUrl;
        return res.dataUrl;
      }
      return '';
    })
    .catch(() => '')
    .finally(() => {
      fullImageInflight.delete(fid);
    });
  fullImageInflight.set(fid, p);
  return p;
}

function preloadAdjacentGallerySlides(centerIndex) {
  const items = imageGalleryState.items || [];
  [centerIndex - 1, centerIndex + 1].forEach((idx) => {
    if (idx < 0 || idx >= items.length) return;
    const item = items[idx];
    if (!item || item.type !== 'photo' || !item.fileId) return;
    if (fullImageMemCache[item.fileId]) return;
    fetchFullImageDataUrl(item.fileId);
  });
}

function updateImageGalleryNavUi() {
  const total = imageGalleryState.items.length;
  const idx = imageGalleryState.index;
  const multi = total > 1;
  const counterEl = document.getElementById('preview-counter');
  const prevBtn = document.getElementById('btn-preview-prev');
  const nextBtn = document.getElementById('btn-preview-next');
  if (counterEl) {
    counterEl.style.display = multi ? 'inline-block' : 'none';
    counterEl.textContent = multi ? `${idx + 1} / ${total}` : '';
  }
  if (prevBtn) {
    const atStart = idx <= 0;
    prevBtn.style.display = multi ? 'inline-flex' : 'none';
    prevBtn.disabled = !multi || atStart;
    if (prevBtn.classList && typeof prevBtn.classList.toggle === 'function') {
      prevBtn.classList.toggle('is-edge-disabled', !multi || atStart);
    }
    if (typeof prevBtn.setAttribute === 'function') {
      prevBtn.setAttribute('aria-disabled', (!multi || atStart) ? 'true' : 'false');
    }
  }
  if (nextBtn) {
    const atEnd = idx >= total - 1;
    nextBtn.style.display = multi ? 'inline-flex' : 'none';
    nextBtn.disabled = !multi || atEnd;
    if (nextBtn.classList && typeof nextBtn.classList.toggle === 'function') {
      nextBtn.classList.toggle('is-edge-disabled', !multi || atEnd);
    }
    if (typeof nextBtn.setAttribute === 'function') {
      nextBtn.setAttribute('aria-disabled', (!multi || atEnd) ? 'true' : 'false');
    }
  }
}

async function renderImageGallerySlide(targetIndex) {
  const items = imageGalleryState.items || [];
  if (items.length === 0) return;
  if (typeof destroyGalleryDiaryMap === 'function') destroyGalleryDiaryMap();
  const idx = Math.max(0, Math.min(items.length - 1, Number(targetIndex) || 0));
  imageGalleryState.index = idx;
  const seq = ++imageGalleryState.renderSeq;
  const item = items[idx];

  updateImageGalleryNavUi();

  const headingEl = document.getElementById('preview-modal-heading');
  const preview = document.getElementById('preview-img');
  const mapWrap = document.getElementById('preview-map-wrap');
  const mapCanvas = document.getElementById('preview-map-canvas');
  const mapFallback = document.getElementById('preview-map-fallback');
  const linkWrap = document.getElementById('preview-drive-wrap');
  const linkEl = document.getElementById('preview-drive-link');
  const loadingEl = document.getElementById('preview-loading');

  if (item.type === 'map') {
    if (headingEl) headingEl.textContent = '🗺️ 位置情報マップ';
    if (preview && preview.style) preview.style.display = 'none';
    if (loadingEl && loadingEl.style) loadingEl.style.display = 'none';
    if (linkWrap && linkWrap.style) linkWrap.style.display = 'none';
    if (mapWrap && mapWrap.style) mapWrap.style.display = 'block';
    if (typeof mountDiaryLeafletMap === 'function') {
      const mounted = mountDiaryLeafletMap(mapCanvas, item.points, {
        interactive: false,
        fallbackEl: mapFallback,
      });
      galleryDiaryMapInstance = mounted ? mounted.map : null;
    }
    preloadAdjacentGallerySlides(idx);
    return;
  }

  if (headingEl) headingEl.textContent = '📷 写真プレビュー';
  if (mapWrap && mapWrap.style) mapWrap.style.display = 'none';
  if (preview && preview.style) preview.style.display = 'block';
  if (linkWrap && linkWrap.style) linkWrap.style.display = 'block';

  if (item.type === 'photo') {
    const fid = item.fileId;
    if (linkEl) {
      linkEl.href = item.driveUrl || `https://drive.google.com/file/d/${fid}/view`;
      linkEl.style.display = '';
    }
    if (preview) {
      preview.alt = item.alt || 'プレビュー';
    }
    const cachedFull = fullImageMemCache[fid];
    if (cachedFull) {
      if (preview) preview.src = cachedFull;
      if (loadingEl) loadingEl.style.display = 'none';
    } else {
      const thumbSrc = (typeof thumbMemCache !== 'undefined' && thumbMemCache[fid]) || (typeof safeSessionGet === 'function' ? safeSessionGet(`thumb_${fid}`) : '') || '';
      if (preview) preview.src = thumbSrc;
      if (loadingEl) loadingEl.style.display = 'block';
      const dataUrl = await fetchFullImageDataUrl(fid);
      if (seq === imageGalleryState.renderSeq && isImageGalleryOpen()) {
        if (dataUrl && preview) preview.src = dataUrl;
        if (loadingEl) loadingEl.style.display = 'none';
      }
    }
  }
  preloadAdjacentGallerySlides(idx);
}

function openExpandedMapFromGallery() {
  const item = (imageGalleryState.items || [])[imageGalleryState.index];
  if (!item || item.type !== 'map') return false;
  if (typeof openExpandedDiaryMapModal === 'function') {
    return openExpandedDiaryMapModal({
      title: item.diaryTitle || '位置情報マップ',
      points: item.points,
    });
  }
  return false;
}

function onGalleryMapSlideTap(event) {
  if (event && typeof event.stopPropagation === 'function') event.stopPropagation();
  if (Date.now() < imageGalleryState.suppressBackdropClickUntil) return;
  openExpandedMapFromGallery();
}

function stepImageGallery(delta) {
  const total = imageGalleryState.items.length;
  if (total <= 1) return false;
  const dir = delta < 0 ? -1 : 1;
  const next = imageGalleryState.index + dir;
  if (next < 0 || next >= total) return false;
  renderImageGallerySlide(next);
  return true;
}

function openDiaryImageGallery(row, id, clickedIndex, fallbackFid, fallbackDriveUrl) {
  const entry = Array.isArray(diaryData)
    ? diaryData.find(d => (row && Number(d.row) === Number(row)) || (id && String(d.id) === String(id)))
    : null;
  const items = buildDiaryGalleryItems(entry);
  if (items.length === 0) {
    return openImagePreview(fallbackFid, fallbackDriveUrl);
  }
  let initialIndex = Number(clickedIndex);
  if (!Number.isInteger(initialIndex) || initialIndex < 0 || initialIndex >= items.length ||
      (fallbackFid && items[initialIndex].fileId !== String(fallbackFid))) {
    const byId = fallbackFid ? items.findIndex(x => x.fileId === String(fallbackFid)) : -1;
    initialIndex = byId >= 0 ? byId : 0;
  }
  return openImagePreview(items[initialIndex].fileId, items[initialIndex].driveUrl, { items, initialIndex });
}

async function openImagePreview(fid, driveUrl, opts = {}) {
  const items = (opts && Array.isArray(opts.items) && opts.items.length > 0)
    ? opts.items.map(it => ({ ...it }))
    : [{
        type: 'photo',
        fileId: String(fid || ''),
        driveUrl: driveUrl || `https://drive.google.com/file/d/${fid}/view`,
        alt: 'プレビュー',
      }];
  const initialIndex = (opts && Number.isInteger(opts.initialIndex) && opts.initialIndex >= 0 && opts.initialIndex < items.length)
    ? opts.initialIndex
    : 0;
  imageGalleryState.items = items;
  imageGalleryState.index = initialIndex;
  imageGalleryState.suppressBackdropClickUntil = 0;

  const modal = document.getElementById('modal-image');
  if (modal && modal.classList) modal.classList.add('open');
  if (typeof syncDetailMapModalOcclusion === 'function') syncDetailMapModalOcclusion();
  await renderImageGallerySlide(initialIndex);
}

function closeImagePreviewModal() {
  imageGalleryState.renderSeq++;
  if (typeof destroyGalleryDiaryMap === 'function') destroyGalleryDiaryMap();
  const modal = document.getElementById('modal-image');
  if (modal && modal.classList) modal.classList.remove('open');
  const loadingEl = document.getElementById('preview-loading');
  if (loadingEl && loadingEl.style) loadingEl.style.display = 'none';
  if (typeof syncDetailMapModalOcclusion === 'function') syncDetailMapModalOcclusion();
}

function onImageModalBackdropClick(event) {
  if (!event || !event.target) return;
  if (event.target.id !== 'modal-image') return;
  if (Date.now() < imageGalleryState.suppressBackdropClickUntil) return;
  closeImagePreviewModal();
}

function evaluateGallerySwipe({ startX, startY, endX, endY, multiTouch, zoomScale }) {
  if (multiTouch) return 0;
  if (typeof zoomScale === 'number' && zoomScale > 1.05) return 0;
  const dx = Number(endX) - Number(startX);
  const dy = Number(endY) - Number(startY);
  const absX = Math.abs(dx);
  const absY = Math.abs(dy);
  if (absX < GALLERY_SWIPE_MIN_PX) return 0;
  if (absX <= absY * 1.5) return 0;
  return dx < 0 ? 1 : -1;
}

function isEditableFocusTarget(target) {
  if (!target) return false;
  const tag = String(target.tagName || '').toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (target.isContentEditable === true) return true;
  if (typeof target.closest === 'function') {
    return Boolean(target.closest('input, textarea, select, [contenteditable="true"]'));
  }
  return false;
}

function handleImageGalleryKeydown(e) {
  if (!e) return;
  const mapOpen = typeof isExpandedDiaryMapOpen === 'function' && isExpandedDiaryMapOpen();
  const galleryOpen = isImageGalleryOpen();
  const routeOpen = typeof isRouteTimelineModalOpen === 'function' && isRouteTimelineModalOpen();
  if (!mapOpen && !galleryOpen && routeOpen && e.key === 'Escape') {
    if (typeof e.preventDefault === 'function') e.preventDefault();
    if (typeof e.stopPropagation === 'function') e.stopPropagation();
    closeRouteTimelineModal();
    return;
  }
  if (!mapOpen && !galleryOpen) return;
  const active = (typeof document !== 'undefined' && document.activeElement) ? document.activeElement : null;
  if (isEditableFocusTarget(e.target) || isEditableFocusTarget(active)) return;
  if (e.key === 'Escape') {
    if (typeof e.preventDefault === 'function') e.preventDefault();
    if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation();
    if (typeof e.stopPropagation === 'function') e.stopPropagation();
    if (mapOpen && typeof closeExpandedDiaryMapModal === 'function') {
      closeExpandedDiaryMapModal();
    } else if (galleryOpen) {
      closeImagePreviewModal();
    }
    return;
  }
  if (mapOpen || !galleryOpen) return;
  if (imageGalleryState.items.length <= 1) return;
  if (e.key === 'ArrowLeft') {
    if (typeof e.preventDefault === 'function') e.preventDefault();
    stepImageGallery(-1);
  } else if (e.key === 'ArrowRight') {
    if (typeof e.preventDefault === 'function') e.preventDefault();
    stepImageGallery(1);
  }
}

let imageGalleryListenersInstalled = false;
function installImageGalleryListeners() {
  if (imageGalleryListenersInstalled || typeof document === 'undefined') return;
  imageGalleryListenersInstalled = true;

  if (typeof document.addEventListener === 'function') {
    document.addEventListener('keydown', handleImageGalleryKeydown, true);
  }

  const stage = document.getElementById('preview-stage');
  if (!stage || typeof stage.addEventListener !== 'function') return;

  let startX = 0;
  let startY = 0;
  let lastX = 0;
  let lastY = 0;
  let tracking = false;
  let multiTouch = false;
  let swipingHoriz = false;

  stage.addEventListener('touchstart', (e) => {
    if (!isImageGalleryOpen()) return;
    if (!e.touches || e.touches.length !== 1) {
      multiTouch = true;
      tracking = false;
      return;
    }
    const t = e.touches[0];
    startX = t.clientX;
    startY = t.clientY;
    lastX = t.clientX;
    lastY = t.clientY;
    tracking = true;
    multiTouch = false;
    swipingHoriz = false;
  }, { passive: true });

  stage.addEventListener('touchmove', (e) => {
    if (!tracking || !isImageGalleryOpen()) return;
    if (!e.touches || e.touches.length !== 1) {
      multiTouch = true;
      tracking = false;
      return;
    }
    const zoomScale = (typeof window !== 'undefined' && window.visualViewport && typeof window.visualViewport.scale === 'number')
      ? window.visualViewport.scale
      : 1;
    if (zoomScale > 1.05) return;
    const t = e.touches[0];
    lastX = t.clientX;
    lastY = t.clientY;
    const absX = Math.abs(lastX - startX);
    const absY = Math.abs(lastY - startY);
    if (absX > 12 && absX > absY * 1.3) {
      swipingHoriz = true;
      if (e.cancelable && typeof e.preventDefault === 'function') {
        e.preventDefault();
      }
    }
  }, { passive: false });

  const finishSwipe = () => {
    if (!tracking && !swipingHoriz) {
      multiTouch = false;
      return;
    }
    const zoomScale = (typeof window !== 'undefined' && window.visualViewport && typeof window.visualViewport.scale === 'number')
      ? window.visualViewport.scale
      : 1;
    const movedHoriz = swipingHoriz || Math.abs(lastX - startX) >= 16;
    if (movedHoriz) {
      imageGalleryState.suppressBackdropClickUntil = Date.now() + GALLERY_SWIPE_CLICK_SUPPRESS_MS;
    }
    const dir = evaluateGallerySwipe({
      startX,
      startY,
      endX: lastX,
      endY: lastY,
      multiTouch,
      zoomScale,
    });
    tracking = false;
    multiTouch = false;
    swipingHoriz = false;
    if (dir !== 0) {
      stepImageGallery(dir);
    }
  };

  stage.addEventListener('touchend', finishSwipe, { passive: true });
  stage.addEventListener('touchcancel', () => {
    tracking = false;
    multiTouch = false;
    swipingHoriz = false;
  }, { passive: true });
}


function closeModals(force = false) {
  if (!force) {
    const watchModal = document.getElementById('modal-watch');
    if (watchModal && watchModal.classList.contains('open') && typeof hasUnsavedWatchModalChanges === 'function' && hasUnsavedWatchModalChanges()) {
      if (!confirm('編集中の未保存内容があります。破棄して閉じますか？')) return;
    }
    const diaryModal = document.getElementById('modal-diary');
    if (diaryModal && diaryModal.classList.contains('open') && typeof hasUnsavedDiaryModalChanges === 'function' && hasUnsavedDiaryModalChanges()) {
      if (!confirm('編集中の未保存内容があります。破棄して閉じますか？')) return;
      if (typeof clearDiaryAutoDraft === 'function') clearDiaryAutoDraft();
    }
  }
  watchEditSnapshot = null;
  diaryEditSnapshot = null;
  imageGalleryState.renderSeq++;
  if (typeof destroyGalleryDiaryMap === 'function') destroyGalleryDiaryMap();
  if (typeof destroyExpandedDiaryMap === 'function') destroyExpandedDiaryMap();
  if (typeof destroyRouteTimelineMap === 'function') destroyRouteTimelineMap();
  if (!force && typeof clearPendingOsmQueueItems === 'function') {
    clearPendingOsmQueueItems();
  }
  document.querySelectorAll('.modal-backdrop.open').forEach(m => m.classList.remove('open'));
  if (typeof resetBodyEditorExpand === 'function') resetBodyEditorExpand();
  if (typeof syncDetailMapModalOcclusion === 'function') syncDetailMapModalOcclusion();
  if (typeof syncActiveDetailNavButtons === 'function') syncActiveDetailNavButtons();
  if (typeof updateAllFixedActionBarPositions === 'function') {
    updateAllFixedActionBarPositions();
  }
}

// ============================================================
// 3-74: 詳細ビュー前後記事移動UI・世代管理・PCキーボード制御
// ============================================================
let detailViewGeneration = 0;

function bumpDetailViewGeneration() {
  detailViewGeneration++;
  return detailViewGeneration;
}

function isDetailNavigationLocked() {
  if (typeof activeInlineEdit !== 'undefined' && activeInlineEdit !== null) return true;
  if (typeof document === 'undefined') return false;
  const dModal = document.getElementById('modal-diary');
  const wModal = document.getElementById('modal-watch');
  if (dModal && dModal.classList && dModal.classList.contains('open')) return true;
  if (wModal && wModal.classList && wModal.classList.contains('open')) return true;
  return false;
}

function findDetailArticleIndex(list, currentItem) {
  if (!Array.isArray(list) || !currentItem) return -1;
  const rowNum = Number(currentItem.row || 0);
  const idStr = String(currentItem.id || '');
  return list.findIndex(x => (rowNum > 0 && Number(x.row) === rowNum) || (idStr && String(x.id) === idStr));
}

function buildDetailNavControlsHtml(type, list, currentItem) {
  const arr = Array.isArray(list) ? list : [];
  const idx = findDetailArticleIndex(arr, currentItem);
  const total = arr.length;
  const locked = isDetailNavigationLocked();
  const prevDisabled = locked || idx <= 0;
  const nextDisabled = locked || idx < 0 || idx >= total - 1;
  const prevTitle = idx > 0
    ? sanitizeDisplayText(arr[idx - 1].title || arr[idx - 1].date || '前の記事')
    : '前の記事はありません';
  const nextTitle = (idx >= 0 && idx < total - 1)
    ? sanitizeDisplayText(arr[idx + 1].title || arr[idx + 1].date || '次の記事')
    : '次の記事はありません';
  const posLabel = idx >= 0 ? `${idx + 1} / ${total}` : `- / ${total}`;
  const fnName = type === 'diary' ? 'navigateDiaryDetail' : 'navigateWatchDetail';
  return `<div class="detail-nav-group" role="navigation" aria-label="前後記事移動">
    <button type="button" class="detail-nav-btn" id="${type}-detail-prev" onclick="${fnName}(-1)" ${prevDisabled ? 'disabled' : ''} title="前へ: ${esc(prevTitle)}" aria-label="前の記事へ">‹ 前へ</button>
    <span class="detail-nav-pos" id="${type}-detail-pos">${posLabel}</span>
    <button type="button" class="detail-nav-btn" id="${type}-detail-next" onclick="${fnName}(1)" ${nextDisabled ? 'disabled' : ''} title="次へ: ${esc(nextTitle)}" aria-label="次の記事へ">次へ ›</button>
  </div>`;
}

function syncActiveDetailNavButtons() {
  if (typeof activeDetailView === 'undefined' || !activeDetailView) return;
  const type = activeDetailView.type;
  if (type !== 'diary' && type !== 'watch') return;
  const prevBtn = document.getElementById(`${type}-detail-prev`);
  const nextBtn = document.getElementById(`${type}-detail-next`);
  if (!prevBtn || !nextBtn) return;
  const list = type === 'diary'
    ? (typeof getVisibleDiaryList === 'function' ? getVisibleDiaryList() : [])
    : (typeof getVisibleWatchList === 'function' ? getVisibleWatchList() : []);
  const idx = findDetailArticleIndex(list, activeDetailView);
  const locked = isDetailNavigationLocked();
  prevBtn.disabled = locked || idx <= 0;
  nextBtn.disabled = locked || idx < 0 || idx >= list.length - 1;
}

function isTopLevelDetailViewForKeyNav() {
  if (typeof activeDetailView === 'undefined' || !activeDetailView) return false;
  if (activeDetailView.type !== 'diary' && activeDetailView.type !== 'watch') return false;
  if (typeof isImageGalleryOpen === 'function' && isImageGalleryOpen()) return false;
  if (typeof isExpandedDiaryMapOpen === 'function' && isExpandedDiaryMapOpen()) return false;
  if (typeof document !== 'undefined') {
    if (typeof document.querySelectorAll === 'function' && document.querySelectorAll('.modal-backdrop.open').length > 0) {
      return false;
    }
    const modalIds = [
      'modal-image', 'modal-diary-map', 'modal-diary-route-timeline', 'modal-conflict',
      'modal-diary', 'modal-watch', 'modal-wiki-candidates',
      'modal-cross-search', 'modal-changelog', 'modal-osm-register', 'modal-watch-tags',
    ];
    for (const id of modalIds) {
      const el = document.getElementById(id);
      if (el && el.classList && el.classList.contains('open')) return false;
    }
  }
  if (isDetailNavigationLocked()) return false;
  return true;
}

function handleDetailArticleKeydown(e) {
  if (!e || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
  const active = (typeof document !== 'undefined' && document.activeElement) ? document.activeElement : null;
  if (isEditableFocusTarget(e.target) || isEditableFocusTarget(active)) return;
  if (!isTopLevelDetailViewForKeyNav()) return;
  if (typeof e.preventDefault === 'function') e.preventDefault();
  const delta = e.key === 'ArrowLeft' ? -1 : 1;
  if (activeDetailView.type === 'diary' && typeof navigateDiaryDetail === 'function') {
    navigateDiaryDetail(delta);
  } else if (activeDetailView.type === 'watch' && typeof navigateWatchDetail === 'function') {
    navigateWatchDetail(delta);
  }
}

let detailArticleKeyListenerInstalled = false;
function installDetailArticleKeyListener() {
  if (detailArticleKeyListenerInstalled || typeof document === 'undefined' || typeof document.addEventListener !== 'function') return;
  detailArticleKeyListenerInstalled = true;
  document.addEventListener('keydown', handleDetailArticleKeydown);
}

