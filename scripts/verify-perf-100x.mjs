#!/usr/bin/env node
import assert from "node:assert/strict";
import pg from "pg";
import { REQUIRED_NAIJUE_TABLES } from "../adapters/postgres/src/db-runtime-session.ts";

const PG_URL = process.env.NAIJUE_VERIFY_PG_URL ?? process.env.DATABASE_URL;
if (!PG_URL) {
  console.error("Usage: NAIJUE_VERIFY_PG_URL=postgresql://... node scripts/verify-perf-100x.mjs");
  process.exit(2);
}

const pool = new pg.Pool({ connectionString: PG_URL, max: 4 });
try {
  const client = await pool.connect();
  try {
    // 1. Verify all required tables exist and have RLS enabled
    const rlsRes = await client.query(`SELECT c.relname AS table_name, c.relrowsecurity AS rls_enabled
      FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'naijue_erp' AND c.relkind = 'r' ORDER BY c.relname`);
    const byTable = new Map(rlsRes.rows.map(r => [String(r.table_name), Boolean(r.rls_enabled)]));
    for (const reqTable of REQUIRED_NAIJUE_TABLES) assert.ok(byTable.has(reqTable), `Missing required table: naijue_erp.${reqTable}`);
    for (const rlsTable of [
      "product_audit_meter", "sku_latest_approved_purchase", "product_color_photo_slot_summary",
      "sales_performance_wecom_config", "sales_performance_wecom_log", "party_balance_summary", "customer_product_last_deal",
      "warehouse_zero_admission", "sku_zero_admission", "product_hall_arrival_summary", "hall_sku_daily_sales_summary",
      "finance_party_daily_summary", "finance_fund_daily_summary", "merchandise_state_touch",
      "system_domain_touch", "hall_daily_performance_summary", "hall_daily_unpriced_sales_summary",
    ]) {
      assert.equal(byTable.get(rlsTable), true, `Expected RLS enabled on naijue_erp.${rlsTable}`);
    }

    const permissions = await client.query(`SELECT c.relname
      FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      JOIN pg_policy p ON p.polrelid=c.oid AND p.polname='standard_published_runtime'
      WHERE n.nspname='naijue_erp' AND c.relname=ANY($1::text[])
        AND pg_get_userbyid(c.relowner)='erp35_owner_20261110_r3'
        AND $2::regrole::oid=ANY(p.polroles) AND p.polcmd='r'
        AND has_table_privilege($2::name,c.oid,'SELECT')
        AND NOT has_table_privilege($2::name,c.oid,'INSERT,UPDATE,DELETE,TRUNCATE')`,
    [["product_audit_meter", "sku_latest_approved_purchase", "product_color_photo_slot_summary"], "erp_unified27_runtime_2393dbc6db9581c2"]);
    assert.equal(permissions.rowCount, 3, "Read model owner, runtime policy or grants mismatch");

    async function reconcile(table, source) {
      const result = await client.query(`WITH expected AS (${source}), actual AS (SELECT * FROM naijue_erp.${table})
        SELECT count(*)::int AS diffs FROM ((TABLE expected EXCEPT ALL TABLE actual)
          UNION ALL (TABLE actual EXCEPT ALL TABLE expected)) delta`);
      assert.equal(result.rows[0].diffs, 0, table + " reconciliation");
    }
    await reconcile("product_audit_meter", `SELECT object_id,count(*)::int,sum(octet_length('[' || coalesce(before_values::text, 'null') || ',' || coalesce(after_values::text, 'null') || ']')) FROM naijue_erp.audit_change WHERE object_type='PRODUCT' GROUP BY object_id`);
    await reconcile("sku_latest_approved_purchase", `SELECT l.sku_id,max(h.business_date)
FROM naijue_erp.purchase_line l JOIN naijue_erp.purchase_header h ON h.id=l.purchase_id
WHERE l.is_current AND h.status='APPROVED' AND h.business_type='PURCHASE'
  AND (h.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch b WHERE b.id=h.import_batch_id AND b.status='IMPORTED')) GROUP BY l.sku_id`);
    await reconcile("product_color_photo_slot_summary", `SELECT product_id,color_id,bool_or(slot='FRONT'),bool_or(slot='BACK'),bool_or(slot='HANG_TAG'),
       count(*) FILTER (WHERE slot='DETAIL')::int,count(*)::int
FROM naijue_erp.product_color_photo GROUP BY product_id,color_id`);
    // 2. Zero-diff reconciliation: party_balance_summary & finance_party_daily_summary vs full historical PARTY_MOVEMENTS
    const partyDiffRes = await client.query(`
      WITH party_movements AS (
        SELECT op.party_kind, op.party_id, op.opening_date AS business_date, true AS is_opening, op.net_receivable::numeric(18,2) AS net_delta
        FROM naijue_erp.finance_opening_party op
        UNION ALL
        SELECT 'SUPPLIER'::text, b.supplier_id, b.business_date, false, (-(b.payable_amount - b.cash_paid_amount))::numeric(18,2)
        FROM naijue_erp.finance_purchase_ap_bridge b
        WHERE b.status = 'APPROVED' AND (b.payable_amount <> 0 OR b.cash_paid_amount <> 0)
          AND NOT EXISTS (SELECT 1 FROM naijue_erp.purchase_header ph WHERE ph.number = b.number AND ph.supplier_id = b.supplier_id AND (ph.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch ib WHERE ib.id = ph.import_batch_id AND ib.status = 'IMPORTED')))
        UNION ALL
        SELECT 'SUPPLIER'::text, ph.supplier_id, ph.business_date, false, (-(ph.total_amount - CASE WHEN ph.rn = 1 THEN COALESCE(ph.bridge_cash, 0) ELSE 0 END))::numeric(18,2)
        FROM (
          SELECT ph.id, ph.number, ph.supplier_id, ph.business_date, ph.total_amount, b.cash_paid_amount AS bridge_cash,
                 ROW_NUMBER() OVER (PARTITION BY ph.number, ph.supplier_id ORDER BY ph.created_at ASC NULLS LAST, ph.id ASC) AS rn
          FROM naijue_erp.purchase_header ph
          LEFT JOIN naijue_erp.finance_purchase_ap_bridge b ON b.number = ph.number AND b.supplier_id = ph.supplier_id AND b.status = 'APPROVED'
          WHERE ph.status = 'APPROVED'
            AND (ph.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch ib WHERE ib.id = ph.import_batch_id AND ib.status = 'IMPORTED'))
        ) ph
        WHERE ph.total_amount <> 0 OR (ph.rn = 1 AND COALESCE(ph.bridge_cash, 0) <> 0)
        UNION ALL
        SELECT 'CUSTOMER'::text, h.customer_id, h.business_date, false,
               (h.net_due - COALESCE((SELECT SUM(CASE WHEN ss.direction = 'REFUND' THEN -ss.amount ELSE ss.amount END) FROM naijue_erp.sales_settlement ss WHERE ss.sales_id = h.id), 0))::numeric(18,2)
        FROM naijue_erp.sales_header h
        WHERE h.status = 'APPROVED'
          AND (h.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch ib WHERE ib.id = h.import_batch_id AND ib.status = 'IMPORTED'))
          AND (h.net_due <> 0 OR EXISTS (SELECT 1 FROM naijue_erp.sales_settlement ss WHERE ss.sales_id = h.id AND ss.amount <> 0))
        UNION ALL
        SELECT d.party_kind, d.party_id, d.business_date, false,
               (CASE d.doc_kind
                 WHEN 'PAYMENT' THEN (d.total_amount + d.discount_amount)
                 WHEN 'RECEIPT' THEN -(d.total_amount + d.discount_amount)
                 WHEN 'PARTY_ADJUST' THEN CASE WHEN d.adjust_direction IN ('RECEIVABLE_UP', 'PAYABLE_DOWN') THEN d.total_amount ELSE -d.total_amount END
                 WHEN 'EXPENSE' THEN -(d.total_amount - COALESCE((SELECT SUM(fs.amount) FROM naijue_erp.finance_document_settlement fs WHERE fs.document_id = d.id), 0))
                 ELSE 0
               END)::numeric(18,2)
        FROM naijue_erp.finance_document d
        WHERE d.status = 'APPROVED' AND d.party_id IS NOT NULL AND d.doc_kind IN ('PAYMENT', 'RECEIPT', 'PARTY_ADJUST', 'EXPENSE')
      ),
      expected_total AS (
        SELECT party_kind, party_id, ROUND(COALESCE(SUM(net_delta), 0)::numeric, 2) AS net_receivable, COUNT(*)::int AS tx_count
        FROM party_movements GROUP BY party_kind, party_id HAVING COUNT(*) > 0 OR COALESCE(SUM(net_delta), 0) <> 0
      ),
      expected_daily AS (
        SELECT party_kind, party_id, business_date, is_opening, COALESCE(SUM(net_delta), 0)::numeric(18,2) AS net_delta, COUNT(*)::int AS tx_count
        FROM party_movements GROUP BY party_kind, party_id, business_date, is_opening
      )
      SELECT
        (SELECT COUNT(*)::int FROM expected_total e FULL OUTER JOIN naijue_erp.party_balance_summary s ON s.party_kind = e.party_kind AND s.party_id = e.party_id
         WHERE COALESCE(e.net_receivable, 0) IS DISTINCT FROM COALESCE(s.net_receivable, 0) OR COALESCE(e.tx_count, 0) IS DISTINCT FROM COALESCE(s.tx_count, 0)) AS party_total_diffs,
        (SELECT COUNT(*)::int FROM expected_daily e FULL OUTER JOIN naijue_erp.finance_party_daily_summary s
         ON s.party_kind = e.party_kind AND s.party_id = e.party_id AND s.business_date = e.business_date AND s.is_opening = e.is_opening
         WHERE COALESCE(e.net_delta, 0) IS DISTINCT FROM COALESCE(s.net_delta, 0) OR COALESCE(e.tx_count, 0) IS DISTINCT FROM COALESCE(s.tx_count, 0)) AS party_daily_diffs
    `);
    assert.equal(partyDiffRes.rows[0]?.party_total_diffs, 0, `party_balance_summary drift: ${partyDiffRes.rows[0]?.party_total_diffs}`);
    assert.equal(partyDiffRes.rows[0]?.party_daily_diffs, 0, `finance_party_daily_summary drift: ${partyDiffRes.rows[0]?.party_daily_diffs}`);

    // 3. Zero-diff reconciliation: finance_fund_daily_summary vs full historical FUND_MOVEMENTS
    const fundDiffRes = await client.query(`
      WITH m AS (
        SELECT f.payment_account_id AS account_id, f.opening_date AS business_date, true AS is_opening, f.amount::numeric(18,2) AS delta FROM naijue_erp.finance_opening_fund f
        UNION ALL
        SELECT ss.payment_account_id, h.business_date, false, CASE WHEN ss.direction = 'REFUND' THEN -ss.amount ELSE ss.amount END::numeric(18,2)
        FROM naijue_erp.sales_settlement ss JOIN naijue_erp.sales_header h ON h.id = ss.sales_id
        WHERE h.status = 'APPROVED' AND ss.amount > 0 AND (h.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch ib WHERE ib.id = h.import_batch_id AND ib.status = 'IMPORTED'))
        UNION ALL
        SELECT b.payment_account_id, b.business_date, false, (-b.cash_paid_amount)::numeric(18,2) FROM naijue_erp.finance_purchase_ap_bridge b
        WHERE b.status = 'APPROVED' AND b.payment_account_id IS NOT NULL AND b.cash_paid_amount <> 0
          AND (NOT EXISTS (SELECT 1 FROM naijue_erp.purchase_header ph WHERE ph.number = b.number AND ph.supplier_id = b.supplier_id AND (ph.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch ib WHERE ib.id = ph.import_batch_id AND ib.status = 'IMPORTED')))
            OR EXISTS (SELECT 1 FROM naijue_erp.purchase_header ph WHERE ph.number = b.number AND ph.supplier_id = b.supplier_id AND ph.status = 'APPROVED' AND (ph.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch ib WHERE ib.id = ph.import_batch_id AND ib.status = 'IMPORTED'))))
        UNION ALL
        SELECT fs.payment_account_id, d.business_date, false, CASE WHEN d.doc_kind IN ('RECEIPT', 'OTHER_INCOME') THEN fs.amount ELSE -fs.amount END::numeric(18,2)
        FROM naijue_erp.finance_document_settlement fs JOIN naijue_erp.finance_document d ON d.id = fs.document_id
        WHERE d.status = 'APPROVED' AND d.doc_kind IN ('PAYMENT', 'RECEIPT', 'EXPENSE', 'OTHER_INCOME')
        UNION ALL
        SELECT d.from_account_id, d.business_date, false, (-d.total_amount)::numeric(18,2) FROM naijue_erp.finance_document d WHERE d.status = 'APPROVED' AND d.doc_kind = 'ACCOUNT_TRANSFER'
        UNION ALL
        SELECT d.to_account_id, d.business_date, false, d.total_amount::numeric(18,2) FROM naijue_erp.finance_document d WHERE d.status = 'APPROVED' AND d.doc_kind = 'ACCOUNT_TRANSFER'
      ),
      expected AS (
        SELECT account_id, business_date, is_opening, COALESCE(SUM(GREATEST(delta, 0)), 0) AS inflow, COALESCE(SUM(GREATEST(-delta, 0)), 0) AS outflow, COALESCE(SUM(delta), 0) AS net_delta, COUNT(*)::int AS tx_count
        FROM m GROUP BY account_id, business_date, is_opening
      )
      SELECT COUNT(*)::int AS diff_count FROM expected e FULL OUTER JOIN naijue_erp.finance_fund_daily_summary s
        ON s.account_id = e.account_id AND s.business_date = e.business_date AND s.is_opening = e.is_opening
      WHERE COALESCE(e.inflow, 0) IS DISTINCT FROM COALESCE(s.inflow, 0) OR COALESCE(e.outflow, 0) IS DISTINCT FROM COALESCE(s.outflow, 0)
         OR COALESCE(e.net_delta, 0) IS DISTINCT FROM COALESCE(s.net_delta, 0) OR COALESCE(e.tx_count, 0) IS DISTINCT FROM COALESCE(s.tx_count, 0)
    `);
    assert.equal(fundDiffRes.rows[0]?.diff_count, 0, `finance_fund_daily_summary drift: ${fundDiffRes.rows[0]?.diff_count}`);

    // 4. Zero-diff reconciliation: customer_product_last_deal, zero-admission sidecars & merchandise arrival/daily sales
    const dealAndMerchRes = await client.query(`
      WITH expected_deals AS (
        SELECT DISTINCT ON (sh.customer_id, ls.product_id) sh.customer_id, ls.product_id, l.deal_price, sh.business_date
        FROM naijue_erp.sales_header sh JOIN naijue_erp.sales_line l ON l.sales_id = sh.id AND l.is_current = true JOIN naijue_erp.sku ls ON ls.id = l.sku_id
        WHERE sh.status = 'APPROVED' AND (sh.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch ib WHERE ib.id = sh.import_batch_id AND ib.status = 'IMPORTED'))
          AND l.is_gift IS NOT TRUE AND l.quantity > 0 AND l.deal_price > 0
        ORDER BY sh.customer_id, ls.product_id, sh.business_date DESC, sh.created_at DESC NULLS LAST, l.line_no DESC, sh.id DESC, l.id DESC
      ),
      expected_arrivals AS (
        SELECT product_id, hall_id, MIN(business_date) AS first_date, MAX(business_date) AS last_date, BOOL_OR(is_sale) AS ever_sold FROM (
          SELECT s.product_id, tw.hall_id, th.business_date, false AS is_sale
          FROM naijue_erp.transfer_header th JOIN naijue_erp.transfer_line tl ON tl.transfer_id = th.id AND tl.is_current AND tl.quantity > 0
          JOIN naijue_erp.sku s ON s.id = tl.sku_id JOIN naijue_erp.warehouse tw ON tw.id = th.to_warehouse_id AND tw.name NOT LIKE '%特卖%' JOIN naijue_erp.warehouse fw ON fw.id = th.from_warehouse_id AND fw.hall_id <> tw.hall_id
          WHERE th.status = 'APPROVED' AND (th.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch ib WHERE ib.id = th.import_batch_id AND ib.status = 'IMPORTED'))
          UNION ALL
          SELECT s.product_id, w.hall_id, ph.business_date, false
          FROM naijue_erp.purchase_header ph JOIN naijue_erp.purchase_line pl ON pl.purchase_id = ph.id AND pl.is_current AND pl.quantity > 0
          JOIN naijue_erp.sku s ON s.id = pl.sku_id JOIN naijue_erp.warehouse w ON w.id = ph.warehouse_id AND w.name NOT LIKE '%特卖%'
          WHERE ph.status = 'APPROVED' AND (ph.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch ib WHERE ib.id = ph.import_batch_id AND ib.status = 'IMPORTED'))
          UNION ALL
          SELECT s.product_id, sh.hall_id, NULL::date, true
          FROM naijue_erp.sales_header sh JOIN naijue_erp.sales_line sl ON sl.sales_id = sh.id AND sl.is_current
          JOIN naijue_erp.sku s ON s.id = sl.sku_id JOIN naijue_erp.warehouse w ON w.id = sh.warehouse_id AND w.name NOT LIKE '%特卖%'
          WHERE sh.status = 'APPROVED' AND sh.hall_id IS NOT NULL AND (sh.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch ib WHERE ib.id = sh.import_batch_id AND ib.status = 'IMPORTED'))
        ) ev GROUP BY product_id, hall_id
      )
      SELECT
        (SELECT COUNT(*)::int FROM expected_deals e FULL OUTER JOIN naijue_erp.customer_product_last_deal s ON s.customer_id = e.customer_id AND s.product_id = e.product_id
         WHERE e.deal_price IS DISTINCT FROM s.deal_price OR e.business_date IS DISTINCT FROM s.business_date) AS deal_diffs,
        (SELECT COUNT(*)::int FROM expected_arrivals e FULL OUTER JOIN naijue_erp.product_hall_arrival_summary s ON s.product_id = e.product_id AND s.hall_id = e.hall_id
         WHERE e.first_date IS DISTINCT FROM s.first_date OR e.last_date IS DISTINCT FROM s.last_date OR e.ever_sold IS DISTINCT FROM s.ever_sold) AS arrival_diffs,
        (SELECT CASE WHEN naijue_erp.standard_business_ready() THEN ABS((SELECT COUNT(*)::int FROM naijue_erp.warehouse) - (SELECT COUNT(*)::int FROM naijue_erp.warehouse_zero_admission)) ELSE 0 END) AS wh_adm_diffs,
        (SELECT CASE WHEN naijue_erp.standard_business_ready() THEN ABS((SELECT COUNT(*)::int FROM naijue_erp.sku) - (SELECT COUNT(*)::int FROM naijue_erp.sku_zero_admission)) ELSE 0 END) AS sku_adm_diffs
    `);
    assert.equal(dealAndMerchRes.rows[0]?.deal_diffs, 0, `customer_product_last_deal drift: ${dealAndMerchRes.rows[0]?.deal_diffs}`);
    assert.equal(dealAndMerchRes.rows[0]?.arrival_diffs, 0, `product_hall_arrival_summary drift: ${dealAndMerchRes.rows[0]?.arrival_diffs}`);
    assert.equal(dealAndMerchRes.rows[0]?.wh_adm_diffs, 0, `warehouse_zero_admission count drift: ${dealAndMerchRes.rows[0]?.wh_adm_diffs}`);
    assert.equal(dealAndMerchRes.rows[0]?.sku_adm_diffs, 0, `sku_zero_admission count drift: ${dealAndMerchRes.rows[0]?.sku_adm_diffs}`);

    // 4b. Zero-diff reconciliation: hall_daily_performance_summary & hall_daily_unpriced_sales_summary vs raw sales & profit cost
    const perfV3Res = await client.query(`
      WITH raw_cost AS (
        SELECT COALESCE(h.hall_id::text, 'UNASSIGNED') AS hk,
          COUNT(h.id)::int AS line_or_hdr,
          ROUND(COALESCE(SUM((CASE WHEN snap.sales_line_id IS NOT NULL THEN snap.unit_cost ELSE COALESCE(NULLIF(pcs.avg_purchase_cost, 0), NULLIF(pcs.latest_purchase_cost, 0), NULLIF(pcs.reference_cost, 0), NULLIF(p.purchase_price, 0), 0) END) * sl.quantity), 0), 2) AS ref_cost,
          COUNT(sl.id)::int AS total_lines,
          COUNT(sl.id) FILTER (WHERE (CASE WHEN snap.sales_line_id IS NOT NULL THEN snap.unit_cost ELSE COALESCE(NULLIF(pcs.avg_purchase_cost, 0), NULLIF(pcs.latest_purchase_cost, 0), NULLIF(pcs.reference_cost, 0), NULLIF(p.purchase_price, 0), 0) END) > 0)::int AS priced_lines
        FROM naijue_erp.sales_line sl
        JOIN naijue_erp.sales_header h ON h.id = sl.sales_id
        LEFT JOIN naijue_erp.sales_line_cost_snapshot snap ON snap.sales_line_id = sl.id
        LEFT JOIN naijue_erp.sku sk ON sk.id = sl.sku_id
        LEFT JOIN naijue_erp.product p ON p.id = sk.product_id
        LEFT JOIN naijue_erp.product_cost_state pcs ON pcs.product_id = p.id
        WHERE h.status = 'APPROVED' AND sl.is_current = true
          AND (h.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch ib WHERE ib.id = h.import_batch_id AND ib.status = 'IMPORTED'))
        GROUP BY 1
      ),
      sum_cost AS (
        SELECT COALESCE(s.hk, u.hk) AS hk,
          ROUND(COALESCE(s.snap_cost, 0) + COALESCE(u.fb_cost, 0), 2) AS ref_cost,
          COALESCE(s.total_lines, 0)::int AS total_lines,
          (COALESCE(s.snap_priced, 0) + COALESCE(u.fb_priced, 0))::int AS priced_lines
        FROM (
          SELECT hall_key AS hk, SUM(snapshot_cost) AS snap_cost, SUM(total_lines)::int AS total_lines, SUM(snap_priced_lines)::int AS snap_priced
          FROM naijue_erp.hall_daily_performance_summary GROUP BY 1
        ) s
        FULL OUTER JOIN (
          SELECT u.hall_key AS hk,
            SUM(u.qty_sum * COALESCE(NULLIF(pcs.avg_purchase_cost, 0), NULLIF(pcs.latest_purchase_cost, 0), NULLIF(pcs.reference_cost, 0), NULLIF(p.purchase_price, 0), 0)) AS fb_cost,
            COALESCE(SUM(u.line_count) FILTER (WHERE COALESCE(NULLIF(pcs.avg_purchase_cost, 0), NULLIF(pcs.latest_purchase_cost, 0), NULLIF(pcs.reference_cost, 0), NULLIF(p.purchase_price, 0), 0) > 0), 0)::int AS fb_priced
          FROM naijue_erp.hall_daily_unpriced_sales_summary u
          JOIN naijue_erp.product p ON p.id = u.product_id
          LEFT JOIN naijue_erp.product_cost_state pcs ON pcs.product_id = p.id
          GROUP BY 1
        ) u ON u.hk = s.hk
        WHERE COALESCE(s.total_lines, 0) > 0 OR COALESCE(u.fb_priced, 0) > 0
      )
      SELECT COUNT(*)::int AS cost_diffs
      FROM raw_cost r FULL OUTER JOIN sum_cost s ON s.hk = r.hk
      WHERE COALESCE(r.ref_cost, 0) IS DISTINCT FROM COALESCE(s.ref_cost, 0)
         OR COALESCE(r.total_lines, 0) IS DISTINCT FROM COALESCE(s.total_lines, 0)
         OR COALESCE(r.priced_lines, 0) IS DISTINCT FROM COALESCE(s.priced_lines, 0)
    `);
    assert.equal(perfV3Res.rows[0]?.cost_diffs, 0, `hall_daily_performance_summary cost drift: ${perfV3Res.rows[0]?.cost_diffs}`);

    // 5. Micro-benchmark O(1) summary query latency
    const t0 = performance.now();
    const summaryStats = (await client.query(`SELECT
      (SELECT COUNT(*)::int FROM naijue_erp.party_balance_summary) AS party_summary_rows,
      (SELECT COUNT(*)::int FROM naijue_erp.finance_party_daily_summary) AS party_daily_rows,
      (SELECT COUNT(*)::int FROM naijue_erp.finance_fund_daily_summary) AS fund_daily_rows,
      (SELECT COUNT(*)::int FROM naijue_erp.customer_product_last_deal) AS last_deal_rows,
      (SELECT COUNT(*)::int FROM naijue_erp.product_hall_arrival_summary) AS arrival_rows,
      (SELECT COUNT(*)::int FROM naijue_erp.hall_sku_daily_sales_summary) AS hall_sku_daily_sales_rows,
      (SELECT COUNT(*)::int FROM naijue_erp.hall_daily_performance_summary) AS hall_daily_perf_rows,
      (SELECT COUNT(*)::int FROM naijue_erp.system_domain_touch) AS domain_touch_rows`)).rows[0];
    const summaryReadMs = Number((performance.now() - t0).toFixed(2));
    console.log(JSON.stringify({ status: "PERF_100X_DB_VERIFIED", diffs: 0, ...summaryStats, summaryReadMs }));
  } finally {
    client.release();
  }
} finally {
  await pool.end();
}
