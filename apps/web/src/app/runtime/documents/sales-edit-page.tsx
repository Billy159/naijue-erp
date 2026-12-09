import {AsyncLeaf} from '../common/async-leaf.tsx';
import {effectiveOperationalRole} from '../../../../../../packages/domain/src/roles.ts';
import {PageLoadingSkeleton} from '../common/loading-states.tsx';
import {salesDocumentOutput} from '../../../components/document-output-contracts.ts';
import {DocumentDetailBack} from './document-detail-back.tsx';
import { unsavedChanges } from '../common/dialog-copy.ts';
import { SalesNativeCommandForm } from '../../../sales/commands/form.tsx';
import { SalesHallReassignment } from '../../../current-form/sales-hall-reassignment.tsx';
import { HistoricalHallNote } from '../../../sales/historical-hall-note.tsx';
import {isLegacyExchangeSale,salesBusinessMode} from '../../../current-form/sales-business-mode.ts';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { SalesProposalForm, salesPaymentSummary } from './proposal-form.tsx';
import { salesProposalBelowMinimumLines } from '../../../current-form/sales-proposal.ts';
import { ConfirmDialog } from '../common/confirm-dialog.tsx';
import { HttpQueryError } from '../../../transport/http-query.ts';
import type { SalesExistingDocumentSession } from '../../../current-form/sales-existing-document.ts';
import type {Options} from './sales-page-contracts.ts';
import {WriteRecovery} from './sales-write-recovery.tsx';
import {SalesReadBody} from './sales-read-body.tsx';
const loadDocumentOutputActions=()=>import('../../../components/document-output.tsx').then(module=>({default:module.DocumentOutputActions}));
const loadHistory=()=>import('./sales-history.tsx');
function salesOutputProps(p:Options,detail:import('../../../sales/contracts.ts').SalesDetailDto,enabled:boolean){
 if(!enabled)return {};
 const h=detail.document.header;
 if(p.session.ordinary&&detail.stockBasis==='CUTOFF_HISTORY'){
  return {loadDocument:async(signal:AbortSignal)=>{
   const checked=await p.session.reader.readDetail({parameters:{salesId:h.id},signal:AbortSignal.any([signal,p.scope.signal]),identity:p.scope.identity,routeInstanceId:p.scope.routeInstanceId,entityId:p.scope.entityId})
    .catch(error=>{if(!signal.aborted&&p.scope.active&&error instanceof HttpQueryError&&['unauthenticated','forbidden'].includes(error.kind))p.denied(error);throw error;});
   if(!p.scope.active||checked.document.header.version!==h.version||checked.document.header.id!==h.id)throw new Error('Displayed document changed');
   return salesDocumentOutput(checked);
  }};
 }
 return {getDocument:()=>salesDocumentOutput(detail)};
}
function useEditExit(p:Options&{id:string},busy:boolean,dirty:()=>boolean){
 const [destination,setDestination]=useState<'list'|'document'|null>(null);
 const finish=(next:'list'|'document')=>{
  if(busy||!p.scope.active||!p.session.editor.discardEditor(true))return;
  setDestination(null);p.onDiscarded();
  p.navigate(next==='list'?'sales':'sales/view/'+encodeURIComponent(p.id));
 };
 const leave=(next:'list'|'document')=>{
  if(busy||!p.scope.active)return;
  if(dirty())setDestination(next);else finish(next);
 };
 return {
  back:<DocumentDetailBack onBack={()=>leave('list')} disabled={busy}/>,
  cancel:()=>leave('document'),
  dialog:destination&&<ConfirmDialog tone="danger" title={unsavedChanges.discardTitle} onCancel={()=>setDestination(null)} onConfirm={()=>finish(destination)} cancelLabel="继续编辑" confirmLabel="放弃修改" confirmDisabled={busy}><p>{unsavedChanges.discardBody}</p></ConfirmDialog>,
 };
}

export default function EditDocument(p:Options&{id:string}) {
 const editor=p.session.editor;
 const exit=useEditExit(p,editor.commands.hasUnresolvedWrite,()=>editor.hasDirtyDraft);
 const [legacyExchange,setLegacyExchange]=useState<NonNullable<ReturnType<typeof editor.getSnapshot>['command']['editor']>['detail']|null>(null);
 const [fallback,setFallback]=useState<'ordinary'|'preserving'|null>(null);
 const [model,setModel]=useState<SalesExistingDocumentSession|null>(null),[notice,setNotice]=useState('正在读取单据…'),[bannerNotice,setBannerNotice]=useState(''),[bannerTone,setBannerTone]=useState<'alert'|'success'>('alert'),[attempt,setAttempt]=useState(0),[loading,setLoading]=useState(true);
 useEffect(()=>{setBannerNotice('');setBannerTone('alert');},[p.id]);
 useEffect(()=>{let active=true;setModel(null);setFallback(null);setLegacyExchange(null);setLoading(true);setNotice('正在读取单据…');void(async()=>{try{if(!await editor.openExisting(p.id)){if(active&&p.scope.active)setNotice('单据未能读取，当前输入已保留。');return;}const loaded=editor.getSnapshot().command.editor?.detail;if(loaded&&isLegacyExchangeSale(loaded.document)){if(active&&p.scope.active)setLegacyExchange(loaded);return;}if(p.session.ordinary&&editor.editable&&!editor.canUseExistingProposal){const detail=editor.getSnapshot().command.editor?.detail;if(detail?.stockBasis==='CUTOFF_HISTORY'&&detail.document.header.hallId===null){if(active&&p.scope.active)setFallback('ordinary');return;}if(detail&&(detail.document.header.hallId===null||(detail.stockBasis==='CUTOFF_HISTORY'&&detail.document.header.businessType==='SALE'&&detail.document.lines.some(row=>row.quantity.startsWith('-')))||detail.document.lines.some(row=>row.pricingRule===null||row.zeroConfirmed===null||row.isGift===null||row.allocatedDiscount===null)||detail.document.settlements.some(row=>row.paymentMethodId===null))){if(active&&p.scope.active)setFallback('preserving');return;}}const next=editor.prepareExistingDocument();if(!next){if(active&&p.scope.active)setNotice('当前单据编辑资料未就绪，请返回单据核对后重试。');return;}if(active&&p.scope.active)setNotice('正在核对商品规格…');await next.initialize();if(active&&p.scope.active){setModel(next);setNotice(next.getSnapshot().notice??'');}}catch(error){if(active&&p.scope.active){if(error instanceof HttpQueryError&&['unauthenticated','forbidden'].includes(error.kind))p.denied(error);else setNotice('编辑资料读取失败，当前输入已保留。');}}finally{if(active&&p.scope.active)setLoading(false);}})();return()=>{active=false;};},[p.id,attempt]);
 if(legacyExchange)return <><SalesReadBody detail={legacyExchange} backAction={exit.back} actions={<><button type="button" className="btn" onClick={exit.cancel}>返回单据</button><AsyncLeaf load={loadDocumentOutputActions} scope={p.scope} label="输出功能" pending={<><button className="btn tc-secondary-action" disabled>导出</button><button className="btn tc-secondary-action" disabled>打印</button></>}>{DocumentOutputActions=><DocumentOutputActions sourceKey={`${legacyExchange.document.header.id}:${legacyExchange.document.header.version}`} {...salesOutputProps(p,legacyExchange,p.scope.active)} unavailableReason="请先读取已保存单据后再导出或打印"/>}</AsyncLeaf></>}/><p role="status">旧版换货记录只能查看，原商品、数量和金额不变。补发商品请另开销售单。</p>{exit.dialog}</>;
 if(fallback==='ordinary')return <><SalesNativeCommandForm session={editor} scope={p.scope} close={exit.cancel} existingEditRoute={{backAction:exit.back,onCancelEdit:exit.cancel,onCommitted:salesId=>{p.onCommitted();p.navigate('sales/view/'+encodeURIComponent(salesId));}}}/>{exit.dialog}</>;
 if(fallback==='preserving')return <PreservingFactsForm {...p}/>;
 return model?<ExistingForm {...p} model={model} bannerNotice={bannerNotice} bannerTone={bannerTone} clearBanner={()=>{setBannerNotice('');setBannerTone('alert');}} reload={(msg='',tone:'alert'|'success'='alert')=>{setBannerNotice(msg);setBannerTone(tone);setAttempt(value=>value+1);}}/>:loading?<><PageLoadingSkeleton variant="form" title="编辑销货单" label={notice} backAction={exit.back}/>{exit.dialog}</>:<section className="tc-workbench tc-editor sale-workbench sale-editor sale-edit-preparation">
  <div className="tc-head">{exit.back}<h1>编辑销货单</h1><div className="actions"><button type="button" className="btn" onClick={exit.cancel}>返回单据</button>
   <button type="button" className="btn primary" onClick={()=>setAttempt(value=>value+1)}>重试</button></div></div>
  <div className="sale-edit-preparation-panel">
   <p className="sale-edit-preparation-status" role="alert">{bannerNotice?`${bannerNotice}（${notice}）`:notice}</p>
  </div>
 {exit.dialog}</section>;
}
function ExistingForm(p:Options&{id:string;model:SalesExistingDocumentSession;bannerNotice:string;bannerTone:'alert'|'success';clearBanner:()=>void;reload:(msg?:string,tone?:'alert'|'success')=>void}){
 const model=useSyncExternalStore(p.model.subscribe,p.model.getSnapshot,p.model.getSnapshot),editor=useSyncExternalStore(p.session.editor.subscribe,p.session.editor.getSnapshot,p.session.editor.getSnapshot);
 const scanPending=useRef(0),[scanPendingCount,setScanPendingCount]=useState(0);
 const pendingScan=(count:number)=>{scanPending.current=count;p.session.presentation.scanPending=count;setScanPendingCount(count);};
 const stopScan=useRef<()=>void>(()=>{});
 const [businessChoice,setBusinessChoice]=useState<'SALE'|'RETURN_EXCHANGE'|null>(salesBusinessMode(p.model.original?.document.header.businessType??'SALE'));
 const [confirmAction,setConfirmAction]=useState<'APPROVE'|'VOID'|null>(null),[actionBusy,setActionBusy]=useState(false),[actionNotice,setActionNotice]=useState(''),[historyOpen,setHistoryOpen]=useState(false),approveAfterSavePending=useRef(false),disposedAction=useRef<'APPROVE'|'VOID'|null>(null);
 useEffect(()=>{
  if(editor.command.write.phase==='rejected')approveAfterSavePending.current=false;
  if(!model.disposed||actionBusy||editor.command.write.phase!=='rejected'||!p.scope.active)return;
  const reason=editor.command.notice??(disposedAction.current==='VOID'?'作废未完成，请核对后再试。':'审核未通过，请修正后再试。');
  p.reload(disposedAction.current==='VOID'?reason:`草稿已保存；${reason}`);
 },[model.disposed,actionBusy,editor.command.write.phase,editor.command.notice]);
 const approveAfterSave=async(savedVersion:number)=>{
  disposedAction.current='APPROVE';setActionBusy(true);
  try{
   p.view.reload=true;
   p.session.editor.discardEditor(true);
   if(!await p.session.editor.openExisting(p.id)||!p.scope.active){if(p.scope.active)p.reload('草稿已保存；重新打开单据失败，请核对后再审核。');return;}
   const reopened=p.session.editor.getSnapshot().command.editor?.detail?.document.header;
   if(!reopened||reopened.version!==savedVersion||reopened.status!=='DRAFT'){p.reload('单据已保存，但期间已被其他人修改，请核对最新内容后再审核。');return;}
   await p.session.editor.submit('APPROVE');
   if(!p.scope.active)return;
   const write=p.session.editor.getSnapshot().command.write;
   if(write.phase==='committed'&&write.result){
    p.view.reload=true;p.session.editor.discardEditor(true);p.onCommitted();
    p.navigate('sales/view/'+encodeURIComponent(write.result.salesId));
   }else if(!['submitting','checking','replaying','uncertain'].includes(write.phase)){
    p.reload('草稿已保存；'+(p.session.editor.getSnapshot().command.notice??'审核未通过，请修正后再试。'));
   }
  }finally{if(p.scope.active)setActionBusy(false);}
 };
 const done=()=>{
  const write=p.session.editor.getSnapshot().command.write;
  if(write.phase==='rejected'){approveAfterSavePending.current=false;return;}
  if(write.phase==='committed'&&write.result){
   if(approveAfterSavePending.current&&write.result.status==='DRAFT'){
    approveAfterSavePending.current=false;
    void approveAfterSave(write.result.version);
    return;
   }
   approveAfterSavePending.current=false;
   p.view.reload=true;
   const finalStatus=write.result.status;
   p.session.editor.discardEditor(true);
   if(finalStatus==='DRAFT'){p.reload('已保存','success');}
   else{p.onCommitted();p.navigate('sales/view/'+encodeURIComponent(write.result.salesId));}
  }
 };
 const busy=actionBusy||model.preparing||editor.preparing||['submitting','checking','replaying','uncertain','committed'].includes(editor.command.write.phase);
 const exit=useEditExit(p,busy,()=>p.model.hasDirtyDraft||p.session.editor.hasDirtyDraft||scanPending.current>0);
 const runStatusAction=async()=>{
  const intent=confirmAction;setConfirmAction(null);
  if(!intent||!p.scope.active)return;
  if(intent==='APPROVE'&&scanPending.current>0){setActionNotice('还有扫码未处理，请等待核对完成后再审核。');return;}
  stopScan.current();
  const originalVersion=p.model.original?.document.header.version??null;
  let discarded=false;
  p.clearBanner();setActionNotice('');approveAfterSavePending.current=false;setActionBusy(true);
  try{
   if(intent==='APPROVE'&&(p.model.hasDirtyDraft||p.session.editor.hasDirtyDraft)){
    approveAfterSavePending.current=true;
    const saved=await p.model.save();
    if(!p.scope.active)return;
    const saveWrite=p.session.editor.getSnapshot().command.write;
    if(['submitting','checking','replaying','uncertain'].includes(saveWrite.phase))return;
    if(!saved||saveWrite.phase!=='committed'||!saveWrite.result){approveAfterSavePending.current=false;return;}
    if(approveAfterSavePending.current){approveAfterSavePending.current=false;await approveAfterSave(saveWrite.result.version);}
    return;
   }else if(intent==='VOID'&&(p.model.hasDirtyDraft||p.session.editor.hasDirtyDraft)){
    discarded=true;disposedAction.current='VOID';
    p.session.editor.discardEditor(true);
    if(!await p.session.editor.openExisting(p.id)||!p.scope.active){if(p.scope.active)p.reload('重新读取单据失败，请核对后再作废。');return;}
    const reopened=p.session.editor.getSnapshot().command.editor?.detail?.document.header;
    if(!reopened||(originalVersion!==null&&reopened.version!==originalVersion)||reopened.status!=='DRAFT'){p.reload('单据已被其他人修改，请核对最新内容后再确认作废。');return;}
   }
   await p.session.editor.submit(intent);
   if(!p.scope.active)return;
   const write=p.session.editor.getSnapshot().command.write;
   if(write.phase==='committed'&&write.result){
    p.view.reload=true;p.session.editor.discardEditor(true);p.onCommitted();
    p.navigate('sales/view/'+encodeURIComponent(write.result.salesId));
   }else if(!['submitting','checking','replaying','uncertain'].includes(write.phase)){
    const reason=p.session.editor.getSnapshot().command.notice??'操作尚未完成，请检查后重试。';
    if(discarded)p.reload(reason);
    else setActionNotice(reason);
   }
  }finally{if(p.scope.active)setActionBusy(false);}
 };
 if(model.phase!=='ready'||!model.proposal){const original=p.model.original;const actions=<><button type="button" className="btn" disabled={busy} onClick={()=>p.navigate('sales')}>返回列表</button><button type="button" className="btn primary" disabled={busy} onClick={()=>p.reload()}>重试读取</button></>;return <>{original?<SalesReadBody detail={original} backAction={exit.back} actions={actions}/>:<section className="tc-workbench tc-editor sale-workbench sale-editor"><div className="tc-head">{exit.back}<h1>销货单</h1><div className="actions">{actions}</div></div></section>}<p role="alert">{actionNotice||p.bannerNotice||model.notice||'单据编辑资料读取未完成，请重试。'}</p><WriteRecovery session={p.session} committed={done}/>{exit.dialog}</>;}

 const original=p.model.original,header=original?.document.header,dirty=p.model.hasDirtyDraft||p.session.editor.hasDirtyDraft;
 const proposalSnap=model.proposal.getSnapshot();
 const opRole=effectiveOperationalRole(p.principal)??p.principal.role;
 const salespersonBelowMin=opRole==='SALESPERSON'&&salesProposalBelowMinimumLines(proposalSnap.draft,proposalSnap.entries,proposalSnap.lineEdit).length>0;
 const canOperateDraft=!!header&&(opRole!=='SALESPERSON'||header.createdByAccountId===p.principal.accountId);
 const categoryDetail=p.scope.active&&!model.disposed&&model.proposal.matchesIdentity(p.scope)&&original?.document.header.id===p.id&&editor.command.editor?.detail===original?original:null;
 const readHistory=p.session.reader.readHistory;
 const successNotice=!dirty&&p.bannerTone==='success'&&p.bannerNotice?p.bannerNotice:null;
 const alertBanner=p.bannerTone==='alert'?p.bannerNotice:'';
 return <>{scanPendingCount>0&&<p role="status">还有{scanPendingCount}次扫码正在核对，请完成后保存。</p>}<HistoricalHallNote evidence={p.model.original?.historicalHallEvidence} differsFromCurrent={p.model.original?.historicalHallEvidence ? p.model.original.historicalHallEvidence.selected_hall_id !== model.proposal?.getSnapshot().draft.hall?.id || p.model.original.historicalHallEvidence.warehouse_id !== model.proposal?.getSnapshot().draft.warehouse?.id : false}/>{model.phase==='ready'&&model.proposal?<SalesProposalForm hideWholesalePrices={opRole==='SALESPERSON'} onScanPendingChange={pendingScan} registerScanCloser={close=>{stopScan.current=close;}} businessChoice={businessChoice} chooseBusiness={setBusinessChoice} currentEmployeeId={p.session.currentEmployee.id} {...(p.viewProduct?{viewProduct:p.viewProduct}:{})} session={model.proposal} scope={p.scope} productReader={p.productReader} denied={p.denied} number={p.model.original?.document.header.number??p.id} {...(categoryDetail?{savedCategoryDetail:categoryDetail}:{})} busy={busy} backAction={exit.back} successNotice={successNotice} notice={actionNotice||alertBanner||model.notice||editor.notice||editor.command.notice} actions={<>{canOperateDraft&&<><button type="button" className="btn sale-delete-action" disabled={busy} onClick={()=>setConfirmAction('VOID')}>作废</button><button type="button" className="btn" disabled={busy||!businessChoice||scanPendingCount>0||!dirty} title={!dirty?'当前内容已保存':undefined} onClick={()=>{if(scanPending.current>0){setActionNotice('还有扫码未处理，请等待核对完成或关闭扫码后再保存。');return;}if(businessChoice){stopScan.current();p.clearBanner();setActionNotice('');void p.model.save().then(done);}}}>{busy&&!actionBusy?'保存中…':'保存'}</button><button type="button" className="btn primary" disabled={busy||!businessChoice||scanPendingCount>0||salespersonBelowMin} title={salespersonBelowMin?'有商品成交单价低于最低售价，营业员无法审核，请先保存草稿并联系仓库人员或管理员审核':undefined} onClick={()=>setConfirmAction('APPROVE')}>{actionBusy?'审核中…':'审核'}</button></>}{original&&<AsyncLeaf load={loadDocumentOutputActions} scope={p.scope} label="输出功能" pending={<><button className="btn tc-secondary-action" disabled>导出</button><button className="btn tc-secondary-action" disabled>打印</button></>}>{DocumentOutputActions=><DocumentOutputActions sourceKey={`${original.document.header.id}:${original.document.header.version}`} {...salesOutputProps(p,original,!busy&&!dirty&&p.scope.active)} unavailableReason="请先保存当前修改后再导出或打印"/>}</AsyncLeaf>}{readHistory&&<button type="button" className="btn tc-secondary-action" disabled={busy} onClick={()=>setHistoryOpen(true)}>操作历史</button>}</>}/>:<p role="alert">{model.notice??'编辑资料尚未就绪。'}</p>}<WriteRecovery session={p.session} committed={done}/>{historyOpen&&readHistory&&<AsyncLeaf load={loadHistory} scope={p.scope} label="操作历史" layout="modal" close={()=>setHistoryOpen(false)}>{History=><History scope={p.scope} id={p.id} reader={{readHistory}} close={()=>setHistoryOpen(false)} denied={p.denied}/>}</AsyncLeaf>}{confirmAction&&<ConfirmDialog tone={confirmAction==='VOID'?'danger':'normal'} title={confirmAction==='VOID'?'作废这张单吗？':'审核这张单吗？'} confirmLabel={confirmAction==='VOID'?'确认作废':dirty?'保存并审核':'确认审核'} onCancel={()=>setConfirmAction(null)} onConfirm={()=>void runStatusAction()}><p>{confirmAction==='VOID'?`作废后，单据 ${header?.number??''} 不能再修改或审核，但仍可查看。`:dirty?'将先保存当前修改，随后按这张单更新库存和结算记录。':'审核后，会按这张单更新库存和结算记录。'}</p></ConfirmDialog>}{exit.dialog}</>;
}

export function PreservingFactsForm(p:Options&{id:string}){
 const owner=p.session.editor,state=useSyncExternalStore(owner.subscribe,owner.getSnapshot,owner.getSnapshot);
 const detail=state.command.editor?.detail,input=state.input,busy=state.preparing||owner.commands.hasUnresolvedWrite||state.command.write.phase==='committed';
 const exit=useEditExit(p,busy,()=>owner.hasDirtyDraft);
 const done=()=>{const write=owner.getSnapshot().command.write;if(write.phase==='committed'&&write.result){owner.discardEditor(true);p.onCommitted();p.navigate('sales/view/'+encodeURIComponent(write.result.salesId));}};
 if(!detail||!input)return <p role="alert">单据身份或状态已改变，请重新读取。</p>;
 const actions=<><SalesHallReassignment owner={owner} scope={p.scope}/><button className="btn" disabled={busy} onClick={exit.cancel}>取消修改</button><button className="btn primary" disabled={busy||!owner.editable||!owner.hasDirtyDraft} onClick={()=>{void owner.save().then(done);}}>保存</button><AsyncLeaf load={loadDocumentOutputActions} scope={p.scope} label="输出功能" pending={<><button className="btn tc-secondary-action" disabled>导出</button><button className="btn tc-secondary-action" disabled>打印</button></>}>{DocumentOutputActions=><DocumentOutputActions sourceKey={`${detail.document.header.id}:${detail.document.header.version}`} {...salesOutputProps(p,detail,!busy&&!owner.hasDirtyDraft&&p.scope.active)} unavailableReason="请先保存当前修改后再导出或打印"/>}</AsyncLeaf></>;
 return <><SalesReadBody detail={detail} title="编辑销货单" backAction={exit.back} actions={actions} noteControl={<input aria-label="备注" placeholder="输入本单备注（可选）" disabled={busy||!owner.editable} value={input.note} onChange={e=>owner.updateInput({...input,note:e.target.value})}/>}/><p role="status">{detail.document.header.hallId===null?'营业厅归属待核；可保留原值修改备注，或明确选择有效厅仓后保存。不会使用登录人营业厅或当前仓库归属补写原值。':'部分价格或付款方式资料尚未明确；当前可保留全部原始事实修改备注。数量、金额及付款方式的修改尚未在此编辑状态开放。'}</p><p role="alert">{state.notice??state.command.notice}</p><WriteRecovery session={p.session} committed={done}/>{exit.dialog}</>;
}
