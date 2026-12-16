import { historicalHallFields } from '../sales/historical-hall.ts';
import type { SalesUnifiedListPage, SalesUnifiedSummary, DocumentListIdentity } from '../../../../packages/application/src/sales-query-ports.ts';
import type { TransferUnifiedListPage, TransferUnifiedSummary } from '../../../../packages/application/src/transfer-query-ports.ts';
import { parseSalesListQuery } from '../../../../packages/application/src/sales-query-validation.ts';
import { parseTransferListQuery } from '../../../../packages/application/src/transfer-query-validation.ts';
import { entityId, type EntityKind } from '../../../../packages/domain/src/values.ts';
import { salesListResponse } from '../sales/response-validation.ts';
import { transferListResponse, transferDetailResponse } from '../transfers/response-validation.ts';
import type { SalesListQuery } from '../sales/contracts.ts';
import type { TransferListQuery } from '../transfers/contracts.ts';
import { createHttpJsonQuery, type HttpQueryOptions } from '../transport/http-query.ts';
import type { QueryRead } from '../loading/latest-query.ts';
type Wire<T> = T extends bigint ? string : T extends string|number|boolean|null ? T : T extends readonly (infer V)[] ? readonly Wire<V>[] : T extends object ? {readonly [K in keyof T]:Wire<T[K]>} : T;
export type NormalSalesPage=Wire<SalesUnifiedListPage>;
export type NormalSalesRow=Wire<SalesUnifiedSummary> & {readonly currentPureReturn?: true; readonly draftApprovalFlags?: readonly DraftApprovalFlag[]};
export type NormalTransferPage=Wire<TransferUnifiedListPage>;
export type NormalTransferRow=Wire<TransferUnifiedSummary> & {readonly draftApprovalFlags?: readonly DraftApprovalFlag[]};
const identityFields=['dataset','batchId','documentId','effectiveVersion','productSummary'];
const salesFields=['id','number','businessType','businessDate','hallId','salespersonId','customerId','warehouseId','status','version','grossAmount','orderDiscount','netDue','responsibleStaffId','hallName','warehouseName','customerName','salespersonName','responsibleName','createdByName','quantity','incomingQuantity','outgoingQuantity','updatedAt'];
const transferFields=['id','number','businessDate','fromWarehouseId','toWarehouseId','status','version','createdByAccountId','createdAt','updatedAt','responsibleStaffId','fromWarehouseName','toWarehouseName','fromHallName','toHallName','createdByName','approvedByName','responsibleName','totalQuantity'];
const salesTotals=['quantity','incomingQuantity','outgoingQuantity','grossAmount','orderDiscount','netDue'];
const transferTotals=['totalQuantity'];
function invalid():never{throw new TypeError('Invalid exact26 normal document list.');}
function record(value:unknown,fields:readonly string[]):Record<string,unknown>{if(!value||typeof value!=='object'||Array.isArray(value)||Object.getPrototypeOf(value)!==Object.prototype)invalid();const row=value as Record<string,unknown>;if(Object.keys(row).length!==fields.length||fields.some(key=>!Object.hasOwn(row,key)))invalid();return row;}
function text(value:unknown):asserts value is string{if(typeof value!=='string')invalid();}
function nullableText(value:unknown){if(value!==null)text(value);}
function uuid(value:unknown):asserts value is string{text(value);if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value))invalid();}
function id(kind:EntityKind,value:unknown){text(value);entityId(kind,value);}
function nullableId(kind:EntityKind,value:unknown){if(value!==null)id(kind,value);}
function integer(value:unknown){if(typeof value!=='number'||!Number.isSafeInteger(value)||value<1)invalid();}
function exact(value:unknown,unsigned=false):asserts value is string{text(value);if(value.length>100||!(unsigned?/^(?:0|[1-9]\d*)$/:/^(?:0|[1-9]\d*|-[1-9]\d*)$/).test(value))invalid();}
function nullableExact(value:unknown,unsigned=false){if(value!==null)exact(value,unsigned);}
function products(value:unknown){const row=record(value,['productCount','items','hasMore']);nullableExact(row.productCount,true);if(!Array.isArray(row.items)||row.items.length>3||typeof row.hasMore!=='boolean')invalid();const ids=new Set<string>();for(const item of row.items){const product=record(item,['productId','productCodeSnapshot','productNameSnapshot']);nullableId('product',product.productId);nullableText(product.productCodeSnapshot);nullableText(product.productNameSnapshot);if(product.productId!==null){text(product.productId);if(ids.has(product.productId))invalid();ids.add(product.productId);}}if(row.productCount!==null){exact(row.productCount,true);if(BigInt(row.productCount)<BigInt(row.items.length)||row.hasMore!==(BigInt(row.productCount)>BigInt(row.items.length)))invalid();}}
function categories(value:unknown,requiredBasis:'CURRENT'|'UNKNOWN'|undefined,metric:'QUANTITY'|'PRODUCT_COUNT',limit=3){
 const hasCount=!!value&&typeof value==='object'&&Object.hasOwn(value,'categoryCount');const row=record(value,['basis','metric','items','hasMore',...(hasCount?['categoryCount']:[])]);
 if((row.basis!=='CURRENT'&&row.basis!=='UNKNOWN')||(requiredBasis!==undefined&&row.basis!==requiredBasis)||row.metric!==metric||!Array.isArray(row.items)||row.items.length>limit||typeof row.hasMore!=='boolean')invalid();
 if(row.basis==='UNKNOWN'&&(row.items.length!==0||row.hasMore))invalid();
 if(hasCount){if(row.basis==='UNKNOWN'){if(row.categoryCount!==null)invalid();}else{exact(row.categoryCount,true);const count=BigInt(row.categoryCount);if(BigInt(row.items.length)!==(count>BigInt(limit)?BigInt(limit):count)||row.hasMore!==(count>BigInt(row.items.length)))invalid();}}
 const seen=new Set<unknown>();for(const item of row.items){const entry=record(item,['categoryId','categoryName','value']);nullableId('category',entry.categoryId);nullableText(entry.categoryName);if((entry.categoryId===null)!==(entry.categoryName===null)||seen.has(entry.categoryId))invalid();seen.add(entry.categoryId);exact(entry.value,metric==='PRODUCT_COUNT');if(BigInt(entry.value)===0n)invalid();}
}
function categoryFields(value:unknown,metric:'QUANTITY'|'PRODUCT_COUNT',ordinary=false):string[]{
 if(!value||typeof value!=='object'||!Object.hasOwn(value,'categorySummary'))return [];
 const row=value as Record<string,unknown>;
 const unknownQuantity=metric==='QUANTITY'&&row.quantity===null&&row.incomingQuantity===null&&row.outgoingQuantity===null;
 const requiredBasis=row.dataset==='HISTORY'||unknownQuantity?'UNKNOWN':ordinary?undefined:'CURRENT';
 categories(row.categorySummary,requiredBasis,metric);
 return ['categorySummary'];
}
export function documentRowKey(row:Pick<DocumentListIdentity,'dataset'|'batchId'|'documentId'|'effectiveVersion'>):string{return JSON.stringify([row.dataset,row.batchId,row.documentId,row.effectiveVersion]);}
function identity(row:Record<string,unknown>){if(row.dataset!=='LIVE'&&row.dataset!=='HISTORY')invalid();uuid(row.documentId);integer(row.effectiveVersion);if(row.documentId!==row.id||row.effectiveVersion!==row.version)invalid();if(row.dataset==='LIVE'){if(row.batchId!==null)invalid();}else uuid(row.batchId);products(row.productSummary);return JSON.stringify([row.dataset,row.batchId,row.documentId,row.effectiveVersion]);}
function returnDisplayFields(value:unknown):string[]{
 if(!value||typeof value!=='object'||!Object.hasOwn(value,'currentPureReturn'))return [];
 const row=value as Record<string,unknown>;
 if(row.currentPureReturn!==true||row.businessType!=='RETURN'||row.dataset!=='LIVE'||row.outgoingQuantity!==null&&row.outgoingQuantity!=='0')invalid();
 return ['currentPureReturn'];
}
function salesQuantities(row:Record<string,unknown>){for(const field of ['quantity','incomingQuantity','outgoingQuantity'])nullableExact(row[field],field!=='quantity');const values=[row.quantity,row.incomingQuantity,row.outgoingQuantity];if(values.some(value=>value===null)){if(!values.every(value=>value===null))invalid();}else if(BigInt(String(row.quantity))!==BigInt(String(row.outgoingQuantity))-BigInt(String(row.incomingQuantity)))invalid();}
function nativeFields(row:Record<string,unknown>,keys:readonly string[]){return Object.fromEntries(keys.map(key=>[key,row[key]]));}
function transferCategoryReader(http: ReturnType<typeof createHttpJsonQuery>, currentListCategories?: true) {
 return (read:QueryRead<{transferId:string}>)=>{
  const p={transferId:entityId('transfer',read.parameters.transferId)};
  return http.post('/transfers/detail/query',p,read.signal,value=>{
   const detail=transferDetailResponse(value,p,currentListCategories);
   return {documentId:detail.document.header.id,effectiveVersion:detail.document.header.version,summary:detail.categorySummary};
  });
 };
}

import type { DraftApprovalFlag, OrdinaryDocumentPage, OrdinarySalesSummary, OrdinaryTransferSummary, OrdinaryDocumentTotals, OrdinarySalesTotals, OrdinarySalesTotalsQuery, OrdinaryTransferTotals, OrdinaryTransferTotalsQuery } from '../../../../packages/application/src/ordinary-document-query.ts';
import { parseOrdinarySalesTotalsQuery, parseOrdinaryTransferTotalsQuery } from '../../../../packages/application/src/ordinary-document-query.ts';
export type OrdinarySalesPage=Wire<OrdinaryDocumentPage<OrdinarySalesSummary, OrdinarySalesTotals>>;
export type OrdinaryTransferPage=Wire<OrdinaryDocumentPage<OrdinaryTransferSummary, OrdinaryTransferTotals>>;
export type OrdinarySalesTotalsPage=Wire<OrdinaryDocumentTotals<OrdinarySalesTotals>>;
export type OrdinaryTransferTotalsPage=Wire<OrdinaryDocumentTotals<OrdinaryTransferTotals>>;
function readRevision(value:unknown):asserts value is string {if(typeof value!=='string'||!/^[a-f0-9]{64}$/.test(value))invalid();}
function ordinaryPage(value:unknown,p:{page:number;pageSize:number}) {
 const hasDraft=!!value&&typeof value==='object'&&Object.hasOwn(value,'draftCount');
 const hasTotals=!!value&&typeof value==='object'&&Object.hasOwn(value,'totals');
 const row=record(value,['profile','page','pageSize','exactTotal','readRevision','items',...(hasDraft?['draftCount']:[]),...(hasTotals?['totals']:[])]);
 if(row.profile!=='ORDINARY_DOCUMENT_LIST_V1')invalid();readRevision(row.readRevision);
 integer(row.page);integer(row.pageSize);exact(row.exactTotal,true);
 if(hasDraft)exact(row.draftCount,true);
 if(row.page!==p.page||row.pageSize!==p.pageSize||!Array.isArray(row.items))invalid();
 const remaining=BigInt(row.exactTotal)-BigInt(p.page-1)*BigInt(p.pageSize),count=remaining<0n?0n:remaining>BigInt(p.pageSize)?BigInt(p.pageSize):remaining;
 if(BigInt(row.items.length)!==count)invalid();
 for(const item of row.items){if(!item||typeof item!=='object'||item.dataset!=='LIVE'||item.batchId!==null||!Object.hasOwn(item,'categorySummary'))invalid();const summary=item.categorySummary;if(!summary||typeof summary!=='object'||!Object.hasOwn(summary,'categoryCount'))invalid();}
 return row;
}
function currentCategoryFields(value:unknown):string[]{
 if(!value||typeof value!=='object'||!Object.hasOwn(value,'currentCategoryNames'))return [];
 const names=(value as Record<string,unknown>).currentCategoryNames;
 if(!Array.isArray(names)||names.length>3||names.some(name=>typeof name!=='string'||!name.trim())||new Set(names).size!==names.length)invalid();
 return ['currentCategoryNames'];
}
const VALID_DRAFT_APPROVAL_FLAGS=new Set(['BELOW_MINIMUM_PRICE','GIFT_OR_ZERO','INSUFFICIENT_STOCK']);
function draftApprovalFlagFields(value:unknown):string[]{
 if(!value||typeof value!=='object'||!Object.hasOwn(value,'draftApprovalFlags'))return [];
 const flags=(value as Record<string,unknown>).draftApprovalFlags;
 if(!Array.isArray(flags)||flags.length===0||flags.length>3||flags.some(f=>typeof f!=='string'||!VALID_DRAFT_APPROVAL_FLAGS.has(f))||new Set(flags).size!==flags.length)invalid();
 return ['draftApprovalFlags'];
}
export function ordinarySalesResponse(value:unknown,p:Readonly<SalesListQuery>):OrdinarySalesPage {
 const row=ordinaryPage(value,p);
 if(Object.hasOwn(row,'totals')){const tot=record(row.totals,salesTotals);salesQuantities(tot);for(const field of ['grossAmount','orderDiscount','netDue'])exact(tot[field]);}
 const seen=new Set<string>();for(const value of row.items as unknown[]){const item=record(value,[...salesFields,...historicalHallFields(value),...identityFields,...categoryFields(value,'QUANTITY',true),...returnDisplayFields(value),...currentCategoryFields(value),...draftApprovalFlagFields(value)]);const key=identity(item);if(seen.has(key))invalid();seen.add(key);salesListResponse({page:1,pageSize:p.pageSize,exactTotal:'1',items:[nativeFields(item,[...salesFields,...historicalHallFields(item)])]},{...p,page:1});}
 return value as OrdinarySalesPage;
}
export function ordinaryTransferResponse(value:unknown,p:Readonly<TransferListQuery>):OrdinaryTransferPage {
 const row=ordinaryPage(value,p),seen=new Set<string>();
 if(Object.hasOwn(row,'totals')){const tot=record(row.totals,transferTotals);exact(tot.totalQuantity,true);}
 for(const value of row.items as unknown[]){const item=record(value,[...transferFields,...identityFields,...categoryFields(value,'PRODUCT_COUNT',true),...draftApprovalFlagFields(value)]);const key=identity(item);if(seen.has(key))invalid();seen.add(key);transferListResponse({page:1,pageSize:p.pageSize,exactTotal:'1',items:[nativeFields(item,transferFields)]},{...p,page:1});}
 return value as OrdinaryTransferPage;
}
function ordinaryTotals(value:unknown,expectedRevision:string,fields:readonly string[]){readRevision(expectedRevision);const row=record(value,['profile','readRevision','exactTotal','totals']);if(row.profile!=='ORDINARY_DOCUMENT_TOTALS_V1'||row.readRevision!==expectedRevision)invalid();exact(row.exactTotal,true);const totals=record(row.totals,fields);return totals;}
export function ordinarySalesTotalsResponse(value:unknown,expectedRevision:string):OrdinarySalesTotalsPage {const totals=ordinaryTotals(value,expectedRevision,salesTotals);salesQuantities(totals);for(const field of ['grossAmount','orderDiscount','netDue'])exact(totals[field]);return value as OrdinarySalesTotalsPage;}
export function ordinaryTransferTotalsResponse(value:unknown,expectedRevision:string):OrdinaryTransferTotalsPage {const totals=ordinaryTotals(value,expectedRevision,transferTotals);exact(totals.totalQuantity,true);return value as OrdinaryTransferTotalsPage;}
export function createOrdinaryListReader(options:HttpQueryOptions){
 const headersFor=(init:RequestInit)=>{const h=new Headers(init.headers);h.set('x-naijue-document-list','ordinary-v1');h.set('x-naijue-document-summary','category-v2');h.set('x-naijue-sales-return-display','pure-return-v1');h.set('x-naijue-sales-list-categories','current-v1');h.set('x-naijue-document-approval-flags','flags-v1');h.set('x-naijue-document-first-screen','bundle-v1');return h;};
 const http=createHttpJsonQuery({...options,fetch:(input,init)=>options.fetch(input,{...init,headers:headersFor(init)})});
 const listHttp=(id:{readonly accountId:string;readonly sessionRevision:string})=>createHttpJsonQuery({...options,fetch:async(input,init)=>{
  const g=globalThis as {__njRoutePrefetch?:{readonly url:string;readonly body:string;readonly accountId?:string;readonly sessionRevision?:string;readonly promise:Promise<{readonly ok:true;readonly r:Response}|{readonly ok:false;readonly e:unknown}>}};
  const pre=g.__njRoutePrefetch;
  if(pre&&typeof input==='string'&&input.endsWith(pre.url)&&init.body===pre.body){
   delete g.__njRoutePrefetch;
   if(pre.accountId===id.accountId&&pre.sessionRevision===id.sessionRevision){const box=await pre.promise;if(box.ok&&box.r.ok)return box.r;}
  }
  return options.fetch(input,{...init,headers:headersFor(init)});
 }});
 return Object.freeze({
 readTransferCategories: transferCategoryReader(http,true),
 readSales(read:QueryRead<SalesListQuery>){const p=parseSalesListQuery({...read.parameters,filter:{...read.parameters.filter}});return listHttp(read.identity).post('/sales/query',p,read.signal,value=>ordinarySalesResponse(value,p));},
 readTransfers(read:QueryRead<TransferListQuery>){const p=parseTransferListQuery({...read.parameters,filter:{...read.parameters.filter}});return listHttp(read.identity).post('/transfers/query',p,read.signal,value=>ordinaryTransferResponse(value,p));},
 readSalesTotals(read:QueryRead<OrdinarySalesTotalsQuery>){const p=parseOrdinarySalesTotalsQuery({...read.parameters,filter:{...read.parameters.filter}});return http.post('/sales/totals/query',p,read.signal,value=>ordinarySalesTotalsResponse(value,p.expectedRevision));},
 readTransferTotals(read:QueryRead<OrdinaryTransferTotalsQuery>){const p=parseOrdinaryTransferTotalsQuery({...read.parameters,filter:{...read.parameters.filter}});return http.post('/transfers/totals/query',p,read.signal,value=>ordinaryTransferTotalsResponse(value,p.expectedRevision));},
 });
}
