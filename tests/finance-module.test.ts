import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { PostgresFinanceQueryReader, isoDate, toMinor } from "../adapters/postgres/src/finance-query-reader.ts";
import { PostgresFinanceStore } from "../adapters/postgres/src/finance-store.ts";
import {
  classifyFundAccountGroup,
  formatFinanceDocumentNumber,
  formatMinorMoney,
  fundAccountDeltaForDoc,
  parseNonNegativeMoney,
  parseNonZeroMoney,
  parsePositiveMoney,
  partyNetReceivableDelta,
} from "../packages/domain/src/finance.ts";
import {
  parseFinanceCategoryCommand,
  parseFinanceDocumentCommand,
  parseFinanceDocumentListQuery,
  parseFinanceDocumentValues,
  parseProfitReportQuery,
} from "../packages/application/src/finance-service.ts";
import type { PgPool } from "../adapters/postgres/src/pg-transactions.ts";
import { entityId } from "../packages/domain/src/values.ts";

const ID_PARTY = "00000000-0000-4000-8000-000000000011";
const ID_ACC_A = "00000000-0000-4000-8000-000000000021";
const ID_ACC_B = "00000000-0000-4000-8000-000000000022";
const ID_HALL = "00000000-0000-4000-8000-000000000031";
const ID_CAT = "00000000-0000-4000-8000-000000000041";
const ID_DOC = "00000000-0000-4000-8000-000000000051";
const ID_ACTOR = entityId("account", "00000000-0000-4000-8000-000000000099");

test("finance domain: Option A numbering, signed red-ink conservation, and unpaid credit expense delta", () => {
  // Option A unified numbering prefixes
  assert.equal(formatFinanceDocumentNumber("EXPENSE", "2026-12-07", 18), "ZC-2026-12-0018");
  assert.equal(formatFinanceDocumentNumber("PAYMENT", "2026-12-07", 17), "ZC-2026-12-0017");
  assert.equal(formatFinanceDocumentNumber("RECEIPT", "2026-12-07", 3), "SK-2026-12-0003");
  assert.equal(formatFinanceDocumentNumber("OTHER_INCOME", "2026-12-07", 4), "SK-2026-12-0004");
  assert.equal(formatFinanceDocumentNumber("ACCOUNT_TRANSFER", "2026-12-07", 42), "ZZ-2026-12-0042");
  assert.equal(formatFinanceDocumentNumber("PARTY_ADJUST", "2026-12-07", 5), "QZ-2026-12-0005");

  // Positive supplier payment + discount
  const opening = -1_000_000n;
  const payDelta = partyNetReceivableDelta("PAYMENT", null, parsePositiveMoney("3000.00"), parseNonNegativeMoney("100.00"));
  assert.equal(payDelta, 310_000n);
  assert.equal(formatMinorMoney(opening + payDelta), "-6900.00");

  // Negative supplier refund (red-ink payment): bank increases, net receivable decreases
  const refundMinor = parseNonZeroMoney("-137209.00");
  assert.equal(fundAccountDeltaForDoc("PAYMENT", refundMinor), 13_720_900n);
  assert.equal(partyNetReceivableDelta("PAYMENT", null, refundMinor, 0n), -13_720_900n);

  // Borrowing cash from supplier (305程杨 +269,563): bank increases, company owes supplier more
  const borrowMinor = parsePositiveMoney("269563.00");
  assert.equal(fundAccountDeltaForDoc("RECEIPT", borrowMinor), 26_956_300n);
  assert.equal(partyNetReceivableDelta("RECEIPT", null, borrowMinor, 0n), -26_956_300n);

  // Customer overpayment refund (red-ink receipt -1200): bank decreases, net receivable increases
  const custRefund = parseNonZeroMoney("-1200.00");
  assert.equal(fundAccountDeltaForDoc("RECEIPT", custRefund), -120_000n);
  assert.equal(partyNetReceivableDelta("RECEIPT", null, custRefund, 0n), 120_000n);

  // Expense refund (-194.80): bank increases
  assert.equal(fundAccountDeltaForDoc("EXPENSE", parseNonZeroMoney("-194.80")), 19_480n);
  // Loan repayment via OTHER_INCOME (-2340.50): bank decreases
  assert.equal(fundAccountDeltaForDoc("OTHER_INCOME", parseNonZeroMoney("-2340.50")), -234_050n);

  // Unpaid credit expense vs fully paid party expense (zero double count)
  assert.equal(partyNetReceivableDelta("EXPENSE", null, 50_000n, 0n, 50_000n), 0n);
  assert.equal(partyNetReceivableDelta("EXPENSE", null, 50_000n, 0n, 0n), -50_000n);

  // 4-way PARTY_ADJUST directions
  assert.equal(partyNetReceivableDelta("PARTY_ADJUST", "RECEIVABLE_UP", 50_000n, 0n), 50_000n);
  assert.equal(partyNetReceivableDelta("PARTY_ADJUST", "PAYABLE_DOWN", 50_000n, 0n), 50_000n);
  assert.equal(partyNetReceivableDelta("PARTY_ADJUST", "PAYABLE_UP", 50_000n, 0n), -50_000n);
  assert.equal(partyNetReceivableDelta("PARTY_ADJUST", "RECEIVABLE_DOWN", 50_000n, 0n), -50_000n);
  assert.equal(fundAccountDeltaForDoc("PARTY_ADJUST", 50_000n), 0n);

  // Account grouping & reader helpers
  assert.equal(classifyFundAccountGroup("91101大西洋银泰ST收银台"), "MALL_COUNTER");
  assert.equal(classifyFundAccountGroup("10301支付宝-多立方1881"), "WECHAT_ALIPAY_CASH");
  assert.equal(classifyFundAccountGroup("20101工行陈春祥4203"), "BANK_PUBLIC");
  assert.equal(toMinor("123.45"), 12345n);
  assert.equal(isoDate("2026-12-07T00:00:00Z"), "2026-12-07");
});

test("finance validation: supports signed lines, WAREHOUSE scope, unpaid credit expense, and locks red-ink discount to 0", () => {
  // Mixed positive + negative red-ink EXPENSE lines on HALL
  const mixedExp = parseFinanceDocumentValues({
    docKind: "EXPENSE",
    businessDate: "2026-12-07",
    scopeKind: "HALL",
    hallId: ID_HALL,
    totalAmount: "29820.00",
    lines: [
      { categoryId: ID_CAT, amount: "26800.00", purpose: "商场扣点" },
      { categoryId: ID_CAT, amount: "3320.00", purpose: "电费" },
      { categoryId: ID_CAT, amount: "-300.00", purpose: "退订房费" },
    ],
    settlements: [{ paymentAccountId: ID_ACC_A, paymentMethodId: null, amount: "29820.00" }],
  });
  assert.equal(mixedExp.totalAmount, "29820.00");
  assert.equal(mixedExp.lines[2]!.amount, "-300.00");

  // WAREHOUSE scope (多立方总仓) with null hallId
  const whExp = parseFinanceDocumentValues({
    docKind: "EXPENSE",
    businessDate: "2026-12-07",
    scopeKind: "WAREHOUSE",
    hallId: null,
    totalAmount: "11400.00",
    lines: [{ categoryId: ID_CAT, amount: "11400.00", purpose: "顺丰运费" }],
    settlements: [{ paymentAccountId: ID_ACC_A, paymentMethodId: null, amount: "11400.00" }],
  });
  assert.equal(whExp.scopeKind, "WAREHOUSE");
  assert.equal(whExp.hallId, null);

  // Unpaid credit EXPENSE (no settlements, party specified)
  const unpaidExp = parseFinanceDocumentValues({
    docKind: "EXPENSE",
    businessDate: "2026-12-07",
    scopeKind: "HQ",
    hallId: null,
    partyKind: "SUPPLIER",
    partyId: ID_PARTY,
    totalAmount: "5000.00",
    lines: [{ categoryId: ID_CAT, amount: "5000.00", purpose: "挂账快递费" }],
    settlements: [],
  });
  assert.equal(unpaidExp.partyId, ID_PARTY);
  assert.equal(unpaidExp.settlements.length, 0);

  // Reject overpaid credit EXPENSE (150 paid > 100 expense)
  assert.throws(() => parseFinanceDocumentValues({
    docKind: "EXPENSE",
    businessDate: "2026-12-07",
    scopeKind: "HQ",
    hallId: null,
    partyKind: "SUPPLIER",
    partyId: ID_PARTY,
    totalAmount: "100.00",
    lines: [{ categoryId: ID_CAT, amount: "100.00", purpose: "快递费" }],
    settlements: [{ paymentAccountId: ID_ACC_A, paymentMethodId: null, amount: "150.00" }],
  }), /不能超过费用明细合计/);

  // Reject OTHER_PARTY (deleted)
  assert.throws(() => parseFinanceDocumentValues({
    docKind: "PAYMENT",
    businessDate: "2026-12-07",
    partyKind: "OTHER_PARTY",
    partyId: ID_PARTY,
    totalAmount: "100.00",
    settlements: [{ paymentAccountId: ID_ACC_A, paymentMethodId: null, amount: "100.00" }],
  }), /选项无效/);

  // Reject non-zero discount on red-ink PAYMENT
  assert.throws(() => parseFinanceDocumentValues({
    docKind: "PAYMENT",
    businessDate: "2026-12-07",
    partyKind: "SUPPLIER",
    partyId: ID_PARTY,
    totalAmount: "-500.00",
    discountAmount: "50.00",
    settlements: [{ paymentAccountId: ID_ACC_A, paymentMethodId: null, amount: "-500.00" }],
  }), /不能填写抹零/);

  // Reject SAVE_DRAFT on ACCOUNT_TRANSFER and PARTY_ADJUST
  assert.throws(() => parseFinanceDocumentCommand({
    action: "SAVE_DRAFT",
    requestKey: "rk-tr-draft",
    id: null,
    expectedVersion: null,
    values: { docKind: "ACCOUNT_TRANSFER", businessDate: "2026-12-07", fromAccountId: ID_ACC_A, toAccountId: ID_ACC_B, totalAmount: "100.00" },
  }), /不支持暂存草稿/);

  // Profit report drillUnitKey validation
  assert.equal(parseProfitReportQuery({ drillUnitKey: "WAREHOUSE" }).drillUnitKey, "WAREHOUSE");
  assert.equal(parseProfitReportQuery({ drillUnitKey: `HALL:${ID_HALL}` }).drillUnitKey, `HALL:${ID_HALL}`);
  assert.throws(() => parseProfitReportQuery({ drillUnitKey: "HALL:bad" }), /标识格式无效/);

  // Category command validation
  const catCmd = parseFinanceCategoryCommand({
    action: "CREATE",
    requestKey: "rk-cat-1",
    kind: "INCOME",
    code: "004",
    name: "贷款",
    includeInProfit: false,
  });
  assert.equal(catCmd.action, "CREATE");
  if (catCmd.action === "CREATE") assert.equal(catCmd.includeInProfit, false);
});

test("finance store: supports direct in-place edit on APPROVED documents without UNAPPROVE and rejects cross-family docKind change", async () => {
  const queries: string[] = [];
  const fakeDoc = {
    id: ID_DOC,
    number: "ZC-2026-12-0001",
    doc_kind: "EXPENSE",
    business_date: "2026-12-07",
    status: "APPROVED",
    total_amount: "100.00",
    version: 1,
  };

  const mockPool: PgPool = {
    async query() { return { rows: [] }; },
    async connect() {
      return {
        async query(sql: string) {
          queries.push(sql);
          if (sql.includes("FROM naijue_erp.user_account")) {
            return { rows: [{ account_id: ID_ACTOR, staff_id: ID_PARTY, login_enabled: true, staff_name: "陈春祥", role: "FINANCE", employment_status: "在职", hall_id: null, hall_enabled: null }] };
          }
          if (sql.includes("FROM naijue_erp.finance_operation")) return { rows: [] };
          if (sql.includes("FROM naijue_erp.supplier")) return { rows: [{ id: ID_PARTY }] };
          if (sql.includes("FROM naijue_erp.payment_account")) return { rows: [{ id: ID_ACC_A, payment_method_id: null }] };
          if (sql.includes("FROM naijue_erp.finance_document WHERE id =")) return { rows: [fakeDoc] };
          return { rows: [] };
        },
        release() {},
      };
    },
  } as unknown as PgPool;

  const store = new PostgresFinanceStore(mockPool);
  // Direct in-place edit on APPROVED EXPENSE -> switching to PAYMENT (same ZC family) succeeds without UNAPPROVE
  const res = await store.executeDocumentCommand(
    { accountId: ID_ACTOR, hallId: null },
    {
      action: "SAVE_AND_APPROVE",
      requestKey: "rk-direct-edit",
      id: ID_DOC,
      expectedVersion: 1,
      values: {
        docKind: "PAYMENT",
        businessDate: "2026-12-07",
        partyKind: "SUPPLIER",
        partyId: ID_PARTY,
        adjustDirection: null,
        scopeKind: null,
        hallId: null,
        fromAccountId: null,
        toAccountId: null,
        totalAmount: "200.00",
        discountAmount: "0.00",
        note: "直接改单",
        lines: [],
        settlements: [{ paymentAccountId: ID_ACC_A, paymentMethodId: null, amount: "200.00" }],
      },
    },
    "2026-12-07T10:00:00.000Z",
  );
  assert.equal(res.status, "APPROVED");
  assert.equal(res.version, 2);
  assert.equal(res.number, "ZC-2026-12-0001");
  assert.ok(queries.some(q => q.includes("INSERT INTO naijue_erp.finance_operation")), "Must audit-log direct edit");

  // Cross-family switch (EXPENSE ZC- -> RECEIPT SK-) must be rejected
  await assert.rejects(() => store.executeDocumentCommand(
    { accountId: ID_ACTOR, hallId: null },
    {
      action: "SAVE_AND_APPROVE",
      requestKey: "rk-cross-family",
      id: ID_DOC,
      expectedVersion: 1,
      values: {
        docKind: "RECEIPT",
        businessDate: "2026-12-07",
        partyKind: "SUPPLIER",
        partyId: ID_PARTY,
        adjustDirection: null,
        scopeKind: null,
        hallId: null,
        fromAccountId: null,
        toAccountId: null,
        totalAmount: "200.00",
        discountAmount: "0.00",
        note: null,
        lines: [],
        settlements: [{ paymentAccountId: ID_ACC_A, paymentMethodId: null, amount: "200.00" }],
      },
    },
    "2026-12-07T10:01:00.000Z",
  ), /不能跨单据大类修改单据类型/);
});

test("finance query reader: executes every snapshot query strictly sequentially on a single bounded connection", async () => {
  const createSequentialPool = (): PgPool => ({
    async query() { throw new Error("unexpected direct pool.query"); },
    async connect() {
      let inFlight = false;
      return {
        async query(sql: string) {
          if (inFlight) throw new Error(`Concurrent query rejected on single connection: ${sql.slice(0, 60)}`);
          inFlight = true;
          await new Promise(resolve => setTimeout(resolve, 1));
          try {
            if (sql.includes("FROM naijue_erp.user_account")) {
              return { rows: [{ account_id: ID_ACTOR, staff_id: ID_PARTY, login_enabled: true, staff_name: "陈春祥", role: "FINANCE", employment_status: "在职", hall_id: null, hall_enabled: null }] };
            }
            if (sql.includes("COUNT(*)::int AS total")) {
              return { rows: [{ total: 0, active_count: 0, draft_count: 0, total_amount: "0.00", settled_amount: "0.00", primary_amount: "0.00", secondary_amount: "0.00", total_discount: "0.00" }] };
            }
            if (sql.includes("AS expense_cnt")) {
              return { rows: [{ expense_cnt: 0, receipt_cnt: 0, transfer_cnt: 0, adjust_cnt: 0 }] };
            }
            if (sql.includes("WHERE d.id = $1::uuid")) {
              return { rows: [{ id: ID_DOC, number: "ZC-2026-12-0001", doc_kind: "EXPENSE", business_date: "2026-12-07", status: "APPROVED", origin_kind: "NATIVE", source_number: null, party_kind: null, party_id: null, party_name: null, adjust_direction: null, scope_kind: "HQ", hall_id: null, hall_name: null, from_account_id: null, from_account_name: null, to_account_id: null, to_account_name: null, total_amount: "100.00", discount_amount: "0.00", exclude_from_profit: false, note: null, creator_name: "陈春祥", created_at: "2026-12-07T00:00:00Z", updated_at: "2026-12-07T00:00:00Z", version: 1 }] };
            }
            if (sql.includes("FROM naijue_erp.payment_account WHERE id = $1::uuid")) {
              return { rows: [{ id: ID_ACC_A, name: "96110温岭银泰收银台" }] };
            }
            if (sql.includes("period_totals AS")) {
              // Collapsed daily sales net +70 from +100 sale and -30 refund, yet period_inflow=100, period_outflow=30
              return { rows: [{ opening_bal: "0.00", period_inflow: "100.00", period_outflow: "30.00", business_date: "2026-12-07", source_kind: "SALES_DAILY", document_id: null, number: "销货日合计", summary: "温岭 · 当日零售收银", delta: "70.00", sort_rank: 1, sales_count: 2 }] };
            }
            if (sql.includes("AS staff_payroll")) {
              return { rows: [{ staff_payroll: "501.00", rent_utility: "0.00", other_expense: "0.00", total_amount: "501.00" }] };
            }
            return { rows: [] };
          } finally {
            inFlight = false;
          }
        },
        release() {},
      };
    },
  } as unknown as PgPool);

  const reader = new PostgresFinanceQueryReader(createSequentialPool());
  const actor = { accountId: ID_ACTOR, hallId: null };
  const signal = new AbortController().signal;

  await reader.readReferences(actor, signal);
  await reader.listDocuments(actor, { docKind: "ALL", docKinds: ["EXPENSE", "PAYMENT"], status: "ALL", dateFrom: null, dateTo: null, partyKind: null, partyId: null, accountId: null, scopeKind: null, hallId: null, search: "", page: 1, pageSize: 20 }, signal);
  await reader.getDocumentDetail(actor, ID_DOC, signal);
  await reader.queryPartyReconciliation(actor, { partyKind: "ALL", search: "", dateFrom: null, dateTo: null, onlyNonZero: true }, signal);

  const ledger = await reader.queryFundAccountLedger(actor, { accountId: ID_ACC_A, dateFrom: "2026-12-01", dateTo: "2026-12-07", collapseDailySales: true }, signal);
  assert.equal(ledger.periodInflow, "100.00");
  assert.equal(ledger.periodOutflow, "30.00");
  assert.equal(ledger.closingBalance, "70.00");

  const profit = await reader.queryProfitReport(actor, { dateFrom: "2026-12-01", dateTo: "2026-12-07", search: "", drillUnitKey: "HQ" }, signal);
  assert.equal(profit.drilldown?.groupSummary.staffPayroll, "501.00");
});

test("finance query reader: party statement excludes bad-debt/returns/discounts from periodSettled and keeps mid-period OPENING chronological", async () => {
  const mockPool: PgPool = {
    async query() { throw new Error("unexpected direct pool.query"); },
    async connect() {
      return {
        async query(sql: string) {
          if (sql.includes("FROM naijue_erp.user_account")) {
            return { rows: [{ account_id: ID_ACTOR, staff_id: ID_PARTY, login_enabled: true, staff_name: "陈春祥", role: "FINANCE", employment_status: "在职", hall_id: null, hall_enabled: null }] };
          }
          if (sql.includes("FROM naijue_erp.customer WHERE id = $1::uuid")) {
            return { rows: [{ id: ID_PARTY, code: "C-001", name: "测试客户" }] };
          }
          if (sql.includes("FROM party_movements")) {
            return {
              rows: [
                // 07-10: sales unpaid +500
                { business_date: "2024-07-10", source_kind: "SALES", document_id: ID_DOC, number: "SA-1", summary: "销货挂账", scope_label: "大西洋银泰ST", doc_note: "客户挂账", amount: "500.00", discount_amount: "0.00", net_delta: "500.00", sort_rank: 2 },
                // 07-15: mid-period opening carry-over +100 (MUST NOT inflate 07-10 running balance)
                { business_date: "2024-07-15", source_kind: "OPENING", document_id: null, number: "期初结转", summary: "期初往来结余", amount: "100.00", discount_amount: "0.00", net_delta: "100.00", sort_rank: 0 },
                // 07-18: bad-debt write-off -100 (MUST NOT count as cash periodSettled)
                { business_date: "2024-07-18", source_kind: "PARTY_ADJUST", document_id: ID_DOC, number: "QZ-1", summary: "坏账核销", amount: "100.00", discount_amount: "0.00", net_delta: "-100.00", sort_rank: 3 },
                // 07-20: sales return -50 (MUST NOT count as cash periodSettled)
                { business_date: "2024-07-20", source_kind: "SALES", document_id: ID_DOC, number: "SA-RET", summary: "销售退货", amount: "50.00", discount_amount: "0.00", net_delta: "-50.00", sort_rank: 2 },
                // 07-25: cash receipt 300 + discount 20 (net_delta = -320, cash periodSettled = 300 only)
                { business_date: "2024-07-25", source_kind: "RECEIPT", document_id: ID_DOC, number: "SK-1", summary: "回款", amount: "300.00", discount_amount: "20.00", net_delta: "-320.00", sort_rank: 3 },
              ],
            };
          }
          return { rows: [] };
        },
        release() {},
      };
    },
  } as unknown as PgPool;

  const reader = new PostgresFinanceQueryReader(mockPool);
  const stmt = await reader.queryPartyStatement(
    { accountId: ID_ACTOR, hallId: null },
    { partyKind: "CUSTOMER", partyId: ID_PARTY, dateFrom: "2024-07-01", dateTo: "2024-07-31" },
    new AbortController().signal,
  );
  // Mid-period opening on 07-15 MUST NOT be pre-added to 07-01 opening balance
  assert.equal(stmt.openingNetReceivable, "0.00");
  assert.equal(stmt.entries[0]?.businessDate, "2024-07-10");
  assert.equal(stmt.entries[0]?.scopeLabel, "大西洋银泰ST");
  assert.equal(stmt.entries[0]?.note, "客户挂账");
  assert.equal(stmt.entries[0]?.runningNetReceivable, "500.00");
  assert.equal(stmt.entries[1]?.sourceKind, "OPENING");
  assert.equal(stmt.entries[1]?.runningNetReceivable, "600.00");
  // Cash settled MUST exclude bad-debt (-100), return (-50), and discount (20) -> strictly 300.00
  assert.equal(stmt.periodIncreaseDebt, "500.00");
  assert.equal(stmt.periodSettled, "300.00");
  assert.equal(stmt.closingNetReceivable, "130.00");
});

test("finance query reader: supplier statement counts EXPENSE and PURCHASE cash paid in periodSettled and gross debt in periodIncreaseDebt", async () => {
  const mockPool: PgPool = {
    async query() { return { rows: [] }; },
    async connect() {
      return {
        async query(sql: string) {
          if (sql.includes("FROM naijue_erp.user_account")) {
            return { rows: [{ account_id: ID_ACTOR, staff_id: ID_PARTY, login_enabled: true, staff_name: "陈春祥", role: "FINANCE", employment_status: "在职", hall_id: null, hall_enabled: null }] };
          }
          if (sql.includes("FROM naijue_erp.supplier WHERE id")) {
            return { rows: [{ id: ID_PARTY, code: "S-001", name: "测试供应商" }] };
          }
          if (sql.includes("FROM party_movements")) {
            return {
              rows: [
                // Partially paid expense: total 100, cash paid 40, unpaid 60
                { business_date: "2026-12-01", source_kind: "EXPENSE", document_id: ID_DOC, number: "ZC-1", summary: "运费", amount: "100.00", discount_amount: "0.00", settled_amount: "40.00", net_delta: "-60.00", sort_rank: 3 },
                // Partially paid purchase bridge: payable 200, cash paid 50, unpaid 150
                { business_date: "2026-12-02", source_kind: "PURCHASE", document_id: ID_DOC, number: "PO-1", summary: "采购进货", amount: "200.00", discount_amount: "0.00", settled_amount: "50.00", net_delta: "-150.00", sort_rank: 1 },
                // Fully cash-settled purchase: payable 100, cash paid 100, net_delta 0
                { business_date: "2026-12-03", source_kind: "PURCHASE", document_id: ID_DOC, number: "PO-2", summary: "采购进货", amount: "100.00", discount_amount: "0.00", settled_amount: "100.00", net_delta: "0.00", sort_rank: 1 },
              ],
            };
          }
          return { rows: [] };
        },
        release() {},
      };
    },
  } as unknown as PgPool;

  const reader = new PostgresFinanceQueryReader(mockPool);
  const stmt = await reader.queryPartyStatement(
    { accountId: ID_ACTOR, hallId: null },
    { partyKind: "SUPPLIER", partyId: ID_PARTY, dateFrom: "2026-12-01", dateTo: "2026-12-31" },
    new AbortController().signal,
  );
  assert.equal(stmt.periodIncreaseDebt, "400.00");
  assert.equal(stmt.periodSettled, "190.00");
  assert.equal(stmt.closingNetReceivable, "-210.00");
  assert.equal(stmt.periodDueTotal, "400.00");
  assert.equal(stmt.periodPaidTotal, "190.00");
  assert.equal(stmt.totalEntries, 3);

  // hideCashSettled skips zero-delta cash-settled PO-2 while preserving closing balance and due-paid identity
  const filtered = await reader.queryPartyStatement(
    { accountId: ID_ACTOR, hallId: null },
    { partyKind: "SUPPLIER", partyId: ID_PARTY, dateFrom: "2026-12-01", dateTo: "2026-12-31", hideCashSettled: true, page: 1, pageSize: 50 },
    new AbortController().signal,
  );
  assert.equal(filtered.totalEntries, 2);
  assert.equal(filtered.entries.length, 2);
  assert.equal(filtered.periodDueTotal, "300.00");
  assert.equal(filtered.periodPaidTotal, "90.00");
  assert.equal(filtered.closingNetReceivable, "-210.00");

  // Out-of-bounds page (e.g. after deleting the last entry on page 2) clamps back to last non-empty page
  const clamped = await reader.queryPartyStatement(
    { accountId: ID_ACTOR, hallId: null },
    { partyKind: "SUPPLIER", partyId: ID_PARTY, dateFrom: "2026-12-01", dateTo: "2026-12-31", hideCashSettled: true, page: 3, pageSize: 50 },
    new AbortController().signal,
  );
  assert.equal(clamped.page, 1);
  assert.equal(clamped.entries.length, 2);
});

test("finance query reader: fund account ledger clamps out-of-range page and orders deterministically by tie_key", async () => {
  let capturedSql = "";
  const mockPool: PgPool = {
    async query() { return { rows: [] }; },
    async connect() {
      return {
        async query(sql: string) {
          if (sql.includes("FROM naijue_erp.user_account")) {
            return { rows: [{ account_id: ID_ACTOR, staff_id: ID_PARTY, login_enabled: true, staff_name: "陈春祥", role: "FINANCE", employment_status: "在职", hall_id: null, hall_enabled: null }] };
          }
          if (sql.includes("FROM naijue_erp.payment_account WHERE id")) {
            return { rows: [{ id: ID_PARTY, name: "30101工行奈爵对公6385" }] };
          }
          if (sql.includes("FROM collapsed")) {
            capturedSql = sql;
            return {
              rows: [
                { opening_bal: "100.00", period_inflow: "100.00", period_outflow: "30.00", business_date: "2026-12-01", source_kind: "SALES_DAILY", document_id: null, number: "销货日合计", summary: "大西洋银泰 · 当日零售收银", scope_label: "大西洋银泰", doc_note: "当日零售收银", delta: "70.00", inflow: "100.00", outflow: "30.00", sort_rank: 1, sales_count: 3 },
              ],
            };
          }
          return { rows: [] };
        },
        release() {},
      };
    },
  } as unknown as PgPool;

  const reader = new PostgresFinanceQueryReader(mockPool);
  const ledger = await reader.queryFundAccountLedger(
    { accountId: ID_ACTOR, hallId: null },
    { accountId: ID_PARTY, dateFrom: "2026-12-01", dateTo: "2026-12-31", collapseDailySales: true, page: 2, pageSize: 50 },
    new AbortController().signal,
  );
  assert.equal(ledger.page, 1);
  assert.equal(ledger.totalPages, 1);
  assert.equal(ledger.totalEntries, 1);
  assert.equal(ledger.entries.length, 1);
  assert.equal(ledger.entries[0]?.inflow, "100.00");
  assert.equal(ledger.entries[0]?.outflow, "30.00");
  assert.equal(ledger.entries[0]?.scopeLabel, "大西洋银泰");
  assert.equal(ledger.entries[0]?.note, "当日零售收银");
  assert.equal(ledger.entries[0]?.runningBalance, "170.00");
  assert.ok(capturedSql.includes("ORDER BY business_date ASC, sort_rank ASC, number ASC, tie_key ASC"), "fund ledger query must include tie_key in ORDER BY");
  assert.ok(capturedSql.includes("SUM(GREATEST(delta, 0))::numeric AS inflow"), "SALES_DAILY must preserve gross inflow separately from outflow");
  assert.equal(capturedSql.includes("ph.note"), false, "pure FINANCE fund ledger query must never read purchase_header.note");
});

test("finance fund ledger pagination keeps each natural day intact so daily subtotals never split across pages", async () => {
  const rows = [
    ...Array.from({ length: 40 }, (_, i) => ({
      opening_bal: "0.00", period_inflow: "650.00", period_outflow: "0.00",
      business_date: "2026-12-01", source_kind: "RECEIPT", document_id: null,
      number: `SK-01-${String(i + 1).padStart(3, "0")}`, summary: "收款", scope_label: "客户A", doc_note: null,
      delta: "10.00", inflow: "10.00", outflow: "0.00", sort_rank: 2, sales_count: 1,
    })),
    ...Array.from({ length: 20 }, (_, i) => ({
      opening_bal: "0.00", period_inflow: "650.00", period_outflow: "0.00",
      business_date: "2026-12-02", source_kind: "RECEIPT", document_id: null,
      number: `SK-02-${String(i + 1).padStart(3, "0")}`, summary: "收款", scope_label: "客户A", doc_note: null,
      delta: "10.00", inflow: "10.00", outflow: "0.00", sort_rank: 2, sales_count: 1,
    })),
    ...Array.from({ length: 5 }, (_, i) => ({
      opening_bal: "0.00", period_inflow: "650.00", period_outflow: "0.00",
      business_date: "2026-12-03", source_kind: "RECEIPT", document_id: null,
      number: `SK-03-${String(i + 1).padStart(3, "0")}`, summary: "收款", scope_label: "客户A", doc_note: null,
      delta: "10.00", inflow: "10.00", outflow: "0.00", sort_rank: 2, sales_count: 1,
    })),
  ];
  const mockPool: PgPool = {
    async query() { return { rows: [] }; },
    async connect() {
      return {
        async query(sql: string) {
          if (sql.includes("FROM naijue_erp.user_account")) {
            return { rows: [{ account_id: ID_ACTOR, staff_id: ID_PARTY, login_enabled: true, staff_name: "财务", role: "FINANCE", roles: ["FINANCE"], employment_status: "在职", hall_id: null, hall_enabled: null }] };
          }
          if (sql.includes("FROM naijue_erp.payment_account WHERE id")) return { rows: [{ id: ID_ACC_A, name: "20501兴业银行" }] };
          if (sql.includes("FROM collapsed")) return { rows };
          return { rows: [] };
        },
        release() {},
      };
    },
  } as unknown as PgPool;

  const reader = new PostgresFinanceQueryReader(mockPool);
  const p1 = await reader.queryFundAccountLedger({ accountId: ID_ACTOR, hallId: null }, { accountId: ID_ACC_A, dateFrom: null, dateTo: null, collapseDailySales: false, page: 1, pageSize: 50 }, new AbortController().signal);
  assert.equal(p1.totalEntries, 65);
  assert.equal(p1.totalPages, 2);
  assert.equal(p1.page, 1);
  assert.equal(p1.entries.length, 40);
  assert.ok(p1.entries.every(e => e.businessDate === "2026-12-01"), "page 1 must stop before 2026-12-02 rather than splitting it");

  const p2 = await reader.queryFundAccountLedger({ accountId: ID_ACTOR, hallId: null }, { accountId: ID_ACC_A, dateFrom: null, dateTo: null, collapseDailySales: false, page: 2, pageSize: 50 }, new AbortController().signal);
  assert.equal(p2.totalPages, 2);
  assert.equal(p2.page, 2);
  assert.equal(p2.entries.length, 25);
  assert.equal(p2.entries[0]?.businessDate, "2026-12-02");
  assert.equal(p2.entries[24]?.businessDate, "2026-12-03");

  const full = await reader.queryFundAccountLedger({ accountId: ID_ACTOR, hallId: null }, { accountId: ID_ACC_A, dateFrom: null, dateTo: null, collapseDailySales: false, page: 1, pageSize: 0 }, new AbortController().signal);
  assert.equal(full.totalPages, 1);
  assert.equal(full.entries.length, 65);
});

test("finance security: pure FINANCE cannot read purchase_header.note in party statement or fund ledger, while ADMIN/WAREHOUSE can", async () => {
  const runForRole = async (role: string, roles?: readonly string[]) => {
    const sqls: string[] = [];
    const mockPool: PgPool = {
      async query() { return { rows: [] }; },
      async connect() {
        return {
          async query(sql: string) {
            sqls.push(sql);
            if (sql.includes("FROM naijue_erp.user_account")) {
              return { rows: [{ account_id: ID_ACTOR, staff_id: ID_PARTY, login_enabled: true, staff_name: "测试", role, roles: roles ?? [role], employment_status: "在职", hall_id: null, hall_enabled: null }] };
            }
            if (sql.includes("FROM naijue_erp.supplier WHERE id")) return { rows: [{ id: ID_PARTY, code: "S-1", name: "测试供应商" }] };
            if (sql.includes("FROM naijue_erp.payment_account WHERE id")) return { rows: [{ id: ID_ACC_A, name: "30101工行" }] };
            return { rows: [] };
          },
          release() {},
        };
      },
    } as unknown as PgPool;
    const reader = new PostgresFinanceQueryReader(mockPool);
    await reader.queryPartyStatement({ accountId: ID_ACTOR, hallId: null }, { partyKind: "SUPPLIER", partyId: ID_PARTY, dateFrom: null, dateTo: null }, new AbortController().signal);
    await reader.queryFundAccountLedger({ accountId: ID_ACTOR, hallId: null }, { accountId: ID_ACC_A, dateFrom: null, dateTo: null, collapseDailySales: true }, new AbortController().signal);
    return {
      stmtSql: sqls.find(s => s.includes("FROM party_movements")) ?? "",
      ledgerSql: sqls.find(s => s.includes("FROM collapsed")) ?? "",
    };
  };

  const fin = await runForRole("FINANCE", ["FINANCE"]);
  assert.equal(fin.stmtSql.includes("ph.note") || fin.stmtSql.includes("ph.bridge_note") || fin.stmtSql.includes("b.note"), false, "FINANCE party statement must never select purchase_header.note or bridge purchase note");
  assert.equal(fin.ledgerSql.includes("ph.note") || fin.ledgerSql.includes("b.note"), false, "FINANCE fund ledger must never select purchase_header.note or bridge purchase note");

  const finSales = await runForRole("FINANCE", ["FINANCE", "SALESPERSON"]);
  assert.equal(finSales.stmtSql.includes("ph.note") || finSales.stmtSql.includes("ph.bridge_note") || finSales.stmtSql.includes("b.note"), false, "FINANCE+SALESPERSON party statement must never select purchase notes");
  assert.equal(finSales.ledgerSql.includes("ph.note") || finSales.ledgerSql.includes("b.note"), false, "FINANCE+SALESPERSON fund ledger must never select purchase notes");

  const admin = await runForRole("ADMIN", ["ADMIN"]);
  assert.equal(admin.stmtSql.includes("ph.note") && admin.stmtSql.includes("b.note") && admin.stmtSql.includes("CASE WHEN ph.rn = 1 THEN NULLIF(BTRIM(ph.bridge_note), '') ELSE NULL END"), true, "ADMIN party statement may read purchase notes with rn=1 bridge fallback");
  assert.equal(admin.ledgerSql.includes("ph.note") && admin.ledgerSql.includes("b.note"), true, "ADMIN fund ledger may read purchase notes");

  const finWh = await runForRole("FINANCE", ["FINANCE", "WAREHOUSE"]);
  assert.equal(finWh.stmtSql.includes("ph.note") && finWh.stmtSql.includes("b.note"), true, "FINANCE+WAREHOUSE party statement may read purchase notes");
  assert.equal(finWh.ledgerSql.includes("ph.note") && finWh.ledgerSql.includes("b.note"), true, "FINANCE+WAREHOUSE fund ledger may read purchase notes");

  const financeQueryFiles = [
    "adapters/postgres/src/finance-query-reader.ts",
    "adapters/postgres/src/finance-query-shared.ts",
    "adapters/postgres/src/finance-document-query-reader.ts",
    "adapters/postgres/src/finance-party-report-reader.ts",
    "adapters/postgres/src/finance-fund-report-reader.ts",
    "adapters/postgres/src/finance-profit-report-reader.ts",
  ];
  const rootDir = path.resolve(import.meta.dirname, "..");
  const readerSrc = financeQueryFiles.map(rel => fs.readFileSync(path.join(rootDir, rel), "utf8")).join("\n");
  assert.ok(
    readerSrc.includes("d.adjust_direction IN ('RECEIVABLE_UP', 'PAYABLE_DOWN')") && readerSrc.includes("d.adjust_direction IN ('PAYABLE_UP', 'RECEIVABLE_DOWN')") && !readerSrc.includes("应收增加") && !readerSrc.includes("应付增加"),
    "PARTY_ADJUST filter, summary, and statement fallback must classify + (RECEIVABLE_UP/PAYABLE_DOWN) as 应收 and - (PAYABLE_UP/RECEIVABLE_DOWN) as 应付",
  );
});

test("finance accounting guard: sales_header.net_due stays natively signed without -ABS(net_due) coercion", () => {
  const root = path.resolve(import.meta.dirname, "..");
  for (const rel of [
    "adapters/postgres/src/finance-query-reader.ts",
    "adapters/postgres/src/finance-query-shared.ts",
    "adapters/postgres/src/finance-document-query-reader.ts",
    "adapters/postgres/src/finance-party-report-reader.ts",
    "adapters/postgres/src/finance-fund-report-reader.ts",
    "adapters/postgres/src/finance-profit-report-reader.ts",
    "scripts/ops/import-tplus-finance.py",
  ]) {
    const src = fs.readFileSync(path.join(root, rel), "utf8");
    assert.equal(
      /-ABS\(\s*h\.net_due\s*\)/i.test(src),
      false,
      `${rel} must use natively signed h.net_due directly (positive-net legacy RETURN exchanges must not be sign-flipped)`,
    );
  }
});

test("finance query reader: profit report excludes non-operating expenses and returns netMarginPct & missingCostLines", async () => {
  const executedSqls: string[] = [];
  const mockPool: PgPool = {
    async query() { throw new Error("unexpected direct pool.query"); },
    async connect() {
      return {
        async query(sql: string) {
          executedSqls.push(sql);
          if (sql.includes("FROM naijue_erp.user_account")) {
            return { rows: [{ account_id: ID_ACTOR, staff_id: ID_PARTY, login_enabled: true, staff_name: "陈春祥", role: "FINANCE", employment_status: "在职", hall_id: null, hall_enabled: null }] };
          }
          if (sql.includes("FROM naijue_erp.hall")) {
            return {
              rows: [
                { id: ID_HALL, name: "大西洋银泰ST", enabled: true },
                { id: "00000000-0000-4000-8000-000000000099", name: "退换抵消店", enabled: true },
              ],
            };
          }
          if (sql.includes("FROM naijue_erp.sales_header h")) {
            return {
              rows: [
                { hall_id: ID_HALL, net_sales: "1000.00", sales_count: 5 },
                { hall_id: "00000000-0000-4000-8000-000000000099", net_sales: "0.00", sales_count: 2 },
              ],
            };
          }
          if (sql.includes("FROM naijue_erp.sales_line sl")) {
            return {
              rows: [
                { hall_id: ID_HALL, ref_cost: "400.00", total_lines: 10, priced_lines: 8, missing_lines: 2 },
                { hall_id: "00000000-0000-4000-8000-000000000099", ref_cost: "0.00", total_lines: 2, priced_lines: 0, missing_lines: 2 },
              ],
            };
          }
          if (sql.includes("AS expense_total")) {
            return {
              rows: [
                { scope_kind: "HALL", hall_id: ID_HALL, expense_total: "250.00", expense_lines: 2, total_expense_lines: 3 },
                { scope_kind: "HALL", hall_id: "00000000-0000-4000-8000-000000000099", expense_total: "0.00", expense_lines: 2, total_expense_lines: 2 },
              ],
            };
          }
          if (sql.includes("AS other_income_total")) {
            return { rows: [{ other_income_total: "50.00" }] };
          }
          return { rows: [] };
        },
        release() {},
      };
    },
  } as unknown as PgPool;

  const reader = new PostgresFinanceQueryReader(mockPool);
  const report = await reader.queryProfitReport(
    { accountId: ID_ACTOR, hallId: null },
    { dateFrom: "2026-11-01", dateTo: "2026-11-30", search: "", drillUnitKey: `HALL:${ID_HALL}` },
    new AbortController().signal,
  );

  assert.equal(report.rows.length, 2);
  assert.equal(report.rows[0]!.unitName, "大西洋银泰ST");
  assert.equal(report.rows[0]!.netContribution, "350.00");
  assert.equal(report.rows[0]!.netMarginPct, "35.0%");
  assert.equal(report.rows[0]!.missingCostLines, 2);
  assert.equal(report.rows[0]!.expenseLines, 2);
  assert.equal(report.rows[0]!.totalExpenseLines, 3);
  assert.equal(report.rows[0]!.salesCount, 5);
  assert.equal(report.rows[1]!.salesCount, 2);
  assert.equal(report.rows[1]!.unitName, "退换抵消店");
  assert.equal(report.rows[1]!.missingCostLines, 2);
  assert.equal(report.rows[1]!.expenseLines, 2);
  assert.equal(report.summary.netProfit, "400.00");
  assert.equal(report.summary.netMarginPct, "40.0%");

  const expenseSqls = executedSqls.filter(s => s.includes("doc_kind = 'EXPENSE'"));
  assert.ok(expenseSqls.length >= 3, "expected main expense query and drilldown queries");
  for (const s of expenseSqls) {
    assert.ok(
      s.includes("exclude_from_profit = false") && s.includes("include_in_profit = true"),
      `profit EXPENSE query must exclude non-operating items:\n${s}`,
    );
  }
});

test("PostgresFinanceStore: recovers automatically when finance_document_number_seq collides with imported historical numbers", async () => {
  const executedSqls: string[] = [];
  let seq = 0;
  let insertAttempts = 0;

  const mockPool: PgPool = {
    async query() { return { rows: [] }; },
    async connect() {
      return {
        async query(sql: string) {
          executedSqls.push(sql);
          if (sql.includes("FROM naijue_erp.user_account")) {
            return { rows: [{ account_id: ID_ACTOR, staff_id: ID_PARTY, login_enabled: true, staff_name: "王桂芝", role: "FINANCE", employment_status: "在职", hall_id: null, hall_enabled: null }] };
          }
          if (sql.includes("FROM naijue_erp.finance_operation")) return { rows: [] };
          if (sql.includes("FROM naijue_erp.payment_account")) {
            return { rows: [{ id: ID_ACC_A, enabled: true }, { id: ID_ACC_B, enabled: true }] };
          }
          if (sql.includes("FROM generate_series(1, $1::int)")) {
            seq += 241;
            return { rows: [] };
          }
          if (sql.includes("AS max_tail")) {
            return { rows: [{ max_tail: "242" }] };
          }
          if (sql.includes("nextval('naijue_erp.finance_document_number_seq')")) {
            seq += 1;
            return { rows: [{ seq: String(seq) }] };
          }
          if (sql.includes("INSERT INTO naijue_erp.finance_document (")) {
            insertAttempts += 1;
            if (insertAttempts === 1) {
              const dupErr = Object.assign(new Error('duplicate key value violates unique constraint "finance_document_number_key"'), {
                code: "23505",
                constraint: "finance_document_number_key",
              });
              throw dupErr;
            }
            return { rows: [] };
          }
          return { rows: [] };
        },
        release() {},
      };
    },
  } as unknown as PgPool;

  const store = new PostgresFinanceStore(mockPool);
  const res = await store.executeDocumentCommand(
    { accountId: ID_ACTOR, hallId: null },
    {
      action: "SAVE_AND_APPROVE",
      requestKey: "rk-transfer-seq-recovery",
      id: null,
      expectedVersion: null,
      values: {
        docKind: "ACCOUNT_TRANSFER",
        businessDate: "2026-12-09",
        partyKind: null,
        partyId: null,
        adjustDirection: null,
        scopeKind: null,
        hallId: null,
        fromAccountId: ID_ACC_A,
        toAccountId: ID_ACC_B,
        totalAmount: "2464.11",
        discountAmount: "0.00",
        note: null,
        lines: [],
        settlements: [],
      },
    },
    "2026-12-09T05:49:25.000Z",
  );

  assert.equal(insertAttempts, 2, "Must retry insert after advancing sequence past historical collision");
  assert.equal(res.number, "ZZ-2026-12-0243", "Recovered transfer must use sequence number after max historical tail");
  assert.ok(executedSqls.some(s => s.includes("ROLLBACK TO SAVEPOINT finance_doc_insert_num")), "Must rollback savepoint before advancing sequence");
  assert.ok(!executedSqls.some(s => s.includes("naijue:finance:doc-number-seq")), "Normal allocation must remain lock-free via atomic nextval");
  assert.ok(executedSqls.some(s => s.includes("FROM generate_series(1, $1::int)")), "Must advance finance_document_number_seq monotonically via nextval");
  assert.ok(!executedSqls.some(s => s.includes("setval(")), "Must never call setval in runtime recovery so concurrent nextval callers cannot be rewound");
});

test("finance v6 rules: WAREHOUSE expenses fold into 总部公共 without losing hall/HQ sales, missing-cost drilldown stays price-free, and 隐藏已结清 filters settled parties", async () => {
  assert.equal(parseFinanceDocumentListQuery({ adjustSign: "PAYABLE" }).adjustSign, "PAYABLE");
  assert.equal(parseFinanceDocumentListQuery({ adjustSign: "RECEIVABLE" }).adjustSign, "RECEIVABLE");
  assert.equal(parseProfitReportQuery({ drillUnitKey: `MISSING_COST:HALL:${ID_HALL}` }).drillUnitKey, `MISSING_COST:HALL:${ID_HALL}`);
  assert.equal(parseProfitReportQuery({ drillUnitKey: "MISSING_COST:HQ" }).drillUnitKey, "MISSING_COST:HQ");

  const capturedSqls: string[] = [];
  const mockPool: PgPool = {
    async query() { throw new Error("unexpected direct pool.query"); },
    async connect() {
      return {
        async query(sql: string) {
          capturedSqls.push(sql);
          if (sql.includes("FROM naijue_erp.user_account")) {
            return { rows: [{ account_id: ID_ACTOR, staff_id: ID_PARTY, login_enabled: true, staff_name: "陈春祥", role: "FINANCE", employment_status: "在职", hall_id: null, hall_enabled: null }] };
          }
          if (sql.includes("FROM naijue_erp.hall")) {
            return { rows: [{ id: ID_HALL, name: "杭州多立方", enabled: true }] };
          }
          if (sql.includes("FROM all_parties ap")) {
            return {
              rows: [
                { party_kind: "SUPPLIER", party_id: ID_PARTY, code: "S-1", name: "未结清供应商", opening_net: "-100.00", period_net: "-50.00", period_tx_count: 1, closing_net: "-150.00", last_date: "2026-12-09" },
                { party_kind: "CUSTOMER", party_id: ID_ACC_A, code: "C-1", name: "已结清客户", opening_net: "100.00", period_net: "-100.00", period_tx_count: 1, closing_net: "0.00", last_date: "2026-12-09" },
              ],
            };
          }
          if (sql.includes("FROM naijue_erp.sales_header h")) {
            return { rows: [{ hall_id: ID_HALL, net_sales: "1200.00", sales_count: 3 }] };
          }
          if (sql.includes("FROM naijue_erp.sales_line sl") && sql.includes("AS missing_lines")) {
            return { rows: [{ hall_id: ID_HALL, ref_cost: "500.00", total_lines: 4, priced_lines: 3, missing_lines: 1 }] };
          }
          if (sql.includes("AS expense_total")) {
            return {
              rows: [
                { scope_kind: "WAREHOUSE", hall_id: null, expense_total: "300.00", expense_lines: 2, total_expense_lines: 2 },
                { scope_kind: "HQ", hall_id: null, expense_total: "150.00", expense_lines: 1, total_expense_lines: 1 },
              ],
            };
          }
          if (sql.includes("AS other_income_total")) {
            return { rows: [{ other_income_total: "20.00" }] };
          }
          if (sql.includes("AS deal_price")) {
            return {
              rows: [{
                sales_id: ID_DOC, number: "SA-2026-12-0009", business_date: "2026-12-09",
                product_id: ID_CAT, product_code: "NJ26W-01", product_name: "羊毛大衣",
                color_name: "黑", size_name: "L", quantity: 1, deal_price: "899.00",
              }],
            };
          }
          if (sql.includes("AS staff_payroll") && sql.includes("d.scope_kind = 'WAREHOUSE'")) {
            return { rows: [{ staff_payroll: "0.00", rent_utility: "0.00", other_expense: "300.00", total_amount: "300.00" }] };
          }
          if (sql.includes("AS staff_payroll") && sql.includes("d.scope_kind IN ('HQ', 'WAREHOUSE')")) {
            return { rows: [{ staff_payroll: "0.00", rent_utility: "0.00", other_expense: "450.00", total_amount: "450.00" }] };
          }
          if (sql.includes("doc_kind = 'PARTY_ADJUST' AND status = 'APPROVED'")) {
            return { rows: [{ cnt: 5 }] };
          }
          return { rows: [] };
        },
        release() {},
      };
    },
  } as unknown as PgPool;

  const reader = new PostgresFinanceQueryReader(mockPool);
  const profit = await reader.queryProfitReport(
    { accountId: ID_ACTOR, hallId: null },
    { dateFrom: "2026-12-01", dateTo: "2026-12-09", search: "", drillUnitKey: `MISSING_COST:HALL:${ID_HALL}` },
    new AbortController().signal,
  );
  // 杭州多立方 sales preserved (1200 - 500 = 700), WAREHOUSE (300) + HQ (150) folded into 总部公共 (450)
  assert.equal(profit.rows.length, 2);
  assert.equal(profit.rows[0]!.unitName, "杭州多立方");
  assert.equal(profit.rows[0]!.netSales, "1200.00");
  assert.equal(profit.rows[0]!.grossProfit, "700.00");
  assert.equal(profit.rows[1]!.unitKey, "HQ");
  assert.equal(profit.rows[1]!.unitName, "总部公共");
  assert.equal(profit.rows[1]!.operatingExpense, "450.00");
  assert.equal(profit.summary.netProfit, "270.00");
  assert.equal(profit.missingCostDrilldown?.items.length, 1);
  assert.equal(profit.missingCostDrilldown?.items[0]!.number, "SA-2026-12-0009");
  assert.equal("purchasePrice" in (profit.missingCostDrilldown?.items[0] ?? {}), false);

  const whDrill = await reader.queryProfitReport(
    { accountId: ID_ACTOR, hallId: null },
    { dateFrom: "2026-12-01", dateTo: "2026-12-09", search: "", drillUnitKey: "WAREHOUSE" },
    new AbortController().signal,
  );
  assert.equal(whDrill.drilldown?.unitKey, "WAREHOUSE");
  assert.equal(whDrill.drilldown?.totalAmount, "300.00");
  const hqDrill = await reader.queryProfitReport(
    { accountId: ID_ACTOR, hallId: null },
    { dateFrom: "2026-12-01", dateTo: "2026-12-09", search: "", drillUnitKey: "HQ" },
    new AbortController().signal,
  );
  assert.equal(hqDrill.drilldown?.unitKey, "HQ");
  assert.equal(hqDrill.drilldown?.totalAmount, "450.00");

  const recon = await reader.queryPartyReconciliation(
    { accountId: ID_ACTOR, hallId: null },
    { partyKind: "ALL", search: "", dateFrom: null, dateTo: null, onlyNonZero: true },
    new AbortController().signal,
  );
  assert.equal(recon.summary.totalPartyCount, 2);
  assert.equal(recon.summary.activePartyCount, 1);
  assert.equal(recon.rows.length, 1);
  assert.equal(recon.rows[0]!.closingNetReceivable, "-150.00");
});

test("finance query reader: paymentMethodId filter, settlement totals and detail use stored settlement method snapshot", async () => {
  const executedSql: string[] = [];
  const mockPool: PgPool = {
    async query() { throw new Error("unexpected direct pool.query"); },
    async connect() {
      return {
        async query(sql: string) {
          executedSql.push(sql);
          if (sql.includes("FROM naijue_erp.user_account")) {
            return { rows: [{ account_id: ID_ACTOR, staff_id: ID_PARTY, login_enabled: true, staff_name: "陈春祥", role: "FINANCE", employment_status: "在职", hall_id: null, hall_enabled: null }] };
          }
          if (sql.includes("AS snapshot_digest")) {
            return { rows: [{ total: 0, active_count: 0, draft_count: 0, total_amount: "0", settled_amount: "0", primary_amount: "0", secondary_amount: "0", total_discount: "0", snapshot_digest: "d" }] };
          }
          if (sql.includes("AS expense_cnt")) {
            return { rows: [{ expense_cnt: 0, receipt_cnt: 0, transfer_cnt: 0, adjust_cnt: 0 }] };
          }
          if (sql.includes("FROM naijue_erp.finance_document d") && sql.includes("WHERE d.id = $1::uuid")) {
            return { rows: [{ id: ID_DOC, number: "SK-1", doc_kind: "RECEIPT", business_date: "2026-12-09", status: "APPROVED", origin_kind: "NATIVE", source_number: null, party_kind: null, party_id: null, party_name: null, adjust_direction: null, scope_kind: "HQ", hall_id: null, hall_name: null, from_account_id: null, from_account_name: null, to_account_id: null, to_account_name: null, total_amount: "100.00", discount_amount: "0.00", note: null, creator_name: "陈春祥", version: 1 }] };
          }
          return { rows: [] };
        },
        release() {},
      };
    },
  } as unknown as PgPool;

  const reader = new PostgresFinanceQueryReader(mockPool);
  const actor = { accountId: ID_ACTOR, hallId: null };
  const signal = new AbortController().signal;
  await reader.listDocuments(actor, { docKind: "ALL", docKinds: ["RECEIPT"], status: "ALL", dateFrom: null, dateTo: null, partyKind: null, partyId: null, accountId: null, paymentMethodId: ID_ACC_A, scopeKind: null, hallId: null, search: "", page: 1, pageSize: 20 }, signal);
  await reader.getDocumentDetail(actor, ID_DOC, signal);

  const summarySql = executedSql.find(s => s.includes("AS snapshot_digest"))!;
  const itemsSql = executedSql.find(s => s.includes("AS account_summary"))!;
  const detailSettlementsSql = executedSql.find(s => s.includes("FROM naijue_erp.finance_document_settlement s"))!;
  assert.match(summarySql, /COALESCE\(d\.from_payment_method_id, fa\.payment_method_id\)/);
  assert.match(summarySql, /COALESCE\(d\.to_payment_method_id, ta\.payment_method_id\)/);
  assert.match(summarySql, /COALESCE\(fs\.payment_method_id, pa_f\.payment_method_id\)/);
  assert.doesNotMatch(summarySql, /AND pa_f\.payment_method_id =/);
  assert.match(itemsSql, /COALESCE\(fs\.payment_method_id, pa\.payment_method_id\)/);
  assert.doesNotMatch(itemsSql, /AND pa\.payment_method_id =/);
  assert.match(detailSettlementsSql, /COALESCE\(s\.payment_method_id, pa\.payment_method_id\)/);
});

test("finance store: editing document after account payment method rebind preserves retained settlement snapshot", async () => {
  const OLD_METHOD = "00000000-0000-4000-8000-000000000071";
  const NEW_METHOD = "00000000-0000-4000-8000-000000000072";
  const insertedSettlements: unknown[][] = [];
  const mockPool: PgPool = {
    async query() { throw new Error("unexpected direct pool.query"); },
    async connect() {
      return {
        async query(sql: string, params?: unknown[]) {
          if (sql.includes("FROM naijue_erp.user_account")) {
            return { rows: [{ account_id: ID_ACTOR, staff_id: ID_PARTY, login_enabled: true, staff_name: "陈春祥", role: "FINANCE", employment_status: "在职", hall_id: null, hall_enabled: null }] };
          }
          if (sql.includes("FROM naijue_erp.operation_receipt")) return { rows: [] };
          if (sql.includes("SELECT status, doc_kind, party_kind, party_id, source_number FROM naijue_erp.finance_document")) {
            return { rows: [{ status: "DRAFT", doc_kind: "RECEIPT", party_kind: "CUSTOMER", party_id: ID_PARTY, source_number: null }] };
          }
          if (sql.includes("SELECT * FROM naijue_erp.finance_document WHERE id = $1::uuid FOR UPDATE")) {
            return { rows: [{ id: ID_DOC, number: "SK-20261209-001", doc_kind: "RECEIPT", business_date: "2026-12-09", status: "DRAFT", party_kind: "CUSTOMER", party_id: ID_PARTY, adjust_direction: null, scope_kind: null, hall_id: null, from_account_id: null, to_account_id: null, total_amount: "100.00", discount_amount: "0.00", exclude_from_profit: false, note: "旧备注", origin_kind: "NATIVE", source_number: null, version: 1 }] };
          }
          if (sql.includes("FROM naijue_erp.finance_document_line WHERE document_id")) return { rows: [] };
          if (sql.includes("FROM naijue_erp.finance_document_settlement WHERE document_id")) {
            return { rows: [{ line_no: 1, payment_account_id: ID_ACC_A, payment_method_id: OLD_METHOD, amount: "100.00" }] };
          }
          if (sql.includes("FROM naijue_erp.customer WHERE id")) return { rows: [{ id: ID_PARTY, enabled: true }] };
          if (sql.includes("SELECT id, enabled FROM naijue_erp.payment_account")) return { rows: [{ id: ID_ACC_A, enabled: true }] };
          if (sql.includes("SELECT id, payment_method_id FROM naijue_erp.payment_account")) {
            return { rows: [{ id: ID_ACC_A, payment_method_id: NEW_METHOD }] };
          }
          if (sql.includes("INSERT INTO naijue_erp.finance_document_settlement")) {
            insertedSettlements.push(params ?? []);
          }
          return { rows: [], rowCount: 1 };
        },
        release() {},
      };
    },
  } as unknown as PgPool;

  const store = new PostgresFinanceStore(mockPool);
  const res = await store.executeDocumentCommand({ accountId: ID_ACTOR, hallId: null }, {
    action: "SAVE_DRAFT",
    requestKey: "edit-after-rebind-1",
    id: ID_DOC,
    expectedVersion: 1,
    values: {
      docKind: "RECEIPT",
      businessDate: "2026-12-09",
      partyKind: "CUSTOMER",
      partyId: ID_PARTY,
      adjustDirection: null,
      scopeKind: null,
      hallId: null,
      fromAccountId: null,
      toAccountId: null,
      totalAmount: "100.00",
      discountAmount: "0.00",
      excludeFromProfit: false,
      note: "修改备注",
      lines: [],
      settlements: [{ paymentAccountId: ID_ACC_A, paymentMethodId: OLD_METHOD, amount: "100.00" }],
    },
  }, "2026-12-10T04:00:00Z");
  assert.equal(res.version, 2);
  assert.equal(insertedSettlements.length, 1);
  assert.equal(insertedSettlements[0]![4], OLD_METHOD);
});

test("finance query reader: opening balance stays in opening bucket when querying before initial opening date", async () => {
  const capturedSqls: string[] = [];
  const mockPool: PgPool = {
    async query() { return { rows: [] }; },
    async connect() {
      return {
        async query(sql: string) {
          capturedSqls.push(sql);
          if (sql.includes("FROM naijue_erp.user_account")) {
            return { rows: [{ account_id: ID_ACTOR, staff_id: ID_PARTY, login_enabled: true, staff_name: "陈春祥", role: "FINANCE", employment_status: "在职", hall_id: null, hall_enabled: null }] };
          }
          if (sql.includes("FROM naijue_erp.customer WHERE id")) return { rows: [{ id: ID_PARTY, code: "C-1", name: "客户甲" }] };
          if (sql.includes("FROM party_movements")) {
            return {
              rows: [
                { business_date: "2024-07-01", source_kind: "OPENING", document_id: null, has_detail_page: false, number: "期初结转", summary: "期初往来结余", scope_label: "期初结转", doc_note: null, amount: "1000.00", discount_amount: "0.00", settled_amount: "0.00", net_delta: "1000.00", sort_rank: 0 },
                { business_date: "2024-07-10", source_kind: "SALES", document_id: ID_DOC, has_detail_page: true, number: "XS-2024-07-0001", summary: "销货", scope_label: "总店", doc_note: null, amount: "500.00", discount_amount: "0.00", settled_amount: "0.00", net_delta: "500.00", sort_rank: 1 },
              ],
            };
          }
          return { rows: [] };
        },
        release() {},
      };
    },
  } as unknown as PgPool;

  const reader = new PostgresFinanceQueryReader(mockPool);
  const stmt = await reader.queryPartyStatement(
    { accountId: ID_ACTOR, hallId: null },
    { partyKind: "CUSTOMER", partyId: ID_PARTY, dateFrom: "2024-01-01", dateTo: "2024-12-31" },
    new AbortController().signal,
  );
  assert.equal(stmt.openingNetReceivable, "1000.00", "2024-07-01 initial opening must stay in opening bucket when querying 2024-01-01..2024-12-31");
  assert.equal(stmt.periodDueTotal, "500.00");
  assert.equal(stmt.closingNetReceivable, "1500.00");
  assert.equal(stmt.entries.length, 1);

  await reader.queryFundAccountSummary(
    { accountId: ID_ACTOR, hallId: null },
    { group: "ALL", search: "", dateFrom: "2024-01-01", dateTo: "2024-12-31", onlyNonZero: false },
    new AbortController().signal,
  );
  const fundSql = capturedSqls.find(s => s.includes("FROM fund_movements fm")) ?? "";
  assert.match(fundSql, /fm\.source_kind = 'OPENING' AND \(ft\.first_tx_date IS NULL OR fm\.business_date <= ft\.first_tx_date\)/);
});

test("finance query reader: profit report uses sales_line_cost_snapshot and includes settlement discounts and bad debt", async () => {
  const capturedSqls: string[] = [];
  const mockPool: PgPool = {
    async query() { return { rows: [] }; },
    async connect() {
      return {
        async query(sql: string) {
          capturedSqls.push(sql);
          if (sql.includes("FROM naijue_erp.user_account")) {
            return { rows: [{ account_id: ID_ACTOR, staff_id: ID_PARTY, login_enabled: true, staff_name: "陈春祥", role: "FINANCE", employment_status: "在职", hall_id: null, hall_enabled: null }] };
          }
          if (sql.includes("FROM naijue_erp.hall")) return { rows: [{ id: ID_HALL, name: "银泰店", enabled: true }] };
          if (sql.includes("AS net_sales")) return { rows: [{ hall_id: ID_HALL, net_sales: "1000.00", sales_count: 2 }] };
          if (sql.includes("AS ref_cost")) return { rows: [{ hall_id: ID_HALL, ref_cost: "400.00", total_lines: 2, priced_lines: 2, missing_lines: 0 }] };
          if (sql.includes("AS expense_total")) return { rows: [{ scope_kind: "HALL", hall_id: ID_HALL, expense_total: "100.00", expense_lines: 1, total_expense_lines: 1 }] };
          if (sql.includes("AS other_income_total")) return { rows: [{ other_income_total: "50.00" }] };
          if (sql.includes("AS settlement_adj_total")) return { rows: [{ settlement_adj_total: "-80.00" }] };
          if (sql.includes("WHEN d.doc_kind = 'PAYMENT' THEN '付款抹零'")) {
            return {
              rows: [
                { document_id: ID_DOC, number: "SK-2026-12-0001", doc_kind: "RECEIPT", business_date: "2026-12-10", category_name: "收款抹零", amount: "-30.00", purpose: "客户甲 · 抹零" },
                { document_id: ID_DOC, number: "QZ-2026-12-0002", doc_kind: "PARTY_ADJUST", business_date: "2026-12-10", category_name: "坏账核销(-)", amount: "-50.00", purpose: "客户乙 · 坏账核销" },
              ],
            };
          }
          return { rows: [] };
        },
        release() {},
      };
    },
  } as unknown as PgPool;

  const reader = new PostgresFinanceQueryReader(mockPool);
  const parsedProfitQuery = parseProfitReportQuery({ dateFrom: "2026-12-01", dateTo: "2026-12-31", search: "", drillUnitKey: "SETTLEMENT_ADJUST" });
  assert.equal(parsedProfitQuery.drillUnitKey, "SETTLEMENT_ADJUST");
  const report = await reader.queryProfitReport(
    { accountId: ID_ACTOR, hallId: null },
    parsedProfitQuery,
    new AbortController().signal,
  );
  assert.equal(report.settlementAdjustmentTotal, "-80.00");
  assert.equal(report.summary.settlementAdjustmentTotal, "-80.00");
  // netSales(1000) - refCost(400) - expense(100) + otherIncome(50) + settlementAdj(-80) = 470
  assert.equal(report.summary.netProfit, "470.00");
  assert.equal(report.drilldown?.unitKey, "SETTLEMENT_ADJUST");
  assert.equal(report.drilldown?.items.length, 2);
  const costSql = capturedSqls.find(s => s.includes("AS ref_cost")) ?? "";
  assert.match(costSql, /LEFT JOIN naijue_erp\.sales_line_cost_snapshot snap ON snap\.sales_line_id = sl\.id/);
  assert.match(costSql, /LEFT JOIN naijue_erp\.product_cost_state pcs ON pcs\.product_id = p\.id/);
});

test("finance query reader: CUTOFF_HISTORY sale with empty sales_settlement counts 100% toward customer AR and is reduced by RECEIPT", async () => {
  const capturedSqls: string[] = [];
  const mockPool: PgPool = {
    async query() { return { rows: [] }; },
    async connect() {
      return {
        async query(sql: string) {
          capturedSqls.push(sql);
          if (sql.includes("FROM naijue_erp.user_account")) {
            return { rows: [{ account_id: ID_ACTOR, staff_id: ID_PARTY, login_enabled: true, staff_name: "陈春祥", role: "FINANCE", employment_status: "在职", hall_id: null, hall_enabled: null }] };
          }
          if (sql.includes("FROM naijue_erp.customer WHERE id")) {
            return { rows: [{ id: ID_PARTY, code: "C-WHOLESALE-01", name: "温州批发客户" }] };
          }
          if (sql.includes("FROM party_movements")) {
            return {
              rows: [
                {
                  business_date: "2026-11-28",
                  source_kind: "SALES",
                  document_id: ID_DOC,
                  has_detail_page: true,
                  number: "SA-2026-11-0108",
                  summary: "多立方总仓 · 批发挂账",
                  scope_label: "多立方总仓",
                  doc_note: "T+历史赊销无现结",
                  amount: "1380.00",
                  discount_amount: "0.00",
                  settled_amount: "0.00",
                  net_delta: "1380.00",
                  sort_rank: 2,
                },
                {
                  business_date: "2026-12-05",
                  source_kind: "RECEIPT",
                  document_id: ID_DOC,
                  has_detail_page: true,
                  number: "SK-2026-12-0019",
                  summary: "往来回款",
                  scope_label: "工行公户",
                  doc_note: null,
                  amount: "380.00",
                  discount_amount: "0.00",
                  settled_amount: "380.00",
                  net_delta: "-380.00",
                  sort_rank: 3,
                },
              ],
            };
          }
          return { rows: [] };
        },
        release() {},
      };
    },
  } as unknown as PgPool;

  const reader = new PostgresFinanceQueryReader(mockPool);
  const stmt = await reader.queryPartyStatement(
    { accountId: ID_ACTOR, hallId: null },
    { partyKind: "CUSTOMER", partyId: ID_PARTY, dateFrom: "2026-11-01", dateTo: "2026-12-31" },
    new AbortController().signal,
  );
  assert.equal(stmt.openingNetReceivable, "0.00");
  assert.equal(stmt.periodDueTotal, "1380.00");
  assert.equal(stmt.periodPaidTotal, "380.00");
  assert.equal(stmt.periodSettled, "380.00");
  assert.equal(stmt.closingNetReceivable, "1000.00");
  const pmSql = capturedSqls.find(s => s.includes("party_movements AS (")) ?? "";
  assert.ok(pmSql.includes("FROM naijue_erp.sales_header h"), "partyMovementsCte must query sales_header");
  assert.equal(pmSql.includes("stock_basis"), false, "partyMovementsCte must include CUTOFF_HISTORY sales alongside RUNTIME_LEDGER sales");
});

test("finance query reader: party statement attaches batched exact quantities for sales/purchases and computes full-period periodQuantityTotal", async () => {
  const ID_S1 = "11111111-1111-4111-8111-111111111101";
  const ID_S2 = "11111111-1111-4111-8111-111111111102";
  const ID_S3 = "11111111-1111-4111-8111-111111111103";
  const ID_S4 = "11111111-1111-4111-8111-111111111104";
  const ID_P1 = "22222222-2222-4222-8222-222222222201";
  const ID_P2 = "22222222-2222-4222-8222-222222222202";
  const ID_BRIDGE = "22222222-2222-4222-8222-222222222299";
  const purchaseLineParams: unknown[][] = [];

  const mockPool: PgPool = {
    async query() { return { rows: [] }; },
    async connect() {
      return {
        async query(sql: string, params?: unknown[]) {
          if (sql.includes("FROM naijue_erp.user_account")) {
            return { rows: [{ account_id: ID_ACTOR, staff_id: ID_PARTY, login_enabled: true, staff_name: "陈春祥", role: "FINANCE", employment_status: "在职", hall_id: null, hall_enabled: null }] };
          }
          if (sql.includes("FROM naijue_erp.customer WHERE id")) {
            return { rows: [{ id: ID_PARTY, code: "C-001", name: "测试客户" }] };
          }
          if (sql.includes("FROM naijue_erp.supplier WHERE id")) {
            return { rows: [{ id: ID_PARTY, code: "S-001", name: "测试供应商" }] };
          }
          if (sql.includes("FROM party_movements") && params?.[0] === "CUSTOMER") {
            return {
              rows: [
                { business_date: "2026-12-01", source_kind: "SALES", document_id: ID_S1, has_detail_page: true, number: "SA-001", summary: "销货单", scope_label: "杭州多立方", doc_note: null, amount: "1000.00", discount_amount: "0.00", settled_amount: "0.00", net_delta: "1000.00", sort_rank: 2 },
                { business_date: "2026-12-02", source_kind: "SALES", document_id: ID_S2, has_detail_page: true, number: "SA-002", summary: "退货", scope_label: "杭州多立方（退货）", doc_note: null, amount: "300.00", discount_amount: "0.00", settled_amount: "0.00", net_delta: "-300.00", sort_rank: 2 },
                { business_date: "2026-12-03", source_kind: "SALES", document_id: ID_S3, has_detail_page: true, number: "SA-003", summary: "换货", scope_label: "杭州多立方（换货）", doc_note: null, amount: "0.00", discount_amount: "0.00", settled_amount: "100.00", net_delta: "0.00", sort_rank: 2 },
                { business_date: "2026-12-04", source_kind: "SALES", document_id: ID_S4, has_detail_page: true, number: "SA-004", summary: "现结销货", scope_label: "杭州多立方", doc_note: null, amount: "200.00", discount_amount: "0.00", settled_amount: "200.00", net_delta: "0.00", sort_rank: 2 },
                { business_date: "2026-12-05", source_kind: "RECEIPT", document_id: ID_DOC, has_detail_page: true, number: "SK-001", summary: "收款", scope_label: "微信", doc_note: null, amount: "500.00", discount_amount: "0.00", settled_amount: "500.00", net_delta: "-500.00", sort_rank: 3 },
              ],
            };
          }
          if (sql.includes("FROM party_movements") && params?.[0] === "SUPPLIER") {
            return {
              rows: [
                { business_date: "2026-12-01", source_kind: "PURCHASE", document_id: ID_P1, has_detail_page: true, number: "PO-001", summary: "采购进货", scope_label: "总仓", doc_note: null, amount: "5000.00", discount_amount: "0.00", settled_amount: "0.00", net_delta: "-5000.00", sort_rank: 1 },
                { business_date: "2026-12-02", source_kind: "PURCHASE", document_id: ID_P2, has_detail_page: true, number: "PO-002", summary: "采购退货", scope_label: "总仓（退货）", doc_note: null, amount: "900.00", discount_amount: "0.00", settled_amount: "0.00", net_delta: "900.00", sort_rank: 1 },
                { business_date: "2026-12-03", source_kind: "PURCHASE", document_id: ID_BRIDGE, has_detail_page: false, number: "PO-OLD", summary: "采购进货（历史桥接）", scope_label: "总仓", doc_note: null, amount: "400.00", discount_amount: "0.00", settled_amount: "0.00", net_delta: "-400.00", sort_rank: 1 },
                { business_date: "2026-12-04", source_kind: "PAYMENT", document_id: ID_DOC, has_detail_page: true, number: "FK-001", summary: "付款", scope_label: "工行", doc_note: null, amount: "2000.00", discount_amount: "0.00", settled_amount: "2000.00", net_delta: "2000.00", sort_rank: 3 },
              ],
            };
          }
          if (sql.includes("FROM naijue_erp.sales_line")) {
            const ids = new Set((params?.[0] as string[]) ?? []);
            return {
              rows: [
                { doc_id: ID_S1, qty: "12" },
                { doc_id: ID_S2, qty: "-5" },
                { doc_id: ID_S3, qty: "0" },
                { doc_id: ID_S4, qty: "3" },
              ].filter(r => ids.has(r.doc_id)),
            };
          }
          if (sql.includes("FROM naijue_erp.purchase_line")) {
            purchaseLineParams.push((params?.[0] as unknown[]) ?? []);
            const ids = new Set((params?.[0] as string[]) ?? []);
            return {
              rows: [
                { doc_id: ID_P1, qty: "100" },
                { doc_id: ID_P2, qty: "-18" },
              ].filter(r => ids.has(r.doc_id)),
            };
          }
          return { rows: [] };
        },
        release() {},
      };
    },
  } as unknown as PgPool;

  const reader = new PostgresFinanceQueryReader(mockPool);
  // Customer statement with all entries: 12 + (-5) + 0 + 3 = 10
  const custAll = await reader.queryPartyStatement(
    { accountId: ID_ACTOR, hallId: null },
    { partyKind: "CUSTOMER", partyId: ID_PARTY, dateFrom: "2026-12-01", dateTo: "2026-12-31", page: 1, pageSize: 50 },
    new AbortController().signal,
  );
  assert.deepEqual(custAll.entries.map(e => e.quantity), ["12", "-5", "0", "3", null]);
  assert.equal(custAll.periodQuantityTotal, "10");

  // hideCashSettled filters out zero-delta settled SA-003 (qty 0) and SA-004 (qty 3) -> 12 + (-5) = 7
  const custFiltered = await reader.queryPartyStatement(
    { accountId: ID_ACTOR, hallId: null },
    { partyKind: "CUSTOMER", partyId: ID_PARTY, dateFrom: "2026-12-01", dateTo: "2026-12-31", hideCashSettled: true, page: 1, pageSize: 50 },
    new AbortController().signal,
  );
  assert.deepEqual(custFiltered.entries.map(e => e.quantity), ["12", "-5", null]);
  assert.equal(custFiltered.periodQuantityTotal, "7");

  // Supplier statement: PO-001 (100), PO-002 (-18), bridge-only PO-OLD (null, excluded from purchase_line lookup), FK-001 (null) -> 82
  const supStmt = await reader.queryPartyStatement(
    { accountId: ID_ACTOR, hallId: null },
    { partyKind: "SUPPLIER", partyId: ID_PARTY, dateFrom: "2026-12-01", dateTo: "2026-12-31" },
    new AbortController().signal,
  );
  assert.deepEqual(supStmt.entries.map(e => e.quantity), ["100", "-18", null, null]);
  assert.equal(supStmt.periodQuantityTotal, "82");
  assert.deepEqual(purchaseLineParams[0], [ID_P1, ID_P2]);
});
