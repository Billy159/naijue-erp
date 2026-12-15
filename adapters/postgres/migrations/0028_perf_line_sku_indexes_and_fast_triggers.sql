-- Idempotent migration:
-- 1. Missing SKU-leading partial covering B-tree indexes on transfer_line, sales_line, purchase_line,
--    and approved purchase_header date index for O(1) trigger recomputation & mobile-photo queue joins.
-- 2. Split v_all vs single-key fast paths in recompute_product_hall_arrival, recompute_finance_party_daily_summary,
--    and recompute_finance_fund_day_summary + set-based recompute_product_hall_arrival_batch in trg_perf_v2_flush().

BEGIN ISOLATION LEVEL READ COMMITTED;

CREATE INDEX IF NOT EXISTS idx_transfer_line_current_sku_transfer
  ON naijue_erp.transfer_line (sku_id, transfer_id)
  INCLUDE (quantity)
  WHERE is_current = true;

CREATE INDEX IF NOT EXISTS idx_sales_line_current_sku_sales
  ON naijue_erp.sales_line (sku_id, sales_id)
  INCLUDE (deal_price, quantity, is_gift, line_no, id)
  WHERE is_current = true;

CREATE INDEX IF NOT EXISTS idx_purchase_line_current_sku_purchase
  ON naijue_erp.purchase_line (sku_id, purchase_id)
  INCLUDE (quantity)
  WHERE is_current = true;

CREATE INDEX IF NOT EXISTS idx_purchase_header_approved_purchase_date
  ON naijue_erp.purchase_header (id, business_date DESC)
  WHERE status = 'APPROVED' AND business_type = 'PURCHASE';

CREATE INDEX IF NOT EXISTS idx_sales_header_approved_customer_covering
  ON naijue_erp.sales_header (customer_id, business_date)
  INCLUDE (id, net_due, import_batch_id)
  WHERE status = 'APPROVED';

CREATE INDEX IF NOT EXISTS idx_sku_enabled_prod_color_id
  ON naijue_erp.sku (product_id, color_id, id)
  WHERE enabled = true;

CREATE INDEX IF NOT EXISTS idx_sku_id_prod_color
  ON naijue_erp.sku (id)
  INCLUDE (product_id, color_id);

CREATE INDEX IF NOT EXISTS idx_purchase_line_current_purchase_sku
  ON naijue_erp.purchase_line (purchase_id, sku_id)
  WHERE is_current = true;

CREATE INDEX IF NOT EXISTS idx_inventory_balance_nonzero_wh_sku
  ON naijue_erp.inventory_balance (warehouse_id, sku_id)
  INCLUDE (quantity)
  WHERE quantity <> 0;

CREATE OR REPLACE FUNCTION naijue_erp.recompute_product_hall_arrival(p_product_id uuid DEFAULT NULL, p_hall_id uuid DEFAULT NULL, p_touch boolean DEFAULT true) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'naijue_erp' AS $$
DECLARE v_all boolean := (p_product_id IS NULL AND p_hall_id IS NULL);
BEGIN
  IF NOT v_all AND (p_product_id IS NULL OR p_hall_id IS NULL) THEN RETURN; END IF;
  IF v_all THEN
    LOCK TABLE naijue_erp.product_hall_arrival_summary IN SHARE ROW EXCLUSIVE MODE;
    DELETE FROM naijue_erp.product_hall_arrival_summary;
    INSERT INTO naijue_erp.product_hall_arrival_summary (product_id, hall_id, first_date, last_date, ever_sold)
    WITH ev AS (
      SELECT s.product_id, tw.hall_id, th.business_date, false AS is_sale
      FROM naijue_erp.transfer_header th JOIN naijue_erp.transfer_line tl ON tl.transfer_id = th.id AND tl.is_current AND tl.quantity > 0
      JOIN naijue_erp.sku s ON s.id = tl.sku_id JOIN naijue_erp.warehouse tw ON tw.id = th.to_warehouse_id AND tw.name NOT LIKE '%特卖%'
      JOIN naijue_erp.warehouse fw ON fw.id = th.from_warehouse_id AND fw.hall_id <> tw.hall_id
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
    )
    SELECT product_id, hall_id, MIN(business_date), MAX(business_date), BOOL_OR(is_sale) FROM ev GROUP BY product_id, hall_id
    ON CONFLICT (product_id, hall_id) DO UPDATE SET first_date = EXCLUDED.first_date, last_date = EXCLUDED.last_date, ever_sold = EXCLUDED.ever_sold;
  ELSE
    PERFORM naijue_erp.recompute_product_hall_arrival_batch(ARRAY[p_product_id], ARRAY[p_hall_id]);
    IF p_touch THEN PERFORM naijue_erp.touch_merchandise_state(p_product_id::text); END IF;
  END IF;
END; $$;
ALTER FUNCTION naijue_erp.recompute_product_hall_arrival(uuid, uuid, boolean) OWNER TO erp35_owner_20261110_r3;
REVOKE ALL ON FUNCTION naijue_erp.recompute_product_hall_arrival(uuid, uuid, boolean) FROM PUBLIC;

CREATE OR REPLACE FUNCTION naijue_erp.recompute_product_hall_arrival_batch(p_pids uuid[], p_hids uuid[]) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'naijue_erp' AS $$
DECLARE r record; v_unique_pids uuid[];
BEGIN
  IF p_pids IS NULL OR p_hids IS NULL OR COALESCE(array_length(p_pids, 1), 0) = 0 THEN RETURN; END IF;
  LOCK TABLE naijue_erp.product_hall_arrival_summary IN ROW EXCLUSIVE MODE;
  FOR r IN SELECT DISTINCT u.pid, u.hid FROM unnest(p_pids, p_hids) AS u(pid, hid) WHERE u.pid IS NOT NULL AND u.hid IS NOT NULL ORDER BY 1, 2 LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended('naijue:arrival:' || r.pid::text || ':' || r.hid::text, 0));
  END LOOP;
  SELECT ARRAY_AGG(DISTINCT pid) INTO v_unique_pids FROM unnest(p_pids) AS pid WHERE pid IS NOT NULL;
  IF v_unique_pids IS NULL THEN RETURN; END IF;

  DELETE FROM naijue_erp.product_hall_arrival_summary a
  USING (SELECT DISTINCT u.pid, u.hid FROM unnest(p_pids, p_hids) AS u(pid, hid) WHERE u.pid IS NOT NULL AND u.hid IS NOT NULL) pr
  WHERE a.product_id = pr.pid AND a.hall_id = pr.hid;

  INSERT INTO naijue_erp.product_hall_arrival_summary (product_id, hall_id, first_date, last_date, ever_sold)
  WITH pairs AS MATERIALIZED (
    SELECT DISTINCT u.pid, u.hid FROM unnest(p_pids, p_hids) AS u(pid, hid) WHERE u.pid IS NOT NULL AND u.hid IS NOT NULL
  ), target_skus AS MATERIALIZED (
    SELECT s.id AS sku_id, s.product_id FROM naijue_erp.sku s WHERE s.product_id = ANY(v_unique_pids)
  ), ev AS (
    SELECT ts.product_id, tw.hall_id, th.business_date, false AS is_sale
    FROM target_skus ts
    JOIN naijue_erp.transfer_line tl ON tl.sku_id = ts.sku_id AND tl.is_current = true AND tl.quantity > 0
    JOIN naijue_erp.transfer_header th ON th.id = tl.transfer_id AND th.status = 'APPROVED'
      AND (th.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch ib WHERE ib.id = th.import_batch_id AND ib.status = 'IMPORTED'))
    JOIN naijue_erp.warehouse tw ON tw.id = th.to_warehouse_id AND tw.name NOT LIKE '%特卖%'
    JOIN pairs pr ON pr.pid = ts.product_id AND pr.hid = tw.hall_id
    JOIN naijue_erp.warehouse fw ON fw.id = th.from_warehouse_id AND fw.hall_id <> tw.hall_id
    UNION ALL
    SELECT ts.product_id, w.hall_id, ph.business_date, false
    FROM target_skus ts
    JOIN naijue_erp.purchase_line pl ON pl.sku_id = ts.sku_id AND pl.is_current = true AND pl.quantity > 0
    JOIN naijue_erp.purchase_header ph ON ph.id = pl.purchase_id AND ph.status = 'APPROVED'
      AND (ph.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch ib WHERE ib.id = ph.import_batch_id AND ib.status = 'IMPORTED'))
    JOIN naijue_erp.warehouse w ON w.id = ph.warehouse_id AND w.name NOT LIKE '%特卖%'
    JOIN pairs pr ON pr.pid = ts.product_id AND pr.hid = w.hall_id
    UNION ALL
    SELECT ts.product_id, sh.hall_id, NULL::date, true
    FROM target_skus ts
    JOIN naijue_erp.sales_line sl ON sl.sku_id = ts.sku_id AND sl.is_current = true
    JOIN naijue_erp.sales_header sh ON sh.id = sl.sales_id AND sh.status = 'APPROVED' AND sh.hall_id IS NOT NULL
      AND (sh.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch ib WHERE ib.id = sh.import_batch_id AND ib.status = 'IMPORTED'))
    JOIN pairs pr ON pr.pid = ts.product_id AND pr.hid = sh.hall_id
    JOIN naijue_erp.warehouse w ON w.id = sh.warehouse_id AND w.name NOT LIKE '%特卖%'
  )
  SELECT product_id, hall_id, MIN(business_date), MAX(business_date), BOOL_OR(is_sale) FROM ev GROUP BY product_id, hall_id
  ON CONFLICT (product_id, hall_id) DO UPDATE SET first_date = EXCLUDED.first_date, last_date = EXCLUDED.last_date, ever_sold = EXCLUDED.ever_sold;
END; $$;
ALTER FUNCTION naijue_erp.recompute_product_hall_arrival_batch(uuid[], uuid[]) OWNER TO erp35_owner_20261110_r3;
REVOKE ALL ON FUNCTION naijue_erp.recompute_product_hall_arrival_batch(uuid[], uuid[]) FROM PUBLIC;

CREATE OR REPLACE FUNCTION naijue_erp.recompute_finance_party_daily_summary(p_kind text DEFAULT NULL, p_id uuid DEFAULT NULL) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'naijue_erp' AS $$
DECLARE v_all boolean := (p_kind IS NULL AND p_id IS NULL);
BEGIN
  IF NOT v_all AND (p_id IS NULL OR p_kind NOT IN ('CUSTOMER', 'SUPPLIER')) THEN RETURN; END IF;
  IF v_all THEN
    LOCK TABLE naijue_erp.finance_party_daily_summary IN SHARE ROW EXCLUSIVE MODE;
    DELETE FROM naijue_erp.finance_party_daily_summary;
    INSERT INTO naijue_erp.finance_party_daily_summary (party_kind, party_id, business_date, is_opening, net_delta, tx_count)
    WITH m AS (
      SELECT op.party_kind, op.party_id, op.opening_date AS business_date, true AS is_opening, op.net_receivable::numeric(18,2) AS net_delta FROM naijue_erp.finance_opening_party op
      UNION ALL
      SELECT 'SUPPLIER', b.supplier_id, b.business_date, false, (-(b.payable_amount - b.cash_paid_amount))::numeric(18,2)
      FROM naijue_erp.finance_purchase_ap_bridge b WHERE b.status = 'APPROVED' AND (b.payable_amount <> 0 OR b.cash_paid_amount <> 0)
        AND NOT EXISTS (SELECT 1 FROM naijue_erp.purchase_header ph WHERE ph.number = b.number AND ph.supplier_id = b.supplier_id AND (ph.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch ib WHERE ib.id = ph.import_batch_id AND ib.status = 'IMPORTED')))
      UNION ALL
      SELECT 'SUPPLIER', ph.supplier_id, ph.business_date, false, (-(ph.total_amount - CASE WHEN ph.rn = 1 THEN COALESCE(ph.bridge_cash, 0) ELSE 0 END))::numeric(18,2)
      FROM (
        SELECT ph.supplier_id, ph.business_date, ph.total_amount, b.cash_paid_amount AS bridge_cash, ROW_NUMBER() OVER (PARTITION BY ph.number, ph.supplier_id ORDER BY ph.created_at ASC NULLS LAST, ph.id ASC) AS rn
        FROM naijue_erp.purchase_header ph LEFT JOIN naijue_erp.finance_purchase_ap_bridge b ON b.number = ph.number AND b.supplier_id = ph.supplier_id AND b.status = 'APPROVED'
        WHERE ph.status = 'APPROVED' AND (ph.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch ib WHERE ib.id = ph.import_batch_id AND ib.status = 'IMPORTED'))
      ) ph WHERE ph.total_amount <> 0 OR (ph.rn = 1 AND COALESCE(ph.bridge_cash, 0) <> 0)
      UNION ALL
      SELECT 'CUSTOMER', h.customer_id, h.business_date, false, (h.net_due - COALESCE((SELECT SUM(CASE WHEN ss.direction = 'REFUND' THEN -ss.amount ELSE ss.amount END) FROM naijue_erp.sales_settlement ss WHERE ss.sales_id = h.id), 0))::numeric(18,2)
      FROM naijue_erp.sales_header h WHERE h.status = 'APPROVED' AND (h.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch ib WHERE ib.id = h.import_batch_id AND ib.status = 'IMPORTED'))
        AND (h.net_due <> 0 OR EXISTS (SELECT 1 FROM naijue_erp.sales_settlement ss WHERE ss.sales_id = h.id AND ss.amount <> 0))
      UNION ALL
      SELECT d.party_kind, d.party_id, d.business_date, false, (CASE d.doc_kind WHEN 'PAYMENT' THEN (d.total_amount + d.discount_amount) WHEN 'RECEIPT' THEN -(d.total_amount + d.discount_amount)
        WHEN 'PARTY_ADJUST' THEN CASE WHEN d.adjust_direction IN ('RECEIVABLE_UP', 'PAYABLE_DOWN') THEN d.total_amount ELSE -d.total_amount END
        WHEN 'EXPENSE' THEN -(d.total_amount - COALESCE((SELECT SUM(fs.amount) FROM naijue_erp.finance_document_settlement fs WHERE fs.document_id = d.id), 0)) ELSE 0 END)::numeric(18,2)
      FROM naijue_erp.finance_document d WHERE d.status = 'APPROVED' AND d.party_id IS NOT NULL AND d.doc_kind IN ('PAYMENT', 'RECEIPT', 'PARTY_ADJUST', 'EXPENSE')
    )
    SELECT party_kind, party_id, business_date, is_opening, COALESCE(SUM(net_delta), 0), COUNT(*)::int FROM m GROUP BY party_kind, party_id, business_date, is_opening
    ON CONFLICT (party_kind, party_id, business_date, is_opening) DO UPDATE SET net_delta = EXCLUDED.net_delta, tx_count = EXCLUDED.tx_count;
  ELSIF p_kind = 'CUSTOMER' THEN
    LOCK TABLE naijue_erp.finance_party_daily_summary IN ROW EXCLUSIVE MODE;
    PERFORM pg_advisory_xact_lock(hashtextextended('naijue:party-daily:CUSTOMER:' || p_id::text, 0));
    DELETE FROM naijue_erp.finance_party_daily_summary WHERE party_kind = 'CUSTOMER' AND party_id = p_id;
    INSERT INTO naijue_erp.finance_party_daily_summary (party_kind, party_id, business_date, is_opening, net_delta, tx_count)
    WITH m AS (
      SELECT op.opening_date AS business_date, true AS is_opening, op.net_receivable::numeric(18,2) AS net_delta FROM naijue_erp.finance_opening_party op WHERE op.party_kind = 'CUSTOMER' AND op.party_id = p_id
      UNION ALL
      SELECT h.business_date, false, (h.net_due - ss.settled)::numeric(18,2)
      FROM naijue_erp.sales_header h
      LEFT JOIN LATERAL (
        SELECT COALESCE(SUM(CASE WHEN s.direction = 'REFUND' THEN -s.amount ELSE s.amount END), 0) AS settled,
               COALESCE(BOOL_OR(s.amount <> 0), false) AS has_nz
        FROM naijue_erp.sales_settlement s WHERE s.sales_id = h.id
      ) ss ON true
      WHERE h.customer_id = p_id AND h.status = 'APPROVED'
        AND (h.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch ib WHERE ib.id = h.import_batch_id AND ib.status = 'IMPORTED'))
        AND (h.net_due <> 0 OR ss.has_nz)
      UNION ALL
      SELECT d.business_date, false, (CASE d.doc_kind WHEN 'PAYMENT' THEN (d.total_amount + d.discount_amount) WHEN 'RECEIPT' THEN -(d.total_amount + d.discount_amount)
        WHEN 'PARTY_ADJUST' THEN CASE WHEN d.adjust_direction IN ('RECEIVABLE_UP', 'PAYABLE_DOWN') THEN d.total_amount ELSE -d.total_amount END
        WHEN 'EXPENSE' THEN -(d.total_amount - COALESCE((SELECT SUM(fs.amount) FROM naijue_erp.finance_document_settlement fs WHERE fs.document_id = d.id), 0)) ELSE 0 END)::numeric(18,2)
      FROM naijue_erp.finance_document d WHERE d.status = 'APPROVED' AND d.party_kind = 'CUSTOMER' AND d.party_id = p_id AND d.doc_kind IN ('PAYMENT', 'RECEIPT', 'PARTY_ADJUST', 'EXPENSE')
    )
    SELECT 'CUSTOMER', p_id, business_date, is_opening, COALESCE(SUM(net_delta), 0), COUNT(*)::int FROM m GROUP BY business_date, is_opening
    ON CONFLICT (party_kind, party_id, business_date, is_opening) DO UPDATE SET net_delta = EXCLUDED.net_delta, tx_count = EXCLUDED.tx_count;
  ELSE
    LOCK TABLE naijue_erp.finance_party_daily_summary IN ROW EXCLUSIVE MODE;
    PERFORM pg_advisory_xact_lock(hashtextextended('naijue:party-daily:SUPPLIER:' || p_id::text, 0));
    DELETE FROM naijue_erp.finance_party_daily_summary WHERE party_kind = 'SUPPLIER' AND party_id = p_id;
    INSERT INTO naijue_erp.finance_party_daily_summary (party_kind, party_id, business_date, is_opening, net_delta, tx_count)
    WITH m AS (
      SELECT op.opening_date AS business_date, true AS is_opening, op.net_receivable::numeric(18,2) AS net_delta FROM naijue_erp.finance_opening_party op WHERE op.party_kind = 'SUPPLIER' AND op.party_id = p_id
      UNION ALL
      SELECT b.business_date, false, (-(b.payable_amount - b.cash_paid_amount))::numeric(18,2)
      FROM naijue_erp.finance_purchase_ap_bridge b WHERE b.supplier_id = p_id AND b.status = 'APPROVED' AND (b.payable_amount <> 0 OR b.cash_paid_amount <> 0)
        AND NOT EXISTS (SELECT 1 FROM naijue_erp.purchase_header ph WHERE ph.number = b.number AND ph.supplier_id = b.supplier_id AND (ph.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch ib WHERE ib.id = ph.import_batch_id AND ib.status = 'IMPORTED')))
      UNION ALL
      SELECT ph.business_date, false, (-(ph.total_amount - CASE WHEN ph.rn = 1 THEN COALESCE(ph.bridge_cash, 0) ELSE 0 END))::numeric(18,2)
      FROM (
        SELECT ph.business_date, ph.total_amount, b.cash_paid_amount AS bridge_cash, ROW_NUMBER() OVER (PARTITION BY ph.number, ph.supplier_id ORDER BY ph.created_at ASC NULLS LAST, ph.id ASC) AS rn
        FROM naijue_erp.purchase_header ph LEFT JOIN naijue_erp.finance_purchase_ap_bridge b ON b.number = ph.number AND b.supplier_id = ph.supplier_id AND b.status = 'APPROVED'
        WHERE ph.supplier_id = p_id AND ph.status = 'APPROVED' AND (ph.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch ib WHERE ib.id = ph.import_batch_id AND ib.status = 'IMPORTED'))
      ) ph WHERE ph.total_amount <> 0 OR (ph.rn = 1 AND COALESCE(ph.bridge_cash, 0) <> 0)
      UNION ALL
      SELECT d.business_date, false, (CASE d.doc_kind WHEN 'PAYMENT' THEN (d.total_amount + d.discount_amount) WHEN 'RECEIPT' THEN -(d.total_amount + d.discount_amount)
        WHEN 'PARTY_ADJUST' THEN CASE WHEN d.adjust_direction IN ('RECEIVABLE_UP', 'PAYABLE_DOWN') THEN d.total_amount ELSE -d.total_amount END
        WHEN 'EXPENSE' THEN -(d.total_amount - COALESCE((SELECT SUM(fs.amount) FROM naijue_erp.finance_document_settlement fs WHERE fs.document_id = d.id), 0)) ELSE 0 END)::numeric(18,2)
      FROM naijue_erp.finance_document d WHERE d.status = 'APPROVED' AND d.party_kind = 'SUPPLIER' AND d.party_id = p_id AND d.doc_kind IN ('PAYMENT', 'RECEIPT', 'PARTY_ADJUST', 'EXPENSE')
    )
    SELECT 'SUPPLIER', p_id, business_date, is_opening, COALESCE(SUM(net_delta), 0), COUNT(*)::int FROM m GROUP BY business_date, is_opening
    ON CONFLICT (party_kind, party_id, business_date, is_opening) DO UPDATE SET net_delta = EXCLUDED.net_delta, tx_count = EXCLUDED.tx_count;
  END IF;
END; $$;
ALTER FUNCTION naijue_erp.recompute_finance_party_daily_summary(text, uuid) OWNER TO erp35_owner_20261110_r3;
REVOKE ALL ON FUNCTION naijue_erp.recompute_finance_party_daily_summary(text, uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION naijue_erp.recompute_finance_fund_day_summary(p_acc uuid DEFAULT NULL, p_date date DEFAULT NULL) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'naijue_erp' AS $$
DECLARE v_all boolean := (p_acc IS NULL AND p_date IS NULL);
BEGIN
  IF NOT v_all AND (p_acc IS NULL OR p_date IS NULL) THEN RETURN; END IF;
  IF v_all THEN
    LOCK TABLE naijue_erp.finance_fund_daily_summary IN SHARE ROW EXCLUSIVE MODE;
    DELETE FROM naijue_erp.finance_fund_daily_summary;
    INSERT INTO naijue_erp.finance_fund_daily_summary (account_id, business_date, is_opening, inflow, outflow, net_delta, tx_count)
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
    )
    SELECT account_id, business_date, is_opening, COALESCE(SUM(GREATEST(delta, 0)), 0), COALESCE(SUM(GREATEST(-delta, 0)), 0), COALESCE(SUM(delta), 0), COUNT(*)::int
    FROM m GROUP BY account_id, business_date, is_opening
    ON CONFLICT (account_id, business_date, is_opening) DO UPDATE SET inflow = EXCLUDED.inflow, outflow = EXCLUDED.outflow, net_delta = EXCLUDED.net_delta, tx_count = EXCLUDED.tx_count;
  ELSE
    LOCK TABLE naijue_erp.finance_fund_daily_summary IN ROW EXCLUSIVE MODE;
    PERFORM pg_advisory_xact_lock(hashtextextended('naijue:fund-day:' || p_acc::text || ':' || p_date::text, 0));
    DELETE FROM naijue_erp.finance_fund_daily_summary WHERE account_id = p_acc AND business_date = p_date;
    INSERT INTO naijue_erp.finance_fund_daily_summary (account_id, business_date, is_opening, inflow, outflow, net_delta, tx_count)
    WITH m AS (
      SELECT true AS is_opening, f.amount::numeric(18,2) AS delta FROM naijue_erp.finance_opening_fund f WHERE f.payment_account_id = p_acc AND f.opening_date = p_date
      UNION ALL
      SELECT false, CASE WHEN ss.direction = 'REFUND' THEN -ss.amount ELSE ss.amount END::numeric(18,2)
      FROM naijue_erp.sales_settlement ss JOIN naijue_erp.sales_header h ON h.id = ss.sales_id
      WHERE ss.payment_account_id = p_acc AND h.business_date = p_date AND h.status = 'APPROVED' AND ss.amount > 0
        AND (h.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch ib WHERE ib.id = h.import_batch_id AND ib.status = 'IMPORTED'))
      UNION ALL
      SELECT false, (-b.cash_paid_amount)::numeric(18,2) FROM naijue_erp.finance_purchase_ap_bridge b
      WHERE b.payment_account_id = p_acc AND b.business_date = p_date AND b.status = 'APPROVED' AND b.cash_paid_amount <> 0
        AND (NOT EXISTS (SELECT 1 FROM naijue_erp.purchase_header ph WHERE ph.number = b.number AND ph.supplier_id = b.supplier_id AND (ph.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch ib WHERE ib.id = ph.import_batch_id AND ib.status = 'IMPORTED')))
          OR EXISTS (SELECT 1 FROM naijue_erp.purchase_header ph WHERE ph.number = b.number AND ph.supplier_id = b.supplier_id AND ph.status = 'APPROVED' AND (ph.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch ib WHERE ib.id = ph.import_batch_id AND ib.status = 'IMPORTED'))))
      UNION ALL
      SELECT false, CASE WHEN d.doc_kind IN ('RECEIPT', 'OTHER_INCOME') THEN fs.amount ELSE -fs.amount END::numeric(18,2)
      FROM naijue_erp.finance_document_settlement fs JOIN naijue_erp.finance_document d ON d.id = fs.document_id
      WHERE fs.payment_account_id = p_acc AND d.business_date = p_date AND d.status = 'APPROVED' AND d.doc_kind IN ('PAYMENT', 'RECEIPT', 'EXPENSE', 'OTHER_INCOME')
      UNION ALL
      SELECT false, (-d.total_amount)::numeric(18,2) FROM naijue_erp.finance_document d WHERE d.from_account_id = p_acc AND d.business_date = p_date AND d.status = 'APPROVED' AND d.doc_kind = 'ACCOUNT_TRANSFER'
      UNION ALL
      SELECT false, d.total_amount::numeric(18,2) FROM naijue_erp.finance_document d WHERE d.to_account_id = p_acc AND d.business_date = p_date AND d.status = 'APPROVED' AND d.doc_kind = 'ACCOUNT_TRANSFER'
    )
    SELECT p_acc, p_date, is_opening, COALESCE(SUM(GREATEST(delta, 0)), 0), COALESCE(SUM(GREATEST(-delta, 0)), 0), COALESCE(SUM(delta), 0), COUNT(*)::int
    FROM m GROUP BY is_opening
    ON CONFLICT (account_id, business_date, is_opening) DO UPDATE SET inflow = EXCLUDED.inflow, outflow = EXCLUDED.outflow, net_delta = EXCLUDED.net_delta, tx_count = EXCLUDED.tx_count;
  END IF;
END; $$;
ALTER FUNCTION naijue_erp.recompute_finance_fund_day_summary(uuid, date) OWNER TO erp35_owner_20261110_r3;
REVOKE ALL ON FUNCTION naijue_erp.recompute_finance_fund_day_summary(uuid, date) FROM PUBLIC;

CREATE OR REPLACE FUNCTION naijue_erp.trg_perf_v2_flush() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'naijue_erp' AS $$
DECLARE
  v_raw text := current_setting('naijue.perf_v2_q', true);
  v_q jsonb; v_uuids uuid[]; v_arr_pids uuid[]; v_arr_hids uuid[]; v_touches text[] := ARRAY[]::text[]; v_pid uuid; v_kid uuid; r record;
BEGIN
  IF v_raw IS NULL OR v_raw = '' THEN RETURN NULL; END IF;
  PERFORM set_config('naijue.perf_v2_q', '', true);
  v_q := v_raw::jsonb;
  IF v_q ? 'REBUILD::' THEN
    IF naijue_erp.standard_business_ready() THEN PERFORM naijue_erp.rebuild_perf_100x_v2_summaries(); END IF;
    RETURN NULL;
  END IF;
  IF NOT naijue_erp.standard_business_ready() THEN RETURN NULL; END IF;
  SELECT ARRAY_AGG((value->>1)::uuid ORDER BY (value->>1)::uuid) INTO v_uuids FROM jsonb_each(v_q) WHERE value->>0 = 'WH_ADM' AND value->>1 <> '';
  IF v_uuids IS NOT NULL THEN PERFORM naijue_erp.refresh_warehouse_zero_admission(v_uuids); END IF;
  SELECT ARRAY_AGG((value->>1)::uuid ORDER BY (value->>1)::uuid) INTO v_uuids FROM jsonb_each(v_q) WHERE value->>0 = 'SKU_ADM' AND value->>1 <> '';
  IF v_uuids IS NOT NULL THEN PERFORM naijue_erp.refresh_sku_zero_admission(v_uuids); END IF;
  IF v_q ? 'ARRIVAL_ALL::' THEN
    PERFORM naijue_erp.recompute_product_hall_arrival(NULL, NULL, false);
    v_touches := array_append(v_touches, 'META');
  ELSE
    SELECT ARRAY_AGG((value->>1)::uuid ORDER BY (value->>1)::uuid, (value->>2)::uuid),
           ARRAY_AGG((value->>2)::uuid ORDER BY (value->>1)::uuid, (value->>2)::uuid)
      INTO v_arr_pids, v_arr_hids
      FROM jsonb_each(v_q) WHERE value->>0 = 'ARRIVAL' AND value->>1 <> '' AND value->>2 <> '';
    IF v_arr_pids IS NOT NULL THEN
      PERFORM naijue_erp.recompute_product_hall_arrival_batch(v_arr_pids, v_arr_hids);
      FOR v_pid IN SELECT DISTINCT u FROM unnest(v_arr_pids) AS u LOOP v_touches := array_append(v_touches, v_pid::text); END LOOP;
    END IF;
  END IF;
  FOR r IN SELECT (value->>1)::date AS d, (value->>2)::uuid AS hid FROM jsonb_each(v_q) WHERE value->>0 = 'HALL_SALES' ORDER BY 1, 2 LOOP
    FOR v_pid IN SELECT DISTINCT product_id FROM naijue_erp.hall_sku_daily_sales_summary WHERE business_date = r.d AND hall_id = r.hid LOOP v_touches := array_append(v_touches, v_pid::text); END LOOP;
    PERFORM naijue_erp.recompute_hall_day_sales_summary(r.d, r.hid, false);
    FOR v_pid IN SELECT DISTINCT product_id FROM naijue_erp.hall_sku_daily_sales_summary WHERE business_date = r.d AND hall_id = r.hid LOOP v_touches := array_append(v_touches, v_pid::text); END LOOP;
  END LOOP;
  FOR r IN SELECT value->>1 AS pk, (value->>2)::uuid AS pid FROM jsonb_each(v_q) WHERE value->>0 = 'PARTY_DAILY' ORDER BY 1, 2 LOOP
    PERFORM naijue_erp.recompute_finance_party_daily_summary(r.pk, r.pid);
  END LOOP;
  FOR r IN SELECT (value->>1)::uuid AS aid, (value->>2)::date AS d FROM jsonb_each(v_q) WHERE value->>0 = 'FUND_DAILY' ORDER BY 1, 2 LOOP
    PERFORM naijue_erp.recompute_finance_fund_day_summary(r.aid, r.d);
  END LOOP;
  FOR r IN SELECT (value->>1)::uuid AS wid, (value->>2)::uuid AS sid FROM jsonb_each(v_q) WHERE value->>0 = 'EXPLICIT_CHK' ORDER BY 1, 2 LOOP
    v_kid := naijue_erp.standard_inventory_key_id(r.wid, r.sid);
    IF EXISTS (SELECT 1 FROM naijue_erp.inventory_balance WHERE warehouse_id = r.wid AND sku_id = r.sid) THEN
      DELETE FROM naijue_erp.merchandise_state_touch WHERE scope_key = 'EXPLICIT_KEY:' || v_kid::text;
    ELSIF EXISTS (SELECT 1 FROM naijue_erp.import_record ir WHERE ir.import_batch_id = naijue_erp.baseline_zero_scope_batch_id() AND ir.target_type = 'INVENTORY_KEY' AND ir.status = 'IMPORTED' AND ir.target_id = v_kid) THEN
      v_touches := array_append(v_touches, 'EXPLICIT_KEY:' || v_kid::text);
    END IF;
  END LOOP;
  FOR r IN SELECT DISTINCT k FROM (SELECT value->>1 AS k FROM jsonb_each(v_q) WHERE value->>0 = 'TOUCH' UNION SELECT unnest(v_touches) AS k) u WHERE k IS NOT NULL AND k <> '' ORDER BY 1 LOOP
    PERFORM naijue_erp.touch_merchandise_state(r.k);
  END LOOP;
  RETURN NULL;
END; $$;
ALTER FUNCTION naijue_erp.trg_perf_v2_flush() OWNER TO erp35_owner_20261110_r3;
REVOKE ALL ON FUNCTION naijue_erp.trg_perf_v2_flush() FROM PUBLIC;

COMMIT;
