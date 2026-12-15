import { unsavedChanges } from '../common/dialog-copy.ts';
import { useRuntimeTabs } from '../common/tabs.tsx';
import { productRequiredFeedback } from '../../../products/product-required-feedback.ts';
import { ProductEditorPrices } from '../../../products/product-editor-prices.tsx';
import { useEffect,useRef,useState,useSyncExternalStore } from 'react';
import type { ProductMaintenanceDetail,ProductMaintenanceDetailV2,ProductWriteValuesV2,ProductEditorDraft,ProductBarcodeInput } from '../../../products/product-editor-contracts.ts';
import { ProductEditorController,actualSpecSelection,hasUnresolvedSpecSelection } from '../../../products/product-editor-state.ts';
import { HttpQueryError } from '../../../transport/http-query.ts';
import { useProductRead,ReadNotice } from './read.tsx';
import { productTabs,priceFields,SchemeConsumer } from './detail.tsx';
import { ConfirmDialog } from '../common/confirm-dialog.tsx';
import { useEditorMedia } from './editor-media.tsx';
import { ColorPhotosPanel } from './color-photos-panel.tsx';
import { EditorSizeGroupSource, GroupMembers } from './editor-size-group.tsx';
import { EditorBarcodes } from './editor-barcodes.tsx';
import { DraftEditorBarcodes } from './editor-draft-barcodes.tsx';
import { EditorStock } from './editor-stock.tsx';
import { InlineCatalogueEntry } from './inline-catalogue.tsx';
import { EditorChoice,SpecSelection } from './editor-fields.tsx';
import { productThicknessOptions,productCollarOptions,productTrouserOptions,productShapeOptions } from '../../../products/attribute-options.ts';
import type { SourceProductEditorOptions } from './editor-entry.tsx';
import { BARCODE_SCHEMES } from '../../../../../../packages/application/src/barcode-generation.ts';
const currentSchemeId=BARCODE_SCHEMES.y2026, priorSchemeId=BARCODE_SCHEMES.y2023;
const suitCategories=new Set(['西服','西裤']);
const thicknessChoices=productThicknessOptions.map(name=>[name,name] as const);
const thicknessLabels=new Map<string,string>(thicknessChoices),shapeLabels=new Map<string,string>(productShapeOptions);
const collarRoots=new Set(['T恤','衬衫','卫衣','毛衫','夹克','风衣','派克','大衣','西服','保暖服装','皮革服装','毛皮服装']);
const trouserRoots=new Set(['长裤','短裤','中裤']);
function shapeChoices(path:readonly string[]){
 const root=path[0],leaf=path.at(-1);
 if(!root)return productShapeOptions;
 if(trouserRoots.has(root)||(root==='西服'&&leaf==='西裤'))return productTrouserOptions;
 if(collarRoots.has(root)||(root==='内着'&&leaf==='内衣'))return productCollarOptions;
 return [];
}
const defaultProductYear=()=>new Date().getFullYear();
const newValues=():ProductWriteValuesV2=>({productCode:'',name:'',categoryId:'',supplierId:null,seasonIds:[],sizeGroupId:'',year:defaultProductYear(),systemItemCode:null,thickness:null,collarPantsType:null,defaultBarcodeSchemeId:null,enabled:true,prices:Object.fromEntries(priceFields.map(([key])=>[key,null])) as ProductWriteValuesV2['prices']});
export function ProductEditor(p:SourceProductEditorOptions){
 const [session,setSession]=useState<{revision:number;baseline?:ProductMaintenanceDetailV2}>({revision:0});
 return <ProductEditorSession {...p} key={session.revision} initialBaseline={session.baseline} reload={baseline=>setSession(old=>({revision:old.revision+1,baseline}))}/>;
}
function ProductEditorSession(p:SourceProductEditorOptions&{initialBaseline:ProductMaintenanceDetailV2|undefined;reload:(baseline:ProductMaintenanceDetailV2)=>void}){
 const scope=p.parent,cap=p.capability;
 const [originalCommand]=useState(()=>p.initialBaseline?null:cap.recovery?.read(scope.identity,p.productId)??null);
 const restoredDraft=originalCommand&&'values'in originalCommand&&'seasonIds'in originalCommand.values?{values:originalCommand.values as ProductWriteValuesV2,skus:originalCommand.skus,barcodes:originalCommand.barcodes,selection:'skuSelection'in originalCommand&&originalCommand.skuSelection?{colors:[...originalCommand.skuSelection.colorIds],fits:[...originalCommand.skuSelection.fitIds]}:actualSpecSelection(originalCommand.skus)}:null;
 const [controller]=useState(()=>new ProductEditorController({scope,client:cap.client,newRequestKey:cap.newRequestKey,onRecoveryRequired:cap.onRecoveryRequired,onAccessFailure:e=>p.onAccessFailure(new HttpQueryError(e.kind==='forbidden'?'forbidden':'unauthenticated',e.code)),...(originalCommand?{originalCommand}:{})}));
 const write=useSyncExternalStore(controller.subscribe,controller.getSnapshot,controller.getSnapshot),alive=useRef(false),finished=useRef(false),finishing=useRef(false),resolvedKey=useRef<string|null>(null),childGuard=useRef<(()=>boolean)|null>(null);
 const [barcodeFeedback,setBarcodeFeedback]=useState<{targetId:string;missing:readonly string[];reason:string;emptySpecs?:boolean}|null>(null);
 const [confirmation,setConfirmation]=useState<'idle'|'reading'|'error'>('idle'),[pendingBaseline,setPendingBaseline]=useState<ProductMaintenanceDetailV2|null>(null),[baselineStatus,setBaselineStatus]=useState<'idle'|'reading'|'error'>('idle');
 const rejectedKey=useRef<string|null>(null),baselineReading=useRef<string|null>(null);
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;queueMicrotask(()=>{if(!alive.current)controller.dispose();});};},[controller]);
 const detail=useProductRead(scope,read=>cap.reader.readDetail(read),{productId:p.productId??''},!!p.productId&&!p.initialBaseline&&write.phase==='idle',p.onAccessFailure);
 const [base,setBase]=useState<ProductMaintenanceDetailV2|null>(null),[values,setValues]=useState(()=>restoredDraft?.values??newValues()),[selection,setSelection]=useState(()=>restoredDraft?{colors:[...restoredDraft.selection.colors],fits:[...restoredDraft.selection.fits]}:{colors:[] as string[],fits:[] as string[]}),[labels,setLabels]=useState<ReadonlyMap<string,string>>(()=>{const y=String(defaultProductYear());return new Map([[y,y]]);}),[tab,setTab]=useState<string>(p.initialTab??'base'),[modal,setModal]=useState<'colors'|'fits'|'delete'|'discard'|'reload'|null>(null),[error,setError]=useState(''),[scheme,setScheme]=useState<string|null>(null),[dirty,setDirty]=useState(!!restoredDraft),[barcodeDraft,setBarcodeDraft]=useState<ProductBarcodeInput[]>([]);
 const autoRecoveredKey=useRef<string|null>(null);
 useEffect(()=>{
  const key=write.command?.requestKey??null;
  if(write.phase!=='uncertain'||!key){if(write.phase==='idle'||write.phase==='committed')autoRecoveredKey.current=null;return;}
  if(autoRecoveredKey.current!==key){autoRecoveredKey.current=key;void controller.recover();}
 },[write.phase,write.command?.requestKey,controller]);
 const [generateSkuIds,setGenerateSkuIds]=useState<string[]>(()=>originalCommand&&'generateBarcodeSkuIds'in originalCommand?[...(originalCommand.generateBarcodeSkuIds??[])]:[]);
 const [visited,setVisited]=useState<ReadonlySet<string>>(()=>new Set([p.initialTab??'base']));
 const schemeTouched=useRef(false);
 const categoryTree=useProductRead(scope,p.catalogueOptions?.catalogue.readCategories,{},!p.productId&&!originalCommand&&!!p.catalogueOptions,p.onAccessFailure);
 const [selectedCategoryNames,setSelectedCategoryNames]=useState<readonly string[]>([]);
 const categoryRows=categoryTree.snapshot.success?.data.items;
 const ancestors:string[]=[];
 for(let id:string|null=values.categoryId;id&&ancestors.length<3;){
  const row=categoryRows?.find(item=>item.id===id);if(!row)break;
  ancestors.push(row.name);id=row.parentId;
 }
 const shapePath=ancestors.length?[...ancestors].reverse():selectedCategoryNames.length?selectedCategoryNames:base?.values.categoryId===values.categoryId?base.references.categoryPath.map(row=>row.name):[];
 const categoryVerified=!values.categoryId||!p.catalogueOptions||ancestors.length>0;
 const preferredScheme:string=(ancestors.length?ancestors:selectedCategoryNames).some(name=>suitCategories.has(name))?currentSchemeId:priorSchemeId;

 const defaultScheme=useProductRead(scope,cap.barcodeSchemeReader?.readBarcodeScheme,{schemeId:preferredScheme},false,p.onAccessFailure);
 useEffect(()=>{if(!p.productId&&!originalCommand&&cap.barcodeSchemeReader&&!schemeTouched.current&&categoryVerified)void defaultScheme.query.run({schemeId:preferredScheme});},[preferredScheme,categoryVerified,p.productId,originalCommand,cap.barcodeSchemeReader,defaultScheme.query]);
 const effectiveScheme=defaultScheme.snapshot.success?.data;
 useEffect(()=>{
  if(p.productId||originalCommand||controller.getSnapshot().command||schemeTouched.current||!categoryVerified)return;
  setValues(old=>old.defaultBarcodeSchemeId===preferredScheme?old:{...old,defaultBarcodeSchemeId:preferredScheme});
  const label=effectiveScheme?.id===preferredScheme?effectiveScheme.name:preferredScheme===currentSchemeId?'2026年条码方案':'2023年条码方案';
  setLabels(old=>old.get(preferredScheme)===label?old:new Map([...old,[preferredScheme,label]]));
 },[preferredScheme,categoryVerified,effectiveScheme,p.productId,originalCommand,controller]);
 const changeTab=(next:string)=>{setVisited(old=>new Set([...old,next]));setTab(next);};
 const needsBaseline=write.phase==='rejected'&&!!p.productId&&write.error?.code==='VERSION_CONFLICT';
 const writeBusy=!['idle','rejected'].includes(write.phase),busy=writeBusy,ready=!p.productId||!!base||!!restoredDraft&&writeBusy;
 const canMaintain=cap.allowedActions.includes(p.productId?'EDIT':'CREATE');
 const newProduct=!p.productId&&!originalCommand;
 const requiredMark=newProduct?<span className="ui-required" aria-hidden="true"> *</span>:null;
 const waitingForDefault=!p.productId&&!originalCommand&&!schemeTouched.current&&!!values.categoryId&&!categoryVerified&&categoryTree.snapshot.phase==='loading';
 const media=useEditorMedia({scope,productId:p.productId,version:base?.version??null,capability:cap,controller,active:tab==='images'&&!busy&&ready,locked:busy||!ready||!canMaintain,changed:()=>setDirty(true),denied:p.onAccessFailure});
 const specsActive=!busy&&!!p.productId&&(tab==='specs'||tab==='images'||tab==='barcodes');
 const specs=useProductRead(scope,cap.productReader.readProductSpecifications,{productId:p.productId??''},specsActive,p.onAccessFailure),specsVersion=useRef<number|null>(null);
 useEffect(()=>{
  if(!specsActive)return;
  const version=base?.version??null;
  if(!specs.query.getSnapshot().success){specsVersion.current=version;return;}
  if(specsVersion.current===version)return;
  let active=true;void specs.query.run({productId:p.productId!}).then(outcome=>{if(active&&outcome.status==='success')specsVersion.current=version;});
  return()=>{active=false;};
 },[specsActive,base?.version,specs.query,p.productId]);
 useEffect(()=>{const d=specs.snapshot.success?.data;if(d)setLabels(old=>new Map([...old,...d.colors.map(x=>[x.id,x.label] as const),...d.fits.map(x=>[x.id,x.label] as const),...d.sizes.map(x=>[x.id,x.label] as const)]));},[specs.snapshot.success]);
 const applyBaseline=(d:ProductMaintenanceDetail)=>{if(!('seasonIds'in d.values)){setError('商品维护版本已更新，请重新打开页面。');return false;}const v=d as ProductMaintenanceDetailV2;setBase(v);setValues(v.values);setBarcodeDraft([]);setGenerateSkuIds([]);const selected=actualSpecSelection(v.skus);setSelection({colors:[...selected.colors],fits:[...selected.fits]});setLabels(new Map([...v.references.categoryPath,...v.references.seasons,...[v.references.sizeGroup],...(v.references.supplier?[v.references.supplier]:[]),...(v.references.defaultBarcodeScheme?[v.references.defaultBarcodeScheme]:[])].map(x=>[x.id,x.name])));setDirty(false);return true;};
 useEffect(()=>{const d=detail.snapshot.success?.data;if(d&&write.phase==='idle')applyBaseline(d);},[detail.snapshot.success]);
 useEffect(()=>{if(p.initialBaseline)applyBaseline(p.initialBaseline);},[]);
 const reloadRejectedBaseline=async()=>{
  const command=write.command;if(!needsBaseline||!command||!p.productId||baselineReading.current===command.requestKey||!scope.active)return;
  baselineReading.current=command.requestKey;setPendingBaseline(null);setBaselineStatus('reading');
  try{const outcome=await detail.query.run({productId:p.productId});if(!alive.current||!scope.active||controller.getSnapshot().command?.requestKey!==command.requestKey)return;
   if(outcome.status==='success'&&outcome.data.productId===p.productId&&'seasonIds'in outcome.data.values){setPendingBaseline(outcome.data as ProductMaintenanceDetailV2);setBaselineStatus('idle');}else setBaselineStatus('error');
  }finally{if(baselineReading.current===command.requestKey)baselineReading.current=null;}
 };
 useEffect(()=>{if(write.phase==='rejected'&&p.productId&&write.command&&rejectedKey.current!==write.command.requestKey){rejectedKey.current=write.command.requestKey;if(write.command.action==='DELETE')setModal(null);if(needsBaseline)void reloadRejectedBaseline();}},[write]);
 const safeToLeave=()=>scope.active&&['idle','rejected'].includes(controller.getSnapshot().phase)&&!media.isUploading()&&(childGuard.current?.()??true);
 useEffect(()=>{
  p.onCanLeaveChange(()=>!dirty&&safeToLeave());
  p.onCanDiscardChange?.(()=>dirty&&safeToLeave());
  p.onUnresolvedWriteChange?.(()=>['submitting','checking','uncertain'].includes(controller.getSnapshot().phase)||media.isUploading());
  return()=>{p.onCanLeaveChange(null);p.onCanDiscardChange?.(null);p.onUnresolvedWriteChange?.(null);};
 },[dirty,p.onCanLeaveChange,p.onCanDiscardChange,p.onUnresolvedWriteChange,controller,media]);
 const confirmSaved=async()=>{
  if(write.phase!=='committed'||!write.result||!write.command||finished.current||finishing.current||!scope.active)return;
  finishing.current=true;setConfirmation('reading');setError('');
  try{
   const result=write.result,outcome=await detail.query.run({productId:result.targetId});
   if(!alive.current||!scope.active)return;
   if(outcome.status!=='success'||outcome.data.productId!==result.targetId||outcome.data.version<result.version||!('seasonIds'in outcome.data.values)){
    setConfirmation('error');setError('商品已保存，请点「刷新商品」查看最新内容，不要重复保存。');return;
   }
   finished.current=true;
   const command=write.command,prior=base?.skus??[];
   if('values'in command&&outcome.data.version===result.version){
    if(outcome.data.skus.length===0){setBarcodeFeedback({targetId:result.targetId,missing:[],emptySpecs:true,reason:'商品已保存，但还没有规格和条码。请补齐颜色、尺码组和版型后再生成条码，不影响不使用扫码的业务。'});return;}
    const retained=new Set(prior.flatMap(sku=>sku.id?[sku.id]:[]));
    const fresh=command.action==='CREATE'||base!==null?outcome.data.skus.filter(sku=>sku.id&&!retained.has(sku.id)&&sku.enabled):[];
    const hasMain=(sku:typeof outcome.data.skus[number],activeOnly:boolean)=>outcome.data.barcodes.some(barcode=>barcode.kind==='MAIN'&&(!activeOnly||barcode.enabled)&&barcode.colorId===sku.colorId&&barcode.fitId===sku.fitId&&barcode.sizeId===sku.sizeId);
    const missing=new Set(fresh.filter(sku=>!hasMain(sku,false)).map(sku=>sku.skuCode));
    const requested=command.action==='EDIT'&&'generateBarcodeSkuIds'in command?command.generateBarcodeSkuIds??[]:[];
    for(const id of requested){const sku=outcome.data.skus.find(row=>row.id===id);if(!sku||!sku.enabled||!hasMain(sku,true))missing.add(sku?.skuCode??id);}
    if(missing.size){setBarcodeFeedback({targetId:result.targetId,missing:[...missing],reason:'部分规格暂未生成主条码，可能缺少颜色/版型/尺码编码、条码超长或与已有条码冲突。资料补齐后可在条码页一键补码，不影响非扫码业务。'});return;}
   }
   p.onSaved(result.targetId);
  }finally{finishing.current=false;if(alive.current&&scope.active)setConfirmation(current=>current==='reading'?'idle':current);}
 };
 useEffect(()=>{
  if(write.phase!=='committed'||!write.result||!write.command||finished.current)return;
  if(resolvedKey.current!==write.command.requestKey){resolvedKey.current=write.command.requestKey;cap.recovery?.resolved(scope.identity,write.command.requestKey);}
  if(write.command.action==='DELETE'){finished.current=true;p.onClose();return;}
  void confirmSaved();
 },[write]);
 const change=(patch:Partial<ProductWriteValuesV2>)=>{setValues(old=>({...old,...patch}));setDirty(true);};
 const addMainBarcode=async(skuId:string,barcode:string)=>{if(!base||!base.values.defaultBarcodeSchemeId||base.references.defaultBarcodeScheme?.id!==base.values.defaultBarcodeSchemeId||dirty||busy||needsBaseline||media.isUploading()||!(childGuard.current?.()??true)||!cap.allowedActions.includes('EDIT'))return;setError('');try{await controller.submit({action:'EDIT',id:base.productId,expectedVersion:base.version,mainBarcodeAdditions:[{skuId,barcode,schemeId:base.values.defaultBarcodeSchemeId}]});}catch(e){setError(e instanceof Error?e.message:'主条码保存失败。');}};
 const submit=async(deleting=false)=>{if(busy||needsBaseline||waitingForDefault)return;setError('');let attempted:ProductEditorDraft|undefined;try{if(deleting){if(base&&cap.allowedActions.includes('DELETE'))await controller.submit({action:'DELETE',id:base.productId,expectedVersion:base.version});return;}const action=base?'EDIT':'CREATE';if(!cap.allowedActions.includes(action))return;
 if(media.pending){setError('请等待图片准备完成，或移除失败的图片。');return;}
 const automatic=!p.productId&&!originalCommand&&!schemeTouched.current;
 if(automatic&&values.categoryId&&!categoryVerified){setError('未能确认商品分类。请重试读取分类，或在条码页手动选择方案。');return;}
 const schemeId=automatic?preferredScheme:values.defaultBarcodeSchemeId;
 if(newProduct){
  const specMissing=[!selection.colors.length&&'颜色（规格页）',!values.sizeGroupId&&'尺码组（规格页）',!selection.fits.length&&'版型（规格页）'].filter(Boolean);
  if(specMissing.length||!schemeId){
   const baseMissing=[!values.productCode.trim()&&'款号',!values.name.trim()&&'商品名称',!values.categoryId&&'商品分类',values.year===null&&'年份',!values.supplierId&&'供应商',!values.systemItemCode?.trim()&&'系统货号'].filter(Boolean);
   setError('请补全必填资料：'+[...baseMissing,...specMissing,...(!schemeId?['主条码默认方案（条码页）']:[])].join('、')+'。');
   changeTab(baseMissing.length?'base':specMissing.length?'specs':'barcodes');
   return;
  }
 }
 const common={...(media.changes.length?{imageChanges:media.changes}:{}),values:automatic?{...values,defaultBarcodeSchemeId:schemeId}:values,skus:base?.skus??restoredDraft?.skus??[],barcodes:[...(base?.barcodes??restoredDraft?.barcodes??[]),...barcodeDraft],...(!base||hasUnresolvedSpecSelection(selection,base.skus)?{skuSelection:{colorIds:selection.colors,fitIds:selection.fits}}:{})};
 const draft:ProductEditorDraft=base?{...common,...(generateSkuIds.length?{generateBarcodeSkuIds:generateSkuIds}:{}),action:'EDIT',id:base.productId,expectedVersion:base.version}:{...common,action:'CREATE',values:{...common.values,seasonIds:values.seasonIds??[]}};
 attempted=draft;await controller.submit(draft);
 }catch(e){setError(productRequiredFeedback(attempted,e)??(e instanceof Error?e.message:'商品保存失败。'));}};
 const choice=(kind:Parameters<typeof EditorChoice>[0]['kind'],label:string,value:string|string[]|null,update:(ids:string[])=>void,disabled=false,multiple=false,onCategorySelection?:(ids:string[],names:string[])=>void)=><EditorChoice scope={scope} reader={cap.reader} kind={kind} label={label} value={value} labels={labels} change={update} required={newProduct&&(kind==='size-groups'||kind==='barcode-schemes')}
  {...(kind==='thicknesses'?{localOptions:thicknessChoices,optionLabels:thicknessLabels}:kind==='collar-pants-types'?{localOptions:shapeChoices(shapePath),optionLabels:shapeLabels}:{})} {...(onCategorySelection?{onCategorySelection,...(categoryRows?{categoryRows}:{})}:{})} onLabels={names=>setLabels(old=>new Map([...old,...names]))} {...(kind==='categories'&&base?{categoryPath:base.references.categoryPath.map(x=>x.id)}:{})} disabled={disabled||busy||!ready} multiple={multiple} denied={p.onAccessFailure}/>;
 const field=(name:string,child:React.ReactNode)=><div className="field" key={name}><span className="pc-field-caption">{name.replace(/\s*\*$/,'')}{name.endsWith('*')&&<span className="ui-required"> *</span>}</span>{child}</div>;
 const close=()=>{if(p.onRequestClose){p.onRequestClose();return;}if(!safeToLeave())return;if(dirty)setModal('discard');else p.onClose();};
 const tabs = useRuntimeTabs({ label: '商品编辑', items: productTabs, selected: tab, onSelect: changeTab, className: 'tabs' });
 if(!scope.active)return null;
 return <div className="pc-detail-workbench"><div className="pc-detail-sticky"><div className="gold-head iw-head pc-page-head"><h1>{values.productCode||(p.productId?'商品资料':'新增商品')} · {values.name||'未命名'}</h1><div className="actions iw-head-actions">{base&&cap.allowedActions.includes('DELETE')&&<button type="button" className="btn ghost pc-danger" disabled={busy} onClick={()=>setModal('delete')}>删除商品</button>}<button type="button" className="btn" disabled={writeBusy} onClick={close}>取消</button><button type="button" className="btn primary" disabled={busy||needsBaseline||waitingForDefault||!ready||!cap.allowedActions.includes(base?'EDIT':'CREATE')} onClick={()=>void submit()}>保存</button></div></div>{tabs.header}</div>
 {!canMaintain&&<p role="status">当前未提供商品保存能力。填写内容仅保留在本页，保存和图片上传暂不可用。</p>}

 <div id="pc-editor-error" className="inline-error" role="alert">{error||write.error?.message}</div>{write.phase==='submitting'&&<p role="status">正在保存…</p>}{(write.phase==='uncertain'||write.phase==='checking')&&<p role="alert">网络较慢，还不确定是否已保存，请先点「查一下结果」。<button type="button" className="btn" disabled={write.phase==='checking'} onClick={()=>void controller.recover()}>查一下结果</button>{write.phase==='uncertain'&&write.recovery==='absent'&&<button type="button" className="btn" disabled={!write.command||!cap.allowedActions.includes(write.command.action)} onClick={()=>{if(write.command&&cap.allowedActions.includes(write.command.action))void controller.retryOriginal();}}>重新保存</button>}</p>}
 {write.phase==='committed'&&write.command?.action!=='DELETE'&&<p role={confirmation==='error'?'alert':'status'}>{confirmation==='error'?'已保存，最新资料刷新未完成。':finished.current?'保存已确认。':'已保存，正在刷新商品资料…'}{confirmation==='error'&&<button type="button" className="btn" onClick={()=>void confirmSaved()}>刷新商品</button>}</p>}
 {barcodeFeedback&&<div role="alert" className="inline-error"><p>{barcodeFeedback.emptySpecs?'商品资料已保存，当前暂无规格/条码。':<>商品资料和规格已保存，其中 {barcodeFeedback.missing.length} 个规格暂未生成主条码。</>}</p><p>{barcodeFeedback.reason}</p>{!barcodeFeedback.emptySpecs&&<p>未生成主码的规格：{barcodeFeedback.missing.join('、')}</p>}<p>原主码、旧条码和停用状态保持不变；需要扫码前请先补齐条码。</p><button type="button" className="btn" onClick={()=>p.onSaved(barcodeFeedback.targetId)}>查看已保存商品</button></div>}
 {write.phase==='rejected'&&p.productId&&<p role="alert">保存未通过，你填的内容仍保留。{needsBaseline?'该商品刚被他人修改过，放弃当前修改并载入最新资料后才可再次保存。':''}{baselineStatus==='reading'?' 正在读取最新资料。':baselineStatus==='error'?' 最新资料读取失败。':''}{baselineStatus==='error'&&<button type="button" className="btn" onClick={()=>void reloadRejectedBaseline()}>刷新最新资料</button>}{needsBaseline&&pendingBaseline&&<button type="button" className="btn" onClick={()=>setModal('reload')}>放弃修改并载入最新资料</button>}</p>}
 {p.productId&&!base&&write.phase==='idle'&&<ReadNotice phase={detail.snapshot.phase} retry={()=>void detail.query.run({productId:p.productId!})} cancel={()=>detail.query.cancel()}/>}
 {ready&&specsActive&&<ReadNotice phase={specs.snapshot.phase} retry={()=>void specs.query.run({productId:p.productId!})} cancel={()=>specs.query.cancel()}/>}
 <section {...tabs.panel}><fieldset disabled={busy||!ready} className="pc-editor-body pc-detail-body" style={{border:0,margin:0,minWidth:0}}>
 {!!p.productId&&!selection.fits.length&&<p role="status">未选择版型时，保存后暂不生成新规格和条码，补齐版型后即可补码。</p>}
 {tab==='base'&&<div className="pc-form-grid pc-base-grid">{field('款号 *',<input aria-label="款号" value={values.productCode} readOnly={!!base} maxLength={40} onChange={e=>change({productCode:e.target.value})} onBlur={e=>{if(base)return;const normalized=e.target.value.trim().toUpperCase();if(normalized!==values.productCode)change({productCode:normalized});}}/>)}{field('商品名称 *',<input aria-label="商品名称" value={values.name} maxLength={80} onChange={e=>change({name:e.target.value})}/>)}{field('商品分类 *',choice('categories','商品分类',values.categoryId,ids=>change({categoryId:ids[0]??''}),false,false,(ids,names)=>{const categoryId=ids.at(-1)??'';setSelectedCategoryNames(names);change({categoryId});}))}{field(base?'年份':'年份 *',choice('years','年份',values.year===null?null:String(values.year),ids=>change({year:ids[0]?Number(ids[0]):null})))}{field('季节',choice('seasons','季节',values.seasonIds===null?null:[...values.seasonIds],ids=>change({seasonIds:ids}),false,true))}{field(base?'供应商':'供应商 *',choice('suppliers','供应商',values.supplierId,ids=>change({supplierId:ids[0]??null})))}{field('厚薄（可选）',choice('thicknesses','厚薄',values.thickness,ids=>change({thickness:ids[0]??null})))}{field('领型 / 裤型（可选）',choice('collar-pants-types','领型 / 裤型',values.collarPantsType,ids=>change({collarPantsType:ids[0]??null})))}{field(base?'系统货号':'系统货号 *',<input aria-label="系统货号" aria-required={!base} placeholder={base?'不以款号代填':'请手工填写，不以款号代填'} value={values.systemItemCode??''} onChange={e=>change({systemItemCode:e.target.value||null})}/>)}{base&&field('商品状态',<label style={{display:'inline-flex',alignItems:'center',gap:6,minHeight:32}}><input type="checkbox" checked={values.enabled} onChange={e=>change({enabled:e.target.checked})}/><span>{values.enabled?'启用中（开单可选）':'已停用（新单不可选）'}</span></label>)}</div>}
 <EditorSizeGroupSource key={values.sizeGroupId||'unset'} active={tab==='specs'||tab==='barcodes'} scope={scope} reader={cap.dictionaryReader} id={values.sizeGroupId} name={labels.get(values.sizeGroupId)??''} denied={p.onAccessFailure}>{sizeGroupRead=><>
 {visited.has('specs')&&<GroupMembers active={tab==='specs'} read={sizeGroupRead}>{members=><div className="pc-spec-stack">{(['colors','fits'] as const).slice(0,1).map(kind=><section className="pc-spec-section" key={kind}><div className="pc-section-line"><h3>颜色{requiredMark}</h3><button type="button" className="btn ghost" aria-describedby={newProduct?'pc-required-color':undefined} onClick={()=>setModal(kind)}>编辑颜色</button>{newProduct&&<span id="pc-required-color" className="sr-only">新增商品必填</span>}</div><div className="pc-spec-values">{selection.colors.map(id=><span className="pc-spec-value" key={id}>{labels.get(id)??id}</span>)}{!selection.colors.length&&<span className="hint">未设置</span>}</div></section>)}<section className="pc-spec-section"><div className="pc-section-line"><h3>尺码组{requiredMark}</h3></div><div className="pc-spec-group"><span>选择尺码组</span>{choice('size-groups','尺码组',values.sizeGroupId,ids=>change({sizeGroupId:ids[0]??''}),!!base)}</div>{values.sizeGroupId&&members}</section><section className="pc-spec-section"><div className="pc-section-line"><h3>版型{requiredMark}</h3><button type="button" className="btn ghost" aria-describedby={newProduct?'pc-required-fit':undefined} onClick={()=>setModal('fits')}>编辑版型</button>{newProduct&&<span id="pc-required-fit" className="sr-only">新增商品必填</span>}</div><div className="pc-spec-values">{selection.fits.map(id=><span className="pc-spec-value" key={id}>{labels.get(id)??id}</span>)}{!selection.fits.length&&<span className="hint">未设置</span>}</div></section></div>}</GroupMembers>}
 {tab==='barcodes'&&<><div className="pc-barcode-tools">{field(newProduct?'主条码默认方案 *':'主条码默认方案',choice('barcode-schemes','主条码默认方案',values.defaultBarcodeSchemeId,ids=>{schemeTouched.current=true;change({defaultBarcodeSchemeId:ids[0]??null});}))}<button type="button" className="btn ghost" disabled={!values.defaultBarcodeSchemeId} onClick={()=>setScheme(values.defaultBarcodeSchemeId)}>查看方案</button></div>{!p.productId&&!originalCommand&&!schemeTouched.current&&cap.barcodeSchemeReader&&!!values.categoryId&&!categoryVerified&&<p role="alert">默认条码方案读取失败。<button type="button" className="btn ghost" onClick={()=>{if(!categoryVerified)void categoryTree.query.run({});else void defaultScheme.query.run({schemeId:preferredScheme});}}>重试读取方案</button></p>}<small className="hint">修改方案只影响以后新生成的条码，已有条码保持不变。</small></>}{visited.has('barcodes')&&!p.productId&&!originalCommand&&<DraftEditorBarcodes active={tab==='barcodes'} read={sizeGroupRead} groupId={values.sizeGroupId} colorIds={selection.colors} fitIds={selection.fits} names={labels}/>}
 {visited.has('barcodes')&&(!!p.productId||!!originalCommand)&&<EditorBarcodes active={tab==='barcodes'} canAddMain={!!base?.values.defaultBarcodeSchemeId&&base.references.defaultBarcodeScheme?.id===base.values.defaultBarcodeSchemeId&&!dirty&&!busy&&!needsBaseline&&cap.allowedActions.includes('EDIT')} addMain={(skuId,barcode)=>void addMainBarcode(skuId,barcode)} canSupplement={!!base&&cap.allowedActions.includes('EDIT')&&!busy} skus={base?.skus??restoredDraft?.skus??[]} barcodes={base?.barcodes??restoredDraft?.barcodes??[]} draft={barcodeDraft} names={labels} sizeOrder={sizeGroupRead.group?.sizes.map(s=>s.id)} missingSystemItemCode={!values.systemItemCode?.trim()} missingDefaultScheme={!values.defaultBarcodeSchemeId} generateSkuIds={generateSkuIds} changeGenerateSkuIds={ids=>{setGenerateSkuIds(ids);setDirty(true);}} change={rows=>{setBarcodeDraft(rows);setDirty(true);}}/>}
 </>}</EditorSizeGroupSource>
 {tab==='prices'&&<ProductEditorPrices values={values} disabled={busy||!ready} change={change} setError={setError}/>}
 {tab==='images'&&(p.productId&&!base?<p role="status">尚未取得商品资料，暂不能读取图片。请先通过上方入口读取商品资料。</p>:<><ColorPhotosPanel productId={base?.productId??p.productId} baseUrl={p.http.basePath} canEdit={canMaintain&&!busy}/>{media.render(selection.colors.map(id=>({id,label:labels.get(id)??id})))}</>)}{base&&<EditorStock active={tab==='stock'} scope={scope} product={{id:base.productId,label:base.values.productCode+' · '+base.values.name}} reader={cap.stock} denied={p.onAccessFailure} open={p.onOpenInventory}/>} {tab==='stock'&&!base&&<div className="empty">{p.productId?'尚未取得商品资料，暂不能显示库存。':'新商品保存后可查看库存。'}</div>}
 </fieldset></section>
 {(modal==='colors'||modal==='fits')&&<SpecSelection createUnavailableReason={cap.catalogueMaintenance?.[modal]?'当前账号未获新增'+(modal==='colors'?'颜色':'版型')+'权限':'当前入口未接通新增'+(modal==='colors'?'颜色':'版型')+'能力'} scope={scope} reader={cap.reader} kind={modal} denied={p.onAccessFailure} value={selection[modal]} labels={labels} {...(p.catalogueOptions&&cap.catalogueMaintenance?.[modal]?.allowedActions.includes('CREATE')?{create:(closeChild,savedChild)=><InlineCatalogueEntry options={p.catalogueOptions!} scope={scope} capability={cap.catalogueMaintenance![modal]!} close={closeChild} guard={guard=>{childGuard.current=guard;}} accept={savedChild}/>}:{})} close={()=>setModal(null)} save={(ids,names)=>{setSelection(old=>({...old,[modal]:ids}));setLabels(names);setDirty(true);setModal(null);}}/>}
 {(modal==='delete'||modal==='discard'||modal==='reload')&&<ConfirmDialog title={modal==='delete'?'删除商品？':modal==='reload'?'刷新商品资料？':unsavedChanges.leaveTitle} tone="danger" cancelLabel={modal==='delete'?'取消':'继续编辑'} confirmLabel={modal==='delete'?'确认删除':'放弃修改'} onCancel={()=>setModal(null)} onConfirm={()=>{const action=modal;setModal(null);if(action==='delete')void submit(true);else if(action==='reload'){if(pendingBaseline)p.reload(pendingBaseline);}else if(safeToLeave())p.onClose();}}><p>{modal==='delete'?'删除后，商品列表里就看不到这件商品了。':modal==='reload'?'刷新后，没保存的修改会丢失。':unsavedChanges.leaveBody}</p></ConfirmDialog>}

 {scheme&&<SchemeConsumer scope={scope} http={p.http} onAccessFailure={p.onAccessFailure} schemeId={scheme} close={()=>setScheme(null)}/>}
 </div>;
}
