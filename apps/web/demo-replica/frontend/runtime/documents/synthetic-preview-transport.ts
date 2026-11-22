import {isCurrentPureReturn} from '../../../../src/sales/sales-return-display.ts';
import {qaReferenceRead,qaHistoryRead,qaHistorySummary,qaHistoryDocuments,qaNativeDocumentHistory,type QaReferenceProfile} from '../../qa-reference-fixtures.mts';
import {compareDocumentCreatedOrder} from './document-created-order.ts';
import {DomainError} from '../../../../../../packages/domain/src/errors.ts';
import {HttpQueryError} from '../../../../src/transport/http-query.ts';
import {entityId} from '../../../../../../packages/domain/src/values.ts';
import {parseSalesListQuery,parseSalesDetailQuery,parseSalesHistoryQuery} from '../../../../../../packages/application/src/sales-query-validation.ts';
import {parseTransferListQuery,parseTransferDetailQuery,parseTransferHistoryQuery} from '../../../../../../packages/application/src/transfer-query-validation.ts';
import {parseOrdinarySalesTotalsQuery,parseOrdinaryTransferTotalsQuery} from '../../../../../../packages/application/src/ordinary-document-query-validation.ts';
import {parseSalesFilterReferenceQuery} from '../../../../../../packages/application/src/sales-reference-query-validation.ts';
import {parseCurrentFormProductQuery,parseCurrentFormSkuBatchQuery,parseCurrentFormBarcodeQuery} from '../../../../../../packages/application/src/current-form-validation.ts';
import {parseDictionaryListQuery,validateDictionaryPage,validateDictionarySizeGroup} from '../../../../../../packages/application/src/dictionary-read-validation.ts';
import {CURRENT_FORM_SAVED_EDIT_SKU_WIRE_FIELDS} from '../../../../../../packages/application/src/current-form-ports.ts';
import type {CurrentFormLineContext,CurrentFormSku,CurrentFormProduct,CurrentFormSavedEditSkuBatchWireV2,CurrentFormSavedEditSkuTupleV2,CurrentFormSavedEditProductTupleV2} from '../../../../../../packages/application/src/current-form-ports.ts';
import {createCurrentFormHttpReader} from '../../../../src/current-form/http-reader.ts';
import {createSalesPreparationHttpClient} from '../../../../src/current-form/sales-create.ts';
import {createTransferPreparationHttpClient} from '../../../../src/current-form/transfer-create.ts';
import {validateSalesCommand} from '../../../../src/sales/commands/validation.ts';
import {validateTransferCommand} from '../../../../src/transfers/commands/validation.ts';
import {salesDetailResponse,salesReferencesResponse} from '../../../../src/sales/response-validation.ts';
import {transferDetailResponse} from '../../../../src/transfers/response-validation.ts';
import type {SalesDetailDto} from '../../../../src/sales/contracts.ts';
import type {TransferDetailDto} from '../../../../src/transfers/contracts.ts';
import {normalSalesResponse,normalTransferResponse,type NormalSalesRow,type NormalTransferRow} from './normal-list-reader.ts';
import {detail as declaredTransferFixture} from '../../../../src/transfers/tests/fixtures.ts';

interface Options{readonly includeSyntheticHistory?:boolean;readonly emptyDocuments?:boolean;readonly dataset?:QaReferenceProfile;readonly syntheticOnly:true;readonly origin:string;readonly existingFetch:(input:string,init:RequestInit)=>Promise<Response>}
const paths=new Set(['/sales/query','/transfers/query','/sales/totals/query','/transfers/totals/query','/sales/detail/query','/transfers/detail/query','/current-form/products/query','/current-form/sku-batch/query','/current-form/saved-edit-sku-batch-v2/query','/current-form/barcode/query','/dictionary-read/size-groups/query','/sales/references/query','/sales/commands','/transfers/commands','/sales/prepare-existing','/transfers/prepare-existing','/sales/history/query','/transfers/history/query','/imported-history/sales/detail/query','/imported-history/transfers/detail/query']);
const json=(value:unknown,status=200)=>new Response(JSON.stringify(value),{status,headers:{'content-type':'application/json','cache-control':'no-store','x-data-source':'SYNTHETIC-DOCUMENT-PREVIEW-ONLY'}});
const unavailable=(code='SYNTHETIC_DOCUMENT_OPERATION_NOT_DECLARED')=>json({error:{code,message:'Finite preview fixture does not provide this operation; no real service or alternative business store was called.'}},501);
class FixtureRejected extends Error{readonly response:Response;constructor(response:Response){super('Original synthetic fixture rejected this operation.');this.response=response;}}
function object(value:unknown):Record<string,unknown>{if(!value||typeof value!=='object'||Array.isArray(value))throw new TypeError('Invalid synthetic document input');return value as Record<string,unknown>;}
function text(value:unknown):string{if(typeof value!=='string')throw new TypeError('Missing declared synthetic text');return value;}
function items(value:unknown):Record<string,unknown>[]{const rows=object(value).items;if(!Array.isArray(rows))throw new TypeError('Missing finite fixture page');return rows.map(object);}
const salesFilter={startDate:null,endDate:null,statuses:[],businessTypes:[],hallIds:[],salespersonIds:[],customerIds:[],warehouseIds:[],number:null};
function exactSum(values:readonly (string|null)[]):string|null{let sum=0n;for(const value of values){if(value===null)return null;sum+=BigInt(value);}return sum.toString();}
const transferFilter={startDate:null,endDate:null,statuses:[],fromWarehouseIds:[],toWarehouseIds:[],number:null};

// List and totals are separate reads of the same finite synthetic dataset.
async function ordinaryDocumentReply(query:{page:number;pageSize:number;filter:unknown},rows:readonly (NormalSalesRow|NormalTransferRow)[],totals:Record<string,string|null>,kind:'sales'|'transfers',expectedRevision?:string):Promise<Response>{
 const bytes=new TextEncoder().encode(JSON.stringify([kind,query.filter,rows]));
 const digest=await crypto.subtle.digest('SHA-256',bytes);
 const readRevision=Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('');
 const exactTotal=String(rows.length);
 if(expectedRevision!==undefined){
  if(expectedRevision!==readRevision)return json({error:{code:'DOCUMENT_READ_CHANGED'}},409);
  return json({profile:'ORDINARY_DOCUMENT_TOTALS_V1',readRevision,exactTotal,totals});
 }
 const {page,pageSize}=query;
 return json({profile:'ORDINARY_DOCUMENT_LIST_V1',page,pageSize,exactTotal,readRevision,items:rows.slice((page-1)*pageSize,page*pageSize)});
}

/** C injects this only into its explicit synthetic preview. The original finite
 * fixture remains the sole SAVE/receipt store. No HTTP/network/storage fallback. */
export function createSyntheticDocumentPreviewTransport(options:Options){
 if(options.syntheticOnly!==true||options.origin!=='https://synthetic-management.invalid')throw new TypeError('Original explicit unified synthetic instance required');
 const http={origin:options.origin,basePath:'/api',fetch:options.existingFetch},current=createCurrentFormHttpReader(http);
 const original=declaredTransferFixture();
 // Explicit synthetic product/group binding uses the original fixture catalog,
 // including its complete four members. It is not reconstructed from two SKUs.
 const declaredGroups=original.catalog.sizeGroups.map(group=>({id:group.sizeGroupId,name:group.name,sizes:group.members.map(size=>({id:size.sizeId,name:size.name,displayOrder:size.displayOrder}))}));
 const declaredProductGroups=new Map(original.catalog.skus.map(sku=>[sku.productId,sku.sizeGroupId]));
 const prepared=new Map<string,{fingerprint:string;body:Promise<string>}>();
 const canHandle=(path:string,method:string)=>method==='POST'&&paths.has(path.startsWith('/api/')?path.slice(4):path);
 return Object.freeze({canHandle,async request(input:string|URL,init:RequestInit):Promise<Response>{
  const url=new URL(String(input)),path=url.pathname.slice(4);
  if(url.origin!==options.origin||url.username||url.password||url.search||url.hash||!url.pathname.startsWith('/api/')||!canHandle(path,init.method??'GET'))throw new TypeError('Closed synthetic document preview route');
  const signal=init.signal??new AbortController().signal,active=()=>{if(signal.aborted)throw new DOMException('Synthetic document read aborted','AbortError');};
  const load=async(leaf:string,body:unknown,method='POST')=>{active();const request:RequestInit={...init,method};if(method==='POST')request.body=JSON.stringify(body);else delete request.body;const response=await options.existingFetch(options.origin+'/api'+leaf,request);active();if(!response.ok)throw new FixtureRejected(response);const value:unknown=await response.json();active();return value;};
  const listJson=(value:{readonly items:readonly (NormalSalesRow|NormalTransferRow)[]})=>{const version=new Headers(init.headers).get('x-naijue-document-summary');return json(version==='category-v2'?value:{...value,items:value.items.map(({categorySummary,...legacy})=>{if(version==='category-v1'&&categorySummary){const {categoryCount:_,...v1}=categorySummary;return {...legacy,categorySummary:v1};}return legacy;})});};
  try{
   active();const auth=object(await load('/auth/session',null,'GET')),principal=object(auth.principal);let body:unknown;try{body=JSON.parse(String(init.body));}catch{return json({error:{code:'INVALID_SYNTHETIC_DOCUMENT_JSON'}},400);}
   if(options.dataset&&/^\/imported-history\/(sales|transfers)\/detail\/query$/.test(path)){const kind=path.includes('/sales/')?'sales':'transfers';return json(qaHistoryRead(kind,body as Parameters<typeof qaHistoryRead>[1]));}
   const fixture=options.dataset?qaReferenceRead(path,object(body)):undefined;if(fixture)return fixture;
   const allProducts=async(context:CurrentFormLineContext,reader=current)=>{const result=[];for(let page=1;;page++){const data=await reader.readProducts({context,search:'',page,pageSize:20},signal);result.push(...data.items);if(BigInt(page)*20n>=data.exactTotal)break;}return result;};
   let listProducts:CurrentFormProduct[]=[];
   const allSkus=async(context:CurrentFormLineContext)=>{const result:CurrentFormSku[]=[];for(const product of (listProducts=await allProducts(context)))for(let page=1;;page++){const data=await current.readProductSkus({context,productId:product.id,page,pageSize:20},signal);result.push(...data.items);if(BigInt(page)*20n>=data.exactTotal)break;}return result;};
   const creator=(_header:Record<string,unknown>,names:Record<string,unknown>)=>{if(names.createdByName===null||typeof names.createdByName==='string')return names.createdByName;throw new TypeError('No declared creator fact');};
   const saleDetail=async(id:string):Promise<SalesDetailDto>=>{const value=object(await load('/sales/detail/query',{salesId:id})),document=object(value.document),header=object(document.header),names=object(value.referenceNames);let salespersonName=names.salespersonName;
    if(header.salespersonId!==null&&salespersonName==null){const refs=await current.readSalesReferences({kind:'salesperson',hallId:entityId('hall',text(header.hallId)),search:'',page:1,pageSize:20},signal);salespersonName=refs.items.find(row=>row.id===header.salespersonId)?.name;if(!salespersonName)throw new TypeError('No declared salesperson label');}
    return salesDetailResponse({...value,referenceNames:{...names,createdByName:creator(header,names),responsibleName:header.responsibleStaffId===null?null:names.responsibleName,salespersonName}},{salesId:parseSalesDetailQuery({salesId:id}).salesId});};
   const transferDetail=async(id:string):Promise<TransferDetailDto>=>{const value=object(await load('/transfers/detail/query',{transferId:id})),header=object(object(value.document).header),names=object(value.references);return transferDetailResponse({...value,references:{...names,createdByName:creator(header,names),responsibleName:header.responsibleStaffId===null?null:names.responsibleName}},parseTransferDetailQuery({transferId:id}));};
   const preview=(lines:readonly {skuId:string;snapshot:{productCode:string|null;productName:string|null}}[],skus:readonly CurrentFormSku[])=>{const products=new Map<string,{productId:string|null;productCodeSnapshot:string|null;productNameSnapshot:string|null}>();for(const line of lines){const sku=skus.find(sku=>sku.id===line.skuId);if(!sku)throw new TypeError('Undeclared synthetic product identity');if(!products.has(sku.productId))products.set(sku.productId,{productId:sku.productId,productCodeSnapshot:line.snapshot.productCode,productNameSnapshot:line.snapshot.productName});}return {productCount:String(products.size),items:[...products.values()].slice(0,3),hasMore:products.size>3};};
   const categorySummary=(lines:readonly {skuId:string;quantity:string;isGift?:boolean|null}[],skuMap:ReadonlyMap<string,string>,metric:'QUANTITY'|'PRODUCT_COUNT',limit=3):NonNullable<NormalSalesRow['categorySummary']>=>{
    if(metric==='QUANTITY'&&lines.some(line=>line.isGift===null))return {basis:'UNKNOWN',metric,items:[],hasMore:false,categoryCount:null};
    const groups=new Map<string|null,{categoryId:string|null;categoryName:string|null;value:bigint}>(),seen=new Set<string>();
    for(const line of lines){const quantity=BigInt(line.quantity);if(line.isGift||quantity===0n||(metric==='PRODUCT_COUNT'&&quantity<0n))continue;const productId=skuMap.get(line.skuId);if(!productId)throw new TypeError('Undeclared synthetic category product');if(metric==='PRODUCT_COUNT'&&seen.has(productId))continue;seen.add(productId);const product=listProducts.find(p=>p.id===productId),category=product?.category;const categoryId=category?.label==null?null:category.id,categoryName=category?.label??null;const group=groups.get(categoryId)??{categoryId,categoryName,value:0n};group.value+=metric==='QUANTITY'?quantity:1n;groups.set(categoryId,group);}
    const values=[...groups.values()].filter(x=>x.value!==0n);return {basis:'CURRENT',metric,items:values.slice(0,limit).map(x=>({...x,value:x.value.toString()})),hasMore:values.length>limit,categoryCount:String(values.length)};
   };
   const allListIds=async(kind:'sales'|'transfers')=>{const ids:string[]=[];for(let page=1;;page++){const data=object(await load('/'+kind+'/query',{filter:kind==='sales'?salesFilter:transferFilter,page,pageSize:200}));const rows=items(data);ids.push(...rows.map(row=>text(row.id)));if(!/^\d+$/.test(text(data.exactTotal)))throw new TypeError('Invalid finite total');if(BigInt(page)*200n>=BigInt(text(data.exactTotal)))break;}if(new Set(ids).size!==ids.length)throw new TypeError('Duplicate finite document ID');return ids;};
   if(options.dataset&&options.includeSyntheticHistory!==false&&(path==='/sales/history/query'||path==='/transfers/history/query')){
    const salesHistory=path==='/sales/history/query',kind=salesHistory?'sales':'transfers';
    const q=salesHistory?parseSalesHistoryQuery(body):parseTransferHistoryQuery(body);
    const key='salesId'in q?'salesId':'transferId',id='salesId'in q?q.salesId:q.transferId;
    const rows=options.emptyDocuments?null:qaNativeDocumentHistory(kind,id);
    // A subsequent real SAVE in this finite memory fixture can have a known
    // detail with no declared audit events. Read only; never reconstruct them.
    if(rows===null){
     if(options.emptyDocuments)return json({error:{code:'DOCUMENT_NOT_FOUND'}},404);
     const detail=salesHistory?await saleDetail(id):await transferDetail(id);
     if(detail.stockBasis!=='RUNTIME_LEDGER'||detail.document.header.id!==id)return json({error:{code:'DOCUMENT_NOT_FOUND'}},404);
    }
    active();
    return json({[key]:id,page:q.page,pageSize:q.pageSize,exactTotal:String(rows?.length??0),items:rows?.slice((q.page-1)*q.pageSize,q.page*q.pageSize)??[]});
   }
   if(path==='/sales/detail/query'){const detail=await saleDetail(parseSalesDetailQuery(body).salesId);if(new Headers(init.headers).get('x-naijue-document-summary')!=='category-v2')return json(detail);if(detail.stockBasis==='CUTOFF_HISTORY')return json({...detail,productSummary:{productCount:null,items:[],hasMore:false},categorySummary:{basis:'UNKNOWN',metric:'QUANTITY',categoryCount:null,items:[],hasMore:false}});if(detail.document.header.hallId===null)throw new TypeError('Synthetic runtime sales requires an explicit hall');const skus=await allSkus({kind:'SALES',hallId:detail.document.header.hallId});return json({...detail,productSummary:preview(detail.document.lines,skus),categorySummary:categorySummary(detail.document.lines,new Map(skus.map(s=>[s.id,s.productId])),'QUANTITY',2000)});}
   if(path==='/transfers/detail/query'){const detail=await transferDetail(parseTransferDetailQuery(body).transferId);if(new Headers(init.headers).get('x-naijue-document-summary')!=='category-v2')return json(detail);if(detail.stockBasis==='CUTOFF_HISTORY')return json({...detail,categorySummary:{basis:'UNKNOWN',metric:'PRODUCT_COUNT',categoryCount:null,items:[],hasMore:false}});listProducts=await allProducts({kind:'TRANSFER'});return json({...detail,categorySummary:categorySummary(detail.document.lines,new Map(detail.catalog.skus.map(s=>[s.skuId,s.productId])),'PRODUCT_COUNT',2000)});}
   const ordinary=new Headers(init.headers).get('x-naijue-document-list')==='ordinary-v1';
   const totalsRequest=path.endsWith('/totals/query');
   if(totalsRequest&&!ordinary)return unavailable();
   if(path==='/sales/query'||path==='/sales/totals/query'){
    const requested=totalsRequest?parseOrdinarySalesTotalsQuery(body):undefined;
    const query=requested?{filter:requested.filter,page:1,pageSize:20 as const}:parseSalesListQuery(body),skus=await allSkus({kind:'TRANSFER'}),rows:NormalSalesRow[]=[],created=new Map<string,string|null>();
    for(const id of await allListIds('sales')){const d=await saleDetail(id);if(d.stockBasis!=='RUNTIME_LEDGER')continue;const h=d.document.header,n=d.referenceNames,giftKnown=d.document.lines.every(line=>line.isGift!==null),lines=d.document.lines.filter(line=>line.isGift===false),incoming=lines.reduce((sum,line)=>sum+(BigInt(line.quantity)<0n?-BigInt(line.quantity):0n),0n),outgoing=lines.reduce((sum,line)=>sum+(BigInt(line.quantity)>0n?BigInt(line.quantity):0n),0n);
     created.set(h.id,h.createdAt);
     rows.push({id:h.id,number:h.number,businessType:h.businessType,businessDate:h.businessDate,hallId:h.hallId,salespersonId:h.salespersonId,customerId:h.customerId,warehouseId:h.warehouseId,status:h.status,version:h.version,grossAmount:h.grossAmount,orderDiscount:h.orderDiscount,netDue:h.netDue,responsibleStaffId:h.responsibleStaffId,...n,quantity:giftKnown?(outgoing-incoming).toString():null,incomingQuantity:giftKnown?incoming.toString():null,outgoingQuantity:giftKnown?outgoing.toString():null,updatedAt:h.updatedAt,dataset:'LIVE',batchId:null,documentId:h.id,effectiveVersion:h.version,...(isCurrentPureReturn(d)?{currentPureReturn:true as const}:{}),productSummary:preview(d.document.lines,skus),categorySummary:categorySummary(d.document.lines,new Map(skus.map(s=>[s.id,s.productId])),'QUANTITY')});
    }
    if(!ordinary&&options.dataset&&options.includeSyntheticHistory!==false)rows.push(...qaHistorySummary('sales').map(row=>({...row,categorySummary:{basis:'UNKNOWN',metric:'QUANTITY',items:[],hasMore:false,categoryCount:null}})) as unknown as NormalSalesRow[]);
    if(options.emptyDocuments)rows.length=0;
    const f=query.filter,filtered=rows.filter(row=>(!f.startDate||row.businessDate!>=f.startDate)&&(!f.endDate||row.businessDate!<=f.endDate)&&(!f.number||row.number.toLowerCase().includes(f.number.toLowerCase()))&&(!f.statuses.length||f.statuses.includes(row.status))&&(!f.businessTypes.length||f.businessTypes.includes(row.businessType))&&(!f.hallIds.length||row.hallId!==null&&f.hallIds.includes(row.hallId))&&(!f.customerIds.length||f.customerIds.includes(row.customerId))&&(!f.warehouseIds.length||f.warehouseIds.includes(row.warehouseId))&&(!f.salespersonIds.length||row.salespersonId!==null&&f.salespersonIds.includes(row.salespersonId)));
    const creation=(row:NormalSalesRow)=>row.dataset==='LIVE'?created.get(row.documentId)??null:qaHistoryDocuments.find(entry=>entry.kind==='sales'&&entry.document.batchId===row.batchId&&entry.document.documentId===row.documentId)?.document.createdInstant??null;
    filtered.sort((a,b)=>compareDocumentCreatedOrder({...a,createdAt:creation(a)},{...b,createdAt:creation(b)}));const totals=Object.fromEntries((['quantity','incomingQuantity','outgoingQuantity','grossAmount','orderDiscount','netDue'] as const).map(field=>[field,exactSum(filtered.map(row=>row[field]))]));
    if(ordinary)return ordinaryDocumentReply(query,filtered,totals,'sales',requested?.expectedRevision);
    return listJson(normalSalesResponse({page:query.page,pageSize:query.pageSize,exactTotal:String(filtered.length),items:filtered.slice((query.page-1)*query.pageSize,query.page*query.pageSize),historyCoverage:options.dataset&&options.includeSyntheticHistory!==false?'PUBLISHED_AUTHORIZED':'NOT_PUBLISHED',totals},query));
   }
   if(path==='/transfers/query'||path==='/transfers/totals/query'){
    const requested=totalsRequest?parseOrdinaryTransferTotalsQuery(body):undefined;
    const query=requested?{filter:requested.filter,page:1,pageSize:20 as const}:parseTransferListQuery(body),rows:NormalTransferRow[]=[];listProducts=await allProducts({kind:'TRANSFER'});
    for(const id of await allListIds('transfers')){const d=await transferDetail(id);if(d.stockBasis!=='RUNTIME_LEDGER')continue;const h=d.document.header,n=d.references,known=new Map(d.catalog.skus.map(sku=>[sku.skuId,sku]));const products=new Map<string,{productId:string;productCodeSnapshot:string|null;productNameSnapshot:string|null}>();for(const line of d.document.lines){const sku=known.get(line.skuId);if(!sku)throw new TypeError('Undeclared original transfer product');if(!products.has(sku.productId))products.set(sku.productId,{productId:sku.productId,productCodeSnapshot:line.snapshot.productCode,productNameSnapshot:line.snapshot.productName});}
     rows.push({id:h.id,number:h.number,businessDate:h.businessDate,fromWarehouseId:h.fromWarehouseId,toWarehouseId:h.toWarehouseId,status:h.status,version:h.version,createdByAccountId:h.createdByAccountId,createdAt:h.createdAt,updatedAt:h.updatedAt,responsibleStaffId:h.responsibleStaffId,...n,totalQuantity:d.document.lines.reduce((sum,line)=>sum+BigInt(line.quantity),0n).toString(),dataset:'LIVE',batchId:null,documentId:h.id,effectiveVersion:h.version,productSummary:{productCount:String(products.size),items:[...products.values()].slice(0,3),hasMore:products.size>3},categorySummary:categorySummary(d.document.lines,new Map(d.catalog.skus.map(s=>[s.skuId,s.productId])),'PRODUCT_COUNT')});
    }
    if(!ordinary&&options.dataset&&options.includeSyntheticHistory!==false)rows.push(...qaHistorySummary('transfers').map(row=>({...row,categorySummary:{basis:'UNKNOWN',metric:'PRODUCT_COUNT',items:[],hasMore:false,categoryCount:null}})) as unknown as NormalTransferRow[]);
    if(options.emptyDocuments)rows.length=0;
    const f=query.filter,filtered=rows.filter(row=>(!f.startDate||row.businessDate!>=f.startDate)&&(!f.endDate||row.businessDate!<=f.endDate)&&(!f.number||row.number.toLowerCase().includes(f.number.toLowerCase()))&&(!f.statuses.length||f.statuses.includes(row.status))&&(!f.fromWarehouseIds.length||f.fromWarehouseIds.includes(row.fromWarehouseId))&&(!f.toWarehouseIds.length||f.toWarehouseIds.includes(row.toWarehouseId)));
    const creation=(row:NormalTransferRow)=>row.dataset==='LIVE'?row.createdAt:qaHistoryDocuments.find(entry=>entry.kind==='transfers'&&entry.document.batchId===row.batchId&&entry.document.documentId===row.documentId)?.document.createdInstant??null;
    filtered.sort((a,b)=>compareDocumentCreatedOrder({...a,createdAt:creation(a)},{...b,createdAt:creation(b)}));
    const totals={totalQuantity:exactSum(filtered.map(row=>row.totalQuantity))};
    if(ordinary)return ordinaryDocumentReply(query,filtered,totals,'transfers',requested?.expectedRevision);
    return listJson(normalTransferResponse({page:query.page,pageSize:query.pageSize,exactTotal:String(filtered.length),items:filtered.slice((query.page-1)*query.pageSize,query.page*query.pageSize),historyCoverage:options.dataset&&options.includeSyntheticHistory!==false?'PUBLISHED_AUTHORIZED':'NOT_PUBLISHED',totals},query));
   }
   if(path==='/current-form/products/query'){
    const q=parseCurrentFormProductQuery(body),data=await current.readProducts(q,signal),skus=await allSkus(q.context);return json({...data,exactTotal:data.exactTotal.toString(),items:data.items.map(product=>{const group=declaredProductGroups.get(product.id);return group&&skus.filter(sku=>sku.productId===product.id).every(sku=>sku.sizeGroupId===group)?{...product,sizeGroupId:group}:product;})});
   }
   if(path==='/current-form/barcode/query'){parseCurrentFormBarcodeQuery(body);return unavailable('SYNTHETIC_BARCODE_BINDINGS_NOT_DECLARED');}
   if(path==='/current-form/sku-batch/query'){const q=parseCurrentFormSkuBatchQuery(body),skus=await allSkus(q.context),result=q.skuIds.map(id=>skus.find(sku=>sku.id===id));if(result.some(row=>!row))return unavailable('SYNTHETIC_SKU_ID_NOT_DECLARED');return json(result);}
   if(path==='/current-form/saved-edit-sku-batch-v2/query'){
    const q=parseCurrentFormSkuBatchQuery(body),result:CurrentFormSku[]=[];let skus:readonly CurrentFormSku[];
    if(options.dataset){
     // The QA legacy batch is a direct finite exact-ID projection, not a whole
     // catalog SKU scan. Decode that original response with the unchanged SDK.
     const exact=createCurrentFormHttpReader({...http,fetch:async(input,request)=>{
      const url=new URL(input),leaf=url.pathname.slice(4);if(url.origin!==options.origin||request.method!=='POST'||!['/current-form/sku-batch/query','/current-form/products/query'].includes(leaf))throw new TypeError('Closed original QA read projection');
      const legacy=qaReferenceRead(leaf,object(JSON.parse(String(request.body))));if(!legacy)throw new TypeError('Original QA read not declared');return legacy;
     }});
     result.push(...await exact.readSkuBatch(q,signal));listProducts=await allProducts(q.context,exact);skus=result;
    }else{
     skus=await allSkus(q.context);for(const id of q.skuIds){const sku=skus.find(row=>row.id===id);if(!sku)return unavailable('SYNTHETIC_SKU_ID_NOT_DECLARED');result.push(sku);}
    }
    const products:CurrentFormSavedEditProductTupleV2[]=[...new Set(result.map(sku=>sku.productId))].map(productId=>{
     const product=listProducts.find(row=>row.id===productId);if(!product)return [productId,'UNAVAILABLE'] as const;
     const siblings=skus.filter(sku=>sku.productId===productId);
     if(siblings.some(sku=>sku.productCode!==product.code||sku.productName!==product.name))throw new TypeError('Conflicting original synthetic product facts');
     // Same explicit product/group projection as the original products/query
     // branch. A SKU group alone never admits a product or fills an unknown group.
     const declared=declaredProductGroups.get(productId),group=declared&&siblings.every(sku=>sku.sizeGroupId===declared)?declared:product.sizeGroupId;
     if(group&&siblings.some(sku=>sku.sizeGroupId!==group))throw new TypeError('Conflicting original synthetic product group');
     return group?[productId,'ELIGIBLE',group] as const:[productId,'UNAVAILABLE'] as const;
    });
    const wire:CurrentFormSavedEditSkuBatchWireV2={version:2,skus:result.map(sku=>CURRENT_FORM_SAVED_EDIT_SKU_WIRE_FIELDS.map(key=>sku[key]) as unknown as CurrentFormSavedEditSkuTupleV2),products};
    active();return json(wire);
   }
   if(path==='/dictionary-read/size-groups/query'){
    const q=parseDictionaryListQuery(body),all=[];for(let page=1;;page++){const query={search:'',page,pageSize:100 as const},data=validateDictionaryPage(await load(path,query),query,validateDictionarySizeGroup);all.push(...data.items);if(page*100>=data.total)break;}
    for(const group of declaredGroups){const existing=all.find(row=>row.id===group.id);if(existing&&JSON.stringify(existing)!==JSON.stringify(group))return unavailable('SYNTHETIC_GROUP_ID_CONFLICT');if(!existing)all.push(group);}const filtered=all.filter(group=>group.name.toLowerCase().includes(q.search.toLowerCase()));return json(validateDictionaryPage({page:q.page,pageSize:q.pageSize,total:filtered.length,items:filtered.slice((q.page-1)*q.pageSize,q.page*q.pageSize)},q,validateDictionarySizeGroup));
   }
   if(path==='/sales/references/query'){
    const q=parseSalesFilterReferenceQuery(body),all=new Map<string,string>();
    if(q.kind==='hall'||q.kind==='salesperson')for(let page=1;;page++){const data=await current.readSalesReferences({kind:q.kind,hallId:null,search:q.search,page,pageSize:20},signal);for(const row of data.items)all.set(row.id,row.name);if(BigInt(page)*20n>=data.exactTotal)break;}
    else {const halls=[];for(let page=1;;page++){const data=await current.readSalesReferences({kind:'hall',hallId:null,search:'',page,pageSize:20},signal);halls.push(...data.items);if(BigInt(page)*20n>=data.exactTotal)break;}for(const hall of halls)for(let page=1;;page++){const data=await current.readSalesReferences({kind:q.kind,hallId:entityId('hall',hall.id),search:q.search,page,pageSize:20},signal);for(const row of data.items){if(all.has(row.id)&&all.get(row.id)!==row.name)throw new TypeError('Conflicting native fixture reference');all.set(row.id,row.name);}if(BigInt(page)*20n>=data.exactTotal)break;}}
    const filtered=[...all].map(([id,label])=>({id,label})).filter(row=>row.label.toLowerCase().includes(q.search.toLowerCase()));return json(salesReferencesResponse({page:q.page,exactTotal:String(filtered.length),items:filtered.slice((q.page-1)*q.pageSize,q.page*q.pageSize)},q));
   }
   if(path==='/sales/commands'||path==='/transfers/commands'){
    const kind=path.startsWith('/sales/')?'sales':'transfers',command=kind==='sales'?validateSalesCommand(body):validateTransferCommand(body);
    if(command.action!=='SAVE'||command.expectedVersion!==null)return unavailable('SYNTHETIC_EXISTING_CAS_OR_STATUS_NOT_IMPLEMENTED');
    if(!('proposal'in command))return options.existingFetch(String(url),init);
    const proposal=command.proposal;if((kind!=='transfers'||!options.dataset)&&'responsibleStaffId'in proposal&&proposal.responsibleStaffId!==undefined)return unavailable('SYNTHETIC_RESPONSIBLE_SAVE_NOT_IMPLEMENTED');
    const key=kind+':'+command.requestKey,fingerprint=JSON.stringify(command),prior=prepared.get(key);if(prior&&prior.fingerprint!==fingerprint)return json({error:{code:'SYNTHETIC_REQUEST_KEY_REUSED'}},409);
    if(!prior){const entry={fingerprint,body:(async()=>{const skus=await allSkus({kind:'TRANSFER'}),resolve=(selection:typeof proposal.lines[number])=>{if('skuId'in selection){if(!skus.some(sku=>sku.id===selection.skuId))throw new TypeError('Undeclared exact synthetic SKU');return selection.skuId;}const spec=selection.spec,matches=skus.filter(sku=>sku.productId===spec.productId&&sku.colorId===spec.colorId&&sku.fitId===spec.fitId&&sku.sizeId===spec.sizeId);if(matches.length!==1)throw new TypeError('Synthetic fixture cannot create or guess a SKU');return matches[0]!.id;};
      if(kind==='transfers'){const original=validateTransferCommand(body);if(original.action!=='SAVE'||!('proposal'in original))throw new TypeError('Wrong transfer preview command');const {transferId,lines,...header}=original.proposal;if(transferId!==null||lines.some(line=>line.existingLineId!==null))throw new TypeError('Existing preview target not supported');const draft=await createTransferPreparationHttpClient(http).prepareCreate({...header,lines:lines.map(line=>({skuId:resolve(line),quantity:line.quantity}))},signal);return JSON.stringify({action:'SAVE',requestKey:command.requestKey,expectedVersion:null,draft});}
      const original=validateSalesCommand(body);if(original.action!=='SAVE'||!('proposal'in original))throw new TypeError('Wrong sales preview command');const {salesId,lines,settlements,...header}=original.proposal;if(salesId!==null||header.hallId===null||lines.some(line=>line.existingLineId!==null)||settlements.some(row=>row.existingSettlementId!==null))throw new TypeError('Existing preview target not supported');const draft=await createSalesPreparationHttpClient(http).prepareCreate({...header,hallId:header.hallId,lines:lines.map(line=>{if(line.pricingRule===null||line.isGift===null||line.zeroConfirmed===null)throw new TypeError('New synthetic sale requires explicit pricing');return {skuId:resolve(line),quantity:line.quantity,dealPrice:line.dealPrice,pricingRule:line.pricingRule,discountTenths:line.discountTenths,isGift:line.isGift,zeroConfirmed:line.zeroConfirmed};}),settlements:settlements.map(({existingSettlementId,...row})=>{if(row.paymentMethodId===null)throw new TypeError('New synthetic sale requires an explicit payment method');return {...row,paymentMethodId:row.paymentMethodId};})},signal);return JSON.stringify({action:'SAVE',requestKey:command.requestKey,expectedVersion:null,draft});
     })()};prepared.set(key,entry);void entry.body.catch(()=>{if(prepared.get(key)===entry)prepared.delete(key);});}
    const translated=await prepared.get(key)!.body;active();return options.existingFetch(String(url),{...init,body:translated});
   }
   return unavailable();
  }catch(error){if(error instanceof FixtureRejected)return error.response;if(signal.aborted)throw new DOMException('Synthetic document operation aborted','AbortError');if(error instanceof HttpQueryError){if(error.status!==null)return json({error:{code:error.code,message:'Original finite synthetic provider rejected this read.'}},error.status);throw error;}if(error instanceof DomainError)return json({error:{code:error.code,message:'Original document contract rejected this preview input.'}},400);if(error instanceof TypeError)return unavailable('SYNTHETIC_DOCUMENT_INPUT_OR_FACTS_UNAVAILABLE');throw error;}
 }});
}
