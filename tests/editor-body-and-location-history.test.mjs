import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { loadFrontendContext } from './helpers/load-scripts.mjs';

const REPO = process.cwd();

test('3-70 Watch UI unifies memo label to 本文 across modal, detail, and inline edit while preserving internal memo field and sharing diary body editor spec', async () => {
  const html = fs.readFileSync(path.join(REPO, 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(REPO, 'css/style.css'), 'utf8');

  assert.ok(
    /<div class="field editor-body-field">[\s\S]*?<label for="w-memo">本文<\/label>[\s\S]*?<textarea id="w-memo" class="editor-body-ta"/.test(html),
    '#w-memo in #modal-watch must use label 本文 and class editor-body-ta'
  );
  assert.ok(
    /<div class="field editor-body-field">[\s\S]*?<label for="d-body">本文 \*<\/label>[\s\S]*?<textarea id="d-body" class="editor-body-ta"/.test(html),
    '#d-body in #modal-diary must share class editor-body-ta'
  );
  assert.ok(!html.includes('<label>メモ・感想</label>'), 'old メモ・感想 label must not remain in index.html');
  assert.ok(!html.includes('<label>感想・メモ</label>'), 'old 感想・メモ label must not remain in index.html');

  // Shared CSS check: font-size >= 16px, overscroll-behavior: contain, touch-action: pan-y, hybrid max-height (3-86 expanded caps)
  assert.ok(/\.editor-body-ta\s*\{[\s\S]*?font-size:\s*16px;/.test(css), '.editor-body-ta must set font-size: 16px');
  assert.ok(/\.editor-body-ta\s*\{[\s\S]*?overscroll-behavior:\s*contain;/.test(css), '.editor-body-ta must contain overscroll');
  assert.ok(/\.editor-body-ta\s*\{[\s\S]*?touch-action:\s*pan-y;/.test(css), '.editor-body-ta must set touch-action: pan-y');
  assert.ok(/\.editor-body-ta\s*\{[\s\S]*?max-height:\s*var\(--editor-body-max-h,\s*58dvh\);/.test(css));
  assert.ok(/@media\s*\(min-width:\s*769px\)[\s\S]*?\.editor-body-ta\s*\{[\s\S]*?max-height:\s*var\(--editor-body-max-h,\s*68vh\);/.test(css));

  const { ctx, elements } = loadFrontendContext({
    extraGlobals: { innerWidth: 390, innerHeight: 844 },
  });

  // Detail view label & empty placeholder unified to 本文, internal memo preserved
  ctx.renderWatchDetailView({
    row: 4,
    id: '22',
    title: '作品A',
    category: '映画',
    status: '完了',
    memo: '映画の本文テキスト',
    platform: '映画館',
    cast: '',
    staff: '',
  });
  const detailHtml = elements.get('watch-detail-view').innerHTML;
  assert.ok(detailHtml.includes('📝 本文'), 'watch detail view must show 📝 本文');
  assert.ok(!detailHtml.includes('感想・メモ'), 'watch detail view must not show old 感想・メモ');
  assert.ok(detailHtml.includes('映画の本文テキスト'));

  ctx.renderWatchDetailView({ row: 5, id: '23', title: '空作品', category: '本', status: '未着手', memo: '' });
  assert.ok(elements.get('watch-detail-view').innerHTML.includes('（本文なし）'), 'empty watch memo must render （本文なし）');

  // Inline watch edit uses 本文 label & editor-body-ta class, and saves via memo payload
  vm.runInContext(`
    statusFilter = 'ALL';
    watchData = [{ row: 4, id: '22', title: '作品A', category: '映画', status: '完了', platform: '映画館', memo: '初期本文', cast: '', staff: '' }];
    activeInlineEdit = { type: 'watch', row: 4 };
  `, ctx);
  ctx.renderWatch();
  const listHtml = elements.get('watch-list').innerHTML;
  assert.ok(listHtml.includes('<label class="inline-body-label">本文</label>'));
  assert.ok(listHtml.includes('id="inline-ta-watch-4" class="inline-edit-ta editor-body-ta"'));

  let postedPayload = null;
  ctx.apiPost = async (_action, payload) => {
    postedPayload = payload;
    return { ok: true, id: '22', row: 4, title: '作品A', memo: payload.memo, updatedAt: '2026-12-06 11:20:00' };
  };
  ctx.document.getElementById('inline-ta-watch-4').value = '更新後の本文';
  await ctx.saveInlineWatch(4, { waitForCommit: true });
  assert.equal(postedPayload.memo, '更新後の本文', 'API payload must preserve memo field compatibility');

  // 3-63 edge swipe guard covers #modal-watch.open as well
  const watchTaTarget = {
    closest(sel) {
      if (sel.includes('#modal-watch.open')) return { id: 'modal-watch' };
      return null;
    },
  };
  assert.equal(ctx.isInsideOpenDiaryEditor(watchTaTarget), true, '#modal-watch.open must be protected by editor edge-swipe guard');
  assert.equal(
    ctx.shouldPreventDiaryEditEdgeSwipe({ type: 'touchmove', startX: 10, startY: 200, clientX: 60, clientY: 204, innerWidth: 390, inDiaryEditor: true }),
    true
  );
  assert.equal(
    ctx.shouldPreventDiaryEditEdgeSwipe({ type: 'touchmove', startX: 10, startY: 200, clientX: 14, clientY: 280, innerWidth: 390, inDiaryEditor: true }),
    false,
    'vertical scroll inside watch body textarea must not be blocked'
  );
});

test('3-70 Edit mode synchronously focuses body at end (iOS keyboard compatible), create mode focuses title, and detail view tap does not focus', () => {
  const focusLog = [];
  const elements = new Map();

  const makeTrackableEl = (id) => {
    const classes = new Set();
    const el = {
      id,
      value: '',
      textContent: '',
      innerHTML: '',
      disabled: false,
      scrollTop: 0,
      scrollHeight: 600,
      selectionStart: 0,
      selectionEnd: 0,
      style: {
        setProperty(k, v) { this[k] = v; },
      },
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
      setAttribute(k, v) { this[k] = v; },
      querySelectorAll() { return []; },
      focus() {
        const modalId = id.startsWith('w-') ? 'modal-watch' : (id.startsWith('d-') ? 'modal-diary' : '');
        const modalOpenAtFocus = modalId ? elements.get(modalId)?.classList.contains('open') : true;
        focusLog.push({ id, modalOpenAtFocus });
      },
      setSelectionRange(s, e) {
        this.selectionStart = s;
        this.selectionEnd = e;
      },
      scrollIntoView(opts) {
        this._scrolledIntoView = opts || true;
      },
    };
    return el;
  };

  const { ctx } = loadFrontendContext({
    elements,
    document: {
      getElementById(id) {
        if (!elements.has(id)) elements.set(id, makeTrackableEl(id));
        return elements.get(id);
      },
      querySelector() { return null; },
      querySelectorAll() { return []; },
      addEventListener() {},
      visibilityState: 'visible',
    },
    extraGlobals: {
      innerWidth: 390,
      innerHeight: 844,
      IntersectionObserver: class { observe() {} unobserve() {} disconnect() {} },
      scrollTo() {},
    },
  });

  vm.runInContext(`
    diaryData = [{ row: 2, id: 'd1', date: '2026-12-06', time: '09:00', title: '朝の日記', body: '1行目\\n2行目\\n末尾テキスト', location: '', locations: [] }];
    watchData = [{ row: 3, id: 'w1', title: '映画X', category: '映画', status: '進行中', watchDate: '2026-12-06', memo: '前半の感想\\n後半の感想', platform: '', cast: '', staff: '', summary: '' }];
  `, ctx);

  // 1) Detail view tap (Stage 2) must NOT auto-focus any field
  focusLog.length = 0;
  ctx.openDiaryDetailView(2, 'd1');
  ctx.openWatchDetailView(3, 'w1');
  assert.equal(focusLog.length, 0, 'detail view transition must not trigger focus()');

  // 2) Create mode (openDiaryModal / openWatchModal) focuses Title synchronously, NOT Body
  focusLog.length = 0;
  ctx.openDiaryModal();
  assert.equal(focusLog.length, 1);
  assert.equal(focusLog[0].id, 'd-title', 'new diary modal must focus #d-title');
  assert.equal(focusLog[0].modalOpenAtFocus, true, 'modal must already have .open when focus() runs on iOS');

  focusLog.length = 0;
  ctx.openWatchModal();
  assert.equal(focusLog.length, 1);
  assert.equal(focusLog[0].id, 'w-title', 'new watch modal must focus #w-title');
  assert.equal(focusLog[0].modalOpenAtFocus, true);

  // 3) Edit mode (openEditDiaryModal) synchronously focuses #d-body at value.length & scrolls to bottom
  focusLog.length = 0;
  const dBody = ctx.document.getElementById('d-body');
  dBody.scrollHeight = 980;
  ctx.openEditDiaryModal(2, 'd1');
  assert.equal(focusLog.length, 1, 'focus() must fire synchronously inside openEditDiaryModal without timers');
  assert.equal(focusLog[0].id, 'd-body');
  assert.equal(focusLog[0].modalOpenAtFocus, true);
  assert.equal(dBody.selectionStart, dBody.value.length);
  assert.equal(dBody.selectionEnd, dBody.value.length);
  assert.equal(dBody.scrollTop, 980, 'long diary body must scroll internally to bottom on edit open');
  assert.equal(dBody._scrolledIntoView.block, 'nearest');

  // 4) Edit mode (openEditWatchModal) synchronously focuses #w-memo at value.length & scrolls to bottom
  focusLog.length = 0;
  const wMemo = ctx.document.getElementById('w-memo');
  wMemo.scrollHeight = 1200;
  ctx.openEditWatchModal(3, 'w1');
  assert.equal(focusLog.length, 1, 'focus() must fire synchronously inside openEditWatchModal without timers');
  assert.equal(focusLog[0].id, 'w-memo');
  assert.equal(focusLog[0].modalOpenAtFocus, true);
  assert.equal(wMemo.selectionStart, wMemo.value.length);
  assert.equal(wMemo.selectionEnd, wMemo.value.length);
  assert.equal(wMemo.scrollTop, 1200, 'long watch body must scroll internally to bottom on edit open');
  assert.equal(wMemo._scrolledIntoView.block, 'nearest');

  // 5) Inline edit (startInlineEdit) synchronously focuses inline textarea at value.length before promise microtask
  focusLog.length = 0;
  const inlineTa = elements.get('inline-ta-diary-2') || makeTrackableEl('inline-ta-diary-2');
  elements.set('inline-ta-diary-2', inlineTa);
  inlineTa.value = '1行目\n2行目\n末尾テキスト';
  inlineTa.scrollHeight = 540;
  ctx.startInlineEdit('diary', 2, null);
  assert.equal(focusLog.length, 1, 'startInlineEdit must focus synchronously in same tick for iOS keyboard');
  assert.equal(focusLog[0].id, 'inline-ta-diary-2');
  assert.equal(inlineTa.selectionStart, inlineTa.value.length);
  assert.equal(inlineTa.selectionEnd, inlineTa.value.length);
  assert.equal(inlineTa.scrollTop, 540);
});

test('3-70 Hybrid body textarea height auto-grows short text, caps long text at 42dvh/50vh & VisualViewport keyboard height, and guards IME composition', () => {
  const vvListeners = {};
  const mockVv = {
    height: 852,
    offsetTop: 0,
    addEventListener(type, fn) { vvListeners[type] = fn; },
  };
  let winW = 393;
  let winH = 852;

  const modalSheet = {
    scrollTop: 0,
    getBoundingClientRect() { return { top: 68, bottom: 852, height: 784 }; },
  };

  const { ctx } = loadFrontendContext({
    extraGlobals: {
      visualViewport: mockVv,
      addEventListener() {},
    },
  });
  Object.defineProperty(ctx, 'innerWidth', { get: () => winW, configurable: true });
  Object.defineProperty(ctx, 'innerHeight', { get: () => winH, configurable: true });

  // Pure max-height formula verification (3-86 raised caps: 58% mobile / 68% PC, 104px reserve)
  // Mobile (393x852, keyboard closed) -> round(852 * 0.58) = 494px
  assert.equal(ctx.computeBodyTextareaMaxHeightPx({ innerWidth: 393, innerHeight: 852, visualViewport: { height: 852 } }), 494);
  // Desktop/Mac (1280x900) -> round(900 * 0.68) = 612px
  assert.equal(ctx.computeBodyTextareaMaxHeightPx({ innerWidth: 1280, innerHeight: 900, visualViewport: { height: 900 } }), 612);
  // Mobile with software keyboard open (vv.height = 460) -> min(494, 460 - 104 = 356) = 356px (fits with 60px fixed bar inside 460px!)
  const kbMaxH = ctx.computeBodyTextareaMaxHeightPx({ innerWidth: 393, innerHeight: 852, visualViewport: { height: 460 } });
  assert.equal(kbMaxH, 356);
  assert.ok(kbMaxH + 62 <= 460, 'capped body height + fixed action bar must fit inside visualViewport.height');

  // Hybrid autoResizeTextarea behavior: short vs long
  const bodyEl = ctx.document.getElementById('d-body');
  bodyEl.classList.add('editor-body-ta');
  bodyEl.closest = (sel) => (sel === '.modal' ? modalSheet : null);
  bodyEl.getBoundingClientRect = () => ({ top: 520 - modalSheet.scrollTop, bottom: 520 - modalSheet.scrollTop + parseInt(bodyEl.style.height || '200', 10) });

  // Short text (scrollHeight 150 <= 494) -> auto-grows to 154px, overflowY hidden
  bodyEl.scrollHeight = 150;
  const shortH = ctx.autoResizeTextarea(bodyEl, 124);
  assert.equal(shortH, 154);
  assert.equal(bodyEl.style.height, '154px');
  assert.equal(bodyEl.style.overflowY, 'hidden');

  // Long text (scrollHeight 2400 > 494) -> capped at 494px, switches to internal scroll (overflowY auto)
  bodyEl.scrollHeight = 2400;
  bodyEl.scrollTop = 1800;
  const longH = ctx.autoResizeTextarea(bodyEl, 124);
  assert.equal(longH, 494);
  assert.equal(bodyEl.style.height, '494px');
  assert.equal(bodyEl.style.overflowY, 'auto');
  assert.equal(bodyEl.scrollTop, 1800, 'internal scrollTop must be preserved during autoResizeTextarea on long articles');

  // 3-86: Subsequent keystrokes while already capped at 494px skip height='auto' reflow & scrollTop overwrite
  let heightWrites = 0;
  let curH = bodyEl.style.height;
  Object.defineProperty(bodyEl.style, 'height', {
    get: () => curH,
    set: (v) => { heightWrites++; curH = v; },
    configurable: true,
  });
  bodyEl.scrollTop = 1920;
  assert.equal(ctx.autoResizeTextarea(bodyEl, 124), 494);
  assert.equal(heightWrites, 0, 'must skip height=auto thrash when already capped and overflowing');
  assert.equal(bodyEl.scrollTop, 1920, 'must not overwrite scrollTop during long-text fast-path');
  delete bodyEl.style.height;
  bodyEl.style.height = '494px';

  // Keyboard opens via VisualViewport -> shrinks bodyEl height & scrolls modalSheet so bodyEl sits above fixed bar
  const diaryModal = ctx.document.getElementById('modal-diary');
  diaryModal.style.setProperty = (k, v) => { diaryModal.style[k] = v; };
  diaryModal.classList.add('open');
  ctx.document.getElementById('diary-fixed-action-bar').getBoundingClientRect = () => ({ height: 60 });
  ctx.document.activeElement = bodyEl;

  ctx.installDiaryKeyboardViewportTracker();
  mockVv.height = 460;
  vvListeners.resize();
  assert.equal(bodyEl.style.height, '356px', 'textarea height shrinks dynamically when keyboard opens');
  assert.equal(diaryModal.style['--editor-body-max-h'], '356px');
  assert.ok(modalSheet.scrollTop > 0, 'modal sheet scrolls down so body textarea stays visible above keyboard + fixed bar');

  // IME composition guard on autoResizeTextarea: deferred during composition, flushed on compositionend
  const docListeners = {};
  ctx.document.addEventListener = (type, fn) => { docListeners[type] = fn; };
  vm.runInContext('imeTrackerInstalled = false;', ctx);
  ctx.installImeCompositionTracker();

  bodyEl.style.height = '154px';
  bodyEl.scrollHeight = 260;
  docListeners.compositionstart({ target: bodyEl });
  assert.equal(ctx.autoResizeTextarea(bodyEl, 124), 0, 'must skip height=auto thrash while IME composing');
  assert.equal(bodyEl.style.height, '154px');

  docListeners.compositionend({ target: bodyEl });
  assert.equal(bodyEl.style.height, '264px', 'must flush deferred resize immediately on compositionend');
});

test('3-70 Diary location history is hidden by default on open, toggles via 履歴 button, auto-opens on >=1 char with 3-57 IME guard, closes on clear/select, and returns focus to body', () => {
  const html = fs.readFileSync(path.join(REPO, 'index.html'), 'utf8');
  assert.ok(html.includes('id="btn-loc-history"'), 'modal diary must have #btn-loc-history toggle button');
  assert.ok(!/id="d-loc"[^>]*onfocus=/.test(html), '#d-loc must not auto-open history on focus');

  const focusLog = [];
  const docListeners = {};
  const elements = new Map();
  const makeEl = (id) => {
    const classes = new Set();
    return {
      id,
      value: '',
      textContent: '',
      innerHTML: '',
      disabled: false,
      scrollTop: 0,
      scrollHeight: 200,
      selectionStart: 0,
      selectionEnd: 0,
      style: { display: id.includes('suggest') ? 'none' : '', setProperty() {} },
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
      querySelectorAll() { return []; },
      focus() { focusLog.push(id); },
      setSelectionRange(s, e) { this.selectionStart = s; this.selectionEnd = e; },
      scrollIntoView() {},
    };
  };

  const { ctx } = loadFrontendContext({
    elements,
    document: {
      getElementById(id) {
        if (!elements.has(id)) elements.set(id, makeEl(id));
        return elements.get(id);
      },
      querySelector() { return null; },
      querySelectorAll() { return []; },
      addEventListener(type, fn) { docListeners[type] = fn; },
      visibilityState: 'visible',
    },
    confirm: () => false, // decline OSM registration prompt for unmatched free-text add
    extraGlobals: {
      innerWidth: 390,
      innerHeight: 844,
      IntersectionObserver: class { observe() {} unobserve() {} disconnect() {} },
    },
  });

  ctx.installImeCompositionTracker();
  vm.runInContext(`
    serverLocationPresets = [{ name: '自宅', lat: 35.68, lng: 139.76, icon: '🏠' }];
    serverLocationHistory = [
      { name: '新宿カフェ', lat: 35.69, lng: 139.70, date: '2026-12-01' },
      { name: '渋谷書店', lat: 35.65, lng: 139.70, date: '2026-12-02' },
    ];
    diaryData = [{ row: 10, id: 'd10', date: '2026-12-05', time: '12:00', title: '散歩', body: '既存の本文', location: '自宅', locations: [{ name: '自宅', lat: 35.68, lng: 139.76 }] }];
  `, ctx);

  const modalBox = ctx.document.getElementById('loc-suggestions');
  const histBtn = ctx.document.getElementById('btn-loc-history');
  const locInput = ctx.document.getElementById('d-loc');
  const dBody = ctx.document.getElementById('d-body');

  // 1) Default hidden on both openDiaryModal and openEditDiaryModal
  ctx.openDiaryModal();
  assert.equal(modalBox.classList.contains('open'), false, 'location history must be hidden on openDiaryModal');
  assert.equal(modalBox.style.display, 'none');
  assert.equal(histBtn.attrs['aria-expanded'], 'false');

  ctx.openEditDiaryModal(10, 'd10');
  assert.equal(modalBox.classList.contains('open'), false, 'location history must be hidden on openEditDiaryModal');
  assert.equal(modalBox.style.display, 'none');

  // 2) Manual 「履歴」 button toggles open and closed even when input is empty
  ctx.toggleModalLocationHistory();
  assert.equal(modalBox.classList.contains('open'), true, 'clicking 履歴 button opens history');
  assert.equal(modalBox.style.display, 'block');
  assert.equal(histBtn.classList.contains('active'), true);
  assert.equal(histBtn.attrs['aria-expanded'], 'true');
  assert.ok(modalBox.innerHTML.includes('新宿カフェ'));

  ctx.toggleModalLocationHistory();
  assert.equal(modalBox.classList.contains('open'), false, 'clicking 履歴 button again closes history');
  assert.equal(modalBox.style.display, 'none');
  assert.equal(histBtn.classList.contains('active'), false);
  assert.equal(histBtn.attrs['aria-expanded'], 'false');

  // 3) 3-57 IME guard: while composing, typing >=1 char does NOT auto-open list; on compositionend it opens!
  docListeners.compositionstart({ target: locInput });
  locInput.value = 'しんじゅく';
  ctx.onModalLocationInput({ isComposing: true }, locInput);
  assert.equal(modalBox.classList.contains('open'), false, 'must NOT auto-open location list during IME composition');

  locInput.value = '新宿';
  docListeners.compositionend({ target: locInput });
  assert.equal(modalBox.classList.contains('open'), true, 'must auto-open matching candidates once compositionend finishes');
  assert.ok(modalBox.innerHTML.includes('新宿カフェ'));
  assert.ok(!modalBox.innerHTML.includes('渋谷書店'));

  // 4) Clearing input back to empty auto-closes list (when not manually toggled open)
  locInput.value = '';
  ctx.onModalLocationInput({ isComposing: false }, locInput);
  assert.equal(modalBox.classList.contains('open'), false, 'clearing input auto-closes suggestion list');

  // If manually toggled open via 履歴 button, clearing input keeps full history open
  ctx.toggleModalLocationHistory();
  assert.equal(modalBox.classList.contains('open'), true);
  locInput.value = '渋谷';
  ctx.onModalLocationInput({ isComposing: false }, locInput);
  assert.ok(modalBox.innerHTML.includes('渋谷書店'));
  locInput.value = '';
  ctx.onModalLocationInput({ isComposing: false }, locInput);
  assert.equal(modalBox.classList.contains('open'), true, 'manual 履歴 toggle remains open when input is cleared');
  assert.ok(modalBox.innerHTML.includes('新宿カフェ') && modalBox.innerHTML.includes('渋谷書店'));

  // 5) Selecting a candidate closes list, resets toggle button, and returns focus to #d-body at end
  focusLog.length = 0;
  dBody.value = '追記前の本文';
  ctx.selectLocationCandidate(0);
  assert.equal(modalBox.classList.contains('open'), false, 'selecting candidate closes suggestion list');
  assert.equal(histBtn.classList.contains('active'), false);
  assert.equal(focusLog[focusLog.length - 1], 'd-body', 'selecting location candidate must return focus to #d-body');
  assert.equal(dBody.selectionEnd, dBody.value.length);

  // Confirming free text via addLocationFromInput also closes list & returns focus to #d-body
  locInput.value = '自由入力スポット';
  ctx.onModalLocationInput({ isComposing: false }, locInput);
  focusLog.length = 0;
  ctx.addLocationFromInput();
  assert.equal(modalBox.classList.contains('open'), false);
  assert.equal(focusLog[focusLog.length - 1], 'd-body');

  // 6) Inline diary edit: default hidden, 履歴 button toggle, IME-guarded input, and focus return to inline body
  ctx.renderDiary();
  ctx.startInlineEdit('diary', 10, null);
  const inlineCardHtml = elements.get('diary-list').innerHTML;
  assert.ok(inlineCardHtml.includes('id="btn-inline-loc-history-10"'), 'inline diary editor must include 履歴 button');
  assert.ok(!/id="inline-loc-input-diary-10"[^>]*onfocus=/.test(inlineCardHtml), 'inline loc input must not open on focus');

  const inlineBox = ctx.document.getElementById('inline-loc-suggest-diary-10');
  const inlineInput = ctx.document.getElementById('inline-loc-input-diary-10');
  const inlineBody = ctx.document.getElementById('inline-ta-diary-10');
  inlineBody.value = 'インライン本文';
  assert.equal(inlineBox.classList.contains('open'), false, 'inline location suggestions start hidden');

  ctx.toggleInlineLocationHistory(10);
  assert.equal(inlineBox.classList.contains('open'), true);
  ctx.toggleInlineLocationHistory(10);
  assert.equal(inlineBox.classList.contains('open'), false);

  docListeners.compositionstart({ target: inlineInput });
  inlineInput.value = 'しぶや';
  ctx.onInlineLocationInput({ isComposing: true }, inlineInput, 10);
  assert.equal(inlineBox.classList.contains('open'), false, 'inline input guarded during IME composition');

  inlineInput.value = '渋谷';
  docListeners.compositionend({ target: inlineInput });
  assert.equal(inlineBox.classList.contains('open'), true);
  assert.ok(inlineBox.innerHTML.includes('渋谷書店'));

  focusLog.length = 0;
  ctx.addInlineDiaryLocation(10, '渋谷書店', '35.65', '139.70');
  assert.equal(inlineBox.classList.contains('open'), false);
  assert.equal(focusLog[focusLog.length - 1], 'inline-ta-diary-10', 'inline candidate selection returns focus to inline body textarea');
});

test('3-86 Focus-expand mode eliminates double scroll for both diary (#d-body) and watch (#w-memo) and resets on closeModals', () => {
  const html = fs.readFileSync(path.join(REPO, 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(REPO, 'css/style.css'), 'utf8');

  assert.ok(html.includes('id="btn-expand-d-body"') && html.includes("toggleBodyEditorExpand('diary')"), 'diary modal must have expand toggle button');
  assert.ok(html.includes('id="btn-expand-w-memo"') && html.includes("toggleBodyEditorExpand('watch')"), 'watch modal must have expand toggle button');
  assert.ok(/\.modal\.is-body-expanded\s*\{[\s\S]*?overflow:\s*hidden;/.test(css), 'expanded modal must disable outer scroll to eliminate double scroll');
  assert.ok(/\.modal\.is-body-expanded\s+\.editor-body-ta\s*\{[\s\S]*?flex:\s*1 1 auto;[\s\S]*?max-height:\s*none !important;/.test(css), 'expanded body textarea must fill modal height');
  assert.ok(/@media\s*\(min-width:\s*769px\)[\s\S]*?\.modal-diary-sheet,\s*\n\s*\.modal-watch-sheet\s*\{[\s\S]*?max-width:\s*820px;/.test(css), 'PC modals must widen to 820px');

  const { ctx } = loadFrontendContext({
    extraGlobals: { innerWidth: 390, innerHeight: 844 },
  });

  const makeSheet = () => {
    const cls = new Set();
    return {
      classList: {
        add: (c) => cls.add(c),
        remove: (c) => cls.delete(c),
        contains: (c) => cls.has(c),
        toggle: (c, f) => (f === undefined ? (cls.has(c) ? cls.delete(c) : cls.add(c)) : (f ? cls.add(c) : cls.delete(c))),
      },
    };
  };
  const diarySheet = makeSheet();
  const watchSheet = makeSheet();
  const diaryModal = ctx.document.getElementById('modal-diary');
  const watchModal = ctx.document.getElementById('modal-watch');
  diaryModal.querySelector = (sel) => (sel === '.modal' ? diarySheet : null);
  watchModal.querySelector = (sel) => (sel === '.modal' ? watchSheet : null);

  const dBody = ctx.document.getElementById('d-body');
  const wMemo = ctx.document.getElementById('w-memo');
  dBody.closest = (sel) => (sel === '.modal' ? diarySheet : null);
  wMemo.closest = (sel) => (sel === '.modal' ? watchSheet : null);
  const attachAttrs = (el) => {
    const map = {};
    el.setAttribute = (k, v) => { map[k] = String(v); };
    el.getAttribute = (k) => (k in map ? map[k] : null);
    return el;
  };
  const dBtn = attachAttrs(ctx.document.getElementById('btn-expand-d-body'));
  const wBtn = attachAttrs(ctx.document.getElementById('btn-expand-w-memo'));

  // Toggle diary expand ON
  assert.equal(ctx.toggleBodyEditorExpand('diary'), true);
  assert.equal(diarySheet.classList.contains('is-body-expanded'), true);
  assert.equal(dBtn.textContent, '⤡ 戻す');
  assert.equal(dBtn.getAttribute('aria-expanded'), 'true');
  // autoResizeTextarea must skip when expanded (CSS flex owns height)
  assert.equal(ctx.autoResizeTextarea(dBody, 124), 0);

  // Toggle watch expand ON
  assert.equal(ctx.toggleBodyEditorExpand('watch'), true);
  assert.equal(watchSheet.classList.contains('is-body-expanded'), true);
  assert.equal(wBtn.textContent, '⤡ 戻す');
  assert.equal(wBtn.getAttribute('aria-expanded'), 'true');
  assert.equal(ctx.autoResizeTextarea(wMemo, 124), 0);

  // closeModals(true) must reset both expanded states cleanly
  ctx.closeModals(true);
  assert.equal(diarySheet.classList.contains('is-body-expanded'), false);
  assert.equal(watchSheet.classList.contains('is-body-expanded'), false);
  assert.equal(dBtn.textContent, '⤢ 広く書く');
  assert.equal(wBtn.textContent, '⤢ 広く書く');
  assert.equal(dBtn.getAttribute('aria-expanded'), 'false');
  assert.equal(wBtn.getAttribute('aria-expanded'), 'false');
});
