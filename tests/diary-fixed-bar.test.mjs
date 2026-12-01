import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { loadFrontendContext } from './helpers/load-scripts.mjs';

test('3-64 index.html sets interactive-widget=resizes-content and unifies save button inside fixed action bar', () => {
  const html = fs.readFileSync(path.join(process.cwd(), 'index.html'), 'utf8');
  assert.ok(
    /<meta\s+name="viewport"[^>]*interactive-widget=resizes-content/.test(html),
    'viewport meta must include interactive-widget=resizes-content'
  );
  assert.ok(
    /<meta\s+name="viewport"[^>]*viewport-fit=cover/.test(html),
    'viewport meta must preserve viewport-fit=cover'
  );

  // Save button must exist exactly once and live inside #diary-fixed-action-bar
  const saveBtnMatches = html.match(/id="btn-save-diary"/g) || [];
  assert.equal(saveBtnMatches.length, 1, 'btn-save-diary must be unified into a single button');
  assert.ok(
    /<div\s+id="diary-fixed-action-bar"[\s\S]*?id="btn-save-diary"[\s\S]*?<\/div>/.test(html),
    'btn-save-diary must be inside #diary-fixed-action-bar'
  );
});

test('3-64 css/style.css defines position:fixed diary action bar and bottom clearance for diary sheet & textarea', () => {
  const css = fs.readFileSync(path.join(process.cwd(), 'css/style.css'), 'utf8');
  assert.ok(/\.diary-fixed-action-bar\s*\{[^}]*position:\s*fixed;/.test(css));
  assert.ok(/\.diary-fixed-action-bar\s*\{[^}]*bottom:\s*var\(--diary-kb-offset,\s*0px\);/.test(css));
  assert.ok(/\.modal-diary-sheet\s*\{[^}]*padding-bottom:[^;]*var\(--diary-kb-offset,\s*0px\)/.test(css));
  assert.ok(/\.modal-diary-sheet\s*\{[^}]*scroll-padding-bottom:/.test(css));
  assert.ok(/\.modal-diary-sheet\s+#d-body\s*\{[^}]*scroll-margin-bottom:/.test(css));
});

test('3-64 VisualViewport fallback tracks keyboard offset without double-offsetting resizes-content', () => {
  const modalClasses = new Set();
  const barClasses = new Set();
  const cssVars = {};
  const vvListeners = {};
  const winListeners = {};

  const modalEl = {
    classList: {
      add(c) { modalClasses.add(c); },
      remove(c) { modalClasses.delete(c); },
      contains(c) { return modalClasses.has(c); },
    },
    style: {
      setProperty(k, v) { cssVars[k] = v; },
    },
  };
  const barEl = {
    classList: {
      toggle(c, force) {
        if (force) barClasses.add(c);
        else barClasses.delete(c);
      },
      contains(c) { return barClasses.has(c); },
    },
  };

  const mockVisualViewport = {
    height: 844,
    offsetTop: 0,
    addEventListener(type, fn) { vvListeners[type] = fn; },
  };

  const { ctx } = loadFrontendContext({
    document: {
      getElementById(id) {
        if (id === 'modal-diary') return modalEl;
        if (id === 'diary-fixed-action-bar') return barEl;
        return null;
      },
      querySelector() { return null; },
      querySelectorAll() { return []; },
      addEventListener() {},
      visibilityState: 'visible',
    },
    extraGlobals: {
      innerHeight: 844,
      visualViewport: mockVisualViewport,
      addEventListener(type, fn) { winListeners[type] = fn; },
    },
  });

  // 1) Pure offset computation checks
  // interactive-widget=resizes-content active -> innerHeight & vv.height both shrink -> 0px (no double offset)
  assert.equal(ctx.computeKeyboardOffsetPx(500, { height: 500, offsetTop: 0 }), 0);
  // Small browser chrome change (<= 60px) -> ignored
  assert.equal(ctx.computeKeyboardOffsetPx(844, { height: 790, offsetTop: 0 }), 0);
  // Keyboard open without resizes-content -> returns exact keyboard height
  assert.equal(ctx.computeKeyboardOffsetPx(844, { height: 500, offsetTop: 0 }), 344);

  // 2) Listener integration
  ctx.installDiaryKeyboardViewportTracker();
  assert.equal(typeof vvListeners.resize, 'function');
  assert.equal(typeof vvListeners.scroll, 'function');
  assert.equal(typeof winListeners.resize, 'function');

  // Modal open + keyboard opens -> sets --diary-kb-offset and kb-open class
  modalEl.classList.add('open');
  mockVisualViewport.height = 500;
  vvListeners.resize();
  assert.equal(cssVars['--diary-kb-offset'], '344px');
  assert.equal(barEl.classList.contains('kb-open'), true);

  // Keyboard closes -> returns to 0px and removes kb-open
  mockVisualViewport.height = 844;
  vvListeners.resize();
  assert.equal(cssVars['--diary-kb-offset'], '0px');
  assert.equal(barEl.classList.contains('kb-open'), false);

  // Modal closed while keyboard still shrunk -> resets to 0px
  mockVisualViewport.height = 500;
  modalEl.classList.remove('open');
  vvListeners.resize();
  assert.equal(cssVars['--diary-kb-offset'], '0px');
  assert.equal(barEl.classList.contains('kb-open'), false);
});
