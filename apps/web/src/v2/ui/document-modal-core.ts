export const DOCUMENT_HISTORY_ACTION_LABELS: Readonly<Record<string, string>> = Object.freeze({
  CREATE: '创建',
  SAVE: '保存修改',
  APPROVE: '审核',
  UNAPPROVE: '弃审',
  VOID: '删除',
});

const BEIJING_SECONDS_FORMATTER = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

export function formatDocumentHistoryTime(
  iso: string | null | undefined,
  mode: 'local-minute' | 'beijing-second' = 'local-minute',
): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  if (mode === 'beijing-second') {
    const parts = Object.fromEntries(BEIJING_SECONDS_FORMATTER.formatToParts(d).map(pt => [pt.type, pt.value]));
    return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second}`;
  }
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function formatDocumentHistoryVersionChange(oldVersion: number | null, newVersion: number): string {
  return oldVersion === null ? `→ v${newVersion}` : `v${oldVersion} → v${newVersion}`;
}

export interface DocumentLabelLineInput {
  readonly skuId: string;
  readonly productCode: string;
  readonly productName: string;
  readonly colorName: string;
  readonly fitName: string;
  readonly sizeName: string;
  readonly quantity: string;
}

export interface MergedDocumentLabelRow {
  readonly skuId: string;
  readonly productCode: string;
  readonly productName: string;
  readonly colorName: string;
  readonly fitName: string;
  readonly sizeName: string;
  readonly quantity: number;
  readonly rawQtyText: string;
}

const MAX_LABEL_PRINT_QUANTITY = 1_000_000n;

export function mergeDocumentLabelLines(lines: readonly DocumentLabelLineInput[]): {
  readonly rows: readonly MergedDocumentLabelRow[];
  readonly overLimit: boolean;
} {
  const bySku = new Map<string, Omit<MergedDocumentLabelRow, 'quantity' | 'rawQtyText'> & { sum: bigint }>();
  let overLimit = false;
  for (const ln of lines) {
    const s = ln.quantity.trim().replace(/^-/, '');
    if (!s || s === '0') continue;
    if (!/^[0-9]+$/.test(s)) {
      overLimit = true;
      continue;
    }
    const nextSum = (bySku.get(ln.skuId)?.sum ?? 0n) + BigInt(s);
    if (nextSum > MAX_LABEL_PRINT_QUANTITY) overLimit = true;
    bySku.set(ln.skuId, {
      skuId: ln.skuId,
      productCode: ln.productCode,
      productName: ln.productName,
      colorName: ln.colorName,
      fitName: ln.fitName,
      sizeName: ln.sizeName,
      sum: nextSum,
    });
  }
  return {
    rows: [...bySku.values()].map(x => ({
      skuId: x.skuId,
      productCode: x.productCode,
      productName: x.productName,
      colorName: x.colorName,
      fitName: x.fitName,
      sizeName: x.sizeName,
      quantity: x.sum <= MAX_LABEL_PRINT_QUANTITY ? Number(x.sum) : 0,
      rawQtyText: x.sum.toString(),
    })),
    overLimit,
  };
}

export function isValidDocumentLabelQuantity(raw: string): boolean {
  const t = raw.trim();
  return t === '' || (/^[0-9]+$/.test(t) && Number(t) <= 1_000_000);
}
