import { randomUUID } from "node:crypto";
import { DomainError, requireDomain } from "../../../packages/domain/src/errors.ts";
import {
  formatFinanceDocumentNumber,
  formatMinorMoney,
  parseNonNegativeMoney,
  parsePositiveMoney,
  type FinanceDocKind,
  type FinanceDocStatus,
} from "../../../packages/domain/src/finance.ts";
import { requestHash } from "../../../packages/application/src/request-hash.ts";
import type { ActorContext } from "../../../packages/application/src/ports.ts";
import type {
  FinanceActorIdentity,
  FinanceCategoryCommand,
  FinanceCategoryCommandResult,
  FinanceDocumentCommand,
  FinanceDocumentCommandResult,
  FinanceDocumentDraftValues,
  FinanceStore,
  OtherPartyCommand,
  OtherPartyCommandResult,
} from "../../../packages/application/src/finance-ports.ts";
import type { PgPool, PgQuery } from "./pg-transactions.ts";

export async function assertFinanceActor(query: PgQuery, actor: ActorContext, lock = false): Promise<FinanceActorIdentity> {
  const rows = (await query(
    `/* finance:identity */ SELECT a.id AS account_id, a.staff_id, a.login_enabled, s.name AS staff_name, s.role, s.employment_status, s.hall_id, h.enabled AS hall_enabled
     FROM naijue_erp.user_account a
     JOIN naijue_erp.staff s ON s.id = a.staff_id
     LEFT JOIN naijue_erp.hall h ON h.id = s.hall_id
     WHERE a.id = $1::uuid${lock ? " FOR SHARE OF a, s" : " LIMIT 2"}`,
    [actor.accountId],
  )).rows;
  if (rows.length !== 1) throw new DomainError("FORBIDDEN", "当前账号无权访问财务模块");
  const row = rows[0]!;
  if (
    row.account_id !== actor.accountId
    || row.login_enabled !== true
    || row.employment_status !== "在职"
    || (row.role !== "ADMIN" && row.role !== "FINANCE")
    || (row.hall_id !== null && row.hall_enabled !== true)
  ) {
    throw new DomainError("FORBIDDEN", "当前账号角色无权访问财务模块");
  }
  return Object.freeze({
    accountId: String(row.account_id),
    staffId: String(row.staff_id),
    staffName: String(row.staff_name),
    role: row.role as "ADMIN" | "FINANCE",
  });
}

async function runTx<T>(pool: PgPool, work: (query: PgQuery) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  let began = false;
  try {
    await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
    began = true;
    const result = await work((sql, values) => client.query(sql, values));
    await client.query("COMMIT");
    began = false;
    return result;
  } catch (error) {
    if (began) {
      try { await client.query("ROLLBACK"); } catch { /* ignore rollback error */ }
    }
    throw error;
  } finally {
    client.release();
  }
}

async function checkIdempotency<T>(
  query: PgQuery,
  actorAccountId: string,
  requestKey: string,
  hash: string,
): Promise<T | null> {
  await query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`naijue:finance:op:${actorAccountId}:${requestKey}`]);
  const rows = (await query(
    `SELECT request_hash, result_data FROM naijue_erp.finance_operation WHERE actor_account_id = $1::uuid AND request_key = $2`,
    [actorAccountId, requestKey],
  )).rows;
  if (rows.length === 0) return null;
  requireDomain(rows[0]!.request_hash === hash, "IDEMPOTENCY_CONFLICT", "相同请求键对应的财务操作内容不一致");
  return rows[0]!.result_data as T;
}

async function recordOperation(
  query: PgQuery,
  input: {
    operationId: string;
    actorAccountId: string;
    requestKey: string;
    hash: string;
    action: string;
    targetType: string;
    targetId: string;
    oldVersion: number | null;
    newVersion: number;
    beforeValues: unknown;
    afterValues: unknown;
    resultData: unknown;
    occurredAt: string;
  },
): Promise<void> {
  await query(
    `INSERT INTO naijue_erp.finance_operation (
      id, actor_account_id, request_key, request_hash, action, target_type, target_id,
      old_version, new_version, before_values, after_values, result_data, occurred_at
    ) VALUES ($1::uuid,$2::uuid,$3,$4,$5,$6,$7::uuid,$8,$9,$10::jsonb,$11::jsonb,$12::jsonb,$13::timestamptz)`,
    [
      input.operationId,
      input.actorAccountId,
      input.requestKey,
      input.hash,
      input.action,
      input.targetType,
      input.targetId,
      input.oldVersion,
      input.newVersion,
      input.beforeValues === null ? null : JSON.stringify(input.beforeValues),
      JSON.stringify(input.afterValues),
      JSON.stringify(input.resultData),
      input.occurredAt,
    ],
  );
}

async function validateDocumentReferences(query: PgQuery, values: FinanceDocumentDraftValues): Promise<void> {
  if (values.partyKind && values.partyId) {
    const table = values.partyKind === "SUPPLIER" ? "supplier" : values.partyKind === "CUSTOMER" ? "customer" : "other_party";
    const rows = (await query(`SELECT id FROM naijue_erp.${table} WHERE id = $1::uuid`, [values.partyId])).rows;
    requireDomain(rows.length === 1, "FINANCE_REFERENCE_UNAVAILABLE", "所选往来单位不存在");
  }
  if (values.hallId) {
    const rows = (await query(`SELECT id FROM naijue_erp.hall WHERE id = $1::uuid`, [values.hallId])).rows;
    requireDomain(rows.length === 1, "FINANCE_REFERENCE_UNAVAILABLE", "所选营业厅不存在");
  }
  const accountIds = new Set<string>();
  if (values.fromAccountId) accountIds.add(values.fromAccountId);
  if (values.toAccountId) accountIds.add(values.toAccountId);
  for (const s of values.settlements) accountIds.add(s.paymentAccountId);
  if (accountIds.size > 0) {
    const ids = [...accountIds];
    const rows = (await query(`SELECT id FROM naijue_erp.payment_account WHERE id = ANY($1::uuid[])`, [ids])).rows;
    requireDomain(rows.length === ids.length, "FINANCE_REFERENCE_UNAVAILABLE", "所选资金账户不存在");
  }
  if (values.lines.length > 0) {
    const catIds = [...new Set(values.lines.map(l => l.categoryId))];
    const expectedKind = values.docKind === "EXPENSE" ? "EXPENSE" : "INCOME";
    const rows = (await query(
      `SELECT id, kind FROM naijue_erp.finance_category WHERE id = ANY($1::uuid[])`,
      [catIds],
    )).rows;
    requireDomain(
      rows.length === catIds.length && rows.every(r => r.kind === expectedKind),
      "FINANCE_REFERENCE_UNAVAILABLE",
      expectedKind === "EXPENSE" ? "所选费用项目不存在或类型不匹配" : "所选收入项目不存在或类型不匹配",
    );
  }
}

async function assertNotPairedHistoricalCompanion(query: PgQuery, existing: Record<string, unknown>): Promise<void> {
  if (existing.origin_kind !== "TPLUS_HISTORY") return;
  const num = String(existing.number);
  const srcNum = existing.source_number ? String(existing.source_number) : null;
  if (existing.doc_kind === "PARTY_ADJUST") {
    if (num.endsWith("-AP")) {
      const parentNumber = num.slice(0, -3);
      const parentRows = (await query(
        `SELECT id FROM naijue_erp.finance_document WHERE number = $1 AND origin_kind = 'TPLUS_HISTORY' AND doc_kind IN ('EXPENSE', 'OTHER_INCOME') AND source_number IS NOT DISTINCT FROM $2`,
        [parentNumber, srcNum],
      )).rows;
      requireDomain(parentRows.length === 0, "FINANCE_STATUS_CONFLICT", `该挂账单由历史单据 ${parentNumber} 自动联动生成，请直接操作原单据`);
    } else if (num.endsWith("-DR")) {
      const parentNumber = num.slice(0, -3);
      const parentRows = (await query(
        `SELECT id FROM naijue_erp.finance_document WHERE number = $1 AND origin_kind = 'TPLUS_HISTORY' AND doc_kind IN ('PAYMENT', 'RECEIPT') AND source_number IS NOT DISTINCT FROM $2`,
        [parentNumber, srcNum],
      )).rows;
      requireDomain(parentRows.length === 0, "FINANCE_STATUS_CONFLICT", `该折让调账单由历史收付款单 ${parentNumber} 自动联动生成，请直接操作原单据`);
    }
  } else if (existing.doc_kind === "RECEIPT" && num.endsWith("-RF")) {
    const parentNumber = num.slice(0, -3);
    const parentRows = (await query(
      `SELECT id FROM naijue_erp.finance_document WHERE number = $1 AND origin_kind = 'TPLUS_HISTORY' AND doc_kind = 'EXPENSE' AND source_number IS NOT DISTINCT FROM $2`,
      [parentNumber, srcNum],
    )).rows;
    requireDomain(parentRows.length === 0, "FINANCE_STATUS_CONFLICT", `该退款收款单由历史费用单 ${parentNumber} 自动联动生成，请直接操作原费用单`);
  } else if (existing.doc_kind === "ACCOUNT_TRANSFER" && /^T-.+-ZZ\d+$/.test(num)) {
    const parentNumber = num.replace(/-ZZ\d+$/, "");
    const parentRows = (await query(
      `SELECT id FROM naijue_erp.finance_document WHERE number = $1 AND origin_kind = 'TPLUS_HISTORY' AND doc_kind IN ('PAYMENT', 'RECEIPT', 'EXPENSE', 'OTHER_INCOME', 'PARTY_ADJUST') AND source_number IS NOT DISTINCT FROM $2`,
      [parentNumber, srcNum],
    )).rows;
    requireDomain(parentRows.length === 0, "FINANCE_STATUS_CONFLICT", `该跨户调账单由历史单据 ${parentNumber} 自动联动生成，请直接操作原单据`);
  } else if ((existing.doc_kind === "PAYMENT" && num.endsWith("-EX")) || (existing.doc_kind === "RECEIPT" && num.endsWith("-IN"))) {
    const parentNumber = num.slice(0, -3);
    const parentRows = (await query(
      `SELECT id FROM naijue_erp.finance_document WHERE number = $1 AND origin_kind = 'TPLUS_HISTORY' AND doc_kind IN ('PAYMENT', 'RECEIPT', 'OTHER_INCOME', 'PARTY_ADJUST') AND source_number IS NOT DISTINCT FROM $2`,
      [parentNumber, srcNum],
    )).rows;
    requireDomain(parentRows.length === 0, "FINANCE_STATUS_CONFLICT", `该关联资金单由历史单据 ${parentNumber} 自动联动生成，请直接操作原单据`);
  }
}

async function syncPairedHistoricalTransfers(
  query: PgQuery,
  input: {
    readonly parentNumber: string;
    readonly sourceNumber?: string | null;
    readonly nextStatus: FinanceDocStatus;
    readonly businessDate?: string;
    readonly identity: FinanceActorIdentity;
    readonly now: string;
  },
): Promise<void> {
  const prefix = `${input.parentNumber}-ZZ`;
  const rows = (await query(
    `SELECT id, status, version FROM naijue_erp.finance_document
     WHERE origin_kind = 'TPLUS_HISTORY' AND doc_kind = 'ACCOUNT_TRANSFER'
       AND left(number, length($1)) = $1 AND substr(number, length($1) + 1) ~ '^[0-9]+$'
       AND source_number IS NOT DISTINCT FROM $2
     FOR UPDATE`,
    [prefix, input.sourceNumber ?? null],
  )).rows;
  for (const paired of rows) {
    if (paired.status === "VOID") continue;
    if (!input.businessDate && input.nextStatus === paired.status) continue;
    const pVersion = Number(paired.version);
    await query(
      `UPDATE naijue_erp.finance_document SET
        business_date = COALESCE($2::date, business_date),
        status = $3,
        approved_by_account_id = $4::uuid,
        approved_by_staff_id = $5::uuid,
        approved_at = $6::timestamptz,
        updated_at = $7::timestamptz,
        version = $8
       WHERE id = $1::uuid AND version = $9`,
      [
        String(paired.id),
        input.businessDate ?? null,
        input.nextStatus,
        input.nextStatus === "APPROVED" ? input.identity.accountId : null,
        input.nextStatus === "APPROVED" ? input.identity.staffId : null,
        input.nextStatus === "APPROVED" ? input.now : null,
        input.now,
        pVersion + 1,
        pVersion,
      ],
    );
  }
}

async function syncPairedHistoricalCompanion(
  query: PgQuery,
  input: {
    readonly pairedNumber: string;
    readonly sourceNumber?: string | null;
    readonly pairedDocKind?: "PARTY_ADJUST" | "RECEIPT" | "PAYMENT";
    readonly nextStatus: FinanceDocStatus;
    readonly businessDate?: string;
    readonly partyKind?: string | null;
    readonly partyId?: string | null;
    readonly unpaidMinor?: bigint;
    readonly identity: FinanceActorIdentity;
    readonly now: string;
  },
): Promise<void> {
  const pairedDocKind = input.pairedDocKind ?? "PARTY_ADJUST";
  const pairedRows = (await query(
    `SELECT id, status, version FROM naijue_erp.finance_document
     WHERE number = $1 AND origin_kind = 'TPLUS_HISTORY' AND doc_kind = $2 AND source_number IS NOT DISTINCT FROM $3
     FOR UPDATE`,
    [input.pairedNumber, pairedDocKind, input.sourceNumber ?? null],
  )).rows;
  if (pairedRows.length !== 1) return;
  const paired = pairedRows[0]!;
  const pVersion = Number(paired.version);

  if (input.unpaidMinor !== undefined) {
    const targetStatus: FinanceDocStatus = input.unpaidMinor > 0n ? input.nextStatus : "VOID";
    await query(
      `UPDATE naijue_erp.finance_document SET
        business_date = COALESCE($2::date, business_date),
        total_amount = CASE WHEN $3::numeric > 0 THEN $3::numeric ELSE total_amount END,
        status = $4,
        approved_by_account_id = $5::uuid,
        approved_by_staff_id = $6::uuid,
        approved_at = $7::timestamptz,
        updated_at = $8::timestamptz,
        version = $9
       WHERE id = $1::uuid AND version = $10`,
      [
        String(paired.id),
        input.businessDate ?? null,
        formatMinorMoney(input.unpaidMinor),
        targetStatus,
        targetStatus === "APPROVED" ? input.identity.accountId : null,
        targetStatus === "APPROVED" ? input.identity.staffId : null,
        targetStatus === "APPROVED" ? input.now : null,
        input.now,
        pVersion + 1,
        pVersion,
      ],
    );
    return;
  }

  if (paired.status === "VOID") return;
  if (!input.businessDate && input.nextStatus === paired.status) return;

  await query(
    `UPDATE naijue_erp.finance_document SET
      business_date = COALESCE($2::date, business_date),
      party_kind = COALESCE($3, party_kind),
      party_id = COALESCE($4::uuid, party_id),
      status = $5,
      approved_by_account_id = $6::uuid,
      approved_by_staff_id = $7::uuid,
      approved_at = $8::timestamptz,
      updated_at = $9::timestamptz,
      version = $10
     WHERE id = $1::uuid AND version = $11`,
    [
      String(paired.id),
      input.businessDate ?? null,
      input.partyKind ?? null,
      input.partyId ?? null,
      input.nextStatus,
      input.nextStatus === "APPROVED" ? input.identity.accountId : null,
      input.nextStatus === "APPROVED" ? input.identity.staffId : null,
      input.nextStatus === "APPROVED" ? input.now : null,
      input.now,
      pVersion + 1,
      pVersion,
    ],
  );
}

export class PostgresFinanceStore implements FinanceStore {
  private readonly pool: PgPool;
  constructor(pool: PgPool) {
    this.pool = pool;
  }

  async executeDocumentCommand(actor: ActorContext, command: FinanceDocumentCommand, now: string): Promise<FinanceDocumentCommandResult> {
    const hash = requestHash(command);
    return runTx(this.pool, async query => {
      const identity = await assertFinanceActor(query, actor);
      const replay = await checkIdempotency<FinanceDocumentCommandResult>(query, identity.accountId, command.requestKey, hash);
      if (replay) return replay;

      const operationId = randomUUID();

      if (command.action === "SAVE_DRAFT" || command.action === "SAVE_AND_APPROVE") {
        const v = command.values;
        await validateDocumentReferences(query, v);
        const total = formatMinorMoney(parsePositiveMoney(v.totalAmount));
        const discount = formatMinorMoney(parseNonNegativeMoney(v.discountAmount));
        const nextStatus: FinanceDocStatus = command.action === "SAVE_AND_APPROVE" ? "APPROVED" : "DRAFT";

        let docId: string;
        let docNumber: string;
        let oldVersion: number | null = null;
        let newVersion = 1;
        let beforeValues: unknown = null;
        let existingOriginKind: string | null = null;
        let existingSourceNumber: string | null = null;
        let historicalExpenseUnpaidMinor: bigint | null = null;

        if (command.id === null) {
          await assertFinanceActor(query, actor, true);
          docId = randomUUID();
          const seqRow = (await query(`SELECT nextval('naijue_erp.finance_document_number_seq')::bigint AS seq`)).rows[0]!;
          docNumber = formatFinanceDocumentNumber(v.docKind, v.businessDate, BigInt(String(seqRow.seq)));
          await query(
            `INSERT INTO naijue_erp.finance_document (
              id, number, doc_kind, business_date, status, party_kind, party_id, adjust_direction,
              scope_kind, hall_id, from_account_id, to_account_id, total_amount, discount_amount,
              note, origin_kind, created_by_account_id, created_by_staff_id,
              approved_by_account_id, approved_by_staff_id, created_at, updated_at, approved_at, version
            ) VALUES (
              $1::uuid,$2,$3,$4::date,$5,$6,$7::uuid,$8,$9,$10::uuid,$11::uuid,$12::uuid,$13::numeric,$14::numeric,
              $15,'NATIVE',$16::uuid,$17::uuid,$18::uuid,$19::uuid,$20::timestamptz,$20::timestamptz,$21::timestamptz,1
            )`,
            [
              docId, docNumber, v.docKind, v.businessDate, nextStatus, v.partyKind, v.partyId, v.adjustDirection,
              v.scopeKind, v.hallId, v.fromAccountId, v.toAccountId, total, discount,
              v.note, identity.accountId, identity.staffId,
              nextStatus === "APPROVED" ? identity.accountId : null,
              nextStatus === "APPROVED" ? identity.staffId : null,
              now,
              nextStatus === "APPROVED" ? now : null,
            ],
          );
        } else {
          docId = command.id;
          const existingRows = (await query(
            `SELECT * FROM naijue_erp.finance_document WHERE id = $1::uuid FOR UPDATE`,
            [docId],
          )).rows;
          await assertFinanceActor(query, actor, true);
          requireDomain(existingRows.length === 1, "FINANCE_NOT_FOUND", "单据不存在");
          const existing = existingRows[0]!;
          requireDomain(existing.doc_kind === v.docKind, "INVALID_FINANCE_INPUT", "不能更改已有单据的单据类型");
          requireDomain(existing.status === "DRAFT", "FINANCE_STATUS_CONFLICT", "仅草稿状态的单据可修改，已审核单据请先弃审");
          requireDomain(Number(existing.version) === command.expectedVersion, "VERSION_CONFLICT", "单据已被其他人修改，请刷新后再试");
          await assertNotPairedHistoricalCompanion(query, existing);
          existingOriginKind = String(existing.origin_kind);
          existingSourceNumber = existing.source_number ? String(existing.source_number) : null;
          const existingNum = String(existing.number);
          if (
            existingOriginKind === "TPLUS_HISTORY" &&
            (existingNum.endsWith("-CASH") || existingNum.endsWith("-PS") || /#CASH\d+$/.test(existingNum))
          ) {
            requireDomain(
              v.partyKind === existing.party_kind && v.partyId === existing.party_id,
              "INVALID_FINANCE_INPUT",
              existingNum.endsWith("-PS")
                ? "历史进货单挂账单不可更改往来单位（须与原进货单保持一致）"
                : "历史进货单现结单不可更改往来单位（须与原进货单保持一致）",
            );
          }
          if (v.docKind === "EXPENSE" || v.docKind === "OTHER_INCOME") {
            const totalMinor = parsePositiveMoney(v.totalAmount);
            const settleMinor = v.settlements.reduce((acc, s) => acc + parsePositiveMoney(s.amount), 0n);
            if (existing.origin_kind === "TPLUS_HISTORY") {
              requireDomain(settleMinor <= totalMinor, "INVALID_FINANCE_INPUT", "历史单据实结账户合计不能超过单据总金额");
              const pairedApRows = (await query(
                `SELECT id FROM naijue_erp.finance_document
                 WHERE number = $1 AND origin_kind = 'TPLUS_HISTORY' AND doc_kind = 'PARTY_ADJUST' AND source_number IS NOT DISTINCT FROM $2`,
                [`${String(existing.number)}-AP`, existingSourceNumber],
              )).rows;
              if (pairedApRows.length === 1) {
                historicalExpenseUnpaidMinor = totalMinor - settleMinor;
              } else {
                const prevSettleRow = (await query(
                  `SELECT COALESCE(SUM(amount), 0)::text AS settled FROM naijue_erp.finance_document_settlement WHERE document_id = $1::uuid`,
                  [docId],
                )).rows[0]!;
                const prevTotalMinor = parsePositiveMoney(String(existing.total_amount));
                const prevSettleMinor = parseNonNegativeMoney(String(prevSettleRow.settled));
                if (prevSettleMinor >= prevTotalMinor) {
                  requireDomain(
                    v.settlements.length >= 1 && settleMinor === totalMinor,
                    "INVALID_FINANCE_INPUT",
                    v.docKind === "EXPENSE"
                      ? "原已全额现结的历史费用单修改后实付合计必须等于费用总额"
                      : "原已全额现结的历史收入单修改后实收合计必须等于收入总额",
                  );
                }
              }
            } else {
              requireDomain(
                v.settlements.length >= 1 && settleMinor === totalMinor,
                "INVALID_FINANCE_INPUT",
                v.docKind === "EXPENSE" ? "费用明细合计、付款账户合计必须等于单据总金额" : "收入明细合计、收款账户合计必须等于单据总金额",
              );
            }
          }
          oldVersion = Number(existing.version);
          newVersion = oldVersion + 1;
          docNumber = String(existing.number);
          beforeValues = existing;

          await query(
            `UPDATE naijue_erp.finance_document SET
              business_date = $2::date, status = $3, party_kind = $4, party_id = $5::uuid, adjust_direction = $6,
              scope_kind = $7, hall_id = $8::uuid, from_account_id = $9::uuid, to_account_id = $10::uuid,
              total_amount = $11::numeric, discount_amount = $12::numeric, note = $13,
              approved_by_account_id = $14::uuid, approved_by_staff_id = $15::uuid,
              approved_at = $16::timestamptz, updated_at = $17::timestamptz, version = $18
             WHERE id = $1::uuid AND version = $19`,
            [
              docId, v.businessDate, nextStatus, v.partyKind, v.partyId, v.adjustDirection,
              v.scopeKind, v.hallId, v.fromAccountId, v.toAccountId,
              total, discount, v.note,
              nextStatus === "APPROVED" ? identity.accountId : null,
              nextStatus === "APPROVED" ? identity.staffId : null,
              nextStatus === "APPROVED" ? now : null,
              now, newVersion, oldVersion,
            ],
          );
          await query(`DELETE FROM naijue_erp.finance_document_line WHERE document_id = $1::uuid`, [docId]);
          await query(`DELETE FROM naijue_erp.finance_document_settlement WHERE document_id = $1::uuid`, [docId]);
        }

        for (let i = 0; i < v.lines.length; i++) {
          const line = v.lines[i]!;
          await query(
            `INSERT INTO naijue_erp.finance_document_line (id, document_id, line_no, category_id, amount, purpose)
             VALUES ($1::uuid,$2::uuid,$3,$4::uuid,$5::numeric,$6)`,
            [randomUUID(), docId, i + 1, line.categoryId, line.amount, line.purpose],
          );
        }

        for (let i = 0; i < v.settlements.length; i++) {
          const s = v.settlements[i]!;
          const accRows = (await query(`SELECT payment_method_id FROM naijue_erp.payment_account WHERE id = $1::uuid`, [s.paymentAccountId])).rows;
          requireDomain(accRows.length === 1, "FINANCE_REFERENCE_UNAVAILABLE", "所选资金账户不存在");
          const accountMethodId = accRows[0]?.payment_method_id ? String(accRows[0]!.payment_method_id) : null;
          requireDomain(
            s.paymentMethodId === null || s.paymentMethodId === accountMethodId,
            "INVALID_FINANCE_INPUT",
            "所选结算方式与资金账户不匹配",
          );
          await query(
            `INSERT INTO naijue_erp.finance_document_settlement (id, document_id, line_no, payment_account_id, payment_method_id, amount)
             VALUES ($1::uuid,$2::uuid,$3,$4::uuid,$5::uuid,$6::numeric)`,
            [randomUUID(), docId, i + 1, s.paymentAccountId, accountMethodId, s.amount],
          );
        }

        if (historicalExpenseUnpaidMinor !== null) {
          await syncPairedHistoricalCompanion(query, {
            pairedNumber: `${docNumber}-AP`,
            sourceNumber: existingSourceNumber,
            nextStatus,
            businessDate: v.businessDate,
            unpaidMinor: historicalExpenseUnpaidMinor,
            identity,
            now,
          });
        } else if (existingOriginKind === "TPLUS_HISTORY" && (v.docKind === "PAYMENT" || v.docKind === "RECEIPT")) {
          await syncPairedHistoricalCompanion(query, {
            pairedNumber: `${docNumber}-DR`,
            sourceNumber: existingSourceNumber,
            nextStatus,
            businessDate: v.businessDate,
            partyKind: v.partyKind,
            partyId: v.partyId,
            identity,
            now,
          });
        }
        if (existingOriginKind === "TPLUS_HISTORY" && v.docKind === "EXPENSE") {
          await syncPairedHistoricalCompanion(query, {
            pairedNumber: `${docNumber}-RF`,
            sourceNumber: existingSourceNumber,
            pairedDocKind: "RECEIPT",
            nextStatus,
            businessDate: v.businessDate,
            identity,
            now,
          });
        }
        if (existingOriginKind === "TPLUS_HISTORY" && (v.docKind === "PAYMENT" || v.docKind === "RECEIPT" || v.docKind === "EXPENSE" || v.docKind === "OTHER_INCOME" || v.docKind === "PARTY_ADJUST")) {
          await syncPairedHistoricalTransfers(query, {
            parentNumber: docNumber,
            sourceNumber: existingSourceNumber,
            nextStatus,
            businessDate: v.businessDate,
            identity,
            now,
          });
          if (v.docKind !== "EXPENSE") {
            await syncPairedHistoricalCompanion(query, {
              pairedNumber: `${docNumber}-EX`,
              sourceNumber: existingSourceNumber,
              pairedDocKind: "PAYMENT",
              nextStatus,
              businessDate: v.businessDate,
              partyKind: v.partyKind,
              partyId: v.partyId,
              identity,
              now,
            });
            await syncPairedHistoricalCompanion(query, {
              pairedNumber: `${docNumber}-IN`,
              sourceNumber: existingSourceNumber,
              pairedDocKind: "RECEIPT",
              nextStatus,
              businessDate: v.businessDate,
              partyKind: v.partyKind,
              partyId: v.partyId,
              identity,
              now,
            });
          }
        }

        const result: FinanceDocumentCommandResult = {
          operationId,
          documentId: docId,
          number: docNumber,
          status: nextStatus,
          version: newVersion,
        };
        await recordOperation(query, {
          operationId,
          actorAccountId: identity.accountId,
          requestKey: command.requestKey,
          hash,
          action: command.action,
          targetType: "FINANCE_DOCUMENT",
          targetId: docId,
          oldVersion,
          newVersion,
          beforeValues,
          afterValues: { ...v, status: nextStatus, version: newVersion },
          resultData: result,
          occurredAt: now,
        });
        return result;
      }

      // Lifecycle transitions: APPROVE, UNAPPROVE, VOID
      requireDomain(typeof command.id === "string", "INVALID_FINANCE_INPUT", "缺少单据标识");
      const targetDocId: string = command.id;
      const existingRows = (await query(
        `SELECT * FROM naijue_erp.finance_document WHERE id = $1::uuid FOR UPDATE`,
        [targetDocId],
      )).rows;
      await assertFinanceActor(query, actor, true);
      requireDomain(existingRows.length === 1, "FINANCE_NOT_FOUND", "单据不存在");
      const existing = existingRows[0]!;
      const oldVersion = Number(existing.version);
      requireDomain(oldVersion === command.expectedVersion, "VERSION_CONFLICT", "单据版本已变更，请刷新后再试");
      await assertNotPairedHistoricalCompanion(query, existing);

      let nextStatus: FinanceDocStatus;
      if (command.action === "APPROVE") {
        requireDomain(existing.status === "DRAFT", "FINANCE_STATUS_CONFLICT", "仅草稿单据可审核");
        nextStatus = "APPROVED";
      } else if (command.action === "UNAPPROVE") {
        // Explicitly allowed for BOTH NATIVE and TPLUS_HISTORY documents!
        requireDomain(existing.status === "APPROVED", "FINANCE_STATUS_CONFLICT", "仅已审核单据可弃审");
        nextStatus = "DRAFT";
      } else {
        requireDomain(existing.status === "DRAFT", "FINANCE_STATUS_CONFLICT", "仅草稿单据可作废，已审核单据请先弃审");
        nextStatus = "VOID";
      }

      const newVersion = oldVersion + 1;
      await query(
        `UPDATE naijue_erp.finance_document SET
          status = $2,
          approved_by_account_id = $3::uuid,
          approved_by_staff_id = $4::uuid,
          approved_at = $5::timestamptz,
          updated_at = $6::timestamptz,
          version = $7
         WHERE id = $1::uuid AND version = $8`,
        [
          command.id,
          nextStatus,
          nextStatus === "APPROVED" ? identity.accountId : null,
          nextStatus === "APPROVED" ? identity.staffId : null,
          nextStatus === "APPROVED" ? now : null,
          now,
          newVersion,
          oldVersion,
        ],
      );

      const targetSourceNumber = existing.source_number ? String(existing.source_number) : null;
      if (existing.origin_kind === "TPLUS_HISTORY" && (existing.doc_kind === "EXPENSE" || existing.doc_kind === "OTHER_INCOME")) {
        await syncPairedHistoricalCompanion(query, {
          pairedNumber: `${String(existing.number)}-AP`,
          sourceNumber: targetSourceNumber,
          nextStatus,
          identity,
          now,
        });
        if (existing.doc_kind === "EXPENSE") {
          await syncPairedHistoricalCompanion(query, {
            pairedNumber: `${String(existing.number)}-RF`,
            sourceNumber: targetSourceNumber,
            pairedDocKind: "RECEIPT",
            nextStatus,
            identity,
            now,
          });
        }
      } else if (existing.origin_kind === "TPLUS_HISTORY" && (existing.doc_kind === "PAYMENT" || existing.doc_kind === "RECEIPT")) {
        await syncPairedHistoricalCompanion(query, {
          pairedNumber: `${String(existing.number)}-DR`,
          sourceNumber: targetSourceNumber,
          nextStatus,
          identity,
          now,
        });
      }
      if (existing.origin_kind === "TPLUS_HISTORY" && (existing.doc_kind === "PAYMENT" || existing.doc_kind === "RECEIPT" || existing.doc_kind === "EXPENSE" || existing.doc_kind === "OTHER_INCOME" || existing.doc_kind === "PARTY_ADJUST")) {
        await syncPairedHistoricalTransfers(query, {
          parentNumber: String(existing.number),
          sourceNumber: targetSourceNumber,
          nextStatus,
          identity,
          now,
        });
        if (existing.doc_kind !== "EXPENSE") {
          await syncPairedHistoricalCompanion(query, {
            pairedNumber: `${String(existing.number)}-EX`,
            sourceNumber: targetSourceNumber,
            pairedDocKind: "PAYMENT",
            nextStatus,
            identity,
            now,
          });
          await syncPairedHistoricalCompanion(query, {
            pairedNumber: `${String(existing.number)}-IN`,
            sourceNumber: targetSourceNumber,
            pairedDocKind: "RECEIPT",
            nextStatus,
            identity,
            now,
          });
        }
      }

      const result: FinanceDocumentCommandResult = {
        operationId,
        documentId: targetDocId,
        number: String(existing.number),
        status: nextStatus,
        version: newVersion,
      };
      await recordOperation(query, {
        operationId,
        actorAccountId: identity.accountId,
        requestKey: command.requestKey,
        hash,
        action: command.action,
        targetType: "FINANCE_DOCUMENT",
        targetId: targetDocId,
        oldVersion,
        newVersion,
        beforeValues: { status: existing.status, originKind: existing.origin_kind, version: oldVersion },
        afterValues: { status: nextStatus, originKind: existing.origin_kind, version: newVersion },
        resultData: result,
        occurredAt: now,
      });
      return result;
    });
  }

  async executeOtherPartyCommand(actor: ActorContext, command: OtherPartyCommand, now: string): Promise<OtherPartyCommandResult> {
    const hash = requestHash(command);
    return runTx(this.pool, async query => {
      const identity = await assertFinanceActor(query, actor);
      const replay = await checkIdempotency<OtherPartyCommandResult>(query, identity.accountId, command.requestKey, hash);
      if (replay) return replay;

      const operationId = randomUUID();
      if (command.action === "CREATE") {
        await assertFinanceActor(query, actor, true);
        const partyId = randomUUID();
        let code = command.code ?? "";
        if (command.code) {
          try {
            await query(
              `INSERT INTO naijue_erp.other_party (id, code, name, category, enabled, version, created_at, updated_at)
               VALUES ($1::uuid,$2,$3,$4,$5,1,$6::timestamptz,$6::timestamptz)`,
              [partyId, code, command.name, command.category, command.enabled, now],
            );
          } catch (err) {
            if ((err as { code?: string }).code === "23505") {
              throw new DomainError("FINANCE_CONFLICT", "其他往来编码已存在，请换一个编码");
            }
            throw err;
          }
        } else {
          let inserted = false;
          for (let attempt = 0; attempt < 10_000; attempt++) {
            const seqRow = (await query(`SELECT nextval('naijue_erp.other_party_code_sequence')::bigint AS seq`)).rows[0]!;
            code = `WL-${String(seqRow.seq).padStart(4, "0")}`;
            const ins = await query(
              `INSERT INTO naijue_erp.other_party (id, code, name, category, enabled, version, created_at, updated_at)
               VALUES ($1::uuid,$2,$3,$4,$5,1,$6::timestamptz,$6::timestamptz)
               ON CONFLICT (code) DO NOTHING RETURNING id`,
              [partyId, code, command.name, command.category, command.enabled, now],
            );
            if (ins.rows.length === 1) {
              inserted = true;
              break;
            }
          }
          requireDomain(inserted, "FINANCE_CONFLICT", "无法自动分配可用的其他往来编码，请手工输入");
        }
        const result: OtherPartyCommandResult = { operationId, partyId, code, version: 1 };
        await recordOperation(query, {
          operationId, actorAccountId: identity.accountId, requestKey: command.requestKey, hash,
          action: "CREATE", targetType: "OTHER_PARTY", targetId: partyId,
          oldVersion: null, newVersion: 1, beforeValues: null,
          afterValues: { code, name: command.name, category: command.category, enabled: command.enabled, version: 1 },
          resultData: result, occurredAt: now,
        });
        return result;
      }

      const existingRows = (await query(`SELECT * FROM naijue_erp.other_party WHERE id = $1::uuid FOR UPDATE`, [command.id])).rows;
      await assertFinanceActor(query, actor, true);
      requireDomain(existingRows.length === 1, "FINANCE_NOT_FOUND", "其他往来记录不存在");
      const existing = existingRows[0]!;
      const oldVersion = Number(existing.version);
      requireDomain(oldVersion === command.expectedVersion, "VERSION_CONFLICT", "往来记录已被修改，请刷新重试");
      const newVersion = oldVersion + 1;

      const nextName = command.action === "EDIT" ? command.name : String(existing.name);
      const nextCategory = command.action === "EDIT" ? command.category : String(existing.category);
      const nextEnabled = command.action === "EDIT" ? command.enabled : command.action === "RESTORE";

      await query(
        `UPDATE naijue_erp.other_party SET name = $2, category = $3, enabled = $4, version = $5, updated_at = $6::timestamptz
         WHERE id = $1::uuid AND version = $7`,
        [command.id, nextName, nextCategory, nextEnabled, newVersion, now, oldVersion],
      );
      const result: OtherPartyCommandResult = { operationId, partyId: command.id, code: String(existing.code), version: newVersion };
      await recordOperation(query, {
        operationId, actorAccountId: identity.accountId, requestKey: command.requestKey, hash,
        action: command.action, targetType: "OTHER_PARTY", targetId: command.id,
        oldVersion, newVersion, beforeValues: existing,
        afterValues: { name: nextName, category: nextCategory, enabled: nextEnabled, version: newVersion },
        resultData: result, occurredAt: now,
      });
      return result;
    });
  }

  async executeCategoryCommand(actor: ActorContext, command: FinanceCategoryCommand, now: string): Promise<FinanceCategoryCommandResult> {
    const hash = requestHash(command);
    return runTx(this.pool, async query => {
      const identity = await assertFinanceActor(query, actor);
      const replay = await checkIdempotency<FinanceCategoryCommandResult>(query, identity.accountId, command.requestKey, hash);
      if (replay) return replay;

      const operationId = randomUUID();
      if (command.action === "CREATE") {
        await assertFinanceActor(query, actor, true);
        const categoryId = randomUUID();
        if (command.parentId) {
          const pRows = (await query(`SELECT id, kind FROM naijue_erp.finance_category WHERE id = $1::uuid`, [command.parentId])).rows;
          requireDomain(pRows.length === 1 && pRows[0]!.kind === command.kind, "FINANCE_REFERENCE_UNAVAILABLE", "上级分类不存在或性质不一致");
        }
        try {
          await query(
            `INSERT INTO naijue_erp.finance_category (id, kind, code, name, parent_id, stat_group, is_leaf, enabled, version)
             VALUES ($1::uuid,$2,$3,$4,$5::uuid,$6,true,$7,1)`,
            [categoryId, command.kind, command.code, command.name, command.parentId, command.statGroup, command.enabled],
          );
          if (command.parentId) {
            await query(`UPDATE naijue_erp.finance_category SET is_leaf = false WHERE id = $1::uuid`, [command.parentId]);
          }
        } catch (err) {
          if ((err as { code?: string }).code === "23505") {
            throw new DomainError("FINANCE_CONFLICT", "该项目编码已存在");
          }
          throw err;
        }
        const result: FinanceCategoryCommandResult = { operationId, categoryId, version: 1 };
        await recordOperation(query, {
          operationId, actorAccountId: identity.accountId, requestKey: command.requestKey, hash,
          action: "CREATE", targetType: "FINANCE_CATEGORY", targetId: categoryId,
          oldVersion: null, newVersion: 1, beforeValues: null,
          afterValues: { kind: command.kind, code: command.code, name: command.name, statGroup: command.statGroup, enabled: command.enabled, version: 1 },
          resultData: result, occurredAt: now,
        });
        return result;
      }

      const existingRows = (await query(`SELECT * FROM naijue_erp.finance_category WHERE id = $1::uuid FOR UPDATE`, [command.id])).rows;
      await assertFinanceActor(query, actor, true);
      requireDomain(existingRows.length === 1, "FINANCE_NOT_FOUND", "收支项目不存在");
      const existing = existingRows[0]!;
      const oldVersion = Number(existing.version);
      requireDomain(oldVersion === command.expectedVersion, "VERSION_CONFLICT", "收支项目版本已变更，请刷新重试");
      const newVersion = oldVersion + 1;

      const nextName = command.action === "EDIT" ? command.name : String(existing.name);
      const nextGroup = command.action === "EDIT" ? command.statGroup : String(existing.stat_group);
      const nextEnabled = command.action === "EDIT" ? command.enabled : command.action === "RESTORE";
      if (command.action === "EDIT") {
        if (existing.kind === "EXPENSE") {
          requireDomain(nextGroup !== "INCOME_OTHER", "INVALID_FINANCE_INPUT", "费用支出项目不能归入其他收入统计分组");
        } else {
          requireDomain(nextGroup === "INCOME_OTHER", "INVALID_FINANCE_INPUT", "其他收入项目只能归入其他收入统计分组");
        }
      }

      await query(
        `UPDATE naijue_erp.finance_category SET name = $2, stat_group = $3, enabled = $4, version = $5
         WHERE id = $1::uuid AND version = $6`,
        [command.id, nextName, nextGroup, nextEnabled, newVersion, oldVersion],
      );
      const result: FinanceCategoryCommandResult = { operationId, categoryId: command.id, version: newVersion };
      await recordOperation(query, {
        operationId, actorAccountId: identity.accountId, requestKey: command.requestKey, hash,
        action: command.action, targetType: "FINANCE_CATEGORY", targetId: command.id,
        oldVersion, newVersion, beforeValues: existing,
        afterValues: { name: nextName, statGroup: nextGroup, enabled: nextEnabled, version: newVersion },
        resultData: result, occurredAt: now,
      });
      return result;
    });
  }
}
