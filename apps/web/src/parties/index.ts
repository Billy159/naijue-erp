import type { HttpQueryOptions } from '../transport/index.ts';
import { MaintenanceClientError, exactRecord, isIsoTimestamp, isLowercaseUuid, isRequestKey, isSafeVersion, type MaintenanceErrorKind, type MaintenanceErrorOutcome } from '../transport/index.ts';
import { createCommandHttpTransport } from '../transport/index.ts';
import { LatestQuery } from '../loading/index.ts';
import type { ReadScope } from '../loading/index.ts';
export type { HttpQueryOptions } from '../transport/index.ts';

export type PartyKind = 'CUSTOMER' | 'SUPPLIER';
export type PartyAction = 'CREATE' | 'EDIT' | 'DISABLE' | 'RESTORE';
export type PartyPageSize = 20 | 50 | 100;
export interface PartyRecord { readonly id: string; readonly code: string; readonly name: string; readonly enabled: boolean; readonly version: number; readonly createdAt: string | null; readonly updatedAt: string | null }
export interface PartyCandidate { readonly id: string; readonly code: string; readonly name: string }
export interface PartySearch { readonly search: string; readonly enabled: 'ALL' | 'ENABLED' | 'DISABLED'; readonly page: number; readonly pageSize: PartyPageSize }
export interface PartyCandidateSearch { readonly search: string; readonly page: number; readonly pageSize: PartyPageSize }
export interface PartyPage<T> { readonly items: readonly T[]; readonly total: number; readonly page: number; readonly pageSize: PartyPageSize }
export type PartyCommand = { readonly action: 'CREATE'; readonly requestKey: string; readonly name: string }
  | { readonly action: 'EDIT'; readonly requestKey: string; readonly id: string; readonly expectedVersion: number; readonly name: string; readonly enabled: boolean }
  | { readonly action: 'DISABLE' | 'RESTORE'; readonly requestKey: string; readonly id: string; readonly expectedVersion: number };
export interface PartyResult { readonly operationId: string; readonly kind: PartyKind; readonly partyId: string; readonly version: number; readonly code: string; readonly enabled: boolean }
export interface PartyReceipt { readonly requestKey: string; readonly action: PartyAction; readonly status: 'COMMITTED'; readonly completedAt: string; readonly result: PartyResult }
export interface PartyClient {
  list(kind: PartyKind, parameters: PartySearch, signal: AbortSignal): Promise<PartyPage<PartyRecord>>;
  detail(kind: PartyKind, id: string, signal: AbortSignal): Promise<PartyRecord>;
  candidates(kind: PartyKind, parameters: PartyCandidateSearch, signal: AbortSignal): Promise<PartyPage<PartyCandidate>>;
  execute(kind: PartyKind, command: PartyCommand, signal: AbortSignal): Promise<PartyResult>;
  receipt(kind: PartyKind, requestKey: string, signal: AbortSignal): Promise<PartyReceipt>;
}
export type PartyHttpOptions = HttpQueryOptions;
export type PartyErrorKind = MaintenanceErrorKind;
export type PartyErrorOutcome = MaintenanceErrorOutcome;
export class PartyClientError extends MaintenanceClientError {
  constructor(kind: PartyErrorKind, code: string, outcome: PartyErrorOutcome, status: number | null = null) { super(kind, code, outcome, status, 'PartyClientError'); }
}
export const partyLabels: Readonly<Record<PartyKind, string>> = Object.freeze({ CUSTOMER: '客户', SUPPLIER: '供应商' });
function reject(): never { throw new TypeError('Invalid independent party contract.'); }
const obj = (v: unknown, keys: readonly string[]) => exactRecord(v, keys, 'Invalid independent party contract.', true);
export const validId = isLowercaseUuid;
export const validKey = isRequestKey;
export const validName = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0 && v.length <= 2048 && !v.includes('\0');
const code = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && !v.includes('\0');
const optTs = (v: unknown): v is string | null => v === null || isIsoTimestamp(v);
export function validateKind(kind: unknown): asserts kind is PartyKind { if (kind !== 'CUSTOMER' && kind !== 'SUPPLIER') reject(); }
export function validateCommand(command: PartyCommand): PartyCommand {
  const a = command?.action;
  const row = obj(command, a === 'CREATE' ? ['action', 'requestKey', 'name'] : a === 'EDIT' ? ['action', 'requestKey', 'id', 'expectedVersion', 'name', 'enabled'] : ['action', 'requestKey', 'id', 'expectedVersion']);
  if (!['CREATE', 'EDIT', 'DISABLE', 'RESTORE'].includes(a) || !validKey(row.requestKey) || (a !== 'CREATE' && (!validId(row.id) || !isSafeVersion(row.expectedVersion))) || ((a === 'CREATE' || a === 'EDIT') && !validName(row.name)) || (a === 'EDIT' && typeof row.enabled !== 'boolean')) reject();
  return Object.freeze({ ...command });
}
const searchBase = (r: Record<string, unknown>) => { if (typeof r.search !== 'string' || r.search.length > 200 || r.search.includes('\0') || !Number.isSafeInteger(r.page) || (r.page as number) < 1 || ![20, 50, 100].includes(r.pageSize as number) || !Number.isSafeInteger(((r.page as number) - 1) * (r.pageSize as number))) reject(); };
export function validateSearch(q: PartySearch): PartySearch { const r = obj(q, ['search', 'enabled', 'page', 'pageSize']); searchBase(r); if (!['ALL', 'ENABLED', 'DISABLED'].includes(r.enabled as string)) reject(); return Object.freeze({ ...q }); }
export function validateCandidateSearch(q: PartyCandidateSearch): PartyCandidateSearch { searchBase(obj(q, ['search', 'page', 'pageSize'])); return Object.freeze({ ...q }); }
function record(v: unknown): PartyRecord {
  const r = obj(v, ['id', 'code', 'name', 'enabled', 'version', 'createdAt', 'updatedAt']);
  if (!validId(r.id) || !code(r.code) || !validName(r.name) || typeof r.enabled !== 'boolean' || !isSafeVersion(r.version) || !optTs(r.createdAt) || !optTs(r.updatedAt)) reject();
  return Object.freeze({ id: r.id, code: r.code, name: r.name, enabled: r.enabled, version: r.version, createdAt: r.createdAt, updatedAt: r.updatedAt });
}
export const validateDetail = (v: unknown, id: string): PartyRecord => { const res = record(v); if (res.id !== id) reject(); return res; };
function page<T>(v: unknown, q: PartyCandidateSearch, decode: (x: unknown) => T & { readonly id: string }): PartyPage<T> {
  const r = obj(v, ['items', 'total', 'page', 'pageSize']);
  if (!Number.isSafeInteger(r.total) || (r.total as number) < 0 || r.page !== q.page || r.pageSize !== q.pageSize || !Array.isArray(r.items) || r.items.length !== Math.max(0, Math.min(q.pageSize, (r.total as number) - (q.page - 1) * q.pageSize))) reject();
  const items = r.items.map(decode); if (new Set(items.map(i => i.id)).size !== items.length) reject();
  return Object.freeze({ items: Object.freeze(items), total: r.total as number, page: q.page, pageSize: q.pageSize });
}
export function validateList(v: unknown, q: PartySearch): PartyPage<PartyRecord> { validateSearch(q); const res = page(v, q, record); if (res.items.some(i => q.enabled !== 'ALL' && i.enabled !== (q.enabled === 'ENABLED'))) reject(); return res; }
export function validateCandidates(v: unknown, q: PartyCandidateSearch): PartyPage<PartyCandidate> {
  validateCandidateSearch(q);
  return page(v, q, x => { const r = obj(x, ['id', 'code', 'name']); if (!validId(r.id) || !code(r.code) || !validName(r.name)) reject(); return Object.freeze({ id: r.id, code: r.code, name: r.name }); });
}
function result(v: unknown, kind: PartyKind): PartyResult {
  const r = obj(v, ['operationId', 'kind', 'partyId', 'version', 'code', 'enabled']);
  if (!validId(r.operationId) || r.kind !== kind || !validId(r.partyId) || !isSafeVersion(r.version) || !code(r.code) || typeof r.enabled !== 'boolean') reject();
  return Object.freeze({ operationId: r.operationId, kind, partyId: r.partyId, version: r.version, code: r.code, enabled: r.enabled });
}
export function validateResult(v: unknown, kind: PartyKind, cmd: PartyCommand): PartyResult {
  validateKind(kind); validateCommand(cmd); const r = result(v, kind);
  if (cmd.action === 'CREATE') { if (r.version !== 1 || !r.enabled || !(kind === 'CUSTOMER' ? /^KH\d{6,}$/ : /^GYS\d{6,}$/).test(r.code) || /^\D+0+$/.test(r.code)) reject(); }
  else if (r.partyId !== cmd.id || r.version !== cmd.expectedVersion + 1 || (cmd.action === 'DISABLE' && r.enabled) || (cmd.action === 'RESTORE' && !r.enabled) || (cmd.action === 'EDIT' && r.enabled !== cmd.enabled)) reject();
  return r;
}
export function validateReceipt(v: unknown, kind: PartyKind, key: string, cmd?: PartyCommand): PartyReceipt {
  validateKind(kind); if (!validKey(key)) reject();
  const r = obj(v, ['requestKey', 'action', 'status', 'completedAt', 'result']);
  if (r.requestKey !== key || !['CREATE', 'EDIT', 'DISABLE', 'RESTORE'].includes(r.action as string) || r.status !== 'COMMITTED' || !isIsoTimestamp(r.completedAt) || (cmd && (cmd.requestKey !== key || r.action !== cmd.action))) reject();
  return Object.freeze({ requestKey: key, action: r.action as PartyReceipt['action'], status: 'COMMITTED', completedAt: r.completedAt, result: cmd ? validateResult(r.result, kind, cmd) : result(r.result, kind) });
}
const codes: Readonly<Record<number, readonly string[]>> = {
  400: ['INVALID_PARTY_INPUT', 'INVALID_ID', 'INVALID_VERSION', 'INVALID_HTTP_INPUT', 'INVALID_JSON'], 401: ['UNAUTHENTICATED'], 403: ['FORBIDDEN'],
  404: ['PARTY_NOT_FOUND', 'RECEIPT_NOT_FOUND'], 409: ['VERSION_CONFLICT', 'IDEMPOTENCY_CONFLICT', 'PARTY_CODE_CONFLICT', 'PARTY_CODE_EXHAUSTED', 'CUSTOMER_DEFAULT_IN_USE', 'INVALID_PARTY_STATE', 'NO_PARTY_CHANGE', 'VERSION_STORAGE_OVERFLOW'],
  413: ['BODY_TOO_LARGE'], 415: ['UNSUPPORTED_MEDIA_TYPE'], 422: ['PARTY_READ_TOO_LARGE'], 500: ['INTERNAL_ERROR'],
};
const family = (kind: PartyKind): '/customers' | '/suppliers' => { validateKind(kind); return kind === 'CUSTOMER' ? '/customers' : '/suppliers'; };

export function createPartyHttpClient(options: HttpQueryOptions): PartyClient {
  const { checked, request } = createCommandHttpTransport(options, {
    label: 'party', defaultMaxResponseBytes: 8 * 1024 * 1024, maxMaxResponseBytes: 32 * 1024 * 1024, maxRequestBytes: 8192,
    invalidInputCode: 'INVALID_PARTY_INPUT', abortedCode: 'PARTY_ABORTED', timeoutCode: 'PARTY_TIMEOUT', commandCodes: codes,
    createError: (kind, code, outcome, status) => new PartyClientError(kind, code, outcome, status),
    isError: (e): e is PartyClientError => e instanceof PartyClientError,
  });
  return Object.freeze({
    async list(kind, params, signal) { const { path, q } = checked(() => ({ path: family(kind), q: validateSearch(params) })); return request(`${path}?${new URLSearchParams({ search: q.search, enabled: q.enabled, page: String(q.page), pageSize: String(q.pageSize) })}`, signal, v => validateList(v, q)); },
    async detail(kind, id, signal) { return request(checked(() => { if (!validId(id)) throw new Error(); return `${family(kind)}/${encodeURIComponent(id)}`; }), signal, v => validateDetail(v, id)); },
    async candidates(kind, params, signal) { const { path, q } = checked(() => ({ path: family(kind), q: validateCandidateSearch(params) })); return request(`${path}/candidates?${new URLSearchParams({ search: q.search, page: String(q.page), pageSize: String(q.pageSize) })}`, signal, v => validateCandidates(v, q)); },
    async execute(kind, cmd, signal) { const { path, input } = checked(() => ({ path: family(kind), input: validateCommand(cmd) }), true); return request(`${path}/commands`, signal, v => validateResult(v, kind, input), input); },
    async receipt(kind, key, signal) { return request(checked(() => { if (!validKey(key)) throw new Error(); return `${family(kind)}/receipts/${encodeURIComponent(key)}`; }), signal, v => validateReceipt(v, kind, key)); },
  } satisfies PartyClient);
}
export interface PartyEditor { readonly action: PartyAction; readonly id: string | null; readonly phase: 'loading' | 'ready' | 'error'; readonly record: PartyRecord | null; readonly draftName: string; readonly draftEnabled: boolean; readonly readError: PartyClientError | null; readonly closePrompt: boolean; readonly current: PartyRecord | null }
export interface PartyWriteState { readonly phase: 'idle' | 'submitting' | 'uncertain' | 'checking' | 'replaying' | 'rejected' | 'committed'; readonly command: PartyCommand | null; readonly result: PartyResult | null; readonly error: PartyClientError | null; readonly receipt: 'unchecked' | 'absent' | 'failed' | 'found' }
export interface PartyFilterDraft { readonly search: string; readonly enabled: PartySearch['enabled'] }
export interface PartySnapshot { readonly filterDraft: PartyFilterDraft; readonly editor: PartyEditor | null; readonly write: PartyWriteState; readonly listStale: boolean; readonly disposed: boolean; readonly notice: string | null }
export interface PartyWorkspaceOptions { readonly scope: ReadScope; readonly client: PartyClient; readonly newRequestKey: () => string; readonly onAccessFailure: (error: PartyClientError) => void }

let controllerInstance = 0;
const defaultFilterDraft = (): PartyFilterDraft => Object.freeze({ search: '', enabled: 'ENABLED' });
const initialListQuery = (): PartySearch => ({ ...defaultFilterDraft(), page: 1, pageSize: 20 });
const idleWrite = (): PartyWriteState => Object.freeze({ phase: 'idle', command: null, result: null, error: null, receipt: 'unchecked' });
const unresolved = (w: PartyWriteState) => ['submitting', 'uncertain', 'checking', 'replaying'].includes(w.phase);
const safeReadError = (e: unknown): PartyClientError => e instanceof PartyClientError ? e : new PartyClientError('server', 'READ_FAILED', 'read');

export class PartyMaintenanceController {
  readonly instanceId = String(++controllerInstance);
  readonly list: LatestQuery<PartySearch, PartyPage<PartyRecord>>;
  readonly scope: ReadScope; readonly client: PartyClient; readonly kind: PartyKind;
  readonly tableScroll = { top: 0, left: 0 };
  #executedQuery: PartySearch = initialListQuery();
  readonly #options: PartyWorkspaceOptions; readonly #hasOtherUnresolvedWrite: () => boolean; readonly #listeners = new Set<() => void>();
  #state: PartySnapshot = Object.freeze({ filterDraft: defaultFilterDraft(), editor: null, write: idleWrite(), listStale: false, disposed: false, notice: null });
  #read: AbortController | null = null; #write: AbortController | null = null; #generation = 0;
  readonly #abort = () => this.dispose();
  constructor(kind: PartyKind, options: PartyWorkspaceOptions, hasOtherUnresolvedWrite: () => boolean = () => false) {
    validateKind(kind);
    if (!options.scope.active || typeof options.client?.list !== 'function' || typeof options.client.detail !== 'function' || typeof options.client.execute !== 'function' || typeof options.client.receipt !== 'function' || typeof options.client.candidates !== 'function' || typeof options.newRequestKey !== 'function' || typeof options.onAccessFailure !== 'function' || typeof hasOtherUnresolvedWrite !== 'function') throw new TypeError('Explicit current party workspace dependencies are required.');
    this.kind = kind; this.#options = Object.freeze({ ...options }); this.scope = options.scope; this.client = options.client; this.#hasOtherUnresolvedWrite = hasOtherUnresolvedWrite;
    this.list = new LatestQuery({ scope: options.scope, execute: async read => { try { return validateList(await options.client.list(kind, read.parameters, read.signal), read.parameters); } catch (e) { if (!read.signal.aborted) this.#access(e); throw safeReadError(e); } } });
    options.scope.signal.addEventListener('abort', this.#abort, { once: true });
  }
  readonly getSnapshot = (): PartySnapshot => this.#state;
  readonly subscribe = (l: () => void): (() => void) => { if (this.#state.disposed) return () => {}; this.#listeners.add(l); return () => { this.#listeners.delete(l); }; };
  get executedQuery(): PartySearch { return this.#executedQuery; }
  get hasUnresolvedWrite(): boolean { return unresolved(this.#state.write); }
  get hasDirtyDraft(): boolean { const e = this.#state.editor; return this.#state.write.phase !== 'committed' && !!e && (e.action === 'CREATE' ? e.draftName.length > 0 : e.action === 'EDIT' && e.record !== null && (e.draftName !== e.record.name || e.draftEnabled !== e.record.enabled)); }
  canLeave(): boolean { return !this.hasUnresolvedWrite && !this.hasDirtyDraft; }
  setFilterDraft(draft: PartyFilterDraft): void { if (!this.scope.active || this.#state.disposed || this.#state.editor || typeof draft?.search !== 'string' || draft.search.length > 200 || draft.search.includes('\0') || !['ALL', 'ENABLED', 'DISABLED'].includes(draft.enabled)) return; this.#publish({ ...this.#state, filterDraft: Object.freeze({ search: draft.search, enabled: draft.enabled }) }); }
  async queryList(parameters: PartySearch): Promise<void> {
    const executed = validateSearch(parameters); if (!this.scope.active || this.#state.disposed) return;
    this.#executedQuery = executed;
    const result = await this.list.run(executed); if (result.status !== 'success' || !this.scope.active) return;
    const pages = Math.max(1, Math.ceil(result.data.total / executed.pageSize));
    if (executed.page > pages) {
      this.#publish({ ...this.#state, notice: '页码已超出当前结果，正在读取最后一页。' });
      this.#executedQuery = { ...executed, page: pages };
      if ((await this.list.run(this.#executedQuery)).status !== 'success') return;
    }
    this.#publish({ ...this.#state, listStale: false });
  }
  refreshList(): void { const q = this.list.getSnapshot().success?.parameters; if (q) void this.queryList(q); }
  openCreate(): boolean { if (!this.#replaceEditor()) return false; this.#publish({ ...this.#state, editor: Object.freeze({ action: 'CREATE', id: null, phase: 'ready', record: null, draftName: '', draftEnabled: true, readError: null, closePrompt: false, current: null }), write: idleWrite(), notice: null }); return true; }
  async openExisting(id: string, action: Exclude<PartyAction, 'CREATE'>): Promise<boolean> { if (!validId(id) || !['EDIT', 'DISABLE', 'RESTORE'].includes(action) || !this.#replaceEditor()) return false; this.#publish({ ...this.#state, editor: Object.freeze({ action, id, phase: 'loading', record: null, draftName: '', draftEnabled: true, readError: null, closePrompt: false, current: null }), write: idleWrite(), notice: null }); return this.#loadDetail(false); }
  editName(name: string): void { const e = this.#state.editor; if (!e || e.phase !== 'ready' || !['CREATE', 'EDIT'].includes(e.action) || this.hasUnresolvedWrite || this.#state.write.phase === 'committed' || this.#state.disposed) return; this.#publish({ ...this.#state, editor: Object.freeze({ ...e, draftName: name, closePrompt: false }) }); }
  editEnabled(enabled: boolean): void { const e = this.#state.editor; if (!e || e.action !== 'EDIT' || e.phase !== 'ready' || typeof enabled !== 'boolean' || this.hasUnresolvedWrite || this.#state.write.phase === 'committed' || this.#state.disposed) return; this.#publish({ ...this.#state, editor: Object.freeze({ ...e, draftEnabled: enabled, closePrompt: false }) }); }
  requestClose(): boolean {
    if (this.hasUnresolvedWrite) { this.#publish({ ...this.#state, notice: '操作结果尚未确认，请先查询回执或重放原请求。关闭请求不代表服务端取消。' }); return false; }
    if (this.hasDirtyDraft && this.#state.write.phase !== 'committed') { this.#publish({ ...this.#state, editor: this.#state.editor ? Object.freeze({ ...this.#state.editor, closePrompt: true }) : null }); return false; }
    return this.discardEditor();
  }
  keepEditing(): void { if (this.#state.editor) this.#publish({ ...this.#state, editor: Object.freeze({ ...this.#state.editor, closePrompt: false }) }); }
  discardEditor(): boolean { if (this.hasUnresolvedWrite || this.#state.disposed) return false; this.#generation++; this.#read?.abort(); this.#read = null; this.#publish({ ...this.#state, editor: null, write: idleWrite(), notice: null }); return true; }
  retryDetail(): Promise<boolean> { return this.#loadDetail(this.#state.editor?.record !== null); }
  readCurrent(): Promise<boolean> { return this.hasUnresolvedWrite || this.#state.editor?.id === null ? Promise.resolve(false) : this.#loadDetail(true); }
  prepareCurrentVersion(): boolean { const e = this.#state.editor; if (!e?.current || this.hasUnresolvedWrite) return false; this.#publish({ ...this.#state, editor: Object.freeze({ ...e, record: e.current, current: null, phase: 'ready', readError: null }), write: idleWrite(), notice: '已保留您的名称与使用状态草稿；下次提交将使用刚读取的版本，服务端仍会检查冲突。' }); return true; }
  async submit(): Promise<boolean> {
    const e = this.#state.editor;
    if (!this.scope.active || this.#state.disposed || !e || e.phase !== 'ready' || this.hasUnresolvedWrite || this.#state.write.phase === 'committed' || e.current) return false;
    if ((e.action === 'CREATE' || e.action === 'EDIT') && !validName(e.draftName)) { this.#publish({ ...this.#state, notice: '名称必填，最多 2048 个字符，不能包含空字符。' }); return false; }
    if (e.action !== 'CREATE' && (!e.record || e.record.version >= 2147483647)) return false;
    if ((e.action === 'EDIT' && e.record?.name === e.draftName && e.record.enabled === e.draftEnabled) || (e.action === 'DISABLE' && !e.record?.enabled) || (e.action === 'RESTORE' && e.record?.enabled)) return false;
    let command: PartyCommand;
    try {
      const requestKey = this.#options.newRequestKey(); if (!validKey(requestKey) || requestKey === this.#state.write.command?.requestKey) throw new Error();
      command = validateCommand(e.action === 'CREATE' ? { action: 'CREATE', requestKey, name: e.draftName } : e.action === 'EDIT' ? { action: 'EDIT', requestKey, id: e.record!.id, expectedVersion: e.record!.version, name: e.draftName, enabled: e.draftEnabled } : { action: e.action, requestKey, id: e.record!.id, expectedVersion: e.record!.version });
    } catch { this.#publish({ ...this.#state, notice: '无法准备新的操作身份，未发送请求。' }); return false; }
    return this.#send(command, false);
  }
  async checkReceipt(): Promise<boolean> {
    const orig = this.#state.write; if (!this.scope.active || orig.phase !== 'uncertain' || !orig.command) return false;
    const gen = ++this.#generation, req = new AbortController(); this.#write = req;
    this.#publish({ ...this.#state, write: Object.freeze({ ...orig, phase: 'checking', error: null }) });
    try {
      const receipt = validateReceipt(await this.client.receipt(this.kind, orig.command.requestKey, AbortSignal.any([this.scope.signal, req.signal])), this.kind, orig.command.requestKey, orig.command);
      if (!this.#current(gen, req, 'write')) return false;
      this.#acceptResult(receipt.result, orig.command, 'found'); return true;
    } catch (e) {
      if (!this.#current(gen, req, 'write')) return false;
      const safe = safeReadError(e); this.#access(safe); if (!this.scope.active) return false;
      const absent = safe.code === 'RECEIPT_NOT_FOUND' && safe.kind === 'not-found';
      this.#publish({ ...this.#state, write: Object.freeze({ ...orig, phase: 'uncertain', error: safe, receipt: absent ? 'absent' : 'failed' }), notice: absent ? '暂未查到原操作回执，不代表未提交。请保留原请求并核实，或明确重放原请求。' : '回执暂不可读取，原操作仍未确认。' }); return false;
    } finally { if (this.#write === req) this.#write = null; }
  }
  replayOriginal(): Promise<boolean> { const w = this.#state.write; return w.phase === 'uncertain' && w.command ? this.#send(w.command, true) : Promise.resolve(false); }
  suspend(): void {
    this.list.cancel(); this.#generation++; this.#read?.abort(); this.#read = null; this.#write?.abort(); this.#write = null;
    if (this.#state.editor?.phase === 'loading') this.#publish({ ...this.#state, editor: Object.freeze({ ...this.#state.editor, phase: 'error', readError: new PartyClientError('aborted', 'DETAIL_DETACHED', 'read') }) });
    if (['submitting', 'checking', 'replaying'].includes(this.#state.write.phase)) this.#publish({ ...this.#state, write: Object.freeze({ ...this.#state.write, phase: 'uncertain', error: new PartyClientError('aborted', 'WRITE_DETACHED', 'uncertain') }), notice: '请求已停止等待，服务端可能已提交。请核实原操作，勿另建重复操作。' });
  }
  leaveRoute(): boolean { return !this.#state.disposed && !this.hasDirtyDraft && !this.hasUnresolvedWrite && (this.#state.editor ? this.discardEditor() : true); }
  dispose(): void {
    if (this.#state.disposed) return;
    this.#generation++; this.#read?.abort(); this.#write?.abort(); this.#read = null; this.#write = null; this.list.dispose();
    this.scope.signal.removeEventListener('abort', this.#abort);
    this.#executedQuery = initialListQuery(); this.tableScroll.top = 0; this.tableScroll.left = 0;
    this.#publish({ filterDraft: defaultFilterDraft(), editor: null, write: idleWrite(), listStale: false, disposed: true, notice: '身份或权限已改变，旧身份资料和草稿已清除。' }); this.#listeners.clear();
  }
  #replaceEditor(): boolean { if (!this.scope.active || this.#state.disposed || this.hasUnresolvedWrite) return false; if (this.hasDirtyDraft && this.#state.write.phase !== 'committed') { this.requestClose(); return false; } this.#generation++; this.#read?.abort(); this.#read = null; return true; }
  async #loadDetail(preserveDraft: boolean): Promise<boolean> {
    const e = this.#state.editor; if (!e?.id || !this.scope.active || this.hasUnresolvedWrite) return false;
    const gen = ++this.#generation; this.#read?.abort(); const req = new AbortController(); this.#read = req;
    this.#publish({ ...this.#state, editor: Object.freeze({ ...e, phase: 'loading', readError: null }) });
    try {
      const record = validateDetail(await this.client.detail(this.kind, e.id, AbortSignal.any([req.signal, this.scope.signal])), e.id);
      if (!this.#current(gen, req, 'read')) return false;
      if ((e.record && record.version < e.record.version) || (this.#state.write.result?.partyId === record.id && record.version < this.#state.write.result.version)) throw new PartyClientError('malformed-response', 'REGRESSING_VERSION', 'read');
      this.#publish({ ...this.#state, editor: Object.freeze({ ...e, phase: 'ready', record: preserveDraft ? e.record : record, draftName: preserveDraft ? e.draftName : record.name, draftEnabled: preserveDraft ? e.draftEnabled : record.enabled, current: preserveDraft ? record : null, readError: null }) }); return true;
    } catch (err) {
      if (!this.#current(gen, req, 'read')) return false;
      const safe = safeReadError(err); this.#access(safe); if (!this.scope.active) return false;
      this.#publish({ ...this.#state, editor: Object.freeze({ ...e, phase: 'error', readError: safe }) }); return false;
    } finally { if (this.#read === req) this.#read = null; }
  }
  async #send(command: PartyCommand, replay: boolean): Promise<boolean> {
    if (!this.scope.active || this.#state.disposed || ['submitting', 'checking', 'replaying'].includes(this.#state.write.phase)) return false;
    const gen = ++this.#generation, req = new AbortController(); this.#write = req;
    this.#publish({ ...this.#state, write: Object.freeze({ phase: replay ? 'replaying' : 'submitting', command, result: null, error: null, receipt: this.#state.write.receipt }), notice: null });
    try {
      const result = validateResult(await this.client.execute(this.kind, command, AbortSignal.any([this.scope.signal, req.signal])), this.kind, command);
      if (!this.#current(gen, req, 'write')) return false;
      this.#acceptResult(result, command, this.#state.write.receipt); return true;
    } catch (e) {
      if (!this.#current(gen, req, 'write')) return false;
      const safe = e instanceof PartyClientError ? e : new PartyClientError('malformed-response', 'UNCONFIRMED_RESPONSE', 'uncertain');
      const uncertain = replay || !['rejected', 'not-sent'].includes(safe.outcome);
      this.#access(safe, uncertain); if (!this.scope.active) return false;
      this.#publish({ ...this.#state, write: Object.freeze({ ...this.#state.write, phase: uncertain ? 'uncertain' : 'rejected', error: safe }), notice: uncertain ? '提交结果不确定。输入和原操作身份已保留；请先核实，不要重复新建。' : rejectionMessage(safe.code) }); return false;
    } finally { if (this.#write === req) this.#write = null; }
  }
  #acceptResult(result: PartyResult, command: PartyCommand, receipt: PartyWriteState['receipt']): void {
    if (this.#state.editor?.record && result.code !== this.#state.editor.record.code) throw new PartyClientError('malformed-response', 'UNCONFIRMED_RESPONSE', 'uncertain');
    this.list.cancel();
    this.#publish({ ...this.#state, write: Object.freeze({ phase: 'committed', command, result, error: null, receipt }), listStale: this.list.getSnapshot().success !== null, notice: '原操作已确认。当前资料可能已有后续变更，请重新读取后再操作。' });
  }
  #current(gen: number, req: AbortController, ch: 'read' | 'write'): boolean { return this.scope.active && !this.#state.disposed && gen === this.#generation && !req.signal.aborted && (ch === 'read' ? this.#read : this.#write) === req; }
  #access(error: unknown, hasUnresolved = this.hasUnresolvedWrite): void {
    if (!this.scope.active || !(error instanceof PartyClientError) || !['unauthenticated', 'forbidden'].includes(error.kind)) return;
    if (error.kind === 'forbidden' && (hasUnresolved || this.#hasOtherUnresolvedWrite())) return;
    this.scope.dispose(); try { this.#options.onAccessFailure(error); } catch {}
  }
  #publish(state: PartySnapshot): void { this.#state = Object.freeze(state); for (const l of [...this.#listeners]) try { l(); } catch {} }
}
export const rejectionMessage = (code: string): string => ({ VERSION_CONFLICT: '资料已被他人修改。您的输入已保留，请读取最新状态并明确重新准备，不能强制覆盖。', CUSTOMER_DEFAULT_IN_USE: '该客户仍是已启用营业厅的默认客户，不能停用。', INVALID_PARTY_STATE: '当前状态已改变，请读取最新状态。', NO_PARTY_CHANGE: '名称和使用状态均未改变，无需提交。', PARTY_CODE_CONFLICT: '自动编号发生冲突，请由管理员核实原编码；不会修改旧编码。', PARTY_CODE_EXHAUSTED: '自动编号已达技术上限，不能创建。', VERSION_STORAGE_OVERFLOW: '资料版本已达技术上限，不能变更。', IDEMPOTENCY_CONFLICT: '操作身份已被其他内容使用，本次请求被拒绝，请核实后重新准备。' } as Readonly<Record<string, string>>)[code] ?? '请求已被拒绝，输入已保留。请检查后再提交。';
export function createPartyWorkspace(options: PartyWorkspaceOptions) {
  const controllers = new Map<PartyKind, PartyMaintenanceController>();
  return Object.freeze({
    scope: options.scope,
    get(kind: PartyKind): PartyMaintenanceController {
      validateKind(kind); if (!options.scope.active) throw new TypeError('An active party workspace scope is required.');
      let c = controllers.get(kind);
      if (!c) { c = new PartyMaintenanceController(kind, options, () => controllers.get(kind === 'CUSTOMER' ? 'SUPPLIER' : 'CUSTOMER')?.hasUnresolvedWrite ?? false); controllers.set(kind, c); }
      return c;
    },
    canLeave: () => [...controllers.values()].every(c => c.canLeave()),
    hasUnresolvedWrite: () => [...controllers.values()].some(c => c.hasUnresolvedWrite),
    dispose: () => { options.scope.dispose(); for (const c of controllers.values()) c.dispose(); controllers.clear(); },
  });
}
export type PartyWorkspace = ReturnType<typeof createPartyWorkspace>;
