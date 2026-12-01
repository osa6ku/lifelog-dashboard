/**
 * 3-66: OpenStreetMap (OSM) 登録キュー ＆ OAuth 2.0 実行ワーカー
 *
 * - キューシート: ライフログ_日記DB 内「OSM登録キュー」
 * - 認証情報: ScriptProperties (OSM_CLIENT_ID / OSM_CLIENT_SECRET / OSM_ACCESS_TOKEN / OSM_REFRESH_TOKEN)
 * - 1件 = 1 changeset（本人がアプリ上で1件ずつピン調整・カテゴリ選択した旨を comment に明記）
 * - 実行前に Overpass / Nominatim で近傍（半径80m）の同名ノードを確認し二重登録を防止
 * - 401/403 時はトークン更新を1回試行し、再失敗時は auth_error としてバッチ全体を安全停止
 */

const OSM_QUEUE_SHEET_NAME = 'OSM登録キュー';
const OSM_QUEUE_HEADERS = [
  '登録日時', 'キューID', '日記ID', '日記日付', 'スポット名',
  '緯度', '経度', 'カテゴリ', '補足メモ', 'ステータス',
  'OSM Node ID', 'Changeset ID', '結果・エラー詳細', '処理日時',
];
const OSM_DEFAULT_API_BASE = 'https://api.openstreetmap.org';
const OSM_DEFAULT_OAUTH_BASE = 'https://www.openstreetmap.org';
const OSM_USER_AGENT = 'LifelogDashboard/1.0 (personal diary spot mapper)';

const OSM_CATEGORY_TAG_MAP_ = {
  'レストラン': { amenity: 'restaurant' },
  '居酒屋': { amenity: 'pub' },
  'カフェ': { amenity: 'cafe' },
  'パン屋': { shop: 'bakery' },
  'その他': {},
};

function buildOsmTagsForCategory_(name, category, note) {
  const cleanName = String(name || '').trim();
  const cat = String(category || 'その他').trim();
  const base = OSM_CATEGORY_TAG_MAP_[cat] || {};
  const tags = { name: cleanName };
  Object.keys(base).forEach(k => { tags[k] = base[k]; });
  const cleanNote = String(note || '').trim();
  if (cleanNote) tags.note = cleanNote;
  return tags;
}

function escapeOsmXml_(str) {
  return String(str === null || str === undefined ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function buildOsmChangesetXml_(comment) {
  return [
    '<osm>',
    '  <changeset>',
    `    <tag k="created_by" v="${escapeOsmXml_('Lifelog Dashboard')}"/>`,
    `    <tag k="comment" v="${escapeOsmXml_(comment)}"/>`,
    '  </changeset>',
    '</osm>',
  ].join('\n');
}

function buildOsmNodeXml_(changesetId, lat, lng, tags) {
  const tagLines = Object.keys(tags || {})
    .filter(k => tags[k] !== undefined && tags[k] !== null && String(tags[k]).trim() !== '')
    .map(k => `    <tag k="${escapeOsmXml_(k)}" v="${escapeOsmXml_(tags[k])}"/>`);
  return [
    '<osm>',
    `  <node changeset="${escapeOsmXml_(changesetId)}" lat="${Number(lat).toFixed(7)}" lon="${Number(lng).toFixed(7)}">`,
    ...tagLines,
    '  </node>',
    '</osm>',
  ].join('\n');
}

function normalizeOsmSpotName_(name) {
  return String(name || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s　・\-_'"「」『』()（）]/g, '');
}

function haversineMeters_(lat1, lng1, lat2, lng2) {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const R = 6371000;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) * Math.sin(dLat / 2)
    + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function getOrCreateOsmQueueSheet_() {
  const ss = SpreadsheetApp.openById(DIARY_SS_ID);
  let sheet = ss.getSheetByName(OSM_QUEUE_SHEET_NAME);
  if (!sheet) {
    sheet = ss.insertSheet(OSM_QUEUE_SHEET_NAME);
    sheet.getRange(1, 1, 1, OSM_QUEUE_HEADERS.length).setValues([OSM_QUEUE_HEADERS]);
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function findExistingOsmQueueItemByExactName_(sheet, spotName) {
  const target = String(spotName || '').trim();
  if (!target || !sheet) return null;
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return null;
  const rows = sheet.getRange(2, 1, lastRow - 1, OSM_QUEUE_HEADERS.length).getValues();
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i];
    const name = String(r[4] || '').trim();
    const status = String(r[9] || '').trim();
    if (name === target && (status === 'pending' || status === 'done' || status === 'skipped_duplicate')) {
      return {
        queueId: String(r[1] || ''),
        name,
        lat: Number(r[5]),
        lng: Number(r[6]),
        category: String(r[7] || 'その他'),
        status,
        osmNodeId: String(r[10] || ''),
        createdAt: String(r[0] || ''),
      };
    }
  }
  return null;
}

function getOsmQueueSummary_() {
  const ss = SpreadsheetApp.openById(DIARY_SS_ID);
  const sheet = ss.getSheetByName(OSM_QUEUE_SHEET_NAME);
  if (!sheet || sheet.getLastRow() < 2) return { ok: true, items: [] };
  const rows = sheet.getRange(2, 1, sheet.getLastRow() - 1, OSM_QUEUE_HEADERS.length).getValues();
  const byName = new Map();
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const name = String(r[4] || '').trim();
    const status = String(r[9] || '').trim();
    if (!name || (status !== 'pending' && status !== 'done' && status !== 'skipped_duplicate')) continue;
    byName.set(name, {
      queueId: String(r[1] || ''),
      name,
      lat: Number(r[5]),
      lng: Number(r[6]),
      category: String(r[7] || 'その他'),
      status,
      osmNodeId: String(r[10] || ''),
      createdAt: String(r[0] || ''),
    });
  }
  return { ok: true, items: Array.from(byName.values()) };
}

function enqueueOsmNode_(payload) {
  const p = payload || {};
  const name = String(p.name || '').trim();
  const lat = Number(p.lat);
  const lng = Number(p.lng);
  if (!name) return { ok: false, error: 'スポット名が空です' };
  if (!isFinite(lat) || !isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    return { ok: false, error: '有効な緯度・経度が指定されていません' };
  }
  const sheet = getOrCreateOsmQueueSheet_();
  const existing = findExistingOsmQueueItemByExactName_(sheet, name);
  if (existing) {
    return {
      ok: true,
      alreadyExists: true,
      queueId: existing.queueId,
      status: existing.status,
      lat: existing.lat,
      lng: existing.lng,
      osmNodeId: existing.osmNodeId,
    };
  }
  const category = OSM_CATEGORY_TAG_MAP_[String(p.category || '').trim()]
    ? String(p.category).trim()
    : 'その他';
  const note = String(p.note || '').trim();
  const diaryId = String(p.diaryId || '').trim();
  const diaryDate = String(p.diaryDate || '').trim();
  const nowStr = Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy-MM-dd HH:mm:ss');
  const queueId = `osm_${Date.now()}_${Math.floor(Math.random() * 10000)}`;

  const row = [
    nowStr, queueId, diaryId, diaryDate, name,
    Number(lat.toFixed(7)), Number(lng.toFixed(7)), category, note, 'pending',
    '', '', '', '',
  ];
  sheet.appendRow(row);
  return { ok: true, alreadyExists: false, queueId, status: 'pending' };
}

function getOsmOAuthConfig_() {
  const props = PropertiesService.getScriptProperties();
  const apiBase = String(props.getProperty('OSM_API_BASE') || OSM_DEFAULT_API_BASE).trim().replace(/\/+$/, '');
  const oauthBase = String(props.getProperty('OSM_OAUTH_BASE') || OSM_DEFAULT_OAUTH_BASE).trim().replace(/\/+$/, '');
  return {
    clientId: String(props.getProperty('OSM_CLIENT_ID') || '').trim(),
    clientSecret: String(props.getProperty('OSM_CLIENT_SECRET') || '').trim(),
    redirectUri: String(props.getProperty('OSM_REDIRECT_URI') || 'urn:ietf:wg:oauth:2.0:oob').trim(),
    accessToken: String(props.getProperty('OSM_ACCESS_TOKEN') || '').trim(),
    refreshToken: String(props.getProperty('OSM_REFRESH_TOKEN') || '').trim(),
    apiBase,
    oauthBase,
  };
}

/**
 * 初回セットアップ用（手順1）：認可URLを生成してログ出力する
 */
function getOsmAuthorizeUrl() {
  const cfg = getOsmOAuthConfig_();
  if (!cfg.clientId) {
    throw new Error('ScriptProperties に OSM_CLIENT_ID を設定してください（docs/OSM_OAUTH_SETUP.md 参照）');
  }
  const url = `${cfg.oauthBase}/oauth2/authorize`
    + `?client_id=${encodeURIComponent(cfg.clientId)}`
    + `&redirect_uri=${encodeURIComponent(cfg.redirectUri)}`
    + '&response_type=code'
    + `&scope=${encodeURIComponent('write_api')}`;
  console.log('[OSM OAuth2 Authorize URL]', url);
  return url;
}

/**
 * 初回セットアップ用（手順2）：取得した認可コードをアクセストークンへ交換して PropertiesService へ保存する
 */
function exchangeOsmAuthCode(authCode) {
  const code = String(authCode || '').trim();
  if (!code) throw new Error('認可コード（authCode）を引数に指定してください');
  const cfg = getOsmOAuthConfig_();
  if (!cfg.clientId || !cfg.clientSecret) {
    throw new Error('ScriptProperties に OSM_CLIENT_ID と OSM_CLIENT_SECRET を設定してください');
  }
  const res = UrlFetchApp.fetch(`${cfg.oauthBase}/oauth2/token`, {
    method: 'post',
    payload: {
      grant_type: 'authorization_code',
      code,
      redirect_uri: cfg.redirectUri,
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
    },
    headers: { 'User-Agent': OSM_USER_AGENT },
    muteHttpExceptions: true,
  });
  const status = res.getResponseCode();
  const body = res.getContentText();
  if (status < 200 || status >= 300) {
    throw new Error(`OSM OAuth2 token exchange failed (HTTP ${status}): ${body.slice(0, 200)}`);
  }
  const data = JSON.parse(body);
  if (!data.access_token) {
    throw new Error('OSM OAuth2 response missing access_token');
  }
  const props = PropertiesService.getScriptProperties();
  props.setProperty('OSM_ACCESS_TOKEN', String(data.access_token));
  if (data.refresh_token) {
    props.setProperty('OSM_REFRESH_TOKEN', String(data.refresh_token));
  }
  return { ok: true, tokenType: data.token_type || 'Bearer', scope: data.scope || '' };
}

function refreshOsmAccessToken_() {
  const cfg = getOsmOAuthConfig_();
  if (!cfg.clientId || !cfg.clientSecret || !cfg.refreshToken) return null;
  try {
    const res = UrlFetchApp.fetch(`${cfg.oauthBase}/oauth2/token`, {
      method: 'post',
      payload: {
        grant_type: 'refresh_token',
        refresh_token: cfg.refreshToken,
        client_id: cfg.clientId,
        client_secret: cfg.clientSecret,
      },
      headers: { 'User-Agent': OSM_USER_AGENT },
      muteHttpExceptions: true,
    });
    if (res.getResponseCode() < 200 || res.getResponseCode() >= 300) return null;
    const data = JSON.parse(res.getContentText() || '{}');
    if (!data.access_token) return null;
    const props = PropertiesService.getScriptProperties();
    props.setProperty('OSM_ACCESS_TOKEN', String(data.access_token));
    if (data.refresh_token) props.setProperty('OSM_REFRESH_TOKEN', String(data.refresh_token));
    return String(data.access_token);
  } catch (err) {
    console.error('[OSM refresh token error]', String(err));
    return null;
  }
}

function findNearbyDuplicateOsmNode_(name, lat, lng, radiusMeters) {
  const targetNorm = normalizeOsmSpotName_(name);
  if (!targetNorm) return { duplicate: false };
  const radius = Number(radiusMeters || 80);

  // 1) Overpass API で近傍の同名ノード・ウェイを確認
  try {
    const query = `[out:json][timeout:10];(node(around:${radius},${Number(lat)},${Number(lng)})["name"];way(around:${radius},${Number(lat)},${Number(lng)})["name"];);out center tags;`;
    const res = UrlFetchApp.fetch('https://overpass-api.de/api/interpreter', {
      method: 'post',
      payload: { data: query },
      headers: { 'User-Agent': OSM_USER_AGENT },
      muteHttpExceptions: true,
    });
    if (res.getResponseCode() >= 200 && res.getResponseCode() < 300) {
      const json = JSON.parse(res.getContentText() || '{}');
      const elements = Array.isArray(json.elements) ? json.elements : [];
      for (let i = 0; i < elements.length; i++) {
        const el = elements[i];
        const elName = (el.tags && el.tags.name) || '';
        if (normalizeOsmSpotName_(elName) === targetNorm) {
          return {
            duplicate: true,
            existingId: `${el.type || 'node'}/${el.id}`,
            existingName: elName,
            source: 'overpass',
          };
        }
      }
      return { duplicate: false };
    }
  } catch (_) { /* fallback to Nominatim */ }

  // 2) Overpass 失敗時は Nominatim でフォールバック重複確認
  try {
    const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&countrycodes=jp&limit=5&q=${encodeURIComponent(name)}`;
    const res = UrlFetchApp.fetch(url, {
      method: 'get',
      headers: { 'User-Agent': OSM_USER_AGENT },
      muteHttpExceptions: true,
    });
    if (res.getResponseCode() >= 200 && res.getResponseCode() < 300) {
      const list = JSON.parse(res.getContentText() || '[]');
      if (Array.isArray(list)) {
        for (let i = 0; i < list.length; i++) {
          const cand = list[i];
          const cLat = Number(cand.lat);
          const cLng = Number(cand.lon);
          const cName = String(cand.name || (cand.display_name || '').split(',')[0] || '');
          if (isFinite(cLat) && isFinite(cLng)
              && haversineMeters_(lat, lng, cLat, cLng) <= Math.max(radius, 100)
              && normalizeOsmSpotName_(cName) === targetNorm) {
            return {
              duplicate: true,
              existingId: `${cand.osm_type || 'node'}/${cand.osm_id || ''}`,
              existingName: cName,
              source: 'nominatim',
            };
          }
        }
      }
    }
  } catch (_) { /* ignore */ }

  return { duplicate: false };
}

function createOsmNodeWithChangeset_(item, accessToken, apiBase) {
  const base = String(apiBase || OSM_DEFAULT_API_BASE).replace(/\/+$/, '');
  const headers = {
    Authorization: `Bearer ${accessToken}`,
    'Content-Type': 'application/xml; charset=utf-8',
    'User-Agent': OSM_USER_AGENT,
  };
  const comment = `現地来店時にアプリ上で1件ずつ確認（ピン位置調整・カテゴリ選択）して登録: ${item.name} (${item.category || 'その他'})`;

  // 1) Changeset 作成
  const csRes = UrlFetchApp.fetch(`${base}/api/0.6/changeset/create`, {
    method: 'put',
    payload: buildOsmChangesetXml_(comment),
    headers,
    muteHttpExceptions: true,
  });
  const csCode = csRes.getResponseCode();
  const csText = String(csRes.getContentText() || '').trim();
  if (csCode === 401 || csCode === 403) {
    return { ok: false, authError: true, statusCode: csCode, error: `HTTP ${csCode}: ${csText.slice(0, 160)}` };
  }
  if (csCode < 200 || csCode >= 300 || !/^\d+$/.test(csText)) {
    return { ok: false, authError: false, statusCode: csCode, error: `changeset create failed (HTTP ${csCode}): ${csText.slice(0, 160)}` };
  }
  const changesetId = csText;

  // 2) Node 作成 → 3) Changeset 確実クローズ
  try {
    const tags = buildOsmTagsForCategory_(item.name, item.category, item.note);
    const nodeRes = UrlFetchApp.fetch(`${base}/api/0.6/node/create`, {
      method: 'put',
      payload: buildOsmNodeXml_(changesetId, item.lat, item.lng, tags),
      headers,
      muteHttpExceptions: true,
    });
    const nodeCode = nodeRes.getResponseCode();
    const nodeText = String(nodeRes.getContentText() || '').trim();
    if (nodeCode === 401 || nodeCode === 403) {
      return { ok: false, authError: true, statusCode: nodeCode, changesetId, error: `HTTP ${nodeCode}: ${nodeText.slice(0, 160)}` };
    }
    if (nodeCode < 200 || nodeCode >= 300 || !/^\d+$/.test(nodeText)) {
      return { ok: false, authError: false, statusCode: nodeCode, changesetId, error: `node create failed (HTTP ${nodeCode}): ${nodeText.slice(0, 160)}` };
    }
    return { ok: true, nodeId: nodeText, changesetId };
  } finally {
    try {
      UrlFetchApp.fetch(`${base}/api/0.6/changeset/${changesetId}/close`, {
        method: 'put',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'User-Agent': OSM_USER_AGENT,
        },
        muteHttpExceptions: true,
      });
    } catch (_) { /* best effort close */ }
  }
}

/**
 * 完全一致のスポット名で「座標なし」のまま残っている日記エントリを全期間から抽出する（3-67）
 */
function findCoordlessDiariesByExactName_(spotName) {
  const targetName = String(spotName || '').trim();
  if (!targetName) return { ok: true, spotName: '', entries: [] };
  const sheet = getSheetByNameOrThrow_(DIARY_SS_ID, DIARY_SHEET_NAME);
  const lastRow = sheet.getLastRow();
  const lastCol = sheet.getLastColumn();
  if (lastRow < 2) return { ok: true, spotName: targetName, entries: [] };

  const headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(h => String(h || '').trim());
  const idCol = headers.indexOf('ID') + 1;
  const dateCol = headers.indexOf('日付') + 1;
  const titleCol = headers.indexOf('タイトル') + 1;
  const locCol = headers.indexOf('場所') + 1;
  const locJsonCol = headers.indexOf('位置情報JSON') + 1;
  if (idCol < 1 || locCol < 1) return { ok: true, spotName: targetName, entries: [] };

  const rows = sheet.getRange(2, 1, lastRow - 1, lastCol).getValues();
  const entries = [];
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const rawLocText = String(r[locCol - 1] || '');
    const rawLocJson = locJsonCol >= 1 ? String(r[locJsonCol - 1] || '') : '';
    const locs = parseDiaryLocations_(rawLocText, rawLocJson);
    const hasExactCoordless = locs.some(l => l.name === targetName && (l.lat === null || l.lng === null));
    if (!hasExactCoordless) continue;
    const rawDate = dateCol >= 1 ? r[dateCol - 1] : '';
    const dateStr = rawDate instanceof Date
      ? Utilities.formatDate(rawDate, 'Asia/Tokyo', 'yyyy-MM-dd')
      : String(rawDate || '').slice(0, 10);
    entries.push({
      id: String(r[idCol - 1] || ''),
      row: i + 2,
      date: dateStr,
      title: titleCol >= 1 ? String(r[titleCol - 1] || '') : '',
    });
  }
  entries.sort((a, b) => String(b.date).localeCompare(String(a.date)));
  return { ok: true, spotName: targetName, entries };
}

/**
 * 完全一致スポット名の「座標なし」日記を一括で座標補完する（位置情報JSON列のみ更新・K列非接触）（3-67）
 */
function backfillSameNameSpotCoords_(payload) {
  const p = payload || {};
  const targetName = String(p.spotName || '').trim();
  const lat = Number(p.lat);
  const lng = Number(p.lng);
  if (!targetName) return { ok: false, error: 'スポット名が空です' };
  if (!isFinite(lat) || !isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    return { ok: false, error: '有効な座標が指定されていません' };
  }
  const hasFilter = Array.isArray(p.targetDiaryIds);
  const idFilter = hasFilter ? new Set(p.targetDiaryIds.map(x => String(x || '').trim()).filter(Boolean)) : null;

  const sheet = getSheetByNameOrThrow_(DIARY_SS_ID, DIARY_SHEET_NAME);
  const lastRow = sheet.getLastRow();
  const lastCol = sheet.getLastColumn();
  if (lastRow < 2) return { ok: true, updatedCount: 0, updatedIds: [] };

  const headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(h => String(h || '').trim());
  const idCol = headers.indexOf('ID') + 1;
  const locCol = headers.indexOf('場所') + 1;
  let locJsonCol = headers.indexOf('位置情報JSON') + 1;
  if (idCol < 1 || locCol < 1) return { ok: false, error: '日記DBの必須列が見つかりません' };
  if (locJsonCol < 1) {
    locJsonCol = lastCol + 1;
    sheet.getRange(1, locJsonCol).setValue('位置情報JSON');
  }

  const rows = sheet.getRange(2, 1, lastRow - 1, Math.max(lastCol, locJsonCol)).getValues();
  const updatedIds = [];
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const rowId = String(r[idCol - 1] || '').trim();
    if (idFilter && !idFilter.has(rowId)) continue;
    const rawLocText = String(r[locCol - 1] || '');
    const rawLocJson = String(r[locJsonCol - 1] || '');
    const locs = parseDiaryLocations_(rawLocText, rawLocJson);
    let changed = false;
    for (let j = 0; j < locs.length; j++) {
      // 完全一致のみ対象（表記揺れ・全角半角違いは含めない）
      if (locs[j].name === targetName && (locs[j].lat === null || locs[j].lng === null)) {
        locs[j].lat = Number(lat.toFixed(7));
        locs[j].lng = Number(lng.toFixed(7));
        changed = true;
      }
    }
    if (changed) {
      // 位置情報JSON列のみ更新し、K列（=IMAGE() 等）には一切触れない
      sheet.getRange(i + 2, locJsonCol).setValue(JSON.stringify(locs));
      updatedIds.push(rowId);
    }
  }
  return { ok: true, updatedCount: updatedIds.length, updatedIds };
}

/**
 * 保険的処理：日記DB側の該当スポットおよび同名の未座標スポットに確定座標を書き戻す（K列 =IMAGE() 非接触）
 */
function backfillDiaryLocationCoordsIfMissing_(diaryId, spotName, lat, lng) {
  const targetName = String(spotName || '').trim();
  if (!targetName || !isFinite(Number(lat)) || !isFinite(Number(lng))) return false;
  try {
    const res = backfillSameNameSpotCoords_({
      spotName: targetName,
      lat: Number(lat),
      lng: Number(lng),
    });
    return Boolean(res && res.ok && res.updatedCount > 0);
  } catch (err) {
    console.error('[OSM backfill diary coords error]', String(err));
    return false;
  }
}

/**
 * OSM登録キューを処理するワーカー（時間主導トリガー／カスタムメニュー手動実行共通）
 */
function processOsmRegistrationQueue() {
  const cfg = getOsmOAuthConfig_();
  let accessToken = cfg.accessToken;
  if (!accessToken) {
    const msg = 'OSM_ACCESS_TOKEN が未設定のためキュー処理をスキップしました（docs/OSM_OAUTH_SETUP.md 参照）';
    console.warn('[OSM queue]', msg);
    return { ok: false, processed: 0, error: msg };
  }

  const sheet = getOrCreateOsmQueueSheet_();
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return { ok: true, processed: 0, created: 0, skipped: 0, errors: 0 };

  const rows = sheet.getRange(2, 1, lastRow - 1, OSM_QUEUE_HEADERS.length).getValues();
  let processed = 0;
  let created = 0;
  let skipped = 0;
  let errors = 0;
  let stoppedByAuth = false;

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const status = String(r[9] || '').trim();
    if (status !== 'pending') continue;

    const rowNum = i + 2;
    const item = {
      queueId: String(r[1] || ''),
      diaryId: String(r[2] || ''),
      diaryDate: String(r[3] || ''),
      name: String(r[4] || '').trim(),
      lat: Number(r[5]),
      lng: Number(r[6]),
      category: String(r[7] || 'その他').trim(),
      note: String(r[8] || '').trim(),
    };
    const nowStr = Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy-MM-dd HH:mm:ss');
    processed++;

    // 1) 近傍同名ノードの重複チェック
    const dup = findNearbyDuplicateOsmNode_(item.name, item.lat, item.lng, 80);
    if (dup && dup.duplicate) {
      sheet.getRange(rowNum, 10, 1, 5).setValues([[
        'skipped_duplicate',
        String(dup.existingId || ''),
        '',
        `近傍に同名ノード既存 (${dup.source}: ${dup.existingName})`,
        nowStr,
      ]]);
      backfillDiaryLocationCoordsIfMissing_(item.diaryId, item.name, item.lat, item.lng);
      skipped++;
      continue;
    }

    // 2) OSM API 0.6 で 1件 = 1 changeset 登録（401 時はトークン更新を1回のみ試行）
    let res = createOsmNodeWithChangeset_(item, accessToken, cfg.apiBase);
    if (!res.ok && res.authError && res.statusCode === 401) {
      const refreshed = refreshOsmAccessToken_();
      if (refreshed) {
        accessToken = refreshed;
        res = createOsmNodeWithChangeset_(item, accessToken, cfg.apiBase);
      }
    }

    if (res.ok) {
      sheet.getRange(rowNum, 10, 1, 5).setValues([[
        'done',
        String(res.nodeId || ''),
        String(res.changesetId || ''),
        'OSM登録完了',
        nowStr,
      ]]);
      backfillDiaryLocationCoordsIfMissing_(item.diaryId, item.name, item.lat, item.lng);
      created++;
    } else if (res.authError) {
      sheet.getRange(rowNum, 10, 1, 5).setValues([[
        'auth_error',
        '',
        String(res.changesetId || ''),
        `認証エラーで停止: ${res.error || ''}`,
        nowStr,
      ]]);
      errors++;
      stoppedByAuth = true;
      break;
    } else {
      sheet.getRange(rowNum, 10, 1, 5).setValues([[
        'error',
        '',
        String(res.changesetId || ''),
        String(res.error || 'OSM登録エラー'),
        nowStr,
      ]]);
      errors++;
    }
  }

  return { ok: !stoppedByAuth, processed, created, skipped, errors, stoppedByAuth };
}

/**
 * OSM登録キューの時間主導トリガー（1時間ごと）を登録する
 */
function setupOsmQueueTrigger() {
  const fnName = 'processOsmRegistrationQueue';
  const triggers = ScriptApp.getProjectTriggers();
  for (let i = 0; i < triggers.length; i++) {
    if (triggers[i].getHandlerFunction() === fnName) {
      ScriptApp.deleteTrigger(triggers[i]);
    }
  }
  ScriptApp.newTrigger(fnName).timeBased().everyHours(1).create();
  return { ok: true, handler: fnName, interval: 'everyHours(1)' };
}
