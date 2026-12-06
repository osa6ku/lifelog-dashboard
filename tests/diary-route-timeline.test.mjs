import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { loadFrontendContext } from './helpers/load-scripts.mjs';

const at = (h, m) => new Date(2026, 11, 6, h, m, 0).getTime();

test('3-76 buildDiaryTimelineModel: aggregation, step numbers, untimed/coordless, and draft wrapper consistency', () => {
  const { ctx } = loadFrontendContext();
  const locs = [
    { name: 'B店', lat: 35.2, lng: 139.2, time: '10:45' },
    { name: '駅', lat: 35.1, lng: 139.1, time: '09:00' },
    { name: ' 駅 ', lat: null, lng: null, time: '09:30' },
    { name: '座標なしカフェ', lat: null, lng: null, time: '12:00' },
    { name: '時刻なし公園', lat: 35.3, lng: 139.3 },
  ];
  const model = ctx.buildDiaryTimelineModel(locs);
  assert.equal(model.hasLocations, true);
  assert.equal(model.stays.length, 3);
  assert.deepEqual(Array.from(model.stays, s => s.step), [1, 2, 3]);
  assert.equal(model.stays[0].text, '09:00〜09:30 駅に滞在');
  assert.equal(model.stays[0].hasCoord, true);
  assert.equal(model.stays[2].hasCoord, false);
  assert.equal(model.untimed[0].step, 4);
  assert.equal(model.untimed[0].hasCoord, true);
  const moves = model.steps.filter(s => s.kind === 'move');
  assert.equal(moves[0].text, '09:30 駅からB店へ移動（1時間15分）');

  // Draft wrapper uses same model (no double logic)
  const draft = ctx.generateDiaryTimelineDraft(locs);
  assert.equal(draft.text, model.steps.map(s => s.text).concat(model.untimed.map(u => u.text)).join('\n'));

  // Map points: pins numbered by step, coordless stays have no pin
  const pts = ctx.buildRouteTimelineMapPoints(model);
  assert.deepEqual(Array.from(pts, p => p.order), [1, 2, 4]);

  assert.equal(ctx.buildDiaryTimelineModel([]).hasLocations, false);
});

test('3-76 matchPhotosToTimelineStays: half-open intervals, last stay to 23:59, before-first ignored, no ts ignored, other date ignored', () => {
  const { ctx } = loadFrontendContext();
  const model = ctx.buildDiaryTimelineModel([
    { name: 'A', time: '10:00' },
    { name: 'A', time: '10:30' },
    { name: 'B', time: '11:00' },
    { name: 'C', time: '13:00' },
  ]);
  const photos = [
    { fileId: 'before', ts: at(9, 59) },
    { fileId: 'a1', ts: at(10, 0) },
    { fileId: 'a2', ts: at(10, 59) },
    { fileId: 'boundaryB', ts: at(11, 0) },
    { fileId: 'b2', ts: at(12, 59) },
    { fileId: 'c1', ts: at(13, 0) },
    { fileId: 'cLate', ts: at(23, 59) },
    { fileId: 'nots' },
    { fileId: 'otherDay', ts: new Date(2026, 11, 5, 11, 30).getTime() },
  ];
  const map = ctx.matchPhotosToTimelineStays(model, photos, { dateStr: '2026-12-06' });
  const ids = (step) => Array.from(map.get(step) || [], p => p.fileId);
  assert.deepEqual(ids(1), ['a1', 'a2']); // A: [10:00, 11:00)
  assert.deepEqual(ids(2), ['boundaryB', 'b2']); // B: [11:00, 13:00), boundary not duplicated into A
  assert.deepEqual(ids(3), ['c1', 'cLate']); // last: [13:00, 24:00)
  const allIds = [1, 2, 3].flatMap(ids);
  assert.equal(allIds.includes('before'), false);
  assert.equal(allIds.includes('nots'), false);
  assert.equal(allIds.includes('otherDay'), false);
  assert.equal(allIds.filter(x => x === 'boundaryB').length, 1);

  // No ts info available in entry -> no photo rows (stage A fallback)
  const infos = ctx.getDiaryPhotoTimeInfos({ imageIds: ['x'], imageUrls: [''] });
  assert.equal(infos[0].ts, null);
  const infos2 = ctx.getDiaryPhotoTimeInfos({ imageIds: ['x', 'y'], imageTimestamps: [at(10, 5), 0] });
  assert.equal(infos2[0].ts, at(10, 5));
  assert.equal(infos2[1].ts, null);
});

test('3-76 Route timeline modal: z-order below #modal-image, list row tap pans map, photo opens gallery, Esc stages, zero-location guard, destroy on close', () => {
  let mapCreate = 0;
  let mapRemove = 0;
  let lastSetView = null;
  const markerHandlers = [];
  const { ctx } = loadFrontendContext({
    extraGlobals: {
      IntersectionObserver: class { observe() {} disconnect() {} },
      L: {
        map() {
          mapCreate++;
          return {
            setView(v, z) { lastSetView = [v, z]; return this; },
            fitBounds() { return this; },
            invalidateSize() {},
            remove() { mapRemove++; },
          };
        },
        tileLayer() { return { on() { return this; }, addTo() { return this; } }; },
        divIcon: (o) => o,
        marker() {
          const m = { on(ev, fn) { markerHandlers.push([ev, fn]); return m; }, bindPopup() { return m; }, addTo() { return m; }, openPopup() {} };
          return m;
        },
        polyline() { return { addTo() { return this; } }; },
        latLngBounds: () => ({}),
      },
    },
  });
  ctx.document.getElementById('route-timeline-list').querySelectorAll = () => [];

  ctx.__seed = [
    {
      row: 5, id: 'd5', date: '2026-12-06', title: '散歩',
      imageIds: ['p1'], imageUrls: ['https://drive.google.com/file/d/p1/view'], imageTimestamps: [at(10, 10)],
      locations: [
        { name: '公園', lat: 35.1, lng: 139.1, time: '10:00' },
        { name: 'カフェ', lat: 35.2, lng: 139.2, time: '11:00' },
      ],
    },
    { row: 6, id: 'd6', date: '2026-12-06', title: '位置なし', locations: [] },
  ];
  vm.runInContext('diaryData = __seed;', ctx);

  // 0 locations: view cannot open
  assert.equal(ctx.openRouteTimelineByDiary(6, 'd6'), false);
  assert.equal(ctx.document.getElementById('modal-diary-route-timeline').classList.contains('open'), false);

  assert.equal(ctx.openRouteTimelineByDiary(5, 'd5'), true);
  assert.equal(ctx.document.getElementById('modal-diary-route-timeline').classList.contains('open'), true);
  assert.equal(mapCreate, 1);
  const listHtml = ctx.document.getElementById('route-timeline-list').innerHTML;
  assert.equal(listHtml.includes('10:00 公園に滞在'), true);
  assert.equal(listHtml.includes('route-tl-thumb'), true); // photo at 10:10 attached to 公園 row
  assert.equal(listHtml.includes('公園からカフェへ移動（1時間）'), true);

  // list row tap pans map to that pin
  assert.equal(ctx.focusRouteTimelineStep(2), true);
  assert.equal(lastSetView[0][0] !== undefined, true);

  // z-index order: route(60) < image(65) < expanded map(85)
  const css = fs.readFileSync(path.join(process.cwd(), 'css/style.css'), 'utf8');
  const html = fs.readFileSync(path.join(process.cwd(), 'index.html'), 'utf8');
  assert.match(css, /#modal-image\s*\{\s*z-index:\s*65/);
  assert.match(html, /id="modal-diary-route-timeline"[^>]*z-index:60/);
  assert.match(html, /id="modal-diary-map"[^>]*z-index:85/);

  // photo tap opens existing gallery (#modal-image) and route map is occluded behind it
  ctx.openRouteTimelinePhoto('p1', 'https://drive.google.com/file/d/p1/view');
  ctx.document.getElementById('modal-image').classList.add('open');
  ctx.syncDetailMapModalOcclusion();
  assert.equal(ctx.document.getElementById('route-timeline-map-wrap').classList.contains('is-occluded-by-modal'), true);

  // Esc closes top-most (gallery) first, then route modal
  ctx.handleImageGalleryKeydown({ key: 'Escape', target: { tagName: 'BODY' }, preventDefault() {}, stopPropagation() {}, stopImmediatePropagation() {} });
  assert.equal(ctx.document.getElementById('modal-image').classList.contains('open'), false);
  assert.equal(ctx.document.getElementById('modal-diary-route-timeline').classList.contains('open'), true);
  ctx.handleImageGalleryKeydown({ key: 'Escape', target: { tagName: 'BODY' }, preventDefault() {}, stopPropagation() {} });
  assert.equal(ctx.document.getElementById('modal-diary-route-timeline').classList.contains('open'), false);
  assert.equal(mapRemove >= 1, true);
  assert.equal(ctx.document.getElementById('route-timeline-map-wrap').classList.contains('is-occluded-by-modal'), false);

  // closeModals(true) also destroys the route map
  ctx.openRouteTimelineByDiary(5, 'd5');
  const removeBefore = mapRemove;
  ctx.closeModals(true);
  assert.equal(mapRemove > removeBefore, true);
});
