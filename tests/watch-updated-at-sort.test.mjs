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

test('3-68 PWA sort UI defaults to updated_desc, switches to watchDate desc, and immediately reflects updatedAt on inline save', async () => {
  const html = fs.readFileSync(path.join(process.cwd(), 'index.html'), 'utf8');
  assert.ok(/<select[^>]*id="watch-sort"[\s\S]*?<option value="updated_desc" selected>更新順<\/option>/.test(html));
  assert.ok(/<select[^>]*id="watch-sort"[\s\S]*?<option value="desc">視聴日順<\/option>/.test(html));

  const { ctx } = loadFrontendContext();
  const sample = [
    { id: 10, row: 2, title: 'A', watchDate: '2026-10-01', updatedAt: '2026-12-01 09:00:00' },
    { id: 20, row: 3, title: 'B', watchDate: '', updatedAt: '' },
    { id: 30, row: 4, title: 'C', watchDate: '2026-09-01', updatedAt: '2026-12-02 08:00:00' },
    { id: 40, row: 5, title: 'D', watchDate: '2026-11-15', updatedAt: '' },
  ];

  // updated_desc: empty updatedAt last + ID desc
  const byUpdated = ctx.sortWatchList(sample.map(x => ({ ...x })), 'updated_desc');
  assert.deepEqual(Array.from(byUpdated.map(x => x.id)), [30, 10, 40, 20]);

  // desc (watchDate desc): empty watchDate last + ID desc
  const byWatchDate = ctx.sortWatchList(sample.map(x => ({ ...x })), 'desc');
  assert.deepEqual(Array.from(byWatchDate.map(x => x.id)), [40, 10, 30, 20]);

  // Immediate client updatedAt reflection on saveInlineWatch moves edited item (id: 20) to the top under updated_desc
  vm.runInContext(`watchData = ${JSON.stringify(sample)}; statusFilter = 'ALL';`, ctx);
  ctx.document.getElementById('watch-sort').value = 'updated_desc';
  ctx.document.getElementById('inline-ta-watch-3').value = '最新メモ';
  ctx.apiPost = async () => ({ ok: true, id: 20, row: 3, title: 'B', memo: '最新メモ', updatedAt: '2026-12-02 10:30:00' });
  await ctx.saveInlineWatch(3);
  const afterEdit = vm.runInContext('watchData', ctx);
  const sortedAfter = ctx.sortWatchList(afterEdit.map(x => ({ ...x })), 'updated_desc');
  assert.equal(sortedAfter[0].id, 20, 'newly edited item must immediately jump to top under updated_desc');
  assert.equal(sortedAfter[0].updatedAt, '2026-12-02 10:30:00');
});
