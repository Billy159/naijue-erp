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
  type Pricing = { product: CurrentFormProduct; customerId: string | null; skus: readonly CurrentFormSku[] };
  return new DocumentScanController({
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
      const scanCustomer = session.draft().customer;
      const result = await session.reader.readBarcode!({ ...query, includeProductSkus: true,
        ...(scanCustomer ? { customerId: entityId('customer', scanCustomer.id) } : {}) }, signal);
      if (result.state !== 'FOUND' || signal.aborted) return result;
      const customer = session.draft().customer;
      if ('product' in result && (typeof result.binding?.id === 'string'
        ? scanCustomer?.id === customer?.id
        : !isNonRetailCustomer(customer) && result.product.minimumPrice !== undefined)) {
        return { ...result, pricing: { product: result.product, skus: result.skus, customerId: customer?.id ?? null } };
      }
      const remainingMs = 2_500 - (Date.now() - startedAt);
      if (remainingMs <= 150) return result;
      const lookupBudgetMs = Math.min(1_200, remainingMs);
      const expectedCustomerId = session.draft().customer?.id ?? null;
      const customerId = expectedCustomerId ? entityId('customer', expectedCustomerId) : undefined;
      const local = AbortSignal.any([signal, AbortSignal.timeout(lookupBudgetMs)]);
      try {
        const res = await session.reader.readProducts({ context: session.catalogueContext(), search: result.sku.productCode,
          page: 1, pageSize: 20, ...(customerId ? { customerId } : {}) }, local);
        const found = res.items.find(item => item.id === result.sku.productId);
        if (found) {
          let skus: readonly CurrentFormSku[] = [result.sku];
          if ('skus' in result && result.product.sizeGroupId === found.sizeGroupId) skus = result.skus;
          else if (found.sizeGroupId) {
            try {
              skus = await session.readProductSkusComplete(found.id, found.sizeGroupId, local);
            } catch { /* fallback to single scanned SKU */ }
          }
          if (!local.aborted) return { ...result, pricing: { product: found, customerId: expectedCustomerId, skus } };
        }
      } catch { /* Legacy pricing is optional. The scanned SKU remains usable. */ }
      return result;
    },
    apply: result => {
      const draft = session.draft();
      const rowDir: 'POS' | 'NEG' = direction === 'IN' ? 'NEG' : 'POS';
      const delta = direction === 'IN' ? -1n : 1n;
      const { sku } = result;
      const matches = draft.rows.filter(r => r.product.id === sku.productId && r.color?.id === sku.colorId
        && r.fit?.id === sku.fitId && r.size?.id === sku.sizeId && r.direction === rowDir);
      if (matches.length > 1) return { ok: false, message: '同规格存在多条不同价格明细，请在原行明确修改数量。' };
      const editRows = (rows: SalesMatrixDraftRow[]) => {
        const discount = draft.orderDiscount.trim(), reset = direction === 'IN' && !draft.historicalSaleOrigin;
        const clear = reset && discount !== '' && parseYuanToMinor(discount) !== 0n;
        return session.edit({ ...draft, ...(reset && (!discount || clear) ? { orderDiscount: '0.00' } : {}), rows }, clear ? mixedSalesDiscountNotice : null);
      };
      const existing = matches[0];
      if (existing) {
        const prevRaw = (existing.sizeQuantities[result.sku.sizeId] ?? '').trim();
        if (prevRaw && !/^-?[1-9]\d{0,18}$/.test(prevRaw)) return { ok: false, message: '原行数量格式无效，请先修正原行。' };
        const nextQ = BigInt(prevRaw || '0') + delta;
        if (nextQ === 0n) return { ok: false, message: '累加后数量为 0，请直接在明细行调整。' };
        const nextSkus = existing.skus.some(s => s.id === result.sku.id) ? existing.skus : [...existing.skus, result.sku];
        const ok = editRows(draft.rows.map(r => r.id === existing.id
          ? { ...r, skus: nextSkus, phase: 'ready', sizeQuantities: { ...r.sizeQuantities, [sku.sizeId]: nextQ.toString() } } : r));
        return { ok, message: ok ? `已录入 ${result.sku.skuCode || result.sku.productCode}，数量 ${nextQ.toString()}。` : '当前草稿已关闭，未录入。' };
      }

      if (draft.rows.length >= 200) return { ok: false, message: '本单明细已达 200 行上限，未新增明细。' };
      const hydrated = (result as typeof result & { pricing?: Pricing }).pricing;
      const sameCustomerHydrated = hydrated && hydrated.customerId === (draft.customer?.id ?? null) ? hydrated : null;
      const product: CurrentFormProduct = {
        id: sku.productId, code: sku.productCode, name: sku.productName, sizeGroupId: hydrated?.product.sizeGroupId ?? sku.sizeGroupId,
        retailPrice: hydrated?.product.retailPrice ?? null, minimumPriceAvailability: 'UNAVAILABLE',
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
        id: `sales-row-${session.nextRow()}`, product, phase: 'ready', skus: hydrated?.skus?.length ? hydrated.skus : [sku],
        color: { id: sku.colorId, name: sku.colorName }, fit: { id: sku.fitId, name: sku.fitName }, size: { id: sku.sizeId, name: sku.sizeName },
        pendingQty: '', direction: rowDir, pricingRule: 'UNIT_PRICE', dealPrice: autoDeal, discount: '', isGift: false,
        zeroConfirmed: false, sizeQuantities: { [sku.sizeId]: delta.toString() }, sourceLineBySize: {},
      };
      const ok = editRows([...draft.rows, newRow]);
      return {
        ok,
        message: ok
          ? `已录入 ${result.sku.skuCode || result.sku.productCode}，数量 ${delta.toString()}。${autoDeal ? `已自动带入单价 ¥${autoDeal}。` : '请补充成交单价。'}`
          : '当前草稿已关闭，未录入。',
      };
    },
  });
}
