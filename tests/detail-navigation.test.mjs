import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { loadFrontendContext } from './helpers/load-scripts.mjs';

test('3-74 Diary detail prev/next navigation, boundary disabled, no wrap, Leaflet cleanup, scroll reset, and offline cache context', async () => {
  let mapCreateCount = 0;
  let mapRemoveCount = 0;
  let scrollCalls = [];

  const mockMapObj = () => ({
    setView() { return this; },
    fitBounds() { return this; },
    on() { return this; },
    invalidateSize() {},
    remove() { mapRemoveCount++; },
  });

  const { ctx, elements } = loadFrontendContext({
    extraGlobals: {
      IntersectionObserver: class { observe() {} disconnect() {} },
      L: {
        map() { mapCreateCount++; return mockMapObj(); },
        tileLayer() { return { on() { return this; }, addTo() { return this; } }; },
        divIcon: (o) => o,
        marker() { return { bindPopup() { return this; }, addTo() { return this; } }; },
        polyline() { return { addTo() { return this; } }; },
        latLngBounds: () => ({}),
      },
      window: {
        scrollY: 320,
        scrollTo(x, y) { scrollCalls.push([x, y]); },
      },
      fetch: async () => ({
        ok: true,
        text: async () => JSON.stringify({
          ok: true,
          entries: [
            { row: 3, id: 'd3', date: '2026-12-06', weekday: '日', title: '最新日記', body: 'B3', locations: [{ name: '東京', lat: 35.68, lng: 139.76 }] },
            { row: 2, id: 'd2', date: '2026-12-05', weekday: '土', title: '真ん中日記', body: 'B2', locations: [{ name: '新宿', lat: 35.69, lng: 139.70 }] },
            { row: 1, id: 'd1', date: '2026-12-04', weekday: '金', title: '最古日記', body: 'B1', locations: [] },
          ],
          yearCounts: [{ year: 2026, count: 3 }],
          locationPresets: [],
        }),
      }),
    },
  });

  ctx.document.getElementById('diary-list').querySelectorAll = () => [];
  ctx.document.getElementById('diary-detail-view').querySelectorAll = () => [];
  ctx.scrollTo = (x, y) => { scrollCalls.push([x, y]); };
  ctx.scrollY = 320;

  await ctx.loadDiaryData(false);

  // Open first (newest) diary d3 -> index 0 (1 / 3)
  ctx.openDiaryDetailView(3, 'd3', { scrollY: 320 });
  const html1 = elements.get('diary-detail-view').innerHTML;
  assert.equal(html1.includes('1 / 3'), true);
  assert.match(html1, /id="diary-detail-prev"[^>]*disabled/);
  assert.doesNotMatch(html1, /id="diary-detail-next"[^>]*disabled/);
  assert.equal(mapCreateCount, 1);

  // Boundary guard: navigating -1 at index 0 does nothing (no loop)
  assert.equal(ctx.navigateDiaryDetail(-1), false);
  assert.equal(elements.get('diary-detail-view').innerHTML.includes('最新日記'), true);

  // Navigate +1 (next / older) -> d2 (2 / 3): destroys old Leaflet map first and resets scrollTop=0
  elements.get('diary-detail-view').scrollTop = 180;
  assert.equal(ctx.navigateDiaryDetail(1), true);
  assert.equal(mapRemoveCount >= 1, true);
  assert.equal(mapCreateCount, 2);
  assert.equal(elements.get('diary-detail-view').scrollTop, 0);
  const html2 = elements.get('diary-detail-view').innerHTML;
  assert.equal(html2.includes('2 / 3'), true);
  assert.equal(html2.includes('真ん中日記'), true);
  assert.doesNotMatch(html2, /id="diary-detail-prev"[^>]*disabled/);
  assert.doesNotMatch(html2, /id="diary-detail-next"[^>]*disabled/);

  // Navigate +1 -> d1 (3 / 3): next disabled
  assert.equal(ctx.navigateDiaryDetail(1), true);
  const html3 = elements.get('diary-detail-view').innerHTML;
  assert.equal(html3.includes('3 / 3'), true);
  assert.equal(html3.includes('最古日記'), true);
  assert.match(html3, /id="diary-detail-next"[^>]*disabled/);
  assert.equal(ctx.navigateDiaryDetail(1), false);

  // Closing restores original list scrollY (320)
  scrollCalls = [];
  ctx.closeDiaryDetailView(true);
  assert.deepEqual(scrollCalls[scrollCalls.length - 1], [0, 320]);

  // CSS min tap target 44x44 check
  const css = fs.readFileSync(path.join(process.cwd(), 'css/style.css'), 'utf8');
  assert.match(css, /\.detail-nav-btn[\s\S]*min-width:\s*44px/);
  assert.match(css, /\.detail-nav-btn[\s\S]*min-height:\s*44px/);
});

test('3-74 Watch detail prev/next navigation, edit lock, modal key guards, and Wiki async generation guard', async () => {
  let resolveWikiSearch;
  const { ctx, elements } = loadFrontendContext({
    extraGlobals: {
      IntersectionObserver: class { observe() {} disconnect() {} },
      fetch: async (_url, opts) => {
        const body = opts && opts.body ? JSON.parse(opts.body) : null;
        if (body && body.action === 'searchWikiCandidates') {
          return await new Promise((resolve) => {
            resolveWikiSearch = (jsonStr) => resolve({ ok: true, text: async () => jsonStr });
          });
        }
        return {
          ok: true,
          text: async () => JSON.stringify({
            ok: true,
            entries: [
              { row: 11, id: 'w1', title: '作品A', status: '進行中', category: '映画', updatedAt: '2026-12-06 12:00:00' },
              { row: 12, id: 'w2', title: '作品B', status: '進行中', category: '映画', updatedAt: '2026-12-06 11:00:00' },
              { row: 13, id: 'w3', title: '作品C', status: '完了', category: '映画', updatedAt: '2026-12-06 10:00:00' },
            ],
            yearCounts: [{ year: 2026, count: 3 }],
          }),
        };
      },
    },
  });

  await ctx.loadWatchData();
  // Default statusFilter is '進行中', so visible list is [w1, w2] (2 items)
  ctx.openWatchDetailView(11, 'w1');
  assert.equal(elements.get('watch-detail-view').innerHTML.includes('1 / 2'), true);

  // PC Keyboard ArrowRight moves to w2, ArrowLeft moves back to w1
  let prevented = false;
  ctx.handleDetailArticleKeydown({ key: 'ArrowRight', target: { tagName: 'BODY' }, preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.equal(elements.get('watch-detail-view').innerHTML.includes('作品B'), true);
  assert.equal(elements.get('watch-detail-view').innerHTML.includes('2 / 2'), true);

  // Input/textarea focus blocks ArrowLeft
  ctx.handleDetailArticleKeydown({ key: 'ArrowLeft', target: { tagName: 'TEXTAREA' }, preventDefault() {} });
  assert.equal(elements.get('watch-detail-view').innerHTML.includes('作品B'), true);

  // Upper modal (#modal-image, #modal-diary-map, #modal-conflict) blocks ArrowLeft
  for (const modalId of ['modal-image', 'modal-diary-map', 'modal-conflict']) {
    elements.get(modalId).classList.add('open');
    ctx.handleDetailArticleKeydown({ key: 'ArrowLeft', target: { tagName: 'BODY' }, preventDefault() {} });
    assert.equal(elements.get('watch-detail-view').innerHTML.includes('作品B'), true, `${modalId} must block ArrowLeft`);
    elements.get(modalId).classList.remove('open');
  }

  // Inline edit mode locks navigation
  await ctx.startInlineEdit('watch', 12);
  assert.equal(ctx.navigateWatchDetail(-1), false);
  ctx.cancelInlineEdit();

  // Now ArrowLeft works again -> back to w1
  ctx.handleDetailArticleKeydown({ key: 'ArrowLeft', target: { tagName: 'BODY' }, preventDefault() {} });
  assert.equal(elements.get('watch-detail-view').innerHTML.includes('作品A'), true);

  // Async Wiki generation guard: start search for w1, navigate to w2 before response arrives -> stale response is discarded
  const pSearch = ctx.openWikiPreviewModal(11, 'w1');
  await Promise.resolve();
  ctx.closeWikiPreviewModal();
  ctx.navigateWatchDetail(1); // Now at w2, generation incremented
  resolveWikiSearch(JSON.stringify({ ok: true, queryTitle: '作品A', candidates: [{ title: '古い記事A候補' }] }));
  await pSearch;
  assert.equal(elements.get('wiki-candidates-body').innerHTML.includes('古い記事A候補'), false);
});
