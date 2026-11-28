\set ON_ERROR_STOP on
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout='5s';

WITH canonical AS (SELECT sales_id,count(*),coalesce(sum(quantity::numeric) FILTER(WHERE is_gift IS FALSE),0),count(*) FILTER(WHERE is_gift IS NULL),
  coalesce(sum(-(quantity::numeric)) FILTER(WHERE is_gift IS FALSE AND quantity<0),0),
  coalesce(sum(quantity::numeric) FILTER(WHERE is_gift IS FALSE AND quantity>0),0) FROM naijue_erp.sales_line WHERE is_current GROUP BY sales_id), maintained AS (SELECT document_id,active_line_count,quantity,unknown_count,incoming_quantity,outgoing_quantity FROM naijue_erp.sales_maintained_totals_v1 WHERE active_line_count>0 OR quantity<>0),
 differences AS ((SELECT * FROM canonical EXCEPT SELECT * FROM maintained) UNION ALL
                 (SELECT * FROM maintained EXCEPT SELECT * FROM canonical))
SELECT 'sales' AS kind,count(*) AS mismatches FROM differences;

WITH canonical AS (SELECT transfer_id,count(*),coalesce(sum(quantity::numeric),0) FROM naijue_erp.transfer_line WHERE is_current GROUP BY transfer_id), maintained AS (SELECT document_id,active_line_count,quantity FROM naijue_erp.transfer_maintained_totals_v1 WHERE active_line_count>0 OR quantity<>0),
 differences AS ((SELECT * FROM canonical EXCEPT SELECT * FROM maintained) UNION ALL
                 (SELECT * FROM maintained EXCEPT SELECT * FROM canonical))
SELECT 'transfer' AS kind,count(*) AS mismatches FROM differences;
SELECT EXISTS(SELECT 1 FROM naijue_erp.document_maintained_totals_state_v1) AS certified;
COMMIT;
