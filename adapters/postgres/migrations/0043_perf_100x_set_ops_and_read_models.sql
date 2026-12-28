BEGIN ISOLATION LEVEL READ COMMITTED;
CREATE INDEX IF NOT EXISTS idx_product_image_file_ref ON naijue_erp.product_image (file_ref);
CREATE INDEX IF NOT EXISTS idx_purchase_current_sku_doc ON naijue_erp.purchase_line (sku_id,purchase_id) WHERE is_current;
CREATE INDEX IF NOT EXISTS idx_purchase_current_doc_sku ON naijue_erp.purchase_line (purchase_id,sku_id) WHERE is_current;
-- 0021 already covers product_color_photo(product_id,color_id,slot,display_order,created_at).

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


CREATE OR REPLACE FUNCTION naijue_erp.inventory_key_lock_batch(p_warehouse_ids uuid[], p_sku_ids uuid[]) RETURNS integer
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, naijue_erp, pg_temp AS $$
DECLARE r record; n integer := 0;
BEGIN
  IF cardinality(p_warehouse_ids) IS DISTINCT FROM cardinality(p_sku_ids) THEN RAISE EXCEPTION 'Unpaired inventory keys'; END IF;
  FOR r IN SELECT DISTINCT u.w_id, u.s_id FROM unnest(p_warehouse_ids, p_sku_ids) AS u(w_id, s_id) ORDER BY u.w_id, u.s_id LOOP
    PERFORM naijue_erp.inventory_key_lock(r.w_id, r.s_id);
    n := n + 1;
  END LOOP;
  RETURN n;
END;
$$;
ALTER FUNCTION naijue_erp.inventory_key_lock_batch(uuid[],uuid[]) OWNER TO erp35_owner_20261110_r3;
REVOKE ALL ON FUNCTION naijue_erp.inventory_key_lock_batch(uuid[],uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION naijue_erp.inventory_key_lock_batch(uuid[],uuid[]) TO erp_unified27_runtime_2393dbc6db9581c2;

CREATE OR REPLACE FUNCTION naijue_erp.purchase_product_lock_batch(ids uuid[], exclusive_ids uuid[]) RETURNS void
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, naijue_erp, pg_temp AS $$
DECLARE pid uuid;
BEGIN
  FOR pid IN SELECT DISTINCT id FROM unnest(ids) AS x(id) ORDER BY id LOOP
    IF pid = ANY(exclusive_ids) THEN
      PERFORM pg_advisory_xact_lock(hashtextextended('naijue:product:' || pid::text,0));
      PERFORM id FROM naijue_erp.product WHERE id=pid FOR UPDATE;
    ELSE
      PERFORM pg_advisory_xact_lock_shared(hashtextextended('naijue:product:' || pid::text,0));
      PERFORM id FROM naijue_erp.product WHERE id=pid FOR SHARE;
    END IF;
  END LOOP;
END;
$$;
ALTER FUNCTION naijue_erp.purchase_product_lock_batch(uuid[],uuid[]) OWNER TO erp35_owner_20261110_r3;
REVOKE ALL ON FUNCTION naijue_erp.purchase_product_lock_batch(uuid[],uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION naijue_erp.purchase_product_lock_batch(uuid[],uuid[]) TO erp_unified27_runtime_2393dbc6db9581c2;

CREATE TABLE IF NOT EXISTS naijue_erp.product_audit_meter (
  product_id uuid PRIMARY KEY, audit_count integer NOT NULL CHECK (audit_count >= 0), total_bytes bigint NOT NULL CHECK (total_bytes >= 0)
);
ALTER TABLE naijue_erp.product_audit_meter OWNER TO erp35_owner_20261110_r3;
ALTER TABLE naijue_erp.product_audit_meter ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS standard_published_runtime ON naijue_erp.product_audit_meter;
CREATE POLICY standard_published_runtime ON naijue_erp.product_audit_meter FOR SELECT TO erp_unified27_runtime_2393dbc6db9581c2
  USING ((SELECT naijue_erp.standard_business_ready()));
GRANT SELECT ON naijue_erp.product_audit_meter TO erp_unified27_runtime_2393dbc6db9581c2;

CREATE TABLE IF NOT EXISTS naijue_erp.sku_latest_approved_purchase (
  sku_id uuid PRIMARY KEY, last_date date NOT NULL
);
ALTER TABLE naijue_erp.sku_latest_approved_purchase OWNER TO erp35_owner_20261110_r3;
ALTER TABLE naijue_erp.sku_latest_approved_purchase ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS standard_published_runtime ON naijue_erp.sku_latest_approved_purchase;
CREATE POLICY standard_published_runtime ON naijue_erp.sku_latest_approved_purchase FOR SELECT TO erp_unified27_runtime_2393dbc6db9581c2
  USING ((SELECT naijue_erp.standard_business_ready()));
GRANT SELECT ON naijue_erp.sku_latest_approved_purchase TO erp_unified27_runtime_2393dbc6db9581c2;

CREATE TABLE IF NOT EXISTS naijue_erp.product_color_photo_slot_summary (
  product_id uuid, color_id uuid, has_front boolean NOT NULL, has_back boolean NOT NULL,
  has_hang_tag boolean NOT NULL, detail_count integer NOT NULL, total_count integer NOT NULL,
  PRIMARY KEY(product_id,color_id)
);
ALTER TABLE naijue_erp.product_color_photo_slot_summary OWNER TO erp35_owner_20261110_r3;
ALTER TABLE naijue_erp.product_color_photo_slot_summary ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS standard_published_runtime ON naijue_erp.product_color_photo_slot_summary;
CREATE POLICY standard_published_runtime ON naijue_erp.product_color_photo_slot_summary FOR SELECT TO erp_unified27_runtime_2393dbc6db9581c2
  USING ((SELECT naijue_erp.standard_business_ready()));
GRANT SELECT ON naijue_erp.product_color_photo_slot_summary TO erp_unified27_runtime_2393dbc6db9581c2;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM (VALUES
      ('audit_change', 'sync_product_audit_meter'), ('product_color_photo', 'sync_photo_slots'),
      ('purchase_line', 'sync_latest_purchase'), ('purchase_header', 'sync_latest_purchase'), ('import_batch', 'sync_latest_purchase')
    ) AS required(src, name) WHERE NOT EXISTS (
      SELECT 1 FROM pg_catalog.pg_trigger t
      WHERE t.tgrelid = ('naijue_erp.' || required.src)::regclass AND t.tgname = required.name
        AND NOT t.tgisinternal AND t.tgenabled IN ('O','A')
    )) THEN
    -- Serialize bootstrap with source writers. Rebuild only the derived projections.
    LOCK TABLE naijue_erp.import_batch, naijue_erp.purchase_header, naijue_erp.purchase_line,
      naijue_erp.product_color_photo, naijue_erp.audit_change IN SHARE ROW EXCLUSIVE MODE;

    DELETE FROM naijue_erp.product_audit_meter;
    INSERT INTO naijue_erp.product_audit_meter
    SELECT object_id,count(*)::int,sum(octet_length('[' || coalesce(before_values::text, 'null') || ',' || coalesce(after_values::text, 'null') || ']')) FROM naijue_erp.audit_change WHERE object_type='PRODUCT' GROUP BY object_id;

    DELETE FROM naijue_erp.sku_latest_approved_purchase;
    INSERT INTO naijue_erp.sku_latest_approved_purchase
    SELECT l.sku_id,max(h.business_date)
    FROM naijue_erp.purchase_line l JOIN naijue_erp.purchase_header h ON h.id=l.purchase_id
    WHERE l.is_current AND h.status='APPROVED' AND h.business_type='PURCHASE'
      AND (h.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch b WHERE b.id=h.import_batch_id AND b.status='IMPORTED')) GROUP BY l.sku_id;

    DELETE FROM naijue_erp.product_color_photo_slot_summary;
    INSERT INTO naijue_erp.product_color_photo_slot_summary
    SELECT product_id,color_id,bool_or(slot='FRONT'),bool_or(slot='BACK'),bool_or(slot='HANG_TAG'),
           count(*) FILTER (WHERE slot='DETAIL')::int,count(*)::int
    FROM naijue_erp.product_color_photo GROUP BY product_id,color_id;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION naijue_erp.sync_product_audit_meter() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, naijue_erp, pg_temp AS $$
BEGIN
  IF TG_OP <> 'INSERT' AND OLD.object_type='PRODUCT' THEN
    UPDATE naijue_erp.product_audit_meter SET audit_count=audit_count-1,total_bytes=total_bytes-octet_length('[' || coalesce(OLD.before_values::text, 'null') || ',' || coalesce(OLD.after_values::text, 'null') || ']')
      WHERE product_id=OLD.object_id;
    DELETE FROM naijue_erp.product_audit_meter WHERE product_id=OLD.object_id AND audit_count=0;
  END IF;
  IF TG_OP <> 'DELETE' AND NEW.object_type='PRODUCT' THEN
    INSERT INTO naijue_erp.product_audit_meter AS m VALUES (NEW.object_id,1,octet_length('[' || coalesce(NEW.before_values::text, 'null') || ',' || coalesce(NEW.after_values::text, 'null') || ']'))
      ON CONFLICT(product_id) DO UPDATE SET audit_count=m.audit_count+1,total_bytes=m.total_bytes+excluded.total_bytes;
  END IF;
  RETURN NULL;
END;
$$;
ALTER FUNCTION naijue_erp.sync_product_audit_meter() OWNER TO erp35_owner_20261110_r3;
REVOKE ALL ON FUNCTION naijue_erp.sync_product_audit_meter() FROM PUBLIC;

CREATE OR REPLACE FUNCTION naijue_erp.sync_photo_slots() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, naijue_erp, pg_temp AS $$
DECLARE r record;
BEGIN
  FOR r IN SELECT DISTINCT p,c FROM (VALUES (OLD.product_id,OLD.color_id),(NEW.product_id,NEW.color_id)) v(p,c)
    WHERE p IS NOT NULL ORDER BY p,c LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended('photo:'||r.p::text||r.c::text,0));
    DELETE FROM naijue_erp.product_color_photo_slot_summary WHERE product_id=r.p AND color_id=r.c;
    INSERT INTO naijue_erp.product_color_photo_slot_summary
    SELECT product_id,color_id,bool_or(slot='FRONT'),bool_or(slot='BACK'),bool_or(slot='HANG_TAG'),
       count(*) FILTER (WHERE slot='DETAIL')::int,count(*)::int
FROM naijue_erp.product_color_photo WHERE product_id=r.p AND color_id=r.c GROUP BY product_id,color_id;
  END LOOP;
  RETURN NULL;
END;
$$;
ALTER FUNCTION naijue_erp.sync_photo_slots() OWNER TO erp35_owner_20261110_r3;
REVOKE ALL ON FUNCTION naijue_erp.sync_photo_slots() FROM PUBLIC;

CREATE OR REPLACE FUNCTION naijue_erp.sync_latest_purchase() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, naijue_erp, pg_temp AS $$
DECLARE ids uuid[]; k uuid;
BEGIN
  IF TG_TABLE_NAME='purchase_line' THEN
    -- Draft edits cannot change the latest approved date. The header trigger
    -- processes all current SKUs when the document enters or leaves approval.
    IF NOT EXISTS (SELECT FROM naijue_erp.purchase_header WHERE id IN (OLD.purchase_id,NEW.purchase_id)
                   AND status='APPROVED' AND business_type='PURCHASE') THEN RETURN NULL; END IF;
    ids := ARRAY[OLD.sku_id,NEW.sku_id];
  ELSIF TG_TABLE_NAME='purchase_header' THEN
    IF (OLD.status='APPROVED' AND OLD.business_type='PURCHASE') IS NOT TRUE AND
       (NEW.status='APPROVED' AND NEW.business_type='PURCHASE') IS NOT TRUE THEN RETURN NULL; END IF;
    SELECT array_agg(sku_id) INTO ids FROM naijue_erp.purchase_line WHERE purchase_id IN (OLD.id,NEW.id) AND is_current;
  ELSE
    SELECT array_agg(l.sku_id) INTO ids FROM naijue_erp.purchase_line l JOIN naijue_erp.purchase_header h ON h.id=l.purchase_id
      WHERE h.import_batch_id IN (OLD.id,NEW.id) AND l.is_current;
  END IF;
  FOR k IN SELECT DISTINCT id FROM unnest(ids) v(id) WHERE id IS NOT NULL ORDER BY id LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended('last-purchase:'||k::text,0));
  END LOOP;
  DELETE FROM naijue_erp.sku_latest_approved_purchase WHERE sku_id=ANY(ids);
  INSERT INTO naijue_erp.sku_latest_approved_purchase
  SELECT l.sku_id,max(h.business_date)
  FROM naijue_erp.purchase_line l JOIN naijue_erp.purchase_header h ON h.id=l.purchase_id
  WHERE l.is_current AND h.status='APPROVED' AND h.business_type='PURCHASE'
    AND (h.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch b WHERE b.id=h.import_batch_id AND b.status='IMPORTED'))
    AND l.sku_id=ANY(ids) GROUP BY l.sku_id;
  RETURN NULL;
END;
$$;
ALTER FUNCTION naijue_erp.sync_latest_purchase() OWNER TO erp35_owner_20261110_r3;
REVOKE ALL ON FUNCTION naijue_erp.sync_latest_purchase() FROM PUBLIC;
CREATE OR REPLACE FUNCTION naijue_erp.reset_0043_summary() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,naijue_erp AS $$
BEGIN
  IF TG_TABLE_NAME='product_color_photo' THEN DELETE FROM naijue_erp.product_color_photo_slot_summary;
  ELSIF TG_TABLE_NAME='audit_change' THEN DELETE FROM naijue_erp.product_audit_meter;
  ELSE
    DELETE FROM naijue_erp.sku_latest_approved_purchase;
    INSERT INTO naijue_erp.sku_latest_approved_purchase
    SELECT l.sku_id,max(h.business_date)
    FROM naijue_erp.purchase_line l JOIN naijue_erp.purchase_header h ON h.id=l.purchase_id
    WHERE l.is_current AND h.status='APPROVED' AND h.business_type='PURCHASE'
      AND (h.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch b WHERE b.id=h.import_batch_id AND b.status='IMPORTED')) GROUP BY l.sku_id;
  END IF;
  IF TG_TABLE_NAME<>'audit_change' THEN PERFORM naijue_erp.touch_system_domain('PHOTOS'); END IF;
  RETURN NULL;
END $$;
ALTER FUNCTION naijue_erp.reset_0043_summary() OWNER TO erp35_owner_20261110_r3;
REVOKE ALL ON FUNCTION naijue_erp.reset_0043_summary() FROM PUBLIC;
DO $$ DECLARE src text; BEGIN
  FOREACH src IN ARRAY ARRAY['product_color_photo','audit_change','purchase_line','purchase_header','import_batch'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS reset_0043_summary ON naijue_erp.%I',src);
    EXECUTE format('CREATE TRIGGER reset_0043_summary AFTER TRUNCATE ON naijue_erp.%I FOR EACH STATEMENT EXECUTE FUNCTION naijue_erp.reset_0043_summary()',src);
  END LOOP;
END $$;
DROP TRIGGER IF EXISTS sync_product_audit_meter ON naijue_erp.audit_change;
CREATE TRIGGER sync_product_audit_meter AFTER INSERT OR DELETE OR UPDATE ON naijue_erp.audit_change
  FOR EACH ROW EXECUTE FUNCTION naijue_erp.sync_product_audit_meter();
DROP TRIGGER IF EXISTS sync_photo_slots ON naijue_erp.product_color_photo;
CREATE TRIGGER sync_photo_slots AFTER INSERT OR DELETE OR UPDATE OF product_id,color_id,slot ON naijue_erp.product_color_photo
  FOR EACH ROW EXECUTE FUNCTION naijue_erp.sync_photo_slots();
DROP TRIGGER IF EXISTS sync_latest_purchase ON naijue_erp.purchase_line;
CREATE TRIGGER sync_latest_purchase AFTER INSERT OR DELETE OR UPDATE OF sku_id,purchase_id,is_current ON naijue_erp.purchase_line
  FOR EACH ROW EXECUTE FUNCTION naijue_erp.sync_latest_purchase();
DROP TRIGGER IF EXISTS sync_latest_purchase ON naijue_erp.purchase_header;
CREATE TRIGGER sync_latest_purchase AFTER INSERT OR DELETE OR UPDATE OF business_date,status,business_type,import_batch_id ON naijue_erp.purchase_header
  FOR EACH ROW EXECUTE FUNCTION naijue_erp.sync_latest_purchase();
DROP TRIGGER IF EXISTS sync_latest_purchase ON naijue_erp.import_batch;
CREATE TRIGGER sync_latest_purchase AFTER INSERT OR DELETE OR UPDATE OF status ON naijue_erp.import_batch
  FOR EACH ROW EXECUTE FUNCTION naijue_erp.sync_latest_purchase();

-- ON CONFLICT fires both statement triggers, even for an empty transition set.
-- UPDATE (including the sales position release) uses only old/new deltas.
-- INSERT is the sole full refresh and covers mixed insert/update statements.

CREATE OR REPLACE FUNCTION naijue_erp.sales_maintained_totals_update_v1() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, naijue_erp, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT FROM new_rows) THEN RETURN NULL; END IF;
  -- An imported document can predate the summary. Never apply a negative
  -- delta against an absent baseline.
  IF EXISTS (SELECT FROM old_rows o WHERE o.is_current AND NOT EXISTS
    (SELECT FROM naijue_erp.sales_maintained_totals_v1 m WHERE m.document_id=o.sales_id)) THEN
    PERFORM naijue_erp.refresh_sales_maintained_totals_v1(ARRAY(SELECT DISTINCT sales_id FROM new_rows));
    RETURN NULL;
  END IF;
  WITH changes AS (
    SELECT sales_id AS id, quantity::numeric AS qty,is_gift, -1 AS direction FROM old_rows WHERE is_current
    UNION ALL
    SELECT sales_id, quantity::numeric,is_gift, 1 FROM new_rows WHERE is_current
  )
  INSERT INTO naijue_erp.sales_maintained_totals_v1 AS m (document_id,unknown_count,quantity,incoming_quantity,outgoing_quantity)
    SELECT id,coalesce(sum(direction) FILTER (WHERE is_gift IS NULL),0),
           sum(direction*qty),
           coalesce(sum(-direction*qty) FILTER (WHERE qty<0),0),
           coalesce(sum(direction*qty) FILTER (WHERE qty>0),0)
    FROM changes GROUP BY id ORDER BY id
  ON CONFLICT(document_id) DO UPDATE SET
    unknown_count=m.unknown_count+excluded.unknown_count, quantity=m.quantity+excluded.quantity, incoming_quantity=m.incoming_quantity+excluded.incoming_quantity, outgoing_quantity=m.outgoing_quantity+excluded.outgoing_quantity;
  DELETE FROM naijue_erp.sales_maintained_totals_v1 m
    WHERE m.document_id IN (SELECT sales_id FROM old_rows WHERE is_current)
      AND NOT EXISTS (SELECT FROM naijue_erp.sales_line l WHERE l.sales_id=m.document_id AND l.is_current);
  RETURN NULL;
END;
$$;
ALTER FUNCTION naijue_erp.sales_maintained_totals_update_v1() OWNER TO erp35_owner_20261110_r3;
REVOKE ALL ON FUNCTION naijue_erp.sales_maintained_totals_update_v1() FROM PUBLIC;

CREATE OR REPLACE FUNCTION naijue_erp.sales_maintained_totals_insert_v1() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, naijue_erp, pg_temp AS $$
BEGIN
  IF EXISTS (SELECT FROM new_rows) THEN
    PERFORM naijue_erp.refresh_sales_maintained_totals_v1(ARRAY(SELECT DISTINCT sales_id FROM new_rows));
  END IF;
  RETURN NULL;
END;
$$;
ALTER FUNCTION naijue_erp.sales_maintained_totals_insert_v1() OWNER TO erp35_owner_20261110_r3;
REVOKE ALL ON FUNCTION naijue_erp.sales_maintained_totals_insert_v1() FROM PUBLIC;

CREATE OR REPLACE FUNCTION naijue_erp.transfer_maintained_totals_update_v1() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, naijue_erp, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT FROM new_rows) THEN RETURN NULL; END IF;
  -- An imported document can predate the summary. Never apply a negative
  -- delta against an absent baseline.
  IF EXISTS (SELECT FROM old_rows o WHERE o.is_current AND NOT EXISTS
    (SELECT FROM naijue_erp.transfer_maintained_totals_v1 m WHERE m.document_id=o.transfer_id)) THEN
    PERFORM naijue_erp.refresh_transfer_maintained_totals_v1(ARRAY(SELECT DISTINCT transfer_id FROM new_rows));
    RETURN NULL;
  END IF;
  WITH changes AS (
    SELECT transfer_id AS id, quantity::numeric AS qty, -1 AS direction FROM old_rows WHERE is_current
    UNION ALL
    SELECT transfer_id, quantity::numeric, 1 FROM new_rows WHERE is_current
  )
  INSERT INTO naijue_erp.transfer_maintained_totals_v1 AS m (document_id,total_quantity)
    SELECT id,sum(direction*qty)
    FROM changes GROUP BY id ORDER BY id
  ON CONFLICT(document_id) DO UPDATE SET
    total_quantity=m.total_quantity+excluded.total_quantity;
  DELETE FROM naijue_erp.transfer_maintained_totals_v1 m
    WHERE m.document_id IN (SELECT transfer_id FROM old_rows WHERE is_current)
      AND NOT EXISTS (SELECT FROM naijue_erp.transfer_line l WHERE l.transfer_id=m.document_id AND l.is_current);
  RETURN NULL;
END;
$$;
ALTER FUNCTION naijue_erp.transfer_maintained_totals_update_v1() OWNER TO erp35_owner_20261110_r3;
REVOKE ALL ON FUNCTION naijue_erp.transfer_maintained_totals_update_v1() FROM PUBLIC;

CREATE OR REPLACE FUNCTION naijue_erp.transfer_maintained_totals_insert_v1() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, naijue_erp, pg_temp AS $$
BEGIN
  IF EXISTS (SELECT FROM new_rows) THEN
    PERFORM naijue_erp.refresh_transfer_maintained_totals_v1(ARRAY(SELECT DISTINCT transfer_id FROM new_rows));
  END IF;
  RETURN NULL;
END;
$$;
ALTER FUNCTION naijue_erp.transfer_maintained_totals_insert_v1() OWNER TO erp35_owner_20261110_r3;
REVOKE ALL ON FUNCTION naijue_erp.transfer_maintained_totals_insert_v1() FROM PUBLIC;
COMMIT;
