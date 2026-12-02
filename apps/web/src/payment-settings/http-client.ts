import { HttpQueryError, type HttpQueryOptions } from '../transport/http-query.ts';
import { createOrganizationMaintenanceReadClient } from '../settings/stores/maintenance-http-client.ts';
import { PaymentClientError, type PaymentCommandClient, type PaymentSettingsKind, type PaymentSettingsReader } from './contracts.ts';
import { projectPaymentSettingsRecord, validatePaymentCommand, validatePaymentResult, validatePaymentReceipt } from './response-validation.ts';
function nativeKind(kind: PaymentSettingsKind) {
  if (kind !== 'methods' && kind !== 'accounts') throw new HttpQueryError('invalid-request', 'INVALID_PAYMENT_KIND');
  return kind === 'methods' ? 'PAYMENT_METHOD' as const : 'PAYMENT_ACCOUNT' as const;
}
export function createPaymentSettingsHttpReader(options: HttpQueryOptions): PaymentSettingsReader {
  const client = createOrganizationMaintenanceReadClient(options);
  return Object.freeze<PaymentSettingsReader>({
    supportsPaymentMethodFilter: true,
    async readList(kind, read) {
      const native = nativeKind(kind), query = read.parameters;
      if (kind === 'methods' && query.paymentMethodId !== null) throw new HttpQueryError('not-implemented', 'PAYMENT_METHOD_FILTER_NOT_AVAILABLE');
      const parameters = { search: query.search, status: query.status, hallId: null, page: query.page, pageSize: query.pageSize };
      const result = await client.readList(native, kind === 'accounts' ? { ...parameters, paymentMethodId: query.paymentMethodId } : parameters, read.signal);
      return { page: result.page, pageSize: result.pageSize, total: result.total, items: result.items.map(projectPaymentSettingsRecord) };
    },
    async readDetail(kind, read) {
      const result = await client.readDetail(nativeKind(kind), read.parameters.id, read.signal);
      return result === null ? null : projectPaymentSettingsRecord(result);
    },
  });
}

import { createCommandHttpTransport } from '../transport/http-command.ts';

const commandCodes: Readonly<Record<number, readonly string[]>> = {
  400: ['INVALID_PAYMENT_COMMAND', 'INVALID_PARTY_INPUT', 'INVALID_ID', 'INVALID_HTTP_INPUT', 'INVALID_REQUEST', 'INVALID_JSON'],
  401: ['UNAUTHENTICATED'], 403: ['FORBIDDEN'], 404: ['PAYMENT_NOT_FOUND'],
  409: ['VERSION_CONFLICT', 'IDEMPOTENCY_CONFLICT', 'IMMUTABLE_PAYMENT_METHOD', 'INVALID_PAYMENT_STATE', 'NO_PAYMENT_CHANGE',
    'PAYMENT_METHOD_IN_USE', 'PAYMENT_REFERENCE_UNAVAILABLE', 'PAYMENT_RELATION_IN_USE', 'VERSION_STORAGE_OVERFLOW'],
  413: ['PAYMENT_RELATION_TOO_LARGE', 'BODY_TOO_LARGE'], 415: ['UNSUPPORTED_MEDIA_TYPE'], 500: ['INTERNAL_ERROR'],
};
const receiptCodes: Readonly<Record<number, readonly string[]>> = {
  400: commandCodes[400]!, 401: ['UNAUTHENTICATED'], 403: ['FORBIDDEN'], 404: ['RECEIPT_NOT_FOUND'], 500: ['INTERNAL_ERROR'],
};

export function createPaymentSettingsCommandClient(options: HttpQueryOptions): PaymentCommandClient {
  const { checked, request } = createCommandHttpTransport(options, {
    label: 'payment',
    defaultMaxResponseBytes: 8 * 1024 * 1024,
    maxMaxResponseBytes: 32 * 1024 * 1024,
    maxRequestBytes: 1_048_576,
    invalidInputCode: 'INVALID_PAYMENT_COMMAND',
    abortedCode: 'PAYMENT_ABORTED',
    timeoutCode: 'PAYMENT_TIMEOUT',
    commandCodes,
    receiptCodes,
    createError: (kind, code, outcome, status) => new PaymentClientError(kind, code, outcome, status),
    isError: (error): error is PaymentClientError => error instanceof PaymentClientError,
  });
  return Object.freeze<PaymentCommandClient>({
    async execute(kind, command, signal) {
      const input = checked(() => validatePaymentCommand(kind, command), true);
      return request(`/payment/${kind}/commands`, signal, value => validatePaymentResult(value, kind, input), input);
    },
    async receipt(kind, command, signal) {
      const original = checked(() => validatePaymentCommand(kind, command));
      return request(`/payment/${kind}/receipts/${encodeURIComponent(original.requestKey)}`, signal, value => validatePaymentReceipt(value, kind, original));
    },
  });
}
