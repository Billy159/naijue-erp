import type {
  CurrentFormLineContext,
  CurrentFormProduct,
  CurrentFormSku,
  CurrentSalesReferenceItem,
} from '../../../../../../packages/application/src/current-form-ports.ts';
import type { DictionarySizeGroup } from '../../../../../../packages/application/src/dictionary-read-ports.ts';
import {
  parseNativeSalesSaveProposal,
  type NativeSalesSaveProposal,
} from '../../../../../../packages/application/src/native-sales-preparation.ts';
import { effectiveOperationalRole } from '../../../../../../packages/domain/src/roles.ts';
import { discountUnitPrice } from '../../../../../../packages/domain/src/sales-money.ts';
import { businessDate, entityId, minorAmount, quantity } from '../../../../../../packages/domain/src/values.ts';
import { DocumentScanController } from '../../../components/document-scan-controller.ts';
import { currentBusinessDate } from '../../../current-form/business-date.ts';
import { defaultDocumentFit } from '../../../current-form/document-fit-default.ts';
import { createSalesExistingPreparationHttpClient } from '../../../current-form/existing-document-preparation.ts';
import { createCurrentFormHttpReader } from '../../../current-form/http-reader.ts';
import { salesBusinessMode, salesBusinessType, type SalesBusinessMode } from '../../../current-form/sales-business-mode.ts';
import { mixedSalesDiscountNotice } from '../../../current-form/sales-proposal.ts';
import { BoundedReadPool, readCompleteSkuPages } from '../../../loading/bounded-read-pool.ts';
import { LatestQuery } from '../../../loading/latest-query.ts';
import type { ReadScope } from '../../../loading/read-scope.ts';
import { createSalesCommandHttpClient } from '../../../sales/commands/http-client.ts';
import { SalesEditorSession } from '../../../sales/commands/editor-session.ts';
import { salesInputMoney } from '../../../sales/commands/form-model.ts';
import type { SalesDetailDto, SalesLineDto, SalesListQuery } from '../../../sales/contracts.ts';
import { createSalesFilterReferenceHttpReader, createSalesHttpReader } from '../../../sales/http-reader.ts';
import { createStaffSettingsHttpReader } from '../../../staff-settings/http-client.ts';
import { HttpQueryError } from '../../../transport/http-query.ts';
import {
  createOrdinaryListReader,
  type NormalSalesPage,
  type NormalSalesRow,
  type OrdinarySalesPage,
} from '../../../app/runtime/documents/normal-list-reader.ts';
import type { V2Session } from '../../app/runtime.ts';
import {
  computeSalesMatrixLiveSummary,
  computeSalesMatrixMoney,
  defaultDealPriceForProduct,
  formatMinorToYuan,
  formatTenthsToDisplay,
  isExplicitZeroSettlementRow,
  isNonRetailCustomer,
  normalizeSalesQtyInput,
  parseDiscountTenths,
  parseTolerantYuanToMinor,
  parseYuanToMinor,
  productReferencePrice,
  resolveSalesRowPriceDisplay,
  salesMatrixMergeKey,
  type SalesSettlementInputLike,
} from './sales-v2-core.ts';

export type { NormalSalesRow };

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

function emptyDraft(): SalesMatrixDraft {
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

function defaultColorFitAndSize(skus: readonly CurrentFormSku[]): {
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
      draft: emptyDraft(),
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
    // Keep retail auto-settlement amount blank so clerk explicitly verifies & types the received amount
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

  /** Apply current positive unpaid difference directly into orderDiscount (抹零) without overwriting manual settlements. */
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
    // Lock current settlement rows as manual so #syncAutoSettlements does not alter the paid amount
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
      // Switching back to a retail customer clears explicit wholesale credit-sale placeholder row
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
      // Load SKUs before inserting the row so color/fit/size appear hydrated immediately with zero flash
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
    const row = this.#state.draft.rows.find(r => r.id === rowId);
    if (!row || row.phase !== 'ready' || !nextId) return { status: 'noop' };

    const findLabel = (specKind: 'color' | 'fit' | 'size', id: string): string | null => {
      const hit = row.skus.find(s => (specKind === 'color' ? s.colorId === id : specKind === 'fit' ? s.fitId === id : s.sizeId === id));
      if (hit) return specKind === 'color' ? hit.colorName : specKind === 'fit' ? hit.fitName : hit.sizeName;
      const fromExtra = extraSpecs?.find(s => s.id === id);
      if (fromExtra) return fromExtra.name;
      const existing = specKind === 'color' ? row.color : specKind === 'fit' ? row.fit : row.size;
      return existing && existing.id === id ? existing.name : null;
    };
    const nextLabel = findLabel(kind, nextId);
    if (!nextLabel) return { status: 'noop' };

    const nextColor = kind === 'color' ? { id: nextId, name: nextLabel } : row.color;
    let nextFit = kind === 'fit' ? { id: nextId, name: nextLabel } : row.fit;
    let nextSize = kind === 'size' ? { id: nextId, name: nextLabel } : row.size;

    // When color changes, ensure fit is still valid for the new color
    if (kind === 'color' && nextColor) {
      const fitsForColor = row.skus.filter(s => s.colorId === nextColor.id);
      if (!nextFit || !fitsForColor.some(s => s.fitId === nextFit!.id)) {
        const autoFit = defaultDocumentFit(row.skus, nextColor.id);
        nextFit = autoFit ? { id: autoFit.id, name: autoFit.name } : null;
      }
    }
    // When color or fit changes, ensure size is still valid under the new color+fit
    if ((kind === 'color' || kind === 'fit') && nextColor && nextFit) {
      const sizesForSpec = row.skus.filter(s => s.colorId === nextColor.id && s.fitId === nextFit!.id);
      if (nextSize && !sizesForSpec.some(s => s.sizeId === nextSize!.id)) {
        nextSize = sizesForSpec.length === 1 ? { id: sizesForSpec[0]!.sizeId, name: sizesForSpec[0]!.sizeName } : null;
      } else if (!nextSize && sizesForSpec.length === 1) {
        nextSize = { id: sizesForSpec[0]!.sizeId, name: sizesForSpec[0]!.sizeName };
      }
    }

    if (nextColor?.id === row.color?.id && nextFit?.id === row.fit?.id && nextSize?.id === row.size?.id) {
      return { status: 'noop' };
    }

    const curQty = getSalesRowQuantity(row);

    // Check if another SKU row matches the exact same product + color + fit + size + pricing signature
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
      const existingTarget = this.#state.draft.rows.find(other => other.id !== rowId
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
            status: 'needs-merge',
            targetRowId: existingTarget.id,
            nextColor,
            nextFit,
            nextSize,
            movingQuantity: movingQty.toString(),
          };
        }
        const prevRaw = (existingTarget.sizeQuantities[nextSize.id] ?? '').trim();
        const prevQ = /^-?[1-9]\d{0,18}$/.test(prevRaw) ? BigInt(prevRaw) : 0n;
        const addQ = /^-?[1-9]\d{0,18}$/.test(curQty.trim()) ? BigInt(curQty.trim()) : 0n;
        const sum = prevQ + addQ;
        const mergedQtys: Record<string, string> = sum === 0n ? {} : { [nextSize.id]: sum.toString() };
        const nextRows = this.#state.draft.rows
          .filter(r => r.id !== rowId)
          .map(r => (r.id === existingTarget.id ? { ...r, sizeQuantities: mergedQtys } : r));
        this.#edit({ ...this.#state.draft, rows: nextRows });
        return { status: 'updated', targetRowId: existingTarget.id, nextColor, nextFit, nextSize };
      }
    }

    const nextRows = this.#state.draft.rows.map(r => {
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
    this.#edit({ ...this.#state.draft, rows: nextRows });
    return {
      status: 'updated',
      targetRowId: rowId,
      ...(nextColor ? { nextColor } : {}),
      ...(nextFit ? { nextFit } : {}),
      ...(nextSize ? { nextSize } : {}),
    };
  }

  /**
   * Inline multi-select spec split (color / fit / size):
   * - 1 selected id delegates to replaceRowSpec (preserving duplicate merge prompt).
   * - >=2 selected ids splits the row in-place into multiple independent SKU rows right underneath,
   *   carrying quantity & pricing, freezing saved DISCOUNT clones to UNIT_PRICE, merging exact duplicates,
   *   and enforcing the 200-line cap.
   */
  replaceRowSpecsMultiple(
    rowId: string,
    kind: 'color' | 'fit' | 'size',
    nextIds: readonly string[],
    extraSpecs?: readonly SalesMatrixSpec[],
  ): SalesRowSpecReplaceResult & { readonly createdCount?: number; readonly mergedCount?: number } {
    const deduped = [...new Set(nextIds.filter(Boolean))];
    if (deduped.length === 0) return { status: 'noop' };
    if (deduped.length === 1) return this.replaceRowSpec(rowId, kind, deduped[0]!, false, extraSpecs);

    const draft = this.#state.draft;
    const rowIndex = draft.rows.findIndex(r => r.id === rowId);
    const row = rowIndex >= 0 ? draft.rows[rowIndex] : undefined;
    if (!row || row.phase !== 'ready') return { status: 'noop' };

    const findSpec = (specKind: 'color' | 'fit' | 'size', id: string): SalesMatrixSpec | null => {
      const hit = row.skus.find(s => (specKind === 'color' ? s.colorId === id : specKind === 'fit' ? s.fitId === id : s.sizeId === id));
      if (hit) {
        return { id, name: specKind === 'color' ? hit.colorName : specKind === 'fit' ? hit.fitName : hit.sizeName };
      }
      const fromExtra = extraSpecs?.find(s => s.id === id);
      if (fromExtra) return fromExtra;
      // Preserve historical / disabled spec already attached to a saved row
      const existing = specKind === 'color' ? row.color : specKind === 'fit' ? row.fit : row.size;
      return existing && existing.id === id ? existing : null;
    };

    const resolvedSpecs = deduped
      .map(id => findSpec(kind, id))
      .filter((item): item is SalesMatrixSpec => item !== null);
    if (resolvedSpecs.length === 0) return { status: 'noop' };
    if (resolvedSpecs.length === 1) return this.replaceRowSpec(rowId, kind, resolvedSpecs[0]!.id, false, extraSpecs);

    const rawQty = getSalesRowQuantity(row).trim();
    const carriedQty = rawQty || (row.direction === 'NEG' ? '-1' : '1');
    const carriedNum = /^-?[1-9]\d{0,18}$/.test(carriedQty) ? BigInt(carriedQty) : 0n;
    const hadSavedLines = Object.keys(row.sourceLineBySize).length > 0;
    const freezeSavedDiscount = hadSavedLines && row.pricingRule === 'DISCOUNT' && row.isGift !== true;
    const frozenPrice = freezeSavedDiscount ? resolveSalesRowPriceDisplay(row) : null;

    // Build working list excluding the original row (we will re-insert the split rows at rowIndex)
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

      // Check duplicate merge against existing rows + already inserted rows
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

      const id = !usedOriginalRowId ? row.id : `sales-row-${++this.#nextRow}`;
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
      if (hitLineLimit) {
        this.#edit(draft, '本单明细已达 200 行上限，部分规格未展开。');
      }
      return { status: 'noop' };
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
    const notice = notices.length > 0 ? notices.join('；') : null;
    this.#edit({ ...draft, orderDiscount: nextDiscount, rows: finalRows }, notice);
    return {
      status: 'updated',
      ...(firstRowId ? { targetRowId: firstRowId } : {}),
      createdCount,
      mergedCount,
    };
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

  /** Batch-append SKU lines expanded from the wholesale size-matrix quick entry modal. */
  addBatchSkuEntries(entries: readonly SalesBatchSkuInput[]): { readonly ok: boolean; readonly addedCount: number; readonly mergedCount: number; readonly message?: string } {
    if (this.#state.disposed || !this.#scope.active || entries.length === 0) {
      return { ok: false, addedCount: 0, mergedCount: 0 };
    }
    const draft = this.#state.draft;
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
          id: `sales-row-${++this.#nextRow}`,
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
        ok: false,
        addedCount: 0,
        mergedCount: 0,
        message: hitLineLimit ? '本单明细已达 200 行上限，无法继续新增明细。' : '未录入有效数量。',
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
    const finalNotice = notices.length ? notices.join('；') : null;

    this.#edit({ ...draft, orderDiscount: nextDiscount, rows: nextRows }, finalNotice);
    return {
      ok: true,
      addedCount,
      mergedCount,
      ...(hitLineLimit ? { message: '本单明细已达 200 行上限，部分规格未加入。' } : {}),
    };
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

  // --- Settlements (max 3 rows, exact parity with online sales-proposal.ts) ---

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

  // --- Barcode scanner ---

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

  // --- Initialize from saved DRAFT detail ---

  async initializeFromDetail(detail: SalesDetailDto, signal: AbortSignal): Promise<boolean> {
    const h = detail.document.header;
    if (this.#state.disposed || !this.#scope.active || h.hallId === null || h.status !== 'DRAFT') return false;
    const hallId = entityId('hall', h.hallId);
    const skuIds = [...new Set(detail.document.lines.map(l => entityId('sku', l.skuId)))];
    const batch = await this.#reader.readSavedEditSkuBatch({ context: { kind: 'SALES', hallId }, skuIds }, signal);
    if (signal.aborted || this.#state.disposed || !this.#scope.active) return false;

    const skuById = new Map(batch.skus.map(s => [s.id as string, s]));
    const sgByProductId = new Map(
      batch.products.flatMap(p => (p.state === 'ELIGIBLE' ? [[p.productId as string, p.sizeGroupId] as const] : [])),
    );

    // Fetch complete SKUs for all products in the draft so inline color/fit/size editing works immediately
    const productTargets = [...new Map(batch.skus.map(s => [s.productId as string, sgByProductId.get(s.productId) ?? s.sizeGroupId] as const)).entries()];
    const allSkusByProduct = new Map<string, readonly CurrentFormSku[]>();
    await Promise.all(productTargets.map(async ([pid, sgId]) => {
      try {
        const items = await this.readProductSkusComplete(pid, sgId, signal);
        allSkusByProduct.set(pid, items);
      } catch {
        allSkusByProduct.set(pid, batch.skus.filter(s => s.productId === pid));
      }
    }));
    if (signal.aborted || this.#state.disposed || !this.#scope.active) return false;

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

    // Hydrate category for all drafts (so live footer categories stay accurate when edited),
    // and also hydrate wholesalePrices/lastDealPrice for non-retail non-salesperson drafts.
    const hydrateWholesale = !this.#isOperationalSalesperson() && isNonRetailCustomer(customer);
    const hydratedCatalogByProductId = new Map<string, CurrentFormProduct>();
    {
      const uniqueTargets = [...new Map(batch.skus.map(s => [s.productId as string, s.productCode] as const)).entries()];
      const typedCustomerId = hydrateWholesale ? entityId('customer', h.customerId) : undefined;
      await Promise.all(uniqueTargets.map(async ([pid, code]) => {
        try {
          for (let page = 1; page <= 20; page++) {
            const res = await this.#reader.readProducts({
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
      if (signal.aborted || this.#state.disposed || !this.#scope.active) return false;
    }

    // Map each persisted sales line 1:1 into an independent SKU draft row preserving exact lineNo order
    const restoredRows: SalesMatrixDraftRow[] = [];
    for (const line of detail.document.lines) {
      const sku = skuById.get(line.skuId);
      if (!sku) return false;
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
        id: `sales-saved-${++this.#nextRow}`,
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

    this.#savedWarehouse = { hallId: h.hallId, warehouseId: h.warehouseId };
    this.#lastCustomerTier = customer.priceTier ?? null;
    this.#manualSettlementKeys.clear();
    this.#savedSettlementKeys.clear();
    this.#defaultAutoSettlementKey = null;
    for (const s of settlements) {
      if (s.key !== 'local-settlement-saved-zero') this.#savedSettlementKeys.add(s.key);
    }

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
    if (!singleBalancedSaved) {
      for (const s of settlements) this.#manualSettlementKeys.add(s.key);
    }

    this.#autoHallId = null;
    this.#autoCustomerId = null;
    this.#manualSettlementTouched = true;
    this.#revision++;
    this.#publish({
      draft,
      dirty: false,
      seeded: true,
      customerRefreshing: false,
      explicitCreditSale: this.#isCreditZeroDraft(draft),
      errors: [],
      notice: null,
    });
    return true;
  }

  /** Compile current matrix state into an authoritative NativeSalesSaveProposal. */
  buildSaveProposal(
    salesId: string | null,
    originalLineIds: ReadonlySet<string> = new Set(),
    originalSettlementIds: ReadonlySet<string> = new Set(),
    originalNote: string | null = null,
  ): { readonly ok: true; readonly proposal: NativeSalesSaveProposal } | { readonly ok: false; readonly errors: readonly string[] } {
    if (this.#state.disposed || !this.#scope.active) return { ok: false, errors: ['页面会话已失效，请刷新重试。'] };
    if (this.hasActiveScan) return { ok: false, errors: ['正在核对条码，请等扫码完成再保存。'] };
    if (this.#state.customerRefreshing) return { ok: false, errors: ['正在更新新客户价格，请稍候片刻后再保存。'] };

    const draft = this.#state.draft;
    const errors: string[] = [];

    try { businessDate(draft.businessDate); } catch { errors.push('请选择有效的单据日期。'); }
    if (!draft.hall) errors.push('请选择营业厅。');
    if (!draft.salesperson && !this.#state.seeded) errors.push('请选择营业员。');
    if (!draft.customer) errors.push('请选择客户。');
    if (!draft.warehouse) errors.push('请选择出库仓。');
    if (
      draft.hall && draft.warehouse && draft.warehouse.hallId !== null && draft.warehouse.hallId !== draft.hall.id
      && !(this.#savedWarehouse?.hallId === draft.hall.id && this.#savedWarehouse.warehouseId === draft.warehouse.id)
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

        // Fresh sizes added into an existing saved DISCOUNT row freeze to displayed UNIT_PRICE so stale snapshot referencePrice never triggers SALES_DISPLAYED_PRICE_CHANGED.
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

    // Settlement checks
    const money = computeSalesMatrixMoney({
      businessType: draft.businessType,
      orderDiscount: draft.orderDiscount,
      rows: draft.rows.map(r => ({ ...r, key: r.id })),
      settlements: draft.settlements,
      settlementFactsMissing: draft.settlementFactsMissing,
      preservesHistoricalSale: Boolean(draft.historicalSaleOrigin),
    });
    const isSp = this.#isOperationalSalesperson();
    const requiresPayment = isSp && !draft.settlementFactsMissing && (money === null || money.netDueMinor !== 0n);
    if (requiresPayment && (draft.settlements.length === 0 || draft.settlements.every(r => r.amount.trim() === ''))) {
      errors.push('请填写实际收退款金额。');
    } else if (!isSp && !draft.settlementFactsMissing && isNonRetailCustomer(draft.customer)
      && (money === null || money.netDueMinor !== 0n)
      && (draft.settlements.length === 0 || draft.settlements.every(r => r.amount.trim() === ''))) {
      errors.push('请填写收款金额，或勾选「本单挂账」。');
    }

    const isZeroNet = money !== null && money.netDueMinor === 0n;
    const compiledSettlements: NativeSalesSaveProposal['settlements'][number][] = [];
    draft.settlements.forEach((row, index) => {
      const label = `第 ${index + 1} 笔${row.direction === 'REFUND' ? '退款' : '收款'}`;
      if (!row.method && !row.account && row.amount.trim() === '' && row.direction === 'RECEIVE') return;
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
      this.#publish({ errors, notice: '请先修正标红提示后再保存。' });
      return { ok: false, errors };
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
      this.#publish({ errors: [], notice: null });
      return { ok: true, proposal };
    } catch {
      const msg = '部分填写内容不合要求，请核对商品单价、抹零金额（不超过商品总额）及收退款信息后再保存。';
      this.#publish({ errors: [msg], notice: msg });
      return { ok: false, errors: [msg] };
    }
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
      draft: emptyDraft(),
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
      draft: emptyDraft(),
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
    existingPreparation: createSalesExistingPreparationHttpClient(runtime.http),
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
