import type { CurrentFormProduct } from '../../../../packages/application/src/current-form-ports.ts';
import { ReadScope } from '../loading/read-scope.ts';
import { HttpQueryError } from '../transport/http-query.ts';
import type { createCurrentFormHttpReader } from './http-reader.ts';
import type { TransferDetailDto } from '../transfers/contracts.ts';
import type { TransferCommandWorkspace } from '../transfers/commands/controller.ts';
import type { TransferFormInput } from '../transfers/commands/contracts.ts';
import { frozenSnapshot } from '../transfers/commands/validation.ts';
import { TransferProposalSession, type TransferProposal } from './transfer-proposal.ts';

type Reader = ReturnType<typeof createCurrentFormHttpReader>;
export interface TransferExistingDocumentSnapshot { readonly phase: 'idle' | 'loading' | 'ready' | 'unavailable'; readonly proposal: TransferProposalSession | null; readonly preparing: boolean; readonly notice: string | null; readonly disposed: boolean }
export class TransferExistingDocumentSession {
  readonly owner: TransferCommandWorkspace; #original: TransferDetailDto | null;
  get original(): TransferDetailDto | null { return this.#original; }
  readonly #scope: ReadScope; readonly #reader: Reader;
  #input: TransferFormInput | null; #inputReference: TransferFormInput | null; readonly #initialDirty: boolean;
  readonly #listeners = new Set<() => void>(); #unsubscribe: (() => void) | null = null; #request: AbortController | null = null; #sequence = 0;
  #state: TransferExistingDocumentSnapshot = Object.freeze({ phase: 'idle', proposal: null, preparing: false, notice: null, disposed: false });
  constructor(options: { readonly owner: TransferCommandWorkspace; readonly scope: ReadScope; readonly reader: Reader; readonly original: TransferDetailDto; readonly input: TransferFormInput; readonly dirty: boolean }) {
    this.owner = options.owner; this.#original = options.original; this.#reader = options.reader; this.#input = frozenSnapshot(options.input); this.#inputReference = options.input; this.#initialDirty = options.dirty;
    this.#scope = new ReadScope(options.scope.identity, `${options.scope.routeInstanceId}:existing-transfer:${options.original.document.header.id}:${options.original.document.header.version}`, options.original.document.header.id, () => {});
    const abort = () => this.dispose(); options.scope.signal.addEventListener('abort', abort, { once: true }); this.#scope.signal.addEventListener('abort', () => options.scope.signal.removeEventListener('abort', abort), { once: true }); if (!options.scope.active) this.dispose();
  }
  readonly getSnapshot = (): TransferExistingDocumentSnapshot => this.#state;
  readonly subscribe = (listener: () => void) => { this.#listeners.add(listener); return () => { this.#listeners.delete(listener); }; };
  get hasDirtyDraft(): boolean { const state = this.#state.proposal?.getSnapshot(); return !this.#state.disposed && this.owner.getSnapshot().write.phase !== 'committed' && !!state && (state.dirty || !!state.replacement || !!state.pending.product || !!state.pending.query.trim() || Object.values(state.pending.quantities).some(raw => raw !== '')); }
  canLeave(): boolean { return this.owner.getSnapshot().write.phase === 'committed' || !this.#state.preparing && !this.hasDirtyDraft; }
  async initialize(): Promise<void> {
    if (this.#state.disposed || this.#state.phase !== 'idle' || !this.#input || !this.#original) return;
    const document = this.#original.document, input = this.#input;
    if (!(this.owner.ordinaryDocuments || this.#original.stockBasis === 'RUNTIME_LEDGER') || document.header.status !== 'DRAFT' || !document.lines.length || document.lines.length > 200 || new Set(document.lines.map(row => row.skuId)).size !== document.lines.length || Object.keys(input.quantities).length !== document.lines.length || document.lines.some(row => typeof input.quantities[row.id] !== 'string')) { this.#unavailable(); return; }
    const request = new AbortController(), sequence = ++this.#sequence; this.#request = request; this.#publish({ phase: 'loading' });
    try {
      const ids = document.lines.map(row => row.skuId), batch = await this.#reader.readSavedEditSkuBatch({ context: { kind: 'TRANSFER' }, skuIds: ids }, AbortSignal.any([request.signal, this.#scope.signal])), rows = batch.skus;
      if (!this.#current(sequence, request)) return;
      if (this.owner.getSnapshot().editor?.input !== this.#inputReference) { this.#unavailable(); return; }
      if (rows.length !== ids.length || rows.some((row, index) => row.id !== ids[index]) || new Set(rows.map(row => row.id)).size !== rows.length) throw new TypeError('Incomplete actual saved transfer SKU relation.');
      const header = document.header, names = this.#original.references;
      const groups = new Map(batch.products.flatMap(product => product.state === 'ELIGIBLE' ? [[product.productId, product.sizeGroupId] as const] : []));
      if (this.owner.getSnapshot().editor?.input !== this.#inputReference) { this.#unavailable(); return; }

      const draft: TransferProposal = { businessDate: input.businessDate, note: input.note, from: { id: header.fromWarehouseId, name: names.fromWarehouseName ?? '仓库名称未提供' }, to: { id: header.toWarehouseId, name: names.toWarehouseName ?? '仓库名称未提供' }, lines: document.lines.map((row, index) => { const sku = rows[index]!, sizeGroupId = groups.get(sku.productId), product: CurrentFormProduct = { ...(sizeGroupId ? { sizeGroupId } : {}), id: sku.productId, code: sku.productCode, name: sku.productName, retailPrice: null, minimumPriceAvailability: 'UNAVAILABLE' }; return { sku, product, quantity: input.quantities[row.id]!, existingLineId: row.id, sourceSnapshot: row.snapshot }; }) };
      const proposal = new TransferProposalSession(this.#scope, this.#reader, error => { if (error.kind === 'unauthenticated') this.owner.expireExistingIdentity(); });
      if (!proposal.initializeFromSaved(draft, this.#initialDirty)) { proposal.dispose(); this.#unavailable(); return; }
      let previous = proposal.getSnapshot();
      this.#unsubscribe = proposal.subscribe(() => { const current = proposal.getSnapshot(); if (current.disposed) { this.dispose(); return; } if (current.draft !== previous.draft || current.pending !== previous.pending || current.pendingRows !== previous.pendingRows || current.replacement !== previous.replacement) { previous = current; this.cancelPreparation(); } else this.#publish({}); });
      this.#publish({ phase: 'ready', proposal, notice: null });
    } catch (error) { if (!this.#current(sequence, request)) return; if (error instanceof HttpQueryError && error.kind === 'unauthenticated') this.owner.expireExistingIdentity(); else this.#unavailable(); }
    finally { if (this.#request === request) this.#request = null; }
  }
  cancelPreparation(): void { this.#sequence++; this.#request?.abort(); this.#request = null; if (!this.#state.disposed) this.#publish({ preparing: false, notice: null }); }
  async save(): Promise<boolean> {
    const proposal = this.#state.proposal;
    if (this.#state.disposed || this.#state.phase !== 'ready' || this.#state.preparing || !proposal || !this.owner.editableExistingProposal) return false;
    if (!this.hasDirtyDraft && !this.owner.hasDirtyDraft) { this.#publish({ notice: '内容未改变，无需保存。' }); return false; }
    if (!this.#original) return false;
    const { header, lines } = this.#original.document;
    const intent = proposal.saveProposal(header.id); if (!intent) return false;
    const originalIds = new Set(lines.map(row => row.id as string));
    if (intent.lines.some(row => row.existingLineId !== null && !originalIds.has(row.existingLineId))) { this.#publish({ notice: '原行关系已变化，输入已保留；未发送保存。' }); return false; }
    if (intent.businessDate === header.businessDate && (intent.note ?? '') === (header.note ?? '')
      && intent.fromWarehouseId === header.fromWarehouseId && intent.toWarehouseId === header.toWarehouseId
      && (intent.responsibleStaffId === undefined || intent.responsibleStaffId === (header.responsibleStaffId ?? null))
      && intent.lines.length === lines.length && intent.lines.every((row, i) => row.existingLineId === lines[i]!.id
        && row.skuId === lines[i]!.skuId && row.quantity === String(lines[i]!.quantity))) {
      proposal.markUnchanged(proposal.getSnapshot().draft);
      this.#publish({ notice: '内容未改变，无需保存。' });
      return false;
    }
    const captured = proposal.getSnapshot(), ownerInput = this.owner.getSnapshot().editor?.input, request = new AbortController(), sequence = ++this.#sequence; this.#request = request;
    this.#publish({ preparing: true, notice: null });
    try {
      return await this.owner.submitProposal({ ...intent, note: captured.draft.note === (header.note ?? '') ? header.note : intent.note }, () => this.#current(sequence, request)
        && this.owner.getSnapshot().editor?.input === ownerInput && this.owner.getSnapshot().editor?.detail === this.#original && proposal.getSnapshot().draft === captured.draft
        && proposal.getSnapshot().pending === captured.pending && proposal.getSnapshot().pendingRows === captured.pendingRows && proposal.getSnapshot().matrixQuantities === captured.matrixQuantities && proposal.getSnapshot().replacement === captured.replacement);
    } finally { if (this.#request === request) { this.#request = null; if (!this.#state.disposed) this.#publish({ preparing: false }); } }
  }
  #unavailable(): void { this.#publish({ phase: 'unavailable', notice: '原单实际规格缺失或原行不能唯一对应矩阵，保留原编辑页；不合并原行，新增和改选暂不可用。' }); }
  #current(sequence: number, request: AbortController): boolean { return !this.#state.disposed && this.#scope.active && sequence === this.#sequence && this.#request === request && !request.signal.aborted; }
  #publish(patch: Partial<TransferExistingDocumentSnapshot>): void { this.#state = Object.freeze({ ...this.#state, ...patch }); for (const listener of [...this.#listeners]) { try { listener(); } catch { /* owner cleanup still runs */ } } }
  dispose(): void { if (this.#state.disposed) return; this.#sequence++; this.#request?.abort(); this.#request = null; this.#unsubscribe?.(); this.#unsubscribe = null; this.#original = null; this.#input = null; this.#inputReference = null; const proposal = this.#state.proposal; this.#publish({ disposed: true, preparing: false, proposal: null, notice: null }); proposal?.dispose(); this.#scope.dispose(); this.#listeners.clear(); }
}
