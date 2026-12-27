import type { CurrentFormLineContext, CurrentFormProduct, CurrentFormSku } from '../../../../../../packages/application/src/current-form-ports.ts';
import { entityId } from '../../../../../../packages/domain/src/values.ts';
import { DocumentScanController } from '../../../components/document-scan-controller.ts';
import type { createCurrentFormHttpReader } from '../../../current-form/http-reader.ts';
import { mixedSalesDiscountNotice, isNonRetailCustomer } from '../../../current-form/sales-proposal.ts';
import type { ReadScope } from '../../../loading/read-scope.ts';
import type { HttpQueryError } from '../../../transport/http-query.ts';
import { type SalesMatrixDraft, type SalesMatrixDraftRow } from './sales-matrix-operations.ts';
import { defaultDealPriceForProduct, parseYuanToMinor } from './sales-v2-core.ts';

interface ScannerSession {
  scope: ReadScope;
  reader: ReturnType<typeof createCurrentFormHttpReader>;
  onAccessFailure: ((error: HttpQueryError) => void) | undefined;
  draft(): SalesMatrixDraft;
  canScan(): boolean;
  revision(): number;
  catalogueContext(): CurrentFormLineContext;
  readProductSkusComplete(productId: string, sizeGroupId: string, signal: AbortSignal): Promise<readonly CurrentFormSku[]>;
  isOperationalSalesperson(): boolean;
  nextRow(): number;
  edit(draft: SalesMatrixDraft, notice: string | null): boolean;
}

export function createSalesSessionScanner(session: ScannerSession, direction: 'IN' | 'OUT'): DocumentScanController {
  const scannedProducts = new WeakMap<object, { readonly product: CurrentFormProduct; readonly customerId: string | null; readonly skus: readonly CurrentFormSku[] }>();
  const controller = new DocumentScanController({
    timeoutMs: 3_000,
    scope: session.scope,
    ...(session.onAccessFailure ? { onAccessFailure: session.onAccessFailure } : {}),
    target: () => {
      const { hall, warehouse, businessType } = session.draft();
      if (!session.canScan()) return null;
      if (direction === 'OUT' && businessType === 'RETURN') return null;
      return {
        key: `${session.revision()}:${direction}`,
        context: hall && warehouse
          ? { kind: 'SALES', hallId: entityId('hall', hall.id), warehouseId: entityId('warehouse', warehouse.id) }
          : { kind: 'SALES_DRAFT' },
      };
    },
    resolve: async (query, signal) => {
      const startedAt = Date.now();
      const result = await session.reader.readBarcode!(query, signal);
      if (result.state !== 'FOUND' || signal.aborted) return result;
      const customer = session.draft().customer;
      if ('product' in result && !isNonRetailCustomer(customer) && result.product.retailPrice) {
        scannedProducts.set(result, { product: result.product, skus: result.skus, customerId: customer?.id ?? null });
        return result;
      }
      const remainingMs = 2_500 - (Date.now() - startedAt);
      if (remainingMs <= 150) return result;
      const lookupBudgetMs = Math.min(1_200, remainingMs);
      const expectedCustomerId = session.draft().customer?.id ?? null;
      const customerId = expectedCustomerId ? entityId('customer', expectedCustomerId) : undefined;
      const local = new AbortController();
      const onOuterAbort = () => local.abort();
      signal.addEventListener('abort', onOuterAbort, { once: true });
      const timer = setTimeout(() => local.abort(), lookupBudgetMs);
      try {
        const res = await session.reader.readProducts({
          context: session.catalogueContext(),
          search: result.sku.productCode,
          page: 1,
          pageSize: 20,
          ...(customerId ? { customerId } : {}),
        }, local.signal);
        const found = res.items.find(item => item.id === result.sku.productId);
        if (found) {
          let skus: readonly CurrentFormSku[] = [result.sku];
          if ('skus' in result && result.product.sizeGroupId === found.sizeGroupId) skus = result.skus;
          else if (found.sizeGroupId) {
            try {
              skus = await session.readProductSkusComplete(found.id, found.sizeGroupId, local.signal);
            } catch { /* fallback to single scanned SKU */ }
          }
          scannedProducts.set(result, { product: found, customerId: expectedCustomerId, skus });
        }
      } catch {
        // Non-fatal: barcode still inserts
      } finally {
        clearTimeout(timer);
        signal.removeEventListener('abort', onOuterAbort);
      }
      return result;
    },
    apply: result => {
      const draft = session.draft();
      const rowDir: 'POS' | 'NEG' = direction === 'IN' ? 'NEG' : 'POS';
      const delta = direction === 'IN' ? -1n : 1n;
      const matches = draft.rows.filter(r =>
        r.product.id === result.sku.productId
        && r.color?.id === result.sku.colorId
        && r.fit?.id === result.sku.fitId
        && r.size?.id === result.sku.sizeId
        && r.direction === rowDir,
      );
      if (matches.length > 1) {
        return { ok: false, message: '同规格存在多条不同价格明细，请在原行明确修改数量。' };
      }
      const existing = matches[0];
      if (existing) {
        const prevRaw = (existing.sizeQuantities[result.sku.sizeId] ?? '').trim();
        if (prevRaw && !/^-?[1-9]\d{0,18}$/.test(prevRaw)) {
          return { ok: false, message: '原行数量格式无效，请先修正原行。' };
        }
        const prevQ = prevRaw ? BigInt(prevRaw) : 0n;
        const nextQ = prevQ + delta;
        if (nextQ === 0n) {
          return { ok: false, message: '累加后数量为 0，请直接在明细行调整。' };
        }
        const nextSkus = existing.skus.some(s => s.id === result.sku.id) ? existing.skus : [...existing.skus, result.sku];
        const rawDisc = draft.orderDiscount.trim();
        const parsedDisc = rawDisc === '' ? 0n : parseYuanToMinor(rawDisc);
        const hasNonZeroOrInvalidDisc = parsedDisc === null || parsedDisc !== 0n;
        const resetDiscount = direction === 'IN' && !draft.historicalSaleOrigin && (rawDisc === '' || hasNonZeroOrInvalidDisc);
        const clearDiscount = direction === 'IN' && !draft.historicalSaleOrigin && hasNonZeroOrInvalidDisc;
        const ok = session.edit({
          ...draft,
          ...(resetDiscount ? { orderDiscount: '0.00' } : {}),
          rows: draft.rows.map(r => (r.id === existing.id
            ? { ...r, skus: nextSkus, phase: 'ready', sizeQuantities: { ...r.sizeQuantities, [result.sku.sizeId]: nextQ.toString() } }
            : r)),
        }, clearDiscount ? mixedSalesDiscountNotice : null);
        return { ok, message: ok ? `已录入 ${result.sku.skuCode || result.sku.productCode}，数量 ${nextQ.toString()}。` : '当前草稿已关闭，未录入。' };
      }

      const totalLines = draft.rows.length;
      if (totalLines >= 200) {
        return { ok: false, message: '本单明细已达 200 行上限，未新增明细。' };
      }
      const hydrated = scannedProducts.get(result);
      const sameCustomerHydrated = hydrated && hydrated.customerId === (draft.customer?.id ?? null) ? hydrated : null;
      const product: CurrentFormProduct = {
        id: result.sku.productId,
        code: result.sku.productCode,
        name: result.sku.productName,
        sizeGroupId: hydrated?.product.sizeGroupId ?? result.sku.sizeGroupId,
        retailPrice: hydrated?.product.retailPrice ?? null,
        minimumPriceAvailability: 'UNAVAILABLE',
        ...(hydrated?.product.minimumPrice !== undefined ? { minimumPrice: hydrated.product.minimumPrice } : {}),
        ...(sameCustomerHydrated?.product.customerPrice !== undefined ? { customerPrice: sameCustomerHydrated.product.customerPrice } : {}),
        ...(sameCustomerHydrated?.product.priceFallbackToRetail !== undefined ? { priceFallbackToRetail: sameCustomerHydrated.product.priceFallbackToRetail } : {}),
        ...(sameCustomerHydrated?.product.wholesalePrices !== undefined ? { wholesalePrices: sameCustomerHydrated.product.wholesalePrices } : {}),
        ...(sameCustomerHydrated?.product.lastDealPrice !== undefined ? { lastDealPrice: sameCustomerHydrated.product.lastDealPrice } : {}),
        ...(sameCustomerHydrated?.product.lastDealDate !== undefined ? { lastDealDate: sameCustomerHydrated.product.lastDealDate } : {}),
        ...(hydrated?.product.category !== undefined ? { category: hydrated.product.category } : {}),
      };
      const autoDeal = defaultDealPriceForProduct(product, draft.customer, session.isOperationalSalesperson());
      const newRow: SalesMatrixDraftRow = {
        id: `sales-row-${session.nextRow()}`,
        product,
        phase: 'ready',
        skus: hydrated?.skus?.length ? hydrated.skus : [result.sku],
        color: { id: result.sku.colorId, name: result.sku.colorName },
        fit: { id: result.sku.fitId, name: result.sku.fitName },
        size: { id: result.sku.sizeId, name: result.sku.sizeName },
        pendingQty: '',
        direction: rowDir,
        pricingRule: 'UNIT_PRICE',
        dealPrice: autoDeal,
        discount: '',
        isGift: false,
        zeroConfirmed: false,
        sizeQuantities: { [result.sku.sizeId]: delta.toString() },
        sourceLineBySize: {},
      };
      const rawDisc = draft.orderDiscount.trim();
      const parsedDisc = rawDisc === '' ? 0n : parseYuanToMinor(rawDisc);
      const hasNonZeroOrInvalidDisc = parsedDisc === null || parsedDisc !== 0n;
      const resetDiscount = direction === 'IN' && !draft.historicalSaleOrigin && (rawDisc === '' || hasNonZeroOrInvalidDisc);
      const clearDiscount = direction === 'IN' && !draft.historicalSaleOrigin && hasNonZeroOrInvalidDisc;
      const ok = session.edit({
        ...draft,
        ...(resetDiscount ? { orderDiscount: '0.00' } : {}),
        rows: [...draft.rows, newRow],
      }, clearDiscount ? mixedSalesDiscountNotice : null);
      return {
        ok,
        message: ok
          ? `已录入 ${result.sku.skuCode || result.sku.productCode}，数量 ${delta.toString()}。${autoDeal ? `已自动带入单价 ¥${autoDeal}。` : '请补充成交单价。'}`
          : '当前草稿已关闭，未录入。',
      };
    },
  });
  return controller;
}
