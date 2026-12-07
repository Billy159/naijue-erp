const loadListPage=()=>import('./transfers-list-page.tsx');
import type {Options} from './transfers-page-contracts.ts';
import type {ComponentType} from 'react';
import {AsyncLeaf} from '../common/async-leaf.tsx';
import {createRoot} from 'react-dom/client';
import type {ReplicaTransferSession} from './transfers-session.ts';
import {transferCanLeave,transferCanDiscard} from './transfers-session.ts';
import {newTransferListViewState} from './transfers-list-state.ts';
import type {ReadScope} from '../../../loading/read-scope.ts';
import {entityId} from '../../../../../../packages/domain/src/values.ts';
const loadNewTransfer=()=>import('./transfers-create-page.tsx');
const loadNativeTransfer=()=>import('./transfers-detail-page.tsx');
export {newTransferListViewState};
export function mountTransfers(host:HTMLElement,route:string,p:Options,PreparedPage?:ComponentType<any>){
 const root=createRoot(host);
 let documentId:string|undefined,invalidAddress=false;
 try {
  if (route.startsWith('transfer/view/')) documentId=decodeURIComponent(route.split('/').slice(2).join('/'));
 } catch {invalidAddress=true;}
 root.render(invalidAddress?<p role="alert">调拨单地址无效。<button type="button" className="btn" onClick={()=>{if(p.scope.active)p.navigate('transfer');}}>返回列表</button></p>:route==='transfer'?(PreparedPage?<PreparedPage {...p}/>:<AsyncLeaf load={loadListPage} scope={p.scope} label="单据列表" title="调拨单列表" layout="table">{ListPage=><ListPage {...p}/>}</AsyncLeaf>):route==='transfer/new'&&p.manualCreate?(PreparedPage?<PreparedPage {...p}/>:<AsyncLeaf load={loadNewTransfer} scope={p.scope} label="调拨单" title="新增调拨单" layout="form" close={()=>p.navigate('transfer')} closeLabel="返回列表">{NewTransfer=><NewTransfer {...p}/>}</AsyncLeaf>):route.startsWith('transfer/view/')?(PreparedPage?<PreparedPage {...p} id={documentId!}/>:<AsyncLeaf load={loadNativeTransfer} scope={p.scope} label="调拨单页面" title="查看调拨单" layout="form" close={()=>p.navigate('transfer')} closeLabel="返回列表">{NativeTransfer=><NativeTransfer {...p} id={documentId!}/>}</AsyncLeaf>):<p role="alert">此调拨入口尚未接入当前包。</p>);
 const canDiscard=()=>p.scope.active&&transferCanDiscard(p.session);
 return {dispose:()=>{root.unmount();p.session.create.cancelPreparation();p.session.workspace.suspend();},canLeave:()=>transferCanLeave(p.session),canDiscard,discard:()=>{if(!canDiscard()||!p.session.workspace.discardEditor()||!p.session.proposal.reset(true))return false;p.reset();return true;}};
}
