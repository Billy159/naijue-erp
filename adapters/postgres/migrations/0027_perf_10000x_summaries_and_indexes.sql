-- Idempotent 10000x full-system performance migration: MVCC domain touch table, daily hall sales/cost summaries, and trigram/collation indexes.
BEGIN ISOLATION LEVEL READ COMMITTED;

CREATE TABLE IF NOT EXISTS naijue_erp.system_domain_touch (
  domain_key text PRIMARY KEY, rev bigint NOT NULL DEFAULT 1, xid xid8 NOT NULL
);
CREATE TABLE IF NOT EXISTS naijue_erp.hall_daily_performance_summary (
  business_date date NOT NULL, hall_key text NOT NULL, hall_id uuid,
  sales_count integer NOT NULL DEFAULT 0, net_sales numeric NOT NULL DEFAULT 0,
  sales_qty numeric NOT NULL DEFAULT 0, return_qty numeric NOT NULL DEFAULT 0,
  sales_amount numeric NOT NULL DEFAULT 0, return_amount numeric NOT NULL DEFAULT 0,
  snapshot_cost numeric NOT NULL DEFAULT 0, total_lines integer NOT NULL DEFAULT 0,
  snap_priced_lines integer NOT NULL DEFAULT 0, PRIMARY KEY (business_date, hall_key)
);
CREATE INDEX IF NOT EXISTS idx_hall_daily_perf_hall_date ON naijue_erp.hall_daily_performance_summary (hall_key, business_date);
CREATE TABLE IF NOT EXISTS naijue_erp.hall_daily_unpriced_sales_summary (
  business_date date NOT NULL, hall_key text NOT NULL, hall_id uuid,
  product_id uuid NOT NULL REFERENCES naijue_erp.product(id) ON DELETE CASCADE,
  qty_sum numeric NOT NULL DEFAULT 0, line_count integer NOT NULL DEFAULT 0,
  PRIMARY KEY (business_date, hall_key, product_id)
);

CREATE INDEX IF NOT EXISTS idx_sku_barcode_c_collate ON naijue_erp.sku_barcode (barcode COLLATE "C") INCLUDE (id, sku_id, barcode_kind, enabled);
CREATE INDEX IF NOT EXISTS idx_purchase_line_current_purchase_sku ON naijue_erp.purchase_line (purchase_id) INCLUDE (sku_id) WHERE is_current = true;
DO $$
DECLARE v_ext_schema text;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_available_extensions WHERE name = 'pg_trgm') THEN
    CREATE EXTENSION IF NOT EXISTS pg_trgm;
    SELECT n.nspname INTO v_ext_schema FROM pg_catalog.pg_extension e JOIN pg_catalog.pg_namespace n ON n.oid = e.extnamespace WHERE e.extname = 'pg_trgm';
    IF v_ext_schema IS NOT NULL THEN
      EXECUTE format('CREATE INDEX IF NOT EXISTS idx_sku_code_trgm ON naijue_erp.sku USING gin (sku_code %I.gin_trgm_ops) WHERE enabled = true', v_ext_schema);
      EXECUTE format('CREATE INDEX IF NOT EXISTS idx_sku_barcode_trgm ON naijue_erp.sku_barcode USING gin (barcode %I.gin_trgm_ops) WHERE enabled = true', v_ext_schema);
      EXECUTE format('CREATE INDEX IF NOT EXISTS idx_product_system_code_trgm ON naijue_erp.product USING gin (system_item_code %I.gin_trgm_ops) WHERE deleted_at IS NULL AND system_item_code IS NOT NULL', v_ext_schema);
      EXECUTE format('CREATE INDEX IF NOT EXISTS idx_sales_header_number_trgm ON naijue_erp.sales_header USING gin (number %I.gin_trgm_ops)', v_ext_schema);
      EXECUTE format('CREATE INDEX IF NOT EXISTS idx_transfer_header_number_trgm ON naijue_erp.transfer_header USING gin (number %I.gin_trgm_ops)', v_ext_schema);
      EXECUTE format('CREATE INDEX IF NOT EXISTS idx_purchase_header_number_trgm ON naijue_erp.purchase_header USING gin (number %I.gin_trgm_ops)', v_ext_schema);
      EXECUTE format('CREATE INDEX IF NOT EXISTS idx_finance_doc_number_trgm ON naijue_erp.finance_document USING gin (number %I.gin_trgm_ops)', v_ext_schema);
    END IF;
  END IF;
END $$;

DO $$
DECLARE t text;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_attribute WHERE attrelid = 'naijue_erp.hall_daily_performance_summary'::regclass AND attname IN ('net_sales','sales_amount','return_amount','snapshot_cost') AND atttypmod <> -1) THEN
    ALTER TABLE naijue_erp.hall_daily_performance_summary
      ALTER COLUMN net_sales TYPE numeric, ALTER COLUMN sales_amount TYPE numeric,
      ALTER COLUMN return_amount TYPE numeric, ALTER COLUMN snapshot_cost TYPE numeric;
  END IF;
  FOREACH t IN ARRAY ARRAY['system_domain_touch','hall_daily_performance_summary','hall_daily_unpriced_sales_summary'] LOOP
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace JOIN pg_catalog.pg_roles r ON r.oid = c.relowner WHERE n.nspname = 'naijue_erp' AND c.relname = t AND r.rolname <> 'erp35_owner_20261110_r3') THEN
      EXECUTE format('ALTER TABLE naijue_erp.%I OWNER TO erp35_owner_20261110_r3', t);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'naijue_erp' AND c.relname = t AND c.relrowsecurity AND NOT c.relforcerowsecurity) THEN
      EXECUTE format('ALTER TABLE naijue_erp.%I ENABLE ROW LEVEL SECURITY', t);
      EXECUTE format('ALTER TABLE naijue_erp.%I NO FORCE ROW LEVEL SECURITY', t);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_policy WHERE polrelid = ('naijue_erp.' || t)::regclass AND polname = 'standard_published_runtime') THEN
      EXECUTE format('CREATE POLICY standard_published_runtime ON naijue_erp.%I FOR ALL TO erp_unified27_runtime_2393dbc6db9581c2 USING ((SELECT naijue_erp.standard_business_ready())) WITH CHECK (naijue_erp.standard_business_ready())', t);
    END IF;
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE naijue_erp.%I TO erp_unified27_runtime_2393dbc6db9581c2', t);
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION naijue_erp.touch_system_domain(p_domain text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'naijue_erp' AS $$
BEGIN
  IF p_domain IS NULL OR p_domain = '' OR NOT naijue_erp.standard_business_ready() THEN RETURN; END IF;
  INSERT INTO naijue_erp.system_domain_touch (domain_key, rev, xid) VALUES (p_domain, 1, pg_current_xact_id())
  ON CONFLICT (domain_key) DO UPDATE SET rev = naijue_erp.system_domain_touch.rev + 1, xid = pg_current_xact_id();
END; $$;
ALTER FUNCTION naijue_erp.touch_system_domain(text) OWNER TO erp35_owner_20261110_r3;
REVOKE ALL ON FUNCTION naijue_erp.touch_system_domain(text) FROM PUBLIC;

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
      COALESCE(SUM(CASE WHEN sl.id IS NOT NULL AND snap.sales_line_id IS NOT NULL THEN snap.unit_cost * sl.quantity ELSE 0 END), 0) AS doc_snap_cost,
      COUNT(sl.id)::int AS doc_total_lines, COUNT(sl.id) FILTER (WHERE snap.sales_line_id IS NOT NULL AND snap.unit_cost > 0)::int AS doc_snap_priced_lines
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
  WHERE h.status = 'APPROVED' AND snap.sales_line_id IS NULL
    AND (v_all OR (h.business_date = p_date AND (CASE WHEN p_hall_key = 'UNASSIGNED' THEN h.hall_id IS NULL ELSE h.hall_id = p_hall_key::uuid END)))
    AND (h.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch ib WHERE ib.id = h.import_batch_id AND ib.status = 'IMPORTED'))
  GROUP BY h.business_date, COALESCE(h.hall_id::text, 'UNASSIGNED'), h.hall_id, sk.product_id;
END; $$;
ALTER FUNCTION naijue_erp.recompute_hall_daily_performance_summary(date, text) OWNER TO erp35_owner_20261110_r3;
REVOKE ALL ON FUNCTION naijue_erp.recompute_hall_daily_performance_summary(date, text) FROM PUBLIC;

CREATE OR REPLACE FUNCTION naijue_erp.enqueue_perf_v3_dirty(p_kind text, p_k1 text DEFAULT '', p_k2 text DEFAULT '') RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'naijue_erp' AS $$
DECLARE v_cur jsonb; v_key text;
BEGIN
  IF p_kind IS NULL THEN RETURN; END IF;
  v_cur := COALESCE(NULLIF(current_setting('naijue.perf_v3_q', true), ''), '{}')::jsonb;
  v_key := p_kind || ':' || COALESCE(p_k1, '') || ':' || COALESCE(p_k2, '');
  IF NOT (v_cur ? v_key) THEN
    PERFORM set_config('naijue.perf_v3_q', (v_cur || jsonb_build_object(v_key, jsonb_build_array(p_kind, COALESCE(p_k1, ''), COALESCE(p_k2, ''))))::text, true);
  END IF;
END; $$;
ALTER FUNCTION naijue_erp.enqueue_perf_v3_dirty(text, text, text) OWNER TO erp35_owner_20261110_r3;
REVOKE ALL ON FUNCTION naijue_erp.enqueue_perf_v3_dirty(text, text, text) FROM PUBLIC;

CREATE OR REPLACE FUNCTION naijue_erp.trg_perf_v3_domain_sync() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'naijue_erp' AS $$
DECLARE v_old jsonb := '{}'::jsonb; v_new jsonb := '{}'::jsonb; v_bdate date; v_hid uuid; r record;
BEGIN
  IF TG_OP IN ('DELETE', 'UPDATE') THEN v_old := to_jsonb(OLD); END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') THEN v_new := to_jsonb(NEW); END IF;
  IF TG_TABLE_NAME = 'operation_receipt' THEN
    IF v_new->>'status' = 'COMMITTED' AND (v_old->>'status') IS DISTINCT FROM 'COMMITTED' THEN
      IF v_new->>'target_type' = 'IMPORT' AND v_new->>'action' = 'IMPORT_PUBLISH' THEN PERFORM naijue_erp.enqueue_perf_v3_dirty('REBUILD');
      ELSE PERFORM naijue_erp.enqueue_perf_v3_dirty('DOM', 'CATALOG'); END IF;
    END IF;
    RETURN NULL;
  END IF;
  IF TG_TABLE_NAME <> 'import_batch' AND NOT naijue_erp.standard_business_ready() THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF; RETURN NEW;
  END IF;
  IF TG_TABLE_NAME = 'import_batch' THEN
    IF (v_old->>'status') = 'IMPORTED' OR (v_new->>'status') = 'IMPORTED' THEN PERFORM naijue_erp.enqueue_perf_v3_dirty('REBUILD'); END IF;
  ELSIF TG_TABLE_NAME = 'sales_header' THEN
    PERFORM naijue_erp.enqueue_perf_v3_dirty('DOM', 'SALES');
    IF (v_old->>'status') = 'APPROVED' OR (v_new->>'status') = 'APPROVED' THEN
      PERFORM naijue_erp.enqueue_perf_v3_dirty('DOM', 'FINANCE');
      FOR r IN SELECT DISTINCT d, hk FROM (VALUES (v_old->>'business_date', COALESCE(v_old->>'hall_id', 'UNASSIGNED')), (v_new->>'business_date', COALESCE(v_new->>'hall_id', 'UNASSIGNED'))) v(d, hk) WHERE d IS NOT NULL LOOP
        PERFORM naijue_erp.enqueue_perf_v3_dirty('PERF_DAY', r.d, r.hk);
      END LOOP;
    END IF;
  ELSIF TG_TABLE_NAME = 'sales_line' THEN
    PERFORM naijue_erp.enqueue_perf_v3_dirty('DOM', 'SALES');
    SELECT business_date, hall_id INTO v_bdate, v_hid FROM naijue_erp.sales_header WHERE id = COALESCE((v_new->>'sales_id')::uuid, (v_old->>'sales_id')::uuid) AND status = 'APPROVED';
    IF v_bdate IS NOT NULL THEN PERFORM naijue_erp.enqueue_perf_v3_dirty('DOM', 'FINANCE'); PERFORM naijue_erp.enqueue_perf_v3_dirty('PERF_DAY', v_bdate::text, COALESCE(v_hid::text, 'UNASSIGNED')); END IF;
  ELSIF TG_TABLE_NAME = 'sales_line_cost_snapshot' THEN
    PERFORM naijue_erp.enqueue_perf_v3_dirty('DOM', 'SALES'); PERFORM naijue_erp.enqueue_perf_v3_dirty('DOM', 'FINANCE');
    SELECT sh.business_date, sh.hall_id INTO v_bdate, v_hid FROM naijue_erp.sales_line sl JOIN naijue_erp.sales_header sh ON sh.id = sl.sales_id WHERE sl.id = COALESCE((v_new->>'sales_line_id')::uuid, (v_old->>'sales_line_id')::uuid) AND sh.status = 'APPROVED';
    IF v_bdate IS NOT NULL THEN PERFORM naijue_erp.enqueue_perf_v3_dirty('PERF_DAY', v_bdate::text, COALESCE(v_hid::text, 'UNASSIGNED')); END IF;
  ELSIF TG_TABLE_NAME IN ('sales_settlement','sales_performance_wecom_config','sales_performance_wecom_log') THEN
    PERFORM naijue_erp.enqueue_perf_v3_dirty('DOM', 'SALES'); PERFORM naijue_erp.enqueue_perf_v3_dirty('DOM', 'FINANCE');
  ELSIF TG_TABLE_NAME IN ('transfer_header','transfer_line') THEN PERFORM naijue_erp.enqueue_perf_v3_dirty('DOM', 'TRANSFERS');
  ELSIF TG_TABLE_NAME IN ('purchase_header','purchase_line') THEN
    PERFORM naijue_erp.enqueue_perf_v3_dirty('DOM', 'PURCHASES'); PERFORM naijue_erp.enqueue_perf_v3_dirty('DOM', 'FINANCE'); PERFORM naijue_erp.enqueue_perf_v3_dirty('DOM', 'PHOTOS');
  ELSIF TG_TABLE_NAME IN ('inventory_balance','inventory_ledger','stocktake_header','stocktake_line') THEN PERFORM naijue_erp.enqueue_perf_v3_dirty('DOM', 'INVENTORY');
  ELSIF TG_TABLE_NAME IN ('finance_document','finance_document_line','finance_document_settlement','finance_category','finance_opening_party','finance_opening_fund','finance_purchase_ap_bridge') THEN
    PERFORM naijue_erp.enqueue_perf_v3_dirty('DOM', 'FINANCE');
  ELSIF TG_TABLE_NAME IN ('product_color_photo','product_image','product_color_photo_config') THEN
    PERFORM naijue_erp.enqueue_perf_v3_dirty('DOM', 'PHOTOS'); PERFORM naijue_erp.enqueue_perf_v3_dirty('DOM', 'CATALOG');
  ELSIF TG_TABLE_NAME IN ('replenishment_order','replenishment_line','replenishment_config','replenishment_tracking_cache') THEN
    PERFORM naijue_erp.enqueue_perf_v3_dirty('DOM', 'REPLENISH');
    IF TG_TABLE_NAME = 'replenishment_config' THEN PERFORM naijue_erp.enqueue_perf_v3_dirty('DOM', 'CATALOG'); END IF;
  ELSIF TG_TABLE_NAME IN ('label_template','label_size_default_mapping','label_product_size_override') THEN PERFORM naijue_erp.enqueue_perf_v3_dirty('DOM', 'LABELS');
  ELSIF TG_TABLE_NAME IN ('product','product_cost_state') THEN PERFORM naijue_erp.enqueue_perf_v3_dirty('DOM', 'CATALOG'); PERFORM naijue_erp.enqueue_perf_v3_dirty('DOM', 'FINANCE');
  ELSE PERFORM naijue_erp.enqueue_perf_v3_dirty('DOM', 'CATALOG'); END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF; RETURN NEW;
END; $$;
ALTER FUNCTION naijue_erp.trg_perf_v3_domain_sync() OWNER TO erp35_owner_20261110_r3;
REVOKE ALL ON FUNCTION naijue_erp.trg_perf_v3_domain_sync() FROM PUBLIC;

CREATE OR REPLACE FUNCTION naijue_erp.trg_perf_v3_domain_flush() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'naijue_erp' AS $$
DECLARE v_raw text := current_setting('naijue.perf_v3_q', true); v_q jsonb; r record; d text;
BEGIN
  IF v_raw IS NULL OR v_raw = '' THEN RETURN NULL; END IF;
  PERFORM set_config('naijue.perf_v3_q', '', true); v_q := v_raw::jsonb;
  IF NOT naijue_erp.standard_business_ready() THEN RETURN NULL; END IF;
  IF v_q ? 'REBUILD::' THEN
    PERFORM naijue_erp.recompute_hall_daily_performance_summary(NULL, NULL);
    FOREACH d IN ARRAY ARRAY['CATALOG','FINANCE','INVENTORY','LABELS','PHOTOS','PURCHASES','REPLENISH','SALES','TRANSFERS'] LOOP PERFORM naijue_erp.touch_system_domain(d); END LOOP;
    RETURN NULL;
  END IF;
  FOR r IN SELECT (value->>1)::date AS d, value->>2 AS hk FROM jsonb_each(v_q) WHERE value->>0 = 'PERF_DAY' ORDER BY 1, 2 LOOP PERFORM naijue_erp.recompute_hall_daily_performance_summary(r.d, r.hk); END LOOP;
  FOR r IN SELECT DISTINCT value->>1 AS dom FROM jsonb_each(v_q) WHERE value->>0 = 'DOM' AND value->>1 <> '' ORDER BY 1 LOOP PERFORM naijue_erp.touch_system_domain(r.dom); END LOOP;
  RETURN NULL;
END; $$;
ALTER FUNCTION naijue_erp.trg_perf_v3_domain_flush() OWNER TO erp35_owner_20261110_r3;
REVOKE ALL ON FUNCTION naijue_erp.trg_perf_v3_domain_flush() FROM PUBLIC;

DO $$
DECLARE t text; d text; v_diffs int;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'operation_receipt','import_batch','import_record','product','sku','sku_barcode','product_category','color','fit','size','size_group','size_group_member','season','barcode_scheme','product_cost_state','supplier','customer','hall','warehouse','staff','user_account','payment_method','payment_account','payment_account_hall',
    'inventory_balance','inventory_ledger','stocktake_header','stocktake_line',
    'sales_header','sales_line','sales_line_cost_snapshot','sales_settlement','sales_performance_wecom_config','sales_performance_wecom_log',
    'transfer_header','transfer_line','purchase_header','purchase_line',
    'finance_document','finance_document_line','finance_document_settlement','finance_category','finance_opening_party','finance_opening_fund','finance_purchase_ap_bridge',
    'product_color_photo','product_image','product_color_photo_config','replenishment_order','replenishment_line','replenishment_config','replenishment_tracking_cache',
    'label_template','label_size_default_mapping','label_product_size_override'
  ] LOOP
    IF to_regclass('naijue_erp.' || t) IS NOT NULL THEN
      IF t = 'sales_header' THEN
        IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE tgrelid = ('naijue_erp.' || t)::regclass AND tgname = 'a_trg_perf_v3_pre_del' AND NOT tgisinternal) THEN
          EXECUTE format('CREATE TRIGGER a_trg_perf_v3_pre_del BEFORE DELETE ON naijue_erp.%I FOR EACH ROW EXECUTE FUNCTION naijue_erp.trg_perf_v3_domain_sync()', t);
        END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE tgrelid = ('naijue_erp.' || t)::regclass AND tgname = 'z_trg_perf_v3_domain_sync' AND NOT tgisinternal) THEN
          EXECUTE format('CREATE TRIGGER z_trg_perf_v3_domain_sync AFTER INSERT OR UPDATE ON naijue_erp.%I FOR EACH ROW EXECUTE FUNCTION naijue_erp.trg_perf_v3_domain_sync()', t);
        END IF;
      ELSE
        IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE tgrelid = ('naijue_erp.' || t)::regclass AND tgname = 'z_trg_perf_v3_domain_sync' AND NOT tgisinternal) THEN
          EXECUTE format('CREATE TRIGGER z_trg_perf_v3_domain_sync AFTER INSERT OR UPDATE OR DELETE ON naijue_erp.%I FOR EACH ROW EXECUTE FUNCTION naijue_erp.trg_perf_v3_domain_sync()', t);
        END IF;
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE tgrelid = ('naijue_erp.' || t)::regclass AND tgname = 'zzz_trg_perf_v3_domain_flush' AND NOT tgisinternal) THEN
        EXECUTE format('CREATE CONSTRAINT TRIGGER zzz_trg_perf_v3_domain_flush AFTER INSERT OR UPDATE OR DELETE ON naijue_erp.%I DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION naijue_erp.trg_perf_v3_domain_flush()', t);
      END IF;
    END IF;
  END LOOP;
  IF naijue_erp.standard_business_ready() THEN
    WITH raw_perf AS (
      SELECT COALESCE(hall_id::text, 'UNASSIGNED') AS hk, SUM(doc_sales_qty) AS sq, SUM(doc_return_qty) AS rq,
        SUM(CASE WHEN business_type = 'RETURN' THEN doc_sales_amt ELSE doc_sales_amt + (net_due - (doc_sales_amt - doc_return_amt)) END) AS sa,
        SUM(CASE WHEN business_type = 'RETURN' THEN doc_return_amt - (net_due - (doc_sales_amt - doc_return_amt)) ELSE doc_return_amt END) AS ra
      FROM (
        SELECT h.id, h.hall_id, h.business_type, h.net_due,
          COALESCE(SUM(CASE WHEN sl.is_gift IS NOT TRUE AND sl.quantity > 0 THEN sl.quantity::numeric ELSE 0 END), 0) AS doc_sales_qty,
          COALESCE(SUM(CASE WHEN sl.quantity > 0 OR (sl.quantity = 0 AND (sl.line_amount - COALESCE(sl.allocated_discount, 0)) >= 0) THEN (sl.line_amount - COALESCE(sl.allocated_discount, 0)) ELSE 0 END), 0) AS doc_sales_amt,
          COALESCE(SUM(CASE WHEN sl.is_gift IS NOT TRUE AND sl.quantity < 0 THEN ABS(sl.quantity::numeric) ELSE 0 END), 0) AS doc_return_qty,
          COALESCE(SUM(CASE WHEN sl.quantity < 0 OR (sl.quantity = 0 AND (sl.line_amount - COALESCE(sl.allocated_discount, 0)) < 0) THEN -(sl.line_amount - COALESCE(sl.allocated_discount, 0)) ELSE 0 END), 0) AS doc_return_amt
        FROM naijue_erp.sales_header h LEFT JOIN naijue_erp.sales_line sl ON sl.sales_id = h.id AND sl.is_current = true
        WHERE h.status = 'APPROVED' AND (h.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch ib WHERE ib.id = h.import_batch_id AND ib.status = 'IMPORTED'))
        GROUP BY h.id, h.hall_id, h.business_type, h.net_due
      ) d GROUP BY 1
    ), sum_perf AS (
      SELECT hall_key AS hk, SUM(sales_qty) AS sq, SUM(return_qty) AS rq, SUM(sales_amount) AS sa, SUM(return_amount) AS ra FROM naijue_erp.hall_daily_performance_summary GROUP BY 1
    )
    SELECT COUNT(*)::int INTO v_diffs FROM raw_perf r FULL OUTER JOIN sum_perf s ON s.hk = r.hk
    WHERE COALESCE(r.sq, 0) IS DISTINCT FROM COALESCE(s.sq, 0) OR COALESCE(r.rq, 0) IS DISTINCT FROM COALESCE(s.rq, 0)
       OR COALESCE(r.sa, 0) IS DISTINCT FROM COALESCE(s.sa, 0) OR COALESCE(r.ra, 0) IS DISTINCT FROM COALESCE(s.ra, 0);
    IF v_diffs <> 0 OR (SELECT COUNT(*) FROM naijue_erp.system_domain_touch WHERE domain_key = ANY(ARRAY['CATALOG','FINANCE','INVENTORY','LABELS','PHOTOS','PURCHASES','REPLENISH','SALES','TRANSFERS'])) < 9 THEN
      PERFORM naijue_erp.recompute_hall_daily_performance_summary(NULL, NULL);
      FOREACH d IN ARRAY ARRAY['CATALOG','FINANCE','INVENTORY','LABELS','PHOTOS','PURCHASES','REPLENISH','SALES','TRANSFERS'] LOOP PERFORM naijue_erp.touch_system_domain(d); END LOOP;
      WITH raw_perf AS (
        SELECT COALESCE(hall_id::text, 'UNASSIGNED') AS hk, SUM(doc_sales_qty) AS sq, SUM(doc_return_qty) AS rq,
          SUM(CASE WHEN business_type = 'RETURN' THEN doc_sales_amt ELSE doc_sales_amt + (net_due - (doc_sales_amt - doc_return_amt)) END) AS sa,
          SUM(CASE WHEN business_type = 'RETURN' THEN doc_return_amt - (net_due - (doc_sales_amt - doc_return_amt)) ELSE doc_return_amt END) AS ra
        FROM (
          SELECT h.id, h.hall_id, h.business_type, h.net_due,
            COALESCE(SUM(CASE WHEN sl.is_gift IS NOT TRUE AND sl.quantity > 0 THEN sl.quantity::numeric ELSE 0 END), 0) AS doc_sales_qty,
            COALESCE(SUM(CASE WHEN sl.quantity > 0 OR (sl.quantity = 0 AND (sl.line_amount - COALESCE(sl.allocated_discount, 0)) >= 0) THEN (sl.line_amount - COALESCE(sl.allocated_discount, 0)) ELSE 0 END), 0) AS doc_sales_amt,
            COALESCE(SUM(CASE WHEN sl.is_gift IS NOT TRUE AND sl.quantity < 0 THEN ABS(sl.quantity::numeric) ELSE 0 END), 0) AS doc_return_qty,
            COALESCE(SUM(CASE WHEN sl.quantity < 0 OR (sl.quantity = 0 AND (sl.line_amount - COALESCE(sl.allocated_discount, 0)) < 0) THEN -(sl.line_amount - COALESCE(sl.allocated_discount, 0)) ELSE 0 END), 0) AS doc_return_amt
          FROM naijue_erp.sales_header h LEFT JOIN naijue_erp.sales_line sl ON sl.sales_id = h.id AND sl.is_current = true
          WHERE h.status = 'APPROVED' AND (h.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch ib WHERE ib.id = h.import_batch_id AND ib.status = 'IMPORTED'))
          GROUP BY h.id, h.hall_id, h.business_type, h.net_due
        ) d GROUP BY 1
      ), sum_perf AS (
        SELECT hall_key AS hk, SUM(sales_qty) AS sq, SUM(return_qty) AS rq, SUM(sales_amount) AS sa, SUM(return_amount) AS ra FROM naijue_erp.hall_daily_performance_summary GROUP BY 1
      )
      SELECT COUNT(*)::int INTO v_diffs FROM raw_perf r FULL OUTER JOIN sum_perf s ON s.hk = r.hk
      WHERE COALESCE(r.sq, 0) IS DISTINCT FROM COALESCE(s.sq, 0) OR COALESCE(r.rq, 0) IS DISTINCT FROM COALESCE(s.rq, 0)
         OR COALESCE(r.sa, 0) IS DISTINCT FROM COALESCE(s.sa, 0) OR COALESCE(r.ra, 0) IS DISTINCT FROM COALESCE(s.ra, 0);
      IF v_diffs <> 0 THEN RAISE EXCEPTION 'PERF_V3_HALL_DAILY_PERFORMANCE_DRIFT: %', v_diffs; END IF;
    END IF;
  END IF;
END $$;

COMMIT;
