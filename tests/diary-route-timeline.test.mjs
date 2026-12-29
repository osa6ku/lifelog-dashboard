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

test('3-76 / 3-93 matchPhotosToTimelineStays: half-open intervals, last stay extends to latest photo, before-first to unmatched, no ts/other date ignored', () => {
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
  assert.deepEqual(ids(3), ['c1', 'cWithinCap', 'cLate']); // C: 3-93 extends last stay end to min(24:00, max(start+120, latest+30))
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

test('3-78 Req2 / 3-93: last stay matches all photos at/after startMin (clamped to 24:00) while before-first stays unmatched', () => {
  const { ctx } = loadFrontendContext();
  const model = ctx.buildDiaryTimelineModel([
    { name: '自宅', time: '10:00' },
    { name: 'JAVIN', time: '19:00' },
  ]);
  const d5 = (h, m) => new Date(2026, 11, 5, h, m, 0).getTime();
  const photos = [
    { fileId: 'early', ts: d5(8, 30) },
    { fileId: 'javin1', ts: d5(19, 25) },
    { fileId: 'choco2159', ts: d5(21, 59) }, // 3-93: >= 19:00 -> attaches to last stay
  ];
  const { photoMap, unmatched } = ctx.partitionTimelinePhotos(model, photos, { dateStr: '2026-12-05' });
  assert.deepEqual(Array.from(photoMap.get(2) || [], p => p.fileId), ['javin1', 'choco2159']);
  assert.deepEqual(Array.from(unmatched, p => p.fileId), ['early']);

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

test('3-93 boundary cases: no photo after last stay, >2h after last stay, and 23:59:59 near midnight', () => {
  const { ctx } = loadFrontendContext();
  const model = ctx.buildDiaryTimelineModel([
    { name: '駅', time: '10:00' },
    { name: '自宅', time: '17:30' },
  ]);

  // 1) 写真なし（最終地点開始時刻以降に写真がない場合: フォールバック min(24:00, start+120) でエラーなし・他区間非影響）
  const noLastPhoto = ctx.partitionTimelinePhotos(model, [
    { fileId: 'beforeAll', ts: '2026-12-29 09:15:00' },
    { fileId: 'atStation', ts: '2026-12-29 12:00:00' },
  ], { dateStr: '2026-12-29' });
  assert.deepEqual(Array.from(noLastPhoto.photoMap.get(1) || [], p => p.fileId), ['atStation']);
  assert.equal(noLastPhoto.photoMap.has(2), false);
  assert.deepEqual(Array.from(noLastPhoto.unmatched, p => p.fileId), ['beforeAll']);

  // 写真配列が空の場合
  const emptyPhotos = ctx.partitionTimelinePhotos(model, [], { dateStr: '2026-12-29' });
  assert.equal(emptyPhotos.photoMap.size, 0);
  assert.equal(emptyPhotos.unmatched.length, 0);

  // 2) 最終写真が2時間超（17:30開始に対し20:00:56や22:45:10の写真がすべて最終地点へ紐づく）
  const over2h = ctx.partitionTimelinePhotos(model, [
    { fileId: 'p1800', ts: '2026-12-29 18:00:00' },
    { fileId: 'p2000', ts: '2026-12-29 20:00:56' },
    { fileId: 'p2245', ts: '2026-12-29 22:45:10' },
  ], { dateStr: '2026-12-29' });
  assert.deepEqual(Array.from(over2h.photoMap.get(2) || [], p => p.fileId), ['p1800', 'p2000', 'p2245']);
  assert.equal(over2h.unmatched.length, 0);

  // 3) 24時直前（23:59:59 の写真が 24:00=1440分クランプ内で最終地点へ紐づく）
  const nearMidnight = ctx.partitionTimelinePhotos(model, [
    { fileId: 'p2359', ts: '2026-12-29 23:59:59' },
  ], { dateStr: '2026-12-29' });
  assert.deepEqual(Array.from(nearMidnight.photoMap.get(2) || [], p => p.fileId), ['p2359']);
  assert.equal(nearMidnight.unmatched.length, 0);

  // 最終地点自体が 23:59 開始の場合でも 23:59:59 が紐づく
  const veryLateModel = ctx.buildDiaryTimelineModel([{ name: '自宅', time: '23:59' }]);
  const veryLate = ctx.partitionTimelinePhotos(veryLateModel, [
    { fileId: 'p235959', ts: '2026-12-29 23:59:59' },
  ], { dateStr: '2026-12-29' });
  assert.deepEqual(Array.from(veryLate.photoMap.get(1) || [], p => p.fileId), ['p235959']);
  assert.equal(veryLate.unmatched.length, 0);
});

test('3-93 real-world 2026-12-29 帰京: without 自宅 21:00 chip, dinner photo (20:00:56) attaches to 自宅 17:30 and other 11 photos are unchanged', () => {
  const { ctx } = loadFrontendContext();
  const baseLocations = [
    { name: '大阪府柏原市大県三丁目２番４号', lat: 34.589931, lng: 135.630844, time: '06:15' },
    { name: '大阪府柏原市大県三丁目７番４４号', lat: 34.588661, lng: 135.629562, time: '08:47' },
    { name: '堅下', lat: 34.5890397, lng: 135.627244, time: '10:05' },
    { name: '鶴橋', lat: 34.6654037, lng: 135.5302101, time: '10:38' },
    { name: '豊田商店', lat: 34.6656385, lng: 135.5316581, time: '10:43' },
    { name: '近鉄名古屋', lat: 35.1697697, lng: 136.8836761, time: '13:08' },
    { name: 'カラオケ　バンバン', lat: 35.171582209845056, lng: 136.87881231307986, time: '13:57' },
    { name: 'きしめん亭', lat: 35.17071448742926, lng: 136.88031681559974, time: '14:15' },
    { name: '名古屋駅', lat: 35.1682133, lng: 136.8801929, time: '15:22' },
    { name: '東京駅', lat: 35.6823144, lng: 139.7660671, time: '16:59' },
    { name: '自宅', lat: 35.7010702, lng: 139.7795023, time: '17:30' },
  ];
  const with2100Locations = baseLocations.concat([
    { name: '自宅', lat: 35.7010702, lng: 139.7795023, time: '21:00' },
  ]);
  const photos = [
    { fileId: 'p01_161140', ts: '2026-12-29 16:11:40' },
    { fileId: 'p02_161101', ts: '2026-12-29 16:11:01' },
    { fileId: 'p03_152040', ts: '2026-12-29 15:20:40' },
    { fileId: 'p04_200056_dinner', ts: '2026-12-29 20:00:56' },
    { fileId: 'p05_142240', ts: '2026-12-29 14:22:40' },
    { fileId: 'p06_125733', ts: '2026-12-29 12:57:33' },
    { fileId: 'p07_121603', ts: '2026-12-29 12:16:03' },
    { fileId: 'p08_121509', ts: '2026-12-29 12:15:09' },
    { fileId: 'p09_111712', ts: '2026-12-29 11:17:12' },
    { fileId: 'p10_110649', ts: '2026-12-29 11:06:49' },
    { fileId: 'p11_111007', ts: '2026-12-29 11:10:07' },
    { fileId: 'p12_072737', ts: '2026-12-29 07:27:37' },
  ];

  const modelWithout2100 = ctx.buildDiaryTimelineModel(baseLocations);
  const resWithout2100 = ctx.partitionTimelinePhotos(modelWithout2100, photos, { dateStr: '2026-12-29' });
  const idsWithout = (step) => Array.from(resWithout2100.photoMap.get(step) || [], p => p.fileId);

  assert.equal(resWithout2100.unmatched.length, 0);
  // 晩ごはん写真（20:00:56）が step 11（自宅 17:30）に紐づく
  assert.deepEqual(idsWithout(11), ['p04_200056_dinner']);
  // 他の11枚の紐づけ（自宅 21:00 ありの場合と完全一致）
  const modelWith2100 = ctx.buildDiaryTimelineModel(with2100Locations);
  const resWith2100 = ctx.partitionTimelinePhotos(modelWith2100, photos, { dateStr: '2026-12-29' });
  const idsWith = (step) => Array.from(resWith2100.photoMap.get(step) || [], p => p.fileId);
  assert.equal(resWith2100.unmatched.length, 0);
  for (let step = 1; step <= 11; step++) {
    assert.deepEqual(idsWithout(step), idsWith(step));
  }
  assert.deepEqual(idsWithout(1), ['p12_072737']);
  assert.deepEqual(idsWithout(5), ['p06_125733', 'p07_121603', 'p08_121509', 'p09_111712', 'p10_110649', 'p11_111007']);
  assert.deepEqual(idsWithout(8), ['p03_152040', 'p05_142240']);
  assert.deepEqual(idsWithout(9), ['p01_161140', 'p02_161101']);
});
