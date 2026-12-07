import test from "node:test";
import assert from "node:assert/strict";
import { isoDate, toMinor } from "../adapters/postgres/src/finance-query-reader.ts";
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
  }), /不能填写抹零折让/);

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
