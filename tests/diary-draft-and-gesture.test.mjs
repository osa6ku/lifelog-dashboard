import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { loadFrontendContext } from './helpers/load-scripts.mjs';

function createMockElement(id, initial = {}) {
  const classes = new Set(initial.classes || []);
  const listeners = {};
  return {
    id,
    value: initial.value ?? '',
    textContent: '',
    innerHTML: '',
    style: { display: '' },
    files: [],
    className: '',
    classList: {
      add(c) { classes.add(c); },
      remove(c) { classes.delete(c); },
      contains(c) { return classes.has(c); },
      toggle(c, force) {
        if (force === undefined) {
          if (classes.has(c)) classes.delete(c);
          else classes.add(c);
        } else if (force) {
          classes.add(c);
        } else {
          classes.delete(c);
        }
      },
    },
    addEventListener(type, fn) {
      listeners[type] = listeners[type] || [];
      listeners[type].push(fn);
    },
    dispatchEvent(type, ev) {
      (listeners[type] || []).forEach(fn => fn(ev));
    },
  };
}

function createDiaryModalEnv(overrides = {}) {
  const ids = [
    'modal-diary', 'modal-watch', 'diary-modal-title', 'btn-save-diary', 'btn-delete-diary',
    'd-photos-label', 'd-date', 'd-time', 'd-title', 'd-loc', 'd-body',
    'd-meal-type', 'd-cal', 'd-p', 'd-f', 'd-c', 'd-nut-advice', 'd-photos',
    'd-loc-chips', 'd-existing-photos', 'loc-status', 'loc-suggestions',
    'toast-box', 'toast-msg', 'toast-retry', 'unsent-diary-bar', 'unsent-diary-msg',
    'view-watch', 'view-diary', 'view-nutrition', 'nav-watch', 'nav-diary', 'nav-nutrition',
    'diary-list', 'diary-search', 'diary-sort', 'diary-ym',
  ];
  const els = {};
  ids.forEach(id => { els[id] = createMockElement(id); });
  els['view-nutrition'].style.display = 'none';

  const store = new Map();
  const localStorage = {
    getItem(k) { return store.has(k) ? store.get(k) : null; },
    setItem(k, v) { store.set(k, String(v)); },
    removeItem(k) { store.delete(k); },
    clear() { store.clear(); },
    _store: store,
  };

  const docListeners = {};
  const winListeners = {};
  const confirmCalls = [];
  let confirmResult = overrides.confirmResult ?? true;

  const document = {
    getElementById(id) { return els[id] || null; },
    querySelector() { return null; },
    querySelectorAll(sel) {
      if (sel === '.modal-backdrop.open') {
        return ['modal-diary', 'modal-watch']
          .map(k => els[k])
          .filter(el => el && el.classList.contains('open'));
      }
      return [];
    },
    addEventListener(type, fn, opts) { docListeners[type] = { fn, opts }; },
    visibilityState: 'visible',
  };

  const toasts = [];
  const { ctx } = loadFrontendContext({
    document,
    localStorage,
    extraGlobals: {
      innerWidth: 390,
      addEventListener(type, fn, opts) { winListeners[type] = { fn, opts }; },
      confirm(msg) {
        confirmCalls.push(msg);
        return confirmResult;
      },
      alert() {},
    },
  });

  // Patch lightweight UI helpers to focus tests on draft/leave-guard behavior
  ctx.renderLocationChips = () => {};
  ctx.renderEditExistingPhotos = () => {};
  ctx.resetLocationPicker = () => {};
  ctx.showLocationHistory = () => {};
  ctx.renderDiary = () => {};
  ctx.loadDiaryData = async () => {};
  ctx.loadWatchData = async () => {};
  ctx.loadMealsData = async () => {};
  ctx.renderNutritionView = () => {};
  ctx.saveLocationToHistory = () => {};
  ctx.autoResizeTextarea = () => {};
  ctx.getLocalTodayIso = () => '2026-12-01';
  ctx.getLocalNowTimeHm = () => '09:30';
  const origShowToast = ctx.showToast;
  ctx.showToast = (msg, type, retryFn, durationMs) => {
    toasts.push({ msg, type, durationMs });
    return origShowToast(msg, type, retryFn, durationMs);
  };

  return {
    ctx,
    els,
    store,
    docListeners,
    winListeners,
    confirmCalls,
    toasts,
    setConfirmResult(val) { confirmResult = val; },
  };
}

test('3-63 CSS sets overscroll-behavior:none, overflow-x:clip, and touch-action:pan-y on modal & textareas', () => {
  const css = fs.readFileSync(path.join(process.cwd(), 'css/style.css'), 'utf8');
  assert.ok(/html,\s*body\s*\{[^}]*overscroll-behavior:\s*none;/.test(css));
  assert.ok(/html,\s*body\s*\{[^}]*overflow-x:\s*clip;/.test(css));
  assert.ok(!/html,\s*body\s*\{[^}]*overflow-x:\s*hidden/.test(css));
  assert.ok(/\.modal-backdrop\s*\{[^}]*overscroll-behavior:\s*none;/.test(css));
  assert.ok(/\.modal-backdrop\s*\{[^}]*touch-action:\s*pan-y;/.test(css));
  assert.ok(/\.field textarea\s*\{[^}]*touch-action:\s*pan-y;/.test(css));
  assert.ok(/\.inline-edit-ta\s*\{[^}]*touch-action:\s*pan-y;/.test(css));
});

test('3-63 diary editor edge-swipe guard blocks horizontal edge swipe even on textarea without blocking touchstart or vertical scroll', () => {
  const { ctx, docListeners } = createDiaryModalEnv();
  ctx.installNavigationSwipeGuard();

  assert.equal(docListeners.touchstart.opts.passive, true);

  const textareaInsideOpenDiary = {
    closest(sel) {
      if (sel.includes('textarea')) return { tagName: 'TEXTAREA' };
      if (sel.includes('#modal-diary.open')) return { id: 'modal-diary' };
      return null;
    },
  };

  // 1) Left-edge horizontal swipe inside open diary textarea -> prevented on touchmove, NEVER on touchstart
  let startPrevented = false;
  docListeners.touchstart.fn({
    touches: [{ clientX: 8, clientY: 240 }],
    target: textareaInsideOpenDiary,
    cancelable: true,
    preventDefault() { startPrevented = true; },
  });
  assert.equal(startPrevented, false);

  let horizPrevented = false;
  docListeners.touchmove.fn({
    touches: [{ clientX: 52, clientY: 246 }],
    cancelable: true,
    preventDefault() { horizPrevented = true; },
  });
  assert.equal(horizPrevented, true, 'edge horizontal swipe inside diary textarea must be prevented');

  // 2) Left-edge vertical scroll inside open diary textarea -> NOT prevented
  docListeners.touchstart.fn({
    touches: [{ clientX: 10, clientY: 240 }],
    target: textareaInsideOpenDiary,
    cancelable: true,
    preventDefault() {},
  });
  let vertPrevented = false;
  docListeners.touchmove.fn({
    touches: [{ clientX: 18, clientY: 310 }],
    cancelable: true,
    preventDefault() { vertPrevented = true; },
  });
  assert.equal(vertPrevented, false, 'vertical scroll inside diary textarea must never be prevented');

  // 3) Center horizontal drag inside diary textarea -> NOT prevented
  docListeners.touchstart.fn({
    touches: [{ clientX: 160, clientY: 240 }],
    target: textareaInsideOpenDiary,
    cancelable: true,
    preventDefault() {},
  });
  let centerPrevented = false;
  docListeners.touchmove.fn({
    touches: [{ clientX: 230, clientY: 244 }],
    cancelable: true,
    preventDefault() { centerPrevented = true; },
  });
  assert.equal(centerPrevented, false, 'non-edge horizontal move inside textarea must not be prevented');
});

test('3-63 auto-saves diary draft keyed by date+entryId, restores on reopen, preserves on save failure, and clears on save success', async () => {
  const { ctx, els, store, toasts } = createDiaryModalEnv();
  vm.runInContext(`diaryData = [
    { row: 2, id: 'diary-101', date: '2026-12-01', time: '08:00', title: '元のタイトル', body: '元の本文', location: '', locations: [] }
  ];`, ctx);

  // 1) New diary draft
  ctx.openDiaryModal();
  els['d-title'].value = '新規下書きタイトル';
  els['d-body'].value = '新規の下書き本文（編集中）';
  assert.equal(ctx.saveDiaryAutoDraftNow(), true);
  const newKey = ctx.getDiaryAutoDraftKey('2026-12-01', 'new');
  assert.ok(store.has(newKey), 'new diary draft should be persisted under date::new');

  // 2) Existing diary draft (separate key, does not collide with new diary)
  ctx.openEditDiaryModal(2, 'diary-101');
  els['d-body'].value = '既存日記への追記下書き';
  assert.equal(ctx.saveDiaryAutoDraftNow(), true);
  const editKey = ctx.getDiaryAutoDraftKey('2026-12-01', 'diary-101');
  assert.ok(store.has(editKey), 'existing diary draft should be persisted under date::id');
  assert.notEqual(newKey, editKey);

  // 3) Simulate reload / modal reopen -> restores existing diary draft and keeps unsaved dirty state
  ctx.closeModals(true);
  ctx.openEditDiaryModal(2, 'diary-101');
  assert.equal(els['d-body'].value, '既存日記への追記下書き');
  assert.equal(ctx.hasUnsavedDiaryModalChanges(), true);
  assert.ok(toasts.some(t => t.msg.includes('下書きを復元しました')));

  // 4) Save failure -> auto-draft MUST remain in localStorage
  ctx.apiPost = async () => { throw new Error('network down'); };
  await ctx.submitDiary();
  await new Promise(r => setTimeout(r, 15));
  assert.ok(store.has(editKey), 'auto-draft must be preserved when server save fails');

  // 5) Reopen & save success -> auto-draft MUST be cleared
  ctx.openEditDiaryModal(2, 'diary-101');
  assert.equal(els['d-body'].value, '既存日記への追記下書き');
  ctx.apiPost = async () => ({
    ok: true,
    entry: { row: 2, id: 'diary-101', date: '2026-12-01', time: '08:00', title: '元のタイトル', body: '既存日記への追記下書き', location: '', locations: [] },
  });
  await ctx.submitDiary();
  await new Promise(r => setTimeout(r, 15));
  assert.equal(store.has(editKey), false, 'auto-draft must be cleared after server save succeeds');
  assert.ok(store.has(newKey), 'unrelated new-diary draft must remain intact');
});

test('3-63 leave guard protects closeModals, switchTab, and beforeunload while flushing draft', () => {
  const { ctx, els, store, winListeners, confirmCalls, setConfirmResult } = createDiaryModalEnv({ confirmResult: false });
  ctx.installUnsavedDiaryBeforeUnloadGuard();

  ctx.openDiaryModal();
  els['d-body'].value = '未保存の重要な文章';
  assert.equal(ctx.hasUnsavedDiaryModalChanges(), true);

  // 1) beforeunload flushes draft synchronously and calls preventDefault()
  const beforeUnloadEv = {
    prevented: false,
    returnValue: undefined,
    preventDefault() { this.prevented = true; },
  };
  winListeners.beforeunload.fn(beforeUnloadEv);
  assert.equal(beforeUnloadEv.prevented, true);
  assert.equal(beforeUnloadEv.returnValue, '');
  const newKey = ctx.getDiaryAutoDraftKey('2026-12-01', 'new');
  assert.ok(store.has(newKey), 'beforeunload must flush draft to localStorage');

  // 2) closeModals(false) cancelled -> modal stays open & draft stays saved
  ctx.closeModals(false);
  assert.equal(confirmCalls.length, 1);
  assert.equal(els['modal-diary'].classList.contains('open'), true);
  assert.ok(store.has(newKey));

  // 3) switchTab('watch') cancelled -> stays open
  ctx.switchTab('watch');
  assert.equal(confirmCalls.length, 2);
  assert.equal(els['modal-diary'].classList.contains('open'), true);

  // 4) switchTab('watch') confirmed -> closes modal and clears discarded draft
  setConfirmResult(true);
  ctx.switchTab('watch');
  assert.equal(confirmCalls.length, 3);
  assert.equal(els['modal-diary'].classList.contains('open'), false);
  assert.equal(store.has(newKey), false);
});
