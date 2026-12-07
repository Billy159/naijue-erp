const loadListPage=()=>import('./sales-list-page.tsx');
import type {ComponentType} from 'react';
import {AsyncLeaf} from '../common/async-leaf.tsx';
import { createRoot } from 'react-dom/client';
import {newSalesListViewState} from './sales-list-state.ts';
import { entityId } from '../../../../../../packages/domain/src/values.ts';
import type {Options} from './sales-page-contracts.ts';
import {salesCanLeave,salesCanDiscard} from './sales-session.ts';
export {salesCanLeave} from './sales-session.ts';
const loadNewDocument=()=>import('./sales-new-page.tsx');
const loadEditDocument=()=>import('./sales-edit-page.tsx');
const loadReadDocument=()=>import('./sales-detail-page.tsx');
export {newSalesListViewState};
export function mountSales(host:HTMLElement,route:string,p:Options,PreparedPage?:ComponentType<any>){
 const root=createRoot(host);
 const canLeave=()=>salesCanLeave(p.session);
 let documentId:string|undefined,invalidAddress=false;
 try {
  if (route.startsWith('sales/view/') || p.existingEdit && route.startsWith('sales/edit/')) documentId=decodeURIComponent(route.split('/').slice(2).join('/'));
 } catch {invalidAddress=true;}
 root.render(invalidAddress?<p role="alert">销货单地址无效。<button type="button" className="btn" onClick={()=>{if(p.scope.active)p.navigate('sales');}}>返回列表</button></p>:route==='sales'?(PreparedPage?<PreparedPage {...p}/>:<AsyncLeaf load={loadListPage} scope={p.scope} label="单据列表" title="销货单列表" layout="table">{ListPage=><ListPage {...p}/>}</AsyncLeaf>):route==='sales/new'&&p.manualCreate?(PreparedPage?<PreparedPage {...p}/>:<AsyncLeaf load={loadNewDocument} scope={p.scope} label="销货单页面" title="新增销货单" layout="form" close={()=>p.navigate('sales')} closeLabel="返回列表">{NewDocument=><NewDocument {...p}/>}</AsyncLeaf>):route.startsWith('sales/edit/')&&p.existingEdit?(PreparedPage?<PreparedPage {...p} id={documentId!}/>:<AsyncLeaf load={loadEditDocument} scope={p.scope} label="销货单页面" title="编辑销货单" layout="form" close={()=>p.navigate('sales')} closeLabel="返回列表">{EditDocument=><EditDocument {...p} id={documentId!}/>}</AsyncLeaf>):route.startsWith('sales/view/')?(PreparedPage?<PreparedPage {...p} id={documentId!}/>:<AsyncLeaf load={loadReadDocument} scope={p.scope} label="销货单页面" title="查看销货单" layout="form" close={()=>p.navigate('sales')} closeLabel="返回列表">{ReadDocument=><ReadDocument {...p} id={documentId!}/>}</AsyncLeaf>):<p role="alert">当前版本未开放此销货操作。</p>);
 const canDiscard=()=>p.scope.active&&salesCanDiscard(p.session);
 return {dispose:()=>{p.session.presentation.scanPending=0;root.unmount();p.session.create.cancelPreparation();p.session.editor.suspend();},canLeave:()=>canLeave(),canDiscard,discard:()=>{if(!canDiscard()||!p.session.editor.discardEditor(true)||!p.session.proposal.reset(true))return false;p.session.presentation.scanPending=0;p.onDiscarded();return true;}};
}
