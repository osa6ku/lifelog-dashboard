import test from 'node:test';
import assert from 'node:assert/strict';
import { loadGasContext } from './helpers/load-scripts.mjs';
import {
  isHardExcludedSendTsItem,
  normalizeSendTimestampToJst,
  parseSendTsInventoryInput,
  planSendTsBackfill,
} from '../scripts/backfill-photo-sendts.mjs';

test('3-76c Script planner: null slots only, hard-exclude 3933[2][3], time format normalization, boundary guards, and CSV/JSON parsing', () => {
  assert.equal(isHardExcludedSendTsItem(3933, 2), true);
  assert.equal(isHardExcludedSendTsItem('3933', 3), true);
  assert.equal(isHardExcludedSendTsItem(3933, 0), false);

  assert.equal(normalizeSendTimestampToJst('09:15', '2026-11-20'), '2026-11-20 09:15:00');
  assert.equal(normalizeSendTimestampToJst('2026/11/20 9:05', '2026-11-20'), '2026-11-20 09:05:00');
  assert.equal(normalizeSendTimestampToJst('2026-11-20 19:11:36', '2026-11-20'), '2026-11-20 19:11:36');
  assert.equal(normalizeSendTimestampToJst('2026-02-30 12:00:00', '2026-02-30'), null);

  const csvRaw = [
    'entry_id,date,entry_title,photo_index,drive_file_id,estimated_send_time_jst',
    '905,2026-11-19,出社,0,f0,2026-11-19 19:26:18',
    '905,2026-11-19,出社,1,f1,13:46',
    '3933,2026-12-02,入院記録,2,f3933_2,2026-12-02 19:16:20',
    '3933,2026-12-02,入院記録,3,f3933_3,2026-12-02 19:20:36',
    '3933,2026-12-02,入院記録,0,f3933_0,2026-12-02 21:17:41',
    '99999,2026-12-01,存在しない,0,fx,10:00:00',
    '905,2026-11-19,範囲外,9,fy,10:00:00',
  ].join('\n');

  const items = parseSendTsInventoryInput(csvRaw, 'test.csv');
  assert.equal(items.length, 7);

  const sheetRows = [
    ['ID', '日付', '曜日', '時刻', 'タイトル', '本文', '場所', '画像数', '画像名', '画像URL', '画像', 'DocURL', 'ステータス', '食事区分', '推定カロリー(kcal)', '栄養バランス(PFC・所見)', '位置情報JSON', '更新日時', '画像撮影日時JSON'],
    [905, '2026-11-19', '木', '20:00', '出社', '本文', '', 3, 'a\nb\nc', 'https://drive.google.com/file/d/f0/view\nhttps://drive.google.com/file/d/f1/view\nhttps://drive.google.com/file/d/f2/view', '', '', '', '', '', '', '', '', '["2026-11-19 19:25:15",null,null]'],
    [3933, '2026-12-02', '水', '21:00', '入院記録', '本文', '', 4, 'a\nb\nc\nd', 'https://drive.google.com/file/d/f3933_0/view\nhttps://drive.google.com/file/d/f3933_1/view\nhttps://drive.google.com/file/d/f3933_2/view\nhttps://drive.google.com/file/d/f3933_3/view', '', '', '', '', '', '', '', '', ''],
  ];

  const plan = planSendTsBackfill(items, sheetRows);
  assert.equal(plan.plannedEntryCount, 2);
  assert.equal(plan.plannedPhotoCount, 2); // 905[1] and 3933[0] only
  assert.equal(plan.skipBreakdown.already_has_timestamp, 1); // 905[0] skipped
  assert.equal(plan.skipBreakdown.hard_excluded_3933_slot, 2); // 3933[2],[3] blocked
  assert.equal(plan.skipBreakdown.entry_not_found, 1);
  assert.equal(plan.skipBreakdown.index_out_of_range, 1);

  const u905 = plan.updates.find(u => u.id === 905);
  assert.deepEqual(u905.imageTimestamps, [null, '2026-11-19 13:46:00', null]);
  const u3933 = plan.updates.find(u => u.id === 3933);
  assert.deepEqual(u3933.imageTimestamps, ['2026-12-02 21:17:41', null, null, null]);
});

test('3-76c GAS batchBackfillDiaryImageTimestamps mergeNullSlotsOnly preserves existing EXIF slots, creates sendts_backup, and is idempotent', () => {
  const rows = [
    ['ID', '日付', '曜日', '時刻', 'タイトル', '本文', '場所', '画像数', '画像名', '画像URL', '画像', 'DocURL', 'ステータス', '食事区分', '推定カロリー(kcal)', '栄養バランス(PFC・所見)', '位置情報JSON', '更新日時', '画像撮影日時JSON'],
    [905, '2026-11-19', '木', '20:00', '出社', '本文', '', 3, 'a\nb\nc', 'https://drive.google.com/file/d/f0/view\nhttps://drive.google.com/file/d/f1/view\nhttps://drive.google.com/file/d/f2/view', '', '', '', '', '', '', '', '', '["2026-11-19 19:25:15",null,null]'],
  ];
  const createdSheets = [];
  const mockSheet = {
    getName: () => '日記DB',
    getLastRow: () => rows.length,
    getLastColumn: () => rows[0].length,
    copyTo: () => ({
      setName(name) { createdSheets.push(name); },
    }),
    getRange(row, col, numRows = 1, numCols = 1) {
      return {
        getValue: () => (rows[row - 1] ? rows[row - 1][col - 1] ?? '' : ''),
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
        setNumberFormat() {},
      };
    },
  };

  const { ctx } = loadGasContext({
    extraGlobals: {
      Utilities: { formatDate: () => '20261206_2132' },
      SpreadsheetApp: {
        openById: () => ({
          getSpreadsheetTimeZone: () => 'Asia/Tokyo',
          getSheetByName: (n) => (n === '日記DB' ? mockSheet : null),
          getSheets: () => [mockSheet],
          setActiveSheet() {},
          moveActiveSheet() {},
        }),
      },
    },
  });

  // 1) First run: merges slot[1], preserves existing EXIF slot[0], leaves slot[2] as null
  const res1 = ctx.batchBackfillDiaryImageTimestamps({
    dryRun: false,
    confirmWrite: true,
    mergeNullSlotsOnly: true,
    backupPrefix: 'sendts_backup',
    updates: [{
      row: 2,
      id: 905,
      expectedImageIds: ['f0', 'f1', 'f2'],
      imageTimestamps: ['2026-11-19 19:26:18', '2026-11-19 13:46:51', null],
    }],
  });
  assert.equal(res1.ok, true);
  assert.equal(res1.backupSheetName, '日記DB_sendts_backup_20261206_2132');
  assert.equal(createdSheets[0], '日記DB_sendts_backup_20261206_2132');
  assert.equal(res1.updatedCount, 1);
  assert.deepEqual(
    JSON.parse(rows[1][18]),
    ['2026-11-19 19:25:15', '2026-11-19 13:46:51', null]
  );

  // 2) Re-run (idempotency): no null slots left to update -> updatedCount=0
  const res2 = ctx.batchBackfillDiaryImageTimestamps({
    dryRun: false,
    confirmWrite: true,
    mergeNullSlotsOnly: true,
    backupPrefix: 'sendts_backup',
    updates: [{
      row: 2,
      id: 905,
      expectedImageIds: ['f0', 'f1', 'f2'],
      imageTimestamps: ['2026-11-19 19:26:18', '2026-11-19 13:46:51', null],
    }],
  });
  assert.equal(res2.ok, true);
  assert.equal(res2.updatedCount, 0);
  assert.equal(res2.skipped[0].reason, 'no_null_slots_to_update');
});
