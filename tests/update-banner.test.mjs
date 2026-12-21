import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { loadFrontendContext } from './helpers/load-scripts.mjs';

test('3-84: checkForUpdate resets #update-banner when version matches, leaves unchanged on fetch error, and forceAppUpdate caps reloads', async () => {
  let fetchMode = 'newer'; // 'newer' | 'match' | 'http_error' | 'network_error'
  const replaceCalls = [];
  const { ctx, elements } = loadFrontendContext({
    fetch: async () => {
      const curVer = vm.runInContext('APP_VERSION', ctx);
      if (fetchMode === 'network_error') throw new Error('Failed to fetch');
      if (fetchMode === 'http_error') return { ok: false, status: 500 };
      const ver = fetchMode === 'newer' ? 'v9.99.9' : curVer;
      return { ok: true, json: async () => ({ version: ver }) };
    },
    location: {
      pathname: '/lifelog-dashboard/',
      search: '',
      replace(url) { replaceCalls.push(url); },
      reload() {},
    },
  });

  const banner = elements.get('update-banner') || ctx.document.getElementById('update-banner');
  const label = elements.get('new-ver-label') || ctx.document.getElementById('new-ver-label');
  const btn = ctx.document.getElementById('btn-check-update');

  // 1) Newer version -> banner shown
  fetchMode = 'newer';
  await ctx.checkForUpdate();
  assert.equal(banner.classList.contains('show'), true);
  assert.equal(label.textContent, 'v9.99.9');

  // 2) Fetch failure (HTTP error or network error) -> banner state unchanged
  fetchMode = 'http_error';
  await ctx.checkForUpdate();
  assert.equal(banner.classList.contains('show'), true);
  assert.equal(label.textContent, 'v9.99.9');

  fetchMode = 'network_error';
  await ctx.checkForUpdate();
  assert.equal(banner.classList.contains('show'), true);
  assert.equal(label.textContent, 'v9.99.9');

  // 3) Matching version -> removes .show, resets display & label
  banner.style.display = 'block';
  fetchMode = 'match';
  await ctx.checkForUpdate();
  assert.equal(banner.classList.contains('show'), false);
  assert.equal(banner.style.display, '');
  assert.equal(label.textContent, '');

  // 4) forceAppUpdate allows up to FORCE_UPDATE_MAX_ATTEMPTS (2), blocks 3rd consecutive reload
  fetchMode = 'newer';
  const r1 = await ctx.forceAppUpdate();
  assert.equal(r1.skipped, false);
  assert.equal(r1.count, 1);
  assert.equal(replaceCalls.length, 1);

  const r2 = await ctx.forceAppUpdate();
  assert.equal(r2.skipped, false);
  assert.equal(r2.count, 2);
  assert.equal(replaceCalls.length, 2);

  btn.disabled = true;
  const r3 = await ctx.forceAppUpdate();
  assert.equal(r3.skipped, true);
  assert.equal(r3.reason, 'max_attempts');
  assert.equal(replaceCalls.length, 2, '3rd reload must be blocked to prevent infinite loop');
  assert.equal(btn.disabled, false);

  // 5) Once checkForUpdate sees matching version, attempt counter resets
  fetchMode = 'match';
  await ctx.checkForUpdate();
  const r4 = await ctx.forceAppUpdate();
  assert.equal(r4.skipped, false);
  assert.equal(r4.count, 1);
  assert.equal(replaceCalls.length, 3);
});
