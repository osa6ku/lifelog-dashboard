import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { loadFrontendContext } from './helpers/load-scripts.mjs';

const REPO = process.cwd();

function createMockLeaflet() {
  const createdMaps = [];
  const createdTileLayers = [];
  const createdMarkers = [];
  const createdPolylines = [];

  const L = {
    map(containerEl, options) {
      const inst = {
        containerEl,
        options,
        removed: false,
        setViewCalls: [],
        fitBoundsCalls: [],
        invalidateCount: 0,
        setView(center, zoom) {
          this.setViewCalls.push({ center, zoom });
          return this;
        },
        fitBounds(bounds, opts) {
          this.fitBoundsCalls.push({ bounds, opts });
          return this;
        },
        invalidateSize() {
          this.invalidateCount++;
        },
        remove() {
          this.removed = true;
        },
      };
      createdMaps.push(inst);
      return inst;
    },
    tileLayer(url, opts) {
      const listeners = {};
      const layer = {
        url,
        opts,
        listeners,
        on(ev, fn) {
          listeners[ev] = fn;
          return this;
        },
        addTo(map) {
          this._map = map;
          return this;
        },
      };
      createdTileLayers.push(layer);
      return layer;
    },
    divIcon(opts) {
      return { _divIcon: true, ...opts };
    },
    marker(latLng, opts) {
      const m = {
        latLng,
        opts,
        popupHtml: '',
        popupOpened: false,
        bindPopup(html) {
          this.popupHtml = html;
          return this;
        },
        openPopup() {
          this.popupOpened = true;
        },
        addTo(map) {
          this._map = map;
          return this;
        },
      };
      createdMarkers.push(m);
      return m;
    },
    polyline(latLngs, opts) {
      const p = {
        latLngs,
        opts,
        addTo(map) {
          this._map = map;
          return this;
        },
      };
      createdPolylines.push(p);
      return p;
    },
    latLngBounds(latLngs) {
      return { _bounds: latLngs };
    },
  };

  return { L, createdMaps, createdTileLayers, createdMarkers, createdPolylines };
}

function createMapTestEnv() {
  const mockL = createMockLeaflet();
  const elements = new Map();
  const docListeners = {};
  const alerts = [];

  const makeEl = (id) => {
    const classes = new Set();
    return {
      id,
      src: '',
      href: '',
      alt: '',
      textContent: '',
      innerHTML: '',
      disabled: false,
      style: { display: '' },
      dataset: {},
      classList: {
        add(c) { classes.add(c); },
        remove(c) { classes.delete(c); },
        toggle(c, force) {
          if (force === undefined) {
            if (classes.has(c)) classes.delete(c); else classes.add(c);
          } else if (force) classes.add(c);
          else classes.delete(c);
        },
        contains(c) { return classes.has(c); },
      },
      setAttribute() {},
      querySelectorAll() { return []; },
      addEventListener() {},
    };
  };

  const { ctx } = loadFrontendContext({
    elements,
    document: {
      activeElement: null,
      getElementById(id) {
        if (!elements.has(id)) elements.set(id, makeEl(id));
        return elements.get(id);
      },
      querySelector() { return null; },
      querySelectorAll() { return []; },
      addEventListener(type, fn, opts) { docListeners[type] = { fn, opts }; },
      visibilityState: 'visible',
    },
    alert(msg) { alerts.push(msg); },
    extraGlobals: {
      L: mockL.L,
      innerWidth: 390,
      innerHeight: 844,
      IntersectionObserver: class { observe() {} unobserve() {} disconnect() {} },
      scrollTo() {},
    },
  });

  ctx.apiGet = async (params) => ({ ok: true, dataUrl: `data:image/jpeg;base64,FULL_${params.id}` });
  return { ctx, mockL, elements, docListeners, alerts };
}

test('3-72 Coordinate extraction excludes coordless spots, preserves stored order, resolves overlapping coords, and SW excludes OSM tiles', () => {
  const swJs = fs.readFileSync(path.join(REPO, 'sw.js'), 'utf8');
  assert.ok(swJs.includes("'tile.openstreetmap.org'"), 'sw.js must bypass tile.openstreetmap.org (do not cache map tiles)');

  const { ctx } = createMapTestEnv();
  const entry = {
    row: 1,
    id: 'd1',
    locations: [
      { name: '自宅', lat: 35.70107, lng: 139.7795 },
      { name: '未登録カフェ', lat: null, lng: null },
      { name: '会社', lat: 35.69928, lng: 139.77215 },
      { name: '自宅', lat: 35.70107, lng: 139.7795 },
    ],
  };
  const extracted = ctx.extractMappableDiaryLocations(entry);
  assert.equal(extracted.length, 3, 'coordless spot must be excluded');
  assert.deepEqual(Array.from(extracted.map(p => [p.order, p.name])), [
    [1, '自宅'],
    [2, '会社'],
    [3, '自宅'],
  ]);

  const resolved = ctx.resolveOverlappingMapPoints(extracted);
  assert.equal(resolved[1].displayLat, resolved[1].lat, 'unique coord stays exact');
  assert.notEqual(
    `${resolved[0].displayLat.toFixed(6)},${resolved[0].displayLng.toFixed(6)}`,
    `${resolved[2].displayLat.toFixed(6)},${resolved[2].displayLng.toFixed(6)}`,
    'identical overlapping coordinates must be slightly offset for visibility'
  );

  assert.equal(ctx.extractMappableDiaryLocations({ locations: [{ name: '座標なし', lat: null, lng: null }] }).length, 0);
});

test('3-72 Detail view places read-only 200px map below body and before photo gallery, omits on 0 coords, never renders on list cards, and expands on tap', () => {
  const css = fs.readFileSync(path.join(REPO, 'css/style.css'), 'utf8');
  assert.ok(/\.diary-detail-map-wrap\s*\{[\s\S]*?width:\s*100%;[\s\S]*?height:\s*200px;/.test(css));

  const { ctx, mockL } = createMapTestEnv();
  const diaryWithCoords = {
    row: 5,
    id: 'd5',
    date: '2026-12-06',
    weekday: '日',
    title: '散歩記録',
    body: '楽しい散歩だった',
    locations: [
      { name: '自宅', lat: 35.70107, lng: 139.7795 },
      { name: '座標なし喫茶', lat: null, lng: null },
      { name: '秋葉原駅', lat: 35.69889, lng: 139.77404 },
    ],
    imageIds: ['img1'],
    imageUrls: ['https://example.com/1'],
  };
  const diaryWithoutCoords = {
    row: 6,
    id: 'd6',
    date: '2026-12-06',
    weekday: '日',
    title: '座標なし日記',
    body: '本文のみ',
    locations: [{ name: '未知スポット', lat: null, lng: null }],
    imageIds: ['img2'],
    imageUrls: ['https://example.com/2'],
  };

  vm.runInContext(`diaryData = ${JSON.stringify([diaryWithCoords, diaryWithoutCoords])};`, ctx);

  // List cards MUST NOT render embedded maps
  const listCardHtml = ctx.buildDiaryCardHtml(diaryWithCoords);
  assert.ok(!listCardHtml.includes('diary-detail-map'), 'list cards must not draw maps');

  // Detail view with coords: body -> map -> photo gallery
  ctx.renderDiaryDetailView(diaryWithCoords);
  const detailHtml = ctx.document.getElementById('diary-detail-map-wrap') ? ctx.document.getElementById('diary-detail-view').innerHTML : '';
  const bodyPos = detailHtml.indexOf('class="detail-body"');
  const mapPos = detailHtml.indexOf('id="diary-detail-map-wrap"');
  const photoPos = detailHtml.indexOf('class="thumb-strip');
  assert.ok(bodyPos > 0 && mapPos > bodyPos && photoPos > mapPos, 'detail map must appear below body and immediately before photo gallery');
  assert.equal(mockL.createdMaps.length, 1);
  assert.equal(mockL.createdMaps[0].options.dragging, false, 'detail embedded map must be read-only (dragging: false)');
  assert.equal(mockL.createdMaps[0].options.scrollWheelZoom, false);
  assert.ok(mockL.createdTileLayers[0].opts.attribution.includes('OpenStreetMap contributors'));

  // Tapping inside .diary-detail-map-wrap must NOT trigger edit modal via onDetailContentTap
  ctx.onDetailContentTap('diary', 5, 'd5', { target: { closest: (sel) => (sel.includes('.diary-detail-map-wrap') ? {} : null) } });
  assert.equal(ctx.document.getElementById('modal-diary').classList.contains('open'), false);

  // Expanding detail map opens interactive #modal-diary-map
  assert.equal(ctx.openExpandedDiaryMapByDiary(5, 'd5'), true);
  assert.equal(ctx.document.getElementById('modal-diary-map').classList.contains('open'), true);
  assert.equal(mockL.createdMaps[1].options.dragging, true, 'expanded map modal must be interactive');
  assert.equal(mockL.createdMaps[1].options.zoomControl, true);
  assert.ok(ctx.document.getElementById('diary-map-modal-legend').innerHTML.includes('自宅'));
  assert.ok(ctx.document.getElementById('diary-map-modal-legend').innerHTML.includes('秋葉原駅'));

  // Detail view with 0 valid coords must NOT render map and must clean up previous map instance
  ctx.renderDiaryDetailView(diaryWithoutCoords);
  assert.equal(mockL.createdMaps[0].removed, true, 'previous detail map must be removed via map.remove() on re-render');
  assert.ok(!ctx.document.getElementById('diary-detail-view').innerHTML.includes('diary-detail-map-wrap'));
});

test('3-72 Gallery integrates map slide at end (1 photo + 1 map = 2 slides), keeps preview non-draggable, and Esc closes top-most map modal first', async () => {
  const { ctx, mockL, docListeners } = createMapTestEnv();
  ctx.installImageGalleryListeners();

  const diaryOnePhotoOneCoord = {
    row: 10,
    id: 'd10',
    title: '近所散歩',
    locations: [{ name: '自宅', lat: 35.70107, lng: 139.7795 }],
    imageIds: ['only1'],
    imageUrls: ['https://example.com/only1'],
  };
  vm.runInContext(`diaryData = ${JSON.stringify([diaryOnePhotoOneCoord])};`, ctx);

  // 1 photo + 1 map = 2 slides -> gallery counter and nav buttons MUST be enabled
  const items = ctx.buildDiaryGalleryItems(diaryOnePhotoOneCoord);
  assert.equal(items.length, 2);
  assert.equal(items[0].type, 'photo');
  assert.equal(items[1].type, 'map');

  await ctx.openDiaryImageGallery(10, 'd10', 0, 'only1', 'https://example.com/only1');
  assert.equal(ctx.document.getElementById('preview-counter').style.display, 'inline-block');
  assert.equal(ctx.document.getElementById('preview-counter').textContent, '1 / 2');
  assert.equal(ctx.document.getElementById('preview-map-wrap').style.display, 'none');

  // Step to slide 2 (map slide)
  assert.equal(ctx.stepImageGallery(1), true);
  assert.equal(ctx.document.getElementById('preview-counter').textContent, '2 / 2');
  assert.equal(ctx.document.getElementById('preview-map-wrap').style.display, 'block');
  assert.equal(ctx.document.getElementById('preview-img').style.display, 'none');
  assert.equal(ctx.document.getElementById('preview-drive-wrap').style.display, 'none');
  const galleryMap = mockL.createdMaps[mockL.createdMaps.length - 1];
  assert.equal(galleryMap.options.dragging, false, 'gallery map slide must disable dragging so 3-71 swipe works');

  // Open expanded interactive map from gallery slide
  assert.equal(ctx.openExpandedMapFromGallery(), true);
  assert.equal(ctx.document.getElementById('modal-diary-map').classList.contains('open'), true);
  assert.equal(ctx.document.getElementById('modal-image').classList.contains('open'), true);
  const expandedMap = mockL.createdMaps[mockL.createdMaps.length - 1];
  assert.equal(expandedMap.options.dragging, true);

  // First Esc closes ONLY #modal-diary-map (destroys expandedMap), keeps #modal-image open
  docListeners.keydown.fn({ key: 'Escape', preventDefault() {}, stopPropagation() {}, stopImmediatePropagation() {} });
  assert.equal(ctx.document.getElementById('modal-diary-map').classList.contains('open'), false);
  assert.equal(expandedMap.removed, true, 'closing expanded map must call map.remove()');
  assert.equal(ctx.document.getElementById('modal-image').classList.contains('open'), true, 'underlying #modal-image must stay open');

  // Second Esc closes #modal-image and destroys galleryMap
  docListeners.keydown.fn({ key: 'Escape', preventDefault() {}, stopPropagation() {}, stopImmediatePropagation() {} });
  assert.equal(ctx.document.getElementById('modal-image').classList.contains('open'), false);
  assert.equal(galleryMap.removed, true, 'closing gallery must call map.remove() on gallery map');
});

test('3-72 Single-point fixed zoom 15 vs multi-point fitBounds(maxZoom:17) + dashed line, tileerror offline fallback without dialog, and close cleanup', () => {
  const { ctx, mockL, alerts } = createMapTestEnv();
  const canvas = ctx.document.getElementById('diary-detail-map-canvas');
  const fallback = ctx.document.getElementById('diary-detail-map-fallback');

  // 1) Single point -> fixed zoom 15, no polyline
  const single = ctx.mountDiaryLeafletMap(canvas, [{ order: 1, name: '自宅', lat: 35.70107, lng: 139.7795 }], { interactive: false, fallbackEl: fallback });
  assert.equal(single.map.setViewCalls.length, 1);
  assert.equal(single.map.setViewCalls[0].zoom, 15);
  assert.equal(mockL.createdPolylines.length, 0);

  // Tile error -> shows quiet fallback without alert(); subsequent tileload hides fallback
  const singleLayer = mockL.createdTileLayers[0];
  singleLayer.listeners.tileerror();
  assert.equal(fallback.style.display, 'flex');
  assert.ok(fallback.textContent.includes('オフライン'));
  assert.equal(alerts.length, 0, 'offline tile error must never pop up alert()');
  singleLayer.listeners.tileload();
  assert.equal(fallback.style.display, 'none');

  ctx.destroyDiaryLeafletMap(single.map);
  assert.equal(single.map.removed, true);

  // 2) Multiple points -> fitBounds with maxZoom 17 and dashed straight polyline
  const multi = ctx.mountDiaryLeafletMap(canvas, [
    { order: 1, name: '自宅', lat: 35.70107, lng: 139.7795 },
    { order: 2, name: '秋葉原駅', lat: 35.69889, lng: 139.77404 },
    { order: 3, name: '柏', lat: 35.86171, lng: 139.97017 },
  ], { interactive: false, fallbackEl: fallback });
  assert.equal(multi.map.fitBoundsCalls.length, 1);
  assert.equal(multi.map.fitBoundsCalls[0].opts.maxZoom, 17);
  assert.equal(mockL.createdPolylines.length, 1);
  assert.ok(mockL.createdPolylines[0].opts.dashArray, 'connecting line must be dashed straight line (not road route)');
  assert.equal(mockL.createdPolylines[0].latLngs.length, 3);

  ctx.destroyDiaryLeafletMap(multi.map);
  assert.equal(multi.map.removed, true);
});
