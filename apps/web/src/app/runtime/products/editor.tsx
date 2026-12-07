import Select, { type SelectProps } from '@arco-design/web-react/es/Select';
import Cascader from '@arco-design/web-react/es/Cascader';
import { useLayoutEffect, useRef, useState, useEffect, useSyncExternalStore, type ComponentType, type ReactNode } from 'react';
import { ProductMaintenanceError, ProductEditorController, productRequiredFeedback, actualSpecSelection, hasUnresolvedSpecSelection, type ProductSkuInput, type ProductBarcodeInput, type ProductMaintenanceCandidateKind, type ProductMaintenanceCandidatePage, type ProductMaintenanceReader, type ProductEditorCapability, type ProductEditorImage, type ProductImageRole, type ProductMaintenanceDetail, type ProductMaintenanceDetailV2, type ProductWriteValuesV2, type ProductEditorDraft, type ProductEditorProps } from '../../../products/index.ts';
import { SourceModal } from '../catalogue/pages.tsx';
import { PRODUCT_MAINTENANCE_MAX_SKUS, type ProductImageChange } from '../../../../../../packages/application/src/product-maintenance-service.ts';
import { Pagination } from '../common/ui.tsx';
import { ReadNotice, useProductRead, StockReadNotice } from './shared.tsx';
import type { CatalogueSettingsEntry } from '../../../../../../packages/application/src/settings-read-services.ts';
import { ReadScope } from '../../../loading/index.ts';
import { HttpQueryError, type HttpQueryOptions } from '../../../transport/index.ts';
import { SourceControl } from '../common/ui.tsx';
import { editorControlCss } from './shared.tsx';
import { ProductPhotos } from './shared.tsx';
import type { DictionarySizeGroup } from '../../../../../../packages/application/src/settings-read-services.ts';
import { formatQuantity, type Selection } from '../../../inventory/index.ts';
import type { ProductStockOverviewQuery, ProductStockOverviewResult } from '../../../../../../packages/application/src/product-read-services.ts';
import { entityId } from '../../../../../../packages/domain/src/index.ts';
import { unsavedChanges } from '../common/ui.tsx';
import { useRuntimeTabs } from '../common/ui.tsx';
import { ProductEditorPrices } from '../../../products/product-editor-prices.tsx';
import { productTabs, priceFields, SchemeConsumer } from './detail.tsx';
import { ConfirmDialog } from '../common/ui.tsx';
import { InlineCatalogueEntry } from './shared.tsx';
import { productThicknessOptions, productCollarOptions, productTrouserOptions, productShapeOptions } from './shared.tsx';
import { BARCODE_SCHEMES } from '../../../../../../packages/application/src/shared-primitives.ts';
import { createRoot } from 'react-dom/client';

const same=(a:ProductBarcodeInput,b:ProductSkuInput)=>a.colorId===b.colorId&&a.fitId===b.fitId&&a.sizeId===b.sizeId;
export interface DraftBarcodeAxes {readonly colorIds:readonly string[];readonly fitIds:readonly string[];readonly sizeIds:readonly string[]}
export function EditorBarcodes(p:{active:boolean;canSupplement?:boolean;canAddMain?:boolean;addMain?:(skuId:string,barcode:string)=>void;skus:readonly ProductSkuInput[];barcodes:readonly ProductBarcodeInput[];draft:readonly ProductBarcodeInput[];names:ReadonlyMap<string,string>;change:(rows:ProductBarcodeInput[])=>void;generateSkuIds?:readonly string[];changeGenerateSkuIds?:(ids:string[])=>void;preview?:DraftBarcodeAxes}){
 const [page,setPage]=useState(1),[size,setSize]=useState<20|50|100>(50),[selected,setSelected]=useState<ProductSkuInput|null>(null),[adding,setAdding]=useState(false),[addingMain,setAddingMain]=useState(false),[text,setText]=useState(''),[error,setError]=useState('');
 const table=useRef<HTMLDivElement>(null),position=useRef({left:0,top:0});
 useLayoutEffect(()=>{if(p.active&&table.current){table.current.scrollLeft=position.current.left;table.current.scrollTop=position.current.top;}},[p.active,page,size]);
 if(!p.active)return null;
 const all=[...p.barcodes,...p.draft],records=selected?all.filter(x=>same(x,selected)):[];
 const axes=p.preview?{colors:[...new Set(p.preview.colorIds)],fits:[...new Set(p.preview.fitIds)],sizes:[...new Set(p.preview.sizeIds)]}:null;
 const count=axes?axes.colors.length*axes.fits.length*axes.sizes.length:p.skus.length,tooLarge=count>PRODUCT_MAINTENANCE_MAX_SKUS;
 const total=tooLarge?0:count,currentPage=Math.min(page,Math.max(1,Math.ceil(total/size)));
 const previewRows=axes&&!tooLarge?Array.from({length:Math.min(size,Math.max(0,total-(currentPage-1)*size))},(_,offset)=>{const i=(currentPage-1)*size+offset;return {colorId:axes.colors[Math.floor(i/(axes.fits.length*axes.sizes.length))]!,fitId:axes.fits[Math.floor(i/axes.sizes.length)%axes.fits.length]!,sizeId:axes.sizes[i%axes.sizes.length]!};}):[];
 const eligibleIds=p.changeGenerateSkuIds&&p.canSupplement?p.skus.filter(sku=>sku.id&&sku.enabled&&!all.some(x=>same(x,sku)&&x.kind==='MAIN')).map(sku=>sku.id!):[];
 const selectedSet=new Set(p.generateSkuIds??[]),allEligibleChecked=eligibleIds.length>0&&eligibleIds.every(id=>selectedSet.has(id));
 return <><div className="pc-section-line"><h3>当前规格条码</h3>{p.changeGenerateSkuIds&&eligibleIds.length>0&&<button type="button" className="btn ghost" onClick={()=>p.changeGenerateSkuIds?.(allEligibleChecked?[]:eligibleIds)}>{allEligibleChecked?'取消全选补码':`一键勾选缺码规格（${eligibleIds.length}）`}</button>}</div>{p.changeGenerateSkuIds&&<small className="hint">按商品配置的颜色、尺码组和版型生成规格；勾选补码只给无主码的已启用规格补生成，不覆盖已有主码。</small>}<div ref={table} onScroll={event=>{position.current={left:event.currentTarget.scrollLeft,top:event.currentTarget.scrollTop};}} className="pc-detail-table pc-barcode-table"><table><thead><tr>{['颜色','版型','尺码','当前主条码','历史 / 兼容条码',...(p.changeGenerateSkuIds?['补生成主码']:[]),'操作'].map(label=><th key={label}>{label}</th>)}</tr></thead><tbody>{axes?previewRows.map(row=><tr data-draft-spec="true" key={JSON.stringify([row.colorId,row.fitId,row.sizeId])}><td>{p.names.get(row.colorId)??row.colorId}</td><td>{p.names.get(row.fitId)??row.fitId}</td><td>{p.names.get(row.sizeId)??row.sizeId}</td><td className="pc-barcode-code">未生成</td><td className="pc-barcode-code">—</td>{p.changeGenerateSkuIds&&<td/>}<td/></tr>):p.skus.slice((currentPage-1)*size,currentPage*size).map(sku=>{const bound=all.filter(x=>same(x,sku)),main=bound.find(x=>x.kind==='MAIN'),old=bound.filter(x=>x.kind==='CONFIRMED_OLD');return <tr key={sku.id??sku.skuCode}><td>{p.names.get(sku.colorId)??sku.colorId}</td><td>{p.names.get(sku.fitId)??sku.fitId}</td><td>{p.names.get(sku.sizeId)??sku.sizeId}</td><td className="pc-barcode-code">{main?.barcode??'未生成'}{main?.enabled===false?'（停用）':''}</td><td className="pc-barcode-code">{old[0]?.barcode??'—'}{old.length>1&&<button type="button" className="btn ghost" onClick={()=>{setSelected(sku);setAdding(false);setAddingMain(false);}}>+{old.length-1} 更多</button>}</td>{p.changeGenerateSkuIds&&<td><input type="checkbox" aria-label={`补生成主码 ${p.names.get(sku.colorId)??sku.colorId} ${p.names.get(sku.fitId)??sku.fitId} ${p.names.get(sku.sizeId)??sku.sizeId}`} disabled={!p.canSupplement||!sku.id||!sku.enabled||!!main} checked={!!sku.id&&(p.generateSkuIds??[]).includes(sku.id)} onChange={event=>{if(!sku.id)return;const ids=p.generateSkuIds??[];p.changeGenerateSkuIds?.(event.target.checked?[...ids,sku.id]:ids.filter(id=>id!==sku.id));}}/></td>}<td><button type="button" className="btn ghost" onClick={()=>{setSelected(sku);setAdding(false);setAddingMain(false);}}>查看</button><button type="button" className="btn ghost" disabled={p.canSupplement===false||!sku.id} title={p.canSupplement===false?'当前未提供商品保存能力':!sku.id?'请先保存后再补旧码':'补充旧码，不替换主条码'} onClick={()=>{setSelected(sku);setText('');setError('');setAddingMain(false);setAdding(true);}}>补充历史 / 兼容条码</button>{p.addMain&&<button type="button" className="btn ghost" disabled={!p.canAddMain||!sku.id||!sku.enabled||!!main} title={!p.canAddMain?'请先保存或放弃当前修改，并确认已有默认方案。':undefined} onClick={()=>{setSelected(sku);setText('');setError('');setAddingMain(true);setAdding(true);}}>指定主条码</button>}</td></tr>;})}</tbody></table>{tooLarge?<div className="empty" role="alert">所选组合超出商品规格上限，请减少颜色、版型或尺码；尚未生成条码。</div>:!total&&<div className="empty">{axes?'先选择颜色、版型和完整尺码组，即可预览待保存组合。':'新规格保存后可查看条码。'}</div>}</div>{total>0&&<Pagination className="pc-pagination" page={currentPage} size={size} total={total} unit="条" selectLabel="每页条数" pageSizes={[20,50,100]} change={next=>{position.current={left:0,top:0};setPage(next);}} sizeChange={next=>{if(next===20||next===50||next===100){position.current={left:0,top:0};setPage(1);setSize(next);}}}/>}
 {selected&&<SourceModal title={adding?(addingMain?'指定主条码':'添加旧条码'):'查看全部条码'} close={()=>setSelected(null)} footer={<><button type="button" className="btn" onClick={()=>setSelected(null)}>{adding?'取消':'关闭'}</button>{adding&&<button type="button" className="btn primary" onClick={()=>{if(!selected.id||(addingMain?(!p.canAddMain||!selected.enabled||all.some(x=>same(x,selected)&&x.kind==='MAIN')):p.canSupplement===false))return;if(!text.trim()){setError('请填写条码。');return;}if(all.some(x=>x.barcode===text)){setError('此条码已在商品资料中，请核对原绑定。');return;}if(addingMain){p.addMain?.(selected.id,text);setSelected(null);return;}p.change([...p.draft,{id:null,barcode:text,colorId:selected.colorId,fitId:selected.fitId,sizeId:selected.sizeId,kind:'CONFIRMED_OLD',schemeId:null,enabled:true}]);setSelected(null);}}>确定</button>}</>}>
 {adding?<div className="field"><p>{addingMain?'确认后提交主条码，商品现有资料与默认方案保持不变。':'回商品页保存后才会生效，原来的主条码不会变。'}</p><label>{addingMain?'主条码':'历史 / 兼容条码'}<input aria-label={addingMain?'主条码':'历史 / 兼容条码'} type="text" spellCheck={false} autoCapitalize="none" value={text} onChange={e=>{setText(e.target.value);setError('');}}/></label><div className="inline-error" role="alert">{error}</div></div>:<><table><thead><tr>{['条码','类型','操作'].map(x=><th key={x}>{x}</th>)}</tr></thead><tbody>{records.map(row=><tr key={row.id??row.barcode}><td>{row.barcode}{!row.enabled?'（停用）':''}</td><td>{row.kind==='MAIN'?'主条码':'已确认旧条码'}</td><td>{!row.id?<button type="button" className="btn ghost" onClick={()=>p.change(p.draft.filter(x=>x!==row))}>移除</button>:'—'}</td></tr>)}</tbody></table>{!records.length&&<div className="empty">当前规格暂无条码；补齐资料后可一键补码。</div>}</>}
 </SourceModal>}</>;
}
export function DraftEditorBarcodes(p:{active:boolean;read:EditorSizeGroupRead;groupId:string;colorIds:readonly string[];fitIds:readonly string[];names:ReadonlyMap<string,string>}){
 if(!p.active)return null;
 const complete=!!p.groupId&&p.colorIds.length>0&&p.fitIds.length>0;
 const {group,phase,retry,cancel}=p.read;
 const names=new Map([...p.names,...(group?.sizes??[]).map(size=>[size.id,size.name] as const)]);
 return <>{complete&&<ReadNotice phase={phase} retry={retry} cancel={cancel}/>}{complete&&phase==='success'&&!group&&<p role="alert">尚未取得所属尺码组资料，未推测规格组合。</p>}
 <EditorBarcodes active canSupplement={false} skus={[]} barcodes={[]} draft={[]} names={names} change={()=>{}} preview={{colorIds:p.colorIds,fitIds:p.fitIds,sizeIds:complete?group?.sizes.map(size=>size.id)??[]:[]}}/>
 </>;
}
interface Props {scope:ReadScope;reader:ProductMaintenanceReader;kind:ProductMaintenanceCandidateKind;denied:(e:HttpQueryError)=>void}
const ClearableChoice=Select as unknown as ComponentType<Omit<SelectProps,'value'>&{value:SelectProps['value']|undefined}>;
export function EditorChoice(p:Props&{label:string;value:string|string[]|null;labels:ReadonlyMap<string,string>;change:(ids:string[])=>void;multiple?:boolean;disabled?:boolean;onLabels?:(names:ReadonlyMap<string,string>)=>void;required?:boolean;localOptions?:readonly (readonly [string,string])[];optionLabels?:ReadonlyMap<string,string>;categoryPath?:readonly string[];categoryRows?:readonly {id:string;name:string;parentId:string|null}[];onCategorySelection?:(ids:string[],labels:string[])=>void}){
 const [open,setOpen]=useState(false),[search,setSearch]=useState('');
 const completeCategoryTree=p.kind==='categories'&&p.categoryRows!==undefined,localChoices=p.localOptions!==undefined;
 const parameters={kind:p.kind,search,page:1,pageSize:20 as const};
 const {query,snapshot}=useProductRead(p.scope,read=>p.reader.readCandidates(read),parameters,false,p.denied);
 useEffect(()=>{if(!open||completeCategoryTree||localChoices)return;const timer=setTimeout(()=>void query.run(parameters),search?180:0);return()=>{clearTimeout(timer);query.cancel();};},[open,search,completeCategoryTree,localChoices]);
 useEffect(()=>{if(snapshot.success)p.onLabels?.(new Map(snapshot.success.data.items.map(x=>[x.id,x.name])));},[snapshot.success]);
 const data=snapshot.success?.parameters.search===search?snapshot.success.data:undefined;
 const categoryRows=p.kind==='categories'?(p.categoryRows??data?.items??[]):[];
 const ids=Array.isArray(p.value)?p.value:p.value?[p.value]:[];
 const term=search.trim().toLocaleLowerCase();
 const items=p.localOptions?new Map(p.localOptions.filter(([id,name])=>!term||id.toLocaleLowerCase().includes(term)||name.toLocaleLowerCase().includes(term))):new Map((data?.items??[]).map(x=>[x.id,x.name]));
 const visible=(next:boolean)=>{setOpen(next);if(!next)setSearch('');};
 const pending=open&&!completeCategoryTree&&!localChoices&&(snapshot.phase==='loading'||snapshot.request?.parameters.search!==search);
 const failed=!completeCategoryTree&&!localChoices&&snapshot.phase==='error'&&snapshot.request?.parameters.search===search;
 const retry=()=>void query.run(snapshot.request?.parameters??parameters);
 const notice=pending?<div role="status" className="pc-option-notice">正在读取…</div>:failed
  ?<div role="alert" className="pc-option-notice">选项读取失败<button type="button" className="pc-option-action" onClick={retry}>重试</button></div>
  :<div className="pc-option-notice">{search||completeCategoryTree&&categoryRows.length?'没有匹配的'+p.label:'暂无'+p.label+'选项'}</div>;
 const hasNext=!!data&&data.page*data.pageSize<data.total;
 const footer=data&&data.items.length>0&&(pending||failed||hasNext)
  ?<div className="pc-option-footer">
   {(hasNext||failed)&&<button type="button" className="pc-option-action" aria-disabled={pending||undefined} onClick={()=>{
    if(query.getSnapshot().phase==='loading')return;
    if(failed)retry();else if(hasNext)void query.run({...parameters,page:data.page+1});
   }}>{failed?'重试':'下一页'}</button>}
   {pending?<span role="status" className="pc-option-notice">正在读取…</span>:failed?<span role="alert" className="pc-option-notice">选项读取失败</span>:null}
  </div>:null;
 type Node={value:string;label:string;disabled?:boolean;children?:Node[]};
 const categoryNames=new Map(categoryRows.map(row=>[row.id,row.name]));
 const categoryName=(id:string)=>categoryNames.get(id)??p.labels.get(id);
 const nodes=new Map<string,Node>(categoryRows.map(row=>[row.id,{value:row.id,label:row.name}]));
 const parents=new Map(categoryRows.map(row=>[row.id,row.parentId]));
 for(const [index,id] of (p.categoryPath??[]).entries()){
  if(!nodes.has(id))nodes.set(id,{value:id,label:categoryName(id)??'分类名称未提供'});
  if(!parents.has(id))parents.set(id,p.categoryPath?.[index-1]??null);
 }
 const roots:Node[]=[];
 for(const [id,node] of nodes){
  const parentId=parents.get(id);
  if(parentId){
   let parent=nodes.get(parentId);
   if(!parent){parent={value:parentId,label:categoryName(parentId)??'上级分类名称未提供',disabled:true,children:[]};nodes.set(parentId,parent);}
   (parent.children??=[]).push(node);
  }else roots.push(node);
 }
 const categoryValue:string[]=[];
 if(p.kind==='categories'){
  for(let id:string|null=ids[0]??null;id&&!categoryValue.includes(id);id=parents.get(id)??null)categoryValue.unshift(id);
 }
 const categoryCaption=!ids[0]?'':categoryName(ids[0])?categoryValue.map(categoryName).filter(Boolean).join(' / '):'分类名称未提供';

 return <div id={'pc-detail-'+({'categories':'category','years':'year','seasons':'season','suppliers':'supplier','thicknesses':'thickness','collar-pants-types':'shape','size-groups':'group','barcode-schemes':'scheme'} as Record<string,string>)[p.kind]} className="pc-arco-host" onBlurCapture={event=>{
  if(p.multiple||p.kind==='categories')return;
  const next=event.relatedTarget;if(!(next instanceof Node))return;
  const owner=event.currentTarget;let node:globalThis.Node|null=next;
  while(node){if(owner.contains(node))return;const root:globalThis.Node=node.getRootNode();node=root instanceof ShadowRoot?root.host:null;}
  visible(false);
 }}><SourceControl css={editorControlCss}>{portal=>p.kind==='categories'
  ?<Cascader aria-label={p.label} aria-required={p.required} options={roots} changeOnSelect expandTrigger="click" allowClear showSearch={{retainInputValueWhileSelect:false}} disabled={p.disabled??false} placeholder="选择商品分类" value={categoryValue} renderFormat={()=>categoryCaption?<span className="ui-single-tag">{categoryCaption}</span>:''}
   getPopupContainer={()=>portal} dropdownMenuClassName="pc-category-options" triggerProps={{position:'bl',autoAlignPopupWidth:true,autoFitPosition:true,updateOnScroll:true,boundaryDistance:{bottom:12}}}
   onVisibleChange={visible} {...(!completeCategoryTree?{onSearch:setSearch}:{})}
   onChange={raw=>{const path=(Array.isArray(raw)?raw:[raw]).filter(value=>value!=null&&value!=='').map(String);if(p.onCategorySelection)p.onCategorySelection(path,path.map(id=>categoryName(id)??''));else p.change(path.length?[path.at(-1)!]:[]);}}
   notFoundContent={notice} dropdownRender={menu=><>{menu}{footer}</>}
  />
  :<ClearableChoice aria-label={p.label} aria-required={p.required} disabled={p.disabled??false} {...(p.multiple?{mode:'multiple' as const}:{popupVisible:open})} showSearch allowClear filterOption={false} onFocus={event=>{
  if(p.multiple)return;
  const input=event.target;if(input instanceof HTMLInputElement){const view=input.closest<HTMLElement>('[role="combobox"]');if(view)view.tabIndex=-1;}
 }}
   value={p.multiple?ids:ids[0]} inputValue={search} onInputValueChange={setSearch} getPopupContainer={()=>portal} onVisibleChange={visible} placeholder={'选择'+p.label}
   onChange={value=>p.change(Array.isArray(value)?value:value?[value]:[])} notFoundContent={notice}
   renderFormat={(_option,value)=>{const id=String(value??'');const label=items.get(id)??p.optionLabels?.get(id)??p.labels.get(id)??id;return p.multiple||!label?label:<span className="ui-single-tag">{label}</span>;}}
   dropdownRender={menu=><>{menu}{footer}</>} loading={pending}
  >{[...items].map(([id,name])=><Select.Option key={id} value={id}>{name}</Select.Option>)}</ClearableChoice>}</SourceControl></div>;
}
export function SpecSelection(p:Props&{value:readonly string[];labels:ReadonlyMap<string,string>;close:()=>void;save:(ids:string[],labels:ReadonlyMap<string,string>)=>void;create?:(close:()=>void,saved:(item:CatalogueSettingsEntry)=>void)=>React.ReactNode;createUnavailableReason?:string}){
 const [creating,setCreating]=useState(false),[search,setSearch]=useState(''),[selected,setSelected]=useState([...p.value]),[createNotice,setCreateNotice]=useState(''),[opened,setOpened]=useState(false);
 const [known,setKnown]=useState<ReadonlyMap<string,string>>(()=>new Map(p.labels));
 const [loaded,setLoaded]=useState<{search:string;data:ProductMaintenanceCandidatePage}|null>(null);
 const term=search.trim(),parameters={kind:p.kind,search:term,page:1,pageSize:100 as const};
 const {query,snapshot}=useProductRead(p.scope,read=>p.reader.readCandidates(read),parameters,false,p.denied);
 useEffect(()=>{const timer=setTimeout(()=>void query.run(parameters),term?180:0);return()=>{clearTimeout(timer);query.cancel();};},[term]);
 useEffect(()=>{
  const result=snapshot.success;
  if(!result||result.parameters.search!==term)return;
  setLoaded(old=>({search:term,data:{...result.data,items:result.data.page>1&&old?.search===term
    ?[...new Map([...old.data.items,...result.data.items].map(row=>[row.id,row])).values()]:result.data.items}}));
 },[snapshot.success]);
 const list=loaded?.search===term?loaded.data:null;
 const items=list?.items??[],names=new Map([...p.labels,...known,...items.map(row=>[row.id,row.name] as const)]);
 const request=snapshot.request?.parameters.search===term?snapshot.request.parameters:null;
 const failed=!!request&&snapshot.phase==='error';
 const pending=!failed&&(!list||!request||snapshot.phase==='loading');
 const hasMore=!!list&&list.page*list.pageSize<list.total;
 const label=p.kind==='colors'?'颜色':'版型';
 const more=()=>{
  const current=query.getSnapshot();
  if(!list||!hasMore||pending||failed||current.phase==='loading'||current.success?.data.page!==list.page||current.success.parameters.search!==term)return;
  void query.run({...parameters,page:list.page+1});
 };
 if(creating&&p.create)return p.create(()=>setCreating(false),item=>{
  if(item.enabled){setSelected(old=>[...new Set([...old,item.id])]);setKnown(old=>new Map([...old,[item.id,item.name]]));setCreateNotice('');}
  else setCreateNotice('已新增，但该'+label+'现已停用，未加入已选。');
  setCreating(false);
  void query.run(parameters);
 });
 return <SourceModal title={'选择'+label} close={p.close} footer={<><button type="button" className="btn ghost pc-create-left" disabled={!p.create} title={!p.create?(p.createUnavailableReason??'当前入口未提供新增'+label+'能力'):undefined} onClick={()=>{if(p.create)setCreating(true);}}>新增{label}</button><button type="button" className="btn" onClick={p.close}>取消</button><button type="button" className="btn primary" onClick={()=>p.save(selected,names)}>确定</button></>}>
  <p className="hint pc-spec-picker-hint">选好后，记得回商品页保存。</p>
  {createNotice&&<p role="status">{createNotice}</p>}
  <Select className="pc-spec-picker" mode="multiple" showSearch aria-label={label+'，可多选'} placeholder={'搜索'+label+'名称或编码'} filterOption={false} inputValue={search} onInputValueChange={setSearch} value={selected} onVisibleChange={visible=>{if(visible)setOpened(true);}}
   getPopupContainer={trigger=>trigger.closest<HTMLElement>('[role="dialog"]')??document.body} triggerProps={{position:'bl',autoAlignPopupWidth:true,autoFitPosition:true,updateOnScroll:true}}
   onChange={(ids:string[])=>{setSelected(ids);setKnown(old=>new Map([...old,...ids.map(id=>[id,names.get(id)??id] as const)]));}}
   renderFormat={(_,id)=>names.get(String(id))??String(id)}
   onPopupScroll={(node:HTMLElement)=>{if(node.scrollHeight-node.scrollTop-node.clientHeight<=32)more();}}
   notFoundContent={<span role="status">{pending?'正在读取…':failed?'读取失败':term?'没有匹配的'+label:'暂无'+label+'选项'}</span>}
   dropdownMenuClassName="pc-spec-picker-options" dropdownRender={menu=><>{menu}{(hasMore||pending&&items.length>0)&&<span className="pc-spec-picker-count" role="status">{pending?'正在读取…':`已显示 ${items.length} / ${list?.total} 项，继续下滑`}</span>}</>}
  >{items.map(row=><Select.Option key={row.id} value={row.id}>{row.name}</Select.Option>)}</Select>
  {opened&&<div className="pc-spec-picker-space" aria-hidden="true"/>}
  {failed&&<p className="inline-error" role="alert">{label}读取失败。<button type="button" className="btn ghost" onClick={()=>void query.run(request??parameters)}>重试</button></p>}
 </SourceModal>;
}
type Upload={key:string;file:File;url:string;role:ProductImageRole|null;colorId:string|null;replace:ProductEditorImage|null;order:number;uploadId:string|null;error:string|null};
type MetadataOverride={readonly id:string;readonly expectedVersion:number;readonly role:ProductImageRole|null;readonly colorId:string|null;readonly displayOrder:number};
async function compressImageIfNeeded(file:File):Promise<File>{
 if(file.size<=8*1024*1024||typeof createImageBitmap!=='function')return file;
 try{
  const bitmap=await createImageBitmap(file);
  const maxEdge=2400,scale=Math.min(1,maxEdge/Math.max(bitmap.width,bitmap.height));
  const width=Math.max(1,Math.round(bitmap.width*scale)),height=Math.max(1,Math.round(bitmap.height*scale));
  const canvas=document.createElement('canvas');canvas.width=width;canvas.height=height;
  const ctx=canvas.getContext('2d');if(!ctx){bitmap.close();return file;}
  ctx.drawImage(bitmap,0,0,width,height);bitmap.close();
  for(const quality of [0.85,0.72]){
   const blob=await new Promise<Blob|null>(resolve=>canvas.toBlob(resolve,'image/jpeg',quality));
   if(blob&&blob.size<=8*1024*1024)return new File([blob],file.name.replace(/\.[^.]+$/,'')+'.jpg',{type:'image/jpeg'});
  }
 }catch{ /* fall through to validation */ }
 return file;
}
export function useEditorMedia(p:{scope:ReadScope;productId:string|null;version:number|null;capability:ProductEditorCapability;controller:ProductEditorController;active:boolean;locked:boolean;changed:()=>void;denied:(e:HttpQueryError)=>void}){
 const [uploads,setUploads]=useState<Upload[]>([]),[removed,setRemoved]=useState<ProductEditorImage[]>([]),[promotedMainId,setPromotedMainId]=useState<string|null>(null),[error,setError]=useState('');const rows=useRef(uploads);rows.current=uploads;const urls=useRef(new Set<string>()),requests=useRef(new Map<string,AbortController>()),alive=useRef(false);
 const parameters={productId:p.productId??''};const metadata=useProductRead(p.scope,p.capability.media?.readImages,parameters,p.active&&!!p.productId,p.denied);const native=metadata.snapshot.success?.data;
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;for(const r of requests.current.values())r.abort();queueMicrotask(()=>{if(!alive.current){for(const url of urls.current)URL.revokeObjectURL(url);urls.current.clear();}});};},[]);
 const upload=async(row:Upload)=>{if(!p.capability.mediaUpload)return;const own=new AbortController();requests.current.get(row.key)?.abort();requests.current.set(row.key,own);const signal=AbortSignal.any([own.signal,p.scope.signal]);try{const prepared=await compressImageIfNeeded(row.file);if(signal.aborted||!alive.current)return;if(prepared.size>8*1024*1024){setUploads(old=>old.map(x=>x.key===row.key?{...x,error:'图片太大，自动压缩后仍超过 8 MB，请换一张再试。'}:x));return;}const result=await p.capability.mediaUpload({file:prepared,productId:p.productId,commandKey:p.controller.reserveRequestKey(),uploadKey:row.key,signal});if(!signal.aborted&&alive.current)setUploads(old=>old.map(x=>x.key===row.key?{...x,file:prepared,uploadId:result.uploadId,error:null}:x));}catch(e){if(signal.aborted||!alive.current)return;if((e instanceof HttpQueryError||e instanceof ProductMaintenanceError)&&(e.kind==='forbidden'||e.kind==='unauthenticated')){p.denied(e instanceof HttpQueryError?e:new HttpQueryError(e.kind,e.code));p.scope.dispose();}else setUploads(old=>old.map(x=>x.key===row.key?{...x,error:e instanceof Error?e.message:'图片准备失败'}:x));}finally{if(requests.current.get(row.key)===own)requests.current.delete(row.key);}};
 const removeUpload=(key:string)=>{requests.current.get(key)?.abort();requests.current.delete(key);const row=rows.current.find(x=>x.key===key);if(row){URL.revokeObjectURL(row.url);urls.current.delete(row.url);}setUploads(old=>old.filter(x=>x.key!==key));};
 const add=(files:File[],role:ProductImageRole|null,colorId:string|null,replaceId?:string)=>{if(p.locked)return;setError('');const oldUpload=replaceId?rows.current.find(x=>x.key===replaceId):null;const replacement=oldUpload?.replace??(replaceId?native?.images.find(x=>x.id===replaceId)??null:null);if(!role&&!replacement){setError('新增图片请选择分类。');return;}if(p.productId&&(!native||native.version!==p.version)){setError('请先重新读取当前商品的图片资料。');return;}let nextOrder=Math.max(-1,...(native?.images??[]).map(x=>x.displayOrder),...rows.current.map(x=>x.order))+1;const picked=role==='MAIN'?files.slice(0,1):files;for(const rawFile of picked){if(!['image/png','image/jpeg','image/webp'].includes(rawFile.type)){setError('支持 PNG、JPEG、WebP 格式图片。');continue;}if(oldUpload)removeUpload(oldUpload.key);const key=p.capability.newRequestKey(),url=URL.createObjectURL(rawFile);urls.current.add(url);const row:Upload={key,file:rawFile,url,role,colorId,replace:replacement,order:replacement?.displayOrder??nextOrder++,uploadId:null,error:null};if(role==='MAIN'&&!replacement)setPromotedMainId(null);setUploads(old=>[...(role==='MAIN'&&!replacement?old.map(x=>x.role==='MAIN'?{...x,role:'DETAIL' as const}:x):old),row]);p.changed();void upload(row);}};
 const setMain=(id:string)=>{if(p.locked)return;const pendingUpload=rows.current.find(x=>x.key===id);if(pendingUpload){setPromotedMainId(null);setUploads(old=>old.map(x=>x.key===id?{...x,role:'MAIN',colorId:null}:x.role==='MAIN'?{...x,role:'DETAIL'}:x));p.changed();return;}const existing=native?.images.find(x=>x.id===id);if(!existing)return;setPromotedMainId(existing.role==='MAIN'&&existing.colorId===null?null:existing.id);setUploads(old=>old.map(x=>x.role==='MAIN'?{...x,role:'DETAIL'}:x));p.changed();};
 const hasPendingMain=uploads.some(x=>x.role==='MAIN');
 const activePromoted=promotedMainId&&!removed.some(r=>r.id===promotedMainId)&&!uploads.some(u=>u.replace?.id===promotedMainId)?native?.images.find(x=>x.id===promotedMainId)??null:null;
 const metadataChanges:MetadataOverride[]=[];
 for(const img of native?.images??[]){if(removed.some(r=>r.id===img.id)||uploads.some(u=>u.replace?.id===img.id))continue;if(activePromoted&&img.id===activePromoted.id){if(img.role!=='MAIN'||img.colorId!==null)metadataChanges.push({id:img.id,expectedVersion:img.version,role:'MAIN',colorId:null,displayOrder:img.displayOrder});}else if(img.role==='MAIN'&&(hasPendingMain||activePromoted)){metadataChanges.push({id:img.id,expectedVersion:img.version,role:'DETAIL',colorId:null,displayOrder:img.displayOrder});}}
 const overrideMap=new Map(metadataChanges.map(x=>[x.id,x] as const));
 const changes:ProductImageChange[]=[...removed.map(x=>({action:'REMOVE' as const,id:x.id,expectedVersion:x.version})),...metadataChanges.map(x=>({action:'EDIT_METADATA' as const,...x})),...uploads.filter(x=>x.uploadId).map(x=>x.replace?{action:'REPLACE' as const,id:x.replace.id,expectedVersion:x.replace.version,uploadId:x.uploadId!,role:x.role,colorId:x.colorId,displayOrder:x.order}:{action:'ADD' as const,uploadId:x.uploadId!,role:x.role!,colorId:x.colorId,displayOrder:x.order})];
 const canEdit=!!p.capability.mediaUpload&&!p.locked&&(!p.productId||!!native&&native.version===p.version);
 const images=[...(native?.images??[]).filter(x=>!removed.some(r=>r.id===x.id)&&!uploads.some(r=>r.replace?.id===x.id)).map((x,index)=>{const over=overrideMap.get(x.id);const effRole=over?over.role:x.role,effColor=over?over.colorId:x.colorId;return {id:x.id,label:`${effRole??'未分类图片'} ${index+1}`,thumbnailUrl:x.thumbnailState==='READY'?x.thumbnailUrl??'':'',role:effRole,colorId:effColor};}),...uploads.map(x=>({id:x.key,label:x.file.name,thumbnailUrl:x.url,role:x.role,colorId:x.colorId,uploading:!x.uploadId&&!x.error}))];
 return {changes,isUploading:()=>requests.current.size>0,pending:uploads.some(x=>!x.uploadId),dirty:uploads.length>0||removed.length>0||metadataChanges.length>0,render:(colors:readonly {id:string;label:string}[])=> <>{p.productId&&<ReadNotice phase={metadata.snapshot.phase} retry={()=>void metadata.query.run(parameters)} cancel={()=>metadata.query.cancel()}/>} {native&&native.version!==p.version&&<p role="alert">图片与商品版本不一致，请重新读取图片资料后修改。<button type="button" className="btn ghost" disabled={p.locked} onClick={()=>void metadata.query.run(parameters)}>重新读取图片资料</button></p>}{error&&<p className="inline-error" role="alert">{error}</p>}{(!p.productId||native)&&<ProductPhotos images={images} colors={colors} scope={p.scope} denied={p.denied} {...(!canEdit?{unavailableEditReason:p.locked?'当前图片操作已锁定，暂不能添加图片。':!p.capability.mediaUpload?'当前入口未接通图片暂存能力，暂不能添加图片。':'尚未确认当前商品图片版本，暂不能添加图片。'}:{})} readOriginal={async(id,signal)=>{const local=uploads.find(x=>x.key===id);if(local)return local.url;if(!p.capability.media||!p.productId)throw new Error('原图读取尚未接入');return (await p.capability.media.readOriginal({parameters:{productId:p.productId,imageId:id},signal,identity:p.scope.identity,routeInstanceId:p.scope.routeInstanceId,entityId:p.productId})).url;}} {...(canEdit?{edit:{add,setMain,remove:(id:string)=>{if(uploads.some(x=>x.key===id))removeUpload(id);else{const image=native?.images.find(x=>x.id===id);if(image)setRemoved(old=>[...old,image]);if(promotedMainId===id)setPromotedMainId(null);}p.changed();}}}:{})}/>} {uploads.filter(x=>!x.uploadId).map(x=><p key={x.key} role={x.error?'alert':'status'}>{x.file.name}：{x.error??'正在上传图片…'}{x.error&&<button type="button" className="btn ghost" disabled={p.locked} onClick={()=>{setUploads(old=>old.map(row=>row.key===x.key?{...row,error:null}:row));void upload(x);}}>重试上传</button>}<button type="button" className="btn ghost" disabled={p.locked} onClick={()=>removeUpload(x.key)}>移除</button></p>)}</>};
}
export interface EditorSizeGroupRead {
 readonly group: DictionarySizeGroup | null;
 readonly phase: string;
 readonly retry: () => void;
 readonly cancel: () => void;
}

export function EditorSizeGroupSource(p:{scope:ReadScope;reader:ProductEditorCapability['dictionaryReader'];id:string;name:string;active:boolean;denied:(e:HttpQueryError)=>void;children:(read:EditorSizeGroupRead)=>ReactNode}){
 const [started,setStarted]=useState(p.active);
 useEffect(()=>{if(p.active&&!started)setStarted(true);},[p.active,started]);
 const parameters={groupId:p.id,search:p.name};
 const {query,snapshot}=useProductRead(p.scope,async read=>{
  for(let page=1;;page++){
   read.signal.throwIfAborted();
   const data=await p.reader.readSizeGroups({...read,parameters:{search:read.parameters.search,page,pageSize:100}});
   read.signal.throwIfAborted();
   const group=data.items.find(item=>item.id===read.parameters.groupId);
   if(group)return group;
   if(page*data.pageSize>=data.total)return null;
  }
 },parameters,!!p.id&&(p.active||started),p.denied);
 return p.children({group:p.scope.active&&snapshot.phase==='success'&&snapshot.success?.parameters.groupId===p.id?snapshot.success.data:null,phase:snapshot.phase,
  retry:()=>{if(p.id)void query.run(parameters);},cancel:()=>query.cancel()});
}
export function GroupMembers(p:{active:boolean;read:EditorSizeGroupRead;children:(members:ReactNode)=>ReactNode}){
 if(!p.active)return null;
 const {group,phase,retry,cancel}=p.read;
 return p.children(<><ReadNotice phase={phase} retry={retry} cancel={cancel}/>{group&&<small className="hint">{group.sizes.map(x=>x.name).join(' / ')||'该组没有有效尺码'}</small>}{phase==='success'&&!group&&<small className="hint">所属尺码组资料未取得</small>}</>);
}
export function EditorStock(p:{active:boolean;scope:ReadScope;product:Selection;reader:ProductEditorCapability['stock'];denied:(e:HttpQueryError)=>void;open:((product:Selection)=>Promise<boolean>)|undefined}){
 const [mode,setMode]=useState<'NON_ZERO'|'ALL'>('NON_ZERO');const parameters:ProductStockOverviewQuery={productId:entityId('product',p.product.id),warehouseMode:mode};const {query,snapshot}=useProductRead<ProductStockOverviewQuery,ProductStockOverviewResult|null>(p.scope,p.reader?.readOverview,parameters,p.active,p.denied,{revalidateOnActivation:true}),data=snapshot.success?.data;
 if(!p.active)return null;
 return <><StockReadNotice phase={snapshot.phase} hasPrevious={!!data} retry={()=>void query.run(parameters)} cancel={()=>query.cancel()}/>{data&&<><div className="pc-stock-head"><strong>{data.coverage==='ALL_BUSINESS_WAREHOUSES'?'总库存':'当前可查看库存'}：{data.total.state==='KNOWN'?formatQuantity(data.total.quantity!):'未知'}</strong><div><button type="button" className="btn ghost" onClick={()=>{const next=data.warehouseMode==='ALL'?'NON_ZERO':'ALL';setMode(next);void query.run({...parameters,warehouseMode:next});}}>{data.warehouseMode==='ALL'?'仅看有库存':'查看全部仓库'}</button>{p.open&&<button type="button" className="btn ghost" onClick={()=>void p.open!(p.product)}>查看详细库存</button>}</div></div><table className="pc-stock-overview" aria-busy={snapshot.phase==='loading'}><thead><tr><th>仓库</th><th className="num">现存量</th></tr></thead><tbody>{data.items.map(row=><tr key={row.warehouseId}><td>{row.warehouseName}</td><td className="num">{row.state==='KNOWN'?formatQuantity(row.quantity!):'未知'}</td></tr>)}</tbody></table>{!data.items.length&&<div className="empty">{data.counts.unknownWarehouses?'存在未知库存，尚不能确认全仓为 0':!data.counts.authorizedWarehouses?'当前暂无可查看仓库':data.coverage==='ALL_BUSINESS_WAREHOUSES'?'各仓库当前库存为 0':'当前可查看仓库库存为 0'}</div>}</>}{snapshot.phase==='success'&&!data&&<div className="empty">商品库存资料未取得</div>}</>;
}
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
    setConfirmation('error');setError('商品已保存，但最新资料尚未确认。请重新读取商品，不要重复保存。');return;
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

 <div id="pc-editor-error" className="inline-error" role="alert">{error||write.error?.message}</div>{write.phase==='submitting'&&<p role="status">正在保存…</p>}{(write.phase==='uncertain'||write.phase==='checking')&&<p role="alert">保存结果尚未确认，请先查回原请求。<button type="button" className="btn" disabled={write.phase==='checking'} onClick={()=>void controller.recover()}>查回结果</button>{write.phase==='uncertain'&&write.recovery==='absent'&&<button type="button" className="btn" disabled={!write.command||!cap.allowedActions.includes(write.command.action)} onClick={()=>{if(write.command&&cap.allowedActions.includes(write.command.action))void controller.retryOriginal();}}>按原请求重试</button>}</p>}
 {write.phase==='committed'&&write.command?.action!=='DELETE'&&<p role={confirmation==='error'?'alert':'status'}>{confirmation==='error'?'保存已提交，最新资料读取未完成。':finished.current?'保存已确认。':'保存已提交，正在确认最新商品资料…'}{confirmation==='error'&&<button type="button" className="btn" onClick={()=>void confirmSaved()}>重新读取商品</button>}</p>}
 {barcodeFeedback&&<div role="alert" className="inline-error"><p>{barcodeFeedback.emptySpecs?'商品资料已保存，当前暂无规格/条码。':<>商品资料和规格已保存，其中 {barcodeFeedback.missing.length} 个规格暂未生成主条码。</>}</p><p>{barcodeFeedback.reason}</p>{!barcodeFeedback.emptySpecs&&<p>未生成主码的规格：{barcodeFeedback.missing.join('、')}</p>}<p>原主码、旧条码和停用状态保持不变；需要扫码前请先补齐条码。</p><button type="button" className="btn" onClick={()=>p.onSaved(barcodeFeedback.targetId)}>查看已保存商品</button></div>}
 {write.phase==='rejected'&&p.productId&&<p role="alert">保存已被拒绝，输入和原版本仍保留。{needsBaseline?'版本存在冲突，放弃修改并载入最新资料后才可再次保存。':''}{baselineStatus==='reading'?' 正在读取最新资料。':baselineStatus==='error'?' 最新资料读取失败。':''}{baselineStatus==='error'&&<button type="button" className="btn" onClick={()=>void reloadRejectedBaseline()}>重新读取基准</button>}{needsBaseline&&pendingBaseline&&<button type="button" className="btn" onClick={()=>setModal('reload')}>放弃修改并载入最新资料</button>}</p>}
 {p.productId&&!base&&write.phase==='idle'&&<ReadNotice phase={detail.snapshot.phase} retry={()=>void detail.query.run({productId:p.productId!})} cancel={()=>detail.query.cancel()}/>}
 {ready&&specsActive&&<ReadNotice phase={specs.snapshot.phase} retry={()=>void specs.query.run({productId:p.productId!})} cancel={()=>specs.query.cancel()}/>}
 <section {...tabs.panel}><fieldset disabled={busy||!ready} className="pc-editor-body pc-detail-body" style={{border:0,margin:0,minWidth:0}}>
 {!!p.productId&&!selection.fits.length&&<p role="status">未选择版型时，保存后暂不生成新规格和条码，补齐版型后即可补码。</p>}
 {tab==='base'&&<div className="pc-form-grid pc-base-grid">{field('款号 *',<input aria-label="款号" value={values.productCode} readOnly={!!base} maxLength={40} onChange={e=>change({productCode:e.target.value})} onBlur={e=>{if(base)return;const normalized=e.target.value.trim().toUpperCase();if(normalized!==values.productCode)change({productCode:normalized});}}/>)}{field('商品名称 *',<input aria-label="商品名称" value={values.name} maxLength={80} onChange={e=>change({name:e.target.value})}/>)}{field('商品分类 *',choice('categories','商品分类',values.categoryId,ids=>change({categoryId:ids[0]??''}),false,false,(ids,names)=>{const categoryId=ids.at(-1)??'';setSelectedCategoryNames(names);change({categoryId});}))}{field(base?'年份':'年份 *',choice('years','年份',values.year===null?null:String(values.year),ids=>change({year:ids[0]?Number(ids[0]):null})))}{field('季节',choice('seasons','季节',values.seasonIds===null?null:[...values.seasonIds],ids=>change({seasonIds:ids}),false,true))}{field(base?'供应商':'供应商 *',choice('suppliers','供应商',values.supplierId,ids=>change({supplierId:ids[0]??null})))}{field('厚薄（可选）',choice('thicknesses','厚薄',values.thickness,ids=>change({thickness:ids[0]??null})))}{field('领型 / 裤型（可选）',choice('collar-pants-types','领型 / 裤型',values.collarPantsType,ids=>change({collarPantsType:ids[0]??null})))}{field(base?'系统货号':'系统货号 *',<input aria-label="系统货号" aria-required={!base} placeholder={base?'不以款号代填':'请手工填写，不以款号代填'} value={values.systemItemCode??''} onChange={e=>change({systemItemCode:e.target.value||null})}/>)}{base&&field('商品状态',<label style={{display:'inline-flex',alignItems:'center',gap:6,minHeight:32}}><input type="checkbox" checked={values.enabled} onChange={e=>change({enabled:e.target.checked})}/><span>{values.enabled?'启用中（开单可选）':'已停用（新单不可选）'}</span></label>)}</div>}
 <EditorSizeGroupSource key={values.sizeGroupId||'unset'} active={tab==='specs'||tab==='barcodes'&&newProduct&&selection.colors.length>0&&selection.fits.length>0} scope={scope} reader={cap.dictionaryReader} id={values.sizeGroupId} name={labels.get(values.sizeGroupId)??''} denied={p.onAccessFailure}>{sizeGroupRead=><>
 {visited.has('specs')&&<GroupMembers active={tab==='specs'} read={sizeGroupRead}>{members=><div className="pc-spec-stack">{(['colors','fits'] as const).slice(0,1).map(kind=><section className="pc-spec-section" key={kind}><div className="pc-section-line"><h3>颜色{requiredMark}</h3><button type="button" className="btn ghost" aria-describedby={newProduct?'pc-required-color':undefined} onClick={()=>setModal(kind)}>编辑颜色</button>{newProduct&&<span id="pc-required-color" className="sr-only">新增商品必填</span>}</div><div className="pc-spec-values">{selection.colors.map(id=><span className="pc-spec-value" key={id}>{labels.get(id)??id}</span>)}{!selection.colors.length&&<span className="hint">未设置</span>}</div></section>)}<section className="pc-spec-section"><div className="pc-section-line"><h3>尺码组{requiredMark}</h3></div><div className="pc-spec-group"><span>选择尺码组</span>{choice('size-groups','尺码组',values.sizeGroupId,ids=>change({sizeGroupId:ids[0]??''}),!!base)}</div>{values.sizeGroupId&&members}</section><section className="pc-spec-section"><div className="pc-section-line"><h3>版型{requiredMark}</h3><button type="button" className="btn ghost" aria-describedby={newProduct?'pc-required-fit':undefined} onClick={()=>setModal('fits')}>编辑版型</button>{newProduct&&<span id="pc-required-fit" className="sr-only">新增商品必填</span>}</div><div className="pc-spec-values">{selection.fits.map(id=><span className="pc-spec-value" key={id}>{labels.get(id)??id}</span>)}{!selection.fits.length&&<span className="hint">未设置</span>}</div></section></div>}</GroupMembers>}
 {tab==='barcodes'&&<><div className="pc-barcode-tools">{field(newProduct?'主条码默认方案 *':'主条码默认方案',choice('barcode-schemes','主条码默认方案',values.defaultBarcodeSchemeId,ids=>{schemeTouched.current=true;change({defaultBarcodeSchemeId:ids[0]??null});}))}<button type="button" className="btn ghost" disabled={!values.defaultBarcodeSchemeId} onClick={()=>setScheme(values.defaultBarcodeSchemeId)}>查看方案</button></div>{!p.productId&&!originalCommand&&!schemeTouched.current&&cap.barcodeSchemeReader&&!!values.categoryId&&!categoryVerified&&<p role="alert">默认条码方案读取失败。<button type="button" className="btn ghost" onClick={()=>{if(!categoryVerified)void categoryTree.query.run({});else void defaultScheme.query.run({schemeId:preferredScheme});}}>重试读取方案</button></p>}<small className="hint">修改方案只影响以后新生成的条码，已有条码保持不变。</small></>}{visited.has('barcodes')&&!p.productId&&!originalCommand&&<DraftEditorBarcodes active={tab==='barcodes'} read={sizeGroupRead} groupId={values.sizeGroupId} colorIds={selection.colors} fitIds={selection.fits} names={labels}/>}
 </>}</EditorSizeGroupSource>
 {tab==='prices'&&<ProductEditorPrices values={values} disabled={busy||!ready} change={change} setError={setError}/>}
 {visited.has('barcodes')&&(!!p.productId||!!originalCommand)&&<EditorBarcodes active={tab==='barcodes'} canAddMain={!!base?.values.defaultBarcodeSchemeId&&base.references.defaultBarcodeScheme?.id===base.values.defaultBarcodeSchemeId&&!dirty&&!busy&&!needsBaseline&&cap.allowedActions.includes('EDIT')} addMain={(skuId,barcode)=>void addMainBarcode(skuId,barcode)} canSupplement={!!base&&cap.allowedActions.includes('EDIT')&&!busy} skus={base?.skus??restoredDraft?.skus??[]} barcodes={base?.barcodes??restoredDraft?.barcodes??[]} draft={barcodeDraft} names={labels} generateSkuIds={generateSkuIds} changeGenerateSkuIds={ids=>{setGenerateSkuIds(ids);setDirty(true);}} change={rows=>{setBarcodeDraft(rows);setDirty(true);}}/>}
 {tab==='images'&&(p.productId&&!base?<p role="status">尚未取得商品资料，暂不能读取图片。请先通过上方入口读取商品资料。</p>:media.render(selection.colors.map(id=>({id,label:labels.get(id)??id}))))}{base&&<EditorStock active={tab==='stock'} scope={scope} product={{id:base.productId,label:base.values.productCode+' · '+base.values.name}} reader={cap.stock} denied={p.onAccessFailure} open={p.onOpenInventory}/>} {tab==='stock'&&!base&&<div className="empty">{p.productId?'尚未取得商品资料，暂不能显示库存。':'新商品保存后可查看库存。'}</div>}
 </fieldset></section>
 {(modal==='colors'||modal==='fits')&&<SpecSelection createUnavailableReason={cap.catalogueMaintenance?.[modal]?'当前账号未获新增'+(modal==='colors'?'颜色':'版型')+'权限':'当前入口未接通新增'+(modal==='colors'?'颜色':'版型')+'能力'} scope={scope} reader={cap.reader} kind={modal} denied={p.onAccessFailure} value={selection[modal]} labels={labels} {...(p.catalogueOptions&&cap.catalogueMaintenance?.[modal]?.allowedActions.includes('CREATE')?{create:(closeChild,savedChild)=><InlineCatalogueEntry options={p.catalogueOptions!} scope={scope} capability={cap.catalogueMaintenance![modal]!} close={closeChild} guard={guard=>{childGuard.current=guard;}} accept={savedChild}/>}:{})} close={()=>setModal(null)} save={(ids,names)=>{setSelection(old=>({...old,[modal]:ids}));setLabels(names);setDirty(true);setModal(null);}}/>}
 {(modal==='delete'||modal==='discard'||modal==='reload')&&<ConfirmDialog title={modal==='delete'?'删除商品？':modal==='reload'?'重新读取商品？':unsavedChanges.leaveTitle} tone="danger" onCancel={()=>setModal(null)} onConfirm={()=>{const action=modal;setModal(null);if(action==='delete')void submit(true);else if(action==='reload'){if(pendingBaseline)p.reload(pendingBaseline);}else if(safeToLeave())p.onClose();}}><p>{modal==='delete'?'删除后，商品列表里就看不到这件商品了。':modal==='reload'?'重新读取后，没保存的修改会丢失。':unsavedChanges.leaveBody}</p></ConfirmDialog>}

 {scheme&&<SchemeConsumer scope={scope} http={p.http} onAccessFailure={p.onAccessFailure} schemeId={scheme} close={()=>setScheme(null)}/>}
 </div>;
}
export interface SourceProductEditorOptions extends ProductEditorProps {readonly http:HttpQueryOptions;readonly onCanDiscardChange?:(guard:(()=>boolean)|null)=>void;readonly onUnresolvedWriteChange?:(guard:(()=>boolean)|null)=>void;readonly onRequestClose?:()=>void;readonly catalogueOptions?:import('../catalogue/pages.tsx').CataloguePageOptions}
export function mountProductEditor(host:HTMLElement,options:SourceProductEditorOptions){
 if(!options.parent.active)return()=>{};
 const scope=new ReadScope(options.parent.identity,options.parent.routeInstanceId+':product-editor',options.productId,()=>{});
 const abort=()=>scope.dispose();options.parent.signal.addEventListener('abort',abort,{once:true});

 const root=createRoot(host);root.render(<ProductEditor {...options} parent={scope}/>);let disposed=false;
 return()=>{if(disposed)return;disposed=true;options.parent.signal.removeEventListener('abort',abort);root.unmount();scope.dispose();};
}
