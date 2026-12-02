import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { loadFrontendContext, loadGasContext } from './helpers/load-scripts.mjs';

test('3-68 GAS records updatedAt on add/updateWatch/updateWatchFull, skips when skipUpdatedAt=true or batch wiki-only', () => {
  const rows = [
    ['ID', '自動補完', 'タイトル', '区分', '鑑賞日', 'ステータス', '評価', 'プラットフォーム', '公開年', '出演者', '監督・スタッフ', '作品概要', '感想・メモ', '関連URL', 'Notion元URL'],
    [1, false, '既存作品A', 'ドラマ', '2026-11-01', '進行中', '4', 'Netflix', '2025', '', '', '', 'メモA', '', ''],
  ];
  const numberFormats = new Map();
  const mockSheet = {
    getLastRow: () => rows.length,
    getLastColumn: () => rows[0].length,
    appendRow(r) { rows.push(r.slice()); },
    getDataRange: () => ({ getValues: () => rows.map(r => r.slice()) }),
    getRange(row, col, numRows = 1, numCols = 1) {
      return {
        getValue: () => (rows[row - 1] ? rows[row - 1][col - 1] : ''),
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
          while (rows[row - 1].length < col) rows[row - 1].push('');
          rows[row - 1][col - 1] = v;
        },
        setNumberFormat(fmt) {
          numberFormats.set(`${row}:${col}`, fmt);
        },
      };
    },
  };

  let fakeNow = '2026-12-02 10:00:00';
  const { ctx } = loadGasContext({
    extraGlobals: {
      Utilities: {
        formatDate: (_d, _tz, fmt) => (fmt === 'yyyy-MM-dd' ? fakeNow.slice(0, 10) : fakeNow),
      },
      SpreadsheetApp: {
        openById: () => ({
          getSheetByName: (name) => (name === '鑑賞記録DB' ? mockSheet : null),
        }),
      },
    },
  });
  ctx.enrichRow_ = () => {};

  // 1) addWatchEntry auto-creates '更新日時' header (col 16) and stamps JST timestamp with '@' format
  const added = ctx.addWatchEntry({ title: '新規作品B', category: '映画', status: '進行中' });
  assert.equal(added.ok, true);
  assert.equal(rows[0][15], '更新日時');
  assert.equal(added.entry.updatedAt, '2026-12-02 10:00:00');
  assert.equal(numberFormats.get('3:16'), '@');

  // 2) updateWatchCard (manual edit) updates updatedAt
  fakeNow = '2026-12-02 10:05:00';
  const cardRes = ctx.updateWatchCard({ row: 2, id: 1, memo: '追記しました' });
  assert.equal(cardRes.ok, true);
  assert.equal(cardRes.updatedAt, '2026-12-02 10:05:00');

  // 3) Batch update with skipUpdatedAt: true must NOT overwrite updatedAt
  fakeNow = '2026-12-02 10:10:00';
  const skipRes = ctx.updateWatchCard({ row: 2, id: 1, memo: 'バッチ整形', skipUpdatedAt: true });
  assert.equal(skipRes.ok, true);
  assert.equal(skipRes.updatedAt, '2026-12-02 10:05:00', 'skipUpdatedAt=true must preserve previous updatedAt');

  // 4) Pure wiki-only updateWatchCard ({ runWiki: true }) must NOT overwrite updatedAt
  fakeNow = '2026-12-02 10:15:00';
  const wikiOnlyRes = ctx.updateWatchCard({ row: 2, id: 1, runWiki: true });
  assert.equal(wikiOnlyRes.ok, true);
  assert.equal(wikiOnlyRes.updatedAt, '2026-12-02 10:05:00', 'wiki-only batch must not overwrite updatedAt');

  // 5) updateWatchFull (manual edit) updates updatedAt; skipUpdatedAt: true preserves it
  fakeNow = '2026-12-02 10:20:00';
  const fullRes = ctx.updateWatchFull({ row: 2, id: 1, title: '既存作品A改' });
  assert.equal(fullRes.ok, true);
  assert.equal(fullRes.entry.updatedAt, '2026-12-02 10:20:00');

  fakeNow = '2026-12-02 10:25:00';
  const fullSkipRes = ctx.updateWatchFull({ row: 2, id: 1, title: '既存作品A改2', skipUpdatedAt: true });
  assert.equal(fullSkipRes.entry.updatedAt, '2026-12-02 10:20:00');
});

test('3-68 GAS queryWatchEntries_ defaults to updated_desc (empty last + ID desc) and supports watchDate desc (empty last + ID desc)', () => {
  const rows = [
    ['ID', '自動補完', 'タイトル', '区分', '鑑賞日', 'ステータス', '評価', 'プラットフォーム', '公開年', '出演者', '監督・スタッフ', '作品概要', '感想・メモ', '関連URL', 'Notion元URL', '更新日時'],
    [10, false, '古い更新', 'ドラマ', '2026-10-01', '進行中', '3', 'Netflix', '2024', '', '', '', '', '', '', '2026-12-01 09:00:00'],
    [20, false, '空欄・ID低', 'ドラマ', '', '進行中', '', 'Netflix', '2024', '', '', '', '', '', '', ''],
    [30, false, '最新更新', '映画', '2026-09-01', '進行中', '5', 'Netflix', '2025', '', '', '', '', '', '', '2026-12-02 08:00:00'],
    [40, false, '空欄・ID高', '映画', '2026-11-15', '進行中', '4', 'Netflix', '2026', '', '', '', '', '', '', ''],
    [50, false, '鑑賞日空・ID最高', 'アニメ', '', '進行中', '', 'Netflix', '2026', '', '', '', '', '', '', ''],
  ];
  const mockSheet = {
    getDataRange: () => ({ getValues: () => rows.map(r => r.slice()) }),
  };
  const { ctx } = loadGasContext({
    extraGlobals: {
      SpreadsheetApp: {
        openById: () => ({
          getSheetByName: (name) => (name === '鑑賞記録DB' ? mockSheet : null),
        }),
      },
    },
  });

  // Default sort = updated_desc: 30 (12-02) -> 10 (12-01) -> empty updatedAt sorted by ID desc: 50 -> 40 -> 20
  const defRes = ctx.queryWatchEntries_({});
  assert.deepEqual(Array.from(defRes.entries.map(e => e.id)), [30, 10, 50, 40, 20]);

  // sort=desc (watchDate desc): 40 (11-15) -> 10 (10-01) -> 30 (09-01) -> empty watchDate sorted by ID desc: 50 -> 20
  const watchDescRes = ctx.queryWatchEntries_({ sort: 'desc' });
  assert.deepEqual(Array.from(watchDescRes.entries.map(e => e.id)), [40, 10, 30, 50, 20]);
});

test('3-68 / 3-69 PWA sort UI defaults to updated_desc, uses 作成日順, renders updatedAt (hidden when empty), and reflects inline save immediately', async () => {
  const html = fs.readFileSync(path.join(process.cwd(), 'index.html'), 'utf8');
  assert.ok(/<select[^>]*id="watch-sort"[\s\S]*?<option value="updated_desc" selected>更新順<\/option>/.test(html));
  assert.ok(/<select[^>]*id="watch-sort"[\s\S]*?<option value="desc">作成日順<\/option>/.test(html));
  assert.ok(html.includes('<label>作成日</label><input id="w-date" type="date">'), 'modal date label must be 作成日');
  assert.ok(!html.includes('<label>鑑賞日</label>'), 'old 鑑賞日 label must not remain in index.html');
  assert.ok(!html.includes('鑑賞日・完了日'), 'old 鑑賞日・完了日 label must not remain in index.html');

  const { ctx } = loadFrontendContext();
  const sample = [
    { id: 10, row: 2, title: 'A', category: 'ドラマ', status: '進行中', platform: '', watchDate: '2026-10-01', updatedAt: '2026-12-01 09:05:12' },
    { id: 20, row: 3, title: 'B', category: '映画', status: '進行中', platform: '', watchDate: '', updatedAt: '' },
    { id: 30, row: 4, title: 'C', category: '映画', status: '進行中', platform: '', watchDate: '2026-09-01', updatedAt: '2026-12-02 08:00:00' },
    { id: 40, row: 5, title: 'D', category: '本', status: '進行中', platform: '', watchDate: '2026-11-15', updatedAt: '' },
  ];

  // updated_desc: empty updatedAt last + ID desc
  const byUpdated = ctx.sortWatchList(sample.map(x => ({ ...x })), 'updated_desc');
  assert.deepEqual(Array.from(byUpdated.map(x => x.id)), [30, 10, 40, 20]);

  // desc (作成日順): empty watchDate last + ID desc
  const byWatchDate = ctx.sortWatchList(sample.map(x => ({ ...x })), 'desc');
  assert.deepEqual(Array.from(byWatchDate.map(x => x.id)), [40, 10, 30, 20]);

  // 3-69 formatWatchUpdatedAtLabel & rendering (shown when present, completely omitted when empty)
  assert.equal(ctx.formatWatchUpdatedAtLabel('2026-12-01 09:05:12'), '2026/12/01 09:05');
  assert.equal(ctx.formatWatchUpdatedAtLabel(''), '');
  assert.equal(ctx.formatWatchUpdatedAtLabel(null), '');

  vm.runInContext(`watchData = ${JSON.stringify(sample)}; statusFilter = 'ALL';`, ctx);
  ctx.document.getElementById('watch-sort').value = 'updated_desc';
  ctx.renderWatch();
  const listHtml = ctx.document.getElementById('watch-list').innerHTML;
  assert.ok(listHtml.includes('更新: 2026/12/02 08:00'), 'list card must display formatted updatedAt');
  assert.ok(listHtml.includes('作成: 2026-10-01'), 'list card must display 作成: date');
  assert.ok(!listHtml.includes('undefined'), 'list card must never show undefined');
  // Only 2 of the 4 items have updatedAt -> exactly 2 .watch-updated-at spans
  assert.equal((listHtml.match(/class="watch-updated-at"/g) || []).length, 2, 'empty updatedAt items must omit updatedAt element');

  // Detail view with updatedAt vs empty updatedAt
  ctx.renderWatchDetailView(sample[0]);
  const detailWith = ctx.document.getElementById('watch-detail-view').innerHTML;
  assert.ok(detailWith.includes('作成日: 2026-10-01'));
  assert.ok(detailWith.includes('更新: 2026/12/01 09:05'));

  ctx.renderWatchDetailView(sample[1]);
  const detailEmpty = ctx.document.getElementById('watch-detail-view').innerHTML;
  assert.ok(!detailEmpty.includes('watch-updated-at'), 'detail view must omit updatedAt when empty');

  // Immediate client updatedAt reflection on saveInlineWatch moves edited item (id: 20) to the top under updated_desc
  ctx.document.getElementById('inline-ta-watch-3').value = '最新メモ';
  ctx.apiPost = async () => ({ ok: true, id: 20, row: 3, title: 'B', memo: '最新メモ', updatedAt: '2026-12-02 10:30:00' });
  await ctx.saveInlineWatch(3);
  const afterEdit = vm.runInContext('watchData', ctx);
  const sortedAfter = ctx.sortWatchList(afterEdit.map(x => ({ ...x })), 'updated_desc');
  assert.equal(sortedAfter[0].id, 20, 'newly edited item must immediately jump to top under updated_desc');
  assert.equal(sortedAfter[0].updatedAt, '2026-12-02 10:30:00');
});

test('3-69 GAS migrateWatchCreatedAtHeaders renames main and related view headers/formulas to 作成日 and status=完了 does not overwrite watchDate', () => {
  const mainRows = [
    ['ID', '自動補完', 'タイトル', '区分', '鑑賞日・完了日', 'ステータス', '評価', 'プラットフォーム', '公開年', '出演者', '監督・スタッフ', '作品概要', '感想・メモ', '関連URL', 'Notion元URL'],
    [1, false, '作品X', '映画', '', '進行中', '', 'Netflix', '2025', '', '', '', '', '', ''],
  ];
  const viewRows = [
    ['タイトル', '鑑賞日・完了日', 'ステータス'],
    ['作品X', '', '進行中'],
  ];
  const viewFormulas = [
    ['=QUERY(鑑賞記録DB!C:F, "select C,E,F label E \'鑑賞日・完了日\'", 1)', '', ''],
    ['', '', ''],
  ];
  const makeSheet = (name, rows, formulas) => ({
    getName: () => name,
    getLastRow: () => rows.length,
    getLastColumn: () => rows[0].length,
    getDataRange: () => ({ getValues: () => rows.map(r => r.slice()) }),
    getRange(row, col, numRows = 1, numCols = 1) {
      return {
        getValue: () => (rows[row - 1] ? rows[row - 1][col - 1] : ''),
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
        getFormulas() {
          const out = [];
          for (let r = 0; r < numRows; r++) {
            const line = (formulas && formulas[row - 1 + r]) || [];
            const slice = [];
            for (let c = 0; c < numCols; c++) slice.push(line[col - 1 + c] || '');
            out.push(slice);
          }
          return out;
        },
        setValue(v) {
          while (rows[row - 1].length < col) rows[row - 1].push('');
          rows[row - 1][col - 1] = v;
        },
        setFormula(f) {
          if (formulas) formulas[row - 1][col - 1] = f;
        },
        setNumberFormat() {},
      };
    },
  });

  const mainSheet = makeSheet('鑑賞記録DB', mainRows, null);
  const viewSheet = makeSheet('進行中一覧', viewRows, viewFormulas);
  const { ctx } = loadGasContext({
    extraGlobals: {
      Utilities: { formatDate: () => '2026-12-02 11:15:00' },
      SpreadsheetApp: {
        openById: () => ({
          getSheetByName: (n) => (n === '鑑賞記録DB' ? mainSheet : (n === '進行中一覧' ? viewSheet : null)),
          getSheets: () => [mainSheet, viewSheet],
        }),
      },
    },
  });

  const mig = ctx.migrateWatchCreatedAtHeaders();
  assert.equal(mig.ok, true);
  assert.equal(mainRows[0][4], '作成日');
  assert.equal(viewRows[0][1], '作成日');
  assert.ok(viewFormulas[0][0].includes("label E '作成日'"));

  // Setting status to 完了 must NOT auto-fill watchDate (completion date management abolished)
  const upd = ctx.updateWatchCard({ row: 2, id: 1, status: '完了' });
  assert.equal(upd.ok, true);
  assert.equal(upd.status, '完了');
  assert.equal(upd.watchDate, '', 'watchDate must remain empty when marking status as 完了');
});
