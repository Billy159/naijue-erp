-- Idempotent migration (superseded on upgraded DBs by 0033_sales_maintained_totals_include_gifts.sql).
BEGIN ISOLATION LEVEL READ COMMITTED;
DO $m0032$
DECLARE v_sales_ids uuid[]; v_tr_ids uuid[];
BEGIN
  IF pg_catalog.pg_get_functiondef('naijue_erp.refresh_sales_maintained_totals_v1(uuid[])'::regprocedure) NOT LIKE '%is_gift IS FALSE%' THEN RETURN; END IF;
  WITH live_sales AS (
    SELECT l.sales_id AS document_id, count(*) FILTER (WHERE l.is_gift IS NULL) AS unknown_count,
      coalesce(sum(l.quantity::numeric) FILTER (WHERE l.is_gift IS FALSE), 0) AS quantity,
      coalesce(sum(-(l.quantity::numeric)) FILTER (WHERE l.is_gift IS FALSE AND l.quantity < 0), 0) AS incoming_quantity,
      coalesce(sum(l.quantity::numeric) FILTER (WHERE l.is_gift IS FALSE AND l.quantity > 0), 0) AS outgoing_quantity
    FROM naijue_erp.sales_line l WHERE l.is_current GROUP BY l.sales_id
  )
  SELECT coalesce(array_agg(coalesce(a.document_id, m.document_id) ORDER BY coalesce(a.document_id, m.document_id)), ARRAY[]::uuid[]) INTO v_sales_ids
  FROM live_sales a FULL OUTER JOIN naijue_erp.sales_maintained_totals_v1 m ON m.document_id = a.document_id
  WHERE a.document_id IS NULL OR m.document_id IS NULL OR a.unknown_count IS DISTINCT FROM m.unknown_count OR a.quantity IS DISTINCT FROM m.quantity OR a.incoming_quantity IS DISTINCT FROM m.incoming_quantity OR a.outgoing_quantity IS DISTINCT FROM m.outgoing_quantity;
  IF cardinality(v_sales_ids) > 0 THEN PERFORM 1 FROM naijue_erp.sales_header h WHERE h.id = ANY(v_sales_ids) ORDER BY h.id FOR KEY SHARE; PERFORM naijue_erp.refresh_sales_maintained_totals_v1(v_sales_ids); END IF;
  WITH live_tr AS (SELECT l.transfer_id AS document_id, coalesce(sum(l.quantity::numeric), 0) AS total_quantity FROM naijue_erp.transfer_line l WHERE l.is_current GROUP BY l.transfer_id)
  SELECT coalesce(array_agg(coalesce(a.document_id, m.document_id) ORDER BY coalesce(a.document_id, m.document_id)), ARRAY[]::uuid[]) INTO v_tr_ids
  FROM live_tr a FULL OUTER JOIN naijue_erp.transfer_maintained_totals_v1 m ON m.document_id = a.document_id
  WHERE a.document_id IS NULL OR m.document_id IS NULL OR a.total_quantity IS DISTINCT FROM m.total_quantity;
  IF cardinality(v_tr_ids) > 0 THEN PERFORM 1 FROM naijue_erp.transfer_header h WHERE h.id = ANY(v_tr_ids) ORDER BY h.id FOR KEY SHARE; PERFORM naijue_erp.refresh_transfer_maintained_totals_v1(v_tr_ids); END IF;
  IF pg_catalog.to_regprocedure('naijue_erp.touch_system_domain(text)') IS NOT NULL THEN
    IF cardinality(v_sales_ids) > 0 THEN PERFORM naijue_erp.touch_system_domain('SALES'); END IF;
    IF cardinality(v_tr_ids) > 0 THEN PERFORM naijue_erp.touch_system_domain('TRANSFERS'); END IF;
  END IF;
END $m0032$;
COMMIT;
