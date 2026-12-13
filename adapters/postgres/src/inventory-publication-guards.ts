import type { PgSalesClient } from './sales-unit-of-work.ts';

export const GUARD_CAPABILITY = `/* inventory:guards */ SELECT
  EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conrelid = 'naijue_erp.inventory_ledger'::regclass
    AND confrelid = 'naijue_erp.inventory_balance'::regclass AND conname = 'ledger_retains_balance'
    AND contype = 'f' AND convalidated AND condeferrable AND confdeltype = 'a')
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
    ('audit_change', 'cutoff_audits_no_truncate'), ('warehouse', 'cutoff_warehouse_no_truncate'), ('sku', 'cutoff_sku_no_truncate')
  ) AS required(table_name, trigger_name) WHERE NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_trigger t JOIN pg_catalog.pg_class c ON c.oid = t.tgrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'naijue_erp' AND c.relname = required.table_name AND t.tgname = required.trigger_name AND t.tgenabled = 'O'))
  AND NOT EXISTS (SELECT 1 FROM (VALUES ('import_batch', 'import_one_published_cutoff'), ('import_record', 'import_scope_target_once'))
    AS required(table_name, index_name) WHERE NOT EXISTS (SELECT 1 FROM pg_catalog.pg_index i
      JOIN pg_catalog.pg_class c ON c.oid = i.indrelid JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_catalog.pg_class x ON x.oid = i.indexrelid WHERE n.nspname = 'naijue_erp' AND c.relname = required.table_name
      AND x.relname = required.index_name AND i.indisunique AND i.indisvalid AND i.indisready)) AS integrity_guards_present`;

export async function maintainedInventoryMode(query: PgSalesClient['query'], batchId?: string): Promise<'maintained' | 'zero-admission' | 'legacy'> {
  const catalog = (await query(`/* ordinary-stock:maintained-capability */
    SELECT coalesce(pg_catalog.has_table_privilege(pg_catalog.to_regclass('naijue_erp.inventory_maintained_state_v1'),'SELECT')
      AND pg_catalog.has_table_privilege(pg_catalog.to_regclass('naijue_erp.inventory_maintained_key_v1'),'SELECT'),false) AS installed,
      CASE WHEN coalesce(pg_catalog.has_table_privilege(pg_catalog.to_regclass('naijue_erp.sku_zero_admission'),'SELECT')
        AND pg_catalog.has_table_privilege(pg_catalog.to_regclass('naijue_erp.warehouse_zero_admission'),'SELECT')
        AND pg_catalog.to_regprocedure('naijue_erp.has_explicit_inventory_keys()') IS NOT NULL AND pg_catalog.to_regprocedure('naijue_erp.baseline_zero_scope_batch_id()') IS NOT NULL, false)
      THEN naijue_erp.standard_business_ready() AND naijue_erp.baseline_zero_scope_batch_id() IS NOT NULL AND NOT naijue_erp.has_explicit_inventory_keys()
        AND (SELECT count(*) FROM naijue_erp.warehouse) = (SELECT count(*) FROM naijue_erp.warehouse_zero_admission WHERE admitted)
      ELSE false END AS zero_ready`)).rows;
  if (catalog.length === 1 && catalog[0]?.installed === true) {
    const state = (await query(`/* ordinary-stock:maintained-generation */ SELECT EXISTS (
      SELECT 1 FROM naijue_erp.inventory_maintained_state_v1 WHERE singleton AND published_batch_id=${batchId === undefined ? `(
        SELECT CASE WHEN count(*)=1 THEN (array_agg(id))[1] END
        FROM naijue_erp.import_batch WHERE status='IMPORTED' AND inventory_mode='CUTOFF_STOCK_BASELINE'
        AND mapping_version='STANDARD_INITIAL_EXPLICIT_KEYS_V1' AND completed_at IS NOT NULL
      )` : '$1::uuid'}
    ) AND (SELECT count(*) FROM (VALUES
      ('inventory_balance','inventory_maintained_balance_change_v1','inventory_maintained_balance_v1'),
      ('inventory_ledger','inventory_maintained_ledger_change_v1','inventory_maintained_ledger_v1'),
      ('import_record','inventory_maintained_import_key_v1','inventory_maintained_invalidate_v1'),
      ('import_record','inventory_maintained_import_mutation_v1','inventory_maintained_invalidate_v1'),
      ('import_batch','inventory_maintained_batch_mutation_v1','inventory_maintained_invalidate_v1'),
      ('operation_receipt','inventory_maintained_receipt_mutation_v1','inventory_maintained_invalidate_v1'),
      ('audit_change','inventory_maintained_audit_mutation_v1','inventory_maintained_invalidate_v1'),
      ('inventory_balance','inventory_maintained_balance_truncate_v1','inventory_maintained_invalidate_v1'),
      ('inventory_ledger','inventory_maintained_ledger_truncate_v1','inventory_maintained_invalidate_v1')
    ) AS expected(relation_name, trigger_name, function_name) JOIN pg_catalog.pg_trigger t
      ON t.tgrelid=pg_catalog.to_regclass('naijue_erp.'||relation_name) AND t.tgname=trigger_name
      AND t.tgfoid=pg_catalog.to_regprocedure('naijue_erp.'||function_name||'()')
      AND t.tgenabled IN ('O','A'))=9 AS ready`, batchId === undefined ? [] : [batchId])).rows;
    if (state.length === 1 && state[0]?.ready === true) return 'maintained';
  }
  return catalog.length === 1 && catalog[0]?.zero_ready === true ? 'zero-admission' : 'legacy';
}

export async function maintainedInventoryAvailable(query: PgSalesClient['query'], batchId?: string): Promise<boolean> {
  return (await maintainedInventoryMode(query, batchId)) === 'maintained';
}
