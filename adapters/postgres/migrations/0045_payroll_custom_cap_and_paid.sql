BEGIN ISOLATION LEVEL READ COMMITTED;

ALTER TABLE naijue_erp.payroll_employee
  ADD COLUMN IF NOT EXISTS custom_public_cap_minor bigint NULL;

ALTER TABLE naijue_erp.payroll_payment_split
  ADD COLUMN IF NOT EXISTS paid_accounts jsonb NOT NULL DEFAULT '[]'::jsonb;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'payroll_employee_custom_public_cap_check'
                 AND conrelid = 'naijue_erp.payroll_employee'::regclass) THEN
    ALTER TABLE naijue_erp.payroll_employee ADD CONSTRAINT payroll_employee_custom_public_cap_check
      CHECK (custom_public_cap_minor IS NULL OR custom_public_cap_minor >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'payroll_payment_split_paid_accounts_check'
                 AND conrelid = 'naijue_erp.payroll_payment_split'::regclass) THEN
    ALTER TABLE naijue_erp.payroll_payment_split ADD CONSTRAINT payroll_payment_split_paid_accounts_check
      CHECK (jsonb_typeof(paid_accounts) = 'array');
  END IF;
END $$;

COMMIT;
