import { DomainError, requireDomain } from "../../../packages/domain/src/errors.ts";
import { decimalToMinor } from "../../../packages/domain/src/values.ts";
import {
  classifyFundAccountGroup,
  formatMinorMoney,
  type FinanceAdjustDirection,
  type FinanceCategoryKind,
  type FinanceDocKind,
  type FinanceDocStatus,
  type FinanceOriginKind,
  type FinancePartyKind,
  type FinanceScopeKind,
  type FinanceStatGroup,
  type OtherPartyCategory,
} from "../../../packages/domain/src/finance.ts";
import type { ActorContext } from "../../../packages/application/src/ports.ts";
import type {
  ExpenseStatsDrillItem,
  ExpenseStatsQuery,
  ExpenseStatsReport,
  ExpenseStatsRow,
  FinanceCategoryListQuery,
  FinanceCategoryRecord,
  FinanceDocumentDetail,
  FinanceDocumentListItem,
  FinanceDocumentListPage,
  FinanceDocumentListQuery,
  FinanceQueryReader,
  FinanceReferencesResult,
  FundAccountLedgerEntry,
  FundAccountLedgerQuery,
  FundAccountLedgerReport,
  FundAccountSummaryQuery,
  FundAccountSummaryReport,
  FundAccountSummaryRow,
  OtherPartyListPage,
  OtherPartyListQuery,
  OtherPartyRecord,
  PartyReconciliationQuery,
  PartyReconciliationReport,
  PartyReconciliationRow,
  PartyStatementEntry,
  PartyStatementQuery,
  PartyStatementReport,
} from "../../../packages/application/src/finance-ports.ts";
import { runRepeatableReadSnapshot, type PgPool, type PgQuery } from "./pg-transactions.ts";
import { assertFinanceActor } from "./finance-store.ts";

export function toMinor(value: unknown): bigint {
  if (value === null || value === undefined) return 0n;
  const s = String(value).trim();
  if (!s || s === "0") return 0n;
  return decimalToMinor(s, { scale: 2 });
}

export function isoDate(value: unknown): string {
  if (value instanceof Date) {
    const y = value.getFullYear();
    const m = String(value.getMonth() + 1).padStart(2, "0");
    const d = String(value.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }
  return String(value).slice(0, 10);
}

function isoTimestamp(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

function assertActive(signal: AbortSignal): void {
  if (signal.aborted) throw new DomainError("FINANCE_READ_ABORTED", "财务查询已取消");
}

/**
 * Shared SQL CTE for ALL approved party balance movements (net_receivable sign convention).
 *   > 0 : party owes company (应收)
 *   < 0 : company owes party (应付)
 */
const PARTY_MOVEMENTS_CTE = `
  party_movements AS (
    -- Opening balances
    SELECT op.party_kind, op.party_id, op.opening_date AS business_date, 'OPENING'::text AS source_kind,
      NULL::uuid AS document_id, '期初结转'::text AS number, 'TPLUS_HISTORY'::text AS origin_kind,
      COALESCE(op.note, 'T+ 期初往来余额') AS summary,
      ABS(op.net_receivable)::numeric(18,2) AS amount, 0::numeric(18,2) AS discount_amount,
      op.net_receivable::numeric(18,2) AS net_delta, 0 AS sort_rank
    FROM naijue_erp.finance_opening_party op

    UNION ALL
    -- Purchase AP bridge (T+ historical purchases: payable increases company debt => negative net_receivable; cash_paid offsets it)
    SELECT 'SUPPLIER'::text AS party_kind, b.supplier_id AS party_id, b.business_date, 'PURCHASE'::text AS source_kind,
      b.id AS document_id, b.number, 'TPLUS_HISTORY'::text AS origin_kind,
      CASE WHEN b.business_type = 'PURCHASE_RETURN' THEN '采购退货' ELSE '采购进货' END
        || COALESCE(' · ' || b.warehouse_name, '') AS summary,
      b.payable_amount::numeric(18,2) AS amount, 0::numeric(18,2) AS discount_amount,
      (-(b.payable_amount - b.cash_paid_amount))::numeric(18,2) AS net_delta, 1 AS sort_rank
    FROM naijue_erp.finance_purchase_ap_bridge b
    WHERE b.status = 'APPROVED' AND (b.payable_amount - b.cash_paid_amount) <> 0

    UNION ALL
    -- Live ERP Purchase Orders (approved purchase_header; positive total_amount increases supplier AP => negative net_receivable)
    SELECT 'SUPPLIER'::text AS party_kind, ph.supplier_id AS party_id, ph.business_date, 'PURCHASE'::text AS source_kind,
      ph.id AS document_id, ph.number, 'ERP'::text AS origin_kind,
      CASE ph.business_type WHEN 'RETURN' THEN '采购退货' ELSE '采购进货' END
        || COALESCE(' · ' || w.name, '') AS summary,
      ABS(ph.total_amount)::numeric(18,2) AS amount, 0::numeric(18,2) AS discount_amount,
      (-ph.total_amount)::numeric(18,2) AS net_delta, 1 AS sort_rank
    FROM naijue_erp.purchase_header ph
    LEFT JOIN naijue_erp.warehouse w ON w.id = ph.warehouse_id
    WHERE ph.status = 'APPROVED' AND ph.total_amount <> 0
      AND NOT EXISTS (SELECT 1 FROM naijue_erp.finance_purchase_ap_bridge b WHERE b.number = ph.number)

    UNION ALL
    -- Sales unpaid delta (approved sales_header minus approved sales_settlement).
    -- Confirmed accounting policy (see AGENTS.md): T+ CUTOFF_HISTORY POS retail orders carry sales_settlement rows,
    -- whereas wholesale credit sales / 挂账销货单 legitimately have empty sales_settlement and are offset by
    -- imported T+ 收款单 (RECEIPT). By explicit business decision, empty settlement on approved sales_header
    -- (including CUTOFF_HISTORY) MUST contribute full net_due to customer AR.
    SELECT 'CUSTOMER'::text AS party_kind, h.customer_id AS party_id, h.business_date, 'SALES'::text AS source_kind,
      h.id AS document_id, h.number, 'ERP'::text AS origin_kind,
      CASE h.business_type WHEN 'RETURN' THEN '销售退货未退差额' WHEN 'EXCHANGE' THEN '换货未结差额' ELSE '销售未结差额' END AS summary,
      ABS(CASE WHEN h.business_type = 'RETURN' THEN -ABS(h.net_due) ELSE h.net_due END)::numeric(18,2) AS amount,
      0::numeric(18,2) AS discount_amount,
      ((CASE WHEN h.business_type = 'RETURN' THEN -ABS(h.net_due) ELSE h.net_due END)
        - COALESCE((SELECT SUM(CASE WHEN ss.direction = 'REFUND' THEN -ss.amount ELSE ss.amount END)
                    FROM naijue_erp.sales_settlement ss WHERE ss.sales_id = h.id), 0))::numeric(18,2) AS net_delta,
      2 AS sort_rank
    FROM naijue_erp.sales_header h
    WHERE h.status = 'APPROVED'
      AND ((CASE WHEN h.business_type = 'RETURN' THEN -ABS(h.net_due) ELSE h.net_due END)
        - COALESCE((SELECT SUM(CASE WHEN ss.direction = 'REFUND' THEN -ss.amount ELSE ss.amount END)
                    FROM naijue_erp.sales_settlement ss WHERE ss.sales_id = h.id), 0)) <> 0

    UNION ALL
    -- Approved finance documents affecting party balances
    SELECT d.party_kind, d.party_id, d.business_date, d.doc_kind AS source_kind,
      d.id AS document_id, d.number, d.origin_kind,
      COALESCE(NULLIF(d.note, ''), CASE d.doc_kind
        WHEN 'PAYMENT' THEN '付款单'
        WHEN 'RECEIPT' THEN '收款单'
        ELSE CASE d.adjust_direction
          WHEN 'RECEIVABLE_UP' THEN '往来挂账·应收增加'
          WHEN 'PAYABLE_UP' THEN '往来挂账·应付增加'
          WHEN 'RECEIVABLE_DOWN' THEN '往来挂账·应收减少'
          ELSE '往来挂账·应付减少'
        END
      END) AS summary,
      d.total_amount::numeric(18,2) AS amount, d.discount_amount::numeric(18,2) AS discount_amount,
      (CASE d.doc_kind
        WHEN 'PAYMENT' THEN (d.total_amount + d.discount_amount)
        WHEN 'RECEIPT' THEN -(d.total_amount + d.discount_amount)
        WHEN 'PARTY_ADJUST' THEN CASE
          WHEN d.adjust_direction IN ('RECEIVABLE_UP', 'PAYABLE_DOWN') THEN d.total_amount
          ELSE -d.total_amount
        END
        ELSE 0
      END)::numeric(18,2) AS net_delta,
      3 AS sort_rank
    FROM naijue_erp.finance_document d
    WHERE d.status = 'APPROVED' AND d.doc_kind IN ('PAYMENT', 'RECEIPT', 'PARTY_ADJUST')
  )
`;

/**
 * Shared SQL CTE for ALL approved fund account inflows/outflows.
 */
const FUND_MOVEMENTS_CTE = `
  fund_movements AS (
    -- Opening balances
    SELECT f.payment_account_id AS account_id, f.opening_date AS business_date, 'OPENING'::text AS source_kind,
      NULL::uuid AS document_id, '期初结转'::text AS number, 'TPLUS_HISTORY'::text AS origin_kind,
      COALESCE(f.note, 'T+ 资金账户期初余额') AS summary,
      CASE WHEN f.amount >= 0 THEN f.amount ELSE 0 END::numeric(18,2) AS inflow,
      CASE WHEN f.amount < 0 THEN -f.amount ELSE 0 END::numeric(18,2) AS outflow,
      f.amount::numeric(18,2) AS delta, 0 AS sort_rank
    FROM naijue_erp.finance_opening_fund f

    UNION ALL
    -- Sales settlements from approved sales_header
    SELECT ss.payment_account_id AS account_id, h.business_date, 'SALES'::text AS source_kind,
      h.id AS document_id, h.number, 'ERP'::text AS origin_kind,
      COALESCE(c.name, '销售客户') || CASE WHEN ss.direction = 'REFUND' THEN ' · 销售退款' ELSE ' · 销售收款' END AS summary,
      CASE WHEN ss.direction = 'REFUND' THEN 0 ELSE ss.amount END::numeric(18,2) AS inflow,
      CASE WHEN ss.direction = 'REFUND' THEN ss.amount ELSE 0 END::numeric(18,2) AS outflow,
      CASE WHEN ss.direction = 'REFUND' THEN -ss.amount ELSE ss.amount END::numeric(18,2) AS delta, 1 AS sort_rank
    FROM naijue_erp.sales_settlement ss
    JOIN naijue_erp.sales_header h ON h.id = ss.sales_id
    LEFT JOIN naijue_erp.customer c ON c.id = h.customer_id
    WHERE h.status = 'APPROVED' AND ss.amount > 0

    UNION ALL
    -- Cash paid directly on purchase bridge
    SELECT b.payment_account_id AS account_id, b.business_date, 'PURCHASE'::text AS source_kind,
      b.id AS document_id, b.number, 'TPLUS_HISTORY'::text AS origin_kind,
      COALESCE(sup.name, '供应商') || ' · 采购现付' AS summary,
      CASE WHEN b.cash_paid_amount < 0 THEN -b.cash_paid_amount ELSE 0 END::numeric(18,2) AS inflow,
      CASE WHEN b.cash_paid_amount > 0 THEN b.cash_paid_amount ELSE 0 END::numeric(18,2) AS outflow,
      (-b.cash_paid_amount)::numeric(18,2) AS delta, 2 AS sort_rank
    FROM naijue_erp.finance_purchase_ap_bridge b
    LEFT JOIN naijue_erp.supplier sup ON sup.id = b.supplier_id
    WHERE b.status = 'APPROVED' AND b.payment_account_id IS NOT NULL AND b.cash_paid_amount <> 0

    UNION ALL
    -- Approved finance_document settlements (PAYMENT, RECEIPT, EXPENSE, OTHER_INCOME)
    SELECT fs.payment_account_id AS account_id, d.business_date, d.doc_kind AS source_kind,
      d.id AS document_id, d.number, d.origin_kind,
      COALESCE(
        sup.name, cust.name, op.name,
        (SELECT string_agg(fc.name, '、' ORDER BY fl.line_no) FROM naijue_erp.finance_document_line fl
         JOIN naijue_erp.finance_category fc ON fc.id = fl.category_id WHERE fl.document_id = d.id),
        d.note,
        d.doc_kind
      ) || COALESCE(' · ' || NULLIF(d.note, ''), '') AS summary,
      CASE WHEN d.doc_kind IN ('RECEIPT', 'OTHER_INCOME') THEN fs.amount ELSE 0 END::numeric(18,2) AS inflow,
      CASE WHEN d.doc_kind IN ('PAYMENT', 'EXPENSE') THEN fs.amount ELSE 0 END::numeric(18,2) AS outflow,
      CASE WHEN d.doc_kind IN ('RECEIPT', 'OTHER_INCOME') THEN fs.amount ELSE -fs.amount END::numeric(18,2) AS delta,
      3 AS sort_rank
    FROM naijue_erp.finance_document_settlement fs
    JOIN naijue_erp.finance_document d ON d.id = fs.document_id
    LEFT JOIN naijue_erp.supplier sup ON d.party_kind = 'SUPPLIER' AND sup.id = d.party_id
    LEFT JOIN naijue_erp.customer cust ON d.party_kind = 'CUSTOMER' AND cust.id = d.party_id
    LEFT JOIN naijue_erp.other_party op ON d.party_kind = 'OTHER_PARTY' AND op.id = d.party_id
    WHERE d.status = 'APPROVED' AND d.doc_kind IN ('PAYMENT', 'RECEIPT', 'EXPENSE', 'OTHER_INCOME')

    UNION ALL
    -- Account transfers: outflow from from_account_id
    SELECT d.from_account_id AS account_id, d.business_date, 'ACCOUNT_TRANSFER'::text AS source_kind,
      d.id AS document_id, d.number, d.origin_kind,
      '转出至 ' || COALESCE(to_acc.name, '目标账户') || COALESCE(' · ' || NULLIF(d.note, ''), '') AS summary,
      0::numeric(18,2) AS inflow, d.total_amount::numeric(18,2) AS outflow,
      (-d.total_amount)::numeric(18,2) AS delta, 4 AS sort_rank
    FROM naijue_erp.finance_document d
    LEFT JOIN naijue_erp.payment_account to_acc ON to_acc.id = d.to_account_id
    WHERE d.status = 'APPROVED' AND d.doc_kind = 'ACCOUNT_TRANSFER'

    UNION ALL
    -- Account transfers: inflow to to_account_id
    SELECT d.to_account_id AS account_id, d.business_date, 'ACCOUNT_TRANSFER'::text AS source_kind,
      d.id AS document_id, d.number, d.origin_kind,
      '自 ' || COALESCE(from_acc.name, '来源账户') || ' 转入' || COALESCE(' · ' || NULLIF(d.note, ''), '') AS summary,
      d.total_amount::numeric(18,2) AS inflow, 0::numeric(18,2) AS outflow,
      d.total_amount::numeric(18,2) AS delta, 4 AS sort_rank
    FROM naijue_erp.finance_document d
    LEFT JOIN naijue_erp.payment_account from_acc ON from_acc.id = d.from_account_id
    WHERE d.status = 'APPROVED' AND d.doc_kind = 'ACCOUNT_TRANSFER'
  )
`;

export class PostgresFinanceQueryReader implements FinanceQueryReader {
  private readonly pool: PgPool;
  constructor(pool: PgPool) {
    this.pool = pool;
  }

  private snapshot<T>(actor: ActorContext, signal: AbortSignal, work: (query: PgQuery) => Promise<T>): Promise<T> {
    return runRepeatableReadSnapshot(this.pool, {
      assertActive: () => assertActive(signal),
      label: "Finance read",
      checkAfterQuery: true,
    }, async query => {
      await assertFinanceActor(query, actor);
      return work(query);
    });
  }

  async readReferences(actor: ActorContext, signal: AbortSignal): Promise<FinanceReferencesResult> {
    return this.snapshot(actor, signal, async query => {
      // Execute sequentially on the leased snapshot connection (runtime27 leased clients reject concurrent queries)
      const hallsRes = await query(`SELECT id, name, enabled FROM naijue_erp.hall ORDER BY name COLLATE "C", id`);
      const accountsRes = await query(`
        WITH ${FUND_MOVEMENTS_CTE},
        bal AS (SELECT account_id, SUM(delta) AS balance FROM fund_movements GROUP BY account_id)
        SELECT pa.id, pa.name, pa.enabled, pa.payment_method_id, pm.name AS payment_method_name,
               COALESCE(bal.balance, 0)::text AS current_balance
        FROM naijue_erp.payment_account pa
        JOIN naijue_erp.payment_method pm ON pm.id = pa.payment_method_id
        LEFT JOIN bal ON bal.account_id = pa.id
        ORDER BY pa.name COLLATE "C", pa.id
      `);
      const catsRes = await query(`
        SELECT c.id, c.kind, c.code, c.name, c.parent_id, p.name AS parent_name, c.stat_group, c.is_leaf, c.enabled, c.version
        FROM naijue_erp.finance_category c
        LEFT JOIN naijue_erp.finance_category p ON p.id = c.parent_id
        ORDER BY c.kind, c.code COLLATE "C", c.id
      `);
      const recentRes = await query(`
        SELECT fl.category_id, COUNT(*)::int AS cnt
        FROM naijue_erp.finance_document_line fl
        JOIN naijue_erp.finance_document d ON d.id = fl.document_id
        JOIN naijue_erp.finance_category c ON c.id = fl.category_id
        WHERE d.status = 'APPROVED' AND c.kind = 'EXPENSE' AND c.enabled = true
        GROUP BY fl.category_id
        ORDER BY cnt DESC, fl.category_id
        LIMIT 12
      `);
      const partiesRes = await query(`
        WITH ${PARTY_MOVEMENTS_CTE},
        bal AS (SELECT party_kind, party_id, SUM(net_delta) AS net_receivable FROM party_movements GROUP BY party_kind, party_id),
        all_parties AS (
          SELECT 'SUPPLIER'::text AS kind, id, code, name, NULL::text AS category, enabled FROM naijue_erp.supplier
          UNION ALL
          SELECT 'OTHER_PARTY'::text AS kind, id, code, name, category, enabled FROM naijue_erp.other_party
          UNION ALL
          SELECT 'CUSTOMER'::text AS kind, c.id, c.code, c.name, NULL::text AS category, c.enabled
          FROM naijue_erp.customer c
          WHERE c.enabled = true OR EXISTS (SELECT 1 FROM bal WHERE bal.party_kind = 'CUSTOMER' AND bal.party_id = c.id AND bal.net_receivable <> 0)
        )
        SELECT p.kind, p.id, p.code, p.name, p.category, p.enabled, COALESCE(bal.net_receivable, 0)::text AS net_receivable
        FROM all_parties p
        LEFT JOIN bal ON bal.party_kind = p.kind AND bal.party_id = p.id
        ORDER BY CASE p.kind WHEN 'SUPPLIER' THEN 1 WHEN 'OTHER_PARTY' THEN 2 ELSE 3 END, p.name COLLATE "C", p.id
      `);

      return {
        halls: hallsRes.rows.map(r => ({ id: String(r.id), name: String(r.name), enabled: Boolean(r.enabled) })),
        accounts: accountsRes.rows.map(r => {
          const name = String(r.name);
          return {
            id: String(r.id),
            name,
            enabled: Boolean(r.enabled),
            paymentMethodId: String(r.payment_method_id),
            paymentMethodName: String(r.payment_method_name),
            group: classifyFundAccountGroup(name),
            currentBalance: formatMinorMoney(toMinor(r.current_balance)),
          };
        }),
        categories: catsRes.rows.map(r => ({
          id: String(r.id),
          kind: r.kind as FinanceCategoryKind,
          code: String(r.code),
          name: String(r.name),
          parentId: r.parent_id ? String(r.parent_id) : null,
          parentName: r.parent_name ? String(r.parent_name) : null,
          statGroup: r.stat_group as FinanceStatGroup,
          isLeaf: Boolean(r.is_leaf),
          enabled: Boolean(r.enabled),
          version: Number(r.version),
        })),
        recentExpenseCategoryIds: recentRes.rows.map(r => String(r.category_id)),
        parties: partiesRes.rows.map(r => ({
          kind: r.kind as FinancePartyKind,
          id: String(r.id),
          code: String(r.code),
          name: String(r.name),
          category: r.category ? String(r.category) : null,
          enabled: Boolean(r.enabled),
          netReceivable: formatMinorMoney(toMinor(r.net_receivable)),
        })),
      };
    });
  }

  async listDocuments(actor: ActorContext, q: FinanceDocumentListQuery, signal: AbortSignal): Promise<FinanceDocumentListPage> {
    return this.snapshot(actor, signal, async query => {
      const conds: string[] = [];
      const params: unknown[] = [];
      const add = (val: unknown) => { params.push(val); return `$${params.length}`; };

      if (q.docKind !== "ALL") conds.push(`d.doc_kind = ${add(q.docKind)}`);
      if (q.status !== "ALL") conds.push(`d.status = ${add(q.status)}`);
      if (q.originKind !== "ALL") conds.push(`d.origin_kind = ${add(q.originKind)}`);
      if (q.dateFrom) conds.push(`d.business_date >= ${add(q.dateFrom)}::date`);
      if (q.dateTo) conds.push(`d.business_date <= ${add(q.dateTo)}::date`);
      if (q.partyKind) conds.push(`d.party_kind = ${add(q.partyKind)}`);
      if (q.partyId) conds.push(`d.party_id = ${add(q.partyId)}::uuid`);
      if (q.scopeKind) conds.push(`d.scope_kind = ${add(q.scopeKind)}`);
      if (q.hallId) conds.push(`d.hall_id = ${add(q.hallId)}::uuid`);
      if (q.accountId) {
        const p = add(q.accountId);
        conds.push(`(d.from_account_id = ${p}::uuid OR d.to_account_id = ${p}::uuid OR EXISTS (SELECT 1 FROM naijue_erp.finance_document_settlement fs WHERE fs.document_id = d.id AND fs.payment_account_id = ${p}::uuid))`);
      }
      if (q.search) {
        const p = add(q.search.toLowerCase());
        conds.push(`(
          strpos(lower(d.number), ${p}) > 0
          OR strpos(lower(COALESCE(d.source_number, '')), ${p}) > 0
          OR strpos(lower(COALESCE(d.note, '')), ${p}) > 0
          OR strpos(lower(COALESCE(sup.name, cust.name, op.name, '')), ${p}) > 0
          OR EXISTS (SELECT 1 FROM naijue_erp.finance_document_line fl JOIN naijue_erp.finance_category fc ON fc.id = fl.category_id
                     WHERE fl.document_id = d.id AND (strpos(lower(fc.name), ${p}) > 0 OR strpos(lower(COALESCE(fl.purpose, '')), ${p}) > 0))
        )`);
      }

      const where = conds.length ? `WHERE ${conds.join(" AND ")}` : "";
      const baseFrom = `
        FROM naijue_erp.finance_document d
        LEFT JOIN naijue_erp.supplier sup ON d.party_kind = 'SUPPLIER' AND sup.id = d.party_id
        LEFT JOIN naijue_erp.customer cust ON d.party_kind = 'CUSTOMER' AND cust.id = d.party_id
        LEFT JOIN naijue_erp.other_party op ON d.party_kind = 'OTHER_PARTY' AND op.id = d.party_id
        LEFT JOIN naijue_erp.hall h ON h.id = d.hall_id
        LEFT JOIN naijue_erp.payment_account fa ON fa.id = d.from_account_id
        LEFT JOIN naijue_erp.payment_account ta ON ta.id = d.to_account_id
        LEFT JOIN naijue_erp.staff cs ON cs.id = d.created_by_staff_id
        LEFT JOIN naijue_erp.staff as_st ON as_st.id = d.approved_by_staff_id
      `;

      const summaryRow = (await query(
        `SELECT COUNT(*)::int AS total,
                COUNT(*) FILTER (WHERE d.status = 'APPROVED')::int AS approved_count,
                COUNT(*) FILTER (WHERE d.status = 'DRAFT')::int AS draft_count,
                COALESCE(SUM(d.total_amount) FILTER (WHERE d.status <> 'VOID'), 0)::text AS total_amount,
                COALESCE(SUM(d.discount_amount) FILTER (WHERE d.status <> 'VOID'), 0)::text AS total_discount
         ${baseFrom} ${where}`,
        params,
      )).rows[0]!;

      const limitP = `$${params.length + 1}`;
      const offsetP = `$${params.length + 2}`;
      const listRows = (await query(
        `SELECT d.id, d.number, d.doc_kind, to_char(d.business_date, 'YYYY-MM-DD') AS business_date, d.status, d.origin_kind, d.source_number,
                d.party_kind, d.party_id, COALESCE(sup.name, cust.name, op.name) AS party_name,
                d.adjust_direction, d.scope_kind, d.hall_id, h.name AS hall_name,
                CASE WHEN d.doc_kind = 'ACCOUNT_TRANSFER' THEN COALESCE(fa.name, '') || ' → ' || COALESCE(ta.name, '')
                     ELSE COALESCE((SELECT string_agg(pa.name, '、' ORDER BY fs.line_no)
                                    FROM naijue_erp.finance_document_settlement fs
                                    JOIN naijue_erp.payment_account pa ON pa.id = fs.payment_account_id
                                    WHERE fs.document_id = d.id), '') END AS account_summary,
                COALESCE((SELECT string_agg(fc.name, '、' ORDER BY fl.line_no)
                          FROM naijue_erp.finance_document_line fl
                          JOIN naijue_erp.finance_category fc ON fc.id = fl.category_id
                          WHERE fl.document_id = d.id), '') AS category_summary,
                d.total_amount::text AS total_amount, d.discount_amount::text AS discount_amount,
                d.note, COALESCE(cs.name, d.source_creator_name) AS creator_name,
                COALESCE(as_st.name, d.source_approver_name) AS approver_name,
                d.approved_at, d.version
         ${baseFrom} ${where}
         ORDER BY d.business_date DESC, d.created_at DESC, d.id DESC
         LIMIT ${limitP} OFFSET ${offsetP}`,
        [...params, q.pageSize, (q.page - 1) * q.pageSize],
      )).rows;

      const items: FinanceDocumentListItem[] = listRows.map(r => ({
        id: String(r.id),
        number: String(r.number),
        docKind: r.doc_kind as FinanceDocKind,
        businessDate: isoDate(r.business_date),
        status: r.status as FinanceDocStatus,
        originKind: r.origin_kind as FinanceOriginKind,
        sourceNumber: r.source_number ? String(r.source_number) : null,
        partyKind: r.party_kind ? (r.party_kind as FinancePartyKind) : null,
        partyId: r.party_id ? String(r.party_id) : null,
        partyName: r.party_name ? String(r.party_name) : null,
        adjustDirection: r.adjust_direction ? (r.adjust_direction as FinanceAdjustDirection) : null,
        scopeKind: r.scope_kind ? (r.scope_kind as FinanceScopeKind) : null,
        hallId: r.hall_id ? String(r.hall_id) : null,
        hallName: r.hall_name ? String(r.hall_name) : null,
        accountSummary: String(r.account_summary ?? ""),
        categorySummary: String(r.category_summary ?? ""),
        totalAmount: formatMinorMoney(toMinor(r.total_amount)),
        discountAmount: formatMinorMoney(toMinor(r.discount_amount)),
        note: r.note ? String(r.note) : null,
        creatorName: r.creator_name ? String(r.creator_name) : null,
        approverName: r.approver_name ? String(r.approver_name) : null,
        approvedAt: r.approved_at ? isoTimestamp(r.approved_at) : null,
        version: Number(r.version),
      }));

      return {
        items,
        total: Number(summaryRow.total),
        page: q.page,
        pageSize: q.pageSize,
        summary: {
          approvedCount: Number(summaryRow.approved_count),
          draftCount: Number(summaryRow.draft_count),
          totalAmount: formatMinorMoney(toMinor(summaryRow.total_amount)),
          totalDiscount: formatMinorMoney(toMinor(summaryRow.total_discount)),
        },
      };
    });
  }

  async getDocumentDetail(actor: ActorContext, id: string, signal: AbortSignal): Promise<FinanceDocumentDetail> {
    return this.snapshot(actor, signal, async query => {
      const rows = (await query(
        `SELECT d.*,
                to_char(d.business_date, 'YYYY-MM-DD') AS business_date_str,
                COALESCE(sup.name, cust.name, op.name) AS party_name,
                h.name AS hall_name, fa.name AS from_account_name, ta.name AS to_account_name,
                COALESCE(cs.name, d.source_creator_name) AS creator_name,
                COALESCE(as_st.name, d.source_approver_name) AS approver_name
         FROM naijue_erp.finance_document d
         LEFT JOIN naijue_erp.supplier sup ON d.party_kind = 'SUPPLIER' AND sup.id = d.party_id
         LEFT JOIN naijue_erp.customer cust ON d.party_kind = 'CUSTOMER' AND cust.id = d.party_id
         LEFT JOIN naijue_erp.other_party op ON d.party_kind = 'OTHER_PARTY' AND op.id = d.party_id
         LEFT JOIN naijue_erp.hall h ON h.id = d.hall_id
         LEFT JOIN naijue_erp.payment_account fa ON fa.id = d.from_account_id
         LEFT JOIN naijue_erp.payment_account ta ON ta.id = d.to_account_id
         LEFT JOIN naijue_erp.staff cs ON cs.id = d.created_by_staff_id
         LEFT JOIN naijue_erp.staff as_st ON as_st.id = d.approved_by_staff_id
         WHERE d.id = $1::uuid`,
        [id],
      )).rows;
      requireDomain(rows.length === 1, "FINANCE_NOT_FOUND", "单据不存在");
      const r = rows[0]!;

      const lineRows = await query(
        `SELECT fl.id, fl.line_no, fl.category_id, fc.code AS category_code, fc.name AS category_name, fc.stat_group, fl.amount::text AS amount, fl.purpose
         FROM naijue_erp.finance_document_line fl
         JOIN naijue_erp.finance_category fc ON fc.id = fl.category_id
         WHERE fl.document_id = $1::uuid ORDER BY fl.line_no`,
        [id],
      );
      const settleRows = await query(
        `SELECT fs.id, fs.line_no, fs.payment_account_id, pa.name AS payment_account_name,
                fs.payment_method_id, pm.name AS payment_method_name, fs.amount::text AS amount
         FROM naijue_erp.finance_document_settlement fs
         JOIN naijue_erp.payment_account pa ON pa.id = fs.payment_account_id
         LEFT JOIN naijue_erp.payment_method pm ON pm.id = fs.payment_method_id
         WHERE fs.document_id = $1::uuid ORDER BY fs.line_no`,
        [id],
      );

      let partyCurrentNetReceivable: string | null = null;
      if (r.party_kind && r.party_id) {
        const balRes = (await query(
          `WITH ${PARTY_MOVEMENTS_CTE}
           SELECT COALESCE(SUM(net_delta), 0)::text AS bal FROM party_movements
           WHERE party_kind = $1 AND party_id = $2::uuid`,
          [r.party_kind, r.party_id],
        )).rows[0]!;
        partyCurrentNetReceivable = formatMinorMoney(toMinor(balRes.bal));
      }

      let companionPartyDelta: string | null = null;
      if (r.origin_kind === "TPLUS_HISTORY" && (r.doc_kind === "PAYMENT" || r.doc_kind === "RECEIPT" || r.doc_kind === "PARTY_ADJUST")) {
        const compRows = (await query(
          `SELECT number, doc_kind, adjust_direction, total_amount::text AS total_amount, discount_amount::text AS discount_amount
           FROM naijue_erp.finance_document
           WHERE origin_kind = 'TPLUS_HISTORY' AND status <> 'VOID'
             AND source_number IS NOT DISTINCT FROM $4
             AND (
               (number = $1 AND doc_kind = 'PARTY_ADJUST')
               OR (number = $2 AND doc_kind = 'PAYMENT')
               OR (number = $3 AND doc_kind = 'RECEIPT')
             )`,
          [`${String(r.number)}-DR`, `${String(r.number)}-EX`, `${String(r.number)}-IN`, r.source_number ?? null],
        )).rows;
        if (compRows.length > 0) {
          let totalDelta = 0n;
          for (const c of compRows) {
            const amtMinor = toMinor(c.total_amount);
            const discMinor = toMinor(c.discount_amount);
            if (c.doc_kind === "PARTY_ADJUST") {
              totalDelta += (c.adjust_direction === "RECEIVABLE_UP" || c.adjust_direction === "PAYABLE_DOWN")
                ? amtMinor
                : -amtMinor;
            } else if (c.doc_kind === "PAYMENT") {
              totalDelta += amtMinor + discMinor;
            } else if (c.doc_kind === "RECEIPT") {
              totalDelta -= amtMinor + discMinor;
            }
          }
          if (totalDelta !== 0n) {
            companionPartyDelta = formatMinorMoney(totalDelta);
          }
        }
      }

      return {
        id: String(r.id),
        number: String(r.number),
        docKind: r.doc_kind as FinanceDocKind,
        businessDate: isoDate(r.business_date_str ?? r.business_date),
        status: r.status as FinanceDocStatus,
        originKind: r.origin_kind as FinanceOriginKind,
        sourceNumber: r.source_number ? String(r.source_number) : null,
        partyKind: r.party_kind ? (r.party_kind as FinancePartyKind) : null,
        partyId: r.party_id ? String(r.party_id) : null,
        partyName: r.party_name ? String(r.party_name) : null,
        partyCurrentNetReceivable,
        companionPartyDelta,
        adjustDirection: r.adjust_direction ? (r.adjust_direction as FinanceAdjustDirection) : null,
        scopeKind: r.scope_kind ? (r.scope_kind as FinanceScopeKind) : null,
        hallId: r.hall_id ? String(r.hall_id) : null,
        hallName: r.hall_name ? String(r.hall_name) : null,
        fromAccountId: r.from_account_id ? String(r.from_account_id) : null,
        fromAccountName: r.from_account_name ? String(r.from_account_name) : null,
        toAccountId: r.to_account_id ? String(r.to_account_id) : null,
        toAccountName: r.to_account_name ? String(r.to_account_name) : null,
        totalAmount: formatMinorMoney(toMinor(r.total_amount)),
        discountAmount: formatMinorMoney(toMinor(r.discount_amount)),
        note: r.note ? String(r.note) : null,
        creatorName: r.creator_name ? String(r.creator_name) : null,
        approverName: r.approver_name ? String(r.approver_name) : null,
        createdAt: isoTimestamp(r.created_at),
        updatedAt: isoTimestamp(r.updated_at),
        approvedAt: r.approved_at ? isoTimestamp(r.approved_at) : null,
        version: Number(r.version),
        lines: lineRows.rows.map(l => ({
          id: String(l.id),
          lineNo: Number(l.line_no),
          categoryId: String(l.category_id),
          categoryCode: String(l.category_code),
          categoryName: String(l.category_name),
          statGroup: l.stat_group as FinanceStatGroup,
          amount: formatMinorMoney(toMinor(l.amount)),
          purpose: l.purpose ? String(l.purpose) : null,
        })),
        settlements: settleRows.rows.map(s => ({
          id: String(s.id),
          lineNo: Number(s.line_no),
          paymentAccountId: String(s.payment_account_id),
          paymentAccountName: String(s.payment_account_name),
          paymentMethodId: s.payment_method_id ? String(s.payment_method_id) : null,
          paymentMethodName: s.payment_method_name ? String(s.payment_method_name) : null,
          amount: formatMinorMoney(toMinor(s.amount)),
        })),
      };
    });
  }

  async listOtherParties(actor: ActorContext, q: OtherPartyListQuery, signal: AbortSignal): Promise<OtherPartyListPage> {
    return this.snapshot(actor, signal, async query => {
      const conds: string[] = [];
      const params: unknown[] = [];
      const add = (val: unknown) => { params.push(val); return `$${params.length}`; };
      if (q.category !== "ALL") conds.push(`category = ${add(q.category)}`);
      if (q.enabled === "ENABLED") conds.push(`enabled = true`);
      if (q.enabled === "DISABLED") conds.push(`enabled = false`);
      if (q.search) {
        const p = add(q.search.toLowerCase());
        conds.push(`(strpos(lower(name), ${p}) > 0 OR strpos(lower(code), ${p}) > 0)`);
      }
      const where = conds.length ? `WHERE ${conds.join(" AND ")}` : "";
      const total = Number((await query(`SELECT COUNT(*)::int AS total FROM naijue_erp.other_party ${where}`, params)).rows[0]!.total);
      const rows = (await query(
        `SELECT id, code, name, category, enabled, version FROM naijue_erp.other_party ${where}
         ORDER BY name COLLATE "C", id LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, q.pageSize, (q.page - 1) * q.pageSize],
      )).rows;
      const items: OtherPartyRecord[] = rows.map(r => ({
        id: String(r.id),
        code: String(r.code),
        name: String(r.name),
        category: r.category as OtherPartyCategory,
        enabled: Boolean(r.enabled),
        version: Number(r.version),
      }));
      return { items, total, page: q.page, pageSize: q.pageSize };
    });
  }

  async listCategories(actor: ActorContext, q: FinanceCategoryListQuery, signal: AbortSignal): Promise<readonly FinanceCategoryRecord[]> {
    return this.snapshot(actor, signal, async query => {
      const conds: string[] = [];
      const params: unknown[] = [];
      const add = (val: unknown) => { params.push(val); return `$${params.length}`; };
      if (q.kind !== "ALL") conds.push(`c.kind = ${add(q.kind)}`);
      if (q.statGroup !== "ALL") conds.push(`c.stat_group = ${add(q.statGroup)}`);
      if (q.enabled === "ENABLED") conds.push(`c.enabled = true`);
      if (q.enabled === "DISABLED") conds.push(`c.enabled = false`);
      if (q.search) {
        const p = add(q.search.toLowerCase());
        conds.push(`(strpos(lower(c.name), ${p}) > 0 OR strpos(lower(c.code), ${p}) > 0)`);
      }
      const where = conds.length ? `WHERE ${conds.join(" AND ")}` : "";
      const rows = (await query(
        `SELECT c.id, c.kind, c.code, c.name, c.parent_id, p.name AS parent_name, c.stat_group, c.is_leaf, c.enabled, c.version
         FROM naijue_erp.finance_category c
         LEFT JOIN naijue_erp.finance_category p ON p.id = c.parent_id
         ${where}
         ORDER BY c.kind, c.code COLLATE "C", c.id`,
        params,
      )).rows;
      return rows.map(r => ({
        id: String(r.id),
        kind: r.kind as FinanceCategoryKind,
        code: String(r.code),
        name: String(r.name),
        parentId: r.parent_id ? String(r.parent_id) : null,
        parentName: r.parent_name ? String(r.parent_name) : null,
        statGroup: r.stat_group as FinanceStatGroup,
        isLeaf: Boolean(r.is_leaf),
        enabled: Boolean(r.enabled),
        version: Number(r.version),
      }));
    });
  }

  async queryPartyReconciliation(actor: ActorContext, q: PartyReconciliationQuery, signal: AbortSignal): Promise<PartyReconciliationReport> {
    return this.snapshot(actor, signal, async query => {
      const rows = (await query(
        `WITH ${PARTY_MOVEMENTS_CTE},
         all_parties AS (
           SELECT 'SUPPLIER'::text AS party_kind, id AS party_id, code, name, NULL::text AS category FROM naijue_erp.supplier
           UNION ALL
           SELECT 'OTHER_PARTY'::text AS party_kind, id AS party_id, code, name, category FROM naijue_erp.other_party
           UNION ALL
           SELECT 'CUSTOMER'::text AS party_kind, id AS party_id, code, name, NULL::text AS category FROM naijue_erp.customer
         ),
         pm_bucketed AS (
           SELECT
             pm.party_kind,
             pm.party_id,
             pm.business_date,
             pm.source_kind,
             pm.net_delta,
             CASE
               WHEN $1::date IS NOT NULL THEN (
                 (pm.source_kind = 'OPENING' AND pm.business_date <= $1::date)
                 OR (pm.source_kind <> 'OPENING' AND pm.business_date < $1::date)
               )
               ELSE (
                 pm.source_kind = 'OPENING'
                 AND NOT EXISTS (
                   SELECT 1 FROM party_movements prev
                   WHERE prev.party_kind = pm.party_kind
                     AND prev.party_id = pm.party_id
                     AND prev.source_kind <> 'OPENING'
                     AND prev.business_date < pm.business_date
                 )
               )
             END AS is_opening_bucket
           FROM party_movements pm
           WHERE ($2::date IS NULL OR pm.business_date <= $2::date)
         ),
         agg AS (
           SELECT
             pm.party_kind,
             pm.party_id,
             COALESCE(SUM(pm.net_delta) FILTER (WHERE pm.is_opening_bucket), 0) AS opening_bal,
             COALESCE(SUM(pm.net_delta) FILTER (WHERE NOT pm.is_opening_bucket AND pm.net_delta > 0), 0) AS period_pos,
             COALESCE(SUM(-pm.net_delta) FILTER (WHERE NOT pm.is_opening_bucket AND pm.net_delta < 0), 0) AS period_neg,
             COALESCE(SUM(pm.net_delta), 0) AS closing_bal,
             MAX(pm.business_date) FILTER (WHERE pm.source_kind <> 'OPENING') AS last_date
           FROM pm_bucketed pm
           GROUP BY pm.party_kind, pm.party_id
         )
         SELECT p.party_kind, p.party_id, p.code, p.name, p.category,
                COALESCE(a.opening_bal, 0)::text AS opening_bal,
                COALESCE(a.period_pos, 0)::text AS period_pos,
                COALESCE(a.period_neg, 0)::text AS period_neg,
                COALESCE(a.closing_bal, 0)::text AS closing_bal,
                to_char(a.last_date, 'YYYY-MM-DD') AS last_date
         FROM all_parties p
         LEFT JOIN agg a ON a.party_kind = p.party_kind AND a.party_id = p.party_id
         WHERE ($3::text = 'ALL' OR p.party_kind = $3)
           AND ($4::text = '' OR strpos(lower(p.name), lower($4)) > 0 OR strpos(lower(p.code), lower($4)) > 0)
           AND (
             NOT $5::boolean
             OR COALESCE(a.opening_bal, 0) <> 0
             OR COALESCE(a.period_pos, 0) <> 0
             OR COALESCE(a.period_neg, 0) <> 0
             OR COALESCE(a.closing_bal, 0) <> 0
           )
         ORDER BY ABS(COALESCE(a.closing_bal, 0)) DESC, p.name COLLATE "C", p.party_id`,
        [q.dateFrom, q.dateTo, q.partyKind, q.search, q.onlyNonZero],
      )).rows;

      let totalSupplierPayable = 0n;
      let totalReceivable = 0n;
      let totalOtherNet = 0n;

      const mapped: PartyReconciliationRow[] = rows.map(r => {
        const closing = toMinor(r.closing_bal);
        const kind = r.party_kind as FinancePartyKind;
        if (kind === "SUPPLIER" && closing < 0n) totalSupplierPayable += -closing;
        if (closing > 0n) totalReceivable += closing;
        if (kind === "OTHER_PARTY") totalOtherNet += closing;
        return {
          partyKind: kind,
          partyId: String(r.party_id),
          code: String(r.code),
          name: String(r.name),
          category: r.category ? String(r.category) : null,
          openingNetReceivable: formatMinorMoney(toMinor(r.opening_bal)),
          periodIncreaseReceivable: formatMinorMoney(toMinor(r.period_pos)),
          periodIncreasePayable: formatMinorMoney(toMinor(r.period_neg)),
          closingNetReceivable: formatMinorMoney(closing),
          lastBusinessDate: r.last_date ? isoDate(r.last_date) : null,
        };
      });

      return {
        rows: mapped,
        summary: {
          totalSupplierPayable: formatMinorMoney(totalSupplierPayable),
          totalReceivable: formatMinorMoney(totalReceivable),
          totalOtherNet: formatMinorMoney(totalOtherNet),
          activePartyCount: mapped.length,
        },
      };
    });
  }

  async queryPartyStatement(actor: ActorContext, q: PartyStatementQuery, signal: AbortSignal): Promise<PartyStatementReport> {
    return this.snapshot(actor, signal, async query => {
      const table = q.partyKind === "SUPPLIER" ? "supplier" : q.partyKind === "CUSTOMER" ? "customer" : "other_party";
      const pRows = (await query(`SELECT id, code, name FROM naijue_erp.${table} WHERE id = $1::uuid`, [q.partyId])).rows;
      requireDomain(pRows.length === 1, "FINANCE_NOT_FOUND", "往来单位不存在");
      const party = pRows[0]!;

      const rows = (await query(
        `WITH ${PARTY_MOVEMENTS_CTE}
         SELECT to_char(business_date, 'YYYY-MM-DD') AS business_date, source_kind, document_id, number, origin_kind, summary,
                amount::text AS amount, discount_amount::text AS discount_amount, net_delta::text AS net_delta, sort_rank
         FROM party_movements
         WHERE party_kind = $1 AND party_id = $2::uuid
         ORDER BY business_date ASC, sort_rank ASC, number ASC`,
        [q.partyKind, q.partyId],
      )).rows;

      let opening = 0n;
      let running = 0n;
      const entries: PartyStatementEntry[] = [];

      for (const r of rows) {
        const delta = toMinor(r.net_delta);
        const date = isoDate(r.business_date);
        if (q.dateTo && date > q.dateTo) continue;
        const isOpening = r.source_kind === "OPENING";
        const inOpening = q.dateFrom !== null
          ? (isOpening ? date <= q.dateFrom : date < q.dateFrom)
          : (isOpening && entries.length === 0);
        if (inOpening) {
          opening += delta;
          running += delta;
          continue;
        }
        running += delta;
        entries.push({
          businessDate: date,
          sourceKind: r.source_kind as PartyStatementEntry["sourceKind"],
          documentId: r.document_id ? String(r.document_id) : null,
          number: String(r.number),
          originKind: r.origin_kind as PartyStatementEntry["originKind"],
          summary: String(r.summary),
          amount: formatMinorMoney(toMinor(r.amount)),
          discountAmount: formatMinorMoney(toMinor(r.discount_amount)),
          netDelta: formatMinorMoney(delta),
          runningNetReceivable: formatMinorMoney(running),
        });
      }

      return {
        partyKind: q.partyKind,
        partyId: String(party.id),
        partyCode: String(party.code),
        partyName: String(party.name),
        openingNetReceivable: formatMinorMoney(opening),
        closingNetReceivable: formatMinorMoney(running),
        entries,
      };
    });
  }

  async queryFundAccountSummary(actor: ActorContext, q: FundAccountSummaryQuery, signal: AbortSignal): Promise<FundAccountSummaryReport> {
    return this.snapshot(actor, signal, async query => {
      const rows = (await query(
        `WITH ${FUND_MOVEMENTS_CTE},
         fm_bucketed AS (
           SELECT
             fm.account_id,
             fm.business_date,
             fm.source_kind,
             fm.inflow,
             fm.outflow,
             fm.delta,
             CASE
               WHEN $1::date IS NOT NULL THEN (
                 (fm.source_kind = 'OPENING' AND fm.business_date <= $1::date)
                 OR (fm.source_kind <> 'OPENING' AND fm.business_date < $1::date)
               )
               ELSE (
                 fm.source_kind = 'OPENING'
                 AND NOT EXISTS (
                   SELECT 1 FROM fund_movements prev
                   WHERE prev.account_id = fm.account_id
                     AND prev.source_kind <> 'OPENING'
                     AND prev.business_date < fm.business_date
                 )
               )
             END AS is_opening_bucket
           FROM fund_movements fm
           WHERE ($2::date IS NULL OR fm.business_date <= $2::date)
         ),
         agg AS (
           SELECT
             fm.account_id,
             COALESCE(SUM(fm.delta) FILTER (WHERE fm.is_opening_bucket), 0) AS opening_bal,
             COALESCE(SUM(fm.inflow) FILTER (WHERE NOT fm.is_opening_bucket), 0) AS period_in,
             COALESCE(SUM(fm.outflow) FILTER (WHERE NOT fm.is_opening_bucket), 0) AS period_out,
             COALESCE(SUM(fm.delta), 0) AS closing_bal
           FROM fm_bucketed fm
           GROUP BY fm.account_id
         )
         SELECT pa.id, pa.name, pa.enabled, pm.name AS method_name,
                COALESCE(a.opening_bal, 0)::text AS opening_bal,
                COALESCE(a.period_in, 0)::text AS period_in,
                COALESCE(a.period_out, 0)::text AS period_out,
                COALESCE(a.closing_bal, 0)::text AS closing_bal
         FROM naijue_erp.payment_account pa
         JOIN naijue_erp.payment_method pm ON pm.id = pa.payment_method_id
         LEFT JOIN agg a ON a.account_id = pa.id
         ORDER BY pa.name COLLATE "C", pa.id`,
        [q.dateFrom, q.dateTo],
      )).rows;

      let totalBal = 0n;
      let bankBal = 0n;
      let cashBal = 0n;
      let mallBal = 0n;
      let totalIn = 0n;
      let totalOut = 0n;
      const searchLower = q.search.trim().toLowerCase();
      const out: FundAccountSummaryRow[] = [];

      for (const r of rows) {
        const name = String(r.name);
        const methodName = String(r.method_name);
        const group = classifyFundAccountGroup(name);
        const opening = toMinor(r.opening_bal);
        const inflow = toMinor(r.period_in);
        const outflow = toMinor(r.period_out);
        const closing = toMinor(r.closing_bal);

        totalBal += closing;
        if (group === "BANK_PUBLIC") bankBal += closing;
        else if (group === "WECHAT_ALIPAY_CASH") cashBal += closing;
        else mallBal += closing;

        if (searchLower && !name.toLowerCase().includes(searchLower) && !methodName.toLowerCase().includes(searchLower)) continue;
        if (q.group !== "ALL" && group !== q.group) continue;
        if (q.onlyNonZero && opening === 0n && inflow === 0n && outflow === 0n && closing === 0n) continue;

        totalIn += inflow;
        totalOut += outflow;
        out.push({
          accountId: String(r.id),
          accountName: name,
          paymentMethodName: methodName,
          group,
          enabled: Boolean(r.enabled),
          openingBalance: formatMinorMoney(opening),
          periodInflow: formatMinorMoney(inflow),
          periodOutflow: formatMinorMoney(outflow),
          closingBalance: formatMinorMoney(closing),
        });
      }

      return {
        rows: out,
        summary: {
          totalBalance: formatMinorMoney(totalBal),
          bankPublicBalance: formatMinorMoney(bankBal),
          wechatAlipayCashBalance: formatMinorMoney(cashBal),
          mallCounterBalance: formatMinorMoney(mallBal),
          periodInflow: formatMinorMoney(totalIn),
          periodOutflow: formatMinorMoney(totalOut),
        },
      };
    });
  }

  async queryFundAccountLedger(actor: ActorContext, q: FundAccountLedgerQuery, signal: AbortSignal): Promise<FundAccountLedgerReport> {
    return this.snapshot(actor, signal, async query => {
      const aRows = (await query(`SELECT id, name FROM naijue_erp.payment_account WHERE id = $1::uuid`, [q.accountId])).rows;
      requireDomain(aRows.length === 1, "FINANCE_NOT_FOUND", "资金账户不存在");
      const accountName = String(aRows[0]!.name);

      const rows = (await query(
        `WITH ${FUND_MOVEMENTS_CTE}
         SELECT to_char(business_date, 'YYYY-MM-DD') AS business_date, source_kind, document_id, number, origin_kind, summary,
                inflow::text AS inflow, outflow::text AS outflow, delta::text AS delta, sort_rank
         FROM fund_movements
         WHERE account_id = $1::uuid
         ORDER BY business_date ASC, sort_rank ASC, number ASC`,
        [q.accountId],
      )).rows;

      let opening = 0n;
      let running = 0n;
      const entries: FundAccountLedgerEntry[] = [];

      for (const r of rows) {
        const delta = toMinor(r.delta);
        const date = isoDate(r.business_date);
        if (q.dateTo && date > q.dateTo) continue;
        const isOpening = r.source_kind === "OPENING";
        const inOpening = q.dateFrom !== null
          ? (isOpening ? date <= q.dateFrom : date < q.dateFrom)
          : (isOpening && entries.length === 0);
        if (inOpening) {
          opening += delta;
          running += delta;
          continue;
        }
        running += delta;
        entries.push({
          businessDate: date,
          sourceKind: r.source_kind as FundAccountLedgerEntry["sourceKind"],
          documentId: r.document_id ? String(r.document_id) : null,
          number: String(r.number),
          originKind: r.origin_kind as FundAccountLedgerEntry["originKind"],
          counterpartyOrSummary: String(r.summary),
          inflow: formatMinorMoney(toMinor(r.inflow)),
          outflow: formatMinorMoney(toMinor(r.outflow)),
          runningBalance: formatMinorMoney(running),
        });
      }

      return {
        accountId: q.accountId,
        accountName,
        group: classifyFundAccountGroup(accountName),
        openingBalance: formatMinorMoney(opening),
        closingBalance: formatMinorMoney(running),
        entries,
      };
    });
  }

  async queryExpenseStats(actor: ActorContext, q: ExpenseStatsQuery, signal: AbortSignal): Promise<ExpenseStatsReport> {
    return this.snapshot(actor, signal, async query => {
      const matrixRows = (await query(
        `SELECT
           COALESCE(d.scope_kind, 'HQ') AS scope_kind,
           CASE WHEN COALESCE(d.scope_kind, 'HQ') = 'HQ' THEN NULL ELSE d.hall_id END AS hall_id,
           CASE WHEN COALESCE(d.scope_kind, 'HQ') = 'HQ' THEN '公司总部 / 公共费用' ELSE COALESCE(h.name, '未知营业厅') END AS unit_name,
           COALESCE(SUM(fl.amount) FILTER (WHERE d.doc_kind = 'EXPENSE' AND fc.stat_group = 'STAFF_PAYROLL'), 0)::text AS staff_payroll,
           COALESCE(SUM(fl.amount) FILTER (WHERE d.doc_kind = 'EXPENSE' AND fc.stat_group = 'MALL_RENT_COMM'), 0)::text AS mall_rent_comm,
           COALESCE(SUM(fl.amount) FILTER (WHERE d.doc_kind = 'EXPENSE' AND fc.stat_group = 'MALL_UTILITY_MISC'), 0)::text AS mall_utility_misc,
           COALESCE(SUM(fl.amount) FILTER (WHERE d.doc_kind = 'EXPENSE' AND fc.stat_group = 'LOGISTICS_WAREHOUSE'), 0)::text AS logistics_warehouse,
           COALESCE(SUM(fl.amount) FILTER (WHERE d.doc_kind = 'EXPENSE' AND fc.stat_group = 'TRAVEL_OFFICE_TAX'), 0)::text AS travel_office_tax,
           COALESCE(SUM(fl.amount) FILTER (WHERE d.doc_kind = 'EXPENSE'), 0)::text AS total_expense,
           COALESCE(SUM(fl.amount) FILTER (WHERE d.doc_kind = 'OTHER_INCOME'), 0)::text AS other_income
         FROM naijue_erp.finance_document d
         JOIN naijue_erp.finance_document_line fl ON fl.document_id = d.id
         JOIN naijue_erp.finance_category fc ON fc.id = fl.category_id
         LEFT JOIN naijue_erp.hall h ON h.id = CASE WHEN COALESCE(d.scope_kind, 'HQ') = 'HQ' THEN NULL ELSE d.hall_id END
         WHERE d.status = 'APPROVED'
           AND d.doc_kind IN ('EXPENSE', 'OTHER_INCOME')
           AND ($1::date IS NULL OR d.business_date >= $1::date)
           AND ($2::date IS NULL OR d.business_date <= $2::date)
           AND ($3::text = 'ALL' OR COALESCE(d.scope_kind, 'HQ') = $3)
           AND ($4::uuid IS NULL OR (COALESCE(d.scope_kind, 'HQ') = 'HALL' AND d.hall_id = $4::uuid))
         GROUP BY COALESCE(d.scope_kind, 'HQ'), CASE WHEN COALESCE(d.scope_kind, 'HQ') = 'HQ' THEN NULL ELSE d.hall_id END, h.name
         ORDER BY CASE WHEN COALESCE(d.scope_kind, 'HQ') = 'HQ' THEN 0 ELSE 1 END, SUM(fl.amount) DESC, h.name COLLATE "C"`,
        [q.dateFrom, q.dateTo, q.scopeKind, q.hallId],
      )).rows;

      let totExp = 0n, totStaff = 0n, totRent = 0n, totUtil = 0n, totLogi = 0n, totTravel = 0n, totInc = 0n;
      const rows: ExpenseStatsRow[] = matrixRows.map(r => {
        const sp = toMinor(r.staff_payroll);
        const mr = toMinor(r.mall_rent_comm);
        const mu = toMinor(r.mall_utility_misc);
        const lw = toMinor(r.logistics_warehouse);
        const tr = toMinor(r.travel_office_tax);
        const te = toMinor(r.total_expense);
        const oi = toMinor(r.other_income);
        totStaff += sp; totRent += mr; totUtil += mu; totLogi += lw; totTravel += tr; totExp += te; totInc += oi;
        return {
          scopeKind: r.scope_kind as FinanceScopeKind,
          hallId: r.hall_id ? String(r.hall_id) : null,
          unitName: String(r.unit_name),
          staffPayroll: formatMinorMoney(sp),
          mallRentComm: formatMinorMoney(mr),
          mallUtilityMisc: formatMinorMoney(mu),
          logisticsWarehouse: formatMinorMoney(lw),
          travelOfficeTax: formatMinorMoney(tr),
          totalExpense: formatMinorMoney(te),
          otherIncome: formatMinorMoney(oi),
        };
      });

      const drillTotalRow = (await query(
        `SELECT COUNT(*)::int AS total
         FROM naijue_erp.finance_document d
         JOIN naijue_erp.finance_document_line fl ON fl.document_id = d.id
         JOIN naijue_erp.finance_category fc ON fc.id = fl.category_id
         WHERE d.status = 'APPROVED'
           AND (
             ($5::text IS NULL AND d.doc_kind = 'EXPENSE')
             OR ($5::text IS NOT NULL AND fc.stat_group = $5 AND d.doc_kind = CASE WHEN $5 = 'INCOME_OTHER' THEN 'OTHER_INCOME' ELSE 'EXPENSE' END)
           )
           AND ($1::date IS NULL OR d.business_date >= $1::date)
           AND ($2::date IS NULL OR d.business_date <= $2::date)
           AND ($3::text = 'ALL' OR COALESCE(d.scope_kind, 'HQ') = $3)
           AND ($4::uuid IS NULL OR (COALESCE(d.scope_kind, 'HQ') = 'HALL' AND d.hall_id = $4::uuid))`,
        [q.dateFrom, q.dateTo, q.scopeKind, q.hallId, q.drillStatGroup],
      )).rows[0]!;
      const drilldownTotal = Number(drillTotalRow.total);

      const drillRows = (await query(
        `SELECT d.id AS document_id, d.number, d.doc_kind, to_char(d.business_date, 'YYYY-MM-DD') AS business_date, d.origin_kind,
                CASE WHEN COALESCE(d.scope_kind, 'HQ') = 'HQ' THEN '公司总部 / 公共费用' ELSE COALESCE(h.name, '未知营业厅') END AS unit_name,
                fc.code AS category_code, fc.name AS category_name, fc.stat_group,
                fl.amount::text AS amount, fl.purpose,
                COALESCE((SELECT string_agg(pa.name, '、' ORDER BY fs.line_no)
                          FROM naijue_erp.finance_document_settlement fs
                          JOIN naijue_erp.payment_account pa ON pa.id = fs.payment_account_id
                          WHERE fs.document_id = d.id), '') AS account_summary
         FROM naijue_erp.finance_document d
         JOIN naijue_erp.finance_document_line fl ON fl.document_id = d.id
         JOIN naijue_erp.finance_category fc ON fc.id = fl.category_id
         LEFT JOIN naijue_erp.hall h ON h.id = d.hall_id
         WHERE d.status = 'APPROVED'
           AND (
             ($5::text IS NULL AND d.doc_kind = 'EXPENSE')
             OR ($5::text IS NOT NULL AND fc.stat_group = $5 AND d.doc_kind = CASE WHEN $5 = 'INCOME_OTHER' THEN 'OTHER_INCOME' ELSE 'EXPENSE' END)
           )
           AND ($1::date IS NULL OR d.business_date >= $1::date)
           AND ($2::date IS NULL OR d.business_date <= $2::date)
           AND ($3::text = 'ALL' OR COALESCE(d.scope_kind, 'HQ') = $3)
           AND ($4::uuid IS NULL OR (COALESCE(d.scope_kind, 'HQ') = 'HALL' AND d.hall_id = $4::uuid))
         ORDER BY d.business_date DESC, d.number DESC, fl.line_no ASC
         LIMIT 500`,
        [q.dateFrom, q.dateTo, q.scopeKind, q.hallId, q.drillStatGroup],
      )).rows;

      const drilldown: ExpenseStatsDrillItem[] = drillRows.map(r => ({
        documentId: String(r.document_id),
        number: String(r.number),
        docKind: r.doc_kind as "EXPENSE" | "OTHER_INCOME",
        businessDate: isoDate(r.business_date),
        originKind: r.origin_kind as FinanceOriginKind,
        unitName: String(r.unit_name),
        categoryCode: String(r.category_code),
        categoryName: String(r.category_name),
        statGroup: r.stat_group as FinanceStatGroup,
        amount: formatMinorMoney(toMinor(r.amount)),
        purpose: r.purpose ? String(r.purpose) : null,
        accountSummary: String(r.account_summary ?? ""),
      }));

      return {
        rows,
        summary: {
          totalExpense: formatMinorMoney(totExp),
          staffPayroll: formatMinorMoney(totStaff),
          mallRentComm: formatMinorMoney(totRent),
          mallUtilityMisc: formatMinorMoney(totUtil),
          logisticsWarehouse: formatMinorMoney(totLogi),
          travelOfficeTax: formatMinorMoney(totTravel),
          totalOtherIncome: formatMinorMoney(totInc),
        },
        drilldown,
        drilldownTotal,
        drilldownTruncated: drilldownTotal > drilldown.length,
      };
    });
  }
}
