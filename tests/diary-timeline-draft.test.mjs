import test from 'node:test';
import assert from 'node:assert/strict';
import { loadFrontendContext, loadGasContext } from './helpers/load-scripts.mjs';

test('3-75 Timeline pure generator: sort, consecutive stay merge, move durations (0m/<60m/>=60m), untimed tail, invalid time fallback, and coordless spots', () => {
  const { ctx } = loadFrontendContext();

  // Empty / 0 locations -> empty text, hasLocations=false
  const emptyRes = ctx.generateDiaryTimelineDraft([]);
  assert.equal(emptyRes.hasLocations, false);
  assert.equal(emptyRes.text, '');

  // Single location -> stay only, no move line
  const singleRes = ctx.generateDiaryTimelineDraft([{ name: 'カフェA', lat: null, lng: null, time: '10:52' }]);
  assert.equal(singleRes.hasLocations, true);
  assert.equal(singleRes.text, '10:52 カフェAに滞在');

  // Complex case:
  // - out of order times (12:15, 09:00, 09:30, 10:45, 10:45)
  // - consecutive normalized same-name stay ('東京駅' + ' 東京駅 ' at 09:00 and 09:30 -> 09:00〜09:30)
  // - >=60m move (09:30 -> 10:45 = 75m = 1時間15分)
  // - 0m move (10:45 公園A -> 10:45 公園B -> omit duration parens)
  // - <60m move (10:45 -> 11:12 = 27分)
  // - invalid time ('25:99', 'abc') & missing time -> untimed tail in original order
  // - coordless spots included
  const complexRes = ctx.generateDiaryTimelineDraft([
    { name: 'レストランC', lat: null, lng: null, time: '11:12' },
    { name: '公園A', lat: 35.1, lng: 139.1, time: '10:45' },
    { name: '壊れた時刻店', lat: null, lng: null, time: '25:99' },
    { name: '東京駅', lat: 35.68, lng: 139.76, time: '09:00' },
    { name: '公園B', lat: 35.2, lng: 139.2, time: '10:45' },
    { name: ' 東京駅  ', lat: 35.68, lng: 139.76, time: '09:30' },
    { name: '時刻なし店', lat: null, lng: null },
    { name: '文字列壊れ店', lat: null, lng: null, time: 'abc' },
  ]);

  assert.equal(complexRes.text, [
    '09:00〜09:30 東京駅に滞在',
    '09:30 東京駅から公園Aへ移動（1時間15分）',
    '10:45 公園Aに滞在',
    '10:45 公園Aから公園Bへ移動',
    '10:45 公園Bに滞在',
    '10:45 公園BからレストランCへ移動（27分）',
    '11:12 レストランCに滞在',
    '・壊れた時刻店（時刻なし）',
    '・時刻なし店（時刻なし）',
    '・文字列壊れ店（時刻なし）',
  ].join('\n'));
});

test('3-75 Default location time rule (today=now HH:MM, past/future=empty), live preview auto-regeneration on time edit/clear, and non-destructive body insertion', () => {
  const { ctx, elements } = loadFrontendContext({
    extraGlobals: {
      IntersectionObserver: class { observe() {} disconnect() {} },
    },
  });

  const today = ctx.getLocalTodayIso();
  assert.match(ctx.resolveDefaultLocationTimeForDate(today), /^\d{2}:\d{2}$/);
  assert.equal(ctx.resolveDefaultLocationTimeForDate('2020-01-01'), '');
  assert.equal(ctx.resolveDefaultLocationTimeForDate('2099-12-31'), '');

  // Open modal for today -> button disabled initially (0 locations)
  ctx.openDiaryModal();
  assert.equal(elements.get('btn-diary-timeline-draft').disabled, true);

  // Add 2 locations with explicit times
  ctx.addDiaryLocation({ name: '自宅', lat: null, lng: null, time: '08:00' });
  ctx.addDiaryLocation({ name: '職場', lat: 35.68, lng: 139.76, time: '08:45' });
  assert.equal(elements.get('btn-diary-timeline-draft').disabled, false);

  // Open preview with existing body text
  elements.get('d-body').value = '既存のメモ本文';
  ctx.openModalTimelineDraftPreview();
  assert.equal(elements.get('diary-timeline-preview').style.display, 'block');
  assert.equal(
    elements.get('diary-timeline-preview').innerHTML.includes('08:00 自宅に滞在\n08:00 自宅から職場へ移動（45分）\n08:45 職場に滞在'),
    true
  );

  // Edit location time -> preview auto-updates immediately
  ctx.updateDiaryLocationTime(1, '09:10');
  assert.equal(
    elements.get('diary-timeline-preview').innerHTML.includes('08:00 自宅に滞在\n08:00 自宅から職場へ移動（1時間10分）\n09:10 職場に滞在'),
    true
  );

  // Clear time -> moves to untimed tail automatically
  ctx.updateDiaryLocationTime(1, '');
  assert.equal(
    elements.get('diary-timeline-preview').innerHTML.includes('08:00 自宅に滞在\n・職場（時刻なし）'),
    true
  );

  // Insert at head (prepend) -> preserves existing body with blank line separator
  ctx.insertTimelineDraftToBody('modal', 0, 'prepend');
  assert.equal(
    elements.get('d-body').value,
    '08:00 自宅に滞在\n・職場（時刻なし）\n\n既存のメモ本文'
  );
  assert.equal(elements.get('diary-timeline-preview').style.display, 'none');

  // Empty body -> replace inserts cleanly; append adds after blank line
  elements.get('d-body').value = '末尾テスト';
  ctx.openModalTimelineDraftPreview();
  ctx.insertTimelineDraftToBody('modal', 0, 'append');
  assert.equal(
    elements.get('d-body').value,
    '末尾テスト\n\n08:00 自宅に滞在\n・職場（時刻なし）'
  );
});

test('3-75 GAS Diary.gs preserves locations[].time (including coordless spots) while keeping backward compatibility', () => {
  const rows = [
    ['ID', '日付', '曜日', '時刻', 'タイトル', '本文', '場所', '画像数', '画像名', '画像URL', '画像', 'DocURL', 'ステータス', '食事区分', '推定カロリー(kcal)', '栄養バランス(PFC・所見)', '位置情報JSON', '更新日時'],
    [1, '2026-12-01', '火', '09:00', '旧レコード', '本文', '渋谷', 0, '', '', '', '', 'imported', '', '', '', '[{"name":"渋谷","lat":35.658,"lng":139.701}]', ''],
  ];
  const mockSheet = {
    getLastRow: () => rows.length,
    getLastColumn: () => rows[0].length,
    getRange(row, col, numRows = 1, numCols = 1) {
      return {
        getValue: () => (rows[row - 1] ? rows[row - 1][col - 1] ?? '' : ''),
        getDisplayValue: () => String(rows[row - 1] ? rows[row - 1][col - 1] ?? '' : ''),
        getDisplayValues() {
          const out = [];
          for (let r = 0; r < numRows; r++) out.push([String((rows[row - 1 + r] && rows[row - 1 + r][col - 1]) || '')]);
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
        setValue(v) {
          while (!rows[row - 1]) rows.push([]);
          while (rows[row - 1].length < col) rows[row - 1].push('');
          rows[row - 1][col - 1] = v;
        },
        setValues(vals) {
          for (let r = 0; r < vals.length; r++) {
            while (!rows[row - 1 + r]) rows.push([]);
            for (let c = 0; c < vals[r].length; c++) {
              while (rows[row - 1 + r].length < col - 1 + c + 1) rows[row - 1 + r].push('');
              rows[row - 1 + r][col - 1 + c] = vals[r][c];
            }
          }
        },
        setNumberFormat() {},
      };
    },
  };

  const { ctx } = loadGasContext({
    extraGlobals: {
      Utilities: { formatDate: () => '2026-12-06 19:30:00' },
      SpreadsheetApp: {
        openById: () => ({
          getSpreadsheetTimeZone: () => 'Asia/Tokyo',
          getSheetByName: (n) => (n === '日記DB' ? mockSheet : null),
        }),
      },
    },
  });

  // Legacy entry without time loads cleanly
  const legacyEntries = ctx.getDiaryEntries(0);
  const legacy = legacyEntries.find(e => e.id === 1);
  assert.equal(legacy.locations[0].name, '渋谷');
  assert.equal(legacy.locations[0].time, undefined);

  // New entry with coordless timed location + coorded timed location saves time in 位置情報JSON
  const added = ctx.addDiaryEntry({
    date: '2026-12-06',
    time: '19:30',
    title: 'タイムラインテスト',
    body: 'テスト',
    locations: [
      { name: '座標なしカフェ', lat: null, lng: null, time: '14:10' },
      { name: '東京駅', lat: 35.68, lng: 139.76, time: '15:00' },
      { name: '壊れた時刻', lat: null, lng: null, time: '99:99' },
    ],
  });
  assert.equal(added.ok, true);
  assert.equal(added.entry.locations[0].time, '14:10');
  assert.equal(added.entry.locations[1].time, '15:00');
  assert.equal(added.entry.locations[2].time, undefined);
});
