import { DEFAULT_CUSTOMER_PRICE_TIER, isCustomerPriceTier } from '../../../../packages/application/src/customer-pricing.ts';
import { LatestQuery } from '../loading/latest-query.ts';
import type { ReadScope } from '../loading/read-scope.ts';
import { PartyClientError, type CustomerPriceTier, type PartyAction, type PartyClient, type PartyCommand, type PartyKind, type PartyRecord, type PartyResult, type PartySearch } from './contracts.ts';
import { validCreditLimitInput, validId, validKey, validName, validateCommand, validateDetail, validateKind, validateList, validateReceipt, validateResult, validateSearch } from './response-validation.ts';

export interface PartyEditor {
  readonly action: PartyAction; readonly id: string | null; readonly phase: 'loading' | 'ready' | 'error';
  readonly record: PartyRecord | null; readonly draftName: string; readonly draftEnabled: boolean;
  readonly draftPriceTier: CustomerPriceTier; readonly draftCreditLimit: string;
  readonly readError: PartyClientError | null;
  readonly closePrompt: boolean; readonly current: PartyRecord | null;
}
export interface PartyWriteState {
  readonly phase: 'idle' | 'submitting' | 'uncertain' | 'checking' | 'replaying' | 'rejected' | 'committed';
  readonly command: PartyCommand | null; readonly result: PartyResult | null; readonly error: PartyClientError | null;
  readonly receipt: 'unchecked' | 'absent' | 'failed' | 'found';
}
export interface PartyFilterDraft { readonly search: string; readonly enabled: PartySearch['enabled'] }
export interface PartySnapshot { readonly filterDraft: PartyFilterDraft; readonly editor: PartyEditor | null; readonly write: PartyWriteState; readonly listStale: boolean; readonly disposed: boolean; readonly notice: string | null }
let controllerInstance = 0;
const defaultFilterDraft = (): PartyFilterDraft => Object.freeze({ search: '', enabled: 'ENABLED' });
const initialListQuery = (): PartySearch => ({ ...defaultFilterDraft(), page: 1, pageSize: 20 });
const idleWrite = (): PartyWriteState => Object.freeze({ phase: 'idle', command: null, result: null, error: null, receipt: 'unchecked' });
export interface PartyWorkspaceOptions {
  readonly scope: ReadScope; readonly client: PartyClient;
  readonly newRequestKey: () => string;
  readonly onAccessFailure: (error: PartyClientError) => void;
}
const unresolved = (write: PartyWriteState): boolean => ['submitting', 'uncertain', 'checking', 'replaying'].includes(write.phase);
function safeReadError(error: unknown): PartyClientError { return error instanceof PartyClientError ? error : new PartyClientError('server', 'READ_FAILED', 'read'); }

export class PartyMaintenanceController {
  readonly instanceId = String(++controllerInstance);
  readonly list: LatestQuery<PartySearch, import('./contracts.ts').PartyPage<PartyRecord>>;
  readonly scope: ReadScope;
  readonly client: PartyClient;
  readonly kind: PartyKind;
  readonly tableScroll = { top: 0, left: 0 };
  #executedQuery: PartySearch = initialListQuery();
  readonly #options: PartyWorkspaceOptions;
  readonly #hasOtherUnresolvedWrite: () => boolean;
  readonly #listeners = new Set<() => void>();
  #state: PartySnapshot = Object.freeze({ filterDraft: defaultFilterDraft(), editor: null, write: idleWrite(), listStale: false, disposed: false, notice: null });
  #read: AbortController | null = null;
  #write: AbortController | null = null;
  #generation = 0;
  readonly #abort = () => this.dispose();
  constructor(kind: PartyKind, options: PartyWorkspaceOptions, hasOtherUnresolvedWrite: () => boolean = () => false) {
    validateKind(kind);
    if (!options.scope.active || typeof options.client?.list !== 'function' || typeof options.client.detail !== 'function' || typeof options.client.execute !== 'function'
      || typeof options.client.receipt !== 'function' || typeof options.client.candidates !== 'function' || typeof options.newRequestKey !== 'function' || typeof options.onAccessFailure !== 'function' || typeof hasOtherUnresolvedWrite !== 'function') throw new TypeError('Explicit current party workspace dependencies are required.');
    this.kind = kind; this.#options = Object.freeze({ ...options }); this.scope = options.scope; this.client = options.client;
    this.#hasOtherUnresolvedWrite = hasOtherUnresolvedWrite;
    this.list = new LatestQuery({ scope: options.scope, execute: async read => {
      try { return validateList(await options.client.list(kind, read.parameters, read.signal), read.parameters); }
      catch (error) { if (!read.signal.aborted) this.#access(error); throw safeReadError(error); }
    } });
    options.scope.signal.addEventListener('abort', this.#abort, { once: true });
  }
  readonly getSnapshot = (): PartySnapshot => this.#state;
  readonly subscribe = (listener: () => void): (() => void) => { if (this.#state.disposed) return () => {}; this.#listeners.add(listener); return () => { this.#listeners.delete(listener); }; };
  get executedQuery(): PartySearch { return this.#executedQuery; }
  get hasUnresolvedWrite(): boolean { return unresolved(this.#state.write); }
  get hasDirtyDraft(): boolean {
    const editor = this.#state.editor;
    if (this.#state.write.phase === 'committed') return false;
    if (!editor) return false;
    if (editor.action === 'CREATE') {
      return editor.draftName.length > 0 || (this.kind === 'CUSTOMER' && (editor.draftPriceTier !== DEFAULT_CUSTOMER_PRICE_TIER || editor.draftCreditLimit.trim().length > 0));
    }
    if (editor.action === 'EDIT' && editor.record !== null) {
      const recTier = editor.record.priceTier ?? DEFAULT_CUSTOMER_PRICE_TIER;
      const recCredit = editor.record.creditLimit ?? '';
      return editor.draftName !== editor.record.name || editor.draftEnabled !== editor.record.enabled
        || (this.kind === 'CUSTOMER' && (editor.draftPriceTier !== recTier || editor.draftCreditLimit.trim() !== recCredit));
    }
    return false;
  }
  canLeave(): boolean { return !this.hasUnresolvedWrite && !this.hasDirtyDraft; }
  setFilterDraft(draft: PartyFilterDraft): void {
    if (!this.scope.active || this.#state.disposed || this.#state.editor || typeof draft?.search !== 'string' || draft.search.length > 200 || draft.search.includes('\0') || !['ALL', 'ENABLED', 'DISABLED'].includes(draft.enabled)) return;
    this.#publish({ ...this.#state, filterDraft: Object.freeze({ search: draft.search, enabled: draft.enabled }) });
  }
  async queryList(parameters: PartySearch): Promise<void> {
    const executed = validateSearch(parameters);
    if (!this.scope.active || this.#state.disposed) return;
    this.#executedQuery = executed;
    const result = await this.list.run(executed);
    if (result.status !== 'success' || !this.scope.active) return;
    const pages = Math.max(1, Math.ceil(result.data.total / executed.pageSize));
    if (executed.page > pages) {
      this.#publish({ ...this.#state, notice: '页码已超出当前结果，正在读取最后一页。' });
      this.#executedQuery = { ...executed, page: pages };
      const adjusted = await this.list.run(this.#executedQuery);
      if (adjusted.status !== 'success') return;
    }
    this.#publish({ ...this.#state, listStale: false });
  }
  refreshList(): void { const query = this.list.getSnapshot().success?.parameters; if (query) void this.queryList(query); }
  openCreate(): boolean {
    if (!this.#replaceEditor()) return false;
    this.#publish({ ...this.#state, editor: Object.freeze({ action: 'CREATE', id: null, phase: 'ready', record: null, draftName: '', draftEnabled: true, draftPriceTier: DEFAULT_CUSTOMER_PRICE_TIER, draftCreditLimit: '', readError: null, closePrompt: false, current: null }), write: idleWrite(), notice: null }); return true;
  }
  async openExisting(id: string, action: Exclude<PartyAction, 'CREATE'>): Promise<boolean> {
    if (!validId(id) || !['EDIT', 'DISABLE', 'RESTORE'].includes(action) || !this.#replaceEditor()) return false;
    this.#publish({ ...this.#state, editor: Object.freeze({ action, id, phase: 'loading', record: null, draftName: '', draftEnabled: true, draftPriceTier: DEFAULT_CUSTOMER_PRICE_TIER, draftCreditLimit: '', readError: null, closePrompt: false, current: null }), write: idleWrite(), notice: null });
    return this.#loadDetail(false);
  }
  editName(name: string): void {
    const editor = this.#state.editor;
    if (!editor || editor.phase !== 'ready' || !['CREATE', 'EDIT'].includes(editor.action) || this.hasUnresolvedWrite || this.#state.write.phase === 'committed' || this.#state.disposed) return;
    this.#publish({ ...this.#state, editor: Object.freeze({ ...editor, draftName: name, closePrompt: false }) });
  }
  editEnabled(enabled: boolean): void {
    const editor = this.#state.editor;
    if (!editor || editor.action !== 'EDIT' || editor.phase !== 'ready' || typeof enabled !== 'boolean' || this.hasUnresolvedWrite || this.#state.write.phase === 'committed' || this.#state.disposed) return;
    this.#publish({ ...this.#state, editor: Object.freeze({ ...editor, draftEnabled: enabled, closePrompt: false }) });
  }
  editPriceTier(priceTier: CustomerPriceTier): void {
    const editor = this.#state.editor;
    if (this.kind !== 'CUSTOMER' || !editor || editor.phase !== 'ready' || !['CREATE', 'EDIT'].includes(editor.action) || !isCustomerPriceTier(priceTier) || this.hasUnresolvedWrite || this.#state.write.phase === 'committed' || this.#state.disposed) return;
    this.#publish({ ...this.#state, editor: Object.freeze({ ...editor, draftPriceTier: priceTier, closePrompt: false }) });
  }
  editCreditLimit(creditLimit: string): void {
    const editor = this.#state.editor;
    if (this.kind !== 'CUSTOMER' || !editor || editor.phase !== 'ready' || !['CREATE', 'EDIT'].includes(editor.action) || typeof creditLimit !== 'string' || this.hasUnresolvedWrite || this.#state.write.phase === 'committed' || this.#state.disposed) return;
    this.#publish({ ...this.#state, editor: Object.freeze({ ...editor, draftCreditLimit: creditLimit, closePrompt: false }) });
  }
  requestClose(): boolean {
    if (this.hasUnresolvedWrite) { this.#publish({ ...this.#state, notice: '上次保存还在确认结果，请先点「查一下结果」；直接关闭窗口不会取消后台提交。' }); return false; }
    if (this.hasDirtyDraft && this.#state.write.phase !== 'committed') { this.#publish({ ...this.#state, editor: this.#state.editor ? Object.freeze({ ...this.#state.editor, closePrompt: true }) : null }); return false; }
    return this.discardEditor();
  }
  keepEditing(): void { if (this.#state.editor) this.#publish({ ...this.#state, editor: Object.freeze({ ...this.#state.editor, closePrompt: false }) }); }
  discardEditor(): boolean {
    if (this.hasUnresolvedWrite || this.#state.disposed) return false;
    this.#generation++; this.#read?.abort(); this.#read = null;
    this.#publish({ ...this.#state, editor: null, write: idleWrite(), notice: null }); return true;
  }
  retryDetail(): Promise<boolean> { return this.#loadDetail(this.#state.editor?.record !== null); }
  readCurrent(): Promise<boolean> {
    if (this.hasUnresolvedWrite || this.#state.editor?.id === null) return Promise.resolve(false);
    return this.#loadDetail(true);
  }
  prepareCurrentVersion(): boolean {
    const editor = this.#state.editor;
    if (!editor?.current || this.hasUnresolvedWrite) return false;
    this.#publish({ ...this.#state, editor: Object.freeze({ ...editor, record: editor.current, current: null, phase: 'ready', readError: null }), write: idleWrite(), notice: '已保留您的名称与使用状态草稿；下次提交将使用刚读取的版本，服务端仍会检查冲突。' }); return true;
  }
  async submit(): Promise<boolean> {
    const editor = this.#state.editor;
    if (!this.scope.active || this.#state.disposed || !editor || editor.phase !== 'ready' || this.hasUnresolvedWrite || this.#state.write.phase === 'committed' || editor.current) return false;
    if ((editor.action === 'CREATE' || editor.action === 'EDIT') && !validName(editor.draftName)) { this.#publish({ ...this.#state, notice: '名称必填，最多 2048 个字符，不能包含空字符。' }); return false; }
    const trimmedCredit = editor.draftCreditLimit.trim();
    if (this.kind === 'CUSTOMER' && (editor.action === 'CREATE' || editor.action === 'EDIT') && !validCreditLimitInput(trimmedCredit)) {
      this.#publish({ ...this.#state, notice: '销售信用额度请留空（不限）或填写非负数字，最多两位小数。' }); return false;
    }
    if (editor.action !== 'CREATE' && (!editor.record || editor.record.version >= 2147483647)) return false;
    const recTier = editor.record?.priceTier ?? DEFAULT_CUSTOMER_PRICE_TIER;
    const recCredit = editor.record?.creditLimit ?? '';
    const customerUnchanged = this.kind !== 'CUSTOMER' || (editor.draftPriceTier === recTier && trimmedCredit === recCredit);
    if (editor.action === 'EDIT' && editor.record?.name === editor.draftName && editor.record.enabled === editor.draftEnabled && customerUnchanged || editor.action === 'DISABLE' && !editor.record?.enabled || editor.action === 'RESTORE' && editor.record?.enabled) return false;
    let command: PartyCommand;
    try {
      const requestKey = this.#options.newRequestKey(); if (!validKey(requestKey) || requestKey === this.#state.write.command?.requestKey) throw new Error();
      const customerExtras = this.kind === 'CUSTOMER' && (editor.action === 'CREATE' || editor.action === 'EDIT') ? {
        ...(editor.action === 'CREATE'
          ? { ...(editor.draftPriceTier !== DEFAULT_CUSTOMER_PRICE_TIER ? { priceTier: editor.draftPriceTier } : {}), ...(trimmedCredit !== '' ? { creditLimit: trimmedCredit } : {}) }
          : { ...(editor.draftPriceTier !== recTier ? { priceTier: editor.draftPriceTier } : {}), ...(trimmedCredit !== recCredit ? { creditLimit: trimmedCredit === '' ? null : trimmedCredit } : {}) })
      } : {};
      command = validateCommand(editor.action === 'CREATE' ? { action: 'CREATE', requestKey, name: editor.draftName, ...customerExtras }
        : editor.action === 'EDIT' ? { action: 'EDIT', requestKey, id: editor.record!.id, expectedVersion: editor.record!.version, name: editor.draftName, enabled: editor.draftEnabled, ...customerExtras }
          : { action: editor.action, requestKey, id: editor.record!.id, expectedVersion: editor.record!.version });
    } catch { this.#publish({ ...this.#state, notice: '保存准备未完成，本次尚未提交，请重试。' }); return false; }
    return this.#send(command, false);
  }
  async checkReceipt(): Promise<boolean> {
    const original = this.#state.write;
    if (!this.scope.active || original.phase !== 'uncertain' || !original.command) return false;
    const generation = ++this.#generation; const request = new AbortController(); this.#write = request;
    this.#publish({ ...this.#state, write: Object.freeze({ ...original, phase: 'checking', error: null }) });
    try {
      const receipt = validateReceipt(await this.client.receipt(this.kind, original.command.requestKey, AbortSignal.any([this.scope.signal, request.signal])), this.kind, original.command.requestKey, original.command);
      if (!this.#current(generation, request, 'write')) return false;
      this.#acceptResult(receipt.result, original.command, 'found'); return true;
    } catch (error) {
      if (!this.#current(generation, request, 'write')) return false;
      const safe = safeReadError(error); this.#access(safe); if (!this.scope.active) return false;
      const absent = safe.code === 'RECEIPT_NOT_FOUND' && safe.kind === 'not-found';
      this.#publish({ ...this.#state, write: Object.freeze({ ...original, phase: 'uncertain', error: safe, receipt: absent ? 'absent' : 'failed' }), notice: absent ? '暂未查到保存结果，后台可能仍在处理（不代表没存上）；可稍候再查，或点「再试一次」重试。' : '暂时查不到保存结果，请稍候再试。' }); return false;
    } finally { if (this.#write === request) this.#write = null; }
  }
  replayOriginal(): Promise<boolean> {
    const write = this.#state.write;
    return write.phase === 'uncertain' && write.command ? this.#send(write.command, true) : Promise.resolve(false);
  }
  suspend(): void {
    this.list.cancel(); this.#generation++; this.#read?.abort(); this.#read = null; this.#write?.abort(); this.#write = null;
    if (this.#state.editor?.phase === 'loading') this.#publish({ ...this.#state, editor: Object.freeze({ ...this.#state.editor, phase: 'error', readError: new PartyClientError('aborted', 'DETAIL_DETACHED', 'read') }) });
    if (['submitting', 'checking', 'replaying'].includes(this.#state.write.phase)) this.#publish({ ...this.#state, write: Object.freeze({ ...this.#state.write, phase: 'uncertain', error: new PartyClientError('aborted', 'WRITE_DETACHED', 'uncertain') }), notice: '已停止等待，刚才的保存可能仍在后台完成；请先查一下结果，避免重复新增。' });
  }
  leaveRoute(): boolean {
    if (this.#state.disposed || this.hasDirtyDraft || this.hasUnresolvedWrite) return false;
    return this.#state.editor ? this.discardEditor() : true;
  }
  dispose(): void {
    if (this.#state.disposed) return;
    this.#generation++; this.#read?.abort(); this.#write?.abort(); this.#read = null; this.#write = null; this.list.dispose();
    this.scope.signal.removeEventListener('abort', this.#abort);
    this.#executedQuery = initialListQuery(); this.tableScroll.top = 0; this.tableScroll.left = 0;
    this.#publish({ filterDraft: defaultFilterDraft(), editor: null, write: idleWrite(), listStale: false, disposed: true, notice: '身份或权限已改变，旧身份资料和草稿已清除。' }); this.#listeners.clear();
  }
  #replaceEditor(): boolean {
    if (!this.scope.active || this.#state.disposed || this.hasUnresolvedWrite) return false;
    if (this.hasDirtyDraft && this.#state.write.phase !== 'committed') { this.requestClose(); return false; }
    this.#generation++; this.#read?.abort(); this.#read = null; return true;
  }
  async #loadDetail(preserveDraft: boolean): Promise<boolean> {
    const editor = this.#state.editor;
    if (!editor?.id || !this.scope.active || this.hasUnresolvedWrite) return false;
    const generation = ++this.#generation; this.#read?.abort(); const request = new AbortController(); this.#read = request;
    this.#publish({ ...this.#state, editor: Object.freeze({ ...editor, phase: 'loading', readError: null }) });
    try {
      const record = validateDetail(await this.client.detail(this.kind, editor.id, AbortSignal.any([request.signal, this.scope.signal])), editor.id);
      if (!this.#current(generation, request, 'read')) return false;
      if (editor.record && record.version < editor.record.version || this.#state.write.result?.partyId === record.id && record.version < this.#state.write.result.version) throw new PartyClientError('malformed-response', 'REGRESSING_VERSION', 'read');
      this.#publish({ ...this.#state, editor: Object.freeze({ ...editor, phase: 'ready', record: preserveDraft ? editor.record : record, draftName: preserveDraft ? editor.draftName : record.name, draftEnabled: preserveDraft ? editor.draftEnabled : record.enabled,
        draftPriceTier: preserveDraft ? editor.draftPriceTier : (record.priceTier ?? DEFAULT_CUSTOMER_PRICE_TIER),
        draftCreditLimit: preserveDraft ? editor.draftCreditLimit : (record.creditLimit ?? ''),
        current: preserveDraft ? record : null, readError: null }) }); return true;
    } catch (error) {
      if (!this.#current(generation, request, 'read')) return false;
      const safe = safeReadError(error); this.#access(safe); if (!this.scope.active) return false;
      this.#publish({ ...this.#state, editor: Object.freeze({ ...editor, phase: 'error', readError: safe }) }); return false;
    } finally { if (this.#read === request) this.#read = null; }
  }
  async #send(command: PartyCommand, replay: boolean): Promise<boolean> {
    if (!this.scope.active || this.#state.disposed || ['submitting', 'checking', 'replaying'].includes(this.#state.write.phase)) return false;
    const generation = ++this.#generation; const request = new AbortController(); this.#write = request;
    this.#publish({ ...this.#state, write: Object.freeze({ phase: replay ? 'replaying' : 'submitting', command, result: null, error: null, receipt: this.#state.write.receipt }), notice: null });
    try {
      const result = validateResult(await this.client.execute(this.kind, command, AbortSignal.any([this.scope.signal, request.signal])), this.kind, command);
      if (!this.#current(generation, request, 'write')) return false;
      this.#acceptResult(result, command, this.#state.write.receipt); return true;
    } catch (error) {
      if (!this.#current(generation, request, 'write')) return false;
      const safe = error instanceof PartyClientError ? error : new PartyClientError('malformed-response', 'UNCONFIRMED_RESPONSE', 'uncertain');
      const uncertain = replay || !['rejected', 'not-sent'].includes(safe.outcome);
      this.#access(safe, uncertain); if (!this.scope.active) return false;
      this.#publish({ ...this.#state, write: Object.freeze({ ...this.#state.write, phase: uncertain ? 'uncertain' : 'rejected', error: safe }), notice: uncertain ? '网络响应较慢，还不确定是否已保存；你填的内容还在，请先点「查一下结果」，不要重复新增。' : rejectionMessage(safe.code) }); return false;
    } finally { if (this.#write === request) this.#write = null; }
  }
  #acceptResult(result: PartyResult, command: PartyCommand, receipt: PartyWriteState['receipt']): void {
    const record = this.#state.editor?.record;
    if (record && (result.code !== record.code)) throw new PartyClientError('malformed-response', 'UNCONFIRMED_RESPONSE', 'uncertain');
    this.list.cancel();
    this.#publish({ ...this.#state, write: Object.freeze({ phase: 'committed', command, result, error: null, receipt }), listStale: this.list.getSnapshot().success !== null,
      notice: '已保存生效。如需继续修改，请刷新最新资料后再操作。' });
  }
  #current(generation: number, request: AbortController, channel: 'read' | 'write'): boolean {
    return this.scope.active && !this.#state.disposed && generation === this.#generation && !request.signal.aborted && (channel === 'read' ? this.#read : this.#write) === request;
  }
  #access(error: unknown, hasUnresolvedWrite = this.hasUnresolvedWrite): void {
    if (!this.scope.active || !(error instanceof PartyClientError) || !['unauthenticated', 'forbidden'].includes(error.kind)) return;
    if (error.kind === 'forbidden' && (hasUnresolvedWrite || this.#hasOtherUnresolvedWrite())) return;
    this.scope.dispose();
    try { this.#options.onAccessFailure(error); } catch { /* Already invalidated; never restore facts on host callback failure. */ }
  }
  #publish(state: PartySnapshot): void {
    this.#state = Object.freeze(state);
    for (const listener of [...this.#listeners]) { try { listener(); } catch { /* Consumer failure cannot prevent identity cleanup. */ } }
  }
}
export function rejectionMessage(code: string): string {
  return ({ VERSION_CONFLICT: '资料已被他人修改，你填的内容已保留；请先查看最新资料后再保存，不能强制覆盖。', CUSTOMER_DEFAULT_IN_USE: '该客户仍是已启用营业厅的默认客户，不能停用。', INVALID_PARTY_STATE: '当前状态已变化，请刷新查看最新状态。', NO_PARTY_CHANGE: '名称和使用状态均未改变，无需提交。', PARTY_CODE_CONFLICT: '自动编号发生冲突，请联系管理员核实编码；不会修改旧编码。', PARTY_CODE_EXHAUSTED: '自动编号已用满，请联系管理员处理。', VERSION_STORAGE_OVERFLOW: '资料修改次数已达上限，请联系管理员。', IDEMPOTENCY_CONFLICT: '提交编号发生冲突，本次修改未保存；请关闭后重新打开再试。' } as Readonly<Record<string, string>>)[code] ?? '请求未通过，已填内容已保留，请检查后再提交。';
}
export function createPartyWorkspace(options: PartyWorkspaceOptions) {
  const controllers = new Map<PartyKind, PartyMaintenanceController>();
  return Object.freeze({ scope: options.scope, get(kind: PartyKind): PartyMaintenanceController {
    validateKind(kind); if (!options.scope.active) throw new TypeError('An active party workspace scope is required.');
    let controller = controllers.get(kind);
    if (!controller) {
      const created = new PartyMaintenanceController(kind, options, () => controllers.get(kind === 'CUSTOMER' ? 'SUPPLIER' : 'CUSTOMER')?.hasUnresolvedWrite ?? false);
      controllers.set(kind, created); controller = created;
    }
    return controller;
  }, canLeave: () => [...controllers.values()].every(controller => controller.canLeave()),
  hasUnresolvedWrite: () => [...controllers.values()].some(controller => controller.hasUnresolvedWrite),
  dispose: () => { options.scope.dispose(); for (const controller of controllers.values()) controller.dispose(); controllers.clear(); },
  });
}
export type PartyWorkspace = ReturnType<typeof createPartyWorkspace>;
