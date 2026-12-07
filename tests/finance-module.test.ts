import test from "node:test";
import assert from "node:assert/strict";
import {
  isoDate,
  toMinor,
} from "../adapters/postgres/src/finance-query-reader.ts";
import { PostgresFinanceStore } from "../adapters/postgres/src/finance-store.ts";
import {
  classifyFundAccountGroup,
  formatFinanceDocumentNumber,
  formatMinorMoney,
  fundAccountDeltaForDoc,
  parseNonNegativeMoney,
  parsePositiveMoney,
  partyNetReceivableDelta,
} from "../packages/domain/src/finance.ts";
import {
  createFinanceService,
  parseFinanceDocumentCommand,
  parseFinanceDocumentValues,
} from "../packages/application/src/finance-service.ts";
import type {
  FinanceDocumentCommand,
  FinanceDocumentCommandResult,
  FinanceQueryReader,
  FinanceStore,
} from "../packages/application/src/finance-ports.ts";

const ID_PARTY = "00000000-0000-4000-8000-000000000011";
const ID_ACC_A = "00000000-0000-4000-8000-000000000021";
const ID_ACC_B = "00000000-0000-4000-8000-000000000022";
const ID_HALL = "00000000-0000-4000-8000-000000000031";
const ID_CAT = "00000000-0000-4000-8000-000000000041";
const ID_DOC = "00000000-0000-4000-8000-000000000051";

test("finance domain: unified net-receivable and fund-account sign conservation", () => {
  // Supplier opening payable -10000.00 -> payment 3000.00 + discount 100.00 -> remaining -6900.00
  const opening = -1_000_000n;
  const payDelta = partyNetReceivableDelta("PAYMENT", null, parsePositiveMoney("3000.00"), parseNonNegativeMoney("100.00"));
  assert.equal(payDelta, 310_000n);
  assert.equal(formatMinorMoney(opening + payDelta), "-6900.00");

  // Receipt reduces receivable (or increases loan payable): +195000.00 loan receipt => -195000.00 net_receivable
  const loanIn = partyNetReceivableDelta("RECEIPT", null, parsePositiveMoney("195000.00"), 0n);
  assert.equal(loanIn, -19_500_000n);
  const loanRepay = partyNetReceivableDelta("PAYMENT", null, parsePositiveMoney("100000.00"), 0n);
  assert.equal(formatMinorMoney(loanIn + loanRepay), "-95000.00");

  // PARTY_ADJUST 4 directions
  assert.equal(partyNetReceivableDelta("PARTY_ADJUST", "RECEIVABLE_UP", 50_000n, 0n), 50_000n);
  assert.equal(partyNetReceivableDelta("PARTY_ADJUST", "PAYABLE_DOWN", 50_000n, 0n), 50_000n);
  assert.equal(partyNetReceivableDelta("PARTY_ADJUST", "PAYABLE_UP", 50_000n, 0n), -50_000n);
  assert.equal(partyNetReceivableDelta("PARTY_ADJUST", "RECEIVABLE_DOWN", 50_000n, 0n), -50_000n);

  // Fund deltas
  assert.equal(fundAccountDeltaForDoc("RECEIPT", 10_000n), 10_000n);
  assert.equal(fundAccountDeltaForDoc("OTHER_INCOME", 10_000n), 10_000n);
  assert.equal(fundAccountDeltaForDoc("PAYMENT", 10_000n), -10_000n);
  assert.equal(fundAccountDeltaForDoc("EXPENSE", 10_000n), -10_000n);
  assert.equal(fundAccountDeltaForDoc("PARTY_ADJUST", 10_000n), 0n);

  // Account grouping and document numbering
  assert.equal(classifyFundAccountGroup("91101大西洋银泰ST收银台"), "MALL_COUNTER");
  assert.equal(classifyFundAccountGroup("10301支付宝-多立方1881"), "WECHAT_ALIPAY_CASH");
  assert.equal(classifyFundAccountGroup("20101工行陈春祥4203"), "BANK_PUBLIC");
  assert.equal(formatFinanceDocumentNumber("PAYMENT", "2026-12-07", 7), "FK-2026-12-0007");
  assert.equal(formatFinanceDocumentNumber("ACCOUNT_TRANSFER", "2026-12-07", 42), "ZZ-2026-12-0042");
});

test("finance validation: enforces single-purpose document invariants and rejects negative amounts", () => {
  // Valid EXPENSE with HQ attribution (hallId = null)
  const hqExpense = parseFinanceDocumentValues({
    docKind: "EXPENSE",
    businessDate: "2026-12-07",
    scopeKind: "HQ",
    hallId: null,
    totalAmount: "850.00",
    lines: [{ categoryId: ID_CAT, amount: "850.00", purpose: "办公水电" }],
    settlements: [{ paymentAccountId: ID_ACC_A, paymentMethodId: null, amount: "850.00" }],
  });
  assert.equal(hqExpense.scopeKind, "HQ");
  assert.equal(hqExpense.hallId, null);

  // Reject EXPENSE with HQ + hallId
  assert.throws(() => parseFinanceDocumentValues({
    docKind: "EXPENSE",
    businessDate: "2026-12-07",
    scopeKind: "HQ",
    hallId: ID_HALL,
    totalAmount: "100.00",
    lines: [{ categoryId: ID_CAT, amount: "100.00", purpose: null }],
    settlements: [{ paymentAccountId: ID_ACC_A, paymentMethodId: null, amount: "100.00" }],
  }), /不能再指定营业厅/);

  // Reject negative amounts (old T+ negative 收入单 style forbidden)
  assert.throws(() => parseFinanceDocumentValues({
    docKind: "OTHER_INCOME",
    businessDate: "2026-12-07",
    totalAmount: "-100.00",
    lines: [{ categoryId: ID_CAT, amount: "-100.00", purpose: null }],
    settlements: [{ paymentAccountId: ID_ACC_A, paymentMethodId: null, amount: "-100.00" }],
  }), /必须大于 0/);

  // Reject ACCOUNT_TRANSFER to same account
  assert.throws(() => parseFinanceDocumentValues({
    docKind: "ACCOUNT_TRANSFER",
    businessDate: "2026-12-07",
    fromAccountId: ID_ACC_A,
    toAccountId: ID_ACC_A,
    totalAmount: "500.00",
  }), /不能相同/);

  // Valid ACCOUNT_TRANSFER
  const xfer = parseFinanceDocumentValues({
    docKind: "ACCOUNT_TRANSFER",
    businessDate: "2026-12-07",
    fromAccountId: ID_ACC_A,
    toAccountId: ID_ACC_B,
    totalAmount: "500.00",
    note: "商场打款至工行",
  });
  assert.equal(xfer.totalAmount, "500.00");

  // Reject mismatched settlement sum on PAYMENT
  assert.throws(() => parseFinanceDocumentValues({
    docKind: "PAYMENT",
    businessDate: "2026-12-07",
    partyKind: "SUPPLIER",
    partyId: ID_PARTY,
    totalAmount: "500.00",
    settlements: [{ paymentAccountId: ID_ACC_A, paymentMethodId: null, amount: "400.00" }],
  }), /必须等于单据总金额/);
});

test("finance service: supports TPLUS_HISTORY unapprove, edit, and re-approve lifecycle with live balance recalculation", async () => {
  // In-memory stateful store mimicking PostgresFinanceStore for a TPLUS_HISTORY document
  let status: "DRAFT" | "APPROVED" | "VOID" = "APPROVED";
  let version = 1;
  let totalAmount = "1000.00";
  const seenKeys = new Map<string, FinanceDocumentCommandResult>();

  const store: FinanceStore = {
    async executeDocumentCommand(_actor, cmd: FinanceDocumentCommand): Promise<FinanceDocumentCommandResult> {
      const cached = seenKeys.get(cmd.requestKey);
      if (cached) return cached;
      if (cmd.action === "UNAPPROVE") {
        assert.equal(status, "APPROVED");
        assert.equal(cmd.expectedVersion, version);
        status = "DRAFT";
        version += 1;
      } else if (cmd.action === "SAVE_AND_APPROVE") {
        assert.equal(status, "DRAFT");
        assert.equal(cmd.expectedVersion, version);
        totalAmount = cmd.values.totalAmount;
        status = "APPROVED";
        version += 1;
      }
      const res: FinanceDocumentCommandResult = {
        operationId: "00000000-0000-4000-8000-000000000099",
        documentId: ID_DOC,
        number: "T-FK-2024-08-0001",
        status,
        version,
      };
      seenKeys.set(cmd.requestKey, res);
      return res;
    },
    async executeOtherPartyCommand() { throw new Error("unused"); },
    async executeCategoryCommand() { throw new Error("unused"); },
  };

  const service = createFinanceService({
    store,
    reader: {} as FinanceQueryReader,
    now: () => "2026-12-07T08:00:00.000Z",
  });

  const actor = { accountId: "00000000-0000-4000-8000-000000000001" as never, hallId: null };
  const liveBalance = () => status === "APPROVED"
    ? formatMinorMoney(-500_000n + partyNetReceivableDelta("PAYMENT", null, parsePositiveMoney(totalAmount), 0n))
    : formatMinorMoney(-500_000n);

  // Before unapprove: -5000 + 1000 = -4000.00
  assert.equal(liveBalance(), "-4000.00");

  // Unapprove TPLUS_HISTORY document
  const unapproved = await service.executeDocumentCommand(actor, parseFinanceDocumentCommand({
    action: "UNAPPROVE",
    requestKey: "rk-unapprove-1",
    id: ID_DOC,
    expectedVersion: 1,
  }));
  assert.equal(unapproved.status, "DRAFT");
  assert.equal(unapproved.version, 2);
  // Balance immediately reverts to -5000.00 while in DRAFT
  assert.equal(liveBalance(), "-5000.00");

  // Edit amount to 1500.00 and re-approve
  const reapproved = await service.executeDocumentCommand(actor, {
    action: "SAVE_AND_APPROVE",
    requestKey: "rk-edit-2",
    id: ID_DOC,
    expectedVersion: 2,
    values: {
      docKind: "PAYMENT",
      businessDate: "2024-08-01",
      partyKind: "SUPPLIER",
      partyId: ID_PARTY,
      totalAmount: "1500.00",
      discountAmount: "0.00",
      settlements: [{ paymentAccountId: ID_ACC_A, paymentMethodId: null, amount: "1500.00" }],
    },
  });
  assert.equal(reapproved.status, "APPROVED");
  assert.equal(reapproved.version, 3);
  assert.equal(liveBalance(), "-3500.00");
});

test("finance query helpers: isoDate preserves local calendar dates and toMinor handles unbounded SQL SUM aggregates", () => {
  // Local midnight Date (how pg-types decodes PG DATE OID 1082) must never shift back 1 day in UTC+ timezones
  assert.equal(isoDate(new Date(2026, 11, 7)), "2026-12-07");
  assert.equal(isoDate(new Date(2024, 0, 1)), "2024-01-01");
  assert.equal(isoDate("2026-12-07"), "2026-12-07");

  // Multi-trillion SQL SUM(...) aggregates must not throw single-document MONEY_OVERFLOW
  const huge = "12345678901234567.89";
  assert.equal(toMinor(huge), 1234567890123456789n);
  assert.equal(formatMinorMoney(toMinor(huge)), huge);
  assert.equal(toMinor("-99999999999999999.99"), -9999999999999999999n);
  assert.equal(toMinor(null), 0n);
});

test("finance validation: allows partial or unpaid settlements when editing existing TPLUS_HISTORY expense while rejecting them on new NATIVE expense", () => {
  // New NATIVE expense (id: null) MUST still require full cash settlement
  assert.throws(() => parseFinanceDocumentCommand({
    action: "SAVE_AND_APPROVE",
    requestKey: "rk-native-unpaid",
    id: null,
    expectedVersion: null,
    values: {
      docKind: "EXPENSE",
      businessDate: "2026-12-07",
      scopeKind: "HQ",
      hallId: null,
      totalAmount: "100.00",
      lines: [{ categoryId: ID_CAT, amount: "100.00", purpose: "办公费" }],
      settlements: [],
    },
  }), /请选择付款资金账户/);

  assert.throws(() => parseFinanceDocumentCommand({
    action: "SAVE_AND_APPROVE",
    requestKey: "rk-native-partial",
    id: null,
    expectedVersion: null,
    values: {
      docKind: "EXPENSE",
      businessDate: "2026-12-07",
      scopeKind: "HQ",
      hallId: null,
      totalAmount: "100.00",
      lines: [{ categoryId: ID_CAT, amount: "100.00", purpose: "办公费" }],
      settlements: [{ paymentAccountId: ID_ACC_A, paymentMethodId: null, amount: "60.00" }],
    },
  }), /必须等于单据总金额/);

  // Editing an existing unapproved TPLUS_HISTORY expense (id != null) allows partial or zero cash settlement
  const partialEdit = parseFinanceDocumentCommand({
    action: "SAVE_AND_APPROVE",
    requestKey: "rk-hist-partial",
    id: ID_DOC,
    expectedVersion: 2,
    values: {
      docKind: "EXPENSE",
      businessDate: "2024-08-01",
      scopeKind: "HQ",
      hallId: null,
      totalAmount: "100.00",
      note: "修改备注不改动实付",
      lines: [{ categoryId: ID_CAT, amount: "100.00", purpose: "办公费" }],
      settlements: [{ paymentAccountId: ID_ACC_A, paymentMethodId: null, amount: "60.00" }],
    },
  });
  assert.equal(partialEdit.action, "SAVE_AND_APPROVE");
  assert.equal(partialEdit.values.settlements.length, 1);
  assert.equal(partialEdit.values.settlements[0]!.amount, "60.00");

  const unpaidEdit = parseFinanceDocumentCommand({
    action: "SAVE_DRAFT",
    requestKey: "rk-hist-unpaid",
    id: ID_DOC,
    expectedVersion: 2,
    values: {
      docKind: "EXPENSE",
      businessDate: "2024-08-01",
      scopeKind: "HQ",
      hallId: null,
      totalAmount: "100.00",
      lines: [{ categoryId: ID_CAT, amount: "100.00", purpose: "未付历史费用" }],
      settlements: [],
    },
  });
  assert.equal(unpaidEdit.action, "SAVE_DRAFT");
  assert.equal(unpaidEdit.values.settlements.length, 0);

  // Overpaying historical expense above total must still be rejected
  assert.throws(() => parseFinanceDocumentCommand({
    action: "SAVE_AND_APPROVE",
    requestKey: "rk-hist-overpay",
    id: ID_DOC,
    expectedVersion: 2,
    values: {
      docKind: "EXPENSE",
      businessDate: "2024-08-01",
      scopeKind: "HQ",
      hallId: null,
      totalAmount: "100.00",
      lines: [{ categoryId: ID_CAT, amount: "100.00", purpose: "办公费" }],
      settlements: [{ paymentAccountId: ID_ACC_A, paymentMethodId: null, amount: "120.00" }],
    },
  }), /不能超过单据总金额/);
});

test("finance store: enforces finance_category kind vs stat_group invariant on EDIT", async () => {
  const actor = { accountId: "00000000-0000-4000-8000-000000000001" as never, hallId: null };
  const makeStore = (existingKind: "EXPENSE" | "INCOME") => new PostgresFinanceStore({
    async connect() {
      return {
        async query(sql: string) {
          if (sql.includes("finance:identity")) {
            return {
              rows: [{
                account_id: actor.accountId,
                staff_id: "00000000-0000-4000-8000-000000000002",
                login_enabled: true,
                staff_name: "测试财务",
                role: "FINANCE",
                employment_status: "在职",
                hall_id: null,
                hall_enabled: null,
              }],
            };
          }
          if (sql.includes("FROM naijue_erp.finance_category WHERE id = $1::uuid FOR UPDATE")) {
            return {
              rows: [{
                id: ID_CAT,
                kind: existingKind,
                code: existingKind === "EXPENSE" ? "01" : "001",
                name: existingKind === "EXPENSE" ? "工资" : "返利",
                stat_group: existingKind === "EXPENSE" ? "STAFF_PAYROLL" : "INCOME_OTHER",
                enabled: true,
                version: 1,
              }],
            };
          }
          return { rows: [] };
        },
        release() {},
      };
    },
  } as never);

  // Reject moving an EXPENSE category into INCOME_OTHER
  await assert.rejects(
    () => makeStore("EXPENSE").executeCategoryCommand(actor, {
      action: "EDIT",
      requestKey: "rk-cat-exp-bad",
      id: ID_CAT,
      expectedVersion: 1,
      name: "工资",
      statGroup: "INCOME_OTHER",
      enabled: true,
    }, "2026-12-07T08:00:00.000Z"),
    /费用支出项目不能归入其他收入统计分组/,
  );

  // Reject moving an INCOME category into an expense stat group
  await assert.rejects(
    () => makeStore("INCOME").executeCategoryCommand(actor, {
      action: "EDIT",
      requestKey: "rk-cat-inc-bad",
      id: ID_CAT,
      expectedVersion: 1,
      name: "返利",
      statGroup: "STAFF_PAYROLL",
      enabled: true,
    }, "2026-12-07T08:00:00.000Z"),
    /其他收入项目只能归入其他收入统计分组/,
  );
});

test("finance store: syncs paired T-*-AP on TPLUS_HISTORY OTHER_INCOME lifecycle and blocks direct AP edits", async () => {
  const actor = { accountId: "00000000-0000-4000-8000-000000000001" as never, hallId: null };
  const pairedApId = "00000000-0000-4000-8000-000000000099";
  const updates: Array<{ sql: string; params: unknown[] | undefined }> = [];

  const makeStore = (target: "PARENT" | "PAIRED_AP") => new PostgresFinanceStore({
    async connect() {
      return {
        async query(sql: string, params?: unknown[]) {
          if (sql.includes("finance:identity")) {
            return {
              rows: [{
                account_id: actor.accountId,
                staff_id: "00000000-0000-4000-8000-000000000002",
                login_enabled: true,
                staff_name: "测试财务",
                role: "FINANCE",
                employment_status: "在职",
                hall_id: null,
                hall_enabled: null,
              }],
            };
          }
          if (sql.includes("FROM naijue_erp.finance_document WHERE id = $1::uuid FOR UPDATE")) {
            if (target === "PARENT") {
              return {
                rows: [{
                  id: ID_DOC,
                  number: "T-BE-2024-11-0047",
                  doc_kind: "OTHER_INCOME",
                  origin_kind: "TPLUS_HISTORY",
                  status: "APPROVED",
                  total_amount: "3080.00",
                  version: 1,
                }],
              };
            }
            return {
              rows: [{
                id: pairedApId,
                number: "T-BE-2024-11-0047-AP",
                doc_kind: "PARTY_ADJUST",
                origin_kind: "TPLUS_HISTORY",
                status: "APPROVED",
                total_amount: "3080.00",
                version: 1,
              }],
            };
          }
          if (sql.includes("WHERE number = $1 AND origin_kind = 'TPLUS_HISTORY' AND doc_kind IN ('EXPENSE', 'OTHER_INCOME')")) {
            return { rows: [{ id: ID_DOC }] };
          }
          if (sql.includes("WHERE number = $1 AND origin_kind = 'TPLUS_HISTORY' AND doc_kind = $2") && params?.[1] === "PARTY_ADJUST") {
            return { rows: [{ id: pairedApId, status: "APPROVED", version: 1 }] };
          }
          if (sql.includes("UPDATE naijue_erp.finance_document SET")) {
            updates.push({ sql, params });
          }
          return { rows: [] };
        },
        release() {},
      };
    },
  } as never);

  // Direct unapprove on paired T-*-AP whose parent is OTHER_INCOME must be blocked
  await assert.rejects(
    () => makeStore("PAIRED_AP").executeDocumentCommand(actor, {
      action: "UNAPPROVE",
      requestKey: "rk-ap-block",
      id: pairedApId,
      expectedVersion: 1,
    }, "2026-12-07T08:00:00.000Z"),
    /自动联动生成/,
  );

  // Unapproving parent TPLUS_HISTORY OTHER_INCOME must sync paired T-*-AP to DRAFT
  await makeStore("PARENT").executeDocumentCommand(actor, {
    action: "UNAPPROVE",
    requestKey: "rk-oi-unapprove",
    id: ID_DOC,
    expectedVersion: 1,
  }, "2026-12-07T08:00:00.000Z");

  assert.equal(updates.length, 2);
  assert.equal(updates[0]!.params?.[0], ID_DOC);
  assert.equal(updates[0]!.params?.[1], "DRAFT");
  assert.equal(updates[1]!.params?.[0], pairedApId);
  assert.equal(updates[1]!.params?.[4], "DRAFT");
});

test("finance store: syncs paired T-*-DR on TPLUS_HISTORY PAYMENT/RECEIPT lifecycle and blocks direct DR edits", async () => {
  const actor = { accountId: "00000000-0000-4000-8000-000000000001" as never, hallId: null };
  const pairedDrId = "00000000-0000-4000-8000-000000000098";
  const updates: Array<{ sql: string; params: unknown[] | undefined }> = [];

  const makeStore = (target: "PARENT" | "PAIRED_DR") => new PostgresFinanceStore({
    async connect() {
      return {
        async query(sql: string, params?: unknown[]) {
          if (sql.includes("finance:identity")) {
            return {
              rows: [{
                account_id: actor.accountId,
                staff_id: "00000000-0000-4000-8000-000000000002",
                login_enabled: true,
                staff_name: "测试财务",
                role: "FINANCE",
                employment_status: "在职",
                hall_id: null,
                hall_enabled: null,
              }],
            };
          }
          if (sql.includes("FROM naijue_erp.finance_document WHERE id = $1::uuid FOR UPDATE")) {
            if (target === "PARENT") {
              return {
                rows: [{
                  id: ID_DOC,
                  number: "T-FK-2025-01-0012",
                  doc_kind: "PAYMENT",
                  origin_kind: "TPLUS_HISTORY",
                  status: "APPROVED",
                  total_amount: "40821.00",
                  version: 1,
                }],
              };
            }
            return {
              rows: [{
                id: pairedDrId,
                number: "T-FK-2025-01-0012-DR",
                doc_kind: "PARTY_ADJUST",
                origin_kind: "TPLUS_HISTORY",
                status: "APPROVED",
                total_amount: "1047.00",
                version: 1,
              }],
            };
          }
          if (sql.includes("WHERE number = $1 AND origin_kind = 'TPLUS_HISTORY' AND doc_kind IN ('PAYMENT', 'RECEIPT')")) {
            return { rows: [{ id: ID_DOC }] };
          }
          if (sql.includes("WHERE number = $1 AND origin_kind = 'TPLUS_HISTORY' AND doc_kind = $2") && params?.[1] === "PARTY_ADJUST") {
            return { rows: [{ id: pairedDrId, status: "APPROVED", version: 1 }] };
          }
          if (sql.includes("UPDATE naijue_erp.finance_document SET")) {
            updates.push({ sql, params });
          }
          return { rows: [] };
        },
        release() {},
      };
    },
  } as never);

  await assert.rejects(
    () => makeStore("PAIRED_DR").executeDocumentCommand(actor, {
      action: "UNAPPROVE",
      requestKey: "rk-dr-block",
      id: pairedDrId,
      expectedVersion: 1,
    }, "2026-12-07T08:00:00.000Z"),
    /折让调账单由历史收付款单/,
  );

  await makeStore("PARENT").executeDocumentCommand(actor, {
    action: "UNAPPROVE",
    requestKey: "rk-fk-unapprove",
    id: ID_DOC,
    expectedVersion: 1,
  }, "2026-12-07T08:00:00.000Z");

  assert.equal(updates.length, 2);
  assert.equal(updates[0]!.params?.[0], ID_DOC);
  assert.equal(updates[0]!.params?.[1], "DRAFT");
  assert.equal(updates[1]!.params?.[0], pairedDrId);
  assert.equal(updates[1]!.params?.[4], "DRAFT");
});

test("finance store: syncs paired T-*-RF on TPLUS_HISTORY EXPENSE lifecycle and blocks direct RF edits", async () => {
  const actor = { accountId: "00000000-0000-4000-8000-000000000001" as never, hallId: null };
  const pairedRfId = "00000000-0000-4000-8000-000000000097";
  const updates: Array<{ sql: string; params: unknown[] | undefined }> = [];

  const makeStore = (target: "PARENT" | "PAIRED_RF") => new PostgresFinanceStore({
    async connect() {
      return {
        async query(sql: string, params?: unknown[]) {
          if (sql.includes("finance:identity")) {
            return {
              rows: [{
                account_id: actor.accountId,
                staff_id: "00000000-0000-4000-8000-000000000002",
                login_enabled: true,
                staff_name: "测试财务",
                role: "FINANCE",
                employment_status: "在职",
                hall_id: null,
                hall_enabled: null,
              }],
            };
          }
          if (sql.includes("FROM naijue_erp.finance_document WHERE id = $1::uuid FOR UPDATE")) {
            if (target === "PARENT") {
              return {
                rows: [{
                  id: ID_DOC,
                  number: "T-BE-2025-02-0001",
                  doc_kind: "EXPENSE",
                  origin_kind: "TPLUS_HISTORY",
                  status: "APPROVED",
                  total_amount: "100.00",
                  version: 1,
                }],
              };
            }
            return {
              rows: [{
                id: pairedRfId,
                number: "T-BE-2025-02-0001-RF",
                doc_kind: "RECEIPT",
                origin_kind: "TPLUS_HISTORY",
                status: "APPROVED",
                total_amount: "20.00",
                version: 1,
              }],
            };
          }
          if (sql.includes("WHERE number = $1 AND origin_kind = 'TPLUS_HISTORY' AND doc_kind = 'EXPENSE'")) {
            return { rows: [{ id: ID_DOC }] };
          }
          if (sql.includes("WHERE number = $1 AND origin_kind = 'TPLUS_HISTORY' AND doc_kind = $2")) {
            if (params?.[1] === "RECEIPT") {
              return { rows: [{ id: pairedRfId, status: "APPROVED", version: 1 }] };
            }
            return { rows: [] };
          }
          if (sql.includes("UPDATE naijue_erp.finance_document SET")) {
            updates.push({ sql, params });
          }
          return { rows: [] };
        },
        release() {},
      };
    },
  } as never);

  await assert.rejects(
    () => makeStore("PAIRED_RF").executeDocumentCommand(actor, {
      action: "UNAPPROVE",
      requestKey: "rk-rf-block",
      id: pairedRfId,
      expectedVersion: 1,
    }, "2026-12-07T08:00:00.000Z"),
    /退款收款单由历史费用单/,
  );

  await makeStore("PARENT").executeDocumentCommand(actor, {
    action: "UNAPPROVE",
    requestKey: "rk-exp-rf-unapprove",
    id: ID_DOC,
    expectedVersion: 1,
  }, "2026-12-07T08:00:00.000Z");

  assert.equal(updates.length, 2);
  assert.equal(updates[0]!.params?.[0], ID_DOC);
  assert.equal(updates[0]!.params?.[1], "DRAFT");
  assert.equal(updates[1]!.params?.[0], pairedRfId);
  assert.equal(updates[1]!.params?.[4], "DRAFT");
});

test("finance store: syncs paired T-*-ZZ1 transfers on TPLUS_HISTORY PAYMENT lifecycle and blocks direct ZZ edits", async () => {
  const actor = { accountId: "00000000-0000-4000-8000-000000000001" as never, hallId: null };
  const pairedZzId = "00000000-0000-4000-8000-000000000096";
  const updates: Array<{ sql: string; params: unknown[] | undefined }> = [];

  const makeStore = (target: "PARENT" | "PAIRED_ZZ") => new PostgresFinanceStore({
    async connect() {
      return {
        async query(sql: string, params?: unknown[]) {
          if (sql.includes("finance:identity")) {
            return {
              rows: [{
                account_id: actor.accountId,
                staff_id: "00000000-0000-4000-8000-000000000002",
                login_enabled: true,
                staff_name: "测试财务",
                role: "FINANCE",
                employment_status: "在职",
                hall_id: null,
                hall_enabled: null,
              }],
            };
          }
          if (sql.includes("FROM naijue_erp.finance_document WHERE id = $1::uuid FOR UPDATE")) {
            if (target === "PARENT") {
              return {
                rows: [{
                  id: ID_DOC,
                  number: "T-FK-2025-03-0001",
                  doc_kind: "PAYMENT",
                  origin_kind: "TPLUS_HISTORY",
                  status: "APPROVED",
                  total_amount: "70.00",
                  version: 1,
                }],
              };
            }
            return {
              rows: [{
                id: pairedZzId,
                number: "T-FK-2025-03-0001-ZZ1",
                doc_kind: "ACCOUNT_TRANSFER",
                origin_kind: "TPLUS_HISTORY",
                status: "APPROVED",
                total_amount: "30.00",
                version: 1,
              }],
            };
          }
          if (sql.includes("doc_kind IN ('PAYMENT', 'RECEIPT', 'EXPENSE', 'OTHER_INCOME', 'PARTY_ADJUST')")) {
            return { rows: [{ id: ID_DOC }] };
          }
          if (sql.includes("doc_kind = 'ACCOUNT_TRANSFER'") && sql.includes("left(number, length($1)) = $1")) {
            return { rows: [{ id: pairedZzId, status: "APPROVED", version: 1 }] };
          }
          if (sql.includes("UPDATE naijue_erp.finance_document SET")) {
            updates.push({ sql, params });
          }
          return { rows: [] };
        },
        release() {},
      };
    },
  } as never);

  await assert.rejects(
    () => makeStore("PAIRED_ZZ").executeDocumentCommand(actor, {
      action: "UNAPPROVE",
      requestKey: "rk-zz-block",
      id: pairedZzId,
      expectedVersion: 1,
    }, "2026-12-07T08:00:00.000Z"),
    /跨户调账单由历史单据/,
  );

  await makeStore("PARENT").executeDocumentCommand(actor, {
    action: "UNAPPROVE",
    requestKey: "rk-fk-zz-unapprove",
    id: ID_DOC,
    expectedVersion: 1,
  }, "2026-12-07T08:00:00.000Z");

  assert.equal(updates.length, 2);
  assert.equal(updates[0]!.params?.[0], ID_DOC);
  assert.equal(updates[0]!.params?.[1], "DRAFT");
  assert.equal(updates[1]!.params?.[0], pairedZzId);
  assert.equal(updates[1]!.params?.[2], "DRAFT");
});

test("finance store: blocks changing counterparty on historical T-*-PS purchase payable adjustment", async () => {
  const actor = { accountId: "00000000-0000-4000-8000-000000000001" as never, hallId: null };
  const otherPartyId = "00000000-0000-4000-8000-000000000099";
  const store = new PostgresFinanceStore({
    async connect() {
      return {
        async query(sql: string) {
          if (sql.includes("finance:identity")) {
            return {
              rows: [{
                account_id: actor.accountId,
                staff_id: "00000000-0000-4000-8000-000000000002",
                login_enabled: true,
                staff_name: "测试财务",
                role: "FINANCE",
                employment_status: "在职",
                hall_id: null,
                hall_enabled: null,
              }],
            };
          }
          if (sql.includes("FROM naijue_erp.customer WHERE id = $1::uuid")) {
            return { rows: [{ id: otherPartyId }] };
          }
          if (sql.includes("FROM naijue_erp.finance_document WHERE id = $1::uuid FOR UPDATE")) {
            return {
              rows: [{
                id: ID_DOC,
                number: "T-PU-2025-03-0001-PS",
                doc_kind: "PARTY_ADJUST",
                origin_kind: "TPLUS_HISTORY",
                status: "DRAFT",
                party_kind: "CUSTOMER",
                party_id: ID_PARTY,
                adjust_direction: "PAYABLE_UP",
                total_amount: "100.00",
                version: 2,
              }],
            };
          }
          return { rows: [] };
        },
        release() {},
      };
    },
  } as never);

  await assert.rejects(
    () => store.executeDocumentCommand(actor, {
      action: "SAVE_AND_APPROVE",
      requestKey: "rk-ps-party-change",
      id: ID_DOC,
      expectedVersion: 2,
      values: {
        docKind: "PARTY_ADJUST",
        businessDate: "2025-03-01",
        partyKind: "CUSTOMER",
        partyId: otherPartyId,
        adjustDirection: "PAYABLE_UP",
        scopeKind: null,
        hallId: null,
        fromAccountId: null,
        toAccountId: null,
        totalAmount: "100.00",
        discountAmount: "0.00",
        note: null,
        lines: [],
        settlements: [],
      },
    }, "2026-12-07T08:00:00.000Z"),
    /历史进货单挂账单不可更改往来单位/,
  );
});
