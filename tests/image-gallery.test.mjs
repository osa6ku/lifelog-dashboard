import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { loadFrontendContext } from './helpers/load-scripts.mjs';

const REPO = process.cwd();

function createGalleryEnv({ apiGetImpl } = {}) {
  const elements = new Map();
  const docListeners = {};
  const stageListeners = {};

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
      attrs: {},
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
      setAttribute(k, v) { this.attrs[k] = v; },
      addEventListener(type, fn, opts) {
        if (id === 'preview-stage') stageListeners[type] = { fn, opts };
      },
    };
  };

  const document = {
    activeElement: null,
    getElementById(id) {
      if (!elements.has(id)) elements.set(id, makeEl(id));
      return elements.get(id);
    },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    addEventListener(type, fn, opts) { docListeners[type] = { fn, opts }; },
    visibilityState: 'visible',
  };

  const { ctx } = loadFrontendContext({
    document,
    elements,
    extraGlobals: {
      innerWidth: 390,
      innerHeight: 844,
      visualViewport: { height: 844, offsetTop: 0, scale: 1 },
    },
  });

  const fetchedIds = [];
  ctx.apiGet = apiGetImpl || (async (params) => {
    fetchedIds.push(params.id);
    return { ok: true, dataUrl: `data:image/jpeg;base64,FULL_${params.id}` };
  });

  return { ctx, elements, docListeners, stageListeners, fetchedIds };
}

test('3-71 HTML markup and photo extraction: extensible {type:photo} list, single-photo UI hidden, tapped index & counter synced', async () => {
  const html = fs.readFileSync(path.join(REPO, 'index.html'), 'utf8');
  assert.ok(/id="btn-preview-prev"[^>]*aria-label="前へ"/.test(html), 'prev button must have aria-label="前へ"');
  assert.ok(/id="btn-preview-next"[^>]*aria-label="次へ"/.test(html), 'next button must have aria-label="次へ"');
  assert.ok(/id="btn-preview-prev"[^>]*event\.stopPropagation\(\)/.test(html), 'prev button click must stopPropagation');
  assert.ok(/id="btn-preview-next"[^>]*event\.stopPropagation\(\)/.test(html), 'next button click must stopPropagation');
  assert.ok(html.includes('id="preview-counter"'), 'counter element must exist');
  assert.ok(html.includes('id="preview-stage"'), 'gallery stage element must exist');
  assert.ok(!html.includes('preview-mini-thumbs'), 'simple layout must not include bottom mini-thumbnail list');

  const { ctx } = createGalleryEnv();
  vm.runInContext(`
    diaryData = [
      { row: 1, id: 'single', imageIds: ['f1'], imageUrls: ['https://drive.google.com/file/d/f1/view'] },
      { row: 2, id: 'multi', imageIds: ['m1', 'm2', 'm3'], imageUrls: ['https://example.com/1', 'https://example.com/2', 'https://example.com/3'] },
    ];
  `, ctx);

  // Extensible object array structure (ready for future 3-72 map slide)
  const items = ctx.buildDiaryGalleryItems({ imageIds: ['m1', 'm2'], imageUrls: ['https://example.com/1', 'https://example.com/2'] });
  assert.equal(items.length, 2);
  assert.equal(items[0].type, 'photo');
  assert.equal(items[0].fileId, 'm1');
  assert.equal(items[1].type, 'photo');
  assert.equal(items[1].fileId, 'm2');

  // Single-photo diary: prev/next buttons and counter must be hidden
  await ctx.openDiaryImageGallery(1, 'single', 0, 'f1', 'https://drive.google.com/file/d/f1/view');
  assert.equal(ctx.document.getElementById('modal-image').classList.contains('open'), true);
  assert.equal(ctx.document.getElementById('preview-counter').style.display, 'none');
  assert.equal(ctx.document.getElementById('btn-preview-prev').style.display, 'none');
  assert.equal(ctx.document.getElementById('btn-preview-next').style.display, 'none');

  // Multi-photo diary: tapping 2nd thumbnail (index 1) opens at "2 / 3" with both nav buttons enabled
  await ctx.openDiaryImageGallery(2, 'multi', 1, 'm2', 'https://example.com/2');
  assert.equal(ctx.document.getElementById('preview-counter').style.display, 'inline-block');
  assert.equal(ctx.document.getElementById('preview-counter').textContent, '2 / 3');
  assert.equal(ctx.document.getElementById('btn-preview-prev').style.display, 'inline-flex');
  assert.equal(ctx.document.getElementById('btn-preview-next').style.display, 'inline-flex');
  assert.equal(ctx.document.getElementById('btn-preview-prev').disabled, false);
  assert.equal(ctx.document.getElementById('btn-preview-next').disabled, false);
  assert.equal(ctx.document.getElementById('preview-drive-link').href, 'https://example.com/2');
});

test('3-71 Non-looping boundaries, full-image caching, loading indicator, and adjacent ±1 preloading', async () => {
  const { ctx, fetchedIds } = createGalleryEnv();
  vm.runInContext(`
    diaryData = [
      { row: 10, id: 'd10', imageIds: ['p1', 'p2', 'p3'], imageUrls: ['https://u/1', 'https://u/2', 'https://u/3'] },
    ];
  `, ctx);

  // Open at index 1 (p2) -> fetches p2 AND preloads p1 & p3
  await ctx.openDiaryImageGallery(10, 'd10', 1, 'p2', 'https://u/2');
  await new Promise(r => setTimeout(r, 10));
  assert.equal(ctx.document.getElementById('preview-img').src, 'data:image/jpeg;base64,FULL_p2');
  assert.equal(ctx.document.getElementById('preview-loading').style.display, 'none');
  assert.ok(fetchedIds.includes('p1'), 'must preload previous slide (p1)');
  assert.ok(fetchedIds.includes('p3'), 'must preload next slide (p3)');

  const countBeforeStep = fetchedIds.length;
  // Step forward to index 2 (p3): served from preload cache with 0 new API calls, next button disabled
  assert.equal(ctx.stepImageGallery(1), true);
  assert.equal(ctx.document.getElementById('preview-counter').textContent, '3 / 3');
  assert.equal(ctx.document.getElementById('preview-img').src, 'data:image/jpeg;base64,FULL_p3');
  assert.equal(ctx.document.getElementById('btn-preview-next').disabled, true);
  assert.equal(ctx.document.getElementById('btn-preview-prev').disabled, false);
  assert.equal(fetchedIds.length, countBeforeStep, 'preloaded slide must display immediately without re-fetching');

  // Non-looping at end: stepping forward again returns false and stays at 3 / 3
  assert.equal(ctx.stepImageGallery(1), false);
  assert.equal(ctx.document.getElementById('preview-counter').textContent, '3 / 3');

  // Step back to index 0 (p1) -> prev button disabled, non-looping at start
  assert.equal(ctx.stepImageGallery(-1), true);
  assert.equal(ctx.stepImageGallery(-1), true);
  assert.equal(ctx.document.getElementById('preview-counter').textContent, '1 / 3');
  assert.equal(ctx.document.getElementById('btn-preview-prev').disabled, true);
  assert.equal(ctx.document.getElementById('btn-preview-next').disabled, false);
  assert.equal(ctx.stepImageGallery(-1), false);
  assert.equal(ctx.document.getElementById('preview-counter').textContent, '1 / 3');
});

test('3-71 Keyboard navigation (ArrowLeft/ArrowRight/Esc) only affects open image modal, preserves lower modal, and ignores editable focus', async () => {
  const { ctx, docListeners } = createGalleryEnv();
  ctx.installImageGalleryListeners();

  vm.runInContext(`
    diaryData = [
      { row: 20, id: 'd20', imageIds: ['k1', 'k2', 'k3'], imageUrls: ['', '', ''] },
    ];
  `, ctx);

  // Simulate lower modal (#modal-diary) open underneath #modal-image
  const diaryModal = ctx.document.getElementById('modal-diary');
  diaryModal.classList.add('open');

  // When #modal-image is closed, keys do nothing
  let prevented = false;
  docListeners.keydown.fn({ key: 'Escape', preventDefault() { prevented = true; } });
  assert.equal(prevented, false);
  assert.equal(diaryModal.classList.contains('open'), true);

  // Open image gallery at index 0
  await ctx.openDiaryImageGallery(20, 'd20', 0, 'k1', '');
  assert.equal(ctx.document.getElementById('preview-counter').textContent, '1 / 3');

  // Editable focus guard: when focus is inside an input/textarea, gallery ignores keys
  ctx.document.activeElement = { tagName: 'INPUT' };
  docListeners.keydown.fn({ key: 'ArrowRight', target: { tagName: 'INPUT' }, preventDefault() {} });
  assert.equal(ctx.document.getElementById('preview-counter').textContent, '1 / 3');

  // Normal focus: ArrowRight moves to 2 / 3, ArrowLeft moves back to 1 / 3
  ctx.document.activeElement = null;
  docListeners.keydown.fn({ key: 'ArrowRight', preventDefault() {} });
  assert.equal(ctx.document.getElementById('preview-counter').textContent, '2 / 3');
  docListeners.keydown.fn({ key: 'ArrowLeft', preventDefault() {} });
  assert.equal(ctx.document.getElementById('preview-counter').textContent, '1 / 3');

  // Escape closes ONLY #modal-image, keeps #modal-diary open, and stops propagation
  let stopped = false;
  let immStopped = false;
  docListeners.keydown.fn({
    key: 'Escape',
    preventDefault() {},
    stopPropagation() { stopped = true; },
    stopImmediatePropagation() { immStopped = true; },
  });
  assert.equal(ctx.document.getElementById('modal-image').classList.contains('open'), false);
  assert.equal(diaryModal.classList.contains('open'), true, 'Escape must NOT close underlying #modal-diary');
  assert.equal(stopped, true);
  assert.equal(immStopped, true);
});

test('3-71 Touch swipe threshold, diagonal/vertical/zoom guards, post-swipe backdrop click suppression, and 3-63 edge-swipe non-conflict', async () => {
  const { ctx, docListeners, stageListeners } = createGalleryEnv();
  ctx.installNavigationSwipeGuard();
  ctx.installImageGalleryListeners();

  // Pure swipe evaluation checks
  assert.equal(ctx.evaluateGallerySwipe({ startX: 240, startY: 300, endX: 160, endY: 305, multiTouch: false, zoomScale: 1 }), 1, 'left swipe -> next');
  assert.equal(ctx.evaluateGallerySwipe({ startX: 120, startY: 300, endX: 200, endY: 305, multiTouch: false, zoomScale: 1 }), -1, 'right swipe -> prev');
  assert.equal(ctx.evaluateGallerySwipe({ startX: 200, startY: 300, endX: 170, endY: 300, multiTouch: false, zoomScale: 1 }), 0, 'below 48px threshold -> ignore');
  assert.equal(ctx.evaluateGallerySwipe({ startX: 200, startY: 300, endX: 120, endY: 380, multiTouch: false, zoomScale: 1 }), 0, 'diagonal swipe -> ignore');
  assert.equal(ctx.evaluateGallerySwipe({ startX: 200, startY: 300, endX: 120, endY: 302, multiTouch: true, zoomScale: 1 }), 0, 'multi-touch pinch -> ignore');
  assert.equal(ctx.evaluateGallerySwipe({ startX: 200, startY: 300, endX: 120, endY: 302, multiTouch: false, zoomScale: 1.5 }), 0, 'zoomed pan -> ignore');

  vm.runInContext(`
    diaryData = [
      { row: 30, id: 'd30', imageIds: ['s1', 's2', 's3'], imageUrls: ['', '', ''] },
    ];
  `, ctx);
  await ctx.openDiaryImageGallery(30, 'd30', 0, 's1', '');

  // 3-63 edge-swipe guard must NOT intercept touches inside open #modal-image
  const imageModalTarget = {
    closest(sel) {
      if (sel.includes('#modal-image.open')) return { id: 'modal-image' };
      return null;
    },
  };
  assert.equal(ctx.isSwipeGuardExcludedTarget(imageModalTarget), true);
  let docMovePrevented = false;
  docListeners.touchstart.fn({ touches: [{ clientX: 10, clientY: 300 }], target: imageModalTarget });
  docListeners.touchmove.fn({ touches: [{ clientX: 80, clientY: 302 }], cancelable: true, preventDefault() { docMovePrevented = true; } });
  assert.equal(docMovePrevented, false, '3-63 global swipe guard must yield when #modal-image is open');

  // Stage horizontal left swipe advances from 1 / 3 -> 2 / 3 and suppresses synthetic backdrop click
  let stageMovePrevented = false;
  stageListeners.touchstart.fn({ touches: [{ clientX: 260, clientY: 300 }] });
  stageListeners.touchmove.fn({ touches: [{ clientX: 170, clientY: 304 }], cancelable: true, preventDefault() { stageMovePrevented = true; } });
  stageListeners.touchend.fn({});
  assert.equal(stageMovePrevented, true, 'gallery stage prevents default on horizontal swipe');
  assert.equal(ctx.document.getElementById('preview-counter').textContent, '2 / 3');

  // Immediately firing backdrop click after swipe must be suppressed (viewer stays open!)
  ctx.onImageModalBackdropClick({ target: { id: 'modal-image' } });
  assert.equal(ctx.document.getElementById('modal-image').classList.contains('open'), true, 'post-swipe click must not close viewer');

  // After suppression window passes, normal backdrop click closes #modal-image
  vm.runInContext('imageGalleryState.suppressBackdropClickUntil = 0;', ctx);
  ctx.onImageModalBackdropClick({ target: { id: 'modal-image' } });
  assert.equal(ctx.document.getElementById('modal-image').classList.contains('open'), false, 'normal backdrop click closes viewer');
});
