import fs from 'node:fs';
import { inflateRawSync } from 'node:zlib';

// ==================== 轻量零依赖 ZIP + XLSX 解析器 ====================
function readZipEntries(buffer) {
  const entries = new Map();
  let eocdOffset = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 65558); i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) throw new Error('Invalid ZIP: EOCD not found');
  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  let cdOffset = buffer.readUInt32LE(eocdOffset + 16);
  for (let i = 0; i < totalEntries; i++) {
    if (buffer.readUInt32LE(cdOffset) !== 0x02014b50) break;
    const method = buffer.readUInt16LE(cdOffset + 10);
    const compSize = buffer.readUInt32LE(cdOffset + 20);
    const nameLen = buffer.readUInt16LE(cdOffset + 28);
    const extraLen = buffer.readUInt16LE(cdOffset + 30);
    const commentLen = buffer.readUInt16LE(cdOffset + 32);
    const localHeaderOffset = buffer.readUInt32LE(cdOffset + 42);
    const name = buffer.subarray(cdOffset + 46, cdOffset + 46 + nameLen).toString('utf8');
    cdOffset += 46 + nameLen + extraLen + commentLen;

    const lNameLen = buffer.readUInt16LE(localHeaderOffset + 26);
    const lExtraLen = buffer.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + lNameLen + lExtraLen;
    const raw = buffer.subarray(dataStart, dataStart + compSize);
    const content = method === 0 ? raw : method === 8 ? inflateRawSync(raw) : raw;
    entries.set(name, content.toString('utf8'));
  }
  return entries;
}

function unescapeXml(str) {
  return str
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'")
    .replaceAll('&amp;', '&');
}

function colRefToIdx(ref) {
  const m = /^([A-Z]+)(\d+)$/.exec(ref);
  if (!m) return { col: 0, row: 0 };
  let col = 0;
  for (const ch of m[1]) col = col * 26 + (ch.charCodeAt(0) - 64);
  return { col, row: Number(m[2]) };
}

function parseSharedStrings(xml) {
  if (!xml) return [];
  const out = [];
  const siRe = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
  let m;
  while ((m = siRe.exec(xml)) !== null) {
    let text = '';
    const tRe = /<t(?:\s+[^>]*)?>([\s\S]*?)<\/t>/g;
    let tm;
    while ((tm = tRe.exec(m[1])) !== null) text += unescapeXml(tm[1]);
    out.push(text);
  }
  return out;
}

function parseXlsx(filePath) {
  const entries = readZipEntries(fs.readFileSync(filePath));
  const ss = parseSharedStrings(entries.get('xl/sharedStrings.xml'));
  const wbXml = entries.get('xl/workbook.xml') ?? '';
  const relsXml = entries.get('xl/_rels/workbook.xml.rels') ?? '';

  const ridMap = new Map();
  for (const m of relsXml.matchAll(/<Relationship\b[^>]*Id="([^"]+)"[^>]*Target="([^"]+)"/g)) {
    const target = m[2].startsWith('xl/') ? m[2] : `xl/${m[2].replace(/^\/+/, '')}`;
    ridMap.set(m[1], target);
  }

  const sheets = [];
  for (const m of wbXml.matchAll(/<sheet\b([^>]+)\/>/g)) {
    const attrs = m[1];
    const name = unescapeXml((/name="([^"]+)"/.exec(attrs) ?? [])[1] ?? '');
    const state = (/state="([^"]+)"/.exec(attrs) ?? [])[1] ?? 'visible';
    const rid = (/r:id="([^"]+)"/.exec(attrs) ?? [])[1] ?? '';
    const target = ridMap.get(rid);
    const wsXml = target ? entries.get(target) : null;
    if (!wsXml) continue;

    const merges = [];
    for (const mm of wsXml.matchAll(/<mergeCell\b[^>]*ref="([^"]+)"/g)) merges.push(mm[1]);

    const rows = new Map();
    const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
    let cm;
    while ((cm = cellRe.exec(wsXml)) !== null) {
      const cAttrs = cm[1];
      const inner = cm[2] ?? '';
      const ref = (/r="([^"]+)"/.exec(cAttrs) ?? [])[1] ?? '';
      if (!ref) continue;
      const { col, row } = colRefToIdx(ref);
      const t = (/t="([^"]+)"/.exec(cAttrs) ?? [])[1] ?? '';
      const fMatch = /<f(?:\s+[^>]*)?>([\s\S]*?)<\/f>/.exec(inner);
      const vMatch = /<v>([\s\S]*?)<\/v>/.exec(inner);
      let val = null;
      if (t === 's' && vMatch) {
        val = ss[Number(vMatch[1])] ?? '';
      } else if (t === 'inlineStr') {
        val = '';
        for (const tm of inner.matchAll(/<t(?:\s+[^>]*)?>([\s\S]*?)<\/t>/g)) val += unescapeXml(tm[1]);
      } else if (vMatch) {
        val = unescapeXml(vMatch[1]);
      }
      const formula = fMatch ? unescapeXml(fMatch[1]) : null;
      if (val !== null || formula !== null) {
        if (!rows.has(row)) rows.set(row, new Map());
        rows.get(row).set(col, { val, formula, ref });
      }
    }
    sheets.push({ name, state, merges, rows });
  }
  return sheets;
}

// ==================== 业务解析逻辑 ====================
function normalizeSpace(s) {
  return String(s ?? '').replace(/\s+/g, ' ').trim();
}

function parseMonthFromTitle(text) {
  const clean = String(text ?? '').replace(/\s+/g, '');
  const m = /(20\d{2})年(\d{1,2})月/.exec(clean);
  if (!m) return null;
  return `${m[1]}-${String(Number(m[2])).padStart(2, '0')}`;
}

function excelSerialToYm(serial) {
  const n = Number(serial);
  if (!Number.isFinite(n) || n < 40000 || n > 60000) return null;
  const dt = new Date(Date.UTC(1899, 11, 30) + n * 86400_000);
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`;
}

function toMinor(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 100);
}

export { parseXlsx, normalizeSpace, parseMonthFromTitle, excelSerialToYm, toMinor };
