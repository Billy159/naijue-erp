import { effectiveOperationalRole } from '../../../../../../packages/domain/src/roles.ts';
import type { DocumentResponsibleStaffCapability } from '../../../application/contracts.ts';
import { createTransferExistingPreparationHttpClient } from '../../../current-form/existing-document-preparation.ts';
import { createCurrentFormHttpReader } from '../../../current-form/http-reader.ts';
import { createTransferPreparationHttpClient, TransferNewDocumentSession } from '../../../current-form/transfer-create.ts';
import { TransferProposalSession } from '../../../current-form/transfer-proposal.ts';
import { LatestQuery } from '../../../loading/latest-query.ts';
import { createStaffSettingsHttpReader } from '../../../staff-settings/http-client.ts';
import { createTransferCommandHttpClient } from '../../../transfers/commands/http-client.ts';
import { TransferCommandWorkspace } from '../../../transfers/commands/controller.ts';
import type { TransferListQuery } from '../../../transfers/contracts.ts';
import { createTransferHttpReader, createTransferWarehouseHttpReader } from '../../../transfers/http-reader.ts';
import { HttpQueryError } from '../../../transport/http-query.ts';
import { createOrdinaryListReader, type NormalTransferPage, type NormalTransferRow, type OrdinaryTransferPage } from '../../../app/runtime/documents/normal-list-reader.ts';
import { createResponsibleCapability } from '../../../app/runtime/documents/responsible-capability.ts';
import type { V2Session } from '../../app/runtime.ts';

export type { NormalTransferRow };

export interface V2ResponsibleStaffOption {
  readonly id: string;
  readonly name: string;
  readonly hallId: string | null;
  readonly hallName: string | null;
  readonly role: string | null;
}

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

  const staffReader = createStaffSettingsHttpReader(runtime.http);
  const readResponsibleStaffOptions = async (signal: AbortSignal): Promise<readonly V2ResponsibleStaffOption[]> => {
    const auth = runtime.auth.getSnapshot();
    if (signal.aborted) throw new HttpQueryError('aborted', 'QUERY_ABORTED');
    if (auth.phase !== 'authenticated' || !auth.principal) throw new HttpQueryError('unauthenticated', 'UNAUTHENTICATED');
    const op = effectiveOperationalRole(auth.principal);
    if (!scope.active || !(op === 'ADMIN' || op === 'WAREHOUSE' || op === 'SALESPERSON')) {
      throw new HttpQueryError('forbidden', 'FORBIDDEN');
    }
    const collected: V2ResponsibleStaffOption[] = [];
    for (let page = 1; page <= 20; page++) {
      if (op === 'ADMIN') {
        const res = await staffReader.readList({
          parameters: { search: '', page, pageSize: 20, employmentStatus: '在职', role: '', hallId: null, loginStatus: '' },
          signal,
          identity: scope.identity,
          routeInstanceId: scope.routeInstanceId,
          entityId: null,
        });
        if (signal.aborted) return [];
        for (const item of res.items) {
          collected.push({
            id: item.id,
            name: item.name,
            hallId: item.hall?.id ?? null,
            hallName: item.hall?.name ?? null,
            role: item.role || null,
          });
        }
        if (page * 20 >= res.total || res.items.length === 0) break;
      } else {
        const res = await current.readSalesReferences({ kind: 'salesperson', hallId: null, search: '', page, pageSize: 20 }, signal);
        if (signal.aborted) return [];
        const total = Number(res.exactTotal);
        for (const item of res.items) {
          collected.push({
            id: item.id,
            name: item.name,
            hallId: item.hallId ?? null,
            hallName: item.hallName ?? null,
            role: null,
          });
        }
        if (!Number.isSafeInteger(total) || page * 20 >= total || res.items.length === 0) break;
      }
    }
    return collected;
  };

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
    readResponsibleStaffOptions,
    categoryDetails,
    workspace,
    proposal,
    create,
    newTransferResponsibleStaff,
    currentEmployee: { id: principal.staffId, name: principal.staffName ?? null, hallId: principal.hallId },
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
