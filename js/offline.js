// ============================================================
// 3-73: ライフログ全体オフライン基盤（IndexedDB統一・送信キュー・写真保持・競合解決）
// ============================================================

const OFFLINE_DB_NAME = 'lifelog_offline_db_v1';
const OFFLINE_DB_VERSION = 1;
const OFFLINE_PHOTO_MAX_COUNT = 20;
const OFFLINE_PHOTO_MAX_BYTES = 20 * 1024 * 1024; // 20MB
const OFFLINE_CACHE_DIARY_LIMIT = 50;
const OFFLINE_CACHE_WATCH_LIMIT = 50;

let offlineDbPromise = null;
let isFlushingOfflineQueue = false;
let activeConflictQueueId = null;

// IndexedDB が使えない環境（Nodeテスト等）向けインメモリフォールバック
const memoryOfflineStore = {
  cache: new Map(),
  queue: new Map(),
  photos: new Map(),
};

function resetOfflineStoreForTest() {
  memoryOfflineStore.cache.clear();
  memoryOfflineStore.queue.clear();
  memoryOfflineStore.photos.clear();
  offlineDbPromise = null;
  isFlushingOfflineQueue = false;
  activeConflictQueueId = null;
}

function hasNativeIndexedDb() {
  return typeof indexedDB !== 'undefined' && indexedDB && typeof indexedDB.open === 'function';
}

function openOfflineDb() {
  if (!hasNativeIndexedDb()) return Promise.resolve(null);
  if (offlineDbPromise) return offlineDbPromise;
  offlineDbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(OFFLINE_DB_NAME, OFFLINE_DB_VERSION);
      req.onupgradeneeded = (event) => {
        const db = event.target.result;
        if (!db.objectStoreNames.contains('cache')) {
          db.createObjectStore('cache', { keyPath: 'key' });
        }
        if (!db.objectStoreNames.contains('queue')) {
          db.createObjectStore('queue', { keyPath: 'queueId' });
        }
        if (!db.objectStoreNames.contains('photos')) {
          db.createObjectStore('photos', { keyPath: 'photoId' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch (_) {
      resolve(null);
    }
  });
  return offlineDbPromise;
}

async function idbGet(storeName, key) {
  const db = await openOfflineDb();
  if (!db) return memoryOfflineStore[storeName].get(key) || null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(storeName, 'readonly');
      const req = tx.objectStore(storeName).get(key);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(memoryOfflineStore[storeName].get(key) || null);
    } catch (_) {
      resolve(memoryOfflineStore[storeName].get(key) || null);
    }
  });
}

async function idbPut(storeName, value, keyField) {
  const k = value && value[keyField];
  if (k !== undefined) memoryOfflineStore[storeName].set(k, value);
  const db = await openOfflineDb();
  if (!db) return value;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(storeName, 'readwrite');
      tx.objectStore(storeName).put(value);
      tx.oncomplete = () => resolve(value);
      tx.onerror = () => resolve(value);
    } catch (_) {
      resolve(value);
    }
  });
}

async function idbDelete(storeName, key) {
  memoryOfflineStore[storeName].delete(key);
  const db = await openOfflineDb();
  if (!db) return;
  await new Promise((resolve) => {
    try {
      const tx = db.transaction(storeName, 'readwrite');
      tx.objectStore(storeName).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch (_) {
      resolve();
    }
  });
}

async function idbGetAll(storeName) {
  const db = await openOfflineDb();
  if (!db) return Array.from(memoryOfflineStore[storeName].values());
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(storeName, 'readonly');
      const req = tx.objectStore(storeName).getAll();
      req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
      req.onerror = () => resolve(Array.from(memoryOfflineStore[storeName].values()));
    } catch (_) {
      resolve(Array.from(memoryOfflineStore[storeName].values()));
    }
  });
}

function isAppOffline() {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

function isNetworkLikeError(err) {
  if (isAppOffline()) return true;
  const msg = String((err && err.message) || err || '').toLowerCase();
  return msg.includes('failed to fetch')
    || msg.includes('networkerror')
    || msg.includes('load failed')
    || msg.includes('タイムアウト')
    || msg.includes('timeout')
    || msg.includes('abort')
    || msg.includes('offline')
    || msg.includes('ネットワーク');
}

function formatSyncTimeShort(tsMs) {
  if (!tsMs) return '--/-- --:--';
  const dt = new Date(Number(tsMs));
  if (isNaN(dt.getTime())) return '--/-- --:--';
  const mm = String(dt.getMonth() + 1).padStart(2, '0');
  const dd = String(dt.getDate()).padStart(2, '0');
  const hh = String(dt.getHours()).padStart(2, '0');
  const mi = String(dt.getMinutes()).padStart(2, '0');
  return `${mm}/${dd} ${hh}:${mi}`;
}

function estimateBase64Bytes(b64) {
  const s = String(b64 || '');
  return s ? Math.ceil(s.length * 0.75) : 0;
}

function makeOfflineTargetKey(kind, row, id, tempId) {
  if (tempId) return `${kind}:temp:${tempId}`;
  if (id !== undefined && id !== null && String(id).trim() !== '' && !String(id).startsWith('temp-')) {
    return `${kind}:id:${String(id)}`;
  }
  if (row && Number(row) > 0) return `${kind}:row:${Number(row)}`;
  return `${kind}:new:${Date.now()}`;
}

async function getOfflineQueueItems() {
  const list = await idbGetAll('queue');
  return list.sort((a, b) => Number(a.seq || 0) - Number(b.seq || 0) || Number(a.createdAt || 0) - Number(b.createdAt || 0));
}

function getOfflineCacheVersion() {
  return (typeof APP_VERSION === 'string' && APP_VERSION) ? APP_VERSION : 'unknown';
}

async function getOfflineCacheEntry(kind, opts = {}) {
  const entry = await idbGet('cache', kind);
  if (!entry) return null;
  const curVer = getOfflineCacheVersion();
  const cachedVer = String(entry.appVersion || '');
  if (cachedVer !== curVer) {
    // 3-83: バージョン不一致のキャッシュはオンライン時に無効化（通信失敗・オフライン時のみフォールバック維持）
    if (!opts.allowStaleOnOffline && !isAppOffline()) {
      await idbDelete('cache', kind);
      return null;
    }
  }
  return entry;
}

async function clearOfflineCacheOnly() {
  // 送信キュー（queue）や未送信写真（photos）は保護し、閲覧キャッシュ（cache）のみ無効化
  await Promise.all([
    idbDelete('cache', 'diary'),
    idbDelete('cache', 'watch'),
  ]);
}

async function invalidateStaleOfflineCacheOnVersionMismatch() {
  if (isAppOffline()) return { invalidated: [] };
  const curVer = getOfflineCacheVersion();
  const all = await idbGetAll('cache');
  const invalidated = [];
  for (const item of all) {
    if (!item || !item.key) continue;
    if (String(item.appVersion || '') !== curVer) {
      await idbDelete('cache', item.key);
      invalidated.push(item.key);
    }
  }
  return { invalidated };
}

async function saveOfflineCache(kind, payload) {
  const prevRaw = await idbGet('cache', kind);
  const curVer = getOfflineCacheVersion();
  const prev = (prevRaw && String(prevRaw.appVersion || '') === curVer) ? prevRaw : {};
  const entries = Array.isArray(payload.entries) ? payload.entries : (prev.entries || []);
  let trimmedEntries = entries;
  if (kind === 'diary') {
    trimmedEntries = entries.slice(0, OFFLINE_CACHE_DIARY_LIMIT);
  } else if (kind === 'watch') {
    const inProgress = entries.filter(x => x && x.status === '進行中');
    const others = entries.filter(x => x && x.status !== '進行中');
    const seen = new Set();
    const combined = [];
    for (const item of [...inProgress, ...others]) {
      const k = `${item.row || ''}:${item.id || ''}`;
      if (seen.has(k)) continue;
      seen.add(k);
      combined.push(item);
      if (combined.length >= OFFLINE_CACHE_WATCH_LIMIT && item.status !== '進行中') break;
    }
    trimmedEntries = combined;
  }
  const next = {
    ...prev,
    ...payload,
    key: kind,
    appVersion: curVer,
    entries: trimmedEntries,
    lastSyncedAt: payload.lastSyncedAt || Date.now(),
  };
  await idbPut('cache', next, 'key');
  return next;
}

function getPendingTargetKeysSet(queueItems, kind) {
  const keys = new Set();
  (queueItems || []).forEach(q => {
    if (!q || (kind && q.kind !== kind)) return;
    if (q.targetKey) keys.add(q.targetKey);
    if (q.localTempId) keys.add(`${q.kind}:temp:${q.localTempId}`);
    if (q.id) keys.add(`${q.kind}:id:${String(q.id)}`);
    if (q.row && Number(q.row) > 0) keys.add(`${q.kind}:row:${Number(q.row)}`);
  });
  return keys;
}

/**
 * クロスレビュー補足仕様：送信キューに残っている項目はサーバー版で上書きせず楽観的編集を保護する。
 */
function mergeEntriesWithPendingQueue(kind, serverEntries, queueItems) {
  const list = Array.isArray(serverEntries) ? serverEntries.map(x => ({ ...x })) : [];
  const pending = (queueItems || []).filter(q => q && q.kind === kind);
  if (pending.length === 0) return list;

  pending.forEach(q => {
    const opt = q.optimisticEntry ? { ...q.optimisticEntry, _pendingSync: true } : null;
    if (!opt) return;
    const matchIdx = list.findIndex(item => {
      if (q.localTempId && String(item.id) === String(q.localTempId)) return true;
      if (q.id && !String(q.id).startsWith('temp-') && String(item.id) === String(q.id)) return true;
      if (q.row && Number(q.row) > 0 && Number(item.row) === Number(q.row)) return true;
      return false;
    });
    if (matchIdx >= 0) {
      list[matchIdx] = { ...list[matchIdx], ...opt, _pendingSync: true };
    } else {
      list.unshift(opt);
    }
  });
  return list;
}

async function getOfflinePhotoStats() {
  const all = await idbGetAll('photos');
  let totalBytes = 0;
  all.forEach(p => {
    totalBytes += Number((p && p.bytes) || estimateBase64Bytes(p && p.base64));
  });
  return { count: all.length, totalBytes, items: all };
}

function normalizeOfflinePhotoTs(rawTs) {
  if (rawTs === null || rawTs === undefined || rawTs === '' || rawTs === false) return null;
  if (typeof rawTs === 'number') {
    return isFinite(rawTs) && rawTs > 0 ? rawTs : null;
  }
  const s = String(rawTs).trim();
  if (!s || s === '0') return null;
  if (/^\d+$/.test(s)) {
    const n = Number(s);
    return isFinite(n) && n > 0 ? n : null;
  }
  return s;
}

async function storeOfflinePhotosForQueue(queueId, photos) {
  const arr = Array.isArray(photos) ? photos : [];
  if (arr.length === 0) return { ok: true, photoIds: [] };
  const stats = await getOfflinePhotoStats();
  let addBytes = 0;
  arr.forEach(p => {
    addBytes += estimateBase64Bytes(p && p.base64);
  });
  const nextCount = stats.count + arr.length;
  const nextBytes = stats.totalBytes + addBytes;
  if (nextCount > OFFLINE_PHOTO_MAX_COUNT || nextBytes > OFFLINE_PHOTO_MAX_BYTES) {
    return {
      ok: false,
      limitExceeded: true,
      count: nextCount,
      totalBytes: nextBytes,
      message: 'オフライン写真の上限（20枚/20MB）に達しました。テキストのみ保存するか、オンライン復帰後に写真を追加してください',
    };
  }
  const photoIds = [];
  for (let i = 0; i < arr.length; i++) {
    const p = arr[i];
    if (!p || !p.base64) continue;
    const photoId = `photo_${Date.now()}_${Math.random().toString(36).slice(2, 8)}_${i}`;
    const bytes = estimateBase64Bytes(p.base64);
    await idbPut('photos', {
      photoId,
      queueId,
      name: String(p.name || `photo_${i + 1}.jpg`),
      base64: p.base64,
      ts: normalizeOfflinePhotoTs(p.ts),
      bytes,
    }, 'photoId');
    photoIds.push(photoId);
  }
  return { ok: true, photoIds };
}

async function deleteOfflinePhotosByIds(photoIds) {
  if (!Array.isArray(photoIds)) return;
  for (const pid of photoIds) {
    await idbDelete('photos', pid);
  }
}

async function enqueueOfflineOperation(op) {
  const existingQueue = await getOfflineQueueItems();
  const targetKey = op.targetKey || makeOfflineTargetKey(op.kind, op.row, op.id, op.localTempId);

  // 同一項目の「作成→編集」または「編集→再編集」がキューにある場合はペイロードをマージ
  const sameAddIdx = existingQueue.findIndex(q =>
    q.kind === op.kind
    && q.status !== 'conflict'
    && (q.action === 'addDiary' || q.action === 'addWatch')
    && (q.targetKey === targetKey || (op.localTempId && q.localTempId === op.localTempId))
  );
  if (sameAddIdx >= 0 && (op.action === 'updateDiary' || op.action === 'updateWatch' || op.action === 'updateWatchFull')) {
    const prevQ = existingQueue[sameAddIdx];
    const mergedPayload = { ...prevQ.payload, ...op.payload };
    // add用なのでrow/idの仮値は除去しclientRequestIdは維持
    delete mergedPayload.row;
    if (String(mergedPayload.id || '').startsWith('temp-')) delete mergedPayload.id;
    mergedPayload.clientRequestId = prevQ.clientRequestId;
    const mergedPhotoIds = [...(prevQ.photoIds || []), ...(op.photoIds || [])];
    const updatedQ = {
      ...prevQ,
      payload: mergedPayload,
      photoIds: mergedPhotoIds,
      optimisticEntry: op.optimisticEntry ? { ...(prevQ.optimisticEntry || {}), ...op.optimisticEntry, _pendingSync: true } : prevQ.optimisticEntry,
    };
    await idbPut('queue', updatedQ, 'queueId');
    await renderOfflineStatusBar();
    return updatedQ;
  }

  const maxSeq = existingQueue.reduce((m, q) => Math.max(m, Number(q.seq || 0)), 0);
  const queueId = op.queueId || `q_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const item = {
    queueId,
    seq: maxSeq + 1,
    kind: op.kind,
    action: op.action,
    clientRequestId: op.clientRequestId || (op.payload && op.payload.clientRequestId) || generateClientRequestId(),
    targetKey,
    localTempId: op.localTempId || '',
    row: op.row || 0,
    id: op.id || '',
    baseUpdatedAt: op.baseUpdatedAt || '',
    payload: { ...(op.payload || {}) },
    photoIds: Array.isArray(op.photoIds) ? op.photoIds : [],
    optimisticEntry: op.optimisticEntry ? { ...op.optimisticEntry, _pendingSync: true } : null,
    createdAt: Date.now(),
    status: 'pending',
    lastError: '',
    conflictServerEntry: null,
  };
  await idbPut('queue', item, 'queueId');
  await renderOfflineStatusBar();
  return item;
}

function applySavedEntryToLocalState(kind, entry, tempKey) {
  if (!entry) return;
  if (kind === 'diary' && typeof diaryData !== 'undefined') {
    const idx = diaryData.findIndex(x =>
      (tempKey && String(x.id) === String(tempKey))
      || (entry.row && Number(x.row) === Number(entry.row))
      || (entry.id && String(x.id) === String(entry.id))
    );
    if (idx >= 0) diaryData[idx] = entry;
    else diaryData.unshift(entry);
    if (typeof renderDiary === 'function') renderDiary();
    if (typeof activeDetailView !== 'undefined' && activeDetailView && activeDetailView.type === 'diary'
        && (Number(activeDetailView.row) === Number(entry.row) || String(activeDetailView.id) === String(entry.id))
        && typeof renderDiaryDetailView === 'function') {
      renderDiaryDetailView(entry);
    }
    saveOfflineCache('diary', { entries: diaryData });
  } else if (kind === 'watch' && typeof watchData !== 'undefined') {
    const idx = watchData.findIndex(x =>
      (tempKey && String(x.id) === String(tempKey))
      || (entry.row && Number(x.row) === Number(entry.row))
      || (entry.id && String(x.id) === String(entry.id))
    );
    if (idx >= 0) watchData[idx] = entry;
    else watchData.unshift(entry);
    if (typeof renderWatch === 'function') renderWatch();
    if (typeof activeDetailView !== 'undefined' && activeDetailView && activeDetailView.type === 'watch'
        && (Number(activeDetailView.row) === Number(entry.row) || String(activeDetailView.id) === String(entry.id))
        && typeof renderWatchDetailView === 'function') {
      renderWatchDetailView(entry);
    }
    saveOfflineCache('watch', { entries: watchData });
  }
}

async function renderOfflineStatusBar() {
  if (typeof document === 'undefined') return;
  const bar = document.getElementById('offline-status-bar');
  const msgEl = document.getElementById('offline-status-msg');
  const retryBtn = document.getElementById('btn-offline-retry');
  const conflictBtn = document.getElementById('btn-offline-conflict');
  if (!bar || !msgEl) return;

  const offline = isAppOffline();
  const queue = await getOfflineQueueItems();
  const conflictItem = queue.find(q => q.status === 'conflict');
  const pendingCount = queue.length;

  syncOfflineDisabledUiState();

  if (!offline && pendingCount === 0) {
    bar.classList.remove('show', 'is-offline', 'has-conflict');
    return;
  }

  let cacheTs = 0;
  const dCache = await getOfflineCacheEntry('diary');
  const wCache = await getOfflineCacheEntry('watch');
  cacheTs = Math.max(Number((dCache && dCache.lastSyncedAt) || 0), Number((wCache && wCache.lastSyncedAt) || 0));
  const syncLabel = cacheTs ? formatSyncTimeShort(cacheTs) : '未同期';

  const parts = [];
  if (offline) {
    parts.push(`📡 オフライン中（最終同期: ${syncLabel}）・検索/削除はオンライン時のみ利用可`);
  }
  if (pendingCount > 0) {
    parts.push(`📤 未送信 ${pendingCount}件`);
  }
  if (conflictItem) {
    parts.push('⚠️ 競合あり');
  }
  msgEl.textContent = parts.join(' ｜ ');

  bar.classList.add('show');
  bar.classList.toggle('is-offline', offline);
  bar.classList.toggle('has-conflict', Boolean(conflictItem));

  if (retryBtn) {
    retryBtn.style.display = pendingCount > 0 && !conflictItem ? 'inline-block' : 'none';
    retryBtn.disabled = isFlushingOfflineQueue;
  }
  if (conflictBtn) {
    conflictBtn.style.display = conflictItem ? 'inline-block' : 'none';
    conflictBtn.onclick = conflictItem ? () => openConflictResolutionModal(conflictItem) : null;
  }
}

function syncOfflineDisabledUiState() {
  if (typeof document === 'undefined') return;
  const offline = isAppOffline();
  const delDiary = document.getElementById('btn-delete-diary');
  const delWatch = document.getElementById('btn-delete-watch');
  [delDiary, delWatch].forEach(btn => {
    if (!btn) return;
    btn.disabled = offline;
    btn.title = offline ? 'オフライン中は削除できません（オンライン時のみ利用可）' : '';
  });
}

async function uploadQueueItemPhotos(item) {
  if (!Array.isArray(item.photoIds) || item.photoIds.length === 0) return [];
  const uploaded = [];
  const dateStr = (item.payload && item.payload.date) || getLocalTodayIso();
  for (const pid of item.photoIds) {
    const pRec = await idbGet('photos', pid);
    if (!pRec || !pRec.base64) continue;
    const retainedTs = normalizeOfflinePhotoTs(pRec.ts);
    const upRes = await apiPost('uploadDiaryPhoto', {
      date: dateStr,
      clientRequestId: pid,
      photo: { name: pRec.name, base64: pRec.base64, ts: retainedTs },
    });
    if (!upRes || !upRes.ok || !upRes.fileId) {
      throw new Error((upRes && upRes.error) || 'オフライン写真のアップロードに失敗しました');
    }
    uploaded.push({
      fileId: upRes.fileId,
      name: upRes.name,
      url: upRes.url,
      ts: upRes.ts !== undefined ? upRes.ts : retainedTs,
    });
  }
  return uploaded;
}

async function propagateRealIdToSubsequentQueue(completedItem, savedEntry) {
  if (!savedEntry || !completedItem.localTempId) return;
  const all = await getOfflineQueueItems();
  for (const nextItem of all) {
    if (nextItem.queueId === completedItem.queueId) continue;
    if (nextItem.localTempId === completedItem.localTempId || nextItem.targetKey === completedItem.targetKey) {
      nextItem.row = savedEntry.row;
      nextItem.id = savedEntry.id;
      nextItem.baseUpdatedAt = savedEntry.updatedAt || '';
      nextItem.payload = {
        ...(nextItem.payload || {}),
        row: savedEntry.row,
        id: savedEntry.id,
        baseUpdatedAt: savedEntry.updatedAt || '',
      };
      await idbPut('queue', nextItem, 'queueId');
    }
  }
}

async function flushOfflineQueue(opts = {}) {
  if (isFlushingOfflineQueue) return { skipped: true };
  if (isAppOffline() && !opts.forceAttempt) {
    await renderOfflineStatusBar();
    return { offline: true };
  }
  const queue = await getOfflineQueueItems();
  if (queue.length === 0) {
    await renderOfflineStatusBar();
    return { empty: true };
  }
  const existingConflict = queue.find(q => q.status === 'conflict');
  if (existingConflict) {
    await renderOfflineStatusBar();
    if (opts.manual || opts.openConflict) openConflictResolutionModal(existingConflict);
    return { conflict: true, item: existingConflict };
  }

  isFlushingOfflineQueue = true;
  await renderOfflineStatusBar();
  let sentCount = 0;

  try {
    for (const item of queue) {
      const uploadedPhotos = await uploadQueueItemPhotos(item);
      const sendPayload = {
        ...(item.payload || {}),
        clientRequestId: item.clientRequestId,
      };
      if (item.baseUpdatedAt && sendPayload.baseUpdatedAt === undefined) {
        sendPayload.baseUpdatedAt = item.baseUpdatedAt;
      }
      if (uploadedPhotos.length > 0) {
        sendPayload.uploadedPhotos = [...(sendPayload.uploadedPhotos || []), ...uploadedPhotos];
        sendPayload.photos = [];
      }

      const res = await apiPost(item.action, sendPayload);
      if (res && res.conflict) {
        item.status = 'conflict';
        item.conflictServerEntry = res.serverEntry || null;
        await idbPut('queue', item, 'queueId');
        await renderOfflineStatusBar();
        openConflictResolutionModal(item);
        return { conflict: true, item, sentCount };
      }
      if (!res || !res.ok) {
        throw new Error((res && res.error) || '同期に失敗しました');
      }

      const savedEntry = res.entry || (item.kind === 'watch' && res.title ? res : null);
      await deleteOfflinePhotosByIds(item.photoIds);
      await idbDelete('queue', item.queueId);
      if (savedEntry) {
        await propagateRealIdToSubsequentQueue(item, savedEntry);
        applySavedEntryToLocalState(item.kind, savedEntry, item.localTempId);
      }
      sentCount++;
    }
    if (sentCount > 0 && typeof showToast === 'function') {
      showToast(`未送信データ ${sentCount}件を同期しました`, 'success', null, 2800);
    }
    return { ok: true, sentCount };
  } catch (err) {
    if (opts.manual && typeof showToast === 'function') {
      showToast(`同期できませんでした: ${(err && err.message) || err}`, 'error', () => flushOfflineQueue({ manual: true }), 0);
    }
    return { ok: false, error: (err && err.message) || String(err), sentCount };
  } finally {
    isFlushingOfflineQueue = false;
    await renderOfflineStatusBar();
  }
}

function summarizeConflictEntry(kind, entry) {
  if (!entry) return '(情報なし)';
  if (kind === 'diary') {
    const loc = entry.location ? `\n場所: ${String(entry.location).replace(/\n+/g, ', ')}` : '';
    return `日付: ${entry.date || ''} ${entry.time || ''}\nタイトル: ${entry.title || '(無題)'}${loc}\n本文:\n${entry.body || ''}`;
  }
  return `タイトル: ${entry.title || '(無題)'}\nステータス: ${entry.status || ''} / 評価: ${entry.rating || '-'}\n本文:\n${entry.memo || ''}`;
}

function openConflictResolutionModal(queueItem) {
  if (!queueItem) return;
  activeConflictQueueId = queueItem.queueId;
  if (typeof document === 'undefined') return;
  const modal = document.getElementById('modal-conflict');
  if (!modal) return;
  const serverEntry = queueItem.conflictServerEntry || {};
  const titleEl = document.getElementById('conflict-item-title');
  const timeEl = document.getElementById('conflict-server-time');
  const mineEl = document.getElementById('conflict-mine-preview');
  const serverEl = document.getElementById('conflict-server-preview');

  const itemTitle = (queueItem.payload && queueItem.payload.title) || serverEntry.title || '(無題)';
  if (titleEl) titleEl.textContent = itemTitle;
  if (timeEl) timeEl.textContent = `サーバー最終更新: ${serverEntry.updatedAt || '不明'}`;
  if (mineEl) mineEl.textContent = summarizeConflictEntry(queueItem.kind, queueItem.payload);
  if (serverEl) serverEl.textContent = summarizeConflictEntry(queueItem.kind, serverEntry);

  modal.classList.add('open');
}

function closeConflictResolutionModal() {
  activeConflictQueueId = null;
  if (typeof document === 'undefined') return;
  const modal = document.getElementById('modal-conflict');
  if (modal) modal.classList.remove('open');
}

async function resolveConflictOverwriteMine() {
  if (!activeConflictQueueId) return;
  const item = await idbGet('queue', activeConflictQueueId);
  if (!item) { closeConflictResolutionModal(); return; }
  const btn = document.getElementById('btn-conflict-overwrite');
  if (btn) btn.disabled = true;
  try {
    const uploadedPhotos = await uploadQueueItemPhotos(item);
    const sendPayload = {
      ...(item.payload || {}),
      clientRequestId: item.clientRequestId,
      force: true,
    };
    if (uploadedPhotos.length > 0) {
      sendPayload.uploadedPhotos = [...(sendPayload.uploadedPhotos || []), ...uploadedPhotos];
      sendPayload.photos = [];
    }
    const res = await apiPost(item.action, sendPayload);
    if (!res || !res.ok) throw new Error((res && res.error) || '上書き保存に失敗しました');
    const savedEntry = res.entry || (item.kind === 'watch' && res.title ? res : null);
    await deleteOfflinePhotosByIds(item.photoIds);
    await idbDelete('queue', item.queueId);
    if (savedEntry) {
      await propagateRealIdToSubsequentQueue(item, savedEntry);
      applySavedEntryToLocalState(item.kind, savedEntry, item.localTempId);
    }
    closeConflictResolutionModal();
    if (typeof showToast === 'function') showToast('自分の内容で上書き保存しました', 'success', null, 2500);
    await flushOfflineQueue();
  } catch (err) {
    if (typeof showToast === 'function') showToast(`上書き失敗: ${(err && err.message) || err}`, 'error', null, 4000);
  } finally {
    if (btn) btn.disabled = false;
    await renderOfflineStatusBar();
  }
}

async function resolveConflictAdoptServer() {
  if (!activeConflictQueueId) return;
  const item = await idbGet('queue', activeConflictQueueId);
  if (!item) { closeConflictResolutionModal(); return; }

  const mineText = summarizeConflictEntry(item.kind, item.payload);
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(mineText);
    }
  } catch (_) {}

  const serverEntry = item.conflictServerEntry;
  await deleteOfflinePhotosByIds(item.photoIds);
  await idbDelete('queue', item.queueId);
  if (serverEntry) {
    applySavedEntryToLocalState(item.kind, serverEntry, item.localTempId);
  }
  closeConflictResolutionModal();
  if (typeof showToast === 'function') {
    showToast('サーバー版を採用し、自分の入力をクリップボードにコピーしました', 'info', null, 3500);
  }
  await renderOfflineStatusBar();
  await flushOfflineQueue();
}

function showOfflineUnsupportedNotice(featureLabel) {
  if (typeof showToast === 'function') {
    showToast(`📡 ${featureLabel}はオフライン中は利用できません（オンライン復帰後にご利用ください）`, 'info', null, 3200);
  }
}
