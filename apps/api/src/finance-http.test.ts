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

test("finance HTTP: enforces 401 unauthenticated, 403 for WAREHOUSE/SALESPERSON, and 200 for ADMIN/FINANCE", async t => {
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
      return { items: [], total: 0, page: 1, pageSize: 20, summary: { approvedCount: 0, draftCount: 0, totalAmount: "0.00", totalDiscount: "0.00" } };
    },
    async getDocumentDetail() { throw new DomainError("FINANCE_NOT_FOUND", "单据不存在"); },
    async listOtherParties(a) { assertAllowed(a); return { items: [], total: 0, page: 1, pageSize: 20 }; },
    async listCategories(a) { assertAllowed(a); return []; },
    async queryPartyReconciliation(a) {
      assertAllowed(a);
      return { rows: [], summary: { totalSupplierPayable: "0.00", totalReceivable: "0.00", totalOtherNet: "0.00", activePartyCount: 0 } };
    },
    async queryPartyStatement() { throw new DomainError("FINANCE_NOT_FOUND", "not found"); },
    async queryFundAccountSummary(a) {
      assertAllowed(a);
      return { rows: [], summary: { totalBalance: "0.00", bankPublicBalance: "0.00", wechatAlipayCashBalance: "0.00", mallCounterBalance: "0.00", periodInflow: "0.00", periodOutflow: "0.00" } };
    },
    async queryFundAccountLedger() { throw new DomainError("FINANCE_NOT_FOUND", "not found"); },
    async queryExpenseStats(a) {
      assertAllowed(a);
      return { rows: [], summary: { totalExpense: "0.00", staffPayroll: "0.00", mallRentComm: "0.00", mallUtilityMisc: "0.00", logisticsWarehouse: "0.00", travelOfficeTax: "0.00", totalOtherIncome: "0.00" }, drilldown: [], drilldownTotal: 0, drilldownTruncated: false };
    },
  };

  const store: FinanceStore = {
    async executeDocumentCommand(a) {
      assertAllowed(a);
      return { operationId: "00000000-0000-4000-8000-000000000901", documentId: "00000000-0000-4000-8000-000000000902", number: "FK-2026-12-0001", status: "APPROVED", version: 1 };
    },
    async executeOtherPartyCommand(a) {
      assertAllowed(a);
      return { operationId: "00000000-0000-4000-8000-000000000903", partyId: PARTY_ID, code: "WL-0001", version: 1 };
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

  // Unauthenticated -> 401
  assert.equal((await post("/finance/documents/query")).statusCode, 401);

  // SALESPERSON & WAREHOUSE -> 403 across reads & commands
  for (const deniedRole of ["SALESPERSON", "WAREHOUSE"] as const) {
    actor = { accountId: ACC_ID, hallId: null, role: deniedRole };
    assert.equal((await post("/finance/documents/query")).statusCode, 403);
    assert.equal((await post("/finance/reports/party-reconciliation/query")).statusCode, 403);
    assert.equal((await post("/finance/reports/fund-accounts/query")).statusCode, 403);
    assert.equal((await post("/finance/other-parties/query")).statusCode, 403);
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

  // ADMIN & FINANCE -> 200
  for (const okRole of ["ADMIN", "FINANCE"] as const) {
    actor = { accountId: ACC_ID, hallId: null, role: okRole };
    assert.equal((await post("/finance/references/query")).statusCode, 200);
    assert.equal((await post("/finance/documents/query")).statusCode, 200);
    assert.equal((await post("/finance/reports/party-reconciliation/query")).statusCode, 200);
    assert.equal((await post("/finance/reports/fund-accounts/query")).statusCode, 200);
    assert.equal((await post("/finance/reports/expense-stats/query")).statusCode, 200);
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
        totalAmount: "200.00",
        settlements: [{ paymentAccountId: FUND_ID, paymentMethodId: null, amount: "200.00" }],
      },
    });
    assert.equal(created.statusCode, 200);
    assert.equal(created.json().number, "FK-2026-12-0001");
  }

  // Invalid payload -> 400
  actor = { accountId: ACC_ID, hallId: null, role: "FINANCE" };
  assert.equal((await post("/finance/documents/commands", { action: "SAVE_DRAFT", requestKey: "rk-bad", id: null, expectedVersion: null, values: { docKind: "PAYMENT", businessDate: "2026-12-07", totalAmount: "-5.00" } })).statusCode, 400);
});
