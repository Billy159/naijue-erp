import type { ReplicaSalesSession } from './sales-pages.tsx';
import type { SalesListViewState } from './sales-pages.tsx';
import type { ReadScope } from '../../../loading/index.ts';
import type { ReadyPageOptions, MountedReplicaPage, Navigate } from '../common/core.ts';
import { createDocumentProductActivation } from '../products/shared.tsx';
import type { ReplicaTransferSession, TransferListViewState } from './transfer-pages.tsx';

export function createSalesFeature(options:ReadyPageOptions,navigate:Navigate){
  const {session}=options;
  let sales:ReplicaSalesSession|null=null,salesView:SalesListViewState|null=null,salesViewScope:ReadScope|null=null;
  async function mount(host: HTMLElement, route: string, scope: ReadScope): Promise<MountedReplicaPage> {
    const principal = session.auth.getSnapshot().principal;
    if (!principal || principal.accountId !== scope.identity.accountId || !scope.active) throw new Error('当前登录身份尚未确认。');
    const http = session.http, config = options.routes;
    if ((route==='sales'||route==='sales/new'||route.startsWith('sales/view/')||route.startsWith('sales/edit/')) && config.sales) {
      const [module,references,products] = await Promise.all([import('./sales-pages.tsx'),import('../../../sales/index.ts'),import('../../../transport/index.ts')]);
      if(!scope.active)return {dispose:()=>{},canLeave:()=>true};
      if(route==='sales/new'&&sales&&module.salesCanStartFreshCreate(sales)){sales.dispose();sales=null;}
      if(!sales?.scope.active)sales=module.createReplicaSalesSession(session,{instanceId:'replica-sales-owner',newRequestKey:options.newRequestKey,...(config.documentListProfile ? {documentListProfile: config.documentListProfile} : {}),responsibleReady:config.documentResponsibleReady===true});
      if (!salesViewScope?.active) {
        salesViewScope = session.reads.createScope('replica-sales-list-view');
        salesView = module.newSalesListViewState();
        const viewOwner = salesViewScope;
        viewOwner.signal.addEventListener('abort', () => { if (salesViewScope === viewOwner) { salesView = null; salesViewScope = null; } }, { once: true });
      }
      const resetSales=()=>{sales?.dispose();sales=null;};
      const activation=config.salesProductFullPage&&config.products&&config.productFullPage?createDocumentProductActivation(session,host,scope):null;
      try{const mounted=module.mountSales(host,route,{principal,session:sales,scope,view:salesView!,references:references.createSalesFilterReferenceHttpReader(http),productReader:products.createProductHttpReader(http),http,historyRevision:options.historyRevision?.sales===true,newRequestKey:options.newRequestKey,manualCreate:config.salesManualCreate===true,existingEdit:config.salesExistingEdit===true,denied:session.onAccessFailure,navigate,onCommitted:resetSales,onDiscarded:resetSales,...(activation?{viewProduct:(product:{id:string;label:string})=>{void activation.open(product);}}:{})});return {...mounted,dispose:()=>{activation?.dispose();mounted.dispose();}};}catch(error){activation?.dispose();throw error;}
    }
    throw new Error('此页面尚未接入当前版本。');
  }
  return {prepare:()=>import('./sales-pages.tsx'),mount,hasUnresolvedWrite:()=>!!sales?.scope.active&&sales.editor.commands.hasUnresolvedWrite,dispose(){salesViewScope?.dispose();salesViewScope=null;salesView=null;sales?.dispose();sales=null;}};
}
export function createTransfersFeature(options:ReadyPageOptions,navigate:Navigate){
  const {session}=options;
  let transfers:ReplicaTransferSession|null=null,transferView:TransferListViewState|null=null,transferViewScope:ReadScope|null=null;
  async function mount(host: HTMLElement, route: string, scope: ReadScope): Promise<MountedReplicaPage> {
    const principal = session.auth.getSnapshot().principal;
    if (!principal || principal.accountId !== scope.identity.accountId || !scope.active) throw new Error('当前登录身份尚未确认。');
    const http = session.http, config = options.routes;
    if ((route==='transfer'||route.startsWith('transfer/'))&&config.transfers){
      const [module,products]=await Promise.all([import('./transfer-pages.tsx'),import('../../../transport/index.ts')]);
      if(!scope.active)return {dispose:()=>{},canLeave:()=>true};
      if(route==='transfer/new'&&transfers?.scope.active&&transfers.workspace.getSnapshot().editor&&module.transferCanLeave(transfers)){transfers.dispose();transfers=null;}
      if(!transfers?.scope.active)transfers=module.createReplicaTransferSession(session,{instanceId:'replica-transfer-owner',newRequestKey:options.newRequestKey,...(config.documentListProfile ? {documentListProfile: config.documentListProfile} : {}),responsibleReady:config.documentResponsibleReady===true,...(config.existingTransferResponsibleReady===true?{existingTransferResponsibleReady:true}:{}),...((options.previewTransferResponsible || config.newTransferResponsibleReady === true) ? {newTransferResponsibleReady:true} : {})});
      if (!transferViewScope?.active) {
        transferViewScope = session.reads.createScope('replica-transfer-list-view');
        transferView = module.newTransferListViewState();
        const viewOwner = transferViewScope;
        viewOwner.signal.addEventListener('abort', () => { if (transferViewScope === viewOwner) { transferView = null; transferViewScope = null; } }, { once: true });
      }
      const activation=config.transferProductFullPage&&config.products&&config.productFullPage?createDocumentProductActivation(session,host,scope):null;
      try{const mounted=module.mountTransfers(host,route,{manualCreate:config.transferManualCreate===true,principal,reset:()=>{transfers?.dispose();transfers=null;transferView!.reload=true;},productReader:products.createProductHttpReader(http),session:transfers,scope,view:transferView!,existingEdit:config.transferExistingEdit===true,http,historyRevision:options.historyRevision?.transfers===true,newRequestKey:options.newRequestKey,denied:session.onAccessFailure,navigate,...(activation?{viewProduct:(product:{id:string;label:string})=>{void activation.open(product);}}:{})});return {...mounted,dispose:()=>{activation?.dispose();mounted.dispose();}};}catch(error){activation?.dispose();throw error;}
    }
    throw new Error('此页面尚未接入当前版本。');
  }
  return {prepare:()=>import('./transfer-pages.tsx'),mount,hasUnresolvedWrite:()=>!!transfers?.scope.active&&transfers.workspace.hasUnresolvedWrite,dispose(){transferViewScope?.dispose();transferViewScope=null;transferView=null;transfers?.dispose();transfers=null;}};
}
