BEGIN ISOLATION LEVEL READ COMMITTED;
CREATE INDEX IF NOT EXISTS idx_product_image_color_id ON naijue_erp.product_image (color_id) WHERE color_id IS NOT NULL;

CREATE OR REPLACE FUNCTION naijue_erp.trg_perf_v3_domain_sync() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'naijue_erp' AS $$
DECLARE r record; domain_name text;
BEGIN
  IF TG_TABLE_NAME = 'operation_receipt' THEN
    IF TG_OP <> 'DELETE' AND NEW.status = 'COMMITTED' AND OLD.status IS DISTINCT FROM 'COMMITTED' THEN
      IF NEW.target_type = 'IMPORT' AND NEW.action = 'IMPORT_PUBLISH' THEN
        PERFORM naijue_erp.enqueue_perf_v3_dirty('REBUILD');
      ELSE
        domain_name := CASE NEW.target_type
          WHEN 'SALES' THEN 'SALES' WHEN 'TRANSFER' THEN 'TRANSFERS'
          WHEN 'PURCHASE' THEN 'PURCHASES' WHEN 'STOCKTAKE' THEN 'INVENTORY'
          ELSE CASE WHEN NEW.target_type IN ('PRODUCT','CATEGORY','PRODUCT_CATEGORY','COLOR','FIT','SIZE',
            'SIZE_GROUP','SEASON','SKU','SKU_BARCODE','BARCODE_SCHEME','PRODUCT_IMAGE','SUPPLIER','HALL','WAREHOUSE')
            THEN 'CATALOG' END END;
        IF domain_name IS NOT NULL THEN PERFORM naijue_erp.enqueue_perf_v3_dirty('DOM', domain_name); END IF;
      END IF;
    END IF;
    RETURN NULL;
  END IF;
  IF TG_TABLE_NAME <> 'import_batch' AND NOT naijue_erp.standard_business_ready() THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF; RETURN NEW;
  END IF;
  IF TG_TABLE_NAME = 'import_batch' THEN
    IF (OLD.status) = 'IMPORTED' OR (NEW.status) = 'IMPORTED' THEN PERFORM naijue_erp.enqueue_perf_v3_dirty('REBUILD'); END IF;
  ELSIF TG_TABLE_NAME = 'sales_header' THEN
    PERFORM naijue_erp.enqueue_perf_v3_dirty('DOM', 'SALES');
    IF (OLD.status) = 'APPROVED' OR (NEW.status) = 'APPROVED' THEN
      PERFORM naijue_erp.enqueue_perf_v3_dirty('DOM', 'FINANCE');
      FOR r IN SELECT DISTINCT d, hk FROM (VALUES (OLD.business_date::text, COALESCE(OLD.hall_id::text, 'UNASSIGNED')), (NEW.business_date::text, COALESCE(NEW.hall_id::text, 'UNASSIGNED'))) v(d, hk) WHERE d IS NOT NULL LOOP
        PERFORM naijue_erp.enqueue_perf_v3_dirty('PERF_DAY', r.d, r.hk);
      END LOOP;
    END IF;
  ELSIF TG_TABLE_NAME = 'sales_line' THEN
    PERFORM naijue_erp.enqueue_perf_v3_dirty('DOM', 'SALES');
    FOR r IN
      SELECT DISTINCT sh.business_date AS d, COALESCE(sh.hall_id::text, 'UNASSIGNED') AS hk
      FROM (VALUES ((OLD.sales_id)::uuid), ((NEW.sales_id)::uuid)) v(sid)
      JOIN naijue_erp.sales_header sh ON sh.id = v.sid AND sh.status = 'APPROVED'
      WHERE v.sid IS NOT NULL AND sh.business_date IS NOT NULL
    LOOP
      PERFORM naijue_erp.enqueue_perf_v3_dirty('DOM', 'FINANCE');
      PERFORM naijue_erp.enqueue_perf_v3_dirty('PERF_DAY', r.d::text, r.hk);
    END LOOP;
  ELSIF TG_TABLE_NAME = 'sales_line_cost_snapshot' THEN
    PERFORM naijue_erp.enqueue_perf_v3_dirty('DOM', 'SALES'); PERFORM naijue_erp.enqueue_perf_v3_dirty('DOM', 'FINANCE');
    FOR r IN
      SELECT DISTINCT sh.business_date AS d, COALESCE(sh.hall_id::text, 'UNASSIGNED') AS hk
      FROM (VALUES ((OLD.sales_line_id)::uuid), ((NEW.sales_line_id)::uuid)) v(slid)
      JOIN naijue_erp.sales_line sl ON sl.id = v.slid
      JOIN naijue_erp.sales_header sh ON sh.id = sl.sales_id AND sh.status = 'APPROVED'
      WHERE v.slid IS NOT NULL AND sh.business_date IS NOT NULL
    LOOP
      PERFORM naijue_erp.enqueue_perf_v3_dirty('PERF_DAY', r.d::text, r.hk);
    END LOOP;
  ELSIF TG_TABLE_NAME IN ('sales_settlement','sales_performance_wecom_config','sales_performance_wecom_log') THEN
    PERFORM naijue_erp.enqueue_perf_v3_dirty('DOM', 'SALES'); PERFORM naijue_erp.enqueue_perf_v3_dirty('DOM', 'FINANCE');
  ELSIF TG_TABLE_NAME IN ('transfer_header','transfer_line') THEN PERFORM naijue_erp.enqueue_perf_v3_dirty('DOM', 'TRANSFERS');
  ELSIF TG_TABLE_NAME IN ('purchase_header','purchase_line') THEN
    PERFORM naijue_erp.enqueue_perf_v3_dirty('DOM', 'PURCHASES'); PERFORM naijue_erp.enqueue_perf_v3_dirty('DOM', 'FINANCE'); PERFORM naijue_erp.enqueue_perf_v3_dirty('DOM', 'PHOTOS');
  ELSIF TG_TABLE_NAME IN ('inventory_balance','inventory_ledger','stocktake_header','stocktake_line') THEN PERFORM naijue_erp.enqueue_perf_v3_dirty('DOM', 'INVENTORY');
  ELSIF TG_TABLE_NAME IN ('finance_document','finance_document_line','finance_document_settlement','finance_category','finance_opening_party','finance_opening_fund','finance_purchase_ap_bridge') THEN
    PERFORM naijue_erp.enqueue_perf_v3_dirty('DOM', 'FINANCE');
  ELSIF TG_TABLE_NAME IN ('product_color_photo','product_color_photo_config') THEN
    PERFORM naijue_erp.enqueue_perf_v3_dirty('DOM', 'PHOTOS');
  ELSIF TG_TABLE_NAME = 'product_image' THEN
    PERFORM naijue_erp.enqueue_perf_v3_dirty('DOM', 'PHOTOS');
    -- 0027 installs an AFTER ROW trigger. Only has_images enters the catalogue.
    IF TG_OP = 'INSERT' THEN
      IF NOT EXISTS (SELECT 1 FROM naijue_erp.product_image WHERE product_id = NEW.product_id AND id <> NEW.id) THEN
        PERFORM naijue_erp.enqueue_perf_v3_dirty('DOM', 'CATALOG');
      END IF;
    ELSIF TG_OP = 'DELETE' THEN
      IF NOT EXISTS (SELECT 1 FROM naijue_erp.product_image WHERE product_id = OLD.product_id) THEN
        PERFORM naijue_erp.enqueue_perf_v3_dirty('DOM', 'CATALOG');
      END IF;
    ELSIF TG_OP = 'UPDATE' AND OLD.product_id IS DISTINCT FROM NEW.product_id THEN
      IF NOT EXISTS (SELECT 1 FROM naijue_erp.product_image WHERE product_id = OLD.product_id)
        OR NOT EXISTS (SELECT 1 FROM naijue_erp.product_image WHERE product_id = NEW.product_id AND id <> NEW.id) THEN
        PERFORM naijue_erp.enqueue_perf_v3_dirty('DOM', 'CATALOG');
      END IF;
    END IF;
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
COMMIT;
