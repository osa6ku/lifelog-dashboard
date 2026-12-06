#!/usr/bin/env node
/**
 * 3-76b: 過去写真EXIF撮影時刻バックフィルスクリプト（デフォルト: 読み取り専用 --dry-run）
 *
 * 【仕様・安全設計】
 * - JPEGバイナリ内のEXIF（DateTimeOriginal 0x9003 → DateTimeDigitized 0x9004 → DateTime 0x0132）
 *   が残存している写真のみを対象とし、EXIFなし写真は null で埋めて imageIds と 1対1 で長さを揃える。
 * - Driveの作成日時・更新日時やローカルファイル mtime/ctime は一切使用しない。
 * - デフォルトは --dry-run（読み取り専用）であり、本番スプレッドシートへは一切書き込まない。
 * - 本人承認後に本番書き込みを実行する場合のみ `--apply --confirm` を明示指定する
 *   （GAS側で事前に `日記DB_exif_backup_YYYYMMDD_HHMM` バックアップシートを自動作成してから反映）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const DEFAULT_SS_ID = '1_UnbcNhxtEkV7vLagxreIeyELbY3NBLU5bS8pp4YQ1A';
const DEFAULT_GAS_URL = 'https://script.google.com/macros/s/AKfycbxLecFd_9FWeR-2w2ThU5SYS7es-0IVKODoLWYgDJGfsoiQzsSRF9IFMAhtZTPl17CDKw/exec';
const DEFAULT_IMAGES_DIR = '/Users/kuwakiosamu/Library/CloudStorage/GoogleDrive-kamepapa@gmail.com/マイドライブ/ライフログ/journal_images';

function formatEpochMsToJstStr(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return null;
  const jst = new Date(ms + 9 * 3600 * 1000);
  if (Number.isNaN(jst.getTime())) return null;
  const yyyy = jst.getUTCFullYear();
  const mo = String(jst.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(jst.getUTCDate()).padStart(2, '0');
  const hh = String(jst.getUTCHours()).padStart(2, '0');
  const mi = String(jst.getUTCMinutes()).padStart(2, '0');
  const ss = String(jst.getUTCSeconds()).padStart(2, '0');
  return `${yyyy}-${mo}-${dd} ${hh}:${mi}:${ss}`;
}

function normalizeExifCandidate(rawDt, rawOff) {
  const s = String(rawDt || '').replace(/\0+$/, '').trim();
  const m = s.match(/^(\d{4})[:\-/](\d{2})[:\-/](\d{2})[ T](\d{2}):(\d{2}):(\d{2})/);
  if (!m) return null;
  const yyyy = Number(m[1]);
  const mo = Number(m[2]);
  const dd = Number(m[3]);
  const hh = Number(m[4]);
  const mi = Number(m[5]);
  const ss = Number(m[6]);
  if (yyyy < 1900 || yyyy > 2100 || mo < 1 || mo > 12 || dd < 1 || dd > 31) return null;
  if (hh > 23 || mi > 59 || ss > 59) return null;
  const cal = new Date(Date.UTC(yyyy, mo - 1, dd));
  if (cal.getUTCFullYear() !== yyyy || cal.getUTCMonth() !== mo - 1 || cal.getUTCDate() !== dd) return null;

  const off = String(rawOff || '').trim();
  if (/^(?:Z|[+-]\d{2}:?\d{2})$/i.test(off)) {
    const normOff = /^Z$/i.test(off) ? 'Z' : (off.includes(':') ? off : `${off.slice(0, 3)}:${off.slice(3)}`);
    const parsed = Date.parse(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}${normOff}`);
    if (Number.isFinite(parsed) && parsed > 0) return formatEpochMsToJstStr(parsed);
  }
  return `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}:${m[6]}`;
}

export function extractJpegExifJstString(buf) {
  if (!buf || buf.length < 4) return null;
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (view.getUint16(0, false) !== 0xffd8) return null;

  let offset = 2;
  while (offset + 4 <= view.byteLength) {
    if (view.getUint8(offset) !== 0xff) break;
    while (offset < view.byteLength && view.getUint8(offset) === 0xff) offset++;
    if (offset >= view.byteLength) break;
    const marker = view.getUint8(offset);
    offset++;
    if (marker === 0x00 || marker === 0xd9 || marker === 0xda) break;
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (offset + 2 > view.byteLength) break;
    const segLen = view.getUint16(offset, false);
    if (segLen < 2) break;
    const segDataStart = offset + 2;
    const segEnd = offset + segLen;
    if (segEnd > view.byteLength) break;

    if (marker === 0xe1 && segLen >= 16 &&
        view.getUint8(segDataStart) === 0x45 && view.getUint8(segDataStart + 1) === 0x78 &&
        view.getUint8(segDataStart + 2) === 0x69 && view.getUint8(segDataStart + 3) === 0x66 &&
        view.getUint8(segDataStart + 4) === 0x00 && view.getUint8(segDataStart + 5) === 0x00) {
      const tiffStart = segDataStart + 6;
      if (tiffStart + 8 <= segEnd) {
        const bo = view.getUint16(tiffStart, false);
        if (bo === 0x4949 || bo === 0x4d4d) {
          const le = bo === 0x4949;
          if (view.getUint16(tiffStart + 2, le) === 0x002a) {
            const readIfd = (relOff) => {
              if (relOff < 8 || tiffStart + relOff + 2 > segEnd) return {};
              const cnt = Math.min(view.getUint16(tiffStart + relOff, le), 512);
              const tags = {};
              for (let i = 0; i < cnt; i++) {
                const ep = tiffStart + relOff + 2 + i * 12;
                if (ep + 12 > segEnd) break;
                const tag = view.getUint16(ep, le);
                const typ = view.getUint16(ep + 2, le);
                const c = view.getUint32(ep + 4, le);
                if (typ === 2 && c > 0 && c <= 64) {
                  const vp = c <= 4 ? (ep + 8) : (tiffStart + view.getUint32(ep + 8, le));
                  if (vp >= tiffStart && vp + c <= segEnd) {
                    let s = '';
                    for (let k = 0; k < c; k++) {
                      const ch = view.getUint8(vp + k);
                      if (ch === 0) break;
                      if (ch >= 0x20 && ch <= 0x7e) s += String.fromCharCode(ch);
                    }
                    if (s.trim()) tags[tag] = s.trim();
                  }
                } else if (tag === 0x8769 && c === 1) {
                  tags[tag] = typ === 3 ? view.getUint16(ep + 8, le) : view.getUint32(ep + 8, le);
                }
              }
              return tags;
            };
            const ifd0 = readIfd(view.getUint32(tiffStart + 4, le));
            const sub = typeof ifd0[0x8769] === 'number' ? readIfd(ifd0[0x8769]) : {};
            const c1 = normalizeExifCandidate(sub[0x9003] || ifd0[0x9003], sub[0x9011] || sub[0x9010]);
            if (c1) return c1;
            const c2 = normalizeExifCandidate(sub[0x9004] || ifd0[0x9004], sub[0x9012] || sub[0x9010]);
            if (c2) return c2;
            const c3 = normalizeExifCandidate(ifd0[0x0132] || sub[0x0132], sub[0x9010] || sub[0x9011]);
            if (c3) return c3;
          }
        }
      }
    }
    offset = segEnd;
  }
  return null;
}

async function main() {
  const args = process.argv.slice(2);
  const isApply = args.includes('--apply') && args.includes('--confirm');
  const dryRun = !isApply;
  const ssId = process.env.DIARY_SS_ID || DEFAULT_SS_ID;
  const gasUrl = process.env.GAS_URL || DEFAULT_GAS_URL;
  const imagesDir = process.env.JOURNAL_IMAGES_DIR || DEFAULT_IMAGES_DIR;

  const rawJson = execFileSync('gsheets', ['readonly', 'read', ssId, '日記DB!A1:Z5000', '--json'], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  const rows = JSON.parse(rawJson);
  const headers = (rows[0] || []).map(h => String(h || '').trim());
  const imgTsColIdx = headers.indexOf('画像撮影日時JSON');

  let totalPhotoRows = 0;
  let totalPhotos = 0;
  let matchedPhotos = 0;
  const updates = [];

  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    const rowNum = i + 1;
    const existingRaw = imgTsColIdx >= 0 ? String(r[imgTsColIdx] || '').trim() : '';
    if (existingRaw) continue;

    const dateStr = String(r[1] || '').slice(0, 10);
    const names = String(r[8] || '').split('\n').map(s => s.trim()).filter(Boolean);
    const urls = String(r[9] || '').split('\n').map(s => s.trim()).filter(Boolean);
    const imageIds = urls.map(u => {
      const m = u.match(/\/d\/([^/]+)/);
      return m ? m[1] : '';
    }).filter(Boolean);
    if (imageIds.length === 0) continue;
    totalPhotoRows++;
    totalPhotos += imageIds.length;

    const ym = dateStr.slice(0, 7);
    const imageTimestamps = imageIds.map((_, idx) => {
      const nm = names[idx] || '';
      if (!nm) return null;
      const filePath = path.join(imagesDir, ym, nm);
      if (!fs.existsSync(filePath)) return null;
      const fd = fs.openSync(filePath, 'r');
      try {
        const head = Buffer.alloc(Math.min(524288, fs.fstatSync(fd).size));
        fs.readSync(fd, head, 0, head.length, 0);
        return extractJpegExifJstString(head);
      } finally {
        fs.closeSync(fd);
      }
    });

    const hitCount = imageTimestamps.filter(Boolean).length;
    if (hitCount > 0) {
      matchedPhotos += hitCount;
      updates.push({
        row: rowNum,
        id: r[0],
        date: dateStr,
        title: String(r[4] || '').slice(0, 30),
        expectedImageIds: imageIds,
        imageTimestamps,
      });
    }
  }

  console.log(JSON.stringify({
    mode: dryRun ? 'DRY_RUN (no spreadsheet writes)' : 'APPLY (with backup sheet)',
    totalDiaryRows: rows.length - 1,
    scannedPhotoRows: totalPhotoRows,
    scannedPhotos: totalPhotos,
    targetRowCount: updates.length,
    matchedExifPhotoCount: matchedPhotos,
    samples: updates.slice(0, 10),
  }, null, 2));

  if (dryRun) {
    console.log('\n[DRY-RUN 完了] 本番スプレッドシートへの書き込みは行っていません。');
    console.log('承認後に反映する場合は `node scripts/backfill-photo-exif.mjs --apply --confirm` を実行してください。');
    return;
  }

  const res = await fetch(gasUrl, {
    method: 'POST',
    redirect: 'follow',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({
      action: 'batchBackfillDiaryImageTimestamps',
      payload: {
        dryRun: false,
        confirmWrite: true,
        updates,
      },
    }),
  });
  const out = await res.json();
  console.log('\n[APPLY 結果]', JSON.stringify(out, null, 2));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
