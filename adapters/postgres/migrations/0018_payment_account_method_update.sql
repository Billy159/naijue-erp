-- Idempotent migration:
-- 1. Allow runtime role to update payment_account.payment_method_id when editing a payment account.
-- 2. Snapshot payment_method_id on historical finance_document_settlement rows (including T+ imports)
--    and on ACCOUNT_TRANSFER finance_document rows so rebinding an account never reclassifies history.

BEGIN ISOLATION LEVEL READ COMMITTED;

GRANT UPDATE (payment_method_id) ON TABLE naijue_erp.payment_account TO erp_unified27_runtime_2393dbc6db9581c2;

ALTER TABLE naijue_erp.finance_document
  ADD COLUMN IF NOT EXISTS from_payment_method_id uuid REFERENCES naijue_erp.payment_method(id),
  ADD COLUMN IF NOT EXISTS to_payment_method_id uuid REFERENCES naijue_erp.payment_method(id);

UPDATE naijue_erp.finance_document_settlement s
SET payment_method_id = pa.payment_method_id
FROM naijue_erp.payment_account pa
WHERE s.payment_account_id = pa.id
  AND s.payment_method_id IS NULL;

UPDATE naijue_erp.finance_document d
SET from_payment_method_id = COALESCE(d.from_payment_method_id, fa.payment_method_id),
    to_payment_method_id = COALESCE(d.to_payment_method_id, ta.payment_method_id)
FROM naijue_erp.payment_account fa, naijue_erp.payment_account ta
WHERE d.doc_kind = 'ACCOUNT_TRANSFER'
  AND d.from_account_id = fa.id
  AND d.to_account_id = ta.id
  AND (d.from_payment_method_id IS NULL OR d.to_payment_method_id IS NULL);

COMMIT;
