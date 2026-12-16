-- Idempotent initial-password restriction; credential state is not audit evidence.
BEGIN ISOLATION LEVEL READ COMMITTED;
ALTER TABLE naijue_erp.user_account ADD COLUMN IF NOT EXISTS must_change_password boolean NOT NULL DEFAULT false;
GRANT INSERT (must_change_password), UPDATE (must_change_password)
  ON TABLE naijue_erp.user_account TO erp_unified27_runtime_2393dbc6db9581c2;
DO $$
DECLARE signature text; definition text;
BEGIN
  FOREACH signature IN ARRAY ARRAY[
    'maintenance_staff_accounts(uuid)', 'guard_maintenance_account_event()',
    'validate_maintenance_root_commit()', 'standard_admin_provision_only_v1(jsonb,text)',
    'standard_admin_provision_proof_v1(uuid,text,jsonb,boolean)'
  ] LOOP
    definition := pg_catalog.pg_get_functiondef(('naijue_erp.' || signature)::regprocedure);
    IF position('''must_change_password''' IN definition) = 0 THEN
      EXECUTE replace(definition, '''login_password''', '''login_password'',''must_change_password''');
    END IF;
  END LOOP;
END $$;
-- Trusted migration-only backfill has no maintenance command/audit or credential change.
ALTER TABLE naijue_erp.user_account DISABLE TRIGGER account_maintenance_event;
ALTER TABLE naijue_erp.user_account DISABLE TRIGGER user_account_maintenance_final_consistency;
UPDATE naijue_erp.user_account a
   SET must_change_password = (s.role <> 'ADMIN' AND NOT ('ADMIN' = ANY(coalesce(s.roles, ARRAY[]::text[]))))
  FROM naijue_erp.staff s
 WHERE s.id = a.staff_id
   AND a.login_password = '12345678';
SET CONSTRAINTS ALL IMMEDIATE;
ALTER TABLE naijue_erp.user_account ENABLE TRIGGER account_maintenance_event;
ALTER TABLE naijue_erp.user_account ENABLE TRIGGER user_account_maintenance_final_consistency;
COMMIT;
