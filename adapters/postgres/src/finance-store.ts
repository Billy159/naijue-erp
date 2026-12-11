import { randomUUID } from "node:crypto";
import { DomainError, requireDomain } from "../../../packages/domain/src/errors.ts";
import { hasAnyStaffRole, hasStaffRole, tryNormalizeStaffRoles } from "../../../packages/domain/src/roles.ts";
import {
  FINANCE_DOC_PREFIX,
  formatFinanceDocumentNumber,
  formatMinorMoney,
  parseNonNegativeMoney,
  parseNonZeroMoney,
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
} from "../../../packages/application/src/finance-ports.ts";
import type { PgPool, PgQuery } from "./pg-transactions.ts";

export async function assertFinanceActor(query: PgQuery, actor: ActorContext, lock = false): Promise<FinanceActorIdentity> {
  const rows = (await query(
    `/* finance:identity */ SELECT a.id AS account_id, a.staff_id, a.login_enabled, s.name AS staff_name, s.role, s.roles, s.employment_status, s.hall_id, h.enabled AS hall_enabled
     FROM naijue_erp.user_account a
     JOIN naijue_erp.staff s ON s.id = a.staff_id
     LEFT JOIN naijue_erp.hall h ON h.id = s.hall_id
     WHERE a.id = $1::uuid${lock ? " FOR SHARE OF a, s" : " LIMIT 2"}`,
    [actor.accountId],
  )).rows;
  if (rows.length !== 1) throw new DomainError("FORBIDDEN", "当前账号无权访问财务模块");
  const row = rows[0]!;
  const roles = tryNormalizeStaffRoles(row.roles) ?? tryNormalizeStaffRoles([row.role]);
  const subject = { role: String(row.role), roles: roles ?? undefined };
  if (
    row.account_id !== actor.accountId
    || row.login_enabled !== true
    || row.employment_status !== "在职"
    || !hasAnyStaffRole(subject, "ADMIN", "FINANCE")
    || (row.hall_id !== null && row.hall_enabled !== true)
  ) {
    throw new DomainError("FORBIDDEN", "当前账号角色无权访问财务模块");
  }
  return Object.freeze({
    accountId: String(row.account_id),
    staffId: String(row.staff_id),
    staffName: String(row.staff_name),
    role: hasStaffRole(subject, "ADMIN") ? "ADMIN" : "FINANCE",
    canViewPurchase: hasAnyStaffRole(subject, "ADMIN", "WAREHOUSE"),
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

interface RetainedFinanceReferences {
  readonly partyKey: string | null;
  readonly hallId: string | null;
  readonly accountIds: ReadonlySet<string>;
  readonly categoryIds: ReadonlySet<string>;
  readonly categoryCounts: ReadonlyMap<string, number>;
}

const CUSTOMER_CREDIT_DOC_KINDS = new Set(["PAYMENT", "RECEIPT", "PARTY_ADJUST", "EXPENSE"]);

function collectCustomerCreditPartyId(status: unknown, docKind: unknown, partyKind: unknown, partyId: unknown): string | null {
  if (status !== "APPROVED" || partyKind !== "CUSTOMER" || typeof partyId !== "string" || !partyId) return null;
  return CUSTOMER_CREDIT_DOC_KINDS.has(String(docKind)) ? partyId : null;
}

async function lockCustomerCreditParties(
  query: PgQuery,
  partyIds: readonly (string | null)[],
  alreadyLocked?: Set<string>,
): Promise<void> {
  const ordered = [...new Set(
    partyIds
      .filter((id): id is string => typeof id === "string" && id.trim().length > 0)
      .map(id => id.trim().toLowerCase()),
  )]
    .filter(cid => !alreadyLocked?.has(cid))
    .sort();
  for (const cid of ordered) {
    await query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`naijue:customer-credit:${cid}`]);
    alreadyLocked?.add(cid);
  }
}

async function validateDocumentReferences(
  query: PgQuery,
  values: FinanceDocumentDraftValues,
  retained?: RetainedFinanceReferences,
): Promise<void> {
  if (values.partyKind && values.partyId) {
    const table = values.partyKind === "SUPPLIER" ? "supplier" : "customer";
    const rows = (await query(`SELECT id, enabled FROM naijue_erp.${table} WHERE id = $1::uuid`, [values.partyId])).rows;
    requireDomain(rows.length === 1, "FINANCE_REFERENCE_UNAVAILABLE", "所选往来单位不存在");
    requireDomain(
      rows[0]!.enabled !== false || retained?.partyKey === `${values.partyKind}:${values.partyId}`,
      "FINANCE_REFERENCE_UNAVAILABLE",
      "所选往来单位已停用",
    );
  }
  if (values.hallId) {
    const rows = (await query(`SELECT id, enabled FROM naijue_erp.hall WHERE id = $1::uuid`, [values.hallId])).rows;
    requireDomain(rows.length === 1, "FINANCE_REFERENCE_UNAVAILABLE", "所选营业厅不存在");
    requireDomain(
      rows[0]!.enabled !== false || retained?.hallId === values.hallId,
      "FINANCE_REFERENCE_UNAVAILABLE",
      "所选营业厅已停用",
    );
  }
  const accountIds = new Set<string>();
  if (values.fromAccountId) accountIds.add(values.fromAccountId);
  if (values.toAccountId) accountIds.add(values.toAccountId);
  for (const s of values.settlements) accountIds.add(s.paymentAccountId);
  if (accountIds.size > 0) {
    const ids = [...accountIds];
    const rows = (await query(`SELECT id, enabled FROM naijue_erp.payment_account WHERE id = ANY($1::uuid[])`, [ids])).rows;
    requireDomain(rows.length === ids.length, "FINANCE_REFERENCE_UNAVAILABLE", "所选资金账户不存在");
    requireDomain(
      rows.every(r => r.enabled !== false || Boolean(retained?.accountIds.has(String(r.id)))),
      "FINANCE_REFERENCE_UNAVAILABLE",
      "所选资金账户已停用",
    );
  }
  if (values.lines.length > 0) {
    const catIds = [...new Set(values.lines.map(l => l.categoryId))];
    const expectedKind = values.docKind === "EXPENSE" ? "EXPENSE" : "INCOME";
    const rows = (await query(
      `SELECT id, kind, enabled, is_leaf FROM naijue_erp.finance_category WHERE id = ANY($1::uuid[]) ORDER BY id ASC FOR SHARE`,
      [catIds],
    )).rows;
    requireDomain(
      rows.length === catIds.length && rows.every(r => r.kind === expectedKind),
      "FINANCE_REFERENCE_UNAVAILABLE",
      expectedKind === "EXPENSE" ? "所选费用项目不存在或类型不匹配" : "所选收入项目不存在或类型不匹配",
    );
    const nextCatCounts = new Map<string, number>();
    for (const l of values.lines) {
      nextCatCounts.set(l.categoryId, (nextCatCounts.get(l.categoryId) ?? 0) + 1);
    }
    requireDomain(
      rows.every(r => r.is_leaf !== false || (nextCatCounts.get(String(r.id)) ?? 0) <= (retained?.categoryCounts.get(String(r.id)) ?? 0)),
      "FINANCE_REFERENCE_UNAVAILABLE",
      "不能选择包含下级明细的父级收支项目",
    );
    requireDomain(
      rows.every(r => r.enabled !== false || (nextCatCounts.get(String(r.id)) ?? 0) <= (retained?.categoryCounts.get(String(r.id)) ?? 0)),
      "FINANCE_REFERENCE_UNAVAILABLE",
      expectedKind === "EXPENSE" ? "所选费用项目已停用" : "所选收入项目已停用",
    );
  }
}

function isFinanceDocumentNumberConflict(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const pgError = error as { code?: unknown; constraint?: unknown };
  return pgError.code === "23505" && pgError.constraint === "finance_document_number_key";
}

async function resolveTransferMethodIds(
  query: PgQuery,
  v: FinanceDocumentDraftValues,
  existing?: {
    from_account_id?: unknown;
    to_account_id?: unknown;
    from_payment_method_id?: unknown;
    to_payment_method_id?: unknown;
  },
): Promise<{ fromPaymentMethodId: string | null; toPaymentMethodId: string | null }> {
  if (v.docKind !== "ACCOUNT_TRANSFER" || !v.fromAccountId || !v.toAccountId) {
    return { fromPaymentMethodId: null, toPaymentMethodId: null };
  }
  const existingFromId = existing?.from_account_id ? String(existing.from_account_id) : null;
  const existingToId = existing?.to_account_id ? String(existing.to_account_id) : null;
  const keptFromMethod = existingFromId === v.fromAccountId && existing?.from_payment_method_id ? String(existing.from_payment_method_id) : null;
  const keptToMethod = existingToId === v.toAccountId && existing?.to_payment_method_id ? String(existing.to_payment_method_id) : null;
  const missingIds = [
    ...(keptFromMethod ? [] : [v.fromAccountId]),
    ...(keptToMethod ? [] : [v.toAccountId]),
  ];
  const accMethodMap = new Map<string, string | null>();
  if (missingIds.length > 0) {
    const rows = (await query(
      `SELECT id, payment_method_id FROM naijue_erp.payment_account WHERE id = ANY($1::uuid[])`,
      [[...new Set(missingIds)]],
    )).rows;
    for (const r of rows) {
      accMethodMap.set(String(r.id), r.payment_method_id ? String(r.payment_method_id) : null);
    }
  }
  return {
    fromPaymentMethodId: keptFromMethod ?? accMethodMap.get(v.fromAccountId) ?? null,
    toPaymentMethodId: keptToMethod ?? accMethodMap.get(v.toAccountId) ?? null,
  };
}

async function insertNewFinanceDocument(
  query: PgQuery,
  input: {
    readonly docId: string;
    readonly values: FinanceDocumentDraftValues;
    readonly targetStatus: FinanceDocStatus;
    readonly totalStr: string;
    readonly discountStr: string;
    readonly fromPaymentMethodId: string | null;
    readonly toPaymentMethodId: string | null;
    readonly identity: FinanceActorIdentity;
    readonly now: string;
  },
): Promise<string> {
  const { docId, values: v, targetStatus, totalStr, discountStr, fromPaymentMethodId, toPaymentMethodId, identity, now } = input;
  for (let attempt = 0; attempt < 5; attempt++) {
    const seqRow = (await query(`SELECT nextval('naijue_erp.finance_document_number_seq')::bigint AS seq`)).rows[0]!;
    const seq = BigInt(String(seqRow.seq));
    const docNumber = formatFinanceDocumentNumber(v.docKind, v.businessDate, seq);
    await query("SAVEPOINT finance_doc_insert_num");
    try {
      await query(
        `INSERT INTO naijue_erp.finance_document (
          id, number, doc_kind, business_date, status, party_kind, party_id, adjust_direction,
          scope_kind, hall_id, from_account_id, to_account_id, from_payment_method_id, to_payment_method_id, total_amount, discount_amount,
          exclude_from_profit, include_in_profit, note, origin_kind, created_by_account_id, created_by_staff_id,
          approved_by_account_id, approved_by_staff_id, created_at, updated_at, approved_at, version
        ) VALUES (
          $1::uuid,$2,$3,$4::date,$5,$6,$7::uuid,$8,$9,$10::uuid,$11::uuid,$12::uuid,$13::uuid,$14::uuid,$15::numeric,$16::numeric,
          $17,$25,$18,'NATIVE',$19::uuid,$20::uuid,$21::uuid,$22::uuid,$23::timestamptz,$23::timestamptz,$24::timestamptz,1
        )`,
        [
          docId, docNumber, v.docKind, v.businessDate, targetStatus,
          v.partyKind, v.partyId, v.adjustDirection,
          v.scopeKind, v.hallId, v.fromAccountId, v.toAccountId, fromPaymentMethodId, toPaymentMethodId,
          totalStr, discountStr, Boolean(v.excludeFromProfit), v.note,
          identity.accountId, identity.staffId,
          targetStatus === "APPROVED" ? identity.accountId : null,
          targetStatus === "APPROVED" ? identity.staffId : null,
          now,
          targetStatus === "APPROVED" ? now : null,
          v.docKind === "PARTY_ADJUST" ? Boolean(v.includeInProfit) : false,
        ],
      );
      await query("RELEASE SAVEPOINT finance_doc_insert_num");
      return docNumber;
    } catch (error) {
      if (!isFinanceDocumentNumberConflict(error) || attempt >= 4) {
        throw error;
      }
      await query("ROLLBACK TO SAVEPOINT finance_doc_insert_num");
      await query("RELEASE SAVEPOINT finance_doc_insert_num");
      // Advance sequence monotonically via nextval (never setval) so concurrent callers
      // that invoke nextval without this advisory lock can never have their sequence rewound.
      const maxRow = (await query(
        `SELECT COALESCE(MAX(substring(number FROM '([0-9]+)$')::bigint), 0)::bigint AS max_tail
           FROM naijue_erp.finance_document
          WHERE number ~ '^[A-Z]+-[0-9]{4}-[0-9]{2}-[0-9]+$'`,
      )).rows[0];
      const maxTail = BigInt(String(maxRow?.max_tail ?? "0"));
      let remaining = maxTail > seq ? maxTail - seq : 0n;
      while (remaining > 0n) {
        const steps = remaining > 50000n ? 50000 : Number(remaining);
        await query(
          `SELECT nextval('naijue_erp.finance_document_number_seq') FROM generate_series(1, $1::int)`,
          [steps],
        );
        remaining -= BigInt(steps);
      }
    }
  }
  throw new Error("Failed to allocate unique finance document number");
}

export class PostgresFinanceStore implements FinanceStore {
  private readonly pool: PgPool;
  constructor(pool: PgPool) {
    this.pool = pool;
  }

  async executeDocumentCommand(
    actor: ActorContext,
    command: FinanceDocumentCommand,
    now: string,
  ): Promise<FinanceDocumentCommandResult> {
    const hash = requestHash(command);
    return runTx(this.pool, async query => {
      const identity = await assertFinanceActor(query, actor, true);
      const cached = await checkIdempotency<FinanceDocumentCommandResult>(query, identity.accountId, command.requestKey, hash);
      if (cached) return cached;

      const operationId = randomUUID();

      if (command.action === "SAVE_DRAFT" || command.action === "SAVE_AND_APPROVE") {
        const v = command.values;
        const targetStatus: FinanceDocStatus = command.action === "SAVE_AND_APPROVE" ? "APPROVED" : "DRAFT";
        const totalStr = formatMinorMoney(parseNonZeroMoney(v.totalAmount));
        const discountStr = formatMinorMoney(parseNonNegativeMoney(v.discountAmount));

        let docId = command.id;
        let docNumber = "";
        let oldVersion: number | null = null;
        let newVersion = 1;
        let beforeValues: unknown = null;
        const priorSettlementMethods = new Map<string, Set<string>>();

        if (docId === null) {
          await validateDocumentReferences(query, v);
          await lockCustomerCreditParties(query, [
            collectCustomerCreditPartyId(targetStatus, v.docKind, v.partyKind, v.partyId),
          ]);
          const { fromPaymentMethodId, toPaymentMethodId } = await resolveTransferMethodIds(query, v);
          docId = randomUUID();
          docNumber = await insertNewFinanceDocument(query, {
            docId,
            values: v,
            targetStatus,
            totalStr,
            discountStr,
            fromPaymentMethodId,
            toPaymentMethodId,
            identity,
            now,
          });
        } else {
          const lockedCredit = new Set<string>();
          const peekRows = (await query(
            `SELECT status, doc_kind, party_kind, party_id, source_number FROM naijue_erp.finance_document WHERE id = $1::uuid`,
            [docId],
          )).rows;
          if (peekRows.length === 1) {
            const peek = peekRows[0]!;
            const isMultiOrLinked = Boolean(peek.source_number) || (peek.party_id ? String(peek.party_id) : null) !== (v.partyId ?? null);
            if (isMultiOrLinked) {
              await query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", ["naijue:customer-credit-multi"]);
            }
            const discPartyIds: (string | null)[] = [];
            if (peek.source_number && (peek.doc_kind === "PAYMENT" || peek.doc_kind === "RECEIPT")) {
              const discRows = (await query(
                `SELECT status, doc_kind, party_kind, party_id FROM naijue_erp.finance_document WHERE source_number = $1 AND doc_kind = 'PARTY_ADJUST' AND status <> 'VOID'`,
                [`${String(peek.source_number)}:DISC`],
              )).rows;
              for (const dr of discRows) {
                discPartyIds.push(collectCustomerCreditPartyId(dr.status, dr.doc_kind, dr.party_kind, dr.party_id ? String(dr.party_id) : null));
              }
            }
            await lockCustomerCreditParties(query, [
              collectCustomerCreditPartyId(peek.status, peek.doc_kind, peek.party_kind, peek.party_id ? String(peek.party_id) : null),
              collectCustomerCreditPartyId(targetStatus, v.docKind, v.partyKind, v.partyId),
              ...discPartyIds,
            ], lockedCredit);
          }
          const existingRows = (await query(
            `SELECT * FROM naijue_erp.finance_document WHERE id = $1::uuid FOR UPDATE`,
            [docId],
          )).rows;
          requireDomain(existingRows.length === 1, "FINANCE_NOT_FOUND", "单据不存在");
          const existing = existingRows[0]!;
          requireDomain(existing.status !== "VOID", "FINANCE_STATUS_CONFLICT", "已作废单据不能修改");
          if (targetStatus === "DRAFT") {
            requireDomain(existing.status === "DRAFT", "FINANCE_STATUS_CONFLICT", "已入账单据不能退回草稿，请直接保存修改");
          }
          const existingKind = String(existing.doc_kind) as FinanceDocKind;
          requireDomain(
            FINANCE_DOC_PREFIX[existingKind] === FINANCE_DOC_PREFIX[v.docKind],
            "FINANCE_STATUS_CONFLICT",
            "不能跨单据大类修改单据类型",
          );
          requireDomain(Number(existing.version) === command.expectedVersion, "VERSION_CONFLICT", "单据已被他人修改，请刷新后重试");

          oldVersion = Number(existing.version);
          newVersion = oldVersion + 1;
          docNumber = String(existing.number);
          const beforeLines = (await query(
            `SELECT line_no, category_id, amount::text, purpose FROM naijue_erp.finance_document_line WHERE document_id = $1::uuid ORDER BY line_no`,
            [docId],
          )).rows;
          const beforeSettlements = (await query(
            `SELECT line_no, payment_account_id, payment_method_id, amount::text FROM naijue_erp.finance_document_settlement WHERE document_id = $1::uuid ORDER BY line_no`,
            [docId],
          )).rows;
          for (const bs of beforeSettlements) {
            if (bs.payment_account_id && bs.payment_method_id) {
              const accId = String(bs.payment_account_id);
              const set = priorSettlementMethods.get(accId) ?? new Set<string>();
              set.add(String(bs.payment_method_id));
              priorSettlementMethods.set(accId, set);
            }
          }
          const beforeCatCounts = new Map<string, number>();
          for (const l of beforeLines) {
            const cid = String(l.category_id);
            beforeCatCounts.set(cid, (beforeCatCounts.get(cid) ?? 0) + 1);
          }
          await validateDocumentReferences(query, v, {
            partyKey: existing.party_kind && existing.party_id ? `${String(existing.party_kind)}:${String(existing.party_id)}` : null,
            hallId: existing.hall_id ? String(existing.hall_id) : null,
            accountIds: new Set<string>([
              ...(existing.from_account_id ? [String(existing.from_account_id)] : []),
              ...(existing.to_account_id ? [String(existing.to_account_id)] : []),
              ...beforeSettlements.map(s => String(s.payment_account_id)),
            ]),
            categoryIds: new Set<string>(beforeLines.map(l => String(l.category_id))),
            categoryCounts: beforeCatCounts,
          });
          await lockCustomerCreditParties(query, [
            collectCustomerCreditPartyId(existing.status, existing.doc_kind, existing.party_kind, existing.party_id ? String(existing.party_id) : null),
            collectCustomerCreditPartyId(targetStatus, v.docKind, v.partyKind, v.partyId),
          ], lockedCredit);
          beforeValues = { header: existing, lines: beforeLines, settlements: beforeSettlements };
          const { fromPaymentMethodId, toPaymentMethodId } = await resolveTransferMethodIds(query, v, existing);

          await query(
            `UPDATE naijue_erp.finance_document SET
              doc_kind = $2, business_date = $3::date, status = $4,
              party_kind = $5, party_id = $6::uuid, adjust_direction = $7,
              scope_kind = $8, hall_id = $9::uuid, from_account_id = $10::uuid, to_account_id = $11::uuid,
              from_payment_method_id = $21::uuid, to_payment_method_id = $22::uuid,
              total_amount = $12::numeric, discount_amount = $13::numeric,
              exclude_from_profit = $14, include_in_profit = $23, note = $15,
              approved_by_account_id = $16::uuid, approved_by_staff_id = $17::uuid,
              approved_at = $18::timestamptz, updated_at = $19::timestamptz, version = $20
            WHERE id = $1::uuid`,
            [
              docId, v.docKind, v.businessDate, targetStatus,
              v.partyKind, v.partyId, v.adjustDirection,
              v.scopeKind, v.hallId, v.fromAccountId, v.toAccountId,
              totalStr, discountStr, Boolean(v.excludeFromProfit), v.note,
              targetStatus === "APPROVED" ? identity.accountId : null,
              targetStatus === "APPROVED" ? identity.staffId : null,
              targetStatus === "APPROVED" ? now : null,
              now, newVersion, fromPaymentMethodId, toPaymentMethodId,
              v.docKind === "PARTY_ADJUST" ? Boolean(v.includeInProfit) : false,
            ],
          );
          await query(`DELETE FROM naijue_erp.finance_document_line WHERE document_id = $1::uuid`, [docId]);
          await query(`DELETE FROM naijue_erp.finance_document_settlement WHERE document_id = $1::uuid`, [docId]);
          if (existing.source_number && (existingKind === "PAYMENT" || existingKind === "RECEIPT")) {
            const pairedSource = `${String(existing.source_number)}:DISC`;
            const hasNativeDiscount = parseNonNegativeMoney(v.discountAmount) !== 0n;
            if ((v.docKind !== "PAYMENT" && v.docKind !== "RECEIPT") || hasNativeDiscount) {
              await query(
                `UPDATE naijue_erp.finance_document
                 SET status = 'VOID', updated_at = $2::timestamptz, version = version + 1
                 WHERE source_number = $1 AND doc_kind = 'PARTY_ADJUST' AND status <> 'VOID'`,
                [pairedSource, now],
              );
            } else {
              await query(
                `UPDATE naijue_erp.finance_document
                 SET business_date = $2::date, party_kind = $3, party_id = $4::uuid, updated_at = $5::timestamptz, version = version + 1
                 WHERE source_number = $1 AND doc_kind = 'PARTY_ADJUST' AND status <> 'VOID'
                   AND (business_date IS DISTINCT FROM $2::date OR party_kind IS DISTINCT FROM $3 OR party_id IS DISTINCT FROM $4::uuid)`,
                [pairedSource, v.businessDate, v.partyKind, v.partyId, now],
              );
            }
          }
        }

        for (let i = 0; i < v.lines.length; i++) {
          const line = v.lines[i]!;
          await query(
            `INSERT INTO naijue_erp.finance_document_line (id, document_id, line_no, category_id, amount, purpose)
             VALUES ($1::uuid,$2::uuid,$3,$4::uuid,$5::numeric,$6)`,
            [randomUUID(), docId, i + 1, line.categoryId, line.amount, line.purpose],
          );
        }

        if (v.settlements.length > 0) {
          const accIds = [...new Set(v.settlements.map(s => s.paymentAccountId))];
          const accMethodRows = (await query(
            `SELECT id, payment_method_id FROM naijue_erp.payment_account WHERE id = ANY($1::uuid[])`,
            [accIds],
          )).rows;
          const accMethodMap = new Map(accMethodRows.map(r => [String(r.id), r.payment_method_id ? String(r.payment_method_id) : null]));
          for (let i = 0; i < v.settlements.length; i++) {
            const s = v.settlements[i]!;
            const boundMethodId = accMethodMap.get(s.paymentAccountId) ?? null;
            const isRetainedMethod = Boolean(s.paymentMethodId && priorSettlementMethods.get(s.paymentAccountId)?.has(s.paymentMethodId));
            if (s.paymentMethodId && boundMethodId && s.paymentMethodId !== boundMethodId && !isRetainedMethod) {
              throw new DomainError("INVALID_FINANCE_INPUT", "结算方式与所选资金账户绑定的收付款方式不一致");
            }
            await query(
              `INSERT INTO naijue_erp.finance_document_settlement (id, document_id, line_no, payment_account_id, payment_method_id, amount)
               VALUES ($1::uuid,$2::uuid,$3,$4::uuid,$5::uuid,$6::numeric)`,
              [randomUUID(), docId, i + 1, s.paymentAccountId, isRetainedMethod ? s.paymentMethodId! : (boundMethodId ?? s.paymentMethodId ?? null), s.amount],
            );
          }
        }

        const result: FinanceDocumentCommandResult = {
          operationId,
          documentId: docId,
          number: docNumber,
          status: targetStatus,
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
          afterValues: { number: docNumber, status: targetStatus, values: v },
          resultData: result,
          occurredAt: now,
        });
        return result;
      }

      // APPROVE (draft -> posted) or VOID (draft or posted -> void)
      const lockedTransitionCredit = new Set<string>();
      const peekTransitionRows = (await query(
        `SELECT status, doc_kind, party_kind, party_id, source_number FROM naijue_erp.finance_document WHERE id = $1::uuid`,
        [command.id],
      )).rows;
      if (peekTransitionRows.length === 1) {
        const peek = peekTransitionRows[0]!;
        if (peek.source_number) {
          await query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", ["naijue:customer-credit-multi"]);
        }
        const targetNext = command.action === "APPROVE" ? "APPROVED" : "VOID";
        const discPartyIds: (string | null)[] = [];
        if (command.action === "VOID" && peek.source_number && (peek.doc_kind === "PAYMENT" || peek.doc_kind === "RECEIPT")) {
          const discRows = (await query(
            `SELECT status, doc_kind, party_kind, party_id FROM naijue_erp.finance_document WHERE source_number = $1 AND doc_kind = 'PARTY_ADJUST' AND status <> 'VOID'`,
            [`${String(peek.source_number)}:DISC`],
          )).rows;
          for (const dr of discRows) {
            discPartyIds.push(collectCustomerCreditPartyId(dr.status, dr.doc_kind, dr.party_kind, dr.party_id ? String(dr.party_id) : null));
          }
        }
        await lockCustomerCreditParties(query, [
          collectCustomerCreditPartyId(peek.status, peek.doc_kind, peek.party_kind, peek.party_id ? String(peek.party_id) : null),
          collectCustomerCreditPartyId(targetNext, peek.doc_kind, peek.party_kind, peek.party_id ? String(peek.party_id) : null),
          ...discPartyIds,
        ], lockedTransitionCredit);
      }
      const rows = (await query(
        `SELECT * FROM naijue_erp.finance_document WHERE id = $1::uuid FOR UPDATE`,
        [command.id],
      )).rows;
      requireDomain(rows.length === 1, "FINANCE_NOT_FOUND", "单据不存在");
      const existing = rows[0]!;
      requireDomain(Number(existing.version) === command.expectedVersion, "VERSION_CONFLICT", "单据版本已变更，请刷新后重试");

      const currentStatus = String(existing.status) as FinanceDocStatus;
      let nextStatus: FinanceDocStatus;
      if (command.action === "APPROVE") {
        requireDomain(currentStatus === "DRAFT", "FINANCE_STATUS_CONFLICT", "仅草稿状态可以入账");
        nextStatus = "APPROVED";
      } else {
        requireDomain(currentStatus !== "VOID", "FINANCE_STATUS_CONFLICT", "该单据已作废");
        nextStatus = "VOID";
      }

      const oldVersion = Number(existing.version);
      const newVersion = oldVersion + 1;
      await lockCustomerCreditParties(query, [
        collectCustomerCreditPartyId(currentStatus, existing.doc_kind, existing.party_kind, existing.party_id ? String(existing.party_id) : null),
        collectCustomerCreditPartyId(nextStatus, existing.doc_kind, existing.party_kind, existing.party_id ? String(existing.party_id) : null),
      ], lockedTransitionCredit);
      await query(
        `UPDATE naijue_erp.finance_document SET
          status = $2,
          approved_by_account_id = CASE WHEN $2 = 'APPROVED' THEN $3::uuid ELSE approved_by_account_id END,
          approved_by_staff_id = CASE WHEN $2 = 'APPROVED' THEN $4::uuid ELSE approved_by_staff_id END,
          approved_at = CASE WHEN $2 = 'APPROVED' THEN $5::timestamptz ELSE approved_at END,
          updated_at = $5::timestamptz,
          version = $6
        WHERE id = $1::uuid`,
        [command.id, nextStatus, identity.accountId, identity.staffId, now, newVersion],
      );
      if (command.action === "VOID" && existing.source_number && (existing.doc_kind === "PAYMENT" || existing.doc_kind === "RECEIPT")) {
        await query(
          `UPDATE naijue_erp.finance_document
           SET status = 'VOID', updated_at = $2::timestamptz, version = version + 1
           WHERE source_number = $1 AND doc_kind = 'PARTY_ADJUST' AND status <> 'VOID'`,
          [`${String(existing.source_number)}:DISC`, now],
        );
      }

      const targetDocId = String(existing.id);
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
        beforeValues: { status: currentStatus, totalAmount: String(existing.total_amount), version: oldVersion },
        afterValues: { status: nextStatus, version: newVersion },
        resultData: result,
        occurredAt: now,
      });
      return result;
    });
  }

  async executeCategoryCommand(
    actor: ActorContext,
    command: FinanceCategoryCommand,
    now: string,
  ): Promise<FinanceCategoryCommandResult> {
    const hash = requestHash(command);
    return runTx(this.pool, async query => {
      const identity = await assertFinanceActor(query, actor, true);
      const cached = await checkIdempotency<FinanceCategoryCommandResult>(query, identity.accountId, command.requestKey, hash);
      if (cached) return cached;
      const operationId = randomUUID();

      if (command.action === "CREATE") {
        const dup = (await query(
          `SELECT id FROM naijue_erp.finance_category WHERE kind = $1 AND code = $2`,
          [command.kind, command.code],
        )).rows;
        requireDomain(dup.length === 0, "FINANCE_CONFLICT", `编码 ${command.code} 已存在`);
        if (command.parentId) {
          const parent = (await query(`SELECT id, kind, is_leaf FROM naijue_erp.finance_category WHERE id = $1::uuid FOR UPDATE`, [command.parentId])).rows;
          requireDomain(parent.length === 1 && parent[0]!.kind === command.kind, "FINANCE_REFERENCE_UNAVAILABLE", "上级分类不存在或性质不匹配");
          const used = (await query(
            `SELECT 1 FROM naijue_erp.finance_document_line l JOIN naijue_erp.finance_document d ON d.id = l.document_id WHERE l.category_id = $1::uuid AND d.status <> 'VOID' LIMIT 1`,
            [command.parentId],
          )).rows;
          requireDomain(used.length === 0, "FINANCE_CONFLICT", "该上级分类已有记账明细，不能再挂载下级分类");
          if (parent[0]!.is_leaf !== false) {
            await query(`UPDATE naijue_erp.finance_category SET is_leaf = false, version = version + 1 WHERE id = $1::uuid`, [command.parentId]);
          }
        }
        const categoryId = randomUUID();
        await query(
          `INSERT INTO naijue_erp.finance_category (id, kind, code, name, parent_id, stat_group, include_in_profit, description, is_leaf, enabled, version)
           VALUES ($1::uuid,$2,$3,$4,$5::uuid,$6,$7,$8,true,$9,1)`,
          [categoryId, command.kind, command.code, command.name, command.parentId, command.statGroup, command.includeInProfit, command.description, command.enabled],
        );
        const result: FinanceCategoryCommandResult = { operationId, categoryId, version: 1 };
        await recordOperation(query, {
          operationId,
          actorAccountId: identity.accountId,
          requestKey: command.requestKey,
          hash,
          action: "CREATE",
          targetType: "FINANCE_CATEGORY",
          targetId: categoryId,
          oldVersion: null,
          newVersion: 1,
          beforeValues: null,
          afterValues: command,
          resultData: result,
          occurredAt: now,
        });
        return result;
      }

      const rows = (await query(`SELECT * FROM naijue_erp.finance_category WHERE id = $1::uuid FOR UPDATE`, [command.id])).rows;
      requireDomain(rows.length === 1, "FINANCE_NOT_FOUND", "收支项目不存在");
      const existing = rows[0]!;
      requireDomain(Number(existing.version) === command.expectedVersion, "VERSION_CONFLICT", "收支项目已被修改，请刷新后重试");
      const oldVersion = Number(existing.version);
      const newVersion = oldVersion + 1;
      const existingKind = String(existing.kind);

      const nextName = command.action === "EDIT" ? command.name : String(existing.name);
      const nextGroup = command.action === "EDIT" ? command.statGroup : String(existing.stat_group);
      const nextIncludeInProfit = command.action === "EDIT" ? command.includeInProfit : Boolean(existing.include_in_profit);
      const nextDescription = command.action === "EDIT" ? command.description : (existing.description ? String(existing.description) : null);
      const nextEnabled = command.action === "EDIT" ? command.enabled : command.action === "RESTORE";

      if (command.action === "EDIT") {
        requireDomain(
          (existingKind === "INCOME" && nextGroup === "INCOME_OTHER")
          || (existingKind === "EXPENSE" && nextGroup !== "INCOME_OTHER"),
          "INVALID_FINANCE_INPUT",
          existingKind === "INCOME" ? "收入项目的大类必须为其他收入" : "费用项目不能设为收入大类",
        );
      }

      await query(
        `UPDATE naijue_erp.finance_category
         SET name = $2, stat_group = $3, include_in_profit = $4, description = $5, enabled = $6, version = $7
         WHERE id = $1::uuid`,
        [command.id, nextName, nextGroup, nextIncludeInProfit, nextDescription, nextEnabled, newVersion],
      );
      const result: FinanceCategoryCommandResult = { operationId, categoryId: command.id, version: newVersion };
      await recordOperation(query, {
        operationId,
        actorAccountId: identity.accountId,
        requestKey: command.requestKey,
        hash,
        action: command.action,
        targetType: "FINANCE_CATEGORY",
        targetId: command.id,
        oldVersion,
        newVersion,
        beforeValues: existing,
        afterValues: { name: nextName, statGroup: nextGroup, includeInProfit: nextIncludeInProfit, description: nextDescription, enabled: nextEnabled, version: newVersion },
        resultData: result,
        occurredAt: now,
      });
      return result;
    });
  }
}
