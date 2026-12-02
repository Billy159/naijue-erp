/** Supplemental same-transaction admission, never a substitute for runtime/target capability. */
import { requireDomain } from "../../../packages/domain/src/errors.ts";
export const DOCUMENT_BARCODE_SUCCESSOR_SQL = `/* document-append:barcode-successor-v1 */ SELECT
 NOT EXISTS(SELECT 1 FROM unnest(ARRAY[
  'guard_maintenance_before_root()',
  'validate_maintenance_root_commit()',
  'guard_maintenance_audit_actor()',
  'guard_native_creation_identity()',
  'validate_document_specification_commit()',
  'guard_maintenance_child_write()',
  'keep_barcode_binding_identity()'
 ]) v(signature) WHERE pg_catalog.to_regprocedure('naijue_erp.'||v.signature) IS NULL) AS guards,
 (pg_catalog.to_regprocedure('naijue_erp.reject_document_runtime_reference_id_update_v1()') IS NOT NULL) AND NOT EXISTS(
 SELECT 1 FROM unnest(ARRAY['product_category','supplier','size_group','season','barcode_scheme','product_image']) tab(name)
 WHERE NOT pg_catalog.has_column_privilege(current_user,'naijue_erp.'||tab.name,'id','UPDATE') OR NOT EXISTS(
  SELECT 1 FROM pg_catalog.pg_trigger t WHERE t.tgrelid=pg_catalog.to_regclass('naijue_erp.'||tab.name) AND t.tgname='document_runtime_reference_id_lock_only' AND t.tgenabled='O' AND NOT t.tgisinternal)) AS reference_guards,
 (SELECT count(*)=6 AND bool_and(pg_catalog.has_column_privilege(current_user,'naijue_erp.sku_barcode',c,'INSERT'))
 FROM unnest(ARRAY['id','barcode','sku_id','barcode_kind','scheme_id','enabled']) c) AS insert_columns,
 (SELECT count(*)=9 AND bool_and(pg_catalog.has_column_privilege(current_user,'naijue_erp.sku',c,'INSERT'))
 FROM unnest(ARRAY['id','product_id','sku_code','color_id','fit_id','size_id','enabled','version','created_operation_id']) c) AS sku_insert_columns,
 pg_catalog.has_column_privilege(current_user,'naijue_erp.product','version','UPDATE') AS product_version_update,
 EXISTS(SELECT 1 FROM pg_catalog.pg_trigger t WHERE t.tgrelid='naijue_erp.product'::regclass AND t.tgname='product_maintenance_before_root' AND t.tgenabled='O' AND NOT t.tgisinternal) AS root_before_guard,
 EXISTS(SELECT 1 FROM pg_catalog.pg_trigger t WHERE t.tgrelid='naijue_erp.product'::regclass AND t.tgname='product_maintenance_final_consistency' AND t.tgenabled='O' AND NOT t.tgisinternal) AS root_final_guard,
 EXISTS(SELECT 1 FROM pg_catalog.pg_trigger t WHERE t.tgrelid='naijue_erp.sku'::regclass AND t.tgname='sku_maintenance_write' AND t.tgenabled='O' AND NOT t.tgisinternal) AS sku_write_guard,
 EXISTS(SELECT 1 FROM pg_catalog.pg_trigger t WHERE t.tgrelid='naijue_erp.audit_change'::regclass AND t.tgname='document_specification_commit' AND t.tgenabled='O' AND NOT t.tgisinternal) AS deferred_guard,
 EXISTS(SELECT 1 FROM pg_catalog.pg_trigger t WHERE t.tgrelid='naijue_erp.audit_change'::regclass AND t.tgname='maintenance_audit_actor' AND t.tgenabled='O' AND NOT t.tgisinternal) AS actor_guard,
 EXISTS(SELECT 1 FROM pg_catalog.pg_trigger t WHERE t.tgrelid='naijue_erp.sku'::regclass AND t.tgname='sku_creation_identity' AND t.tgenabled='O' AND NOT t.tgisinternal) AS sku_guard,
 EXISTS(SELECT 1 FROM pg_catalog.pg_trigger t WHERE t.tgrelid='naijue_erp.sku_barcode'::regclass AND t.tgname='barcode_maintenance_write' AND t.tgenabled='O' AND NOT t.tgisinternal) AS barcode_guard,
 EXISTS(SELECT 1 FROM pg_catalog.pg_trigger t WHERE t.tgrelid='naijue_erp.sku_barcode'::regclass AND t.tgname='sku_barcode_retains_identity' AND t.tgenabled='O' AND NOT t.tgisinternal) AS barcode_identity
`;
export async function assertDocumentBarcodeSuccessor(client: {query(sql:string):Promise<{rows:Record<string,unknown>[]}>}, requireBarcode = true):Promise<void> {
 requireDomain(typeof requireBarcode === "boolean", "DOCUMENT_BARCODE_SCHEMA_NOT_READY", "Explicit barcode scope required");
 const r=await client.query(DOCUMENT_BARCODE_SUCCESSOR_SQL);
 requireDomain(r.rows.length===1 && ['guards','reference_guards','root_before_guard','root_final_guard','sku_write_guard','sku_insert_columns','product_version_update','deferred_guard','actor_guard','sku_guard','barcode_guard','barcode_identity'].every(k=>r.rows[0]![k]===true) && (!requireBarcode || r.rows[0]!.insert_columns===true),
 'DOCUMENT_BARCODE_SCHEMA_NOT_READY','Exact document barcode guards and column permissions required');
}
