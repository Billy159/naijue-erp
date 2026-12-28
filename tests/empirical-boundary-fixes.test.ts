import { setTimeout as delay } from "node:timers/promises";
import { execFileSync } from "node:child_process";
import { createCatalogBootstrapHttpPlugin } from "../apps/api/src/catalog-bootstrap-http.ts";
import { createDictionaryReadHttpPlugin } from "../apps/api/src/dictionary-read-http.ts";
import { PostgresDictionaryReadReader } from "../adapters/postgres/src/dictionary-read-reader.ts";
import { setCatalogRoute, bindCatalog, catalogAccess, clearCatalogBootstrapMemory, ensureCatalogBootstrap } from "../apps/web/src/catalog/bootstrap-client.ts";
import { createCurrentFormHttpReader } from "../apps/web/src/current-form/http-reader.ts";
import { createDispatchReferenceHttpClient } from "../apps/web/src/dispatch/api.ts";
import type { HttpQueryOptions } from "../apps/web/src/transport/http-query.ts";
import { createProductColorPhotoHttpPlugin } from "../apps/api/src/product-color-photo-http.ts";
import { PostgresPostingBalances } from "../adapters/postgres/src/inventory-posting-balances.ts";
import { PostgresCatalogBootstrapReader } from "../adapters/postgres/src/catalog-bootstrap-reader.ts";
import { PostgresProductColorPhotoStore } from "../adapters/postgres/src/product-color-photo-store.ts";
import { productMaintenanceReads } from "../adapters/postgres/src/product-maintenance-store.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { deflateSync } from "node:zlib";
import pg from "pg";
import { BoundedPostgresPool } from "../adapters/postgres/src/bounded-pool.ts";
import { PostgresDispatchReferenceStore } from "../adapters/postgres/src/dispatch-reference-store.ts";
import { PostgresFinanceQueryReader } from "../adapters/postgres/src/finance-query-reader.ts";
import { PostgresLabelPrintingStore } from "../adapters/postgres/src/label-printing-store.ts";
import { MvccDomainCache } from "../adapters/postgres/src/mvcc-domain-cache.ts";
import type { PgPool } from "../adapters/postgres/src/pg-transactions.ts";
import { PostgresReplenishmentStore } from "../adapters/postgres/src/replenishment-store.ts";
import { createDbRuntimeSession } from "../adapters/postgres/src/db-runtime-session.ts";
import { createDispatchReferenceHttpPlugin } from "../apps/api/src/dispatch-reference-http.ts";
import { createPurchaseHttpPlugin } from "../apps/api/src/purchase-http.ts";
import { parseFinanceDocumentValues } from "../packages/application/src/finance-service.ts";
import type { AnalysisListFilter, StockCell } from "../packages/application/src/merchandise-analysis-contracts.ts";
import { buildAnalysisList } from "../packages/application/src/merchandise-analysis-engine.ts";
import { emptyHallFacts, projectProduct, type ProductFacts } from "../packages/application/src/merchandise-analysis-projection.ts";
import { assertActiveSalesWrite } from "../packages/application/src/native-sales-preparation.ts";
import type {
  PurchaseActor,
  PurchaseAuditRow,
  PurchaseDocument,
  PurchaseReceiptRow,
  PurchaseTransaction,
  PurchaseUnitOfWork,
  StoredPurchase,
} from "../packages/application/src/purchase-ports.ts";
import { createPurchaseService } from "../packages/application/src/purchase-service.ts";
import { createNativeTransactionSalesBusinessRules, type NativeSalesReferenceFacts } from "../packages/application/src/sales-native-facts.ts";
import type { InventoryBalanceRow, InventoryLedgerRow } from "../packages/domain/src/inventory.ts";
import { NegativeStockError } from "../packages/domain/src/negative-stock-error.ts";
import { businessDate, entityId, minorAmount, quantity, version, type EntityId, type EntityKind, type MinorAmount } from "../packages/domain/src/values.ts";
import Fastify from "fastify";

const UID = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const EID = <K extends EntityKind>(kind: K, n: number): EntityId<K> => entityId(kind, UID(n));

function makeSyntheticBtwBuffer(tag = "v1"): Buffer {
  const textBuf = Buffer.from(`号型${tag}`, "utf16le");
  const mfc = Buffer.concat([Buffer.from([0xff, 0xfe, 0xff, textBuf.length / 2]), textBuf]);
  const compressed = deflateSync(mfc, { level: 6 });
  return Buffer.concat([
    Buffer.from("Bar Tender Format\0"),
    Buffer.from("49454e44ae4260820001", "hex"),
    compressed,
  ]);
}

test("Bug 2: finance document validation blocks mixed-sign settlement siphoning while preserving mixed-sign red-ink category lines", () => {
  assert.throws(
    () => parseFinanceDocumentValues({
      docKind: "EXPENSE",
      businessDate: "2026-12-15",
      scopeKind: "HQ",
      hallId: null,
      partyKind: null,
      partyId: null,
      adjustDirection: null,
      fromAccountId: null,
      toAccountId: null,
      totalAmount: "100.00",
      discountAmount: "0.00",
      excludeFromProfit: false,
      note: "对冲套现拦截",
      lines: [{ categoryId: UID(41), amount: "100.00", purpose: "办公费" }],
      settlements: [
        { paymentAccountId: UID(21), paymentMethodId: UID(25), amount: "1000.00" },
        { paymentAccountId: UID(22), paymentMethodId: UID(25), amount: "-900.00" },
      ],
    }),
    { code: "INVALID_FINANCE_INPUT" },
  );

  // Legitimate mixed-sign EXPENSE lines (+268.00, +33.20, -3.00 = +298.20) with same-sign settlement (+298.20) remain valid
  const legitimate = parseFinanceDocumentValues({
    docKind: "EXPENSE",
    businessDate: "2026-12-15",
    scopeKind: "HQ",
    hallId: null,
    partyKind: null,
    partyId: null,
    adjustDirection: null,
    fromAccountId: null,
    toAccountId: null,
    totalAmount: "298.20",
    discountAmount: "0.00",
    excludeFromProfit: false,
    note: "水电退差",
    lines: [
      { categoryId: UID(41), amount: "268.00", purpose: "电费" },
      { categoryId: UID(41), amount: "33.20", purpose: "水费" },
      { categoryId: UID(41), amount: "-3.00", purpose: "退费冲减" },
    ],
    settlements: [{ paymentAccountId: UID(21), paymentMethodId: UID(25), amount: "298.20" }],
  });
  assert.equal(legitimate.totalAmount, "298.20");
});

test("Bug 3 & Bug 4: sales rules block mixed RECEIVE+REFUND siphoning, opposite-sign settlements, SALESPERSON partial-settlement credit, and pure-negative active SALE", async () => {
  // Bug 4: active SALE requires >= 1 positive line; pure-negative active SALE is rejected while mixed SALE and RETURN pass
  assert.throws(
    () => assertActiveSalesWrite("SALE", [{ quantity: "-5" }]),
    { code: "INVALID_BUSINESS_TYPE" },
  );
  assert.doesNotThrow(() => assertActiveSalesWrite("SALE", [{ quantity: "5" }, { quantity: "-2" }]));
  assert.doesNotThrow(() => assertActiveSalesWrite("RETURN", [{ quantity: "-5" }]));

  const salesId = EID("sales", 101);
  const hallId = EID("hall", 10);
  const whId = EID("warehouse", 11);
  const custId = EID("customer", 12);
  const staffId = EID("staff", 13);
  const skuId = EID("sku", 14);
  const prodId = EID("product", 15);
  const accA = EID("paymentAccount", 16);
  const accB = EID("paymentAccount", 17);
  const pmId = EID("paymentMethod", 18);

  const makeFacts = (actorRole: "ADMIN" | "SALESPERSON"): NativeSalesReferenceFacts => ({
    salesId,
    actorRole,
    hall: { id: hallId, enabled: true, defaultCustomerId: custId },
    warehouse: { id: whId, hallId, enabled: true },
    customer: { id: custId, enabled: true },
    salesperson: { id: staffId, employmentStatus: "在职" },
    skus: [{
      id: skuId,
      productId: prodId,
      enabled: true,
      snapshot: { productCode: "NJ-1", productName: "夹克", colorName: "黑", fitName: "A版", sizeName: "175/L" },
    }],
    products: [{ id: prodId, enabled: true, referencePrice: minorAmount("100000"), minimumPrice: minorAmount("50000") }],
    paymentAccounts: [
      { id: accA, enabled: true, methodId: pmId, methodEnabled: true },
      { id: accB, enabled: true, methodId: pmId, methodEnabled: true },
    ],
    barcodes: [],
    retainedLines: [],
  });

  const makeDraft = (settlements: readonly { id: EntityId<"settlement">; paymentAccountId: EntityId<"paymentAccount">; direction: "RECEIVE" | "REFUND"; amount: MinorAmount }[]) => ({
    header: {
      id: salesId,
      number: "SA-2026-12-0001",
      businessType: "SALE" as const,
      businessDate: businessDate("2026-12-15"),
      hallId,
      customerId: custId,
      salespersonId: staffId,
      warehouseId: whId,
      note: null,
      orderDiscount: minorAmount("0"),
      grossAmount: minorAmount("100000"),
      netDue: minorAmount("100000"),
    },
    lines: [{
      id: EID("salesLine", 201),
      salesId,
      lineNo: 1,
      skuId,
      quantity: quantity("1"),
      isCurrent: true as const,
      referencePrice: minorAmount("100000"),
      dealPrice: minorAmount("100000"),
      pricingRule: "UNIT_PRICE" as const,
      discountTenths: null,
      zeroConfirmed: false,
      lineAmount: minorAmount("100000"),
      allocatedDiscount: minorAmount("0"),
      isGift: false,
      snapshot: { productCode: "NJ-1", productName: "夹克", colorName: "黑", fitName: "A版", sizeName: "175/L", barcode: null },
    }],
    settlements: settlements.map((s, i) => ({
      id: s.id,
      salesId,
      lineNo: i + 1,
      paymentAccountId: s.paymentAccountId,
      paymentMethodId: pmId,
      direction: s.direction,
      amount: s.amount,
    })),
  });

  const rules = createNativeTransactionSalesBusinessRules();
  const txFor = (role: "ADMIN" | "SALESPERSON") => ({
    getCurrentSalesReferenceFacts: async () => makeFacts(role),
  }) as unknown as Parameters<typeof rules.assertDraftChange>[2];

  // 3a: Mixed RECEIVE 1100 + REFUND 100 siphoning on +1000 order is blocked even for ADMIN
  await assert.rejects(
    () => Promise.resolve(rules.assertDraftChange(undefined, makeDraft([
      { id: EID("settlement", 301), paymentAccountId: accA, direction: "RECEIVE", amount: minorAmount("110000") },
      { id: EID("settlement", 302), paymentAccountId: accB, direction: "REFUND", amount: minorAmount("10000") },
    ]), txFor("ADMIN"), "RUNTIME_LEDGER")),
    { code: "INVALID_SETTLEMENT" },
  );

  // 3b: REFUND on positive netDue (+1000) is blocked
  await assert.rejects(
    () => Promise.resolve(rules.assertDraftChange(undefined, makeDraft([
      { id: EID("settlement", 301), paymentAccountId: accA, direction: "REFUND", amount: minorAmount("10000") },
    ]), txFor("ADMIN"), "RUNTIME_LEDGER")),
    { code: "INVALID_SETTLEMENT" },
  );

  // 3c: SALESPERSON paying ¥1.00 on ¥1,000.00 retail order (generating ¥999 unauthorized credit) is blocked; exact ¥1,000.00 passes
  await assert.rejects(
    () => Promise.resolve(rules.assertDraftChange(undefined, makeDraft([
      { id: EID("settlement", 301), paymentAccountId: accA, direction: "RECEIVE", amount: minorAmount("100") },
    ]), txFor("SALESPERSON"), "RUNTIME_LEDGER")),
    { code: "INVALID_SETTLEMENT" },
  );
  await rules.assertDraftChange(undefined, makeDraft([
    { id: EID("settlement", 301), paymentAccountId: accA, direction: "RECEIVE", amount: minorAmount("100000") },
  ]), txFor("SALESPERSON"), "RUNTIME_LEDGER");
});

test("Bug 5a & Bug 5b: finance query reader aligns hideCashSettled KPIs with table rows and excludes mid-period OPENING from operating inflows/outflows", async () => {
  const actor = { accountId: EID("account", 1), hallId: null, role: "ADMIN" as const };
  const signal = new AbortController().signal;

  const mockPool: PgPool = {
    async connect() {
      return {
        async query(sql: string) {
          if (sql.startsWith("BEGIN") || sql === "COMMIT" || sql === "ROLLBACK") return { rows: [], rowCount: 0 };
          if (sql.includes("FROM naijue_erp.user_account")) {
            return {
              rows: [{
                account_id: actor.accountId,
                staff_id: UID(1),
                staff_name: "管理员",
                login_enabled: true,
                employment_status: "在职",
                role: "ADMIN",
                roles: ["ADMIN"],
                hall_id: null,
                hall_enabled: null,
              }],
              rowCount: 1,
            };
          }
          if (sql.includes("FROM naijue_erp.customer WHERE id")) {
            return { rows: [{ id: UID(11), code: "C001", name: "测试客户" }], rowCount: 1 };
          }
          if (sql.includes("FROM party_movements")) {
            return {
              rows: [
                // 1) Cash-settled retail sale (+500 due, +500 settled => delta 0)
                { opening_bal: "0.00", business_date: "2026-12-05", source_kind: "SALES", document_id: UID(501), has_detail_page: true, number: "SA-1", summary: "现结单", scope_label: "门店", doc_note: null, amount: "500.00", discount_amount: "0.00", settled_amount: "500.00", net_delta: "0.00", sort_rank: 2 },
                // 2) Credit wholesale sale (+1200 due, +200 settled => delta +1000)
                { opening_bal: "0.00", business_date: "2026-12-06", source_kind: "SALES", document_id: UID(502), has_detail_page: true, number: "SA-2", summary: "挂账单", scope_label: "门店", doc_note: null, amount: "1200.00", discount_amount: "0.00", settled_amount: "200.00", net_delta: "1000.00", sort_rank: 2 },
              ],
              rowCount: 2,
            };
          }
          if (sql.includes("FROM naijue_erp.payment_account WHERE id")) {
            return { rows: [{ id: UID(21), name: "20101工行基本户" }], rowCount: 1 };
          }
          if (sql.includes("period_totals AS") && sql.includes("fund_movements")) {
            // Simulate PostgreSQL executing our period_totals & collapsed SQL: mid-period OPENING (+50000) + operating SALES (+800)
            assert.match(sql, /FILTER \(WHERE source_kind <> 'OPENING'\)/);
            assert.match(sql, /CASE WHEN source_kind = 'OPENING' THEN 0::numeric/);
            return {
              rows: [
                { opening_bal: "1000.00", period_inflow: "800.00", period_outflow: "0.00", business_date: "2026-12-10", source_kind: "OPENING", document_id: null, number: "期初结转", summary: "期初资金余额", scope_label: "期初资金结转", doc_note: null, delta: "50000.00", inflow: "0.00", outflow: "0.00", sort_rank: 0, sales_count: 1 },
                { opening_bal: "1000.00", period_inflow: "800.00", period_outflow: "0.00", business_date: "2026-12-11", source_kind: "SALES", document_id: UID(601), number: "SA-3", summary: "零售收银", scope_label: "门店", doc_note: null, delta: "800.00", inflow: "800.00", outflow: "0.00", sort_rank: 1, sales_count: 1 },
              ],
              rowCount: 2,
            };
          }
          if (sql.includes("FROM naijue_erp.finance_fund_daily_summary")) {
            assert.match(sql, /fm\.source_kind <> 'OPENING'/);
            return {
              rows: [{ id: UID(21), name: "20101工行基本户", enabled: true, payment_method_name: "银行卡", opening_bal: "1000.00", period_in: "800.00", period_out: "0.00", closing_bal: "51800.00" }],
              rowCount: 1,
            };
          }
          return { rows: [], rowCount: 0 };
        },
        release() {},
      };
    },
  } as unknown as PgPool;

  const reader = new PostgresFinanceQueryReader(mockPool);
  const stHidden = await reader.queryPartyStatement(actor, {
    partyKind: "CUSTOMER",
    partyId: UID(11),
    dateFrom: "2026-12-01",
    dateTo: "2026-12-31",
    hideCashSettled: true,
    page: 1,
    pageSize: 50,
  }, signal);
  assert.equal(stHidden.totalEntries, 1);
  assert.equal(stHidden.periodIncreaseDebt, "1200.00");
  assert.equal(stHidden.periodDueTotal, "1200.00");
  assert.equal(stHidden.periodSettled, "200.00");
  assert.equal(stHidden.periodPaidTotal, "200.00");
  assert.equal(stHidden.closingNetReceivable, "1000.00");

  const fundSum = await reader.queryFundAccountSummary(actor, {
    dateFrom: "2026-12-01",
    dateTo: "2026-12-31",
    group: "ALL",
    onlyNonZero: false,
    search: "",
  }, signal);
  assert.equal(fundSum.summary.periodInflow, "800.00");
  assert.equal(fundSum.summary.totalBalance, "51800.00");

  const fundLed = await reader.queryFundAccountLedger(actor, {
    accountId: UID(21),
    dateFrom: "2026-12-01",
    dateTo: "2026-12-31",
    collapseDailySales: false,
    page: 1,
    pageSize: 50,
  }, signal);
  assert.equal(fundLed.periodInflow, "800.00");
  assert.equal(fundLed.entries[0]!.inflow, "0.00");
  assert.equal(fundLed.closingBalance, "51800.00");
});

test("Bug 6 & Bug 7: purchase service & HTTP block pure-negative PURCHASE and enforce negative-stock policy on RETURN/net-outflow APPROVE", async () => {
  const docs = new Map<string, StoredPurchase>();
  const receipts = new Map<string, PurchaseReceiptRow>();
  const balances = new Map<string, InventoryBalanceRow>();
  const ledger: InventoryLedgerRow[] = [];
  const audits: PurchaseAuditRow[] = [];
  const numbers = new Map<string, string>();
  let seq = 1;
  let allowNeg = false;

  const adminId = EID("account", 1);
  const staffId = EID("staff", 1);
  const supplierId = EID("supplier", 20);
  const warehouseId = EID("warehouse", 30);
  const skuA = EID("sku", 40);
  balances.set(`${warehouseId}|${skuA}`, {
    warehouseId,
    skuId: skuA,
    quantity: quantity("2"),
    version: version(1),
    lastOperationId: null,
    updatedAt: "2026-12-01T00:00:00.000Z",
  });

  const uow: PurchaseUnitOfWork = {
    async transaction<T>(work: (tx: PurchaseTransaction) => Promise<T>): Promise<T> {
      const tx: PurchaseTransaction = {
        async reserveRuntimeDocumentNumber(input) {
          const cur = numbers.get(input.documentId);
          if (cur) return cur;
          const n = `PS-2026-12-${String(seq++).padStart(4, "0")}`;
          numbers.set(input.documentId, n);
          return n;
        },
        async assertRuntimeDocumentNumber(input) { assert.equal(numbers.get(input.documentId), input.number); },
        async resolveDocumentSkus(input) { return input.selections.map(s => entityId("sku", s.skuId!)); },
        async getCurrentPurchaseIdentity() {
          return { accountId: adminId, staffId, loginEnabled: true, role: "ADMIN", employmentStatus: "在职", hallId: null, hallEnabled: null };
        },
        async getSupplierFact(id) { return { id, enabled: true }; },
        async getWarehouseFact(id) { return { id, enabled: true, hallId: EID("hall", 10), hallEnabled: true }; },
        async getSkuFact(id) { return { id, enabled: true, productEnabled: true, productDeleted: false }; },
        async getResponsibleStaffFact(id) { return { id, role: "ADMIN", employmentStatus: "在职" }; },
        async getCurrentPurchaseSnapshots(skuIds) {
          return new Map(skuIds.map(id => [id, { productCode: "NJ-01", productName: "羊绒衫", colorName: "黑", fitName: "A版", sizeName: "175/L", barcode: null }]));
        },
        async getPurchase(id) { const d = docs.get(id); return d ? structuredClone(d) : undefined; },
        async putRuntimePurchase(doc: PurchaseDocument) { docs.set(doc.header.id, { document: structuredClone(doc), stockBasis: "RUNTIME_LEDGER" }); },
        async listPurchaseLedger(id) { return ledger.filter(e => e.source.kind === "PURCHASE" && e.source.purchaseId === id); },
        async lockBalances() {},
        async getWarehouseAllowNegativeStock() { return allowNeg; },
        async getBalance(wh, sku) { return balances.get(`${wh}|${sku}`); },
        async putBalance(row) { balances.set(`${row.warehouseId}|${row.skuId}`, row); },
        async appendLedger(row) { ledger.push(row); },
        async appendAudit(row) { audits.push(row); },
        async getReceipt(acc, rk) { return receipts.get(`${acc}|${rk}`); },
        async insertReceipt(row) { receipts.set(`${row.actorAccountId}|${row.requestKey}`, row); },
      };
      return work(tx);
    },
  };

  let idSeq = 500;
  const deps = {
    unitOfWork: uow,
    now: () => "2026-12-15T10:00:00.000Z",
    newId: <K extends EntityKind>(kind: K) => EID(kind, ++idSeq),
  };
  const actor: PurchaseActor = { accountId: adminId, hallId: null, role: "ADMIN" };
  const app = Fastify();
  await app.register(createPurchaseHttpPlugin({ authenticate: async () => actor, dependencies: deps }));

  // Bug 7: pure-negative PURCHASE is rejected with 422 INVALID_PURCHASE_QUANTITY
  const badSave = await app.inject({
    method: "POST",
    url: "/purchases/commands",
    headers: { "content-type": "application/json" },
    payload: JSON.stringify({
      action: "SAVE",
      requestKey: "rk-pure-neg-purchase",
      expectedVersion: null,
      proposal: {
        purchaseId: null,
        businessDate: "2026-12-15",
        businessType: "PURCHASE",
        supplierId,
        warehouseId,
        responsibleStaffId: staffId,
        note: null,
        lines: [{ skuId: skuA, quantity: "-5", unitPrice: "80.00" }],
      },
    }),
  });
  assert.equal(badSave.statusCode, 422);
  assert.equal(badSave.json().error.code, "INVALID_PURCHASE_QUANTITY");

  // Save legitimate RETURN of -5 against stock of 2
  const savedRet = await app.inject({
    method: "POST",
    url: "/purchases/commands",
    headers: { "content-type": "application/json" },
    payload: JSON.stringify({
      action: "SAVE",
      requestKey: "rk-ret-save",
      expectedVersion: null,
      proposal: {
        purchaseId: null,
        businessDate: "2026-12-15",
        businessType: "RETURN",
        supplierId,
        warehouseId,
        responsibleStaffId: staffId,
        note: "退次品",
        lines: [{ skuId: skuA, quantity: "-5", unitPrice: "80.00" }],
      },
    }),
  });
  assert.equal(savedRet.statusCode, 200);
  const purchaseId = savedRet.json().purchaseId as string;

  // Bug 6a: allow_negative_stock = false => 409 INSUFFICIENT_STOCK (even with confirmNegativeStock: true!)
  allowNeg = false;
  const blockedApprove = await app.inject({
    method: "POST",
    url: "/purchases/commands",
    headers: { "content-type": "application/json" },
    payload: JSON.stringify({ action: "APPROVE", requestKey: "rk-ret-app-1", purchaseId, expectedVersion: 1, confirmNegativeStock: true }),
  });
  assert.equal(blockedApprove.statusCode, 409);
  assert.equal(blockedApprove.json().error.code, "INSUFFICIENT_STOCK");
  assert.equal(blockedApprove.json().error.negativeStock.allowNegativeStock, false);
  assert.equal(balances.get(`${warehouseId}|${skuA}`)!.quantity, 2n);

  // Bug 6b: allow_negative_stock = true => requires confirmNegativeStock: true, then succeeds and deducts to -3
  allowNeg = true;
  const needsConfirm = await app.inject({
    method: "POST",
    url: "/purchases/commands",
    headers: { "content-type": "application/json" },
    payload: JSON.stringify({ action: "APPROVE", requestKey: "rk-ret-app-2", purchaseId, expectedVersion: 1 }),
  });
  assert.equal(needsConfirm.statusCode, 409);
  assert.equal(needsConfirm.json().error.code, "NEGATIVE_STOCK_CONFIRMATION_REQUIRED");
  assert.equal(needsConfirm.json().error.negativeStock.shortages[0].afterQuantity, "-3");

  const confirmed = await app.inject({
    method: "POST",
    url: "/purchases/commands",
    headers: { "content-type": "application/json" },
    payload: JSON.stringify({ action: "APPROVE", requestKey: "rk-ret-app-3", purchaseId, expectedVersion: 1, confirmNegativeStock: true }),
  });
  assert.equal(confirmed.statusCode, 200);
  assert.equal(balances.get(`${warehouseId}|${skuA}`)!.quantity, -3n);
  await app.close();
});

test("Bug 9, Bug 10 & Bug 11: merchandise analysis protects live recent donors on historical queries, clamps negative days, sums partial known tiedCapital, and redacts cost when canViewProfit is false", async () => {
  const hallWenling = UID(720);
  const hallJiaojiang = UID(721);
  const hallMeta = [
    { hallId: hallWenling, hallName: "温岭店", city: "台州" },
    { hallId: hallJiaojiang, hallName: "椒江店", city: "台州" },
  ];
  const skuM = UID(730);
  const skuL = UID(731);

  const makeFacts = (overrides?: { productId?: string; productCode?: string; costCents?: bigint | null; whStockM?: number }): ProductFacts => {
    const wl = emptyHallFacts();
    wl.first = "2026-12-20"; // future arrival vs today 2026-12-15 -> must clamp to 0 days, never negative!
    wl.last = "2026-12-20";
    wl.stock.set(skuM, 0);
    wl.stock.set(skuL, 0);
    wl.sold.set(skuM, 3n);
    wl.sold.set(skuL, 2n);
    wl.retailSold = 5n;
    wl.retailCents = 250000n;
    wl.revenueCents = 250000n;
    wl.sold60d = 5;
    wl.liveSold60d = 5;

    const jj = emptyHallFacts();
    jj.first = "2026-08-01";
    jj.last = "2026-08-01";
    jj.stock.set(skuM, 2);
    jj.stock.set(skuL, 1);
    jj.sold60d = 0;      // 0 sales in historical queried period (e.g. Oct)
    jj.liveSold60d = 3;  // 3 sales in live recent 60 days! Must NOT trigger "60天0销，整款全撤"!

    const costVal = overrides && "costCents" in overrides && overrides.costCents === null ? null : 200;
    return {
      base: {
        productId: overrides?.productId ?? UID(701),
        productCode: overrides?.productCode ?? "JWY-701",
        productName: "桑蚕丝衬衫",
        categoryName: "衬衫",
        catGroup: "inner",
        seasons: [{ id: "s1", name: "秋" }],
        sizeGroupId: "sg-1",
        isDualFit: false,
        retailPrice: 699,
        cost: costVal,
      },
      costCents: overrides && "costCents" in overrides ? overrides.costCents : 20000n,
      soldByColorFit: new Map([["c1/f1", 5n]]),
      specs: new Map([
        [skuM, { skuId: skuM, colorId: "c1", fitId: "f1", sizeId: "M", transferable: true }],
        [skuL, { skuId: skuL, colorId: "c1", fitId: "f1", sizeId: "L", transferable: true }],
      ]),
      wh: new Map([[skuM, overrides?.whStockM ?? 0], [skuL, 0]]),
      halls: new Map([[hallWenling, wl], [hallJiaojiang, jj]]),
    };
  };

  const queryAdmin = {
    period: "custom" as const,
    startDate: "2026-10-01",
    endDate: "2026-10-31",
    today: "2026-12-15",
    periodDays: 31,
    lyStart: "2025-10-01",
    lyEnd: "2025-10-31",
    hallId: null,
    canViewProfit: true,
  };
  const queryNoProfit = { ...queryAdmin, canViewProfit: false };

  // Bug 9: future first/last clamps daysInHall/daysSinceArrival to 0; liveSold60d = 3 blocks false 60-day zero-sales full-clear
  const projectedAdmin = projectProduct(makeFacts(), hallMeta, queryAdmin, "多立方总仓");
  const wenling = [...projectedAdmin.stocked, ...projectedAdmin.unstocked].find(h => h.hallName === "温岭店")!;
  assert.equal(wenling.daysInHall, 0);
  assert.equal(wenling.daysSinceArrival, 0);
  assert.equal(projectedAdmin.routes.some(r => r.isFullClear), false, "Active liveSold60d store must never be recommended for 60d-0-sales full clear");

  // Bug 10: peer style with cost === null does NOT poison summary.totalTiedCapital across known-cost styles
  const peerNoCost = projectProduct(makeFacts({ productId: UID(702), productCode: "JWY-702", costCents: null, whStockM: 4 }), hallMeta, queryAdmin, "多立方总仓");
  assert.equal(projectedAdmin.item.tiedCapital, 600); // 3 pcs * 200
  assert.equal(peerNoCost.item.tiedCapital, null);

  const filterAdmin: AnalysisListFilter = {
    ...queryAdmin,
    role: "all",
    seasonIds: [],
    catGroup: "all",
    keyword: "",
    sortCol: "",
    page: 1,
    pageSize: 50,
  };
  const listAdmin = buildAnalysisList([projectedAdmin.listEntry, peerNoCost.listEntry], filterAdmin, hallMeta);
  assert.equal(listAdmin.summary.totalTiedCapital, 600);

  // Bug 11: canViewProfit === false redacts cost, tiedCapital, and summary.totalTiedCapital at engine & HTTP boundaries
  const projectedNoProfit = projectProduct(makeFacts(), hallMeta, queryNoProfit, "多立方总仓");
  assert.equal(projectedNoProfit.item.cost, null);
  assert.equal(projectedNoProfit.item.tiedCapital, null);
  const listNoProfit = buildAnalysisList([projectedAdmin.listEntry], { ...filterAdmin, canViewProfit: false }, hallMeta);
  assert.equal(listNoProfit.summary.totalTiedCapital, null);
  assert.equal(listNoProfit.items[0]!.cost, null);
  assert.equal(listNoProfit.items[0]!.tiedCapital, null);

  // Verify HTTP layer on GET /dispatch-reference/analysis/list grants WAREHOUSE full profit/cost/tiedCapital visibility (matching ADMIN)
  const app = Fastify();
  await app.register(createDispatchReferenceHttpPlugin({
    authentication: {
      trustedOrigin: "https://erp.example.test",
      service: {
        async resolve() {
          return {
            accountId: UID(9),
            staffId: UID(9),
            loginName: "wh",
            staffName: "仓库员",
            role: "WAREHOUSE",
            roles: ["WAREHOUSE"],
            hallId: null,
            hallName: null,
            sessionId: "sess-emp",
            expiresAt: "2027-01-01T00:00:00.000Z",
          } as never;
        },
        async login() { throw new Error("unused"); },
        async logout() { throw new Error("unused"); },
        async changeOwnPassword() { throw new Error("unused"); },
      } as never,
    },
    store: {
      async queryAnalysisList() { return listAdmin; },
      async getAnalysisMeta() { return { seasons: [] }; },
    } as unknown as Parameters<typeof createDispatchReferenceHttpPlugin>[0]["store"],
    now: () => "2026-12-15T12:00:00.000Z",
  }));
  const res = await app.inject({
    method: "GET",
    url: "/dispatch-reference/analysis/list?role=profit&period=30d&includeMeta=1",
    headers: { cookie: "__Host-naijue_session=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", origin: "https://erp.example.test" },
  });
  assert.equal(res.statusCode, 200);
  const body = res.json();
  assert.equal(body.canViewProfit, true);
  assert.deepEqual(body.meta, { seasons: [], canViewProfit: true });
  assert.equal(body.summary.totalTiedCapital, 600);
  assert.equal(body.items[0].cost, 200);
  assert.equal(body.items[0].tiedCapital, 600);
  await app.close();
});

test("Empirical PostgreSQL 0001..0044 end-to-end proof: Bugs 1, 8, 10, 12, 13 & 14 against real schema + RLS runtime role", async t => {
  const adminPgUrl = process.env.NAIJUE_TEST_PG_URL;
  if (!adminPgUrl) {
    t.skip("NAIJUE_TEST_PG_URL not set");
    return;
  }
  const suffix = `${process.pid}_${Date.now()}`;
  const dbName = `naijue_emp_fix_${suffix}`;
  const rtRole = `naijue_emp_rt_${suffix}`;
  const rtPass = `emp_pw_${suffix}`;
  const adminUrl = new URL(adminPgUrl);
  const targetUrl = new URL(adminPgUrl);
  targetUrl.pathname = `/${dbName}`;

  const adminPool = new pg.Pool({ connectionString: adminUrl.toString(), max: 2 });
  adminPool.on("error", () => {});
  let targetPool: pg.Pool | null = null;
  let ownedRuntimePool: BoundedPostgresPool | null = null;

  try {
    for (const [role, opts] of [
      ["erp35_admin_20261110_r3", "LOGIN SUPERUSER"],
      ["erp35_owner_20261110_r3", "LOGIN NOSUPERUSER NOINHERIT NOCREATEROLE NOCREATEDB NOBYPASSRLS"],
      ["erp35_controller_20261110_r3", "LOGIN NOSUPERUSER NOINHERIT NOCREATEROLE NOCREATEDB NOBYPASSRLS"],
      ["erp35_runtime_20261110_r3", "LOGIN NOSUPERUSER NOINHERIT NOCREATEROLE NOCREATEDB NOBYPASSRLS CONNECTION LIMIT 32"],
      ["erp35_t15_business_export_20261130", "LOGIN NOSUPERUSER NOINHERIT NOCREATEROLE NOCREATEDB NOBYPASSRLS"],
      ["erp_unified27_importer_2393dbc6db9581c2", "NOLOGIN NOSUPERUSER NOINHERIT NOCREATEROLE NOCREATEDB NOBYPASSRLS"],
      ["erp_unified27_initializer_2393dbc6db9581c2", "NOLOGIN NOSUPERUSER NOINHERIT NOCREATEROLE NOCREATEDB NOBYPASSRLS"],
      ["erp_unified27_runtime_2393dbc6db9581c2", "NOLOGIN NOSUPERUSER NOINHERIT NOCREATEROLE NOCREATEDB NOBYPASSRLS"],
    ] as const) {
      const ex = await adminPool.query("SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = $1", [role]);
      if (ex.rowCount === 0) await adminPool.query(`CREATE ROLE ${role} ${opts}`);
    }
    await adminPool.query(`CREATE ROLE ${rtRole} LOGIN PASSWORD '${rtPass}' NOSUPERUSER NOINHERIT NOCREATEROLE NOCREATEDB NOBYPASSRLS CONNECTION LIMIT 16`);
    await adminPool.query(`GRANT erp_unified27_runtime_2393dbc6db9581c2 TO ${rtRole}`);
    await adminPool.query(`CREATE DATABASE ${dbName} OWNER erp35_owner_20261110_r3`);

    const migrationsDir = path.join(process.cwd(), "adapters/postgres/migrations");
    for (const file of fs.readdirSync(migrationsDir).filter(f => f.endsWith(".sql")).sort()) {
      const c = new pg.Client({ connectionString: targetUrl.toString() });
      await c.connect();
      try {
        await c.query(fs.readFileSync(path.join(migrationsDir, file), "utf8"));
      } finally {
        await c.end();
      }
    }

    targetPool = new pg.Pool({ connectionString: targetUrl.toString(), max: 4 });
    targetPool.on("error", () => {});
    const serverPort = Number((await targetPool.query("SELECT COALESCE(inet_server_port(), current_setting($$port$$)::int) AS port")).rows[0].port);

    // Seed baseline import batches + receipt so standard_business_ready() === true under RLS
    const baseBatchId = randomUUID();
    const docBatchId = randomUUID();
    const manifestSha = "a".repeat(64);
    const adminStaffId = randomUUID();
    const adminAccId = randomUUID();
    const hqHallId = randomUUID();
    const hqWhId = randomUUID();
    const storeHallId = randomUUID();
    const storeClearanceWhId = randomUUID();
    const storeMainWhId = randomUUID();
    const customerId = randomUUID();
    const supplierId = randomUUID();
    const catId = randomUUID();
    const colorId = randomUUID();
    const fitId = randomUUID();
    const prodId = randomUUID();
    const skuId = randomUUID();
    const prodId2 = randomUUID();
    const skuId2 = randomUUID();

    const sgRow = (await targetPool.query(`SELECT sg.id AS sg_id, sgm.size_id, sz.name AS size_name FROM naijue_erp.size_group sg JOIN naijue_erp.size_group_member sgm ON sgm.size_group_id = sg.id JOIN naijue_erp.size sz ON sz.id = sgm.size_id ORDER BY sg.name ASC, sgm.display_order ASC LIMIT 2`)).rows;
    const sgId = String(sgRow[0]!.sg_id);
    const sizeId1 = String(sgRow[0]!.size_id);
    const sizeId2 = String(sgRow[1]!.size_id);

    const seedClient = await targetPool.connect();
    try {
      await seedClient.query("BEGIN");
      await seedClient.query("SET LOCAL session_replication_role = 'replica'");
      await seedClient.query(
        `INSERT INTO naijue_erp.import_batch (id, source_name, source_manifest_ref, source_hash, mapping_version, inventory_mode, cutoff_at, status, checkpoint, created_at, completed_at)
         VALUES
           ($1::uuid, 'tplus', 'manifest-emp', $3, 'STANDARD_INITIAL_EXPLICIT_KEYS_V1', 'CUTOFF_STOCK_BASELINE', '2026-10-01T00:00:00Z', 'IMPORTED', '{"sequence":0,"cursor":0,"counts":{},"expected":{}}'::jsonb, now(), now()),
           ($2::uuid, 'tplus', 'manifest-emp', $3, 'DOCUMENT_CONVERSION_V1', 'DOCUMENT_CONVERSION', '2026-10-01T00:00:00Z', 'IMPORTED', '{"sequence":0,"cursor":0,"counts":{},"expected":{}}'::jsonb, now(), now())`,
        [baseBatchId, docBatchId, manifestSha],
      );
      await seedClient.query(
        `INSERT INTO naijue_erp.staff (id, name, role, roles, employment_status, version)
         VALUES ($1::uuid, '测试管理员', 'ADMIN', ARRAY['ADMIN'], '在职', 1)`,
        [adminStaffId],
      );
      await seedClient.query(
        `INSERT INTO naijue_erp.user_account (id, login_name, password_hash, staff_id, login_enabled, auth_version, version, created_at, updated_at)
         VALUES ($1::uuid, 'emp_admin', 'scrypt$stub', $2::uuid, true, 1, 1, now(), now())`,
        [adminAccId, adminStaffId],
      );
      const receiptId = randomUUID();
      await seedClient.query(
        `INSERT INTO naijue_erp.operation_receipt (id, actor_account_id, request_key, request_hash, action, target_type, target_id, status, result_data, completed_at)
         VALUES ($1::uuid, $2::uuid, 'init-pub', $3, 'IMPORT_PUBLISH', 'IMPORT', $4::uuid, 'COMMITTED',
                 jsonb_build_object(
                   'profile', 'STANDARD_IMPORT_SQL_V1',
                   'operationId', $1::text,
                   'batchId', $4::text,
                   'sequence', 0,
                   'cursor', 0,
                   'status', 'IMPORTED',
                   'ledgerEntryIds', '[]'::jsonb,
                   'sourceRecordIds', '[]'::jsonb,
                   'phase', 'DOCUMENT_PUBLISH',
                   'planSha256', $3::text,
                   'packageManifestSha256', $3::text,
                   'baselineBatchId', $5::text,
                   'documentBatchId', $4::text
                 ),
                 '2026-10-01T00:00:00Z')`,
        [receiptId, adminAccId, manifestSha, docBatchId, baseBatchId],
      );
      await seedClient.query(
        `INSERT INTO naijue_erp.hall (id, name, enabled, allow_negative_stock, version) VALUES
           ($1::uuid, '多立方总仓厅', true, true, 1),
           ($2::uuid, '温岭银泰厅', true, false, 1)`,
        [hqHallId, storeHallId],
      );
      await seedClient.query(
        `INSERT INTO naijue_erp.staff (id, name, role, roles, hall_id, employment_status, version)
         VALUES ($1::uuid, '店长', 'SALESPERSON', ARRAY['SALESPERSON'], $2::uuid, '在职', 1)`,
        [randomUUID(), storeHallId],
      );
      await seedClient.query(
        `INSERT INTO naijue_erp.warehouse (id, name, hall_id, enabled, version) VALUES
           ($1::uuid, '多立方总仓', $4::uuid, true, 1),
           ($2::uuid, '0温岭特卖仓', $5::uuid, true, 1),
           ($3::uuid, '温岭主仓', $5::uuid, true, 1)`,
        [hqWhId, storeClearanceWhId, storeMainWhId, hqHallId, storeHallId],
      );
      await seedClient.query(
        `INSERT INTO naijue_erp.replenishment_config (id, public_token, print_token, source_warehouse_id, buffer_minutes)
         VALUES (1, 'pub-tok-emp', 'prt-tok-emp', $1::uuid, 0)
         ON CONFLICT (id) DO UPDATE SET source_warehouse_id = EXCLUDED.source_warehouse_id, buffer_minutes = 0`,
        [hqWhId],
      );
      await seedClient.query(`INSERT INTO naijue_erp.customer (id, code, name, enabled, version) VALUES ($1::uuid, 'C-01', '散客', true, 1)`, [customerId]);
      await seedClient.query(`INSERT INTO naijue_erp.supplier (id, code, name, enabled, version) VALUES ($1::uuid, 'S-01', '杭州大厂', true, 1)`, [supplierId]);
      await seedClient.query(`INSERT INTO naijue_erp.product_category (id, name, display_order, version) VALUES ($1::uuid, '男装夹克', 1, 1)`, [catId]);
      await seedClient.query(`INSERT INTO naijue_erp.color (id, code, name, enabled, version) VALUES ($1::uuid, 'COL-1', '藏青', true, 1)`, [colorId]);
      await seedClient.query(`INSERT INTO naijue_erp.fit (id, code, name, enabled, version) VALUES ($1::uuid, 'A', 'A版', true, 1)`, [fitId]);
      await seedClient.query(
        `INSERT INTO naijue_erp.product (id, product_code, name, category_id, size_group_id, retail_price, purchase_price, enabled, version)
         VALUES
           ($1::uuid, 'EMP-001', '实证羊毛夹克', $3::uuid, $4::uuid, 899.00, NULL, true, 1),
           ($2::uuid, 'EMP-002', '实证桑蚕丝T恤', $3::uuid, $4::uuid, 599.00, 0.00, true, 1)`,
        [prodId, prodId2, catId, sgId],
      );
      await seedClient.query(
        `INSERT INTO naijue_erp.sku (id, sku_code, product_id, color_id, fit_id, size_id, enabled, version)
         VALUES
           ($1::uuid, 'EMP-001-A-1', $2::uuid, $5::uuid, $6::uuid, $7::uuid, true, 1),
           ($3::uuid, 'EMP-002-A-1', $4::uuid, $5::uuid, $6::uuid, $7::uuid, true, 1)`,
        [skuId, prodId, skuId2, prodId2, colorId, fitId, sizeId1],
      );
      await seedClient.query(
        `INSERT INTO naijue_erp.inventory_balance (warehouse_id, sku_id, quantity, version, updated_at)
         VALUES
           ($1::uuid, $4::uuid, 20, 1, now()),
           ($2::uuid, $4::uuid, 0, 1, now()),
           ($3::uuid, $4::uuid, 5, 1, now()),
           ($1::uuid, $5::uuid, 15, 1, now()),
           ($2::uuid, $5::uuid, 0, 1, now()),
           ($3::uuid, $5::uuid, 0, 1, now())`,
        [hqWhId, storeClearanceWhId, storeMainWhId, skuId, skuId2],
      );
      await seedClient.query("UPDATE naijue_erp.product SET minimum_price=77.00 WHERE id=$1", [prodId]);
      await seedClient.query(`INSERT INTO naijue_erp.sku_barcode(id,barcode,sku_id,barcode_kind,enabled)
        VALUES(gen_random_uuid(),'00123',$1,'MAIN',true),(gen_random_uuid(),'00987',$1,'CONFIRMED_OLD',true)`, [skuId]);
      await seedClient.query("COMMIT");
    } finally {
      seedClient.release();
    }
    assert.equal((await targetPool.query("SELECT naijue_erp.standard_business_ready() AS ok")).rows[0].ok, true);
    await targetPool.query(`
      DO $$ DECLARE d text; BEGIN
        PERFORM naijue_erp.rebuild_perf_100x_v2_summaries();
        PERFORM naijue_erp.recompute_hall_daily_performance_summary(NULL, NULL);
        FOREACH d IN ARRAY ARRAY['CATALOG','FINANCE','INVENTORY','LABELS','PHOTOS','PURCHASES','REPLENISH','SALES','TRANSFERS'] LOOP
          PERFORM naijue_erp.touch_system_domain(d);
        END LOOP;
      END $$;
    `);

    ownedRuntimePool = new BoundedPostgresPool({
      target: { host: targetUrl.hostname, port: serverPort, database: dbName, user: rtRole, password: rtPass, ssl: false },
      max: 4,
      maxPendingAcquisitions: 8,
      connectionTimeoutMillis: 5000,
      acquisitionTimeoutMillis: 5000,
      queryTimeoutMillis: 5000,
      statementTimeoutMillis: 4500,
      lockTimeoutMillis: 4000,
      idleInTransactionTimeoutMillis: 5000,
      idlePoolTimeoutMillis: 5000,
      disposeGraceMillis: 500,
      disposeTimeoutMillis: 3000,
    });
    const issuer = createDbRuntimeSession(ownedRuntimePool, { database: dbName, user: rtRole, port: serverPort });
    const mvccCache = new MvccDomainCache();
    const actor = { accountId: entityId("account", adminAccId), hallId: null, role: "ADMIN" as const };

    // 0043: real RLS, root lock contention, derived reads and receipt domain routing.
    const cb = new PostgresCatalogBootstrapReader(issuer.pool, issuer.ordinaryRead, mvccCache);
    const signal = new AbortController().signal;
    const { PostgresCurrentFormReader } = await import("../adapters/postgres/src/current-form-reader.ts");
    const { createSourceConfirmedCurrentFormAuthorization } = await import("../packages/application/src/source-confirmed-current-form-authorization.ts");
    const forms = new PostgresCurrentFormReader(issuer.pool, createSourceConfirmedCurrentFormAuthorization(), { runtime27Ordinary: issuer.ordinaryRead, mvccCache });
    const scan = await forms.readBarcode(actor, { barcode: "00123", context: { kind: "TRANSFER_DRAFT" }, includeProductSkus: true }, signal);
    assert.ok(scan.state === "FOUND" && "product" in scan);
    assert.equal(scan.product.id, prodId);
    const original = await forms.readProductSkus(actor, { context: { kind: "TRANSFER" }, productId: scan.product.id, page: 1, pageSize: 20 }, signal, true);
    assert.deepEqual(scan.skus, original.items);
    const plain = await cb.readBootstrap(actor, {}, signal);
    const indexed = await cb.readBootstrap(actor, { includeBarcodeIndex: true, ifNoneMatchStamp: plain.stamp }, signal);
    assert.ok(!plain.unchanged && !plain.barcodeIndex && !indexed.unchanged);
    assert.equal(indexed.baseStamp, plain.stamp);
    assert.equal(indexed.barcodeIndex?.skus.find(x => x.id === skuId)?.colorName, "藏青");
    assert.equal(indexed.barcodeIndex?.skus.find(x => x.id === skuId)?.usable, true);
    assert.equal(indexed.products.find(x => x.id === prodId)?.sizeGroupId, sgId);
    const reads = productMaintenanceReads(issuer.pool, issuer.ordinaryRead, mvccCache);
    const probe = await targetPool.connect();
    try {
      await probe.query("BEGIN");
      await probe.query("SELECT id FROM naijue_erp.product WHERE id=$1 FOR UPDATE", [prodId]);
      await reads.authorizeUpload(actor, prodId);
      assert.equal((await reads.readDetail(actor, prodId)).aggregate.product.id, prodId);
      await probe.query(`CREATE TEMP TABLE operation_receipt (target_type text, status text, action text);
        CREATE TRIGGER test_domain AFTER INSERT ON operation_receipt FOR EACH ROW EXECUTE FUNCTION naijue_erp.trg_perf_v3_domain_sync()`);
      for (const [target,domain] of [["SALES","SALES"],["TRANSFER","TRANSFERS"],["STOCKTAKE","INVENTORY"],["PURCHASE","PURCHASES"],["PRODUCT","CATALOG"],["OTHER",null]]) {
        await probe.query("SELECT set_config('naijue.perf_v3_q','{}',true)");
        await probe.query("INSERT INTO operation_receipt VALUES($1,'COMMITTED','EDIT')", [target]);
        const queue = (await probe.query("SELECT current_setting('naijue.perf_v3_q')::jsonb AS q")).rows[0].q;
        assert.deepEqual(Object.keys(queue), domain ? [`DOM:${domain}:`] : []);
      }
      await probe.query(`CREATE TEMP TABLE audit_sample (object_type text, object_id uuid, before_values jsonb, after_values jsonb);
        CREATE TRIGGER test_meter AFTER INSERT OR UPDATE OR DELETE ON audit_sample FOR EACH ROW EXECUTE FUNCTION naijue_erp.sync_product_audit_meter()`);
      await probe.query(`INSERT INTO audit_sample VALUES('PRODUCT',$1,NULL,'{"note":"夹克"}'),('PRODUCT',$1,'{}',NULL)`, [prodId]);
      const meter = await probe.query(`SELECT audit_count,total_bytes::int AS bytes FROM naijue_erp.product_audit_meter WHERE product_id=$1`, [prodId]);
      assert.deepEqual(meter.rows, [{ audit_count: 2, bytes: Buffer.byteLength('[null,{"note": "夹克"}][{},null]') }]);
      // Isolate domain routing from maintenance receipts in this rolled-back synthetic transaction.
      await probe.query("ALTER TABLE naijue_erp.product_image DISABLE TRIGGER image_maintenance_write");
      const resetDomains = () => probe.query("SELECT set_config('naijue.perf_v3_q','{}',true)");
      const checkDomains = async (catalog: boolean) => {
        const queue = (await probe.query("SELECT current_setting('naijue.perf_v3_q')::jsonb AS q")).rows[0].q;
        assert.deepEqual(Object.keys(queue).sort(), catalog ? ["DOM:CATALOG:", "DOM:PHOTOS:"] : ["DOM:PHOTOS:"]);
        await resetDomains();
      };
      await resetDomains();
      const addImage = "INSERT INTO naijue_erp.product_image(id,product_id,file_ref,mime,byte_size,display_order,created_at,version) VALUES($1,$2,'sample','image/jpeg',1,1,now(),1)";
      const firstImage = randomUUID(), otherImage = randomUUID(), thirdImage = randomUUID();
      await probe.query(addImage, [firstImage, prodId]); await checkDomains(true);
      await probe.query(addImage, [otherImage, prodId]); await checkDomains(false);
      await probe.query("UPDATE naijue_erp.product_image SET display_order=2 WHERE id=$1", [firstImage]); await checkDomains(false);
      const move = "UPDATE naijue_erp.product_image SET product_id=$2 WHERE id=$1";
      await probe.query(move, [otherImage, prodId2]); await checkDomains(true);
      await probe.query(addImage, [thirdImage, prodId]); await checkDomains(false);
      await probe.query(move, [thirdImage, prodId2]); await checkDomains(false);
      await probe.query(move, [firstImage, prodId2]); await checkDomains(true);
      const remove = "DELETE FROM naijue_erp.product_image WHERE id=$1";
      await probe.query(remove, [firstImage]); await checkDomains(false);
      await probe.query(remove, [otherImage]); await checkDomains(false);
      await probe.query(remove, [thirdImage]); await checkDomains(true);
      await probe.query(`INSERT INTO naijue_erp.product_color_photo(id,product_id,color_id,slot,file_path,thumb_path,mime,byte_size)
        SELECT gen_random_uuid(),$1,$2,slot,'photo','thumb','image/jpeg',10 FROM unnest(ARRAY['FRONT','BACK','HANG_TAG','DETAIL','DETAIL','DETAIL']) slot`, [prodId,colorId]);
      await checkDomains(false);
      assert.equal((await probe.query("SELECT detail_count FROM naijue_erp.product_color_photo_slot_summary WHERE product_id=$1",[prodId])).rows[0].detail_count,3);
      await probe.query("SET CONSTRAINTS ALL IMMEDIATE; TRUNCATE naijue_erp.product_color_photo");
      assert.equal((await probe.query("TABLE naijue_erp.product_color_photo_slot_summary")).rowCount, 0);
      assert.equal((await probe.query("SELECT FROM pg_trigger WHERE tgname='reset_0043_summary' AND tgtype=32")).rowCount, 5);
    } finally { await probe.query("ROLLBACK"); probe.release(); }

    const runSeed = async (work: (c: pg.PoolClient) => Promise<void>) => {
      const c = await targetPool!.connect();
      try {
        await c.query("BEGIN");
        await c.query("SET LOCAL session_replication_role = 'replica'");
        await work(c);
        await c.query("COMMIT");
      } catch (e) {
        await c.query("ROLLBACK").catch(() => {});
        throw e;
      } finally {
        c.release();
      }
    };

    await t.test("catalog index rejects disabled color, disabled fit and wrong size membership", async () => {
      const check = async () => {
        const data = await new PostgresCatalogBootstrapReader(issuer.pool, issuer.ordinaryRead).readBootstrap(actor, { includeBarcodeIndex: true }, signal);
        assert.ok(!data.unchanged);
        assert.equal(data.barcodeIndex?.skus.find(x => x.id === skuId)?.usable, false);
      };
      for (const [table, key] of [["color", colorId], ["fit", fitId]] as const) {
        await runSeed(async c => { await c.query(`UPDATE naijue_erp.${table} SET enabled=false WHERE id=$1`, [key]); });
        await check();
        await runSeed(async c => { await c.query(`UPDATE naijue_erp.${table} SET enabled=true WHERE id=$1`, [key]); });
      }
      await runSeed(async c => { await c.query("UPDATE naijue_erp.product SET size_group_id=(SELECT id FROM naijue_erp.size_group WHERE id<>$1 LIMIT 1) WHERE id=$2",[sgId,prodId]); });
      await check();
      await runSeed(async c => { await c.query("UPDATE naijue_erp.product SET size_group_id=$1 WHERE id=$2",[sgId,prodId]); });
    });
    // --- BUG 1 PROOF: sales approved with NULL cost creates 'MISSING' snapshot; backfilling product.purchase_price auto-heals snapshot & profit report ---
    const saleId = randomUUID();
    const saleLineId = randomUUID();
    await runSeed(async c => {
      await c.query(
        `INSERT INTO naijue_erp.sales_header (id, number, business_type, business_date, hall_id, customer_id, warehouse_id, status, version, gross_amount, order_discount, net_due, created_by_account_id, approved_by_account_id, approved_at, stock_basis)
         VALUES ($1::uuid, 'SA-2026-12-0001', 'SALE', '2026-12-10', $2::uuid, $3::uuid, $4::uuid, 'APPROVED', 2, 1798.00, 0.00, 1798.00, $5::uuid, $5::uuid, '2026-12-10T09:00:00Z', 'RUNTIME_LEDGER')`,
        [saleId, storeHallId, customerId, storeMainWhId, adminAccId],
      );
      await c.query(
        `INSERT INTO naijue_erp.sales_line (id, sales_id, line_no, sku_id, quantity, is_current, reference_price, deal_price, pricing_rule, zero_confirmed, line_amount, allocated_discount, is_gift, product_code_snapshot, product_name_snapshot, color_name_snapshot, fit_name_snapshot, size_name_snapshot)
         VALUES ($1::uuid, $2::uuid, 1, $3::uuid, 2, true, 899.00, 899.00, 'UNIT_PRICE', false, 1798.00, 0.00, false, 'EMP-001', '实证羊毛夹克', '藏青', 'A版', '170/M')`,
        [saleLineId, saleId, skuId],
      );
      await c.query(
        `INSERT INTO naijue_erp.sales_line_cost_snapshot (sales_line_id, unit_cost, cost_source)
         SELECT $1::uuid, rc.unit_cost, rc.cost_source FROM naijue_erp.resolve_sales_unit_cost($2::uuid, '2026-12-10'::date) rc`,
        [saleLineId, prodId],
      );
    });
    const totalsProbe = await targetPool.connect();
    try {
      await totalsProbe.query("BEGIN");
      await totalsProbe.query("UPDATE naijue_erp.sales_header SET status='DRAFT', approved_at=NULL, approved_by_account_id=NULL,version=3 WHERE id=$1", [saleId]);
      await totalsProbe.query("SELECT naijue_erp.refresh_sales_maintained_totals_v1(ARRAY[$1::uuid])", [saleId]);
      await totalsProbe.query("UPDATE naijue_erp.sales_line SET is_current=false WHERE id=$1", [saleLineId]);
      assert.equal((await totalsProbe.query("SELECT * FROM naijue_erp.sales_maintained_totals_v1 WHERE document_id=$1",[saleId])).rowCount,0);
      await totalsProbe.query("UPDATE naijue_erp.sales_line SET is_current=true WHERE id=$1", [saleLineId]);
      assert.equal((await totalsProbe.query("SELECT quantity::text FROM naijue_erp.sales_maintained_totals_v1 WHERE document_id=$1",[saleId])).rows[0].quantity,"2");
      const secondLine = randomUUID();
      await totalsProbe.query(`INSERT INTO naijue_erp.sales_line (id,sales_id,line_no,sku_id,quantity,is_current,reference_price,deal_price,
        pricing_rule,zero_confirmed,line_amount,allocated_discount,is_gift,product_code_snapshot,product_name_snapshot,color_name_snapshot,fit_name_snapshot,size_name_snapshot)
        SELECT $1,sales_id,2,$2,quantity,true,reference_price,deal_price,pricing_rule,zero_confirmed,line_amount,allocated_discount,is_gift,
          'EMP-002','实证桑蚕丝T恤',color_name_snapshot,fit_name_snapshot,size_name_snapshot FROM naijue_erp.sales_line WHERE id=$3`,
        [secondLine,skuId2,saleLineId]);
      await totalsProbe.query("SET LOCAL ROLE erp_unified27_runtime_2393dbc6db9581c2");
      const warehouseId = entityId("warehouse",storeMainWhId), operationId = entityId("operation",randomUUID());
      const entries = [skuId,skuId2].map((sku,i) => ({
        id: entityId("ledger",randomUUID()), operationId, eventKind: "APPROVE" as const, warehouseId, skuId: entityId("sku",sku),
        quantityDelta: quantity("-2"), source: { kind: "SALES" as const, salesId: entityId("sales",saleId),
          salesLineId: entityId("salesLine", i ? secondLine : saleLineId), endpoint: "SALES_WAREHOUSE" as const },
        sourceDocumentVersion: version(4), reversesEntryId: null, businessDate: businessDate("2026-12-10"), postedAt: new Date().toISOString(),
      }));
      const balances = new PostgresPostingBalances((sql,values) => totalsProbe.query(sql,values));
      await balances.lock(entries);
      await balances.postBatch(entries);
      balances.assertLiveComplete();
      assert.equal((await totalsProbe.query("SELECT FROM naijue_erp.inventory_ledger WHERE operation_id=$1",[operationId])).rowCount,2);
      assert.equal((await totalsProbe.query("SELECT FROM naijue_erp.inventory_balance WHERE last_operation_id=$1 AND version=2",[operationId])).rowCount,2);
    } finally { await totalsProbe.query("ROLLBACK"); totalsProbe.release(); }
    await targetPool.query(`SELECT naijue_erp.recompute_hall_daily_performance_summary('2026-12-10'::date, $1::text)`, [storeHallId]);

    const snapBefore = (await targetPool.query(`SELECT unit_cost::text, cost_source FROM naijue_erp.sales_line_cost_snapshot WHERE sales_line_id = $1::uuid`, [saleLineId])).rows[0]!;
    assert.equal(snapBefore.unit_cost, "0.00");
    assert.equal(snapBefore.cost_source, "MISSING");

    // Backfill product.purchase_price = 260.00 -> trigger auto-heals MISSING snapshot AND updates perf v3 daily summary!
    await targetPool.query(`ALTER TABLE naijue_erp.product DISABLE TRIGGER ALL`);
    await targetPool.query(`ALTER TABLE naijue_erp.product ENABLE TRIGGER trg_product_heal_missing_cost_snapshots`);
    await targetPool.query(`ALTER TABLE naijue_erp.product ENABLE TRIGGER z_trg_perf_v3_domain_sync`);
    await targetPool.query(`ALTER TABLE naijue_erp.product ENABLE TRIGGER zzz_trg_perf_v3_domain_flush`);
    await targetPool.query(`UPDATE naijue_erp.product SET purchase_price = 260.00 WHERE id = $1::uuid`, [prodId]);
    await targetPool.query(`ALTER TABLE naijue_erp.product ENABLE TRIGGER ALL`);
    const snapAfter = (await targetPool.query(`SELECT unit_cost::text, cost_source FROM naijue_erp.sales_line_cost_snapshot WHERE sales_line_id = $1::uuid`, [saleLineId])).rows[0]!;
    assert.equal(snapAfter.unit_cost, "260.00");
    assert.equal(snapAfter.cost_source, "PRODUCT_PURCHASE_PRICE");

    const finReaderDirect = new PostgresFinanceQueryReader(issuer.pool as unknown as PgPool);
    const finReaderCached = new PostgresFinanceQueryReader(issuer.pool as unknown as PgPool, mvccCache);
    const profitQuery = { dateFrom: "2026-12-01", dateTo: "2026-12-31", search: "", drillUnitKey: null };
    const profitDirect = await finReaderDirect.queryProfitReport(actor, profitQuery, new AbortController().signal);
    const profitCached = await finReaderCached.queryProfitReport(actor, profitQuery, new AbortController().signal);
    const storeProfitDirect = profitDirect.rows.find(s => s.hallId === storeHallId)!;
    const storeProfitCached = profitCached.rows.find(s => s.hallId === storeHallId)!;
    assert.equal(storeProfitDirect.refCost, "520.00");
    assert.equal(storeProfitDirect.missingCostLines, 0);
    assert.equal(storeProfitCached.refCost, "520.00");
    assert.equal(storeProfitCached.missingCostLines, 0);

    // --- BUG 8 & BUG 10 PROOF: off-price purchase return preserves moving weighted-average cost (100.00 instead of 280.00), and Merchandise Analysis reads pcs.avg_purchase_cost when product.purchase_price = 0 ---
    const poInId = randomUUID();
    const poRetId = randomUUID();
    await runSeed(async c => {
      await c.query(
        `INSERT INTO naijue_erp.purchase_header (id, number, business_type, business_date, supplier_id, warehouse_id, status, version, total_amount, created_by_account_id, approved_by_account_id, approved_at, stock_basis)
         VALUES
           ($1::uuid, 'PS-2026-12-0001', 'PURCHASE', '2026-12-01', $3::uuid, $4::uuid, 'APPROVED', 2, 1000.00, $5::uuid, $5::uuid, '2026-12-01T08:00:00Z', 'RUNTIME_LEDGER'),
           ($2::uuid, 'PS-2026-12-0002', 'RETURN', '2026-12-05', $3::uuid, $4::uuid, 'APPROVED', 2, -50.00, $5::uuid, $5::uuid, '2026-12-05T08:00:00Z', 'RUNTIME_LEDGER')`,
        [poInId, poRetId, supplierId, hqWhId, adminAccId],
      );
      await c.query(
        `INSERT INTO naijue_erp.purchase_line (id, purchase_id, line_no, sku_id, quantity, unit_price, line_amount, is_current)
         VALUES
           ($1::uuid, $3::uuid, 1, $5::uuid, 10, 100.00, 1000.00, true),
           ($2::uuid, $4::uuid, 1, $5::uuid, -5, 10.00, -50.00, true)`,
        [randomUUID(), randomUUID(), poInId, poRetId, skuId2],
      );
    });
    const migration = fs.readFileSync(path.join(process.cwd(), "adapters/postgres/migrations/0043_perf_100x_set_ops_and_read_models.sql"), "utf8");
    const purchaseVersion = async () => (await targetPool!.query("SELECT xmin::text AS version FROM naijue_erp.sku_latest_approved_purchase WHERE sku_id=$1", [skuId2])).rows[0]?.version;
    // Replica seeding bypassed maintenance. Simulate one missing trigger to exercise recovery.
    assert.equal(await purchaseVersion(), undefined);
    await targetPool.query("DROP TRIGGER sync_latest_purchase ON naijue_erp.purchase_line");
    await targetPool.query(migration);
    const priorVersion = await purchaseVersion();
    assert.ok(priorVersion);
    await targetPool.query(migration);
    assert.equal(await purchaseVersion(), priorVersion);
    await targetPool.query(fs.readFileSync(path.join(migrationsDir, "0044_perf_v2_catalog_domain_and_indexes.sql"), "utf8"));
    const latest = await targetPool.connect();
    try {
      await latest.query("BEGIN");
      await latest.query("UPDATE naijue_erp.purchase_header SET status='DRAFT', approved_at=NULL, approved_by_account_id=NULL,version=3 WHERE id=$1",[poInId]);
      assert.equal((await latest.query("SELECT FROM naijue_erp.sku_latest_approved_purchase WHERE sku_id=$1", [skuId2])).rowCount,0);
    } finally { await latest.query("ROLLBACK"); latest.release(); }
    const photos = new PostgresProductColorPhotoStore(issuer.pool, new MvccDomainCache(256, 200));
    const page = await photos.listQueue({ tab: "pending", query: "", limit: 10 });
    assert.equal(page.items.find(x => x.productId === prodId2)?.lastPurchaseDate, "2026-12-01");
    const mobile = Fastify();
    try {
      await mobile.register(createProductColorPhotoHttpPlugin({ authenticate: async () => null, store: photos,
        codec: { async decode() { throw Error("unexpected upload"); } }, mediaRoot: process.cwd() }));
      const url = `/mobile-photos/public/${encodeURIComponent(await photos.getPublicToken())}/queue?tab=pending&limit=10`;
      const stamp = (await mobile.inject(url)).json().stamp;
      assert.match(stamp, /^[a-f0-9]{64}$/);
      const times = [];
      for (let i=0; i<100; i++) {
        const start = performance.now();
        const hit = await mobile.inject({ url, headers: { "x-if-none-match-stamp": stamp } });
        times.push(performance.now() - start);
        assert.deepEqual(hit.json(), { unchanged: true, stamp });
      }
      times.sort((a,b) => a-b);
      t.diagnostic(`queue Fastify.inject warm n=100 p50=${times[49]!.toFixed(3)}ms p95=${times[94]!.toFixed(3)}ms max=${times[99]!.toFixed(3)}ms`);
    } finally { await mobile.close(); }
    await targetPool.query(`SELECT naijue_erp.refresh_product_cost_state(ARRAY[$1::uuid])`, [prodId2]);

    const pcsRow = (await targetPool.query(`SELECT avg_purchase_cost::text, latest_purchase_cost::text FROM naijue_erp.product_cost_state WHERE product_id = $1::uuid`, [prodId2])).rows[0]!;
    // Old naive SUM(line_amount)/SUM(qty) = (1000 - 50) / (10 - 5) = 190.00! Moving average keeps exact 100.00!
    assert.equal(pcsRow.avg_purchase_cost, "100.00");

    // Also prove backfill_historical_sales_cost_snapshots uses moving average (100.00, never 190.00)
    const sale2Id = randomUUID();
    const sale2LineId = randomUUID();
    await runSeed(async c => {
      await c.query(
        `INSERT INTO naijue_erp.sales_header (id, number, business_type, business_date, hall_id, customer_id, warehouse_id, status, version, gross_amount, order_discount, net_due, created_by_account_id, approved_by_account_id, approved_at, stock_basis)
         VALUES ($1::uuid, 'SA-2026-12-0002', 'SALE', '2026-12-12', $2::uuid, $3::uuid, $4::uuid, 'APPROVED', 2, 599.00, 0.00, 599.00, $5::uuid, $5::uuid, '2026-12-12T09:00:00Z', 'RUNTIME_LEDGER')`,
        [sale2Id, storeHallId, customerId, storeMainWhId, adminAccId],
      );
      await c.query(
        `INSERT INTO naijue_erp.sales_line (id, sales_id, line_no, sku_id, quantity, is_current, reference_price, deal_price, pricing_rule, zero_confirmed, line_amount, allocated_discount, is_gift, product_code_snapshot, product_name_snapshot, color_name_snapshot, fit_name_snapshot, size_name_snapshot)
         VALUES ($1::uuid, $2::uuid, 1, $3::uuid, 1, true, 599.00, 599.00, 'UNIT_PRICE', false, 599.00, 0.00, false, 'EMP-002', '实证桑蚕丝T恤', '藏青', 'A版', '170/M')`,
        [sale2LineId, sale2Id, skuId2],
      );
    });
    await targetPool.query(`SELECT naijue_erp.backfill_historical_sales_cost_snapshots(false)`);
    const backfillSnap = (await targetPool.query(`SELECT unit_cost::text, cost_source FROM naijue_erp.sales_line_cost_snapshot WHERE sales_line_id = $1::uuid`, [sale2LineId])).rows[0]!;
    assert.equal(backfillSnap.unit_cost, "100.00");
    assert.equal(backfillSnap.cost_source, "PURCHASE_AVG");

    const dispatchStore = new PostgresDispatchReferenceStore(issuer.pool as unknown as PgPool, mvccCache);
    await t.test("PG → Fastify → web: indexed main and legacy scans, combined dispatch metadata", async () => {
      const app = Fastify();
      const principal = { ...actor, staffId: entityId("staff", adminStaffId), loginName: "admin", authVersion: 1 };
      const authenticate = async () => ({ accountId: actor.accountId, hallId: null });
      const origin = "https://erp.example.test";
      const calls: URL[] = [];
      const http: HttpQueryOptions = { origin, basePath: "", async fetch(input, init) {
        const url = new URL(input);
        calls.push(url);
        const res = await app.inject({
          method: init.method === "POST" ? "POST" : "GET", url: url.pathname + url.search,
          headers: { origin, cookie: "__Host-naijue_session=" + "A".repeat(43),
            ...(init.body ? { "content-type": "application/json" } : {}) },
          ...(init.body ? { payload: String(init.body) } : {}),
        });
        return new Response(res.body, { status: res.statusCode, headers: { "content-type": "application/json" } });
      } };
      try {
        await app.register(createCatalogBootstrapHttpPlugin({ authenticate, reader: new PostgresCatalogBootstrapReader(issuer.pool, issuer.ordinaryRead, new MvccDomainCache()) }));
        await app.register(createDictionaryReadHttpPlugin({ authenticate, dependencies: {
          authorization: { async authorize(_, intent) { return { kind: intent.kind, targetId: null }; } },
          reader: new PostgresDictionaryReadReader(issuer.pool),
        } }));
        await app.register(createDispatchReferenceHttpPlugin({
          authentication: { trustedOrigin: origin, service: { async resolve() { return { ...principal, roles: ["ADMIN"] }; } } as never },
          store: dispatchStore, now: () => "2026-12-15T12:00:00.000Z",
        }));
        bindCatalog(http, principal); setCatalogRoute(http, "transfer");
        const reader = createCurrentFormHttpReader(http);
        await ensureCatalogBootstrap(http, actor.accountId);
        for (let i = 0; i < 200 && !catalogAccess(http)?.hot; i++) await delay(10);
        assert.ok(catalogAccess(http)?.hot, calls.map(u => u.pathname).join(","));
        const before = calls.length;
        for (const [barcode, kind] of [["00123", "MAIN"], ["00987", "CONFIRMED_OLD"]] as const) {
          const hit = await reader.readBarcode({ context: { kind: "TRANSFER_DRAFT" }, barcode }, signal);
          assert.ok("product" in hit);
          assert.equal(hit.sku.id, skuId);
          assert.equal(hit.product.id, prodId);
          assert.equal(hit.product.minimumPrice, "77.00");
          assert.deepEqual(hit.product.category, { id: catId, label: "男装夹克" });
          assert.equal(hit.sku.standardFit, false); // The fixture uses code A, not 5.
          assert.equal(hit.sku.sizeGroupId, sgId);
          assert.equal(hit.binding.kind, kind);
        }
        assert.equal(calls.length, before);
        const bySku = await reader.readProducts({ context: { kind: "TRANSFER" }, search: "emp-001-a-1", page: 1, pageSize: 20 }, signal, true);
        assert.deepEqual(bySku.items.map(item => item.id), [prodId]);
        assert.equal(calls.length, before);
        const list = await createDispatchReferenceHttpClient(http).queryAnalysisList({
          hallId: null, seasonIds: [], period: "30d", startDate: "", endDate: "", keyword: "EMP-002",
          role: "all", tags: [], actions: [], catGroup: "all", sortCol: "sold", page: 1, pageSize: 50,
        }, signal);
        assert.equal(calls.length, before + 1);
        assert.equal(calls.at(-1)?.searchParams.get("includeMeta"), "1");
        assert.equal(list.meta.sourceWarehouseId, hqWhId);
        assert.equal(list.meta.canViewProfit, true);
        assert.ok(list.items.some(item => item.productId === prodId2));
      } finally { clearCatalogBootstrapMemory(actor.accountId); await app.close(); }
    });
    const analysisRes = await dispatchStore.queryAnalysisList({
      period: "custom",
      startDate: "2026-12-01",
      endDate: "2026-12-15",
      today: "2026-12-15",
      periodDays: 15,
      lyStart: "2025-12-01",
      lyEnd: "2025-12-15",
      hallId: null,
      canViewProfit: true,
      role: "profit",
      seasonIds: [],
      catGroup: "all",
      keyword: "EMP-002",
      sortCol: "",
      page: 1,
      pageSize: 20,
    });
    const emp002 = analysisRes.items.find(it => it.productCode === "EMP-002")!;
    assert.equal(emp002.cost, 100);
    assert.equal(emp002.tiedCapital, 1500); // 15 pcs * 100

    // --- BUG 12 PROOF: hall with default_sales_warehouse_id = NULL skips '0温岭特卖仓' and falls back to '温岭主仓' across Replenishment & Dispatch ---
    const repStore = new PostgresReplenishmentStore(issuer.pool as unknown as PgPool, () => "2026-12-15T12:00:00.000Z", mvccCache);
    const repStores = await repStore.listStores();
    assert.equal(repStores.find(s => s.hallId === storeHallId)?.defaultWarehouseId, storeMainWhId);
    assert.deepEqual(repStores.find(s => s.hallId === storeHallId)?.staffNames, ["店长"]);
    await assert.rejects(
      () => repStore.createOrder({
        hallId: storeHallId,
        authorName: "不在名单",
        note: "补货测试",
        source: "ERP",
        clientRequestKey: "emp-rep-invalid-author",
        items: [{ skuId, quantity: 1 }],
      }, adminAccId),
      { code: "INVALID_AUTHOR" },
    );
    const createdOrder = await repStore.createOrder({
      hallId: storeHallId,
      authorName: "店长",
      note: "补货测试",
      source: "ERP",
      clientRequestKey: "emp-rep-1",
      items: [{ skuId, quantity: 2 }],
    }, adminAccId);
    assert.equal(createdOrder.targetWarehouseId, storeMainWhId);
    assert.deepEqual(await repStore.getReminders(), { pending: 1, unprinted: 1 });

    const dispMeta = await dispatchStore.getMeta();
    assert.equal(dispMeta.stores.find(s => s.hallId === storeHallId)?.defaultWarehouseId, storeMainWhId);
    const resolvedWh = await dispatchStore.resolveTransferWarehouses(storeHallId);
    assert.equal(resolvedWh?.toWarehouseId, storeMainWhId);
    const skuMatrix = await dispatchStore.getSkuMatrix(storeHallId, [prodId]);
    assert.equal(skuMatrix?.targetWarehouseId, storeMainWhId);

    // --- BUG 13 & BUG 14 PROOF: Label Printing one-size / clear-token overrides & clearing care_width to null ('未标注') ---
    const labelStore = new PostgresLabelPrintingStore(issuer.pool, {
      runtime27: issuer.runtime27,
      ordinaryRead: issuer.ordinaryRead,
      now: () => "2026-12-15T12:00:00.000Z",
      mvccCache,
    });
    await labelStore.saveDefaultSizeMappings(actor, {
      sizeGroupId: sgId,
      fitId: null,
      garmentScope: "ALL",
      items: [
        { sizeId: sizeId1, offlineModel: "175/96A", offlineSpec: "50" },
        { sizeId: sizeId2, offlineModel: "180/100A", offlineSpec: "52" },
      ],
    });
    await labelStore.saveProductSizeOverrides(actor, {
      productId: prodId,
      fitId,
      items: [
        { sizeId: sizeId1, offlineModel: "", offlineSpec: "均码" }, // auto-suppresses 175/96A
        { sizeId: sizeId2, offlineModel: "", offlineSpec: "54" },   // ordinary blank inherits 180/100A ('留空跟默认')
      ],
    });
    const ws1 = await labelStore.readProductWorkspace(actor, prodId, "PRICE_TAG");
    const fitItems1 = ws1.fitSizeMappings.find(f => f.fitId === fitId)!.items;
    const sz1Mapped = fitItems1.find(i => i.sizeId === sizeId1)!;
    const sz2Mapped = fitItems1.find(i => i.sizeId === sizeId2)!;
    assert.equal(sz1Mapped.offlineModel, "");
    assert.equal(sz1Mapped.offlineSpec, "均码");
    assert.equal(sz2Mapped.offlineModel, "180/100A");
    assert.equal(sz2Mapped.offlineSpec, "54");

    // Explicit '-' clear token blanks offlineModel on non-free size too
    await labelStore.saveProductSizeOverrides(actor, {
      productId: prodId,
      fitId,
      items: [{ sizeId: sizeId2, offlineModel: "-", offlineSpec: "54" }],
    });
    const ws2 = await labelStore.readProductWorkspace(actor, prodId, "PRICE_TAG");
    const sz2Cleared = ws2.fitSizeMappings.find(f => f.fitId === fitId)!.items.find(i => i.sizeId === sizeId2)!;
    assert.equal(sz2Cleared.offlineModel, "");
    assert.equal(sz2Cleared.offlineSpec, "54");
    assert.equal(sz2Cleared.overrideModel, "-");

    // Bug 14: upload CARE_LABEL with '6.0cm', then re-upload with null ('未标注') -> careWidth becomes null instead of trapped at '6.0cm'
    const btwBuf = makeSyntheticBtwBuffer("w1");
    const tpl1 = await labelStore.uploadTemplate(actor, {
      productId: prodId,
      labelKind: "CARE_LABEL",
      fileName: "EMP-001-wash.btw",
      careWidth: "6.0cm",
      bytes: btwBuf,
    });
    assert.equal(tpl1.careWidth, "6.0cm");

    const tplCleared = await labelStore.uploadTemplate(actor, {
      productId: prodId,
      labelKind: "CARE_LABEL",
      fileName: "EMP-001-wash.btw",
      careWidth: null,
      expectedTemplateId: tpl1.id,
      expectedSha256: tpl1.sha256,
      expectedVersion: tpl1.version,
      bytes: btwBuf,
    });
    assert.equal(tplCleared.careWidth, null);
    // The fixture imports documents in replica mode, which bypasses incremental summary triggers.
    await targetPool.query("SELECT naijue_erp.recompute_customer_product_last_deal($1,id) FROM naijue_erp.product", [customerId]);
    await targetPool.query("SELECT naijue_erp.recompute_party_balance_pair('CUSTOMER',$1,'SUPPLIER',$2)", [customerId, supplierId]);
    await targetPool.query("SELECT naijue_erp.rebuild_perf_100x_v2_summaries()");
    await targetPool.query("SELECT naijue_erp.recompute_hall_daily_performance_summary(NULL, NULL)");
    execFileSync(process.execPath, ["scripts/verify-perf-100x.mjs"], {
      env: { ...process.env, NAIJUE_VERIFY_PG_URL: targetUrl.toString() }, stdio: "inherit",
    });
  } finally {
    if (ownedRuntimePool) await ownedRuntimePool.dispose().catch(() => {});
    if (targetPool) await targetPool.end().catch(() => {});
    await adminPool.query(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`, [dbName]).catch(() => {});
    await adminPool.query(`DROP DATABASE IF EXISTS ${dbName}`).catch(() => {});
    await adminPool.query(`DROP ROLE IF EXISTS ${rtRole}`).catch(() => {});
    await adminPool.end().catch(() => {});
  }
});
