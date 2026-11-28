\set ON_ERROR_STOP on
-- Read-only run as the role authorized for maintenance verification.
BEGIN READ ONLY;
SELECT to_regclass('naijue_erp.inventory_maintained_state_v1') AS state,
       to_regclass('naijue_erp.inventory_maintained_key_v1') AS projection;
SELECT published_batch_id FROM naijue_erp.inventory_maintained_state_v1;
SELECT n.nspname,c.relname,t.tgname,t.tgenabled
  FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid
  JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='naijue_erp'
  AND t.tgname LIKE 'inventory_maintained_%_v1' ORDER BY c.relname,t.tgname;
COMMIT;
