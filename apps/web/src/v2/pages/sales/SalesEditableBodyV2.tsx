import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { CurrentFormProduct } from '../../../../../../packages/application/src/current-form-ports.ts';
import type { DictionarySizeGroup } from '../../../../../../packages/application/src/dictionary-read-ports.ts';
import { entityId } from '../../../../../../packages/domain/src/values.ts';
import type { AuthenticationPrincipal } from '../../../authentication/contracts.ts';
import { documentSpecOptions } from '../../../current-form/document-fit-default.ts';
import type { ProductReadOnlyReader } from '../../../inventory/product-contracts.ts';
import { canViewProductSupplier, canViewProductYear } from '../../../products/product-supplier-visibility.ts';
import type { SalesDetailDto } from '../../../sales/contracts.ts';
import { salesDraftCategories } from '../../../documents/sales-detail-summary.ts';
import { HttpQueryError } from '../../../transport/http-query.ts';
import {
  UiAlertBar,
  UiButton,
  UiCellLink,
  UiProductPicker,
  UiStatusTag,
  type ProductChoice,
  type UiProductSearchPageResult,
} from '../../ui/index.ts';
import { groupSalesRetouchedImages } from './adapters.ts';
import { readCatalogProductDetailFast, useCatalogBootstrapSnapshot } from '../../ui/use-catalog-bootstrap.ts';
import { SalesEditableHeaderMetaV2, type SalesHeaderFieldErrors } from './SalesEditableHeaderMetaV2.tsx';
import { SalesEditableRowModalsV2, type SalesSpecMergePrompt } from './SalesEditableRowModalsV2.tsx';
import type {
  DocumentLabelLineInput as SalesLabelLineInput,
  DocumentLabelModalRequest as SalesLabelModalRequest,
} from '../labels/DocumentLabelModalHostV2.tsx';
import { SalesMinPriceTd, SalesPriceInputWithPopover, SalesStockTd } from './SalesPriceInputV2.tsx';
import type { SalesViewedProductTarget } from './SalesProductSidePanelV2.tsx';
import { SalesSpecMultiSelectV2 } from './SalesSpecMultiSelectV2.tsx';
import type { SalesStockCellInfo } from './sales-drawer-helpers.ts';
import {
  computeSalesCreditStatus,
  computeSalesMatrixLiveSummary,
  findBelowMinimumMatrixRows,
  formatBalanceText,
  formatSalesTableMoney,
  formatTenthsToDisplay,
  hasNegativeSalesDealPriceMismatch,
  isNonRetailCustomer,
  parseYuanToMinor,
  productReferencePrice,
  resolveSalesRowPriceDisplay,
  salesInputMoney,
  salesRowNeedsZeroConfirmation,
  type SalesLiveMoneySummary,
  type SalesRoleCapabilities,
} from './sales-v2-core.ts';
import {
  getSalesRowQuantity,
  type SalesMatrixDraftRow,
  type V2SalesSession,
} from './session.ts';

export type { SalesHeaderFieldErrors };

export interface SalesSkuRowError {
  readonly color?: string;
  readonly fit?: string;
  readonly size?: string;
  readonly qty?: string;
  readonly dealPrice?: string;
}

export interface SalesEditableFooterStats {
  readonly styles: number;
  readonly money: SalesLiveMoneySummary;
  readonly qtyTotals: {
    readonly outgoingQty: bigint;
    readonly incomingQty: bigint;
    readonly giftQty: bigint;
    readonly netQty: bigint;
  };
  readonly categorySummary?: SalesDetailDto['categorySummary'];
  readonly sizeGroupBlocked: boolean;
  readonly belowMinimumCount: number;
}

function computeImpliedDiscountLabel(dealMinor: bigint | null, refPrice: string | null): string | null {
  if (dealMinor === null || dealMinor < 0n || !refPrice) return null;
  const refMinor = parseYuanToMinor(refPrice);
  if (refMinor === null || refMinor <= 0n) return null;
  const tenths = Number((dealMinor * 100n + refMinor / 2n) / refMinor);
  if (!Number.isFinite(tenths) || tenths < 0 || tenths > 100) return null;
  return `${formatTenthsToDisplay(tenths)}折`;
}

export function SalesEditableBodyV2(p: {
  session: V2SalesSession;
  principal: AuthenticationPrincipal;
  caps: SalesRoleCapabilities;
  productReader: ProductReadOnlyReader;
  denied: (error: HttpQueryError) => void;
  busy: boolean;
  docNumber?: string;
  defaultsLoading?: boolean;
  originalDetail?: SalesDetailDto | null;
  fieldErrors: SalesHeaderFieldErrors;
  rowErrors: Record<string, SalesSkuRowError>;
  onClearFieldError: (key: keyof SalesHeaderFieldErrors) => void;
  onClearRowError: (rowKey: string) => void;
  viewProduct: SalesViewedProductTarget | null;
  onToggleViewProduct: (target: SalesViewedProductTarget) => void;
  onOpenRowLabel: (req: SalesLabelModalRequest) => void;
  onFooterChange: (info: SalesEditableFooterStats) => void;
  stockCellsByRowId?: Readonly<Record<string, SalesStockCellInfo>>;
}) {
  const m = p.session.matrix;
  const state = useSyncExternalStore(m.subscribe, m.getSnapshot, m.getSnapshot);
  const { draft } = state;
  const isReturn = draft.businessType === 'RETURN';
  const hallIdValue = draft.hall?.id ?? null;
  const customerIdValue = draft.customer?.id ?? null;

  const [groups, setGroups] = useState<ReadonlyMap<string, DictionarySizeGroup>>(() => new Map());
  const [groupError, setGroupError] = useState(false);
  const [groupRetry, setGroupRetry] = useState(0);

  const [entryProductMap, setEntryProductMap] = useState<ReadonlyMap<string, CurrentFormProduct>>(() => new Map());
  const entryProductMapRef = useRef(entryProductMap);
  entryProductMapRef.current = entryProductMap;
  const entryInputRef = useRef<HTMLInputElement>(null);
  const [entryPickerResetKey, setEntryPickerResetKey] = useState(0);
  const [inlineScanError, setInlineScanError] = useState('');
  const inlineScanBusyRef = useRef(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const [autoFocusRowId, setAutoFocusRowId] = useState<string | null>(null);

  const [deleting, setDeleting] = useState<{ rowId: string; label: string } | null>(null);
  const [undoRow, setUndoRow] = useState<{ row: SalesMatrixDraftRow; index: number; label: string } | null>(null);
  const [mergePrompt, setMergePrompt] = useState<SalesSpecMergePrompt | null>(null);
  const [zeroConfirmRowId, setZeroConfirmRowId] = useState<string | null>(null);

  useEffect(() => {
    if (!undoRow) return;
    const t = window.setTimeout(() => setUndoRow(null), 5000);
    return () => window.clearTimeout(t);
  }, [undoRow]);

  useEffect(() => {
    if (!autoFocusRowId) return;
    const row = draft.rows.find(r => r.id === autoFocusRowId);
    if (!row || row.phase !== 'ready') return;
    setAutoFocusRowId(null);
    requestAnimationFrame(() => {
      const container = rootRef.current;
      if (!container) return;
      const esc = CSS.escape(row.id);
      if (!row.color) {
        container.querySelector<HTMLElement>(`[data-sales-spec="${esc}:color"] button`)?.focus();
      } else if (!row.fit) {
        container.querySelector<HTMLElement>(`[data-sales-spec="${esc}:fit"] button`)?.focus();
      } else if (!row.size) {
        container.querySelector<HTMLElement>(`[data-sales-spec="${esc}:size"] button`)?.focus();
      } else {
        const qtyInput = container.querySelector<HTMLInputElement>(`input[data-sales-qty="${esc}"]`);
        if (qtyInput && !qtyInput.disabled) {
          qtyInput.focus();
          qtyInput.select();
        }
      }
    });
  }, [autoFocusRowId, draft.rows]);

  useEffect(() => {
    const scope = p.session.scope;
    if (!scope.active) return;
    setEntryProductMap(new Map());
    const ctrl = new AbortController();
    const signal = AbortSignal.any([scope.signal, ctrl.signal]);
    const context = hallIdValue ? { kind: 'SALES' as const, hallId: entityId('hall', hallIdValue) } : { kind: 'SALES_DRAFT' as const };
    const customerId = customerIdValue ? entityId('customer', customerIdValue) : undefined;
    void p.session.current.readProducts({ context, search: '', page: 1, pageSize: 20, ...(customerId ? { customerId } : {}) }, signal)
      .then(res => {
        if (signal.aborted) return;
        setEntryProductMap(prev => {
          const next = new Map(prev);
          for (const item of res.items) next.set(item.id, item);
          return next;
        });
      })
      .catch(err => {
        if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) p.denied(err);
      });
    return () => ctrl.abort();
  }, [p.session.current, p.session.scope, hallIdValue, customerIdValue, p.denied]);

  const groupIdsWanted = JSON.stringify(
    [...new Set(draft.rows.flatMap(r => (r.product.sizeGroupId ? [String(r.product.sizeGroupId)] : [])))].sort(),
  );
  useEffect(() => {
    const requested = JSON.parse(groupIdsWanted) as string[];
    if (!requested.length || requested.every(id => groups.has(id))) {
      setGroupError(false);
      return;
    }
    const ctrl = new AbortController();
    const signal = AbortSignal.any([p.session.scope.signal, ctrl.signal]);
    setGroupError(false);
    void (async () => {
      try {
        const found = new Map(groups);
        for (let page = 1; ; page++) {
          const result = await m.readSizeGroups({ search: '', page, pageSize: 100 }, signal);
          if (signal.aborted) return;
          for (const g of result.items) if (requested.includes(g.id)) found.set(g.id, g);
          if (requested.every(id => found.has(id))) break;
          if (page * 100 >= result.total) throw new Error('GROUP_UNAVAILABLE');
        }
        if (!signal.aborted) setGroups(found);
      } catch (err) {
        if (!signal.aborted) {
          if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) p.denied(err);
          else setGroupError(true);
        }
      }
    })();
    return () => ctrl.abort();
  }, [m, p.session.scope, groupIdsWanted, groupRetry, p.denied]);

  const catalogSnap = useCatalogBootstrapSnapshot(p.session.scope.identity.accountId);
  const showEntrySupplier = canViewProductSupplier(p.session.scope.identity);
  const showEntryYear = canViewProductYear(p.session.scope.identity);

  const searchEntryProductsPage = useCallback(async (term: string, page: number, abortSignal: AbortSignal): Promise<UiProductSearchPageResult> => {
    const signal = AbortSignal.any([p.session.scope.signal, abortSignal]);
    const context = hallIdValue ? { kind: 'SALES' as const, hallId: entityId('hall', hallIdValue) } : { kind: 'SALES_DRAFT' as const };
    const customerId = customerIdValue ? entityId('customer', customerIdValue) : undefined;
    try {
      const res = await p.session.current.readProducts({ context, search: term, page, pageSize: 20, ...(customerId ? { customerId } : {}) }, signal);
      if (signal.aborted) return { ids: [], hasMore: false };
      setEntryProductMap(prev => {
        const next = new Map(prev);
        for (const item of res.items) next.set(item.id, item);
        return next;
      });
      const totalNum = Number(res.exactTotal);
      return {
        ids: res.items.map(item => item.id),
        hasMore: BigInt(page) * 20n < res.exactTotal && res.items.length > 0,
        ...(Number.isSafeInteger(totalNum) ? { total: totalNum } : {}),
      };
    } catch (err) {
      if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) p.denied(err);
      throw err;
    }
  }, [p.session.current, p.session.scope, hallIdValue, customerIdValue, p.denied]);

  const readEntryProductDetail = useCallback(async (id: string, abortSignal: AbortSignal): Promise<ProductChoice> => {
    const signal = AbortSignal.any([p.session.scope.signal, abortSignal]);
    if (catalogSnap) {
      const fast = await readCatalogProductDetailFast(catalogSnap, id, p.productReader, p.session.scope, signal, showEntrySupplier, showEntryYear, groupSalesRetouchedImages);
      if (fast) return fast;
    }
    const req = { parameters: { productId: id }, signal, identity: p.session.scope.identity, routeInstanceId: p.session.scope.routeInstanceId, entityId: id };
    let accessErr: HttpQueryError | null = null;
    const safePart = async <T,>(task: Promise<T>): Promise<T | null> => {
      try { return await task; }
      catch (err) {
        if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind) && !accessErr) accessErr = err;
        return null;
      }
    };
    const [basics, specs, images] = await Promise.all([
      safePart(p.productReader.readProductBasics(req)),
      safePart(p.productReader.readProductSpecifications(req)),
      safePart(p.productReader.readProductImages(req)),
    ]);
    if (accessErr) { p.denied(accessErr); throw accessErr; }
    const cached = entryProductMapRef.current.get(id);
    const code = basics?.code ?? cached?.code ?? id;
    const { flatUrls, groups: photoGroups } = groupSalesRetouchedImages(code, images?.images);
    const attrs: Record<string, string> = {};
    if (showEntryYear) attrs['年份'] = basics?.yearLabel ?? '';
    if (basics?.thickness) attrs['厚薄'] = basics.thickness;
    if (basics?.collarPantsType) attrs['领型 / 裤型'] = basics.collarPantsType;
    return {
      id,
      styleCode: code,
      name: basics?.name ?? cached?.name ?? '',
      systemCode: basics?.systemCode ?? '',
      ...(basics?.categoryLabel ? { category: basics.categoryLabel } : {}),
      ...(basics?.retailPrice ? { retailPrice: basics.retailPrice } : cached?.retailPrice ? { retailPrice: cached.retailPrice } : {}),
      ...(basics?.seasonLabel ? { season: basics.seasonLabel } : {}),
      ...(showEntrySupplier ? { supplier: basics?.supplierLabel ?? '' } : {}),
      ...(specs?.colors?.length ? { colors: specs.colors.map(c => c.label) } : {}),
      ...(specs?.fits?.length ? { fit: specs.fits.map(f => f.label).join(' / ') } : {}),
      ...(flatUrls.length ? { photos: flatUrls } : {}),
      ...(photoGroups.length ? { photoGroups } : {}),
      ...(Object.keys(attrs).length ? { attributes: attrs } : {}),
    };
  }, [catalogSnap, p.productReader, p.session.scope, p.denied, showEntrySupplier, showEntryYear]);

  const entryProductChoices = useMemo<ProductChoice[]>(() => {
    const byId = new Map<string, ProductChoice>();
    for (const prod of entryProductMap.values()) {
      byId.set(prod.id, {
        id: prod.id,
        styleCode: prod.code,
        name: prod.name,
        systemCode: '',
        ...(prod.retailPrice ? { retailPrice: prod.retailPrice } : {}),
      });
    }
    for (const row of draft.rows) {
      if (!byId.has(row.product.id)) {
        byId.set(row.product.id, {
          id: row.product.id,
          styleCode: row.product.code,
          name: row.product.name,
          systemCode: '',
          ...(row.product.retailPrice ? { retailPrice: row.product.retailPrice } : {}),
        });
      }
    }
    return [...byId.values()];
  }, [entryProductMap, draft.rows]);

  const money = useMemo(() => computeSalesMatrixLiveSummary({
    businessType: draft.businessType,
    orderDiscount: draft.orderDiscount,
    rows: draft.rows.map(r => ({ ...r, key: r.id })),
    settlements: draft.settlements,
    settlementFactsMissing: draft.settlementFactsMissing,
    preservesHistoricalSale: Boolean(draft.historicalSaleOrigin),
  }), [draft]);

  const nonRetail = isNonRetailCustomer(draft.customer);
  const creditStatus = useMemo(() => computeSalesCreditStatus(draft.customer, money, draft.isCutoffHistory), [draft.customer, money, draft.isCutoffHistory]);
  const belowMinRows = useMemo(
    () => findBelowMinimumMatrixRows(draft.rows.map(r => ({ ...r, key: r.id })), draft.orderDiscount, draft.businessType),
    [draft.rows, draft.orderDiscount, draft.businessType],
  );
  const belowMinKeySet = useMemo(() => new Set(belowMinRows.map(b => b.rowKey)), [belowMinRows]);
  const showBelowMinWarning = belowMinRows.length > 0 && (p.caps.hideWholesalePrices || !nonRetail);

  const styleCount = useMemo(() => new Set(draft.rows.map(r => r.product.id)).size, [draft.rows]);
  const qtyTotals = useMemo(() => {
    let outgoingQty = 0n;
    let incomingQty = 0n;
    let giftQty = 0n;
    for (const row of draft.rows) {
      for (const raw of Object.values(row.sizeQuantities)) {
        const s = raw.trim();
        if (!/^-?[1-9]\d{0,18}$/.test(s)) continue;
        const q = BigInt(s);
        if (row.isGift === true) giftQty += q;
        else if (q < 0n) incomingQty -= q;
        else outgoingQty += q;
      }
    }
    return { outgoingQty, incomingQty, giftQty, netQty: outgoingQty - incomingQty + giftQty };
  }, [draft.rows]);

  const draftCategorySummary = useMemo<SalesDetailDto['categorySummary'] | undefined>(() => {
    if (isReturn) return undefined;
    if (p.originalDetail?.categorySummary) {
      const origLines = p.originalDetail.document.lines;
      if (origLines.length === draft.rows.length) {
        let sameLines = true;
        for (let i = 0; i < origLines.length; i++) {
          const orig = origLines[i]!;
          const row = draft.rows[i]!;
          const qty = getSalesRowQuantity(row).trim();
          const matchedSku = row.color && row.fit && row.size
            ? row.skus.find(s => s.colorId === row.color!.id && s.fitId === row.fit!.id && s.sizeId === row.size!.id)
            : undefined;
          if (!matchedSku || matchedSku.id !== orig.skuId || qty !== orig.quantity || row.isGift !== orig.isGift) {
            sameLines = false;
            break;
          }
        }
        if (sameLines) return p.originalDetail.categorySummary;
      }
    }
    const flat: { readonly quantity: string; readonly isGift: boolean | null; readonly product: CurrentFormProduct }[] = [];
    for (const row of draft.rows) {
      for (const raw of Object.values(row.sizeQuantities)) {
        const s = raw.trim();
        if (!/^-?[1-9]\d{0,18}$/.test(s)) continue;
        flat.push({ quantity: s, isGift: row.isGift, product: row.product });
      }
    }
    if (!flat.length) return undefined;
    return salesDraftCategories(flat);
  }, [isReturn, p.originalDetail, draft.rows]);

  const sizeGroupUnavailable = groupError;

  useEffect(() => {
    p.onFooterChange({
      styles: styleCount,
      money,
      qtyTotals,
      ...(draftCategorySummary ? { categorySummary: draftCategorySummary } : {}),
      sizeGroupBlocked: sizeGroupUnavailable,
      belowMinimumCount: belowMinRows.length,
    });
  }, [styleCount, money, qtyTotals, draftCategorySummary, sizeGroupUnavailable, belowMinRows.length]);

  const focusDealPriceOrEntry = (rowId: string) => {
    const priceInput = rootRef.current?.querySelector<HTMLInputElement>(`input[data-sales-deal-price="${CSS.escape(rowId)}"]`);
    if (priceInput && !priceInput.disabled) {
      priceInput.focus();
      priceInput.select();
      return;
    }
    entryInputRef.current?.focus();
    entryInputRef.current?.select();
  };

  const buildRowLabelLines = (dr: SalesMatrixDraftRow): SalesLabelLineInput[] => {
    const lines: SalesLabelLineInput[] = [];
    for (const [sizeId, raw] of Object.entries(dr.sizeQuantities)) {
      const s = raw.trim().replace(/^-/, '');
      if (!s || !/^[1-9]\d{0,18}$/.test(s)) continue;
      const sku = dr.color && dr.fit
        ? dr.skus.find(k => k.colorId === dr.color!.id && k.fitId === dr.fit!.id && k.sizeId === sizeId)
        : undefined;
      if (!sku) continue;
      lines.push({
        skuId: sku.id,
        productCode: dr.product.code,
        productName: dr.product.name,
        colorName: dr.color?.name ?? '',
        fitName: dr.fit?.name ?? '',
        sizeName: sku.sizeName,
        quantity: s,
      });
    }
    return lines;
  };

  const handleSpecConfirm = (dr: SalesMatrixDraftRow, kind: 'color' | 'fit' | 'size', nextIds: readonly string[]) => {
    if (!nextIds.length) return;
    p.onClearRowError(dr.id);
    const sg = kind === 'size' && dr.product.sizeGroupId ? groups.get(dr.product.sizeGroupId) : undefined;
    const extraSpecs = sg ? sg.sizes.map(sz => ({ id: sz.id, name: sz.name })) : undefined;
    const res = m.replaceRowSpecsMultiple(dr.id, kind, nextIds, extraSpecs);
    if (res.status === 'needs-merge' && res.nextColor && res.nextFit && res.nextSize) {
      const mergedNextId = kind === 'color' ? res.nextColor.id : kind === 'fit' ? res.nextFit.id : res.nextSize.id;
      setMergePrompt({
        rowId: dr.id,
        kind,
        nextId: mergedNextId,
        productCode: dr.product.code,
        productName: dr.product.name,
        nextColorName: res.nextColor.name,
        nextFitName: res.nextFit.name,
        nextSizeName: res.nextSize.name,
        movingQuantity: res.movingQuantity ?? '0',
      });
      return;
    }
    if (res.status === 'updated' && res.targetRowId) {
      setAutoFocusRowId(res.targetRowId);
    }
  };

  const getSortedSizeChoices = (dr: SalesMatrixDraftRow): { value: string; label: string }[] => {
    const filtered = dr.skus.filter(s =>
      (!dr.color || s.colorId === dr.color.id)
      && (!dr.fit || s.fitId === dr.fit.id),
    );
    const pool = filtered.length ? filtered : dr.skus;
    const byId = new Map<string, string>();
    const sg = dr.product.sizeGroupId ? groups.get(dr.product.sizeGroupId) : undefined;
    const orderById = new Map<string, number>();
    if (sg) {
      sg.sizes.forEach((sz, index) => {
        orderById.set(sz.id, index);
        byId.set(sz.id, sz.name);
      });
    }
    for (const s of pool) if (!byId.has(s.sizeId)) byId.set(s.sizeId, s.sizeName);
    if (dr.size && !byId.has(dr.size.id)) byId.set(dr.size.id, dr.size.name);

    return [...byId.entries()]
      .sort(([idA], [idB]) => (orderById.get(idA) ?? Number.MAX_SAFE_INTEGER) - (orderById.get(idB) ?? Number.MAX_SAFE_INTEGER))
      .map(([value, label]) => ({ value, label }));
  };

  const ungroupedRows = draft.rows.filter(r => !r.product.sizeGroupId);
  const failedSkuRows = draft.rows.filter(r => r.product.sizeGroupId && r.phase === 'error');
  const errorBannerText = [state.notice, state.errors.join('；')].filter(Boolean).join('；');
  const tableDisabled = p.busy || sizeGroupUnavailable;

  return (
    <div ref={rootRef} style={{ display: 'flex', flexDirection: 'column', gap: 10, flex: '1 1 0%', minHeight: 0 }}>
      <SalesEditableHeaderMetaV2
        session={p.session}
        state={state}
        principal={p.principal}
        caps={p.caps}
        denied={p.denied}
        busy={p.busy}
        defaultsLoading={Boolean(p.defaultsLoading)}
        {...(p.originalDetail !== undefined ? { originalDetail: p.originalDetail } : {})}
        fieldErrors={p.fieldErrors}
        onClearFieldError={p.onClearFieldError}
        money={money}
        creditStatus={creditStatus}
        nonRetail={nonRetail}
        extraAlerts={
          <>
            {showBelowMinWarning ? (
              <UiAlertBar tone={p.caps.blockBelowMinimumApprove ? 'danger' : 'warning'} label={p.caps.hideMinimumPrice ? '价格提醒' : '最低售价'}>
                {belowMinRows.map(b => (
                  p.caps.hideMinimumPrice
                    ? `${b.productLabel} ${b.afterOrderDiscount ? '抹零折算价' : '成交价'} ¥${b.dealPrice} 低于销售底价`
                    : `${b.productLabel} ${b.afterOrderDiscount ? '抹零折算价' : '成交价'} ¥${b.dealPrice} 低于最低售价 ¥${b.minimumPrice}`
                )).join('；')}。
                {p.caps.blockBelowMinimumApprove
                  ? '营业员无法审核，可调整价格或先点击「保存」存为草稿，再联系仓库人员、财务或管理员审核。'
                  : '请确认价格无误后再保存或审核。'}
              </UiAlertBar>
            ) : null}
            {creditStatus.overLimit && !p.caps.lockRetailCustomer ? (
              <UiAlertBar tone="warning" label="超出信用额度">
                当前{formatBalanceText(creditStatus.balanceMinor)} + 本单挂账 ¥{salesInputMoney(creditStatus.thisUnpaidMinor.toString())} = 预计总欠款 ¥{salesInputMoney(creditStatus.projectedDebtMinor.toString())}，已超出该客户销售信用额度（¥{salesInputMoney(creditStatus.creditLimitMinor!.toString())}），仍可直接审核，请注意控制应收风险。
              </UiAlertBar>
            ) : null}
            {errorBannerText ? <UiAlertBar tone="danger" label="提示">{errorBannerText}</UiAlertBar> : null}
            {groupError ? (
              <UiAlertBar tone="warning" label="尺码组" actions={<UiButton onClick={() => setGroupRetry(n => n + 1)}>重试</UiButton>}>
                商品尺码组尚未读取完成，当前明细暂不可编辑或审核，请重试加载。
              </UiAlertBar>
            ) : null}
            {ungroupedRows.map(row => (
              <UiAlertBar
                key={row.id}
                tone="warning"
                label="未配尺码组"
                actions={<UiButton disabled={p.busy} onClick={() => m.removeRow(row.id)}>删除该商品</UiButton>}
              >
                {row.product.code} {row.product.name} 未配置尺码组，无法参与销货，请删除后继续保存。
              </UiAlertBar>
            ))}
            {failedSkuRows.map(row => (
              <UiAlertBar
                key={row.id}
                tone="warning"
                label="规格读取失败"
                actions={
                  <>
                    <UiButton disabled={p.busy} onClick={() => void m.retryRowSkus(row.id)}>重试</UiButton>
                    <UiButton disabled={p.busy} onClick={() => m.removeRow(row.id)}>删除</UiButton>
                  </>
                }
              >
                {row.product.code} {row.product.name} 颜色/版型读取失败，可重试或删除重选。
              </UiAlertBar>
            ))}
            {undoRow && !p.busy ? (
              <UiAlertBar
                tone="info"
                label="已删除"
                actions={<UiButton onClick={() => { m.restoreRow(undoRow.row, undoRow.index); setUndoRow(null); }}>撤回</UiButton>}
              >
                已从本单移除「{undoRow.label}」（5 秒内可撤回）
              </UiAlertBar>
            ) : null}
          </>
        }
      />

      <div className="td-stage">
        <div className="td-matrix-pane">
          <div className="td-section-bar">
            <div className="td-section-title">
              <strong>{isReturn ? '退货明细' : '销售明细'} <em className="td-req">*</em></strong>
              {draft.rows.length > 0 ? (
                <span className="td-section-sub">
                  共 {draft.rows.length} 条{draft.warehouse?.name ? ` · 库存按「${draft.warehouse.name}」` : ''}
                </span>
              ) : null}
            </div>
          </div>

          <div className="nj-matrix is-editable sales-sku-wrap">
            <div className="nj-matrix__scroll">
              <table className={`sales-sku-table is-editable${p.caps.hideMinimumPrice ? ' is-no-min-price' : ''}`}>
                <colgroup>
                  <col className="sales-sku-col-product" />
                  <col className="sales-sku-col-color" />
                  <col className="sales-sku-col-fit" />
                  <col className="sales-sku-col-size" />
                  <col className="sales-sku-col-stock" />
                  <col className="sales-sku-col-qty" />
                  <col className="sales-sku-col-ref" />
                  {!p.caps.hideMinimumPrice ? <col className="sales-sku-col-min" /> : null}
                  <col className="sales-sku-col-discount" />
                  <col className="sales-sku-col-price" />
                  <col className="sales-sku-col-amount" />
                  <col className="sales-sku-col-action-ed" />
                </colgroup>
                <thead>
                  <tr>
                    <th>款号 / 商品名称 <em className="td-req">*</em></th>
                    <th>颜色 <em className="td-req">*</em></th>
                    <th>版型 <em className="td-req">*</em></th>
                    <th>尺码 <em className="td-req">*</em></th>
                    <th className="is-right sales-sku-grid-cell">可用库存</th>
                    <th className="is-right sales-sku-grid-cell">数量 <em className="td-req">*</em></th>
                    <th className="is-right sales-sku-grid-cell">零售价</th>
                    {!p.caps.hideMinimumPrice ? <th className="is-right sales-sku-grid-cell sales-sku-ref-head">最低售价</th> : null}
                    <th className="is-right sales-sku-grid-cell">折扣</th>
                    <th className="is-right sales-sku-grid-cell">成交单价 <em className="td-req">*</em></th>
                    <th className="is-right sales-sku-grid-cell">金额</th>
                    <th className="is-center sales-sku-grid-cell">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {draft.rows.map(dr => {
                    const rowErr = p.rowErrors[dr.id];
                    const stockCell = p.stockCellsByRowId?.[dr.id];
                    const stockShort = Boolean(stockCell?.isShortage);
                    const active = p.viewProduct?.rowKey === dr.id;
                    const colorOpts = [...new Map<string, { value: string; label: string }>(
                      documentSpecOptions(dr.skus, 'color', dr).map(s => [s.colorId, { value: s.colorId, label: s.colorName }]),
                    ).values()];
                    if (dr.color && !colorOpts.some(o => o.value === dr.color!.id)) {
                      colorOpts.unshift({ value: dr.color.id, label: dr.color.name });
                    }
                    const fitOpts = [...new Map<string, { value: string; label: string }>(
                      documentSpecOptions(dr.skus, 'fit', dr).map(s => [s.fitId, { value: s.fitId, label: s.fitName }]),
                    ).values()];
                    if (dr.fit && !fitOpts.some(o => o.value === dr.fit!.id)) {
                      fitOpts.unshift({ value: dr.fit.id, label: dr.fit.name });
                    }
                    const sizeOpts = getSortedSizeChoices(dr);

                    const rawQty = getSalesRowQuantity(dr);
                    const qtyClean = rawQty.trim();
                    const qtyNeg = qtyClean.startsWith('-');
                    const qtyValid = /^-?[1-9]\d{0,18}$/.test(qtyClean);

                    const disp = resolveSalesRowPriceDisplay(dr);
                    const priceNeg = dr.isGift !== true && dr.pricingRule !== 'DISCOUNT' && disp.dealPrice.trim().startsWith('-');
                    const negativePriceMismatch = hasNegativeSalesDealPriceMismatch(dr);
                    const dealPriceErrText = rowErr?.dealPrice ?? (negativePriceMismatch ? '退货请先将数量改为负数' : undefined);
                    const refPrice = productReferencePrice(dr.product);
                    const impliedDiscount = dr.pricingRule !== 'DISCOUNT' && dr.isGift !== true
                      ? computeImpliedDiscountLabel(disp.dealMinor, refPrice)
                      : null;

                    const canShowMenu = !p.caps.hideWholesalePrices
                      && nonRetail
                      && dr.isGift !== true
                      && !tableDisabled
                      && ((dr.product.wholesalePrices && dr.product.wholesalePrices.length > 0) || dr.product.lastDealPrice != null);
                    const isHistoryMatch = canShowMenu && dr.product.lastDealPrice != null && disp.dealPrice === dr.product.lastDealPrice;
                    const isBelowMin = showBelowMinWarning && belowMinKeySet.has(dr.id);
                    const needsZero = salesRowNeedsZeroConfirmation(dr);
                    const priceTitleParts: string[] = [];
                    if (isBelowMin) priceTitleParts.push(p.caps.hideMinimumPrice ? '低于销售底价' : `低于最低售价 ¥${dr.product.minimumPrice}`);
                    if (isHistoryMatch && dr.product.lastDealDate) priceTitleParts.push(`客户历史价（${dr.product.lastDealDate}）`);
                    if (refPrice) priceTitleParts.push(`零售价 ¥${refPrice}${disp.discount ? `（${disp.discount}折）` : impliedDiscount ? `（约${impliedDiscount}）` : ''}`);

                    const whLabel = draft.warehouse?.name ?? '当前出库仓';
                    const stockTooltip = !stockCell
                      ? '选齐颜色/版型/尺码并选择出库仓后显示可用库存'
                      : stockCell.isShortage
                        ? `${whLabel}当前库存 ${stockCell.currentStock} 件，审核后预计 ${stockCell.afterStock ?? stockCell.currentStock} 件；${p.caps.restrictSpecialApprove ? '负库存仍可保存草稿，营业员无法负库存审核，请联系仓库人员、财务或管理员审核' : '负库存仍可正常保存草稿，审核时需二次确认'}`
                        : `${whLabel}当前可用库存 ${stockCell.currentStock} 件${stockCell.afterStock !== null ? `，本单后预计 ${stockCell.afterStock} 件` : ''}`;

                    const amtMinor = disp.dealMinor !== null && qtyValid ? BigInt(qtyClean) * disp.dealMinor : null;
                    const labelLines = buildRowLabelLines(dr);

                    return (
                      <tr key={dr.id} className={active ? 'is-active-view' : undefined}>
                        <td className="sales-sku-inline-td">
                          <div className="sales-sku-product-edit">
                            <div className="sales-sku-product-picker-wrap">
                              <UiProductPicker
                                mode="single"
                                variant="inline"
                                allowDisabledSelection={false}
                                placeholder="搜索款号 / 名称"
                                disabled={tableDisabled}
                                products={entryProductChoices}
                                searchPage={searchEntryProductsPage}
                                readDetail={readEntryProductDetail}
                                historyKey={`nj.erp.sales.entryProducts:${p.principal.accountId}`}
                                value={[dr.product.id]}
                                onChange={ids => {
                                  const nextId = ids[0];
                                  if (!nextId) {
                                    const hasQty = Object.values(dr.sizeQuantities).some(v => v.trim() !== '');
                                    if (hasQty) {
                                      setDeleting({
                                        rowId: dr.id,
                                        label: [dr.product.code, dr.product.name, dr.color?.name, dr.fit?.name, dr.size?.name].filter(Boolean).join(' / '),
                                      });
                                    } else {
                                      p.onClearRowError(dr.id);
                                      m.removeRow(dr.id);
                                    }
                                    return;
                                  }
                                  if (nextId === dr.product.id) return;
                                  const found = entryProductMap.get(nextId);
                                  if (!found) return;
                                  p.onClearRowError(dr.id);
                                  void m.replaceRowProduct(dr.id, found).then(res => {
                                    if (res.ok && res.rowId) setAutoFocusRowId(res.rowId);
                                  });
                                }}
                              />
                            </div>
                            {dr.isGift === true ? <UiStatusTag tone="info" label="赠品" className="sales-sku-gift-badge" /> : null}
                          </div>
                        </td>

                        <td className={`sales-sku-inline-td${rowErr?.color ? ' nj-mx-cell-err' : ''}`}>
                          <div
                            data-sales-spec={`${dr.id}:color`}
                            className={`nj-field-err-wrap${rowErr?.color ? ' is-field-error' : ''}`}
                          >
                            <SalesSpecMultiSelectV2
                              ariaLabel={`${dr.product.code} 颜色`}
                              title="选择颜色"
                              placeholder="颜色"
                              value={dr.color?.id ?? ''}
                              {...(dr.color?.name ? { displayLabel: dr.color.name } : {})}
                              disabled={tableDisabled || dr.phase !== 'ready'}
                              options={colorOpts}
                              onConfirm={ids => handleSpecConfirm(dr, 'color', ids)}
                            />
                            {rowErr?.color ? <span className="nj-err-bubble nj-err-bubble--bottom" role="alert">{rowErr.color}</span> : null}
                          </div>
                        </td>

                        <td className={`sales-sku-inline-td${rowErr?.fit ? ' nj-mx-cell-err' : ''}`}>
                          <div
                            data-sales-spec={`${dr.id}:fit`}
                            className={`nj-field-err-wrap${rowErr?.fit ? ' is-field-error' : ''}`}
                          >
                            <SalesSpecMultiSelectV2
                              ariaLabel={`${dr.product.code} 版型`}
                              title="选择版型"
                              placeholder="版型"
                              value={dr.fit?.id ?? ''}
                              {...(dr.fit?.name ? { displayLabel: dr.fit.name } : {})}
                              disabled={tableDisabled || dr.phase !== 'ready'}
                              options={fitOpts}
                              onConfirm={ids => handleSpecConfirm(dr, 'fit', ids)}
                            />
                            {rowErr?.fit ? <span className="nj-err-bubble nj-err-bubble--bottom" role="alert">{rowErr.fit}</span> : null}
                          </div>
                        </td>

                        <td className={`sales-sku-inline-td${rowErr?.size ? ' nj-mx-cell-err' : ''}`}>
                          <div
                            data-sales-spec={`${dr.id}:size`}
                            className={`nj-field-err-wrap${rowErr?.size ? ' is-field-error' : ''}`}
                          >
                            <SalesSpecMultiSelectV2
                              ariaLabel={`${dr.product.code} 尺码`}
                              title="选择尺码"
                              placeholder="尺码"
                              value={dr.size?.id ?? ''}
                              {...(dr.size?.name ? { displayLabel: dr.size.name } : {})}
                              disabled={tableDisabled || dr.phase !== 'ready'}
                              options={sizeOpts}
                              onConfirm={ids => handleSpecConfirm(dr, 'size', ids)}
                            />
                            {rowErr?.size ? <span className="nj-err-bubble nj-err-bubble--bottom" role="alert">{rowErr.size}</span> : null}
                          </div>
                        </td>

                        <SalesStockTd {...(stockCell ? { cell: stockCell } : {})} title={stockTooltip} />

                        <td className={`sales-sku-input-td sales-sku-grid-cell${rowErr?.qty ? ' nj-mx-cell-err' : ''}`}>
                          <div className={`nj-field-err-wrap${rowErr?.qty ? ' is-field-error' : ''}`}>
                            <input
                              type="text"
                              inputMode="numeric"
                              data-sales-qty={dr.id}
                              aria-label={`${dr.product.code} 数量`}
                              title={stockShort ? stockTooltip : undefined}
                              className={`sales-sku-input${qtyNeg ? ' is-negative' : ''}${rowErr?.qty || stockCell?.blocking ? ' is-danger' : stockShort ? ' is-warn' : ''}`}
                              placeholder={isReturn ? '-1' : '1'}
                              value={rawQty}
                              disabled={tableDisabled || dr.phase !== 'ready'}
                              onFocus={e => e.currentTarget.select()}
                              onKeyDown={e => {
                                if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                                  e.preventDefault();
                                  focusDealPriceOrEntry(dr.id);
                                }
                              }}
                              onChange={e => {
                                p.onClearRowError(dr.id);
                                m.setRowQuantity(dr.id, e.target.value);
                              }}
                            />
                            {rowErr?.qty ? <span className="nj-err-bubble nj-err-bubble--bottom nj-err-bubble--right" role="alert">{rowErr.qty}</span> : null}
                          </div>
                        </td>

                        <td className="is-right nj-tabular sales-sku-grid-cell">
                          <span className="sales-mx-ref-val">
                            {(() => {
                              if (!refPrice) return '—';
                              const refMinor = parseYuanToMinor(refPrice);
                              return refMinor !== null ? formatSalesTableMoney(refMinor) : refPrice;
                            })()}
                          </span>
                        </td>

                        {!p.caps.hideMinimumPrice ? (
                          <SalesMinPriceTd isGift={dr.isGift === true} rawMinPrice={dr.product.minimumPrice ?? null} isBelowMin={isBelowMin} danger={p.caps.blockBelowMinimumApprove} />
                        ) : null}

                        <td className="sales-sku-input-td is-right sales-sku-grid-cell">
                          {dr.isGift === true ? (
                            <span className="sales-mx-ref-val sales-sku-static-pad">—</span>
                          ) : (
                            <input
                              type="text"
                              inputMode="decimal"
                              className={`sales-sku-input${impliedDiscount && !disp.discount ? ' has-computed-placeholder' : ''}`}
                              aria-label={`${dr.product.code} 折扣`}
                              placeholder={impliedDiscount ?? '折'}
                              title={impliedDiscount ? `当前约 ${impliedDiscount}，可直接输入折扣重算单价` : '输入 0～10 折按零售价计算'}
                              value={disp.discount}
                              disabled={tableDisabled}
                              onFocus={e => e.currentTarget.select()}
                              onKeyDown={e => {
                                if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                                  e.preventDefault();
                                  focusDealPriceOrEntry(dr.id);
                                }
                              }}
                              onChange={e => {
                                p.onClearRowError(dr.id);
                                m.updateRowPricing(dr.id, { pricingRule: 'DISCOUNT', discount: e.target.value, zeroConfirmed: false });
                              }}
                            />
                          )}
                        </td>

                        <td className={`sales-sku-input-td sales-sku-grid-cell${dealPriceErrText ? ' nj-mx-cell-err' : ''}`}>
                          <div className={`nj-field-err-wrap${dealPriceErrText ? ' is-field-error' : ''}`}>
                            <div className="sales-sku-price-cell">
                              {dr.isGift === true ? (
                                <span className="sales-mx-ref-val sales-sku-static-pad">0.00</span>
                              ) : (
                                <SalesPriceInputWithPopover
                                  product={dr.product}
                                  value={disp.dealPrice}
                                  placeholder=""
                                  ariaLabel={`${dr.product.code} 成交单价`}
                                  {...(priceTitleParts.length ? { title: priceTitleParts.join(' · ') } : {})}
                                  dataRowId={dr.id}
                                  className={`sales-sku-input${dealPriceErrText || (isBelowMin && p.caps.blockBelowMinimumApprove) ? ' is-danger' : isBelowMin ? ' is-warn' : priceNeg ? ' is-negative' : ''}`}
                                  disabled={tableDisabled}
                                  canShowMenu={canShowMenu}
                                  historyLabel={isHistoryMatch ? (dr.product.lastDealDate ? `历史价 ${dr.product.lastDealDate}` : '历史价') : null}
                                  onChange={val => {
                                    p.onClearRowError(dr.id);
                                    m.updateRowPricing(dr.id, { dealPrice: val, pricingRule: 'UNIT_PRICE', zeroConfirmed: false });
                                  }}
                                  onPickPrice={price => {
                                    p.onClearRowError(dr.id);
                                    m.updateRowPricing(dr.id, { dealPrice: price, pricingRule: 'UNIT_PRICE', zeroConfirmed: false });
                                  }}
                                  onEnter={() => {
                                    entryInputRef.current?.focus();
                                    entryInputRef.current?.select();
                                  }}
                                />
                              )}
                              {needsZero && !tableDisabled ? (
                                <UiCellLink
                                  title="点击确认按 0 元普通商品销售"
                                  onClick={() => setZeroConfirmRowId(dr.id)}
                                >
                                  确认0元
                                </UiCellLink>
                              ) : null}
                            </div>
                            {dealPriceErrText ? (
                              <span className="nj-err-bubble nj-err-bubble--bottom nj-err-bubble--right" role="alert">{dealPriceErrText}</span>
                            ) : null}
                          </div>
                        </td>

                        <td className="is-right nj-tabular sales-sku-grid-cell">
                          {amtMinor !== null ? (
                            <span className={`sales-mx-amt-val${amtMinor < 0n ? ' is-negative' : ''}`}>
                              {formatSalesTableMoney(amtMinor)}
                            </span>
                          ) : (
                            <span className="nj-muted">—</span>
                          )}
                        </td>

                        <td className="is-center sales-sku-grid-cell">
                          <div className="nj-mx-row-actions">
                            <button
                              type="button"
                              className="nj-mx-link"
                              onClick={() => p.onToggleViewProduct({
                                rowKey: dr.id,
                                productId: dr.product.id,
                                code: dr.product.code,
                                name: dr.product.name,
                              })}
                            >
                              查看
                            </button>
                            <button
                              type="button"
                              className="nj-mx-link"
                              disabled={p.busy}
                              aria-pressed={dr.isGift === true}
                              onClick={() => m.updateRowPricing(dr.id, { isGift: !dr.isGift, zeroConfirmed: false })}
                            >
                              {dr.isGift === true ? '撤赠' : '赠品'}
                            </button>
                            {p.caps.canPrintLabels ? (
                              <button
                                type="button"
                                className="nj-mx-link"
                                disabled={p.busy || labelLines.length === 0}
                                title={labelLines.length === 0 ? '选好规格与有效数量后即可打印吊牌' : '打印吊牌'}
                                onClick={() => p.onOpenRowLabel({
                                  kind: 'row',
                                  title: `${dr.product.code} ${dr.color?.name ?? ''}/${dr.fit?.name ?? ''}/${dr.size?.name ?? ''}`,
                                  sessionScope: dr.id,
                                  lines: labelLines,
                                })}
                              >
                                吊牌
                              </button>
                            ) : null}
                            <button
                              type="button"
                              className="nj-mx-link nj-mx-link--danger"
                              disabled={p.busy}
                              onClick={() => {
                                const hasQty = Object.values(dr.sizeQuantities).some(v => v.trim() !== '');
                                if (hasQty) {
                                  setDeleting({
                                    rowId: dr.id,
                                    label: [dr.product.code, dr.product.name, dr.color?.name, dr.fit?.name, dr.size?.name].filter(Boolean).join(' / '),
                                  });
                                } else {
                                  p.onClearRowError(dr.id);
                                  m.removeRow(dr.id);
                                }
                              }}
                            >
                              删除
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}

                  <tr className="nj-mx-entry-tr">
                    <td
                      colSpan={4}
                      className="nj-mx-entry-cell sales-entry-cell"
                      onInputCapture={() => { if (inlineScanError) setInlineScanError(''); }}
                      onKeyDownCapture={e => {
                        if (e.key !== 'Enter' || e.nativeEvent.isComposing || e.keyCode === 229 || tableDisabled) return;
                        if (inlineScanBusyRef.current) {
                          e.preventDefault();
                          e.stopPropagation();
                          return;
                        }
                        const raw = entryInputRef.current?.value.trim() ?? '';
                        if (raw.length < 4) return;
                        const lower = raw.toLowerCase();
                        const exactProduct = [...entryProductMap.values()].find(item => item.code.toLowerCase() === lower);
                        if (exactProduct) return;
                        const hasOpenMatch = Boolean(document.querySelector('.nj-pp-pop .nj-pp-item.is-active, .nj-pp-pop .nj-pp-item'));
                        if (hasOpenMatch && !/^[A-Za-z0-9_-]{8,}$/.test(raw)) return;
                        e.preventDefault();
                        e.stopPropagation();
                        inlineScanBusyRef.current = true;
                        setInlineScanError('');
                        const playBeep = () => {
                          try {
                            const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
                            if (!AudioCtx) return;
                            const ctx = new AudioCtx();
                            const osc = ctx.createOscillator();
                            const gain = ctx.createGain();
                            osc.type = 'sine';
                            osc.frequency.value = 320;
                            gain.gain.value = 0.06;
                            osc.connect(gain);
                            gain.connect(ctx.destination);
                            osc.start();
                            osc.stop(ctx.currentTime + 0.14);
                            osc.onended = () => { void ctx.close().catch(() => {}); };
                          } catch { /* audio optional */ }
                        };
                        const ctrl = m.createScanner(isReturn ? 'IN' : 'OUT');
                        void ctrl.scan(raw).then(ok => {
                          if (!ok) {
                            const reason = ctrl.getSnapshot().message || '未找到对应商品条码，请核对后重试。';
                            setInlineScanError(`条码「${raw}」扫码失败：${reason}`);
                            playBeep();
                          }
                        }).catch(() => {
                          setInlineScanError(`条码「${raw}」扫码未完成，请重试。`);
                          playBeep();
                        }).finally(() => {
                          ctrl.dispose();
                          inlineScanBusyRef.current = false;
                          setEntryPickerResetKey(n => n + 1);
                          requestAnimationFrame(() => entryInputRef.current?.focus({ preventScroll: true }));
                        });
                      }}
                    >
                      <div className="sales-entry-box">
                        <svg className="sales-entry-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <circle cx="11" cy="11" r="8" />
                          <path d="m21 21-4.3-4.3" />
                        </svg>
                        <div className="sales-entry-picker-wrap">
                          <UiProductPicker
                            key={entryPickerResetKey}
                            mode="single"
                            variant="inline"
                            allowDisabledSelection={false}
                            placeholder="搜索款号 / 名称 / 扫码回车添加商品"
                            disabled={tableDisabled}
                            inputRef={entryInputRef}
                            products={entryProductChoices}
                            searchPage={searchEntryProductsPage}
                            readDetail={readEntryProductDetail}
                            historyKey={`nj.erp.sales.entryProducts:${p.principal.accountId}`}
                            value={[]}
                            onChange={ids => {
                              setInlineScanError('');
                              const pickedId = ids[0];
                              if (!pickedId) return;
                              const found = entryProductMap.get(pickedId);
                              if (found) {
                                void m.addProductRow(found).then(res => {
                                  if (res.ok && res.rowId) setAutoFocusRowId(res.rowId);
                                });
                              }
                            }}
                          />
                        </div>
                      </div>
                    </td>
                    <td colSpan={p.caps.hideMinimumPrice ? 7 : 8} className="sales-entry-tail">
                      {inlineScanError ? <span className="sales-inline-scan-err" role="alert">{inlineScanError}</span> : null}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>

      <SalesEditableRowModalsV2
        matrix={m}
        busy={p.busy}
        deleting={deleting}
        onCloseDeleting={() => setDeleting(null)}
        onDeletedRow={setUndoRow}
        mergePrompt={mergePrompt}
        onCloseMergePrompt={() => setMergePrompt(null)}
        zeroConfirmRowId={zeroConfirmRowId}
        onCloseZeroConfirm={() => setZeroConfirmRowId(null)}
        onClearRowError={p.onClearRowError}
      />
    </div>
  );
}
