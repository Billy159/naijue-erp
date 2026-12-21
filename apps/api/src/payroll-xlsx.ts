import { deflateRawSync, inflateRawSync } from "node:zlib";

export interface FinancePayrollXlsxData {
  readonly dilan?: readonly Record<string, unknown>[];
  readonly naijue?: readonly Record<string, unknown>[];
}

const esc = (v: unknown): string =>
  String(v ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

function minorToYuan(v: unknown): number {
  const n = Number(v ?? 0);
  if (!Number.isFinite(n)) return 0;
  return Math.round(n) / 100;
}

function crc32(b: Buffer): number {
  let c = 0xffffffff;
  for (const x of b) {
    c ^= x;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function zip(files: readonly [string, string][]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let off = 0;
  for (const [name, str] of files) {
    const n = Buffer.from(name);
    const raw = Buffer.from(str);
    const d = deflateRawSync(raw);
    const crc = crc32(raw);
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0);
    h.writeUInt16LE(20, 4);
    h.writeUInt16LE(8, 8);
    h.writeUInt32LE(crc, 14);
    h.writeUInt32LE(d.length, 18);
    h.writeUInt32LE(raw.length, 22);
    h.writeUInt16LE(n.length, 26);
    locals.push(h, n, d);

    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(20, 4);
    c.writeUInt16LE(20, 6);
    c.writeUInt16LE(8, 10);
    c.writeUInt32LE(crc, 16);
    c.writeUInt32LE(d.length, 20);
    c.writeUInt32LE(raw.length, 24);
    c.writeUInt16LE(n.length, 28);
    c.writeUInt32LE(off, 42);
    centrals.push(c, n);
    off += h.length + n.length + d.length;
  }
  const cdSize = centrals.reduce((x, y) => x + y.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cdSize, 12);
  eocd.writeUInt32LE(off, 16);
  return Buffer.concat([...locals, ...centrals, eocd]);
}

function colLetter(idx0: number): string {
  let n = idx0 + 1;
  let out = "";
  while (n > 0) {
    n -= 1;
    out = String.fromCharCode(65 + (n % 26)) + out;
    n = Math.floor(n / 26);
  }
  return out;
}

function buildFinanceSheetRows(title: string, rows: readonly Record<string, unknown>[]): readonly (readonly unknown[])[] {
  const header = [
    "序号",
    "姓名",
    "基本工资",
    "通讯费",
    "应发工资",
    "应扣养老",
    "应扣医疗",
    "应扣失业",
    "个税",
    "补扣社保",
    "扣款合计",
    "实发金额",
    "身份证号码",
    "手机号",
    "备注",
  ];
  const out: unknown[][] = [[title], [], header];
  const dataStart = 4; // 1-based Excel row index
  rows.forEach((r, i) => {
    const rowNum = dataStart + i;
    out.push([
      i + 1,
      r.employeeName ?? r.name ?? "",
      `=E${rowNum}-D${rowNum}`,
      minorToYuan(r.commMinor ?? r.comm ?? 0),
      `=L${rowNum}+K${rowNum}`,
      minorToYuan(r.pensionMinor ?? 0),
      minorToYuan(r.medicalMinor ?? 0),
      minorToYuan(r.unemploymentMinor ?? 0),
      minorToYuan(r.taxMinor ?? 0),
      minorToYuan(r.extraSocialMinor ?? 0),
      `=SUM(F${rowNum}:J${rowNum})`,
      minorToYuan(r.netMinor ?? 0),
      r.idCard ?? "",
      r.phone ?? "",
      r.note ?? "",
    ]);
  });
  const dataEnd = dataStart + Math.max(rows.length - 1, 0);
  if (rows.length > 0) {
    out.push([
      "",
      "合计",
      `=SUM(C${dataStart}:C${dataEnd})`,
      `=SUM(D${dataStart}:D${dataEnd})`,
      `=SUM(E${dataStart}:E${dataEnd})`,
      `=SUM(F${dataStart}:F${dataEnd})`,
      `=SUM(G${dataStart}:G${dataEnd})`,
      `=SUM(H${dataStart}:H${dataEnd})`,
      `=SUM(I${dataStart}:I${dataEnd})`,
      `=SUM(J${dataStart}:J${dataEnd})`,
      `=SUM(K${dataStart}:K${dataEnd})`,
      `=SUM(L${dataStart}:L${dataEnd})`,
      "",
      "",
      "",
    ]);
  }
  return out;
}

function worksheetXml(rows: readonly (readonly unknown[])[]): string {
  const body = rows
    .map((r, ri) => {
      const cells = r
        .map((v, ci) => {
          const ref = `${colLetter(ci)}${ri + 1}`;
          if (typeof v === "string" && v.startsWith("=")) {
            return `<c r="${ref}"><f>${esc(v.slice(1))}</f></c>`;
          }
          if (typeof v === "number" && Number.isFinite(v)) {
            return `<c r="${ref}"><v>${v}</v></c>`;
          }
          if (v === "" || v === null || v === undefined) return "";
          return `<c r="${ref}" t="inlineStr"><is><t>${esc(v)}</t></is></c>`;
        })
        .join("");
      return `<row r="${ri + 1}">${cells}</row>`;
    })
    .join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${body}</sheetData></worksheet>`;
}

function buildWorkbook(names: readonly string[], sheets: readonly (readonly (readonly unknown[])[])[]): Buffer {
  const safeNames = names.length > 0 ? names : ["工资表"];
  const safeSheets = sheets.length > 0 ? sheets : [[]];
  const files: [string, string][] = [
    [
      "[Content_Types].xml",
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${safeNames.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("")}</Types>`,
    ],
    [
      "_rels/.rels",
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    ],
    [
      "xl/workbook.xml",
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${safeNames.map((n, i) => `<sheet name="${esc(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets></workbook>`,
    ],
    [
      "xl/_rels/workbook.xml.rels",
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${safeNames.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}</Relationships>`,
    ],
  ];
  safeSheets.forEach((s, i) => files.push([`xl/worksheets/sheet${i + 1}.xml`, worksheetXml(s)]));
  return zip(files);
}

export function buildFinancePayrollXlsx(month: string, data: FinancePayrollXlsxData): Buffer {
  const ym = month || "当月";
  return buildWorkbook(
    ["狄兰职工工资", "奈爵职工工资"],
    [
      buildFinanceSheetRows(`杭州狄兰服饰有限公司工资表（${ym}）`, data.dilan ?? []),
      buildFinanceSheetRows(`浙江奈爵服饰有限公司工资表（${ym}）`, data.naijue ?? []),
    ],
  );
}

export function buildOriginalStructureXlsx(data: {
  readonly sheets?: readonly { readonly name: string; readonly rows: readonly Record<string, unknown>[] }[];
}): Buffer {
  const ss = data.sheets ?? [];
  return buildWorkbook(
    ss.map(s => s.name),
    ss.map(s => {
      const keys = Object.keys(s.rows[0] ?? {});
      return keys.length > 0 ? [keys, ...s.rows.map(r => keys.map(k => r[k]))] : [];
    }),
  );
}

export function inspectPayrollXlsx(buffer: Buffer): readonly { name: string; xml: string }[] {
  const out: { name: string; xml: string }[] = [];
  let p = 0;
  while (p + 30 <= buffer.length && buffer.readUInt32LE(p) === 0x04034b50) {
    const method = buffer.readUInt16LE(p + 8);
    const size = buffer.readUInt32LE(p + 18);
    const nl = buffer.readUInt16LE(p + 26);
    const el = buffer.readUInt16LE(p + 28);
    const name = buffer.subarray(p + 30, p + 30 + nl).toString("utf8");
    const start = p + 30 + nl + el;
    const d = buffer.subarray(start, start + size);
    if (name.endsWith(".xml")) out.push({ name, xml: (method === 8 ? inflateRawSync(d) : d).toString("utf8") });
    p = start + size;
  }
  return out;
}
