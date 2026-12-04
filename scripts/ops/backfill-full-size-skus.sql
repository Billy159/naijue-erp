-- Idempotent backfill: re-enable baseline v1 mis-disabled SKUs + fill missing member sizes (incl. 无尺码).
BEGIN;
DO $$
DECLARE
  v_actor_id uuid; v_bal_before bigint; v_bc_before bigint; v_bal_after bigint; v_bc_after bigint; v_disabled_after bigint; v_missing_after bigint;
  v_products_updated bigint := 0; v_skus_reenabled bigint := 0; v_skus_inserted bigint := 0;
  v_sample_sku uuid; v_sample_op uuid; v_sample_wh uuid; v_proof_state text;
  v_pid uuid; p record; v_op_id uuid; v_ts timestamptz; v_req_key text; v_req_hash text;
  v_before_skus jsonb; v_reenabled_after jsonb; v_new_skus jsonb; v_reenabled_cnt integer; v_upd_cnt integer; v_new_cnt integer;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN RAISE EXCEPTION 'Backfill requires read committed isolation, got %', current_setting('transaction_isolation'); END IF;
  SELECT a.id INTO STRICT v_actor_id FROM naijue_erp.user_account a JOIN naijue_erp.staff s ON s.id = a.staff_id LEFT JOIN naijue_erp.hall h ON h.id = s.hall_id WHERE a.login_enabled AND s.employment_status = '在职' AND s.role = 'ADMIN' AND (s.hall_id IS NULL OR h.enabled) ORDER BY a.id LIMIT 1;
  SELECT coalesce(sum(quantity), 0) INTO STRICT v_bal_before FROM naijue_erp.inventory_balance; SELECT count(*) INTO STRICT v_bc_before FROM naijue_erp.sku_barcode;
  FOR v_pid IN
    SELECT pr.id FROM naijue_erp.product pr JOIN naijue_erp.product_category pc ON pc.id = pr.category_id AND pc.deleted_at IS NULL
    WHERE pr.deleted_at IS NULL AND EXISTS (SELECT 1 FROM naijue_erp.sku s WHERE s.product_id = pr.id)
      AND (EXISTS (SELECT 1 FROM naijue_erp.sku s JOIN naijue_erp.color c ON c.id = s.color_id AND c.deleted_at IS NULL JOIN naijue_erp.fit f ON f.id = s.fit_id AND f.deleted_at IS NULL JOIN naijue_erp.import_record r ON r.target_id = s.id AND r.target_type = 'SKU' AND r.status = 'IMPORTED' JOIN naijue_erp.import_batch b ON b.id = r.import_batch_id AND b.status = 'IMPORTED' AND b.inventory_mode = 'CUTOFF_STOCK_BASELINE' WHERE s.product_id = pr.id AND NOT s.enabled AND s.created_operation_id IS NULL AND s.version = 1)
        OR EXISTS (SELECT 1 FROM (SELECT DISTINCT s.color_id, s.fit_id FROM naijue_erp.sku s JOIN naijue_erp.color c ON c.id = s.color_id AND c.deleted_at IS NULL JOIN naijue_erp.fit f ON f.id = s.fit_id AND f.deleted_at IS NULL WHERE s.product_id = pr.id) cf CROSS JOIN naijue_erp.size_group_member m WHERE m.size_group_id = pr.size_group_id AND NOT EXISTS (SELECT 1 FROM naijue_erp.sku s2 WHERE s2.product_id = pr.id AND s2.color_id = cf.color_id AND s2.fit_id = cf.fit_id AND s2.size_id = m.size_id)))
    ORDER BY pr.id
  LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended('naijue:product:' || v_pid::text, 0));
    SELECT pr.* INTO p FROM naijue_erp.product pr JOIN naijue_erp.product_category pc ON pc.id = pr.category_id AND pc.deleted_at IS NULL WHERE pr.id = v_pid AND pr.deleted_at IS NULL FOR UPDATE OF pr;
    IF NOT FOUND THEN CONTINUE; END IF;
    PERFORM 1 FROM naijue_erp.sku WHERE product_id = p.id ORDER BY id FOR UPDATE;
    v_op_id := gen_random_uuid(); v_ts := clock_timestamp();
    v_req_key := 'backfill-full-sizes-20261203:' || p.id::text || ':v' || p.version::text; v_req_hash := encode(sha256(convert_to(v_req_key, 'UTF8')), 'hex');
    SELECT coalesce(jsonb_agg(to_jsonb(s) ORDER BY s.id), '[]'::jsonb), coalesce(jsonb_agg(to_jsonb(s) || jsonb_build_object('enabled', true, 'version', s.version + 1) ORDER BY s.id), '[]'::jsonb), count(*)
    INTO v_before_skus, v_reenabled_after, v_reenabled_cnt FROM naijue_erp.sku s JOIN naijue_erp.color c ON c.id = s.color_id AND c.deleted_at IS NULL JOIN naijue_erp.fit f ON f.id = s.fit_id AND f.deleted_at IS NULL
    WHERE s.product_id = p.id AND NOT s.enabled AND s.created_operation_id IS NULL AND s.version = 1 AND EXISTS (SELECT 1 FROM naijue_erp.import_record r JOIN naijue_erp.import_batch b ON b.id = r.import_batch_id WHERE b.status = 'IMPORTED' AND b.inventory_mode = 'CUTOFF_STOCK_BASELINE' AND r.status = 'IMPORTED' AND r.target_type = 'SKU' AND r.target_id = s.id);
    SELECT coalesce(jsonb_agg(jsonb_build_object('id', sub.new_id, 'product_id', p.id, 'color_id', sub.color_id, 'fit_id', sub.fit_id, 'size_id', sub.size_id, 'sku_code', 'NJNEW-' || replace(sub.new_id::text, '-', ''), 'enabled', true, 'version', 1, 'created_operation_id', v_op_id) ORDER BY sub.new_id), '[]'::jsonb) INTO v_new_skus
    FROM (SELECT cf.color_id, cf.fit_id, m.size_id, gen_random_uuid() AS new_id FROM (SELECT DISTINCT s.color_id, s.fit_id FROM naijue_erp.sku s JOIN naijue_erp.color c ON c.id = s.color_id AND c.deleted_at IS NULL JOIN naijue_erp.fit f ON f.id = s.fit_id AND f.deleted_at IS NULL WHERE s.product_id = p.id) cf
      CROSS JOIN naijue_erp.size_group_member m WHERE m.size_group_id = p.size_group_id AND NOT EXISTS (SELECT 1 FROM naijue_erp.sku s2 WHERE s2.product_id = p.id AND s2.color_id = cf.color_id AND s2.fit_id = cf.fit_id AND s2.size_id = m.size_id)) sub;
    v_new_cnt := jsonb_array_length(v_new_skus);
    IF v_reenabled_cnt = 0 AND v_new_cnt = 0 THEN CONTINUE; END IF;
    INSERT INTO naijue_erp.audit_change (id, operation_id, actor_account_id, object_type, object_id, action, old_version, new_version, before_values, after_values, occurred_at)
    VALUES (v_op_id, v_op_id, v_actor_id, 'PRODUCT', p.id, 'EDIT', p.version, p.version + 1, jsonb_build_object('version', p.version, 'skus', v_before_skus), jsonb_build_object('version', p.version + 1, 'skus', v_reenabled_after || v_new_skus), v_ts);
    UPDATE naijue_erp.product SET version = p.version + 1 WHERE id = p.id AND version = p.version;
    IF NOT FOUND THEN RAISE EXCEPTION 'Product version conflict for %', p.id; END IF;
    IF v_reenabled_cnt > 0 THEN
      UPDATE naijue_erp.sku s SET enabled = true, version = s.version + 1 WHERE s.product_id = p.id AND NOT s.enabled AND s.created_operation_id IS NULL AND s.version = 1 AND s.id IN (SELECT (x->>'id')::uuid FROM jsonb_array_elements(v_before_skus) AS x);
      GET DIAGNOSTICS v_upd_cnt = ROW_COUNT; IF v_upd_cnt <> v_reenabled_cnt THEN RAISE EXCEPTION 'Reenabled count mismatch for %: expected %, got %', p.id, v_reenabled_cnt, v_upd_cnt; END IF;
    END IF;
    IF v_new_cnt > 0 THEN
      INSERT INTO naijue_erp.sku (id, product_id, sku_code, color_id, fit_id, size_id, enabled, version, created_operation_id)
      SELECT (x->>'id')::uuid, (x->>'product_id')::uuid, x->>'sku_code', (x->>'color_id')::uuid, (x->>'fit_id')::uuid, (x->>'size_id')::uuid, (x->>'enabled')::boolean, (x->>'version')::integer, (x->>'created_operation_id')::uuid FROM jsonb_array_elements(v_new_skus) AS x;
      IF v_sample_sku IS NULL THEN v_sample_sku := ((v_new_skus->0)->>'id')::uuid; v_sample_op := v_op_id; END IF;
    END IF;
    INSERT INTO naijue_erp.operation_receipt (id, actor_account_id, request_key, request_hash, action, target_type, target_id, status, result_data, created_at, completed_at)
    VALUES (v_op_id, v_actor_id, v_req_key, v_req_hash, 'EDIT', 'PRODUCT', p.id, 'COMMITTED', jsonb_build_object('kind', 'PRODUCT', 'operationId', v_op_id, 'targetId', p.id, 'version', p.version + 1), v_ts, v_ts);
    v_products_updated := v_products_updated + 1; v_skus_reenabled := v_skus_reenabled + v_reenabled_cnt; v_skus_inserted := v_skus_inserted + v_new_cnt;
  END LOOP;
  SELECT count(*) INTO STRICT v_disabled_after FROM naijue_erp.sku s JOIN naijue_erp.product pr ON pr.id = s.product_id AND pr.deleted_at IS NULL JOIN naijue_erp.product_category pc ON pc.id = pr.category_id AND pc.deleted_at IS NULL JOIN naijue_erp.color c ON c.id = s.color_id AND c.deleted_at IS NULL JOIN naijue_erp.fit f ON f.id = s.fit_id AND f.deleted_at IS NULL
  WHERE NOT s.enabled AND s.created_operation_id IS NULL AND s.version = 1 AND EXISTS (SELECT 1 FROM naijue_erp.import_record r JOIN naijue_erp.import_batch b ON b.id = r.import_batch_id WHERE b.status = 'IMPORTED' AND b.inventory_mode = 'CUTOFF_STOCK_BASELINE' AND r.status = 'IMPORTED' AND r.target_type = 'SKU' AND r.target_id = s.id);
  IF v_disabled_after <> 0 THEN RAISE EXCEPTION 'Target baseline disabled SKUs remain: %', v_disabled_after; END IF;
  SELECT count(*) INTO STRICT v_missing_after FROM naijue_erp.product pr JOIN naijue_erp.product_category pc ON pc.id = pr.category_id AND pc.deleted_at IS NULL JOIN (SELECT DISTINCT s.product_id, s.color_id, s.fit_id FROM naijue_erp.sku s JOIN naijue_erp.color c ON c.id = s.color_id AND c.deleted_at IS NULL JOIN naijue_erp.fit f ON f.id = s.fit_id AND f.deleted_at IS NULL) cf ON cf.product_id = pr.id JOIN naijue_erp.size_group_member m ON m.size_group_id = pr.size_group_id WHERE pr.deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM naijue_erp.sku s2 WHERE s2.product_id = pr.id AND s2.color_id = cf.color_id AND s2.fit_id = cf.fit_id AND s2.size_id = m.size_id);
  IF v_missing_after <> 0 THEN RAISE EXCEPTION 'Missing member size SKUs remain: %', v_missing_after; END IF;
  SELECT coalesce(sum(quantity), 0) INTO STRICT v_bal_after FROM naijue_erp.inventory_balance;
  IF v_bal_after <> v_bal_before THEN RAISE EXCEPTION 'Inventory balance changed: % -> %', v_bal_before, v_bal_after; END IF;
  SELECT count(*) INTO STRICT v_bc_after FROM naijue_erp.sku_barcode;
  IF v_bc_after <> v_bc_before THEN RAISE EXCEPTION 'Barcode count changed: % -> %', v_bc_before, v_bc_after; END IF;
  IF v_sample_sku IS NOT NULL THEN
    IF NOT naijue_erp.native_creation_operation_valid('SKU', v_sample_sku, v_sample_op) THEN RAISE EXCEPTION 'Sample SKU % failed provenance', v_sample_sku; END IF;
    SELECT id INTO STRICT v_sample_wh FROM naijue_erp.warehouse ORDER BY id LIMIT 1; v_proof_state := naijue_erp.standard_inventory_key_proof(v_sample_wh, v_sample_sku)->>'state';
    IF v_proof_state <> 'EXPLICIT_ZERO' THEN RAISE EXCEPTION 'Sample SKU % proof state is %', v_sample_sku, v_proof_state; END IF;
  END IF;
  RAISE NOTICE 'BACKFILL_OK products_updated=% skus_reenabled=% skus_inserted=% total_balance=% total_barcodes=%', v_products_updated, v_skus_reenabled, v_skus_inserted, v_bal_after, v_bc_after;
END $$;
COMMIT;
