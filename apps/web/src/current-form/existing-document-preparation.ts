import { DOCUMENT_PREPARE_MAX_REQUEST_BYTES, DOCUMENT_PREPARED_RESPONSE_MAX_BYTES, DOCUMENT_PREPARE_MAX_LINES, DOCUMENT_PREPARE_MAX_NOTE_LENGTH } from '../../../../packages/application/src/document-payload-budget.ts';
import type { NativeTransferExistingProposal } from '../../../../packages/application/src/native-transfer-preparation.ts';
import { businessDate, entityId, quantity } from '../../../../packages/domain/src/values.ts';
import { createHttpJsonQuery, type HttpQueryOptions } from '../transport/http-query.ts';
import type { TransferDraftDto } from '../transfers/commands/contracts.ts';
import { frozenSnapshot } from '../sales/commands/validation.ts';
import { validateTransferDraft } from '../transfers/commands/validation.ts';

export interface TransferExistingPreparation {
  prepareExisting(proposal: NativeTransferExistingProposal, signal: AbortSignal): Promise<{ readonly expectedVersion: number; readonly draft: TransferDraftDto }>;
}
function existingTransferKeys(value: unknown, expected: readonly string[]): void {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype || Object.keys(value).sort().join() !== expected.toSorted().join()) throw new TypeError('Invalid existing transfer shape.');
}
function checkedExistingTransferIntent(input: NativeTransferExistingProposal): NativeTransferExistingProposal {
  const value = structuredClone(input); existingTransferKeys(value, ['transferId', 'expectedVersion', 'businessDate', 'note', 'fromWarehouseId', 'toWarehouseId', 'lines', ...(Object.hasOwn(value, 'responsibleStaffId') ? ['responsibleStaffId'] : [])]);
  if (Object.hasOwn(value, 'responsibleStaffId') && value.responsibleStaffId !== null) entityId('staff', value.responsibleStaffId!);
  entityId('transfer', value.transferId); entityId('warehouse', value.fromWarehouseId); entityId('warehouse', value.toWarehouseId); businessDate(value.businessDate);
  if (!Number.isSafeInteger(value.expectedVersion) || value.expectedVersion < 1 || value.expectedVersion > 2147483647 || value.fromWarehouseId === value.toWarehouseId || value.note !== null && (typeof value.note !== 'string' || value.note.length > DOCUMENT_PREPARE_MAX_NOTE_LENGTH) || !Array.isArray(value.lines) || !value.lines.length || value.lines.length > DOCUMENT_PREPARE_MAX_LINES) throw new TypeError('Invalid existing transfer target/version/budget.');
  const pointers = new Set<string>();
  for (const line of value.lines) {
    existingTransferKeys(line, ['existingLineId', 'skuId', 'quantity']); entityId('sku', line.skuId);
    if (line.existingLineId !== null) { entityId('transferLine', line.existingLineId); if (pointers.has(line.existingLineId)) throw new TypeError('Repeated transfer pointer.'); pointers.add(line.existingLineId); }
    if (typeof line.quantity !== 'string' || !/^[1-9]\d{0,18}$/.test(line.quantity) || quantity(line.quantity) <= 0n) throw new TypeError('Positive exact transfer quantity required.');
  }
  return frozenSnapshot(value);
}
export function checkedExistingTransferPreparation(value: unknown, intent: NativeTransferExistingProposal) {
  existingTransferKeys(value, ['expectedVersion', 'draft']); const response = value as { expectedVersion: number; draft: unknown };
  if (!Number.isSafeInteger(intent.expectedVersion) || intent.expectedVersion < 1 || intent.expectedVersion > 2147483647 || response.expectedVersion !== intent.expectedVersion) throw new TypeError('Existing transfer preparation changed CAS.');
  const draft = validateTransferDraft(response.draft, { existingWire: true }), h = draft.header;
  if (h.responsibleStaffId !== intent.responsibleStaffId || h.id !== intent.transferId || h.businessDate !== intent.businessDate || h.note !== intent.note || h.fromWarehouseId !== intent.fromWarehouseId || h.toWarehouseId !== intent.toWarehouseId || draft.lines.length !== intent.lines.length) throw new TypeError('Existing transfer prepared header mismatches intent.');
  draft.lines.forEach((row, index) => { const original = intent.lines[index]!; if (row.skuId !== original.skuId || row.quantity !== original.quantity || row.lineNo !== index + 1 || (original.existingLineId === null || row.id !== original.existingLineId) && (row.snapshot.barcode !== null && (typeof row.snapshot.barcode !== 'string' || !row.snapshot.barcode.trim()) || !(['productCode', 'productName', 'colorName', 'fitName', 'sizeName'] as const).every(key => typeof row.snapshot[key] === 'string'))) throw new TypeError('Existing transfer prepared line mismatches intent.'); });
  return Object.freeze({ expectedVersion: response.expectedVersion, draft });
}
const transferExistingErrorCodes: Readonly<Record<number, readonly string[]>> = {
  404: ['DOCUMENT_NOT_FOUND'],
  409: ['VERSION_CONFLICT', 'INVALID_STATE', 'WAREHOUSE_UNAVAILABLE', 'SKU_UNAVAILABLE', 'RESPONSIBLE_STAFF_UNAVAILABLE', 'NATIVE_TRANSFER_SNAPSHOT_UNAVAILABLE', 'TRANSFER_SNAPSHOT_MISMATCH'],
  413: ['TRANSFER_PAYLOAD_TOO_LARGE'],
  422: ['SAME_WAREHOUSE', 'EMPTY_DOCUMENT', 'INVALID_LINES', 'INVALID_TRANSFER_LINE'],
};
export function createTransferExistingPreparationHttpClient(options: HttpQueryOptions): TransferExistingPreparation {
  const http = createHttpJsonQuery({ ...options, maxResponseBytes: Math.min(options.maxResponseBytes ?? DOCUMENT_PREPARED_RESPONSE_MAX_BYTES, DOCUMENT_PREPARED_RESPONSE_MAX_BYTES) }, DOCUMENT_PREPARE_MAX_REQUEST_BYTES, transferExistingErrorCodes);
  return Object.freeze({ prepareExisting(input: NativeTransferExistingProposal, signal: AbortSignal) { const intent = checkedExistingTransferIntent(input); return http.post('/transfers/prepare-existing', intent, signal, value => checkedExistingTransferPreparation(value, intent)); } });
}
