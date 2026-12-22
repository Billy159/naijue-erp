import { salesDocumentOutput } from '../../../components/document-output-contracts.ts';
import { createDocumentWorkbook } from '../../../components/workbook-export.ts';
import { SalesCommandError } from '../../../sales/commands/contracts.ts';
import { salesInputMoney } from '../../../sales/commands/form-model.ts';
import type { SalesDetailDto } from '../../../sales/contracts.ts';
import type { SalesHeaderFieldErrors, SalesSkuRowError } from './SalesEditableBodyV2.tsx';
import {
  computeSalesMatrixMoney,
  formatMinorToYuan,
  hasNegativeSalesDealPriceMismatch,
  isExplicitZeroSettlementRow,
  isNonRetailCustomer,
  parseYuanToMinor,
  resolveSalesRowPriceDisplay,
  salesRowNeedsZeroConfirmation,
  type SalesBelowMinimumItem,
  type SalesRoleCapabilities,
} from './sales-v2-core.ts';
import type { SalesMatrixDraft, SalesMatrixDraftRow } from './session.ts';

export interface SalesStockSnapshot {
  readonly warehouseId: string;
  readonly allowNegativeStock: boolean;
  readonly balances: Readonly<Record<string, string>>;
}

export interface SalesStockCellInfo {
  readonly currentStock: string;
  readonly afterStock: string | null;
  readonly isZeroOrNegative: boolean;
  readonly isShortage: boolean;
  readonly blocking: boolean;
}

export interface SalesNegativeStockModalState {
  readonly allowNegativeStock: boolean;
  readonly warehouseName: string;
  readonly salesId: string;
  readonly version: number;
  readonly wasCreate: boolean;
  readonly items: readonly {
    readonly skuId: string;
    readonly code: string;
    readonly name: string;
    readonly spec: string;
    readonly currentQuantity: string;
    readonly outQuantity: string;
    readonly afterQuantity: string;
  }[];
}

export function downloadSalesWorkbook(detail: SalesDetailDto): void {
  const bytes = createDocumentWorkbook(salesDocumentOutput(detail));
  const safeNo = detail.document.header.number.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').slice(0, 100);
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  try {
    const link = document.createElement('a');
    link.href = url;
    link.download = `销货单-${safeNo}-v${detail.document.header.version}.xlsx`;
    link.hidden = true;
    document.body.append(link);
    link.click();
    link.remove();
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

export function findBelowMinimumDetailLines(detail: SalesDetailDto): readonly SalesBelowMinimumItem[] {
  const out: SalesBelowMinimumItem[] = [];
  for (const line of detail.document.lines) {
    const qty = BigInt(line.quantity);
    if (line.isGift === true || qty <= 0n) continue;
    const minRaw = detail.lineMinimumPrices?.[line.id];
    if (!minRaw) continue;
    const minMinor = parseYuanToMinor(minRaw);
    if (minMinor === null) continue;
    const dealMinor = BigInt(line.dealPrice);
    const allocatedMinor = line.allocatedDiscount ? BigInt(line.allocatedDiscount) : 0n;
    const netLineAmount = BigInt(line.lineAmount) - allocatedMinor;
    const directBelow = dealMinor < minMinor;
    const afterDiscountBelow = !directBelow && netLineAmount < minMinor * qty;
    if (directBelow || afterDiscountBelow) {
      const code = line.snapshot.productCode ?? '';
      const name = line.snapshot.productName ?? '';
      const spec = [line.snapshot.colorName, line.snapshot.fitName, line.snapshot.sizeName].filter(Boolean).join(' · ');
      const title = `${code} ${name}`.trim();
      const shownMinor = directBelow ? dealMinor : netLineAmount / qty;
      out.push({
        rowKey: line.id,
        productCode: code,
        productName: name,
        ...(spec ? { specLabel: spec } : {}),
        productLabel: spec ? `${title}（${spec}）` : title,
        dealPrice: salesInputMoney(shownMinor.toString()),
        minimumPrice: minRaw,
        diffAmount: formatMinorToYuan(minMinor - shownMinor),
        ...(afterDiscountBelow ? { afterOrderDiscount: true } : {}),
      });
    }
  }
  return out;
}

function buildSalesStockCells(
  entries: readonly { readonly key: string; readonly skuId: string; readonly qty: bigint | null }[],
  stockSnap: SalesStockSnapshot,
  blockingOnShortage: boolean,
): Readonly<Record<string, SalesStockCellInfo>> | undefined {
  const netDeltaBySku = new Map<string, bigint>();
  for (const item of entries) {
    if (item.qty !== null) netDeltaBySku.set(item.skuId, (netDeltaBySku.get(item.skuId) ?? 0n) - item.qty);
  }
  const cells: Record<string, SalesStockCellInfo> = {};
  for (const item of entries) {
    const curStr = stockSnap.balances[item.skuId];
    if (curStr === undefined) continue;
    const cur = BigInt(curStr);
    const netDelta = item.qty !== null ? (netDeltaBySku.get(item.skuId) ?? 0n) : null;
    const after = netDelta !== null ? cur + netDelta : null;
    const isShortage = item.qty !== null && item.qty > 0n && netDelta !== null && netDelta < 0n && after !== null && after < 0n;
    cells[item.key] = {
      currentStock: curStr,
      afterStock: after !== null ? after.toString() : null,
      isZeroOrNegative: cur <= 0n,
      isShortage,
      blocking: isShortage && blockingOnShortage,
    };
  }
  return Object.keys(cells).length > 0 ? cells : undefined;
}

export function computeSalesMatrixStockCells(
  rows: readonly SalesMatrixDraftRow[],
  stockSnap: SalesStockSnapshot,
  blockingOnShortage = false,
): Readonly<Record<string, SalesStockCellInfo>> | undefined {
  const entries: { readonly key: string; readonly skuId: string; readonly qty: bigint | null }[] = [];
  for (const row of rows) {
    const sizeId = row.size?.id ?? null;
    const sku = row.color && row.fit && row.size
      ? row.skus.find(s => s.colorId === row.color!.id && s.fitId === row.fit!.id && s.sizeId === row.size!.id) ?? null
      : null;
    const skuId = sku?.id ?? (sizeId ? row.sourceLineBySize[sizeId]?.skuId ?? null : null);
    if (!skuId) continue;
    const rawQty = (sizeId ? row.sizeQuantities[sizeId] : row.pendingQty)?.trim() ?? '';
    entries.push({ key: row.id, skuId, qty: /^-?[1-9]\d*$/.test(rawQty) ? BigInt(rawQty) : null });
  }
  return buildSalesStockCells(entries, stockSnap, blockingOnShortage);
}

export function computeSalesDetailStockCells(
  lines: SalesDetailDto['document']['lines'],
  stockSnap: SalesStockSnapshot,
  blockingOnShortage = false,
): Readonly<Record<string, SalesStockCellInfo>> | undefined {
  return buildSalesStockCells(
    lines.map(line => ({ key: line.id, skuId: line.skuId, qty: BigInt(line.quantity) })),
    stockSnap,
    blockingOnShortage,
  );
}

export function countShortageStockCells(cells: Readonly<Record<string, SalesStockCellInfo>> | undefined): number {
  return cells ? Object.values(cells).filter(info => info.isShortage).length : 0;
}

export function parseSalesNegativeStockError(input: {
  readonly err: unknown;
  readonly target: { readonly salesId: string; readonly version: number; readonly wasCreate: boolean };
  readonly detailRef: SalesDetailDto | null;
  readonly matrixRows: readonly SalesMatrixDraftRow[];
  readonly fallbackWarehouseName: string;
}): {
  readonly modal: SalesNegativeStockModalState;
  readonly stockUpdate: { readonly warehouseId: string; readonly allowNegativeStock: boolean; readonly balances: Readonly<Record<string, string>> } | null;
} | null {
  const { err, target, detailRef, matrixRows, fallbackWarehouseName } = input;
  if (!(err instanceof SalesCommandError)) return null;
  if (err.code !== 'INSUFFICIENT_STOCK' && err.code !== 'NEGATIVE_STOCK_CONFIRMATION_REQUIRED') return null;
  const diag = err.negativeStock;
  const allowNegativeStock = diag ? diag.allowNegativeStock : err.code === 'NEGATIVE_STOCK_CONFIRMATION_REQUIRED';
  const infoBySku = new Map<string, { readonly code: string; readonly name: string; readonly spec: string }>();
  for (const line of detailRef?.document.lines ?? []) {
    infoBySku.set(line.skuId, {
      code: line.snapshot.productCode ?? '',
      name: line.snapshot.productName ?? '',
      spec: [line.snapshot.colorName, line.snapshot.fitName, line.snapshot.sizeName].filter(Boolean).join(' · '),
    });
  }
  for (const row of matrixRows) {
    const sku = row.color && row.fit && row.size
      ? row.skus.find(s => s.colorId === row.color!.id && s.fitId === row.fit!.id && s.sizeId === row.size!.id) ?? null
      : null;
    const skuId = sku?.id ?? (row.size ? row.sourceLineBySize[row.size.id]?.skuId ?? null : null);
    if (skuId && !infoBySku.has(skuId)) {
      infoBySku.set(skuId, {
        code: row.product.code,
        name: row.product.name,
        spec: [row.color?.name, row.fit?.name, row.size?.name].filter(Boolean).join(' · '),
      });
    }
  }
  const shortages = diag?.shortages ?? [];
  let stockUpdate: { readonly warehouseId: string; readonly allowNegativeStock: boolean; readonly balances: Readonly<Record<string, string>> } | null = null;
  if (shortages.length > 0) {
    const balances: Record<string, string> = {};
    for (const s of shortages) balances[s.skuId] = s.currentQuantity;
    stockUpdate = { warehouseId: shortages[0]!.warehouseId, allowNegativeStock, balances };
  }
  const warehouseName = detailRef?.referenceNames.warehouseName ?? fallbackWarehouseName;
  return {
    stockUpdate,
    modal: {
      allowNegativeStock,
      warehouseName,
      salesId: target.salesId,
      version: target.version,
      wasCreate: target.wasCreate,
      items: shortages.map(s => {
        const info = infoBySku.get(s.skuId);
        return {
          skuId: s.skuId,
          code: info?.code || s.skuId,
          name: info?.name ?? '',
          spec: info?.spec ?? '',
          currentQuantity: s.currentQuantity,
          outQuantity: s.deltaQuantity.startsWith('-') ? s.deltaQuantity.slice(1) : s.deltaQuantity,
          afterQuantity: s.afterQuantity,
        };
      }),
    },
  };
}

export function validateSalesMatrixDraftForSave(
  draft: SalesMatrixDraft,
  seeded: boolean,
  caps: SalesRoleCapabilities,
): {
  readonly ok: boolean;
  readonly fieldErrors?: SalesHeaderFieldErrors;
  readonly rowErrors?: Record<string, SalesSkuRowError>;
  readonly notice?: string;
} {
  const fErr: SalesHeaderFieldErrors = {};
  const rErr: Record<string, SalesSkuRowError> = {};

  if (!draft.hall) fErr.hall = '请选择营业厅';
  if (!draft.salesperson && !seeded) fErr.salesperson = '请选择营业员';
  if (!draft.customer) fErr.customer = '请选择客户';
  if (!draft.warehouse) fErr.warehouse = '请选择出库仓';
  if (draft.businessType === 'SALE') {
    const rawDisc = draft.orderDiscount.trim();
    const parsedDisc = rawDisc === '' ? null : parseYuanToMinor(rawDisc);
    if (rawDisc === '') {
      fErr.orderDiscount = '请填写抹零';
    } else if (parsedDisc === null) {
      fErr.orderDiscount = '格式无效';
    } else if (
      !draft.historicalSaleOrigin
      && parsedDisc !== 0n
      && draft.rows.some(r => Object.values(r.sizeQuantities).some(v => v.trim().startsWith('-')))
    ) {
      fErr.orderDiscount = '负数单需为0';
    }
  }

  for (const row of draft.rows) {
    if (!row.product.sizeGroupId) {
      return {
        ok: false,
        notice: `商品「${row.product.code} ${row.product.name}」未配置尺码组，请先删除后再保存。`,
      };
    }
    const err: { color?: string; fit?: string; size?: string; qty?: string; dealPrice?: string } = {};
    if (!row.color) err.color = '请选择颜色';
    if (!row.fit) err.fit = '请选择版型';
    const hasQty = Object.values(row.sizeQuantities).some(v => /^-?[1-9]\d{0,18}$/.test(v.trim()));
    if (!row.size && !hasQty) err.size = '请选择尺码';
    else if (!hasQty) err.qty = '请填写数量';
    const { dealMinor } = resolveSalesRowPriceDisplay(row);
    if (hasNegativeSalesDealPriceMismatch(row)) {
      err.dealPrice = '退货请先将数量改为负数';
    } else if (row.isGift !== true && dealMinor === null) {
      err.dealPrice = '请填写单价';
    } else if (salesRowNeedsZeroConfirmation(row)) {
      err.dealPrice = '请确认0元或设赠品';
    }
    if (Object.keys(err).length > 0) rErr[row.id] = err;
  }

  const money = computeSalesMatrixMoney({
    businessType: draft.businessType,
    orderDiscount: draft.orderDiscount,
    rows: draft.rows.map(r => ({ ...r, key: r.id })),
    settlements: draft.settlements,
    settlementFactsMissing: draft.settlementFactsMissing,
    preservesHistoricalSale: Boolean(draft.historicalSaleOrigin),
  });
  const requiresSalespersonPayment = caps.disallowZeroCreditSale && (money === null || money.netDueMinor !== 0n);
  const requiresNonRetailDeclaration = !caps.disallowZeroCreditSale
    && !draft.settlementFactsMissing
    && isNonRetailCustomer(draft.customer)
    && (money === null || money.netDueMinor !== 0n);
  const allSettlementsEmpty = draft.settlements.length === 0 || draft.settlements.every(s => !s.method && !s.account && s.amount.trim() === '');
  const isZeroNet = money !== null && money.netDueMinor === 0n;
  const hasSettlementErr = draft.settlements.some(s => {
    if (!s.method && !s.account && s.amount.trim() === '' && (s.direction === 'RECEIVE' || draft.businessType === 'RETURN')) return false;
    if (isZeroNet && s.amount.trim() === '') return false;
    if (isExplicitZeroSettlementRow(s)) return requiresSalespersonPayment;
    return !s.method || !s.account || parseYuanToMinor(s.amount) === null;
  });
  const canShowCreditHint = !caps.disallowZeroCreditSale && isNonRetailCustomer(draft.customer) && !draft.isCutoffHistory;
  const creditActionHint = draft.businessType === 'RETURN' ? '不退款（冲抵余额）' : '本单挂账';
  const settleActionLabel = draft.businessType === 'RETURN' ? '退款' : '收款';
  if (hasSettlementErr || (requiresSalespersonPayment && allSettlementsEmpty)) {
    fErr.settlement = canShowCreditHint
      ? `请补全支付方式、账户与金额，或勾选「${creditActionHint}」`
      : `请补全支付方式、账户与实${settleActionLabel}金额`;
  } else if (requiresNonRetailDeclaration && allSettlementsEmpty) {
    fErr.settlement = `请填写${settleActionLabel}信息，或勾选「${creditActionHint}」`;
  }

  if (Object.keys(fErr).length > 0 || Object.keys(rErr).length > 0) {
    return { ok: false, fieldErrors: fErr, rowErrors: rErr };
  }
  if (draft.rows.length === 0) {
    return { ok: false, fieldErrors: fErr, rowErrors: rErr, notice: '请至少添加一款商品并填写数量。' };
  }
  return { ok: true, fieldErrors: fErr, rowErrors: rErr };
}
