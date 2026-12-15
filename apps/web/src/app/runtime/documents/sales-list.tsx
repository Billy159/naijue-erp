import type { InventoryReader, Selection } from '../../../inventory/contracts.ts';
import type { ProductReadOnlyReader } from '../../../inventory/product-contracts.ts';
import { CandidateSelect } from '../inventory/candidates.tsx';
import { ExpandCaret } from '../common/ui/expand-caret.tsx';
import {isCurrentPureReturnListRow} from '../../../sales/sales-return-display.ts';
import { salesHallLabel } from '../../../sales/historical-hall.ts';
import {documentDateOrderMessage} from '../../../documents/date-order-message.ts';
import { CategoryTags } from './category-tags.tsx';
import {Pagination} from '../common/ui/pagination.tsx';
import { renderSalesTotalsSummary, useDocumentListTotals } from '../../../documents/document-list-totals.tsx';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { documentRowKey, type NormalSalesRow } from '../../../documents/normal-list-reader.ts';
import type { ReplicaSalesSession } from './sales-session.ts';
import type { SalesFilterDraft, SalesReferenceReader, SalesQueryPageSize, SalesListQuery } from '../../../sales/contracts.ts';
import { emptySalesFilter } from '../../../sales/contracts.ts';
import { pageFacts, salesCount, salesMoney, salesParameters, salesStatusLabels } from '../../../sales/model.ts';
import { HttpQueryError, type HttpQueryOptions } from '../../../transport/http-query.ts';
import { BatchApproveDialogs, BatchSelectHeaderCell, BatchSelectRowCell, BatchStatusBar, disabledReasonForDocument, useBatchApproveController } from './batch-approve-ui.tsx';
import { SalesReferenceFilter, SourceDate, SourceMulti } from './source-controls.tsx';

import type {SalesListViewState} from './sales-list-state.ts';
export {newSalesListViewState} from './sales-list-state.ts';
export type {SalesListViewState} from './sales-list-state.ts';
const updatedClock=new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
function updatedMinute(value:string|null){if(!value)return '';const date=new Date(value);if(Number.isNaN(date.getTime()))return value.replace('T',' ').slice(0,16);const parts=Object.fromEntries(updatedClock.formatToParts(date).map(({type,value})=>[type,value]));return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;}
export function SalesList(p:{session:ReplicaSalesSession;view:SalesListViewState;references:SalesReferenceReader;canCreate:boolean;batchApprove?:{readonly http:HttpQueryOptions;readonly newRequestKey:()=>string;readonly canApproveRow:(row:NormalSalesRow)=>boolean};productSearch?:{readonly reader:InventoryReader;readonly productReader:ProductReadOnlyReader;readonly notify?:(message:string)=>void};open:(row:NormalSalesRow)=>void;create:()=>void;onAccessFailure:(error:HttpQueryError)=>void}) {
 const query=p.session.list.list,state=useSyncExternalStore(query.subscribe,query.getSnapshot,query.getSnapshot);
 const [resetEpoch,setResetEpoch]=useState(0);
 const [draft,setDraft]=useState(p.view.draft),[more,setMore]=useState(p.view.more),[applied,setApplied]=useState(p.view.applied),[error,setError]=useState('');
 const table=useRef<HTMLDivElement>(null),success=state.success,data=success?.data,busy=state.phase==='loading';
 useEffect(()=>{p.view.draft=draft;p.view.more=more;},[draft,more]);
 const execute=(parameters:SalesListQuery,chosen:SalesFilterDraft)=>{
  const snapshot=structuredClone(chosen);
  void query.run(parameters);
  const request=query.getSnapshot().request;
  if(request)p.view.requested={sequence:request.sequence,draft:snapshot};
 };
 useEffect(()=>{
  const success=state.success,requested=p.view.requested;
  if(success){
   p.view.size=success.parameters.pageSize;
   if(requested?.sequence===success.sequence){p.view.applied=requested.draft;setApplied(requested.draft);}
  }
 },[state.success]);
 useEffect(()=>{if(state.phase==='idle'||p.view.reload||p.session.needsListRefresh){p.view.reload=false;execute(salesParameters(p.view.applied,p.view.size),p.view.applied);}return()=>query.cancel();},[query]);
 useEffect(()=>{if(state.error instanceof HttpQueryError&&['unauthenticated','forbidden'].includes(state.error.kind))p.onAccessFailure(state.error);},[state.error]);
 useLayoutEffect(()=>{if(table.current){table.current.scrollTop=p.view.scrollTop;table.current.scrollLeft=p.view.scrollLeft;}},[]);
 const set=<K extends keyof SalesFilterDraft>(key:K,value:SalesFilterDraft[K])=>setDraft(old=>({...old,[key]:value}));
 const size=state.success?.parameters.pageSize??p.view.size;
 const run=(reset=false)=>{try{const chosen=reset?emptySalesFilter():draft,parameters=salesParameters(chosen,size);if(reset){setDraft(chosen);setResetEpoch(v=>v+1);}setError('');p.view.scrollTop=0;p.view.scrollLeft=0;execute(parameters,chosen);}catch{setError(documentDateOrderMessage(draft.startDate,draft.endDate)??'请检查查询条件和日期。');}};
 const facts=pageFacts(data?.page??1,size,data?.exactTotal??null),page=data?.page??1;
 const goto=(n:number)=>{if(success&&n>=1&&BigInt(n)<=facts.pages){p.view.scrollTop=0;execute({...success.parameters,page:n},p.view.applied);}};
 const totals=useDocumentListTotals({
  scope:p.session.scope,
  busy,
  filter:success?.parameters.filter??null,
  exactTotal:data?.exactTotal??null,
  readRevision:data&&'readRevision'in data?data.readRevision:null,
  listSequence:success?.sequence??null,
  zeroTotals:{quantity:'0',incomingQuantity:'0',outgoingQuantity:'0',grossAmount:'0',orderDiscount:'0',netDue:'0'},
  readTotals:p.session.list.readTotals,
  onAccessFailure:p.onAccessFailure,
  onConflictRetry:()=>{if(!busy&&success)execute({...success.parameters},p.view.applied);},
 });
 const changed=JSON.stringify(draft)!==JSON.stringify(applied),moreCount=Number(!!draft.number)+Number(!!draft.customer.length)+Number(!!draft.warehouse.length);
 const batchEnabled=!!p.batchApprove;
 const batch=useBatchApproveController<NormalSalesRow>({
  enabled:batchEnabled,...(p.batchApprove?{http:p.batchApprove.http,newRequestKey:p.batchApprove.newRequestKey}:{}),path:'/sales/batch-approve',docLabel:'销货单',
  signal:p.session.scope.signal,isActive:()=>p.session.scope.active,rows:data?.items??[],resetKey:`${success?.sequence??0}:${page}:${size}`,
  getId:r=>r.id,getVersion:r=>r.version,getNumber:r=>r.number,
  getSummary:r=>[salesHallLabel(r.hallName,r.hallId,r.historicalHallEvidence,r.dataset==='HISTORY',r.historicalHallDiffersFromCurrent),r.salespersonName].filter(Boolean).join(' / '),
  getMetric:r=>r.netDue===null?'—':salesMoney(r.netDue),
  isEligible:r=>r.status==='DRAFT'&&r.dataset!=='HISTORY'&&(p.batchApprove?.canApproveRow(r)??false),
  onRefresh:()=>{if(success)execute({...success.parameters},p.view.applied);},onOpenRow:p.open,onAccessFailure:p.onAccessFailure,
 });
 const batchSummaryText=useMemo(()=>{let due=0n;for(const r of batch.selectedRows)if(r.netDue!==null)due+=BigInt(r.netDue);return `共 ${batch.selectedRows.length} 张销货单，应收净额合计 ${salesMoney(due.toString())}。`;},[batch.selectedRows]);
 const batchImpactText=useMemo(()=>{
  const allSale=batch.selectedRows.length>0&&batch.selectedRows.every(r=>r.businessType==='SALE'&&r.incomingQuantity==='0');
  const allPureReturn=batch.selectedRows.length>0&&batch.selectedRows.every(r=>isCurrentPureReturnListRow(r));
  if(allSale)return '审核后将逐张扣减库存并生成销售流水（仍校验最低售价与结算一致）；单张未通过不会影响其他单据正常审核。';
  if(allPureReturn)return '审核后将逐张增加退回库存并生成退货流水（仍校验结算一致）；单张未通过不会影响其他单据正常审核。';
  return '审核后将按各单明细数量逐张更新库存（售出明细扣减库存、退入明细增加库存）并生成对应流水（仍校验最低售价与结算一致）；单张未通过不会影响其他单据正常审核。';
 },[batch.selectedRows]);
 const ref=(key:'hall'|'salesperson'|'customer'|'warehouse',label:string)=><SalesReferenceFilter resetKey={state.request?.sequence??0} scope={p.session.scope} reader={p.references} kind={key} label={label} selected={draft[key]} change={value=>set(key,value)} onAccessFailure={p.onAccessFailure}/>;
 return <section className="tc-workbench tc-list" data-document-list="sales"><div className="tc-head"><h1>销货单列表</h1>{(batchEnabled||p.canCreate)&&<div className="actions">{batchEnabled&&(batch.active?<><button type="button" className="btn" disabled={batch.submitting} onClick={batch.exit}>取消</button><button type="button" className="btn primary" disabled={batch.selectedRows.length===0||batch.submitting||busy} onClick={batch.openConfirm}>{batch.selectedRows.length>0?`确认批量审核 (${batch.selectedRows.length})`:'确认批量审核'}</button></>:<button type="button" className="btn" disabled={batch.submitting||busy} onClick={batch.enter}>批量审核</button>)}{!batch.active&&p.canCreate&&<button type="button" className="btn primary" onClick={p.create}>新增销货单</button>}</div>}</div>
 <form id="sale-filter" className="tc-filters tc-filters-two-row" onSubmit={e=>e.preventDefault()}><div className="tc-filter-row tc-filter-primary">
 <label className="tc-date-field"><span>开始日期</span><span className="tc-arco-date-host"><SourceDate label="开始日期" value={draft.startDate} change={value=>set('startDate',value)}/></span></label>
 <label className="tc-date-field"><span>结束日期</span><span className="tc-arco-date-host"><SourceDate label="结束日期" value={draft.endDate} change={value=>set('endDate',value)}/></span></label>
 <label className="tc-status-field"><span>状态</span><span className="tc-filter-multi-host"><SourceMulti resetKey={state.request?.sequence??0} label="状态" selected={draft.statuses.map(id=>({id,label:salesStatusLabels[id]}))} items={(['DRAFT','APPROVED','VOID'] as const).map(id=>({id,label:salesStatusLabels[id]}))} change={items=>set('statuses',items.map(x=>x.id as 'DRAFT'|'APPROVED'|'VOID'))}/></span></label>
 <label><span>业务类型</span><span className="tc-filter-multi-host"><SourceMulti resetKey={state.request?.sequence??0} label="业务类型" selected={draft.businessTypes.map(id=>({id,label:id==='SALE'?'销售':'退货/换货'}))} items={[{id:'SALE',label:'销售'},{id:'RETURN_EXCHANGE',label:'退货/换货'}]} change={items=>set('businessTypes',items.map(x=>x.id as 'SALE'|'RETURN_EXCHANGE'))}/></span></label>
 <label><span>营业厅</span>{ref('hall','营业厅')}</label><label><span>营业员</span>{ref('salesperson','营业员')}</label>
 {p.productSearch&&<label className="tc-product-field"><span title="商品款号/名称/系统货号">商品款号/名称/系统货号</span><CandidateSelect kind="product" includeDisabled popupPosition="br" selectId="sale-product-select" intentRevision={resetEpoch} value={draft.products??[]} categoryIds={[]} scope={p.session.scope} reader={p.productSearch.reader} productReader={p.productSearch.productReader} {...(p.productSearch.notify?{notify:p.productSearch.notify}:{})} onChange={(items:readonly Selection[]|null)=>set('products',items?[...items]:[])} onAccessFailure={p.onAccessFailure}/></label>}
 <div className="tc-filter-actions"><button type="button" className="btn tc-filter-toggle" aria-expanded={more} aria-controls="sale-extra-filters" onClick={()=>setMore(value=>!value)}><span className="iw-filter-icon" aria-hidden>☷</span><span>{more?'收起筛选':'高级筛选'}</span>{moreCount>0&&<span className="iw-filter-count">{moreCount}</span>}<ExpandCaret direction={more ? 'up' : 'down'} /></button><button type="button" className="btn primary" disabled={busy} onClick={()=>run()}>查询</button><button type="button" className="btn" onClick={()=>run(true)}>重置</button></div></div>
 {more&&<div className="tc-filter-row tc-filter-secondary" id="sale-extra-filters"><label className="tc-number-field"><span>单号</span><input name="q" aria-label="销货单号" autoComplete="off" value={draft.number} placeholder="输入单号模糊搜索" onChange={e=>set('number',e.target.value)}/></label><label><span>客户</span>{ref('customer','客户')}</label><label><span>出库仓</span>{ref('warehouse','仓库')}</label></div>}</form>
 <div className="tc-note-bar"><p className="ui-query-note" role="status" data-pending={changed}>{busy?'正在读取销货单…':changed?'条件已修改，点击“查询”更新结果。':'修改条件后点击“查询”；“重置”恢复全部结果。'}</p>{batchEnabled&&<BatchStatusBar active={batch.active} banner={batch.banner} limitNotice={batch.limitNotice} selectedCount={batch.selectedRows.length} eligibleCount={batch.eligibleCount} onClear={batch.clear} onExit={batch.exit}/>}</div>
 <div id="sale-list-scroll" className="tc-list-scroll" aria-busy={busy} ref={table} onScroll={e=>{p.view.scrollTop=e.currentTarget.scrollTop;p.view.scrollLeft=e.currentTarget.scrollLeft;}}>{(state.phase==='error'||error)&&<div className="tc-empty" role="alert">{error||'销货单读取失败'} {!error&&<button className="btn" onClick={()=>{if(state.request){setError('');execute(state.request.parameters,p.view.requested?.sequence===state.request.sequence?p.view.requested.draft:p.view.applied);}}}>重试</button>}</div>}{data?<><table className={batchEnabled&&batch.active?'tc-has-batch-check':undefined}><thead><tr>{batchEnabled&&batch.active&&<BatchSelectHeaderCell eligibleCount={batch.eligibleCount} allSelected={batch.allEligibleSelected} someSelected={batch.someSelected} disabled={busy||batch.submitting} onToggleAll={batch.toggleAll}/>}{['日期','销货单号','状态','业务类型','营业厅','客户','营业员','商品信息','数量','金额','最后更新','操作'].map(x=><th key={x} className={x==='操作'?'ui-action-cell':x==='数量'||x==='金额'?'tc-num':undefined}>{x}</th>)}</tr></thead><tbody>{data?.items.map(row=>{const hasRowPerm=p.batchApprove?.canApproveRow(row)??false;const eligible=batchEnabled&&row.status==='DRAFT'&&row.dataset!=='HISTORY'&&hasRowPerm;const selected=batch.active&&eligible&&batch.selectedIds.has(row.id);const disabledReason=disabledReasonForDocument(row.status,row.dataset==='HISTORY',hasRowPerm);return <tr key={documentRowKey(row)} className={selected?'tc-row-selected':undefined}>{batchEnabled&&batch.active&&<BatchSelectRowCell number={row.number} eligible={eligible} checked={selected} {...(disabledReason?{disabledReason}:{})} submitting={batch.submitting} onToggle={()=>batch.toggleRow(row.id)}/>}<td>{row.businessDate??'—'}</td><td><button className="btn tc-link" onClick={()=>p.open(row)}>{row.number}</button></td><td><span data-document-status={row.status==='APPROVED'?'effective':row.status==='VOID'?'void':'pending'} className="tc-state-tag">{salesStatusLabels[row.status]}</span></td><td>{row.businessType==='SALE'?'销售':isCurrentPureReturnListRow(row)?'退货':'退货/换货'}</td><td title={salesHallLabel(row.hallName,row.hallId,row.historicalHallEvidence,row.dataset==='HISTORY',row.historicalHallDiffersFromCurrent)}>{salesHallLabel(row.hallName,row.hallId,row.historicalHallEvidence,row.dataset==='HISTORY',row.historicalHallDiffersFromCurrent)}</td><td title={row.customerName??''}>{row.customerName??'—'}</td><td title={row.salespersonName??''}>{row.salespersonName??''}</td><td>{'currentCategoryNames' in row&&row.currentCategoryNames!==undefined?<span className="tc-product-tags">{row.currentCategoryNames.length?row.currentCategoryNames.map(name=><span className="tc-product-tag" key={name}>{name}</span>):'—'}</span>:<CategoryTags summary={row.categorySummary}/>}</td><td className="tc-num">{row.businessType==='SALE'?(row.quantity??'—'):isCurrentPureReturnListRow(row)?`退${row.incomingQuantity??'—'}`:`退${row.incomingQuantity??'—'} · 换${row.outgoingQuantity??'—'}`}</td><td className="tc-num">{row.netDue===null?'—':salesMoney(row.netDue)}</td><td>{row.updatedAt?updatedMinute(row.updatedAt):row.dataset==='HISTORY'?(row.updatedLocalAt??'—'):'—'}</td><td className="ui-action-cell"><button className="btn tc-link" onClick={()=>p.open(row)}>查看</button></td></tr>;})}</tbody></table>{!data?.items.length&&<div className="tc-empty">没有符合条件的销货单</div>}</>:!busy&&!state.error&&!error&&<div className="tc-empty">列表资料尚未读取</div>}</div>
 <footer className="tc-foot tc-list-pagination">{data?<Pagination documentNavigation unit="张" pageSizes={[20,50,100,200]} selectLabel="每页销货单数量" className="tc-document-pagination" page={page} size={size} total={BigInt(data.exactTotal)} busy={busy} summary={renderSalesTotalsSummary(totals.state,totals.retry,busy)} change={goto} sizeChange={value=>{const next=value as SalesQueryPageSize;if(success)execute({...success.parameters,page:1,pageSize:next},p.view.applied);}}/>:<span>分页资料尚未读取</span>}</footer>
 <BatchApproveDialogs docLabel="销货单" variant="sales" summaryText={batchSummaryText} impactText={batchImpactText} confirmOpen={batch.confirmOpen} submitting={batch.submitting} error={batch.error} items={batch.previewItems} result={batch.result} onCancelConfirm={batch.closeConfirm} onConfirm={()=>void batch.submit()} onCloseResult={batch.closeResult}/>
 </section>;
}
