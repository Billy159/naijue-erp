\set ON_ERROR_STOP on
BEGIN;
SET LOCAL lock_timeout = '750ms';
SET LOCAL statement_timeout = '2s';
-- Drop triggers first within the same transaction. Original triggers, tables,
-- and policy bodies stay intact. Readers already using the projection must
-- finish before DROP; disable.sql permits a non-DDL fast rollback first.
DROP TRIGGER inventory_maintained_balance_change_v1 ON naijue_erp.inventory_balance;
DROP TRIGGER inventory_maintained_ledger_change_v1 ON naijue_erp.inventory_ledger;
DROP TRIGGER inventory_maintained_import_key_v1 ON naijue_erp.import_record;
DROP TRIGGER inventory_maintained_import_mutation_v1 ON naijue_erp.import_record;
DROP TRIGGER inventory_maintained_batch_mutation_v1 ON naijue_erp.import_batch;
DROP TRIGGER inventory_maintained_receipt_mutation_v1 ON naijue_erp.operation_receipt;
DROP TRIGGER inventory_maintained_audit_mutation_v1 ON naijue_erp.audit_change;
DROP TRIGGER inventory_maintained_balance_truncate_v1 ON naijue_erp.inventory_balance;
DROP TRIGGER inventory_maintained_ledger_truncate_v1 ON naijue_erp.inventory_ledger;
DROP FUNCTION naijue_erp.inventory_maintained_balance_v1(), naijue_erp.inventory_maintained_ledger_v1(),
  naijue_erp.inventory_maintained_invalidate_v1();
DROP TABLE naijue_erp.inventory_maintained_key_v1, naijue_erp.inventory_maintained_state_v1;
COMMIT;
