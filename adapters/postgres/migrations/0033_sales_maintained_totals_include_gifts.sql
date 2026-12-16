-- Idempotent migration: include gift line quantities in sales_maintained_totals_v1 so sales list
-- row quantities and totals match total issued/returned pieces (consistent with detail footer).
BEGIN ISOLATION LEVEL READ COMMITTED;

CREATE OR REPLACE FUNCTION naijue_erp.refresh_sales_maintained_totals_v1(doc_ids uuid[]) RETURNS void
  LANGUAGE sql SECURITY DEFINER SET search_path TO 'pg_catalog', 'naijue_erp', 'pg_temp' AS $$
  WITH targets AS (SELECT DISTINCT id FROM unnest(doc_ids) AS t(id) WHERE id IS NOT NULL),
  agg AS (
    SELECT l.sales_id AS document_id, count(*) FILTER (WHERE l.is_gift IS NULL) AS unknown_count,
      coalesce(sum(l.quantity::numeric), 0) AS quantity,
      coalesce(sum(-(l.quantity::numeric)) FILTER (WHERE l.quantity < 0), 0) AS incoming_quantity,
      coalesce(sum(l.quantity::numeric) FILTER (WHERE l.quantity > 0), 0) AS outgoing_quantity
    FROM naijue_erp.sales_line l JOIN targets t ON t.id = l.sales_id WHERE l.is_current GROUP BY l.sales_id
  ),
  del AS (DELETE FROM naijue_erp.sales_maintained_totals_v1 m WHERE m.document_id IN (SELECT id FROM targets) AND NOT EXISTS (SELECT 1 FROM agg a WHERE a.document_id = m.document_id))
  INSERT INTO naijue_erp.sales_maintained_totals_v1 (document_id, unknown_count, quantity, incoming_quantity, outgoing_quantity)
  SELECT document_id, unknown_count, quantity, incoming_quantity, outgoing_quantity FROM agg
  ON CONFLICT (document_id) DO UPDATE SET unknown_count = EXCLUDED.unknown_count, quantity = EXCLUDED.quantity, incoming_quantity = EXCLUDED.incoming_quantity, outgoing_quantity = EXCLUDED.outgoing_quantity;
$$;
ALTER FUNCTION naijue_erp.refresh_sales_maintained_totals_v1(uuid[]) OWNER TO erp35_owner_20261110_r3;
REVOKE ALL ON FUNCTION naijue_erp.refresh_sales_maintained_totals_v1(uuid[]) FROM PUBLIC;

CREATE OR REPLACE FUNCTION naijue_erp.reconcile_document_maintained_totals_v1() RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'naijue_erp', 'pg_temp' AS $$
DECLARE v_sales_ids uuid[]; v_tr_ids uuid[]; v_sales_fixed integer := 0; v_tr_fixed integer := 0;
BEGIN
  WITH live_sales AS (
    SELECT l.sales_id AS document_id, count(*) FILTER (WHERE l.is_gift IS NULL) AS unknown_count,
      coalesce(sum(l.quantity::numeric), 0) AS quantity,
      coalesce(sum(-(l.quantity::numeric)) FILTER (WHERE l.quantity < 0), 0) AS incoming_quantity,
      coalesce(sum(l.quantity::numeric) FILTER (WHERE l.quantity > 0), 0) AS outgoing_quantity
    FROM naijue_erp.sales_line l WHERE l.is_current GROUP BY l.sales_id
  )
  SELECT coalesce(array_agg(coalesce(a.document_id, m.document_id) ORDER BY coalesce(a.document_id, m.document_id)), ARRAY[]::uuid[]) INTO v_sales_ids
  FROM live_sales a FULL OUTER JOIN naijue_erp.sales_maintained_totals_v1 m ON m.document_id = a.document_id
  WHERE a.document_id IS NULL OR m.document_id IS NULL OR a.unknown_count IS DISTINCT FROM m.unknown_count OR a.quantity IS DISTINCT FROM m.quantity OR a.incoming_quantity IS DISTINCT FROM m.incoming_quantity OR a.outgoing_quantity IS DISTINCT FROM m.outgoing_quantity;
  IF cardinality(v_sales_ids) > 0 THEN
    PERFORM 1 FROM naijue_erp.sales_header h WHERE h.id = ANY(v_sales_ids) ORDER BY h.id FOR KEY SHARE;
    PERFORM naijue_erp.refresh_sales_maintained_totals_v1(v_sales_ids);
    v_sales_fixed := cardinality(v_sales_ids);
  END IF;

  WITH live_tr AS (SELECT l.transfer_id AS document_id, coalesce(sum(l.quantity::numeric), 0) AS total_quantity FROM naijue_erp.transfer_line l WHERE l.is_current GROUP BY l.transfer_id)
  SELECT coalesce(array_agg(coalesce(a.document_id, m.document_id) ORDER BY coalesce(a.document_id, m.document_id)), ARRAY[]::uuid[]) INTO v_tr_ids
  FROM live_tr a FULL OUTER JOIN naijue_erp.transfer_maintained_totals_v1 m ON m.document_id = a.document_id
  WHERE a.document_id IS NULL OR m.document_id IS NULL OR a.total_quantity IS DISTINCT FROM m.total_quantity;
  IF cardinality(v_tr_ids) > 0 THEN
    PERFORM 1 FROM naijue_erp.transfer_header h WHERE h.id = ANY(v_tr_ids) ORDER BY h.id FOR KEY SHARE;
    PERFORM naijue_erp.refresh_transfer_maintained_totals_v1(v_tr_ids);
    v_tr_fixed := cardinality(v_tr_ids);
  END IF;

  IF pg_catalog.to_regprocedure('naijue_erp.touch_system_domain(text)') IS NOT NULL THEN
    IF v_sales_fixed > 0 THEN PERFORM naijue_erp.touch_system_domain('SALES'); END IF;
    IF v_tr_fixed > 0 THEN PERFORM naijue_erp.touch_system_domain('TRANSFERS'); END IF;
  END IF;
  RETURN jsonb_build_object('salesReconciled', v_sales_fixed, 'transferReconciled', v_tr_fixed);
END; $$;
ALTER FUNCTION naijue_erp.reconcile_document_maintained_totals_v1() OWNER TO erp35_owner_20261110_r3;
REVOKE ALL ON FUNCTION naijue_erp.reconcile_document_maintained_totals_v1() FROM PUBLIC;

DO $$
DECLARE v_res jsonb; v_sd bigint; v_td bigint;
BEGIN
  v_res := naijue_erp.reconcile_document_maintained_totals_v1();
  IF coalesce((v_res->>'salesReconciled')::integer, 0) = 0 AND coalesce((v_res->>'transferReconciled')::integer, 0) = 0 THEN RETURN; END IF;
  WITH live_sales AS (
    SELECT l.sales_id AS document_id, count(*) FILTER (WHERE l.is_gift IS NULL) AS unknown_count,
      coalesce(sum(l.quantity::numeric), 0) AS quantity,
      coalesce(sum(-(l.quantity::numeric)) FILTER (WHERE l.quantity < 0), 0) AS incoming_quantity,
      coalesce(sum(l.quantity::numeric) FILTER (WHERE l.quantity > 0), 0) AS outgoing_quantity
    FROM naijue_erp.sales_line l WHERE l.is_current GROUP BY l.sales_id
  )
  SELECT count(*) INTO v_sd FROM live_sales a FULL OUTER JOIN naijue_erp.sales_maintained_totals_v1 m ON m.document_id = a.document_id
  WHERE a.document_id IS NULL OR m.document_id IS NULL OR a.unknown_count IS DISTINCT FROM m.unknown_count OR a.quantity IS DISTINCT FROM m.quantity OR a.incoming_quantity IS DISTINCT FROM m.incoming_quantity OR a.outgoing_quantity IS DISTINCT FROM m.outgoing_quantity;
  WITH live_tr AS (SELECT l.transfer_id AS document_id, coalesce(sum(l.quantity::numeric), 0) AS total_quantity FROM naijue_erp.transfer_line l WHERE l.is_current GROUP BY l.transfer_id)
  SELECT count(*) INTO v_td FROM live_tr a FULL OUTER JOIN naijue_erp.transfer_maintained_totals_v1 m ON m.document_id = a.document_id
  WHERE a.document_id IS NULL OR m.document_id IS NULL OR a.total_quantity IS DISTINCT FROM m.total_quantity;
  IF v_sd <> 0 OR v_td <> 0 THEN RAISE EXCEPTION 'Document maintained totals drift remains after 0033 reconciliation: sales=%, transfer=%, result=%', v_sd, v_td, v_res; END IF;
END; $$;

COMMIT;
