import test from 'node:test';
import assert from 'node:assert/strict';
import {entityId} from '../../../../packages/domain/src/values.ts';
import type {InventoryLedgerFilter,InventoryLedgerQuery} from '../../../../packages/application/src/inventory-ledger-query-contracts.ts';
import {createAuthHttpClient} from '../../src/authentication/http-client.ts';
import {createCurrentFormHttpReader} from '../../src/current-form/http-reader.ts';
import {createInventoryLedgerHttpReader} from '../../src/inventory/ledger-http-reader.ts';
import {createSalesHistoryHttpReader} from '../../src/sales/history-http-reader.ts';
import {createTransferHistoryHttpReader} from '../../src/transfers/history-http-reader.ts';
import {createSyntheticUnifiedTransport} from '../../unified-browser-harness/synthetic-transport.ts';
import {createReplicaPreviewTransport} from './runtime-preview-transport.ts';
import {QA_REFERENCE_PROFILE,qaHalls,qaHistoryDocuments,qaId,qaPrincipal,qaSalesDocuments,qaSkus,qaTransferDocuments,qaWarehouses} from './qa-reference-fixtures.mts';

const signal=()=>new AbortController().signal;
const read=<P>(parameters:P)=>({parameters,signal:signal(),identity:{accountId:qaPrincipal.accountId,sessionRevision:'offline-fixture',permissionRevision:'offline-fixture'},routeInstanceId:'offline-fixture-test',entityId:null});
const httpError=(status:number)=>(error:unknown)=>typeof error==='object'&&error!==null&&'status'in error&&error.status===status;

test('real sales and transfer history readers accept declared native preview audit only',async()=>{
 const {http}=createReplicaPreviewTransport();
 const sales=createSalesHistoryHttpReader(http),transfers=createTransferHistoryHttpReader(http);
 const salesId=entityId('sales',qaSalesDocuments[22]!.document.header.id);
 const transferId=entityId('transfer',qaTransferDocuments[22]!.document.header.id);
 const query={page:1,pageSize:20 as const};
 for(const result of [await sales.readHistory(read({...query,salesId})),await transfers.readHistory(read({...query,transferId}))]){
  assert.equal(result.exactTotal,'2');
  assert.deepEqual(result.items.map(i=>[i.action,i.oldVersion,i.newVersion]),[['APPROVE',1,2],['SAVE',null,1]]);
 }
 const voidId=entityId('sales',qaSalesDocuments[23]!.document.header.id);
 assert.deepEqual((await sales.readHistory(read({...query,salesId:voidId}))).items.map(i=>i.action),['SAVE'],'terminal status is not an invented VOID audit');
 const later=await transfers.readHistory(read({...query,page:2,transferId}));
 assert.equal(later.exactTotal,'2');assert.deepEqual(later.items,[]);
 const imported=entityId('sales',qaHistoryDocuments.find(row=>row.kind==='sales')!.document.documentId);
 await assert.rejects(sales.readHistory(read({...query,salesId:imported})),httpError(404));
 await assert.rejects(createTransferHistoryHttpReader(createReplicaPreviewTransport({emptyDocuments:true}).http).readHistory(read({...query,transferId})),httpError(404));
});

test('actual numbered ledger reader checks exact warehouse/SKU, date, type, source, and body-version marker',async()=>{
 const fixture=createReplicaPreviewTransport(),ledger=createInventoryLedgerHttpReader(fixture.http),doc=qaTransferDocuments[22]!.document;
 const warehouseId=entityId('warehouse',doc.header.fromWarehouseId),skuId=entityId('sku',doc.lines[0]!.skuId);
 const query:InventoryLedgerQuery={warehouseId,skuId,pageSize:20,after:null,page:1,filter:{dateFrom:'2026-10-23',dateTo:'2026-10-23',businessType:'TRANSFER_OUT',source:'qa-db-0023'}};
 const response=await ledger.readLedger(read(query)),row=response.entries[0]!;
 assert.equal(response.filteredTotal,'1');assert.equal(response.sku.id,skuId);assert.equal(response.warehouse.id,warehouseId);
 assert.equal(row.display?.sourceNumber,doc.header.number);
 assert.deepEqual(row.source,{kind:'TRANSFER',transferId:doc.header.id,transferLineId:doc.lines[0]!.id,endpoint:'FROM'});
 assert.equal(row.display?.balanceTransition.state,'UNKNOWN');
 assert.equal(row.display?.balanceTransition.before,null);
 const audit=await createTransferHistoryHttpReader(fixture.http).readHistory(read({transferId:entityId('transfer',doc.header.id),page:1,pageSize:20}));
 assert.equal(row.operationId,audit.items[0]?.operationId);
 for(const mismatch of [{dateFrom:'2026-10-24',dateTo:null},{businessType:'TRANSFER_IN'},{source:'wrong source'}] satisfies Partial<InventoryLedgerFilter>[]){
  assert.equal((await ledger.readLedger(read({...query,filter:{...query.filter!,...mismatch}}))).filteredTotal,'0');
 }
 const opening=qaSkus.find(s=>s.barcode==='550000001721202')!;
 const blankFilter={dateFrom:null,dateTo:null,businessType:null,source:''};
 const seeded=await ledger.readLedger(read({...query,warehouseId:entityId('warehouse',qaWarehouses[0]!.id),skuId:entityId('sku',opening.id),filter:blankFilter}));
 assert.equal(seeded.entries[0]?.eventKind,'CUTOFF_BASELINE');
 assert.deepEqual((await ledger.readLedger(read({...query,warehouseId:entityId('warehouse',qaWarehouses[0]!.id),filter:blankFilter}))).entries,[]);
 await assert.rejects(ledger.readLedger(read({...query,skuId:entityId('sku',qaId(899999))})),httpError(404));
 const posted=await fixture.http.fetch(fixture.http.origin+'/api/inventory/ledger/query',{method:'POST',credentials:'same-origin',body:JSON.stringify(query)});
 assert.equal(posted.status,400,'raw numbered call must negotiate recorded-v1');
 const base=createSyntheticUnifiedTransport(undefined,'standard',QA_REFERENCE_PROFILE);base.authorize();base.setNextReadFailure('unavailable');
 await assert.rejects(createInventoryLedgerHttpReader(base.http).readLedger(read(query)),httpError(503));
});

test('actual auth client logs out through a bodyless 204 and subsequent read is denied',async()=>{
 const fixture=createReplicaPreviewTransport(),auth=createAuthHttpClient(fixture.http);
 assert.equal((await auth.session(signal()))?.accountId,qaPrincipal.accountId);
 await auth.logout(signal());
 await assert.rejects(auth.session(signal()),(error:unknown)=>typeof error==='object'&&error!==null&&'kind'in error&&error.kind==='unauthenticated');
 await assert.rejects(createSalesHistoryHttpReader(fixture.http).readHistory(read({salesId:entityId('sales',qaSalesDocuments[0]!.document.header.id),page:1,pageSize:20})),httpError(401));
});

test('actual ordinary sales finder resolves matching MAIN and CONFIRMED_OLD to exactly one eligible QA product',async()=>{
 const {http}=createReplicaPreviewTransport(),reader=createCurrentFormHttpReader(http);
 const hallId=entityId('hall',qaHalls[0]!.id),warehouseId=entityId('warehouse',qaWarehouses[0]!.id);
 const context={kind:'SALES' as const,hallId},first=qaSkus.find(s=>s.barcode==='550000001506201')!;
 const lookup=(search:string,page=1)=>reader.readProducts({context,search,page,pageSize:20},signal());
 for(const code of [first.barcode,'old-'+first.barcode]){
  const result=await lookup(code);assert.equal(result.exactTotal,1n);assert.equal(result.items[0]?.id,first.productId);
 }
 assert.equal((await lookup('550000001506')).exactTotal,1n,'matching multiple bound SKUs must not duplicate the candidate');
 assert.equal((await lookup('OLD-5')).exactTotal,0n,'short product search does not inspect barcode bindings');
 assert.equal((await lookup(first.barcode,2)).items.length,0);
 assert.equal((await lookup('NOT-A-BARCODE')).exactTotal,0n);
 const bound=await reader.readBarcode({context:{...context,warehouseId},barcode:first.barcode},signal());
 assert.equal(bound.sku?.productId,first.productId);
});
