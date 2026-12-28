BEGIN ISOLATION LEVEL READ COMMITTED;

ALTER TABLE naijue_erp.payment_account
  ADD COLUMN IF NOT EXISTS bank_name text,
  ADD COLUMN IF NOT EXISTS bank_account_name text,
  ADD COLUMN IF NOT EXISTS bank_card_number text,
  ADD COLUMN IF NOT EXISTS note text;

GRANT INSERT (bank_name, bank_account_name, bank_card_number, note),
      UPDATE (bank_name, bank_account_name, bank_card_number, note)
  ON TABLE naijue_erp.payment_account TO erp_unified27_runtime_2393dbc6db9581c2;

COMMIT;
