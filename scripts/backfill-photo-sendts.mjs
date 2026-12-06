#!/usr/bin/env node
/**
 * 3-76c: 送信時刻ベース補完バックフィルスクリプト（デフォルト: 読み取り専用 --dry-run）
 *
 * 【仕様・安全設計】
 * - 外部入力ファイル（--input <CSV/JSON>、未指定時は Drive フォルダ「ライフログ」内の棚卸しリスト）のみを入力とする。
 * - エントリ 3933（2026-12-02）の写真インデックス [2], [3] はコード側のハード除外ガードで確実にブロックする。
 * - 既存の「画像撮影日時JSON」の null スロットにのみ書き込み、既に値が入っているスロットは絶対に上書きしない。
 * - デフォルトは --dry-run（本番シート非書き込み）。本番反映は本人承認後に `--apply --confirm` で実行し、
 *   GAS側でバックアップシート `日記DB_sendts_backup_YYYYMMDD_HHMM` を自動作成してから反映する。
 */
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';

const DEFAULT_SS_ID = '1_UnbcNhxtEkV7vLagxreIeyELbY3NBLU5bS8pp4YQ1A';
const DEFAULT_GAS_URL = 'https://script.google.com/macros/s/AKfycbxLecFd_9FWeR-2w2ThU5SYS7es-0IVKODoLWYgDJGfsoiQzsSRF9IFMAhtZTPl17CDKw/exec';
const DEFAULT_INPUT_JSON = '/Users/kuwakiosamu/Library/CloudStorage/GoogleDrive-kamepapa@gmail.com/マイドライブ/ライフログ/3-76c_送信時刻棚卸しリスト.json';
const DEFAULT_INPUT_CSV = '/Users/kuwakiosamu/Library/CloudStorage/GoogleDrive-kamepapa@gmail.com/マイドライブ/ライフログ/3-76c_送信時刻棚卸しリスト.csv';

const HARD_EXCLUDED_ENTRY_SLOTS = new Map([
  ['3933', new Set([2, 3])],
]);

export function isHardExcludedSendTsItem(entryId, photoIndex) {
  const idStr = String(entryId ?? '').trim();
  const idx = Number(photoIndex);
  const set = HARD_EXCLUDED_ENTRY_SLOTS.get(idStr);
  return Boolean(set && Number.isInteger(idx) && set.has(idx));
}

export function normalizeSendTimestampToJst(rawTime, entryDate) {
  const s = String(rawTime ?? '').trim();
  if (!s) return null;

  // YYYY-MM-DD HH:MM(:SS) or YYYY/MM/DD HH:MM(:SS)
  const full = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (full) {
    const yyyy = Number(full[1]);
    const mo = Number(full[2]);
    const dd = Number(full[3]);
    const hh = Number(full[4]);
    const mi = Number(full[5]);
    const ss = full[6] !== undefined ? Number(full[6]) : 0;
    if (mo < 1 || mo > 12 || dd < 1 || dd > 31 || hh > 23 || mi > 59 || ss > 59) return null;
    const cal = new Date(Date.UTC(yyyy, mo - 1, dd));
    if (cal.getUTCFullYear() !== yyyy || cal.getUTCMonth() !== mo - 1 || cal.getUTCDate() !== dd) return null;
    return `${String(yyyy).padStart(4, '0')}-${String(mo).padStart(2, '0')}-${String(dd).padStart(2, '0')} ${String(hh).padStart(2, '0')}:${String(mi).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
  }

  // HH:MM or HH:MM:SS -> combine with entryDate (YYYY-MM-DD)
  const hm = s.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  const datePart = String(entryDate ?? '').trim().slice(0, 10);
  if (hm && /^\d{4}-\d{2}-\d{2}$/.test(datePart)) {
    const hh = Number(hm[1]);
    const mi = Number(hm[2]);
    const ss = hm[3] !== undefined ? Number(hm[3]) : 0;
    if (hh > 23 || mi > 59 || ss > 59) return null;
    return `${datePart} ${String(hh).padStart(2, '0')}:${String(mi).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
  }

  return null;
}

function parseCsvLine(line) {
  const cols = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      cols.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  cols.push(cur);
  return cols;
}

export function parseSendTsInventoryInput(rawText, filePathHint = '') {
  const trimmed = String(rawText || '').trim();
  if (!trimmed) return [];
  if (filePathHint.toLowerCase().endsWith('.json') || trimmed.startsWith('[')) {
    const parsed = JSON.parse(trimmed);
    return Array.isArray(parsed) ? parsed : [];
  }
  const lines = trimmed.split(/\r?\n/).filter(Boolean);
  if (lines.length < 2) return [];
  const headers = parseCsvLine(lines[0]).map(h => h.trim());
  const out = [];
  for (let i = 1; i < lines.length; i++) {
    const vals = parseCsvLine(lines[i]);
    const obj = {};
    headers.forEach((h, idx) => {
      obj[h] = vals[idx] !== undefined ? vals[idx] : '';
    });
    out.push(obj);
  }
  return out;
}

function parseExistingTimestampsCell(raw, expectedLen) {
  const out = new Array(expectedLen).fill(null);
  if (!raw) return out;
  try {
    const parsed = JSON.parse(String(raw));
    if (Array.isArray(parsed)) {
      for (let i = 0; i < expectedLen; i++) {
        const v = parsed[i];
        out[i] = (v !== null && v !== undefined && String(v).trim() !== '') ? String(v).trim() : null;
      }
    }
  } catch (_) { /* ignore */ }
  return out;
}

export function planSendTsBackfill(inventoryItems, sheetRows) {
  const headers = (sheetRows[0] || []).map(h => String(h || '').trim());
  const imgTsColIdx = headers.indexOf('画像撮影日時JSON');

  // Map logical ID -> sheet row info
  const rowById = new Map();
  for (let i = 1; i < sheetRows.length; i++) {
    const r = sheetRows[i];
    const idStr = String(r[0] ?? '').trim();
    if (!idStr) continue;
    const dateStr = String(r[1] ?? '').trim().slice(0, 10);
    const title = String(r[4] ?? '').trim();
    const urls = String(r[9] ?? '').split('\n').map(s => s.trim()).filter(Boolean);
    const imageIds = urls.map(u => {
      const m = u.match(/\/d\/([^/]+)/);
      return m ? m[1] : '';
    }).filter(Boolean);
    const existingRaw = imgTsColIdx >= 0 ? String(r[imgTsColIdx] ?? '').trim() : '';
    const existingTimestamps = parseExistingTimestampsCell(existingRaw, imageIds.length);
    rowById.set(idStr, { rowNum: i + 1, id: r[0], idStr, date: dateStr, title, imageIds, existingTimestamps });
  }

  const skippedItems = [];
  const groupedByEntry = new Map();

  (inventoryItems || []).forEach((item, listIdx) => {
    const entryIdStr = String(item.entry_id ?? item.id ?? '').trim();
    const photoIndex = Number(item.photo_index);
    const rawEst = item.estimated_send_time_jst ?? item.estimatedSendTimeJst ?? '';

    if (isHardExcludedSendTsItem(entryIdStr, photoIndex)) {
      skippedItems.push({ listIdx, entryId: entryIdStr, photoIndex, reason: 'hard_excluded_3933_slot' });
      return;
    }
    if (!String(rawEst).trim()) {
      skippedItems.push({ listIdx, entryId: entryIdStr, photoIndex, reason: 'no_estimated_time' });
      return;
    }
    const rowInfo = rowById.get(entryIdStr);
    if (!rowInfo) {
      skippedItems.push({ listIdx, entryId: entryIdStr, photoIndex, reason: 'entry_not_found' });
      return;
    }
    if (!Number.isInteger(photoIndex) || photoIndex < 0 || photoIndex >= rowInfo.imageIds.length) {
      skippedItems.push({ listIdx, entryId: entryIdStr, photoIndex, reason: 'index_out_of_range' });
      return;
    }
    const expectedFileId = String(item.drive_file_id ?? item.fileId ?? '').trim();
    if (expectedFileId && rowInfo.imageIds[photoIndex] !== expectedFileId) {
      skippedItems.push({ listIdx, entryId: entryIdStr, photoIndex, reason: 'file_id_mismatch' });
      return;
    }
    const normTs = normalizeSendTimestampToJst(rawEst, rowInfo.date || item.date);
    if (!normTs) {
      skippedItems.push({ listIdx, entryId: entryIdStr, photoIndex, reason: 'invalid_time_format' });
      return;
    }
    if (rowInfo.existingTimestamps[photoIndex]) {
      skippedItems.push({
        listIdx,
        entryId: entryIdStr,
        photoIndex,
        existingValue: rowInfo.existingTimestamps[photoIndex],
        reason: 'already_has_timestamp',
      });
      return;
    }

    if (!groupedByEntry.has(entryIdStr)) {
      groupedByEntry.set(entryIdStr, {
        row: rowInfo.rowNum,
        id: rowInfo.id,
        date: rowInfo.date,
        title: rowInfo.title,
        expectedImageIds: rowInfo.imageIds,
        existingTimestamps: rowInfo.existingTimestamps,
        imageTimestamps: new Array(rowInfo.imageIds.length).fill(null),
        plannedSlots: [],
      });
    }
    const g = groupedByEntry.get(entryIdStr);
    if (g.imageTimestamps[photoIndex]) {
      skippedItems.push({ listIdx, entryId: entryIdStr, photoIndex, reason: 'duplicate_in_input' });
      return;
    }
    g.imageTimestamps[photoIndex] = normTs;
    g.plannedSlots.push({ photoIndex, timestamp: normTs, fileId: rowInfo.imageIds[photoIndex] });
  });

  const updates = Array.from(groupedByEntry.values());
  const skipBreakdown = {};
  skippedItems.forEach(s => {
    skipBreakdown[s.reason] = (skipBreakdown[s.reason] || 0) + 1;
  });
  const plannedPhotoCount = updates.reduce((acc, u) => acc + u.plannedSlots.length, 0);

  return {
    totalInputItems: (inventoryItems || []).length,
    plannedEntryCount: updates.length,
    plannedPhotoCount,
    skipBreakdown,
    skippedItems,
    updates,
  };
}

function resolveInputPath(args) {
  const idx = args.indexOf('--input');
  if (idx >= 0 && args[idx + 1]) return args[idx + 1];
  if (fs.existsSync(DEFAULT_INPUT_JSON)) return DEFAULT_INPUT_JSON;
  if (fs.existsSync(DEFAULT_INPUT_CSV)) return DEFAULT_INPUT_CSV;
  return null;
}

async function main() {
  const args = process.argv.slice(2);
  const isApply = args.includes('--apply') && args.includes('--confirm');
  const dryRun = !isApply;
  const inputPath = resolveInputPath(args);
  if (!inputPath || !fs.existsSync(inputPath)) {
    console.error('入力ファイルが見つかりません。--input <CSVまたはJSONパス> を指定してください。');
    process.exit(1);
  }

  const rawText = fs.readFileSync(inputPath, 'utf8');
  const inventoryItems = parseSendTsInventoryInput(rawText, inputPath);

  const ssId = process.env.DIARY_SS_ID || DEFAULT_SS_ID;
  const gasUrl = process.env.GAS_URL || DEFAULT_GAS_URL;
  const rawJson = execFileSync('gsheets', ['readonly', 'read', ssId, '日記DB!A1:Z5000', '--json'], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  const sheetRows = JSON.parse(rawJson);
  const plan = planSendTsBackfill(inventoryItems, sheetRows);

  console.log(JSON.stringify({
    mode: dryRun ? 'DRY_RUN (no spreadsheet writes)' : 'APPLY (with sendts_backup sheet)',
    inputPath,
    totalInputItems: plan.totalInputItems,
    plannedEntryCount: plan.plannedEntryCount,
    plannedPhotoCount: plan.plannedPhotoCount,
    skipBreakdown: plan.skipBreakdown,
    hardExcludedOrWarnings: plan.skippedItems.filter(s =>
      s.reason !== 'no_estimated_time' && s.reason !== 'already_has_timestamp'
    ),
    plannedEntries: plan.updates.map(u => ({
      row: u.row,
      id: u.id,
      date: u.date,
      title: u.title,
      totalPhotos: u.expectedImageIds.length,
      existingPopulatedCount: u.existingTimestamps.filter(Boolean).length,
      plannedSlots: u.plannedSlots,
    })),
  }, null, 2));

  if (dryRun) {
    console.log('\n[DRY-RUN 完了] 本番スプレッドシートへの書き込みは行っていません。');
    console.log('承認後に反映する場合は `node scripts/backfill-photo-sendts.mjs --apply --confirm` を実行してください。');
    return;
  }

  if (plan.updates.length === 0) {
    console.log('\n[APPLY スキップ] 反映対象の null スロットが0件のため書き込みを行いませんでした。');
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
        mergeNullSlotsOnly: true,
        backupPrefix: 'sendts_backup',
        updates: plan.updates.map(u => ({
          row: u.row,
          id: u.id,
          expectedImageIds: u.expectedImageIds,
          imageTimestamps: u.imageTimestamps,
        })),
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
