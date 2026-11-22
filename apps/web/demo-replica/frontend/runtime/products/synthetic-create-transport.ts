import { BARCODE_SCHEMES, generateSkuBarcode } from '../../../../../../packages/application/src/barcode-generation.ts';
import { parseProductMaintenanceCandidates, parseProductMaintenanceCommandV2, parseProductMaintenanceMediaCommandV2 } from '../../../../../../packages/application/src/product-maintenance-validation.ts';
import { checkedProductManagementListPage, parseProductManagementCandidateQuery, parseProductManagementListQuery } from '../../../../../../packages/application/src/product-management-query-validation.ts';
import { parseProductBarcodeQuery } from '../../../../../../packages/application/src/product-details-query-validation.ts';
import type { ProductBarcodeDetails, ProductDefaultScheme } from '../../../../../../packages/application/src/product-details-query-ports.ts';
import type { ProductManagementListItem } from '../../../../../../packages/application/src/product-management-query-ports.ts';
import { partyRequestKey } from '../../../../../../packages/application/src/party-maintenance-validation.ts';
import type { ProductImageChange } from '../../../../../../packages/application/src/product-maintenance-ports.ts';
import type { ProductMaintenanceDetailV2 } from '../../../../src/products/product-editor-contracts.ts';
import { qaColors, qaFits, qaGroups, qaId, qaProducts, qaSchemes, qaSeasons, qaSkus, qaSuppliers } from '../../qa-reference-fixtures.mts';

const managementList='/product-management/query', managementCandidates='/product-management/candidates/query';
const categoryCandidates='/products/maintenance/candidates/query';
const createPath='/products/v2/commands', uploadPath='/products/media/uploads', detailPath='/products/maintenance/v2/detail/query';
const receiptPath=/^\/products\/receipts\/([^/]+)$/;
const readPaths=new Set([detailPath,'/products/basics/query','/products/specifications/query','/products/barcodes/query','/products/prices/query','/products/images/query','/products/image/query']);
const mimeTypes=['image/png','image/jpeg','image/webp'];
const maxImageBytes=8*1024*1024, maxPreviewBytes=32*1024*1024;
const json=(value:unknown,status=200)=>Response.json(value,{status,headers:{'cache-control':'no-store','x-data-source':'SYNTHETIC-PREVIEW-ONLY'}});
const reject=(status:number,code:string)=>json({error:{code,message:'Offline synthetic product request rejected'}},status);
const ref=({id,name}:{id:string;name:string})=>({id,name});
const signatures:Readonly<Record<string,(bytes:Uint8Array)=>boolean>>={
 'image/png':b=>[137,80,78,71,13,10,26,10].every((v,i)=>b[i]===v)&&b.length>=45,
 'image/jpeg':b=>b.length>8&&b[0]===255&&b[1]===216&&b[2]===255&&b.at(-2)===255&&b.at(-1)===217,
 'image/webp':b=>b.length>=20&&[82,73,70,70].every((v,i)=>b[i]===v)&&[87,69,66,80].every((v,i)=>b[8+i]===v),
};
const dataUrl=(mime:string,bytes:Uint8Array)=>{
 let text='';for(let i=0;i<bytes.length;i+=8192)text+=String.fromCharCode(...bytes.subarray(i,i+8192));
 return 'data:'+mime+';base64,'+btoa(text);
};

/** Closed, finite offline CREATE fixture. No global fetch, persistent storage or edits to QA baseline. */
export function createSyntheticProductCreateTransport(
 readCategoryTree:()=>Promise<readonly {id:string;parentId:string|null;name:string}[]>,
 readExisting:(path:string,init:RequestInit)=>Promise<Response>,
) {
 type Stage={id:string;commandKey:string;uploadKey:string;mime:string;bytes:Uint8Array;expiresAt:string;used:boolean};
 type Image={id:string;role:string;colorId:string|null;label:string;thumbnailUrl:string};
 type Result={operationId:string;kind:'PRODUCT';targetId:string;version:1};
 const uploads=new Map<string,Stage>(),products=new Map<string,{detail:ProductMaintenanceDetailV2;images:readonly Image[]}>();
 const receipts=new Map<string,{normalized:string;result:Result;completedAt:string}>();
 let seq=990000,totalBytes=0;
 const id=()=>qaId(++seq);
 const stage=async (init:RequestInit)=>{
  const headers=new Headers(init.headers), mime=headers.get('content-type')??'';
  if(headers.has('x-product-id'))return reject(403,'FORBIDDEN');
  let commandKey:string,uploadKey:string;
  try{commandKey=partyRequestKey(headers.get('x-command-key'));uploadKey=partyRequestKey(headers.get('x-upload-key'));}catch{return reject(400,'INVALID_UPLOAD');}
  if(!mimeTypes.includes(mime))return reject(400,'INVALID_MEDIA_TYPE');
  const body=init.body;
  if(!(body instanceof Blob)||body.size===0)return reject(400,'INVALID_UPLOAD');
  if(body.size>maxImageBytes)return reject(413,'MEDIA_TOO_LARGE');
  const bytes=new Uint8Array(await body.arrayBuffer());init.signal?.throwIfAborted();
  if(!signatures[mime]!(bytes))return reject(400,'INVALID_MEDIA_TYPE');
  if(typeof createImageBitmap==='function'){
   try{const bitmap=await createImageBitmap(body);try{if(bitmap.width<1||bitmap.height<1||bitmap.width*bitmap.height>36_000_000)return reject(400,'INVALID_MEDIA_DIMENSIONS');}finally{bitmap.close();}}
   catch{return reject(400,'INVALID_MEDIA_TYPE');}
  }
  init.signal?.throwIfAborted();
  const existing=[...uploads.values()].find(row=>row.commandKey===commandKey&&row.uploadKey===uploadKey);
  if(existing&&(existing.mime!==mime||existing.bytes.length!==bytes.length||!bytes.every((value,i)=>value===existing.bytes[i])))return reject(409,'IDEMPOTENCY_CONFLICT');
  if(!existing&&totalBytes+bytes.length>maxPreviewBytes)return reject(413,'MEDIA_TOO_LARGE');
  if(existing&&Date.parse(existing.expiresAt)<=Date.now())return reject(409,'UPLOAD_EXPIRED');
  const row=existing??{id:id(),commandKey,uploadKey,mime,bytes,expiresAt:new Date(Date.now()+30*60*1000).toISOString(),used:false};
  if(!existing){uploads.set(row.id,row);totalBytes+=bytes.length;}
  return json({uploadId:row.id,mime:row.mime,byteSize:String(row.bytes.length),expiresAt:row.expiresAt});
 };
 const create=async (body:unknown,signal?:AbortSignal|null)=>{
  let command:ReturnType<typeof parseProductMaintenanceCommandV2>|ReturnType<typeof parseProductMaintenanceMediaCommandV2>;
  try{command=body&&typeof body==='object'&&Object.hasOwn(body,'imageChanges')?parseProductMaintenanceMediaCommandV2(body):parseProductMaintenanceCommandV2(body);}catch{return reject(400,'INVALID_PRODUCT_MAINTENANCE');}
  if(command.action!=='CREATE')return reject(403,'FORBIDDEN');
  const normalized=JSON.stringify(command),old=receipts.get(command.requestKey);
  if(old)return old.normalized===normalized?json(old.result):reject(409,'IDEMPOTENCY_CONFLICT');
  const values=command.values, rows=await readCategoryTree();signal?.throwIfAborted();
  if(qaProducts.some(row=>row.code===values.productCode)||[...products.values()].some(row=>row.detail.values.productCode===values.productCode))return reject(409,'PRODUCT_CODE_CONFLICT');
  const category=rows.find(row=>row.id===values.categoryId), parent=category?.parentId?rows.find(row=>row.id===category.parentId):null;
  const supplier=qaSuppliers.find(row=>row.id===values.supplierId),group=qaGroups.find(row=>row.id===values.sizeGroupId);
  const seasons=qaSeasons.filter(row=>values.seasonIds?.includes(row.id)),scheme=qaSchemes.find(row=>row.id===values.defaultBarcodeSchemeId);
  if(!category||category.parentId&&!parent||!supplier||!group||seasons.length!==values.seasonIds?.length||values.defaultBarcodeSchemeId!==null&&!scheme)return reject(409,'PRODUCT_REFERENCE_UNAVAILABLE');
  if(command.skus.length||command.barcodes.length)return reject(400,'INVALID_PRODUCT_MAINTENANCE');
  const colors=command.skuSelection?.colorIds??[],requestedFits=command.skuSelection?.fitIds??[];
  const expectedA=qaFits.filter(row=>row.enabled&&row.code==='A');
  const fits=requestedFits.length?requestedFits:scheme&&scheme.id!==BARCODE_SCHEMES.y2026&&expectedA.length===1?[expectedA[0]!.id]:[];
  if(colors.some(c=>!qaColors.some(row=>row.id===c&&row.enabled))||fits.some(f=>!qaFits.some(row=>row.id===f&&row.enabled)))return reject(409,'PRODUCT_REFERENCE_UNAVAILABLE');
  if(colors.length*fits.length*group.sizes.length>1000)return reject(400,'INVALID_PRODUCT_MAINTENANCE');
  const changes:readonly ProductImageChange[]='imageChanges' in command?command.imageChanges as readonly ProductImageChange[]:[], selectedUploads=new Set<string>(),colorImages=new Set<string>();
  const imageEntries:{upload:Stage;role:string;colorId:string|null;displayOrder:number}[]=[];
  for(const change of changes){
   if(change.action!=='ADD')return reject(400,'INVALID_PRODUCT_MEDIA_COMMAND');
   const upload=uploads.get(change.uploadId);
   if(!upload||upload.used||upload.commandKey!==command.requestKey||selectedUploads.has(change.uploadId))return reject(409,'MEDIA_SCOPE_MISMATCH');
   if(Date.parse(upload.expiresAt)<=Date.now())return reject(409,'UPLOAD_EXPIRED');
   if(change.colorId!==null&&(!colors.includes(change.colorId)||colorImages.has(change.colorId)))return reject(409,'COLOR_IMAGE_CONFLICT');
   selectedUploads.add(change.uploadId);if(change.colorId!==null)colorImages.add(change.colorId);
   imageEntries.push({upload,role:change.role,colorId:change.colorId,displayOrder:change.displayOrder});
  }
  const result={operationId:id(),kind:'PRODUCT' as const,targetId:id(),version:1 as const};
  const skus=colors.flatMap(colorId=>fits.flatMap(fitId=>group.sizes.map(size=>({id:id(),expectedVersion:1,skuCode:values.productCode+'-'+colorId.slice(-4)+'-'+fitId.slice(-4)+'-'+size.id.slice(-4),colorId,fitId,sizeId:size.id,enabled:true}))));
  const generated=skus.flatMap(sku=>{
   if(!scheme)return [];
   try{const barcode=generateSkuBarcode({schemeId:scheme.id,productSegment:values.systemItemCode,fitCode:qaFits.find(row=>row.id===sku.fitId)?.code??null,colorCode:qaColors.find(row=>row.id===sku.colorId)?.code??null,sizeCode:group.sizes.find(row=>row.id===sku.sizeId)?.code??null});
    return [{id:id(),barcode,colorId:sku.colorId,fitId:sku.fitId,sizeId:sku.sizeId,kind:'MAIN' as const,schemeId:scheme.id,enabled:true}];}catch{return [];}
  });
  const counts=new Map<string,number>();for(const row of generated)counts.set(row.barcode,(counts.get(row.barcode)??0)+1);
  const used=new Set([...qaSkus.map(row=>row.barcode),...[...products.values()].flatMap(row=>row.detail.barcodes.map(barcode=>barcode.barcode))]);
  const barcodes=generated.filter(row=>counts.get(row.barcode)===1&&!used.has(row.barcode));
  const references={categoryPath:(parent?[parent,category]:[category]).map(ref),supplier:{...ref(supplier),enabled:supplier.enabled},seasons:seasons.map(ref),sizeGroup:ref(group),defaultBarcodeScheme:scheme?{...ref(scheme),ruleVersion:scheme.ruleVersion,status:scheme.status}:null};
  const images=imageEntries.sort((a,b)=>a.displayOrder-b.displayOrder).map(({upload,role,colorId})=>({id:id(),role,colorId,label:role,thumbnailUrl:dataUrl(upload.mime,upload.bytes)}));
  products.set(result.targetId,{detail:{productId:result.targetId,version:1,deletedAt:null,values,skus,barcodes,references},images});
  for(const {upload} of imageEntries)upload.used=true;
  receipts.set(command.requestKey,{normalized,result,completedAt:new Date().toISOString()});
  return json(result);
 };
 const fitsFor=(detail:ProductMaintenanceDetailV2)=>qaFits.filter(row=>detail.skus.some(sku=>sku.fitId===row.id)).map(row=>({id:row.id,label:row.name}));
 const matches=(set:readonly string[],v:string|null)=>!set.length||v!==null&&set.includes(v);
 const readManagementList=async (body:unknown,init:RequestInit)=>{
  let q;try{q=parseProductManagementListQuery(body);}catch{return reject(400,'INVALID_PRODUCT_MANAGEMENT_QUERY');}
  const f=q.filter,added:ProductManagementListItem[]=[];
  for(const {detail:d} of products.values()){
   const v=d.values,r=d.references,fits=fitsFor(d);
   if(!matches(f.productIds,d.productId)||!matches(f.categoryIds,v.categoryId)||!matches(f.years,v.year===null?null:String(v.year))
     ||f.seasonIds.length&&!r.seasons.some(row=>f.seasonIds.includes(row.id))||!matches(f.supplierIds,v.supplierId)
     ||f.fitIds.length&&!fits.some(row=>f.fitIds.includes(row.id))||!matches(f.thicknesses,v.thickness)||!matches(f.shapeCodes,v.collarPantsType))continue;
   added.push({id:d.productId,code:v.productCode,name:v.name,categoryLabel:r.categoryPath.at(-1)?.name??null,year:v.year,
    seasonLabel:r.seasons.map(row=>row.name).join('、')||null,supplierLabel:r.supplier?.name??null,fits,thickness:v.thickness,
    retailPrice:v.prices.retail_price,totalStock:null});
  }
  const existing=await readExisting(managementList,init);init.signal?.throwIfAborted();
  if(!existing.ok||!added.length)return existing;
  const base=checkedProductManagementListPage(await existing.json());init.signal?.throwIfAborted();
  const start=(q.page-1)*q.pageSize-base.exactTotal;
  return json({...base,exactTotal:base.exactTotal+added.length,items:[...base.items,...added.slice(Math.max(0,start),Math.max(0,start+q.pageSize))]});
 };
 const readManagementCandidates=(body:unknown)=>{
  let q;try{q=parseProductManagementCandidateQuery(body);}catch{return reject(400,'INVALID_PRODUCT_MANAGEMENT_QUERY');}
  const needle=q.search.trim().toLocaleLowerCase();
  const candidates=[...qaProducts,...[...products.values()].map(({detail:d})=>({id:d.productId,code:d.values.productCode,name:d.values.name,systemCode:d.values.systemItemCode}))];
  const rows=candidates.filter(row=>matches(q.selectedIds,row.id)&&[row.code,row.name,row.systemCode].join(' ').toLocaleLowerCase().includes(needle))
   .map(({id,code,name})=>({id,code,name,label:code+' '+name}));
  return json({page:q.page,pageSize:q.pageSize,exactTotal:rows.length,items:rows.slice((q.page-1)*q.pageSize,q.page*q.pageSize)});
 };
 const readBarcodes=(body:unknown,d:ProductMaintenanceDetailV2)=>{
  let q;try{q=parseProductBarcodeQuery(body);}catch{return reject(400,'INVALID_PRODUCT_DETAILS_QUERY');}
  const group=qaGroups.find(row=>row.id===d.values.sizeGroupId)!;
  const key=(row:{colorId:string;fitId:string;sizeId:string})=>row.colorId+row.fitId+row.sizeId;
  const skus=d.skus.flatMap(sku=>sku.id===null?[]:[{...sku,id:sku.id}]);
  const skusByKey=new Map(skus.map(sku=>[key(sku),sku]));
  const records=new Map<string,ProductBarcodeDetails>();
  for(const barcode of d.barcodes){
   const sku=skusByKey.get(key(barcode));
   if(sku&&barcode.id!==null&&barcode.kind==='MAIN')records.set(sku.id,{...barcode,id:barcode.id,skuId:sku.id,skuCode:sku.skuCode});
  }
  const {productId,version}=d,{page,pageSize}=q,start=(page-1)*pageSize;
  const schemeId=d.values.defaultBarcodeSchemeId,defaultScheme:ProductDefaultScheme=schemeId?{state:'AVAILABLE',schemeId}:{state:'NOT_SET'};
  if(q.view==='SKU'){
   const items=skus.slice(start,start+pageSize).map(sku=>{
    const record=records.get(sku.id),main=record?{id:record.id,barcode:record.barcode,kind:record.kind,schemeId:record.schemeId,enabled:record.enabled}:null;
    return {skuId:sku.id,skuCode:sku.skuCode,skuEnabled:sku.enabled,colorId:sku.colorId,colorLabel:qaColors.find(row=>row.id===sku.colorId)?.name??null,
     fitId:sku.fitId,fitLabel:qaFits.find(row=>row.id===sku.fitId)?.name??null,sizeId:sku.sizeId,sizeLabel:group.sizes.find(row=>row.id===sku.sizeId)?.name??null,
     bindingCount:main?1:0,main,disabledMainCount:0,confirmedOldCount:0,firstConfirmedOld:null};
   });
   return json({kind:'SKU_PAGE',productId,version,page,pageSize,totalSkus:skus.length,defaultScheme,items});
  }
  if(q.skuId&&!skus.some(sku=>sku.id===q.skuId))return reject(404,'PRODUCT_SKU_NOT_FOUND');
  const visible=[...records.values()].filter(row=>!q.skuId||row.skuId===q.skuId);
  return json({productId,version,page,pageSize,total:visible.length,defaultScheme,items:visible.slice(start,start+pageSize),...(q.skuId?{skuId:q.skuId}:{})});
 };
 return {
  handles(path:string,init:RequestInit){
   const method=init.method??'GET';
   if(method==='GET')return receiptPath.test(path);
   if(method!=='POST')return false;
   if(path===createPath||path===uploadPath||path===detailPath)return true;
   if(path===managementList)return products.size>0;
   if(path===managementCandidates){
    try{return products.size>0&&JSON.parse(String(init.body)).kind==='product';}catch{return false;}
   }
   if(path===categoryCandidates){try{return JSON.parse(String(init.body)).kind==='categories';}catch{return false;}}
   if(!readPaths.has(path))return false;
   try{return products.has(JSON.parse(String(init.body)).productId);}catch{return false;}
  },
  async request(path:string,init:RequestInit):Promise<Response|undefined>{
   init.signal?.throwIfAborted();
   if(path===uploadPath)return stage(init);
   const receipt=receiptPath.exec(path);
   if(receipt){let key:string;try{key=decodeURIComponent(receipt[1]!);}catch{return reject(400,'INVALID_HTTP_INPUT');}const entry=receipts.get(key);return entry?json({requestKey:key,action:'CREATE',status:'COMMITTED',completedAt:entry.completedAt,result:entry.result}):reject(404,'RECEIPT_NOT_FOUND');}
   let query:Record<string,string>;try{query=JSON.parse(String(init.body));}catch{return reject(400,'INVALID_HTTP_INPUT');}
   if(path===createPath)return create(query,init.signal);
   if(path===managementList)return readManagementList(query,init);
   if(path===managementCandidates)return readManagementCandidates(query);
   if(path===categoryCandidates){
    let parsed;try{parsed=parseProductMaintenanceCandidates(query);}catch{return reject(400,'INVALID_PRODUCT_MAINTENANCE_CANDIDATES');}
    const needle=parsed.search.toLocaleLowerCase();
    const all=(await readCategoryTree()).filter(row=>row.name.toLocaleLowerCase().includes(needle));init.signal?.throwIfAborted();
    return json({kind:parsed.kind,page:parsed.page,pageSize:parsed.pageSize,total:all.length,items:all.slice((parsed.page-1)*parsed.pageSize,parsed.page*parsed.pageSize).map(row=>({id:row.id,name:row.name,parentId:row.parentId,version:null,code:null}))});
   }
   const row=products.get(query.productId??'');if(!row)return path===detailPath?reject(404,'PRODUCT_NOT_FOUND'):undefined;
   const d=row.detail,v=d.values,r=d.references;
   if(path===detailPath)return json(d);
   if(path==='/products/barcodes/query')return readBarcodes(query,d);
   if(path==='/products/prices/query')return json({productId:d.productId,version:d.version,prices:v.prices});
   if(path==='/products/basics/query')return json({productId:d.productId,code:v.productCode,name:v.name,categoryLabel:r.categoryPath.at(-1)?.name??null,yearLabel:v.year===null?null:String(v.year),seasonLabel:r.seasons.map(x=>x.name).join('、')||null,supplierLabel:r.supplier?.name??null,systemCode:v.systemItemCode,retailPrice:v.prices.retail_price});
   if(path==='/products/specifications/query'){const group=qaGroups.find(row=>row.id===v.sizeGroupId)!;
    return json({productId:d.productId,sizeGroup:{id:group.id,label:group.name},colors:qaColors.filter(row=>d.skus.some(sku=>sku.colorId===row.id)).map(row=>({id:row.id,label:row.name})),fits:qaFits.filter(row=>d.skus.some(sku=>sku.fitId===row.id)).map(row=>({id:row.id,label:row.name})),sizes:group.sizes.map(row=>({id:row.id,label:row.name})),skus:d.skus.map(sku=>({id:sku.id,colorId:sku.colorId,fitId:sku.fitId,sizeId:sku.sizeId}))});}
   if(path==='/products/images/query')return json({productId:d.productId,images:row.images});
   if(path==='/products/image/query'){const image=row.images.find(row=>row.id===query.imageId);return image?json({productId:d.productId,imageId:image.id,url:image.thumbnailUrl}):reject(404,'PRODUCT_IMAGE_NOT_FOUND');}
   return undefined;
  },
 };
}
