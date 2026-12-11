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
} from "../../../packages/domain/src/finance.ts";
import type { ActorContext } from "../../../packages/application/src/ports.ts";
import type {
  FinanceActorIdentity,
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
  FundAccountSalesDayItem,
  FundAccountSalesDayQuery,
  FundAccountSummaryQuery,
  FundAccountSummaryReport,
  FundAccountSummaryRow,
  PartyReconciliationQuery,
  PartyReconciliationReport,
  PartyReconciliationRow,
  PartyStatementEntry,
  PartyStatementQuery,
  PartyStatementReport,
  ProfitMissingCostItem,
  ProfitReport,
  ProfitReportDrillItem,
  ProfitReportQuery,
  ProfitReportRow,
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

function hhmm(value: unknown): string {
  if (!value) return "";
  const d = value instanceof Date ? value : new Date(String(value));
  if (Number.isNaN(d.getTime())) return "";
  const bj = new Date(d.getTime() + 8 * 3600 * 1000);
  return `${String(bj.getUTCHours()).padStart(2, "0")}:${String(bj.getUTCMinutes()).padStart(2, "0")}`;
}

function assertActive(signal: AbortSignal): void {
  if (signal.aborted) throw new DomainError("FINANCE_READ_ABORTED", "财务查询已取消");
}

const DOC_LINE_CATS_SQL = `(SELECT string_agg(fc.name, '、' ORDER BY fl.line_no) FROM naijue_erp.finance_document_line fl JOIN naijue_erp.finance_category fc ON fc.id = fl.category_id WHERE fl.document_id = d.id)`;
const DOC_SETTLE_ACCS_SQL = `(SELECT string_agg(DISTINCT pa.name, '、' ORDER BY pa.name) FROM naijue_erp.finance_document_settlement fs JOIN naijue_erp.payment_account pa ON pa.id = fs.payment_account_id WHERE fs.document_id = d.id)`;

function openingBucketSql(a: string, ft: string, pFrom: string, pTo: string): string {
  const initialOpening = `(${a}.source_kind = 'OPENING' AND (${ft}.first_tx_date IS NULL OR ${a}.business_date <= ${ft}.first_tx_date))`;
  return `(${pTo}::date IS NULL OR ${a}.business_date <= ${pTo}::date) AND (${initialOpening} OR (${pFrom}::date IS NOT NULL AND (${a}.business_date < ${pFrom}::date OR (${a}.source_kind = 'OPENING' AND ${a}.business_date = ${pFrom}::date))))`;
}

function periodBucketSql(a: string, ft: string, pFrom: string, pTo: string): string {
  const initialOpening = `(${a}.source_kind = 'OPENING' AND (${ft}.first_tx_date IS NULL OR ${a}.business_date <= ${ft}.first_tx_date))`;
  return `(${pTo}::date IS NULL OR ${a}.business_date <= ${pTo}::date) AND NOT (${initialOpening} OR (${pFrom}::date IS NOT NULL AND (${a}.business_date < ${pFrom}::date OR (${a}.source_kind = 'OPENING' AND ${a}.business_date = ${pFrom}::date))))`;
}

function mapCategoryRow(r: Record<string, unknown>): FinanceCategoryRecord {
  return {
    id: String(r.id), kind: String(r.kind) as FinanceCategoryKind, code: String(r.code), name: String(r.name),
    parentId: r.parent_id ? String(r.parent_id) : null, parentName: r.parent_name ? String(r.parent_name) : null,
    statGroup: String(r.stat_group) as FinanceStatGroup, includeInProfit: Boolean(r.include_in_profit),
    description: r.description ? String(r.description) : null, isLeaf: Boolean(r.is_leaf),
    enabled: Boolean(r.enabled), version: Number(r.version),
  };
}

function mapDrillItem(r: Record<string, unknown>, docKind: "EXPENSE" | "OTHER_INCOME"): ProfitReportDrillItem {
  return {
    documentId: String(r.document_id), number: String(r.number), docKind, businessDate: isoDate(r.business_date),
    categoryCode: String(r.category_code), categoryName: String(r.category_name),
    statGroup: String(r.stat_group) as FinanceStatGroup, amount: formatMinorMoney(toMinor(r.amount)),
    purpose: r.purpose ? String(r.purpose) : null,
  };
}

/** Shared SQL CTE for posted party balance movements (>0 party owes company, <0 company owes party). */
function partyMovementsCte(canViewPurchase: boolean): string {
  const bridgeOnlyNoteSql = canViewPurchase ? `NULLIF(BTRIM(b.note), '')` : `NULL::text`;
  const purchaseNoteSql = canViewPurchase
    ? `COALESCE(NULLIF(BTRIM(ph.note), ''), CASE WHEN ph.rn = 1 THEN NULLIF(BTRIM(ph.bridge_note), '') ELSE NULL END)`
    : `NULL::text`;
  return `
  party_movements AS (
    SELECT op.party_kind, op.party_id, op.opening_date AS business_date, 'OPENING'::text AS source_kind,
      NULL::uuid AS document_id, false AS has_detail_page, '期初结转'::text AS number,
      COALESCE(op.note, '期初往来结余') AS summary, '期初结转'::text AS scope_label, NULLIF(BTRIM(op.note), '') AS doc_note,
      ABS(op.net_receivable)::numeric(18,2) AS amount, 0::numeric(18,2) AS discount_amount,
      0::numeric(18,2) AS settled_amount, op.net_receivable::numeric(18,2) AS net_delta, 0 AS sort_rank
    FROM naijue_erp.finance_opening_party op
    UNION ALL
    SELECT 'SUPPLIER'::text AS party_kind, b.supplier_id AS party_id, b.business_date, 'PURCHASE'::text AS source_kind,
      b.id AS document_id, false AS has_detail_page, b.number,
      CASE WHEN b.business_type = 'PURCHASE_RETURN' THEN '采购退货' ELSE '采购进货' END || COALESCE(' · ' || b.warehouse_name, '') || '（历史桥接）' AS summary,
      COALESCE(NULLIF(BTRIM(b.warehouse_name), ''), '总仓') || CASE WHEN b.business_type = 'PURCHASE_RETURN' THEN '（退货）' ELSE '' END AS scope_label,
      ${bridgeOnlyNoteSql} AS doc_note,
      b.payable_amount::numeric(18,2) AS amount, 0::numeric(18,2) AS discount_amount, b.cash_paid_amount::numeric(18,2) AS settled_amount,
      (-(b.payable_amount - b.cash_paid_amount))::numeric(18,2) AS net_delta, 1 AS sort_rank
    FROM naijue_erp.finance_purchase_ap_bridge b
    WHERE b.status = 'APPROVED' AND (b.payable_amount <> 0 OR b.cash_paid_amount <> 0)
      AND NOT EXISTS (SELECT 1 FROM naijue_erp.purchase_header ph WHERE ph.number = b.number AND ph.supplier_id = b.supplier_id)
    UNION ALL
    SELECT 'SUPPLIER'::text AS party_kind, ph.supplier_id AS party_id, ph.business_date, 'PURCHASE'::text AS source_kind,
      ph.id AS document_id, true AS has_detail_page, ph.number,
      CASE ph.business_type WHEN 'RETURN' THEN '采购退货' ELSE '采购进货' END || COALESCE(' · ' || w.name, '') AS summary,
      COALESCE(NULLIF(BTRIM(w.name), ''), '总仓') || CASE ph.business_type WHEN 'RETURN' THEN '（退货）' ELSE '' END AS scope_label,
      ${purchaseNoteSql} AS doc_note,
      ABS(ph.total_amount)::numeric(18,2) AS amount, 0::numeric(18,2) AS discount_amount,
      (CASE WHEN ph.rn = 1 THEN COALESCE(ph.bridge_cash, 0) ELSE 0 END)::numeric(18,2) AS settled_amount,
      (-(ph.total_amount - CASE WHEN ph.rn = 1 THEN COALESCE(ph.bridge_cash, 0) ELSE 0 END))::numeric(18,2) AS net_delta, 1 AS sort_rank
    FROM (
      SELECT ph.*, b.cash_paid_amount AS bridge_cash${canViewPurchase ? ", b.note AS bridge_note" : ""},
             ROW_NUMBER() OVER (PARTITION BY ph.number, ph.supplier_id ORDER BY ph.created_at ASC NULLS LAST, ph.id ASC) AS rn
      FROM naijue_erp.purchase_header ph
      LEFT JOIN naijue_erp.finance_purchase_ap_bridge b ON b.number = ph.number AND b.supplier_id = ph.supplier_id AND b.status = 'APPROVED'
      WHERE ph.status = 'APPROVED'
    ) ph
    LEFT JOIN naijue_erp.warehouse w ON w.id = ph.warehouse_id
    WHERE ph.total_amount <> 0 OR (ph.rn = 1 AND COALESCE(ph.bridge_cash, 0) <> 0)
    UNION ALL
    SELECT 'CUSTOMER'::text AS party_kind, h.customer_id AS party_id, h.business_date, 'SALES'::text AS source_kind,
      h.id AS document_id, true AS has_detail_page, h.number,
      COALESCE(hl.name, CASE WHEN h.business_type = 'RETURN' AND h.net_due < 0 THEN '销售退货' WHEN h.business_type IN ('RETURN', 'EXCHANGE') THEN '销售换货' ELSE '销货单' END)
        || COALESCE(' · ' || sp.name, '')
        || CASE WHEN h.business_type = 'RETURN' AND h.net_due < 0 THEN '（退货）' WHEN h.business_type IN ('RETURN', 'EXCHANGE') THEN '（换货）' ELSE '' END
        || COALESCE(' · ' || NULLIF(BTRIM(h.note), ''), '') AS summary,
      COALESCE(NULLIF(BTRIM(hl.name), ''), '门店')
        || CASE WHEN h.business_type = 'RETURN' AND h.net_due < 0 THEN '（退货）' WHEN h.business_type IN ('RETURN', 'EXCHANGE') THEN '（换货）' ELSE '' END AS scope_label,
      NULLIF(BTRIM(h.note), '') AS doc_note,
      ABS(h.net_due)::numeric(18,2) AS amount, 0::numeric(18,2) AS discount_amount,
      COALESCE((SELECT SUM(CASE WHEN ss.direction = 'REFUND' THEN -ss.amount ELSE ss.amount END) FROM naijue_erp.sales_settlement ss WHERE ss.sales_id = h.id), 0)::numeric(18,2) AS settled_amount,
      (h.net_due - COALESCE((SELECT SUM(CASE WHEN ss.direction = 'REFUND' THEN -ss.amount ELSE ss.amount END) FROM naijue_erp.sales_settlement ss WHERE ss.sales_id = h.id), 0))::numeric(18,2) AS net_delta, 2 AS sort_rank
    FROM naijue_erp.sales_header h
    LEFT JOIN naijue_erp.hall hl ON hl.id = h.hall_id
    LEFT JOIN naijue_erp.staff sp ON sp.id = h.salesperson_id
    WHERE h.status = 'APPROVED' AND (h.net_due <> 0 OR EXISTS (SELECT 1 FROM naijue_erp.sales_settlement ss WHERE ss.sales_id = h.id AND ss.amount <> 0))
    UNION ALL
    SELECT d.party_kind, d.party_id, d.business_date, d.doc_kind AS source_kind,
      d.id AS document_id, true AS has_detail_page, d.number,
      COALESCE(NULLIF(d.note, ''), CASE d.doc_kind
        WHEN 'PAYMENT' THEN CASE WHEN d.total_amount < 0 THEN '往来退款' ELSE '往来付款' END
        WHEN 'RECEIPT' THEN CASE WHEN d.total_amount < 0 THEN '退回客户款' ELSE '往来回款' END
        WHEN 'EXPENSE' THEN '往来费用'
        ELSE CASE WHEN d.adjust_direction IN ('RECEIVABLE_UP', 'PAYABLE_DOWN') THEN '应收' ELSE '应付' END
      END) AS summary,
      CASE d.doc_kind
        WHEN 'PAYMENT' THEN COALESCE(${DOC_SETTLE_ACCS_SQL}, '往来付款')
        WHEN 'RECEIPT' THEN COALESCE(${DOC_SETTLE_ACCS_SQL}, '往来收款')
        -- Finance v6 folds retired WAREHOUSE expenses into 总部公共 (consistent with queryProfitReport getUnit & FUND_MOVEMENTS_CTE)
        WHEN 'EXPENSE' THEN CASE d.scope_kind WHEN 'HALL' THEN COALESCE(hl.name, '营业厅') ELSE '总部公共' END
        ELSE '手工欠账'
      END AS scope_label,
      NULLIF(BTRIM(d.note), '') AS doc_note,
      d.total_amount::numeric(18,2) AS amount, d.discount_amount::numeric(18,2) AS discount_amount,
      (CASE d.doc_kind WHEN 'EXPENSE' THEN COALESCE((SELECT SUM(fs.amount) FROM naijue_erp.finance_document_settlement fs WHERE fs.document_id = d.id), 0) WHEN 'PAYMENT' THEN d.total_amount WHEN 'RECEIPT' THEN d.total_amount ELSE 0 END)::numeric(18,2) AS settled_amount,
      (CASE d.doc_kind
        WHEN 'PAYMENT' THEN (d.total_amount + d.discount_amount)
        WHEN 'RECEIPT' THEN -(d.total_amount + d.discount_amount)
        WHEN 'PARTY_ADJUST' THEN CASE WHEN d.adjust_direction IN ('RECEIVABLE_UP', 'PAYABLE_DOWN') THEN d.total_amount ELSE -d.total_amount END
        WHEN 'EXPENSE' THEN -(d.total_amount - COALESCE((SELECT SUM(fs.amount) FROM naijue_erp.finance_document_settlement fs WHERE fs.document_id = d.id), 0))
        ELSE 0
      END)::numeric(18,2) AS net_delta, 3 AS sort_rank
    FROM naijue_erp.finance_document d
    LEFT JOIN naijue_erp.hall hl ON hl.id = d.hall_id
    WHERE d.status = 'APPROVED' AND d.party_id IS NOT NULL AND d.doc_kind IN ('PAYMENT', 'RECEIPT', 'PARTY_ADJUST', 'EXPENSE')
  )
`;
}

/** Shared SQL CTE for posted fund account movements (signed delta). */
function fundMovementsCte(canViewPurchase: boolean): string {
  const purchaseBridgeNoteSql = canViewPurchase
    ? `COALESCE(NULLIF(BTRIM(b.note), ''), (SELECT NULLIF(BTRIM(ph.note), '') FROM naijue_erp.purchase_header ph WHERE ph.number = b.number AND ph.supplier_id = b.supplier_id AND ph.status = 'APPROVED' ORDER BY ph.created_at ASC NULLS LAST, ph.id ASC LIMIT 1))`
    : `NULL::text`;
  return `
  fund_movements AS (
    SELECT f.payment_account_id AS account_id, f.opening_date AS business_date, 'OPENING'::text AS source_kind,
      NULL::uuid AS document_id, '期初结转'::text AS number, COALESCE(f.note, '期初资金余额') AS summary,
      '期初资金结转'::text AS scope_label, NULLIF(BTRIM(f.note), '') AS doc_note,
      f.amount::numeric(18,2) AS delta, 0 AS sort_rank, '0:' || f.payment_account_id::text AS tie_key
    FROM naijue_erp.finance_opening_fund f
    UNION ALL
    SELECT ss.payment_account_id AS account_id, h.business_date, 'SALES'::text AS source_kind,
      h.id AS document_id, h.number,
      COALESCE(hl.name, c.name, '零售') || CASE WHEN ss.direction = 'REFUND' THEN ' · 销售退款' ELSE ' · 销售收银' END AS summary,
      COALESCE(NULLIF(BTRIM(hl.name), ''), NULLIF(BTRIM(c.name), ''), '零售') || CASE WHEN hl.name IS NOT NULL AND NULLIF(BTRIM(c.name), '') IS NOT NULL THEN ' · ' || c.name ELSE '' END AS scope_label,
      NULLIF(BTRIM(h.note), '') AS doc_note,
      CASE WHEN ss.direction = 'REFUND' THEN -ss.amount ELSE ss.amount END::numeric(18,2) AS delta, 1 AS sort_rank,
      '1:' || LPAD(ss.line_no::text, 6, '0') || ':' || ss.id::text AS tie_key
    FROM naijue_erp.sales_settlement ss
    JOIN naijue_erp.sales_header h ON h.id = ss.sales_id
    LEFT JOIN naijue_erp.hall hl ON hl.id = h.hall_id
    LEFT JOIN naijue_erp.customer c ON c.id = h.customer_id
    WHERE h.status = 'APPROVED' AND ss.amount > 0
    UNION ALL
    SELECT b.payment_account_id AS account_id, b.business_date, 'PURCHASE'::text AS source_kind,
      b.id AS document_id, b.number, COALESCE(sup.name, '供应商') || ' · 采购现付' AS summary,
      COALESCE(sup.name, '供应商') AS scope_label,
      ${purchaseBridgeNoteSql} AS doc_note,
      (-b.cash_paid_amount)::numeric(18,2) AS delta, 2 AS sort_rank, '2:' || b.id::text AS tie_key
    FROM naijue_erp.finance_purchase_ap_bridge b
    LEFT JOIN naijue_erp.supplier sup ON sup.id = b.supplier_id
    WHERE b.status = 'APPROVED' AND b.payment_account_id IS NOT NULL AND b.cash_paid_amount <> 0
      AND (NOT EXISTS (SELECT 1 FROM naijue_erp.purchase_header ph WHERE ph.number = b.number AND ph.supplier_id = b.supplier_id)
        OR EXISTS (SELECT 1 FROM naijue_erp.purchase_header ph WHERE ph.number = b.number AND ph.supplier_id = b.supplier_id AND ph.status = 'APPROVED'))
    UNION ALL
    SELECT fs.payment_account_id AS account_id, d.business_date, d.doc_kind AS source_kind,
      d.id AS document_id, d.number,
      COALESCE(CASE WHEN d.doc_kind = 'EXPENSE' THEN CASE d.scope_kind WHEN 'HALL' THEN COALESCE(hl.name, '营业厅') ELSE '总部公共' END || ' · ' || COALESCE(${DOC_LINE_CATS_SQL}, '日常费用') END, sup.name, cust.name, ${DOC_LINE_CATS_SQL}, d.note, d.doc_kind) || COALESCE(' · ' || NULLIF(d.note, ''), '') AS summary,
      CASE
        WHEN d.doc_kind = 'EXPENSE' THEN CASE d.scope_kind WHEN 'HALL' THEN COALESCE(hl.name, '营业厅') ELSE '总部公共' END || COALESCE(' · ' || NULLIF(${DOC_LINE_CATS_SQL}, ''), '')
        WHEN d.doc_kind = 'OTHER_INCOME' THEN '总部公共' || COALESCE(' · ' || NULLIF(${DOC_LINE_CATS_SQL}, ''), '')
        ELSE COALESCE(sup.name, cust.name, '往来单位')
      END AS scope_label,
      NULLIF(BTRIM(d.note), '') AS doc_note,
      CASE WHEN d.doc_kind IN ('RECEIPT', 'OTHER_INCOME') THEN fs.amount ELSE -fs.amount END::numeric(18,2) AS delta, 3 AS sort_rank,
      '3:' || LPAD(fs.line_no::text, 6, '0') || ':' || fs.id::text AS tie_key
    FROM naijue_erp.finance_document_settlement fs
    JOIN naijue_erp.finance_document d ON d.id = fs.document_id
    LEFT JOIN naijue_erp.hall hl ON hl.id = d.hall_id
    LEFT JOIN naijue_erp.supplier sup ON d.party_kind = 'SUPPLIER' AND sup.id = d.party_id
    LEFT JOIN naijue_erp.customer cust ON d.party_kind = 'CUSTOMER' AND cust.id = d.party_id
    WHERE d.status = 'APPROVED' AND d.doc_kind IN ('PAYMENT', 'RECEIPT', 'EXPENSE', 'OTHER_INCOME')
    UNION ALL
    SELECT d.from_account_id AS account_id, d.business_date, 'ACCOUNT_TRANSFER'::text AS source_kind,
      d.id AS document_id, d.number, '转出至 ' || COALESCE(to_acc.name, '目标账户') || COALESCE(' · ' || NULLIF(d.note, ''), '') AS summary,
      '转出至 ' || COALESCE(to_acc.name, '目标账户') AS scope_label, NULLIF(BTRIM(d.note), '') AS doc_note,
      (-d.total_amount)::numeric(18,2) AS delta, 4 AS sort_rank, '4:' || d.id::text || ':out' AS tie_key
    FROM naijue_erp.finance_document d
    LEFT JOIN naijue_erp.payment_account to_acc ON to_acc.id = d.to_account_id
    WHERE d.status = 'APPROVED' AND d.doc_kind = 'ACCOUNT_TRANSFER'
    UNION ALL
    SELECT d.to_account_id AS account_id, d.business_date, 'ACCOUNT_TRANSFER'::text AS source_kind,
      d.id AS document_id, d.number, '自 ' || COALESCE(from_acc.name, '来源账户') || ' 转入' || COALESCE(' · ' || NULLIF(d.note, ''), '') AS summary,
      '自 ' || COALESCE(from_acc.name, '来源账户') || ' 转入' AS scope_label, NULLIF(BTRIM(d.note), '') AS doc_note,
      d.total_amount::numeric(18,2) AS delta, 4 AS sort_rank, '4:' || d.id::text || ':in' AS tie_key
    FROM naijue_erp.finance_document d
    LEFT JOIN naijue_erp.payment_account from_acc ON from_acc.id = d.from_account_id
    WHERE d.status = 'APPROVED' AND d.doc_kind = 'ACCOUNT_TRANSFER'
  )
`;
}

export class PostgresFinanceQueryReader implements FinanceQueryReader {
  private readonly pool: PgPool;
  constructor(pool: PgPool) {
    this.pool = pool;
  }

  private snapshot<T>(actor: ActorContext, signal: AbortSignal, work: (query: PgQuery, identity: FinanceActorIdentity) => Promise<T>): Promise<T> {
    return runRepeatableReadSnapshot(this.pool, {
      assertActive: () => assertActive(signal),
      label: "Finance read",
      checkAfterQuery: true,
    }, async query => {
      const identity = await assertFinanceActor(query, actor, false);
      return work(query, identity);
    });
  }

  async readReferences(actor: ActorContext, signal: AbortSignal): Promise<FinanceReferencesResult> {
    return this.snapshot(actor, signal, async query => {
      const hallsRes = await query(`SELECT id, name, enabled FROM naijue_erp.hall ORDER BY enabled DESC, name COLLATE "C"`);
      const methodsRes = await query(`SELECT id, name, enabled FROM naijue_erp.payment_method ORDER BY enabled DESC, name COLLATE "C"`);
      const accountsRes = await query(`
          WITH ${fundMovementsCte(false)},
          bal AS (SELECT account_id, COALESCE(SUM(delta), 0)::numeric AS bal FROM fund_movements GROUP BY account_id)
          SELECT pa.id, pa.name, pa.enabled, pa.payment_method_id, pm.name AS payment_method_name,
                 COALESCE(bal.bal, 0)::text AS current_balance
          FROM naijue_erp.payment_account pa
          JOIN naijue_erp.payment_method pm ON pm.id = pa.payment_method_id
          LEFT JOIN bal ON bal.account_id = pa.id
          ORDER BY pa.enabled DESC, pa.name COLLATE "C"
        `);
      const catsRes = await query(`
          SELECT c.id, c.kind, c.code, c.name, c.parent_id, p.name AS parent_name,
                 c.stat_group, c.include_in_profit, c.description, c.is_leaf, c.enabled, c.version
          FROM naijue_erp.finance_category c
          LEFT JOIN naijue_erp.finance_category p ON p.id = c.parent_id
          ORDER BY c.kind, c.enabled DESC, c.code COLLATE "C"
        `);
      const recentRes = await query(`
          SELECT l.category_id, COUNT(*)::int AS cnt
          FROM naijue_erp.finance_document_line l
          JOIN naijue_erp.finance_document d ON d.id = l.document_id
          JOIN naijue_erp.finance_category c ON c.id = l.category_id
          WHERE d.doc_kind = 'EXPENSE' AND d.status = 'APPROVED' AND c.enabled = true AND c.is_leaf = true
          GROUP BY l.category_id
          ORDER BY cnt DESC, l.category_id
          LIMIT 8
        `);
      const partiesRes = await query(`
          WITH all_parties AS (
            SELECT 'SUPPLIER'::text AS kind, id, code, name, enabled FROM naijue_erp.supplier
            UNION ALL
            SELECT 'CUSTOMER'::text AS kind, id, code, name, enabled FROM naijue_erp.customer
          )
          SELECT ap.kind, ap.id, ap.code, ap.name, ap.enabled,
                 COALESCE(bal.net_receivable, 0)::text AS net_receivable,
                 COALESCE(bal.tx_count, 0)::int AS tx_count
          FROM all_parties ap
          LEFT JOIN naijue_erp.party_balance_summary bal
            ON bal.party_kind = ap.kind AND bal.party_id = ap.id
          ORDER BY ap.kind DESC, ap.enabled DESC, ap.name COLLATE "C"
        `);

      return {
        halls: hallsRes.rows.map(r => ({ id: String(r.id), name: String(r.name), enabled: Boolean(r.enabled) })),
        paymentMethods: methodsRes.rows.map(r => ({ id: String(r.id), name: String(r.name), enabled: Boolean(r.enabled) })),
        accounts: accountsRes.rows.map(r => ({
          id: String(r.id), name: String(r.name), enabled: Boolean(r.enabled),
          paymentMethodId: String(r.payment_method_id), paymentMethodName: String(r.payment_method_name),
          group: classifyFundAccountGroup(String(r.name)), currentBalance: formatMinorMoney(toMinor(r.current_balance)),
        })),
        categories: catsRes.rows.map(mapCategoryRow),
        recentExpenseCategoryIds: recentRes.rows.map(r => String(r.category_id)),
        parties: partiesRes.rows.map(r => {
          const kind = String(r.kind) as FinancePartyKind, code = String(r.code), name = String(r.name);
          return {
            kind, id: String(r.id), code, name, enabled: Boolean(r.enabled),
            netReceivable: formatMinorMoney(toMinor(r.net_receivable)),
            isRetail: kind === "CUSTOMER" && (code.startsWith("AC-05-") || name.includes("零售")),
            txCount: Number(r.tx_count ?? 0),
          };
        }),
      };
    });
  }

  async listDocuments(actor: ActorContext, q: FinanceDocumentListQuery, signal: AbortSignal): Promise<FinanceDocumentListPage> {
    return this.snapshot(actor, signal, async query => {
      const conds: string[] = [];
      const params: unknown[] = [];
      const add = (val: unknown) => { params.push(val); return `$${params.length}`; };

      if (q.docKinds && q.docKinds.length > 0) conds.push(`d.doc_kind = ANY(${add(q.docKinds)}::text[])`);
      else if (q.docKind !== "ALL") conds.push(`d.doc_kind = ${add(q.docKind)}`);

      if (q.status !== "ALL") conds.push(`d.status = ${add(q.status)}`);
      else conds.push(`d.status <> 'VOID'`);

      if (q.dateFrom) conds.push(`d.business_date >= ${add(q.dateFrom)}::date`);
      if (q.dateTo) conds.push(`d.business_date <= ${add(q.dateTo)}::date`);
      if (q.partyKind) conds.push(`d.party_kind = ${add(q.partyKind)}`);
      if (q.partyId) conds.push(`d.party_id = ${add(q.partyId)}::uuid`);
      if (q.scopeKind === "HQ") conds.push(`d.scope_kind IN ('HQ', 'WAREHOUSE')`);
      else if (q.scopeKind) conds.push(`d.scope_kind = ${add(q.scopeKind)}`);
      if (q.hallId) conds.push(`d.hall_id = ${add(q.hallId)}::uuid`);
      if (q.adjustSign === "PAYABLE") conds.push(`d.adjust_direction IN ('PAYABLE_UP', 'RECEIVABLE_DOWN')`);
      else if (q.adjustSign === "RECEIVABLE") conds.push(`d.adjust_direction IN ('RECEIVABLE_UP', 'PAYABLE_DOWN')`);
      let accountParam: string | null = null;
      let methodParam: string | null = null;
      if (q.accountId) {
        accountParam = add(q.accountId);
        conds.push(`(d.from_account_id = ${accountParam}::uuid OR d.to_account_id = ${accountParam}::uuid OR EXISTS (SELECT 1 FROM naijue_erp.finance_document_settlement fs WHERE fs.document_id = d.id AND fs.payment_account_id = ${accountParam}::uuid))`);
      } else if (q.paymentMethodId) {
        methodParam = add(q.paymentMethodId);
        conds.push(`(COALESCE(d.from_payment_method_id, fa.payment_method_id) = ${methodParam}::uuid OR COALESCE(d.to_payment_method_id, ta.payment_method_id) = ${methodParam}::uuid OR EXISTS (SELECT 1 FROM naijue_erp.finance_document_settlement fs JOIN naijue_erp.payment_account pa_f ON pa_f.id = fs.payment_account_id WHERE fs.document_id = d.id AND COALESCE(fs.payment_method_id, pa_f.payment_method_id) = ${methodParam}::uuid))`);
      }
      if (q.search) {
        const p = add(`%${q.search}%`);
        conds.push(`(
          d.number ILIKE ${p} OR COALESCE(d.source_number, '') ILIKE ${p} OR COALESCE(d.note, '') ILIKE ${p}
          OR COALESCE(sup.name, cust.name, '') ILIKE ${p}
          OR COALESCE(hl.name, '') ILIKE ${p}
          OR EXISTS (
            SELECT 1 FROM naijue_erp.finance_document_line fl
            JOIN naijue_erp.finance_category fc ON fc.id = fl.category_id
            WHERE fl.document_id = d.id AND (fc.name ILIKE ${p} OR fc.code ILIKE ${p} OR COALESCE(fl.purpose, '') ILIKE ${p})
          )
        )`);
      }
      const whereSql = conds.length > 0 ? `WHERE ${conds.join(" AND ")}` : "";
      const fromSql = `
        FROM naijue_erp.finance_document d
        LEFT JOIN naijue_erp.supplier sup ON d.party_kind = 'SUPPLIER' AND sup.id = d.party_id
        LEFT JOIN naijue_erp.customer cust ON d.party_kind = 'CUSTOMER' AND cust.id = d.party_id
        LEFT JOIN naijue_erp.hall hl ON hl.id = d.hall_id
        LEFT JOIN naijue_erp.payment_account fa ON fa.id = d.from_account_id
        LEFT JOIN naijue_erp.payment_account ta ON ta.id = d.to_account_id
        LEFT JOIN naijue_erp.staff cs ON cs.id = d.created_by_staff_id
      `;

      const settlementScopeCond = accountParam
        ? ` AND fs.payment_account_id = ${accountParam}::uuid`
        : methodParam
          ? ` AND COALESCE(fs.payment_method_id, pa.payment_method_id) = ${methodParam}::uuid`
          : "";
      const settledExpr = accountParam
        ? `CASE WHEN d.doc_kind = 'ACCOUNT_TRANSFER' THEN d.total_amount WHEN d.doc_kind = 'PARTY_ADJUST' THEN 0::numeric ELSE COALESCE((SELECT SUM(fs.amount) FROM naijue_erp.finance_document_settlement fs WHERE fs.document_id = d.id AND fs.payment_account_id = ${accountParam}::uuid), 0) END`
        : methodParam
          ? `CASE WHEN d.doc_kind = 'ACCOUNT_TRANSFER' THEN d.total_amount WHEN d.doc_kind = 'PARTY_ADJUST' THEN 0::numeric ELSE COALESCE((SELECT SUM(fs.amount) FROM naijue_erp.finance_document_settlement fs JOIN naijue_erp.payment_account pa_f ON pa_f.id = fs.payment_account_id WHERE fs.document_id = d.id AND COALESCE(fs.payment_method_id, pa_f.payment_method_id) = ${methodParam}::uuid), 0) END`
          : `CASE WHEN d.doc_kind = 'ACCOUNT_TRANSFER' THEN d.total_amount WHEN d.doc_kind = 'PARTY_ADJUST' THEN 0::numeric ELSE COALESCE((SELECT SUM(fs.amount) FROM naijue_erp.finance_document_settlement fs WHERE fs.document_id = d.id), 0) END`;

      const summaryRes = await query(`
          SELECT
            COUNT(*)::int AS total,
            COUNT(*) FILTER (WHERE d.status = 'APPROVED')::int AS active_count,
            COUNT(*) FILTER (WHERE d.status = 'DRAFT')::int AS draft_count,
            COALESCE(SUM(d.total_amount) FILTER (WHERE d.status = 'APPROVED'), 0)::text AS total_amount,
            COALESCE(SUM(${settledExpr}) FILTER (WHERE d.status = 'APPROVED'), 0)::text AS settled_amount,
            COALESCE(SUM(CASE WHEN d.doc_kind = 'PARTY_ADJUST' THEN d.total_amount ELSE (${settledExpr}) END) FILTER (WHERE d.status = 'APPROVED' AND (d.doc_kind IN ('EXPENSE', 'RECEIPT') OR (d.doc_kind = 'PARTY_ADJUST' AND d.adjust_direction IN ('RECEIVABLE_UP', 'PAYABLE_DOWN')))), 0)::text AS primary_amount,
            COALESCE(SUM(CASE WHEN d.doc_kind = 'PARTY_ADJUST' THEN d.total_amount ELSE (${settledExpr}) END) FILTER (WHERE d.status = 'APPROVED' AND (d.doc_kind IN ('PAYMENT', 'OTHER_INCOME') OR (d.doc_kind = 'PARTY_ADJUST' AND d.adjust_direction IN ('PAYABLE_UP', 'RECEIVABLE_DOWN')))), 0)::text AS secondary_amount,
            COALESCE(SUM(d.discount_amount) FILTER (WHERE d.status = 'APPROVED'), 0)::text AS total_discount,
            md5(
              COALESCE(string_agg(
                d.id::text || ':' || d.version::text || ':' || COALESCE(sup.name, cust.name, '') || ':' || COALESCE(hl.name, '') || ':' || COALESCE(fa.name, '') || ':' || COALESCE(ta.name, ''),
                ',' ORDER BY d.business_date DESC, d.created_at DESC, d.id DESC
              ), '')
              || '|' || COALESCE((SELECT string_agg(id::text || ':' || name, ',' ORDER BY id) FROM naijue_erp.payment_account), '')
              || '|' || COALESCE((SELECT string_agg(id::text || ':' || name, ',' ORDER BY id) FROM naijue_erp.finance_category), '')
            ) AS snapshot_digest
          ${fromSql} ${whereSql}
        `, params);
      const tabCountsRes = await query(`
          SELECT
            COUNT(*) FILTER (WHERE doc_kind IN ('EXPENSE', 'PAYMENT') AND status <> 'VOID')::int AS expense_cnt,
            COUNT(*) FILTER (WHERE doc_kind IN ('RECEIPT', 'OTHER_INCOME') AND status <> 'VOID')::int AS receipt_cnt,
            COUNT(*) FILTER (WHERE doc_kind = 'ACCOUNT_TRANSFER' AND status <> 'VOID')::int AS transfer_cnt,
            COUNT(*) FILTER (WHERE doc_kind = 'PARTY_ADJUST' AND status <> 'VOID')::int AS adjust_cnt
          FROM naijue_erp.finance_document
        `);
      const sumRow = summaryRes.rows[0]!;
      const tabRow = tabCountsRes.rows[0]!;

      const effectiveLimit = q.pageSize === 0 ? 10_000 : q.pageSize;
      const effectiveOffset = q.pageSize === 0 ? 0 : (q.page - 1) * q.pageSize;
      const limitP = add(effectiveLimit);
      const offsetP = add(effectiveOffset);
      const itemsRes = await query(`
        SELECT d.id, d.number, d.doc_kind, d.business_date, d.status, d.origin_kind, d.source_number,
               d.party_kind, d.party_id, COALESCE(sup.name, cust.name) AS party_name,
               d.adjust_direction, d.scope_kind, d.hall_id, hl.name AS hall_name,
               fa.name AS from_account_name, ta.name AS to_account_name,
               d.total_amount::text, (${settledExpr})::text AS settled_amount, d.discount_amount::text, d.note,
               COALESCE(cs.name, d.source_creator_name) AS creator_name, d.version,
               CASE
                 WHEN d.doc_kind = 'ACCOUNT_TRANSFER' THEN COALESCE(fa.name, '') || ' → ' || COALESCE(ta.name, '')
                 WHEN d.doc_kind = 'PARTY_ADJUST' THEN '不动资金'
                 ELSE COALESCE((
                   SELECT CASE
                     WHEN COUNT(DISTINCT pa.id) = 0 THEN '挂往来账'
                     WHEN COUNT(DISTINCT pa.id) = 1 THEN MAX(pa.name)
                     ELSE MIN(pa.name) || ' 等' || COUNT(DISTINCT pa.id)::text || '户'
                   END
                   FROM naijue_erp.finance_document_settlement fs
                   JOIN naijue_erp.payment_account pa ON pa.id = fs.payment_account_id
                   WHERE fs.document_id = d.id${settlementScopeCond}
                 ), '')
               END AS account_summary,
               COALESCE((
                 SELECT string_agg(fc.name, '、' ORDER BY fl.line_no)
                 FROM naijue_erp.finance_document_line fl
                 JOIN naijue_erp.finance_category fc ON fc.id = fl.category_id
                 WHERE fl.document_id = d.id
               ), '') AS category_summary
        ${fromSql} ${whereSql}
        ORDER BY d.business_date DESC, d.created_at DESC, d.id DESC
        LIMIT ${limitP} OFFSET ${offsetP}
      `, params);

      const items: FinanceDocumentListItem[] = itemsRes.rows.map(r => ({
        id: String(r.id), number: String(r.number), docKind: String(r.doc_kind) as FinanceDocKind,
        businessDate: isoDate(r.business_date), status: String(r.status) as FinanceDocStatus,
        originKind: String(r.origin_kind) as FinanceOriginKind, sourceNumber: r.source_number ? String(r.source_number) : null,
        partyKind: r.party_kind ? String(r.party_kind) as FinancePartyKind : null, partyId: r.party_id ? String(r.party_id) : null,
        partyName: r.party_name ? String(r.party_name) : null, adjustDirection: r.adjust_direction ? String(r.adjust_direction) as FinanceAdjustDirection : null,
        scopeKind: r.scope_kind ? String(r.scope_kind) as FinanceScopeKind : null, hallId: r.hall_id ? String(r.hall_id) : null,
        hallName: r.hall_name ? String(r.hall_name) : null, fromAccountName: r.from_account_name ? String(r.from_account_name) : null,
        toAccountName: r.to_account_name ? String(r.to_account_name) : null, accountSummary: String(r.account_summary ?? ""),
        categorySummary: String(r.category_summary ?? ""), totalAmount: formatMinorMoney(toMinor(r.total_amount)),
        settledAmount: formatMinorMoney(toMinor(r.settled_amount ?? r.total_amount)), discountAmount: formatMinorMoney(toMinor(r.discount_amount)),
        note: r.note ? String(r.note) : null, creatorName: r.creator_name ? String(r.creator_name) : null, version: Number(r.version),
      }));

      return {
        items, total: Number(sumRow.total), page: q.page, pageSize: q.pageSize,
        ...(sumRow.snapshot_digest !== undefined ? { snapshotDigest: String(sumRow.snapshot_digest) } : {}),
        tabCounts: { expense: Number(tabRow.expense_cnt), receipt: Number(tabRow.receipt_cnt), transfer: Number(tabRow.transfer_cnt), debtAdjust: Number(tabRow.adjust_cnt) },
        summary: {
          activeCount: Number(sumRow.active_count), draftCount: Number(sumRow.draft_count),
          totalAmount: formatMinorMoney(toMinor(sumRow.total_amount)), settledAmount: formatMinorMoney(toMinor(sumRow.settled_amount ?? sumRow.total_amount)),
          primaryAmount: formatMinorMoney(toMinor(sumRow.primary_amount)), secondaryAmount: formatMinorMoney(toMinor(sumRow.secondary_amount)),
          totalDiscount: formatMinorMoney(toMinor(sumRow.total_discount)),
        },
      };
    });
  }

  async getDocumentDetail(actor: ActorContext, id: string, signal: AbortSignal): Promise<FinanceDocumentDetail> {
    return this.snapshot(actor, signal, async query => {
      const headerRes = await query(`
        SELECT d.*,
               COALESCE(sup.name, cust.name) AS party_name,
               hl.name AS hall_name,
               fa.name AS from_account_name,
               ta.name AS to_account_name,
               COALESCE(cs.name, d.source_creator_name) AS creator_name
        FROM naijue_erp.finance_document d
        LEFT JOIN naijue_erp.supplier sup ON d.party_kind = 'SUPPLIER' AND sup.id = d.party_id
        LEFT JOIN naijue_erp.customer cust ON d.party_kind = 'CUSTOMER' AND cust.id = d.party_id
        LEFT JOIN naijue_erp.hall hl ON hl.id = d.hall_id
        LEFT JOIN naijue_erp.payment_account fa ON fa.id = d.from_account_id
        LEFT JOIN naijue_erp.payment_account ta ON ta.id = d.to_account_id
        LEFT JOIN naijue_erp.staff cs ON cs.id = d.created_by_staff_id
        WHERE d.id = $1::uuid
      `, [id]);
      requireDomain(headerRes.rows.length === 1, "FINANCE_NOT_FOUND", "单据不存在");
      const h = headerRes.rows[0]!;

      const linesRes = await query(`
          SELECT l.id, l.line_no, l.category_id, c.code AS category_code, c.name AS category_name, c.stat_group, l.amount::text, l.purpose
          FROM naijue_erp.finance_document_line l
          JOIN naijue_erp.finance_category c ON c.id = l.category_id
          WHERE l.document_id = $1::uuid
          ORDER BY l.line_no
        `, [id]);
      const settlesRes = await query(`
          SELECT s.id, s.line_no, s.payment_account_id, pa.name AS payment_account_name, COALESCE(s.payment_method_id, pa.payment_method_id) AS payment_method_id, pm.name AS payment_method_name, s.amount::text
          FROM naijue_erp.finance_document_settlement s
          JOIN naijue_erp.payment_account pa ON pa.id = s.payment_account_id
          LEFT JOIN naijue_erp.payment_method pm ON pm.id = COALESCE(s.payment_method_id, pa.payment_method_id)
          WHERE s.document_id = $1::uuid
          ORDER BY s.line_no
        `, [id]);
      const partyBalRes = h.party_kind && h.party_id
        ? await query(`
              SELECT COALESCE((
                SELECT net_receivable
                FROM naijue_erp.party_balance_summary
                WHERE party_kind = $1 AND party_id = $2::uuid
              ), 0)::text AS bal
            `, [h.party_kind, h.party_id])
        : { rows: [] };

      return {
        id: String(h.id), number: String(h.number), docKind: String(h.doc_kind) as FinanceDocKind,
        businessDate: isoDate(h.business_date), status: String(h.status) as FinanceDocStatus,
        originKind: String(h.origin_kind) as FinanceOriginKind, sourceNumber: h.source_number ? String(h.source_number) : null,
        partyKind: h.party_kind ? String(h.party_kind) as FinancePartyKind : null, partyId: h.party_id ? String(h.party_id) : null,
        partyName: h.party_name ? String(h.party_name) : null,
        partyCurrentNetReceivable: partyBalRes.rows[0] ? formatMinorMoney(toMinor(partyBalRes.rows[0].bal)) : null,
        adjustDirection: h.adjust_direction ? String(h.adjust_direction) as FinanceAdjustDirection : null,
        scopeKind: h.scope_kind ? String(h.scope_kind) as FinanceScopeKind : null, hallId: h.hall_id ? String(h.hall_id) : null,
        hallName: h.hall_name ? String(h.hall_name) : null, fromAccountId: h.from_account_id ? String(h.from_account_id) : null,
        fromAccountName: h.from_account_name ? String(h.from_account_name) : null, toAccountId: h.to_account_id ? String(h.to_account_id) : null,
        toAccountName: h.to_account_name ? String(h.to_account_name) : null, totalAmount: formatMinorMoney(toMinor(h.total_amount)),
        discountAmount: formatMinorMoney(toMinor(h.discount_amount)), excludeFromProfit: Boolean(h.exclude_from_profit),
        includeInProfit: Boolean(h.include_in_profit),
        note: h.note ? String(h.note) : null, creatorName: h.creator_name ? String(h.creator_name) : null,
        createdAt: isoTimestamp(h.created_at), updatedAt: isoTimestamp(h.updated_at), version: Number(h.version),
        lines: linesRes.rows.map(r => ({
          id: String(r.id), lineNo: Number(r.line_no), categoryId: String(r.category_id), categoryCode: String(r.category_code),
          categoryName: String(r.category_name), statGroup: String(r.stat_group) as FinanceStatGroup,
          amount: formatMinorMoney(toMinor(r.amount)), purpose: r.purpose ? String(r.purpose) : null,
        })),
        settlements: settlesRes.rows.map(r => ({
          id: String(r.id), lineNo: Number(r.line_no), paymentAccountId: String(r.payment_account_id),
          paymentAccountName: String(r.payment_account_name), paymentMethodId: r.payment_method_id ? String(r.payment_method_id) : null,
          paymentMethodName: r.payment_method_name ? String(r.payment_method_name) : null, amount: formatMinorMoney(toMinor(r.amount)),
        })),
      };
    });
  }

  async listCategories(actor: ActorContext, q: FinanceCategoryListQuery, signal: AbortSignal): Promise<readonly FinanceCategoryRecord[]> {
    return this.snapshot(actor, signal, async query => {
      const conds: string[] = [];
      const params: unknown[] = [];
      const add = (val: unknown) => { params.push(val); return `$${params.length}`; };
      if (q.kind !== "ALL") conds.push(`c.kind = ${add(q.kind)}`);
      if (q.enabled === "ENABLED") conds.push(`c.enabled = true`);
      else if (q.enabled === "DISABLED") conds.push(`c.enabled = false`);
      if (q.search) {
        const p = add(`%${q.search}%`);
        conds.push(`(c.code ILIKE ${p} OR c.name ILIKE ${p})`);
      }
      const whereSql = conds.length > 0 ? `WHERE ${conds.join(" AND ")}` : "";
      const res = await query(`
        SELECT c.id, c.kind, c.code, c.name, c.parent_id, p.name AS parent_name,
               c.stat_group, c.include_in_profit, c.description, c.is_leaf, c.enabled, c.version
        FROM naijue_erp.finance_category c
        LEFT JOIN naijue_erp.finance_category p ON p.id = c.parent_id
        ${whereSql}
        ORDER BY c.kind, c.enabled DESC, c.code COLLATE "C"
      `, params);
      return res.rows.map(mapCategoryRow);
    });
  }

  async queryPartyReconciliation(actor: ActorContext, q: PartyReconciliationQuery, signal: AbortSignal): Promise<PartyReconciliationReport> {
    return this.snapshot(actor, signal, async query => {
      const params: unknown[] = [q.dateFrom, q.dateTo];
      const conds: string[] = [];
      if (q.partyKind !== "ALL") { params.push(q.partyKind); conds.push(`ap.party_kind = $${params.length}`); }
      if (q.search) { params.push(`%${q.search}%`); conds.push(`(ap.code ILIKE $${params.length} OR ap.name ILIKE $${params.length})`); }
      const whereSql = conds.length > 0 ? `WHERE ${conds.join(" AND ")}` : "";

      const res = await query(`
          WITH ${partyMovementsCte(false)},
          all_parties AS (
            SELECT 'SUPPLIER'::text AS party_kind, id AS party_id, code, name FROM naijue_erp.supplier
            UNION ALL
            SELECT 'CUSTOMER'::text AS party_kind, id AS party_id, code, name FROM naijue_erp.customer
          ),
          first_tx AS (
            SELECT party_kind, party_id, MIN(business_date) AS first_tx_date
            FROM party_movements
            WHERE source_kind <> 'OPENING'
            GROUP BY party_kind, party_id
          ),
          agg AS (
            SELECT pm.party_kind, pm.party_id,
              COALESCE(SUM(pm.net_delta) FILTER (WHERE ${openingBucketSql("pm", "ft", "$1", "$2")}), 0)::numeric(18,2) AS opening_net,
              COALESCE(SUM(pm.net_delta) FILTER (WHERE ${periodBucketSql("pm", "ft", "$1", "$2")}), 0)::numeric(18,2) AS period_net,
              COUNT(*) FILTER (WHERE ${periodBucketSql("pm", "ft", "$1", "$2")})::int AS period_tx_count,
              COALESCE(SUM(pm.net_delta) FILTER (WHERE $2::date IS NULL OR pm.business_date <= $2::date), 0)::numeric(18,2) AS closing_net,
              MAX(pm.business_date) FILTER (WHERE $2::date IS NULL OR pm.business_date <= $2::date) AS last_date
            FROM party_movements pm
            LEFT JOIN first_tx ft ON ft.party_kind = pm.party_kind AND ft.party_id = pm.party_id
            GROUP BY pm.party_kind, pm.party_id
          )
          SELECT ap.party_kind, ap.party_id, ap.code, ap.name,
                 COALESCE(agg.opening_net, 0)::text AS opening_net,
                 COALESCE(agg.period_net, 0)::text AS period_net,
                 COALESCE(agg.period_tx_count, 0)::int AS period_tx_count,
                 COALESCE(agg.closing_net, 0)::text AS closing_net,
                 agg.last_date
          FROM all_parties ap
          LEFT JOIN agg ON agg.party_kind = ap.party_kind AND agg.party_id = ap.party_id
          ${whereSql}
          ORDER BY ABS(COALESCE(agg.closing_net, 0)) DESC, ap.party_kind DESC, ap.name COLLATE "C"
        `, params);
      const adjustCntRes = await query(`SELECT COUNT(*)::int AS cnt FROM naijue_erp.finance_document WHERE doc_kind = 'PARTY_ADJUST' AND status = 'APPROVED'`);

      const rows: PartyReconciliationRow[] = [];
      let totalSupplierPayable = 0n;
      let totalSupplierReceivable = 0n;
      let totalCustomerReceivable = 0n;
      let totalCustomerPayable = 0n;
      let activePartyCount = 0;

      for (const r of res.rows) {
        const opening = toMinor(r.opening_net);
        const period = toMinor(r.period_net);
        const closing = toMinor(r.closing_net);
        if (closing !== 0n) activePartyCount++;
        const kind = String(r.party_kind) as FinancePartyKind;
        if (kind === "SUPPLIER" && closing < 0n) totalSupplierPayable += -closing;
        if (kind === "SUPPLIER" && closing > 0n) totalSupplierReceivable += closing;
        if (kind === "CUSTOMER" && closing > 0n) totalCustomerReceivable += closing;
        if (kind === "CUSTOMER" && closing < 0n) totalCustomerPayable += -closing;
        if (q.onlyNonZero && closing === 0n) continue;
        rows.push({
          partyKind: kind, partyId: String(r.party_id), code: String(r.code), name: String(r.name),
          openingNetReceivable: formatMinorMoney(opening), periodNetDelta: formatMinorMoney(period),
          closingNetReceivable: formatMinorMoney(closing), lastBusinessDate: r.last_date ? isoDate(r.last_date) : null,
        });
      }

      return {
        rows,
        summary: {
          totalSupplierPayable: formatMinorMoney(totalSupplierPayable), totalSupplierReceivable: formatMinorMoney(totalSupplierReceivable),
          totalCustomerReceivable: formatMinorMoney(totalCustomerReceivable), totalCustomerPayable: formatMinorMoney(totalCustomerPayable),
          totalPartyCount: res.rows.length, activePartyCount, debtAdjustCount: Number(adjustCntRes.rows[0]?.cnt ?? 0),
        },
      };
    });
  }

  async queryPartyStatement(actor: ActorContext, q: PartyStatementQuery, signal: AbortSignal): Promise<PartyStatementReport> {
    return this.snapshot(actor, signal, async (query, identity) => {
      const table = q.partyKind === "SUPPLIER" ? "supplier" : "customer";
      const partyRes = await query(`SELECT id, code, name FROM naijue_erp.${table} WHERE id = $1::uuid`, [q.partyId]);
      requireDomain(partyRes.rows.length === 1, "FINANCE_NOT_FOUND", "往来单位不存在");
      const party = partyRes.rows[0]!;

      const res = await query(`
        WITH ${partyMovementsCte(Boolean(identity.canViewPurchase))}
        SELECT business_date, source_kind, document_id, has_detail_page, number, summary, scope_label, doc_note,
               amount::text, discount_amount::text, settled_amount::text, net_delta::text, sort_rank
        FROM party_movements
        WHERE party_kind = $1 AND party_id = $2::uuid
        ORDER BY business_date ASC, sort_rank ASC, number ASC, document_id ASC NULLS FIRST
      `, [q.partyKind, q.partyId]);

      let earliestNonOpeningDate: string | null = null;
      for (const r of res.rows) {
        if (String(r.source_kind) !== "OPENING") {
          const d = isoDate(r.business_date);
          if (!earliestNonOpeningDate || d < earliestNonOpeningDate) earliestNonOpeningDate = d;
        }
      }

      let opening = 0n;
      let running = 0n;
      let periodIncreaseDebt = 0n;
      let periodSettled = 0n;
      let periodDueTotal = 0n;
      let periodPaidTotal = 0n;
      let periodDiscountTotal = 0n;
      const allEntries: PartyStatementEntry[] = [];

      for (const r of res.rows) {
        const d = isoDate(r.business_date);
        const delta = toMinor(r.net_delta);
        const amt = toMinor(r.amount);
        const disc = toMinor(r.discount_amount);
        const settledAmt = r.settled_amount !== undefined && r.settled_amount !== null ? toMinor(r.settled_amount) : 0n;
        const sk = String(r.source_kind) as PartyStatementEntry["sourceKind"];
        if (q.dateTo && d > q.dateTo) continue;
        const isInitialOpening = sk === "OPENING" && (!earliestNonOpeningDate || d <= earliestNonOpeningDate);
        const isOpeningBucket = isInitialOpening || (q.dateFrom ? (d < q.dateFrom || (sk === "OPENING" && d === q.dateFrom)) : false);
        if (isOpeningBucket) {
          opening += delta;
          running += delta;
          continue;
        }
        running += delta;
        let dueDelta = 0n;
        let paidDelta = 0n;
        let signedDisc = 0n;
        if (sk === "OPENING") {
          dueDelta = q.partyKind === "SUPPLIER" ? -delta : delta;
        } else if (q.partyKind === "CUSTOMER") {
          if (sk === "SALES") {
            const gross = delta + settledAmt;
            if (gross > 0n) periodIncreaseDebt += gross;
            periodSettled += settledAmt;
            dueDelta = gross;
            paidDelta = settledAmt;
          } else if (sk === "EXPENSE") {
            const gross = delta - settledAmt;
            if (gross > 0n) periodIncreaseDebt += gross;
            periodSettled -= settledAmt;
            dueDelta = -(amt);
            paidDelta = -settledAmt;
          } else if (sk === "PARTY_ADJUST") {
            if (delta > 0n) periodIncreaseDebt += delta;
            dueDelta = delta;
          } else if (sk === "RECEIPT") {
            periodSettled += amt;
            paidDelta = amt;
            signedDisc = disc;
          } else if (sk === "PAYMENT") {
            periodSettled -= amt;
            paidDelta = -amt;
            signedDisc = -disc;
          }
        } else {
          if (sk === "PURCHASE" || sk === "EXPENSE") {
            const gross = -(delta - settledAmt);
            if (gross > 0n) periodIncreaseDebt += gross;
            periodSettled += settledAmt;
            dueDelta = gross;
            paidDelta = settledAmt;
          } else if (sk === "PARTY_ADJUST") {
            if (delta < 0n) periodIncreaseDebt += -delta;
            dueDelta = -delta;
          } else if (sk === "PAYMENT") {
            periodSettled += amt;
            paidDelta = amt;
            signedDisc = disc;
          } else if (sk === "RECEIPT") {
            periodSettled -= amt;
            paidDelta = -amt;
            signedDisc = -disc;
          }
        }

        const isCashOnlyZeroDelta = sk !== "OPENING" && delta === 0n && settledAmt !== 0n;
        if (q.hideCashSettled && isCashOnlyZeroDelta) continue;

        periodDueTotal += dueDelta;
        periodPaidTotal += paidDelta;
        periodDiscountTotal += signedDisc;

        const hasDetailPage = r.has_detail_page !== undefined
          ? Boolean(r.has_detail_page)
          : (r.document_id !== null && r.document_id !== undefined && sk !== "OPENING");

        allEntries.push({
          businessDate: d, sourceKind: sk, documentId: r.document_id ? String(r.document_id) : null, hasDetailPage,
          number: String(r.number), summary: String(r.summary),
          ...(r.scope_label !== undefined ? { scopeLabel: String(r.scope_label ?? "") } : {}),
          ...(r.doc_note !== undefined ? { note: r.doc_note ? String(r.doc_note) : null } : {}),
          amount: formatMinorMoney(amt), settledAmount: formatMinorMoney(settledAmt), dueDelta: formatMinorMoney(dueDelta),
          paidDelta: formatMinorMoney(paidDelta), discountAmount: formatMinorMoney(signedDisc),
          netDelta: formatMinorMoney(delta), runningNetReceivable: formatMinorMoney(running),
        });
      }

      const pageSize = q.pageSize ?? 200, requestedPage = q.page ?? 1;
      const maxPage = pageSize === 0 ? 1 : Math.max(1, Math.ceil(allEntries.length / pageSize));
      const page = pageSize === 0 ? 1 : Math.min(requestedPage, maxPage);
      const entries = pageSize === 0 ? allEntries : allEntries.slice((page - 1) * pageSize, page * pageSize);

      return {
        partyKind: q.partyKind, partyId: q.partyId, partyCode: String(party.code), partyName: String(party.name),
        openingNetReceivable: formatMinorMoney(opening), periodIncreaseDebt: formatMinorMoney(periodIncreaseDebt),
        periodSettled: formatMinorMoney(periodSettled), periodDueTotal: formatMinorMoney(periodDueTotal),
        periodPaidTotal: formatMinorMoney(periodPaidTotal), periodDiscountTotal: formatMinorMoney(periodDiscountTotal),
        periodNetDelta: formatMinorMoney(running - opening), closingNetReceivable: formatMinorMoney(running),
        totalEntries: allEntries.length, page, pageSize, entries,
      };
    });
  }

  async queryFundAccountSummary(actor: ActorContext, q: FundAccountSummaryQuery, signal: AbortSignal): Promise<FundAccountSummaryReport> {
    return this.snapshot(actor, signal, async query => {
      const res = await query(`
        WITH ${fundMovementsCte(false)},
        first_tx AS (
          SELECT account_id, MIN(business_date) AS first_tx_date
          FROM fund_movements
          WHERE source_kind <> 'OPENING'
          GROUP BY account_id
        ),
        agg AS (
          SELECT fm.account_id,
            COALESCE(SUM(fm.delta) FILTER (WHERE ${openingBucketSql("fm", "ft", "$1", "$2")}), 0)::numeric(18,2) AS opening_bal,
            COALESCE(SUM(GREATEST(fm.delta, 0)) FILTER (WHERE ${periodBucketSql("fm", "ft", "$1", "$2")}), 0)::numeric(18,2) AS period_in,
            COALESCE(SUM(GREATEST(-fm.delta, 0)) FILTER (WHERE ${periodBucketSql("fm", "ft", "$1", "$2")}), 0)::numeric(18,2) AS period_out,
            COALESCE(SUM(fm.delta) FILTER (WHERE $2::date IS NULL OR fm.business_date <= $2::date), 0)::numeric(18,2) AS closing_bal
          FROM fund_movements fm
          LEFT JOIN first_tx ft ON ft.account_id = fm.account_id
          GROUP BY fm.account_id
        )
        SELECT pa.id, pa.name, pa.enabled, pm.name AS payment_method_name,
               COALESCE(agg.opening_bal, 0)::text AS opening_bal,
               COALESCE(agg.period_in, 0)::text AS period_in,
               COALESCE(agg.period_out, 0)::text AS period_out,
               COALESCE(agg.closing_bal, 0)::text AS closing_bal
        FROM naijue_erp.payment_account pa
        JOIN naijue_erp.payment_method pm ON pm.id = pa.payment_method_id
        LEFT JOIN agg ON agg.account_id = pa.id
        ORDER BY pa.enabled DESC, ABS(COALESCE(agg.closing_bal, 0)) DESC, pa.name COLLATE "C"
      `, [q.dateFrom, q.dateTo]);

      const rows: FundAccountSummaryRow[] = [];
      let totalBalance = 0n;
      let bankPublicBalance = 0n;
      let wechatAlipayCashBalance = 0n;
      let mallCounterBalance = 0n;
      let totalInflow = 0n;
      let totalOutflow = 0n;
      const needle = q.search.toLowerCase();

      for (const r of res.rows) {
        const name = String(r.name);
        const group = classifyFundAccountGroup(name);
        const opening = toMinor(r.opening_bal);
        const periodIn = toMinor(r.period_in);
        const periodOut = toMinor(r.period_out);
        const closing = toMinor(r.closing_bal);

        totalBalance += closing;
        if (group === "BANK_PUBLIC") bankPublicBalance += closing;
        else if (group === "WECHAT_ALIPAY_CASH") wechatAlipayCashBalance += closing;
        else mallCounterBalance += closing;

        if (q.group !== "ALL" && group !== q.group) continue;
        if (needle && !name.toLowerCase().includes(needle)) continue;
        if (q.onlyNonZero && opening === 0n && periodIn === 0n && periodOut === 0n && closing === 0n) continue;

        totalInflow += periodIn;
        totalOutflow += periodOut;
        rows.push({
          accountId: String(r.id), accountName: name, paymentMethodName: String(r.payment_method_name),
          group, enabled: Boolean(r.enabled), openingBalance: formatMinorMoney(opening),
          periodInflow: formatMinorMoney(periodIn), periodOutflow: formatMinorMoney(periodOut), closingBalance: formatMinorMoney(closing),
        });
      }

      return {
        rows,
        summary: {
          totalBalance: formatMinorMoney(totalBalance), bankPublicBalance: formatMinorMoney(bankPublicBalance),
          wechatAlipayCashBalance: formatMinorMoney(wechatAlipayCashBalance), mallCounterBalance: formatMinorMoney(mallCounterBalance),
          periodInflow: formatMinorMoney(totalInflow), periodOutflow: formatMinorMoney(totalOutflow), totalAccountCount: res.rows.length,
        },
      };
    });
  }

  async queryFundAccountLedger(actor: ActorContext, q: FundAccountLedgerQuery, signal: AbortSignal): Promise<FundAccountLedgerReport> {
    return this.snapshot(actor, signal, async (query, identity) => {
      const accRes = await query(`SELECT id, name FROM naijue_erp.payment_account WHERE id = $1::uuid`, [q.accountId]);
      requireDomain(accRes.rows.length === 1, "FINANCE_NOT_FOUND", "资金账户不存在");
      const acc = accRes.rows[0]!;

      const res = await query(`
        WITH ${fundMovementsCte(Boolean(identity.canViewPurchase))},
        scoped AS (
          SELECT business_date, source_kind, document_id, number, summary, scope_label, doc_note, delta, sort_rank, tie_key
          FROM fund_movements
          WHERE account_id = $1::uuid
        ),
        first_tx AS (
          SELECT MIN(business_date) AS first_tx_date
          FROM scoped
          WHERE source_kind <> 'OPENING'
        ),
        classified AS (
          SELECT s.*, (${openingBucketSql("s", "ft", "$2", "$3")}) AS is_opening
          FROM scoped s CROSS JOIN first_tx ft
        ),
        opening_agg AS (
          SELECT COALESCE(SUM(delta), 0)::text AS opening_bal
          FROM classified
          WHERE is_opening
        ),
        in_range AS (
          SELECT business_date, source_kind, document_id, number, summary, scope_label, doc_note, delta, sort_rank, tie_key
          FROM classified
          WHERE NOT is_opening
            AND ($2::date IS NULL OR business_date >= $2::date)
            AND ($3::date IS NULL OR business_date <= $3::date)
        ),
        period_totals AS (
          SELECT COALESCE(SUM(GREATEST(delta, 0)), 0)::text AS period_inflow,
                 COALESCE(SUM(GREATEST(-delta, 0)), 0)::text AS period_outflow
          FROM in_range
        ),
        collapsed AS (
          SELECT business_date, source_kind, document_id, number, summary, scope_label, doc_note, delta::numeric AS delta,
                 GREATEST(delta, 0)::numeric AS inflow,
                 GREATEST(-delta, 0)::numeric AS outflow,
                 sort_rank, tie_key, 1::int AS sales_count
          FROM in_range
          WHERE NOT $4::boolean OR source_kind <> 'SALES'
          UNION ALL
          SELECT business_date, 'SALES_DAILY'::text AS source_kind, NULL::uuid AS document_id,
                 '销货日合计'::text AS number,
                 CASE
                   WHEN COUNT(DISTINCT COALESCE(NULLIF(SPLIT_PART(summary, ' · ', 1), ''), '门店')) = 1
                     THEN COALESCE(NULLIF(SPLIT_PART(MIN(summary), ' · ', 1), ''), '门店') || ' · 当日零售收银'
                   ELSE '多门店 · 当日零售收银'
                 END AS summary,
                 CASE
                   WHEN COUNT(DISTINCT COALESCE(NULLIF(SPLIT_PART(summary, ' · ', 1), ''), '门店')) = 1
                     THEN COALESCE(NULLIF(SPLIT_PART(MIN(summary), ' · ', 1), ''), '门店')
                   ELSE '多门店'
                 END AS scope_label,
                 '当日零售收银'::text AS doc_note,
                 SUM(delta)::numeric AS delta,
                 SUM(GREATEST(delta, 0))::numeric AS inflow,
                 SUM(GREATEST(-delta, 0))::numeric AS outflow,
                 1 AS sort_rank, '1:daily:' || business_date::text AS tie_key, COUNT(DISTINCT document_id)::int AS sales_count
          FROM in_range
          WHERE $4::boolean AND source_kind = 'SALES'
          GROUP BY business_date
        )
        SELECT (SELECT opening_bal FROM opening_agg) AS opening_bal,
               (SELECT period_inflow FROM period_totals) AS period_inflow,
               (SELECT period_outflow FROM period_totals) AS period_outflow,
               business_date, source_kind, document_id, number, summary, scope_label, doc_note, delta::text, inflow::text, outflow::text, sort_rank, sales_count
        FROM collapsed
        ORDER BY business_date ASC, sort_rank ASC, number ASC, tie_key ASC
      `, [q.accountId, q.dateFrom, q.dateTo, q.collapseDailySales]);

      let opening = 0n;
      let periodInflow = 0n;
      let periodOutflow = 0n;
      if (res.rows.length > 0) {
        opening = toMinor(res.rows[0]!.opening_bal);
        periodInflow = toMinor(res.rows[0]!.period_inflow);
        periodOutflow = toMinor(res.rows[0]!.period_outflow);
      } else {
        const opRes = await query(`
          WITH ${fundMovementsCte(false)},
          scoped AS (
            SELECT business_date, source_kind, delta FROM fund_movements WHERE account_id = $1::uuid
          ),
          first_tx AS (
            SELECT MIN(business_date) AS first_tx_date FROM scoped WHERE source_kind <> 'OPENING'
          )
          SELECT COALESCE(SUM(s.delta), 0)::text AS bal
          FROM scoped s CROSS JOIN first_tx ft
          WHERE ${openingBucketSql("s", "ft", "$2", "$3")}
        `, [q.accountId, q.dateFrom, q.dateTo]);
        opening = toMinor(opRes.rows[0]?.bal ?? 0);
      }

      let running = opening;
      const entries: FundAccountLedgerEntry[] = [];

      for (const r of res.rows) {
        const delta = toMinor(r.delta);
        const inflow = r.inflow !== undefined && r.inflow !== null ? toMinor(r.inflow) : (delta > 0n ? delta : 0n);
        const outflow = r.outflow !== undefined && r.outflow !== null ? toMinor(r.outflow) : (delta < 0n ? -delta : 0n);
        running += delta;
        const sk = String(r.source_kind) as FundAccountLedgerEntry["sourceKind"];
        entries.push({
          businessDate: isoDate(r.business_date), sourceKind: sk, documentId: r.document_id ? String(r.document_id) : null,
          number: String(r.number), counterpartyOrSummary: String(r.summary),
          ...(r.scope_label !== undefined ? { scopeLabel: String(r.scope_label ?? "") } : {}),
          ...(r.doc_note !== undefined ? { note: r.doc_note ? String(r.doc_note) : null } : {}),
          delta: formatMinorMoney(delta), inflow: formatMinorMoney(inflow), outflow: formatMinorMoney(outflow),
          runningBalance: formatMinorMoney(running), ...(sk === "SALES_DAILY" ? { salesCount: Number(r.sales_count) } : {}),
        });
      }

      const pageSize = q.pageSize ?? 200, requestedPage = q.page ?? 1, ranges: [number, number][] = [];
      if (pageSize === 0 || entries.length === 0) ranges.push([0, entries.length]);
      else {
        let pageStart = 0;
        for (let i = 0; i < entries.length; ) {
          const day = entries[i]!.businessDate;
          let j = i + 1;
          while (j < entries.length && entries[j]!.businessDate === day) j++;
          if (i > pageStart && j - pageStart > pageSize) { ranges.push([pageStart, i]); pageStart = i; }
          i = j;
        }
        ranges.push([pageStart, entries.length]);
      }
      const totalPages = ranges.length, page = pageSize === 0 ? 1 : Math.min(Math.max(1, requestedPage), totalPages);
      const [sliceStart, sliceEnd] = ranges[page - 1] ?? [0, 0];
      const pagedEntries = pageSize === 0 ? entries : entries.slice(sliceStart, sliceEnd);

      return {
        accountId: q.accountId, accountName: String(acc.name), group: classifyFundAccountGroup(String(acc.name)),
        openingBalance: formatMinorMoney(opening), periodInflow: formatMinorMoney(periodInflow),
        periodOutflow: formatMinorMoney(periodOutflow), closingBalance: formatMinorMoney(running),
        totalEntries: entries.length, totalPages, page, pageSize, entries: pagedEntries,
      };
    });
  }

  async queryFundAccountSalesDay(actor: ActorContext, q: FundAccountSalesDayQuery, signal: AbortSignal): Promise<readonly FundAccountSalesDayItem[]> {
    return this.snapshot(actor, signal, async query => {
      const res = await query(`
        SELECT h.id AS sales_id, h.number, COALESCE(h.approved_at, h.created_at) AS ts,
               hl.name AS hall_name,
               COALESCE(c.name, '零售') AS customer_name,
               NULLIF(BTRIM(h.note), '') AS note,
               SUM(CASE WHEN ss.direction = 'REFUND' THEN -ss.amount ELSE ss.amount END)::text AS delta,
               SUM(CASE WHEN ss.direction = 'REFUND' THEN 0 ELSE ss.amount END)::text AS inflow,
               SUM(CASE WHEN ss.direction = 'REFUND' THEN ss.amount ELSE 0 END)::text AS outflow,
               (
                 SELECT CASE WHEN COUNT(DISTINCT ss2.payment_account_id) > 1 THEN
                   '拆单：' || string_agg(
                     COALESCE(pa2.name, ss2.account_name_snapshot, '账户') || ' ' ||
                     (CASE WHEN ss2.direction = 'REFUND' THEN -ss2.amount ELSE ss2.amount END)::numeric(18,2)::text,
                     ' / ' ORDER BY ss2.line_no
                   )
                 ELSE NULL END
                 FROM naijue_erp.sales_settlement ss2
                 LEFT JOIN naijue_erp.payment_account pa2 ON pa2.id = ss2.payment_account_id
                 WHERE ss2.sales_id = h.id AND ss2.amount > 0
               ) AS split_summary
        FROM naijue_erp.sales_settlement ss
        JOIN naijue_erp.sales_header h ON h.id = ss.sales_id
        LEFT JOIN naijue_erp.hall hl ON hl.id = h.hall_id
        LEFT JOIN naijue_erp.customer c ON c.id = h.customer_id
        WHERE ss.payment_account_id = $1::uuid
          AND h.business_date = $2::date
          AND h.status = 'APPROVED'
          AND ss.amount > 0
        GROUP BY h.id, h.number, h.approved_at, h.created_at, hl.name, c.name, h.note
        ORDER BY COALESCE(h.approved_at, h.created_at) DESC, h.number DESC
      `, [q.accountId, q.businessDate]);

      return res.rows.map(r => {
        const delta = toMinor(r.delta);
        const inflow = r.inflow !== undefined && r.inflow !== null ? toMinor(r.inflow) : (delta > 0n ? delta : 0n);
        const outflow = r.outflow !== undefined && r.outflow !== null ? toMinor(r.outflow) : (delta < 0n ? -delta : 0n);
        return {
          salesId: String(r.sales_id),
          number: String(r.number),
          businessTime: hhmm(r.ts),
          ...(r.hall_name !== undefined ? { hallName: r.hall_name ? String(r.hall_name) : null } : {}),
          customerName: String(r.customer_name),
          ...(r.note !== undefined ? { note: r.note ? String(r.note) : null } : {}),
          delta: formatMinorMoney(delta),
          inflow: formatMinorMoney(inflow),
          outflow: formatMinorMoney(outflow),
          splitSummary: r.split_summary ? String(r.split_summary) : null,
        };
      });
    });
  }

  async queryProfitReport(actor: ActorContext, q: ProfitReportQuery, signal: AbortSignal): Promise<ProfitReport> {
    return this.snapshot(actor, signal, async query => {
      const hallsRes = await query(`SELECT id, name, enabled FROM naijue_erp.hall ORDER BY enabled DESC, name COLLATE "C"`);
      const salesRes = await query(`SELECT h.hall_id, COALESCE(SUM(h.net_due), 0)::text AS net_sales, COUNT(*)::int AS sales_count FROM naijue_erp.sales_header h WHERE h.status = 'APPROVED' AND ($1::date IS NULL OR h.business_date >= $1::date) AND ($2::date IS NULL OR h.business_date <= $2::date) GROUP BY h.hall_id`, [q.dateFrom, q.dateTo]);
      const effectiveUnitCostSql = `COALESCE(NULLIF(CASE WHEN snap.cost_source IS NOT NULL AND snap.cost_source <> 'MISSING' THEN snap.unit_cost ELSE NULL END, 0), NULLIF(pcs.avg_purchase_cost, 0), NULLIF(pcs.latest_purchase_cost, 0), NULLIF(pcs.reference_cost, 0), NULLIF(p.purchase_price, 0), 0)`;
      const costRes = await query(`SELECT h.hall_id, COALESCE(SUM(${effectiveUnitCostSql} * sl.quantity), 0)::numeric(18,2)::text AS ref_cost, COUNT(*)::int AS total_lines, COUNT(*) FILTER (WHERE ${effectiveUnitCostSql} > 0)::int AS priced_lines, COUNT(*) FILTER (WHERE ${effectiveUnitCostSql} <= 0)::int AS missing_lines FROM naijue_erp.sales_line sl JOIN naijue_erp.sales_header h ON h.id = sl.sales_id LEFT JOIN naijue_erp.sales_line_cost_snapshot snap ON snap.sales_line_id = sl.id LEFT JOIN naijue_erp.sku sk ON sk.id = sl.sku_id LEFT JOIN naijue_erp.product p ON p.id = sk.product_id LEFT JOIN naijue_erp.product_cost_state pcs ON pcs.product_id = p.id WHERE h.status = 'APPROVED' AND sl.is_current = true AND ($1::date IS NULL OR h.business_date >= $1::date) AND ($2::date IS NULL OR h.business_date <= $2::date) GROUP BY h.hall_id`, [q.dateFrom, q.dateTo]);
      const expenseRes = await query(`SELECT d.scope_kind, d.hall_id, COALESCE(SUM(l.amount) FILTER (WHERE d.exclude_from_profit = false AND c.include_in_profit = true), 0)::text AS expense_total, COUNT(*) FILTER (WHERE d.exclude_from_profit = false AND c.include_in_profit = true)::int AS expense_lines, COUNT(*)::int AS total_expense_lines FROM naijue_erp.finance_document_line l JOIN naijue_erp.finance_document d ON d.id = l.document_id JOIN naijue_erp.finance_category c ON c.id = l.category_id WHERE d.status = 'APPROVED' AND d.doc_kind = 'EXPENSE' AND ($1::date IS NULL OR d.business_date >= $1::date) AND ($2::date IS NULL OR d.business_date <= $2::date) GROUP BY d.scope_kind, d.hall_id`, [q.dateFrom, q.dateTo]);
      const otherIncRes = await query(`SELECT COALESCE(SUM(l.amount), 0)::text AS other_income_total FROM naijue_erp.finance_document_line l JOIN naijue_erp.finance_document d ON d.id = l.document_id JOIN naijue_erp.finance_category c ON c.id = l.category_id WHERE d.status = 'APPROVED' AND d.doc_kind = 'OTHER_INCOME' AND d.exclude_from_profit = false AND c.include_in_profit = true AND ($1::date IS NULL OR d.business_date >= $1::date) AND ($2::date IS NULL OR d.business_date <= $2::date)`, [q.dateFrom, q.dateTo]);
      const settlementAdjRes = await query(`
        SELECT COALESCE(SUM(
          CASE
            WHEN d.doc_kind = 'PAYMENT' AND d.discount_amount <> 0 THEN d.discount_amount
            WHEN d.doc_kind = 'RECEIPT' AND d.discount_amount <> 0 THEN -d.discount_amount
            WHEN d.doc_kind = 'PARTY_ADJUST' AND d.include_in_profit = true THEN
              CASE WHEN d.adjust_direction IN ('RECEIVABLE_UP', 'PAYABLE_DOWN') THEN d.total_amount ELSE -d.total_amount END
            ELSE 0
          END
        ), 0)::numeric(18,2)::text AS settlement_adj_total,
        COUNT(*)::int AS settlement_adj_count
        FROM naijue_erp.finance_document d
        WHERE d.status = 'APPROVED'
          AND (
            (d.doc_kind IN ('PAYMENT', 'RECEIPT') AND d.discount_amount <> 0)
            OR (d.doc_kind = 'PARTY_ADJUST' AND d.include_in_profit = true)
          )
          AND ($1::date IS NULL OR d.business_date >= $1::date)
          AND ($2::date IS NULL OR d.business_date <= $2::date)
      `, [q.dateFrom, q.dateTo]);

      const hallMap = new Map(hallsRes.rows.map(r => [String(r.id), { name: String(r.name), enabled: Boolean(r.enabled) }]));
      type UnitAcc = { scopeKind: FinanceScopeKind; hallId: string | null; unitName: string; enabled: boolean; netSales: bigint; salesCount: number; refCost: bigint; operatingExpense: bigint; expenseLines: number; totalExpenseLines: number; missingCostLines: number; totalCostLines: number; pricedCostLines: number };
      const unitMap = new Map<string, UnitAcc>();

      const getUnit = (scopeKind: FinanceScopeKind, hallId: string | null) => {
        const normalizedScope: FinanceScopeKind = scopeKind === "HALL" && hallId ? "HALL" : "HQ";
        const key = normalizedScope === "HALL" && hallId ? `HALL:${hallId}` : "HQ";
        let u = unitMap.get(key);
        if (!u) {
          const hall = hallId ? hallMap.get(hallId) : undefined;
          u = {
            scopeKind: normalizedScope, hallId: normalizedScope === "HALL" ? hallId : null,
            unitName: normalizedScope === "HALL" ? (hall?.name ?? "未命名营业厅") : "总部公共",
            enabled: normalizedScope === "HALL" ? (hall?.enabled ?? false) : true,
            netSales: 0n, salesCount: 0, refCost: 0n, operatingExpense: 0n,
            expenseLines: 0, totalExpenseLines: 0, missingCostLines: 0, totalCostLines: 0, pricedCostLines: 0,
          };
          unitMap.set(key, u);
        }
        return u;
      };

      for (const r of salesRes.rows) {
        const hallId = r.hall_id ? String(r.hall_id) : null, u = getUnit(hallId ? "HALL" : "HQ", hallId);
        u.netSales += toMinor(r.net_sales); u.salesCount += Number(r.sales_count ?? 0);
      }
      for (const r of costRes.rows) {
        const hallId = r.hall_id ? String(r.hall_id) : null, u = getUnit(hallId ? "HALL" : "HQ", hallId);
        u.refCost += toMinor(r.ref_cost); u.missingCostLines += Number(r.missing_lines);
        u.totalCostLines += Number(r.total_lines); u.pricedCostLines += Number(r.priced_lines);
      }
      for (const r of expenseRes.rows) {
        const u = getUnit(String(r.scope_kind) as FinanceScopeKind, r.hall_id ? String(r.hall_id) : null);
        u.operatingExpense += toMinor(r.expense_total); u.expenseLines += Number(r.expense_lines ?? 0);
        u.totalExpenseLines += Number(r.total_expense_lines ?? r.expense_lines ?? 0);
      }

      const otherIncomeTotal = toMinor(otherIncRes.rows[0]?.other_income_total ?? 0);
      const settlementAdjustmentTotal = toMinor(settlementAdjRes.rows[0]?.settlement_adj_total ?? 0);
      const settlementAdjustmentCount = Number(settlementAdjRes.rows[0]?.settlement_adj_count ?? 0);
      const needle = q.search.toLowerCase();

      const rows: ProfitReportRow[] = [];
      let sumSales = 0n;
      let sumCost = 0n;
      let sumExpense = 0n;
      let totalSalesLines = 0;
      let pricedSalesLines = 0;

      const sortedEntries = [...unitMap.entries()].sort((a, b) => {
        const rank = (s: FinanceScopeKind) => s === "HALL" ? 0 : s === "WAREHOUSE" ? 1 : 2;
        if (rank(a[1].scopeKind) !== rank(b[1].scopeKind)) return rank(a[1].scopeKind) - rank(b[1].scopeKind);
        if (a[1].netSales !== b[1].netSales) return a[1].netSales > b[1].netSales ? -1 : 1;
        return b[1].operatingExpense > a[1].operatingExpense ? 1 : -1;
      });

      for (const [unitKey, u] of sortedEntries) {
        if (u.netSales === 0n && u.salesCount === 0 && u.refCost === 0n && u.operatingExpense === 0n && u.expenseLines === 0 && u.missingCostLines === 0) continue;
        if (needle && !u.unitName.toLowerCase().includes(needle)) continue;
        const grossProfit = u.netSales - u.refCost;
        const netContribution = grossProfit - u.operatingExpense;
        const grossMarginPct = u.netSales > 0n
          ? `${((Number(grossProfit) / Number(u.netSales)) * 100).toFixed(1)}%`
          : null;
        const netMarginPct = u.netSales > 0n
          ? `${((Number(netContribution) / Number(u.netSales)) * 100).toFixed(1)}%`
          : null;
        sumSales += u.netSales;
        sumCost += u.refCost;
        sumExpense += u.operatingExpense;
        totalSalesLines += u.totalCostLines;
        pricedSalesLines += u.pricedCostLines;
        rows.push({
          unitKey, scopeKind: u.scopeKind, hallId: u.hallId, unitName: u.unitName, enabled: u.enabled,
          netSales: formatMinorMoney(u.netSales), salesCount: u.salesCount, refCost: formatMinorMoney(u.refCost),
          grossProfit: formatMinorMoney(grossProfit), grossMarginPct, operatingExpense: formatMinorMoney(u.operatingExpense),
          expenseLines: u.expenseLines, totalExpenseLines: u.totalExpenseLines,
          netContribution: formatMinorMoney(netContribution), netMarginPct, missingCostLines: u.missingCostLines,
        });
      }

      const includeOtherIncomeRow = !needle || "其他经营收入（日常收入单）".toLowerCase().includes(needle) || "利息".includes(needle) || "租金".includes(needle);
      const includeSettlementAdjRow = !needle || "往来抹零与坏账核销".toLowerCase().includes(needle) || "抹零".includes(needle) || "坏账".includes(needle) || "折让".includes(needle);
      const effectiveOtherIncome = includeOtherIncomeRow ? otherIncomeTotal : 0n;
      const effectiveSettlementAdj = includeSettlementAdjRow ? settlementAdjustmentTotal : 0n;
      const effectiveSettlementAdjCount = includeSettlementAdjRow ? settlementAdjustmentCount : 0;
      const sumGross = sumSales - sumCost;
      const sumNetProfit = sumGross - sumExpense + effectiveOtherIncome + effectiveSettlementAdj;

      let drilldown: ProfitReport["drilldown"] = null;
      let missingCostDrilldown: ProfitReport["missingCostDrilldown"] = null;
      if (q.drillUnitKey) {
        if (q.drillUnitKey.startsWith("MISSING_COST:")) {
          const isHall = q.drillUnitKey.startsWith("MISSING_COST:HALL:");
          const targetHallId = isHall ? q.drillUnitKey.slice(18) : null;
          const baseUnitKey = isHall ? `HALL:${targetHallId}` : "HQ";
          const mcRes = await query(`
            SELECT h.id AS sales_id, h.number, h.business_date,
                   p.id AS product_id,
                   COALESCE(p.product_code, sl.product_code_snapshot, '') AS product_code,
                   COALESCE(p.name, sl.product_name_snapshot, '未命名商品') AS product_name,
                   COALESCE(col.name, sl.color_name_snapshot, '') AS color_name,
                   COALESCE(sz.name, sl.size_name_snapshot, '') AS size_name,
                   sl.quantity::text AS quantity, sl.deal_price::text AS deal_price
            FROM naijue_erp.sales_line sl
            JOIN naijue_erp.sales_header h ON h.id = sl.sales_id
            LEFT JOIN naijue_erp.sales_line_cost_snapshot snap ON snap.sales_line_id = sl.id
            LEFT JOIN naijue_erp.sku sk ON sk.id = sl.sku_id
            LEFT JOIN naijue_erp.product p ON p.id = sk.product_id
            LEFT JOIN naijue_erp.product_cost_state pcs ON pcs.product_id = p.id
            LEFT JOIN naijue_erp.color col ON col.id = sk.color_id
            LEFT JOIN naijue_erp.size sz ON sz.id = sk.size_id
            WHERE h.status = 'APPROVED' AND sl.is_current = true
              AND (${effectiveUnitCostSql} <= 0)
              AND (${isHall ? "h.hall_id = $3::uuid" : "h.hall_id IS NULL"})
              AND ($1::date IS NULL OR h.business_date >= $1::date)
              AND ($2::date IS NULL OR h.business_date <= $2::date)
            ORDER BY h.business_date DESC, h.number DESC, sl.line_no ASC
            LIMIT 501
          `, isHall ? [q.dateFrom, q.dateTo, targetHallId] : [q.dateFrom, q.dateTo]);
          const truncated = mcRes.rows.length > 500;
          const sliced = truncated ? mcRes.rows.slice(0, 500) : mcRes.rows;
          const unitInfo = unitMap.get(baseUnitKey);
          const items: ProfitMissingCostItem[] = sliced.map(r => ({
            salesId: String(r.sales_id), number: String(r.number), businessDate: isoDate(r.business_date),
            productId: r.product_id ? String(r.product_id) : null, productCode: String(r.product_code ?? ""),
            productName: String(r.product_name ?? ""), colorName: String(r.color_name ?? ""), sizeName: String(r.size_name ?? ""),
            quantity: String(r.quantity ?? "0"), dealPrice: formatMinorMoney(toMinor(r.deal_price)),
          }));
          missingCostDrilldown = { unitKey: baseUnitKey, unitName: unitInfo?.unitName ?? (isHall ? "营业厅" : "总部公共"), totalCount: unitInfo?.missingCostLines ?? items.length, items, truncated };
        } else if (q.drillUnitKey === "OTHER_INCOME") {
          const dRes = await query(`
            SELECT d.id AS document_id, d.number, d.doc_kind, d.business_date,
                   c.code AS category_code, c.name AS category_name, c.stat_group,
                   l.amount::text, COALESCE(l.purpose, d.note) AS purpose
            FROM naijue_erp.finance_document_line l
            JOIN naijue_erp.finance_document d ON d.id = l.document_id
            JOIN naijue_erp.finance_category c ON c.id = l.category_id
            WHERE d.status = 'APPROVED' AND d.doc_kind = 'OTHER_INCOME'
              AND d.exclude_from_profit = false AND c.include_in_profit = true
              AND ($1::date IS NULL OR d.business_date >= $1::date)
              AND ($2::date IS NULL OR d.business_date <= $2::date)
            ORDER BY d.business_date DESC, d.number DESC
            LIMIT 501
          `, [q.dateFrom, q.dateTo]);
          const truncated = dRes.rows.length > 500;
          const sliced = truncated ? dRes.rows.slice(0, 500) : dRes.rows;
          drilldown = {
            unitKey: "OTHER_INCOME", unitName: "其他经营收入（日常收入单）",
            totalAmount: formatMinorMoney(otherIncomeTotal),
            groupSummary: { staffPayroll: "0.00", rentUtility: "0.00", otherExpense: "0.00" },
            items: sliced.map(r => mapDrillItem(r, "OTHER_INCOME")), truncated,
          };
        } else if (q.drillUnitKey === "SETTLEMENT_ADJUST") {
          const dRes = await query(`
            SELECT d.id AS document_id, d.number, d.doc_kind, d.business_date,
                   CASE
                     WHEN d.doc_kind = 'PAYMENT' THEN '付款抹零'
                     WHEN d.doc_kind = 'RECEIPT' THEN '收款抹零'
                     WHEN d.adjust_direction IN ('RECEIVABLE_UP', 'PAYABLE_DOWN') THEN '往来核销(+)'
                     ELSE '坏账核销(-)'
                   END AS category_name,
                   CASE
                     WHEN d.doc_kind = 'PAYMENT' THEN d.discount_amount
                     WHEN d.doc_kind = 'RECEIPT' THEN -d.discount_amount
                     WHEN d.adjust_direction IN ('RECEIVABLE_UP', 'PAYABLE_DOWN') THEN d.total_amount
                     ELSE -d.total_amount
                   END::numeric(18,2)::text AS amount,
                   CONCAT_WS(' · ', COALESCE(sup.name, cus.name), NULLIF(BTRIM(d.note), '')) AS purpose
            FROM naijue_erp.finance_document d
            LEFT JOIN naijue_erp.supplier sup ON d.party_kind = 'SUPPLIER' AND sup.id = d.party_id
            LEFT JOIN naijue_erp.customer cus ON d.party_kind = 'CUSTOMER' AND cus.id = d.party_id
            WHERE d.status = 'APPROVED'
              AND (
                (d.doc_kind IN ('PAYMENT', 'RECEIPT') AND d.discount_amount <> 0)
                OR (d.doc_kind = 'PARTY_ADJUST' AND d.include_in_profit = true)
              )
              AND ($1::date IS NULL OR d.business_date >= $1::date)
              AND ($2::date IS NULL OR d.business_date <= $2::date)
            ORDER BY d.business_date DESC, d.number DESC
            LIMIT 501
          `, [q.dateFrom, q.dateTo]);
          const truncated = dRes.rows.length > 500;
          const sliced = truncated ? dRes.rows.slice(0, 500) : dRes.rows;
          drilldown = {
            unitKey: "SETTLEMENT_ADJUST", unitName: "往来抹零与坏账核销",
            totalAmount: formatMinorMoney(settlementAdjustmentTotal),
            groupSummary: { staffPayroll: "0.00", rentUtility: "0.00", otherExpense: "0.00" },
            items: sliced.map(r => ({
              documentId: String(r.document_id),
              number: String(r.number),
              docKind: String(r.doc_kind) as ProfitReportDrillItem["docKind"],
              businessDate: isoDate(r.business_date),
              categoryCode: String(r.doc_kind),
              categoryName: String(r.category_name),
              statGroup: "INCOME_OTHER" as FinanceStatGroup,
              amount: formatMinorMoney(toMinor(r.amount)),
              purpose: r.purpose ? String(r.purpose) : null,
            })),
            truncated,
          };
        } else {
          const isHall = q.drillUnitKey.startsWith("HALL:");
          const isWarehouse = q.drillUnitKey === "WAREHOUSE";
          const drillHallId = isHall ? q.drillUnitKey.slice(5) : null;
          const scopeCond = isHall
            ? "d.scope_kind = 'HALL' AND d.hall_id = $3::uuid"
            : isWarehouse
              ? "d.scope_kind = 'WAREHOUSE'"
              : "d.scope_kind IN ('HQ', 'WAREHOUSE')";
          const drillParams = isHall ? [q.dateFrom, q.dateTo, drillHallId] : [q.dateFrom, q.dateTo];
          const groupAggRes = await query(`
            SELECT
              COALESCE(SUM(l.amount) FILTER (WHERE c.stat_group = 'STAFF_PAYROLL'), 0)::text AS staff_payroll,
              COALESCE(SUM(l.amount) FILTER (WHERE c.stat_group IN ('MALL_RENT_COMM', 'MALL_UTILITY_MISC')), 0)::text AS rent_utility,
              COALESCE(SUM(l.amount) FILTER (WHERE c.stat_group NOT IN ('STAFF_PAYROLL', 'MALL_RENT_COMM', 'MALL_UTILITY_MISC')), 0)::text AS other_expense,
              COALESCE(SUM(l.amount), 0)::text AS total_amount
            FROM naijue_erp.finance_document_line l
            JOIN naijue_erp.finance_document d ON d.id = l.document_id
            JOIN naijue_erp.finance_category c ON c.id = l.category_id
            WHERE d.status = 'APPROVED' AND d.doc_kind = 'EXPENSE'
              AND d.exclude_from_profit = false AND c.include_in_profit = true
              AND ${scopeCond}
              AND ($1::date IS NULL OR d.business_date >= $1::date)
              AND ($2::date IS NULL OR d.business_date <= $2::date)
          `, drillParams);
          const aggRow = groupAggRes.rows[0];
          const dRes = await query(`
            SELECT d.id AS document_id, d.number, d.doc_kind, d.business_date,
                   c.code AS category_code, c.name AS category_name, c.stat_group,
                   l.amount::text, COALESCE(l.purpose, d.note) AS purpose
            FROM naijue_erp.finance_document_line l
            JOIN naijue_erp.finance_document d ON d.id = l.document_id
            JOIN naijue_erp.finance_category c ON c.id = l.category_id
            WHERE d.status = 'APPROVED' AND d.doc_kind = 'EXPENSE'
              AND d.exclude_from_profit = false AND c.include_in_profit = true
              AND ${scopeCond}
              AND ($1::date IS NULL OR d.business_date >= $1::date)
              AND ($2::date IS NULL OR d.business_date <= $2::date)
            ORDER BY d.business_date DESC, d.number DESC, l.line_no ASC
            LIMIT 501
          `, drillParams);
          const truncated = dRes.rows.length > 500;
          const sliced = truncated ? dRes.rows.slice(0, 500) : dRes.rows;
          const items: ProfitReportDrillItem[] = sliced.map(r => mapDrillItem(r, "EXPENSE"));
          const normalizedKey = isHall ? q.drillUnitKey : isWarehouse ? "WAREHOUSE" : "HQ";
          const unitInfo = unitMap.get(normalizedKey);
          drilldown = {
            unitKey: normalizedKey,
            unitName: unitInfo?.unitName ?? (isHall ? "营业厅" : isWarehouse ? "总仓公共" : "总部公共"),
            totalAmount: formatMinorMoney(toMinor(aggRow?.total_amount ?? 0)),
            groupSummary: {
              staffPayroll: formatMinorMoney(toMinor(aggRow?.staff_payroll ?? 0)),
              rentUtility: formatMinorMoney(toMinor(aggRow?.rent_utility ?? 0)),
              otherExpense: formatMinorMoney(toMinor(aggRow?.other_expense ?? 0)),
            },
            items,
            truncated,
          };
        }
      }

      return {
        rows, otherIncomeTotal: formatMinorMoney(effectiveOtherIncome),
        settlementAdjustmentTotal: formatMinorMoney(effectiveSettlementAdj),
        settlementAdjustmentCount: effectiveSettlementAdjCount,
        summary: {
          netSales: formatMinorMoney(sumSales), refCost: formatMinorMoney(sumCost), grossProfit: formatMinorMoney(sumGross),
          grossMarginPct: sumSales > 0n ? `${((Number(sumGross) / Number(sumSales)) * 100).toFixed(1)}%` : null,
          operatingExpense: formatMinorMoney(sumExpense), otherIncomeTotal: formatMinorMoney(effectiveOtherIncome),
          settlementAdjustmentTotal: formatMinorMoney(effectiveSettlementAdj),
          settlementAdjustmentCount: effectiveSettlementAdjCount,
          netProfit: formatMinorMoney(sumNetProfit),
          netMarginPct: sumSales > 0n ? `${((Number(sumNetProfit) / Number(sumSales)) * 100).toFixed(1)}%` : null,
          totalSalesLines, pricedSalesLines,
        },
        drilldown, missingCostDrilldown,
      };
    });
  }
}
