-- Runtime PostgreSQL performance: disable JIT for short-lived pooled sessions,
-- short-circuit non-importer party trigger scans, rewrite correlated RLS policies
-- to hash-semi-joinable predicates, and add missing composite query indexes.
ALTER ROLE erp_unified27_runtime_2393dbc6db9581c2 SET jit = off;
DO $$
DECLARE
  fn_def text := pg_get_functiondef('naijue_erp.is_native_party_import_insert(text,jsonb)'::regprocedure);
  guard text := E' -- STANDARD27_BRANCH_BEGIN\n IF current_setting(''role'') NOT IN (''erp_unified27_initializer_2393dbc6db9581c2'',''erp_unified27_importer_2393dbc6db9581c2'') THEN RETURN false; END IF;';
BEGIN
  IF position('NOT IN (''erp_unified27_initializer_2393dbc6db9581c2''' in fn_def) = 0 THEN
    EXECUTE replace(fn_def, ' -- STANDARD27_BRANCH_BEGIN', guard);
    ALTER FUNCTION naijue_erp.is_native_party_import_insert(kind text, snapshot jsonb) OWNER TO erp35_owner_20261110_r3;
  END IF;
END $$;
ALTER POLICY standard_published_runtime ON naijue_erp.sales_header USING ((( SELECT naijue_erp.standard_business_ready() AS standard_business_ready) AND ((import_batch_id IS NULL) OR (import_batch_id = ANY (ARRAY( SELECT b.id FROM naijue_erp.import_batch b WHERE (b.status = 'IMPORTED'::text))))))) WITH CHECK ((naijue_erp.standard_business_ready() AND ((import_batch_id IS NULL) OR (import_batch_id = ANY (ARRAY( SELECT b.id FROM naijue_erp.import_batch b WHERE (b.status = 'IMPORTED'::text)))))));
ALTER POLICY standard_published_runtime ON naijue_erp.sales_line USING ((( SELECT naijue_erp.standard_business_ready() AS standard_business_ready) AND (sales_id IN ( SELECT h.id FROM naijue_erp.sales_header h)))) WITH CHECK ((naijue_erp.standard_business_ready() AND (sales_id IN ( SELECT h.id FROM naijue_erp.sales_header h))));
ALTER POLICY standard_published_runtime ON naijue_erp.sales_settlement USING ((( SELECT naijue_erp.standard_business_ready() AS standard_business_ready) AND (sales_id IN ( SELECT h.id FROM naijue_erp.sales_header h)))) WITH CHECK ((naijue_erp.standard_business_ready() AND (sales_id IN ( SELECT h.id FROM naijue_erp.sales_header h))));
ALTER POLICY standard_published_runtime ON naijue_erp.transfer_header USING ((( SELECT naijue_erp.standard_business_ready() AS standard_business_ready) AND ((import_batch_id IS NULL) OR (import_batch_id = ANY (ARRAY( SELECT b.id FROM naijue_erp.import_batch b WHERE (b.status = 'IMPORTED'::text))))))) WITH CHECK ((naijue_erp.standard_business_ready() AND ((import_batch_id IS NULL) OR (import_batch_id = ANY (ARRAY( SELECT b.id FROM naijue_erp.import_batch b WHERE (b.status = 'IMPORTED'::text)))))));
ALTER POLICY standard_published_runtime ON naijue_erp.transfer_line USING ((( SELECT naijue_erp.standard_business_ready() AS standard_business_ready) AND (transfer_id IN ( SELECT h.id FROM naijue_erp.transfer_header h)))) WITH CHECK ((naijue_erp.standard_business_ready() AND (transfer_id IN ( SELECT h.id FROM naijue_erp.transfer_header h))));
CREATE INDEX IF NOT EXISTS sales_header_created_order ON naijue_erp.sales_header USING btree (created_at DESC NULLS LAST, id ASC);
CREATE INDEX IF NOT EXISTS transfer_header_created_order ON naijue_erp.transfer_header USING btree (created_at DESC NULLS LAST, id ASC);
CREATE INDEX IF NOT EXISTS audit_change_object_occurred_idx ON naijue_erp.audit_change USING btree (object_type, occurred_at DESC NULLS LAST, id DESC);
CREATE INDEX IF NOT EXISTS inventory_ledger_key_posted_idx ON naijue_erp.inventory_ledger USING btree (warehouse_id, sku_id, posted_at DESC, id DESC);
