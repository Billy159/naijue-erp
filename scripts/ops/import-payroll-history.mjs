#!/usr/bin/env node
/**
 * 历史工资表无损导入与试导入体检工具
 * 用法：
 *   node scripts/ops/import-payroll-history.mjs --dir "../工资文件" --dry-run
 *   node scripts/ops/import-payroll-history.mjs --dir "../工资文件" --apply --pg-url "postgresql://..."
 */
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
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

function stableUuid(seed) {
  const h = createHash('sha256').update(seed).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

function parsePayAccount(label) {
  const s = String(label ?? '');
  if (s.includes('6385') || s.includes('奈爵')) return 'PUBLIC_6385';
  if (s.includes('5733') || s.includes('狄兰')) return 'PUBLIC_5733';
  if (s.includes('4203')) return 'PRIVATE_4203';
  if (s.includes('8547')) return 'PRIVATE_8547';
  if (s.includes('6877')) return 'PRIVATE_6877';
  return 'OTHER_PRIVATE';
}

function parseMallWorkbook(filePath) {
  const sheets = parseXlsx(filePath);
  const storeBlocks = [];
  const employees = [];
  const legacySummaries = [];
  const warnings = [];

  for (const sheet of sheets) {
    const rawName = sheet.name;
    const cleanName = rawName.trim();
    if (cleanName === '员工') {
      for (const [rIdx, cols] of [...sheet.rows.entries()].sort((a, b) => a[0] - b[0])) {
        if (rIdx === 1) continue;
        const name = normalizeSpace(cols.get(2)?.val);
        if (!name) continue;
        employees.push({
          storeName: normalizeSpace(cols.get(1)?.val),
          name,
          bankNo: normalizeSpace(cols.get(3)?.val).replace(/\|+$/g, ''),
          bankName: normalizeSpace(cols.get(4)?.val),
          payAccount: parsePayAccount(cols.get(5)?.val),
          payAccountRaw: normalizeSpace(cols.get(5)?.val),
        });
      }
      continue;
    }
    if (cleanName === '汇总') {
      for (const [rIdx, cols] of [...sheet.rows.entries()].sort((a, b) => a[0] - b[0])) {
        if (rIdx === 1) continue;
        const empName = normalizeSpace(cols.get(2)?.val);
        if (!empName) continue;
        legacySummaries.push({
          storeName: normalizeSpace(cols.get(1)?.val),
          empName,
          periodRaw: normalizeSpace(cols.get(3)?.val),
          payableMinor: toMinor(cols.get(4)?.val),
          pub6385Minor: toMinor(cols.get(5)?.val),
          pub5733Minor: toMinor(cols.get(6)?.val),
          priv4203Minor: toMinor(cols.get(7)?.val),
          otherPrivMinor: toMinor(cols.get(8)?.val),
          payCardLabel: normalizeSpace(cols.get(9)?.val),
          remark: normalizeSpace(cols.get(10)?.val),
        });
      }
      continue;
    }
    if (cleanName === '门店' || cleanName === '工资表打印模板') continue;

    // 门店页签：按包含“20XX年XX月”的标题行切分月度块
    if (rawName !== cleanName) {
      warnings.push({ kind: 'STORE_NAME_WHITESPACE', sheet: rawName, cleaned: cleanName });
    }
    const rowNums = [...sheet.rows.keys()].sort((a, b) => a - b);
    const titleRows = [];
    for (const r of rowNums) {
      const cols = sheet.rows.get(r);
      const joined = [...cols.entries()].filter(([c]) => c <= 12).map(([, cell]) => String(cell.val ?? '')).join(' ');
      const ym = parseMonthFromTitle(joined);
      if (ym && (joined.includes('工资') || joined.includes('结算'))) {
        titleRows.push({ r, ym, title: normalizeSpace(joined) });
      }
    }
    const seenYm = new Map();
    for (let i = 0; i < titleRows.length; i++) {
      const startR = titleRows[i].r;
      const endR = i + 1 < titleRows.length ? titleRows[i + 1].r - 1 : (rowNums[rowNums.length - 1] ?? startR);
      const ym = titleRows[i].ym;
      seenYm.set(ym, (seenYm.get(ym) ?? 0) + 1);
      // 寻找表头行（包含“实发工资”或“姓名/营业员”）
      let headerR = -1;
      let netCol = -1;
      let salesCol = -1;
      for (let r = startR + 1; r <= Math.min(startR + 4, endR); r++) {
        const cols = sheet.rows.get(r);
        if (!cols) continue;
        for (const [c, cell] of cols.entries()) {
          const s = normalizeSpace(cell.val);
          if (s.includes('实发')) netCol = c;
          if (s.includes('实际销售')) salesCol = c;
          if ((s === '姓名' || s === '营业员') && headerR < 0) headerR = r;
        }
      }
      if (headerR < 0) headerR = startR + 1;
      const subHeaderR = headerR + 1;
      if (salesCol < 0 && sheet.rows.has(subHeaderR)) {
        for (const [c, cell] of sheet.rows.get(subHeaderR).entries()) {
          if (normalizeSpace(cell.val).includes('实际销售')) salesCol = c;
        }
      }

      const entries = [];
      let totalNetMinor = 0;
      let brokenFormulaCount = 0;
      for (let r = subHeaderR + 1; r <= endR; r++) {
        const cols = sheet.rows.get(r);
        if (!cols) continue;
        for (const cell of cols.values()) {
          if (cell.formula && cell.formula.includes('#REF!')) brokenFormulaCount++;
        }
        const c1 = normalizeSpace(cols.get(1)?.val);
        if (!c1) continue;
        if (c1 === '合计' || c1 === '小计' || c1.includes('底薪') || c1.includes('养老社保') || c1.includes('备注')) break;
        const netMinor = netCol > 0 ? toMinor(cols.get(netCol)?.val) : 0;
        const salesMinor = salesCol > 0 ? toMinor(cols.get(salesCol)?.val) : 0;
        const days = cols.get(2)?.val !== undefined ? Number(cols.get(2).val) : null;
        totalNetMinor += netMinor;
        entries.push({
          employeeName: c1,
          workDays: Number.isFinite(days) ? days : null,
          actualSalesMinor: salesMinor,
          netPayMinor: netMinor,
          rowNum: r,
        });
      }
      storeBlocks.push({
        storeName: cleanName,
        isHidden: sheet.state === 'hidden',
        periodMonth: ym,
        duplicateIndex: seenYm.get(ym),
        startR,
        endR,
        entries,
        totalNetMinor,
        brokenFormulaCount,
      });
    }
  }
  return { storeBlocks, employees, legacySummaries, warnings };
}

function parseWarehouseWorkbook(filePath) {
  const sheets = parseXlsx(filePath);
  const people = [];
  const legacySummaries = [];

  for (const sheet of sheets) {
    const name = sheet.name.trim();
    if (name.includes('计时') || name === '打印模板') continue;
    if (name === '汇总') {
      for (const [rIdx, cols] of [...sheet.rows.entries()].sort((a, b) => a[0] - b[0])) {
        if (rIdx === 1) continue;
        const empName = normalizeSpace(cols.get(1)?.val);
        if (!empName) continue;
        legacySummaries.push({
          empName,
          periodRaw: normalizeSpace(cols.get(2)?.val),
          payableMinor: toMinor(cols.get(3)?.val),
          pubMinor: toMinor(cols.get(4)?.val),
          privMinor: toMinor(cols.get(6)?.val),
          payCardLabel: normalizeSpace(cols.get(7)?.val),
          remark: normalizeSpace(cols.get(8)?.val),
        });
      }
      continue;
    }

    // 个人页签：判断是正式月薪还是临时计时（看是否有基本工资填写或主要靠 C14 工时）
    let hourlyRows = 0;
    let baseRows = 0;
    const records = [];
    for (const [rIdx, cols] of [...sheet.rows.entries()].sort((a, b) => a[0] - b[0])) {
      const c1 = normalizeSpace(cols.get(1)?.val);
      if (!c1 || c1.includes('编制') || c1 === '姓名' || c1 === '小计' || c1 === '合计') continue;
      const ym = excelSerialToYm(cols.get(2)?.val) ?? excelSerialToYm(cols.get(3)?.val);
      const netMinor = toMinor(cols.get(21)?.val ?? cols.get(17)?.val);
      if (!ym && netMinor === 0) continue;
      const baseVal = Number(cols.get(6)?.val ?? 0);
      const hoursVal = Number(cols.get(14)?.val ?? 0);
      if (hoursVal > 40 && baseVal === 0) hourlyRows++;
      if (baseVal > 0) baseRows++;
      records.push({
        periodMonth: ym ?? 'UNKNOWN',
        days: Number.isFinite(Number(cols.get(4)?.val)) ? Number(cols.get(4)?.val) : null,
        hours: Number.isFinite(hoursVal) ? hoursVal : null,
        netPayMinor: netMinor,
        rowNum: rIdx,
      });
    }
    people.push({
      personName: name,
      kind: hourlyRows > baseRows ? 'WAREHOUSE_HOURLY' : 'WAREHOUSE_FULLTIME',
      recordsCount: records.length,
      latestYm: records.map(r => r.periodMonth).filter(x => x !== 'UNKNOWN').sort().at(-1) ?? null,
      records,
    });
  }
  return { people, legacySummaries };
}

function parseFinanceWorkbook(filePath) {
  const sheets = parseXlsx(filePath);
  const profiles = [];
  const idCardMap = new Map();
  const phoneMap = new Map();

  for (const sheet of sheets) {
    const isDilan = sheet.name.includes('狄兰');
    const company = isDilan ? 'DILAN' : 'NAIJUE';
    for (const [rIdx, cols] of [...sheet.rows.entries()].sort((a, b) => a[0] - b[0])) {
      const seq = normalizeSpace(cols.get(1)?.val);
      if (!/^\d+$/.test(seq)) continue;
      const name = normalizeSpace(cols.get(2)?.val);
      if (!name) continue;
      const idCol = isDilan ? 13 : 12;
      const phoneCol = isDilan ? 14 : 13;
      const noteCol = isDilan ? 15 : 14;
      const idCard = normalizeSpace(cols.get(idCol)?.val);
      const phone = normalizeSpace(cols.get(phoneCol)?.val);
      const note = normalizeSpace(cols.get(noteCol)?.val);
      if (idCard) {
        if (!idCardMap.has(idCard)) idCardMap.set(idCard, []);
        idCardMap.get(idCard).push(name);
      }
      if (phone) {
        if (!phoneMap.has(phone)) phoneMap.set(phone, []);
        phoneMap.get(phone).push(name);
      }
      profiles.push({
        company,
        name,
        commMinor: toMinor(cols.get(4)?.val),
        pensionMinor: toMinor(cols.get(6)?.val),
        medicalMinor: toMinor(cols.get(7)?.val),
        unemploymentMinor: toMinor(cols.get(8)?.val),
        taxMinor: isDilan ? toMinor(cols.get(9)?.val) : 0,
        extraSocialMinor: toMinor(cols.get(isDilan ? 10 : 9)?.val),
        netMinor: toMinor(cols.get(isDilan ? 12 : 11)?.val),
        idCard,
        phone,
        isRetired: note.includes('退休'),
        note,
      });
    }
  }
  const duplicateIdCards = [...idCardMap.entries()].filter(([, names]) => names.length > 1);
  const duplicatePhones = [...phoneMap.entries()].filter(([, names]) => names.length > 1);
  return { profiles, duplicateIdCards, duplicatePhones };
}

// ==================== CLI 主入口 ====================
const args = process.argv.slice(2);
const getArg = (flag, fallback = null) => {
  const i = args.indexOf(flag);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : fallback;
};
const dir = path.resolve(getArg('--dir', '../工资文件'));
const dryRun = !args.includes('--apply');

const mallPath = path.join(dir, '商场工资.xlsx');
const whPath = path.join(dir, '仓库工资.xlsx');
const finPath = path.join(dir, '10月工资.xlsx');

const mall = parseMallWorkbook(mallPath);
const wh = parseWarehouseWorkbook(whPath);
const fin = parseFinanceWorkbook(finPath);

const uniqueStores = new Map();
for (const b of mall.storeBlocks) {
  const cur = uniqueStores.get(b.storeName) ?? { blocks: 0, entries: 0, latest: '', earliest: '9999-99', hidden: b.isHidden, broken: 0 };
  cur.blocks++;
  cur.entries += b.entries.length;
  cur.broken += b.brokenFormulaCount;
  if (b.periodMonth > cur.latest) cur.latest = b.periodMonth;
  if (b.periodMonth < cur.earliest) cur.earliest = b.periodMonth;
  uniqueStores.set(b.storeName, cur);
}

const report = {
  mode: dryRun ? 'DRY_RUN_HEALTH_CHECK' : 'APPLY',
  sourceDir: dir,
  summary: {
    mallStoresCount: uniqueStores.size,
    mallMonthBlocksCount: mall.storeBlocks.length,
    mallEntriesCount: mall.storeBlocks.reduce((a, b) => a + b.entries.length, 0),
    mallEmployeesSheetCount: mall.employees.length,
    mallLegacySummaryRows: mall.legacySummaries.length,
    warehousePeopleCount: wh.people.length,
    warehouseFulltimeCount: wh.people.filter(p => p.kind === 'WAREHOUSE_FULLTIME').length,
    warehouseHourlyCount: wh.people.filter(p => p.kind === 'WAREHOUSE_HOURLY').length,
    warehouseRecordsCount: wh.people.reduce((a, p) => a + p.recordsCount, 0),
    warehouseLegacySummaryRows: wh.legacySummaries.length,
    financeProfilesCount: fin.profiles.length,
  },
  alerts: {
    duplicateIdCardsIntercepted: fin.duplicateIdCards.map(([id, names]) => ({ idCard: id, affectedNames: names, action: '置空并标红待补录' })),
    duplicatePhonesIntercepted: fin.duplicatePhones.map(([ph, names]) => ({ phone: ph, affectedNames: names, action: '置空并标红待补录' })),
    storeNameWhitespaceCleaned: mall.warnings,
    storesWithBrokenRefFormulas: [...uniqueStores.entries()].filter(([, v]) => v.broken > 0).map(([k, v]) => ({ store: k, brokenFormulaCells: v.broken, action: '保留原缓存值不强算' })),
  },
  warehousePeople: wh.people.map(p => ({ name: p.personName, kind: p.kind, records: p.recordsCount, latestYm: p.latestYm })),
  latestMonthCheck_2026_10: {
    mallStoresIn2026_10: mall.storeBlocks.filter(b => b.periodMonth === '2026-10').length,
    mallTotalNetYuan: Number((mall.storeBlocks.filter(b => b.periodMonth === '2026-10').reduce((a, b) => a + b.totalNetMinor, 0) / 100).toFixed(2)),
  },
};

console.log(JSON.stringify(report, null, 2));
if (!dryRun) {
  console.error('NOTE: --apply database write step will be enabled after migration 0039 is verified on target PostgreSQL.');
  process.exit(1);
}
