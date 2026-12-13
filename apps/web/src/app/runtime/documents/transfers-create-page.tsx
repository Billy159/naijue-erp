import { unsavedChanges, uncertainOperation } from '../common/dialog-copy.ts';
import { ConfirmDialog } from '../common/confirm-dialog.tsx';
import {emptyTransferFilter} from '../../../transfers/contracts.ts';
import type {TransferListViewState} from './transfers-list-state.ts';
import {useEffect,useRef,useState,useSyncExternalStore} from 'react';
import type {ReplicaTransferSession} from './transfers-session.ts';
import {transferCanLeave} from './transfers-session.ts';
import type {ProductReadOnlyReader} from '../../../inventory/product-contracts.ts';
import type {HttpQueryError} from '../../../transport/http-query.ts';
import type {ReadScope} from '../../../loading/read-scope.ts';
import {TransferProposalForm} from './transfer-proposal-form.tsx';
import {SaleDialog} from './native-dialog.tsx';

export default function NewTransfer(p:{session:ReplicaTransferSession;scope:ReadScope;view:TransferListViewState;productReader:ProductReadOnlyReader;denied:(error:HttpQueryError)=>void;navigate:(route:string)=>void;reset:()=>void;viewProduct?:((product:{id:string;label:string})=>void)}){
 const s=p.session,created=useSyncExternalStore(s.create.subscribe,s.create.getSnapshot,s.create.getSnapshot),command=useSyncExternalStore(s.workspace.subscribe,s.workspace.getSnapshot,s.workspace.getSnapshot),write=command.write;
 const responsibleStaff=s.newTransferResponsibleStaff??s.workspace.responsibleStaff;
 const scanPending=useRef(0),[scanPendingCount,setScanPendingCount]=useState(0);
 const pendingScan=(count:number)=>{scanPending.current=count;setScanPendingCount(count);};
 const stopScan=useRef<()=>void>(()=>{}),defaultRequest=useRef<AbortController|null>(null);
 const [discard,setDiscard]=useState(false),[recovery,setRecovery]=useState(true),[notice,setNotice]=useState<string|null>(null),[approving,setApproving]=useState(false),autoChecked=useRef<string|null>(null),approveAfterSavePending=useRef(false);
 useEffect(()=>{
  const key=write.command?.requestKey??null;
  if(write.phase!=='uncertain'||!key){if(write.phase==='idle'||write.phase==='committed')autoChecked.current=null;if(write.phase==='rejected')approveAfterSavePending.current=false;return;}
  setRecovery(true);
  if(autoChecked.current!==key){autoChecked.current=key;void s.workspace.checkReceipt().then(()=>{done();});}
 },[write.phase,write.command?.requestKey]);
 const responsibleIntent=()=>{s.proposal.touchResponsibleStaff();defaultRequest.current?.abort();setNotice(null);};
 useEffect(()=>{
  const writableNew=()=>!s.workspace.hasUnresolvedWrite&&s.workspace.getSnapshot().write.phase==='idle'
   &&!s.create.getSnapshot().preparing&&!s.workspace.getSnapshot().editor;
  if(!responsibleStaff||!s.proposal.canDefaultResponsibleStaff||!s.currentEmployee.id||!s.proposal.matchesIdentity(p.scope)||!writableNew())return;
  let active=true;const controller=new AbortController();defaultRequest.current=controller;
  const signal=AbortSignal.any([controller.signal,p.scope.signal,s.scope.signal]);
  const mayDefault=()=>active&&!signal.aborted&&s.proposal.canDefaultResponsibleStaff&&s.proposal.matchesIdentity(p.scope)&&writableNew();
  void(async()=>{try{
   for(let page=1;;page++){
    const result=await responsibleStaff.readCandidates({parameters:{search:'',page,pageSize:20},signal,identity:p.scope.identity,routeInstanceId:p.scope.routeInstanceId,entityId:null});
    if(!mayDefault())return;
    const exact=result.items.find(item=>item.id===s.currentEmployee.id);
    if(exact){s.proposal.applyDefaultResponsibleStaff(exact,s.currentEmployee.id,s.proposal.getSnapshot().draft);break;}
    if(page*20>=result.total){setNotice('当前员工尚未在可选资料中找到，未自动指定负责人；可手动选择。');break;}
   }
   if(!active||signal.aborted||!s.proposal.matchesIdentity(p.scope)||!writableNew()||s.proposal.getSnapshot().draft.from)return;
   const beforeFrom=s.proposal.getSnapshot().draft;
   const fromPage=await s.current.readTransferWarehouses({direction:'FROM',search:'',page:1,pageSize:20},signal).catch(()=>null);
   if(active&&!signal.aborted&&fromPage&&fromPage.exactTotal===1n&&fromPage.items.length===1&&writableNew()){
    s.proposal.applyDefaultFromWarehouse(fromPage.items[0]!,beforeFrom);
   }
  }catch(error){if(mayDefault()){if(error instanceof Error&&'kind'in error&&['unauthenticated','forbidden'].includes(String(error.kind)))p.denied(error as HttpQueryError);else setNotice('当前员工资料未能读取，请手动选择负责人。');}}})();
  return()=>{active=false;controller.abort();if(defaultRequest.current===controller)defaultRequest.current=null;};
 },[s,p.scope,responsibleStaff]);
 const busy=approving||created.preparing||['submitting','checking','replaying','uncertain','committed'].includes(write.phase);
 const finishToView=(id:string)=>{Object.assign(p.view,{draft:emptyTransferFilter(),applied:emptyTransferFilter(),scrollTop:0,scrollLeft:0,reload:true});delete p.view.requested;p.reset();p.navigate('transfer/view/'+encodeURIComponent(id));};
 const approveSaved=async(savedId:string,savedVersion:number)=>{
  setApproving(true);
  try{
   s.workspace.discardEditor();
   const opened=await s.workspace.openExisting(savedId);
   if(!p.scope.active)return;
   const reopened=s.workspace.getSnapshot().editor?.detail?.document.header;
   if(opened&&reopened&&reopened.version===savedVersion&&reopened.status==='DRAFT'){
    await s.workspace.submit('APPROVE');
    if(!p.scope.active)return;
    const after=s.workspace.getSnapshot().write;
    if(['submitting','checking','replaying','uncertain'].includes(after.phase))return;
   }
   if(p.scope.active)finishToView(savedId);
  }finally{if(p.scope.active)setApproving(false);}
 };
 const done=()=>{
  const current=s.workspace.getSnapshot().write;
  if(current.phase==='rejected'){approveAfterSavePending.current=false;return;}
  if(current.phase!=='committed'||!current.result)return;
  if(approveAfterSavePending.current&&current.result.status==='DRAFT'){
   approveAfterSavePending.current=false;
   void approveSaved(current.result.transferId,current.result.version);
   return;
  }
  approveAfterSavePending.current=false;
  finishToView(current.result.transferId);
 };
 const save=async(andApprove=false)=>{
  if(scanPending.current>0){setNotice('还有扫码未处理，请等待核对完成或关闭扫码后再保存。');return;}
  stopScan.current();setNotice(null);approveAfterSavePending.current=andApprove;
  if(andApprove)setApproving(true);
  try{
   await s.create.save();
   const current=s.workspace.getSnapshot().write;
   if(['submitting','checking','replaying','uncertain'].includes(current.phase))return;
   if(current.phase!=='committed'||!current.result){approveAfterSavePending.current=false;return;}
   if(!approveAfterSavePending.current){finishToView(current.result.transferId);return;}
   approveAfterSavePending.current=false;
   await approveSaved(current.result.transferId,current.result.version);
  }catch{approveAfterSavePending.current=false;if(p.scope.active)setNotice('保存尚未完成，已填内容已保留。');}
  finally{if(p.scope.active)setApproving(false);}
 };
 const recover=async(task:Promise<boolean>)=>{await task;done();};
 return <>{scanPendingCount>0&&<p role="status">还有{scanPendingCount}次扫码正在核对，请完成后保存。</p>}<TransferProposalForm onScanPendingChange={pendingScan} registerScanCloser={close=>{stopScan.current=close;}} {...(p.viewProduct?{viewProduct:p.viewProduct}:{})} session={s.proposal} scope={p.scope} onResponsibleIntent={responsibleIntent} productReader={p.productReader} denied={p.denied} busy={busy} notice={notice??created.notice??command.notice} {...(responsibleStaff?{responsibleStaff}:{})} actions={<><button type="button" className="btn tc-back-link" disabled={busy} onClick={()=>transferCanLeave(s)?p.navigate('transfer'):setDiscard(true)}>返回列表</button><button type="button" className="btn" disabled={busy||scanPendingCount>0} onClick={()=>void save(false)}>{busy&&!approving?'保存中…':'保存'}</button><button type="button" className="btn primary" disabled={busy||scanPendingCount>0} onClick={()=>void save(true)}>{approving?'保存并审核中…':'保存并审核'}</button></>}/>{['submitting','checking','replaying'].includes(write.phase)&&<p role="status">正在处理保存请求，请稍候… <button type="button" className="btn" onClick={()=>s.workspace.cancelWaiting()}>取消等待</button></p>}{write.phase==='committed'&&<button type="button" className="btn" onClick={done}>查看已保存单据</button>}{write.phase==='uncertain'&&(recovery?<SaleDialog variant="transfer" title={uncertainOperation.title} close={()=>setRecovery(false)} footer={<><button type="button" className="btn" onClick={()=>void recover(s.workspace.checkReceipt())}>{uncertainOperation.check}</button><button type="button" className="btn primary" onClick={()=>void recover(s.workspace.replayOriginal())}>{uncertainOperation.retry}</button></>}><p>{command.notice??uncertainOperation.body}</p></SaleDialog>:<button type="button" className="btn" onClick={()=>setRecovery(true)}>查看保存进度</button>)}{discard&&<ConfirmDialog variant="transfer" tone="danger" title={unsavedChanges.leaveTitle} cancelLabel="继续编辑" confirmLabel="放弃并返回" onCancel={()=>setDiscard(false)} onConfirm={()=>{if(!s.create.getSnapshot().preparing&&!s.workspace.hasUnresolvedWrite&&s.workspace.discardEditor()&&s.proposal.reset(true)){p.reset();p.navigate('transfer');}}}><p>{unsavedChanges.leaveBody}</p></ConfirmDialog>}</>;
}
