import { DomainError } from "../../../packages/domain/src/errors.ts";
import { decimalToMinor } from "../../../packages/domain/src/values.ts";
import { formatMinorMoney, type FinanceCategoryKind, type FinanceStatGroup } from "../../../packages/domain/src/finance.ts";
import type { FinanceCategoryRecord, ProfitReportDrillItem } from "../../../packages/application/src/finance-ports.ts";

export function toMinor(value: unknown): bigint {
  if (value === null || value === undefined) return 0n;
  const s = String(value).trim();
  return !s || s === "0" ? 0n : decimalToMinor(s, { scale: 2 });
}
export function isoDate(value: unknown): string {
  if (value instanceof Date) return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}-${String(value.getDate()).padStart(2, "0")}`;
  return String(value).slice(0, 10);
}
export function isoTimestamp(value: unknown): string { return value instanceof Date ? value.toISOString() : String(value); }
export function hhmm(value: unknown): string {
  if (!value) return "";
  const d = value instanceof Date ? value : new Date(String(value));
  if (Number.isNaN(d.getTime())) return "";
  const bj = new Date(d.getTime() + 8 * 3600 * 1000);
  return `${String(bj.getUTCHours()).padStart(2, "0")}:${String(bj.getUTCMinutes()).padStart(2, "0")}`;
}
export function assertFinanceReadActive(signal: AbortSignal): void {
  if (signal.aborted) throw new DomainError("FINANCE_READ_ABORTED", "财务查询已取消");
}

export const DOC_LINE_CATS_SQL = `(SELECT string_agg(fc.name, '、' ORDER BY fl.line_no) FROM naijue_erp.finance_document_line fl JOIN naijue_erp.finance_category fc ON fc.id = fl.category_id WHERE fl.document_id = d.id)`;
export const DOC_SETTLE_ACCS_SQL = `(SELECT string_agg(DISTINCT pa.name, '、' ORDER BY pa.name) FROM naijue_erp.finance_document_settlement fs JOIN naijue_erp.payment_account pa ON pa.id = fs.payment_account_id WHERE fs.document_id = d.id)`;

export function openingBucketSql(a: string, ft: string, pFrom: string, pTo: string): string {
  const initialOpening = `(${a}.source_kind = 'OPENING' AND (${ft}.first_tx_date IS NULL OR ${a}.business_date <= ${ft}.first_tx_date))`;
  return `(${pTo}::date IS NULL OR ${a}.business_date <= ${pTo}::date) AND (${initialOpening} OR (${pFrom}::date IS NOT NULL AND (${a}.business_date < ${pFrom}::date OR (${a}.source_kind = 'OPENING' AND ${a}.business_date = ${pFrom}::date))))`;
}

export function periodBucketSql(a: string, ft: string, pFrom: string, pTo: string): string {
  const initialOpening = `(${a}.source_kind = 'OPENING' AND (${ft}.first_tx_date IS NULL OR ${a}.business_date <= ${ft}.first_tx_date))`;
  return `(${pTo}::date IS NULL OR ${a}.business_date <= ${pTo}::date) AND NOT (${initialOpening} OR (${pFrom}::date IS NOT NULL AND (${a}.business_date < ${pFrom}::date OR (${a}.source_kind = 'OPENING' AND ${a}.business_date = ${pFrom}::date))))`;
}

export function mapCategoryRow(r: Record<string, unknown>): FinanceCategoryRecord {
  return {
    id: String(r.id), kind: String(r.kind) as FinanceCategoryKind, code: String(r.code), name: String(r.name),
    parentId: r.parent_id ? String(r.parent_id) : null, parentName: r.parent_name ? String(r.parent_name) : null,
    statGroup: String(r.stat_group) as FinanceStatGroup, includeInProfit: Boolean(r.include_in_profit),
    description: r.description ? String(r.description) : null, isLeaf: Boolean(r.is_leaf),
    enabled: Boolean(r.enabled), version: Number(r.version),
  };
}
export function mapDrillItem(r: Record<string, unknown>, docKind: "EXPENSE" | "OTHER_INCOME"): ProfitReportDrillItem {
  return {
    documentId: String(r.document_id), number: String(r.number), docKind, businessDate: isoDate(r.business_date),
    categoryCode: String(r.category_code), categoryName: String(r.category_name),
    statGroup: String(r.stat_group) as FinanceStatGroup, amount: formatMinorMoney(toMinor(r.amount)),
    purpose: r.purpose ? String(r.purpose) : null,
  };
}

export function partyMovementsCte(canViewPurchase: boolean): string {
  const bridgeOnlyNoteSql = canViewPurchase ? `NULLIF(BTRIM(b.note), '')` : `NULL::text`;
  const purchaseNoteSql = canViewPurchase
    ? `COALESCE(NULLIF(BTRIM(ph.note), ''), CASE WHEN ph.rn = 1 THEN NULLIF(BTRIM(ph.bridge_note), '') ELSE NULL END)`
    : `NULL::text`;
  return `party_movements AS (
    SELECT op.party_kind, op.party_id, op.opening_date AS business_date, 'OPENING'::text AS source_kind, NULL::uuid AS document_id, false AS has_detail_page, '期初结转'::text AS number,
      COALESCE(op.note, '期初往来结余') AS summary, '期初结转'::text AS scope_label, NULLIF(BTRIM(op.note), '') AS doc_note,
      ABS(op.net_receivable)::numeric(18,2) AS amount, 0::numeric(18,2) AS discount_amount, 0::numeric(18,2) AS settled_amount, op.net_receivable::numeric(18,2) AS net_delta, 0 AS sort_rank
    FROM naijue_erp.finance_opening_party op
    UNION ALL
    SELECT 'SUPPLIER'::text, b.supplier_id, b.business_date, 'PURCHASE'::text, b.id, false, b.number,
      CASE WHEN b.business_type = 'PURCHASE_RETURN' THEN '采购退货' ELSE '采购进货' END || COALESCE(' · ' || b.warehouse_name, '') || '（历史桥接）',
      COALESCE(NULLIF(BTRIM(b.warehouse_name), ''), '总仓') || CASE WHEN b.business_type = 'PURCHASE_RETURN' THEN '（退货）' ELSE '' END, ${bridgeOnlyNoteSql},
      b.payable_amount::numeric(18,2), 0::numeric(18,2), b.cash_paid_amount::numeric(18,2), (-(b.payable_amount - b.cash_paid_amount))::numeric(18,2), 1
    FROM naijue_erp.finance_purchase_ap_bridge b WHERE b.status = 'APPROVED' AND (b.payable_amount <> 0 OR b.cash_paid_amount <> 0)
      AND NOT EXISTS (SELECT 1 FROM naijue_erp.purchase_header ph WHERE ph.number = b.number AND ph.supplier_id = b.supplier_id)
    UNION ALL
    SELECT 'SUPPLIER'::text, ph.supplier_id, ph.business_date, 'PURCHASE'::text, ph.id, true, ph.number,
      CASE ph.business_type WHEN 'RETURN' THEN '采购退货' ELSE '采购进货' END || COALESCE(' · ' || w.name, ''),
      COALESCE(NULLIF(BTRIM(w.name), ''), '总仓') || CASE ph.business_type WHEN 'RETURN' THEN '（退货）' ELSE '' END, ${purchaseNoteSql},
      ABS(ph.total_amount)::numeric(18,2), 0::numeric(18,2), (CASE WHEN ph.rn = 1 THEN COALESCE(ph.bridge_cash, 0) ELSE 0 END)::numeric(18,2),
      (-(ph.total_amount - CASE WHEN ph.rn = 1 THEN COALESCE(ph.bridge_cash, 0) ELSE 0 END))::numeric(18,2), 1
    FROM (SELECT ph.*, b.cash_paid_amount AS bridge_cash${canViewPurchase ? ", b.note AS bridge_note" : ""}, ROW_NUMBER() OVER (PARTITION BY ph.number, ph.supplier_id ORDER BY ph.created_at ASC NULLS LAST, ph.id ASC) AS rn
      FROM naijue_erp.purchase_header ph LEFT JOIN naijue_erp.finance_purchase_ap_bridge b ON b.number = ph.number AND b.supplier_id = ph.supplier_id AND b.status = 'APPROVED' WHERE ph.status = 'APPROVED') ph
    LEFT JOIN naijue_erp.warehouse w ON w.id = ph.warehouse_id WHERE ph.total_amount <> 0 OR (ph.rn = 1 AND COALESCE(ph.bridge_cash, 0) <> 0)
    UNION ALL
    SELECT 'CUSTOMER'::text, h.customer_id, h.business_date, 'SALES'::text, h.id, true, h.number,
      COALESCE(hl.name, CASE WHEN h.business_type = 'RETURN' AND h.net_due < 0 THEN '销售退货' WHEN h.business_type IN ('RETURN', 'EXCHANGE') THEN '销售换货' ELSE '销货单' END) || COALESCE(' · ' || sp.name, '') || CASE WHEN h.business_type = 'RETURN' AND h.net_due < 0 THEN '（退货）' WHEN h.business_type IN ('RETURN', 'EXCHANGE') THEN '（换货）' ELSE '' END || COALESCE(' · ' || NULLIF(BTRIM(h.note), ''), ''),
      COALESCE(NULLIF(BTRIM(hl.name), ''), '门店') || CASE WHEN h.business_type = 'RETURN' AND h.net_due < 0 THEN '（退货）' WHEN h.business_type IN ('RETURN', 'EXCHANGE') THEN '（换货）' ELSE '' END, NULLIF(BTRIM(h.note), ''),
      ABS(h.net_due)::numeric(18,2), 0::numeric(18,2),
      COALESCE((SELECT SUM(CASE WHEN ss.direction = 'REFUND' THEN -ss.amount ELSE ss.amount END) FROM naijue_erp.sales_settlement ss WHERE ss.sales_id = h.id), 0)::numeric(18,2),
      (h.net_due - COALESCE((SELECT SUM(CASE WHEN ss.direction = 'REFUND' THEN -ss.amount ELSE ss.amount END) FROM naijue_erp.sales_settlement ss WHERE ss.sales_id = h.id), 0))::numeric(18,2), 2
    FROM naijue_erp.sales_header h LEFT JOIN naijue_erp.hall hl ON hl.id = h.hall_id LEFT JOIN naijue_erp.staff sp ON sp.id = h.salesperson_id
    WHERE h.status = 'APPROVED' AND (h.net_due <> 0 OR EXISTS (SELECT 1 FROM naijue_erp.sales_settlement ss WHERE ss.sales_id = h.id AND ss.amount <> 0))
    UNION ALL
    SELECT d.party_kind, d.party_id, d.business_date, d.doc_kind, d.id, true, d.number,
      COALESCE(NULLIF(d.note, ''), CASE d.doc_kind WHEN 'PAYMENT' THEN CASE WHEN d.total_amount < 0 THEN '往来退款' ELSE '往来付款' END WHEN 'RECEIPT' THEN CASE WHEN d.total_amount < 0 THEN '退回客户款' ELSE '往来回款' END WHEN 'EXPENSE' THEN '往来费用' ELSE CASE WHEN d.adjust_direction IN ('RECEIVABLE_UP', 'PAYABLE_DOWN') THEN '应收' ELSE '应付' END END),
      CASE d.doc_kind WHEN 'PAYMENT' THEN COALESCE(${DOC_SETTLE_ACCS_SQL}, '往来付款') WHEN 'RECEIPT' THEN COALESCE(${DOC_SETTLE_ACCS_SQL}, '往来收款') WHEN 'EXPENSE' THEN CASE d.scope_kind WHEN 'HALL' THEN COALESCE(hl.name, '营业厅') ELSE '总部公共' END ELSE '手工欠账' END,
      NULLIF(BTRIM(d.note), ''), d.total_amount::numeric(18,2), d.discount_amount::numeric(18,2),
      (CASE d.doc_kind WHEN 'EXPENSE' THEN COALESCE((SELECT SUM(fs.amount) FROM naijue_erp.finance_document_settlement fs WHERE fs.document_id = d.id), 0) WHEN 'PAYMENT' THEN d.total_amount WHEN 'RECEIPT' THEN d.total_amount ELSE 0 END)::numeric(18,2),
      (CASE d.doc_kind WHEN 'PAYMENT' THEN (d.total_amount + d.discount_amount) WHEN 'RECEIPT' THEN -(d.total_amount + d.discount_amount) WHEN 'PARTY_ADJUST' THEN CASE WHEN d.adjust_direction IN ('RECEIVABLE_UP', 'PAYABLE_DOWN') THEN d.total_amount ELSE -d.total_amount END WHEN 'EXPENSE' THEN -(d.total_amount - COALESCE((SELECT SUM(fs.amount) FROM naijue_erp.finance_document_settlement fs WHERE fs.document_id = d.id), 0)) ELSE 0 END)::numeric(18,2), 3
    FROM naijue_erp.finance_document d LEFT JOIN naijue_erp.hall hl ON hl.id = d.hall_id
    WHERE d.status = 'APPROVED' AND d.party_id IS NOT NULL AND d.doc_kind IN ('PAYMENT', 'RECEIPT', 'PARTY_ADJUST', 'EXPENSE')
  )`;
}

export function fundMovementsCte(canViewPurchase: boolean): string {
  const purchaseBridgeNoteSql = canViewPurchase
    ? `COALESCE(NULLIF(BTRIM(b.note), ''), (SELECT NULLIF(BTRIM(ph.note), '') FROM naijue_erp.purchase_header ph WHERE ph.number = b.number AND ph.supplier_id = b.supplier_id AND ph.status = 'APPROVED' ORDER BY ph.created_at ASC NULLS LAST, ph.id ASC LIMIT 1))`
    : `NULL::text`;
  return `fund_movements AS (
    SELECT f.payment_account_id AS account_id, f.opening_date AS business_date, 'OPENING'::text AS source_kind, NULL::uuid AS document_id, '期初结转'::text AS number, COALESCE(f.note, '期初资金余额') AS summary, '期初资金结转'::text AS scope_label, NULLIF(BTRIM(f.note), '') AS doc_note, f.amount::numeric(18,2) AS delta, 0 AS sort_rank, '0:' || f.payment_account_id::text AS tie_key FROM naijue_erp.finance_opening_fund f
    UNION ALL
    SELECT ss.payment_account_id, h.business_date, 'SALES'::text, h.id, h.number, COALESCE(hl.name, c.name, '零售') || CASE WHEN ss.direction = 'REFUND' THEN ' · 销售退款' ELSE ' · 销售收银' END, COALESCE(NULLIF(BTRIM(hl.name), ''), NULLIF(BTRIM(c.name), ''), '零售') || CASE WHEN hl.name IS NOT NULL AND NULLIF(BTRIM(c.name), '') IS NOT NULL THEN ' · ' || c.name ELSE '' END, NULLIF(BTRIM(h.note), ''), CASE WHEN ss.direction = 'REFUND' THEN -ss.amount ELSE ss.amount END::numeric(18,2), 1, '1:' || LPAD(ss.line_no::text, 6, '0') || ':' || ss.id::text
    FROM naijue_erp.sales_settlement ss JOIN naijue_erp.sales_header h ON h.id = ss.sales_id LEFT JOIN naijue_erp.hall hl ON hl.id = h.hall_id LEFT JOIN naijue_erp.customer c ON c.id = h.customer_id WHERE h.status = 'APPROVED' AND ss.amount > 0
    UNION ALL
    SELECT b.payment_account_id, b.business_date, 'PURCHASE'::text, b.id, b.number, COALESCE(sup.name, '供应商') || ' · 采购现付', COALESCE(sup.name, '供应商'), ${purchaseBridgeNoteSql}, (-b.cash_paid_amount)::numeric(18,2), 2, '2:' || b.id::text
    FROM naijue_erp.finance_purchase_ap_bridge b LEFT JOIN naijue_erp.supplier sup ON sup.id = b.supplier_id
    WHERE b.status = 'APPROVED' AND b.payment_account_id IS NOT NULL AND b.cash_paid_amount <> 0
      AND (NOT EXISTS (SELECT 1 FROM naijue_erp.purchase_header ph WHERE ph.number = b.number AND ph.supplier_id = b.supplier_id) OR EXISTS (SELECT 1 FROM naijue_erp.purchase_header ph WHERE ph.number = b.number AND ph.supplier_id = b.supplier_id AND ph.status = 'APPROVED'))
    UNION ALL
    SELECT fs.payment_account_id, d.business_date, d.doc_kind, d.id, d.number,
      COALESCE(CASE WHEN d.doc_kind = 'EXPENSE' THEN CASE d.scope_kind WHEN 'HALL' THEN COALESCE(hl.name, '营业厅') ELSE '总部公共' END || ' · ' || COALESCE(${DOC_LINE_CATS_SQL}, '日常费用') END, sup.name, cust.name, ${DOC_LINE_CATS_SQL}, d.note, d.doc_kind) || COALESCE(' · ' || NULLIF(d.note, ''), ''),
      CASE WHEN d.doc_kind = 'EXPENSE' THEN CASE d.scope_kind WHEN 'HALL' THEN COALESCE(hl.name, '营业厅') ELSE '总部公共' END || COALESCE(' · ' || NULLIF(${DOC_LINE_CATS_SQL}, ''), '') WHEN d.doc_kind = 'OTHER_INCOME' THEN '总部公共' || COALESCE(' · ' || NULLIF(${DOC_LINE_CATS_SQL}, ''), '') ELSE COALESCE(sup.name, cust.name, '往来单位') END,
      NULLIF(BTRIM(d.note), ''), CASE WHEN d.doc_kind IN ('RECEIPT', 'OTHER_INCOME') THEN fs.amount ELSE -fs.amount END::numeric(18,2), 3, '3:' || LPAD(fs.line_no::text, 6, '0') || ':' || fs.id::text
    FROM naijue_erp.finance_document_settlement fs JOIN naijue_erp.finance_document d ON d.id = fs.document_id LEFT JOIN naijue_erp.hall hl ON hl.id = d.hall_id
    LEFT JOIN naijue_erp.supplier sup ON d.party_kind = 'SUPPLIER' AND sup.id = d.party_id LEFT JOIN naijue_erp.customer cust ON d.party_kind = 'CUSTOMER' AND cust.id = d.party_id
    WHERE d.status = 'APPROVED' AND d.doc_kind IN ('PAYMENT', 'RECEIPT', 'EXPENSE', 'OTHER_INCOME')
    UNION ALL
    SELECT d.from_account_id, d.business_date, 'ACCOUNT_TRANSFER'::text, d.id, d.number, '转出至 ' || COALESCE(to_acc.name, '目标账户') || COALESCE(' · ' || NULLIF(d.note, ''), ''), '转出至 ' || COALESCE(to_acc.name, '目标账户'), NULLIF(BTRIM(d.note), ''), (-d.total_amount)::numeric(18,2), 4, '4:' || d.id::text || ':out'
    FROM naijue_erp.finance_document d LEFT JOIN naijue_erp.payment_account to_acc ON to_acc.id = d.to_account_id WHERE d.status = 'APPROVED' AND d.doc_kind = 'ACCOUNT_TRANSFER'
    UNION ALL
    SELECT d.to_account_id, d.business_date, 'ACCOUNT_TRANSFER'::text, d.id, d.number, '自 ' || COALESCE(from_acc.name, '来源账户') || ' 转入' || COALESCE(' · ' || NULLIF(d.note, ''), ''), '自 ' || COALESCE(from_acc.name, '来源账户') || ' 转入', NULLIF(BTRIM(d.note), ''), d.total_amount::numeric(18,2), 4, '4:' || d.id::text || ':in'
    FROM naijue_erp.finance_document d LEFT JOIN naijue_erp.payment_account from_acc ON from_acc.id = d.from_account_id WHERE d.status = 'APPROVED' AND d.doc_kind = 'ACCOUNT_TRANSFER'
  )`;
}
