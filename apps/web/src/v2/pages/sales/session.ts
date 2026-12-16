import type {
  CurrentFormLineContext,
  CurrentFormProduct,
  CurrentFormSku,
  CurrentSalesReferenceItem,
} from '../../../../../../packages/application/src/current-form-ports.ts';
import type { NativeSalesSaveProposal } from '../../../../../../packages/application/src/native-sales-preparation.ts';
import { effectiveOperationalRole } from '../../../../../../packages/domain/src/roles.ts';
import { entityId } from '../../../../../../packages/domain/src/values.ts';
import {
  createOrdinaryListReader,
  type NormalSalesPage,
  type NormalSalesRow,
  type OrdinarySalesPage,
} from '../../../components/document-list-reader.ts';
import { DocumentScanController } from '../../../components/document-scan-controller.ts';
import { createCurrentFormHttpReader } from '../../../current-form/http-reader.ts';
import { salesBusinessType, type SalesBusinessMode } from '../../../current-form/sales-business-mode.ts';
import { mixedSalesDiscountNotice } from '../../../current-form/sales-proposal.ts';
import { BoundedReadPool, readCompleteSkuPages } from '../../../loading/bounded-read-pool.ts';
import { LatestQuery } from '../../../loading/latest-query.ts';
import type { ReadScope } from '../../../loading/read-scope.ts';
import { SalesEditorSession } from '../../../sales/commands/editor-session.ts';
import { createSalesCommandHttpClient } from '../../../sales/commands/http-client.ts';
import type { SalesDetailDto, SalesListQuery } from '../../../sales/contracts.ts';
import { createSalesFilterReferenceHttpReader, createSalesHttpReader } from '../../../sales/http-reader.ts';
import { createStaffSettingsHttpReader } from '../../../staff-settings/http-client.ts';
import { HttpQueryError } from '../../../transport/http-query.ts';
import type { V2Session } from '../../app/runtime.ts';
import {
  compileSalesMatrixSaveProposal,
  computeBatchSalesSkuInsertion,
  computeReplacedSalesRowSpec,
  computeReplacedSalesRowSpecsMultiple,
  createEmptySalesMatrixDraft,
  defaultColorFitAndSize,
  getSalesRowQuantity,
  hydrateSavedSalesDraftDetail,
  type SalesBatchSkuInput,
  type SalesMatrixDraft,
  type SalesMatrixDraftRow,
  type SalesMatrixSnapshot,
  type SalesMatrixSpec,
  type SalesRowSpecReplaceResult,
  type V2SalesStaffOption,
} from './sales-matrix-operations.ts';
import {
  computeSalesMatrixLiveSummary,
  computeSalesMatrixMoney,
  defaultDealPriceForProduct,
  formatMinorToYuan,
  isExplicitZeroSettlementRow,
  isNonRetailCustomer,
  normalizeSalesQtyInput,
  parseTolerantYuanToMinor,
  parseYuanToMinor,
  resolveSalesRowPriceDisplay,
  type SalesSettlementInputLike,
} from './sales-v2-core.ts';

export {
  getSalesRowQuantity,
  type NormalSalesRow,
  type SalesBatchSkuInput,
  type SalesMatrixDraft,
  type SalesMatrixDraftRow,
  type SalesMatrixSnapshot,
  type SalesMatrixSpec,
  type SalesRowSpecReplaceResult,
  type V2SalesStaffOption,
};

export class V2SalesMatrixSession {
  readonly #skuPool = new BoundedReadPool();
  readonly #scope: ReadScope;
  readonly #reader: ReturnType<typeof createCurrentFormHttpReader>;
  readonly #onAccessFailure: ((error: HttpQueryError) => void) | undefined;
  readonly #listeners = new Set<() => void>();
  readonly #touchedDefaults = new Set<'hall' | 'customer' | 'warehouse' | 'settlement'>();
  readonly #manualSettlementKeys = new Set<string>();
  readonly #savedSettlementKeys = new Set<string>();
  readonly #loadingScanners = new Set<DocumentScanController>();
  #salespersonDefaultClosed = false;
  #autoHallId: string | null = null;
  #autoCustomerId: string | null = null;
  #manualSettlementTouched = false;
  #defaultAutoSettlementKey: string | null = null;
  #savedWarehouse: { readonly hallId: string; readonly warehouseId: string } | null = null;
  #lastCustomerTier: string | null = null;
  #customerRefreshSeq = 0;
  #revision = 0;
  #nextRow = 0;
  #nextSettlement = 0;
  #state: SalesMatrixSnapshot;

  constructor(
    scope: ReadScope,
    reader: ReturnType<typeof createCurrentFormHttpReader>,
    onAccessFailure?: (error: HttpQueryError) => void,
  ) {
    this.#scope = scope;
    this.#reader = reader;
    this.#onAccessFailure = onAccessFailure;
    this.#state = {
      draft: createEmptySalesMatrixDraft(),
      dirty: false,
      disposed: false,
      seeded: false,
      customerRefreshing: false,
      explicitCreditSale: false,
      errors: [],
      notice: null,
    };
    scope.signal.addEventListener('abort', this.dispose, { once: true });
    if (!scope.active) this.dispose();
  }

  readonly getSnapshot = (): SalesMatrixSnapshot => this.#state;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => { this.#listeners.delete(listener); };
  };

  get canScan(): boolean {
    return !this.#state.disposed && typeof this.#reader.readBarcode === 'function';
  }

  get hasActiveScan(): boolean {
    return this.#loadingScanners.size > 0;
  }

  matchesIdentity(scope: ReadScope): boolean {
    const owner = this.#scope.identity;
    const target = scope.identity;
    return !this.#state.disposed
      && this.#scope.active
      && scope.active
      && owner.accountId === target.accountId
      && owner.sessionRevision === target.sessionRevision
      && owner.permissionRevision === target.permissionRevision;
  }

  #isOperationalSalesperson(): boolean {
    const id = this.#scope.identity;
    return id.role !== undefined && effectiveOperationalRole({ role: id.role, roles: id.roles }) === 'SALESPERSON';
  }

  #catalogueContext(): CurrentFormLineContext {
    const hall = this.#state.draft.hall;
    return hall ? { kind: 'SALES', hallId: entityId('hall', hall.id) } : { kind: 'SALES_DRAFT' };
  }

  #publish(patch: Partial<SalesMatrixSnapshot>): void {
    this.#state = { ...this.#state, ...patch };
    for (const listener of [...this.#listeners]) {
      try { listener(); } catch { /* continue */ }
    }
  }

  #syncAutoSettlements(draft: SalesMatrixDraft): SalesMatrixDraft {
    if (draft.settlements.length === 0) return draft;
    if (
      isNonRetailCustomer(draft.customer)
      || (draft.customer === null && this.#lastCustomerTier !== null && this.#lastCustomerTier !== 'retail_price')
    ) {
      return draft;
    }
    const autoRows = draft.settlements.filter(row => !this.#manualSettlementKeys.has(row.key));
    if (autoRows.length !== 1) return draft;
    const autoRow = autoRows[0]!;
    const money = computeSalesMatrixMoney({
      businessType: draft.businessType,
      orderDiscount: draft.orderDiscount,
      rows: draft.rows.map(r => ({ ...r, key: r.id })),
      settlements: draft.settlements,
      settlementFactsMissing: draft.settlementFactsMissing,
      preservesHistoricalSale: Boolean(draft.historicalSaleOrigin),
    });
    if (!money) return draft;
    let otherSettled = 0n;
    for (const row of draft.settlements) {
      if (row.key === autoRow.key) continue;
      if (isExplicitZeroSettlementRow(row)) continue;
      const amt = parseYuanToMinor(row.amount);
      if (amt === null) return draft;
      otherSettled += (row.direction === 'RECEIVE' ? 1n : -1n) * amt;
    }
    const remaining = money.netDueMinor - otherSettled;
    if (remaining === 0n && autoRow.amount === '') return draft;
    if (draft.settlements.length > 1) {
      const expectedDirection: 'RECEIVE' | 'REFUND' = money.netDueMinor < 0n ? 'REFUND' : 'RECEIVE';
      if (autoRow.direction !== expectedDirection) return draft;
      if ((remaining < 0n && expectedDirection === 'RECEIVE') || (remaining > 0n && expectedDirection === 'REFUND')) return draft;
    }
    const direction: 'RECEIVE' | 'REFUND' = draft.settlements.length > 1
      ? autoRow.direction
      : (remaining < 0n || (remaining === 0n && draft.businessType === 'RETURN') ? 'REFUND' : 'RECEIVE');
    if (autoRow.direction === direction) return draft;
    return {
      ...draft,
      settlements: draft.settlements.map(row => (row.key === autoRow.key ? { ...row, direction } : row)),
    };
  }

  #isCreditZeroDraft(draft: SalesMatrixDraft): boolean {
    return isNonRetailCustomer(draft.customer)
      && !draft.isCutoffHistory
      && draft.settlements.length === 1
      && !draft.settlements[0]!.method
      && !draft.settlements[0]!.account
      && isExplicitZeroSettlementRow(draft.settlements[0]!);
  }

  #edit(draft: SalesMatrixDraft, notice: string | null = null, explicitCreditSaleOverride?: boolean): boolean {
    if (this.#state.disposed) return false;
    this.#revision++;
    const synced = this.#syncAutoSettlements(draft);
    const nextExplicitCreditSale = explicitCreditSaleOverride !== undefined
      ? explicitCreditSaleOverride
      : (this.#state.explicitCreditSale && this.#isCreditZeroDraft(synced));
    this.#publish({ draft: synced, dirty: true, explicitCreditSale: nextExplicitCreditSale, errors: [], notice });
    return true;
  }

  readSizeGroups(params: { search: string; page: number; pageSize: 20 | 50 | 100 }, signal: AbortSignal) {
    return this.#reader.readSizeGroups(params, signal);
  }

  async readProductSkusComplete(productId: string, sizeGroupId: string, signal: AbortSignal): Promise<readonly CurrentFormSku[]> {
    const context = this.#catalogueContext();
    const res = await readCompleteSkuPages(
      this.#skuPool,
      signal,
      (page, opSignal) => this.#reader.readProductSkus({ context, productId: entityId('product', productId), page, pageSize: 20 }, opSignal),
      1,
      productId,
      sizeGroupId,
    );
    return res.items;
  }

  applyDefaultSalesperson(candidate: CurrentSalesReferenceItem, trustedStaffId: string, expectedDraft: SalesMatrixDraft): boolean {
    if (this.#state.disposed || !this.#scope.active || this.#state.seeded || this.#salespersonDefaultClosed
      || this.#state.draft !== expectedDraft || this.#state.draft.salesperson !== null) {
      return false;
    }
    if (candidate.id !== trustedStaffId) return false;
    this.#salespersonDefaultClosed = true;
    this.#publish({ draft: { ...this.#state.draft, salesperson: structuredClone(candidate) }, errors: [], notice: null });
    return true;
  }

  applyDefaultReference(kind: 'hall' | 'customer' | 'warehouse', candidate: CurrentSalesReferenceItem, expectedDraft: SalesMatrixDraft): boolean {
    if (this.#state.disposed || !this.#scope.active || this.#state.seeded
      || this.#touchedDefaults.has(kind) || this.#state.draft !== expectedDraft || this.#state.draft[kind] !== null) {
      return false;
    }
    if (kind === 'hall') {
      this.#autoHallId = candidate.id;
    } else if (kind === 'customer') {
      if (this.#state.draft.rows.length > 0 && isNonRetailCustomer(candidate)) return false;
      this.#lastCustomerTier = candidate.priceTier ?? 'retail_price';
      this.#autoCustomerId = candidate.id;
    }
    this.#publish({ draft: { ...this.#state.draft, [kind]: structuredClone(candidate) }, errors: [], notice: null });
    return true;
  }

  canAutoUpdateHall(): boolean {
    if (this.#state.seeded) return false;
    const h = this.#state.draft.hall;
    return !h || h.id === this.#autoHallId;
  }

  canAutoUpdateCustomer(): boolean {
    if (this.#state.seeded) return false;
    const c = this.#state.draft.customer;
    return !c || c.id === this.#autoCustomerId;
  }

  isAutoCustomer(id: string | null | undefined): boolean {
    return Boolean(id && id === this.#autoCustomerId);
  }

  canAutoUpdateSettlement(): boolean {
    if (this.#state.seeded) return false;
    const rows = this.#state.draft.settlements;
    if (rows.length === 0) return !this.#manualSettlementTouched;
    if (rows.length === 1) {
      const only = rows[0]!;
      return only.key === this.#defaultAutoSettlementKey
        && !this.#manualSettlementKeys.has(only.key)
        && !this.#savedSettlementKeys.has(only.key);
    }
    return false;
  }

  applyAutoSettlement(method: CurrentSalesReferenceItem, account: CurrentSalesReferenceItem): boolean {
    if (this.#state.disposed || !this.#scope.active || !this.canAutoUpdateSettlement()) return false;
    if (isNonRetailCustomer(this.#state.draft.customer) || account.paymentMethodId !== method.id) return false;
    const draft = this.#state.draft;
    const cur = draft.settlements[0];
    if (cur && cur.method?.id === method.id && cur.account?.id === account.id) return true;
    const key = `local-settlement-${++this.#nextSettlement}`;
    this.#defaultAutoSettlementKey = key;
    const direction: 'RECEIVE' | 'REFUND' = draft.businessType === 'RETURN' ? 'REFUND' : 'RECEIVE';
    return this.#edit({
      ...draft,
      settlements: [{ key, method: structuredClone(method), account: structuredClone(account), direction, amount: '' }],
    });
  }

  clearUntouchedAutoSettlement(): boolean {
    if (this.#state.disposed || this.#state.seeded) return false;
    const rows = this.#state.draft.settlements;
    if (rows.length !== 1) return false;
    const only = rows[0]!;
    if (only.key !== this.#defaultAutoSettlementKey || this.#manualSettlementKeys.has(only.key) || this.#savedSettlementKeys.has(only.key)) {
      return false;
    }
    this.#defaultAutoSettlementKey = null;
    return this.#edit({ ...this.#state.draft, settlements: [] });
  }

  clearAutoCustomer(): boolean {
    if (this.#state.disposed || this.#state.seeded) return false;
    const c = this.#state.draft.customer;
    if (!c || c.id !== this.#autoCustomerId) return false;
    this.#customerRefreshSeq++;
    this.#autoCustomerId = null;
    this.#lastCustomerTier = c.priceTier ?? this.#lastCustomerTier;
    this.#publish({ customerRefreshing: false });
    return this.#edit({ ...this.#state.draft, customer: null });
  }

  applyDefaultSettlement(method: CurrentSalesReferenceItem, account: CurrentSalesReferenceItem, expectedDraft: SalesMatrixDraft): boolean {
    if (this.#state.disposed || !this.#scope.active || this.#state.seeded || this.#touchedDefaults.has('settlement')
      || this.#state.draft !== expectedDraft || this.#state.draft.settlements.length > 0 || account.paymentMethodId !== method.id) {
      return false;
    }
    const key = `local-settlement-${++this.#nextSettlement}`;
    this.#defaultAutoSettlementKey = key;
    const direction: 'RECEIVE' | 'REFUND' = this.#state.draft.businessType === 'RETURN' ? 'REFUND' : 'RECEIVE';
    const baseDraft: SalesMatrixDraft = {
      ...this.#state.draft,
      settlements: [{ key, method: structuredClone(method), account: structuredClone(account), direction, amount: '' }],
    };
    this.#publish({ draft: this.#syncAutoSettlements(baseDraft), errors: [], notice: null });
    return true;
  }

  touchSalesperson(): void {
    this.#salespersonDefaultClosed = true;
  }

  setHeader(patch: Partial<Pick<SalesMatrixDraft, 'businessDate' | 'note' | 'orderDiscount'>>): boolean {
    if (this.#state.draft.historicalSaleOrigin && patch.orderDiscount !== undefined) {
      const { orderDiscount: _ignored, ...rest } = patch;
      if (Object.keys(rest).length === 0) return false;
      return this.#edit({ ...this.#state.draft, ...rest });
    }
    return this.#edit({ ...this.#state.draft, ...patch });
  }

  applyRoundOffDifference(differenceMinor: bigint): boolean {
    if (this.#state.disposed || this.#state.draft.historicalSaleOrigin) return false;
    const draft = this.#state.draft;
    if (draft.businessType !== 'SALE' || differenceMinor <= 0n) return false;
    const live = computeSalesMatrixLiveSummary({
      businessType: draft.businessType,
      orderDiscount: draft.orderDiscount,
      rows: draft.rows.map(r => ({ ...r, key: r.id })),
      settlements: draft.settlements,
      settlementFactsMissing: draft.settlementFactsMissing,
      preservesHistoricalSale: false,
    });
    if (live.hasNegativeQty || live.unpricedRowCount > 0 || live.discountInvalid) return false;
    const curMinor = parseTolerantYuanToMinor(draft.orderDiscount);
    if (curMinor === null) return false;
    const nextMinor = curMinor + differenceMinor;
    if (nextMinor > live.grossMinor) return false;
    for (const row of draft.settlements) {
      this.#manualSettlementKeys.add(row.key);
    }
    return this.#edit({ ...draft, orderDiscount: formatMinorToYuan(nextMinor) });
  }

  setHall(hall: CurrentSalesReferenceItem | null, opts?: { readonly auto?: boolean }): { readonly clearedWarehouse: boolean; readonly hallChanged: boolean } {
    const isAuto = Boolean(opts?.auto);
    if (!isAuto) this.#touchedDefaults.add('hall');
    const draft = this.#state.draft;
    const prevHallId = draft.hall?.id ?? null;
    if (!hall) {
      this.#autoHallId = null;
      this.#touchedDefaults.add('warehouse');
      this.#savedWarehouse = null;
      this.#edit({ ...draft, hall: null, warehouse: null });
      return { clearedWarehouse: Boolean(draft.warehouse), hallChanged: prevHallId !== null };
    }
    this.#autoHallId = isAuto ? hall.id : null;
    const keepWarehouse = Boolean(
      draft.warehouse
      && (draft.warehouse.hallId === hall.id
        || (this.#savedWarehouse?.hallId === hall.id && this.#savedWarehouse.warehouseId === draft.warehouse.id)),
    );
    if (!keepWarehouse) {
      if (!isAuto) this.#touchedDefaults.add('warehouse');
      this.#savedWarehouse = null;
    }
    this.#edit({ ...draft, hall: structuredClone(hall), warehouse: keepWarehouse ? draft.warehouse : null });
    return { clearedWarehouse: Boolean(draft.warehouse && !keepWarehouse), hallChanged: prevHallId !== hall.id };
  }

  setWarehouse(warehouse: CurrentSalesReferenceItem | null, opts?: { readonly auto?: boolean }): boolean {
    if (!opts?.auto) this.#touchedDefaults.add('warehouse');
    const draft = this.#state.draft;
    if (!warehouse) return this.#edit({ ...draft, warehouse: null });
    const autoHall: CurrentSalesReferenceItem | null = !draft.hall && warehouse.hallId && warehouse.hallName
      ? { id: warehouse.hallId, name: warehouse.hallName, code: null, hallId: warehouse.hallId, hallName: warehouse.hallName, paymentMethodId: null, paymentMethodName: null }
      : null;
    if (autoHall) this.#autoHallId = autoHall.id;
    return this.#edit({ ...draft, ...(autoHall ? { hall: autoHall } : {}), warehouse: structuredClone(warehouse) });
  }

  setSalesperson(salesperson: CurrentSalesReferenceItem | null): boolean {
    this.#salespersonDefaultClosed = true;
    return this.#edit({ ...this.#state.draft, salesperson: salesperson ? structuredClone(salesperson) : null });
  }

  clearCustomer(): boolean {
    this.#customerRefreshSeq++;
    this.#autoCustomerId = null;
    this.#touchedDefaults.add('customer');
    this.#lastCustomerTier = this.#state.draft.customer?.priceTier ?? this.#lastCustomerTier;
    this.#publish({ customerRefreshing: false });
    return this.#edit({ ...this.#state.draft, customer: null });
  }

  customerTierChangeRequiresPrompt(nextCustomer: CurrentSalesReferenceItem): boolean {
    const draft = this.#state.draft;
    if (draft.customer && nextCustomer.id === draft.customer.id) return false;
    const oldTier = draft.customer?.priceTier ?? this.#lastCustomerTier ?? 'retail_price';
    const nextTier = nextCustomer.priceTier ?? 'retail_price';
    if (oldTier === nextTier && !(draft.customer === null && nextTier !== 'retail_price')) return false;
    return draft.rows.length > 0;
  }

  async applyCustomer(nextCustomer: CurrentSalesReferenceItem, recalculatePrices: boolean, opts?: { readonly auto?: boolean }): Promise<boolean> {
    if (this.#state.disposed || !this.#scope.active) return false;
    const isAuto = Boolean(opts?.auto);
    const refreshSeq = ++this.#customerRefreshSeq;
    if (!isAuto) this.#touchedDefaults.add('customer');
    const draft = this.#state.draft;
    const expectedHallId = draft.hall?.id ?? null;
    const oldTier = draft.customer?.priceTier ?? this.#lastCustomerTier ?? 'retail_price';
    const nextTier = nextCustomer.priceTier ?? 'retail_price';
    const customerChanged = (draft.customer?.id ?? null) !== nextCustomer.id;
    const tierChanged = oldTier !== nextTier || (draft.customer === null && nextTier !== 'retail_price');

    const normalizeSettlementsForCustomer = (rows: readonly SalesSettlementInputLike[]): readonly SalesSettlementInputLike[] => {
      if (isNonRetailCustomer(nextCustomer)) {
        const onlyUntouchedAuto = rows.length === 1
          && rows[0]!.key === this.#defaultAutoSettlementKey
          && !this.#manualSettlementKeys.has(rows[0]!.key)
          && !this.#savedSettlementKeys.has(rows[0]!.key);
        if (onlyUntouchedAuto) {
          this.#defaultAutoSettlementKey = null;
          return [];
        }
        return rows;
      }
      const onlyCreditZero = rows.length === 1
        && !rows[0]!.method
        && !rows[0]!.account
        && isExplicitZeroSettlementRow(rows[0]!);
      if (onlyCreditZero) {
        this.#manualSettlementKeys.delete(rows[0]!.key);
        this.#manualSettlementTouched = false;
        return [];
      }
      return rows;
    };

    const autoHall: CurrentSalesReferenceItem | null = !draft.hall && nextCustomer.hallId && nextCustomer.hallName
      ? { id: nextCustomer.hallId, name: nextCustomer.hallName, code: null, hallId: nextCustomer.hallId, hallName: nextCustomer.hallName, paymentMethodId: null, paymentMethodName: null }
      : null;

    const hasRows = draft.rows.length > 0;
    const hasStalePricing = customerChanged && hasRows && (
      (isNonRetailCustomer(nextCustomer) && !this.#isOperationalSalesperson())
      || draft.rows.some(r => r.product.lastDealPrice != null || (r.product.wholesalePrices?.length ?? 0) > 0)
    );

    if (!recalculatePrices && !tierChanged && !hasStalePricing) {
      const nextRows = customerChanged
        ? draft.rows.map(r => (r.product.lastDealPrice != null || r.product.lastDealDate != null
          ? { ...r, product: { ...r.product, lastDealPrice: null, lastDealDate: null } }
          : r))
        : draft.rows;
      if (autoHall && !this.#state.seeded) this.#autoHallId = autoHall.id;
      this.#lastCustomerTier = nextTier;
      this.#autoCustomerId = isAuto ? nextCustomer.id : null;
      this.#publish({ customerRefreshing: false });
      this.#edit({
        ...draft,
        ...(autoHall ? { hall: autoHall } : {}),
        customer: structuredClone(nextCustomer),
        rows: nextRows,
        settlements: normalizeSettlementsForCustomer(draft.settlements),
      });
      return true;
    }

    const customerId = entityId('customer', nextCustomer.id);
    const context = this.#catalogueContext();
    const refreshed = new Map<string, CurrentFormProduct>();
    this.#publish({ customerRefreshing: true });

    try {
      const targets = new Map<string, CurrentFormProduct>();
      for (const row of this.#state.draft.rows) targets.set(row.product.id, row.product);
      for (const [pid, prod] of targets.entries()) {
        try {
          for (let page = 1; page <= 20; page++) {
            const res = await this.#reader.readProducts({ context, search: prod.code, page, pageSize: 20, customerId }, this.#scope.signal);
            if (refreshSeq !== this.#customerRefreshSeq || this.#state.disposed || !this.#scope.active || (this.#state.draft.hall?.id ?? null) !== expectedHallId) {
              return false;
            }
            const found = res.items.find(item => item.id === pid);
            if (found) { refreshed.set(pid, found); break; }
            if (res.items.length < 20 || BigInt(page * 20) >= res.exactTotal) break;
          }
        } catch (err) {
          if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) {
            this.#scope.dispose();
            this.#onAccessFailure?.(err);
            return false;
          }
        }
      }
    } finally {
      if (refreshSeq === this.#customerRefreshSeq && !this.#state.disposed) {
        this.#publish({ customerRefreshing: false });
      }
    }

    if (refreshSeq !== this.#customerRefreshSeq || this.#state.disposed || !this.#scope.active) return false;
    const latestDraft = this.#state.draft;

    if (recalculatePrices || tierChanged) {
      for (const row of latestDraft.rows) {
        if (!refreshed.has(row.product.id) && (recalculatePrices || Object.keys(row.sourceLineBySize).length === 0)) {
          this.#publish({ notice: '部分商品的新客户价格读取失败，已取消客户切换，原价格已保留，请重试。' });
          return false;
        }
      }
    }

    const isSp = this.#isOperationalSalesperson();
    const freezeDiscountToUnitPrice = (row: SalesMatrixDraftRow): SalesMatrixDraftRow => {
      if (row.isGift === true || row.pricingRule !== 'DISCOUNT') return row;
      const { dealMinor } = resolveSalesRowPriceDisplay(row);
      if (dealMinor === null) return row;
      return { ...row, pricingRule: 'UNIT_PRICE', dealPrice: formatMinorToYuan(dealMinor), discount: '' };
    };

    const nextRows = latestDraft.rows.map(row => {
      const updated = refreshed.get(row.product.id);
      if (!updated) {
        return customerChanged && (row.product.lastDealPrice != null || row.product.lastDealDate != null)
          ? { ...row, product: { ...row.product, lastDealPrice: null, lastDealDate: null } }
          : row;
      }
      if (!recalculatePrices) {
        const hasSource = Object.keys(row.sourceLineBySize).length > 0;
        if (hasSource || !tierChanged) {
          const shouldAutoFillEmpty = !hasSource
            && row.isGift !== true
            && row.pricingRule === 'UNIT_PRICE'
            && row.dealPrice.trim() === ''
            && isNonRetailCustomer(nextCustomer)
            && !isSp;
          const autoEmptyDeal = shouldAutoFillEmpty ? defaultDealPriceForProduct(updated, nextCustomer, isSp) : '';
          return {
            ...row,
            ...(autoEmptyDeal ? { dealPrice: autoEmptyDeal } : {}),
            product: {
              ...row.product,
              ...(updated.minimumPrice !== undefined ? { minimumPrice: updated.minimumPrice } : {}),
              ...(updated.wholesalePrices !== undefined ? { wholesalePrices: updated.wholesalePrices } : {}),
              ...(updated.customerPrice !== undefined ? { customerPrice: updated.customerPrice } : {}),
              ...(updated.priceFallbackToRetail !== undefined ? { priceFallbackToRetail: updated.priceFallbackToRetail } : {}),
              lastDealPrice: updated.lastDealPrice ?? null,
              lastDealDate: updated.lastDealDate ?? null,
            },
          };
        }
        return { ...freezeDiscountToUnitPrice(row), product: updated };
      }
      if (row.isGift === true) return { ...row, product: updated };
      const autoDeal = defaultDealPriceForProduct(updated, nextCustomer, isSp)
        || (!isNonRetailCustomer(nextCustomer) ? (updated.retailPrice ?? '') : '');
      return {
        ...row,
        product: updated,
        dealPrice: autoDeal,
        pricingRule: 'UNIT_PRICE' as const,
        discount: '',
        zeroConfirmed: false,
        sourceLineBySize: {},
      };
    });

    if (autoHall && !latestDraft.hall && !this.#state.seeded) this.#autoHallId = autoHall.id;
    this.#lastCustomerTier = nextTier;
    this.#autoCustomerId = isAuto ? nextCustomer.id : null;
    this.#edit({
      ...latestDraft,
      ...(autoHall && !latestDraft.hall ? { hall: autoHall } : {}),
      customer: structuredClone(nextCustomer),
      rows: nextRows,
      settlements: normalizeSettlementsForCustomer(latestDraft.settlements),
    });
    return true;
  }

  setBusinessMode(mode: SalesBusinessMode): boolean {
    if (this.#state.disposed) return false;
    if (this.#state.draft.historicalSaleOrigin) return false;
    const nextType = salesBusinessType(mode);
    if (nextType === this.#state.draft.businessType) return true;
    const nextDir: 'POS' | 'NEG' = mode === 'RETURN_EXCHANGE' ? 'NEG' : 'POS';
    const flipQty = (raw: string): string => {
      const s = raw.trim();
      if (!/^-?[1-9]\d{0,18}$/.test(s)) return raw;
      const abs = s.startsWith('-') ? s.slice(1) : s;
      return nextDir === 'NEG' ? `-${abs}` : abs;
    };
    const rows = this.#state.draft.rows.map(row => {
      const nextQtys: Record<string, string> = {};
      for (const [sid, val] of Object.entries(row.sizeQuantities)) {
        nextQtys[sid] = flipQty(val);
      }
      const nextPending = row.pendingQty !== undefined ? flipQty(row.pendingQty) : undefined;
      return {
        ...row,
        direction: nextDir,
        sizeQuantities: nextQtys,
        ...(nextPending !== undefined ? { pendingQty: nextPending } : {}),
      };
    });
    this.#manualSettlementKeys.clear();
    this.#savedSettlementKeys.clear();
    this.#manualSettlementTouched = false;
    this.#defaultAutoSettlementKey = null;
    this.#edit({
      ...this.#state.draft,
      businessType: nextType,
      orderDiscount: '0.00',
      rows,
      settlements: [],
    });
    return true;
  }

  async addProductRow(product: CurrentFormProduct): Promise<{ readonly ok: boolean; readonly rowId?: string }> {
    if (this.#state.disposed || !this.#scope.active) return { ok: false };
    const totalSkuLines = this.#state.draft.rows.reduce(
      (sum, r) => sum + Math.max(1, Object.values(r.sizeQuantities).filter(v => v.trim() !== '').length),
      0,
    );
    if (totalSkuLines >= 200) {
      this.#publish({ notice: '本单明细已达 200 行上限，请修改现有行。' });
      return { ok: false };
    }
    const rowId = `sales-row-${++this.#nextRow}`;
    const direction: 'POS' | 'NEG' = this.#state.draft.businessType === 'RETURN' ? 'NEG' : 'POS';
    const defaultQty = direction === 'NEG' ? '-1' : '1';
    const autoDeal = defaultDealPriceForProduct(product, this.#state.draft.customer, this.#isOperationalSalesperson());
    if (!product.sizeGroupId) {
      const brokenRow: SalesMatrixDraftRow = {
        id: rowId,
        product: structuredClone(product),
        phase: 'error',
        skus: [],
        color: null,
        fit: null,
        size: null,
        pendingQty: defaultQty,
        direction,
        pricingRule: 'UNIT_PRICE',
        dealPrice: autoDeal,
        discount: '',
        isGift: false,
        zeroConfirmed: false,
        sizeQuantities: {},
        sourceLineBySize: {},
      };
      this.#edit({ ...this.#state.draft, rows: [...this.#state.draft.rows, brokenRow] });
      return { ok: true, rowId };
    }

    try {
      const skus = await this.readProductSkusComplete(product.id, product.sizeGroupId, this.#scope.signal);
      if (this.#state.disposed || !this.#scope.active) return { ok: false };
      if (skus.length === 0) {
        this.#publish({
          notice: `「${product.code} ${product.name}」暂无可用规格，请先在商品信息中维护规格后再录入。`,
        });
        return { ok: false };
      }
      const { color, fit, size } = defaultColorFitAndSize(skus);
      const latestDirection: 'POS' | 'NEG' = this.#state.draft.businessType === 'RETURN' ? 'NEG' : 'POS';
      const latestQty = latestDirection === 'NEG' ? '-1' : '1';
      const latestDeal = defaultDealPriceForProduct(product, this.#state.draft.customer, this.#isOperationalSalesperson());
      const readyRow: SalesMatrixDraftRow = {
        id: rowId,
        product: structuredClone(product),
        phase: 'ready',
        skus,
        color,
        fit,
        size,
        pendingQty: size ? '' : latestQty,
        direction: latestDirection,
        pricingRule: 'UNIT_PRICE',
        dealPrice: latestDeal,
        discount: '',
        isGift: false,
        zeroConfirmed: false,
        sizeQuantities: size ? { [size.id]: latestQty } : {},
        sourceLineBySize: {},
      };
      this.#edit({ ...this.#state.draft, rows: [...this.#state.draft.rows, readyRow] });
      return { ok: true, rowId };
    } catch (err) {
      if (this.#state.disposed) return { ok: false };
      if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) {
        this.#scope.dispose();
        this.#onAccessFailure?.(err);
        return { ok: false };
      }
      const errRow: SalesMatrixDraftRow = {
        id: rowId,
        product: structuredClone(product),
        phase: 'error',
        skus: [],
        color: null,
        fit: null,
        size: null,
        pendingQty: defaultQty,
        direction,
        pricingRule: 'UNIT_PRICE',
        dealPrice: autoDeal,
        discount: '',
        isGift: false,
        zeroConfirmed: false,
        sizeQuantities: {},
        sourceLineBySize: {},
      };
      this.#edit({ ...this.#state.draft, rows: [...this.#state.draft.rows, errRow] });
      return { ok: false };
    }
  }

  async retryRowSkus(rowId: string): Promise<boolean> {
    const target = this.#state.draft.rows.find(r => r.id === rowId);
    if (!target || !target.product.sizeGroupId || this.#state.disposed || !this.#scope.active) return false;
    this.#publish({
      draft: {
        ...this.#state.draft,
        rows: this.#state.draft.rows.map(r => (r.id === rowId ? { ...r, phase: 'loading' } : r)),
      },
    });
    try {
      const skus = await this.readProductSkusComplete(target.product.id, target.product.sizeGroupId, this.#scope.signal);
      if (this.#state.disposed || !this.#scope.active) return false;
      if (skus.length === 0) {
        this.#publish({
          draft: { ...this.#state.draft, rows: this.#state.draft.rows.filter(r => r.id !== rowId) },
          notice: `「${target.product.code} ${target.product.name}」暂无可用规格，请先在商品信息中维护规格后再录入。`,
        });
        return false;
      }
      const { color, fit, size } = defaultColorFitAndSize(skus);
      this.#publish({
        draft: this.#syncAutoSettlements({
          ...this.#state.draft,
          rows: this.#state.draft.rows.map(r => {
            if (r.id !== rowId) return r;
            const chosenSize = r.size ?? size;
            const fallbackQty = r.direction === 'NEG' ? '-1' : '1';
            const qtyForChosen = chosenSize ? (r.sizeQuantities[chosenSize.id] ?? r.pendingQty ?? fallbackQty) : '';
            return {
              ...r,
              phase: 'ready',
              skus,
              color: r.color ?? color,
              fit: r.fit ?? fit,
              size: chosenSize,
              ...(chosenSize ? { sizeQuantities: { [chosenSize.id]: qtyForChosen }, pendingQty: '' } : {}),
            };
          }),
        }),
      });
      return true;
    } catch (err) {
      if (this.#state.disposed) return false;
      if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) {
        this.#scope.dispose();
        this.#onAccessFailure?.(err);
        return false;
      }
      this.#publish({
        draft: {
          ...this.#state.draft,
          rows: this.#state.draft.rows.map(r => (r.id === rowId ? { ...r, phase: 'error' } : r)),
        },
      });
      return false;
    }
  }

  async replaceRowProduct(rowId: string, nextProduct: CurrentFormProduct): Promise<{ readonly ok: boolean; readonly rowId?: string; readonly message?: string }> {
    const current = this.#state.draft.rows.find(r => r.id === rowId);
    if (!current || this.#state.disposed || !this.#scope.active) return { ok: false };
    if (current.product.id === nextProduct.id) return { ok: true, rowId };
    if (!nextProduct.sizeGroupId) {
      this.#publish({ notice: `商品「${nextProduct.code} ${nextProduct.name}」未配置尺码组，无法替换。` });
      return { ok: false, message: '未配置尺码组' };
    }

    try {
      const skus = await this.readProductSkusComplete(nextProduct.id, nextProduct.sizeGroupId, this.#scope.signal);
      if (this.#state.disposed || !this.#scope.active) return { ok: false };
      if (skus.length === 0) {
        const msg = `「${nextProduct.code} ${nextProduct.name}」暂无可用规格，请先在商品信息中维护规格后再录入。`;
        this.#publish({ notice: msg });
        return { ok: false, message: msg };
      }
      const latest = this.#state.draft.rows.find(r => r.id === rowId);
      if (!latest) return { ok: false };
      const { color, fit, size: autoSize } = defaultColorFitAndSize(skus);
      const prevQty = getSalesRowQuantity(latest);
      const matchingSkus = color && fit ? skus.filter(s => s.colorId === color.id && s.fitId === fit.id) : skus;
      const keptSize = latest.size && matchingSkus.some(s => s.sizeId === latest.size!.id)
        ? latest.size
        : autoSize;
      const carriedQtys: Record<string, string> = {};
      if (keptSize && prevQty.trim() !== '') carriedQtys[keptSize.id] = prevQty;
      const autoDeal = latest.isGift === true
        ? '0.00'
        : defaultDealPriceForProduct(nextProduct, this.#state.draft.customer, this.#isOperationalSalesperson());
      this.#edit({
        ...this.#state.draft,
        rows: this.#state.draft.rows.map(r => (r.id === rowId
          ? {
              ...r,
              product: structuredClone(nextProduct),
              phase: 'ready',
              skus,
              color,
              fit,
              size: keptSize,
              pendingQty: keptSize ? '' : prevQty,
              dealPrice: autoDeal,
              pricingRule: 'UNIT_PRICE',
              discount: '',
              zeroConfirmed: false,
              sizeQuantities: carriedQtys,
              sourceLineBySize: {},
            }
          : r)),
      });
      return { ok: true, rowId };
    } catch (err) {
      if (this.#state.disposed) return { ok: false };
      if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) {
        this.#scope.dispose();
        this.#onAccessFailure?.(err);
        return { ok: false };
      }
      this.#publish({ notice: '新商品规格读取失败，已保留原行，请重试。' });
      return { ok: false };
    }
  }

  replaceRowSpec(
    rowId: string,
    kind: 'color' | 'fit' | 'size',
    nextId: string,
    forceMerge = false,
    extraSpecs?: readonly SalesMatrixSpec[],
  ): SalesRowSpecReplaceResult {
    const { result, nextDraft } = computeReplacedSalesRowSpec(this.#state.draft, rowId, kind, nextId, forceMerge, extraSpecs);
    if (nextDraft) this.#edit(nextDraft);
    return result;
  }

  replaceRowSpecsMultiple(
    rowId: string,
    kind: 'color' | 'fit' | 'size',
    nextIds: readonly string[],
    extraSpecs?: readonly SalesMatrixSpec[],
  ): SalesRowSpecReplaceResult & { readonly createdCount?: number; readonly mergedCount?: number } {
    const step = computeReplacedSalesRowSpecsMultiple(
      this.#state.draft,
      rowId,
      kind,
      nextIds,
      () => `sales-row-${++this.#nextRow}`,
      extraSpecs,
    );
    if (step.delegateSingleId) {
      return this.replaceRowSpec(rowId, kind, step.delegateSingleId, false, extraSpecs);
    }
    if (step.nextDraft) {
      this.#edit(step.nextDraft, step.notice ?? null);
    }
    return step.result;
  }

  setRowQuantity(rowId: string, raw: string): boolean {
    const row = this.#state.draft.rows.find(r => r.id === rowId);
    if (!row) return false;
    const normalized = normalizeSalesQtyInput(raw, this.#state.draft.businessType);
    const hasNeg = normalized.startsWith('-');
    const hasPos = /^[1-9]/.test(normalized);
    const direction: 'POS' | 'NEG' = hasNeg ? 'NEG' : hasPos ? 'POS' : row.direction;
    const nextRows = this.#state.draft.rows.map(r => {
      if (r.id !== rowId) return r;
      if (r.size) {
        const nextQtys: Record<string, string> = normalized === '' ? {} : { [r.size.id]: normalized };
        return { ...r, direction, sizeQuantities: nextQtys, pendingQty: '' };
      }
      return { ...r, direction, pendingQty: normalized, sizeQuantities: {} };
    });

    const anyNeg = nextRows.some(r =>
      Object.values(r.sizeQuantities).some(v => v.trim().startsWith('-'))
      || Boolean(r.pendingQty?.trim().startsWith('-')),
    );
    const rawDiscount = this.#state.draft.orderDiscount.trim();
    const parsedDiscount = rawDiscount === '' ? 0n : parseYuanToMinor(rawDiscount);
    const hasNonZeroOrInvalidDiscount = parsedDiscount === null || parsedDiscount !== 0n;
    const preserveHistorical = Boolean(this.#state.draft.historicalSaleOrigin);
    const nextDiscount = !preserveHistorical && anyNeg && (rawDiscount === '' || hasNonZeroOrInvalidDiscount)
      ? '0.00'
      : this.#state.draft.orderDiscount;
    const notice = !preserveHistorical && anyNeg && hasNonZeroOrInvalidDiscount ? mixedSalesDiscountNotice : null;

    return this.#edit({ ...this.#state.draft, orderDiscount: nextDiscount, rows: nextRows }, notice);
  }

  addBatchSkuEntries(entries: readonly SalesBatchSkuInput[]): { readonly ok: boolean; readonly addedCount: number; readonly mergedCount: number; readonly message?: string } {
    if (this.#state.disposed || !this.#scope.active || entries.length === 0) {
      return { ok: false, addedCount: 0, mergedCount: 0 };
    }
    const step = computeBatchSalesSkuInsertion(
      this.#state.draft,
      entries,
      () => `sales-row-${++this.#nextRow}`,
    );
    if (step.nextDraft) {
      this.#edit(step.nextDraft, step.notice ?? null);
    }
    return step.response;
  }

  setRowSizeQuantity(rowId: string, sizeId: string, raw: string): boolean {
    const row = this.#state.draft.rows.find(r => r.id === rowId);
    if (!row) return false;
    const normalized = normalizeSalesQtyInput(raw, this.#state.draft.businessType);
    const matchedSku = row.skus.find(s => s.sizeId === sizeId);
    const nextSize = row.size ?? (matchedSku ? { id: matchedSku.sizeId, name: matchedSku.sizeName } : { id: sizeId, name: sizeId });
    const nextQtys = { ...row.sizeQuantities, [sizeId]: normalized };
    if (normalized === '') delete nextQtys[sizeId];
    const hasNeg = Object.values(nextQtys).some(v => v.trim().startsWith('-'));
    const hasPos = Object.values(nextQtys).some(v => /^[1-9]/.test(v.trim()));
    const direction: 'POS' | 'NEG' = hasNeg && !hasPos ? 'NEG' : hasPos && !hasNeg ? 'POS' : row.direction;
    const nextRows = this.#state.draft.rows.map(r => (r.id === rowId ? { ...r, size: nextSize, direction, sizeQuantities: nextQtys } : r));

    const anyNeg = nextRows.some(r => Object.values(r.sizeQuantities).some(v => v.trim().startsWith('-')));
    const rawDiscount = this.#state.draft.orderDiscount.trim();
    const parsedDiscount = rawDiscount === '' ? 0n : parseYuanToMinor(rawDiscount);
    const hasNonZeroOrInvalidDiscount = parsedDiscount === null || parsedDiscount !== 0n;
    const preserveHistorical = Boolean(this.#state.draft.historicalSaleOrigin);
    const nextDiscount = !preserveHistorical && anyNeg && (rawDiscount === '' || hasNonZeroOrInvalidDiscount)
      ? '0.00'
      : this.#state.draft.orderDiscount;
    const notice = !preserveHistorical && anyNeg && hasNonZeroOrInvalidDiscount ? mixedSalesDiscountNotice : null;

    return this.#edit({ ...this.#state.draft, orderDiscount: nextDiscount, rows: nextRows }, notice);
  }

  updateRowPricing(
    rowId: string,
    patch: Partial<Pick<SalesMatrixDraftRow, 'dealPrice' | 'discount' | 'pricingRule' | 'isGift' | 'zeroConfirmed'>>,
  ): boolean {
    const row = this.#state.draft.rows.find(r => r.id === rowId);
    if (!row) return false;
    const nextRow: SalesMatrixDraftRow = {
      ...row,
      ...patch,
      ...(patch.isGift === true ? { pricingRule: 'UNIT_PRICE', dealPrice: '0.00', discount: '', zeroConfirmed: false } : {}),
      ...(patch.isGift === false && row.isGift === true
        ? {
            dealPrice: defaultDealPriceForProduct(row.product, this.#state.draft.customer, this.#isOperationalSalesperson()),
            pricingRule: 'UNIT_PRICE',
            discount: '',
            zeroConfirmed: false,
          }
        : {}),
    };
    return this.#edit({
      ...this.#state.draft,
      rows: this.#state.draft.rows.map(r => (r.id === rowId ? nextRow : r)),
    });
  }

  removeRow(rowId: string): { readonly row: SalesMatrixDraftRow; readonly index: number } | null {
    const idx = this.#state.draft.rows.findIndex(r => r.id === rowId);
    if (idx < 0) return null;
    const removed = this.#state.draft.rows[idx]!;
    this.#edit({
      ...this.#state.draft,
      rows: this.#state.draft.rows.filter(r => r.id !== rowId),
    });
    return { row: removed, index: idx };
  }

  restoreRow(row: SalesMatrixDraftRow, index: number): boolean {
    if (this.#state.disposed || this.#state.draft.rows.some(r => r.id === row.id)) return false;
    const at = Math.max(0, Math.min(index, this.#state.draft.rows.length));
    const next = [...this.#state.draft.rows.slice(0, at), row, ...this.#state.draft.rows.slice(at)];
    return this.#edit({ ...this.#state.draft, rows: next });
  }

  addSettlement(): boolean {
    const draft = this.#state.draft;
    if (this.#state.disposed) return false;
    this.#touchedDefaults.add('settlement');
    this.#manualSettlementTouched = true;
    if (draft.settlements.length >= 3) {
      this.#publish({ notice: '最多添加 3 笔收退款，原输入已保留。' });
      return false;
    }
    let existingSettled = 0n;
    for (const row of draft.settlements) {
      if (isExplicitZeroSettlementRow(row)) continue;
      const amt = parseYuanToMinor(row.amount);
      if (amt === null) {
        this.#publish({ notice: '请先为已有收退款行填写有效金额，再添加下一笔。' });
        return false;
      }
      existingSettled += (row.direction === 'RECEIVE' ? 1n : -1n) * amt;
    }
    const money = computeSalesMatrixMoney({
      businessType: draft.businessType,
      orderDiscount: draft.orderDiscount,
      rows: draft.rows.map(r => ({ ...r, key: r.id })),
      settlements: draft.settlements,
      settlementFactsMissing: draft.settlementFactsMissing,
      preservesHistoricalSale: Boolean(draft.historicalSaleOrigin),
    });
    const remaining = money ? money.netDueMinor - existingSettled : null;
    const expectedDirection: 'RECEIVE' | 'REFUND' = (money && money.netDueMinor < 0n) || draft.businessType === 'RETURN' ? 'REFUND' : 'RECEIVE';
    const overshot = remaining !== null && ((remaining < 0n && expectedDirection === 'RECEIVE') || (remaining > 0n && expectedDirection === 'REFUND'));
    const singleAutoBalanced = draft.settlements.length === 1 && !this.#manualSettlementKeys.has(draft.settlements[0]!.key) && remaining === 0n;
    if (!singleAutoBalanced) {
      for (const row of draft.settlements) this.#manualSettlementKeys.add(row.key);
    }
    const autoFill = remaining !== null && remaining !== 0n && !overshot;
    const key = `local-settlement-${++this.#nextSettlement}`;
    if (singleAutoBalanced || overshot) this.#manualSettlementKeys.add(key);
    return this.#edit({
      ...draft,
      settlements: [
        ...draft.settlements,
        {
          key,
          method: null,
          account: null,
          direction: autoFill && remaining! < 0n ? 'REFUND' : expectedDirection,
          amount: autoFill ? formatMinorToYuan(remaining! < 0n ? -remaining! : remaining!) : '',
        },
      ],
    });
  }

  setSettlementMethod(key: string | null, method: CurrentSalesReferenceItem | null): boolean {
    const draft = this.#state.draft;
    this.#touchedDefaults.add('settlement');
    this.#manualSettlementTouched = true;
    if (key === null) {
      if (!method || draft.settlements.length >= 3) return false;
      const nextKey = `local-settlement-${++this.#nextSettlement}`;
      return this.#edit({
        ...draft,
        settlements: [...draft.settlements, {
          key: nextKey,
          method: structuredClone(method),
          account: null,
          direction: draft.businessType === 'RETURN' ? 'REFUND' : 'RECEIVE',
          amount: '',
        }],
      });
    }
    if (key === this.#defaultAutoSettlementKey) this.#defaultAutoSettlementKey = null;
    if (!method) {
      const targetRow = draft.settlements.find(r => r.key === key);
      if (targetRow && targetRow.amount.trim() === '') {
        this.#manualSettlementKeys.delete(key);
        return this.#edit({
          ...draft,
          settlements: draft.settlements.filter(r => r.key !== key),
        });
      }
    }
    return this.#edit({
      ...draft,
      settlements: draft.settlements.map(r => (r.key === key
        ? { ...r, method: method ? structuredClone(method) : null, account: null }
        : r)),
    });
  }

  setSettlementAccount(key: string, account: CurrentSalesReferenceItem | null): boolean {
    const draft = this.#state.draft;
    this.#touchedDefaults.add('settlement');
    this.#manualSettlementTouched = true;
    if (key === this.#defaultAutoSettlementKey) this.#defaultAutoSettlementKey = null;
    return this.#edit({
      ...draft,
      settlements: draft.settlements.map(r => (r.key === key
        ? { ...r, account: account ? structuredClone(account) : null }
        : r)),
    });
  }

  updateSignedSettlement(key: string | null, raw: string): boolean {
    if (this.#state.disposed) return false;
    this.#touchedDefaults.add('settlement');
    this.#manualSettlementTouched = true;
    const neg = raw.startsWith('-');
    const val = neg ? raw.slice(1) : raw;
    const direction: 'RECEIVE' | 'REFUND' = neg ? 'REFUND' : 'RECEIVE';
    const draft = this.#state.draft;
    if (key === null) {
      const nextKey = `local-settlement-${++this.#nextSettlement}`;
      this.#manualSettlementKeys.add(nextKey);
      return this.#edit({
        ...draft,
        settlements: [...draft.settlements, { key: nextKey, method: null, account: null, direction, amount: val }],
      });
    }
    this.#manualSettlementKeys.add(key);
    return this.#edit({
      ...draft,
      settlements: draft.settlements.map(r => (r.key === key ? { ...r, direction, amount: val } : r)),
    });
  }

  removeSettlement(key: string): boolean {
    this.#touchedDefaults.add('settlement');
    this.#manualSettlementTouched = true;
    this.#manualSettlementKeys.delete(key);
    return this.#edit({
      ...this.#state.draft,
      settlements: this.#state.draft.settlements.filter(r => r.key !== key),
    });
  }

  setExplicitCreditSale(enabled: boolean): boolean {
    if (this.#state.disposed) return false;
    this.#touchedDefaults.add('settlement');
    this.#manualSettlementTouched = true;
    this.#defaultAutoSettlementKey = null;
    this.#manualSettlementKeys.clear();
    if (enabled) {
      const key = `local-credit-${++this.#nextSettlement}`;
      this.#manualSettlementKeys.add(key);
      return this.#edit({
        ...this.#state.draft,
        settlements: [{ key, method: null, account: null, direction: 'RECEIVE', amount: '0' }],
      }, null, true);
    }
    return this.#edit({
      ...this.#state.draft,
      settlements: [],
    }, null, false);
  }

  createScanner(direction: 'IN' | 'OUT'): DocumentScanController {
    const scannedProducts = new WeakMap<object, { readonly product: CurrentFormProduct; readonly customerId: string | null; readonly skus: readonly CurrentFormSku[] }>();
    const controller = new DocumentScanController({
      timeoutMs: 3_000,
      scope: this.#scope,
      ...(this.#onAccessFailure ? { onAccessFailure: this.#onAccessFailure } : {}),
      target: () => {
        const { hall, warehouse, businessType } = this.#state.draft;
        if (!this.canScan) return null;
        if (direction === 'OUT' && businessType === 'RETURN') return null;
        return {
          key: `${this.#revision}:${direction}`,
          context: hall && warehouse
            ? { kind: 'SALES', hallId: entityId('hall', hall.id), warehouseId: entityId('warehouse', warehouse.id) }
            : { kind: 'SALES_DRAFT' },
        };
      },
      resolve: async (query, signal) => {
        const startedAt = Date.now();
        const result = await this.#reader.readBarcode!(query, signal);
        if (result.state !== 'FOUND' || signal.aborted) return result;
        const remainingMs = 2_500 - (Date.now() - startedAt);
        if (remainingMs <= 150) return result;
        const lookupBudgetMs = Math.min(1_200, remainingMs);
        const expectedCustomerId = this.#state.draft.customer?.id ?? null;
        const customerId = expectedCustomerId ? entityId('customer', expectedCustomerId) : undefined;
        const local = new AbortController();
        const onOuterAbort = () => local.abort();
        signal.addEventListener('abort', onOuterAbort, { once: true });
        const timer = setTimeout(() => local.abort(), lookupBudgetMs);
        try {
          const res = await this.#reader.readProducts({
            context: this.#catalogueContext(),
            search: result.sku.productCode,
            page: 1,
            pageSize: 20,
            ...(customerId ? { customerId } : {}),
          }, local.signal);
          const found = res.items.find(item => item.id === result.sku.productId);
          if (found) {
            let skus: readonly CurrentFormSku[] = [result.sku];
            if (found.sizeGroupId) {
              try {
                skus = await this.readProductSkusComplete(found.id, found.sizeGroupId, local.signal);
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
        const draft = this.#state.draft;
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
          const ok = this.#edit({
            ...draft,
            ...(resetDiscount ? { orderDiscount: '0.00' } : {}),
            rows: draft.rows.map(r => (r.id === existing.id
              ? { ...r, skus: nextSkus, phase: 'ready', sizeQuantities: { [result.sku.sizeId]: nextQ.toString() } }
              : r)),
          }, clearDiscount ? mixedSalesDiscountNotice : null);
          return { ok, message: ok ? `已录入 ${result.sku.skuCode}，数量 ${nextQ.toString()}。` : '当前草稿已关闭，未录入。' };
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
        const autoDeal = defaultDealPriceForProduct(product, draft.customer, this.#isOperationalSalesperson());
        const newRow: SalesMatrixDraftRow = {
          id: `sales-row-${++this.#nextRow}`,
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
        const ok = this.#edit({
          ...draft,
          ...(resetDiscount ? { orderDiscount: '0.00' } : {}),
          rows: [...draft.rows, newRow],
        }, clearDiscount ? mixedSalesDiscountNotice : null);
        return {
          ok,
          message: ok
            ? `已录入 ${result.sku.skuCode}，数量 ${delta.toString()}。${autoDeal ? `已自动带入单价 ¥${autoDeal}。` : '请补充成交单价。'}`
            : '当前草稿已关闭，未录入。',
        };
      },
    });
    controller.subscribe(() => {
      if (controller.getSnapshot().phase === 'loading') this.#loadingScanners.add(controller);
      else this.#loadingScanners.delete(controller);
    });
    return controller;
  }

  async initializeFromDetail(detail: SalesDetailDto, signal: AbortSignal): Promise<boolean> {
    const hydrated = await hydrateSavedSalesDraftDetail({
      detail,
      reader: this.#reader,
      readProductSkusComplete: (pid, sgId, sig) => this.readProductSkusComplete(pid, sgId, sig),
      isOperationalSalesperson: this.#isOperationalSalesperson(),
      allocateSavedRowId: () => `sales-saved-${++this.#nextRow}`,
      isStillActive: () => !this.#state.disposed && this.#scope.active,
      signal,
    });
    if (!hydrated) return false;

    this.#savedWarehouse = hydrated.savedWarehouse;
    this.#lastCustomerTier = hydrated.lastCustomerTier;
    this.#manualSettlementKeys.clear();
    this.#savedSettlementKeys.clear();
    this.#defaultAutoSettlementKey = null;
    for (const k of hydrated.savedSettlementKeys) this.#savedSettlementKeys.add(k);
    for (const k of hydrated.manualSettlementKeys) this.#manualSettlementKeys.add(k);

    this.#autoHallId = null;
    this.#autoCustomerId = null;
    this.#manualSettlementTouched = true;
    this.#revision++;
    this.#publish({
      draft: hydrated.draft,
      dirty: false,
      seeded: true,
      customerRefreshing: false,
      explicitCreditSale: this.#isCreditZeroDraft(hydrated.draft),
      errors: [],
      notice: null,
    });
    return true;
  }

  buildSaveProposal(
    salesId: string | null,
    originalLineIds: ReadonlySet<string> = new Set(),
    originalSettlementIds: ReadonlySet<string> = new Set(),
    originalNote: string | null = null,
  ): { readonly ok: true; readonly proposal: NativeSalesSaveProposal } | { readonly ok: false; readonly errors: readonly string[] } {
    if (this.#state.disposed || !this.#scope.active) return { ok: false, errors: ['页面会话已失效，请刷新重试。'] };
    if (this.hasActiveScan) return { ok: false, errors: ['正在核对条码，请等扫码完成再保存。'] };
    if (this.#state.customerRefreshing) return { ok: false, errors: ['正在更新新客户价格，请稍候片刻后再保存。'] };

    const compiled = compileSalesMatrixSaveProposal({
      draft: this.#state.draft,
      seeded: this.#state.seeded,
      savedWarehouse: this.#savedWarehouse,
      isOperationalSalesperson: this.#isOperationalSalesperson(),
      salesId,
      originalLineIds,
      originalSettlementIds,
      originalNote,
    });
    if (!compiled.ok) {
      this.#publish({ errors: compiled.errors, notice: compiled.notice });
      return { ok: false, errors: compiled.errors };
    }
    this.#publish({ errors: [], notice: null });
    return { ok: true, proposal: compiled.proposal };
  }

  reset(discardConfirmed = false): boolean {
    if (this.#state.disposed || (this.#state.dirty && !discardConfirmed)) return false;
    this.#salespersonDefaultClosed = false;
    this.#autoHallId = null;
    this.#autoCustomerId = null;
    this.#manualSettlementTouched = false;
    this.#touchedDefaults.clear();
    this.#manualSettlementKeys.clear();
    this.#savedSettlementKeys.clear();
    this.#defaultAutoSettlementKey = null;
    this.#savedWarehouse = null;
    this.#lastCustomerTier = null;
    this.#customerRefreshSeq++;
    this.#revision++;
    this.#publish({
      draft: createEmptySalesMatrixDraft(),
      dirty: false,
      seeded: false,
      customerRefreshing: false,
      explicitCreditSale: false,
      errors: [],
      notice: null,
    });
    return true;
  }

  readonly dispose = (): void => {
    if (this.#state.disposed) return;
    this.#touchedDefaults.clear();
    this.#manualSettlementKeys.clear();
    this.#savedSettlementKeys.clear();
    this.#loadingScanners.clear();
    this.#defaultAutoSettlementKey = null;
    this.#savedWarehouse = null;
    this.#customerRefreshSeq++;
    this.#scope.signal.removeEventListener('abort', this.dispose);
    this.#publish({
      draft: createEmptySalesMatrixDraft(),
      dirty: false,
      disposed: true,
      seeded: false,
      customerRefreshing: false,
      explicitCreditSale: false,
      errors: [],
      notice: null,
    });
    this.#listeners.clear();
  };
}

export function createV2SalesSession(
  runtime: V2Session,
  options: {
    readonly instanceId: string;
    readonly newRequestKey: () => string;
  },
) {
  const principal = runtime.auth.getSnapshot().principal;
  if (!principal) throw new Error('请先登录。');

  const scope = runtime.reads.createScope(options.instanceId);
  const reader = createSalesHttpReader(runtime.http);
  const viewReader = createSalesHttpReader(runtime.http, 'view-v1');
  const editReader = createSalesHttpReader(runtime.http, 'edit-v1');
  const current = createCurrentFormHttpReader(runtime.http);
  const references = createSalesFilterReferenceHttpReader(runtime.http);
  const ordinaryReader = createOrdinaryListReader(runtime.http);

  const list = new LatestQuery<SalesListQuery, NormalSalesPage | OrdinarySalesPage>({
    scope,
    execute: ordinaryReader.readSales,
  });

  let acceptedSequence = 0;
  let needsListRefresh = false;
  const stopList = list.subscribe(() => {
    const { phase, success } = list.getSnapshot();
    if (phase === 'success' && success && success.sequence !== acceptedSequence) {
      acceptedSequence = success.sequence;
      needsListRefresh = false;
    }
  });

  const editor = new SalesEditorSession({
    scope,
    principal,
    reader: editReader,
    documentListProfile: 'source-confirmed-ordinary-documents-v1',
    client: createSalesCommandHttpClient(runtime.http),
    newRequestKey: options.newRequestKey,
    onAccessFailure: runtime.onAccessFailure,
    existingReader: current,
  });

  let commitRevision = editor.getSnapshot().commitRevision;
  const stopCommands = editor.subscribe(() => {
    const rev = editor.getSnapshot().commitRevision;
    if (rev !== commitRevision) {
      commitRevision = rev;
      needsListRefresh = true;
      list.cancel();
    }
  });

  const matrix = new V2SalesMatrixSession(scope, current, runtime.onAccessFailure);
  const staffReader = createStaffSettingsHttpReader(runtime.http);

  const readStaffOptions = async (signal: AbortSignal): Promise<readonly V2SalesStaffOption[]> => {
    const auth = runtime.auth.getSnapshot();
    if (signal.aborted) throw new HttpQueryError('aborted', 'QUERY_ABORTED');
    if (auth.phase !== 'authenticated' || !auth.principal) throw new HttpQueryError('unauthenticated', 'UNAUTHENTICATED');
    const op = effectiveOperationalRole(auth.principal);
    if (!scope.active) throw new HttpQueryError('forbidden', 'FORBIDDEN');
    const collected: V2SalesStaffOption[] = [];
    for (let page = 1; page <= 20; page++) {
      if (op === 'ADMIN') {
        const res = await staffReader.readList({
          parameters: { search: '', page, pageSize: 20, employmentStatus: '在职', role: '', hallId: null, loginStatus: '' },
          signal,
          identity: scope.identity,
          routeInstanceId: scope.routeInstanceId,
          entityId: null,
        });
        if (signal.aborted) return [];
        for (const item of res.items) {
          collected.push({
            id: item.id,
            name: item.name,
            hallId: item.hall?.id ?? null,
            hallName: item.hall?.name ?? null,
            role: item.role || null,
          });
        }
        if (page * 20 >= res.total || res.items.length === 0) break;
      } else {
        const res = await current.readSalesReferences({ kind: 'salesperson', hallId: null, search: '', page, pageSize: 20 }, signal);
        if (signal.aborted) return [];
        const total = Number(res.exactTotal);
        for (const item of res.items) {
          collected.push({
            id: item.id,
            name: item.name,
            hallId: item.hallId ?? null,
            hallName: item.hallName ?? null,
            role: null,
          });
        }
        if (!Number.isSafeInteger(total) || page * 20 >= total || res.items.length === 0) break;
      }
    }
    return collected;
  };

  return Object.freeze({
    ordinary: true as const,
    get needsListRefresh() { return needsListRefresh; },
    scope,
    reader,
    readViewDetail: viewReader.readDetail,
    readEditDetail: editReader.readDetail,
    references,
    current,
    list,
    readOrdinaryList: ordinaryReader.readSales,
    readTotals: ordinaryReader.readSalesTotals,
    readStaffOptions,
    editor,
    matrix,
    currentEmployee: { id: principal.staffId, name: principal.staffName ?? null, hallId: principal.hallId },
    dispose() {
      stopList();
      stopCommands();
      scope.dispose();
      list.dispose();
      editor.dispose();
      matrix.dispose();
    },
  });
}

export type V2SalesSession = ReturnType<typeof createV2SalesSession>;

export function canLeaveV2Sales(session: V2SalesSession, scanPendingCount = 0): boolean {
  if (!session.scope.active) return true;
  if (session.editor.getSnapshot().command.write.phase === 'committed') return true;
  const m = session.matrix.getSnapshot();
  return scanPendingCount === 0
    && !session.matrix.hasActiveScan
    && !m.customerRefreshing
    && session.editor.canLeave()
    && !m.dirty;
}
