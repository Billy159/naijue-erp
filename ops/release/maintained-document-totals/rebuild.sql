\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path=pg_catalog;
SET LOCAL statement_timeout='5s';
SET LOCAL lock_timeout='750ms';
LOCK TABLE naijue_erp.sales_line,naijue_erp.transfer_line IN SHARE ROW EXCLUSIVE MODE NOWAIT;
DELETE FROM naijue_erp.document_maintained_totals_state_v1;
DELETE FROM naijue_erp.sales_maintained_totals_v1;
INSERT INTO naijue_erp.sales_maintained_totals_v1 (document_id,active_line_count,quantity,unknown_count,incoming_quantity,outgoing_quantity)
 SELECT sales_id,count(*),coalesce(sum(quantity::numeric) FILTER(WHERE is_gift IS FALSE),0),count(*) FILTER(WHERE is_gift IS NULL),
  coalesce(sum(-(quantity::numeric)) FILTER(WHERE is_gift IS FALSE AND quantity<0),0),
  coalesce(sum(quantity::numeric) FILTER(WHERE is_gift IS FALSE AND quantity>0),0) FROM naijue_erp.sales_line WHERE is_current GROUP BY sales_id;
DELETE FROM naijue_erp.transfer_maintained_totals_v1;
INSERT INTO naijue_erp.transfer_maintained_totals_v1 (document_id,active_line_count,quantity)
 SELECT transfer_id,count(*),coalesce(sum(quantity::numeric),0) FROM naijue_erp.transfer_line WHERE is_current GROUP BY transfer_id;
INSERT INTO naijue_erp.document_maintained_totals_state_v1 VALUES (true);
COMMIT;
