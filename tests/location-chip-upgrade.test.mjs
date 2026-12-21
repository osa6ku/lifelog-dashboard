import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { loadFrontendContext } from './helpers/load-scripts.mjs';

function createBaseDom() {
  const els = new Map();
  const makeEl = (id) => {
    const classes = new Set();
    const el = {
      id,
      value: '',
      innerHTML: '',
      textContent: '',
      disabled: false,
      style: {},
      dataset: {},
      classList: {
        add: (...c) => c.forEach(x => classes.add(x)),
        remove: (...c) => c.forEach(x => classes.delete(x)),
        contains: (c) => classes.has(c),
        toggle: (c, f) => (f === undefined ? (classes.has(c) ? classes.delete(c) : classes.add(c)) : (f ? classes.add(c) : classes.delete(c))),
      },
      setAttribute: () => {},
      scrollIntoView: () => {},
      focus: () => {},
      click: () => {},
    };
    els.set(id, el);
    return el;
  };
  [
    'toast', 'd-loc-chips', 'd-loc', 'd-date', 'loc-status', 'loc-suggestions',
    'modal-osm-register', 'osm-reg-name', 'osm-reg-category', 'osm-reg-note',
    'osm-reg-map-search', 'osm-reg-coord-label', 'osm-dup-banner', 'btn-osm-reg-gps',
    'inline-loc-chips-diary-5', 'inline-loc-input-diary-5', 'inline-loc-status-diary-5',
    'inline-loc-suggestions-diary-5',
  ].forEach(makeEl);
  return {
    els,
    document: {
      getElementById: (id) => els.get(id) || null,
      querySelectorAll: () => [],
      addEventListener: () => {},
      removeEventListener: () => {},
      body: { classList: { add: () => {}, remove: () => {}, toggle: () => {} } },
    },
  };
}

test('3-80 Modal & Inline 🌍 (OSM register) replaces caller chip in-place by _chipId even after reorder and preserves time', async () => {
  const { els, document } = createBaseDom();
  const { ctx } = loadFrontendContext({
    extraGlobals: {
      document,
    },
  });
  ctx.showToast = () => {};
  ctx.refreshOsmQueueCache = async () => new Map();
  ctx.initOsmRegisterMap = () => {};

  // --- Modal mode ---
  vm.runInContext(`
    diaryLocations = [
      { name: 'テスト居酒屋', lat: null, lng: null, time: '19:30' },
      { name: '二軒目バー', lat: 35.60, lng: 139.61, time: '21:00' },
    ];
    renderLocationChips();
    openOsmRegisterFromEditChip('modal', 0);
    // 非同期完了前にチップを後ろへ並び替える（インデックスが 0 -> 1 に変化）
    moveDiaryLocation(0, 1);
    osmRegisterCoords = { lat: 35.6123, lng: 139.6234 };
  `, ctx);
  els.get('osm-reg-name').value = 'テスト居酒屋 本店';
  await ctx.confirmOsmRegisterModal();

  const modalLocs = vm.runInContext('diaryLocations', ctx);
  assert.equal(modalLocs.length, 2, 'chip must not split into 3');
  assert.equal(modalLocs[0].name, '二軒目バー', 'reordered chip at index 0 untouched');
  assert.equal(modalLocs[0].time, '21:00');
  assert.equal(modalLocs[1].name, 'テスト居酒屋 本店', 'original caller chip upgraded at its new index 1');
  assert.equal(modalLocs[1].lat, 35.6123);
  assert.equal(modalLocs[1].lng, 139.6234);
  assert.equal(modalLocs[1].time, '19:30', 'entered time must be preserved');
  assert.equal(JSON.stringify(modalLocs).includes('_chipId'), false, '_chipId must not leak into JSON');

  // --- Inline mode ---
  vm.runInContext(`
    diaryData = [{ row: 5, id: 'd-5', date: '2026-12-19' }];
    inlineDiaryLocations = [
      { name: 'インライン店', lat: null, lng: null, time: '18:45' },
      { name: '駅', lat: 35.62, lng: 139.63, time: '20:15' },
    ];
    renderInlineDiaryLocChips(5);
    openOsmRegisterFromEditChip('inline', 0, 5);
    moveInlineDiaryLocation(5, 0, 1);
    osmRegisterCoords = { lat: 35.6201, lng: 139.6302 };
  `, ctx);
  els.get('osm-reg-name').value = 'インライン店';
  await ctx.confirmOsmRegisterModal();

  const inlineLocs = vm.runInContext('inlineDiaryLocations', ctx);
  assert.equal(inlineLocs.length, 2, 'inline chip must not split');
  assert.equal(inlineLocs[0].name, '駅');
  assert.equal(inlineLocs[1].name, 'インライン店');
  assert.equal(inlineLocs[1].lat, 35.6201);
  assert.equal(inlineLocs[1].lng, 139.6302);
  assert.equal(inlineLocs[1].time, '18:45', 'inline chip time must be preserved');
});

test('3-80 Modal & Inline 🔍 (re-search) replaces caller chip in-place by _chipId and preserves time', () => {
  const { document } = createBaseDom();
  const { ctx } = loadFrontendContext({
    extraGlobals: {
      document,
    },
  });
  ctx.searchLocationByKeyword = () => {};
  ctx.searchInlineLocationByKeyword = () => {};

  // --- Modal 🔍 ---
  vm.runInContext(`
    diaryLocations = [
      { name: 'スタバ', lat: null, lng: null, time: '14:20' },
      { name: '公園', lat: 35.50, lng: 139.50, time: '15:00' },
    ];
    renderLocationChips();
    searchCoordsForChip(0);
    // 検索完了前に並び替え
    moveDiaryLocation(0, 1);
    lastLocationCandidates = [{ name: 'スターバックス 溝の口店', lat: 35.599, lng: 139.611 }];
    selectLocationCandidate(0);
  `, ctx);

  const modalLocs = vm.runInContext('diaryLocations', ctx);
  assert.equal(modalLocs.length, 2);
  assert.equal(modalLocs[0].name, '公園');
  assert.equal(modalLocs[1].name, 'スターバックス 溝の口店');
  assert.equal(modalLocs[1].lat, 35.599);
  assert.equal(modalLocs[1].time, '14:20');

  // --- Inline 🔍 ---
  vm.runInContext(`
    diaryData = [{ row: 5, id: 'd-5', date: '2026-12-19' }];
    inlineDiaryLocations = [
      { name: 'カフェX', lat: null, lng: null, time: '16:10' },
      { name: '書店', lat: 35.51, lng: 139.51, time: '17:00' },
    ];
    renderInlineDiaryLocChips(5);
    searchInlineCoordsForChip(5, 0);
    moveInlineDiaryLocation(5, 0, 1);
    addInlineDiaryLocation(5, 'カフェX 本店', 35.522, 139.533);
  `, ctx);

  const inlineLocs = vm.runInContext('inlineDiaryLocations', ctx);
  assert.equal(inlineLocs.length, 2);
  assert.equal(inlineLocs[0].name, '書店');
  assert.equal(inlineLocs[1].name, 'カフェX 本店');
  assert.equal(inlineLocs[1].lat, 35.522);
  assert.equal(inlineLocs[1].time, '16:10');
});

test('3-80 Input-triggered OSM registration merges ONLY the most recent matching coordless chip and preserves 3-78 revisit (A -> B -> A)', async () => {
  const { els, document } = createBaseDom();
  const { ctx } = loadFrontendContext({
    extraGlobals: {
      document,
    },
  });
  ctx.showToast = () => {};
  ctx.refreshOsmQueueCache = async () => new Map();
  ctx.initOsmRegisterMap = () => {};

  // Case 1: A(座標なし 10:00) -> B(座標あり 12:00) -> A(座標なし 18:00) の状態で入力欄から A をOSM新規登録
  vm.runInContext(`
    diaryLocations = [
      { name: 'スポットA', lat: null, lng: null, time: '10:00' },
      { name: 'スポットB', lat: 35.55, lng: 139.55, time: '12:00' },
      { name: 'スポットA', lat: null, lng: null, time: '18:00' },
    ];
    openOsmRegisterModal({ name: 'スポットA', mode: 'modal', rowNum: null, source: 'search_fallback' });
    osmRegisterCoords = { lat: 35.601, lng: 139.602 };
  `, ctx);
  els.get('osm-reg-name').value = 'スポットA';
  await ctx.confirmOsmRegisterModal();

  const locs = vm.runInContext('diaryLocations', ctx);
  assert.equal(locs.length, 3, 'revisit stays remain 3 independent chips');
  assert.equal(locs[0].lat, null, 'earlier coordless A (10:00) must NOT be merged');
  assert.equal(locs[0].time, '10:00');
  assert.equal(locs[2].lat, 35.601, 'only most recent coordless A (18:00) is upgraded');
  assert.equal(locs[2].lng, 139.602);
  assert.equal(locs[2].time, '18:00');

  // Case 2: A(座標あり 10:00) -> B(座標あり 12:00) で入力欄から A をOSM新規登録しても既存A(座標あり)を上書きせず独立再訪として追加
  vm.runInContext(`
    diaryLocations = [
      { name: 'スポットA', lat: 35.601, lng: 139.602, time: '10:00' },
      { name: 'スポットB', lat: 35.55, lng: 139.55, time: '12:00' },
    ];
    openOsmRegisterModal({ name: 'スポットA', mode: 'modal', rowNum: null, source: 'search_fallback' });
    osmRegisterCoords = { lat: 35.601, lng: 139.602 };
  `, ctx);
  els.get('osm-reg-name').value = 'スポットA';
  await ctx.confirmOsmRegisterModal();

  const locs2 = vm.runInContext('diaryLocations', ctx);
  assert.equal(locs2.length, 3, 'A -> B -> A non-consecutive revisit preserved');
  assert.equal(locs2[0].time, '10:00');
  assert.equal(locs2[2].name, 'スポットA');
});

test('3-80 CSS .loc-time-input enforces font-size >= 16px, flex-shrink: 0, min-width >= 100px, and .loc-chip wraps', () => {
  const css = fs.readFileSync(path.resolve('css/style.css'), 'utf8');
  const timeBlock = css.match(/\.loc-time-input\s*\{([^}]*)\}/);
  assert.ok(timeBlock, '.loc-time-input rule must exist');
  const body = timeBlock[1];
  const fsMatch = body.match(/font-size\s*:\s*(\d+)px/);
  assert.ok(fsMatch && Number(fsMatch[1]) >= 16, `font-size must be >= 16px, got ${fsMatch ? fsMatch[0] : 'none'}`);
  assert.match(body, /flex-shrink\s*:\s*0/, 'must set flex-shrink: 0');
  const mwMatch = body.match(/min-width\s*:\s*(\d+)px/);
  assert.ok(mwMatch && Number(mwMatch[1]) >= 100, `min-width must be >= 100px, got ${mwMatch ? mwMatch[0] : 'none'}`);
  assert.doesNotMatch(body, /max-width\s*:\s*90px/, 'must not cap max-width at 90px');

  const chipBlock = css.match(/\.loc-chip\s*\{([^}]*)\}/);
  assert.ok(chipBlock, '.loc-chip rule must exist');
  assert.match(chipBlock[1], /flex-wrap\s*:\s*wrap/, '.loc-chip should allow wrapping on narrow viewports');
});

test('3-85 CSS .loc-time-input overrides .field input specificity and constrains width inside .loc-chip', () => {
  const css = fs.readFileSync(path.resolve('css/style.css'), 'utf8');
  const ruleMatch = css.match(/([^{}]*\.loc-time-input)\s*\{([^}]*)\}/);
  assert.ok(ruleMatch, '.loc-time-input rule must exist');
  const selector = ruleMatch[1];
  const body = ruleMatch[2];
  assert.match(selector, /\.field\s+\.loc-chip\s+input\.loc-time-input/, 'selector must beat .field input (0,1,1) specificity');
  assert.match(selector, /\.loc-chip\s+input\.loc-time-input/, 'selector must cover inline .loc-chip context');
  assert.match(body, /width\s*:\s*auto/, 'must reset width: 100% from .field input to auto');
  assert.match(body, /max-width\s*:\s*100%/, 'must cap max-width at 100% of chip');
  assert.doesNotMatch(body, /max-width\s*:\s*none/, 'must not allow unbounded max-width: none');
  assert.match(body, /flex\s*:\s*0\s+0\s+auto/, 'must set flex: 0 0 auto');
  assert.match(body, /padding\s*:\s*2px\s+6px/, 'must override .field input padding: 10px 12px');
  assert.match(body, /box-sizing\s*:\s*border-box/, 'must use border-box');
  const fsMatch = body.match(/font-size\s*:\s*(\d+)px/);
  assert.ok(fsMatch && Number(fsMatch[1]) >= 16, 'must keep font-size >= 16px to prevent iOS Safari zoom');
});

test('3-85 5+ location chips preserve time edit and chip controls without splitting', () => {
  const { els, document } = createBaseDom();
  const { ctx } = loadFrontendContext({
    extraGlobals: { document },
  });
  ctx.showToast = () => {};
  vm.runInContext(`
    diaryLocations = [
      { name: '自宅', lat: 35.60, lng: 139.61, time: '08:00' },
      { name: '会社', lat: 35.65, lng: 139.70, time: '09:30' },
      { name: '純豆腐 中山豆腐店', lat: 35.66, lng: 139.71, time: '12:15' },
      { name: 'カフェ', lat: null, lng: null, time: '15:00' },
      { name: '佳照庵', lat: 35.61, lng: 139.62, time: '19:30' },
    ];
    renderLocationChips();
    updateDiaryLocationTime(2, '12:45');
  `, ctx);
  const locs = vm.runInContext('diaryLocations', ctx);
  assert.equal(locs.length, 5);
  assert.equal(locs[2].time, '12:45');
  const html = els.get('d-loc-chips').innerHTML;
  assert.equal((html.match(/class="loc-time-input"/g) || []).length, 5);
  assert.match(html, /value="12:45"/);
  assert.match(html, /removeDiaryLocation\(2\)/);
  assert.match(html, /moveDiaryLocation\(2,\s*-1\)/);
  assert.match(html, /moveDiaryLocation\(2,\s*1\)/);
  assert.match(html, /searchCoordsForChip\(3\)/);
  assert.match(html, /openOsmRegisterFromEditChip\('modal',\s*3\)/);
});
