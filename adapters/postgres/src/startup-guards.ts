import { requireDomain } from '../../../packages/domain/src/errors.ts';
import type { PgSalesClient } from './sales-unit-of-work.ts';
import { assertDocumentBarcodeSuccessor } from './document-barcode-successor-admission.ts';

/** Constant-size native capability proof, exact table/trigger pairs. Not protection against a privileged owner bypassing guards. */
const GUARDS = `/* posting:guards */ SELECT
EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conrelid = 'naijue_erp.inventory_ledger'::regclass
    AND confrelid = 'naijue_erp.inventory_balance'::regclass AND conname = 'ledger_retains_balance'
    AND contype = 'f' AND convalidated AND condeferrable AND confdeltype = 'a')
  AND NOT EXISTS(
    SELECT 1 FROM (VALUES ('sales_header','sales_cutoff_freeze','guard_unified_document'),
      ('transfer_header','transfer_header_provenance','guard_unified_document'),
      ('inventory_ledger','baseline_reversal_source','validate_unified_baseline_reversal'),
      ('operation_receipt','unified_ordinary_operation_consistency','validate_unified_ordinary_operation')) required(table_name,trigger_name,function_name)
    WHERE NOT EXISTS(SELECT 1 FROM pg_catalog.pg_trigger t JOIN pg_catalog.pg_proc p ON p.oid=t.tgfoid
      JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace WHERE t.tgrelid=to_regclass('naijue_erp.'||required.table_name)
        AND t.tgname=required.trigger_name AND t.tgenabled='O' AND n.nspname='naijue_erp' AND p.proname=required.function_name))
  AND NOT EXISTS (SELECT 1 FROM (VALUES
    ('inventory_ledger', 'immutable_ledger'), ('import_record', 'immutable_import_record'),
    ('audit_change', 'immutable_audit'), ('operation_receipt', 'immutable_receipt'),
    ('import_batch', 'import_batch_transition'), ('import_batch', 'import_batch_command_consistency'),
    ('inventory_balance', 'inventory_balance_identity'), ('inventory_balance', 'sparse_balance_final_consistency'),
    ('inventory_ledger', 'cutoff_ledger_guard'), ('import_record', 'import_record_identity'),
    ('warehouse', 'warehouse_import_identity'), ('sku', 'sku_import_identity'),
    ('import_record', 'import_source_final_consistency'), ('inventory_ledger', 'baseline_source_final_consistency'),
    ('operation_receipt', 'import_operation_consistency'), ('inventory_ledger', 'cutoff_ledger_no_truncate'),
    ('inventory_balance', 'cutoff_balance_no_truncate'), ('import_record', 'cutoff_sources_no_truncate'),
    ('import_batch', 'cutoff_batch_no_truncate'), ('operation_receipt', 'cutoff_receipts_no_truncate'),
    ('audit_change', 'cutoff_audits_no_truncate'), ('warehouse', 'cutoff_warehouse_no_truncate'), ('sku', 'cutoff_sku_no_truncate'),
    ('inventory_ledger', 'validate_sales_ledger_source'), ('inventory_ledger', 'validate_transfer_ledger_source'),
    ('inventory_ledger', 'ledger_receipt_source_coherence'), ('operation_receipt', 'sales_receipt_final_consistency'),
    ('operation_receipt', 'transfer_receipt_final_consistency')
  ) AS required(table_name, trigger_name) WHERE NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_trigger t JOIN pg_catalog.pg_class c ON c.oid = t.tgrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'naijue_erp'
      AND c.relname = required.table_name AND t.tgname = required.trigger_name AND t.tgenabled = 'O'))
  AND NOT EXISTS (SELECT 1 FROM (VALUES ('import_batch', 'import_one_published_cutoff'), ('import_record',
    'import_document_target_once'))
    AS required(table_name, index_name) WHERE NOT EXISTS (SELECT 1 FROM pg_catalog.pg_index i
      JOIN pg_catalog.pg_class c ON c.oid = i.indrelid JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_catalog.pg_class x ON x.oid = i.indexrelid WHERE n.nspname = 'naijue_erp' AND c.relname = required.table_name
      AND x.relname = required.index_name AND i.indisunique AND i.indisvalid AND i.indisready)) AS integrity_guards_present`;

export async function verifyStaticGuards(client: PgSalesClient): Promise<void> {
  const posting = await client.query(GUARDS);
  requireDomain(posting.rows.length === 1 && posting.rows[0]?.integrity_guards_present === true,
    'DATABASE_SCHEMA_NOT_READY', 'Inventory posting guards unavailable');
  const anchor = await client.query(`/* startup:anchor */ SELECT
    NOT EXISTS (
      SELECT 1 FROM (VALUES ('sales_header'), ('transfer_header')) AS headers(tbl)
      CROSS JOIN (VALUES ('created_by_staff_id'), ('approved_by_staff_id')) AS staff(col)
      WHERE NOT EXISTS (SELECT 1 FROM pg_catalog.pg_attribute a
        WHERE a.attrelid = pg_catalog.to_regclass('naijue_erp.' || headers.tbl)
          AND a.attname = staff.col AND NOT a.attisdropped AND a.atttypid = 'uuid'::regtype)
    )
    AND EXISTS(SELECT 1 FROM pg_catalog.pg_attribute WHERE attrelid='naijue_erp.inventory_ledger'::regclass
        AND attname='baseline_anchor_operation_id' AND NOT attisdropped)
      AND EXISTS(SELECT 1 FROM pg_catalog.pg_constraint con WHERE con.conrelid='naijue_erp.inventory_ledger'::regclass
        AND con.conname='ledger_reversal_evidence_xor' AND con.convalidated AND con.contype='c')
      AND NOT EXISTS(SELECT 1 FROM (VALUES
        ('sales_header','sales_cutoff_freeze'),
        ('transfer_header','transfer_header_provenance'),
        ('inventory_ledger','baseline_reversal_source'),
        ('operation_receipt','unified_ordinary_operation_consistency'),
        ('operation_receipt','immutable_receipt'),
        ('audit_change','immutable_audit'),
        ('sales_settlement','retained_settlement_identity')) required(table_name,trigger_name)
        WHERE NOT EXISTS(SELECT 1 FROM pg_catalog.pg_trigger t WHERE t.tgrelid=to_regclass('naijue_erp.'||required.table_name)
          AND t.tgname=required.trigger_name AND t.tgenabled='O' AND NOT t.tgisinternal)) AS schema_ready`);
  requireDomain(anchor.rows.length === 1 && anchor.rows[0]?.schema_ready === true,
    'DATABASE_SCHEMA_NOT_READY', 'Published document guards unavailable');
  await assertDocumentBarcodeSuccessor(client);
  const schema = await client.query(`/* ordinary27-product-season-contract */ SELECT
    EXISTS(SELECT 1 FROM pg_catalog.pg_attribute a WHERE a.attrelid='naijue_erp.product'::regclass AND a.attname='season_ids' AND a.atttypid='uuid[]'::regtype AND NOT a.attisdropped) AS column_ok,
    EXISTS(SELECT 1 FROM pg_catalog.pg_constraint c WHERE c.conrelid='naijue_erp.product'::regclass AND c.conname='product_season_ids_shape' AND c.contype='c' AND c.convalidated) AS constraint_ok,
    NOT EXISTS(SELECT 1 FROM (VALUES
      ('product_season_selection','product','guard_product_season_selection()'),
      ('season_array_reference','season','guard_referenced_season_identity()'),
      ('season_array_no_truncate','season','reject_immutable_change()')) needed(trg,tbl,fn)
      WHERE NOT EXISTS(SELECT 1 FROM pg_catalog.pg_trigger t JOIN pg_catalog.pg_class c ON c.oid=t.tgrelid JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname='naijue_erp' AND c.relname=needed.tbl AND t.tgname=needed.trg AND t.tgfoid=pg_catalog.to_regprocedure('naijue_erp.'||needed.fn) AND NOT t.tgisinternal AND t.tgenabled='O')) AS triggers_ok,
    (pg_catalog.to_regprocedure('naijue_erp.valid_product_season_ids(uuid[])') IS NOT NULL) AS validator_ok`);
  requireDomain(schema.rows.length===1 && schema.rows[0]!.column_ok===true && schema.rows[0]!.constraint_ok===true && schema.rows[0]!.triggers_ok===true && schema.rows[0]!.validator_ok===true, 'PRODUCT_SEASON_NOT_READY', 'Actual season array schema and enabled guards required');
  const write = await client.query(`/* ordinary27-product-write-contract */ SELECT
   NOT EXISTS(SELECT 1 FROM unnest(ARRAY[
    'guard_retained_catalogue_delete()',
    'guard_retained_catalogue_reference()',
    'guard_maintenance_before_root()',
    'validate_maintenance_root_commit()',
    'guard_maintenance_child_write()',
    'guard_native_creation_identity()',
    'guard_maintenance_audit_actor()',
    'keep_barcode_binding_identity()'
   ]) v(signature) WHERE pg_catalog.to_regprocedure('naijue_erp.'||v.signature) IS NULL)
   AND NOT EXISTS(SELECT 1 FROM (VALUES
    ('product','product_maintenance_before_root'),
    ('product','product_maintenance_final_consistency'),
    ('product','product_retained_delete'),
    ('product','product_retained_reference'),
    ('sku','sku_retained_reference'),
    ('sku','sku_maintenance_write'),
    ('sku','sku_creation_identity'),
    ('sku_barcode','barcode_maintenance_write'),
    ('sku_barcode','sku_barcode_retains_identity'),
    ('audit_change','maintenance_audit_actor')) needed(tbl,trg)
    WHERE NOT EXISTS(SELECT 1 FROM pg_catalog.pg_trigger WHERE NOT tgisinternal AND tgrelid=pg_catalog.to_regclass('naijue_erp.'||needed.tbl) AND tgname=needed.trg AND tgenabled='O')) AS guards,
   (pg_catalog.to_regprocedure('naijue_erp.reject_document_runtime_reference_id_update_v1()') IS NOT NULL) AND NOT EXISTS(
    SELECT 1 FROM unnest(ARRAY['product_category','supplier','size_group','season','barcode_scheme','product_image']) tab(name)
    WHERE NOT pg_catalog.has_column_privilege(current_user,'naijue_erp.'||tab.name,'id','UPDATE') OR NOT EXISTS(
     SELECT 1 FROM pg_catalog.pg_trigger t WHERE t.tgrelid=pg_catalog.to_regclass('naijue_erp.'||tab.name) AND t.tgname='document_runtime_reference_id_lock_only' AND t.tgenabled='O' AND NOT t.tgisinternal)) AS reference_guards,
   (SELECT coalesce(bool_and(pg_catalog.has_column_privilege(current_user,'naijue_erp.product',name,'INSERT')),false) FROM unnest(ARRAY['id','product_code','name','category_id','supplier_id','season_id','size_group_id','year','system_item_code','thickness','collar_pants_type','default_barcode_scheme_id','enabled','version','deleted_at','purchase_price','retail_price','wholesale5_price','wholesale6_price','wholesale7_price','wholesale8_price','wholesale9_price','wholesale10_price','minimum_price','season_ids']) name) AND
   (SELECT coalesce(bool_and(pg_catalog.has_column_privilege(current_user,'naijue_erp.product',name,'UPDATE')),false) FROM unnest(ARRAY['product_code','name','category_id','supplier_id','size_group_id','year','system_item_code','thickness','collar_pants_type','default_barcode_scheme_id','enabled','version','deleted_at','purchase_price','retail_price','wholesale5_price','wholesale6_price','wholesale7_price','wholesale8_price','wholesale9_price','wholesale10_price','minimum_price','season_ids']) name) AND
   (SELECT coalesce(bool_and(pg_catalog.has_column_privilege(current_user,'naijue_erp.sku',name,'INSERT')),false) FROM unnest(ARRAY['id','product_id','sku_code','color_id','fit_id','size_id','enabled','version','created_operation_id']) name) AND
   (SELECT coalesce(bool_and(pg_catalog.has_column_privilege(current_user,'naijue_erp.sku',name,'UPDATE')),false) FROM unnest(ARRAY['enabled','version']) name) AND
   (SELECT coalesce(bool_and(pg_catalog.has_column_privilege(current_user,'naijue_erp.sku_barcode',name,'INSERT')),false) FROM unnest(ARRAY['id','barcode','sku_id','barcode_kind','scheme_id','enabled']) name) AND
   (SELECT coalesce(bool_and(pg_catalog.has_column_privilege(current_user,'naijue_erp.sku_barcode',name,'UPDATE')),false) FROM unnest(ARRAY['enabled']) name) AS columns,
   EXISTS(SELECT 1 FROM pg_catalog.pg_index i JOIN pg_catalog.pg_attribute a ON a.attrelid=i.indrelid AND a.attname='barcode' AND NOT a.attisdropped
     WHERE i.indrelid='naijue_erp.sku_barcode'::regclass AND i.indisunique AND i.indisvalid AND i.indisready AND i.indpred IS NULL AND i.indexprs IS NULL AND i.indnkeyatts=1 AND i.indkey[0]=a.attnum)
   AND EXISTS(SELECT 1 FROM pg_catalog.pg_index i JOIN pg_catalog.pg_class c ON c.oid=i.indexrelid JOIN pg_catalog.pg_attribute a ON a.attrelid=i.indrelid AND a.attname='sku_id' AND NOT a.attisdropped
     WHERE i.indrelid='naijue_erp.sku_barcode'::regclass AND c.relname='sku_barcode_one_current_main' AND i.indisunique AND i.indisvalid AND i.indisready) AS indexes`);
  requireDomain(write.rows.length===1 && write.rows[0]!.guards===true && write.rows[0]!.reference_guards===true && write.rows[0]!.columns===true && write.rows[0]!.indexes===true, 'PRODUCT_MAINTENANCE_NOT_READY', 'Actual product write guards and column permissions required');
  const result = await client.query(`/* ordinary27-maintenance:retained-guards */ SELECT
   NOT EXISTS(SELECT 1 FROM unnest(ARRAY[
    'guard_maintenance_before_root()',
    'guard_maintenance_child_write()',
    'guard_product_image_color()',
    'maintenance_check_category_order(naijue_erp.audit_change)',
    'validate_maintenance_root_commit()',
    'lock_category_tree_statement()'
   ]) needed(signature)
    WHERE pg_catalog.to_regprocedure('naijue_erp.'||needed.signature) IS NULL) AS guards,
   NOT EXISTS(SELECT 1 FROM (VALUES
    ('product_image','image_maintenance_write'),
    ('product_image','product_image_color_membership'),
    ('product','product_maintenance_before_root'),
    ('product','product_maintenance_final_consistency'),
    ('product_category','product_category_maintenance_final_consistency'),
    ('product_category','category_tree_statement_lock')) needed(tbl,trg)
    WHERE NOT EXISTS(SELECT 1 FROM pg_catalog.pg_trigger t WHERE t.tgrelid=pg_catalog.to_regclass('naijue_erp.'||needed.tbl)
     AND t.tgname=needed.trg AND t.tgenabled='O' AND NOT t.tgisinternal)) AS triggers,
   (
    pg_catalog.has_table_privilege(current_user,'naijue_erp.product_image','SELECT') AND
    (SELECT bool_and(pg_catalog.has_column_privilege(current_user,'naijue_erp.product_image',name,'INSERT')) FROM unnest(ARRAY['id','product_id','file_ref','mime','byte_size','display_order','created_at','created_by_account_id','image_role','color_id','version']) name) AND
    (SELECT bool_and(pg_catalog.has_column_privilege(current_user,'naijue_erp.product_image',name,'UPDATE')) FROM unnest(ARRAY['file_ref','mime','byte_size','display_order','image_role','color_id','version']) name) AND
    pg_catalog.has_table_privilege(current_user,'naijue_erp.product_image','DELETE')
   AND pg_catalog.has_column_privilege(current_user,'naijue_erp.product_category','display_order','UPDATE') AND
    pg_catalog.has_column_privilege(current_user,'naijue_erp.product_category','version','UPDATE')) AS columns`);
  const row = result.rows[0];
  requireDomain(result.rows.length === 1 && row?.guards === true && row.triggers === true && row.columns === true,
   'NATIVE_RUNTIME27_NOT_READY', 'Retained maintenance guards and native column permissions required');
}
