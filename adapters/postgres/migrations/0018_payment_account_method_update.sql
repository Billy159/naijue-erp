-- Idempotent migration:
-- Allow runtime role to update payment_account.payment_method_id when editing a payment account.

BEGIN ISOLATION LEVEL READ COMMITTED;

GRANT UPDATE (payment_method_id) ON TABLE naijue_erp.payment_account TO erp_unified27_runtime_2393dbc6db9581c2;

COMMIT;
