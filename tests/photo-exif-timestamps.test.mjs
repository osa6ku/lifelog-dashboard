import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { loadFrontendContext, loadGasContext } from './helpers/load-scripts.mjs';

/**
 * テスト用の最小 JPEG + APP1(Exif) バイナリを生成するヘルパー（リトルエンディアン II / ビッグエンディアン MM 両対応）。
 * ifd0Tags: [{ tag, str }]
 * subIfdTags: [{ tag, str }]
 */
function buildTestJpegWithExif({ littleEndian = false, ifd0Tags = [], subIfdTags = [], prependApp0 = false } = {}) {
  const writeU16 = (arr, pos, val) => {
    if (littleEndian) {
      arr[pos] = val & 0xff;
      arr[pos + 1] = (val >> 8) & 0xff;
    } else {
      arr[pos] = (val >> 8) & 0xff;
      arr[pos + 1] = val & 0xff;
    }
  };
  const writeU32 = (arr, pos, val) => {
    if (littleEndian) {
      arr[pos] = val & 0xff;
      arr[pos + 1] = (val >> 8) & 0xff;
      arr[pos + 2] = (val >> 16) & 0xff;
      arr[pos + 3] = (val >> 24) & 0xff;
    } else {
      arr[pos] = (val >> 24) & 0xff;
      arr[pos + 1] = (val >> 16) & 0xff;
      arr[pos + 2] = (val >> 8) & 0xff;
      arr[pos + 3] = val & 0xff;
    }
  };

  const hasSub = subIfdTags.length > 0;
  const ifd0Entries = [...ifd0Tags];
  if (hasSub) {
    ifd0Entries.push({ tag: 0x8769, isSubPtr: true });
  }

  const ifd0Offset = 8;
  const ifd0Size = 2 + ifd0Entries.length * 12 + 4;
  const subIfdOffset = hasSub ? (ifd0Offset + ifd0Size) : 0;
  const subIfdSize = hasSub ? (2 + subIfdTags.length * 12 + 4) : 0;
  let dataCursor = ifd0Offset + ifd0Size + subIfdSize;

  const stringPayloads = [];
  const encodeAscii = (s) => {
    const bytes = [];
    for (let i = 0; i < s.length; i++) bytes.push(s.charCodeAt(i) & 0x7f);
    bytes.push(0);
    return bytes;
  };

  const prepEntries = (list) => list.map(item => {
    if (item.isSubPtr) return { tag: 0x8769, type: 4, count: 1, inlineVal: subIfdOffset };
    const ascii = encodeAscii(item.str);
    if (ascii.length <= 4) {
      return { tag: item.tag, type: 2, count: ascii.length, inlineBytes: ascii };
    }
    const off = dataCursor;
    stringPayloads.push({ off, bytes: ascii });
    dataCursor += ascii.length;
    return { tag: item.tag, type: 2, count: ascii.length, offsetVal: off };
  });

  const encIfd0 = prepEntries(ifd0Entries);
  const encSub = prepEntries(subIfdTags);

  const tiff = new Uint8Array(dataCursor);
  tiff[0] = littleEndian ? 0x49 : 0x4d;
  tiff[1] = littleEndian ? 0x49 : 0x4d;
  writeU16(tiff, 2, 0x002a);
  writeU32(tiff, 4, ifd0Offset);

  const writeIfdBlock = (baseOff, entries) => {
    writeU16(tiff, baseOff, entries.length);
    entries.forEach((e, idx) => {
      const ep = baseOff + 2 + idx * 12;
      writeU16(tiff, ep, e.tag);
      writeU16(tiff, ep + 2, e.type);
      writeU32(tiff, ep + 4, e.count);
      if (e.inlineBytes) {
        e.inlineBytes.forEach((b, k) => { tiff[ep + 8 + k] = b; });
      } else if (e.inlineVal !== undefined) {
        writeU32(tiff, ep + 8, e.inlineVal);
      } else {
        writeU32(tiff, ep + 8, e.offsetVal);
      }
    });
  };
  writeIfdBlock(ifd0Offset, encIfd0);
  if (hasSub) writeIfdBlock(subIfdOffset, encSub);
  stringPayloads.forEach(p => {
    p.bytes.forEach((b, k) => { tiff[p.off + k] = b; });
  });

  const app0 = prependApp0
    ? [0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00]
    : [];
  const exifHeader = [0x45, 0x78, 0x69, 0x66, 0x00, 0x00];
  const app1Len = 2 + exifHeader.length + tiff.length;
  const out = new Uint8Array(2 + app0.length + 2 + app1Len + 2);
  let p = 0;
  out[p++] = 0xff; out[p++] = 0xd8; // SOI
  app0.forEach(b => { out[p++] = b; });
  out[p++] = 0xff; out[p++] = 0xe1; // APP1
  out[p++] = (app1Len >> 8) & 0xff;
  out[p++] = app1Len & 0xff;
  exifHeader.forEach(b => { out[p++] = b; });
  out.set(tiff, p);
  p += tiff.length;
  out[p++] = 0xff; out[p++] = 0xd9; // EOI
  return out;
}

test('3-76b PWA EXIF parser: tag priority (0x9003 > 0x9004 > 0x0132), II/MM endianness, OffsetTimeOriginal, pre-resize extraction, fallback, and corrupted binary safety', async () => {
  let canvasEncodedCount = 0;
  const { ctx } = loadFrontendContext({
    extraGlobals: {
      FileReader: class {
        readAsDataURL(file) {
          setTimeout(() => {
            if (this.onload) this.onload({ target: { result: file._dataUrl || 'data:image/jpeg;base64,AAAA' } });
          }, 0);
        }
        readAsArrayBuffer(file) {
          setTimeout(() => {
            if (this.onload) this.onload({ target: { result: file._buf || null } });
          }, 0);
        }
      },
      Image: class {
        set src(_v) {
          this.width = 2400;
          this.height = 1800;
          setTimeout(() => { if (this.onload) this.onload(); }, 0);
        }
      },
    },
  });
  ctx.document.createElement = (tag) => {
    if (tag === 'canvas') {
      return {
        width: 0,
        height: 0,
        getContext: () => ({ drawImage() {} }),
        toDataURL: () => {
          canvasEncodedCount++;
          // Canvas output strips all EXIF
          return 'data:image/jpeg;base64,STRIPPED_CANVAS_JPG';
        },
      };
    }
    return {};
  };

  // 1. Big-Endian (MM) + APP0 JFIF + all 3 date tags -> DateTimeOriginal (0x9003) wins
  const jpegMM = buildTestJpegWithExif({
    littleEndian: false,
    prependApp0: true,
    ifd0Tags: [{ tag: 0x0132, str: '2026:12:06 18:00:00' }],
    subIfdTags: [
      { tag: 0x9004, str: '2026:12:06 14:30:00' },
      { tag: 0x9003, str: '2026:12:06 10:45:12' },
    ],
  });
  const tsMM = ctx.parseJpegExifTimestamp(jpegMM);
  assert.equal(tsMM, new Date(2026, 11, 6, 10, 45, 12).getTime());

  // 2. Little-Endian (II) + no 0x9003 -> DateTimeDigitized (0x9004) wins over 0x0132
  const jpegII = buildTestJpegWithExif({
    littleEndian: true,
    ifd0Tags: [{ tag: 0x0132, str: '2026:12:06 19:00:00' }],
    subIfdTags: [{ tag: 0x9004, str: '2026:12:06 12:15:30' }],
  });
  const tsII = ctx.parseJpegExifTimestamp(jpegII);
  assert.equal(tsII, new Date(2026, 11, 6, 12, 15, 30).getTime());

  // 3. Only DateTime (0x0132) in IFD0 -> falls back to 0x0132
  const jpegIfd0Only = buildTestJpegWithExif({
    littleEndian: true,
    ifd0Tags: [{ tag: 0x0132, str: '2026:12:06 08:05:09' }],
    subIfdTags: [],
  });
  assert.equal(ctx.parseJpegExifTimestamp(jpegIfd0Only), new Date(2026, 11, 6, 8, 5, 9).getTime());

  // 4. OffsetTimeOriginal (0x9011) respected when present (e.g. UTC+00:00 vs +09:00)
  const jpegWithOffset = buildTestJpegWithExif({
    littleEndian: false,
    subIfdTags: [
      { tag: 0x9003, str: '2026:12:06 01:45:12' },
      { tag: 0x9011, str: '+00:00' },
    ],
  });
  assert.equal(ctx.parseJpegExifTimestamp(jpegWithOffset), Date.parse('2026-12-06T01:45:12Z'));

  // 5. Resize pipeline extracts EXIF from original File BEFORE Canvas strips EXIF
  const lastModFallback = new Date(2026, 11, 6, 22, 0, 0).getTime();
  const mockJpegFile = {
    name: 'IMG_3001.JPG',
    lastModified: lastModFallback,
    slice: () => ({ arrayBuffer: async () => jpegMM.buffer }),
  };
  const resized = await ctx.resizeImageToJpgBase64(mockJpegFile, 1200, 0.8);
  assert.equal(canvasEncodedCount, 1);
  assert.equal(resized.base64, 'STRIPPED_CANVAS_JPG');
  assert.equal(resized.ts, new Date(2026, 11, 6, 10, 45, 12).getTime()); // EXIF preserved, NOT lastModified!

  // 6. PNG / WebP / HEIC / EXIF-less JPEG / 0000:00:00 -> falls back to file.lastModified without throwing
  const pngHeader = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const zeroDateJpeg = buildTestJpegWithExif({
    littleEndian: false,
    subIfdTags: [{ tag: 0x9003, str: '0000:00:00 00:00:00' }],
  });
  assert.equal(ctx.parseJpegExifTimestamp(pngHeader), null);
  assert.equal(ctx.parseJpegExifTimestamp(zeroDateJpeg), null);

  const mockPngFile = {
    name: 'screen.png',
    lastModified: lastModFallback,
    slice: () => ({ arrayBuffer: async () => pngHeader.buffer }),
  };
  const resizedPng = await ctx.resizeImageToJpgBase64(mockPngFile, 1200, 0.8);
  assert.equal(resizedPng.ts, lastModFallback);

  // 7. Corrupted / truncated binary resilience -> never throws, falls back to file.lastModified (or null)
  const truncatedExif = jpegMM.slice(0, 19);
  const badPointerJpeg = new Uint8Array([
    0xff, 0xd8, 0xff, 0xe1, 0x00, 0x14,
    0x45, 0x78, 0x69, 0x66, 0x00, 0x00,
    0x4d, 0x4d, 0x00, 0x2a, 0x7f, 0xff, 0xff, 0xff, // huge out-of-bounds IFD0 offset
    0xff, 0xd9,
  ]);
  assert.equal(ctx.parseJpegExifTimestamp(truncatedExif), null);
  assert.equal(ctx.parseJpegExifTimestamp(badPointerJpeg), null);
  assert.equal(ctx.parseJpegExifTimestamp(new Uint8Array([0xff])), null);
  assert.equal(ctx.parseJpegExifTimestamp(null), null);

  const corruptFileNoMod = {
    name: 'corrupt.jpg',
    lastModified: 0,
    slice: () => ({ arrayBuffer: async () => badPointerJpeg.buffer }),
  };
  const fallbackNull = await ctx.extractPhotoTimestampFromFile(corruptFileNoMod);
  assert.equal(fallbackNull, null);
});

test('3-76b GAS @51 imageTimestamps: dynamic col, add/update/upload paths, partial delete index sync, legacy null padding, and dry-run/backup backfill', () => {
  const rows = [
    ['ID', '日付', '曜日', '時刻', 'タイトル', '本文', '場所', '画像数', '画像名', '画像URL', '画像', 'DocURL', 'ステータス'],
    [
      1, '2026-12-01', '火', '09:00', '過去日記(imageTimestamps未設定)', '既存本文', '',
      2,
      '2026-12-01_old1.jpg\n2026-12-01_old2.jpg',
      'https://drive.google.com/file/d/old_id_1/view\nhttps://drive.google.com/file/d/old_id_2/view',
      '=IMAGE("https://drive.google.com/uc?export=view&id=old_id_1")', '', 'imported',
    ],
  ];
  const numberFormats = new Map();
  const backupSheets = [];

  const mockSheet = {
    copyTo() {
      const snap = JSON.parse(JSON.stringify(rows));
      const copied = {
        name: '',
        rows: snap,
        setName(n) { this.name = n; },
      };
      backupSheets.push(copied);
      return copied;
    },
    getLastRow: () => rows.length,
    getLastColumn: () => rows[0].length,
    getRange(row, col, numRows = 1, numCols = 1) {
      return {
        getValue: () => (rows[row - 1] ? rows[row - 1][col - 1] ?? '' : ''),
        getDisplayValue: () => String(rows[row - 1] ? rows[row - 1][col - 1] ?? '' : ''),
        getDisplayValues() {
          const out = [];
          for (let r = 0; r < numRows; r++) {
            out.push([String((rows[row - 1 + r] && rows[row - 1 + r][col - 1]) || '')]);
          }
          return out;
        },
        getValues() {
          const out = [];
          for (let r = 0; r < numRows; r++) {
            const line = rows[row - 1 + r] || [];
            const slice = [];
            for (let c = 0; c < numCols; c++) slice.push(line[col - 1 + c] ?? '');
            out.push(slice);
          }
          return out;
        },
        setValue(v) {
          while (!rows[row - 1]) rows.push([]);
          while (rows[row - 1].length < col) rows[row - 1].push('');
          rows[row - 1][col - 1] = v;
        },
        setValues(vals) {
          for (let r = 0; r < vals.length; r++) {
            while (!rows[row - 1 + r]) rows.push([]);
            for (let c = 0; c < vals[r].length; c++) {
              while (rows[row - 1 + r].length < col - 1 + c + 1) rows[row - 1 + r].push('');
              rows[row - 1 + r][col - 1 + c] = vals[r][c];
            }
          }
        },
        setNumberFormat(fmt) {
          numberFormats.set(`${row}:${col}`, fmt);
        },
      };
    },
  };

  let fileSeq = 10;
  const driveExifBlobs = new Map();
  const sampleExifBytes = Array.from(buildTestJpegWithExif({
    littleEndian: false,
    subIfdTags: [{ tag: 0x9003, str: '2026:12:01 12:34:56' }],
  }));
  driveExifBlobs.set('old_id_1', sampleExifBytes); // old_id_1 has EXIF
  driveExifBlobs.set('old_id_2', [0xff, 0xd8, 0xff, 0xd9]); // old_id_2 has NO EXIF

  const { ctx } = loadGasContext({
    extraGlobals: {
      Utilities: {
        formatDate: (_d, _tz, fmt) => {
          if (fmt === 'yyyy-MM-dd') return '2026-12-06';
          if (fmt === 'HH:mm') return '15:00';
          if (fmt === 'yyyyMMdd_HHmm') return '20261206_1500';
          return '2026-12-06 15:00:00';
        },
        base64Decode: (s) => s,
        newBlob: (bytes, mime, name) => ({ bytes, mime, name }),
      },
      SpreadsheetApp: {
        openById: () => ({
          getSpreadsheetTimeZone: () => 'Asia/Tokyo',
          getSheetByName: (name) => (name === '日記DB' ? mockSheet : null),
        }),
      },
      DriveApp: {
        getFolderById: () => ({
          getFoldersByName: () => ({
            hasNext: () => true,
            next: () => ({
              createFile: () => {
                const id = `new_fid_${fileSeq++}`;
                return { getId: () => id };
              },
            }),
          }),
        }),
        getFileById: (fid) => ({
          getBlob: () => ({
            getBytes: () => driveExifBlobs.get(fid) || [],
          }),
        }),
      },
    },
  });

  // 1) Legacy row via ?api=diary returns imageTimestamps: [] (backward compatible)
  const initialList = ctx.queryDiaryEntries_({});
  assert.equal(initialList.ok, true);
  assert.deepEqual(Array.from(initialList.entries[0].imageTimestamps), []);

  // 2) uploadDiaryPhotoAction + addDiaryEntry with 3 photos (preUploaded + photos with ts + photo without ts)
  const preUp = ctx.uploadDiaryPhotoAction({
    date: '2026-12-06',
    clientRequestId: 'up_ts_1',
    photo: { name: 'p_pre.jpg', base64: 'AAA', ts: Date.parse('2026-12-06T14:20:30+09:00') },
  });
  assert.equal(preUp.ok, true);
  assert.equal(preUp.ts, '2026-12-06 14:20:30');

  const addRes = ctx.addDiaryEntry({
    date: '2026-12-06',
    time: '15:00',
    title: '3枚テスト',
    body: '本文',
    uploadedPhotos: [preUp],
    photos: [
      { name: 'p_unknown.jpg', base64: 'BBB', ts: null },
      { name: 'p_morning.jpg', base64: 'CCC', ts: '2026-12-06 10:45:12' },
    ],
  });
  assert.equal(addRes.ok, true);
  const imgTsCol = rows[0].indexOf('画像撮影日時JSON') + 1;
  assert.ok(imgTsCol > 13);
  assert.equal(numberFormats.get(`${addRes.row}:${imgTsCol}`), '@');
  // preUp first, then sorted photos (10:45:12 > null)
  assert.deepEqual(Array.from(addRes.entry.imageIds), ['new_fid_10', 'new_fid_11', 'new_fid_12']);
  assert.deepEqual(
    Array.from(addRes.entry.imageTimestamps),
    ['2026-12-06 14:20:30', '2026-12-06 10:45:12', null]
  );
  // Existing row 2 was NOT altered when header was added
  assert.equal(rows[1][imgTsCol - 1] || '', '');

  // 3) Partial photo deletion on row 3: remove middle photo (new_fid_11) -> index 1 removed from BOTH imageIds & imageTimestamps
  const delMiddle = ctx.updateDiaryEntry({
    row: addRes.row,
    id: addRes.id,
    removeUrls: ['https://drive.google.com/file/d/new_fid_11/view'],
  });
  assert.equal(delMiddle.ok, true);
  assert.deepEqual(Array.from(delMiddle.entry.imageIds), ['new_fid_10', 'new_fid_12']);
  assert.deepEqual(Array.from(delMiddle.entry.imageTimestamps), ['2026-12-06 14:20:30', null]);

  // 4) Backfill dry-run on legacy row 2: no writes, no backup sheet created, detects old_id_1 EXIF & old_id_2 null
  const dryRes = ctx.backfillDiaryPhotoExifTimestamps({ dryRun: true, startRow: 2, limitRows: 10 });
  assert.equal(dryRes.ok, true);
  assert.equal(dryRes.dryRun, true);
  assert.equal(dryRes.targetRowCount, 1);
  assert.equal(dryRes.matchedPhotoCount, 1);
  assert.deepEqual(Array.from(dryRes.samples[0].imageTimestamps), ['2026-12-01 12:34:56', null]);
  assert.equal(backupSheets.length, 0);
  assert.equal(rows[1][imgTsCol - 1] || '', '');

  // 5) Appending a new photo to legacy row 2 (while imageTimestamps is still blank!) -> pads existing 2 photos with null and aligns 1-to-1 with imageIds
  const appendLegacy = ctx.updateDiaryEntry({
    row: 2,
    id: 1,
    photos: [{ name: 'added.jpg', base64: 'DDD', ts: '2026-12-01 18:30:00' }],
  });
  assert.equal(appendLegacy.ok, true);
  assert.deepEqual(Array.from(appendLegacy.entry.imageIds), ['new_fid_13', 'old_id_1', 'old_id_2']);
  assert.deepEqual(Array.from(appendLegacy.entry.imageTimestamps), ['2026-12-01 18:30:00', null, null]);
  assert.equal(appendLegacy.entry.imageIds.length, appendLegacy.entry.imageTimestamps.length);

  // 6) batchBackfillDiaryImageTimestamps with dryRun:false + confirmWrite:true creates backup sheet before writing
  rows[1][imgTsCol - 1] = ''; // reset row 2 to test confirmed backfill write
  rows[1][9] = 'https://drive.google.com/file/d/old_id_1/view\nhttps://drive.google.com/file/d/old_id_2/view';
  const applyBackfill = ctx.batchBackfillDiaryImageTimestamps({
    dryRun: false,
    confirmWrite: true,
    updates: [{
      row: 2,
      id: 1,
      expectedImageIds: ['old_id_1', 'old_id_2'],
      imageTimestamps: ['2026-12-01 12:34:56', null],
    }],
  });
  assert.equal(applyBackfill.ok, true);
  assert.equal(applyBackfill.dryRun, false);
  assert.equal(applyBackfill.updatedCount, 1);
  assert.equal(backupSheets.length, 1);
  assert.equal(backupSheets[0].name, '日記DB_exif_backup_20261206_1500');
  assert.equal(rows[1][imgTsCol - 1], '["2026-12-01 12:34:56",null]');
});

test('3-76b Offline queue ts retention + ?api=diary imageTimestamps -> 3-76 Route Timeline thumbnails & #modal-image launch', async () => {
  let navigatorOnline = false;
  const posted = [];
  const exifLunchTs = new Date(2026, 11, 6, 12, 20, 15).getTime();

  const { ctx } = loadFrontendContext({
    extraGlobals: {
      IntersectionObserver: class { observe() {} disconnect() {} },
      navigator: { get onLine() { return navigatorOnline; } },
      L: {
        map() {
          return {
            setView() { return this; },
            fitBounds() { return this; },
            invalidateSize() {},
            remove() {},
          };
        },
        tileLayer() { return { on() { return this; }, addTo() { return this; } }; },
        divIcon: (o) => o,
        marker() { return { on() { return this; }, bindPopup() { return this; }, addTo() { return this; }, openPopup() {} }; },
        polyline() { return { addTo() { return this; } }; },
        latLngBounds: () => ({}),
      },
      fetch: async (url, opts) => {
        if (!navigatorOnline) throw new Error('Failed to fetch');
        const body = opts && opts.body ? JSON.parse(opts.body) : null;
        if (body) {
          posted.push(body);
          if (body.action === 'uploadDiaryPhoto') {
            const index = posted.filter(x => x.action === 'uploadDiaryPhoto').length;
            return {
              ok: true,
              text: async () => JSON.stringify({
                ok: true,
                fileId: `drv_photo_${index}`,
                name: body.payload.photo.name,
                url: `https://drive.google.com/file/d/drv_photo_${index}/view`,
                ts: body.payload.photo.ts ? '2026-12-06 12:20:15' : null,
              }),
            };
          }
          if (body.action === 'addDiary') {
            const up = body.payload.uploadedPhotos || [];
            return {
              ok: true,
              text: async () => JSON.stringify({
                ok: true,
                entry: {
                  row: 88,
                  id: 88,
                  date: '2026-12-06',
                  weekday: '日',
                  time: '20:00',
                  title: body.payload.title,
                  body: body.payload.body,
                  locations: body.payload.locations,
                  imageCount: up.length,
                  imageIds: up.map(p => p.fileId),
                  imageUrls: up.map(p => p.url),
                  imageTimestamps: up.map(p => p.ts),
                  updatedAt: '2026-12-06 20:00:00',
                },
              }),
            };
          }
        }
        return { ok: true, text: async () => JSON.stringify({ ok: true, dataUrl: 'data:image/jpeg;base64,THUMB' }) };
      },
    },
  });

  ctx.resetOfflineStoreForTest();
  ctx.document.getElementById('diary-list').querySelectorAll = () => [];
  ctx.document.getElementById('route-timeline-list').querySelectorAll = () => [];

  // 1) Store 2 photos in IndexedDB while offline: 1 with EXIF ts, 1 with null ts
  const stored = await ctx.storeOfflinePhotosForQueue('q_exif_1', [
    { name: 'lunch.jpg', base64: 'AAAA', ts: exifLunchTs },
    { name: 'unknown.png', base64: 'BBBB', ts: null },
  ]);
  assert.equal(stored.ok, true);
  const locations = [
    { name: '自宅', lat: 35.70, lng: 139.77, time: '09:00' },
    { name: '浅草ランチ店', lat: 35.71, lng: 139.79, time: '12:00' },
    { name: 'カフェ', lat: 35.72, lng: 139.80, time: '14:00' },
  ];
  await ctx.enqueueOfflineOperation({
    queueId: 'q_exif_1',
    kind: 'diary',
    action: 'addDiary',
    localTempId: 'temp-exif-1',
    payload: {
      date: '2026-12-06',
      title: '浅草さんぽ',
      body: 'ランチとカフェ',
      locations,
      photos: [],
    },
    photoIds: stored.photoIds,
    optimisticEntry: { row: 0, id: 'temp-exif-1', date: '2026-12-06', title: '浅草さんぽ', body: 'ランチとカフェ', locations },
  });

  // 2) Reconnect online -> flushOfflineQueue sends ts in uploadDiaryPhoto AND passes ts in uploadedPhotos to addDiary
  navigatorOnline = true;
  const flushed = await ctx.flushOfflineQueue();
  assert.equal(flushed.ok, true);
  assert.equal(posted[0].action, 'uploadDiaryPhoto');
  assert.equal(posted[0].payload.photo.ts, exifLunchTs);
  assert.equal(posted[1].action, 'uploadDiaryPhoto');
  assert.equal(posted[1].payload.photo.ts, null);
  assert.equal(posted[2].action, 'addDiary');
  assert.deepEqual(
    posted[2].payload.uploadedPhotos.map(p => p.ts),
    ['2026-12-06 12:20:15', null]
  );

  // 3) Saved entry in diaryData now has GAS @51 string imageTimestamps ["2026-12-06 12:20:15", null]
  const saved = vm.runInContext('diaryData.find(d => d.id === 88)', ctx);
  assert.ok(saved);
  assert.deepEqual(Array.from(saved.imageTimestamps), ['2026-12-06 12:20:15', null]);

  // 4) Open 3-76 Route Timeline modal -> drv_photo_1 (12:20:15) attaches to step 2 (12:00 浅草ランチ店), drv_photo_2 (null) is NOT attached
  assert.equal(ctx.openRouteTimelineByDiary(88, 88), true);
  const step1Idx = ctx.document.getElementById('route-timeline-list').innerHTML.indexOf('id="route-tl-row-1"');
  const step2Idx = ctx.document.getElementById('route-timeline-list').innerHTML.indexOf('id="route-tl-row-2"');
  const step3Idx = ctx.document.getElementById('route-timeline-list').innerHTML.indexOf('id="route-tl-row-3"');
  const html = ctx.document.getElementById('route-timeline-list').innerHTML;
  const step2Html = html.slice(step2Idx, step3Idx);
  assert.equal(html.slice(step1Idx, step2Idx).includes('drv_photo_'), false);
  assert.equal(step2Html.includes('data-file-id="drv_photo_1"'), true);
  assert.equal(html.includes('data-file-id="drv_photo_2"'), false);

  // 5) Tap thumbnail on timeline row -> opens #modal-image at drv_photo_1
  ctx.openRouteTimelinePhoto('drv_photo_1', 'https://drive.google.com/file/d/drv_photo_1/view');
  assert.equal(ctx.document.getElementById('modal-image').classList.contains('open'), true);
  assert.equal(vm.runInContext('imageGalleryState.items[imageGalleryState.index].fileId', ctx), 'drv_photo_1');
});
