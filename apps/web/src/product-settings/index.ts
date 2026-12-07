import type { QueryRead } from '../loading/index.ts';
import type { ReadScope } from '../loading/index.ts';
import { parseCatalogueSettingsByIdQuery, type CatalogueSettingsByIdQuery, type CatalogueSettingsByIdResult, type CatalogueSettingsEntry, type CatalogueSettingsListQuery, type CatalogueSettingsPage, type CatalogueSettingsTree, type CatalogueSettingsTreeQuery } from '../../../../packages/application/src/settings-read-services.ts';
import { createHttpJsonQuery, type HttpQueryOptions } from '../transport/index.ts';
import type { DictionaryBarcodeSchemeDetail, DictionaryBarcodeScheme, DictionaryListQuery, DictionaryPage, DictionarySchemeQuery, DictionarySeason, DictionarySizeGroup } from '../../../../packages/application/src/settings-read-services.ts';
import { catalogueMaintenanceKind, checkedCategoryOrderResult, parseCatalogueMaintenanceCommand, type CatalogueMaintenanceAction, type CatalogueMaintenanceCommand, type CatalogueMaintenanceKind, type CategoryOrderResult } from '../../../../packages/application/src/catalogue-maintenance-service.ts';
import { createCommandHttpTransport } from '../transport/index.ts';
import { validateMaintenanceCommandReceipt, validateMaintenanceMutationResult, type MaintenanceErrorKind } from '../transport/index.ts';
import { useEffect, useState } from 'react';
import { snapshotQueryParameters } from '../loading/index.ts';
export type { CatalogueSettingsCategory, CatalogueSettingsEntry, CatalogueSettingsListQuery, CatalogueSettingsPage, CatalogueSettingsStatus, CatalogueSettingsTree, CatalogueSettingsTreeQuery } from '../../../../packages/application/src/settings-read-services.ts';
export type {DictionaryBarcodeSchemeDetail} from '../../../../packages/application/src/settings-read-services.ts';
export type { DictionaryBarcodeScheme, DictionaryKind, DictionaryListQuery, DictionaryPage, DictionaryPageSize, DictionarySchemeQuery, DictionarySeason, DictionarySizeGroup } from '../../../../packages/application/src/settings-read-services.ts';
export type { CatalogueEntryWriteValues, CatalogueMaintenanceAction, CatalogueMaintenanceCommand, CatalogueMaintenanceKind, CategoryOrderResult, CategoryWriteValues } from '../../../../packages/application/src/catalogue-maintenance-service.ts';

export interface CatalogueSettingsExactReader {
  readById(read: QueryRead<CatalogueSettingsByIdQuery>): Promise<CatalogueSettingsByIdResult>;
}
export interface CatalogueSettingsBrowserReader {
  readCategories(read: QueryRead<CatalogueSettingsTreeQuery>): Promise<CatalogueSettingsTree>;
  readColors(read: QueryRead<CatalogueSettingsListQuery>): Promise<CatalogueSettingsPage<CatalogueSettingsEntry>>;
  readFits(read: QueryRead<CatalogueSettingsListQuery>): Promise<CatalogueSettingsPage<CatalogueSettingsEntry>>;
}
export interface CatalogueSettingsPageProps {
  readonly scope: ReadScope;
  readonly reader: CatalogueSettingsBrowserReader;
  readonly onAccessFailure: (kind: 'unauthenticated' | 'forbidden') => void;
  readonly maintenance?: CatalogueMaintenanceCapability;
  readonly onCanLeaveChange?: (guard: (() => boolean) | null) => void;
}
interface CatalogueMaintenanceCapabilityBase {
  readonly client: CatalogueMaintenanceClient;
  readonly allowedActions: readonly CatalogueMaintenanceAction[];
  readonly newRequestKey: () => string;
  readonly onRecoveryRequired: (command: CatalogueMaintenanceCommand) => void;
}
export type CatalogueMaintenanceCapability = CatalogueMaintenanceCapabilityBase & (
  { readonly kind: 'CATEGORY'; readonly categoryOrderReady?: true }
  | { readonly kind: 'COLOR' | 'FIT'; readonly categoryOrderReady?: never }
);
export type CatalogueSettingTab = 'colors' | 'groups' | 'fits' | 'seasons';
export interface CatalogueEntryPageProps extends CatalogueSettingsPageProps {
  readonly onSettingTab?: (tab: CatalogueSettingTab) => void;
  readonly focusSettingTab?: boolean;
  readonly allowedSettingTabs?: readonly CatalogueSettingTab[];
}
export function createCatalogueSettingsHttpReader(options: HttpQueryOptions): CatalogueSettingsBrowserReader & CatalogueSettingsExactReader {
  const http = createHttpJsonQuery(options);
  return {
    readById: read => http.post('/catalogue-settings-read/by-id', parseCatalogueSettingsByIdQuery(read.parameters), read.signal, v => v as CatalogueSettingsByIdResult),
    readCategories: read => http.post('/catalogue-settings-read/categories/query', read.parameters, read.signal, v => v as CatalogueSettingsTree),
    readColors: read => http.post('/catalogue-settings-read/colors/query', read.parameters, read.signal, v => v as CatalogueSettingsPage<CatalogueSettingsEntry>),
    readFits: read => http.post('/catalogue-settings-read/fits/query', read.parameters, read.signal, v => v as CatalogueSettingsPage<CatalogueSettingsEntry>),
  };
}
export interface DictionaryBrowserReader {
  readSizeGroups(read: QueryRead<DictionaryListQuery>): Promise<DictionaryPage<DictionarySizeGroup>>;
  readSeasons(read: QueryRead<DictionaryListQuery>): Promise<DictionaryPage<DictionarySeason>>;
  readBarcodeSchemes(read: QueryRead<DictionaryListQuery>): Promise<DictionaryPage<DictionaryBarcodeScheme>>;
  readBarcodeScheme(read: QueryRead<DictionarySchemeQuery>): Promise<DictionaryBarcodeSchemeDetail | null>;
}
export type ProductSettingTab = 'colors' | 'groups' | 'fits' | 'seasons';
export interface DictionaryPageProps {
  readonly scope: ReadScope; readonly reader: DictionaryBrowserReader;
  readonly onAccessFailure: (kind: 'unauthenticated' | 'forbidden') => void;
}
export interface ReadOnlySettingPageProps extends DictionaryPageProps {
  readonly onSettingTab?: (tab: ProductSettingTab) => void;
  readonly focusSettingTab?: boolean;
  readonly allowedSettingTabs?: readonly ProductSettingTab[];
}
export function createDictionaryHttpReader(options: HttpQueryOptions, features: { schemeSegments?: boolean } = {}): DictionaryBrowserReader {
  const http = createHttpJsonQuery(options);
  const detailHttp = features.schemeSegments ? createHttpJsonQuery({
    ...options,
    fetch: (input, init) => { const headers = new Headers(init.headers); headers.set('x-naijue-scheme-detail', 'scheme-segments-v1'); return options.fetch(input, { ...init, headers }); },
  }) : http;
  return {
    readSizeGroups: read => http.post('/dictionary-read/size-groups/query', read.parameters, read.signal, v => v as DictionaryPage<DictionarySizeGroup>),
    readSeasons: read => http.post('/dictionary-read/seasons/query', read.parameters, read.signal, v => v as DictionaryPage<DictionarySeason>),
    readBarcodeSchemes: read => http.post('/dictionary-read/barcode-schemes/query', read.parameters, read.signal, v => v as DictionaryPage<DictionaryBarcodeScheme>),
    readBarcodeScheme: read => detailHttp.post('/dictionary-read/barcode-scheme/query', read.parameters, read.signal, v => v as DictionaryBarcodeSchemeDetail | null),
  };
}
export type CatalogueMaintenanceResult = { readonly operationId: string; readonly kind: CatalogueMaintenanceKind; readonly targetId: string; readonly version: number } | CategoryOrderResult;
export interface CatalogueMaintenanceReceipt { readonly requestKey: string; readonly action: CatalogueMaintenanceAction; readonly status: 'COMMITTED'; readonly completedAt: string; readonly result: CatalogueMaintenanceResult }
export interface CatalogueMaintenanceClient { readonly kind: CatalogueMaintenanceKind; execute(command: CatalogueMaintenanceCommand, signal: AbortSignal): Promise<CatalogueMaintenanceResult>; receipt(command: CatalogueMaintenanceCommand, signal: AbortSignal): Promise<CatalogueMaintenanceReceipt> }
export type CatalogueErrorKind = MaintenanceErrorKind;
const CODE_MSG: Readonly<Record<string, string>> = { CATALOGUE_ORDER_NOT_READY: '分类排序暂未就绪，请稍后重试。', CATEGORY_ORDER_CONFLICT: '同级分类集合、顺序或版本已变化，请读取最新目录后重排。', CATEGORY_UNDO_CONFLICT: '该次排序后的分类已变化，无法撤销，请读取最新目录。', VERSION_CONFLICT: '资料已被其他操作修改，请读取最新版本。', CATALOGUE_IN_USE: '仍有商品、规格、图片或下级分类引用，无法删除。', CATALOGUE_NAME_CONFLICT: '名称或编码已存在。', CATEGORY_CYCLE: '分类不能移到自身或下级分类。', CATEGORY_DEPTH: '新增或调整父级时只能选择一级分类。', NO_CATALOGUE_CHANGE: '资料没有变化。', CATALOGUE_DELETED: '资料已删除，请刷新目录。', INVALID_CATALOGUE_COMMAND: '请检查名称、编码和必填资料。' };
const KIND_MSG: Readonly<Record<CatalogueErrorKind, string>> = { 'invalid-request': '请求未通过校验。', unauthenticated: '登录已失效。', forbidden: '无权执行当前操作。', 'not-found': '未找到资料或回执。', conflict: '资料版本或状态已变化。', network: '连接中断。', timeout: '请求超时。', aborted: '已停止等待请求。', 'malformed-response': '服务器返回无效。', server: '服务器暂未完成请求。' };
export class CatalogueMaintenanceError extends Error {
  readonly kind: CatalogueErrorKind; readonly code: string; readonly outcome: 'not-sent' | 'rejected' | 'uncertain' | 'read'; readonly status: number | null;
  constructor(kind: CatalogueErrorKind, code: string, outcome: 'not-sent' | 'rejected' | 'uncertain' | 'read', status: number | null = null) {
    super(CODE_MSG[code] ?? KIND_MSG[kind]); this.name = kind === 'aborted' ? 'AbortError' : 'CatalogueMaintenanceError'; this.kind = kind; this.code = code; this.outcome = outcome; this.status = status;
  }
}
export function validateCatalogueResult(value: unknown, command: CatalogueMaintenanceCommand, kind: CatalogueMaintenanceKind): CatalogueMaintenanceResult {
  if (command.action === 'REORDER' || command.action === 'UNDO_REORDER') {
    if (kind !== 'CATEGORY') throw new TypeError('Invalid catalogue order kind');
    const res = checkedCategoryOrderResult(value), order = res.order;
    if (order.members.length !== command.expectedSiblings.length || (command.action === 'REORDER' ? order.parentId !== command.parentId || order.undoOfOperationId !== null : order.undoOfOperationId !== command.originalOperationId)) throw new TypeError('Invalid catalogue order');
    const exp = new Map(command.expectedSiblings.map(i => [i.id, i.expectedVersion])), pos = command.action === 'REORDER' ? new Map(command.orderedIds.map((id, idx) => [id, idx])) : null;
    if (order.members.some(m => { const prev = exp.get(m.id); return prev === undefined || (m.version !== prev && m.version !== prev + 1) || (pos && m.displayOrder !== pos.get(m.id)); }) || res.version !== exp.get(res.targetId)! + 1) throw new TypeError('Invalid catalogue order members');
    if (command.action === 'REORDER' && res.targetId !== order.members.filter(m => m.version === exp.get(m.id)! + 1).map(m => m.id).sort()[0]) throw new TypeError('Invalid catalogue order anchor');
    return res;
  }
  return validateMaintenanceMutationResult(value, kind, command, { message: 'Invalid catalogue result' });
}
export const validateCatalogueReceipt = (value: unknown, command: CatalogueMaintenanceCommand, kind: CatalogueMaintenanceKind): CatalogueMaintenanceReceipt => validateMaintenanceCommandReceipt(value, command, raw => validateCatalogueResult(raw, command, kind), { message: 'Invalid catalogue receipt' });

const commandCodes: Readonly<Record<number, readonly string[]>> = {
  400: ['INVALID_CATALOGUE_COMMAND', 'INVALID_PARTY_INPUT', 'INVALID_ID', 'INVALID_HTTP_INPUT', 'INVALID_REQUEST', 'INVALID_JSON'], 401: ['UNAUTHENTICATED'], 403: ['FORBIDDEN'], 404: ['CATALOGUE_NOT_FOUND'],
  409: ['VERSION_CONFLICT', 'IDEMPOTENCY_CONFLICT', 'CATALOGUE_DELETED', 'VERSION_STORAGE_OVERFLOW', 'INVALID_CATALOGUE_STATE', 'NO_CATALOGUE_CHANGE', 'CATEGORY_CYCLE', 'CATEGORY_DEPTH', 'CATALOGUE_NAME_CONFLICT', 'CATALOGUE_IN_USE', 'CATEGORY_ORDER_CONFLICT', 'CATEGORY_UNDO_CONFLICT'],
  413: ['BODY_TOO_LARGE'], 415: ['UNSUPPORTED_MEDIA_TYPE'], 500: ['INTERNAL_ERROR'], 503: ['CATALOGUE_ORDER_NOT_READY'],
};
const receiptCodes: Readonly<Record<number, readonly string[]>> = { 400: ['INVALID_HTTP_INPUT', 'INVALID_PARTY_INPUT'], 401: ['UNAUTHENTICATED'], 403: ['FORBIDDEN'], 404: ['RECEIPT_NOT_FOUND'], 500: ['INTERNAL_ERROR'], 503: ['CATALOGUE_ORDER_NOT_READY'] };

export function createCatalogueMaintenanceHttpClient(options: HttpQueryOptions, kind: CatalogueMaintenanceKind): CatalogueMaintenanceClient {
  catalogueMaintenanceKind(kind);
  const prefix = ({ CATEGORY: '/catalogue/categories', COLOR: '/catalogue/colors', FIT: '/catalogue/fits' } as const)[kind];
  const { checked, request } = createCommandHttpTransport(options, {
    label: 'catalogue command', defaultMaxResponseBytes: 512 * 1024, maxMaxResponseBytes: 2 * 1024 * 1024, maxRequestBytes: kind === 'CATEGORY' ? 1024 * 1024 : 8192,
    invalidInputCode: 'INVALID_CATALOGUE_COMMAND_INPUT', abortedCode: 'CATALOGUE_COMMAND_ABORTED', timeoutCode: 'CATALOGUE_COMMAND_TIMEOUT', earlyAuthFail: true,
    commandCodes, receiptCodes, isRejected: (s, c) => (s >= 400 && s < 500) || c === 'CATALOGUE_ORDER_NOT_READY',
    createError: (k, c, o, s) => new CatalogueMaintenanceError(k, c, o, s), isError: (e): e is CatalogueMaintenanceError => e instanceof CatalogueMaintenanceError,
  });
  return Object.freeze({
    kind,
    async execute(cmd, signal) { const input = checked(() => parseCatalogueMaintenanceCommand(kind, cmd), true); return request(`${prefix}/commands`, signal, v => validateCatalogueResult(v, input, kind), input); },
    async receipt(cmd, signal) { const input = checked(() => parseCatalogueMaintenanceCommand(kind, cmd)); return request(`${prefix}/receipts/${encodeURIComponent(input.requestKey)}`, signal, v => validateCatalogueReceipt(v, input, kind)); },
  } satisfies CatalogueMaintenanceClient);
}
type WithoutKey<T> = T extends unknown ? Omit<T, 'requestKey'> : never;
export type CatalogueEditorDraft = WithoutKey<CatalogueMaintenanceCommand>;
export interface CatalogueEditorOptions { readonly kind: CatalogueMaintenanceKind; readonly scope: ReadScope; readonly client: CatalogueMaintenanceClient; readonly newRequestKey: () => string; readonly onRecoveryRequired: (command: CatalogueMaintenanceCommand) => void; readonly onAccessFailure: (error: CatalogueMaintenanceError) => void }
export interface CatalogueWriteState { readonly phase: 'idle' | 'submitting' | 'checking' | 'uncertain' | 'rejected' | 'committed' | 'disposed'; readonly command: CatalogueMaintenanceCommand | null; readonly result: CatalogueMaintenanceResult | null; readonly receipt: CatalogueMaintenanceReceipt | null; readonly recovery: 'unqueried' | 'absent' | 'failed' | 'found'; readonly error: CatalogueMaintenanceError | null }
const initial = (): CatalogueWriteState => Object.freeze({ phase: 'idle', command: null, result: null, receipt: null, recovery: 'unqueried', error: null });
export class CatalogueEditorController {
  readonly #options: CatalogueEditorOptions; readonly #listeners = new Set<() => void>();
  #state = initial(); #sequence = 0; readonly #abort = () => this.dispose();
  constructor(options: CatalogueEditorOptions) {
    if (options.client.kind !== options.kind) throw new TypeError('Catalogue client kind must match its editor.');
    if (typeof options.newRequestKey !== 'function' || typeof options.onRecoveryRequired !== 'function' || typeof options.onAccessFailure !== 'function') throw new TypeError('Explicit product editor session owners are required.');
    this.#options = options; options.scope.signal.addEventListener('abort', this.#abort, { once: true }); if (!options.scope.active) this.dispose();
  }
  getSnapshot = () => this.#state;
  subscribe = (l: () => void) => { this.#listeners.add(l); return () => { this.#listeners.delete(l); }; };
  #publish(s: CatalogueWriteState) { this.#state = Object.freeze(s); for (const l of [...this.#listeners]) try { l(); } catch {} }
  #active(seq: number) { return this.#options.scope.active && this.#state.phase !== 'disposed' && seq === this.#sequence; }
  async submit(draft: CatalogueEditorDraft): Promise<void> {
    if (!this.#options.scope.active || !['idle', 'rejected'].includes(this.#state.phase)) throw new Error('当前目录资料操作尚未完成，请先查回原请求结果。');
    await this.#execute(snapshotQueryParameters(parseCatalogueMaintenanceCommand(this.#options.kind, { ...draft, requestKey: this.#options.newRequestKey() })));
  }
  async retryOriginal(): Promise<void> {
    if (this.#state.phase !== 'uncertain' || !this.#state.command || !this.#options.scope.active) throw new Error('当前没有可按原请求恢复的目录资料操作。');
    await this.#execute(this.#state.command, this.#state.command.action === 'REORDER' || this.#state.command.action === 'UNDO_REORDER');
  }
  async #execute(command: CatalogueMaintenanceCommand, retainUnknownOrder = false): Promise<void> {
    const seq = ++this.#sequence; this.#publish({ ...initial(), phase: 'submitting', command });
    try { const res = await this.#options.client.execute(command, this.#options.scope.signal); if (!this.#active(seq)) return; this.#checkResult(res, command); this.#publish({ ...this.#state, phase: 'committed', result: res, error: null }); }
    catch (e) { if (this.#active(seq)) this.#fail(e, false, retainUnknownOrder); }
  }
  async recover(): Promise<void> {
    if (this.#state.phase !== 'uncertain' || !this.#state.command || !this.#options.scope.active) throw new Error('当前没有待查回的目录资料操作。');
    const cmd = this.#state.command, seq = ++this.#sequence; this.#publish({ ...this.#state, phase: 'checking', error: null });
    try {
      const r = await this.#options.client.receipt(cmd, this.#options.scope.signal); if (!this.#active(seq)) return;
      if (r.requestKey !== cmd.requestKey || r.action !== cmd.action || r.status !== 'COMMITTED') throw new CatalogueMaintenanceError('malformed-response', 'INVALID_CATALOGUE_RECEIPT', 'read');
      this.#checkResult(r.result, cmd); this.#publish({ ...this.#state, phase: 'committed', result: r.result, receipt: r, recovery: 'found', error: null });
    } catch (e) { if (this.#active(seq)) this.#fail(e, true); }
  }
  #checkResult(res: CatalogueMaintenanceResult, cmd: CatalogueMaintenanceCommand) { try { validateCatalogueResult(res, cmd, this.#options.kind); } catch { throw new CatalogueMaintenanceError('malformed-response', 'INVALID_CATALOGUE_RESULT', 'uncertain'); } }
  #fail(raw: unknown, read: boolean, retainUnknownOrder = false) {
    const err = raw instanceof CatalogueMaintenanceError ? raw : new CatalogueMaintenanceError('network', 'CATALOGUE_OUTCOME_UNKNOWN', read ? 'read' : 'uncertain');
    this.#publish({ ...this.#state, phase: read || retainUnknownOrder || err.outcome === 'uncertain' ? 'uncertain' : 'rejected', error: err, recovery: read ? (err.kind === 'not-found' && err.code === 'RECEIPT_NOT_FOUND' ? 'absent' : 'failed') : this.#state.recovery });
    if (err.kind === 'unauthenticated' || err.kind === 'forbidden') { this.dispose(); this.#options.onAccessFailure(err); }
  }
  resetAfterReload(targetId: string, version: number) { if (this.#state.phase !== 'committed' || !this.#state.result || targetId !== this.#state.result.targetId || !Number.isSafeInteger(version) || version > 2147483647 || version < this.#state.result.version) throw new Error('请先读取已保存的目录资料版本。'); this.#publish(initial()); }
  resetAfterOrderReload() { if (this.#state.phase !== 'committed' || !this.#state.result || !this.#state.command || !['REORDER', 'UNDO_REORDER'].includes(this.#state.command.action)) throw new Error('请先确认排序提交并读取完整分类目录。'); this.#publish(initial()); }
  dispose() {
    if (this.#state.phase === 'disposed') return;
    const pending = ['submitting', 'checking', 'uncertain'].includes(this.#state.phase) ? this.#state.command : null;
    ++this.#sequence; this.#options.scope.signal.removeEventListener('abort', this.#abort);
    this.#publish({ ...initial(), phase: 'disposed' }); this.#listeners.clear();
    if (pending) this.#options.onRecoveryRequired(pending);
  }
}
