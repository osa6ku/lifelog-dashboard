let toastTimer = null;
function showToast(msg, type = 'info', retryFn = null, durationMs = 3500) {
  if (type === true) {
    type = 'error';
    if (durationMs === 3500) durationMs = 0;
  } else if (type === false || !type) {
    type = 'info';
  }
  const box = document.getElementById('toast-box');
  const msgEl = document.getElementById('toast-msg');
  const retryBtn = document.getElementById('toast-retry');
  if (toastTimer) { clearTimeout(toastTimer); toastTimer = null; }
  box.className = `toast-box show ${type}`;
  msgEl.textContent = msg;
  if (retryFn) {
    retryBtn.style.display = 'inline-block';
    retryBtn.onclick = () => { box.classList.remove('show'); retryFn(); };
  } else {
    retryBtn.style.display = 'none';
    retryBtn.onclick = null;
  }
  if (durationMs > 0) {
    toastTimer = setTimeout(() => box.classList.remove('show'), durationMs);
  }
}

async function parseGasResponse(res) {
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}: ${text.slice(0, 160)}`);
  }
  try {
    return JSON.parse(text);
  } catch (e) {
    throw new Error(`応答のJSON解析に失敗しました (${text.slice(0, 120)})`);
  }
}

async function apiGet(params) {
  const res = await fetch(`${GAS_API_URL}?${new URLSearchParams(params)}`, { redirect: 'follow' });
  return parseGasResponse(res);
}

async function apiPost(action, payload, timeoutMs) {
  const hasPhotos = Boolean(payload && Array.isArray(payload.photos) && payload.photos.length > 0);
  const limitMs = typeof timeoutMs === 'number' && timeoutMs > 0 ? timeoutMs : (hasPhotos ? 45000 : 25000);
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timerId = controller ? setTimeout(() => controller.abort(), limitMs) : null;
  try {
    const res = await fetch(GAS_API_URL, {
      method: 'POST',
      redirect: 'follow',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ action, payload }),
      signal: controller ? controller.signal : undefined,
    });
    return await parseGasResponse(res);
  } catch (err) {
    if (err && err.name === 'AbortError') {
      throw new Error(`通信がタイムアウトしました（${Math.round(limitMs / 1000)}秒・電波状況を確認して再試行してください）`);
    }
    throw err;
  } finally {
    if (timerId) clearTimeout(timerId);
  }
}

async function searchWatchWikiCandidatesApi(payload) {
  return apiPost('searchWikiCandidates', payload, 35000);
}

async function applyWatchWikiCandidateApi(payload) {
  return apiPost('applyWikiCandidate', payload, 25000);
}

const PENDING_DIARY_KEY = 'lifelog_pending_diary_v1';
let pendingDiaryDraftInMemory = null;

function generateClientRequestId() {
  return `req_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function savePendingDiaryDraft(draftObj) {
  pendingDiaryDraftInMemory = draftObj;
  try {
    localStorage.setItem(PENDING_DIARY_KEY, JSON.stringify(draftObj));
  } catch (_) {
    // 写真Base64で容量超過した場合は本文・位置情報だけでも確実に退避
    try {
      const slim = { ...draftObj, payload: { ...(draftObj.payload || {}), photos: [] }, photosOmitted: true };
      localStorage.setItem(PENDING_DIARY_KEY, JSON.stringify(slim));
    } catch (__) {}
  }
}

function loadPendingDiaryDraft() {
  if (pendingDiaryDraftInMemory) return pendingDiaryDraftInMemory;
  try {
    const raw = localStorage.getItem(PENDING_DIARY_KEY);
    if (!raw) return null;
    pendingDiaryDraftInMemory = JSON.parse(raw);
    return pendingDiaryDraftInMemory;
  } catch (_) {
    return null;
  }
}

function clearPendingDiaryDraft() {
  pendingDiaryDraftInMemory = null;
  try { localStorage.removeItem(PENDING_DIARY_KEY); } catch (_) {}
  const bar = document.getElementById('unsent-diary-bar');
  if (bar) bar.classList.remove('show');
}

function showUnsentDiaryBar(reasonMsg) {
  const draft = loadPendingDiaryDraft();
  const bar = document.getElementById('unsent-diary-bar');
  const msgEl = document.getElementById('unsent-diary-msg');
  if (!bar || !msgEl) return;
  if (!draft) {
    bar.classList.remove('show');
    return;
  }
  const titleHint = (draft.payload && (draft.payload.title || String(draft.payload.body || '').slice(0, 18))) || '下書き';
  msgEl.textContent = reasonMsg
    ? `⚠️ 保存できませんでした（${reasonMsg}）: 「${titleHint}」を保持中`
    : `⚠️ 未送信の日記下書き「${titleHint}」が端末に保持されています`;
  bar.classList.add('show');
}

async function retryPendingDiaryDraft() {
  const draft = loadPendingDiaryDraft();
  if (!draft || !draft.action || !draft.payload) { clearPendingDiaryDraft(); return; }
  showToast('未送信の日記を再送中...', 'info', null, 0);
  try {
    const res = await apiPost(draft.action, draft.payload);
    if (!res || !res.ok) throw new Error((res && res.error) || '保存に失敗しました');
    clearPendingDiaryDraft();
    if (res.entry) {
      const idx = diaryData.findIndex(d => Number(d.row) === Number(res.entry.row) || String(d.id) === String(res.entry.id));
      if (idx >= 0) diaryData[idx] = res.entry;
      else diaryData.unshift(res.entry);
      if (activeInlineEdit && activeInlineEdit.type === 'diary' && Number(activeInlineEdit.row) === Number(res.entry.row)) {
        activeInlineEdit = null;
        inlineDiaryLocations = [];
        inlineDiaryOrigCoords = new Map();
      }
      renderDiary();
    }
    showToast('再送して保存しました', 'success', null, 2500);
  } catch (err) {
    showUnsentDiaryBar(err.message || '通信エラー');
    showToast(`⚠️ 保存できませんでした: ${err.message || err}`, 'error', () => retryPendingDiaryDraft(), 0);
  }
}

function editPendingDiaryDraft() {
  const draft = loadPendingDiaryDraft();
  if (!draft || !draft.payload) return;
  const p = draft.payload;
  if (draft.action === 'updateDiary' && p.row) {
    const existing = diaryData.find(d => Number(d.row) === Number(p.row));
    if (existing) {
      openEditDiaryModal(p.row, p.id);
    } else {
      openDiaryModal();
    }
  } else {
    openDiaryModal();
  }
  if (p.date) document.getElementById('d-date').value = p.date;
  document.getElementById('d-title').value = p.title || '';
  document.getElementById('d-body').value = p.body || '';
  diaryLocations = Array.isArray(p.locations) ? p.locations.map(l => ({ ...l })) : [];
  renderLocationChips();
  focusEditorBodyAtEnd(document.getElementById('d-body'));
}

function discardPendingDiaryDraft() {
  if (!confirm('未送信の日記下書きを破棄しますか？')) return;
  clearPendingDiaryDraft();
  showToast('未送信の下書きを破棄しました', 'info', null, 2000);
}


let lastBodyEditFocusState = null;

function computeBodyTextareaMaxHeightPx(opts = {}) {
  const winW = opts.innerWidth !== undefined
    ? Number(opts.innerWidth)
    : (typeof window !== 'undefined' && Number(window.innerWidth) > 0 ? Number(window.innerWidth) : 390);
  const winH = opts.innerHeight !== undefined
    ? Number(opts.innerHeight)
    : (typeof window !== 'undefined' && Number(window.innerHeight) > 0 ? Number(window.innerHeight) : 800);
  const vv = opts.visualViewport !== undefined
    ? opts.visualViewport
    : (typeof window !== 'undefined' ? window.visualViewport : null);
  const vvH = (vv && typeof vv.height === 'number' && vv.height > 0) ? Number(vv.height) : winH;
  const visibleH = Math.min(winH, vvH);
  const ratio = winW > 768 ? 0.68 : 0.58;
  const baseRatioCap = Math.round(winH * ratio);
  const reservePx = opts.isInline ? 104 : 104;
  const fitVisibleCap = Math.max(124, Math.round(visibleH - reservePx));
  return Math.max(124, Math.min(baseRatioCap, fitVisibleCap));
}

function autoResizeTextarea(el, minH = 124) {
  if (!el || !el.style) return 0;
  const modalContainer = typeof el.closest === 'function' ? el.closest('.modal') : null;
  if (modalContainer && modalContainer.classList && modalContainer.classList.contains('is-body-expanded')) {
    el._pendingAutoResizeMinH = 0;
    return 0;
  }
  if (typeof isImeActivelyComposing === 'function' && isImeActivelyComposing(null, el)) {
    el._pendingAutoResizeMinH = minH;
    return 0;
  }
  el._pendingAutoResizeMinH = 0;
  const isInline = Boolean(el.classList && typeof el.classList.contains === 'function' && el.classList.contains('inline-edit-ta'));
  const isBodyTa = isInline || el.id === 'd-body' || el.id === 'w-memo' || Boolean(el.classList && typeof el.classList.contains === 'function' && el.classList.contains('editor-body-ta'));
  const maxH = isBodyTa ? computeBodyTextareaMaxHeightPx({ isInline }) : 0;
  const effectiveMinH = maxH > 0 ? Math.min(minH, maxH) : minH;

  // 3-86: すでに maxH 上限へ到達し長文が溢れている間は height='auto' の毎打鍵リフロー＆scrollTop上書きを回避
  if (maxH > 0 && el.style.height === `${maxH}px` && Number(el.scrollHeight || 0) > maxH + 4) {
    el.style.maxHeight = `${maxH}px`;
    el.style.overflowY = 'auto';
    return maxH;
  }

  const prevModalScroll = modalContainer && typeof modalContainer.scrollTop === 'number' ? modalContainer.scrollTop : null;
  const prevTaScroll = typeof el.scrollTop === 'number' ? el.scrollTop : 0;

  if (maxH > 0) el.style.maxHeight = `${maxH}px`;
  el.style.height = 'auto';
  const rawDesired = Math.max((Number(el.scrollHeight) || 0) + 4, effectiveMinH);
  const nextH = maxH > 0 ? Math.min(rawDesired, maxH) : rawDesired;
  el.style.height = `${nextH}px`;
  if (maxH > 0) {
    el.style.overflowY = rawDesired > maxH ? 'auto' : 'hidden';
  }

  if (modalContainer && prevModalScroll !== null) {
    modalContainer.scrollTop = prevModalScroll;
  }
  if (maxH > 0 && rawDesired > maxH && typeof el.scrollTop === 'number') {
    el.scrollTop = prevTaScroll;
  }
  return nextH;
}

function toggleBodyEditorExpand(mode, forceState) {
  if (typeof document === 'undefined') return false;
  const isWatch = mode === 'watch';
  const modalId = isWatch ? 'modal-watch' : 'modal-diary';
  const taId = isWatch ? 'w-memo' : 'd-body';
  const btnId = isWatch ? 'btn-expand-w-memo' : 'btn-expand-d-body';
  const modal = document.getElementById(modalId);
  const sheet = modal && typeof modal.querySelector === 'function' ? modal.querySelector('.modal') : null;
  const ta = document.getElementById(taId);
  const btn = document.getElementById(btnId);
  if (!sheet || !sheet.classList) return false;
  const nextExpanded = typeof forceState === 'boolean'
    ? forceState
    : !sheet.classList.contains('is-body-expanded');
  sheet.classList.toggle('is-body-expanded', nextExpanded);
  if (btn) {
    btn.textContent = nextExpanded ? '⤡ 戻す' : '⤢ 広く書く';
    if (typeof btn.setAttribute === 'function') {
      btn.setAttribute('aria-expanded', nextExpanded ? 'true' : 'false');
    }
  }
  if (ta) {
    if (!nextExpanded) {
      autoResizeTextarea(ta, 124);
    }
    if (typeof forceState !== 'boolean' && typeof ta.focus === 'function') {
      try { ta.focus({ preventScroll: true }); } catch (_) { ta.focus(); }
    }
  }
  return nextExpanded;
}

function resetBodyEditorExpand() {
  toggleBodyEditorExpand('diary', false);
  toggleBodyEditorExpand('watch', false);
}

function ensureBodyTextareaVisible(el) {
  if (!el) return;
  if (typeof el.scrollIntoView === 'function') {
    try { el.scrollIntoView({ block: 'nearest' }); } catch (_) {
      try { el.scrollIntoView(); } catch (__) {}
    }
  }
  if (typeof el.getBoundingClientRect !== 'function') return;
  const modalContainer = typeof el.closest === 'function' ? el.closest('.modal') : null;
  const vv = typeof window !== 'undefined' ? window.visualViewport : null;
  const winH = typeof window !== 'undefined' && Number(window.innerHeight) > 0 ? Number(window.innerHeight) : 0;
  if (!winH) return;
  const visTopBase = vv && typeof vv.offsetTop === 'number' ? vv.offsetTop : 0;
  const visBottomBase = vv && typeof vv.height === 'number' ? (visTopBase + vv.height) : winH;
  let barH = 62;
  if (typeof document !== 'undefined') {
    const barId = el.id === 'w-memo' ? 'watch-fixed-action-bar' : (el.id === 'd-body' ? 'diary-fixed-action-bar' : '');
    const barEl = barId ? document.getElementById(barId) : null;
    if (barEl && typeof barEl.getBoundingClientRect === 'function') {
      const bRect = barEl.getBoundingClientRect();
      if (bRect && bRect.height > 0) barH = bRect.height;
    }
  }
  const visBottom = visBottomBase - (modalContainer ? (barH + 12) : 16);
  if (modalContainer && typeof modalContainer.scrollTop === 'number') {
    const modalRect = typeof modalContainer.getBoundingClientRect === 'function' ? modalContainer.getBoundingClientRect() : null;
    const visTop = Math.max(visTopBase + 12, modalRect ? modalRect.top + 12 : 12);
    const rect = el.getBoundingClientRect();
    if (rect.bottom > visBottom) {
      modalContainer.scrollTop += (rect.bottom - visBottom);
    }
    const rectAfter = el.getBoundingClientRect();
    if (rectAfter.top < visTop) {
      modalContainer.scrollTop -= (visTop - rectAfter.top);
    }
  }
}

function focusInputAtEnd(el) {
  if (!el) return;
  if (typeof el.focus === 'function') {
    try { el.focus({ preventScroll: true }); } catch (_) { el.focus(); }
  }
  const len = String(el.value || '').length;
  if (typeof el.setSelectionRange === 'function') {
    try { el.setSelectionRange(len, len); } catch (_) {}
  }
  el.selectionStart = len;
  el.selectionEnd = len;
}

function focusEditorBodyAtEnd(el) {
  if (!el) return;
  autoResizeTextarea(el, 124);
  if (typeof el.focus === 'function') {
    try { el.focus({ preventScroll: true }); } catch (_) { el.focus(); }
  }
  const len = String(el.value || '').length;
  if (typeof el.setSelectionRange === 'function') {
    try { el.setSelectionRange(len, len); } catch (_) {}
  }
  el.selectionStart = len;
  el.selectionEnd = len;
  if (typeof el.scrollHeight === 'number') {
    el.scrollTop = el.scrollHeight;
  }
  lastBodyEditFocusState = { el, at: Date.now() };
  ensureBodyTextareaVisible(el);
}


function safeSessionGet(k) {
  try { return sessionStorage.getItem(k); } catch (e) { return null; }
}
function safeSessionSet(k, v) {
  try { sessionStorage.setItem(k, v); } catch (e) {}
}


function getLocalTodayIso() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function getLocalNowTimeHm(now = new Date()) {
  const dt = now instanceof Date ? now : new Date();
  return `${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`;
}

// 3-57: 日本語IME変換確定Enter誤爆防止（Safari compositionend直後対策含む）
const IME_COMPOSITION_END_GUARD_MS = 120;
const imeCompositionMap = typeof WeakMap !== 'undefined' ? new WeakMap() : null;
let lastGlobalCompositionEndAt = 0;

function recordImeCompositionStart(target) {
  if (imeCompositionMap && target && typeof target === 'object') {
    imeCompositionMap.set(target, { composing: true, endedAt: 0 });
  }
}

function recordImeCompositionEnd(target, nowMs = Date.now()) {
  const ts = Number(nowMs || Date.now());
  lastGlobalCompositionEndAt = ts;
  if (imeCompositionMap && target && typeof target === 'object') {
    imeCompositionMap.set(target, { composing: false, endedAt: ts });
  }
}

function isImeActivelyComposing(event, inputEl) {
  if (event) {
    if (event.isComposing === true) return true;
    if (event.keyCode === 229 || event.which === 229) return true;
  }
  const el = inputEl || (event && event.target);
  if (imeCompositionMap && el && typeof el === 'object') {
    const state = imeCompositionMap.get(el);
    if (state && state.composing) return true;
  }
  return false;
}

function isImeComposing(event, inputEl, nowMs = Date.now()) {
  if (!event) return false;
  if (event.isComposing === true) return true;
  if (event.keyCode === 229 || event.which === 229) return true;
  const now = Number(nowMs || Date.now());
  const el = inputEl || event.target;
  if (imeCompositionMap && el && typeof el === 'object') {
    const state = imeCompositionMap.get(el);
    if (state) {
      if (state.composing) return true;
      if (state.endedAt > 0) {
        const elapsed = now - state.endedAt;
        if (elapsed >= 0 && elapsed < IME_COMPOSITION_END_GUARD_MS) return true;
      }
    }
  } else if (lastGlobalCompositionEndAt > 0) {
    const elapsed = now - lastGlobalCompositionEndAt;
    if (elapsed >= 0 && elapsed < IME_COMPOSITION_END_GUARD_MS) return true;
  }
  return false;
}

function isPlainEnterKey(event, inputEl, nowMs = Date.now()) {
  if (!event || event.key !== 'Enter') return false;
  if (isImeComposing(event, inputEl, nowMs)) return false;
  return true;
}


function highlightElement(el) {
  if (!el) return;
  el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  el.style.transition = 'box-shadow 0.3s';
  el.style.boxShadow = '0 0 0 3px #1a73e8';
  setTimeout(() => { el.style.boxShadow = ''; }, 1800);
}


// ============================================================
// 3-76b: 軽量自前 JPEG EXIF 撮影時刻パーサ（外部ライブラリ不要）
// 優先順: DateTimeOriginal (0x9003) → DateTimeDigitized (0x9004) → DateTime (0x0132)
// ============================================================

function toExifDataView(bufferLike) {
  if (!bufferLike || typeof bufferLike !== 'object') return null;
  try {
    if (ArrayBuffer.isView(bufferLike)) {
      return new DataView(bufferLike.buffer, bufferLike.byteOffset, bufferLike.byteLength);
    }
    if (Object.prototype.toString.call(bufferLike) === '[object ArrayBuffer]' || typeof bufferLike.byteLength === 'number') {
      return new DataView(bufferLike);
    }
  } catch (_) { /* ignore invalid buffer */ }
  return null;
}

function normalizeExifOffsetString(rawOffset) {
  const s = String(rawOffset || '').trim();
  if (!s) return '';
  if (/^Z$/i.test(s)) return 'Z';
  const m = s.match(/^([+-])(\d{2}):?(\d{2})$/);
  if (!m) return '';
  const hh = Number(m[2]);
  const mm = Number(m[3]);
  if (hh > 14 || mm > 59) return '';
  return `${m[1]}${m[2]}:${m[3]}`;
}

function parseExifDateTimeString(rawDt, rawOffset) {
  const s = String(rawDt || '').replace(/\0+$/, '').trim();
  const m = s.match(/^(\d{4})[:\-/](\d{2})[:\-/](\d{2})[ T](\d{2}):(\d{2}):(\d{2})/);
  if (!m) return null;
  const yyyy = Number(m[1]);
  const mo = Number(m[2]);
  const dd = Number(m[3]);
  const hh = Number(m[4]);
  const mi = Number(m[5]);
  const ss = Number(m[6]);
  if (yyyy < 1900 || yyyy > 2100 || mo < 1 || mo > 12 || dd < 1 || dd > 31) return null;
  if (hh < 0 || hh > 23 || mi < 0 || mi > 59 || ss < 0 || ss > 59) return null;

  // カレンダー日付の妥当性確認（2月31日等を除外）
  const calCheck = new Date(yyyy, mo - 1, dd, hh, mi, ss);
  if (calCheck.getFullYear() !== yyyy || calCheck.getMonth() !== mo - 1 || calCheck.getDate() !== dd) {
    return null;
  }

  const normOffset = normalizeExifOffsetString(rawOffset);
  if (normOffset) {
    const iso = `${String(yyyy).padStart(4, '0')}-${String(mo).padStart(2, '0')}-${String(dd).padStart(2, '0')}T${String(hh).padStart(2, '0')}:${String(mi).padStart(2, '0')}:${String(ss).padStart(2, '0')}${normOffset}`;
    const parsed = Date.parse(iso);
    if (isFinite(parsed) && parsed > 0) return parsed;
  }
  const localMs = calCheck.getTime();
  return isFinite(localMs) && localMs > 0 ? localMs : null;
}

function readExifAsciiField(view, tiffStart, segEnd, littleEndian, entryPos, count) {
  if (count <= 0 || count > 64) return '';
  let valPos;
  if (count <= 4) {
    valPos = entryPos + 8;
  } else {
    const rel = view.getUint32(entryPos + 8, littleEndian);
    valPos = tiffStart + rel;
  }
  if (valPos < tiffStart || valPos + count > segEnd) return '';
  let out = '';
  for (let i = 0; i < count; i++) {
    const b = view.getUint8(valPos + i);
    if (b === 0) break;
    if (b >= 0x20 && b <= 0x7e) out += String.fromCharCode(b);
  }
  return out.trim();
}

function readExifIfdEntries(view, tiffStart, segEnd, littleEndian, relOffset) {
  const tiffLen = segEnd - tiffStart;
  if (relOffset < 8 || relOffset + 2 > tiffLen) return null;
  const entryCount = view.getUint16(tiffStart + relOffset, littleEndian);
  const maxEntries = Math.min(entryCount, 512);
  const tags = {};
  for (let i = 0; i < maxEntries; i++) {
    const entryPos = tiffStart + relOffset + 2 + i * 12;
    if (entryPos + 12 > segEnd) break;
    const tag = view.getUint16(entryPos, littleEndian);
    const type = view.getUint16(entryPos + 2, littleEndian);
    const count = view.getUint32(entryPos + 4, littleEndian);
    if (type === 2) {
      const str = readExifAsciiField(view, tiffStart, segEnd, littleEndian, entryPos, count);
      if (str) tags[tag] = str;
    } else if (tag === 0x8769 && count === 1) {
      if (type === 4) {
        tags[tag] = view.getUint32(entryPos + 8, littleEndian);
      } else if (type === 3) {
        tags[tag] = view.getUint16(entryPos + 8, littleEndian);
      }
    }
  }
  return tags;
}

function parseJpegExifTimestamp(bufferLike) {
  try {
    const view = toExifDataView(bufferLike);
    if (!view || view.byteLength < 4) return null;
    if (view.getUint16(0, false) !== 0xffd8) return null; // Not JPEG

    let offset = 2;
    while (offset + 4 <= view.byteLength) {
      if (view.getUint8(offset) !== 0xff) break;
      while (offset < view.byteLength && view.getUint8(offset) === 0xff) {
        offset++;
      }
      if (offset >= view.byteLength) break;
      const marker = view.getUint8(offset);
      offset++;

      if (marker === 0x00 || marker === 0xd9 || marker === 0xda) break; // Stuffed / EOI / SOS
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;

      if (offset + 2 > view.byteLength) break;
      const segLen = view.getUint16(offset, false);
      if (segLen < 2) break;
      const segDataStart = offset + 2;
      const segEnd = offset + segLen;
      if (segEnd > view.byteLength) break;

      if (marker === 0xe1 && segLen >= 16 &&
          view.getUint8(segDataStart) === 0x45 &&
          view.getUint8(segDataStart + 1) === 0x78 &&
          view.getUint8(segDataStart + 2) === 0x69 &&
          view.getUint8(segDataStart + 3) === 0x66 &&
          view.getUint8(segDataStart + 4) === 0x00 &&
          view.getUint8(segDataStart + 5) === 0x00) {
        const tiffStart = segDataStart + 6;
        if (tiffStart + 8 <= segEnd) {
          const byteOrder = view.getUint16(tiffStart, false);
          if (byteOrder === 0x4949 || byteOrder === 0x4d4d) {
            const littleEndian = byteOrder === 0x4949;
            const magic = view.getUint16(tiffStart + 2, littleEndian);
            if (magic === 0x002a) {
              const ifd0Off = view.getUint32(tiffStart + 4, littleEndian);
              const ifd0 = readExifIfdEntries(view, tiffStart, segEnd, littleEndian, ifd0Off) || {};
              const exifPtr = typeof ifd0[0x8769] === 'number' ? ifd0[0x8769] : 0;
              const subIfd = exifPtr > 0
                ? (readExifIfdEntries(view, tiffStart, segEnd, littleEndian, exifPtr) || {})
                : {};

              const dto = subIfd[0x9003] || ifd0[0x9003];
              if (dto) {
                const ts = parseExifDateTimeString(dto, subIfd[0x9011] || subIfd[0x9010]);
                if (ts !== null) return ts;
              }
              const dtd = subIfd[0x9004] || ifd0[0x9004];
              if (dtd) {
                const ts = parseExifDateTimeString(dtd, subIfd[0x9012] || subIfd[0x9010]);
                if (ts !== null) return ts;
              }
              const dt0 = ifd0[0x0132] || subIfd[0x0132];
              if (dt0) {
                const ts = parseExifDateTimeString(dt0, subIfd[0x9010] || subIfd[0x9011]);
                if (ts !== null) return ts;
              }
            }
          }
        }
      }
      offset = segEnd;
    }
  } catch (_) { /* corrupted EXIF binary -> safe null */ }
  return null;
}

async function readFileHeaderArrayBuffer(file, maxBytes = 1048576) {
  if (!file || typeof file !== 'object') return null;
  try {
    const target = typeof file.slice === 'function' ? file.slice(0, maxBytes) : file;
    if (target && typeof target.arrayBuffer === 'function') {
      return await target.arrayBuffer();
    }
    if (typeof FileReader !== 'undefined') {
      return await new Promise((resolve) => {
        const fr = new FileReader();
        fr.onload = (e) => resolve((e && e.target && e.target.result) || null);
        fr.onerror = () => resolve(null);
        fr.readAsArrayBuffer(target);
      });
    }
  } catch (_) { /* ignore */ }
  return null;
}

async function extractPhotoTimestampFromFile(file) {
  try {
    const headerBuf = await readFileHeaderArrayBuffer(file);
    if (headerBuf) {
      const exifTs = parseJpegExifTimestamp(headerBuf);
      if (exifTs !== null && isFinite(exifTs) && exifTs > 0) {
        return exifTs;
      }
    }
  } catch (_) { /* fallback to lastModified */ }
  const fallback = file && Number(file.lastModified);
  return (isFinite(fallback) && fallback > 0) ? fallback : null;
}

async function resizeImageToJpgBase64(file, maxDim, quality) {
  // Canvas リサイズ・圧縮を行うと EXIF が消失するため、必ず変換前の元 File/Blob から撮影時刻を抽出する（3-76b）
  const extractedTs = await extractPhotoTimestampFromFile(file);
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = e => {
      const img = new Image();
      img.onload = () => {
        let w = img.width, h = img.height;
        if (Math.max(w, h) > maxDim) {
          if (w >= h) { h = Math.round(h * maxDim / w); w = maxDim; }
          else { w = Math.round(w * maxDim / h); h = maxDim; }
        }
        const canvas = document.createElement('canvas');
        canvas.width = w; canvas.height = h;
        canvas.getContext('2d').drawImage(img, 0, 0, w, h);
        resolve({ name: file.name, ts: extractedTs, base64: canvas.toDataURL('image/jpeg', quality).split(',')[1] });
      };
      img.onerror = reject; img.src = e.target.result;
    };
    reader.onerror = reject; reader.readAsDataURL(file);
  });
}

const NOTION_HTML_TAG_RE = /<\/?(?:p|br|div|span|strong|em|b|i|u|s|a|ul|ol|li|h[1-6]|blockquote|pre|code|hr|table|thead|tbody|tr|th|td|font|small|sub|sup)(?:\s[^<>]*?)?\/?>/gi;

function sanitizeDisplayText(raw) {
  if (raw === null || raw === undefined) return '';
  let s = String(raw);
  if (!s) return '';
  if (!NOTION_HTML_TAG_RE.test(s) && !/&(?:nbsp|amp|lt|gt|quot|#39|apos);/i.test(s)) return s;
  NOTION_HTML_TAG_RE.lastIndex = 0;
  s = s.replace(/\r\n?/g, '\n');
  s = s.replace(/<br\s*\/?>/gi, '\n');
  s = s.replace(/<\/p>\s*<p(?:\s[^<>]*?)?>/gi, '\n\n');
  s = s.replace(/<\/div>\s*<div(?:\s[^<>]*?)?>/gi, '\n');
  s = s.replace(/<\/(?:p|div|li|h[1-6]|tr|blockquote)>/gi, '\n');
  s = s.replace(NOTION_HTML_TAG_RE, '');
  s = s
    .replace(/&nbsp;/gi, ' ')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&');
  s = s.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n');
  return s.trim();
}

function esc(str) {
  return String(str || '').replace(/[&<>"']/g, s => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[s]));
}

function consumeBalancedUrl(s, start, isMarkdown, isAngle) {
  let i = start;
  let depth = 0;
  while (i < s.length) {
    const ch = s[i];
    if (isAngle) {
      if (ch === '>' || /[\s<]/.test(ch)) break;
      if (ch === '(') depth++;
      else if (ch === ')') {
        if (depth === 0) break;
        depth--;
      }
    } else {
      if (/[\s<>]/.test(ch)) break;
      if (ch === '(') {
        depth++;
      } else if (ch === ')') {
        if (depth === 0) break;
        depth--;
      }
    }
    i++;
  }
  let url = s.slice(start, i);
  let trail = '';
  if (!isMarkdown) {
    const punctM = url.match(/([.,、。!?:;」』】\]]+)$/);
    if (punctM) {
      trail = punctM[1];
      url = url.slice(0, -trail.length);
    }
  }
  let closed = true;
  let nextIdx = i;
  if (isMarkdown) {
    if (isAngle) {
      if (s[i] === '>' && s[i + 1] === ')') {
        closed = true;
        nextIdx = i + 2;
      } else if (s[i] === ')') {
        closed = true;
        nextIdx = i + 1;
      } else {
        closed = false;
        nextIdx = i;
      }
    } else {
      closed = s[i] === ')';
      nextIdx = closed ? i + 1 : i;
    }
  }
  return { url, nextIdx, trail, closed };
}

function renderRichText(str) {
  const s = sanitizeDisplayText(str);
  if (!s) return '';
  const startRe = /\[([^\]]+)\]\((<?https?:\/\/)|https?:\/\//g;
  let out = '';
  let lastIdx = 0;
  let m;
  while ((m = startRe.exec(s)) !== null) {
    if (m.index < lastIdx) continue;
    if (m.index > lastIdx) {
      out += esc(s.slice(lastIdx, m.index));
    }
    if (m[1] !== undefined) {
      const label = m[1];
      const isAngle = m[2].startsWith('<');
      const urlStart = m.index + label.length + 3 + (isAngle ? 1 : 0);
      const res = consumeBalancedUrl(s, urlStart, true, isAngle);
      if (res.closed && res.url) {
        const cleanUrl = res.url.replace(/\\_/g, '_').trim();
        out += `<a class="rich-link" href="${esc(cleanUrl)}" target="_blank" rel="noopener noreferrer">${esc(label)}</a>`;
        lastIdx = res.nextIdx;
        startRe.lastIndex = lastIdx;
      } else {
        out += esc(m[0]);
        lastIdx = startRe.lastIndex;
      }
    } else {
      const res = consumeBalancedUrl(s, m.index, false, false);
      if (res.url) {
        const cleanUrl = res.url.replace(/\\_/g, '_');
        out += `<a class="rich-link" href="${esc(cleanUrl)}" target="_blank" rel="noopener noreferrer">${esc(res.url)}</a>${esc(res.trail)}`;
        lastIdx = res.nextIdx;
        startRe.lastIndex = lastIdx;
      } else {
        out += esc(m[0]);
        lastIdx = startRe.lastIndex;
      }
    }
  }
  if (lastIdx < s.length) {
    out += esc(s.slice(lastIdx));
  }
  return out;
}
