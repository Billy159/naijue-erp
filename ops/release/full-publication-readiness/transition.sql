-- Only the catalogue-bound whole-package Runtime27 successor may consume.
BEGIN;
SET LOCAL search_path = pg_catalog;
SET LOCAL statement_timeout = '2s';
SET LOCAL lock_timeout = '750ms';
SELECT set_config('naijue_release.full_readiness_target', :'readiness_target', true);
DO $transition$
DECLARE
  direction text := current_setting('naijue_release.full_readiness_target');
  guard text := 'naijue_erp.standard_business_ready()';
  initplan text := '( SELECT naijue_erp.standard_business_ready() AS standard_business_ready)';
  runtime name := 'erp_unified27_runtime_2393dbc6db9581c2';
  doc_tables constant text[] := ARRAY['customer','hall','import_batch','product','product_category','sales_header','sales_line','sku','staff','transfer_header','transfer_line','warehouse'];
  shape_flags constant text[] := ARRAY['old','document','all'];
  candidates text[] := shape_flags;
  r record; seen record;
  current_qual text; new_qual text; expected_qual text; target_qual text; shape text;
  changed integer := 0;
  updates text[] := ARRAY[]::text[]; statement text;
BEGIN
  IF direction NOT IN ('old','document','all','read') OR NOT EXISTS (
    SELECT 1 FROM pg_proc f JOIN pg_namespace n ON n.oid=f.pronamespace
    WHERE f.oid=to_regprocedure(guard) AND f.prorettype='pg_catalog.bool'::regtype
      AND f.provolatile='s' AND f.prosecdef AND f.proowner=n.nspowner
      AND f.proconfig=ARRAY['search_path=pg_catalog, naijue_erp, pg_temp']
      AND encode(sha256(convert_to(f.prosrc,'UTF8')),'hex')='4f6893cc5ef4bbee1bd74d08435763fb3bfabf7dc5888ee72f03cf3387e412db'
  ) THEN RAISE EXCEPTION 'Unexpected release guard or transition target'; END IF;
  IF direction <> 'read' THEN
    -- Serializable relative to other DDL and do not queue behind business work.
    LOCK TABLE naijue_erp.audit_change,naijue_erp.barcode_scheme,naijue_erp.color,naijue_erp.customer,
      naijue_erp.fit,naijue_erp.hall,naijue_erp.import_batch,naijue_erp.import_record,naijue_erp.inventory_balance,
      naijue_erp.inventory_ledger,naijue_erp.operation_receipt,naijue_erp.payment_account,naijue_erp.payment_account_hall,
      naijue_erp.payment_method,naijue_erp.product,naijue_erp.product_category,naijue_erp.product_image,
      naijue_erp.runtime_document_number_allocation,naijue_erp.sales_header,naijue_erp.sales_line,naijue_erp.sales_settlement,
      naijue_erp.season,naijue_erp.size,naijue_erp.size_group,naijue_erp.size_group_member,naijue_erp.sku,naijue_erp.sku_barcode,
      naijue_erp.staff,naijue_erp.supplier,naijue_erp.transfer_header,naijue_erp.transfer_line,naijue_erp.warehouse
      IN ACCESS EXCLUSIVE MODE NOWAIT;
  END IF;
  FOR r IN SELECT * FROM (VALUES
      ('customer', 'standard_published_master_runtime', $shape$naijue_erp.standard_business_ready()$shape$, $shape$naijue_erp.standard_business_ready()$shape$),
      ('hall', 'standard_published_master_runtime', $shape$naijue_erp.standard_business_ready()$shape$, $shape$naijue_erp.standard_business_ready()$shape$),
      ('import_batch', 'standard_published_runtime', $shape$naijue_erp.standard_business_ready()$shape$, $shape$naijue_erp.standard_business_ready()$shape$),
      ('product', 'standard_published_master_runtime', $shape$naijue_erp.standard_business_ready()$shape$, $shape$naijue_erp.standard_business_ready()$shape$),
      ('product_category', 'standard_published_master_runtime', $shape$naijue_erp.standard_business_ready()$shape$, $shape$naijue_erp.standard_business_ready()$shape$),
      ('sales_header', 'standard_published_runtime', $shape$(naijue_erp.standard_business_ready() AND ((import_batch_id IS NULL) OR (EXISTS ( SELECT 1 FROM naijue_erp.import_batch b WHERE ((b.id = sales_header.import_batch_id) AND (b.status = 'IMPORTED'::text))))))$shape$, $shape$(naijue_erp.standard_business_ready() AND ((import_batch_id IS NULL) OR (EXISTS ( SELECT 1 FROM naijue_erp.import_batch b WHERE ((b.id = sales_header.import_batch_id) AND (b.status = 'IMPORTED'::text))))))$shape$),
      ('sales_line', 'standard_published_runtime', $shape$(naijue_erp.standard_business_ready() AND (EXISTS ( SELECT 1 FROM naijue_erp.sales_header h WHERE (h.id = sales_line.sales_id))))$shape$, $shape$(naijue_erp.standard_business_ready() AND (EXISTS ( SELECT 1 FROM naijue_erp.sales_header h WHERE (h.id = sales_line.sales_id))))$shape$),
      ('sku', 'standard_published_master_runtime', $shape$naijue_erp.standard_business_ready()$shape$, $shape$naijue_erp.standard_business_ready()$shape$),
      ('staff', 'standard_published_master_runtime', $shape$(naijue_erp.standard_business_ready() OR ((role = 'ADMIN'::text) AND (hall_id IS NULL) AND (employment_status = '在职'::text) AND (EXISTS ( SELECT 1 FROM naijue_erp.user_account a WHERE ((a.staff_id = staff.id) AND a.login_enabled AND (a.version = 1) AND (a.auth_version = 1) AND (a.created_at = a.updated_at))))))$shape$, $shape$naijue_erp.standard_business_ready()$shape$),
      ('transfer_header', 'standard_published_runtime', $shape$(naijue_erp.standard_business_ready() AND ((import_batch_id IS NULL) OR (EXISTS ( SELECT 1 FROM naijue_erp.import_batch b WHERE ((b.id = transfer_header.import_batch_id) AND (b.status = 'IMPORTED'::text))))))$shape$, $shape$(naijue_erp.standard_business_ready() AND ((import_batch_id IS NULL) OR (EXISTS ( SELECT 1 FROM naijue_erp.import_batch b WHERE ((b.id = transfer_header.import_batch_id) AND (b.status = 'IMPORTED'::text))))))$shape$),
      ('transfer_line', 'standard_published_runtime', $shape$(naijue_erp.standard_business_ready() AND (EXISTS ( SELECT 1 FROM naijue_erp.transfer_header h WHERE (h.id = transfer_line.transfer_id))))$shape$, $shape$(naijue_erp.standard_business_ready() AND (EXISTS ( SELECT 1 FROM naijue_erp.transfer_header h WHERE (h.id = transfer_line.transfer_id))))$shape$),
      ('warehouse', 'standard_published_master_runtime', $shape$naijue_erp.standard_business_ready()$shape$, $shape$naijue_erp.standard_business_ready()$shape$),
      ('supplier', 'standard_published_master_runtime', $shape$naijue_erp.standard_business_ready()$shape$, $shape$naijue_erp.standard_business_ready()$shape$),
      ('color', 'standard_published_master_runtime', $shape$naijue_erp.standard_business_ready()$shape$, $shape$naijue_erp.standard_business_ready()$shape$),
      ('fit', 'standard_published_master_runtime', $shape$naijue_erp.standard_business_ready()$shape$, $shape$naijue_erp.standard_business_ready()$shape$),
      ('size', 'standard_published_master_runtime', $shape$naijue_erp.standard_business_ready()$shape$, $shape$naijue_erp.standard_business_ready()$shape$),
      ('size_group', 'standard_published_master_runtime', $shape$naijue_erp.standard_business_ready()$shape$, $shape$naijue_erp.standard_business_ready()$shape$),
      ('size_group_member', 'standard_published_master_runtime', $shape$naijue_erp.standard_business_ready()$shape$, $shape$naijue_erp.standard_business_ready()$shape$),
      ('season', 'standard_published_master_runtime', $shape$naijue_erp.standard_business_ready()$shape$, $shape$naijue_erp.standard_business_ready()$shape$),
      ('barcode_scheme', 'standard_published_master_runtime', $shape$naijue_erp.standard_business_ready()$shape$, $shape$naijue_erp.standard_business_ready()$shape$),
      ('sku_barcode', 'standard_published_master_runtime', $shape$naijue_erp.standard_business_ready()$shape$, $shape$naijue_erp.standard_business_ready()$shape$),
      ('product_image', 'standard_published_master_runtime', $shape$naijue_erp.standard_business_ready()$shape$, $shape$naijue_erp.standard_business_ready()$shape$),
      ('payment_method', 'standard_published_master_runtime', $shape$naijue_erp.standard_business_ready()$shape$, $shape$naijue_erp.standard_business_ready()$shape$),
      ('payment_account', 'standard_published_master_runtime', $shape$naijue_erp.standard_business_ready()$shape$, $shape$naijue_erp.standard_business_ready()$shape$),
      ('payment_account_hall', 'standard_published_master_runtime', $shape$naijue_erp.standard_business_ready()$shape$, $shape$naijue_erp.standard_business_ready()$shape$),
      ('inventory_ledger', 'standard_published_runtime', $shape$naijue_erp.standard_business_ready()$shape$, $shape$naijue_erp.standard_business_ready()$shape$),
      ('inventory_balance', 'standard_published_runtime', $shape$naijue_erp.standard_business_ready()$shape$, $shape$naijue_erp.standard_business_ready()$shape$),
      ('import_record', 'standard_published_runtime', $shape$naijue_erp.standard_business_ready()$shape$, $shape$naijue_erp.standard_business_ready()$shape$),
      ('operation_receipt', 'standard_published_runtime', $shape$naijue_erp.standard_business_ready()$shape$, $shape$naijue_erp.standard_business_ready()$shape$),
      ('audit_change', 'standard_published_runtime', $shape$naijue_erp.standard_business_ready()$shape$, $shape$naijue_erp.standard_business_ready()$shape$),
      ('runtime_document_number_allocation', 'standard_published_runtime', $shape$naijue_erp.standard_business_ready()$shape$, $shape$naijue_erp.standard_business_ready()$shape$),
      ('sales_settlement', 'standard_published_runtime', $shape$(naijue_erp.standard_business_ready() AND (EXISTS ( SELECT 1 FROM naijue_erp.sales_header h WHERE (h.id = sales_settlement.sales_id))))$shape$, $shape$(naijue_erp.standard_business_ready() AND (EXISTS ( SELECT 1 FROM naijue_erp.sales_header h WHERE (h.id = sales_settlement.sales_id))))$shape$)
    ) AS baseline(relation, policy, original_qual, original_check)
  LOOP
    SELECT p.*, c.relrowsecurity, c.oid AS relation_oid INTO STRICT seen
      FROM pg_policies p JOIN pg_class c
        ON c.oid=to_regclass(format('%I.%I',p.schemaname,p.tablename))
      WHERE p.schemaname='naijue_erp' AND p.tablename=r.relation AND p.policyname=r.policy;
    IF seen.cmd IS DISTINCT FROM 'ALL' OR seen.permissive IS DISTINCT FROM 'PERMISSIVE'
       OR seen.roles IS DISTINCT FROM ARRAY[runtime] OR NOT seen.relrowsecurity
       OR (SELECT count(*) FROM pg_policy WHERE polrelid=seen.relation_oid)<>1
       OR regexp_replace(seen.with_check,'[[:space:]]+',' ','g') IS DISTINCT FROM r.original_check
    THEN RAISE EXCEPTION 'Policy contract differs: %', r.relation; END IF;
    current_qual := regexp_replace(seen.qual,'[[:space:]]+',' ','g');
    new_qual := replace(r.original_qual,guard,initplan);
    FOREACH shape IN ARRAY shape_flags LOOP
      expected_qual := CASE WHEN shape='all' OR (shape='document' AND r.relation=ANY(doc_tables)) THEN new_qual ELSE r.original_qual END;
      IF current_qual IS DISTINCT FROM expected_qual THEN
        candidates := array_remove(candidates,shape);
      END IF;
    END LOOP;
    IF direction <> 'read' THEN
      target_qual := CASE WHEN direction='all' OR (direction='document' AND r.relation=ANY(doc_tables)) THEN new_qual ELSE r.original_qual END;
      IF current_qual IS DISTINCT FROM target_qual THEN
        updates := array_append(updates,format('ALTER POLICY %I ON naijue_erp.%I USING (%s)',r.policy,r.relation,target_qual));
        changed := changed+1;
      END IF;
    END IF;
  END LOOP;
  IF cardinality(candidates)<>1 THEN RAISE EXCEPTION 'Unrecognized or mixed publication policy set'; END IF;
  FOREACH statement IN ARRAY updates LOOP EXECUTE statement; END LOOP;
  RAISE NOTICE 'readiness from %, target %, changed %',candidates[1],direction,changed;
END
$transition$;
COMMIT;
