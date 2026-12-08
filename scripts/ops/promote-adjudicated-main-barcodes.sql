-- Idempotent audited repair: promote unique enabled CONFIRMED_OLD -> MAIN and re-enable fixbc-disabled 900 (无尺码) MAIN barcodes.
\set ON_ERROR_STOP on
BEGIN;
DO $$
DECLARE
  v_actor_id uuid; v_bal_after numeric; v_products_updated bigint := 0; v_promoted_total bigint := 0; v_reenabled_900_total bigint := 0;
  v_rem_old bigint; v_rem_900 bigint; v_pid uuid; p record; v_op_id uuid; v_ts timestamptz; v_req_key text; v_req_hash text;
  v_before_bc jsonb; v_after_bc jsonb; v_promote_ids uuid[]; v_reenable_ids uuid[]; v_cnt integer;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN RAISE EXCEPTION 'Repair requires read committed isolation, got %', current_setting('transaction_isolation'); END IF;
  SELECT a.id INTO STRICT v_actor_id FROM naijue_erp.user_account a JOIN naijue_erp.staff s ON s.id = a.staff_id LEFT JOIN naijue_erp.hall h ON h.id = s.hall_id WHERE a.login_enabled AND s.employment_status = '在职' AND s.role = 'ADMIN' AND (s.hall_id IS NULL OR h.enabled) ORDER BY a.id LIMIT 1;
  FOR v_pid IN
    SELECT DISTINCT s.product_id FROM naijue_erp.sku s JOIN naijue_erp.product pr ON pr.id = s.product_id AND pr.deleted_at IS NULL JOIN naijue_erp.sku_barcode b ON b.sku_id = s.id LEFT JOIN naijue_erp.size sz ON sz.id = s.size_id
    WHERE s.enabled AND ((b.barcode_kind = 'CONFIRMED_OLD' AND b.enabled AND NOT EXISTS (SELECT 1 FROM naijue_erp.sku_barcode m WHERE m.sku_id = s.id AND m.barcode_kind = 'MAIN' AND m.enabled) AND (SELECT count(*) FROM naijue_erp.sku_barcode o WHERE o.sku_id = s.id AND o.barcode_kind = 'CONFIRMED_OLD' AND o.enabled) = 1) OR (sz.code = '900' AND b.barcode_kind = 'MAIN' AND NOT b.enabled AND NOT EXISTS (SELECT 1 FROM naijue_erp.sku_barcode e WHERE e.sku_id = s.id AND e.enabled) AND (SELECT count(*) FROM naijue_erp.sku_barcode d WHERE d.sku_id = s.id AND d.barcode_kind = 'MAIN' AND NOT d.enabled) = 1 AND EXISTS (SELECT 1 FROM naijue_erp.operation_receipt r JOIN naijue_erp.audit_change ac ON ac.operation_id = r.id WHERE r.target_type = 'PRODUCT' AND r.target_id = s.product_id AND r.request_key LIKE 'fixbc-%' AND EXISTS (SELECT 1 FROM jsonb_array_elements(coalesce(ac.after_values->'barcodes', '[]'::jsonb)) x(v) WHERE x.v->>'id' = b.id::text AND (x.v->>'enabled')::boolean = false)))) ORDER BY s.product_id
  LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended('naijue:product:' || v_pid::text, 0));
    SELECT pr.* INTO p FROM naijue_erp.product pr WHERE pr.id = v_pid AND pr.deleted_at IS NULL FOR UPDATE OF pr;
    IF NOT FOUND THEN CONTINUE; END IF;
    PERFORM 1 FROM naijue_erp.sku WHERE product_id = p.id ORDER BY id FOR UPDATE;
    SELECT coalesce(array_agg(b.id ORDER BY b.id) FILTER (WHERE b.barcode_kind = 'CONFIRMED_OLD'), ARRAY[]::uuid[]), coalesce(array_agg(b.id ORDER BY b.id) FILTER (WHERE b.barcode_kind = 'MAIN'), ARRAY[]::uuid[]), coalesce(jsonb_agg(to_jsonb(b) ORDER BY b.id), '[]'::jsonb), coalesce(jsonb_agg(CASE WHEN b.barcode_kind = 'CONFIRMED_OLD' THEN to_jsonb(b) || jsonb_build_object('barcode_kind', 'MAIN') ELSE to_jsonb(b) || jsonb_build_object('enabled', true) END ORDER BY b.id), '[]'::jsonb)
    INTO v_promote_ids, v_reenable_ids, v_before_bc, v_after_bc
    FROM naijue_erp.sku s JOIN naijue_erp.sku_barcode b ON b.sku_id = s.id LEFT JOIN naijue_erp.size sz ON sz.id = s.size_id
    WHERE s.product_id = p.id AND s.enabled AND ((b.barcode_kind = 'CONFIRMED_OLD' AND b.enabled AND NOT EXISTS (SELECT 1 FROM naijue_erp.sku_barcode m WHERE m.sku_id = s.id AND m.barcode_kind = 'MAIN' AND m.enabled) AND (SELECT count(*) FROM naijue_erp.sku_barcode o WHERE o.sku_id = s.id AND o.barcode_kind = 'CONFIRMED_OLD' AND o.enabled) = 1) OR (sz.code = '900' AND b.barcode_kind = 'MAIN' AND NOT b.enabled AND NOT EXISTS (SELECT 1 FROM naijue_erp.sku_barcode e WHERE e.sku_id = s.id AND e.enabled) AND (SELECT count(*) FROM naijue_erp.sku_barcode d WHERE d.sku_id = s.id AND d.barcode_kind = 'MAIN' AND NOT d.enabled) = 1 AND EXISTS (SELECT 1 FROM naijue_erp.operation_receipt r JOIN naijue_erp.audit_change ac ON ac.operation_id = r.id WHERE r.target_type = 'PRODUCT' AND r.target_id = s.product_id AND r.request_key LIKE 'fixbc-%' AND EXISTS (SELECT 1 FROM jsonb_array_elements(coalesce(ac.after_values->'barcodes', '[]'::jsonb)) x(v) WHERE x.v->>'id' = b.id::text AND (x.v->>'enabled')::boolean = false))));
    IF cardinality(v_promote_ids) = 0 AND cardinality(v_reenable_ids) = 0 THEN CONTINUE; END IF;
    v_op_id := gen_random_uuid(); v_ts := clock_timestamp(); v_req_key := 'promote-adjudicated-main-20261208:' || p.id::text || ':v' || p.version::text; v_req_hash := encode(sha256(convert_to(v_req_key, 'UTF8')), 'hex');
    INSERT INTO naijue_erp.audit_change (id, operation_id, actor_account_id, object_type, object_id, action, old_version, new_version, before_values, after_values, occurred_at) VALUES (v_op_id, v_op_id, v_actor_id, 'PRODUCT', p.id, 'EDIT', p.version, p.version + 1, jsonb_build_object('version', p.version, 'barcodes', v_before_bc), jsonb_build_object('version', p.version + 1, 'barcodes', v_after_bc), v_ts);
    UPDATE naijue_erp.product SET version = p.version + 1 WHERE id = p.id AND version = p.version;
    IF NOT FOUND THEN RAISE EXCEPTION 'Product version conflict for %', p.id; END IF;
    IF cardinality(v_promote_ids) > 0 THEN UPDATE naijue_erp.sku_barcode SET barcode_kind = 'MAIN' WHERE id = ANY(v_promote_ids); GET DIAGNOSTICS v_cnt = ROW_COUNT; IF v_cnt <> cardinality(v_promote_ids) THEN RAISE EXCEPTION 'Promote count mismatch for %: expected %, got %', p.id, cardinality(v_promote_ids), v_cnt; END IF; v_promoted_total := v_promoted_total + v_cnt; END IF;
    IF cardinality(v_reenable_ids) > 0 THEN UPDATE naijue_erp.sku_barcode SET enabled = true WHERE id = ANY(v_reenable_ids); GET DIAGNOSTICS v_cnt = ROW_COUNT; IF v_cnt <> cardinality(v_reenable_ids) THEN RAISE EXCEPTION 'Re-enable 900 count mismatch for %: expected %, got %', p.id, cardinality(v_reenable_ids), v_cnt; END IF; v_reenabled_900_total := v_reenabled_900_total + v_cnt; END IF;
    INSERT INTO naijue_erp.operation_receipt (id, actor_account_id, request_key, request_hash, action, target_type, target_id, status, result_data, created_at, completed_at) VALUES (v_op_id, v_actor_id, v_req_key, v_req_hash, 'EDIT', 'PRODUCT', p.id, 'COMMITTED', jsonb_build_object('kind', 'PRODUCT', 'operationId', v_op_id, 'targetId', p.id, 'version', p.version + 1), v_ts, v_ts);
    v_products_updated := v_products_updated + 1;
  END LOOP;
  SELECT count(*) INTO STRICT v_rem_old FROM naijue_erp.sku s JOIN naijue_erp.product pr ON pr.id = s.product_id AND pr.deleted_at IS NULL JOIN naijue_erp.sku_barcode b ON b.sku_id = s.id WHERE s.enabled AND b.barcode_kind = 'CONFIRMED_OLD' AND b.enabled AND NOT EXISTS (SELECT 1 FROM naijue_erp.sku_barcode m WHERE m.sku_id = s.id AND m.barcode_kind = 'MAIN' AND m.enabled) AND (SELECT count(*) FROM naijue_erp.sku_barcode o WHERE o.sku_id = s.id AND o.barcode_kind = 'CONFIRMED_OLD' AND o.enabled) = 1;
  IF v_rem_old <> 0 THEN RAISE EXCEPTION 'Unpromoted single CONFIRMED_OLD barcodes remain: %', v_rem_old; END IF;
  SELECT count(*) INTO STRICT v_rem_900 FROM naijue_erp.sku s JOIN naijue_erp.product pr ON pr.id = s.product_id AND pr.deleted_at IS NULL JOIN naijue_erp.size sz ON sz.id = s.size_id AND sz.code = '900' JOIN naijue_erp.sku_barcode b ON b.sku_id = s.id WHERE s.enabled AND b.barcode_kind = 'MAIN' AND NOT b.enabled AND NOT EXISTS (SELECT 1 FROM naijue_erp.sku_barcode e WHERE e.sku_id = s.id AND e.enabled) AND (SELECT count(*) FROM naijue_erp.sku_barcode d WHERE d.sku_id = s.id AND d.barcode_kind = 'MAIN' AND NOT d.enabled) = 1 AND EXISTS (SELECT 1 FROM naijue_erp.operation_receipt r JOIN naijue_erp.audit_change ac ON ac.operation_id = r.id WHERE r.target_type = 'PRODUCT' AND r.target_id = s.product_id AND r.request_key LIKE 'fixbc-%' AND EXISTS (SELECT 1 FROM jsonb_array_elements(coalesce(ac.after_values->'barcodes', '[]'::jsonb)) x(v) WHERE x.v->>'id' = b.id::text AND (x.v->>'enabled')::boolean = false));
  IF v_rem_900 <> 0 THEN RAISE EXCEPTION 'Disabled fixbc 900 MAIN barcodes remain: %', v_rem_900; END IF;
  SELECT coalesce(sum(quantity), 0) INTO STRICT v_bal_after FROM naijue_erp.inventory_balance;
  RAISE NOTICE 'BARCODE_REPAIR_DONE products_updated=% promoted_to_main=% reenabled_900=% total_balance=%', v_products_updated, v_promoted_total, v_reenabled_900_total, v_bal_after;
END $$;
COMMIT;
\echo PROMOTE_OK
