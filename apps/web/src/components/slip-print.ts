import type { SalesDetailDto } from '../sales/contracts.ts';
import { isCurrentPureReturn } from '../sales/sales-return-display.ts';
import type { TransferDetailDto } from '../transfers/contracts.ts';
import { transferMatrix } from '../transfers/matrix.ts';
import type { PurchaseDetailDto } from '../purchases/contracts.ts';
import { compareSizeGroupRank } from '../../../../packages/domain/src/size-group-order.ts';
import type { DocumentOutput } from './document-output-contracts.ts';

export type SlipPreviewViewMode = 'print-only' | 'realistic';
export interface SlipPrintConfig { readonly printerName: string; readonly viewMode: SlipPreviewViewMode; readonly offsetXMm: number; readonly offsetYMm: number; readonly salesRowsPerPage: number; readonly transferRowsPerPage: number; readonly purchaseRowsPerPage: number; readonly hideSalesPrice: boolean; readonly hidePurchasePrice: boolean; readonly salesTitle: string; readonly transferTitle: string; readonly purchaseTitle: string; readonly showAddress: boolean; readonly addressText: string; }
export const SLIP_PRINT_STORAGE_KEY = 'naijue.erp.slipPrintConfig.v1';
export const DEFAULT_SLIP_ADDRESS = '地址：杭州市上城区九堡科兴街多立方公寓16幢8号（杰威亚服饰）  0571-88951680 18958021881';
export const DEFAULT_SLIP_PRINT_CONFIG: SlipPrintConfig = Object.freeze({ printerName: '', viewMode: 'print-only', offsetXMm: 0, offsetYMm: 0, salesRowsPerPage: 12, transferRowsPerPage: 20, purchaseRowsPerPage: 16, hideSalesPrice: false, hidePurchasePrice: false, salesTitle: '杰威亚服饰 · 销货单', transferTitle: '杰威亚服饰 · 调拨单', purchaseTitle: '杰威亚服饰 · 进货单', showAddress: true, addressText: DEFAULT_SLIP_ADDRESS });
export interface SlipMatrixRow { readonly groupKey: string; readonly groupLabel: string; readonly sizes: readonly string[]; readonly productName: string; readonly productCode: string; readonly colorLabel: string; readonly quantities: readonly string[]; readonly rowQuantity: string; readonly unitPrice: string | null; readonly rowAmount: string | null; readonly rowAmountMinor: bigint | null; }
export interface SlipSettlementRow { readonly methodName: string; readonly accountName: string; readonly amountText: string; }
export interface SlipPrintDocument {
  readonly kind: 'sales' | 'transfer' | 'purchase'; readonly status: 'DRAFT' | 'APPROVED' | 'VOID'; readonly number: string; readonly businessDate: string; readonly slotCount: number; readonly rows: readonly SlipMatrixRow[]; readonly totalQuantity: string; readonly note: string; readonly responsibleName: string;
  readonly sales?: { readonly warehouseName: string; readonly customerName: string; readonly orderDiscountText: string; readonly grossAmountText: string; readonly netDueText: string; readonly nonGiftQtySummary: string; readonly settlements: readonly SlipSettlementRow[]; };
  readonly transfer?: { readonly fromWarehouseName: string; readonly toWarehouseName: string; readonly summaryText: string | null; };
  readonly purchase?: { readonly supplierName: string; readonly warehouseName: string; readonly businessTypeLabel: string; readonly totalAmountText: string; readonly qtySummaryText: string; };
}
export type SlipPageEntry = { readonly kind: 'group'; readonly label: string; readonly sizes: readonly string[] } | { readonly kind: 'row'; readonly seq: string; readonly row: SlipMatrixRow };
export interface SlipPageSettlementItem { readonly seq: string; readonly methodName: string; readonly accountName: string; readonly amountText: string; }
export interface SlipRenderedPage { readonly pageIndex: number; readonly totalPages: number; readonly isLastPage: boolean; readonly isGoodsPage: boolean; readonly isLastGoodsPage: boolean; readonly headerSizes: readonly string[]; readonly entries: readonly SlipPageEntry[]; readonly pageQuantity: string; readonly pageAmountText: string | null; readonly settlements: readonly SlipPageSettlementItem[]; }
export function formatMinorMoney(minor: string): string {
  const value = BigInt(minor), neg = value < 0n, abs = neg ? -value : value;
  return `${neg ? '-' : ''}${(abs / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${String(abs % 100n).padStart(2, '0')}`;
}
function cleanInline(text: string): string { return text.replace(/\r\n|[\r\n\v\f\u0085\u2028\u2029]/g, '↵'); }
function normalizeBrandText(text: string): string { return cleanInline(text).replaceAll('奈爵服饰', '杰威亚服饰').replaceAll('杰卫亚服饰', '杰威亚服饰'); }
function normalizeSlipTitle(text: string): string { return normalizeBrandText(text).slice(0, 60); }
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
    salesRowsPerPage: clampNum(src.salesRowsPerPage ?? legacyRows, 4, 15, DEFAULT_SLIP_PRINT_CONFIG.salesRowsPerPage, 1),
    transferRowsPerPage: clampNum(src.transferRowsPerPage ?? legacyRows, 4, 20, DEFAULT_SLIP_PRINT_CONFIG.transferRowsPerPage, 1),
    purchaseRowsPerPage: clampNum(src.purchaseRowsPerPage ?? legacyRows, 4, 20, DEFAULT_SLIP_PRINT_CONFIG.purchaseRowsPerPage, 1),
    hideSalesPrice: typeof src.hideSalesPrice === 'boolean' ? src.hideSalesPrice : DEFAULT_SLIP_PRINT_CONFIG.hideSalesPrice,
    hidePurchasePrice: typeof src.hidePurchasePrice === 'boolean' ? src.hidePurchasePrice : DEFAULT_SLIP_PRINT_CONFIG.hidePurchasePrice,
    salesTitle: typeof src.salesTitle === 'string' ? normalizeSlipTitle(src.salesTitle) : DEFAULT_SLIP_PRINT_CONFIG.salesTitle,
    transferTitle: typeof src.transferTitle === 'string' ? normalizeSlipTitle(src.transferTitle) : DEFAULT_SLIP_PRINT_CONFIG.transferTitle,
    purchaseTitle: typeof src.purchaseTitle === 'string' ? normalizeSlipTitle(src.purchaseTitle) : DEFAULT_SLIP_PRINT_CONFIG.purchaseTitle,
    showAddress: typeof src.showAddress === 'boolean' ? src.showAddress : DEFAULT_SLIP_PRINT_CONFIG.showAddress,
    addressText: typeof src.addressText === 'string' ? normalizeBrandText(src.addressText).slice(0, 160) : DEFAULT_SLIP_PRINT_CONFIG.addressText,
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
function buildSizeBand(sizes: readonly string[], slotCount: number, headerOf: (size: string) => string) {
  const noSizeIndices = sizes.flatMap((size, index) => size.trim() === '无尺码' ? [index] : []), indices = sizes.map((_, index) => index);
  const pinned = noSizeIndices.length === 1 ? indices.splice(noSizeIndices[0]!, 1)[0] : undefined;
  const slots = Array.from({ length: slotCount }, (_, slot) => slot === slotCount - 1 && pinned !== undefined ? pinned : indices[slot]);
  const project = (cells: readonly string[], placeholder = '') =>
    slots.map((index, slot) => index !== undefined ? cells[index]! : slot === slotCount - 1 ? placeholder : '');
  return { sizes: project(sizes.map(headerOf), noSizeIndices.length === 0 ? '无尺码' : ''), quantities: project };
}
const FIXED_SIZE_SLOTS = 11;
export const SLIP_PRINTABLE_WIDTH_MM = 180;
export function slipColumnWidths(showPrice: boolean): readonly number[] {
  const sizes = Array<number>(FIXED_SIZE_SLOTS).fill(showPrice ? 7.2 : 9.6);
  return showPrice ? [4.2, 24.1, 22.9, 18.3, ...sizes, 7.2, 12.0, 12.1] : [5, 18, 23.5, 17.5, ...sizes, 10.4];
}
export function slipBodyFontPt(slip: SlipPrintDocument, page: SlipRenderedPage): number {
  return slip.kind === 'transfer' && page.entries.length >= 16 ? 8.5 : 9;
}
export function slipMetadata(slip: SlipPrintDocument): readonly (readonly [string, string])[] {
  const start = [['单据日期', slip.businessDate], ['单据编号', slip.number]] as const;
  const note = ['备注', slip.note || '—'] as const, responsible = ['负责人', slip.responsibleName] as const;
  if (slip.sales) return [...start, ['仓库', slip.sales.warehouseName], ['客户', slip.sales.customerName], responsible, note];
  if (slip.purchase) return [...start, ['业务类型', slip.purchase.businessTypeLabel], ['供应商', slip.purchase.supplierName], ['仓库', slip.purchase.warehouseName], responsible, note];
  return [...start, note, ['调出仓库', slip.transfer?.fromWarehouseName ?? '未记录'], ['调入仓库', slip.transfer?.toWarehouseName ?? '未记录'], responsible];
}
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
  for (const [label, set] of owners) if (set.size === 1 && formatSizeHeader(label).split('\n').length <= 2) used.add(label);
  const tags = new Map<string, { readonly tag: string; readonly detail: string }>();
  let seq = 1;
  const headerOf = (raw: string): string => {
    const label = baseLabelOf(raw), collides = (owners.get(label)?.size ?? 0) > 1;
    if (!collides && used.has(label)) return label;
    let entry = tags.get(raw);
    if (!entry) {
      while (used.has(`码#${seq}`)) seq += 1;
      const tag = `码#${seq++}`; used.add(tag);
      entry = { tag, detail: collides ? (raw === '\0NULL' ? '未记录(空)' : JSON.stringify(raw)) : label };
      tags.set(raw, entry);
    }
    return entry.tag;
  };
  const notesFor = (sizes: readonly string[], activeMask: readonly boolean[]): string => sizes
    .map((size, index) => activeMask[index] ? tags.get(size) : undefined)
    .filter(entry => entry !== undefined).map(({ tag, detail }) => ` [${tag}:${detail}]`).join('');
  return { headerOf, notesFor };
}
interface ResolvedSlipSizeGroup {
  readonly key: string;
  readonly code: string;
  readonly label: string;
  readonly sizes: readonly string[];
  readonly fallbackRank: number;
}
function isPureNoSizeGroup(sizes: readonly string[]): boolean {
  return sizes.length === 1 && sizes[0] === '无尺码';
}
function buildOrderedSlipSizeGroups(
  catalogGroups: readonly { readonly sizeGroupId: string; readonly code: string; readonly name: string; readonly members: readonly { readonly name: string; readonly displayOrder?: number }[] }[] | undefined,
  lineGroups: ReadonlyMap<string, { readonly catalogGroupId: string | null; readonly sizes: Map<string, boolean> }>,
): readonly ResolvedSlipSizeGroup[] {
  const catalogById = new Map((catalogGroups ?? []).map(g => [g.sizeGroupId, g]));
  const fallbackMeta: Readonly<Record<ReturnType<typeof classifySize>, { readonly code: string; readonly label: string; readonly rank: number }>> = {
    tops: { code: 'UPPER', label: '上装尺码', rank: 1 },
    numeric: { code: 'PANTS', label: '裤装尺码', rank: 2 },
    other: { code: '', label: '其他尺码', rank: 99 },
  };
  const resolved: ResolvedSlipSizeGroup[] = [];
  for (const [key, info] of lineGroups) {
    const activeSizes = [...info.sizes.keys()].filter(s => info.sizes.get(s));
    const usedSizes = activeSizes.length ? activeSizes : [...info.sizes.keys()];
    if (info.catalogGroupId && catalogById.has(info.catalogGroupId)) {
      const cg = catalogById.get(info.catalogGroupId)!;
      const orderedMembers = [...cg.members].sort((a, b) => (a.displayOrder ?? 0) - (b.displayOrder ?? 0)).map(m => m.name);
      const uniqueSizes: string[] = [];
      const seen = new Set<string>();
      for (const s of orderedMembers) { if (!seen.has(s)) { seen.add(s); uniqueSizes.push(s); } }
      for (const s of info.sizes.keys()) { if (!seen.has(s)) { seen.add(s); uniqueSizes.push(s); } }
      resolved.push({ key, code: cg.code, label: cleanInline(cg.name).slice(0, 24), sizes: uniqueSizes, fallbackRank: 50 });
    } else {
      const family = key.replace(/^fallback:/, '') as ReturnType<typeof classifySize>;
      const meta = fallbackMeta[family] ?? fallbackMeta.other;
      const ordered = family === 'other' ? usedSizes : [...usedSizes].sort(compareSizes);
      resolved.push({ key, code: meta.code, label: meta.label, sizes: ordered, fallbackRank: meta.rank });
    }
  }
  resolved.sort((a, b) => {
    const rankDiff = compareSizeGroupRank({ code: a.code, name: a.label }, { code: b.code, name: b.label });
    if (rankDiff !== 0) return rankDiff;
    if (a.fallbackRank !== b.fallbackRank) return a.fallbackRank - b.fallbackRank;
    return a.label.localeCompare(b.label, 'zh-CN');
  });
  return resolved;
}
export function buildSalesSlipPrint(data: SalesDetailDto): SlipPrintDocument {
  const { header: h, lines, settlements } = data.document;
  const settleNames = new Map(data.settlementNames.map(item => [item.settlementId, item]));
  const fitLabelOf = buildFitLabels(lines.map(line => line.snapshot.fitName));
  const lineSizeGroupIds = data.printCatalog?.lineSizeGroupIds;
  const catalogGroupIds = new Set((data.printCatalog?.sizeGroups ?? []).map(g => g.sizeGroupId));
  interface GroupedSalesRow {
    readonly groupKey: string; readonly productName: string; readonly productCode: string; readonly colorLabel: string; readonly unitPrice: string;
    readonly sizeSkuIds: Map<string, string>; readonly sizeQty: Map<string, bigint>; readonly sizeAmount: Map<string, bigint>;
  }
  const groupBuckets = new Map<string, { readonly catalogGroupId: string | null; readonly sizes: Map<string, boolean> }>();
  const resolveLineGroupKey = (line: SalesDetailDto['document']['lines'][number], size: string): { readonly key: string; readonly catalogGroupId: string | null } => {
    const sgId = lineSizeGroupIds?.[line.id] ?? null;
    if (sgId && catalogGroupIds.has(sgId)) return { key: `sg:${sgId}`, catalogGroupId: sgId };
    return { key: `fallback:${classifySize(size)}`, catalogGroupId: null };
  };
  for (const line of lines) {
    const size = line.snapshot.sizeName ?? '\0NULL';
    const { key, catalogGroupId } = resolveLineGroupKey(line, size);
    let bucket = groupBuckets.get(key);
    if (!bucket) { bucket = { catalogGroupId, sizes: new Map() }; groupBuckets.set(key, bucket); }
    bucket.sizes.set(size, bucket.sizes.get(size) || BigInt(line.quantity) !== 0n || BigInt(line.lineAmount) !== 0n);
  }
  const orderedGroups = buildOrderedSlipSizeGroups(data.printCatalog?.sizeGroups, groupBuckets);
  const slotCount = FIXED_SIZE_SLOTS;
  // A standalone pure-"无尺码" group can share slot 11 of a single regular group (<=10 sizes) without adding an empty divider.
  const regularGroups = orderedGroups.filter(g => !isPureNoSizeGroup(g.sizes));
  const mergePureNoSizeInto = regularGroups.length === 1 && regularGroups[0]!.sizes.length < slotCount ? regularGroups[0]!.key : null;
  const effectiveGroupOf = (rawKey: string): string => {
    if (!mergePureNoSizeInto) return rawKey;
    const grp = orderedGroups.find(g => g.key === rawKey);
    return grp && isPureNoSizeGroup(grp.sizes) ? mergePureNoSizeInto : rawKey;
  };
  const effectiveGroups = orderedGroups
    .filter(g => !(mergePureNoSizeInto && isPureNoSizeGroup(g.sizes)))
    .map(g => mergePureNoSizeInto === g.key && orderedGroups.some(other => isPureNoSizeGroup(other.sizes))
      ? { ...g, sizes: g.sizes.includes('无尺码') ? g.sizes : [...g.sizes, '无尺码'] }
      : g);
  const grouped = new Map<string, GroupedSalesRow>();
  let totalQuantity = 0n;
  for (const line of lines) {
    const qty = BigInt(line.quantity), amount = BigInt(line.lineAmount);
    totalQuantity += qty;
    const size = line.snapshot.sizeName ?? '\0NULL';
    const rawGroup = resolveLineGroupKey(line, size);
    const groupKey = effectiveGroupOf(rawGroup.key);
    const baseColor = cleanInline(line.snapshot.colorName ?? '未记录'), fitRaw = line.snapshot.fitName;
    const colorLabel = `${baseColor}/${cleanInline(fitLabelOf(fitRaw))}`;
    const displayName = cleanInline((line.snapshot.productName ?? '未记录') + (line.isGift === true ? '（赠品）' : ''));
    const productCode = cleanInline(line.snapshot.productCode ?? '未记录'), sign = qty < 0n ? 'NEG' : 'POS';
    const completeSnapshot = Boolean(line.snapshot.productCode?.trim() && line.snapshot.productName?.trim() && line.snapshot.colorName?.trim() && line.snapshot.fitName?.trim() && line.snapshot.sizeName?.trim());
    const baseKey = JSON.stringify([groupKey, sign, line.snapshot.productCode, line.snapshot.productName, line.snapshot.colorName, fitRaw ?? null, line.dealPrice, String(line.isGift), completeSnapshot ? '' : line.skuId]);
    const existing = grouped.get(baseKey);
    const rowKey = existing && existing.sizeSkuIds.has(size) && existing.sizeSkuIds.get(size) !== line.skuId ? `${baseKey}:${line.id}` : baseKey;
    let entry = grouped.get(rowKey);
    if (!entry) {
      entry = { groupKey, productName: displayName, productCode, colorLabel, unitPrice: formatMinorMoney(line.dealPrice), sizeSkuIds: new Map(), sizeQty: new Map(), sizeAmount: new Map() };
      grouped.set(rowKey, entry);
    }
    entry.sizeSkuIds.set(size, line.skuId);
    entry.sizeQty.set(size, (entry.sizeQty.get(size) ?? 0n) + qty);
    entry.sizeAmount.set(size, (entry.sizeAmount.get(size) ?? 0n) + amount);
  }
  // Ensure sizes belonging to standalone all-zero rows are never dropped from fallback headers
  for (const entry of grouped.values()) {
    const hasNonZero = [...entry.sizeQty.entries()].some(([s, q]) => q !== 0n || (entry.sizeAmount.get(s) ?? 0n) !== 0n);
    if (!hasNonZero) {
      const grp = effectiveGroups.find(g => g.key === entry.groupKey);
      if (grp) {
        const missing = [...entry.sizeSkuIds.keys()].filter(s => !grp.sizes.includes(s));
        if (missing.length > 0) (grp as { sizes: readonly string[] }).sizes = [...grp.sizes, ...missing.sort(compareSizes)];
      }
    }
  }
  const allHeaderSizes = effectiveGroups.flatMap(g => g.sizes);
  const sizeCompactor = makeSizeHeaderCompactor(allHeaderSizes);
  const rows: SlipMatrixRow[] = [];
  for (const grp of effectiveGroups) {
    const groupEntries = [...grouped.values()].filter(e => e.groupKey === grp.key);
    const isMultiChunk = grp.sizes.length > slotCount;
    for (let start = 0; start < grp.sizes.length; start += slotCount) {
      const slice = grp.sizes.slice(start, start + slotCount);
      const band = buildSizeBand(slice, slotCount, sizeCompactor.headerOf);
      for (const entry of groupEntries) {
        const hasLineInSlice = slice.some(size => entry.sizeSkuIds.has(size));
        const activeMask = slice.map(size => (entry.sizeQty.get(size) ?? 0n) !== 0n || (entry.sizeAmount.get(size) ?? 0n) !== 0n);
        if (isMultiChunk && !hasLineInSlice) continue;
        const chunkQty = slice.reduce((sum, size) => sum + (entry.sizeQty.get(size) ?? 0n), 0n);
        const chunkAmt = slice.reduce((sum, size) => sum + (entry.sizeAmount.get(size) ?? 0n), 0n);
        const showZeroCell = !activeMask.some(Boolean);
        const noteMask = showZeroCell ? slice.map(size => entry.sizeQty.has(size)) : activeMask;
        rows.push({
          groupKey: `${grp.key}:${start}`, groupLabel: grp.label, sizes: band.sizes,
          productName: entry.productName, productCode: entry.productCode, colorLabel: entry.colorLabel + sizeCompactor.notesFor(slice, noteMask),
          quantities: band.quantities(slice.map(size => { const v = entry.sizeQty.get(size); return v ? v.toString() : (showZeroCell && entry.sizeQty.has(size) ? '0' : ''); })),
          rowQuantity: chunkQty.toString(), unitPrice: entry.unitPrice, rowAmount: formatMinorMoney(chunkAmt.toString()), rowAmountMinor: chunkAmt,
        });
      }
    }
  }
  const giftKnown = lines.every(row => row.isGift !== null);
  const incoming = lines.filter(row => row.isGift === false && BigInt(row.quantity) < 0n).reduce((sum, row) => sum - BigInt(row.quantity), 0n);
  const outgoing = lines.filter(row => row.isGift === false && BigInt(row.quantity) > 0n).reduce((sum, row) => sum + BigInt(row.quantity), 0n);
  const pureReturn = isCurrentPureReturn(data);
  const nonGiftQtySummary = h.businessType === 'SALE'
    ? `数量（不含赠品）：${giftKnown ? (outgoing - incoming).toString() : '未记录'}`
    : `${pureReturn ? '退货数量（不含赠品）' : '退回数量（不含赠品）'}：${giftKnown ? incoming.toString() : '未记录'}${!pureReturn ? ` 售出数量（不含赠品）：${giftKnown ? outgoing.toString() : '未记录'}` : ''}`;
  return {
    kind: 'sales', status: h.status, number: h.number, businessDate: h.businessDate, slotCount, rows, totalQuantity: totalQuantity.toString(),
    note: cleanInline(h.note?.trim() ?? ''), responsibleName: cleanInline(data.referenceNames.salespersonName?.trim() || '—'),
    sales: {
      warehouseName: cleanInline(data.referenceNames.warehouseName ?? '未记录'), customerName: cleanInline(data.referenceNames.customerName ?? '未记录'),
      orderDiscountText: formatMinorMoney(h.orderDiscount), grossAmountText: formatMinorMoney(h.grossAmount), netDueText: formatMinorMoney(h.netDue),
      nonGiftQtySummary,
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
  const rows: SlipMatrixRow[] = [];
  const unifiedMembers = [...new Map(matrices.flatMap(section => section.group.members.map(member => [member.sizeId, member] as const))).values()];
  unifiedMembers.sort((a, b) => Number(classifySize(a.name) === 'other') - Number(classifySize(b.name) === 'other'));
  const names = unifiedMembers.map(member => member.name);
  const slotCount = FIXED_SIZE_SLOTS, { headerOf, notesFor } = makeSizeHeaderCompactor(names);
  const nonNoSizeMatrices = matrices.filter(section => !isPureNoSizeGroup(section.group.members.map(m => m.name)));
  const canUnifyTransfer = nonNoSizeMatrices.length <= 1 && unifiedMembers.length <= slotCount && new Set(names).size === unifiedMembers.length;
  const sharedBand = canUnifyTransfer ? buildSizeBand(names, slotCount, headerOf) : null;
  for (const { group, rows: matrixRows } of matrices) {
    const columns = sharedBand ? unifiedMembers : group.members;
    for (let start = 0; start < columns.length; start += slotCount) {
      const slice = columns.slice(start, start + slotCount), rawSizeLabels = slice.map(member => member.name);
      const band = sharedBand ?? buildSizeBand(rawSizeLabels, slotCount, headerOf);
      for (const row of matrixRows) {
        const counts = slice.map(member => row.quantities.get(row.skus.get(member.sizeId)?.skuId ?? '') ?? 0n);
        const colorLabel = `${cleanInline(row.current.colorName)}/${cleanInline(fitLabelOf(row.current.fitName))}${notesFor(rawSizeLabels, counts.map(Boolean))}`;
        rows.push({
          groupKey: sharedBand ? 'all' : `${group.sizeGroupId}:${start}`, groupLabel: cleanInline(group.name).slice(0, 24), sizes: band.sizes,
          productName: cleanInline(row.current.productName), productCode: cleanInline(row.current.productCode), colorLabel, quantities: band.quantities(counts.map(qty => qty ? qty.toString() : '')),
          rowQuantity: counts.reduce((sum, qty) => sum + qty, 0n).toString(), unitPrice: null, rowAmount: null, rowAmountMinor: null,
        });
      }
    }
  }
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
    note: cleanInline(h.note?.trim() ?? ''), responsibleName: cleanInline(data.references.responsibleName?.trim() || '—'),
    transfer: {
      fromWarehouseName: cleanInline(data.references.fromWarehouseName), toWarehouseName: cleanInline(data.references.toWarehouseName),
      summaryText: summaryText ? cleanInline(summaryText) : null,
    },
  };
}
export function buildPurchaseSlipPrint(data: PurchaseDetailDto): SlipPrintDocument {
  const { header: h, lines } = data.document;
  const fitLabelOf = buildFitLabels(lines.map(line => line.snapshot.fitName));
  const skuMap = new Map<string, PurchaseDetailDto['catalog']['skus'][number]>(data.catalog.skus.map(s => [s.skuId, s]));
  const catalogGroupIds = new Set(data.catalog.sizeGroups.map(g => g.sizeGroupId));
  const groupBuckets = new Map<string, { readonly catalogGroupId: string | null; readonly sizes: Map<string, boolean> }>();
  const resolveLineGroupKey = (line: PurchaseDetailDto['document']['lines'][number], size: string): { readonly key: string; readonly catalogGroupId: string | null } => {
    const sgId = skuMap.get(line.skuId)?.sizeGroupId ?? null;
    if (sgId && catalogGroupIds.has(sgId)) return { key: `sg:${sgId}`, catalogGroupId: sgId };
    return { key: `fallback:${classifySize(size)}`, catalogGroupId: null };
  };
  for (const line of lines) {
    const size = line.snapshot.sizeName ?? '\0NULL';
    const { key, catalogGroupId } = resolveLineGroupKey(line, size);
    let bucket = groupBuckets.get(key);
    if (!bucket) { bucket = { catalogGroupId, sizes: new Map() }; groupBuckets.set(key, bucket); }
    bucket.sizes.set(size, bucket.sizes.get(size) || BigInt(line.quantity) !== 0n);
  }
  const orderedGroups = buildOrderedSlipSizeGroups(data.catalog.sizeGroups, groupBuckets);
  const slotCount = FIXED_SIZE_SLOTS;
  const regularGroups = orderedGroups.filter(g => !isPureNoSizeGroup(g.sizes));
  const mergePureNoSizeInto = regularGroups.length === 1 && regularGroups[0]!.sizes.length < slotCount ? regularGroups[0]!.key : null;
  const effectiveGroupOf = (rawKey: string): string => {
    if (!mergePureNoSizeInto) return rawKey;
    const grp = orderedGroups.find(g => g.key === rawKey);
    return grp && isPureNoSizeGroup(grp.sizes) ? mergePureNoSizeInto : rawKey;
  };
  const effectiveGroups = orderedGroups
    .filter(g => !(mergePureNoSizeInto && isPureNoSizeGroup(g.sizes)))
    .map(g => mergePureNoSizeInto === g.key && orderedGroups.some(other => isPureNoSizeGroup(other.sizes))
      ? { ...g, sizes: g.sizes.includes('无尺码') ? g.sizes : [...g.sizes, '无尺码'] }
      : g);
  const grouped = new Map<string, { readonly groupKey: string; readonly productName: string; readonly productCode: string; readonly colorLabel: string; readonly unitPrice: string; readonly sizeQty: Map<string, bigint>; readonly sizeAmount: Map<string, bigint>; readonly sizeSku: Map<string, string> }>();
  let totalQuantity = 0n, inQty = 0n, retQty = 0n;
  for (const line of lines) {
    const qty = BigInt(line.quantity), amt = BigInt(line.lineAmount);
    totalQuantity += qty; if (qty > 0n) inQty += qty; else retQty -= qty;
    const size = line.snapshot.sizeName ?? '\0NULL';
    const groupKey = effectiveGroupOf(resolveLineGroupKey(line, size).key);
    const colorLabel = `${cleanInline(line.snapshot.colorName ?? '未记录')}/${cleanInline(fitLabelOf(line.snapshot.fitName))}`;
    const sign = qty < 0n ? 'OUT' : 'IN';
    const cat = skuMap.get(line.skuId);
    const baseKey = JSON.stringify([
      groupKey,
      cat?.productId ?? line.snapshot.productCode,
      line.snapshot.productCode,
      line.snapshot.productName,
      cat?.colorId ?? line.snapshot.colorName,
      line.snapshot.colorName,
      cat?.fitId ?? line.snapshot.fitName,
      line.snapshot.fitName,
      line.unitPrice,
      sign,
    ]);
    let entry: { readonly groupKey: string; readonly productName: string; readonly productCode: string; readonly colorLabel: string; readonly unitPrice: string; readonly sizeQty: Map<string, bigint>; readonly sizeAmount: Map<string, bigint>; readonly sizeSku: Map<string, string> } | undefined;
    for (let slot = 0; ; slot++) {
      const candidateKey = slot === 0 ? baseKey : `${baseKey}#${slot}`;
      const existing = grouped.get(candidateKey);
      if (!existing) {
        entry = { groupKey, productName: cleanInline(line.snapshot.productName ?? '未记录'), productCode: cleanInline(line.snapshot.productCode ?? '未记录'), colorLabel, unitPrice: formatMinorMoney(line.unitPrice), sizeQty: new Map(), sizeAmount: new Map(), sizeSku: new Map() };
        grouped.set(candidateKey, entry);
        break;
      }
      const existingSku = existing.sizeSku.get(size);
      if (existingSku === undefined || existingSku === line.skuId) {
        entry = existing;
        break;
      }
    }
    entry.sizeSku.set(size, line.skuId);
    entry.sizeQty.set(size, (entry.sizeQty.get(size) ?? 0n) + qty);
    entry.sizeAmount.set(size, (entry.sizeAmount.get(size) ?? 0n) + amt);
  }
  for (const entry of grouped.values()) {
    const hasNonZero = [...entry.sizeQty.values()].some(q => q !== 0n);
    if (!hasNonZero) {
      const grp = effectiveGroups.find(g => g.key === entry.groupKey);
      if (grp) {
        const missing = [...entry.sizeSku.keys()].filter(s => !grp.sizes.includes(s));
        if (missing.length > 0) (grp as { sizes: readonly string[] }).sizes = [...grp.sizes, ...missing.sort(compareSizes)];
      }
    }
  }
  const allHeaderSizes = effectiveGroups.flatMap(g => g.sizes);
  const sizeCompactor = makeSizeHeaderCompactor(allHeaderSizes);
  const rows: SlipMatrixRow[] = [];
  for (const grp of effectiveGroups) {
    const groupEntries = [...grouped.values()].filter(e => e.groupKey === grp.key);
    const isMultiChunk = grp.sizes.length > slotCount;
    for (let start = 0; start < grp.sizes.length; start += slotCount) {
      const slice = grp.sizes.slice(start, start + slotCount);
      const band = buildSizeBand(slice, slotCount, sizeCompactor.headerOf);
      for (const entry of groupEntries) {
        const hasLineInSlice = slice.some(size => entry.sizeSku.has(size));
        const activeMask = slice.map(size => (entry.sizeQty.get(size) ?? 0n) !== 0n);
        if (isMultiChunk && !hasLineInSlice) continue;
        const chunkQty = slice.reduce((sum, size) => sum + (entry.sizeQty.get(size) ?? 0n), 0n);
        const chunkAmt = slice.reduce((sum, size) => sum + (entry.sizeAmount.get(size) ?? 0n), 0n);
        const showZeroCell = !activeMask.some(Boolean);
        const noteMask = showZeroCell ? slice.map(size => entry.sizeQty.has(size)) : activeMask;
        rows.push({
          groupKey: `${grp.key}:${start}`, groupLabel: grp.label, sizes: band.sizes,
          productName: entry.productName, productCode: entry.productCode, colorLabel: entry.colorLabel + sizeCompactor.notesFor(slice, noteMask),
          quantities: band.quantities(slice.map(size => { const v = entry.sizeQty.get(size); return v ? v.toString() : (showZeroCell && entry.sizeQty.has(size) ? '0' : ''); })),
          rowQuantity: chunkQty.toString(), unitPrice: entry.unitPrice, rowAmount: formatMinorMoney(chunkAmt.toString()), rowAmountMinor: chunkAmt,
        });
      }
    }
  }
  const qtySummaryText = inQty > 0n && retQty > 0n ? `进货 ${inQty} 件 · 退货 ${retQty} 件 · 净入库 ${totalQuantity} 件` : retQty > 0n ? `退货共 ${retQty} 件` : `进货共 ${inQty} 件`;
  return {
    kind: 'purchase', status: h.status, number: h.number, businessDate: h.businessDate, slotCount, rows, totalQuantity: totalQuantity.toString(),
    note: cleanInline(h.note?.trim() ?? ''), responsibleName: cleanInline(data.references.responsibleName?.trim() || '—'),
    purchase: {
      supplierName: cleanInline(data.references.supplierName), warehouseName: cleanInline(data.references.warehouseName),
      businessTypeLabel: h.businessType === 'RETURN' ? '采购退货' : '普通采购',
      totalAmountText: formatMinorMoney(h.totalAmount), qtySummaryText,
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
function formatSizeHeader(label: string): string {
  const capacity = 6, slash = label.indexOf('/') + 1;
  if (slash > 0 && slash < label.length && displayUnits(label.slice(0, slash)) <= capacity && displayUnits(label.slice(slash)) <= capacity) {
    return `${label.slice(0, slash)}\n${label.slice(slash)}`;
  }
  if (displayUnits(label) <= capacity) return label;
  return splitTextByUnits(label, capacity).join('\n');
}
const cellCapacity = (widthMm: number) => Math.max(4, Math.floor((widthMm - 0.45) / 1.55));
function estimateRowVisualLines(row: SlipMatrixRow, capacities: readonly number[]): number {
  const cells = ['', row.productName, row.productCode, row.colorLabel, ...row.quantities, row.rowQuantity, row.unitPrice ?? '', row.rowAmount ?? ''];
  return Math.max(...capacities.map((capacity, i) => splitTextByUnits(cells[i] ?? '', capacity).length));
}
const settlementCapacities = [0.24, 0.40, 0.26].map(ratio => cellCapacity(SLIP_PRINTABLE_WIDTH_MM * 0.58 * ratio));
function estimateSettlementVisualLines(item: SlipPageSettlementItem): number {
  return Math.max(...[item.methodName, item.accountName, item.amountText].map((value, idx) => splitTextByUnits(value, settlementCapacities[idx]!).length));
}
export function paginateSlipDocument(slip: SlipPrintDocument, config: SlipPrintConfig): readonly SlipRenderedPage[] {
  const normalized = clampSlipConfig(config), baseMaxLines = slip.kind === 'transfer' ? normalized.transferRowsPerPage : slip.kind === 'purchase' ? normalized.purchaseRowsPerPage : normalized.salesRowsPerPage;
  const showPrice = (slip.kind === 'sales' && !normalized.hideSalesPrice) || (slip.kind === 'purchase' && !normalized.hidePurchasePrice);
  const maxLines = slip.status === 'VOID' ? Math.max(4, baseMaxLines - 2) : baseMaxLines;
  const allSettlements: SlipPageSettlementItem[] = [];
  if (showPrice && slip.sales) {
    slip.sales.settlements.forEach((item, idx) => {
      const mParts = splitTextByUnits(cleanInline(item.methodName), settlementCapacities[0]! * 8), aParts = splitTextByUnits(cleanInline(item.accountName), settlementCapacities[1]! * 8), count = Math.max(mParts.length, aParts.length);
      for (let k = 0; k < count; k++) allSettlements.push({ seq: k === 0 ? String(idx + 1) : '续', methodName: mParts[k] ?? '', accountName: aParts[k] ?? '', amountText: k === 0 ? cleanInline(item.amountText) : '' });
    });
  }
  interface RawPage { isGoodsPage: boolean; isLastGoodsPage: boolean; headerSizes: readonly string[]; entries: SlipPageEntry[]; qty: bigint; amountMinor: bigint; visualUsed: number; settlements: SlipPageSettlementItem[]; }
  const pages: RawPage[] = [];
  if (slip.rows.length === 0) {
    pages.push({ isGoodsPage: true, isLastGoodsPage: true, headerSizes: Array.from({ length: slip.slotCount }, (_, slot) => slot === slip.slotCount - 1 ? '无尺码' : ''), entries: [], qty: 0n, amountMinor: 0n, visualUsed: 1, settlements: [] });
  } else {
    let current: RawPage | null = null, currentGroupKey = '';
    const emptyQuantities = Array.from({ length: slip.slotCount }, () => ''), sliceBudget = Math.max(7, Math.min(18, maxLines));
    const capacities = slipColumnWidths(showPrice).map(cellCapacity);
    const maxNameUnits = sliceBudget * capacities[1]!, maxCodeUnits = sliceBudget * capacities[2]!, maxColorUnits = sliceBudget * capacities[3]!;
    for (let i = 0; i < slip.rows.length; i++) {
      const baseRow = slip.rows[i]!, nParts = splitTextByUnits(cleanInline(baseRow.productName), maxNameUnits), cParts = splitTextByUnits(cleanInline(baseRow.productCode), maxCodeUnits), colParts = splitTextByUnits(cleanInline(baseRow.colorLabel), maxColorUnits), headerSizes = baseRow.sizes.map(formatSizeHeader);
      const sliceCount = Math.max(nParts.length, cParts.length, colParts.length);
      for (let k = 0; k < sliceCount; k++) {
        const row: SlipMatrixRow = k === 0
          ? { ...baseRow, productName: nParts[0] ?? '', productCode: cParts[0] ?? '', colorLabel: colParts[0] ?? '' }
          : { ...baseRow, productName: nParts[k] ?? '', productCode: cParts[k] ?? '', colorLabel: colParts[k] ?? '', quantities: emptyQuantities, rowQuantity: '', unitPrice: null, rowAmount: null, rowAmountMinor: null };
        const rowLines = estimateRowVisualLines(row, capacities), needsGroupSwitch = k === 0 && current !== null && row.groupKey !== currentGroupKey;
        const groupLines = needsGroupSwitch ? 2 : 0, neededSlots = groupLines + rowLines;
        if (current === null || (current.entries.length > 0 && current.visualUsed + neededSlots > maxLines)) {
          current = { isGoodsPage: true, isLastGoodsPage: false, headerSizes, entries: [], qty: 0n, amountMinor: 0n, visualUsed: 0, settlements: [] };
          pages.push(current); currentGroupKey = row.groupKey;
        } else if (needsGroupSwitch) {
          current.entries.push({ kind: 'group', label: row.groupLabel, sizes: headerSizes }); currentGroupKey = row.groupKey; current.visualUsed += groupLines;
        }
        current.entries.push({ kind: 'row', seq: k === 0 ? String(i + 1) : '续', row });
        if (k === 0) { current.qty += BigInt(row.rowQuantity); if (row.rowAmountMinor !== null) current.amountMinor += row.rowAmountMinor; }
        current.visualUsed += rowLines;
      }
    }
    if (pages.length > 0) pages[pages.length - 1]!.isLastGoodsPage = true;
  }
  if (allSettlements.length > 0) {
    const lastGoods = pages[pages.length - 1]!, inlineBudget = Math.min(2, Math.max(0, Math.floor((15 - lastGoods.visualUsed) / 1.5)));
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
    pageAmountText: slip.kind === 'sales' || slip.kind === 'purchase' ? formatMinorMoney(page.amountMinor.toString()) : null, settlements: page.settlements,
  }));
}
export function formatSlipSubtotalLabel(slip: SlipPrintDocument, page: SlipRenderedPage, showPrice: boolean): string {
  const nonGift = slip.kind === 'sales' && slip.sales ? slip.sales.nonGiftQtySummary : '';
  if (page.totalPages > 1) {
    if (!page.isLastGoodsPage) return '本页小计';
    if (slip.kind === 'sales') return `本页小计（整单总计 ${slip.totalQuantity} 件，${nonGift}${showPrice && slip.sales ? ` / ¥${slip.sales.grossAmountText}` : ''}）`;
    if (slip.kind === 'purchase' && slip.purchase) return `本页小计（整单合计：${slip.purchase.qtySummaryText}${showPrice ? ` / 整单金额 ¥${slip.purchase.totalAmountText}` : ''}）`;
    return `本页小计（整单总计 ${slip.totalQuantity} 件）`;
  }
  if (slip.kind === 'sales') return `合 计（${nonGift}）`;
  if (slip.kind === 'purchase' && slip.purchase) return `合 计（${slip.purchase.qtySummaryText}）`;
  return '合 计';
}
export function slipVoidNotice(slip: SlipPrintDocument): string | null {
  return slip.status !== 'VOID' ? null : slip.kind === 'sales' ? '【已删除】本单已删除，不计入有效销售' : slip.kind === 'purchase' ? '【已删除】本单已删除，不计入有效进货' : '【已删除】本单已删除，不计入有效调拨';
}
export function resolveSlipTitle(slip: SlipPrintDocument, config: SlipPrintConfig): string {
  if (slip.kind === 'sales') return config.salesTitle.trim() || DEFAULT_SLIP_PRINT_CONFIG.salesTitle;
  if (slip.kind === 'purchase') return config.purchaseTitle.trim() || DEFAULT_SLIP_PRINT_CONFIG.purchaseTitle;
  return config.transferTitle.trim() || DEFAULT_SLIP_PRINT_CONFIG.transferTitle;
}
function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
export function createDocumentPrintHtml(document: DocumentOutput, configInput?: Partial<SlipPrintConfig>): string {
  const config = clampSlipConfig(configInput), slip = document.slipPrint;
  if (!slip) {
    const cell = (v: string | null) => escapeHtml(v ?? '未记录');
    return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>${escapeHtml(document.number)} · ${escapeHtml(document.title)}</title><style>@page{size:241mm 140mm;margin:0}*{box-sizing:border-box}body{margin:0;background:#fff;color:#000;font-family:"Songti SC","SimSun",serif;font-size:8.5pt}.paper{padding:11.5mm 44mm 5.5mm 17mm}table{width:100%;border-collapse:collapse}th,td{border:.25mm solid #000;padding:.5mm .8mm;text-align:left;vertical-align:middle}</style></head><body><main class="paper"><h1>${escapeHtml(document.title)}</h1><div>${document.metadata.filter(([key]) => !/^(?:制单人|审核人|打印人|签收人)$/.test(key)).map(([k, v]) => `<span>${escapeHtml(k)}：${cell(v)} </span>`).join('')}</div>${document.sections.map(s => `<table><thead><tr>${s.columns.map(c => `<th>${escapeHtml(c)}</th>`).join('')}</tr></thead><tbody>${s.rows.map(r => `<tr>${r.map(v => `<td>${cell(v)}</td>`).join('')}</tr>`).join('')}</tbody></table>`).join('')}</main></body></html>`;
  }
  const pages = paginateSlipDocument(slip, config), title = resolveSlipTitle(slip, config), voidBanner = slipVoidNotice(slip);
  const showPrice = (slip.kind === 'sales' && !config.hideSalesPrice) || (slip.kind === 'purchase' && !config.hidePurchasePrice);
  const totalCols = 4 + slip.slotCount + 1 + (showPrice ? 2 : 0), colgroup = `<colgroup>${slipColumnWidths(showPrice).map(width => `<col style="width:${width}mm">`).join('')}</colgroup>`;
  const tx = `${config.offsetXMm.toFixed(1)}mm`, ty = `${config.offsetYMm.toFixed(1)}mm`;
  const metaHtml = `<div class="meta">${slipMetadata(slip).map(([label, value]) => `<div><strong>${label}：</strong>${escapeHtml(value)}</div>`).join('')}</div>`;
  const pagesHtml = pages.map(page => {
    const bodyFont = slipBodyFontPt(slip, page);
    let goodsTableHtml = '';
    if (page.isGoodsPage) {
      let bodyRows = page.entries.length === 0 ? `<tr><td colspan="${totalCols}" class="center">没有已记录明细</td></tr>`
        : page.entries.map(entry => entry.kind === 'group'
          ? `<tr class="sub-head"><td colspan="4" class="left">尺码组切换：${escapeHtml(entry.label)}</td>${entry.sizes.map(s => `<td class="center size-head">${escapeHtml(s)}</td>`).join('')}<td class="center">小计</td>${showPrice ? '<td class="center">单价</td><td class="center">金额</td>' : ''}</tr>`
          : `<tr><td class="center num-cell">${entry.seq}</td><td class="center num-cell">${escapeHtml(entry.row.productName)}</td><td class="center num-cell">${escapeHtml(entry.row.productCode)}</td><td class="center num-cell">${escapeHtml(entry.row.colorLabel)}</td>${entry.row.quantities.map(q => `<td class="center num-cell">${escapeHtml(q)}</td>`).join('')}<td class="center bold num-cell">${escapeHtml(entry.row.rowQuantity)}</td>${showPrice ? `<td class="center num-cell">${escapeHtml(entry.row.unitPrice ?? '')}</td><td class="center num-cell">${escapeHtml(entry.row.rowAmount ?? '')}</td>` : ''}</tr>`).join('');
      bodyRows += `<tr class="bold"><td colspan="${4 + slip.slotCount}" class="right num-cell">${escapeHtml(formatSlipSubtotalLabel(slip, page, showPrice))}</td><td class="center num-cell">${escapeHtml(page.pageQuantity)}</td>${showPrice ? `<td></td><td class="center num-cell">${escapeHtml(page.pageAmountText ?? '')}</td>` : ''}</tr>`;
      goodsTableHtml = `<table class="main">${colgroup}<thead><tr><th>序</th><th>存货名称</th><th>款号</th><th>颜色/版型</th>${page.headerSizes.map(s => `<th class="size-head">${escapeHtml(s)}</th>`).join('')}<th>数量</th>${showPrice ? '<th>单价</th><th>金额</th>' : ''}</tr></thead><tbody>${bodyRows}</tbody></table>`;
    }
    let extraHtml = '';
    if (showPrice && slip.sales && (page.settlements.length > 0 || page.isLastPage)) {
      const settleTable = page.settlements.length > 0
        ? `<table class="settle${page.isGoodsPage ? '' : ' settle-full'}"><thead><tr><th style="width:10%">序号</th><th style="width:24%">结算方式</th><th>账号名称</th><th style="width:26%">收款金额</th></tr></thead><tbody>${page.settlements.map(s => `<tr><td class="center num-cell">${s.seq}</td><td class="center num-cell">${escapeHtml(s.methodName)}</td><td class="center num-cell">${escapeHtml(s.accountName)}</td><td class="center num-cell">${escapeHtml(s.amountText)}</td></tr>`).join('')}</tbody></table>` : '<div></div>';
      const amountBox = page.isLastPage ? `<div class="amount-box"><div>整单商品金额：<strong>${escapeHtml(slip.sales.grossAmountText)}</strong></div><div>抹零优惠：<strong>${escapeHtml(slip.sales.orderDiscountText)}</strong>　应结金额：<strong>${escapeHtml(slip.sales.netDueText)}</strong></div></div>` : '';
      extraHtml = `${page.isGoodsPage ? '' : '<div class="settle-cont-title">收退款明细（续页）</div>'}<div class="sales-extra">${settleTable}${amountBox}</div>`;
    } else if (page.isLastPage && slip.kind === 'transfer' && slip.transfer) {
      extraHtml = `<div class="transfer-extra"><span>${slip.transfer.summaryText ? `<strong>商品汇总：</strong>${escapeHtml(slip.transfer.summaryText)}` : ''}</span><span><strong>整单调拨总数：</strong>${escapeHtml(slip.totalQuantity)} 件</span></div>`;
    } else if (page.isLastPage && slip.kind === 'purchase' && slip.purchase) {
      extraHtml = `<div class="transfer-extra"><span><strong>数量汇总：</strong>${escapeHtml(slip.purchase.qtySummaryText)}</span><span>${showPrice ? `<strong>应付净额：</strong>¥${escapeHtml(slip.purchase.totalAmountText)}` : ''}</span></div>`;
    }
    const addressHtml = slip.kind === 'sales' && config.showAddress && config.addressText.trim() ? `<div class="address ellipsis">${escapeHtml(config.addressText.trim())}</div>` : '';
    const voidHtml = voidBanner ? `<div class="void-banner">${escapeHtml(voidBanner)}</div>` : '';
    return `<article class="sheet"><div class="inner" style="transform:translate(${tx},${ty});--body-font:${bodyFont}pt;--row-h:${bodyFont <= 8.5 ? 4.0 : 4.5}mm;--size-font:${showPrice ? 7.5 : 8}pt"><div class="head-bar"><h1>${escapeHtml(title)}</h1><span class="pager">第 ${page.pageIndex + 1} / ${page.totalPages} 页</span></div>${voidHtml}${metaHtml}<div class="body">${goodsTableHtml}${extraHtml}</div>${addressHtml}</div></article>`;
  }).join('');
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>${escapeHtml(slip.number)} · ${escapeHtml(title)}</title><style>@page{size:241mm 140mm;margin:0}*{box-sizing:border-box}html,body{margin:0;padding:0;background:#fff;color:#000;font-family:"Songti SC","SimSun","STSong",serif}.sheet{position:relative;width:241mm;height:140mm;overflow:hidden;page-break-after:always;break-after:page}.sheet:last-child{page-break-after:auto;break-after:auto}.inner{position:absolute;left:17mm;width:180mm;top:0;bottom:0;padding:11.5mm 0 5.5mm;display:flex;flex-direction:column}.head-bar{position:relative;margin-bottom:.4mm}h1{margin:0;padding:0 16mm;font-size:14pt;font-weight:700;text-align:center;letter-spacing:.6mm;line-height:1.2;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.pager{position:absolute;right:0;top:.3mm;font-size:8.5pt}.meta{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:.2mm 2.5mm;font-size:9pt;line-height:1.2;margin-bottom:.6mm}.meta>div{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.body{flex:1;min-height:0}table{width:100%;border-collapse:collapse;table-layout:fixed;font-size:var(--body-font);line-height:1.12}th,td{border:.2mm solid #000;padding:.12mm .3mm;height:var(--row-h);vertical-align:middle;white-space:normal;overflow-wrap:anywhere}td.num-cell{word-break:break-all}.main th,.sub-head td{height:6.6mm}th{text-align:center;font-weight:700}th.size-head,.sub-head td.size-head{white-space:pre-line;padding:.1mm .2mm;font-size:var(--size-font)}.sub-head td{font-weight:700}.center{text-align:center;font-variant-numeric:tabular-nums}.right{text-align:right;font-variant-numeric:tabular-nums}.left{text-align:left}.bold{font-weight:700}.ellipsis{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.sales-extra{display:flex;align-items:flex-end;justify-content:space-between;gap:3mm;margin-top:.8mm}.settle{width:58%}.settle-full{width:58%}.settle-cont-title{font-size:7pt;font-weight:700;margin-bottom:.4mm}.void-banner{text-align:center;font-size:8.5pt;font-weight:700;border:.28mm solid #000;padding:.2mm 1.5mm;margin-bottom:.5mm}.amount-box{font-size:8.5pt;text-align:right;line-height:1.3;max-width:40%;white-space:normal;overflow-wrap:anywhere}.transfer-extra{display:flex;justify-content:space-between;gap:3mm;margin-top:.5mm;font-size:8.5pt}.transfer-extra>span:first-child{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.transfer-extra>span:last-child{flex-shrink:0}.address{margin-top:auto;padding-top:.5mm;font-size:8.5pt;line-height:1.2}</style></head><body>${pagesHtml}</body></html>`;
}
