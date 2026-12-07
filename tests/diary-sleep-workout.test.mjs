import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { loadFrontendContext, loadGasContext } from './helpers/load-scripts.mjs';

test('3-77 GAS 睡眠運動JSON column auto-setup, API read/write, updateDiary preservation when omitted, and Year Doc output', () => {
  const rows = [
    ['ID', '日付', '曜日', '時刻', 'タイトル', '本文', '場所', '画像数', '画像名', '画像URL', '画像', 'DocURL', 'ステータス'],
    [1, '2026-12-01', '火', '09:00', '既存記録', '既存本文', '', 0, '', '', '', '', 'imported'],
  ];
  const numberFormats = new Map();
  const mockSheet = {
    getLastRow: () => rows.length,
    getLastColumn: () => rows[0].length,
    getDataRange: () => ({ getValues: () => rows.map(r => r.slice()) }),
    getRange(row, col, numRows = 1, numCols = 1) {
      return {
        getValue: () => (rows[row - 1] ? rows[row - 1][col - 1] ?? '' : ''),
        getDisplayValue: () => String(rows[row - 1] ? rows[row - 1][col - 1] ?? '' : ''),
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
        setNumberFormat(fmt) {
          numberFormats.set(`${row}:${col}`, fmt);
        },
      };
    },
  };

  const docParagraphs = [];
  const { ctx, scriptProps } = loadGasContext({
    extraGlobals: {
      Utilities: { formatDate: () => '2026-12-07 07:40:00' },
      SpreadsheetApp: {
        openById: () => ({
          getSpreadsheetTimeZone: () => 'Asia/Tokyo',
          getSheetByName: (n) => (n === '日記DB' ? mockSheet : null),
        }),
      },
      DocumentApp: {
        ParagraphHeading: { HEADING1: 'H1', HEADING2: 'H2' },
        openById: () => ({
          getBody: () => ({
            clear() { docParagraphs.length = 0; },
            appendParagraph(text) {
              docParagraphs.push(text);
              return { setHeading() { return this; }, setLinkUrl() { return this; } };
            },
            appendHorizontalRule() {},
          }),
          saveAndClose() {},
        }),
      },
    },
  });

  // 1) addDiaryEntry with sleepWorkout creates 睡眠運動JSON column with '@' format
  const added = ctx.addDiaryEntry({
    date: '2026-12-07',
    time: '07:40',
    title: '健康記録テスト',
    body: '本文テスト',
    sleepWorkout: {
      sleep: { minutes: 403, deepMinutes: 127, score: 82 },
      workouts: [
        { type: 'ゴルフ', minutes: 356, distanceKm: 17.6 },
        { type: '筋トレ', minutes: 45, distanceKm: 0 },
      ],
    },
  });
  assert.equal(added.ok, true);
  assert.equal(added.entry.sleepWorkout.sleep.minutes, 403);
  assert.equal(added.entry.sleepWorkout.sleep.deepMinutes, 127);
  assert.equal(added.entry.sleepWorkout.sleep.score, 82);
  assert.equal(added.entry.sleepWorkout.workouts.length, 2);
  assert.equal(added.entry.sleepWorkout.workouts[1].distanceKm, undefined);
  assert.equal(rows[0].includes('睡眠運動JSON'), true);
  // Existing row 1 (index 1) stays empty
  const swColIdx = rows[0].indexOf('睡眠運動JSON');
  assert.equal(rows[1][swColIdx] || '', '');
  assert.equal(numberFormats.get(`3:${swColIdx + 1}`), '@');

  // 2) ?api=diary returns parsed sleepWorkout (and null for legacy row)
  const list = ctx.getDiaryEntries(0);
  const newItem = list.find(e => e.id === 2);
  const oldItem = list.find(e => e.id === 1);
  assert.equal(newItem.sleepWorkout.sleep.minutes, 403);
  assert.equal(oldItem.sleepWorkout, null);

  // 3) updateDiaryEntry WITHOUT sleepWorkout key preserves existing 睡眠運動JSON!
  const updBodyOnly = ctx.updateDiaryEntry({
    row: 3,
    id: 2,
    body: '本文だけ手動編集',
  });
  assert.equal(updBodyOnly.ok, true);
  assert.equal(updBodyOnly.entry.body, '本文だけ手動編集');
  assert.equal(updBodyOnly.entry.sleepWorkout.sleep.minutes, 403);
  assert.equal(updBodyOnly.entry.sleepWorkout.workouts[0].type, 'ゴルフ');

  // 4) Year Doc sync outputs formatted sleep & workout lines
  scriptProps.delete('DIRTY_DOC_YEARS');
  const updSw = ctx.updateDiaryEntry({
    row: 3,
    id: 2,
    sleepWorkout: {
      sleep: { minutes: 403, deepMinutes: 127 },
      workouts: [
        { type: 'ゴルフ', minutes: 356, distanceKm: 17.6 },
        { type: '筋トレ', minutes: 45, distanceKm: 0 },
      ],
    },
  });
  assert.equal(updSw.ok, true);
  assert.equal(JSON.parse(scriptProps.get('DIRTY_DOC_YEARS')).includes('2026'), true);

  ctx.rebuildYearDiaryDoc_('2026');
  assert.equal(docParagraphs.includes('睡眠：6時間43分（深い睡眠2時間7分）'), true);
  assert.equal(docParagraphs.includes('運動：ゴルフ 5時間56分（17.6km）'), true);
  assert.equal(docParagraphs.includes('運動：筋トレ 45分'), true);

  // 5) Explicit null clears sleepWorkout
  const cleared = ctx.updateDiaryEntry({ row: 3, id: 2, sleepWorkout: null });
  assert.equal(cleared.ok, true);
  assert.equal(cleared.entry.sleepWorkout, null);
});

test('3-77 Frontend display formatting (0km omitted, multi-workout, hidden when empty) and edit/cache preservation', async () => {
  const posted = [];
  const { ctx, elements } = loadFrontendContext({
    extraGlobals: {
      IntersectionObserver: class { observe() {} disconnect() {} },
      fetch: async (_url, opts) => {
        const body = opts && opts.body ? JSON.parse(opts.body) : null;
        if (body) {
          posted.push(body);
          return {
            ok: true,
            text: async () => JSON.stringify({
              ok: true,
              entry: {
                row: 10,
                id: 10,
                date: '2026-12-07',
                weekday: '月',
                title: '編集後タイトル',
                body: body.payload.body,
                sleepWorkout: {
                  sleep: { minutes: 403, deepMinutes: 127, score: 85 },
                  workouts: [{ type: 'ゴルフ', minutes: 356, distanceKm: 17.6 }],
                },
              },
            }),
          };
        }
        return { ok: true, text: async () => JSON.stringify({ ok: true, entries: [] }) };
      },
    },
  });

  ctx.document.getElementById('diary-list').querySelectorAll = () => [];
  ctx.document.getElementById('diary-detail-view').querySelectorAll = () => [];

  // 1) Formatting pure checks
  const lines = ctx.formatSleepWorkoutDisplayLines({
    sleep: { minutes: 403, deepMinutes: 127, score: 85 },
    workouts: [
      { type: 'ゴルフ', minutes: 356, distanceKm: 17.6 },
      { type: '筋トレ', minutes: 45, distanceKm: 0 },
      { type: 'ヨガ', minutes: 30, distanceKm: null },
    ],
  });
  assert.equal(lines[0].text, '睡眠：6時間43分（深い睡眠2時間7分）');
  assert.equal(lines[1].text, '運動：ゴルフ 5時間56分（17.6km）');
  assert.equal(lines[2].text, '運動：筋トレ 45分');
  assert.equal(lines[3].text, '運動：ヨガ 30分');

  // Deep minutes = 0 omits deep parens
  const noDeep = ctx.formatSleepWorkoutDisplayLines({ sleep: { minutes: 360, deepMinutes: 0 } });
  assert.equal(noDeep[0].text, '睡眠：6時間');

  // 2) Detail view: renders block when present, omits block completely when null
  const entryWithSw = {
    row: 10,
    id: 10,
    date: '2026-12-07',
    weekday: '月',
    title: 'ヘルスあり',
    body: '本文',
    sleepWorkout: {
      sleep: { minutes: 403, deepMinutes: 127, score: 85 },
      workouts: [{ type: 'ゴルフ', minutes: 356, distanceKm: 17.6 }],
    },
  };
  const entryWithoutSw = {
    row: 11,
    id: 11,
    date: '2026-12-06',
    weekday: '日',
    title: 'ヘルスなし',
    body: '本文のみ',
    sleepWorkout: null,
  };
  ctx.__seed = [entryWithSw, entryWithoutSw];
  vm.runInContext('diaryData = __seed;', ctx);

  ctx.openDiaryDetailView(10, 10);
  const htmlWith = elements.get('diary-detail-view').innerHTML;
  assert.equal(htmlWith.includes('diary-health-block'), true);
  assert.equal(htmlWith.includes('睡眠：6時間43分（深い睡眠2時間7分）'), true);
  assert.equal(htmlWith.includes('運動：ゴルフ 5時間56分（17.6km）'), true);

  ctx.openDiaryDetailView(11, 11);
  const htmlWithout = elements.get('diary-detail-view').innerHTML;
  assert.equal(htmlWithout.includes('diary-health-block'), false);

  // 3) Edit submit omits sleepWorkout from payload and preserves it in optimistic/offline cache
  ctx.openEditDiaryModal(10, 10);
  elements.get('d-body').value = '本文だけ更新';
  await ctx.submitDiary();
  await new Promise(r => setTimeout(r, 20));
  assert.equal(posted[0].action, 'updateDiary');
  assert.equal('sleepWorkout' in posted[0].payload, false);

  const cached = await ctx.getOfflineCacheEntry('diary');
  const cached10 = cached.entries.find(e => e.id === 10);
  assert.equal(cached10.sleepWorkout.sleep.minutes, 403);
});
