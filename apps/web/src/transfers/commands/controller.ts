import { HttpQueryError } from '../../transport/http-query.ts';
import { TransferExistingDocumentSession } from '../../current-form/transfer-existing-document.ts';
import { entityId } from '../../../../../packages/domain/src/values.ts';
import { parseNativeTransferSaveProposal, type NativeTransferSaveProposal } from '../../../../../packages/application/src/native-transfer-preparation.ts';
import { transferDetailResponse } from '../response-validation.ts';
import type { TransferDetailDto } from '../contracts.ts';
import { TransferCommandError, type TransferCommandDto, type TransferCommandEditor, type TransferCommandReceiptDto, type TransferCommandResultDto,
  type TransferCommandSnapshot, type TransferCommandWorkspaceOptions, type TransferCommandWriteState, type TransferDraftDto, type TransferFormInput } from './contracts.ts';
import { draftFromTransferDetail, frozenSnapshot, validRequestKey, validTransferId, validateTransferCommand, validateTransferDraft, validateTransferReceipt, validateTransferResult, inputFromTransferDraft, draftFromTransferInput } from './validation.ts';

const idle = (): TransferCommandWriteState => Object.freeze({ phase: 'idle', command: null, result: null, receipt: null, recovery: 'unqueried', error: null });
const unresolved = (write: TransferCommandWriteState) => ['submitting', 'checking', 'replaying', 'uncertain'].includes(write.phase);
const busy = (write: TransferCommandWriteState) => ['submitting', 'checking', 'replaying'].includes(write.phase);
function safeReadError(error: unknown): TransferCommandError {
  if (error instanceof TransferCommandError) return error;
  if (error instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(error.kind)) return new TransferCommandError(error.kind as 'unauthenticated' | 'forbidden', error.code, 'read', error.status);
  return new TransferCommandError('server', 'DETAIL_READ_FAILED', 'read');
}

export class TransferCommandWorkspace {
  get responsibleStaff(): import('../../application/contracts.ts').DocumentResponsibleStaffCapability | undefined { return this.#options.responsibleStaff; }
  readonly responsibleAccessFailure = (kind: 'unauthenticated' | 'forbidden'): void => { this.#access(new TransferCommandError(kind, kind === 'unauthenticated' ? 'UNAUTHENTICATED' : 'FORBIDDEN', 'read', kind === 'unauthenticated' ? 401 : 403)); };
  readonly #options: TransferCommandWorkspaceOptions;
  readonly #listeners = new Set<() => void>();
  readonly #usedKeys = new Set<string>();
  #inputBaseline: string | null = null;
  #existing: TransferExistingDocumentSession | null = null; #existingUnsubscribe: (() => void) | null = null;
  #mutationRevision = 0;
  #state: TransferCommandSnapshot = Object.freeze({ editor: null, write: idle(), stale: false, disposed: false, notice: null });
  #baseline: string | null = null;
  #stockBasis: TransferDetailDto['stockBasis'] | null = null;
  #knownDocument: Pick<TransferCommandResultDto, 'version' | 'status'> | null = null;
  #generation = 0;
  #read: AbortController | null = null;
  #write: AbortController | null = null;
  #writeInvoked = false;
  readonly #abort = () => this.dispose();
  constructor(options: TransferCommandWorkspaceOptions) {
    if (!options?.scope?.active || typeof options.client?.execute !== 'function' || typeof options.client.receipt !== 'function'
      || typeof options.reader?.readDetail !== 'function' || typeof options.newRequestKey !== 'function' || typeof options.onAccessFailure !== 'function') throw new TypeError('Explicit current transfer command workspace dependencies are required.');
    this.#options = Object.freeze({ ...options }); options.scope.signal.addEventListener('abort', this.#abort, { once: true });
  }
  readonly getSnapshot = (): TransferCommandSnapshot => this.#state;
  readonly subscribe = (listener: () => void): (() => void) => { if (this.#state.disposed) return () => {}; this.#listeners.add(listener); return () => { this.#listeners.delete(listener); }; };
  get mutationRevision(): number { return this.#mutationRevision; }
  matchesIdentity(scope: import('../../loading/read-scope.ts').ReadScope): boolean {
    const owner = this.#options.scope.identity, target = scope.identity;
    return this.#active() && scope.active && owner.accountId === target.accountId && owner.sessionRevision === target.sessionRevision && owner.permissionRevision === target.permissionRevision;
  }
  get ordinaryDocuments(): boolean { return this.#options.documentListProfile === 'source-confirmed-ordinary-documents-v1'; }
  allowsDocumentBasis(detail: TransferDetailDto): boolean { return this.ordinaryDocuments || detail.stockBasis === 'RUNTIME_LEDGER'; }
  get hasUnresolvedWrite(): boolean { return unresolved(this.#state.write); }
  get #nativeDirty(): boolean {
    const editor = this.#state.editor;
    return !!editor?.draft && this.#state.write.phase !== 'committed' && (editor.mode === 'CREATE' || JSON.stringify(editor.draft) !== this.#baseline || JSON.stringify(editor.input) !== this.#inputBaseline);
  }
  get hasDirtyDraft(): boolean { return this.#nativeDirty || this.#existing?.hasDirtyDraft === true; }
  canLeave(): boolean { return !this.hasUnresolvedWrite && !this.hasDirtyDraft && this.#existing?.canLeave() !== false; }
  get canUseExistingProposal(): boolean { const editor = this.#state.editor; return !!this.#options.existingPreparation && !!this.#options.existingReader && this.#active() && editor?.mode === 'EXISTING' && !!editor.detail && !!editor.draft && !!editor.input && this.allowsDocumentBasis(editor.detail) && editor.detail.document.header.status === 'DRAFT'; }
  get editableExistingProposal(): boolean { const { editor, write, stale } = this.#state; return this.#active() && !!editor?.draft && !!editor.input && editor.phase === 'ready' && !editor.current && !stale && !unresolved(write) && write.phase !== 'committed' && !!editor.detail && this.allowsDocumentBasis(editor.detail) && editor.detail.document.header.status === 'DRAFT'; }
  get existingDocument(): TransferExistingDocumentSession | null { return this.#existing; }
  prepareExistingDocument(): TransferExistingDocumentSession | null {
    const editor = this.#state.editor;
    if (this.#existing && this.#existing.original === editor?.detail && !this.#existing.getSnapshot().disposed) return this.#existing;
    if (!this.canUseExistingProposal || !this.editableExistingProposal || !editor?.detail || !editor.input) return null;
    const dirty = this.hasDirtyDraft; this.#clearExisting(); const model = new TransferExistingDocumentSession({ owner: this, scope: this.#options.scope, reader: this.#options.existingReader!, preparation: this.#options.existingPreparation!, original: editor.detail, input: editor.input, dirty });
    this.#existing = model; this.#existingUnsubscribe = model.subscribe(() => { if (this.#existing === model && this.#active()) this.#publish({ ...this.#state }); }); return model;
  }
  expireExistingIdentity(): void { this.#access(new TransferCommandError('unauthenticated', 'UNAUTHENTICATED', 'read', 401)); }
  async applyExistingPrepared(model: TransferExistingDocumentSession, response: { readonly expectedVersion: number; readonly draft: TransferDraftDto }, originalInput: TransferFormInput | null, stillCurrent: () => boolean): Promise<boolean> {
    const editor = this.#state.editor;
    if (this.#existing !== model || !this.editableExistingProposal || !editor?.detail || editor.detail !== model.original || response.expectedVersion !== editor.detail.document.header.version || editor.input !== originalInput || !stillCurrent()) return false;
    if (!this.replaceDraft(response.draft) || !stillCurrent()) return false;
    if (!this.#nativeDirty) { if (stillCurrent()) model.markUnchanged(); this.#notice('内容未改变，无需保存。'); return false; }
    const preparedInput = this.#state.editor?.input, preparedDraft = this.#state.editor?.draft;
    return this.#submit('SAVE', () => this.#existing === model && stillCurrent() && this.#state.editor?.input === preparedInput && this.#state.editor?.draft === preparedDraft && this.#state.editor?.detail === model.original);
  }
  openCreate(value: TransferDraftDto): boolean {
    if (!this.#canReplace()) return false;
    let draft: TransferDraftDto; try { draft = validateTransferDraft(value); } catch { this.#notice('新单草稿不符合现有合同，未发送请求。'); return false; }
    this.#clearExisting(); this.#detachRead(); this.#baseline = null; this.#inputBaseline = null; this.#stockBasis = 'RUNTIME_LEDGER'; this.#knownDocument = null;
    this.#publish({ editor: Object.freeze({ mode: 'CREATE', transferId: draft.header.id, phase: 'ready', detail: null, draft, input: inputFromTransferDraft(draft), inputError: false, current: null, readError: null }), write: idle(), stale: false, disposed: false, notice: null }); return true;
  }
  async openExisting(transferId: string): Promise<boolean> {
    if (!validTransferId(transferId) || !this.#canReplace()) return false;
    this.#clearExisting(); this.#detachRead(); this.#baseline = null; this.#inputBaseline = null; this.#stockBasis = null; this.#knownDocument = null;
    this.#publish({ editor: Object.freeze({ mode: 'EXISTING', transferId, phase: 'ready', detail: null, draft: null, input: null, inputError: false, current: null, readError: null }), write: idle(), stale: false, disposed: false, notice: null });
    return this.#loadDetail(false);
  }
  replaceDraft(value: TransferDraftDto): boolean {
    const editor = this.#state.editor;
    if (!this.#active() || !editor || editor.phase !== 'ready' || this.hasUnresolvedWrite || this.#state.write.phase === 'committed' || editor.current
      || editor.detail && (!this.allowsDocumentBasis(editor.detail) || editor.detail.document.header.status !== 'DRAFT')) return false;
    let draft: TransferDraftDto; try { draft = validateTransferDraft(value, editor.detail ? { previous: draftFromTransferDetail(editor.detail) } : {}); } catch { this.#notice('草稿不符合现有合同，输入未提交。'); return false; }
    if (draft.header.id !== editor.transferId) return false;
    this.#publish({ ...this.#state, editor: Object.freeze({ ...editor, draft, input: inputFromTransferDraft(draft), inputError: false }), notice: null }); return true;
  }
  updateInput(input: TransferFormInput): boolean {
    const editor = this.#state.editor;
    if (!this.#active() || !editor?.draft || editor.phase !== 'ready' || this.hasUnresolvedWrite || this.#state.write.phase === 'committed' || editor.current || this.#state.stale) return false;
    let draft: TransferDraftDto;
    try { draft = draftFromTransferInput(editor.draft, input); }
    catch { this.#publish({ ...this.#state, editor: Object.freeze({ ...editor, input: frozenSnapshot(input), inputError: true }), notice: '请输入有效日期和正整数调拨数量，非法输入未发送。' }); return false; }
    this.#publish({ ...this.#state, editor: Object.freeze({ ...editor, draft, input: frozenSnapshot(input), inputError: false }), notice: null }); return true;
  }
  submit(action: TransferCommandDto['action'], options?: { readonly confirmNegativeStock?: true }): Promise<boolean> { return action === 'SAVE' && this.#existing?.getSnapshot().phase === 'ready' ? this.#existing.save() : this.#submit(action, undefined, options); }
  submitProposal(value: NativeTransferSaveProposal, beforeDispatch?: () => boolean): Promise<boolean> {
    const editor = this.#state.editor, header = editor?.detail?.document.header;
    if (!this.#active() || this.hasUnresolvedWrite || this.#state.write.phase === 'committed' || this.#state.stale || editor?.current || editor && editor.phase !== 'ready') return Promise.resolve(false);
    let proposal: NativeTransferSaveProposal;
    try { proposal = parseNativeTransferSaveProposal(value); }
    catch { this.#notice('部分商品规格或单据资料填写有误，已填内容已保留，未发送保存。'); return Promise.resolve(false); }
    if (proposal.transferId === null ? editor !== null : !editor || editor.mode !== 'EXISTING' || proposal.transferId !== editor.transferId || !header || header.status !== 'DRAFT' || !editor.detail || !this.allowsDocumentBasis(editor.detail) || header.version >= Number.MAX_SAFE_INTEGER) return Promise.resolve(false);
    let command: TransferCommandDto;
    try {
      const requestKey = this.#options.newRequestKey();
      if (!validRequestKey(requestKey) || this.#usedKeys.has(requestKey) || this.#usedKeys.size >= 1024) throw new Error();
      command = validateTransferCommand({ action: 'SAVE', requestKey, expectedVersion: header?.version ?? null, proposal });
      this.#usedKeys.add(requestKey);
    } catch { this.#notice('单据提交准备失败，本次尚未发送，请重试。'); return Promise.resolve(false); }
    return this.#send(command, false, beforeDispatch);
  }
  async #submit(action: TransferCommandDto['action'], beforeDispatch?: () => boolean, options?: { readonly confirmNegativeStock?: true }): Promise<boolean> {
    const editor = this.#state.editor;
    if (!this.#active() || !editor || editor.phase !== 'ready' || this.hasUnresolvedWrite || this.#state.write.phase === 'committed' || editor.current || this.#state.stale) return false;
    const detail = editor.detail, header = detail?.document.header;
    if (detail && !this.allowsDocumentBasis(detail)) { this.#notice('这是系统切换前的历史单据，暂不支持修改或弃审。'); return false; }
    if (header && header.version >= Number.MAX_SAFE_INTEGER) return false;
    if (action === 'SAVE') {
      if (!editor.draft || editor.inputError || header && header.status !== 'DRAFT' || editor.mode === 'EXISTING' && !header || editor.mode === 'EXISTING' && !this.hasDirtyDraft) return false;
    } else {
      if (!header || header.status !== (action === 'UNAPPROVE' ? 'APPROVED' : 'DRAFT')) return false;
      if (this.hasDirtyDraft) { this.#notice('请先保存修改，再执行审核或作废。'); return false; }

    }
    let command: TransferCommandDto;
    try {
      const requestKey = this.#options.newRequestKey();
      if (!validRequestKey(requestKey) || this.#usedKeys.has(requestKey) || this.#usedKeys.size >= 1024) throw new Error();
      command = validateTransferCommand(action === 'SAVE' ? { action, requestKey, expectedVersion: header?.version ?? null, draft: editor.draft! }
        : { action, requestKey, expectedVersion: header!.version, transferId: editor.transferId, ...(action === 'APPROVE' && options?.confirmNegativeStock ? { confirmNegativeStock: true as const } : {}) });
      this.#usedKeys.add(requestKey);
    } catch { this.#notice('单据提交准备失败，本次尚未发送，请重试。'); return false; }
    return this.#send(command, false, beforeDispatch);
  }
  async checkReceipt(): Promise<boolean> {
    const original = this.#state.write;
    if (!this.#active() || original.phase !== 'uncertain' || !original.command) return false;
    const generation = ++this.#generation, request = new AbortController(); this.#write = request;
    this.#publish({ ...this.#state, write: Object.freeze({ ...original, phase: 'checking', error: null }) });
    if (!this.#current(generation, request, 'write')) return false;
    try {
      const receipt = validateTransferReceipt(await this.#options.client.receipt(original.command, AbortSignal.any([this.#options.scope.signal, request.signal])), original.command);
      if (!this.#current(generation, request, 'write')) return false;
      this.#accept(receipt.result, original.command, receipt); return true;
    } catch (error) {
      if (!this.#current(generation, request, 'write')) return false;
      const safe = safeReadError(error); this.#access(safe); if (!this.#active()) return false;
      const absent = safe.kind === 'not-found' && safe.code === 'RECEIPT_NOT_FOUND';
      this.#publish({ ...this.#state, write: Object.freeze({ ...original, phase: 'uncertain', error: safe, recovery: absent ? 'absent' : 'failed' }),
        notice: absent ? '暂未查到保存结果，可能仍在处理中；请稍候再查，或确认未保存后再重发。' : '暂时无法确认是否已保存成功，请稍候再试。' }); return false;
    } finally { if (this.#write === request) this.#write = null; }
  }
  replayOriginal(): Promise<boolean> { const write = this.#state.write; return this.#active() && write.phase === 'uncertain' && write.command ? this.#send(write.command, true) : Promise.resolve(false); }
  cancelWaiting(): boolean {
    const write = this.#state.write;
    if (!busy(write)) return false;
    const uncertain = write.phase !== 'submitting' || this.#writeInvoked;
    this.#generation++; this.#write?.abort(); this.#write = null;
    this.#publish({ ...this.#state, write: Object.freeze({ ...write, phase: uncertain ? 'uncertain' : 'rejected', error: new TransferCommandError('aborted', 'WAIT_CANCELLED', uncertain ? 'uncertain' : 'not-sent') }),
      notice: uncertain ? '已停止等待，刚才的提交可能仍在后台完成；请先查一下结果，避免重复开单。' : '已取消本次提交。' }); return true;
  }
  readCurrent(): Promise<boolean> {
    return this.#active() && !this.hasUnresolvedWrite && (this.#state.editor?.mode === 'EXISTING' || this.#state.write.phase === 'committed') ? this.#loadDetail(true) : Promise.resolve(false);
  }
  readCommittedDetail(scope: import('../../loading/read-scope.ts').ReadScope, transferId: string, readDetail: TransferCommandWorkspaceOptions['reader']['readDetail']): Promise<boolean> {
    return this.matchesIdentity(scope) && (scope.entityId === null || scope.entityId === transferId)
      && this.#state.write.phase === 'committed' && this.#state.write.result?.transferId === transferId
      && this.#state.editor?.transferId === transferId && this.#state.editor.phase !== 'loading' ? this.#loadDetail(true, { scope, readDetail }) : Promise.resolve(false);
  }
  adoptCurrent(): boolean {
    const editor = this.#state.editor;
    if (!this.#active() || this.hasUnresolvedWrite || !editor?.current || editor.phase !== 'ready') return false;
    const current = editor.current; const draft = this.#editableDraft(current);
    this.#clearExisting();
    this.#baseline = draft ? JSON.stringify(draft) : null; this.#inputBaseline = draft ? JSON.stringify(inputFromTransferDraft(draft)) : null;
    this.#publish({ editor: Object.freeze({ ...editor, mode: 'EXISTING', detail: current, draft, input: draft ? inputFromTransferDraft(draft) : null, inputError: false, current: null }), write: idle(), stale: false, disposed: false,
      notice: '已加载最新单据内容。' }); return true;
  }
  discardEditor(): boolean {
    if (!this.#active() || this.hasUnresolvedWrite) return false;
    this.#clearExisting(); this.#detachRead(); this.#baseline = null; this.#inputBaseline = null; this.#stockBasis = null; this.#knownDocument = null;
    this.#publish({ editor: null, write: idle(), stale: false, disposed: false, notice: null }); return true;
  }
  suspend(): void {
    if (!this.#active()) return;
    this.#existing?.cancelPreparation();
    this.cancelWaiting(); this.#detachRead();
    const editor = this.#state.editor;
    if (editor?.phase === 'loading') this.#publish({ ...this.#state, editor: Object.freeze({ ...editor, phase: 'error', readError: new TransferCommandError('aborted', 'DETAIL_DETACHED', 'read') }) });
  }
  dispose(): void {
    if (this.#state.disposed) return;
    this.#clearExisting();
    this.#generation++; this.#read?.abort(); this.#write?.abort(); this.#read = null; this.#write = null; this.#baseline = null; this.#inputBaseline = null; this.#stockBasis = null; this.#knownDocument = null; this.#usedKeys.clear();
    this.#options.scope.signal.removeEventListener('abort', this.#abort);
    this.#publish({ editor: null, write: idle(), stale: false, disposed: true, notice: '身份或权限已改变，旧身份单据草稿已清除。' }); this.#listeners.clear();
  }
  async #loadDetail(preserve: boolean, view?: { scope: import('../../loading/read-scope.ts').ReadScope; readDetail: TransferCommandWorkspaceOptions['reader']['readDetail'] }): Promise<boolean> {
    const editor = this.#state.editor;
    if (!this.#active() || !editor || this.hasUnresolvedWrite) return false;
    const generation = ++this.#generation; this.#read?.abort(); const request = new AbortController(); this.#read = request;
    this.#publish({ ...this.#state, editor: Object.freeze({ ...editor, phase: 'loading', readError: null }) });
    if (!this.#current(generation, request, 'read')) return false;
    try {
      const parameters = { transferId: entityId('transfer', editor.transferId) };
      const scope = view?.scope ?? this.#options.scope;
      const read = { parameters, signal: AbortSignal.any([this.#options.scope.signal, scope.signal, request.signal]), identity: scope.identity,
        routeInstanceId: scope.routeInstanceId, entityId: editor.transferId };
      const value = await (view ? view.readDetail(read) : this.#options.reader.readDetail(read));
      if (!this.#current(generation, request, 'read')) return false;
      if (view && !this.matchesIdentity(view.scope)) throw new TransferCommandError('aborted', 'DETAIL_DETACHED', 'read');
      const detail = frozenSnapshot(transferDetailResponse(value, parameters, view && this.ordinaryDocuments ? true : undefined));
      if (this.#stockBasis !== null && detail.stockBasis !== this.#stockBasis) throw new TransferCommandError('malformed-response', 'CHANGED_STOCK_BASIS', 'read');
      const minimum = Math.max(editor.detail?.document.header.version ?? 0, editor.current?.document.header.version ?? 0, this.#state.write.result?.version ?? 0, this.#knownDocument?.version ?? 0);
      if (detail.document.header.version < minimum) throw new TransferCommandError('malformed-response', 'REGRESSING_VERSION', 'read');
      const header = detail.document.header, known = this.#knownDocument;
      if (known && (header.version === known.version && header.status !== known.status
        || known.status === 'VOID' && (header.status !== 'VOID' || header.version !== known.version))) throw new TransferCommandError('malformed-response', 'INCONSISTENT_DOCUMENT_STATE', 'read');
      this.#stockBasis = detail.stockBasis;
      this.#knownDocument = Object.freeze({ version: header.version, status: header.status });
      const draft = preserve ? editor.draft : this.#editableDraft(detail);
      if (!preserve) { this.#baseline = draft ? JSON.stringify(draft) : null; this.#inputBaseline = draft ? JSON.stringify(inputFromTransferDraft(draft)) : null; }
      this.#publish({ ...this.#state, editor: Object.freeze({ ...editor, phase: 'ready', detail: preserve ? editor.detail : detail, draft, input: preserve ? editor.input : draft ? inputFromTransferDraft(draft) : null, inputError: preserve ? editor.inputError : false, current: preserve ? detail : null, readError: null }), notice: preserve ? '已获取最新单据内容，请确认加载后再继续操作。' : !this.allowsDocumentBasis(detail) ? '历史单据尚未开放写入。' : null }); return true;
    } catch (error) {
      if (!this.#current(generation, request, 'read')) return false;
      const safe = view && !view.scope.active ? new TransferCommandError('aborted', 'DETAIL_DETACHED', 'read') : safeReadError(error);
      this.#access(safe); if (!this.#active()) return false;
      this.#publish({ ...this.#state, editor: Object.freeze({ ...editor, phase: 'error', readError: safe }) }); return false;
    } finally { if (this.#read === request) this.#read = null; }
  }
  async #send(command: TransferCommandDto, replay: boolean, beforeDispatch?: () => boolean): Promise<boolean> {
    if (!this.#active() || busy(this.#state.write)) return false;
    const generation = ++this.#generation, request = new AbortController(); this.#write = request; this.#writeInvoked = false;
    this.#publish({ ...this.#state, write: Object.freeze({ ...idle(), command, phase: replay ? 'replaying' : 'submitting' }), notice: null });
    try {
      await Promise.resolve(); if (!this.#current(generation, request, 'write')) return false;
      if (beforeDispatch) { let allowed = false; try { allowed = beforeDispatch() === true; } catch { /* deny before transport */ } if (!this.#current(generation, request, 'write')) return false; if (!allowed) { this.#publish({ ...this.#state, write: Object.freeze({ ...idle(), phase: 'rejected', command, error: new TransferCommandError('invalid-request', 'PROPOSAL_CHANGED_BEFORE_SUBMIT', 'not-sent') }), notice: '填写内容刚有变动，本次未发送保存，请重新点保存。' }); return false; } }
      this.#writeInvoked = true;
      const result = validateTransferResult(await this.#options.client.execute(command, AbortSignal.any([this.#options.scope.signal, request.signal])), command);
      if (!this.#current(generation, request, 'write')) return false;
      this.#accept(result, command, null); return true;
    } catch (error) {
      if (!this.#current(generation, request, 'write')) return false;
      const safe = error instanceof TransferCommandError ? error : new TransferCommandError('malformed-response', 'UNCONFIRMED_RESPONSE', 'uncertain');
      this.#access(safe); if (!this.#active()) return false;
      const uncertain = replay || !['not-sent', 'rejected'].includes(safe.outcome);
      this.#publish({ ...this.#state, write: Object.freeze({ ...this.#state.write, phase: uncertain ? 'uncertain' : 'rejected', error: safe }),
        notice: uncertain ? '网络响应较慢，正在自动确认保存结果，请稍候。' : ({ VERSION_CONFLICT: '这张调拨单刚被其他人改过，已保留您填的内容，请刷新后再保存。', SKU_UNAVAILABLE: '单据里有已停用或不可用的商品规格，请核对后重选。', WAREHOUSE_UNAVAILABLE: '所选调拨仓库已停用或不可用，请重新选择。', INVENTORY_NOT_READY: '仓库期初库存尚未就绪，暂时无法操作。', MISSING_POSTING_PROVENANCE: '这是系统切换前的历史调拨单，暂不支持取消审核。', INSUFFICIENT_STOCK: '调出仓库存不足，当前账号或营业厅不允许负库存审核。', NEGATIVE_STOCK_CONFIRMATION_REQUIRED: '审核后将产生负库存，请核对当前库存并二次确认后再审核。' } as Readonly<Record<string, string>>)[safe.code] ?? '本次操作未能完成，请检查单据信息后重试。' }); return false;
    } finally { if (this.#write === request) this.#write = null; }
  }
  #accept(result: TransferCommandResultDto, command: TransferCommandDto, receipt: TransferCommandReceiptDto | null): void {
    const count = this.#state.editor?.detail?.document.lines.length;
    if ((command.action === 'APPROVE' || command.action === 'UNAPPROVE') && count !== undefined && result.ledgerEntryIds.length !== count * 2) throw new TransferCommandError('malformed-response', 'UNCONFIRMED_POSTING_COUNT', 'uncertain');
    this.#mutationRevision++;
    this.#knownDocument = Object.freeze({ version: result.version, status: result.status });
    const editor = this.#state.editor ?? Object.freeze({ mode: 'EXISTING' as const, transferId: result.transferId, phase: 'ready' as const, detail: null, draft: null, input: null, inputError: false, current: null, readError: null });
    if (!this.#state.editor) this.#stockBasis = 'RUNTIME_LEDGER';
    this.#publish({ ...this.#state, editor, write: Object.freeze({ phase: 'committed', command, result, receipt, recovery: receipt ? 'found' : 'unqueried', error: null }), stale: true,
      notice: '已保存，正在刷新最新单据…' });
  }
  #editableDraft(detail: TransferDetailDto): TransferDraftDto | null { if (!this.allowsDocumentBasis(detail) || detail.document.header.status !== 'DRAFT') return null; try { return draftFromTransferDetail(detail); } catch { return null; } }
  #clearExisting(): void { const model = this.#existing; this.#existing = null; this.#existingUnsubscribe?.(); this.#existingUnsubscribe = null; model?.dispose(); }
  #canReplace(): boolean { return this.#active() && !this.hasUnresolvedWrite && !this.hasDirtyDraft; }
  #active(): boolean { return this.#options.scope.active && !this.#state.disposed; }
  #current(generation: number, request: AbortController, kind: 'read' | 'write'): boolean { return this.#active() && generation === this.#generation && !request.signal.aborted && (kind === 'read' ? this.#read : this.#write) === request; }
  #detachRead(): void { this.#generation++; this.#read?.abort(); this.#read = null; }
  #access(error: TransferCommandError): void {
    if (!this.#active() || !['unauthenticated', 'forbidden'].includes(error.kind)) return;
    this.#options.scope.dispose(); try { this.#options.onAccessFailure(error); } catch { /* Already cleared before host notification. */ }
  }
  #notice(notice: string): void { if (this.#active()) this.#publish({ ...this.#state, notice }); }
  #publish(state: TransferCommandSnapshot): void { this.#state = Object.freeze(state); for (const listener of [...this.#listeners]) { try { listener(); } catch { /* Consumer failure cannot prevent cleanup. */ } } }
}
