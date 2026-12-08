import { entityId } from '../../../../../../packages/domain/src/values.ts';
import { effectiveOperationalRole } from '../../../../../../packages/domain/src/roles.ts';
import { unsavedChanges } from '../common/dialog-copy.ts';
import {emptySalesFilter} from '../../../sales/contracts.ts';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { SalesProposalForm, salesPaymentSummary } from './proposal-form.tsx';
import { isNonRetailCustomer, salesProposalBelowMinimumLines } from '../../../current-form/sales-proposal.ts';
import { ConfirmDialog } from '../common/confirm-dialog.tsx';
import { HttpQueryError } from '../../../transport/http-query.ts';
import type {Options} from './sales-page-contracts.ts';
import {WriteRecovery} from './sales-write-recovery.tsx';
import {salesCanLeave} from './sales-session.ts';
export default function NewDocument(p:Options){
 const session=p.session,created=useSyncExternalStore(session.create.subscribe,session.create.getSnapshot,session.create.getSnapshot),editor=useSyncExternalStore(session.editor.subscribe,session.editor.getSnapshot,session.editor.getSnapshot),proposalState=useSyncExternalStore(session.proposal.subscribe,session.proposal.getSnapshot,session.proposal.getSnapshot);
 const scanPending=useRef(0),[scanPendingCount,setScanPendingCount]=useState(0);
 const pendingScan=(count:number)=>{scanPending.current=count;session.presentation.scanPending=count;setScanPendingCount(count);};
 const stopScan=useRef<()=>void>(()=>{});
 const [discard,setDiscard]=useState(false),[notice,setNotice]=useState<string|null>(null),[approving,setApproving]=useState(false),approveAfterSavePending=useRef(false);
 const [businessChoice,setBusinessChoice]=useState(session.presentation.businessChoice??'SALE');const chooseBusiness=(value:'SALE'|'RETURN_EXCHANGE'|null)=>{session.presentation.businessChoice=value;setBusinessChoice(value??'SALE');};
 const defaultState=session.presentation.salespersonDefault,defaultRequest=useRef<AbortController|null>(null);
 const [salespersonNotice,setSalespersonNotice]=useState(defaultState.notice);
 const defaultNotice=(value:string|null)=>{defaultState.notice=value;setSalespersonNotice(value);};
 const salespersonIntent=()=>{defaultState.touched=true;defaultState.attempted=true;defaultRequest.current?.abort();defaultNotice(null);setNotice(null);};
 useEffect(()=>{
  const writableNew=()=>!session.editor.commands.hasUnresolvedWrite&&session.editor.getSnapshot().command.write.phase!=='committed'&&!session.editor.getSnapshot().preparing&&!session.create.getSnapshot().preparing&&session.editor.getSnapshot().command.editor?.mode!=='EXISTING';
  if(defaultState.attempted||defaultState.touched||session.proposal.getSnapshot().draft.salesperson||!session.currentEmployee.id||!session.proposal.matchesIdentity(p.scope)||!writableNew())return;
  let active=true;const controller=new AbortController();defaultRequest.current=controller;
  const signal=AbortSignal.any([controller.signal,p.scope.signal,session.scope.signal]);
  const current=()=>active&&!signal.aborted&&!defaultState.touched&&session.proposal.matchesIdentity(p.scope)&&writableNew();
  void(async()=>{try{
   const beforeSp=session.proposal.getSnapshot().draft;
   const exact=await session.current.readAuthenticatedSalesperson(signal);
   if(!current())return;
   defaultState.attempted=true;
   if(exact?.id===session.currentEmployee.id&&session.proposal.applyDefaultSalesperson(exact,session.currentEmployee.id,beforeSp))defaultNotice(null);
   else if(!session.proposal.getSnapshot().draft.salesperson)defaultNotice('当前登录员工未在可选在职人员中找到，请手工选择营业员。');
   if(!current())return;
   const preferredHallId=p.principal.hallId??exact?.hallId??null;
   let hall=session.proposal.getSnapshot().draft.hall;
   if(!hall){
    const beforeHall=session.proposal.getSnapshot().draft;
    const halls=await session.current.readSalesReferences({kind:'hall',hallId:null,search:'',page:1,pageSize:20},signal);
    if(!current())return;
    const matchedHall=preferredHallId?halls.items.find(row=>row.id===preferredHallId):halls.items.length===1?halls.items[0]:undefined;
    if(matchedHall&&session.proposal.applyDefaultReference('hall',matchedHall,beforeHall))hall=session.proposal.getSnapshot().draft.hall;
   }
   if(!hall||!current())return;
   const hallId=entityId('hall',hall.id);
   const beforeWh=session.proposal.getSnapshot().draft;
   const warehouses=await session.current.readSalesReferences({kind:'warehouse',hallId,search:'',page:1,pageSize:20},signal).catch(()=>null);
   if(!current()||session.proposal.getSnapshot().draft.hall?.id!==hall.id)return;
   if(warehouses){
    const rec=warehouses.recommendationAvailability==='AVAILABLE'?warehouses.items.filter(row=>row.isRecommended===true):[];
    const targetWh=rec.length===1?rec[0]:warehouses.items.length===1?warehouses.items[0]:undefined;
    if(targetWh&&targetWh.hallId===hall.id)session.proposal.applyDefaultReference('warehouse',targetWh,beforeWh);
   }
   const beforeCust=session.proposal.getSnapshot().draft;
   const customers=await session.current.readSalesReferences({kind:'customer',hallId,search:'',page:1,pageSize:20},signal).catch(()=>null);
   if(!current()||session.proposal.getSnapshot().draft.hall?.id!==hall.id)return;
   if(customers){
    const rec=customers.recommendationAvailability==='AVAILABLE'?customers.items.filter(row=>row.isRecommended===true):[];
    const targetCust=rec.length===1?rec[0]:customers.items.length===1?customers.items[0]:undefined;
    if(targetCust){
     const latest=session.proposal.getSnapshot().draft;
     if(!session.proposal.applyDefaultReference('customer',targetCust,beforeCust)&&effectiveOperationalRole(p.principal)==='SALESPERSON'&&!latest.customer&&latest.hall?.id===hall.id){
      session.proposal.applyDefaultReference('customer',targetCust,latest);
     }
    }
   }
   const currentCust=session.proposal.getSnapshot().draft.customer;
   const isNonRetailCust=isNonRetailCustomer(currentCust);
   const beforeSettle=session.proposal.getSnapshot().draft;
   const methods=isNonRetailCust?null:await session.current.readSalesReferences({kind:'paymentMethod',hallId,search:'',page:1,pageSize:20},signal).catch(()=>null);
   if(!current()||session.proposal.getSnapshot().draft.hall?.id!==hall.id)return;
   if(methods&&session.proposal.getSnapshot().draft.settlements.length===0){
    const recM=methods.recommendationAvailability==='AVAILABLE'?methods.items.filter(row=>row.isRecommended===true):[];
    const targetMethod=recM.length===1?recM[0]:methods.items.length===1?methods.items[0]:undefined;
    if(targetMethod){
     const accounts=await session.current.readSalesReferences({kind:'paymentAccount',hallId,paymentMethodId:entityId('paymentMethod',targetMethod.id),search:'',page:1,pageSize:20},signal).catch(()=>null);
     if(!current()||session.proposal.getSnapshot().draft.hall?.id!==hall.id)return;
     if(accounts){
      const recA=accounts.recommendationAvailability==='AVAILABLE'?accounts.items.filter(row=>row.isRecommended===true):[];
      const targetAccount=recA.length===1?recA[0]:accounts.items.length===1?accounts.items[0]:undefined;
      if(targetAccount)session.proposal.applyDefaultSettlement(targetMethod,targetAccount,beforeSettle);
     }
    }
   }
  }catch(error){if(current()){defaultState.attempted=true;if(error instanceof HttpQueryError&&['unauthenticated','forbidden'].includes(error.kind))p.denied(error);else defaultNotice('当前登录员工资料读取失败，请手工选择在职营业员。');}}})();
  return()=>{active=false;controller.abort();if(defaultRequest.current===controller)defaultRequest.current=null;};
 },[session,p.scope,p.principal.hallId]);
 const busy=approving||created.preparing||['submitting','checking','replaying','uncertain','committed'].includes(editor.command.write.phase);
 const finishNavigation=(salesId:string,approved:boolean)=>{
  Object.assign(p.view,{draft:emptySalesFilter(),applied:emptySalesFilter(),scrollTop:0,scrollLeft:0,reload:true});
  delete p.view.requested;session.proposal.reset(true);session.editor.discardEditor(true);p.onCommitted();
  p.navigate((approved||!p.existingEdit?'sales/view/':'sales/edit/')+encodeURIComponent(salesId));
 };
 const approveSaved=async(savedId:string,savedVersion:number)=>{
  setApproving(true);
  try{
   session.editor.discardEditor(true);
   const opened=await session.editor.openExisting(savedId);
   if(!p.scope.active)return;
   const reopened=session.editor.getSnapshot().command.editor?.detail?.document.header;
   if(opened&&reopened&&reopened.version===savedVersion&&reopened.status==='DRAFT'){
    const approved=await session.editor.submit('APPROVE');
    if(!p.scope.active)return;
    const after=session.editor.getSnapshot().command.write;
    if(approved&&after.phase==='committed'){finishNavigation(savedId,true);return;}
    if(['submitting','checking','replaying','uncertain'].includes(after.phase))return;
   }
   finishNavigation(savedId,false);
  }finally{if(p.scope.active)setApproving(false);}
 };
 const done=()=>{
  const write=session.editor.getSnapshot().command.write;
  if(write.phase==='rejected'){approveAfterSavePending.current=false;return;}
  if(write.phase!=='committed'||!write.result)return;
  if(approveAfterSavePending.current&&write.result.status==='DRAFT'){
   approveAfterSavePending.current=false;
   void approveSaved(write.result.salesId,write.result.version);
   return;
  }
  approveAfterSavePending.current=false;
  finishNavigation(write.result.salesId,write.result.status==='APPROVED');
 };
 const save=async(andApprove=false)=>{
  if(scanPending.current>0){setNotice('还有扫码未处理，请等待核对完成或关闭扫码后再保存。');return;}
  if(!businessChoice){setNotice('请选择业务类型。');return;}
  stopScan.current();setNotice(null);approveAfterSavePending.current=andApprove;
  if(andApprove)setApproving(true);
  try{
   await session.create.save();
   const write=session.editor.getSnapshot().command.write;
   if(['submitting','checking','replaying','uncertain'].includes(write.phase))return;
   if(write.phase!=='committed'||!write.result){approveAfterSavePending.current=false;return;}
   if(!approveAfterSavePending.current){finishNavigation(write.result.salesId,false);return;}
   approveAfterSavePending.current=false;
   await approveSaved(write.result.salesId,write.result.version);
  }catch{approveAfterSavePending.current=false;if(p.scope.active)setNotice('保存尚未完成，已填内容已保留。');}
  finally{if(p.scope.active)setApproving(false);}
 };
 const opRole=effectiveOperationalRole(p.principal)??p.principal.role;
 const salespersonBelowMin=opRole==='SALESPERSON'&&salesProposalBelowMinimumLines(proposalState.draft,proposalState.entries,proposalState.lineEdit).length>0;
 return <>{scanPendingCount>0&&<p role="status">还有{scanPendingCount}次扫码正在核对，请完成后保存。</p>}<SalesProposalForm hideWholesalePrices={opRole==='SALESPERSON'} onScanPendingChange={pendingScan} registerScanCloser={close=>{stopScan.current=close;}} onSalespersonIntent={salespersonIntent} businessChoice={businessChoice} chooseBusiness={chooseBusiness} currentEmployeeId={session.currentEmployee.id} {...(p.viewProduct?{viewProduct:p.viewProduct}:{})} session={session.proposal} scope={p.scope} productReader={p.productReader} denied={p.denied} busy={busy} notice={notice??salespersonNotice??created.notice??editor.notice??editor.command.notice} actions={<><button className="btn" disabled={busy} onClick={()=>{if(scanPending.current===0&&salesCanLeave(session)){stopScan.current();p.navigate('sales');}else setDiscard(true);}}>返回列表</button><button className="btn" disabled={busy||scanPendingCount>0} onClick={()=>void save(false)}>{busy&&!approving?'保存中…':'保存'}</button><button type="button" className="btn primary" disabled={busy||scanPendingCount>0||salespersonBelowMin} title={salespersonBelowMin?'有商品成交单价低于最低售价，营业员无法审核，请先保存草稿并联系仓库人员或管理员审核':undefined} onClick={()=>void save(true)}>{approving?'保存并审核中…':'保存并审核'}</button></>}/><WriteRecovery session={session} committed={done}/>{discard&&<ConfirmDialog tone="danger" title={unsavedChanges.leaveTitle} cancelLabel="继续编辑" confirmLabel="放弃并返回" onCancel={()=>setDiscard(false)} onConfirm={()=>{approveAfterSavePending.current=false;stopScan.current();if(session.editor.discardEditor(true)&&session.proposal.reset(true)){setDiscard(false);p.onDiscarded();p.navigate('sales');}}}><p>{unsavedChanges.leaveBody}</p></ConfirmDialog>}</>;
}
