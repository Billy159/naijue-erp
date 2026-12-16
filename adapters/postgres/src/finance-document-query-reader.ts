import { requireDomain } from "../../../packages/domain/src/errors.ts";
import { classifyFundAccountGroup, formatMinorMoney, type FinanceAdjustDirection, type FinanceDocKind, type FinanceDocStatus, type FinanceOriginKind, type FinancePartyKind, type FinanceScopeKind, type FinanceStatGroup } from "../../../packages/domain/src/finance.ts";
import type { FinanceCategoryListQuery, FinanceCategoryRecord, FinanceDocumentDetail, FinanceDocumentListItem, FinanceDocumentListPage, FinanceDocumentListQuery, FinanceReferencesResult } from "../../../packages/application/src/finance-ports.ts";
import type { PgQuery } from "./pg-transactions.ts";
import { isoDate, isoTimestamp, mapCategoryRow, toMinor } from "./finance-query-shared.ts";

export async function readFinanceReferences(query: PgQuery): Promise<FinanceReferencesResult> {
  const hallsRes = await query(`SELECT id, name, enabled FROM naijue_erp.hall ORDER BY enabled DESC, name COLLATE "C"`);
  const methodsRes = await query(`SELECT id, name, enabled FROM naijue_erp.payment_method ORDER BY enabled DESC, name COLLATE "C"`);
  const accountsRes = await query(`WITH bal AS (SELECT account_id, COALESCE(SUM(net_delta), 0)::numeric AS bal FROM naijue_erp.finance_fund_daily_summary GROUP BY account_id)
    SELECT pa.id, pa.name, pa.enabled, pa.payment_method_id, pm.name AS payment_method_name, COALESCE(bal.bal, 0)::text AS current_balance
    FROM naijue_erp.payment_account pa JOIN naijue_erp.payment_method pm ON pm.id = pa.payment_method_id LEFT JOIN bal ON bal.account_id = pa.id
    ORDER BY pa.enabled DESC, pa.name COLLATE "C"`);
  const catsRes = await query(`SELECT c.id, c.kind, c.code, c.name, c.parent_id, p.name AS parent_name, c.stat_group, c.include_in_profit, c.description, c.is_leaf, c.enabled, c.version
    FROM naijue_erp.finance_category c LEFT JOIN naijue_erp.finance_category p ON p.id = c.parent_id ORDER BY c.kind, c.enabled DESC, c.code COLLATE "C"`);
  const recentRes = await query(`SELECT l.category_id, COUNT(*)::int AS cnt FROM naijue_erp.finance_document_line l JOIN naijue_erp.finance_document d ON d.id = l.document_id JOIN naijue_erp.finance_category c ON c.id = l.category_id
    WHERE d.doc_kind = 'EXPENSE' AND d.status = 'APPROVED' AND c.enabled = true AND c.is_leaf = true GROUP BY l.category_id ORDER BY cnt DESC, l.category_id LIMIT 8`);
  const partiesRes = await query(`WITH all_parties AS (SELECT 'SUPPLIER'::text AS kind, id, code, name, enabled FROM naijue_erp.supplier UNION ALL SELECT 'CUSTOMER'::text AS kind, id, code, name, enabled FROM naijue_erp.customer)
    SELECT ap.kind, ap.id, ap.code, ap.name, ap.enabled, COALESCE(bal.net_receivable, 0)::text AS net_receivable, COALESCE(bal.tx_count, 0)::int AS tx_count
    FROM all_parties ap LEFT JOIN naijue_erp.party_balance_summary bal ON bal.party_kind = ap.kind AND bal.party_id = ap.id ORDER BY ap.kind DESC, ap.enabled DESC, ap.name COLLATE "C"`);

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
}

export async function listFinanceDocuments(query: PgQuery, q: FinanceDocumentListQuery): Promise<FinanceDocumentListPage> {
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
}

export async function getFinanceDocumentDetail(query: PgQuery, id: string): Promise<FinanceDocumentDetail> {
  const headerRes = await query(`SELECT d.*, COALESCE(sup.name, cust.name) AS party_name, hl.name AS hall_name, fa.name AS from_account_name, ta.name AS to_account_name, COALESCE(cs.name, d.source_creator_name) AS creator_name
    FROM naijue_erp.finance_document d LEFT JOIN naijue_erp.supplier sup ON d.party_kind = 'SUPPLIER' AND sup.id = d.party_id LEFT JOIN naijue_erp.customer cust ON d.party_kind = 'CUSTOMER' AND cust.id = d.party_id
    LEFT JOIN naijue_erp.hall hl ON hl.id = d.hall_id LEFT JOIN naijue_erp.payment_account fa ON fa.id = d.from_account_id LEFT JOIN naijue_erp.payment_account ta ON ta.id = d.to_account_id LEFT JOIN naijue_erp.staff cs ON cs.id = d.created_by_staff_id
    WHERE d.id = $1::uuid`, [id]);
  requireDomain(headerRes.rows.length === 1, "FINANCE_NOT_FOUND", "单据不存在");
  const h = headerRes.rows[0]!;
  const linesRes = await query(`SELECT l.id, l.line_no, l.category_id, c.code AS category_code, c.name AS category_name, c.stat_group, l.amount::text, l.purpose FROM naijue_erp.finance_document_line l JOIN naijue_erp.finance_category c ON c.id = l.category_id WHERE l.document_id = $1::uuid ORDER BY l.line_no`, [id]);
  const settlesRes = await query(`SELECT s.id, s.line_no, s.payment_account_id, pa.name AS payment_account_name, COALESCE(s.payment_method_id, pa.payment_method_id) AS payment_method_id, pm.name AS payment_method_name, s.amount::text FROM naijue_erp.finance_document_settlement s JOIN naijue_erp.payment_account pa ON pa.id = s.payment_account_id LEFT JOIN naijue_erp.payment_method pm ON pm.id = COALESCE(s.payment_method_id, pa.payment_method_id) WHERE s.document_id = $1::uuid ORDER BY s.line_no`, [id]);
  const partyBalRes = h.party_kind && h.party_id
    ? await query(`SELECT COALESCE((SELECT net_receivable FROM naijue_erp.party_balance_summary WHERE party_kind = $1 AND party_id = $2::uuid), 0)::text AS bal`, [h.party_kind, h.party_id])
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
}

export async function listFinanceCategories(query: PgQuery, q: FinanceCategoryListQuery): Promise<readonly FinanceCategoryRecord[]> {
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
}
