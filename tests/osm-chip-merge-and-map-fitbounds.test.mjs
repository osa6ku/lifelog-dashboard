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

  // 3. Same / nearby coordinates (within 150m) even with different name (immediately preceding chip)
  const list3 = [
    { name: '名古屋駅', lat: 35.1709, lng: 136.8815 },
    { name: '名駅3丁目', lat: 35.1712, lng: 136.8820, time: '13:10' },
  ];
  const idx3 = ctx.resolveTargetChipIndexForUpgrade(list3, {
    originalName: 'まるや本店',
    newName: 'まるや本店 名古屋駅 メイチカ店',
    lat: 35.1713,
    lng: 136.8821,
  });
  assert.equal(idx3, 1, 'nearby-coordinate preceding chip must merge');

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
