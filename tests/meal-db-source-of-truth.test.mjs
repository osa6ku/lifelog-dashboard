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
    getDataRange: () => ({ getValues: () => rows.map(r => r.slice()) }),
    appendRow(arr) {
      rows.push(arr.slice());
    },
    deleteRow(row) {
      rows.splice(row - 1, 1);
    },
    insertColumnAfter(col) {
      rows.forEach(r => r.splice(col, 0, ''));
    },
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
          return this;
        },
        setValues(vals) {
          for (let r = 0; r < vals.length; r++) {
            while (!rows[row - 1 + r]) rows.push([]);
            for (let c = 0; c < vals[r].length; c++) {
              while (rows[row - 1 + r].length < col - 1 + c + 1) rows[row - 1 + r].push('');
              rows[row - 1 + r][col - 1 + c] = vals[r][c];
            }
          }
          return this;
        },
        setFontWeight() { return this; },
        setNumberFormat() { return this; },
      };
    },
  };
}

test('3-79 GAS: addDiary/updateDiary ignore nutrition fields, ?api=diary returns derivedNutrition, 2026-12-17 conflict & historical fallback', () => {
  const diaryRows = [
    [
      'ID', '日付', '曜日', '時刻', 'タイトル', '本文', '場所',
      '写真枚数', '写真ファイル名', '写真URL', 'サムネイル(IMAGE)', '年別Doc URL', 'データソース',
      '食事区分', '推定カロリー(kcal)', '栄養バランス(PFC・所見)', '位置情報JSON', '更新日時',
    ],
    // Historical Asken data (<= 2026-11-11, no rows in Meal DB)
    [
      100, '2026-11-10', '火', '21:00', 'あすけん移行日', '歴史データ本文', '',
      0, '', '', '', '', 'asuken_import',
      '1日まとめ', 1850, 'P:72g F:55g C:240g | あすけん移行', '', '2026-11-10 21:00:00',
    ],
    // 2026-12-17 diary entry (stale 1300 kcal written earlier in diary sheet)
    [
      200, '2026-12-17', '木', '13:00', '12/17の日記', '昼までの記録', '',
      0, '', '', '', '', 'webapp_entry',
      '1日まとめ', 1300, 'P:45g F:35g C:160g | 昼時点', '', '2026-12-17 13:00:00',
    ],
  ];

  const mealRows = [
    [
      'ID', '日付', '食事区分', '料理名', '写真URL', '写真ID',
      'カロリー(kcal)', 'タンパク質(g)', '脂質(g)', '炭水化物(g)', '糖質(g)', '食物繊維(g)', '塩分(g)', '所見・メモ', 'データソース',
    ],
    [1, '2026-12-17', '朝食', 'トーストと卵', '', '', 500, 20, 15, 65, 60, 5, 1.5, '', 'muse'],
    [2, '2026-12-17', '昼食', 'カレーライス', '', '', 800, 25, 20, 95, 90, 5, 2.5, '', 'muse'],
  ];

  const diarySheet = makeMockSheet(diaryRows);
  const mealSheet = makeMockSheet(mealRows);

  const { ctx } = loadGasContext({
    extraGlobals: {
      Utilities: {
        formatDate: (_d, _tz, fmt) => {
          if (fmt === 'yyyy-MM-dd') return '2026-12-17';
          if (fmt === 'HH:mm') return '18:00';
          return '2026-12-17 18:00:00';
        },
      },
      SpreadsheetApp: {
        openById: () => ({
          getSpreadsheetTimeZone: () => 'Asia/Tokyo',
          getSheetByName: (name) => {
            if (name === '日記DB') return diarySheet;
            if (name === '食事記録DB') return mealSheet;
            return null;
          },
        }),
      },
    },
  });

  // 1) addDiaryEntry ignores nutrition fields even if passed in payload
  const added = ctx.addDiaryEntry({
    date: '2026-12-18',
    time: '08:30',
    title: '新規日記',
    body: 'テスト本文',
    mealType: '朝食',
    calories: 999,
    protein: 50,
    fat: 30,
    carbs: 100,
    nutritionRaw: 'P:50g',
    nutritionAdvice: '無視されるべき',
  });
  assert.equal(added.ok, true);
  assert.equal(diaryRows[3][13], '');
  assert.equal(diaryRows[3][14], '');
  assert.equal(diaryRows[3][15], '');
  assert.equal(added.entry.calories, '');
  assert.equal(added.entry.derivedNutrition, null);

  // 2) 2026-12-17 conflict reproduction:
  // User manually edits 2026-12-17 diary body (even if an old client sends stale 1300 kcal),
  // then Muse adds dinner (700 kcal) via addMealEntry ONLY (no updateDiaryEntry).
  const upd = ctx.updateDiaryEntry({
    row: 3,
    id: 200,
    body: '昼までの記録\n夜に手書き追記',
    mealType: '1日まとめ',
    calories: 1300,
    protein: 45,
    fat: 35,
    carbs: 160,
    nutritionAdvice: '古い昼時点の所見',
  });
  assert.equal(upd.ok, true);
  assert.equal(upd.entry.body, '昼までの記録\n夜に手書き追記');
  assert.equal(upd.entry.derivedNutrition.calories, 1300);

  // Muse adds dinner via addMealEntry ONLY
  const dinner = ctx.addMealEntry({
    date: '2026-12-17',
    mealType: '夕食',
    dishName: '焼き魚定食',
    calories: 700,
    protein: 35,
    fat: 20,
    carbs: 80,
    salt: 3.1,
    source: 'muse',
  });
  assert.equal(dinner.ok, true);

  // ?api=diary derives 2000 kcal (500 + 800 + 700) from Meal DB for 2026-12-17,
  // and returns derivedNutrition: null while keeping legacy fields intact for 2026-11-10
  const queried = ctx.queryDiaryEntries_({});
  assert.equal(queried.ok, true);
  const d17 = queried.entries.find(e => e.date === '2026-12-17');
  const d10 = queried.entries.find(e => e.date === '2026-11-10');
  assert.equal(d17.body, '昼までの記録\n夜に手書き追記');
  assert.equal(d17.derivedNutrition.count, 3);
  assert.equal(d17.derivedNutrition.calories, 2000);
  assert.equal(d17.derivedNutrition.protein, 80);
  assert.equal(d17.derivedNutrition.fat, 55);
  assert.equal(d17.derivedNutrition.carbs, 240);
  assert.equal(d17.derivedNutrition.salt, 7.1);
  assert.equal(d17.derivedNutrition.meals.length, 3);

  // Historical Asken data preserved and untouched even if diary body is edited
  const updHist = ctx.updateDiaryEntry({
    row: 2,
    id: 100,
    body: '歴史データ本文（誤字修正）',
    calories: 0,
    mealType: '',
  });
  assert.equal(updHist.ok, true);
  assert.equal(diaryRows[1][13], '1日まとめ');
  assert.equal(diaryRows[1][14], 1850);
  assert.equal(d10.derivedNutrition, null);
  assert.equal(d10.calories, 1850);
  assert.equal(d10.mealType, '1日まとめ');

  // 3) analyzeMealEntry(save: true) writes to Meal DB, NOT Diary DB
  const mealCountBefore = mealRows.length;
  const analyzed = ctx.analyzeMealEntry({
    row: 4,
    id: added.id,
    date: '2026-12-18',
    title: 'ランチのラーメン',
    body: '昼食にラーメンと餃子を食べた',
    save: true,
  });
  assert.equal(analyzed.ok, true);
  assert.equal(mealRows.length, mealCountBefore + 1);
  assert.equal(analyzed.entry.date, '2026-12-18');
  assert.equal(analyzed.entry.dishName, 'ランチのラーメン');
  assert.ok(analyzed.entry.calories > 0);
  // Diary row for 2026-12-18 still has empty nutrition columns
  assert.equal(diaryRows[3][13], '');
  assert.equal(diaryRows[3][14], '');
  assert.equal(diaryRows[3][15], '');
});

test('3-79 Frontend: diary modal removes nutrition inputs, submitDiary omits nutrition, 2026-12-17 conflict, historical fallback & quickAnalyzeMeal', async () => {
  // 1) Verify index.html modal-diary has no nutrition inputs
  const html = fs.readFileSync(path.join(process.cwd(), 'index.html'), 'utf8');
  for (const removedId of ['d-meal-type', 'd-cal', 'd-p', 'd-f', 'd-c', 'd-nut-advice', 'btn-analyze-meal']) {
    assert.equal(html.includes(`id="${removedId}"`), false, `index.html should not contain #${removedId}`);
  }

  // 2) Build mock DOM environment for frontend tests
  const els = new Map();
  const getEl = (id) => {
    if (!els.has(id)) {
      const classes = new Set();
      els.set(id, {
        id,
        value: '',
        textContent: '',
        innerHTML: '',
        style: { display: '' },
        files: [],
        disabled: false,
        classList: {
          add: (c) => classes.add(c),
          remove: (c) => classes.delete(c),
          contains: (c) => classes.has(c),
          toggle: (c, f) => (f ? classes.add(c) : classes.delete(c)),
        },
        addEventListener() {},
        querySelectorAll: () => [],
        querySelector: () => null,
        focus() {},
        setSelectionRange() {},
      });
    }
    return els.get(id);
  };

  const apiPosts = [];
  const store = new Map();
  const { ctx } = loadFrontendContext({
    document: {
      getElementById: (id) => getEl(id),
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener() {},
      visibilityState: 'visible',
    },
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
      clear: () => store.clear(),
    },
    extraGlobals: {
      confirm: () => true,
      alert() {},
      IntersectionObserver: class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    },
  });

  ctx.apiPost = async (action, payload) => {
    apiPosts.push({ action, payload: JSON.parse(JSON.stringify(payload)) });
    if (action === 'updateDiary') {
      return {
        ok: true,
        entry: {
          row: payload.row,
          id: payload.id,
          date: payload.date,
          weekday: '木',
          time: payload.time,
          title: payload.title,
          body: payload.body,
          location: payload.location,
          locations: payload.locations,
          imageCount: 0,
          imageUrls: [],
          imageIds: [],
          imageTimestamps: [],
          mealType: '1日まとめ',
          calories: 1300,
          protein: 45,
          fat: 35,
          carbs: 160,
          nutritionAdvice: '古い昼時点',
          derivedNutrition: { date: '2026-12-17', count: 2, calories: 1300, protein: 45, fat: 35, carbs: 160, salt: 4.0, meals: [] },
          updatedAt: '2026-12-17 15:00:00',
        },
      };
    }
    if (action === 'addMeal') {
      return {
        ok: true,
        entry: {
          row: 4,
          id: 3,
          date: payload.date,
          mealType: payload.mealType,
          dishName: payload.dishName,
          calories: Number(payload.calories),
          protein: Number(payload.protein || 0),
          fat: Number(payload.fat || 0),
          carbs: Number(payload.carbs || 0),
          sugar: '',
          fiber: '',
          salt: Number(payload.salt || 0),
          memo: payload.memo || '',
          source: 'webapp',
        },
      };
    }
    if (action === 'deleteMeal') {
      return { ok: true, deletedRow: payload.row };
    }
    if (action === 'analyzeMeal') {
      return {
        ok: true,
        analysis: { mealType: '昼食', calories: 680, protein: 24, fat: 22, carbs: 92, advice: 'ラーメン類から推定' },
        entry: {
          row: 10,
          id: 10,
          date: payload.date,
          mealType: '昼食',
          dishName: payload.dishName || payload.title,
          calories: 680,
          protein: 24,
          fat: 22,
          carbs: 92,
          sugar: '',
          fiber: '',
          salt: '',
          memo: 'ラーメン類から推定',
          source: 'analyze_dict',
        },
      };
    }
    return { ok: true };
  };

  // Seed diaryData: 2026-12-17 (with Meal DB rows) + 2026-11-10 (historical Asken, no Meal DB rows)
  vm.runInContext(`
    diaryData = [
      {
        row: 3, id: 200, date: '2026-12-17', weekday: '木', time: '13:00',
        title: '12/17の日記', body: '昼までの記録', location: '', locations: [],
        imageCount: 0, imageUrls: [], imageIds: [], imageTimestamps: [],
        mealType: '1日まとめ', calories: 1300, protein: 45, fat: 35, carbs: 160, nutritionAdvice: '古い昼時点',
        derivedNutrition: { date: '2026-12-17', count: 2, calories: 1300, protein: 45, fat: 35, carbs: 160, salt: 4.0, meals: [
          { id: 1, row: 2, mealType: '朝食', dishName: 'トースト', calories: 500 },
          { id: 2, row: 3, mealType: '昼食', dishName: 'カレー', calories: 800 }
        ] },
        updatedAt: '2026-12-17 13:00:00'
      },
      {
        row: 2, id: 100, date: '2026-11-10', weekday: '火', time: '21:00',
        title: 'あすけん移行日', body: '歴史本文', location: '', locations: [],
        imageCount: 0, imageUrls: [], imageIds: [], imageTimestamps: [],
        mealType: '1日まとめ', calories: 1850, protein: 72, fat: 55, carbs: 240, nutritionAdvice: 'あすけん移行',
        derivedNutrition: null,
        updatedAt: '2026-11-10 21:00:00'
      }
    ];
    mealData = [];
    mealDataLoaded = false;
  `, ctx);

  // Before mealData loads, buildDiaryCardHtml uses derivedNutrition (not stale diary calories)
  const preLoadCard17 = ctx.buildDiaryCardHtml(vm.runInContext('diaryData[0]', ctx));
  assert.ok(preLoadCard17.includes('🍽️2食/1300kcal'), `Expected derivedNutrition badge, got: ${preLoadCard17}`);

  // Historical Asken card (2026-11-10) falls back to read-only legacy diary values
  const histCard10 = ctx.buildDiaryCardHtml(vm.runInContext('diaryData[1]', ctx));
  assert.ok(histCard10.includes('🍽️1日まとめ 1850kcal'), `Expected legacy fallback badge, got: ${histCard10}`);

  // Load Meal DB rows (breakfast 500 + lunch 800)
  vm.runInContext(`
    mealData = [
      { row: 2, id: 1, date: '2026-12-17', mealType: '朝食', dishName: 'トースト', calories: 500, protein: 20, fat: 15, carbs: 65, sugar: '', fiber: '', salt: 1.5, memo: '' },
      { row: 3, id: 2, date: '2026-12-17', mealType: '昼食', dishName: 'カレー', calories: 800, protein: 25, fat: 20, carbs: 95, sugar: '', fiber: '', salt: 2.5, memo: '' }
    ];
    mealDataLoaded = true;
  `, ctx);

  // Open edit diary modal, edit body, submitDiary -> payload MUST NOT include nutrition keys
  ctx.openEditDiaryModal(3, 200);
  assert.equal(ctx.hasUnsavedDiaryModalChanges(), false);
  getEl('d-body').value = '昼までの記録\n夜に手書き追記';
  assert.equal(ctx.hasUnsavedDiaryModalChanges(), true);
  await ctx.submitDiary();

  const diaryUpdateCall = apiPosts.find(c => c.action === 'updateDiary');
  assert.ok(diaryUpdateCall, 'updateDiary should be called');
  for (const forbidden of ['mealType', 'calories', 'protein', 'fat', 'carbs', 'nutritionRaw', 'nutritionAdvice']) {
    assert.equal(Object.prototype.hasOwnProperty.call(diaryUpdateCall.payload, forbidden), false, `submitDiary payload must not contain ${forbidden}`);
  }

  // Add dinner (700 kcal) via submitMeal (without touching diary)
  ctx.openMealModal('2026-12-17');
  getEl('m-type').value = '夕食';
  getEl('m-dish').value = '焼き魚定食';
  getEl('m-cal').value = '700';
  getEl('m-p').value = '35';
  getEl('m-f').value = '20';
  getEl('m-c').value = '80';
  getEl('m-salt').value = '3.1';
  await ctx.submitMeal();

  // Diary card & detail view & nutrition view all reflect 3 meals / 2000 kcal
  const postDinnerCard17 = ctx.buildDiaryCardHtml(vm.runInContext('diaryData[0]', ctx));
  assert.ok(postDinnerCard17.includes('🍽️3食/2000kcal'), `Expected 3食/2000kcal after dinner, got: ${postDinnerCard17}`);

  ctx.renderDiaryDetailView(vm.runInContext('diaryData[0]', ctx));
  const detailHtml17 = getEl('diary-detail-view').innerHTML;
  assert.ok(detailHtml17.includes('3食 / 計2000kcal'), `Expected detail view 3食 / 計2000kcal, got: ${detailHtml17}`);
  assert.ok(detailHtml17.includes('焼き魚定食'));

  ctx.renderNutritionView();
  const nutListHtml = getEl('nutrition-list').innerHTML;
  const asukenHtml = getEl('asuken-history-list').innerHTML;
  assert.ok(nutListHtml.includes('合計: 2000 kcal'), 'Nutrition view should show 2000 kcal for 2026-12-17');
  assert.ok(asukenHtml.includes('2026-11-10') && asukenHtml.includes('1850 kcal'), 'Historical Asken day should remain visible in nutrition view');
  assert.equal(asukenHtml.includes('2026-12-17'), false, '2026-12-17 has Meal DB rows so must not duplicate in legacy section');

  // quickAnalyzeMeal treats returned entry as Meal DB row and does NOT overwrite diaryData
  vm.runInContext(`
    diaryData.unshift({
      row: 4, id: 201, date: '2026-12-18', weekday: '金', time: '12:00',
      title: 'ラーメンランチ', body: 'ラーメン食べた', location: '', locations: [],
      imageCount: 0, imageUrls: [], imageIds: [], imageTimestamps: [],
      mealType: '', calories: '', protein: '', fat: '', carbs: '', nutritionAdvice: '',
      derivedNutrition: null
    });
  `, ctx);
  await ctx.quickAnalyzeMeal(4, 201);
  const d18 = vm.runInContext('diaryData.find(x => x.id === 201)', ctx);
  assert.equal(d18.title, 'ラーメンランチ'); // diaryData was NOT overwritten with meal row
  const m18 = vm.runInContext('mealData.find(x => x.date === "2026-12-18")', ctx);
  assert.ok(m18 && m18.calories === 680, 'quickAnalyzeMeal should add meal row to mealData');
  const card18 = ctx.buildDiaryCardHtml(d18);
  assert.ok(card18.includes('🍽️1食/680kcal'), `Expected 1食/680kcal on 2026-12-18 card, got: ${card18}`);

  // Deleting the meal removes it from diary card immediately
  ctx.openEditMealModal(10, 10);
  await ctx.deleteCurrentMeal();
  const card18AfterDel = ctx.buildDiaryCardHtml(vm.runInContext('diaryData.find(x => x.id === 201)', ctx));
  assert.equal(card18AfterDel.includes('680kcal'), false, 'Deleted meal should no longer appear on diary card');
});
