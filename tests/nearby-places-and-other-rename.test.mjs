import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { loadFrontendContext, loadGasContext } from './helpers/load-scripts.mjs';

function makeMockSheet(rows) {
  return {
    getLastRow: () => rows.length,
    getLastColumn: () => rows.reduce((m, r) => Math.max(m, r.length), 0),
    getRange(row, col, numRows = 1, numCols = 1) {
      return {
        getValue: () => (rows[row - 1] ? rows[row - 1][col - 1] ?? '' : ''),
        getDisplayValues() {
          const out = [];
          for (let r = 0; r < numRows; r++) {
            out.push([String((rows[row - 1 + r] && rows[row - 1 + r][col - 1]) || '')]);
          }
          return out;
        },
        getValues() {
          const out = [];
          for (let r = 0; r < numRows; r++) {
            const line = rows[row - 1 + r] || [];
            const slice = [];
            for (let c = 0; c < numCols; c++) slice.push(line[col - 1 + c] ?? '');
            out.push(slice);
          }
          return out;
        },
      };
    },
  };
}

test('3-89 GAS ?api=nearbyPlaces: auth, validation, 300m radius, limit 5, chain-store dedup, and contract', () => {
  // Query center: Tokyo Station area (35.6812, 139.7671)
  const presetRows = [
    ['場所名', 'アイコン', '緯度', '経度'],
    ['自宅', '🏠', 35.68125, 139.76715],       // ~7m
    [' 自宅 ', '🏠', 35.6816, 139.7671],        // ~44m (same name within 300m -> deduped to closer ~7m)
    ['遠い場所', '📍', 35.6900, 139.7671],       // ~978m (>300m -> excluded)
    ['その他', '📍', 35.68121, 139.76711],       // excluded placeholder
  ];
  const diaryRows = [
    [
      'ID', '日付', '曜日', '時刻', 'タイトル', '本文', '場所',
      '写真枚数', '写真ファイル名', '写真URL', 'サムネイル(IMAGE)', '年別Doc URL', 'データソース',
      '食事区分', '推定カロリー(kcal)', '栄養バランス(PFC・所見)', '位置情報JSON',
    ],
    [
      1, '2026-12-25', '金', '12:00', 'ランチ', '本文', '', 0, '', '', '', '', 'webapp_entry', '', '', '',
      JSON.stringify([
        // Two chain branches 400m apart (each 200m from center: north +0.0018 deg, south -0.0018 deg) -> MUST BOTH BE KEPT!
        { name: 'まるや本店', lat: 35.6830, lng: 139.7671, time: '12:00' }, // ~200m N
        { name: 'まるや本店', lat: 35.6794, lng: 139.7671, time: '18:00' }, // ~200m S (400m from N branch)
        { name: 'カフェA', lat: 35.6815, lng: 139.7671, time: '14:00' },    // ~33m
        { name: 'カフェB', lat: 35.6818, lng: 139.7671, time: '15:00' },    // ~67m
        { name: 'カフェC', lat: 35.6820, lng: 139.7671, time: '16:00' },    // ~89m
        { name: 'カフェD', lat: 35.6835, lng: 139.7671, time: '17:00' },    // ~256m (6th -> capped by limit 5)
      ]),
    ],
  ];

  const presetSheet = makeMockSheet(presetRows);
  const diarySheet = makeMockSheet(diaryRows);
  const props = { CHECKIN_TOKEN: 'secret-token-389' };

  const { ctx } = loadGasContext({
    extraGlobals: {
      ContentService: {
        MimeType: { JSON: 'application/json' },
        createTextOutput: (text) => ({ _text: text, setMimeType() { return this; } }),
      },
      PropertiesService: {
        getScriptProperties: () => ({
          getProperty: (k) => (Object.prototype.hasOwnProperty.call(props, k) ? props[k] : null),
        }),
      },
      SpreadsheetApp: {
        openById: () => ({
          getSpreadsheetTimeZone: () => 'Asia/Tokyo',
          getSheetByName: (name) => {
            if (name === '場所プリセット') return presetSheet;
            if (name === '日記DB') return diarySheet;
            return null;
          },
        }),
      },
    },
  });

  // 1) Auth: missing or invalid token -> 401
  const noTok = JSON.parse(ctx.doGet({ parameter: { api: 'nearbyPlaces', lat: '35.6812', lon: '139.7671' } })._text);
  assert.equal(noTok.ok, false);
  assert.equal(noTok.status, 401);

  const badTok = JSON.parse(ctx.doGet({ parameter: { api: 'nearbyPlaces', lat: '35.6812', lon: '139.7671', token: 'wrong' } })._text);
  assert.equal(badTok.ok, false);
  assert.equal(badTok.status, 401);

  // 2) Validation: invalid range & (0,0) -> 400
  const zeroCoord = JSON.parse(ctx.doGet({ parameter: { api: 'nearbyPlaces', lat: '0', lon: '0', token: 'secret-token-389' } })._text);
  assert.equal(zeroCoord.ok, false);
  assert.equal(zeroCoord.status, 400);

  const outRange = JSON.parse(ctx.doGet({ parameter: { api: 'nearbyPlaces', lat: '95', lon: '139.76', token: 'secret-token-389' } })._text);
  assert.equal(outRange.ok, false);
  assert.equal(outRange.status, 400);

  // 3) Valid query: returns <= 5 items sorted by distance_m asc, dedupes nearby same-name, excludes その他 & >300m
  const okRes = JSON.parse(ctx.doGet({ parameter: { api: 'nearbyPlaces', lat: '35.6812', lon: '139.7671', token: 'secret-token-389' } })._text);
  assert.equal(okRes.ok, true);
  assert.equal(okRes.status, 200);
  assert.equal(okRes.places.length, 5);
  assert.equal(okRes.places[0].name, '自宅');
  assert.equal(okRes.places.filter(p => p.name === '自宅').length, 1, 'Same-name within 300m should dedupe to closest');
  assert.equal(okRes.places.some(p => p.name === 'その他'), false, 'その他 should be excluded');
  assert.equal(okRes.places.some(p => p.name === '遠い場所'), false, '>300m place should be excluded');
  for (let i = 1; i < okRes.places.length; i++) {
    assert.ok(okRes.places[i - 1].distance_m <= okRes.places[i].distance_m, 'Must be sorted by distance_m ascending');
  }
  for (const p of okRes.places) {
    assert.equal(typeof p.name, 'string');
    assert.equal(typeof p.lat, 'number');
    assert.equal(typeof p.lon, 'number');
    assert.equal(typeof p.distance_m, 'number');
  }

  // 4) Chain-store test: two same-name branches > 300m apart both within 300m of query point are BOTH kept
  // Place query at 35.6812, 139.7671 with only the two まるや本店 branches (200m N and 200m S = 400m apart)
  presetRows.splice(1); // clear presets
  diaryRows[1][16] = JSON.stringify([
    { name: 'まるや本店', lat: 35.6830, lng: 139.7671 },
    { name: 'まるや本店', lat: 35.6794, lng: 139.7671 },
  ]);
  const chainRes = JSON.parse(ctx.doGet({ parameter: { api: 'nearbyPlaces', lat: '35.6812', lon: '139.7671', token: 'secret-token-389' } })._text);
  assert.equal(chainRes.ok, true);
  assert.equal(chainRes.places.length, 2, 'Chain branches >300m apart must NOT be merged');
});

test('3-89 PWA: only その他 chip shows rename button, preserves lat/lng/time on rename (modal & inline), and uses IME guard', () => {
  const html = fs.readFileSync(path.join(process.cwd(), 'index.html'), 'utf8');
  assert.ok(html.includes('id="modal-rename-other-loc"'), 'Rename modal should exist in index.html');
  assert.ok(
    html.includes('id="rename-other-loc-input"') && html.includes('isPlainEnterKey(event,this)'),
    'Rename input should use 3-57 common IME guard'
  );

  const { ctx, elements } = loadFrontendContext();
  vm.runInContext(`
    serverLocationPresets = [{ name: '自宅', lat: 35.68, lng: 139.76 }, { name: '丸の内カフェ', lat: 35.681, lng: 139.767 }];
    serverLocationHistory = [{ name: 'スターバックス東京', lat: 35.682, lng: 139.768 }, { name: 'その他', lat: 35.68, lng: 139.76 }];
    diaryLocations = [
      { name: '自宅', lat: 35.68, lng: 139.76, time: '08:00' },
      { name: 'その他', lat: 35.6812, lng: 139.7671, time: '12:30' },
      { name: '会社', lat: 35.69, lng: 139.77, time: '09:00' },
    ];
    inlineDiaryLocations = [
      { name: '会社', lat: 35.69, lng: 139.77, time: '09:00' },
      { name: 'その他', lat: 35.6855, lng: 139.7711, time: '18:15' },
    ];
  `, ctx);

  // 1) Modal chips: only その他 gets the rename button
  ctx.renderLocationChips();
  const modalChipsHtml = elements.get('d-loc-chips').innerHTML;
  const modalRenameBtns = modalChipsHtml.match(/class="loc-rename-other-btn"/g) || [];
  assert.equal(modalRenameBtns.length, 1, 'Only その他 chip should have rename button in modal');
  assert.ok(modalChipsHtml.includes("openRenameOtherLocationModal('modal', 1)"));

  // 2) Inline chips: only その他 gets the rename button
  const inlineHtml = ctx.buildInlineLocChipsHtml(42);
  const inlineRenameBtns = inlineHtml.match(/class="loc-rename-other-btn"/g) || [];
  assert.equal(inlineRenameBtns.length, 1, 'Only その他 chip should have rename button in inline edit');
  assert.ok(inlineHtml.includes("openRenameOtherLocationModal('inline', 1, 42)"));

  // 3) Rename その他 in modal via free text -> preserves lat, lng, time
  ctx.openRenameOtherLocationModal('modal', 1);
  const candHtml = elements.get('rename-other-loc-candidates').innerHTML;
  assert.ok(candHtml.includes('丸の内カフェ') && candHtml.includes('スターバックス東京'));
  assert.equal(candHtml.includes('その他'), false, 'Candidates must exclude その他');

  elements.get('rename-other-loc-input').value = '新規ラーメン店';
  const okModal = ctx.confirmRenameOtherLocation();
  assert.equal(okModal, true);
  const updatedModalLoc = vm.runInContext('diaryLocations[1]', ctx);
  assert.equal(updatedModalLoc.name, '新規ラーメン店');
  assert.equal(updatedModalLoc.lat, 35.6812);
  assert.equal(updatedModalLoc.lng, 139.7671);
  assert.equal(updatedModalLoc.time, '12:30');
  // Other chips untouched
  assert.equal(vm.runInContext('diaryLocations[0].name', ctx), '自宅');
  assert.equal(vm.runInContext('diaryLocations[2].name', ctx), '会社');

  // 4) Rename その他 in inline edit via candidate selection -> preserves lat, lng, time
  ctx.openRenameOtherLocationModal('inline', 1, 42);
  ctx.selectRenameOtherLocationCandidate('丸の内カフェ');
  const updatedInlineLoc = vm.runInContext('inlineDiaryLocations[1]', ctx);
  assert.equal(updatedInlineLoc.name, '丸の内カフェ');
  assert.equal(updatedInlineLoc.lat, 35.6855);
  assert.equal(updatedInlineLoc.lng, 139.7711);
  assert.equal(updatedInlineLoc.time, '18:15');
});
