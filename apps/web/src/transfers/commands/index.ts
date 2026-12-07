import type { TransferAction, TransferDraft, TransferResult } from '../../../../../packages/application/src/transfer-service.ts';
import { parseNativeTransferSaveProposal, type NativeTransferSaveProposal } from '../../../../../packages/application/src/transfer-service.ts';
import type { TransferDetailDto, TransferReader, TransferWire } from '../index.ts';
import type { ReadScope } from '../../loading/index.ts';
import { deepFreeze, exactRecord, isIsoTimestamp, isLowercaseUuid, isRequestKey, sameReadScope, type MaintenanceErrorKind, type MaintenanceErrorOutcome } from '../../transport/index.ts';
import { businessDate, quantity, entityId } from '../../../../../packages/domain/src/index.ts';
import { DOCUMENT_COMMAND_MAX_REQUEST_BYTES } from '../../../../../packages/application/src/shared-primitives.ts';
import { HttpQueryError, type HttpQueryOptions } from '../../transport/index.ts';
import { createCommandHttpTransport } from '../../transport/index.ts';
import { TransferExistingDocumentSession } from '../../current-form/documents.ts';
import { transferDetailResponse } from '../index.ts';
export type { HttpQueryOptions } from '../../transport/index.ts';

export type TransferDraftDto = TransferWire<TransferDraft>;
export type TransferCommandDto = { readonly action: 'SAVE'; readonly requestKey: string; readonly expectedVersion: number | null; readonly draft: TransferDraftDto }
  | { readonly action: 'SAVE'; readonly requestKey: string; readonly expectedVersion: number | null; readonly proposal: NativeTransferSaveProposal }
  | { readonly action: Exclude<TransferAction, 'SAVE'>; readonly requestKey: string; readonly expectedVersion: number; readonly transferId: string };
export type TransferCommandResultDto = TransferWire<TransferResult>;
export interface TransferCommandReceiptDto { readonly requestKey: string; readonly action: TransferAction; readonly status: 'COMMITTED'; readonly completedAt: string; readonly result: TransferCommandResultDto }
export interface TransferCommandClient { execute(command: TransferCommandDto, signal: AbortSignal): Promise<TransferCommandResultDto>; receipt(command: TransferCommandDto, signal: AbortSignal): Promise<TransferCommandReceiptDto> }
export type TransferCommandErrorKind = MaintenanceErrorKind;
export type TransferCommandOutcome = MaintenanceErrorOutcome;
export class TransferCommandError extends Error {
  readonly kind: TransferCommandErrorKind; readonly code: string; readonly outcome: TransferCommandOutcome; readonly status: number | null;
  constructor(kind: TransferCommandErrorKind, code: string, outcome: TransferCommandOutcome, status: number | null = null) {
    super(({ 'invalid-request': '调拨请求未通过校验。', unauthenticated: '登录已失效。', forbidden: '无权执行当前操作。', 'not-found': '未找到单据或操作回执。', conflict: '单据版本或状态已改变。', network: '连接中断。', timeout: '请求超时。', aborted: '已停止等待请求。', 'malformed-response': '服务器返回无效。', server: '服务器暂未完成请求。' } as const)[kind]);
    this.name = kind === 'aborted' ? 'AbortError' : 'TransferCommandError'; this.kind = kind; this.code = code; this.outcome = outcome; this.status = status;
  }
}
export interface TransferFormPreparationProvider { prepareCreate(signal: AbortSignal): Promise<TransferDraftDto> }
export interface TransferCommandCapability { readonly workspace: TransferCommandWorkspace; readonly preparation?: TransferFormPreparationProvider; readonly manualCreate?: { readonly open: () => Promise<import('../../current-form/documents.ts').TransferNewDocumentSession>; readonly canLeave: () => boolean } }
export interface TransferCommandWorkspaceOptions {
  readonly documentListProfile?: 'source-confirmed-ordinary-documents-v1'; readonly responsibleStaff?: import('../../application/contracts.ts').DocumentResponsibleStaffCapability;
  readonly scope: ReadScope; readonly client: TransferCommandClient; readonly reader: Pick<TransferReader, 'readDetail'>; readonly newRequestKey: () => string; readonly onAccessFailure: (error: TransferCommandError) => void;
  readonly existingReader?: ReturnType<typeof import('../../current-form/shared.ts').createCurrentFormHttpReader>;
}
export interface TransferFormInput { readonly businessDate: string; readonly note: string; readonly quantities: Readonly<Record<string, string>> }
export interface TransferCommandWriteState { readonly phase: 'idle' | 'submitting' | 'checking' | 'replaying' | 'uncertain' | 'rejected' | 'committed'; readonly command: TransferCommandDto | null; readonly result: TransferCommandResultDto | null; readonly receipt: TransferCommandReceiptDto | null; readonly recovery: 'unqueried' | 'absent' | 'failed' | 'found'; readonly error: TransferCommandError | null }
export interface TransferCommandEditor { readonly mode: 'CREATE' | 'EXISTING'; readonly transferId: string; readonly phase: 'ready' | 'loading' | 'error'; readonly detail: TransferDetailDto | null; readonly draft: TransferDraftDto | null; readonly input: TransferFormInput | null; readonly inputError: boolean; readonly current: TransferDetailDto | null; readonly readError: TransferCommandError | null }
export interface TransferCommandSnapshot { readonly editor: TransferCommandEditor | null; readonly write: TransferCommandWriteState; readonly stale: boolean; readonly disposed: boolean; readonly notice: string | null }
function invalid(): never { throw new TypeError('Invalid native transfer command contract.'); }
export const frozenSnapshot = deepFreeze;
const obj = (v: unknown, keys: readonly string[]) => exactRecord(v, keys, 'Invalid native transfer command contract.');
export const validTransferId = isLowercaseUuid;
export const validRequestKey = (v: unknown): v is string => isRequestKey(v) && v !== '.' && v !== '..';
const ver = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 1;

export function validateTransferDraft(value: unknown): TransferDraftDto {
  const copy = structuredClone(value) as TransferDraftDto, root = obj(copy, ['header', 'lines']), h = root.header as TransferDraftDto['header'];
  if (!h || typeof h !== 'object' || !validTransferId(h.id) || typeof h.number !== 'string' || !h.number.trim() || !validTransferId(h.fromWarehouseId) || !validTransferId(h.toWarehouseId) || h.fromWarehouseId === h.toWarehouseId) invalid();
  businessDate(h.businessDate);
  if (!Array.isArray(root.lines) || !root.lines.length || root.lines.length > 2000) invalid();
  for (const l of root.lines as TransferDraftDto['lines']) if (!l || typeof l !== 'object' || !validTransferId(l.id) || !validTransferId(l.skuId) || l.transferId !== h.id || l.isCurrent !== true || !ver(l.lineNo) || !/^[1-9]\d{0,18}$/.test(l.quantity) || quantity(l.quantity) <= 0n) invalid();
  return frozenSnapshot(copy);
}
export function validateTransferCommand(value: unknown): TransferCommandDto {
  const copy = structuredClone(value) as Record<string, unknown>, action = copy?.action;
  if (!['SAVE', 'APPROVE', 'UNAPPROVE', 'VOID'].includes(action as string)) invalid();
  const proposal = action === 'SAVE' && Object.hasOwn(copy, 'proposal');
  const row = obj(copy, ['action', 'requestKey', 'expectedVersion', action === 'SAVE' ? (proposal ? 'proposal' : 'draft') : 'transferId']);
  if (!validRequestKey(row.requestKey)) invalid();
  if (action === 'SAVE') {
    if (row.expectedVersion !== null && !ver(row.expectedVersion)) invalid();
    if (proposal) { const parsed = parseNativeTransferSaveProposal(row.proposal); if ((parsed.transferId === null) !== (row.expectedVersion === null)) invalid(); row.proposal = parsed; }
    else row.draft = validateTransferDraft(row.draft);
  } else if (!ver(row.expectedVersion) || !validTransferId(row.transferId)) invalid();
  return frozenSnapshot(copy as unknown as TransferCommandDto);
}
export function validateTransferResult(value: unknown, command: TransferCommandDto): TransferCommandResultDto {
  const r = obj(value, ['operationId', 'transferId', 'version', 'status', 'ledgerEntryIds']);
  const target = command.action === 'SAVE' ? ('proposal' in command ? command.proposal.transferId : command.draft.header.id) : command.transferId, next = command.expectedVersion === null ? 1 : command.expectedVersion + 1;
  if (!validTransferId(r.operationId) || !validTransferId(r.transferId) || (target !== null && r.transferId !== target) || r.version !== next || r.status !== ({ SAVE: 'DRAFT', APPROVE: 'APPROVED', UNAPPROVE: 'DRAFT', VOID: 'VOID' } as const)[command.action] || !Array.isArray(r.ledgerEntryIds) || !r.ledgerEntryIds.every(validTransferId)) invalid();
  return frozenSnapshot(value as TransferCommandResultDto);
}
export function validateTransferReceipt(value: unknown, command: TransferCommandDto): TransferCommandReceiptDto {
  const r = obj(value, ['requestKey', 'action', 'status', 'completedAt', 'result']);
  if (r.requestKey !== command.requestKey || r.action !== command.action || r.status !== 'COMMITTED' || !isIsoTimestamp(r.completedAt)) invalid();
  return frozenSnapshot({ requestKey: command.requestKey, action: command.action, status: 'COMMITTED', completedAt: r.completedAt, result: validateTransferResult(r.result, command) });
}
export const draftFromTransferDetail = (detail: TransferDetailDto): TransferDraftDto => { const h = detail.document.header; return validateTransferDraft({ header: { id: h.id, number: h.number, businessDate: h.businessDate, fromWarehouseId: h.fromWarehouseId, toWarehouseId: h.toWarehouseId, note: h.note }, lines: detail.document.lines }); };
export const inputFromTransferDraft = (draft: TransferDraftDto): TransferFormInput => frozenSnapshot({ businessDate: draft.header.businessDate, note: draft.header.note ?? '', quantities: Object.fromEntries(draft.lines.map(l => [l.id, l.quantity])) });
const commandCodes: Readonly<Record<number, readonly string[]>> = {
  400: ['INVALID_HTTP_INPUT', 'INVALID_ID', 'INVALID_QUANTITY', 'INVALID_VERSION', 'INVALID_BUSINESS_DATE', 'INVALID_JSON'], 401: ['UNAUTHENTICATED'], 403: ['FORBIDDEN', 'DESTINATION_SCOPE_FORBIDDEN'], 404: ['DOCUMENT_NOT_FOUND', 'PRODUCT_NOT_FOUND'],
  409: ['RESPONSIBLE_STAFF_UNAVAILABLE', 'PRODUCT_REFERENCE_UNAVAILABLE', 'PRODUCT_SIZE_GROUP_MISMATCH', 'PRODUCT_SPEC_CONFLICT', 'PRODUCT_DELETED', 'VERSION_CONFLICT', 'IDEMPOTENCY_CONFLICT', 'INVALID_STATE', 'HISTORICAL_POSTING_NOT_IMPLEMENTED', 'INVENTORY_NOT_READY', 'MISSING_POSTING_PROVENANCE', 'WAREHOUSE_UNAVAILABLE', 'SKU_UNAVAILABLE', 'NATIVE_TRANSFER_SNAPSHOT_UNAVAILABLE', 'TRANSFER_SNAPSHOT_MISMATCH', 'NATIVE_CATALOGUE_FACTS_UNAVAILABLE'],
  413: ['BODY_TOO_LARGE', 'TRANSFER_PAYLOAD_TOO_LARGE', 'PRODUCT_MAINTENANCE_TOO_LARGE'], 415: ['UNSUPPORTED_MEDIA_TYPE'],
  422: ['VERSION_STORAGE_OVERFLOW', 'QUANTITY_OVERFLOW', 'INVALID_NUMBER', 'SAME_WAREHOUSE', 'EMPTY_DOCUMENT', 'INVALID_TRANSFER_LINE', 'INVALID_LINES', 'INVALID_LINE', 'FOREIGN_LINE_ID', 'INVALID_STOCK_EFFECT'], 500: ['INTERNAL_ERROR'],
};
const receiptCodes: Readonly<Record<number, readonly string[]>> = { 400: ['INVALID_HTTP_INPUT'], 401: ['UNAUTHENTICATED'], 403: ['FORBIDDEN', 'DESTINATION_SCOPE_FORBIDDEN'], 404: ['DOCUMENT_NOT_FOUND', 'RECEIPT_NOT_FOUND'], 500: ['INTERNAL_ERROR'] };

export function createTransferCommandHttpClient(options: HttpQueryOptions): TransferCommandClient {
  const { checked, request } = createCommandHttpTransport(options, {
    label: 'transfer command', defaultMaxResponseBytes: 512 * 1024, maxMaxResponseBytes: 2 * 1024 * 1024, maxRequestBytes: DOCUMENT_COMMAND_MAX_REQUEST_BYTES,
    invalidInputCode: 'INVALID_TRANSFER_COMMAND_INPUT', abortedCode: 'TRANSFER_COMMAND_ABORTED', timeoutCode: 'TRANSFER_COMMAND_TIMEOUT', earlyAuthFail: true,
    commandCodes, receiptCodes, createError: (k, c, o, s) => new TransferCommandError(k, c, o, s), isError: (e): e is TransferCommandError => e instanceof TransferCommandError,
  });
  return Object.freeze({
    async execute(cmd, signal) { const input = checked(() => validateTransferCommand(cmd), true); return request('/transfers/commands', signal, v => validateTransferResult(v, input), input); },
    async receipt(cmd, signal) { const input = checked(() => validateTransferCommand(cmd)); return request(`/transfers/receipts/${encodeURIComponent(input.requestKey)}`, signal, v => validateTransferReceipt(v, input)); },
  } satisfies TransferCommandClient);
}
const idle = (): TransferCommandWriteState => Object.freeze({ phase: 'idle', command: null, result: null, receipt: null, recovery: 'unqueried', error: null });
const busy = (w: TransferCommandWriteState) => ['submitting', 'checking', 'replaying'].includes(w.phase);
const safeReadError = (e: unknown): TransferCommandError => e instanceof TransferCommandError ? e : e instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(e.kind) ? new TransferCommandError(e.kind as 'unauthenticated' | 'forbidden', e.code, 'read', e.status) : new TransferCommandError('server', 'DETAIL_READ_FAILED', 'read');
const REJECT_MSG: Readonly<Record<string, string>> = { VERSION_CONFLICT: '这张调拨单刚被其他人改过，已保留您填的内容，请刷新后再保存。', SKU_UNAVAILABLE: '单据里有已停用或不可用的商品规格，请核对后重选。', WAREHOUSE_UNAVAILABLE: '所选调拨仓库已停用或不可用，请重新选择。', INVENTORY_NOT_READY: '仓库期初库存尚未就绪，暂时无法操作。', MISSING_POSTING_PROVENANCE: '这是系统切换前的历史调拨单，暂不支持取消审核。' };

export class TransferCommandWorkspace {
  get responsibleStaff(): import('../../application/contracts.ts').DocumentResponsibleStaffCapability | undefined { return this.#options.responsibleStaff; }
  readonly responsibleAccessFailure = (kind: 'unauthenticated' | 'forbidden'): void => { this.#access(new TransferCommandError(kind, kind === 'unauthenticated' ? 'UNAUTHENTICATED' : 'FORBIDDEN', 'read', kind === 'unauthenticated' ? 401 : 403)); };
  readonly #options: TransferCommandWorkspaceOptions; readonly #listeners = new Set<() => void>(); readonly #usedKeys = new Set<string>();
  #inputBaseline: string | null = null; #existing: TransferExistingDocumentSession | null = null; #existingUnsubscribe: (() => void) | null = null; #mutationRevision = 0;
  #state: TransferCommandSnapshot = Object.freeze({ editor: null, write: idle(), stale: false, disposed: false, notice: null });
  #baseline: string | null = null; #stockBasis: TransferDetailDto['stockBasis'] | null = null; #knownDocument: Pick<TransferCommandResultDto, 'version' | 'status'> | null = null;
  #generation = 0; #read: AbortController | null = null; #write: AbortController | null = null; #writeInvoked = false;
  readonly #abort = () => this.dispose();
  constructor(options: TransferCommandWorkspaceOptions) {
    if (!options?.scope?.active || typeof options.client?.execute !== 'function' || typeof options.client.receipt !== 'function' || typeof options.reader?.readDetail !== 'function' || typeof options.newRequestKey !== 'function' || typeof options.onAccessFailure !== 'function') throw new TypeError('Explicit current transfer command workspace dependencies are required.');
    this.#options = Object.freeze({ ...options }); options.scope.signal.addEventListener('abort', this.#abort, { once: true });
  }
  readonly getSnapshot = (): TransferCommandSnapshot => this.#state;
  readonly subscribe = (l: () => void): (() => void) => { if (this.#state.disposed) return () => {}; this.#listeners.add(l); return () => { this.#listeners.delete(l); }; };
  get mutationRevision(): number { return this.#mutationRevision; }
  matchesIdentity(scope: ReadScope): boolean { return !this.#state.disposed && sameReadScope(this.#options.scope, scope); }
  get ordinaryDocuments(): boolean { return this.#options.documentListProfile === 'source-confirmed-ordinary-documents-v1'; }
  allowsDocumentBasis(detail: TransferDetailDto): boolean { return this.ordinaryDocuments || detail.stockBasis === 'RUNTIME_LEDGER'; }
  get hasUnresolvedWrite(): boolean { return ['submitting', 'checking', 'replaying', 'uncertain'].includes(this.#state.write.phase); }
  get #nativeDirty(): boolean { const e = this.#state.editor; return !!e?.draft && this.#state.write.phase !== 'committed' && (e.mode === 'CREATE' || JSON.stringify(e.draft) !== this.#baseline || JSON.stringify(e.input) !== this.#inputBaseline); }
  get hasDirtyDraft(): boolean { return this.#nativeDirty || this.#existing?.hasDirtyDraft === true; }
  canLeave(): boolean { return !this.hasUnresolvedWrite && !this.hasDirtyDraft && this.#existing?.canLeave() !== false; }
  get canUseExistingProposal(): boolean { const e = this.#state.editor; return !!this.#options.existingReader && this.#active() && e?.mode === 'EXISTING' && !!e.detail && !!e.draft && !!e.input && this.allowsDocumentBasis(e.detail) && e.detail.document.header.status === 'DRAFT'; }
  get editableExistingProposal(): boolean { const { editor: e, write, stale } = this.#state; return this.#active() && !!e?.draft && !!e.input && e.phase === 'ready' && !e.current && !stale && !this.hasUnresolvedWrite && write.phase !== 'committed' && !!e.detail && this.allowsDocumentBasis(e.detail) && e.detail.document.header.status === 'DRAFT'; }
  get existingDocument(): TransferExistingDocumentSession | null { return this.#existing; }
  prepareExistingDocument(): TransferExistingDocumentSession | null {
    const e = this.#state.editor;
    if (this.#existing && this.#existing.original === e?.detail && !this.#existing.getSnapshot().disposed) return this.#existing;
    if (!this.canUseExistingProposal || !this.editableExistingProposal || !e?.detail || !e.input) return null;
    const dirty = this.hasDirtyDraft; this.#clearExisting();
    const model = new TransferExistingDocumentSession({ owner: this, scope: this.#options.scope, reader: this.#options.existingReader!, original: e.detail, input: e.input, dirty });
    this.#existing = model; this.#existingUnsubscribe = model.subscribe(() => { if (this.#existing === model && this.#active()) this.#publish({ ...this.#state }); }); return model;
  }
  expireExistingIdentity(): void { this.#access(new TransferCommandError('unauthenticated', 'UNAUTHENTICATED', 'read', 401)); }
  async openExisting(transferId: string): Promise<boolean> {
    if (!validTransferId(transferId) || !this.#canReplace()) return false;
    this.#clearExisting(); this.#detachRead(); this.#baseline = null; this.#inputBaseline = null; this.#stockBasis = null; this.#knownDocument = null;
    this.#publish({ editor: Object.freeze({ mode: 'EXISTING', transferId, phase: 'ready', detail: null, draft: null, input: null, inputError: false, current: null, readError: null }), write: idle(), stale: false, disposed: false, notice: null });
    return this.#loadDetail(false);
  }
  replaceDraft(value: TransferDraftDto): boolean {
    const e = this.#state.editor;
    if (!this.#active() || !e || e.phase !== 'ready' || this.hasUnresolvedWrite || this.#state.write.phase === 'committed' || e.current || (e.detail && (!this.allowsDocumentBasis(e.detail) || e.detail.document.header.status !== 'DRAFT'))) return false;
    let draft: TransferDraftDto; try { draft = validateTransferDraft(value); } catch { this.#notice('草稿不符合现有合同，输入未提交。'); return false; }
    if (draft.header.id !== e.transferId) return false;
    this.#publish({ ...this.#state, editor: Object.freeze({ ...e, draft, input: inputFromTransferDraft(draft), inputError: false }), notice: null }); return true;
  }
  submit(action: TransferCommandDto['action']): Promise<boolean> { return action === 'SAVE' && this.#existing?.getSnapshot().phase === 'ready' ? this.#existing.save() : this.#submit(action); }
  #buildCommand(make: (requestKey: string) => unknown): TransferCommandDto | null {
    try { const k = this.#options.newRequestKey(); if (!validRequestKey(k) || this.#usedKeys.has(k) || this.#usedKeys.size >= 1024) throw new Error(); const cmd = validateTransferCommand(make(k)); this.#usedKeys.add(k); return cmd; }
    catch { this.#notice('无法准备新的操作身份或合同，未发送请求。'); return null; }
  }
  submitProposal(value: NativeTransferSaveProposal, beforeDispatch?: () => boolean): Promise<boolean> {
    const e = this.#state.editor, h = e?.detail?.document.header;
    if (!this.#active() || this.hasUnresolvedWrite || this.#state.write.phase === 'committed' || this.#state.stale || e?.current || (e && e.phase !== 'ready')) return Promise.resolve(false);
    let proposal: NativeTransferSaveProposal; try { proposal = parseNativeTransferSaveProposal(value); } catch { this.#notice('规格及保存资料未通过校验，输入已保留，未发送请求。'); return Promise.resolve(false); }
    if (proposal.transferId === null ? e !== null : !e || e.mode !== 'EXISTING' || proposal.transferId !== e.transferId || !h || h.status !== 'DRAFT' || !e.detail || !this.allowsDocumentBasis(e.detail) || h.version >= Number.MAX_SAFE_INTEGER) return Promise.resolve(false);
    const cmd = this.#buildCommand(requestKey => ({ action: 'SAVE', requestKey, expectedVersion: h?.version ?? null, proposal }));
    return cmd ? this.#send(cmd, false, beforeDispatch) : Promise.resolve(false);
  }
  async #submit(action: TransferCommandDto['action'], beforeDispatch?: () => boolean): Promise<boolean> {
    const e = this.#state.editor;
    if (!this.#active() || !e || e.phase !== 'ready' || this.hasUnresolvedWrite || this.#state.write.phase === 'committed' || e.current || this.#state.stale) return false;
    const detail = e.detail, h = detail?.document.header;
    if (detail && !this.allowsDocumentBasis(detail)) { this.#notice('这是系统切换前的历史单据，暂不支持修改或弃审。'); return false; }
    if (h && h.version >= Number.MAX_SAFE_INTEGER) return false;
    if (action === 'SAVE') { if (!e.draft || e.inputError || (h && h.status !== 'DRAFT') || (e.mode === 'EXISTING' && (!h || !this.hasDirtyDraft))) return false; }
    else { if (!h || h.status !== (action === 'UNAPPROVE' ? 'APPROVED' : 'DRAFT')) return false; if (this.hasDirtyDraft) { this.#notice('请先保存草稿并重新读取，再执行状态操作。'); return false; } }
    const cmd = this.#buildCommand(requestKey => action === 'SAVE' ? { action, requestKey, expectedVersion: h?.version ?? null, draft: e.draft! } : { action, requestKey, expectedVersion: h!.version, transferId: e.transferId });
    return cmd ? this.#send(cmd, false, beforeDispatch) : false;
  }
  async checkReceipt(): Promise<boolean> {
    const orig = this.#state.write; if (!this.#active() || orig.phase !== 'uncertain' || !orig.command) return false;
    const gen = ++this.#generation, req = new AbortController(); this.#write = req;
    this.#publish({ ...this.#state, write: Object.freeze({ ...orig, phase: 'checking', error: null }) });
    if (!this.#current(gen, req, 'write')) return false;
    try {
      const receipt = validateTransferReceipt(await this.#options.client.receipt(orig.command, AbortSignal.any([this.#options.scope.signal, req.signal])), orig.command);
      if (!this.#current(gen, req, 'write')) return false;
      this.#accept(receipt.result, orig.command, receipt); return true;
    } catch (err) {
      if (!this.#current(gen, req, 'write')) return false;
      const safe = safeReadError(err); this.#access(safe); if (!this.#active()) return false;
      const absent = safe.kind === 'not-found' && safe.code === 'RECEIPT_NOT_FOUND';
      this.#publish({ ...this.#state, write: Object.freeze({ ...orig, phase: 'uncertain', error: safe, recovery: absent ? 'absent' : 'failed' }), notice: absent ? '暂未查到回执，不代表原操作未提交。请保留原请求核实。' : '回执暂不可确认，原操作仍不确定。' }); return false;
    } finally { if (this.#write === req) this.#write = null; }
  }
  replayOriginal(): Promise<boolean> { const w = this.#state.write; return this.#active() && w.phase === 'uncertain' && w.command ? this.#send(w.command, true) : Promise.resolve(false); }
  cancelWaiting(): boolean {
    const w = this.#state.write; if (!busy(w)) return false;
    const uncertain = w.phase !== 'submitting' || this.#writeInvoked;
    this.#generation++; this.#write?.abort(); this.#write = null;
    this.#publish({ ...this.#state, write: Object.freeze({ ...w, phase: uncertain ? 'uncertain' : 'rejected', error: new TransferCommandError('aborted', 'WAIT_CANCELLED', uncertain ? 'uncertain' : 'not-sent') }), notice: uncertain ? '已停止等待，服务端可能已提交。请核实原操作，勿另建重复操作。' : '请求尚未调用，已取消本次提交。' }); return true;
  }
  readCurrent(): Promise<boolean> { return this.#active() && !this.hasUnresolvedWrite && (this.#state.editor?.mode === 'EXISTING' || this.#state.write.phase === 'committed') ? this.#loadDetail(true) : Promise.resolve(false); }
  readCommittedDetail(scope: ReadScope, transferId: string, readDetail: TransferCommandWorkspaceOptions['reader']['readDetail']): Promise<boolean> {
    return this.matchesIdentity(scope) && (scope.entityId === null || scope.entityId === transferId) && this.#state.write.phase === 'committed' && this.#state.write.result?.transferId === transferId && this.#state.editor?.transferId === transferId && this.#state.editor.phase !== 'loading' ? this.#loadDetail(true, { scope, readDetail }) : Promise.resolve(false);
  }
  adoptCurrent(): boolean {
    const e = this.#state.editor; if (!this.#active() || this.hasUnresolvedWrite || !e?.current || e.phase !== 'ready') return false;
    const draft = this.#editableDraft(e.current); this.#clearExisting();
    this.#baseline = draft ? JSON.stringify(draft) : null; this.#inputBaseline = draft ? JSON.stringify(inputFromTransferDraft(draft)) : null;
    this.#publish({ editor: Object.freeze({ ...e, mode: 'EXISTING', detail: e.current, draft, input: draft ? inputFromTransferDraft(draft) : null, inputError: false, current: null }), write: idle(), stale: false, disposed: false, notice: '已采用最新单据；原操作回执不代表当前单据内容。' }); return true;
  }
  discardEditor(): boolean { if (!this.#active() || this.hasUnresolvedWrite) return false; this.#clearExisting(); this.#detachRead(); this.#baseline = null; this.#inputBaseline = null; this.#stockBasis = null; this.#knownDocument = null; this.#publish({ editor: null, write: idle(), stale: false, disposed: false, notice: null }); return true; }
  suspend(): void { if (!this.#active()) return; this.#existing?.cancelPreparation(); this.cancelWaiting(); this.#detachRead(); const e = this.#state.editor; if (e?.phase === 'loading') this.#publish({ ...this.#state, editor: Object.freeze({ ...e, phase: 'error', readError: new TransferCommandError('aborted', 'DETAIL_DETACHED', 'read') }) }); }
  dispose(): void {
    if (this.#state.disposed) return;
    this.#clearExisting(); this.#generation++; this.#read?.abort(); this.#write?.abort(); this.#read = null; this.#write = null; this.#baseline = null; this.#inputBaseline = null; this.#stockBasis = null; this.#knownDocument = null; this.#usedKeys.clear();
    this.#options.scope.signal.removeEventListener('abort', this.#abort);
    this.#publish({ editor: null, write: idle(), stale: false, disposed: true, notice: '身份或权限已改变，旧身份单据草稿已清除。' }); this.#listeners.clear();
  }
  async #loadDetail(preserve: boolean, view?: { scope: ReadScope; readDetail: TransferCommandWorkspaceOptions['reader']['readDetail'] }): Promise<boolean> {
    const e = this.#state.editor; if (!this.#active() || !e || this.hasUnresolvedWrite) return false;
    const gen = ++this.#generation; this.#read?.abort(); const req = new AbortController(); this.#read = req;
    this.#publish({ ...this.#state, editor: Object.freeze({ ...e, phase: 'loading', readError: null }) });
    if (!this.#current(gen, req, 'read')) return false;
    try {
      const parameters = { transferId: entityId('transfer', e.transferId) }, scope = view?.scope ?? this.#options.scope;
      const read = { parameters, signal: AbortSignal.any([this.#options.scope.signal, scope.signal, req.signal]), identity: scope.identity, routeInstanceId: scope.routeInstanceId, entityId: e.transferId };
      const value = await (view ? view.readDetail(read) : this.#options.reader.readDetail(read));
      if (!this.#current(gen, req, 'read')) return false;
      if (view && !this.matchesIdentity(view.scope)) throw new TransferCommandError('aborted', 'DETAIL_DETACHED', 'read');
      const detail = frozenSnapshot(transferDetailResponse(value, parameters, view && this.ordinaryDocuments ? true : undefined));
      if (this.#stockBasis !== null && detail.stockBasis !== this.#stockBasis) throw new TransferCommandError('malformed-response', 'CHANGED_STOCK_BASIS', 'read');
      const minV = Math.max(e.detail?.document.header.version ?? 0, e.current?.document.header.version ?? 0, this.#state.write.result?.version ?? 0, this.#knownDocument?.version ?? 0);
      const h = detail.document.header, known = this.#knownDocument;
      if (h.version < minV) throw new TransferCommandError('malformed-response', 'REGRESSING_VERSION', 'read');
      if (known && ((h.version === known.version && h.status !== known.status) || (known.status === 'VOID' && (h.status !== 'VOID' || h.version !== known.version)))) throw new TransferCommandError('malformed-response', 'INCONSISTENT_DOCUMENT_STATE', 'read');
      this.#stockBasis = detail.stockBasis; this.#knownDocument = Object.freeze({ version: h.version, status: h.status });
      const draft = preserve ? e.draft : this.#editableDraft(detail);
      if (!preserve) { this.#baseline = draft ? JSON.stringify(draft) : null; this.#inputBaseline = draft ? JSON.stringify(inputFromTransferDraft(draft)) : null; }
      this.#publish({ ...this.#state, editor: Object.freeze({ ...e, phase: 'ready', detail: preserve ? e.detail : detail, draft, input: preserve ? e.input : draft ? inputFromTransferDraft(draft) : null, inputError: preserve ? e.inputError : false, current: preserve ? detail : null, readError: null }), notice: preserve ? '已读取当前单据；请明确采用后再操作，原请求未改变。' : !this.allowsDocumentBasis(detail) ? '历史单据尚未开放写入。' : null }); return true;
    } catch (err) {
      if (!this.#current(gen, req, 'read')) return false;
      const safe = view && !view.scope.active ? new TransferCommandError('aborted', 'DETAIL_DETACHED', 'read') : safeReadError(err);
      this.#access(safe); if (!this.#active()) return false;
      this.#publish({ ...this.#state, editor: Object.freeze({ ...e, phase: 'error', readError: safe }) }); return false;
    } finally { if (this.#read === req) this.#read = null; }
  }
  async #send(command: TransferCommandDto, replay: boolean, beforeDispatch?: () => boolean): Promise<boolean> {
    if (!this.#active() || busy(this.#state.write)) return false;
    const gen = ++this.#generation, req = new AbortController(); this.#write = req; this.#writeInvoked = false;
    this.#publish({ ...this.#state, write: Object.freeze({ ...idle(), command, phase: replay ? 'replaying' : 'submitting' }), notice: null });
    try {
      await Promise.resolve(); if (!this.#current(gen, req, 'write')) return false;
      if (beforeDispatch) { let ok = false; try { ok = beforeDispatch() === true; } catch {} if (!this.#current(gen, req, 'write')) return false; if (!ok) { this.#publish({ ...this.#state, write: Object.freeze({ ...idle(), phase: 'rejected', command, error: new TransferCommandError('invalid-request', 'PROPOSAL_CHANGED_BEFORE_SUBMIT', 'not-sent') }), notice: '输入已变化，未发送保存；请重新准备后保存。' }); return false; } }
      this.#writeInvoked = true;
      const result = validateTransferResult(await this.#options.client.execute(command, AbortSignal.any([this.#options.scope.signal, req.signal])), command);
      if (!this.#current(gen, req, 'write')) return false;
      this.#accept(result, command, null); return true;
    } catch (err) {
      if (!this.#current(gen, req, 'write')) return false;
      const safe = err instanceof TransferCommandError ? err : new TransferCommandError('malformed-response', 'UNCONFIRMED_RESPONSE', 'uncertain');
      this.#access(safe); if (!this.#active()) return false;
      const uncertain = replay || !['not-sent', 'rejected'].includes(safe.outcome);
      this.#publish({ ...this.#state, write: Object.freeze({ ...this.#state.write, phase: uncertain ? 'uncertain' : 'rejected', error: safe }), notice: uncertain ? '网络响应较慢，正在自动确认保存结果，请稍候。' : REJECT_MSG[safe.code] ?? '本次操作未能完成，请检查单据信息后重试。' }); return false;
    } finally { if (this.#write === req) this.#write = null; }
  }
  #accept(result: TransferCommandResultDto, command: TransferCommandDto, receipt: TransferCommandReceiptDto | null): void {
    const count = this.#state.editor?.detail?.document.lines.length;
    if ((command.action === 'APPROVE' || command.action === 'UNAPPROVE') && count !== undefined && result.ledgerEntryIds.length !== count * 2) throw new TransferCommandError('malformed-response', 'UNCONFIRMED_POSTING_COUNT', 'uncertain');
    this.#mutationRevision++; this.#knownDocument = Object.freeze({ version: result.version, status: result.status });
    const editor = this.#state.editor ?? Object.freeze({ mode: 'EXISTING' as const, transferId: result.transferId, phase: 'ready' as const, detail: null, draft: null, input: null, inputError: false, current: null, readError: null });
    if (!this.#state.editor) this.#stockBasis = 'RUNTIME_LEDGER';
    this.#publish({ ...this.#state, editor, write: Object.freeze({ phase: 'committed', command, result, receipt, recovery: receipt ? 'found' : 'unqueried', error: null }), stale: true, notice: '已保存，正在刷新最新单据…' });
  }
  #editableDraft(d: TransferDetailDto): TransferDraftDto | null { if (!this.allowsDocumentBasis(d) || d.document.header.status !== 'DRAFT') return null; try { return draftFromTransferDetail(d); } catch { return null; } }
  #clearExisting(): void { const m = this.#existing; this.#existing = null; this.#existingUnsubscribe?.(); this.#existingUnsubscribe = null; m?.dispose(); }
  #canReplace(): boolean { return this.#active() && !this.hasUnresolvedWrite && !this.hasDirtyDraft; }
  #active(): boolean { return this.#options.scope.active && !this.#state.disposed; }
  #current(gen: number, req: AbortController, ch: 'read' | 'write'): boolean { return this.#active() && gen === this.#generation && !req.signal.aborted && (ch === 'read' ? this.#read : this.#write) === req; }
  #detachRead(): void { this.#generation++; this.#read?.abort(); this.#read = null; }
  #access(e: TransferCommandError): void { if (!this.#active() || !['unauthenticated', 'forbidden'].includes(e.kind)) return; this.#options.scope.dispose(); try { this.#options.onAccessFailure(e); } catch {} }
  #notice(notice: string): void { if (this.#active()) this.#publish({ ...this.#state, notice }); }
  #publish(state: TransferCommandSnapshot): void { this.#state = Object.freeze(state); for (const l of [...this.#listeners]) try { l(); } catch {} }
}
