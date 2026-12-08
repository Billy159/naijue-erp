-- Idempotent migration: Customer price tier (客户价格等级), sales credit limit (销售信用额度),
-- customer balance lookup index, party commit trigger extension, and runtime sales credit/prepay settlement allowance.

BEGIN ISOLATION LEVEL READ COMMITTED;

ALTER TABLE naijue_erp.customer
  ADD COLUMN IF NOT EXISTS price_tier text NOT NULL DEFAULT 'retail_price'::text;

ALTER TABLE naijue_erp.customer
  ADD COLUMN IF NOT EXISTS credit_limit numeric(18,2) DEFAULT NULL;

ALTER TABLE naijue_erp.customer DROP CONSTRAINT IF EXISTS customer_price_tier_check;
ALTER TABLE naijue_erp.customer ADD CONSTRAINT customer_price_tier_check CHECK (
  price_tier = ANY (ARRAY[
    'retail_price'::text,
    'wholesale5_price'::text,
    'wholesale6_price'::text,
    'wholesale7_price'::text,
    'wholesale8_price'::text,
    'wholesale9_price'::text,
    'wholesale10_price'::text
  ])
);

ALTER TABLE naijue_erp.customer DROP CONSTRAINT IF EXISTS customer_credit_limit_check;
ALTER TABLE naijue_erp.customer ADD CONSTRAINT customer_credit_limit_check CHECK (
  credit_limit IS NULL OR credit_limit >= 0::numeric
);

GRANT INSERT(price_tier, credit_limit), UPDATE(price_tier, credit_limit)
  ON TABLE naijue_erp.customer TO erp_unified27_runtime_2393dbc6db9581c2;

CREATE INDEX IF NOT EXISTS sales_header_customer_approved_runtime_idx
  ON naijue_erp.sales_header (customer_id)
  WHERE status = 'APPROVED'::text AND stock_basis = 'RUNTIME_LEDGER'::text;

-- Update validate_party_native_commit() to include customer price_tier and credit_limit in sparse audit evidence
-- while preserving 100% backward compatibility for SUPPLIER and unchanged default customer fields.
CREATE OR REPLACE FUNCTION naijue_erp.validate_party_native_commit() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'naijue_erp', 'pg_temp'
    AS $$
DECLARE a naijue_erp.audit_change%ROWTYPE; r naijue_erp.operation_receipt%ROWTYPE;
  kind text; next_values jsonb; prior_values jsonb; expected_after jsonb; expected_before jsonb; final_version integer;
  new_price_tier text; old_price_tier text; new_credit text; old_credit text;
BEGIN
  IF TG_OP = 'INSERT' AND naijue_erp.is_native_party_import_insert(
    CASE TG_TABLE_NAME WHEN 'customer' THEN 'CUSTOMER' WHEN 'supplier' THEN 'SUPPLIER' END, to_jsonb(NEW)) THEN
    RETURN NULL;
  END IF;
  kind := CASE TG_TABLE_NAME WHEN 'customer' THEN 'CUSTOMER' WHEN 'supplier' THEN 'SUPPLIER' ELSE NULL END;
  IF kind IS NULL THEN RAISE EXCEPTION 'unknown native party kind' USING ERRCODE = '23514'; END IF;
  SELECT * INTO STRICT a FROM naijue_erp.audit_change WHERE object_type = kind AND object_id = NEW.id AND new_version = NEW.version;
  SELECT * INTO STRICT r FROM naijue_erp.operation_receipt WHERE id = a.operation_id;
  IF r.target_type <> kind OR r.target_id <> NEW.id OR r.actor_account_id <> a.actor_account_id OR r.action <> a.action
    OR NEW.updated_at IS DISTINCT FROM r.completed_at OR a.occurred_at IS DISTINCT FROM r.completed_at THEN
    RAISE EXCEPTION 'native party requires coherent actor operation action and action time' USING ERRCODE = '23514';
  END IF;
  next_values := naijue_erp.party_key_values(NEW.code, NEW.name, NEW.enabled, NEW.version);
  IF kind = 'CUSTOMER' THEN
    new_price_tier := to_jsonb(NEW)->>'price_tier';
    new_credit := CASE WHEN to_jsonb(NEW)->'credit_limit' IS NULL OR to_jsonb(NEW)->'credit_limit' = 'null'::jsonb THEN NULL ELSE (to_jsonb(NEW)->>'credit_limit')::numeric(18,2)::text END;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF a.action <> 'CREATE' OR a.old_version IS NOT NULL OR a.before_values IS NOT NULL OR NEW.created_at IS DISTINCT FROM r.completed_at THEN
      RAISE EXCEPTION 'new party requires actual creation evidence' USING ERRCODE = '23514';
    END IF;
    IF kind = 'CUSTOMER' THEN
      IF new_price_tier IS DISTINCT FROM 'retail_price' THEN
        next_values := next_values || jsonb_build_object('priceTier', new_price_tier);
      END IF;
      IF new_credit IS NOT NULL THEN
        next_values := next_values || jsonb_build_object('creditLimit', new_credit);
      END IF;
    END IF;
    expected_after := next_values;
  ELSE
    prior_values := naijue_erp.party_key_values(OLD.code, OLD.name, OLD.enabled, OLD.version);
    IF kind = 'CUSTOMER' THEN
      old_price_tier := to_jsonb(OLD)->>'price_tier';
      old_credit := CASE WHEN to_jsonb(OLD)->'credit_limit' IS NULL OR to_jsonb(OLD)->'credit_limit' = 'null'::jsonb THEN NULL ELSE (to_jsonb(OLD)->>'credit_limit')::numeric(18,2)::text END;
      IF old_price_tier IS DISTINCT FROM new_price_tier THEN
        prior_values := prior_values || jsonb_build_object('priceTier', old_price_tier);
        next_values := next_values || jsonb_build_object('priceTier', new_price_tier);
      END IF;
      IF old_credit IS DISTINCT FROM new_credit THEN
        prior_values := prior_values || jsonb_build_object('creditLimit', old_credit);
        next_values := next_values || jsonb_build_object('creditLimit', new_credit);
      END IF;
    END IF;
    IF a.old_version IS DISTINCT FROM OLD.version OR a.action NOT IN ('EDIT', 'DISABLE', 'RESTORE')
      OR (a.action = 'EDIT' AND NEW.name IS NOT DISTINCT FROM OLD.name AND NEW.enabled IS NOT DISTINCT FROM OLD.enabled
          AND (kind <> 'CUSTOMER' OR (old_price_tier IS NOT DISTINCT FROM new_price_tier AND old_credit IS NOT DISTINCT FROM new_credit)))
      OR (a.action = 'DISABLE' AND (NOT OLD.enabled OR NEW.enabled OR NEW.name IS DISTINCT FROM OLD.name))
      OR (a.action = 'RESTORE' AND (OLD.enabled OR NOT NEW.enabled OR NEW.name IS DISTINCT FROM OLD.name)) THEN
      RAISE EXCEPTION 'party command does not describe native transition' USING ERRCODE = '23514';
    END IF;
    SELECT jsonb_object_agg(key, value) INTO expected_before FROM jsonb_each(prior_values) WHERE value IS DISTINCT FROM next_values->key;
    SELECT jsonb_object_agg(key, value) INTO expected_after FROM jsonb_each(next_values) WHERE value IS DISTINCT FROM prior_values->key;
    IF a.before_values IS DISTINCT FROM expected_before THEN RAISE EXCEPTION 'party sparse before evidence differs from replaced native values' USING ERRCODE = '23514'; END IF;
  END IF;
  IF a.after_values IS DISTINCT FROM expected_after THEN RAISE EXCEPTION 'party sparse after evidence differs from actual changed native values' USING ERRCODE = '23514'; END IF;
  IF kind = 'CUSTOMER' THEN SELECT version INTO STRICT final_version FROM naijue_erp.customer WHERE id = NEW.id;
  ELSE SELECT version INTO STRICT final_version FROM naijue_erp.supplier WHERE id = NEW.id; END IF;
  IF final_version IS DISTINCT FROM NEW.version THEN RAISE EXCEPTION 'one final party version per transaction is required' USING ERRCODE = '23514'; END IF;
  RETURN NULL;
END;
$$;
ALTER FUNCTION naijue_erp.validate_party_native_commit() OWNER TO erp35_owner_20261110_r3;

-- Update validate_sales_settlement() so RUNTIME_LEDGER sales allow 0/partial/overpayment (credit & prepay),
-- while preserving all CUTOFF_HISTORY restoration and audit invariants untouched.
DO $$
DECLARE
  fn_def text := pg_get_functiondef('naijue_erp.validate_sales_settlement()'::regprocedure);
  old_check text := E'IF h.status=''APPROVED'' AND preserve_missing_original IS NOT TRUE AND total IS DISTINCT FROM h.net_due THEN';
  new_check text := E'IF h.status=''APPROVED'' AND h.stock_basis=''CUTOFF_HISTORY'' AND preserve_missing_original IS NOT TRUE AND total IS DISTINCT FROM h.net_due THEN';
BEGIN
  IF position(old_check in fn_def) > 0 THEN
    EXECUTE replace(fn_def, old_check, new_check);
    ALTER FUNCTION naijue_erp.validate_sales_settlement() OWNER TO erp35_owner_20261110_r3;
  END IF;
END $$;

-- Preserve legacy STANDARD_IMPORT_SQL_V1 customer import payloads that omit price_tier / credit_limit
-- both in standard_import_* command functions (before STANDARD_EXACT_TYPED_FIELDS_REQUIRED and INSERT)
-- and in is_native_party_import_insert().
DO $$
DECLARE
  proc_rec record;
  fn_def text;
  old_exec text := E'EXECUTE format(''SELECT to_jsonb(jsonb_populate_record(NULL::naijue_erp.%I,$1))'',table_name) INTO expected USING fields;';
  new_exec text := E'IF kind=''CUSTOMER'' THEN IF NOT (fields ? ''price_tier'') THEN fields:=fields || jsonb_build_object(''price_tier'',''retail_price''); END IF; IF NOT (fields ? ''credit_limit'') THEN fields:=fields || jsonb_build_object(''credit_limit'',NULL); END IF; END IF;\n   EXECUTE format(''SELECT to_jsonb(jsonb_populate_record(NULL::naijue_erp.%I,$1))'',table_name) INTO expected USING fields;';
  old_line text := E'IF kind=''CUSTOMER'' THEN expected:=to_jsonb(jsonb_populate_record(NULL::naijue_erp.customer,item->''fields''));';
  new_line text := E'IF kind=''CUSTOMER'' THEN expected:=to_jsonb(jsonb_populate_record(NULL::naijue_erp.customer,CASE WHEN (item->''fields'') ? ''price_tier'' THEN item->''fields'' ELSE (item->''fields'') || jsonb_build_object(''price_tier'',''retail_price'') END));';
BEGIN
  FOR proc_rec IN
    SELECT p.oid::regprocedure AS proc_sig
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'naijue_erp'
      AND p.prokind = 'f'
      AND pg_get_functiondef(p.oid) LIKE '%STANDARD_EXACT_TYPED_FIELDS_REQUIRED%'
  LOOP
    fn_def := pg_get_functiondef(proc_rec.proc_sig);
    IF position(old_exec in fn_def) > 0 AND position('IF NOT (fields ? ''price_tier'')' in fn_def) = 0 THEN
      EXECUTE replace(fn_def, old_exec, new_exec);
      EXECUTE format('ALTER FUNCTION %s OWNER TO erp35_owner_20261110_r3', proc_rec.proc_sig);
    END IF;
  END LOOP;

  fn_def := pg_get_functiondef('naijue_erp.is_native_party_import_insert(text,jsonb)'::regprocedure);
  IF position(old_line in fn_def) > 0 THEN
    EXECUTE replace(fn_def, old_line, new_line);
    ALTER FUNCTION naijue_erp.is_native_party_import_insert(text, jsonb) OWNER TO erp35_owner_20261110_r3;
  END IF;

  fn_def := pg_get_functiondef('naijue_erp.standard_import_row_intent(text,jsonb)'::regprocedure);
  IF position(E'INTO expected USING proof->''fields'';' in fn_def) > 0 OR position(E'INTO expected USING item->''fields'';' in fn_def) > 0 THEN
    fn_def := replace(fn_def,
      E'INTO expected USING proof->''fields'';',
      E'INTO expected USING CASE WHEN kind=''CUSTOMER'' AND NOT ((proof->''fields'') ? ''price_tier'') THEN (proof->''fields'') || jsonb_build_object(''price_tier'',''retail_price'') ELSE proof->''fields'' END;');
    fn_def := replace(fn_def,
      E'INTO expected USING item->''fields'';',
      E'INTO expected USING CASE WHEN kind=''CUSTOMER'' AND NOT ((item->''fields'') ? ''price_tier'') THEN (item->''fields'') || jsonb_build_object(''price_tier'',''retail_price'') ELSE item->''fields'' END;');
    EXECUTE fn_def;
    ALTER FUNCTION naijue_erp.standard_import_row_intent(text, jsonb) OWNER TO erp35_owner_20261110_r3;
  END IF;

  FOR proc_rec IN
    SELECT p.oid::regprocedure AS proc_sig
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'naijue_erp'
      AND p.prokind = 'f'
      AND (pg_get_functiondef(p.oid) LIKE '%STANDARD_TYPED_NATIVE_ROW_DIFFERS%'
           OR pg_get_functiondef(p.oid) LIKE '%INTO prior_value USING proof->''fields'';%')
  LOOP
    fn_def := pg_get_functiondef(proc_rec.proc_sig);
    IF position(E'INTO expected USING item->''fields'';' in fn_def) > 0 THEN
      fn_def := replace(fn_def,
        E'INTO expected USING item->''fields'';',
        E'INTO expected USING CASE WHEN kind=''CUSTOMER'' AND NOT ((item->''fields'') ? ''price_tier'') THEN (item->''fields'') || jsonb_build_object(''price_tier'',''retail_price'') ELSE item->''fields'' END;');
      EXECUTE fn_def;
      EXECUTE format('ALTER FUNCTION %s OWNER TO erp35_owner_20261110_r3', proc_rec.proc_sig);
    ELSIF position(E'INTO prior_value USING proof->''fields'';' in fn_def) > 0 THEN
      fn_def := replace(fn_def,
        E'INTO prior_value USING proof->''fields'';',
        E'INTO prior_value USING CASE WHEN source_row.target_type=''CUSTOMER'' AND NOT ((proof->''fields'') ? ''price_tier'') THEN (proof->''fields'') || jsonb_build_object(''price_tier'',''retail_price'') ELSE proof->''fields'' END;');
      EXECUTE fn_def;
      EXECUTE format('ALTER FUNCTION %s OWNER TO erp35_owner_20261110_r3', proc_rec.proc_sig);
    END IF;
  END LOOP;
END $$;

-- Serialize RUNTIME_LEDGER status transitions into/out of APPROVED per customer AFTER inventory locks
-- (identical lock order across APPROVE and UNAPPROVE -> deadlock-free) and authoritatively enforce
-- customer.credit_limit under the advisory lock so concurrent APPROVE/UNAPPROVE cannot breach credit_limit.
CREATE OR REPLACE FUNCTION naijue_erp.lock_customer_credit_on_status_change() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'naijue_erp', 'pg_temp'
    AS $$
DECLARE
  v_credit_limit numeric(18,2);
  v_existing_balance numeric;
  v_this_settled numeric;
  v_this_unpaid numeric;
  v_projected_debt numeric;
BEGIN
  IF NEW.stock_basis = 'RUNTIME_LEDGER'
    AND (OLD.status = 'APPROVED' OR NEW.status = 'APPROVED')
    AND OLD.status IS DISTINCT FROM NEW.status THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('naijue:customer-credit:' || NEW.customer_id::text, 0));
    SELECT c.credit_limit INTO v_credit_limit FROM naijue_erp.customer c WHERE c.id = NEW.customer_id;
    IF v_credit_limit IS NOT NULL THEN
      SELECT COALESCE(SUM(CASE ss.direction WHEN 'RECEIVE' THEN ss.amount ELSE -ss.amount END), 0)
        INTO v_this_settled
        FROM naijue_erp.sales_settlement ss
        WHERE ss.sales_id = NEW.id;
      v_this_unpaid := NEW.net_due - v_this_settled;
      IF (NEW.status = 'APPROVED' AND v_this_unpaid > 0)
        OR (OLD.status = 'APPROVED' AND NEW.status <> 'APPROVED' AND v_this_unpaid < 0) THEN
        SELECT COALESCE(SUM(sh.net_due - COALESCE((
          SELECT SUM(CASE ss.direction WHEN 'RECEIVE' THEN ss.amount ELSE -ss.amount END)
          FROM naijue_erp.sales_settlement ss WHERE ss.sales_id = sh.id
        ), 0)), 0)
          INTO v_existing_balance
          FROM naijue_erp.sales_header sh
          WHERE sh.customer_id = NEW.customer_id
            AND sh.id <> NEW.id
            AND sh.status = 'APPROVED'
            AND sh.stock_basis = 'RUNTIME_LEDGER';
        v_projected_debt := CASE WHEN NEW.status = 'APPROVED' THEN v_existing_balance + v_this_unpaid ELSE v_existing_balance END;
        IF v_projected_debt > v_credit_limit THEN
          RAISE EXCEPTION 'SALES_CREDIT_LIMIT_EXCEEDED'
            USING ERRCODE = '23514',
                  DETAIL = 'existing=' || trunc((v_existing_balance * 100)::numeric)::text
                    || ',unpaid=' || trunc(((CASE WHEN NEW.status = 'APPROVED' THEN v_this_unpaid ELSE 0 END) * 100)::numeric)::text
                    || ',limit=' || trunc((v_credit_limit * 100)::numeric)::text;
        END IF;
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
ALTER FUNCTION naijue_erp.lock_customer_credit_on_status_change() OWNER TO erp35_owner_20261110_r3;
DROP TRIGGER IF EXISTS lock_customer_credit_on_status_change ON naijue_erp.sales_header;
CREATE TRIGGER lock_customer_credit_on_status_change
  BEFORE UPDATE OF status ON naijue_erp.sales_header
  FOR EACH ROW
  EXECUTE FUNCTION naijue_erp.lock_customer_credit_on_status_change();

COMMIT;
