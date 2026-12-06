import test from 'node:test';
import assert from 'node:assert/strict';
import { loadFrontendContext, loadGasContext } from './helpers/load-scripts.mjs';

test('3-73 GAS Diary updatedAt column auto-setup, conflict detection, blank non-conflict, force overwrite, idempotency, and photo upload', () => {
  const rows = [
    ['ID', '日付', '曜日', '時刻', 'タイトル', '本文', '場所', '画像数', '画像名', '画像URL', '画像', 'DocURL', 'ステータス'],
    [1, '2026-12-01', '火', '09:00', '既存日記', '既存本文', '', 0, '', '', '', '', 'imported'],
  ];
  const numberFormats = new Map();
  const mockSheet = {
    getLastRow: () => rows.length,
    getLastColumn: () => rows[0].length,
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

  let fakeNow = '2026-12-06 10:00:00';
  let fileSeq = 1;
  const savedFiles = [];
  const mockFolder = {
    createFile(blob) {
      const id = `file_${fileSeq++}`;
      savedFiles.push({ id, name: blob.name });
      return { getId: () => id };
    },
  };

  const { ctx } = loadGasContext({
    extraGlobals: {
      Utilities: {
        formatDate: (_d, _tz, fmt) => {
          if (fmt === 'yyyy-MM-dd') return fakeNow.slice(0, 10);
          if (fmt === 'HH:mm') return fakeNow.slice(11, 16);
          return fakeNow;
        },
        base64Decode: (s) => s,
        newBlob: (bytes, mime, name) => ({ bytes, mime, name }),
      },
      SpreadsheetApp: {
        openById: () => ({
          getSpreadsheetTimeZone: () => 'Asia/Tokyo',
          getSheetByName: (name) => (name === '日記DB' ? mockSheet : null),
        }),
      },
      DriveApp: {
        getFolderById: () => ({
          getFoldersByName: () => ({ hasNext: () => true, next: () => mockFolder }),
        }),
      },
    },
  });

  // 1) uploadDiaryPhotoAction + idempotency
  const up1 = ctx.uploadDiaryPhotoAction({
    date: '2026-12-06',
    clientRequestId: 'photo_req_1',
    photo: { name: 'a.jpg', base64: 'AAA', ts: 100 },
  });
  assert.equal(up1.ok, true);
  assert.equal(up1.fileId, 'file_1');
  const upDup = ctx.uploadDiaryPhotoAction({
    date: '2026-12-06',
    clientRequestId: 'photo_req_1',
    photo: { name: 'a.jpg', base64: 'AAA', ts: 100 },
  });
  assert.equal(upDup.deduplicated, true);
  assert.equal(savedFiles.length, 1);

  // 2) addDiaryEntry creates 更新日時 header, attaches pre-uploaded photo, prevents duplicate clientRequestId
  const added = ctx.addDiaryEntry({
    date: '2026-12-06',
    time: '10:00',
    title: 'オフライン日記',
    body: 'テスト本文',
    clientRequestId: 'diary_req_1',
    uploadedPhotos: [{ fileId: up1.fileId, name: up1.name, url: up1.url }],
  });
  assert.equal(added.ok, true);
  assert.equal(added.entry.updatedAt, '2026-12-06 10:00:00');
  assert.equal(added.entry.imageCount, 1);
  assert.deepEqual(Array.from(added.entry.imageIds), ['file_1']);
  // Existing row 1 (row index 1) was NOT rewritten
  assert.equal(rows[1][17] || '', '');

  const addedDup = ctx.addDiaryEntry({
    date: '2026-12-06',
    time: '10:00',
    title: 'オフライン日記',
    body: 'テスト本文変更なし',
    clientRequestId: 'diary_req_1',
  });
  assert.equal(addedDup.deduplicated, true);
  assert.equal(rows.length, 3);

  // 3) Blank updatedAt on existing row 2 -> non-conflict, stamps updatedAt
  fakeNow = '2026-12-06 10:05:00';
  const updLegacy = ctx.updateDiaryEntry({
    row: 2,
    id: 1,
    body: '既存行の初回更新',
    baseUpdatedAt: '',
  });
  assert.equal(updLegacy.ok, true);
  assert.equal(updLegacy.entry.updatedAt, '2026-12-06 10:05:00');

  // 4) Conflict detection when server updatedAt > baseUpdatedAt
  const conflictRes = ctx.updateDiaryEntry({
    row: 2,
    id: 1,
    body: '古い端末からの上書き',
    baseUpdatedAt: '2026-12-06 10:00:00',
  });
  assert.equal(conflictRes.ok, false);
  assert.equal(conflictRes.conflict, true);
  assert.equal(conflictRes.serverEntry.body, '既存行の初回更新');

  // 5) force: true overwrites despite stale baseUpdatedAt
  fakeNow = '2026-12-06 10:10:00';
  const forcedRes = ctx.updateDiaryEntry({
    row: 2,
    id: 1,
    body: '自分の内容で強制上書き',
    baseUpdatedAt: '2026-12-06 10:00:00',
    force: true,
  });
  assert.equal(forcedRes.ok, true);
  assert.equal(forcedRes.entry.body, '自分の内容で強制上書き');
  assert.equal(forcedRes.entry.updatedAt, '2026-12-06 10:10:00');
});

test('3-73 GAS Watch idempotency and conflict detection on updateWatchCard / updateWatchFull', () => {
  const rows = [
    ['ID', '自動補完', 'タイトル', '区分', '鑑賞日', 'ステータス', '評価', 'プラットフォーム', '公開年', '出演者', '監督・スタッフ', '作品概要', '感想・メモ', '関連URL', 'Notion元URL', '更新日時'],
    [10, false, '映画X', '映画', '2026-12-01', '進行中', '4', 'Netflix', '2025', '', '', '', '元メモ', '', '', '2026-12-06 11:00:00'],
  ];
  const mockSheet = {
    getLastRow: () => rows.length,
    getLastColumn: () => rows[0].length,
    appendRow(r) { rows.push(r.slice()); },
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
          while (rows[row - 1].length < col) rows[row - 1].push('');
          rows[row - 1][col - 1] = v;
        },
        setNumberFormat() {},
      };
    },
  };

  const fakeNow = '2026-12-06 12:00:00';
  const { ctx } = loadGasContext({
    extraGlobals: {
      Utilities: { formatDate: (_d, _tz, fmt) => (fmt === 'yyyy-MM-dd' ? fakeNow.slice(0, 10) : fakeNow) },
      SpreadsheetApp: {
        openById: () => ({ getSheetByName: (n) => (n === '鑑賞記録DB' ? mockSheet : null) }),
      },
    },
  });

  // Duplicate addWatchEntry blocked by clientRequestId
  const w1 = ctx.addWatchEntry({ title: '映画Y', category: '映画', clientRequestId: 'watch_req_1' });
  assert.equal(w1.ok, true);
  const wDup = ctx.addWatchEntry({ title: '映画Y', category: '映画', clientRequestId: 'watch_req_1' });
  assert.equal(wDup.deduplicated, true);
  assert.equal(rows.length, 3);

  // updateWatchCard conflict
  const c1 = ctx.updateWatchCard({ row: 2, id: 10, memo: '競合メモ', baseUpdatedAt: '2026-12-06 10:00:00' });
  assert.equal(c1.ok, false);
  assert.equal(c1.conflict, true);
  assert.equal(c1.serverEntry.memo, '元メモ');

  // updateWatchFull conflict + force
  const c2 = ctx.updateWatchFull({ row: 2, id: 10, title: '映画X', memo: '競合フル', baseUpdatedAt: '2026-12-06 10:00:00' });
  assert.equal(c2.ok, false);
  assert.equal(c2.conflict, true);
  const okForce = ctx.updateWatchFull({ row: 2, id: 10, title: '映画X', memo: '強制フル', baseUpdatedAt: '2026-12-06 10:00:00', force: true });
  assert.equal(okForce.ok, true);
  assert.equal(okForce.entry.memo, '強制フル');
});

test('3-73 Frontend offline cache, pending overlay protection, queue merge, photo limit, and 2-choice conflict resolution', async () => {
  let navigatorOnline = true;
  let clipboardText = '';
  const posted = [];
  let nextMode = 'normal';

  const { ctx, elements } = loadFrontendContext({
    extraGlobals: {
      IntersectionObserver: class { observe() {} disconnect() {} },
      navigator: {
        get onLine() { return navigatorOnline; },
        clipboard: {
          async writeText(t) { clipboardText = t; },
        },
      },
      confirm: () => true,
      alert: () => {},
      fetch: async (url, opts) => {
        if (!navigatorOnline) throw new Error('Failed to fetch');
        const body = opts && opts.body ? JSON.parse(opts.body) : null;
        if (body) {
          posted.push(body);
          if (body.action === 'uploadDiaryPhoto') {
            return {
              ok: true,
              text: async () => JSON.stringify({ ok: true, fileId: 'drv_99', name: 'pic.jpg', url: 'https://drive.google.com/file/d/drv_99/view' }),
            };
          }
          if (body.action === 'addDiary') {
            return {
              ok: true,
              text: async () => JSON.stringify({
                ok: true,
                entry: { row: 50, id: 50, date: body.payload.date, weekday: '日', title: body.payload.title, body: body.payload.body, updatedAt: '2026-12-06 13:00:00', imageIds: ['drv_99'], imageCount: 1 },
              }),
            };
          }
          if (body.action === 'updateDiary') {
            if (nextMode === 'conflict' && !body.payload.force) {
              return {
                ok: true,
                text: async () => JSON.stringify({
                  ok: false,
                  conflict: true,
                  serverEntry: { row: 50, id: 50, date: '2026-12-06', title: 'サーバー版タイトル', body: 'サーバー本文', updatedAt: '2026-12-06 13:05:00' },
                }),
              };
            }
            return {
              ok: true,
              text: async () => JSON.stringify({
                ok: true,
                entry: { row: 50, id: 50, date: '2026-12-06', title: body.payload.title || 'サーバー版タイトル', body: body.payload.body, updatedAt: '2026-12-06 13:10:00' },
              }),
            };
          }
        }
        return {
          ok: true,
          text: async () => JSON.stringify({
            ok: true,
            entries: [{ row: 1, id: 1, date: '2026-12-05', weekday: '土', title: 'キャッシュ済日記', body: '本文1', updatedAt: '2026-12-05 20:00:00' }],
            yearCounts: [{ year: 2026, count: 1 }],
            locationPresets: [],
          }),
        };
      },
    },
  });

  ctx.resetOfflineStoreForTest();
  ctx.document.getElementById('diary-list').querySelectorAll = () => [];

  // 1) Online fetch populates cache
  await ctx.loadDiaryData(false);
  assert.equal(elements.get('diary-list').innerHTML.includes('キャッシュ済日記'), true);
  const cached = await ctx.getOfflineCacheEntry('diary');
  assert.equal(cached.entries.length, 1);

  // 2) Switch offline: delete disabled, cross-search blocked, cache readable
  navigatorOnline = false;
  await ctx.renderOfflineStatusBar();
  assert.equal(elements.get('btn-delete-diary').disabled, true);
  assert.equal(elements.get('offline-status-bar').classList.contains('show'), true);

  ctx.openCrossSearch('test');
  assert.equal(ctx.document.getElementById('modal-cross-search').classList.contains('open'), false);

  elements.get('diary-list').innerHTML = '';
  await ctx.loadDiaryData(false);
  assert.equal(elements.get('diary-list').innerHTML.includes('キャッシュ済日記'), true);

  // 3) Photo limit guard (20 photos / 20MB)
  const over21 = Array.from({ length: 21 }, (_, i) => ({ name: `p${i}.jpg`, base64: 'AAAA', ts: i }));
  const overRes = await ctx.storeOfflinePhotosForQueue('q_over', over21);
  assert.equal(overRes.ok, false);
  assert.equal(overRes.limitExceeded, true);

  // 4) Offline create + subsequent edit on same temp item -> merges/propagates cleanly + photo upload before diary
  const pOk = await ctx.storeOfflinePhotosForQueue('q_new_1', [{ name: 'pic.jpg', base64: 'BBBB', ts: 100 }]);
  assert.equal(pOk.ok, true);
  await ctx.enqueueOfflineOperation({
    queueId: 'q_new_1',
    kind: 'diary',
    action: 'addDiary',
    localTempId: 'temp-100',
    payload: { date: '2026-12-06', title: 'オフライン作成', body: '初回本文', photos: [] },
    photoIds: pOk.photoIds,
    optimisticEntry: { row: 0, id: 'temp-100', date: '2026-12-06', title: 'オフライン作成', body: '初回本文' },
  });
  // Edit same temp item while still offline -> merged into addDiary
  await ctx.enqueueOfflineOperation({
    kind: 'diary',
    action: 'updateDiary',
    localTempId: 'temp-100',
    payload: { title: 'オフライン作成(編集後)', body: '追記後本文' },
    optimisticEntry: { row: 0, id: 'temp-100', date: '2026-12-06', title: 'オフライン作成(編集後)', body: '追記後本文' },
  });

  // Pending queue item is protected from being overwritten by server cache reload
  const merged = ctx.mergeEntriesWithPendingQueue('diary', cached.entries, await ctx.getOfflineQueueItems());
  assert.equal(merged[0].title, 'オフライン作成(編集後)');
  assert.equal(merged[0]._pendingSync, true);

  // 5) Come back online -> photo uploaded first, then addDiary with uploadedPhotos, then photo deleted from IDB
  navigatorOnline = true;
  const flushRes = await ctx.flushOfflineQueue();
  assert.equal(flushRes.ok, true);
  assert.equal(flushRes.sentCount, 1);
  assert.equal(posted[0].action, 'uploadDiaryPhoto');
  assert.equal(posted[1].action, 'addDiary');
  assert.equal(posted[1].payload.uploadedPhotos[0].fileId, 'drv_99');
  assert.equal((await ctx.getOfflinePhotoStats()).count, 0);
  assert.equal((await ctx.getOfflineQueueItems()).length, 0);

  // 6) Conflict flow: pauses flush, opens 2-choice modal, resolves via OverwriteMine (force: true) & AdoptServer (copies mine)
  nextMode = 'conflict';
  await ctx.enqueueOfflineOperation({
    queueId: 'q_conf_1',
    kind: 'diary',
    action: 'updateDiary',
    row: 50,
    id: 50,
    baseUpdatedAt: '2026-12-06 13:00:00',
    payload: { row: 50, id: 50, title: '自分タイトル', body: '自分本文', baseUpdatedAt: '2026-12-06 13:00:00' },
  });
  const cFlush = await ctx.flushOfflineQueue();
  assert.equal(cFlush.conflict, true);
  assert.equal(elements.get('modal-conflict').classList.contains('open'), true);

  // Choice B: Adopt server -> copies mine to clipboard and removes queue item
  await ctx.resolveConflictAdoptServer();
  assert.equal(clipboardText.includes('自分本文'), true);
  assert.equal((await ctx.getOfflineQueueItems()).length, 0);
  assert.equal(elements.get('modal-conflict').classList.contains('open'), false);

  // Choice A: Overwrite mine -> sends force: true
  await ctx.enqueueOfflineOperation({
    queueId: 'q_conf_2',
    kind: 'diary',
    action: 'updateDiary',
    row: 50,
    id: 50,
    baseUpdatedAt: '2026-12-06 13:00:00',
    payload: { row: 50, id: 50, title: '自分タイトル2', body: '自分本文2', baseUpdatedAt: '2026-12-06 13:00:00' },
  });
  await ctx.flushOfflineQueue();
  await ctx.resolveConflictOverwriteMine();
  const lastPost = posted[posted.length - 1];
  assert.equal(lastPost.action, 'updateDiary');
  assert.equal(lastPost.payload.force, true);
  assert.equal((await ctx.getOfflineQueueItems()).length, 0);
});
