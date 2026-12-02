import { requireDomain } from '../../../packages/domain/src/errors.ts';
import { entityId } from '../../../packages/domain/src/values.ts';
import { requestHash } from '../../../packages/application/src/request-hash.ts';
import type { Runtime27CommandCapability } from '../../../packages/application/src/runtime27-command-capability.ts';
import type { MaintenanceCompletion } from '../../../packages/application/src/maintenance-commit-ports.ts';
import type { PgSalesPool } from './sales-unit-of-work.ts';
import type { ProductCapacityFactory } from './product-maintenance-store.ts';
import { maintenanceContextClient, bindMaintenanceProductGuard, assertMaintenanceProductCompletion, assertMaintenanceDriverPool } from './maintenance-command-unit-of-work.ts';
import { assertProductEvidencePendingCapacity } from './catalogue-completeness.ts';
import { assertIssuedRuntime27Pool } from './runtime27-command-issuer.ts';
import { safeStandard27CapacitySnapshot } from './standard27-product-create-capacity.ts';

const issuedFactories = new WeakMap<object, {pool: PgSalesPool; runtime: Runtime27CommandCapability}>();
export function assertOrdinary27ProductDriver(driver: object, factory: ProductCapacityFactory): void {
  const issued = issuedFactories.get(factory);
  requireDomain(issued, 'NATIVE_RUNTIME27_NOT_READY', 'Actual ordinary product factory required');
  assertMaintenanceDriverPool(driver, issued.pool);
}

export async function assertOrdinary27ProductContext(factory: ProductCapacityFactory, context: object): Promise<void> {
  const issued = issuedFactories.get(factory);
  requireDomain(issued, 'NATIVE_RUNTIME27_NOT_READY', 'Actual ordinary product factory required');
  const client = maintenanceContextClient(context, issued.pool);
  await issued.runtime.assertReady(client, 'CATALOGUE_READ');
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
  maintenanceContextClient(context, issued.pool);
}

/** Uses published business audit rows on the exact active runtime lease. Product
 * load already holds the transaction advisory lock and product/child row locks.
 * Database uniqueness constraints remain the final arbiter for cross-product
 * barcode races. This does not establish permissions or install triggers. */
export function createOrdinary27ProductCapacityFactory(pool: PgSalesPool, runtime: Runtime27CommandCapability): ProductCapacityFactory {
  assertIssuedRuntime27Pool(runtime, pool);
  const contexts = new WeakMap<object, (completion: MaintenanceCompletion) => Promise<void>>();
  const factory: ProductCapacityFactory = context => {
    const client = maintenanceContextClient(context, pool);
    const prior = contexts.get(context); if (prior) return prior;
    let admitted: string | undefined, busy = false, failed = false;
    const ready = async () => { await assertOrdinary27ProductContext(factory, context); };
    const invoke = async (input: MaintenanceCompletion) => {
      requireDomain(!busy && !failed, 'PRODUCT_EVIDENCE_CAPACITY_NOT_READY', 'Product admission scope busy or failed'); busy = true;
      try {
        const p = safeStandard27CapacitySnapshot(input) as MaintenanceCompletion;
        entityId('product', p.targetId);
        requireDomain(p.kind === 'PRODUCT' && ['CREATE','EDIT','DISABLE','RESTORE','DELETE'].includes(p.action) && p.newVersion === (p.oldVersion ?? 0) + 1 && (p.action === 'CREATE' ? p.oldVersion === null && p.beforeValues === null : p.oldVersion !== null && p.beforeValues !== null), 'PRODUCT_EVIDENCE_CAPACITY_NOT_READY', 'Exact product maintenance completion required');
        const fingerprint = requestHash(p);
        if (admitted) { requireDomain(admitted === fingerprint, 'PRODUCT_EVIDENCE_CAPACITY_NOT_READY', 'Admitted operation cannot change'); await ready(); return; }
        await ready();
        const result = await client.query(`/* ordinary27-product-history */ SELECT count(*)::text AS count,
          coalesce(sum(octet_length('[' || coalesce(before_values::text,'null') || ',' || coalesce(after_values::text,'null') || ']')),0)::text AS bytes
          FROM (SELECT before_values,after_values FROM naijue_erp.audit_change WHERE object_type='PRODUCT' AND object_id=$1::uuid LIMIT 1025) history`, [p.targetId]);
        const row = result.rows[0];
        requireDomain(result.rows.length === 1 && typeof row?.count === 'string' && /^\d+$/.test(row.count) && typeof row.bytes === 'string' && /^\d+$/.test(row.bytes), 'PRODUCT_EVIDENCE_CAPACITY_NOT_READY', 'Exact bounded audit summary required');
        const count = Number(row.count), bytes = Number(row.bytes);
        requireDomain(Number.isSafeInteger(count) && Number.isSafeInteger(bytes), 'PRODUCT_EVIDENCE_CAPACITY_NOT_READY', 'Audit summary exceeds numeric bounds');
        assertProductEvidencePendingCapacity({count, bytes}, p.beforeValues, p.afterValues);
        await ready(); admitted = fingerprint;
        bindMaintenanceProductGuard(context, pool, async () => { requireDomain(!failed && !busy, 'PRODUCT_EVIDENCE_CAPACITY_NOT_READY', 'Product admission scope failed'); assertMaintenanceProductCompletion(context, pool, fingerprint); await ready(); });
      } catch (error) { failed = true; throw error; } finally { busy = false; }
    };
    contexts.set(context, invoke); return invoke;
  };
  issuedFactories.set(factory, {pool, runtime}); return factory;
}
