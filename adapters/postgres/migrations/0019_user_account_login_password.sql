-- Idempotent migration:
-- Add nullable naijue_erp.user_account.login_password so administrators can view
-- and directly edit staff login passwords in the Staff & Accounts settings UI,
-- while keeping scrypt password_hash as the sole authentication credential and
-- excluding login_password from maintenance audit evidence payloads.

BEGIN ISOLATION LEVEL READ COMMITTED;

ALTER TABLE naijue_erp.user_account
  ADD COLUMN IF NOT EXISTS login_password text;

GRANT INSERT (login_password), UPDATE (login_password)
  ON TABLE naijue_erp.user_account
  TO erp_unified27_runtime_2393dbc6db9581c2;

CREATE OR REPLACE FUNCTION naijue_erp.clear_stale_login_password_on_hash_change() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'naijue_erp', 'pg_temp'
    AS $$
BEGIN
  IF NEW.password_hash IS DISTINCT FROM OLD.password_hash
     AND NEW.login_password IS NOT DISTINCT FROM OLD.login_password
     AND position('login_password' IN coalesce(pg_catalog.current_query(), '')) = 0 THEN
    NEW.login_password := NULL;
  END IF;
  RETURN NEW;
END $$;
ALTER FUNCTION naijue_erp.clear_stale_login_password_on_hash_change() OWNER TO erp35_owner_20261110_r3;

DROP TRIGGER IF EXISTS a_user_account_clear_stale_login_password ON naijue_erp.user_account;
CREATE TRIGGER a_user_account_clear_stale_login_password
  BEFORE UPDATE OF password_hash ON naijue_erp.user_account
  FOR EACH ROW EXECUTE FUNCTION naijue_erp.clear_stale_login_password_on_hash_change();

CREATE OR REPLACE FUNCTION naijue_erp.maintenance_staff_accounts(target uuid) RETURNS jsonb
    LANGUAGE sql STABLE
    SET search_path TO 'pg_catalog', 'naijue_erp', 'pg_temp'
    AS $$
  SELECT coalesce(jsonb_agg(to_jsonb(a)-ARRAY['password_hash','login_password'] ORDER BY id),'[]'::jsonb)
  FROM naijue_erp.user_account a
  WHERE staff_id=target;
$$;
ALTER FUNCTION naijue_erp.maintenance_staff_accounts(target uuid) OWNER TO erp35_owner_20261110_r3;

DO $$
DECLARE fn_def text; next_def text;
BEGIN
  SELECT pg_catalog.pg_get_functiondef('naijue_erp.guard_maintenance_account_event()'::regprocedure) INTO fn_def;
  IF fn_def IS NOT NULL AND position('''login_password''' IN fn_def) = 0 THEN
    next_def := replace(fn_def, 'to_jsonb(NEW)-''password_hash''', 'to_jsonb(NEW)-ARRAY[''password_hash'',''login_password'']');
    next_def := replace(next_def, 'previous-''password_hash''', 'previous-ARRAY[''password_hash'',''login_password'']');
    next_def := replace(next_def, 'ARRAY[''password_hash'',''auth_version'',''version'',''updated_at'']', 'ARRAY[''password_hash'',''login_password'',''auth_version'',''version'',''updated_at'']');
    EXECUTE next_def;
  END IF;

  SELECT pg_catalog.pg_get_functiondef('naijue_erp.validate_maintenance_root_commit()'::regprocedure) INTO fn_def;
  IF fn_def IS NOT NULL AND position('''login_password''' IN fn_def) = 0 THEN
    next_def := replace(fn_def, 'ARRAY[''password_hash'',''auth_version'',''version'',''updated_at'']', 'ARRAY[''password_hash'',''login_password'',''auth_version'',''version'',''updated_at'']');
    next_def := replace(next_def, 'to_jsonb(NEW)-''password_hash''', 'to_jsonb(NEW)-ARRAY[''password_hash'',''login_password'']');
    next_def := replace(next_def, 'to_jsonb(OLD)-''password_hash''', 'to_jsonb(OLD)-ARRAY[''password_hash'',''login_password'']');
    EXECUTE next_def;
  END IF;

  SELECT pg_catalog.pg_get_functiondef('naijue_erp.standard_admin_provision_only_v1(jsonb,text)'::regprocedure) INTO fn_def;
  IF fn_def IS NOT NULL AND position('''login_password''' IN fn_def) = 0 THEN
    next_def := replace(fn_def, 'to_jsonb(t)-''password_hash''', 'to_jsonb(t)-ARRAY[''password_hash'',''login_password'']');
    EXECUTE next_def;
  END IF;

  SELECT pg_catalog.pg_get_functiondef('naijue_erp.standard_admin_provision_proof_v1(uuid,text,jsonb,boolean)'::regprocedure) INTO fn_def;
  IF fn_def IS NOT NULL AND position('''login_password''' IN fn_def) = 0 THEN
    next_def := replace(fn_def, 'u-ARRAY[''password_hash'',''auth_version'',''version'',''updated_at'']', 'u-ARRAY[''password_hash'',''login_password'',''auth_version'',''version'',''updated_at'']');
    next_def := replace(next_def, 'original_account-ARRAY[''auth_version'',''version'',''updated_at'']', 'original_account-ARRAY[''login_password'',''auth_version'',''version'',''updated_at'']');
    next_def := replace(next_def, 'u-''password_hash''', 'u-ARRAY[''password_hash'',''login_password'']');
    EXECUTE next_def;
  END IF;
END $$;

COMMIT;
