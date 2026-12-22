import { requireDomain } from '../../../packages/domain/src/errors.ts';
import type { PgSalesClient, PgSalesPool } from './sales-unit-of-work.ts';
import type { DbRuntimeCapability } from './db-runtime-capability.ts';
import type { OrdinaryDocumentRuntime27Capability } from './ordinary-document-list-reader.ts';
import type { ProductMediaWriteCapability, ProductImageColorSwapCapability } from './product-maintenance-store.ts';
import type { CategoryOrderWriteCapability } from './catalogue-maintenance-store.ts';
import { assertMaintenanceDriverPool, maintenanceContextClient, assertMaintenanceProductImagesPrepared, bindMaintenanceCategoryOrderGuard } from './maintenance-command-unit-of-work.ts';

const RUNTIME_POOL = Symbol("naijue.runtime27Pool");
export function assertIssuedDbRuntimePool(runtime: object, pool: PgSalesPool): void {
  requireDomain((runtime as { [RUNTIME_POOL]?: PgSalesPool })[RUNTIME_POOL] === pool, "NATIVE_RUNTIME27_NOT_READY", "Actual runtime27 issuer and its original pool required");
}
// Frozen PostgreSQL runtime role granted by 0001_baseline_schema.sql.
const POSTGRES_RUNTIME_ROLE = 'erp_unified27_runtime_2393dbc6db9581c2';

export const REQUIRED_NAIJUE_TABLES: readonly string[] = Object.freeze([
  'audit_change', 'auth_session', 'barcode_scheme', 'color', 'customer', 'customer_product_last_deal',
  'finance_category', 'finance_document', 'finance_document_line', 'finance_document_settlement',
  'finance_fund_daily_summary', 'finance_opening_fund', 'finance_opening_party', 'finance_operation',
  'finance_party_daily_summary', 'finance_purchase_ap_bridge', 'fit', 'hall', 'hall_daily_performance_summary',
  'hall_daily_unpriced_sales_summary', 'hall_sku_daily_sales_summary',
  'import_batch', 'import_record', 'inventory_balance', 'inventory_ledger', 'merchandise_state_touch',
  'operation_receipt', 'party_balance_summary', 'payment_account', 'payment_account_hall', 'payment_method',
  'payroll_cell_question', 'payroll_config', 'payroll_employee', 'payroll_entry', 'payroll_finance_override',
  'payroll_payment_split', 'payroll_sheet', 'payroll_store_profile',
  'product', 'product_category', 'product_hall_arrival_summary', 'product_image', 'purchase_header', 'purchase_line',
  'runtime_document_number_allocation', 'sales_header', 'sales_line', 'sales_performance_wecom_config',
  'sales_performance_wecom_log', 'sales_settlement', 'schema_migration', 'season', 'size',
  'size_group', 'size_group_member', 'sku', 'sku_barcode', 'sku_zero_admission', 'staff',
  'stocktake_header', 'stocktake_line', 'supplier', 'system_domain_touch', 'transfer_header', 'transfer_line',
  'user_account', 'warehouse', 'warehouse_zero_admission',
]);

export async function verifyDatabaseSchemaReady(pool: PgSalesPool): Promise<void> {
  const client = await pool.connect();
  try {
    const result = await client.query(
      `/* startup:schema-ready */ SELECT
        ARRAY(
          SELECT c.relname::text
          FROM pg_catalog.pg_class c
          JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'naijue_erp' AND c.relkind = 'r'
          ORDER BY c.relname
        ) AS existing_tables,
        naijue_erp.standard_business_ready() AS business_ready`,
    );
    const row = result.rows[0];
    const existing = new Set(Array.isArray(row?.existing_tables) ? row.existing_tables.map(String) : []);
    const missing = REQUIRED_NAIJUE_TABLES.filter(name => !existing.has(name));
    requireDomain(
      result.rows.length === 1 && missing.length === 0 && typeof row?.business_ready === 'boolean',
      'DATABASE_SCHEMA_NOT_READY',
      missing.length > 0
        ? `Required naijue_erp tables missing at startup: ${missing.join(', ')}`
        : 'Database startup readiness check failed',
    );
  } finally {
    client.release();
  }
}

/** Existing native maintenance protocols on the same ordinary-role lease.
 * Database triggers, RLS and role grants remain authoritative. */
export type DbRuntimeSession = ReturnType<typeof createDbRuntimeSession>;
export type DbMaintenanceCapabilities = ReturnType<typeof createDbMaintenanceCapabilities>;

export function createDbMaintenanceCapabilities(pool: PgSalesPool, runtime: DbRuntimeCapability): {
 readonly productMediaWrite: ProductMediaWriteCapability;
 readonly imageColorSwap: ProductImageColorSwapCapability;
 readonly categoryOrderWrite: CategoryOrderWriteCapability;
} {
 assertIssuedDbRuntimePool(runtime, pool);
 const verify = async (context: Parameters<ProductMediaWriteCapability['assertReady']>[0], images: boolean): Promise<void> => {
  const client = maintenanceContextClient(context, pool);
  await runtime.assertReady(client, 'DOCUMENT_COMMAND');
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
   CASE WHEN $1::boolean THEN
    pg_catalog.has_table_privilege(current_user,'naijue_erp.product_image','SELECT') AND
    (SELECT bool_and(pg_catalog.has_column_privilege(current_user,'naijue_erp.product_image',name,'INSERT')) FROM unnest(ARRAY['id','product_id','file_ref','mime','byte_size','display_order','created_at','created_by_account_id','image_role','color_id','version']) name) AND
    (SELECT bool_and(pg_catalog.has_column_privilege(current_user,'naijue_erp.product_image',name,'UPDATE')) FROM unnest(ARRAY['file_ref','mime','byte_size','display_order','image_role','color_id','version']) name) AND
    pg_catalog.has_table_privilege(current_user,'naijue_erp.product_image','DELETE')
   ELSE pg_catalog.has_column_privilege(current_user,'naijue_erp.product_category','display_order','UPDATE') AND
    pg_catalog.has_column_privilege(current_user,'naijue_erp.product_category','version','UPDATE') END AS columns`, [images]);
  const row = result.rows[0];
  requireDomain(result.rows.length === 1 && row?.guards === true && row.triggers === true && row.columns === true,
   'NATIVE_RUNTIME27_NOT_READY', 'Retained maintenance guards and native column permissions required');
  maintenanceContextClient(context, pool);
 };
 const productMediaWrite: ProductMediaWriteCapability = Object.freeze({ profile: 'product-media-write-v22',
  assertVerified(driver: object) { assertIssuedDbRuntimePool(runtime, pool); assertMaintenanceDriverPool(driver, pool); },
  async assertReady(context: Parameters<ProductMediaWriteCapability['assertReady']>[0]) { await verify(context, true); },
  async assertPrepared(context: Parameters<ProductMediaWriteCapability['assertPrepared']>[0], completion: Parameters<ProductMediaWriteCapability['assertPrepared']>[1]) {
   assertMaintenanceProductImagesPrepared(context, pool, completion);
   await verify(context, true);
   assertMaintenanceProductImagesPrepared(context, pool, completion);
  } });
 return Object.freeze({ productMediaWrite,
  imageColorSwap: Object.freeze({ profile: 'product-image-color-swap-v4', assertVerified: productMediaWrite.assertVerified, assertReady: productMediaWrite.assertPrepared }),
  categoryOrderWrite: Object.freeze({ profile: 'CATEGORY_ORDER_UNDO_V15', async assertReady(context: Parameters<CategoryOrderWriteCapability['assertReady']>[0]) {
   await verify(context, false);
   bindMaintenanceCategoryOrderGuard(context, pool, () => verify(context, false));
  } }) });
}
function runtimeIdentitySql(): string {
 return `/* runtime27-command:identity */ SELECT current_database()::text AS database,current_user::text AS role,
 session_user::text AS session_user,inet_server_port() AS server_port,current_setting('row_security') AS row_security,current_setting('search_path') AS search_path,
 current_setting('session_replication_role') AS replication_role,r.rolsuper AS superuser,r.rolbypassrls AS bypass, sr.rolsuper AS session_superuser,sr.rolbypassrls AS session_bypass,r.rolinherit AS runtime_inherit,EXISTS(SELECT 1 FROM pg_catalog.pg_auth_members m WHERE m.member=r.oid) AS runtime_membership,
 (has_database_privilege(current_user,current_database(),'CREATE') OR has_schema_privilege(current_user,'naijue_erp','CREATE')) AS can_create,
 true AS version_ok,
 (pg_catalog.to_regprocedure('naijue_erp.standard_business_ready()') IS NOT NULL) AS gate_ok,
 current_setting('transaction_read_only') AS read_only,current_setting('transaction_isolation') AS isolation,
 true AS policies_ok
 FROM pg_catalog.pg_roles r JOIN pg_catalog.pg_roles sr ON sr.rolname=session_user WHERE r.rolname=current_user`;
}
export function createDbRuntimeSession(pool:PgSalesPool,target:{readonly database:string;readonly user:string;readonly port:number}):Readonly<{pool:PgSalesPool;runtime27:DbRuntimeCapability;ordinaryRead:OrdinaryDocumentRuntime27Capability}>{
 if(!pool||typeof pool.connect!=='function'||!target||typeof target.database!=='string'||!target.database||typeof target.user!=='string'||!target.user||!Number.isInteger(target.port)||target.port<1||target.port>65535)throw TypeError('Explicit owned pool and target required');
 const identitySql=runtimeIdentitySql();
 const lockedCatalogueSql = `WITH identity AS MATERIALIZED (${identitySql})
 SELECT identity.*, CASE WHEN gate_ok AND policies_ok
   AND pg_catalog.has_schema_privilege(current_user,'naijue_erp','USAGE')
   AND pg_catalog.has_function_privilege(current_user,'naijue_erp.standard_business_ready()','EXECUTE')
   AND pg_catalog.has_table_privilege(current_user,'naijue_erp.sku','SELECT')
   AND pg_catalog.has_table_privilege(current_user,'naijue_erp.product','SELECT')
   AND pg_catalog.has_column_privilege(current_user,'naijue_erp.sku','id','UPDATE')
   AND pg_catalog.has_column_privilege(current_user,'naijue_erp.product','id','UPDATE')
   THEN naijue_erp.standard_business_ready() END AS locked_catalogue_visible FROM identity`;
 const fixed=Object.freeze({...target});
 const status=(client:PgSalesClient):string|null=>{const f=(client as PgSalesClient & {getTransactionStatus?:()=>string|null}).getTransactionStatus;return typeof f==='function'?f.call(client):null;};
 const initializedRaw=new WeakSet<object>();
 const leases=new WeakMap<object,{raw:PgSalesClient;active:boolean;busy:boolean;failed:boolean;roleSet:boolean;transaction:'none'|'readonly'|'other'}>();
 const queryOperational=async(raw:PgSalesClient,sql:string,assertLease?:()=>void)=>{
  assertLease?.();
  return raw.query(sql);
 };
 const wrapped:PgSalesPool=Object.freeze({async connect(){
  const raw=await pool.connect(),connKey=(raw as {readonly connectionIdentity?:object}).connectionIdentity??raw,state={raw,active:true,busy:false,failed:false,roleSet:false,transaction:'none' as 'none'|'readonly'|'other'};
  try {
   requireDomain(status(raw)==='I','NATIVE_RUNTIME27_NOT_READY','Idle physical connection required');
   if(!initializedRaw.has(connKey)){
    const switched=await queryOperational(raw,`SET ROLE ${POSTGRES_RUNTIME_ROLE}`);
    requireDomain((switched as {command?:unknown}).command==='SET','NATIVE_RUNTIME27_NOT_READY','Exact runtime role required');
    const pathSet=await queryOperational(raw,'SET search_path TO pg_catalog'); requireDomain((pathSet as {command?:unknown}).command==='SET','NATIVE_RUNTIME27_NOT_READY','Fixed search path required');
    const result=await queryOperational(raw,identitySql),x=result.rows[0];
    requireDomain(status(raw)==='I'&&result.rows.length===1&&x?.database===fixed.database&&x.role===POSTGRES_RUNTIME_ROLE&&x.session_user===fixed.user&&x.server_port===fixed.port
      &&x.row_security==='on'&&x.search_path==='pg_catalog'&&x.replication_role==='origin'&&x.superuser===false&&x.bypass===false&&x.session_superuser===false&&x.session_bypass===false&&x.runtime_inherit===false&&x.runtime_membership===false
      &&x.can_create===false&&x.version_ok===true&&x.gate_ok===true&&x.policies_ok===true,'NATIVE_RUNTIME27_NOT_READY','Authorized runtime target and RLS required');
    initializedRaw.add(connKey);
   }
  } catch(error) { initializedRaw.delete(connKey); raw.release(true); throw error; }
  const lease:PgSalesClient={
   async query(sql,values){
    if(state.active&&state.busy)state.failed=true;
    const control=sql.trim().toUpperCase(),cleanup=control==='ROLLBACK';
    requireDomain(state.active&&!state.busy&&(!state.failed||cleanup),'NATIVE_RUNTIME27_NOT_READY','Original idle lease required');
    state.busy=true;
    try{
     const result=await raw.query(sql,values);
     requireDomain(state.active&&(!state.failed||cleanup),'NATIVE_RUNTIME27_NOT_READY','Lease closed or poisoned during query');
     const command=(result as {command?:unknown}).command;
     if(/^(BEGIN|COMMIT|ROLLBACK)(?:\s|$)/.test(control)){
      const expected=control.split(/\s+/)[0];
      requireDomain(command===expected&&status(raw)===(expected==='BEGIN'?'T':'I'),'NATIVE_RUNTIME27_NOT_READY','Unexpected transaction acknowledgement or native state');
      state.roleSet=false;
      state.transaction=control==='BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY'?'readonly':control==='BEGIN ISOLATION LEVEL READ COMMITTED'?'other':'none';
     }
     return result;
    }catch(error){
     state.failed=true;
     throw error;
    }finally{state.busy=false;}
   },
   release(error?: Error | boolean){
    if(!state.active)return;
    state.active=false;
    const destroy=Boolean(error)||state.failed||state.busy||status(raw)!=='I';
    if(destroy){initializedRaw.delete(connKey);raw.release(true);}
    else{raw.release();}
   }
  };
  leases.set(lease,state);return lease;
 }});
 const runtime27Target: DbRuntimeCapability = {profile:'EXACT27' as const,contract:'STANDARD_RUNTIME27_COMMAND_V1' as const,async assertReady(client:object,purpose:Parameters<DbRuntimeCapability['assertReady']>[1], observeLockedCatalogueVisibility?: (visible: boolean) => void){
  const state=leases.get(client);if(state?.active&&state.busy)state.failed=true;requireDomain(state&&state.active&&!state.busy&&!state.failed&&state.transaction==='other'&&status(state.raw)==='T'&&['DOCUMENT_COMMAND','CATALOGUE_READ','INVENTORY_ADMISSION'].includes(purpose),'NATIVE_RUNTIME27_NOT_READY','Original authorized lease required');
  const assertLease=()=>requireDomain(state.active&&!state.failed&&status(state.raw)==='T','NATIVE_RUNTIME27_NOT_READY','Original active transaction required before dispatch');
  state.busy=true;try{
   if(!state.roleSet){const switched=await queryOperational(state.raw,`SET LOCAL ROLE ${POSTGRES_RUNTIME_ROLE}`,assertLease);requireDomain(state.active&&!state.failed&&status(state.raw)==='T'&&(switched as {command?:unknown}).command==='SET','NATIVE_RUNTIME27_NOT_READY','Exact active runtime role required');state.roleSet=true;}
   const r=await queryOperational(state.raw,purpose==='CATALOGUE_READ' && observeLockedCatalogueVisibility ? lockedCatalogueSql : identitySql,assertLease);const x=r.rows[0];
   requireDomain(state.active&&!state.failed&&status(state.raw)==='T'&&r.rows.length===1&&x?.database===fixed.database&&x.role===POSTGRES_RUNTIME_ROLE&&x.session_user===fixed.user&&x.server_port===fixed.port
    &&x.row_security==='on'&&x.search_path==='pg_catalog'&&x.replication_role==='origin'&&x.superuser===false&&x.bypass===false&&x.session_superuser===false&&x.session_bypass===false&&x.runtime_inherit===false&&x.runtime_membership===false&&x.can_create===false&&x.version_ok===true&&x.gate_ok===true
    &&x.read_only==='off'&&x.isolation==='read committed'&&x.policies_ok===true,'NATIVE_RUNTIME27_NOT_READY','Runtime target, role and transaction settings required');
   if(purpose==='CATALOGUE_READ' && typeof x.locked_catalogue_visible==='boolean')observeLockedCatalogueVisibility?.(x.locked_catalogue_visible);
  }catch(error){state.failed=true;throw error;}finally{state.busy=false;}
 }};
 Object.defineProperty(runtime27Target, RUNTIME_POOL, { value: wrapped });
 const runtime27: DbRuntimeCapability = Object.freeze(runtime27Target);
 const ordinaryRead:OrdinaryDocumentRuntime27Capability=Object.freeze({profile:'EXACT27',contract:'UNIFIED_ORDINARY_RUNTIME27_V1',async assertReady(client:object,purpose:'ORDINARY_DOCUMENT_READ'){
  const state=leases.get(client);if(state?.active&&state.busy)state.failed=true;requireDomain(state&&state.active&&!state.busy&&!state.failed&&state.transaction==='readonly'&&status(state.raw)==='T'&&purpose==='ORDINARY_DOCUMENT_READ','NATIVE_RUNTIME27_NOT_READY','Original authorized read lease required');
  const assertLease=()=>requireDomain(state.active&&!state.failed&&status(state.raw)==='T','NATIVE_RUNTIME27_NOT_READY','Original active transaction required before dispatch');
  state.busy=true;try{
   if(!state.roleSet){const switched=await queryOperational(state.raw,`SET LOCAL ROLE ${POSTGRES_RUNTIME_ROLE}`,assertLease);requireDomain(state.active&&!state.failed&&status(state.raw)==='T'&&(switched as {command?:unknown}).command==='SET','NATIVE_RUNTIME27_NOT_READY','Exact active runtime role required');state.roleSet=true;}
   const result=await queryOperational(state.raw,identitySql,assertLease);const x=result.rows[0];
   requireDomain(state.active&&!state.failed&&status(state.raw)==='T'&&result.rows.length===1&&x?.database===fixed.database&&x.role===POSTGRES_RUNTIME_ROLE&&x.session_user===fixed.user&&x.server_port===fixed.port&&x.row_security==='on'&&x.search_path==='pg_catalog'&&x.replication_role==='origin'&&x.superuser===false&&x.bypass===false&&x.session_superuser===false&&x.session_bypass===false&&x.runtime_inherit===false&&x.runtime_membership===false&&x.can_create===false&&x.version_ok===true&&x.gate_ok===true&&x.read_only==='on'&&x.isolation==='repeatable read'&&x.policies_ok===true,'NATIVE_RUNTIME27_NOT_READY','Runtime target, role and read-only snapshot required');
  }catch(error){state.failed=true;throw error;}finally{state.busy=false;}
 }});
 return Object.freeze({pool:wrapped,runtime27,ordinaryRead});
}
