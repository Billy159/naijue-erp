import type { HttpQueryOptions } from '../transport/http-query.ts';
import { createCommandHttpTransport } from '../transport/http-command.ts';
import { AccountClientError, type AccountCommandClient } from './contracts.ts';
import { validateAccountCommand, accountReceiptIdentity, validateAccountReceiptIdentity, validateAccountResult, validateAccountReceipt } from './response-validation.ts';
export { createAccountSettingsHttpReader } from '../staff-settings/http-client.ts';

const commandCodes: Readonly<Record<number, readonly string[]>> = {
  400: ['INVALID_ACCOUNT_COMMAND', 'INVALID_ACCOUNT_PASSWORD', 'INVALID_PARTY_INPUT', 'INVALID_ID', 'INVALID_HTTP_INPUT', 'INVALID_REQUEST', 'INVALID_JSON'],
  401: ['UNAUTHENTICATED'], 403: ['FORBIDDEN'], 404: ['ACCOUNT_NOT_FOUND'],
  409: ['VERSION_CONFLICT', 'IDEMPOTENCY_CONFLICT', 'VERSION_STORAGE_OVERFLOW', 'NO_ACCOUNT_CHANGE', 'INVALID_ACCOUNT_STATE', 'ACCOUNT_REFERENCE_UNAVAILABLE', 'LAST_AVAILABLE_ADMIN', 'ACCOUNT_LOGIN_CONFLICT'],
  413: ['BODY_TOO_LARGE'], 415: ['UNSUPPORTED_MEDIA_TYPE'], 503: ['ACCOUNT_CREDENTIALS_NOT_READY'], 500: ['INTERNAL_ERROR'],
};
const receiptCodes: Readonly<Record<number, readonly string[]>> = {
  400: commandCodes[400]!, 401: ['UNAUTHENTICATED'], 403: ['FORBIDDEN'], 404: ['RECEIPT_NOT_FOUND'], 500: ['INTERNAL_ERROR'],
};

export function createAccountSettingsCommandClient(options: HttpQueryOptions): AccountCommandClient {
  const { base, checked, request } = createCommandHttpTransport(options, {
    label: 'account',
    defaultMaxResponseBytes: 8 * 1024 * 1024,
    maxMaxResponseBytes: 32 * 1024 * 1024,
    maxRequestBytes: 8_192,
    invalidInputCode: 'INVALID_ACCOUNT_COMMAND',
    abortedCode: 'ACCOUNT_ABORTED',
    timeoutCode: 'ACCOUNT_TIMEOUT',
    commandCodes,
    receiptCodes,
    isRejected: (status, code) => (status >= 400 && status < 500) || (status === 503 && code === 'ACCOUNT_CREDENTIALS_NOT_READY'),
    createError: (kind, code, outcome, status) => new AccountClientError(kind, code, outcome, status),
    isError: (error): error is AccountClientError => error instanceof AccountClientError,
  });
  return Object.freeze<AccountCommandClient>({
    execute(command, signal) {
      const input = checked(() => validateAccountCommand(command), true), original = accountReceiptIdentity(input);
      if ((input.action === 'CREATE' || input.action === 'RESET_PASSWORD') && new URL(base).protocol !== 'https:') {
        return Promise.reject(new AccountClientError('invalid-request', 'HTTPS_REQUIRED', 'not-sent'));
      }
      return request('/accounts/commands', signal, value => validateAccountResult(value, original), input);
    },
    receipt(identity, signal) {
      const original = checked(() => validateAccountReceiptIdentity(identity));
      return request(`/accounts/receipts/${encodeURIComponent(original.requestKey)}`, signal, value => validateAccountReceipt(value, original));
    },
  });
}
