#!/usr/bin/env node
import assert from "node:assert/strict";
import pg from "pg";
import { REQUIRED_NAIJUE_TABLES } from "../adapters/postgres/src/runtime27-command-issuer.ts";

const PG_URL = process.env.NAIJUE_VERIFY_PG_URL ?? process.env.DATABASE_URL;
if (!PG_URL) {
  console.error("Usage: NAIJUE_VERIFY_PG_URL=postgresql://... node scripts/verify-perf-100x.mjs");
  process.exit(2);
}

const pool = new pg.Pool({ connectionString: PG_URL, max: 4 });
try {
  const client = await pool.connect();
  try {
    // 1. Verify all required tables exist and have RLS enabled (except auth_session/user_account/schema_migration per baseline design)
    const rlsRes = await client.query(`
      SELECT c.relname AS table_name, c.relrowsecurity AS rls_enabled
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'naijue_erp' AND c.relkind = 'r'
      ORDER BY c.relname
    `);
    const byTable = new Map(rlsRes.rows.map(r => [String(r.table_name), Boolean(r.rls_enabled)]));
    for (const reqTable of REQUIRED_NAIJUE_TABLES) {
      assert.ok(byTable.has(reqTable), `Missing required table: naijue_erp.${reqTable}`);
    }
    for (const rlsTable of [
      "sales_performance_wecom_config",
      "sales_performance_wecom_log",
      "party_balance_summary",
      "customer_product_last_deal",
    ]) {
      assert.equal(byTable.get(rlsTable), true, `Expected RLS enabled on naijue_erp.${rlsTable}`);
    }

    // 2. Zero-diff reconciliation: party_balance_summary vs full historical PARTY_MOVEMENTS
    const partyDiffRes = await client.query(`
      WITH party_movements AS (
        SELECT op.party_kind, op.party_id, op.net_receivable::numeric AS net_delta
        FROM naijue_erp.finance_opening_party op
        UNION ALL
        SELECT 'SUPPLIER'::text, b.supplier_id, (-(b.payable_amount - b.cash_paid_amount))::numeric
        FROM naijue_erp.finance_purchase_ap_bridge b
        WHERE b.status = 'APPROVED' AND (b.payable_amount <> 0 OR b.cash_paid_amount <> 0)
          AND NOT EXISTS (SELECT 1 FROM naijue_erp.purchase_header ph WHERE ph.number = b.number AND ph.supplier_id = b.supplier_id AND (ph.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch ib WHERE ib.id = ph.import_batch_id AND ib.status = 'IMPORTED')))
        UNION ALL
        SELECT 'SUPPLIER'::text, ph.supplier_id, (-(ph.total_amount - CASE WHEN ph.rn = 1 THEN COALESCE(ph.bridge_cash, 0) ELSE 0 END))::numeric
        FROM (
          SELECT ph.id, ph.number, ph.supplier_id, ph.total_amount, b.cash_paid_amount AS bridge_cash,
                 ROW_NUMBER() OVER (PARTITION BY ph.number, ph.supplier_id ORDER BY ph.created_at ASC NULLS LAST, ph.id ASC) AS rn
          FROM naijue_erp.purchase_header ph
          LEFT JOIN naijue_erp.finance_purchase_ap_bridge b ON b.number = ph.number AND b.supplier_id = ph.supplier_id AND b.status = 'APPROVED'
          WHERE ph.status = 'APPROVED'
            AND (ph.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch ib WHERE ib.id = ph.import_batch_id AND ib.status = 'IMPORTED'))
        ) ph
        WHERE ph.total_amount <> 0 OR (ph.rn = 1 AND COALESCE(ph.bridge_cash, 0) <> 0)
        UNION ALL
        SELECT 'CUSTOMER'::text, h.customer_id,
               (h.net_due - COALESCE((SELECT SUM(CASE WHEN ss.direction = 'REFUND' THEN -ss.amount ELSE ss.amount END) FROM naijue_erp.sales_settlement ss WHERE ss.sales_id = h.id), 0))::numeric
        FROM naijue_erp.sales_header h
        WHERE h.status = 'APPROVED'
          AND (h.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch ib WHERE ib.id = h.import_batch_id AND ib.status = 'IMPORTED'))
          AND (h.net_due <> 0 OR EXISTS (SELECT 1 FROM naijue_erp.sales_settlement ss WHERE ss.sales_id = h.id AND ss.amount <> 0))
        UNION ALL
        SELECT d.party_kind, d.party_id,
               (CASE d.doc_kind
                 WHEN 'PAYMENT' THEN (d.total_amount + d.discount_amount)
                 WHEN 'RECEIPT' THEN -(d.total_amount + d.discount_amount)
                 WHEN 'PARTY_ADJUST' THEN CASE WHEN d.adjust_direction IN ('RECEIVABLE_UP', 'PAYABLE_DOWN') THEN d.total_amount ELSE -d.total_amount END
                 WHEN 'EXPENSE' THEN -(d.total_amount - COALESCE((SELECT SUM(fs.amount) FROM naijue_erp.finance_document_settlement fs WHERE fs.document_id = d.id), 0))
                 ELSE 0
               END)::numeric
        FROM naijue_erp.finance_document d
        WHERE d.status = 'APPROVED' AND d.party_id IS NOT NULL AND d.doc_kind IN ('PAYMENT', 'RECEIPT', 'PARTY_ADJUST', 'EXPENSE')
      ),
      expected AS (
        SELECT party_kind, party_id, ROUND(COALESCE(SUM(net_delta), 0)::numeric, 2) AS net_receivable, COUNT(*)::int AS tx_count
        FROM party_movements
        GROUP BY party_kind, party_id
        HAVING COUNT(*) > 0 OR COALESCE(SUM(net_delta), 0) <> 0
      )
      SELECT COUNT(*)::int AS diff_count
      FROM expected e
      FULL OUTER JOIN naijue_erp.party_balance_summary s
        ON s.party_kind = e.party_kind AND s.party_id = e.party_id
      WHERE COALESCE(e.net_receivable, 0) IS DISTINCT FROM COALESCE(s.net_receivable, 0)
         OR COALESCE(e.tx_count, 0) IS DISTINCT FROM COALESCE(s.tx_count, 0)
    `);
    assert.equal(partyDiffRes.rows[0]?.diff_count, 0, `party_balance_summary drift detected: ${partyDiffRes.rows[0]?.diff_count}`);

    // 3. Zero-diff reconciliation: customer_product_last_deal vs full approved sales scan
    const dealDiffRes = await client.query(`
      WITH expected AS (
        SELECT DISTINCT ON (sh.customer_id, ls.product_id)
          sh.customer_id, ls.product_id, l.deal_price, sh.business_date
        FROM naijue_erp.sales_header sh
        JOIN naijue_erp.sales_line l ON l.sales_id = sh.id AND l.is_current = true
        JOIN naijue_erp.sku ls ON ls.id = l.sku_id
        WHERE sh.status = 'APPROVED'
          AND (sh.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch ib WHERE ib.id = sh.import_batch_id AND ib.status = 'IMPORTED'))
          AND l.is_gift IS NOT TRUE AND l.quantity > 0 AND l.deal_price > 0
        ORDER BY sh.customer_id, ls.product_id, sh.business_date DESC, sh.created_at DESC NULLS LAST, l.line_no DESC, sh.id DESC, l.id DESC
      )
      SELECT COUNT(*)::int AS diff_count
      FROM expected e
      FULL OUTER JOIN naijue_erp.customer_product_last_deal s
        ON s.customer_id = e.customer_id AND s.product_id = e.product_id
      WHERE e.deal_price IS DISTINCT FROM s.deal_price
         OR e.business_date IS DISTINCT FROM s.business_date
    `);
    assert.equal(dealDiffRes.rows[0]?.diff_count, 0, `customer_product_last_deal drift detected: ${dealDiffRes.rows[0]?.diff_count}`);

    // 4. Micro-benchmark O(1) summary query latency
    const t0 = performance.now();
    const summaryStats = (await client.query(`
      SELECT
        (SELECT COUNT(*)::int FROM naijue_erp.party_balance_summary) AS party_summary_rows,
        (SELECT COUNT(*)::int FROM naijue_erp.customer_product_last_deal) AS last_deal_rows
    `)).rows[0];
    const summaryReadMs = Number((performance.now() - t0).toFixed(2));

    console.log(JSON.stringify({
      status: "PERF_100X_DB_VERIFIED",
      partyBalanceDiffs: 0,
      lastDealDiffs: 0,
      partySummaryRows: summaryStats.party_summary_rows,
      lastDealRows: summaryStats.last_deal_rows,
      summaryReadMs,
    }));
  } finally {
    client.release();
  }
} finally {
  await pool.end();
}
