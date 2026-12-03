import { InventoryPageCheckError } from '../../../adapters/postgres/src/inventory-query-reader.ts';
import test from 'node:test';import assert from 'node:assert/strict';import type {IncomingMessage} from 'node:http';
import Fastify from 'fastify';
import {DIAGNOSTIC_READ_ROUTES,DIAGNOSTIC_ROUTES,createRequestDiagnostic,withRequestDiagnostic,observeInventoryPageCheck,observeSalesDetailMode,observeRequestStage,installRequestDiagnostics,requestDiagnostic} from './request-diagnostics.ts';
test('diagnostic context preserves server ID across asynchronous work and emits only closed error codes',async()=>{
 const context=createRequestDiagnostic({url:'/api/product-management/query?SECRET',method:'POST'} as IncomingMessage);
 await withRequestDiagnostic(context,async()=>{await new Promise(r=>setImmediate(r));observeRequestStage('POOL_ACQUIRE',{code:'PG_POOL_OVERLOADED',message:'SECRET SQL PASSWORD'});observeRequestStage('SERIALIZE');});
 assert.equal(context.errorCode,'PG_POOL_OVERLOADED');assert.equal(context.failureStage,'POOL_ACQUIRE');assert.equal(context.poolRejections,1);assert.ok(!JSON.stringify(context).includes('SECRET'));
 const other=createRequestDiagnostic({url:'/api/private/SECRET',method:'POST'} as IncomingMessage);
 withRequestDiagnostic(other,()=>observeRequestStage('DB_QUERY',{code:'SECRET',message:'SECRET'}));assert.equal(other.routeTemplate,'OTHER');assert.equal(other.errorCode,'UNKNOWN_FAILURE');assert.ok(!JSON.stringify(other).includes('SECRET'));
});
test('Fastify diagnostic hooks retain pool failure stage and no caller request ID',async()=>{
 const app=Fastify({logger:false});installRequestDiagnostics(app);let context:ReturnType<typeof requestDiagnostic>;
 app.post('/product-management/query',async request=>{context=requestDiagnostic(request.raw);observeRequestStage('DB_QUERY',{code:'57014',message:'SECRET'});return {error:{code:'INTERNAL_ERROR',message:'SECRET'}};});
 const response=await app.inject({method:'POST',url:'/product-management/query',headers:{'x-request-id':'SECRET'},payload:{}});
 assert.equal(response.statusCode,200);assert.equal(context?.errorCode,'DB_TIMEOUT');assert.equal(context?.failureStage,'DB_QUERY');assert.equal(context?.stage,'SERIALIZE');assert.ok(!JSON.stringify(context).includes('SECRET'));await app.close();
});
test('known POST read templates are not mislabeled as writes',()=>{
 for(const route of ['/catalogue-settings-read/by-id','/inventory/candidates/query','/sales/detail/query','/sales/references/query','/sales/history/query','/sales/settlement-statistics/query','/transfers/detail/query','/products/basics/query']){
  const context=createRequestDiagnostic({url:'/api'+route+'?PRIVATE',method:'POST'} as IncomingMessage);
  assert.equal(context.routeTemplate,route);assert.equal(context.operation,'READ');
 }
});
test('request rejection indicators do not count propagated error envelopes twice',()=>{
 const context=createRequestDiagnostic({url:'/api/product-management/query',method:'POST'} as IncomingMessage);
 withRequestDiagnostic(context,()=>{for(const stage of ['POOL_ACQUIRE','HANDLER','SERIALIZE'] as const){observeRequestStage(stage,{code:'PG_POOL_OVERLOADED'});observeRequestStage(stage,{code:'CAPACITY_ADMISSION_UNAVAILABLE'});}});
 assert.equal(context.poolRejections,1);assert.equal(context.admissionRejections,1);
});
test('a season read refused by production admission retains its bounded 503 reason', async t => {
 const app = Fastify({logger:false}); t.after(() => app.close());
 installRequestDiagnostics(app); let context: ReturnType<typeof requestDiagnostic>; let handlerCalls = 0;
 app.addHook('onRequest', async (request, reply) => {
  context = requestDiagnostic(request.raw);
  observeRequestStage('AUTHENTICATION',{code:'SERVICE_NOT_READY'},{phase:'A',elapsedMs:3,admission:'STALE'});
  return reply.code(503).send({error:{code:'SERVICE_NOT_READY',message:'PRIVATE_REASON'}});
 });
 app.post('/dictionary-read/seasons/query', async () => { handlerCalls++; return {}; });
 const response = await app.inject({method:'POST',url:'/dictionary-read/seasons/query',payload:{search:'',page:1,pageSize:20}});
 assert.equal(response.statusCode,503);
 assert.equal(handlerCalls,0);
 assert.equal(context?.errorCode,'SERVICE_NOT_READY');
 assert.deepEqual(context?.readFacts,{ms:{A:3},first:'A',admission:'STALE'});
 assert.ok(!response.body.includes('STALE'));
 assert.ok(!JSON.stringify(context).includes('PRIVATE_REASON'));
});


test("inventory application integrity is distinct from SQL failure and survives a later rollback error", () => {
 const context = createRequestDiagnostic({url:'/inventory/query',method:'POST'} as IncomingMessage);
 withRequestDiagnostic(context, () => {
  observeRequestStage('DB_QUERY', undefined, {phase:'IB',elapsedMs:3});
  observeInventoryPageCheck(new InventoryPageCheckError('MISSING_BALANCE_LEDGER','INVENTORY_INTEGRITY_FAILED','PRIVATE_DETAIL'));
  observeRequestStage('DB_QUERY', {code:'40P01',message:'ROLLBACK'}, {phase:'Q',elapsedMs:2});
 });
 assert.equal(context.errorCode,'INVENTORY_PAGE_CHECK_FAILED');
 assert.equal(context.failureStage,'HANDLER');
 assert.deepEqual(context.readFacts,{ms:{IB:3,Q:2},inventoryPageCheck:'MISSING_BALANCE_LEDGER'});
 assert.ok(!JSON.stringify(context).includes('PRIVATE_DETAIL'));
});

test('sales detail retains the fixed request mode, SQL phase and the first timeout without payload', () => {
 const context = createRequestDiagnostic({url:'/sales/detail/query',method:'POST'} as IncomingMessage);
 withRequestDiagnostic(context, () => {
  observeSalesDetailMode('FULL');
  observeRequestStage('DB_QUERY', undefined, {phase:'SH',elapsedMs:3});
  observeRequestStage('DB_QUERY', {code:'57014',message:'PRIVATE SQL'}, {phase:'SO',elapsedMs:5001});
  observeRequestStage('DB_QUERY', {code:'40P01',message:'PRIVATE ROLLBACK'}, {phase:'Q',elapsedMs:2});
 });
 assert.equal(context.errorCode,'DB_TIMEOUT');
 assert.deepEqual(context.readFacts,{ms:{SH:3,SO:5001,Q:2},salesDetailMode:'FULL',first:'SO',state:'57014'});
 assert.ok(!JSON.stringify(context).includes('PRIVATE'));
});

test('diagnostic route registry reflects real auth, maintenance, party, and media endpoints', () => {
  assert.equal(DIAGNOSTIC_ROUTES.has('/auth/password'), true);
  assert.equal(DIAGNOSTIC_ROUTES.has('/auth/change-password'), false);
  assert.equal(DIAGNOSTIC_ROUTES.has('/product-maintenance/commands'), false);
  assert.equal(DIAGNOSTIC_ROUTES.has('/accounts/commands'), false);
  for (const route of [
    '/customers',
    '/suppliers/candidates',
    '/store-settings-read/stores/query',
    '/organization/halls/query',
    '/payment/accounts/detail/query',
    '/current-form/saved-edit-sku-batch-v2/query',
  ]) {
    const context = createRequestDiagnostic({ url: '/api' + route, method: 'POST' } as IncomingMessage);
    assert.equal(context.routeTemplate, route);
    assert.equal(context.operation, 'READ');
  }
  for (const route of ['/auth/password', '/catalogue/categories/commands', '/products/media/uploads', '/sales/prepare-create']) {
    const context = createRequestDiagnostic({ url: '/api' + route, method: 'POST' } as IncomingMessage);
    assert.equal(context.routeTemplate, route);
    assert.equal(context.operation, 'WRITE');
  }
  assert.equal(DIAGNOSTIC_READ_ROUTES.has('/products/media/:productId/:imageId/:revision/:variant'), true);
});
