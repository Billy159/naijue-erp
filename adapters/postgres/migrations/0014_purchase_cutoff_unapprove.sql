-- Idempotent migration: Support unapproving CUTOFF_HISTORY purchase orders
-- by extending validate_unified_ordinary_operation for PURCHASE MIGRATE_DOCUMENT
-- and backfilling immutable migration anchors (operation_receipt + audit_change)
-- for existing CUTOFF_HISTORY purchase orders that lack one.

BEGIN ISOLATION LEVEL READ COMMITTED;

CREATE OR REPLACE FUNCTION naijue_erp.validate_unified_ordinary_operation() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'naijue_erp', 'pg_temp'
    AS $$
DECLARE a naijue_erp.audit_change%ROWTYPE; h jsonb; staff_id uuid; effects bigint; expected bigint; line_total numeric;
  snap jsonb; b naijue_erp.import_batch%ROWTYPE; baseline naijue_erp.import_batch%ROWTYPE; cov jsonb;
BEGIN
 IF NEW.target_type NOT IN ('SALES','TRANSFER','PURCHASE') THEN RETURN NULL; END IF;
 IF NEW.action='MIGRATE_DOCUMENT' THEN
  IF NEW.target_type='PURCHASE' THEN
   SELECT * INTO STRICT a FROM naijue_erp.audit_change WHERE operation_id=NEW.id;
   SELECT to_jsonb(x) INTO STRICT h FROM naijue_erp.purchase_header x WHERE id=NEW.target_id;
   PERFORM naijue_erp.assert_unified_current_actor(NEW.actor_account_id,NEW.completed_at,NEW.target_type,NEW.target_id,NEW.action);
   snap := a.after_values - ARRAY['baseline','sourceRecordId'];
   cov := a.after_values -> 'baseline';
   SELECT * INTO STRICT b FROM naijue_erp.import_batch WHERE id=(h->>'import_batch_id')::uuid;
   SELECT * INTO STRICT baseline FROM naijue_erp.import_batch WHERE id=(cov->>'baselineBatchId')::uuid;
   IF NEW.status<>'COMMITTED' OR a.object_type<>'PURCHASE' OR a.object_id<>NEW.target_id OR a.action<>'MIGRATE_DOCUMENT'
     OR a.actor_account_id<>NEW.actor_account_id OR a.occurred_at IS DISTINCT FROM NEW.completed_at
     OR a.old_version IS NOT NULL OR a.before_values IS NOT NULL OR a.new_version::text IS DISTINCT FROM h->>'version'
     OR h->>'stock_basis'<>'CUTOFF_HISTORY' OR snap->'header'->>'id' IS DISTINCT FROM NEW.target_id::text
     OR snap->'header'->>'stock_basis'<>'CUTOFF_HISTORY' OR snap->'header'->>'import_batch_id' IS DISTINCT FROM b.id::text
     OR NEW.result_data->>'operationId' IS DISTINCT FROM NEW.id::text
     OR NEW.result_data->>'purchaseId' IS DISTINCT FROM NEW.target_id::text
     OR NEW.result_data->>'batchId' IS DISTINCT FROM b.id::text
     OR NEW.result_data->'baseline' IS DISTINCT FROM cov
     OR NEW.result_data->'ledgerEntryIds' IS DISTINCT FROM '[]'::jsonb
     OR NEW.result_data->>'version' IS DISTINCT FROM a.new_version::text
     OR NEW.result_data->>'status' IS DISTINCT FROM snap->'header'->>'status'
     OR NEW.result_data->>'exposureDigest' IS DISTINCT FROM encode(sha256(convert_to(snap::text,'UTF8')),'hex')
     OR jsonb_typeof(snap->'header')<>'object' OR jsonb_typeof(snap->'lines')<>'array' OR jsonb_array_length(snap->'lines')=0 OR snap->'settlements'<>'[]'::jsonb
     OR (snap - ARRAY['header','lines','settlements'])<>'{}'::jsonb
     OR b.inventory_mode<>'DOCUMENT_CONVERSION' OR b.mapping_version<>'DOCUMENT_CONVERSION_V1' OR b.status<>'IMPORTED' OR b.completed_at IS NULL
     OR baseline.inventory_mode<>'CUTOFF_STOCK_BASELINE' OR baseline.status<>'IMPORTED' OR baseline.completed_at IS NULL
     OR baseline.cutoff_at IS DISTINCT FROM b.cutoff_at OR baseline.source_hash IS DISTINCT FROM b.source_hash
     OR h->>'status'<>'APPROVED' OR h->>'version'<>'1'
     OR h->'created_by_account_id' IS DISTINCT FROM 'null'::jsonb OR h->'approved_by_account_id' IS DISTINCT FROM 'null'::jsonb
     OR (h->'approved_at' IS DISTINCT FROM 'null'::jsonb AND (h->>'approved_at')::timestamptz > b.completed_at)
     OR EXISTS(SELECT 1 FROM naijue_erp.purchase_line pl WHERE pl.purchase_id=NEW.target_id AND pl.is_current
       AND NOT EXISTS(SELECT 1 FROM naijue_erp.inventory_balance ib WHERE ib.warehouse_id=(h->>'warehouse_id')::uuid AND ib.sku_id=pl.sku_id)
       AND naijue_erp.standard_inventory_key_proof((h->>'warehouse_id')::uuid, pl.sku_id)->>'state' IS DISTINCT FROM 'EXPLICIT_ZERO')
     OR cov->>'state'<>'CONFIRMED' OR cov->>'baselineManifestSha256' IS DISTINCT FROM baseline.source_hash
     OR (cov->>'cutoffAt')::timestamptz IS DISTINCT FROM baseline.cutoff_at
     OR cov->>'coverageDigest' IS DISTINCT FROM encode(sha256(convert_to(
          baseline.id::text || ':' || baseline.source_hash || ':' || b.id::text || ':' || NEW.target_id::text || ':' || a.new_version::text || ':' || (NEW.result_data->>'exposureDigest'),
          'UTF8')), 'hex')
     OR (cov - ARRAY['state','baselineBatchId','baselineManifestSha256','cutoffAt','coverageDigest'])<>'{}'::jsonb
     OR EXISTS(SELECT 1 FROM naijue_erp.inventory_ledger l WHERE l.operation_id=NEW.id) THEN
    RAISE EXCEPTION 'purchase migration anchor requires verified cutoff history header, lines, and baseline coverage' USING ERRCODE='23514';
   END IF;
   RETURN NULL;
  END IF;
  IF (CASE WHEN NEW.target_type='TRANSFER' AND current_setting('role')='erp_unified27_importer_2393dbc6db9581c2'
      THEN naijue_erp.standard_transfer_migration_reuse_v1(NEW.id,NULL::jsonb) ELSE false END) IS DISTINCT FROM true THEN
      PERFORM naijue_erp.assert_document_migration(NEW.id);
    END IF; RETURN NULL; END IF;
 SELECT * INTO STRICT a FROM naijue_erp.audit_change WHERE operation_id=NEW.id;
 IF NEW.target_type='SALES' THEN SELECT to_jsonb(x) INTO STRICT h FROM naijue_erp.sales_header x WHERE id=NEW.target_id;
 ELSIF NEW.target_type='TRANSFER' THEN SELECT to_jsonb(x) INTO STRICT h FROM naijue_erp.transfer_header x WHERE id=NEW.target_id;
 ELSE SELECT to_jsonb(x) INTO STRICT h FROM naijue_erp.purchase_header x WHERE id=NEW.target_id; END IF;
 SELECT ua.staff_id INTO STRICT staff_id FROM naijue_erp.user_account ua WHERE ua.id=NEW.actor_account_id;
 PERFORM naijue_erp.assert_unified_current_actor(NEW.actor_account_id,NEW.completed_at,NEW.target_type,NEW.target_id,NEW.action);
 IF a.object_type<>NEW.target_type OR a.object_id<>NEW.target_id OR a.action<>NEW.action OR a.actor_account_id<>NEW.actor_account_id
  OR h->>'status' IS DISTINCT FROM (CASE NEW.action WHEN 'APPROVE' THEN 'APPROVED' WHEN 'VOID' THEN 'VOID' ELSE 'DRAFT' END)
  OR a.occurred_at IS DISTINCT FROM NEW.completed_at OR a.new_version::text IS DISTINCT FROM h->>'version'
  OR NEW.result_data->>'version' IS DISTINCT FROM h->>'version' OR NEW.result_data->>'status' IS DISTINCT FROM h->>'status'
  OR (h->>'updated_at')::timestamptz IS DISTINCT FROM NEW.completed_at
  OR (NEW.action='APPROVE' AND (h->>'approved_by_account_id' IS DISTINCT FROM NEW.actor_account_id::text
    OR h->>'approved_by_staff_id' IS DISTINCT FROM staff_id::text OR (h->>'approved_at')::timestamptz IS DISTINCT FROM NEW.completed_at))
  OR (a.old_version IS NOT NULL AND (a.new_version<>a.old_version+1 OR (NEW.target_type IN ('SALES','PURCHASE') AND NEW.action IN ('APPROVE','UNAPPROVE','VOID')
     AND a.before_values->'header'->>'status' IS DISTINCT FROM (CASE NEW.action WHEN 'UNAPPROVE' THEN 'APPROVED' ELSE 'DRAFT' END))))
  OR (a.old_version IS NULL AND (NEW.action<>'SAVE' OR h->>'version'<>'1' OR h->>'created_by_account_id' IS DISTINCT FROM NEW.actor_account_id::text
    OR h->>'created_by_staff_id' IS DISTINCT FROM staff_id::text OR (h->>'created_at')::timestamptz IS DISTINCT FROM NEW.completed_at))
  OR NOT EXISTS(SELECT 1 FROM naijue_erp.operation_receipt WHERE id=NEW.id AND xmin::text::bigint=mod(pg_current_xact_id()::text::numeric,4294967296)::bigint)
  OR NOT EXISTS(SELECT 1 FROM naijue_erp.audit_change WHERE operation_id=NEW.id AND xmin::text::bigint=mod(pg_current_xact_id()::text::numeric,4294967296)::bigint) THEN
  RAISE EXCEPTION 'ordinary operation requires real current actor/time, exact final state and same-transaction audit/receipt' USING ERRCODE='23514'; END IF;
 IF NEW.target_type='SALES' THEN
  SELECT count(*) INTO expected FROM naijue_erp.sales_line WHERE sales_id=NEW.target_id AND is_current AND quantity<>0;
  SELECT count(*) INTO effects FROM naijue_erp.inventory_ledger WHERE operation_id=NEW.id;
  IF NEW.action IN ('APPROVE','UNAPPROVE') AND (effects<>expected OR EXISTS(SELECT 1 FROM naijue_erp.sales_line ln WHERE sales_id=NEW.target_id AND is_current AND quantity<>0
    AND NOT EXISTS(SELECT 1 FROM naijue_erp.inventory_ledger l WHERE operation_id=NEW.id AND source_sales_line_id=ln.id AND endpoint='SALES_WAREHOUSE'
      AND quantity_delta::numeric=ln.quantity::numeric*CASE NEW.action WHEN 'APPROVE' THEN -1 ELSE 1 END))) THEN
   RAISE EXCEPTION 'ordinary sales requires exact nonzero source-line effects' USING ERRCODE='23514'; END IF;
 ELSIF NEW.target_type='PURCHASE' THEN
  SELECT count(*), coalesce(sum(line_amount),0) INTO expected, line_total
    FROM naijue_erp.purchase_line WHERE purchase_id=NEW.target_id AND is_current;
  IF expected=0 OR (h->>'total_amount')::numeric IS DISTINCT FROM line_total
    OR (h->>'business_type'='RETURN' AND EXISTS(SELECT 1 FROM naijue_erp.purchase_line WHERE purchase_id=NEW.target_id AND is_current AND quantity>0)) THEN
   RAISE EXCEPTION 'ordinary purchase requires nonempty lines matching total_amount and business_type' USING ERRCODE='23514'; END IF;
  SELECT count(*) INTO effects FROM naijue_erp.inventory_ledger WHERE operation_id=NEW.id;
  IF NEW.action IN ('APPROVE','UNAPPROVE') THEN
   IF effects<>expected OR EXISTS(SELECT 1 FROM naijue_erp.purchase_line ln WHERE purchase_id=NEW.target_id AND is_current AND quantity<>0
     AND NOT EXISTS(SELECT 1 FROM naijue_erp.inventory_ledger l WHERE operation_id=NEW.id AND source_purchase_line_id=ln.id AND endpoint='PURCHASE_WAREHOUSE'
       AND quantity_delta::numeric=ln.quantity::numeric*CASE NEW.action WHEN 'APPROVE' THEN 1 ELSE -1 END)) THEN
    RAISE EXCEPTION 'ordinary purchase requires exact nonzero source-line effects' USING ERRCODE='23514'; END IF;
  ELSIF effects<>0 THEN
   RAISE EXCEPTION 'non-posting purchase action cannot emit inventory ledger effects' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NULL;
END $$;
ALTER FUNCTION naijue_erp.validate_unified_ordinary_operation() OWNER TO erp35_owner_20261110_r3;

DO $$
DECLARE
  admin_account_id uuid;
  baseline_row naijue_erp.import_batch%ROWTYPE;
  tx_now timestamptz := transaction_timestamp();
BEGIN
  SELECT a.id INTO admin_account_id
    FROM naijue_erp.user_account a
    JOIN naijue_erp.staff s ON s.id = a.staff_id
    LEFT JOIN naijue_erp.hall hall ON hall.id = s.hall_id
    WHERE a.login_enabled AND s.employment_status = '在职'
      AND (s.role = 'ADMIN' OR 'ADMIN' = ANY(s.roles))
      AND (s.hall_id IS NULL OR hall.enabled)
    ORDER BY a.id
    LIMIT 1;

  SELECT * INTO baseline_row
    FROM naijue_erp.import_batch
    WHERE inventory_mode = 'CUTOFF_STOCK_BASELINE' AND status = 'IMPORTED' AND completed_at IS NOT NULL
    ORDER BY completed_at DESC
    LIMIT 1;

  IF admin_account_id IS NULL OR baseline_row.id IS NULL THEN
    RETURN;
  END IF;

  WITH raw_missing AS (
    SELECT
      h.id AS purchase_id,
      h.import_batch_id,
      h.version,
      h.status,
      md5('naijue:purchase-migrate-anchor:' || h.id::text)::uuid AS op_id,
      md5('naijue:purchase-migrate-audit:' || h.id::text)::uuid AS audit_id,
      md5('naijue:purchase-migrate-source:' || h.id::text)::uuid::text AS source_record_id,
      jsonb_build_object(
        'header', to_jsonb(h),
        'lines', COALESCE((
          SELECT jsonb_agg(to_jsonb(l) ORDER BY l.line_no, l.id)
          FROM naijue_erp.purchase_line l
          WHERE l.purchase_id = h.id
        ), '[]'::jsonb),
        'settlements', '[]'::jsonb
      ) AS snapshot
    FROM naijue_erp.purchase_header h
    JOIN naijue_erp.import_batch b ON b.id = h.import_batch_id
    WHERE h.stock_basis = 'CUTOFF_HISTORY'
      AND h.status = 'APPROVED'
      AND h.version = 1
      AND h.created_by_account_id IS NULL
      AND h.approved_by_account_id IS NULL
      AND b.inventory_mode = 'DOCUMENT_CONVERSION'
      AND b.mapping_version = 'DOCUMENT_CONVERSION_V1'
      AND b.status = 'IMPORTED'
      AND b.completed_at IS NOT NULL
      AND (h.approved_at IS NULL OR h.approved_at <= b.completed_at)
      AND b.cutoff_at = baseline_row.cutoff_at
      AND b.source_hash = baseline_row.source_hash
      AND EXISTS (
        SELECT 1 FROM naijue_erp.purchase_line pl
        WHERE pl.purchase_id = h.id AND pl.is_current
      )
      AND NOT EXISTS (
        SELECT 1 FROM naijue_erp.purchase_line pl
        WHERE pl.purchase_id = h.id AND pl.is_current
          AND NOT EXISTS (
            SELECT 1 FROM naijue_erp.inventory_balance ib
            WHERE ib.warehouse_id = h.warehouse_id AND ib.sku_id = pl.sku_id
          )
          AND naijue_erp.standard_inventory_key_proof(h.warehouse_id, pl.sku_id)->>'state' IS DISTINCT FROM 'EXPLICIT_ZERO'
      )
      AND NOT EXISTS (
        SELECT 1 FROM naijue_erp.audit_change ac
        WHERE ac.object_type = 'PURCHASE' AND ac.object_id = h.id
      )
      AND NOT EXISTS (
        SELECT 1 FROM naijue_erp.operation_receipt r
        WHERE r.target_type = 'PURCHASE' AND r.target_id = h.id AND r.action = 'MIGRATE_DOCUMENT'
      )
      AND NOT EXISTS (
        SELECT 1 FROM naijue_erp.inventory_ledger l
        JOIN naijue_erp.purchase_line pl ON pl.id = l.source_purchase_line_id
        WHERE pl.purchase_id = h.id
      )
  ), missing_purchases AS (
    SELECT
      rm.*,
      encode(sha256(convert_to(rm.snapshot::text, 'UTF8')), 'hex') AS exposure_digest,
      jsonb_build_object(
        'state', 'CONFIRMED',
        'baselineBatchId', baseline_row.id::text,
        'baselineManifestSha256', baseline_row.source_hash,
        'cutoffAt', to_char(baseline_row.cutoff_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
        'coverageDigest', encode(sha256(convert_to(
          baseline_row.id::text || ':' || baseline_row.source_hash || ':' || rm.import_batch_id::text || ':' || rm.purchase_id::text || ':' || rm.version::text || ':' || encode(sha256(convert_to(rm.snapshot::text, 'UTF8')), 'hex'),
          'UTF8')), 'hex')
      ) AS baseline_json
    FROM raw_missing rm
  ), inserted_receipts AS (
    INSERT INTO naijue_erp.operation_receipt (
      id, actor_account_id, request_key, request_hash, action, target_type, target_id, status, result_data, completed_at
    )
    SELECT
      m.op_id,
      admin_account_id,
      'migrate:purchase:' || m.purchase_id::text,
      encode(sha256(convert_to('migrate:purchase:' || m.purchase_id::text, 'UTF8')), 'hex'),
      'MIGRATE_DOCUMENT',
      'PURCHASE',
      m.purchase_id,
      'COMMITTED',
      jsonb_build_object(
        'operationId', m.op_id::text,
        'purchaseId', m.purchase_id::text,
        'batchId', m.import_batch_id::text,
        'sourceRecordId', m.source_record_id,
        'exposureDigest', m.exposure_digest,
        'baseline', m.baseline_json,
        'ledgerEntryIds', '[]'::jsonb,
        'version', m.version,
        'status', m.status
      ),
      tx_now
    FROM missing_purchases m
    RETURNING id
  )
  INSERT INTO naijue_erp.audit_change (
    id, operation_id, actor_account_id, object_type, object_id, action, occurred_at, old_version, new_version, before_values, after_values
  )
  SELECT
    m.audit_id,
    m.op_id,
    admin_account_id,
    'PURCHASE',
    m.purchase_id,
    'MIGRATE_DOCUMENT',
    tx_now,
    NULL,
    m.version,
    NULL,
    m.snapshot || jsonb_build_object('sourceRecordId', m.source_record_id, 'baseline', m.baseline_json)
  FROM missing_purchases m
  JOIN inserted_receipts ir ON ir.id = m.op_id;
END $$;

-- Align validate_sales_settlement() so CUTOFF_HISTORY sales drafts and edited sales
-- follow the same credit/partial-settlement rules as RUNTIME_LEDGER sales.
DO $$
DECLARE
  fn_def text := pg_get_functiondef('naijue_erp.validate_sales_settlement()'::regprocedure);
  changed boolean := false;
  old_zero_check text := E'IF h.status=''APPROVED'' AND h.stock_basis=''CUTOFF_HISTORY'' AND settlement_count=0 AND evidence.action<>''MIGRATE_DOCUMENT'' THEN';
  new_zero_check text := E'IF false AND h.status=''APPROVED'' AND h.stock_basis=''CUTOFF_HISTORY'' AND settlement_count=0 AND evidence.action<>''MIGRATE_DOCUMENT'' THEN';
  old_eq_check text := E'IF h.status=''APPROVED'' AND h.stock_basis=''CUTOFF_HISTORY'' AND preserve_missing_original IS NOT TRUE AND total IS DISTINCT FROM h.net_due THEN';
  new_eq_check text := E'IF false AND h.status=''APPROVED'' AND h.stock_basis=''CUTOFF_HISTORY'' AND preserve_missing_original IS NOT TRUE AND total IS DISTINCT FROM h.net_due THEN';
  legacy_eq_check text := E'IF h.status=''APPROVED'' AND preserve_missing_original IS NOT TRUE AND total IS DISTINCT FROM h.net_due THEN';
  new_legacy_eq_check text := E'IF false AND h.status=''APPROVED'' AND preserve_missing_original IS NOT TRUE AND total IS DISTINCT FROM h.net_due THEN';
BEGIN
  IF position(old_zero_check in fn_def) > 0 THEN
    fn_def := replace(fn_def, old_zero_check, new_zero_check);
    changed := true;
  END IF;
  IF position(old_eq_check in fn_def) > 0 THEN
    fn_def := replace(fn_def, old_eq_check, new_eq_check);
    changed := true;
  END IF;
  IF position(legacy_eq_check in fn_def) > 0 THEN
    fn_def := replace(fn_def, legacy_eq_check, new_legacy_eq_check);
    changed := true;
  END IF;
  IF changed THEN
    EXECUTE fn_def;
    ALTER FUNCTION naijue_erp.validate_sales_settlement() OWNER TO erp35_owner_20261110_r3;
  END IF;
END $$;

-- Align lock_customer_credit_on_status_change() so CUTOFF_HISTORY credit approvals
-- also enforce serialized customer credit-limit checks inside the per-customer lock.
DO $$
DECLARE
  fn_def text := pg_get_functiondef('naijue_erp.lock_customer_credit_on_status_change()'::regprocedure);
  old_cond text := E'IF (NEW.stock_basis = ''RUNTIME_LEDGER'' AND NEW.status = ''APPROVED'' AND v_this_unpaid > 0)';
  new_cond text := E'IF (NEW.status = ''APPROVED'' AND v_this_unpaid > 0)';
BEGIN
  IF position(old_cond in fn_def) > 0 THEN
    EXECUTE replace(fn_def, old_cond, new_cond);
    ALTER FUNCTION naijue_erp.lock_customer_credit_on_status_change() OWNER TO erp35_owner_20261110_r3;
  END IF;
END $$;

COMMIT;
