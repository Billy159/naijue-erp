import { ReadScope } from '../loading/index.ts';
import { deepFreeze as frozenSnapshot, HttpQueryError } from '../transport/index.ts';
import type { SalesEditorSession, SalesFormInput } from '../sales/commands/index.ts';
import { SalesProposalSession, type SalesProposal } from './sales-proposal.ts';
import type { CurrentFormProduct, CurrentSalesReferenceItem } from '../../../../packages/application/src/current-form-ports.ts';
import { entityId } from '../../../../packages/domain/src/index.ts';
import type { createCurrentFormHttpReader } from './shared.ts';
import type { SalesDetailDto } from '../sales/index.ts';
import type { TransferCommandWorkspace, TransferFormInput } from '../transfers/commands/index.ts';
import { TransferProposalSession, type TransferProposal } from './transfer-proposal.ts';
import type { TransferDetailDto } from '../transfers/index.ts';

const salesInputMoney = (minor: string): string => { const v = BigInt(minor), a = v < 0n ? -v : v; return `${v < 0n ? '-' : ''}${a / 100n}.${(a % 100n).toString().padStart(2, '0')}`; };

export interface SalesCreateSnapshot { readonly preparing: boolean; readonly notice: string | null; readonly disposed: boolean; readonly nativeHandoff: boolean }
export class SalesNewDocumentSession {
  readonly proposal: SalesProposalSession; readonly editor: SalesEditorSession;
  readonly #scope: ReadScope; readonly #listeners = new Set<() => void>(); #unsubscribe: () => void; #request: AbortController | null = null; #sequence = 0;
  #state: SalesCreateSnapshot = Object.freeze({ preparing: false, notice: null, disposed: false, nativeHandoff: false });
  constructor(o: { readonly scope: ReadScope; readonly proposal: SalesProposalSession; readonly editor: SalesEditorSession; readonly onAccessFailure?: (e: HttpQueryError) => void }) {
    if (!o.proposal.matchesIdentity(o.scope) || !o.editor.matchesIdentity(o.scope)) throw new TypeError('Sales preparation and commands must share identity.');
    this.proposal = o.proposal; this.editor = o.editor; this.#scope = o.scope;
    let prev = this.proposal.getSnapshot();
    this.#unsubscribe = this.proposal.subscribe(() => {
      const s = this.proposal.getSnapshot();
      if (s.disposed) this.dispose();
      else if (s.draft !== prev.draft || s.entries !== prev.entries || s.lineEdit !== prev.lineEdit) { prev = s; this.cancelPreparation(); }
    });
    this.#scope.signal.addEventListener('abort', this.dispose, { once: true });
  }
  readonly getSnapshot = (): SalesCreateSnapshot => this.#state;
  readonly subscribe = (fn: () => void) => { this.#listeners.add(fn); return () => { this.#listeners.delete(fn); }; };
  #publish(patch: Partial<SalesCreateSnapshot>) { this.#state = Object.freeze({ ...this.#state, ...patch }); for (const fn of [...this.#listeners]) try { fn(); } catch {} }
  cancelPreparation() { this.#sequence++; this.#request?.abort(); this.#request = null; if (!this.#state.disposed) this.#publish({ preparing: false, notice: null }); }
  async save(): Promise<boolean> {
    const cmd = this.editor.getSnapshot().command, retry = cmd.write.phase === 'rejected' && cmd.write.command?.action === 'SAVE' && (!cmd.editor || cmd.editor.mode === 'CREATE');
    if (this.#state.disposed || this.#state.preparing || !this.#scope.active || (!retry && (this.#state.nativeHandoff || cmd.editor || !this.editor.canLeave()))) return false;
    const intent = this.proposal.saveProposal(null); if (!intent) return false;
    if (retry && cmd.editor) { if (!this.editor.discardEditor(true)) return false; this.#publish({ nativeHandoff: false, notice: null }); }
    const cap = this.proposal.getSnapshot(), seq = ++this.#sequence, req = new AbortController(); this.#request = req; this.#publish({ preparing: true, notice: null });
    try {
      return await this.editor.commands.submitProposal(intent, () => !this.#state.disposed && this.#scope.active && !req.signal.aborted && seq === this.#sequence
        && this.proposal.getSnapshot().draft === cap.draft && this.proposal.getSnapshot().entries === cap.entries && this.proposal.getSnapshot().lineEdit === cap.lineEdit);
    } finally {
      if (this.#request === req) this.#request = null;
      if (!this.#request && !this.#state.disposed) {
        const c = this.editor.getSnapshot().command;
        this.#publish({ preparing: false, nativeHandoff: !!c.editor || this.editor.commands.hasUnresolvedWrite, notice: c.write.phase === 'rejected' ? c.notice : null });
      }
    }
  }
  readonly dispose = () => { if (this.#state.disposed) return; this.cancelPreparation(); this.#unsubscribe(); this.#scope.signal.removeEventListener('abort', this.dispose); this.#publish({ disposed: true, preparing: false, notice: null }); this.#listeners.clear(); };
}
type Reader = ReturnType<typeof createCurrentFormHttpReader>;
export interface SalesExistingDocumentSnapshot { readonly phase: 'idle' | 'loading' | 'ready' | 'unavailable'; readonly proposal: SalesProposalSession | null; readonly preparing: boolean; readonly notice: string | null; readonly disposed: boolean }
export class SalesExistingDocumentSession {
  readonly owner: SalesEditorSession; #original: SalesDetailDto | null;
  get original(): SalesDetailDto | null { return this.#original; }
  readonly #scope: ReadScope; readonly #reader: Reader; #initialInput: SalesFormInput | null; #inputRef: SalesFormInput | null; readonly #initialDirty: boolean;
  readonly #listeners = new Set<() => void>(); #unsub: (() => void) | null = null; #request: AbortController | null = null; #seq = 0;
  #state: SalesExistingDocumentSnapshot = Object.freeze({ phase: 'idle', proposal: null, preparing: false, notice: null, disposed: false });
  constructor(o: { readonly owner: SalesEditorSession; readonly scope: ReadScope; readonly reader: Reader; readonly original: SalesDetailDto; readonly input: SalesFormInput; readonly dirty: boolean }) {
    this.owner = o.owner; this.#original = o.original; this.#reader = o.reader; this.#initialInput = frozenSnapshot(o.input); this.#inputRef = o.input; this.#initialDirty = o.dirty;
    this.#scope = new ReadScope(o.scope.identity, `${o.scope.routeInstanceId}:existing-sales:${o.original.document.header.id}:${o.original.document.header.version}`, o.original.document.header.id, () => {});
    const abort = () => this.dispose(); o.scope.signal.addEventListener('abort', abort, { once: true });
    this.#scope.signal.addEventListener('abort', () => o.scope.signal.removeEventListener('abort', abort), { once: true });
    if (!o.scope.active) this.dispose();
  }
  readonly getSnapshot = () => this.#state;
  readonly subscribe = (fn: () => void) => { this.#listeners.add(fn); return () => { this.#listeners.delete(fn); }; };
  get hasDirtyDraft(): boolean { const s = this.#state.proposal?.getSnapshot(); return !this.#state.disposed && this.owner.getSnapshot().command.write.phase !== 'committed' && !!s && (s.dirty || !!s.lineEdit || Object.values(s.entries).flat().some(e => !!e.product || !!e.query.trim())); }
  canLeave(): boolean { return this.owner.getSnapshot().command.write.phase === 'committed' || (!this.#state.preparing && !this.hasDirtyDraft); }
  async initialize(): Promise<void> {
    if (this.#state.disposed || this.#state.phase !== 'idle' || !this.#initialInput || !this.#original) return;
    const input = this.#initialInput, doc = this.#original.document;
    if (doc.header.hallId === null || !(this.owner.commands.ordinaryDocuments || this.#original.stockBasis === 'RUNTIME_LEDGER') || doc.header.status !== 'DRAFT' || !input.lines.length || doc.lines.length > 200 || input.lines.length > 200 || input.settlements.length > 2000) { this.#unavailable(); return; }
    const origLines = new Map(doc.lines.map(l => [l.id as string, l])), origSettles = new Map(doc.settlements.map(r => [r.id as string, r]));
    if (new Set(input.lines.map(l => l.id)).size !== input.lines.length || input.lines.some(l => !origLines.has(l.id)) || input.settlements.some(r => !origSettles.has(r.id))) { this.#unavailable(); return; }
    const req = new AbortController(), seq = ++this.#seq; this.#request = req; this.#publish({ phase: 'loading' });
    try {
      const ids = [...new Set(input.lines.map(l => origLines.get(l.id)!.skuId))], batch = await this.#reader.readSavedEditSkuBatch({ context: { kind: 'SALES', hallId: doc.header.hallId }, skuIds: ids }, AbortSignal.any([req.signal, this.#scope.signal])), rows = batch.skus;
      if (!this.#current(seq, req)) return;
      if (this.owner.getSnapshot().input !== this.#inputRef) { this.#unavailable(); return; }
      if (rows.length !== ids.length || rows.some((r, i) => r.id !== ids[i])) throw new TypeError('Incomplete actual saved SKU relation.');
      const byId = new Map(rows.map(r => [r.id, r])), h = doc.header, names = this.#original.referenceNames, groups = new Map(batch.products.flatMap(p => p.state === 'ELIGIBLE' ? [[p.productId, p.sizeGroupId] as const] : []));
      const ref = (id: string, name: string | null, patch: Partial<CurrentSalesReferenceItem> = {}): CurrentSalesReferenceItem => ({ id, name: name ?? '未提供', code: null, hallId: null, hallName: null, paymentMethodId: null, paymentMethodName: null, ...patch });
      const draft: SalesProposal = {
        ...(this.#original.historicalSaleOrigin ? { historicalSaleOrigin: this.#original.historicalSaleOrigin } : {}),
        settlementFactsMissing: this.#original.stockBasis === 'CUTOFF_HISTORY' && doc.settlements.length === 0,
        businessType: h.businessType, businessDate: input.businessDate, note: input.note, orderDiscount: input.orderDiscount,
        hall: ref(h.hallId!, names.hallName, { hallId: h.hallId, hallName: names.hallName }), customer: ref(h.customerId, names.customerName),
        salesperson: h.salespersonId ? ref(h.salespersonId, names.salespersonName) : null, warehouse: ref(h.warehouseId, names.warehouseName),
        lines: input.lines.map(raw => {
          const orig = origLines.get(raw.id)!, sku = byId.get(orig.skuId);
          if (!sku || orig.isCurrent !== true) throw new TypeError('Invalid original line.');
          const sg = groups.get(sku.productId), product: CurrentFormProduct = { ...(sg ? { sizeGroupId: sg } : {}), id: sku.productId, code: sku.productCode, name: sku.productName, retailPrice: orig.referencePrice === null ? null : salesInputMoney(orig.referencePrice), minimumPriceAvailability: 'UNAVAILABLE' };
          return { key: raw.id, sku, product, sourceLine: { ...orig, isCurrent: true as const }, sourceSnapshot: orig.snapshot, quantity: raw.quantity, dealPrice: raw.dealPrice, pricingRule: raw.pricingRule, discount: raw.discount, isGift: raw.isGift, zeroConfirmed: raw.zeroConfirmed };
        }),
        settlements: input.settlements.map(raw => {
          const orig = origSettles.get(raw.id)!, sn = this.#original!.settlementNames.find(r => r.settlementId === orig.id), mid = orig.paymentMethodId === null ? null : entityId('paymentMethod', orig.paymentMethodId), mName = sn?.methodNameSnapshot ?? sn?.currentMethodName ?? null;
          return { key: raw.id, method: mid === null ? null : ref(mid, mName), account: ref(orig.paymentAccountId, sn?.accountNameSnapshot ?? sn?.currentAccountName ?? null, { paymentMethodId: mid, paymentMethodName: mName }), direction: raw.direction, amount: raw.amount };
        }),
      };
      const proposal = new SalesProposalSession(this.#scope, this.#reader, e => { if (e.kind === 'unauthenticated') this.owner.expireExistingIdentity(); });
      if (!proposal.initializeFromSaved(draft, this.#initialDirty)) throw new TypeError('Saved proposal initialization failed.');
      let prev = proposal.getSnapshot();
      this.#unsub = proposal.subscribe(() => { const cur = proposal.getSnapshot(); if (cur.disposed) { this.dispose(); return; } if (cur.draft !== prev.draft || cur.entries !== prev.entries || cur.lineEdit !== prev.lineEdit) { prev = cur; this.cancelPreparation(); } else this.#publish({}); });
      this.#publish({ phase: 'ready', proposal, notice: null });
    } catch (e) { if (!this.#current(seq, req)) return; if (e instanceof HttpQueryError && e.kind === 'unauthenticated') this.owner.expireExistingIdentity(); else this.#unavailable(); }
    finally { if (this.#request === req) this.#request = null; }
  }
  cancelPreparation() { this.#seq++; this.#request?.abort(); this.#request = null; if (!this.#state.disposed) this.#publish({ preparing: false, notice: null }); }
  async save(): Promise<boolean> {
    const proposal = this.#state.proposal;
    if (this.#state.disposed || this.#state.phase !== 'ready' || this.#state.preparing || !proposal || !this.owner.editable || !this.#original) return false;
    if (!this.hasDirtyDraft && !this.owner.commands.hasDirtyDraft) { this.#publish({ notice: '内容未改变，无需保存。' }); return false; }
    const intent = proposal.saveProposal(this.#original.document.header.id, new Set(this.#original.document.lines.map(r => r.id as string)), new Set(this.#original.document.settlements.map(r => r.id as string)));
    if (!intent) return false;
    const cap = proposal.getSnapshot(), ownerInput = this.owner.getSnapshot().input, req = new AbortController(), seq = ++this.#seq; this.#request = req; this.#publish({ preparing: true, notice: null });
    try {
      return await this.owner.commands.submitProposal({ ...intent, note: cap.draft.note === (this.#original.document.header.note ?? '') ? this.#original.document.header.note : intent.note }, () => this.#current(seq, req)
        && this.owner.getSnapshot().input === ownerInput && this.owner.getSnapshot().command.editor?.detail === this.#original && proposal.getSnapshot().draft === cap.draft && proposal.getSnapshot().entries === cap.entries && proposal.getSnapshot().lineEdit === cap.lineEdit);
    } finally { if (this.#request === req) { this.#request = null; if (!this.#state.disposed) this.#publish({ preparing: false }); } }
  }
  markUnchanged() { const p = this.#state.proposal; if (p) p.markUnchanged(p.getSnapshot().draft); this.#publish({ notice: '内容未改变，无需保存。' }); }
  #unavailable() { this.#publish({ phase: 'unavailable', notice: '原单实际规格或保存资料未完整读到，保留原编辑页；新增和改选暂不可用。' }); }
  #current(seq: number, req: AbortController) { return !this.#state.disposed && this.#scope.active && seq === this.#seq && this.#request === req && !req.signal.aborted; }
  #publish(patch: Partial<SalesExistingDocumentSnapshot>) { this.#state = Object.freeze({ ...this.#state, ...patch }); for (const fn of [...this.#listeners]) try { fn(); } catch {} }
  dispose() { if (this.#state.disposed) return; this.#seq++; this.#request?.abort(); this.#request = null; this.#unsub?.(); this.#unsub = null; this.#original = null; this.#initialInput = null; this.#inputRef = null; const p = this.#state.proposal; this.#publish({ disposed: true, preparing: false, proposal: null, notice: null }); p?.dispose(); this.#scope.dispose(); this.#listeners.clear(); }
}
export interface TransferCreateSnapshot { readonly preparing: boolean; readonly notice: string | null; readonly disposed: boolean; readonly nativeHandoff: boolean }
export class TransferNewDocumentSession {
  readonly proposal: TransferProposalSession; readonly workspace: TransferCommandWorkspace;
  readonly #scope: ReadScope; readonly #listeners = new Set<() => void>(); #unsubscribe: () => void; #request: AbortController | null = null; #sequence = 0;
  #state: TransferCreateSnapshot = Object.freeze({ preparing: false, notice: null, disposed: false, nativeHandoff: false });
  constructor(o: { readonly proposal: TransferProposalSession; readonly workspace: TransferCommandWorkspace; readonly scope: ReadScope; readonly onAccessFailure?: (e: HttpQueryError) => void }) {
    if (!o.workspace.matchesIdentity(o.scope) || !o.proposal.matchesIdentity(o.scope)) throw new TypeError('Preparation and commands must share current identity.');
    this.proposal = o.proposal; this.workspace = o.workspace; this.#scope = o.scope;
    let prev = this.proposal.getSnapshot();
    this.#unsubscribe = this.proposal.subscribe(() => {
      const s = this.proposal.getSnapshot();
      if (s.disposed) this.dispose();
      else if (s.draft !== prev.draft || s.pending !== prev.pending || s.replacement !== prev.replacement) { prev = s; this.cancelPreparation(); }
    });
    this.#scope.signal.addEventListener('abort', this.dispose, { once: true });
  }
  readonly getSnapshot = (): TransferCreateSnapshot => this.#state;
  readonly subscribe = (fn: () => void) => { this.#listeners.add(fn); return () => { this.#listeners.delete(fn); }; };
  #publish(patch: Partial<TransferCreateSnapshot>) { this.#state = Object.freeze({ ...this.#state, ...patch }); for (const fn of [...this.#listeners]) try { fn(); } catch {} }
  cancelPreparation() { this.#sequence++; this.#request?.abort(); this.#request = null; if (!this.#state.disposed) this.#publish({ preparing: false, notice: null }); }
  async save(): Promise<boolean> {
    const cmd = this.workspace.getSnapshot(), retry = cmd.write.phase === 'rejected' && cmd.write.command?.action === 'SAVE' && (!cmd.editor || cmd.editor.mode === 'CREATE');
    if (this.#state.disposed || this.#state.preparing || !this.#scope.active || (!retry && (this.#state.nativeHandoff || cmd.editor || !this.workspace.canLeave()))) return false;
    const intent = this.proposal.saveProposal(null); if (!intent) return false;
    if (retry && cmd.editor) { if (!this.workspace.discardEditor()) return false; this.#publish({ nativeHandoff: false, notice: null }); }
    const cap = this.proposal.getSnapshot(), seq = ++this.#sequence, req = new AbortController(); this.#request = req; this.#publish({ preparing: true, notice: null });
    try {
      return await this.workspace.submitProposal(intent, () => !this.#state.disposed && this.#scope.active && !req.signal.aborted && seq === this.#sequence
        && this.proposal.getSnapshot().draft === cap.draft && this.proposal.getSnapshot().pending === cap.pending && this.proposal.getSnapshot().matrixQuantities === cap.matrixQuantities && this.proposal.getSnapshot().replacement === cap.replacement);
    } finally {
      if (this.#request === req) this.#request = null;
      if (!this.#request && !this.#state.disposed) {
        const w = this.workspace.getSnapshot();
        this.#publish({ preparing: false, nativeHandoff: !!w.editor || this.workspace.hasUnresolvedWrite, notice: w.write.phase === 'rejected' ? w.notice : null });
      }
    }
  }
  readonly dispose = () => { if (this.#state.disposed) return; this.cancelPreparation(); this.#unsubscribe(); this.#scope.signal.removeEventListener('abort', this.dispose); this.#publish({ disposed: true, preparing: false, notice: null }); this.#listeners.clear(); };
}
type TransferDocReader = ReturnType<typeof createCurrentFormHttpReader>;
export interface TransferExistingDocumentSnapshot { readonly phase: 'idle' | 'loading' | 'ready' | 'unavailable'; readonly proposal: TransferProposalSession | null; readonly preparing: boolean; readonly notice: string | null; readonly disposed: boolean }
export class TransferExistingDocumentSession {
  readonly owner: TransferCommandWorkspace; #original: TransferDetailDto | null;
  get original(): TransferDetailDto | null { return this.#original; }
  readonly #scope: ReadScope; readonly #reader: TransferDocReader; #input: TransferFormInput | null; #inputRef: TransferFormInput | null; readonly #initialDirty: boolean;
  readonly #listeners = new Set<() => void>(); #unsub: (() => void) | null = null; #request: AbortController | null = null; #seq = 0;
  #state: TransferExistingDocumentSnapshot = Object.freeze({ phase: 'idle', proposal: null, preparing: false, notice: null, disposed: false });
  constructor(o: { readonly owner: TransferCommandWorkspace; readonly scope: ReadScope; readonly reader: TransferDocReader; readonly original: TransferDetailDto; readonly input: TransferFormInput; readonly dirty: boolean }) {
    this.owner = o.owner; this.#original = o.original; this.#reader = o.reader; this.#input = frozenSnapshot(o.input); this.#inputRef = o.input; this.#initialDirty = o.dirty;
    this.#scope = new ReadScope(o.scope.identity, `${o.scope.routeInstanceId}:existing-transfer:${o.original.document.header.id}:${o.original.document.header.version}`, o.original.document.header.id, () => {});
    const abort = () => this.dispose(); o.scope.signal.addEventListener('abort', abort, { once: true }); this.#scope.signal.addEventListener('abort', () => o.scope.signal.removeEventListener('abort', abort), { once: true });
    if (!o.scope.active) this.dispose();
  }
  readonly getSnapshot = () => this.#state;
  readonly subscribe = (fn: () => void) => { this.#listeners.add(fn); return () => { this.#listeners.delete(fn); }; };
  get hasDirtyDraft(): boolean { const s = this.#state.proposal?.getSnapshot(); return !this.#state.disposed && this.owner.getSnapshot().write.phase !== 'committed' && !!s && (s.dirty || !!s.replacement || !!s.pending.product || !!s.pending.query.trim() || Object.values(s.pending.quantities).some(r => r !== '')); }
  canLeave(): boolean { return this.owner.getSnapshot().write.phase === 'committed' || (!this.#state.preparing && !this.hasDirtyDraft); }
  async initialize(): Promise<void> {
    if (this.#state.disposed || this.#state.phase !== 'idle' || !this.#input || !this.#original) return;
    const doc = this.#original.document, input = this.#input;
    if (!(this.owner.ordinaryDocuments || this.#original.stockBasis === 'RUNTIME_LEDGER') || doc.header.status !== 'DRAFT' || !doc.lines.length || doc.lines.length > 200 || new Set(doc.lines.map(r => r.skuId)).size !== doc.lines.length || Object.keys(input.quantities).length !== doc.lines.length || doc.lines.some(r => typeof input.quantities[r.id] !== 'string')) { this.#unavailable(); return; }
    const req = new AbortController(), seq = ++this.#seq; this.#request = req; this.#publish({ phase: 'loading' });
    try {
      const ids = doc.lines.map(r => r.skuId), batch = await this.#reader.readSavedEditSkuBatch({ context: { kind: 'TRANSFER' }, skuIds: ids }, AbortSignal.any([req.signal, this.#scope.signal])), rows = batch.skus;
      if (!this.#current(seq, req)) return;
      if (this.owner.getSnapshot().editor?.input !== this.#inputRef) { this.#unavailable(); return; }
      if (rows.length !== ids.length || rows.some((r, i) => r.id !== ids[i])) throw new TypeError('Incomplete actual saved transfer SKU relation.');
      const h = doc.header, names = this.#original.references, groups = new Map(batch.products.flatMap(p => p.state === 'ELIGIBLE' ? [[p.productId, p.sizeGroupId] as const] : []));
      const draft: TransferProposal = {
        businessDate: input.businessDate, note: input.note, from: { id: h.fromWarehouseId, name: names.fromWarehouseName ?? '仓库名称未提供' }, to: { id: h.toWarehouseId, name: names.toWarehouseName ?? '仓库名称未提供' },
        lines: doc.lines.map((r, i) => { const sku = rows[i]!, sg = groups.get(sku.productId), product: CurrentFormProduct = { ...(sg ? { sizeGroupId: sg } : {}), id: sku.productId, code: sku.productCode, name: sku.productName, retailPrice: null, minimumPriceAvailability: 'UNAVAILABLE' }; return { sku, product, quantity: input.quantities[r.id]!, existingLineId: r.id, sourceSnapshot: r.snapshot }; }),
      };
      const proposal = new TransferProposalSession(this.#scope, this.#reader, e => { if (e.kind === 'unauthenticated') this.owner.expireExistingIdentity(); });
      if (!proposal.initializeFromSaved(draft, this.#initialDirty)) { proposal.dispose(); this.#unavailable(); return; }
      let prev = proposal.getSnapshot();
      this.#unsub = proposal.subscribe(() => { const cur = proposal.getSnapshot(); if (cur.disposed) { this.dispose(); return; } if (cur.draft !== prev.draft || cur.pending !== prev.pending || cur.replacement !== prev.replacement) { prev = cur; this.cancelPreparation(); } else this.#publish({}); });
      this.#publish({ phase: 'ready', proposal, notice: null });
    } catch (e) { if (!this.#current(seq, req)) return; if (e instanceof HttpQueryError && e.kind === 'unauthenticated') this.owner.expireExistingIdentity(); else this.#unavailable(); }
    finally { if (this.#request === req) this.#request = null; }
  }
  cancelPreparation() { this.#seq++; this.#request?.abort(); this.#request = null; if (!this.#state.disposed) this.#publish({ preparing: false, notice: null }); }
  async save(): Promise<boolean> {
    const proposal = this.#state.proposal;
    if (this.#state.disposed || this.#state.phase !== 'ready' || this.#state.preparing || !proposal || !this.owner.editableExistingProposal || !this.#original) return false;
    if (!this.hasDirtyDraft && !this.owner.hasDirtyDraft) { this.#publish({ notice: '内容未改变，无需保存。' }); return false; }
    const intent = proposal.saveProposal(this.#original.document.header.id); if (!intent) return false;
    const origIds = new Set(this.#original.document.lines.map(r => r.id as string));
    if (intent.lines.some(r => r.existingLineId !== null && !origIds.has(r.existingLineId))) { this.#publish({ notice: '原行关系已变化，输入已保留；未发送保存。' }); return false; }
    const cap = proposal.getSnapshot(), ownerInput = this.owner.getSnapshot().editor?.input, req = new AbortController(), seq = ++this.#seq; this.#request = req; this.#publish({ preparing: true, notice: null });
    try {
      return await this.owner.submitProposal({ ...intent, note: cap.draft.note === (this.#original.document.header.note ?? '') ? this.#original.document.header.note : intent.note }, () => this.#current(seq, req)
        && this.owner.getSnapshot().editor?.input === ownerInput && this.owner.getSnapshot().editor?.detail === this.#original && proposal.getSnapshot().draft === cap.draft && proposal.getSnapshot().pending === cap.pending && proposal.getSnapshot().matrixQuantities === cap.matrixQuantities && proposal.getSnapshot().replacement === cap.replacement);
    } finally { if (this.#request === req) { this.#request = null; if (!this.#state.disposed) this.#publish({ preparing: false }); } }
  }
  markUnchanged() { const p = this.#state.proposal; if (p) p.markUnchanged(p.getSnapshot().draft); this.#publish({ notice: '内容未改变，无需保存。' }); }
  #unavailable() { this.#publish({ phase: 'unavailable', notice: '原单实际规格缺失或原行不能唯一对应矩阵，保留原编辑页；不合并原行，新增和改选暂不可用。' }); }
  #current(seq: number, req: AbortController) { return !this.#state.disposed && this.#scope.active && seq === this.#seq && this.#request === req && !req.signal.aborted; }
  #publish(patch: Partial<TransferExistingDocumentSnapshot>) { this.#state = Object.freeze({ ...this.#state, ...patch }); for (const fn of [...this.#listeners]) try { fn(); } catch {} }
  dispose() { if (this.#state.disposed) return; this.#seq++; this.#request?.abort(); this.#request = null; this.#unsub?.(); this.#unsub = null; this.#original = null; this.#input = null; this.#inputRef = null; const p = this.#state.proposal; this.#publish({ disposed: true, preparing: false, proposal: null, notice: null }); p?.dispose(); this.#scope.dispose(); this.#listeners.clear(); }
}
