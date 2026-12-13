import type { DocumentResponsibleStaffCapability } from '../../../application/contracts.ts';
import { createTransferExistingPreparationHttpClient } from '../../../current-form/existing-document-preparation.ts';
import { createCurrentFormHttpReader } from '../../../current-form/http-reader.ts';
import { createTransferPreparationHttpClient, TransferNewDocumentSession } from '../../../current-form/transfer-create.ts';
import { TransferProposalSession } from '../../../current-form/transfer-proposal.ts';
import { LatestQuery } from '../../../loading/latest-query.ts';
import { createTransferCommandHttpClient } from '../../../transfers/commands/http-client.ts';
import { TransferCommandWorkspace } from '../../../transfers/commands/controller.ts';
import type { TransferListQuery } from '../../../transfers/contracts.ts';
import { createTransferHttpReader, createTransferWarehouseHttpReader } from '../../../transfers/http-reader.ts';
import { createOrdinaryListReader, type NormalTransferPage, type NormalTransferRow, type OrdinaryTransferPage } from '../../../app/runtime/documents/normal-list-reader.ts';
import { createResponsibleCapability } from '../../../app/runtime/documents/responsible-capability.ts';
import type { V2Session } from '../../app/runtime.ts';

export type { NormalTransferRow };

export function createV2TransferSession(
  runtime: V2Session,
  options: {
    instanceId: string;
    newRequestKey: () => string;
    responsibleReady?: boolean;
    newTransferResponsibleReady?: true;
    existingTransferResponsibleReady?: true;
  },
) {
  const principal = runtime.auth.getSnapshot().principal;
  if (!principal) throw new Error('请先登录。');

  const scope = runtime.reads.createScope(options.instanceId);
  const reader = createTransferHttpReader(runtime.http);
  const references = createTransferWarehouseHttpReader(runtime.http);
  const current = createCurrentFormHttpReader(runtime.http);
  const ordinaryReader = createOrdinaryListReader(runtime.http);
  const readViewedDetail = createTransferHttpReader(runtime.http, true).readDetail;

  const list = new LatestQuery<TransferListQuery, NormalTransferPage | OrdinaryTransferPage>({
    scope,
    execute: ordinaryReader.readTransfers,
  });
  const categoryDetails = new LatestQuery({
    scope,
    execute: ordinaryReader.readTransferCategories,
  });

  let acceptedSequence = 0;
  let needsListRefresh = false;
  const stopList = list.subscribe(() => {
    const { phase, success } = list.getSnapshot();
    if (phase === 'success' && success && success.sequence !== acceptedSequence) {
      acceptedSequence = success.sequence;
      needsListRefresh = false;
    }
  });

  const makeResponsible = (): DocumentResponsibleStaffCapability => createResponsibleCapability(runtime, scope);
  const responsibleStaff = options.responsibleReady === true ? makeResponsible() : undefined;
  const newTransferResponsibleStaff = responsibleStaff ?? (options.newTransferResponsibleReady === true ? makeResponsible() : undefined);
  const editingResponsibleStaff = responsibleStaff ?? (options.existingTransferResponsibleReady === true ? makeResponsible() : undefined);

  const workspace = new TransferCommandWorkspace({
    scope,
    reader,
    documentListProfile: 'source-confirmed-ordinary-documents-v1',
    client: createTransferCommandHttpClient(runtime.http),
    newRequestKey: options.newRequestKey,
    onAccessFailure: runtime.onAccessFailure,
    existingPreparation: createTransferExistingPreparationHttpClient(runtime.http),
    existingReader: current,
    ...(editingResponsibleStaff ? { responsibleStaff: editingResponsibleStaff } : {}),
  });

  let committedOperation: string | null = null;
  const stopCommands = workspace.subscribe(() => {
    const write = workspace.getSnapshot().write;
    if (write.phase === 'committed' && write.result && write.result.operationId !== committedOperation) {
      committedOperation = write.result.operationId;
      needsListRefresh = true;
      list.cancel();
    }
  });

  const proposal = new TransferProposalSession(scope, current, runtime.onAccessFailure);
  const create = new TransferNewDocumentSession({
    scope,
    proposal,
    workspace,
    preparation: createTransferPreparationHttpClient(runtime.http),
    onAccessFailure: runtime.onAccessFailure,
  });

  return Object.freeze({
    ordinary: true as const,
    get needsListRefresh() { return needsListRefresh; },
    scope,
    reader,
    readViewedDetail,
    references,
    current,
    list,
    readOrdinaryList: ordinaryReader.readTransfers,
    readTotals: ordinaryReader.readTransferTotals,
    readCategories: ordinaryReader.readTransferCategories,
    categoryDetails,
    workspace,
    proposal,
    create,
    newTransferResponsibleStaff,
    currentEmployee: { id: principal.staffId, name: principal.staffName ?? null },
    dispose() {
      stopList();
      stopCommands();
      scope.dispose();
      list.dispose();
      categoryDetails.dispose();
      workspace.dispose();
      proposal.dispose();
      create.dispose();
    },
  });
}

export type V2TransferSession = ReturnType<typeof createV2TransferSession>;

export function canLeaveV2Transfer(session: V2TransferSession): boolean {
  if (!session.scope.active) return true;
  if (session.workspace.getSnapshot().write.phase === 'committed') return true;
  const proposal = session.proposal.getSnapshot();
  return session.workspace.canLeave()
    && !session.create.getSnapshot().preparing
    && !proposal.dirty
    && !proposal.replacement
    && !proposal.pending.product
    && !proposal.pending.query.trim()
    && !Object.values(proposal.pending.quantities).some(raw => raw !== '');
}
