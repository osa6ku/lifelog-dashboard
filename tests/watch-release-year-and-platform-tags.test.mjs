import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { loadGasContext, loadFrontendContext } from './helpers/load-scripts.mjs';

test('3-61 Watch detail card shows formatted releaseYear when present and omits it cleanly when empty', () => {
  const { ctx } = loadFrontendContext();
  vm.runInContext(`
    watchData = [
      { row: 2, id: '1', title: '作品A', category: '映画', watchDate: '2026-11-20', status: '完了', rating: '5', platform: '映画館', releaseYear: '2024', cast: '', staff: '', summary: '', memo: '感想', relatedUrl: '', notionUrl: '' },
      { row: 3, id: '2', title: '作品B', category: 'ドラマ', watchDate: '2026-11-21', status: '進行中', rating: '', platform: '', releaseYear: '', cast: '', staff: '', summary: '', memo: '', relatedUrl: '', notionUrl: '' }
    ];
  `, ctx);

  ctx.openWatchDetailView(2, '1');
  const htmlWithYear = ctx.document.getElementById('watch-detail-view').innerHTML;
  assert.ok(htmlWithYear.includes('release-year-pill'));
  assert.ok(htmlWithYear.includes('2024年'));

  ctx.openWatchDetailView(3, '2');
  const htmlWithoutYear = ctx.document.getElementById('watch-detail-view').innerHTML;
  assert.equal(htmlWithoutYear.includes('release-year-pill'), false);
  assert.equal(htmlWithoutYear.includes('<span>()</span>'), false);
  assert.equal(htmlWithoutYear.includes('年</span>'), false);
});

test('3-62 GAS queryWatchEntries_ supports platformTag exact token match, multi-tag AND, cross-field platformTag x castTag AND, and 100% count match', () => {
  const headers = ['ID', '自動', 'タイトル', '区分', '鑑賞日', 'ステータス', '評価', 'PF', '公開年', '出演者', 'スタッフ', '概要', '感想・メモ', '関連URL', 'NotionURL'];
  const grid = [
    headers.slice(),
    [1, false, '作品1', '映画', '2026-11-01', '完了', '5', 'Netflix, 映画館', '2024', '吉田羊, 中谷美紀', '監督A', '', '', '', ''],
    [2, false, '作品2', 'ドラマ', '2026-11-02', '進行中', '4', 'Netflix', '2025', '内田有紀', '監督B', '', '', '', ''],
    [3, false, '作品3', '映画', '2026-11-03', '完了', '4', 'Amazon Prime Video', '2023', '吉田羊', '監督A', '', '', '', ''],
    [4, false, '作品4', 'ドラマ', '2026-11-04', '完了', '3', 'Amazon', '2022', '吉田羊', '監督C', '', '', '', ''],
  ];
  const mockSheet = {
    getDataRange: () => ({ getValues: () => grid }),
  };
  const { ctx } = loadGasContext({
    extraGlobals: {
      SpreadsheetApp: {
        openById: () => ({ getSheetByName: (name) => (name === '鑑賞記録DB' ? mockSheet : null) }),
      },
      Utilities: { formatDate: () => '2026-11-29', sleep: () => {} },
    },
  });

  // 1. Exact token match & 100% match with platformTags master count
  const metaRes = ctx.queryWatchEntries_({ includeMeta: '1' });
  const platTags = JSON.parse(JSON.stringify(metaRes.platformTags));
  const amazonEntry = platTags.find(t => t.name === 'Amazon');
  const primeEntry = platTags.find(t => t.name === 'Amazon Prime Video');
  const netflixEntry = platTags.find(t => t.name === 'Netflix');
  assert.equal(amazonEntry.count, 1);
  assert.equal(primeEntry.count, 1);
  assert.equal(netflixEntry.count, 2);

  const exactAmazon = ctx.queryWatchEntries_({ platformTag: 'Amazon' });
  assert.equal(exactAmazon.filteredCount, amazonEntry.count);
  assert.equal(exactAmazon.entries[0].title, '作品4');

  // 2. Multi platformTag AND
  const multiPlat = ctx.queryWatchEntries_({ platformTag: 'Netflix,映画館' });
  assert.equal(multiPlat.filteredCount, 1);
  assert.equal(multiPlat.entries[0].title, '作品1');

  // 3. Cross-field AND (Muse cross-review: platformTag x castTag)
  const crossAnd = ctx.queryWatchEntries_({ platformTag: 'Netflix', castTag: '吉田羊' });
  assert.equal(crossAnd.filteredCount, 1);
  assert.equal(crossAnd.entries[0].title, '作品1');
});

test('3-62 Frontend platform chip input picker, duplicate blocking, IME guard, and detail chip 1-tap reverse lookup', async () => {
  const requested = [];
  const mockFetch = async (url) => {
    const u = new URL(String(url));
    const params = Object.fromEntries(u.searchParams.entries());
    requested.push(params);
    return {
      ok: true,
      async text() {
        return JSON.stringify({
          ok: true,
          entries: [
            { row: 10, id: '10', title: 'ネトフリ作品', category: 'ドラマ', watchDate: '2026-11-20', status: '完了', rating: '5', platform: 'Netflix, 映画館', releaseYear: '2025', cast: '吉田羊', staff: '', summary: '', memo: '', relatedUrl: '', notionUrl: '' },
          ],
          totalCount: 1,
          filteredCount: 1,
          hasMore: false,
          platformTags: [
            { name: 'Netflix', count: 25 },
            { name: '映画館', count: 18 },
            { name: 'Amazon Prime Video', count: 12 },
          ],
        });
      },
    };
  };

  const { ctx } = loadFrontendContext({ fetch: mockFetch });
  vm.runInContext(`
    serverWatchPlatformTags = [
      { name: 'Netflix', count: 25 },
      { name: '映画館', count: 18 },
      { name: 'Amazon Prime Video', count: 12 }
    ];
    watchData = [{
      row: 10, id: '10', title: 'ネトフリ作品', category: 'ドラマ', watchDate: '2026-11-20',
      status: '完了', rating: '5', platform: 'Netflix, 映画館', releaseYear: '2025',
      cast: '吉田羊', staff: '', summary: '', memo: '', relatedUrl: '', notionUrl: ''
    }];
  `, ctx);

  // 1. Platform input picker shows existing platforms sorted by count even on empty focus, and filters on input
  ctx.openWatchModal();
  ctx.showWatchChipSuggestions('platform');
  const suggestBox = ctx.document.getElementById('w-platform-suggest');
  assert.equal(suggestBox.classList.contains('open'), true);
  assert.ok(suggestBox.innerHTML.includes('Netflix（25）'));
  assert.ok(suggestBox.innerHTML.includes('映画館（18）'));

  // Add + duplicate block
  const rAdd = ctx.addWatchPersonChips('platform', 'Netflix, 新規PF');
  assert.deepEqual(JSON.parse(JSON.stringify(rAdd.added)), ['Netflix', '新規PF']);
  const rDup = ctx.addWatchPersonChips('platform', 'Netflix');
  assert.equal(rDup.duplicates.length, 1);

  // IME guard check in index.html
  const html = fs.readFileSync(path.join(process.cwd(), 'index.html'), 'utf8');
  assert.ok(html.includes('id="w-platform-input"'));
  assert.ok(html.includes("if(isPlainEnterKey(event,this)){event.preventDefault();addWatchPersonFromInput('platform');}"));

  // 2. Detail view platform chip 1-tap reverse lookup without opening edit modal
  ctx.document.getElementById('modal-watch').classList.remove('open');
  ctx.openWatchDetailView(10, '10');
  const detailHtml = ctx.document.getElementById('watch-detail-view').innerHTML;
  assert.ok(detailHtml.includes('data-tag-type="platform"'));
  assert.ok(detailHtml.includes('data-tag-name="Netflix"'));

  // Clicking chip button must NOT trigger Stage 3 edit modal
  ctx.onDetailContentTap('watch', 10, '10', { target: { closest: (sel) => (sel.includes('button') ? {} : null) } });
  assert.equal(ctx.document.getElementById('modal-watch').classList.contains('open'), false);

  // Tapping platform chip triggers reverse lookup with platformTag=Netflix and auto-switches status to ALL
  await ctx.onWatchPersonChipTap({ dataset: { tagType: 'platform', tagName: 'Netflix' } });
  assert.equal(ctx.document.getElementById('watch-detail-view').style.display, 'none');
  assert.equal(vm.runInContext('statusFilter', ctx), 'ALL');
  assert.equal(requested[requested.length - 1].platformTag, 'Netflix');

  // Clearing tags restores status back to 進行中
  await ctx.clearWatchTagFilters();
  assert.equal(vm.runInContext('statusFilter', ctx), '進行中');
});
