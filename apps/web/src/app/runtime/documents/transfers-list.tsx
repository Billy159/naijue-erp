import type { InventoryReader, Selection } from '../../../inventory/contracts.ts';
import type { ProductReadOnlyReader } from '../../../inventory/product-contracts.ts';
import { CandidateSelect } from '../inventory/candidates.tsx';
import {candidateQuery,useCandidateScroll,CandidateScrollStatus} from '../common/ui/candidate-scroll.tsx';
import { ExpandCaret } from '../common/ui/expand-caret.tsx';
import {documentDateOrderMessage} from './date-order-message.ts';
import {useTransferCategoryPopover} from './transfer-category-popover.tsx';
import {Pagination} from '../common/ui/pagination.tsx';
import {renderTransferTotalsSummary,useDocumentListTotals} from './document-list-totals.tsx';
import {useState,useEffect,useLayoutEffect,useRef,useMemo,useSyncExternalStore} from 'react';
import type {ReplicaTransferSession} from './transfers-session.ts';
import {documentRowKey,type NormalTransferRow} from './normal-list-reader.ts';
import {emptyTransferFilter,type TransferFilterDraft,type TransferWarehouse,type TransferWarehouseReader,type TransferListQuery} from '../../../transfers/contracts.ts';
import {transferParameters,transferStatusLabels} from '../../../transfers/model.ts';
import {transferPageFacts,transferCount,transferUpdatedMinute,type TransferPageSize} from '../../../transfers/format.ts';
import type {ReadScope} from '../../../loading/read-scope.ts';
import {HttpQueryError,type HttpQueryOptions} from '../../../transport/http-query.ts';
import {BatchApproveDialogs,BatchSelectHeaderCell,BatchSelectRowCell,BatchStatusBar,disabledReasonForDocument,useBatchApproveController} from './batch-approve-ui.tsx';
import {SourceDate,SourceMulti} from './source-controls.tsx';
import type {TransferListViewState} from './transfers-list-state.ts';
export {newTransferListViewState} from './transfers-list-state.ts';
export type {TransferListViewState} from './transfers-list-state.ts';
export function checkedWarehouseSelection(items:readonly {readonly id:string}[],known:readonly TransferWarehouse[]):readonly TransferWarehouse[]{
 const rows=new Map<string,TransferWarehouse>(known.map(row=>[row.id,row])),seen=new Set<string>();
 return items.map(item=>{const row=rows.get(item.id);if(!row||seen.has(item.id))throw new Error('完整仓库筛选项未取得，原选择已保留。');seen.add(item.id);return row;});
}
function WarehouseFilter(p:{resetKey:number;scope:ReadScope;reader:TransferWarehouseReader;label:string;selected:readonly TransferWarehouse[];change:(items:readonly TransferWarehouse[])=>void;denied:(error:HttpQueryError)=>void}){
 const query=useMemo(()=>candidateQuery(p.scope,read=>p.reader.readWarehouses({...read,parameters:{...read.parameters,selectedIds:[],pageSize:20}})),[p.scope,p.reader]);
 const {state,data,run,next,retry}=useCandidateScroll(query);
 const resetEpoch=useRef(p.resetKey),selectedRef=useRef(p.selected);resetEpoch.current=p.resetKey;selectedRef.current=p.selected;
 useEffect(()=>{query.cancel();},[query,p.resetKey]);useEffect(()=>{if(state.error instanceof HttpQueryError&&['unauthenticated','forbidden'].includes(state.error.kind))p.denied(state.error);},[state.error]);
 const cache=useRef<readonly TransferWarehouse[]>([]);
 useEffect(()=>{if(data?.items.length)cache.current=[...new Map([...cache.current,...data.items].map(row=>[row.id,row])).values()];},[data]);
 const parsedTotal=data?.exactTotal!==undefined?Number(data.exactTotal):null;
 const totalCount=parsedTotal!==null&&Number.isSafeInteger(parsedTotal)?parsedTotal:null;
 const loadAllMatches=async(term:string,abortSignal:AbortSignal,mode:'select'|'deselect')=>{const epoch=p.resetKey,signal=AbortSignal.any([p.scope.signal,abortSignal]),current=()=>!signal.aborted&&p.scope.active&&resetEpoch.current===epoch,all:TransferWarehouse[]=[],mergedIds=new Set(selectedRef.current.map(row=>row.id));let total:string|null=null;try{for(let page=1;;page++){if(!current())throw new DOMException('已取消','AbortError');const pageData=await p.reader.readWarehouses({parameters:{search:term,selectedIds:[],page,pageSize:20},signal,identity:p.scope.identity,routeInstanceId:p.scope.routeInstanceId,entityId:null});if(!current())throw new DOMException('已取消','AbortError');if(total!==null&&total!==pageData.exactTotal)throw Error('仓库筛选项已更新，请重新搜索。');total=pageData.exactTotal;all.push(...pageData.items);if(mode==='select'){for(const row of pageData.items)mergedIds.add(row.id);if(mergedIds.size>1000)throw Error('最多1000项，当前选择已保留。');}if(BigInt(page)*20n>=BigInt(total)||pageData.items.length===0){if(BigInt(all.length)!==BigInt(total)||new Set(all.map(row=>row.id)).size!==all.length)throw Error('仓库筛选项已更新，请重新搜索。');cache.current=[...new Map([...cache.current,...all].map(row=>[row.id,row])).values()];return all.map(row=>({id:row.id,label:row.name}));}}}catch(error){if(current()&&error instanceof HttpQueryError&&['unauthenticated','forbidden'].includes(error.kind))p.denied(error);throw error;}};
 return <SourceMulti resetKey={p.resetKey} loadAllMatches={loadAllMatches} totalCount={totalCount} maxSelections={1000} allLabel="全部仓库" searchPlaceholder="搜索仓库名称…" countUnit="个仓库" summaryUnit="仓" label={p.label} selected={p.selected.map(row=>({id:row.id,label:row.name}))} items={(data?.items??[]).map(row=>({id:row.id,label:row.name}))} change={items=>p.change(checkedWarehouseSelection(items,[...cache.current,...p.selected,...(data?.items??[])]))} open={()=>run()} close={()=>query.cancel()} search={search=>run(search)} next={next} loading={state.phase==='loading'} footer={<>{state.phase==='success'&&data?.exactTotal==='0'&&<div className="inv-filter-empty">没有匹配的仓库</div>}<CandidateScrollStatus hasRows={!!data?.items.length} phase={state.phase} message="候选读取失败" retry={retry}/></>}/>;
}
export function TransfersList(p:{session:ReplicaTransferSession;view:TransferListViewState;canCreate:boolean;batchApprove?:{readonly http:HttpQueryOptions;readonly newRequestKey:()=>string;readonly canApproveRow:(row:NormalTransferRow)=>boolean};productSearch?:{readonly reader:InventoryReader;readonly productReader:ProductReadOnlyReader;readonly notify?:(message:string)=>void};open:(row:NormalTransferRow)=>void;create?:()=>void;denied:(error:HttpQueryError)=>void}){
 const query=p.session.list,state=useSyncExternalStore(query.subscribe,query.getSnapshot,query.getSnapshot),data=state.success?.data,busy=state.phase==='loading';
 const [filterResetEpoch,setFilterResetEpoch]=useState(0);
 const [draft,setDraft]=useState(p.view.draft),[applied,setApplied]=useState(p.view.applied),[more,setMore]=useState(p.view.more),[error,setError]=useState('');const scroll=useRef<HTMLDivElement>(null);
 useEffect(()=>{p.view.draft=draft;p.view.more=more;},[draft,more]);
 const execute=(parameters:TransferListQuery,chosen:TransferFilterDraft)=>{
  const snapshot=structuredClone(chosen);
  void query.run(parameters);
  const request=query.getSnapshot().request;
  if(request)p.view.requested={sequence:request.sequence,draft:snapshot};
 };
 useEffect(()=>{
  const success=state.success,requested=p.view.requested;
  if(success){
   p.view.size=success.parameters.pageSize as TransferPageSize;
   if(requested?.sequence===success.sequence){p.view.applied=requested.draft;setApplied(requested.draft);}
  }
 },[state.success]);
 useEffect(()=>{if(state.phase==='idle'||p.view.reload||p.session.needsListRefresh){p.view.reload=false;execute(transferParameters(p.view.applied,p.view.size),p.view.applied);}return()=>query.cancel();},[query]);
 useEffect(()=>{if(state.error instanceof HttpQueryError&&['unauthenticated','forbidden'].includes(state.error.kind))p.denied(state.error);},[state.error]);
 useLayoutEffect(()=>{if(scroll.current){scroll.current.scrollTop=p.view.scrollTop;scroll.current.scrollLeft=p.view.scrollLeft;}},[]);
 const categories=useTransferCategoryPopover(p.session,state.request,p.denied);
 const set=<K extends keyof TransferFilterDraft>(key:K,value:TransferFilterDraft[K])=>setDraft(old=>({...old,[key]:value}));
 const size=(state.success?.parameters.pageSize??p.view.size) as TransferPageSize;
 const run=(reset=false)=>{try{const next=reset?emptyTransferFilter():draft,parameters=transferParameters(next,size);if(reset){setDraft(next);setFilterResetEpoch(value=>value+1);}setError('');p.view.scrollTop=0;execute(parameters,next);}catch{setError(documentDateOrderMessage(draft.startDate,draft.endDate)??'请检查查询条件和日期。');}};
 const changed=JSON.stringify(draft)!==JSON.stringify(applied);
 const page=data?.page??1,facts=transferPageFacts(page,size,data?.exactTotal??null),goto=(n:number)=>{if(state.success&&n>=1&&BigInt(n)<=facts.pages){p.view.scrollTop=0;execute({...state.success.parameters,page:n},p.view.applied);}};
 const batchEnabled=!!p.batchApprove;
 const batch=useBatchApproveController<NormalTransferRow>({
  enabled:batchEnabled,...(p.batchApprove?{http:p.batchApprove.http,newRequestKey:p.batchApprove.newRequestKey}:{}),path:'/transfers/batch-approve',docLabel:'调拨单',
  signal:p.session.scope.signal,isActive:()=>p.session.scope.active,rows:data?.items??[],resetKey:`${state.success?.sequence??0}:${page}:${size}`,
  getId:r=>r.id,getVersion:r=>r.version,getNumber:r=>r.number,getSummary:r=>`${r.fromWarehouseName??'—'} → ${r.toWarehouseName??'—'}`,
  getMetric:r=>`${r.totalQuantity===null?'—':transferCount(r.totalQuantity.startsWith('-')?r.totalQuantity.slice(1):r.totalQuantity)} 件`,
  isEligible:r=>r.status==='DRAFT'&&r.dataset!=='HISTORY'&&(p.batchApprove?.canApproveRow(r)??false),
  onRefresh:()=>{if(state.success)execute({...state.success.parameters},p.view.applied);},onOpenRow:p.open,onAccessFailure:p.denied,
 });
 const batchSummaryText=useMemo(()=>{let q=0n;for(const r of batch.selectedRows)if(r.totalQuantity!==null)q+=BigInt(r.totalQuantity);return `共 ${batch.selectedRows.length} 张调拨单，涉及商品合计 ${transferCount(q.toString())} 件。`;},[batch.selectedRows]);
 const totals=useDocumentListTotals({
  scope:p.session.scope,
  busy,
  filter:state.success?.parameters.filter??null,
  exactTotal:data?.exactTotal??null,
  readRevision:data&&'readRevision'in data?data.readRevision:null,
  listSequence:state.success?.sequence??null,
  zeroTotals:{totalQuantity:'0'},
  readTotals:p.session.readTotals,
  onAccessFailure:p.denied,
  onConflictRetry:()=>{if(!busy&&state.success)execute({...state.success.parameters},p.view.applied);},
 });
 return <section className="tc-workbench tc-list"><div className="tc-head"><h1>调拨单列表</h1>{(batchEnabled||(p.canCreate&&p.create))&&<div className="actions">{batchEnabled&&<button className="btn" type="button" disabled={batch.selectedRows.length===0||batch.submitting||busy} onClick={batch.openConfirm}>{batch.selectedRows.length>0?`批量审核 (${batch.selectedRows.length})`:'批量审核'}</button>}{p.canCreate&&p.create&&<button className="btn primary" type="button" onClick={p.create}>新增调拨单</button>}</div>}</div><form id="tc-list-filter" className="tc-filters tc-filters-two-row" onSubmit={event=>event.preventDefault()}><div className="tc-filter-row tc-filter-primary"><label className="tc-date-field"><span>开始日期</span><span className="tc-arco-date-host"><SourceDate label="开始日期" value={draft.startDate} change={value=>set('startDate',value)}/></span></label><label className="tc-date-field"><span>结束日期</span><span className="tc-arco-date-host"><SourceDate label="结束日期" value={draft.endDate} change={value=>set('endDate',value)}/></span></label><label className="tc-status-field"><span>状态</span><SourceMulti resetKey={filterResetEpoch} label="状态" selected={draft.statuses.map(id=>({id,label:transferStatusLabels[id]}))} items={(['DRAFT','APPROVED','VOID'] as const).map(id=>({id,label:transferStatusLabels[id]}))} change={items=>set('statuses',items.map(item=>item.id as 'DRAFT'|'APPROVED'|'VOID'))}/></label>{(['from','to'] as const).map(key=><label key={key}><span>{key==='from'?'调出仓库':'调入仓库'}</span><WarehouseFilter resetKey={filterResetEpoch} scope={p.session.scope} reader={p.session.references} label={key==='from'?'调出仓库':'调入仓库'} selected={draft[key]} change={value=>set(key,value)} denied={p.denied}/></label>)}{p.productSearch&&<label className="tc-product-field"><span title="商品款号/名称/系统货号">商品款号/名称/系统货号</span><CandidateSelect kind="product" includeDisabled popupPosition="br" selectId="transfer-product-select" intentRevision={filterResetEpoch} value={draft.products??[]} categoryIds={[]} scope={p.session.scope} reader={p.productSearch.reader} productReader={p.productSearch.productReader} {...(p.productSearch.notify?{notify:p.productSearch.notify}:{})} onChange={(items:readonly Selection[]|null)=>set('products',items?[...items]:[])} onAccessFailure={p.denied}/></label>}<div className="tc-filter-actions"><button type="button" className="btn tc-filter-toggle" aria-expanded={more} aria-controls="tc-extra-filters" onClick={()=>setMore(!more)}><span className="iw-filter-icon" aria-hidden>☷</span><span>{more?'收起筛选':'高级筛选'}</span>{draft.number.trim()&&<span className="iw-filter-count">1</span>}<ExpandCaret direction={more ? 'up' : 'down'} /></button><button type="button" className="btn primary" disabled={busy} onClick={()=>run()}>查询</button><button type="button" className="btn" onClick={()=>run(true)}>重置</button></div></div>{more&&<div className="tc-filter-row tc-filter-secondary" id="tc-extra-filters"><label className="tc-number-field"><span>调拨单号</span><input name="q" aria-label="调拨单号" autoComplete="off" placeholder="输入单号模糊搜索" value={draft.number} onChange={e=>set('number',e.target.value)}/></label></div>}</form>
 <div className="tc-note-bar"><p className="ui-query-note" role="status" data-pending={changed}>{busy?'正在读取调拨单…':changed?'条件已修改，点击“查询”更新结果。':'修改条件后点击“查询”；“重置”恢复全部结果。'}</p>{batchEnabled&&<BatchStatusBar banner={batch.banner} limitNotice={batch.limitNotice} selectedCount={batch.selectedRows.length} eligibleCount={batch.eligibleCount} onClear={batch.clear}/>}</div>
 <div className="tc-list-scroll" aria-busy={busy} ref={scroll} onScroll={event=>{p.view.scrollTop=event.currentTarget.scrollTop;p.view.scrollLeft=event.currentTarget.scrollLeft;}}>{(state.error||error)&&<p className="tc-empty" role="alert">{error||'调拨单读取失败。'}{!error&&<button className="btn" onClick={()=>{if(state.request){setError('');execute(state.request.parameters,p.view.requested?.sequence===state.request.sequence?p.view.requested.draft:p.view.applied);}}}>重试</button>}</p>}{data?<><table className={batchEnabled?'tc-has-batch-check':undefined}><thead><tr>{batchEnabled&&<BatchSelectHeaderCell eligibleCount={batch.eligibleCount} allSelected={batch.allEligibleSelected} someSelected={batch.someSelected} disabled={busy||batch.submitting} onToggleAll={batch.toggleAll}/>}{['日期','调拨单号','状态','调出仓库','调入仓库','商品信息','数量','负责人','最后更新','操作'].map(label=><th key={label} className={label==='操作'?'ui-action-cell':label==='数量'?'tc-num':undefined}>{label}</th>)}</tr></thead><tbody>{data?.items.map(row=>{const hasRowPerm=p.batchApprove?.canApproveRow(row)??false;const eligible=batchEnabled&&row.status==='DRAFT'&&row.dataset!=='HISTORY'&&hasRowPerm;const selected=eligible&&batch.selectedIds.has(row.id);const disabledReason=disabledReasonForDocument(row.status,row.dataset==='HISTORY',hasRowPerm);return <tr key={documentRowKey(row)} className={selected?'tc-row-selected':undefined}>{batchEnabled&&<BatchSelectRowCell number={row.number} eligible={eligible} checked={selected} {...(disabledReason?{disabledReason}:{})} submitting={batch.submitting} onToggle={()=>batch.toggleRow(row.id)}/>}<td>{row.businessDate??'—'}</td><td><button className="btn tc-link" onClick={()=>p.open(row)}>{row.number}</button></td><td><span data-document-status={row.status==='APPROVED'?'effective':row.status==='VOID'?'void':'pending'} className={'tc-state-tag '+({DRAFT:'tc-state-draft',APPROVED:'tc-state-audited',VOID:'tc-state-deleted'}[row.status])}>{transferStatusLabels[row.status]}</span></td><td title={row.fromWarehouseName??''}>{row.fromWarehouseName??'—'}</td><td title={row.toWarehouseName??''}>{row.toWarehouseName??'—'}</td><td>{categories.tags(row)}</td><td className="tc-num">{row.totalQuantity===null?'—':row.totalQuantity.startsWith('-')?'-'+transferCount(row.totalQuantity.slice(1)):transferCount(row.totalQuantity)}</td><td>{row.responsibleName??'—'}</td><td>{row.updatedAt?transferUpdatedMinute(row.updatedAt):row.dataset==='HISTORY'?row.updatedLocalAt??'—':'—'}</td><td className="ui-action-cell"><button className="btn tc-link" onClick={()=>p.open(row)}>查看</button></td></tr>;})}</tbody></table>{data&&!data.items.length&&<div className="tc-empty">没有符合条件的调拨单</div>}</>:!busy&&!state.error&&!error&&<div className="tc-empty">列表资料尚未读取</div>}</div>
 <div className="tc-foot tc-list-pagination">{data?<Pagination documentNavigation documentNavigationLabel="调拨单列表分页" unit="张" pageSizes={[20,50,100,200]} selectLabel="每页调拨单数量" className="tc-document-pagination" page={page} size={size} total={BigInt(data.exactTotal)} busy={busy} summary={renderTransferTotalsSummary(totals.state,totals.retry,busy)} change={goto} sizeChange={value=>{const next=value as TransferPageSize;if(state.success)execute({...state.success.parameters,page:1,pageSize:next},p.view.applied);}}/>:<span>分页资料尚未读取</span>}</div>
 <BatchApproveDialogs docLabel="调拨单" variant="transfer" summaryText={batchSummaryText} impactText="审核后将逐张扣减调出仓库存、增加调入仓库存；单张未通过不会影响其他单据正常审核。" confirmOpen={batch.confirmOpen} submitting={batch.submitting} error={batch.error} items={batch.previewItems} result={batch.result} onCancelConfirm={batch.closeConfirm} onConfirm={()=>void batch.submit()} onCloseResult={batch.closeResult}/>
 {categories.body}</section>;
}
