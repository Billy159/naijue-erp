import { requireDomain } from "../../../packages/domain/src/errors.ts";
import { formatMinorMoney, type FinancePartyKind } from "../../../packages/domain/src/finance.ts";
import type { FinanceActorIdentity, PartyReconciliationQuery, PartyReconciliationReport, PartyReconciliationRow, PartyStatementEntry, PartyStatementQuery, PartyStatementReport } from "../../../packages/application/src/finance-ports.ts";
import type { PgQuery } from "./pg-transactions.ts";
import { isoDate, openingBucketSql, partyMovementsCte, periodBucketSql, toMinor } from "./finance-query-shared.ts";

export async function queryFinancePartyReconciliation(query: PgQuery, q: PartyReconciliationQuery): Promise<PartyReconciliationReport> {
  const params: unknown[] = [q.dateFrom, q.dateTo];
  const conds: string[] = [];
  if (q.partyKind !== "ALL") { params.push(q.partyKind); conds.push(`ap.party_kind = $${params.length}`); }
  if (q.search) { params.push(`%${q.search}%`); conds.push(`(ap.code ILIKE $${params.length} OR ap.name ILIKE $${params.length})`); }
  const whereSql = conds.length > 0 ? `WHERE ${conds.join(" AND ")}` : "";

  const res = await query(`WITH party_movements AS (
      SELECT party_kind, party_id, business_date, CASE WHEN is_opening THEN 'OPENING'::text ELSE 'PERIOD'::text END AS source_kind, net_delta, tx_count FROM naijue_erp.finance_party_daily_summary
    ), all_parties AS (
      SELECT 'SUPPLIER'::text AS party_kind, id AS party_id, code, name FROM naijue_erp.supplier UNION ALL SELECT 'CUSTOMER'::text, id, code, name FROM naijue_erp.customer
    ), first_tx AS (
      SELECT party_kind, party_id, MIN(business_date) AS first_tx_date FROM party_movements WHERE source_kind <> 'OPENING' GROUP BY party_kind, party_id
    ), agg AS (
      SELECT pm.party_kind, pm.party_id,
        COALESCE(SUM(pm.net_delta) FILTER (WHERE ${openingBucketSql("pm", "ft", "$1", "$2")}), 0)::numeric(18,2) AS opening_net,
        COALESCE(SUM(pm.net_delta) FILTER (WHERE ${periodBucketSql("pm", "ft", "$1", "$2")}), 0)::numeric(18,2) AS period_net,
        COALESCE(SUM(pm.tx_count) FILTER (WHERE ${periodBucketSql("pm", "ft", "$1", "$2")}), 0)::int AS period_tx_count,
        COALESCE(SUM(pm.net_delta) FILTER (WHERE $2::date IS NULL OR pm.business_date <= $2::date), 0)::numeric(18,2) AS closing_net,
        MAX(pm.business_date) FILTER (WHERE $2::date IS NULL OR pm.business_date <= $2::date) AS last_date
      FROM party_movements pm LEFT JOIN first_tx ft ON ft.party_kind = pm.party_kind AND ft.party_id = pm.party_id GROUP BY pm.party_kind, pm.party_id
    )
    SELECT ap.party_kind, ap.party_id, ap.code, ap.name, COALESCE(agg.opening_net, 0)::text AS opening_net, COALESCE(agg.period_net, 0)::text AS period_net,
           COALESCE(agg.period_tx_count, 0)::int AS period_tx_count, COALESCE(agg.closing_net, 0)::text AS closing_net, agg.last_date
    FROM all_parties ap LEFT JOIN agg ON agg.party_kind = ap.party_kind AND agg.party_id = ap.party_id ${whereSql}
    ORDER BY ABS(COALESCE(agg.closing_net, 0)) DESC, ap.party_kind DESC, ap.name COLLATE "C"`, params);
  const adjustCntRes = await query(`SELECT COUNT(*)::int AS cnt FROM naijue_erp.finance_document WHERE doc_kind = 'PARTY_ADJUST' AND status = 'APPROVED'`);
  const rows: PartyReconciliationRow[] = [];
  let totalSupplierPayable = 0n, totalSupplierReceivable = 0n, totalCustomerReceivable = 0n, totalCustomerPayable = 0n, activePartyCount = 0;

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
}

export async function queryFinancePartyStatement(
  query: PgQuery,
  identity: FinanceActorIdentity,
  q: PartyStatementQuery,
): Promise<PartyStatementReport> {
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
    let incDebtDelta = 0n;
    let settledDelta = 0n;
    if (sk === "OPENING") {
      dueDelta = q.partyKind === "SUPPLIER" ? -delta : delta;
    } else if (q.partyKind === "CUSTOMER") {
      if (sk === "SALES") {
        const gross = delta + settledAmt;
        if (gross > 0n) incDebtDelta = gross;
        settledDelta = settledAmt;
        dueDelta = gross;
        paidDelta = settledAmt;
      } else if (sk === "EXPENSE") {
        const gross = delta - settledAmt;
        if (gross > 0n) incDebtDelta = gross;
        settledDelta = -settledAmt;
        dueDelta = -(amt);
        paidDelta = -settledAmt;
      } else if (sk === "PARTY_ADJUST") {
        if (delta > 0n) incDebtDelta = delta;
        dueDelta = delta;
      } else if (sk === "RECEIPT") {
        settledDelta = amt;
        paidDelta = amt;
        signedDisc = disc;
      } else if (sk === "PAYMENT") {
        settledDelta = -amt;
        paidDelta = -amt;
        signedDisc = -disc;
      }
    } else {
      if (sk === "PURCHASE" || sk === "EXPENSE") {
        const gross = -(delta - settledAmt);
        if (gross > 0n) incDebtDelta = gross;
        settledDelta = settledAmt;
        dueDelta = gross;
        paidDelta = settledAmt;
      } else if (sk === "PARTY_ADJUST") {
        if (delta < 0n) incDebtDelta = -delta;
        dueDelta = -delta;
      } else if (sk === "PAYMENT") {
        settledDelta = amt;
        paidDelta = amt;
        signedDisc = disc;
      } else if (sk === "RECEIPT") {
        settledDelta = -amt;
        paidDelta = -amt;
        signedDisc = -disc;
      }
    }

    const isCashOnlyZeroDelta = sk !== "OPENING" && delta === 0n && settledAmt !== 0n;
    if (q.hideCashSettled && isCashOnlyZeroDelta) continue;

    periodIncreaseDebt += incDebtDelta;
    periodSettled += settledDelta;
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

  const salesIds = Array.from(new Set(allEntries.filter(e => e.sourceKind === "SALES" && e.documentId).map(e => e.documentId!)));
  const purchaseIds = Array.from(new Set(allEntries.filter(e => e.sourceKind === "PURCHASE" && e.hasDetailPage !== false && e.documentId).map(e => e.documentId!)));
  const qtyMap = new Map<string, string>();
  const parseQtyText = (v: unknown): string | null => {
    if (v === null || v === undefined) return null;
    const s = String(v).trim();
    return /^-?\d+$/.test(s) ? s : null;
  };
  if (salesIds.length > 0) {
    const sq = await query(
      `SELECT l.sales_id AS doc_id, SUM(l.quantity::numeric)::text AS qty
       FROM naijue_erp.sales_line l
       WHERE l.sales_id = ANY($1::uuid[]) AND l.is_current
       GROUP BY l.sales_id`,
      [salesIds],
    );
    for (const row of sq.rows) {
      const qt = parseQtyText(row.qty);
      if (row.doc_id && qt !== null) qtyMap.set(`SALES:${String(row.doc_id)}`, qt);
    }
  }
  if (purchaseIds.length > 0) {
    const pq = await query(
      `SELECT l.purchase_id AS doc_id, SUM(l.quantity::numeric)::text AS qty
       FROM naijue_erp.purchase_line l
       WHERE l.purchase_id = ANY($1::uuid[]) AND l.is_current
       GROUP BY l.purchase_id`,
      [purchaseIds],
    );
    for (const row of pq.rows) {
      const qt = parseQtyText(row.qty);
      if (row.doc_id && qt !== null) qtyMap.set(`PURCHASE:${String(row.doc_id)}`, qt);
    }
  }
  let periodQty = 0n;
  let hasAnyQty = false;
  const enrichedEntries: PartyStatementEntry[] = allEntries.map(entry => {
    const canHaveQty = entry.documentId && (entry.sourceKind === "SALES" || (entry.sourceKind === "PURCHASE" && entry.hasDetailPage !== false));
    const quantity = canHaveQty ? (qtyMap.get(`${entry.sourceKind}:${entry.documentId}`) ?? null) : null;
    if (quantity !== null) {
      periodQty += BigInt(quantity);
      hasAnyQty = true;
    }
    return { ...entry, quantity };
  });

  const pageSize = q.pageSize ?? 200, requestedPage = q.page ?? 1;
  const maxPage = pageSize === 0 ? 1 : Math.max(1, Math.ceil(enrichedEntries.length / pageSize));
  const page = pageSize === 0 ? 1 : Math.min(requestedPage, maxPage);
  const entries = pageSize === 0 ? enrichedEntries : enrichedEntries.slice((page - 1) * pageSize, page * pageSize);

  return {
    partyKind: q.partyKind, partyId: q.partyId, partyCode: String(party.code), partyName: String(party.name),
    openingNetReceivable: formatMinorMoney(opening), periodIncreaseDebt: formatMinorMoney(periodIncreaseDebt),
    periodSettled: formatMinorMoney(periodSettled), periodDueTotal: formatMinorMoney(periodDueTotal),
    periodPaidTotal: formatMinorMoney(periodPaidTotal), periodDiscountTotal: formatMinorMoney(periodDiscountTotal),
    periodQuantityTotal: hasAnyQty ? periodQty.toString() : null,
    periodNetDelta: formatMinorMoney(running - opening), closingNetReceivable: formatMinorMoney(running),
    totalEntries: enrichedEntries.length, page, pageSize, entries,
  };
}
