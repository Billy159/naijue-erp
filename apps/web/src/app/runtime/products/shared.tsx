import Upload from '@arco-design/web-react/es/Upload';
import Image from '@arco-design/web-react/es/Image';
import Dropdown from '@arco-design/web-react/es/Dropdown';
import Menu from '@arco-design/web-react/es/Menu';
import Popover from '@arco-design/web-react/es/Popover';
import type { ReplicaSession } from '../common/core.ts';
import { LatestQuery, type ReadScope, type QueryRead } from '../../../loading/index.ts';
import { entityId } from '../../../../../../packages/domain/src/index.ts';
import { createInventoryProductActivation, type InventoryDrawerLeaf } from '../common/core.ts';
import { loadInventoryProductDrawerModule } from '../common/core.ts';
import { singleCss } from '../common/ui.tsx';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { ProductImageSummary, Selection, ProductParameters, ProductImageParameters, ProductBasics, ProductImages, ProductSpecifications, ProductImage, ProductReadOnlyReader } from '../../../inventory/index.ts';
import { HttpQueryError } from '../../../transport/index.ts';
import type { CatalogueMaintenanceCapability } from '../../../product-settings/index.ts';
import type { CatalogueSettingsEntry } from '../../../../../../packages/application/src/settings-read-services.ts';
import { EntryEditor } from '../catalogue/pages.tsx';
import type { CataloguePageOptions } from '../catalogue/pages.tsx';

export const productThicknessOptions = ['薄款', '常规', '厚款'] as const;

export const productCollarOptions = [
  ['01', '圆领'],
  ['02', '中领'],
  ['03', '高领'],
  ['15', '西装领'],
  ['16', '翻领'],
  ['17', '立领'],
  ['18', '立翻领'],
  ['19', '棒球领'],
  ['20', '带帽'],
  ['21', '交叉领'],
] as const;

export const productTrouserOptions = [
  ['22', '正常裤脚'],
  ['23', '裤脚偏小'],
  ['24', '裤脚偏大'],
  ['26', '大版裤'],
  ['27', '小脚裤'],
] as const;

export const productShapeOptions = [...productCollarOptions, ...productTrouserOptions] as const;
export const candidatePreviewCss=`
.inv-preview[data-product-candidate-preview]{box-sizing:border-box;min-width:0;padding:8px 10px;background:var(--ca-surface-subtle);border-radius:var(--ca-radius-card);box-shadow:var(--ca-shadow-float);color:var(--ca-ink)}
.pf-preview>.inv-preview[data-product-candidate-preview]{padding:0;background:transparent;box-shadow:none}
.inv-preview[data-product-candidate-preview] .inv-preview-title{margin-bottom:6px;font-size:13px;line-height:18px;font-weight:600;color:var(--ca-ink-2)}
.inv-preview[data-product-candidate-preview] .inv-preview-info{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:5px 10px;font-size:14px;line-height:20px}
.inv-preview[data-product-candidate-preview] .inv-preview-field{min-width:0;overflow-wrap:anywhere}
.inv-preview[data-product-candidate-preview] .inv-preview-field small{font-size:13px;color:var(--ca-ink-2)}
.inv-preview[data-product-candidate-preview] .inv-preview-no-photo{margin:2px 0 6px;color:var(--ca-ink-2);font-size:12px}
.inv-preview[data-product-candidate-preview] .inv-photo-grid{display:grid;grid-template-columns:repeat(8,minmax(0,1fr));gap:6px 4px;align-items:start;margin-bottom:10px}
.inv-preview[data-product-candidate-preview] .inv-photo-item{display:block;min-width:0;cursor:zoom-in;outline:none}
.inv-preview[data-product-candidate-preview] .inv-photo-tile{box-sizing:border-box;display:block;width:100%;aspect-ratio:1;padding:2px;border-radius:3px;background:var(--ca-surface);overflow:hidden}
.inv-preview[data-product-candidate-preview] .inv-photo-tile .arco-image{display:block!important;width:100%!important;height:100%!important}
.inv-preview[data-product-candidate-preview] .inv-photo-tile .arco-image-img{width:100%!important;height:100%!important;object-fit:cover;object-position:center 35%}
.inv-preview[data-product-candidate-preview] .inv-photo-label{display:block;overflow:hidden;margin-top:3px;text-align:center;text-overflow:ellipsis;white-space:nowrap;font-size:12px;line-height:16px;color:var(--ca-ink-2)}
`;
export function createDocumentProductActivation(session:ReplicaSession,host:HTMLElement,scope:ReadScope,
 load:((mode:'initial'|'retry')=>Promise<InventoryDrawerLeaf>)=async mode=>{
  const [drawer,reader]=await Promise.all([loadInventoryProductDrawerModule(mode),import('../../../transport/index.ts'),import('../../runtime-styles.ts').then(styles=>styles.prepareInventoryProductDrawerStyles(scope.signal))]);
  return {open:context=>drawer.openInventoryProductDrawer({...context,reader:reader.createProductHttpReader(session.http),onAccessFailure:session.onAccessFailure})};
 }){
 let disposed=false;const marker='document-product:'+scope.routeInstanceId;
 const activation=createInventoryProductActivation({scope,host,anchorSelector:'button[data-document-product]',viewportSelector:'.sale-lines,#tc-lines',load,feedback:state=>{
  const toast=host.ownerDocument.getElementById('toast');if(!toast)return;
  if(state.phase==='ready'||state.phase==='disposed'){if(toast.dataset.documentProductOpen===marker){toast.replaceChildren();toast.style.display='none';delete toast.dataset.documentProductOpen;}return;}
  toast.dataset.documentProductOpen=marker;toast.replaceChildren(state.phase==='loading'?'正在打开商品资料…':'商品资料未能打开，请重试。');toast.style.display='block';
  if(state.phase==='error'&&state.retry){const retry=host.ownerDocument.createElement('button');retry.type='button';retry.className='btn';retry.textContent='重试';retry.onclick=state.retry;toast.append(' ',retry);}
 }});
 return {async open(product:{id:string;label:string}){
  if(disposed||!scope.active)return false;
  const auth=session.auth.getSnapshot();
  if(auth.phase!=='authenticated'||auth.principal?.accountId!==scope.identity.accountId)return false;
  entityId('product',product.id);await activation.open(product);return true;
 },dispose(){if(disposed)return;disposed=true;activation.dispose();}};
}
export function createDrawerMountFocus(options:{
 workbench:{current:HTMLDivElement|null};scope:Pick<ReadScope,'active'>;
 parent:Pick<ReadScope,'active'>;anchor:HTMLElement|null;
}):(node:HTMLDivElement|null)=>void {
 let attempted=false;
 return node=>{
  options.workbench.current=node;
  if(!node||attempted)return;
  attempted=true;
  const opener=options.anchor,document=node.ownerDocument;
  if(!node.isConnected||!options.scope.active||!options.parent.active||!document.hasFocus()||
   !opener?.isConnected||opener.ownerDocument!==document||document.activeElement!==opener)return;
  node.focus({preventScroll:true});
 };
}
export const editorControlCss = singleCss + `
:host{display:block;min-width:0;width:100%;font:13px Arial,"PingFang SC","Microsoft YaHei",sans-serif;color:var(--ca-ink);--arcoblue-6:var(--ca-primary-rgb);--primary-6:var(--ca-primary-rgb);--color-text-1:var(--ca-ink);--color-text-2:var(--ca-ink-2);--color-border-2:var(--ca-control-border)}
#root{width:100%;min-width:0}#portal{position:fixed;inset:0;z-index:1600;pointer-events:none}#portal>*{pointer-events:auto}
.arco-cascader,.arco-input-wrapper{width:100%;font-size:13px}
.arco-cascader-view,.arco-input-wrapper{box-sizing:border-box;min-height:32px;height:32px;border:1px solid transparent!important;border-radius:var(--ca-radius-control)!important;background:var(--ca-surface-muted)!important;box-shadow:none!important}
.arco-cascader:hover .arco-cascader-view,.arco-input-wrapper:hover{border-color:var(--ca-control-hover-border)!important}
.arco-cascader.arco-cascader-focused .arco-cascader-view,.arco-input-wrapper:focus-within{border-color:var(--ca-control-focus-border)!important;box-shadow:none!important}
.arco-cascader-view-input,.arco-input-inner{font-size:13px!important}
.arco-cascader-view .ui-single-tag{vertical-align:middle}
.arco-select-multiple .arco-select-view{overflow:hidden}
.arco-select-multiple .arco-input-tag,.arco-select-multiple .arco-input-tag:hover,.arco-select-multiple .arco-input-tag.arco-input-tag-focus{background:transparent}
.arco-select-multiple .arco-input-tag-inner{flex-wrap:nowrap;white-space:nowrap}
.arco-select-multiple .arco-input-tag-tag{height:23px;line-height:23px;background:var(--ca-surface);color:var(--ca-ink);border:0}
.arco-select-popup .arco-checkbox-checked .arco-checkbox-mask{background:var(--ca-primary);border-color:var(--ca-primary)}
.arco-trigger-popup{max-width:calc(100vw - 24px)}
.pc-category-options{box-sizing:border-box;width:100%;min-width:0;padding:4px;border:1px solid var(--ca-popover-border);border-radius:var(--ca-radius-card);box-shadow:var(--ca-shadow-float);background:var(--ca-popover-bg)}
.pc-category-options .arco-cascader-popup-inner{display:flex;align-items:flex-start;min-width:0;overflow-x:auto}
.pc-category-options .arco-cascader-list,.pc-category-options .arco-cascader-list-search{max-height:min(288px,calc(100dvh - 120px));max-width:100%;min-width:0!important}
.pc-category-options .arco-cascader-list-search{flex:1}
.pc-category-options .arco-cascader-list-column{box-sizing:border-box;flex:1 1 0;max-width:100%;min-width:0;scrollbar-gutter:stable}
.pc-category-options .arco-cascader-list-item,.pc-category-options .arco-cascader-list-search-item{box-sizing:border-box;min-width:0;height:30px;min-height:30px;line-height:30px;color:var(--ca-ink);border-radius:var(--ca-radius-control);font-size:13px;font-weight:400}
.pc-category-options .arco-cascader-list-item:hover,.pc-category-options .arco-cascader-list-item-active,.pc-category-options .arco-cascader-list-search-item:hover{background:var(--ca-popover-hover)}
.pc-category-options :is(.arco-cascader-list-item-label,.arco-cascader-list-search-item-label){min-width:0;overflow:hidden;text-overflow:ellipsis;padding-inline:clamp(5px,5%,12px) clamp(18px,14%,34px)}
.pc-category-options .arco-cascader-list-empty{max-width:100%;padding:0}
.pc-option-notice{box-sizing:border-box;display:flex;align-items:center;gap:8px;min-height:34px;padding:6px 8px;color:var(--ca-ink-2);font-size:13px;text-align:left}
.pc-option-footer{min-height:34px;display:flex;align-items:center;padding:3px 8px;border-top:1px solid var(--ca-line)}
.pc-option-footer .pc-option-notice{padding:0}
.pc-option-action{background:transparent;border:0;border-radius:var(--ca-radius-control);padding:4px 7px;color:var(--ca-primary-ink);font:inherit;cursor:pointer}
.pc-option-action:hover,.pc-option-action:focus-visible{background:var(--ca-popover-hover)}
.pc-option-action:focus-visible{outline:1px solid var(--ca-control-focus-border);outline-offset:1px}
.arco-tree{font-size:13px}.arco-tree-node{min-height:30px;color:var(--ca-ink)}.arco-tree-node:hover{background:var(--ca-surface-subtle)}.arco-tree-node-selected{background:var(--ca-primary-selected)!important;color:var(--ca-primary-ink)}.arco-tree-node-title{font-size:13px}.arco-tree-node-drag-icon{color:var(--ca-ink-3)}
.product-tree-search{margin:8px 0}.arco-input-wrapper.product-tree-search{width:100%}
`;
export type ImageRole=Exclude<ProductImageSummary['role'],undefined|null>;
const roles=[['MAIN','主图'],['WHITE_BACKGROUND','白底图'],['HANG_TAG','吊牌图'],['DETAIL','详情图']] as const;
export function ProductPhotos(p:{images:readonly (ProductImageSummary&{readonly uploading?:boolean})[];colors:readonly Selection[]|null;scope:ReadScope;readOriginal:(id:string,signal:AbortSignal)=>Promise<string>;denied:(e:HttpQueryError)=>void;inDrawer?:boolean;unavailableEditReason?:string;onPreviewVisibleChange?:(visible:boolean)=>void;edit?:{add:(files:File[],role:ImageRole|null,colorId:string|null,replaceId?:string)=>void;setMain?:(id:string)=>void;remove:(id:string)=>void}}){
 const [preview,setPreview]=useState<{url:string;label:string}|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false),request=useRef<AbortController|null>(null);
 useEffect(()=>()=>request.current?.abort(),[]);
 useEffect(()=>{p.onPreviewVisibleChange?.(!!preview);return()=>p.onPreviewVisibleChange?.(false);},[!!preview,p.onPreviewVisibleChange]);
 const show=async(image:ProductImageSummary)=>{request.current?.abort();const own=new AbortController();request.current=own;const signal=AbortSignal.any([own.signal,p.scope.signal]);setError('');setBusy(true);try{const url=await p.readOriginal(image.id,signal);if(!signal.aborted&&request.current===own)setPreview({url,label:image.label});}catch(e){if(signal.aborted)return;if(e instanceof HttpQueryError&&(e.kind==='forbidden'||e.kind==='unauthenticated')){p.denied(e);p.scope.dispose();}else setError('图片读取失败，请重试。');}finally{if(request.current===own){request.current=null;setBusy(false);}}};
 const upload=(role:ImageRole|null,colorId:string|null=null,replaceId?:string)=>!p.edit?(p.unavailableEditReason&&!replaceId?<button type="button" data-photo-add={role??'UNKNOWN'} className="pc-upload-unavailable" disabled title={p.unavailableEditReason} aria-label={'添加'+(role==='COLOR'?'颜色图':roles.find(row=>row[0]===role)?.[1]??'图片')} style={{boxSizing:'border-box',width:48,height:48,border:'1px dashed var(--ca-control-border)',borderRadius:2,background:'var(--ca-surface)',color:'var(--ca-ink-3)',fontSize:12,cursor:'not-allowed'}}>+ 添加</button>:null):<Upload className="pc-arco-upload" listType={replaceId?'text':'picture-card'} showUploadList={false} accept="image/png,image/jpeg,image/webp" multiple={!replaceId&&role!=='COLOR'&&role!=='MAIN'} beforeUpload={(file,files)=>{if(!files?.length||files[0]===file)p.edit!.add((files?.length?files:[file]) as File[],role,colorId,replaceId);return false;}}><span>{replaceId?'替换':'+ 添加'}</span></Upload>;
 const tile=(image:ProductImageSummary&{readonly uploading?:boolean},role:ImageRole|null)=><div className="pc-arco-photo" key={image.id} style={{position:'relative'}}><button type="button" className="pc-arco-photo-preview" aria-label={'预览 '+image.label} onClick={()=>void show(image)}><Image src={image.thumbnailUrl} alt={image.label} preview={false} width="100%" height="100%" lazyload loading="lazy" decoding="async"/></button>{image.uploading&&<span role="status" style={{position:'absolute',inset:'auto 2px 2px 2px',background:'rgba(15,23,42,.72)',color:'#fff',fontSize:10,textAlign:'center',borderRadius:2,padding:'1px 2px',pointerEvents:'none'}}>上传中…</span>}{p.edit&&<Dropdown trigger="click" position="br" unmountOnExit={false} droplist={<Menu className="pc-photo-menu">{role!=='MAIN'&&p.edit.setMain&&<Menu.Item key="setMain" onClick={()=>p.edit!.setMain!(image.id)}>设为主图</Menu.Item>}<Menu.Item key="replace">{upload(role,image.colorId??null,image.id)}</Menu.Item><Menu.Item key="delete" onClick={()=>p.edit!.remove(image.id)}>删除</Menu.Item></Menu>}><button className="pc-photo-more" aria-label={'图片操作 '+image.label}>···</button></Dropdown>}</div>;
 const colors=p.colors??[];
 const unclassified=p.images.filter(x=>!x.role),unmatchedColors=p.images.filter(x=>x.role==='COLOR'&&!colors.some(color=>color.id===x.colorId));
 return <div className="pc-arco-photos"><p className="hint">{p.edit?'支持 PNG、JPEG、WebP，超大图会自动压缩；图片随商品保存。':p.unavailableEditReason??'点击图片查看大图'}</p>{roles.map(([role,title])=><section className="pc-photo-section" key={role}><h3>{title}</h3><div className="pc-arco-photo-row">{p.images.filter(x=>x.role===role).map(image=>tile(image,role))}{upload(role)}{!p.edit&&!p.unavailableEditReason&&!p.images.some(x=>x.role===role)&&<span className="hint">暂无图片</span>}</div></section>)}{p.colors!==null&&<section className="pc-photo-section pc-color-matrix"><h3>颜色图</h3><div className="pc-color-photo-grid pc-arco-photo-row">{colors.map(color=>{const images=p.images.filter(x=>x.role==='COLOR'&&x.colorId===color.id);return <div key={color.id}><div className="pc-color-photo-cell"><div className="pc-color-photo-name" title={color.label}>{color.label}</div>{images.length?images.map(image=>tile(image,'COLOR')):p.edit||p.unavailableEditReason?upload('COLOR',color.id):<div className="pc-color-photo-empty">{'暂无图片'}</div>}</div></div>;})}</div>{!colors.length&&<p className="hint">{p.inDrawer?'暂无当前颜色':p.edit?'先在规格页选择当前颜色。':'暂无当前颜色'}</p>}</section>}{unclassified.length>0&&<section className="pc-photo-section"><h3>未分类图片</h3><div className="pc-arco-photo-row">{unclassified.map(image=>tile(image,image.role??null))}</div></section>}{unmatchedColors.length>0&&<section className="pc-photo-section"><h3>{p.colors===null?'颜色图（尚未分组）':'未对应当前颜色的图片'}</h3><div className="pc-arco-photo-row">{unmatchedColors.map(image=>tile(image,'COLOR'))}</div></section>}{busy&&<p role="status">正在读取原图… <button className="btn ghost" onClick={()=>{request.current?.abort();request.current=null;setBusy(false);}}>取消</button></p>}{error&&<p className="inline-error" role="alert">{error}</p>}{preview&&<Image.Preview src={preview.url} visible onVisibleChange={visible=>{if(!visible)setPreview(null);}} getPopupContainer={()=>document.body}/>}</div>;
}
interface Props {productId:string;reader:ProductReadOnlyReader;scope:ReadScope;portal:HTMLElement;interactionOwner?:string;onAccessFailure:(e:HttpQueryError)=>void}
type PreviewPart<T> = {readonly status:'ready';readonly data:T} | {readonly status:'failed';readonly httpStatus:number|null;readonly code:string;readonly ms:number};
type PreviewFacts = readonly [PreviewPart<ProductBasics|null>,PreviewPart<ProductSpecifications|null>];
const isAccessFailure = (error:unknown):error is HttpQueryError => error instanceof HttpQueryError && (error.kind==='forbidden'||error.kind==='unauthenticated');
async function readPreviewPart<T>(read:()=>Promise<T>):Promise<PreviewPart<T>> {
 const started=performance.now();
 try{return {status:'ready',data:await read()};}
 catch(error){
  if(isAccessFailure(error))throw error;
  return {status:'failed',httpStatus:error instanceof HttpQueryError?error.status:null,
    code:error instanceof HttpQueryError?error.code:'PRODUCT_PREVIEW_READ_FAILED',ms:Math.round(performance.now()-started)};
 }
}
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
export function useProductRead<P,D>(scope:ReadScope,execute:((read:QueryRead<P>)=>Promise<D>)|undefined,parameters:P,active:boolean,denied:(e:HttpQueryError)=>void,options:{revalidateOnActivation?:boolean}={}){
 const [query]=useState(()=>new LatestQuery<P,D>({scope,execute:read=>{if(!execute)throw new HttpQueryError('not-implemented','PRODUCT_TAB_NOT_CONFIGURED');return execute(read);}}));const snapshot=useSyncExternalStore(query.subscribe,query.getSnapshot,query.getSnapshot),mounted=useRef(false),latest=useRef(parameters);latest.current=parameters;
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;query.cancel();queueMicrotask(()=>{if(!mounted.current)query.dispose();});};},[query]);
 useEffect(()=>{let current=true;if(active&&(options.revalidateOnActivation||!query.getSnapshot().success&&query.getSnapshot().phase==='idle'))queueMicrotask(()=>{if(current&&mounted.current)void query.run(latest.current);});return()=>{current=false;if(query.getSnapshot().phase==='loading')query.cancel();};},[active,query,options.revalidateOnActivation]);
 useEffect(()=>{if(snapshot.phase==='error'&&snapshot.error instanceof HttpQueryError&&(snapshot.error.kind==='unauthenticated'||snapshot.error.kind==='forbidden')){if(options.revalidateOnActivation)scope.dispose();denied(snapshot.error);scope.dispose();}},[snapshot]);
 const deniedRead=options.revalidateOnActivation&&snapshot.phase==='error'&&snapshot.error instanceof HttpQueryError&&(snapshot.error.kind==='unauthenticated'||snapshot.error.kind==='forbidden');
 return {query,snapshot:deniedRead?{...snapshot,success:null}:snapshot};
}
export function ReadNotice(p:{phase:string;retry:()=>void;cancel:()=>void}){return p.phase==='loading'?<p role="status">正在读取资料… <button className="btn ghost" onClick={p.cancel}>取消</button></p>:p.phase==='error'||p.phase==='idle'?<p className="inline-error" role="alert">{p.phase==='idle'?'读取已取消。':'资料读取失败。'} <button className="btn ghost" onClick={p.retry}>重试</button></p>:null;}

export function StockReadNotice(p:{phase:string;hasPrevious:boolean;retry:()=>void;cancel:()=>void}){
 if(p.phase==='loading')return <p><span role="status">{p.hasPrevious?'正在刷新库存，暂显示上次结果。':'正在读取库存…'}</span> <button type="button" className="btn ghost" onClick={p.cancel}>取消</button></p>;
 if(p.phase!=='error'&&p.phase!=='idle')return null;
 const message=p.phase==='idle'?'读取已取消。':p.hasPrevious?'本次读取失败，仍显示上次库存。':'库存读取失败。';
 return <p className="inline-error"><span role={p.phase==='error'?'alert':'status'}>{message}</span> <button type="button" className="btn ghost" onClick={p.retry}>重试</button></p>;
}
export function InlineCatalogueEntry(p: { options: CataloguePageOptions; scope: ReadScope; capability: CatalogueMaintenanceCapability; close: () => void; guard: (v: (() => boolean) | null) => void; accept: (item: CatalogueSettingsEntry) => void }) {
  const announced = useRef(new Set<string>());
  return <EntryEditor options={p.options} capability={p.capability} entry={null} close={p.close} guard={p.guard} saved={async result => {
    const kind = p.capability.kind;
    if (kind === 'CATEGORY' || !p.scope.active || !p.options.scope.active) return false;
    if (!announced.current.has(result.operationId)) { announced.current.add(result.operationId); p.options.onChanged(kind); }
    const signal = AbortSignal.any([p.scope.signal, p.options.scope.signal]);
    try {
      const { item } = await p.options.catalogue.readById({ parameters: { kind: kind === 'COLOR' ? 'colors' : 'fits', id: result.targetId }, identity: p.scope.identity, routeInstanceId: p.scope.routeInstanceId, entityId: null, signal });
      if (signal.aborted) return false;
      if (!item || item.id !== result.targetId || item.version < result.version) return '已新增目录资料，但尚未读回该记录的最新版本，请重试读取。';
      p.accept(item); return true;
    } catch (error) {
      if (signal.aborted) return false;
      const errKind = (error as { kind?: string })?.kind;
      if (errKind === 'forbidden' || errKind === 'unauthenticated') { p.scope.dispose(); p.options.scope.dispose(); p.options.onAccessFailure(errKind); return false; }
      return '已新增目录资料，但最新资料读取失败，请重试读取。';
    }
  }} />;
}
