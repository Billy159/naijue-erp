import type { CandidatePage, CandidateParameters, InventoryFilter, InventoryPage, InventoryParameters, InventoryPageView, InventoryProduct, StockTotal, InventoryReader, Selection } from '../inventory/index.ts';
import type { ProductBasics, ProductImage, ProductImageParameters, ProductImages, ProductParameters, ProductSpecifications, ProductReadOnlyReader } from '../inventory/index.ts';
import { entityId, version as nativeVersion, type EntityId, type Version } from '../../../../packages/domain/src/index.ts';
import type { QueryRead } from '../loading/index.ts';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/, REQUEST_KEY_RE = /^[A-Za-z0-9._:-]{1,200}$/, ISO_OFFSET_RE = /(?:Z|[+-]\d{2}:\d{2})$/;
export const isLowercaseUuid = (v: unknown): v is string => typeof v === 'string' && UUID_RE.test(v);
export const isSafeVersion = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 2147483647;
export const isRequestKey = (v: unknown): v is string => typeof v === 'string' && REQUEST_KEY_RE.test(v);
export const isIsoTimestamp = (v: unknown): v is string => typeof v === 'string' && v.length <= 64 && ISO_OFFSET_RE.test(v) && Number.isFinite(Date.parse(v));
export type MaintenanceErrorKind = 'invalid-request' | 'unauthenticated' | 'forbidden' | 'not-found' | 'conflict' | 'network' | 'timeout' | 'aborted' | 'malformed-response' | 'server';
export type MaintenanceErrorOutcome = 'not-sent' | 'rejected' | 'uncertain' | 'read';
const MAINT_ERR_MSG: Readonly<Record<MaintenanceErrorKind, string>> = { 'invalid-request': '请求未通过校验。', unauthenticated: '登录已失效。', forbidden: '无权访问当前资料。', 'not-found': '未找到当前资料或回执。', conflict: '资料已改变或有关联限制。', network: '连接中断。', timeout: '请求超时。', aborted: '请求已中止。', 'malformed-response': '服务器返回无效。', server: '服务器暂未完成请求。' };
export class MaintenanceClientError extends Error {
  readonly kind: MaintenanceErrorKind; readonly code: string; readonly outcome: MaintenanceErrorOutcome; readonly status: number | null;
  constructor(kind: MaintenanceErrorKind, code: string, outcome: MaintenanceErrorOutcome, status: number | null = null, name = 'MaintenanceClientError') {
    super(MAINT_ERR_MSG[kind]); this.name = kind === 'aborted' ? 'AbortError' : name; this.kind = kind; this.code = code; this.outcome = outcome; this.status = status;
  }
}
export function deepFreeze<T>(value: T): T {
  const copy = structuredClone(value), freeze = (v: unknown): void => { if (v && typeof v === 'object' && !Object.isFrozen(v)) { for (const c of Object.values(v)) freeze(c); Object.freeze(v); } };
  freeze(copy); return copy;
}
export const sameReadScope = (a: { readonly active: boolean; readonly identity: { readonly accountId: string; readonly sessionRevision: string; readonly permissionRevision: string } }, b: typeof a): boolean =>
  a.active && b.active && a.identity.accountId === b.identity.accountId && a.identity.sessionRevision === b.identity.sessionRevision && a.identity.permissionRevision === b.identity.permissionRevision;
export function exactRecord(v: unknown, keys: readonly string[], msg = 'Invalid response shape', allowNullProto = false): Record<string, unknown> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new TypeError(msg);
  const proto = Object.getPrototypeOf(v); if (proto !== Object.prototype && !(allowNullProto && proto === null)) throw new TypeError(msg);
  const row = v as Record<string, unknown>; if (Object.keys(row).length !== keys.length || !keys.every(k => Object.hasOwn(row, k))) throw new TypeError(msg);
  return row;
}
export const expectedPageRowCount = (total: string | number | bigint, page: number, pageSize: number): number => { const r = BigInt(total) - BigInt(page - 1) * BigInt(pageSize), l = BigInt(pageSize); return Number(r < 0n ? 0n : r > l ? l : r); };
export interface MaintenanceMutationCommandShape { readonly action: string; readonly id?: string; readonly expectedVersion?: number }
export function validateMaintenanceMutationResult<K extends string>(v: unknown, expectedKind: K, orig: MaintenanceMutationCommandShape, opts?: { readonly allowNullPrototype?: boolean; readonly message?: string }) {
  const msg = opts?.message ?? 'Invalid maintenance result', r = exactRecord(v, ['operationId', 'kind', 'targetId', 'version'], msg, opts?.allowNullPrototype);
  const exp = orig.action === 'CREATE' ? 1 : (orig.expectedVersion ?? 0) + 1;
  if (!isLowercaseUuid(r.operationId) || !isLowercaseUuid(r.targetId) || r.kind !== expectedKind || !isSafeVersion(r.version) || r.version !== exp || (orig.action !== 'CREATE' && r.targetId !== orig.id)) throw new TypeError(msg);
  return Object.freeze({ operationId: r.operationId, kind: expectedKind, targetId: r.targetId, version: r.version });
}
export function validateMaintenanceCommandReceipt<A extends string, R>(v: unknown, orig: { readonly requestKey: string; readonly action: A }, parseResult: (raw: unknown) => R, opts?: { readonly allowNullPrototype?: boolean; readonly message?: string }) {
  const msg = opts?.message ?? 'Invalid maintenance receipt', r = exactRecord(v, ['requestKey', 'action', 'status', 'completedAt', 'result'], msg, opts?.allowNullPrototype);
  if (r.requestKey !== orig.requestKey || r.action !== orig.action || r.status !== 'COMMITTED' || !isIsoTimestamp(r.completedAt)) throw new TypeError(msg);
  return Object.freeze({ requestKey: orig.requestKey, action: orig.action, status: 'COMMITTED' as const, completedAt: r.completedAt, result: parseResult(r.result) });
}
export function createKeyedWorkspace<K extends string, E extends { canLeave(): boolean; requestClose(): boolean; discard(): boolean; dispose(): void; getSnapshot(): { readonly disposed: boolean }; readonly hasUnresolvedWrite: boolean }, V>(
  scope: import('../loading/index.ts').ReadScope, keys: readonly K[], createView: (init?: K) => V, createEditor: (kind: K, arg: unknown, otherBusy: () => boolean) => E,
) {
  const empty = () => Object.freeze(Object.fromEntries(keys.map(k => [k, null])) as Record<K, E | null>);
  let snapshot: Readonly<Record<K, E | null>> = empty(), view: V | null = null;
  const listeners = new Set<() => void>(), notify = () => { for (const l of [...listeners]) try { l(); } catch {} };
  const close = (kind: K): boolean => { const e = snapshot[kind]; if (e && !e.getSnapshot().disposed && !e.canLeave()) { e.requestClose(); return false; } if (e && !e.discard()) return false; snapshot = Object.freeze({ ...snapshot, [kind]: null }); notify(); return true; };
  scope.signal.addEventListener('abort', () => { for (const e of Object.values<E | null>(snapshot)) e?.dispose(); snapshot = empty(); view = null; notify(); listeners.clear(); }, { once: true });
  return {
    scope, matches: (s: typeof scope) => sameReadScope(scope, s), getSnapshot: () => snapshot,
    getViewState: (init?: K): V | null => scope.active ? view ??= createView(init) : null,
    subscribe: (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; },
    open(kind: K, arg: unknown): E | null {
      if (!scope.active || !keys.includes(kind)) return null;
      const prev = snapshot[kind]; if (prev && !prev.canLeave()) { prev.requestClose(); return null; }
      prev?.dispose();
      const ed = createEditor(kind, arg, () => Object.values<E | null>(snapshot).some(i => i?.hasUnresolvedWrite));
      snapshot = Object.freeze({ ...snapshot, [kind]: ed }); notify(); return ed;
    }, close,
    hasUnresolvedWrite: () => Object.values<E | null>(snapshot).some(e => e?.hasUnresolvedWrite),
    canLeave: () => Object.values<E | null>(snapshot).every(e => e?.canLeave() ?? true),
    dispose: () => scope.dispose(),
  };
}
const obj = (v: unknown): Record<string, unknown> => { if (!v || typeof v !== 'object' || Array.isArray(v)) throw new TypeError('Invalid query response.'); return v as Record<string, unknown>; };
export const inventoryViewResponse = (v: unknown, p: Readonly<InventoryParameters>): InventoryPageView => { const r = obj(v); if (r.page !== p.page || r.pageSize !== p.pageSize || !Array.isArray(r.products) || !Array.isArray(r.warehouseLabels) || typeof r.readReference !== 'string') throw new TypeError('Invalid query response.'); return v as InventoryPageView; };
export const inventoryResponse = (v: unknown, p: Readonly<InventoryParameters>): InventoryPage => { const page = inventoryViewResponse(v, p); if (!page.allMatchesTotal) throw new TypeError('Invalid query response.'); return page as InventoryPage; };
export const inventoryTotalResponse = (v: unknown): StockTotal => { const t = obj(obj(v).allMatchesTotal) as unknown as StockTotal; if (typeof t.knownQuantity !== 'string' || !/^(?:0|-?[1-9]\d*)$/.test(t.knownQuantity)) throw new TypeError('Invalid query response.'); return t; };
export interface InventoryStreamValidationContext { readonly productIds: ReadonlySet<string>; readonly fitIds: ReadonlySet<string>; readonly selectedWarehouses: ReadonlySet<string>; readonly warehouseLabels: readonly string[]; readonly labelIndices: ReadonlyMap<string, readonly number[]>; readonly warehouseLabelById: Map<string, string>; readonly warehouseIdByLabel: Map<string, string> }
export function createInventoryStreamValidationContext(filter: InventoryFilter, warehouseLabels: readonly string[]): InventoryStreamValidationContext {
  const labelIndices = new Map<string, number[]>();
  for (let i = 0; i < warehouseLabels.length; i++) { const lbl = warehouseLabels[i]!, l = labelIndices.get(lbl); if (l) l.push(i); else labelIndices.set(lbl, [i]); }
  return { productIds: new Set(filter.products.map(v => v.id)), fitIds: new Set(filter.fits.map(v => v.id)), selectedWarehouses: new Set(filter.warehouses.map(v => v.id)), warehouseLabels, labelIndices, warehouseLabelById: new Map(), warehouseIdByLabel: new Map() };
}
export const inventoryProductResponse = (v: unknown, _f: InventoryFilter, _w: readonly string[], _ctx?: InventoryStreamValidationContext): InventoryProduct => { const r = obj(v); if (typeof r.id !== 'string' || !Array.isArray(r.sizes) || !Array.isArray(r.colorFits)) throw new TypeError('Invalid query response.'); return v as InventoryProduct; };
export const candidatesResponse = (v: unknown, p: Readonly<CandidateParameters>): CandidatePage => { const r = obj(v); if (r.page !== p.page || !Array.isArray(r.items) || typeof r.exactTotal !== 'number') throw new TypeError('Invalid query response.'); return v as CandidatePage; };
export const productBasicsResponse = (v: unknown, p: Readonly<ProductParameters>): ProductBasics | null => v === null ? null : obj(v).productId === p.productId ? v as ProductBasics : (() => { throw new TypeError('Invalid query response.'); })();
export const productSpecificationsResponse = (v: unknown, p: Readonly<ProductParameters>): ProductSpecifications | null => v === null ? null : obj(v).productId === p.productId && Array.isArray((v as Record<string, unknown>).skus) ? v as ProductSpecifications : (() => { throw new TypeError('Invalid query response.'); })();
export const productImagesResponse = (v: unknown, p: Readonly<ProductParameters>): ProductImages | null => v === null ? null : obj(v).productId === p.productId && Array.isArray((v as Record<string, unknown>).images) ? v as ProductImages : (() => { throw new TypeError('Invalid query response.'); })();
export const productImageResponse = (v: unknown, p: Readonly<ProductImageParameters>): ProductImage => { const r = obj(v); if (r.productId !== p.productId || r.imageId !== p.imageId || typeof r.url !== 'string') throw new TypeError('Invalid query response.'); return v as ProductImage; };

export type QueryFetch = (input: string, init: RequestInit) => Promise<Response>;
export interface HttpQueryOptions { readonly fetch: QueryFetch; readonly origin: string; readonly basePath: string; readonly maxResponseBytes?: number; readonly timeoutMs?: number }
export type HttpQueryErrorKind = 'unauthenticated' | 'forbidden' | 'conflict' | 'unavailable' | 'not-found' | 'not-implemented' | 'invalid-request' | 'too-large' | 'network' | 'aborted' | 'timeout' | 'malformed-response' | 'http';
const messages: Readonly<Record<HttpQueryErrorKind, string>> = {
  unauthenticated: 'Authentication is required for this read.', forbidden: 'This read is not authorized.', conflict: 'This read conflicts with the current server state.',
  unavailable: 'The requested facts are not available yet.', 'not-found': 'The requested read target was not found.', 'not-implemented': 'This read capability is not configured.',
  'invalid-request': 'The read parameters were rejected.', 'too-large': 'The read exceeds a technical size limit.', network: 'The read could not reach the server.',
  aborted: 'The read was cancelled.', timeout: 'The read timed out.', 'malformed-response': 'The server did not return a valid read response.', http: 'The server could not complete this read.',
};
export class HttpQueryError extends Error {
  readonly kind: HttpQueryErrorKind; readonly code: string; readonly status: number | null;
  constructor(kind: HttpQueryErrorKind, code: string, status: number | null = null) {
    super(messages[kind]); this.name = kind === 'aborted' ? 'AbortError' : 'HttpQueryError'; this.kind = kind; this.code = code; this.status = status;
  }
}
const serverCodes: Readonly<Record<number, readonly string[]>> = {
  400: ['INVALID_INVENTORY_INPUT', 'INVALID_PRODUCT_QUERY', 'INVALID_JSON'], 401: ['UNAUTHENTICATED'], 403: ['FORBIDDEN'], 404: ['PRODUCT_IMAGE_NOT_FOUND'],
  408: ['INVENTORY_READ_ABORTED', 'PRODUCT_READ_ABORTED'], 409: ['CONFLICT'], 413: ['BODY_TOO_LARGE', 'PRODUCT_READ_TOO_LARGE'], 415: ['UNSUPPORTED_MEDIA_TYPE'],
  500: ['INTERNAL_ERROR'], 501: ['PRODUCT_MEDIA_NOT_IMPLEMENTED'], 503: ['INVENTORY_NOT_READY', 'PRODUCT_MEDIA_NOT_READY', 'SERVICE_NOT_READY', 'SERVICE_UNAVAILABLE'],
};
const statusKinds: Readonly<Record<number, HttpQueryErrorKind>> = { 400: 'invalid-request', 401: 'unauthenticated', 403: 'forbidden', 404: 'not-found', 408: 'aborted', 409: 'conflict', 413: 'too-large', 415: 'invalid-request', 501: 'not-implemented', 503: 'unavailable' };
const statusFallback: Readonly<Record<number, string>> = { 400: 'INVALID_QUERY', 401: 'UNAUTHENTICATED', 403: 'FORBIDDEN', 404: 'NOT_FOUND', 408: 'READ_ABORTED', 409: 'CONFLICT', 413: 'READ_TOO_LARGE', 415: 'UNSUPPORTED_MEDIA_TYPE', 500: 'INTERNAL_ERROR', 501: 'NOT_IMPLEMENTED', 503: 'SERVICE_UNAVAILABLE' };

export interface HttpJsonQuery { post<T>(path: string, body: unknown, signal: AbortSignal, validate: (value: unknown) => T, inventoryView?: 'page' | 'total'): Promise<T> }
export function createHttpJsonQuery(options: HttpQueryOptions, requestBudgetBytes?: number): HttpJsonQuery {
  if (typeof options?.fetch !== 'function') throw new TypeError('An injected fetch implementation is required.');
  const fetch = options.fetch;
  const base = resolveSameOriginBase(options.origin, options.basePath, { originMessage: 'An explicit HTTP application origin is required.', clientMessage: 'An explicit same-origin HTTP application origin and basePath are required.' });
  const limit = boundedResourceOption(options.maxResponseBytes, 8 * 1024 * 1024, 32 * 1024 * 1024, 'Invalid HTTP query resource limit.');
  const timeoutMs = boundedResourceOption(options.timeoutMs, 30_000, 120_000, 'Invalid HTTP query resource limit.');
  const requestLimit = boundedResourceOption(requestBudgetBytes, 65_536, 32 * 1024 * 1024, 'Invalid HTTP query resource limit.');
  return Object.freeze({ async post<T>(path: string, body: unknown, callerSignal: AbortSignal, validate: (value: unknown) => T, inventoryView?: 'page' | 'total'): Promise<T> {
    if (!/^\/(?:[a-z0-9-]+\/)*[a-z0-9-]+$/.test(path) || /[\r\n]/.test(path)) throw new HttpQueryError('invalid-request', 'INVALID_QUERY_ROUTE');
    if (callerSignal.aborted) throw new HttpQueryError('aborted', 'QUERY_ABORTED');
    let payload: string;
    try { const s = JSON.stringify(body); if (typeof s !== 'string') throw new Error(); payload = s; } catch { throw new HttpQueryError('invalid-request', 'INVALID_QUERY_BODY'); }
    if (new TextEncoder().encode(payload).byteLength > requestLimit) throw new HttpQueryError('too-large', 'REQUEST_TOO_LARGE');
    const deadline = createDeadlineContext(callerSignal, timeoutMs, timedOut => timedOut ? new HttpQueryError('timeout', 'QUERY_TIMEOUT') : new HttpQueryError('aborted', 'QUERY_ABORTED'));
    const { signal, checkpoint: ensureActive, interrupted } = deadline;
    const readJson = (response: Response, maxBytes: number) => readBoundedResponseJson(response, { signal, limit: maxBytes, checkpoint: ensureActive, interrupted, invalidError: () => new HttpQueryError('malformed-response', 'INVALID_RESPONSE'), tooLargeError: () => new HttpQueryError('too-large', 'RESPONSE_TOO_LARGE') });
    const url = `${base}${path}`;
    try {
      const pending = Promise.resolve().then(() => {
        ensureActive();
        return fetch(url, { method: 'POST', mode: 'same-origin', credentials: 'same-origin', cache: 'no-store', redirect: 'error', headers: { Accept: 'application/json', 'Content-Type': 'application/json', ...(inventoryView ? { 'X-Naijue-Inventory-View': inventoryView } : {}) }, body: payload, signal });
      });
      void pending.then(r => { if (signal.aborted) cancelBody(r); }, () => {});
      const response = await waitForResponse(pending, signal, interrupted);
      try { ensureActive(); } catch (e) { cancelBody(response); throw e; }
      if (response.redirected || response.type === 'opaqueredirect' || (response.url && response.url !== url)) { cancelBody(response); throw new HttpQueryError('malformed-response', 'UNEXPECTED_REDIRECT'); }
      if (!response.ok) {
        let code: string | undefined;
        try {
          const data = await readJson(response, Math.min(limit, 16_384));
          const err = data && typeof data === 'object' && !Array.isArray(data) && Object.keys(data).length === 1 ? (data as { error?: unknown }).error : null;
          if (err && typeof err === 'object' && !Array.isArray(err) && Object.keys(err).length === 2 && typeof (err as { code?: unknown }).code === 'string' && typeof (err as { message?: unknown }).message === 'string' && serverCodes[response.status]?.includes((err as { code: string }).code)) code = (err as { code: string }).code;
        } catch { ensureActive(); }
        throw new HttpQueryError(statusKinds[response.status] ?? 'http', code ?? statusFallback[response.status] ?? 'HTTP_ERROR', response.status);
      }
      if (response.status !== 200) { cancelBody(response); throw new HttpQueryError('malformed-response', 'INVALID_RESPONSE'); }
      const data = await readJson(response, limit); ensureActive();
      let result: T;
      try { result = validate(data); } catch { ensureActive(); throw new HttpQueryError('malformed-response', 'INVALID_RESPONSE'); }
      ensureActive(); return result;
    } catch (error: unknown) {
      ensureActive();
      if (error instanceof HttpQueryError) throw error;
      throw new HttpQueryError('network', 'NETWORK_ERROR');
    } finally { deadline.cleanup(); }
  } });
}
export type CommandErrorKind = 'invalid-request' | 'unauthenticated' | 'forbidden' | 'not-found' | 'conflict' | 'network' | 'timeout' | 'aborted' | 'malformed-response' | 'server';
export type CommandOutcome = 'not-sent' | 'rejected' | 'uncertain' | 'read';
export interface CommandHttpTransportConfig<E extends Error> {
  readonly label: string; readonly defaultMaxResponseBytes: number; readonly maxMaxResponseBytes: number; readonly maxRequestBytes: number;
  readonly invalidInputCode: string; readonly abortedCode: string; readonly timeoutCode: string; readonly earlyAuthFail?: boolean;
  readonly commandCodes: Readonly<Record<number, readonly string[]>>; readonly receiptCodes?: Readonly<Record<number, readonly string[]>>;
  readonly createError: (kind: CommandErrorKind, code: string, outcome: CommandOutcome, status: number | null, errorBody?: unknown) => E;
  readonly isError: (error: unknown) => error is E;
  readonly statusKind?: (status: number) => CommandErrorKind;
  readonly isRejected?: (status: number, code: string, write: boolean) => boolean;
  readonly allowErrorPayload?: (status: number, error: Record<string, unknown>, write: boolean) => boolean;
}
export interface CommandRequestExtra { readonly rawBody?: Blob; readonly headers?: Readonly<Record<string, string>>; readonly errorCodes?: Readonly<Record<number, readonly string[]>> }
export interface CommandHttpTransport {
  readonly base: string;
  checked<T>(read: () => T, write?: boolean): T;
  request<T>(path: string, callerSignal: AbortSignal, validate: (value: unknown) => T, body?: unknown, extra?: CommandRequestExtra): Promise<T>;
}
export function defaultCommandStatusKind(status: number): CommandErrorKind {
  return status === 401 ? 'unauthenticated' : status === 403 ? 'forbidden' : status === 404 ? 'not-found' : status === 409 ? 'conflict' : [400, 413, 415, 422].includes(status) ? 'invalid-request' : 'server';
}
function matchKnownError(status: number, value: unknown, codes: Readonly<Record<number, readonly string[]>>, write: boolean, allowExtra?: (status: number, error: Record<string, unknown>, write: boolean) => boolean): string | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== 1 || !Object.hasOwn(value, 'error')) return;
  const err = (value as { error: unknown }).error;
  if (!err || typeof err !== 'object' || Array.isArray(err) || !Object.hasOwn(err, 'code') || !Object.hasOwn(err, 'message')) return;
  const row = err as Record<string, unknown>;
  if (Object.keys(row).length !== 2 && !allowExtra?.(status, row, write)) return;
  if (typeof row.code === 'string' && typeof row.message === 'string' && codes[status]?.includes(row.code)) return row.code;
}
export function createCommandHttpTransport<E extends Error>(options: HttpQueryOptions, config: CommandHttpTransportConfig<E>): CommandHttpTransport {
  if (typeof options?.fetch !== 'function') throw new TypeError(`An explicit same-origin ${config.label} HTTP client is required.`);
  const base = resolveSameOriginBase(options.origin, options.basePath, { originMessage: 'An explicit HTTP application origin is required.', clientMessage: `An explicit same-origin ${config.label} HTTP client is required.` });
  const fetch = options.fetch;
  const limit = boundedResourceOption(options.maxResponseBytes, config.defaultMaxResponseBytes, config.maxMaxResponseBytes, `Invalid ${config.label} HTTP resource limit.`);
  const timeoutMs = boundedResourceOption(options.timeoutMs, 30_000, 120_000, `Invalid ${config.label} HTTP resource limit.`);
  const resolveStatusKind = config.statusKind ?? defaultCommandStatusKind;
  const isRejected = config.isRejected ?? ((status: number) => status >= 400 && status < 500);
  const checked = <T>(read: () => T, write = false): T => { try { return read(); } catch { throw config.createError('invalid-request', config.invalidInputCode, write ? 'not-sent' : 'read', null); } };
  async function request<T>(path: string, callerSignal: AbortSignal, validate: (value: unknown) => T, body?: unknown, extra?: CommandRequestExtra): Promise<T> {
    const write = body !== undefined || extra?.rawBody !== undefined;
    let dispatched = false, status: number | null = null;
    const outcome = (): CommandOutcome => write ? (dispatched ? 'uncertain' : 'not-sent') : 'read';
    const fail = (kind: CommandErrorKind, code: string) => config.earlyAuthFail && (status === 401 || status === 403)
      ? config.createError(status === 401 ? 'unauthenticated' : 'forbidden', status === 401 ? 'UNAUTHENTICATED' : 'FORBIDDEN', outcome(), status)
      : config.createError(kind, code, outcome(), status);
    if (callerSignal.aborted) throw fail('aborted', config.abortedCode);
    let payload: string | Blob | undefined;
    if (extra?.rawBody !== undefined) payload = extra.rawBody;
    else if (write) {
      try { payload = JSON.stringify(body); if (typeof payload !== 'string') throw new Error(); } catch { throw fail('invalid-request', config.invalidInputCode); }
      if (new TextEncoder().encode(payload).byteLength > config.maxRequestBytes) throw fail('invalid-request', 'REQUEST_TOO_LARGE');
    }
    const deadline = createDeadlineContext(callerSignal, timeoutMs, timedOut => fail(timedOut ? 'timeout' : 'aborted', timedOut ? config.timeoutCode : config.abortedCode));
    const { signal, checkpoint, interrupted } = deadline;
    let response: Response | null = null;
    const json = (res: Response, maximum: number) => readBoundedResponseJson(res, { signal, limit: maximum, checkpoint, interrupted, invalidError: () => fail('malformed-response', 'INVALID_RESPONSE'), tooLargeError: () => fail('malformed-response', 'RESPONSE_TOO_LARGE') });
    const url = `${base}${path}`;
    try {
      const headers = extra?.headers ?? (write ? { Accept: 'application/json', 'Content-Type': 'application/json' } : { Accept: 'application/json' });
      const init: RequestInit = { method: write ? 'POST' : 'GET', mode: 'same-origin', credentials: 'same-origin', cache: 'no-store', redirect: 'error', headers, signal, ...(payload !== undefined ? { body: payload } : {}) };
      const pending = Promise.resolve().then(() => { checkpoint(); dispatched = true; return fetch(url, init); });
      void pending.then(late => { if (signal.aborted) cancelBody(late); }, () => {});
      response = await waitForResponse(pending, signal, interrupted); status = response.status;
      if (config.earlyAuthFail && (status === 401 || status === 403)) { cancelBody(response); throw fail(status === 401 ? 'unauthenticated' : 'forbidden', status === 401 ? 'UNAUTHENTICATED' : 'FORBIDDEN'); }
      try { checkpoint(); } catch (e) { cancelBody(response); throw e; }
      if (response.redirected || response.type === 'opaqueredirect' || (response.url && response.url !== url)) { cancelBody(response); throw fail('malformed-response', 'UNEXPECTED_REDIRECT'); }
      if (!response.ok) {
        let code: string | undefined, errorBody: unknown;
        const activeCodes = extra?.errorCodes ?? (write || !config.receiptCodes ? config.commandCodes : config.receiptCodes);
        try { errorBody = await json(response, Math.min(limit, 16_384)); code = matchKnownError(response.status, errorBody, activeCodes, write, config.allowErrorPayload); } catch { checkpoint(); }
        checkpoint();
        if (!code) {
          if (response.status === 401 || response.status === 403) throw fail(resolveStatusKind(response.status), response.status === 401 ? 'UNAUTHENTICATED' : 'FORBIDDEN');
          throw fail('malformed-response', 'INVALID_ERROR_RESPONSE');
        }
        throw config.createError(resolveStatusKind(response.status), code, write ? (isRejected(response.status, code, write) ? 'rejected' : 'uncertain') : 'read', response.status, errorBody);
      }
      if (response.status !== 200) { cancelBody(response); throw fail('malformed-response', 'INVALID_RESPONSE'); }
      const data = await json(response, limit); checkpoint();
      let result: T;
      try { result = validate(data); } catch { checkpoint(); throw fail('malformed-response', 'INVALID_RESPONSE'); }
      checkpoint(); return result;
    } catch (error: unknown) {
      try { checkpoint(); } catch (interruption: unknown) { if (response) cancelBody(response); throw interruption; }
      if (config.isError(error)) throw error;
      throw fail('network', 'NETWORK_ERROR');
    } finally { deadline.cleanup(); }
  }
  return { base, checked, request };
}
const DEFAULT_MAX_RESPONSE_CHUNKS = 65_536;
export function boundedResourceOption(value: number | undefined, fallback: number, maximum: number, message: string): number {
  const r = value ?? fallback; if (!Number.isSafeInteger(r) || r < 1 || r > maximum) throw new TypeError(message); return r;
}
export function resolveSameOriginBase(origin: unknown, basePath: unknown, options?: { readonly httpsOnly?: boolean; readonly originMessage?: string; readonly clientMessage?: string }): string {
  const oMsg = options?.originMessage ?? 'An explicit HTTP application origin is required.', cMsg = options?.clientMessage ?? 'A same-origin deployment basePath is required.';
  if (typeof origin !== 'string') throw new TypeError(oMsg);
  let p: URL; try { p = new URL(origin); } catch { throw new TypeError(oMsg); }
  const protoOk = options?.httpsOnly ? p.protocol === 'https:' : p.protocol === 'http:' || p.protocol === 'https:';
  if (!protoOk || p.origin !== origin || p.username || p.password || typeof basePath !== 'string' || (basePath !== '' && !/^\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]*$/.test(basePath))) throw new TypeError(cMsg);
  return `${p.origin}${basePath.replace(/\/$/, '')}`;
}
export function waitForResponse<T>(pending: Promise<T>, signal: AbortSignal, interruption: () => Error): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const cleanup = () => signal.removeEventListener('abort', abort), abort = () => { cleanup(); reject(interruption()); };
    signal.addEventListener('abort', abort, { once: true });
    pending.then(v => { cleanup(); resolve(v); }, e => { cleanup(); reject(e); });
    if (signal.aborted) abort();
  });
}
export const cancelBody = (r: Response): void => { try { void r.body?.cancel().catch(() => {}); } catch {} };
export const isJsonContentType = (r: Response): boolean => r.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() === 'application/json';
export interface DeadlineContext { readonly signal: AbortSignal; readonly isTimedOut: () => boolean; readonly interrupted: () => Error; readonly checkpoint: () => void; readonly cleanup: () => void }
export function createDeadlineContext(callerSignal: AbortSignal, timeoutMs: number, createInterrupted: (timedOut: boolean) => Error): DeadlineContext {
  const controller = new AbortController(), deadline = performance.now() + timeoutMs; let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs), signal = AbortSignal.any([callerSignal, controller.signal]);
  const isTimedOut = () => timedOut && !callerSignal.aborted, interrupted = () => createInterrupted(isTimedOut());
  const checkpoint = () => { if (callerSignal.aborted) throw interrupted(); if (timedOut || performance.now() >= deadline) { timedOut = true; controller.abort(); throw interrupted(); } if (signal.aborted) throw interrupted(); };
  return { signal, isTimedOut, interrupted, checkpoint, cleanup: () => clearTimeout(timer) };
}
export interface BoundedJsonReadOptions { readonly signal: AbortSignal; readonly limit: number; readonly maxChunks?: number; readonly checkpoint: () => void; readonly interrupted: () => Error; readonly invalidError: () => Error; readonly tooLargeError: () => Error }
export async function readBoundedResponseJson(response: Response, options: BoundedJsonReadOptions): Promise<unknown> {
  const { signal, limit, checkpoint, interrupted, invalidError, tooLargeError } = options, maxChunks = options.maxChunks ?? DEFAULT_MAX_RESPONSE_CHUNKS;
  try { checkpoint(); } catch (e) { cancelBody(response); throw e; }
  if (!isJsonContentType(response) || !response.body) { cancelBody(response); throw invalidError(); }
  const declared = response.headers.get('content-length');
  if (declared !== null && (!/^\d+$/.test(declared) || !Number.isSafeInteger(Number(declared)))) { cancelBody(response); throw invalidError(); }
  if (declared !== null && Number(declared) > limit) { cancelBody(response); throw tooLargeError(); }
  const reader = response.body.getReader(), chunks: Uint8Array[] = []; let length = 0, finished = false;
  const abort = () => { try { void reader.cancel().catch(() => {}); } catch {} };
  signal.addEventListener('abort', abort, { once: true });
  try {
    for (;;) {
      checkpoint(); const part = await waitForResponse(reader.read(), signal, interrupted); checkpoint();
      if (part.done) { finished = true; break; }
      length += part.value.byteLength; if (length > limit || chunks.length >= maxChunks) throw tooLargeError();
      chunks.push(part.value);
    }
    checkpoint(); const bytes = new Uint8Array(length);
    for (let i = 0, off = 0; i < chunks.length; i++) { checkpoint(); bytes.set(chunks[i]!, off); off += chunks[i]!.byteLength; }
    checkpoint(); let text: string;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { checkpoint(); throw invalidError(); }
    checkpoint(); try { const data = JSON.parse(text) as unknown; checkpoint(); return data; } catch { checkpoint(); throw invalidError(); }
  } finally { signal.removeEventListener('abort', abort); if (!finished) abort(); try { reader.releaseLock(); } catch {} }
}
export type DocumentHistoryAction = 'SAVE' | 'APPROVE' | 'UNAPPROVE' | 'VOID';
export interface DocumentHistoryEntry {
  readonly id: EntityId<'audit'>; readonly operationId: EntityId<'operation'>; readonly actorAccountId: EntityId<'account'>;
  readonly action: DocumentHistoryAction; readonly occurredAt: string; readonly oldVersion: Version | null; readonly newVersion: Version;
}
const ver = (v: unknown): Version => { if (!Number.isSafeInteger(v) || (v as number) < 1) throw new TypeError('Invalid audit version.'); return nativeVersion(v as number); };
const uid = (v: unknown): EntityId<'audit'> => { if (typeof v !== 'string') throw new TypeError('Invalid audit identity.'); return entityId('audit', v); };

export function createDocumentHistoryHttpReader<TIdKey extends 'salesId' | 'transferId', TPageSize extends number, TQuery extends Record<TIdKey, string> & { readonly page: number; readonly pageSize: TPageSize }>(
  options: HttpQueryOptions,
  config: { readonly endpoint: '/sales/history/query' | '/transfers/history/query'; readonly idKey: TIdKey; readonly label: string; readonly parseQuery: (input: unknown) => TQuery },
): { readHistory(read: QueryRead<TQuery>): Promise<Record<TIdKey, string> & { readonly page: number; readonly pageSize: TPageSize; readonly exactTotal: string; readonly items: readonly DocumentHistoryEntry[] }> } {
  const http = createHttpJsonQuery(options);
  return Object.freeze({
    readHistory(read: QueryRead<TQuery>) {
      const query = config.parseQuery({ ...read.parameters }), targetId = query[config.idKey];
      return http.post(config.endpoint, query, read.signal, value => {
        const row = exactRecord(value, [config.idKey, 'page', 'pageSize', 'exactTotal', 'items'], `Invalid ${config.label} history.`);
        if (row[config.idKey] !== targetId || row.page !== query.page || row.pageSize !== query.pageSize || typeof row.exactTotal !== 'string' || !/^(?:0|[1-9]\d{0,19})$/.test(row.exactTotal) || !Array.isArray(row.items) || row.items.length !== expectedPageRowCount(row.exactTotal, query.page, query.pageSize)) throw new TypeError('Invalid history page.');
        const items = row.items.map((entry: unknown): DocumentHistoryEntry => {
          const item = exactRecord(entry, ['id', 'operationId', 'actorAccountId', 'action', 'occurredAt', 'oldVersion', 'newVersion'], `Invalid ${config.label} history.`);
          if (!['SAVE', 'APPROVE', 'UNAPPROVE', 'VOID'].includes(item.action as string) || !isIsoTimestamp(item.occurredAt)) throw new TypeError('Invalid audit action/time.');
          return Object.freeze({ id: uid(item.id), operationId: entityId('operation', uid(item.operationId)), actorAccountId: entityId('account', uid(item.actorAccountId)), action: item.action as DocumentHistoryAction, occurredAt: item.occurredAt, oldVersion: item.oldVersion === null ? null : ver(item.oldVersion), newVersion: ver(item.newVersion) });
        });
        if (new Set(items.map(i => i.id)).size !== items.length) throw new TypeError('Duplicate audit identity.');
        return Object.freeze({ [config.idKey]: targetId, page: query.page, pageSize: query.pageSize, exactTotal: row.exactTotal, items: Object.freeze(items) }) as Record<TIdKey, string> & { readonly page: number; readonly pageSize: TPageSize; readonly exactTotal: string; readonly items: readonly DocumentHistoryEntry[] };
      });
    },
  });
}
const sel = (v: Selection): Selection => ({ id: v.id, label: v.label });
const filterBody = (f: InventoryFilter) => ({ products: f.products.map(sel), categories: f.categories.map(sel), warehouses: f.warehouses.map(sel), suppliers: f.suppliers.map(sel), fits: f.fits.map(sel), seasons: f.seasons.map(sel) });
export function createInventoryHttpReader(options: HttpQueryOptions): InventoryReader {
  const http = createHttpJsonQuery(options), matrixHttp = createHttpJsonQuery({ ...options, maxResponseBytes: options.maxResponseBytes ?? 32 * 1024 * 1024 });
  return Object.freeze({
    readInventory: read => matrixHttp.post('/inventory/query', { filter: filterBody(read.parameters.filter), page: read.parameters.page, pageSize: read.parameters.pageSize }, read.signal, v => inventoryResponse(v, read.parameters)),
    readPage: read => matrixHttp.post('/inventory/query', { filter: filterBody(read.parameters.filter), page: read.parameters.page, pageSize: read.parameters.pageSize }, read.signal, v => inventoryViewResponse(v, read.parameters), 'page'),
    readTotal: read => http.post('/inventory/query', { filter: filterBody(read.parameters.filter) }, read.signal, inventoryTotalResponse, 'total'),
    readCandidates: read => http.post('/inventory/candidates/query', { kind: read.parameters.kind, search: read.parameters.search, page: read.parameters.page, pageSize: read.parameters.pageSize, selectedIds: [...read.parameters.selectedIds], categoryIds: [...read.parameters.categoryIds] }, read.signal, v => candidatesResponse(v, read.parameters)),
  } satisfies InventoryReader);
}
export function createProductHttpReader(options: HttpQueryOptions): ProductReadOnlyReader {
  const http = createHttpJsonQuery(options);
  return Object.freeze({
    readProductBasics: r => http.post('/products/basics/query', { productId: r.parameters.productId }, r.signal, v => productBasicsResponse(v, r.parameters)),
    readProductSpecifications: r => http.post('/products/specifications/query', { productId: r.parameters.productId }, r.signal, v => productSpecificationsResponse(v, r.parameters)),
    readProductImages: r => http.post('/products/images/query', { productId: r.parameters.productId }, r.signal, v => productImagesResponse(v, r.parameters)),
    readProductImage: r => http.post('/products/image/query', { productId: r.parameters.productId, imageId: r.parameters.imageId }, r.signal, v => productImageResponse(v, r.parameters)),
  } satisfies ProductReadOnlyReader);
}
export interface KeyedEditorWriteState<TCmd, TRes, TErr> { readonly phase: 'idle' | 'submitting' | 'uncertain' | 'recovering' | 'rejected' | 'committed'; readonly command: TCmd | null; readonly result: TRes | null; readonly error: TErr | null }
export interface KeyedEditorSnapshot<TDraft, TCmd, TRes, TErr> { readonly draft: Readonly<TDraft> | null; readonly errors: Readonly<Record<string, string>>; readonly dirty: boolean; readonly closePrompt: boolean; readonly disposed: boolean; readonly write: KeyedEditorWriteState<TCmd, TRes, TErr> }
export interface KeyedEditorOptions<TKind, TCmd, TRes> { readonly client: { execute(k: TKind, c: TCmd, s: AbortSignal): Promise<TRes>; receipt(k: TKind, c: TCmd, s: AbortSignal): Promise<{ readonly result: TRes }> }; readonly newRequestKey: () => string; readonly writesEnabled: () => boolean; readonly onAccessFailure: (kind: 'unauthenticated' | 'forbidden') => void; readonly onCommitted?: (kind: TKind, result: TRes) => void; readonly hasOtherUnresolvedWrite?: () => boolean }
export interface KeyedEditorScope { readonly active: boolean; readonly signal: AbortSignal; dispose(): void }
export abstract class KeyedEditorController<TKind extends string, TRecord extends { readonly kind: TKind; readonly id: string; readonly version: number }, TDraft extends object, TCmd, TRes, TErr extends MaintenanceClientError> {
  readonly kind: TKind; readonly scope: KeyedEditorScope;
  #record: TRecord | null; #baseline: Readonly<TDraft> | null; #snapshot: KeyedEditorSnapshot<TDraft, TCmd, TRes, TErr>;
  readonly #options: KeyedEditorOptions<TKind, TCmd, TRes> | undefined; readonly #listeners = new Set<() => void>(); readonly #abort = () => this.dispose();
  protected abstract makeDraft(record: TRecord | null): TDraft;
  protected abstract validateDraft(draft: Readonly<TDraft>, record: TRecord | null): Readonly<Record<string, string>>;
  protected abstract buildCommand(draft: Readonly<TDraft>, record: TRecord | null, requestKey: string): TCmd;
  protected abstract validateResult(value: unknown, command: TCmd): TRes;
  protected abstract validateReceipt(value: unknown, command: TCmd): { readonly result: TRes };
  protected abstract isErr(e: unknown): e is TErr;
  protected abstract makeErr(kind: MaintenanceErrorKind, code: string, outcome: MaintenanceErrorOutcome): TErr;
  protected abstract readonly invalidCode: string;
  constructor(scope: KeyedEditorScope, kind: TKind, record: TRecord | null, mismatchMsg: string, options?: KeyedEditorOptions<TKind, TCmd, TRes>) {
    if (record && record.kind !== kind) throw new TypeError(mismatchMsg);
    this.scope = scope; this.kind = kind; this.#record = deepFreeze(record); this.#options = options;
    this.#baseline = deepFreeze(this.makeDraft(record));
    this.#snapshot = Object.freeze({ draft: this.#baseline, errors: Object.freeze({}), dirty: false, closePrompt: false, disposed: false, write: Object.freeze({ phase: 'idle', command: null, result: null, error: null }) });
    scope.signal.addEventListener('abort', this.#abort, { once: true }); if (!scope.active) this.dispose();
  }
  getSnapshot = (): KeyedEditorSnapshot<TDraft, TCmd, TRes, TErr> => this.#snapshot;
  get record(): TRecord | null { return this.#record; }
  subscribe = (l: () => void): (() => void) => { if (this.#snapshot.disposed) return () => {}; this.#listeners.add(l); return () => { this.#listeners.delete(l); }; };
  get writesEnabled(): boolean { return this.scope.active && !this.#snapshot.disposed && this.#options?.writesEnabled() === true; }
  get hasUnresolvedWrite(): boolean { return ['submitting', 'uncertain', 'recovering'].includes(this.#snapshot.write.phase); }
  get locked(): boolean { return this.hasUnresolvedWrite || this.#snapshot.write.phase === 'committed'; }
  update(patch: Partial<TDraft>): void {
    if (!this.scope.active || this.#snapshot.disposed || !this.#snapshot.draft || this.locked) return;
    const draft = deepFreeze({ ...this.#snapshot.draft, ...patch });
    this.#publish({ ...this.#snapshot, draft, errors: Object.freeze({}), dirty: JSON.stringify(draft) !== JSON.stringify(this.#baseline), closePrompt: false });
  }
  validate(): Readonly<Record<string, string>> {
    if (!this.#snapshot.draft || this.#snapshot.disposed) return Object.freeze({});
    const errors = Object.freeze({ ...this.validateDraft(this.#snapshot.draft, this.record) });
    this.#publish({ ...this.#snapshot, errors }); return errors;
  }
  async submit(): Promise<void> {
    const options = this.#options, draft = this.#snapshot.draft;
    if (!options || !draft || !this.writesEnabled || this.locked || Object.keys(this.validate()).length || (this.record && !this.#snapshot.dirty)) return;
    let command: TCmd;
    try { command = deepFreeze(this.buildCommand(draft, this.record, options.newRequestKey())); }
    catch { this.#publish({ ...this.#snapshot, write: { phase: 'rejected', command: null, result: null, error: this.makeErr('invalid-request', this.invalidCode, 'not-sent') } }); return; }
    this.#publish({ ...this.#snapshot, closePrompt: false, write: { phase: 'submitting', command, result: null, error: null } });
    try { const res = await options.client.execute(this.kind, command, this.scope.signal); if (this.scope.active && !this.#snapshot.disposed) this.#commit(command, this.validateResult(res, command)); }
    catch (e: unknown) { if (!this.scope.active || this.#snapshot.disposed) return; const safe = this.isErr(e) ? e : this.makeErr('malformed-response', 'INVALID_RESPONSE', 'uncertain'); this.#publish({ ...this.#snapshot, write: { phase: ['not-sent', 'rejected'].includes(safe.outcome) ? 'rejected' : 'uncertain', command, result: null, error: safe } }); this.#accessFailure(safe); }
  }
  async recover(): Promise<void> {
    const options = this.#options, command = this.#snapshot.write.command;
    if (!options || !command || !this.scope.active || this.#snapshot.disposed || this.#snapshot.write.phase !== 'uncertain') return;
    this.#publish({ ...this.#snapshot, write: { phase: 'recovering', command, result: null, error: null } });
    try { const res = await options.client.receipt(this.kind, command, this.scope.signal); if (this.scope.active && !this.#snapshot.disposed) this.#commit(command, this.validateReceipt(res, command).result); }
    catch (e: unknown) { if (!this.scope.active || this.#snapshot.disposed) return; const safe = this.isErr(e) ? e : this.makeErr('malformed-response', 'INVALID_RESPONSE', 'read'); this.#publish({ ...this.#snapshot, write: { phase: 'uncertain', command, result: null, error: safe } }); this.#accessFailure(safe); }
  }
  requestClose(): boolean { if (this.#snapshot.disposed) return true; if (this.hasUnresolvedWrite) return false; if (!this.#snapshot.dirty) { this.dispose(); return true; } this.#publish({ ...this.#snapshot, closePrompt: true }); return false; }
  keepEditing(): void { if (!this.#snapshot.disposed) this.#publish({ ...this.#snapshot, closePrompt: false }); }
  discard(): boolean { if (this.hasUnresolvedWrite) return false; this.dispose(); return true; }
  canLeave(): boolean { return !this.hasUnresolvedWrite && !this.#snapshot.dirty; }
  dispose(): void { if (this.#snapshot.disposed) return; this.scope.signal.removeEventListener('abort', this.#abort); this.#baseline = null; this.#record = null; this.#publish({ draft: null, errors: Object.freeze({}), dirty: false, closePrompt: false, disposed: true, write: { phase: 'idle', command: null, result: null, error: null } }); this.#listeners.clear(); }
  #commit(command: TCmd, result: TRes): void { this.#publish({ ...this.#snapshot, dirty: false, closePrompt: false, write: { phase: 'committed', command, result, error: null } }); try { this.#options?.onCommitted?.(this.kind, result); } catch {} }
  #accessFailure(error: TErr): void { if ((error.kind !== 'unauthenticated' && error.kind !== 'forbidden') || (error.kind === 'forbidden' && (this.hasUnresolvedWrite || this.#options?.hasOtherUnresolvedWrite?.()))) return; this.scope.dispose(); try { this.#options?.onAccessFailure(error.kind); } catch {} }
  #publish(s: KeyedEditorSnapshot<TDraft, TCmd, TRes, TErr>): void { this.#snapshot = Object.freeze({ ...s, write: Object.freeze(s.write) }); for (const l of [...this.#listeners]) try { l(); } catch {} }
}
