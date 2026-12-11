-- Idempotent migration: PARTY_ADJUST P&L flag + product_cost_state + sales_line_cost_snapshot
BEGIN ISOLATION LEVEL READ COMMITTED;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'naijue_erp' AND table_name = 'finance_document' AND column_name = 'include_in_profit'
  ) THEN
    ALTER TABLE naijue_erp.finance_document ADD COLUMN include_in_profit boolean NOT NULL DEFAULT false;
    UPDATE naijue_erp.finance_document SET include_in_profit = true
    WHERE doc_kind = 'PARTY_ADJUST' AND (source_number LIKE '%-DISC' OR source_number LIKE '%:DISC' OR source_number LIKE 'FK:%' OR source_number LIKE 'SK:%' OR source_number LIKE 'FK-%' OR source_number LIKE 'SK-%');
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS naijue_erp.product_cost_state (
  product_id uuid PRIMARY KEY REFERENCES naijue_erp.product(id) ON DELETE CASCADE,
  avg_purchase_cost numeric(18,2) CHECK (avg_purchase_cost IS NULL OR avg_purchase_cost >= 0),
  latest_purchase_cost numeric(18,2) CHECK (latest_purchase_cost IS NULL OR latest_purchase_cost >= 0),
  reference_cost numeric(18,2) CHECK (reference_cost IS NULL OR reference_cost >= 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS naijue_erp.sales_line_cost_snapshot (
  sales_line_id uuid PRIMARY KEY REFERENCES naijue_erp.sales_line(id) ON DELETE CASCADE,
  unit_cost numeric(18,2) NOT NULL DEFAULT 0 CHECK (unit_cost >= 0),
  cost_source text NOT NULL CHECK (cost_source IN ('PURCHASE_AVG','PURCHASE_LATEST','REFERENCE_COST','PRODUCT_PURCHASE_PRICE','MISSING')),
  snapped_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE naijue_erp.product_cost_state OWNER TO erp35_owner_20261110_r3;
ALTER TABLE naijue_erp.sales_line_cost_snapshot OWNER TO erp35_owner_20261110_r3;
ALTER TABLE naijue_erp.product_cost_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE naijue_erp.sales_line_cost_snapshot ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS standard_published_runtime ON naijue_erp.product_cost_state;
CREATE POLICY standard_published_runtime ON naijue_erp.product_cost_state FOR ALL TO erp_unified27_runtime_2393dbc6db9581c2 USING ((SELECT naijue_erp.standard_business_ready())) WITH CHECK (naijue_erp.standard_business_ready());
DROP POLICY IF EXISTS standard_published_runtime ON naijue_erp.sales_line_cost_snapshot;
CREATE POLICY standard_published_runtime ON naijue_erp.sales_line_cost_snapshot FOR ALL TO erp_unified27_runtime_2393dbc6db9581c2 USING ((SELECT naijue_erp.standard_business_ready())) WITH CHECK (naijue_erp.standard_business_ready());
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE naijue_erp.product_cost_state, naijue_erp.sales_line_cost_snapshot TO erp_unified27_runtime_2393dbc6db9581c2;
CREATE INDEX IF NOT EXISTS idx_purchase_header_approved_cost_date ON naijue_erp.purchase_header (business_date, id) INCLUDE (business_type, approved_at) WHERE status = 'APPROVED';
CREATE INDEX IF NOT EXISTS idx_purchase_line_current_priced_sku ON naijue_erp.purchase_line (sku_id, purchase_id) INCLUDE (quantity, unit_price, line_amount, line_no) WHERE is_current = true AND unit_price > 0;

CREATE OR REPLACE FUNCTION naijue_erp.refresh_product_cost_state(p_product_ids uuid[]) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = naijue_erp, pg_catalog AS $$
BEGIN
  IF p_product_ids IS NULL OR cardinality(p_product_ids) = 0 THEN RETURN; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('naijue_product_cost_state_global'));
  INSERT INTO naijue_erp.product_cost_state (product_id, avg_purchase_cost, latest_purchase_cost, updated_at)
  SELECT t.product_id,
    CASE WHEN COALESCE(agg.net_qty,0)>0 AND COALESCE(agg.net_amt,0)>0 AND ROUND(agg.net_amt/agg.net_qty,2)>0 AND ROUND(agg.net_amt/agg.net_qty,2)<=9999999999999999.99 THEN ROUND(agg.net_amt/agg.net_qty,2) ELSE NULL END,
    lat.unit_price, now()
  FROM (SELECT DISTINCT unnest(p_product_ids) AS product_id) t
  JOIN naijue_erp.product p ON p.id = t.product_id
  LEFT JOIN (
    SELECT sk.product_id, SUM(pl.quantity)::numeric AS net_qty, SUM(pl.line_amount)::numeric AS net_amt
    FROM naijue_erp.purchase_line pl JOIN naijue_erp.purchase_header ph ON ph.id=pl.purchase_id JOIN naijue_erp.sku sk ON sk.id=pl.sku_id
    WHERE ph.status='APPROVED' AND (ph.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch ib WHERE ib.id=ph.import_batch_id AND ib.status='IMPORTED')) AND pl.is_current=true AND pl.unit_price>0 AND sk.product_id=ANY(p_product_ids) GROUP BY sk.product_id
  ) agg ON agg.product_id = t.product_id
  LEFT JOIN LATERAL (
    SELECT pl.unit_price FROM naijue_erp.purchase_line pl JOIN naijue_erp.purchase_header ph ON ph.id=pl.purchase_id JOIN naijue_erp.sku sk ON sk.id=pl.sku_id
    WHERE ph.status='APPROVED' AND (ph.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch ib WHERE ib.id=ph.import_batch_id AND ib.status='IMPORTED')) AND ph.business_type='PURCHASE' AND pl.is_current=true AND pl.quantity>0 AND pl.unit_price>0 AND sk.product_id=t.product_id
    ORDER BY ph.business_date DESC, ph.approved_at DESC NULLS LAST, ph.id DESC, pl.line_no DESC LIMIT 1
  ) lat ON true
  ON CONFLICT (product_id) DO UPDATE SET avg_purchase_cost=EXCLUDED.avg_purchase_cost, latest_purchase_cost=EXCLUDED.latest_purchase_cost, updated_at=now();
END; $$;
ALTER FUNCTION naijue_erp.refresh_product_cost_state(uuid[]) OWNER TO erp35_owner_20261110_r3;
REVOKE ALL ON FUNCTION naijue_erp.refresh_product_cost_state(uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION naijue_erp.refresh_product_cost_state(uuid[]) TO erp_unified27_runtime_2393dbc6db9581c2;

CREATE OR REPLACE FUNCTION naijue_erp.resolve_sales_unit_cost(p_product_id uuid, p_business_date date)
RETURNS TABLE(unit_cost numeric(18,2), cost_source text) LANGUAGE plpgsql SECURITY DEFINER SET search_path = naijue_erp, pg_catalog AS $$
DECLARE v_qty numeric; v_amt numeric; v_price numeric(18,2); v_ref numeric(18,2); v_pp numeric(18,2);
BEGIN
  IF p_product_id IS NULL THEN unit_cost := 0; cost_source := 'MISSING'; RETURN NEXT; RETURN; END IF;
  SELECT SUM(pl.quantity)::numeric, SUM(pl.line_amount)::numeric INTO v_qty, v_amt
  FROM naijue_erp.purchase_line pl JOIN naijue_erp.purchase_header ph ON ph.id=pl.purchase_id JOIN naijue_erp.sku sk ON sk.id=pl.sku_id
  WHERE ph.status='APPROVED' AND (ph.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch ib WHERE ib.id=ph.import_batch_id AND ib.status='IMPORTED')) AND ph.business_date<=p_business_date AND pl.is_current=true AND pl.unit_price>0 AND sk.product_id=p_product_id;
  IF COALESCE(v_qty,0)>0 AND COALESCE(v_amt,0)>0 AND ROUND(v_amt/v_qty,2)>0 AND ROUND(v_amt/v_qty,2)<=9999999999999999.99 THEN unit_cost := ROUND(v_amt/v_qty,2); cost_source := 'PURCHASE_AVG'; RETURN NEXT; RETURN; END IF;
  SELECT pl.unit_price INTO v_price FROM naijue_erp.purchase_line pl JOIN naijue_erp.purchase_header ph ON ph.id=pl.purchase_id JOIN naijue_erp.sku sk ON sk.id=pl.sku_id
  WHERE ph.status='APPROVED' AND (ph.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch ib WHERE ib.id=ph.import_batch_id AND ib.status='IMPORTED')) AND ph.business_type='PURCHASE' AND ph.business_date<=p_business_date AND pl.is_current=true AND pl.quantity>0 AND pl.unit_price>0 AND sk.product_id=p_product_id
  ORDER BY ph.business_date DESC, ph.approved_at DESC NULLS LAST, ph.id DESC, pl.line_no DESC LIMIT 1;
  IF COALESCE(v_price,0)>0 THEN unit_cost := v_price; cost_source := 'PURCHASE_LATEST'; RETURN NEXT; RETURN; END IF;
  SELECT pl.unit_price INTO v_price FROM naijue_erp.purchase_line pl JOIN naijue_erp.purchase_header ph ON ph.id=pl.purchase_id JOIN naijue_erp.sku sk ON sk.id=pl.sku_id
  WHERE ph.status='APPROVED' AND (ph.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch ib WHERE ib.id=ph.import_batch_id AND ib.status='IMPORTED')) AND ph.business_type='PURCHASE' AND ph.business_date>p_business_date AND pl.is_current=true AND pl.quantity>0 AND pl.unit_price>0 AND sk.product_id=p_product_id
  ORDER BY ph.business_date ASC, ph.approved_at ASC NULLS LAST, ph.id ASC, pl.line_no ASC LIMIT 1;
  IF COALESCE(v_price,0)>0 THEN unit_cost := v_price; cost_source := 'PURCHASE_LATEST'; RETURN NEXT; RETURN; END IF;
  SELECT pcs.reference_cost, p.purchase_price INTO v_ref, v_pp FROM naijue_erp.product p LEFT JOIN naijue_erp.product_cost_state pcs ON pcs.product_id=p.id WHERE p.id=p_product_id;
  IF COALESCE(v_ref,0)>0 THEN unit_cost := v_ref; cost_source := 'REFERENCE_COST'; RETURN NEXT; RETURN; END IF;
  IF COALESCE(v_pp,0)>0 THEN unit_cost := v_pp; cost_source := 'PRODUCT_PURCHASE_PRICE'; RETURN NEXT; RETURN; END IF;
  unit_cost := 0; cost_source := 'MISSING'; RETURN NEXT;
END; $$;
ALTER FUNCTION naijue_erp.resolve_sales_unit_cost(uuid, date) OWNER TO erp35_owner_20261110_r3;
REVOKE ALL ON FUNCTION naijue_erp.resolve_sales_unit_cost(uuid, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION naijue_erp.resolve_sales_unit_cost(uuid, date) TO erp_unified27_runtime_2393dbc6db9581c2;

CREATE OR REPLACE FUNCTION naijue_erp.refresh_sales_cost_snapshot(p_sales_id uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = naijue_erp, pg_catalog AS $$
DECLARE v_status text; v_bdate date; v_pub boolean;
BEGIN
  SELECT sh.status, sh.business_date, (sh.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch ib WHERE ib.id=sh.import_batch_id AND ib.status='IMPORTED'))
  INTO v_status, v_bdate, v_pub FROM naijue_erp.sales_header sh WHERE sh.id = p_sales_id;
  IF v_status IS DISTINCT FROM 'APPROVED' OR NOT COALESCE(v_pub, false) THEN
    DELETE FROM naijue_erp.sales_line_cost_snapshot s USING naijue_erp.sales_line sl WHERE s.sales_line_id=sl.id AND sl.sales_id=p_sales_id; RETURN;
  END IF;
  DELETE FROM naijue_erp.sales_line_cost_snapshot s USING naijue_erp.sales_line sl WHERE s.sales_line_id=sl.id AND sl.sales_id=p_sales_id AND sl.is_current=false;
  INSERT INTO naijue_erp.sales_line_cost_snapshot (sales_line_id, unit_cost, cost_source, snapped_at)
  SELECT sl.id, COALESCE(rc.unit_cost, 0), COALESCE(rc.cost_source, 'MISSING'), now()
  FROM naijue_erp.sales_line sl LEFT JOIN naijue_erp.sku sk ON sk.id=sl.sku_id
  LEFT JOIN LATERAL naijue_erp.resolve_sales_unit_cost(sk.product_id, v_bdate) rc ON true
  WHERE sl.sales_id = p_sales_id AND sl.is_current = true
  ON CONFLICT (sales_line_id) DO UPDATE SET unit_cost=EXCLUDED.unit_cost, cost_source=EXCLUDED.cost_source, snapped_at=now();
END; $$;
ALTER FUNCTION naijue_erp.refresh_sales_cost_snapshot(uuid) OWNER TO erp35_owner_20261110_r3;
REVOKE ALL ON FUNCTION naijue_erp.refresh_sales_cost_snapshot(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION naijue_erp.refresh_sales_cost_snapshot(uuid) TO erp_unified27_runtime_2393dbc6db9581c2;

CREATE OR REPLACE FUNCTION naijue_erp.backfill_historical_sales_cost_snapshots(p_overwrite boolean DEFAULT false) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = naijue_erp, pg_catalog AS $$
BEGIN
  PERFORM naijue_erp.refresh_product_cost_state(ARRAY(SELECT DISTINCT sk.product_id FROM naijue_erp.purchase_line pl JOIN naijue_erp.purchase_header ph ON ph.id=pl.purchase_id JOIN naijue_erp.sku sk ON sk.id=pl.sku_id WHERE ph.status='APPROVED' AND (ph.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch ib WHERE ib.id=ph.import_batch_id AND ib.status='IMPORTED')) AND pl.is_current=true AND pl.unit_price>0));
  DELETE FROM naijue_erp.sales_line_cost_snapshot s USING naijue_erp.sales_line sl JOIN naijue_erp.sales_header sh ON sh.id=sl.sales_id WHERE s.sales_line_id=sl.id AND (sh.status<>'APPROVED' OR sl.is_current=false OR (sh.import_batch_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM naijue_erp.import_batch ib WHERE ib.id=sh.import_batch_id AND ib.status='IMPORTED')));
  WITH target_lines AS (
    SELECT sl.id AS sales_line_id, sk.product_id, sh.business_date
    FROM naijue_erp.sales_line sl JOIN naijue_erp.sales_header sh ON sh.id=sl.sales_id LEFT JOIN naijue_erp.sku sk ON sk.id=sl.sku_id
    WHERE sh.status='APPROVED' AND sl.is_current=true
      AND (sh.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch ib WHERE ib.id=sh.import_batch_id AND ib.status='IMPORTED'))
      AND (p_overwrite OR NOT EXISTS (SELECT 1 FROM naijue_erp.sales_line_cost_snapshot x WHERE x.sales_line_id=sl.id))
  ), sale_dates AS (
    SELECT DISTINCT product_id, business_date FROM target_lines WHERE product_id IS NOT NULL
  ), daily_p AS (
    SELECT sk.product_id, ph.business_date, SUM(pl.quantity)::numeric AS day_qty, SUM(pl.line_amount)::numeric AS day_amt
    FROM naijue_erp.purchase_line pl JOIN naijue_erp.purchase_header ph ON ph.id=pl.purchase_id JOIN naijue_erp.sku sk ON sk.id=pl.sku_id
    WHERE ph.status='APPROVED' AND (ph.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch ib WHERE ib.id=ph.import_batch_id AND ib.status='IMPORTED')) AND pl.is_current=true AND pl.unit_price>0
      AND sk.product_id IN (SELECT DISTINCT product_id FROM sale_dates)
    GROUP BY sk.product_id, ph.business_date
  ), daily_pos AS (
    SELECT product_id, business_date,
      (ARRAY_AGG(unit_price ORDER BY approved_at DESC NULLS LAST, purchase_id DESC, line_no DESC))[1] AS last_price,
      (ARRAY_AGG(unit_price ORDER BY approved_at ASC NULLS LAST, purchase_id ASC, line_no ASC))[1] AS first_price
    FROM (
      SELECT sk.product_id, ph.business_date, pl.unit_price, ph.approved_at, ph.id AS purchase_id, pl.line_no
      FROM naijue_erp.purchase_line pl JOIN naijue_erp.purchase_header ph ON ph.id=pl.purchase_id JOIN naijue_erp.sku sk ON sk.id=pl.sku_id
      WHERE ph.status='APPROVED' AND (ph.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch ib WHERE ib.id=ph.import_batch_id AND ib.status='IMPORTED')) AND ph.business_type='PURCHASE' AND pl.is_current=true AND pl.quantity>0 AND pl.unit_price>0
        AND sk.product_id IN (SELECT DISTINCT product_id FROM sale_dates)
    ) t GROUP BY product_id, business_date
  ), timeline AS (
    SELECT COALESCE(s.product_id, p.product_id, pos.product_id) AS product_id,
      COALESCE(s.business_date, p.business_date, pos.business_date) AS business_date,
      (s.product_id IS NOT NULL) AS is_sale, COALESCE(p.day_qty,0)::numeric AS day_qty, COALESCE(p.day_amt,0)::numeric AS day_amt, pos.last_price, pos.first_price
    FROM sale_dates s
    FULL OUTER JOIN daily_p p ON p.product_id=s.product_id AND p.business_date=s.business_date
    FULL OUTER JOIN daily_pos pos ON pos.product_id=COALESCE(s.product_id,p.product_id) AND pos.business_date=COALESCE(s.business_date,p.business_date)
  ), windowed AS (
    SELECT product_id, business_date, is_sale,
      SUM(day_qty) OVER (PARTITION BY product_id ORDER BY business_date ASC ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS cum_qty,
      SUM(day_amt) OVER (PARTITION BY product_id ORDER BY business_date ASC ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS cum_amt,
      COUNT(last_price) OVER (PARTITION BY product_id ORDER BY business_date ASC ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS prev_grp, last_price,
      COUNT(first_price) OVER (PARTITION BY product_id ORDER BY business_date DESC ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS next_grp, first_price
    FROM timeline
  ), filled AS (
    SELECT product_id, business_date, cum_qty, cum_amt,
      CASE WHEN prev_grp > 0 THEN MAX(last_price) OVER (PARTITION BY product_id, prev_grp) ELSE NULL END AS lb_price,
      CASE WHEN next_grp > 0 THEN MAX(first_price) OVER (PARTITION BY product_id, next_grp) ELSE NULL END AS fa_price
    FROM windowed WHERE is_sale OR last_price IS NOT NULL OR first_price IS NOT NULL
  ), resolved AS (
    SELECT f.product_id, f.business_date,
      CASE WHEN COALESCE(f.cum_qty,0)>0 AND COALESCE(f.cum_amt,0)>0 AND ROUND(f.cum_amt/f.cum_qty,2)>0 AND ROUND(f.cum_amt/f.cum_qty,2)<=9999999999999999.99 THEN ROUND(f.cum_amt/f.cum_qty,2) WHEN COALESCE(f.lb_price,0)>0 THEN f.lb_price WHEN COALESCE(f.fa_price,0)>0 THEN f.fa_price WHEN COALESCE(pcs.reference_cost,0)>0 THEN pcs.reference_cost WHEN COALESCE(p.purchase_price,0)>0 THEN p.purchase_price ELSE 0::numeric(18,2) END AS unit_cost,
      CASE WHEN COALESCE(f.cum_qty,0)>0 AND COALESCE(f.cum_amt,0)>0 AND ROUND(f.cum_amt/f.cum_qty,2)>0 AND ROUND(f.cum_amt/f.cum_qty,2)<=9999999999999999.99 THEN 'PURCHASE_AVG' WHEN COALESCE(f.lb_price,0)>0 THEN 'PURCHASE_LATEST' WHEN COALESCE(f.fa_price,0)>0 THEN 'PURCHASE_LATEST' WHEN COALESCE(pcs.reference_cost,0)>0 THEN 'REFERENCE_COST' WHEN COALESCE(p.purchase_price,0)>0 THEN 'PRODUCT_PURCHASE_PRICE' ELSE 'MISSING' END AS cost_source
    FROM filled f JOIN sale_dates sd ON sd.product_id=f.product_id AND sd.business_date=f.business_date
    JOIN naijue_erp.product p ON p.id=f.product_id LEFT JOIN naijue_erp.product_cost_state pcs ON pcs.product_id=f.product_id
  )
  INSERT INTO naijue_erp.sales_line_cost_snapshot (sales_line_id, unit_cost, cost_source, snapped_at)
  SELECT tl.sales_line_id, COALESCE(rp.unit_cost,0::numeric(18,2)), COALESCE(rp.cost_source,'MISSING'), now()
  FROM target_lines tl LEFT JOIN resolved rp ON rp.product_id=tl.product_id AND rp.business_date=tl.business_date
  ON CONFLICT (sales_line_id) DO UPDATE SET
    unit_cost = CASE WHEN p_overwrite THEN EXCLUDED.unit_cost ELSE naijue_erp.sales_line_cost_snapshot.unit_cost END,
    cost_source = CASE WHEN p_overwrite THEN EXCLUDED.cost_source ELSE naijue_erp.sales_line_cost_snapshot.cost_source END,
    snapped_at = CASE WHEN p_overwrite THEN now() ELSE naijue_erp.sales_line_cost_snapshot.snapped_at END;
END; $$;
ALTER FUNCTION naijue_erp.backfill_historical_sales_cost_snapshots(boolean) OWNER TO erp35_owner_20261110_r3;
REVOKE ALL ON FUNCTION naijue_erp.backfill_historical_sales_cost_snapshots(boolean) FROM PUBLIC;

CREATE OR REPLACE FUNCTION naijue_erp.trg_purchase_header_refresh_cost() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = naijue_erp, pg_catalog AS $$
DECLARE v_ids uuid[]; v_pid uuid;
BEGIN
  IF TG_OP='DELETE' THEN v_pid := OLD.id;
  ELSE
    IF TG_OP='UPDATE' AND OLD.status IS NOT DISTINCT FROM NEW.status AND OLD.business_type IS NOT DISTINCT FROM NEW.business_type AND OLD.business_date IS NOT DISTINCT FROM NEW.business_date THEN RETURN NEW; END IF;
    IF TG_OP='INSERT' AND NEW.status<>'APPROVED' THEN RETURN NEW; END IF;
    v_pid := NEW.id;
  END IF;
  SELECT ARRAY(SELECT DISTINCT sk.product_id FROM naijue_erp.purchase_line pl JOIN naijue_erp.sku sk ON sk.id=pl.sku_id WHERE pl.purchase_id=v_pid) INTO v_ids;
  PERFORM naijue_erp.refresh_product_cost_state(v_ids);
  RETURN COALESCE(NEW, OLD);
END; $$;
ALTER FUNCTION naijue_erp.trg_purchase_header_refresh_cost() OWNER TO erp35_owner_20261110_r3;
REVOKE ALL ON FUNCTION naijue_erp.trg_purchase_header_refresh_cost() FROM PUBLIC;
DROP TRIGGER IF EXISTS trg_purchase_header_refresh_cost ON naijue_erp.purchase_header;
CREATE TRIGGER trg_purchase_header_refresh_cost AFTER INSERT OR UPDATE OF status, business_type, business_date OR DELETE ON naijue_erp.purchase_header FOR EACH ROW EXECUTE FUNCTION naijue_erp.trg_purchase_header_refresh_cost();

CREATE OR REPLACE FUNCTION naijue_erp.trg_purchase_line_refresh_cost() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = naijue_erp, pg_catalog AS $$
DECLARE v_status text; v_ids uuid[] := ARRAY[]::uuid[]; v_p uuid;
BEGIN
  SELECT status INTO v_status FROM naijue_erp.purchase_header WHERE id = COALESCE(NEW.purchase_id, OLD.purchase_id);
  IF v_status IS DISTINCT FROM 'APPROVED' THEN RETURN COALESCE(NEW, OLD); END IF;
  IF TG_OP IN ('INSERT','UPDATE') AND NEW.sku_id IS NOT NULL THEN SELECT product_id INTO v_p FROM naijue_erp.sku WHERE id=NEW.sku_id; IF v_p IS NOT NULL THEN v_ids := array_append(v_ids, v_p); END IF; END IF;
  IF TG_OP IN ('DELETE','UPDATE') AND OLD.sku_id IS NOT NULL AND (TG_OP='DELETE' OR OLD.sku_id IS DISTINCT FROM NEW.sku_id) THEN SELECT product_id INTO v_p FROM naijue_erp.sku WHERE id=OLD.sku_id; IF v_p IS NOT NULL THEN v_ids := array_append(v_ids, v_p); END IF; END IF;
  PERFORM naijue_erp.refresh_product_cost_state(v_ids);
  RETURN COALESCE(NEW, OLD);
END; $$;
ALTER FUNCTION naijue_erp.trg_purchase_line_refresh_cost() OWNER TO erp35_owner_20261110_r3;
REVOKE ALL ON FUNCTION naijue_erp.trg_purchase_line_refresh_cost() FROM PUBLIC;
DROP TRIGGER IF EXISTS trg_purchase_line_refresh_cost ON naijue_erp.purchase_line;
CREATE TRIGGER trg_purchase_line_refresh_cost AFTER INSERT OR UPDATE OF sku_id, quantity, unit_price, line_amount, is_current OR DELETE ON naijue_erp.purchase_line FOR EACH ROW EXECUTE FUNCTION naijue_erp.trg_purchase_line_refresh_cost();

CREATE OR REPLACE FUNCTION naijue_erp.trg_sales_header_cost_snapshot() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = naijue_erp, pg_catalog AS $$
BEGIN
  IF (TG_OP='INSERT' AND NEW.status='APPROVED') OR (TG_OP='UPDATE' AND (OLD.status IS DISTINCT FROM NEW.status OR (NEW.status='APPROVED' AND OLD.business_date IS DISTINCT FROM NEW.business_date))) THEN
    PERFORM naijue_erp.refresh_sales_cost_snapshot(NEW.id);
  END IF;
  RETURN NEW;
END; $$;
ALTER FUNCTION naijue_erp.trg_sales_header_cost_snapshot() OWNER TO erp35_owner_20261110_r3;
REVOKE ALL ON FUNCTION naijue_erp.trg_sales_header_cost_snapshot() FROM PUBLIC;
DROP TRIGGER IF EXISTS trg_sales_header_cost_snapshot ON naijue_erp.sales_header;
CREATE TRIGGER trg_sales_header_cost_snapshot AFTER INSERT OR UPDATE OF status, business_date ON naijue_erp.sales_header FOR EACH ROW EXECUTE FUNCTION naijue_erp.trg_sales_header_cost_snapshot();

CREATE OR REPLACE FUNCTION naijue_erp.trg_sales_line_cost_snapshot() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = naijue_erp, pg_catalog AS $$
DECLARE v_status text; v_bdate date; v_pub boolean; v_prod uuid; v_cost numeric(18,2); v_src text;
BEGIN
  IF TG_OP='UPDATE' AND OLD.is_current=true AND NEW.is_current=false THEN DELETE FROM naijue_erp.sales_line_cost_snapshot WHERE sales_line_id=NEW.id; RETURN NEW; END IF;
  IF NEW.is_current=false THEN RETURN NEW; END IF;
  SELECT sh.status, sh.business_date, (sh.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch ib WHERE ib.id=sh.import_batch_id AND ib.status='IMPORTED'))
  INTO v_status, v_bdate, v_pub FROM naijue_erp.sales_header sh WHERE sh.id=NEW.sales_id;
  IF v_status IS DISTINCT FROM 'APPROVED' OR NOT COALESCE(v_pub, false) THEN RETURN NEW; END IF;
  SELECT product_id INTO v_prod FROM naijue_erp.sku WHERE id=NEW.sku_id;
  SELECT rc.unit_cost, rc.cost_source INTO v_cost, v_src FROM naijue_erp.resolve_sales_unit_cost(v_prod, v_bdate) rc;
  INSERT INTO naijue_erp.sales_line_cost_snapshot (sales_line_id, unit_cost, cost_source, snapped_at) VALUES (NEW.id, COALESCE(v_cost,0), COALESCE(v_src,'MISSING'), now())
  ON CONFLICT (sales_line_id) DO UPDATE SET unit_cost=EXCLUDED.unit_cost, cost_source=EXCLUDED.cost_source, snapped_at=now();
  RETURN NEW;
END; $$;
ALTER FUNCTION naijue_erp.trg_sales_line_cost_snapshot() OWNER TO erp35_owner_20261110_r3;
REVOKE ALL ON FUNCTION naijue_erp.trg_sales_line_cost_snapshot() FROM PUBLIC;
DROP TRIGGER IF EXISTS trg_sales_line_cost_snapshot ON naijue_erp.sales_line;
CREATE TRIGGER trg_sales_line_cost_snapshot AFTER INSERT OR UPDATE OF is_current, sku_id ON naijue_erp.sales_line FOR EACH ROW EXECUTE FUNCTION naijue_erp.trg_sales_line_cost_snapshot();

CREATE OR REPLACE FUNCTION naijue_erp.trg_import_batch_publish_cost() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = naijue_erp, pg_catalog AS $$
BEGIN
  IF NEW.status = 'IMPORTED' AND OLD.status IS DISTINCT FROM 'IMPORTED' THEN
    PERFORM naijue_erp.backfill_historical_sales_cost_snapshots(false);
  END IF;
  RETURN NEW;
END; $$;
ALTER FUNCTION naijue_erp.trg_import_batch_publish_cost() OWNER TO erp35_owner_20261110_r3;
REVOKE ALL ON FUNCTION naijue_erp.trg_import_batch_publish_cost() FROM PUBLIC;
DROP TRIGGER IF EXISTS trg_import_batch_publish_cost ON naijue_erp.import_batch;
CREATE TRIGGER trg_import_batch_publish_cost AFTER UPDATE OF status ON naijue_erp.import_batch FOR EACH ROW EXECUTE FUNCTION naijue_erp.trg_import_batch_publish_cost();

SELECT naijue_erp.backfill_historical_sales_cost_snapshots(false);
COMMIT;
