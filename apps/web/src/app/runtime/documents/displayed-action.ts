import type { ReplicaSalesSession } from './sales-session.ts';
import type { ReplicaTransferSession } from './transfers-session.ts';
import type { SalesDetailDto } from '../../../sales/contracts.ts';
import type { TransferDetailDto } from '../../../transfers/contracts.ts';

type Action = 'APPROVE' | 'UNAPPROVE' | 'VOID';
export type DisplayedActionOutcome = 'committed' | 'changed' | 'failed';

interface DocumentHeaderIdentity {
  readonly id: string;
  readonly version: number;
  readonly status: string;
}

async function submitDisplayedDocumentAction(
  ordinary: boolean,
  active: boolean,
  stockBasis: string,
  expected: DocumentHeaderIdentity,
  openExisting: (id: string) => Promise<boolean>,
  readCurrentHeader: () => DocumentHeaderIdentity | undefined,
  discardEditor: () => void,
  submit: (action: Action) => Promise<unknown>,
  isCommitted: () => boolean,
  action: Action,
): Promise<DisplayedActionOutcome> {
  if ((!ordinary && stockBasis !== 'RUNTIME_LEDGER') || !active || !(await openExisting(expected.id))) return 'failed';
  const current = readCurrentHeader();
  if (!current || current.id !== expected.id || current.version !== expected.version || current.status !== expected.status) {
    discardEditor();
    return 'changed';
  }
  await submit(action);
  return isCommitted() ? 'committed' : 'failed';
}

export function submitDisplayedSalesAction(
  session: ReplicaSalesSession,
  shown: SalesDetailDto,
  action: Action,
): Promise<DisplayedActionOutcome> {
  return submitDisplayedDocumentAction(
    session.ordinary,
    session.scope.active,
    shown.stockBasis,
    shown.document.header,
    id => session.editor.openExisting(id),
    () => session.editor.getSnapshot().command.editor?.detail?.document.header,
    () => session.editor.discardEditor(),
    next => session.editor.submit(next),
    () => session.editor.getSnapshot().command.write.phase === 'committed',
    action,
  );
}

export function submitDisplayedTransferAction(
  session: ReplicaTransferSession,
  shown: TransferDetailDto,
  action: Action,
): Promise<DisplayedActionOutcome> {
  return submitDisplayedDocumentAction(
    session.ordinary,
    session.scope.active,
    shown.stockBasis,
    shown.document.header,
    id => session.workspace.openExisting(id),
    () => session.workspace.getSnapshot().editor?.detail?.document.header,
    () => session.workspace.discardEditor(),
    next => session.workspace.submit(next),
    () => session.workspace.getSnapshot().write.phase === 'committed',
    action,
  );
}
