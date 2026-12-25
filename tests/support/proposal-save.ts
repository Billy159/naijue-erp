import { createSalesService } from '../../packages/application/src/sales-service.ts';
import { createTransferService } from '../../packages/application/src/transfer-service.ts';
import type { SalesDependencies, ActorContext } from '../../packages/application/src/ports.ts';
import type { SalesDraft } from '../../packages/domain/src/documents.ts';
import type { TransferDependencies, TransferActor, TransferDraft } from '../../packages/application/src/transfer-ports.ts';
import type { NativeSalesCreateProposal, NativeSalesExistingProposal } from '../../packages/application/src/native-sales-preparation.ts';
import type { NativeTransferCreateProposal, NativeTransferExistingProposal } from '../../packages/application/src/native-transfer-preparation.ts';
import { entityId, version } from '../../packages/domain/src/values.ts';

export function salesProposal(input: NativeSalesCreateProposal) {
  return { ...input, salesId: null, lines: input.lines.map(line => ({ ...line, existingLineId: null })),
    settlements: input.settlements.map(row => ({ ...row, existingSettlementId: null })) };
}

export function transferProposal(input: NativeTransferCreateProposal) {
  return { ...input, transferId: null, lines: input.lines.map(line => ({ ...line, existingLineId: null })) };
}

// Observe the real proposal SAVE at final authorization. Abort the synthetic transaction
// before persistence so tests can inspect the draft and independently exercise draft SAVE.
class ObservedDraft<T> {
  constructor(value: T) { this.value = value; }
  readonly value: T;
}
async function observe<T>(execute: Promise<unknown>): Promise<T> {
  try { await execute; }
  catch (error) {
    if (error instanceof ObservedDraft) return error.value;
    throw error;
  }
  throw Error('SAVE did not authorize a resolved draft');
}

export function inspectSalesSave(deps: SalesDependencies) {
  const service = createSalesService({
    ...deps,
    unitOfWork: { transaction: work => deps.unitOfWork.transaction(tx => work({
      ...tx,
      async resolveDocumentSkus({ selections }) {
        return selections.map(row => entityId('sku', row.skuId!));
      },
    })) },
    authorization: { async assertAllowed(...args) {
      await deps.authorization.assertAllowed(...args);
      const document = args[2];
      if (document.lines.length && !('status' in document.header)) throw new ObservedDraft(document);
    } },
  });
  return {
    create(actor: ActorContext, input: NativeSalesCreateProposal) {
      return observe<SalesDraft>(service.execute({ actor, action: 'SAVE', requestKey: 'inspect-create', expectedVersion: null, proposal: salesProposal(input) }));
    },
    async edit(actor: ActorContext, { expectedVersion, ...proposal }: NativeSalesExistingProposal) {
      const draft = await observe<SalesDraft>(service.execute({ actor, action: 'SAVE', requestKey: 'inspect-edit', expectedVersion: version(expectedVersion), proposal }));
      return { expectedVersion, draft };
    },
  };
}

export function inspectTransferSave(deps: TransferDependencies) {
  const service = createTransferService({
    ...deps,
    unitOfWork: { transaction: work => deps.unitOfWork.transaction(tx => work({
      ...tx,
      async resolveDocumentSkus({ selections }) {
        return selections.map(row => entityId('sku', row.skuId!));
      },
    })) },
    authorization: { async assertAllowed(...args) {
      await deps.authorization.assertAllowed(...args);
      const document = args[2];
      if (document.lines.length && !('status' in document.header)) throw new ObservedDraft(document);
    } },
  });
  return {
    create(actor: TransferActor, input: NativeTransferCreateProposal) {
      return observe<TransferDraft>(service.execute({ actor, action: 'SAVE', requestKey: 'inspect-create', expectedVersion: null, proposal: transferProposal(input) }));
    },
    async edit(actor: TransferActor, { expectedVersion, ...proposal }: NativeTransferExistingProposal) {
      const draft = await observe<TransferDraft>(service.execute({ actor, action: 'SAVE', requestKey: 'inspect-edit', expectedVersion: version(expectedVersion), proposal }));
      return { expectedVersion, draft };
    },
  };
}
