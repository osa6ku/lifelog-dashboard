import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { loadGasContext, loadFrontendContext } from './helpers/load-scripts.mjs';

function makeSheetMock(initialRows = []) {
  const grid = initialRows.map(r => r.slice());
  return {
    grid,
    getLastRow() { return grid.length; },
    getLastColumn() {
      return grid.reduce((m, r) => Math.max(m, r.length), 0);
    },
    getRange(row, col, numRows = 1, numCols = 1) {
      return {
        getValue() {
          const r = grid[row - 1];
          return r && r[col - 1] !== undefined ? r[col - 1] : '';
        },
        getValues() {
          const out = [];
          for (let i = 0; i < numRows; i++) {
            const src = grid[row - 1 + i] || [];
            const line = [];
            for (let j = 0; j < numCols; j++) {
              line.push(src[col - 1 + j] !== undefined ? src[col - 1 + j] : '');
            }
            out.push(line);
          }
          return out;
        },
        setValue(v) {
          while (grid.length < row) grid.push([]);
          const target = grid[row - 1];
          while (target.length < col) target.push('');
          target[col - 1] = v;
        },
        setValues(vals) {
          for (let i = 0; i < vals.length; i++) {
            while (grid.length < row + i) grid.push([]);
            const target = grid[row - 1 + i];
            for (let j = 0; j < vals[i].length; j++) {
              while (target.length < col + j) target.push('');
              target[col - 1 + j] = vals[i][j];
            }
          }
        },
        setNumberFormat() {},
      };
    },
    appendRow(arr) {
      grid.push(arr.slice());
    },
    deleteRows(startRow, count) {
      grid.splice(startRow - 1, count);
    },
  };
}

function createCheckinGasHarness(opts = {}) {
  const diaryHeaders = [
    'ID', '日付', '曜日', '時刻', 'タイトル', '本文', '場所',
    '写真枚数', '写真ファイル名', '写真URL', 'サムネイル(IMAGE)', '年別Doc URL', 'データソース',
    '食事区分', '推定カロリー(kcal)', '栄養バランス(PFC・所見)', '位置情報JSON',
    '更新日時', '画像撮影日時JSON', '睡眠運動JSON',
  ];
  const diarySheet = makeSheetMock([diaryHeaders, ...(opts.diaryRows || [])]);
  const mealSheet = makeSheetMock([['ID', '日付', '食事区分', '料理名']]);
  const sheets = new Map([
    ['日記DB', diarySheet],
    ['食事記録DB', mealSheet],
  ]);
  if (opts.txRows) {
    sheets.set('checkin_tx', makeSheetMock([['id', 'received_at', 'date_key', 'status'], ...opts.txRows]));
  }

  let lockAcquired = 0;
  let lockReleased = 0;
  const lockShouldSucceed = opts.lockShouldSucceed !== false;

  const ssMock = {
    getSheetByName(name) { return sheets.get(name) || null; },
    insertSheet(name) {
      const sh = makeSheetMock([]);
      sheets.set(name, sh);
      return sh;
    },
    getSpreadsheetTimeZone() { return 'Asia/Tokyo'; },
  };

  const { ctx } = loadGasContext({
    scriptProperties: opts.scriptProperties || {},
    extraGlobals: {
      SpreadsheetApp: {
        openById() { return ssMock; },
      },
      LockService: {
        getScriptLock() {
          return {
            tryLock() {
              if (!lockShouldSucceed) return false;
              lockAcquired++;
              return true;
            },
            releaseLock() { lockReleased++; },
          };
        },
      },
      ContentService: {
        MimeType: { JSON: 'application/json' },
        createTextOutput(text) {
          return {
            _text: text,
            setMimeType() { return this; },
            getContent() { return this._text; },
          };
        },
      },
      Utilities: {
        formatDate(date, _tz, fmt) {
          const jst = new Date(date.getTime() + 9 * 3600 * 1000);
          const pad = (n, w = 2) => String(n).padStart(w, '0');
          return fmt
            .replace('yyyy', pad(jst.getUTCFullYear(), 4))
            .replace('MM', pad(jst.getUTCMonth() + 1))
            .replace('dd', pad(jst.getUTCDate()))
            .replace('HH', pad(jst.getUTCHours()))
            .replace('mm', pad(jst.getUTCMinutes()))
            .replace('ss', pad(jst.getUTCSeconds()));
        },
      },
    },
  });

  function postJson(obj) {
    const out = ctx.doPost({ postData: { contents: JSON.stringify(obj) } });
    return JSON.parse(out.getContent());
  }

  return {
    ctx,
    postJson,
    diarySheet,
    mealSheet,
    getTxSheet: () => sheets.get('checkin_tx') || null,
    getLockStats: () => ({ lockAcquired, lockReleased }),
  };
}

test('3-88 checkin validates UUID v4, tag, ISO8601 timestamp with TZ, and lat/lon bounds including (0,0)', () => {
  const { postJson } = createCheckinGasHarness();
  const base = {
    action: 'checkin',
    id: '550e8400-e29b-41d4-a716-446655440000',
    timestamp: '2026-12-25T09:21:00+09:00',
    lat: 35.6812,
    lon: 139.7671,
    tag: '出勤',
  };

  // Invalid UUID
  assert.equal(postJson({ ...base, id: 'not-a-uuid' }).status, 400);
  assert.equal(postJson({ ...base, id: '' }).status, 400);
  // Missing tag
  assert.equal(postJson({ ...base, tag: '   ' }).status, 400);
  // Missing timezone / invalid date / invalid TZ offset
  assert.equal(postJson({ ...base, timestamp: '2026-12-25T09:21:00' }).status, 400);
  assert.equal(postJson({ ...base, timestamp: '2026-02-30T09:21:00+09:00' }).status, 400);
  assert.equal(postJson({ ...base, timestamp: '2026-12-25T09:21:00+25:00' }).status, 400);
  assert.equal(postJson({ ...base, timestamp: 'invalid' }).status, 400);
  // Invalid lat/lon and (0, 0)
  assert.equal(postJson({ ...base, lat: 0, lon: 0 }).status, 400);
  assert.equal(postJson({ ...base, lat: 91, lon: 139.7 }).status, 400);
  assert.equal(postJson({ ...base, lat: 35.6, lon: -181 }).status, 400);
  assert.equal(postJson({ ...base, lat: null, lon: 139.7 }).status, 400);
  assert.equal(postJson({ ...base, lat: true, lon: 139.7 }).status, 400);
});

test('3-88 checkin enforces CHECKIN_TOKEN when configured, allows open mode when unset, and handles lock timeout', () => {
  const locked = createCheckinGasHarness({ lockShouldSucceed: false });
  const resLock = locked.postJson({
    action: 'checkin',
    id: '550e8400-e29b-41d4-a716-446655440001',
    timestamp: '2026-12-25T09:21:00+09:00',
    lat: 35.6812,
    lon: 139.7671,
    tag: '出勤',
  });
  assert.equal(resLock.ok, false);
  assert.equal(resLock.status, 503);

  const authed = createCheckinGasHarness({ scriptProperties: { CHECKIN_TOKEN: 'secret-tok-123' } });
  const base = {
    action: 'checkin',
    id: '550e8400-e29b-41d4-a716-446655440002',
    timestamp: '2026-12-25T09:21:00+09:00',
    lat: 35.6812,
    lon: 139.7671,
    tag: '出勤',
  };
  const noTok = authed.postJson(base);
  assert.equal(noTok.ok, false);
  assert.equal(noTok.status, 401);

  const wrongTok = authed.postJson({ ...base, token: 'wrong' });
  assert.equal(wrongTok.ok, false);
  assert.equal(wrongTok.status, 401);

  const okTok = authed.postJson({ ...base, token: 'secret-tok-123' });
  assert.equal(okTok.ok, true);
  assert.equal(okTok.duplicate, false);
  assert.equal(okTok.entryDate, '2026-12-25');
});

test('3-88 checkin creates bodyless location-only diary entry on new date, converts UTC to JST, and does not touch meal DB', () => {
  const { postJson, diarySheet, mealSheet, getTxSheet, getLockStats } = createCheckinGasHarness();
  const res = postJson({
    action: 'checkin',
    id: '550e8400-e29b-41d4-a716-446655440010',
    timestamp: '2026-12-24T23:30:00Z', // 2026-12-25 08:30 JST
    lat: 35.6812,
    lon: 139.7671,
    tag: '外食',
  });

  assert.deepEqual(res, { ok: true, duplicate: false, entryDate: '2026-12-25' });
  assert.equal(diarySheet.grid.length, 2);
  const row = diarySheet.grid[1];
  assert.equal(row[1], '2026-12-25');
  assert.equal(row[3], '08:30');
  assert.equal(row[4], ''); // title empty
  assert.equal(row[5], ''); // body empty
  assert.equal(row[6], '外食');
  assert.equal(row[7], 0);
  assert.equal(row[12], 'checkin');
  // 食事区分・カロリー・栄養列は空のまま
  assert.equal(row[13], '');
  assert.equal(row[14], '');
  assert.equal(row[15], '');
  assert.equal(mealSheet.grid.length, 1); // 食事DB未変更

  const locs = JSON.parse(row[16]);
  assert.equal(locs.length, 1);
  assert.equal(locs[0].name, '外食');
  assert.equal(locs[0].lat, 35.6812);
  assert.equal(locs[0].lng, 139.7671);
  assert.equal(locs[0].time, '08:30');
  assert.equal(locs[0].timestamp, '2026-12-25T08:30:00+09:00');
  assert.ok(locs[0].receivedAt && locs[0].receivedAt.endsWith('+09:00'));

  const txSheet = getTxSheet();
  assert.ok(txSheet);
  assert.equal(txSheet.grid.length, 2);
  assert.equal(txSheet.grid[1][0], '550e8400-e29b-41d4-a716-446655440010');
  assert.equal(txSheet.grid[1][2], '2026-12-25');
  assert.equal(txSheet.grid[1][3], 'ok');
  assert.deepEqual(getLockStats(), { lockAcquired: 1, lockReleased: 1 });
});

test('3-88 checkin merges into existing diary chronologically, deduplicates same-tag within 10min keeping earlier time, and preserves body/photos/nutrition', () => {
  const cellImageStub = { valueType: 'IMAGE' };
  const existingRow = [
    101, '2026-12-25', '金', '12:00', 'ランチ日記', '美味しいパスタを食べた', '渋谷カフェ',
    1, '2026-12-25_lunch.jpg', 'https://drive.google.com/file/d/img123/view', cellImageStub,
    'https://docs.google.com/document/d/doc2026/edit', 'webapp_entry',
    '昼食', 650, 'P:25g F:20g C:80g | バランス良',
    JSON.stringify([{ name: '渋谷カフェ', lat: 35.658, lng: 139.7016, time: '12:00' }]),
    '2026-12-25 12:05:00', '["2026-12-25 12:00:00"]', '',
  ];

  const { postJson, diarySheet, getTxSheet } = createCheckinGasHarness({ diaryRows: [existingRow] });

  // 1) 09:21 出勤 -> 12:00 の前に昇順挿入
  const r1 = postJson({
    action: 'checkin',
    id: '550e8400-e29b-41d4-a716-446655440101',
    timestamp: '2026-12-25T09:21:00+09:00',
    lat: 35.6812,
    lon: 139.7671,
    tag: '出勤',
  });
  assert.deepEqual(r1, { ok: true, duplicate: false, entryDate: '2026-12-25' });

  // 2) 同一 id 再送（日跨ぎでも）-> duplicate: true で二重登録しない
  const r1Dup = postJson({
    action: 'checkin',
    id: '550e8400-e29b-41d4-a716-446655440101',
    timestamp: '2026-12-26T00:05:00+09:00',
    lat: 35.6812,
    lon: 139.7671,
    tag: '出勤',
  });
  assert.deepEqual(r1Dup, { ok: true, duplicate: true, entryDate: '2026-12-25' });

  // 3) 別 id で同一タグ・7分後（10分以内）-> 重複タップ統合（先の時刻 09:21 を残す）
  const r2Near = postJson({
    action: 'checkin',
    id: '550e8400-e29b-41d4-a716-446655440102',
    timestamp: '2026-12-25T09:28:00+09:00',
    lat: 35.6813,
    lon: 139.7672,
    tag: '出勤',
  });
  assert.deepEqual(r2Near, { ok: true, duplicate: false, entryDate: '2026-12-25' });

  // 4) 別 id で 18:45 帰宅 -> 末尾に追加
  const r3 = postJson({
    action: 'checkin',
    id: '550e8400-e29b-41d4-a716-446655440103',
    timestamp: '2026-12-25T18:45:00+09:00',
    lat: 35.6123,
    lon: 139.6345,
    tag: '帰宅',
  });
  assert.deepEqual(r3, { ok: true, duplicate: false, entryDate: '2026-12-25' });

  const row = diarySheet.grid[1];
  // 本文・タイトル・写真・CellImage・栄養列が一切変わっていないこと
  assert.equal(row[4], 'ランチ日記');
  assert.equal(row[5], '美味しいパスタを食べた');
  assert.equal(row[7], 1);
  assert.equal(row[8], '2026-12-25_lunch.jpg');
  assert.equal(row[9], 'https://drive.google.com/file/d/img123/view');
  assert.equal(row[10], cellImageStub);
  assert.equal(row[13], '昼食');
  assert.equal(row[14], 650);
  assert.equal(row[15], 'P:25g F:20g C:80g | バランス良');

  // 位置チップが時刻昇順で3件（出勤は重複タップ統合され 09:21 が維持）
  assert.equal(row[6], '出勤\n渋谷カフェ\n帰宅');
  const locs = JSON.parse(row[16]);
  assert.deepEqual(locs.map(l => `${l.time} ${l.name}`), ['09:21 出勤', '12:00 渋谷カフェ', '18:45 帰宅']);
  assert.equal(getTxSheet().grid.length, 4); // header + 3 distinct ids
});

test('3-88 location-only entry created by checkin renders cleanly in card, detail view, and timeline without undefined/null (3-87 regression)', () => {
  const { ctx, elements } = loadFrontendContext({
    extraGlobals: {
      IntersectionObserver: class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    },
  });

  const listEl = ctx.document.getElementById('diary-list');
  listEl.querySelectorAll = () => [];
  const detailEl = ctx.document.getElementById('detail-body');
  detailEl.querySelectorAll = () => [];
  detailEl.querySelector = () => null;

  vm.runInContext(`
    diaryData = [{
      row: 2,
      id: 999,
      date: '2026-12-25',
      weekday: '金',
      time: '09:21',
      title: '',
      body: '',
      location: '出勤',
      locations: [{ name: '出勤', lat: 35.6812, lng: 139.7671, time: '09:21', source: 'checkin' }],
      imageCount: 0,
      imageIds: [],
      imageUrls: [],
      updatedAt: '2026-12-25 09:21:05',
    }];
    mealData = [];
  `, ctx);

  const checkinEntry = vm.runInContext('diaryData[0]', ctx);
  const cardHtml = ctx.buildDiaryCardHtml(checkinEntry);
  assert.ok(cardHtml.includes('出勤'), 'card should show checkin tag');
  assert.ok(!cardHtml.includes('card-summary'), 'bodyless card must omit card-summary');
  assert.ok(!cardHtml.includes('undefined') && !cardHtml.includes('null'), 'card must not contain undefined/null');

  ctx.renderDiaryDetailView(checkinEntry);
  const detailHtml = elements.get('diary-detail-view').innerHTML;
  assert.ok(detailHtml.includes('出勤'), 'detail view should show checkin tag');
  assert.ok(!detailHtml.includes('detail-body'), 'bodyless detail must omit detail-body');
  assert.ok(!detailHtml.includes('undefined') && !detailHtml.includes('null'), 'detail must not contain undefined/null');

  const timeline = ctx.buildDiaryTimelineModel(checkinEntry.locations);
  assert.equal(timeline.hasLocations, true);
  assert.equal(timeline.stays.length, 1);
  assert.equal(timeline.stays[0].name, '出勤');
  assert.equal(timeline.stays[0].startTime, '09:21');
  assert.equal(timeline.stays[0].hasCoord, true);
});
