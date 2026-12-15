import { effectiveOperationalRole } from '../../../../../../packages/domain/src/roles.ts';
import type { TransferDetailDto } from '../../../transfers/contracts.ts';

export interface TransferPermissionPrincipal {
  readonly accountId: string;
  readonly role: string;
  readonly roles?: readonly string[] | undefined;
  readonly hallId: string | null;
}

export function ownsTransferDraft(
  data: Pick<TransferDetailDto, 'document' | 'references'>,
  principal: TransferPermissionPrincipal,
): boolean {
  const opRole = effectiveOperationalRole(principal) ?? principal.role;
  if (opRole !== 'SALESPERSON') return true;
  const header = data.document.header;
  const refs = data.references;
  if (
    principal.hallId === null
    || header.createdRole !== 'SALESPERSON'
    || header.createdHallId !== principal.hallId
    || header.createdByAccountId !== principal.accountId
  ) {
    return false;
  }
  if (refs.fromHallId !== undefined || refs.toHallId !== undefined) {
    return refs.fromHallId === principal.hallId || refs.toHallId === principal.hallId;
  }
  return true;
}

export function canUnapproveTransfer(principal: TransferPermissionPrincipal): boolean {
  const opRole = effectiveOperationalRole(principal) ?? principal.role;
  return opRole === 'ADMIN' || opRole === 'WAREHOUSE';
}

export function canBatchApproveTransfer(principal: TransferPermissionPrincipal): boolean {
  const opRole = effectiveOperationalRole(principal) ?? principal.role;
  return opRole === 'ADMIN' || opRole === 'WAREHOUSE';
}

/**
 * ADMIN / WAREHOUSE can approve any draft transfer;
 * pure SALESPERSON can only single-approve incoming transfers whose destination warehouse belongs to their current hall.
 */
export function canApproveTransfer(
  principal: TransferPermissionPrincipal,
  toHallId: string | null | undefined,
): boolean {
  const opRole = effectiveOperationalRole(principal) ?? principal.role;
  if (opRole === 'ADMIN' || opRole === 'WAREHOUSE') return true;
  if (opRole === 'SALESPERSON') {
    return Boolean(principal.hallId && toHallId && toHallId === principal.hallId);
  }
  return false;
}
