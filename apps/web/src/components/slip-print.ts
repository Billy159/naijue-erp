import type { SalesDetailDto } from '../sales/contracts.ts';
import { isCurrentPureReturn } from '../sales/sales-return-display.ts';
import type { TransferDetailDto } from '../transfers/contracts.ts';
import { transferMatrix } from '../transfers/matrix.ts';
import type { DocumentOutput } from './document-output-contracts.ts';

export type SlipPreviewViewMode = 'print-only' | 'realistic';
export interface SlipPrintConfig { readonly printerName: string; readonly viewMode: SlipPreviewViewMode; readonly offsetXMm: number; readonly offsetYMm: number; readonly salesRowsPerPage: number; readonly transferRowsPerPage: number; readonly hideSalesPrice: boolean; readonly salesTitle: string; readonly transferTitle: string; readonly showAddress: boolean; readonly addressText: string; }
export const SLIP_PRINT_STORAGE_KEY = 'naijue.erp.slipPrintConfig.v1';
export const DEFAULT_SLIP_ADDRESS = '地址：杭州市上城区九堡科兴街多立方公寓16幢8号（杰卫亚服饰）  0571-88951680 18958021881';
export const DEFAULT_SLIP_PRINT_CONFIG: SlipPrintConfig = Object.freeze({ printerName: '', viewMode: 'print-only', offsetXMm: 0, offsetYMm: 0, salesRowsPerPage: 12, transferRowsPerPage: 20, hideSalesPrice: false, salesTitle: '奈爵服饰 · 销货单', transferTitle: '奈爵服饰 · 调拨单', showAddress: true, addressText: DEFAULT_SLIP_ADDRESS });
export interface SlipMatrixRow { readonly groupKey: string; readonly groupLabel: string; readonly sizes: readonly string[]; readonly productName: string; readonly productCode: string; readonly colorLabel: string; readonly quantities: readonly string[]; readonly rowQuantity: string; readonly unitPrice: string | null; readonly rowAmount: string | null; readonly rowAmountMinor: bigint | null; }
export interface SlipSettlementRow { readonly methodName: string; readonly accountName: string; readonly amountText: string; }
export interface SlipPrintDocument {
  readonly kind: 'sales' | 'transfer'; readonly status: 'DRAFT' | 'APPROVED' | 'VOID'; readonly number: string; readonly businessDate: string; readonly slotCount: number; readonly rows: readonly SlipMatrixRow[]; readonly totalQuantity: string; readonly note: string; readonly makerName: string;
  readonly sales?: { readonly warehouseName: string; readonly customerName: string; readonly orderDiscountText: string; readonly grossAmountText: string; readonly netDueText: string; readonly nonGiftQtySummary: string; readonly printerUserName: string; readonly settlements: readonly SlipSettlementRow[]; };
  readonly transfer?: { readonly fromWarehouseName: string; readonly toWarehouseName: string; readonly auditorName: string; readonly summaryText: string | null; };
}
export type SlipPageEntry = { readonly kind: 'group'; readonly label: string; readonly sizes: readonly string[] } | { readonly kind: 'row'; readonly seq: string; readonly row: SlipMatrixRow };
export interface SlipPageSettlementItem { readonly seq: string; readonly methodName: string; readonly accountName: string; readonly amountText: string; }
export interface SlipRenderedPage { readonly pageIndex: number; readonly totalPages: number; readonly isLastPage: boolean; readonly isGoodsPage: boolean; readonly isLastGoodsPage: boolean; readonly headerSizes: readonly string[]; readonly entries: readonly SlipPageEntry[]; readonly pageQuantity: string; readonly pageAmountText: string | null; readonly settlements: readonly SlipPageSettlementItem[]; }

export function formatMinorMoney(minor: string): string {
  const value = BigInt(minor), neg = value < 0n, abs = neg ? -value : value;
  return `${neg ? '-' : ''}${(abs / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${String(abs % 100n).padStart(2, '0')}`;
}
function cleanInline(text: string): string { return text.replace(/\r\n|[\r\n\v\f\u0085\u2028\u2029]/g, '↵'); }
export function clampSlipConfig(input: Partial<SlipPrintConfig> | null | undefined): SlipPrintConfig {
  const src = input ?? {};
  const legacyRows = (src as { readonly rowsPerPage?: unknown }).rowsPerPage;
  const clampNum = (v: unknown, min: number, max: number, fb: number, step: number): number =>
    typeof v === 'number' && Number.isFinite(v) ? Math.round(Math.min(max, Math.max(min, v)) / step) * step : fb;
  return {
    printerName: typeof src.printerName === 'string' ? src.printerName.slice(0, 200) : DEFAULT_SLIP_PRINT_CONFIG.printerName,
    viewMode: src.viewMode === 'realistic' ? 'realistic' : 'print-only',
    offsetXMm: clampNum(src.offsetXMm, -3.5, 3.5, DEFAULT_SLIP_PRINT_CONFIG.offsetXMm, 0.5),
    offsetYMm: clampNum(src.offsetYMm, -3.5, 3.5, DEFAULT_SLIP_PRINT_CONFIG.offsetYMm, 0.5),
    salesRowsPerPage: clampNum(src.salesRowsPerPage ?? legacyRows, 4, 20, DEFAULT_SLIP_PRINT_CONFIG.salesRowsPerPage, 1),
    transferRowsPerPage: clampNum(src.transferRowsPerPage ?? legacyRows, 4, 20, DEFAULT_SLIP_PRINT_CONFIG.transferRowsPerPage, 1),
    hideSalesPrice: typeof src.hideSalesPrice === 'boolean' ? src.hideSalesPrice : DEFAULT_SLIP_PRINT_CONFIG.hideSalesPrice,
    salesTitle: typeof src.salesTitle === 'string' ? cleanInline(src.salesTitle).slice(0, 60) : DEFAULT_SLIP_PRINT_CONFIG.salesTitle,
    transferTitle: typeof src.transferTitle === 'string' ? cleanInline(src.transferTitle).slice(0, 60) : DEFAULT_SLIP_PRINT_CONFIG.transferTitle,
    showAddress: typeof src.showAddress === 'boolean' ? src.showAddress : DEFAULT_SLIP_PRINT_CONFIG.showAddress,
    addressText: typeof src.addressText === 'string' ? cleanInline(src.addressText).slice(0, 160) : DEFAULT_SLIP_PRINT_CONFIG.addressText,
  };
}
export function readSlipPrintConfig(): SlipPrintConfig {
  try { const raw = globalThis.localStorage?.getItem(SLIP_PRINT_STORAGE_KEY); return raw ? clampSlipConfig(JSON.parse(raw) as Partial<SlipPrintConfig>) : DEFAULT_SLIP_PRINT_CONFIG; }
  catch { return DEFAULT_SLIP_PRINT_CONFIG; }
}
export function saveSlipPrintConfig(config: SlipPrintConfig): SlipPrintConfig {
  const normalized = clampSlipConfig(config);
  try { globalThis.localStorage?.setItem(SLIP_PRINT_STORAGE_KEY, JSON.stringify(normalized)); } catch { /* ignore */ }
  return normalized;
}
export function resetSlipPrintConfig(): SlipPrintConfig {
  try { globalThis.localStorage?.removeItem(SLIP_PRINT_STORAGE_KEY); } catch { /* ignore */ }
  return DEFAULT_SLIP_PRINT_CONFIG;
}
function shortFit(fitName: string | null): string {
  if (!fitName) return '未记录';
  const trimmed = fitName.trim(), idx = trimmed.indexOf('（');
  return idx > 0 ? trimmed.slice(0, idx) : trimmed;
}
function classifySize(size: string): 'tops' | 'numeric' | 'other' {
  const s = size.trim();
  if (/^\d{3}\//.test(s) || /^(?:XXS|XS|S|M|L|XL|XXL|XXXL|[2-6]XL)$/i.test(s)) return 'tops';
  if (/^\d{2}$/.test(s)) { const n = parseInt(s, 10); if (n >= 24 && n <= 48) return 'numeric'; }
  return 'other';
}
const ALPHA_RANK: Readonly<Record<string, number>> = { XXS: 1, XS: 2, S: 3, M: 4, L: 5, XL: 6, '2XL': 7, XXL: 7, '3XL': 8, XXXL: 8, '4XL': 9, '5XL': 10, '6XL': 11 };
function compareSizes(a: string, b: string): number {
  const na = /^(\d+)/.exec(a.trim()), nb = /^(\d+)/.exec(b.trim());
  if (na && nb) { const diff = parseInt(na[1]!, 10) - parseInt(nb[1]!, 10); if (diff !== 0) return diff; }
  const ra = ALPHA_RANK[a.trim().toUpperCase()] ?? 99, rb = ALPHA_RANK[b.trim().toUpperCase()] ?? 99;
  return ra !== rb ? ra - rb : a.localeCompare(b, 'zh-CN');
}
const padStrings = (items: readonly string[], slotCount: number): readonly string[] =>
  items.length >= slotCount ? items.slice(0, slotCount) : [...items, ...Array.from({ length: slotCount - items.length }, () => '')];
const MAX_SLOTS_PER_ROW = 8;
function buildFitLabels(fitNames: Iterable<string | null>): (fitName: string | null) => string {
  const shortOwners = new Map<string, Set<string>>();
  for (const raw of fitNames) {
    if (!raw) continue;
    const trimmed = raw.trim(), s = shortFit(trimmed), set = shortOwners.get(s) ?? new Set<string>();
    set.add(trimmed); shortOwners.set(s, set);
  }
  return (fitName: string | null): string => {
    if (!fitName || !fitName.trim()) return '未记录';
    const trimmed = fitName.trim(), s = shortFit(trimmed);
    return (shortOwners.get(s)?.size ?? 0) > 1 ? trimmed : s;
  };
}
function makeSizeHeaderCompactor(rawSizes: Iterable<string>): { readonly headerOf: (raw: string) => string; readonly notesFor: (sizes: readonly string[], activeMask: readonly boolean[]) => string } {
  const baseLabelOf = (raw: string): string => (raw === '\0NULL' || raw.trim() === '' ? '未记录' : cleanInline(raw.trim()));
  const owners = new Map<string, Set<string>>();
  for (const raw of rawSizes) { const label = baseLabelOf(raw), set = owners.get(label) ?? new Set<string>(); set.add(raw); owners.set(label, set); }
  const used = new Set<string>();
  for (const [label, set] of owners) if (set.size === 1 && displayUnits(label) <= 12) used.add(label);
  const tags = new Map<string, { readonly tag: string; readonly detail: string }>();
  let seq = 1;
  const headerOf = (raw: string): string => {
    const label = baseLabelOf(raw), collides = (owners.get(label)?.size ?? 0) > 1;
    if (!collides && displayUnits(label) <= 12) return label;
    let entry = tags.get(raw);
    if (!entry) {
      while (used.has(`码#${seq}`)) seq += 1;
      const tag = `码#${seq++}`; used.add(tag);
      entry = { tag, detail: collides ? (raw === '\0NULL' ? '未记录(空)' : JSON.stringify(raw)) : label };
      tags.set(raw, entry);
    }
    return entry.tag;
  };
  const notesFor = (sizes: readonly string[], activeMask: readonly boolean[]): string => {
    const notes: string[] = [];
    for (let idx = 0; idx < sizes.length; idx++) { const e = activeMask[idx] ? tags.get(sizes[idx]!) : undefined; if (e) notes.push(`[${e.tag}:${e.detail}]`); }
    return notes.length > 0 ? ` ${notes.join(' ')}` : '';
  };
  return { headerOf, notesFor };
}
export function buildSalesSlipPrint(data: SalesDetailDto, operatorName?: string | null): SlipPrintDocument {
  const { header: h, lines, settlements } = data.document;
  const settleNames = new Map(data.settlementNames.map(item => [item.settlementId, item]));
  const fitLabelOf = buildFitLabels(lines.map(line => line.snapshot.fitName));
  interface GroupedSalesRow {
    readonly family: 'tops' | 'numeric' | 'other'; readonly productName: string; readonly productCode: string; readonly colorLabel: string; readonly unitPrice: string;
    readonly sizeSkuIds: Map<string, string>; readonly sizeQty: Map<string, bigint>; readonly sizeAmount: Map<string, bigint>; rowQty: bigint; rowAmount: bigint;
  }
  const familySizes: Record<'tops' | 'numeric' | 'other', Set<string>> = { tops: new Set(), numeric: new Set(), other: new Set() };
  const grouped = new Map<string, GroupedSalesRow>();
  let totalQuantity = 0n;
  for (const line of lines) {
    const qty = BigInt(line.quantity), amount = BigInt(line.lineAmount);
    totalQuantity += qty;
    const size = line.snapshot.sizeName === null ? '\0NULL' : line.snapshot.sizeName;
    const family = classifySize(cleanInline(line.snapshot.sizeName?.trim() || '未记录'));
    familySizes[family].add(size);
    const baseColor = cleanInline(line.snapshot.colorName ?? '未记录'), fitRaw = line.snapshot.fitName;
    const colorLabel = `${baseColor}/${cleanInline(fitLabelOf(fitRaw))}`;
    const displayName = cleanInline((line.snapshot.productName ?? '未记录') + (line.isGift === true ? '（赠品）' : ''));
    const productCode = cleanInline(line.snapshot.productCode ?? '未记录'), sign = qty < 0n ? 'NEG' : 'POS';
    const completeSnapshot = Boolean(line.snapshot.productCode?.trim() && line.snapshot.productName?.trim() && line.snapshot.colorName?.trim() && line.snapshot.fitName?.trim() && line.snapshot.sizeName?.trim());
    const baseKey = JSON.stringify([family, sign, line.snapshot.productCode, line.snapshot.productName, line.snapshot.colorName, fitRaw ?? null, line.dealPrice, String(line.isGift), completeSnapshot ? '' : line.skuId]);
    const existing = grouped.get(baseKey);
    const rowKey = existing && existing.sizeSkuIds.has(size) && existing.sizeSkuIds.get(size) !== line.skuId ? `${baseKey}:${line.id}` : baseKey;
    let entry = grouped.get(rowKey);
    if (!entry) {
      entry = { family, productName: displayName, productCode, colorLabel, unitPrice: formatMinorMoney(line.dealPrice), sizeSkuIds: new Map(), sizeQty: new Map(), sizeAmount: new Map(), rowQty: 0n, rowAmount: 0n };
      grouped.set(rowKey, entry);
    }
    entry.sizeSkuIds.set(size, line.skuId);
    entry.sizeQty.set(size, (entry.sizeQty.get(size) ?? 0n) + qty);
    entry.sizeAmount.set(size, (entry.sizeAmount.get(size) ?? 0n) + amount);
    entry.rowQty += qty; entry.rowAmount += amount;
  }
  const familyLabels: Readonly<Record<'tops' | 'numeric' | 'other', string>> = { tops: '上装尺码', numeric: '裤装尺码', other: '其他尺码' };
  const rawSizeCmp = (a: string, b: string) => compareSizes(a === '\0NULL' ? '未记录' : a.trim() || '未记录', b === '\0NULL' ? '未记录' : b.trim() || '未记录');
  const orderedSizes: Record<'tops' | 'numeric' | 'other', string[]> = { tops: [...familySizes.tops].sort(rawSizeCmp), numeric: [...familySizes.numeric].sort(rawSizeCmp), other: [...familySizes.other] };
  const rawRows: SlipMatrixRow[] = [];
  const sizeCompactor = makeSizeHeaderCompactor([...familySizes.tops, ...familySizes.numeric, ...familySizes.other]);
  let maxCols = 6;
  for (const entry of grouped.values()) {
    const allSizes = orderedSizes[entry.family], isMultiChunk = allSizes.length > MAX_SLOTS_PER_ROW;
    for (let start = 0; start < allSizes.length; start += MAX_SLOTS_PER_ROW) {
      const slice = allSizes.slice(start, start + MAX_SLOTS_PER_ROW);
      const activeMask = slice.map(size => (entry.sizeQty.get(size) ?? 0n) !== 0n || (entry.sizeAmount.get(size) ?? 0n) !== 0n);
      if (isMultiChunk && !activeMask.some(Boolean)) continue;
      if (slice.length > maxCols) maxCols = Math.min(MAX_SLOTS_PER_ROW, slice.length);
      const compactSizes = slice.map(sizeCompactor.headerOf);
      const chunkQty = isMultiChunk ? slice.reduce((sum, size) => sum + (entry.sizeQty.get(size) ?? 0n), 0n) : entry.rowQty;
      const chunkAmt = isMultiChunk ? slice.reduce((sum, size) => sum + (entry.sizeAmount.get(size) ?? 0n), 0n) : entry.rowAmount;
      rawRows.push({
        groupKey: `${entry.family}:${start}:${compactSizes.join('|')}`, groupLabel: familyLabels[entry.family], sizes: compactSizes,
        productName: entry.productName, productCode: entry.productCode, colorLabel: entry.colorLabel + sizeCompactor.notesFor(slice, activeMask),
        quantities: slice.map(size => { const v = entry.sizeQty.get(size); return v !== undefined && v !== 0n ? v.toString() : ''; }),
        rowQuantity: chunkQty.toString(), unitPrice: entry.unitPrice, rowAmount: formatMinorMoney(chunkAmt.toString()), rowAmountMinor: chunkAmt,
      });
    }
  }
  const slotCount = Math.min(MAX_SLOTS_PER_ROW, Math.max(6, maxCols));
  const rows = rawRows.map(row => ({ ...row, sizes: padStrings(row.sizes, slotCount), quantities: padStrings(row.quantities, slotCount) }));
  const giftKnown = lines.every(row => row.isGift !== null);
  const incoming = lines.filter(row => row.isGift === false && BigInt(row.quantity) < 0n).reduce((sum, row) => sum - BigInt(row.quantity), 0n);
  const outgoing = lines.filter(row => row.isGift === false && BigInt(row.quantity) > 0n).reduce((sum, row) => sum + BigInt(row.quantity), 0n);
  const pureReturn = isCurrentPureReturn(data);
  const nonGiftQtySummary = h.businessType === 'SALE'
    ? `数量（不含赠品）：${giftKnown ? (outgoing - incoming).toString() : '未记录'}`
    : `${pureReturn ? '退货数量（不含赠品）' : '退回数量（不含赠品）'}：${giftKnown ? incoming.toString() : '未记录'}${!pureReturn ? ` 换出数量（不含赠品）：${giftKnown ? outgoing.toString() : '未记录'}` : ''}`;
  return {
    kind: 'sales', status: h.status, number: h.number, businessDate: h.businessDate, slotCount, rows, totalQuantity: totalQuantity.toString(),
    note: cleanInline(h.note?.trim() ?? ''), makerName: cleanInline(data.referenceNames.createdByName ?? '—'),
    sales: {
      warehouseName: cleanInline(data.referenceNames.warehouseName ?? '未记录'), customerName: cleanInline(data.referenceNames.customerName ?? '未记录'),
      orderDiscountText: formatMinorMoney(h.orderDiscount), grossAmountText: formatMinorMoney(h.grossAmount), netDueText: formatMinorMoney(h.netDue),
      nonGiftQtySummary, printerUserName: cleanInline(operatorName?.trim() || '—'),
      settlements: settlements.map(row => {
        const ref = settleNames.get(row.id), signedMinor = row.direction === 'REFUND' ? (-BigInt(row.amount)).toString() : row.amount;
        return { methodName: cleanInline(ref?.methodNameSnapshot ?? '未记录'), accountName: cleanInline(ref?.accountNameSnapshot ?? '未记录'), amountText: formatMinorMoney(signedMinor) };
      }),
    },
  };
}
export function buildTransferSlipPrint(data: TransferDetailDto): SlipPrintDocument {
  const { header: h, lines } = data.document, matrices = transferMatrix(data);
  const fitLabelOf = buildFitLabels(matrices.flatMap(section => section.rows.map(row => row.current.fitName)));
  const rawRows: SlipMatrixRow[] = [];
  const sizeCompactor = makeSizeHeaderCompactor(matrices.flatMap(section => section.group.members.map(m => m.name)));
  let maxCols = 6;
  for (const section of matrices) {
    const members = section.group.members;
    for (let start = 0; start < members.length; start += MAX_SLOTS_PER_ROW) {
      const slice = members.slice(start, start + MAX_SLOTS_PER_ROW);
      if (slice.length > maxCols) maxCols = Math.min(MAX_SLOTS_PER_ROW, slice.length);
      const rawSizeLabels = slice.map(m => m.name), sizeLabels = rawSizeLabels.map(sizeCompactor.headerOf);
      for (const row of section.rows) {
        const quantities = slice.map(m => { const sku = row.skus.get(m.sizeId), qty = sku ? row.quantities.get(sku.skuId) : undefined; return qty !== undefined && qty !== 0n ? qty.toString() : ''; });
        const colorLabel = `${cleanInline(row.current.colorName)}/${cleanInline(fitLabelOf(row.current.fitName))}${sizeCompactor.notesFor(rawSizeLabels, quantities.map(Boolean))}`;
        const chunkQty = slice.reduce((sum, m) => { const sku = row.skus.get(m.sizeId); return sum + (sku ? (row.quantities.get(sku.skuId) ?? 0n) : 0n); }, 0n);
        if (members.length > MAX_SLOTS_PER_ROW && chunkQty === 0n) continue;
        rawRows.push({
          groupKey: `${section.group.sizeGroupId}:${start}`, groupLabel: cleanInline(section.group.name), sizes: sizeLabels,
          productName: cleanInline(row.current.productName), productCode: cleanInline(row.current.productCode), colorLabel, quantities,
          rowQuantity: (members.length > MAX_SLOTS_PER_ROW ? chunkQty : row.total).toString(), unitPrice: null, rowAmount: null, rowAmountMinor: null,
        });
      }
    }
  }
  const slotCount = Math.min(MAX_SLOTS_PER_ROW, Math.max(6, maxCols));
  const rows = rawRows.map(row => ({ ...row, sizes: padStrings(row.sizes, slotCount), quantities: padStrings(row.quantities, slotCount) }));
  const totalQuantity = lines.reduce((sum, line) => sum + BigInt(line.quantity), 0n).toString(), history = data.stockBasis === 'CUTOFF_HISTORY';
  let summaryText: string | null = null;
  if (!history) {
    const styleCount = new Set(matrices.flatMap(section => section.rows.map(row => row.current.productId))).size, cat = data.categorySummary;
    const catText = cat && cat.basis === 'CURRENT' && cat.metric === 'PRODUCT_COUNT' && !cat.hasMore && cat.items.length
      ? ' · ' + cat.items.map(item => `${item.categoryName ?? '待确认分类'} ${item.value}款`).join(' · ') : '';
    summaryText = `共 ${styleCount} 款${catText}`;
  }
  return {
    kind: 'transfer', status: h.status, number: h.number, businessDate: h.businessDate, slotCount, rows, totalQuantity,
    note: cleanInline(h.note?.trim() ?? ''), makerName: cleanInline(data.references.createdByName ?? '—'),
    transfer: {
      fromWarehouseName: cleanInline(data.references.fromWarehouseName), toWarehouseName: cleanInline(data.references.toWarehouseName),
      auditorName: cleanInline(data.references.approvedByName ?? '—'), summaryText: summaryText ? cleanInline(summaryText) : null,
    },
  };
}
function charHalfUnits(ch: string): number { return ch.charCodeAt(0) > 127 || /[MWmw@#%&]/.test(ch) ? 4 : /[A-Z]/.test(ch) ? 3 : 2; }
function displayUnits(text: string): number { let half = 0; for (const ch of text) half += charHalfUnits(ch); return Math.ceil(half / 2); }
function splitTextByUnits(text: string, maxUnits: number): readonly string[] {
  if (!text) return [''];
  const out: string[] = [], limitHalf = maxUnits * 2; let buf = '', used = 0;
  for (const ch of text) {
    const w = charHalfUnits(ch);
    if (buf && used + w > limitHalf) { out.push(buf); buf = ch; used = w; } else { buf += ch; used += w; }
  }
  if (buf) out.push(buf);
  return out;
}
function estimateHeaderVisualLines(sizes: readonly string[], slotCount: number, showPrice: boolean): number {
  const sizeCapUnits = Math.max(4, Math.floor(((209 - (showPrice ? 124 : 103)) / slotCount - 1.2) / 1.45));
  let lines = 1;
  for (const s of sizes) { if (s) { const u = displayUnits(s); if (u > sizeCapUnits) lines = Math.max(lines, Math.ceil(u / sizeCapUnits)); } }
  return lines;
}
function estimateRowVisualLines(row: SlipMatrixRow, slotCount: number, showPrice: boolean): number {
  const sizeChars = Math.max(4, Math.floor(((209 - (showPrice ? 124 : 103)) / slotCount - 2) / 1.9));
  let lines = Math.max(1, Math.ceil(displayUnits(row.productName) / (showPrice ? 20 : 30)), Math.ceil(displayUnits(row.productCode) / (showPrice ? 14 : 16)), Math.ceil(displayUnits(row.colorLabel) / (showPrice ? 12 : 14)));
  for (const q of row.quantities) if (q.length > sizeChars) lines = Math.max(lines, Math.ceil(q.length / sizeChars));
  if (row.rowQuantity.length > 6) lines = Math.max(lines, Math.ceil(row.rowQuantity.length / 6));
  if (showPrice) {
    if (row.unitPrice && row.unitPrice.length > 9) lines = Math.max(lines, Math.ceil(row.unitPrice.length / 9));
    if (row.rowAmount && row.rowAmount.length > 10) lines = Math.max(lines, Math.ceil(row.rowAmount.length / 10));
  }
  return lines;
}
function estimateSettlementVisualLines(item: SlipPageSettlementItem): number {
  return Math.max(1, Math.ceil(displayUnits(item.methodName) / 12), Math.ceil(displayUnits(item.accountName) / 30), Math.ceil(item.amountText.length / 14));
}
export function paginateSlipDocument(slip: SlipPrintDocument, config: SlipPrintConfig): readonly SlipRenderedPage[] {
  const normalized = clampSlipConfig(config), baseMaxLines = slip.kind === 'transfer' ? normalized.transferRowsPerPage : normalized.salesRowsPerPage, showPrice = slip.kind === 'sales' && !normalized.hideSalesPrice;
  const maxLines = slip.status === 'VOID' ? Math.max(4, baseMaxLines - 2) : baseMaxLines;
  const allSettlements: SlipPageSettlementItem[] = [];
  if (showPrice && slip.sales) {
    slip.sales.settlements.forEach((item, idx) => {
      const mParts = splitTextByUnits(cleanInline(item.methodName), 120), aParts = splitTextByUnits(cleanInline(item.accountName), 300), count = Math.max(mParts.length, aParts.length);
      for (let k = 0; k < count; k++) allSettlements.push({ seq: k === 0 ? String(idx + 1) : '续', methodName: mParts[k] ?? '', accountName: aParts[k] ?? '', amountText: k === 0 ? cleanInline(item.amountText) : '' });
    });
  }
  interface RawPage { isGoodsPage: boolean; isLastGoodsPage: boolean; headerSizes: readonly string[]; entries: SlipPageEntry[]; qty: bigint; amountMinor: bigint; visualUsed: number; settlements: SlipPageSettlementItem[]; }
  const pages: RawPage[] = [];
  if (slip.rows.length === 0) {
    pages.push({ isGoodsPage: true, isLastGoodsPage: true, headerSizes: Array.from({ length: slip.slotCount }, () => ''), entries: [], qty: 0n, amountMinor: 0n, visualUsed: 1, settlements: [] });
  } else {
    let current: RawPage | null = null, currentGroupKey = '';
    const emptyQuantities = Array.from({ length: slip.slotCount }, () => ''), sliceBudget = Math.max(7, Math.min(18, maxLines));
    const maxNameUnits = sliceBudget * (showPrice ? 20 : 30), maxCodeUnits = sliceBudget * (showPrice ? 14 : 16), maxColorUnits = sliceBudget * (showPrice ? 12 : 14);
    for (let i = 0; i < slip.rows.length; i++) {
      const baseRow = slip.rows[i]!, nParts = splitTextByUnits(cleanInline(baseRow.productName), maxNameUnits), cParts = splitTextByUnits(cleanInline(baseRow.productCode), maxCodeUnits), colParts = splitTextByUnits(cleanInline(baseRow.colorLabel), maxColorUnits), cleanSizes = baseRow.sizes.map(cleanInline);
      const sliceCount = Math.max(nParts.length, cParts.length, colParts.length);
      for (let k = 0; k < sliceCount; k++) {
        const row: SlipMatrixRow = k === 0
          ? { ...baseRow, sizes: cleanSizes, productName: nParts[0] ?? '', productCode: cParts[0] ?? '', colorLabel: colParts[0] ?? '' }
          : { ...baseRow, sizes: cleanSizes, productName: nParts[k] ?? '', productCode: cParts[k] ?? '', colorLabel: colParts[k] ?? '', quantities: emptyQuantities, rowQuantity: '', unitPrice: null, rowAmount: null, rowAmountMinor: null };
        const rowLines = estimateRowVisualLines(row, slip.slotCount, showPrice), needsGroupSwitch = k === 0 && current !== null && row.groupKey !== currentGroupKey;
        const groupLines = needsGroupSwitch ? estimateHeaderVisualLines(row.sizes, slip.slotCount, showPrice) : 0, neededSlots = groupLines + rowLines;
        if (current === null || (current.entries.length > 0 && current.visualUsed + neededSlots > maxLines)) {
          current = { isGoodsPage: true, isLastGoodsPage: false, headerSizes: row.sizes, entries: [], qty: 0n, amountMinor: 0n, visualUsed: Math.max(0, estimateHeaderVisualLines(row.sizes, slip.slotCount, showPrice) - 1), settlements: [] };
          pages.push(current); currentGroupKey = row.groupKey;
        } else if (needsGroupSwitch) {
          current.entries.push({ kind: 'group', label: row.groupLabel, sizes: row.sizes }); currentGroupKey = row.groupKey; current.visualUsed += groupLines;
        }
        current.entries.push({ kind: 'row', seq: k === 0 ? String(i + 1) : '续', row });
        if (k === 0) { current.qty += BigInt(row.rowQuantity); if (row.rowAmountMinor !== null) current.amountMinor += row.rowAmountMinor; }
        current.visualUsed += rowLines;
      }
    }
    if (pages.length > 0) pages[pages.length - 1]!.isLastGoodsPage = true;
  }
  if (allSettlements.length > 0) {
    const lastGoods = pages[pages.length - 1]!, inlineBudget = Math.min(2, Math.max(0, Math.floor((14 - lastGoods.visualUsed) / 1.5)));
    let inlineUsed = 0, offset = 0;
    while (offset < allSettlements.length && lastGoods.settlements.length < 2) {
      const item = allSettlements[offset]!, lines = estimateSettlementVisualLines(item);
      if (inlineUsed + lines > inlineBudget) break;
      lastGoods.settlements.push(item); inlineUsed += lines; offset += 1;
    }
    while (offset < allSettlements.length) {
      const bucket: SlipPageSettlementItem[] = []; let contUsed = 0;
      while (offset < allSettlements.length) {
        const item = allSettlements[offset]!, lines = estimateSettlementVisualLines(item);
        if (bucket.length > 0 && (bucket.length >= 6 || contUsed + lines > 8)) break;
        bucket.push(item); contUsed += lines; offset += 1;
      }
      pages.push({ isGoodsPage: false, isLastGoodsPage: false, headerSizes: [], entries: [], qty: 0n, amountMinor: 0n, visualUsed: 0, settlements: bucket });
    }
  }
  const totalPages = pages.length;
  return pages.map((page, index) => ({
    pageIndex: index, totalPages, isLastPage: index === totalPages - 1, isGoodsPage: page.isGoodsPage, isLastGoodsPage: page.isLastGoodsPage,
    headerSizes: page.headerSizes, entries: page.entries, pageQuantity: page.qty.toString(),
    pageAmountText: slip.kind === 'sales' ? formatMinorMoney(page.amountMinor.toString()) : null, settlements: page.settlements,
  }));
}
export function formatSlipSubtotalLabel(slip: SlipPrintDocument, page: SlipRenderedPage, showPrice: boolean): string {
  const nonGift = slip.kind === 'sales' && slip.sales ? slip.sales.nonGiftQtySummary : '';
  if (page.totalPages > 1) {
    if (!page.isLastGoodsPage) return '本页小计';
    return slip.kind === 'sales' ? `本页小计（整单总计 ${slip.totalQuantity} 件，${nonGift}${showPrice && slip.sales ? ` / ¥${slip.sales.grossAmountText}` : ''}）` : `本页小计（整单总计 ${slip.totalQuantity} 件）`;
  }
  return slip.kind === 'sales' ? `合 计（${nonGift}）` : '合 计';
}
export function slipVoidNotice(slip: SlipPrintDocument): string | null {
  return slip.status !== 'VOID' ? null : slip.kind === 'sales' ? '【已作废】本单已作废，不计入有效销售' : '【已作废】本单已作废，不计入有效调拨';
}
export function resolveSlipTitle(slip: SlipPrintDocument, config: SlipPrintConfig): string {
  return slip.kind === 'sales' ? (config.salesTitle.trim() || DEFAULT_SLIP_PRINT_CONFIG.salesTitle) : (config.transferTitle.trim() || DEFAULT_SLIP_PRINT_CONFIG.transferTitle);
}
function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function buildPrintColgroup(kind: 'sales' | 'transfer', slotCount: number, hidePrice: boolean): string {
  const showPrice = kind === 'sales' && !hidePrice, sizeW = ((209 - (showPrice ? 124 : 103)) / slotCount).toFixed(2);
  const cols = ['<col style="width:7.5mm">', `<col style="width:${showPrice ? '30' : '41'}mm">`, `<col style="width:${showPrice ? '19.5' : '22.5'}mm">`, `<col style="width:${showPrice ? '18' : '20'}mm">`, ...Array.from({ length: slotCount }, () => `<col style="width:${sizeW}mm">`), '<col style="width:12mm">', ...(showPrice ? ['<col style="width:16.5mm">', '<col style="width:20.5mm">'] : [])];
  return `<colgroup>${cols.join('')}</colgroup>`;
}
export function createDocumentPrintHtml(document: DocumentOutput, configInput?: Partial<SlipPrintConfig>): string {
  const config = clampSlipConfig(configInput), slip = document.slipPrint;
  if (!slip) {
    const cell = (v: string | null) => escapeHtml(v ?? '未记录');
    return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>${escapeHtml(document.number)} · ${escapeHtml(document.title)}</title><style>@page{size:241mm 93mm;margin:0}*{box-sizing:border-box}body{margin:0;background:#fff;color:#000;font-family:"Songti SC","SimSun",serif;font-size:8.5pt}.paper{padding:3.5mm 15mm}table{width:100%;border-collapse:collapse}th,td{border:.25mm solid #000;padding:.5mm .8mm;text-align:left}</style></head><body><main class="paper"><h1>${escapeHtml(document.title)}</h1><div>${document.metadata.map(([k, v]) => `<span>${escapeHtml(k)}：${cell(v)} </span>`).join('')}</div>${document.sections.map(s => `<table><thead><tr>${s.columns.map(c => `<th>${escapeHtml(c)}</th>`).join('')}</tr></thead><tbody>${s.rows.map(r => `<tr>${r.map(v => `<td>${cell(v)}</td>`).join('')}</tr>`).join('')}</tbody></table>`).join('')}</main></body></html>`;
  }
  const pages = paginateSlipDocument(slip, config), title = resolveSlipTitle(slip, config), voidBanner = slipVoidNotice(slip);
  const hidePrice = slip.kind === 'sales' && config.hideSalesPrice, showPrice = slip.kind === 'sales' && !hidePrice;
  const totalCols = 4 + slip.slotCount + 1 + (showPrice ? 2 : 0), colgroup = buildPrintColgroup(slip.kind, slip.slotCount, hidePrice);
  const tx = `${config.offsetXMm.toFixed(1)}mm`, ty = `${config.offsetYMm.toFixed(1)}mm`;
  const pagesHtml = pages.map(page => {
    const metaHtml = slip.kind === 'sales' && slip.sales
      ? `<div class="meta"><div><strong>单据日期：</strong>${escapeHtml(slip.businessDate)}</div><div><strong>单据编号：</strong>${escapeHtml(slip.number)}</div><div><strong>仓库：</strong>${escapeHtml(slip.sales.warehouseName)}</div><div><strong>客户：</strong>${escapeHtml(slip.sales.customerName)}</div>${hidePrice ? '' : `<div><strong>抹零：</strong>${escapeHtml(slip.sales.orderDiscountText)}</div>`}<div class="ellipsis"${hidePrice ? ' style="grid-column:span 2"' : ''}><strong>备注：</strong>${escapeHtml(slip.note || '—')}</div></div>`
      : `<div class="meta"><div><strong>单据日期：</strong>${escapeHtml(slip.businessDate)}</div><div><strong>单据编号：</strong>${escapeHtml(slip.number)}</div><div class="ellipsis"><strong>备注：</strong>${escapeHtml(slip.note || '—')}</div><div><strong>调出仓库：</strong>${escapeHtml(slip.transfer?.fromWarehouseName ?? '未记录')}</div><div style="grid-column:span 2"><strong>调入仓库：</strong>${escapeHtml(slip.transfer?.toWarehouseName ?? '未记录')}</div></div>`;
    let goodsTableHtml = '';
    if (page.isGoodsPage) {
      let bodyRows = page.entries.length === 0 ? `<tr><td colspan="${totalCols}" class="center">没有已记录明细</td></tr>`
        : page.entries.map(entry => entry.kind === 'group'
          ? `<tr class="sub-head"><td colspan="4" class="left">尺码组切换：${escapeHtml(entry.label)}</td>${entry.sizes.map(s => `<td class="center size-head">${escapeHtml(s)}</td>`).join('')}<td class="center">小计</td>${showPrice ? '<td class="center">单价</td><td class="center">金额</td>' : ''}</tr>`
          : `<tr><td class="center num-cell">${entry.seq}</td><td class="left num-cell">${escapeHtml(entry.row.productName)}</td><td class="center num-cell">${escapeHtml(entry.row.productCode)}</td><td class="center num-cell">${escapeHtml(entry.row.colorLabel)}</td>${entry.row.quantities.map(q => `<td class="center num-cell">${escapeHtml(q)}</td>`).join('')}<td class="center bold num-cell">${escapeHtml(entry.row.rowQuantity)}</td>${showPrice ? `<td class="right num-cell">${escapeHtml(entry.row.unitPrice ?? '')}</td><td class="right num-cell">${escapeHtml(entry.row.rowAmount ?? '')}</td>` : ''}</tr>`).join('');
      bodyRows += `<tr class="bold"><td colspan="${4 + slip.slotCount}" class="right num-cell">${escapeHtml(formatSlipSubtotalLabel(slip, page, showPrice))}</td><td class="center num-cell">${escapeHtml(page.pageQuantity)}</td>${showPrice ? `<td></td><td class="right num-cell">${escapeHtml(page.pageAmountText ?? '')}</td>` : ''}</tr>`;
      goodsTableHtml = `<table class="main">${colgroup}<thead><tr><th>序</th><th>存货名称</th><th>款号</th><th>颜色/版型</th>${page.headerSizes.map(s => `<th class="size-head">${escapeHtml(s)}</th>`).join('')}<th>数量</th>${showPrice ? '<th>单价</th><th>金额</th>' : ''}</tr></thead><tbody>${bodyRows}</tbody></table>`;
    }
    let extraHtml = '';
    if (showPrice && slip.sales && (page.settlements.length > 0 || page.isLastPage)) {
      const settleTable = page.settlements.length > 0
        ? `<table class="settle${page.isGoodsPage ? '' : ' settle-full'}"><thead><tr><th style="width:9mm">序号</th><th style="width:24mm">结算方式</th><th>账号名称</th><th style="width:28mm">收款金额</th></tr></thead><tbody>${page.settlements.map(s => `<tr><td class="center num-cell">${s.seq}</td><td class="center num-cell">${escapeHtml(s.methodName)}</td><td class="left num-cell">${escapeHtml(s.accountName)}</td><td class="right num-cell">${escapeHtml(s.amountText)}</td></tr>`).join('')}</tbody></table>` : '<div></div>';
      const amountBox = page.isLastPage ? `<div class="amount-box"><div>整单商品金额：<strong>${escapeHtml(slip.sales.grossAmountText)}</strong></div><div>抹零优惠：<strong>${escapeHtml(slip.sales.orderDiscountText)}</strong>　应结金额：<strong>${escapeHtml(slip.sales.netDueText)}</strong></div></div>` : '';
      extraHtml = `${page.isGoodsPage ? '' : '<div class="settle-cont-title">收退款明细（续页）</div>'}<div class="sales-extra">${settleTable}${amountBox}</div>`;
    } else if (page.isLastPage && slip.kind === 'transfer' && slip.transfer) {
      extraHtml = `<div class="transfer-extra"><span>${slip.transfer.summaryText ? `<strong>商品汇总：</strong>${escapeHtml(slip.transfer.summaryText)}` : ''}</span><span><strong>整单调拨总数：</strong>${escapeHtml(slip.totalQuantity)} 件</span></div>`;
    }
    const addressHtml = slip.kind === 'sales' && config.showAddress && config.addressText.trim() ? `<div class="address ellipsis">${escapeHtml(config.addressText.trim())}</div>` : '';
    const sigHtml = slip.kind === 'sales' && slip.sales
      ? `<div class="sigs"><div><strong>制单人：</strong>${escapeHtml(slip.makerName)}</div><div><strong>打印人：</strong>${escapeHtml(slip.sales.printerUserName)}</div><div><strong>签收人：</strong>__________________</div></div>`
      : `<div class="sigs"><div><strong>制单人：</strong>${escapeHtml(slip.makerName)}</div><div><strong>审核人：</strong>${escapeHtml(slip.transfer?.auditorName ?? '—')}</div><div><strong>签收人：</strong>__________________</div></div>`;
    const voidHtml = voidBanner ? `<div class="void-banner">${escapeHtml(voidBanner)}</div>` : '';
    return `<article class="sheet"><div class="inner" style="transform:translate(${tx},${ty})"><div class="head-bar"><h1>${escapeHtml(title)}</h1><span class="pager">第 ${page.pageIndex + 1} / ${page.totalPages} 页</span></div>${voidHtml}${metaHtml}<div class="body">${goodsTableHtml}${extraHtml}</div><div class="foot">${addressHtml}${sigHtml}</div></div></article>`;
  }).join('');
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>${escapeHtml(slip.number)} · ${escapeHtml(title)}</title><style>@page{size:241mm 93mm;margin:0}*{box-sizing:border-box}html,body{margin:0;padding:0;background:#fff;color:#000;font-family:"Songti SC","SimSun","STSong",serif}.sheet{position:relative;width:241mm;height:93mm;overflow:hidden;page-break-after:always;break-after:page}.sheet:last-child{page-break-after:auto;break-after:auto}.inner{position:absolute;left:12.5mm;right:12.5mm;top:0;bottom:0;padding:3.5mm 3.5mm 3.5mm;display:flex;flex-direction:column}.head-bar{position:relative;margin-bottom:.4mm}h1{margin:0;padding:0 16mm;font-size:10.5pt;font-weight:700;text-align:center;letter-spacing:.6mm;line-height:1.12;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.pager{position:absolute;right:0;top:.3mm;font-size:6.8pt}.meta{display:grid;grid-template-columns:1.05fr 1.25fr 1fr;gap:.2mm 2.5mm;font-size:7pt;line-height:1.2;margin-bottom:.6mm}.meta>div{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.body{flex:1;min-height:0}table{width:100%;border-collapse:collapse;table-layout:fixed;font-size:6.2pt;line-height:1.08}th,td{border:.2mm solid #000;padding:.18mm .65mm;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}td.num-cell{white-space:normal;overflow:visible;text-overflow:clip;overflow-wrap:anywhere;word-break:break-all}th{text-align:center;font-weight:700}th.size-head,.sub-head td.size-head{white-space:normal;overflow:visible;text-overflow:clip;overflow-wrap:anywhere;word-break:break-all;font-size:5.8pt;line-height:1.05;padding:.15mm .3mm}.sub-head td{font-weight:700;font-size:6.2pt}.center{text-align:center;font-variant-numeric:tabular-nums}.right{text-align:right;font-variant-numeric:tabular-nums}.left{text-align:left}.bold{font-weight:700}.ellipsis{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.sales-extra{display:flex;align-items:flex-end;justify-content:space-between;gap:3mm;margin-top:.8mm}.settle{width:58%;font-size:6.2pt}.settle-full{width:58%}.settle-cont-title{font-size:7pt;font-weight:700;margin-bottom:.4mm}.void-banner{text-align:center;font-size:7pt;font-weight:700;border:.28mm solid #000;padding:.2mm 1.5mm;margin-bottom:.5mm}.amount-box{font-size:6.8pt;text-align:right;line-height:1.3;max-width:40%;white-space:normal;overflow-wrap:anywhere}.transfer-extra{display:flex;justify-content:space-between;gap:3mm;margin-top:.5mm;font-size:6.8pt}.transfer-extra>span:first-child{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.transfer-extra>span:last-child{flex-shrink:0}.foot{margin-top:auto;padding-top:.5mm;font-size:6.8pt;line-height:1.2}.address{margin-bottom:.3mm}.sigs{display:grid;grid-template-columns:1fr 1fr 1.3fr;gap:2.5mm}.sigs>div{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}</style></head><body>${pagesHtml}</body></html>`;
}
