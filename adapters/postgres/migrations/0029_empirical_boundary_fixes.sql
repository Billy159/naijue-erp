-- Idempotent zero-lock migration: moving weighted-average purchase cost (resilient to off-price returns),
-- automatic healing of MISSING sales_line_cost_snapshot rows, perf summary alignment, and explicit clear flags on label overrides.
BEGIN ISOLATION LEVEL READ COMMITTED;

DO $$
BEGIN
  IF to_regclass('naijue_erp.label_product_size_override') IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_attribute WHERE attrelid = 'naijue_erp.label_product_size_override'::regclass AND attname = 'clear_model' AND NOT attisdropped) THEN
    ALTER TABLE naijue_erp.label_product_size_override
      ADD COLUMN IF NOT EXISTS clear_model boolean NOT NULL DEFAULT false,
      ADD COLUMN IF NOT EXISTS clear_spec boolean NOT NULL DEFAULT false;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION naijue_erp.compute_moving_avg_purchase_cost(
  p_product_id uuid,
  p_up_to_date date DEFAULT NULL
) RETURNS numeric(18,2)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = naijue_erp, pg_catalog AS $$
DECLARE
  r record;
  v_pool_qty numeric := 0;
  v_pool_amt numeric := 0;
  v_avg numeric := NULL;
BEGIN
  IF p_product_id IS NULL THEN RETURN NULL; END IF;
  FOR r IN
    SELECT pl.quantity::numeric AS qty, pl.unit_price::numeric AS unit_price, pl.line_amount::numeric AS line_amount
      FROM naijue_erp.purchase_line pl
      JOIN naijue_erp.purchase_header ph ON ph.id = pl.purchase_id
      JOIN naijue_erp.sku sk ON sk.id = pl.sku_id
     WHERE ph.status = 'APPROVED'
       AND (ph.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch ib WHERE ib.id = ph.import_batch_id AND ib.status = 'IMPORTED'))
       AND (p_up_to_date IS NULL OR ph.business_date <= p_up_to_date)
       AND pl.is_current = true AND pl.quantity <> 0 AND pl.unit_price > 0 AND sk.product_id = p_product_id
     ORDER BY ph.business_date ASC, (pl.quantity > 0) DESC, ph.approved_at ASC NULLS LAST, ph.id ASC, pl.line_no ASC, pl.id ASC
  LOOP
    IF r.qty > 0 THEN
      IF v_pool_qty > 0 THEN
        v_pool_qty := v_pool_qty + r.qty;
        v_pool_amt := v_pool_amt + r.line_amount;
        v_avg := v_pool_amt / v_pool_qty;
      ELSE
        v_pool_qty := r.qty;
        v_pool_amt := r.line_amount;
        v_avg := r.line_amount / r.qty;
      END IF;
    ELSE
      IF v_pool_qty + r.qty > 0 THEN
        v_pool_qty := v_pool_qty + r.qty;
        v_pool_amt := v_pool_qty * COALESCE(v_avg, r.unit_price);
      ELSE
        v_pool_qty := 0;
        v_pool_amt := 0;
      END IF;
    END IF;
  END LOOP;
  IF v_pool_qty > 0 AND v_avg IS NOT NULL AND ROUND(v_avg, 2) > 0 AND ROUND(v_avg, 2) <= 9999999999999999.99 THEN
    RETURN ROUND(v_avg, 2);
  END IF;
  RETURN NULL;
END; $$;
ALTER FUNCTION naijue_erp.compute_moving_avg_purchase_cost(uuid, date) OWNER TO erp35_owner_20261110_r3;
REVOKE ALL ON FUNCTION naijue_erp.compute_moving_avg_purchase_cost(uuid, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION naijue_erp.compute_moving_avg_purchase_cost(uuid, date) TO erp_unified27_runtime_2393dbc6db9581c2;

CREATE OR REPLACE FUNCTION naijue_erp.resolve_sales_unit_cost(p_product_id uuid, p_business_date date)
RETURNS TABLE(unit_cost numeric(18,2), cost_source text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = naijue_erp, pg_catalog AS $$
DECLARE
  v_avg numeric(18,2); v_price numeric(18,2); v_ref numeric(18,2); v_pp numeric(18,2);
BEGIN
  IF p_product_id IS NULL THEN unit_cost := 0; cost_source := 'MISSING'; RETURN NEXT; RETURN; END IF;
  v_avg := naijue_erp.compute_moving_avg_purchase_cost(p_product_id, p_business_date);
  IF COALESCE(v_avg, 0) > 0 THEN unit_cost := v_avg; cost_source := 'PURCHASE_AVG'; RETURN NEXT; RETURN; END IF;

  SELECT pl.unit_price INTO v_price FROM naijue_erp.purchase_line pl
    JOIN naijue_erp.purchase_header ph ON ph.id = pl.purchase_id JOIN naijue_erp.sku sk ON sk.id = pl.sku_id
   WHERE ph.status = 'APPROVED' AND (ph.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch ib WHERE ib.id = ph.import_batch_id AND ib.status = 'IMPORTED'))
     AND ph.business_type = 'PURCHASE' AND ph.business_date <= p_business_date
     AND pl.is_current = true AND pl.quantity > 0 AND pl.unit_price > 0 AND sk.product_id = p_product_id
   ORDER BY ph.business_date DESC, ph.approved_at DESC NULLS LAST, ph.id DESC, pl.line_no DESC LIMIT 1;
  IF COALESCE(v_price, 0) > 0 THEN unit_cost := v_price; cost_source := 'PURCHASE_LATEST'; RETURN NEXT; RETURN; END IF;

  SELECT pl.unit_price INTO v_price FROM naijue_erp.purchase_line pl
    JOIN naijue_erp.purchase_header ph ON ph.id = pl.purchase_id JOIN naijue_erp.sku sk ON sk.id = pl.sku_id
   WHERE ph.status = 'APPROVED' AND (ph.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch ib WHERE ib.id = ph.import_batch_id AND ib.status = 'IMPORTED'))
     AND ph.business_type = 'PURCHASE' AND ph.business_date > p_business_date
     AND pl.is_current = true AND pl.quantity > 0 AND pl.unit_price > 0 AND sk.product_id = p_product_id
   ORDER BY ph.business_date ASC, ph.approved_at ASC NULLS LAST, ph.id ASC, pl.line_no ASC LIMIT 1;
  IF COALESCE(v_price, 0) > 0 THEN unit_cost := v_price; cost_source := 'PURCHASE_LATEST'; RETURN NEXT; RETURN; END IF;

  SELECT pcs.reference_cost, p.purchase_price INTO v_ref, v_pp
    FROM naijue_erp.product p LEFT JOIN naijue_erp.product_cost_state pcs ON pcs.product_id = p.id WHERE p.id = p_product_id;
  IF COALESCE(v_ref, 0) > 0 THEN unit_cost := v_ref; cost_source := 'REFERENCE_COST'; RETURN NEXT; RETURN; END IF;
  IF COALESCE(v_pp, 0) > 0 THEN unit_cost := v_pp; cost_source := 'PRODUCT_PURCHASE_PRICE'; RETURN NEXT; RETURN; END IF;
  unit_cost := 0; cost_source := 'MISSING'; RETURN NEXT;
END; $$;
ALTER FUNCTION naijue_erp.resolve_sales_unit_cost(uuid, date) OWNER TO erp35_owner_20261110_r3;
REVOKE ALL ON FUNCTION naijue_erp.resolve_sales_unit_cost(uuid, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION naijue_erp.resolve_sales_unit_cost(uuid, date) TO erp_unified27_runtime_2393dbc6db9581c2;

CREATE OR REPLACE FUNCTION naijue_erp.heal_missing_sales_cost_snapshots(p_product_ids uuid[])
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = naijue_erp, pg_catalog AS $$
BEGIN
  IF p_product_ids IS NULL OR cardinality(p_product_ids) = 0 THEN RETURN; END IF;
  UPDATE naijue_erp.sales_line_cost_snapshot snap
     SET unit_cost = rc.unit_cost, cost_source = rc.cost_source, snapped_at = now()
    FROM naijue_erp.sales_line sl
    JOIN naijue_erp.sales_header sh ON sh.id = sl.sales_id
    JOIN naijue_erp.sku sk ON sk.id = sl.sku_id
    CROSS JOIN LATERAL naijue_erp.resolve_sales_unit_cost(sk.product_id, sh.business_date) rc
   WHERE snap.sales_line_id = sl.id AND snap.cost_source = 'MISSING' AND sl.is_current = true
     AND sh.status = 'APPROVED' AND (sh.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch ib WHERE ib.id = sh.import_batch_id AND ib.status = 'IMPORTED'))
     AND sk.product_id = ANY(p_product_ids) AND rc.cost_source <> 'MISSING' AND rc.unit_cost > 0;
END; $$;
ALTER FUNCTION naijue_erp.heal_missing_sales_cost_snapshots(uuid[]) OWNER TO erp35_owner_20261110_r3;
REVOKE ALL ON FUNCTION naijue_erp.heal_missing_sales_cost_snapshots(uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION naijue_erp.heal_missing_sales_cost_snapshots(uuid[]) TO erp_unified27_runtime_2393dbc6db9581c2;

CREATE OR REPLACE FUNCTION naijue_erp.refresh_product_cost_state(p_product_ids uuid[])
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = naijue_erp, pg_catalog AS $$
BEGIN
  IF p_product_ids IS NULL OR cardinality(p_product_ids) = 0 THEN RETURN; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('naijue_product_cost_state_global'));
  INSERT INTO naijue_erp.product_cost_state (product_id, avg_purchase_cost, latest_purchase_cost, updated_at)
  SELECT t.product_id, naijue_erp.compute_moving_avg_purchase_cost(t.product_id, NULL), lat.unit_price, now()
    FROM (SELECT DISTINCT unnest(p_product_ids) AS product_id) t
    JOIN naijue_erp.product p ON p.id = t.product_id
    LEFT JOIN LATERAL (
      SELECT pl.unit_price FROM naijue_erp.purchase_line pl
        JOIN naijue_erp.purchase_header ph ON ph.id = pl.purchase_id JOIN naijue_erp.sku sk ON sk.id = pl.sku_id
       WHERE ph.status = 'APPROVED' AND (ph.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch ib WHERE ib.id = ph.import_batch_id AND ib.status = 'IMPORTED'))
         AND ph.business_type = 'PURCHASE' AND pl.is_current = true AND pl.quantity > 0 AND pl.unit_price > 0 AND sk.product_id = t.product_id
       ORDER BY ph.business_date DESC, ph.approved_at DESC NULLS LAST, ph.id DESC, pl.line_no DESC LIMIT 1
    ) lat ON true
  ON CONFLICT (product_id) DO UPDATE
    SET avg_purchase_cost = EXCLUDED.avg_purchase_cost, latest_purchase_cost = EXCLUDED.latest_purchase_cost, updated_at = now();
  PERFORM naijue_erp.heal_missing_sales_cost_snapshots(p_product_ids);
END; $$;
ALTER FUNCTION naijue_erp.refresh_product_cost_state(uuid[]) OWNER TO erp35_owner_20261110_r3;
REVOKE ALL ON FUNCTION naijue_erp.refresh_product_cost_state(uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION naijue_erp.refresh_product_cost_state(uuid[]) TO erp_unified27_runtime_2393dbc6db9581c2;

CREATE OR REPLACE FUNCTION naijue_erp.backfill_historical_sales_cost_snapshots(p_overwrite boolean DEFAULT false)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = naijue_erp, pg_catalog AS $$
BEGIN
  PERFORM naijue_erp.refresh_product_cost_state(ARRAY(
    SELECT DISTINCT sk.product_id
    FROM naijue_erp.purchase_line pl
    JOIN naijue_erp.purchase_header ph ON ph.id = pl.purchase_id
    JOIN naijue_erp.sku sk ON sk.id = pl.sku_id
    WHERE ph.status = 'APPROVED'
      AND (ph.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch ib WHERE ib.id = ph.import_batch_id AND ib.status = 'IMPORTED'))
      AND pl.is_current = true AND pl.unit_price > 0
  ));
  DELETE FROM naijue_erp.sales_line_cost_snapshot s
   USING naijue_erp.sales_line sl
   JOIN naijue_erp.sales_header sh ON sh.id = sl.sales_id
   WHERE s.sales_line_id = sl.id
     AND (sh.status <> 'APPROVED' OR sl.is_current = false
       OR (sh.import_batch_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM naijue_erp.import_batch ib WHERE ib.id = sh.import_batch_id AND ib.status = 'IMPORTED')));
  WITH target_lines AS (
    SELECT sl.id AS sales_line_id, sk.product_id, sh.business_date
    FROM naijue_erp.sales_line sl
    JOIN naijue_erp.sales_header sh ON sh.id = sl.sales_id
    LEFT JOIN naijue_erp.sku sk ON sk.id = sl.sku_id
    WHERE sh.status = 'APPROVED' AND sl.is_current = true
      AND (sh.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch ib WHERE ib.id = sh.import_batch_id AND ib.status = 'IMPORTED'))
      AND (p_overwrite OR NOT EXISTS (SELECT 1 FROM naijue_erp.sales_line_cost_snapshot x WHERE x.sales_line_id = sl.id))
  ), sale_dates AS (
    SELECT DISTINCT product_id, business_date FROM target_lines WHERE product_id IS NOT NULL
  ), resolved AS (
    SELECT sd.product_id, sd.business_date, rc.unit_cost, rc.cost_source
    FROM sale_dates sd
    CROSS JOIN LATERAL naijue_erp.resolve_sales_unit_cost(sd.product_id, sd.business_date) rc
  )
  INSERT INTO naijue_erp.sales_line_cost_snapshot (sales_line_id, unit_cost, cost_source, snapped_at)
  SELECT tl.sales_line_id, COALESCE(rp.unit_cost, 0::numeric(18,2)), COALESCE(rp.cost_source, 'MISSING'), now()
  FROM target_lines tl
  LEFT JOIN resolved rp ON rp.product_id = tl.product_id AND rp.business_date = tl.business_date
  ON CONFLICT (sales_line_id) DO UPDATE SET
    unit_cost = CASE WHEN p_overwrite THEN EXCLUDED.unit_cost ELSE naijue_erp.sales_line_cost_snapshot.unit_cost END,
    cost_source = CASE WHEN p_overwrite THEN EXCLUDED.cost_source ELSE naijue_erp.sales_line_cost_snapshot.cost_source END,
    snapped_at = CASE WHEN p_overwrite THEN now() ELSE naijue_erp.sales_line_cost_snapshot.snapped_at END;
END; $$;
ALTER FUNCTION naijue_erp.backfill_historical_sales_cost_snapshots(boolean) OWNER TO erp35_owner_20261110_r3;
REVOKE ALL ON FUNCTION naijue_erp.backfill_historical_sales_cost_snapshots(boolean) FROM PUBLIC;

CREATE OR REPLACE FUNCTION naijue_erp.recompute_hall_daily_performance_summary(p_date date DEFAULT NULL, p_hall_key text DEFAULT NULL) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'naijue_erp' AS $$
DECLARE v_all boolean := (p_date IS NULL AND p_hall_key IS NULL);
BEGIN
  IF NOT v_all AND (p_date IS NULL OR p_hall_key IS NULL OR p_hall_key = '') THEN RETURN; END IF;
  IF v_all THEN
    LOCK TABLE naijue_erp.hall_daily_performance_summary IN SHARE ROW EXCLUSIVE MODE;
    LOCK TABLE naijue_erp.hall_daily_unpriced_sales_summary IN SHARE ROW EXCLUSIVE MODE;
  ELSE
    LOCK TABLE naijue_erp.hall_daily_performance_summary IN ROW EXCLUSIVE MODE;
    LOCK TABLE naijue_erp.hall_daily_unpriced_sales_summary IN ROW EXCLUSIVE MODE;
    PERFORM pg_advisory_xact_lock(hashtextextended('naijue:hall-perf-day:' || p_date::text || ':' || p_hall_key, 0));
  END IF;
  DELETE FROM naijue_erp.hall_daily_performance_summary WHERE v_all OR (business_date = p_date AND hall_key = p_hall_key);
  DELETE FROM naijue_erp.hall_daily_unpriced_sales_summary WHERE v_all OR (business_date = p_date AND hall_key = p_hall_key);
  INSERT INTO naijue_erp.hall_daily_performance_summary (
    business_date, hall_key, hall_id, sales_count, net_sales, sales_qty, return_qty, sales_amount, return_amount, snapshot_cost, total_lines, snap_priced_lines
  )
  WITH scoped_headers AS (
    SELECT h.id, h.business_date, COALESCE(h.hall_id::text, 'UNASSIGNED') AS hall_key, h.hall_id, h.business_type, h.net_due
    FROM naijue_erp.sales_header h
    WHERE h.status = 'APPROVED'
      AND (v_all OR (h.business_date = p_date AND (CASE WHEN p_hall_key = 'UNASSIGNED' THEN h.hall_id IS NULL ELSE h.hall_id = p_hall_key::uuid END)))
      AND (h.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch ib WHERE ib.id = h.import_batch_id AND ib.status = 'IMPORTED'))
  ), per_doc AS (
    SELECT h.id, h.business_date, h.hall_key, h.hall_id, h.business_type, h.net_due,
      COALESCE(SUM(CASE WHEN sl.id IS NOT NULL AND sl.is_gift IS NOT TRUE AND sl.quantity > 0 THEN sl.quantity::numeric ELSE 0 END), 0) AS doc_sales_qty,
      COALESCE(SUM(CASE WHEN sl.id IS NOT NULL AND (sl.quantity > 0 OR (sl.quantity = 0 AND (sl.line_amount - COALESCE(sl.allocated_discount, 0)) >= 0)) THEN (sl.line_amount - COALESCE(sl.allocated_discount, 0)) ELSE 0 END), 0) AS doc_sales_amt,
      COALESCE(SUM(CASE WHEN sl.id IS NOT NULL AND sl.is_gift IS NOT TRUE AND sl.quantity < 0 THEN ABS(sl.quantity::numeric) ELSE 0 END), 0) AS doc_return_qty,
      COALESCE(SUM(CASE WHEN sl.id IS NOT NULL AND (sl.quantity < 0 OR (sl.quantity = 0 AND (sl.line_amount - COALESCE(sl.allocated_discount, 0)) < 0)) THEN -(sl.line_amount - COALESCE(sl.allocated_discount, 0)) ELSE 0 END), 0) AS doc_return_amt,
      COALESCE(SUM(CASE WHEN sl.id IS NOT NULL AND snap.sales_line_id IS NOT NULL AND snap.cost_source IS DISTINCT FROM 'MISSING' THEN snap.unit_cost * sl.quantity ELSE 0 END), 0) AS doc_snap_cost,
      COUNT(sl.id)::int AS doc_total_lines, COUNT(sl.id) FILTER (WHERE snap.sales_line_id IS NOT NULL AND snap.cost_source IS DISTINCT FROM 'MISSING' AND snap.unit_cost > 0)::int AS doc_snap_priced_lines
    FROM scoped_headers h LEFT JOIN naijue_erp.sales_line sl ON sl.sales_id = h.id AND sl.is_current = true
    LEFT JOIN naijue_erp.sales_line_cost_snapshot snap ON snap.sales_line_id = sl.id
    GROUP BY h.id, h.business_date, h.hall_key, h.hall_id, h.business_type, h.net_due
  )
  SELECT business_date, hall_key, hall_id, COUNT(*)::int, COALESCE(SUM(net_due), 0), COALESCE(SUM(doc_sales_qty), 0), COALESCE(SUM(doc_return_qty), 0),
    COALESCE(SUM(CASE WHEN business_type = 'RETURN' THEN doc_sales_amt ELSE doc_sales_amt + (net_due - (doc_sales_amt - doc_return_amt)) END), 0),
    COALESCE(SUM(CASE WHEN business_type = 'RETURN' THEN doc_return_amt - (net_due - (doc_sales_amt - doc_return_amt)) ELSE doc_return_amt END), 0),
    COALESCE(SUM(doc_snap_cost), 0), COALESCE(SUM(doc_total_lines), 0)::int, COALESCE(SUM(doc_snap_priced_lines), 0)::int
  FROM per_doc GROUP BY business_date, hall_key, hall_id;

  INSERT INTO naijue_erp.hall_daily_unpriced_sales_summary (business_date, hall_key, hall_id, product_id, qty_sum, line_count)
  SELECT h.business_date, COALESCE(h.hall_id::text, 'UNASSIGNED'), h.hall_id, sk.product_id, COALESCE(SUM(sl.quantity::numeric), 0), COUNT(*)::int
  FROM naijue_erp.sales_header h JOIN naijue_erp.sales_line sl ON sl.sales_id = h.id AND sl.is_current = true
  LEFT JOIN naijue_erp.sales_line_cost_snapshot snap ON snap.sales_line_id = sl.id JOIN naijue_erp.sku sk ON sk.id = sl.sku_id
  WHERE h.status = 'APPROVED' AND (snap.sales_line_id IS NULL OR snap.cost_source = 'MISSING')
    AND (v_all OR (h.business_date = p_date AND (CASE WHEN p_hall_key = 'UNASSIGNED' THEN h.hall_id IS NULL ELSE h.hall_id = p_hall_key::uuid END)))
    AND (h.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch ib WHERE ib.id = h.import_batch_id AND ib.status = 'IMPORTED'))
  GROUP BY h.business_date, COALESCE(h.hall_id::text, 'UNASSIGNED'), h.hall_id, sk.product_id;
END; $$;
ALTER FUNCTION naijue_erp.recompute_hall_daily_performance_summary(date, text) OWNER TO erp35_owner_20261110_r3;
REVOKE ALL ON FUNCTION naijue_erp.recompute_hall_daily_performance_summary(date, text) FROM PUBLIC;

CREATE OR REPLACE FUNCTION naijue_erp.trg_product_heal_missing_cost_snapshots()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = naijue_erp, pg_catalog AS $$
BEGIN
  IF COALESCE(NEW.purchase_price, 0) > 0 AND OLD.purchase_price IS DISTINCT FROM NEW.purchase_price THEN
    PERFORM naijue_erp.heal_missing_sales_cost_snapshots(ARRAY[NEW.id]);
  END IF;
  RETURN NEW;
END; $$;
ALTER FUNCTION naijue_erp.trg_product_heal_missing_cost_snapshots() OWNER TO erp35_owner_20261110_r3;
REVOKE ALL ON FUNCTION naijue_erp.trg_product_heal_missing_cost_snapshots() FROM PUBLIC;

CREATE OR REPLACE FUNCTION naijue_erp.trg_product_cost_state_heal_missing_snapshots()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = naijue_erp, pg_catalog AS $$
BEGIN
  IF (COALESCE(NEW.avg_purchase_cost, 0) > 0 OR COALESCE(NEW.latest_purchase_cost, 0) > 0 OR COALESCE(NEW.reference_cost, 0) > 0)
     AND (TG_OP = 'INSERT' OR OLD.avg_purchase_cost IS DISTINCT FROM NEW.avg_purchase_cost OR OLD.latest_purchase_cost IS DISTINCT FROM NEW.latest_purchase_cost OR OLD.reference_cost IS DISTINCT FROM NEW.reference_cost) THEN
    PERFORM naijue_erp.heal_missing_sales_cost_snapshots(ARRAY[NEW.product_id]);
  END IF;
  RETURN NEW;
END; $$;
ALTER FUNCTION naijue_erp.trg_product_cost_state_heal_missing_snapshots() OWNER TO erp35_owner_20261110_r3;
REVOKE ALL ON FUNCTION naijue_erp.trg_product_cost_state_heal_missing_snapshots() FROM PUBLIC;

DO $$
DECLARE v_return_pids uuid[]; v_missing_pids uuid[]; v_need_perf_sync boolean := false;
BEGIN
  IF to_regclass('naijue_erp.product') IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE tgrelid = 'naijue_erp.product'::regclass AND tgname = 'trg_product_heal_missing_cost_snapshots' AND NOT tgisinternal) THEN
    CREATE TRIGGER trg_product_heal_missing_cost_snapshots
      AFTER UPDATE OF purchase_price ON naijue_erp.product
      FOR EACH ROW EXECUTE FUNCTION naijue_erp.trg_product_heal_missing_cost_snapshots();
  END IF;
  IF to_regclass('naijue_erp.product_cost_state') IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE tgrelid = 'naijue_erp.product_cost_state'::regclass AND tgname = 'trg_product_cost_state_heal_missing_snapshots' AND NOT tgisinternal) THEN
    CREATE TRIGGER trg_product_cost_state_heal_missing_snapshots
      AFTER INSERT OR UPDATE OF avg_purchase_cost, latest_purchase_cost, reference_cost ON naijue_erp.product_cost_state
      FOR EACH ROW EXECUTE FUNCTION naijue_erp.trg_product_cost_state_heal_missing_snapshots();
  END IF;

  SELECT ARRAY(
    SELECT DISTINCT sk.product_id FROM naijue_erp.purchase_line pl
      JOIN naijue_erp.purchase_header ph ON ph.id = pl.purchase_id JOIN naijue_erp.sku sk ON sk.id = pl.sku_id
      LEFT JOIN naijue_erp.product_cost_state pcs ON pcs.product_id = sk.product_id
     WHERE ph.status = 'APPROVED' AND pl.is_current = true AND pl.quantity < 0
       AND pcs.avg_purchase_cost IS DISTINCT FROM naijue_erp.compute_moving_avg_purchase_cost(sk.product_id, NULL)
  ) INTO v_return_pids;
  IF v_return_pids IS NOT NULL AND cardinality(v_return_pids) > 0 THEN
    PERFORM naijue_erp.refresh_product_cost_state(v_return_pids);
    v_need_perf_sync := true;
  END IF;

  SELECT ARRAY(
    SELECT DISTINCT sk.product_id FROM naijue_erp.sales_line_cost_snapshot snap
      JOIN naijue_erp.sales_line sl ON sl.id = snap.sales_line_id
      JOIN naijue_erp.sales_header sh ON sh.id = sl.sales_id
      JOIN naijue_erp.sku sk ON sk.id = sl.sku_id
      CROSS JOIN LATERAL naijue_erp.resolve_sales_unit_cost(sk.product_id, sh.business_date) rc
     WHERE snap.cost_source = 'MISSING' AND sl.is_current = true AND sh.status = 'APPROVED'
       AND rc.cost_source <> 'MISSING' AND rc.unit_cost > 0
  ) INTO v_missing_pids;
  IF v_missing_pids IS NOT NULL AND cardinality(v_missing_pids) > 0 THEN
    PERFORM naijue_erp.heal_missing_sales_cost_snapshots(v_missing_pids);
    v_need_perf_sync := true;
  END IF;

  IF naijue_erp.standard_business_ready() AND (
    v_need_perf_sync OR EXISTS (
      SELECT 1 FROM naijue_erp.sales_line_cost_snapshot snap
        JOIN naijue_erp.sales_line sl ON sl.id = snap.sales_line_id
        JOIN naijue_erp.sales_header sh ON sh.id = sl.sales_id
        JOIN naijue_erp.sku sk ON sk.id = sl.sku_id
        LEFT JOIN naijue_erp.hall_daily_unpriced_sales_summary u
          ON u.business_date = sh.business_date AND u.hall_key = COALESCE(sh.hall_id::text, 'UNASSIGNED') AND u.product_id = sk.product_id
       WHERE snap.cost_source = 'MISSING' AND sl.is_current = true AND sh.status = 'APPROVED' AND u.product_id IS NULL
    )
  ) THEN
    PERFORM naijue_erp.recompute_hall_daily_performance_summary(NULL, NULL);
  END IF;
END $$;

COMMIT;
