import type { HttpQueryOptions } from '../transport/http-query.ts';
import { createCommandHttpTransport } from '../transport/http-command.ts';
import { PartyClientError, type PartyClient, type PartyKind } from './contracts.ts';
import { validId, validKey, validateCandidateSearch, validateCandidates, validateCommand, validateDetail, validateKind,
  validateList, validateReceipt, validateResult, validateSearch } from './response-validation.ts';

export type { HttpQueryOptions } from '../transport/http-query.ts';

const codes: Readonly<Record<number, readonly string[]>> = {
  400: ['INVALID_PARTY_INPUT', 'INVALID_ID', 'INVALID_VERSION', 'INVALID_HTTP_INPUT', 'INVALID_JSON'],
  401: ['UNAUTHENTICATED'], 403: ['FORBIDDEN'], 404: ['PARTY_NOT_FOUND', 'RECEIPT_NOT_FOUND'],
  409: ['VERSION_CONFLICT', 'IDEMPOTENCY_CONFLICT', 'PARTY_CODE_CONFLICT', 'PARTY_CODE_EXHAUSTED',
    'CUSTOMER_DEFAULT_IN_USE', 'INVALID_PARTY_STATE', 'NO_PARTY_CHANGE', 'VERSION_STORAGE_OVERFLOW'],
  413: ['BODY_TOO_LARGE'], 415: ['UNSUPPORTED_MEDIA_TYPE'], 422: ['PARTY_READ_TOO_LARGE'],
  500: ['INTERNAL_ERROR'],
};
function family(kind: PartyKind): '/customers' | '/suppliers' {
  validateKind(kind);
  if (kind === 'CUSTOMER') return '/customers';
  if (kind === 'SUPPLIER') return '/suppliers';
  throw new Error('Invalid party kind.');
}

export function createPartyHttpClient(options: HttpQueryOptions): PartyClient {
  const fetchWithPricingHeader: typeof options.fetch = (input, init) => {
    const isCustomerRecordRead = init?.method === 'GET' && /\/customers(?:\?|\/[^/?]+$)/.test(input) && !input.includes('/customers/candidates') && !input.includes('/customers/receipts/');
    if (!isCustomerRecordRead) return options.fetch(input, init);
    const headers = init?.headers && !(init.headers instanceof Headers) && !Array.isArray(init.headers)
      ? { ...init.headers, 'x-naijue-party-pricing': 'customer-pricing-v1' }
      : (() => { const h = new Headers(init?.headers); h.set('x-naijue-party-pricing', 'customer-pricing-v1'); return h; })();
    return options.fetch(input, { ...init, headers });
  };
  const { checked, request } = createCommandHttpTransport({ ...options, fetch: fetchWithPricingHeader }, {
    label: 'party',
    defaultMaxResponseBytes: 8 * 1024 * 1024,
    maxMaxResponseBytes: 32 * 1024 * 1024,
    maxRequestBytes: 8192,
    invalidInputCode: 'INVALID_PARTY_INPUT',
    abortedCode: 'PARTY_ABORTED',
    timeoutCode: 'PARTY_TIMEOUT',
    commandCodes: codes,
    createError: (kind, code, outcome, status) => new PartyClientError(kind, code, outcome, status),
    isError: (error): error is PartyClientError => error instanceof PartyClientError,
  });
  return Object.freeze({
    async list(kind, parameters, signal) {
      const { path, query } = checked(() => ({ path: family(kind), query: validateSearch(parameters) }));
      const search = new URLSearchParams({ search: query.search, enabled: query.enabled, page: String(query.page), pageSize: String(query.pageSize) });
      return request(`${path}?${search}`, signal, value => validateList(value, query));
    },
    async detail(kind, id, signal) {
      const path = checked(() => { if (!validId(id)) throw new Error(); return `${family(kind)}/${encodeURIComponent(id)}`; });
      return request(path, signal, value => validateDetail(value, id));
    },
    async candidates(kind, parameters, signal) {
      const { path, query } = checked(() => ({ path: family(kind), query: validateCandidateSearch(parameters) }));
      const search = new URLSearchParams({ search: query.search, page: String(query.page), pageSize: String(query.pageSize) });
      return request(`${path}/candidates?${search}`, signal, value => validateCandidates(value, query));
    },
    async execute(kind, command, signal) {
      const { path, input } = checked(() => ({ path: family(kind), input: validateCommand(command) }), true);
      return request(`${path}/commands`, signal, value => validateResult(value, kind, input), input);
    },
    async receipt(kind, requestKey, signal) {
      const path = checked(() => { if (!validKey(requestKey)) throw new Error(); return `${family(kind)}/receipts/${encodeURIComponent(requestKey)}`; });
      return request(path, signal, value => validateReceipt(value, kind, requestKey));
    },
  } satisfies PartyClient);
}
