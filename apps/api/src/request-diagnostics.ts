import type { InventoryPageCheck, InventoryPageCheckError, InventoryPageCoverage, InventoryQueryProgress } from '../../../adapters/postgres/src/inventory-query-reader.ts';
import { AsyncLocalStorage } from 'node:async_hooks';
import type { PostgresDiagnosticSample } from '../../../adapters/postgres/src/bounded-pool.ts';
import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { FastifyInstance } from 'fastify';
const readRoutes = new Set([
  "/products/:productId/chatgpt-images", "/product-chatgpt-images/files/:imageId/:variant",
  "/accounts/detail/query", "/accounts/query",
  "/auth/session",
  "/catalog-bootstrap/query",
  "/catalogue-settings-read/by-id", "/catalogue-settings-read/categories/query", "/catalogue-settings-read/colors/query",
  "/catalogue-settings-read/fits/query",
  "/catalogue/categories/receipts/:requestKey", "/catalogue/colors/receipts/:requestKey", "/catalogue/fits/receipts/:requestKey",
  "/current-form/barcode/query", "/current-form/product-skus/query", "/current-form/products/query",
  "/current-form/sales-references/query", "/current-form/saved-edit-sku-batch-v2/query", "/current-form/sku-batch/query",
  "/current-form/transfer-warehouses/query", "/current-form/warehouse-stock/query",
  "/customers", "/customers/:id", "/customers/candidates", "/customers/receipts/:requestKey",
  "/dictionary-read/barcode-scheme/query", "/dictionary-read/barcode-schemes/query", "/dictionary-read/seasons/query",
  "/dictionary-read/size-groups/query",
  "/dispatch-reference/analysis/list", "/dispatch-reference/analysis/meta", "/dispatch-reference/analysis/product/:productId",
  "/dispatch-reference/list", "/dispatch-reference/meta", "/dispatch-reference/product/:productId/halls",
  "/dispatch-reference/sku-matrix",
  "/finance/categories/query", "/finance/documents/detail/query", "/finance/documents/query", "/finance/references/query",
  "/finance/reports/fund-accounts/query", "/finance/reports/fund-ledger/query", "/finance/reports/fund-ledger/sales-day/query",
  "/finance/reports/party-reconciliation/query", "/finance/reports/party-statement/query", "/finance/reports/profit/query",
  "/inventory/candidates/query", "/inventory/ledger/query", "/inventory/output/query", "/inventory/query",
  "/labels/print-batch/resolve", "/labels/products/search", "/labels/products/workspace", "/labels/size-defaults/query",
  "/labels/templates/:productId/:labelKind/file", "/labels/templates/query",
  "/organization/halls/detail/query", "/organization/halls/query", "/organization/halls/receipts/:requestKey",
  "/organization/warehouses/detail/query", "/organization/warehouses/query", "/organization/warehouses/receipts/:requestKey",
  "/payment/accounts/detail/query", "/payment/accounts/query", "/payment/accounts/receipts/:requestKey",
  "/payment/methods/detail/query", "/payment/methods/query", "/payment/methods/receipts/:requestKey",
  "/payroll/bootstrap", "/payroll/employees/history", "/payroll/employees/query", "/payroll/export/finance",
  "/payroll/export/full", "/payroll/finance-export/preview", "/payroll/hall-sales/query", "/payroll/mall-sheet/history",
  "/payroll/mall-sheet/query", "/payroll/monthly-summary/query", "/payroll/warehouse-sheet/history",
  "/payroll/warehouse-sheet/query",
  "/product-management/candidates/query", "/product-management/query",
  "/products/barcodes/query", "/products/basics/query", "/products/image/query", "/products/images/query",
  "/products/maintenance/candidates/query", "/products/maintenance/images/query", "/products/maintenance/v2/detail/query",
  "/products/media/:productId/:imageId/:revision/:variant", "/products/prices/query", "/products/receipts/:requestKey",
  "/products/specifications/query", "/products/stock-overview/query", "/products/stock/query",
  "/purchases/detail/query", "/purchases/history/query", "/purchases/product-defaults/query", "/purchases/query",
  "/purchases/receipts/:requestKey", "/purchases/responsible-staff/query", "/purchases/totals/query",
  "/purchases/warehouses/query",
  "/replenishment/config", "/replenishment/detail/:id", "/replenishment/list", "/replenishment/product-stock",
  "/replenishment/public/:token/orders", "/replenishment/public/:token/orders/:id", "/replenishment/public/:token/product-stock",
  "/replenishment/public/:token/stores", "/replenishment/public/:token/tracking/:trackingNo", "/replenishment/reminders",
  "/replenishment/stores", "/replenishment/tracking/:trackingNo",
  "/sales/detail/query", "/sales/history/query", "/sales/performance/hall-detail/query", "/sales/performance/query",
  "/sales/performance/wecom/brand-icon.png", "/sales/performance/wecom/preview/query", "/sales/performance/wecom/settings/query",
  "/sales/query", "/sales/receipts/:requestKey", "/sales/references/query", "/sales/totals/query",
  "/settings/audit/query",
  "/staff/detail/query", "/staff/query", "/staff/receipts/:requestKey",
  "/stocktakes/barcode/query", "/stocktakes/book-stock/query", "/stocktakes/detail/query", "/stocktakes/products/query",
  "/stocktakes/query", "/stocktakes/references/query",
  "/store-settings-read/stores/detail/query", "/store-settings-read/stores/query",
  "/store-settings-read/warehouses/detail/query", "/store-settings-read/warehouses/query",
  "/suppliers", "/suppliers/:id", "/suppliers/candidates", "/suppliers/receipts/:requestKey",
  "/transfers/detail/query", "/transfers/history/query", "/transfers/query", "/transfers/receipts/:requestKey",
  "/transfers/totals/query", "/transfers/warehouses/query",
]);
const routes = new Set([
  ...readRoutes,
  '/buying-scout/public-link', '/buying-scout/public/:token/product-images/:source/:imageId/:variant',
  ...['/buying-scout', '/buying-scout/public/:token'].flatMap(prefix =>
    ['/catalog', '/catalog/:productId', '/board', '/suppliers', '/items', '/items/:itemId', '/items/:id',
      '/items/:itemId/photos', '/photos/:id', '/files/:photoId/:variant'].map(route => prefix + route)),
  "/products/:productId/chatgpt-images/:colorId/:role/:slotIndex", "/products/:productId/chatgpt-images/:colorId/batch",
  "/products/:productId/chatgpt-images/:imageId", "/products/:productId/chatgpt-images/colors/:colorId",
  '/auth/login', '/auth/logout', '/auth/password',
  '/catalogue/categories/commands', '/catalogue/colors/commands', '/catalogue/fits/commands',
  '/customers/commands',
  '/dispatch-reference/cancel-pending', '/dispatch-reference/create-transfer',
  '/finance/categories/commands', '/finance/documents/commands',
  '/healthz',
  '/labels/product-overrides/reset', '/labels/product-overrides/save', '/labels/size-defaults/save',
  '/labels/templates/:productId/:labelKind/upload', '/labels/templates/delete',
  '/organization/halls/commands', '/organization/warehouses/commands',
  '/payment/accounts/commands', '/payment/methods/commands',
  '/payroll/employees/save', '/payroll/finance-override/save', '/payroll/global-config/save', '/payroll/mall-sheet/save',
  '/payroll/payment-paid/toggle', '/payroll/payment-override/save', '/payroll/questions/resolve', '/payroll/questions/save',
  '/payroll/store-settings/save', '/payroll/warehouse-sheet/save',
  '/product-color-photos/config', '/product-color-photos/files/:photoId/:variant',
  '/products/:productId/color-photos', '/products/:productId/color-photos/:colorId/:slot',
  '/products/:productId/color-photos/:photoId',
  '/mobile-photos/public/:token/queue', '/mobile-photos/public/:token/products/:productId',
  '/mobile-photos/public/:token/products/:productId/colors/:colorId/:slot', '/mobile-photos/public/:token/photos/:photoId',
  '/mobile-photos/public/:token/files/:photoId/:variant', '/mobile-photos/public/:token/retouched/:imageId/:variant',
  '/products/media/upload-batches', '/products/media/uploads', '/products/v2/commands',
  '/purchases/batch-approve', '/purchases/commands',
  '/readyz',
  '/replenishment/:id/delete', '/replenishment/:id/mark-printed', '/replenishment/:id/revert', '/replenishment/:id/update',
  '/replenishment/:id/withdraw', '/replenishment/create', '/replenishment/public/:token/orders/:id/update',
  '/replenishment/public/:token/orders/:id/withdraw', '/replenishment/ship',
  '/sales/batch-approve', '/sales/commands', '/sales/performance/wecom/push', '/sales/performance/wecom/settings/save',
  '/staff/commands',
  '/stocktakes/commands',
  '/suppliers/commands',
  '/transfers/batch-approve', '/transfers/commands',
]);
export const DIAGNOSTIC_READ_ROUTES: ReadonlySet<string> = readRoutes;
export const DIAGNOSTIC_ROUTES: ReadonlySet<string> = routes;
const codes=new Set(['UNAUTHENTICATED','FORBIDDEN','NOT_FOUND','INTERNAL_ERROR','CAPACITY_ADMISSION_UNAVAILABLE','LOGIN_ADMISSION_BUSY','PASSWORD_WORK_BUSY','PG_POOL_OVERLOADED','PG_POOL_CLOSED','PG_ACQUIRE_TIMEOUT','PG_ACQUIRE_FAILED','PG_CLIENT_CLOSED','PG_QUERY_IN_PROGRESS','PG_QUERY_FAILED','PG_RELEASE_FAILED','SERVICE_NOT_READY','PRODUCT_MANAGEMENT_READ_TIMEOUT','PRODUCT_MANAGEMENT_READ_ABORTED','PRODUCT_MANAGEMENT_STOCK_NOT_READY']);
type DiagnosticStage='HOST_VALIDATION'|'AUTHENTICATION'|'VALIDATION'|'HANDLER'|'POOL_ACQUIRE'|'DB_QUERY'|'SERIALIZE'|'COMPLETE';
const timedRoutes = new Set(['/inventory/query','/sales/detail/query','/transfers/query','/products/basics/query',
 '/products/images/query','/products/specifications/query','/dictionary-read/seasons/query']);
type ReadPhase = PostgresDiagnosticSample['phase']|'A';
const readPhases = new Set<ReadPhase>(['P','Q','IP','IW','IC','IB','IT','DR','TC','TP','TM','A','SD','SH','SP','SL','SS','SO']);
type ReadTiming = Partial<Record<ReadPhase, number>>;
type SalesDetailMode = 'VIEW' | 'EDIT' | 'FULL';
interface FixedReadDiagnostics { ms:ReadTiming; salesDetailMode?:SalesDetailMode; admission?:string; first?:ReadPhase; state?:string; pressure?:PostgresDiagnosticSample['pressure']; inventoryPageCheck?:InventoryPageCheck; inventoryCoverage?:InventoryPageCoverage; inventoryTotalsDispatched?:boolean }
interface RequestDiagnostic { readFacts?:FixedReadDiagnostics;readonly requestId:string;routeTemplate:string;operation:'READ'|'WRITE';stage:DiagnosticStage;errorCode:string|null;failureStage:DiagnosticStage|null;poolRejections:number;admissionRejections:number}
const contexts=new WeakMap<IncomingMessage,RequestDiagnostic>(),local=new AsyncLocalStorage<RequestDiagnostic>();
export function createRequestDiagnostic(request:IncomingMessage,requestId=randomUUID()):RequestDiagnostic{
 const value:RequestDiagnostic={requestId,routeTemplate:'OTHER',operation:request.method==='GET'||request.method==='HEAD'?'READ':'WRITE',stage:'HOST_VALIDATION',errorCode:null,failureStage:null,poolRejections:0,admissionRejections:0};
 const pathname=(request.url??'').split('?',1)[0]!.replace(/^\/api(?=\/|$)/,'')||'/';
 if(routes.has(pathname)){value.routeTemplate=pathname;if(readRoutes.has(pathname))value.operation='READ';}
 contexts.set(request,value);return value;
}
export function requestDiagnostic(request:IncomingMessage){return contexts.get(request);}
export function withRequestDiagnostic<T>(context:RequestDiagnostic,work:()=>T):T{return local.run(context,work);}
export function observeRequestStage(stage:DiagnosticStage,error?:unknown,sample?:PostgresDiagnosticSample|{phase:'A';elapsedMs:number;pressure?:never;admission?:string}):void{
 const context=local.getStore();if(!context)return;
 if(error!==undefined||!sample)context.stage=stage;
 const raw=error&&typeof error==='object'&&Object.hasOwn(error,'code')?(error as {code?:unknown}).code:undefined;
 if(sample&&timedRoutes.has(context.routeTemplate)&&readPhases.has(sample.phase)&&Number.isFinite(sample.elapsedMs)&&sample.elapsedMs>=0){
  const facts=context.readFacts??={ms:{}};
  facts.ms[sample.phase]=Math.min(2147483647,(facts.ms[sample.phase]??0)+Math.round(sample.elapsedMs));
  if(sample.phase==='A'&&sample.admission)facts.admission=sample.admission;
  if(error!==undefined&&!facts.first&&!facts.inventoryPageCheck){
   facts.first=sample.phase;
   if(stage==='DB_QUERY'&&typeof raw==='string'&&/^[0-9A-Z]{5}$/.test(raw))facts.state=raw;
   if(raw==='PG_POOL_OVERLOADED'&&sample.pressure)facts.pressure=sample.pressure;
  }
 }
 if(error!==undefined){
  const code=raw==='57014'?'DB_TIMEOUT':raw==='40P01'?'DB_DEADLOCK':typeof raw==='string'&&codes.has(raw)?raw:'UNKNOWN_FAILURE';
  if(!context.errorCode){context.errorCode=code;context.failureStage=stage;}
  if(code==='PG_POOL_OVERLOADED'||code==='PG_ACQUIRE_TIMEOUT')context.poolRejections=1;
  if(code==='CAPACITY_ADMISSION_UNAVAILABLE'||code==='LOGIN_ADMISSION_BUSY'||code==='PASSWORD_WORK_BUSY')context.admissionRejections=1;
 }
}
export function observeSalesDetailMode(mode: SalesDetailMode): void {
 const context = local.getStore();
 if(context?.routeTemplate !== '/sales/detail/query')return;
 (context.readFacts ??= {ms:{}}).salesDetailMode = mode;
}
const inventoryPageChecks = new Set<InventoryPageCheck>(["KEY_COVERAGE","KEY_IDENTITY","STOCK_PRESENCE","MISSING_BALANCE_PROOF","MISSING_BALANCE_LEDGER","STORED_BALANCE_NO_LEDGER","STORED_BALANCE_VALUE","PAGE_MATRIX"]);
export function observeInventoryPageCheck(error: InventoryPageCheckError): void {
 const context = local.getStore();
 if(context?.routeTemplate !== '/inventory/query' || !inventoryPageChecks.has(error.check))return;
 const facts = context.readFacts ??= {ms:{}};
 facts.inventoryPageCheck ??= error.check;
 if(!context.errorCode){
  context.errorCode = error.code === 'INVENTORY_READ_TOO_LARGE' ? 'INVENTORY_READ_TOO_LARGE' : 'INVENTORY_PAGE_CHECK_FAILED';
  context.failureStage = 'HANDLER';
 }
}
export function observeInventoryQueryProgress(progress: InventoryQueryProgress): void {
 const context = local.getStore();
 if (context?.routeTemplate !== '/inventory/query') return;
 const facts = context.readFacts ??= {ms:{}};
 if (typeof progress === 'boolean') facts.inventoryTotalsDispatched = progress;
 else facts.inventoryCoverage = progress;
}
export function installRequestDiagnostics(app:FastifyInstance):void{
 app.addHook('onRequest',(request,_reply,done)=>{
  const context=requestDiagnostic(request.raw)??createRequestDiagnostic(request.raw);
  const template=request.routeOptions.url;if(template && routes.has(template)){context.routeTemplate=template;if(readRoutes.has(template))context.operation='READ';}
  withRequestDiagnostic(context,()=>{observeRequestStage('AUTHENTICATION');done();});
 });
 app.addHook('preValidation',async()=>{observeRequestStage('VALIDATION');});
 app.addHook('preHandler',async()=>{observeRequestStage('HANDLER');});
 app.addHook('onError',async(_request,_reply,error)=>{observeRequestStage(local.getStore()?.stage??'HANDLER',error);});
 app.addHook('onSend',async(_request,reply,payload)=>{
  if(!local.getStore()?.errorCode&&reply.statusCode>=400&&typeof payload==='string'&&payload.length<=2048)try{const value=JSON.parse(payload);if(value?.error?.code)observeRequestStage(local.getStore()?.stage??'HANDLER',{code:value.error.code});}catch{/* Not an error envelope. */}
  observeRequestStage('SERIALIZE');return payload;
 });
}
