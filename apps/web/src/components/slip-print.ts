import type { SalesDetailDto } from '../sales/index.ts';
import { isCurrentPureReturn } from '../sales/index.ts';
import type { TransferDetailDto } from '../transfers/index.ts';
import { transferMatrix } from '../transfers/index.ts';
import type { DocumentOutput } from './document-output-contracts.ts';

export type SlipPreviewViewMode = 'print-only' | 'realistic';
export interface SlipPrintConfig { readonly printerName: string; readonly viewMode: SlipPreviewViewMode; readonly offsetXMm: number; readonly offsetYMm: number; readonly salesRowsPerPage: number; readonly transferRowsPerPage: number; readonly hideSalesPrice: boolean; readonly salesTitle: string; readonly transferTitle: string; readonly showAddress: boolean; readonly addressText: string }
export const SLIP_PRINT_STORAGE_KEY = 'naijue.erp.slipPrintConfig.v1';
export const DEFAULT_SLIP_ADDRESS = '地址：杭州市上城区九堡科兴街多立方公寓16幢8号（杰卫亚服饰）  0571-88951680 18958021881';
export const DEFAULT_SLIP_PRINT_CONFIG: SlipPrintConfig = Object.freeze({ printerName: '', viewMode: 'print-only', offsetXMm: 0, offsetYMm: 0, salesRowsPerPage: 12, transferRowsPerPage: 20, hideSalesPrice: false, salesTitle: '奈爵服饰 · 销货单', transferTitle: '奈爵服饰 · 调拨单', showAddress: true, addressText: DEFAULT_SLIP_ADDRESS });
export interface SlipMatrixRow { readonly groupKey: string; readonly groupLabel: string; readonly sizes: readonly string[]; readonly productName: string; readonly productCode: string; readonly colorLabel: string; readonly quantities: readonly string[]; readonly rowQuantity: string; readonly unitPrice: string | null; readonly rowAmount: string | null; readonly rowAmountMinor: bigint | null }
export interface SlipSettlementRow { readonly methodName: string; readonly accountName: string; readonly amountText: string }
export interface SlipPrintDocument { readonly kind: 'sales' | 'transfer'; readonly status: 'DRAFT' | 'APPROVED' | 'VOID'; readonly number: string; readonly businessDate: string; readonly slotCount: number; readonly rows: readonly SlipMatrixRow[]; readonly totalQuantity: string; readonly note: string; readonly responsibleName: string; readonly sales?: { readonly warehouseName: string; readonly customerName: string; readonly orderDiscountText: string; readonly grossAmountText: string; readonly netDueText: string; readonly nonGiftQtySummary: string; readonly settlements: readonly SlipSettlementRow[] }; readonly transfer?: { readonly fromWarehouseName: string; readonly toWarehouseName: string; readonly summaryText: string | null } }
export type SlipPageEntry = { readonly kind: 'group'; readonly label: string; readonly sizes: readonly string[] } | { readonly kind: 'row'; readonly seq: string; readonly row: SlipMatrixRow };
export interface SlipPageSettlementItem { readonly seq: string; readonly methodName: string; readonly accountName: string; readonly amountText: string }
export interface SlipRenderedPage { readonly pageIndex: number; readonly totalPages: number; readonly isLastPage: boolean; readonly isGoodsPage: boolean; readonly isLastGoodsPage: boolean; readonly headerSizes: readonly string[]; readonly entries: readonly SlipPageEntry[]; readonly pageQuantity: string; readonly pageAmountText: string | null; readonly settlements: readonly SlipPageSettlementItem[] }

export function formatMinorMoney(minor: string): string {
  const v = BigInt(minor), neg = v < 0n, a = neg ? -v : v;
  return `${neg ? '-' : ''}${(a / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${String(a % 100n).padStart(2, '0')}`;
}
const cleanInline = (t: string) => t.replace(/\r\n|[\r\n\v\f\u0085\u2028\u2029]/g, '↵');
export function clampSlipConfig(input: Partial<SlipPrintConfig> | null | undefined): SlipPrintConfig {
  const s = input ?? {}, leg = (s as { readonly rowsPerPage?: unknown }).rowsPerPage, d = DEFAULT_SLIP_PRINT_CONFIG;
  const num = (v: unknown, lo: number, hi: number, fb: number, step: number) => typeof v === 'number' && Number.isFinite(v) ? Math.round(Math.min(hi, Math.max(lo, v)) / step) * step : fb;
  return {
    printerName: typeof s.printerName === 'string' ? s.printerName.slice(0, 200) : d.printerName,
    viewMode: s.viewMode === 'realistic' ? 'realistic' : 'print-only',
    offsetXMm: num(s.offsetXMm, -3.5, 3.5, d.offsetXMm, 0.5), offsetYMm: num(s.offsetYMm, -3.5, 3.5, d.offsetYMm, 0.5),
    salesRowsPerPage: num(s.salesRowsPerPage ?? leg, 4, 15, d.salesRowsPerPage, 1), transferRowsPerPage: num(s.transferRowsPerPage ?? leg, 4, 20, d.transferRowsPerPage, 1),
    hideSalesPrice: typeof s.hideSalesPrice === 'boolean' ? s.hideSalesPrice : d.hideSalesPrice,
    salesTitle: typeof s.salesTitle === 'string' ? cleanInline(s.salesTitle).slice(0, 60) : d.salesTitle,
    transferTitle: typeof s.transferTitle === 'string' ? cleanInline(s.transferTitle).slice(0, 60) : d.transferTitle,
    showAddress: typeof s.showAddress === 'boolean' ? s.showAddress : d.showAddress,
    addressText: typeof s.addressText === 'string' ? cleanInline(s.addressText).slice(0, 160) : d.addressText,
  };
}
export const readSlipPrintConfig = (): SlipPrintConfig => { try { const r = globalThis.localStorage?.getItem(SLIP_PRINT_STORAGE_KEY); return r ? clampSlipConfig(JSON.parse(r) as Partial<SlipPrintConfig>) : DEFAULT_SLIP_PRINT_CONFIG; } catch { return DEFAULT_SLIP_PRINT_CONFIG; } };
export const saveSlipPrintConfig = (c: SlipPrintConfig): SlipPrintConfig => { const n = clampSlipConfig(c); try { globalThis.localStorage?.setItem(SLIP_PRINT_STORAGE_KEY, JSON.stringify(n)); } catch {} return n; };
export const resetSlipPrintConfig = (): SlipPrintConfig => { try { globalThis.localStorage?.removeItem(SLIP_PRINT_STORAGE_KEY); } catch {} return DEFAULT_SLIP_PRINT_CONFIG; };
const shortFit = (f: string | null) => { if (!f) return '未记录'; const t = f.trim(), i = t.indexOf('（'); return i > 0 ? t.slice(0, i) : t; };
function classifySize(size: string): 'tops' | 'numeric' | 'other' {
  const s = size.trim();
  if (/^\d{3}\//.test(s) || /^(?:XXS|XS|S|M|L|XL|XXL|XXXL|[2-6]XL)$/i.test(s)) return 'tops';
  if (/^\d{2}$/.test(s)) { const n = parseInt(s, 10); if (n >= 24 && n <= 48) return 'numeric'; }
  return 'other';
}
const ALPHA_RANK: Readonly<Record<string, number>> = { XXS: 1, XS: 2, S: 3, M: 4, L: 5, XL: 6, '2XL': 7, XXL: 7, '3XL': 8, XXXL: 8, '4XL': 9, '5XL': 10, '6XL': 11 };
function compareSizes(a: string, b: string): number {
  const na = /^(\d+)/.exec(a.trim()), nb = /^(\d+)/.exec(b.trim());
  if (na && nb) { const d = parseInt(na[1]!, 10) - parseInt(nb[1]!, 10); if (d !== 0) return d; }
  const ra = ALPHA_RANK[a.trim().toUpperCase()] ?? 99, rb = ALPHA_RANK[b.trim().toUpperCase()] ?? 99;
  return ra !== rb ? ra - rb : a.localeCompare(b, 'zh-CN');
}
function buildSizeBand(sizes: readonly string[], slotCount: number, headerOf: (s: string) => string) {
  const noIdx = sizes.flatMap((s, i) => s.trim() === '无尺码' ? [i] : []), idx = sizes.map((_, i) => i), pinned = noIdx.length === 1 ? idx.splice(noIdx[0]!, 1)[0] : undefined;
  const slots = Array.from({ length: slotCount }, (_, slot) => slot === slotCount - 1 && pinned !== undefined ? pinned : idx[slot]);
  const project = (cells: readonly string[], ph = '') => slots.map((i, slot) => i !== undefined ? cells[i]! : slot === slotCount - 1 ? ph : '');
  return { sizes: project(sizes.map(headerOf), noIdx.length === 0 ? '无尺码' : ''), quantities: project };
}
const FIXED_SIZE_SLOTS = 11;
export const SLIP_PRINTABLE_WIDTH_MM = 180;
export const slipColumnWidths = (showPrice: boolean): readonly number[] => showPrice ? [4.5, 16.5, 19.5, 15.5, ...Array<number>(FIXED_SIZE_SLOTS).fill(7.9), 8.1, 14, 15] : [5, 18, 23.5, 17.5, ...Array<number>(FIXED_SIZE_SLOTS).fill(9.6), 10.4];
export const slipBodyFontPt = (slip: SlipPrintDocument, page: SlipRenderedPage) => slip.kind === 'transfer' && page.entries.length >= 16 ? 8.5 : 9;
export function slipMetadata(slip: SlipPrintDocument): readonly (readonly [string, string])[] {
  const start = [['单据日期', slip.businessDate], ['单据编号', slip.number]] as const, note = ['备注', slip.note || '—'] as const, resp = ['负责人', slip.responsibleName] as const;
  return slip.sales ? [...start, ['仓库', slip.sales.warehouseName], ['客户', slip.sales.customerName], resp, note] : [...start, note, ['调出仓库', slip.transfer?.fromWarehouseName ?? '未记录'], ['调入仓库', slip.transfer?.toWarehouseName ?? '未记录'], resp];
}
function buildFitLabels(fitNames: Iterable<string | null>) {
  const owners = new Map<string, Set<string>>();
  for (const r of fitNames) { if (!r) continue; const t = r.trim(), s = shortFit(t), set = owners.get(s) ?? new Set<string>(); set.add(t); owners.set(s, set); }
  return (f: string | null) => { if (!f || !f.trim()) return '未记录'; const t = f.trim(), s = shortFit(t); return (owners.get(s)?.size ?? 0) > 1 ? t : s; };
}
function makeSizeHeaderCompactor(rawSizes: Iterable<string>) {
  const base = (r: string) => r === '\0NULL' || !r.trim() ? '未记录' : cleanInline(r.trim()), owners = new Map<string, Set<string>>();
  for (const r of rawSizes) { const l = base(r), set = owners.get(l) ?? new Set<string>(); set.add(r); owners.set(l, set); }
  const used = new Set<string>(); for (const [l, set] of owners) if (set.size === 1 && formatSizeHeader(l).split('\n').length <= 2) used.add(l);
  const tags = new Map<string, { readonly tag: string; readonly detail: string }>(); let seq = 1;
  const headerOf = (r: string) => {
    const l = base(r), col = (owners.get(l)?.size ?? 0) > 1; if (!col && used.has(l)) return l;
    let e = tags.get(r); if (!e) { while (used.has(`码#${seq}`)) seq++; const tag = `码#${seq++}`; used.add(tag); e = { tag, detail: col ? (r === '\0NULL' ? '未记录(空)' : JSON.stringify(r)) : l }; tags.set(r, e); }
    return e.tag;
  };
  return { headerOf, notesFor: (sizes: readonly string[], active: readonly boolean[]) => sizes.map((s, i) => active[i] ? tags.get(s) : undefined).filter(Boolean).map(e => ` [${e!.tag}:${e!.detail}]`).join('') };
}
export function buildSalesSlipPrint(data: SalesDetailDto): SlipPrintDocument {
  const { header: h, lines, settlements } = data.document, settleNames = new Map(data.settlementNames.map(i => [i.settlementId, i])), fitLabelOf = buildFitLabels(lines.map(l => l.snapshot.fitName));
  const sizeAct = { tops: new Map<string, boolean>(), numeric: new Map<string, boolean>(), other: new Map<string, boolean>() };
  for (const { snapshot, quantity, lineAmount } of lines) { const sz = snapshot.sizeName ?? '\0NULL', m = sizeAct[classifySize(sz)]; m.set(sz, m.get(sz) || BigInt(quantity) !== 0n || BigInt(lineAmount) !== 0n); }
  const sizesFor = (f: keyof typeof sizeAct) => { const m = sizeAct[f], a = [...m.keys()].filter(s => m.get(s)); return a.length ? a : [...m.keys()]; };
  const tops = sizesFor('tops').sort(compareSizes), numeric = sizesFor('numeric').sort(compareSizes), other = sizesFor('other'), all = [...tops, ...numeric, ...other], slotCount = FIXED_SIZE_SLOTS, unified = all.length <= slotCount, orderedSizes = { tops, numeric, other, all };
  const grouped = new Map<string, { family: 'all' | ReturnType<typeof classifySize>; productName: string; productCode: string; colorLabel: string; unitPrice: string; sizeSkuIds: Map<string, string>; sizeQty: Map<string, bigint>; sizeAmount: Map<string, bigint> }>();
  let totalQty = 0n;
  for (const l of lines) {
    const qty = BigInt(l.quantity), amt = BigInt(l.lineAmount); totalQty += qty;
    const sz = l.snapshot.sizeName ?? '\0NULL', family = unified ? 'all' : classifySize(sz), fitRaw = l.snapshot.fitName;
    const complete = Boolean(l.snapshot.productCode?.trim() && l.snapshot.productName?.trim() && l.snapshot.colorName?.trim() && fitRaw?.trim() && l.snapshot.sizeName?.trim());
    const baseKey = JSON.stringify([family, qty < 0n ? 'NEG' : 'POS', l.snapshot.productCode, l.snapshot.productName, l.snapshot.colorName, fitRaw ?? null, l.dealPrice, String(l.isGift), complete ? '' : l.skuId]);
    const ex = grouped.get(baseKey), rowKey = ex && ex.sizeSkuIds.has(sz) && ex.sizeSkuIds.get(sz) !== l.skuId ? `${baseKey}:${l.id}` : baseKey;
    let e = grouped.get(rowKey);
    if (!e) { e = { family, productName: cleanInline((l.snapshot.productName ?? '未记录') + (l.isGift === true ? '（赠品）' : '')), productCode: cleanInline(l.snapshot.productCode ?? '未记录'), colorLabel: `${cleanInline(l.snapshot.colorName ?? '未记录')}/${cleanInline(fitLabelOf(fitRaw))}`, unitPrice: formatMinorMoney(l.dealPrice), sizeSkuIds: new Map(), sizeQty: new Map(), sizeAmount: new Map() }; grouped.set(rowKey, e); }
    e.sizeSkuIds.set(sz, l.skuId); e.sizeQty.set(sz, (e.sizeQty.get(sz) ?? 0n) + qty); e.sizeAmount.set(sz, (e.sizeAmount.get(sz) ?? 0n) + amt);
  }
  const familyLabels = { all: '', tops: '上装尺码', numeric: '裤装尺码', other: '其他尺码' }, rows: SlipMatrixRow[] = [], comp = makeSizeHeaderCompactor(all), sharedBand = unified ? buildSizeBand(all, slotCount, comp.headerOf) : null;
  for (const e of grouped.values()) {
    const allSizes = orderedSizes[e.family], multi = allSizes.length > slotCount;
    for (let start = 0; start < allSizes.length; start += slotCount) {
      const slice = allSizes.slice(start, start + slotCount), active = slice.map(s => (e.sizeQty.get(s) ?? 0n) !== 0n || (e.sizeAmount.get(s) ?? 0n) !== 0n);
      if (multi && !active.some(Boolean)) continue;
      const band = sharedBand ?? buildSizeBand(slice, slotCount, comp.headerOf), cQty = slice.reduce((s, z) => s + (e.sizeQty.get(z) ?? 0n), 0n), cAmt = slice.reduce((s, z) => s + (e.sizeAmount.get(z) ?? 0n), 0n);
      rows.push({ groupKey: `${e.family}:${start}`, groupLabel: familyLabels[e.family], sizes: band.sizes, productName: e.productName, productCode: e.productCode, colorLabel: e.colorLabel + comp.notesFor(slice, active), quantities: band.quantities(slice.map(z => { const v = e.sizeQty.get(z); return v ? v.toString() : ''; })), rowQuantity: cQty.toString(), unitPrice: e.unitPrice, rowAmount: formatMinorMoney(cAmt.toString()), rowAmountMinor: cAmt });
    }
  }
  const giftKnown = lines.every(r => r.isGift !== null), inc = lines.filter(r => r.isGift === false && BigInt(r.quantity) < 0n).reduce((s, r) => s - BigInt(r.quantity), 0n), out = lines.filter(r => r.isGift === false && BigInt(r.quantity) > 0n).reduce((s, r) => s + BigInt(r.quantity), 0n), pureReturn = isCurrentPureReturn(data);
  const nonGiftQtySummary = h.businessType === 'SALE' ? `数量（不含赠品）：${giftKnown ? (out - inc).toString() : '未记录'}` : `${pureReturn ? '退货数量（不含赠品）' : '退回数量（不含赠品）'}：${giftKnown ? inc.toString() : '未记录'}${!pureReturn ? ` 换出数量（不含赠品）：${giftKnown ? out.toString() : '未记录'}` : ''}`;
  return {
    kind: 'sales', status: h.status, number: h.number, businessDate: h.businessDate, slotCount, rows, totalQuantity: totalQty.toString(),
    note: cleanInline(h.note?.trim() ?? ''), responsibleName: cleanInline(data.referenceNames.salespersonName?.trim() || '—'),
    sales: { warehouseName: cleanInline(data.referenceNames.warehouseName ?? '未记录'), customerName: cleanInline(data.referenceNames.customerName ?? '未记录'), orderDiscountText: formatMinorMoney(h.orderDiscount), grossAmountText: formatMinorMoney(h.grossAmount), netDueText: formatMinorMoney(h.netDue), nonGiftQtySummary, settlements: settlements.map(r => { const ref = settleNames.get(r.id); return { methodName: cleanInline(ref?.methodNameSnapshot ?? '未记录'), accountName: cleanInline(ref?.accountNameSnapshot ?? '未记录'), amountText: formatMinorMoney(r.direction === 'REFUND' ? (-BigInt(r.amount)).toString() : r.amount) }; }) },
  };
}
export function buildTransferSlipPrint(data: TransferDetailDto): SlipPrintDocument {
  const { header: h, lines } = data.document, matrices = transferMatrix(data), fitLabelOf = buildFitLabels(matrices.flatMap(s => s.rows.map(r => r.current.fitName))), rows: SlipMatrixRow[] = [];
  const unifiedMembers = [...new Map(matrices.flatMap(s => s.group.members.map(m => [m.sizeId, m] as const))).values()].sort((a, b) => Number(classifySize(a.name) === 'other') - Number(classifySize(b.name) === 'other'));
  const names = unifiedMembers.map(m => m.name), slotCount = FIXED_SIZE_SLOTS, { headerOf, notesFor } = makeSizeHeaderCompactor(names);
  const sharedBand = unifiedMembers.length <= slotCount && new Set(names).size === unifiedMembers.length ? buildSizeBand(names, slotCount, headerOf) : null;
  for (const { group, rows: mRows } of matrices) {
    const cols = sharedBand ? unifiedMembers : group.members;
    for (let start = 0; start < cols.length; start += slotCount) {
      const slice = cols.slice(start, start + slotCount), rawLabels = slice.map(m => m.name), band = sharedBand ?? buildSizeBand(rawLabels, slotCount, headerOf);
      for (const r of mRows) {
        const counts = slice.map(m => r.quantities.get(r.skus.get(m.sizeId)?.skuId ?? '') ?? 0n);
        rows.push({ groupKey: sharedBand ? 'all' : `${group.sizeGroupId}:${start}`, groupLabel: cleanInline(group.name), sizes: band.sizes, productName: cleanInline(r.current.productName), productCode: cleanInline(r.current.productCode), colorLabel: `${cleanInline(r.current.colorName)}/${cleanInline(fitLabelOf(r.current.fitName))}${notesFor(rawLabels, counts.map(Boolean))}`, quantities: band.quantities(counts.map(q => q ? q.toString() : '')), rowQuantity: counts.reduce((s, q) => s + q, 0n).toString(), unitPrice: null, rowAmount: null, rowAmountMinor: null });
      }
    }
  }
  const totalQuantity = lines.reduce((s, l) => s + BigInt(l.quantity), 0n).toString();
  let summaryText: string | null = null;
  if (data.stockBasis !== 'CUTOFF_HISTORY') {
    const styleCount = new Set(matrices.flatMap(s => s.rows.map(r => r.current.productId))).size, cat = data.categorySummary;
    const catText = cat && cat.basis === 'CURRENT' && cat.metric === 'PRODUCT_COUNT' && !cat.hasMore && cat.items.length ? ' · ' + cat.items.map(i => `${i.categoryName ?? '待确认分类'} ${i.value}款`).join(' · ') : '';
    summaryText = `共 ${styleCount} 款${catText}`;
  }
  return { kind: 'transfer', status: h.status, number: h.number, businessDate: h.businessDate, slotCount, rows, totalQuantity, note: cleanInline(h.note?.trim() ?? ''), responsibleName: cleanInline(data.references.responsibleName?.trim() || '—'), transfer: { fromWarehouseName: cleanInline(data.references.fromWarehouseName), toWarehouseName: cleanInline(data.references.toWarehouseName), summaryText: summaryText ? cleanInline(summaryText) : null } };
}
const charHalf = (ch: string) => ch.charCodeAt(0) > 127 || /[MWmw@#%&]/.test(ch) ? 4 : /[A-Z]/.test(ch) ? 3 : 2;
const displayUnits = (t: string) => { let h = 0; for (const c of t) h += charHalf(c); return Math.ceil(h / 2); };
function splitTextByUnits(text: string, maxUnits: number): readonly string[] {
  if (!text) return [''];
  const out: string[] = [], limit = maxUnits * 2; let buf = '', used = 0;
  for (const ch of text) { const w = charHalf(ch); if (buf && used + w > limit) { out.push(buf); buf = ch; used = w; } else { buf += ch; used += w; } }
  if (buf) out.push(buf); return out;
}
function formatSizeHeader(label: string): string {
  const cap = 6, slash = label.indexOf('/') + 1;
  if (displayUnits(label) <= cap) return label;
  if (slash > 0 && slash < label.length && displayUnits(label.slice(0, slash)) <= cap && displayUnits(label.slice(slash)) <= cap) return `${label.slice(0, slash)}\n${label.slice(slash)}`;
  return splitTextByUnits(label, cap).join('\n');
}
const cellCap = (mm: number) => Math.max(4, Math.floor((mm - 0.45) / 1.55));
const estRowLines = (r: SlipMatrixRow, caps: readonly number[]) => { const c = ['', r.productName, r.productCode, r.colorLabel, ...r.quantities, r.rowQuantity, r.unitPrice ?? '', r.rowAmount ?? '']; return Math.max(...caps.map((cap, i) => splitTextByUnits(c[i] ?? '', cap).length)); };
const settleCaps = [0.24, 0.40, 0.26].map(r => cellCap(SLIP_PRINTABLE_WIDTH_MM * 0.58 * r));
const estSettleLines = (i: SlipPageSettlementItem) => Math.max(...[i.methodName, i.accountName, i.amountText].map((v, idx) => splitTextByUnits(v, settleCaps[idx]!).length));

export function paginateSlipDocument(slip: SlipPrintDocument, config: SlipPrintConfig): readonly SlipRenderedPage[] {
  const cfg = clampSlipConfig(config), baseMax = slip.kind === 'transfer' ? cfg.transferRowsPerPage : cfg.salesRowsPerPage, showPrice = slip.kind === 'sales' && !cfg.hideSalesPrice;
  const maxLines = slip.status === 'VOID' ? Math.max(4, baseMax - 2) : baseMax, allSettles: SlipPageSettlementItem[] = [];
  if (showPrice && slip.sales) slip.sales.settlements.forEach((item, idx) => {
    const mp = splitTextByUnits(cleanInline(item.methodName), settleCaps[0]! * 8), ap = splitTextByUnits(cleanInline(item.accountName), settleCaps[1]! * 8);
    for (let k = 0; k < Math.max(mp.length, ap.length); k++) allSettles.push({ seq: k === 0 ? String(idx + 1) : '续', methodName: mp[k] ?? '', accountName: ap[k] ?? '', amountText: k === 0 ? cleanInline(item.amountText) : '' });
  });
  const pages: { isGoodsPage: boolean; isLastGoodsPage: boolean; headerSizes: readonly string[]; entries: SlipPageEntry[]; qty: bigint; amountMinor: bigint; visualUsed: number; settlements: SlipPageSettlementItem[] }[] = [];
  if (!slip.rows.length) pages.push({ isGoodsPage: true, isLastGoodsPage: true, headerSizes: Array.from({ length: slip.slotCount }, (_, s) => s === slip.slotCount - 1 ? '无尺码' : ''), entries: [], qty: 0n, amountMinor: 0n, visualUsed: 1, settlements: [] });
  else {
    let cur: typeof pages[number] | null = null, curKey = '';
    const emptyQ = Array.from({ length: slip.slotCount }, () => ''), budget = Math.max(7, Math.min(18, maxLines)), caps = slipColumnWidths(showPrice).map(cellCap);
    for (let i = 0; i < slip.rows.length; i++) {
      const br = slip.rows[i]!, np = splitTextByUnits(cleanInline(br.productName), budget * caps[1]!), cp = splitTextByUnits(cleanInline(br.productCode), budget * caps[2]!), colp = splitTextByUnits(cleanInline(br.colorLabel), budget * caps[3]!), headerSizes = br.sizes.map(formatSizeHeader);
      for (let k = 0; k < Math.max(np.length, cp.length, colp.length); k++) {
        const row: SlipMatrixRow = k === 0 ? { ...br, productName: np[0] ?? '', productCode: cp[0] ?? '', colorLabel: colp[0] ?? '' } : { ...br, productName: np[k] ?? '', productCode: cp[k] ?? '', colorLabel: colp[k] ?? '', quantities: emptyQ, rowQuantity: '', unitPrice: null, rowAmount: null, rowAmountMinor: null };
        const rl = estRowLines(row, caps), sw = k === 0 && cur !== null && row.groupKey !== curKey, gl = sw ? 2 : 0;
        if (!cur || cur.entries.length > 0 && cur.visualUsed + gl + rl > maxLines) { cur = { isGoodsPage: true, isLastGoodsPage: false, headerSizes, entries: [], qty: 0n, amountMinor: 0n, visualUsed: 0, settlements: [] }; pages.push(cur); curKey = row.groupKey; }
        else if (sw) { cur.entries.push({ kind: 'group', label: row.groupLabel, sizes: headerSizes }); curKey = row.groupKey; cur.visualUsed += gl; }
        cur.entries.push({ kind: 'row', seq: k === 0 ? String(i + 1) : '续', row });
        if (k === 0) { cur.qty += BigInt(row.rowQuantity); if (row.rowAmountMinor !== null) cur.amountMinor += row.rowAmountMinor; }
        cur.visualUsed += rl;
      }
    }
    if (pages.length) pages[pages.length - 1]!.isLastGoodsPage = true;
  }
  if (allSettles.length) {
    const last = pages[pages.length - 1]!, inlineBudget = Math.min(2, Math.max(0, Math.floor((15 - last.visualUsed) / 1.5)));
    let used = 0, off = 0;
    while (off < allSettles.length && last.settlements.length < 2) { const it = allSettles[off]!, l = estSettleLines(it); if (used + l > inlineBudget) break; last.settlements.push(it); used += l; off++; }
    while (off < allSettles.length) {
      const bucket: SlipPageSettlementItem[] = []; let cu = 0;
      while (off < allSettles.length) { const it = allSettles[off]!, l = estSettleLines(it); if (bucket.length && (bucket.length >= 6 || cu + l > 8)) break; bucket.push(it); cu += l; off++; }
      pages.push({ isGoodsPage: false, isLastGoodsPage: false, headerSizes: [], entries: [], qty: 0n, amountMinor: 0n, visualUsed: 0, settlements: bucket });
    }
  }
  return pages.map((p, idx) => ({ pageIndex: idx, totalPages: pages.length, isLastPage: idx === pages.length - 1, isGoodsPage: p.isGoodsPage, isLastGoodsPage: p.isLastGoodsPage, headerSizes: p.headerSizes, entries: p.entries, pageQuantity: p.qty.toString(), pageAmountText: slip.kind === 'sales' ? formatMinorMoney(p.amountMinor.toString()) : null, settlements: p.settlements }));
}
export function formatSlipSubtotalLabel(slip: SlipPrintDocument, page: SlipRenderedPage, showPrice: boolean): string {
  const ng = slip.kind === 'sales' && slip.sales ? slip.sales.nonGiftQtySummary : '';
  if (page.totalPages > 1) return !page.isLastGoodsPage ? '本页小计' : slip.kind === 'sales' ? `本页小计（整单总计 ${slip.totalQuantity} 件，${ng}${showPrice && slip.sales ? ` / ¥${slip.sales.grossAmountText}` : ''}）` : `本页小计（整单总计 ${slip.totalQuantity} 件）`;
  return slip.kind === 'sales' ? `合 计（${ng}）` : '合 计';
}
export const slipVoidNotice = (slip: SlipPrintDocument) => slip.status !== 'VOID' ? null : slip.kind === 'sales' ? '【已作废】本单已作废，不计入有效销售' : '【已作废】本单已作废，不计入有效调拨';
export const resolveSlipTitle = (slip: SlipPrintDocument, config: SlipPrintConfig) => slip.kind === 'sales' ? (config.salesTitle.trim() || DEFAULT_SLIP_PRINT_CONFIG.salesTitle) : (config.transferTitle.trim() || DEFAULT_SLIP_PRINT_CONFIG.transferTitle);
const escapeHtml = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
export function createDocumentPrintHtml(document: DocumentOutput, configInput?: Partial<SlipPrintConfig>): string {
  const config = clampSlipConfig(configInput), slip = document.slipPrint;
  if (!slip) {
    const cell = (v: string | null) => escapeHtml(v ?? '未记录');
    return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>${escapeHtml(document.number)} · ${escapeHtml(document.title)}</title><style>@page{size:241mm 140mm;margin:0}*{box-sizing:border-box}body{margin:0;background:#fff;color:#000;font-family:"Songti SC","SimSun",serif;font-size:8.5pt}.paper{padding:11.5mm 44mm 5.5mm 17mm}table{width:100%;border-collapse:collapse}th,td{border:.25mm solid #000;padding:.5mm .8mm;text-align:left;vertical-align:middle}</style></head><body><main class="paper"><h1>${escapeHtml(document.title)}</h1><div>${document.metadata.filter(([k]) => !/^(?:制单人|审核人|打印人|签收人)$/.test(k)).map(([k, v]) => `<span>${escapeHtml(k)}：${cell(v)} </span>`).join('')}</div>${document.sections.map(s => `<table><thead><tr>${s.columns.map(c => `<th>${escapeHtml(c)}</th>`).join('')}</tr></thead><tbody>${s.rows.map(r => `<tr>${r.map(v => `<td>${cell(v)}</td>`).join('')}</tr>`).join('')}</tbody></table>`).join('')}</main></body></html>`;
  }
  const pages = paginateSlipDocument(slip, config), title = resolveSlipTitle(slip, config), voidBanner = slipVoidNotice(slip), showPrice = slip.kind === 'sales' && !config.hideSalesPrice;
  const totalCols = 4 + slip.slotCount + 1 + (showPrice ? 2 : 0), colgroup = `<colgroup>${slipColumnWidths(showPrice).map(w => `<col style="width:${w}mm">`).join('')}</colgroup>`;
  const tx = `${config.offsetXMm.toFixed(1)}mm`, ty = `${config.offsetYMm.toFixed(1)}mm`, metaHtml = `<div class="meta">${slipMetadata(slip).map(([l, v]) => `<div><strong>${l}：</strong>${escapeHtml(v)}</div>`).join('')}</div>`;
  const pagesHtml = pages.map(page => {
    const bodyFont = slipBodyFontPt(slip, page);
    let goodsTableHtml = '';
    if (page.isGoodsPage) {
      let bodyRows = !page.entries.length ? `<tr><td colspan="${totalCols}" class="center">没有已记录明细</td></tr>`
        : page.entries.map(e => e.kind === 'group'
          ? `<tr class="sub-head"><td colspan="4" class="left">尺码组切换：${escapeHtml(e.label)}</td>${e.sizes.map(s => `<td class="center size-head">${escapeHtml(s)}</td>`).join('')}<td class="center">小计</td>${showPrice ? '<td class="center">单价</td><td class="center">金额</td>' : ''}</tr>`
          : `<tr><td class="center num-cell">${e.seq}</td><td class="center num-cell">${escapeHtml(e.row.productName)}</td><td class="center num-cell">${escapeHtml(e.row.productCode)}</td><td class="center num-cell">${escapeHtml(e.row.colorLabel)}</td>${e.row.quantities.map(q => `<td class="center num-cell">${escapeHtml(q)}</td>`).join('')}<td class="center bold num-cell">${escapeHtml(e.row.rowQuantity)}</td>${showPrice ? `<td class="center num-cell">${escapeHtml(e.row.unitPrice ?? '')}</td><td class="center num-cell">${escapeHtml(e.row.rowAmount ?? '')}</td>` : ''}</tr>`).join('');
      bodyRows += `<tr class="bold"><td colspan="${4 + slip.slotCount}" class="right num-cell">${escapeHtml(formatSlipSubtotalLabel(slip, page, showPrice))}</td><td class="center num-cell">${escapeHtml(page.pageQuantity)}</td>${showPrice ? `<td></td><td class="center num-cell">${escapeHtml(page.pageAmountText ?? '')}</td>` : ''}</tr>`;
      goodsTableHtml = `<table class="main">${colgroup}<thead><tr><th>序</th><th>存货名称</th><th>款号</th><th>颜色/版型</th>${page.headerSizes.map(s => `<th class="size-head">${escapeHtml(s)}</th>`).join('')}<th>数量</th>${showPrice ? '<th>单价</th><th>金额</th>' : ''}</tr></thead><tbody>${bodyRows}</tbody></table>`;
    }
    let extraHtml = '';
    if (showPrice && slip.sales && (page.settlements.length || page.isLastPage)) {
      const settleTable = page.settlements.length ? `<table class="settle${page.isGoodsPage ? '' : ' settle-full'}"><thead><tr><th style="width:10%">序号</th><th style="width:24%">结算方式</th><th>账号名称</th><th style="width:26%">收款金额</th></tr></thead><tbody>${page.settlements.map(s => `<tr><td class="center num-cell">${s.seq}</td><td class="center num-cell">${escapeHtml(s.methodName)}</td><td class="center num-cell">${escapeHtml(s.accountName)}</td><td class="center num-cell">${escapeHtml(s.amountText)}</td></tr>`).join('')}</tbody></table>` : '<div></div>';
      const amountBox = page.isLastPage ? `<div class="amount-box"><div>整单商品金额：<strong>${escapeHtml(slip.sales.grossAmountText)}</strong></div><div>抹零优惠：<strong>${escapeHtml(slip.sales.orderDiscountText)}</strong>　应结金额：<strong>${escapeHtml(slip.sales.netDueText)}</strong></div></div>` : '';
      extraHtml = `${page.isGoodsPage ? '' : '<div class="settle-cont-title">收退款明细（续页）</div>'}<div class="sales-extra">${settleTable}${amountBox}</div>`;
    } else if (page.isLastPage && slip.kind === 'transfer' && slip.transfer) extraHtml = `<div class="transfer-extra"><span>${slip.transfer.summaryText ? `<strong>商品汇总：</strong>${escapeHtml(slip.transfer.summaryText)}` : ''}</span><span><strong>整单调拨总数：</strong>${escapeHtml(slip.totalQuantity)} 件</span></div>`;
    const addressHtml = slip.kind === 'sales' && config.showAddress && config.addressText.trim() ? `<div class="address ellipsis">${escapeHtml(config.addressText.trim())}</div>` : '';
    const voidHtml = voidBanner ? `<div class="void-banner">${escapeHtml(voidBanner)}</div>` : '';
    return `<article class="sheet"><div class="inner" style="transform:translate(${tx},${ty});--body-font:${bodyFont}pt;--row-h:${bodyFont <= 8.5 ? 4.0 : 4.5}mm;--size-font:${showPrice ? 7.5 : 8}pt"><div class="head-bar"><h1>${escapeHtml(title)}</h1><span class="pager">第 ${page.pageIndex + 1} / ${page.totalPages} 页</span></div>${voidHtml}${metaHtml}<div class="body">${goodsTableHtml}${extraHtml}</div>${addressHtml}</div></article>`;
  }).join('');
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>${escapeHtml(slip.number)} · ${escapeHtml(title)}</title><style>@page{size:241mm 140mm;margin:0}*{box-sizing:border-box}html,body{margin:0;padding:0;background:#fff;color:#000;font-family:"Songti SC","SimSun","STSong",serif}.sheet{position:relative;width:241mm;height:140mm;overflow:hidden;page-break-after:always;break-after:page}.sheet:last-child{page-break-after:auto;break-after:auto}.inner{position:absolute;left:17mm;width:180mm;top:0;bottom:0;padding:11.5mm 0 5.5mm;display:flex;flex-direction:column}.head-bar{position:relative;margin-bottom:.4mm}h1{margin:0;padding:0 16mm;font-size:14pt;font-weight:700;text-align:center;letter-spacing:.6mm;line-height:1.2;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.pager{position:absolute;right:0;top:.3mm;font-size:8.5pt}.meta{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:.2mm 2.5mm;font-size:9pt;line-height:1.2;margin-bottom:.6mm}.meta>div{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.body{flex:1;min-height:0}table{width:100%;border-collapse:collapse;table-layout:fixed;font-size:var(--body-font);line-height:1.12}th,td{border:.2mm solid #000;padding:.12mm .3mm;height:var(--row-h);vertical-align:middle;white-space:normal;overflow-wrap:anywhere}td.num-cell{word-break:break-all}.main th,.sub-head td{height:6.6mm}th{text-align:center;font-weight:700}th.size-head,.sub-head td.size-head{white-space:pre-line;padding:.1mm .2mm;font-size:var(--size-font)}.sub-head td{font-weight:700}.center{text-align:center;font-variant-numeric:tabular-nums}.right{text-align:right;font-variant-numeric:tabular-nums}.left{text-align:left}.bold{font-weight:700}.ellipsis{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.sales-extra{display:flex;align-items:flex-end;justify-content:space-between;gap:3mm;margin-top:.8mm}.settle{width:58%}.settle-full{width:58%}.settle-cont-title{font-size:7pt;font-weight:700;margin-bottom:.4mm}.void-banner{text-align:center;font-size:8.5pt;font-weight:700;border:.28mm solid #000;padding:.2mm 1.5mm;margin-bottom:.5mm}.amount-box{font-size:8.5pt;text-align:right;line-height:1.3;max-width:40%;white-space:normal;overflow-wrap:anywhere}.transfer-extra{display:flex;justify-content:space-between;gap:3mm;margin-top:.5mm;font-size:8.5pt}.transfer-extra>span:first-child{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.transfer-extra>span:last-child{flex-shrink:0}.address{margin-top:auto;padding-top:.5mm;font-size:8.5pt;line-height:1.2}</style></head><body>${pagesHtml}</body></html>`;
}
