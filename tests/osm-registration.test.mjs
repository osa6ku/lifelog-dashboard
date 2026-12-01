import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { loadFrontendContext, loadGasContext } from './helpers/load-scripts.mjs';

test('3-66 coordinate-bearing vs coordinate-less location badges are visually differentiated in list and detail views', () => {
  const { ctx } = loadFrontendContext();
  const css = fs.readFileSync(path.join(process.cwd(), 'css/style.css'), 'utf8');
  assert.ok(/\.loc-badge\.loc-no-coord\s*\{[^}]*border-style:\s*dashed;/.test(css));

  const withCoord = ctx.renderDiaryLocationBadgeHtml({ name: '秋葉原ダイビル', lat: 35.6992, lng: 139.7721 }, { compact: false });
  assert.ok(withCoord.includes('class="loc-badge"'));
  assert.ok(!withCoord.includes('loc-no-coord'));
  assert.ok(withCoord.includes('📍 秋葉原ダイビル'));

  const noCoordDetail = ctx.renderDiaryLocationBadgeHtml({ name: '欧風カリーM', lat: null, lng: null }, { compact: false });
  assert.ok(noCoordDetail.includes('loc-no-coord'));
  assert.ok(noCoordDetail.includes('🏷️ 欧風カリーM（座標なし）'));
  assert.ok(noCoordDetail.includes('encodeURIComponent') || noCoordDetail.includes('%E6%AC%A7%E9%A2%A8'));

  const noCoordCompact = ctx.renderDiaryLocationBadgeHtml({ name: 'ROYAL KITCHENS!', lat: null, lng: null }, { compact: true });
  assert.ok(noCoordCompact.includes('loc-badge compact loc-no-coord'));
  assert.ok(noCoordCompact.includes('🏷️ROYAL KITCHENS!?'));
});

test('3-66 vendored Leaflet assets exist locally and are listed in index.html and sw.js without CDN dependency', () => {
  const repo = process.cwd();
  assert.ok(fs.existsSync(path.join(repo, 'vendor/leaflet/leaflet.js')));
  assert.ok(fs.existsSync(path.join(repo, 'vendor/leaflet/leaflet.css')));
  const html = fs.readFileSync(path.join(repo, 'index.html'), 'utf8');
  const sw = fs.readFileSync(path.join(repo, 'sw.js'), 'utf8');
  assert.ok(html.includes('./vendor/leaflet/leaflet.js'));
  assert.ok(html.includes('./vendor/leaflet/leaflet.css'));
  assert.ok(sw.includes("'./vendor/leaflet/leaflet.js'"));
  assert.ok(sw.includes("'./vendor/leaflet/leaflet.css'"));
});

test('3-66 unmatched location prompt, 5-category OSM tag mapping, immediate diary coord update, and fault isolation', async () => {
  let confirmCount = 0;
  let confirmAnswer = false;
  const posted = [];
  const { ctx, elements } = loadFrontendContext({
    confirm() {
      confirmCount++;
      return confirmAnswer;
    },
    navigator: {
      geolocation: {
        getCurrentPosition(okCb) {
          okCb({ coords: { latitude: 35.701234, longitude: 139.774567 } });
        },
      },
    },
  });

  // 1) Category -> OSM tag mapping (all 5 categories + optional note)
  assert.deepEqual({ ...ctx.buildOsmTagsForCategory('欧風カリーM', 'レストラン', '') }, { name: '欧風カリーM', amenity: 'restaurant' });
  assert.deepEqual({ ...ctx.buildOsmTagsForCategory('大衆酒場A', '居酒屋', '') }, { name: '大衆酒場A', amenity: 'pub' });
  assert.deepEqual({ ...ctx.buildOsmTagsForCategory('喫茶B', 'カフェ', '') }, { name: '喫茶B', amenity: 'cafe' });
  assert.deepEqual({ ...ctx.buildOsmTagsForCategory('ベーカリーC', 'パン屋', '') }, { name: 'ベーカリーC', shop: 'bakery' });
  assert.deepEqual({ ...ctx.buildOsmTagsForCategory('ROYAL KITCHENS!', 'その他', 'ビル2階') }, { name: 'ROYAL KITCHENS!', note: 'ビル2階' });

  // 2) User declines OSM registration -> conventional name-only location added, modal NOT opened
  elements.set('d-loc', { id: 'd-loc', value: '未ヒット店A', classList: { add() {}, remove() {}, contains: () => false } });
  ctx.addLocationFromInput();
  assert.equal(confirmCount, 1);
  const locsAfterDecline = vm.runInContext('diaryLocations', ctx);
  assert.equal(locsAfterDecline.length, 1);
  assert.equal(locsAfterDecline[0].name, '未ヒット店A');
  assert.equal(locsAfterDecline[0].lat, null);
  assert.equal(Boolean(elements.get('modal-osm-register')?.classList.contains('open')), false);

  // 3) User accepts OSM registration -> modal opens with device GPS coords, confirm updates diary coords even if API fails
  confirmAnswer = true;
  elements.get('d-loc').value = '欧風カリーM';
  ctx.addLocationFromInput();
  assert.equal(confirmCount, 2);
  assert.equal(elements.get('modal-osm-register').classList.contains('open'), true);
  assert.equal(elements.get('osm-reg-name').value, '欧風カリーM');

  elements.get('osm-reg-category').value = 'レストラン';
  elements.get('osm-reg-note').value = 'ランチ訪問';
  ctx.apiPost = async (action, payload) => {
    posted.push({ action, payload });
    throw new Error('offline');
  };
  await ctx.confirmOsmRegisterModal();

  // In edit mode (3-67 cross-review ③), coords update immediately on diary chip while OSM enqueue is deferred until diary Save
  assert.equal(posted.length, 0, 'edit mode must defer OSM enqueue until diary save');
  const locsAfterConfirm = vm.runInContext('diaryLocations', ctx);
  const curry = locsAfterConfirm.find(l => l.name === '欧風カリーM');
  assert.ok(curry && curry.lat === 35.701234 && curry.lng === 139.774567, 'confirmed coords must immediately persist on diary spot');

  // Flushing on diary save attempts enqueue and preserves diary coords even when enqueue fails
  const pending = ctx.takePendingOsmQueueItems();
  assert.equal(pending.length, 1);
  await ctx.flushPendingOsmQueueItems({ items: pending, diaryId: 'd1', diaryDate: '2026-12-01', savedLocations: locsAfterConfirm });
  assert.equal(posted.length, 1);
  assert.equal(posted[0].action, 'enqueueOsmNode');
  assert.equal(posted[0].payload.category, 'レストラン');
});

test('3-67 view-mode coordless menu, badge non-GPS launch, map search, search fallback, and duplicate guard', async () => {
  let gpsCalled = false;
  let openedUrl = '';
  const { ctx, elements } = loadFrontendContext({
    navigator: {
      geolocation: {
        getCurrentPosition() { gpsCalled = true; },
      },
    },
    extraGlobals: {
      open(url) { openedUrl = url; },
    },
  });

  // 1) View-mode coordless badge tap opens menu with Google Maps search option preserved (cross-review ⑤)
  ctx.onCoordlessBadgeTap({ preventDefault() {}, stopPropagation() {} }, '欧風カリーM', 'd10', '2026-12-01', 10);
  assert.equal(elements.get('modal-coordless-menu').classList.contains('open'), true);
  ctx.openCoordlessGoogleMapsSearch();
  assert.ok(openedUrl.includes('google.com/maps/search') && openedUrl.includes(encodeURIComponent('欧風カリーM')));
  assert.equal(elements.get('modal-coordless-menu').classList.contains('open'), false);

  // 2) Opening OSM modal via coordless badge does NOT force device GPS (cross-review ①)
  ctx.apiGet = async (params) => {
    if (params.api === 'osmQueue') return { ok: true, items: [] };
    return { ok: true };
  };
  ctx.onCoordlessBadgeTap({ preventDefault() {}, stopPropagation() {} }, '欧風カリーM', 'd10', '2026-12-01', 10);
  ctx.openOsmRegisterFromCoordlessMenu();
  assert.equal(elements.get('modal-osm-register').classList.contains('open'), true);
  assert.equal(gpsCalled, false, 'badge launch must not force device GPS');

  // 3) Map search box inside OSM modal moves coordinates to searched station/address
  elements.get('osm-reg-map-search').value = '浅草橋駅';
  ctx.searchLocationCandidatesByKeyword = async () => ({
    items: [{ name: '浅草橋駅', lat: 35.6974, lng: 139.7861 }],
    sourceName: 'Nominatim',
    relaxedQuery: '',
  });
  await ctx.searchOsmRegisterMapCenter();
  assert.ok(elements.get('osm-reg-coord-label').textContent.includes('35.697400'));

  // 4) Search fallback button appears when external search has 0 coord hits even if coordless history exists
  ctx.renderLocationSuggestions([{ name: '欧風カリーM', lat: null, lng: null, sub: '🕒 2026-12-01 の履歴' }], { osmFallbackQuery: '欧風カリーM' });
  assert.ok(elements.get('loc-suggestions').innerHTML.includes('新規地点としてOSMに登録する'));

  // 5) Duplicate queued/registered spot guard shows banner and skips double enqueue (cross-review ④)
  ctx.closeOsmRegisterModal();
  ctx.apiGet = async (params) => {
    if (params.api === 'osmQueue') {
      return { ok: true, items: [{ name: '既登録店Z', lat: 35.7123, lng: 139.7789, status: 'done', osmNodeId: '12345' }] };
    }
    return { ok: true };
  };
  await ctx.refreshOsmQueueCache(true);
  ctx.openOsmRegisterModal({ name: '既登録店Z', mode: 'modal', rowNum: null, source: 'badge' });
  assert.equal(elements.get('osm-reg-dup-banner').style.display, 'block');
  assert.ok(elements.get('osm-reg-dup-banner').textContent.includes('OSM登録済み'));
  assert.ok(elements.get('osm-reg-coord-label').textContent.includes('35.712300'));
});

test('3-67 GAS exact-match bulk backfill preserves Column K, prevents duplicate queue rows, and uses www.openstreetmap.org OAuth URL', () => {
  // Diary DB mock with exact match, fullwidth/case mismatch, already-has-coord, and Column K (=IMAGE())
  const diaryRows = [
    ['ID', '日付', '曜日', '時刻', 'タイトル', '本文', '場所', '写真枚数', '写真URL', '写真ID', 'サムネイル', '位置情報JSON'],
    ['d1', '2026-12-01', '火', '12:00', 'ランチ1', 'カレー', '欧風カリーM', 1, 'u1', 'f1', '=IMAGE("keep1")', JSON.stringify([{ name: '欧風カリーM', lat: null, lng: null }])],
    ['d2', '2026-11-20', '金', '12:30', 'ランチ2', 'カレー', '欧風カリーM', 1, 'u2', 'f2', '=IMAGE("keep2")', JSON.stringify([{ name: '欧風カリーM', lat: null, lng: null }])],
    ['d3', '2026-11-10', '火', '12:00', '表記揺れ', 'カレー', '欧風カリーＭ', 0, '', '', '', JSON.stringify([{ name: '欧風カリーＭ', lat: null, lng: null }])],
  ];
  const touchedCols = [];
  const mockDiarySheet = {
    getLastRow: () => diaryRows.length,
    getLastColumn: () => diaryRows[0].length,
    getRange(row, col, numRows = 1, numCols = 1) {
      return {
        getValues() {
          const out = [];
          for (let r = 0; r < numRows; r++) {
            out.push((diaryRows[row - 1 + r] || []).slice(col - 1, col - 1 + numCols));
          }
          return out;
        },
        setValue(v) {
          touchedCols.push(col);
          diaryRows[row - 1][col - 1] = v;
        },
      };
    },
  };

  const queueRows = [
    ['登録日時', 'キューID', '日記ID', '日記日付', 'スポット名', '緯度', '経度', 'カテゴリ', '補足メモ', 'ステータス', 'OSM Node ID', 'Changeset ID', '結果・エラー詳細', '処理日時'],
  ];
  const mockQueueSheet = {
    getLastRow: () => queueRows.length,
    getLastColumn: () => queueRows[0].length,
    appendRow(r) { queueRows.push(r.slice()); },
    getRange(row, col, numRows = 1, numCols = 1) {
      return {
        getValues() {
          const out = [];
          for (let r = 0; r < numRows; r++) {
            out.push((queueRows[row - 1 + r] || []).slice(col - 1, col - 1 + numCols));
          }
          return out;
        },
      };
    },
    setFrozenRows() {},
  };

  const { ctx } = loadGasContext({
    scriptProperties: { OSM_CLIENT_ID: 'my_cid' },
    extraGlobals: {
      Utilities: { formatDate: () => '2026-12-01 21:30:00' },
      SpreadsheetApp: {
        openById: () => ({
          getSheetByName(name) {
            if (name === '日記DB') return mockDiarySheet;
            if (name === 'OSM登録キュー') return mockQueueSheet;
            return null;
          },
          insertSheet: () => mockQueueSheet,
        }),
      },
    },
  });

  // 1) OAuth authorize URL uses www.openstreetmap.org (never api.openstreetmap.org)
  const authUrl = ctx.getOsmAuthorizeUrl();
  assert.ok(authUrl.startsWith('https://www.openstreetmap.org/oauth2/authorize?'));

  // 2) Duplicate enqueue guard
  const q1 = ctx.enqueueOsmNode_({ name: '欧風カリーM', lat: 35.7012, lng: 139.7745, category: 'レストラン' });
  const q2 = ctx.enqueueOsmNode_({ name: '欧風カリーM', lat: 35.7012, lng: 139.7745, category: 'レストラン' });
  assert.equal(q1.alreadyExists, false);
  assert.equal(q2.alreadyExists, true);
  assert.equal(queueRows.length, 2, 'duplicate spot must not append a second queue row');

  // 3) Exact-match coordless discovery excludes fullwidth '欧風カリーＭ'
  const found = ctx.findCoordlessDiariesByExactName_('欧風カリーM');
  assert.equal(found.entries.length, 2);
  assert.deepEqual(Array.from(found.entries.map(e => e.id).sort()), ['d1', 'd2']);

  // 4) Bulk backfill respects per-entry targetDiaryIds exclusion & NEVER touches Column K (col 11)
  const bf = ctx.backfillSameNameSpotCoords_({ spotName: '欧風カリーM', lat: 35.7012, lng: 139.7745, targetDiaryIds: ['d2'] });
  assert.equal(bf.updatedCount, 1);
  assert.deepEqual(Array.from(bf.updatedIds), ['d2']);
  assert.equal(diaryRows[1][10], '=IMAGE("keep1")');
  assert.equal(diaryRows[2][10], '=IMAGE("keep2")');
  assert.ok(!touchedCols.includes(11), 'Column K must never be touched');
  assert.equal(JSON.parse(diaryRows[1][11])[0].lat, null, 'excluded d1 must remain unchanged');
  assert.equal(JSON.parse(diaryRows[2][11])[0].lat, 35.7012, 'selected d2 must receive coords');
  assert.equal(JSON.parse(diaryRows[3][11])[0].lat, null, 'fullwidth mismatch d3 must remain unchanged');

  // 5) Setup doc contains O/0 visual caution
  const docMd = fs.readFileSync(path.join(process.cwd(), 'docs/OSM_OAUTH_SETUP.md'), 'utf8');
  assert.ok(docMd.includes('`O`') && docMd.includes('`0`'));
});

test('3-66 GAS Osm.gs enqueues, skips nearby duplicates, creates 1-item-1-changeset nodes, and stops on 401/403 auth error', () => {
  const queueRows = [
    ['登録日時', 'キューID', '日記ID', '日記日付', 'スポット名', '緯度', '経度', 'カテゴリ', '補足メモ', 'ステータス', 'OSM Node ID', 'Changeset ID', '結果・エラー詳細', '処理日時'],
  ];
  const mockQueueSheet = {
    getLastRow: () => queueRows.length,
    getLastColumn: () => queueRows[0].length,
    appendRow(r) { queueRows.push(r.slice()); },
    getRange(row, col, numRows, numCols) {
      return {
        getValues() {
          const out = [];
          for (let r = 0; r < numRows; r++) {
            out.push((queueRows[row - 1 + r] || []).slice(col - 1, col - 1 + numCols));
          }
          return out;
        },
        setValues(vals) {
          for (let r = 0; r < vals.length; r++) {
            for (let c = 0; c < vals[r].length; c++) {
              queueRows[row - 1 + r][col - 1 + c] = vals[r][c];
            }
          }
        },
      };
    },
    setFrozenRows() {},
  };

  const fetchCalls = [];
  let authFailMode = false;
  const { ctx } = loadGasContext({
    scriptProperties: {
      OSM_ACCESS_TOKEN: 'tok_valid',
      OSM_CLIENT_ID: 'cid',
      OSM_CLIENT_SECRET: 'csec',
    },
    extraGlobals: {
      Utilities: {
        formatDate: () => '2026-12-01 20:30:00',
      },
      SpreadsheetApp: {
        openById: () => ({
          getSheetByName(name) {
            if (name === 'OSM登録キュー') return mockQueueSheet;
            return null;
          },
          insertSheet() { return mockQueueSheet; },
        }),
      },
      UrlFetchApp: {
        fetch(url, opts) {
          fetchCalls.push({ url, method: opts && opts.method, payload: opts && opts.payload });
          if (url.includes('overpass-api.de')) {
            const q = String((opts && opts.payload && opts.payload.data) || '');
            // Existing duplicate near 35.7000
            if (q.includes('35.7,')) {
              return {
                getResponseCode: () => 200,
                getContentText: () => JSON.stringify({
                  elements: [{ type: 'node', id: 999888, tags: { name: '既存カフェ' } }],
                }),
              };
            }
            return { getResponseCode: () => 200, getContentText: () => JSON.stringify({ elements: [] }) };
          }
          if (url.includes('/api/0.6/changeset/create')) {
            if (authFailMode) return { getResponseCode: () => 401, getContentText: () => 'Unauthorized' };
            return { getResponseCode: () => 200, getContentText: () => '55501' };
          }
          if (url.includes('/api/0.6/node/create')) {
            return { getResponseCode: () => 200, getContentText: () => '77701' };
          }
          if (url.includes('/close')) {
            return { getResponseCode: () => 200, getContentText: () => '' };
          }
          return { getResponseCode: () => 404, getContentText: () => '' };
        },
      },
    },
  });

  // 1) Enqueue 2 items (1 duplicate, 1 brand new)
  const r1 = ctx.enqueueOsmNode_({ diaryId: 'd1', diaryDate: '2026-12-01', name: '既存カフェ', lat: 35.7000, lng: 139.7700, category: 'カフェ', note: '' });
  const r2 = ctx.enqueueOsmNode_({ diaryId: 'd2', diaryDate: '2026-12-01', name: '欧風カリーM', lat: 35.7012, lng: 139.7745, category: 'レストラン', note: '' });
  assert.equal(r1.ok, true);
  assert.equal(r2.ok, true);
  assert.equal(queueRows.length, 3);

  // 2) Process queue -> row 1 skipped_duplicate, row 2 created with 1 changeset + closed
  const summary = ctx.processOsmRegistrationQueue();
  assert.equal(summary.ok, true);
  assert.equal(summary.skipped, 1);
  assert.equal(summary.created, 1);
  assert.equal(queueRows[1][9], 'skipped_duplicate');
  assert.equal(queueRows[1][10], 'node/999888');
  assert.equal(queueRows[2][9], 'done');
  assert.equal(queueRows[2][10], '77701');
  assert.equal(queueRows[2][11], '55501');

  const nodeCreateCall = fetchCalls.find(c => c.url.includes('/api/0.6/node/create'));
  assert.ok(nodeCreateCall && nodeCreateCall.payload.includes('k="amenity" v="restaurant"'));
  const csCreateCall = fetchCalls.find(c => c.url.includes('/api/0.6/changeset/create'));
  assert.ok(csCreateCall && csCreateCall.payload.includes('ピン位置調整・カテゴリ選択'));
  assert.ok(fetchCalls.some(c => c.url.includes('/api/0.6/changeset/55501/close')));

  // 3) Auth 401 stop guard: enqueue 2 more, simulate 401 -> marks 1st auth_error and stops before 2nd
  ctx.enqueueOsmNode_({ name: '新店舗1', lat: 35.71, lng: 139.78, category: 'パン屋' });
  ctx.enqueueOsmNode_({ name: '新店舗2', lat: 35.72, lng: 139.79, category: '居酒屋' });
  authFailMode = true;
  const authSummary = ctx.processOsmRegistrationQueue();
  assert.equal(authSummary.stoppedByAuth, true);
  assert.equal(queueRows[3][9], 'auth_error');
  assert.equal(queueRows[4][9], 'pending', 'remaining pending row must not be processed after auth error stop');
});
