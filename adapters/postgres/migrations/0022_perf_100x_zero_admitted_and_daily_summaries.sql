-- Idempotent 100x full-system performance migration (zero-admission sidecars, merchandise & finance daily summaries, MVCC xid8 touch).
BEGIN ISOLATION LEVEL READ COMMITTED;

CREATE INDEX IF NOT EXISTS idx_operation_receipt_import_publish ON naijue_erp.operation_receipt (target_id) WHERE target_type = 'IMPORT' AND action = 'IMPORT_PUBLISH' AND status = 'COMMITTED';
CREATE TABLE IF NOT EXISTS naijue_erp.warehouse_zero_admission (warehouse_id uuid PRIMARY KEY REFERENCES naijue_erp.warehouse(id) ON DELETE CASCADE, admitted boolean NOT NULL);
CREATE TABLE IF NOT EXISTS naijue_erp.sku_zero_admission (sku_id uuid PRIMARY KEY REFERENCES naijue_erp.sku(id) ON DELETE CASCADE, product_id uuid NOT NULL REFERENCES naijue_erp.product(id) ON DELETE CASCADE, admitted boolean NOT NULL);
CREATE INDEX IF NOT EXISTS idx_sku_zero_admission_product ON naijue_erp.sku_zero_admission (product_id, sku_id) INCLUDE (admitted);
CREATE TABLE IF NOT EXISTS naijue_erp.product_hall_arrival_summary (product_id uuid NOT NULL REFERENCES naijue_erp.product(id) ON DELETE CASCADE, hall_id uuid NOT NULL REFERENCES naijue_erp.hall(id) ON DELETE CASCADE, first_date date, last_date date, ever_sold boolean NOT NULL DEFAULT false, PRIMARY KEY (product_id, hall_id));
CREATE TABLE IF NOT EXISTS naijue_erp.hall_sku_daily_sales_summary (
  business_date date NOT NULL, hall_id uuid NOT NULL REFERENCES naijue_erp.hall(id) ON DELETE CASCADE, sku_id uuid NOT NULL REFERENCES naijue_erp.sku(id) ON DELETE CASCADE, product_id uuid NOT NULL REFERENCES naijue_erp.product(id) ON DELETE CASCADE,
  sold numeric, regular_non_gift_sold numeric, outlet_sold numeric NOT NULL DEFAULT 0, retail_sold numeric NOT NULL DEFAULT 0, retail_cents numeric NOT NULL DEFAULT 0, revenue_cents numeric NOT NULL DEFAULT 0,
  before_fallback_cents numeric, fallback_qty numeric NOT NULL DEFAULT 0, needs_fallback boolean NOT NULL DEFAULT false, PRIMARY KEY (business_date, hall_id, sku_id)
);
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_attribute WHERE attrelid = 'naijue_erp.hall_sku_daily_sales_summary'::regclass AND attname = 'revenue_cents' AND NOT attisdropped) THEN
    ALTER TABLE naijue_erp.hall_sku_daily_sales_summary ADD COLUMN revenue_cents numeric NOT NULL DEFAULT 0;
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS idx_hall_sku_daily_sales_prod_date ON naijue_erp.hall_sku_daily_sales_summary (product_id, business_date, hall_id);
CREATE TABLE IF NOT EXISTS naijue_erp.finance_party_daily_summary (party_kind text NOT NULL CHECK (party_kind IN ('CUSTOMER', 'SUPPLIER')), party_id uuid NOT NULL, business_date date NOT NULL, is_opening boolean NOT NULL, net_delta numeric NOT NULL DEFAULT 0, tx_count integer NOT NULL DEFAULT 0, PRIMARY KEY (party_kind, party_id, business_date, is_opening));
CREATE TABLE IF NOT EXISTS naijue_erp.finance_fund_daily_summary (account_id uuid NOT NULL REFERENCES naijue_erp.payment_account(id) ON DELETE CASCADE, business_date date NOT NULL, is_opening boolean NOT NULL, inflow numeric NOT NULL DEFAULT 0, outflow numeric NOT NULL DEFAULT 0, net_delta numeric NOT NULL DEFAULT 0, tx_count integer NOT NULL DEFAULT 0, PRIMARY KEY (account_id, business_date, is_opening));
CREATE TABLE IF NOT EXISTS naijue_erp.merchandise_state_touch (scope_key text PRIMARY KEY, xid xid8 NOT NULL);
CREATE INDEX IF NOT EXISTS idx_merchandise_state_touch_xid ON naijue_erp.merchandise_state_touch (xid DESC) INCLUDE (scope_key);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['warehouse_zero_admission','sku_zero_admission','product_hall_arrival_summary','hall_sku_daily_sales_summary','finance_party_daily_summary','finance_fund_daily_summary','merchandise_state_touch'] LOOP
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace JOIN pg_catalog.pg_roles r ON r.oid = c.relowner WHERE n.nspname = 'naijue_erp' AND c.relname = t AND r.rolname <> 'erp35_owner_20261110_r3') THEN
      EXECUTE format('ALTER TABLE naijue_erp.%I OWNER TO erp35_owner_20261110_r3', t);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'naijue_erp' AND c.relname = t AND c.relrowsecurity) THEN
      EXECUTE format('ALTER TABLE naijue_erp.%I ENABLE ROW LEVEL SECURITY', t);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_policy WHERE polrelid = ('naijue_erp.' || t)::regclass AND polname = 'standard_published_runtime') THEN
      EXECUTE format('CREATE POLICY standard_published_runtime ON naijue_erp.%I FOR ALL TO erp_unified27_runtime_2393dbc6db9581c2 USING ((SELECT naijue_erp.standard_business_ready())) WITH CHECK (naijue_erp.standard_business_ready())', t);
    END IF;
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE naijue_erp.%I TO erp_unified27_runtime_2393dbc6db9581c2', t);
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION naijue_erp.hidden_import_doc_ids(p_kind text) RETURNS SETOF uuid
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog', 'naijue_erp' AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM naijue_erp.import_batch WHERE status <> 'IMPORTED') THEN RETURN; END IF;
  IF p_kind = 'SALES' THEN RETURN QUERY SELECT h.id FROM naijue_erp.sales_header h WHERE h.import_batch_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM naijue_erp.import_batch b WHERE b.id = h.import_batch_id AND b.status = 'IMPORTED');
  ELSIF p_kind = 'TRANSFER' THEN RETURN QUERY SELECT h.id FROM naijue_erp.transfer_header h WHERE h.import_batch_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM naijue_erp.import_batch b WHERE b.id = h.import_batch_id AND b.status = 'IMPORTED');
  ELSIF p_kind = 'PURCHASE' THEN RETURN QUERY SELECT h.id FROM naijue_erp.purchase_header h WHERE h.import_batch_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM naijue_erp.import_batch b WHERE b.id = h.import_batch_id AND b.status = 'IMPORTED');
  END IF;
END; $$;
ALTER FUNCTION naijue_erp.hidden_import_doc_ids(text) OWNER TO erp35_owner_20261110_r3;
REVOKE ALL ON FUNCTION naijue_erp.hidden_import_doc_ids(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION naijue_erp.hidden_import_doc_ids(text) TO erp_unified27_runtime_2393dbc6db9581c2;

DO $$
BEGIN
  IF COALESCE((SELECT pg_get_expr(polqual, polrelid) FROM pg_catalog.pg_policy WHERE polrelid = 'naijue_erp.sales_line'::regclass AND polname = 'standard_published_runtime'), '') NOT LIKE '%hidden_import_doc_ids%' THEN
    ALTER POLICY standard_published_runtime ON naijue_erp.sales_line USING ((SELECT naijue_erp.standard_business_ready()) AND NOT (sales_id = ANY (ARRAY(SELECT naijue_erp.hidden_import_doc_ids('SALES'))))) WITH CHECK (naijue_erp.standard_business_ready() AND NOT (sales_id = ANY (ARRAY(SELECT naijue_erp.hidden_import_doc_ids('SALES')))));
  END IF;
  IF COALESCE((SELECT pg_get_expr(polqual, polrelid) FROM pg_catalog.pg_policy WHERE polrelid = 'naijue_erp.sales_settlement'::regclass AND polname = 'standard_published_runtime'), '') NOT LIKE '%hidden_import_doc_ids%' THEN
    ALTER POLICY standard_published_runtime ON naijue_erp.sales_settlement USING ((SELECT naijue_erp.standard_business_ready()) AND NOT (sales_id = ANY (ARRAY(SELECT naijue_erp.hidden_import_doc_ids('SALES'))))) WITH CHECK (naijue_erp.standard_business_ready() AND NOT (sales_id = ANY (ARRAY(SELECT naijue_erp.hidden_import_doc_ids('SALES')))));
  END IF;
  IF COALESCE((SELECT pg_get_expr(polqual, polrelid) FROM pg_catalog.pg_policy WHERE polrelid = 'naijue_erp.sales_maintained_totals_v1'::regclass AND polname = 'standard_published_runtime'), '') NOT LIKE '%hidden_import_doc_ids%' THEN
    ALTER POLICY standard_published_runtime ON naijue_erp.sales_maintained_totals_v1 USING ((SELECT naijue_erp.standard_business_ready()) AND NOT (document_id = ANY (ARRAY(SELECT naijue_erp.hidden_import_doc_ids('SALES'))))) WITH CHECK (naijue_erp.standard_business_ready() AND NOT (document_id = ANY (ARRAY(SELECT naijue_erp.hidden_import_doc_ids('SALES')))));
  END IF;
  IF COALESCE((SELECT pg_get_expr(polqual, polrelid) FROM pg_catalog.pg_policy WHERE polrelid = 'naijue_erp.transfer_line'::regclass AND polname = 'standard_published_runtime'), '') NOT LIKE '%hidden_import_doc_ids%' THEN
    ALTER POLICY standard_published_runtime ON naijue_erp.transfer_line USING ((SELECT naijue_erp.standard_business_ready()) AND NOT (transfer_id = ANY (ARRAY(SELECT naijue_erp.hidden_import_doc_ids('TRANSFER'))))) WITH CHECK (naijue_erp.standard_business_ready() AND NOT (transfer_id = ANY (ARRAY(SELECT naijue_erp.hidden_import_doc_ids('TRANSFER')))));
  END IF;
  IF COALESCE((SELECT pg_get_expr(polqual, polrelid) FROM pg_catalog.pg_policy WHERE polrelid = 'naijue_erp.transfer_maintained_totals_v1'::regclass AND polname = 'standard_published_runtime'), '') NOT LIKE '%hidden_import_doc_ids%' THEN
    ALTER POLICY standard_published_runtime ON naijue_erp.transfer_maintained_totals_v1 USING ((SELECT naijue_erp.standard_business_ready()) AND NOT (document_id = ANY (ARRAY(SELECT naijue_erp.hidden_import_doc_ids('TRANSFER'))))) WITH CHECK (naijue_erp.standard_business_ready() AND NOT (document_id = ANY (ARRAY(SELECT naijue_erp.hidden_import_doc_ids('TRANSFER')))));
  END IF;
  IF COALESCE((SELECT pg_get_expr(polqual, polrelid) FROM pg_catalog.pg_policy WHERE polrelid = 'naijue_erp.purchase_line'::regclass AND polname = 'standard_published_runtime'), '') NOT LIKE '%hidden_import_doc_ids%' THEN
    ALTER POLICY standard_published_runtime ON naijue_erp.purchase_line USING ((SELECT naijue_erp.standard_business_ready()) AND NOT (purchase_id = ANY (ARRAY(SELECT naijue_erp.hidden_import_doc_ids('PURCHASE'))))) WITH CHECK (naijue_erp.standard_business_ready() AND NOT (purchase_id = ANY (ARRAY(SELECT naijue_erp.hidden_import_doc_ids('PURCHASE')))));
  END IF;
  IF COALESCE((SELECT pg_get_expr(polqual, polrelid) FROM pg_catalog.pg_policy WHERE polrelid = 'naijue_erp.stocktake_line'::regclass AND polname = 'standard_published_runtime'), '') <> '( SELECT naijue_erp.standard_business_ready() AS standard_business_ready)' THEN
    ALTER POLICY standard_published_runtime ON naijue_erp.stocktake_line USING ((SELECT naijue_erp.standard_business_ready())) WITH CHECK (naijue_erp.standard_business_ready());
  END IF;
END $$;

CREATE OR REPLACE FUNCTION naijue_erp.baseline_zero_scope_batch_id() RETURNS uuid
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog', 'naijue_erp' AS $$
  SELECT b.id FROM naijue_erp.import_batch b
  WHERE b.inventory_mode = 'CUTOFF_STOCK_BASELINE' AND b.mapping_version = 'STANDARD_INITIAL_EXPLICIT_KEYS_V1' AND b.status = 'IMPORTED'
    AND EXISTS (SELECT 1 FROM naijue_erp.import_record r WHERE r.import_batch_id = b.id AND r.target_type = 'IMPORT_BATCH' AND r.target_id = b.id AND r.status = 'IMPORTED' AND r.source_entity_type = 'STANDARD_BASELINE_APPROVAL' AND r.source_key = 'FINAL_BASELINE_SCOPE_V1')
  LIMIT 1
$$;
ALTER FUNCTION naijue_erp.baseline_zero_scope_batch_id() OWNER TO erp35_owner_20261110_r3;
REVOKE ALL ON FUNCTION naijue_erp.baseline_zero_scope_batch_id() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION naijue_erp.baseline_zero_scope_batch_id() TO erp_unified27_runtime_2393dbc6db9581c2;

CREATE OR REPLACE FUNCTION naijue_erp.has_explicit_inventory_keys() RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog', 'naijue_erp' AS $$
  SELECT EXISTS (
    SELECT 1 FROM naijue_erp.merchandise_state_touch
    WHERE pg_catalog.starts_with(scope_key, 'EXPLICIT_KEY:')
  )
$$;
ALTER FUNCTION naijue_erp.has_explicit_inventory_keys() OWNER TO erp35_owner_20261110_r3;
REVOKE ALL ON FUNCTION naijue_erp.has_explicit_inventory_keys() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION naijue_erp.has_explicit_inventory_keys() TO erp_unified27_runtime_2393dbc6db9581c2;

CREATE OR REPLACE FUNCTION naijue_erp.touch_merchandise_state(p_scope text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'naijue_erp' AS $$
BEGIN
  IF p_scope IS NULL OR NOT naijue_erp.standard_business_ready() THEN RETURN; END IF;
  INSERT INTO naijue_erp.merchandise_state_touch (scope_key, xid) VALUES (p_scope, pg_current_xact_id())
  ON CONFLICT (scope_key) DO UPDATE SET xid = pg_current_xact_id();
END; $$;
ALTER FUNCTION naijue_erp.touch_merchandise_state(text) OWNER TO erp35_owner_20261110_r3;
REVOKE ALL ON FUNCTION naijue_erp.touch_merchandise_state(text) FROM PUBLIC;

CREATE OR REPLACE FUNCTION naijue_erp.refresh_warehouse_zero_admission(p_ids uuid[] DEFAULT NULL) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'naijue_erp' AS $$
DECLARE v_bid uuid := naijue_erp.baseline_zero_scope_batch_id();
BEGIN
  INSERT INTO naijue_erp.warehouse_zero_admission (warehouse_id, admitted)
  SELECT w.id, (v_bid IS NOT NULL AND EXISTS (SELECT 1 FROM naijue_erp.hall h WHERE h.id = w.hall_id) AND (
    EXISTS (SELECT 1 FROM naijue_erp.import_record src WHERE src.import_batch_id = v_bid AND src.status = 'IMPORTED' AND src.target_type = 'WAREHOUSE' AND src.target_id = w.id)
    OR (w.created_operation_id IS NOT NULL AND naijue_erp.native_creation_operation_valid('WAREHOUSE', w.id, w.created_operation_id))))
  FROM naijue_erp.warehouse w WHERE p_ids IS NULL OR w.id = ANY(p_ids)
  ON CONFLICT (warehouse_id) DO UPDATE SET admitted = EXCLUDED.admitted;
END; $$;
ALTER FUNCTION naijue_erp.refresh_warehouse_zero_admission(uuid[]) OWNER TO erp35_owner_20261110_r3;
REVOKE ALL ON FUNCTION naijue_erp.refresh_warehouse_zero_admission(uuid[]) FROM PUBLIC;

CREATE OR REPLACE FUNCTION naijue_erp.refresh_sku_zero_admission(p_ids uuid[] DEFAULT NULL) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'naijue_erp' AS $$
DECLARE v_bid uuid := naijue_erp.baseline_zero_scope_batch_id();
BEGIN
  INSERT INTO naijue_erp.sku_zero_admission (sku_id, product_id, admitted)
  SELECT k.id, k.product_id, (v_bid IS NOT NULL
    AND EXISTS (SELECT 1 FROM naijue_erp.product p JOIN naijue_erp.color c ON c.id = k.color_id JOIN naijue_erp.fit f ON f.id = k.fit_id JOIN naijue_erp.size z ON z.id = k.size_id JOIN naijue_erp.size_group_member m ON m.size_group_id = p.size_group_id AND m.size_id = k.size_id WHERE p.id = k.product_id)
    AND (EXISTS (SELECT 1 FROM naijue_erp.import_record src WHERE src.import_batch_id = v_bid AND src.status = 'IMPORTED' AND src.target_type = 'SKU' AND src.target_id = k.id)
      OR (k.created_operation_id IS NOT NULL AND naijue_erp.native_creation_operation_valid('SKU', k.id, k.created_operation_id))))
  FROM naijue_erp.sku k WHERE p_ids IS NULL OR k.id = ANY(p_ids)
  ON CONFLICT (sku_id) DO UPDATE SET product_id = EXCLUDED.product_id, admitted = EXCLUDED.admitted;
END; $$;
ALTER FUNCTION naijue_erp.refresh_sku_zero_admission(uuid[]) OWNER TO erp35_owner_20261110_r3;
REVOKE ALL ON FUNCTION naijue_erp.refresh_sku_zero_admission(uuid[]) FROM PUBLIC;

DROP FUNCTION IF EXISTS naijue_erp.recompute_product_hall_arrival(uuid, uuid);
CREATE OR REPLACE FUNCTION naijue_erp.recompute_product_hall_arrival(p_product_id uuid DEFAULT NULL, p_hall_id uuid DEFAULT NULL, p_touch boolean DEFAULT true) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'naijue_erp' AS $$
DECLARE v_all boolean := (p_product_id IS NULL AND p_hall_id IS NULL);
BEGIN
  IF NOT v_all AND (p_product_id IS NULL OR p_hall_id IS NULL) THEN RETURN; END IF;
  IF v_all THEN LOCK TABLE naijue_erp.product_hall_arrival_summary IN SHARE ROW EXCLUSIVE MODE;
  ELSE LOCK TABLE naijue_erp.product_hall_arrival_summary IN ROW EXCLUSIVE MODE; PERFORM pg_advisory_xact_lock(hashtextextended('naijue:arrival:' || p_product_id::text || ':' || p_hall_id::text, 0)); END IF;
  DELETE FROM naijue_erp.product_hall_arrival_summary WHERE v_all OR (product_id = p_product_id AND hall_id = p_hall_id);
  INSERT INTO naijue_erp.product_hall_arrival_summary (product_id, hall_id, first_date, last_date, ever_sold)
  WITH ev AS (
    SELECT s.product_id, tw.hall_id, th.business_date, false AS is_sale
    FROM naijue_erp.transfer_header th JOIN naijue_erp.transfer_line tl ON tl.transfer_id = th.id AND tl.is_current AND tl.quantity > 0
    JOIN naijue_erp.sku s ON s.id = tl.sku_id AND (v_all OR s.product_id = p_product_id)
    JOIN naijue_erp.warehouse tw ON tw.id = th.to_warehouse_id AND (v_all OR tw.hall_id = p_hall_id) AND tw.name NOT LIKE '%特卖%'
    JOIN naijue_erp.warehouse fw ON fw.id = th.from_warehouse_id AND fw.hall_id <> tw.hall_id
    WHERE th.status = 'APPROVED' AND (th.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch ib WHERE ib.id = th.import_batch_id AND ib.status = 'IMPORTED'))
    UNION ALL
    SELECT s.product_id, w.hall_id, ph.business_date, false
    FROM naijue_erp.purchase_header ph JOIN naijue_erp.purchase_line pl ON pl.purchase_id = ph.id AND pl.is_current AND pl.quantity > 0
    JOIN naijue_erp.sku s ON s.id = pl.sku_id AND (v_all OR s.product_id = p_product_id)
    JOIN naijue_erp.warehouse w ON w.id = ph.warehouse_id AND (v_all OR w.hall_id = p_hall_id) AND w.name NOT LIKE '%特卖%'
    WHERE ph.status = 'APPROVED' AND (ph.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch ib WHERE ib.id = ph.import_batch_id AND ib.status = 'IMPORTED'))
    UNION ALL
    SELECT s.product_id, sh.hall_id, NULL::date, true
    FROM naijue_erp.sales_header sh JOIN naijue_erp.sales_line sl ON sl.sales_id = sh.id AND sl.is_current
    JOIN naijue_erp.sku s ON s.id = sl.sku_id AND (v_all OR s.product_id = p_product_id)
    JOIN naijue_erp.warehouse w ON w.id = sh.warehouse_id AND w.name NOT LIKE '%特卖%'
    WHERE sh.status = 'APPROVED' AND sh.hall_id IS NOT NULL AND (v_all OR sh.hall_id = p_hall_id) AND (sh.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch ib WHERE ib.id = sh.import_batch_id AND ib.status = 'IMPORTED'))
  )
  SELECT product_id, hall_id, MIN(business_date), MAX(business_date), BOOL_OR(is_sale) FROM ev GROUP BY product_id, hall_id
  ON CONFLICT (product_id, hall_id) DO UPDATE SET first_date = EXCLUDED.first_date, last_date = EXCLUDED.last_date, ever_sold = EXCLUDED.ever_sold;
  IF NOT v_all AND p_touch THEN PERFORM naijue_erp.touch_merchandise_state(p_product_id::text); END IF;
END; $$;
ALTER FUNCTION naijue_erp.recompute_product_hall_arrival(uuid, uuid, boolean) OWNER TO erp35_owner_20261110_r3;
REVOKE ALL ON FUNCTION naijue_erp.recompute_product_hall_arrival(uuid, uuid, boolean) FROM PUBLIC;

DROP FUNCTION IF EXISTS naijue_erp.recompute_hall_day_sales_summary(date, uuid);
CREATE OR REPLACE FUNCTION naijue_erp.recompute_hall_day_sales_summary(p_date date DEFAULT NULL, p_hall_id uuid DEFAULT NULL, p_touch boolean DEFAULT true) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'naijue_erp' AS $$
DECLARE v_all boolean := (p_date IS NULL AND p_hall_id IS NULL); v_pids uuid[]; v_pid uuid;
BEGIN
  IF NOT v_all AND (p_date IS NULL OR p_hall_id IS NULL) THEN RETURN; END IF;
  IF v_all THEN LOCK TABLE naijue_erp.hall_sku_daily_sales_summary IN SHARE ROW EXCLUSIVE MODE;
  ELSE
    LOCK TABLE naijue_erp.hall_sku_daily_sales_summary IN ROW EXCLUSIVE MODE;
    PERFORM pg_advisory_xact_lock(hashtextextended('naijue:hall-day-sales:' || p_date::text || ':' || p_hall_id::text, 0));
    IF p_touch THEN SELECT ARRAY_AGG(DISTINCT product_id) INTO v_pids FROM naijue_erp.hall_sku_daily_sales_summary WHERE business_date = p_date AND hall_id = p_hall_id; END IF;
  END IF;
  DELETE FROM naijue_erp.hall_sku_daily_sales_summary WHERE v_all OR (business_date = p_date AND hall_id = p_hall_id);
  INSERT INTO naijue_erp.hall_sku_daily_sales_summary (business_date, hall_id, sku_id, product_id, sold, regular_non_gift_sold, outlet_sold, retail_sold, retail_cents, revenue_cents, before_fallback_cents, fallback_qty, needs_fallback)
  WITH sales_order_totals AS (
    SELECT sh.id AS sales_id, sh.hall_id, sh.business_date,
      GREATEST(0, COALESCE(sh.order_discount, 0) - SUM(COALESCE(sl.allocated_discount, 0))) AS unalloc_discount,
      SUM(CASE WHEN sl.allocated_discount IS NULL AND sl.line_amount > 0 THEN sl.line_amount ELSE 0 END) AS unalloc_pos_sum,
      SUM(CASE WHEN sl.allocated_discount IS NULL THEN ABS(sl.line_amount) ELSE 0 END) AS unalloc_abs_sum,
      COUNT(*) FILTER (WHERE sl.allocated_discount IS NULL) AS unalloc_line_count
    FROM naijue_erp.sales_header sh JOIN naijue_erp.sales_line sl ON sl.sales_id = sh.id AND sl.is_current = true
    WHERE sh.status = 'APPROVED' AND sh.hall_id IS NOT NULL AND (v_all OR (sh.business_date = p_date AND sh.hall_id = p_hall_id))
      AND (sh.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch ib WHERE ib.id = sh.import_batch_id AND ib.status = 'IMPORTED'))
    GROUP BY sh.id, sh.hall_id, sh.business_date, sh.order_discount
  ),
  sales_prod_raw AS (
    SELECT ot.sales_id, ot.hall_id, ot.business_date, s.product_id, s.id AS sku_id,
      SUM(sl.quantity * snap.unit_cost) AS snapshot_cost, COUNT(*) FILTER (WHERE snap.unit_cost IS NULL) > 0 AS needs_fallback,
      SUM(CASE WHEN snap.unit_cost IS NULL THEN sl.quantity ELSE 0 END) AS fallback_qty,
      SUM(CASE WHEN COALESCE(sl.is_gift, false) THEN 0 ELSE sl.quantity END)::numeric AS quantity,
      COUNT(*) FILTER (WHERE NOT COALESCE(sl.is_gift, false)) > 0 AS has_non_gift,
      SUM(sl.line_amount - COALESCE(sl.allocated_discount, 0)) AS base_net_amt, ot.unalloc_discount,
      CASE WHEN ot.unalloc_discount > 0 AND ot.unalloc_pos_sum > 0 THEN SUM(CASE WHEN sl.allocated_discount IS NULL AND sl.line_amount > 0 THEN sl.line_amount ELSE 0 END)
           WHEN ot.unalloc_discount > 0 AND ot.unalloc_abs_sum > 0 THEN SUM(CASE WHEN sl.allocated_discount IS NULL THEN ABS(sl.line_amount) ELSE 0 END)
           WHEN ot.unalloc_discount > 0 AND ot.unalloc_line_count > 0 THEN (COUNT(*) FILTER (WHERE sl.allocated_discount IS NULL))::numeric ELSE 0::numeric END AS alloc_weight,
      CASE WHEN ot.unalloc_discount > 0 AND ot.unalloc_pos_sum > 0 THEN ot.unalloc_pos_sum
           WHEN ot.unalloc_discount > 0 AND ot.unalloc_abs_sum > 0 THEN ot.unalloc_abs_sum
           WHEN ot.unalloc_discount > 0 AND ot.unalloc_line_count > 0 THEN ot.unalloc_line_count::numeric ELSE 0::numeric END AS alloc_total
    FROM sales_order_totals ot JOIN naijue_erp.sales_line sl ON sl.sales_id = ot.sales_id AND sl.is_current = true
    JOIN naijue_erp.sku s ON s.id = sl.sku_id
    LEFT JOIN naijue_erp.sales_line_cost_snapshot snap ON snap.sales_line_id = sl.id AND snap.unit_cost IS NOT NULL AND snap.cost_source IS DISTINCT FROM 'MISSING'
    GROUP BY ot.sales_id, ot.hall_id, ot.business_date, ot.unalloc_discount, ot.unalloc_pos_sum, ot.unalloc_abs_sum, ot.unalloc_line_count, s.product_id, s.id
  ),
  sales_net_lines AS (
    SELECT business_date, hall_id, product_id, sku_id, sales_id, quantity, has_non_gift, snapshot_cost, fallback_qty, needs_fallback,
      base_net_amt - CASE WHEN unalloc_discount > 0 AND alloc_total > 0 THEN
        div(SUM(alloc_weight) OVER (PARTITION BY sales_id ORDER BY product_id, sku_id ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) * unalloc_discount * 200 + alloc_total, 2 * alloc_total) * 0.01::numeric
        - div((SUM(alloc_weight) OVER (PARTITION BY sales_id ORDER BY product_id, sku_id ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) - alloc_weight) * unalloc_discount * 200 + alloc_total, 2 * alloc_total) * 0.01::numeric
      ELSE 0 END AS net_line_amt
    FROM sales_prod_raw
  ),
  classified AS (
    SELECT sn.*, w.name LIKE '%特卖%' AS outlet,
      COALESCE((sh.customer_id = h.default_customer_id OR c.name LIKE '%零售%' OR c.code LIKE 'AC-05-%')
        AND NOT (sh.stock_basis = 'CUTOFF_HISTORY' AND NOT EXISTS (SELECT 1 FROM naijue_erp.sales_settlement ss WHERE ss.sales_id = sh.id)), false) AS retail
    FROM sales_net_lines sn JOIN naijue_erp.sales_header sh ON sh.id = sn.sales_id
    JOIN naijue_erp.hall h ON h.id = sn.hall_id JOIN naijue_erp.customer c ON c.id = sh.customer_id JOIN naijue_erp.warehouse w ON w.id = sh.warehouse_id
  )
  SELECT business_date, hall_id, sku_id, product_id,
    SUM(quantity) FILTER (WHERE NOT outlet), SUM(quantity) FILTER (WHERE NOT outlet AND has_non_gift),
    COALESCE(SUM(quantity) FILTER (WHERE outlet), 0), COALESCE(SUM(quantity) FILTER (WHERE NOT outlet AND retail), 0),
    COALESCE(SUM(net_line_amt * 100) FILTER (WHERE NOT outlet AND retail), 0),
    COALESCE(SUM(net_line_amt * 100) FILTER (WHERE NOT outlet), 0),
    SUM((net_line_amt - COALESCE(snapshot_cost, 0)) * 100) FILTER (WHERE NOT outlet),
    COALESCE(SUM(fallback_qty) FILTER (WHERE NOT outlet), 0), COALESCE(BOOL_OR(needs_fallback) FILTER (WHERE NOT outlet), false)
  FROM classified GROUP BY business_date, hall_id, sku_id, product_id
  ON CONFLICT (business_date, hall_id, sku_id) DO UPDATE SET product_id = EXCLUDED.product_id, sold = EXCLUDED.sold, regular_non_gift_sold = EXCLUDED.regular_non_gift_sold, outlet_sold = EXCLUDED.outlet_sold, retail_sold = EXCLUDED.retail_sold, retail_cents = EXCLUDED.retail_cents, revenue_cents = EXCLUDED.revenue_cents, before_fallback_cents = EXCLUDED.before_fallback_cents, fallback_qty = EXCLUDED.fallback_qty, needs_fallback = EXCLUDED.needs_fallback;
  IF NOT v_all AND p_touch THEN
    FOR v_pid IN SELECT DISTINCT u FROM (SELECT unnest(COALESCE(v_pids, ARRAY[]::uuid[])) AS u UNION SELECT product_id FROM naijue_erp.hall_sku_daily_sales_summary WHERE business_date = p_date AND hall_id = p_hall_id) s WHERE u IS NOT NULL ORDER BY 1 LOOP
      PERFORM naijue_erp.touch_merchandise_state(v_pid::text);
    END LOOP;
  END IF;
END; $$;
ALTER FUNCTION naijue_erp.recompute_hall_day_sales_summary(date, uuid, boolean) OWNER TO erp35_owner_20261110_r3;
REVOKE ALL ON FUNCTION naijue_erp.recompute_hall_day_sales_summary(date, uuid, boolean) FROM PUBLIC;

CREATE OR REPLACE FUNCTION naijue_erp.recompute_finance_party_daily_summary(p_kind text DEFAULT NULL, p_id uuid DEFAULT NULL) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'naijue_erp' AS $$
DECLARE v_all boolean := (p_kind IS NULL AND p_id IS NULL);
BEGIN
  IF NOT v_all AND (p_id IS NULL OR p_kind NOT IN ('CUSTOMER', 'SUPPLIER')) THEN RETURN; END IF;
  IF v_all THEN LOCK TABLE naijue_erp.finance_party_daily_summary IN SHARE ROW EXCLUSIVE MODE;
  ELSE LOCK TABLE naijue_erp.finance_party_daily_summary IN ROW EXCLUSIVE MODE; PERFORM pg_advisory_xact_lock(hashtextextended('naijue:party-daily:' || p_kind || ':' || p_id::text, 0)); END IF;
  DELETE FROM naijue_erp.finance_party_daily_summary WHERE v_all OR (party_kind = p_kind AND party_id = p_id);
  INSERT INTO naijue_erp.finance_party_daily_summary (party_kind, party_id, business_date, is_opening, net_delta, tx_count)
  WITH m AS (
    SELECT op.party_kind, op.party_id, op.opening_date AS business_date, true AS is_opening, op.net_receivable::numeric(18,2) AS net_delta
    FROM naijue_erp.finance_opening_party op WHERE v_all OR (op.party_kind = p_kind AND op.party_id = p_id)
    UNION ALL
    SELECT 'SUPPLIER', b.supplier_id, b.business_date, false, (-(b.payable_amount - b.cash_paid_amount))::numeric(18,2)
    FROM naijue_erp.finance_purchase_ap_bridge b WHERE (v_all OR (p_kind = 'SUPPLIER' AND b.supplier_id = p_id)) AND b.status = 'APPROVED' AND (b.payable_amount <> 0 OR b.cash_paid_amount <> 0)
      AND NOT EXISTS (SELECT 1 FROM naijue_erp.purchase_header ph WHERE ph.number = b.number AND ph.supplier_id = b.supplier_id AND (ph.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch ib WHERE ib.id = ph.import_batch_id AND ib.status = 'IMPORTED')))
    UNION ALL
    SELECT 'SUPPLIER', ph.supplier_id, ph.business_date, false, (-(ph.total_amount - CASE WHEN ph.rn = 1 THEN COALESCE(ph.bridge_cash, 0) ELSE 0 END))::numeric(18,2)
    FROM (
      SELECT ph.supplier_id, ph.business_date, ph.total_amount, b.cash_paid_amount AS bridge_cash,
        ROW_NUMBER() OVER (PARTITION BY ph.number, ph.supplier_id ORDER BY ph.created_at ASC NULLS LAST, ph.id ASC) AS rn
      FROM naijue_erp.purchase_header ph LEFT JOIN naijue_erp.finance_purchase_ap_bridge b ON b.number = ph.number AND b.supplier_id = ph.supplier_id AND b.status = 'APPROVED'
      WHERE (v_all OR (p_kind = 'SUPPLIER' AND ph.supplier_id = p_id)) AND ph.status = 'APPROVED' AND (ph.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch ib WHERE ib.id = ph.import_batch_id AND ib.status = 'IMPORTED'))
    ) ph WHERE ph.total_amount <> 0 OR (ph.rn = 1 AND COALESCE(ph.bridge_cash, 0) <> 0)
    UNION ALL
    SELECT 'CUSTOMER', h.customer_id, h.business_date, false, (h.net_due - COALESCE((SELECT SUM(CASE WHEN ss.direction = 'REFUND' THEN -ss.amount ELSE ss.amount END) FROM naijue_erp.sales_settlement ss WHERE ss.sales_id = h.id), 0))::numeric(18,2)
    FROM naijue_erp.sales_header h WHERE (v_all OR (p_kind = 'CUSTOMER' AND h.customer_id = p_id)) AND h.status = 'APPROVED'
      AND (h.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch ib WHERE ib.id = h.import_batch_id AND ib.status = 'IMPORTED'))
      AND (h.net_due <> 0 OR EXISTS (SELECT 1 FROM naijue_erp.sales_settlement ss WHERE ss.sales_id = h.id AND ss.amount <> 0))
    UNION ALL
    SELECT d.party_kind, d.party_id, d.business_date, false, (CASE d.doc_kind
      WHEN 'PAYMENT' THEN (d.total_amount + d.discount_amount) WHEN 'RECEIPT' THEN -(d.total_amount + d.discount_amount)
      WHEN 'PARTY_ADJUST' THEN CASE WHEN d.adjust_direction IN ('RECEIVABLE_UP', 'PAYABLE_DOWN') THEN d.total_amount ELSE -d.total_amount END
      WHEN 'EXPENSE' THEN -(d.total_amount - COALESCE((SELECT SUM(fs.amount) FROM naijue_erp.finance_document_settlement fs WHERE fs.document_id = d.id), 0))
      ELSE 0 END)::numeric(18,2)
    FROM naijue_erp.finance_document d WHERE d.status = 'APPROVED' AND d.party_id IS NOT NULL AND (v_all OR (d.party_kind = p_kind AND d.party_id = p_id)) AND d.doc_kind IN ('PAYMENT', 'RECEIPT', 'PARTY_ADJUST', 'EXPENSE')
  )
  SELECT party_kind, party_id, business_date, is_opening, COALESCE(SUM(net_delta), 0), COUNT(*)::int FROM m GROUP BY party_kind, party_id, business_date, is_opening
  ON CONFLICT (party_kind, party_id, business_date, is_opening) DO UPDATE SET net_delta = EXCLUDED.net_delta, tx_count = EXCLUDED.tx_count;
END; $$;
ALTER FUNCTION naijue_erp.recompute_finance_party_daily_summary(text, uuid) OWNER TO erp35_owner_20261110_r3;
REVOKE ALL ON FUNCTION naijue_erp.recompute_finance_party_daily_summary(text, uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION naijue_erp.recompute_finance_fund_day_summary(p_acc uuid DEFAULT NULL, p_date date DEFAULT NULL) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'naijue_erp' AS $$
DECLARE v_all boolean := (p_acc IS NULL AND p_date IS NULL);
BEGIN
  IF NOT v_all AND (p_acc IS NULL OR p_date IS NULL) THEN RETURN; END IF;
  IF v_all THEN LOCK TABLE naijue_erp.finance_fund_daily_summary IN SHARE ROW EXCLUSIVE MODE;
  ELSE LOCK TABLE naijue_erp.finance_fund_daily_summary IN ROW EXCLUSIVE MODE; PERFORM pg_advisory_xact_lock(hashtextextended('naijue:fund-day:' || p_acc::text || ':' || p_date::text, 0)); END IF;
  DELETE FROM naijue_erp.finance_fund_daily_summary WHERE v_all OR (account_id = p_acc AND business_date = p_date);
  INSERT INTO naijue_erp.finance_fund_daily_summary (account_id, business_date, is_opening, inflow, outflow, net_delta, tx_count)
  WITH m AS (
    SELECT f.payment_account_id AS account_id, f.opening_date AS business_date, true AS is_opening, f.amount::numeric(18,2) AS delta
    FROM naijue_erp.finance_opening_fund f WHERE v_all OR (f.payment_account_id = p_acc AND f.opening_date = p_date)
    UNION ALL
    SELECT ss.payment_account_id, h.business_date, false, CASE WHEN ss.direction = 'REFUND' THEN -ss.amount ELSE ss.amount END::numeric(18,2)
    FROM naijue_erp.sales_settlement ss JOIN naijue_erp.sales_header h ON h.id = ss.sales_id
    WHERE (v_all OR (ss.payment_account_id = p_acc AND h.business_date = p_date)) AND h.status = 'APPROVED' AND ss.amount > 0
      AND (h.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch ib WHERE ib.id = h.import_batch_id AND ib.status = 'IMPORTED'))
    UNION ALL
    SELECT b.payment_account_id, b.business_date, false, (-b.cash_paid_amount)::numeric(18,2) FROM naijue_erp.finance_purchase_ap_bridge b
    WHERE (v_all OR (b.payment_account_id = p_acc AND b.business_date = p_date)) AND b.status = 'APPROVED' AND b.payment_account_id IS NOT NULL AND b.cash_paid_amount <> 0
      AND (NOT EXISTS (SELECT 1 FROM naijue_erp.purchase_header ph WHERE ph.number = b.number AND ph.supplier_id = b.supplier_id AND (ph.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch ib WHERE ib.id = ph.import_batch_id AND ib.status = 'IMPORTED')))
        OR EXISTS (SELECT 1 FROM naijue_erp.purchase_header ph WHERE ph.number = b.number AND ph.supplier_id = b.supplier_id AND ph.status = 'APPROVED' AND (ph.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch ib WHERE ib.id = ph.import_batch_id AND ib.status = 'IMPORTED'))))
    UNION ALL
    SELECT fs.payment_account_id, d.business_date, false, CASE WHEN d.doc_kind IN ('RECEIPT', 'OTHER_INCOME') THEN fs.amount ELSE -fs.amount END::numeric(18,2)
    FROM naijue_erp.finance_document_settlement fs JOIN naijue_erp.finance_document d ON d.id = fs.document_id
    WHERE (v_all OR (fs.payment_account_id = p_acc AND d.business_date = p_date)) AND d.status = 'APPROVED' AND d.doc_kind IN ('PAYMENT', 'RECEIPT', 'EXPENSE', 'OTHER_INCOME')
    UNION ALL
    SELECT d.from_account_id, d.business_date, false, (-d.total_amount)::numeric(18,2) FROM naijue_erp.finance_document d WHERE (v_all OR (d.from_account_id = p_acc AND d.business_date = p_date)) AND d.status = 'APPROVED' AND d.doc_kind = 'ACCOUNT_TRANSFER'
    UNION ALL
    SELECT d.to_account_id, d.business_date, false, d.total_amount::numeric(18,2) FROM naijue_erp.finance_document d WHERE (v_all OR (d.to_account_id = p_acc AND d.business_date = p_date)) AND d.status = 'APPROVED' AND d.doc_kind = 'ACCOUNT_TRANSFER'
  )
  SELECT account_id, business_date, is_opening, COALESCE(SUM(GREATEST(delta, 0)), 0), COALESCE(SUM(GREATEST(-delta, 0)), 0), COALESCE(SUM(delta), 0), COUNT(*)::int
  FROM m GROUP BY account_id, business_date, is_opening
  ON CONFLICT (account_id, business_date, is_opening) DO UPDATE SET inflow = EXCLUDED.inflow, outflow = EXCLUDED.outflow, net_delta = EXCLUDED.net_delta, tx_count = EXCLUDED.tx_count;
END; $$;
ALTER FUNCTION naijue_erp.recompute_finance_fund_day_summary(uuid, date) OWNER TO erp35_owner_20261110_r3;
REVOKE ALL ON FUNCTION naijue_erp.recompute_finance_fund_day_summary(uuid, date) FROM PUBLIC;

CREATE OR REPLACE FUNCTION naijue_erp.rebuild_perf_100x_v2_summaries() RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'naijue_erp' AS $$
DECLARE v_bid uuid := naijue_erp.baseline_zero_scope_batch_id();
BEGIN
  DELETE FROM naijue_erp.merchandise_state_touch WHERE pg_catalog.starts_with(scope_key, 'EXPLICIT_KEY:');
  IF v_bid IS NOT NULL AND naijue_erp.standard_business_ready() THEN
    INSERT INTO naijue_erp.merchandise_state_touch (scope_key, xid)
    WITH bal_keys AS MATERIALIZED (
      SELECT naijue_erp.standard_inventory_key_id(warehouse_id, sku_id) AS kid FROM naijue_erp.inventory_balance
    )
    SELECT 'EXPLICIT_KEY:' || ir.target_id::text, pg_current_xact_id()
    FROM naijue_erp.import_record ir LEFT JOIN bal_keys bk ON bk.kid = ir.target_id
    WHERE ir.import_batch_id = v_bid AND ir.target_type = 'INVENTORY_KEY' AND ir.status = 'IMPORTED' AND bk.kid IS NULL
    ON CONFLICT (scope_key) DO UPDATE SET xid = pg_current_xact_id();
  END IF;
  PERFORM naijue_erp.refresh_warehouse_zero_admission(NULL);
  PERFORM naijue_erp.refresh_sku_zero_admission(NULL);
  PERFORM naijue_erp.recompute_product_hall_arrival(NULL, NULL);
  PERFORM naijue_erp.recompute_hall_day_sales_summary(NULL, NULL);
  PERFORM naijue_erp.recompute_finance_party_daily_summary(NULL, NULL);
  PERFORM naijue_erp.recompute_finance_fund_day_summary(NULL, NULL);
  PERFORM naijue_erp.touch_merchandise_state('META');
END; $$;
ALTER FUNCTION naijue_erp.rebuild_perf_100x_v2_summaries() OWNER TO erp35_owner_20261110_r3;
REVOKE ALL ON FUNCTION naijue_erp.rebuild_perf_100x_v2_summaries() FROM PUBLIC;

CREATE OR REPLACE FUNCTION naijue_erp.enqueue_perf_v2_dirty(p_kind text, p_k1 text DEFAULT '', p_k2 text DEFAULT '') RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'naijue_erp' AS $$
DECLARE v_cur jsonb; v_key text;
BEGIN
  IF p_kind IS NULL THEN RETURN; END IF;
  v_cur := COALESCE(NULLIF(current_setting('naijue.perf_v2_q', true), ''), '{}')::jsonb;
  v_key := p_kind || ':' || COALESCE(p_k1, '') || ':' || COALESCE(p_k2, '');
  IF NOT (v_cur ? v_key) THEN
    PERFORM set_config('naijue.perf_v2_q', (v_cur || jsonb_build_object(v_key, jsonb_build_array(p_kind, COALESCE(p_k1, ''), COALESCE(p_k2, ''))))::text, true);
  END IF;
END; $$;
ALTER FUNCTION naijue_erp.enqueue_perf_v2_dirty(text, text, text) OWNER TO erp35_owner_20261110_r3;
REVOKE ALL ON FUNCTION naijue_erp.enqueue_perf_v2_dirty(text, text, text) FROM PUBLIC;

CREATE OR REPLACE FUNCTION naijue_erp.trg_perf_v2_flush() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'naijue_erp' AS $$
DECLARE
  v_raw text := current_setting('naijue.perf_v2_q', true);
  v_q jsonb; v_uuids uuid[]; v_touches text[] := ARRAY[]::text[]; v_pid uuid; v_kid uuid; r record;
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
    FOR r IN SELECT (value->>1)::uuid AS pid, (value->>2)::uuid AS hid FROM jsonb_each(v_q) WHERE value->>0 = 'ARRIVAL' ORDER BY 1, 2 LOOP
      PERFORM naijue_erp.recompute_product_hall_arrival(r.pid, r.hid, false);
      v_touches := array_append(v_touches, r.pid::text);
    END LOOP;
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

CREATE OR REPLACE FUNCTION naijue_erp.trg_perf_v2_master_sync() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'naijue_erp' AS $$
DECLARE v_old jsonb := '{}'::jsonb; v_new jsonb := '{}'::jsonb; v_pid uuid; r record;
BEGIN
  IF TG_OP IN ('DELETE', 'UPDATE') THEN v_old := to_jsonb(OLD); END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') THEN v_new := to_jsonb(NEW); END IF;
  IF TG_TABLE_NAME = 'operation_receipt' THEN
    IF v_new->>'status' = 'COMMITTED' AND (v_old->>'status') IS DISTINCT FROM 'COMMITTED' THEN
      IF v_new->>'target_type' = 'IMPORT' AND v_new->>'action' = 'IMPORT_PUBLISH' THEN PERFORM naijue_erp.enqueue_perf_v2_dirty('REBUILD');
      ELSIF v_new->>'target_type' = 'WAREHOUSE' THEN PERFORM naijue_erp.enqueue_perf_v2_dirty('WH_ADM', v_new->>'target_id'); PERFORM naijue_erp.enqueue_perf_v2_dirty('TOUCH', 'META');
      ELSIF v_new->>'target_type' = 'PRODUCT' THEN
        FOR r IN SELECT id FROM naijue_erp.sku WHERE created_operation_id = (v_new->>'id')::uuid LOOP PERFORM naijue_erp.enqueue_perf_v2_dirty('SKU_ADM', r.id::text); END LOOP;
        PERFORM naijue_erp.enqueue_perf_v2_dirty('TOUCH', v_new->>'target_id');
      END IF;
    END IF;
    RETURN NULL;
  END IF;
  IF TG_TABLE_NAME <> 'import_batch' AND NOT naijue_erp.standard_business_ready() THEN RETURN NULL; END IF;
  IF TG_TABLE_NAME = 'warehouse' THEN
    IF (v_new->>'id') IS NOT NULL THEN PERFORM naijue_erp.enqueue_perf_v2_dirty('WH_ADM', v_new->>'id'); END IF;
    IF TG_OP = 'UPDATE' AND ((v_old->>'name') IS DISTINCT FROM (v_new->>'name') OR (v_old->>'hall_id') IS DISTINCT FROM (v_new->>'hall_id')) THEN
      FOR r IN SELECT DISTINCT business_date, hall_id FROM naijue_erp.sales_header WHERE warehouse_id IN ((v_old->>'id')::uuid, (v_new->>'id')::uuid) AND status = 'APPROVED' AND hall_id IS NOT NULL LOOP PERFORM naijue_erp.enqueue_perf_v2_dirty('HALL_SALES', r.business_date::text, r.hall_id::text); END LOOP;
      PERFORM naijue_erp.enqueue_perf_v2_dirty('ARRIVAL_ALL');
    END IF;
    PERFORM naijue_erp.enqueue_perf_v2_dirty('TOUCH', 'META');
  ELSIF TG_TABLE_NAME = 'sku' THEN
    IF (v_new->>'id') IS NOT NULL THEN PERFORM naijue_erp.enqueue_perf_v2_dirty('SKU_ADM', v_new->>'id'); PERFORM naijue_erp.enqueue_perf_v2_dirty('TOUCH', v_new->>'product_id'); END IF;
    IF (v_old->>'product_id') IS NOT NULL AND (v_old->>'product_id') IS DISTINCT FROM (v_new->>'product_id') THEN PERFORM naijue_erp.enqueue_perf_v2_dirty('TOUCH', v_old->>'product_id'); END IF;
  ELSIF TG_TABLE_NAME = 'product' THEN
    IF TG_OP = 'UPDATE' AND (v_old->>'size_group_id') IS DISTINCT FROM (v_new->>'size_group_id') THEN
      FOR r IN SELECT id FROM naijue_erp.sku WHERE product_id = (v_new->>'id')::uuid LOOP PERFORM naijue_erp.enqueue_perf_v2_dirty('SKU_ADM', r.id::text); END LOOP;
    END IF;
    PERFORM naijue_erp.enqueue_perf_v2_dirty('TOUCH', COALESCE(v_new->>'id', v_old->>'id'));
  ELSIF TG_TABLE_NAME = 'size_group_member' THEN
    FOR r IN SELECT s.id FROM naijue_erp.sku s JOIN naijue_erp.product p ON p.id = s.product_id WHERE p.size_group_id IN ((v_new->>'size_group_id')::uuid, (v_old->>'size_group_id')::uuid) LOOP PERFORM naijue_erp.enqueue_perf_v2_dirty('SKU_ADM', r.id::text); END LOOP;
    PERFORM naijue_erp.enqueue_perf_v2_dirty('TOUCH', 'META');
  ELSIF TG_TABLE_NAME = 'inventory_balance' THEN
    IF TG_OP IN ('INSERT', 'DELETE') THEN
      PERFORM naijue_erp.enqueue_perf_v2_dirty('EXPLICIT_CHK', COALESCE(v_new->>'warehouse_id', v_old->>'warehouse_id'), COALESCE(v_new->>'sku_id', v_old->>'sku_id'));
    END IF;
    SELECT product_id INTO v_pid FROM naijue_erp.sku WHERE id = COALESCE((v_new->>'sku_id')::uuid, (v_old->>'sku_id')::uuid);
    IF v_pid IS NOT NULL THEN PERFORM naijue_erp.enqueue_perf_v2_dirty('TOUCH', v_pid::text); END IF;
  ELSIF TG_TABLE_NAME = 'import_record' THEN
    IF v_new->>'target_type' = 'INVENTORY_KEY' AND v_new->>'status' = 'IMPORTED' THEN PERFORM naijue_erp.enqueue_perf_v2_dirty('REBUILD'); END IF;
  ELSIF TG_TABLE_NAME = 'product_cost_state' THEN
    PERFORM naijue_erp.enqueue_perf_v2_dirty('TOUCH', COALESCE(v_new->>'product_id', v_old->>'product_id'));
  ELSIF TG_TABLE_NAME = 'hall' THEN
    IF TG_OP = 'UPDATE' AND (v_old->>'default_customer_id') IS DISTINCT FROM (v_new->>'default_customer_id') THEN
      FOR r IN SELECT DISTINCT business_date FROM naijue_erp.sales_header WHERE hall_id = (v_new->>'id')::uuid AND status = 'APPROVED' LOOP PERFORM naijue_erp.enqueue_perf_v2_dirty('HALL_SALES', r.business_date::text, v_new->>'id'); END LOOP;
    END IF;
    PERFORM naijue_erp.enqueue_perf_v2_dirty('TOUCH', 'META');
  ELSIF TG_TABLE_NAME = 'customer' THEN
    IF TG_OP = 'UPDATE' AND ((v_old->>'name') IS DISTINCT FROM (v_new->>'name') OR (v_old->>'code') IS DISTINCT FROM (v_new->>'code')) THEN
      FOR r IN SELECT DISTINCT business_date, hall_id FROM naijue_erp.sales_header WHERE customer_id = (v_new->>'id')::uuid AND status = 'APPROVED' AND hall_id IS NOT NULL LOOP PERFORM naijue_erp.enqueue_perf_v2_dirty('HALL_SALES', r.business_date::text, r.hall_id::text); END LOOP;
    END IF;
    PERFORM naijue_erp.enqueue_perf_v2_dirty('TOUCH', 'META');
  ELSIF TG_TABLE_NAME = 'import_batch' THEN
    IF v_new->>'status' = 'IMPORTED' AND (v_old->>'status') IS DISTINCT FROM 'IMPORTED' THEN PERFORM naijue_erp.enqueue_perf_v2_dirty('REBUILD'); END IF;
  ELSE
    PERFORM naijue_erp.enqueue_perf_v2_dirty('TOUCH', 'META');
  END IF;
  RETURN NULL;
END; $$;
ALTER FUNCTION naijue_erp.trg_perf_v2_master_sync() OWNER TO erp35_owner_20261110_r3;
REVOKE ALL ON FUNCTION naijue_erp.trg_perf_v2_master_sync() FROM PUBLIC;

CREATE OR REPLACE FUNCTION naijue_erp.trg_perf_v2_doc_sync() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'naijue_erp' AS $$
DECLARE v_old jsonb := '{}'::jsonb; v_new jsonb := '{}'::jsonb; v_bdate date; v_hid uuid; v_cid uuid; v_pkind text; v_status text; r record;
BEGIN
  IF NOT naijue_erp.standard_business_ready() THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  IF TG_OP IN ('DELETE', 'UPDATE') THEN v_old := to_jsonb(OLD); END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') THEN v_new := to_jsonb(NEW); END IF;
  IF TG_TABLE_NAME = 'sales_header' THEN
    IF (v_old->>'status') = 'APPROVED' OR (v_new->>'status') = 'APPROVED' THEN
      FOR r IN SELECT DISTINCT d, h FROM (VALUES (v_old->>'business_date', v_old->>'hall_id'), (v_new->>'business_date', v_new->>'hall_id')) v(d, h) WHERE d IS NOT NULL AND h IS NOT NULL LOOP PERFORM naijue_erp.enqueue_perf_v2_dirty('HALL_SALES', r.d, r.h); END LOOP;
      FOR r IN SELECT DISTINCT cid FROM (VALUES (v_old->>'customer_id'), (v_new->>'customer_id')) v(cid) WHERE cid IS NOT NULL LOOP PERFORM naijue_erp.enqueue_perf_v2_dirty('PARTY_DAILY', 'CUSTOMER', r.cid); END LOOP;
      FOR r IN SELECT DISTINCT s.product_id::text AS pid, v.hid FROM (VALUES ((v_old->>'id')::uuid, v_old->>'hall_id'), ((v_new->>'id')::uuid, v_new->>'hall_id')) v(sid, hid) JOIN naijue_erp.sales_line sl ON sl.sales_id = v.sid JOIN naijue_erp.sku s ON s.id = sl.sku_id WHERE v.sid IS NOT NULL AND v.hid IS NOT NULL LOOP PERFORM naijue_erp.enqueue_perf_v2_dirty('ARRIVAL', r.pid, r.hid); END LOOP;
      FOR r IN SELECT DISTINCT ss.payment_account_id::text AS aid, v.d FROM (VALUES ((v_old->>'id')::uuid, v_old->>'business_date'), ((v_new->>'id')::uuid, v_new->>'business_date')) v(sid, d) JOIN naijue_erp.sales_settlement ss ON ss.sales_id = v.sid WHERE v.sid IS NOT NULL AND v.d IS NOT NULL LOOP PERFORM naijue_erp.enqueue_perf_v2_dirty('FUND_DAILY', r.aid, r.d); END LOOP;
    END IF;
  ELSIF TG_TABLE_NAME = 'sales_line' THEN
    SELECT business_date, hall_id INTO v_bdate, v_hid FROM naijue_erp.sales_header WHERE id = COALESCE((v_new->>'sales_id')::uuid, (v_old->>'sales_id')::uuid) AND status = 'APPROVED';
    IF v_bdate IS NOT NULL AND v_hid IS NOT NULL THEN
      PERFORM naijue_erp.enqueue_perf_v2_dirty('HALL_SALES', v_bdate::text, v_hid::text);
      FOR r IN SELECT DISTINCT s.product_id::text AS pid FROM naijue_erp.sku s WHERE s.id IN ((v_old->>'sku_id')::uuid, (v_new->>'sku_id')::uuid) LOOP PERFORM naijue_erp.enqueue_perf_v2_dirty('ARRIVAL', r.pid, v_hid::text); END LOOP;
    END IF;
  ELSIF TG_TABLE_NAME = 'sales_line_cost_snapshot' THEN
    SELECT sh.business_date, sh.hall_id INTO v_bdate, v_hid FROM naijue_erp.sales_line sl JOIN naijue_erp.sales_header sh ON sh.id = sl.sales_id WHERE sl.id = COALESCE((v_new->>'sales_line_id')::uuid, (v_old->>'sales_line_id')::uuid) AND sh.status = 'APPROVED';
    IF v_bdate IS NOT NULL AND v_hid IS NOT NULL THEN PERFORM naijue_erp.enqueue_perf_v2_dirty('HALL_SALES', v_bdate::text, v_hid::text); END IF;
  ELSIF TG_TABLE_NAME = 'sales_settlement' THEN
    SELECT business_date, hall_id, customer_id INTO v_bdate, v_hid, v_cid FROM naijue_erp.sales_header WHERE id = COALESCE((v_new->>'sales_id')::uuid, (v_old->>'sales_id')::uuid) AND status = 'APPROVED';
    IF v_bdate IS NOT NULL THEN
      IF v_hid IS NOT NULL THEN PERFORM naijue_erp.enqueue_perf_v2_dirty('HALL_SALES', v_bdate::text, v_hid::text); END IF;
      IF v_cid IS NOT NULL THEN PERFORM naijue_erp.enqueue_perf_v2_dirty('PARTY_DAILY', 'CUSTOMER', v_cid::text); END IF;
      FOR r IN SELECT DISTINCT aid FROM (VALUES (v_old->>'payment_account_id'), (v_new->>'payment_account_id')) v(aid) WHERE aid IS NOT NULL LOOP PERFORM naijue_erp.enqueue_perf_v2_dirty('FUND_DAILY', r.aid, v_bdate::text); END LOOP;
    END IF;
  ELSIF TG_TABLE_NAME = 'transfer_header' THEN
    IF (v_old->>'status') = 'APPROVED' OR (v_new->>'status') = 'APPROVED' THEN
      FOR r IN SELECT DISTINCT s.product_id::text AS pid, w.hall_id::text AS hid FROM (VALUES ((v_old->>'id')::uuid, (v_old->>'to_warehouse_id')::uuid), ((v_new->>'id')::uuid, (v_new->>'to_warehouse_id')::uuid)) v(tid, wid) JOIN naijue_erp.warehouse w ON w.id = v.wid JOIN naijue_erp.transfer_line tl ON tl.transfer_id = v.tid JOIN naijue_erp.sku s ON s.id = tl.sku_id WHERE v.tid IS NOT NULL LOOP PERFORM naijue_erp.enqueue_perf_v2_dirty('ARRIVAL', r.pid, r.hid); END LOOP;
    END IF;
  ELSIF TG_TABLE_NAME = 'transfer_line' THEN
    SELECT w.hall_id INTO v_hid FROM naijue_erp.transfer_header th JOIN naijue_erp.warehouse w ON w.id = th.to_warehouse_id WHERE th.id = COALESCE((v_new->>'transfer_id')::uuid, (v_old->>'transfer_id')::uuid) AND th.status = 'APPROVED';
    IF v_hid IS NOT NULL THEN
      FOR r IN SELECT DISTINCT s.product_id::text AS pid FROM naijue_erp.sku s WHERE s.id IN ((v_old->>'sku_id')::uuid, (v_new->>'sku_id')::uuid) LOOP PERFORM naijue_erp.enqueue_perf_v2_dirty('ARRIVAL', r.pid, v_hid::text); END LOOP;
    END IF;
  ELSIF TG_TABLE_NAME = 'purchase_header' THEN
    FOR r IN SELECT DISTINCT sid FROM (VALUES (v_old->>'supplier_id'), (v_new->>'supplier_id')) v(sid) WHERE sid IS NOT NULL LOOP PERFORM naijue_erp.enqueue_perf_v2_dirty('PARTY_DAILY', 'SUPPLIER', r.sid); END LOOP;
    FOR r IN SELECT DISTINCT b.payment_account_id::text AS aid, b.business_date::text AS d FROM (VALUES ((v_old->>'supplier_id')::uuid, v_old->>'number'), ((v_new->>'supplier_id')::uuid, v_new->>'number')) v(sid, num) JOIN naijue_erp.finance_purchase_ap_bridge b ON b.supplier_id = v.sid AND b.number = v.num WHERE v.sid IS NOT NULL AND b.payment_account_id IS NOT NULL LOOP PERFORM naijue_erp.enqueue_perf_v2_dirty('FUND_DAILY', r.aid, r.d); END LOOP;
    IF (v_old->>'status') = 'APPROVED' OR (v_new->>'status') = 'APPROVED' THEN
      FOR r IN SELECT DISTINCT s.product_id::text AS pid, w.hall_id::text AS hid FROM (VALUES ((v_old->>'id')::uuid, (v_old->>'warehouse_id')::uuid), ((v_new->>'id')::uuid, (v_new->>'warehouse_id')::uuid)) v(pid, wid) JOIN naijue_erp.warehouse w ON w.id = v.wid JOIN naijue_erp.purchase_line pl ON pl.purchase_id = v.pid JOIN naijue_erp.sku s ON s.id = pl.sku_id WHERE v.pid IS NOT NULL LOOP PERFORM naijue_erp.enqueue_perf_v2_dirty('ARRIVAL', r.pid, r.hid); END LOOP;
    END IF;
  ELSIF TG_TABLE_NAME = 'purchase_line' THEN
    SELECT w.hall_id INTO v_hid FROM naijue_erp.purchase_header ph JOIN naijue_erp.warehouse w ON w.id = ph.warehouse_id WHERE ph.id = COALESCE((v_new->>'purchase_id')::uuid, (v_old->>'purchase_id')::uuid) AND ph.status = 'APPROVED';
    IF v_hid IS NOT NULL THEN
      FOR r IN SELECT DISTINCT s.product_id::text AS pid FROM naijue_erp.sku s WHERE s.id IN ((v_old->>'sku_id')::uuid, (v_new->>'sku_id')::uuid) LOOP PERFORM naijue_erp.enqueue_perf_v2_dirty('ARRIVAL', r.pid, v_hid::text); END LOOP;
    END IF;
  ELSIF TG_TABLE_NAME = 'finance_opening_party' THEN
    FOR r IN SELECT DISTINCT pk, pid FROM (VALUES (v_old->>'party_kind', v_old->>'party_id'), (v_new->>'party_kind', v_new->>'party_id')) v(pk, pid) WHERE pk IS NOT NULL AND pid IS NOT NULL LOOP PERFORM naijue_erp.enqueue_perf_v2_dirty('PARTY_DAILY', r.pk, r.pid); END LOOP;
  ELSIF TG_TABLE_NAME = 'finance_opening_fund' THEN
    FOR r IN SELECT DISTINCT aid, d FROM (VALUES (v_old->>'payment_account_id', v_old->>'opening_date'), (v_new->>'payment_account_id', v_new->>'opening_date')) v(aid, d) WHERE aid IS NOT NULL AND d IS NOT NULL LOOP PERFORM naijue_erp.enqueue_perf_v2_dirty('FUND_DAILY', r.aid, r.d); END LOOP;
  ELSIF TG_TABLE_NAME = 'finance_purchase_ap_bridge' THEN
    FOR r IN SELECT DISTINCT sid FROM (VALUES (v_old->>'supplier_id'), (v_new->>'supplier_id')) v(sid) WHERE sid IS NOT NULL LOOP PERFORM naijue_erp.enqueue_perf_v2_dirty('PARTY_DAILY', 'SUPPLIER', r.sid); END LOOP;
    FOR r IN SELECT DISTINCT aid, d FROM (VALUES (v_old->>'payment_account_id', v_old->>'business_date'), (v_new->>'payment_account_id', v_new->>'business_date')) v(aid, d) WHERE aid IS NOT NULL AND d IS NOT NULL LOOP PERFORM naijue_erp.enqueue_perf_v2_dirty('FUND_DAILY', r.aid, r.d); END LOOP;
  ELSIF TG_TABLE_NAME = 'finance_document' THEN
    IF (v_old->>'status') = 'APPROVED' OR (v_new->>'status') = 'APPROVED' THEN
      FOR r IN SELECT DISTINCT pk, pid FROM (VALUES (v_old->>'party_kind', v_old->>'party_id'), (v_new->>'party_kind', v_new->>'party_id')) v(pk, pid) WHERE pk IS NOT NULL AND pid IS NOT NULL LOOP PERFORM naijue_erp.enqueue_perf_v2_dirty('PARTY_DAILY', r.pk, r.pid); END LOOP;
      FOR r IN SELECT DISTINCT aid, d FROM (
        SELECT v_old->>'from_account_id' AS aid, v_old->>'business_date' AS d
        UNION ALL SELECT v_old->>'to_account_id', v_old->>'business_date'
        UNION ALL SELECT v_new->>'from_account_id', v_new->>'business_date'
        UNION ALL SELECT v_new->>'to_account_id', v_new->>'business_date'
        UNION ALL SELECT fs.payment_account_id::text, v_old->>'business_date' FROM naijue_erp.finance_document_settlement fs WHERE (v_old->>'id') IS NOT NULL AND fs.document_id = (v_old->>'id')::uuid
        UNION ALL SELECT fs.payment_account_id::text, v_new->>'business_date' FROM naijue_erp.finance_document_settlement fs WHERE (v_new->>'id') IS NOT NULL AND fs.document_id = (v_new->>'id')::uuid
      ) u WHERE aid IS NOT NULL AND d IS NOT NULL LOOP PERFORM naijue_erp.enqueue_perf_v2_dirty('FUND_DAILY', r.aid, r.d); END LOOP;
    END IF;
  ELSIF TG_TABLE_NAME = 'finance_document_settlement' THEN
    SELECT business_date, party_kind, party_id, status INTO v_bdate, v_pkind, v_cid, v_status FROM naijue_erp.finance_document WHERE id = COALESCE((v_new->>'document_id')::uuid, (v_old->>'document_id')::uuid);
    IF v_bdate IS NOT NULL AND v_status = 'APPROVED' THEN
      IF v_pkind IS NOT NULL AND v_cid IS NOT NULL THEN PERFORM naijue_erp.enqueue_perf_v2_dirty('PARTY_DAILY', v_pkind, v_cid::text); END IF;
      FOR r IN SELECT DISTINCT aid FROM (VALUES (v_old->>'payment_account_id'), (v_new->>'payment_account_id')) v(aid) WHERE aid IS NOT NULL LOOP PERFORM naijue_erp.enqueue_perf_v2_dirty('FUND_DAILY', r.aid, v_bdate::text); END LOOP;
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END; $$;
ALTER FUNCTION naijue_erp.trg_perf_v2_doc_sync() OWNER TO erp35_owner_20261110_r3;
REVOKE ALL ON FUNCTION naijue_erp.trg_perf_v2_doc_sync() FROM PUBLIC;

DO $$
DECLARE t text; v_converged boolean := false;
BEGIN
  FOREACH t IN ARRAY ARRAY['operation_receipt','warehouse','sku','product','size_group_member','inventory_balance','import_record','product_cost_state','hall','customer','import_batch','color','fit','size','season','product_category','replenishment_config'] LOOP
    IF to_regclass('naijue_erp.' || t) IS NOT NULL THEN
      IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE tgrelid = ('naijue_erp.' || t)::regclass AND tgname = 'z_trg_perf_v2_master_sync' AND NOT tgisinternal) THEN
        EXECUTE format('CREATE TRIGGER z_trg_perf_v2_master_sync AFTER INSERT OR UPDATE OR DELETE ON naijue_erp.%I FOR EACH ROW EXECUTE FUNCTION naijue_erp.trg_perf_v2_master_sync()', t);
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE tgrelid = ('naijue_erp.' || t)::regclass AND tgname = 'zz_trg_perf_v2_flush' AND NOT tgisinternal) THEN
        EXECUTE format('CREATE CONSTRAINT TRIGGER zz_trg_perf_v2_flush AFTER INSERT OR UPDATE OR DELETE ON naijue_erp.%I DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION naijue_erp.trg_perf_v2_flush()', t);
      END IF;
    END IF;
  END LOOP;
  FOREACH t IN ARRAY ARRAY['sales_header','sales_line','sales_line_cost_snapshot','sales_settlement','transfer_header','transfer_line','purchase_header','purchase_line','finance_opening_party','finance_opening_fund','finance_purchase_ap_bridge','finance_document','finance_document_settlement'] LOOP
    IF to_regclass('naijue_erp.' || t) IS NOT NULL THEN
      IF t IN ('sales_header','transfer_header','purchase_header','finance_document') THEN
        IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE tgrelid = ('naijue_erp.' || t)::regclass AND tgname = 'a_trg_perf_v2_doc_pre_del' AND NOT tgisinternal) THEN
          EXECUTE format('CREATE TRIGGER a_trg_perf_v2_doc_pre_del BEFORE DELETE ON naijue_erp.%I FOR EACH ROW EXECUTE FUNCTION naijue_erp.trg_perf_v2_doc_sync()', t);
        END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE tgrelid = ('naijue_erp.' || t)::regclass AND tgname = 'z_trg_perf_v2_doc_sync' AND NOT tgisinternal) THEN
          EXECUTE format('CREATE TRIGGER z_trg_perf_v2_doc_sync AFTER INSERT OR UPDATE ON naijue_erp.%I FOR EACH ROW EXECUTE FUNCTION naijue_erp.trg_perf_v2_doc_sync()', t);
        END IF;
      ELSE
        IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE tgrelid = ('naijue_erp.' || t)::regclass AND tgname = 'z_trg_perf_v2_doc_sync' AND NOT tgisinternal) THEN
          EXECUTE format('CREATE TRIGGER z_trg_perf_v2_doc_sync AFTER INSERT OR UPDATE OR DELETE ON naijue_erp.%I FOR EACH ROW EXECUTE FUNCTION naijue_erp.trg_perf_v2_doc_sync()', t);
        END IF;
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE tgrelid = ('naijue_erp.' || t)::regclass AND tgname = 'zz_trg_perf_v2_flush' AND NOT tgisinternal) THEN
        EXECUTE format('CREATE CONSTRAINT TRIGGER zz_trg_perf_v2_flush AFTER INSERT OR UPDATE OR DELETE ON naijue_erp.%I DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION naijue_erp.trg_perf_v2_flush()', t);
      END IF;
    END IF;
  END LOOP;
  IF naijue_erp.standard_business_ready() THEN
    v_converged := EXISTS (SELECT 1 FROM naijue_erp.merchandise_state_touch WHERE scope_key = 'META')
      AND (SELECT COUNT(*) FROM naijue_erp.warehouse) = (SELECT COUNT(*) FROM naijue_erp.warehouse_zero_admission)
      AND (SELECT COUNT(*) FROM naijue_erp.sku) = (SELECT COUNT(*) FROM naijue_erp.sku_zero_admission)
      AND NOT EXISTS (
        SELECT 1 FROM (
          SELECT party_kind, party_id, ROUND(COALESCE(SUM(net_delta), 0)::numeric, 2) AS net_receivable, COALESCE(SUM(tx_count), 0)::int AS tx_count
          FROM naijue_erp.finance_party_daily_summary GROUP BY party_kind, party_id
          HAVING COALESCE(SUM(tx_count), 0) > 0 OR COALESCE(SUM(net_delta), 0) <> 0
        ) d FULL OUTER JOIN naijue_erp.party_balance_summary p ON p.party_kind = d.party_kind AND p.party_id = d.party_id
        WHERE COALESCE(d.net_receivable, 0) IS DISTINCT FROM COALESCE(p.net_receivable, 0)
           OR COALESCE(d.tx_count, 0) IS DISTINCT FROM COALESCE(p.tx_count, 0)
      );
    IF NOT v_converged THEN
      PERFORM naijue_erp.rebuild_perf_100x_v2_summaries();
    END IF;
    IF (SELECT COUNT(*) FROM naijue_erp.warehouse) <> (SELECT COUNT(*) FROM naijue_erp.warehouse_zero_admission)
      OR (SELECT COUNT(*) FROM naijue_erp.sku) <> (SELECT COUNT(*) FROM naijue_erp.sku_zero_admission) THEN
      RAISE EXCEPTION 'PERF_V2_ZERO_ADMISSION_COUNT_DRIFT';
    END IF;
    IF EXISTS (
      SELECT 1 FROM (
        SELECT party_kind, party_id, ROUND(COALESCE(SUM(net_delta), 0)::numeric, 2) AS net_receivable, COALESCE(SUM(tx_count), 0)::int AS tx_count
        FROM naijue_erp.finance_party_daily_summary GROUP BY party_kind, party_id
        HAVING COALESCE(SUM(tx_count), 0) > 0 OR COALESCE(SUM(net_delta), 0) <> 0
      ) d FULL OUTER JOIN naijue_erp.party_balance_summary p ON p.party_kind = d.party_kind AND p.party_id = d.party_id
      WHERE COALESCE(d.net_receivable, 0) IS DISTINCT FROM COALESCE(p.net_receivable, 0)
         OR COALESCE(d.tx_count, 0) IS DISTINCT FROM COALESCE(p.tx_count, 0)
    ) THEN
      RAISE EXCEPTION 'PERF_V2_FINANCE_PARTY_DAILY_DRIFT';
    END IF;
  END IF;
END $$;

COMMIT;
