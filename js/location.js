function hasValidCoords(loc) {
  return Boolean(
    loc &&
    loc.lat !== null && loc.lat !== undefined && loc.lat !== '' && !isNaN(Number(loc.lat)) &&
    loc.lng !== null && loc.lng !== undefined && loc.lng !== '' && !isNaN(Number(loc.lng))
  );
}

function isSameLocationSpot(a, b) {
  if (!a || !b) return false;
  const nameA = String(a.name || '').trim();
  const nameB = String(b.name || '').trim();
  if (!nameA || nameA !== nameB) return false;
  if (!hasValidCoords(a) || !hasValidCoords(b)) return false;
  const latA = Number(a.lat), lngA = Number(a.lng);
  const latB = Number(b.lat), lngB = Number(b.lng);
  if (latA.toFixed(3) === latB.toFixed(3) && lngA.toFixed(3) === lngB.toFixed(3)) return true;
  return calcDistanceMeters(latA, lngA, latB, lngB) <= 100;
}

function filterLocationCandidatesAgainstExisting(cands, existingList, opts = {}) {
  const existing = Array.isArray(existingList) ? existingList : [];
  if (opts && opts.allowRevisit) {
    const last = existing.length > 0 ? existing[existing.length - 1] : null;
    const lastName = last ? String(last.name || '').trim() : '';
    return (cands || [])
      .filter(c => c && c.name && !(last && isSameLocationSpot(last, c)))
      .map(c => ({
        ...c,
        isCoordUpdate: Boolean(lastName && lastName === String(c.name).trim()),
      }));
  }
  const existingByName = new Map();
  existing.forEach(l => {
    const n = String((l && l.name) || '').trim();
    if (n && !existingByName.has(n)) existingByName.set(n, l);
  });
  return (cands || [])
    .filter(c => c && c.name && !existing.some(ex => isSameLocationSpot(ex, c)))
    .map(c => ({
      ...c,
      isCoordUpdate: existingByName.has(String(c.name).trim()),
    }));
}

function formatLocationCandidateSub(c) {
  const baseSub = String((c && c.sub) || '').trim();
  if (!hasValidCoords(c)) return baseSub;
  const coordText = `${Number(c.lat).toFixed(4)}, ${Number(c.lng).toFixed(4)}`;
  if (baseSub.includes(coordText)) return baseSub;
  return baseSub ? `${baseSub} (${coordText})` : `座標: ${coordText}`;
}

function resolveInlineLocationCoords(name, explicitLat, explicitLng) {
  const cleanName = String(name || '').trim();
  // 1. 対象日記の既存スポット座標を最優先
  if (inlineDiaryOrigCoords.has(cleanName)) {
    const orig = inlineDiaryOrigCoords.get(cleanName);
    if (orig && orig.lat !== null && orig.lng !== null) return { lat: orig.lat, lng: orig.lng };
  }
  // 候補から明示座標が渡された場合
  if (explicitLat !== null && explicitLat !== undefined && explicitLat !== '' &&
      explicitLng !== null && explicitLng !== undefined && explicitLng !== '' &&
      !isNaN(Number(explicitLat)) && !isNaN(Number(explicitLng))) {
    return { lat: Number(explicitLat), lng: Number(explicitLng) };
  }
  // 2. 場所プリセット（自宅・会社）
  const preset = resolveLocationPresetCoords(cleanName);
  if (preset && preset.lat !== null && preset.lng !== null) {
    return { lat: Number(preset.lat), lng: Number(preset.lng) };
  }
  // 3. 過去の場所履歴キャッシュ
  const hist = getDiaryLocationHistory('');
  const found = hist.find(h => h.name === cleanName && h.lat !== null && h.lng !== null);
  if (found) return { lat: Number(found.lat), lng: Number(found.lng) };
  return { lat: null, lng: null };
}

let locChipIdSeq = 0;
let pendingChipSearchTarget = null;

function ensureLocationChipId(loc) {
  if (!loc || typeof loc !== 'object') return '';
  if (!loc._chipId) {
    locChipIdSeq += 1;
    const id = `chip_${Date.now()}_${locChipIdSeq}`;
    Object.defineProperty(loc, '_chipId', {
      value: id,
      writable: true,
      configurable: true,
      enumerable: false,
    });
  }
  return loc._chipId;
}

function clearPendingChipSearchTarget(mode, rowNum) {
  if (!pendingChipSearchTarget) return;
  if (!mode || (pendingChipSearchTarget.mode === mode && (mode !== 'inline' || Number(pendingChipSearchTarget.rowNum) === Number(rowNum)))) {
    pendingChipSearchTarget = null;
  }
}

function normalizeLocationMatchKey(str) {
  return String(str || '').trim().replace(/[\s\u3000]+/g, '').toLowerCase();
}

function isAddressLikeLocationName(str) {
  const s = String(str || '').trim();
  if (!s) return false;
  if (/[都道府県市区町村].*([0-9０-９]+[-－ー丁目番地号]|[丁目番地号])/.test(s)) return true;
  if (/^[〒]?\d{3}-?\d{4}/.test(s)) return true;
  return false;
}

function isSimilarLocationName(itemKey, nameKeys) {
  if (!itemKey || !Array.isArray(nameKeys) || nameKeys.length === 0) return false;
  return nameKeys.some(k =>
    k === itemKey ||
    (k.length >= 4 && itemKey.length >= 4 && (itemKey.includes(k) || k.includes(itemKey)))
  );
}

function resolveTargetChipIndexForUpgrade(list, { chipId, originalName, newName, lat, lng, searchQuery } = {}) {
  if (!Array.isArray(list) || list.length === 0) return -1;
  // 1. 呼び出し元チップの一意識別子（_chipId）で特定（非同期完了までの並び替えによる誤上書きを防止）
  if (chipId) {
    const byId = list.findIndex(l => l && l._chipId === chipId);
    if (byId >= 0) return byId;
  }
  // 2. 場所入力欄からの同名・空白揺れ・部分一致の新規登録等：最も新しい座標なしチップ1件を統合対象とする（3-80 / 3-90）
  const origKey = normalizeLocationMatchKey(originalName);
  const nextKey = normalizeLocationMatchKey(newName);
  const queryKey = normalizeLocationMatchKey(searchQuery);
  const nameKeys = [origKey, nextKey, queryKey].filter(Boolean);
  for (let i = list.length - 1; i >= 0; i--) {
    const l = list[i];
    if (!l || hasValidCoords(l)) continue;
    const itemKey = normalizeLocationMatchKey(l.name);
    if (isSimilarLocationName(itemKey, nameKeys)) {
      return i;
    }
  }
  // 3. 同一・近接座標（150m以内）の既存チップ統合（3-92: 座標あり既存チップは「末尾かつ名称が一致／類似」する場合のみ統合し、別施設の誤上書き・3-78非連続再訪の上書きを絶対防止）
  const hasNewCoord = Number.isFinite(Number(lat)) && Number.isFinite(Number(lng)) && lat !== null && lng !== null && lat !== '' && lng !== '';
  if (hasNewCoord && typeof calcDistanceMeters === 'function' && nameKeys.length > 0) {
    const targetLat = Number(lat);
    const targetLng = Number(lng);
    const lastIdx = list.length - 1;
    const lastChip = list[lastIdx];
    if (lastChip && hasValidCoords(lastChip)) {
      const dist = calcDistanceMeters(Number(lastChip.lat), Number(lastChip.lng), targetLat, targetLng);
      const itemKey = normalizeLocationMatchKey(lastChip.name);
      if (Number.isFinite(dist) && dist <= 150 && isSimilarLocationName(itemKey, nameKeys)) {
        return lastIdx;
      }
    }
  }
  // 4. 住所文字列から作られた直近の座標なしチップを統合対象とする（3-90）
  for (let i = list.length - 1; i >= 0; i--) {
    const l = list[i];
    if (!l || hasValidCoords(l)) continue;
    if (isAddressLikeLocationName(l.name)) {
      return i;
    }
  }
  return -1;
}

function applyCoordUpgradeInPlace(list, idx, { name, lat, lng }) {
  if (!Array.isArray(list) || idx < 0 || idx >= list.length) return null;
  const prev = list[idx];
  const prevTime = prev ? normalizeLocationTimeStr(prev.time) : '';
  const prevChipId = prev ? ensureLocationChipId(prev) : '';
  const nextLoc = {
    name: String(name || (prev && prev.name) || '').trim(),
    lat: Number(lat),
    lng: Number(lng),
  };
  if (prevTime) nextLoc.time = prevTime;
  if (prevChipId) {
    Object.defineProperty(nextLoc, '_chipId', {
      value: prevChipId,
      writable: true,
      configurable: true,
      enumerable: false,
    });
  } else {
    ensureLocationChipId(nextLoc);
  }
  list[idx] = nextLoc;
  return nextLoc;
}

function buildInlineLocChipsHtml(rowNum) {
  const r = Number(rowNum);
  const len = inlineDiaryLocations.length;
  return inlineDiaryLocations.map((l, idx) => {
    ensureLocationChipId(l);
    const coordTag = (l.lat !== null && l.lng !== null) ? ' title="座標あり"' : '';
    const hasCoord = l.lat !== null && l.lng !== null;
    const tVal = normalizeLocationTimeStr(l.time);
    const timeCtrl = `<input type="time" class="loc-time-input" value="${esc(tVal)}" onchange="updateInlineDiaryLocationTime(${r}, ${idx}, this.value)" onclick="event.stopPropagation()" aria-label="${esc(l.name)}の時刻" title="滞在・訪問時刻（任意）">${tVal ? `<button type="button" class="loc-time-clear-btn" onclick="event.stopPropagation(); updateInlineDiaryLocationTime(${r}, ${idx}, '')" title="時刻をクリア">🕒✕</button>` : ''}`;
    const osmBtn = hasCoord
      ? ''
      : `<button type="button" onclick="openOsmRegisterFromEditChip('inline', ${idx}, ${r})" title="この地点をOSMに登録・座標を設定">🌍</button><button type="button" onclick="searchInlineCoordsForChip(${r}, ${idx})" title="この場所の座標を検索して設定">🔍</button>`;
    const renameOtherBtn = String(l.name || '').trim() === 'その他'
      ? `<button type="button" class="loc-rename-other-btn" onclick="event.stopPropagation(); openRenameOtherLocationModal('inline', ${idx}, ${r})" title="「その他」の場所名を差し替え">✏️</button>`
      : '';
    const leftBtn = (len > 1 && idx > 0) ? `<button type="button" class="inline-loc-move-btn" onclick="moveInlineDiaryLocation(${r}, ${idx}, -1)" title="前へ">◀</button>` : '';
    const rightBtn = (len > 1 && idx < len - 1) ? `<button type="button" class="inline-loc-move-btn" onclick="moveInlineDiaryLocation(${r}, ${idx}, 1)" title="後ろへ">▶</button>` : '';
    return `<span class="loc-chip${hasCoord ? '' : ' loc-no-coord'}"${coordTag}>${hasCoord ? '📍' : '🏷️'} ${esc(l.name)}${renameOtherBtn}${timeCtrl}${osmBtn}${leftBtn}${rightBtn}<button type="button" onclick="removeInlineDiaryLocation(${r}, ${idx})" title="削除">×</button></span>`;
  }).join('');
}

function searchInlineCoordsForChip(rowNum, idx) {
  const r = Number(rowNum);
  const loc = inlineDiaryLocations[Number(idx)];
  if (!loc) return;
  const chipId = ensureLocationChipId(loc);
  pendingChipSearchTarget = { mode: 'inline', rowNum: r, chipId, originalName: loc.name };
  const input = document.getElementById(`inline-loc-input-diary-${r}`);
  if (input) input.value = loc.name;
  searchInlineLocationByKeyword(r);
}

function updateInlineDiaryLocationTime(rowNum, idx, newTime) {
  const loc = inlineDiaryLocations[Number(idx)];
  if (!loc) return;
  const norm = normalizeLocationTimeStr(newTime);
  if (norm) loc.time = norm;
  else delete loc.time;
  renderInlineDiaryLocChips(rowNum);
}

function renderInlineDiaryLocChips(rowNum) {
  const r = Number(rowNum);
  const box = document.getElementById(`inline-loc-chips-diary-${r}`);
  if (box) box.innerHTML = buildInlineLocChipsHtml(r);
  if (typeof syncInlineTimelineDraftUi === 'function') syncInlineTimelineDraftUi(r);
}

function moveInlineDiaryLocation(rowNum, idx, delta) {
  const next = idx + delta;
  if (next < 0 || next >= inlineDiaryLocations.length) return;
  const tmp = inlineDiaryLocations[idx];
  inlineDiaryLocations[idx] = inlineDiaryLocations[next];
  inlineDiaryLocations[next] = tmp;
  renderInlineDiaryLocChips(rowNum);
}

const inlineLocHideTimers = new Map();
let locHistoryManualOpen = false;
const inlineLocHistoryManualOpen = new Set();

function syncModalLocHistoryBtnUi() {
  if (typeof document === 'undefined') return;
  const btn = document.getElementById('btn-loc-history');
  if (!btn) return;
  if (btn.classList && typeof btn.classList.toggle === 'function') {
    btn.classList.toggle('active', locHistoryManualOpen);
  }
  if (typeof btn.setAttribute === 'function') {
    btn.setAttribute('aria-expanded', locHistoryManualOpen ? 'true' : 'false');
  }
}

function syncInlineLocHistoryBtnUi(rowNum) {
  if (typeof document === 'undefined') return;
  const r = Number(rowNum);
  const btn = document.getElementById(`btn-inline-loc-history-${r}`);
  if (!btn) return;
  const active = inlineLocHistoryManualOpen.has(r);
  if (btn.classList && typeof btn.classList.toggle === 'function') {
    btn.classList.toggle('active', active);
  }
  if (typeof btn.setAttribute === 'function') {
    btn.setAttribute('aria-expanded', active ? 'true' : 'false');
  }
}

function resetInlineLocationHistoryState(rowNum) {
  if (rowNum !== undefined && rowNum !== null) {
    const r = Number(rowNum);
    inlineLocHistoryManualOpen.delete(r);
    syncInlineLocHistoryBtnUi(r);
    return;
  }
  const prevRows = Array.from(inlineLocHistoryManualOpen);
  inlineLocHistoryManualOpen.clear();
  prevRows.forEach(r => syncInlineLocHistoryBtnUi(r));
}

function returnFocusToDiaryBody(mode, rowNum) {
  if (typeof document === 'undefined') return;
  const osmModal = document.getElementById('modal-osm-register');
  if (osmModal && osmModal.classList && osmModal.classList.contains('open')) return;
  const target = mode === 'inline'
    ? document.getElementById(`inline-ta-diary-${Number(rowNum)}`)
    : document.getElementById('d-body');
  if (target && typeof focusEditorBodyAtEnd === 'function') {
    focusEditorBodyAtEnd(target);
  }
}

function cancelInlineLocHideTimer(rowNum) {
  const r = Number(rowNum);
  const t = inlineLocHideTimers.get(r);
  if (t) {
    clearTimeout(t);
    inlineLocHideTimers.delete(r);
  }
}

function closeInlineLocSuggestions(rowNum) {
  const r = Number(rowNum);
  cancelInlineLocHideTimer(r);
  inlineLocHistoryManualOpen.delete(r);
  syncInlineLocHistoryBtnUi(r);
  const box = document.getElementById(`inline-loc-suggest-diary-${r}`);
  if (box) {
    if (box.dataset) box.dataset.pinned = '';
    box.classList.remove('open');
    box.style.display = 'none';
    box.innerHTML = '';
  }
}

function addInlineDiaryLocation(rowNum, rawName, explicitLat, explicitLng, opts = {}) {
  const name = String(rawName || '').trim();
  if (!name) return;
  const r = Number(rowNum);
  const skipFocus = Boolean(opts && opts.skipFocusReturn);
  const input = document.getElementById(`inline-loc-input-diary-${r}`);
  const statusEl = document.getElementById(`inline-loc-status-diary-${r}`);
  const hasExplicit = hasValidCoords({ lat: explicitLat, lng: explicitLng });
  const explicitTargetChipId = (opts && opts.targetChipId)
    ? String(opts.targetChipId)
    : ((hasExplicit && pendingChipSearchTarget && pendingChipSearchTarget.mode === 'inline' && Number(pendingChipSearchTarget.rowNum) === r)
      ? pendingChipSearchTarget.chipId
      : '');
  const explicitTargetOrigName = (opts && opts.targetOriginalName)
    ? String(opts.targetOriginalName)
    : ((explicitTargetChipId && pendingChipSearchTarget) ? pendingChipSearchTarget.originalName : '');
  if (explicitTargetChipId && hasExplicit) {
    clearPendingChipSearchTarget('inline', r);
    const targetIdx = resolveTargetChipIndexForUpgrade(inlineDiaryLocations, {
      chipId: explicitTargetChipId,
      originalName: explicitTargetOrigName,
      newName: name,
    });
    if (targetIdx >= 0) {
      const upgraded = applyCoordUpgradeInPlace(inlineDiaryLocations, targetIdx, {
        name,
        lat: Number(explicitLat),
        lng: Number(explicitLng),
      });
      inlineDiaryOrigCoords.set(upgraded.name, { lat: upgraded.lat, lng: upgraded.lng });
      saveLocationToHistory([upgraded]);
      renderInlineDiaryLocChips(r);
      if (input) input.value = '';
      closeInlineLocSuggestions(r);
      if (statusEl) {
        statusEl.textContent = `座標を更新しました: ${upgraded.name} (${upgraded.lat.toFixed(4)}, ${upgraded.lng.toFixed(4)})`;
      }
      if (!skipFocus) returnFocusToDiaryBody('inline', r);
      return;
    }
  }
  const lastIdx = inlineDiaryLocations.length - 1;
  const last = lastIdx >= 0 ? inlineDiaryLocations[lastIdx] : null;
  const explicitTime = (opts && opts.time !== undefined) ? normalizeLocationTimeStr(opts.time) : '';
  if (last && last.name === name) {
    if (hasExplicit) {
      const nextLoc = { name, lat: Number(explicitLat), lng: Number(explicitLng) };
      if (last.time) nextLoc.time = last.time;
      if (isSameLocationSpot(last, nextLoc)) {
        if (explicitTime && explicitTime !== (last.time || '')) {
          // 連続滞在の別時刻登録として追記を許可
        } else {
          if (statusEl) statusEl.textContent = `「${name}」は同じ座標で既に追加されています`;
          if (input) input.value = '';
          closeInlineLocSuggestions(r);
          if (!skipFocus) returnFocusToDiaryBody('inline', r);
          return;
        }
      } else {
        inlineDiaryLocations[lastIdx] = nextLoc;
        inlineDiaryOrigCoords.set(name, { lat: nextLoc.lat, lng: nextLoc.lng });
        saveLocationToHistory([nextLoc]);
        renderInlineDiaryLocChips(r);
        if (input) input.value = '';
        closeInlineLocSuggestions(r);
        if (statusEl) {
          statusEl.textContent = `座標を更新しました: ${name} (${nextLoc.lat.toFixed(4)}, ${nextLoc.lng.toFixed(4)})`;
        }
        if (!skipFocus) returnFocusToDiaryBody('inline', r);
        return;
      }
    } else if (explicitTime && explicitTime !== (last.time || '')) {
      // 連続滞在の別時刻登録として追記を許可
    } else {
      if (statusEl) statusEl.textContent = `「${name}」は既に追加されています`;
      if (input) input.value = '';
      closeInlineLocSuggestions(r);
      if (!skipFocus) returnFocusToDiaryBody('inline', r);
      return;
    }
  }
  const coords = resolveInlineLocationCoords(name, explicitLat, explicitLng);
  const entryObj = typeof diaryData !== 'undefined' ? diaryData.find(d => Number(d.row) === r) : null;
  const defaultTime = (opts && opts.time !== undefined)
    ? normalizeLocationTimeStr(opts.time)
    : resolveDefaultLocationTimeForDate(entryObj ? entryObj.date : '');
  const addedLoc = { name, lat: coords.lat, lng: coords.lng };
  if (defaultTime) addedLoc.time = defaultTime;
  ensureLocationChipId(addedLoc);
  inlineDiaryLocations.push(addedLoc);
  if (hasValidCoords(addedLoc)) {
    inlineDiaryOrigCoords.set(name, { lat: addedLoc.lat, lng: addedLoc.lng });
  }
  saveLocationToHistory([addedLoc]);
  renderInlineDiaryLocChips(r);
  if (input) input.value = '';
  closeInlineLocSuggestions(r);
  if (statusEl) {
    const coordNote = (coords.lat !== null && coords.lng !== null) ? ' (座標取得済)' : '';
    statusEl.textContent = `追加済み: ${name}${coordNote}（計${inlineDiaryLocations.length}件）`;
  }
  if (!skipFocus) returnFocusToDiaryBody('inline', r);
}

function addInlineDiaryLocationFromInput(rowNum) {
  const r = Number(rowNum);
  const input = document.getElementById(`inline-loc-input-diary-${r}`);
  if (!input) return;
  const rawVal = input.value.trim();
  if (!rawVal) return;
  addInlineDiaryLocation(r, rawVal, null, null, { skipFocusReturn: true });
  let added = null;
  for (let i = inlineDiaryLocations.length - 1; i >= 0; i--) {
    if (inlineDiaryLocations[i] && inlineDiaryLocations[i].name === rawVal && !hasValidCoords(inlineDiaryLocations[i])) {
      added = inlineDiaryLocations[i];
      break;
    }
  }
  let osmOpened = false;
  if (added && !hasValidCoords(added)) {
    osmOpened = Boolean(promptOsmRegistrationIfUnmatched({ name: rawVal, mode: 'inline', rowNum: r, chipId: ensureLocationChipId(added) }));
  }
  if (!osmOpened) {
    returnFocusToDiaryBody('inline', r);
  }
}

function removeInlineDiaryLocation(rowNum, idx) {
  inlineDiaryLocations.splice(idx, 1);
  renderInlineDiaryLocChips(rowNum);
}

function renderInlineLocationCandidates(rowNum, cands, opts = {}) {
  const r = Number(rowNum);
  cancelInlineLocHideTimer(r);
  const box = document.getElementById(`inline-loc-suggest-diary-${r}`);
  if (!box) return 0;
  const filtered = filterLocationCandidatesAgainstExisting(cands, inlineDiaryLocations, { allowRevisit: true }).slice(0, 15);
  const fallbackQuery = String(opts.osmFallbackQuery || '').trim();
  if (filtered.length === 0 && !fallbackQuery) {
    closeInlineLocSuggestions(r);
    return 0;
  }
  const itemsHtml = filtered.map(c => {
    const latAttr = (c.lat !== null && c.lat !== undefined) ? String(c.lat) : '';
    const lngAttr = (c.lng !== null && c.lng !== undefined) ? String(c.lng) : '';
    const icon = c.name === '自宅' ? '🏠 ' : (c.name === '会社' ? '🏢 ' : (hasValidCoords(c) ? '📍 ' : '🏷️ '));
    const updateBadge = c.isCoordUpdate ? '<span class="loc-update-badge">座標を更新</span>' : '';
    const distText = formatDistanceBadge(c.dist);
    const distHtml = distText ? `<div class="loc-item-dist">${esc(distText)}</div>` : '';
    const subText = formatLocationCandidateSub(c);
    const subHtml = subText ? `<div class="loc-item-sub">${esc(subText)}</div>` : '';
    return `<button type="button" class="loc-item" data-loc-name="${esc(c.name)}" data-loc-lat="${esc(latAttr)}" data-loc-lng="${esc(lngAttr)}" onmousedown="event.preventDefault()" onclick="addInlineDiaryLocation(${r}, this.dataset.locName, this.dataset.locLat, this.dataset.locLng)">
      <div>
        <div class="loc-item-main">${icon}${esc(c.name)}${updateBadge}</div>
        ${subHtml}
      </div>
      ${distHtml}
    </button>`;
  }).join('');
  const fallbackHtml = fallbackQuery
    ? `<button type="button" class="loc-item osm-fallback-btn" data-osm-query="${esc(fallbackQuery)}" onmousedown="event.preventDefault()" onclick="openOsmRegisterFromSearch('inline', ${r}, this.dataset.osmQuery)">
        <div>
          <div class="loc-item-main">🌍 新規地点としてOSMに登録する（「${esc(fallbackQuery)}」）</div>
          <div class="loc-item-sub">外部地図に座標付き候補がないため、ピンを指定して登録します</div>
        </div>
      </button>`
    : '';
  box.innerHTML = itemsHtml + fallbackHtml;
  if (box.dataset) box.dataset.pinned = opts.pin ? '1' : '';
  box.classList.add('open');
  box.style.display = 'block';
  if (opts.pin && typeof box.scrollIntoView === 'function') {
    box.scrollIntoView({ block: 'nearest' });
  }
  return filtered.length;
}

function showInlineDiaryLocSuggestions(rowNum) {
  const r = Number(rowNum);
  cancelInlineLocHideTimer(r);
  const input = document.getElementById(`inline-loc-input-diary-${r}`);
  const statusEl = document.getElementById(`inline-loc-status-diary-${r}`);
  if (!input) return;
  const q = input.value;
  const cands = getDiaryLocationHistory(q);
  const shown = renderInlineLocationCandidates(r, cands, { pin: inlineLocHistoryManualOpen.has(r) });
  if (statusEl) {
    if (shown > 0) {
      statusEl.textContent = q.trim()
        ? `候補 ${shown}件（タップで追加 / 🔍でキーワード検索）`
        : '定番・履歴から選択 / 📍で現在地近傍 / 🔍でキーワード検索';
    } else if (q.trim()) {
      statusEl.textContent = '履歴に一致なし（🔍で場所検索 / ＋で追加）';
    }
  }
}

function toggleInlineLocationHistory(rowNum) {
  const r = Number(rowNum);
  cancelInlineLocHideTimer(r);
  const box = document.getElementById(`inline-loc-suggest-diary-${r}`);
  const isOpen = Boolean(box && box.classList && box.classList.contains('open'));
  if (inlineLocHistoryManualOpen.has(r) || isOpen) {
    closeInlineLocSuggestions(r);
    const statusEl = document.getElementById(`inline-loc-status-diary-${r}`);
    if (statusEl) statusEl.textContent = '';
    return false;
  }
  inlineLocHistoryManualOpen.add(r);
  syncInlineLocHistoryBtnUi(r);
  const input = document.getElementById(`inline-loc-input-diary-${r}`);
  const statusEl = document.getElementById(`inline-loc-status-diary-${r}`);
  const q = input ? String(input.value || '') : '';
  const cands = getDiaryLocationHistory(q);
  const shown = renderInlineLocationCandidates(r, cands, { pin: true });
  if (statusEl) {
    statusEl.textContent = shown > 0
      ? '定番・履歴から選択 / 📍で現在地近傍 / 🔍でキーワード検索'
      : (cands.length > 0 ? '追加可能な履歴スポットはありません（すべて追加済み）' : '保存済みの場所履歴はまだありません');
  }
  return shown > 0;
}

function onInlineLocationInput(event, inputEl, rowNum) {
  const r = Number(rowNum);
  const inp = inputEl || document.getElementById(`inline-loc-input-diary-${r}`);
  if (!inp) return;
  if (typeof isImeActivelyComposing === 'function' && isImeActivelyComposing(event, inp)) {
    return;
  }
  const q = String(inp.value || '');
  if (q.trim().length >= 1) {
    showInlineDiaryLocSuggestions(r);
    return;
  }
  if (inlineLocHistoryManualOpen.has(r)) {
    const cands = getDiaryLocationHistory('');
    renderInlineLocationCandidates(r, cands, { pin: true });
  } else {
    closeInlineLocSuggestions(r);
    const statusEl = document.getElementById(`inline-loc-status-diary-${r}`);
    if (statusEl) statusEl.textContent = '';
  }
}

function hideInlineDiaryLocSuggestions(rowNum) {
  const r = Number(rowNum);
  cancelInlineLocHideTimer(r);
  const t = setTimeout(() => {
    inlineLocHideTimers.delete(r);
    const box = document.getElementById(`inline-loc-suggest-diary-${r}`);
    if (!box) return;
    if ((box.dataset && box.dataset.pinned === '1') || inlineLocHistoryManualOpen.has(r)) return;
    box.classList.remove('open');
    box.style.display = 'none';
  }, 200);
  inlineLocHideTimers.set(r, t);
}

async function fetchNearbyLocationCandidates(lat, lon) {
  const nomUrl = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat}&lon=${lon}&accept-language=ja&addressdetails=1`;
  const overpassQuery = `[out:json][timeout:8];(node(around:450,${lat},${lon})[name];way(around:450,${lat},${lon})[name];);out center 25;`;
  const ovUrl = `https://overpass-api.de/api/interpreter?data=${encodeURIComponent(overpassQuery)}`;

  const [nomRes, ovRes] = await Promise.allSettled([
    fetch(nomUrl).then(res => res.ok ? res.json() : null),
    fetch(ovUrl).then(res => res.ok ? res.json() : null),
  ]);

  const items = [];
  const seen = new Set();
  const addCand = (name, sub, dist, cLat, cLng) => {
    const clean = String(name || '').trim();
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    items.push({ name: clean, sub: sub || '', dist, lat: cLat, lng: cLng });
  };

  if (nomRes.status === 'fulfilled' && nomRes.value) {
    const nom = nomRes.value;
    const addr = nom.address || {};
    const shortAddr = [addr.city || addr.ward || addr.town || addr.village || '', addr.suburb || addr.quarter || addr.neighbourhood || ''].filter(Boolean).join('');
    const fullAddr = formatAddrSummary(addr);
    if (nom.name) addCand(nom.name, fullAddr || '現在地スポット', undefined, lat, lon);
    if (shortAddr) addCand(shortAddr, '現在地の市区町村・町名', undefined, lat, lon);
    if (fullAddr && fullAddr !== shortAddr) addCand(fullAddr, '現在地の住所', undefined, lat, lon);
  }

  if (ovRes.status === 'fulfilled' && ovRes.value && Array.isArray(ovRes.value.elements)) {
    const pois = ovRes.value.elements.map(el => {
      const elLat = el.lat || (el.center && el.center.lat);
      const elLon = el.lon || (el.center && el.center.lon);
      const tags = el.tags || {};
      const cat = tags.railway || tags.amenity || tags.shop || tags.leisure || tags.tourism || '';
      const dist = (elLat && elLon) ? calcDistanceMeters(lat, lon, elLat, elLon) : 9999;
      return { name: tags.name, sub: cat ? `周辺スポット (${cat})` : '周辺スポット', dist, lat: elLat || lat, lng: elLon || lon };
    }).filter(p => p.name).sort((a, b) => a.dist - b.dist);
    pois.slice(0, 15).forEach(p => addCand(p.name, p.sub, p.dist, p.lat, p.lng));
  }

  return items;
}

function dedupeLocationCandidates(items) {
  const seenKeys = new Set();
  const out = [];
  (items || []).forEach(it => {
    if (!it || !it.name) return;
    const hasCoords = it.lat !== null && it.lat !== undefined && !isNaN(Number(it.lat)) &&
      it.lng !== null && it.lng !== undefined && !isNaN(Number(it.lng));
    const key = hasCoords
      ? `${it.name}|${Number(it.lat).toFixed(3)}|${Number(it.lng).toFixed(3)}`
      : `${it.name}|none`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    out.push(it);
  });
  return out;
}

function formatDistanceBadge(dist) {
  if (typeof dist !== 'number' || isNaN(dist) || !isFinite(dist) || dist < 0) return '';
  if (dist < 1000) return `約${Math.round(dist)}m`;
  if (dist < 100000) return `約${(dist / 1000).toFixed(1)}km`;
  return `約${Math.round(dist / 1000)}km`;
}

function getSearchReferencePoint(referenceLocations) {
  // 1. 編集中エントリに既存チップがあれば、有効座標を持つ最新地点を優先
  if (Array.isArray(referenceLocations)) {
    for (let i = referenceLocations.length - 1; i >= 0; i--) {
      if (hasValidCoords(referenceLocations[i])) {
        return { lat: Number(referenceLocations[i].lat), lng: Number(referenceLocations[i].lng) };
      }
    }
  }
  // 2. 無ければ直近で使った地点（履歴キャッシュ → 取得済み日記 → サーバー履歴）
  const recentSources = [
    ...getSavedLocHistory(),
    ...diaryData.flatMap(d => normalizeDiaryLocations(d)),
    ...serverLocationHistory,
  ];
  for (let i = 0; i < recentSources.length; i++) {
    if (hasValidCoords(recentSources[i])) {
      return { lat: Number(recentSources[i].lat), lng: Number(recentSources[i].lng) };
    }
  }
  return null;
}

function buildRelaxedLocationQueries(rawQuery) {
  const normalized = String(rawQuery || '').replace(/　+/g, ' ').trim();
  if (!normalized) return [];
  const tokens = normalized.split(/\s+/).filter(Boolean);
  const candidates = [];
  const pushUnique = (q) => {
    const clean = String(q || '').trim();
    if (clean && clean !== normalized && !candidates.includes(clean)) {
      candidates.push(clean);
    }
  };
  if (tokens.length >= 2) {
    const last = tokens[tokens.length - 1];
    const strippedSuffix = last.replace(/(?:駅前店|本店|支店|営業所|店)$/, '');
    if (strippedSuffix && strippedSuffix !== last && strippedSuffix.length >= 2) {
      pushUnique([...tokens.slice(0, -1), strippedSuffix].join(' '));
    }
    for (let len = tokens.length - 1; len >= 1; len--) {
      pushUnique(tokens.slice(0, len).join(' '));
    }
  }
  return candidates;
}

async function fetchNominatimCandidates(q, refPoint, limit = 15) {
  let url = `https://nominatim.openstreetmap.org/search?format=jsonv2&q=${encodeURIComponent(q)}&countrycodes=jp&accept-language=ja&limit=${limit}`;
  if (refPoint && hasValidCoords(refPoint)) {
    const delta = 0.15;
    const left = (Number(refPoint.lng) - delta).toFixed(4);
    const top = (Number(refPoint.lat) + delta).toFixed(4);
    const right = (Number(refPoint.lng) + delta).toFixed(4);
    const bottom = (Number(refPoint.lat) - delta).toFixed(4);
    // bounded=1 は付けず近傍バイアスのみ付与（近くに候補が無い場合も遠方候補を拾える）
    url += `&viewbox=${left},${top},${right},${bottom}`;
  }
  const res = await fetch(url);
  if (!res.ok) return [];
  const list = await res.json();
  return (list || []).map(it => {
    const primary = it.name || String(it.display_name || '').split(',')[0].trim();
    const addrSub = String(it.display_name || '');
    const lat = it.lat !== undefined ? Number(it.lat) : null;
    const lng = it.lon !== undefined ? Number(it.lon) : null;
    return { name: primary, sub: addrSub, lat, lng };
  }).filter(it => it.name);
}

async function searchLocationCandidatesByKeyword(q, opts = {}) {
  const refPoint = (opts && opts.refPoint && hasValidCoords(opts.refPoint))
    ? { lat: Number(opts.refPoint.lat), lng: Number(opts.refPoint.lng) }
    : getSearchReferencePoint(opts && opts.referenceLocations);
  let items = [];
  let sourceName = 'OpenStreetMap';
  let relaxedQuery = '';

  // 1. OpenStreetMap Nominatim 検索（日本国内限定・addressdetails=1除去・近傍viewboxバイアス）
  try {
    items = await fetchNominatimCandidates(q, refPoint, 15);
    // 0件時は支店名・修飾語を段階的に落として自動再検索
    if (items.length === 0) {
      const relaxedList = buildRelaxedLocationQueries(q);
      for (let i = 0; i < relaxedList.length; i++) {
        const retryQ = relaxedList[i];
        const retryItems = await fetchNominatimCandidates(retryQ, refPoint, 15);
        if (retryItems.length > 0) {
          items = retryItems;
          relaxedQuery = retryQ;
          break;
        }
      }
    }
  } catch { /* fallback to GSI */ }

  // 2. Nominatim がエラーまたは0件の場合、国土地理院 住所検索APIへ自動フォールバック
  if (items.length === 0) {
    sourceName = '国土地理院';
    const gsiUrl = `https://msearch.gsi.go.jp/address-search/AddressSearch?q=${encodeURIComponent(q)}`;
    const gRes = await fetch(gsiUrl);
    if (gRes.ok) {
      const gList = await gRes.json();
      items = (gList || []).slice(0, 15).map(it => {
        const title = String((it.properties && it.properties.title) || '').trim();
        const coords = (it.geometry && it.geometry.coordinates) || [];
        const lng = coords.length >= 2 ? Number(coords[0]) : null;
        const lat = coords.length >= 2 ? Number(coords[1]) : null;
        return { name: title, sub: '国土地理院 住所・施設検索', lat, lng };
      }).filter(it => it.name);
    }
  }

  // 3. キーワードに一致する過去履歴も統合（同名・別座標を落とさないよう name＋座標小数3桁丸めで重複除去）
  const histQuery = relaxedQuery || q;
  const histMatches = getDiaryLocationHistory(histQuery);
  let merged = dedupeLocationCandidates([...histMatches, ...items]);

  // 4. 基準点がある場合は距離を計算して近い順に並べ替え
  if (refPoint) {
    merged = merged.map(it => {
      if (hasValidCoords(it)) {
        return { ...it, dist: calcDistanceMeters(refPoint.lat, refPoint.lng, Number(it.lat), Number(it.lng)) };
      }
      return it;
    }).sort((a, b) => {
      const da = typeof a.dist === 'number' ? a.dist : Number.POSITIVE_INFINITY;
      const db = typeof b.dist === 'number' ? b.dist : Number.POSITIVE_INFINITY;
      return da - db;
    });
  }

  return { items: merged, sourceName, relaxedQuery };
}

async function fetchInlineNearbyLocations(rowNum) {
  const r = Number(rowNum);
  cancelInlineLocHideTimer(r);
  const statusEl = document.getElementById(`inline-loc-status-diary-${r}`);
  if (!('geolocation' in navigator)) {
    if (statusEl) statusEl.textContent = '⚠️ このブラウザは位置情報取得に対応していません';
    return;
  }
  const btn = document.getElementById(`btn-inline-loc-gps-${r}`);
  if (btn) btn.disabled = true;
  if (statusEl) statusEl.textContent = '📡 現在地（GPS）を取得中...';
  try {
    const pos = await new Promise((resolve, reject) => {
      navigator.geolocation.getCurrentPosition(resolve, reject, {
        enableHighAccuracy: true, timeout: 10000, maximumAge: 60000,
      });
    });
    const { latitude: lat, longitude: lon } = pos.coords;
    if (statusEl) statusEl.textContent = '🔍 周辺の住所・スポットを検索中...';

    const items = await fetchNearbyLocationCandidates(lat, lon);
    if (items.length === 0) {
      if (statusEl) statusEl.textContent = '⚠️ 周辺スポットが見つかりませんでした（手入力も可能です）';
      renderInlineLocationCandidates(r, []);
    } else {
      const shown = renderInlineLocationCandidates(r, items, { pin: true });
      if (statusEl) {
        statusEl.textContent = shown > 0
          ? `近傍候補 ${shown}件（タップで座標付き追加）`
          : `近傍候補 ${items.length}件はすべて追加済みです`;
      }
    }
  } catch {
    if (statusEl) statusEl.textContent = '⚠️ 位置情報の取得に失敗しました（許可設定をご確認ください・入力内容は保持されています）';
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function searchInlineLocationByKeyword(rowNum) {
  const r = Number(rowNum);
  cancelInlineLocHideTimer(r);
  const input = document.getElementById(`inline-loc-input-diary-${r}`);
  const statusEl = document.getElementById(`inline-loc-status-diary-${r}`);
  const q = input ? input.value.trim() : '';
  if (!q) {
    await fetchInlineNearbyLocations(r);
    return;
  }
  const btn = document.getElementById(`btn-inline-loc-search-${r}`);
  if (btn) btn.disabled = true;
  if (statusEl) statusEl.textContent = `🔍 「${q}」を検索中...`;
  try {
    const { items: merged, sourceName, relaxedQuery } = await searchLocationCandidatesByKeyword(q, { referenceLocations: inlineDiaryLocations });
    const hasExternalCoordHit = merged.some(c => hasValidCoords(c) && !String(c.sub || '').includes('履歴'));
    const osmFallbackQuery = hasExternalCoordHit ? '' : q;
    if (merged.length === 0) {
      if (statusEl) statusEl.textContent = '該当する場所が見つかりませんでした（OSM新規登録または＋で自由入力できます）';
      renderInlineLocationCandidates(r, [], { pin: true, osmFallbackQuery });
    } else {
      const shown = renderInlineLocationCandidates(r, merged, { pin: true, osmFallbackQuery });
      const relaxNote = relaxedQuery ? `店名を短くして「${relaxedQuery}」で再検索・` : '';
      if (statusEl) {
        statusEl.textContent = shown > 0
          ? `候補 ${shown}件（${relaxNote}履歴＋${sourceName}・タップで追加）`
          : (osmFallbackQuery ? `座標付き候補がないため下部の「🌍 新規地点としてOSMに登録する」から登録できます` : `「${q}」の候補 ${merged.length}件はすべて追加済みです`);
      }
    }
  } catch {
    const histMatches = getDiaryLocationHistory(q);
    const hasCoordHist = histMatches.some(c => hasValidCoords(c));
    renderInlineLocationCandidates(r, histMatches, { pin: true, osmFallbackQuery: hasCoordHist ? '' : q });
    if (histMatches.length > 0) {
      if (statusEl) {
        statusEl.textContent = `過去履歴から ${histMatches.length}件を表示中`;
      }
    } else {
      if (statusEl) statusEl.textContent = '⚠️ 場所検索に失敗しました（下部のボタンからOSM新規登録も可能です）';
    }
  } finally {
    if (btn) btn.disabled = false;
  }
}


function parseLocations(locStr) {
  return String(locStr || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
}


function normalizeDiaryLocations(d) {
  const attachPreset = (loc) => {
    const t = normalizeLocationTimeStr(loc.time);
    const out = { name: loc.name, lat: loc.lat, lng: loc.lng };
    if (t) out.time = t;
    if (out.lat === null || out.lng === null) {
      const preset = resolveLocationPresetCoords(out.name);
      if (preset) {
        out.lat = preset.lat;
        out.lng = preset.lng;
      }
    }
    return out;
  };
  if (d && Array.isArray(d.locations) && d.locations.length > 0) {
    return d.locations.map(x => {
      if (typeof x === 'string') return attachPreset({ name: x.trim(), lat: null, lng: null });
      const lat = (x && x.lat !== null && x.lat !== undefined && x.lat !== '' && !isNaN(Number(x.lat))) ? Number(x.lat) : null;
      const lng = (x && x.lng !== null && x.lng !== undefined && x.lng !== '' && !isNaN(Number(x.lng))) ? Number(x.lng) : null;
      return attachPreset({ name: String((x && x.name) || '').trim(), lat, lng, time: x && x.time });
    }).filter(x => x.name);
  }
  return parseLocations(d && d.location).map(name => attachPreset({ name, lat: null, lng: null }));
}


function renderLocationChips() {
  const wrap = document.getElementById('d-loc-chips');
  if (wrap) {
    if (!diaryLocations.length) {
      wrap.innerHTML = '';
    } else {
      wrap.innerHTML = diaryLocations.map((loc, idx) => {
        ensureLocationChipId(loc);
        const hasCoord = loc.lat !== null && loc.lng !== null;
        const tVal = normalizeLocationTimeStr(loc.time);
        const timeCtrl = `<input type="time" class="loc-time-input" value="${esc(tVal)}" onchange="updateDiaryLocationTime(${idx}, this.value)" aria-label="${esc(loc.name)}の時刻" title="滞在・訪問時刻（任意）">${tVal ? `<button type="button" class="loc-time-clear-btn" onclick="updateDiaryLocationTime(${idx}, '')" title="時刻をクリア">🕒✕</button>` : ''}`;
        const coordTag = hasCoord
          ? `<span style="font-size:10px;opacity:0.75;">(${loc.lat.toFixed(4)},${loc.lng.toFixed(4)})</span>`
          : `<button type="button" onclick="openOsmRegisterFromEditChip('modal', ${idx})" title="この地点をOSMに登録・座標を設定">🌍</button><button type="button" onclick="searchCoordsForChip(${idx})" title="この場所の座標を検索して設定">🔍</button>`;
        const renameOtherBtn = String(loc.name || '').trim() === 'その他'
          ? `<button type="button" class="loc-rename-other-btn" onclick="openRenameOtherLocationModal('modal', ${idx})" title="「その他」の場所名を差し替え">✏️</button>`
          : '';
        return `
        <span class="loc-chip${hasCoord ? '' : ' loc-no-coord'}">
          <span>${hasCoord ? '📍' : '🏷️'} ${esc(loc.name)}</span>
          ${renameOtherBtn}
          ${timeCtrl}
          ${coordTag}
          ${idx > 0 ? `<button type="button" onclick="moveDiaryLocation(${idx}, -1)" title="前へ">↑</button>` : ''}
          ${idx < diaryLocations.length - 1 ? `<button type="button" onclick="moveDiaryLocation(${idx}, 1)" title="後ろへ">↓</button>` : ''}
          <button type="button" onclick="removeDiaryLocation(${idx})" title="削除">✕</button>
        </span>`;
      }).join('');
    }
  }
  if (typeof syncModalTimelineDraftUi === 'function') syncModalTimelineDraftUi();
}

let renameOtherLocState = null;

function buildRenameOtherLocationCandidates(query) {
  const q = String(query || '').trim().toLowerCase();
  const seen = new Set();
  const out = [];
  const pushItem = (name, sourceLabel) => {
    const clean = String(name || '').trim();
    if (!clean || clean === 'その他') return;
    if (seen.has(clean)) return;
    if (q && !clean.toLowerCase().includes(q)) return;
    seen.add(clean);
    out.push({ name: clean, sourceLabel });
  };
  (Array.isArray(serverLocationPresets) ? serverLocationPresets : []).forEach(p => {
    if (p && p.name) pushItem(p.name, '定番');
  });
  (typeof getSavedLocHistory === 'function' ? getSavedLocHistory() : []).forEach(h => {
    if (h && h.name) pushItem(h.name, '履歴');
  });
  (Array.isArray(serverLocationHistory) ? serverLocationHistory : []).forEach(h => {
    if (h && h.name) pushItem(h.name, '過去日記');
  });
  return out.slice(0, 30);
}

function renderRenameOtherLocationCandidates() {
  const box = document.getElementById('rename-other-loc-candidates');
  if (!box) return;
  const input = document.getElementById('rename-other-loc-input');
  const q = input ? input.value : '';
  const items = buildRenameOtherLocationCandidates(q);
  if (items.length === 0) {
    box.innerHTML = '<div class="loc-status" style="padding:6px 2px;">一致する候補がありません（このまま自由入力で確定できます）</div>';
    return;
  }
  box.innerHTML = items.map(it => `
    <button type="button" class="rename-other-cand-btn" data-name="${esc(it.name)}" onclick="selectRenameOtherLocationCandidate(this.dataset.name)">
      <span>📍 ${esc(it.name)}</span>
      <span class="rename-other-cand-tag">${esc(it.sourceLabel)}</span>
    </button>`).join('');
}

function openRenameOtherLocationModal(mode, idx, rowNum) {
  const list = mode === 'inline' ? inlineDiaryLocations : diaryLocations;
  const target = list[Number(idx)];
  if (!target || String(target.name || '').trim() !== 'その他') return;
  const chipId = ensureLocationChipId(target);
  renameOtherLocState = {
    mode,
    idx: Number(idx),
    rowNum: rowNum !== undefined && rowNum !== null ? Number(rowNum) : null,
    chipId,
  };
  const metaEl = document.getElementById('rename-other-loc-meta');
  if (metaEl) {
    const coordStr = (target.lat !== null && target.lng !== null)
      ? `座標 (${Number(target.lat).toFixed(4)}, ${Number(target.lng).toFixed(4)})`
      : '座標なし';
    const timeStr = normalizeLocationTimeStr(target.time);
    metaEl.textContent = `${coordStr}${timeStr ? ` ・ 時刻 ${timeStr}` : ''} を維持して名称のみ差し替えます`;
  }
  const input = document.getElementById('rename-other-loc-input');
  if (input) input.value = '';
  renderRenameOtherLocationCandidates();
  const modal = document.getElementById('modal-rename-other-loc');
  if (modal) modal.classList.add('open');
  if (input && typeof input.focus === 'function') input.focus();
}

function closeRenameOtherLocationModal() {
  renameOtherLocState = null;
  const modal = document.getElementById('modal-rename-other-loc');
  if (modal) modal.classList.remove('open');
}

function selectRenameOtherLocationCandidate(name) {
  const input = document.getElementById('rename-other-loc-input');
  if (input) input.value = String(name || '').trim();
  confirmRenameOtherLocation();
}

function confirmRenameOtherLocation() {
  if (!renameOtherLocState) return false;
  const input = document.getElementById('rename-other-loc-input');
  const newName = String((input && input.value) || '').trim();
  if (!newName) {
    if (typeof alert === 'function') alert('差し替える場所名を入力してください');
    return false;
  }
  const { mode, idx, rowNum, chipId } = renameOtherLocState;
  const list = mode === 'inline' ? inlineDiaryLocations : diaryLocations;
  let targetIdx = chipId ? list.findIndex(x => x && x._chipId === chipId) : -1;
  if (targetIdx < 0) targetIdx = idx;
  const target = list[targetIdx];
  if (!target || String(target.name || '').trim() !== 'その他') {
    closeRenameOtherLocationModal();
    return false;
  }
  // 3-89: 座標(lat/lng)および時刻(time)を維持し、名称(name)のみを差し替え
  target.name = newName;
  if (typeof saveLocationToHistory === 'function') {
    saveLocationToHistory([{ name: newName, lat: target.lat, lng: target.lng }]);
  }
  if (mode === 'inline') {
    renderInlineDiaryLocChips(rowNum);
  } else {
    renderLocationChips();
    if (typeof scheduleDiaryAutoDraftSave === 'function') scheduleDiaryAutoDraftSave();
  }
  closeRenameOtherLocationModal();
  return true;
}

function updateDiaryLocationTime(idx, newTime) {
  const loc = diaryLocations[Number(idx)];
  if (!loc) return;
  const norm = normalizeLocationTimeStr(newTime);
  if (norm) loc.time = norm;
  else delete loc.time;
  renderLocationChips();
  if (typeof scheduleDiaryAutoDraftSave === 'function') scheduleDiaryAutoDraftSave();
}

function searchCoordsForChip(idx) {
  const loc = diaryLocations[idx];
  if (!loc) return;
  const chipId = ensureLocationChipId(loc);
  pendingChipSearchTarget = { mode: 'modal', rowNum: null, chipId, originalName: loc.name };
  document.getElementById('d-loc').value = loc.name;
  searchLocationByKeyword();
}

function addDiaryLocation(item, opts = {}) {
  const modalDate = typeof document !== 'undefined' ? (document.getElementById('d-date')?.value || '') : '';
  const hasExplicitTime = item && typeof item === 'object' && item.time !== undefined;
  const resolvedTime = hasExplicitTime
    ? normalizeLocationTimeStr(item.time)
    : resolveDefaultLocationTimeForDate(modalDate);
  const obj = typeof item === 'string'
    ? { name: item.trim(), lat: null, lng: null }
    : {
        name: String((item && item.name) || '').trim(),
        lat: (item && item.lat !== null && item.lat !== undefined && item.lat !== '' && !isNaN(Number(item.lat))) ? Number(item.lat) : null,
        lng: (item && item.lng !== null && item.lng !== undefined && item.lng !== '' && !isNaN(Number(item.lng))) ? Number(item.lng) : null,
      };
  if (resolvedTime) obj.time = resolvedTime;
  if (!obj.name) return;
  if (obj.lat === null || obj.lng === null) {
    const preset = resolveLocationPresetCoords(obj.name);
    if (preset) {
      obj.lat = preset.lat;
      obj.lng = preset.lng;
    }
  }
  const targetChipId = (opts && opts.targetChipId) ? String(opts.targetChipId) : '';
  const targetOrigName = (opts && opts.targetOriginalName) ? String(opts.targetOriginalName) : '';
  if (targetChipId && hasValidCoords(obj)) {
    const targetIdx = resolveTargetChipIndexForUpgrade(diaryLocations, {
      chipId: targetChipId,
      originalName: targetOrigName,
      newName: obj.name,
    });
    if (targetIdx >= 0) {
      applyCoordUpgradeInPlace(diaryLocations, targetIdx, obj);
      renderLocationChips();
      if (typeof scheduleDiaryAutoDraftSave === 'function') scheduleDiaryAutoDraftSave();
      return 'updated';
    }
  }
  const lastIdx = diaryLocations.length - 1;
  const last = lastIdx >= 0 ? diaryLocations[lastIdx] : null;
  let action = 'added';
  if (last && last.name === obj.name) {
    if (obj.lat !== null && obj.lng !== null) {
      if (isSameLocationSpot(last, obj)) {
        if (obj.time && obj.time !== (last.time || '')) {
          ensureLocationChipId(obj);
          diaryLocations.push(obj);
        } else {
          action = 'duplicate';
        }
      } else {
        diaryLocations[lastIdx].lat = obj.lat;
        diaryLocations[lastIdx].lng = obj.lng;
        action = 'updated';
      }
    } else if (obj.time && obj.time !== (last.time || '')) {
      ensureLocationChipId(obj);
      diaryLocations.push(obj);
    } else {
      action = 'duplicate';
    }
  } else {
    ensureLocationChipId(obj);
    diaryLocations.push(obj);
  }
  renderLocationChips();
  if (typeof scheduleDiaryAutoDraftSave === 'function') scheduleDiaryAutoDraftSave();
  return action;
}

function addLocationFromInput() {
  const inp = document.getElementById('d-loc');
  const val = inp.value.trim();
  if (!val) return;
  const names = val.split(/\r?\n/).map(v => v.trim()).filter(Boolean);
  names.forEach(v => addDiaryLocation(v));
  inp.value = '';
  closeModalLocationSuggestions(false);
  document.getElementById('loc-status').textContent = `場所を追加しました（計${diaryLocations.length}件）`;
  let osmOpened = false;
  if (names.length === 1) {
    const added = diaryLocations[diaryLocations.length - 1];
    if (added && added.name === names[0] && !hasValidCoords(added)) {
      osmOpened = Boolean(promptOsmRegistrationIfUnmatched({ name: names[0], mode: 'modal', rowNum: null, chipId: ensureLocationChipId(added) }));
    }
  }
  if (!osmOpened) {
    returnFocusToDiaryBody('modal', null);
  }
}

function moveDiaryLocation(idx, delta) {
  const ni = idx + delta;
  if (ni < 0 || ni >= diaryLocations.length) return;
  const tmp = diaryLocations[idx];
  diaryLocations[idx] = diaryLocations[ni];
  diaryLocations[ni] = tmp;
  renderLocationChips();
  if (typeof scheduleDiaryAutoDraftSave === 'function') scheduleDiaryAutoDraftSave();
}

function removeDiaryLocation(idx) {
  diaryLocations.splice(idx, 1);
  renderLocationChips();
  if (typeof scheduleDiaryAutoDraftSave === 'function') scheduleDiaryAutoDraftSave();
}


function closeModalLocationSuggestions(clearStatus = false) {
  locHistoryManualOpen = false;
  syncModalLocHistoryBtnUi();
  if (clearStatus) {
    const statusEl = document.getElementById('loc-status');
    if (statusEl) statusEl.textContent = '';
  }
  const box = document.getElementById('loc-suggestions');
  if (box) {
    box.classList.remove('open');
    box.style.display = 'none';
    box.innerHTML = '';
  }
}

function resetLocationPicker() {
  closeModalLocationSuggestions(true);
}


function calcDistanceMeters(lat1, lon1, lat2, lon2) {
  const toRad = d => d * Math.PI / 180;
  const R = 6371000;
  const dLat = toRad(lat2 - lat1), dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return Math.round(R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
}

function formatAddrSummary(addr) {
  if (!addr) return '';
  const pref = addr.province || addr.state || '';
  const city = addr.city || addr.town || addr.village || addr.ward || addr.suburb || '';
  const area = addr.quarter || addr.neighbourhood || addr.suburb || '';
  return [pref, city, area !== city ? area : ''].filter(Boolean).join('');
}

let lastLocationCandidates = [];
function renderLocationSuggestions(items, opts = {}) {
  const filtered = filterLocationCandidatesAgainstExisting(items, diaryLocations, { allowRevisit: true });
  lastLocationCandidates = filtered;
  const box = document.getElementById('loc-suggestions');
  if (!box) return 0;
  const fallbackQuery = String(opts.osmFallbackQuery || '').trim();
  if (filtered.length === 0 && !fallbackQuery) {
    box.classList.remove('open');
    box.style.display = 'none';
    box.innerHTML = '';
    return 0;
  }
  const itemsHtml = filtered.map((it, idx) => {
    const updateBadge = it.isCoordUpdate ? '<span class="loc-update-badge">座標を更新</span>' : '';
    const subText = formatLocationCandidateSub(it);
    const distText = formatDistanceBadge(it.dist);
    return `
    <button type="button" class="loc-item" onclick="selectLocationCandidate(${idx})">
      <div>
        <div class="loc-item-main">${esc(it.name)}${updateBadge}</div>
        ${subText ? `<div class="loc-item-sub">${esc(subText)}</div>` : ''}
      </div>
      ${distText ? `<div class="loc-item-dist">${esc(distText)}</div>` : ''}
    </button>`;
  }).join('');
  const fallbackHtml = fallbackQuery
    ? `<button type="button" class="loc-item osm-fallback-btn" data-osm-query="${esc(fallbackQuery)}" onclick="openOsmRegisterFromSearch('modal', null, this.dataset.osmQuery)">
        <div>
          <div class="loc-item-main">🌍 新規地点としてOSMに登録する（「${esc(fallbackQuery)}」）</div>
          <div class="loc-item-sub">外部地図に座標付き候補がないため、ピンを指定して登録します</div>
        </div>
      </button>`
    : '';
  box.innerHTML = itemsHtml + fallbackHtml;
  box.classList.add('open');
  box.style.display = 'block';
  if (opts.scroll && typeof box.scrollIntoView === 'function') {
    box.scrollIntoView({ block: 'nearest' });
  }
  return filtered.length;
}

const LOC_HISTORY_KEY = 'lifelog_loc_history_v1';

function getSavedLocHistory() {
  try {
    const raw = localStorage.getItem(LOC_HISTORY_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr : [];
  } catch (e) { return []; }
}

function saveLocationToHistory(locs) {
  if (!Array.isArray(locs) || locs.length === 0) return;
  try {
    const cur = getSavedLocHistory();
    const map = new Map();
    locs.concat(cur).forEach(l => {
      const name = String((l && l.name) || '').trim();
      if (!name) return;
      const lat = (l.lat !== null && l.lat !== undefined && !isNaN(Number(l.lat))) ? Number(l.lat) : null;
      const lng = (l.lng !== null && l.lng !== undefined && !isNaN(Number(l.lng))) ? Number(l.lng) : null;
      if (!map.has(name)) {
        map.set(name, { name, lat, lng });
      } else if (lat !== null && lng !== null && map.get(name).lat === null) {
        map.set(name, { name, lat, lng });
      }
    });
    localStorage.setItem(LOC_HISTORY_KEY, JSON.stringify(Array.from(map.values()).slice(0, 50)));
  } catch (e) { /* ignore */ }
}

const LOC_PRESETS_KEY = 'lifelog_loc_presets_v1';
const QUICK_LOCATION_PRESETS = [
  { name: '自宅', icon: '🏠' },
  { name: '会社', icon: '🏢' },
];

function loadCachedLocationPresets() {
  try {
    const raw = localStorage.getItem(LOC_PRESETS_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr : [];
  } catch (e) { return []; }
}

function saveCachedLocationPresets(presets) {
  try {
    if (Array.isArray(presets) && presets.length > 0) {
      localStorage.setItem(LOC_PRESETS_KEY, JSON.stringify(presets));
    }
  } catch (e) { /* ignore */ }
}

let serverLocationPresets = loadCachedLocationPresets();

function getEffectiveLocationPresets() {
  const byName = new Map();
  QUICK_LOCATION_PRESETS.forEach(p => {
    byName.set(p.name, { name: p.name, icon: p.icon || '📍', lat: null, lng: null });
  });
  (serverLocationPresets || []).forEach(p => {
    const name = String((p && p.name) || '').trim();
    if (!name) return;
    const lat = (p.lat !== null && p.lat !== undefined && p.lat !== '' && !isNaN(Number(p.lat))) ? Number(p.lat) : null;
    const lng = (p.lng !== null && p.lng !== undefined && p.lng !== '' && !isNaN(Number(p.lng))) ? Number(p.lng) : null;
    const existing = byName.get(name);
    byName.set(name, {
      name,
      icon: (p.icon && String(p.icon).trim()) || (existing && existing.icon) || '📍',
      lat: lat !== null ? lat : (existing ? existing.lat : null),
      lng: lng !== null ? lng : (existing ? existing.lng : null),
    });
  });
  return Array.from(byName.values());
}

function resolveLocationPresetCoords(name) {
  const target = String(name || '').trim();
  if (!target) return null;
  const hit = getEffectiveLocationPresets().find(p => p.name === target && p.lat !== null && p.lng !== null);
  return hit ? { lat: hit.lat, lng: hit.lng } : null;
}

function getDiaryLocationHistory(query) {
  const q = String(query || '').trim().toLowerCase();
  const allCoords = new Map();
  const recordCoord = (l) => {
    const name = String((l && l.name) || '').trim();
    if (!name) return;
    const lat = (l.lat !== null && l.lat !== undefined && !isNaN(Number(l.lat))) ? Number(l.lat) : null;
    const lng = (l.lng !== null && l.lng !== undefined && !isNaN(Number(l.lng))) ? Number(l.lng) : null;
    if (lat !== null && lng !== null && !allCoords.has(name)) {
      allCoords.set(name, { lat, lng });
    }
  };
  getSavedLocHistory().forEach(recordCoord);
  diaryData.forEach(d => normalizeDiaryLocations(d).forEach(recordCoord));

  const map = new Map();
  // 先頭に定番スポット（自宅・会社）を配置（非公開シート設定値または過去座標を自動反映）
  getEffectiveLocationPresets().forEach(p => {
    if (q && !p.name.toLowerCase().includes(q)) return;
    const hasPresetCoord = p.lat !== null && p.lng !== null;
    const coord = hasPresetCoord ? { lat: p.lat, lng: p.lng } : (allCoords.get(p.name) || { lat: null, lng: null });
    map.set(p.name, {
      name: p.name,
      lat: coord.lat,
      lng: coord.lng,
      sub: coord.lat !== null
        ? `${p.icon} 定番スポット (座標あり: ${coord.lat.toFixed(4)}, ${coord.lng.toFixed(4)})`
        : `${p.icon} 定番スポット`,
    });
  });

  const pushLoc = (l, sourceLabel) => {
    const name = String((l && l.name) || '').trim();
    if (!name) return;
    if (q && !name.toLowerCase().includes(q)) return;
    const lat = (l.lat !== null && l.lat !== undefined && !isNaN(Number(l.lat))) ? Number(l.lat) : null;
    const lng = (l.lng !== null && l.lng !== undefined && !isNaN(Number(l.lng))) ? Number(l.lng) : null;
    if (!map.has(name)) {
      map.set(name, {
        name,
        lat,
        lng,
        sub: lat !== null ? `${sourceLabel} (座標あり)` : sourceLabel,
      });
    } else if (lat !== null && lng !== null && map.get(name).lat === null) {
      map.set(name, { name, lat, lng, sub: `${sourceLabel} (座標あり)` });
    }
  };

  getSavedLocHistory().forEach(l => pushLoc(l, '🕒 最近の履歴'));
  diaryData.forEach(d => {
    normalizeDiaryLocations(d).forEach(l => pushLoc(l, `🕒 ${d.date} の履歴`));
  });
  serverLocationHistory.forEach(l => pushLoc(l, l.date ? `🕒 ${l.date} の履歴` : '🕒 過去の履歴'));
  return Array.from(map.values()).slice(0, q ? 12 : 17);
}

function showLocationHistory() {
  const q = document.getElementById('d-loc').value;
  const hist = getDiaryLocationHistory(q);
  const statusEl = document.getElementById('loc-status');
  if (hist.length > 0) {
    const shown = renderLocationSuggestions(hist);
    if (shown > 0) {
      statusEl.textContent = q.trim()
        ? `候補 ${shown}件（タップで追加 / 🔍で新規検索）`
        : `定番・履歴 ${shown}件（タップで追加 / 📍で現在地近傍を検索）`;
    } else {
      statusEl.textContent = '';
    }
  } else {
    renderLocationSuggestions([]);
  }
}

function toggleModalLocationHistory() {
  const box = document.getElementById('loc-suggestions');
  const isOpen = Boolean(box && box.classList && box.classList.contains('open'));
  if (locHistoryManualOpen || isOpen) {
    closeModalLocationSuggestions(true);
    return false;
  }
  locHistoryManualOpen = true;
  syncModalLocHistoryBtnUi();
  const q = document.getElementById('d-loc')?.value || '';
  const hist = getDiaryLocationHistory(q);
  const shown = renderLocationSuggestions(hist);
  const statusEl = document.getElementById('loc-status');
  if (shown > 0) {
    if (statusEl) {
      statusEl.textContent = q.trim()
        ? `候補 ${shown}件（タップで追加 / 🔍で新規検索）`
        : `定番・履歴 ${shown}件（タップで追加 / 📍で現在地近傍を検索）`;
    }
    return true;
  }
  locHistoryManualOpen = false;
  syncModalLocHistoryBtnUi();
  if (statusEl) {
    statusEl.textContent = hist.length > 0
      ? '追加可能な履歴スポットはありません（すべて追加済み）'
      : '保存済みの場所履歴はまだありません';
  }
  return false;
}

function onModalLocationInput(event, inputEl) {
  const inp = inputEl || document.getElementById('d-loc');
  if (!inp) return;
  if (typeof isImeActivelyComposing === 'function' && isImeActivelyComposing(event, inp)) {
    return;
  }
  const q = String(inp.value || '');
  if (q.trim().length >= 1) {
    const hist = getDiaryLocationHistory(q);
    const shown = renderLocationSuggestions(hist);
    const statusEl = document.getElementById('loc-status');
    if (statusEl) {
      statusEl.textContent = shown > 0
        ? `候補 ${shown}件（タップで追加 / 🔍で新規検索）`
        : '履歴に一致なし（🔍で場所検索 / ＋で追加）';
    }
    return;
  }
  if (locHistoryManualOpen) {
    showLocationHistory();
  } else {
    closeModalLocationSuggestions(true);
  }
}

function refreshModalLocationSuggestionsIfActive() {
  const inp = document.getElementById('d-loc');
  if (!inp) return;
  if (typeof isImeActivelyComposing === 'function' && isImeActivelyComposing(null, inp)) return;
  const hasQuery = String(inp.value || '').trim().length >= 1;
  if (locHistoryManualOpen || hasQuery) {
    showLocationHistory();
  }
}

function handleLocationImeCompositionEnd(target) {
  if (!target || !target.id) return;
  if (target.id === 'd-loc') {
    onModalLocationInput(null, target);
    return;
  }
  const m = String(target.id).match(/^inline-loc-input-diary-(\d+)$/);
  if (m) {
    onInlineLocationInput(null, target, Number(m[1]));
  }
}

function selectLocationCandidate(idx) {
  const it = lastLocationCandidates[idx];
  if (!it) return;
  const locObj = { name: it.name, lat: it.lat !== undefined ? it.lat : null, lng: it.lng !== undefined ? it.lng : null };
  let addOpts = {};
  if (pendingChipSearchTarget && pendingChipSearchTarget.mode === 'modal' && hasValidCoords(locObj)) {
    addOpts = {
      targetChipId: pendingChipSearchTarget.chipId,
      targetOriginalName: pendingChipSearchTarget.originalName,
    };
    pendingChipSearchTarget = null;
  }
  const action = addDiaryLocation(locObj, addOpts);
  saveLocationToHistory([locObj]);
  document.getElementById('d-loc').value = '';
  const coordNote = (locObj.lat !== null && locObj.lat !== undefined) ? ` (${Number(locObj.lat).toFixed(4)}, ${Number(locObj.lng).toFixed(4)})` : '';
  if (action === 'updated') {
    document.getElementById('loc-status').textContent = `座標を更新しました: ${it.name}${coordNote}`;
  } else if (action === 'duplicate') {
    document.getElementById('loc-status').textContent = `「${it.name}」は同じ座標で既に追加されています`;
  } else {
    document.getElementById('loc-status').textContent = `追加済み: ${it.name}${coordNote ? ' (座標取得済)' : ''}（計${diaryLocations.length}件・さらに追加可）`;
  }
  closeModalLocationSuggestions(false);
  returnFocusToDiaryBody('modal', null);
}

async function fetchNearbyLocations() {
  if (!('geolocation' in navigator)) {
    document.getElementById('loc-status').textContent = '⚠️ このブラウザは位置情報取得に対応していません';
    return;
  }
  const btn = document.getElementById('btn-loc-gps');
  const statusEl = document.getElementById('loc-status');
  btn.disabled = true;
  statusEl.textContent = '📡 現在地（GPS）を取得中...';
  try {
    const pos = await new Promise((resolve, reject) => {
      navigator.geolocation.getCurrentPosition(resolve, reject, {
        enableHighAccuracy: true, timeout: 10000, maximumAge: 60000,
      });
    });
    const { latitude: lat, longitude: lon } = pos.coords;
    statusEl.textContent = '🔍 周辺の住所・スポットを検索中...';

    const items = await fetchNearbyLocationCandidates(lat, lon);
    if (items.length === 0) {
      statusEl.textContent = '⚠️ 周辺スポットが見つかりませんでした（手入力も可能です）';
      renderLocationSuggestions([]);
    } else {
      const shown = renderLocationSuggestions(items, { scroll: true });
      statusEl.textContent = shown > 0
        ? `候補 ${shown}件（タップで選択）`
        : `近傍候補 ${items.length}件はすべて同じ座標で追加済みです`;
    }
  } catch {
    statusEl.textContent = '⚠️ 位置情報の取得に失敗しました（許可設定をご確認ください）';
  } finally {
    btn.disabled = false;
  }
}


async function searchLocationByKeyword() {
  const q = document.getElementById('d-loc').value.trim();
  const statusEl = document.getElementById('loc-status');
  if (!q) {
    await fetchNearbyLocations();
    return;
  }
  const btn = document.getElementById('btn-loc-search');
  btn.disabled = true;
  statusEl.textContent = `🔍 「${q}」を検索中...`;
  try {
    const { items: merged, sourceName, relaxedQuery } = await searchLocationCandidatesByKeyword(q, { referenceLocations: diaryLocations });
    const hasExternalCoordHit = merged.some(c => hasValidCoords(c) && !String(c.sub || '').includes('履歴'));
    const osmFallbackQuery = hasExternalCoordHit ? '' : q;
    if (merged.length === 0) {
      statusEl.textContent = '該当する場所が見つかりませんでした（OSM新規登録またはそのまま自由入力できます）';
      renderLocationSuggestions([], { scroll: true, osmFallbackQuery });
    } else {
      const shown = renderLocationSuggestions(merged, { scroll: true, osmFallbackQuery });
      const relaxNote = relaxedQuery ? `店名を短くして「${relaxedQuery}」で再検索・` : '';
      statusEl.textContent = shown > 0
        ? `候補 ${shown}件（${relaxNote}履歴＋${sourceName}・タップで選択）`
        : (osmFallbackQuery ? '座標付き候補がないため下部の「🌍 新規地点としてOSMに登録する」から登録できます' : `「${q}」の候補 ${merged.length}件はすべて同じ座標で追加済みです`);
    }
  } catch {
    const histMatches = getDiaryLocationHistory(q);
    const hasCoordHist = histMatches.some(c => hasValidCoords(c));
    renderLocationSuggestions(histMatches, { scroll: true, osmFallbackQuery: hasCoordHist ? '' : q });
    if (histMatches.length > 0) {
      statusEl.textContent = `過去履歴から ${histMatches.length}件を表示中`;
    } else {
      statusEl.textContent = '⚠️ 場所検索に失敗しました（下部のボタンからOSM新規登録も可能です）';
    }
  } finally {
    btn.disabled = false;
  }
}

// ============================================================
// 3-66 / 3-67: OpenStreetMap (OSM) 登録フロー・地図検索・重複ガード・一括補完
// ============================================================
const OSM_CATEGORY_TAGS = {
  'レストラン': { amenity: 'restaurant' },
  '居酒屋': { amenity: 'pub' },
  'カフェ': { amenity: 'cafe' },
  'パン屋': { shop: 'bakery' },
  'その他': {},
};

const OSM_FALLBACK_COORDS = { lat: 35.681236, lng: 139.767125 };
let osmRegisterContext = null;
let osmRegisterMap = null;
let osmRegisterMarker = null;
let osmRegisterCoords = { lat: OSM_FALLBACK_COORDS.lat, lng: OSM_FALLBACK_COORDS.lng };
let osmQueueKnownMap = new Map();
let osmQueueCacheLoaded = false;
let pendingOsmQueueItems = [];
let coordlessMenuContext = null;
let bulkBackfillContext = null;

function buildOsmTagsForCategory(name, category, note) {
  const cleanName = String(name || '').trim();
  const cat = String(category || 'その他').trim();
  const base = OSM_CATEGORY_TAGS[cat] || {};
  const tags = { name: cleanName, ...base };
  const cleanNote = String(note || '').trim();
  if (cleanNote) tags.note = cleanNote;
  return tags;
}

function promptOsmRegistrationIfUnmatched({ name, mode, rowNum, chipId }) {
  const cleanName = String(name || '').trim();
  if (!cleanName) return false;
  if (typeof confirm !== 'function') return false;
  const ok = confirm(`「${cleanName}」は座標が見つかりませんでした。\nOpenStreetMap（OSM）にも登録しますか？\n（OK：現在地GPSからピン位置を調整して登録 / キャンセル：名称のみで日記に追加）`);
  if (!ok) return false;
  openOsmRegisterModal({ name: cleanName, mode, rowNum, source: 'new_spot', chipId: chipId || '' });
  return true;
}

function openOsmRegisterFromEditChip(mode, idx, rowNum) {
  const list = mode === 'inline' ? inlineDiaryLocations : diaryLocations;
  const loc = list[Number(idx)];
  if (!loc) return;
  const chipId = ensureLocationChipId(loc);
  openOsmRegisterModal({
    name: loc.name,
    mode: mode === 'inline' ? 'inline' : 'modal',
    rowNum: mode === 'inline' ? Number(rowNum) : null,
    source: 'badge',
    chipId,
  });
}

function openOsmRegisterFromSearch(mode, rowNum, query) {
  const clean = String(query || '').trim();
  if (!clean) return;
  const normalizedMode = mode === 'inline' ? 'inline' : 'modal';
  const normalizedRow = normalizedMode === 'inline' ? Number(rowNum) : null;
  let inheritedChipId = '';
  if (pendingChipSearchTarget && pendingChipSearchTarget.mode === normalizedMode &&
      (normalizedMode !== 'inline' || Number(pendingChipSearchTarget.rowNum) === normalizedRow)) {
    inheritedChipId = pendingChipSearchTarget.chipId || '';
    pendingChipSearchTarget = null;
  }
  if (normalizedMode === 'inline' && rowNum !== null && rowNum !== undefined) {
    closeInlineLocSuggestions(Number(rowNum));
  } else {
    const box = document.getElementById('loc-suggestions');
    if (box) {
      box.classList.remove('open');
      box.style.display = 'none';
    }
  }
  openOsmRegisterModal({
    name: clean,
    mode: normalizedMode,
    rowNum: normalizedRow,
    source: 'search_fallback',
    chipId: inheritedChipId,
  });
}

function onCoordlessBadgeTap(event, spotName, diaryId, diaryDate, diaryRow) {
  if (event) {
    if (typeof event.preventDefault === 'function') event.preventDefault();
    if (typeof event.stopPropagation === 'function') event.stopPropagation();
  }
  const cleanName = String(spotName || '').trim();
  if (!cleanName) return false;
  coordlessMenuContext = {
    spotName: cleanName,
    diaryId: String(diaryId || ''),
    diaryDate: String(diaryDate || ''),
    diaryRow: Number(diaryRow || 0),
  };
  const titleEl = document.getElementById('coordless-menu-title');
  const subEl = document.getElementById('coordless-menu-sub');
  if (titleEl) titleEl.textContent = `🏷️ ${cleanName}`;
  if (subEl) subEl.textContent = 'この地点は座標が未設定です。操作を選択してください。';
  const modal = document.getElementById('modal-coordless-menu');
  if (modal) modal.classList.add('open');
  return false;
}

function closeCoordlessMenuModal() {
  const modal = document.getElementById('modal-coordless-menu');
  if (modal) modal.classList.remove('open');
  coordlessMenuContext = null;
}

function openCoordlessGoogleMapsSearch() {
  const ctx = coordlessMenuContext;
  closeCoordlessMenuModal();
  if (!ctx || !ctx.spotName) return;
  const url = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(ctx.spotName)}`;
  if (typeof window !== 'undefined' && typeof window.open === 'function') {
    window.open(url, '_blank', 'noopener');
  }
}

function openOsmRegisterFromCoordlessMenu() {
  const ctx = coordlessMenuContext;
  closeCoordlessMenuModal();
  if (!ctx || !ctx.spotName) return;
  openOsmRegisterModal({
    name: ctx.spotName,
    mode: 'view',
    rowNum: ctx.diaryRow,
    diaryId: ctx.diaryId,
    diaryDate: ctx.diaryDate,
    source: 'badge',
  });
}

function queuePendingOsmItem(item) {
  if (!item || !item.name) return;
  const idx = pendingOsmQueueItems.findIndex(x => x.name === item.name);
  if (idx >= 0) pendingOsmQueueItems[idx] = item;
  else pendingOsmQueueItems.push(item);
}

function takePendingOsmQueueItems() {
  const copy = pendingOsmQueueItems.slice();
  pendingOsmQueueItems = [];
  return copy;
}

function clearPendingOsmQueueItems() {
  pendingOsmQueueItems = [];
}

function getPendingOsmQueueItems() {
  return pendingOsmQueueItems.slice();
}

async function refreshOsmQueueCache(force = false) {
  if (osmQueueCacheLoaded && !force) return osmQueueKnownMap;
  try {
    const res = await apiGet({ api: 'osmQueue' });
    if (res && res.ok && Array.isArray(res.items)) {
      osmQueueKnownMap = new Map();
      res.items.forEach(it => {
        if (it && it.name) osmQueueKnownMap.set(String(it.name).trim(), it);
      });
      osmQueueCacheLoaded = true;
    }
  } catch (_) { /* ignore */ }
  return osmQueueKnownMap;
}

function applyOsmDuplicateBannerState(existing) {
  const banner = document.getElementById('osm-reg-dup-banner');
  const submitBtn = document.getElementById('btn-osm-reg-submit');
  if (!existing) {
    if (banner) { banner.style.display = 'none'; banner.textContent = ''; }
    if (submitBtn) submitBtn.textContent = '確定してOSM登録キューへ追加';
    if (osmRegisterContext) osmRegisterContext.alreadyQueued = false;
    return;
  }
  const statusLabel = existing.status === 'done'
    ? `OSM登録済み${existing.osmNodeId ? ` (Node: ${existing.osmNodeId})` : ''}`
    : (existing.status === 'skipped_duplicate' ? 'OSM既存確認済み' : 'OSM登録キュー投入済み');
  if (banner) {
    banner.textContent = `ℹ️ この地点はすでに${statusLabel}です。二重積載は行わず、確定座標を再利用して日記へ反映します。`;
    banner.style.display = 'block';
  }
  if (submitBtn) submitBtn.textContent = '既存座標を日記へ反映する（二重積載なし）';
  if (osmRegisterContext) osmRegisterContext.alreadyQueued = true;
  if (hasValidCoords(existing)) {
    updateOsmRegisterCoordDisplay(existing.lat, existing.lng, '登録済み座標を再利用:');
    initOsmRegisterMap(existing.lat, existing.lng, 17);
  }
}

function updateOsmRegisterCoordDisplay(lat, lng, statusPrefix = '') {
  osmRegisterCoords = { lat: Number(lat), lng: Number(lng) };
  const label = document.getElementById('osm-reg-coord-label');
  if (label) {
    const prefix = statusPrefix ? `${statusPrefix} ` : '';
    label.textContent = `${prefix}緯度 ${osmRegisterCoords.lat.toFixed(6)}, 経度 ${osmRegisterCoords.lng.toFixed(6)}`;
  }
}

function initOsmRegisterMap(lat, lng, zoom = 17) {
  const mapEl = document.getElementById('osm-reg-map');
  const Leaflet = typeof window !== 'undefined' ? window.L : null;
  if (!mapEl || !Leaflet || typeof Leaflet.map !== 'function') return;

  if (!osmRegisterMap) {
    osmRegisterMap = Leaflet.map(mapEl, { zoomControl: true }).setView([lat, lng], zoom);
    Leaflet.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; OpenStreetMap contributors',
    }).addTo(osmRegisterMap);
    const pinIcon = Leaflet.divIcon({
      className: 'osm-pin-marker',
      html: '📍',
      iconSize: [30, 30],
      iconAnchor: [15, 28],
    });
    osmRegisterMarker = Leaflet.marker([lat, lng], { draggable: true, icon: pinIcon }).addTo(osmRegisterMap);
    osmRegisterMarker.on('dragend', () => {
      const pos = osmRegisterMarker.getLatLng();
      updateOsmRegisterCoordDisplay(pos.lat, pos.lng, 'ピン調整済:');
    });
    osmRegisterMap.on('click', (ev) => {
      if (!ev || !ev.latlng) return;
      osmRegisterMarker.setLatLng(ev.latlng);
      updateOsmRegisterCoordDisplay(ev.latlng.lat, ev.latlng.lng, 'ピン調整済:');
    });
  } else {
    osmRegisterMap.setView([lat, lng], zoom);
    if (osmRegisterMarker) osmRegisterMarker.setLatLng([lat, lng]);
  }
  setTimeout(() => {
    if (osmRegisterMap && typeof osmRegisterMap.invalidateSize === 'function') {
      osmRegisterMap.invalidateSize();
    }
  }, 60);
}

async function searchOsmRegisterMapCenter() {
  const input = document.getElementById('osm-reg-map-search');
  const btn = document.getElementById('btn-osm-reg-search');
  const label = document.getElementById('osm-reg-coord-label');
  const q = String((input && input.value) || '').trim();
  if (!q) return;
  if (btn) btn.disabled = true;
  if (label) label.textContent = `🔍 「${q}」へ地図を移動中...`;
  try {
    const { items } = await searchLocationCandidatesByKeyword(q, { referenceLocations: [] });
    const hit = (items || []).find(c => hasValidCoords(c));
    if (!hit) {
      if (label) label.textContent = `「${q}」の座標が見つかりませんでした（駅名・区市町村名などでお試しください）`;
      return;
    }
    updateOsmRegisterCoordDisplay(hit.lat, hit.lng, `検索移動（${hit.name}）:`);
    initOsmRegisterMap(hit.lat, hit.lng, 17);
  } catch (_) {
    if (label) label.textContent = '⚠️ 地図検索に失敗しました（ピンを手動で移動してください）';
  } finally {
    if (btn) btn.disabled = false;
  }
}

function refreshOsmRegisterGps() {
  const label = document.getElementById('osm-reg-coord-label');
  const btn = document.getElementById('btn-osm-reg-gps');
  if (label) label.textContent = '📡 現在地GPSを取得中...';
  if (btn) btn.disabled = true;

  const fallback = getSearchReferencePoint(diaryLocations.length > 0 ? diaryLocations : inlineDiaryLocations) || OSM_FALLBACK_COORDS;

  if (typeof navigator === 'undefined' || !navigator.geolocation || typeof navigator.geolocation.getCurrentPosition !== 'function') {
    updateOsmRegisterCoordDisplay(fallback.lat, fallback.lng, 'GPS非対応のため初期位置を表示（ピンを移動してください）:');
    initOsmRegisterMap(fallback.lat, fallback.lng, 15);
    if (btn) btn.disabled = false;
    return;
  }

  navigator.geolocation.getCurrentPosition(
    (pos) => {
      const lat = pos.coords.latitude;
      const lng = pos.coords.longitude;
      updateOsmRegisterCoordDisplay(lat, lng, '現在地GPS取得済:');
      initOsmRegisterMap(lat, lng, 17);
      if (btn) btn.disabled = false;
    },
    () => {
      updateOsmRegisterCoordDisplay(fallback.lat, fallback.lng, 'GPS取得失敗（検索または手動でピンを移動してください）:');
      initOsmRegisterMap(fallback.lat, fallback.lng, 15);
      if (btn) btn.disabled = false;
    },
    { enableHighAccuracy: true, timeout: 10000, maximumAge: 30000 }
  );
}

function openOsmRegisterModal({ name, mode, rowNum, source, diaryId, diaryDate, chipId }) {
  const cleanName = String(name || '').trim();
  const launchSource = source || 'new_spot';
  osmRegisterContext = {
    originalName: cleanName,
    mode: mode || 'modal',
    rowNum: rowNum !== undefined ? rowNum : null,
    diaryId: diaryId ? String(diaryId) : '',
    diaryDate: diaryDate ? String(diaryDate) : '',
    source: launchSource,
    chipId: chipId ? String(chipId) : '',
    alreadyQueued: false,
  };
  const nameEl = document.getElementById('osm-reg-name');
  const catEl = document.getElementById('osm-reg-category');
  const noteEl = document.getElementById('osm-reg-note');
  const searchEl = document.getElementById('osm-reg-map-search');
  if (nameEl) nameEl.value = cleanName;
  if (catEl) catEl.value = 'レストラン';
  if (noteEl) noteEl.value = '';
  if (searchEl) searchEl.value = '';

  const modal = document.getElementById('modal-osm-register');
  if (modal) modal.classList.add('open');

  // 1) 重複ガード：既にキュー投入済み／登録済みの同名スポットかを確認（キャッシュ＋非同期最新化）
  const cachedExisting = osmQueueKnownMap.get(cleanName) || null;
  applyOsmDuplicateBannerState(cachedExisting);

  // 2) 初期地図中心：新規「＋」来店時は現在地GPS、過去日記バッジ／検索経由時はGPSに固定せず広域／同日記近傍から検索誘導
  if (!cachedExisting || !hasValidCoords(cachedExisting)) {
    if (launchSource === 'new_spot') {
      refreshOsmRegisterGps();
    } else {
      let refCoord = null;
      if (mode === 'view' && (diaryId || rowNum)) {
        const entry = diaryData.find(d => (diaryId && String(d.id) === String(diaryId)) || (rowNum && Number(d.row) === Number(rowNum)));
        if (entry) {
          refCoord = normalizeDiaryLocations(entry).find(l => hasValidCoords(l)) || null;
        }
      } else {
        const activeLocs = mode === 'inline' ? inlineDiaryLocations : diaryLocations;
        refCoord = activeLocs.find(l => hasValidCoords(l)) || null;
      }
      if (refCoord) {
        updateOsmRegisterCoordDisplay(refCoord.lat, refCoord.lng, '同日記の他地点付近を表示（駅名・住所検索またはピン移動してください）:');
        initOsmRegisterMap(refCoord.lat, refCoord.lng, 15);
      } else {
        updateOsmRegisterCoordDisplay(OSM_FALLBACK_COORDS.lat, OSM_FALLBACK_COORDS.lng, '上の検索欄から駅名・住所で地図を移動するか「📍 現在地」を押してください:');
        initOsmRegisterMap(OSM_FALLBACK_COORDS.lat, OSM_FALLBACK_COORDS.lng, 12);
      }
    }
  }

  refreshOsmQueueCache().then((map) => {
    if (!osmRegisterContext || osmRegisterContext.originalName !== cleanName) return;
    const latestExisting = map.get(cleanName) || null;
    if (latestExisting) applyOsmDuplicateBannerState(latestExisting);
  }).catch(() => {});
}

function closeOsmRegisterModal() {
  const modal = document.getElementById('modal-osm-register');
  if (modal) modal.classList.remove('open');
  osmRegisterContext = null;
}

function applyCoordsToLocalDiaryEntries(spotName, lat, lng, targetDiaryIds) {
  const idSet = Array.isArray(targetDiaryIds) ? new Set(targetDiaryIds.map(x => String(x))) : null;
  let updated = 0;
  diaryData.forEach(d => {
    if (idSet && !idSet.has(String(d.id))) return;
    const locs = normalizeDiaryLocations(d);
    let changed = false;
    locs.forEach(l => {
      if (l.name === spotName && !hasValidCoords(l)) {
        l.lat = Number(lat);
        l.lng = Number(lng);
        changed = true;
      }
    });
    if (changed) {
      d.locations = locs;
      updated++;
    }
  });
  if (updated > 0) {
    if (typeof renderDiary === 'function') renderDiary();
    if (typeof activeDetailView !== 'undefined' && activeDetailView && activeDetailView.type === 'diary') {
      const cur = diaryData.find(x => String(x.id) === String(activeDetailView.id) || Number(x.row) === Number(activeDetailView.row));
      if (cur && typeof renderDiaryDetailView === 'function') renderDiaryDetailView(cur);
    }
  }
  return updated;
}

async function openBulkCoordBackfillDialogIfAny({ spotName, lat, lng, excludeDiaryId }) {
  const cleanName = String(spotName || '').trim();
  if (!cleanName || !Number.isFinite(Number(lat)) || !Number.isFinite(Number(lng))) return false;
  const excludeStr = String(excludeDiaryId || '').trim();

  const byId = new Map();
  // 1) ローカル保持中の日記から完全一致・座標なしを収集
  diaryData.forEach(d => {
    if (excludeStr && String(d.id) === excludeStr) return;
    const locs = normalizeDiaryLocations(d);
    if (locs.some(l => l.name === cleanName && !hasValidCoords(l))) {
      byId.set(String(d.id), { id: String(d.id), row: Number(d.row || 0), date: String(d.date || ''), title: String(d.title || '(無題)') });
    }
  });

  // 2) GAS 全期間からも完全一致・座標なしを取得してマージ
  try {
    const res = await apiGet({ api: 'coordlessDiaries', spotName: cleanName });
    if (res && res.ok && Array.isArray(res.entries)) {
      res.entries.forEach(e => {
        const idStr = String(e.id || '').trim();
        if (!idStr || (excludeStr && idStr === excludeStr)) return;
        if (!byId.has(idStr)) {
          byId.set(idStr, { id: idStr, row: Number(e.row || 0), date: String(e.date || ''), title: String(e.title || '(無題)') });
        }
      });
    }
  } catch (_) { /* fallback to local list */ }

  const candidates = Array.from(byId.values()).sort((a, b) => String(b.date).localeCompare(String(a.date)));
  if (candidates.length === 0) return false;

  bulkBackfillContext = { spotName: cleanName, lat: Number(lat), lng: Number(lng), candidates };
  const summaryEl = document.getElementById('osm-backfill-summary');
  const listEl = document.getElementById('osm-backfill-list');
  if (summaryEl) {
    summaryEl.textContent = `「${cleanName}」（完全一致）が座標なしのまま残っている過去日記が ${candidates.length}件あります。補完対象を選んでください（チェックを外すと個別除外できます）。`;
  }
  if (listEl) {
    listEl.innerHTML = candidates.map((c, idx) => `
      <label class="osm-backfill-item">
        <input type="checkbox" class="osm-backfill-cb" data-diary-id="${esc(c.id)}" id="osm-bf-cb-${idx}" checked>
        <span><strong>${esc(c.date)}</strong> — ${esc(c.title || '(無題)')}</span>
      </label>
    `).join('');
  }
  const modal = document.getElementById('modal-osm-backfill');
  if (modal) modal.classList.add('open');
  return true;
}

function closeBulkCoordBackfillModal() {
  const modal = document.getElementById('modal-osm-backfill');
  if (modal) modal.classList.remove('open');
  bulkBackfillContext = null;
}

async function confirmBulkCoordBackfill() {
  const ctx = bulkBackfillContext;
  if (!ctx) return;
  const listEl = document.getElementById('osm-backfill-list');
  const checkboxes = listEl && typeof listEl.querySelectorAll === 'function'
    ? Array.from(listEl.querySelectorAll('input.osm-backfill-cb'))
    : [];
  const selectedIds = checkboxes.length > 0
    ? checkboxes.filter(cb => cb.checked).map(cb => cb.dataset && cb.dataset.diaryId).filter(Boolean)
    : ctx.candidates.map(c => c.id);
  closeBulkCoordBackfillModal();
  if (selectedIds.length === 0) return;

  try {
    const res = await apiPost('backfillSpotCoords', {
      spotName: ctx.spotName,
      lat: ctx.lat,
      lng: ctx.lng,
      targetDiaryIds: selectedIds,
    });
    if (!res || !res.ok) throw new Error((res && res.error) || '一括補完に失敗しました');
    applyCoordsToLocalDiaryEntries(ctx.spotName, ctx.lat, ctx.lng, selectedIds);
    if (typeof showToast === 'function') {
      showToast(`📍 「${ctx.spotName}」の座標を過去日記 ${res.updatedCount || selectedIds.length}件へ一括補完しました`, 'success', null, 3500);
    }
  } catch (err) {
    if (typeof showToast === 'function') {
      showToast(`⚠️ 過去日記の一括補完に失敗しました: ${err.message || err}`, 'error', null, 4500);
    }
  }
}

async function flushPendingOsmQueueItems({ items, diaryId, diaryDate, savedLocations }) {
  const list = Array.isArray(items) ? items : [];
  if (list.length === 0) return;
  const savedNameSet = Array.isArray(savedLocations)
    ? new Set(savedLocations.map(l => String((l && l.name) || '').trim()))
    : null;
  let lastBackfillTarget = null;

  for (const item of list) {
    if (savedNameSet && !savedNameSet.has(item.name)) continue;
    lastBackfillTarget = item;
    if (item.alreadyQueued) continue;
    try {
      const res = await apiPost('enqueueOsmNode', {
        diaryId: diaryId || item.diaryId || '',
        diaryDate: diaryDate || item.diaryDate || '',
        name: item.name,
        lat: item.lat,
        lng: item.lng,
        category: item.category,
        note: item.note,
      });
      if (res && res.ok) {
        osmQueueKnownMap.set(item.name, {
          name: item.name,
          lat: res.lat !== undefined ? res.lat : item.lat,
          lng: res.lng !== undefined ? res.lng : item.lng,
          status: res.status || 'pending',
          osmNodeId: res.osmNodeId || '',
        });
        if (typeof showToast === 'function') {
          showToast(
            res.alreadyExists
              ? `ℹ️ 「${item.name}」は既にOSMキュー済みのため二重積載をスキップしました`
              : `🗺️ 「${item.name}」をOSM登録キューへ追加しました`,
            res.alreadyExists ? 'info' : 'success',
            null,
            3200
          );
        }
      }
    } catch (err) {
      if (typeof showToast === 'function') {
        showToast(`⚠️ OSMキュー送信に失敗（日記の座標は保存済）: ${err.message || err}`, 'error', null, 4500);
      }
    }
  }

  if (lastBackfillTarget) {
    await openBulkCoordBackfillDialogIfAny({
      spotName: lastBackfillTarget.name,
      lat: lastBackfillTarget.lat,
      lng: lastBackfillTarget.lng,
      excludeDiaryId: diaryId || lastBackfillTarget.diaryId || '',
    });
  }
}

async function confirmOsmRegisterModal() {
  const nameEl = document.getElementById('osm-reg-name');
  const catEl = document.getElementById('osm-reg-category');
  const noteEl = document.getElementById('osm-reg-note');
  const name = String((nameEl && nameEl.value) || '').trim();
  if (!name) {
    if (typeof alert === 'function') alert('スポット名を入力してください');
    return;
  }
  const category = String((catEl && catEl.value) || 'その他').trim();
  const note = String((noteEl && noteEl.value) || '').trim();
  const lat = Number(osmRegisterCoords.lat);
  const lng = Number(osmRegisterCoords.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    if (typeof alert === 'function') alert('座標が取得できていません');
    return;
  }

  const ctx = osmRegisterContext || { originalName: name, mode: 'modal', rowNum: null, source: 'new_spot', alreadyQueued: false };
  const mapSearchEl = document.getElementById('osm-reg-map-search');
  const osmMapSearchQuery = String((mapSearchEl && mapSearchEl.value) || '').trim();
  const alreadyQueued = Boolean(ctx.alreadyQueued);
  closeOsmRegisterModal();

  // パターンA：閲覧画面（一覧・詳細）の座標なしバッジから直接起動した場合 → 即時日記更新＋OSMキュー積載＋過去一括補完
  if (ctx.mode === 'view') {
    saveLocationToHistory([{ name, lat, lng }]);
    try {
      if (ctx.diaryId) {
        await apiPost('backfillSpotCoords', {
          spotName: ctx.originalName || name,
          lat,
          lng,
          targetDiaryIds: [ctx.diaryId],
        });
        applyCoordsToLocalDiaryEntries(ctx.originalName || name, lat, lng, [ctx.diaryId]);
      }
      if (!alreadyQueued) {
        const res = await apiPost('enqueueOsmNode', {
          diaryId: ctx.diaryId || '',
          diaryDate: ctx.diaryDate || '',
          name,
          lat,
          lng,
          category,
          note,
        });
        if (res && res.ok) {
          osmQueueKnownMap.set(name, { name, lat, lng, status: res.status || 'pending', osmNodeId: res.osmNodeId || '' });
        }
      }
      if (typeof showToast === 'function') {
        showToast(
          alreadyQueued
            ? `📍 既存の確定座標を「${name}」へ反映しました`
            : `🗺️ 「${name}」の座標を反映しOSM登録キューへ追加しました`,
          'success',
          null,
          3200
        );
      }
    } catch (err) {
      if (typeof showToast === 'function') {
        showToast(`⚠️ 座標の反映またはOSMキュー送信に失敗しました: ${err.message || err}`, 'error', null, 4500);
      }
    }
    await openBulkCoordBackfillDialogIfAny({
      spotName: ctx.originalName || name,
      lat,
      lng,
      excludeDiaryId: ctx.diaryId || '',
    });
    return;
  }

  // パターンB：編集画面（モーダル／インライン）からの起動 → 日記チップへ即時座標反映し、OSMキュー積載は日記の「保存」確定時まで保留（キャンセル時は破棄）
  let diaryId = '';
  let diaryDate = '';
  if (ctx.mode === 'inline' && ctx.rowNum !== null) {
    const r = Number(ctx.rowNum);
    const idx = resolveTargetChipIndexForUpgrade(inlineDiaryLocations, {
      chipId: ctx.chipId,
      originalName: ctx.originalName,
      newName: name,
      lat,
      lng,
      searchQuery: osmMapSearchQuery,
    });
    let nextLoc;
    if (idx >= 0) {
      nextLoc = applyCoordUpgradeInPlace(inlineDiaryLocations, idx, { name, lat, lng });
    } else {
      nextLoc = { name, lat, lng };
      ensureLocationChipId(nextLoc);
      inlineDiaryLocations.push(nextLoc);
    }
    clearPendingChipSearchTarget('inline', r);
    inlineDiaryOrigCoords.set(name, { lat, lng });
    saveLocationToHistory([nextLoc]);
    renderInlineDiaryLocChips(r);
    const statusEl = document.getElementById(`inline-loc-status-diary-${r}`);
    if (statusEl) statusEl.textContent = `座標を反映しました（日記保存時にOSMキュー積載）: ${name} (${lat.toFixed(4)}, ${lng.toFixed(4)})`;
    const entry = diaryData.find(d => Number(d.row) === r);
    if (entry) {
      diaryId = String(entry.id || '');
      diaryDate = String(entry.date || '');
    }
  } else {
    const idx = resolveTargetChipIndexForUpgrade(diaryLocations, {
      chipId: ctx.chipId,
      originalName: ctx.originalName,
      newName: name,
      lat,
      lng,
      searchQuery: osmMapSearchQuery,
    });
    let nextLoc;
    if (idx >= 0) {
      nextLoc = applyCoordUpgradeInPlace(diaryLocations, idx, { name, lat, lng });
    } else {
      nextLoc = { name, lat, lng };
      ensureLocationChipId(nextLoc);
      diaryLocations.push(nextLoc);
    }
    clearPendingChipSearchTarget('modal', null);
    saveLocationToHistory([nextLoc]);
    renderLocationChips();
    if (typeof scheduleDiaryAutoDraftSave === 'function') scheduleDiaryAutoDraftSave();
    const statusEl = document.getElementById('loc-status');
    if (statusEl) statusEl.textContent = `座標を反映しました（日記保存時にOSMキュー積載）: ${name} (${lat.toFixed(4)}, ${lng.toFixed(4)})`;
    diaryId = editingDiary ? String(editingDiary.id || '') : '';
    diaryDate = document.getElementById('d-date')?.value || '';
  }

  queuePendingOsmItem({
    name,
    lat,
    lng,
    category,
    note,
    diaryId,
    diaryDate,
    alreadyQueued,
  });
  if (typeof showToast === 'function') {
    showToast(
      alreadyQueued
        ? `📍 登録済み座標を反映しました（日記を保存すると確定します）`
        : `📍 座標を反映しました（日記の「保存」時にOSMキューへ積載されます）`,
      'info',
      null,
      3500
    );
  }
  returnFocusToDiaryBody(ctx.mode === 'inline' ? 'inline' : 'modal', ctx.rowNum);
}

// ============================================================
// 3-72: 日記位置情報のオンデマンド地図描画（詳細埋め込み・ギャラリー枠・拡大地図）
// ============================================================
const DIARY_MAP_SINGLE_ZOOM = 15;
const DIARY_MAP_FIT_MAX_ZOOM = 17;
const DIARY_MAP_OVERLAP_RADIUS_DEG = 0.00018;
const DETAIL_MAP_TAP_MAX_MOVE_PX = 10;

let detailDiaryMapInstance = null;
let routeTimelineMapInstance = null;
let routeTimelineMarkersByStep = new Map();
let galleryDiaryMapInstance = null;
let expandedDiaryMapInstance = null;
let expandedDiaryMapMarkers = [];
let detailMapTouchState = {
  active: false,
  startX: 0,
  startY: 0,
  moved: false,
  multiTouch: false,
  suppressClickUntil: 0,
};

function isDetailMapTapGesture({ startX, startY, endX, endY, moved, multiTouch }) {
  if (moved || multiTouch) return false;
  const dx = Number(endX) - Number(startX);
  const dy = Number(endY) - Number(startY);
  return Math.hypot(dx, dy) <= DETAIL_MAP_TAP_MAX_MOVE_PX;
}

function syncDetailMapModalOcclusion() {
  if (typeof document === 'undefined') return false;
  const wrap = document.getElementById('diary-detail-map-wrap');
  const galleryOpen = typeof isImageGalleryOpen === 'function' && isImageGalleryOpen();
  const expandedOpen = isExpandedDiaryMapOpen();
  const shouldOcclude = Boolean(galleryOpen || expandedOpen);
  const routeWrap = document.getElementById('route-timeline-map-wrap');
  if (routeWrap && routeWrap.classList && typeof routeWrap.classList.toggle === 'function') {
    const routeWasOccluded = routeWrap.classList.contains('is-occluded-by-modal');
    routeWrap.classList.toggle('is-occluded-by-modal', shouldOcclude);
    if (routeWasOccluded && !shouldOcclude && routeTimelineMapInstance && !routeTimelineMapInstance._destroyed
        && typeof routeTimelineMapInstance.invalidateSize === 'function') {
      routeTimelineMapInstance.invalidateSize({ pan: false });
    }
  }
  if (wrap && wrap.classList && typeof wrap.classList.toggle === 'function') {
    const wasOccluded = wrap.classList.contains('is-occluded-by-modal');
    wrap.classList.toggle('is-occluded-by-modal', shouldOcclude);
    if (wasOccluded && !shouldOcclude && detailDiaryMapInstance && !detailDiaryMapInstance._destroyed && typeof detailDiaryMapInstance.invalidateSize === 'function') {
      detailDiaryMapInstance.invalidateSize({ pan: false });
      if (typeof detailDiaryMapInstance._reapplyInitialViewport === 'function') {
        detailDiaryMapInstance._reapplyInitialViewport();
      }
    }
  }
  return shouldOcclude;
}

function bindDetailDiaryMapTapHandlers(wrapEl, rowNum, diaryId) {
  if (!wrapEl || typeof wrapEl.addEventListener !== 'function') return;
  wrapEl.addEventListener('touchstart', (e) => {
    if (!e.touches || e.touches.length !== 1) {
      detailMapTouchState.active = false;
      detailMapTouchState.multiTouch = true;
      detailMapTouchState.moved = true;
      return;
    }
    const t = e.touches[0];
    detailMapTouchState.active = true;
    detailMapTouchState.startX = t.clientX;
    detailMapTouchState.startY = t.clientY;
    detailMapTouchState.moved = false;
    detailMapTouchState.multiTouch = false;
  }, { passive: true });

  wrapEl.addEventListener('touchmove', (e) => {
    if (!detailMapTouchState.active) return;
    if (!e.touches || e.touches.length !== 1) {
      detailMapTouchState.multiTouch = true;
      detailMapTouchState.moved = true;
      return;
    }
    const t = e.touches[0];
    const dist = Math.hypot(t.clientX - detailMapTouchState.startX, t.clientY - detailMapTouchState.startY);
    if (dist > DETAIL_MAP_TAP_MAX_MOVE_PX) {
      detailMapTouchState.moved = true;
    }
  }, { passive: true });

  wrapEl.addEventListener('touchend', (e) => {
    if (!detailMapTouchState.active) return;
    const t = (e.changedTouches && e.changedTouches[0]) ? e.changedTouches[0] : { clientX: detailMapTouchState.startX, clientY: detailMapTouchState.startY };
    const isTap = isDetailMapTapGesture({
      startX: detailMapTouchState.startX,
      startY: detailMapTouchState.startY,
      endX: t.clientX,
      endY: t.clientY,
      moved: detailMapTouchState.moved,
      multiTouch: detailMapTouchState.multiTouch,
    });
    detailMapTouchState.active = false;
    detailMapTouchState.suppressClickUntil = Date.now() + 450;
    if (isTap) {
      if (typeof e.stopPropagation === 'function') e.stopPropagation();
      if (e.cancelable && typeof e.preventDefault === 'function') e.preventDefault();
      openExpandedDiaryMapByDiary(rowNum, diaryId);
    }
  }, { passive: false });

  wrapEl.addEventListener('touchcancel', () => {
    detailMapTouchState.active = false;
    detailMapTouchState.moved = true;
  }, { passive: true });
}

function onDetailDiaryMapClick(event, rowNum, diaryId) {
  if (event && typeof event.stopPropagation === 'function') event.stopPropagation();
  if (Date.now() < detailMapTouchState.suppressClickUntil) return false;
  return openExpandedDiaryMapByDiary(rowNum, diaryId);
}

function extractMappableDiaryLocations(entry) {
  if (!entry) return [];
  const locs = normalizeDiaryLocations(entry);
  const out = [];
  locs.forEach((loc) => {
    if (!hasValidCoords(loc)) return;
    out.push({
      order: out.length + 1,
      name: String(loc.name || '').trim(),
      lat: Number(loc.lat),
      lng: Number(loc.lng),
    });
  });
  return out;
}

function resolveOverlappingMapPoints(points) {
  const list = Array.isArray(points) ? points : [];
  const groups = new Map();
  list.forEach((pt, idx) => {
    const key = `${Number(pt.lat).toFixed(5)},${Number(pt.lng).toFixed(5)}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(idx);
  });
  return list.map((pt, idx) => {
    const key = `${Number(pt.lat).toFixed(5)},${Number(pt.lng).toFixed(5)}`;
    const group = groups.get(key) || [idx];
    if (group.length <= 1) {
      return {
        ...pt,
        displayLat: Number(pt.lat),
        displayLng: Number(pt.lng),
        overlapCount: 1,
      };
    }
    const posInGroup = group.indexOf(idx);
    const angle = (2 * Math.PI * posInGroup) / group.length;
    const dLat = Math.cos(angle) * DIARY_MAP_OVERLAP_RADIUS_DEG;
    const dLng = Math.sin(angle) * DIARY_MAP_OVERLAP_RADIUS_DEG;
    return {
      ...pt,
      displayLat: Number(pt.lat) + dLat,
      displayLng: Number(pt.lng) + dLng,
      overlapCount: group.length,
    };
  });
}

function destroyDiaryLeafletMap(mapInstance) {
  if (!mapInstance) return null;
  mapInstance._destroyed = true;
  if (typeof mapInstance.remove === 'function') {
    try { mapInstance.remove(); } catch (_) {}
  }
  return null;
}

function destroyDetailDiaryMap() {
  detailDiaryMapInstance = destroyDiaryLeafletMap(detailDiaryMapInstance);
}

function destroyGalleryDiaryMap() {
  galleryDiaryMapInstance = destroyDiaryLeafletMap(galleryDiaryMapInstance);
}

function destroyExpandedDiaryMap() {
  expandedDiaryMapInstance = destroyDiaryLeafletMap(expandedDiaryMapInstance);
  expandedDiaryMapMarkers = [];
}

function mountDiaryLeafletMap(containerEl, points, opts = {}) {
  const validPoints = Array.isArray(points) ? points.filter(p => hasValidCoords(p)) : [];
  const fallbackEl = opts.fallbackEl || null;
  const interactive = Boolean(opts.interactive);
  const Leaflet = typeof window !== 'undefined' ? window.L : null;

  if (!containerEl || validPoints.length === 0) return null;
  if (!Leaflet || typeof Leaflet.map !== 'function') {
    if (fallbackEl) {
      fallbackEl.textContent = '🗺️ 地図を読み込めませんでした（オフラインまたは地図モジュール未読込）';
      fallbackEl.style.display = 'flex';
    }
    return null;
  }

  if (fallbackEl) {
    fallbackEl.style.display = 'none';
    fallbackEl.textContent = '';
  }

  const mapOptions = interactive
    ? {
        dragging: true,
        scrollWheelZoom: true,
        doubleClickZoom: true,
        touchZoom: true,
        boxZoom: true,
        keyboard: true,
        zoomControl: true,
        attributionControl: true,
      }
    : {
        dragging: false,
        scrollWheelZoom: false,
        doubleClickZoom: false,
        touchZoom: false,
        boxZoom: false,
        keyboard: false,
        tap: false,
        zoomControl: false,
        attributionControl: true,
      };

  const map = Leaflet.map(containerEl, mapOptions);
  const tileLayer = Leaflet.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; OpenStreetMap contributors',
  });

  let tileLoadedCount = 0;
  if (tileLayer && typeof tileLayer.on === 'function') {
    tileLayer.on('tileload', () => {
      tileLoadedCount++;
      if (fallbackEl && !map._destroyed) {
        fallbackEl.style.display = 'none';
      }
      if (typeof opts.onTileLoad === 'function') opts.onTileLoad();
    });
    tileLayer.on('tileerror', () => {
      if (tileLoadedCount === 0 && fallbackEl && !map._destroyed) {
        fallbackEl.textContent = '🗺️ オフラインまたは通信エラーのため地図タイルを表示できません';
        fallbackEl.style.display = 'flex';
      }
      if (typeof opts.onTileError === 'function') opts.onTileError();
    });
  }
  if (tileLayer && typeof tileLayer.addTo === 'function') {
    tileLayer.addTo(map);
  }

  const resolved = resolveOverlappingMapPoints(validPoints);
  const markers = [];
  resolved.forEach((pt, idx) => {
    const orderNum = pt.order || (idx + 1);
    const icon = Leaflet.divIcon({
      className: 'diary-map-pin-icon',
      html: `<div class="diary-map-num-pin">${orderNum}</div>`,
      iconSize: [26, 26],
      iconAnchor: [13, 13],
    });
    const marker = Leaflet.marker([pt.displayLat, pt.displayLng], {
      icon,
      interactive,
      keyboard: interactive,
    });
    if (interactive && marker && typeof marker.bindPopup === 'function') {
      marker.bindPopup(`<strong>${orderNum}. ${esc(pt.name)}</strong>`);
    }
    if (marker && typeof marker.addTo === 'function') {
      marker.addTo(map);
    }
    markers.push({ marker, point: pt });
  });

  const latLngs = resolved.map(pt => [pt.displayLat, pt.displayLng]);
  if (resolved.length >= 2 && typeof Leaflet.polyline === 'function') {
    Leaflet.polyline(latLngs, {
      color: '#2563eb',
      weight: 2.5,
      opacity: 0.75,
      dashArray: '6 6',
    }).addTo(map);
  }

  let userInteracted = false;
  if (interactive && typeof map.on === 'function') {
    map.on('dragstart', () => { userInteracted = true; });
  }

  const applyInitialViewport = () => {
    if (!map || map._destroyed) return;
    if (resolved.length === 1) {
      if (typeof map.setView === 'function') {
        map.setView([resolved[0].displayLat, resolved[0].displayLng], DIARY_MAP_SINGLE_ZOOM, { animate: false });
      }
    } else if (typeof map.fitBounds === 'function') {
      const bounds = typeof Leaflet.latLngBounds === 'function' ? Leaflet.latLngBounds(latLngs) : latLngs;
      map.fitBounds(bounds, { padding: [28, 28], maxZoom: DIARY_MAP_FIT_MAX_ZOOM, animate: false });
    }
  };
  map._reapplyInitialViewport = applyInitialViewport;
  applyInitialViewport();

  if (typeof setTimeout === 'function') {
    [60, 220].forEach(delayMs => {
      setTimeout(() => {
        if (map && !map._destroyed && typeof map.invalidateSize === 'function') {
          map.invalidateSize({ animate: false });
          if (!userInteracted) applyInitialViewport();
        }
      }, delayMs);
    });
  }

  return { map, markers, points: resolved };
}

function renderDetailDiaryMap(containerEl, fallbackEl, entry) {
  destroyDetailDiaryMap();
  const points = extractMappableDiaryLocations(entry);
  if (points.length === 0 || !containerEl) return null;
  const mounted = mountDiaryLeafletMap(containerEl, points, {
    interactive: false,
    fallbackEl,
  });
  detailDiaryMapInstance = mounted ? mounted.map : null;
  return detailDiaryMapInstance;
}

function isExpandedDiaryMapOpen() {
  if (typeof document === 'undefined') return false;
  const modal = document.getElementById('modal-diary-map');
  return Boolean(modal && modal.classList && modal.classList.contains('open'));
}

function openExpandedDiaryMapModal({ title, points }) {
  const validPoints = Array.isArray(points) ? points.filter(p => hasValidCoords(p)) : [];
  if (validPoints.length === 0) return false;

  destroyExpandedDiaryMap();
  const modal = document.getElementById('modal-diary-map');
  const titleEl = document.getElementById('diary-map-modal-title');
  const canvasEl = document.getElementById('diary-map-modal-canvas');
  const fallbackEl = document.getElementById('diary-map-modal-fallback');
  const legendEl = document.getElementById('diary-map-modal-legend');

  if (titleEl) {
    titleEl.textContent = title ? `🗺️ ${title}（${validPoints.length}地点）` : `🗺️ 位置情報マップ（${validPoints.length}地点）`;
  }
  if (legendEl) {
    legendEl.innerHTML = validPoints.map((pt, idx) => `
      <button type="button" class="diary-map-legend-item" onclick="focusExpandedDiaryMapPin(${idx})">
        <span class="diary-map-legend-num">${pt.order || (idx + 1)}</span>
        <span>${esc(pt.name)}</span>
      </button>
    `).join('');
  }
  if (modal && modal.classList) {
    modal.classList.add('open');
  }
  syncDetailMapModalOcclusion();
  const mounted = mountDiaryLeafletMap(canvasEl, validPoints, {
    interactive: true,
    fallbackEl,
  });
  expandedDiaryMapInstance = mounted ? mounted.map : null;
  expandedDiaryMapMarkers = mounted ? mounted.markers : [];
  return true;
}

function openExpandedDiaryMapByDiary(row, id) {
  const entry = Array.isArray(diaryData)
    ? diaryData.find(d => (row && Number(d.row) === Number(row)) || (id && String(d.id) === String(id)))
    : null;
  if (!entry) return false;
  const points = extractMappableDiaryLocations(entry);
  if (points.length === 0) return false;
  return openExpandedDiaryMapModal({
    title: entry.title || entry.date || '位置情報マップ',
    points,
  });
}

function focusExpandedDiaryMapPin(idx) {
  const item = expandedDiaryMapMarkers[Number(idx)];
  if (!item || !expandedDiaryMapInstance) return;
  if (typeof expandedDiaryMapInstance.setView === 'function') {
    expandedDiaryMapInstance.setView([item.point.displayLat, item.point.displayLng], Math.max(DIARY_MAP_SINGLE_ZOOM, 16));
  }
  if (item.marker && typeof item.marker.openPopup === 'function') {
    item.marker.openPopup();
  }
}

function closeExpandedDiaryMapModal() {
  destroyExpandedDiaryMap();
  const modal = document.getElementById('modal-diary-map');
  if (modal && modal.classList) modal.classList.remove('open');
  syncDetailMapModalOcclusion();
}

function onExpandedDiaryMapBackdropClick(event) {
  if (!event || !event.target || event.target.id !== 'modal-diary-map') return;
  closeExpandedDiaryMapModal();
}

// ============================================================
// 3-75: 日記タイムライン下書き自動生成（純粋関数群）
// ============================================================

function parseValidLocationTimeMinutes(rawTime) {
  const s = String(rawTime === null || rawTime === undefined ? '' : rawTime).trim();
  const m = s.match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (!Number.isInteger(hh) || !Number.isInteger(mm) || hh < 0 || hh > 23 || mm < 0 || mm > 59) {
    return null;
  }
  return {
    time: `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`,
    minutes: hh * 60 + mm,
  };
}

function normalizeLocationTimeStr(rawTime) {
  const parsed = parseValidLocationTimeMinutes(rawTime);
  return parsed ? parsed.time : '';
}

function normalizeTimelinePlaceName(name) {
  return String(name || '').trim().replace(/\s+/g, ' ');
}

function formatMoveDurationJa(diffMinutes) {
  const diff = Number(diffMinutes);
  if (!isFinite(diff) || diff <= 0) return '';
  if (diff < 60) return `${diff}分`;
  const h = Math.floor(diff / 60);
  const m = diff % 60;
  return m > 0 ? `${h}時間${m}分` : `${h}時間`;
}

function resolveDefaultLocationTimeForDate(dateStr, nowDate) {
  const target = String(dateStr || '').trim();
  const today = typeof getLocalTodayIso === 'function'
    ? getLocalTodayIso()
    : `${(nowDate || new Date()).getFullYear()}-${String((nowDate || new Date()).getMonth() + 1).padStart(2, '0')}-${String((nowDate || new Date()).getDate()).padStart(2, '0')}`;
  if (!target || target !== today) return '';
  return typeof getLocalNowTimeHm === 'function' ? getLocalNowTimeHm(nowDate) : '';
}

function hasTimelineCoords(loc) {
  return Boolean(loc) && loc.lat !== null && loc.lat !== undefined && loc.lng !== null && loc.lng !== undefined
    && loc.lat !== '' && loc.lng !== '' && isFinite(Number(loc.lat)) && isFinite(Number(loc.lng));
}

/**
 * 3-76: 時刻昇順・連続滞在集約済みの構造化タイムラインモデルを返す純粋関数。
 * steps: [{ kind:'stay'|'move', ... text }]、stays のみ step 番号（1..）を持つ。
 * untimed: 時刻なし地点（step 番号は滞在の続き）。
 */
function buildDiaryTimelineModel(locations) {
  const arr = Array.isArray(locations) ? locations : [];
  const validLocs = arr
    .map((loc, idx) => {
      if (typeof loc === 'string') {
        const name = String(loc).trim();
        return name ? { name, time: '', lat: null, lng: null, idx } : null;
      }
      const name = String((loc && loc.name) || '').trim();
      if (!name) return null;
      return { name, time: loc && loc.time, lat: loc ? loc.lat : null, lng: loc ? loc.lng : null, idx };
    })
    .filter(Boolean);

  const model = { hasLocations: validLocs.length > 0, steps: [], stays: [], untimed: [], timedCount: 0, untimedCount: 0 };
  if (!model.hasLocations) return model;

  const timed = [];
  const untimed = [];
  validLocs.forEach(item => {
    const parsed = parseValidLocationTimeMinutes(item.time);
    const normName = normalizeTimelinePlaceName(item.name);
    const coord = hasTimelineCoords(item) ? { lat: Number(item.lat), lng: Number(item.lng) } : null;
    if (parsed) {
      timed.push({ displayName: normName, normName, time: parsed.time, minutes: parsed.minutes, idx: item.idx, coord });
    } else {
      untimed.push({ displayName: normName, idx: item.idx, coord });
    }
  });
  timed.sort((a, b) => (a.minutes - b.minutes) || (a.idx - b.idx));

  const stays = [];
  timed.forEach(pt => {
    const prev = stays[stays.length - 1];
    if (prev && prev.normName === pt.normName) {
      prev.endTime = pt.time;
      prev.endMin = pt.minutes;
      if (!prev.coord && pt.coord) prev.coord = pt.coord;
    } else {
      stays.push({
        kind: 'stay',
        name: pt.displayName,
        normName: pt.normName,
        startTime: pt.time,
        startMin: pt.minutes,
        endTime: pt.time,
        endMin: pt.minutes,
        coord: pt.coord,
      });
    }
  });

  stays.forEach((cur, i) => {
    cur.step = i + 1;
    cur.hasCoord = Boolean(cur.coord);
    cur.text = cur.startTime === cur.endTime
      ? `${cur.startTime} ${cur.name}に滞在`
      : `${cur.startTime}〜${cur.endTime} ${cur.name}に滞在`;
    if (i > 0) {
      const prev = stays[i - 1];
      const dur = formatMoveDurationJa(cur.startMin - prev.endMin);
      model.steps.push({
        kind: 'move',
        time: prev.endTime,
        fromName: prev.name,
        toName: cur.name,
        durationMin: Math.max(0, cur.startMin - prev.endMin),
        durationLabel: dur,
        text: dur
          ? `${prev.endTime} ${prev.name}から${cur.name}へ移動（${dur}）`
          : `${prev.endTime} ${prev.name}から${cur.name}へ移動`,
      });
    }
    model.steps.push(cur);
  });
  model.stays = stays;

  model.untimed = untimed.map((u, i) => ({
    kind: 'untimed',
    step: stays.length + i + 1,
    name: u.displayName,
    coord: u.coord,
    hasCoord: Boolean(u.coord),
    text: `・${u.displayName}（時刻なし）`,
  }));
  model.timedCount = timed.length;
  model.untimedCount = untimed.length;
  return model;
}

function generateDiaryTimelineDraft(locations) {
  const model = buildDiaryTimelineModel(locations);
  if (!model.hasLocations) {
    return { text: '', hasLocations: false, timedCount: 0, untimedCount: 0 };
  }
  const lines = model.steps.map(s => s.text).concat(model.untimed.map(u => u.text));
  return {
    text: lines.join('\n'),
    hasLocations: true,
    timedCount: model.timedCount,
    untimedCount: model.untimedCount,
  };
}

/**
 * 3-76b: 写真撮影時刻（エポックミリ秒 / JST "YYYY-MM-DD HH:MM:SS" / ISO 8601）をエポックミリ秒へ正規化する。
 */
function parsePhotoTimestampMs(rawTs) {
  if (rawTs === null || rawTs === undefined || rawTs === '' || rawTs === false) return null;
  if (typeof rawTs === 'number') {
    return isFinite(rawTs) && rawTs > 0 ? rawTs : null;
  }
  const s = String(rawTs).trim();
  if (!s || s === '0') return null;
  if (/^\d{10,15}$/.test(s)) {
    const n = Number(s);
    if (!isFinite(n) || n <= 0) return null;
    return s.length === 10 ? n * 1000 : n;
  }
  // JST / ローカル日時文字列（"YYYY-MM-DD HH:MM:SS" / "YYYY:MM:DD HH:MM:SS" / "YYYY-MM-DD HH:MM"）
  const localMatch = s.match(/^(\d{4})[-:](\d{2})[-:](\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (localMatch) {
    const yyyy = Number(localMatch[1]);
    const mo = Number(localMatch[2]);
    const dd = Number(localMatch[3]);
    const hh = Number(localMatch[4]);
    const mi = Number(localMatch[5]);
    const ss = Number(localMatch[6] || 0);
    if (yyyy < 1900 || mo < 1 || mo > 12 || dd < 1 || dd > 31 || hh > 23 || mi > 59 || ss > 59) return null;
    const dt = new Date(yyyy, mo - 1, dd, hh, mi, ss);
    if (dt.getFullYear() !== yyyy || dt.getMonth() !== mo - 1 || dt.getDate() !== dd) return null;
    return dt.getTime();
  }
  const parsed = Date.parse(s);
  return isFinite(parsed) && parsed > 0 ? parsed : null;
}

/**
 * 3-76 / 3-78 / 3-93: 写真（ts: epoch ms または日時文字列）を滞在区間へ振り分け、未紐づけ（同日・時刻あり）を分離する純粋関数。
 * 最終地点の終了時刻:
 *  - 最終地点の開始時刻以降の写真が存在する場合: min(24:00相当, max(開始時刻+120分, 最終写真の時刻+30分))（既存endMinがある場合はそれも下限考慮）
 *  - 最終地点の開始時刻以降の写真が存在しない場合: min(24:00相当, 開始時刻+120分)（既存endMinがある場合はそれも下限考慮）
 * 返り値: { photoMap: Map<step, photo[]>, unmatched: photo[] }
 */
function partitionTimelinePhotos(model, photos, opts = {}) {
  const photoMap = new Map();
  const unmatched = [];
  const stays = model && Array.isArray(model.stays) ? model.stays : [];
  if (!Array.isArray(photos)) return { photoMap, unmatched };
  const dateStr = String(opts.dateStr || '').trim();
  const validPhotos = [];
  photos.forEach(photo => {
    const tsNum = parsePhotoTimestampMs(photo && photo.ts);
    if (!photo || tsNum === null) return;
    const dt = new Date(tsNum);
    if (isNaN(dt.getTime())) return;
    if (dateStr) {
      const ymd = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
      if (ymd !== dateStr) return;
    }
    validPhotos.push({ photo, minutes: dt.getHours() * 60 + dt.getMinutes() });
  });

  if (stays.length === 0) {
    return { photoMap, unmatched: validPhotos.map(v => v.photo) };
  }

  const lastIdx = stays.length - 1;
  const lastStay = stays[lastIdx];
  const lastBaseEnd = Math.max(lastStay.startMin, lastStay.endMin || lastStay.startMin);
  const defaultLastEndMin = Math.min(24 * 60, Math.max(lastStay.startMin + 120, lastBaseEnd));
  let maxLastPhotoMin = null;
  validPhotos.forEach(({ minutes }) => {
    if (minutes >= lastStay.startMin) {
      if (maxLastPhotoMin === null || minutes > maxLastPhotoMin) maxLastPhotoMin = minutes;
    }
  });
  const lastEndMin = maxLastPhotoMin !== null
    ? Math.min(24 * 60, Math.max(defaultLastEndMin, maxLastPhotoMin + 30))
    : defaultLastEndMin;

  validPhotos.forEach(({ photo, minutes }) => {
    let matched = false;
    for (let i = 0; i < stays.length; i++) {
      const start = stays[i].startMin;
      const end = i < lastIdx ? stays[i + 1].startMin : lastEndMin;
      if (minutes >= start && minutes < end) {
        if (!photoMap.has(stays[i].step)) photoMap.set(stays[i].step, []);
        photoMap.get(stays[i].step).push(photo);
        matched = true;
        break;
      }
    }
    if (!matched) unmatched.push(photo);
  });
  return { photoMap, unmatched };
}

function matchPhotosToTimelineStays(model, photos, opts = {}) {
  return partitionTimelinePhotos(model, photos, opts).photoMap;
}

/**
 * 写真の撮影時刻取得（3-76 / 3-76b）: entry.imageTimestamps[]（imageIds と同順）または entry.photos[{fileId, ts}] を参照。
 */
function getDiaryPhotoTimeInfos(entry) {
  if (!entry) return [];
  const ids = Array.isArray(entry.imageIds) ? entry.imageIds : [];
  const urls = Array.isArray(entry.imageUrls) ? entry.imageUrls : [];
  const stamps = Array.isArray(entry.imageTimestamps) ? entry.imageTimestamps : [];
  const byPhotos = new Map();
  if (Array.isArray(entry.photos)) {
    entry.photos.forEach(p => { if (p && p.fileId) byPhotos.set(String(p.fileId), p.ts); });
  }
  const out = [];
  ids.forEach((rawId, idx) => {
    const fileId = String(rawId || '').trim();
    if (!fileId) return;
    const rawTs = byPhotos.has(fileId) ? byPhotos.get(fileId) : stamps[idx];
    out.push({
      fileId,
      driveUrl: String(urls[idx] || '').trim() || `https://drive.google.com/file/d/${fileId}/view`,
      ts: parsePhotoTimestampMs(rawTs),
    });
  });
  return out;
}

function buildDiaryTimelineDraftText(locations) {
  return generateDiaryTimelineDraft(locations).text;
}





// ============================================================
// 3-76: 日記ルート・タイムライン表示（地図＋時刻順リスト＋写真サムネイル）
// ============================================================

function isRouteTimelineModalOpen() {
  if (typeof document === 'undefined') return false;
  const modal = document.getElementById('modal-diary-route-timeline');
  return Boolean(modal && modal.classList && modal.classList.contains('open'));
}

function destroyRouteTimelineMap() {
  routeTimelineMapInstance = destroyDiaryLeafletMap(routeTimelineMapInstance);
  routeTimelineMarkersByStep = new Map();
}

function buildRouteTimelinePhotosHtml(list) {
  if (!Array.isArray(list) || list.length === 0) return '';
  return `<div class="route-tl-photos">${list.map(ph => {
    const cached = typeof thumbMemCache !== 'undefined' ? thumbMemCache[ph.fileId] : '';
    const src = cached || 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
    return `<img class="thumb-img route-tl-thumb" data-file-id="${esc(ph.fileId)}" src="${src}" alt="写真" onclick="event.stopPropagation(); openRouteTimelinePhoto('${esc(ph.fileId)}', '${esc(ph.driveUrl)}')">`;
  }).join('')}</div>`;
}

function editDiaryFromRouteTimeline() {
  const row = routeTimelineCurrentDiary.row;
  const id = routeTimelineCurrentDiary.id;
  closeRouteTimelineModal();
  if (typeof openEditDiaryModal === 'function') {
    openEditDiaryModal(row, id);
  }
}

function buildRouteTimelineListHtml(model, photoMap, unmatchedPhotos = []) {
  const rows = [];
  if (model.untimedCount > 0) {
    rows.push(`<div class="route-tl-untimed-banner">
      <span>時刻が未設定の地点があります（${model.untimedCount}件）</span>
      <button type="button" class="btn-sm route-tl-edit-btn" onclick="event.stopPropagation(); editDiaryFromRouteTimeline()">🕒 時刻を補完（編集）</button>
    </div>`);
  }
  model.steps.forEach(st => {
    if (st.kind === 'move') {
      rows.push(`<div class="route-tl-row move"><span class="route-tl-move-mark">⇣</span><span class="route-tl-move-text">${esc(st.text)}</span></div>`);
      return;
    }
    const noCoord = st.hasCoord ? '' : '<span class="route-tl-nocoord">座標なし</span>';
    rows.push(`<div class="route-tl-row stay" id="route-tl-row-${st.step}" data-step="${st.step}" onclick="focusRouteTimelineStep(${st.step})">
      <span class="route-tl-num${st.hasCoord ? '' : ' no-pin'}">${st.step}</span>
      <div class="route-tl-main"><div class="route-tl-text">${esc(st.text)}${noCoord}</div>${buildRouteTimelinePhotosHtml(photoMap.get(st.step) || [])}</div>
    </div>`);
  });
  model.untimed.forEach(u => {
    rows.push(`<div class="route-tl-row stay untimed" id="route-tl-row-${u.step}" data-step="${u.step}" onclick="focusRouteTimelineStep(${u.step})">
      <span class="route-tl-num${u.hasCoord ? '' : ' no-pin'}">${u.step}</span>
      <div class="route-tl-main"><div class="route-tl-text">${esc(u.text)}${u.hasCoord ? '' : '<span class="route-tl-nocoord">座標なし</span>'}</div></div>
    </div>`);
  });
  if (Array.isArray(unmatchedPhotos) && unmatchedPhotos.length > 0) {
    rows.push(`<div class="route-tl-unmatched-section">
      <div class="route-tl-unmatched-title">📷 時刻未設定の地点・その他の写真（${unmatchedPhotos.length}枚）</div>
      ${buildRouteTimelinePhotosHtml(unmatchedPhotos)}
    </div>`);
  }
  rows.push(`<div class="route-tl-footer-actions">
    <button type="button" class="btn-sm route-tl-add-loc-btn" onclick="event.stopPropagation(); editDiaryFromRouteTimeline()">＋ 地点を追加</button>
  </div>`);
  return rows.join('');
}

function buildRouteTimelineMapPoints(model) {
  const pts = [];
  model.stays.forEach(st => {
    if (st.hasCoord) pts.push({ order: st.step, name: st.name, lat: st.coord.lat, lng: st.coord.lng });
  });
  model.untimed.forEach(u => {
    if (u.hasCoord) pts.push({ order: u.step, name: u.name, lat: u.coord.lat, lng: u.coord.lng });
  });
  return pts;
}

function openRouteTimelineModal(row, id) {
  const entry = Array.isArray(diaryData)
    ? diaryData.find(d => (row && Number(d.row) === Number(row)) || (id && String(d.id) === String(id)))
    : null;
  if (!entry) return false;
  const model = buildDiaryTimelineModel(normalizeDiaryLocations(entry));
  if (!model.hasLocations) return false;

  destroyRouteTimelineMap();
  const { photoMap, unmatched } = partitionTimelinePhotos(model, getDiaryPhotoTimeInfos(entry), { dateStr: entry.date });
  const modal = document.getElementById('modal-diary-route-timeline');
  const titleEl = document.getElementById('route-timeline-title');
  const listEl = document.getElementById('route-timeline-list');
  const canvasEl = document.getElementById('route-timeline-map-canvas');
  const fallbackEl = document.getElementById('route-timeline-map-fallback');
  const mapWrap = document.getElementById('route-timeline-map-wrap');

  if (titleEl) titleEl.textContent = `🗺 ルート・タイムライン（${entry.title || entry.date || ''}）`;
  if (listEl) listEl.innerHTML = buildRouteTimelineListHtml(model, photoMap, unmatched);
  const points = buildRouteTimelineMapPoints(model);
  if (mapWrap && mapWrap.style) mapWrap.style.display = points.length > 0 ? 'block' : 'none';
  if (modal && modal.classList) modal.classList.add('open');
  syncDetailMapModalOcclusion();

  if (points.length > 0) {
    const mounted = mountDiaryLeafletMap(canvasEl, points, { interactive: true, fallbackEl });
    routeTimelineMapInstance = mounted ? mounted.map : null;
    if (mounted) {
      mounted.markers.forEach(item => {
        const step = item.point.order;
        routeTimelineMarkersByStep.set(step, item);
        if (item.marker && typeof item.marker.on === 'function') {
          item.marker.on('click', () => highlightRouteTimelineRow(step, true));
        }
      });
    }
  }
  if (listEl && typeof listEl.querySelectorAll === 'function' && typeof loadThumbIntoImg === 'function') {
    listEl.querySelectorAll('img.route-tl-thumb[data-file-id]').forEach(img => {
      if (typeof thumbMemCache !== 'undefined' && !thumbMemCache[img.dataset.fileId]) {
        loadThumbIntoImg(img, img.dataset.fileId);
      }
    });
  }
  return true;
}

function highlightRouteTimelineRow(step, scrollIntoView) {
  if (typeof document === 'undefined') return;
  const listEl = document.getElementById('route-timeline-list');
  if (listEl && typeof listEl.querySelectorAll === 'function') {
    listEl.querySelectorAll('.route-tl-row.active').forEach(el => el.classList.remove('active'));
  }
  const row = document.getElementById(`route-tl-row-${step}`);
  if (row && row.classList) {
    row.classList.add('active');
    if (scrollIntoView && typeof row.scrollIntoView === 'function') {
      try { row.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } catch (_) { /* ignore */ }
    }
  }
}

function focusRouteTimelineStep(step) {
  const n = Number(step);
  highlightRouteTimelineRow(n, false);
  routeTimelineMarkersByStep.forEach((item, key) => {
    const el = item.marker && typeof item.marker.getElement === 'function' ? item.marker.getElement() : null;
    const pin = el && typeof el.querySelector === 'function' ? el.querySelector('.diary-map-num-pin') : null;
    if (pin && pin.classList) pin.classList.toggle('is-active', key === n);
  });
  const item = routeTimelineMarkersByStep.get(n);
  if (!item || !routeTimelineMapInstance) return false;
  if (typeof routeTimelineMapInstance.setView === 'function') {
    routeTimelineMapInstance.setView([item.point.displayLat, item.point.displayLng], Math.max(DIARY_MAP_SINGLE_ZOOM, 16));
  }
  if (item.marker && typeof item.marker.openPopup === 'function') item.marker.openPopup();
  return true;
}

function openRouteTimelinePhoto(fileId, driveUrl) {
  if (!isRouteTimelineModalOpen()) return;
  const entryRow = routeTimelineCurrentDiary.row;
  const entryId = routeTimelineCurrentDiary.id;
  if (typeof openDiaryImageGallery === 'function') {
    openDiaryImageGallery(entryRow, entryId, -1, fileId, driveUrl);
  }
}

function closeRouteTimelineModal() {
  destroyRouteTimelineMap();
  if (typeof document !== 'undefined') {
    const modal = document.getElementById('modal-diary-route-timeline');
    if (modal && modal.classList) modal.classList.remove('open');
  }
  syncDetailMapModalOcclusion();
}

function onRouteTimelineBackdropClick(event) {
  if (!event || !event.target || event.target.id !== 'modal-diary-route-timeline') return;
  closeRouteTimelineModal();
}

let routeTimelineCurrentDiary = { row: 0, id: '' };
function openRouteTimelineByDiary(row, id) {
  routeTimelineCurrentDiary = { row: Number(row || 0), id: String(id || '') };
  return openRouteTimelineModal(row, id);
}
