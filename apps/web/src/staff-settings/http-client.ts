import { HttpQueryError, type HttpQueryOptions } from '../transport/http-query.ts';
import { createOrganizationMaintenanceReadClient } from '../settings/stores/maintenance-http-client.ts';
import type { StaffSettingsReader, AccountSettingsReader } from './contracts.ts';
import { projectStaffSettingsRecord, projectAccountSettingsRecord } from './response-validation.ts';

export function createStaffSettingsHttpReader(options: HttpQueryOptions): StaffSettingsReader {
  const client = createOrganizationMaintenanceReadClient(options);
  return Object.freeze<StaffSettingsReader>({ capabilities: Object.freeze({ roleFilter: true, loginStatusFilter: true, loginNameSearch: true }),
    async readList(read) {
      const query = read.parameters;
      if (query.loginStatus !== '' && query.loginStatus !== 'open' && query.loginStatus !== 'closed') throw new HttpQueryError('invalid-request', 'INVALID_STAFF_QUERY');
      if (!['在职', '离职', 'all'].includes(query.employmentStatus)) throw new HttpQueryError('invalid-request', 'INVALID_STAFF_QUERY');
      const parameters = { search: query.search, status: query.employmentStatus === '在职' ? 'normal' as const : query.employmentStatus === '离职' ? 'disabled' as const : 'all' as const,
        hallId: query.hallId, page: query.page, pageSize: query.pageSize, role: query.role, loginStatus: query.loginStatus };
      const result = await client.readList('STAFF', parameters, read.signal);
      return { page: result.page, pageSize: result.pageSize, total: result.total, items: result.items.map(projectStaffSettingsRecord) };
    },
    async readDetail(read) {
      const result = await client.readDetail('STAFF', read.parameters.id, read.signal);
      return result === null ? null : projectStaffSettingsRecord(result);
    },
  });
}
export function createAccountSettingsHttpReader(options: HttpQueryOptions): AccountSettingsReader {
  const client = createOrganizationMaintenanceReadClient(options);
  return Object.freeze<AccountSettingsReader>({
    async readList(read) {
      const result = await client.readList('ACCOUNT', read.parameters, read.signal);
      return { page: result.page, pageSize: result.pageSize, total: result.total, items: result.items.map(projectAccountSettingsRecord) };
    },
    async readDetail(read) {
      const result = await client.readDetail('ACCOUNT', read.parameters.id, read.signal);
      return result === null ? null : projectAccountSettingsRecord(result);
    },
  });
}

import { createCommandHttpTransport } from '../transport/http-command.ts';
import { StaffClientError, type StaffCommandClient } from './contracts.ts';
import { validateStaffCommand, staffReceiptIdentity, validateStaffReceiptIdentity, validateStaffResult, validateStaffReceipt } from './response-validation.ts';

const commandCodes: Readonly<Record<number, readonly string[]>> = {
  400: ['INVALID_STAFF_COMMAND', 'INVALID_ACCOUNT_COMMAND', 'INVALID_ACCOUNT_PASSWORD', 'INVALID_PARTY_INPUT', 'INVALID_ID', 'INVALID_HTTP_INPUT', 'INVALID_REQUEST', 'INVALID_JSON'],
  401: ['UNAUTHENTICATED'], 403: ['FORBIDDEN'], 404: ['STAFF_NOT_FOUND'],
  409: ['VERSION_CONFLICT', 'IDEMPOTENCY_CONFLICT', 'VERSION_STORAGE_OVERFLOW', 'NO_STAFF_CHANGE', 'INVALID_STAFF_STATE', 'INVALID_STAFF_ACCOUNT_STATE', 'STAFF_REFERENCE_UNAVAILABLE', 'LAST_AVAILABLE_ADMIN', 'ACCOUNT_LOGIN_CONFLICT'],
  429: ['AUTHENTICATION_BUSY'], 413: ['BODY_TOO_LARGE'], 415: ['UNSUPPORTED_MEDIA_TYPE'], 503: ['ACCOUNT_CREDENTIALS_NOT_READY'], 500: ['INTERNAL_ERROR'],
};
const receiptCodes: Readonly<Record<number, readonly string[]>> = {
  400: commandCodes[400]!, 401: ['UNAUTHENTICATED'], 403: ['FORBIDDEN'], 404: ['RECEIPT_NOT_FOUND'], 500: ['INTERNAL_ERROR'],
};

export function createStaffSettingsCommandClient(options: HttpQueryOptions): StaffCommandClient {
  const { base, checked, request } = createCommandHttpTransport(options, {
    label: 'staff',
    defaultMaxResponseBytes: 8 * 1024 * 1024,
    maxMaxResponseBytes: 32 * 1024 * 1024,
    maxRequestBytes: 16_384,
    invalidInputCode: 'INVALID_STAFF_COMMAND',
    abortedCode: 'STAFF_ABORTED',
    timeoutCode: 'STAFF_TIMEOUT',
    commandCodes,
    receiptCodes,
    isRejected: (status, code, write) =>
      (status >= 400 && status < 500 && status !== 429)
      || (write && status === 429 && code === 'AUTHENTICATION_BUSY')
      || (status === 503 && code === 'ACCOUNT_CREDENTIALS_NOT_READY'),
    createError: (kind, code, outcome, status) => new StaffClientError(kind, code, outcome, status),
    isError: (error): error is StaffClientError => error instanceof StaffClientError,
  });
  return Object.freeze<StaffCommandClient>({
    execute(command, signal) {
      const input = checked(() => validateStaffCommand(command), true), original = staffReceiptIdentity(input);
      if ((input.action === 'CREATE' || input.action === 'EDIT') && input.account?.password != null && new URL(base).protocol !== 'https:') {
        return Promise.reject(new StaffClientError('invalid-request', 'HTTPS_REQUIRED', 'not-sent'));
      }
      return request('/staff/commands', signal, value => validateStaffResult(value, original), input);
    },
    receipt(identity, signal) {
      const original = checked(() => validateStaffReceiptIdentity(identity));
      return request(`/staff/receipts/${encodeURIComponent(original.requestKey)}`, signal, value => validateStaffReceipt(value, original));
    },
  });
}
