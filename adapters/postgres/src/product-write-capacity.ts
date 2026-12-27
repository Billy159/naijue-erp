import { requireDomain } from '../../../packages/domain/src/errors.ts';
import { entityId } from '../../../packages/domain/src/values.ts';
import { requestHash } from '../../../packages/application/src/request-hash.ts';
import type { DbRuntimeCapability } from './db-runtime-capability.ts';
import type { MaintenanceCompletion } from '../../../packages/application/src/maintenance-commit-ports.ts';
import type { PgSalesPool } from './sales-unit-of-work.ts';
import type { ProductCapacityFactory } from './product-maintenance-store.ts';
import { maintenanceContextClient, bindMaintenanceProductGuard, assertMaintenanceProductCompletion, assertMaintenanceDriverPool } from './maintenance-command-unit-of-work.ts';
import { assertProductEvidencePendingCapacity } from './catalogue-completeness.ts';
import { assertIssuedDbRuntimePool } from './db-runtime-session.ts';
import { safeProductCapacitySnapshot } from './product-capacity-snapshot.ts';

const FACTORY_META = Symbol("naijue.ordinary27ProductFactory");
type IssuedFactory = ProductCapacityFactory & { [FACTORY_META]?: { pool: PgSalesPool; runtime: DbRuntimeCapability; checked: WeakSet<object> } };
export function assertProductWriteDriver(driver: object, factory: ProductCapacityFactory): void {
  const issued = (factory as IssuedFactory)[FACTORY_META];
  requireDomain(issued, "NATIVE_RUNTIME27_NOT_READY", "Actual ordinary product factory required");
  assertMaintenanceDriverPool(driver, issued.pool);
}

export async function assertProductWriteContext(factory: ProductCapacityFactory, context: object): Promise<void> {
  const issued = (factory as IssuedFactory)[FACTORY_META];
  requireDomain(issued, 'NATIVE_RUNTIME27_NOT_READY', 'Actual ordinary product factory required');
  const client = maintenanceContextClient(context, issued.pool);
  if (issued.checked.has(context)) return;
  await issued.runtime.assertReady(client, 'CATALOGUE_READ');
  maintenanceContextClient(context, issued.pool);
  issued.checked.add(context);
}

export function createProductWriteCapacityFactory(pool: PgSalesPool, runtime: DbRuntimeCapability): ProductCapacityFactory {
  assertIssuedDbRuntimePool(runtime, pool);
  const contexts = new WeakMap<object, (completion: MaintenanceCompletion) => Promise<void>>();
  const factory: ProductCapacityFactory = context => {
    const client = maintenanceContextClient(context, pool);
    const prior = contexts.get(context); if (prior) return prior;
    let admitted: string | undefined, busy = false, failed = false;
    const ready = async () => { await assertProductWriteContext(factory, context); };
    const invoke = async (input: MaintenanceCompletion) => {
      requireDomain(!busy && !failed, 'PRODUCT_EVIDENCE_CAPACITY_NOT_READY', 'Product admission scope busy or failed'); busy = true;
      try {
        const p = safeProductCapacitySnapshot(input) as MaintenanceCompletion;
        entityId('product', p.targetId);
        requireDomain(p.kind === 'PRODUCT' && ['CREATE','EDIT','DISABLE','RESTORE','DELETE'].includes(p.action) && p.newVersion === (p.oldVersion ?? 0) + 1 && (p.action === 'CREATE' ? p.oldVersion === null && p.beforeValues === null : p.oldVersion !== null && p.beforeValues !== null), 'PRODUCT_EVIDENCE_CAPACITY_NOT_READY', 'Exact product maintenance completion required');
        const fingerprint = requestHash(p);
        if (admitted) { requireDomain(admitted === fingerprint, 'PRODUCT_EVIDENCE_CAPACITY_NOT_READY', 'Admitted operation cannot change'); await ready(); return; }
        await ready();
        const meter = await client.query(`/* ordinary27-product-history */ SELECT audit_count::text AS count, total_bytes::text AS bytes
          FROM naijue_erp.product_audit_meter WHERE product_id=$1::uuid`, [p.targetId]);
        const result = meter.rows.length ? meter : await client.query(`/* ordinary27-product-history-fallback */ SELECT count(*)::text AS count,
          coalesce(sum(octet_length('[' || coalesce(before_values::text,'null') || ',' || coalesce(after_values::text,'null') || ']')),0)::text AS bytes
          FROM (SELECT before_values,after_values FROM naijue_erp.audit_change WHERE object_type='PRODUCT' AND object_id=$1::uuid LIMIT 1025) history`, [p.targetId]);
        const row = result.rows[0];
        requireDomain(result.rows.length === 1 && typeof row?.count === 'string' && /^\d+$/.test(row.count) && typeof row.bytes === 'string' && /^\d+$/.test(row.bytes), 'PRODUCT_EVIDENCE_CAPACITY_NOT_READY', 'Exact bounded audit summary required');
        const count = Number(row.count), bytes = Number(row.bytes);
        requireDomain(Number.isSafeInteger(count) && Number.isSafeInteger(bytes), 'PRODUCT_EVIDENCE_CAPACITY_NOT_READY', 'Audit summary exceeds numeric bounds');
        assertProductEvidencePendingCapacity({count, bytes}, p.beforeValues, p.afterValues);
        admitted = fingerprint;
        bindMaintenanceProductGuard(context, pool, async () => { requireDomain(!failed && !busy, 'PRODUCT_EVIDENCE_CAPACITY_NOT_READY', 'Product admission scope failed'); assertMaintenanceProductCompletion(context, pool, fingerprint); await runtime.assertReady(maintenanceContextClient(context, pool), "CATALOGUE_READ"); });
      } catch (error) { failed = true; throw error; } finally { busy = false; }
    };
    contexts.set(context, invoke); return invoke;
  };
  Object.defineProperty(factory, FACTORY_META, { value: { pool, runtime, checked: new WeakSet<object>() } });
  return factory;
}
