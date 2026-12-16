-- Idempotent migration: backfill missing MAIN barcodes for historical/legacy SKUs
-- by inferring from unambiguous same-(product, color, fit) sibling MAIN barcodes
-- without changing product barcode schemes or modifying any existing barcode.
BEGIN ISOLATION LEVEL READ COMMITTED;

DO $m0035$
DECLARE
  v_admin_id uuid;
  v_prod record;
  v_old_ver integer;
  v_op_id uuid;
  v_now timestamptz;
  v_after_barcodes jsonb;
  v_existing_bcs integer := 0;
  v_inserted_bcs integer := 0;
  v_updated_prods integer := 0;
  v_row_count integer := 0;
BEGIN
  IF to_regclass('naijue_erp.sku_barcode') IS NULL OR to_regclass('naijue_erp.product') IS NULL THEN
    RETURN;
  END IF;

  SELECT a.id INTO v_admin_id
  FROM naijue_erp.user_account a
  JOIN naijue_erp.staff s ON s.id = a.staff_id
  LEFT JOIN naijue_erp.hall h ON h.id = s.hall_id
  WHERE a.login_enabled = true AND s.employment_status = '在职'
    AND (s.hall_id IS NULL OR h.enabled = true)
    AND (s.role = 'ADMIN' OR (s.roles IS NOT NULL AND 'ADMIN' = ANY(s.roles)))
  ORDER BY (a.login_name = 'admin') DESC, a.created_at ASC, a.id ASC
  LIMIT 1;
  IF v_admin_id IS NULL THEN RETURN; END IF;

  CREATE TEMP TABLE m0035_backfill_plan (
    product_id uuid NOT NULL,
    barcode_id uuid NOT NULL,
    sku_id uuid NOT NULL,
    barcode text NOT NULL,
    scheme_id uuid NULL
  ) ON COMMIT DROP;

  WITH cf_siblings AS (
    SELECT s.product_id, s.color_id, s.fit_id, p.size_group_id, bs.code_length AS scheme_len,
      z.code AS size_code, sb.barcode, length(sb.barcode) AS bc_len,
      (length(z.code) = 3 AND right(sb.barcode, 3) = z.code) AS match3,
      (length(z.code) >= 2 AND right(sb.barcode, 2) = right(z.code, 2)) AS match2,
      CASE WHEN length(sb.barcode) > 3 THEN left(sb.barcode, length(sb.barcode) - 3) ELSE '' END AS pref3,
      CASE WHEN length(sb.barcode) > 2 THEN left(sb.barcode, length(sb.barcode) - 2) ELSE '' END AS pref2
    FROM naijue_erp.sku s
    JOIN naijue_erp.product p ON p.id = s.product_id
    JOIN naijue_erp.size z ON z.id = s.size_id
    JOIN naijue_erp.sku_barcode sb ON sb.sku_id = s.id AND sb.barcode_kind = 'MAIN' AND sb.enabled = true
    LEFT JOIN naijue_erp.barcode_scheme bs ON bs.id = p.default_barcode_scheme_id
    WHERE p.deleted_at IS NULL AND s.enabled = true AND z.name <> '无尺码' AND coalesce(z.code, '') <> '900' AND length(coalesce(z.code, '')) >= 2
  ),
  cf_rules AS (
    SELECT product_id, color_id, fit_id, size_group_id, scheme_len,
      count(*) AS sibling_cnt,
      bool_and(match3) AS all_match3, count(DISTINCT pref3) AS distinct_pref3, min(pref3) AS pref3,
      bool_and(match2) AS all_match2, count(DISTINCT pref2) AS distinct_pref2, min(pref2) AS pref2,
      count(DISTINCT bc_len) AS distinct_len, min(bc_len) AS bc_len
    FROM cf_siblings
    GROUP BY product_id, color_id, fit_id, size_group_id, scheme_len
  ),
  sg_dup2 AS (
    SELECT m.size_group_id, (count(*) <> count(DISTINCT right(z.code, 2))) AS has_dup2
    FROM naijue_erp.size_group_member m
    JOIN naijue_erp.size z ON z.id = m.size_id
    WHERE z.name <> '无尺码' AND coalesce(z.code, '') <> '900' AND length(coalesce(z.code, '')) >= 2
    GROUP BY m.size_group_id
  ),
  raw_candidates AS (
    SELECT p.id AS product_id, s.id AS sku_id, p.default_barcode_scheme_id AS scheme_id,
      CASE
        WHEN r.all_match3 AND r.distinct_pref3 = 1 AND r.all_match2 AND r.distinct_pref2 = 1
          THEN CASE WHEN (r.pref3 || z.code) = (r.pref2 || right(z.code, 2)) THEN r.pref2 || right(z.code, 2) ELSE NULL END
        ELSE r.pref2 || right(z.code, 2)
      END AS candidate_bc
    FROM naijue_erp.sku s
    JOIN naijue_erp.product p ON p.id = s.product_id
    JOIN naijue_erp.size z ON z.id = s.size_id
    JOIN cf_rules r ON r.product_id = s.product_id AND r.color_id = s.color_id AND r.fit_id = s.fit_id
    LEFT JOIN sg_dup2 sd ON sd.size_group_id = p.size_group_id
    WHERE p.deleted_at IS NULL AND p.default_barcode_scheme_id IS NOT NULL AND s.enabled = true
      AND z.name <> '无尺码' AND coalesce(z.code, '') <> '900' AND length(coalesce(z.code, '')) >= 2
      AND NOT coalesce(sd.has_dup2, false)
      AND r.distinct_len = 1 AND r.bc_len > 2 AND r.all_match2 AND r.distinct_pref2 = 1
      AND (r.sibling_cnt >= 2 OR (r.scheme_len IS NOT NULL AND r.bc_len = r.scheme_len))
      AND NOT EXISTS (SELECT 1 FROM naijue_erp.sku_barcode sb WHERE sb.sku_id = s.id AND sb.barcode_kind = 'MAIN')
      AND NOT EXISTS (
        SELECT 1 FROM naijue_erp.sku s_old
        JOIN naijue_erp.sku_barcode sb_old ON sb_old.sku_id = s_old.id
        WHERE s_old.product_id = p.id AND sb_old.barcode_kind = 'CONFIRMED_OLD' AND sb_old.enabled = true
          AND p.default_barcode_scheme_id <> '0e70e45e-1a51-4d44-afe8-0002cf3fb7ef'::uuid
      )
  ),
  dedup_candidates AS (
    SELECT product_id, sku_id, scheme_id, candidate_bc, count(*) OVER (PARTITION BY candidate_bc) AS peer_cnt
    FROM raw_candidates
    WHERE candidate_bc IS NOT NULL AND length(candidate_bc) BETWEEN 3 AND 512
  )
  INSERT INTO m0035_backfill_plan (product_id, barcode_id, sku_id, barcode, scheme_id)
  SELECT product_id, gen_random_uuid(), sku_id, candidate_bc, scheme_id
  FROM dedup_candidates d
  WHERE d.peer_cnt = 1
    AND NOT EXISTS (SELECT 1 FROM naijue_erp.sku_barcode ex WHERE ex.barcode = d.candidate_bc)
  ORDER BY product_id, sku_id;

  FOR v_prod IN SELECT DISTINCT product_id FROM m0035_backfill_plan ORDER BY product_id LOOP
    SELECT version INTO v_old_ver FROM naijue_erp.product WHERE id = v_prod.product_id AND deleted_at IS NULL FOR UPDATE;
    IF NOT FOUND OR v_old_ver >= 2147483647 THEN CONTINUE; END IF;

    DELETE FROM m0035_backfill_plan bp
    WHERE bp.product_id = v_prod.product_id
      AND (NOT EXISTS (SELECT 1 FROM naijue_erp.sku s WHERE s.id = bp.sku_id AND s.enabled = true)
        OR EXISTS (SELECT 1 FROM naijue_erp.sku_barcode sb WHERE sb.sku_id = bp.sku_id AND sb.barcode_kind = 'MAIN')
        OR EXISTS (SELECT 1 FROM naijue_erp.sku_barcode ex WHERE ex.barcode = bp.barcode));

    SELECT jsonb_agg(
      jsonb_build_object('id', bp.barcode_id::text, 'barcode', bp.barcode, 'sku_id', bp.sku_id::text,
        'barcode_kind', 'MAIN', 'scheme_id', bp.scheme_id::text, 'enabled', true)
      ORDER BY bp.sku_id, bp.barcode_id
    ) INTO v_after_barcodes
    FROM m0035_backfill_plan bp WHERE bp.product_id = v_prod.product_id;

    IF v_after_barcodes IS NULL OR jsonb_array_length(v_after_barcodes) = 0 THEN CONTINUE; END IF;
    SELECT count(*)::integer INTO v_existing_bcs
    FROM naijue_erp.sku_barcode sb JOIN naijue_erp.sku s ON s.id = sb.sku_id
    WHERE s.product_id = v_prod.product_id;
    IF v_existing_bcs + jsonb_array_length(v_after_barcodes) > 20000 THEN CONTINUE; END IF;

    v_op_id := gen_random_uuid();
    v_now := clock_timestamp();

    INSERT INTO naijue_erp.audit_change
      (id, operation_id, actor_account_id, object_type, object_id, action, old_version, new_version, before_values, after_values, occurred_at)
    VALUES (
      v_op_id, v_op_id, v_admin_id, 'PRODUCT', v_prod.product_id, 'EDIT', v_old_ver, v_old_ver + 1,
      jsonb_build_object('version', v_old_ver, 'barcodes', '[]'::jsonb),
      jsonb_build_object('version', v_old_ver + 1, 'barcodes', v_after_barcodes),
      v_now
    );

    UPDATE naijue_erp.product SET version = v_old_ver + 1 WHERE id = v_prod.product_id;

    INSERT INTO naijue_erp.sku_barcode (id, barcode, sku_id, barcode_kind, scheme_id, enabled)
    SELECT bp.barcode_id, bp.barcode, bp.sku_id, 'MAIN', bp.scheme_id, true
    FROM m0035_backfill_plan bp WHERE bp.product_id = v_prod.product_id
    ORDER BY bp.sku_id, bp.barcode_id;
    GET DIAGNOSTICS v_row_count = ROW_COUNT;

    INSERT INTO naijue_erp.operation_receipt
      (id, actor_account_id, request_key, request_hash, action, target_type, target_id, status, result_data, completed_at)
    VALUES (
      v_op_id, v_admin_id,
      'migration-0035-sibling-barcode-backfill:' || v_prod.product_id::text || ':v' || (v_old_ver + 1)::text,
      encode(sha256(('0035:' || v_prod.product_id::text || ':' || v_after_barcodes::text)::bytea), 'hex'),
      'EDIT', 'PRODUCT', v_prod.product_id, 'COMMITTED',
      jsonb_build_object('operationId', v_op_id::text, 'kind', 'PRODUCT', 'targetId', v_prod.product_id::text, 'version', v_old_ver + 1),
      v_now
    );

    v_inserted_bcs := v_inserted_bcs + v_row_count;
    v_updated_prods := v_updated_prods + 1;
  END LOOP;

  IF v_inserted_bcs > 0 AND pg_catalog.to_regprocedure('naijue_erp.touch_system_domain(text)') IS NOT NULL THEN
    PERFORM naijue_erp.touch_system_domain('CATALOG');
    PERFORM naijue_erp.touch_system_domain('LABELS');
    PERFORM naijue_erp.touch_system_domain('INVENTORY');
  END IF;

  RAISE NOTICE 'm0035 backfilled % MAIN barcode(s) across % product(s)', v_inserted_bcs, v_updated_prods;
END $m0035$;

COMMIT;
