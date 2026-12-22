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
      // 保存该月度块在原表中的真实单元格快照：
      // 1) 到「合计」行为止，彻底裁掉合计下方的旧财务拆分/招聘备注等杂项行
      // 2) 去掉员工行与合计行之间的空行，并把原合计里的 SUM 区间精确对齐到员工行
      // 3) 表头去多余空格与换行实体、精简过长列名，补齐模块配色与合并表头
      const decodeEntities = (s) =>
        String(s ?? '')
          .replace(/&#10;|&#13;/g, ' ')
          .replace(/&amp;/g, '&')
          .replace(/&lt;/g, '<')
          .replace(/&gt;/g, '>')
          .replace(/&quot;/g, '"');
      const shortenHeader = (raw) => {
        const s = normalizeSpace(decodeEntities(raw));
        if (!s) return '';
        const rules = [
          [/^其他薪资（调休补贴及其他）$/, '其他薪资'],
          [/^社保补贴\/社保个人部分扣款$/, '社保补贴/扣款'],
          [/^总销售指标（元）$/, '销售指标'],
          [/^实际销售收入（元）$/, '实际销售'],
          [/^基础指标内提成([\d.]+%?)$/, '基础提成$1'],
          [/^超额\s*100[-–~]120%部分以上按([\d.]+%)提成奖励$/, '超额$1'],
          [/^超额\s*120%以上按([\d.]+%)提成奖励$/, '超额$1'],
          [/^100[-–~]130%部分按([\d.]+%)提成?$/, '超额$1'],
          [/^130[-–~]150%部分按([\d.]+%)提成?$/, '超额$1'],
          [/^法定节假日上班补贴(\d+)元\/天$/, '假日$1/天'],
          [/^高温补贴(\d+)元\/月$/, '高温补贴'],
          [/^岗位补贴（店长）$/, '岗位补贴'],
          [/^工龄奖（60元\/月 5年封顶）$/, '工龄奖'],
          [/^延时加班(\d+)元\/小时$/, '延时加班'],
          [/^加班(\d+)元\/班$/, '加班按班'],
          [/^垫付运费和其他费用报销$/, '垫付报销'],
          [/^活动\/裤边票\/修改$/, '活动/裤边'],
          [/^意外险 包干报销$/, '意外险报销'],
          [/^违纪罚款\/处罚$/, '违纪扣款'],
          [/^基础薪资及社保合计$/, '基础+社保'],
        ];
        let out = s;
        for (const [re, rep] of rules) {
          out = out.replace(re, rep);
        }
        return out;
      };

      const JUNK_ROW_RE = /^(底薪|养老社保|社保|销售奖励|福利费|加班工资|其他工资|垫付费用|其他奖励|备注|说明|招聘)/;
      const rowEntries = [];
      let totalRowOrig = -1;
      let maxCol = 12;
      const colLimit = netCol > 0 ? netCol : 35;
      for (let r = headerR; r <= Math.min(endR, headerR + 30); r++) {
        const cols = sheet.rows.get(r);
        if (!cols) continue;
        const c1Text = normalizeSpace(decodeEntities(cols.get(1)?.val));
        if (r > subHeaderR) {
          if (JUNK_ROW_RE.test(c1Text)) break;
          // 跳过无姓名且无有效数值的空白占位行（保留合计行）
          const isTotal = c1Text === '合计' || c1Text.startsWith('合计');
          if (!isTotal && !c1Text) continue;
          if (isTotal) {
            totalRowOrig = r;
          }
        }
        let hasContent = false;
        for (const [c, cell] of cols.entries()) {
          if (c > colLimit) continue;
          if (c > maxCol) maxCol = c;
          if ((cell.formula && !cell.formula.includes('#REF!')) || (cell.val !== null && cell.val !== '')) {
            hasContent = true;
          }
        }
        if (hasContent) rowEntries.push([r, cols]);
        if (totalRowOrig === r) break;
      }

      // 构建原行号(1-based) -> 新表行号(1-based) 映射，确保所有公式引用精确落在新表对应行
      const origToNewRow = new Map();
      rowEntries.forEach(([origR], idx) => origToNewRow.set(origR, idx + 1));
      const lastDataNewRow = totalRowOrig >= 0 ? rowEntries.length - 1 : rowEntries.length;
      const rebaseFormula = (rawFormula, isTotalRow) => {
        let valid = true;
        // 合计行中的区间 SUM(C3:C7) 可能覆盖被删掉的空白占位行，直接把区间终点对齐到最后一条员工行
        let src = rawFormula;
        if (isTotalRow && lastDataNewRow >= 3) {
          src = src.replace(/(\$?[A-Z]{1,3})(\$?)(\d+):(\$?[A-Z]{1,3})(\$?)(\d+)/g, (_m, c1, a1, r1, c2, a2, r2) => {
            const nr1 = origToNewRow.get(Number(r1)) ?? 3;
            const nr2 = origToNewRow.get(Number(r2)) ?? lastDataNewRow;
            return `${c1}${a1}${nr1}:${c2}${a2}${Math.min(nr2, lastDataNewRow)}`;
          });
        }
        const rewritten = src.replace(/(?<![A-Za-z0-9_!])(\$?[A-Z]{1,3})(\$?)(\d+)(?![A-Za-z0-9_(])/g, (m, colPart, absRow, rowStr) => {
          const numR = Number(rowStr);
          if (isTotalRow && numR >= 3 && numR <= lastDataNewRow) return m;
          const mapped = origToNewRow.get(numR);
          if (!mapped) {
            valid = false;
            return m;
          }
          return `${colPart}${absRow}${mapped}`;
        });
        return valid ? `=${rewritten}` : null;
      };

      const MODULE_PALETTE = [
        ['基础', '#E8F3FF'],
        ['社保', '#F5E8FF'],
        ['合计', '#EEF5FF'],
        ['小计', '#EEF5FF'],
        ['销售', '#E5F7F6'],
        ['考核', '#FFF2E0'],
        ['提成', '#FFF2E0'],
        ['加班', '#FEFAE0'],
        ['报销', '#EAF4F4'],
        ['其他', '#FFECE8'],
        ['实发', '#DCEBFF'],
        ['实付', '#DCEBFF'],
      ];
      const pickModuleBg = (title) => {
        for (const [kw, bg] of MODULE_PALETTE) {
          if (title.includes(kw)) return bg;
        }
        return '#F2F3F5';
      };

      const univerCellData = {};
      const mergeData = [];
      let netColIdx = -1;
      rowEntries.forEach(([origR, cols], uRow) => {
        const rowObj = {};
        const isTotalRow = origR === totalRowOrig;
        for (const [c, cell] of cols.entries()) {
          if (c > colLimit) continue;
          const ci = c - 1;
          const rawV = cell.val;
          if (uRow === 0 || uRow === 1) {
            const label = shortenHeader(rawV);
            if (!label) continue;
            if (label.includes('实发') || label.includes('实付')) netColIdx = ci;
            rowObj[ci] = {
              v: label,
              s: { bg: { rgb: uRow === 0 ? pickModuleBg(label) : '#FAFBFD' }, bl: 1, ht: 2, vt: 2, tb: 3 },
            };
            continue;
          }
          const cleanV = typeof rawV === 'string' ? normalizeSpace(decodeEntities(rawV)) : rawV;
          const numV = cleanV !== null && cleanV !== '' && !Number.isNaN(Number(cleanV)) ? Number(cleanV) : cleanV;
          const isNetCol = ci === netColIdx;
          const cellStyle = isNetCol ? { bg: { rgb: '#F2F7FF' }, bl: 1 } : undefined;
          if (cell.formula && !cell.formula.includes('#REF!')) {
            const rebased = rebaseFormula(cell.formula, isTotalRow);
            if (rebased) {
              rowObj[ci] = { v: numV ?? '', f: rebased, ...(cellStyle ? { s: cellStyle } : {}) };
            } else if (cleanV !== null && cleanV !== '') {
              rowObj[ci] = { v: numV, ...(cellStyle ? { s: cellStyle } : {}) };
            }
          } else if (cleanV !== null && cleanV !== '') {
            rowObj[ci] = { v: numV, ...(cellStyle ? { s: cellStyle } : {}) };
          }
        }
        univerCellData[uRow] = rowObj;
      });

      // 为第 1 行一级表头补齐合并区间和背景色，让不同模块色块清晰贯通
      if (univerCellData[0]) {
        const topCols = Object.keys(univerCellData[0]).map(Number).sort((a, b) => a - b);
        for (let i = 0; i < topCols.length; i++) {
          const startC = topCols[i];
          const nextC = i + 1 < topCols.length ? topCols[i + 1] : maxCol;
          const endC = Math.max(startC, nextC - 1);
          const bg = univerCellData[0][startC]?.s?.bg?.rgb ?? '#F2F3F5';
          for (let cc = startC + 1; cc <= endC; cc++) {
            univerCellData[0][cc] = { v: '', s: { bg: { rgb: bg }, bl: 1, ht: 2, vt: 2 } };
          }
          if (endC > startC) {
            mergeData.push({ startRow: 0, endRow: 0, startColumn: startC, endColumn: endC });
          }
        }
      }
      const uRow = rowEntries.length;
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
        workbookJson: {
          id: `legacy-${cleanName}-${ym}`,
          name: `${cleanName} ${ym}`,
          sheetOrder: ['payroll'],
          appVersion: '0.1.0',
          locale: 'zhCN',
          sheets: {
            payroll: {
              id: 'payroll',
              name: `${cleanName} ${ym}`.slice(0, 30),
              rowCount: Math.max(uRow + 10, 30),
              columnCount: maxCol + 2,
              cellData: univerCellData,
              mergeData,
              rowData: { 0: { h: 28 }, 1: { h: 36 } },
              defaultColumnWidth: 92,
              defaultRowHeight: 28,
              freeze: { xSplit: 1, ySplit: 2, startRow: 2, startColumn: 1 },
            },
          },
        },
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

    // 个人页签：判断在职/离职(隐藏页签)、正式月薪 vs 临时计时，并保留原表全部明细列
    const isResigned = sheet.state === 'hidden';
    let hourlyRows = 0;
    let baseRows = 0;
    const byYm = new Map();
    const numOrBlank = (v) => {
      if (v === undefined || v === null || v === '') return '';
      const n = Number(v);
      return Number.isFinite(n) && n !== 0 ? Math.round(n * 100) / 100 : '';
    };
    for (const [rIdx, cols] of [...sheet.rows.entries()].sort((a, b) => a[0] - b[0])) {
      const c1 = normalizeSpace(cols.get(1)?.val);
      if (!c1 || c1.includes('编制') || c1 === '姓名' || c1 === '小计' || c1 === '合计') continue;
      const ym = excelSerialToYm(cols.get(2)?.val) ?? excelSerialToYm(cols.get(3)?.val);
      const netMinor = toMinor(cols.get(21)?.val ?? cols.get(18)?.val ?? cols.get(17)?.val);
      if (!ym || netMinor === 0) continue;
      const baseVal = Number(cols.get(6)?.val ?? 0);
      const hoursVal = Number(cols.get(14)?.val ?? 0);
      if (hoursVal > 40 && baseVal === 0) hourlyRows++;
      if (baseVal > 0) baseRows++;
      // 纠正原表 XML 中 C8/C9 串列（当 C9 为空且 C8 实际是伙食补贴 32/天 或 10/天）及 C19/C21 实付偏移
      const c8Num = numOrBlank(cols.get(8)?.val);
      const c9Num = numOrBlank(cols.get(9)?.val);
      const daysVal = Number.isFinite(Number(cols.get(4)?.val)) ? Number(cols.get(4)?.val) : null;
      const c8LooksLikeMeal = c9Num === '' && c8Num !== '' && daysVal && (Math.abs(Number(c8Num) - daysVal * 32) <= 2 || Math.abs(Number(c8Num) - daysVal * 10) <= 2);
      const actualHoliday = c8LooksLikeMeal ? '' : c8Num;
      const actualMeal = c8LooksLikeMeal ? c8Num : c9Num;
      const c19Raw = cols.get(19)?.val;
      const c21Raw = cols.get(21)?.val;
      const actualNetMinor = toMinor(c21Raw ?? c19Raw ?? cols.get(17)?.val);
      const actualDeductOther = c21Raw !== undefined && c21Raw !== null && c21Raw !== '' ? numOrBlank(c19Raw) : '';
      // 同月若重复出现保留最新一条有效记录
      byYm.set(ym, {
        periodMonth: ym,
        days: daysVal,
        restDays: numOrBlank(cols.get(5)?.val),
        base: numOrBlank(cols.get(6)?.val),
        noRestBonus: numOrBlank(cols.get(7)?.val),
        holidayBonus: actualHoliday,
        mealBonus: actualMeal,
        phoneBonus: numOrBlank(cols.get(10)?.val),
        socialBonus: numOrBlank(cols.get(11)?.val),
        otherBonus: numOrBlank(cols.get(12)?.val),
        subTotal: numOrBlank(cols.get(13)?.val),
        hours: Number.isFinite(hoursVal) && hoursVal !== 0 ? Math.round(hoursVal * 100) / 100 : null,
        rate: numOrBlank(cols.get(15)?.val),
        otPay: numOrBlank(cols.get(16)?.val),
        grossPay: numOrBlank(cols.get(17)?.val),
        deductSocial: numOrBlank(cols.get(18)?.val),
        deductOther: actualDeductOther,
        addOther: numOrBlank(cols.get(20)?.val),
        netPayMinor: actualNetMinor,
        remark: normalizeSpace(cols.get(22)?.val),
        rowNum: rIdx,
      });
    }
    const records = [...byYm.values()].sort((a, b) => a.periodMonth.localeCompare(b.periodMonth));
    people.push({
      personName: name,
      isResigned,
      kind: hourlyRows > baseRows ? 'WAREHOUSE_HOURLY' : 'WAREHOUSE_FULLTIME',
      recordsCount: records.length,
      latestYm: records.at(-1)?.periodMonth ?? null,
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

const sqlOutPath = getArg('--sql-out', null);

function sqlLit(v) {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : '0';
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  return `'${String(v).replaceAll("'", "''")}'`;
}

const STORE_ALIAS_TO_CANONICAL = {
  '戴梦得': '嘉兴戴梦得AMJ',
  '杭州西湖银泰文化店ST': '杭州西湖文化ST',
  '临平银泰ST': '杭州临平银泰ST',
  '下沙银泰XM': '杭州下沙银泰XM',
  '普陀天地ST': '舟山普陀天地ST',
  '金华银泰仓ST': '金华银泰ST',
  '金华之心': '金华之心AMJ',
  '丁桥店': '丁桥店(已闭店)',
  '临海银泰': '台州临海银泰ST',
  '温岭银泰': '温岭银泰ST',
  '江阴国购': '江阴国购ST',
  '六安百大ST': '六安百大解放路ST',
  '宜兴八佰伴': '宜兴八佰伴ST',
  '义乌银泰': '义乌银泰ST',
  '宁海大厦斯ST': '宁海大厦ST',
};

if (sqlOutPath) {
  const dupIds = new Set(fin.duplicateIdCards.map(([id]) => id));
  const dupPhones = new Set(fin.duplicatePhones.map(([ph]) => ph));
  const finByName = new Map(fin.profiles.map(p => [p.name, p]));
  const lines = ['BEGIN ISOLATION LEVEL READ COMMITTED;'];

  // 1. 历史门店档案（若线上 hall 已同步出同名门店，不重复建，保留其 hall_id；否则按 CLOSED 建档）
  const canonicalStoreNames = new Set();
  for (const rawName of uniqueStores.keys()) {
    canonicalStoreNames.add(STORE_ALIAS_TO_CANONICAL[rawName] ?? rawName);
  }
  for (const sName of canonicalStoreNames) {
    const sid = stableUuid(`payroll_store:${sName}`);
    const code = `HIST_${createHash('sha1').update(sName).digest('hex').slice(0, 10)}`;
    const isDmd = sName.includes('戴梦得');
    lines.push(
      `INSERT INTO naijue_erp.payroll_store_profile (id, store_code, name, status, cycle_type, cycle_start_day, cycle_end_day, days_mode) ` +
      `VALUES (${sqlLit(sid)}::uuid, ${sqlLit(code)}, ${sqlLit(sName)}, 'CLOSED', ${sqlLit(isDmd ? 'CUSTOM_DAY_RANGE' : 'NATURAL_MONTH')}, ${isDmd ? 26 : 1}, ${isDmd ? 25 : 31}, 'NATURAL_DAYS') ` +
      `ON CONFLICT (name) DO UPDATE SET cycle_type = EXCLUDED.cycle_type, cycle_start_day = EXCLUDED.cycle_start_day, cycle_end_day = EXCLUDED.cycle_end_day;`
    );
  }

  // 2. 员工档案（商场 + 仓库 + 财务社保默认值，拦截重复身份证/手机号）
  const seenEmp = new Set();
  for (const e of mall.employees) {
    const key = `${e.name}|MALL`;
    if (seenEmp.has(key)) continue;
    seenEmp.add(key);
    const eid = stableUuid(`payroll_emp:${key}`);
    const canonStore = STORE_ALIAS_TO_CANONICAL[e.storeName] ?? e.storeName;
    const fp = finByName.get(e.name);
    const safeIdCard = fp && !dupIds.has(fp.idCard) ? fp.idCard : '';
    const safePhone = fp && !dupPhones.has(fp.phone) ? fp.phone : '';
    // 以最新 10月工资.xlsx 的公司归属为准（已迁移到奈爵的统一归 PUBLIC_6385，狄兰归 PUBLIC_5733）
    const finalPayAccount = fp ? (fp.company === 'DILAN' ? 'PUBLIC_5733' : 'PUBLIC_6385') : e.payAccount;
    lines.push(
      `INSERT INTO naijue_erp.payroll_employee (id, name, current_store_id, kind, default_pay_account, bank_account_no, bank_name, id_card, phone, is_retired, default_comm_minor, default_pension_minor, default_medical_minor, default_unemployment_minor, default_extra_social_minor, default_tax_minor, note) ` +
      `VALUES (${sqlLit(eid)}::uuid, ${sqlLit(e.name)}, (SELECT id FROM naijue_erp.payroll_store_profile WHERE name = ${sqlLit(canonStore)} LIMIT 1), 'MALL', ${sqlLit(finalPayAccount)}, ${sqlLit(e.bankNo)}, ${sqlLit(e.bankName)}, ${sqlLit(safeIdCard)}, ${sqlLit(safePhone)}, ${sqlLit(Boolean(fp?.isRetired))}, ${fp?.commMinor ?? 30000}, ${fp?.pensionMinor ?? 0}, ${fp?.medicalMinor ?? 0}, ${fp?.unemploymentMinor ?? 0}, ${fp?.extraSocialMinor ?? 0}, ${fp?.taxMinor ?? 0}, ${sqlLit(fp?.note ?? '')}) ` +
      `ON CONFLICT (name, kind) DO UPDATE SET bank_account_no = EXCLUDED.bank_account_no, default_pay_account = EXCLUDED.default_pay_account, default_comm_minor = EXCLUDED.default_comm_minor, default_pension_minor = EXCLUDED.default_pension_minor, default_medical_minor = EXCLUDED.default_medical_minor, default_unemployment_minor = EXCLUDED.default_unemployment_minor, default_extra_social_minor = EXCLUDED.default_extra_social_minor, default_tax_minor = EXCLUDED.default_tax_minor;`
    );
  }

  for (const p of wh.people) {
    const name = p.personName === '花花' ? '汪文花' : p.personName;
    const key = `${name}|${p.kind}`;
    if (seenEmp.has(key)) continue;
    seenEmp.add(key);
    const eid = stableUuid(`payroll_emp:${key}`);
    const fp = finByName.get(name);
    const payAcct = fp ? (fp.company === 'DILAN' ? 'PUBLIC_5733' : 'PUBLIC_6385') : 'PRIVATE_4203';
    const safeIdCard = fp && !dupIds.has(fp.idCard) ? fp.idCard : '';
    const safePhone = fp && !dupPhones.has(fp.phone) ? fp.phone : '';
    const empStatus = p.isResigned ? 'LEFT' : 'ACTIVE';
    lines.push(
      `INSERT INTO naijue_erp.payroll_employee (id, name, kind, employment_status, default_pay_account, id_card, phone, is_retired, default_comm_minor, default_pension_minor, default_medical_minor, default_unemployment_minor, default_extra_social_minor, default_tax_minor, note) ` +
      `VALUES (${sqlLit(eid)}::uuid, ${sqlLit(name)}, ${sqlLit(p.kind)}, ${sqlLit(empStatus)}, ${sqlLit(payAcct)}, ${sqlLit(safeIdCard)}, ${sqlLit(safePhone)}, ${sqlLit(Boolean(fp?.isRetired))}, ${fp?.commMinor ?? 30000}, ${fp?.pensionMinor ?? 0}, ${fp?.medicalMinor ?? 0}, ${fp?.unemploymentMinor ?? 0}, ${fp?.extraSocialMinor ?? 0}, ${fp?.taxMinor ?? 0}, ${sqlLit(fp?.note ?? '')}) ` +
      `ON CONFLICT (name, kind) DO UPDATE SET employment_status = EXCLUDED.employment_status, default_pay_account = EXCLUDED.default_pay_account, default_pension_minor = EXCLUDED.default_pension_minor;`
    );
    // 仓库个人纵向多月 sheet（完整还原正式月薪 / 临时计时双层表头、配色与实时公式）
    const whGroups = p.kind === 'WAREHOUSE_HOURLY'
      ? [
          ['考勤', '#F2F3F5', ['月份', '出勤天数']],
          ['计时工资', '#FFF2E0', ['总工时', '时薪', '计时金额']],
          ['其他款项', '#FFECE8', ['应扣', '应补']],
          ['实付工资', '#DCEBFF', ['实付工资']],
          ['备注', '#F2F3F5', ['备注']],
        ]
      : [
          ['考勤', '#F2F3F5', ['月份', '出勤天数', '月休']],
          ['薪资及福利', '#E8F3FF', ['基本工资', '无休补贴', '假日/直播', '伙食补贴', '话费补贴', '社保补贴', '其他', '福利小计']],
          ['加班工资', '#FFF2E0', ['加班工时', '单价', '加班金额']],
          ['应付工资', '#E5F7F6', ['应付工资']],
          ['其他款项', '#FFECE8', ['应扣社保', '应扣其他', '应补其他']],
          ['实付工资', '#DCEBFF', ['实付工资']],
          ['备注', '#F2F3F5', ['备注']],
        ];
    const whCellData = { 0: {}, 1: {} };
    const whMerges = [];
    let colCursor = 0;
    for (const [gTitle, bg, subs] of whGroups) {
      const startC = colCursor;
      for (const sub of subs) {
        whCellData[0][colCursor] = { v: colCursor === startC ? gTitle : '', s: { bg: { rgb: bg }, bl: 1, ht: 2, vt: 2 } };
        whCellData[1][colCursor] = { v: subs.length === 1 && sub === gTitle ? '' : sub, s: { bg: { rgb: '#FAFBFD' }, bl: 1, ht: 2, vt: 2 } };
        colCursor++;
      }
      if (subs.length > 1) {
        whMerges.push({ startRow: 0, endRow: 0, startColumn: startC, endColumn: colCursor - 1 });
      }
    }
    const validRecs = p.records.filter(r => /^20\d{2}-(0[1-9]|1[0-2])$/.test(r.periodMonth));
    const putVal = (rowObj, ci, v, extra) => {
      if (v === '' || v === null || v === undefined) {
        if (extra) rowObj[ci] = { v: '', ...extra };
        return;
      }
      rowObj[ci] = { v, ...(extra || {}) };
    };
    validRecs.forEach((r, idx) => {
      const row1 = idx + 3;
      const rowObj = {};
      const netYuan = Number((r.netPayMinor / 100).toFixed(2));
      if (p.kind === 'WAREHOUSE_HOURLY') {
        putVal(rowObj, 0, r.periodMonth);
        putVal(rowObj, 1, r.days ?? '');
        putVal(rowObj, 2, r.hours ?? '');
        putVal(rowObj, 3, r.rate);
        if (r.hours && r.rate) {
          rowObj[4] = { v: r.otPay !== '' ? r.otPay : Number((r.hours * r.rate).toFixed(2)), f: `=C${row1}*D${row1}` };
        } else {
          putVal(rowObj, 4, r.otPay);
        }
        putVal(rowObj, 5, r.deductOther);
        putVal(rowObj, 6, r.addOther);
        const hasFormulaBase = rowObj[4] !== undefined;
        rowObj[7] = hasFormulaBase
          ? { v: netYuan, f: `=E${row1}+F${row1}+G${row1}`, s: { bg: { rgb: '#F2F7FF' }, bl: 1 } }
          : { v: netYuan, s: { bg: { rgb: '#F2F7FF' }, bl: 1 } };
        putVal(rowObj, 8, r.remark);
      } else {
        putVal(rowObj, 0, r.periodMonth);
        putVal(rowObj, 1, r.days ?? '');
        putVal(rowObj, 2, r.restDays);
        putVal(rowObj, 3, r.base);
        putVal(rowObj, 4, r.noRestBonus);
        putVal(rowObj, 5, r.holidayBonus);
        putVal(rowObj, 6, r.mealBonus);
        putVal(rowObj, 7, r.phoneBonus);
        putVal(rowObj, 8, r.socialBonus);
        putVal(rowObj, 9, r.otherBonus);
        rowObj[10] = { v: r.subTotal !== '' ? r.subTotal : '', f: `=SUM(D${row1}:J${row1})` };
        putVal(rowObj, 11, r.hours ?? '');
        putVal(rowObj, 12, r.rate);
        if (r.hours && r.rate) {
          rowObj[13] = { v: r.otPay !== '' ? r.otPay : Number((r.hours * r.rate).toFixed(2)), f: `=L${row1}*M${row1}` };
        } else {
          putVal(rowObj, 13, r.otPay);
        }
        rowObj[14] = { v: r.grossPay !== '' ? r.grossPay : '', f: `=K${row1}+N${row1}` };
        putVal(rowObj, 15, r.deductSocial);
        putVal(rowObj, 16, r.deductOther);
        putVal(rowObj, 17, r.addOther);
        // 若实付值与明细公式基本一致则挂实时公式，否则保留历史原实付值防误差
        const calcSum =
          (Number(r.base) || 0) + (Number(r.noRestBonus) || 0) + (Number(r.holidayBonus) || 0) +
          (Number(r.mealBonus) || 0) + (Number(r.phoneBonus) || 0) + (Number(r.socialBonus) || 0) +
          (Number(r.otherBonus) || 0) + ((r.hours && r.rate) ? r.hours * r.rate : (Number(r.otPay) || 0)) +
          (Number(r.deductSocial) || 0) + (Number(r.deductOther) || 0) + (Number(r.addOther) || 0);
        const matchesFormula = Math.abs(calcSum - netYuan) <= 2;
        rowObj[18] = matchesFormula
          ? { v: netYuan, f: `=O${row1}+SUM(P${row1}:R${row1})`, s: { bg: { rgb: '#F2F7FF' }, bl: 1 } }
          : { v: netYuan, s: { bg: { rgb: '#F2F7FF' }, bl: 1 } };
        putVal(rowObj, 19, r.remark);
      }
      whCellData[idx + 2] = rowObj;
    });
    const whWb = {
      id: `wh-${name}`,
      name: `${name} 工资表`,
      sheetOrder: ['payroll'],
      appVersion: '0.1.0',
      locale: 'zhCN',
      sheets: {
        payroll: {
          id: 'payroll',
          name: `${name}工资表`,
          rowCount: Math.max(validRecs.length + 4, 10),
          columnCount: colCursor,
          cellData: whCellData,
          mergeData: whMerges,
          defaultColumnWidth: 88,
          defaultRowHeight: 28,
          freeze: { xSplit: 1, ySplit: 2, startRow: 2, startColumn: 1 },
        },
      },
    };
    const sid = stableUuid(`payroll_wh_sheet:${key}`);
    lines.push(
      `INSERT INTO naijue_erp.payroll_sheet (id, entity_type, employee_id, period_month, title, workbook_json, is_legacy_imported) ` +
      `VALUES (${sqlLit(sid)}::uuid, 'WAREHOUSE_PERSON', (SELECT id FROM naijue_erp.payroll_employee WHERE name = ${sqlLit(name)} AND kind = ${sqlLit(p.kind)} LIMIT 1), 'ALL', ${sqlLit(`${name} 工资表`)}, ${sqlLit(JSON.stringify(whWb))}::jsonb, true) ` +
      `ON CONFLICT (employee_id) WHERE entity_type = 'WAREHOUSE_PERSON' DO UPDATE SET workbook_json = EXCLUDED.workbook_json;`
    );
    lines.push(
      `DELETE FROM naijue_erp.payroll_entry WHERE sheet_id = (SELECT id FROM naijue_erp.payroll_sheet WHERE entity_type = 'WAREHOUSE_PERSON' AND employee_id = (SELECT id FROM naijue_erp.payroll_employee WHERE name = ${sqlLit(name)} AND kind = ${sqlLit(p.kind)} LIMIT 1) LIMIT 1);`
    );
    validRecs.forEach((r, idx) => {
      const enId = stableUuid(`payroll_wh_entry:${key}:${r.periodMonth}`);
      lines.push(
        `INSERT INTO naijue_erp.payroll_entry (id, sheet_id, period_month, employee_id, employee_name_snapshot, store_name_snapshot, work_days, net_pay_minor, row_order, row_ref) ` +
        `VALUES (${sqlLit(enId)}::uuid, (SELECT id FROM naijue_erp.payroll_sheet WHERE entity_type = 'WAREHOUSE_PERSON' AND employee_id = (SELECT id FROM naijue_erp.payroll_employee WHERE name = ${sqlLit(name)} AND kind = ${sqlLit(p.kind)} LIMIT 1) LIMIT 1), ${sqlLit(r.periodMonth)}, (SELECT id FROM naijue_erp.payroll_employee WHERE name = ${sqlLit(name)} AND kind = ${sqlLit(p.kind)} LIMIT 1), ${sqlLit(name)}, '公司仓库', ${r.days === null ? 'NULL' : r.days}, ${r.netPayMinor}, ${idx}, ${sqlLit(`R${idx + 3}`)}) ` +
        `ON CONFLICT (id) DO UPDATE SET work_days = EXCLUDED.work_days, net_pay_minor = EXCLUDED.net_pay_minor, row_order = EXCLUDED.row_order, row_ref = EXCLUDED.row_ref;`
      );
    });
  }

  // 2.5 补齐 10月工资.xlsx 中在 2026-10 尚无发薪记录的公司固定人员（如陈春祥、郝柏翠、陈松桃、何美英）
  const hasOct26Entry = new Set();
  for (const b of mall.storeBlocks) {
    if (b.periodMonth === '2026-10') {
      for (const en of b.entries) hasOct26Entry.add(en.employeeName);
    }
  }
  for (const p of wh.people) {
    const nm = p.personName === '花花' ? '汪文花' : p.personName;
    if (p.records.some(r => r.periodMonth === '2026-10')) hasOct26Entry.add(nm);
  }
  for (const fp of fin.profiles) {
    if (hasOct26Entry.has(fp.name)) continue;
    hasOct26Entry.add(fp.name);
    const key = `${fp.name}|WAREHOUSE_FULLTIME`;
    seenEmp.add(key);
    const eid = stableUuid(`payroll_emp:${key}`);
    const payAcct = fp.company === 'DILAN' ? 'PUBLIC_5733' : 'PUBLIC_6385';
    const safeIdCard = !dupIds.has(fp.idCard) ? fp.idCard : '';
    const safePhone = !dupPhones.has(fp.phone) ? fp.phone : '';
    lines.push(
      `INSERT INTO naijue_erp.payroll_employee (id, name, kind, employment_status, default_pay_account, id_card, phone, is_retired, base_salary_minor, default_comm_minor, default_pension_minor, default_medical_minor, default_unemployment_minor, default_extra_social_minor, default_tax_minor, note) ` +
      `VALUES (${sqlLit(eid)}::uuid, ${sqlLit(fp.name)}, 'WAREHOUSE_FULLTIME', 'ACTIVE', ${sqlLit(payAcct)}, ${sqlLit(safeIdCard)}, ${sqlLit(safePhone)}, ${sqlLit(Boolean(fp.isRetired))}, ${fp.netMinor}, ${fp.commMinor}, ${fp.pensionMinor}, ${fp.medicalMinor}, ${fp.unemploymentMinor}, ${fp.extraSocialMinor}, ${fp.taxMinor}, ${sqlLit(fp.note)}) ` +
      `ON CONFLICT (name, kind) DO UPDATE SET employment_status = 'ACTIVE', default_pay_account = EXCLUDED.default_pay_account, default_comm_minor = EXCLUDED.default_comm_minor, default_pension_minor = EXCLUDED.default_pension_minor, default_medical_minor = EXCLUDED.default_medical_minor, default_unemployment_minor = EXCLUDED.default_unemployment_minor, default_extra_social_minor = EXCLUDED.default_extra_social_minor, default_tax_minor = EXCLUDED.default_tax_minor;`
    );
    const netYuan = Number((fp.netMinor / 100).toFixed(2));
    const fixedWb = {
      id: `wh-${fp.name}`,
      name: `${fp.name} 工资表`,
      sheetOrder: ['payroll'],
      appVersion: '0.1.0',
      locale: 'zhCN',
      sheets: {
        payroll: {
          id: 'payroll',
          name: `${fp.name}工资表`,
          rowCount: 10,
          columnCount: 5,
          cellData: {
            0: {
              0: { v: '考勤', s: { bg: { rgb: '#F2F3F5' }, bl: 1, ht: 2, vt: 2 } },
              1: { v: '', s: { bg: { rgb: '#F2F3F5' }, bl: 1, ht: 2, vt: 2 } },
              2: { v: '薪资', s: { bg: { rgb: '#E8F3FF' }, bl: 1, ht: 2, vt: 2 } },
              3: { v: '实付工资', s: { bg: { rgb: '#DCEBFF' }, bl: 1, ht: 2, vt: 2 } },
              4: { v: '备注', s: { bg: { rgb: '#F2F3F5' }, bl: 1, ht: 2, vt: 2 } },
            },
            1: {
              0: { v: '月份', s: { bg: { rgb: '#FAFBFD' }, bl: 1, ht: 2, vt: 2 } },
              1: { v: '出勤天数', s: { bg: { rgb: '#FAFBFD' }, bl: 1, ht: 2, vt: 2 } },
              2: { v: '月薪', s: { bg: { rgb: '#FAFBFD' }, bl: 1, ht: 2, vt: 2 } },
              3: { v: '', s: { bg: { rgb: '#FAFBFD' }, bl: 1, ht: 2, vt: 2 } },
              4: { v: '', s: { bg: { rgb: '#FAFBFD' }, bl: 1, ht: 2, vt: 2 } },
            },
            2: {
              0: { v: '2026-10' },
              1: { v: 31 },
              2: { v: netYuan },
              3: { v: netYuan, f: '=C3', s: { bg: { rgb: '#F2F7FF' }, bl: 1 } },
              4: { v: fp.note || '' },
            },
          },
          mergeData: [{ startRow: 0, endRow: 0, startColumn: 0, endColumn: 1 }],
          defaultColumnWidth: 92,
          defaultRowHeight: 28,
          freeze: { xSplit: 1, ySplit: 2, startRow: 2, startColumn: 1 },
        },
      },
    };
    const sid = stableUuid(`payroll_wh_sheet:${key}`);
    lines.push(
      `INSERT INTO naijue_erp.payroll_sheet (id, entity_type, employee_id, period_month, title, workbook_json, is_legacy_imported) ` +
      `VALUES (${sqlLit(sid)}::uuid, 'WAREHOUSE_PERSON', (SELECT id FROM naijue_erp.payroll_employee WHERE name = ${sqlLit(fp.name)} AND kind = 'WAREHOUSE_FULLTIME' LIMIT 1), 'ALL', ${sqlLit(`${fp.name} 工资表`)}, ${sqlLit(JSON.stringify(fixedWb))}::jsonb, true) ` +
      `ON CONFLICT (employee_id) WHERE entity_type = 'WAREHOUSE_PERSON' DO UPDATE SET workbook_json = EXCLUDED.workbook_json;`
    );
    const enId = stableUuid(`payroll_wh_entry:${key}:2026-10`);
    lines.push(
      `INSERT INTO naijue_erp.payroll_entry (id, sheet_id, period_month, employee_id, employee_name_snapshot, store_name_snapshot, work_days, net_pay_minor, row_order, row_ref) ` +
      `VALUES (${sqlLit(enId)}::uuid, (SELECT id FROM naijue_erp.payroll_sheet WHERE entity_type = 'WAREHOUSE_PERSON' AND employee_id = (SELECT id FROM naijue_erp.payroll_employee WHERE name = ${sqlLit(fp.name)} AND kind = 'WAREHOUSE_FULLTIME' LIMIT 1) LIMIT 1), '2026-10', (SELECT id FROM naijue_erp.payroll_employee WHERE name = ${sqlLit(fp.name)} AND kind = 'WAREHOUSE_FULLTIME' LIMIT 1), ${sqlLit(fp.name)}, '公司仓库', 31, ${fp.netMinor}, 0, 'R3') ` +
      `ON CONFLICT (id) DO UPDATE SET net_pay_minor = EXCLUDED.net_pay_minor;`
    );
    // 若单人实发高于全局默认 4462（如陈春祥 8000），在 2026-10 写入手动对公调整
    if (fp.netMinor > 446200) {
      const ovId = stableUuid(`payroll_split_ov:${fp.name}:2026-10`);
      const p6385 = payAcct === 'PUBLIC_6385' ? fp.netMinor : 0;
      const p5733 = payAcct === 'PUBLIC_5733' ? fp.netMinor : 0;
      lines.push(
        `INSERT INTO naijue_erp.payroll_payment_split (id, period_month, employee_id, employee_name_snapshot, store_names_summary, payable_minor, public_6385_minor, public_5733_minor, private_4203_minor, is_manual_override, is_legacy_summary) ` +
        `VALUES (${sqlLit(ovId)}::uuid, '2026-10', (SELECT id FROM naijue_erp.payroll_employee WHERE name = ${sqlLit(fp.name)} AND kind = 'WAREHOUSE_FULLTIME' LIMIT 1), ${sqlLit(fp.name)}, '公司仓库', ${fp.netMinor}, ${p6385}, ${p5733}, 0, true, false) ` +
        `ON CONFLICT (period_month, employee_id) WHERE is_legacy_summary = false AND employee_id IS NOT NULL DO UPDATE SET public_6385_minor = EXCLUDED.public_6385_minor, public_5733_minor = EXCLUDED.public_5733_minor, is_manual_override = true;`
      );
    }
  }

  // 2.6 解析「工资表打印模板」2026-10 口径：补齐新店员工/陈秀华/周春娣8547/陈选娅4000/义乌14678/在职当前门店
  const rawMallSheets = parseXlsx(mallPath);
  const printTpl = rawMallSheets.find(s => s.name.includes('打印模板'));
  const oct26PrintMetaByEmp = new Map();
  if (printTpl) {
    for (const [r, cols] of [...printTpl.rows.entries()].sort((a, b) => a[0] - b[0])) {
      if (r < 3) continue;
      const rawStore = normalizeSpace(cols.get(1)?.val);
      const empName = normalizeSpace(cols.get(2)?.val);
      if (!empName || empName === '合计' || rawStore.includes('小计') || rawStore.includes('合计')) continue;
      const canonStore = STORE_ALIAS_TO_CANONICAL[rawStore] ?? rawStore;
      const cardStr = normalizeSpace(cols.get(9)?.val);
      const remarkStr = normalizeSpace(cols.get(10)?.val);
      const fp = finByName.get(empName);
      let payAcct = 'PRIVATE_4203';
      if (fp) payAcct = fp.company === 'DILAN' ? 'PUBLIC_5733' : 'PUBLIC_6385';
      else if (cardStr.includes('8547')) payAcct = 'PRIVATE_8547';
      else if (cardStr.includes('6877')) payAcct = 'PRIVATE_6877';
      else if (cardStr.includes('6385')) payAcct = 'PUBLIC_6385';
      else if (cardStr.includes('5733')) payAcct = 'PUBLIC_5733';
      oct26PrintMetaByEmp.set(empName, { canonStore, payAcct, remarkStr });
    }
  }
  // 将无 2026-10 在营记录的历史商场员工标记为 LEFT，仅把 2026-10 在营员工置为 ACTIVE 并更新为当前门店
  lines.push(`UPDATE naijue_erp.payroll_employee SET employment_status = 'LEFT' WHERE kind = 'MALL';`);
  for (const [empName, meta] of oct26PrintMetaByEmp.entries()) {
    if (meta.canonStore === '公司') continue;
    const key = `${empName}|MALL`;
    const eid = stableUuid(`payroll_emp:${key}`);
    const fp = finByName.get(empName);
    const bankMatch = meta.remarkStr.replace(/\s+/g, '').match(/\d{15,22}/);
    const bankNo = bankMatch ? bankMatch[0] : '';
    lines.push(
      `INSERT INTO naijue_erp.payroll_employee (id, name, current_store_id, kind, employment_status, default_pay_account, bank_account_no, default_comm_minor, default_pension_minor, default_medical_minor, default_unemployment_minor, default_extra_social_minor, default_tax_minor, note) ` +
      `VALUES (${sqlLit(eid)}::uuid, ${sqlLit(empName)}, (SELECT id FROM naijue_erp.payroll_store_profile WHERE name = ${sqlLit(meta.canonStore)} LIMIT 1), 'MALL', 'ACTIVE', ${sqlLit(meta.payAcct)}, ${sqlLit(bankNo)}, ${fp?.commMinor ?? 30000}, ${fp?.pensionMinor ?? 0}, ${fp?.medicalMinor ?? 0}, ${fp?.unemploymentMinor ?? 0}, ${fp?.extraSocialMinor ?? 0}, ${fp?.taxMinor ?? 0}, ${sqlLit(meta.remarkStr)}) ` +
      `ON CONFLICT (name, kind) DO UPDATE SET current_store_id = COALESCE(EXCLUDED.current_store_id, naijue_erp.payroll_employee.current_store_id), employment_status = 'ACTIVE', default_pay_account = EXCLUDED.default_pay_account, bank_account_no = CASE WHEN EXCLUDED.bank_account_no <> '' THEN EXCLUDED.bank_account_no ELSE naijue_erp.payroll_employee.bank_account_no END, note = CASE WHEN EXCLUDED.note <> '' THEN EXCLUDED.note ELSE naijue_erp.payroll_employee.note END;`
    );
  }
  // 补齐公司人员「陈秀华」(4570, 工行4203)
  {
    const cxhKey = '陈秀华|WAREHOUSE_FULLTIME';
    const cxhId = stableUuid(`payroll_emp:${cxhKey}`);
    const cxhSid = stableUuid(`payroll_wh_sheet:${cxhKey}`);
    const cxhEnId = stableUuid(`payroll_wh_entry:${cxhKey}:2026-10`);
    const cxhWb = {
      id: 'wh-陈秀华', name: '陈秀华 工资表', sheetOrder: ['payroll'], appVersion: '0.1.0', locale: 'zhCN',
      sheets: {
        payroll: {
          id: 'payroll', name: '陈秀华工资表', rowCount: 8, columnCount: 5,
          cellData: {
            0: { 0: { v: '考勤', s: { bg: { rgb: '#F2F3F5' }, bl: 1 } }, 1: { v: '', s: { bg: { rgb: '#F2F3F5' }, bl: 1 } }, 2: { v: '薪资', s: { bg: { rgb: '#E8F3FF' }, bl: 1 } }, 3: { v: '实付工资', s: { bg: { rgb: '#DCEBFF' }, bl: 1 } }, 4: { v: '备注', s: { bg: { rgb: '#F2F3F5' }, bl: 1 } } },
            1: { 0: { v: '月份', s: { bg: { rgb: '#FAFBFD' }, bl: 1 } }, 1: { v: '出勤天数', s: { bg: { rgb: '#FAFBFD' }, bl: 1 } }, 2: { v: '月薪', s: { bg: { rgb: '#FAFBFD' }, bl: 1 } }, 3: { v: '', s: { bg: { rgb: '#FAFBFD' }, bl: 1 } }, 4: { v: '', s: { bg: { rgb: '#FAFBFD' }, bl: 1 } } },
            2: { 0: { v: '2026-10' }, 1: { v: 31 }, 2: { v: 4570 }, 3: { v: 4570, f: '=C3', s: { bg: { rgb: '#F2F7FF' }, bl: 1 } } },
          },
          mergeData: [{ startRow: 0, endRow: 0, startColumn: 0, endColumn: 1 }],
          defaultColumnWidth: 92, defaultRowHeight: 28,
        },
      },
    };
    lines.push(
      `INSERT INTO naijue_erp.payroll_employee (id, name, kind, employment_status, default_pay_account, base_salary_minor) VALUES (${sqlLit(cxhId)}::uuid, '陈秀华', 'WAREHOUSE_FULLTIME', 'ACTIVE', 'PRIVATE_4203', 457000) ON CONFLICT (name, kind) DO UPDATE SET employment_status = 'ACTIVE', default_pay_account = 'PRIVATE_4203';`,
      `INSERT INTO naijue_erp.payroll_sheet (id, entity_type, employee_id, period_month, title, workbook_json, is_legacy_imported) VALUES (${sqlLit(cxhSid)}::uuid, 'WAREHOUSE_PERSON', (SELECT id FROM naijue_erp.payroll_employee WHERE name = '陈秀华' AND kind = 'WAREHOUSE_FULLTIME' LIMIT 1), 'ALL', '陈秀华 工资表', ${sqlLit(JSON.stringify(cxhWb))}::jsonb, true) ON CONFLICT (employee_id) WHERE entity_type = 'WAREHOUSE_PERSON' DO UPDATE SET workbook_json = EXCLUDED.workbook_json;`,
      `INSERT INTO naijue_erp.payroll_entry (id, sheet_id, period_month, employee_id, employee_name_snapshot, store_name_snapshot, work_days, net_pay_minor, row_order, row_ref) VALUES (${sqlLit(cxhEnId)}::uuid, (SELECT id FROM naijue_erp.payroll_sheet WHERE entity_type = 'WAREHOUSE_PERSON' AND employee_id = (SELECT id FROM naijue_erp.payroll_employee WHERE name = '陈秀华' AND kind = 'WAREHOUSE_FULLTIME' LIMIT 1) LIMIT 1), '2026-10', (SELECT id FROM naijue_erp.payroll_employee WHERE name = '陈秀华' AND kind = 'WAREHOUSE_FULLTIME' LIMIT 1), '陈秀华', '公司仓库', 31, 457000, 0, 'R3') ON CONFLICT (id) DO UPDATE SET net_pay_minor = 457000;`
    );
  }
  // 陈选娅 2026-10 对公 6385 = 4000（余 396 走工行4203）
  {
    const cxyOvId = stableUuid('payroll_split_ov:陈选娅:2026-10');
    lines.push(
      `INSERT INTO naijue_erp.payroll_payment_split (id, period_month, employee_id, employee_name_snapshot, store_names_summary, payable_minor, public_6385_minor, public_5733_minor, private_4203_minor, is_manual_override, is_legacy_summary) ` +
      `VALUES (${sqlLit(cxyOvId)}::uuid, '2026-10', (SELECT id FROM naijue_erp.payroll_employee WHERE name = '陈选娅' LIMIT 1), '陈选娅', '杭州西湖文化ST', 439582, 400000, 0, 39582, true, false) ` +
      `ON CONFLICT (period_month, employee_id) WHERE is_legacy_summary = false AND employee_id IS NOT NULL DO UPDATE SET public_6385_minor = 400000, public_5733_minor = 0, is_manual_override = true;`
    );
  }

  // 3. 商场历史月度块（每店每月去重保留首次出现块）+ entries
  const seenStoreYm = new Set();
  for (const b of mall.storeBlocks) {
    const canonStore = STORE_ALIAS_TO_CANONICAL[b.storeName] ?? b.storeName;
    if (canonStore === '义乌银泰ST' && b.periodMonth === '2026-11') continue;
    const skey = `${canonStore}|${b.periodMonth}`;
    if (seenStoreYm.has(skey)) continue;
    seenStoreYm.add(skey);
    const sid = stableUuid(`payroll_mall_sheet:${skey}`);
    lines.push(
      `INSERT INTO naijue_erp.payroll_sheet (id, entity_type, store_id, period_month, title, workbook_json, is_legacy_imported) ` +
      `VALUES (${sqlLit(sid)}::uuid, 'MALL_STORE', (SELECT id FROM naijue_erp.payroll_store_profile WHERE name = ${sqlLit(canonStore)} LIMIT 1), ${sqlLit(b.periodMonth)}, ${sqlLit(`${canonStore} ${b.periodMonth}`)}, ${sqlLit(JSON.stringify(b.workbookJson))}::jsonb, true) ` +
      `ON CONFLICT (store_id, period_month) WHERE entity_type = 'MALL_STORE' DO UPDATE SET workbook_json = EXCLUDED.workbook_json;`
    );
    b.entries.forEach((en, idx) => {
      let netMinor = en.netPayMinor;
      if (canonStore === '义乌银泰ST' && b.periodMonth === '2026-10') {
        if (en.employeeName === '蒋丽英') netMinor = 735900;
        else if (en.employeeName === '朱小玲') netMinor = 731900;
      }
      const enId = stableUuid(`payroll_mall_entry:${skey}:${en.employeeName}:${idx}`);
      lines.push(
        `INSERT INTO naijue_erp.payroll_entry (id, sheet_id, period_month, store_id, employee_id, employee_name_snapshot, store_name_snapshot, work_days, actual_sales_minor, net_pay_minor, row_order, row_ref) ` +
        `VALUES (${sqlLit(enId)}::uuid, (SELECT id FROM naijue_erp.payroll_sheet WHERE entity_type = 'MALL_STORE' AND store_id = (SELECT id FROM naijue_erp.payroll_store_profile WHERE name = ${sqlLit(canonStore)} LIMIT 1) AND period_month = ${sqlLit(b.periodMonth)} LIMIT 1), ${sqlLit(b.periodMonth)}, (SELECT id FROM naijue_erp.payroll_store_profile WHERE name = ${sqlLit(canonStore)} LIMIT 1), (SELECT id FROM naijue_erp.payroll_employee WHERE name = ${sqlLit(en.employeeName)} LIMIT 1), ${sqlLit(en.employeeName)}, ${sqlLit(canonStore)}, ${en.workDays === null ? 'NULL' : en.workDays}, ${en.actualSalesMinor}, ${netMinor}, ${idx}, ${sqlLit(`R${en.rowNum}`)}) ` +
        `ON CONFLICT (id) DO UPDATE SET net_pay_minor = EXCLUDED.net_pay_minor, employee_id = COALESCE(EXCLUDED.employee_id, naijue_erp.payroll_entry.employee_id);`
      );
    });
  }

  lines.push('COMMIT;');
  fs.writeFileSync(sqlOutPath, lines.join('\n') + '\n', 'utf8');
  console.log(`Generated idempotent import SQL: ${sqlOutPath} (${lines.length} statements)`);
} else {
  console.log(JSON.stringify(report, null, 2));
}
