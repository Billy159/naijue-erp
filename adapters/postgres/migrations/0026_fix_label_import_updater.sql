-- Idempotent migration: re-attribute historical label templates & size mappings
-- imported with a non-admin/non-warehouse account (e.g. SALESPERSON) to the
-- System Administrator ('admin') account.

BEGIN ISOLATION LEVEL READ COMMITTED;

DO $$
DECLARE
  admin_account_id uuid;
BEGIN
  SELECT a.id
    INTO admin_account_id
    FROM naijue_erp.user_account a
    JOIN naijue_erp.staff s ON s.id = a.staff_id
   WHERE a.login_name = 'admin'
     AND (s.role = 'ADMIN' OR (s.roles IS NOT NULL AND 'ADMIN' = ANY(s.roles)))
   ORDER BY a.created_at ASC
   LIMIT 1;

  IF admin_account_id IS NULL THEN
    SELECT a.id
      INTO admin_account_id
      FROM naijue_erp.user_account a
      JOIN naijue_erp.staff s ON s.id = a.staff_id
     WHERE s.role = 'ADMIN' OR (s.roles IS NOT NULL AND 'ADMIN' = ANY(s.roles))
     ORDER BY a.created_at ASC
     LIMIT 1;
  END IF;

  IF admin_account_id IS NULL THEN
    RETURN;
  END IF;

  IF to_regclass('naijue_erp.label_template') IS NOT NULL THEN
    UPDATE naijue_erp.label_template t
       SET updated_by_account_id = admin_account_id
      FROM naijue_erp.user_account a
      JOIN naijue_erp.staff s ON s.id = a.staff_id
     WHERE t.updated_by_account_id = a.id
       AND s.role NOT IN ('ADMIN', 'WAREHOUSE')
       AND NOT (s.roles IS NOT NULL AND s.roles && ARRAY['ADMIN', 'WAREHOUSE']::text[]);
  END IF;

  IF to_regclass('naijue_erp.label_size_default_mapping') IS NOT NULL THEN
    UPDATE naijue_erp.label_size_default_mapping t
       SET updated_by_account_id = admin_account_id
      FROM naijue_erp.user_account a
      JOIN naijue_erp.staff s ON s.id = a.staff_id
     WHERE t.updated_by_account_id = a.id
       AND s.role NOT IN ('ADMIN', 'WAREHOUSE')
       AND NOT (s.roles IS NOT NULL AND s.roles && ARRAY['ADMIN', 'WAREHOUSE']::text[]);
  END IF;

  IF to_regclass('naijue_erp.label_product_size_override') IS NOT NULL THEN
    UPDATE naijue_erp.label_product_size_override t
       SET updated_by_account_id = admin_account_id
      FROM naijue_erp.user_account a
      JOIN naijue_erp.staff s ON s.id = a.staff_id
     WHERE t.updated_by_account_id = a.id
       AND s.role NOT IN ('ADMIN', 'WAREHOUSE')
       AND NOT (s.roles IS NOT NULL AND s.roles && ARRAY['ADMIN', 'WAREHOUSE']::text[]);
  END IF;
END $$;

COMMIT;
