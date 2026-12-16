import { requireDomain } from "../../../packages/domain/src/errors.ts";
import { classifyFundAccountGroup, formatMinorMoney } from "../../../packages/domain/src/finance.ts";
import type { FinanceActorIdentity, FundAccountLedgerEntry, FundAccountLedgerQuery, FundAccountLedgerReport, FundAccountSalesDayItem, FundAccountSalesDayQuery, FundAccountSummaryQuery, FundAccountSummaryReport, FundAccountSummaryRow } from "../../../packages/application/src/finance-ports.ts";
import type { PgQuery } from "./pg-transactions.ts";
import { fundMovementsCte, hhmm, isoDate, openingBucketSql, periodBucketSql, toMinor } from "./finance-query-shared.ts";

export async function queryFinanceFundAccountSummary(query: PgQuery, q: FundAccountSummaryQuery): Promise<FundAccountSummaryReport> {
  const res = await query(`WITH fund_movements AS (
      SELECT account_id, business_date, CASE WHEN is_opening THEN 'OPENING'::text ELSE 'PERIOD'::text END AS source_kind, inflow, outflow, net_delta AS delta FROM naijue_erp.finance_fund_daily_summary
    ), first_tx AS (
      SELECT account_id, MIN(business_date) AS first_tx_date FROM fund_movements WHERE source_kind <> 'OPENING' GROUP BY account_id
    ), agg AS (
      SELECT fm.account_id,
        COALESCE(SUM(fm.delta) FILTER (WHERE ${openingBucketSql("fm", "ft", "$1", "$2")}), 0)::numeric(18,2) AS opening_bal,
        COALESCE(SUM(fm.inflow) FILTER (WHERE fm.source_kind <> 'OPENING' AND ${periodBucketSql("fm", "ft", "$1", "$2")}), 0)::numeric(18,2) AS period_in,
        COALESCE(SUM(fm.outflow) FILTER (WHERE fm.source_kind <> 'OPENING' AND ${periodBucketSql("fm", "ft", "$1", "$2")}), 0)::numeric(18,2) AS period_out,
        COALESCE(SUM(fm.delta) FILTER (WHERE $2::date IS NULL OR fm.business_date <= $2::date), 0)::numeric(18,2) AS closing_bal
      FROM fund_movements fm LEFT JOIN first_tx ft ON ft.account_id = fm.account_id GROUP BY fm.account_id
    )
    SELECT pa.id, pa.name, pa.enabled, pm.name AS payment_method_name, COALESCE(agg.opening_bal, 0)::text AS opening_bal,
           COALESCE(agg.period_in, 0)::text AS period_in, COALESCE(agg.period_out, 0)::text AS period_out, COALESCE(agg.closing_bal, 0)::text AS closing_bal
    FROM naijue_erp.payment_account pa JOIN naijue_erp.payment_method pm ON pm.id = pa.payment_method_id LEFT JOIN agg ON agg.account_id = pa.id
    ORDER BY pa.enabled DESC, ABS(COALESCE(agg.closing_bal, 0)) DESC, pa.name COLLATE "C"`, [q.dateFrom, q.dateTo]);
  const rows: FundAccountSummaryRow[] = [];
  let totalBalance = 0n, bankPublicBalance = 0n, wechatAlipayCashBalance = 0n, mallCounterBalance = 0n, totalInflow = 0n, totalOutflow = 0n;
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
}

export async function queryFinanceFundAccountLedger(
  query: PgQuery,
  identity: FinanceActorIdentity,
  q: FundAccountLedgerQuery,
): Promise<FundAccountLedgerReport> {
  const accRes = await query(`SELECT id, name FROM naijue_erp.payment_account WHERE id = $1::uuid`, [q.accountId]);
  requireDomain(accRes.rows.length === 1, "FINANCE_NOT_FOUND", "资金账户不存在");
  const acc = accRes.rows[0]!;

  const res = await query(`
    WITH ${fundMovementsCte(Boolean(identity.canViewPurchase))},
    scoped AS (SELECT business_date, source_kind, document_id, number, summary, scope_label, doc_note, delta, sort_rank, tie_key FROM fund_movements WHERE account_id = $1::uuid),
    first_tx AS (SELECT MIN(business_date) AS first_tx_date FROM scoped WHERE source_kind <> 'OPENING'),
    classified AS (SELECT s.*, (${openingBucketSql("s", "ft", "$2", "$3")}) AS is_opening FROM scoped s CROSS JOIN first_tx ft),
    opening_agg AS (SELECT COALESCE(SUM(delta), 0)::text AS opening_bal FROM classified WHERE is_opening),
    in_range AS (
      SELECT business_date, source_kind, document_id, number, summary, scope_label, doc_note, delta, sort_rank, tie_key
      FROM classified WHERE NOT is_opening AND ($2::date IS NULL OR business_date >= $2::date) AND ($3::date IS NULL OR business_date <= $3::date)
    ),
    period_totals AS (SELECT COALESCE(SUM(GREATEST(delta, 0)) FILTER (WHERE source_kind <> 'OPENING'), 0)::text AS period_inflow, COALESCE(SUM(GREATEST(-delta, 0)) FILTER (WHERE source_kind <> 'OPENING'), 0)::text AS period_outflow FROM in_range),
    collapsed AS (
      SELECT business_date, source_kind, document_id, number, summary, scope_label, doc_note, delta::numeric AS delta,
             CASE WHEN source_kind = 'OPENING' THEN 0::numeric ELSE GREATEST(delta, 0)::numeric END AS inflow,
             CASE WHEN source_kind = 'OPENING' THEN 0::numeric ELSE GREATEST(-delta, 0)::numeric END AS outflow, sort_rank, tie_key, 1::int AS sales_count
      FROM in_range WHERE NOT $4::boolean OR source_kind <> 'SALES'
      UNION ALL
      SELECT business_date, 'SALES_DAILY'::text, NULL::uuid, '销货日合计'::text,
             CASE WHEN COUNT(DISTINCT COALESCE(NULLIF(SPLIT_PART(summary, ' · ', 1), ''), '门店')) = 1 THEN COALESCE(NULLIF(SPLIT_PART(MIN(summary), ' · ', 1), ''), '门店') || ' · 当日零售收银' ELSE '多门店 · 当日零售收银' END,
             CASE WHEN COUNT(DISTINCT COALESCE(NULLIF(SPLIT_PART(summary, ' · ', 1), ''), '门店')) = 1 THEN COALESCE(NULLIF(SPLIT_PART(MIN(summary), ' · ', 1), ''), '门店') ELSE '多门店' END,
             '当日零售收银'::text, SUM(delta)::numeric AS delta, SUM(GREATEST(delta, 0))::numeric AS inflow, SUM(GREATEST(-delta, 0))::numeric AS outflow,
             1, '1:daily:' || business_date::text, COUNT(DISTINCT document_id)::int
      FROM in_range WHERE $4::boolean AND source_kind = 'SALES' GROUP BY business_date
    )
    SELECT (SELECT opening_bal FROM opening_agg) AS opening_bal, (SELECT period_inflow FROM period_totals) AS period_inflow, (SELECT period_outflow FROM period_totals) AS period_outflow,
           business_date, source_kind, document_id, number, summary, scope_label, doc_note, delta::text, inflow::text, outflow::text, sort_rank, sales_count
    FROM collapsed ORDER BY business_date ASC, sort_rank ASC, number ASC, tie_key ASC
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
}

export async function queryFinanceFundAccountSalesDay(query: PgQuery, q: FundAccountSalesDayQuery): Promise<readonly FundAccountSalesDayItem[]> {
  const res = await query(`
    SELECT h.id AS sales_id, h.number, COALESCE(h.approved_at, h.created_at) AS ts, hl.name AS hall_name, COALESCE(c.name, '零售') AS customer_name, NULLIF(BTRIM(h.note), '') AS note,
           SUM(CASE WHEN ss.direction = 'REFUND' THEN -ss.amount ELSE ss.amount END)::text AS delta,
           SUM(CASE WHEN ss.direction = 'REFUND' THEN 0 ELSE ss.amount END)::text AS inflow,
           SUM(CASE WHEN ss.direction = 'REFUND' THEN ss.amount ELSE 0 END)::text AS outflow,
           (SELECT CASE WHEN COUNT(DISTINCT ss2.payment_account_id) > 1 THEN '拆单：' || string_agg(COALESCE(pa2.name, ss2.account_name_snapshot, '账户') || ' ' || (CASE WHEN ss2.direction = 'REFUND' THEN -ss2.amount ELSE ss2.amount END)::numeric(18,2)::text, ' / ' ORDER BY ss2.line_no) ELSE NULL END
            FROM naijue_erp.sales_settlement ss2 LEFT JOIN naijue_erp.payment_account pa2 ON pa2.id = ss2.payment_account_id WHERE ss2.sales_id = h.id AND ss2.amount > 0) AS split_summary
    FROM naijue_erp.sales_settlement ss JOIN naijue_erp.sales_header h ON h.id = ss.sales_id
    LEFT JOIN naijue_erp.hall hl ON hl.id = h.hall_id LEFT JOIN naijue_erp.customer c ON c.id = h.customer_id
    WHERE ss.payment_account_id = $1::uuid AND h.business_date = $2::date AND h.status = 'APPROVED' AND ss.amount > 0
    GROUP BY h.id, h.number, h.approved_at, h.created_at, hl.name, c.name, h.note ORDER BY COALESCE(h.approved_at, h.created_at) DESC, h.number DESC
  `, [q.accountId, q.businessDate]);
  return res.rows.map(r => {
    const delta = toMinor(r.delta), inflow = r.inflow != null ? toMinor(r.inflow) : (delta > 0n ? delta : 0n), outflow = r.outflow != null ? toMinor(r.outflow) : (delta < 0n ? -delta : 0n);
    return {
      salesId: String(r.sales_id), number: String(r.number), businessTime: hhmm(r.ts),
      ...(r.hall_name !== undefined ? { hallName: r.hall_name ? String(r.hall_name) : null } : {}),
      customerName: String(r.customer_name), ...(r.note !== undefined ? { note: r.note ? String(r.note) : null } : {}),
      delta: formatMinorMoney(delta), inflow: formatMinorMoney(inflow), outflow: formatMinorMoney(outflow),
      splitSummary: r.split_summary ? String(r.split_summary) : null,
    };
  });
}
