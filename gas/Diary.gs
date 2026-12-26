function queryDiaryEntries_(params) {
  const all = getDiaryEntries(0);
  const totalCount = all.length;
  const q = String(params.q || '').trim().toLowerCase();
  const ym = String(params.ym || '').trim();
  const sort = String(params.sort || 'desc').trim();
  const months = Number(params.months || 0);
  const limit = Number(params.limit || 0);
  const offset = Math.max(0, Number(params.offset || 0));
  const includeMeta = String(params.includeMeta || '') === '1';

  let locationHistory;
  if (includeMeta) {
    const locMap = {};
    const sortedForHist = [...all].sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
    sortedForHist.forEach(d => {
      const locs = Array.isArray(d.locations) && d.locations.length > 0
        ? d.locations
        : String(d.location || '').split('\n').map(s => s.trim()).filter(Boolean).map(name => ({ name, lat: null, lng: null }));
      locs.forEach(l => {
        const name = String((l && l.name) || '').trim();
        if (!name) return;
        const lat = (l.lat !== null && l.lat !== undefined && !isNaN(Number(l.lat))) ? Number(l.lat) : null;
        const lng = (l.lng !== null && l.lng !== undefined && !isNaN(Number(l.lng))) ? Number(l.lng) : null;
        if (!locMap[name]) {
          locMap[name] = { name, lat, lng, date: d.date || '' };
        } else if (lat !== null && lng !== null && locMap[name].lat === null) {
          locMap[name].lat = lat;
          locMap[name].lng = lng;
        }
      });
    });
    locationHistory = Object.values(locMap).slice(0, 200);
  }

  let cutoffDate = '';
  if (!q && !ym && sort !== 'asc' && months > 0) {
    const now = new Date();
    now.setMonth(now.getMonth() - months);
    cutoffDate = Utilities.formatDate(now, 'Asia/Tokyo', 'yyyy-MM-dd');
  }

  let filtered = all.filter(d => {
    if (ym && !String(d.date || '').startsWith(ym)) return false;
    if (cutoffDate && String(d.date || '') < cutoffDate) return false;
    if (q) {
      const hay = `${d.title || ''} ${d.body || ''} ${d.location || ''} ${d.mealType || ''} ${d.nutritionAdvice || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  if (sort === 'asc') {
    filtered.sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')) || (Number(a.row || 0) - Number(b.row || 0)));
  } else {
    filtered.sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')) || (Number(b.row || 0) - Number(a.row || 0)));
  }

  const filteredCount = filtered.length;
  const entries = limit > 0 ? filtered.slice(offset, offset + limit) : filtered;
  const derivedMap = buildDailyDerivedNutritionMap_();
  entries.forEach(d => {
    d.derivedNutrition = derivedMap[d.date] || null;
  });
  const hasMore = limit > 0 && (offset + limit < filteredCount);
  const locationPresets = getLocationPresets();
  const yearCounts = buildYearCounts_(all, 'date');

  const out = { ok: true, count: entries.length, totalCount, filteredCount, hasMore, locationPresets, yearCounts, entries };
  if (includeMeta) {
    out.locationHistory = locationHistory;
  }
  return out;
}


const DIARY_UPDATED_AT_HEADER_ = '更新日時';
const DIARY_IMAGE_TIMESTAMPS_HEADER_ = '画像撮影日時JSON';
const DIARY_SLEEP_WORKOUT_HEADER_ = '睡眠運動JSON';
const DIARY_NUTRITION_HEADERS = [
  '食事区分',
  '推定カロリー(kcal)',
  '栄養バランス(PFC・所見)',
  '位置情報JSON',
  DIARY_UPDATED_AT_HEADER_,
  DIARY_IMAGE_TIMESTAMPS_HEADER_,
  DIARY_SLEEP_WORKOUT_HEADER_,
];

function ensureDiarySleepWorkoutCol_(sheet) {
  const lastCol = Math.max(13, Number(sheet.getLastColumn() || 13));
  const headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(h => String(h || '').trim());
  const idx = headers.indexOf(DIARY_SLEEP_WORKOUT_HEADER_);
  if (idx >= 0) return idx + 1;
  const newCol = lastCol + 1;
  sheet.getRange(1, newCol).setValue(DIARY_SLEEP_WORKOUT_HEADER_);
  return newCol;
}

function normalizeSleepWorkoutPayload_(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  let obj = raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    try {
      obj = JSON.parse(trimmed);
    } catch (_) {
      return null;
    }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;

  const out = {};
  if (obj.steps !== null && obj.steps !== undefined && obj.steps !== '') {
    const stepsRaw = Number(obj.steps);
    if (isFinite(stepsRaw) && stepsRaw >= 0) {
      out.steps = Math.round(stepsRaw);
    }
  }
  if (obj.sleep && typeof obj.sleep === 'object') {
    const minRaw = Number(obj.sleep.minutes);
    const deepRaw = Number(obj.sleep.deepMinutes || 0);
    const startNorm = normalizeLocationTime_(obj.sleep.start);
    const endNorm = normalizeLocationTime_(obj.sleep.end);
    const hasDuration = isFinite(minRaw) && minRaw >= 0 && (minRaw > 0 || (isFinite(deepRaw) && deepRaw > 0));
    if (hasDuration || startNorm || endNorm) {
      const sleepObj = {
        minutes: isFinite(minRaw) && minRaw >= 0 ? Math.round(minRaw) : 0,
        deepMinutes: isFinite(deepRaw) && deepRaw > 0 ? Math.round(deepRaw) : 0,
      };
      if (startNorm) sleepObj.start = startNorm;
      if (endNorm) sleepObj.end = endNorm;
      if (obj.sleep.score !== null && obj.sleep.score !== undefined && obj.sleep.score !== '' && isFinite(Number(obj.sleep.score))) {
        sleepObj.score = Number(obj.sleep.score);
      }
      out.sleep = sleepObj;
    }
  }

  if (Array.isArray(obj.workouts)) {
    const workouts = [];
    obj.workouts.forEach(w => {
      if (!w || typeof w !== 'object') return;
      const type = String(w.type || '').trim();
      const mins = Number(w.minutes);
      const dist = Number(w.distanceKm);
      if (!type) return;
      const validMin = isFinite(mins) && mins > 0 ? Math.round(mins) : 0;
      const validDist = isFinite(dist) && dist > 0 ? Math.round(dist * 100) / 100 : 0;
      if (validMin <= 0 && validDist <= 0) return;
      const item = { type, minutes: validMin };
      if (validDist > 0) item.distanceKm = validDist;
      workouts.push(item);
    });
    if (workouts.length > 0) out.workouts = workouts;
  }

  return (out.steps !== undefined || out.sleep || out.workouts) ? out : null;
}

function serializeSleepWorkoutForSheet_(raw) {
  const norm = normalizeSleepWorkoutPayload_(raw);
  return norm ? JSON.stringify(norm) : '';
}

function formatDiaryDurationJa_(minutes) {
  const m = Math.max(0, Math.round(Number(minutes) || 0));
  const h = Math.floor(m / 60);
  const rem = m % 60;
  if (h > 0 && rem > 0) return `${h}時間${rem}分`;
  if (h > 0) return `${h}時間`;
  return `${rem}分`;
}

function formatSleepWorkoutLines_(sw) {
  const norm = normalizeSleepWorkoutPayload_(sw);
  if (!norm) return [];
  const lines = [];
  if (norm.sleep) {
    const deep = norm.sleep.deepMinutes > 0 ? `（深い睡眠${formatDiaryDurationJa_(norm.sleep.deepMinutes)}）` : '';
    lines.push(`睡眠：${formatDiaryDurationJa_(norm.sleep.minutes)}${deep}`);
  }
  if (Array.isArray(norm.workouts)) {
    norm.workouts.forEach(w => {
      const dist = (w.distanceKm && Number(w.distanceKm) > 0) ? `（${Number(w.distanceKm)}km）` : '';
      lines.push(`運動：${w.type} ${formatDiaryDurationJa_(w.minutes)}${dist}`);
    });
  }
  return lines;
}

function ensureDiaryUpdatedAtCol_(sheet) {
  const lastCol = Math.max(13, Number(sheet.getLastColumn() || 13));
  const headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(h => String(h || '').trim());
  const idx = headers.indexOf(DIARY_UPDATED_AT_HEADER_);
  if (idx >= 0) return idx + 1;
  const newCol = lastCol + 1;
  sheet.getRange(1, newCol).setValue(DIARY_UPDATED_AT_HEADER_);
  return newCol;
}

function ensureDiaryImageTimestampsCol_(sheet) {
  const lastCol = Math.max(13, Number(sheet.getLastColumn() || 13));
  const headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(h => String(h || '').trim());
  const idx = headers.indexOf(DIARY_IMAGE_TIMESTAMPS_HEADER_);
  if (idx >= 0) return idx + 1;
  const newCol = lastCol + 1;
  sheet.getRange(1, newCol).setValue(DIARY_IMAGE_TIMESTAMPS_HEADER_);
  return newCol;
}

function formatEpochMsToJstDateTime_(ms) {
  const n = Number(ms);
  if (!isFinite(n) || n <= 0) return null;
  const jst = new Date(n + 9 * 3600 * 1000);
  if (isNaN(jst.getTime())) return null;
  const yyyy = jst.getUTCFullYear();
  if (yyyy < 1900 || yyyy > 2100) return null;
  const mo = String(jst.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(jst.getUTCDate()).padStart(2, '0');
  const hh = String(jst.getUTCHours()).padStart(2, '0');
  const mi = String(jst.getUTCMinutes()).padStart(2, '0');
  const ss = String(jst.getUTCSeconds()).padStart(2, '0');
  return `${yyyy}-${mo}-${dd} ${hh}:${mi}:${ss}`;
}

function normalizePhotoTimestampForStorage_(rawTs) {
  if (rawTs === null || rawTs === undefined || rawTs === '' || rawTs === false) return null;
  if (rawTs instanceof Date) {
    return formatEpochMsToJstDateTime_(rawTs.getTime());
  }
  if (typeof rawTs === 'number') {
    if (!isFinite(rawTs) || rawTs <= 0) return null;
    const ms = rawTs < 1e11 ? rawTs * 1000 : rawTs;
    return formatEpochMsToJstDateTime_(ms);
  }
  const s = String(rawTs).trim();
  if (!s || s === '0') return null;
  if (/^\d{10,15}$/.test(s)) {
    const num = Number(s);
    if (!isFinite(num) || num <= 0) return null;
    const ms = s.length === 10 ? num * 1000 : num;
    return formatEpochMsToJstDateTime_(ms);
  }
  // JST / EXIF ローカル日時形式 ("YYYY-MM-DD HH:MM:SS" / "YYYY:MM:DD HH:MM:SS" / "YYYY-MM-DD HH:MM")
  const plainMatch = s.match(/^(\d{4})[-:/](\d{2})[-:/](\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (plainMatch) {
    const yyyy = Number(plainMatch[1]);
    const mo = Number(plainMatch[2]);
    const dd = Number(plainMatch[3]);
    const hh = Number(plainMatch[4]);
    const mi = Number(plainMatch[5]);
    const ss = Number(plainMatch[6] || 0);
    if (yyyy < 1900 || yyyy > 2100 || mo < 1 || mo > 12 || dd < 1 || dd > 31) return null;
    if (hh > 23 || mi > 59 || ss > 59) return null;
    const cal = new Date(Date.UTC(yyyy, mo - 1, dd));
    if (cal.getUTCFullYear() !== yyyy || cal.getUTCMonth() !== mo - 1 || cal.getUTCDate() !== dd) return null;
    return `${String(yyyy).padStart(4, '0')}-${String(mo).padStart(2, '0')}-${String(dd).padStart(2, '0')} ${String(hh).padStart(2, '0')}:${String(mi).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
  }
  // タイムゾーン付き ISO 8601 等
  const parsedMs = Date.parse(s);
  if (isFinite(parsedMs) && parsedMs > 0) {
    return formatEpochMsToJstDateTime_(parsedMs);
  }
  return null;
}

function photoTimestampSortMs_(rawTs) {
  const norm = normalizePhotoTimestampForStorage_(rawTs);
  if (!norm) return 0;
  const m = norm.match(/^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/);
  if (!m) return 0;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6])) - 9 * 3600 * 1000;
}

function parseDiaryImageTimestampsRaw_(rawCell) {
  const raw = String(rawCell === null || rawCell === undefined ? '' : rawCell).trim();
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.map(v => normalizePhotoTimestampForStorage_(v));
    }
  } catch (e) { /* ignore malformed json */ }
  return null;
}

function alignImageTimestamps_(rawCellOrArr, targetCount) {
  const n = Math.max(0, Number(targetCount || 0));
  if (n === 0) return [];
  const src = Array.isArray(rawCellOrArr)
    ? rawCellOrArr.map(v => normalizePhotoTimestampForStorage_(v))
    : (parseDiaryImageTimestampsRaw_(rawCellOrArr) || []);
  const out = [];
  for (let i = 0; i < n; i++) {
    out.push(i < src.length ? (src[i] || null) : null);
  }
  return out;
}

function parseDiaryImageTimestampsForApi_(rawCell, imageCount) {
  const n = Math.max(0, Number(imageCount || 0));
  if (n === 0) return [];
  const parsed = parseDiaryImageTimestampsRaw_(rawCell);
  if (!parsed) return [];
  return alignImageTimestamps_(parsed, n);
}

function serializeImageTimestampsForSheet_(tsArr, photoCount) {
  const n = Math.max(0, Number(photoCount || 0));
  if (n === 0) return '';
  return JSON.stringify(alignImageTimestamps_(tsArr, n));
}

function formatDiaryUpdatedAtVal_(val) {
  if (val === null || val === undefined || val === '') return '';
  if (val instanceof Date) {
    return Utilities.formatDate(val, 'Asia/Tokyo', 'yyyy-MM-dd HH:mm:ss');
  }
  return String(val).trim();
}

function nowDiaryJstTimestamp_() {
  return Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy-MM-dd HH:mm:ss');
}

function getDiaryNutritionCols_(sheet, createIfMissing) {
  const lastCol = Math.max(13, sheet.getLastColumn());
  const headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(h => String(h || '').trim());
  const map = {};
  let nextCol = lastCol + 1;
  DIARY_NUTRITION_HEADERS.forEach(name => {
    const idx = headers.indexOf(name);
    if (idx >= 0) {
      map[name] = idx + 1;
    } else if (createIfMissing) {
      sheet.getRange(1, nextCol).setValue(name);
      map[name] = nextCol;
      nextCol++;
    } else {
      map[name] = 0;
    }
  });
  return {
    mealTypeCol: map['食事区分'],
    caloriesCol: map['推定カロリー(kcal)'],
    nutritionCol: map['栄養バランス(PFC・所見)'],
    locJsonCol: map['位置情報JSON'],
    updatedAtCol: map[DIARY_UPDATED_AT_HEADER_],
    imageTimestampsCol: map[DIARY_IMAGE_TIMESTAMPS_HEADER_],
    sleepWorkoutCol: map[DIARY_SLEEP_WORKOUT_HEADER_],
    totalCols: Math.max(lastCol, nextCol - 1),
  };
}

function isFiniteCoord_(v) {
  return v !== '' && v !== null && v !== undefined && !isNaN(Number(v)) && isFinite(Number(v));
}

function normalizeLocationTime_(raw) {
  const s = String(raw === null || raw === undefined ? '' : raw).trim();
  const m = s.match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return '';
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return '';
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

function normalizeLocationsPayload_(locText, locationsArr) {
  if (Array.isArray(locationsArr) && locationsArr.length > 0) {
    return locationsArr.map(x => {
      if (typeof x === 'string') return { name: x.trim(), lat: null, lng: null };
      const name = String((x && x.name) || '').trim();
      const lat = x && isFiniteCoord_(x.lat) ? Number(x.lat) : null;
      const lng = x && isFiniteCoord_(x.lng) ? Number(x.lng) : null;
      const time = normalizeLocationTime_(x && x.time);
      const out = { name, lat, lng };
      if (time) out.time = time;
      if (x && x.source) out.source = String(x.source);
      if (x && x.checkinId) out.checkinId = String(x.checkinId);
      if (x && x.timestamp) out.timestamp = String(x.timestamp);
      if (x && x.receivedAt) out.receivedAt = String(x.receivedAt);
      return out;
    }).filter(x => x.name);
  }
  return String(locText || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean).map(name => ({ name, lat: null, lng: null }));
}

function parseDiaryLocations_(locText, locJsonRaw) {
  const raw = String(locJsonRaw || '').trim();
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return normalizeLocationsPayload_(locText, parsed);
      }
    } catch (e) { /* fallback to locText */ }
  }
  return normalizeLocationsPayload_(locText, null);
}

function parseNutritionStr_(raw) {
  const s = String(raw || '').trim();
  if (!s) return { protein: '', fat: '', carbs: '', advice: '' };
  const pm = s.match(/P\s*[:：]?\s*(\d+(?:\.\d+)?)\s*g?/i);
  const fm = s.match(/F\s*[:：]?\s*(\d+(?:\.\d+)?)\s*g?/i);
  const cm = s.match(/C\s*[:：]?\s*(\d+(?:\.\d+)?)\s*g?/i);
  const parts = s.split('|');
  const advice = parts.length > 1 ? parts.slice(1).join('|').trim() : (pm || fm || cm ? '' : s);
  return {
    protein: pm ? Number(pm[1]) : '',
    fat: fm ? Number(fm[1]) : '',
    carbs: cm ? Number(cm[1]) : '',
    advice,
  };
}

function formatNutritionStr_(p, f, c, advice) {
  const pfc = [];
  if (p !== '' && p !== undefined && p !== null && !isNaN(Number(p))) pfc.push(`P:${Math.round(Number(p))}g`);
  if (f !== '' && f !== undefined && f !== null && !isNaN(Number(f))) pfc.push(`F:${Math.round(Number(f))}g`);
  if (c !== '' && c !== undefined && c !== null && !isNaN(Number(c))) pfc.push(`C:${Math.round(Number(c))}g`);
  const adv = String(advice || '').trim();
  if (pfc.length > 0 && adv) return `${pfc.join(' ')} | ${adv}`;
  if (pfc.length > 0) return pfc.join(' ');
  return adv;
}

function formatDiaryRow_(row, r, cols, ssTimeZone) {
  const imageUrls = String(r[9] || '').split('\n').filter(Boolean);
  const imageIds = imageUrls.map(u => {
    const m = u.match(/\/d\/([^/]+)/);
    return m ? m[1] : '';
  }).filter(Boolean);
  const mealType = cols.mealTypeCol ? String(r[cols.mealTypeCol - 1] || '') : '';
  const rawCal = cols.caloriesCol ? r[cols.caloriesCol - 1] : '';
  const calories = rawCal !== '' && rawCal !== null && rawCal !== undefined && !isNaN(Number(rawCal)) ? Number(rawCal) : '';
  const nutritionRaw = cols.nutritionCol ? String(r[cols.nutritionCol - 1] || '') : '';
  const parsedNut = parseNutritionStr_(nutritionRaw);
  const locText = String(r[6] || '');
  const locJsonRaw = cols.locJsonCol ? r[cols.locJsonCol - 1] : '';
  const locations = parseDiaryLocations_(locText, locJsonRaw);
  const updatedAt = cols.updatedAtCol ? formatDiaryUpdatedAtVal_(r[cols.updatedAtCol - 1]) : '';
  const rawImgTs = cols.imageTimestampsCol ? r[cols.imageTimestampsCol - 1] : '';
  const imageTimestamps = parseDiaryImageTimestampsForApi_(rawImgTs, imageIds.length);
  const sleepWorkout = cols.sleepWorkoutCol
    ? normalizeSleepWorkoutPayload_(r[cols.sleepWorkoutCol - 1])
    : null;

  return {
    row,
    id: r[0],
    date: formatDateVal_(r[1]),
    weekday: String(r[2] || ''),
    time: formatTimeVal_(r[3], ssTimeZone),
    title: String(r[4] || ''),
    body: String(r[5] || ''),
    location: locText,
    locations,
    imageCount: Number(r[7] || 0),
    imageUrls,
    imageIds,
    imageTimestamps,
    mealType,
    calories,
    protein: parsedNut.protein,
    fat: parsedNut.fat,
    carbs: parsedNut.carbs,
    nutritionAdvice: parsedNut.advice,
    nutritionRaw,
    sleepWorkout,
    updatedAt,
  };
}

function getLocationPresets() {
  return withSheetRetry_(() => {
    const ss = SpreadsheetApp.openById(DIARY_SS_ID);
    const sheet = ss.getSheetByName(LOCATION_PRESET_SHEET_NAME);
    if (!sheet) return [];
    const lastRow = sheet.getLastRow();
    if (lastRow < 2) return [];
    const values = sheet.getRange(2, 1, lastRow - 1, Math.min(4, Math.max(4, sheet.getLastColumn()))).getValues();
    const out = [];
    for (let i = 0; i < values.length; i++) {
      const r = values[i];
      const name = String(r[0] || '').trim();
      if (!name) continue;
      const icon = String(r[1] || '📍').trim() || '📍';
      const lat = isFiniteCoord_(r[2]) ? Number(r[2]) : null;
      const lng = isFiniteCoord_(r[3]) ? Number(r[3]) : null;
      out.push({ name, icon, lat, lng });
    }
    return out;
  }, { label: 'getLocationPresets' });
}

function getDiaryEntries(limit) {
  return withSheetRetry_(() => {
    const sheet = getSheetByNameOrThrow_(DIARY_SS_ID, DIARY_SHEET_NAME);
    const ssTimeZone = getSpreadsheetTimeZoneSafe_(sheet);
    const lastRow = sheet.getLastRow();
    if (lastRow < 2) return [];

    const cols = getDiaryNutritionCols_(sheet, false);
    const startRow = limit && limit > 0 ? Math.max(2, lastRow - limit + 1) : 2;
    const numRows = lastRow - startRow + 1;
    const values = sheet.getRange(startRow, 1, numRows, cols.totalCols).getValues();
    // D列（時刻）は Date 型とシート/スクリプトのタイムゾーン差でズレるため getDisplayValues() で表示値を直接取得（3-56）
    const timeRange = sheet.getRange(startRow, 4, numRows, 1);
    const timeDisplays = typeof timeRange.getDisplayValues === 'function' ? timeRange.getDisplayValues() : null;
    const out = [];
    for (let i = values.length - 1; i >= 0; i--) {
      const r = values[i];
      if (timeDisplays && timeDisplays[i]) {
        r[3] = timeDisplays[i][0];
      }
      out.push(formatDiaryRow_(startRow + i, r, cols, ssTimeZone));
    }
    return out;
  }, { label: 'getDiaryEntries' });
}

function getImageDataUrl_(fileId, full) {
  if (!fileId) return { ok: false, error: 'Missing fileId' };
  try {
    const file = DriveApp.getFileById(fileId);
    let blob = full ? null : file.getThumbnail();
    if (!blob) blob = file.getBlob();
    const mime = blob.getContentType() || 'image/jpeg';
    const b64 = Utilities.base64Encode(blob.getBytes());
    return { ok: true, id: fileId, dataUrl: `data:${mime};base64,${b64}` };
  } catch (err) {
    return { ok: false, id: fileId, error: String(err) };
  }
}

function getWeekdayJa_(dateStr) {
  const weekdays = ['日', '月', '火', '水', '木', '金', '土'];
  const dt = new Date(dateStr + 'T00:00:00+09:00');
  return weekdays[dt.getDay()] || '';
}

function saveDiaryPhotos_(dateStr, photos) {
  const jpgNames = [];
  const driveUrls = [];
  const photoTimestamps = [];
  const failedPhotos = [];
  let firstFileId = '';
  if (!photos || photos.length === 0) return { jpgNames, driveUrls, photoTimestamps, firstFileId, failedPhotos };

  // ts（撮影日時/更新日時）が付与されている場合は新しい順（降順）にソート
  const sortedPhotos = [...photos].sort((a, b) => photoTimestampSortMs_(b && b.ts) - photoTimestampSortMs_(a && a.ts));

  const ym = dateStr.slice(0, 7);
  const ymFolder = getOrCreateSubfolder_(JOURNAL_IMAGES_FOLDER_ID, ym);
  sortedPhotos.forEach((p, idx) => {
    const rawName = String((p && p.name) || `photo_${idx + 1}.jpg`);
    try {
      if (!p || !p.base64) throw new Error('Empty base64');
      const safeName = rawName.replace(/\.[^.]+$/, '') + '.jpg';
      const fileName = `${dateStr}_${safeName}`;
      const bytes = Utilities.base64Decode(p.base64);
      const blob = Utilities.newBlob(bytes, 'image/jpeg', fileName);
      const file = ymFolder.createFile(blob);
      jpgNames.push(fileName);
      driveUrls.push(`https://drive.google.com/file/d/${file.getId()}/view`);
      photoTimestamps.push(normalizePhotoTimestampForStorage_(p.ts));
      if (!firstFileId) firstFileId = file.getId();
    } catch (err) {
      failedPhotos.push(rawName);
    }
  });
  return { jpgNames, driveUrls, photoTimestamps, firstFileId, failedPhotos };
}

function aggregateDailyDerivedNutrition_(dateStr, items) {
  if (!Array.isArray(items) || items.length === 0) return null;
  const orderMap = typeof MEAL_ORDER !== 'undefined' ? MEAL_ORDER : { '朝食': 1, '昼食': 2, '夕食': 3, '間食': 4 };
  const sorted = [...items].sort((a, b) =>
    (orderMap[a.mealType] || 9) - (orderMap[b.mealType] || 9) || Number(a.id || 0) - Number(b.id || 0)
  );
  const calories = Math.round(sorted.reduce((s, x) => s + Number(x.calories || 0), 0));
  const protein = Math.round(sorted.reduce((s, x) => s + Number(x.protein || 0), 0));
  const fat = Math.round(sorted.reduce((s, x) => s + Number(x.fat || 0), 0));
  const carbs = Math.round(sorted.reduce((s, x) => s + Number(x.carbs || 0), 0));
  const sugar = Math.round(sorted.reduce((s, x) => s + Number(x.sugar || 0), 0) * 10) / 10;
  const fiber = Math.round(sorted.reduce((s, x) => s + Number(x.fiber || 0), 0) * 10) / 10;
  const salt = Math.round(sorted.reduce((s, x) => s + Number(x.salt || 0), 0) * 10) / 10;
  const hasSubCarb = sorted.some(x =>
    (x.sugar !== '' && x.sugar !== undefined && x.sugar !== null) ||
    (x.fiber !== '' && x.fiber !== undefined && x.fiber !== null)
  );
  return {
    date: dateStr,
    count: sorted.length,
    calories,
    protein,
    fat,
    carbs,
    sugar,
    fiber,
    salt,
    hasSubCarb,
    meals: sorted.map(m => ({
      id: m.id,
      row: m.row,
      mealType: m.mealType,
      dishName: m.dishName,
      calories: m.calories,
      protein: m.protein,
      fat: m.fat,
      carbs: m.carbs,
      sugar: m.sugar,
      fiber: m.fiber,
      salt: m.salt,
    })),
  };
}

function buildDailyDerivedNutritionMap_() {
  let meals = [];
  try {
    if (typeof getMealEntries === 'function') {
      meals = getMealEntries() || [];
    }
  } catch (e) {
    return {};
  }
  const grouped = {};
  meals.forEach(m => {
    const d = String((m && m.date) || '').slice(0, 10);
    if (!d) return;
    if (!grouped[d]) grouped[d] = [];
    grouped[d].push(m);
  });
  const out = {};
  Object.keys(grouped).forEach(dateStr => {
    out[dateStr] = aggregateDailyDerivedNutrition_(dateStr, grouped[dateStr]);
  });
  return out;
}

function getDerivedNutritionForDate_(dateStr) {
  const d = String(dateStr || '').slice(0, 10);
  if (!d) return null;
  const map = buildDailyDerivedNutritionMap_();
  return map[d] || null;
}

function writeDiaryNutritionCols_(sheet, row, payload) {
  // 3-79: 食事DBを正本とし、日記シートの栄養列（食事区分・推定カロリー・栄養バランス）には一切書き込まない
  const hasLocs = payload && payload.locations !== undefined;
  if (!hasLocs) return;
  const cols = getDiaryNutritionCols_(sheet, true);
  if (hasLocs && cols.locJsonCol) {
    const norm = normalizeLocationsPayload_(payload.location, payload.locations);
    const hasExtra = norm.some(l => (l.lat !== null && l.lng !== null) || Boolean(l.time));
    sheet.getRange(row, cols.locJsonCol).setValue(hasExtra ? JSON.stringify(norm) : '');
  }
}

function normalizePreUploadedPhotos_(uploadedPhotos) {
  const jpgNames = [];
  const driveUrls = [];
  const photoTimestamps = [];
  let firstFileId = '';
  if (!Array.isArray(uploadedPhotos)) return { jpgNames, driveUrls, photoTimestamps, firstFileId };
  uploadedPhotos.forEach((p, idx) => {
    const fileId = String((p && p.fileId) || '').trim();
    if (!fileId) return;
    const name = String((p && p.name) || `photo_${idx + 1}.jpg`).trim();
    const url = String((p && p.url) || `https://drive.google.com/file/d/${fileId}/view`).trim();
    jpgNames.push(name);
    driveUrls.push(url);
    photoTimestamps.push(normalizePhotoTimestampForStorage_(p && p.ts));
    if (!firstFileId) firstFileId = fileId;
  });
  return { jpgNames, driveUrls, photoTimestamps, firstFileId };
}

function uploadDiaryPhotoAction(payload) {
  const p = payload || {};
  const clientReqId = String(p.clientRequestId || '').trim();
  if (clientReqId) {
    const receipt = getClientRequestReceipt_('diary_photo', clientReqId);
    if (receipt) return Object.assign({}, receipt, { deduplicated: true });
  }
  const dateStr = p.date ? String(p.date).slice(0, 10) : Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy-MM-dd');
  const photo = p.photo || { name: p.name, base64: p.base64, ts: p.ts };
  if (!photo || !photo.base64) {
    return { ok: false, error: 'Missing photo base64' };
  }
  const normalizedTs = normalizePhotoTimestampForStorage_(photo.ts !== undefined ? photo.ts : p.ts);
  const saved = saveDiaryPhotos_(dateStr, [{ name: photo.name, base64: photo.base64, ts: normalizedTs }]);
  if (!saved.firstFileId) {
    return { ok: false, error: 'Failed to save photo', failedPhotos: saved.failedPhotos };
  }
  const result = {
    ok: true,
    fileId: saved.firstFileId,
    name: saved.jpgNames[0] || String(photo.name || 'photo.jpg'),
    url: saved.driveUrls[0] || `https://drive.google.com/file/d/${saved.firstFileId}/view`,
    ts: saved.photoTimestamps[0] !== undefined ? saved.photoTimestamps[0] : normalizedTs,
  };
  if (clientReqId) {
    saveClientRequestReceipt_('diary_photo', clientReqId, result);
  }
  return result;
}

function addDiaryEntry(payload) {
  const clientReqId = String(payload.clientRequestId || '').trim();
  if (clientReqId) {
    const receipt = getClientRequestReceipt_('diary_add', clientReqId);
    if (receipt) return Object.assign({}, receipt, { deduplicated: true });
  }

  const dateStr = payload.date || Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy-MM-dd');
  const year = dateStr.slice(0, 4);
  const weekday = getWeekdayJa_(dateStr);
  const title = sanitizeHtmlText_(payload.title || '');
  const body = sanitizeHtmlText_(payload.body || '');
  const normLocs = normalizeLocationsPayload_(payload.location, payload.locations);
  const location = normLocs.map(l => l.name).join('\n');

  const ss = SpreadsheetApp.openById(DIARY_SS_ID);
  const sheet = ss.getSheetByName(DIARY_SHEET_NAME);
  const ssTimeZone = typeof ss.getSpreadsheetTimeZone === 'function' ? ss.getSpreadsheetTimeZone() : getSpreadsheetTimeZoneSafe_(sheet);
  const lastRow = sheet.getLastRow();

  // 重複登録防止（冪等性：直近30行に同一の日付・タイトル・本文があればスキップ）
  if (lastRow >= 2) {
    const checkStart = Math.max(2, lastRow - 29);
    const recent = sheet.getRange(checkStart, 1, lastRow - checkStart + 1, 6).getValues();
    for (let i = recent.length - 1; i >= 0; i--) {
      const r = recent[i];
      if (formatDateVal_(r[1]) === dateStr && String(r[4] || '').trim() === title && String(r[5] || '').trim() === body) {
        const dupRow = checkStart + i;
        const dupCols = getDiaryNutritionCols_(sheet, false);
        const dupFull = sheet.getRange(dupRow, 1, 1, dupCols.totalCols).getValues()[0];
        const dupEntry = formatDiaryRow_(dupRow, dupFull, dupCols, ssTimeZone);
        dupEntry.derivedNutrition = getDerivedNutritionForDate_(dupEntry.date);
        return {
          ok: true,
          deduplicated: true,
          id: r[0],
          row: dupRow,
          date: dateStr,
          needsDocSync: false,
          entry: dupEntry,
        };
      }
    }
  }

  // 写真アップロード処理（事前アップロード済 uploadedPhotos と新規 photos を統合）
  const preUp = normalizePreUploadedPhotos_(payload.uploadedPhotos);
  const savedPhotos = saveDiaryPhotos_(dateStr, payload.photos || []);
  const jpgNames = [...preUp.jpgNames, ...savedPhotos.jpgNames];
  const driveUrls = [...preUp.driveUrls, ...savedPhotos.driveUrls];
  const photoTimestamps = [...preUp.photoTimestamps, ...savedPhotos.photoTimestamps];
  const firstFileId = preUp.firstFileId || savedPhotos.firstFileId;
  const failedPhotos = savedPhotos.failedPhotos;

  const nextId = lastRow >= 2 ? Number(sheet.getRange(lastRow, 1).getValue() || lastRow - 1) + 1 : 1;
  const imageFormula = firstFileId ? `=IMAGE("https://drive.google.com/uc?export=view&id=${firstFileId}")` : '';
  const docId = YEAR_DOC_IDS[year] || '';
  const docUrl = docId ? `https://docs.google.com/document/d/${docId}/edit` : '';
  const timeStr = resolveDiaryTimeForCreate_(payload.time);

  const cols = getDiaryNutritionCols_(sheet, true);
  const updatedAtCol = cols.updatedAtCol || ensureDiaryUpdatedAtCol_(sheet);
  const imageTimestampsCol = cols.imageTimestampsCol || ensureDiaryImageTimestampsCol_(sheet);
  const sleepWorkoutCol = cols.sleepWorkoutCol || ensureDiarySleepWorkoutCol_(sheet);
  const tsStr = nowDiaryJstTimestamp_();
  const rowArr = new Array(Math.max(cols.totalCols, updatedAtCol, imageTimestampsCol, sleepWorkoutCol)).fill('');
  rowArr[0] = nextId;
  rowArr[1] = dateStr;
  rowArr[2] = weekday;
  rowArr[3] = timeStr;
  rowArr[4] = title;
  rowArr[5] = body;
  rowArr[6] = location;
  rowArr[7] = jpgNames.length;
  rowArr[8] = jpgNames.join('\n');
  rowArr[9] = driveUrls.join('\n');
  rowArr[10] = imageFormula;
  rowArr[11] = docUrl;
  rowArr[12] = 'webapp_entry';
  applyDiaryExtraToArray_(rowArr, Object.assign({}, cols, { sleepWorkoutCol }), payload, normLocs);
  if (updatedAtCol > 0) rowArr[updatedAtCol - 1] = tsStr;
  if (imageTimestampsCol > 0) {
    rowArr[imageTimestampsCol - 1] = serializeImageTimestampsForSheet_(photoTimestamps, driveUrls.length);
  }

  const insertedRow = lastRow + 1;
  // D列（時刻）・更新日時列・画像撮影日時JSON列・睡眠運動JSON列はプレーンテキスト書式（@）で保存
  setPlainTextFormatSafe_(sheet, insertedRow, 4);
  if (updatedAtCol > 0) setPlainTextFormatSafe_(sheet, insertedRow, updatedAtCol);
  if (imageTimestampsCol > 0) setPlainTextFormatSafe_(sheet, insertedRow, imageTimestampsCol);
  if (sleepWorkoutCol > 0) setPlainTextFormatSafe_(sheet, insertedRow, sleepWorkoutCol);
  sheet.getRange(insertedRow, 1, 1, rowArr.length).setValues([rowArr]);

  // 年別Doc同期はリアルタイム実行を廃止し、深夜バッチ同期対象として年をマーク
  if (docId) markDocYearDirty_(year);
  const colsForFormat = Object.assign({}, cols, { updatedAtCol, imageTimestampsCol, sleepWorkoutCol });
  const addedEntry = formatDiaryRow_(insertedRow, rowArr, colsForFormat, ssTimeZone);
  addedEntry.derivedNutrition = getDerivedNutritionForDate_(addedEntry.date);
  const result = {
    ok: true,
    id: nextId,
    row: insertedRow,
    date: dateStr,
    docSynced: false,
    docSyncMode: 'nightly_batch',
    needsDocSync: false,
    docSyncPayload: null,
    failedPhotos,
    entry: addedEntry,
  };
  if (clientReqId) {
    saveClientRequestReceipt_('diary_add', clientReqId, result);
  }
  return result;
}

function applyDiaryExtraToArray_(rowArr, cols, payload, normLocs) {
  // 3-79: 食事DBを正本とし、日記シートの栄養列（mealType/calories/protein/fat/carbs/nutritionRaw/nutritionAdvice）は
  // ペイロードに含まれていても無視して一切書き込まない（既存の過去データは読み取り専用としてそのまま保護）
  if (payload.locations !== undefined && cols.locJsonCol) {
    const locs = normLocs || normalizeLocationsPayload_(payload.location, payload.locations);
    const hasExtra = locs.some(l => (l.lat !== null && l.lng !== null) || Boolean(l.time));
    rowArr[cols.locJsonCol - 1] = hasExtra ? JSON.stringify(locs) : '';
  }
  const hasSleepWorkoutField = (payload.sleepWorkout !== undefined) || (payload.sleepWorkoutJson !== undefined);
  if (hasSleepWorkoutField && cols.sleepWorkoutCol) {
    const rawSw = payload.sleepWorkout !== undefined ? payload.sleepWorkout : payload.sleepWorkoutJson;
    rowArr[cols.sleepWorkoutCol - 1] = serializeSleepWorkoutForSheet_(rawSw);
  }
}

function updateDiaryEntry(payload) {
  // 新規写真のDriveアップロードはリトライ対象外（1回だけ実行して重複アップロードを防止）
  const initialDateHint = payload.date ? String(payload.date).slice(0, 10) : Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy-MM-dd');
  const removeSet = new Set((payload.removeUrls || []).map(String));
  const hasNewPhotos = Array.isArray(payload.photos) && payload.photos.length > 0;
  let uploadedPhotos = null;

  const outcome = withSheetRetry_(() => {
    const sheet = getSheetByNameOrThrow_(DIARY_SS_ID, DIARY_SHEET_NAME);
    const ssTimeZone = getSpreadsheetTimeZoneSafe_(sheet);
    const row = resolveRowByIdOrIndex_(sheet, 1, payload.row, payload.id);
    if (row < 2) return { notFound: true };

    // ヘッダー行(1行目)と対象行(row行目)の2行のみを取得して O(1) 更新
    const cols = getDiaryNutritionCols_(sheet, true);
    const updatedAtCol = cols.updatedAtCol || ensureDiaryUpdatedAtCol_(sheet);
    const imageTimestampsCol = cols.imageTimestampsCol || ensureDiaryImageTimestampsCol_(sheet);
    const sleepWorkoutCol = cols.sleepWorkoutCol || ensureDiarySleepWorkoutCol_(sheet);
    const readWidth = Math.max(cols.totalCols, updatedAtCol, imageTimestampsCol, sleepWorkoutCol);
    const rowArr = sheet.getRange(row, 1, 1, readWidth).getValues()[0];
    while (rowArr.length < readWidth) rowArr.push('');
    const timeCell = sheet.getRange(row, 4);
    if (timeCell && typeof timeCell.getDisplayValue === 'function') {
      rowArr[3] = timeCell.getDisplayValue();
    }
    const colsForFormat = Object.assign({}, cols, { updatedAtCol, imageTimestampsCol, sleepWorkoutCol });
    const currentUpdatedAt = updatedAtCol ? formatDiaryUpdatedAtVal_(rowArr[updatedAtCol - 1]) : '';
    if (hasUpdatedAtConflict_(payload.baseUpdatedAt, currentUpdatedAt, Boolean(payload.force))) {
      const conflictEntry = formatDiaryRow_(row, rowArr, colsForFormat, ssTimeZone);
      conflictEntry.derivedNutrition = getDerivedNutritionForDate_(conflictEntry.date);
      return { conflict: true, serverEntry: conflictEntry };
    }
    const oldDate = formatDateVal_(rowArr[1]);
    const oldTitle = String(rowArr[4] || '');
    const oldBody = String(rowArr[5] || '').trim();
    const oldLocation = String(rowArr[6] || '').trim();

    const dateStr = payload.date ? String(payload.date).slice(0, 10) : (oldDate || initialDateHint);
    const weekday = getWeekdayJa_(dateStr);
    const title = payload.title !== undefined ? sanitizeHtmlText_(payload.title) : oldTitle;
    const body = payload.body !== undefined ? sanitizeHtmlText_(payload.body) : String(rowArr[5] || '');
    const normLocs = payload.locations !== undefined ? normalizeLocationsPayload_(payload.location, payload.locations) : null;
    const location = normLocs
      ? normLocs.map(l => l.name).join('\n')
      : (payload.location !== undefined ? String(payload.location).trim() : String(rowArr[6] || ''));

    rowArr[1] = dateStr;
    rowArr[2] = weekday;
    // D列（時刻）は既存Date型も含めシート自身のTZ基準のプレーンテキスト HH:MM へ正規化して保存（3-56）
    if (payload.time !== undefined) {
      rowArr[3] = payload.time === null ? '' : formatTimeVal_(payload.time, ssTimeZone);
    } else {
      rowArr[3] = formatTimeVal_(rowArr[3], ssTimeZone);
    }
    rowArr[4] = title;
    rowArr[5] = body;
    rowArr[6] = location;

    // 既存写真の削除＋新規写真の追加（事前アップロード済 uploadedPhotos + 新規 photos）
    const preUp = normalizePreUploadedPhotos_(payload.uploadedPhotos);
    if (!uploadedPhotos) {
      uploadedPhotos = hasNewPhotos
        ? saveDiaryPhotos_(dateStr, payload.photos || [])
        : { jpgNames: [], driveUrls: [], photoTimestamps: [], firstFileId: '', failedPhotos: [] };
    }
    const addedNames = [...preUp.jpgNames, ...uploadedPhotos.jpgNames];
    const addedUrls = [...preUp.driveUrls, ...uploadedPhotos.driveUrls];
    const addedTimestamps = [...preUp.photoTimestamps, ...uploadedPhotos.photoTimestamps];
    const photosChanged = removeSet.size > 0 || addedNames.length > 0;
    if (photosChanged) {
      const prevNames = String(rowArr[8] || '').split('\n').filter(Boolean);
      const prevUrls = String(rowArr[9] || '').split('\n').filter(Boolean);
      const prevRawTs = imageTimestampsCol > 0 ? rowArr[imageTimestampsCol - 1] : '';
      // 過去日記（imageTimestamps列が空欄）の場合も既存写真枚数分を null でパディングして 1対1 インデックス整合性を維持（3-76b）
      const prevAlignedTs = alignImageTimestamps_(prevRawTs, prevUrls.length);
      const keptNames = [];
      const keptUrls = [];
      const keptTimestamps = [];
      prevUrls.forEach((u, idx) => {
        if (!removeSet.has(u)) {
          keptUrls.push(u);
          keptNames.push(prevNames[idx] || `photo_${idx + 1}.jpg`);
          keptTimestamps.push(prevAlignedTs[idx] !== undefined ? prevAlignedTs[idx] : null);
        }
      });
      const allNames = [...addedNames, ...keptNames];
      const allUrls = [...addedUrls, ...keptUrls];
      const allTimestamps = [...addedTimestamps, ...keptTimestamps];
      const firstIdMatch = (allUrls[0] || '').match(/\/d\/([^/]+)/);
      rowArr[7] = allNames.length;
      rowArr[8] = allNames.join('\n');
      rowArr[9] = allUrls.join('\n');
      rowArr[10] = firstIdMatch ? `=IMAGE("https://drive.google.com/uc?export=view&id=${firstIdMatch[1]}")` : '';
      if (imageTimestampsCol > 0) {
        rowArr[imageTimestampsCol - 1] = serializeImageTimestampsForSheet_(allTimestamps, allUrls.length);
      }
    }

    const prevSleepWorkoutStr = sleepWorkoutCol > 0 ? String(rowArr[sleepWorkoutCol - 1] || '') : '';
    applyDiaryExtraToArray_(rowArr, colsForFormat, payload, normLocs);
    const nextSleepWorkoutStr = sleepWorkoutCol > 0 ? String(rowArr[sleepWorkoutCol - 1] || '') : '';
    const sleepWorkoutChanged = prevSleepWorkoutStr !== nextSleepWorkoutStr;
    rowArr[12] = `edited ${Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy-MM-dd HH:mm')}`;
    if (updatedAtCol > 0) {
      rowArr[updatedAtCol - 1] = nowDiaryJstTimestamp_();
    }

    // 根本対策: K列(11列目)の =IMAGE() セルは getValues() で CellImage オブジェクトとして返り、
    // そのまま setValues() へ書き戻すと「Exception: サービス エラー: スプレッドシート」が発生する。
    // 写真変更がない場合は K列を書き戻さず A〜J列 と L列以降を分割更新し、さらに全要素から非Dateオブジェクトを除去する。
    // また D列（時刻）・更新日時列・画像撮影日時JSON列・睡眠運動JSON列はプレーンテキスト書式（@）を設定してから書き込む（3-56, 3-73, 3-76b, 3-77）。
    setPlainTextFormatSafe_(sheet, row, 4);
    if (updatedAtCol > 0) setPlainTextFormatSafe_(sheet, row, updatedAtCol);
    if (photosChanged && imageTimestampsCol > 0) setPlainTextFormatSafe_(sheet, row, imageTimestampsCol);
    if (sleepWorkoutChanged && sleepWorkoutCol > 0) setPlainTextFormatSafe_(sheet, row, sleepWorkoutCol);
    if (photosChanged) {
      sheet.getRange(row, 1, 1, rowArr.length).setValues([sanitizeRowForSetValues_(rowArr)]);
    } else {
      sheet.getRange(row, 1, 1, 10).setValues([sanitizeRowForSetValues_(rowArr.slice(0, 10))]);
      if (rowArr.length >= 12) {
        sheet.getRange(row, 12, 1, rowArr.length - 11).setValues([sanitizeRowForSetValues_(rowArr.slice(11))]);
      }
    }

    return { notFound: false, conflict: false, row, rowArr, cols: colsForFormat, ssTimeZone, dateStr, oldDate, title, oldTitle, body, oldBody, location, oldLocation, sleepWorkoutChanged };
  }, { label: 'updateDiaryEntry' });

  if (outcome.notFound) return { ok: false, error: 'Diary entry not found' };
  if (outcome.conflict) return { ok: false, conflict: true, serverEntry: outcome.serverEntry };

  const { row, rowArr, cols, ssTimeZone, dateStr, oldDate, title, oldTitle, body, oldBody, location, oldLocation, sleepWorkoutChanged } = outcome;
  // 年別Doc同期は深夜バッチへ委譲（対象年をマークするのみ）
  const newYear = String(dateStr || '').slice(0, 4);
  const oldYear = String(oldDate || '').slice(0, 4);
  const docContentChanged = (dateStr !== oldDate) || (title !== oldTitle) || (body !== oldBody) || (location !== oldLocation) || Boolean(sleepWorkoutChanged);
  if (docContentChanged) {
    if (YEAR_DOC_IDS[newYear]) markDocYearDirty_(newYear);
    if (oldYear && oldYear !== newYear && YEAR_DOC_IDS[oldYear]) markDocYearDirty_(oldYear);
  }
  const updatedDiaryEntry = formatDiaryRow_(row, rowArr, cols, ssTimeZone);
  updatedDiaryEntry.derivedNutrition = getDerivedNutritionForDate_(updatedDiaryEntry.date);
  return {
    ok: true,
    docSynced: false,
    docSyncMode: 'nightly_batch',
    docSyncSkipped: !docContentChanged,
    needsDocSync: false,
    docSyncPayload: null,
    entry: updatedDiaryEntry,
  };
}

function syncDiaryDocAction(payload) {
  // v1.30.0以降、年別Doc同期は深夜バッチ（syncDirtyDiaryDocsNightly）へ一本化
  const year = String((payload && payload.date) || '').slice(0, 4);
  if (year && YEAR_DOC_IDS[year]) markDocYearDirty_(year);
  return { ok: true, docSynced: false, docSyncMode: 'nightly_batch' };
}

function deleteDiaryEntry(payload) {
  const ss = SpreadsheetApp.openById(DIARY_SS_ID);
  const sheet = ss.getSheetByName(DIARY_SHEET_NAME);
  const row = resolveRowByIdOrIndex_(sheet, 1, payload.row, payload.id);
  if (row < 2) return { ok: false, error: 'Diary entry not found' };
  const oldDate = formatDateVal_(sheet.getRange(row, 2).getValue());
  const oldYear = String(oldDate || '').slice(0, 4);
  sheet.deleteRow(row);
  if (oldYear && YEAR_DOC_IDS[oldYear]) markDocYearDirty_(oldYear);
  return { ok: true, deletedRow: row };
}

const DIRTY_DOC_YEARS_PROP = 'DIRTY_DOC_YEARS';

function getDirtyDocYears_() {
  try {
    if (typeof PropertiesService === 'undefined') return [];
    const raw = PropertiesService.getScriptProperties().getProperty(DIRTY_DOC_YEARS_PROP);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.map(String).filter(Boolean) : [];
  } catch (e) {
    return [];
  }
}

function setDirtyDocYears_(years) {
  try {
    if (typeof PropertiesService === 'undefined') return;
    const unique = Array.from(new Set((years || []).map(String).filter(Boolean))).sort();
    PropertiesService.getScriptProperties().setProperty(DIRTY_DOC_YEARS_PROP, JSON.stringify(unique));
  } catch (e) { /* ignore */ }
}

function markDocYearDirty_(year) {
  const y = String(year || '').trim();
  if (!y || !YEAR_DOC_IDS[y]) return;
  const cur = getDirtyDocYears_();
  if (cur.indexOf(y) === -1) {
    cur.push(y);
    setDirtyDocYears_(cur);
  }
}

function buildYearDocEntries_(rows, year) {
  const targetYear = String(year || '').trim();
  const headers = (rows[0] || []).map(h => String(h || '').trim());
  const swColIdx = headers.indexOf(DIARY_SLEEP_WORKOUT_HEADER_);
  const entries = [];
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    const dateStr = formatDateVal_(r[1]);
    if (!dateStr || dateStr.slice(0, 4) !== targetYear) continue;
    const jpgNames = String(r[8] || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    const driveUrls = String(r[9] || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    const sleepWorkout = swColIdx >= 0 ? normalizeSleepWorkoutPayload_(r[swColIdx]) : null;
    entries.push({
      id: Number(r[0]) || i,
      date: dateStr,
      weekday: String(r[2] || '').trim(),
      title: String(r[4] || '').trim(),
      body: String(r[5] || ''),
      location: String(r[6] || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean).join(' → '),
      jpgNames,
      driveUrls,
      sleepWorkout,
    });
  }
  entries.sort((a, b) => a.date.localeCompare(b.date) || (a.id - b.id));
  return entries;
}

function rebuildYearDiaryDoc_(year) {
  const docId = YEAR_DOC_IDS[String(year)];
  if (!docId) return { ok: false, year, count: 0, error: 'YEAR_DOC_ID not configured' };

  const ss = SpreadsheetApp.openById(DIARY_SS_ID);
  const sheet = ss.getSheetByName(DIARY_SHEET_NAME);
  const rows = sheet.getDataRange().getValues();
  const entries = buildYearDocEntries_(rows, year);

  const doc = DocumentApp.openById(docId);
  const docBody = doc.getBody();
  docBody.clear();
  docBody.appendParagraph(`日記アーカイブ ${year}年（全${entries.length}件）`)
    .setHeading(DocumentApp.ParagraphHeading.HEADING1);

  entries.forEach(ent => {
    const wd = ent.weekday ? ` (${ent.weekday})` : '';
    docBody.appendParagraph(`${ent.date}${wd} — ${ent.title || '(無題)'}`)
      .setHeading(DocumentApp.ParagraphHeading.HEADING2);
    if (ent.location) {
      docBody.appendParagraph(`📍 場所: ${ent.location}`);
    }
    String(ent.body || '').split(/\r?\n/).forEach(line => {
      if (line.trim().length > 0) docBody.appendParagraph(line);
    });
    if (ent.sleepWorkout) {
      formatSleepWorkoutLines_(ent.sleepWorkout).forEach(line => {
        docBody.appendParagraph(line);
      });
    }
    ent.driveUrls.forEach((u, idx) => {
      const label = ent.jpgNames[idx] || 'photo.jpg';
      docBody.appendParagraph(`📷 写真: ${label}`).setLinkUrl(u);
    });
    docBody.appendHorizontalRule();
  });

  doc.saveAndClose();
  return { ok: true, year: String(year), count: entries.length };
}

/**
 * 深夜バッチ同期（GAS時間主導トリガーで毎日深夜1回実行）
 * 変更のあった年（DIRTY_DOC_YEARS）のみ、スプレッドシート正本から年別Docをクリーン再生成する。
 */
function syncDirtyDiaryDocsNightly() {
  const dirtyYears = getDirtyDocYears_();
  if (dirtyYears.length === 0) {
    Logger.log('syncDirtyDiaryDocsNightly: no dirty years to sync.');
    return { ok: true, synced: [], remaining: [] };
  }
  const synced = [];
  const remaining = [];
  dirtyYears.forEach(y => {
    try {
      const res = rebuildYearDiaryDoc_(y);
      if (res.ok) synced.push(res);
      else remaining.push(y);
    } catch (err) {
      Logger.log(`syncDirtyDiaryDocsNightly error (${y}): ${err}`);
      remaining.push(y);
    }
  });
  setDirtyDocYears_(remaining);
  try {
    PropertiesService.getScriptProperties().setProperty(
      'LAST_DOC_BATCH_SYNC',
      JSON.stringify({ at: Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy-MM-dd HH:mm:ss'), synced, remaining })
    );
  } catch (e) { /* ignore */ }
  return { ok: remaining.length === 0, synced, remaining };
}

/**
 * 毎日深夜3時〜4時に syncDirtyDiaryDocsNightly を実行する時間主導トリガーを登録（重複防止付き）
 */
function installNightlyDocSyncTrigger() {
  const triggers = ScriptApp.getProjectTriggers();
  triggers.forEach(t => {
    if (t.getHandlerFunction() === 'syncDirtyDiaryDocsNightly') {
      ScriptApp.deleteTrigger(t);
    }
  });
  ScriptApp.newTrigger('syncDirtyDiaryDocsNightly')
    .timeBased()
    .everyDays(1)
    .atHour(3)
    .create();
  return { ok: true, schedule: 'daily 03:00-04:00' };
}


function batchSortDiaryPhotos(payload) {
  const updates = payload.updates || [];
  if (updates.length === 0) return { ok: true, updated: 0 };
  const ss = SpreadsheetApp.openById(DIARY_SS_ID);
  const sheet = ss.getSheetByName(DIARY_SHEET_NAME);
  const cols = getDiaryNutritionCols_(sheet, false);
  const imgTsCol = cols.imageTimestampsCol || 0;
  let count = 0;
  updates.forEach(u => {
    const row = Number(u.row);
    if (row < 2) return;
    if (imgTsCol > 0) {
      const prevUrls = String(sheet.getRange(row, 10).getValue() || '').split('\n').filter(Boolean);
      const prevRawTs = sheet.getRange(row, imgTsCol).getValue();
      const parsedPrev = parseDiaryImageTimestampsRaw_(prevRawTs);
      if (parsedPrev && prevUrls.length > 0) {
        const alignedPrev = alignImageTimestamps_(parsedPrev, prevUrls.length);
        const byUrl = new Map();
        prevUrls.forEach((url, i) => byUrl.set(url, alignedPrev[i]));
        const nextUrls = String(u.urls || '').split('\n').filter(Boolean);
        const nextTs = nextUrls.map(url => (byUrl.has(url) ? byUrl.get(url) : null));
        setPlainTextFormatSafe_(sheet, row, imgTsCol);
        sheet.getRange(row, imgTsCol).setValue(serializeImageTimestampsForSheet_(nextTs, nextUrls.length));
      }
    }
    sheet.getRange(row, 9, 1, 3).setValues([[u.names || '', u.urls || '', u.formula || '']]);
    count++;
  });
  return { ok: true, updated: count };
}

// ============================================================================
// 3-76b: 過去写真EXIF読み取り・バックアップシート作成＆ドライラン対応バックフィル関数
// （EXIFありのみ対象・Drive作成/更新日時は不使用・デフォルト dryRun: true で本番DB保護）
// ============================================================================

function parseJpegExifTimestampFromBytes_(bytes) {
  try {
    if (!bytes || typeof bytes.length !== 'number' || bytes.length < 4) return null;
    const u8 = (idx) => (bytes[idx] & 0xff);
    const u16 = (idx, le) => le ? (u8(idx) | (u8(idx + 1) << 8)) : ((u8(idx) << 8) | u8(idx + 1));
    const u32 = (idx, le) => {
      if (le) {
        return (u8(idx) | (u8(idx + 1) << 8) | (u8(idx + 2) << 16)) + (u8(idx + 3) * 0x1000000);
      }
      return (u8(idx) * 0x1000000) + ((u8(idx + 1) << 16) | (u8(idx + 2) << 8) | u8(idx + 3));
    };
    if (u16(0, false) !== 0xffd8) return null;

    let offset = 2;
    const len = bytes.length;
    while (offset + 4 <= len) {
      if (u8(offset) !== 0xff) break;
      while (offset < len && u8(offset) === 0xff) offset++;
      if (offset >= len) break;
      const marker = u8(offset);
      offset++;
      if (marker === 0x00 || marker === 0xd9 || marker === 0xda) break;
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      if (offset + 2 > len) break;
      const segLen = u16(offset, false);
      if (segLen < 2) break;
      const segDataStart = offset + 2;
      const segEnd = offset + segLen;
      if (segEnd > len) break;

      if (marker === 0xe1 && segLen >= 16 &&
          u8(segDataStart) === 0x45 && u8(segDataStart + 1) === 0x78 &&
          u8(segDataStart + 2) === 0x69 && u8(segDataStart + 3) === 0x66 &&
          u8(segDataStart + 4) === 0x00 && u8(segDataStart + 5) === 0x00) {
        const tiffStart = segDataStart + 6;
        if (tiffStart + 8 <= segEnd) {
          const bo = u16(tiffStart, false);
          if (bo === 0x4949 || bo === 0x4d4d) {
            const le = bo === 0x4949;
            if (u16(tiffStart + 2, le) === 0x002a) {
              const readIfd = (relOff) => {
                if (relOff < 8 || tiffStart + relOff + 2 > segEnd) return {};
                const cnt = Math.min(u16(tiffStart + relOff, le), 512);
                const tags = {};
                for (let i = 0; i < cnt; i++) {
                  const ep = tiffStart + relOff + 2 + i * 12;
                  if (ep + 12 > segEnd) break;
                  const tag = u16(ep, le);
                  const typ = u16(ep + 2, le);
                  const c = u32(ep + 4, le);
                  if (typ === 2 && c > 0 && c <= 64) {
                    const vp = c <= 4 ? (ep + 8) : (tiffStart + u32(ep + 8, le));
                    if (vp >= tiffStart && vp + c <= segEnd) {
                      let s = '';
                      for (let k = 0; k < c; k++) {
                        const ch = u8(vp + k);
                        if (ch === 0) break;
                        if (ch >= 0x20 && ch <= 0x7e) s += String.fromCharCode(ch);
                      }
                      if (s.trim()) tags[tag] = s.trim();
                    }
                  } else if (tag === 0x8769 && c === 1) {
                    tags[tag] = typ === 3 ? u16(ep + 8, le) : u32(ep + 8, le);
                  }
                }
                return tags;
              };
              const ifd0 = readIfd(u32(tiffStart + 4, le));
              const sub = typeof ifd0[0x8769] === 'number' ? readIfd(ifd0[0x8769]) : {};
              const formatExifCandidate = (dtRaw, offRaw) => {
                if (!dtRaw) return null;
                const dm = String(dtRaw).trim().match(/^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/);
                if (!dm) return normalizePhotoTimestampForStorage_(dtRaw);
                const off = String(offRaw || '').trim();
                if (/^(?:Z|[+-]\d{2}:?\d{2})$/i.test(off)) {
                  const normOff = /^Z$/i.test(off) ? 'Z' : (off.includes(':') ? off : `${off.slice(0, 3)}:${off.slice(3)}`);
                  return normalizePhotoTimestampForStorage_(`${dm[1]}-${dm[2]}-${dm[3]}T${dm[4]}:${dm[5]}:${dm[6]}${normOff}`);
                }
                return normalizePhotoTimestampForStorage_(`${dm[1]}-${dm[2]}-${dm[3]} ${dm[4]}:${dm[5]}:${dm[6]}`);
              };
              const c1 = formatExifCandidate(sub[0x9003] || ifd0[0x9003], sub[0x9011] || sub[0x9010]);
              if (c1) return c1;
              const c2 = formatExifCandidate(sub[0x9004] || ifd0[0x9004], sub[0x9012] || sub[0x9010]);
              if (c2) return c2;
              const c3 = formatExifCandidate(ifd0[0x0132] || sub[0x0132], sub[0x9010] || sub[0x9011]);
              if (c3) return c3;
            }
          }
        }
      }
      offset = segEnd;
    }
  } catch (e) { /* ignore corrupted binary */ }
  return null;
}

function createDiaryBackupSheet_(ss, sheet, prefix) {
  const ts = typeof Utilities !== 'undefined' && typeof Utilities.formatDate === 'function'
    ? Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyyMMdd_HHmm')
    : 'backup';
  let name = `${DIARY_SHEET_NAME}_${prefix}_${ts}`;
  if (typeof ss.getSheetByName === 'function' && ss.getSheetByName(name)) {
    name = `${name}_2`;
  }
  const copied = sheet.copyTo(ss);
  copied.setName(name);
  return name;
}

function backfillDiaryPhotoExifTimestamps(options) {
  const opts = options || {};
  const shouldWrite = opts.dryRun === false && opts.confirmWrite === true;
  const startRow = Math.max(2, Number(opts.startRow || 2));
  const limitRows = Math.max(1, Number(opts.limitRows || 100));

  const ss = SpreadsheetApp.openById(DIARY_SS_ID);
  const sheet = ss.getSheetByName(DIARY_SHEET_NAME);
  if (!sheet) return { ok: false, error: `Sheet not found: ${DIARY_SHEET_NAME}` };
  const lastRow = sheet.getLastRow();
  if (lastRow < 2 || startRow > lastRow) {
    return { ok: true, dryRun: !shouldWrite, scannedRows: 0, targetRowCount: 0, matchedPhotoCount: 0, nextStartRow: null, samples: [] };
  }

  const cols = getDiaryNutritionCols_(sheet, false);
  const readEndRow = Math.min(lastRow, startRow + limitRows - 1);
  const numRows = readEndRow - startRow + 1;
  const readCols = Math.max(10, cols.totalCols);
  const values = sheet.getRange(startRow, 1, numRows, readCols).getValues();

  const plannedWrites = [];
  const samples = [];
  let matchedPhotoCount = 0;

  for (let i = 0; i < values.length; i++) {
    const r = values[i];
    const rowNum = startRow + i;
    const existingRaw = cols.imageTimestampsCol ? String(r[cols.imageTimestampsCol - 1] || '').trim() : '';
    if (existingRaw) continue;
    const urls = String(r[9] || '').split('\n').filter(Boolean);
    const ids = urls.map(u => {
      const m = u.match(/\/d\/([^/]+)/);
      return m ? m[1] : '';
    }).filter(Boolean);
    if (ids.length === 0) continue;

    const stamps = ids.map(fid => {
      try {
        const file = DriveApp.getFileById(fid);
        const bytes = file.getBlob().getBytes();
        return parseJpegExifTimestampFromBytes_(bytes);
      } catch (e) {
        return null;
      }
    });
    const nonNull = stamps.filter(Boolean).length;
    if (nonNull === 0) continue;

    matchedPhotoCount += nonNull;
    plannedWrites.push({ row: rowNum, id: r[0], date: formatDateVal_(r[1]), photoCount: ids.length, imageTimestamps: stamps });
    if (samples.length < 25) {
      samples.push({ row: rowNum, id: r[0], date: formatDateVal_(r[1]), imageIds: ids, imageTimestamps: stamps });
    }
  }

  let backupSheetName = '';
  if (shouldWrite && plannedWrites.length > 0) {
    if (!opts.skipBackup) {
      backupSheetName = createDiaryBackupSheet_(ss, sheet, 'exif_backup');
    }
    const imgTsCol = cols.imageTimestampsCol || ensureDiaryImageTimestampsCol_(sheet);
    plannedWrites.forEach(item => {
      setPlainTextFormatSafe_(sheet, item.row, imgTsCol);
      sheet.getRange(item.row, imgTsCol).setValue(serializeImageTimestampsForSheet_(item.imageTimestamps, item.photoCount));
    });
  }

  return {
    ok: true,
    dryRun: !shouldWrite,
    backupSheetName: backupSheetName || null,
    scannedRows: numRows,
    targetRowCount: plannedWrites.length,
    matchedPhotoCount,
    nextStartRow: readEndRow < lastRow ? (readEndRow + 1) : null,
    samples,
  };
}

function dryRunDiaryPhotoExifBackfill() {
  const res = backfillDiaryPhotoExifTimestamps({ dryRun: true, startRow: 2, limitRows: 100 });
  Logger.log('dryRunDiaryPhotoExifBackfill: ' + JSON.stringify(res));
  return res;
}

function batchBackfillDiaryImageTimestamps(payload) {
  const p = payload || {};
  const shouldWrite = p.dryRun === false && p.confirmWrite === true;
  const updates = Array.isArray(p.updates) ? p.updates : [];

  const ss = SpreadsheetApp.openById(DIARY_SS_ID);
  const sheet = ss.getSheetByName(DIARY_SHEET_NAME);
  if (!sheet) return { ok: false, error: `Sheet not found: ${DIARY_SHEET_NAME}` };
  if (updates.length === 0) {
    return { ok: true, dryRun: !shouldWrite, backupSheetName: null, validatedCount: 0, updatedCount: 0, skipped: [], samples: [] };
  }

  const cols = getDiaryNutritionCols_(sheet, false);
  const mergeNullOnly = Boolean(p.mergeNullSlotsOnly);
  const backupPrefix = String(p.backupPrefix || 'exif_backup').trim() || 'exif_backup';
  const validated = [];
  const skipped = [];
  updates.forEach(u => {
    const row = resolveRowByIdOrIndex_(sheet, 1, u.row, u.id);
    if (row < 2) {
      skipped.push({ row: u.row, id: u.id, reason: 'row_not_found' });
      return;
    }
    const existingRaw = cols.imageTimestampsCol ? String(sheet.getRange(row, cols.imageTimestampsCol).getValue() || '').trim() : '';
    if (existingRaw && !p.overwriteExisting && !mergeNullOnly) {
      skipped.push({ row, id: u.id, reason: 'already_populated' });
      return;
    }
    const urls = String(sheet.getRange(row, 10).getValue() || '').split('\n').filter(Boolean);
    const ids = urls.map(x => {
      const m = x.match(/\/d\/([^/]+)/);
      return m ? m[1] : '';
    }).filter(Boolean);
    if (ids.length === 0) {
      skipped.push({ row, id: u.id, reason: 'no_photos' });
      return;
    }
    if (Array.isArray(u.expectedImageIds) && u.expectedImageIds.join(',') !== ids.join(',')) {
      skipped.push({ row, id: u.id, reason: 'image_ids_mismatch' });
      return;
    }
    const aligned = alignImageTimestamps_(u.imageTimestamps, ids.length);
    let finalAligned = aligned;
    let appliedSlots = 0;
    let skippedExistingSlots = 0;
    if (mergeNullOnly) {
      const curArr = existingRaw ? parseDiaryImageTimestampsForApi_(existingRaw, ids.length) : new Array(ids.length).fill(null);
      finalAligned = new Array(ids.length).fill(null);
      for (let idx = 0; idx < ids.length; idx++) {
        if (curArr[idx]) {
          finalAligned[idx] = curArr[idx];
          if (aligned[idx]) skippedExistingSlots++;
        } else if (aligned[idx]) {
          finalAligned[idx] = aligned[idx];
          appliedSlots++;
        }
      }
      if (appliedSlots === 0) {
        skipped.push({ row, id: u.id, reason: 'no_null_slots_to_update', skippedExistingSlots });
        return;
      }
    } else if (!aligned.some(Boolean)) {
      skipped.push({ row, id: u.id, reason: 'no_valid_exif_ts' });
      return;
    }
    validated.push({
      row,
      id: sheet.getRange(row, 1).getValue(),
      date: formatDateVal_(sheet.getRange(row, 2).getValue()),
      imageIds: ids,
      imageTimestamps: finalAligned,
      appliedSlots: mergeNullOnly ? appliedSlots : finalAligned.filter(Boolean).length,
      skippedExistingSlots,
    });
  });

  let backupSheetName = '';
  let updatedCount = 0;
  if (shouldWrite && validated.length > 0) {
    if (!p.skipBackup) {
      backupSheetName = createDiaryBackupSheet_(ss, sheet, backupPrefix);
    }
    const imgTsCol = cols.imageTimestampsCol || ensureDiaryImageTimestampsCol_(sheet);
    validated.forEach(v => {
      setPlainTextFormatSafe_(sheet, v.row, imgTsCol);
      sheet.getRange(v.row, imgTsCol).setValue(serializeImageTimestampsForSheet_(v.imageTimestamps, v.imageIds.length));
      updatedCount++;
    });
  }

  return {
    ok: true,
    dryRun: !shouldWrite,
    backupSheetName: backupSheetName || null,
    validatedCount: validated.length,
    updatedCount,
    skipped,
    samples: validated.slice(0, 25),
  };
}

function batchUpdateDiaryLocations(payload) {
  const updates = payload.updates || [];
  if (updates.length === 0) return { ok: true, updated: 0 };
  const ss = SpreadsheetApp.openById(DIARY_SS_ID);
  const sheet = ss.getSheetByName(DIARY_SHEET_NAME);
  const cols = getDiaryNutritionCols_(sheet, true);
  let count = 0;
  updates.forEach(u => {
    const row = Number(u.row);
    if (row < 2) return;
    if (u.location !== undefined) {
      sheet.getRange(row, 7).setValue(String(u.location || ''));
    }
    if (u.locJson !== undefined && cols.locJsonCol) {
      sheet.getRange(row, cols.locJsonCol).setValue(String(u.locJson || ''));
    }
    count++;
  });
  return { ok: true, updated: count };
}

// ============================================================================
// 3-88: 時計からのクイック・チェックイン受け口（GAS）
// ============================================================================

const CHECKIN_UUID_V4_RE_ = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CHECKIN_ISO_TS_RE_ = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:\d{2})$/;

function formatEpochMsToJstIso_(ms) {
  const jst = new Date(ms + 9 * 3600 * 1000);
  const yyyy = String(jst.getUTCFullYear()).padStart(4, '0');
  const mo = String(jst.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(jst.getUTCDate()).padStart(2, '0');
  const hh = String(jst.getUTCHours()).padStart(2, '0');
  const mi = String(jst.getUTCMinutes()).padStart(2, '0');
  const ss = String(jst.getUTCSeconds()).padStart(2, '0');
  return `${yyyy}-${mo}-${dd}T${hh}:${mi}:${ss}+09:00`;
}

function parseCheckinTimestamp_(rawTs) {
  if (typeof rawTs !== 'string') return null;
  const s = rawTs.trim();
  const m = s.match(CHECKIN_ISO_TS_RE_);
  if (!m) return null;
  const yyyy = Number(m[1]);
  const mo = Number(m[2]);
  const dd = Number(m[3]);
  const hh = Number(m[4]);
  const mi = Number(m[5]);
  const ss = Number(m[6]);
  const tzStr = m[8];
  if (yyyy < 2000 || yyyy > 2100 || mo < 1 || mo > 12 || dd < 1 || dd > 31) return null;
  if (hh > 23 || mi > 59 || ss > 59) return null;

  const cal = new Date(Date.UTC(yyyy, mo - 1, dd));
  if (cal.getUTCFullYear() !== yyyy || cal.getUTCMonth() !== mo - 1 || cal.getUTCDate() !== dd) {
    return null;
  }

  let offsetMin = 0;
  if (tzStr !== 'Z') {
    const sign = tzStr[0] === '-' ? -1 : 1;
    const tzH = Number(tzStr.slice(1, 3));
    const tzM = Number(tzStr.slice(4, 6));
    if (tzH > 14 || tzM > 59) return null;
    offsetMin = sign * (tzH * 60 + tzM);
    if (Math.abs(offsetMin) > 14 * 60) return null;
  }

  const epochMs = Date.UTC(yyyy, mo - 1, dd, hh, mi, ss) - offsetMin * 60 * 1000;
  if (!isFinite(epochMs)) return null;

  const jst = new Date(epochMs + 9 * 3600 * 1000);
  const jY = String(jst.getUTCFullYear()).padStart(4, '0');
  const jMo = String(jst.getUTCMonth() + 1).padStart(2, '0');
  const jD = String(jst.getUTCDate()).padStart(2, '0');
  const jH = jst.getUTCHours();
  const jMi = jst.getUTCMinutes();
  const jS = jst.getUTCSeconds();

  return {
    epochMs,
    entryDate: `${jY}-${jMo}-${jD}`,
    chipTime: `${String(jH).padStart(2, '0')}:${String(jMi).padStart(2, '0')}`,
    minuteOfDay: jH * 60 + jMi,
    isoJst: `${jY}-${jMo}-${jD}T${String(jH).padStart(2, '0')}:${String(jMi).padStart(2, '0')}:${String(jS).padStart(2, '0')}+09:00`,
  };
}

function haversineMetersSafe_(lat1, lon1, lat2, lon2) {
  if (typeof haversineMeters_ === 'function') {
    return haversineMeters_(lat1, lon1, lat2, lon2);
  }
  const R = 6371000;
  const toRad = d => d * Math.PI / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) *
    Math.sin(dLon / 2) * Math.sin(dLon / 2);
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function queryNearbyPlaces_(params) {
  const p = params || {};
  // 3-89: タスク3-88と同様に CHECKIN_TOKEN 認証（設定時は必須・不一致/未指定は 401）
  if (!isCheckinAuthorized_(p)) {
    return { ok: false, status: 401, error: 'Unauthorized' };
  }

  const rawLat = p.lat;
  const rawLon = p.lon !== undefined ? p.lon : p.lng;
  if (
    rawLat === null || rawLat === undefined || rawLat === '' || typeof rawLat === 'boolean' ||
    rawLon === null || rawLon === undefined || rawLon === '' || typeof rawLon === 'boolean'
  ) {
    return { ok: false, status: 400, error: 'Invalid or missing lat/lon' };
  }
  const lat = Number(rawLat);
  const lon = Number(rawLon);
  if (!isFinite(lat) || !isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
    return { ok: false, status: 400, error: 'lat/lon out of range' };
  }
  if (lat === 0 && lon === 0) {
    return { ok: false, status: 400, error: 'lat/lon (0, 0) is rejected' };
  }

  const radiusM = 300;
  const limit = 5;
  const rawCandidates = [];

  // 1) 場所プリセットシート
  try {
    const presets = getLocationPresets() || [];
    presets.forEach(item => {
      const name = String((item && item.name) || '').trim();
      if (!name || name === 'その他') return;
      if (!isFiniteCoord_(item.lat) || !isFiniteCoord_(item.lng)) return;
      const cLat = Number(item.lat);
      const cLon = Number(item.lng);
      if (cLat === 0 && cLon === 0) return;
      const dist = haversineMetersSafe_(lat, lon, cLat, cLon);
      if (dist <= radiusM) {
        rawCandidates.push({ name, lat: cLat, lon: cLon, distance: dist });
      }
    });
  } catch (_) { /* ignore preset read error */ }

  // 2) 過去の日記DB（位置情報JSON・座標あり）
  try {
    const diaries = getDiaryEntries(0) || [];
    diaries.forEach(d => {
      const locs = Array.isArray(d && d.locations) ? d.locations : [];
      locs.forEach(l => {
        const name = String((l && l.name) || '').trim();
        if (!name || name === 'その他') return;
        if (!isFiniteCoord_(l.lat) || !isFiniteCoord_(l.lng)) return;
        const cLat = Number(l.lat);
        const cLon = Number(l.lng);
        if (cLat === 0 && cLon === 0) return;
        const dist = haversineMetersSafe_(lat, lon, cLat, cLon);
        if (dist <= radiusM) {
          rawCandidates.push({ name, lat: cLat, lon: cLon, distance: dist });
        }
      });
    });
  } catch (_) { /* ignore diary read error */ }

  // 距離昇順でソートし、同名かつ近接座標（300m以内）のみ最も近い1件へ統合
  rawCandidates.sort((a, b) => a.distance - b.distance);
  const deduped = [];
  for (let i = 0; i < rawCandidates.length; i++) {
    const c = rawCandidates[i];
    const isDup = deduped.some(e =>
      e.name === c.name && haversineMetersSafe_(e.lat, e.lon, c.lat, c.lon) <= radiusM
    );
    if (isDup) continue;
    deduped.push({
      name: c.name,
      lat: c.lat,
      lon: c.lon,
      distance_m: Math.round(c.distance),
    });
    if (deduped.length >= limit) break;
  }

  return {
    ok: true,
    status: 200,
    count: deduped.length,
    radius_m: radiusM,
    places: deduped,
  };
}

function isCheckinAuthorized_(payload) {
  let expected = '';
  try {
    if (typeof PropertiesService !== 'undefined' && PropertiesService.getScriptProperties) {
      expected = String(PropertiesService.getScriptProperties().getProperty('CHECKIN_TOKEN') || '').trim();
    }
  } catch (_) {
    expected = '';
  }
  if (!expected) return true;
  const supplied = String((payload && payload.token) || '').trim();
  return Boolean(supplied) && supplied === expected;
}

function validateCheckinPayload_(payload) {
  const p = payload || {};
  const id = typeof p.id === 'string' ? p.id.trim() : '';
  if (!id || !CHECKIN_UUID_V4_RE_.test(id)) {
    return { ok: false, status: 400, error: 'Invalid or missing id (UUID v4 required)' };
  }

  const tag = typeof p.tag === 'string' ? p.tag.trim() : '';
  if (!tag || tag.length > 50) {
    return { ok: false, status: 400, error: 'Invalid or missing tag' };
  }

  const parsedTs = parseCheckinTimestamp_(p.timestamp);
  if (!parsedTs) {
    return { ok: false, status: 400, error: 'Invalid or missing timestamp (ISO8601 with timezone required)' };
  }

  const rawLat = p.lat;
  const rawLon = p.lon;
  if (
    rawLat === null || rawLat === undefined || rawLat === '' || typeof rawLat === 'boolean' ||
    rawLon === null || rawLon === undefined || rawLon === '' || typeof rawLon === 'boolean'
  ) {
    return { ok: false, status: 400, error: 'Invalid or missing lat/lon' };
  }
  const lat = Number(rawLat);
  const lon = Number(rawLon);
  if (!isFinite(lat) || !isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
    return { ok: false, status: 400, error: 'lat/lon out of range' };
  }
  if (lat === 0 && lon === 0) {
    return { ok: false, status: 400, error: 'lat/lon (0, 0) is rejected' };
  }

  return {
    ok: true,
    id: id.toLowerCase(),
    tag,
    lat,
    lon,
    entryDate: parsedTs.entryDate,
    chipTime: parsedTs.chipTime,
    minuteOfDay: parsedTs.minuteOfDay,
    isoJst: parsedTs.isoJst,
    epochMs: parsedTs.epochMs,
  };
}

function timeToMinutes_(hhmm) {
  const norm = normalizeLocationTime_(hhmm);
  if (!norm) return -1;
  const parts = norm.split(':');
  return Number(parts[0]) * 60 + Number(parts[1]);
}

function mergeCheckinLocation_(existingLocs, newChip) {
  const list = (existingLocs || []).map(c => Object.assign({}, c));
  const newMin = timeToMinutes_(newChip.time);
  const windowMin = typeof CHECKIN_DEDUP_WINDOW_MINUTES !== 'undefined' ? CHECKIN_DEDUP_WINDOW_MINUTES : 10;

  let merged = false;
  for (let i = 0; i < list.length; i++) {
    const c = list[i];
    if (String(c.name || '').trim() !== newChip.name) continue;
    const exMin = timeToMinutes_(c.time);
    if (exMin < 0 || newMin < 0) continue;
    if (Math.abs(exMin - newMin) <= windowMin) {
      // 重複タップ：先の時刻を残し、不足する座標・メタ情報のみ補完
      if (newMin < exMin) {
        c.time = newChip.time;
        if (newChip.timestamp) c.timestamp = newChip.timestamp;
      }
      if (c.lat === null || c.lat === undefined) c.lat = newChip.lat;
      if (c.lng === null || c.lng === undefined) c.lng = newChip.lng;
      if (!c.receivedAt && newChip.receivedAt) c.receivedAt = newChip.receivedAt;
      merged = true;
      break;
    }
  }
  if (!merged) {
    list.push(Object.assign({}, newChip));
  }

  return list
    .map((item, idx) => ({ item, idx, min: timeToMinutes_(item.time) }))
    .sort((a, b) => {
      const ka = a.min >= 0 ? a.min : 9999;
      const kb = b.min >= 0 ? b.min : 9999;
      if (ka !== kb) return ka - kb;
      return a.idx - b.idx;
    })
    .map(x => x.item);
}

function getOrCreateCheckinTxSheet_(ss) {
  let sheet = ss.getSheetByName(CHECKIN_TX_SHEET_NAME);
  if (!sheet) {
    sheet = ss.insertSheet(CHECKIN_TX_SHEET_NAME);
    sheet.getRange(1, 1, 1, CHECKIN_TX_HEADERS.length).setValues([CHECKIN_TX_HEADERS]);
  } else if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, 1, CHECKIN_TX_HEADERS.length).setValues([CHECKIN_TX_HEADERS]);
  }
  return sheet;
}

function findCheckinTxById_(txSheet, idLower) {
  const lastRow = txSheet.getLastRow();
  if (lastRow < 2) return null;
  const values = txSheet.getRange(2, 1, lastRow - 1, 4).getValues();
  for (let i = values.length - 1; i >= 0; i--) {
    const r = values[i];
    if (String(r[0] || '').trim().toLowerCase() === idLower) {
      return {
        row: i + 2,
        id: String(r[0] || '').trim().toLowerCase(),
        receivedAt: String(r[1] || '').trim(),
        dateKey: formatDateVal_(r[2]),
        status: String(r[3] || '').trim(),
      };
    }
  }
  return null;
}

function purgeOldCheckinTx_(txSheet, nowMs) {
  const lastRow = txSheet.getLastRow();
  const dataCount = lastRow - 1;
  if (dataCount <= CHECKIN_TX_PURGE_THRESHOLD) return 0;
  const cutoffMs = nowMs - CHECKIN_TX_RETENTION_DAYS * 24 * 3600 * 1000;
  const values = txSheet.getRange(2, 1, dataCount, 2).getValues();
  let deleteCount = 0;
  for (let i = 0; i < values.length; i++) {
    const rec = values[i][1];
    const ms = rec instanceof Date ? rec.getTime() : Date.parse(String(rec || ''));
    if (isFinite(ms) && ms < cutoffMs) {
      deleteCount++;
    } else {
      break;
    }
  }
  if (deleteCount > 0 && typeof txSheet.deleteRows === 'function') {
    txSheet.deleteRows(2, deleteCount);
  }
  return deleteCount;
}

function findDiaryRowByDate_(sheet, dateStr) {
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return 0;
  const dates = sheet.getRange(2, 2, lastRow - 1, 1).getValues();
  for (let i = dates.length - 1; i >= 0; i--) {
    if (formatDateVal_(dates[i][0]) === dateStr) {
      return i + 2;
    }
  }
  return 0;
}

function handleCheckinAction(payload) {
  if (!isCheckinAuthorized_(payload)) {
    return { ok: false, status: 401, error: 'unauthorized' };
  }

  const valid = validateCheckinPayload_(payload);
  if (!valid.ok) {
    return valid;
  }

  const lock = (typeof LockService !== 'undefined' && LockService.getScriptLock)
    ? LockService.getScriptLock()
    : null;
  if (lock && !lock.tryLock(10000)) {
    return { ok: false, status: 503, error: 'Lock timeout, please retry' };
  }

  try {
    const ss = SpreadsheetApp.openById(DIARY_SS_ID);
    const txSheet = getOrCreateCheckinTxSheet_(ss);
    const existingTx = findCheckinTxById_(txSheet, valid.id);
    if (existingTx) {
      return {
        ok: true,
        duplicate: true,
        entryDate: existingTx.dateKey || valid.entryDate,
      };
    }

    const diarySheet = ss.getSheetByName(DIARY_SHEET_NAME);
    if (!diarySheet) {
      throw new Error(`Sheet not found: ${DIARY_SHEET_NAME}`);
    }

    const nowMs = Date.now();
    const receivedAtIso = formatEpochMsToJstIso_(nowMs);
    const newChip = {
      name: valid.tag,
      lat: valid.lat,
      lng: valid.lon,
      time: valid.chipTime,
      source: 'checkin',
      checkinId: valid.id,
      timestamp: valid.isoJst,
      receivedAt: receivedAtIso,
    };

    const cols = getDiaryNutritionCols_(diarySheet, true);
    const updatedAtCol = cols.updatedAtCol || ensureDiaryUpdatedAtCol_(diarySheet);
    const targetRow = findDiaryRowByDate_(diarySheet, valid.entryDate);
    const updatedAtStr = nowDiaryJstTimestamp_();

    if (targetRow >= 2) {
      // 既存エントリ追記：位置情報と更新日時のみ更新し、本文・写真・食事/栄養・睡眠運動は一切触れない
      const locText = String(diarySheet.getRange(targetRow, 7).getValue() || '');
      const locJsonRaw = cols.locJsonCol ? diarySheet.getRange(targetRow, cols.locJsonCol).getValue() : '';
      const existingLocs = parseDiaryLocations_(locText, locJsonRaw);
      const mergedLocs = mergeCheckinLocation_(existingLocs, newChip);

      diarySheet.getRange(targetRow, 7).setValue(mergedLocs.map(l => l.name).join('\n'));
      if (cols.locJsonCol) {
        diarySheet.getRange(targetRow, cols.locJsonCol).setValue(JSON.stringify(mergedLocs));
      }
      if (updatedAtCol > 0) {
        setPlainTextFormatSafe_(diarySheet, targetRow, updatedAtCol);
        diarySheet.getRange(targetRow, updatedAtCol).setValue(updatedAtStr);
      }
    } else {
      // 当日エントリ未作成：位置チップのみの新規エントリを作成（3-87 の本文なし表示ルール準拠）
      const lastRow = diarySheet.getLastRow();
      const nextId = lastRow >= 2 ? Number(diarySheet.getRange(lastRow, 1).getValue() || lastRow - 1) + 1 : 1;
      const year = valid.entryDate.slice(0, 4);
      const docId = YEAR_DOC_IDS[year] || '';
      const docUrl = docId ? `https://docs.google.com/document/d/${docId}/edit` : '';
      const imageTimestampsCol = cols.imageTimestampsCol || ensureDiaryImageTimestampsCol_(diarySheet);
      const sleepWorkoutCol = cols.sleepWorkoutCol || ensureDiarySleepWorkoutCol_(diarySheet);
      const width = Math.max(cols.totalCols, updatedAtCol, imageTimestampsCol, sleepWorkoutCol);
      const rowArr = new Array(width).fill('');
      rowArr[0] = nextId;
      rowArr[1] = valid.entryDate;
      rowArr[2] = getWeekdayJa_(valid.entryDate);
      rowArr[3] = valid.chipTime;
      rowArr[4] = '';
      rowArr[5] = '';
      rowArr[6] = valid.tag;
      rowArr[7] = 0;
      rowArr[8] = '';
      rowArr[9] = '';
      rowArr[10] = '';
      rowArr[11] = docUrl;
      rowArr[12] = 'checkin';
      if (cols.locJsonCol) rowArr[cols.locJsonCol - 1] = JSON.stringify([newChip]);
      if (updatedAtCol > 0) rowArr[updatedAtCol - 1] = updatedAtStr;

      const insertedRow = lastRow + 1;
      setPlainTextFormatSafe_(diarySheet, insertedRow, 4);
      if (updatedAtCol > 0) setPlainTextFormatSafe_(diarySheet, insertedRow, updatedAtCol);
      diarySheet.getRange(insertedRow, 1, 1, rowArr.length).setValues([rowArr]);
    }

    const yearKey = valid.entryDate.slice(0, 4);
    if (YEAR_DOC_IDS[yearKey]) markDocYearDirty_(yearKey);

    txSheet.appendRow([valid.id, receivedAtIso, valid.entryDate, 'ok']);
    purgeOldCheckinTx_(txSheet, nowMs);

    return {
      ok: true,
      duplicate: false,
      entryDate: valid.entryDate,
    };
  } finally {
    if (lock) lock.releaseLock();
  }
}

// ============================================================================
// 食事単位（朝/昼/夜/間食セット）DB CRUD & 一括インポート
// ============================================================================

