\set ON_ERROR_STOP on
BEGIN;
SET LOCAL lock_timeout='750ms';
DELETE FROM naijue_erp.document_maintained_totals_state_v1;
COMMIT;
