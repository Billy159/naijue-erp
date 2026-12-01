import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import Image from '@arco-design/web-react/es/Image';
import Popover from '@arco-design/web-react/es/Popover';
import { LatestQuery, type QueryRead } from '../../../../src/loading/latest-query.ts';
import type { ReadScope } from '../../../../src/loading/read-scope.ts';
import type { ProductParameters, ProductImageParameters, ProductBasics, ProductImages, ProductSpecifications, ProductImage, ProductReadOnlyReader, ProductImageSummary } from '../../../../src/inventory/product-contracts.ts';
import { candidatePreviewCss } from './candidate-preview-css.ts';
import { HttpQueryError } from '../../../../src/transport/http-query.ts';
interface Props {productId:string;reader:ProductReadOnlyReader;scope:ReadScope;portal:HTMLElement;interactionOwner?:string;onAccessFailure:(e:HttpQueryError)=>void}
type PreviewPart<T> = {readonly status:'ready';readonly data:T} | {readonly status:'failed';readonly httpStatus:number|null;readonly code:string;readonly ms:number};
type PreviewFacts = readonly [PreviewPart<ProductBasics|null>,PreviewPart<ProductSpecifications|null>];
const isAccessFailure = (error:unknown):error is HttpQueryError => error instanceof HttpQueryError && (error.kind==='forbidden'||error.kind==='unauthenticated');
async function readPreviewPart<T>(read:()=>Promise<T>):Promise<PreviewPart<T>> {
 const started=performance.now();
 try{return {status:'ready',data:await read()};}
 catch(error){
  // Any access failure still cancels the entire preview, including successful siblings.
  if(isAccessFailure(error))throw error;
  return {status:'failed',httpStatus:error instanceof HttpQueryError?error.status:null,
    code:error instanceof HttpQueryError?error.code:'PRODUCT_PREVIEW_READ_FAILED',ms:Math.round(performance.now()-started)};
 }
}
/** Source inventory-select.jsx PreviewPanel. Only the active popup product is read. */
export function ProductCandidatePreview(p:Props){
 const [facts]=useState(()=>new LatestQuery<ProductParameters,PreviewFacts>({scope:p.scope,execute:read=>Promise.all([
  readPreviewPart(()=>p.reader.readProductBasics(read)),
  readPreviewPart(()=>p.reader.readProductSpecifications(read)),
 ])}));
 const [images]=useState(()=>new LatestQuery<ProductParameters,PreviewPart<ProductImages|null>>({scope:p.scope,execute:read=>readPreviewPart(()=>p.reader.readProductImages(read))}));
 const factState=useSyncExternalStore(facts.subscribe,facts.getSnapshot,facts.getSnapshot);
 const imageState=useSyncExternalStore(images.subscribe,images.getSnapshot,images.getSnapshot);
 const mounted=useRef(false),generation=useRef(0);
 const run=async()=>{
  const owner=++generation.current,target={productId:p.productId};
  images.cancel();
  const first=await facts.run(target);
  // Keep the original concurrency cap. An old target, closed popup or denied
  // first wave never starts a media request.
  if(first.status==='success'&&owner===generation.current&&mounted.current&&p.scope.active)await images.run(target);
 };
 useEffect(()=>{let active=true;mounted.current=true;queueMicrotask(()=>{if(active&&mounted.current)void run();});return()=>{
  active=false;mounted.current=false;++generation.current;facts.cancel();images.cancel();
  queueMicrotask(()=>{if(!mounted.current){facts.dispose();images.dispose();}});
 };},[facts,images,p.productId]);
 const accessError=[factState.error,imageState.error].find(isAccessFailure);
 useEffect(()=>{if(accessError&&p.scope.active){p.scope.dispose();p.onAccessFailure(accessError);}},[accessError,p.scope]);
 const factParts=factState.phase==='success'&&factState.success?.parameters.productId===p.productId?factState.success.data:null;
 const imagePart=imageState.phase==='success'&&imageState.success?.parameters.productId===p.productId?imageState.success.data:null;
 const basic=factParts?.[0].status==='ready'?factParts[0].data:null;
 const specs=factParts?.[1].status==='ready'?factParts[1].data:null;
 const media=imagePart?.status==='ready'?imagePart.data:null;
 const list=media?.images??[];
 const byColor=[...new Map(list.filter(image=>image.role==='COLOR'&&image.colorId).map(image=>[image.colorId,image])).values()];const photos=byColor.length?byColor:list.length?[list.find(image=>image.role==='MAIN')??list[0]!]:[];
 const role=p.scope.identity.role;
 const showSupplier=role==='ADMIN'||role==='WAREHOUSE';
 const fields=[
  ...(basic?[['款号',basic.code],['商品名称',basic.name]]:[]),
  ...(specs||basic&&factParts?.[1].status==='ready'?[['颜色',specs?new Set(specs.colors.map(color=>color.id)).size+' 色':'资料未提供']]:[]),
  ...(basic?[['商品分类',basic.categoryLabel??'资料未提供'],['季节',basic.seasonLabel??'资料未提供']]:[]),
  ...(specs||basic&&factParts?.[1].status==='ready'?[['版型',specs?(specs.fits.map(fit=>fit.label).join('、')||'未设置'):'资料未提供']]:[]),
  ...(basic?[...(showSupplier?[['供应商',basic.supplierLabel??'资料未提供']]:[]),['零售价',basic.retailPrice??'资料未提供'],['厚薄',basic.thickness],['领型 / 裤型',basic.collarPantsType]]:[]),
 ].filter((row):row is [string,string]=>typeof row[1]==='string'&&!!row[1]);
 const failedKinds=['basics','images','specifications'] as const;
 const parts=[factParts?.[0],imagePart,factParts?.[1]] as const;
 const labels={basics:'商品基础资料',images:'商品图片',specifications:'商品规格'};
 const failures=parts.flatMap((part,index)=>part?.status==='failed'?[{...part,kind:failedKinds[index]!}]:[]);
 return <aside className="inv-preview" data-product-candidate-preview><style>{candidatePreviewCss}</style><div className="inv-preview-title">商品资料</div>{accessError||factState.phase==='disposed'?null:factState.phase==='error'?<div className="inv-preview-no-photo" role="alert">商品资料读取失败</div>:!factParts?<div className="inv-preview-no-photo" role="status">正在读取商品资料…</div>:<>
  {failures.length>0&&<div className="inv-preview-no-photo" role="alert">{failures.map((failure,index)=><div key={failure.kind} data-preview-source={failure.kind} data-preview-http-status={failure.httpStatus??undefined} data-preview-error-code={failure.code} data-preview-duration-ms={failure.ms}>
   {labels[failure.kind]}读取失败 {index===failures.length-1&&<button type="button" className="btn ghost" disabled={!imagePart&&imageState.phase!=='error'} onClick={()=>void run()}>重试</button>}
  </div>)}</div>}
  {media?(photos.length?<div className="inv-photo-grid">{photos.map(image=><PreviewPhoto key={image.id} {...p} image={image}/>)}</div>:<div className="inv-preview-no-photo">该商品尚未提供图片</div>):imagePart?.status==='ready'?<div className="inv-preview-no-photo">图片资料尚未取得</div>:!imagePart&&<div className="inv-preview-no-photo" role="status">正在读取商品图片…</div>}
  <div className="inv-preview-info">{fields.map(([name,value])=><div className="inv-preview-field" key={name}><small>{name}</small> {value}</div>)}</div>
 </>}</aside>;
}
function PreviewPhoto(p:Props&{image:ProductImageSummary}){
 const [query]=useState(()=>new LatestQuery<ProductImageParameters,ProductImage>({scope:p.scope,execute:read=>p.reader.readProductImage(read)})),[visible,setVisible]=useState(false),mounted=useRef(false);const state=useSyncExternalStore(query.subscribe,query.getSnapshot,query.getSnapshot);
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;query.cancel();queueMicrotask(()=>{if(!mounted.current)query.dispose();});};},[query]);
 useEffect(()=>{if(visible)void query.run({productId:p.productId,imageId:p.image.id});else query.cancel();},[visible]);
 useEffect(()=>{if(state.phase==='error'&&state.error instanceof HttpQueryError&&(state.error.kind==='forbidden'||state.error.kind==='unauthenticated')){p.onAccessFailure(state.error);p.scope.dispose();}},[state]);
 return <Popover className="inv-photo-zoom" trigger={['hover','focus']} position="right" popupVisible={visible} onVisibleChange={setVisible} getPopupContainer={()=>p.portal} content={<div className="inv-photo-zoom-content" data-sale-picker-owner={p.interactionOwner}>{state.phase==='success'?<Image src={state.success!.data.url} alt={p.image.label+'商品图片放大图'} width={260} height={260} preview={false} tabIndex={-1}/>:<span role={state.phase==='error'?'alert':'status'}>{state.phase==='error'?'图片读取失败':'正在读取图片…'}</span>}<span className="inv-photo-zoom-label">{p.image.label}</span></div>}><div className="inv-photo-item" tabIndex={0} aria-label={'悬停或聚焦查看'+p.image.label+'商品图片'}><span className="inv-photo-tile"><Image src={p.image.thumbnailUrl} alt={p.image.label+'商品图片'} preview={false} tabIndex={-1} lazyload loading="lazy" decoding="async"/></span><span className="inv-photo-label" title={p.image.label}>{p.image.label}</span></div></Popover>;
}
