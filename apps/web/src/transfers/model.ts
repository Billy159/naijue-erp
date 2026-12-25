import { parseTransferListQuery } from '../../../../packages/application/src/transfer-query-validation.ts';
import type { TransferFilterDraft, TransferListQuery } from './contracts.ts';
import type { TransferPageSize } from './format.ts';
import { transferPageSizes } from './format.ts';

export function transferParameters(draft: TransferFilterDraft, pageSize: TransferPageSize): TransferListQuery {
  if (!transferPageSizes.includes(pageSize)) throw new TypeError('Unsupported transfer page size.');
  return parseTransferListQuery({ filter: { startDate: draft.startDate || null, endDate: draft.endDate || null,
    statuses: [...draft.statuses], fromWarehouseIds: draft.from.map(item => item.id), toWarehouseIds: draft.to.map(item => item.id), ...(draft.products?.length ? { productIds: draft.products.map(item => item.id) } : {}), number: draft.number.trim() || null }, page: 1, pageSize });
}
