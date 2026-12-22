import type {
  CurrentFormProduct,
  CurrentFormSku,
  CurrentSalesReferenceItem,
} from '../../../../../../packages/application/src/current-form-ports.ts';
import {
  parseNativeSalesSaveProposal,
  type NativeSalesSaveProposal,
} from '../../../../../../packages/application/src/native-sales-preparation.ts';
import { businessDate, entityId } from '../../../../../../packages/domain/src/values.ts';
import { currentBusinessDate } from '../../../current-form/business-date.ts';
import { defaultDocumentFit } from '../../../current-form/document-fit-default.ts';
import type { createCurrentFormHttpReader } from '../../../current-form/http-reader.ts';
import { salesBusinessMode, salesBusinessType } from '../../../current-form/sales-business-mode.ts';
import { mixedSalesDiscountNotice } from '../../../current-form/sales-proposal.ts';
import { salesInputMoney } from '../../../sales/commands/form-model.ts';
import type { SalesDetailDto, SalesLineDto } from '../../../sales/contracts.ts';
import {
  computeSalesMatrixMoney,
  formatMinorToYuan,
  formatTenthsToDisplay,
  hasNegativeSalesDealPriceMismatch,
  isExplicitZeroSettlementRow,
  isNonRetailCustomer,
  normalizeSalesQtyInput,
  parseDiscountTenths,
  parseYuanToMinor,
  productReferencePrice,
  resolveSalesRowPriceDisplay,
  salesMatrixMergeKey,
  type SalesSettlementInputLike,
} from './sales-v2-core.ts';

export interface V2SalesStaffOption {
  readonly id: string;
  readonly name: string;
  readonly hallId: string | null;
  readonly hallName: string | null;
  readonly role: string | null;
}

export interface SalesMatrixSpec {
  readonly id: string;
  readonly name: string;
}

export interface SalesMatrixDraftRow {
  readonly id: string;
  readonly product: CurrentFormProduct;
  readonly phase: 'loading' | 'ready' | 'error';
  readonly skus: readonly CurrentFormSku[];
  readonly color: SalesMatrixSpec | null;
  readonly fit: SalesMatrixSpec | null;
  readonly size: SalesMatrixSpec | null;
  readonly pendingQty?: string;
  readonly direction: 'POS' | 'NEG';
  readonly pricingRule: 'UNIT_PRICE' | 'DISCOUNT' | null;
  readonly dealPrice: string;
  readonly discount: string;
  readonly isGift: boolean | null;
  readonly zeroConfirmed: boolean | null;
  readonly sizeQuantities: Readonly<Record<string, string>>;
  readonly sourceLineBySize: Readonly<Record<string, SalesLineDto>>;
}

export interface SalesBatchSkuInput {
  readonly product: CurrentFormProduct;
  readonly skus: readonly CurrentFormSku[];
  readonly color: SalesMatrixSpec;
  readonly fit: SalesMatrixSpec;
  readonly size: SalesMatrixSpec;
  readonly quantity: string;
  readonly pricingRule: 'UNIT_PRICE' | 'DISCOUNT';
  readonly dealPrice: string;
  readonly discount: string;
  readonly isGift: boolean;
  readonly zeroConfirmed: boolean;
}

export interface SalesMatrixDraft {
  readonly businessType: 'SALE' | 'RETURN';
  readonly businessDate: string;
  readonly note: string;
  readonly orderDiscount: string;
  readonly hall: CurrentSalesReferenceItem | null;
  readonly customer: CurrentSalesReferenceItem | null;
  readonly salesperson: CurrentSalesReferenceItem | null;
  readonly warehouse: CurrentSalesReferenceItem | null;
  readonly rows: readonly SalesMatrixDraftRow[];
  readonly settlements: readonly SalesSettlementInputLike[];
  readonly isCutoffHistory: boolean;
  readonly settlementFactsMissing: boolean;
  readonly historicalSaleOrigin?: { readonly kind: 'SIGNED_SALE'; readonly originalOrderDiscount: string };
}

export interface SalesMatrixSnapshot {
  readonly draft: SalesMatrixDraft;
  readonly dirty: boolean;
  readonly disposed: boolean;
  readonly seeded: boolean;
  readonly customerRefreshing: boolean;
  readonly explicitCreditSale: boolean;
  readonly errors: readonly string[];
  readonly notice: string | null;
}

export interface SalesRowSpecReplaceResult {
  readonly status: 'updated' | 'needs-merge' | 'noop' | 'blocked';
  readonly targetRowId?: string;
  readonly nextColor?: SalesMatrixSpec;
  readonly nextFit?: SalesMatrixSpec;
  readonly nextSize?: SalesMatrixSpec;
  readonly movingQuantity?: string;
  readonly message?: string;
}

export function createEmptySalesMatrixDraft(): SalesMatrixDraft {
  return {
    businessType: 'SALE',
    businessDate: currentBusinessDate(),
    note: '',
    orderDiscount: '0.00',
    hall: null,
    customer: null,
    salesperson: null,
    warehouse: null,
    rows: [],
    settlements: [],
    isCutoffHistory: false,
    settlementFactsMissing: false,
  };
}

export function defaultColorFitAndSize(skus: readonly CurrentFormSku[]): {
  readonly color: SalesMatrixSpec | null;
  readonly fit: SalesMatrixSpec | null;
  readonly size: SalesMatrixSpec | null;
} {
  const colorMap = new Map<string, string>();
  for (const sku of skus) {
    if (!colorMap.has(sku.colorId)) colorMap.set(sku.colorId, sku.colorName);
  }
  const color = colorMap.size === 1
    ? { id: [...colorMap.keys()][0]!, name: [...colorMap.values()][0]! }
    : null;
  const fitChoice = defaultDocumentFit(skus, color?.id);
  const fit = fitChoice ? { id: fitChoice.id, name: fitChoice.name } : null;
  let size: SalesMatrixSpec | null = null;
  if (color && fit) {
    const matching = skus.filter(s => s.colorId === color.id && s.fitId === fit.id);
    const sizeMap = new Map<string, string>();
    for (const s of matching) {
      if (!sizeMap.has(s.sizeId)) sizeMap.set(s.sizeId, s.sizeName);
    }
    if (sizeMap.size === 1) {
      size = { id: [...sizeMap.keys()][0]!, name: [...sizeMap.values()][0]! };
    }
  }
  return { color, fit, size };
}

export function getSalesRowQuantity(row: SalesMatrixDraftRow): string {
  if (row.size) return row.sizeQuantities[row.size.id] ?? '';
  const first = Object.values(row.sizeQuantities).find(v => v.trim() !== '');
  return first ?? row.pendingQty ?? '';
}

export function computeReplacedSalesRowSpec(
  draft: SalesMatrixDraft,
  rowId: string,
  kind: 'color' | 'fit' | 'size',
  nextId: string,
  forceMerge = false,
  extraSpecs?: readonly SalesMatrixSpec[],
): { readonly result: SalesRowSpecReplaceResult; readonly nextDraft?: SalesMatrixDraft } {
  const row = draft.rows.find(r => r.id === rowId);
  if (!row || row.phase !== 'ready' || !nextId) return { result: { status: 'noop' } };

  const findLabel = (specKind: 'color' | 'fit' | 'size', id: string): string | null => {
    const hit = row.skus.find(s => (specKind === 'color' ? s.colorId === id : specKind === 'fit' ? s.fitId === id : s.sizeId === id));
    if (hit) return specKind === 'color' ? hit.colorName : specKind === 'fit' ? hit.fitName : hit.sizeName;
    const fromExtra = extraSpecs?.find(s => s.id === id);
    if (fromExtra) return fromExtra.name;
    const existing = specKind === 'color' ? row.color : specKind === 'fit' ? row.fit : row.size;
    return existing && existing.id === id ? existing.name : null;
  };
  const nextLabel = findLabel(kind, nextId);
  if (!nextLabel) return { result: { status: 'noop' } };

  const nextColor = kind === 'color' ? { id: nextId, name: nextLabel } : row.color;
  let nextFit = kind === 'fit' ? { id: nextId, name: nextLabel } : row.fit;
  let nextSize = kind === 'size' ? { id: nextId, name: nextLabel } : row.size;

  if (kind === 'color' && nextColor) {
    const fitsForColor = row.skus.filter(s => s.colorId === nextColor.id);
    if (!nextFit || !fitsForColor.some(s => s.fitId === nextFit!.id)) {
      const autoFit = defaultDocumentFit(row.skus, nextColor.id);
      nextFit = autoFit ? { id: autoFit.id, name: autoFit.name } : null;
    }
  }
  if ((kind === 'color' || kind === 'fit') && nextColor && nextFit) {
    const sizesForSpec = row.skus.filter(s => s.colorId === nextColor.id && s.fitId === nextFit!.id);
    if (nextSize && !sizesForSpec.some(s => s.sizeId === nextSize!.id)) {
      nextSize = sizesForSpec.length === 1 ? { id: sizesForSpec[0]!.sizeId, name: sizesForSpec[0]!.sizeName } : null;
    } else if (!nextSize && sizesForSpec.length === 1) {
      nextSize = { id: sizesForSpec[0]!.sizeId, name: sizesForSpec[0]!.sizeName };
    }
  }

  if (nextColor?.id === row.color?.id && nextFit?.id === row.fit?.id && nextSize?.id === row.size?.id) {
    return { result: { status: 'noop' } };
  }

  const curQty = getSalesRowQuantity(row);

  if (nextColor && nextFit && nextSize) {
    const targetMergeKey = salesMatrixMergeKey({
      productId: row.product.id,
      colorId: nextColor.id,
      fitId: nextFit.id,
      direction: row.direction,
      isGift: row.isGift,
      pricingRule: row.pricingRule,
      dealPrice: row.dealPrice,
      discount: row.discount,
      zeroConfirmed: row.zeroConfirmed,
    });
    const existingTarget = draft.rows.find(other => other.id !== rowId
      && other.color && other.fit && other.size?.id === nextSize!.id
      && salesMatrixMergeKey({
        productId: other.product.id,
        colorId: other.color.id,
        fitId: other.fit.id,
        direction: other.direction,
        isGift: other.isGift,
        pricingRule: other.pricingRule,
        dealPrice: other.dealPrice,
        discount: other.discount,
        zeroConfirmed: other.zeroConfirmed,
      }) === targetMergeKey);

    if (existingTarget) {
      const movingQty = /^-?[1-9]\d{0,18}$/.test(curQty.trim())
        ? (BigInt(curQty.trim()) < 0n ? -BigInt(curQty.trim()) : BigInt(curQty.trim()))
        : 0n;
      if (!forceMerge && movingQty > 0n) {
        return {
          result: {
            status: 'needs-merge',
            targetRowId: existingTarget.id,
            nextColor,
            nextFit,
            nextSize,
            movingQuantity: movingQty.toString(),
          },
        };
      }
      const prevRaw = (existingTarget.sizeQuantities[nextSize.id] ?? '').trim();
      const prevQ = /^-?[1-9]\d{0,18}$/.test(prevRaw) ? BigInt(prevRaw) : 0n;
      const addQ = /^-?[1-9]\d{0,18}$/.test(curQty.trim()) ? BigInt(curQty.trim()) : 0n;
      const sum = prevQ + addQ;
      const mergedQtys: Record<string, string> = sum === 0n ? {} : { [nextSize.id]: sum.toString() };
      const nextRows = draft.rows
        .filter(r => r.id !== rowId)
        .map(r => (r.id === existingTarget.id ? { ...r, sizeQuantities: mergedQtys } : r));
      return {
        nextDraft: { ...draft, rows: nextRows },
        result: { status: 'updated', targetRowId: existingTarget.id, nextColor, nextFit, nextSize },
      };
    }
  }

  const nextRows = draft.rows.map(r => {
    if (r.id !== rowId) return r;
    const hadSavedLines = Object.keys(r.sourceLineBySize).length > 0;
    const freezeDiscount = hadSavedLines && r.pricingRule === 'DISCOUNT' && r.isGift !== true;
    const resolved = freezeDiscount ? resolveSalesRowPriceDisplay(r) : null;
    const nextQtys: Record<string, string> = {};
    if (nextSize && curQty.trim() !== '') nextQtys[nextSize.id] = curQty.trim();
    return {
      ...r,
      color: nextColor,
      fit: nextFit,
      size: nextSize,
      pendingQty: nextSize ? '' : curQty,
      sizeQuantities: nextQtys,
      sourceLineBySize: {},
      ...(freezeDiscount
        ? {
            pricingRule: 'UNIT_PRICE' as const,
            dealPrice: resolved?.dealPrice ?? r.dealPrice,
            discount: '',
          }
        : {}),
    };
  });
  return {
    nextDraft: { ...draft, rows: nextRows },
    result: {
      status: 'updated',
      targetRowId: rowId,
      ...(nextColor ? { nextColor } : {}),
      ...(nextFit ? { nextFit } : {}),
      ...(nextSize ? { nextSize } : {}),
    },
  };
}

export function computeReplacedSalesRowSpecsMultiple(
  draft: SalesMatrixDraft,
  rowId: string,
  kind: 'color' | 'fit' | 'size',
  nextIds: readonly string[],
  allocateRowId: () => string,
  extraSpecs?: readonly SalesMatrixSpec[],
): {
  readonly result: SalesRowSpecReplaceResult & { readonly createdCount?: number; readonly mergedCount?: number };
  readonly nextDraft?: SalesMatrixDraft;
  readonly notice?: string | null;
  readonly delegateSingleId?: string;
} {
  const deduped = [...new Set(nextIds.filter(Boolean))];
  if (deduped.length === 0) return { result: { status: 'noop' } };
  if (deduped.length === 1) return { result: { status: 'noop' }, delegateSingleId: deduped[0]! };

  const rowIndex = draft.rows.findIndex(r => r.id === rowId);
  const row = rowIndex >= 0 ? draft.rows[rowIndex] : undefined;
  if (!row || row.phase !== 'ready') return { result: { status: 'noop' } };

  const findSpec = (specKind: 'color' | 'fit' | 'size', id: string): SalesMatrixSpec | null => {
    const hit = row.skus.find(s => (specKind === 'color' ? s.colorId === id : specKind === 'fit' ? s.fitId === id : s.sizeId === id));
    if (hit) {
      return { id, name: specKind === 'color' ? hit.colorName : specKind === 'fit' ? hit.fitName : hit.sizeName };
    }
    const fromExtra = extraSpecs?.find(s => s.id === id);
    if (fromExtra) return fromExtra;
    const existing = specKind === 'color' ? row.color : specKind === 'fit' ? row.fit : row.size;
    return existing && existing.id === id ? existing : null;
  };

  const resolvedSpecs = deduped
    .map(id => findSpec(kind, id))
    .filter((item): item is SalesMatrixSpec => item !== null);
  if (resolvedSpecs.length === 0) return { result: { status: 'noop' } };
  if (resolvedSpecs.length === 1) return { result: { status: 'noop' }, delegateSingleId: resolvedSpecs[0]!.id };

  const rawQty = getSalesRowQuantity(row).trim();
  const carriedQty = rawQty || (row.direction === 'NEG' ? '-1' : '1');
  const carriedNum = /^-?[1-9]\d{0,18}$/.test(carriedQty) ? BigInt(carriedQty) : 0n;
  const hadSavedLines = Object.keys(row.sourceLineBySize).length > 0;
  const freezeSavedDiscount = hadSavedLines && row.pricingRule === 'DISCOUNT' && row.isGift !== true;
  const frozenPrice = freezeSavedDiscount ? resolveSalesRowPriceDisplay(row) : null;

  const beforeRows = draft.rows.slice(0, rowIndex);
  const afterRows = draft.rows.slice(rowIndex + 1);
  const workingRows: SalesMatrixDraftRow[] = [...beforeRows, ...afterRows];
  const insertedRows: SalesMatrixDraftRow[] = [];

  let usedOriginalRowId = false;
  let firstRowId: string | undefined;
  let createdCount = 0;
  let mergedCount = 0;
  let hitLineLimit = false;

  for (const spec of resolvedSpecs) {
    const nextColor = kind === 'color' ? spec : row.color;
    let nextFit = kind === 'fit' ? spec : row.fit;
    let nextSize = kind === 'size' ? spec : row.size;

    if (kind === 'color' && nextColor && nextColor.id !== row.color?.id) {
      const fitsForColor = row.skus.filter(s => s.colorId === nextColor.id);
      if (!nextFit || !fitsForColor.some(s => s.fitId === nextFit!.id)) {
        const autoFit = defaultDocumentFit(row.skus, nextColor.id);
        nextFit = autoFit ? { id: autoFit.id, name: autoFit.name } : null;
      }
    }
    if (((kind === 'color' && nextColor?.id !== row.color?.id) || (kind === 'fit' && nextFit?.id !== row.fit?.id)) && nextColor && nextFit) {
      const sizesForSpec = row.skus.filter(s => s.colorId === nextColor.id && s.fitId === nextFit!.id);
      if (nextSize && !sizesForSpec.some(s => s.sizeId === nextSize!.id)) {
        nextSize = sizesForSpec.length === 1 ? { id: sizesForSpec[0]!.sizeId, name: sizesForSpec[0]!.sizeName } : null;
      } else if (!nextSize && sizesForSpec.length === 1) {
        nextSize = { id: sizesForSpec[0]!.sizeId, name: sizesForSpec[0]!.sizeName };
      }
    }

    const sameAsOriginal = nextColor?.id === row.color?.id
      && nextFit?.id === row.fit?.id
      && nextSize?.id === row.size?.id;
    const pricingPatch = !sameAsOriginal && freezeSavedDiscount
      ? {
          pricingRule: 'UNIT_PRICE' as const,
          dealPrice: frozenPrice?.dealPrice ?? row.dealPrice,
          discount: '',
        }
      : {
          pricingRule: row.pricingRule,
          dealPrice: row.dealPrice,
          discount: row.discount,
        };

    if (nextColor && nextFit && nextSize) {
      const mergeKey = salesMatrixMergeKey({
        productId: row.product.id,
        colorId: nextColor.id,
        fitId: nextFit.id,
        direction: row.direction,
        isGift: row.isGift,
        pricingRule: pricingPatch.pricingRule,
        dealPrice: pricingPatch.dealPrice,
        discount: pricingPatch.discount,
        zeroConfirmed: row.zeroConfirmed,
      });

      const matchRow = (other: SalesMatrixDraftRow) =>
        Boolean(other.color && other.fit && other.size?.id === nextSize!.id)
        && salesMatrixMergeKey({
          productId: other.product.id,
          colorId: other.color!.id,
          fitId: other.fit!.id,
          direction: other.direction,
          isGift: other.isGift,
          pricingRule: other.pricingRule,
          dealPrice: other.dealPrice,
          discount: other.discount,
          zeroConfirmed: other.zeroConfirmed,
        }) === mergeKey;

      const existingIdx = workingRows.findIndex(matchRow);
      const insertedIdx = existingIdx < 0 ? insertedRows.findIndex(matchRow) : -1;
      if (existingIdx >= 0 || insertedIdx >= 0) {
        const target = existingIdx >= 0 ? workingRows[existingIdx]! : insertedRows[insertedIdx]!;
        const prevRaw = (target.sizeQuantities[nextSize.id] ?? '').trim();
        const prevQ = /^-?[1-9]\d{0,18}$/.test(prevRaw) ? BigInt(prevRaw) : 0n;
        const sum = prevQ + carriedNum;
        const updatedTarget: SalesMatrixDraftRow = {
          ...target,
          sizeQuantities: sum === 0n ? {} : { [nextSize.id]: sum.toString() },
        };
        if (existingIdx >= 0) workingRows[existingIdx] = updatedTarget;
        else insertedRows[insertedIdx] = updatedTarget;
        if (!firstRowId) firstRowId = target.id;
        mergedCount++;
        continue;
      }
    }

    if (workingRows.length + insertedRows.length >= 200) {
      hitLineLimit = true;
      break;
    }

    const id = !usedOriginalRowId ? row.id : allocateRowId();
    usedOriginalRowId = true;
    if (!firstRowId) firstRowId = id;
    insertedRows.push({
      ...row,
      id,
      color: nextColor,
      fit: nextFit,
      size: nextSize,
      pendingQty: nextSize ? '' : carriedQty,
      sizeQuantities: nextSize ? { [nextSize.id]: carriedQty } : {},
      sourceLineBySize: sameAsOriginal ? row.sourceLineBySize : {},
      ...pricingPatch,
    });
    createdCount++;
  }

  if (insertedRows.length === 0 && mergedCount === 0) {
    return {
      result: { status: 'noop' },
      ...(hitLineLimit ? { nextDraft: draft, notice: '本单明细已达 200 行上限，部分规格未展开。' } : {}),
    };
  }

  const finalRows = [
    ...workingRows.slice(0, beforeRows.length),
    ...insertedRows,
    ...workingRows.slice(beforeRows.length),
  ];
  const anyNeg = finalRows.some(r =>
    Object.values(r.sizeQuantities).some(v => v.trim().startsWith('-'))
    || Boolean(r.pendingQty?.trim().startsWith('-')),
  );
  const rawDiscount = draft.orderDiscount.trim();
  const parsedDiscount = rawDiscount === '' ? 0n : parseYuanToMinor(rawDiscount);
  const hasNonZeroOrInvalidDiscount = parsedDiscount === null || parsedDiscount !== 0n;
  const preserveHistorical = Boolean(draft.historicalSaleOrigin);
  const resetDiscount = !preserveHistorical && anyNeg && (rawDiscount === '' || hasNonZeroOrInvalidDiscount);
  const clearedDiscount = !preserveHistorical && anyNeg && hasNonZeroOrInvalidDiscount;
  const nextDiscount = resetDiscount ? '0.00' : draft.orderDiscount;
  const notices = [
    ...(clearedDiscount ? [mixedSalesDiscountNotice] : []),
    ...(hitLineLimit ? ['本单明细已达 200 行上限，部分规格未展开。'] : []),
  ];
  return {
    nextDraft: { ...draft, orderDiscount: nextDiscount, rows: finalRows },
    notice: notices.length > 0 ? notices.join('；') : null,
    result: {
      status: 'updated',
      ...(firstRowId ? { targetRowId: firstRowId } : {}),
      createdCount,
      mergedCount,
    },
  };
}

export function computeBatchSalesSkuInsertion(
  draft: SalesMatrixDraft,
  entries: readonly SalesBatchSkuInput[],
  allocateRowId: () => string,
): {
  readonly response: { readonly ok: boolean; readonly addedCount: number; readonly mergedCount: number; readonly message?: string };
  readonly nextDraft?: SalesMatrixDraft;
  readonly notice?: string | null;
} {
  const nextRows: SalesMatrixDraftRow[] = [...draft.rows];
  let addedCount = 0;
  let mergedCount = 0;
  let hitLineLimit = false;

  for (const item of entries) {
    const normalized = normalizeSalesQtyInput(item.quantity, draft.businessType);
    if (!/^-?[1-9]\d{0,18}$/.test(normalized)) continue;
    const q = BigInt(normalized);
    const dir: 'POS' | 'NEG' = q < 0n ? 'NEG' : 'POS';
    const mergeKey = salesMatrixMergeKey({
      productId: item.product.id,
      colorId: item.color.id,
      fitId: item.fit.id,
      direction: dir,
      isGift: item.isGift,
      pricingRule: item.isGift ? 'UNIT_PRICE' : item.pricingRule,
      dealPrice: item.isGift ? '0.00' : item.dealPrice,
      discount: item.isGift ? '' : item.discount,
      zeroConfirmed: item.zeroConfirmed,
    });
    const existingIdx = nextRows.findIndex(other => other.color && other.fit && other.size?.id === item.size.id
      && salesMatrixMergeKey({
        productId: other.product.id,
        colorId: other.color.id,
        fitId: other.fit.id,
        direction: other.direction,
        isGift: other.isGift,
        pricingRule: other.pricingRule,
        dealPrice: other.dealPrice,
        discount: other.discount,
        zeroConfirmed: other.zeroConfirmed,
      }) === mergeKey);

    if (existingIdx >= 0) {
      const existing = nextRows[existingIdx]!;
      const prevRaw = (existing.sizeQuantities[item.size.id] ?? '').trim();
      const prevQ = /^-?[1-9]\d{0,18}$/.test(prevRaw) ? BigInt(prevRaw) : 0n;
      const sum = prevQ + q;
      if (sum === 0n) continue;
      nextRows[existingIdx] = {
        ...existing,
        sizeQuantities: { [item.size.id]: sum.toString() },
      };
      mergedCount++;
    } else {
      if (nextRows.length >= 200) {
        hitLineLimit = true;
        break;
      }
      nextRows.push({
        id: allocateRowId(),
        product: structuredClone(item.product),
        phase: 'ready',
        skus: item.skus,
        color: item.color,
        fit: item.fit,
        size: item.size,
        pendingQty: '',
        direction: dir,
        pricingRule: item.isGift ? 'UNIT_PRICE' : item.pricingRule,
        dealPrice: item.isGift ? '0.00' : item.dealPrice,
        discount: item.isGift ? '' : item.discount,
        isGift: item.isGift,
        zeroConfirmed: item.zeroConfirmed,
        sizeQuantities: { [item.size.id]: normalized },
        sourceLineBySize: {},
      });
      addedCount++;
    }
  }

  if (addedCount === 0 && mergedCount === 0) {
    return {
      response: {
        ok: false,
        addedCount: 0,
        mergedCount: 0,
        message: hitLineLimit ? '本单明细已达 200 行上限，无法继续新增明细。' : '未录入有效数量。',
      },
    };
  }
  const anyNeg = nextRows.some(r => Object.values(r.sizeQuantities).some(v => v.trim().startsWith('-')));
  const rawDiscount = draft.orderDiscount.trim();
  const parsedDiscount = rawDiscount === '' ? 0n : parseYuanToMinor(rawDiscount);
  const hasNonZeroOrInvalidDiscount = parsedDiscount === null || parsedDiscount !== 0n;
  const preserveHistorical = Boolean(draft.historicalSaleOrigin);
  const nextDiscount = !preserveHistorical && anyNeg && (rawDiscount === '' || hasNonZeroOrInvalidDiscount)
    ? '0.00'
    : draft.orderDiscount;
  const notices = [
    ...(hitLineLimit ? ['本单明细已达 200 行上限，部分规格未加入。'] : []),
    ...(!preserveHistorical && anyNeg && hasNonZeroOrInvalidDiscount ? [mixedSalesDiscountNotice] : []),
  ];
  return {
    nextDraft: { ...draft, orderDiscount: nextDiscount, rows: nextRows },
    notice: notices.length ? notices.join('；') : null,
    response: {
      ok: true,
      addedCount,
      mergedCount,
      ...(hitLineLimit ? { message: '本单明细已达 200 行上限，部分规格未加入。' } : {}),
    },
  };
}

export async function hydrateSavedSalesDraftDetail(input: {
  readonly detail: SalesDetailDto;
  readonly reader: Pick<ReturnType<typeof createCurrentFormHttpReader>, 'readSavedEditSkuBatch' | 'readProducts'>;
  readonly readProductSkusComplete: (productId: string, sizeGroupId: string, signal: AbortSignal) => Promise<readonly CurrentFormSku[]>;
  readonly isOperationalSalesperson: boolean;
  readonly allocateSavedRowId: () => string;
  readonly isStillActive: () => boolean;
  readonly signal: AbortSignal;
}): Promise<{
  readonly draft: SalesMatrixDraft;
  readonly savedWarehouse: { readonly hallId: string; readonly warehouseId: string };
  readonly lastCustomerTier: string | null;
  readonly savedSettlementKeys: readonly string[];
  readonly manualSettlementKeys: readonly string[];
} | null> {
  const { detail, reader, readProductSkusComplete, isOperationalSalesperson, allocateSavedRowId, isStillActive, signal } = input;
  const h = detail.document.header;
  if (!isStillActive() || h.hallId === null || h.status !== 'DRAFT') return null;
  const hallId = entityId('hall', h.hallId);
  const skuIds = [...new Set(detail.document.lines.map(l => entityId('sku', l.skuId)))];
  const batch = await reader.readSavedEditSkuBatch({ context: { kind: 'SALES', hallId }, skuIds }, signal);
  if (signal.aborted || !isStillActive()) return null;

  const skuById = new Map(batch.skus.map(s => [s.id as string, s]));
  const sgByProductId = new Map(
    batch.products.flatMap(p => (p.state === 'ELIGIBLE' ? [[p.productId as string, p.sizeGroupId] as const] : [])),
  );

  const productTargets = [...new Map(batch.skus.map(s => [s.productId as string, sgByProductId.get(s.productId) ?? s.sizeGroupId] as const)).entries()];
  const allSkusByProduct = new Map<string, readonly CurrentFormSku[]>();
  await Promise.all(productTargets.map(async ([pid, sgId]) => {
    try {
      const items = await readProductSkusComplete(pid, sgId, signal);
      allSkusByProduct.set(pid, items);
    } catch {
      allSkusByProduct.set(pid, batch.skus.filter(s => s.productId === pid));
    }
  }));
  if (signal.aborted || !isStillActive()) return null;

  const cp = detail.customerPricing;
  const makeRef = (id: string, name: string | null, patch: Partial<CurrentSalesReferenceItem> = {}): CurrentSalesReferenceItem => ({
    id,
    name: name ?? '未提供',
    code: null,
    hallId: null,
    hallName: null,
    paymentMethodId: null,
    paymentMethodName: null,
    ...patch,
  });

  const customer = makeRef(
    h.customerId,
    detail.referenceNames.customerName,
    cp
      ? {
          priceTier: cp.priceTier,
          creditLimit: cp.creditLimit,
          balance: cp.balance,
          ...(cp.balanceScoped ? { balanceScoped: true } : {}),
          ...(cp.isHallDefaultCustomer !== undefined ? { isHallDefaultCustomer: cp.isHallDefaultCustomer } : {}),
        }
      : {},
  );

  const hydrateWholesale = !isOperationalSalesperson && isNonRetailCustomer(customer);
  const hydratedCatalogByProductId = new Map<string, CurrentFormProduct>();
  const uniqueTargets = [...new Map(batch.skus.map(s => [s.productId as string, s.productCode] as const)).entries()];
  const typedCustomerId = hydrateWholesale ? entityId('customer', h.customerId) : undefined;
  await Promise.all(uniqueTargets.map(async ([pid, code]) => {
    try {
      for (let page = 1; page <= 20; page++) {
        const res = await reader.readProducts({
          context: { kind: 'SALES', hallId },
          search: code,
          page,
          pageSize: 20,
          ...(typedCustomerId ? { customerId: typedCustomerId } : {}),
        }, signal);
        if (signal.aborted) return;
        const hit = res.items.find(item => item.id === pid);
        if (hit) { hydratedCatalogByProductId.set(pid, hit); break; }
        if (res.items.length < 20 || BigInt(page * 20) >= res.exactTotal) break;
      }
    } catch {
      // Non-fatal: keep saved snapshot prices intact
    }
  }));
  if (signal.aborted || !isStillActive()) return null;

  const restoredRows: SalesMatrixDraftRow[] = [];
  for (const line of detail.document.lines) {
    const sku = skuById.get(line.skuId);
    if (!sku) return null;
    const sizeGroupId = sgByProductId.get(sku.productId) ?? sku.sizeGroupId;
    const minPrice = detail.lineMinimumPrices?.[line.id];
    const hydratedProd = hydratedCatalogByProductId.get(sku.productId);
    const product: CurrentFormProduct = {
      id: sku.productId,
      code: sku.productCode,
      name: sku.productName,
      sizeGroupId,
      retailPrice: line.referencePrice === null ? null : salesInputMoney(line.referencePrice),
      minimumPriceAvailability: 'UNAVAILABLE',
      ...(minPrice !== undefined ? { minimumPrice: minPrice } : {}),
      ...(hydrateWholesale && hydratedProd?.wholesalePrices !== undefined ? { wholesalePrices: hydratedProd.wholesalePrices } : {}),
      ...(hydrateWholesale && hydratedProd?.lastDealPrice !== undefined ? { lastDealPrice: hydratedProd.lastDealPrice } : {}),
      ...(hydrateWholesale && hydratedProd?.lastDealDate !== undefined ? { lastDealDate: hydratedProd.lastDealDate } : {}),
      ...(hydratedProd?.category !== undefined ? { category: hydratedProd.category } : {}),
    };
    const direction: 'POS' | 'NEG' = line.quantity.startsWith('-') ? 'NEG' : 'POS';
    const dealPrice = salesInputMoney(line.dealPrice);
    const discount = line.discountTenths === null ? '' : formatTenthsToDisplay(line.discountTenths);
    restoredRows.push({
      id: allocateSavedRowId(),
      product,
      phase: 'ready',
      skus: allSkusByProduct.get(sku.productId) ?? [sku],
      color: { id: sku.colorId, name: sku.colorName },
      fit: { id: sku.fitId, name: sku.fitName },
      size: { id: sku.sizeId, name: sku.sizeName },
      pendingQty: '',
      direction,
      pricingRule: line.pricingRule,
      dealPrice,
      discount,
      isGift: line.isGift,
      zeroConfirmed: line.zeroConfirmed,
      sizeQuantities: { [sku.sizeId]: line.quantity },
      sourceLineBySize: { [sku.sizeId]: line },
    });
  }

  const settlements: SalesSettlementInputLike[] = detail.document.settlements.length > 0
    ? detail.document.settlements.map(row => {
        const names = detail.settlementNames.find(n => n.settlementId === row.id);
        const methodId = row.paymentMethodId === null ? null : entityId('paymentMethod', row.paymentMethodId);
        return {
          key: row.id,
          method: methodId === null ? null : makeRef(methodId, names?.methodNameSnapshot ?? names?.currentMethodName ?? null),
          account: makeRef(row.paymentAccountId, names?.accountNameSnapshot ?? names?.currentAccountName ?? null, {
            paymentMethodId: methodId,
            paymentMethodName: names?.methodNameSnapshot ?? names?.currentMethodName ?? null,
          }),
          direction: row.direction as 'RECEIVE' | 'REFUND',
          amount: salesInputMoney(row.amount),
        };
      })
    : isNonRetailCustomer(customer)
      ? [{ key: 'local-settlement-saved-zero', method: null, account: null, direction: 'RECEIVE', amount: '0' }]
      : [];

  const savedSettlementKeys = settlements
    .filter(s => s.key !== 'local-settlement-saved-zero')
    .map(s => s.key);

  const draft: SalesMatrixDraft = {
    businessType: salesBusinessType(salesBusinessMode(h.businessType)),
    businessDate: h.businessDate,
    note: h.note ?? '',
    orderDiscount: BigInt(h.orderDiscount) === 0n ? '0.00' : salesInputMoney(h.orderDiscount),
    hall: makeRef(h.hallId, detail.referenceNames.hallName, { hallId: entityId('hall', h.hallId), hallName: detail.referenceNames.hallName }),
    customer,
    salesperson: h.salespersonId ? makeRef(h.salespersonId, detail.referenceNames.salespersonName) : null,
    warehouse: makeRef(h.warehouseId, detail.referenceNames.warehouseName, { hallId: entityId('hall', h.hallId), hallName: detail.referenceNames.hallName }),
    rows: restoredRows,
    settlements,
    isCutoffHistory: detail.stockBasis === 'CUTOFF_HISTORY',
    settlementFactsMissing: false,
    ...(detail.historicalSaleOrigin ? { historicalSaleOrigin: detail.historicalSaleOrigin } : {}),
  };

  const singleBalancedSaved = settlements.length === 1
    && !isNonRetailCustomer(customer)
    && (!customer.balanceScoped || customer.isHallDefaultCustomer === true)
    && (() => {
      const money = computeSalesMatrixMoney({
        businessType: draft.businessType,
        orderDiscount: draft.orderDiscount,
        rows: draft.rows.map(r => ({ ...r, key: r.id })),
        settlements,
        preservesHistoricalSale: Boolean(detail.historicalSaleOrigin),
      });
      return Boolean(money?.balanced && settlements[0]!.method);
    })();

  return {
    draft,
    savedWarehouse: { hallId: h.hallId, warehouseId: h.warehouseId },
    lastCustomerTier: customer.priceTier ?? null,
    savedSettlementKeys,
    manualSettlementKeys: singleBalancedSaved ? [] : settlements.map(s => s.key),
  };
}

export function compileSalesMatrixSaveProposal(input: {
  readonly draft: SalesMatrixDraft;
  readonly seeded: boolean;
  readonly savedWarehouse: { readonly hallId: string; readonly warehouseId: string } | null;
  readonly isOperationalSalesperson: boolean;
  readonly salesId: string | null;
  readonly originalLineIds: ReadonlySet<string>;
  readonly originalSettlementIds: ReadonlySet<string>;
  readonly originalNote: string | null;
}): { readonly ok: true; readonly proposal: NativeSalesSaveProposal } | { readonly ok: false; readonly errors: readonly string[]; readonly notice: string } {
  const { draft, seeded, savedWarehouse, isOperationalSalesperson, salesId, originalLineIds, originalSettlementIds, originalNote } = input;
  const errors: string[] = [];

  try { businessDate(draft.businessDate); } catch { errors.push('请选择有效的单据日期。'); }
  if (!draft.hall) errors.push('请选择营业厅。');
  if (!draft.salesperson && !seeded) errors.push('请选择营业员。');
  if (!draft.customer) errors.push('请选择客户。');
  if (!draft.warehouse) errors.push('请选择出库仓。');
  if (
    draft.hall && draft.warehouse && draft.warehouse.hallId !== null && draft.warehouse.hallId !== draft.hall.id
    && !(savedWarehouse?.hallId === draft.hall.id && savedWarehouse.warehouseId === draft.warehouse.id)
  ) {
    errors.push('出库仓不属于所选营业厅，请重新选择。');
  }

  const compiledLines: NativeSalesSaveProposal['lines'][number][] = [];
  const usedOriginalLineIds = new Set<string>();

  for (const row of draft.rows) {
    if (!row.product.sizeGroupId) {
      errors.push(`商品「${row.product.code}」未配置尺码组，请删除后再保存。`);
      continue;
    }
    if (row.phase !== 'ready') {
      errors.push(`商品「${row.product.code}」规格未加载完成，请稍候或重试。`);
      continue;
    }
    if (!row.color || !row.fit) {
      errors.push(`商品「${row.product.code}」请选择完整的颜色和版型。`);
      continue;
    }
    const entries = Object.entries(row.sizeQuantities).filter(([, raw]) => raw.trim() !== '');
    if (!row.size && entries.length === 0) {
      errors.push(`商品「${row.product.code}」请选择尺码。`);
      continue;
    }
    const { dealMinor } = resolveSalesRowPriceDisplay(row);
    if (hasNegativeSalesDealPriceMismatch(row)) {
      errors.push(`商品「${row.product.code}」数量为正数时单价不能为负；若是退换货，请先将数量改为负数。`);
      continue;
    }
    if (row.isGift !== true && dealMinor === null) {
      errors.push(`商品「${row.product.code}」请填写有效的单价或折扣。`);
      continue;
    }
    if (row.isGift !== true && dealMinor === 0n && row.zeroConfirmed !== true) {
      errors.push(`商品「${row.product.code}」单价为 0 元，请标记赠品或点击「确认零价」。`);
      continue;
    }

    if (entries.length === 0) {
      errors.push(`商品「${row.product.code}」请填写数量。`);
      continue;
    }

    for (const [sizeId, rawQty] of entries) {
      const s = rawQty.trim();
      if (!/^-?[1-9]\d{0,18}$/.test(s)) {
        errors.push(`商品「${row.product.code}」存在无效数量「${rawQty}」。`);
        continue;
      }
      if (draft.businessType === 'RETURN' && !s.startsWith('-')) {
        errors.push(`退货单商品「${row.product.code}」数量必须为负数。`);
        continue;
      }
      const matchedSku = row.skus.find(sku => sku.colorId === row.color!.id && sku.fitId === row.fit!.id && sku.sizeId === sizeId);
      const origLine = row.sourceLineBySize[sizeId];
      const existingLineId = origLine && originalLineIds.has(origLine.id) && !usedOriginalLineIds.has(origLine.id)
        ? origLine.id
        : null;
      if (existingLineId) usedOriginalLineIds.add(existingLineId);

      const freezeFreshInSavedDiscountRow = !existingLineId
        && Object.keys(row.sourceLineBySize).length > 0
        && row.pricingRule === 'DISCOUNT'
        && row.isGift !== true;
      const isDiscount = row.pricingRule === 'DISCOUNT' && row.isGift !== true && !freezeFreshInSavedDiscountRow;
      const tenths = isDiscount ? parseDiscountTenths(row.discount) : null;
      if (isDiscount && tenths === null) {
        errors.push(`商品「${row.product.code}」折扣格式无效（0～10 折，最多一位小数）。`);
        continue;
      }
      if (isDiscount && productReferencePrice(row.product) === null) {
        errors.push(`商品「${row.product.code}」缺少零售价，无法按折扣计价，请直接填写成交单价。`);
        continue;
      }

      const selection = matchedSku
        ? { skuId: matchedSku.id }
        : { spec: { productId: row.product.id, colorId: row.color.id, fitId: row.fit.id, sizeId } };

      const dealPriceStr = row.isGift === true
        ? '0.00'
        : formatMinorToYuan(dealMinor!);

      compiledLines.push({
        existingLineId,
        ...selection,
        quantity: s,
        dealPrice: dealPriceStr,
        pricingRule: row.isGift === true ? 'UNIT_PRICE' : (isDiscount ? 'DISCOUNT' : 'UNIT_PRICE'),
        discountTenths: isDiscount ? tenths : null,
        isGift: row.isGift ?? false,
        zeroConfirmed: row.zeroConfirmed ?? false,
      });
    }
  }

  if (compiledLines.length === 0 && errors.length === 0) {
    errors.push('请至少添加一款商品并填写数量。');
  }
  if (compiledLines.length > 200) {
    errors.push('单据明细超过 200 条上限，请分单保存。');
  }

  const rawDiscount = draft.orderDiscount.trim();
  const discountMinor = draft.businessType === 'SALE'
    ? (rawDiscount === '' ? null : parseYuanToMinor(rawDiscount))
    : parseYuanToMinor(rawDiscount === '' ? '0' : rawDiscount);
  const hasNegLine = compiledLines.some(l => l.quantity.startsWith('-'));
  if (draft.businessType === 'SALE' && rawDiscount === '') {
    errors.push('请填写抹零金额（无抹零请填 0）。');
  } else if (discountMinor === null) {
    errors.push('抹零金额格式无效（最多两位小数）。');
  } else if (!draft.historicalSaleOrigin && draft.businessType !== 'SALE' && discountMinor !== 0n) {
    errors.push('退货单不支持抹零，请保持为 0。');
  } else if (!draft.historicalSaleOrigin && hasNegLine && discountMinor !== 0n) {
    errors.push(mixedSalesDiscountNotice);
  }

  const money = computeSalesMatrixMoney({
    businessType: draft.businessType,
    orderDiscount: draft.orderDiscount,
    rows: draft.rows.map(r => ({ ...r, key: r.id })),
    settlements: draft.settlements,
    settlementFactsMissing: draft.settlementFactsMissing,
    preservesHistoricalSale: Boolean(draft.historicalSaleOrigin),
  });
  const requiresPayment = isOperationalSalesperson && !draft.settlementFactsMissing && (money === null || money.netDueMinor !== 0n);
  if (requiresPayment && (draft.settlements.length === 0 || draft.settlements.every(r => r.amount.trim() === ''))) {
    errors.push('请填写实际收退款金额。');
  } else if (!isOperationalSalesperson && !draft.settlementFactsMissing && isNonRetailCustomer(draft.customer)
    && (money === null || money.netDueMinor !== 0n)
    && (draft.settlements.length === 0 || draft.settlements.every(r => r.amount.trim() === ''))) {
    errors.push('请填写收款金额，或勾选「本单挂账」。');
  }

  const isZeroNet = money !== null && money.netDueMinor === 0n;
  const compiledSettlements: NativeSalesSaveProposal['settlements'][number][] = [];
  draft.settlements.forEach((row, index) => {
    const label = `第 ${index + 1} 笔${row.direction === 'REFUND' ? '退款' : '收款'}`;
    if (!row.method && !row.account && row.amount.trim() === '' && (row.direction === 'RECEIVE' || draft.businessType === 'RETURN')) return;
    const isRetained = originalSettlementIds.has(row.key);
    if (isZeroNet && !isRetained && row.amount.trim() === '') return;
    if (isExplicitZeroSettlementRow(row)) {
      if (requiresPayment) {
        errors.push(`${label}：请填写实际收退款金额。`);
        return;
      }
      if (!(isRetained && row.account)) return;
    }
    if (!row.account || (!row.method && !isRetained)) {
      errors.push(`${label}：请选择完整的支付方式和资金账户。`);
      return;
    }
    if (row.account.paymentMethodId !== (row.method?.id ?? null)) {
      errors.push(`${label}：资金账户和支付方式不匹配，请重新选择。`);
      return;
    }
    const amt = parseYuanToMinor(row.amount);
    if (amt === null) {
      errors.push(`${label}：请填写有效金额（最多两位小数）。`);
      return;
    }
    compiledSettlements.push({
      existingSettlementId: isRetained ? row.key : null,
      paymentAccountId: row.account.id,
      paymentMethodId: row.method?.id ?? null,
      direction: row.direction,
      amount: formatMinorToYuan(amt),
    });
  });

  if (errors.length > 0 || !draft.hall || !draft.customer || !draft.warehouse || discountMinor === null) {
    return { ok: false, errors, notice: '请先修正标红提示后再保存。' };
  }

  const noteValue = salesId !== null && draft.note === (originalNote ?? '')
    ? originalNote
    : (draft.note === '' ? null : draft.note);

  try {
    const proposal = parseNativeSalesSaveProposal({
      salesId,
      businessType: draft.businessType,
      businessDate: draft.businessDate,
      note: noteValue,
      hallId: draft.hall.id,
      customerId: draft.customer.id,
      salespersonId: draft.salesperson?.id ?? null,
      warehouseId: draft.warehouse.id,
      orderDiscount: formatMinorToYuan(discountMinor),
      lines: compiledLines,
      settlements: compiledSettlements,
    });
    return { ok: true, proposal };
  } catch {
    const msg = '部分填写内容不合要求，请核对商品单价、抹零金额（不超过商品总额）及收退款信息后再保存。';
    return { ok: false, errors: [msg], notice: msg };
  }
}
