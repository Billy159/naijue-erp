import { httpErrorMessage, readTransport } from '../transport/http-error-message.ts';
import { catalogAccess } from '../catalog/bootstrap-client.ts';
import { DOCUMENT_COMMAND_MAX_REQUEST_BYTES } from '../../../../packages/application/src/document-payload-budget.ts';
import { createCommandHttpTransport, type CommandErrorKind, type CommandOutcome } from '../transport/http-command.ts';
import { createHttpJsonQuery, HttpQueryError, type HttpQueryErrorKind, type HttpQueryOptions } from '../transport/http-query.ts';
import { cancelBody, resolveSameOriginBase } from '../transport/http-stream.ts';
import { createPartyHttpClient } from '../parties/http-client.ts';
import type { PartyPageSize } from '../parties/contracts.ts';
import { validatedNegativeStockDiagnostic, type NegativeStockDiagnostic } from '../sales/commands/contracts.ts';
import type {
  PurchaseCommandResultDto, PurchaseDetailDto, PurchaseFilterDraft, PurchaseHistoryPageDto,
  PurchaseListPageDto, PurchaseProductDefaultDto, PurchaseResponsibleStaffPageDto, PurchaseSaveInput,
  PurchaseSupplierCandidateDto, PurchaseTotalsDto, PurchaseWarehousePageDto,
} from './contracts.ts';

const purchaseCommandCodes: Readonly<Record<number, readonly string[]>> = {
  400: ['INVALID_HTTP_INPUT', 'INVALID_ID', 'INVALID_QUANTITY', 'INVALID_MONEY', 'MONEY_PRECISION', 'INVALID_VERSION', 'INVALID_BUSINESS_DATE', 'INVALID_BUSINESS_TYPE', 'INVALID_REQUEST_KEY', 'INVALID_JSON'],
  401: ['UNAUTHENTICATED'],
  403: ['FORBIDDEN'],
  404: ['PRODUCT_NOT_FOUND', 'DOCUMENT_NOT_FOUND', 'RECEIPT_NOT_FOUND'],
  409: ['RESPONSIBLE_STAFF_UNAVAILABLE', 'PRODUCT_REFERENCE_UNAVAILABLE', 'PRODUCT_SIZE_GROUP_MISMATCH', 'PRODUCT_SPEC_CONFLICT', 'PRODUCT_DELETED', 'PRODUCT_EVIDENCE_CAPACITY_EXCEEDED', 'NATIVE_CATALOGUE_FACTS_UNAVAILABLE', 'VERSION_CONFLICT', 'IDEMPOTENCY_CONFLICT', 'INVALID_STATE', 'INVENTORY_NOT_READY', 'MISSING_POSTING_PROVENANCE', 'BASELINE_COVERAGE_UNKNOWN', 'INSUFFICIENT_STOCK', 'NEGATIVE_STOCK_CONFIRMATION_REQUIRED', 'SUPPLIER_UNAVAILABLE', 'WAREHOUSE_UNAVAILABLE', 'SKU_UNAVAILABLE'],
  413: ['BODY_TOO_LARGE', 'PRODUCT_MAINTENANCE_TOO_LARGE'],
  415: ['UNSUPPORTED_MEDIA_TYPE'],
  422: ['VERSION_STORAGE_OVERFLOW', 'QUANTITY_OVERFLOW', 'MONEY_OVERFLOW', 'EMPTY_DOCUMENT', 'INVALID_LINE', 'INVALID_LINES', 'INVALID_PURCHASE_QUANTITY', 'INVALID_RESPONSIBLE_STAFF', 'FOREIGN_LINE_ID'],
  500: ['INTERNAL_ERROR'],
  503: ['PRODUCT_EVIDENCE_CAPACITY_NOT_READY', 'DOCUMENT_BARCODE_SCHEMA_NOT_READY', 'SERVICE_NOT_READY', 'SERVICE_UNAVAILABLE'],
};

const purchaseCommandMessages: Readonly<Record<HttpQueryErrorKind, string>> = {
  'invalid-request': '进货单填写内容有误，请核对后重试。',
  unauthenticated: '登录已失效，请重新登录。',
  forbidden: '无权执行当前进货单操作。',
  'not-found': '未找到该进货单或提交记录。',
  conflict: '单据版本、状态或库存已变化，请刷新核对后重试。',
  'too-large': '单据内容超出大小限制，请拆单录入。',
  network: '网络连接中断，请稍后重试。',
  timeout: '请求响应超时，请稍后核查结果。',
  aborted: '已停止等待当前请求。',
  'malformed-response': '服务器返回数据异常，请重试。',
  unavailable: '服务暂不可用，请稍后重试。',
  'not-implemented': '当前操作暂未启用。',
  http: '服务器暂未完成请求，请稍后重试。',
};

function mapCommandKind(kind: CommandErrorKind, status: number | null): HttpQueryErrorKind {
  if (kind === 'server') return status === 503 ? 'unavailable' : 'http';
  if (status === 413) return 'too-large';
  return kind;
}

export class PurchaseCommandError extends HttpQueryError {
  readonly outcome: CommandOutcome;
  readonly negativeStock: NegativeStockDiagnostic | null;
  constructor(
    kind: CommandErrorKind,
    code: string,
    outcome: CommandOutcome,
    status: number | null = null,
    serverMessage?: string,
    negativeStock: unknown = null,
  ) {
    const mappedKind = mapCommandKind(kind, status);
    super(mappedKind, code, status);
    this.outcome = outcome;
    this.message = httpErrorMessage(status ?? 0, { message: serverMessage }, purchaseCommandMessages[mappedKind]);
    this.negativeStock = (code === 'INSUFFICIENT_STOCK' || code === 'NEGATIVE_STOCK_CONFIRMATION_REQUIRED')
      ? validatedNegativeStockDiagnostic(negativeStock)
      : null;
  }
}

function serializeFilter(f: PurchaseFilterDraft) {
  return {
    startDate: f.startDate, endDate: f.endDate,
    businessTypes: [...f.businessTypes], statuses: [...f.statuses],
    supplierIds: f.suppliers.map(s => s.id), warehouseIds: f.warehouses.map(w => w.id),
    productIds: f.products.map(p => p.id),
    responsibleStaffId: f.responsible?.id ?? null,
    keyword: f.keyword.trim() || null,
  };
}

export function createPurchaseHttpClient(options: HttpQueryOptions) {
  const owner = catalogAccess(options);
  const defaults = new Map<string, PurchaseProductDefaultDto>();
  let priceVersion = -1;
  let expires = 0;
  const http = createHttpJsonQuery(options);
  const commandTransport = createCommandHttpTransport(options, {
    label: 'purchase command',
    defaultMaxResponseBytes: 512 * 1024,
    maxMaxResponseBytes: 2 * 1024 * 1024,
    maxRequestBytes: DOCUMENT_COMMAND_MAX_REQUEST_BYTES,
    invalidInputCode: 'INVALID_PURCHASE_COMMAND_INPUT',
    abortedCode: 'PURCHASE_COMMAND_ABORTED',
    timeoutCode: 'PURCHASE_COMMAND_TIMEOUT',
    earlyAuthFail: true,
    commandCodes: purchaseCommandCodes,
    allowErrorPayload: (_status, error, write) =>
      Object.keys(error).length === 3 && write && Object.hasOwn(error, 'negativeStock')
      && (error.code === 'INSUFFICIENT_STOCK' || error.code === 'NEGATIVE_STOCK_CONFIRMATION_REQUIRED'),
    createError: (kind, code, outcome, status, errorBody) => {
      const errObj = (errorBody as { error?: { message?: unknown; negativeStock?: unknown } } | undefined)?.error;
      return new PurchaseCommandError(
        kind,
        code,
        outcome,
        status,
        typeof errObj?.message === 'string' ? errObj.message : undefined,
        errObj?.negativeStock,
      );
    },
    isError: (error): error is PurchaseCommandError => error instanceof PurchaseCommandError,
  });
  const parties = createPartyHttpClient(options);
  const base = resolveSameOriginBase(options.origin, options.basePath, {
    originMessage: 'An explicit HTTP application origin is required.',
    clientMessage: 'An explicit same-origin HTTP application origin and basePath are required.',
  });
  return Object.freeze({
    readList(filter: PurchaseFilterDraft, page: number, pageSize: number, signal: AbortSignal): Promise<PurchaseListPageDto> {
      return http.post('/purchases/query', { filter: serializeFilter(filter), page, pageSize }, signal, v => v as PurchaseListPageDto);
    },
    readTotals(filter: PurchaseFilterDraft, signal: AbortSignal): Promise<PurchaseTotalsDto> {
      return http.post('/purchases/totals/query', { filter: serializeFilter(filter) }, signal, v => v as PurchaseTotalsDto);
    },
    readDetail(purchaseId: string, signal: AbortSignal): Promise<PurchaseDetailDto> {
      return http.post('/purchases/detail/query', { purchaseId }, signal, v => v as PurchaseDetailDto);
    },
    readHistory(purchaseId: string, page: number, pageSize: number, signal: AbortSignal): Promise<PurchaseHistoryPageDto> {
      return http.post('/purchases/history/query', { purchaseId, page, pageSize }, signal, v => v as PurchaseHistoryPageDto);
    },
    readWarehouses(search: string, page: number, pageSize: number, signal: AbortSignal): Promise<PurchaseWarehousePageDto> {
      return http.post('/purchases/warehouses/query', { search, selectedIds: [], page, pageSize }, signal, v => v as PurchaseWarehousePageDto);
    },
    readResponsibleStaff(search: string, page: number, pageSize: number, signal: AbortSignal): Promise<PurchaseResponsibleStaffPageDto> {
      return http.post('/purchases/responsible-staff/query', { search, page, pageSize }, signal, v => v as PurchaseResponsibleStaffPageDto);
    },
    async readSuppliers(search: string, page: number, pageSize: number, signal: AbortSignal): Promise<{ readonly items: readonly PurchaseSupplierCandidateDto[]; readonly total: number }> {
      const normalizedSize: PartyPageSize = pageSize >= 100 ? 100 : pageSize >= 50 ? 50 : 20;
      const res = await parties.candidates('SUPPLIER', { search: search.trim(), page, pageSize: normalizedSize }, signal);
      return { items: res.items.map(item => ({ ...item, enabled: true })), total: res.total };
    },
    readProductDefaults(productIds: readonly string[], signal: AbortSignal): Promise<{ readonly items: readonly PurchaseProductDefaultDto[] }> {
      const ids = [...new Set(productIds)];
      const version = owner?.version;
      const cacheable = owner && owner === catalogAccess(options) && !signal.aborted && ids.length > 0 && ids.length <= 200;
      if (cacheable && version !== undefined && (priceVersion !== version || Date.now() >= expires)) {
        defaults.clear();
        priceVersion = version;
        expires = Date.now() + 60_000;
      }
      if (cacheable && ids.every(id => defaults.has(id))) return Promise.resolve({ items: ids.map(id => defaults.get(id)!) });
      return http.post('/purchases/product-defaults/query', { productIds: ids }, signal, v => v as { items: PurchaseProductDefaultDto[] }).then(res => {
        if (cacheable && owner === catalogAccess(options) && priceVersion === version && !signal.aborted) {
          for (const item of res.items) if (ids.includes(item.productId)) defaults.set(item.productId, item);
        }
        return res;
      });
    },
    save(requestKey: string, input: PurchaseSaveInput, signal: AbortSignal): Promise<PurchaseCommandResultDto> {
      return commandTransport.request('/purchases/commands', signal, v => v as PurchaseCommandResultDto, {
        action: 'SAVE', requestKey, expectedVersion: input.expectedVersion,
        proposal: {
          purchaseId: input.purchaseId, businessDate: input.businessDate, businessType: input.businessType,
          supplierId: input.supplierId, warehouseId: input.warehouseId,
          ...(input.responsibleStaffId !== undefined ? { responsibleStaffId: input.responsibleStaffId } : {}),
          note: input.note, lines: input.lines,
        },
      });
    },
    transition(
      action: 'APPROVE' | 'UNAPPROVE' | 'VOID',
      requestKey: string,
      purchaseId: string,
      expectedVersion: number,
      signal: AbortSignal,
      transitionOptions?: { readonly confirmNegativeStock?: true },
    ): Promise<PurchaseCommandResultDto> {
      return commandTransport.request('/purchases/commands', signal, v => v as PurchaseCommandResultDto, {
        action,
        requestKey,
        purchaseId,
        expectedVersion,
        ...(action === 'APPROVE' && transitionOptions?.confirmNegativeStock ? { confirmNegativeStock: true } : {}),
      });
    },
    async readReceipt(requestKey: string, signal: AbortSignal): Promise<PurchaseCommandResultDto | null> {
      const response = await readTransport(() => options.fetch(`${base}/purchases/receipts/${encodeURIComponent(requestKey)}`, {
        method: 'GET', mode: 'same-origin', credentials: 'same-origin', cache: 'no-store',
        redirect: 'error', headers: { Accept: 'application/json' }, signal,
      }));
      if (response.status === 404) { await cancelBody(response); return null; }
      if (response.status === 401) { await cancelBody(response); throw new HttpQueryError('unauthenticated', 'UNAUTHENTICATED', 401); }
      if (response.status === 403) { await cancelBody(response); throw new HttpQueryError('forbidden', 'FORBIDDEN', 403); }
      if (response.status !== 200) { await cancelBody(response); throw new HttpQueryError('unavailable', 'RECEIPT_UNAVAILABLE', response.status); }
      const payload = await readTransport(() => response.json()) as { readonly result?: PurchaseCommandResultDto };
      if (!payload?.result?.purchaseId) throw new HttpQueryError('malformed-response', 'INVALID_RECEIPT', 200);
      return payload.result;
    },
  });
}
export type PurchaseHttpClient = ReturnType<typeof createPurchaseHttpClient>;
