import { copyProductCode } from '../../../../src/components/copy-product-code.ts';
import { renderTreeFilterTag } from '../common/ui/tree-filter-tag.tsx';
import { PRODUCT_MANAGEMENT_MAX_SELECTIONS } from '../../../../../../packages/application/src/product-management-query-validation.ts';
import { BoundedReadPool,runBoundedReads } from '../../../../src/loading/bounded-read-pool.ts';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import TreeSelect from '@arco-design/web-react/es/TreeSelect';
import Select from '@arco-design/web-react/es/Select';
import type { SelectHandle } from '@arco-design/web-react/es/Select/interface';
import Tag from '@arco-design/web-react/es/Tag';
import { IconSearch } from '@arco-design/web-react/icon';
import type { ProductManagementReader, ProductManagementCandidateKind, ProductManagementCandidatePage, ProductManagementCandidateQuery } from '../../../../src/products/contracts.ts';
import type { Selection } from '../../../../src/inventory/contracts.ts';
import type { ProductReadOnlyReader } from '../../../../src/inventory/product-contracts.ts';
import type { ReadScope } from '../../../../src/loading/read-scope.ts';
import { LatestQuery } from '../../../../src/loading/latest-query.ts';
import { HttpQueryError } from '../../../../src/transport/http-query.ts';
import { SourceControl } from '../common/ui/source-control.tsx';
import { categoryCss,filterCss,productCss } from '../inventory/source-control-css.ts';
import { ProductCandidatePreview } from './preview.tsx';
import { productCollarOptions, productTrouserOptions } from './attribute-options.ts';
export const filterLabels={product:'商品',category:'商品分类',year:'年份',season:'季节',supplier:'供应商',fit:'版型',thickness:'厚薄',shape:'领型 / 裤型'};
const collarRoots=new Set(['T恤','衬衫','卫衣','毛衫','夹克','风衣','派克','大衣','西服','保暖服装','皮革服装','毛皮服装']);
const trouserRoots=new Set(['长裤','短裤','中裤']);
const collarCodes=new Set<string>(productCollarOptions.map(([code])=>code));
const trouserCodes=new Set<string>(productTrouserOptions.map(([code])=>code));
const shapeLabelMap=new Map<string,string>([...productCollarOptions,...productTrouserOptions]);
function allowedShapeCodesForCategories(categories:readonly Selection[]|null|undefined, meta:ReadonlyMap<string,{label:string;parentLabel?:string}>|undefined):Set<string>|null{
 if(!categories||categories.length===0)return null;
 let allowCollar=false,allowTrouser=false;
 for(const cat of categories){
  const info=meta?.get(cat.id);
  const leaf=info?.label??cat.label;
  const root=info?.parentLabel??leaf;
  if(trouserRoots.has(root)||(root==='西服'&&leaf==='西裤'))allowTrouser=true;
  if(collarRoots.has(root)||(root==='内着'&&leaf==='内衣'))allowCollar=true;
 }
 const allowed=new Set<string>();
 if(allowCollar)for(const c of collarCodes)allowed.add(c);
 if(allowTrouser)for(const c of trouserCodes)allowed.add(c);
 return allowed;
}
interface Props {notify?:(message:string)=>void;intentRevision?:number;kind:ProductManagementCandidateKind;value:readonly Selection[]|null;selectedCategories?:readonly Selection[]|null;categoryMeta?:ReadonlyMap<string,{label:string;parentLabel?:string}>;onCategoryMeta?:(rows:readonly {id:string;label:string;parentLabel?:string}[])=>void;scope:ReadScope;reader:ProductManagementReader;productReader:ProductReadOnlyReader;change:(value:readonly Selection[]|null)=>void;denied:(e:HttpQueryError)=>void}
import { categoryFilterRoots, useVerifiedCategoryParents } from '../inventory/category-parent-verification.ts';
import { ALL_FILTER_VALUE as ALL,checkedFilterValues,resolveFilterSelection,assertSelectionBudget,pasteCodes,SelectionBudgetError } from '../inventory/filter-selection.ts';
/** Original productFilterBridges consumers; server pages replace local directory arrays. */
export function ProductFilter(p:Props){return <SourceControl css={p.kind==='product'?productCss:p.kind==='category'?categoryCss:filterCss}>{(portal,host)=><Control {...p} portal={portal} host={host}/>}</SourceControl>;}
function Control(p:Props&{portal:HTMLElement;host:HTMLElement}){
 const [query]=useState(()=>new LatestQuery<ProductManagementCandidateQuery,ProductManagementCandidatePage>({scope:p.scope,execute:read=>p.reader.readCandidates(read)}));const state=useSyncExternalStore(query.subscribe,query.getSnapshot,query.getSnapshot);
 const [open,setOpen]=useState(false),[search,setSearch]=useState(''),[items,setItems]=useState<ProductManagementCandidatePage['items']>([]),[loaded,setLoaded]=useState<{search:string;page:number;total:number}|null>(null),[width,setWidth]=useState(300),[previewId,setPreview]=useState('');
 const alive=useRef(false),current=useRef(p);current.current=p;const searchRef=useRef(search);searchRef.current=search;const paste=useRef<AbortController|null>(null);const notify=(text:string)=>{if(p.scope.active)p.notify?.(text);};
 const select=useRef<SelectHandle|null>(null),selectionRequest=useRef<AbortController|null>(null);
 const previewFrame=useRef<number|null>(null),previewIntent=useRef(0);
 const cancelPreview=()=>{previewIntent.current++;if(previewFrame.current!==null)cancelAnimationFrame(previewFrame.current);previewFrame.current=null;};
 useLayoutEffect(()=>{cancelPreview();return cancelPreview;},[open,search,p.intentRevision,p.scope]);
 const [pool]=useState(()=>new BoundedReadPool());const pasteGeneration=useRef(0);
 const invalidatePaste=()=>{pasteGeneration.current++;paste.current?.abort();paste.current=null;};
 const pasteIntent=JSON.stringify([p.value,p.intentRevision]);
 useLayoutEffect(()=>{invalidatePaste();selectionRequest.current?.abort();return()=>{invalidatePaste();selectionRequest.current?.abort();};},[pasteIntent,p.scope]);
 const [selecting,setSelecting]=useState(false);
 useEffect(()=>()=>selectionRequest.current?.abort(),[p.value,search]);
 const historyKey='inventory-search:'+p.scope.identity.accountId;const [history,setHistory]=useState<string[]>(()=>{try{const data=JSON.parse(localStorage.getItem(historyKey)??'[]');return Array.isArray(data)?data.filter((x):x is string=>typeof x==='string').slice(0,15):[];}catch{return [];}});
 const remember=(codes:string[])=>{const rows=[...new Set([...codes,...history])].slice(0,15);setHistory(rows);try{localStorage.setItem(historyKey,JSON.stringify(rows));}catch{}};
 const run=(page=1)=>query.run({kind:p.kind,search,page,pageSize:20,selectedIds:[]});
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;cancelPreview();query.cancel();paste.current?.abort();selectionRequest.current?.abort();queueMicrotask(()=>{if(!alive.current)query.dispose();});};},[query]);
 useEffect(()=>{if(!open||p.kind==='product'&&!search.trim())return;setItems([]);setLoaded(null);const timer=setTimeout(()=>void run(),search?180:0);return()=>{clearTimeout(timer);query.cancel();};},[open,search]);
 useEffect(()=>{if(state.phase==='success'&&state.success?.parameters.search===searchRef.current){const data=state.success.data;if(p.kind==='category'&&p.onCategoryMeta)p.onCategoryMeta(data.items.map(x=>({id:x.id,label:x.label,...(x.parentLabel?{parentLabel:x.parentLabel}:{})}) ));setItems(old=>data.page===1?data.items:[...new Map([...old,...data.items].map(x=>[x.id,x])).values()]);setLoaded({search:state.success.parameters.search,page:data.page,total:data.exactTotal});}if(state.phase==='error'&&state.error instanceof HttpQueryError&&(state.error.kind==='forbidden'||state.error.kind==='unauthenticated')){p.denied(state.error);p.scope.dispose();}},[state]);
 useLayoutEffect(()=>{const ro=new ResizeObserver(()=>setWidth(p.host.getBoundingClientRect().width));ro.observe(p.host);setWidth(p.host.getBoundingClientRect().width);return()=>ro.disconnect();},[p.host]);
 const verifiedParents=useVerifiedCategoryParents({scope:p.scope,items,active:open&&p.kind==='category'&&loaded?.search===search,intent:search,denied:p.denied,lookup:(parent,page,signal)=>p.reader.readCandidates({parameters:{kind:'category',search:'',page,pageSize:20,selectedIds:[parent.id]},signal,identity:p.scope.identity,routeInstanceId:p.scope.routeInstanceId,entityId:null})});
 const selected=p.value??[],allLabel=p.kind==='category'?'全部分类':'全部'+filterLabels[p.kind];
 const shapeAllowed=p.kind==='shape'?allowedShapeCodesForCategories(p.selectedCategories,p.categoryMeta):null;
 const visibleItems=useMemo(()=>{
  if(p.kind!=='shape')return items;
  return items.filter(item=>!shapeAllowed||shapeAllowed.has(item.id)||(!collarCodes.has(item.id)&&!trouserCodes.has(item.id)))
   .map(item=>({...item,label:shapeLabelMap.get(item.id)??item.label}));
 },[items,p.kind,shapeAllowed]);
 const names=new Map([[ALL,allLabel],...visibleItems.map(x=>[x.id,x.label] as const),...verifiedParents.map(x=>[x.id,x.label] as const),...selected.map(x=>[x.id,shapeLabelMap.get(x.id)??x.label] as const)]);
 const count=useMemo(()=>{const c=document.createElement('canvas').getContext('2d');if(!c)return 1;c.font='13px Arial';const widths=selected.slice(0,3).map(x=>Math.min(c.measureText(x.label).width+37,width-50));for(let n=Math.min(3,selected.length);n>1;n--)if(widths.slice(0,n).reduce((a,b)=>a+b,0)+(n-1)*4+(selected.length>n?92:42)<=width)return n;return 1;},[p.value,width]);
 const change=(raw:unknown)=>{invalidatePaste();const ids=(Array.isArray(raw)?raw:[]).map(x=>typeof x==='string'?x:(x as {value:string}).value).filter(x=>x!==ALL);const known=new Map([...items,...selected].map(x=>[x.id,x]));const next=ids.map(id=>known.get(id)).filter((x):x is Selection=>!!x).map(x=>({id:x.id,label:p.kind==='product'&&'code'in x&&typeof x.code==='string'?x.code:x.label}));try{assertSelectionBudget(next,PRODUCT_MANAGEMENT_MAX_SELECTIONS);}catch(e){notify((e as Error).message);return;}p.change(p.kind==='product'&&!next.length?null:next);if(p.kind==='product')remember(next.map(x=>x.label));setSearch('');requestAnimationFrame(()=>select.current?.focus());};
 const saveHistory=(rows:string[])=>{setHistory(rows);try{localStorage.setItem(historyKey,JSON.stringify(rows));}catch{}};
 const resolveCodes=async(codes:readonly string[])=>{invalidatePaste();const generation=pasteGeneration.current,own=new AbortController();paste.current=own;const signal=AbortSignal.any([own.signal,p.scope.signal]);const intent=pasteIntent,selectedBefore=[...(p.value??[])];let requests=0;const active=()=>!signal.aborted&&p.scope.active&&paste.current===own&&pasteGeneration.current===generation;try{const results=await runBoundedReads(codes,signal,async(code,_index,operationSignal)=>{for(let page=1;;page++){if(!active())throw new DOMException('已取消','AbortError');const data=await pool.read(operationSignal,()=>{if(!active())throw new DOMException('已取消','AbortError');if(++requests>400)throw new Error('粘贴查询超过400次请求预算，当前选择已保留。');return p.reader.readCandidates({parameters:{kind:'product',search:code,page,pageSize:20,selectedIds:[]},signal:operationSignal,identity:p.scope.identity,routeInstanceId:p.scope.routeInstanceId,entityId:null});});if(!active())throw new DOMException('已取消','AbortError');const exact=data.items.filter(x=>x.code?.toLocaleLowerCase()===code.toLocaleLowerCase());if(exact.length===1)return exact[0]!;if(page*20>=data.exactTotal)return null;}});if(!active()||intent!==JSON.stringify([current.current.value,current.current.intentRevision]))return;const found=results.filter((x):x is NonNullable<typeof x>=>!!x),next=[...new Map([...selectedBefore,...found.map(x=>({id:x.id,label:x.code!}))].map(x=>[x.id,x])).values()];assertSelectionBudget(next,PRODUCT_MANAGEMENT_MAX_SELECTIONS);p.change(next);remember(found.map(x=>x.code!).reverse());setSearch('');if(found.length<codes.length)notify(`${codes.length-found.length} 个款号未匹配，已跳过`);}catch(e){if(!active())return;if(e instanceof HttpQueryError&&(e.kind==='forbidden'||e.kind==='unauthenticated')){p.denied(e);p.scope.dispose();}else notify(e instanceof Error&&!(e instanceof HttpQueryError)?e.message:'商品读取失败，请重试；当前选择已保留。');}finally{if(paste.current===own)paste.current=null;}};
 const more=(e:React.UIEvent)=>{const el=e.target as HTMLElement;if(el.scrollHeight-el.scrollTop-el.clientHeight<48&&query.getSnapshot().phase!=='loading'&&loaded?.search===search&&items.length<loaded.total)void run(loaded.page+1);};
 const notice=state.phase==='loading'?<div className="inv-filter-empty" role="status">正在读取…</div>:state.phase==='error'?<div className="inv-filter-empty" role="alert">读取失败 <button type="button" className="btn ghost" onClick={()=>void run(state.request?.parameters.page??1)}>重试</button></div>:null;
 if(p.kind==='product'){
  const preview=items.find(x=>x.id===previewId)??items[0];const category=document.getElementById('product-arco-category')?.getBoundingClientRect(),season=document.getElementById('product-arco-seasons')?.getBoundingClientRect(),rect=p.host.getBoundingClientRect();const aligned=category&&season&&Math.abs(category.top-rect.top)<3?season.right-rect.left:0;const popupWidth=Math.min(!search.trim()?width:Math.max(width+308,aligned),innerWidth-rect.left-12);
  return <Select ref={select as never} id="iw-arco-select" className={selected.length?'inv-has-tags':''} aria-label="商品搜索，多选" mode="multiple" showSearch filterOption={false} value={selected.map(x=>x.id)} inputValue={search} size="default" arrowIcon={<IconSearch/>} placeholder="商品款号 / 名称 / 系统货号" renderFormat={(_,id)=>names.get(String(id))??String(id)} renderTag={({value,closable,onClose})=><Tag className="inv-tag" closable={closable} onClose={onClose}><button type="button" className="inv-tag-copy" title={'点击复制款号 '+(names.get(String(value))??String(value))} onMouseDown={e=>e.preventDefault()} onClick={e=>{e.stopPropagation();void copyProductCode(names.get(String(value))??String(value),notify);}}>{names.get(String(value))??String(value)}</button></Tag>} maxTagCount={{count,render:n=><span className="inv-count">+{n} 更多</span>,showPopover:false}} getPopupContainer={()=>p.portal} triggerProps={{position:'bl',autoAlignPopupWidth:false,popupStyle:{width:popupWidth}}} onKeyDown={event=>{if(!['ArrowDown','ArrowUp','Home','End'].includes(event.key))return;cancelPreview();const intent=previewIntent.current;previewFrame.current=requestAnimationFrame(()=>{previewFrame.current=null;if(!alive.current||!p.scope.active||previewIntent.current!==intent)return;const active=select.current?.activeOptionValue;if(typeof active==='string'&&items.some(item=>item.id===active))setPreview(active);});}} onVisibleChange={visible=>{cancelPreview();setOpen(visible);if(!visible)invalidatePaste();}} onInputValueChange={value=>{cancelPreview();invalidatePaste();setPreview('');setSearch(value);}} onPaste={e=>{const raw=String(e.clipboardData?.getData('text')??'');let codes:string[];try{codes=pasteCodes(raw,PRODUCT_MANAGEMENT_MAX_SELECTIONS,100);}catch(error){e.preventDefault();invalidatePaste();notify((error as Error).message);return;}if(codes.length>1){e.preventDefault();void resolveCodes(codes);}}} onChange={raw=>{const recent=(raw as string[]).find(x=>String(x).startsWith('__recent__'));if(recent){const code=history[Number(recent.slice(10))];if(code)void resolveCodes([code]);return;}change(raw);}} notFoundContent={notice??<div className="inv-no-result">{loaded?.search===search&&loaded.total===0?'没有匹配商品，可继续输入':'正在读取…'}</div>}
   dropdownRender={menu=>!search.trim()?<div className="inv-history-menu"><div className="inv-menu-heading"><span>最近搜索</span>{history.length>0&&<button type="button" aria-label="清空最近搜索" onMouseDown={e=>e.preventDefault()} onClick={()=>saveHistory([])}>清空</button>}</div>{menu}</div>:<div className={preview?'inv-menu-grid':'inv-menu-grid inv-menu-grid-empty'} style={{'--inv-list-width':`${Math.min(width,Math.max(250,popupWidth-308))}px`} as React.CSSProperties}><div className="inv-menu-list" onScrollCapture={more}>{items.length>0&&<div className="inv-result-heading"><span>商品款号</span><span>商品名称</span></div>}{menu}{items.length>0&&notice}</div>{preview&&<ProductCandidatePreview key={preview.id} productId={preview.id} reader={p.productReader} scope={p.scope} portal={p.portal} onAccessFailure={p.denied}/>}</div>}>
    {!search.trim()?(history.length?history.map((text,index)=><Select.Option key={text} value={'__recent__'+index}><span className="inv-recent"><span title={text}>{text}</span><button type="button" aria-label={'删除最近搜索 '+text} onMouseDown={e=>{e.preventDefault();e.stopPropagation();}} onClick={e=>{e.stopPropagation();saveHistory(history.filter(x=>x!==text));}}>×</button></span></Select.Option>):<Select.Option disabled value="__recent_empty__">暂无最近搜索</Select.Option>):items.map(item=><Select.Option key={item.id} value={item.id} onMouseEnter={()=>setPreview(item.id)}><span className="inv-option-row"><span className="inv-option-code">{item.code}</span><span className="inv-option-name">{item.name}</span></span></Select.Option>)}
   </Select>;
 }
 const roots=categoryFilterRoots(visibleItems,verifiedParents,p.kind==='category');
 const completeCandidates=loaded?.search===search&&!search.trim()&&items.length===loaded.total;
 const checked=checkedFilterValues(p.value,visibleItems,completeCandidates,p.kind==='category'),allSelected=checked.includes(ALL);
 // choose owns clearing the search after its async selection commits; Arco's
 // earlier optionChecked reset would otherwise abort this same selection.
 const choose=async(next:unknown,extra:Parameters<typeof resolveFilterSelection>[3])=>{
  invalidatePaste();
  selectionRequest.current?.abort();const own=new AbortController();selectionRequest.current=own;const signal=AbortSignal.any([own.signal,p.scope.signal]);setSelecting(true);
  try{
   const result=await resolveFilterSelection(p.value,verifiedParents.length?[...visibleItems,...verifiedParents]:visibleItems,next,extra,async()=>{
    const result:ProductManagementCandidatePage['items'][number][]=[];for(let page=1;;page++){if(signal.aborted)throw new DOMException('已取消','AbortError');const data=await p.reader.readCandidates({parameters:{kind:p.kind,search:'',page,pageSize:20,selectedIds:[]},signal,identity:p.scope.identity,routeInstanceId:p.scope.routeInstanceId,entityId:null});result.push(...data.items);if(new Set(result.filter(item=>!('disabled'in item&&item.disabled)).map(item=>item.id)).size>PRODUCT_MANAGEMENT_MAX_SELECTIONS+1)throw new SelectionBudgetError(PRODUCT_MANAGEMENT_MAX_SELECTIONS);if(page*20>=data.exactTotal)return result;}
   },completeCandidates,PRODUCT_MANAGEMENT_MAX_SELECTIONS,p.kind==='category');
   if(!signal.aborted&&selectionRequest.current===own){p.change(result);setSearch('');}
  }catch(e){if(signal.aborted)return;if(e instanceof HttpQueryError&&(e.kind==='forbidden'||e.kind==='unauthenticated')){p.denied(e);p.scope.dispose();}else notify(e instanceof Error&&!(e instanceof HttpQueryError)?e.message:'读取完整候选失败，当前选择已保留，请重试。');}
  finally{if(selectionRequest.current===own){selectionRequest.current=null;setSelecting(false);}}
 };
 return <TreeSelect renderTag={renderTreeFilterTag} ref={select as never} loading={selecting} allowClear className={allSelected?'inv-all-selected':p.kind==='category'?'inventory-category-tree':''} aria-label={filterLabels[p.kind]+'，多选'} style={{width:'100%'}} treeData={[{key:ALL,value:ALL,title:allLabel},...roots]} treeCheckable multiple treeCheckStrictly treeCheckedStrategy={TreeSelect.SHOW_ALL} showSearch={{retainInputValueWhileSelect:false}} onSearch={()=>{ /* Remote results already filtered; bypass Arco cached local hitKeys. */ }} value={checked} inputValue={search} onInputValueChange={(value,reason)=>{if(reason!=='optionChecked')setSearch(value);}} placeholder={'搜索'+filterLabels[p.kind]} renderFormat={(_,id)=>names.get(typeof id==='string'?id:id.value)??String(id)} maxTagCount={{count:allSelected?1:count,render:n=>allSelected?null:<span className="inv-filter-count">+{n} 更多</span>,showPopover:false}} getPopupContainer={()=>p.portal} triggerProps={{position:'bl',autoAlignPopupWidth:false,popupStyle:{width:Math.min(Math.max(width,300),innerWidth-p.host.getBoundingClientRect().left-12)}}} onVisibleChange={setOpen} onChange={(next,extra)=>void choose(next,extra)} dropdownRender={menu=><div onScrollCapture={more}><div className="inv-filter-tools">{loaded?'匹配 '+(shapeAllowed?visibleItems.length:loaded.total)+' 项':'请选择'} · {allSelected?'全部':`已选 ${selected.length} 项`}</div>{menu}{notice}</div>}/>;
}
