import {DocumentDetailBack} from './document-detail-back.tsx';
import {effectiveOperationalRole} from '../../../../../../packages/domain/src/roles.ts';
import { unsavedChanges, uncertainOperation } from '../common/dialog-copy.ts';
import { ConfirmDialog } from '../common/confirm-dialog.tsx';
import {AsyncLeaf} from '../common/async-leaf.tsx';
import {PageLoadingSkeleton} from '../common/loading-states.tsx';
import {transferDocumentOutput} from '../../../components/document-output-contracts.ts';
import {useEffect,useMemo,useRef,useState,useSyncExternalStore,type ComponentType} from 'react';
import type {ReplicaTransferSession} from './transfers-session.ts';
import {TransferReadBody} from './transfers-view.tsx';
import {submitDisplayedTransferAction} from './displayed-action.ts';
import {LatestQuery} from '../../../loading/latest-query.ts';
import type {ReadScope} from '../../../loading/read-scope.ts';
import type {TransferDetailDto} from '../../../transfers/contracts.ts';
import {HttpQueryError,type HttpQueryOptions} from '../../../transport/http-query.ts';
import {entityId} from '../../../../../../packages/domain/src/values.ts';
import {SaleDialog} from './native-dialog.tsx';
import type {Options} from './transfers-page-contracts.ts';
import {createProductFullPageHttpReader} from '../../../products/product-page-http-reader.ts';
import {assertTransferDetailsUnchanged,createTransferYintaiWorkbook} from '../../../transfers/yintai-export.ts';
const loadDocumentOutputActions=()=>import('../../../components/document-output.tsx').then(module=>({default:module.DocumentOutputActions}));
const loadProposalForm=()=>import('./transfer-proposal-form.tsx').then(module=>({default:module.TransferProposalForm}));
const loadHistory=()=>import('./transfers-history.tsx');
export default function NativeTransfer(p:Options&{id:string}){
 const scanPending=useRef(0),[scanPendingCount,setScanPendingCount]=useState(0);
 const pendingScan=(count:number)=>{scanPending.current=count;setScanPendingCount(count);};
 const stopScan=useRef<()=>void>(()=>{}),autoEditVersion=useRef<number|null>(null),autoChecked=useRef<string|null>(null),approveAfterSavePending=useRef(false),pendingApproveVersion=useRef<number|null>(null);
 const [query]=useState(()=>new LatestQuery({scope:p.scope,execute:p.session.readViewedDetail,versionOf:detail=>BigInt(detail.document.header.version)})),state=useSyncExternalStore(query.subscribe,query.getSnapshot,query.getSnapshot),workspace=p.session.workspace,writeState=useSyncExternalStore(workspace.subscribe,workspace.getSnapshot,workspace.getSnapshot);
 const yintaiReader=useMemo(()=>createProductFullPageHttpReader(p.http,['barcodes']),[p.http]);
 const [editing,setEditing]=useState(false),[unsupportedEdit,setUnsupportedEdit]=useState(false),[history,setHistory]=useState(false),[discard,setDiscard]=useState<'document'|'list'|null>(null),[confirm,setConfirm]=useState<'APPROVE'|'UNAPPROVE'|'VOID'|null>(null),[notice,setNotice]=useState(''),[recovery,setRecovery]=useState(true),[preparing,setPreparing]=useState(false),[PreparedProposalForm,setPreparedProposalForm]=useState<ComponentType<any>|null>(null);
 const run=()=>query.run({transferId:entityId('transfer',p.id)});
 useEffect(()=>{autoEditVersion.current=null;setUnsupportedEdit(false);const write=workspace.getSnapshot().write;if(write.phase==='committed'&&write.result?.transferId===p.id)void refresh();else void run();return()=>query.dispose();},[query,p.id]);useEffect(()=>{if(state.error instanceof HttpQueryError&&['unauthenticated','forbidden'].includes(state.error.kind))p.denied(state.error);},[state.error]);
 useEffect(()=>{
  const key=writeState.write.command?.requestKey??null;
  if(writeState.write.phase!=='uncertain'||!key){if(writeState.write.phase==='idle'||writeState.write.phase==='committed')autoChecked.current=null;return;}
  setRecovery(true);
  if(autoChecked.current!==key){autoChecked.current=key;void recover(workspace.checkReceipt());}
 },[writeState.write.phase,writeState.write.command?.requestKey]);
 const busy=preparing||workspace.existingDocument?.getSnapshot().preparing===true||['submitting','checking','replaying','uncertain','committed'].includes(writeState.write.phase);
 const refresh=async(suppressAutoEdit=false):Promise<boolean>=>{
  const write=workspace.getSnapshot().write;
  const active=()=>workspace.matchesIdentity(p.scope)&&query.getSnapshot().phase!=='disposed';
  if(!active()||write.phase!=='committed'||write.result?.transferId!==p.id||workspace.getSnapshot().editor?.phase==='loading')return false;
  const wait=workspace.readCommittedDetail(p.scope,p.id,p.session.readViewedDetail);
  if(await wait&&active()&&workspace.getSnapshot().write===write){
   const current=workspace.getSnapshot().editor?.current, shown=query.getSnapshot().success?.data;
   if(current?.document.header.id===p.id&&(!shown||current.document.header.version>=shown.document.header.version)&&workspace.adoptCurrent()&&active()){
    if(suppressAutoEdit)autoEditVersion.current=current.document.header.version;
    query.acceptAuthoritative({transferId:entityId('transfer',p.id)},current);
    setEditing(false);p.view.reload=true;setNotice('已重新读取服务器单据。');return true;
   }
  }
  if(active()&&workspace.getSnapshot().write===write)setNotice('原操作已确认，当前单据尚需重新读取。');
  return false;
 };
 const continueSavedApprove=async(savedVersion:number)=>{
  pendingApproveVersion.current=savedVersion;
  const ok=await refresh(true);
  if(!ok||!p.scope.active)return;
  pendingApproveVersion.current=null;
  const refreshed=query.getSnapshot().success?.data;
  if(!refreshed)return;
  if(refreshed.document.header.version!==savedVersion||refreshed.document.header.status!=='DRAFT'){
   autoEditVersion.current=null;
   setNotice('单据已保存，但期间已被其他人修改，请核对最新内容后再审核。');
   return;
  }
  const result=await submitDisplayedTransferAction(p.session,refreshed,'APPROVE');
  if(result==='committed')await refresh();
  else if(result==='changed'){autoEditVersion.current=null;p.view.reload=true;await run();setNotice('单据已更新，请核对最新内容后再操作。');}
  else{if(!['submitting','checking','replaying','uncertain'].includes(workspace.getSnapshot().write.phase))autoEditVersion.current=null;setNotice(workspace.getSnapshot().notice??'审核尚未完成，已保存草稿。');}
 };
 const recover=async(task:Promise<boolean>)=>{
  await task;
  const after=workspace.getSnapshot().write;
  if(after.phase==='rejected'){approveAfterSavePending.current=false;return;}
  if(after.phase==='committed'){
   if(approveAfterSavePending.current&&after.result&&after.result.status==='DRAFT'){
    approveAfterSavePending.current=false;setPreparing(true);
    try{await continueSavedApprove(after.result.version);}
    finally{if(p.scope.active)setPreparing(false);}
   }else{approveAfterSavePending.current=false;await refresh();}
  }
 };
 const begin=async(shown:TransferDetailDto)=>{setPreparing(true);const formLoad=loadProposalForm().then(mod=>mod.default).catch(()=>null);try{if(!await workspace.openExisting(p.id)){setNotice('单据尚未读取完成，请重试。');return;}const current=workspace.getSnapshot().editor;if(current?.detail?.document.header.version!==shown.document.header.version){workspace.discardEditor();p.view.reload=true;await run();setNotice('单据已更新，请核对最新内容。');return;}if(!current.draft||!current.input){setUnsupportedEdit(true);setNotice('这张历史调拨单暂不支持直接修改。');return;}const full=workspace.prepareExistingDocument();const [,LoadedForm]=await Promise.all([full?full.initialize():Promise.resolve(),formLoad]);if(!p.scope.active)return;const ready=full?.getSnapshot();if(ready?.phase!=='ready'||!ready.proposal){setEditing(false);setNotice(ready?.notice??'编辑资料读取未完成，已保留原单据，请重试。');return;}if(LoadedForm)setPreparedProposalForm(()=>LoadedForm);setUnsupportedEdit(false);setEditing(true);setNotice('');}catch(error){if(p.scope.active){if(error instanceof HttpQueryError&&['unauthenticated','forbidden'].includes(error.kind))p.denied(error);else setNotice('编辑资料读取失败，已保留原单据，请重试。');}}finally{if(p.scope.active)setPreparing(false);}};
 const statusAction=async()=>{const action=confirm,shown=state.success?.data;setConfirm(null);if(!action||!shown)return;setNotice('');approveAfterSavePending.current=false;pendingApproveVersion.current=null;setPreparing(true);try{
  if(editing&&action==='APPROVE'&&workspace.hasDirtyDraft){
   if(scanPending.current>0){setNotice('还有扫码未处理，请等待核对完成后再审核。');return;}
   stopScan.current();
   approveAfterSavePending.current=true;
   await workspace.submit('SAVE');
   const saveWrite=workspace.getSnapshot().write;
   if(!p.scope.active)return;
   if(['submitting','checking','replaying','uncertain'].includes(saveWrite.phase))return;
   if(saveWrite.phase!=='committed'||!saveWrite.result){approveAfterSavePending.current=false;return;}
   if(approveAfterSavePending.current){approveAfterSavePending.current=false;await continueSavedApprove(saveWrite.result.version);}
   return;
  }
  if(editing&&(action==='VOID'||action==='APPROVE')){stopScan.current();workspace.discardEditor();setEditing(false);}
  const result=await submitDisplayedTransferAction(p.session,shown,action);
  if(result==='committed')await refresh();
  else if(result==='changed'){p.view.reload=true;await run();setNotice('单据已更新，请核对最新内容后再操作。');}
  else setNotice(workspace.getSnapshot().notice??'状态操作尚未完成，请检查后重试。');
 }finally{if(p.scope.active)setPreparing(false);}};
 const save=async()=>{if(scanPending.current>0){setNotice('还有扫码未处理，请等待核对完成或明确关闭扫码后再保存。');return;}stopScan.current();setNotice('');approveAfterSavePending.current=false;pendingApproveVersion.current=null;await workspace.submit('SAVE');if(workspace.getSnapshot().write.phase==='committed')await refresh();};
 const finishDiscard=(destination:'document'|'list')=>{
  if(busy||!p.scope.active||!workspace.discardEditor())return;
  approveAfterSavePending.current=false;pendingApproveVersion.current=null;stopScan.current();setEditing(false);setDiscard(null);
  if(destination==='list')p.navigate('transfer');else void run();
 };
 const leaveEditor=(destination:'document'|'list')=>{
  if(busy||!p.scope.active)return;
  if(workspace.hasDirtyDraft)setDiscard(destination);else finishDiscard(destination);
 };
 const cancel=()=>leaveEditor('document');
 const readHistory=p.session.reader.readHistory;
 const data=state.success?.data;
 const awaitingCurrent=writeState.write.phase==='committed'&&writeState.write.result?.transferId===p.id;
 const loadingBack=<DocumentDetailBack onBack={()=>p.navigate('transfer')}/>;
 const ownsTransferDraft=(detail:TransferDetailDto)=>{
  if(effectiveOperationalRole(p.principal)!=='SALESPERSON')return true;
  const header=detail.document.header,refs=detail.references;
  if(p.principal.hallId===null||header.createdRole!=='SALESPERSON'||header.createdHallId!==p.principal.hallId||header.createdByAccountId!==p.principal.accountId)return false;
  if(refs.fromHallId!==undefined||refs.toHallId!==undefined)return refs.fromHallId===p.principal.hallId||refs.toHallId===p.principal.hallId;
  return true;
 };
 useEffect(()=>{
  if(!data||!p.scope.active||!p.existingEdit||(!p.session.ordinary&&data.stockBasis!=='RUNTIME_LEDGER')||data.document.header.status!=='DRAFT'||!ownsTransferDraft(data)||editing||busy)return;
  if(autoEditVersion.current===data.document.header.version)return;
  autoEditVersion.current=data.document.header.version;
  p.session.selection.row=null;
  void begin(data);
 },[data,p.id,p.existingEdit,editing,busy]);
 if(awaitingCurrent){
  const loading=writeState.editor?.phase==='loading';
  if(loading)return <PageLoadingSkeleton variant="form" title="查看调拨单" label="原操作已确认，正在读取当前单据…" backAction={loadingBack}/>;
  return <section className="tc-workbench tc-editor"><div className="tc-head">{loadingBack}<h1>查看调拨单</h1></div><p role="status">{notice||'原操作已确认，当前单据尚需重新读取。'}</p><button className="btn" onClick={()=>{const v=pendingApproveVersion.current;if(v!==null){setPreparing(true);void continueSavedApprove(v).finally(()=>{if(p.scope.active)setPreparing(false);});}else void refresh();}}>重新读取单据</button></section>;
 }
 if(!data)return state.error?<section className="tc-workbench tc-editor"><div className="tc-head">{loadingBack}<h1>查看调拨单</h1></div><p role="alert">调拨单读取失败。<button className="btn" onClick={()=>void run()}>重试</button></p></section>:<PageLoadingSkeleton variant="form" title="查看调拨单" label="正在读取调拨单…" backAction={loadingBack}/>;
 const h=data.document.header,editable=p.existingEdit&&(p.session.ordinary||data.stockBasis==='RUNTIME_LEDGER'),canEditDraft=editable&&ownsTransferDraft(data);
 if(canEditDraft&&h.status==='DRAFT'&&!editing&&!unsupportedEdit&&!notice&&writeState.write.phase==='idle'&&(preparing||autoEditVersion.current!==h.version))return <PageLoadingSkeleton variant="form" title="查看调拨单" label="正在准备调拨单…" backAction={loadingBack}/>;
 const returnToList=()=>{if(editing)leaveEditor('list');else if(!busy&&p.scope.active)p.navigate('transfer');};
 const backAction=<DocumentDetailBack onBack={returnToList} disabled={busy}/>;
 const role=effectiveOperationalRole(p.principal)??p.principal.role;
 const canApproveDoc=role==='ADMIN'||role==='WAREHOUSE'||(role==='SALESPERSON'&&p.principal.hallId!==null&&data.references.toHallId===p.principal.hallId);
 const canOutput=!busy&&state.phase==='success'&&p.scope.active&&!workspace.hasDirtyDraft;
 const actions=<>{editing?<><button type="button" className="btn tc-delete-action" disabled={busy} onClick={()=>setConfirm('VOID')}>作废</button><button type="button" className="btn" disabled={busy||scanPendingCount>0} onClick={()=>void save()}>{busy&&!preparing?'保存中…':'保存'}</button>{canApproveDoc&&<button type="button" className="btn primary" disabled={busy||scanPendingCount>0} onClick={()=>setConfirm('APPROVE')}>{preparing?'处理中…':'审核'}</button>}</>:editable&&h.status==='DRAFT'&&(canEditDraft||canApproveDoc)?<>{canEditDraft&&<button type="button" className="btn tc-delete-action" disabled={busy} onClick={()=>setConfirm('VOID')}>作废</button>}{canEditDraft&&!unsupportedEdit&&<button type="button" className="btn" disabled={busy} onClick={()=>{p.session.selection.row=null;void begin(data);}}>{preparing?'正在打开…':'重试编辑'}</button>}{canApproveDoc&&<button type="button" className="btn primary" disabled={busy} onClick={()=>setConfirm('APPROVE')}>审核</button>}</>:editable&&h.status==='APPROVED'&&role!=='FINANCE'&&role!=='SALESPERSON'?<button type="button" className="btn" disabled={busy} onClick={()=>setConfirm('UNAPPROVE')}>弃审</button>:null}<AsyncLeaf load={loadDocumentOutputActions} scope={p.scope} label="输出功能" pending={<><button className="btn tc-secondary-action" disabled>导出银泰模版</button><button className="btn tc-secondary-action" disabled>打印</button></>}>{DocumentOutputActions=><DocumentOutputActions sourceKey={`${h.id}:${h.version}`} exportLabel="导出银泰模版" exportDisabled={h.status==='VOID'} exportDisabledReason="已作废单据不支持导出银泰模版" {...(canOutput?{getDocument:()=>transferDocumentOutput(data),exportWorkbook:async signal=>{const sig=AbortSignal.any([p.scope.signal,signal]),readOne=()=>p.session.readViewedDetail({parameters:{transferId:entityId('transfer',p.id)},signal:sig,identity:p.scope.identity,routeInstanceId:p.scope.routeInstanceId,entityId:p.id}),verify=(d:TransferDetailDto)=>{try{assertTransferDetailsUnchanged([{documentId:p.id,version:h.version,number:h.number}],[d]);}catch(stale){p.view.reload=true;void run();throw stale;}},latest=await readOne();verify(latest);const workbook=await createTransferYintaiWorkbook([latest],p.scope,yintaiReader,sig);verify(await readOne());return workbook;},onExportError:err=>{if(err instanceof HttpQueryError&&['unauthenticated','forbidden'].includes(err.kind))p.denied(err);}}:{})} unavailableReason="请先保存当前修改后再导出或打印"/>}</AsyncLeaf>{p.session.reader.readHistory&&<button className="btn tc-secondary-action" disabled={busy} onClick={()=>setHistory(true)}>操作历史</button>}</>; const full=editing?workspace.existingDocument?.getSnapshot():null,proposal=full?.phase==='ready'?full.proposal:null;

 const proposalProps=proposal?{onScanPendingChange:pendingScan,registerScanCloser:(close:()=>void)=>{stopScan.current=close;},...(p.viewProduct?{viewProduct:p.viewProduct}:{}),session:proposal,scope:p.scope,productReader:p.productReader,denied:p.denied,busy:busy||full?.preparing===true,number:h.number,creatorName:data.references.createdByName??'—',retainedResponsible:h.responsibleStaffId?{id:h.responsibleStaffId,name:data.references.responsibleName??'—'}:null,...(workspace.responsibleStaff?{responsibleStaff:workspace.responsibleStaff}:{}),notice:full?.notice??writeState.notice,actions,backAction}:null;
 return <>{scanPendingCount>0&&<p role="status">还有{scanPendingCount}次扫码正在核对，请完成后保存。</p>}{proposalProps?<AsyncLeaf load={loadProposalForm} prepared={PreparedProposalForm??undefined} scope={p.scope} label="调拨编辑页" title="编辑调拨单" layout="form" close={()=>leaveEditor('list')} closeLabel="返回列表" recovery={actions}>{ProposalForm=><ProposalForm {...proposalProps}/>}</AsyncLeaf>:<TransferReadBody data={data} backAction={backAction} {...(p.viewProduct?{viewProduct:p.viewProduct}:{})} actions={actions}/> }
 <p role="status">{notice||writeState.notice}</p>{['submitting','checking','replaying'].includes(writeState.write.phase)&&<p role="status">正在处理保存请求，请稍候… <button className="btn" onClick={()=>workspace.cancelWaiting()}>取消等待</button></p>}
 {writeState.write.phase==='uncertain'&&(recovery?<SaleDialog variant="transfer" title={uncertainOperation.title} close={()=>setRecovery(false)} footer={<><button className="btn" onClick={()=>void recover(workspace.checkReceipt())}>{uncertainOperation.check}</button><button className="btn primary" onClick={()=>void recover(workspace.replayOriginal())}>{uncertainOperation.retry}</button></>}><p>{writeState.notice??uncertainOperation.body}</p></SaleDialog>:<button className="btn" onClick={()=>setRecovery(true)}>查看保存进度</button>)}
 {confirm&&<ConfirmDialog variant="transfer" tone={confirm==='VOID'?'danger':'normal'} title={{APPROVE:'审核这张调拨单吗？',UNAPPROVE:'确认弃审这张调拨单吗？',VOID:'作废这张单吗？'}[confirm]} confirmLabel={{APPROVE:editing&&workspace.hasDirtyDraft?'保存并审核':'确认审核',UNAPPROVE:'确认弃审',VOID:'确认作废'}[confirm]} onCancel={()=>setConfirm(null)} onConfirm={()=>void statusAction()}><p>{{APPROVE:editing&&workspace.hasDirtyDraft?'将先保存当前修改，随后库存会从调出仓转到调入仓。':'审核后，库存会从调出仓转到调入仓。',UNAPPROVE:'弃审后两仓库存会撤回本次变动，单据将恢复为未审核并可直接修改。',VOID:`作废后，单据 ${h.number} 不能再修改或审核，但仍可查看。`}[confirm]}</p></ConfirmDialog>}
 {discard&&<ConfirmDialog variant="transfer" tone="danger" title={unsavedChanges.discardTitle} onCancel={()=>setDiscard(null)} onConfirm={()=>finishDiscard(discard)} cancelLabel="继续编辑" confirmLabel="放弃修改" confirmDisabled={busy}><p>{unsavedChanges.discardBody}</p></ConfirmDialog>}
 {history&&readHistory&&<AsyncLeaf load={loadHistory} scope={p.scope} label="操作历史" layout="modal" close={()=>setHistory(false)}>{History=><History scope={p.scope} reader={{readHistory}} id={p.id} close={()=>setHistory(false)} denied={p.denied}/>}</AsyncLeaf>}
 </>;
}
