-- Idempotent security and boundary fixes:
-- 1. Tighten SALESPERSON ownership and hall scope in assert_unified_current_actor (SALES & TRANSFER).
-- 2. Allow clearing responsible_staff_id back to NULL on DRAFT -> DRAFT SAVE.
-- 3. Replace global unique constraints on color.code, fit.code, and product.product_code
--    with partial unique indexes WHERE deleted_at IS NULL so soft-deleted codes can be reused.

CREATE OR REPLACE FUNCTION naijue_erp.assert_unified_current_actor(account uuid, at_time timestamp with time zone, kind text, target uuid, command text) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'naijue_erp', 'pg_temp'
    AS $$
DECLARE actor record; h jsonb; target_hall uuid; target_from_hall uuid; target_to_hall uuid;
BEGIN
 SELECT a.id,s.id AS staff_id,s.role,s.hall_id INTO STRICT actor FROM naijue_erp.user_account a JOIN naijue_erp.staff s ON s.id=a.staff_id
  LEFT JOIN naijue_erp.hall hall ON hall.id=s.hall_id
  WHERE a.id=account AND a.login_enabled AND s.employment_status='在职' AND (s.hall_id IS NULL OR hall.enabled) FOR SHARE OF a,s;
 IF at_time IS NULL OR (command='MIGRATE_DOCUMENT' AND at_time IS DISTINCT FROM transaction_timestamp()) THEN
  RAISE EXCEPTION 'current command must carry actual transaction actor/time' USING ERRCODE='23514'; END IF;
 IF kind='SALES' THEN
  SELECT to_jsonb(x) INTO STRICT h FROM naijue_erp.sales_header x WHERE id=target;
  target_hall:=(h->>'hall_id')::uuid;
  IF actor.role NOT IN ('ADMIN','WAREHOUSE','SALESPERSON') OR (actor.role='SALESPERSON' AND (actor.hall_id IS NULL OR actor.hall_id IS DISTINCT FROM target_hall OR command='UNAPPROVE'
      OR h->>'created_by_account_id' IS DISTINCT FROM account::text)) THEN
   RAISE EXCEPTION 'ordinary sales actor role/hall/unapprove scope denied' USING ERRCODE='42501'; END IF;
 ELSIF kind='TRANSFER' THEN
  SELECT to_jsonb(x),f.hall_id,t.hall_id INTO STRICT h,target_from_hall,target_to_hall
    FROM naijue_erp.transfer_header x JOIN naijue_erp.warehouse f ON f.id=x.from_warehouse_id JOIN naijue_erp.warehouse t ON t.id=x.to_warehouse_id WHERE x.id=target;
  IF actor.role NOT IN ('ADMIN','WAREHOUSE','SALESPERSON') OR (actor.role='SALESPERSON' AND (actor.hall_id IS NULL OR command='UNAPPROVE'
      OR (actor.hall_id IS DISTINCT FROM target_from_hall AND actor.hall_id IS DISTINCT FROM target_to_hall)
      OR h->>'created_role' IS DISTINCT FROM 'SALESPERSON'
      OR h->>'created_hall_id' IS DISTINCT FROM actor.hall_id::text
      OR h->>'created_by_account_id' IS DISTINCT FROM account::text)) THEN
   RAISE EXCEPTION 'ordinary transfer actor scope denied' USING ERRCODE='42501'; END IF;
 ELSE RAISE EXCEPTION 'ordinary document kind required' USING ERRCODE='23514'; END IF;
 IF command='MIGRATE_DOCUMENT' AND actor.role<>'ADMIN' THEN RAISE EXCEPTION 'document conversion requires current administrator' USING ERRCODE='42501'; END IF;
END $$;
ALTER FUNCTION naijue_erp.assert_unified_current_actor(account uuid, at_time timestamp with time zone, kind text, target uuid, command text) OWNER TO erp35_owner_20261110_r3;
REVOKE ALL ON FUNCTION naijue_erp.assert_unified_current_actor(account uuid, at_time timestamp with time zone, kind text, target uuid, command text) FROM PUBLIC;
GRANT ALL ON FUNCTION naijue_erp.assert_unified_current_actor(account uuid, at_time timestamp with time zone, kind text, target uuid, command text) TO erp_unified27_runtime_2393dbc6db9581c2;

CREATE OR REPLACE FUNCTION naijue_erp.guard_unified_document() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'naijue_erp', 'pg_temp'
    AS $$
DECLARE n jsonb:=to_jsonb(NEW); o jsonb:=to_jsonb(OLD); immutable text[];
BEGIN
 IF EXISTS(SELECT 1 FROM naijue_erp.import_batch WHERE mapping_version='STANDARD_INITIAL_EXPLICIT_KEYS_V1') AND NOT naijue_erp.standard_business_ready()
   AND NOT(TG_OP='INSERT' AND naijue_erp.standard_import_row_intent(upper(TG_TABLE_NAME),to_jsonb(NEW))) THEN
  RAISE EXCEPTION 'STANDARD_DOCUMENT_PUBLICATION_REQUIRED_FOR_ALL_COMMANDS' USING ERRCODE='23514'; END IF;
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'ordinary document identity and audit linkage are retained' USING ERRCODE='23514'; END IF;
 IF TG_OP='INSERT' THEN
  IF NEW.import_batch_id IS NULL THEN
   SELECT staff_id INTO STRICT NEW.created_by_staff_id FROM naijue_erp.user_account WHERE id=NEW.created_by_account_id;
   IF NEW.stock_basis<>'RUNTIME_LEDGER' OR NEW.version<>1 OR NEW.status<>'DRAFT' OR NEW.created_by_account_id IS NULL OR NEW.created_at IS NULL OR NEW.updated_at IS NULL THEN
    RAISE EXCEPTION 'new ordinary document requires actual version1 draft creator/time' USING ERRCODE='23514'; END IF;
  ELSIF NEW.stock_basis<>'CUTOFF_HISTORY' OR NOT EXISTS(SELECT 1 FROM naijue_erp.import_batch WHERE id=NEW.import_batch_id
       AND inventory_mode='DOCUMENT_CONVERSION' AND mapping_version='DOCUMENT_CONVERSION_V1' AND status IN ('STAGED','VALIDATING')) THEN
   RAISE EXCEPTION 'imported ordinary document requires its closed standard conversion batch' USING ERRCODE='23514'; END IF;
 ELSE
  IF OLD.import_batch_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM naijue_erp.import_batch WHERE id=OLD.import_batch_id AND inventory_mode='DOCUMENT_CONVERSION' AND status='IMPORTED') THEN
   RAISE EXCEPTION 'unpublished converted ordinary documents cannot accept commands' USING ERRCODE='23514'; END IF;
  IF NEW.status='APPROVED' THEN
   SELECT staff_id INTO STRICT NEW.approved_by_staff_id FROM naijue_erp.user_account WHERE id=NEW.approved_by_account_id;
  ELSE NEW.approved_by_staff_id:=NULL; END IF;
  immutable:=ARRAY['id','number','stock_basis','import_batch_id','created_by_account_id','created_by_staff_id','created_hall_id','created_at'];
  IF TG_TABLE_NAME='transfer_header' THEN immutable:=array_append(immutable,'created_role'); END IF;
  IF EXISTS(SELECT 1 FROM unnest(immutable) key WHERE n->key IS DISTINCT FROM o->key)
    OR NEW.version::bigint<>OLD.version::bigint+1 OR OLD.status='VOID'
    OR (OLD.status='APPROVED' AND NEW.status<>'DRAFT') THEN
   RAISE EXCEPTION 'ordinary document immutable origin, status or version mismatch' USING ERRCODE='23514'; END IF;
  IF NOT(OLD.status='DRAFT' AND NEW.status='DRAFT') AND (n-ARRAY['status','version','updated_at','approved_by_account_id','approved_by_staff_id','approved_at'])
       IS DISTINCT FROM (o-ARRAY['status','version','updated_at','approved_by_account_id','approved_by_staff_id','approved_at']) THEN
   RAISE EXCEPTION 'posting actions cannot edit ordinary business facts' USING ERRCODE='23514'; END IF;
  IF n->'responsible_staff_id' IS DISTINCT FROM o->'responsible_staff_id' AND (OLD.status<>'DRAFT' OR NEW.status<>'DRAFT') THEN
   RAISE EXCEPTION 'responsibility changes require actual staff on draft SAVE' USING ERRCODE='23514'; END IF;
 END IF;
 IF TG_TABLE_NAME='sales_header' THEN
  -- A label is not provenance. Only an exact protected source operation can
  -- preserve unknown or cross-hall history; other paths use current same-hall facts.
  DECLARE retained_hall boolean:=false; source_record uuid; source_proof jsonb;
   source_audit jsonb; original_header jsonb; original_receipt jsonb; original_audit jsonb;
  BEGIN
   IF NEW.stock_basis='CUTOFF_HISTORY' AND NEW.import_batch_id IS NOT NULL
    AND (TG_OP='INSERT' OR (TG_OP='UPDATE'
     AND NEW.hall_id IS NOT DISTINCT FROM OLD.hall_id
     AND NEW.warehouse_id IS NOT DISTINCT FROM OLD.warehouse_id)) THEN
    SELECT s.id INTO source_record FROM naijue_erp.import_record s
     JOIN naijue_erp.import_batch b ON b.id=s.import_batch_id
     WHERE s.import_batch_id=NEW.import_batch_id AND s.target_type='SALES_HEADER'
      AND s.source_entity_type='SALES_HEADER' AND s.target_id=NEW.id AND s.status='IMPORTED'
      AND s.reviewed_at IS NOT NULL AND s.source_system=b.source_name
      AND s.decision_reason LIKE '{%"STANDARD_IMPORT_POINTER_V1"%'
      AND b.inventory_mode='DOCUMENT_CONVERSION' AND b.mapping_version='DOCUMENT_CONVERSION_V1'
      AND ((TG_OP='INSERT' AND b.status IN ('STAGED','VALIDATING')) OR (TG_OP='UPDATE' AND b.status='IMPORTED'));
    IF source_record IS NOT NULL THEN
     source_proof:=naijue_erp.standard_import_record_proof(source_record);
     IF source_proof->'historical_hall_evidence'->>'format_version'='HISTORICAL_SALES_HALL_EVIDENCE_V2'
      AND source_proof->'historical_hall_evidence'->'target_snapshot'->'captured_at'='null'::jsonb
      AND NOT(source_proof ? 'historical_hall_target_capture') THEN RAISE EXCEPTION 'HISTORICAL_HALL_CAPTURE_REQUIRED' USING ERRCODE='23514'; END IF;
     SELECT a.after_values INTO STRICT source_audit FROM naijue_erp.audit_change a
      WHERE a.operation_id=(source_proof->>'operation_id')::uuid;
     -- Reuse the existing explicit historical source profile, never a caller flag.
     IF source_proof->'fields'->>'stock_basis'='CUTOFF_HISTORY'
      AND source_proof->'fields'->>'import_batch_id'=NEW.import_batch_id::text
      AND source_proof->'fields'->'hall_id' IS NOT DISTINCT FROM n->'hall_id'
      AND source_proof->'fields'->'warehouse_id' IS NOT DISTINCT FROM n->'warehouse_id'
      AND source_proof->'fields' ?& ARRAY['hall_id','warehouse_id']
      AND source_proof->'historical_hall_evidence'->>'format_version' IN ('HISTORICAL_SALES_HALL_EVIDENCE_V1','HISTORICAL_SALES_HALL_EVIDENCE_V2')
      AND source_proof->'historical_hall_evidence'->'selected_hall_id' IS NOT DISTINCT FROM n->'hall_id'
      AND source_proof->'historical_hall_evidence'->'warehouse_id' IS NOT DISTINCT FROM n->'warehouse_id'
      AND jsonb_typeof(source_proof->'source_refs')='array' AND jsonb_array_length(source_proof->'source_refs')>0
      AND EXISTS(SELECT 1 FROM naijue_erp.audit_change init_a JOIN naijue_erp.operation_receipt init_r ON init_r.id=init_a.operation_id
       WHERE init_r.id=(source_audit->'whole_package_v2'->>'root_operation')::uuid
        AND init_r.action='IMPORT_INITIALIZE_CURRENT_ADMIN' AND init_r.status='COMMITTED'
        AND init_a.object_type='IMPORT' AND init_a.object_id=init_r.target_id
        AND init_a.action=init_r.action AND init_a.actor_account_id=init_r.actor_account_id
        AND init_a.after_values->'request'->'payload'->>'document_batch_id'=NEW.import_batch_id::text
        AND init_a.after_values->'request'->'payload'->>'schema_declarations_sha256' IN ('f5d4e26d8cfae8cc96d42a43b01c6c49217a9927d1b0dc42af0c1b4c3ce29b66','b460db7ded610e6afe0fc8d506fedb8eda9d947819571211a25ecc5b52a39c0b')) THEN
      IF TG_OP='INSERT' THEN
       retained_hall:=naijue_erp.standard_import_row_intent('SALES_HEADER',n) IS TRUE
        AND source_proof->'current_operation'='true'::jsonb
        AND to_jsonb(jsonb_populate_record(NULL::naijue_erp.sales_header,source_proof->'fields'))=n;
      ELSE
       SELECT to_jsonb(r),to_jsonb(a) INTO STRICT original_receipt,original_audit
        FROM naijue_erp.operation_receipt r JOIN naijue_erp.audit_change a ON a.operation_id=r.id
        WHERE r.target_type='SALES' AND r.target_id=OLD.id AND r.action='MIGRATE_DOCUMENT';
       original_header:=original_audit->'after_values'->'header';
       retained_hall:=OLD.stock_basis='CUTOFF_HISTORY' AND OLD.import_batch_id=NEW.import_batch_id
        AND original_receipt->>'status'='COMMITTED'
        AND original_audit->>'object_type'='SALES' AND original_audit->>'object_id'=OLD.id::text
        AND original_audit->>'action'='MIGRATE_DOCUMENT'
        AND original_audit->'actor_account_id'=original_receipt->'actor_account_id'
        AND original_audit->'old_version'='null'::jsonb AND original_audit->'before_values'='null'::jsonb
        AND original_audit->'occurred_at'=original_receipt->'completed_at'
        AND original_audit->'after_values'->>'sourceRecordId'=source_record::text
        AND original_receipt->'result_data'->>'sourceRecordId'=source_record::text
        AND original_receipt->'result_data'->>'exposureDigest'=encode(sha256(convert_to(
         ((original_audit->'after_values')-ARRAY['baseline','sourceRecordId'])::text,'UTF8')),'hex')
        AND to_jsonb(jsonb_populate_record(NULL::naijue_erp.sales_header,source_proof->'fields'))
         =to_jsonb(jsonb_populate_record(NULL::naijue_erp.sales_header,original_header))
        AND original_header->'hall_id' IS NOT DISTINCT FROM o->'hall_id'
        AND original_header->'warehouse_id' IS NOT DISTINCT FROM o->'warehouse_id';
      END IF;
     END IF;
    END IF;
   END IF;
   IF retained_hall IS NOT TRUE THEN
    IF NEW.hall_id IS NULL OR NOT EXISTS(SELECT 1 FROM naijue_erp.hall WHERE id=NEW.hall_id AND enabled) THEN
     RAISE EXCEPTION 'SALES_CURRENT_HALL_REQUIRED' USING ERRCODE='23514'; END IF;
    IF NOT EXISTS(SELECT 1 FROM naijue_erp.warehouse WHERE id=NEW.warehouse_id AND enabled AND hall_id=NEW.hall_id) THEN
     RAISE EXCEPTION 'SALES_CURRENT_WAREHOUSE_HALL_MISMATCH' USING ERRCODE='23514'; END IF;
   END IF;
  END;
 END IF;
 RETURN NEW;
END $$;
ALTER FUNCTION naijue_erp.guard_unified_document() OWNER TO erp35_owner_20261110_r3;
REVOKE ALL ON FUNCTION naijue_erp.guard_unified_document() FROM PUBLIC;

CREATE OR REPLACE FUNCTION naijue_erp.keep_transfer_header_provenance() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'naijue_erp', 'pg_temp'
    AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'retained transfer header cannot be deleted' USING ERRCODE = '23514';
  END IF;
  IF NEW.stock_basis <> 'RUNTIME_LEDGER' THEN
    RAISE EXCEPTION 'historical transfer writes are not enabled' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.version <> 1 OR NEW.status <> 'DRAFT' THEN
      RAISE EXCEPTION 'runtime transfer must start as version one draft' USING ERRCODE = '23514';
    END IF;
  ELSE
    IF NEW.id IS DISTINCT FROM OLD.id OR OLD.stock_basis <> 'RUNTIME_LEDGER'
      OR ROW(NEW.created_by_account_id, NEW.created_hall_id, NEW.created_role, NEW.created_at, NEW.stock_basis)
        IS DISTINCT FROM ROW(OLD.created_by_account_id, OLD.created_hall_id, OLD.created_role, OLD.created_at, OLD.stock_basis) THEN
      RAISE EXCEPTION 'immutable transfer identity or creator provenance' USING ERRCODE = '23514';
    END IF;
    IF NEW.version::bigint <> OLD.version::bigint + 1 OR OLD.status = 'VOID'
      OR (OLD.status = 'APPROVED' AND NEW.status <> 'DRAFT') THEN
      RAISE EXCEPTION 'invalid transfer version or state transition' USING ERRCODE = '23514';
    END IF;
    IF NOT (OLD.status = 'DRAFT' AND NEW.status = 'DRAFT')
      AND ROW(NEW.number, NEW.business_date, NEW.from_warehouse_id, NEW.to_warehouse_id, NEW.note)
        IS DISTINCT FROM ROW(OLD.number, OLD.business_date, OLD.from_warehouse_id, OLD.to_warehouse_id, OLD.note) THEN
      RAISE EXCEPTION 'posting actions cannot edit transfer business facts' USING ERRCODE = '23514';
    END IF;
  END IF;

  IF TG_OP='INSERT' THEN
    IF NEW.responsible_staff_id IS NOT NULL AND NEW.status<>'DRAFT' THEN RAISE EXCEPTION 'Responsible staff is selected only on draft save' USING ERRCODE='23514'; END IF;
  ELSIF TG_OP='UPDATE' AND NEW.responsible_staff_id IS DISTINCT FROM OLD.responsible_staff_id THEN
    IF OLD.status<>'DRAFT' OR NEW.status<>'DRAFT' THEN RAISE EXCEPTION 'Responsible change requires draft save and actual staff' USING ERRCODE='23514'; END IF;
  END IF;
  RETURN NEW;
END;
$$;
ALTER FUNCTION naijue_erp.keep_transfer_header_provenance() OWNER TO erp35_owner_20261110_r3;

CREATE OR REPLACE FUNCTION naijue_erp.reject_unimplemented_cutoff_write() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'naijue_erp', 'pg_temp'
    AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.stock_basis = 'CUTOFF_HISTORY' THEN RAISE EXCEPTION 'historical command integration not implemented' USING ERRCODE = '23514'; END IF;
    RETURN OLD;
  END IF;
  IF NEW.stock_basis = 'CUTOFF_HISTORY' OR (TG_OP = 'UPDATE' AND OLD.stock_basis = 'CUTOFF_HISTORY') THEN
    RAISE EXCEPTION 'historical command integration not implemented' USING ERRCODE = '23514'; END IF;

  IF TG_OP='INSERT' THEN
    IF NEW.responsible_staff_id IS NOT NULL AND NEW.status<>'DRAFT' THEN RAISE EXCEPTION 'Responsible staff is selected only on draft save' USING ERRCODE='23514'; END IF;
  ELSIF TG_OP='UPDATE' AND NEW.responsible_staff_id IS DISTINCT FROM OLD.responsible_staff_id THEN
    IF OLD.status<>'DRAFT' OR NEW.status<>'DRAFT' THEN RAISE EXCEPTION 'Responsible change requires draft save and actual staff' USING ERRCODE='23514'; END IF;
  END IF;
  RETURN NEW;
END;
$$;
ALTER FUNCTION naijue_erp.reject_unimplemented_cutoff_write() OWNER TO erp35_owner_20261110_r3;

SET ROLE erp35_owner_20261110_r3;
ALTER TABLE naijue_erp.color DROP CONSTRAINT IF EXISTS color_code_key;
CREATE UNIQUE INDEX IF NOT EXISTS color_code_active_unique ON naijue_erp.color USING btree (code) WHERE (deleted_at IS NULL);
ALTER TABLE naijue_erp.fit DROP CONSTRAINT IF EXISTS fit_code_key;
CREATE UNIQUE INDEX IF NOT EXISTS fit_code_active_unique ON naijue_erp.fit USING btree (code) WHERE (deleted_at IS NULL);
ALTER TABLE naijue_erp.product DROP CONSTRAINT IF EXISTS product_product_code_key;
CREATE UNIQUE INDEX IF NOT EXISTS product_code_active_unique ON naijue_erp.product USING btree (product_code) WHERE (deleted_at IS NULL);
RESET ROLE;
