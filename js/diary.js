async function loadDiaryData(forceRenderNut, opts = {}) {
  showUnsentDiaryBar();
  const q = document.getElementById('diary-search').value.trim();
  const sort = document.getElementById('diary-sort').value || 'desc';
  const ym = diaryPeriodFilter;
  const offset = Number(opts.offset || 0);
  const append = Boolean(opts.append);

  const params = {
    api: 'diary',
    sort,
    offset: String(offset),
  };
  if (q) {
    params.q = q;
    params.limit = '80';
  } else if (ym) {
    params.ym = ym;
    params.limit = '0';
  } else if (sort === 'asc') {
    params.limit = '80';
  } else {
    // 初期表示：直近3か月分のみ取得して軽量化
    params.months = '3';
    params.limit = '0';
  }
  if (serverLocationHistory.length === 0) params.includeMeta = '1';

  updatePeriodUi('diary', ym, q, sort);
  if (!append) {
    document.getElementById('diary-list').innerHTML = '<div class="loading">日記を読み込んでいます...</div>';
  }

  const applyDiaryOfflineCache = async (offlineReason) => {
    const cache = typeof getOfflineCacheEntry === 'function' ? await getOfflineCacheEntry('diary', { allowStaleOnOffline: true }) : null;
    const queue = typeof getOfflineQueueItems === 'function' ? await getOfflineQueueItems() : [];
    const baseEntries = cache && Array.isArray(cache.entries) ? cache.entries : [];
    if (cache) {
      if (Array.isArray(cache.locationPresets) && cache.locationPresets.length > 0) {
        serverLocationPresets = cache.locationPresets;
      }
      if (Array.isArray(cache.locationHistory) && cache.locationHistory.length > 0) {
        serverLocationHistory = cache.locationHistory;
      }
      if (Array.isArray(cache.yearCounts)) {
        diaryYearCounts = cache.yearCounts;
        renderYearPicker('diary', diaryYearCounts, diaryPeriodFilter);
      }
    }
    diaryData = typeof mergeEntriesWithPendingQueue === 'function'
      ? mergeEntriesWithPendingQueue('diary', baseEntries, queue)
      : baseEntries;
    diaryTotalCount = diaryData.length;
    diaryFilteredCount = diaryData.length;
    diaryHasMore = false;
    diaryDisplayLimit = 80;
    updatePeriodUi('diary', ym, q, sort);
    renderDiary();
    if (forceRenderNut || document.getElementById('view-nutrition').style.display !== 'none') {
      renderNutritionView();
    }
    if (typeof renderOfflineStatusBar === 'function') await renderOfflineStatusBar();
    if (offlineReason && typeof showToast === 'function' && baseEntries.length === 0) {
      showToast('📡 オフライン中です（キャッシュされた日記はありません）', 'info', null, 3000);
    }
  };

  if (typeof isAppOffline === 'function' && isAppOffline()) {
    if ((q || ym) && typeof showOfflineUnsupportedNotice === 'function') {
      showOfflineUnsupportedNotice(q ? 'キーワード検索' : '期間指定検索');
    }
    await applyDiaryOfflineCache(true);
    return;
  }

  let data;
  try {
    data = await apiGet(params);
  } catch (err) {
    if (typeof isNetworkLikeError === 'function' && isNetworkLikeError(err)) {
      await applyDiaryOfflineCache(true);
      return;
    }
    throw err;
  }

  if (Array.isArray(data.locationPresets) && data.locationPresets.length > 0) {
    serverLocationPresets = data.locationPresets;
    saveCachedLocationPresets(serverLocationPresets);
    if (document.getElementById('modal-diary')?.classList.contains('open') && typeof refreshModalLocationSuggestionsIfActive === 'function') {
      refreshModalLocationSuggestionsIfActive();
    }
  }
  if (Array.isArray(data.locationHistory) && data.locationHistory.length > 0) {
    serverLocationHistory = data.locationHistory;
  }
  if (Array.isArray(data.yearCounts)) {
    diaryYearCounts = data.yearCounts;
    renderYearPicker('diary', diaryYearCounts, diaryPeriodFilter);
  }
  diaryTotalCount = Number(data.totalCount || (data.entries || []).length);
  diaryFilteredCount = Number(data.filteredCount !== undefined ? data.filteredCount : (data.entries || []).length);
  diaryHasMore = Boolean(data.hasMore);

  const queue = typeof getOfflineQueueItems === 'function' ? await getOfflineQueueItems() : [];
  if (append) {
    const existingRows = new Set(diaryData.map(x => Number(x.row)));
    (data.entries || []).forEach(e => {
      if (!existingRows.has(Number(e.row))) diaryData.push(e);
    });
  } else {
    diaryDisplayLimit = 80;
    const rawEntries = data.entries || [];
    diaryData = typeof mergeEntriesWithPendingQueue === 'function'
      ? mergeEntriesWithPendingQueue('diary', rawEntries, queue)
      : rawEntries;
    if (!q && !ym && sort === 'desc') {
      healthDiaryData = diaryData.slice();
      if (typeof saveOfflineCache === 'function') {
        await saveOfflineCache('diary', {
          entries: rawEntries,
          yearCounts: data.yearCounts,
          locationPresets: data.locationPresets,
          locationHistory: data.locationHistory,
        });
      }
    }
  }
  updatePeriodUi('diary', ym, q, sort);
  renderDiary();
  if (forceRenderNut || document.getElementById('view-nutrition').style.display !== 'none') {
    renderNutritionView();
  }
  if (document.getElementById('view-sleep')?.style?.display !== 'none' && typeof renderSleepView === 'function') {
    renderSleepView();
  }
  if (document.getElementById('view-exercise')?.style?.display !== 'none' && typeof renderExerciseView === 'function') {
    renderExerciseView();
  }
  if (typeof renderOfflineStatusBar === 'function') await renderOfflineStatusBar();
}

function runDiaryServerQuery() {
  return loadDiaryData(false, { offset: 0, append: false });
}

function stepDiaryYear(delta) {
  const next = stepAvailableYear(diaryPeriodFilter, delta, diaryYearCounts);
  if (!next) return;
  diaryPeriodFilter = next;
  runDiaryServerQuery();
}

function onDiaryYearSelect() {
  const sel = document.getElementById('diary-year-select');
  diaryPeriodFilter = sel ? (sel.value || '') : '';
  const ymEl = document.getElementById('diary-ym');
  if (ymEl) ymEl.value = '';
  runDiaryServerQuery();
}

function stepDiaryMonth(delta) {
  diaryPeriodFilter = shiftMonthStr(diaryPeriodFilter, delta);
  runDiaryServerQuery();
}

function onDiaryYmChange() {
  diaryPeriodFilter = document.getElementById('diary-ym').value || '';
  runDiaryServerQuery();
}

function resetDiaryQuery() {
  document.getElementById('diary-search').value = '';
  document.getElementById('diary-sort').value = 'desc';
  diaryPeriodFilter = '';
  runDiaryServerQuery();
}


function hasUnsavedInlineChanges() {
  if (!activeInlineEdit) return false;
  const { type, row } = activeInlineEdit;
  if (type === 'diary') {
    const entry = diaryData.find(d => Number(d.row) === Number(row));
    if (!entry) return false;
    const titleEl = document.getElementById(`inline-title-diary-${row}`);
    const bodyEl = document.getElementById(`inline-ta-diary-${row}`);
    if (!bodyEl) return false;
    const curTitle = titleEl ? titleEl.value.trim() : String(entry.title || '').trim();
    const curBody = bodyEl.value;
    if (curTitle !== String(entry.title || '').trim()) return true;
    if (curBody !== String(entry.body || '')) return true;
    const origLocs = normalizeDiaryLocations(entry);
    if (origLocs.length !== inlineDiaryLocations.length) return true;
    for (let i = 0; i < origLocs.length; i++) {
      if (origLocs[i].name !== inlineDiaryLocations[i].name) return true;
      if (origLocs[i].lat !== inlineDiaryLocations[i].lat || origLocs[i].lng !== inlineDiaryLocations[i].lng) return true;
      if (String(origLocs[i].time || '') !== String(inlineDiaryLocations[i].time || '')) return true;
    }
    return false;
  }
  if (type === 'watch') {
    const item = watchData.find(w => Number(w.row) === Number(row));
    if (!item) return false;
    const ta = document.getElementById(`inline-ta-watch-${row}`);
    if (!ta) return false;
    if (ta.value !== String(item.memo || '')) return true;
    const cleanTags = (s) => String(s || '').split(/[,、]/).map(x => x.trim()).filter(Boolean).join(', ');
    const castEl = document.getElementById(`inline-cast-watch-${row}`);
    const staffEl = document.getElementById(`inline-staff-watch-${row}`);
    if (castEl && cleanTags(castEl.value) !== cleanTags(item.cast || '')) return true;
    if (staffEl && cleanTags(staffEl.value) !== cleanTags(item.staff || '')) return true;
    return false;
  }
  return false;
}


async function startInlineEdit(type, row, event) {
  if (event && event.target && event.target.closest('a, button, select, input, textarea')) return;
  const targetRow = Number(row);
  if (activeInlineEdit && activeInlineEdit.type === type && Number(activeInlineEdit.row) === targetRow) return;
  if (activeInlineEdit && hasUnsavedInlineChanges()) {
    const shouldSave = confirm('編集中の未保存内容があります。保存してから切り替えますか？\n（OK：保存して切替 / キャンセル：現在の編集を続ける）');
    if (!shouldSave) return;
    const saved = activeInlineEdit.type === 'diary'
      ? await saveInlineDiary(activeInlineEdit.row, { waitForCommit: true })
      : await saveInlineWatch(activeInlineEdit.row, { waitForCommit: true });
    if (!saved) return;
  }
  activeInlineEdit = { type, row: targetRow };
  inlineDiaryLocations = [];
  inlineDiaryOrigCoords = new Map();
  if (typeof resetInlineLocationHistoryState === 'function') {
    resetInlineLocationHistoryState();
  }
  if (type === 'diary') {
    const entry = diaryData.find(d => Number(d.row) === targetRow);
    if (entry) {
      const locs = normalizeDiaryLocations(entry);
      inlineDiaryLocations = locs.map(l => {
        const o = { name: l.name, lat: l.lat, lng: l.lng };
        if (l.time) o.time = l.time;
        return o;
      });
      locs.forEach(l => {
        if (l.lat !== null && l.lng !== null) inlineDiaryOrigCoords.set(l.name, { lat: l.lat, lng: l.lng });
      });
    }
    if (typeof inlineTimelinePreviewRows !== 'undefined') inlineTimelinePreviewRows.delete(targetRow);
  }
  renderDiary();
  renderWatch();
  const ta = document.getElementById(`inline-ta-${type}-${targetRow}`);
  if (ta && typeof focusEditorBodyAtEnd === 'function') {
    focusEditorBodyAtEnd(ta);
  }
}

function cancelInlineEdit() {
  if (hasUnsavedInlineChanges()) {
    if (!confirm('未保存の変更を破棄して元の表示に戻しますか？')) return;
  }
  if (typeof clearPendingOsmQueueItems === 'function') clearPendingOsmQueueItems();
  if (typeof resetInlineLocationHistoryState === 'function') resetInlineLocationHistoryState();
  activeInlineEdit = null;
  inlineDiaryLocations = [];
  inlineDiaryOrigCoords = new Map();
  renderDiary();
  renderWatch();
}

async function openDetailFromInline(type, row, id) {
  if (hasUnsavedInlineChanges()) {
    const ok = type === 'diary'
      ? await saveInlineDiary(row, { waitForCommit: true })
      : await saveInlineWatch(row, { waitForCommit: true });
    if (!ok) return;
  } else {
    if (typeof resetInlineLocationHistoryState === 'function') resetInlineLocationHistoryState();
    activeInlineEdit = null;
    inlineDiaryLocations = [];
    inlineDiaryOrigCoords = new Map();
    renderDiary();
    renderWatch();
  }
  if (type === 'diary') openEditDiaryModal(row, id);
  else openEditWatchModal(row, id);
}


async function saveInlineDiary(row, opts = {}) {
  const rowNum = Number(row);
  const ta = document.getElementById(`inline-ta-diary-${rowNum}`);
  if (!ta) return false;
  const titleEl = document.getElementById(`inline-title-diary-${rowNum}`);
  // 入力欄に残っている未追加の場所テキストがあれば自動追加
  const pendingLocInput = document.getElementById(`inline-loc-input-diary-${rowNum}`);
  if (pendingLocInput && pendingLocInput.value.trim()) {
    addInlineDiaryLocation(rowNum, pendingLocInput.value.trim(), null, null, { skipFocusReturn: true });
  }
  const newBody = ta.value;
  const idx = diaryData.findIndex(d => Number(d.row) === rowNum);
  if (idx < 0) return false;
  const prevEntry = { ...diaryData[idx] };
  const newTitle = titleEl ? titleEl.value.trim() : String(prevEntry.title || '').trim();
  const resolvedLocs = inlineDiaryLocations.map(l => {
    const coords = resolveInlineLocationCoords(l.name, l.lat, l.lng);
    const t = typeof normalizeLocationTimeStr === 'function' ? normalizeLocationTimeStr(l.time) : String(l.time || '');
    const out = { name: l.name, lat: coords.lat, lng: coords.lng };
    if (t) out.time = t;
    return out;
  });
  const newLocStr = resolvedLocs.map(l => l.name).join('\n');

  const payload = {
    row: prevEntry.row,
    id: prevEntry.id,
    title: newTitle,
    body: newBody,
    location: newLocStr,
    locations: resolvedLocs,
    baseUpdatedAt: prevEntry.updatedAt || '',
    clientRequestId: generateClientRequestId(),
  };

  const optimisticInlineEntry = {
    ...prevEntry,
    title: newTitle,
    body: newBody,
    location: newLocStr,
    locations: resolvedLocs,
    _pendingSync: true,
  };
  const queueInlineOffline = async () => {
    if (typeof enqueueOfflineOperation === 'function') {
      await enqueueOfflineOperation({
        kind: 'diary',
        action: 'updateDiary',
        localTempId: String(prevEntry.id || '').startsWith('temp-') ? String(prevEntry.id) : '',
        row: prevEntry.row,
        id: prevEntry.id,
        baseUpdatedAt: prevEntry.updatedAt || '',
        payload,
        optimisticEntry: optimisticInlineEntry,
      });
    }
    clearPendingDiaryDraft();
    saveLocationToHistory(resolvedLocs);
    diaryData[idx] = optimisticInlineEntry;
    activeInlineEdit = null;
    inlineDiaryLocations = [];
    inlineDiaryOrigCoords = new Map();
    renderDiary();
    showToast('📤 オフラインのため送信キューに保存しました', 'info', null, 2800);
  };

  if (typeof isAppOffline === 'function' && isAppOffline()) {
    await queueInlineOffline();
    return true;
  }

  // 成功確認まで端末内（localStorage）に下書きを永続保持し、失敗しても入力を絶対に失わない
  const pendingOsmForSave = typeof takePendingOsmQueueItems === 'function' ? takePendingOsmQueueItems() : [];
  savePendingDiaryDraft({ action: 'updateDiary', payload, savedAt: Date.now() });
  showToast('日記を保存中...', 'info', null, 0);

  try {
    const res = await apiPost('updateDiary', payload);
    if (res && res.conflict) {
      clearPendingDiaryDraft();
      if (typeof enqueueOfflineOperation === 'function') {
        const qItem = await enqueueOfflineOperation({
          kind: 'diary',
          action: 'updateDiary',
          row: prevEntry.row,
          id: prevEntry.id,
          baseUpdatedAt: prevEntry.updatedAt || '',
          payload,
          optimisticEntry: optimisticInlineEntry,
        });
        qItem.status = 'conflict';
        qItem.conflictServerEntry = res.serverEntry || null;
        await idbPut('queue', qItem, 'queueId');
        await renderOfflineStatusBar();
        openConflictResolutionModal(qItem);
      }
      return false;
    }
    if (!res || !res.ok) {
      throw new Error((res && res.error) || '通信エラー');
    }
    clearPendingDiaryDraft();
    saveLocationToHistory(resolvedLocs);
    if (res.entry) {
      diaryData[idx] = res.entry;
    } else {
      diaryData[idx] = { ...prevEntry, title: newTitle, body: newBody, location: newLocStr, locations: resolvedLocs };
    }
    activeInlineEdit = null;
    inlineDiaryLocations = [];
    inlineDiaryOrigCoords = new Map();
    renderDiary();
    if (typeof saveOfflineCache === 'function') saveOfflineCache('diary', { entries: diaryData });
    showToast('保存しました', 'success', null, 2000);
    if (pendingOsmForSave.length > 0 && typeof flushPendingOsmQueueItems === 'function') {
      flushPendingOsmQueueItems({
        items: pendingOsmForSave,
        diaryId: String((res.entry && res.entry.id) || prevEntry.id || ''),
        diaryDate: String((res.entry && res.entry.date) || prevEntry.date || ''),
        savedLocations: resolvedLocs,
      });
    }
    return true;
  } catch (err) {
    if (typeof isNetworkLikeError === 'function' && isNetworkLikeError(err)) {
      await queueInlineOffline();
      return true;
    }
    const errMsg = (err && err.message) ? err.message : String(err);
    // 入力内容とインライン編集状態をそのまま保持し、明示的な赤エラー＋再送導線を出す
    showUnsentDiaryBar(errMsg);
    showToast(`⚠️ 保存できませんでした: ${errMsg}`, 'error', () => saveInlineDiary(rowNum, opts), 0);
    return false;
  }
}


const thumbMemCache = {};
let thumbObserver = null;

function ensureThumbObserver() {
  if (thumbObserver) thumbObserver.disconnect();
  thumbObserver = new IntersectionObserver((entries, obs) => {
    entries.forEach(entry => {
      if (!entry.isIntersecting) return;
      const img = entry.target;
      obs.unobserve(img);
      const fid = img.dataset.fileId;
      if (fid) loadThumbIntoImg(img, fid);
    });
  }, { rootMargin: '200px' });
}

async function loadThumbIntoImg(img, fid) {
  const cached = thumbMemCache[fid] || safeSessionGet(`thumb_${fid}`);
  if (cached) {
    thumbMemCache[fid] = cached;
    img.src = cached;
    return;
  }
  try {
    const res = await apiGet({ api: 'thumb', id: fid });
    if (res && res.ok && res.dataUrl) {
      thumbMemCache[fid] = res.dataUrl;
      safeSessionSet(`thumb_${fid}`, res.dataUrl);
      if (!img.dataset || img.dataset.fileId === fid) {
        img.src = res.dataUrl;
      }
    }
  } catch (e) { /* ignore */ }
}


function formatDiaryDateLabel(dateStr, weekday) {
  const m = String(dateStr || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const base = m ? `${Number(m[1])}年${Number(m[2])}月${Number(m[3])}日` : String(dateStr || '');
  return weekday ? `${base} (${weekday})` : base;
}

function onDiaryCardTap(row, id, event) {
  if (event && event.target && event.target.closest('a, button, select, input, textarea, img, .meal-badge')) return;
  openDiaryDetailView(Number(row), id);
}

function onDetailContentTap(type, row, id, event) {
  if (event && event.target && event.target.closest('a, button, select, input, textarea, img, .meal-badge, .diary-detail-map-wrap')) return;
  if (typeof window !== 'undefined' && typeof window.getSelection === 'function') {
    const sel = String(window.getSelection() || '').trim();
    if (sel.length > 0) return;
  }
  if (type === 'diary') openEditDiaryModal(Number(row), id);
  else openEditWatchModal(Number(row), id);
}

function renderDiaryLocationBadgeHtml(loc, opts = {}) {
  const hasCoord = loc && loc.lat !== null && loc.lng !== null && loc.lat !== undefined && loc.lng !== undefined;
  const compact = Boolean(opts.compact);
  const href = hasCoord
    ? `https://www.google.com/maps/search/?api=1&query=${loc.lat},${loc.lng}`
    : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(loc.name)}`;
  const cls = `loc-badge${compact ? ' compact' : ''}${hasCoord ? '' : ' loc-no-coord'}`;
  const title = hasCoord ? `${loc.lat},${loc.lng}` : '座標なし（タップでGoogleマップ検索／OSM登録）';
  const label = hasCoord
    ? (compact ? `📍${esc(loc.name)}` : `📍 ${esc(loc.name)}`)
    : (compact ? `🏷️${esc(loc.name)}?` : `🏷️ ${esc(loc.name)}（座標なし）`);
  const onClickAttr = hasCoord
    ? ''
    : ` data-spot-name="${esc(loc.name)}" data-diary-id="${esc(opts.diaryId || '')}" data-diary-date="${esc(opts.diaryDate || '')}" data-diary-row="${Number(opts.diaryRow || 0)}" onclick="return onCoordlessBadgeTap(event, this.dataset.spotName, this.dataset.diaryId, this.dataset.diaryDate, Number(this.dataset.diaryRow || 0))"`;
  return `<a class="${cls}" target="_blank" rel="noopener" title="${esc(title)}" href="${href}"${onClickAttr}>${label}</a>`;
}

function formatDiaryHealthDurationJa(minutes) {
  const m = Math.max(0, Math.round(Number(minutes) || 0));
  const h = Math.floor(m / 60);
  const rem = m % 60;
  if (h > 0 && rem > 0) return `${h}時間${rem}分`;
  if (h > 0) return `${h}時間`;
  return `${rem}分`;
}

function formatSleepWorkoutDisplayLines(sw) {
  if (!sw || typeof sw !== 'object') return [];
  const items = [];
  if (sw.sleep && typeof sw.sleep === 'object') {
    const mins = Number(sw.sleep.minutes);
    const deep = Number(sw.sleep.deepMinutes || 0);
    if (isFinite(mins) && (mins > 0 || deep > 0)) {
      const deepPart = (isFinite(deep) && deep > 0) ? `（深い睡眠${formatDiaryHealthDurationJa(deep)}）` : '';
      const score = (sw.sleep.score !== null && sw.sleep.score !== undefined && sw.sleep.score !== '' && isFinite(Number(sw.sleep.score)))
        ? Number(sw.sleep.score)
        : null;
      items.push({
        kind: 'sleep',
        text: `睡眠：${formatDiaryHealthDurationJa(mins)}${deepPart}`,
        score,
      });
    }
  }
  if (Array.isArray(sw.workouts)) {
    sw.workouts.forEach(w => {
      if (!w || typeof w !== 'object') return;
      const type = String(w.type || '').trim();
      const mins = Number(w.minutes);
      const dist = Number(w.distanceKm);
      if (!type || (!isFinite(mins) && !isFinite(dist))) return;
      const validMin = isFinite(mins) && mins > 0 ? Math.round(mins) : 0;
      const validDist = isFinite(dist) && dist > 0 ? Math.round(dist * 100) / 100 : 0;
      if (validMin <= 0 && validDist <= 0) return;
      const distPart = validDist > 0 ? `（${validDist}km）` : '';
      items.push({
        kind: 'workout',
        text: `運動：${type} ${formatDiaryHealthDurationJa(validMin)}${distPart}`,
      });
    });
  }
  return items;
}

function buildSleepWorkoutDetailHtml(d) {
  const items = formatSleepWorkoutDisplayLines(d && d.sleepWorkout);
  if (items.length === 0) return '';
  const rowsHtml = items.map(it => {
    const icon = it.kind === 'sleep' ? '🛌' : '🏃';
    const scorePill = (it.kind === 'sleep' && it.score !== null)
      ? `<span class="diary-health-score">スコア ${esc(it.score)}</span>`
      : '';
    return `<div class="diary-health-row"><span class="diary-health-icon">${icon}</span><span class="diary-health-text">${esc(it.text)}</span>${scorePill}</div>`;
  }).join('');
  return `<div class="diary-health-block" onclick="event.stopPropagation()"><div class="diary-health-title">ヘルスログ（自動連携）</div>${rowsHtml}</div>`;
}

function buildSleepWorkoutCompactBadgeHtml(d) {
  const sw = d && d.sleepWorkout;
  if (!sw || typeof sw !== 'object') return '';
  const badges = [];
  if (sw.sleep && isFinite(Number(sw.sleep.minutes)) && Number(sw.sleep.minutes) > 0) {
    badges.push(`<span class="health-badge compact">🛌 ${esc(formatDiaryHealthDurationJa(sw.sleep.minutes))}</span>`);
  }
  if (Array.isArray(sw.workouts)) {
    sw.workouts.forEach(w => {
      const type = String((w && w.type) || '').trim();
      const mins = Number((w && w.minutes) || 0);
      if (type && mins > 0) {
        badges.push(`<span class="health-badge compact">🏃 ${esc(type)} ${esc(formatDiaryHealthDurationJa(mins))}</span>`);
      }
    });
  }
  return badges.join('');
}

function renderDiaryDetailView(d) {
  const detailEl = document.getElementById('diary-detail-view');
  if (!detailEl || !d) return;
  if (typeof destroyDetailDiaryMap === 'function') destroyDetailDiaryMap();
  const placeholder = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
  const ids = d.imageIds || [];
  const urls = d.imageUrls || [];
  const locs = normalizeDiaryLocations(d);
  const coordLocs = locs.filter(l => l.lat !== null && l.lng !== null);
  let mapLinkHtml = '';
  if (coordLocs.length === 1) {
    mapLinkHtml = `<a class="loc-badge" style="background:#ecfdf5;color:#047857;border-color:#a7f3d0;" target="_blank" rel="noopener" href="https://www.google.com/maps/search/?api=1&query=${coordLocs[0].lat},${coordLocs[0].lng}">🗺️ Googleマップで開く</a>`;
  } else if (coordLocs.length >= 2) {
    const dirPath = coordLocs.map(l => `${l.lat},${l.lng}`).join('/');
    mapLinkHtml = `<a class="loc-badge" style="background:#ecfdf5;color:#047857;border-color:#a7f3d0;" target="_blank" rel="noopener" href="https://www.google.com/maps/dir/${dirPath}">🗺️ Googleマップで経路を開く (${coordLocs.length}地点)</a>`;
  }
  const locHtml = locs.length > 0
    ? `<div class="meta-row">${locs.map(l => renderDiaryLocationBadgeHtml(l, { compact: false, diaryId: d.id, diaryDate: d.date, diaryRow: d.row })).join('')}${mapLinkHtml}</div>`
    : '';
  const rowNum = Number(d.row || 0);
  const mappableLocs = typeof extractMappableDiaryLocations === 'function' ? extractMappableDiaryLocations(d) : coordLocs;
  const detailMapHtml = mappableLocs.length > 0
    ? `<div class="diary-detail-map-wrap" id="diary-detail-map-wrap" onclick="onDetailDiaryMapClick(event, ${rowNum}, '${esc(d.id)}')">
        <div id="diary-detail-map-canvas" class="diary-detail-map-canvas"></div>
        <div id="diary-detail-map-fallback" class="diary-map-fallback" style="display:none;"></div>
        <button type="button" class="diary-detail-map-expand-btn" onclick="onDetailDiaryMapClick(event, ${rowNum}, '${esc(d.id)}')">🔍 地図を拡大</button>
      </div>`
    : '';
  const routeBtnHtml = locs.length > 0
    ? `<div class="detail-route-head"><button type="button" class="btn-sm primary" id="btn-route-timeline" onclick="event.stopPropagation(); openRouteTimelineByDiary(${rowNum}, '${esc(d.id)}')">🗺 ルート・タイムライン</button></div>`
    : '';
  const mediaHtml = ids.length > 0
    ? `<div class="thumb-strip allow-x-scroll">${ids.map((fid, i) => `<img class="thumb-img" data-file-id="${esc(fid)}" src="${(thumbMemCache[fid] || placeholder)}" alt="写真${i + 1}" onclick="event.stopPropagation(); openDiaryImageGallery(${rowNum}, '${esc(d.id || '')}', ${i}, '${esc(fid)}', '${esc(urls[i] || '')}')">`).join('')}</div>`
    : (urls.length > 0 ? `<div class="meta-row" style="margin-top:8px;">${urls.map((u, i) => `<a class="q-link" target="_blank" href="${esc(u)}">📷 写真${i + 1}</a>`).join('')}</div>` : '');

  const dayNut = resolveDiaryDayNutrition(d);
  let mealHtml = '';
  if (dayNut && (dayNut.source === 'meal_db' || dayNut.source === 'derived')) {
    const sumK = dayNut.calories;
    const mealPills = (dayNut.meals || []).map(m => `<span class="meal-badge" style="cursor:pointer;" onclick="event.stopPropagation(); goToMealDate('${esc(d.date)}')">${esc(m.mealType)}: ${esc(m.dishName)}${m.calories ? ` (${esc(m.calories)}kcal)` : ''}</span>`).join(' ');
    mealHtml = `<div style="margin-top:10px;"><button type="button" class="btn-sm success" onclick="event.stopPropagation(); goToMealDate('${esc(d.date)}')">🍽️ 食事記録へ (${dayNut.count}食${sumK ? ` / 計${sumK}kcal` : ''}) ›</button>${mealPills ? `<div style="margin-top:4px;">${mealPills}</div>` : ''}</div>`;
  } else if (dayNut && dayNut.source === 'legacy') {
    const hasMeal = dayNut.calories !== '' && dayNut.calories !== undefined && dayNut.calories !== null;
    mealHtml = `<div class="meal-badge" style="margin-top:10px;">🍽️ ${esc(dayNut.mealType || '食事')}${hasMeal ? ` ・ ${esc(dayNut.calories)} kcal` : ''}</div>${dayNut.nutritionAdvice ? `<div class="card-cast">💡 ${esc(dayNut.nutritionAdvice)}</div>` : ''}`;
  }
  const timeLabel = d.time ? ` ${d.time}` : '';
  const cleanBody = String(d.body || '').trim();
  const detailBodyHtml = cleanBody
    ? `<div class="detail-body">${renderRichText(d.body)}</div>`
    : '';
  const healthHtml = buildSleepWorkoutDetailHtml(d);
  const navHtml = typeof buildDetailNavControlsHtml === 'function'
    ? buildDetailNavControlsHtml('diary', getVisibleDiaryList(), d)
    : '';
  detailEl.innerHTML = `
    <div class="detail-topbar">
      <button type="button" class="btn-sm" onclick="closeDiaryDetailView()">← 一覧に戻る</button>
      ${navHtml}
      <button type="button" class="btn-sm primary" onclick="openEditDiaryModal(${rowNum}, '${esc(d.id)}')">✏️ 編集</button>
    </div>
    <article class="card detail-card" onclick="onDetailContentTap('diary', ${rowNum}, '${esc(d.id)}', event)">
      <div class="card-date">${esc(formatDiaryDateLabel(d.date, d.weekday))}${esc(timeLabel)}</div>
      ${d.title ? `<h2 class="detail-title">${esc(sanitizeDisplayText(d.title))}</h2>` : ''}
      ${locHtml}
      ${detailBodyHtml}
      ${healthHtml}
      ${routeBtnHtml}
      ${detailMapHtml}
      ${mediaHtml}
      ${mealHtml}
      <div class="detail-hint">${cleanBody ? '本文をタップすると編集画面が開きます' : 'カードをタップすると編集画面が開きます'}</div>
    </article>`;
  if (mappableLocs.length > 0 && typeof renderDetailDiaryMap === 'function') {
    renderDetailDiaryMap(
      document.getElementById('diary-detail-map-canvas'),
      document.getElementById('diary-detail-map-fallback'),
      d
    );
    if (typeof bindDetailDiaryMapTapHandlers === 'function') {
      bindDetailDiaryMapTapHandlers(document.getElementById('diary-detail-map-wrap'), rowNum, d.id);
    }
    if (typeof syncDetailMapModalOcclusion === 'function') {
      syncDetailMapModalOcclusion();
    }
  }
  ensureThumbObserver();
  if (typeof detailEl.querySelectorAll === 'function') {
    detailEl.querySelectorAll('img.thumb-img[data-file-id]').forEach(img => {
      if (!thumbMemCache[img.dataset.fileId]) thumbObserver.observe(img);
    });
  }
}

function openDiaryDetailView(row, id, opts = {}) {
  const entry = diaryData.find(x => (row && Number(x.row) === Number(row)) || String(x.id) === String(id));
  if (!entry) return false;
  if (typeof bumpDetailViewGeneration === 'function') bumpDetailViewGeneration();
  const prevSavedY = (opts.preserveScrollY && activeDetailView && activeDetailView.type === 'diary')
    ? Number(activeDetailView.scrollY || 0)
    : undefined;
  const scrollY = opts.scrollY !== undefined
    ? Number(opts.scrollY)
    : (prevSavedY !== undefined
      ? prevSavedY
      : (typeof window !== 'undefined' && typeof window.scrollY === 'number' ? window.scrollY : 0));
  activeDetailView = { type: 'diary', row: Number(entry.row || 0), id: String(entry.id || ''), scrollY };
  renderDiaryDetailView(entry);
  const listWrap = document.getElementById('diary-list-wrap');
  const detailEl = document.getElementById('diary-detail-view');
  if (listWrap) listWrap.style.display = 'none';
  if (detailEl) {
    detailEl.style.display = 'block';
    detailEl.scrollTop = 0;
  }
  if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
    window.scrollTo(0, 0);
  }
  return true;
}

function navigateDiaryDetail(delta) {
  if (!activeDetailView || activeDetailView.type !== 'diary') return false;
  if (typeof isDetailNavigationLocked === 'function' && isDetailNavigationLocked()) return false;
  const list = getVisibleDiaryList();
  const curIdx = typeof findDetailArticleIndex === 'function'
    ? findDetailArticleIndex(list, activeDetailView)
    : -1;
  const targetIdx = curIdx + Number(delta || 0);
  if (curIdx < 0 || targetIdx < 0 || targetIdx >= list.length) return false;
  const target = list[targetIdx];
  return openDiaryDetailView(target.row, target.id, { preserveScrollY: true });
}

function closeDiaryDetailView(restoreScroll = true) {
  if (typeof destroyDetailDiaryMap === 'function') destroyDetailDiaryMap();
  if (typeof bumpDetailViewGeneration === 'function') bumpDetailViewGeneration();
  const savedY = activeDetailView && activeDetailView.type === 'diary' ? Number(activeDetailView.scrollY || 0) : 0;
  if (activeDetailView && activeDetailView.type === 'diary') activeDetailView = null;
  const listWrap = document.getElementById('diary-list-wrap');
  const detailEl = document.getElementById('diary-detail-view');
  if (detailEl) detailEl.style.display = 'none';
  if (listWrap) listWrap.style.display = 'block';
  if (restoreScroll && typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
    window.scrollTo(0, savedY);
  }
}

function captureDiaryModalState() {
  return JSON.stringify({
    date: document.getElementById('d-date')?.value || '',
    time: document.getElementById('d-time')?.value || '',
    title: document.getElementById('d-title')?.value || '',
    body: document.getElementById('d-body')?.value || '',
    locations: diaryLocations.map(l => {
      const o = { name: l.name, lat: l.lat, lng: l.lng };
      if (l.time) o.time = l.time;
      return o;
    }),
    locDraft: document.getElementById('d-loc')?.value || '',
    removedPhotos: Array.from(removedPhotoUrls).sort(),
  });
}

function hasUnsavedDiaryModalChanges() {
  if (diaryEditSnapshot === null) return false;
  return captureDiaryModalState() !== diaryEditSnapshot;
}

const DIARY_AUTODRAFT_PREFIX = 'lifelog_diary_autodraft_v1:';
const DIARY_AUTODRAFT_DEBOUNCE_MS = 400;
let diaryAutoDraftTimer = null;
let activeDiaryAutoDraftKey = null;
let diaryAutoDraftListenersInstalled = false;

function getDiaryAutoDraftKey(date, entryId) {
  const d = String(date || '').trim() || 'unknown';
  const idPart = entryId !== null && entryId !== undefined && String(entryId).trim() !== ''
    ? String(entryId).trim()
    : 'new';
  return `${DIARY_AUTODRAFT_PREFIX}${d}::${idPart}`;
}

function collectDiaryModalDraftData() {
  return {
    date: document.getElementById('d-date')?.value || '',
    time: document.getElementById('d-time')?.value || '',
    title: document.getElementById('d-title')?.value || '',
    body: document.getElementById('d-body')?.value || '',
    locations: diaryLocations.map(l => {
      const o = { name: l.name, lat: l.lat, lng: l.lng };
      if (l.time) o.time = l.time;
      return o;
    }),
    locDraft: document.getElementById('d-loc')?.value || '',
    entryId: editingDiary ? String(editingDiary.id || '') : '',
    savedAt: Date.now(),
  };
}

function saveDiaryAutoDraftNow(opts = {}) {
  if (diaryAutoDraftTimer) {
    clearTimeout(diaryAutoDraftTimer);
    diaryAutoDraftTimer = null;
  }
  const modal = typeof document !== 'undefined' ? document.getElementById('modal-diary') : null;
  if (!opts.force && (!modal || !modal.classList.contains('open'))) return false;
  const data = collectDiaryModalDraftData();
  const key = getDiaryAutoDraftKey(data.date, editingDiary ? editingDiary.id : 'new');
  if (activeDiaryAutoDraftKey && activeDiaryAutoDraftKey !== key) {
    try { localStorage.removeItem(activeDiaryAutoDraftKey); } catch (_) {}
  }
  activeDiaryAutoDraftKey = key;
  if (!opts.force && !hasUnsavedDiaryModalChanges()) {
    try { localStorage.removeItem(key); } catch (_) {}
    return false;
  }
  try {
    localStorage.setItem(key, JSON.stringify(data));
    return true;
  } catch (_) {
    return false;
  }
}

function scheduleDiaryAutoDraftSave() {
  const modal = typeof document !== 'undefined' ? document.getElementById('modal-diary') : null;
  if (!modal || !modal.classList.contains('open')) return;
  if (diaryAutoDraftTimer) clearTimeout(diaryAutoDraftTimer);
  diaryAutoDraftTimer = setTimeout(() => {
    diaryAutoDraftTimer = null;
    saveDiaryAutoDraftNow();
  }, DIARY_AUTODRAFT_DEBOUNCE_MS);
}

function loadDiaryAutoDraft(date, entryId) {
  const key = getDiaryAutoDraftKey(date, entryId);
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch (_) {
    return null;
  }
}

function clearDiaryAutoDraft(date, entryId, extraKey) {
  if (diaryAutoDraftTimer) {
    clearTimeout(diaryAutoDraftTimer);
    diaryAutoDraftTimer = null;
  }
  const keys = new Set();
  if (date !== undefined || entryId !== undefined) {
    keys.add(getDiaryAutoDraftKey(date, entryId));
  }
  if (extraKey) keys.add(extraKey);
  if (activeDiaryAutoDraftKey) keys.add(activeDiaryAutoDraftKey);
  keys.forEach(k => {
    try { localStorage.removeItem(k); } catch (_) {}
  });
  activeDiaryAutoDraftKey = null;
}

function applyDiaryAutoDraftToModal(draft) {
  if (!draft || typeof draft !== 'object') return false;
  const setVal = (id, val) => {
    const el = document.getElementById(id);
    if (el && val !== undefined && val !== null) el.value = val;
  };
  if (draft.date) setVal('d-date', draft.date);
  if (draft.time !== undefined) setVal('d-time', draft.time);
  if (draft.title !== undefined) setVal('d-title', draft.title);
  if (draft.body !== undefined) setVal('d-body', draft.body);
  if (draft.locDraft !== undefined) setVal('d-loc', draft.locDraft);
  if (Array.isArray(draft.locations)) {
    diaryLocations = draft.locations.map(l => {
      const o = {
        name: String((l && l.name) || '').trim(),
        lat: (l && l.lat !== undefined) ? l.lat : null,
        lng: (l && l.lng !== undefined) ? l.lng : null,
      };
      if (l && l.time) o.time = String(l.time).trim();
      return o;
    }).filter(l => l.name);
    if (typeof renderLocationChips === 'function') renderLocationChips();
  }
  const bodyEl = document.getElementById('d-body');
  if (bodyEl && typeof autoResizeTextarea === 'function') {
    autoResizeTextarea(bodyEl, 124);
  }
  return true;
}

function installDiaryAutoDraftListeners() {
  if (diaryAutoDraftListenersInstalled || typeof document === 'undefined') return;
  const modal = document.getElementById('modal-diary');
  if (!modal || typeof modal.addEventListener !== 'function') return;
  diaryAutoDraftListenersInstalled = true;
  const onFieldMutate = (e) => {
    const t = e && e.target;
    if (!t || t.id === 'd-photos') return;
    scheduleDiaryAutoDraftSave();
  };
  modal.addEventListener('input', onFieldMutate);
  modal.addEventListener('change', onFieldMutate);
}

function resolveDiaryDayNutrition(d) {
  if (!d) return null;
  const dayMeals = (Array.isArray(mealData) ? mealData : [])
    .filter(m => m && m.date === d.date)
    .sort((a, b) => (MEAL_ORDER[a.mealType] || 9) - (MEAL_ORDER[b.mealType] || 9) || Number(a.id || 0) - Number(b.id || 0));
  if (dayMeals.length > 0) {
    const calories = Math.round(dayMeals.reduce((s, m) => s + Number(m.calories || 0), 0));
    const protein = Math.round(dayMeals.reduce((s, m) => s + Number(m.protein || 0), 0));
    const fat = Math.round(dayMeals.reduce((s, m) => s + Number(m.fat || 0), 0));
    const carbs = Math.round(dayMeals.reduce((s, m) => s + Number(m.carbs || 0), 0));
    const salt = Math.round(dayMeals.reduce((s, m) => s + Number(m.salt || 0), 0) * 10) / 10;
    return {
      source: 'meal_db',
      count: dayMeals.length,
      calories,
      protein,
      fat,
      carbs,
      salt,
      meals: dayMeals,
    };
  }
  const derived = d.derivedNutrition;
  const mealsAuthoritative = typeof mealDataLoaded !== 'undefined' && mealDataLoaded;
  if (!mealsAuthoritative && derived && Number(derived.count || 0) > 0) {
    return {
      source: 'derived',
      count: Number(derived.count || 0),
      calories: Number(derived.calories || 0),
      protein: Number(derived.protein || 0),
      fat: Number(derived.fat || 0),
      carbs: Number(derived.carbs || 0),
      salt: Number(derived.salt || 0),
      meals: Array.isArray(derived.meals) ? derived.meals : [],
    };
  }
  // 3-79 案(a): 食事DBに該当行がない日（2026-11-11以前のあすけん移行分等）に限り、日記シート既存値を表示専用フォールバック
  const hasLegacyCal = d.calories !== '' && d.calories !== undefined && d.calories !== null;
  if (d.mealType || hasLegacyCal || d.nutritionAdvice) {
    return {
      source: 'legacy',
      mealType: d.mealType || '食事',
      calories: hasLegacyCal ? d.calories : '',
      protein: d.protein !== undefined ? d.protein : '',
      fat: d.fat !== undefined ? d.fat : '',
      carbs: d.carbs !== undefined ? d.carbs : '',
      nutritionAdvice: d.nutritionAdvice || '',
    };
  }
  return null;
}

function buildDiaryCardHtml(d) {
  const placeholder = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
  const ids = d.imageIds || [];
  const urls = d.imageUrls || [];
  const locs = normalizeDiaryLocations(d);
  const locBadgesHtml = locs.slice(0, 3).map(l => renderDiaryLocationBadgeHtml(l, { compact: true, diaryId: d.id, diaryDate: d.date, diaryRow: d.row })).join('') + (locs.length > 3 ? `<span class="compact-more-badge">+${locs.length - 3}</span>` : '');

  const photoCount = Math.max(ids.length, urls.length, Number(d.imageCount || 0));
  const photoBadgeHtml = photoCount > 0 ? `<span class="compact-photo-badge">📷${photoCount}</span>` : '';

  const mediaHtml = ids.length > 0
    ? `<div class="thumb-strip compact-thumb-strip allow-x-scroll">${ids.map((fid, i) => `<img class="thumb-img compact" data-file-id="${esc(fid)}" src="${placeholder}" alt="写真${i + 1}" onclick="event.stopPropagation(); openDiaryImageGallery(${Number(d.row || 0)}, '${esc(d.id || '')}', ${i}, '${esc(fid)}', '${esc(urls[i] || '')}')">`).join('')}</div>`
    : (urls.length > 0 ? `<div class="meta-row compact-meta">${urls.map((u, i) => `<a class="q-link" target="_blank" href="${esc(u)}">📷 写真${i + 1}</a>`).join('')}</div>` : '');

  const dayNut = resolveDiaryDayNutrition(d);
  let mealBadgeHtml = '';
  if (dayNut && (dayNut.source === 'meal_db' || dayNut.source === 'derived')) {
    const sumK = dayNut.calories;
    mealBadgeHtml = `<span class="meal-badge compact" style="cursor:pointer;" onclick="goToMealDate('${esc(d.date)}')">🍽️${dayNut.count}食${sumK ? `/${sumK}kcal` : ''}</span>`;
  } else if (dayNut && dayNut.source === 'legacy') {
    const hasMeal = dayNut.calories !== '' && dayNut.calories !== undefined && dayNut.calories !== null;
    if (d.mealType || hasMeal) {
      mealBadgeHtml = `<span class="meal-badge compact">🍽️${esc(dayNut.mealType || '食事')}${hasMeal ? ` ${esc(dayNut.calories)}kcal` : ''}</span>`;
    }
  }

  const cleanTitle = String(d.title || '').trim();
  const cleanBody = String(d.body || '').trim();
  const rowNum = Number(d.row || 0);
  const isEditing = activeInlineEdit && activeInlineEdit.type === 'diary' && Number(activeInlineEdit.row) === rowNum;
  const inlineLocChipsHtml = isEditing ? buildInlineLocChipsHtml(rowNum) : '';
  const bodyHtml = isEditing
    ? `<div class="inline-edit-wrap">
        <input id="inline-title-diary-${rowNum}" class="inline-title-input" value="${esc(d.title || '')}" placeholder="タイトル（任意）">
        <div class="inline-loc-wrap">
          <div id="inline-loc-chips-diary-${rowNum}" class="loc-chips">${inlineLocChipsHtml}</div>
          <div class="inline-loc-row">
            <input id="inline-loc-input-diary-${rowNum}" placeholder="場所名を入力して ＋ / 📍 / 🔍" oninput="onInlineLocationInput(event, this, ${rowNum})" onblur="hideInlineDiaryLocSuggestions(${rowNum})" onkeydown="if(isPlainEnterKey(event,this)){event.preventDefault();addInlineDiaryLocationFromInput(${rowNum});}">
            <button type="button" class="btn-sm btn-loc-history-inline" id="btn-inline-loc-history-${rowNum}" onmousedown="event.preventDefault()" onclick="toggleInlineLocationHistory(${rowNum})" aria-expanded="false" title="過去の場所履歴・定番スポットを表示/非表示">履歴</button>
            <button type="button" class="btn-sm" onclick="addInlineDiaryLocationFromInput(${rowNum})" title="入力した場所を追加">＋</button>
            <button type="button" class="btn-sm" id="btn-inline-loc-gps-${rowNum}" onclick="fetchInlineNearbyLocations(${rowNum})" title="現在地から近傍スポットを取得">📍</button>
            <button type="button" class="btn-sm" id="btn-inline-loc-search-${rowNum}" onclick="searchInlineLocationByKeyword(${rowNum})" title="キーワードで場所を検索">🔍</button>
          </div>
          <div id="inline-loc-status-diary-${rowNum}" class="inline-loc-status"></div>
          <div id="inline-loc-suggest-diary-${rowNum}" class="loc-suggestions" style="display:none;"></div>
          <div class="timeline-draft-bar">
            <button type="button" class="btn-sm" id="inline-timeline-btn-${rowNum}" onclick="openInlineTimelineDraftPreview(${rowNum})" ${inlineDiaryLocations.length === 0 ? 'disabled title="位置情報を1件以上追加すると生成できます"' : ''}>🕒 タイムライン下書き生成</button>
            <span id="inline-timeline-hint-${rowNum}" class="timeline-draft-hint">${inlineDiaryLocations.length === 0 ? '位置情報を1件以上追加すると生成できます' : ''}</span>
          </div>
          <div id="inline-timeline-preview-${rowNum}" class="timeline-preview-box" style="${(typeof inlineTimelinePreviewRows !== 'undefined' && inlineTimelinePreviewRows.has(rowNum) && inlineDiaryLocations.length > 0) ? 'display:block;' : 'display:none;'}">${(typeof inlineTimelinePreviewRows !== 'undefined' && inlineTimelinePreviewRows.has(rowNum) && inlineDiaryLocations.length > 0) ? buildTimelinePreviewPanelHtml(inlineDiaryLocations, 'inline', rowNum, d.body || '') : ''}</div>
        </div>
        <label class="inline-body-label">本文</label>
        <textarea id="inline-ta-diary-${rowNum}" class="inline-edit-ta editor-body-ta" oninput="autoResizeTextarea(this)" placeholder="出来事やメモ...">${esc(d.body || '')}</textarea>
        <div class="inline-edit-actions">
          <button class="btn-sm primary" onclick="saveInlineDiary(${rowNum})">💾 保存</button>
          <button class="btn-sm" onclick="cancelInlineEdit()">キャンセル</button>
          <button class="btn-sm" onclick="openDetailFromInline('diary', ${rowNum}, '${esc(d.id)}')">⚙️ 日付・写真などの詳細</button>
        </div>
      </div>`
    : (cleanBody ? `<div class="card-summary compact-summary list-snippet">${renderRichText(d.body)}</div>` : '');
  const timeLabel = d.time ? ` ${d.time}` : '';
  const healthBadgeHtml = buildSleepWorkoutCompactBadgeHtml(d);
  const badgesRowHtml = (!isEditing && (locBadgesHtml || mealBadgeHtml || photoBadgeHtml || healthBadgeHtml))
    ? `<div class="meta-row compact-meta">${photoBadgeHtml}${locBadgesHtml}${healthBadgeHtml}${mealBadgeHtml}</div>`
    : '';
  const pendingBadgeHtml = d._pendingSync ? '<span class="pending-sync-badge">📤 未送信</span>' : '';
  return `
    <div class="card diary-card list-card compact-card" id="dcard-${rowNum}" onclick="onDiaryCardTap(${rowNum}, '${esc(d.id)}', event)">
      <div class="diary-card-head">
        <span class="card-date">${esc(formatDiaryDateLabel(d.date, d.weekday))}${esc(timeLabel)}</span>
        ${(!isEditing && cleanTitle) ? `<span class="card-title compact-title">${esc(cleanTitle)}</span>` : ''}
        ${pendingBadgeHtml}
      </div>
      ${bodyHtml}
      ${badgesRowHtml}
      ${mediaHtml}
    </div>`;
}

async function showMoreDiary() {
  if (diaryDisplayLimit < diaryData.length) {
    diaryDisplayLimit += 80;
    renderDiary();
    return;
  }
  if (diaryHasMore) {
    await loadDiaryData(false, { offset: diaryData.length, append: true });
    diaryDisplayLimit += 80;
    renderDiary();
  }
}

function getVisibleDiaryList() {
  const sortMode = document.getElementById('diary-sort')?.value || 'desc';
  return [...diaryData].sort((a, b) => {
    if (sortMode === 'asc') {
      return String(a.date || '').localeCompare(String(b.date || '')) || (Number(a.row || 0) - Number(b.row || 0));
    }
    return String(b.date || '').localeCompare(String(a.date || '')) || (Number(b.row || 0) - Number(a.row || 0));
  });
}

function renderDiary() {
  const sortMode = document.getElementById('diary-sort')?.value || 'desc';
  const list = getVisibleDiaryList();
  const sliced = list.slice(0, diaryDisplayLimit);
  const totalLabel = diaryTotalCount > 0 ? diaryTotalCount : list.length;
  const filtLabel = diaryFilteredCount > 0 ? diaryFilteredCount : list.length;
  const scopeNote = (!diaryPeriodFilter && !document.getElementById('diary-search').value.trim() && sortMode === 'desc') ? '（直近3か月・DB全' + totalLabel + '件）' : `（DB全${totalLabel}件）`;
  document.getElementById('diary-count').textContent = `表示中: ${sliced.length}件 / 該当${filtLabel}件${scopeNote}`;
  document.getElementById('diary-more-wrap').style.display = (list.length > diaryDisplayLimit || diaryHasMore) ? 'block' : 'none';

  const container = document.getElementById('diary-list');
  if (sliced.length === 0) { container.innerHTML = '<div class="loading">該当する日記がありません</div>'; return; }
  container.innerHTML = sliced.map(buildDiaryCardHtml).join('');

  ensureThumbObserver();
  container.querySelectorAll('img.thumb-img[data-file-id]').forEach(img => thumbObserver.observe(img));
}


function renderEditExistingPhotos(entry) {
  const wrap = document.getElementById('d-existing-photos');
  const urls = (entry && entry.imageUrls) || [];
  const ids = (entry && entry.imageIds) || [];
  if (urls.length === 0) { wrap.innerHTML = ''; return; }
  wrap.innerHTML = urls.map((u, idx) => {
    const fid = ids[idx] || '';
    const isRemoved = removedPhotoUrls.has(u);
    const src = (fid && thumbMemCache[fid]) ? thumbMemCache[fid] : 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
    return `
      <div class="edit-photo-item ${isRemoved ? 'removed' : ''}">
        <img class="thumb-img" style="width:76px;height:76px;" data-file-id="${esc(fid)}" src="${src}" alt="既存写真${idx + 1}">
        <button type="button" class="edit-photo-del" onclick="toggleRemoveExistingPhoto('${esc(u)}')" title="削除/復元">${isRemoved ? '↺' : '✕'}</button>
      </div>`;
  }).join('');
  ensureThumbObserver();
  wrap.querySelectorAll('img.thumb-img[data-file-id]').forEach(img => thumbObserver.observe(img));
}

function toggleRemoveExistingPhoto(url) {
  if (removedPhotoUrls.has(url)) removedPhotoUrls.delete(url);
  else removedPhotoUrls.add(url);
  renderEditExistingPhotos(editingDiary);
}


function openDiaryModal() {
  if (diaryData.length === 0) loadDiaryData(false).catch(() => {});
  editingDiary = null;
  diaryLocations = [];
  modalTimelinePreviewOpen = false;
  removedPhotoUrls = new Set();
  document.getElementById('diary-modal-title').textContent = '📓 日記を書く';
  document.getElementById('btn-save-diary').textContent = '日記を保存する';
  document.getElementById('btn-delete-diary').style.display = 'none';
  document.getElementById('d-photos-label').textContent = '写真（自動で1200px以下にリサイズしてDrive保存）';
  document.getElementById('d-date').value = getLocalTodayIso();
  const timeEl = document.getElementById('d-time');
  if (timeEl) timeEl.value = getLocalNowTimeHm();
  document.getElementById('d-title').value = '';
  document.getElementById('d-loc').value = '';
  document.getElementById('d-body').value = '';
  document.getElementById('d-photos').value = '';
  renderLocationChips();
  renderEditExistingPhotos(null);
  resetLocationPicker();
  const draftDate = document.getElementById('d-date').value;
  diaryEditSnapshot = captureDiaryModalState();
  activeDiaryAutoDraftKey = getDiaryAutoDraftKey(draftDate, 'new');
  const savedDraft = loadDiaryAutoDraft(draftDate, 'new');
  if (savedDraft) {
    applyDiaryAutoDraftToModal(savedDraft);
    resetLocationPicker();
    showToast('下書きを復元しました', 'info', null, 3000);
  }
  document.getElementById('modal-diary').classList.add('open');
  if (typeof updateDiaryFixedActionBarPosition === 'function') {
    updateDiaryFixedActionBarPosition();
  }
  if (typeof autoResizeTextarea === 'function') {
    autoResizeTextarea(document.getElementById('d-body'), 124);
  }
  if (typeof focusInputAtEnd === 'function') {
    focusInputAtEnd(document.getElementById('d-title'));
  }
}

function openEditDiaryModal(row, id) {
  const entry = diaryData.find(x => (row && Number(x.row) === Number(row)) || String(x.id) === String(id));
  if (!entry) return;
  editingDiary = entry;
  diaryLocations = normalizeDiaryLocations(entry).map(x => ({ ...x }));
  modalTimelinePreviewOpen = false;
  removedPhotoUrls = new Set();
  document.getElementById('diary-modal-title').textContent = '✏️ 日記を編集';
  document.getElementById('btn-save-diary').textContent = '変更を保存する';
  document.getElementById('btn-delete-diary').style.display = 'block';
  document.getElementById('d-photos-label').textContent = '写真（既存写真の削除 / 新規写真の追加）';
  document.getElementById('d-date').value = entry.date || '';
  const timeEl = document.getElementById('d-time');
  if (timeEl) {
    const mTime = String(entry.time || '').trim().match(/^(\d{1,2}):(\d{2})/);
    timeEl.value = mTime ? `${mTime[1].padStart(2, '0')}:${mTime[2]}` : '';
  }
  document.getElementById('d-title').value = sanitizeDisplayText(entry.title || '');
  document.getElementById('d-loc').value = '';
  document.getElementById('d-body').value = sanitizeDisplayText(entry.body || '');
  document.getElementById('d-photos').value = '';
  renderLocationChips();
  renderEditExistingPhotos(entry);
  resetLocationPicker();
  diaryEditSnapshot = captureDiaryModalState();
  activeDiaryAutoDraftKey = getDiaryAutoDraftKey(entry.date, entry.id);
  const savedDraft = loadDiaryAutoDraft(entry.date, entry.id);
  if (savedDraft) {
    applyDiaryAutoDraftToModal(savedDraft);
    resetLocationPicker();
    showToast('下書きを復元しました', 'info', null, 3000);
  }
  document.getElementById('modal-diary').classList.add('open');
  if (typeof updateDiaryFixedActionBarPosition === 'function') {
    updateDiaryFixedActionBarPosition();
  }
  if (typeof focusEditorBodyAtEnd === 'function') {
    focusEditorBodyAtEnd(document.getElementById('d-body'));
  }
}

async function goToMealDate(date) {
  switchTab('nutrition');
  if (mealData.length === 0) await loadMealsData(true);
  setTimeout(() => highlightElement(document.getElementById(`meal-day-${date}`)), 80);
}

async function goToDiaryDate(date) {
  document.getElementById('diary-search').value = '';
  document.getElementById('diary-ym').value = '';
  switchTab('diary');
  if (diaryData.length === 0) await loadDiaryData(false);

  let idx = diaryData.findIndex(d => d.date === date);
  if (idx < 0) {
    // 未作成の日は日記の受け皿を自動作成して遷移
    try {
      const res = await apiPost('addDiary', {
        date,
        time: getLocalNowTimeHm(),
        title: `${date}の日記`,
        body: '（食事記録から作成）',
        location: '',
      });
      if (res && res.ok) {
        await loadDiaryData(false);
        idx = diaryData.findIndex(d => d.date === date);
      }
    } catch (e) { /* fallback to modal */ }
  }
  if (idx >= 0) {
    if (idx >= diaryDisplayLimit) diaryDisplayLimit = idx + 20;
    renderDiary();
    const target = diaryData[idx];
    setTimeout(() => highlightElement(document.getElementById(`dcard-${Number(target.row || 0)}`)), 80);
  } else {
    openDiaryModal();
    document.getElementById('d-date').value = date;
  }
}


async function submitDiary() {
  const body = document.getElementById('d-body').value.trim();
  const titleVal = document.getElementById('d-title').value;
  const titleTrimmed = titleVal.trim();
  const isEdit = Boolean(editingDiary);
  const targetDiary = editingDiary;
  // 入力欄に残っている未追加の場所テキストも自動追加
  const pendingLoc = document.getElementById('d-loc').value.trim();
  if (pendingLoc) {
    pendingLoc.split(/\r?\n/).forEach(v => addDiaryLocation(v));
    document.getElementById('d-loc').value = '';
  }

  const files = Array.from(document.getElementById('d-photos').files || []);
  const hasKeptExistingPhotos = isEdit && targetDiary
    ? (() => {
        const origUrls = Array.isArray(targetDiary.imageUrls) ? targetDiary.imageUrls.filter(Boolean) : [];
        if (origUrls.length > 0) {
          return origUrls.some(u => !removedPhotoUrls.has(u));
        }
        const origIds = Array.isArray(targetDiary.imageIds) ? targetDiary.imageIds.filter(Boolean) : [];
        return origIds.length > 0;
      })()
    : false;
  const hasLocations = diaryLocations.length > 0;
  if (!body && !titleTrimmed && files.length === 0 && !hasKeptExistingPhotos && !hasLocations) {
    alert('本文、タイトル、写真、場所のいずれかを入力してください');
    return;
  }

  const btn = document.getElementById('btn-save-diary');
  const origLabel = isEdit ? '変更を保存する' : '日記を保存する';
  btn.disabled = true; btn.textContent = '準備中...';

  let photos = [];
  try {
    const skippedFiles = [];
    for (const f of files) {
      try {
        btn.textContent = `写真変換中 (${photos.length + skippedFiles.length + 1}/${files.length})...`;
        photos.push(await resizeImageToJpgBase64(f, 1200, 0.8));
      } catch {
        skippedFiles.push(f.name);
      }
    }
    if (skippedFiles.length > 0) {
      const okToProceed = confirm(`以下の写真はブラウザで変換できなかったためスキップされます（HEIC非対応環境など）:\n${skippedFiles.join(', ')}\n\nこのまま本文・位置情報を保存しますか？`);
      if (!okToProceed) return;
    }
    photos.sort((a, b) => {
      const ta = typeof parsePhotoTimestampMs === 'function' ? (parsePhotoTimestampMs(a && a.ts) || 0) : Number((a && a.ts) || 0);
      const tb = typeof parsePhotoTimestampMs === 'function' ? (parsePhotoTimestampMs(b && b.ts) || 0) : Number((b && b.ts) || 0);
      return tb - ta;
    });
  } finally {
    btn.disabled = false;
    btn.textContent = origLabel;
  }

  if (!body && !titleTrimmed && photos.length === 0 && !hasKeptExistingPhotos && !hasLocations) {
    alert('本文、タイトル、写真、場所のいずれかを入力してください');
    return;
  }

  const dateVal = document.getElementById('d-date').value;
  const timeEl = document.getElementById('d-time');
  const timeVal = timeEl ? String(timeEl.value || '').trim() : '';
  const locsCopy = diaryLocations.map(l => {
    const o = { name: l.name, lat: l.lat, lng: l.lng };
    if (l.time) o.time = l.time;
    return o;
  });
  const payload = {
    date: dateVal,
    time: timeVal,
    title: titleVal,
    location: locsCopy.map(l => l.name).join('\n'),
    locations: locsCopy,
    body,
    photos,
    clientRequestId: generateClientRequestId(),
  };
  saveLocationToHistory(locsCopy);
  if (isEdit) {
    payload.row = targetDiary.row;
    payload.id = targetDiary.id;
    payload.removeUrls = Array.from(removedPhotoUrls);
    payload.baseUpdatedAt = targetDiary.updatedAt || '';
  }
  const actionName = isEdit ? 'updateDiary' : 'addDiary';
  const draftDate = dateVal;
  const draftEntryId = isEdit ? targetDiary.id : 'new';
  const prevAutoDraftKey = activeDiaryAutoDraftKey;
  const pendingOsmForSave = typeof takePendingOsmQueueItems === 'function' ? takePendingOsmQueueItems() : [];

  const queueDiaryOffline = async (offlinePhotoList) => {
    const queueId = `q_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    let photoIds = [];
    let finalPhotos = offlinePhotoList;
    if (Array.isArray(offlinePhotoList) && offlinePhotoList.length > 0 && typeof storeOfflinePhotosForQueue === 'function') {
      const pRes = await storeOfflinePhotosForQueue(queueId, offlinePhotoList);
      if (!pRes.ok && pRes.limitExceeded) {
        const saveTextOnly = typeof confirm === 'function'
          ? confirm(`${pRes.message}\n\n[OK]: 写真なしでテキストのみ保存\n[キャンセル]: 編集に戻る`)
          : true;
        if (!saveTextOnly) return { cancelled: true };
        finalPhotos = [];
      } else if (pRes.ok) {
        photoIds = pRes.photoIds;
      }
    }
    const queuePayload = { ...payload, photos: [] };
    if (finalPhotos.length === 0) queuePayload.photos = [];
    const tempKey = isEdit ? targetDiary.id : `temp-${Date.now()}`;
    const weekdays = ['日', '月', '火', '水', '木', '金', '土'];
    const wd = weekdays[new Date(`${dateVal}T00:00:00+09:00`).getDay()] || '';
    const buildKeptMediaForEdit = () => {
      if (!isEdit || !targetDiary) return { urls: [], ids: [], timestamps: [] };
      const origUrls = Array.isArray(targetDiary.imageUrls) ? targetDiary.imageUrls : [];
      const origIds = Array.isArray(targetDiary.imageIds) ? targetDiary.imageIds : [];
      const origStamps = Array.isArray(targetDiary.imageTimestamps) ? targetDiary.imageTimestamps : [];
      const hasStamps = origStamps.length > 0;
      const urls = [];
      const ids = [];
      const timestamps = [];
      origUrls.forEach((u, i) => {
        if (removedPhotoUrls.has(u)) return;
        urls.push(u);
        if (origIds[i]) ids.push(origIds[i]);
        if (hasStamps) timestamps.push(origStamps[i] !== undefined ? origStamps[i] : null);
      });
      return { urls, ids, timestamps };
    };
    const keptMedia = buildKeptMediaForEdit();
    const optEntry = {
      row: isEdit ? targetDiary.row : 0,
      id: tempKey,
      date: dateVal,
      weekday: wd,
      time: timeVal,
      title: titleVal,
      body,
      location: payload.location,
      locations: locsCopy,
      imageCount: isEdit ? keptMedia.urls.length + finalPhotos.length : finalPhotos.length,
      imageUrls: keptMedia.urls,
      imageIds: keptMedia.ids,
      imageTimestamps: keptMedia.timestamps,
      mealType: isEdit ? (targetDiary.mealType || '') : '',
      calories: isEdit && targetDiary.calories !== undefined ? targetDiary.calories : '',
      protein: isEdit && targetDiary.protein !== undefined ? targetDiary.protein : '',
      fat: isEdit && targetDiary.fat !== undefined ? targetDiary.fat : '',
      carbs: isEdit && targetDiary.carbs !== undefined ? targetDiary.carbs : '',
      nutritionAdvice: isEdit ? (targetDiary.nutritionAdvice || '') : '',
      derivedNutrition: isEdit ? (targetDiary.derivedNutrition || null) : null,
      sleepWorkout: isEdit ? (targetDiary.sleepWorkout || null) : null,
      updatedAt: isEdit ? (targetDiary.updatedAt || '') : '',
      _pendingSync: true,
    };
    if (typeof enqueueOfflineOperation === 'function') {
      await enqueueOfflineOperation({
        queueId,
        kind: 'diary',
        action: actionName,
        localTempId: String(tempKey).startsWith('temp-') ? String(tempKey) : '',
        row: isEdit ? targetDiary.row : 0,
        id: isEdit ? targetDiary.id : '',
        baseUpdatedAt: isEdit ? (targetDiary.updatedAt || '') : '',
        payload: queuePayload,
        photoIds,
        optimisticEntry: optEntry,
      });
    }
    clearPendingDiaryDraft();
    clearDiaryAutoDraft(draftDate, draftEntryId, prevAutoDraftKey);
    editingDiary = null;
    diaryEditSnapshot = null;
    closeModals(true);
    if (isEdit) {
      const idx = diaryData.findIndex(x => (targetDiary.row && x.row === targetDiary.row) || String(x.id) === String(targetDiary.id));
      if (idx >= 0) diaryData[idx] = optEntry;
    } else {
      diaryData.unshift(optEntry);
      switchTab('diary', { skipUnsavedCheck: true });
    }
    renderDiary();
    if (activeDetailView && activeDetailView.type === 'diary' && isEdit) {
      renderDiaryDetailView(optEntry);
    }
    if (document.getElementById('view-nutrition').style.display !== 'none') renderNutritionView();
    if (typeof saveOfflineCache === 'function') await saveOfflineCache('diary', { entries: diaryData });
    showToast('📤 オフラインのため送信キューに保存しました', 'info', null, 3000);
    return { queued: true };
  };

  if (typeof isAppOffline === 'function' && isAppOffline()) {
    await queueDiaryOffline(photos);
    return;
  }

  // サーバー保存成功まで自動下書きも確実に保持（失敗時はそのまま残る）
  saveDiaryAutoDraftNow({ force: true });
  // 成功が確認できるまで端末内（localStorage）に下書きを永続保持
  savePendingDiaryDraft({ action: actionName, payload, savedAt: Date.now() });

  // 楽観的更新：即座にモーダルを閉じてタイムラインへ仮反映
  const weekdays = ['日', '月', '火', '水', '木', '金', '土'];
  const wd = weekdays[new Date(`${dateVal}T00:00:00+09:00`).getDay()] || '';
  const snapshot = diaryData.map(x => ({ ...x }));
  const tempKey = isEdit ? targetDiary.id : `temp-${Date.now()}`;
  const keptOnlineMedia = (() => {
    if (!isEdit || !targetDiary) return { urls: [], ids: [], timestamps: [] };
    const origUrls = Array.isArray(targetDiary.imageUrls) ? targetDiary.imageUrls : [];
    const origIds = Array.isArray(targetDiary.imageIds) ? targetDiary.imageIds : [];
    const origStamps = Array.isArray(targetDiary.imageTimestamps) ? targetDiary.imageTimestamps : [];
    const hasStamps = origStamps.length > 0;
    const urls = [];
    const ids = [];
    const timestamps = [];
    origUrls.forEach((u, i) => {
      if (removedPhotoUrls.has(u)) return;
      urls.push(u);
      if (origIds[i]) ids.push(origIds[i]);
      if (hasStamps) timestamps.push(origStamps[i] !== undefined ? origStamps[i] : null);
    });
    return { urls, ids, timestamps };
  })();
  const optimisticItem = {
    row: isEdit ? targetDiary.row : 0,
    id: tempKey,
    date: dateVal,
    weekday: wd,
    time: timeVal,
    title: titleVal,
    body,
    location: payload.location,
    locations: locsCopy,
    imageCount: isEdit ? keptOnlineMedia.urls.length + photos.length : photos.length,
    imageUrls: keptOnlineMedia.urls,
    imageIds: keptOnlineMedia.ids,
    imageTimestamps: keptOnlineMedia.timestamps,
    mealType: isEdit ? (targetDiary.mealType || '') : '',
    calories: isEdit && targetDiary.calories !== undefined ? targetDiary.calories : '',
    protein: isEdit && targetDiary.protein !== undefined ? targetDiary.protein : '',
    fat: isEdit && targetDiary.fat !== undefined ? targetDiary.fat : '',
    carbs: isEdit && targetDiary.carbs !== undefined ? targetDiary.carbs : '',
    nutritionAdvice: isEdit ? (targetDiary.nutritionAdvice || '') : '',
    derivedNutrition: isEdit ? (targetDiary.derivedNutrition || null) : null,
    sleepWorkout: isEdit ? (targetDiary.sleepWorkout || null) : null,
  };

  editingDiary = null;
  diaryEditSnapshot = null;
  closeModals(true);
  if (isEdit) {
    const idx = diaryData.findIndex(x => (targetDiary.row && x.row === targetDiary.row) || String(x.id) === String(targetDiary.id));
    if (idx >= 0) diaryData[idx] = optimisticItem;
  } else {
    diaryData.unshift(optimisticItem);
    switchTab('diary', { skipUnsavedCheck: true });
  }
  renderDiary();
  if (activeDetailView && activeDetailView.type === 'diary' && isEdit) {
    renderDiaryDetailView(optimisticItem);
  }
  if (document.getElementById('view-nutrition').style.display !== 'none') renderNutritionView();
  showToast('日記を保存中...', 'info', null, 0);

  const sendDiary = async () => {
    try {
      const res = await apiPost(actionName, payload);
      if (res && res.conflict) {
        clearPendingDiaryDraft();
        if (typeof enqueueOfflineOperation === 'function') {
          const qItem = await enqueueOfflineOperation({
            kind: 'diary',
            action: actionName,
            row: isEdit ? targetDiary.row : 0,
            id: isEdit ? targetDiary.id : '',
            baseUpdatedAt: isEdit ? (targetDiary.updatedAt || '') : '',
            payload,
            optimisticEntry: optimisticItem,
          });
          qItem.status = 'conflict';
          qItem.conflictServerEntry = res.serverEntry || null;
          await idbPut('queue', qItem, 'queueId');
          await renderOfflineStatusBar();
          openConflictResolutionModal(qItem);
        }
        return;
      }
      if (!res || !res.ok) throw new Error((res && res.error) || '保存に失敗しました');
      clearPendingDiaryDraft();
      clearDiaryAutoDraft(draftDate, draftEntryId, prevAutoDraftKey);
      if (res.failedPhotos && res.failedPhotos.length > 0) {
        alert(`日記は保存されましたが、以下の写真アップロードに失敗しました:\n${res.failedPhotos.join(', ')}`);
      }
      if (res.entry) {
        const idx = diaryData.findIndex(x => String(x.id) === String(tempKey) || (res.entry.row && x.row === res.entry.row));
        if (idx >= 0) diaryData[idx] = res.entry;
        else diaryData.unshift(res.entry);
        renderDiary();
        if (activeDetailView && activeDetailView.type === 'diary' &&
            (Number(activeDetailView.row) === Number(res.entry.row) || String(activeDetailView.id) === String(res.entry.id))) {
          renderDiaryDetailView(res.entry);
        }
        if (document.getElementById('view-nutrition').style.display !== 'none') renderNutritionView();
        if (typeof saveOfflineCache === 'function') saveOfflineCache('diary', { entries: diaryData });
      }
      showToast('保存しました', 'success', null, 2000);
      if (pendingOsmForSave.length > 0 && typeof flushPendingOsmQueueItems === 'function') {
        flushPendingOsmQueueItems({
          items: pendingOsmForSave,
          diaryId: String((res.entry && res.entry.id) || (isEdit ? targetDiary.id : '') || ''),
          diaryDate: dateVal,
          savedLocations: locsCopy,
        });
      }
    } catch (err) {
      if (typeof isNetworkLikeError === 'function' && isNetworkLikeError(err)) {
        const qOutcome = await queueDiaryOffline(photos);
        if (qOutcome && qOutcome.queued) return;
      }
      const errMsg = (err && err.message) ? err.message : String(err);
      diaryData = snapshot;
      renderDiary();
      if (document.getElementById('view-nutrition').style.display !== 'none') renderNutritionView();
      showUnsentDiaryBar(errMsg);
      showToast(`⚠️ 保存できませんでした（入力内容は保持しています）: ${errMsg}`, 'error', () => {
        diaryData = isEdit
          ? snapshot.map(x => ((targetDiary.row && x.row === targetDiary.row) || String(x.id) === String(targetDiary.id)) ? optimisticItem : x)
          : [optimisticItem, ...snapshot];
        renderDiary();
        showToast('日記を再送中...', 'info', null, 0);
        sendDiary();
      }, 0);
    }
  };
  sendDiary();
}

async function deleteCurrentDiary() {
  if (!editingDiary) return;
  if (typeof isAppOffline === 'function' && isAppOffline()) {
    if (typeof showOfflineUnsupportedNotice === 'function') showOfflineUnsupportedNotice('日記の削除');
    return;
  }
  if (!confirm(`「${editingDiary.date} ${editingDiary.title || '(無題)'}」を削除しますか？（元に戻せません）`)) return;
  const target = editingDiary;
  const snapshot = diaryData.map(x => ({ ...x }));
  diaryData = diaryData.filter(x => !(target.row && x.row === target.row) && String(x.id) !== String(target.id));
  editingDiary = null;
  diaryEditSnapshot = null;
  closeModals(true);
  if (activeDetailView && activeDetailView.type === 'diary') closeDiaryDetailView(false);
  renderDiary();
  if (document.getElementById('view-nutrition').style.display !== 'none') renderNutritionView();
  showToast('日記を削除中...', 'info', null, 0);

  try {
    const res = await apiPost('deleteDiary', { row: target.row, id: target.id });
    if (!res || !res.ok) throw new Error((res && res.error) || '削除に失敗しました');
    clearDiaryAutoDraft(target.date, target.id);
    showToast('日記を削除しました', 'success', null, 2200);
  } catch (err) {
    diaryData = snapshot;
    renderDiary();
    if (document.getElementById('view-nutrition').style.display !== 'none') renderNutritionView();
    showToast(`削除失敗（元に戻しました）: ${err.message || err}`, 'error', null, 5000);
  }
}

// ============================================================
// 3-75: タイムライン下書きプレビュー＆本文挿入UI（モーダル・インライン共通）
// ============================================================
let modalTimelinePreviewOpen = false;
const inlineTimelinePreviewRows = new Set();

function buildTimelinePreviewPanelHtml(locs, mode, rowNum, currentBodyText) {
  const res = typeof generateDiaryTimelineDraft === 'function'
    ? generateDiaryTimelineDraft(locs)
    : { text: '', hasLocations: false };
  if (!res.hasLocations || !res.text) return '';
  const hasBody = String(currentBodyText || '').trim().length > 0;
  const r = Number(rowNum || 0);
  const actionsHtml = hasBody
    ? `<button type="button" class="btn-sm primary" onclick="insertTimelineDraftToBody('${mode}', ${r}, 'prepend')">⬆ 先頭へ挿入</button>
       <button type="button" class="btn-sm primary" onclick="insertTimelineDraftToBody('${mode}', ${r}, 'append')">⬇ 末尾へ追記</button>`
    : `<button type="button" class="btn-sm primary" onclick="insertTimelineDraftToBody('${mode}', ${r}, 'replace')">📝 本文へ挿入</button>`;
  const closeFn = mode === 'modal' ? 'closeModalTimelineDraftPreview()' : `closeInlineTimelineDraftPreview(${r})`;
  return `
    <div class="timeline-preview-head">
      <span>🕒 タイムライン下書きプレビュー（自動更新）</span>
      <button type="button" class="btn-sm" onclick="${closeFn}">閉じる</button>
    </div>
    <pre class="timeline-preview-pre" id="${mode === 'modal' ? 'diary-timeline-preview-text' : `inline-timeline-preview-text-${r}`}">${esc(res.text)}</pre>
    <div class="timeline-preview-actions">
      ${actionsHtml}
    </div>`;
}

function syncModalTimelineDraftUi() {
  if (typeof document === 'undefined') return;
  const btn = document.getElementById('btn-diary-timeline-draft');
  const hint = document.getElementById('diary-timeline-hint');
  const box = document.getElementById('diary-timeline-preview');
  const hasLocs = Array.isArray(diaryLocations) && diaryLocations.length > 0;
  if (btn) {
    btn.disabled = !hasLocs;
    btn.title = hasLocs ? '登録済み位置情報からタイムライン下書きを生成' : '位置情報を1件以上追加すると生成できます';
  }
  if (hint) {
    hint.textContent = hasLocs ? '' : '位置情報を1件以上追加すると生成できます';
  }
  if (!box) return;
  if (!hasLocs || !modalTimelinePreviewOpen) {
    if (!hasLocs) modalTimelinePreviewOpen = false;
    box.style.display = 'none';
    box.innerHTML = '';
    return;
  }
  const bodyEl = document.getElementById('d-body');
  box.innerHTML = buildTimelinePreviewPanelHtml(diaryLocations, 'modal', 0, bodyEl ? bodyEl.value : '');
  box.style.display = 'block';
}

function openModalTimelineDraftPreview() {
  if (!Array.isArray(diaryLocations) || diaryLocations.length === 0) return;
  modalTimelinePreviewOpen = true;
  syncModalTimelineDraftUi();
}

function closeModalTimelineDraftPreview() {
  modalTimelinePreviewOpen = false;
  syncModalTimelineDraftUi();
}

function syncInlineTimelineDraftUi(rowNum) {
  if (typeof document === 'undefined') return;
  const r = Number(rowNum);
  const btn = document.getElementById(`inline-timeline-btn-${r}`);
  const hint = document.getElementById(`inline-timeline-hint-${r}`);
  const box = document.getElementById(`inline-timeline-preview-${r}`);
  const hasLocs = Array.isArray(inlineDiaryLocations) && inlineDiaryLocations.length > 0;
  if (btn) {
    btn.disabled = !hasLocs;
    btn.title = hasLocs ? '登録済み位置情報からタイムライン下書きを生成' : '位置情報を1件以上追加すると生成できます';
  }
  if (hint) {
    hint.textContent = hasLocs ? '' : '位置情報を1件以上追加すると生成できます';
  }
  if (!box) return;
  if (!hasLocs || !inlineTimelinePreviewRows.has(r)) {
    if (!hasLocs) inlineTimelinePreviewRows.delete(r);
    box.style.display = 'none';
    box.innerHTML = '';
    return;
  }
  const ta = document.getElementById(`inline-ta-diary-${r}`);
  box.innerHTML = buildTimelinePreviewPanelHtml(inlineDiaryLocations, 'inline', r, ta ? ta.value : '');
  box.style.display = 'block';
}

function openInlineTimelineDraftPreview(rowNum) {
  if (!Array.isArray(inlineDiaryLocations) || inlineDiaryLocations.length === 0) return;
  inlineTimelinePreviewRows.add(Number(rowNum));
  syncInlineTimelineDraftUi(rowNum);
}

function closeInlineTimelineDraftPreview(rowNum) {
  inlineTimelinePreviewRows.delete(Number(rowNum));
  syncInlineTimelineDraftUi(rowNum);
}

function insertTimelineDraftToBody(mode, rowNum, position) {
  const r = Number(rowNum || 0);
  const locs = mode === 'modal' ? diaryLocations : inlineDiaryLocations;
  const draftText = typeof buildDiaryTimelineDraftText === 'function' ? buildDiaryTimelineDraftText(locs) : '';
  if (!draftText) return;
  const bodyEl = mode === 'modal'
    ? document.getElementById('d-body')
    : document.getElementById(`inline-ta-diary-${r}`);
  if (!bodyEl) return;

  const cur = String(bodyEl.value || '');
  if (!cur.trim() || position === 'replace') {
    bodyEl.value = draftText;
  } else if (position === 'prepend') {
    bodyEl.value = `${draftText}\n\n${cur.replace(/^\n+/, '')}`;
  } else {
    bodyEl.value = `${cur.replace(/\n+$/, '')}\n\n${draftText}`;
  }

  if (typeof autoResizeTextarea === 'function') {
    autoResizeTextarea(bodyEl, mode === 'modal' ? 124 : 96);
  }
  if (mode === 'modal') {
    if (typeof scheduleDiaryAutoDraftSave === 'function') scheduleDiaryAutoDraftSave();
    closeModalTimelineDraftPreview();
  } else {
    closeInlineTimelineDraftPreview(r);
  }
  if (typeof showToast === 'function') {
    showToast('タイムライン下書きを本文へ挿入しました', 'success', null, 2200);
  }
}


