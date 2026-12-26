import { immutableClone } from '../../settings/maintenance-editor-core.ts';
import { isLegacyExchangeSale } from '../../current-form/sales-business-mode.ts';
import { effectiveOperationalRole, hasAnyStaffRole } from '../../../../../packages/domain/src/roles.ts';
import type { createCurrentFormHttpReader } from '../../current-form/http-reader.ts';
import type { ReadScope } from '../../loading/read-scope.ts';
import type { AuthenticationPrincipal } from '../../authentication/contracts.ts';
import type { SalesCommandDto, SalesCommandSnapshot, SalesCommandWorkspaceOptions, SalesFormPreparationProvider, SalesDraftDto } from './contracts.ts';
import { SalesCommandError } from './contracts.ts';
import { SalesCommandWorkspace } from './controller.ts';
import { compileSalesForm, salesFormInput, type SalesFormInput } from './form-model.ts';
import type { CurrentSalesReferenceItem } from '../../../../../packages/application/src/current-form-ports.ts';
import type { DocumentResponsibleStaffCapability } from '../../documents/responsible-capability.ts';

interface SalesEditorSnapshot {
  readonly command: SalesCommandSnapshot; readonly input: SalesFormInput | null;
  readonly errors: Readonly<Record<string, string>>; readonly preparing: boolean; readonly notice: string | null;
  readonly commitRevision: number;
  readonly viewOnly: boolean;
}
interface SalesEditorSessionOptions extends SalesCommandWorkspaceOptions {
  readonly responsibleStaff?: DocumentResponsibleStaffCapability;
  readonly principal: AuthenticationPrincipal; readonly preparation?: SalesFormPreparationProvider;
  readonly existingReader?: ReturnType<typeof createCurrentFormHttpReader>;
}
export class SalesEditorSession {
  get responsibleStaff(): DocumentResponsibleStaffCapability | undefined { return this.#options.responsibleStaff; }
  readonly responsibleAccessFailure = (kind: 'unauthenticated' | 'forbidden'): void => { this.#options.scope.dispose(); try { this.#options.onAccessFailure(new SalesCommandError(kind, kind === 'unauthenticated' ? 'UNAUTHENTICATED' : 'FORBIDDEN', 'read', kind === 'unauthenticated' ? 401 : 403)); } catch { /* identity already retired */ } };
  readonly commands: SalesCommandWorkspace;
  readonly #options: SalesEditorSessionOptions;
  readonly #listeners = new Set<() => void>();
  #state: SalesEditorSnapshot;
  #baseline: string | null = null;
  #preparing: AbortController | null = null;
  #sequence = 0;
  #committedOperation: string | null = null;
  #unsubscribe: () => void;
  constructor(options: SalesEditorSessionOptions) {
    if (!options.principal || options.principal.accountId !== options.scope.identity.accountId) throw new TypeError('Current sales principal must match its session scope.');
    this.#options = Object.freeze({ ...options, principal: Object.freeze({ ...options.principal }) });
    this.commands = new SalesCommandWorkspace(options);
    this.#state = Object.freeze({ command: this.commands.getSnapshot(), input: null, errors: Object.freeze({}), preparing: false, notice: null, commitRevision: 0, viewOnly: false });
    this.#unsubscribe = this.commands.subscribe(() => {
      const command = this.commands.getSnapshot();
      let commitRevision = this.#state.commitRevision;
      if (command.write.phase === 'committed' && command.write.result && command.write.result.operationId !== this.#committedOperation) {
        this.#committedOperation = command.write.result.operationId; commitRevision++;
      }
      if (command.disposed) { this.#sequence++; this.#preparing?.abort(); this.#preparing = null; this.#baseline = null; }
      this.#publish({ ...this.#state, command, commitRevision, ...(command.disposed ? { input: null, errors: Object.freeze({}), preparing: false, notice: null } : {}) });
    });
  }
  readonly getSnapshot = (): SalesEditorSnapshot => this.#state;
  readonly subscribe = (listener: () => void): (() => void) => { this.#listeners.add(listener); return () => { this.#listeners.delete(listener); }; };
  matchesIdentity(scope: ReadScope): boolean {
    const owner = this.#options.scope.identity, target = scope.identity;
    return !this.#state.command.disposed && this.#options.scope.active && scope.active && owner.accountId === target.accountId && owner.sessionRevision === target.sessionRevision && owner.permissionRevision === target.permissionRevision;
  }
  get canCreate(): boolean { return !!this.#options.preparation && !this.#state.command.disposed; }
  get hasDirtyDraft(): boolean {
    return this.#state.command.write.phase !== 'committed' && (this.commands.hasDirtyDraft || !!this.#state.input
      && (this.#state.command.editor?.mode === 'CREATE' || JSON.stringify(this.#state.input) !== this.#baseline));
  }
  canLeave(): boolean { return !this.#state.preparing && !this.hasDirtyDraft && this.commands.canLeave(); }
  get historicalHallReferenceReader() { return this.#state.command.editor?.detail?.stockBasis === 'CUTOFF_HISTORY' ? this.#options.existingReader : undefined; }
  applyHistoricalHallWarehouse(hall: CurrentSalesReferenceItem, warehouse: CurrentSalesReferenceItem): boolean {
    const editor = this.#state.command.editor;
    if (!this.editable || editor?.mode !== 'EXISTING' || editor.detail?.stockBasis !== 'CUTOFF_HISTORY' || !editor.draft || hall.hallId !== hall.id || warehouse.hallId !== hall.id) return false;
    return this.commands.replaceDraft({ ...editor.draft, header: { ...editor.draft.header, hallId: hall.id, warehouseId: warehouse.id } });
  }
  get editable(): boolean {
    return !this.#state.viewOnly && this.#canEdit();
  }
  #canEdit(): boolean {
    const { editor, write, stale, disposed } = this.#state.command;
    return !disposed && !this.#state.preparing && !!editor?.draft && editor.phase === 'ready' && !editor.current && !stale
      && !['submitting', 'checking', 'replaying', 'uncertain', 'committed'].includes(write.phase) && this.actionAllowed('SAVE');
  }
  get canBeginEditing(): boolean { return this.#state.viewOnly && this.#state.command.editor?.mode === 'EXISTING' && this.#canEdit(); }
  beginEditing(): boolean {
    if (!this.canBeginEditing) return false;
    this.#publish({ ...this.#state, viewOnly: false }); return true;
  }
  get canCancelEditing(): boolean {
    const { editor, write, stale, disposed } = this.#state.command;
    return !this.#state.viewOnly && !this.#state.preparing && !disposed && editor?.mode === 'EXISTING' && !!editor.detail && !!editor.draft
      && !editor.current && !stale && !this.commands.hasUnresolvedWrite && write.phase !== 'committed' && this.actionAllowed('SAVE');
  }
  async cancelEditing(discardEdits = false): Promise<boolean> {
    if (!this.canCancelEditing || this.hasDirtyDraft && !discardEdits) return false;
    const sequence = ++this.#sequence;
    this.#publish({ ...this.#state, preparing: true, notice: null });
    try {
      if (!await this.commands.readCurrent() || sequence !== this.#sequence || !this.#options.scope.active) return false;
      if (!this.adoptCurrent()) return false;
      this.#publish({ ...this.#state, viewOnly: true }); return true;
    } finally {
      if (sequence === this.#sequence && !this.#state.command.disposed) this.#publish({ ...this.#state, preparing: false });
    }
  }
  actionAllowed(action: SalesCommandDto['action']): boolean {
    const { editor, disposed } = this.#state.command, principal = this.#options.principal;
    const opRole = effectiveOperationalRole(principal);
    if (disposed || !editor || !(opRole === 'ADMIN' || opRole === 'WAREHOUSE' || opRole === 'SALESPERSON' || opRole === 'FINANCE')) return false;
    const header = editor.detail?.document.header ?? editor.draft?.header;
    if (!header || editor.detail && isLegacyExchangeSale(editor.detail.document)) return false;
    if (opRole === 'ADMIN' || opRole === 'WAREHOUSE') return true;
    if (hasAnyStaffRole(principal, 'FINANCE') && (action === 'APPROVE' || action === 'UNAPPROVE')) return Boolean(editor.detail);
    if (opRole !== 'SALESPERSON') return false;
    if (principal.hallId === null || header.hallId === null || action === 'UNAPPROVE') return false;
    if (editor.detail) {
      if (action === 'APPROVE') {
        return header.hallId === principal.hallId || editor.detail.document.header.createdByAccountId === principal.accountId;
      }
      return editor.detail.document.header.createdByAccountId === principal.accountId;
    }
    return action === 'SAVE';
  }
  async openExisting(salesId: string): Promise<boolean> {
    if (!this.canLeave()) return false;
    this.#publish({ ...this.#state, viewOnly: false });
    const sequence = ++this.#sequence, ok = await this.commands.openExisting(salesId);
    if (sequence !== this.#sequence || !this.#options.scope.active) return false;
    this.#adoptInput(); return ok;
  }
  openPreparedCreate(draft: SalesDraftDto): boolean {
    if (!this.canLeave()) return false;
    this.#sequence++;
    const ok = this.commands.openCreate(draft); if (ok) this.#adoptInput(); return ok;
  }
  async openCreate(): Promise<boolean> {
    if (!this.canLeave() || !this.#options.preparation) { this.#notice('新增尚缺当前授权资料、价格及编号准备，未创建单据。'); return false; }
    const sequence = ++this.#sequence, request = new AbortController(); this.#preparing = request;
    this.#publish({ ...this.#state, preparing: true, notice: null });
    try {
      const draft = await this.#options.preparation.prepareCreate(AbortSignal.any([request.signal, this.#options.scope.signal]));
      if (sequence !== this.#sequence || request.signal.aborted || !this.#options.scope.active) return false;
      const ok = this.commands.openCreate(draft); if (ok) this.#adoptInput(); return ok;
    } catch (error) {
      if (sequence !== this.#sequence || request.signal.aborted || !this.#options.scope.active) return false;
      if (error instanceof SalesCommandError && ['unauthenticated', 'forbidden'].includes(error.kind)) {
        this.#options.scope.dispose(); try { this.#options.onAccessFailure(error); } catch { /* Old facts already cleared. */ }
      } else this.#notice('当前新单资料准备失败，未创建单据，未发送业务命令。');
      return false;
    } finally {
      if (this.#preparing === request) { this.#preparing = null; this.#publish({ ...this.#state, preparing: false }); }
    }
  }
  updateInput(input: SalesFormInput): boolean {
    if (!this.editable) return false;
    this.#publish({ ...this.#state, input: immutableClone(input), errors: Object.freeze({}), notice: null }); return true;
  }
  async save(): Promise<boolean> {
    if (!this.editable || !this.#state.input) return false;
    const base = this.#state.command.editor!.draft!, result = compileSalesForm(base, this.#state.input);
    if (!result.ok) { this.#publish({ ...this.#state, errors: result.errors, notice: '请先修正表单里的错误项后再保存。' }); return false; }
    if (!this.commands.replaceDraft(result.draft)) return false;
    if (!this.commands.hasDirtyDraft) { this.#baseline = JSON.stringify(this.#state.input); this.#notice('业务内容未改变，无需保存。'); return false; }
    return this.commands.submit('SAVE');
  }
  submit(action: Exclude<SalesCommandDto['action'], 'SAVE'>, options?: { readonly confirmNegativeStock?: true }): Promise<boolean> {
    if (this.#state.preparing) return Promise.resolve(false);
    if (!this.actionAllowed(action)) {
      this.#notice(action === 'UNAPPROVE' ? '当前账号无权弃审该销货单。' : '当前账号无权执行该单据操作。');
      return Promise.resolve(false);
    }
    if (this.hasDirtyDraft) { this.#notice('请先保存当前修改，再执行审核或删除。'); return Promise.resolve(false); }
    return this.commands.submit(action, options);
  }
  adoptCurrent(discardEdits = false): boolean {
    if (this.hasDirtyDraft && !discardEdits) return false;
    const ok = this.commands.adoptCurrent(); if (ok) this.#adoptInput(); return ok;
  }
  discardEditor(discardEdits = false): boolean {
    if (this.hasDirtyDraft && !discardEdits) return false;
    const ok = this.commands.discardEditor(); if (ok) this.#adoptInput(); return ok;
  }
  suspend(): void {
    this.#sequence++; this.#preparing?.abort(); this.#preparing = null;
    this.commands.suspend(); this.#publish({ ...this.#state, preparing: false });
  }
  dispose(): void {
    this.#sequence++; this.#preparing?.abort(); this.#preparing = null;
    this.commands.dispose(); this.#unsubscribe(); this.#listeners.clear();
  }
  #adoptInput(): void {
    const draft = this.commands.getSnapshot().editor?.draft; const input = draft ? salesFormInput(draft) : null;
    this.#baseline = input ? JSON.stringify(input) : null;
    this.#publish({ ...this.#state, input, errors: Object.freeze({}), notice: null, viewOnly: false });
  }
  #notice(notice: string): void { if (!this.#state.command.disposed) this.#publish({ ...this.#state, notice }); }
  #publish(state: SalesEditorSnapshot): void { this.#state = Object.freeze(state); for (const listener of [...this.#listeners]) { try { listener(); } catch { /* One view cannot prevent session cleanup. */ } } }
}
