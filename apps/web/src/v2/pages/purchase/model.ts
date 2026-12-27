import type { CurrentFormSku } from '../../../../../../packages/application/src/current-form-ports.ts';
import type { DictionarySizeGroup } from '../../../../../../packages/application/src/dictionary-read-ports.ts';
import { defaultDocumentFit, standardDocumentFitSkus } from '../../../current-form/document-fit-default.ts';
import { formatPurchaseDecimal, parsePriceToMinor, type PurchaseBusinessType, type PurchaseDetailDto, type PurchaseSaveLineInput } from '../../../purchases/contracts.ts';
import { parsePurchaseSubRouteHash } from '../../app/route-specs.ts';
import type { UiSizeMatrixRowError } from '../../ui/index.ts';
export { parsePurchaseSubRouteHash };
import { formatPlainTableAmount } from '../../ui/size-matrix-math.ts';
const MAX_REVERSIBLE_QTY = 9_223_372_036_854_775_807n;
export const MAX_ABS_MINOR = 9_999_999_999_999_999_99n;
const MAX_PURCHASE_LINES = 200;
export const DEFAULT_PURCHASE_EMPTY_SIZES = ['160/XS', '165/S', '170/M', '175/L', '180/XL', '185/2XL', '190/3XL', '195/4XL', '200/5XL', '205/6XL', '无尺码'].map(name => ({ id: name, name }));
interface PurchaseMatrixCell { readonly skuId?: string; readonly lineId?: string; readonly quantity: string }
export interface PurchaseRowState {
  readonly key: string; readonly productId: string; readonly productCode: string; readonly productName: string;
  readonly sizeGroupId: string; readonly colorId: string; readonly colorName: string; readonly fitId: string; readonly fitName: string;
  readonly unitPrice: string; readonly cells: Readonly<Record<string, PurchaseMatrixCell>>; readonly skuBySize: Readonly<Record<string, string>>;
  readonly skus?: readonly CurrentFormSku[]; readonly skuPhase?: 'loading' | 'ready' | 'error';
  readonly defaultSupplier?: { readonly id: string; readonly name: string } | null;
  readonly ungrouped?: boolean; readonly sourceIsSnapshot?: boolean;
  readonly allowEmptyOnSave?: boolean; readonly pendingOverwritePrice?: boolean;
}
export interface PurchaseFieldErrors { businessDate?: string; supplier?: string; warehouse?: string; responsible?: string }
let rowSeq = 1;
export function freshPurchaseRowKey(): string { return `pu-row-${rowSeq++}`; }
export function normalizePurchaseCellInput(raw: string, businessType: PurchaseBusinessType): string {
  const t = raw.trim();
  if (t === '' || t === '0' || t === '-0' || t === '+0') return '';
  if (t === '-') return '-';
  if (/^\+[1-9]\d{0,18}$/.test(t)) return businessType === 'RETURN' ? `-${t.slice(1)}` : t.slice(1);
  if (/^0+[1-9]\d{0,18}$/.test(t)) { const d = t.replace(/^0+/, ''); return businessType === 'RETURN' ? `-${d}` : d; }
  if (/^-0+[1-9]\d{0,18}$/.test(t)) return `-${t.slice(1).replace(/^0+/, '')}`;
  if (businessType === 'RETURN' && /^[1-9]\d{0,18}$/.test(t)) return `-${t}`;
  return raw;
}
export function parsePurchaseQty(raw: string, businessType: PurchaseBusinessType): bigint | null {
  const s = raw.trim();
  if (s === '' || s === '0' || s === '-0') return 0n;
  if (!/^-?[1-9]\d{0,18}$/.test(s)) return null;
  const n = BigInt(s);
  if (n < -MAX_REVERSIBLE_QTY || n > MAX_REVERSIBLE_QTY) return null;
  return businessType === 'RETURN' ? (n > 0n ? -n : n) : n;
}
export function countRowsSignCells(rows: readonly PurchaseRowState[]): { readonly positiveCount: number; readonly negativeCount: number } {
  let positiveCount = 0, negativeCount = 0;
  for (const row of rows) {
    for (const cell of Object.values(row.cells)) {
      const t = cell.quantity.trim();
      if (/^[1-9]\d{0,18}$/.test(t)) positiveCount += 1;
      else if (/^-[1-9]\d{0,18}$/.test(t)) negativeCount += 1;
    }
  }
  return { positiveCount, negativeCount };
}
export function convertRowsForBusinessType(rows: readonly PurchaseRowState[], nextType: PurchaseBusinessType): { readonly rows: readonly PurchaseRowState[]; readonly flippedCount: number } {
  let flippedCount = 0;
  const nextRows = rows.map(row => {
    let changed = false;
    const nextCells: Record<string, PurchaseMatrixCell> = {};
    for (const [sid, cell] of Object.entries(row.cells)) {
      const t = cell.quantity.trim();
      if (nextType === 'RETURN' && /^[1-9]\d{0,18}$/.test(t)) { flippedCount += 1; changed = true; nextCells[sid] = { ...cell, quantity: `-${t}` }; }
      else if (nextType === 'PURCHASE' && /^-[1-9]\d{0,18}$/.test(t)) { flippedCount += 1; changed = true; nextCells[sid] = { ...cell, quantity: t.slice(1) }; }
      else nextCells[sid] = cell;
    }
    return changed ? { ...row, cells: nextCells } : row;
  });
  return { rows: nextRows, flippedCount };
}
function autoFitForColor(skus: readonly CurrentFormSku[], colorId: string): string {
  if (!colorId) return '';
  const colorFits = [...new Map(skus.filter(s => s.colorId === colorId).map(s => [s.fitId, s.fitName])).entries()];
  if (colorFits.length === 1) return colorFits[0]![0];
  return defaultDocumentFit(standardDocumentFitSkus(skus), colorId)?.id ?? '';
}
function rowDirectionSign(row: PurchaseRowState, businessType: PurchaseBusinessType): 'IN' | 'OUT' | 'EMPTY' | 'MIXED' {
  if (businessType === 'RETURN') return 'OUT';
  let pos = false, neg = false;
  for (const cell of Object.values(row.cells)) {
    const q = parsePurchaseQty(cell.quantity, businessType);
    if (q !== null && q > 0n) pos = true;
    if (q !== null && q < 0n) neg = true;
  }
  return pos && neg ? 'MIXED' : pos ? 'IN' : neg ? 'OUT' : 'EMPTY';
}
function parsePurchaseUnitPriceInput(raw: string, allowNegative: boolean): bigint | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('-')) {
    if (!allowNegative) return null;
    const unsigned = trimmed.slice(1);
    return unsigned ? parsePriceToMinor(unsigned) : null;
  }
  return parsePriceToMinor(trimmed);
}
export function parsePurchaseRowUnitPriceToMinor(
  row: PurchaseRowState,
  businessType: PurchaseBusinessType,
): bigint | null {
  return parsePurchaseUnitPriceInput(row.unitPrice, rowDirectionSign(row, businessType) === 'OUT');
}
export function hasNegativePurchaseUnitPriceMismatch(
  row: PurchaseRowState,
  businessType: PurchaseBusinessType,
): boolean {
  return row.unitPrice.trim().startsWith('-') && rowDirectionSign(row, businessType) !== 'OUT';
}
function normalizedPriceKey(unitPrice: string, allowNegative = false): string {
  const minor = parsePurchaseUnitPriceInput(unitPrice, allowNegative);
  return minor !== null ? formatPurchaseDecimal(minor.toString()) : unitPrice.trim();
}
export function resolveRowSkuId(row: PurchaseRowState, sizeId: string, loadedSkus?: readonly CurrentFormSku[]): string | undefined {
  const direct = row.cells[sizeId]?.skuId ?? row.skuBySize[sizeId];
  if (direct) return direct;
  if (!row.colorId || !row.fitId) return undefined;
  const pool = loadedSkus?.length ? loadedSkus : row.skus;
  return pool?.find(s => s.colorId === row.colorId && s.fitId === row.fitId && s.sizeId === sizeId)?.id;
}
export function buildInitialPurchaseRows(detail: PurchaseDetailDto): PurchaseRowState[] {
  const skuMap = new Map<string, PurchaseDetailDto['catalog']['skus'][number]>(detail.catalog.skus.map(s => [s.skuId, s]));
  const activeGroupSizes = new Map<string, Set<string>>(detail.catalog.sizeGroups.map(g => [g.sizeGroupId, new Set<string>(g.members.map(m => m.sizeId))]));
  const rows: PurchaseRowState[] = [];
  const rowSign = new Map<string, 'IN' | 'OUT'>();
  for (const ln of detail.document.lines) {
    const cat = skuMap.get(ln.skuId);
    const priceDec = formatPurchaseDecimal(ln.unitPrice);
    const sign: 'IN' | 'OUT' = BigInt(ln.quantity) < 0n ? 'OUT' : 'IN';
    if (!cat) {
      const sizeKey = `sku:${ln.skuId}`, key = freshPurchaseRowKey();
      rows.push({
        key, productId: `snapshot:${ln.snapshot.productCode ?? ln.skuId}`, productCode: ln.snapshot.productCode ?? '未记录', productName: ln.snapshot.productName ?? '未记录',
        sizeGroupId: 'other', colorId: `snapshot:${ln.snapshot.colorName ?? ''}`, colorName: ln.snapshot.colorName ?? '未记录',
        fitId: `snapshot:${ln.snapshot.fitName ?? ''}`, fitName: ln.snapshot.fitName ?? '未记录', unitPrice: priceDec,
        cells: { [sizeKey]: { skuId: ln.skuId, lineId: ln.id, quantity: ln.quantity } }, skuBySize: { [sizeKey]: ln.skuId }, sourceIsSnapshot: true, allowEmptyOnSave: true,
      });
      rowSign.set(key, sign); continue;
    }
    let row = rows.find(r => !r.sourceIsSnapshot && r.productId === cat.productId && r.colorId === cat.colorId && r.fitId === cat.fitId && r.unitPrice === priceDec && rowSign.get(r.key) === sign && !Object.hasOwn(r.cells, cat.sizeId));
    if (!row) {
      const skuBySize: Record<string, string> = {};
      const activeSizes = activeGroupSizes.get(cat.sizeGroupId);
      for (const s of detail.catalog.skus) if (s.productId === cat.productId && s.colorId === cat.colorId && s.fitId === cat.fitId && (!activeSizes || activeSizes.has(s.sizeId))) skuBySize[s.sizeId] = s.skuId;
      const key = freshPurchaseRowKey();
      row = {
        key, productId: cat.productId, productCode: ln.snapshot.productCode ?? cat.productCode, productName: ln.snapshot.productName ?? cat.productName,
        sizeGroupId: cat.sizeGroupId, colorId: cat.colorId, colorName: ln.snapshot.colorName ?? cat.colorName,
        fitId: cat.fitId, fitName: ln.snapshot.fitName ?? cat.fitName, unitPrice: priceDec, cells: {}, skuBySize, allowEmptyOnSave: true,
      };
      rowSign.set(key, sign); rows.push(row);
    }
    rows[rows.indexOf(row)] = { ...row, cells: { ...row.cells, [cat.sizeId]: { skuId: ln.skuId, lineId: ln.id, quantity: ln.quantity } } };
  }
  return rows;
}
interface PurchaseRowStat { readonly qty: bigint; readonly amount: bigint; readonly priceValid: boolean; readonly qtyValid: boolean; readonly hasAnyQty: boolean; readonly overflow: boolean }
interface PurchaseSummaryStats { readonly styles: number; readonly inQty: bigint; readonly retQty: bigint; readonly netQty: bigint; readonly netAmount: bigint; readonly hasInvalid: boolean; readonly rowStats: ReadonlyMap<string, PurchaseRowStat> }
export function computePurchaseSummary(rows: readonly PurchaseRowState[], businessType: PurchaseBusinessType): PurchaseSummaryStats {
  let inQty = 0n, retQty = 0n, netAmount = 0n, hasInvalid = false;
  const products = new Set<string>();
  const rowStats = new Map<string, PurchaseRowStat>();
  for (const r of rows) {
    const priceMinor = parsePurchaseRowUnitPriceToMinor(r, businessType);
    let rowQty = 0n, qtyValid = true, hasAnyQty = false, overflow = false;
    for (const cell of Object.values(r.cells)) {
      const t = cell.quantity.trim();
      if (t === '' || t === '0' || t === '-0') continue;
      hasAnyQty = true;
      const q = parsePurchaseQty(t, businessType);
      if (q === null) { qtyValid = false; hasInvalid = true; continue; }
      if (q !== 0n) {
        const nextRowQty = rowQty + q;
        if (nextRowQty > MAX_REVERSIBLE_QTY || nextRowQty < -MAX_REVERSIBLE_QTY) { overflow = true; hasInvalid = true; } else rowQty = nextRowQty;
        if (q > 0n) inQty += q; else retQty -= q;
        products.add(r.productId);
      }
    }
    const priceValid = hasAnyQty ? priceMinor !== null : (r.unitPrice.trim() === '' || priceMinor !== null);
    if (!priceValid) hasInvalid = true;
    let amt = 0n;
    if (priceMinor !== null && !overflow) {
      amt = rowQty * priceMinor;
      if (amt > MAX_ABS_MINOR || amt < -MAX_ABS_MINOR) { overflow = true; hasInvalid = true; } else netAmount += amt;
    }
    rowStats.set(r.key, { qty: rowQty, amount: amt, priceValid, qtyValid, hasAnyQty, overflow });
  }
  return { styles: products.size, inQty, retQty, netQty: inQty - retQty, netAmount, hasInvalid, rowStats };
}
function findMergeConflictRow(
  rows: readonly PurchaseRowState[], sourceRowKey: string,
  target: { readonly productId: string; readonly colorId: string; readonly fitId: string; readonly unitPrice: string; readonly sign: 'IN' | 'OUT' | 'EMPTY' | 'MIXED' },
  businessType: PurchaseBusinessType,
): PurchaseRowState | null {
  if (!target.colorId || !target.fitId) return null;
  const targetPrice = normalizedPriceKey(target.unitPrice, target.sign === 'OUT' || businessType === 'RETURN');
  for (const r of rows) {
    if (r.key === sourceRowKey || r.sourceIsSnapshot) continue;
    if (r.productId !== target.productId || r.colorId !== target.colorId || r.fitId !== target.fitId) continue;
    const sign = rowDirectionSign(r, businessType);
    if (normalizedPriceKey(r.unitPrice, sign === 'OUT' || businessType === 'RETURN') !== targetPrice) continue;
    if (target.sign === 'MIXED' || sign === 'MIXED') continue;
    if (target.sign === 'EMPTY' || sign === 'EMPTY' || target.sign === sign) return r;
  }
  return null;
}
export function restorePurchaseRow(rows: readonly PurchaseRowState[], row: PurchaseRowState, index: number, businessType: PurchaseBusinessType) {
  const conflict = { ok: false as const, message: '已有相同规格，单价、数量方向或规格信息不一致，无法安全撤回。' };
  if (rows.some(item => item.key === row.key)) return conflict;
  const candidates = rows.filter(item => row.colorId && row.fitId && item.productId === row.productId &&
    item.colorId === row.colorId && item.fitId === row.fitId);
  const next = [...rows];
  next.splice(index, 0, row);
  if (!candidates.length) return { ok: true as const, rows: next };
  const target = findMergeConflictRow(candidates, row.key, { ...row, sign: rowDirectionSign(row, businessType) }, businessType);
  if (!target || row.sourceIsSnapshot || row.sizeGroupId !== target.sizeGroupId || row.skuPhase === 'loading' || target.skuPhase === 'loading') return conflict;
  const skuBySize = { ...target.skuBySize };
  for (const sid of Object.keys(row.cells)) {
    const cell = row.cells[sid]!, existing = target.cells[sid];
    const skuId = resolveRowSkuId(row, sid), existingId = resolveRowSkuId(target, sid);
    if (skuId && existingId && skuId !== existingId) return conflict;
    if (cell.lineId && existing?.lineId && cell.lineId !== existing.lineId) return conflict;
    if (candidates.some(other => other !== target && parsePurchaseQty(other.cells[sid]?.quantity ?? '', businessType) !== 0n)) return conflict;
    if (skuId) skuBySize[sid] = skuId;
  }
  return mergeRowIntoTarget(next.map(item => item === target ? { ...item, skuBySize } : item), row.key, target.key, businessType);
}
export function mergeRowIntoTarget(
  rows: readonly PurchaseRowState[], sourceRowKey: string, targetRowKey: string, businessType: PurchaseBusinessType, skus?: readonly CurrentFormSku[],
): { readonly ok: true; readonly rows: readonly PurchaseRowState[] } | { readonly ok: false; readonly message: string } {
  const source = rows.find(r => r.key === sourceRowKey), target = rows.find(r => r.key === targetRowKey);
  if (!source || !target) return { ok: false, message: '原明细行已变更，请重试。' };
  const targetSkuBySize: Record<string, string> = { ...target.skuBySize };
  if (skus?.length && target.colorId && target.fitId) {
    for (const s of skus) if (s.colorId === target.colorId && s.fitId === target.fitId) targetSkuBySize[s.sizeId] = s.id;
  }
  const mergedCells: Record<string, PurchaseMatrixCell> = { ...target.cells };
  for (const [sid, srcCell] of Object.entries(source.cells)) {
    const srcQ = parsePurchaseQty(srcCell.quantity, businessType);
    if (srcQ === null) return { ok: false, message: '原行存在无效数量，请修正后再合并。' };
    if (srcQ === 0n) continue;
    const existing = mergedCells[sid];
    const dstQ = existing ? parsePurchaseQty(existing.quantity, businessType) : 0n;
    if (dstQ === null) return { ok: false, message: '目标行存在无效数量，请修正后再合并。' };
    const sum = dstQ + srcQ;
    if (sum > MAX_REVERSIBLE_QTY || sum < -MAX_REVERSIBLE_QTY) return { ok: false, message: '合并后尺码数量超出系统上限，已取消合并。' };
    const skuId = existing?.skuId ?? targetSkuBySize[sid];
    const lineId = existing?.lineId ?? srcCell.lineId;
    mergedCells[sid] = { ...(skuId ? { skuId } : {}), ...(lineId ? { lineId } : {}), quantity: sum === 0n ? '' : sum.toString() };
  }
  return { ok: true, rows: rows.filter(r => r.key !== sourceRowKey).map(r => (r.key === targetRowKey ? { ...r, skuBySize: targetSkuBySize, cells: mergedCells } : r)) };
}
interface PurchaseSpecChangeResult {
  readonly status: 'updated' | 'needs-merge' | 'error'; readonly rows?: readonly PurchaseRowState[]; readonly targetRowKey?: string;
  readonly conflictRowKey?: string; readonly nextColorId?: string; readonly nextColorName?: string; readonly nextFitId?: string; readonly nextFitName?: string;
  readonly movingQuantity?: string; readonly message?: string;
}
export function replaceRowSpec(
  rows: readonly PurchaseRowState[], rowKey: string, kind: 'color' | 'fit', nextId: string,
  skus: readonly CurrentFormSku[], businessType: PurchaseBusinessType, allowMerge: boolean,
): PurchaseSpecChangeResult {
  const row = rows.find(r => r.key === rowKey);
  if (!row) return { status: 'error', message: '明细行已变更，请重试。' };
  let nextColorId = row.colorId, nextColorName = row.colorName, nextFitId = row.fitId, nextFitName = row.fitName;
  if (kind === 'color') {
    const hit = skus.find(s => s.colorId === nextId);
    if (!hit) return { status: 'error', message: '所选颜色不可用。' };
    nextColorId = hit.colorId; nextColorName = hit.colorName;
    if (!(row.fitId && skus.some(s => s.colorId === nextColorId && s.fitId === row.fitId))) {
      nextFitId = autoFitForColor(skus, nextColorId);
      nextFitName = nextFitId ? (skus.find(s => s.fitId === nextFitId)?.fitName ?? '') : '';
    }
  } else {
    const hit = skus.find(s => s.fitId === nextId && (!row.colorId || s.colorId === row.colorId)) ?? skus.find(s => s.fitId === nextId);
    if (!hit) return { status: 'error', message: '所选版型不可用。' };
    nextFitId = hit.fitId; nextFitName = hit.fitName;
  }
  const conflict = findMergeConflictRow(rows, rowKey, { productId: row.productId, colorId: nextColorId, fitId: nextFitId, unitPrice: row.unitPrice, sign: rowDirectionSign(row, businessType) }, businessType);
  if (conflict) {
    if (!allowMerge) {
      let moving = 0n;
      for (const c of Object.values(row.cells)) { const q = parsePurchaseQty(c.quantity, businessType); if (q !== null) moving += q < 0n ? -q : q; }
      return { status: 'needs-merge', conflictRowKey: conflict.key, nextColorId, nextColorName, nextFitId, nextFitName, movingQuantity: moving.toString() };
    }
    const merged = mergeRowIntoTarget(rows, rowKey, conflict.key, businessType, skus);
    return merged.ok ? { status: 'updated', rows: merged.rows, targetRowKey: conflict.key } : { status: 'error', message: merged.message };
  }
  const skuBySize: Record<string, string> = {};
  if (nextColorId && nextFitId) for (const s of skus) if (s.colorId === nextColorId && s.fitId === nextFitId) skuBySize[s.sizeId] = s.id;
  const updatedCells: Record<string, PurchaseMatrixCell> = {};
  for (const [sid, cell] of Object.entries(row.cells)) updatedCells[sid] = skuBySize[sid] ? { ...cell, skuId: skuBySize[sid] } : { quantity: cell.quantity, ...(cell.lineId ? { lineId: cell.lineId } : {}) };
  return { status: 'updated', targetRowKey: rowKey, rows: rows.map(r => (r.key !== rowKey ? r : { ...r, colorId: nextColorId, colorName: nextColorName, fitId: nextFitId, fitName: nextFitName, skuBySize, cells: updatedCells })) };
}
export function canReplaceRowProduct(
  currentRow: PurchaseRowState,
  nextProduct: { readonly id: string; readonly code: string; readonly name: string; readonly sizeGroupId?: string | null },
  businessType: PurchaseBusinessType,
): { readonly allowed: true } | { readonly allowed: false; readonly message: string } {
  if (!nextProduct.sizeGroupId) return { allowed: false, message: `商品「${nextProduct.code} ${nextProduct.name}」未配置尺码组，无法替换。` };
  const hasQty = Object.values(currentRow.cells).some(c => { const q = parsePurchaseQty(c.quantity, businessType); return q !== null && q !== 0n; });
  if (hasQty && currentRow.sizeGroupId !== 'other' && currentRow.sizeGroupId !== nextProduct.sizeGroupId) {
    return { allowed: false, message: `「${nextProduct.code}」与原款「${currentRow.productCode}」不属于同一尺码组，不能直接替换；请新增一行或先清空数量后再换款。` };
  }
  return { allowed: true };
}
/** Strips stale skuId/lineId and drops empty-quantity cells so product swap never binds old lineId or ghost size columns. */
export function prepareRowForProductReplacement(
  row: PurchaseRowState,
  nextProd: { readonly id: string; readonly code: string; readonly name: string; readonly sizeGroupId?: string | null },
  businessType: PurchaseBusinessType,
): PurchaseRowState {
  const cleanCells: Record<string, PurchaseMatrixCell> = {};
  for (const [sid, cell] of Object.entries(row.cells)) {
    const q = parsePurchaseQty(cell.quantity, businessType);
    if (q !== null && q !== 0n) cleanCells[sid] = { quantity: cell.quantity };
  }
  return {
    ...row, productId: nextProd.id, productCode: nextProd.code, productName: nextProd.name,
    sizeGroupId: nextProd.sizeGroupId ?? row.sizeGroupId, colorId: '', colorName: '', fitId: '', fitName: '',
    cells: cleanCells, skuBySize: {}, skus: [], skuPhase: 'loading', defaultSupplier: null, ungrouped: false,
    allowEmptyOnSave: false, pendingOverwritePrice: true,
  };
}
export function applyPurchaseProductLoadedToRow(
  rows: readonly PurchaseRowState[], rowKey: string,
  product: { readonly id: string; readonly code: string; readonly name: string; readonly sizeGroupId?: string | null },
  skus: readonly CurrentFormSku[],
  defaults: { readonly purchasePrice: string; readonly supplier: { readonly id: string; readonly name: string } | null },
  options?: { readonly overwritePrice?: boolean },
): { readonly rows: readonly PurchaseRowState[]; readonly resolvedReady: boolean } {
  const colors = [...new Map(skus.map(s => [s.colorId, s.colorName])).entries()];
  const autoColorId = colors.length === 1 ? colors[0]![0] : '', autoColorName = autoColorId ? (colors[0]![1] ?? '') : '';
  const autoFitId = autoColorId ? autoFitForColor(skus, autoColorId) : '', autoFitName = autoFitId ? (skus.find(s => s.fitId === autoFitId)?.fitName ?? '') : '';
  let resolvedReady = false;
  const nextRows = rows.map(r => {
    if (r.key !== rowKey) return r;
    const nextColorId = r.colorId && skus.some(s => s.colorId === r.colorId) ? r.colorId : autoColorId;
    const nextColorName = nextColorId ? (skus.find(s => s.colorId === nextColorId)?.colorName ?? autoColorName) : '';
    const nextFitId = r.fitId && skus.some(s => s.colorId === nextColorId && s.fitId === r.fitId) ? r.fitId : (nextColorId ? autoFitForColor(skus, nextColorId) : '');
    const nextFitName = nextFitId ? (skus.find(s => s.fitId === nextFitId)?.fitName ?? autoFitName) : '';
    resolvedReady = Boolean(nextColorId && nextFitId);
    const skuBySize: Record<string, string> = {};
    if (nextColorId && nextFitId) for (const s of skus) if (s.colorId === nextColorId && s.fitId === nextFitId) skuBySize[s.sizeId] = s.id;
    const updatedCells: Record<string, PurchaseMatrixCell> = {};
    for (const [sid, cell] of Object.entries(r.cells)) updatedCells[sid] = skuBySize[sid] ? { ...cell, skuId: skuBySize[sid] } : { quantity: cell.quantity, ...(cell.lineId ? { lineId: cell.lineId } : {}) };
    const shouldOverwritePrice = Boolean(options?.overwritePrice || r.pendingOverwritePrice);
    return {
      ...r, sizeGroupId: product.sizeGroupId ?? skus[0]?.sizeGroupId ?? r.sizeGroupId ?? 'other',
      colorId: nextColorId, colorName: nextColorName, fitId: nextFitId, fitName: nextFitName,
      unitPrice: shouldOverwritePrice ? defaults.purchasePrice : (r.unitPrice.trim() ? r.unitPrice : defaults.purchasePrice),
      skus, skuBySize, cells: updatedCells, skuPhase: 'ready' as const, defaultSupplier: defaults.supplier, ungrouped: false,
      pendingOverwritePrice: false,
    };
  });
  return { rows: nextRows, resolvedReady };
}
interface PurchaseValidationResult { readonly ok: boolean; readonly fieldErrors: PurchaseFieldErrors; readonly rowErrors: Record<string, UiSizeMatrixRowError>; readonly bannerError?: string; readonly lines?: PurchaseSaveLineInput[] }
export function validateAndCollectPurchaseLines(input: {
  readonly businessDate: string; readonly businessType: PurchaseBusinessType;
  readonly supplier: { readonly id: string; readonly name: string } | null;
  readonly warehouse: { readonly id: string; readonly name: string } | null;
  readonly responsible: { readonly id: string; readonly name: string } | null;
  readonly requireResponsible: boolean; readonly rows: readonly PurchaseRowState[]; readonly sizeGroupBlocked: boolean;
  readonly loadedSkusByProduct?: ReadonlyMap<string, readonly CurrentFormSku[]>;
}): PurchaseValidationResult {
  const fieldErrors: PurchaseFieldErrors = {}, rowErrors: Record<string, UiSizeMatrixRowError> = {};
  if (!input.businessDate) fieldErrors.businessDate = '请选择单据日期';
  if (!input.supplier) fieldErrors.supplier = '请选择供应商';
  if (!input.warehouse) fieldErrors.warehouse = '请选择仓库';
  if (input.requireResponsible && !input.responsible) fieldErrors.responsible = '请选择负责人';
  if (input.sizeGroupBlocked) return { ok: false, fieldErrors, rowErrors, bannerError: '商品尺码组尚未读取完成，请重试加载后再保存或审核。' };
  for (const r of input.rows) {
    if (r.ungrouped) return { ok: false, fieldErrors, rowErrors, bannerError: `商品「${r.productCode} ${r.productName}」未配置尺码组，请先删除该商品后再保存。` };
    if (r.skuPhase === 'loading') return { ok: false, fieldErrors, rowErrors, bannerError: `「${r.productCode}」规格正在读取，请稍候再保存。` };
    if (r.skuPhase === 'error') return { ok: false, fieldErrors, rowErrors, bannerError: `「${r.productCode}」规格读取失败，请先重试或删除该行。` };
  }
  const clearedLineIdByCoord = new Map<string, string>();
  for (const r of input.rows) {
    const pm = parsePurchaseRowUnitPriceToMinor(r, input.businessType); if (pm === null || !r.colorId || !r.fitId) continue;
    const up = formatPurchaseDecimal(pm.toString());
    for (const [sid, cell] of Object.entries(r.cells)) {
      if (cell.lineId && (cell.quantity.trim() === '' || cell.quantity.trim() === '0')) {
        const ck = JSON.stringify([r.productId, r.colorId, r.fitId, sid, up]);
        if (!clearedLineIdByCoord.has(ck)) clearedLineIdByCoord.set(ck, cell.lineId);
      }
    }
  }
  const lines: PurchaseSaveLineInput[] = [], claimedLineIds = new Set<string>();
  let totalMinor = 0n;
  for (const r of input.rows) {
    const err: UiSizeMatrixRowError = {}, extraErr: Record<string, string> = {};
    const activeCells: Array<{ sizeId: string; cell: PurchaseMatrixCell; q: bigint }> = [];
    let hasBadQty = false;
    for (const [sizeId, cell] of Object.entries(r.cells)) {
      const raw = cell.quantity.trim();
      if (raw === '' || raw === '0' || raw === '-0') continue;
      const q = parsePurchaseQty(raw, input.businessType);
      if (q === null) { hasBadQty = true; continue; }
      if (q !== 0n) activeCells.push({ sizeId, cell, q });
    }
    if (!hasBadQty && activeCells.length === 0 && r.allowEmptyOnSave) continue;
    if (hasBadQty) err.qty = '数量须为有效整数'; else if (activeCells.length === 0) err.qty = '请填写数量';
    if (!r.colorId) err.color = '请选择颜色';
    if (!r.fitId) err.fit = '请选择版型';
    const priceMinor = parsePurchaseRowUnitPriceToMinor(r, input.businessType);
    if (hasNegativePurchaseUnitPriceMismatch(r, input.businessType)) {
      extraErr.unitPrice = '退货请先将数量改为负数';
    } else if (priceMinor === null) {
      extraErr.unitPrice = r.unitPrice.trim() ? '单价需为非负数(最多2位小数)' : '请填写单价';
    }
    if (Object.keys(extraErr).length > 0) err.extra = extraErr;
    if (Object.keys(err).length > 0) { rowErrors[r.key] = err; continue; }
    const unitPrice = formatPurchaseDecimal(priceMinor!.toString());
    const pool = input.loadedSkusByProduct?.get(r.productId);
    for (const { sizeId, cell, q } of activeCells) {
      const lineAmount = q * priceMinor!;
      if (lineAmount > MAX_ABS_MINOR || lineAmount < -MAX_ABS_MINOR) { rowErrors[r.key] = { ...err, extra: { ...(err.extra ?? {}), unitPrice: '行金额超出系统上限' } }; continue; }
      totalMinor += lineAmount;
      const skuId = resolveRowSkuId(r, sizeId, pool);
      const ck = JSON.stringify([r.productId, r.colorId, r.fitId, sizeId, unitPrice]);
      const reused = !cell.lineId ? clearedLineIdByCoord.get(ck) : undefined;
      const resolvedLineId = cell.lineId ?? (reused && !claimedLineIds.has(reused) ? reused : undefined);
      if (resolvedLineId) claimedLineIds.add(resolvedLineId);
      lines.push({ ...(resolvedLineId ? { lineId: resolvedLineId } : {}), ...(skuId ? { skuId } : { spec: { productId: r.productId, colorId: r.colorId, fitId: r.fitId, sizeId } }), quantity: q.toString(), unitPrice });
    }
  }
  if (Object.keys(fieldErrors).length > 0 || Object.keys(rowErrors).length > 0) return { ok: false, fieldErrors, rowErrors };
  if (lines.length === 0) return { ok: false, fieldErrors, rowErrors, bannerError: '请至少添加一款进货商品并填写数量。' };
  if (input.businessType === 'PURCHASE' && !lines.some(line => BigInt(line.quantity) > 0n)) {
    return { ok: false, fieldErrors, rowErrors, bannerError: '普通采购单至少需要一条正数入库明细；纯退货请将业务类型切换为「采购退货」。' };
  }
  if (lines.length > MAX_PURCHASE_LINES) return { ok: false, fieldErrors, rowErrors, bannerError: `单张进货单最多支持 ${MAX_PURCHASE_LINES} 条非零规格明细，请拆单录入。` };
  if (totalMinor > MAX_ABS_MINOR || totalMinor < -MAX_ABS_MINOR) return { ok: false, fieldErrors, rowErrors, bannerError: '整单应付净额超出系统上限，请拆单录入。' };
  return { ok: true, fieldErrors, rowErrors, lines };
}
interface PurchaseScanHitInput {
  readonly skus?: readonly CurrentFormSku[];
  readonly rows: readonly PurchaseRowState[]; readonly businessType: PurchaseBusinessType;
  readonly sku: { readonly id: string; readonly productId: string; readonly productCode: string; readonly productName: string; readonly sizeGroupId: string; readonly colorId: string; readonly colorName: string; readonly fitId: string; readonly fitName: string; readonly sizeId: string; readonly sizeName: string };
  readonly defaultPrice: string; readonly delta: bigint;
}
type PurchaseScanHitResult =
  | { readonly ok: true; readonly rows: readonly PurchaseRowState[]; readonly rowKey: string; readonly sizeId: string; readonly before: string | null; readonly after: string; readonly unitPrice: string }
  | { readonly ok: false; readonly message: string };
export function applyPurchaseScanHit({ rows, businessType, sku, skus, defaultPrice, delta }: PurchaseScanHitInput): PurchaseScanHitResult {
  const wantedSign: 'IN' | 'OUT' = delta < 0n ? 'OUT' : 'IN';
  const compatible = (r: PurchaseRowState) => { const s = rowDirectionSign(r, businessType); return s === wantedSign || s === 'EMPTY'; };
  const cellMatchesSign = (r: PurchaseRowState) => { const raw = r.cells[sku.sizeId]?.quantity?.trim() ?? ''; if (!raw) return false; const q = parsePurchaseQty(raw, businessType); return q !== null && q !== 0n && (q < 0n ? 'OUT' : 'IN') === wantedSign; };
  const sameSize = rows.map((r, i) => (!r.sourceIsSnapshot && r.productId === sku.productId && r.colorId === sku.colorId && r.fitId === sku.fitId && cellMatchesSign(r) ? i : -1)).filter(i => i >= 0);
  let idx = sameSize.length === 1 ? sameSize[0]! : -1;
  if (idx < 0) {
    const tp = normalizedPriceKey(defaultPrice, wantedSign === 'OUT');
    const sameSpecCompatible = rows.map((r, i) => (!r.sourceIsSnapshot && r.productId === sku.productId && r.colorId === sku.colorId && r.fitId === sku.fitId && compatible(r) ? i : -1)).filter(i => i >= 0);
    const samePriceIdx = sameSpecCompatible.find(i => normalizedPriceKey(rows[i]!.unitPrice, wantedSign === 'OUT') === tp);
    idx = samePriceIdx !== undefined ? samePriceIdx : (sameSpecCompatible.length === 1 ? sameSpecCompatible[0]! : -1);
  }
  if (idx >= 0) {
    const target = rows[idx]!, rawExisting = target.cells[sku.sizeId]?.quantity ?? '', oldVal = parsePurchaseQty(rawExisting, businessType);
    if (oldVal === null) return { ok: false, message: '当前规格已有非法或超限数量，请先核对主表明细后再扫码。' };
    const nextVal = oldVal + delta;
    if (nextVal < -MAX_REVERSIBLE_QTY || nextVal > MAX_REVERSIBLE_QTY) return { ok: false, message: '扫码后数量超出系统上限，请拆单录入。' };
    const nextRows = [...rows];
    nextRows[idx] = { ...target, skuBySize: { ...target.skuBySize, [sku.sizeId]: sku.id }, cells: { ...target.cells, [sku.sizeId]: { ...(target.cells[sku.sizeId] ?? {}), skuId: sku.id, quantity: nextVal === 0n ? '' : nextVal.toString() } }, allowEmptyOnSave: true };
    return { ok: true, rows: nextRows, rowKey: target.key, sizeId: sku.sizeId, before: rawExisting.trim() ? oldVal.toString() : null, after: nextVal.toString(), unitPrice: target.unitPrice };
  }
  const newKey = freshPurchaseRowKey(), afterQty = delta.toString();
  return {
    ok: true, rowKey: newKey, sizeId: sku.sizeId, before: null, after: afterQty, unitPrice: defaultPrice,
    rows: [...rows, { key: newKey, ...(skus ? { skus, skuPhase: 'ready' as const } : {}), productId: sku.productId, productCode: sku.productCode, productName: sku.productName, sizeGroupId: sku.sizeGroupId, colorId: sku.colorId, colorName: sku.colorName, fitId: sku.fitId, fitName: sku.fitName, unitPrice: defaultPrice, skuBySize: { [sku.sizeId]: sku.id }, cells: { [sku.sizeId]: { skuId: sku.id, quantity: afterQty } }, allowEmptyOnSave: true }],
  };
}
export function resolvePurchaseSectionSizes(group: DictionarySizeGroup | undefined, rows: readonly PurchaseRowState[], sizeNames: Readonly<Record<string, string>>): { id: string; name: string; retainedOnly: boolean }[] {
  const sizes: { id: string; name: string; retainedOnly: boolean }[] = [], seen = new Set<string>();
  for (const sz of group?.sizes ?? []) if (!seen.has(sz.id)) { seen.add(sz.id); sizes.push({ id: sz.id, name: sz.name, retainedOnly: false }); }
  for (const r of rows) {
    for (const sid of [...Object.keys(r.skuBySize), ...Object.keys(r.cells)]) {
      if (!seen.has(sid)) { seen.add(sid); sizes.push({ id: sid, name: sizeNames[sid] ?? '未记录尺码', retainedOnly: group !== undefined || r.sizeGroupId === 'other' }); }
    }
  }
  return sizes;
}
export const formatPurchaseTableMoney = (minor: string): string => formatPlainTableAmount(minor, { minor: true });
export function detectProductReplacementMergeConflict(rows: readonly PurchaseRowState[], rowKey: string, businessType: PurchaseBusinessType) {
  const row = rows.find(r => r.key === rowKey);
  if (!row || !row.colorId || !row.fitId) return null;
  const conflict = findMergeConflictRow(rows, rowKey, { productId: row.productId, colorId: row.colorId, fitId: row.fitId, unitPrice: row.unitPrice, sign: rowDirectionSign(row, businessType) }, businessType);
  if (!conflict) return null;
  let moving = 0n;
  for (const c of Object.values(row.cells)) { const q = parsePurchaseQty(c.quantity, businessType); if (q !== null) moving += q < 0n ? -q : q; }
  return { conflictRowKey: conflict.key, productId: row.productId, productCode: row.productCode, productName: row.productName, nextColorName: row.colorName, nextFitName: row.fitName, movingQuantity: moving.toString() };
}
export function formatScanUnitPrice(raw: string, allowNegative = false): string {
  const t = raw.trim(), m = t ? parsePurchaseUnitPriceInput(t, allowNegative) : null;
  return !t ? '未填' : m === null ? t : `¥${formatPurchaseDecimal(m.toString())}`;
}
