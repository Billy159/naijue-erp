import { formatMinorMoney, type FinanceScopeKind, type FinanceStatGroup } from "../../../packages/domain/src/finance.ts";
import type { ProfitMissingCostItem, ProfitReport, ProfitReportDrillItem, ProfitReportQuery, ProfitReportRow } from "../../../packages/application/src/finance-ports.ts";
import type { PgQuery } from "./pg-transactions.ts";
import { isoDate, mapDrillItem, toMinor } from "./finance-query-shared.ts";

export async function queryFinanceProfitReport(query: PgQuery, q: ProfitReportQuery, usePerfSummary = false): Promise<ProfitReport> {
  const hallsRes = await query(`SELECT id, name, enabled FROM naijue_erp.hall ORDER BY enabled DESC, name COLLATE "C"`);
  const effectiveUnitCostSql = `CASE WHEN snap.sales_line_id IS NOT NULL AND snap.cost_source IS DISTINCT FROM 'MISSING' THEN snap.unit_cost ELSE COALESCE(NULLIF(pcs.avg_purchase_cost, 0), NULLIF(pcs.latest_purchase_cost, 0), NULLIF(pcs.reference_cost, 0), NULLIF(p.purchase_price, 0), 0) END`;
  const salesRes = usePerfSummary
    ? await query(`SELECT hall_id, COALESCE(SUM(net_sales), 0)::text AS net_sales, COALESCE(SUM(sales_count), 0)::int AS sales_count FROM naijue_erp.hall_daily_performance_summary WHERE ($1::date IS NULL OR business_date >= $1::date) AND ($2::date IS NULL OR business_date <= $2::date) GROUP BY hall_id`, [q.dateFrom, q.dateTo])
    : await query(`SELECT h.hall_id, COALESCE(SUM(h.net_due), 0)::text AS net_sales, COUNT(*)::int AS sales_count FROM naijue_erp.sales_header h WHERE h.status = 'APPROVED' AND ($1::date IS NULL OR h.business_date >= $1::date) AND ($2::date IS NULL OR h.business_date <= $2::date) GROUP BY h.hall_id`, [q.dateFrom, q.dateTo]);
  const costRes = usePerfSummary
    ? await query(`WITH s AS (SELECT hall_key, hall_id, SUM(snapshot_cost) AS sc, SUM(total_lines)::int AS tl, SUM(snap_priced_lines)::int AS spl FROM naijue_erp.hall_daily_performance_summary WHERE ($1::date IS NULL OR business_date >= $1::date) AND ($2::date IS NULL OR business_date <= $2::date) GROUP BY hall_key, hall_id), u AS (SELECT u.hall_key, u.hall_id, SUM(u.qty_sum * COALESCE(NULLIF(pcs.avg_purchase_cost, 0), NULLIF(pcs.latest_purchase_cost, 0), NULLIF(pcs.reference_cost, 0), NULLIF(p.purchase_price, 0), 0)) AS fc, COALESCE(SUM(u.line_count) FILTER (WHERE COALESCE(NULLIF(pcs.avg_purchase_cost, 0), NULLIF(pcs.latest_purchase_cost, 0), NULLIF(pcs.reference_cost, 0), NULLIF(p.purchase_price, 0), 0) > 0), 0)::int AS fpl FROM naijue_erp.hall_daily_unpriced_sales_summary u JOIN naijue_erp.product p ON p.id = u.product_id LEFT JOIN naijue_erp.product_cost_state pcs ON pcs.product_id = p.id WHERE ($1::date IS NULL OR u.business_date >= $1::date) AND ($2::date IS NULL OR u.business_date <= $2::date) GROUP BY u.hall_key, u.hall_id) SELECT COALESCE(s.hall_id, u.hall_id) AS hall_id, ROUND(COALESCE(s.sc, 0) + COALESCE(u.fc, 0), 2)::text AS ref_cost, COALESCE(s.tl, 0)::int AS total_lines, (COALESCE(s.spl, 0) + COALESCE(u.fpl, 0))::int AS priced_lines, (COALESCE(s.tl, 0) - COALESCE(s.spl, 0) - COALESCE(u.fpl, 0))::int AS missing_lines FROM s FULL OUTER JOIN u ON u.hall_key = s.hall_key WHERE COALESCE(s.tl, 0) > 0 OR COALESCE(u.fpl, 0) > 0`, [q.dateFrom, q.dateTo])
    : await query(`SELECT h.hall_id, ROUND(COALESCE(SUM(${effectiveUnitCostSql} * sl.quantity), 0), 2)::text AS ref_cost, COUNT(*)::int AS total_lines, COUNT(*) FILTER (WHERE ${effectiveUnitCostSql} > 0)::int AS priced_lines, COUNT(*) FILTER (WHERE ${effectiveUnitCostSql} <= 0)::int AS missing_lines FROM naijue_erp.sales_line sl JOIN naijue_erp.sales_header h ON h.id = sl.sales_id LEFT JOIN naijue_erp.sales_line_cost_snapshot snap ON snap.sales_line_id = sl.id LEFT JOIN naijue_erp.sku sk ON sk.id = sl.sku_id LEFT JOIN naijue_erp.product p ON p.id = sk.product_id LEFT JOIN naijue_erp.product_cost_state pcs ON pcs.product_id = p.id WHERE h.status = 'APPROVED' AND sl.is_current = true AND ($1::date IS NULL OR h.business_date >= $1::date) AND ($2::date IS NULL OR h.business_date <= $2::date) GROUP BY h.hall_id`, [q.dateFrom, q.dateTo]);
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
    ), 0)::text AS settlement_adj_total,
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
  let sumSales = 0n, sumCost = 0n, sumExpense = 0n, totalSalesLines = 0, pricedSalesLines = 0;
  const sortedEntries = [...unitMap.entries()].sort((a, b) => {
    const rank = (s: FinanceScopeKind) => s === "HALL" ? 0 : s === "WAREHOUSE" ? 1 : 2;
    if (rank(a[1].scopeKind) !== rank(b[1].scopeKind)) return rank(a[1].scopeKind) - rank(b[1].scopeKind);
    if (a[1].netSales !== b[1].netSales) return a[1].netSales > b[1].netSales ? -1 : 1;
    return b[1].operatingExpense > a[1].operatingExpense ? 1 : -1;
  });

  for (const [unitKey, u] of sortedEntries) {
    if (u.netSales === 0n && u.salesCount === 0 && u.refCost === 0n && u.operatingExpense === 0n && u.expenseLines === 0 && u.missingCostLines === 0) continue;
    if (needle && !u.unitName.toLowerCase().includes(needle)) continue;
    const grossProfit = u.netSales - u.refCost, netContribution = grossProfit - u.operatingExpense;
    const grossMarginPct = u.netSales > 0n ? `${((Number(grossProfit) / Number(u.netSales)) * 100).toFixed(1)}%` : null;
    const netMarginPct = u.netSales > 0n ? `${((Number(netContribution) / Number(u.netSales)) * 100).toFixed(1)}%` : null;
    sumSales += u.netSales; sumCost += u.refCost; sumExpense += u.operatingExpense;
    totalSalesLines += u.totalCostLines; pricedSalesLines += u.pricedCostLines;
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
  const sumGross = sumSales - sumCost, sumNetProfit = sumGross - sumExpense + effectiveOtherIncome + effectiveSettlementAdj;

  let drilldown: ProfitReport["drilldown"] = null, missingCostDrilldown: ProfitReport["missingCostDrilldown"] = null;
  if (q.drillUnitKey) {
    if (q.drillUnitKey.startsWith("MISSING_COST:")) {
      const isHall = q.drillUnitKey.startsWith("MISSING_COST:HALL:"), targetHallId = isHall ? q.drillUnitKey.slice(18) : null, baseUnitKey = isHall ? `HALL:${targetHallId}` : "HQ";
      const mcRes = await query(`SELECT h.id AS sales_id, h.number, h.business_date, p.id AS product_id,
          COALESCE(p.product_code, sl.product_code_snapshot, '') AS product_code, COALESCE(p.name, sl.product_name_snapshot, '未命名商品') AS product_name,
          COALESCE(col.name, sl.color_name_snapshot, '') AS color_name, COALESCE(sz.name, sl.size_name_snapshot, '') AS size_name,
          sl.quantity::text AS quantity, sl.deal_price::text AS deal_price
        FROM naijue_erp.sales_line sl JOIN naijue_erp.sales_header h ON h.id = sl.sales_id
        LEFT JOIN naijue_erp.sales_line_cost_snapshot snap ON snap.sales_line_id = sl.id LEFT JOIN naijue_erp.sku sk ON sk.id = sl.sku_id
        LEFT JOIN naijue_erp.product p ON p.id = sk.product_id LEFT JOIN naijue_erp.product_cost_state pcs ON pcs.product_id = p.id
        LEFT JOIN naijue_erp.color col ON col.id = sk.color_id LEFT JOIN naijue_erp.size sz ON sz.id = sk.size_id
        WHERE h.status = 'APPROVED' AND sl.is_current = true AND (${effectiveUnitCostSql} <= 0) AND (${isHall ? "h.hall_id = $3::uuid" : "h.hall_id IS NULL"})
          AND ($1::date IS NULL OR h.business_date >= $1::date) AND ($2::date IS NULL OR h.business_date <= $2::date)
        ORDER BY h.business_date DESC, h.number DESC, sl.line_no ASC LIMIT 501`, isHall ? [q.dateFrom, q.dateTo, targetHallId] : [q.dateFrom, q.dateTo]);
      const truncated = mcRes.rows.length > 500, sliced = truncated ? mcRes.rows.slice(0, 500) : mcRes.rows, unitInfo = unitMap.get(baseUnitKey);
      const items: ProfitMissingCostItem[] = sliced.map(r => ({
        salesId: String(r.sales_id), number: String(r.number), businessDate: isoDate(r.business_date),
        productId: r.product_id ? String(r.product_id) : null, productCode: String(r.product_code ?? ""),
        productName: String(r.product_name ?? ""), colorName: String(r.color_name ?? ""), sizeName: String(r.size_name ?? ""),
        quantity: String(r.quantity ?? "0"), dealPrice: formatMinorMoney(toMinor(r.deal_price)),
      }));
      missingCostDrilldown = { unitKey: baseUnitKey, unitName: unitInfo?.unitName ?? (isHall ? "营业厅" : "总部公共"), totalCount: unitInfo?.missingCostLines ?? items.length, items, truncated };
    } else if (q.drillUnitKey === "OTHER_INCOME") {
      const dRes = await query(`SELECT d.id AS document_id, d.number, d.doc_kind, d.business_date, c.code AS category_code, c.name AS category_name, c.stat_group, l.amount::text, COALESCE(l.purpose, d.note) AS purpose
        FROM naijue_erp.finance_document_line l JOIN naijue_erp.finance_document d ON d.id = l.document_id JOIN naijue_erp.finance_category c ON c.id = l.category_id
        WHERE d.status = 'APPROVED' AND d.doc_kind = 'OTHER_INCOME' AND d.exclude_from_profit = false AND c.include_in_profit = true
          AND ($1::date IS NULL OR d.business_date >= $1::date) AND ($2::date IS NULL OR d.business_date <= $2::date)
        ORDER BY d.business_date DESC, d.number DESC LIMIT 501`, [q.dateFrom, q.dateTo]);
      const truncated = dRes.rows.length > 500, sliced = truncated ? dRes.rows.slice(0, 500) : dRes.rows;
      drilldown = {
        unitKey: "OTHER_INCOME", unitName: "其他经营收入（日常收入单）", totalAmount: formatMinorMoney(otherIncomeTotal),
        groupSummary: { staffPayroll: "0.00", rentUtility: "0.00", otherExpense: "0.00" },
        items: sliced.map(r => mapDrillItem(r, "OTHER_INCOME")), truncated,
      };
    } else if (q.drillUnitKey === "SETTLEMENT_ADJUST") {
      const dRes = await query(`SELECT d.id AS document_id, d.number, d.doc_kind, d.business_date,
          CASE WHEN d.doc_kind = 'PAYMENT' THEN '付款抹零' WHEN d.doc_kind = 'RECEIPT' THEN '收款抹零' WHEN d.adjust_direction IN ('RECEIVABLE_UP', 'PAYABLE_DOWN') THEN '往来核销(+)' ELSE '坏账核销(-)' END AS category_name,
          CASE WHEN d.doc_kind = 'PAYMENT' THEN d.discount_amount WHEN d.doc_kind = 'RECEIPT' THEN -d.discount_amount WHEN d.adjust_direction IN ('RECEIVABLE_UP', 'PAYABLE_DOWN') THEN d.total_amount ELSE -d.total_amount END::text AS amount,
          CONCAT_WS(' · ', COALESCE(sup.name, cus.name), NULLIF(BTRIM(d.note), '')) AS purpose
        FROM naijue_erp.finance_document d LEFT JOIN naijue_erp.supplier sup ON d.party_kind = 'SUPPLIER' AND sup.id = d.party_id LEFT JOIN naijue_erp.customer cus ON d.party_kind = 'CUSTOMER' AND cus.id = d.party_id
        WHERE d.status = 'APPROVED' AND ((d.doc_kind IN ('PAYMENT', 'RECEIPT') AND d.discount_amount <> 0) OR (d.doc_kind = 'PARTY_ADJUST' AND d.include_in_profit = true))
          AND ($1::date IS NULL OR d.business_date >= $1::date) AND ($2::date IS NULL OR d.business_date <= $2::date)
        ORDER BY d.business_date DESC, d.number DESC LIMIT 501`, [q.dateFrom, q.dateTo]);
      const truncated = dRes.rows.length > 500, sliced = truncated ? dRes.rows.slice(0, 500) : dRes.rows;
      drilldown = {
        unitKey: "SETTLEMENT_ADJUST", unitName: "往来抹零与坏账核销", totalAmount: formatMinorMoney(settlementAdjustmentTotal),
        groupSummary: { staffPayroll: "0.00", rentUtility: "0.00", otherExpense: "0.00" },
        items: sliced.map(r => ({
          documentId: String(r.document_id), number: String(r.number), docKind: String(r.doc_kind) as ProfitReportDrillItem["docKind"],
          businessDate: isoDate(r.business_date), categoryCode: String(r.doc_kind), categoryName: String(r.category_name),
          statGroup: "INCOME_OTHER" as FinanceStatGroup, amount: formatMinorMoney(toMinor(r.amount)), purpose: r.purpose ? String(r.purpose) : null,
        })), truncated,
      };
    } else {
      const isHall = q.drillUnitKey.startsWith("HALL:"), isWarehouse = q.drillUnitKey === "WAREHOUSE", drillHallId = isHall ? q.drillUnitKey.slice(5) : null;
      const scopeCond = isHall ? "d.scope_kind = 'HALL' AND d.hall_id = $3::uuid" : isWarehouse ? "d.scope_kind = 'WAREHOUSE'" : "d.scope_kind IN ('HQ', 'WAREHOUSE')";
      const drillParams = isHall ? [q.dateFrom, q.dateTo, drillHallId] : [q.dateFrom, q.dateTo];
      const groupAggRes = await query(`SELECT
          COALESCE(SUM(l.amount) FILTER (WHERE c.stat_group = 'STAFF_PAYROLL'), 0)::text AS staff_payroll,
          COALESCE(SUM(l.amount) FILTER (WHERE c.stat_group IN ('MALL_RENT_COMM', 'MALL_UTILITY_MISC')), 0)::text AS rent_utility,
          COALESCE(SUM(l.amount) FILTER (WHERE c.stat_group NOT IN ('STAFF_PAYROLL', 'MALL_RENT_COMM', 'MALL_UTILITY_MISC')), 0)::text AS other_expense,
          COALESCE(SUM(l.amount), 0)::text AS total_amount
        FROM naijue_erp.finance_document_line l JOIN naijue_erp.finance_document d ON d.id = l.document_id JOIN naijue_erp.finance_category c ON c.id = l.category_id
        WHERE d.status = 'APPROVED' AND d.doc_kind = 'EXPENSE' AND d.exclude_from_profit = false AND c.include_in_profit = true AND ${scopeCond}
          AND ($1::date IS NULL OR d.business_date >= $1::date) AND ($2::date IS NULL OR d.business_date <= $2::date)`, drillParams);
      const aggRow = groupAggRes.rows[0];
      const dRes = await query(`SELECT d.id AS document_id, d.number, d.doc_kind, d.business_date, c.code AS category_code, c.name AS category_name, c.stat_group, l.amount::text, COALESCE(l.purpose, d.note) AS purpose
        FROM naijue_erp.finance_document_line l JOIN naijue_erp.finance_document d ON d.id = l.document_id JOIN naijue_erp.finance_category c ON c.id = l.category_id
        WHERE d.status = 'APPROVED' AND d.doc_kind = 'EXPENSE' AND d.exclude_from_profit = false AND c.include_in_profit = true AND ${scopeCond}
          AND ($1::date IS NULL OR d.business_date >= $1::date) AND ($2::date IS NULL OR d.business_date <= $2::date)
        ORDER BY d.business_date DESC, d.number DESC, l.line_no ASC LIMIT 501`, drillParams);
      const truncated = dRes.rows.length > 500, sliced = truncated ? dRes.rows.slice(0, 500) : dRes.rows;
      const items: ProfitReportDrillItem[] = sliced.map(r => mapDrillItem(r, "EXPENSE"));
      const normalizedKey = isHall ? q.drillUnitKey : isWarehouse ? "WAREHOUSE" : "HQ", unitInfo = unitMap.get(normalizedKey);
      drilldown = {
        unitKey: normalizedKey, unitName: unitInfo?.unitName ?? (isHall ? "营业厅" : isWarehouse ? "总仓公共" : "总部公共"),
        totalAmount: formatMinorMoney(toMinor(aggRow?.total_amount ?? 0)),
        groupSummary: {
          staffPayroll: formatMinorMoney(toMinor(aggRow?.staff_payroll ?? 0)),
          rentUtility: formatMinorMoney(toMinor(aggRow?.rent_utility ?? 0)),
          otherExpense: formatMinorMoney(toMinor(aggRow?.other_expense ?? 0)),
        },
        items, truncated,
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
}
