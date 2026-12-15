import { DOCUMENT_COMMAND_MAX_REQUEST_BYTES } from '../../../../../packages/application/src/document-payload-budget.ts';
import type { HttpQueryOptions } from '../../transport/http-query.ts';
import { createCommandHttpTransport } from '../../transport/http-command.ts';
import { TransferCommandError, type TransferCommandClient } from './contracts.ts';
import { validateTransferCommand, validateTransferReceipt, validateTransferResult } from './validation.ts';
export type { HttpQueryOptions } from '../../transport/http-query.ts';

const commandCodes: Readonly<Record<number, readonly string[]>> = {
  400: ['INVALID_HTTP_INPUT', 'INVALID_ID', 'INVALID_QUANTITY', 'INVALID_VERSION', 'INVALID_BUSINESS_DATE', 'INVALID_JSON'],
  401: ['UNAUTHENTICATED'], 403: ['FORBIDDEN', 'DESTINATION_SCOPE_FORBIDDEN'], 404: ['DOCUMENT_NOT_FOUND', 'PRODUCT_NOT_FOUND'],
  409: ['RESPONSIBLE_STAFF_UNAVAILABLE', 'PRODUCT_REFERENCE_UNAVAILABLE', 'PRODUCT_SIZE_GROUP_MISMATCH', 'PRODUCT_SPEC_CONFLICT', 'PRODUCT_DELETED', 'VERSION_CONFLICT', 'IDEMPOTENCY_CONFLICT', 'INVALID_STATE', 'HISTORICAL_POSTING_NOT_IMPLEMENTED', 'INVENTORY_NOT_READY', 'MISSING_POSTING_PROVENANCE', 'WAREHOUSE_UNAVAILABLE', 'SKU_UNAVAILABLE', 'NATIVE_TRANSFER_SNAPSHOT_UNAVAILABLE', 'TRANSFER_SNAPSHOT_MISMATCH', 'NATIVE_CATALOGUE_FACTS_UNAVAILABLE', 'INSUFFICIENT_STOCK', 'NEGATIVE_STOCK_CONFIRMATION_REQUIRED'],
  413: ['BODY_TOO_LARGE', 'TRANSFER_PAYLOAD_TOO_LARGE', 'PRODUCT_MAINTENANCE_TOO_LARGE'], 415: ['UNSUPPORTED_MEDIA_TYPE'],
  422: ['VERSION_STORAGE_OVERFLOW', 'QUANTITY_OVERFLOW', 'INVALID_NUMBER', 'SAME_WAREHOUSE', 'EMPTY_DOCUMENT', 'INVALID_TRANSFER_LINE', 'INVALID_LINES', 'INVALID_LINE', 'FOREIGN_LINE_ID', 'INVALID_STOCK_EFFECT'],
  500: ['INTERNAL_ERROR'],
};
const receiptCodes: Readonly<Record<number, readonly string[]>> = {
  400: ['INVALID_HTTP_INPUT'], 401: ['UNAUTHENTICATED'], 403: ['FORBIDDEN', 'DESTINATION_SCOPE_FORBIDDEN'],
  404: ['DOCUMENT_NOT_FOUND', 'RECEIPT_NOT_FOUND'], 500: ['INTERNAL_ERROR'],
};

export function createTransferCommandHttpClient(options: HttpQueryOptions): TransferCommandClient {
  const { checked, request } = createCommandHttpTransport(options, {
    label: 'transfer command',
    defaultMaxResponseBytes: 512 * 1024,
    maxMaxResponseBytes: 2 * 1024 * 1024,
    maxRequestBytes: DOCUMENT_COMMAND_MAX_REQUEST_BYTES,
    invalidInputCode: 'INVALID_TRANSFER_COMMAND_INPUT',
    abortedCode: 'TRANSFER_COMMAND_ABORTED',
    timeoutCode: 'TRANSFER_COMMAND_TIMEOUT',
    earlyAuthFail: true,
    commandCodes,
    receiptCodes,
    allowErrorPayload: (_status, error, write) =>
      Object.keys(error).length === 3 && write && Object.hasOwn(error, 'negativeStock')
      && (error.code === 'INSUFFICIENT_STOCK' || error.code === 'NEGATIVE_STOCK_CONFIRMATION_REQUIRED'),
    createError: (kind, code, outcome, status, errorBody) =>
      new TransferCommandError(kind, code, outcome, status, (errorBody as { error?: { negativeStock?: unknown } } | undefined)?.error?.negativeStock),
    isError: (error): error is TransferCommandError => error instanceof TransferCommandError,
  });
  return Object.freeze({
    async execute(command, signal) {
      const input = checked(() => validateTransferCommand(command), true);
      return request('/transfers/commands', signal, value => validateTransferResult(value, input), input);
    },
    async receipt(command, signal) {
      const input = checked(() => validateTransferCommand(command));
      return request(`/transfers/receipts/${encodeURIComponent(input.requestKey)}`, signal, value => validateTransferReceipt(value, input));
    },
  } satisfies TransferCommandClient);
}
