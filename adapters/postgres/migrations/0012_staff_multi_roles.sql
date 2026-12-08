-- Idempotent, backward-compatible migration: Upgrade staff roles from single role
-- to multi-role union (staff.roles text[]), keeping staff.role synchronized as the
-- canonical primary role (ADMIN > WAREHOUSE > FINANCE > SALESPERSON).

BEGIN ISOLATION LEVEL READ COMMITTED;

CREATE OR REPLACE FUNCTION naijue_erp.canonical_staff_roles(input text[]) RETURNS text[]
    LANGUAGE plpgsql IMMUTABLE SET search_path TO 'pg_catalog', 'naijue_erp', 'pg_temp' AS $$
DECLARE item text; out_roles text[] := ARRAY[]::text[]; ordered text[] := ARRAY['ADMIN', 'WAREHOUSE', 'FINANCE', 'SALESPERSON'];
BEGIN
  IF input IS NULL OR cardinality(input) = 0 THEN RETURN NULL; END IF;
  IF cardinality(input) = 1 AND input[1] IS NOT NULL AND NOT (input[1] = ANY(ordered)) THEN
    RETURN ARRAY[input[1]];
  END IF;
  FOREACH item IN ARRAY input LOOP IF item IS NULL OR NOT (item = ANY(ordered)) THEN RETURN NULL; END IF; END LOOP;
  FOREACH item IN ARRAY ordered LOOP IF item = ANY(input) THEN out_roles := array_append(out_roles, item); END IF; END LOOP;
  RETURN out_roles;
END $$;
ALTER FUNCTION naijue_erp.canonical_staff_roles(text[]) OWNER TO erp35_owner_20261110_r3;
GRANT EXECUTE ON FUNCTION naijue_erp.canonical_staff_roles(text[]) TO PUBLIC;

CREATE OR REPLACE FUNCTION naijue_erp.sync_staff_roles_before_write() RETURNS trigger
    LANGUAGE plpgsql SET search_path TO 'pg_catalog', 'naijue_erp', 'pg_temp' AS $$
DECLARE canonical text[];
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.roles IS NOT DISTINCT FROM OLD.roles AND NEW.role IS DISTINCT FROM OLD.role THEN
    canonical := naijue_erp.canonical_staff_roles(ARRAY[NEW.role]);
  ELSE
    canonical := naijue_erp.canonical_staff_roles(CASE WHEN NEW.roles IS NULL THEN ARRAY[NEW.role] ELSE NEW.roles END);
  END IF;
  IF canonical IS NULL OR cardinality(canonical) = 0 THEN RAISE EXCEPTION 'Invalid staff roles' USING ERRCODE = '23514'; END IF;
  NEW.roles := canonical; NEW.role := canonical[1]; RETURN NEW;
END $$;
ALTER FUNCTION naijue_erp.sync_staff_roles_before_write() OWNER TO erp35_owner_20261110_r3;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='naijue_erp' AND table_name='staff' AND column_name='roles') THEN
    ALTER TABLE naijue_erp.staff ADD COLUMN roles text[];
    ALTER TABLE naijue_erp.staff DISABLE TRIGGER staff_maintenance_before_root;
    ALTER TABLE naijue_erp.staff DISABLE TRIGGER staff_maintenance_final_consistency;
    ALTER TABLE naijue_erp.staff DISABLE TRIGGER staff_available_administrator;
    UPDATE naijue_erp.staff SET roles = naijue_erp.canonical_staff_roles(ARRAY[role]) WHERE roles IS NULL;
    ALTER TABLE naijue_erp.staff ENABLE TRIGGER staff_maintenance_before_root;
    ALTER TABLE naijue_erp.staff ENABLE TRIGGER staff_maintenance_final_consistency;
    ALTER TABLE naijue_erp.staff ENABLE TRIGGER staff_available_administrator;
    ALTER TABLE naijue_erp.staff ALTER COLUMN roles SET NOT NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='naijue_erp.staff'::regclass AND conname='staff_roles_canonical_check') THEN
    ALTER TABLE naijue_erp.staff ADD CONSTRAINT staff_roles_canonical_check
      CHECK (cardinality(roles) >= 1 AND roles = naijue_erp.canonical_staff_roles(roles) AND role = roles[1]);
  END IF;
END $$;

DROP TRIGGER IF EXISTS a_staff_sync_roles ON naijue_erp.staff;
CREATE TRIGGER a_staff_sync_roles BEFORE INSERT OR UPDATE ON naijue_erp.staff
  FOR EACH ROW EXECUTE FUNCTION naijue_erp.sync_staff_roles_before_write();

GRANT INSERT (roles), UPDATE (roles) ON TABLE naijue_erp.staff TO erp_unified27_runtime_2393dbc6db9581c2;

-- Upgrade existing DB trigger functions in place to evaluate multi-role unions on staff.roles
DO $$
DECLARE fn_def text; next_def text;
BEGIN
  SELECT pg_catalog.pg_get_functiondef('naijue_erp.guard_maintenance_audit_actor()'::regprocedure) INTO fn_def;
  IF fn_def IS NOT NULL AND position('s.roles' IN fn_def) = 0 THEN
    next_def := replace(fn_def, 'SELECT a.login_enabled,s.role,s.employment_status,s.hall_id INTO actor', 'SELECT a.login_enabled,s.role,s.roles,s.employment_status,s.hall_id INTO actor');
    next_def := replace(next_def, 'actor.role=''ADMIN''', '''ADMIN'' = ANY(actor.roles)');
    next_def := replace(next_def, 'actor.role=''WAREHOUSE''', '''WAREHOUSE'' = ANY(actor.roles)');
    next_def := replace(next_def, 'actor.role=''FINANCE''', '''FINANCE'' = ANY(actor.roles)');
    next_def := replace(next_def, 'actor.role=''SALESPERSON''', '''SALESPERSON'' = ANY(actor.roles)');
    EXECUTE next_def;
  END IF;

  SELECT pg_catalog.pg_get_functiondef('naijue_erp.validate_available_administrator_commit()'::regprocedure) INTO fn_def;
  IF fn_def IS NOT NULL AND position('s.roles' IN fn_def) = 0 THEN
    next_def := replace(fn_def, 'IF NEW.role IS NOT DISTINCT FROM OLD.role AND NEW.hall_id IS NOT DISTINCT FROM OLD.hall_id', 'IF NEW.role IS NOT DISTINCT FROM OLD.role AND NEW.roles IS NOT DISTINCT FROM OLD.roles AND NEW.hall_id IS NOT DISTINCT FROM OLD.hall_id');
    next_def := replace(next_def, 's.role=''ADMIN''', '''ADMIN'' = ANY(s.roles)');
    EXECUTE next_def;
  END IF;

  SELECT pg_catalog.pg_get_functiondef('naijue_erp.maintenance_check_staff_accounts(naijue_erp.audit_change,jsonb,jsonb,boolean)'::regprocedure) INTO fn_def;
  IF fn_def IS NOT NULL AND position('new_staff->''roles''' IN fn_def) = 0 THEN
    next_def := replace(fn_def, 'new_staff->''role'' IS DISTINCT FROM old_staff->''role''', '(new_staff->''role'' IS DISTINCT FROM old_staff->''role'' OR new_staff->''roles'' IS DISTINCT FROM old_staff->''roles'')');
    next_def := replace(next_def, '(new_staff->>''role''=''SALESPERSON'' AND new_staff->>''hall_id'' IS NULL)', '((new_staff->>''role''=''SALESPERSON'' OR coalesce(new_staff->''roles'',''[]''::jsonb) ? ''SALESPERSON'') AND new_staff->>''hall_id'' IS NULL)');
    EXECUTE next_def;
  END IF;

  SELECT pg_catalog.pg_get_functiondef('naijue_erp.validate_maintenance_root_commit()'::regprocedure) INTO fn_def;
  IF fn_def IS NOT NULL AND (position('s.role<>''SALESPERSON''' IN fn_def) > 0 OR position('NOT (after_root ? ''roles'')' IN fn_def) = 0) THEN
    next_def := replace(fn_def, '(s.role<>''SALESPERSON'' OR s.hall_id IS NOT NULL)', '(NOT (''SALESPERSON'' = ANY(s.roles)) OR s.hall_id IS NOT NULL)');
    IF position('NOT (after_root ? ''roles'')' IN next_def) = 0 THEN
      next_def := replace(next_def, 'after_root:=after_root-ARRAY[''accounts'',''account_credentials'']; before_root:=before_root-''accounts'';', 'after_root:=after_root-ARRAY[''accounts'',''account_credentials'']; before_root:=before_root-''accounts''; IF NOT (after_root ? ''roles'') AND NOT (coalesce(before_root,''{}''::jsonb) ? ''roles'') THEN new_root:=new_root-''roles''; IF old_root IS NOT NULL THEN old_root:=old_root-''roles''; END IF; END IF;');
    END IF;
    EXECUTE next_def;
  END IF;

  SELECT pg_catalog.pg_get_functiondef('naijue_erp.assert_unified_current_actor(uuid,timestamp with time zone,text,uuid,text)'::regprocedure) INTO fn_def;
  IF fn_def IS NOT NULL AND position('s.roles' IN fn_def) = 0 THEN
    next_def := replace(fn_def, 'SELECT a.id,s.id AS staff_id,s.role,s.hall_id INTO STRICT actor', 'SELECT a.id,s.id AS staff_id,s.role,s.roles,s.hall_id INTO STRICT actor');
    next_def := replace(next_def, 'actor.role NOT IN (''ADMIN'',''WAREHOUSE'',''SALESPERSON'')', 'NOT (''ADMIN''=ANY(actor.roles) OR ''WAREHOUSE''=ANY(actor.roles) OR ''SALESPERSON''=ANY(actor.roles))');
    next_def := replace(next_def, '(actor.role=''SALESPERSON'' AND', '(NOT (''ADMIN''=ANY(actor.roles) OR ''WAREHOUSE''=ANY(actor.roles)) AND ''SALESPERSON''=ANY(actor.roles) AND');
    next_def := replace(next_def, 'actor.role NOT IN (''ADMIN'',''WAREHOUSE'')', 'NOT (''ADMIN''=ANY(actor.roles) OR ''WAREHOUSE''=ANY(actor.roles))');
    next_def := replace(next_def, 'actor.role<>''ADMIN''', 'NOT (''ADMIN''=ANY(actor.roles))');
    EXECUTE next_def;
  END IF;

  SELECT pg_catalog.pg_get_functiondef('naijue_erp.assign_runtime_document_number()'::regprocedure) INTO fn_def;
  IF fn_def IS NOT NULL AND position('s.roles' IN fn_def) = 0 THEN
    next_def := regexp_replace(fn_def, 'SELECT\s+a\.login_enabled,\s*s\.role,\s*s\.employment_status,\s*s\.hall_id\s+INTO\s+STRICT\s+identity_row', 'SELECT a.login_enabled, s.role, s.roles, s.employment_status, s.hall_id INTO STRICT identity_row');
    next_def := regexp_replace(next_def, 'identity_row\.role\s+NOT\s+IN\s*\(''ADMIN'',\s*''WAREHOUSE'',\s*''SALESPERSON''\)', 'NOT (''ADMIN''=ANY(identity_row.roles) OR ''WAREHOUSE''=ANY(identity_row.roles) OR ''SALESPERSON''=ANY(identity_row.roles))');
    next_def := regexp_replace(next_def, '\(identity_row\.role\s*=\s*''SALESPERSON''\s+AND', '(NOT (''ADMIN''=ANY(identity_row.roles) OR ''WAREHOUSE''=ANY(identity_row.roles)) AND ''SALESPERSON''=ANY(identity_row.roles) AND');
    EXECUTE next_def;
  END IF;

  SELECT pg_catalog.pg_get_functiondef('naijue_erp.validate_document_specification_commit()'::regprocedure) INTO fn_def;
  IF fn_def IS NOT NULL AND position('s.roles' IN fn_def) = 0 THEN
    next_def := replace(fn_def, 'SELECT a.login_enabled,s.role,s.employment_status,s.hall_id INTO current_actor', 'SELECT a.login_enabled,s.role,s.roles,s.employment_status,s.hall_id INTO current_actor');
    next_def := replace(next_def, 'IF r.request_key NOT LIKE ''doc-spec:%'' AND current_actor.role IS DISTINCT FROM ''SALESPERSON'' THEN RETURN NULL; END IF;', 'IF r.request_key NOT LIKE ''doc-spec:%'' AND (''ADMIN''=ANY(current_actor.roles) OR ''WAREHOUSE''=ANY(current_actor.roles) OR NOT (''SALESPERSON''=ANY(current_actor.roles))) THEN RETURN NULL; END IF;');
    next_def := replace(next_def, 'OR current_actor.role NOT IN (''ADMIN'',''WAREHOUSE'',''SALESPERSON'') THEN', 'OR NOT (''ADMIN''=ANY(current_actor.roles) OR ''WAREHOUSE''=ANY(current_actor.roles) OR ''SALESPERSON''=ANY(current_actor.roles)) THEN');
    next_def := replace(next_def, 'ELSIF current_actor.role=''SALESPERSON'' THEN', 'ELSIF ''SALESPERSON''=ANY(current_actor.roles) THEN');
    next_def := replace(next_def, 'IF NOT FOUND OR (current_actor.role=''SALESPERSON'' AND parent_hall IS NULL) THEN', 'IF NOT FOUND OR (NOT (''ADMIN''=ANY(current_actor.roles) OR ''WAREHOUSE''=ANY(current_actor.roles)) AND ''SALESPERSON''=ANY(current_actor.roles) AND parent_hall IS NULL) THEN');
    next_def := replace(next_def, 'AND (current_actor.role IN (''ADMIN'',''WAREHOUSE'') OR f.hall_id=current_actor.hall_id OR t.hall_id=current_actor.hall_id', 'AND ((''ADMIN''=ANY(current_actor.roles) OR ''WAREHOUSE''=ANY(current_actor.roles)) OR f.hall_id=current_actor.hall_id OR t.hall_id=current_actor.hall_id');
    next_def := replace(next_def, 'AND current_actor.role IN (''ADMIN'',''WAREHOUSE'');', 'AND (''ADMIN''=ANY(current_actor.roles) OR ''WAREHOUSE''=ANY(current_actor.roles));');
    EXECUTE next_def;
  END IF;

  SELECT pg_catalog.pg_get_functiondef('naijue_erp.guard_native_creation_identity()'::regprocedure) INTO fn_def;
  IF fn_def IS NOT NULL AND position('s.roles' IN fn_def) = 0 THEN
    next_def := replace(fn_def, 's.role IN (''ADMIN'',''WAREHOUSE'')', '(''ADMIN''=ANY(s.roles) OR ''WAREHOUSE''=ANY(s.roles))');
    next_def := replace(next_def, 's.role=''SALESPERSON''', '''SALESPERSON''=ANY(s.roles)');
    EXECUTE next_def;
  END IF;

  SELECT pg_catalog.pg_get_functiondef('naijue_erp.standard_import_row_intent(text,jsonb)'::regprocedure) INTO fn_def;
  IF fn_def IS NOT NULL AND position('RETURN expected=native_row;' IN fn_def) > 0 AND position('canonical_staff_roles' IN split_part(fn_def, 'RETURN expected=native_row;', 1)) = 0 THEN
    next_def := replace(fn_def, 'RETURN expected=native_row;', 'IF kind=''STAFF'' AND expected->''roles''=''null''::jsonb AND expected->>''role'' IS NOT NULL THEN expected:=expected || jsonb_build_object(''roles'',to_jsonb(naijue_erp.canonical_staff_roles(ARRAY[expected->>''role'']))); END IF; RETURN expected=native_row;');
    next_def := replace(next_def, 'IF expected=native_row THEN', 'IF kind=''STAFF'' AND expected->''roles''=''null''::jsonb AND expected->>''role'' IS NOT NULL THEN expected:=expected || jsonb_build_object(''roles'',to_jsonb(naijue_erp.canonical_staff_roles(ARRAY[expected->>''role'']))); END IF; IF expected=native_row THEN');
    EXECUTE next_def;
  END IF;
END $$;

DO $$
DECLARE proc_oid oid; fn_def text; next_def text;
BEGIN
  FOR proc_oid IN
    SELECT p.oid FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'naijue_erp' AND p.proname IN ('standard_whole_package_command_v2', 'standard_import_master_chunk', 'standard_import_command')
  LOOP
    SELECT pg_catalog.pg_get_functiondef(proc_oid) INTO fn_def;
    IF fn_def IS NOT NULL AND position('attname=''roles''' IN fn_def) = 0 THEN
      next_def := replace(fn_def, 'AND attgenerated=''''', 'AND attgenerated='''' AND NOT(kind=''STAFF'' AND attname=''roles'' AND NOT(fields ? ''roles''))');
      next_def := replace(next_def, 'IF actual IS NOT NULL THEN', 'IF kind=''STAFF'' AND expected->''roles''=''null''::jsonb AND expected->>''role'' IS NOT NULL THEN expected:=expected || jsonb_build_object(''roles'',to_jsonb(naijue_erp.canonical_staff_roles(ARRAY[expected->>''role'']))); END IF; IF actual IS NOT NULL THEN');
      EXECUTE next_def;
    END IF;
  END LOOP;

  FOR proc_oid IN
    SELECT p.oid FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'naijue_erp' AND p.proname IN ('standard_whole_package_verify_v2', 'standard_import_verify')
  LOOP
    SELECT pg_catalog.pg_get_functiondef(proc_oid) INTO fn_def;
    IF fn_def IS NOT NULL AND position('canonical_staff_roles' IN fn_def) = 0 THEN
      next_def := replace(fn_def, 'IF row_value IS DISTINCT FROM prior_value THEN', 'IF source_row.target_type=''STAFF'' AND prior_value->''roles''=''null''::jsonb AND prior_value->>''role'' IS NOT NULL THEN prior_value:=prior_value || jsonb_build_object(''roles'',to_jsonb(naijue_erp.canonical_staff_roles(ARRAY[prior_value->>''role'']))); END IF; IF row_value IS DISTINCT FROM prior_value THEN');
      EXECUTE next_def;
    END IF;
  END LOOP;

  FOR proc_oid IN
    SELECT p.oid FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'naijue_erp' AND p.proname = 'assert_standard_import_operation'
  LOOP
    SELECT pg_catalog.pg_get_functiondef(proc_oid) INTO fn_def;
    IF fn_def IS NOT NULL AND position('canonical_staff_roles' IN fn_def) = 0 THEN
      next_def := replace(fn_def, 'IF actual IS DISTINCT FROM expected THEN', 'IF kind=''STAFF'' AND expected->''roles''=''null''::jsonb AND expected->>''role'' IS NOT NULL THEN expected:=expected || jsonb_build_object(''roles'',to_jsonb(naijue_erp.canonical_staff_roles(ARRAY[expected->>''role'']))); END IF; IF actual IS DISTINCT FROM expected THEN');
      EXECUTE next_def;
    END IF;
  END LOOP;

  FOR proc_oid IN
    SELECT p.oid FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'naijue_erp' AND p.proname = 'standard_admin_provision_proof_v1'
  LOOP
    SELECT pg_catalog.pg_get_functiondef(proc_oid) INTO fn_def;
    IF fn_def IS NOT NULL AND position('s-''roles''' IN fn_def) = 0 THEN
      next_def := replace(fn_def, 'a.after_values-ARRAY[''accounts'',''account_credentials''] IS DISTINCT FROM s', 'a.after_values-ARRAY[''accounts'',''account_credentials'',''roles''] IS DISTINCT FROM (s-''roles'')');
      EXECUTE next_def;
    END IF;
  END LOOP;
END $$;

COMMIT;
