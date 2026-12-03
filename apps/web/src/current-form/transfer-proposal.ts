import { defaultDocumentFit, standardDocumentFitSkus, type DocumentFitSku } from './document-fit-default.ts';
import { BoundedReadPool,readCompleteSkuPages } from '../loading/bounded-read-pool.ts';
import type { DictionaryListQuery, DictionarySizeGroup } from '../../../../packages/application/src/dictionary-read-ports.ts';
import { DOCUMENT_PREPARE_MAX_LINES, DOCUMENT_PREPARE_MAX_NOTE_LENGTH } from '../../../../packages/application/src/document-payload-budget.ts';
import type { CurrentFormPage, CurrentFormProduct, CurrentFormSku, CurrentTransferWarehouse } from '../../../../packages/application/src/current-form-ports.ts';
import { businessDate, entityId, quantity } from '../../../../packages/domain/src/values.ts';
import type { ReadScope } from '../loading/read-scope.ts';
import { HttpQueryError } from '../transport/http-query.ts';
import type { createCurrentFormHttpReader } from './http-reader.ts';
import { currentBusinessDate } from './business-date.ts';
import { DocumentScanController } from '../components/document-scan-controller.ts';
import type { TransferDraftDto } from '../transfers/commands/contracts.ts';
import { parseNativeTransferSaveProposal, type NativeTransferSaveProposal } from '../../../../packages/application/src/native-transfer-preparation.ts';

export type TransferProposalReader = Pick<ReturnType<typeof createCurrentFormHttpReader>, 'readTransferWarehouses' | 'readProducts' | 'readProductSkus'>
  & Partial<Pick<ReturnType<typeof createCurrentFormHttpReader>, 'readBarcode' | 'readSizeGroups' | 'readFits'>>;
export type TransferProposalPicker = 'FROM' | 'TO' | 'PRODUCT' | 'SKU';
type Candidate = CurrentTransferWarehouse | CurrentFormProduct | CurrentFormSku;
interface TransferProposalLineFields { readonly quantity: string; readonly product?: CurrentFormProduct; readonly existingLineId?: string }
export type TransferProposalLine = TransferProposalLineFields & (
  { readonly sku: CurrentFormSku; readonly specification?: never; readonly sourceSnapshot?: TransferDraftDto['lines'][number]['snapshot'] }
  | { readonly sku: null; readonly product: CurrentFormProduct; readonly specification: { readonly color: { readonly id: string; readonly name: string }; readonly fit: { readonly id: string; readonly name: string }; readonly size: { readonly id: string; readonly name: string }; readonly sizeGroup: { readonly id: string; readonly name: string } }; readonly sourceSnapshot?: never }
);
export function transferProposalLineIdentity(line: TransferProposalLine): { readonly [K in 'productId' | 'productCode' | 'productName' | 'colorId' | 'colorName' | 'fitId' | 'fitName' | 'sizeId' | 'sizeName' | 'sizeGroupId']: string } {
  if (line.sku) return line.sku;
  const { product, specification: spec } = line;
  return { productId: product.id, productCode: product.code, productName: product.name, colorId: spec.color.id, colorName: spec.color.name, fitId: spec.fit.id, fitName: spec.fit.name, sizeId: spec.size.id, sizeName: spec.size.name, sizeGroupId: spec.sizeGroup.id };
}
const lineCoordinate = (line: TransferProposalLine) => { const item = transferProposalLineIdentity(line); return JSON.stringify([item.productId, item.colorId, item.fitId, item.sizeId]); };
export type TransferWarehouseSelection = Pick<CurrentTransferWarehouse, 'id' | 'name'>;
export function transferProposalRowKey(sku: { readonly productId: string; readonly colorId: string; readonly fitId: string; readonly sizeGroupId: string }): string { return JSON.stringify([sku.productId, sku.colorId, sku.fitId, sku.sizeGroupId]); }
export interface TransferPendingEntry {
  readonly query: string; readonly product: CurrentFormProduct | null;
  readonly color: { readonly id: string; readonly name: string } | null; readonly fit: { readonly id: string; readonly name: string } | null;
  readonly defaultFit?: NonNullable<TransferPendingEntry['fit']> | null;
  readonly defaultFitSkus?: readonly DocumentFitSku[];
  readonly skus: readonly CurrentFormSku[]; readonly page: number; readonly exactTotal: bigint | null;
  readonly sizeQuantities: Readonly<Record<string, string>>;
  readonly phase: 'idle' | 'loading' | 'ready' | 'error'; readonly quantities: Readonly<Record<string, string>>;
  readonly userEdited: boolean; readonly unmapped: readonly { readonly skuId: string | null; readonly sizeName: string; readonly quantity: string }[];
}
const emptyPending = (): TransferPendingEntry => ({ query: '', product: null, color: null, fit: null, skus: [], page: 1, exactTotal: null, phase: 'idle', quantities: {}, sizeQuantities: {}, userEdited: false, unmapped: [] });
export interface TransferProposal {
  readonly responsible?: { readonly id: string; readonly name: string } | null;
  readonly businessDate: string; readonly note: string;
  readonly from: TransferWarehouseSelection | null; readonly to: TransferWarehouseSelection | null;
  readonly lines: readonly TransferProposalLine[];
}
export interface TransferProposalSnapshot {
  readonly draft: TransferProposal; readonly dirty: boolean; readonly disposed: boolean;
  readonly errors: readonly string[]; readonly notice: string | null;
  readonly matrixQuantities: Readonly<Record<string, { readonly rowKey: string; readonly product: CurrentFormProduct; readonly colorId: string; readonly fitId: string; readonly sizeId: string; readonly sizeName: string; readonly quantity: string }>>;
  readonly pending: TransferPendingEntry;
  readonly replacement: { readonly key: string; readonly originals: readonly TransferProposalLine[]; readonly previousPending: TransferPendingEntry } | null;
  readonly appendRequest: { readonly kind: 'entry' | 'replace'; readonly quantity: string } | null;
  readonly entry: { readonly product: CurrentFormProduct; readonly skus: readonly CurrentFormSku[]; readonly page: number; readonly exactTotal: bigint } | null;
  readonly picker: { readonly kind: TransferProposalPicker; readonly search: string; readonly page: number;
    readonly product: CurrentFormProduct | null; readonly phase: 'loading' | 'ready' | 'error';
    readonly result: CurrentFormPage<Candidate> | null; readonly appendingCandidates?: true } | null;
}
const empty = (): TransferProposal => ({ businessDate: currentBusinessDate(), note: '', from: null, to: null, lines: [] });
function freeze<T>(value: T): T {
  if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); } return value;
}
const candidateReadFailure = '候选读取失败，未改变草稿。可明确重试。';

export class TransferProposalSession {
  readonly #skuPool=new BoundedReadPool();
  readonly #scope: ReadScope; readonly #reader: TransferProposalReader; readonly #onAccessFailure: ((error: HttpQueryError) => void) | undefined;
  readonly #listeners = new Set<() => void>();
  #request: AbortController | null = null; #sequence = 0; #revision = 0;
  #seeded = false;
  #responsibleDefaultClosed = false;
  readonly #savedLines = new Map<string, { readonly skuId: string; readonly snapshot: TransferDraftDto['lines'][number]['snapshot'] }>();
  readonly #sizeGroups = new Map<string, DictionarySizeGroup>();
  #skuRead: AbortController | null = null; #skuSequence = 0;
  #appendBasis: { draft: TransferProposal; pending: TransferPendingEntry; replacement: TransferProposalSnapshot['replacement']; matrixQuantities: TransferProposalSnapshot['matrixQuantities'] } | null = null;
  #state: TransferProposalSnapshot = freeze({ draft: empty(), dirty: false, disposed: false, errors: [], notice: null, picker: null, entry: null, matrixQuantities: {}, pending: emptyPending(), replacement: null, appendRequest: null });
  constructor(scope: ReadScope, reader: TransferProposalReader, onAccessFailure?: (error: HttpQueryError) => void) {
    this.#scope = scope; this.#reader = reader; this.#onAccessFailure = onAccessFailure;
    scope.signal.addEventListener('abort', this.dispose, { once: true });
    if (!scope.active) this.dispose();
  }
  readonly getSnapshot = (): TransferProposalSnapshot => this.#state;
  readonly subscribe = (listener: () => void): (() => void) => { this.#listeners.add(listener); return () => { this.#listeners.delete(listener); }; };
  get canReadSizeGroups(): boolean { return !!this.#reader.readSizeGroups; }
  async readSizeGroups(parameters: DictionaryListQuery, signal: AbortSignal) {
    if (!this.#reader.readSizeGroups) throw new TypeError('Current product group read is unavailable.');
    const page = await this.#reader.readSizeGroups(parameters, signal);
    if (!signal.aborted && !this.#state.disposed && this.#scope.active) {
      for (const group of page.items) this.#sizeGroups.set(group.id, freeze(structuredClone(group)));
      if (this.#state.replacement && !this.#state.pending.userEdited) this.#publish({ pending: this.#mapReplacement(this.#state.pending) });
    }
    return page;
  }
  matchesIdentity(scope: ReadScope): boolean {
    const owner = this.#scope.identity, target = scope.identity;
    return !this.#state.disposed && this.#scope.active && scope.active && owner.accountId === target.accountId
      && owner.sessionRevision === target.sessionRevision && owner.permissionRevision === target.permissionRevision;
  }
  get canDefaultResponsibleStaff(): boolean {
    return !this.#state.disposed && this.#scope.active && !this.#seeded
      && !this.#responsibleDefaultClosed && this.#state.draft.responsible === undefined;
  }
  touchResponsibleStaff(): void { this.#responsibleDefaultClosed = true; }
  applyDefaultResponsibleStaff(candidate: { readonly id: string; readonly name: string }, trustedStaffId: string, expectedDraft: TransferProposal): boolean {
    if (!this.canDefaultResponsibleStaff || this.#state.draft !== expectedDraft) return false;
    try {
      if (entityId('staff', trustedStaffId) !== candidate.id || entityId('staff', candidate.id) !== candidate.id
        || typeof candidate.name !== 'string' || !candidate.name.trim()) return false;
    } catch { return false; }
    this.#responsibleDefaultClosed = true; this.#revision++;
    this.#publish({ draft: { ...this.#state.draft, responsible: { id: candidate.id, name: candidate.name } }, errors: [], notice: null });
    return true;
  }
  initializeFromSaved(value: TransferProposal, dirty = false): boolean {
    if (this.#seeded || this.#state.disposed || this.#state.dirty || this.#state.draft.lines.length || this.#state.picker) return false;
    let draft: TransferProposal;
    try {
      draft = structuredClone(value);
      if (typeof draft.businessDate !== 'string' || typeof draft.note !== 'string' || !draft.from || !draft.to || !Array.isArray(draft.lines) || !draft.lines.length || draft.lines.length > DOCUMENT_PREPARE_MAX_LINES || draft.lines.some(row => typeof row.quantity !== 'string' || !row.sku || !row.existingLineId)) return false;
      if (new Set(draft.lines.map(row => row.existingLineId)).size !== draft.lines.length || new Set(draft.lines.map(row => row.sku?.id)).size !== draft.lines.length || new Set(draft.lines.map(row => JSON.stringify([transferProposalRowKey(transferProposalLineIdentity(row)), transferProposalLineIdentity(row).sizeId]))).size !== draft.lines.length) return false;
      const labels = new Map<string, string>();
      for (const row of draft.lines) { const key = transferProposalRowKey(transferProposalLineIdentity(row)), snapshot = row.sourceSnapshot, label = JSON.stringify(snapshot ? [snapshot.productCode, snapshot.productName, snapshot.colorName, snapshot.fitName] : [transferProposalLineIdentity(row).productCode, transferProposalLineIdentity(row).productName, transferProposalLineIdentity(row).colorName, transferProposalLineIdentity(row).fitName]); if (labels.has(key) && labels.get(key) !== label) return false; labels.set(key, label); }
    } catch { return false; }
    for (const row of draft.lines) if (row.existingLineId && row.sourceSnapshot) this.#savedLines.set(row.existingLineId, Object.freeze({ skuId: row.sku!.id, snapshot: row.sourceSnapshot }));
    this.#seeded = true; this.#revision++; this.#publish({ draft, dirty, errors: [], notice: null }); return true;
  }
  markUnchanged(reference: TransferProposal): boolean {
    if (!this.#seeded || this.#state.disposed || this.#state.draft !== reference || this.#state.replacement || this.#state.pending.product || this.#state.pending.query.trim() || Object.values(this.#state.matrixQuantities).some(cell => cell.quantity !== '')) return false;
    this.#publish({ dirty: false, notice: null }); return true;
  }
  #publish(patch: Partial<TransferProposalSnapshot>): void {
    this.#state = freeze({ ...this.#state, ...patch });
    for (const listener of [...this.#listeners]) { try { listener(); } catch { /* Other subscribers still receive invalidation. */ } }
  }
  #cancelRead(): void { this.#sequence++; this.#request?.abort(); this.#request = null; }
  #edit(draft: TransferProposal, matrixQuantities = this.#state.matrixQuantities): boolean {
    if (this.#state.disposed) return false;
    this.#revision++; this.#appendBasis = null;
    this.#publish({ draft, matrixQuantities, dirty: true, errors: [], notice: null, appendRequest: null }); return true;
  }
  setHeader(patch: Pick<Partial<TransferProposal>, 'businessDate' | 'note'>): boolean {
    return this.#edit({ ...this.#state.draft, ...patch });
  }
  clearWarehouse(direction: 'FROM' | 'TO'): boolean {
    if (this.#state.disposed) return false;
    this.closePicker();
    return this.#edit({ ...this.#state.draft, [direction === 'FROM' ? 'from' : 'to']: null });
  }
  clearResponsibleStaff(): boolean {
    if (this.#state.disposed) return false;
    this.touchResponsibleStaff();
    return this.#edit({ ...this.#state.draft, responsible: null });
  }
  selectResponsibleStaff(value: { readonly id: string; readonly name: string }): boolean {
    try { entityId('staff', value.id); if (typeof value.name !== 'string') return false; } catch { return false; }
    this.touchResponsibleStaff();
    return this.#edit({ ...this.#state.draft, responsible: { id: value.id, name: value.name } });
  }
  setQuantity(skuId: string, value: string): boolean {
    if (!this.#state.draft.lines.some(row => row.sku?.id === skuId)) return false;
    return this.#edit({ ...this.#state.draft, lines: this.#state.draft.lines.map(row => row.sku?.id === skuId ? { ...row, quantity: value } : row) });
  }
  setMatrixQuantity(skuId: string, value: string): boolean {
    if (this.#state.draft.lines.some(row => row.sku?.id === skuId)) return this.setQuantity(skuId, value);
    const sku = this.#state.entry?.skus.find(row => row.id === skuId);
    if (!sku || value === '') return false;
    if (this.#state.draft.lines.length >= DOCUMENT_PREPARE_MAX_LINES) { this.#publish({ notice: '本草稿最多选择 200 个实际规格。' }); return false; }
    return this.#edit({ ...this.#state.draft, lines: [...this.#state.draft.lines, { sku, quantity: value, ...(this.#state.entry?.product.id === sku.productId ? { product: this.#state.entry.product } : {}) }] });
  }
  setMatrixSizeQuantity(rowKey: string, group: DictionarySizeGroup, sizeId: string, raw: string): boolean {
    const anchor = this.#state.draft.lines.find(row => transferProposalRowKey(transferProposalLineIdentity(row)) === rowKey), size = group.sizes.find(size => size.id === sizeId);
    if (this.#state.disposed) return false;
    const reject = () => { this.#publish({ notice: '当前商品或规格资料不匹配，数量未修改；请重新核对规格。' }); return false; };
    if (!anchor || transferProposalLineIdentity(anchor).sizeGroupId !== group.id || !size) return reject();
    this.#sizeGroups.set(group.id, freeze(structuredClone(group)));
    const known = [...this.#state.draft.lines.flatMap(row => row.sku ? [row.sku] : []), ...(this.#state.entry?.skus ?? [])].find(sku => transferProposalRowKey(sku) === rowKey && sku.sizeId === sizeId);
    if (known) return this.setMatrixQuantity(known.id, raw);
    const local = this.#state.draft.lines.find(row => row.sku === null && transferProposalRowKey(transferProposalLineIdentity(row)) === rowKey && transferProposalLineIdentity(row).sizeId === sizeId);
    if (local) {
      const matrixQuantities = { ...this.#state.matrixQuantities }; delete matrixQuantities[JSON.stringify([rowKey, sizeId])];
      return this.#edit({ ...this.#state.draft, lines: this.#state.draft.lines.map(row => row === local ? { ...row, quantity: raw } : row) }, matrixQuantities);
    }
    if (!anchor.product?.sizeGroupId || anchor.product.sizeGroupId !== group.id) return reject();
    const key = JSON.stringify([rowKey, sizeId]), values = { ...this.#state.matrixQuantities };
    if (raw === '') delete values[key];
    else values[key] = { rowKey, product: anchor.product, colorId: transferProposalLineIdentity(anchor).colorId, fitId: transferProposalLineIdentity(anchor).fitId, sizeId, sizeName: size.name, quantity: raw };
    this.#edit({ ...this.#state.draft }); this.#publish({ matrixQuantities: values }); return true;
  }
  setPendingSizeQuantity(group: DictionarySizeGroup, sizeId: string, raw: string): boolean {
    const pending = this.#state.pending;
    if (this.#state.disposed || !pending.product?.sizeGroupId || pending.product.sizeGroupId !== group.id || !pending.color || !pending.fit || !group.sizes.some(size => size.id === sizeId)) return false;
    this.#sizeGroups.set(group.id, freeze(structuredClone(group)));
    const sku = pending.skus.find(sku => sku.colorId === pending.color!.id && sku.fitId === pending.fit!.id && sku.sizeId === sizeId);
    if (sku) return this.setPendingQuantity(sku.id, raw);
    const mapped = this.#mapReplacement(pending);
    this.#pending({ ...mapped, sizeQuantities: { ...mapped.sizeQuantities, [sizeId]: raw }, userEdited: true }); return true;
  }
  removeLine(skuId: string): boolean {
    const original = this.#state.draft.lines.find(row => row.sku?.id === skuId); if (!original) return false;
    const key = transferProposalRowKey(transferProposalLineIdentity(original)), lines = this.#state.draft.lines.filter(row => row.sku?.id !== skuId), ok = this.#edit({ ...this.#state.draft, lines });
    if (ok && !lines.some(row => transferProposalRowKey(transferProposalLineIdentity(row)) === key)) this.#publish({ matrixQuantities: Object.fromEntries(Object.entries(this.#state.matrixQuantities).filter(([, cell]) => cell.rowKey !== key)) });
    return ok;
  }
  restoreLine(line: TransferProposalLine, matrixEntries: readonly (readonly [string, TransferProposalSnapshot['matrixQuantities'][string]])[] = []): boolean {
    if (this.#state.disposed) return false;
    const coord = lineCoordinate(line);
    const existing = this.#state.draft.lines.find(row => lineCoordinate(row) === coord);
    let nextLines: readonly TransferProposalLine[];
    if (existing) {
      try {
        if (!/^[1-9]\d{0,18}$/.test(existing.quantity) || !/^[1-9]\d{0,18}$/.test(line.quantity)) return false;
        const merged = quantity((BigInt(existing.quantity) + BigInt(line.quantity)).toString()).toString();
        nextLines = this.#state.draft.lines.map(row => row === existing ? { ...row, quantity: merged } : row);
      } catch { return false; }
    } else {
      if (this.#state.draft.lines.length >= DOCUMENT_PREPARE_MAX_LINES) return false;
      nextLines = [...this.#state.draft.lines, line];
    }
    const lineCoords = new Set(nextLines.map(lineCoordinate));
    const safeMatrix = matrixEntries.filter(([, cell]) => !lineCoords.has(JSON.stringify([cell.product.id, cell.colorId, cell.fitId, cell.sizeId])));
    const nextMatrix = safeMatrix.length ? { ...Object.fromEntries(safeMatrix), ...this.#state.matrixQuantities } : undefined;
    return this.#edit({ ...this.#state.draft, lines: nextLines }, nextMatrix);
  }
  applyDefaultFromWarehouse(warehouse: CurrentTransferWarehouse, expectedDraft: TransferProposal): boolean {
    if (this.#state.disposed || !this.#scope.active || this.#seeded || this.#state.dirty || this.#state.draft !== expectedDraft || this.#state.draft.from !== null || this.#state.draft.to?.id === warehouse.id) return false;
    this.#publish({ draft: { ...this.#state.draft, from: structuredClone(warehouse) }, errors: [], notice: null });
    return true;
  }
  removeGroup(key: string): boolean {
    if (!this.#state.draft.lines.some(row => transferProposalRowKey(transferProposalLineIdentity(row)) === key)) return false;
    const ok = this.#edit({ ...this.#state.draft, lines: this.#state.draft.lines.filter(row => transferProposalRowKey(transferProposalLineIdentity(row)) !== key) });
    if (ok) this.#publish({ matrixQuantities: Object.fromEntries(Object.entries(this.#state.matrixQuantities).filter(([, cell]) => cell.rowKey !== key)) }); return ok;
  }
  #cancelSkuRead(): void { this.#skuSequence++; this.#skuRead?.abort(); this.#skuRead = null; }
  #pending(pending: TransferPendingEntry): void {
    if (this.#state.disposed) return;
    this.#revision++; this.#appendBasis = null;
    this.#publish({ pending, dirty: this.#state.replacement ? this.#state.dirty : true, errors: [], notice: null, appendRequest: null });
  }
  setPendingQuery(query: string): void {
    if (this.#state.disposed) return;
    this.#cancelSkuRead(); this.#pending({ ...emptyPending(), query });
  }
  clearPending(): void {
    if (this.#state.disposed) return;
    this.closePicker(); this.#cancelSkuRead();
    if (this.#state.replacement) { this.cancelReplacement(); return; }
    this.#pending(emptyPending());
  }
  async selectPendingProduct(id: string): Promise<boolean> {
    const p = this.#state.picker, product = p?.kind === 'PRODUCT' && (p.phase === 'ready' || p.appendingCandidates) ? p.result?.items.find(row => row.id === id) as CurrentFormProduct | undefined : undefined;
    if (this.#state.disposed || !product) return false;
    this.closePicker(); this.#cancelSkuRead(); this.#pending({ ...emptyPending(), product, query: product.code });
    await this.readPendingSkus(1); return true;
  }
  async selectPendingProductWithAutoSpecs(id: string): Promise<{ readonly ok: boolean; readonly readyForQty: boolean }> {
    const ok = await this.selectPendingProduct(id);
    if (!ok || this.#state.disposed) return { ok, readyForQty: false };
    const now = this.#state.pending;
    if (now.phase !== 'ready' || !now.product || !now.skus.length || now.color) return { ok, readyForQty: !!(now.color && now.fit) };
    const colors = [...new Map(now.skus.map(sku => [sku.colorId, { id: sku.colorId, name: sku.colorName }])).values()];
    if (colors.length === 1) {
      this.selectPendingSpec('color', colors[0]!.id);
      const afterColor = this.#state.pending;
      if (afterColor.color && !afterColor.fit) {
        const fits = [...new Map(afterColor.skus.filter(sku => sku.colorId === afterColor.color!.id).map(sku => [sku.fitId, { id: sku.fitId, name: sku.fitName }])).values()];
        if (fits.length === 1) this.selectPendingSpec('fit', fits[0]!.id);
      }
    }
    const latest = this.#state.pending;
    return { ok, readyForQty: !!(latest.color && latest.fit) };
  }
  async readPendingSkus(page = this.#state.pending.page): Promise<void> {
    const pending = this.#state.pending; let product = pending.product;
    if (this.#state.disposed || !product || !Number.isSafeInteger(page) || page < 1 || pending.exactTotal !== null && page > 1 && BigInt(page - 1) * 20n >= pending.exactTotal) return;
    this.#cancelSkuRead(); const sequence = this.#skuSequence, request = new AbortController(); this.#skuRead = request;
    const signal = AbortSignal.any([request.signal, this.#scope.signal]); this.#publish({ pending: { ...pending, phase: 'loading', page } });
    try {
      if (!product.sizeGroupId) {
        const expectedId=product.id,found=await this.#reader.readProducts({context:{kind:'TRANSFER'},search:product.code,page:1,pageSize:20},signal);
        if(signal.aborted||this.#state.disposed||sequence!==this.#skuSequence||this.#state.pending.product?.id!==expectedId)return;
        const current=found.items.find(row=>row.id===expectedId);
        if(!current?.sizeGroupId)throw new Error('CURRENT_PRODUCT_SIZE_GROUP_MISSING');
        product=current;this.#publish({pending:{...this.#state.pending,product}});
      }
      const productId=product.id,sizeGroupId=product.sizeGroupId;if(!sizeGroupId)throw new Error('CURRENT_PRODUCT_SIZE_GROUP_MISSING');
      const complete=await readCompleteSkuPages(this.#skuPool,signal,(nextPage,operationSignal)=>this.#reader.readProductSkus({context:{kind:'TRANSFER'},productId,page:nextPage,pageSize:20},operationSignal),page,productId,sizeGroupId);
      if(signal.aborted||this.#state.disposed||sequence!==this.#skuSequence||this.#state.pending.product?.id!==product.id)return;
      const result=complete.first,all=complete.items;
      const now = this.#state.pending, known = new Map<string, CurrentFormSku>();
      for (const sku of now.skus) if (now.quantities[sku.id] || this.#state.draft.lines.some(row => row.sku?.id === sku.id)) known.set(sku.id, sku);
      for (const sku of all) { if (sku.productId !== product.id) throw new TypeError('Foreign product SKU.'); known.set(sku.id, sku); }
      for (const sku of now.skus) if (known.size < DOCUMENT_PREPARE_MAX_LINES) known.set(sku.id, sku);
      const refreshDefault = !this.#seeded && !this.#state.replacement && !now.userEdited && (!now.fit || !!now.defaultFit);
      const defaultFitSkus = refreshDefault ? standardDocumentFitSkus(all) : [];
      const defaultFit = defaultDocumentFit(defaultFitSkus, now.color?.id);
      const next = { ...now, ...(refreshDefault ? { fit: defaultFit, defaultFit, defaultFitSkus } : {}), phase: 'ready' as const, skus: [...known.values()], page, exactTotal: result.exactTotal };
      this.#publish({ pending: this.#mapReplacement(next) });
    } catch (error) {
      if (signal.aborted || this.#state.disposed || sequence !== this.#skuSequence) return;
      if (error instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(error.kind)) { this.#scope.dispose(); try { this.#onAccessFailure?.(error); } catch { /* cleared first */ } return; }
      this.#publish({ pending: { ...this.#state.pending, phase: 'error' }, notice: error instanceof Error && error.message.startsWith('CURRENT_PRODUCT_SIZE_GROUP_') ? '商品实际所属尺码组缺失或不一致，未使用其他组；输入已保留。' : '实际规格未能读取，输入仍保留，可明确重试。' });
    } finally { if (this.#skuRead === request) this.#skuRead = null; }
  }
  #mapReplacement(pending: TransferPendingEntry): TransferPendingEntry {
    const replacement = this.#state.replacement;
    if (!replacement || pending.userEdited) return pending;
    const quantities: Record<string, string> = {}, sizeQuantities: Record<string, string> = {}, unmapped: { skuId: string | null; sizeName: string; quantity: string }[] = [];
    for (const original of replacement.originals) {
      const matches = pending.skus.filter(sku => sku.productId === pending.product?.id && sku.colorId === pending.color?.id && sku.fitId === pending.fit?.id && sku.sizeId === transferProposalLineIdentity(original).sizeId && sku.sizeGroupId === transferProposalLineIdentity(original).sizeGroupId);
      const group = pending.product?.sizeGroupId ? this.#sizeGroups.get(pending.product.sizeGroupId) : undefined;
      if (matches.length === 0 && pending.color && pending.fit && group?.id === transferProposalLineIdentity(original).sizeGroupId && group.sizes.some(size => size.id === transferProposalLineIdentity(original).sizeId) && !Object.hasOwn(sizeQuantities, transferProposalLineIdentity(original).sizeId)) sizeQuantities[transferProposalLineIdentity(original).sizeId] = original.quantity;
      else if (matches.length !== 1 || Object.hasOwn(quantities, matches[0]!.id)) unmapped.push({ skuId: original.sku?.id ?? null, sizeName: transferProposalLineIdentity(original).sizeName, quantity: original.quantity });
      else quantities[matches[0]!.id] = original.quantity;
    }
    return { ...pending, quantities, sizeQuantities, unmapped };
  }
  selectPendingSpec(kind: 'color' | 'fit', id: string): boolean {
    const pending = this.#state.pending;
    if (this.#state.disposed || !pending.product || pending.phase !== 'ready') return false;
    const fresh = !this.#seeded && !this.#state.replacement;
    const sku = pending.skus.find(sku => kind === 'color' ? sku.colorId === id : sku.fitId === id);
    if (!sku) return false;
    if ([...Object.values(pending.quantities), ...Object.values(pending.sizeQuantities)].some(raw => raw !== '') && pending.userEdited) { this.#publish({ notice: '已有尚未完成的数量输入，请先完成、清除或取消当前改选。' }); return false; }
    const manualFit = pending.defaultFit ? null : pending.fit;
    const defaultFit = fresh && kind === 'color' && !manualFit ? defaultDocumentFit(pending.defaultFitSkus ?? [], sku.colorId) : null;
    const next = kind === 'color' ? { ...pending, color: { id: sku.colorId, name: sku.colorName }, fit: fresh ? manualFit ?? defaultFit : pending.fit, defaultFit, quantities: {}, sizeQuantities: {}, userEdited: false }
      : { ...pending, fit: { id: sku.fitId, name: sku.fitName }, defaultFit: null, quantities: {}, sizeQuantities: {}, userEdited: false };
    this.#pending(this.#mapReplacement(next)); this.closePicker(); return true;
  }
  setPendingQuantity(skuId: string, raw: string): boolean {
    const pending = this.#state.pending, sku = pending.skus.find(sku => sku.id === skuId);
    if (this.#state.disposed || !sku || sku.colorId !== pending.color?.id || sku.fitId !== pending.fit?.id) return false;
    this.#pending({ ...pending, quantities: { ...pending.quantities, [skuId]: raw }, userEdited: true }); return true;
  }
  beginReplacement(key: string): boolean {
    if (this.#state.disposed || this.#state.replacement) return false;
    const originals = this.#state.draft.lines.filter(row => transferProposalRowKey(transferProposalLineIdentity(row)) === key), first = originals[0];
    if (!first) return false;
    if (Object.values(this.#state.matrixQuantities).some(cell => cell.rowKey === key && cell.quantity !== '' && cell.quantity !== '0')) { this.#publish({ notice: '本行还有尚未解析的新尺码数量，请先保存或清除该输入后再改选；原输入已保留。' }); return false; }
    this.closePicker(); this.#cancelSkuRead();
    if (!first.product && !first.sku) return false;
    const product: CurrentFormProduct = first.product ?? { id: first.sku!.productId, code: first.sku!.productCode, name: first.sku!.productName, retailPrice: null, minimumPriceAvailability: 'UNAVAILABLE' };
    const previousPending = this.#state.pending;
    this.#publish({ replacement: { key, originals, previousPending } });
    this.#pending({ ...emptyPending(), product, query: product.code, color: { id: transferProposalLineIdentity(first).colorId, name: transferProposalLineIdentity(first).colorName }, fit: { id: transferProposalLineIdentity(first).fitId, name: transferProposalLineIdentity(first).fitName } });
    void this.readPendingSkus(1); return true;
  }
  cancelReplacement(): void {
    const replacement = this.#state.replacement; if (this.#state.disposed || !replacement) return;
    this.closePicker(); this.#cancelSkuRead(); this.#pending(replacement.previousPending); this.#publish({ replacement: null });
  }
  cancelAppend(): void { if (!this.#state.disposed) { this.#appendBasis = null; this.#publish({ appendRequest: null }); } }
  commitPending(confirmAppend = false): boolean {
    const { pending, replacement, draft, matrixQuantities } = this.#state;
    if (this.#state.disposed || !pending.product || pending.query !== pending.product.code || !pending.color || !pending.fit || pending.phase !== 'ready' || pending.exactTotal === null) return false;
    if (replacement && replacement.originals.some(original => !draft.lines.includes(original))) { this.#publish({ notice: '原行数量已变化，请取消后重新改选。' }); return false; }
    if (replacement && pending.unmapped.length) { this.#publish({ notice: '原规格数量尚未对应到唯一实际规格；请继续读取其他页、调整原行或更换规格。' }); return false; }
    const changes: TransferProposalLine[] = [];
    try {
      const count = (raw: string) => { if (!/^(?:0|[1-9]\d{0,18})$/.test(raw)) throw Error(); const value = quantity(raw); if (value < 0n) throw Error(); return value; };
      for (const [id, raw] of Object.entries(pending.quantities)) {
        if (raw === '') continue;
        const sku = pending.skus.find(row => row.id === id);
        if (!sku || sku.productId !== pending.product.id || sku.colorId !== pending.color.id || sku.fitId !== pending.fit.id || sku.sizeGroupId !== pending.product.sizeGroupId) throw Error();
        const value = count(raw); if (value > 0n) changes.push({ sku, product: pending.product, quantity: value.toString() });
      }
      const group = pending.product.sizeGroupId ? this.#sizeGroups.get(pending.product.sizeGroupId) : undefined;
      for (const [sizeId, raw] of Object.entries(pending.sizeQuantities)) {
        if (raw === '') continue;
        const size = group?.sizes.find(size => size.id === sizeId);
        if (!group || !size || pending.skus.some(sku => sku.productId === pending.product!.id && sku.colorId === pending.color!.id && sku.fitId === pending.fit!.id && sku.sizeId === sizeId)) throw Error();
        const value = count(raw);
        if (value > 0n) changes.push({ sku: null, product: pending.product, quantity: value.toString(), specification: { color: pending.color, fit: pending.fit, size: { id: size.id, name: size.name }, sizeGroup: { id: group.id, name: group.name } } });
      }
      if (!changes.length && !replacement || new Set(changes.map(lineCoordinate)).size !== changes.length) throw Error();
    } catch { this.#publish({ notice: '数量或商品实际尺码组无效；请核对，原始输入已保留。' }); return false; }
    const retained = draft.lines.filter(row => !replacement?.originals.includes(row)), duplicates = retained.filter(row => changes.some(change => lineCoordinate(change) === lineCoordinate(row)));
    const matchingMatrixKey = (line: TransferProposalLine) => { const selected = transferProposalLineIdentity(line); return JSON.stringify([transferProposalRowKey(selected), selected.sizeId]); };
    const matrixDuplicate = changes.some(change => { const cell = matrixQuantities[matchingMatrixKey(change)]; return cell && cell.quantity !== '' && cell.quantity !== '0'; });
    const retainedGroups = new Set(retained.map(row => transferProposalRowKey(transferProposalLineIdentity(row))));
    const existingGroup = changes.some(change => retainedGroups.has(transferProposalRowKey(transferProposalLineIdentity(change))));
    if (duplicates.length || matrixDuplicate || existingGroup) {
      if (!confirmAppend) { this.#appendBasis = { draft, pending, replacement, matrixQuantities }; this.#publish({ appendRequest: { kind: replacement ? 'replace' : 'entry', quantity: changes.reduce((sum, change) => sum + BigInt(change.quantity), 0n).toString() } }); return false; }
      if (!this.#appendBasis || this.#appendBasis.draft !== draft || this.#appendBasis.pending !== pending || this.#appendBasis.replacement !== replacement || this.#appendBasis.matrixQuantities !== matrixQuantities) { this.cancelAppend(); this.#publish({ notice: '数量或录入已变化，请重新确认追加。' }); return false; }
    }
    let next = [...retained]; const nextMatrix = { ...matrixQuantities };
    try {
      for (const change of changes) {
        const selected = transferProposalLineIdentity(change), previous = next.find(row => lineCoordinate(row) === lineCoordinate(change));
        const matrixKey = matchingMatrixKey(change), cell = matrixQuantities[matrixKey]; let addition = BigInt(change.quantity);
        if (cell && cell.quantity !== '') { if (!/^(?:0|[1-9]\d{0,18})$/.test(cell.quantity)) throw Error(); addition = quantity((addition + quantity(cell.quantity)).toString()); }
        delete nextMatrix[matrixKey];
        if (previous) { if (!/^[1-9]\d{0,18}$/.test(previous.quantity)) throw Error(); const value = quantity((BigInt(previous.quantity) + addition).toString()); next = next.map(row => row === previous ? { ...row, quantity: value.toString() } : row); }
        else {
          const originals = replacement?.originals.filter(row => { const identity = transferProposalLineIdentity(row); return identity.sizeId === selected.sizeId && identity.sizeGroupId === selected.sizeGroupId; }) ?? [], original = originals.length === 1 ? originals[0] : undefined;
          const provenance = original?.existingLineId ? this.#savedLines.get(original.existingLineId) : undefined;
          const pointer = original?.existingLineId ? { existingLineId: original.existingLineId } : {};
          next.push(change.sku ? { ...change, quantity: addition.toString(), ...pointer, ...(provenance?.skuId === change.sku.id ? { sourceSnapshot: provenance.snapshot } : {}) } : { ...change, quantity: addition.toString(), ...pointer });
        }
      }
      if (next.length > DOCUMENT_PREPARE_MAX_LINES) throw Error();
    } catch { this.#publish({ notice: '原行数量无效或已达数量／200个规格上限，输入已保留。' }); return false; }
    this.#cancelSkuRead(); this.closePicker(); const ok = this.#edit({ ...draft, lines: next }, nextMatrix);
    if (ok) this.#publish({ pending: replacement?.previousPending ?? emptyPending(), replacement: null, appendRequest: null, entry: { product: pending.product, skus: pending.skus, page: pending.page, exactTotal: pending.exactTotal } });
    return ok;
  }
  get canScan(): boolean { return !this.#state.disposed && !!this.#reader.readBarcode; }
  createScanner(): DocumentScanController {
    return new DocumentScanController({ timeoutMs: 3_000, scope: this.#scope, ...(this.#onAccessFailure ? { onAccessFailure: this.#onAccessFailure } : {}),
      target: () => {
        const { from, to } = this.#state.draft;
        return this.canScan ? { key: String(this.#revision), context: from && to ? { kind: 'TRANSFER', fromWarehouseId: from.id, toWarehouseId: to.id } : { kind: 'TRANSFER_DRAFT' } } : null;
      },
      resolve: (query, signal) => this.#reader.readBarcode!(query, signal),
      apply: result => {
        const draft = this.#state.draft, matrix = this.#state.matrixQuantities, sku = result.sku;
        const coordinate = JSON.stringify([sku.productId, sku.colorId, sku.fitId, sku.sizeId]);
        const matching = draft.lines.filter(row => lineCoordinate(row) === coordinate), existing = matching[0];
        const matrixKey = JSON.stringify([transferProposalRowKey(sku), sku.sizeId]), cell = matrix[matrixKey];
        try {
          if (matching.length > 1 || existing && (transferProposalLineIdentity(existing).sizeGroupId !== sku.sizeGroupId || existing.sku && existing.sku.id !== sku.id)
            || draft.lines.some(row => row.sku?.id === sku.id && row !== existing)) throw Error();
          if (Object.entries(matrix).some(([key, value]) => key !== matrixKey && value.product.id === sku.productId && value.colorId === sku.colorId && value.fitId === sku.fitId && value.sizeId === sku.sizeId)) throw Error();
          let matrixQuantity = 0n;
          if (cell) {
            if (cell.rowKey !== transferProposalRowKey(sku) || cell.product.id !== sku.productId || cell.product.sizeGroupId !== sku.sizeGroupId || cell.colorId !== sku.colorId || cell.fitId !== sku.fitId || cell.sizeId !== sku.sizeId) throw Error();
            if (cell.quantity !== '') { if (!/^(?:0|[1-9]\d{0,18})$/.test(cell.quantity)) throw Error(); matrixQuantity = quantity(cell.quantity); }
          }
          if (existing && matrixQuantity !== 0n) return { ok: false, message: '同规格存在冲突输入，请先核对；未覆盖原输入。' };
          if (!existing && draft.lines.length >= DOCUMENT_PREPARE_MAX_LINES) return { ok: false, message: '本草稿最多 200 个实际规格，未新增明细。' };
          if (existing && !/^[1-9]\d{0,18}$/.test(existing.quantity)) throw Error();
          const next = quantity(((existing ? quantity(existing.quantity) : matrixQuantity) + 1n).toString()).toString();
          const provenance = existing?.existingLineId ? this.#savedLines.get(existing.existingLineId) : undefined;
          const line:TransferProposalLine = existing ? existing.sku ? { ...existing, quantity: next }
            : { sku, product: existing.product, quantity: next, ...(existing.existingLineId ? { existingLineId: existing.existingLineId } : {}), ...(provenance?.skuId === sku.id ? { sourceSnapshot: provenance.snapshot } : {}) }
            : { sku, quantity: next, ...(cell ? { product: cell.product } : {}) };
          const nextMatrix = { ...matrix }; delete nextMatrix[matrixKey];
          const ok = this.#edit({ ...draft, lines: existing ? draft.lines.map(row => row === existing ? line : row) : [...draft.lines, line] }, nextMatrix);
          return { ok, message: ok ? `已录入 ${sku.skuCode}，数量 ${next}。` : '当前草稿已关闭，未录入。' };
        } catch { return { ok: false, message: '原数量或规格尚未有效、存在冲突或已达上限，请先核对；未覆盖输入。' }; }
      },
    });
  }
  async openPicker(kind: Exclude<TransferProposalPicker, 'SKU'>, search = ''): Promise<void> { await this.#read(kind, search, 1, null); }
  async search(search: string): Promise<void> {
    const picker = this.#state.picker; if (!picker || picker.kind === 'SKU') return;
    await this.#read(picker.kind, search, 1, null);
  }
  async page(page: number): Promise<void> {
    const picker = this.#state.picker;
    if (!picker || picker.phase !== 'ready' || !picker.result || !Number.isSafeInteger(page) || page < 1
      || BigInt(page - 1) * 20n >= picker.result.exactTotal) return;
    await this.#read(picker.kind, picker.search, page, picker.product);
  }
  loadMoreWarehouses(): Promise<void> { return this.#loadMoreCandidates('WAREHOUSE'); }
  loadMoreProducts(): Promise<void> { return this.#loadMoreCandidates('PRODUCT'); }
  async #loadMoreCandidates(group:'WAREHOUSE'|'PRODUCT'): Promise<void> {
    const picker = this.#state.picker;
    if (!picker || (group==='WAREHOUSE' ? picker.kind !== 'FROM' && picker.kind !== 'TO' : picker.kind !== 'PRODUCT') || picker.phase !== 'ready' ||
      !picker.result || BigInt(picker.page) * 20n >= picker.result.exactTotal) return;
    await this.#read(picker.kind, picker.search, picker.page + 1, null, picker.result);
  }
  async retry(): Promise<void> {
    const picker = this.#state.picker;
    if (picker?.phase === 'error') await this.#read(picker.kind, picker.search, picker.page, picker.product,
      picker.appendingCandidates ? picker.result : null);
  }
  closePicker(): void {
    const clearError = this.#state.picker?.phase === 'error' && this.#state.notice === candidateReadFailure;
    this.#cancelRead();
    if (!this.#state.disposed) this.#publish({ picker: null, ...(clearError ? { notice: null } : {}) });
  }
  async #read(kind: TransferProposalPicker, search: string, page: number, product: CurrentFormProduct | null, previousCandidates: CurrentFormPage<Candidate> | null = null): Promise<void> {
    if (this.#state.disposed) return;
    this.#cancelRead(); const sequence = this.#sequence, request = new AbortController(); this.#request = request;
    const signal = AbortSignal.any([request.signal, this.#scope.signal]);
    this.#publish({ picker: { kind, search, page, product, phase: 'loading', result: previousCandidates, ...(previousCandidates ? { appendingCandidates: true } : {}) }, notice: null, ...(kind === 'SKU' ? { entry: null } : {}) });
    try {
      const result: CurrentFormPage<Candidate> = kind === 'FROM' || kind === 'TO'
        ? await this.#reader.readTransferWarehouses({ direction: kind, search, page, pageSize: 20 }, signal)
        : kind === 'PRODUCT' ? await this.#reader.readProducts({ context: { kind: 'TRANSFER' }, search, page, pageSize: 20 }, signal)
        : await this.#reader.readProductSkus({ context: { kind: 'TRANSFER' }, productId: product!.id, page, pageSize: 20 }, signal);
      if (signal.aborted || sequence !== this.#sequence || this.#state.disposed) return;
      this.#publish({ picker: { kind, search, page, product, phase: 'ready', result: previousCandidates ? { ...result, items: [...new Map([...previousCandidates.items, ...result.items].map(row => [row.id, row])).values()] } : result },
        ...(kind === 'SKU' && product ? { entry: { product, skus: result.items as readonly CurrentFormSku[], page, exactTotal: result.exactTotal } } : {}) });
    } catch (error) {
      if (signal.aborted || sequence !== this.#sequence || this.#state.disposed) return;
      if (error instanceof HttpQueryError && (error.kind === 'unauthenticated' || error.kind === 'forbidden')) { this.#scope.dispose(); try { this.#onAccessFailure?.(error); } catch { /* Scope already cleared. */ } return; }
      this.#publish({ picker: { kind, search, page, product, phase: 'error', result: previousCandidates, ...(previousCandidates ? { appendingCandidates: true } : {}) }, notice: candidateReadFailure });
    } finally { if (this.#request === request) this.#request = null; }
  }
  /** Selection is confined to successful results for the active picker search. */
  async select(id: string): Promise<boolean> {
    const picker = this.#state.picker;
    if (this.#state.disposed || !picker || (picker.phase !== 'ready' && !picker.appendingCandidates)) return false;
    const item = picker.result?.items.find(row => row.id === id); if (!item) return false;
    if (picker.kind === 'PRODUCT') { await this.#read('SKU', '', 1, item as CurrentFormProduct); return true; }
    const draft = this.#state.draft;
    if (picker.kind === 'SKU') {
      if (draft.lines.some(row => row.sku?.id === id)) { this.#publish({ notice: '该实际规格已在明细中，请修改原行数量。' }); return false; }
      if (draft.lines.length >= DOCUMENT_PREPARE_MAX_LINES) { this.#publish({ notice: '本草稿最多选择 200 个实际规格。' }); return false; }
      return this.#edit({ ...draft, lines: [...draft.lines, { sku: item as CurrentFormSku, quantity: '1', ...(picker.product ? { product: picker.product } : {}) }] });
    }
    const selected = item as CurrentTransferWarehouse;
    if ((picker.kind === 'FROM' ? draft.to : draft.from)?.id === id) { this.#publish({ notice: '调出和调入仓库不能相同。' }); return false; }
    this.closePicker(); return this.#edit({ ...draft, ...(picker.kind === 'FROM' ? { from: selected } : { to: selected }) });
  }
  get hasSpecificationInputs(): boolean {
    return this.#state.draft.lines.some(row => row.sku === null) || !!this.#state.pending.product || !!this.#state.pending.query.trim() || Object.values(this.#state.matrixQuantities).some(cell => cell.quantity !== '' && cell.quantity !== '0');
  }
  /** Capture coordinates for the approved original SAVE, never a prepared SKU. */
  saveProposal(transferId: string | null): NativeTransferSaveProposal | null {
    const { draft, pending, replacement, matrixQuantities } = this.#state;
    if (this.#state.disposed || !this.#scope.active) return null;
    if (!draft.from || !draft.to) {
      this.#publish({ errors: [`请选择${!draft.from && !draft.to ? '调出仓库和调入仓库' : !draft.from ? '调出仓库' : '调入仓库'}。`], notice: '还没保存，已保留你填的内容。' }); return null;
    }
    try {
      if (replacement && replacement.originals.some(row => !draft.lines.includes(row))) throw Error();
      const lines: NativeTransferSaveProposal['lines'][number][] = [], coordinates = new Set<string>(), pointers = new Set<string>();
      const append = (line: NativeTransferSaveProposal['lines'][number], coordinate: readonly string[]) => {
        const key = JSON.stringify(coordinate);
        if (coordinates.has(key) || line.existingLineId !== null && pointers.has(line.existingLineId)) throw Error();
        coordinates.add(key); if (line.existingLineId !== null) pointers.add(line.existingLineId); lines.push(line);
      };
      for (const row of draft.lines.filter(row => !replacement?.originals.includes(row))) {
        const selected = transferProposalLineIdentity(row), coordinate = [selected.productId, selected.colorId, selected.fitId, selected.sizeId];
        if (row.sku) append({ existingLineId: row.existingLineId ?? null, skuId: row.sku.id, quantity: row.quantity }, coordinate);
        else {
          const group = row.product.sizeGroupId ? this.#sizeGroups.get(row.product.sizeGroupId) : undefined;
          if (!group || group.id !== row.specification.sizeGroup.id || !group.sizes.some(size => size.id === selected.sizeId)) throw Error();
          append({ existingLineId: row.existingLineId ?? null, spec: { productId: selected.productId, colorId: selected.colorId, fitId: selected.fitId, sizeId: selected.sizeId }, quantity: row.quantity }, coordinate);
        }
      }
      for (const cell of Object.values(matrixQuantities)) if (cell.quantity !== '' && cell.quantity !== '0') {
        if (!cell.product.sizeGroupId || !draft.lines.some(row => transferProposalRowKey(transferProposalLineIdentity(row)) === cell.rowKey && row.product?.id === cell.product.id)) throw Error();
        const spec = { productId: cell.product.id, colorId: cell.colorId, fitId: cell.fitId, sizeId: cell.sizeId };
        append({ existingLineId: null, spec, quantity: cell.quantity }, Object.values(spec));
      }
      if (pending.product || pending.query.trim() || replacement) {
        if (!pending.product?.sizeGroupId || pending.query !== pending.product.code || !pending.color || !pending.fit || pending.phase !== 'ready' || pending.unmapped.length) throw Error();
        const pointer = (sizeId: string): string | null => {
          const matches = replacement?.originals.filter(row => transferProposalLineIdentity(row).sizeId === sizeId && transferProposalLineIdentity(row).sizeGroupId === pending.product!.sizeGroupId) ?? [];
          if (matches.length > 1) throw Error(); return matches[0]?.existingLineId ?? null;
        };
        let filled = false;
        for (const [skuId, raw] of Object.entries(pending.quantities)) if (raw !== '' && raw !== '0') {
          const sku = pending.skus.find(row => row.id === skuId && row.productId === pending.product!.id && row.colorId === pending.color!.id && row.fitId === pending.fit!.id && row.sizeGroupId === pending.product!.sizeGroupId); if (!sku) throw Error();
          append({ existingLineId: pointer(sku.sizeId), skuId, quantity: raw }, [sku.productId, sku.colorId, sku.fitId, sku.sizeId]); filled = true;
        }
        for (const [sizeId, raw] of Object.entries(pending.sizeQuantities)) if (raw !== '' && raw !== '0') {
          const spec = { productId: pending.product.id, colorId: pending.color.id, fitId: pending.fit.id, sizeId };
          append({ existingLineId: pointer(sizeId), spec, quantity: raw }, Object.values(spec)); filled = true;
        }
        if (!filled && !replacement) throw Error();
      }
      const proposal = parseNativeTransferSaveProposal({ ...(draft.responsible ? { responsibleStaffId: draft.responsible.id } : draft.responsible === null ? { responsibleStaffId: null } : {}), transferId, businessDate: draft.businessDate, note: draft.note === '' ? null : draft.note, fromWarehouseId: draft.from.id, toWarehouseId: draft.to.id, lines });
      this.#publish({ errors: [], notice: null }); return freeze(proposal);
    } catch { this.#publish({ errors: ['请核对当前尺码组、行改选和数量；重复规格请在原行调整，原输入已保留。'], notice: '保存资料未通过校验，请核对日期、仓库、负责人及原行数量；原输入已保留，未发送业务命令。' }); return null; }
  }
  /** Explicit local validation/handoff only. The caller receives proposals, not authority. */
  validate(): TransferProposal | null {
    if (Object.values(this.#state.matrixQuantities).some(cell => cell.quantity !== '' && cell.quantity !== '0')) { this.#publish({ notice: '组内新尺码尚无真实 SKU，矩阵数量草稿已保留；未发送保存。' }); return null; }
    if (this.#state.disposed) return null;
    if (this.#state.draft.lines.some(row => row.sku === null)) { this.#publish({ notice: '请点击顶部「保存」来保存新添加的规格。' }); return null; }
    if (this.#state.replacement) { this.#publish({ errors: ['请先确认或取消当前行改选。'] }); return null; }
    if (this.#state.pending.product || this.#state.pending.query.trim() || Object.values(this.#state.pending.quantities).some(raw => raw !== '')) { this.#publish({ errors: ['请完成或清除底部尚未完成的录入。'] }); return null; }
    const draft = this.#state.draft, errors: string[] = [];
    try { businessDate(draft.businessDate); } catch { errors.push('请输入有效单据日期。'); }
    if (!draft.from || !draft.to) errors.push('请选择调出和调入仓库。');
    if (draft.from && draft.to && draft.from.id === draft.to.id) errors.push('调出和调入仓库不能相同。');
    if (draft.note.length > DOCUMENT_PREPARE_MAX_NOTE_LENGTH) errors.push('备注不能超过 10000 字符。');
    if (!draft.lines.length) errors.push('请至少添加一个实际规格。');
    for (const row of draft.lines) {
      try { if (!/^[1-9]\d{0,18}$/.test(row.quantity) || quantity(row.quantity) <= 0n) throw Error(); }
      catch { errors.push(`${transferProposalLineIdentity(row).productCode} / ${transferProposalLineIdentity(row).colorName} / ${transferProposalLineIdentity(row).fitName} / ${transferProposalLineIdentity(row).sizeName}：数量须为范围内的正整数。`); }
    }
    this.#publish({ errors, notice: errors.length ? '草稿未通过校验，未发送业务命令。' : '本地草稿校验通过；尚未保存。仍需可信准备服务提供已批准编号及原生快照事实。' });
    return errors.length ? null : draft;
  }
  reset(discardConfirmed = false): boolean {
    if (this.#state.disposed || (this.#state.dirty || !!this.#state.replacement) && !discardConfirmed) return false;
    this.#savedLines.clear(); this.#cancelRead(); this.#cancelSkuRead(); this.#appendBasis = null; this.#revision++; this.#publish({ draft: empty(), dirty: false, picker: null, entry: null, matrixQuantities: {}, pending: emptyPending(), replacement: null, appendRequest: null, errors: [], notice: null }); return true;
  }
  cancel(discardConfirmed = false): boolean { if (!this.reset(discardConfirmed)) return false; this.dispose(); return true; }
  /** Route/session owner must dispose on exit; identity invalidation clears all data immediately. */
  readonly dispose = (): void => {
    if (this.#state.disposed) return;
    this.#savedLines.clear(); this.#cancelRead(); this.#cancelSkuRead(); this.#appendBasis = null; this.#scope.signal.removeEventListener('abort', this.dispose);
    this.#sizeGroups.clear(); this.#publish({ draft: empty(), dirty: false, disposed: true, picker: null, entry: null, matrixQuantities: {}, pending: emptyPending(), replacement: null, appendRequest: null, errors: [], notice: null }); this.#listeners.clear();
  };
}
