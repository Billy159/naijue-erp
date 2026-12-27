import { inflate } from "node:zlib";
import { promisify } from "node:util";
const decompress = promisify(inflate);
import type { BtwDetectedFields, LabelKind } from "../../../packages/application/src/label-printing-ports.ts";

const IEND_MARKER = Buffer.from("49454e44ae4260820001", "hex");
const MAX_BTW_INFLATE_BYTES = 32 * 1024 * 1024;

function extractMfcUtf16Strings(dec: Buffer): string[] {
  const out: string[] = [];
  for (let i = 0, n = dec.length; i < n; ) {
    if (i + 4 <= n && dec[i] === 0xff && dec[i + 1] === 0xfe && dec[i + 2] === 0xff) {
      const lb = dec[i + 3]!;
      const charLen = lb < 0xff ? lb : (i + 6 <= n ? dec.readUInt16LE(i + 4) : 0);
      const hdrLen = lb < 0xff ? 4 : 6;
      const start = i + hdrLen, end = start + charLen * 2;
      if (charLen > 0 && end <= n) {
        const s = dec.subarray(start, end).toString("utf16le");
        if (s.trim().length > 0) out.push(s);
        i = end; continue;
      }
    }
    i += 1;
  }
  return out;
}

export async function inspectBtwTemplateBytes(bytes: Buffer, kind: LabelKind): Promise<BtwDetectedFields> {
  const headerAscii = bytes.subarray(0, Math.min(bytes.length, 256)).toString("latin1");
  const isBtwHeader = headerAscii.includes("Bar Tender Format") || headerAscii.includes("Seagull Scientific");
  const markerPos = bytes.lastIndexOf(IEND_MARKER);
  const zpos = markerPos !== -1 ? markerPos + IEND_MARKER.length : bytes.lastIndexOf(Buffer.from([0x78, 0x9c]));
  const fail = (warning: string): BtwDetectedFields => ({ zlibOk: false, hasNamedBarcode: false, hasNamedSize: false, hasColorLine: false, hasFitLine: false, hasModelPattern: false, hasBarcodeValue: false, warning });
  if (!isBtwHeader || zpos === -1 || zpos + 2 > bytes.length || bytes[zpos] !== 0x78 || bytes[zpos + 1] !== 0x9c) {
    return fail(isBtwHeader ? "该文件为早期旧版 .btw，建议用 BarTender 10.1 打开另存后再上传" : "文件内容不是有效的 BarTender (.btw) 模板");
  }
  let dec: Buffer;
  try {
    dec = await decompress(bytes.subarray(zpos), { maxOutputLength: MAX_BTW_INFLATE_BYTES });
  } catch (err) {
    const code = (err as { code?: unknown } | null)?.code;
    if (code === "ERR_BUFFER_TOO_LARGE" || err instanceof RangeError) {
      return fail("标签模板解压体积异常，请确认 .btw 文件未损坏");
    }
    return fail("无法解压 .btw 数据块，请确认文件未损坏");
  }
  const strings = extractMfcUtf16Strings(dec), joined = strings.join("\n");
  const hasNamedBarcode = strings.some(s => /^(?:barcode|条码)$/i.test(s.trim()));
  const hasNamedSize = strings.some(s => /^(?:size_text|model_text|号型|规格|尺码)$/i.test(s.trim()));
  const hasColorLine = /颜色[:：]/.test(joined) || strings.some(s => /^(?:颜色[:：]?|COLOR)$/i.test(s.trim()));
  const hasFitLine = /版型[:：]/.test(joined);
  const hasModelPattern = /\b\d{3}\/\d{2,3}[A-Z]\b/.test(joined);
  const hasBarcodeValue = strings.some(s => /^\d{8,18}$/.test(s.trim()));
  const warning = kind === "PRICE_TAG" && !hasNamedBarcode && !hasBarcodeValue
    ? "未检测到条码字段，请确认该价格牌 .btw 包含条码对象"
    : (!hasNamedSize && !hasModelPattern && !/(?:尺码|规格)[:：]/.test(joined) ? "未检测到号型或尺码字段，打印时将保持原文件文字不变" : null);
  return { zlibOk: true, hasNamedBarcode, hasNamedSize, hasColorLine, hasFitLine, hasModelPattern, hasBarcodeValue, warning };
}
