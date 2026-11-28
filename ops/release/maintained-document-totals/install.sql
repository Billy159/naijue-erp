\set ON_ERROR_STOP on
-- PostgreSQL 17, verified EXACT27; do not use on the live instance before isolated validation.
BEGIN;
SET LOCAL search_path=pg_catalog;
SET LOCAL statement_timeout='5s';
SET LOCAL lock_timeout='750ms';
DO $profile$
BEGIN
  IF current_setting('server_version_num')::integer / 10000 <> 17
     OR to_regrole('erp_unified27_runtime_2393dbc6db9581c2') IS NULL
     OR to_regprocedure('naijue_erp.standard_business_ready()') IS NULL THEN
    RAISE EXCEPTION 'Unrecognized runtime for maintained document totals';
  END IF;
END
$profile$;
LOCK TABLE naijue_erp.sales_line,naijue_erp.transfer_line IN SHARE ROW EXCLUSIVE MODE NOWAIT;
CREATE TABLE naijue_erp.document_maintained_totals_state_v1 (singleton boolean PRIMARY KEY CHECK (singleton));
REVOKE ALL ON naijue_erp.document_maintained_totals_state_v1 FROM PUBLIC;
ALTER TABLE naijue_erp.document_maintained_totals_state_v1 ENABLE ROW LEVEL SECURITY;
CREATE POLICY runtime_read ON naijue_erp.document_maintained_totals_state_v1 FOR SELECT TO erp_unified27_runtime_2393dbc6db9581c2
  USING ((SELECT naijue_erp.standard_business_ready()));
GRANT SELECT ON naijue_erp.document_maintained_totals_state_v1 TO erp_unified27_runtime_2393dbc6db9581c2;

CREATE TABLE naijue_erp.sales_maintained_totals_v1 (
 document_id uuid PRIMARY KEY,active_line_count bigint NOT NULL CHECK(active_line_count>=0),quantity numeric NOT NULL,unknown_count bigint NOT NULL CHECK (unknown_count BETWEEN 0 AND active_line_count), incoming_quantity numeric NOT NULL CHECK (incoming_quantity>=0), outgoing_quantity numeric NOT NULL CHECK (outgoing_quantity>=0), CHECK (quantity=outgoing_quantity-incoming_quantity)
);
REVOKE ALL ON naijue_erp.sales_maintained_totals_v1 FROM PUBLIC;
ALTER TABLE naijue_erp.sales_maintained_totals_v1 ENABLE ROW LEVEL SECURITY;
-- Exact original line visibility is inherited from its document header and published import batch.
CREATE POLICY runtime_read ON naijue_erp.sales_maintained_totals_v1 FOR SELECT TO erp_unified27_runtime_2393dbc6db9581c2
 USING (EXISTS (SELECT 1 FROM naijue_erp.document_maintained_totals_state_v1)
  AND EXISTS (SELECT 1 FROM naijue_erp.sales_header h WHERE h.id=document_id));
GRANT SELECT ON naijue_erp.sales_maintained_totals_v1 TO erp_unified27_runtime_2393dbc6db9581c2;
CREATE FUNCTION naijue_erp.sales_maintained_totals_insert_v1() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $maintain$
BEGIN
  -- Insert zero rows first to allow validating the final state on UPDATE.
  INSERT INTO naijue_erp.sales_maintained_totals_v1 (document_id,active_line_count, unknown_count, quantity, incoming_quantity, outgoing_quantity)
    SELECT document_id,0, 0, 0, 0, 0 FROM (SELECT sales_id AS document_id, 1::int AS weight,
      count(*) AS active_line_count,
      count(*) FILTER(WHERE is_gift IS NULL) AS unknown_count,
      coalesce(sum(quantity::numeric) FILTER(WHERE is_gift IS FALSE),0) AS quantity,
      coalesce(sum(-(quantity::numeric)) FILTER(WHERE is_gift IS FALSE AND quantity<0),0) AS incoming_quantity,
      coalesce(sum(quantity::numeric) FILTER(WHERE is_gift IS FALSE AND quantity>0),0) AS outgoing_quantity
     FROM newrows WHERE is_current GROUP BY sales_id) movements GROUP BY document_id ORDER BY document_id
  ON CONFLICT (document_id) DO NOTHING;
  -- Ordered row locks plus additive exact updates avoid a stale recompute if two transactions insert different lines of the same document concurrently.
  PERFORM p.document_id FROM naijue_erp.sales_maintained_totals_v1 p
    JOIN (SELECT DISTINCT document_id FROM (SELECT sales_id AS document_id, 1::int AS weight,
      count(*) AS active_line_count,
      count(*) FILTER(WHERE is_gift IS NULL) AS unknown_count,
      coalesce(sum(quantity::numeric) FILTER(WHERE is_gift IS FALSE),0) AS quantity,
      coalesce(sum(-(quantity::numeric)) FILTER(WHERE is_gift IS FALSE AND quantity<0),0) AS incoming_quantity,
      coalesce(sum(quantity::numeric) FILTER(WHERE is_gift IS FALSE AND quantity>0),0) AS outgoing_quantity
     FROM newrows WHERE is_current GROUP BY sales_id) movements) m USING(document_id) ORDER BY p.document_id FOR UPDATE OF p;
  UPDATE naijue_erp.sales_maintained_totals_v1 curr SET active_line_count=curr.active_line_count+excluded.active_line_count, unknown_count=curr.unknown_count+excluded.unknown_count, quantity=curr.quantity+excluded.quantity, incoming_quantity=curr.incoming_quantity+excluded.incoming_quantity, outgoing_quantity=curr.outgoing_quantity+excluded.outgoing_quantity
  FROM (SELECT document_id,sum(weight*active_line_count) AS active_line_count, sum(weight*unknown_count) AS unknown_count, sum(weight*quantity) AS quantity, sum(weight*incoming_quantity) AS incoming_quantity, sum(weight*outgoing_quantity) AS outgoing_quantity FROM (SELECT sales_id AS document_id, 1::int AS weight,
      count(*) AS active_line_count,
      count(*) FILTER(WHERE is_gift IS NULL) AS unknown_count,
      coalesce(sum(quantity::numeric) FILTER(WHERE is_gift IS FALSE),0) AS quantity,
      coalesce(sum(-(quantity::numeric)) FILTER(WHERE is_gift IS FALSE AND quantity<0),0) AS incoming_quantity,
      coalesce(sum(quantity::numeric) FILTER(WHERE is_gift IS FALSE AND quantity>0),0) AS outgoing_quantity
     FROM newrows WHERE is_current GROUP BY sales_id) movements GROUP BY document_id) excluded
  WHERE curr.document_id=excluded.document_id;
  RETURN NULL;
END
$maintain$;
REVOKE ALL ON FUNCTION naijue_erp.sales_maintained_totals_insert_v1() FROM PUBLIC;
CREATE TRIGGER sales_maintained_totals_insert_v1 AFTER INSERT ON naijue_erp.sales_line REFERENCING NEW TABLE AS newrows FOR EACH STATEMENT EXECUTE FUNCTION naijue_erp.sales_maintained_totals_insert_v1();
CREATE FUNCTION naijue_erp.sales_maintained_totals_update_v1() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $maintain$
BEGIN
  -- Insert zero rows first to allow validating the final state on UPDATE.
  INSERT INTO naijue_erp.sales_maintained_totals_v1 (document_id,active_line_count, unknown_count, quantity, incoming_quantity, outgoing_quantity)
    SELECT document_id,0, 0, 0, 0, 0 FROM (SELECT sales_id AS document_id, 1::int AS weight,
      count(*) AS active_line_count,
      count(*) FILTER(WHERE is_gift IS NULL) AS unknown_count,
      coalesce(sum(quantity::numeric) FILTER(WHERE is_gift IS FALSE),0) AS quantity,
      coalesce(sum(-(quantity::numeric)) FILTER(WHERE is_gift IS FALSE AND quantity<0),0) AS incoming_quantity,
      coalesce(sum(quantity::numeric) FILTER(WHERE is_gift IS FALSE AND quantity>0),0) AS outgoing_quantity
     FROM newrows WHERE is_current GROUP BY sales_id UNION ALL SELECT sales_id AS document_id, -1::int AS weight,
      count(*) AS active_line_count,
      count(*) FILTER(WHERE is_gift IS NULL) AS unknown_count,
      coalesce(sum(quantity::numeric) FILTER(WHERE is_gift IS FALSE),0) AS quantity,
      coalesce(sum(-(quantity::numeric)) FILTER(WHERE is_gift IS FALSE AND quantity<0),0) AS incoming_quantity,
      coalesce(sum(quantity::numeric) FILTER(WHERE is_gift IS FALSE AND quantity>0),0) AS outgoing_quantity
     FROM oldrows WHERE is_current GROUP BY sales_id) movements GROUP BY document_id ORDER BY document_id
  ON CONFLICT (document_id) DO NOTHING;
  -- Ordered row locks plus additive exact updates avoid a stale recompute if two transactions insert different lines of the same document concurrently.
  PERFORM p.document_id FROM naijue_erp.sales_maintained_totals_v1 p
    JOIN (SELECT DISTINCT document_id FROM (SELECT sales_id AS document_id, 1::int AS weight,
      count(*) AS active_line_count,
      count(*) FILTER(WHERE is_gift IS NULL) AS unknown_count,
      coalesce(sum(quantity::numeric) FILTER(WHERE is_gift IS FALSE),0) AS quantity,
      coalesce(sum(-(quantity::numeric)) FILTER(WHERE is_gift IS FALSE AND quantity<0),0) AS incoming_quantity,
      coalesce(sum(quantity::numeric) FILTER(WHERE is_gift IS FALSE AND quantity>0),0) AS outgoing_quantity
     FROM newrows WHERE is_current GROUP BY sales_id UNION ALL SELECT sales_id AS document_id, -1::int AS weight,
      count(*) AS active_line_count,
      count(*) FILTER(WHERE is_gift IS NULL) AS unknown_count,
      coalesce(sum(quantity::numeric) FILTER(WHERE is_gift IS FALSE),0) AS quantity,
      coalesce(sum(-(quantity::numeric)) FILTER(WHERE is_gift IS FALSE AND quantity<0),0) AS incoming_quantity,
      coalesce(sum(quantity::numeric) FILTER(WHERE is_gift IS FALSE AND quantity>0),0) AS outgoing_quantity
     FROM oldrows WHERE is_current GROUP BY sales_id) movements) m USING(document_id) ORDER BY p.document_id FOR UPDATE OF p;
  UPDATE naijue_erp.sales_maintained_totals_v1 curr SET active_line_count=curr.active_line_count+excluded.active_line_count, unknown_count=curr.unknown_count+excluded.unknown_count, quantity=curr.quantity+excluded.quantity, incoming_quantity=curr.incoming_quantity+excluded.incoming_quantity, outgoing_quantity=curr.outgoing_quantity+excluded.outgoing_quantity
  FROM (SELECT document_id,sum(weight*active_line_count) AS active_line_count, sum(weight*unknown_count) AS unknown_count, sum(weight*quantity) AS quantity, sum(weight*incoming_quantity) AS incoming_quantity, sum(weight*outgoing_quantity) AS outgoing_quantity FROM (SELECT sales_id AS document_id, 1::int AS weight,
      count(*) AS active_line_count,
      count(*) FILTER(WHERE is_gift IS NULL) AS unknown_count,
      coalesce(sum(quantity::numeric) FILTER(WHERE is_gift IS FALSE),0) AS quantity,
      coalesce(sum(-(quantity::numeric)) FILTER(WHERE is_gift IS FALSE AND quantity<0),0) AS incoming_quantity,
      coalesce(sum(quantity::numeric) FILTER(WHERE is_gift IS FALSE AND quantity>0),0) AS outgoing_quantity
     FROM newrows WHERE is_current GROUP BY sales_id UNION ALL SELECT sales_id AS document_id, -1::int AS weight,
      count(*) AS active_line_count,
      count(*) FILTER(WHERE is_gift IS NULL) AS unknown_count,
      coalesce(sum(quantity::numeric) FILTER(WHERE is_gift IS FALSE),0) AS quantity,
      coalesce(sum(-(quantity::numeric)) FILTER(WHERE is_gift IS FALSE AND quantity<0),0) AS incoming_quantity,
      coalesce(sum(quantity::numeric) FILTER(WHERE is_gift IS FALSE AND quantity>0),0) AS outgoing_quantity
     FROM oldrows WHERE is_current GROUP BY sales_id) movements GROUP BY document_id) excluded
  WHERE curr.document_id=excluded.document_id;
  RETURN NULL;
END
$maintain$;
REVOKE ALL ON FUNCTION naijue_erp.sales_maintained_totals_update_v1() FROM PUBLIC;
CREATE TRIGGER sales_maintained_totals_update_v1 AFTER UPDATE ON naijue_erp.sales_line REFERENCING NEW TABLE AS newrows OLD TABLE AS oldrows FOR EACH STATEMENT EXECUTE FUNCTION naijue_erp.sales_maintained_totals_update_v1();
CREATE FUNCTION naijue_erp.sales_maintained_totals_delete_v1() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $maintain$
BEGIN
  -- Insert zero rows first to allow validating the final state on UPDATE.
  INSERT INTO naijue_erp.sales_maintained_totals_v1 (document_id,active_line_count, unknown_count, quantity, incoming_quantity, outgoing_quantity)
    SELECT document_id,0, 0, 0, 0, 0 FROM (SELECT sales_id AS document_id, -1::int AS weight,
      count(*) AS active_line_count,
      count(*) FILTER(WHERE is_gift IS NULL) AS unknown_count,
      coalesce(sum(quantity::numeric) FILTER(WHERE is_gift IS FALSE),0) AS quantity,
      coalesce(sum(-(quantity::numeric)) FILTER(WHERE is_gift IS FALSE AND quantity<0),0) AS incoming_quantity,
      coalesce(sum(quantity::numeric) FILTER(WHERE is_gift IS FALSE AND quantity>0),0) AS outgoing_quantity
     FROM oldrows WHERE is_current GROUP BY sales_id) movements GROUP BY document_id ORDER BY document_id
  ON CONFLICT (document_id) DO NOTHING;
  -- Ordered row locks plus additive exact updates avoid a stale recompute if two transactions insert different lines of the same document concurrently.
  PERFORM p.document_id FROM naijue_erp.sales_maintained_totals_v1 p
    JOIN (SELECT DISTINCT document_id FROM (SELECT sales_id AS document_id, -1::int AS weight,
      count(*) AS active_line_count,
      count(*) FILTER(WHERE is_gift IS NULL) AS unknown_count,
      coalesce(sum(quantity::numeric) FILTER(WHERE is_gift IS FALSE),0) AS quantity,
      coalesce(sum(-(quantity::numeric)) FILTER(WHERE is_gift IS FALSE AND quantity<0),0) AS incoming_quantity,
      coalesce(sum(quantity::numeric) FILTER(WHERE is_gift IS FALSE AND quantity>0),0) AS outgoing_quantity
     FROM oldrows WHERE is_current GROUP BY sales_id) movements) m USING(document_id) ORDER BY p.document_id FOR UPDATE OF p;
  UPDATE naijue_erp.sales_maintained_totals_v1 curr SET active_line_count=curr.active_line_count+excluded.active_line_count, unknown_count=curr.unknown_count+excluded.unknown_count, quantity=curr.quantity+excluded.quantity, incoming_quantity=curr.incoming_quantity+excluded.incoming_quantity, outgoing_quantity=curr.outgoing_quantity+excluded.outgoing_quantity
  FROM (SELECT document_id,sum(weight*active_line_count) AS active_line_count, sum(weight*unknown_count) AS unknown_count, sum(weight*quantity) AS quantity, sum(weight*incoming_quantity) AS incoming_quantity, sum(weight*outgoing_quantity) AS outgoing_quantity FROM (SELECT sales_id AS document_id, -1::int AS weight,
      count(*) AS active_line_count,
      count(*) FILTER(WHERE is_gift IS NULL) AS unknown_count,
      coalesce(sum(quantity::numeric) FILTER(WHERE is_gift IS FALSE),0) AS quantity,
      coalesce(sum(-(quantity::numeric)) FILTER(WHERE is_gift IS FALSE AND quantity<0),0) AS incoming_quantity,
      coalesce(sum(quantity::numeric) FILTER(WHERE is_gift IS FALSE AND quantity>0),0) AS outgoing_quantity
     FROM oldrows WHERE is_current GROUP BY sales_id) movements GROUP BY document_id) excluded
  WHERE curr.document_id=excluded.document_id;
  RETURN NULL;
END
$maintain$;
REVOKE ALL ON FUNCTION naijue_erp.sales_maintained_totals_delete_v1() FROM PUBLIC;
CREATE TRIGGER sales_maintained_totals_delete_v1 AFTER DELETE ON naijue_erp.sales_line REFERENCING OLD TABLE AS oldrows FOR EACH STATEMENT EXECUTE FUNCTION naijue_erp.sales_maintained_totals_delete_v1();

CREATE FUNCTION naijue_erp.sales_maintained_totals_truncate_v1() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $invalidate$
BEGIN
 DELETE FROM naijue_erp.document_maintained_totals_state_v1;
 DELETE FROM naijue_erp.sales_maintained_totals_v1;
 RETURN NULL;
END
$invalidate$;
REVOKE ALL ON FUNCTION naijue_erp.sales_maintained_totals_truncate_v1() FROM PUBLIC;
CREATE TRIGGER sales_maintained_totals_truncate_v1 AFTER TRUNCATE ON naijue_erp.sales_line FOR EACH STATEMENT EXECUTE FUNCTION naijue_erp.sales_maintained_totals_truncate_v1();

CREATE TABLE naijue_erp.transfer_maintained_totals_v1 (
 document_id uuid PRIMARY KEY,active_line_count bigint NOT NULL CHECK(active_line_count>=0),quantity numeric NOT NULL
);
REVOKE ALL ON naijue_erp.transfer_maintained_totals_v1 FROM PUBLIC;
ALTER TABLE naijue_erp.transfer_maintained_totals_v1 ENABLE ROW LEVEL SECURITY;
-- Exact original line visibility is inherited from its document header and published import batch.
CREATE POLICY runtime_read ON naijue_erp.transfer_maintained_totals_v1 FOR SELECT TO erp_unified27_runtime_2393dbc6db9581c2
 USING (EXISTS (SELECT 1 FROM naijue_erp.document_maintained_totals_state_v1)
  AND EXISTS (SELECT 1 FROM naijue_erp.transfer_header h WHERE h.id=document_id));
GRANT SELECT ON naijue_erp.transfer_maintained_totals_v1 TO erp_unified27_runtime_2393dbc6db9581c2;
CREATE FUNCTION naijue_erp.transfer_maintained_totals_insert_v1() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $maintain$
BEGIN
  -- Insert zero rows first to allow validating the final state on UPDATE.
  INSERT INTO naijue_erp.transfer_maintained_totals_v1 (document_id,active_line_count, quantity)
    SELECT document_id,0, 0 FROM (SELECT transfer_id AS document_id, 1::int AS weight,
      count(*) AS active_line_count,
      coalesce(sum(quantity::numeric), 0) AS quantity
     FROM newrows WHERE is_current GROUP BY transfer_id) movements GROUP BY document_id ORDER BY document_id
  ON CONFLICT (document_id) DO NOTHING;
  -- Ordered row locks plus additive exact updates avoid a stale recompute if two transactions insert different lines of the same document concurrently.
  PERFORM p.document_id FROM naijue_erp.transfer_maintained_totals_v1 p
    JOIN (SELECT DISTINCT document_id FROM (SELECT transfer_id AS document_id, 1::int AS weight,
      count(*) AS active_line_count,
      coalesce(sum(quantity::numeric), 0) AS quantity
     FROM newrows WHERE is_current GROUP BY transfer_id) movements) m USING(document_id) ORDER BY p.document_id FOR UPDATE OF p;
  UPDATE naijue_erp.transfer_maintained_totals_v1 curr SET active_line_count=curr.active_line_count+excluded.active_line_count, quantity=curr.quantity+excluded.quantity
  FROM (SELECT document_id,sum(weight*active_line_count) AS active_line_count, sum(weight*quantity) AS quantity FROM (SELECT transfer_id AS document_id, 1::int AS weight,
      count(*) AS active_line_count,
      coalesce(sum(quantity::numeric), 0) AS quantity
     FROM newrows WHERE is_current GROUP BY transfer_id) movements GROUP BY document_id) excluded
  WHERE curr.document_id=excluded.document_id;
  RETURN NULL;
END
$maintain$;
REVOKE ALL ON FUNCTION naijue_erp.transfer_maintained_totals_insert_v1() FROM PUBLIC;
CREATE TRIGGER transfer_maintained_totals_insert_v1 AFTER INSERT ON naijue_erp.transfer_line REFERENCING NEW TABLE AS newrows FOR EACH STATEMENT EXECUTE FUNCTION naijue_erp.transfer_maintained_totals_insert_v1();
CREATE FUNCTION naijue_erp.transfer_maintained_totals_update_v1() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $maintain$
BEGIN
  -- Insert zero rows first to allow validating the final state on UPDATE.
  INSERT INTO naijue_erp.transfer_maintained_totals_v1 (document_id,active_line_count, quantity)
    SELECT document_id,0, 0 FROM (SELECT transfer_id AS document_id, 1::int AS weight,
      count(*) AS active_line_count,
      coalesce(sum(quantity::numeric), 0) AS quantity
     FROM newrows WHERE is_current GROUP BY transfer_id UNION ALL SELECT transfer_id AS document_id, -1::int AS weight,
      count(*) AS active_line_count,
      coalesce(sum(quantity::numeric), 0) AS quantity
     FROM oldrows WHERE is_current GROUP BY transfer_id) movements GROUP BY document_id ORDER BY document_id
  ON CONFLICT (document_id) DO NOTHING;
  -- Ordered row locks plus additive exact updates avoid a stale recompute if two transactions insert different lines of the same document concurrently.
  PERFORM p.document_id FROM naijue_erp.transfer_maintained_totals_v1 p
    JOIN (SELECT DISTINCT document_id FROM (SELECT transfer_id AS document_id, 1::int AS weight,
      count(*) AS active_line_count,
      coalesce(sum(quantity::numeric), 0) AS quantity
     FROM newrows WHERE is_current GROUP BY transfer_id UNION ALL SELECT transfer_id AS document_id, -1::int AS weight,
      count(*) AS active_line_count,
      coalesce(sum(quantity::numeric), 0) AS quantity
     FROM oldrows WHERE is_current GROUP BY transfer_id) movements) m USING(document_id) ORDER BY p.document_id FOR UPDATE OF p;
  UPDATE naijue_erp.transfer_maintained_totals_v1 curr SET active_line_count=curr.active_line_count+excluded.active_line_count, quantity=curr.quantity+excluded.quantity
  FROM (SELECT document_id,sum(weight*active_line_count) AS active_line_count, sum(weight*quantity) AS quantity FROM (SELECT transfer_id AS document_id, 1::int AS weight,
      count(*) AS active_line_count,
      coalesce(sum(quantity::numeric), 0) AS quantity
     FROM newrows WHERE is_current GROUP BY transfer_id UNION ALL SELECT transfer_id AS document_id, -1::int AS weight,
      count(*) AS active_line_count,
      coalesce(sum(quantity::numeric), 0) AS quantity
     FROM oldrows WHERE is_current GROUP BY transfer_id) movements GROUP BY document_id) excluded
  WHERE curr.document_id=excluded.document_id;
  RETURN NULL;
END
$maintain$;
REVOKE ALL ON FUNCTION naijue_erp.transfer_maintained_totals_update_v1() FROM PUBLIC;
CREATE TRIGGER transfer_maintained_totals_update_v1 AFTER UPDATE ON naijue_erp.transfer_line REFERENCING NEW TABLE AS newrows OLD TABLE AS oldrows FOR EACH STATEMENT EXECUTE FUNCTION naijue_erp.transfer_maintained_totals_update_v1();
CREATE FUNCTION naijue_erp.transfer_maintained_totals_delete_v1() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $maintain$
BEGIN
  -- Insert zero rows first to allow validating the final state on UPDATE.
  INSERT INTO naijue_erp.transfer_maintained_totals_v1 (document_id,active_line_count, quantity)
    SELECT document_id,0, 0 FROM (SELECT transfer_id AS document_id, -1::int AS weight,
      count(*) AS active_line_count,
      coalesce(sum(quantity::numeric), 0) AS quantity
     FROM oldrows WHERE is_current GROUP BY transfer_id) movements GROUP BY document_id ORDER BY document_id
  ON CONFLICT (document_id) DO NOTHING;
  -- Ordered row locks plus additive exact updates avoid a stale recompute if two transactions insert different lines of the same document concurrently.
  PERFORM p.document_id FROM naijue_erp.transfer_maintained_totals_v1 p
    JOIN (SELECT DISTINCT document_id FROM (SELECT transfer_id AS document_id, -1::int AS weight,
      count(*) AS active_line_count,
      coalesce(sum(quantity::numeric), 0) AS quantity
     FROM oldrows WHERE is_current GROUP BY transfer_id) movements) m USING(document_id) ORDER BY p.document_id FOR UPDATE OF p;
  UPDATE naijue_erp.transfer_maintained_totals_v1 curr SET active_line_count=curr.active_line_count+excluded.active_line_count, quantity=curr.quantity+excluded.quantity
  FROM (SELECT document_id,sum(weight*active_line_count) AS active_line_count, sum(weight*quantity) AS quantity FROM (SELECT transfer_id AS document_id, -1::int AS weight,
      count(*) AS active_line_count,
      coalesce(sum(quantity::numeric), 0) AS quantity
     FROM oldrows WHERE is_current GROUP BY transfer_id) movements GROUP BY document_id) excluded
  WHERE curr.document_id=excluded.document_id;
  RETURN NULL;
END
$maintain$;
REVOKE ALL ON FUNCTION naijue_erp.transfer_maintained_totals_delete_v1() FROM PUBLIC;
CREATE TRIGGER transfer_maintained_totals_delete_v1 AFTER DELETE ON naijue_erp.transfer_line REFERENCING OLD TABLE AS oldrows FOR EACH STATEMENT EXECUTE FUNCTION naijue_erp.transfer_maintained_totals_delete_v1();

CREATE FUNCTION naijue_erp.transfer_maintained_totals_truncate_v1() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $invalidate$
BEGIN
 DELETE FROM naijue_erp.document_maintained_totals_state_v1;
 DELETE FROM naijue_erp.transfer_maintained_totals_v1;
 RETURN NULL;
END
$invalidate$;
REVOKE ALL ON FUNCTION naijue_erp.transfer_maintained_totals_truncate_v1() FROM PUBLIC;
CREATE TRIGGER transfer_maintained_totals_truncate_v1 AFTER TRUNCATE ON naijue_erp.transfer_line FOR EACH STATEMENT EXECUTE FUNCTION naijue_erp.transfer_maintained_totals_truncate_v1();
-- Backfill and activate atomically while writes to both source tables are excluded.
INSERT INTO naijue_erp.sales_maintained_totals_v1 (document_id,active_line_count,quantity,unknown_count,incoming_quantity,outgoing_quantity)
 SELECT sales_id,count(*),coalesce(sum(quantity::numeric) FILTER(WHERE is_gift IS FALSE),0),count(*) FILTER(WHERE is_gift IS NULL),
  coalesce(sum(-(quantity::numeric)) FILTER(WHERE is_gift IS FALSE AND quantity<0),0),
  coalesce(sum(quantity::numeric) FILTER(WHERE is_gift IS FALSE AND quantity>0),0) FROM naijue_erp.sales_line WHERE is_current GROUP BY sales_id;
INSERT INTO naijue_erp.transfer_maintained_totals_v1 (document_id,active_line_count,quantity)
 SELECT transfer_id,count(*),coalesce(sum(quantity::numeric),0) FROM naijue_erp.transfer_line WHERE is_current GROUP BY transfer_id;
INSERT INTO naijue_erp.document_maintained_totals_state_v1 VALUES (true);
COMMIT;
