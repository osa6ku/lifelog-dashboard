import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { loadFrontendContext, loadGasContext } from './helpers/load-scripts.mjs';

test('3-81 GAS: normalizeSleepWorkoutPayload_ & updateDiaryEntry persist sleep.start, sleep.end, and steps', () => {
  const rows = [
    ['ID', '日付', '曜日', '時刻', 'タイトル', '本文', '場所', '写真枚数', '写真ファイル名', '写真URL', '画像', 'DocURL', 'データソース', '睡眠運動JSON'],
    [10, '2026-12-17', '木', '08:00', '日記', '本文', '', 0, '', '', '', '', 'webapp_entry', JSON.stringify({ sleep: { minutes: 352, deepMinutes: 90 } })],
  ];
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
        setNumberFormat() {},
      };
    },
  };

  const { ctx } = loadGasContext({
    extraGlobals: {
      Utilities: { formatDate: () => '2026-12-21 13:50:00' },
      SpreadsheetApp: {
        openById: () => ({
          getSpreadsheetTimeZone: () => 'Asia/Tokyo',
          getSheetByName: (n) => (n === '日記DB' ? mockSheet : null),
        }),
      },
    },
  });

  // 1) updateDiaryEntry saves sleep.start, sleep.end, steps, and omits distanceKm when null/0
  const upd = ctx.updateDiaryEntry({
    row: 2,
    id: 10,
    sleepWorkout: {
      steps: 8240,
      sleep: { minutes: 352, deepMinutes: 90, start: '00:02', end: '06:04' },
      workouts: [{ type: 'ゴルフ', minutes: 120, distanceKm: null }],
    },
  });
  assert.equal(upd.ok, true);
  assert.equal(upd.entry.sleepWorkout.steps, 8240);
  assert.equal(upd.entry.sleepWorkout.sleep.minutes, 352);
  assert.equal(upd.entry.sleepWorkout.sleep.deepMinutes, 90);
  assert.equal(upd.entry.sleepWorkout.sleep.start, '00:02');
  assert.equal(upd.entry.sleepWorkout.sleep.end, '06:04');
  assert.equal(upd.entry.sleepWorkout.workouts[0].type, 'ゴルフ');
  assert.equal(upd.entry.sleepWorkout.workouts[0].distanceKm, undefined);

  // 2) Re-read via getDiaryEntries confirms persistence
  const entries = ctx.getDiaryEntries(0);
  assert.equal(entries[0].sleepWorkout.steps, 8240);
  assert.equal(entries[0].sleepWorkout.sleep.start, '00:02');
  assert.equal(entries[0].sleepWorkout.sleep.end, '06:04');

  // 3) steps-only payload (no sleep, no workouts) is also persisted
  const normStepsOnly = ctx.normalizeSleepWorkoutPayload_({ steps: 5432 });
  assert.equal(normStepsOnly.steps, 5432);
  assert.equal(normStepsOnly.sleep, undefined);
});

test('3-81 Frontend: 5 icon-only SVG tabs, midnight-crossing avg time, sleep & exercise views', () => {
  // 1) Verify index.html 5-tab icon-only SVG bar & default active diary
  const html = fs.readFileSync(path.join(process.cwd(), 'index.html'), 'utf8');
  const navMatch = html.match(/<nav class="bottom-nav"[\s\S]*?<\/nav>/);
  assert.ok(navMatch, 'bottom-nav should exist');
  const navHtml = navMatch[0];
  const btnIds = Array.from(navHtml.matchAll(/id="(nav-[a-z]+)"/g)).map(m => m[1]);
  assert.deepEqual(btnIds, ['nav-watch', 'nav-diary', 'nav-nutrition', 'nav-sleep', 'nav-exercise']);
  // Each button has aria-label and an SVG, and no visible Japanese label text inside button
  for (const label of ['鑑賞記録', '日記', '食事・栄養', '睡眠', '運動']) {
    assert.ok(navHtml.includes(`aria-label="${label}"`), `Missing aria-label=${label}`);
  }
  const svgCount = (navHtml.match(/<svg class="nav-svg"/g) || []).length;
  assert.equal(svgCount, 5);
  assert.equal((navHtml.match(/class="icon-outline"/g) || []).length, 5, 'All 5 tabs should have outline icon group');
  assert.equal((navHtml.match(/class="icon-filled"/g) || []).length, 5, 'All 5 tabs should have filled icon group');
  assert.equal(navHtml.includes('<span>日記</span>'), false, 'Tab bar should be icon-only without text labels');
  assert.ok(navHtml.includes('class="nav-btn active" id="nav-diary"'), 'Default active tab must remain diary');

  // 2) Verify CSS 5-column grid, per-tab theme colors (--tab-*-bg), outline/fill toggle, and overflow-x: clip
  const css = fs.readFileSync(path.join(process.cwd(), 'css/style.css'), 'utf8');
  assert.ok(css.includes('grid-template-columns: repeat(5, 1fr)'), 'bottom-nav should use 5-column grid');
  assert.ok(css.includes('overflow-x: clip'), 'CSS should prefer overflow-x: clip');
  for (const k of ['watch', 'diary', 'nutrition', 'sleep', 'exercise']) {
    assert.ok(css.includes(`--tab-${k}:`), `CSS should define --tab-${k}`);
    assert.ok(css.includes(`--tab-${k}-bg:`), `CSS should define --tab-${k}-bg`);
    assert.ok(css.includes(`#nav-${k}.active`), `CSS should style #nav-${k}.active`);
  }
  assert.ok(css.includes('.nav-btn.active .nav-svg .icon-filled { display: block; }'), 'Active tab should switch to filled icon');

  // 3) Test midnight-crossing average time, sleep view, exercise view, and switchTab
  const { ctx, elements } = loadFrontendContext();
  assert.equal(ctx.computeAverageTimeHm(['23:00', '01:00']), '00:00');
  assert.equal(ctx.computeAverageTimeHm(['23:27', '00:13']), '23:50');
  assert.equal(ctx.computeAverageTimeHm(['05:30', '06:30']), '06:00');
  assert.equal(ctx.computeAverageTimeHm([]), '');

  vm.runInContext(`
    healthDiaryData = [
      {
        date: '2026-12-21',
        sleepWorkout: {
          steps: 8240,
          sleep: { minutes: 343, deepMinutes: 53, start: '00:12', end: '06:05' },
          workouts: [{ type: 'ゴルフ', minutes: 120 }]
        }
      },
      {
        date: '2026-12-20',
        sleepWorkout: {
          steps: 6000,
          sleep: { minutes: 356, deepMinutes: 82, start: '23:48', end: '06:05' }
        }
      },
      {
        // Older entry without start/end and without steps/workouts
        date: '2026-12-12',
        sleepWorkout: {
          sleep: { minutes: 400, deepMinutes: 90 }
        }
      },
      {
        // Day within 30 days (outside 14 days) to verify 30-day average differs from 7-day average
        date: '2026-11-28',
        sleepWorkout: {
          steps: 12000,
          sleep: { minutes: 480, deepMinutes: 120 }
        }
      }
    ];
    diaryData = healthDiaryData.slice();
  `, ctx);

  ctx.renderSleepView('2026-12-21');
  const sleepSum = elements.get('sleep-summary').innerHTML;
  const sleepList = elements.get('sleep-list').innerHTML;
  // 7-day avg = (343+356)/2 = 350m = 5時間50分; 30-day avg = (343+356+400+480)/4 = 395m = 6時間35分
  assert.ok(sleepSum.includes('5時間50分'), `Expected 7-day avg 5時間50分, got: ${sleepSum}`);
  assert.ok(sleepSum.includes('6時間35分'), `Expected 30-day avg 6時間35分, got: ${sleepSum}`);
  // Average start of 00:12 and 23:48 is 00:00 (midnight-crossing!)
  assert.ok(sleepSum.includes('平均就寝 <strong>00:00</strong>'), `Expected avg bedtime 00:00, got: ${sleepSum}`);
  assert.ok(sleepSum.includes('平均起床 <strong>06:05</strong>'), `Expected avg wake 06:05, got: ${sleepSum}`);
  assert.ok(sleepList.includes('00:12 〜 06:05'), '12-21 should display start/end time');
  assert.ok(sleepList.includes('睡眠：5時間43分（深い睡眠53分）'), 'Sleep format should match existing diary format');
  assert.ok(sleepList.includes('データなし'), 'Missing days should display データなし');
  // 12-12 has no start/end -> should show duration without time range badge on that row
  const row12 = sleepList.split('health-day-card').find(seg => seg.includes('2026-12-12'));
  assert.ok(row12 && row12.includes('6時間40分') && !row12.includes('〜'), 'Legacy entry without start/end should omit time');

  ctx.renderExerciseView('2026-12-21');
  const exSum = elements.get('exercise-summary').innerHTML;
  const exList = elements.get('exercise-list').innerHTML;
  // 7-day avg steps = (8240+6000)/2 = 7120; 30-day avg = (8240+6000+12000)/3 = 8747
  assert.ok(exSum.includes('7,120 歩'), `Expected 7-day avg 7,120 歩, got: ${exSum}`);
  assert.ok(exSum.includes('8,747 歩'), `Expected 30-day avg 8,747 歩, got: ${exSum}`);
  assert.ok(exList.includes('8,240 歩'), '12-21 should show steps');
  assert.ok(exList.includes('運動：ゴルフ 2時間'), '12-21 should show secondary workout without 0km');
  assert.ok(exList.includes('データなし'), 'Days without steps should show データなし');

  // switchTab toggles sleep and exercise views and active classes
  ctx.switchTab('sleep', { skipUnsavedCheck: true });
  assert.equal(elements.get('view-sleep').style.display, 'block');
  assert.equal(elements.get('view-diary').style.display, 'none');
  assert.equal(elements.get('nav-sleep').classList.contains('active'), true);
  assert.equal(elements.get('nav-diary').classList.contains('active'), false);

  ctx.switchTab('exercise', { skipUnsavedCheck: true });
  assert.equal(elements.get('view-exercise').style.display, 'block');
  assert.equal(elements.get('view-sleep').style.display, 'none');
  assert.equal(elements.get('nav-exercise').classList.contains('active'), true);
});

test('3-83: 5-tab theme colors (#8B5CF6/#F59E0B/#10B981/#6366F1/#EF4444) + 15% pill bg & offline cache version invalidation', async () => {
  const css = fs.readFileSync(path.join(process.cwd(), 'css/style.css'), 'utf8');
  const expectedColors = [
    ['watch', '#8B5CF6', 'rgba(139, 92, 246, 0.15)'],
    ['diary', '#F59E0B', 'rgba(245, 158, 11, 0.15)'],
    ['nutrition', '#10B981', 'rgba(16, 185, 129, 0.15)'],
    ['sleep', '#6366F1', 'rgba(99, 102, 241, 0.15)'],
    ['exercise', '#EF4444', 'rgba(239, 68, 68, 0.15)'],
  ];
  for (const [k, hex, bg] of expectedColors) {
    assert.ok(css.includes(`--tab-${k}: ${hex};`), `Expected --tab-${k}: ${hex}`);
    assert.ok(css.includes(`--tab-${k}-bg: ${bg};`), `Expected --tab-${k}-bg: ${bg}`);
  }

  // Offline cache version invalidation when online, fallback preserved when offline/network failure
  let isOnline = true;
  const { ctx } = loadFrontendContext({
    navigator: {
      get onLine() { return isOnline; },
    },
  });
  ctx.resetOfflineStoreForTest();

  // Seed stale cache from older version + pending queue item
  await ctx.idbPut('cache', { key: 'diary', appVersion: 'v1.59.0', entries: [{ id: 1, title: '旧キャッシュ' }] }, 'key');
  await ctx.idbPut('queue', { queueId: 'q1', kind: 'diary', action: 'updateDiary', payload: { id: 1 } }, 'queueId');

  // While offline, stale cache is still returned as fallback and NOT invalidated
  isOnline = false;
  const offlineRes = await ctx.invalidateStaleOfflineCacheOnVersionMismatch();
  assert.deepEqual(Array.from(offlineRes.invalidated), []);
  const fallbackEntry = await ctx.getOfflineCacheEntry('diary');
  assert.ok(fallbackEntry && fallbackEntry.entries[0].title === '旧キャッシュ');

  // Even if online during a network-failure fallback (allowStaleOnOffline: true), stale cache is returned
  isOnline = true;
  const netFailFallback = await ctx.getOfflineCacheEntry('diary', { allowStaleOnOffline: true });
  assert.ok(netFailFallback && netFailFallback.entries[0].title === '旧キャッシュ');

  // On normal online check / startup invalidation, stale cache is invalidated while queue is preserved
  const invRes = await ctx.invalidateStaleOfflineCacheOnVersionMismatch();
  assert.deepEqual(Array.from(invRes.invalidated), ['diary']);
  assert.equal(await ctx.getOfflineCacheEntry('diary'), null);
  const queueAfter = await ctx.getOfflineQueueItems();
  assert.equal(queueAfter.length, 1, 'Pending offline queue must be preserved on cache invalidation');

  // Saving fresh cache stamps current APP_VERSION and reads back cleanly online
  await ctx.saveOfflineCache('diary', { entries: [{ id: 2, title: '最新キャッシュ' }] });
  const fresh = await ctx.getOfflineCacheEntry('diary');
  assert.ok(fresh && fresh.appVersion === vm.runInContext('APP_VERSION', ctx));
  assert.equal(fresh.entries[0].title, '最新キャッシュ');

  // 3-83 follow-up: Exercise tab icon is a sneaker with identical outline/filled silhouette, stroke-width 2.2, inactive #64748B
  const html = fs.readFileSync(path.join(process.cwd(), 'index.html'), 'utf8');
  const exBtnMatch = html.match(/id="nav-exercise"[\s\S]*?<\/button>/);
  assert.ok(exBtnMatch, 'nav-exercise button should exist');
  const exBtnHtml = exBtnMatch[0];
  assert.equal(exBtnHtml.includes('<circle'), false, 'Exercise icon should be a sneaker, not a running figure');
  assert.ok(exBtnHtml.includes('stroke-width="2.2"'), 'Exercise sneaker SVG should use stroke-width 2.2');
  const outlinePath = exBtnHtml.match(/class="icon-outline"[\s\S]*?<path d="([^"]+)"/);
  const filledPath = exBtnHtml.match(/class="icon-filled"[\s\S]*?<path d="([^"]+)"/);
  assert.ok(outlinePath && filledPath, 'Exercise sneaker should have outline and filled paths');
  assert.equal(outlinePath[1], filledPath[1], 'Exercise sneaker outline and filled silhouettes must be identical');
  assert.ok(css.includes('#nav-exercise { color: #64748B; }'), 'Inactive exercise tab should use #64748B');
});
