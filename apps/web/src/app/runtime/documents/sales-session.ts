import type { DocumentResponsibleStaffCapability } from '../../../application/contracts.ts';
import { createCurrentFormHttpReader } from '../../../current-form/http-reader.ts';
import { createSalesExistingPreparationHttpClient } from '../../../current-form/existing-document-preparation.ts';
import { SalesProposalSession } from '../../../current-form/sales-proposal.ts';
import { SalesNewDocumentSession, createSalesPreparationHttpClient } from '../../../current-form/sales-create.ts';
import { createSalesHttpReader } from '../../../sales/http-reader.ts';
import { LatestQuery } from '../../../loading/latest-query.ts';
import { createNormalListReader, createOrdinaryListReader, type OrdinarySalesPage, type NormalSalesPage } from './normal-list-reader.ts';
import { createSalesCommandHttpClient } from '../../../sales/commands/http-client.ts';
import { SalesEditorSession } from '../../../sales/commands/editor-session.ts';
import type { NormalSalesRow } from './normal-list-reader.ts';
import type {SalesListQuery} from '../../../sales/contracts.ts';
import type { ReplicaSession } from '../common/session.ts';

export function createReplicaSalesSession(runtime: ReplicaSession, options: {
  readonly instanceId: string;
  readonly documentListProfile?: 'source-confirmed-ordinary-documents-v1';
  readonly newRequestKey: () => string;
  readonly responsibleStaff?: DocumentResponsibleStaffCapability;readonly responsibleReady?:boolean;
}) {
 if((import.meta.exact35||options.documentListProfile!==undefined)&&options.documentListProfile!=='source-confirmed-ordinary-documents-v1')throw new TypeError('Unsupported document list profile.');
  const selection:{row:NormalSalesRow|null}={row:null};
  const presentation:{businessChoice:'SALE'|'RETURN_EXCHANGE'|null;salespersonDefault:{attempted:boolean;touched:boolean;notice:string|null}}={businessChoice:null,salespersonDefault:{attempted:false,touched:false,notice:null}};
  const principal = runtime.auth.getSnapshot().principal;
  if (!principal) throw new Error('An authenticated session is required to open sales.');
  const scope = runtime.reads.createScope(options.instanceId);
  const reader = createSalesHttpReader(runtime.http);
  const current = createCurrentFormHttpReader(runtime.http);
  const ordinary=options.documentListProfile==='source-confirmed-ordinary-documents-v1';
  const viewReader=ordinary ? createSalesHttpReader(runtime.http, 'view-v1') : reader;
  const editReader=ordinary ? createSalesHttpReader(runtime.http, 'edit-v1') : reader;
  const ordinaryReader=createOrdinaryListReader(runtime.http);
  const listReader=import.meta.exact35||ordinary?ordinaryReader:createNormalListReader(runtime.http);
  const listQuery=new LatestQuery<SalesListQuery,NormalSalesPage|OrdinarySalesPage>({scope,execute:listReader.readSales});
  let acceptedSequence=0,needsListRefresh=false;
  const stopList=listQuery.subscribe(()=>{
    const state=listQuery.getSnapshot();
    if(ordinary&&state.phase==='success'&&state.success&&state.success.sequence!==acceptedSequence){
      acceptedSequence=state.success.sequence;needsListRefresh=false;
    }
  });
  const list=Object.freeze({list:listQuery,dispose:()=>listQuery.dispose()});
  const proposal = new SalesProposalSession(scope, current, runtime.onAccessFailure);
  const editor = new SalesEditorSession({
    scope, principal, reader: editReader, ...(ordinary ? {documentListProfile: options.documentListProfile} : {}),
    client: createSalesCommandHttpClient(runtime.http),
    newRequestKey: options.newRequestKey,
    onAccessFailure: runtime.onAccessFailure,
    existingPreparation: createSalesExistingPreparationHttpClient(runtime.http),
    existingReader: current,
  });
  let commitRevision=editor.getSnapshot().commitRevision;
  const stopCommands=editor.subscribe(()=>{const revision=editor.getSnapshot().commitRevision;if(ordinary&&revision!==commitRevision){commitRevision=revision;needsListRefresh=true;listQuery.cancel();}});
  const create = new SalesNewDocumentSession({ scope, proposal, editor,
    preparation: createSalesPreparationHttpClient(runtime.http),
    onAccessFailure: runtime.onAccessFailure,
  });
  return Object.freeze({ ordinary, get needsListRefresh(){return needsListRefresh;}, scope, reader, readViewDetail:viewReader.readDetail, current, list, proposal, editor, create, selection, presentation, currentEmployee:{id:principal.staffId,name:principal.staffName??null},
    dispose(): void { stopList();stopCommands();selection.row=null;scope.dispose(); create.dispose(); proposal.dispose(); editor.dispose(); list.dispose(); },
  });
}

export type ReplicaSalesSession = ReturnType<typeof createReplicaSalesSession>;

export function salesCanStartFreshCreate(session:ReplicaSalesSession):boolean {
 const state=session.editor.getSnapshot();
 return session.scope.active&&state.command.editor?.mode==='EXISTING'&&state.command.write.phase==='idle'
  &&!state.preparing&&!session.create.getSnapshot().preparing&&session.editor.existingDocument?.getSnapshot().preparing!==true
  &&!session.editor.commands.hasUnresolvedWrite&&!session.editor.hasDirtyDraft&&salesCanLeave(session);
}

export function salesCanLeave(session:ReplicaSalesSession):boolean {
 if(!session.scope.active)return true;
 if(session.editor.getSnapshot().command.write.phase==='committed')return true;
 const proposal=session.proposal.getSnapshot();
 return session.editor.canLeave()&&!session.create.getSnapshot().preparing&&!proposal.dirty&&!proposal.lineEdit&&!Object.values(proposal.entries).flat().some(row=>row.product||row.query.trim());
}
export function salesCanDiscard(session:ReplicaSalesSession){return session.scope.active&&!session.create.getSnapshot().preparing&&!session.editor.getSnapshot().preparing&&!session.editor.commands.hasUnresolvedWrite;}
