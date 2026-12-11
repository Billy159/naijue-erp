import test from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import { DomainError } from "../../../packages/domain/src/errors.ts";
import { entityId } from "../../../packages/domain/src/values.ts";
import type { ActorContext } from "../../../packages/application/src/ports.ts";
import type { FinanceQueryReader, FinanceStore } from "../../../packages/application/src/finance-ports.ts";
import { createFinanceHttpPlugin } from "./finance-http.ts";

const ACC_ID = entityId("account", "00000000-0000-4000-8000-000000000101");
const PARTY_ID = "00000000-0000-4000-8000-000000000201";
const FUND_ID = "00000000-0000-4000-8000-000000000301";

test("finance HTTP: enforces 401 unauthenticated, 403 for WAREHOUSE/SALESPERSON, 200 for ADMIN/FINANCE, and signed-amount validation", async t => {
  let actor: (ActorContext & { readonly role: "ADMIN" | "FINANCE" | "WAREHOUSE" | "SALESPERSON" }) | null = null;

  const assertAllowed = (a: ActorContext) => {
    assert.equal(a.accountId, ACC_ID);
    const role = actor?.role;
    if (role !== "ADMIN" && role !== "FINANCE") {
      throw new DomainError("FORBIDDEN", "当前账号角色无权访问财务模块");
    }
  };

  const reader: FinanceQueryReader = {
    async readReferences(a) {
      assertAllowed(a);
      return { halls: [], accounts: [], categories: [], recentExpenseCategoryIds: [], parties: [] };
    },
    async listDocuments(a) {
      assertAllowed(a);
      return {
        items: [],
        total: 0,
        page: 1,
        pageSize: 20,
        tabCounts: { expense: 0, receipt: 0, transfer: 0, debtAdjust: 0 },
        summary: { activeCount: 0, draftCount: 0, totalAmount: "0.00", settledAmount: "0.00", primaryAmount: "0.00", secondaryAmount: "0.00", totalDiscount: "0.00" },
      };
    },
    async getDocumentDetail() { throw new DomainError("FINANCE_NOT_FOUND", "单据不存在"); },
    async listCategories(a) { assertAllowed(a); return []; },
    async queryPartyReconciliation(a) {
      assertAllowed(a);
      return { rows: [], summary: { totalSupplierPayable: "0.00", totalCustomerReceivable: "0.00", activePartyCount: 0, debtAdjustCount: 0 } };
    },
    async queryPartyStatement() { throw new DomainError("FINANCE_NOT_FOUND", "not found"); },
    async queryFundAccountSummary(a) {
      assertAllowed(a);
      return { rows: [], summary: { totalBalance: "0.00", bankPublicBalance: "0.00", wechatAlipayCashBalance: "0.00", mallCounterBalance: "0.00", periodInflow: "0.00", periodOutflow: "0.00", totalAccountCount: 0 } };
    },
    async queryFundAccountLedger() { throw new DomainError("FINANCE_NOT_FOUND", "not found"); },
    async queryFundAccountSalesDay(a) { assertAllowed(a); return []; },
    async queryProfitReport(a) {
      assertAllowed(a);
      return {
        rows: [],
        otherIncomeTotal: "0.00",
        settlementAdjustmentTotal: "0.00",
        summary: { netSales: "0.00", refCost: "0.00", grossProfit: "0.00", grossMarginPct: null, operatingExpense: "0.00", otherIncomeTotal: "0.00", settlementAdjustmentTotal: "0.00", netProfit: "0.00", netMarginPct: null, totalSalesLines: 0, pricedSalesLines: 0 },
        drilldown: null,
      };
    },
  };

  const store: FinanceStore = {
    async executeDocumentCommand(a) {
      assertAllowed(a);
      return { operationId: "00000000-0000-4000-8000-000000000901", documentId: "00000000-0000-4000-8000-000000000902", number: "ZC-2026-12-0001", status: "APPROVED", version: 1 };
    },
    async executeCategoryCommand(a) {
      assertAllowed(a);
      return { operationId: "00000000-0000-4000-8000-000000000904", categoryId: "00000000-0000-4000-8000-000000000905", version: 1 };
    },
  };

  const app = Fastify({ logger: false });
  app.register(createFinanceHttpPlugin({
    authenticate: async () => actor,
    dependencies: { store, reader, now: () => "2026-12-07T08:00:00.000Z" },
  }));
  await app.ready();
  t.after(() => app.close());

  const post = (url: string, body: unknown = {}) =>
    app.inject({ method: "POST", url, headers: { "content-type": "application/json" }, payload: JSON.stringify(body) });

  assert.equal((await post("/finance/documents/query")).statusCode, 401);

  for (const deniedRole of ["SALESPERSON", "WAREHOUSE"] as const) {
    actor = { accountId: ACC_ID, hallId: null, role: deniedRole };
    assert.equal((await post("/finance/documents/query")).statusCode, 403);
    assert.equal((await post("/finance/reports/party-reconciliation/query")).statusCode, 403);
    assert.equal((await post("/finance/reports/fund-accounts/query")).statusCode, 403);
    assert.equal((await post("/finance/reports/profit/query")).statusCode, 403);
    assert.equal((await post("/finance/reports/fund-ledger/sales-day/query", { accountId: FUND_ID, businessDate: "2026-12-07" })).statusCode, 403);
    assert.equal((await post("/finance/documents/commands", {
      action: "SAVE_AND_APPROVE",
      requestKey: "rk-denied",
      id: null,
      expectedVersion: null,
      values: {
        docKind: "PAYMENT",
        businessDate: "2026-12-07",
        partyKind: "SUPPLIER",
        partyId: PARTY_ID,
        totalAmount: "100.00",
        settlements: [{ paymentAccountId: FUND_ID, paymentMethodId: null, amount: "100.00" }],
      },
    })).statusCode, 403);
  }

  for (const okRole of ["ADMIN", "FINANCE"] as const) {
    actor = { accountId: ACC_ID, hallId: null, role: okRole };
    assert.equal((await post("/finance/references/query")).statusCode, 200);
    assert.equal((await post("/finance/documents/query")).statusCode, 200);
    assert.equal((await post("/finance/reports/party-reconciliation/query")).statusCode, 200);
    assert.equal((await post("/finance/reports/fund-accounts/query")).statusCode, 200);
    assert.equal((await post("/finance/reports/profit/query")).statusCode, 200);
    assert.equal((await post("/finance/reports/fund-ledger/sales-day/query", { accountId: FUND_ID, businessDate: "2026-12-07" })).statusCode, 200);

    // Negative supplier refund (red-ink) succeeds when discount = 0
    const created = await post("/finance/documents/commands", {
      action: "SAVE_AND_APPROVE",
      requestKey: `rk-ok-${okRole}`,
      id: null,
      expectedVersion: null,
      values: {
        docKind: "PAYMENT",
        businessDate: "2026-12-07",
        partyKind: "SUPPLIER",
        partyId: PARTY_ID,
        totalAmount: "-200.00",
        discountAmount: "0.00",
        settlements: [{ paymentAccountId: FUND_ID, paymentMethodId: null, amount: "-200.00" }],
      },
    });
    assert.equal(created.statusCode, 200);
    assert.equal(created.json().number, "ZC-2026-12-0001");
  }

  // Red-ink refund with non-zero discount MUST be rejected with 400
  actor = { accountId: ACC_ID, hallId: null, role: "FINANCE" };
  assert.equal((await post("/finance/documents/commands", {
    action: "SAVE_AND_APPROVE",
    requestKey: "rk-bad-disc",
    id: null,
    expectedVersion: null,
    values: {
      docKind: "PAYMENT",
      businessDate: "2026-12-07",
      partyKind: "SUPPLIER",
      partyId: PARTY_ID,
      totalAmount: "-200.00",
      discountAmount: "10.00",
      settlements: [{ paymentAccountId: FUND_ID, paymentMethodId: null, amount: "-200.00" }],
    },
  })).statusCode, 400);

  // Invalid drillUnitKey rejected with 400
  assert.equal((await post("/finance/reports/profit/query", { drillUnitKey: "HALL:not-a-uuid" })).statusCode, 400);

  // Removed legacy endpoints return 404
  assert.equal((await post("/finance/other-parties/query")).statusCode, 404);
});
