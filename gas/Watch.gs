const WATCH_UPDATED_AT_HEADER_ = '更新日時';
const WATCH_CREATED_AT_HEADER_ = '作成日';
const WATCH_OLD_DATE_HEADERS_ = ['鑑賞日・完了日', '鑑賞日'];

function ensureWatchCreatedAtHeader_(sheet) {
  if (!sheet) return { changed: false, col: COL.WATCH_DATE };
  const lastCol = Math.max(COL.WATCH_DATE, Number(sheet.getLastColumn() || COL.WATCH_DATE));
  const headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
  let changed = false;
  for (let c = 0; c < headers.length; c++) {
    const val = String(headers[c] || '').trim();
    if (WATCH_OLD_DATE_HEADERS_.includes(val)) {
      sheet.getRange(1, c + 1).setValue(WATCH_CREATED_AT_HEADER_);
      changed = true;
    }
  }
  return { changed, col: COL.WATCH_DATE };
}

/**
 * 3-69: 鑑賞記録DBおよび関連ビュータブ（進行中一覧・鑑賞記録一覧 等）の
 * 「鑑賞日・完了日」「鑑賞日」ヘッダ・数式ラベルを「作成日」へ安全に移行する。
 */
function migrateWatchCreatedAtHeaders() {
  const ss = SpreadsheetApp.openById(WATCH_SS_ID);
  const mainSheet = ss.getSheetByName(SHEET_NAME);
  if (!mainSheet) throw new Error(`Sheet not found: ${SHEET_NAME}`);

  const updatedSheets = [];
  const mainRes = ensureWatchCreatedAtHeader_(mainSheet);
  if (mainRes.changed) updatedSheets.push(SHEET_NAME);

  const allSheets = typeof ss.getSheets === 'function' ? ss.getSheets() : [];
  for (let i = 0; i < allSheets.length; i++) {
    const s = allSheets[i];
    const sName = typeof s.getName === 'function' ? s.getName() : '';
    if (!sName || sName === SHEET_NAME || /backup/i.test(sName)) continue;
    const lc = Number(s.getLastColumn() || 0);
    const lr = Number(s.getLastRow() || 0);
    if (lc < 1 || lr < 1) continue;
    let sheetChanged = false;
    const checkRows = Math.min(2, lr);
    const range = s.getRange(1, 1, checkRows, lc);
    const formulas = typeof range.getFormulas === 'function' ? range.getFormulas() : [];
    const values = range.getValues();
    for (let r = 0; r < checkRows; r++) {
      for (let c = 0; c < lc; c++) {
        const f = formulas[r] && formulas[r][c] ? String(formulas[r][c]) : '';
        if (f && (f.includes('鑑賞日・完了日') || f.includes('鑑賞日'))) {
          const nextF = f.replace(/鑑賞日・完了日/g, WATCH_CREATED_AT_HEADER_).replace(/鑑賞日/g, WATCH_CREATED_AT_HEADER_);
          if (nextF !== f) {
            s.getRange(r + 1, c + 1).setFormula(nextF);
            sheetChanged = true;
          }
          continue;
        }
        if (r === 0) {
          const v = String((values[0] && values[0][c]) || '').trim();
          if (WATCH_OLD_DATE_HEADERS_.includes(v)) {
            s.getRange(1, c + 1).setValue(WATCH_CREATED_AT_HEADER_);
            sheetChanged = true;
          }
        }
      }
    }
    if (sheetChanged) updatedSheets.push(sName);
  }

  return { ok: true, updatedSheets, targetHeader: WATCH_CREATED_AT_HEADER_ };
}

function findWatchUpdatedAtCol_(headers) {
  if (!Array.isArray(headers)) return 0;
  for (let i = 0; i < headers.length; i++) {
    if (String(headers[i] || '').trim() === WATCH_UPDATED_AT_HEADER_) {
      return i + 1;
    }
  }
  return 0;
}

function ensureWatchUpdatedAtCol_(sheet) {
  const lastCol = Math.max(15, Number(sheet.getLastColumn() || 15));
  const headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
  const existing = findWatchUpdatedAtCol_(headers);
  if (existing > 0) return existing;
  const newCol = lastCol + 1;
  sheet.getRange(1, newCol).setValue(WATCH_UPDATED_AT_HEADER_);
  return newCol;
}

function formatWatchUpdatedAtVal_(val) {
  if (val === null || val === undefined || val === '') return '';
  if (val instanceof Date) {
    return Utilities.formatDate(val, 'Asia/Tokyo', 'yyyy-MM-dd HH:mm:ss');
  }
  return String(val).trim();
}

function nowWatchJstTimestamp_() {
  return Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy-MM-dd HH:mm:ss');
}

function writeWatchUpdatedAtCell_(sheet, row, updatedAtCol, tsStr) {
  const cell = sheet.getRange(row, updatedAtCol);
  if (typeof cell.setNumberFormat === 'function') {
    cell.setNumberFormat('@');
  }
  cell.setValue(tsStr);
}

function sortWatchEntries_(list, sortMode) {
  const mode = String(sortMode || 'updated_desc').trim();
  const cmpDescEmptyLast = (aVal, bVal) => {
    const aHas = Boolean(aVal);
    const bHas = Boolean(bVal);
    if (aHas && !bHas) return -1;
    if (!aHas && bHas) return 1;
    if (!aHas && !bHas) return 0;
    return String(bVal).localeCompare(String(aVal));
  };
  if (mode === 'asc') {
    list.sort((a, b) => {
      const da = a.watchDate || '9999-99-99';
      const db = b.watchDate || '9999-99-99';
      return da.localeCompare(db) || (Number(a.id || 0) - Number(b.id || 0));
    });
  } else if (mode === 'rating_desc') {
    list.sort((a, b) => (Number(b.rating) || 0) - (Number(a.rating) || 0)
      || cmpDescEmptyLast(a.watchDate, b.watchDate)
      || (Number(b.id || 0) - Number(a.id || 0)));
  } else if (mode === 'desc' || mode === 'watch_desc') {
    list.sort((a, b) => cmpDescEmptyLast(a.watchDate, b.watchDate) || (Number(b.id || 0) - Number(a.id || 0)));
  } else {
    // デフォルト：更新日時順（降順・空欄末尾＋2次ソートID降順）
    list.sort((a, b) => cmpDescEmptyLast(a.updatedAt, b.updatedAt) || (Number(b.id || 0) - Number(a.id || 0)));
  }
  return list;
}

function getWatchEntries() {
  return withSheetRetry_(() => {
    const sheet = getSheetByNameOrThrow_(WATCH_SS_ID, SHEET_NAME);
    const values = sheet.getDataRange().getValues();
    if (values.length < 2) return [];
    const updatedAtCol = findWatchUpdatedAtCol_(values[0]);

    const entries = [];
    for (let i = 1; i < values.length; i++) {
      const r = values[i];
      if (!r[COL.TITLE - 1] && !r[COL.NOTION_URL - 1] && !r[COL.ID - 1]) continue;
      entries.push({
        row: i + 1,
        id: r[COL.ID - 1],
        title: String(r[COL.TITLE - 1] || '(無題)'),
        category: String(r[COL.CATEGORY - 1] || 'その他'),
        watchDate: formatDateVal_(r[COL.WATCH_DATE - 1]),
        status: String(r[COL.STATUS - 1] || ''),
        rating: String(r[COL.RATING - 1] || ''),
        platform: String(r[COL.PLATFORM - 1] || ''),
        releaseYear: String(r[COL.RELEASE_YEAR - 1] || ''),
        cast: String(r[COL.CAST - 1] || ''),
        staff: String(r[COL.STAFF - 1] || ''),
        summary: String(r[COL.SUMMARY - 1] || ''),
        memo: String(r[COL.MEMO - 1] || ''),
        relatedUrl: String(r[COL.RELATED_URL - 1] || ''),
        notionUrl: String(r[COL.NOTION_URL - 1] || ''),
        updatedAt: updatedAtCol > 0 ? formatWatchUpdatedAtVal_(r[updatedAtCol - 1]) : '',
      });
    }
    return entries.reverse();
  }, { label: 'getWatchEntries' });
}

function splitWatchFieldTokens_(raw) {
  return String(raw || '')
    .split(/[,、]/)
    .map(s => s.trim())
    .filter(Boolean);
}

function parseWatchTagFilterParam_(raw) {
  if (Array.isArray(raw)) {
    return raw.map(s => String(s || '').trim()).filter(Boolean);
  }
  return splitWatchFieldTokens_(raw);
}

function queryWatchEntries_(params) {
  const all = getWatchEntries();
  const totalCount = all.length;
  const q = String(params.q || '').trim().toLowerCase();
  const ym = String(params.ym || '').trim();
  const status = String(params.status || '').trim();
  const category = String(params.category || '').trim();
  const platform = String(params.platform || '').trim();
  const castTagFilters = parseWatchTagFilterParam_(params.castTag);
  const staffTagFilters = parseWatchTagFilterParam_(params.staffTag);
  const platformTagFilters = parseWatchTagFilterParam_(params.platformTag);
  const sort = String(params.sort || 'updated_desc').trim();
  const limit = Number(params.limit || 0);
  const offset = Math.max(0, Number(params.offset || 0));
  const includeInProgress = String(params.includeInProgress || '') === '1';
  const includeMeta = String(params.includeMeta || '') === '1';

  let castTags, staffTags, platformTags, platforms;
  if (includeMeta) {
    const castMap = {};
    const staffMap = {};
    const platformMap = {};
    all.forEach(item => {
      if (item.cast) {
        const seen = {};
        splitWatchFieldTokens_(item.cast).forEach(t => {
          if (!seen[t]) { seen[t] = true; castMap[t] = (castMap[t] || 0) + 1; }
        });
      }
      if (item.staff) {
        const seen = {};
        splitWatchFieldTokens_(item.staff).forEach(t => {
          if (!seen[t]) { seen[t] = true; staffMap[t] = (staffMap[t] || 0) + 1; }
        });
      }
      if (item.platform) {
        const seen = {};
        splitWatchFieldTokens_(item.platform).forEach(t => {
          if (!seen[t]) { seen[t] = true; platformMap[t] = (platformMap[t] || 0) + 1; }
        });
      }
    });
    castTags = Object.keys(castMap)
      .map(name => ({ name, count: castMap[name] }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
    staffTags = Object.keys(staffMap)
      .map(name => ({ name, count: staffMap[name] }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
    platformTags = Object.keys(platformMap)
      .map(name => ({ name, count: platformMap[name] }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
    platforms = Object.keys(platformMap).sort();
  }

  let filtered = all.filter(item => {
    if (status && status !== 'ALL' && item.status !== status) return false;
    if (category && category !== 'ALL' && item.category !== category) return false;
    if (platform && platform !== 'ALL' && !String(item.platform || '').includes(platform)) return false;
    if (ym && !String(item.watchDate || '').startsWith(ym)) return false;
    if (castTagFilters.length > 0) {
      const tokens = splitWatchFieldTokens_(item.cast);
      if (!castTagFilters.every(tag => tokens.includes(tag))) return false;
    }
    if (staffTagFilters.length > 0) {
      const tokens = splitWatchFieldTokens_(item.staff);
      if (!staffTagFilters.every(tag => tokens.includes(tag))) return false;
    }
    if (platformTagFilters.length > 0) {
      const tokens = splitWatchFieldTokens_(item.platform);
      if (!platformTagFilters.every(tag => tokens.includes(tag))) return false;
    }
    if (q) {
      const hay = `${item.title} ${item.cast} ${item.staff} ${item.platform} ${item.memo} ${item.summary}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  sortWatchEntries_(filtered, sort);

  const filteredCount = filtered.length;
  let entries = limit > 0 ? filtered.slice(offset, offset + limit) : filtered;
  const hasMore = limit > 0 && (offset + limit < filteredCount);

  if (includeInProgress && offset === 0 && limit > 0) {
    const rowSet = {};
    entries.forEach(e => { rowSet[e.row] = true; });
    all.forEach(item => {
      if (item.status === '進行中' && !rowSet[item.row]) {
        entries.push(item);
        rowSet[item.row] = true;
      }
    });
  }

  const yearCounts = buildYearCounts_(all, 'watchDate');
  const out = { ok: true, count: entries.length, totalCount, filteredCount, hasMore, yearCounts, entries };
  if (includeMeta) {
    out.castTags = castTags;
    out.staffTags = staffTags;
    out.platformTags = platformTags;
    out.platforms = platforms;
  }
  return out;
}


function consumeBalancedUrlGas_(str, startIdx, isMarkdown, isAngle) {
  let i = startIdx;
  let depth = 0;
  const len = str.length;
  while (i < len) {
    const ch = str[i];
    if (isAngle) {
      if (ch === '>' || /\s/.test(ch)) break;
      i++;
      continue;
    }
    if (/\s/.test(ch)) break;
    if (!isMarkdown && /[<>"'「」『』【】（）、。]/.test(ch)) break;
    if (ch === '(') {
      depth++;
      i++;
      continue;
    }
    if (ch === ')') {
      if (depth > 0) {
        depth--;
        i++;
        continue;
      }
      break;
    }
    i++;
  }
  let url = str.slice(startIdx, i);
  let trail = '';
  if (!isMarkdown && !isAngle) {
    while (url.length > 0 && /[.,;:!?、。・）)」』】]$/.test(url)) {
      const last = url[url.length - 1];
      if (last === ')') {
        const opens = (url.match(/\(/g) || []).length;
        const closes = (url.match(/\)/g) || []).length;
        if (closes <= opens) break;
      }
      trail = last + trail;
      url = url.slice(0, -1);
    }
  }
  let closed = true;
  let nextIdx = i;
  if (isMarkdown) {
    if (isAngle) {
      if (str[i] === '>' && str[i + 1] === ')') {
        closed = true;
        nextIdx = i + 2;
      } else if (str[i] === ')') {
        closed = true;
        nextIdx = i + 1;
      } else {
        closed = false;
        nextIdx = i;
      }
    } else {
      closed = str[i] === ')';
      nextIdx = closed ? i + 1 : i;
    }
  } else if (isAngle) {
    closed = str[i] === '>';
    nextIdx = closed ? i + 1 : i;
  }
  return { url, nextIdx, trail, closed };
}

function parseRelatedUrls_(rawUrl) {
  const out = [];
  const seen = new Set();
  String(rawUrl || '')
    .split(/[\r\n,]+/)
    .map(s => s.trim().replace(/\\_/g, '_'))
    .filter(s => /^https?:\/\//i.test(s))
    .forEach(u => {
      if (!seen.has(u)) {
        seen.add(u);
        out.push(u);
      }
    });
  return out;
}

/**
 * 鑑賞記録のメモ本文から URL（Markdownリンク・<URL>・\[text\](URL)・裸URL）を抽出して
 * relatedUrl へ重複排除マージし、メモ本文からは日本語を壊さずに URL を除去する（3-54）。
 */
function extractUrlsFromWatchMemo_(rawMemo, existingRelatedUrl) {
  const existingUrls = parseRelatedUrls_(existingRelatedUrl);
  const mergedSet = new Set(existingUrls);
  const mergedUrls = existingUrls.slice();
  const extractedUrls = [];

  const addUrl = (u) => {
    const clean = String(u || '').replace(/\\_/g, '_').trim();
    if (!/^https?:\/\//i.test(clean)) return;
    extractedUrls.push(clean);
    if (!mergedSet.has(clean)) {
      mergedSet.add(clean);
      mergedUrls.push(clean);
    }
  };

  const src = String(rawMemo === null || rawMemo === undefined ? '' : rawMemo).replace(/\r\n?/g, '\n');
  const lines = src.split('\n');
  const outLines = [];
  let memoChanged = false;

  // Markdownリンク（\[...\]含む）、山括弧<URL>、裸URLの開始位置を検出
  const tokenRe = /\\?\[([^\]]*?)\\?\]\(\s*(<)?(https?:\/\/)|<(https?:\/\/)|https?:\/\//g;

  for (let li = 0; li < lines.length; li++) {
    const line = lines[li];
    tokenRe.lastIndex = 0;
    let rebuilt = '';
    let nonLinkText = '';
    let lastIdx = 0;
    let foundOnLine = false;
    let m;

    while ((m = tokenRe.exec(line)) !== null) {
      if (m.index < lastIdx) continue;
      const before = line.slice(lastIdx, m.index);
      rebuilt += before;
      nonLinkText += before;

      if (m[1] !== undefined) {
        // Markdownリンク: [label](URL) or [label](<URL>) or \[label\](URL)
        const label = m[1].replace(/\\([[\]_])/g, '$1').trim();
        const isAngle = Boolean(m[2]);
        const urlStart = m.index + m[0].length - m[3].length;
        const res = consumeBalancedUrlGas_(line, urlStart, true, isAngle);
        if (res.closed && res.url) {
          addUrl(res.url);
          foundOnLine = true;
          // 表示テキストがURLそのものでなければ文中保持用に残す
          const isLabelUrl = /^https?:\/\//i.test(label);
          if (label && !isLabelUrl) {
            rebuilt += label;
          }
          lastIdx = res.nextIdx;
          tokenRe.lastIndex = lastIdx;
        } else {
          rebuilt += m[0];
          nonLinkText += m[0];
          lastIdx = tokenRe.lastIndex;
        }
      } else if (m[4] !== undefined) {
        // 山括弧 <https://...>
        const urlStart = m.index + 1;
        const res = consumeBalancedUrlGas_(line, urlStart, false, true);
        if (res.closed && res.url) {
          addUrl(res.url);
          foundOnLine = true;
          lastIdx = res.nextIdx;
          tokenRe.lastIndex = lastIdx;
        } else {
          rebuilt += m[0];
          nonLinkText += m[0];
          lastIdx = tokenRe.lastIndex;
        }
      } else {
        // 裸URL
        const res = consumeBalancedUrlGas_(line, m.index, false, false);
        if (res.url) {
          addUrl(res.url);
          foundOnLine = true;
          rebuilt += res.trail;
          nonLinkText += res.trail;
          lastIdx = res.nextIdx;
          tokenRe.lastIndex = lastIdx;
        } else {
          rebuilt += m[0];
          nonLinkText += m[0];
          lastIdx = tokenRe.lastIndex;
        }
      }
    }

    if (!foundOnLine) {
      outLines.push(line);
      continue;
    }

    memoChanged = true;
    const tail = line.slice(lastIdx);
    rebuilt += tail;
    nonLinkText += tail;

    // 独立行のリンク（リンク/URL以外の実質テキストが無い行）は行ごと削除
    const residual = nonLinkText.replace(/^[\s　・\-*•:：]+|[\s　:：]+$/g, '');
    if (!residual) {
      continue;
    }
    const cleanedLine = rebuilt.replace(/[ \t]{2,}/g, ' ').replace(/[ \t]+$/g, '');
    outLines.push(cleanedLine);
  }

  const cleanedMemo = memoChanged
    ? outLines.join('\n').replace(/\n{3,}/g, '\n\n').trim()
    : src;
  const mergedRelatedUrl = mergedUrls.join('\n');
  const relatedChanged = mergedRelatedUrl !== String(existingRelatedUrl || '').trim();

  return {
    memo: cleanedMemo,
    relatedUrl: mergedRelatedUrl,
    extractedUrls,
    changed: memoChanged || relatedChanged,
  };
}

function addWatchEntry(payload) {
  const clientReqId = String((payload && payload.clientRequestId) || '').trim();
  if (clientReqId) {
    const receipt = getClientRequestReceipt_('watch_add', clientReqId);
    if (receipt) return Object.assign({}, receipt, { deduplicated: true });
  }
  const ss = SpreadsheetApp.openById(WATCH_SS_ID);
  const sheet = ss.getSheetByName(SHEET_NAME);
  const lastRow = sheet.getLastRow();
  const nextId = lastRow >= 2 ? Number(sheet.getRange(lastRow, COL.ID).getValue() || lastRow - 1) + 1 : 1;

  const title = sanitizeHtmlText_(payload.title || '');
  const sanitizedMemo = sanitizeHtmlText_(payload.memo || '');
  const urlMigrated = extractUrlsFromWatchMemo_(sanitizedMemo, payload.relatedUrl || '');
  const memo = urlMigrated.memo;
  const relatedUrl = urlMigrated.relatedUrl;
  const normPlat = normalizePlatforms_(String(payload.platform || ''), `${title} ${memo}`);
  const watchDate = payload.watchDate || Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy-MM-dd');

  const newRow = [
    nextId,
    false,
    title,
    payload.category || 'ドラマ',
    watchDate,
    payload.status || '進行中',
    payload.rating || '',
    normPlat,
    payload.releaseYear || '',
    sanitizeHtmlText_(payload.cast || ''),
    sanitizeHtmlText_(payload.staff || ''),
    sanitizeHtmlText_(payload.summary || ''),
    memo,
    relatedUrl,
    '',
  ];
  sheet.appendRow(newRow);
  const insertedRow = sheet.getLastRow();
  let updatedAtCol = 0;
  if (!payload.skipUpdatedAt) {
    updatedAtCol = ensureWatchUpdatedAtCol_(sheet);
    writeWatchUpdatedAtCell_(sheet, insertedRow, updatedAtCol, nowWatchJstTimestamp_());
  } else {
    const lc = Math.max(15, Number(sheet.getLastColumn() || 15));
    updatedAtCol = findWatchUpdatedAtCol_(sheet.getRange(1, 1, 1, lc).getValues()[0]);
  }

  if (payload.autoWiki) {
    enrichRow_(sheet, insertedRow);
  }
  const readWidth = Math.max(15, updatedAtCol);
  const r = sheet.getRange(insertedRow, 1, 1, readWidth).getValues()[0];
  const result = { ok: true, row: insertedRow, entry: formatWatchRow_(insertedRow, r, updatedAtCol) };
  if (clientReqId) {
    saveClientRequestReceipt_('watch_add', clientReqId, result);
  }
  return result;
}


function formatWatchRow_(row, r, updatedAtCol) {
  return {
    row,
    id: r[COL.ID - 1],
    title: String(r[COL.TITLE - 1] || ''),
    category: String(r[COL.CATEGORY - 1] || ''),
    watchDate: formatDateVal_(r[COL.WATCH_DATE - 1]),
    status: String(r[COL.STATUS - 1] || ''),
    rating: String(r[COL.RATING - 1] || ''),
    platform: String(r[COL.PLATFORM - 1] || ''),
    releaseYear: String(r[COL.RELEASE_YEAR - 1] || ''),
    cast: String(r[COL.CAST - 1] || ''),
    staff: String(r[COL.STAFF - 1] || ''),
    summary: String(r[COL.SUMMARY - 1] || ''),
    memo: String(r[COL.MEMO - 1] || ''),
    relatedUrl: String(r[COL.RELATED_URL - 1] || ''),
    notionUrl: String(r[COL.NOTION_URL - 1] || ''),
    updatedAt: updatedAtCol && updatedAtCol > 0 ? formatWatchUpdatedAtVal_(r[updatedAtCol - 1]) : '',
  };
}

function updateWatchCard(payload) {
  const isManualFieldEdit = payload.status !== undefined
    || payload.rating !== undefined
    || payload.memo !== undefined
    || payload.cast !== undefined
    || payload.staff !== undefined;
  const shouldStampUpdatedAt = !payload.skipUpdatedAt && (isManualFieldEdit || !payload.runWiki);

  const res = withSheetRetry_(() => {
    const sheet = getSheetByNameOrThrow_(WATCH_SS_ID, SHEET_NAME);
    const row = resolveRowByIdOrIndex_(sheet, COL.ID, payload.row, payload.id);
    if (row < 2) return { notFound: true };

    const lc = typeof sheet.getLastColumn === 'function' ? Math.max(15, Number(sheet.getLastColumn() || 15)) : 15;
    let existingUpdatedAtCol = findWatchUpdatedAtCol_(sheet.getRange(1, 1, 1, lc).getValues()[0]);
    if (!payload.skipUpdatedAt && payload.baseUpdatedAt !== undefined) {
      const readWidth = Math.max(15, existingUpdatedAtCol);
      const curRow = sheet.getRange(row, 1, 1, readWidth).getValues()[0];
      const currentUpdatedAt = existingUpdatedAtCol > 0 ? formatWatchUpdatedAtVal_(curRow[existingUpdatedAtCol - 1]) : '';
      if (hasUpdatedAtConflict_(payload.baseUpdatedAt, currentUpdatedAt, Boolean(payload.force))) {
        return { conflict: true, serverEntry: formatWatchRow_(row, curRow, existingUpdatedAtCol) };
      }
    }

    if (payload.status !== undefined) {
      sheet.getRange(row, COL.STATUS).setValue(payload.status);
    }
    if (payload.rating !== undefined) {
      sheet.getRange(row, COL.RATING).setValue(payload.rating);
    }
    if (payload.memo !== undefined) {
      const existingRelated = String(sheet.getRange(row, COL.RELATED_URL).getValue() || '');
      const urlMigrated = extractUrlsFromWatchMemo_(sanitizeHtmlText_(payload.memo), existingRelated);
      sheet.getRange(row, COL.MEMO).setValue(urlMigrated.memo);
      if (urlMigrated.extractedUrls.length > 0) {
        sheet.getRange(row, COL.RELATED_URL).setValue(urlMigrated.relatedUrl);
      }
    }
    if (payload.cast !== undefined) {
      sheet.getRange(row, COL.CAST).setValue(sanitizeHtmlText_(payload.cast));
    }
    if (payload.staff !== undefined) {
      sheet.getRange(row, COL.STAFF).setValue(sanitizeHtmlText_(payload.staff));
    }
    let updatedAtCol = 0;
    if (shouldStampUpdatedAt) {
      updatedAtCol = ensureWatchUpdatedAtCol_(sheet);
      writeWatchUpdatedAtCell_(sheet, row, updatedAtCol, nowWatchJstTimestamp_());
    } else if (typeof sheet.getLastColumn === 'function') {
      const lc = Math.max(15, Number(sheet.getLastColumn() || 15));
      updatedAtCol = findWatchUpdatedAtCol_(sheet.getRange(1, 1, 1, lc).getValues()[0]);
    }
    return { notFound: false, conflict: false, sheet, row, updatedAtCol };
  }, { label: 'updateWatchCard' });
  if (res.notFound) return { ok: false, error: 'Watch entry not found' };
  if (res.conflict) return { ok: false, conflict: true, serverEntry: res.serverEntry };

  if (payload.runWiki) {
    enrichRow_(res.sheet, res.row);
  }
  const readWidth = Math.max(15, res.updatedAtCol || 0);
  const r = withSheetRetry_(() => res.sheet.getRange(res.row, 1, 1, readWidth).getValues()[0], { label: 'updateWatchCard_read' });
  return Object.assign({ ok: true }, formatWatchRow_(res.row, r, res.updatedAtCol));
}

function updateWatchFull(payload) {
  const res = withSheetRetry_(() => {
    const sheet = getSheetByNameOrThrow_(WATCH_SS_ID, SHEET_NAME);
    const row = resolveRowByIdOrIndex_(sheet, COL.ID, payload.row, payload.id);
    if (row < 2) return { notFound: true };

    const lc = typeof sheet.getLastColumn === 'function' ? Math.max(15, Number(sheet.getLastColumn() || 15)) : 15;
    const existingUpdatedAtCol = findWatchUpdatedAtCol_(sheet.getRange(1, 1, 1, lc).getValues()[0]);
    const readWidth = Math.max(15, existingUpdatedAtCol);
    const cur = sheet.getRange(row, 1, 1, readWidth).getValues()[0];
    if (!payload.skipUpdatedAt && payload.baseUpdatedAt !== undefined) {
      const currentUpdatedAt = existingUpdatedAtCol > 0 ? formatWatchUpdatedAtVal_(cur[existingUpdatedAtCol - 1]) : '';
      if (hasUpdatedAtConflict_(payload.baseUpdatedAt, currentUpdatedAt, Boolean(payload.force))) {
        return { conflict: true, serverEntry: formatWatchRow_(row, cur, existingUpdatedAtCol) };
      }
    }
    const title = payload.title !== undefined ? sanitizeHtmlText_(payload.title) : String(cur[COL.TITLE - 1] || '');
    const baseRelatedUrl = payload.relatedUrl !== undefined ? String(payload.relatedUrl || '') : String(cur[COL.RELATED_URL - 1] || '');
    let memo = String(cur[COL.MEMO - 1] || '');
    let relatedUrl = baseRelatedUrl;
    let shouldWriteRelatedUrl = payload.relatedUrl !== undefined;
    if (payload.memo !== undefined) {
      const urlMigrated = extractUrlsFromWatchMemo_(sanitizeHtmlText_(payload.memo), baseRelatedUrl);
      memo = urlMigrated.memo;
      if (urlMigrated.extractedUrls.length > 0 || payload.relatedUrl !== undefined) {
        relatedUrl = urlMigrated.relatedUrl;
        shouldWriteRelatedUrl = true;
      }
    }
    const rawPlat = payload.platform !== undefined ? String(payload.platform) : String(cur[COL.PLATFORM - 1] || '');
    const normPlat = normalizePlatforms_(rawPlat, `${title} ${memo}`);
    const status = payload.status !== undefined ? String(payload.status) : String(cur[COL.STATUS - 1] || '');
    const watchDate = payload.watchDate !== undefined ? String(payload.watchDate || '') : formatDateVal_(cur[COL.WATCH_DATE - 1]);

    sheet.getRange(row, COL.TITLE).setValue(title);
    if (payload.category !== undefined) sheet.getRange(row, COL.CATEGORY).setValue(payload.category);
    sheet.getRange(row, COL.WATCH_DATE).setValue(watchDate);
    sheet.getRange(row, COL.STATUS).setValue(status);
    if (payload.rating !== undefined) sheet.getRange(row, COL.RATING).setValue(payload.rating);
    sheet.getRange(row, COL.PLATFORM).setValue(normPlat);
    if (payload.releaseYear !== undefined) sheet.getRange(row, COL.RELEASE_YEAR).setValue(payload.releaseYear);
    if (payload.cast !== undefined) sheet.getRange(row, COL.CAST).setValue(sanitizeHtmlText_(payload.cast));
    if (payload.staff !== undefined) sheet.getRange(row, COL.STAFF).setValue(sanitizeHtmlText_(payload.staff));
    if (payload.summary !== undefined) sheet.getRange(row, COL.SUMMARY).setValue(sanitizeHtmlText_(payload.summary));
    if (payload.memo !== undefined) sheet.getRange(row, COL.MEMO).setValue(memo);
    if (shouldWriteRelatedUrl) sheet.getRange(row, COL.RELATED_URL).setValue(relatedUrl);
    let updatedAtCol = 0;
    if (!payload.skipUpdatedAt) {
      updatedAtCol = ensureWatchUpdatedAtCol_(sheet);
      writeWatchUpdatedAtCell_(sheet, row, updatedAtCol, nowWatchJstTimestamp_());
    } else if (typeof sheet.getLastColumn === 'function') {
      const lc = Math.max(15, Number(sheet.getLastColumn() || 15));
      updatedAtCol = findWatchUpdatedAtCol_(sheet.getRange(1, 1, 1, lc).getValues()[0]);
    }
    return { notFound: false, conflict: false, sheet, row, updatedAtCol };
  }, { label: 'updateWatchFull' });
  if (res.notFound) return { ok: false, error: 'Watch entry not found' };
  if (res.conflict) return { ok: false, conflict: true, serverEntry: res.serverEntry };

  if (payload.runWiki) {
    enrichRow_(res.sheet, res.row);
  }
  const readWidth = Math.max(15, res.updatedAtCol || 0);
  const r = withSheetRetry_(() => res.sheet.getRange(res.row, 1, 1, readWidth).getValues()[0], { label: 'updateWatchFull_read' });
  return { ok: true, entry: formatWatchRow_(res.row, r, res.updatedAtCol) };
}

function deleteWatchEntry(payload) {
  const ss = SpreadsheetApp.openById(WATCH_SS_ID);
  const sheet = ss.getSheetByName(SHEET_NAME);
  const row = resolveRowByIdOrIndex_(sheet, COL.ID, payload.row, payload.id);
  if (row < 2) return { ok: false, error: 'Watch entry not found' };
  sheet.deleteRow(row);
  return { ok: true, deletedRow: row };
}

function batchUpdateWatchMemos(payload) {
  const values = payload.values || [];
  if (values.length === 0) return { ok: false, error: 'Empty values' };
  const ss = SpreadsheetApp.openById(WATCH_SS_ID);
  const sheet = ss.getSheetByName(SHEET_NAME);
  const range = sheet.getRange(2, COL.MEMO, values.length, 1);
  range.setValues(values.map(v => [String(v === null || v === undefined ? '' : v)]));
  return { ok: true, updatedRows: values.length };
}

/**
 * 3-58 対策C Step 1: 鑑賞記録レコードのヒント情報を用いて Wikipedia 候補を検索しプレビュー用に返却する。
 * DB への書き込みは一切行わない。
 */
/**
 * 3-59 要件2: 鑑賞記録DBから既登録のスタッフ・出演者名辞書を読取専用で構築する
 */
function buildWatchPersonDict_(sheet) {
  const staffSet = new Set();
  const castSet = new Set();
  try {
    if (!sheet) return { staff: [], cast: [] };
    const lastRow = sheet.getLastRow();
    if (lastRow < 2) return { staff: [], cast: [] };
    const vals = sheet.getRange(2, COL.CAST, lastRow - 1, 2).getValues(); // J:出演者, K:スタッフ
    for (const r of vals) {
      const castStr = String(r[0] || '');
      const staffStr = String(r[1] || '');
      if (staffStr) {
        staffStr.split(/[,、\n]+/).forEach(s => {
          const t = s.trim();
          if (t && isValidPersonDictToken_(t)) staffSet.add(t);
        });
      }
      if (castStr) {
        castStr.split(/[,、\n]+/).forEach(s => {
          const t = s.trim();
          if (t && isValidPersonDictToken_(t)) castSet.add(t);
        });
      }
    }
  } catch (_) {}
  return { staff: Array.from(staffSet), cast: Array.from(castSet) };
}

function searchWatchWikiCandidates(payload) {
  const p = payload || {};
  let title = String(p.title || '').trim();
  let category = String(p.category || '').trim();
  let staff = String(p.staff || '').trim();
  let cast = String(p.cast || '').trim();
  let memo = String(p.memo || '').trim();
  let relatedUrl = String(p.relatedUrl || '').trim();
  let watchDate = String(p.watchDate || '').trim();
  let releaseYear = String(p.releaseYear || '').trim();
  const extraHint = String(p.extraHint || '').trim();
  let personDict = p.personDict || null;

  let cachedSheet = null;
  if (p.row || p.id !== undefined) {
    const res = withSheetRetry_(() => {
      const sheet = getSheetByNameOrThrow_(WATCH_SS_ID, SHEET_NAME);
      cachedSheet = sheet;
      const row = resolveRowByIdOrIndex_(sheet, COL.ID, p.row, p.id);
      if (row < 2) return null;
      return sheet.getRange(row, 1, 1, 15).getValues()[0];
    }, { label: 'searchWatchWikiCandidates_read' });
    if (res) {
      if (!title) title = String(res[COL.TITLE - 1] || '').trim();
      if (!category) category = String(res[COL.CATEGORY - 1] || '').trim();
      if (!staff) staff = String(res[COL.STAFF - 1] || '').trim();
      if (!cast) cast = String(res[COL.CAST - 1] || '').trim();
      if (!memo) memo = String(res[COL.MEMO - 1] || '').trim();
      if (!relatedUrl) relatedUrl = String(res[COL.RELATED_URL - 1] || '').trim();
      if (!watchDate) watchDate = formatDateVal_(res[COL.WATCH_DATE - 1]);
      if (!releaseYear) releaseYear = String(res[COL.RELEASE_YEAR - 1] || '').trim();
    }
  }

  if (!title) {
    return { ok: false, error: '作品タイトルが空です', candidates: [] };
  }

  // メモがあり辞書未指定の場合はDB既登録の人名辞書を読取専用で取得
  if (memo && !personDict) {
    try {
      const sheet = cachedSheet || getSheetByNameOrThrow_(WATCH_SS_ID, SHEET_NAME);
      personDict = buildWatchPersonDict_(sheet);
    } catch (_) {
      personDict = { staff: [], cast: [] };
    }
  }

  const queryTitle = cleanWorkTitle_(title);
  const candidates = searchWikipediaCandidates_(title, category, {
    rawTitle: title,
    staff,
    cast,
    memo,
    relatedUrl,
    watchDate,
    releaseYear,
    extraHint,
    personDict,
  });

  return {
    ok: true,
    queryTitle,
    extraHint,
    count: candidates.length,
    candidates,
  };
}

/**
 * 3-58 対策C Step 2: ユーザーがプレビューから選択確定した Wikipedia 候補を DB へ反映する。
 * 絶対ルール2厳守: 感想・メモ / ステータス / 鑑賞日 / 評価 / 既存関連URL / Notion元URL は絶対に上書き・消去しない。
 * Muse補足3準拠: 採用した Wikipedia 記事URLは既存関連URLへ重複排除・改行区切りでマージ保存する。
 */
function applyWatchWikiCandidate(payload) {
  const p = payload || {};
  const cand = p.candidate || {};
  const mode = String(p.mode || 'fill_empty').trim();
  const overwriteSummaryYear = mode === 'overwrite_summary_year';

  const res = withSheetRetry_(() => {
    const sheet = getSheetByNameOrThrow_(WATCH_SS_ID, SHEET_NAME);
    const row = resolveRowByIdOrIndex_(sheet, COL.ID, p.row, p.id);
    if (row < 2) return { notFound: true };

    const cur = sheet.getRange(row, 1, 1, 15).getValues()[0];
    const rawTitle = String(cur[COL.TITLE - 1] || '').trim();
    const curMemo = String(cur[COL.MEMO - 1] || '');
    const curSummary = String(cur[COL.SUMMARY - 1] || '').trim();
    const curYear = String(cur[COL.RELEASE_YEAR - 1] || '').trim();
    const watchDate = formatDateVal_(cur[COL.WATCH_DATE - 1]);
    const watchYear = parseWatchYear_(watchDate);

    // 1. 公開年・放送年（鑑賞年を超える場合は不採用）
    const candYear = Number(cand.year || 0);
    const isValidCandYear = candYear >= 1900 && candYear <= 2100 && (!watchYear || candYear <= watchYear);
    if (isValidCandYear && (overwriteSummaryYear || !curYear)) {
      sheet.getRange(row, COL.RELEASE_YEAR).setValue(candYear);
    }

    // 2. プラットフォーム（既存保持＋マージ）
    const candPlatforms = Array.isArray(cand.platforms)
      ? cand.platforms
      : String(cand.platform || '').split(/[,、]/).map(s => s.trim()).filter(Boolean);
    if (candPlatforms.length > 0) {
      const curPlat = String(cur[COL.PLATFORM - 1] || '');
      const merged = [curPlat, ...candPlatforms].filter(Boolean).join(', ');
      sheet.getRange(row, COL.PLATFORM).setValue(normalizePlatforms_(merged, `${rawTitle} ${curMemo}`));
    }

    // 3. 出演者（既存保持＋重複排除マージ）
    const candCast = Array.isArray(cand.cast)
      ? cand.cast
      : String(cand.cast || '').split(/[,、]/).map(s => s.trim()).filter(Boolean);
    if (candCast.length > 0) {
      const curCast = String(cur[COL.CAST - 1] || '').split(/[,、]/).map(s => s.trim()).filter(Boolean);
      const mergedCast = curCast.slice();
      candCast.forEach(c => { if (c && !mergedCast.includes(c)) mergedCast.push(c); });
      sheet.getRange(row, COL.CAST).setValue(mergedCast.slice(0, MAX_CAST).join(', '));
    }

    // 4. 監督・スタッフ（既存保持＋重複排除マージ）
    const candStaff = Array.isArray(cand.staff)
      ? cand.staff
      : String(cand.staff || '').split(/[,、]/).map(s => s.trim()).filter(Boolean);
    if (candStaff.length > 0) {
      const curStaff = String(cur[COL.STAFF - 1] || '').split(/[,、]/).map(s => s.trim()).filter(Boolean);
      const mergedStaff = curStaff.slice();
      candStaff.forEach(s => { if (s && !mergedStaff.includes(s)) mergedStaff.push(s); });
      sheet.getRange(row, COL.STAFF).setValue(mergedStaff.join(', '));
    }

    // 5. 作品概要（空欄のみ or 上書き再補完）
    const candSummary = sanitizeHtmlText_(cand.summary || '');
    if (candSummary && (overwriteSummaryYear || !curSummary || curSummary.startsWith('⚠️ Wikipedia記事が見つかりませんでした'))) {
      sheet.getRange(row, COL.SUMMARY).setValue(candSummary);
    }

    // 6. 採用Wikipedia記事URLを既存関連URLへ重複排除・改行区切りでマージ（Muse補足3）
    const candUrl = String(cand.url || '').trim();
    if (candUrl && /^https?:\/\//i.test(candUrl)) {
      const existingUrls = parseRelatedUrls_(cur[COL.RELATED_URL - 1] || '');
      if (!existingUrls.includes(candUrl)) {
        existingUrls.push(candUrl);
      }
      sheet.getRange(row, COL.RELATED_URL).setValue(existingUrls.join('\n'));
    }

    return { notFound: false, sheet, row, appliedUrl: candUrl };
  }, { label: 'applyWatchWikiCandidate' });

  if (res.notFound) return { ok: false, error: 'Watch entry not found' };
  const r = withSheetRetry_(() => res.sheet.getRange(res.row, 1, 1, 15).getValues()[0], { label: 'applyWatchWikiCandidate_read' });
  return {
    ok: true,
    mode,
    appliedUrl: res.appliedUrl,
    entry: formatWatchRow_(res.row, r),
  };
}

