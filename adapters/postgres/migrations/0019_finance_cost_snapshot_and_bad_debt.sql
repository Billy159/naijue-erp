-- Idempotent migration: PARTY_ADJUST P&L flag + product_cost_state + sales_line_cost_snapshot
BEGIN ISOLATION LEVEL READ COMMITTED;

ALTER TABLE naijue_erp.finance_document ADD COLUMN IF NOT EXISTS include_in_profit boolean NOT NULL DEFAULT false;
UPDATE naijue_erp.finance_document SET include_in_profit = true
WHERE doc_kind = 'PARTY_ADJUST' AND source_number LIKE '%-DISC' AND include_in_profit = false;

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
  INSERT INTO naijue_erp.product_cost_state (product_id, avg_purchase_cost, latest_purchase_cost, updated_at)
  SELECT t.product_id,
    CASE WHEN COALESCE(agg.net_qty,0)>0 AND COALESCE(agg.net_amt,0)>0 THEN ROUND(agg.net_amt/agg.net_qty,2) ELSE NULL END,
    lat.unit_price, now()
  FROM (SELECT DISTINCT unnest(p_product_ids) AS product_id) t
  JOIN naijue_erp.product p ON p.id = t.product_id
  LEFT JOIN (
    SELECT sk.product_id,
      SUM(CASE WHEN ph.business_type='RETURN' THEN -pl.quantity ELSE pl.quantity END)::numeric AS net_qty,
      SUM(CASE WHEN ph.business_type='RETURN' THEN -pl.line_amount ELSE pl.line_amount END)::numeric AS net_amt
    FROM naijue_erp.purchase_line pl JOIN naijue_erp.purchase_header ph ON ph.id=pl.purchase_id JOIN naijue_erp.sku sk ON sk.id=pl.sku_id
    WHERE ph.status='APPROVED' AND pl.is_current=true AND pl.unit_price>0 AND sk.product_id=ANY(p_product_ids) GROUP BY sk.product_id
  ) agg ON agg.product_id = t.product_id
  LEFT JOIN LATERAL (
    SELECT pl.unit_price FROM naijue_erp.purchase_line pl JOIN naijue_erp.purchase_header ph ON ph.id=pl.purchase_id JOIN naijue_erp.sku sk ON sk.id=pl.sku_id
    WHERE ph.status='APPROVED' AND ph.business_type='PURCHASE' AND pl.is_current=true AND pl.unit_price>0 AND sk.product_id=t.product_id
    ORDER BY ph.business_date DESC, ph.approved_at DESC NULLS LAST, ph.id DESC, pl.line_no DESC LIMIT 1
  ) lat ON true
  ON CONFLICT (product_id) DO UPDATE SET avg_purchase_cost=EXCLUDED.avg_purchase_cost, latest_purchase_cost=EXCLUDED.latest_purchase_cost, updated_at=now();
END; $$;
ALTER FUNCTION naijue_erp.refresh_product_cost_state(uuid[]) OWNER TO erp35_owner_20261110_r3;
GRANT EXECUTE ON FUNCTION naijue_erp.refresh_product_cost_state(uuid[]) TO erp_unified27_runtime_2393dbc6db9581c2;

CREATE OR REPLACE FUNCTION naijue_erp.refresh_sales_cost_snapshot(p_sales_id uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = naijue_erp, pg_catalog AS $$
DECLARE v_status text;
BEGIN
  SELECT status INTO v_status FROM naijue_erp.sales_header WHERE id = p_sales_id;
  IF v_status IS DISTINCT FROM 'APPROVED' THEN
    DELETE FROM naijue_erp.sales_line_cost_snapshot s USING naijue_erp.sales_line sl WHERE s.sales_line_id=sl.id AND sl.sales_id=p_sales_id; RETURN;
  END IF;
  DELETE FROM naijue_erp.sales_line_cost_snapshot s USING naijue_erp.sales_line sl WHERE s.sales_line_id=sl.id AND sl.sales_id=p_sales_id AND sl.is_current=false;
  INSERT INTO naijue_erp.sales_line_cost_snapshot (sales_line_id, unit_cost, cost_source, snapped_at)
  SELECT sl.id,
    COALESCE(NULLIF(pcs.avg_purchase_cost,0), NULLIF(pcs.latest_purchase_cost,0), NULLIF(pcs.reference_cost,0), NULLIF(p.purchase_price,0), 0)::numeric(18,2),
    CASE WHEN COALESCE(pcs.avg_purchase_cost,0)>0 THEN 'PURCHASE_AVG' WHEN COALESCE(pcs.latest_purchase_cost,0)>0 THEN 'PURCHASE_LATEST' WHEN COALESCE(pcs.reference_cost,0)>0 THEN 'REFERENCE_COST' WHEN COALESCE(p.purchase_price,0)>0 THEN 'PRODUCT_PURCHASE_PRICE' ELSE 'MISSING' END,
    now()
  FROM naijue_erp.sales_line sl LEFT JOIN naijue_erp.sku sk ON sk.id=sl.sku_id LEFT JOIN naijue_erp.product p ON p.id=sk.product_id LEFT JOIN naijue_erp.product_cost_state pcs ON pcs.product_id=p.id
  WHERE sl.sales_id = p_sales_id AND sl.is_current = true
  ON CONFLICT (sales_line_id) DO UPDATE SET unit_cost=EXCLUDED.unit_cost, cost_source=EXCLUDED.cost_source, snapped_at=now();
END; $$;
ALTER FUNCTION naijue_erp.refresh_sales_cost_snapshot(uuid) OWNER TO erp35_owner_20261110_r3;
GRANT EXECUTE ON FUNCTION naijue_erp.refresh_sales_cost_snapshot(uuid) TO erp_unified27_runtime_2393dbc6db9581c2;

CREATE OR REPLACE FUNCTION naijue_erp.backfill_historical_sales_cost_snapshots(p_overwrite boolean DEFAULT false) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = naijue_erp, pg_catalog AS $$
BEGIN
  PERFORM naijue_erp.refresh_product_cost_state(ARRAY(SELECT DISTINCT sk.product_id FROM naijue_erp.purchase_line pl JOIN naijue_erp.purchase_header ph ON ph.id=pl.purchase_id JOIN naijue_erp.sku sk ON sk.id=pl.sku_id WHERE ph.status='APPROVED' AND pl.is_current=true AND pl.unit_price>0));
  DELETE FROM naijue_erp.sales_line_cost_snapshot s USING naijue_erp.sales_line sl JOIN naijue_erp.sales_header sh ON sh.id=sl.sales_id WHERE s.sales_line_id=sl.id AND (sh.status<>'APPROVED' OR sl.is_current=false);
  WITH daily_p AS (
    SELECT sk.product_id, ph.business_date,
      SUM(CASE WHEN ph.business_type='RETURN' THEN -pl.quantity ELSE pl.quantity END)::numeric AS day_qty,
      SUM(CASE WHEN ph.business_type='RETURN' THEN -pl.line_amount ELSE pl.line_amount END)::numeric AS day_amt
    FROM naijue_erp.purchase_line pl JOIN naijue_erp.purchase_header ph ON ph.id=pl.purchase_id JOIN naijue_erp.sku sk ON sk.id=pl.sku_id
    WHERE ph.status='APPROVED' AND pl.is_current=true AND pl.unit_price>0 GROUP BY sk.product_id, ph.business_date
  ), cum_p AS (
    SELECT product_id, business_date,
      SUM(day_qty) OVER (PARTITION BY product_id ORDER BY business_date ASC ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS cum_qty,
      SUM(day_amt) OVER (PARTITION BY product_id ORDER BY business_date ASC ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS cum_amt
    FROM daily_p
  ), pos_p AS (
    SELECT sk.product_id, ph.business_date, pl.unit_price, ph.approved_at, ph.id AS purchase_id, pl.line_no
    FROM naijue_erp.purchase_line pl JOIN naijue_erp.purchase_header ph ON ph.id=pl.purchase_id JOIN naijue_erp.sku sk ON sk.id=pl.sku_id
    WHERE ph.status='APPROVED' AND ph.business_type='PURCHASE' AND pl.is_current=true AND pl.unit_price>0
  ), pairs AS (
    SELECT DISTINCT sk.product_id, sh.business_date FROM naijue_erp.sales_line sl JOIN naijue_erp.sales_header sh ON sh.id=sl.sales_id JOIN naijue_erp.sku sk ON sk.id=sl.sku_id WHERE sh.status='APPROVED' AND sl.is_current=true
  ), resolved AS (
    SELECT dp.product_id, dp.business_date,
      CASE WHEN COALESCE(cp.cum_qty,0)>0 AND COALESCE(cp.cum_amt,0)>0 THEN ROUND(cp.cum_amt/cp.cum_qty,2) WHEN COALESCE(lb.unit_price,0)>0 THEN lb.unit_price WHEN COALESCE(fa.unit_price,0)>0 THEN fa.unit_price WHEN COALESCE(pcs.reference_cost,0)>0 THEN pcs.reference_cost WHEN COALESCE(p.purchase_price,0)>0 THEN p.purchase_price ELSE 0::numeric(18,2) END AS unit_cost,
      CASE WHEN COALESCE(cp.cum_qty,0)>0 AND COALESCE(cp.cum_amt,0)>0 THEN 'PURCHASE_AVG' WHEN COALESCE(lb.unit_price,0)>0 THEN 'PURCHASE_LATEST' WHEN COALESCE(fa.unit_price,0)>0 THEN 'PURCHASE_LATEST' WHEN COALESCE(pcs.reference_cost,0)>0 THEN 'REFERENCE_COST' WHEN COALESCE(p.purchase_price,0)>0 THEN 'PRODUCT_PURCHASE_PRICE' ELSE 'MISSING' END AS cost_source
    FROM pairs dp JOIN naijue_erp.product p ON p.id=dp.product_id LEFT JOIN naijue_erp.product_cost_state pcs ON pcs.product_id=dp.product_id
    LEFT JOIN LATERAL (SELECT cum_qty, cum_amt FROM cum_p c WHERE c.product_id=dp.product_id AND c.business_date<=dp.business_date ORDER BY c.business_date DESC LIMIT 1) cp ON true
    LEFT JOIN LATERAL (SELECT unit_price FROM pos_p pp WHERE pp.product_id=dp.product_id AND pp.business_date<=dp.business_date ORDER BY pp.business_date DESC, pp.approved_at DESC NULLS LAST, pp.purchase_id DESC, pp.line_no DESC LIMIT 1) lb ON true
    LEFT JOIN LATERAL (SELECT unit_price FROM pos_p pp WHERE pp.product_id=dp.product_id AND pp.business_date>dp.business_date ORDER BY pp.business_date ASC, pp.approved_at ASC NULLS LAST, pp.purchase_id ASC, pp.line_no ASC LIMIT 1) fa ON true
  )
  INSERT INTO naijue_erp.sales_line_cost_snapshot (sales_line_id, unit_cost, cost_source, snapped_at)
  SELECT sl.id, COALESCE(rp.unit_cost,0::numeric(18,2)), COALESCE(rp.cost_source,'MISSING'), now()
  FROM naijue_erp.sales_line sl JOIN naijue_erp.sales_header sh ON sh.id=sl.sales_id LEFT JOIN naijue_erp.sku sk ON sk.id=sl.sku_id LEFT JOIN resolved rp ON rp.product_id=sk.product_id AND rp.business_date=sh.business_date
  WHERE sh.status='APPROVED' AND sl.is_current=true
  ON CONFLICT (sales_line_id) DO UPDATE SET
    unit_cost = CASE WHEN p_overwrite THEN EXCLUDED.unit_cost ELSE naijue_erp.sales_line_cost_snapshot.unit_cost END,
    cost_source = CASE WHEN p_overwrite THEN EXCLUDED.cost_source ELSE naijue_erp.sales_line_cost_snapshot.cost_source END,
    snapped_at = CASE WHEN p_overwrite THEN now() ELSE naijue_erp.sales_line_cost_snapshot.snapped_at END;
END; $$;
ALTER FUNCTION naijue_erp.backfill_historical_sales_cost_snapshots(boolean) OWNER TO erp35_owner_20261110_r3;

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
DROP TRIGGER IF EXISTS trg_purchase_line_refresh_cost ON naijue_erp.purchase_line;
CREATE TRIGGER trg_purchase_line_refresh_cost AFTER INSERT OR UPDATE OF sku_id, quantity, unit_price, line_amount, is_current OR DELETE ON naijue_erp.purchase_line FOR EACH ROW EXECUTE FUNCTION naijue_erp.trg_purchase_line_refresh_cost();

CREATE OR REPLACE FUNCTION naijue_erp.trg_sales_header_cost_snapshot() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = naijue_erp, pg_catalog AS $$
BEGIN
  IF (TG_OP='INSERT' AND NEW.status='APPROVED') OR (TG_OP='UPDATE' AND OLD.status IS DISTINCT FROM NEW.status) THEN PERFORM naijue_erp.refresh_sales_cost_snapshot(NEW.id); END IF;
  RETURN NEW;
END; $$;
ALTER FUNCTION naijue_erp.trg_sales_header_cost_snapshot() OWNER TO erp35_owner_20261110_r3;
DROP TRIGGER IF EXISTS trg_sales_header_cost_snapshot ON naijue_erp.sales_header;
CREATE TRIGGER trg_sales_header_cost_snapshot AFTER INSERT OR UPDATE OF status ON naijue_erp.sales_header FOR EACH ROW EXECUTE FUNCTION naijue_erp.trg_sales_header_cost_snapshot();

CREATE OR REPLACE FUNCTION naijue_erp.trg_sales_line_cost_snapshot() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = naijue_erp, pg_catalog AS $$
DECLARE v_status text; v_cost numeric(18,2); v_src text;
BEGIN
  IF TG_OP='UPDATE' AND OLD.is_current=true AND NEW.is_current=false THEN DELETE FROM naijue_erp.sales_line_cost_snapshot WHERE sales_line_id=NEW.id; RETURN NEW; END IF;
  IF NEW.is_current=false THEN RETURN NEW; END IF;
  SELECT status INTO v_status FROM naijue_erp.sales_header WHERE id=NEW.sales_id;
  IF v_status IS DISTINCT FROM 'APPROVED' THEN RETURN NEW; END IF;
  SELECT COALESCE(NULLIF(pcs.avg_purchase_cost,0), NULLIF(pcs.latest_purchase_cost,0), NULLIF(pcs.reference_cost,0), NULLIF(p.purchase_price,0), 0)::numeric(18,2),
    CASE WHEN COALESCE(pcs.avg_purchase_cost,0)>0 THEN 'PURCHASE_AVG' WHEN COALESCE(pcs.latest_purchase_cost,0)>0 THEN 'PURCHASE_LATEST' WHEN COALESCE(pcs.reference_cost,0)>0 THEN 'REFERENCE_COST' WHEN COALESCE(p.purchase_price,0)>0 THEN 'PRODUCT_PURCHASE_PRICE' ELSE 'MISSING' END
  INTO v_cost, v_src FROM naijue_erp.sku sk LEFT JOIN naijue_erp.product p ON p.id=sk.product_id LEFT JOIN naijue_erp.product_cost_state pcs ON pcs.product_id=p.id WHERE sk.id=NEW.sku_id;
  INSERT INTO naijue_erp.sales_line_cost_snapshot (sales_line_id, unit_cost, cost_source, snapped_at) VALUES (NEW.id, COALESCE(v_cost,0), COALESCE(v_src,'MISSING'), now())
  ON CONFLICT (sales_line_id) DO UPDATE SET unit_cost=EXCLUDED.unit_cost, cost_source=EXCLUDED.cost_source, snapped_at=now();
  RETURN NEW;
END; $$;
ALTER FUNCTION naijue_erp.trg_sales_line_cost_snapshot() OWNER TO erp35_owner_20261110_r3;
DROP TRIGGER IF EXISTS trg_sales_line_cost_snapshot ON naijue_erp.sales_line;
CREATE TRIGGER trg_sales_line_cost_snapshot AFTER INSERT OR UPDATE OF is_current, sku_id ON naijue_erp.sales_line FOR EACH ROW EXECUTE FUNCTION naijue_erp.trg_sales_line_cost_snapshot();

SELECT naijue_erp.backfill_historical_sales_cost_snapshots(false);
COMMIT;
