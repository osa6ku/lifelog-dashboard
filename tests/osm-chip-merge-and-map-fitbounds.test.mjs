import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { loadFrontendContext } from './helpers/load-scripts.mjs';

test('3-90 resolveTargetChipIndexForUpgrade merges address coordless chips, whitespace/substring mismatches, and nearby-coord chips without breaking non-consecutive revisits', () => {
  const { ctx } = loadFrontendContext();

  // 1. Address-based coordless chip + store name OSM registration -> merges into 1 chip
  const list1 = [
    { name: '名古屋市中村区名駅3-14-15', lat: null, lng: null, time: '12:30' },
  ];
  const idx1 = ctx.resolveTargetChipIndexForUpgrade(list1, {
    originalName: 'まるや本店',
    newName: 'まるや本店 名古屋駅 メイチカ店',
    lat: 35.1709,
    lng: 136.8815,
  });
  assert.equal(idx1, 0, 'coordless address chip must be upgraded in-place');

  // 2. Whitespace variation between coordless chip and OSM registered name
  const list2 = [
    { name: '品川駅', lat: 35.6284, lng: 139.7387 },
    { name: 'まるや本店 名古屋駅メイチカ店', lat: null, lng: null, time: '13:00' },
  ];
  const idx2 = ctx.resolveTargetChipIndexForUpgrade(list2, {
    originalName: 'まるや本店 名古屋駅 メイチカ店',
    newName: 'まるや本店 名古屋駅 メイチカ店',
    lat: 35.1709,
    lng: 136.8815,
  });
  assert.equal(idx2, 1, 'whitespace-variant coordless chip must merge');

  // 3. Nearby coordinates (within 150m) with SIMILAR name on immediately preceding chip -> merges; DIFFERENT name with coords -> does NOT overwrite (3-92)
  const list3 = [
    { name: '名古屋駅', lat: 35.1709, lng: 136.8815 },
    { name: 'まるや本店 名古屋駅', lat: 35.1712, lng: 136.8820, time: '13:10' },
  ];
  const idx3 = ctx.resolveTargetChipIndexForUpgrade(list3, {
    originalName: 'まるや本店',
    newName: 'まるや本店 名古屋駅 メイチカ店',
    lat: 35.1713,
    lng: 136.8821,
  });
  assert.equal(idx3, 1, 'nearby-coordinate preceding chip with similar name must merge');

  // 4. Non-consecutive revisit far away must NOT overwrite an earlier distinct spot
  const list4 = [
    { name: '自宅', lat: 35.5800, lng: 139.6100 },
    { name: '名古屋駅', lat: 35.1709, lng: 136.8815 },
  ];
  const idx4 = ctx.resolveTargetChipIndexForUpgrade(list4, {
    originalName: '東京駅',
    newName: '東京駅',
    lat: 35.6812,
    lng: 139.7671,
  });
  assert.equal(idx4, -1, 'unrelated distant spot must not overwrite existing chips');
});

test('3-92 regression: (a) nearby distinct facility keeps existing coord chip & times, (b) coordless address/same-name still merges, (c) A->B->A revisit preserved', () => {
  const { ctx } = loadFrontendContext();

  // (a) Separation case (2026-12-27 incident reproduction):
  // Existing home address chip WITH coords (06:05) + OSM new registration of convenience store 55m away (10:24)
  // Both modal (diaryLocations) and inline (inlineDiaryLocations) share resolveTargetChipIndexForUpgrade
  const modalList = [
    { name: '大阪府柏原市大県4丁目1-1', lat: 34.5850, lng: 135.6260, time: '06:05' },
  ];
  const targetIdx = ctx.resolveTargetChipIndexForUpgrade(modalList, {
    chipId: '',
    originalName: 'セブンイレブン柏原大県4丁目店',
    newName: 'セブンイレブン柏原大県4丁目店',
    lat: 34.58549, // ~54.5m north
    lng: 135.6260,
  });
  assert.equal(targetIdx, -1, 'Existing coord chip with different name 55m away must NEVER be overwritten');

  // Verify end-to-end via addDiaryLocation (modal) & addInlineDiaryLocation (inline)
  vm.runInContext(`
    diaryLocations = [{ name: '大阪府柏原市大県4丁目1-1', lat: 34.5850, lng: 135.6260, time: '06:05' }];
    inlineDiaryLocations = [{ name: '大阪府柏原市大県4丁目1-1', lat: 34.5850, lng: 135.6260, time: '06:05' }];
  `, ctx);
  ctx.addDiaryLocation({ name: 'セブンイレブン柏原大県4丁目店', lat: 34.58549, lng: 135.6260, time: '10:24' });
  const modalAfter = vm.runInContext('diaryLocations', ctx);
  assert.equal(modalAfter.length, 2, 'Modal must keep both home address chip and newly added convenience store');
  assert.equal(modalAfter[0].name, '大阪府柏原市大県4丁目1-1');
  assert.equal(modalAfter[0].time, '06:05');
  assert.equal(modalAfter[1].name, 'セブンイレブン柏原大県4丁目店');
  assert.equal(modalAfter[1].time, '10:24');

  ctx.addInlineDiaryLocation(10, 'セブンイレブン柏原大県4丁目店', 34.58549, 135.6260, { time: '10:24' });
  const inlineAfter = vm.runInContext('inlineDiaryLocations', ctx);
  assert.equal(inlineAfter.length, 2, 'Inline edit must keep both chips');
  assert.equal(inlineAfter[0].name, '大阪府柏原市大県4丁目1-1');
  assert.equal(inlineAfter[0].time, '06:05');
  assert.equal(inlineAfter[1].name, 'セブンイレブン柏原大県4丁目店');

  // (b) Merge case (3-90 maintained): coordless address chip or coordless same-name chip merges in-place
  const coordlessAddrList = [
    { name: '大阪府柏原市大県4丁目1-1', lat: null, lng: null, time: '10:24' },
  ];
  assert.equal(
    ctx.resolveTargetChipIndexForUpgrade(coordlessAddrList, {
      originalName: 'セブンイレブン柏原大県4丁目店',
      newName: 'セブンイレブン柏原大県4丁目店',
      lat: 34.58549,
      lng: 135.6260,
    }),
    0,
    'Coordless address chip must still upgrade in-place (3-90)'
  );

  // (c) Non-consecutive revisit case (3-78 maintained): A -> B -> A must NOT overwrite earlier A
  const revisitList = [
    { name: '自宅', lat: 34.5850, lng: 135.6260, time: '06:05' },
    { name: 'セブンイレブン柏原大県4丁目店', lat: 34.58549, lng: 135.6260, time: '10:24' },
  ];
  assert.equal(
    ctx.resolveTargetChipIndexForUpgrade(revisitList, {
      originalName: '自宅',
      newName: '自宅',
      lat: 34.5850,
      lng: 135.6260,
    }),
    -1,
    'Non-consecutive revisit A -> B -> A must NOT overwrite earlier A (3-78)'
  );
});

test('3-91 mountDiaryLeafletMap re-applies fitBounds / setView after invalidateSize so all recorded points fit in initial view', async () => {
  const fitBoundsCalls = [];
  const setViewCalls = [];
  const invalidateCalls = [];

  const mockLeaflet = {
    map() {
      return {
        on() {},
        setView(center, zoom, opts) {
          setViewCalls.push({ center, zoom, opts });
          return this;
        },
        fitBounds(bounds, opts) {
          fitBoundsCalls.push({ bounds, opts });
          return this;
        },
        invalidateSize(opts) {
          invalidateCalls.push(opts);
        },
        remove() {},
      };
    },
    tileLayer() {
      return {
        on() {},
        addTo() { return this; },
      };
    },
    divIcon(cfg) { return cfg; },
    marker() {
      return {
        bindPopup() { return this; },
        addTo() { return this; },
      };
    },
    polyline() {
      return { addTo() { return this; } };
    },
    latLngBounds(latLngs) { return { latLngs }; },
  };

  const { ctx } = loadFrontendContext({
    extraGlobals: {
      L: mockLeaflet,
    },
  });

  // Multi-point Tokyo -> Nagoya entry (with 1 coordless point that must be ignored)
  const points = [
    { name: '自宅', lat: 35.59, lng: 139.61 },
    { name: '秋葉原駅', lat: 35.6984, lng: 139.7731 },
    { name: '品川駅', lat: 35.6284, lng: 139.7387 },
    { name: '座標なしメモ', lat: null, lng: null },
    { name: '名古屋駅', lat: 35.1709, lng: 136.8815 },
    { name: 'まるや本店', lat: 35.1712, lng: 136.8820 },
  ];
  const container = { innerHTML: '', style: {} };
  const mounted = ctx.mountDiaryLeafletMap(container, points, { interactive: false });
  assert.ok(mounted && mounted.map);
  assert.equal(fitBoundsCalls.length, 1, 'initial fitBounds must be called immediately');
  assert.equal(fitBoundsCalls[0].bounds.latLngs.length, 5, 'coordless point must be excluded from fitBounds');

  // Wait for deferred invalidateSize + reapply timers (60ms and 220ms)
  await new Promise(r => setTimeout(r, 270));
  assert.ok(invalidateCalls.length >= 2, 'invalidateSize must run on deferred layout checks');
  assert.ok(fitBoundsCalls.length >= 3, 'fitBounds must be re-applied after invalidateSize');

  // Single-point entry uses setView and re-applies after invalidateSize
  fitBoundsCalls.length = 0;
  setViewCalls.length = 0;
  vm.runInContext('void 0;', ctx);
  ctx.mountDiaryLeafletMap(container, [{ name: '名古屋駅', lat: 35.1709, lng: 136.8815 }], { interactive: false });
  assert.equal(setViewCalls.length, 1);
  assert.equal(fitBoundsCalls.length, 0);
  await new Promise(r => setTimeout(r, 270));
  assert.ok(setViewCalls.length >= 3, 'single-point setView must be re-applied after invalidateSize');
});
