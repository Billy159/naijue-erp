import type { ProductFullPageReadOnlyReader } from "../../../products/product-page-contracts.ts";
import { ExpandCaret } from '../common/ui/expand-caret.tsx';
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { InventoryCellTarget, InventoryFilter, InventoryParameters, InventoryReader, InventoryOutputReader, Selection } from '../../../inventory/contracts.ts';
import type { InventoryLedgerReader, InventoryLedgerEntry } from '../../../inventory/ledger-contracts.ts';
import { createInventoryViewQuery, totalLabel } from '../../../inventory/model.ts';
import type { ProductReadOnlyReader } from '../../../inventory/product-contracts.ts';
import type { ReadIdentity, ReadScope } from '../../../loading/read-scope.ts';
import { snapshotQueryParameters } from '../../../loading/query-parameters.ts';
import { createIndependentInventoryTotal, type IndependentTotalState } from '../../../inventory/independent-total.ts';
import { HttpQueryError } from '../../../transport/http-query.ts';
import { CandidateSelect } from './candidates.tsx';
import { SourceEmpty } from '../common/ui/source-control.tsx';
import { InventoryMatrix, defaults, type DisplaySettings } from './matrix.tsx';
import { InventoryLedger } from './ledger.tsx';
import { InventoryOutput } from './output.tsx';
import { SourceDialog } from './dialog.tsx';
import {readDisplayPreferences,saveDisplayPreferences} from './display-preferences.ts';
import { Pagination } from '../common/ui/pagination.tsx';
import { canViewProductSupplier, inventoryFilterWithoutSupplier, inventoryParametersWithoutSupplier } from '../../../products/product-supplier-visibility.ts';
export interface InventoryQuerySnapshot {readonly identity:ReadIdentity;readonly parameters:InventoryParameters}
export interface InventoryProductContext {readonly identity:ReadIdentity;readonly product:Selection;readonly previousQuery:InventoryQuerySnapshot|null}
const sameIdentity=(a:ReadIdentity,b:ReadIdentity)=>a.accountId===b.accountId&&a.sessionRevision===b.sessionRevision&&a.permissionRevision===b.permissionRevision;
export interface InventoryPageProps {
 productContext?:InventoryProductContext;
 onQueryApplied?:(snapshot:InventoryQuerySnapshot|null)=>void;
 notify?:(message:string)=>void;
 scope:ReadScope;reader:InventoryReader;productReader:ProductReadOnlyReader;outputReader:InventoryOutputReader;ledgerReader:InventoryLedgerReader;ledgerDialog:HTMLDialogElement;
 onAccessFailure:(error:HttpQueryError)=>void;onViewProduct:(product:Selection)=>void;onOpenSource?:(entry:InventoryLedgerEntry)=>boolean|Promise<boolean>;
 outputEnabled?:boolean;
 yintaiReader?:ProductFullPageReadOnlyReader;
 createWorkbook:(rows:AsyncIterable<readonly string[]>,title:string,signal:AbortSignal)=>Promise<Uint8Array<ArrayBuffer>>;
}
type Draft={readonly[K in keyof InventoryFilter]:readonly Selection[]|null};
const blank=():Draft=>({products:null,categories:null,warehouses:null,suppliers:null,fits:null,seasons:null});
const names:Record<keyof InventoryFilter,string>={products:'商品',categories:'商品分类',warehouses:'仓库',suppliers:'供应商',fits:'版型',seasons:'季节',colors:'颜色'};
const fields=[['products','product','商品','inventory-arco-select','iw-product-field'],['categories','category','商品分类','inventory-arco-category','iw-field'],['warehouses','warehouse','仓库','inventory-arco-warehouses','iw-field iw-warehouse-field']] as const;
const extras=[['suppliers','supplier','供应商'],['fits','fit','版型'],['seasons','season','季节']] as const;
const asDraft=(filter:InventoryFilter):Draft=>Object.fromEntries(Object.entries(filter).map(([key,value])=>[key,value?.length?value:null])) as Draft;
const asFilter=(draft:Draft):InventoryFilter=>Object.fromEntries(Object.entries(draft).map(([key,value])=>[key,value??[]])) as unknown as InventoryFilter;
const label=(filter:InventoryFilter,key:keyof InventoryFilter,warehouses:readonly string[])=>key==='warehouses'?warehouses.join('、')||'无可用仓库':(filter[key]??[]).map(x=>x.label).join('、')||'全部'+names[key];
export function InventoryPage(p:InventoryPageProps){
 const showSupplier=canViewProductSupplier(p.scope.identity);
 const visibleExtras=extras.filter(([key])=>showSupplier||key!=='suppliers');
 const [query,setQuery]=useState(()=>createInventoryViewQuery(p.scope,p.reader));const state=useSyncExternalStore(query.subscribe,query.getSnapshot,query.getSnapshot);
 const [intentRevision,setIntentRevision]=useState(0);
 const totalGeneration=useRef(0),[summary,setSummary]=useState<IndependentTotalState>({phase:'idle'});
 const [independentTotal]=useState(()=>createIndependentInventoryTotal(p.scope,p.reader,setSummary,error=>{
  if(error instanceof HttpQueryError&&(error.kind==='forbidden'||error.kind==='unauthenticated')){p.onAccessFailure(error);p.scope.dispose();}
 }));
 const [draft,setDraft]=useState<Draft>(blank),[more,setMore]=useState(false),[localSettings,setLocalSettings]=useState<DisplaySettings>(()=>readDisplayPreferences(p.scope.identity.accountId)),[localError,setLocalError]=useState(''),[pageSize,setPageSize]=useState<100|200|500>(100);
 useEffect(()=>setLocalSettings(readDisplayPreferences(p.scope.identity.accountId)),[p.scope.identity.accountId]);
 const settings=showSupplier?localSettings:{...localSettings,supplier:false};
 const setSettings=(value:DisplaySettings)=>{
  const next=showSupplier?value:{...value,supplier:localSettings.supplier};
  setLocalSettings(next);saveDisplayPreferences(p.scope.identity.accountId,next);
 };
 const [foldProducts,setFoldProducts]=useState<ReadonlySet<string>>(new Set()),[foldColors,setFoldColors]=useState<ReadonlySet<string>>(new Set());
 const [popover,setPopover]=useState<{kind:'settings'|'scope';anchor:HTMLElement}|null>(null),[choice,setChoice]=useState<readonly InventoryCellTarget[]|null>(null),[ledger,setLedger]=useState<InventoryCellTarget|null>(null),[output,setOutput]=useState<'export'|'print'|null>(null);
 const viewport=useRef<HTMLDivElement>(null),lastSuccess=useRef('');const success=state.success,data=success?.data,busy=state.phase==='loading';
 const dirty=!!success&&JSON.stringify(inventoryFilterWithoutSupplier(asFilter(draft),showSupplier))!==JSON.stringify(inventoryFilterWithoutSupplier(success.parameters.filter,showSupplier))||Object.entries(draft).some(([key,value])=>key!=='products'&&(showSupplier||key!=='suppliers')&&value?.length===0);
 const [originalQuery,setOriginalQuery]=useState<{parameters:InventoryParameters|null}|null>(null);const handledContext=useRef<InventoryProductContext|null>(null),reportedSuccess=useRef<typeof success>(null);
 const mounted=useRef(false);useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;totalGeneration.current++;independentTotal.cancel();query.cancel();queueMicrotask(()=>{if(!mounted.current)query.dispose();});};},[query]);
 useEffect(()=>{if(state.phase==='error'&&state.error instanceof HttpQueryError&&(state.error.kind==='forbidden'||state.error.kind==='unauthenticated')){p.onAccessFailure(state.error);p.scope.dispose();}},[state]);
 useEffect(()=>{const entry=p.productContext;let live=true;queueMicrotask(()=>{if(!live||!entry||handledContext.current===entry||!p.scope.active)return;handledContext.current=entry;if(!sameIdentity(entry.identity,p.scope.identity))return;const previous=entry.previousQuery&&sameIdentity(entry.previousQuery.identity,p.scope.identity)?snapshotQueryParameters(inventoryParametersWithoutSupplier(entry.previousQuery.parameters,showSupplier)):null;setIntentRevision(n=>n+1);setOriginalQuery({parameters:previous});const parameters:InventoryParameters={filter:{...asFilter(blank()),products:[{...entry.product}]},page:1,pageSize:previous?.pageSize??100};setDraft({...blank(),products:parameters.filter.products});setPageSize(parameters.pageSize);run(parameters);});return()=>{live=false;};},[p.productContext,query,p.scope,showSupplier]);
 useEffect(()=>{if(!success||reportedSuccess.current===success||!p.scope.active)return;reportedSuccess.current=success;p.onQueryApplied?.(Object.freeze({identity:p.scope.identity,parameters:success.parameters}));},[success,p.onQueryApplied,p.scope]);
 const returnToOriginal=()=>{setIntentRevision(n=>n+1);if(!originalQuery||!p.scope.active)return;const parameters=originalQuery.parameters;setOriginalQuery(null);setLocalError('');setPopover(null);if(parameters){setDraft(asDraft(parameters.filter));setPageSize(parameters.pageSize);run(parameters);}else{totalGeneration.current++;independentTotal.reset();query.dispose();setQuery(createInventoryViewQuery(p.scope,p.reader));setDraft(blank());setPageSize(100);p.onQueryApplied?.(null);}};
 useLayoutEffect(()=>{if(!success)return;const signature=JSON.stringify(success.parameters);if(signature!==lastSuccess.current){lastSuccess.current=signature;viewport.current?.scrollTo({top:0,left:0});setFoldProducts(new Set());setFoldColors(new Set());}},[success]);
 function run(parameters?:InventoryParameters, refreshTotal=true){setPopover(null);if(!parameters){const empty=(Object.keys(draft) as (keyof Draft)[]).find(key=>key!=='products'&&(showSupplier||key!=='suppliers')&&draft[key]?.length===0);if(empty){setLocalError('请至少选择一个'+names[empty]+'，或勾选「全部'+names[empty]+'」');return;}parameters={filter:asFilter(draft),page:1,pageSize};}setLocalError('');
  const input=inventoryParametersWithoutSupplier(parameters,showSupplier);
  const generation=refreshTotal?++totalGeneration.current:totalGeneration.current;
  if(refreshTotal)independentTotal.reset();
  void query.run(input).then(outcome=>{
   if(refreshTotal&&generation===totalGeneration.current&&mounted.current&&outcome.status==='success'
     &&outcome.data.allMatchesTotal===undefined)void independentTotal.start(input);
  });
 }

 const toggle=(set:React.Dispatch<React.SetStateAction<ReadonlySet<string>>>,id:string)=>set(old=>{const next=new Set(old);next.has(id)?next.delete(id):next.add(id);return next;});
 const field=(key:keyof Draft,kind:typeof fields[number][1]|typeof extras[number][1],caption:string,id:string,className:string)=> <div className={className} key={key}>{className==='iw-extra-field'?null:<label>{caption}</label>}<div id={id} className={key==='products'?'iw-product-select-host':key==='categories'?'iw-category-select-host':'iw-filter-host'}><CandidateSelect {...(p.notify?{notify:p.notify}:{})} intentRevision={intentRevision} kind={kind} value={draft[key]??null} categoryIds={(draft.categories??[]).map(x=>x.id)} scope={p.scope} reader={p.reader} productReader={p.productReader} onAccessFailure={p.onAccessFailure} onChange={value=>setDraft(old=>({...old,[key]:value?.length?value:null}))}/></div></div>;
 const showCell=(targets:readonly InventoryCellTarget[])=>{if(targets.length===1)setLedger(targets[0]!);else if(targets.length>1)setChoice(targets);};
 const quantity=ledger&&data?.products.find(x=>x.id===ledger.productId)?.colorFits.find(x=>x.color.id===ledger.color.id&&x.fit.id===ledger.fit.id)?.rows.find(x=>x.warehouse.id===ledger.warehouse.id)?.cells[ledger.size.id];
 const total=data?.allMatchesTotal??(summary.phase==='ready'?summary.total:undefined);
 const paginationSummary=data?(total?(total.completeness==='complete'?`合计：${totalLabel(total)} 件`:`合计：${totalLabel(total)}`):summary.phase==='error'?<>合计读取失败，<button type="button" className="tc-totals-retry" disabled={busy} onClick={()=>success&&void independentTotal.start(success.parameters)}>重试</button></>:(summary.phase==='loading'||busy)?'合计计算中…':'合计未取得'):null;
 const outputEnabled=p.outputEnabled!==false;
 const outputUnavailable=outputEnabled?undefined:'当前发布模式未开放库存导出和打印。';
 if(state.phase==='disposed'||!p.scope.active)return null;
 return <><div className="iw-workbench"><div className="gold-head iw-head"><h1>库存状况表</h1><div className="actions iw-head-actions">{originalQuery&&<button className="btn iw-head-action" onClick={returnToOriginal}>返回原查询</button>}<button className="btn iw-head-action" disabled={!outputEnabled||!data||busy} title={outputUnavailable} onClick={()=>{if(outputEnabled)setOutput('export');}}>导出</button><button className="btn iw-head-action" disabled={!success||busy} onClick={()=>success&&run(success.parameters)}>刷新</button><button className="btn iw-head-action" disabled={!outputEnabled||!data||busy} title={outputUnavailable} onClick={()=>{if(outputEnabled)setOutput('print');}}>打印</button></div></div>
 <section className="iw-query"><div className="iw-query-row">{fields.map(([key,kind,caption,id,className])=>field(key,kind,caption,id,className))}<div className="iw-query-actions"><button className="btn iw-filter-toggle" aria-expanded={more} aria-controls="iw-extra" onClick={()=>setMore(x=>!x)}><span className="iw-filter-icon" aria-hidden>☷</span>{more?'收起筛选':'高级筛选'}{visibleExtras.filter(([key])=>draft[key]!==null).length>0&&<span className="iw-filter-count">{visibleExtras.filter(([key])=>draft[key]!==null).length}</span>}<ExpandCaret direction={more ? 'up' : 'down'} /></button><button className="btn primary iw-query-button" disabled={busy} onClick={()=>run()}>查询</button><button className="btn iw-reset" onClick={()=>{setIntentRevision(n=>n+1);setDraft(blank());run({filter:asFilter(blank()),page:1,pageSize});}}>重置</button></div></div>{more&&<div className={showSupplier?'iw-extra':'iw-extra iw-extra-compact'} id="iw-extra">{visibleExtras.map(([key,kind,caption])=>field(key,kind,caption,'inventory-arco-'+key,'iw-extra-field'))}</div>}<div id="iw-draft-note" className={'iw-query-note'+(dirty?' iw-pending':'')}>{dirty?'条件已修改，点击“查询”更新结果。':''}</div></section>
 <div className="iw-result-tools">{data&&<div className="iw-stats"><span className="iw-stats-label">{busy?'正在查询':'查询结果'}</span><span>{busy?'正在更新库存结果…':<>{data.exactTotalProducts.toLocaleString('zh-CN')} 款商品 · {data.warehouseLabels.length} 个仓库 · 库存 {total?<strong>{totalLabel(total)}</strong>:summary.phase==='error'?<><span role="status">合计读取失败</span> <button type="button" className="btn iw-scope-link" onClick={()=>success&&void independentTotal.start(success.parameters)}>重试合计</button></>:<span role="status">{summary.phase==='loading'?'合计计算中':'合计未取得'}</span>}</>}</span>{!busy&&<button className="btn iw-scope-link" title="看看这次用了哪些条件" onClick={e=>{const anchor=e.currentTarget;setPopover(old=>old?.kind==='scope'?null:{kind:'scope',anchor});}}>查看条件</button>}</div>}<div className="actions iw-result-actions">{data&&!busy&&<button className="btn iw-plain-action" onClick={()=>setFoldProducts(old=>old.size===data.products.length?new Set():new Set(data.products.map(x=>x.id)))}>{foldProducts.size===data.products.length?'展开':'折叠'}</button>}<button className="btn iw-plain-action" onClick={e=>{const anchor=e.currentTarget;setPopover(old=>old?.kind==='settings'?null:{kind:'settings',anchor});}}>显示设置</button></div></div>
 {(localError||state.phase==='error')&&<div className="iw-state iw-error" role="alert">{localError||'库存读取失败，请重试。'}{state.phase==='error'&&<button className="btn" onClick={()=>state.request&&run(state.request.parameters)}>重试</button>}{data?'　仍显示上一次查询结果。':''}</div>}
 <div ref={viewport} id="iw-results" className={data?'mx-results':''} tabIndex={0} aria-label="库存矩阵，可横向及纵向滚动" aria-busy={busy} style={{position:'relative'}}>{busy&&<div className="iw-loading" role="status"><span className="iw-spinner" aria-hidden/><strong>正在查询库存</strong><span>请稍候，正在整理商品与仓库数据…</span></div>}{data?<div hidden={busy}>{data.products.length?<InventoryMatrix visible={!busy} data={data} settings={settings} viewport={viewport} foldProducts={foldProducts} foldColors={foldColors} toggleProduct={id=>toggle(setFoldProducts,id)} toggleColor={id=>toggle(setFoldColors,id)} onCell={showCell} onProduct={p.onViewProduct}/>:<SourceEmpty title="暂无符合条件的库存" description="调整筛选条件后重新查询。"/>}</div>:!busy&&state.phase!=='error'&&<SourceEmpty title="等待查询" description="设置筛选条件后，点击「查询」查看库存。"/>}</div>
 <Pagination hideTotal summary={paginationSummary} page={data?.page??1} size={data?.pageSize??pageSize} total={data?.exactTotalProducts??null} busy={busy} change={page=>success&&run({...success.parameters,page},false)} sizeChange={size=>{setPageSize(size as 100|200|500);if(success)run({...success.parameters,page:1,pageSize:size as 100|200|500},false);}}/>
 </div>
 {popover&&<SourcePopover anchor={popover.anchor} close={()=>setPopover(null)} scope={popover.kind==='scope'}>{popover.kind==='scope'&&data&&success?<><header className="iw-pop-head iw-scope-head"><strong>这次的查询条件</strong><button type="button" className="btn" aria-label="关闭查询条件" onClick={()=>setPopover(null)}>×</button></header><div className="iw-pop-body iw-scope"><ul className="iw-scope-list">{(Object.keys(names) as (keyof InventoryFilter)[]).filter(key=>key!=='colors'&&(showSupplier||key!=='suppliers')).map(key=><li key={key}><strong>{names[key]}：</strong><span>{label(success.parameters.filter,key,data.warehouseLabels)}</span></li>)}</ul><p>翻页不会改这些条件。</p></div></>:<><div className="iw-pop-head"><strong>商品辅助字段</strong></div><div className="iw-settings">{([['category','商品分类'],['supplier','供应商'],['fit','版型'],['sizeGroup','尺码组'],['season','季节']] as const).filter(([key])=>showSupplier||key!=='supplier').map(([key,name])=><label key={key}><input type="checkbox" checked={settings[key]} onChange={e=>{setSettings({...settings,[key]:e.target.checked});if(key==='fit'){setFoldColors(new Set());if(success)run(success.parameters,false);}}}/>{name}</label>)}</div><div className="iw-pop-head"><strong>汇总显示</strong></div><div className="iw-settings">{([['subtotal','颜色小计'],['total','商品合计'],['sizeDescription','显示尺码组说明']] as const).map(([key,name])=><label key={key}><input type="checkbox" checked={settings[key]} onChange={e=>setSettings({...settings,[key]:e.target.checked})}/>{name}</label>)}</div><footer><button className="btn ghost" onClick={()=>{const changed=settings.fit!==defaults.fit;setSettings(defaults);if(changed&&success)run(success.parameters,false);}}>恢复默认</button><button className="btn ghost" onClick={()=>setPopover(null)}>关闭</button></footer></>}</SourcePopover>}
 {choice&&<SourceDialog className="" label="看哪个版型的库存流水？" close={()=>setChoice(null)}><h3>看哪个版型的库存流水？</h3>{choice.map(target=><button className="btn" key={target.skuId} onClick={()=>{setChoice(null);setLedger(target);}}>{target.fit.label} · {target.productLabel}</button>)}<button className="btn" onClick={()=>setChoice(null)}>关闭</button></SourceDialog>}
 {ledger&&quantity&&<InventoryLedger key={ledger.skuId+'|'+ledger.warehouse.id} target={ledger} quantity={quantity.state==='known'?quantity.quantity:null} scope={p.scope} reader={p.ledgerReader} dialog={p.ledgerDialog} onAccessFailure={p.onAccessFailure} {...(p.onOpenSource?{onOpenSource:p.onOpenSource}:{})} close={()=>setLedger(null)}/>}
 {outputEnabled&&output&&success&&<InventoryOutput {...(p.yintaiReader?{yintaiReader:p.yintaiReader}:{})} scope={p.scope} reader={p.outputReader} filter={inventoryFilterWithoutSupplier(success.parameters.filter,showSupplier)} settings={settings} kind={output} onAccessFailure={p.onAccessFailure} createWorkbook={p.createWorkbook} close={()=>setOutput(null)}/>}
 </>;
}
function SourcePopover(p:{anchor:HTMLElement;scope:boolean;close:()=>void;children:ReactNode}){
 const node=useRef<HTMLDivElement>(null);useLayoutEffect(()=>{if(p.scope)return;const el=node.current!;const r=p.anchor.getBoundingClientRect(),width=Math.min(p.scope?520:360,innerWidth-24),below=innerHeight-r.bottom-16,above=r.top-16,up=below<230&&above>below;Object.assign(el.style,p.scope?{position:'fixed',width:width+'px',left:'50%',top:'50%',transform:'translate(-50%,-50%)',maxHeight:'calc(100dvh - 32px)'}:{position:'fixed',width:width+'px',left:Math.max(8,Math.min(r.left,innerWidth-width-8))+'px',maxHeight:Math.max(100,Math.min(450,up?above:below))+'px',top:up?'auto':r.bottom+5+'px',bottom:up?innerHeight-r.top+5+'px':'auto'});el.querySelector<HTMLElement>('input,button')?.focus();const outside=(e:PointerEvent)=>{if(!el.contains(e.target as Node)&&!p.anchor.contains(e.target as Node))p.close();};const key=(e:KeyboardEvent)=>{if(e.key==='Escape'){e.preventDefault();p.close();}};document.addEventListener('pointerdown',outside);document.addEventListener('keydown',key);return()=>{document.removeEventListener('pointerdown',outside);document.removeEventListener('keydown',key);if(p.anchor.isConnected)p.anchor.focus({preventScroll:true});};},[p.anchor,p.scope]);if(p.scope)return <SourceDialog className="iw-pop iw-scope-dialog" kind="scope" label="这次的查询条件" close={p.close}>{p.children}</SourceDialog>;return createPortal(<div ref={node} className="iw-pop" data-kind={p.scope?'scope':'settings'} role="dialog" aria-label={p.scope?'这次的查询条件':'显示设置'}>{p.children}</div>,document.body);
}
