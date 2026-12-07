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

test('3-76 matchPhotosToTimelineStays: half-open intervals, last stay 2h cap, before-first/after-cap to unmatched, no ts/other date ignored', () => {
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
    { fileId: 'cWithinCap', ts: at(14, 30) },
    { fileId: 'cLate', ts: at(23, 59) },
    { fileId: 'nots' },
    { fileId: 'otherDay', ts: new Date(2026, 11, 5, 11, 30).getTime() },
  ];
  const map = ctx.matchPhotosToTimelineStays(model, photos, { dateStr: '2026-12-06' });
  const ids = (step) => Array.from(map.get(step) || [], p => p.fileId);
  assert.deepEqual(ids(1), ['a1', 'a2']); // A: [10:00, 11:00)
  assert.deepEqual(ids(2), ['boundaryB', 'b2']); // B: [11:00, 13:00), boundary not duplicated into A
  assert.deepEqual(ids(3), ['c1', 'cWithinCap']); // C: 13:00 + 2h cap = 15:00
  const allIds = [1, 2, 3].flatMap(ids);
  assert.equal(allIds.includes('before'), false);
  assert.equal(allIds.includes('cLate'), false);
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

test('3-78 Req1: untimed locations show same-day ts photos in unmatched section, ignore no-ts/other-date, and provide edit shortcut', () => {
  const editedCalls = [];
  const { ctx } = loadFrontendContext({
    extraGlobals: {
      IntersectionObserver: class { observe() {} disconnect() {} },
    },
  });
  ctx.document.getElementById('route-timeline-list').querySelectorAll = () => [];
  ctx.openEditDiaryModal = (row, id) => { editedCalls.push([row, id]); };

  ctx.__seed = [
    {
      row: 12, id: 'd12', date: '2026-12-06', title: '時刻なし日',
      imageIds: ['p1', 'pNoTs', 'pOtherDay'],
      imageUrls: ['u1', 'u2', 'u3'],
      imageTimestamps: [at(14, 15), null, new Date(2026, 11, 5, 14, 15).getTime()],
      locations: [{ name: '自宅', lat: 35.6, lng: 139.7 }],
    },
  ];
  vm.runInContext('diaryData = __seed;', ctx);

  assert.equal(ctx.openRouteTimelineByDiary(12, 'd12'), true);
  const html = ctx.document.getElementById('route-timeline-list').innerHTML;
  assert.equal(html.includes('時刻未設定の地点・その他の写真（1枚）'), true);
  assert.equal(html.includes('data-file-id="p1"'), true);
  assert.equal(html.includes('data-file-id="pNoTs"'), false);
  assert.equal(html.includes('data-file-id="pOtherDay"'), false);
  assert.equal(html.includes('時刻を補完（編集）'), true);
  assert.equal(html.includes('＋ 地点を追加'), true);

  // Clicking edit shortcut closes route timeline modal and opens edit modal
  ctx.editDiaryFromRouteTimeline();
  assert.equal(ctx.document.getElementById('modal-diary-route-timeline').classList.contains('open'), false);
  assert.deepEqual(editedCalls, [[12, 'd12']]);
});

test('3-78 Req2: last stay caps at +2h (clamped to 24:00) and separates post-cap photos to unmatched', () => {
  const { ctx } = loadFrontendContext();
  const model = ctx.buildDiaryTimelineModel([
    { name: '自宅', time: '10:00' },
    { name: 'JAVIN', time: '19:00' },
  ]);
  const d5 = (h, m) => new Date(2026, 11, 5, h, m, 0).getTime();
  const photos = [
    { fileId: 'early', ts: d5(8, 30) },
    { fileId: 'javin1', ts: d5(19, 25) },
    { fileId: 'choco2159', ts: d5(21, 59) }, // > 19:00 + 2h (21:00) -> unmatched
  ];
  const { photoMap, unmatched } = ctx.partitionTimelinePhotos(model, photos, { dateStr: '2026-12-05' });
  assert.deepEqual(Array.from(photoMap.get(2) || [], p => p.fileId), ['javin1']);
  assert.deepEqual(Array.from(unmatched, p => p.fileId), ['early', 'choco2159']);

  // Late last stay clamps at 24:00
  const lateModel = ctx.buildDiaryTimelineModel([{ name: '駅', time: '23:00' }]);
  const latePart = ctx.partitionTimelinePhotos(lateModel, [{ fileId: 'late', ts: d5(23, 55) }], { dateStr: '2026-12-05' });
  assert.deepEqual(Array.from(latePart.photoMap.get(1) || [], p => p.fileId), ['late']);
});

test('3-78 Req3: revisit A -> B -> A allowed in addDiaryLocation/addInlineDiaryLocation and split into separate stays', () => {
  const { ctx } = loadFrontendContext();
  vm.runInContext('diaryLocations = []; inlineDiaryLocations = [];', ctx);

  // Modal: 自宅(08:00) -> 職場(09:00) -> 自宅(17:00)
  assert.equal(ctx.addDiaryLocation({ name: '自宅', lat: 35.6, lng: 139.7, time: '08:00' }), 'added');
  // Immediate consecutive duplicate without new time is still blocked
  assert.equal(ctx.addDiaryLocation({ name: '自宅', lat: 35.6, lng: 139.7, time: '08:00' }), 'duplicate');
  assert.equal(ctx.addDiaryLocation({ name: '職場', lat: 35.68, lng: 139.76, time: '09:00' }), 'added');
  // Non-consecutive revisit is allowed
  assert.equal(ctx.addDiaryLocation({ name: '自宅', lat: 35.6, lng: 139.7, time: '17:00' }), 'added');

  const modalLocs = vm.runInContext('diaryLocations', ctx);
  assert.equal(modalLocs.length, 3);

  // Candidate filter with allowRevisit keeps 自宅 when last is 職場
  const cands = [{ name: '自宅', lat: 35.6, lng: 139.7 }, { name: '職場', lat: 35.68, lng: 139.76 }];
  const revisitFiltered = ctx.filterLocationCandidatesAgainstExisting(cands, [modalLocs[0], modalLocs[1]], { allowRevisit: true });
  assert.deepEqual(Array.from(revisitFiltered, c => c.name), ['自宅']);

  // Inline: 自宅 -> 職場 -> 自宅
  ctx.addInlineDiaryLocation(9, '自宅', 35.6, 139.7, { time: '08:00', skipFocusReturn: true });
  ctx.addInlineDiaryLocation(9, '職場', 35.68, 139.76, { time: '09:00', skipFocusReturn: true });
  ctx.addInlineDiaryLocation(9, '自宅', 35.6, 139.7, { time: '17:00', skipFocusReturn: true });
  const inlineLocs = vm.runInContext('inlineDiaryLocations', ctx);
  assert.equal(inlineLocs.length, 3);

  // Model splits into 3 separate stays and routes photos to each stay
  const model = ctx.buildDiaryTimelineModel(modalLocs);
  assert.equal(model.stays.length, 3);
  assert.deepEqual(Array.from(model.stays, s => `${s.step}:${s.name}`), ['1:自宅', '2:職場', '3:自宅']);
  assert.equal(model.steps.filter(s => s.kind === 'move').length, 2);

  const d7 = (h, m) => new Date(2026, 11, 7, h, m, 0).getTime();
  const { photoMap, unmatched } = ctx.partitionTimelinePhotos(model, [
    { fileId: 'morn', ts: d7(8, 15) },
    { fileId: 'work', ts: d7(12, 30) },
    { fileId: 'homeAgain', ts: d7(17, 30) },
  ], { dateStr: '2026-12-07' });
  assert.deepEqual(Array.from(photoMap.get(1) || [], p => p.fileId), ['morn']);
  assert.deepEqual(Array.from(photoMap.get(2) || [], p => p.fileId), ['work']);
  assert.deepEqual(Array.from(photoMap.get(3) || [], p => p.fileId), ['homeAgain']);
  assert.equal(unmatched.length, 0);
});
