import { DOCUMENT_COMMAND_MAX_REQUEST_BYTES } from '../../../../../packages/application/src/document-payload-budget.ts';
import type { HttpQueryOptions } from '../../transport/http-query.ts';
import { createCommandHttpTransport } from '../../transport/http-command.ts';
import { SalesCommandError, type SalesCommandClient } from './contracts.ts';
import { validateSalesCommand, validateSalesReceipt, validateSalesResult } from './validation.ts';
export type { HttpQueryOptions } from '../../transport/http-query.ts';

const commandCodes: Readonly<Record<number, readonly string[]>> = {
  400: ['INVALID_HTTP_INPUT', 'INVALID_ID', 'INVALID_QUANTITY', 'INVALID_MONEY', 'INVALID_VERSION', 'INVALID_BUSINESS_DATE', 'INVALID_JSON'],
  401: ['UNAUTHENTICATED'], 403: ['FORBIDDEN', 'DESTINATION_SCOPE_FORBIDDEN'], 404: ['DOCUMENT_NOT_FOUND', 'PRODUCT_NOT_FOUND'],
  409: ['UNKNOWN_SETTLEMENT_FACTS', 'HISTORICAL_SETTLEMENT_FACTS_MISSING', 'HISTORICAL_HALL_PROVENANCE_REQUIRED', 'HISTORICAL_SALE_TYPE_CHANGED', 'HISTORICAL_DISCOUNT_CHANGED', 'SALES_DISPLAYED_PRICE_CHANGED', 'SALES_PRICE_QUOTE_REQUIRED', 'PRODUCT_REFERENCE_UNAVAILABLE', 'PRODUCT_SIZE_GROUP_MISMATCH', 'PRODUCT_SPEC_CONFLICT', 'PRODUCT_DELETED', 'VERSION_CONFLICT', 'IDEMPOTENCY_CONFLICT', 'INVALID_STATE', 'HISTORICAL_POSTING_NOT_IMPLEMENTED', 'INVENTORY_NOT_READY', 'MISSING_POSTING_PROVENANCE', 'UNKNOWN_PRICING_FACTS', 'PRODUCT_PRICING_UNAVAILABLE', 'SKU_UNAVAILABLE', 'SETTLEMENT_METHOD_MISMATCH', 'IMMUTABLE_SETTLEMENT_METHOD', 'NATIVE_CATALOGUE_FACTS_UNAVAILABLE', 'SALES_REFERENCE_UNAVAILABLE', 'SALES_SNAPSHOT_MISMATCH', 'BARCODE_UNAVAILABLE', 'NATIVE_TRANSFER_SNAPSHOT_UNAVAILABLE', 'INSUFFICIENT_STOCK', 'NEGATIVE_STOCK_CONFIRMATION_REQUIRED'],
  413: ['BODY_TOO_LARGE', 'SALES_PAYLOAD_TOO_LARGE', 'PRODUCT_MAINTENANCE_TOO_LARGE'], 415: ['UNSUPPORTED_MEDIA_TYPE'],
  422: ['VERSION_STORAGE_OVERFLOW', 'MONEY_STORAGE_OVERFLOW', 'MONEY_OVERFLOW', 'MONEY_PRECISION', 'QUANTITY_OVERFLOW', 'INVALID_NUMBER', 'INVALID_BUSINESS_TYPE', 'INVALID_DISCOUNT', 'INVALID_LINES', 'INVALID_LINE', 'INVALID_PRICE', 'SETTLEMENT_LIMIT', 'INVALID_SETTLEMENT', 'SETTLEMENT_MISMATCH', 'CREDIT_LIMIT_EXCEEDED', 'INVALID_STOCK_EFFECT', 'INVALID_SALES_QUANTITY', 'INVALID_LINE_DISCOUNT', 'INVALID_ORDER_DISCOUNT', 'MIXED_SALES_ORDER_DISCOUNT', 'DISCOUNT_PRICE_MISMATCH', 'INVALID_GIFT_PRICE', 'ZERO_PRICE_NOT_CONFIRMED', 'BELOW_MINIMUM_PRICE', 'SALESPERSON_GIFT_OR_ZERO_PRICE_APPROVE_FORBIDDEN', 'LINE_AMOUNT_MISMATCH', 'INVALID_ALLOCATION_ORDER', 'INDEPENDENT_RETURN_DISCOUNT', 'DISCOUNT_ALLOCATION_MISMATCH', 'DOCUMENT_AMOUNT_MISMATCH'],
  500: ['INTERNAL_ERROR'],
};
const receiptCodes: Readonly<Record<number, readonly string[]>> = {
  400: ['INVALID_HTTP_INPUT'], 401: ['UNAUTHENTICATED'], 403: ['FORBIDDEN', 'DESTINATION_SCOPE_FORBIDDEN'],
  404: ['DOCUMENT_NOT_FOUND', 'RECEIPT_NOT_FOUND'], 500: ['INTERNAL_ERROR'],
};

export function createSalesCommandHttpClient(options: HttpQueryOptions): SalesCommandClient {
  const { checked, request } = createCommandHttpTransport(options, {
    label: 'sales command',
    defaultMaxResponseBytes: 512 * 1024,
    maxMaxResponseBytes: 2 * 1024 * 1024,
    maxRequestBytes: DOCUMENT_COMMAND_MAX_REQUEST_BYTES,
    invalidInputCode: 'INVALID_SALES_COMMAND_INPUT',
    abortedCode: 'SALES_COMMAND_ABORTED',
    timeoutCode: 'SALES_COMMAND_TIMEOUT',
    earlyAuthFail: true,
    commandCodes,
    receiptCodes,
    allowErrorPayload: (_status, error, write) =>
      Object.keys(error).length === 3 && write && (
        (Object.hasOwn(error, 'settlement') && error.code === 'SETTLEMENT_MISMATCH')
        || (Object.hasOwn(error, 'creditLimit') && error.code === 'CREDIT_LIMIT_EXCEEDED')
        || (Object.hasOwn(error, 'negativeStock') && (error.code === 'INSUFFICIENT_STOCK' || error.code === 'NEGATIVE_STOCK_CONFIRMATION_REQUIRED'))
      ),
    createError: (kind, code, outcome, status, errorBody) =>
      new SalesCommandError(
        kind,
        code,
        outcome,
        status,
        (errorBody as { error?: { settlement?: unknown } } | undefined)?.error?.settlement,
        (errorBody as { error?: { creditLimit?: unknown } } | undefined)?.error?.creditLimit,
        (errorBody as { error?: { negativeStock?: unknown } } | undefined)?.error?.negativeStock,
      ),
    isError: (error): error is SalesCommandError => error instanceof SalesCommandError,
  });
  return Object.freeze({
    async execute(command, signal) {
      const input = checked(() => validateSalesCommand(command), true);
      return request('/sales/commands', signal, value => validateSalesResult(value, input), input);
    },
    async receipt(command, signal) {
      const input = checked(() => validateSalesCommand(command));
      return request(`/sales/receipts/${encodeURIComponent(input.requestKey)}`, signal, value => validateSalesReceipt(value, input));
    },
  } satisfies SalesCommandClient);
}
