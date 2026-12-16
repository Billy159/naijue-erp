-- Idempotent migration:
-- 1. Enforce pure-SALESPERSON hard block on positive sales lines whose net amount after allocated
--    order discount drops to <= 0 (e.g. 100% order discount) inside assert_unified_current_actor.
-- 2. Add deleted_at and request_hash columns to replenishment_order with runtime role grants.
-- 3. Traverse both OLD and NEW sales_id / sales_line_id in trg_perf_v3_domain_sync().

BEGIN ISOLATION LEVEL READ COMMITTED;

CREATE OR REPLACE FUNCTION naijue_erp.assert_unified_current_actor(
  account uuid,
  at_time timestamp with time zone,
  kind text,
  target uuid,
  command text
) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'naijue_erp', 'pg_temp'
    AS $$
DECLARE
  actor record;
  h jsonb;
  target_hall uuid;
  target_from_hall uuid;
  target_to_hall uuid;
  is_pure_salesperson boolean;
  is_salesperson_only boolean;
  has_admin_or_wh boolean;
  has_finance boolean;
  has_salesperson boolean;
BEGIN
  SELECT a.id, s.id AS staff_id, s.role, s.roles, s.hall_id INTO STRICT actor
  FROM naijue_erp.user_account a
  JOIN naijue_erp.staff s ON s.id = a.staff_id
  LEFT JOIN naijue_erp.hall hall ON hall.id = s.hall_id
  WHERE a.id = account
    AND a.login_enabled
    AND s.employment_status = '在职'
    AND (s.hall_id IS NULL OR hall.enabled)
  FOR SHARE OF a, s;

  IF at_time IS NULL OR (command = 'MIGRATE_DOCUMENT' AND at_time IS DISTINCT FROM transaction_timestamp()) THEN
    RAISE EXCEPTION 'current command must carry actual transaction actor/time' USING ERRCODE = '23514';
  END IF;

  has_admin_or_wh := ('ADMIN' = ANY(actor.roles) OR 'WAREHOUSE' = ANY(actor.roles));
  has_finance := ('FINANCE' = ANY(actor.roles));
  has_salesperson := ('SALESPERSON' = ANY(actor.roles));
  is_pure_salesperson := NOT has_admin_or_wh AND has_salesperson;
  is_salesperson_only := NOT has_admin_or_wh AND NOT has_finance AND has_salesperson;

  IF kind = 'SALES' THEN
    SELECT to_jsonb(x) INTO STRICT h FROM naijue_erp.sales_header x WHERE id = target;
    target_hall := (h->>'hall_id')::uuid;
    IF NOT has_admin_or_wh THEN
      IF command = 'UNAPPROVE' THEN
        IF NOT has_finance THEN
          RAISE EXCEPTION 'ordinary sales actor role/hall/unapprove scope denied' USING ERRCODE = '42501';
        END IF;
      ELSIF command = 'APPROVE' THEN
        IF NOT has_finance THEN
          IF NOT has_salesperson
             OR actor.hall_id IS NULL
             OR target_hall IS NULL
             OR (target_hall IS DISTINCT FROM actor.hall_id
                 AND h->>'created_by_account_id' IS DISTINCT FROM account::text) THEN
            RAISE EXCEPTION 'ordinary sales actor role/hall/unapprove scope denied' USING ERRCODE = '42501';
          END IF;
          -- Pure SALESPERSON special-case hard blocks at DB boundary:
          -- 1. Gift or zero-price rows
          IF EXISTS (
               SELECT 1 FROM naijue_erp.sales_line l
               WHERE l.sales_id = target AND l.is_current AND (l.is_gift IS TRUE OR l.deal_price <= 0)
             ) THEN
            RAISE EXCEPTION 'salesperson cannot approve gift or zero-price sales document' USING ERRCODE = '42501';
          END IF;
          -- 2. Below minimum price (direct deal price or effective price after allocated order discount).
          -- Fail closed if order_discount > 0 without complete, exact per-line allocated_discount facts.
          IF coalesce((h->>'order_discount')::numeric, 0) > 0
             AND (
               EXISTS (
                 SELECT 1 FROM naijue_erp.sales_line l
                 WHERE l.sales_id = target AND l.is_current AND l.allocated_discount IS NULL
               )
               OR (
                 SELECT coalesce(sum(l.allocated_discount), 0)
                 FROM naijue_erp.sales_line l
                 WHERE l.sales_id = target AND l.is_current
               ) IS DISTINCT FROM (h->>'order_discount')::numeric
             ) THEN
            RAISE EXCEPTION 'salesperson cannot approve sales with unallocated order discount' USING ERRCODE = '42501';
          END IF;
          -- 2b. Positive sales lines whose net amount after allocated order discount is <= 0
          IF EXISTS (
               SELECT 1
               FROM naijue_erp.sales_line l
               WHERE l.sales_id = target
                 AND l.is_current
                 AND l.quantity > 0
                 AND (l.line_amount - coalesce(l.allocated_discount, 0)) <= 0
             ) THEN
            RAISE EXCEPTION 'salesperson cannot approve gift or zero-price sales document' USING ERRCODE = '42501';
          END IF;
          IF EXISTS (
               SELECT 1
               FROM naijue_erp.sales_line l
               JOIN naijue_erp.sku s ON s.id = l.sku_id
               JOIN naijue_erp.product p ON p.id = s.product_id
               WHERE l.sales_id = target
                 AND l.is_current
                 AND l.is_gift IS NOT TRUE
                 AND l.quantity > 0
                 AND p.minimum_price IS NOT NULL
                 AND (
                   l.deal_price < p.minimum_price
                   OR (l.line_amount - coalesce(l.allocated_discount, 0)) < (p.minimum_price * l.quantity)
                 )
             ) THEN
            RAISE EXCEPTION 'salesperson cannot approve sales below minimum price' USING ERRCODE = '42501';
          END IF;
          -- 3. Post-approval negative stock on any net outbound SKU
          IF EXISTS (
               SELECT 1
               FROM (
                 SELECT l.sku_id
                 FROM naijue_erp.sales_line l
                 WHERE l.sales_id = target AND l.is_current
                 GROUP BY l.sku_id
                 HAVING sum(l.quantity) > 0
               ) d
               LEFT JOIN naijue_erp.inventory_balance ib
                 ON ib.warehouse_id = (h->>'warehouse_id')::uuid AND ib.sku_id = d.sku_id
               WHERE coalesce(ib.quantity, 0) < 0
             ) THEN
            RAISE EXCEPTION 'salesperson cannot approve negative-stock sales document' USING ERRCODE = '42501';
          END IF;
        END IF;
      ELSE
        IF NOT has_salesperson
           OR actor.hall_id IS NULL
           OR target_hall IS NULL
           OR h->>'created_by_account_id' IS DISTINCT FROM account::text THEN
          RAISE EXCEPTION 'ordinary sales actor role/hall/unapprove scope denied' USING ERRCODE = '42501';
        END IF;
      END IF;
    END IF;
  ELSIF kind = 'TRANSFER' THEN
    SELECT to_jsonb(x), f.hall_id, t.hall_id INTO STRICT h, target_from_hall, target_to_hall
    FROM naijue_erp.transfer_header x
    JOIN naijue_erp.warehouse f ON f.id = x.from_warehouse_id
    JOIN naijue_erp.warehouse t ON t.id = x.to_warehouse_id
    WHERE x.id = target;
    IF NOT (has_admin_or_wh OR has_salesperson)
       OR (is_pure_salesperson AND (
            actor.hall_id IS NULL
            OR command = 'UNAPPROVE'
            OR (command = 'APPROVE' AND actor.hall_id IS DISTINCT FROM target_to_hall)
            OR (command <> 'APPROVE' AND (
                 (actor.hall_id IS DISTINCT FROM target_from_hall AND actor.hall_id IS DISTINCT FROM target_to_hall)
                 OR h->>'created_role' IS DISTINCT FROM 'SALESPERSON'
                 OR h->>'created_hall_id' IS DISTINCT FROM actor.hall_id::text
                 OR h->>'created_by_account_id' IS DISTINCT FROM account::text
               ))
          )) THEN
      RAISE EXCEPTION 'ordinary transfer actor scope denied' USING ERRCODE = '42501';
    END IF;
    -- Pure SALESPERSON (strictly SALESPERSON without FINANCE/WAREHOUSE/ADMIN) cannot approve
    -- incoming transfers that leave the source warehouse in negative stock.
    IF command = 'APPROVE' AND is_salesperson_only THEN
      IF EXISTS (
           SELECT 1
           FROM (
             SELECT l.sku_id
             FROM naijue_erp.transfer_line l
             WHERE l.transfer_id = target AND l.is_current
             GROUP BY l.sku_id
             HAVING sum(l.quantity) > 0
           ) d
           LEFT JOIN naijue_erp.inventory_balance ib
             ON ib.warehouse_id = (h->>'from_warehouse_id')::uuid AND ib.sku_id = d.sku_id
           WHERE coalesce(ib.quantity, 0) < 0
         ) THEN
        RAISE EXCEPTION 'salesperson cannot approve negative-stock transfer document' USING ERRCODE = '42501';
      END IF;
    END IF;
  ELSIF kind = 'PURCHASE' THEN
    PERFORM 1 FROM naijue_erp.purchase_header x WHERE x.id = target;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'ordinary purchase target not found' USING ERRCODE = '23514';
    END IF;
    IF NOT has_admin_or_wh THEN
      RAISE EXCEPTION 'ordinary purchase actor role denied' USING ERRCODE = '42501';
    END IF;
  ELSE
    RAISE EXCEPTION 'ordinary document kind required' USING ERRCODE = '23514';
  END IF;

  IF command = 'MIGRATE_DOCUMENT' AND NOT ('ADMIN' = ANY(actor.roles)) THEN
    RAISE EXCEPTION 'document conversion requires current administrator' USING ERRCODE = '42501';
  END IF;
END $$;

ALTER FUNCTION naijue_erp.assert_unified_current_actor(uuid, timestamp with time zone, text, uuid, text) OWNER TO erp35_owner_20261110_r3;
REVOKE ALL ON FUNCTION naijue_erp.assert_unified_current_actor(uuid, timestamp with time zone, text, uuid, text) FROM PUBLIC;
GRANT ALL ON FUNCTION naijue_erp.assert_unified_current_actor(uuid, timestamp with time zone, text, uuid, text) TO erp_unified27_runtime_2393dbc6db9581c2;

DO $$
BEGIN
  IF to_regclass('naijue_erp.replenishment_order') IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1 FROM pg_catalog.pg_attribute
      WHERE attrelid = 'naijue_erp.replenishment_order'::regclass
        AND attname = 'deleted_at' AND NOT attisdropped
    ) THEN
      ALTER TABLE naijue_erp.replenishment_order ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM pg_catalog.pg_attribute
      WHERE attrelid = 'naijue_erp.replenishment_order'::regclass
        AND attname = 'request_hash' AND NOT attisdropped
    ) THEN
      ALTER TABLE naijue_erp.replenishment_order ADD COLUMN IF NOT EXISTS request_hash text;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'erp_unified27_runtime_2393dbc6db9581c2') THEN
      IF NOT pg_catalog.has_column_privilege('erp_unified27_runtime_2393dbc6db9581c2', 'naijue_erp.replenishment_order', 'deleted_at', 'SELECT')
         OR NOT pg_catalog.has_column_privilege('erp_unified27_runtime_2393dbc6db9581c2', 'naijue_erp.replenishment_order', 'deleted_at', 'INSERT')
         OR NOT pg_catalog.has_column_privilege('erp_unified27_runtime_2393dbc6db9581c2', 'naijue_erp.replenishment_order', 'deleted_at', 'UPDATE')
         OR NOT pg_catalog.has_column_privilege('erp_unified27_runtime_2393dbc6db9581c2', 'naijue_erp.replenishment_order', 'request_hash', 'SELECT')
         OR NOT pg_catalog.has_column_privilege('erp_unified27_runtime_2393dbc6db9581c2', 'naijue_erp.replenishment_order', 'request_hash', 'INSERT')
         OR NOT pg_catalog.has_column_privilege('erp_unified27_runtime_2393dbc6db9581c2', 'naijue_erp.replenishment_order', 'request_hash', 'UPDATE') THEN
        GRANT SELECT (deleted_at, request_hash), INSERT (deleted_at, request_hash), UPDATE (deleted_at, request_hash)
          ON TABLE naijue_erp.replenishment_order TO erp_unified27_runtime_2393dbc6db9581c2;
      END IF;
    END IF;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION naijue_erp.trg_perf_v3_domain_sync() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'naijue_erp' AS $$
DECLARE v_old jsonb := '{}'::jsonb; v_new jsonb := '{}'::jsonb; r record;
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
    FOR r IN
      SELECT DISTINCT sh.business_date AS d, COALESCE(sh.hall_id::text, 'UNASSIGNED') AS hk
      FROM (VALUES ((v_old->>'sales_id')::uuid), ((v_new->>'sales_id')::uuid)) v(sid)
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
      FROM (VALUES ((v_old->>'sales_line_id')::uuid), ((v_new->>'sales_line_id')::uuid)) v(slid)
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

COMMIT;
