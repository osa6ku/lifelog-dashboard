import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { loadFrontendContext } from './helpers/load-scripts.mjs';

function createDiaryHarness() {
  const posted = [];
  const alerts = [];
  const mockFetch = async (_url, init) => {
    if (!init || !init.body) {
      return {
        ok: true,
        async text() {
          return JSON.stringify({ ok: true, entries: [] });
        },
      };
    }
    const req = JSON.parse(init.body);
    posted.push(req);
    const p = req.payload || {};
    const addedPhotos = Array.isArray(p.photos) ? p.photos : [];
    const newIds = addedPhotos.map((_, idx) => `file_${posted.length}_${idx + 1}`);
    const newUrls = newIds.map(fid => `https://drive.google.com/file/d/${fid}/view`);
    return {
      ok: true,
      async text() {
        return JSON.stringify({
          ok: true,
          entry: {
            row: p.row || (10 + posted.length),
            id: p.id || (3000 + posted.length),
            date: p.date || '2026-12-25',
            weekday: '金',
            time: p.time || '',
            title: p.title || '',
            body: p.body || '',
            location: p.location || '',
            locations: p.locations || [],
            imageCount: newIds.length,
            imageIds: newIds,
            imageUrls: newUrls,
            updatedAt: '2026-12-25 08:15:00',
          },
        });
      },
    };
  };

  const { ctx, elements } = loadFrontendContext({
    fetch: mockFetch,
    extraGlobals: {
      alert: msg => alerts.push(String(msg)),
      confirm: () => true,
      IntersectionObserver: class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    },
  });

  // Override image resize to avoid Canvas dependency in Node VM
  vm.runInContext(`
    resizeImageToJpgBase64 = async (file) => ({
      name: (file && file.name) || 'photo.jpg',
      base64: 'ZmFrZQ==',
      ts: '2026-12-25T08:10:00+09:00',
    });
    mealData = [{ row: 1, id: 1, date: '2026-12-25', mealType: '朝食', dishName: 'トースト', calories: 380 }];
    diaryData = [{
      row: 2,
      id: 200,
      date: '2026-12-25',
      weekday: '金',
      time: '08:00',
      title: '',
      body: '元の本文',
      location: '',
      locations: [],
      imageCount: 1,
      imageIds: ['exist_file_1'],
      imageUrls: ['https://drive.google.com/file/d/exist_file_1/view'],
      updatedAt: '2026-12-25 08:00:00',
    }];
  `, ctx);
  ctx.document.getElementById('diary-list').querySelectorAll = () => [];
  ctx.document.getElementById('d-existing-photos').querySelectorAll = () => [];

  return { ctx, elements, posted, alerts };
}

test('3-87 submitDiary allows bodyless save with photo, location, or title (add & edit) and blocks when all 4 are empty even with nutrition data', async () => {
  const { ctx, elements, posted, alerts } = createDiaryHarness();

  // 1. All 4 empty (nutrition exists in mealData for 2026-12-25, must NOT count)
  ctx.openDiaryModal();
  elements.get('d-date').value = '2026-12-25';
  elements.get('d-title').value = '   ';
  elements.get('d-body').value = '   ';
  elements.get('d-loc').value = '';
  elements.get('d-photos').files = [];
  await ctx.submitDiary();
  await new Promise(r => setTimeout(r, 15));
  assert.equal(posted.length, 0, 'empty entry must not be posted even when nutrition data exists');
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0], '本文、タイトル、写真、場所のいずれかを入力してください');

  // 2. Bodyless + photo (addDiary)
  ctx.openDiaryModal();
  elements.get('d-date').value = '2026-12-25';
  elements.get('d-title').value = '';
  elements.get('d-body').value = '';
  elements.get('d-loc').value = '';
  elements.get('d-photos').files = [{ name: 'morning.jpg' }];
  await ctx.submitDiary();
  await new Promise(r => setTimeout(r, 15));
  assert.equal(posted.length, 1);
  assert.equal(posted[0].action, 'addDiary');
  assert.equal(posted[0].payload.body, '');
  assert.equal(posted[0].payload.photos.length, 1);

  // 3. Bodyless + location chip (addDiary)
  ctx.openDiaryModal();
  elements.get('d-date').value = '2026-12-25';
  elements.get('d-title').value = '';
  elements.get('d-body').value = '';
  elements.get('d-photos').files = [];
  ctx.addDiaryLocation('渋谷カフェ', 35.659, 139.701);
  await ctx.submitDiary();
  await new Promise(r => setTimeout(r, 15));
  assert.equal(posted.length, 2);
  assert.equal(posted[1].action, 'addDiary');
  assert.equal(posted[1].payload.body, '');
  assert.equal(posted[1].payload.locations.length, 1);
  assert.equal(posted[1].payload.locations[0].name, '渋谷カフェ');

  // 4. Bodyless + title only (addDiary)
  ctx.openDiaryModal();
  elements.get('d-date').value = '2026-12-25';
  elements.get('d-title').value = 'タイトルのみ日記';
  elements.get('d-body').value = '';
  elements.get('d-photos').files = [];
  await ctx.submitDiary();
  await new Promise(r => setTimeout(r, 15));
  assert.equal(posted.length, 3);
  assert.equal(posted[2].action, 'addDiary');
  assert.equal(posted[2].payload.body, '');
  assert.equal(posted[2].payload.title, 'タイトルのみ日記');

  // 5. Edit existing diary: clear body while keeping existing photo (updateDiary)
  ctx.openEditDiaryModal(2, 200);
  elements.get('d-body').value = '';
  elements.get('d-title').value = '';
  elements.get('d-photos').files = [];
  await ctx.submitDiary();
  await new Promise(r => setTimeout(r, 15));
  assert.equal(posted.length, 4);
  assert.equal(posted[3].action, 'updateDiary');
  assert.equal(posted[3].payload.body, '');

  // 6. Edit existing diary: clear body AND remove its only existing photo -> blocked
  ctx.openEditDiaryModal(2, 200);
  elements.get('d-body').value = '';
  elements.get('d-title').value = '';
  elements.get('d-photos').files = [];
  vm.runInContext(`removedPhotoUrls.add('https://drive.google.com/file/d/exist_file_1/view');`, ctx);
  await ctx.submitDiary();
  await new Promise(r => setTimeout(r, 15));
  assert.equal(posted.length, 4, 'removing all content in edit mode must block save');
  assert.equal(alerts.length, 2);
  assert.equal(alerts[1], '本文、タイトル、写真、場所のいずれかを入力してください');

  // 7. Existing normal diary with body still saves
  ctx.openDiaryModal();
  elements.get('d-date').value = '2026-12-25';
  elements.get('d-title').value = '';
  elements.get('d-body').value = '通常の本文あり日記';
  elements.get('d-photos').files = [];
  await ctx.submitDiary();
  await new Promise(r => setTimeout(r, 15));
  assert.equal(posted.length, 5);
  assert.equal(posted[4].payload.body, '通常の本文あり日記');
});

test('3-87 bodyless diary cards and detail view omit empty body DOM cleanly without undefined/null', () => {
  const { ctx, elements } = createDiaryHarness();

  const photoOnly = {
    row: 11,
    id: 3001,
    date: '2026-12-25',
    weekday: '金',
    time: '08:15',
    title: '',
    body: '',
    location: '',
    locations: [],
    imageCount: 1,
    imageIds: ['fid_photo_1'],
    imageUrls: ['https://drive.google.com/file/d/fid_photo_1/view'],
  };
  const locOnly = {
    row: 12,
    id: 3002,
    date: '2026-12-25',
    weekday: '金',
    time: '09:00',
    title: undefined,
    body: null,
    location: '代々木公園',
    locations: [{ name: '代々木公園', lat: 35.6717, lng: 139.6949 }],
    imageCount: 0,
    imageIds: [],
    imageUrls: [],
  };
  const withBody = {
    row: 13,
    id: 3003,
    date: '2026-12-25',
    weekday: '金',
    time: '10:00',
    title: '散歩',
    body: '天気の良い朝だった',
    location: '',
    locations: [],
    imageCount: 0,
    imageIds: [],
    imageUrls: [],
  };

  // Card rendering: photo-only
  const photoCard = ctx.buildDiaryCardHtml(photoOnly);
  assert.ok(!photoCard.includes('card-summary'), 'photo-only card must omit .card-summary');
  assert.ok(!photoCard.includes('タップして編集'), 'photo-only card must not render placeholder text');
  assert.ok(!photoCard.includes('undefined') && !photoCard.includes('null'), 'must not leak undefined/null');
  assert.ok(photoCard.includes('fid_photo_1'), 'photo-only card must render thumbnail');

  // Card rendering: location-only (with null body & undefined title)
  const locCard = ctx.buildDiaryCardHtml(locOnly);
  assert.ok(!locCard.includes('card-summary'), 'location-only card must omit .card-summary');
  assert.ok(!locCard.includes('undefined') && !locCard.includes('null'), 'must not leak undefined/null');
  assert.ok(locCard.includes('代々木公園'), 'location-only card must render location badge');

  // Card rendering: with body
  const bodyCard = ctx.buildDiaryCardHtml(withBody);
  assert.ok(bodyCard.includes('card-summary'), 'diary with body must render .card-summary');
  assert.ok(bodyCard.includes('天気の良い朝だった'));

  // Detail view: bodyless omits .detail-body
  ctx.renderDiaryDetailView(photoOnly);
  const detailHtml = elements.get('diary-detail-view').innerHTML;
  assert.ok(!detailHtml.includes('detail-body'), 'bodyless detail view must omit .detail-body');
  assert.ok(!detailHtml.includes('（本文なし）'), 'bodyless detail view must not render placeholder box');
  assert.ok(!detailHtml.includes('undefined') && !detailHtml.includes('null'), 'detail view must not leak undefined/null');
  assert.ok(detailHtml.includes('fid_photo_1'), 'bodyless detail view must render photo strip');

  // Detail view: with body still renders .detail-body
  ctx.renderDiaryDetailView(withBody);
  const detailWithBodyHtml = elements.get('diary-detail-view').innerHTML;
  assert.ok(detailWithBodyHtml.includes('detail-body'), 'detail view with body must render .detail-body');
  assert.ok(detailWithBodyHtml.includes('天気の良い朝だった'));

  // Label in index.html no longer has required asterisk *
  const indexHtml = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.ok(indexHtml.includes('<label for="d-body">本文</label>'), 'd-body label must not show required asterisk');
});
