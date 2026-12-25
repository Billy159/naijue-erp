import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { PostgresCurrentFormReader } from "../adapters/postgres/src/current-form-reader.ts";
import { PostgresSalesQueryReader } from "../adapters/postgres/src/sales-query-reader.ts";
import { currentCustomerRecommendationWire, currentProductPricingWire } from "../apps/api/src/current-form-http.ts";
import { defaultDealPriceForProduct, isNonRetailCustomer, productReferencePrice, salesProposalBelowMinimumLines, salesProposalCreditStatus } from "../apps/web/src/current-form/sales-proposal.ts";
import { parseCustomerCreditLimit, parseCustomerPriceTier, customerPriceTierShortLabel } from "../packages/application/src/customer-pricing.ts";
import { createNativeTransactionSalesBusinessRules, type NativeSalesReferenceFacts } from "../packages/application/src/sales-native-facts.ts";
import { createSalesService } from "../packages/application/src/sales-service.ts";
import type { SalesTransaction } from "../packages/application/src/ports.ts";
import { minorAmount, quantity, version } from "../packages/domain/src/values.ts";
import { actor, ids, sid, syntheticDraft } from "./support/synthetic-fixtures.ts";
import { SyntheticStore } from "./support/synthetic-store.ts";

test("customer-pricing validates all 7 tiers and nullable nonnegative credit limits", () => {
  assert.equal(parseCustomerPriceTier("retail_price"), "retail_price");
  assert.equal(parseCustomerPriceTier("wholesale5_price"), "wholesale5_price");
  assert.equal(customerPriceTierShortLabel("wholesale5_price"), "五级批发价");
  assert.equal(customerPriceTierShortLabel("retail_price"), "参考零售价");
  assert.throws(() => parseCustomerPriceTier("purchase_price"), { code: "INVALID_PARTY_INPUT" });
  assert.equal(parseCustomerCreditLimit(null), null);
  assert.equal(parseCustomerCreditLimit(""), null);
  assert.equal(parseCustomerCreditLimit("0"), "0.00");
  assert.equal(parseCustomerCreditLimit("50000.5"), "50000.50");
  assert.throws(() => parseCustomerCreditLimit("-1"), { code: "INVALID_PARTY_INPUT" });
});

test("sales credit limit is a soft warning for ADMIN/WAREHOUSE; SALESPERSON cannot leave nonzero sales unpaid", async () => {
  for (const role of ["ADMIN", "WAREHOUSE", "SALESPERSON"] as const) {
    const store = new SyntheticStore();
    store.seedBalance({ warehouseId: ids.warehouse, skuId: ids.sku, quantity: quantity("10"), version: version(1), lastOperationId: null, updatedAt: "2026-10-20T00:00:00Z" });
    const existingBalance = minorAmount("6000000");
    const creditLimit = minorAmount("5000000");
    const baseDraft = syntheticDraft();
    const bigLine = { ...baseDraft.lines[0]!, quantity: quantity("2"), dealPrice: minorAmount("35000"), referencePrice: minorAmount("35000"), lineAmount: minorAmount("70000") };
    const staffId = sid("staff", 1);
    const unpaidDraft = {
      ...baseDraft,
      header: { ...baseDraft.header, salespersonId: staffId, grossAmount: minorAmount("70000"), orderDiscount: minorAmount("0"), netDue: minorAmount("70000") },
      lines: [bigLine],
      settlements: [],
    };
    const factsFor = (doc: typeof unpaidDraft): NativeSalesReferenceFacts => ({
      salesId: doc.header.id,
      actorRole: role,
      hall: { id: ids.hall, enabled: true, defaultCustomerId: role === "SALESPERSON" ? ids.customer : null },
      warehouse: { id: ids.warehouse, hallId: ids.hall, enabled: true },
      customer: { id: ids.customer, enabled: true, priceTier: "wholesale5_price", creditLimit, existingBalance },
      salesperson: { id: staffId, employmentStatus: "在职" },
      paymentAccounts: [{ id: ids.payment, enabled: true, methodId: sid("paymentMethod", 31), methodEnabled: true }],
      skus: [{ id: ids.sku, productId: sid("product", 1), enabled: true, snapshot: { productCode: bigLine.snapshot.productCode, productName: bigLine.snapshot.productName, colorName: bigLine.snapshot.colorName, fitName: bigLine.snapshot.fitName, sizeName: bigLine.snapshot.sizeName } }],
      products: [{ id: sid("product", 1), enabled: true, referencePrice: minorAmount("35000"), minimumPrice: null }],
      barcodes: [],
      retainedLines: [],
    });
    let seq = 9000;
    const service = createSalesService({
      unitOfWork: {
        transaction<T>(work: (tx: SalesTransaction) => Promise<T>) {
          return store.transaction(tx => work({ ...tx, async getCurrentSalesReferenceFacts(doc) { return factsFor(doc as typeof unpaidDraft); } }));
        },
      },
      rules: createNativeTransactionSalesBusinessRules(),
      authorization: { async assertAllowed() {} },
      now: () => "2026-10-20T12:00:00Z",
      newId: kind => sid(kind, seq++),
    });

    if (role === "SALESPERSON") {
      await assert.rejects(
        service.execute({ action: "SAVE", actor, requestKey: `save-overlimit-${role}`, expectedVersion: null, draft: unpaidDraft }),
        { code: "INVALID_SETTLEMENT" },
      );
      const zeroSettlementDraft = {
        ...unpaidDraft,
        settlements: [{ id: sid("settlement", 91), salesId: ids.sales, lineNo: 1, paymentAccountId: ids.payment, paymentMethodId: sid("paymentMethod", 31), direction: "RECEIVE" as const, amount: minorAmount("0") }],
      };
      await assert.rejects(
        service.execute({ action: "SAVE", actor, requestKey: `save-zero-${role}`, expectedVersion: null, draft: zeroSettlementDraft }),
        { code: "INVALID_SETTLEMENT" },
      );
      const paidDraft = {
        ...unpaidDraft,
        settlements: [{ id: sid("settlement", 92), salesId: ids.sales, lineNo: 1, paymentAccountId: ids.payment, paymentMethodId: sid("paymentMethod", 31), direction: "RECEIVE" as const, amount: minorAmount("70000") }],
      };
      await service.execute({ action: "SAVE", actor, requestKey: `save-paid-${role}`, expectedVersion: null, draft: paidDraft });
      const approved = await service.execute({ action: "APPROVE", actor, requestKey: `approve-paid-${role}`, expectedVersion: version(1), salesId: ids.sales });
      assert.equal(approved.status, "APPROVED");
      continue;
    }

    await service.execute({ action: "SAVE", actor, requestKey: `save-overlimit-${role}`, expectedVersion: null, draft: unpaidDraft });
    const approved = await service.execute({ action: "APPROVE", actor, requestKey: `approve-overlimit-${role}`, expectedVersion: version(1), salesId: ids.sales });
    assert.equal(approved.status, "APPROVED", `role ${role} should be able to approve over-credit-limit sales`);
  }

  const migrationSql = fs.readFileSync(
    path.resolve("adapters/postgres/migrations/0017_sales_credit_limit_soft_warning.sql"),
    "utf8",
  );
  assert.match(migrationSql, /DROP TRIGGER IF EXISTS lock_customer_credit_on_status_change ON naijue_erp\.sales_header;/);
  assert.doesNotMatch(migrationSql, /RAISE EXCEPTION 'SALES_CREDIT_LIMIT_EXCEEDED'/);
});

test("PostgresSalesQueryReader masks customer priceTier to retail_price for SALESPERSON while preserving persisted document line referencePrice", async () => {
  const time = "2026-10-20T12:00:00.000000Z";
  const makePool = (dbRole: "SALESPERSON" | "ADMIN" | "WAREHOUSE", customerPriceTier: string, lineReferencePrice: string, capturedBalanceSql?: string[]) => ({
    async connect() {
      return {
        async query(sql: string) {
          if (sql.includes("read-authorization:identity")) {
            return { rows: [{ account_id: actor.accountId, staff_id: sid("staff", 1), login_enabled: true, role: dbRole, roles: [dbRole], employment_status: "在职", hall_id: actor.hallId, native_hall_id: actor.hallId, hall_enabled: true }], rowCount: 1 };
          }
          if (sql.includes("ordinary-detail:ready")) return { rows: [{ business_ready: true }], rowCount: 1 };
          if (sql.includes("sales-detail:header")) {
            return {
              rows: [{
                responsible_staff_id: null, responsible_name: null, created_by_name: "ADMIN", id: ids.sales, number: "XS-MASK-1",
                business_type: "SALE", business_date: "2026-10-20", hall_id: ids.hall, customer_id: ids.customer, salesperson_id: null,
                warehouse_id: ids.warehouse, status: "DRAFT", version: 1, gross_amount: "700.00", order_discount: "0.00", net_due: "700.00",
                note: null, created_by_staff_id: null, approved_by_staff_id: null, created_by_account_id: ids.account, created_hall_id: ids.hall, created_at: time, updated_at: time,
                approved_by_account_id: null, approved_at: null, stock_basis: "RUNTIME_LEDGER",
                hall_name: "HALL", warehouse_name: "WH", customer_name: "WHOLESALE CUST",
                customer_price_tier: customerPriceTier, customer_credit_limit: "50000.00", salesperson_name: null,
              }],
              rowCount: 1,
            };
          }
          if (sql.includes("sales-detail:lines")) {
            return {
              rows: [{
                id: sid("salesLine", 1), sales_id: ids.sales, line_no: 1, sku_id: ids.sku, quantity: "2",
                reference_price: lineReferencePrice, deal_price: "350.00", line_amount: "700.00", allocated_discount: "0.00",
                is_gift: false, pricing_rule: "UNIT_PRICE", discount_tenths: null, zero_confirmed: false,
                product_code_snapshot: "P001", product_name_snapshot: "外套", color_name_snapshot: "黑",
                fit_name_snapshot: "常规", size_name_snapshot: "L", barcode_snapshot: null, is_current: true,
                product_id: sid("product", 1), category_id: null, category_name: null,
              }],
              rowCount: 1,
            };
          }
          if (sql.includes("sales-detail:settlements")) return { rows: [], rowCount: 0 };
          if (sql.includes("sales-detail:customer-balance")) {
            capturedBalanceSql?.push(sql);
            return { rows: [{ customer_balance: "1200.00" }], rowCount: 1 };
          }
          return { rows: [], rowCount: 0 };
        },
        release() {},
      };
    },
  });
  const opts = {
    profile: "source-confirmed-unified-native-v1" as const,
    runtime27: { profile: "EXACT27" as const, contract: "UNIFIED_ORDINARY_RUNTIME27_V1" as const, async assertReady() {} },
  };
  const spSql: string[] = [];
  const spDetail = await new PostgresSalesQueryReader(makePool("SALESPERSON", "wholesale5_price", "350.00", spSql), opts).readViewDetail({
    actor,
    scope: { kind: "restricted", clauses: [{ hallId: ids.hall }] },
    parameters: { salesId: ids.sales },
    signal: new AbortController().signal,
  });
  assert.equal(spDetail.document.lines[0]?.referencePrice, minorAmount("35000"));
  assert.equal(spDetail.customerPricing?.priceTier, "retail_price");
  assert.equal(spDetail.customerPricing?.balance, "1200.00");
  assert.equal(spDetail.customerPricing?.balanceScoped, true);
  assert.equal(spSql[0]?.includes("party_balance_summary"), false);

  const whSql: string[] = [];
  const whDetail = await new PostgresSalesQueryReader(makePool("WAREHOUSE", "wholesale5_price", "350.00", whSql), opts).readViewDetail({
    actor,
    scope: { kind: "all" },
    parameters: { salesId: ids.sales },
    signal: new AbortController().signal,
  });
  assert.equal(whDetail.customerPricing?.priceTier, "wholesale5_price");
  assert.equal(whDetail.customerPricing?.balance, "1200.00");
  assert.equal(whDetail.customerPricing?.balanceScoped, undefined);
  assert.equal(whSql[0]?.includes("party_balance_summary"), true);

  const adminSql: string[] = [];
  const adminDetail = await new PostgresSalesQueryReader(makePool("ADMIN", "wholesale5_price", "350.00", adminSql), opts).readViewDetail({
    actor,
    scope: { kind: "all" },
    parameters: { salesId: ids.sales },
    signal: new AbortController().signal,
  });
  assert.equal(adminDetail.document.lines[0]?.referencePrice, minorAmount("35000"));
  assert.equal(adminDetail.customerPricing?.priceTier, "wholesale5_price");
  assert.equal(adminDetail.customerPricing?.balanceScoped, undefined);
  assert.equal(adminSql[0]?.includes("party_balance_summary"), true);
});

test("PostgresCurrentFormReader includes finance opening & receipts in customer balance for WAREHOUSE (full grant) but keeps SALESPERSON scoped", async () => {
  const runFor = async (dbRole: "WAREHOUSE" | "SALESPERSON", grant: { readonly kind: "all" } | { readonly kind: "halls"; readonly hallIds: readonly (typeof ids.hall)[] }) => {
    const capturedPageSql: string[] = [];
    const pool = {
      async connect() {
        return {
          async query(sql: string) {
            if (sql.includes("current-form:identity")) {
              return { rows: [{ account_id: actor.accountId, staff_id: sid("staff", 1), login_enabled: true, role: dbRole, roles: [dbRole], employment_status: "在职", hall_id: ids.hall, native_hall_id: ids.hall, hall_enabled: true }], rowCount: 1 };
            }
            if (sql.includes("current-form:sales-hall")) return { rows: [{ id: ids.hall, enabled: true }], rowCount: 1 };
            if (sql.includes("current-form:count")) return { rows: [{ total: "1" }], rowCount: 1 };
            if (sql.includes("current-form:page")) {
              capturedPageSql.push(sql);
              return {
                rows: [{
                  id: ids.customer, name: "方钱江  诸暨", code: "AC-01-0008",
                  hall_id: null, hall_name: null, payment_method_id: null, payment_method_name: null,
                  is_recommended: false, price_tier: "retail_price", credit_limit: "10000.00",
                  customer_balance: "4200.00", is_hall_default_customer: false,
                }],
                rowCount: 1,
              };
            }
            return { rows: [], rowCount: 0 };
          },
          release() {},
        };
      },
    };
    const reader = new PostgresCurrentFormReader(pool, { async authorize() { return grant; } });
    const res = await reader.readSalesReferences(actor, { kind: "customer", hallId: ids.hall, search: "方钱江", page: 1, pageSize: 20 }, new AbortController().signal);
    return { item: res.items[0]!, pageSql: capturedPageSql[0] ?? "" };
  };

  const wh = await runFor("WAREHOUSE", { kind: "all" });
  assert.equal(wh.item.balance, "4200.00");
  assert.equal(wh.item.balanceScoped, undefined);
  assert.equal(wh.pageSql.includes("party_balance_summary"), true);

  const sp = await runFor("SALESPERSON", { kind: "halls", hallIds: [ids.hall] });
  assert.equal(sp.item.balanceScoped, true);
  assert.equal(sp.pageSql.includes("party_balance_summary"), false);
});

test("retail vs non-retail balance visibility, default deal price priority, minimum price checks, and wire negotiation", () => {
  const retailCust = { id: ids.customer, name: "银泰零售客户", code: "AC-05-1", hallId: null, hallName: null, paymentMethodId: null, paymentMethodName: null, priceTier: "retail_price" as const, creditLimit: null, balance: "500.00", isHallDefaultCustomer: true };
  const wholesaleNoTier = { id: sid("customer", 2), name: "方钱江", code: "AC-01-0008", hallId: null, hallName: null, paymentMethodId: null, paymentMethodName: null, priceTier: "retail_price" as const, creditLimit: "10000.00", balance: "0.00", isHallDefaultCustomer: false };
  const wholesaleTier = { ...wholesaleNoTier, priceTier: "wholesale7_price" as const };

  assert.equal(isNonRetailCustomer(retailCust), false);
  assert.equal(isNonRetailCustomer(wholesaleNoTier), true);
  assert.equal(salesProposalCreditStatus({ customer: retailCust, businessType: "SALE" }, null).showBalance, false);
  assert.equal(salesProposalCreditStatus({ customer: wholesaleNoTier, businessType: "SALE" }, null).showBalance, true);

  const prod = { retailPrice: "998.00", customerPrice: "235.00", priceFallbackToRetail: false, lastDealPrice: "200.00" };
  assert.equal(productReferencePrice(prod), "998.00");
  assert.equal(productReferencePrice({ retailPrice: null, customerPrice: "235.00" }), "235.00");
  assert.equal(defaultDealPriceForProduct(prod, retailCust, false), "");
  assert.equal(defaultDealPriceForProduct(prod, wholesaleTier, true), "");
  assert.equal(defaultDealPriceForProduct(prod, wholesaleNoTier, false), "200.00");
  assert.equal(defaultDealPriceForProduct({ ...prod, lastDealPrice: null }, wholesaleTier, false), "235.00");
  assert.equal(defaultDealPriceForProduct({ ...prod, lastDealPrice: null, customerPrice: "998.00" }, wholesaleNoTier, false), "");

  const prodRow = { id: sid("product", 1), code: "P001", name: "外套", retailPrice: "998.00", minimumPrice: "380.00", minimumPriceAvailability: "UNAVAILABLE" as const };
  const mockSku = { id: ids.sku, skuCode: "S1", productId: prodRow.id, productCode: "P001", productName: "外套", colorId: sid("color", 1), colorName: "黑", fitId: sid("fit", 1), fitName: "常规", sizeGroupId: sid("sizeGroup", 1), sizeId: sid("size", 1), sizeName: "L", barcodeAvailability: "UNAVAILABLE" as const };
  const below = salesProposalBelowMinimumLines(
    { lines: [
      { key: "l1", sku: mockSku, product: prodRow, quantity: "1", dealPrice: "300.00", pricingRule: "UNIT_PRICE", discount: "", isGift: false, zeroConfirmed: false },
      { key: "l2", sku: mockSku, product: prodRow, quantity: "1", dealPrice: "0.00", pricingRule: "UNIT_PRICE", discount: "", isGift: true, zeroConfirmed: false },
      { key: "l3", sku: mockSku, product: prodRow, quantity: "-1", dealPrice: "200.00", pricingRule: "UNIT_PRICE", discount: "", isGift: false, zeroConfirmed: false },
    ] },
    { IN: [], OUT: [] },
    null,
  );
  assert.equal(below.length, 1);
  assert.equal(below[0]!.minimumPrice, "380.00");

  const custPayload = { items: [{ id: ids.customer, isRecommended: true, priceTier: "retail_price", creditLimit: null, balance: "0.00", isHallDefaultCustomer: false }], recommendationAvailability: "AVAILABLE" };
  assert.equal(Object.hasOwn((currentCustomerRecommendationWire(custPayload, "customer", "customer-v3") as { items: Record<string, unknown>[] }).items[0]!, "isHallDefaultCustomer"), true);
  assert.equal(Object.hasOwn((currentCustomerRecommendationWire(custPayload, "customer", "customer-v2") as { items: Record<string, unknown>[] }).items[0]!, "isHallDefaultCustomer"), false);
  const prodPayload = { items: [{ id: sid("product", 1), retailPrice: "998.00", minimumPrice: "380.00", wholesalePrices: [], lastDealPrice: "200.00", lastDealDate: "2026-12-01" }] };
  assert.equal(Object.hasOwn((currentProductPricingWire(prodPayload, "product-pricing-v2") as { items: Record<string, unknown>[] }).items[0]!, "minimumPrice"), true);
  assert.equal(Object.hasOwn((currentProductPricingWire(prodPayload, undefined) as { items: Record<string, unknown>[] }).items[0]!, "minimumPrice"), false);
});
