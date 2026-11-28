\set ON_ERROR_STOP on
BEGIN;
SET LOCAL lock_timeout = '750ms';
SET LOCAL statement_timeout = '2s';
DELETE FROM naijue_erp.inventory_maintained_state_v1;
COMMIT;
