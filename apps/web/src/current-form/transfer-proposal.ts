import { defaultDocumentFit, standardDocumentFitSkus, type DocumentFitSku } from './shared.ts';
import { BoundedReadPool, readCompleteSkuPages } from '../loading/index.ts';
import type { DictionaryListQuery, DictionarySizeGroup } from '../../../../packages/application/src/settings-read-services.ts';
import { DOCUMENT_PREPARE_MAX_LINES, DOCUMENT_PREPARE_MAX_NOTE_LENGTH } from '../../../../packages/application/src/shared-primitives.ts';
import type { CurrentFormPage, CurrentFormProduct, CurrentFormSku, CurrentTransferWarehouse } from '../../../../packages/application/src/current-form-ports.ts';
import { businessDate, entityId, quantity } from '../../../../packages/domain/src/index.ts';
import type { ReadScope } from '../loading/index.ts';
import { HttpQueryError } from '../transport/index.ts';
import { deepFreeze as freeze, sameReadScope } from '../transport/index.ts';
import type { createCurrentFormHttpReader } from './shared.ts';
import { currentBusinessDate } from './shared.ts';
import { DocumentScanController } from '../components/document-scan.ts';
import type { TransferDraftDto } from '../transfers/commands/index.ts';
import { parseNativeTransferSaveProposal, type NativeTransferSaveProposal } from '../../../../packages/application/src/transfer-service.ts';

export type TransferProposalReader = Pick<ReturnType<typeof createCurrentFormHttpReader>, 'readTransferWarehouses' | 'readProducts' | 'readProductSkus'> & Partial<Pick<ReturnType<typeof createCurrentFormHttpReader>, 'readBarcode' | 'readSizeGroups' | 'readFits'>>;
export type TransferProposalPicker = 'FROM' | 'TO' | 'PRODUCT' | 'SKU';
type Candidate = CurrentTransferWarehouse | CurrentFormProduct | CurrentFormSku;
type Choice = { readonly id: string; readonly name: string };
interface TransferProposalLineFields { readonly quantity: string; readonly product?: CurrentFormProduct; readonly existingLineId?: string }
export type TransferProposalLine = TransferProposalLineFields & ({ readonly sku: CurrentFormSku; readonly specification?: never; readonly sourceSnapshot?: TransferDraftDto['lines'][number]['snapshot'] } | { readonly sku: null; readonly product: CurrentFormProduct; readonly specification: { readonly color: Choice; readonly fit: Choice; readonly size: Choice; readonly sizeGroup: Choice }; readonly sourceSnapshot?: never });
export function transferProposalLineIdentity(l: TransferProposalLine): { readonly [K in 'productId' | 'productCode' | 'productName' | 'colorId' | 'colorName' | 'fitId' | 'fitName' | 'sizeId' | 'sizeName' | 'sizeGroupId']: string } {
  if (l.sku) return l.sku;
  const { product: p, specification: s } = l;
  return { productId: p.id, productCode: p.code, productName: p.name, colorId: s.color.id, colorName: s.color.name, fitId: s.fit.id, fitName: s.fit.name, sizeId: s.size.id, sizeName: s.size.name, sizeGroupId: s.sizeGroup.id };
}
const lineCoord = (l: TransferProposalLine) => { const i = transferProposalLineIdentity(l); return JSON.stringify([i.productId, i.colorId, i.fitId, i.sizeId]); };
export type TransferWarehouseSelection = Pick<CurrentTransferWarehouse, 'id' | 'name'>;
export const transferProposalRowKey = (s: { readonly productId: string; readonly colorId: string; readonly fitId: string; readonly sizeGroupId: string }) => JSON.stringify([s.productId, s.colorId, s.fitId, s.sizeGroupId]);
export interface TransferPendingEntry { readonly query: string; readonly product: CurrentFormProduct | null; readonly color: Choice | null; readonly fit: Choice | null; readonly defaultFit?: Choice | null; readonly defaultFitSkus?: readonly DocumentFitSku[]; readonly skus: readonly CurrentFormSku[]; readonly page: number; readonly exactTotal: bigint | null; readonly sizeQuantities: Readonly<Record<string, string>>; readonly phase: 'idle' | 'loading' | 'ready' | 'error'; readonly quantities: Readonly<Record<string, string>>; readonly userEdited: boolean; readonly unmapped: readonly { readonly skuId: string | null; readonly sizeName: string; readonly quantity: string }[] }
export interface TransferProposal { readonly responsible?: Choice | null; readonly businessDate: string; readonly note: string; readonly from: TransferWarehouseSelection | null; readonly to: TransferWarehouseSelection | null; readonly lines: readonly TransferProposalLine[] }
export interface TransferProposalSnapshot { readonly draft: TransferProposal; readonly dirty: boolean; readonly disposed: boolean; readonly errors: readonly string[]; readonly notice: string | null; readonly matrixQuantities: Readonly<Record<string, { readonly rowKey: string; readonly product: CurrentFormProduct; readonly colorId: string; readonly fitId: string; readonly sizeId: string; readonly sizeName: string; readonly quantity: string }>>; readonly pending: TransferPendingEntry; readonly replacement: { readonly key: string; readonly originals: readonly TransferProposalLine[]; readonly previousPending: TransferPendingEntry } | null; readonly appendRequest: { readonly kind: 'entry' | 'replace'; readonly quantity: string } | null; readonly entry: { readonly product: CurrentFormProduct; readonly skus: readonly CurrentFormSku[]; readonly page: number; readonly exactTotal: bigint } | null; readonly picker: { readonly kind: TransferProposalPicker; readonly search: string; readonly page: number; readonly product: CurrentFormProduct | null; readonly phase: 'loading' | 'ready' | 'error'; readonly result: CurrentFormPage<Candidate> | null; readonly appendingCandidates?: true } | null }

const emptyPending = (): TransferPendingEntry => ({ query: '', product: null, color: null, fit: null, skus: [], page: 1, exactTotal: null, phase: 'idle', quantities: {}, sizeQuantities: {}, userEdited: false, unmapped: [] });
const empty = (): TransferProposal => ({ businessDate: currentBusinessDate(), note: '', from: null, to: null, lines: [] });
const candidateReadFailure = '候选读取失败，未改变草稿。可明确重试。';

export class TransferProposalSession {
  readonly #skuPool = new BoundedReadPool();
  readonly #scope: ReadScope; readonly #reader: TransferProposalReader; readonly #onAccessFailure: ((e: HttpQueryError) => void) | undefined;
  readonly #listeners = new Set<() => void>();
  #request: AbortController | null = null; #seq = 0; #rev = 0; #seeded = false; #responsibleDefaultClosed = false;
  readonly #savedLines = new Map<string, { readonly skuId: string; readonly snapshot: TransferDraftDto['lines'][number]['snapshot'] }>();
  readonly #sizeGroups = new Map<string, DictionarySizeGroup>();
  #skuRead: AbortController | null = null; #skuSeq = 0;
  #appendBasis: { draft: TransferProposal; pending: TransferPendingEntry; replacement: TransferProposalSnapshot['replacement']; matrixQuantities: TransferProposalSnapshot['matrixQuantities'] } | null = null;
  #state: TransferProposalSnapshot = freeze({ draft: empty(), dirty: false, disposed: false, errors: [], notice: null, picker: null, entry: null, matrixQuantities: {}, pending: emptyPending(), replacement: null, appendRequest: null });
  constructor(scope: ReadScope, reader: TransferProposalReader, onAccessFailure?: (e: HttpQueryError) => void) { this.#scope = scope; this.#reader = reader; this.#onAccessFailure = onAccessFailure; scope.signal.addEventListener('abort', this.dispose, { once: true }); if (!scope.active) this.dispose(); }
  readonly getSnapshot = () => this.#state;
  readonly subscribe = (fn: () => void) => { this.#listeners.add(fn); return () => { this.#listeners.delete(fn); }; };
  get canReadSizeGroups() { return !!this.#reader.readSizeGroups; }
  async readSizeGroups(p: DictionaryListQuery, s: AbortSignal) {
    if (!this.#reader.readSizeGroups) throw new TypeError('Current product group read is unavailable.');
    const page = await this.#reader.readSizeGroups(p, s);
    if (!s.aborted && !this.#state.disposed && this.#scope.active) {
      for (const g of page.items) this.#sizeGroups.set(g.id, freeze(structuredClone(g)));
      if (this.#state.replacement && !this.#state.pending.userEdited) this.#publish({ pending: this.#mapReplacement(this.#state.pending) });
    }
    return page;
  }
  matchesIdentity(scope: ReadScope) { return !this.#state.disposed && sameReadScope(this.#scope, scope); }
  get canDefaultResponsibleStaff() { return !this.#state.disposed && this.#scope.active && !this.#seeded && !this.#responsibleDefaultClosed && this.#state.draft.responsible === undefined; }
  touchResponsibleStaff() { this.#responsibleDefaultClosed = true; }
  applyDefaultResponsibleStaff(c: Choice, trustedStaffId: string, expectedDraft: TransferProposal): boolean {
    if (!this.canDefaultResponsibleStaff || this.#state.draft !== expectedDraft) return false;
    try { if (entityId('staff', trustedStaffId) !== c.id || entityId('staff', c.id) !== c.id || typeof c.name !== 'string' || !c.name.trim()) return false; } catch { return false; }
    this.#responsibleDefaultClosed = true; this.#rev++;
    this.#publish({ draft: { ...this.#state.draft, responsible: { id: c.id, name: c.name } }, errors: [], notice: null }); return true;
  }
  initializeFromSaved(value: TransferProposal, dirty = false): boolean {
    if (this.#seeded || this.#state.disposed || this.#state.dirty || this.#state.draft.lines.length || this.#state.picker) return false;
    let draft: TransferProposal;
    try {
      draft = structuredClone(value);
      if (typeof draft.businessDate !== 'string' || typeof draft.note !== 'string' || !draft.from || !draft.to || !Array.isArray(draft.lines) || !draft.lines.length || draft.lines.length > DOCUMENT_PREPARE_MAX_LINES || draft.lines.some(r => typeof r.quantity !== 'string' || !r.sku || !r.existingLineId)) return false;
      if (new Set(draft.lines.map(r => r.existingLineId)).size !== draft.lines.length || new Set(draft.lines.map(r => r.sku?.id)).size !== draft.lines.length || new Set(draft.lines.map(r => JSON.stringify([transferProposalRowKey(transferProposalLineIdentity(r)), transferProposalLineIdentity(r).sizeId]))).size !== draft.lines.length) return false;
      const labels = new Map<string, string>();
      for (const r of draft.lines) { const id = transferProposalLineIdentity(r), k = transferProposalRowKey(id), sn = r.sourceSnapshot, lbl = JSON.stringify(sn ? [sn.productCode, sn.productName, sn.colorName, sn.fitName] : [id.productCode, id.productName, id.colorName, id.fitName]); if (labels.has(k) && labels.get(k) !== lbl) return false; labels.set(k, lbl); }
    } catch { return false; }
    for (const r of draft.lines) if (r.existingLineId && r.sourceSnapshot) this.#savedLines.set(r.existingLineId, Object.freeze({ skuId: r.sku!.id, snapshot: r.sourceSnapshot }));
    this.#seeded = true; this.#rev++; this.#publish({ draft, dirty, errors: [], notice: null }); return true;
  }
  markUnchanged(ref: TransferProposal): boolean {
    if (!this.#seeded || this.#state.disposed || this.#state.draft !== ref || this.#state.replacement || this.#state.pending.product || this.#state.pending.query.trim() || Object.values(this.#state.matrixQuantities).some(c => c.quantity !== '')) return false;
    this.#publish({ dirty: false, notice: null }); return true;
  }
  #publish(patch: Partial<TransferProposalSnapshot>) { this.#state = freeze({ ...this.#state, ...patch }); for (const fn of [...this.#listeners]) try { fn(); } catch {} }
  #cancelRead() { this.#seq++; this.#request?.abort(); this.#request = null; }
  #edit(draft: TransferProposal, matrixQuantities = this.#state.matrixQuantities): boolean { if (this.#state.disposed) return false; this.#rev++; this.#appendBasis = null; this.#publish({ draft, matrixQuantities, dirty: true, errors: [], notice: null, appendRequest: null }); return true; }
  setHeader(patch: Pick<Partial<TransferProposal>, 'businessDate' | 'note'>) { return this.#edit({ ...this.#state.draft, ...patch }); }
  clearWarehouse(dir: 'FROM' | 'TO') { if (this.#state.disposed) return false; this.closePicker(); return this.#edit({ ...this.#state.draft, [dir === 'FROM' ? 'from' : 'to']: null }); }
  clearResponsibleStaff() { if (this.#state.disposed) return false; this.touchResponsibleStaff(); return this.#edit({ ...this.#state.draft, responsible: null }); }
  selectResponsibleStaff(v: Choice): boolean { try { entityId('staff', v.id); if (typeof v.name !== 'string') return false; } catch { return false; } this.touchResponsibleStaff(); return this.#edit({ ...this.#state.draft, responsible: { id: v.id, name: v.name } }); }
  setQuantity(skuId: string, value: string) { if (!this.#state.draft.lines.some(r => r.sku?.id === skuId)) return false; return this.#edit({ ...this.#state.draft, lines: this.#state.draft.lines.map(r => r.sku?.id === skuId ? { ...r, quantity: value } : r) }); }
  setMatrixQuantity(skuId: string, value: string): boolean {
    if (this.#state.draft.lines.some(r => r.sku?.id === skuId)) return this.setQuantity(skuId, value);
    const sku = this.#state.entry?.skus.find(r => r.id === skuId); if (!sku || value === '') return false;
    if (this.#state.draft.lines.length >= DOCUMENT_PREPARE_MAX_LINES) { this.#publish({ notice: '本草稿最多选择 200 个实际规格。' }); return false; }
    return this.#edit({ ...this.#state.draft, lines: [...this.#state.draft.lines, { sku, quantity: value, ...(this.#state.entry?.product.id === sku.productId ? { product: this.#state.entry.product } : {}) }] });
  }
  setMatrixSizeQuantity(rowKey: string, group: DictionarySizeGroup, sizeId: string, raw: string): boolean {
    const anchor = this.#state.draft.lines.find(r => transferProposalRowKey(transferProposalLineIdentity(r)) === rowKey), size = group.sizes.find(s => s.id === sizeId);
    if (this.#state.disposed) return false;
    const reject = () => { this.#publish({ notice: '当前商品或规格资料不匹配，数量未修改；请重新核对规格。' }); return false; };
    if (!anchor || transferProposalLineIdentity(anchor).sizeGroupId !== group.id || !size) return reject();
    this.#sizeGroups.set(group.id, freeze(structuredClone(group)));
    const known = [...this.#state.draft.lines.flatMap(r => r.sku ? [r.sku] : []), ...(this.#state.entry?.skus ?? [])].find(s => transferProposalRowKey(s) === rowKey && s.sizeId === sizeId);
    if (known) return this.setMatrixQuantity(known.id, raw);
    const local = this.#state.draft.lines.find(r => r.sku === null && transferProposalRowKey(transferProposalLineIdentity(r)) === rowKey && transferProposalLineIdentity(r).sizeId === sizeId);
    if (local) { const mq = { ...this.#state.matrixQuantities }; delete mq[JSON.stringify([rowKey, sizeId])]; return this.#edit({ ...this.#state.draft, lines: this.#state.draft.lines.map(r => r === local ? { ...r, quantity: raw } : r) }, mq); }
    if (!anchor.product?.sizeGroupId || anchor.product.sizeGroupId !== group.id) return reject();
    const k = JSON.stringify([rowKey, sizeId]), vals = { ...this.#state.matrixQuantities }, aid = transferProposalLineIdentity(anchor);
    if (raw === '') delete vals[k]; else vals[k] = { rowKey, product: anchor.product, colorId: aid.colorId, fitId: aid.fitId, sizeId, sizeName: size.name, quantity: raw };
    this.#edit({ ...this.#state.draft }); this.#publish({ matrixQuantities: vals }); return true;
  }
  setPendingSizeQuantity(group: DictionarySizeGroup, sizeId: string, raw: string): boolean {
    const p = this.#state.pending;
    if (this.#state.disposed || !p.product?.sizeGroupId || p.product.sizeGroupId !== group.id || !p.color || !p.fit || !group.sizes.some(s => s.id === sizeId)) return false;
    this.#sizeGroups.set(group.id, freeze(structuredClone(group)));
    const sku = p.skus.find(s => s.colorId === p.color!.id && s.fitId === p.fit!.id && s.sizeId === sizeId);
    if (sku) return this.setPendingQuantity(sku.id, raw);
    const mapped = this.#mapReplacement(p); this.#pending({ ...mapped, sizeQuantities: { ...mapped.sizeQuantities, [sizeId]: raw }, userEdited: true }); return true;
  }
  removeLine(skuId: string): boolean {
    const orig = this.#state.draft.lines.find(r => r.sku?.id === skuId); if (!orig) return false;
    const key = transferProposalRowKey(transferProposalLineIdentity(orig)), lines = this.#state.draft.lines.filter(r => r.sku?.id !== skuId), ok = this.#edit({ ...this.#state.draft, lines });
    if (ok && !lines.some(r => transferProposalRowKey(transferProposalLineIdentity(r)) === key)) this.#publish({ matrixQuantities: Object.fromEntries(Object.entries(this.#state.matrixQuantities).filter(([, c]) => c.rowKey !== key)) });
    return ok;
  }
  restoreSnapshot(expDraft: TransferProposal, expMat: TransferProposalSnapshot['matrixQuantities'], prevDraft: TransferProposal, prevMat: TransferProposalSnapshot['matrixQuantities']) {
    if (this.#state.disposed || this.#state.replacement || this.#state.draft !== expDraft || this.#state.matrixQuantities !== expMat) return false;
    return this.#edit(prevDraft, prevMat);
  }
  applyDefaultFromWarehouse(w: CurrentTransferWarehouse, expDraft: TransferProposal): boolean {
    if (this.#state.disposed || !this.#scope.active || this.#seeded || this.#state.dirty || this.#state.draft !== expDraft || this.#state.draft.from !== null || this.#state.draft.to?.id === w.id) return false;
    this.#publish({ draft: { ...this.#state.draft, from: structuredClone(w) }, errors: [], notice: null }); return true;
  }
  removeGroup(key: string): boolean {
    if (!this.#state.draft.lines.some(r => transferProposalRowKey(transferProposalLineIdentity(r)) === key)) return false;
    const ok = this.#edit({ ...this.#state.draft, lines: this.#state.draft.lines.filter(r => transferProposalRowKey(transferProposalLineIdentity(r)) !== key) });
    if (ok) this.#publish({ matrixQuantities: Object.fromEntries(Object.entries(this.#state.matrixQuantities).filter(([, c]) => c.rowKey !== key)) });
    return ok;
  }
  #cancelSkuRead() { this.#skuSeq++; this.#skuRead?.abort(); this.#skuRead = null; }
  #pending(pending: TransferPendingEntry) { if (this.#state.disposed) return; this.#rev++; this.#appendBasis = null; this.#publish({ pending, dirty: this.#state.replacement ? this.#state.dirty : true, errors: [], notice: null, appendRequest: null }); }
  setPendingQuery(query: string) { if (this.#state.disposed) return; this.#cancelSkuRead(); this.#pending({ ...emptyPending(), query }); }
  clearPending() { if (this.#state.disposed) return; this.closePicker(); this.#cancelSkuRead(); if (this.#state.replacement) { this.cancelReplacement(); return; } this.#pending(emptyPending()); }
  async selectPendingProduct(id: string): Promise<boolean> {
    const p = this.#state.picker, prod = p?.kind === 'PRODUCT' && (p.phase === 'ready' || p.appendingCandidates) ? p.result?.items.find(r => r.id === id) as CurrentFormProduct | undefined : undefined;
    if (this.#state.disposed || !prod) return false;
    this.closePicker(); this.#cancelSkuRead(); this.#pending({ ...emptyPending(), product: prod, query: prod.code }); await this.readPendingSkus(1); return true;
  }
  async selectPendingProductWithAutoSpecs(id: string): Promise<{ readonly ok: boolean; readonly readyForQty: boolean }> {
    const ok = await this.selectPendingProduct(id); if (!ok || this.#state.disposed) return { ok, readyForQty: false };
    const now = this.#state.pending; if (now.phase !== 'ready' || !now.product || !now.skus.length || now.color) return { ok, readyForQty: !!(now.color && now.fit) };
    const colors = [...new Map(now.skus.map(s => [s.colorId, { id: s.colorId, name: s.colorName }])).values()];
    if (colors.length === 1) {
      this.selectPendingSpec('color', colors[0]!.id);
      const after = this.#state.pending;
      if (after.color && !after.fit) { const fits = [...new Map(after.skus.filter(s => s.colorId === after.color!.id).map(s => [s.fitId, { id: s.fitId, name: s.fitName }])).values()]; if (fits.length === 1) this.selectPendingSpec('fit', fits[0]!.id); }
    }
    const latest = this.#state.pending; return { ok, readyForQty: !!(latest.color && latest.fit) };
  }
  async readPendingSkus(page = this.#state.pending.page) {
    const pending = this.#state.pending; let product = pending.product;
    if (this.#state.disposed || !product || !Number.isSafeInteger(page) || page < 1 || pending.exactTotal !== null && page > 1 && BigInt(page - 1) * 20n >= pending.exactTotal) return;
    this.#cancelSkuRead(); const seq = this.#skuSeq, req = new AbortController(); this.#skuRead = req;
    const signal = AbortSignal.any([req.signal, this.#scope.signal]); this.#publish({ pending: { ...pending, phase: 'loading', page } });
    try {
      if (!product.sizeGroupId) {
        const expId = product.id, found = await this.#reader.readProducts({ context: { kind: 'TRANSFER' }, search: product.code, page: 1, pageSize: 20 }, signal);
        if (signal.aborted || this.#state.disposed || seq !== this.#skuSeq || this.#state.pending.product?.id !== expId) return;
        const cur = found.items.find(r => r.id === expId); if (!cur?.sizeGroupId) throw new Error('CURRENT_PRODUCT_SIZE_GROUP_MISSING');
        product = cur; this.#publish({ pending: { ...this.#state.pending, product } });
      }
      const complete = await readCompleteSkuPages(this.#skuPool, signal, (np, os) => this.#reader.readProductSkus({ context: { kind: 'TRANSFER' }, productId: product!.id, page: np, pageSize: 20 }, os), page, product.id, product.sizeGroupId!);
      if (signal.aborted || this.#state.disposed || seq !== this.#skuSeq || this.#state.pending.product?.id !== product.id) return;
      const now = this.#state.pending, known = new Map<string, CurrentFormSku>();
      for (const s of now.skus) if (now.quantities[s.id] || this.#state.draft.lines.some(r => r.sku?.id === s.id)) known.set(s.id, s);
      for (const s of complete.items) { if (s.productId !== product.id) throw new TypeError('Foreign product SKU.'); known.set(s.id, s); }
      for (const s of now.skus) if (known.size < DOCUMENT_PREPARE_MAX_LINES) known.set(s.id, s);
      const refreshDef = !this.#seeded && !this.#state.replacement && !now.userEdited && (!now.fit || !!now.defaultFit);
      const defSkus = refreshDef ? standardDocumentFitSkus(complete.items) : [], defFit = defaultDocumentFit(defSkus, now.color?.id);
      this.#publish({ pending: this.#mapReplacement({ ...now, ...(refreshDef ? { fit: defFit, defaultFit: defFit, defaultFitSkus: defSkus } : {}), phase: 'ready', skus: [...known.values()], page, exactTotal: complete.first.exactTotal }) });
    } catch (e) {
      if (signal.aborted || this.#state.disposed || seq !== this.#skuSeq) return;
      if (e instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(e.kind)) { this.#scope.dispose(); try { this.#onAccessFailure?.(e); } catch {} return; }
      this.#publish({ pending: { ...this.#state.pending, phase: 'error' }, notice: e instanceof Error && e.message.startsWith('CURRENT_PRODUCT_SIZE_GROUP_') ? '商品实际所属尺码组缺失或不一致，未使用其他组；输入已保留。' : '实际规格未能读取，输入仍保留，可明确重试。' });
    } finally { if (this.#skuRead === req) this.#skuRead = null; }
  }
  #mapReplacement(p: TransferPendingEntry): TransferPendingEntry {
    const rep = this.#state.replacement; if (!rep || p.userEdited) return p;
    const quantities: Record<string, string> = {}, sizeQuantities: Record<string, string> = {}, unmapped: { skuId: string | null; sizeName: string; quantity: string }[] = [];
    for (const orig of rep.originals) {
      const id = transferProposalLineIdentity(orig), matches = p.skus.filter(s => s.productId === p.product?.id && s.colorId === p.color?.id && s.fitId === p.fit?.id && s.sizeId === id.sizeId && s.sizeGroupId === id.sizeGroupId);
      const grp = p.product?.sizeGroupId ? this.#sizeGroups.get(p.product.sizeGroupId) : undefined;
      if (!matches.length && p.color && p.fit && grp?.id === id.sizeGroupId && grp.sizes.some(s => s.id === id.sizeId) && !Object.hasOwn(sizeQuantities, id.sizeId)) sizeQuantities[id.sizeId] = orig.quantity;
      else if (matches.length !== 1 || Object.hasOwn(quantities, matches[0]!.id)) unmapped.push({ skuId: orig.sku?.id ?? null, sizeName: id.sizeName, quantity: orig.quantity });
      else quantities[matches[0]!.id] = orig.quantity;
    }
    return { ...p, quantities, sizeQuantities, unmapped };
  }
  selectPendingSpec(kind: 'color' | 'fit', id: string): boolean {
    const p = this.#state.pending; if (this.#state.disposed || !p.product || p.phase !== 'ready') return false;
    const fresh = !this.#seeded && !this.#state.replacement, sku = p.skus.find(s => kind === 'color' ? s.colorId === id : s.fitId === id); if (!sku) return false;
    if ([...Object.values(p.quantities), ...Object.values(p.sizeQuantities)].some(r => r !== '') && p.userEdited) { this.#publish({ notice: '已有尚未完成的数量输入，请先完成、清除或取消当前改选。' }); return false; }
    const manualFit = p.defaultFit ? null : p.fit, defFit = fresh && kind === 'color' && !manualFit ? defaultDocumentFit(p.defaultFitSkus ?? [], sku.colorId) : null;
    const next = kind === 'color' ? { ...p, color: { id: sku.colorId, name: sku.colorName }, fit: fresh ? manualFit ?? defFit : p.fit, defaultFit: defFit, quantities: {}, sizeQuantities: {}, userEdited: false } : { ...p, fit: { id: sku.fitId, name: sku.fitName }, defaultFit: null, quantities: {}, sizeQuantities: {}, userEdited: false };
    this.#pending(this.#mapReplacement(next)); this.closePicker(); return true;
  }
  setPendingQuantity(skuId: string, raw: string): boolean {
    const p = this.#state.pending, sku = p.skus.find(s => s.id === skuId);
    if (this.#state.disposed || !sku || sku.colorId !== p.color?.id || sku.fitId !== p.fit?.id) return false;
    this.#pending({ ...p, quantities: { ...p.quantities, [skuId]: raw }, userEdited: true }); return true;
  }
  beginReplacement(key: string): boolean {
    if (this.#state.disposed || this.#state.replacement) return false;
    const originals = this.#state.draft.lines.filter(r => transferProposalRowKey(transferProposalLineIdentity(r)) === key), first = originals[0]; if (!first) return false;
    if (Object.values(this.#state.matrixQuantities).some(c => c.rowKey === key && c.quantity !== '' && c.quantity !== '0')) { this.#publish({ notice: '本行还有尚未解析的新尺码数量，请先保存或清除该输入后再改选；原输入已保留。' }); return false; }
    this.closePicker(); this.#cancelSkuRead(); if (!first.product && !first.sku) return false;
    const prod: CurrentFormProduct = first.product ?? { id: first.sku!.productId, code: first.sku!.productCode, name: first.sku!.productName, retailPrice: null, minimumPriceAvailability: 'UNAVAILABLE' }, id = transferProposalLineIdentity(first);
    this.#publish({ replacement: { key, originals, previousPending: this.#state.pending } });
    this.#pending({ ...emptyPending(), product: prod, query: prod.code, color: { id: id.colorId, name: id.colorName }, fit: { id: id.fitId, name: id.fitName } });
    void this.readPendingSkus(1); return true;
  }
  cancelReplacement() { const rep = this.#state.replacement; if (this.#state.disposed || !rep) return; this.closePicker(); this.#cancelSkuRead(); this.#pending(rep.previousPending); this.#publish({ replacement: null }); }
  cancelAppend() { if (!this.#state.disposed) { this.#appendBasis = null; this.#publish({ appendRequest: null }); } }
  commitPending(confirmAppend = false): boolean {
    const { pending: p, replacement: rep, draft, matrixQuantities: mq } = this.#state;
    if (this.#state.disposed || !p.product || p.query !== p.product.code || !p.color || !p.fit || p.phase !== 'ready' || p.exactTotal === null) return false;
    if (rep && rep.originals.some(o => !draft.lines.includes(o))) { this.#publish({ notice: '原行数量已变化，请取消后重新改选。' }); return false; }
    if (rep && p.unmapped.length) { this.#publish({ notice: '原规格数量尚未对应到唯一实际规格；请继续读取其他页、调整原行或更换规格。' }); return false; }
    const changes: TransferProposalLine[] = [];
    try {
      const cnt = (raw: string) => { if (!/^(?:0|[1-9]\d{0,18})$/.test(raw)) throw Error(); const v = quantity(raw); if (v < 0n) throw Error(); return v; };
      for (const [id, raw] of Object.entries(p.quantities)) {
        if (raw === '') continue;
        const sku = p.skus.find(r => r.id === id);
        if (!sku || sku.productId !== p.product.id || sku.colorId !== p.color.id || sku.fitId !== p.fit.id || sku.sizeGroupId !== p.product.sizeGroupId) throw Error();
        const v = cnt(raw); if (v > 0n) changes.push({ sku, product: p.product, quantity: v.toString() });
      }
      const grp = p.product.sizeGroupId ? this.#sizeGroups.get(p.product.sizeGroupId) : undefined;
      for (const [sid, raw] of Object.entries(p.sizeQuantities)) {
        if (raw === '') continue;
        const size = grp?.sizes.find(s => s.id === sid);
        if (!grp || !size || p.skus.some(s => s.productId === p.product!.id && s.colorId === p.color!.id && s.fitId === p.fit!.id && s.sizeId === sid)) throw Error();
        const v = cnt(raw); if (v > 0n) changes.push({ sku: null, product: p.product, quantity: v.toString(), specification: { color: p.color, fit: p.fit, size: { id: size.id, name: size.name }, sizeGroup: { id: grp.id, name: grp.name } } });
      }
      if (!changes.length && !rep || new Set(changes.map(lineCoord)).size !== changes.length) throw Error();
    } catch { this.#publish({ notice: '数量或商品实际尺码组无效；请核对，原始输入已保留。' }); return false; }
    const retained = draft.lines.filter(r => !rep?.originals.includes(r)), mKey = (l: TransferProposalLine) => { const s = transferProposalLineIdentity(l); return JSON.stringify([transferProposalRowKey(s), s.sizeId]); };
    const dup = retained.some(r => changes.some(c => lineCoord(c) === lineCoord(r))) || changes.some(c => { const cell = mq[mKey(c)]; return cell && cell.quantity !== '' && cell.quantity !== '0'; });
    const retGrps = new Set(retained.map(r => transferProposalRowKey(transferProposalLineIdentity(r)))), exGrp = changes.some(c => retGrps.has(transferProposalRowKey(transferProposalLineIdentity(c))));
    if (dup || exGrp) {
      if (!confirmAppend) { this.#appendBasis = { draft, pending: p, replacement: rep, matrixQuantities: mq }; this.#publish({ appendRequest: { kind: rep ? 'replace' : 'entry', quantity: changes.reduce((s, c) => s + BigInt(c.quantity), 0n).toString() } }); return false; }
      if (!this.#appendBasis || this.#appendBasis.draft !== draft || this.#appendBasis.pending !== p || this.#appendBasis.replacement !== rep || this.#appendBasis.matrixQuantities !== mq) { this.cancelAppend(); this.#publish({ notice: '数量或录入已变化，请重新确认追加。' }); return false; }
    }
    let next = [...retained]; const nextMat = { ...mq };
    try {
      for (const c of changes) {
        const sel = transferProposalLineIdentity(c), prev = next.find(r => lineCoord(r) === lineCoord(c)), mk = mKey(c), cell = mq[mk];
        let add = BigInt(c.quantity);
        if (cell && cell.quantity !== '') { if (!/^(?:0|[1-9]\d{0,18})$/.test(cell.quantity)) throw Error(); add = quantity((add + quantity(cell.quantity)).toString()); }
        delete nextMat[mk];
        if (prev) { if (!/^[1-9]\d{0,18}$/.test(prev.quantity)) throw Error(); const v = quantity((BigInt(prev.quantity) + add).toString()); next = next.map(r => r === prev ? { ...r, quantity: v.toString() } : r); }
        else {
          const origs = rep?.originals.filter(r => { const i = transferProposalLineIdentity(r); return i.sizeId === sel.sizeId && i.sizeGroupId === sel.sizeGroupId; }) ?? [], orig = origs.length === 1 ? origs[0] : undefined;
          const prov = orig?.existingLineId ? this.#savedLines.get(orig.existingLineId) : undefined, ptr = orig?.existingLineId ? { existingLineId: orig.existingLineId } : {};
          next.push(c.sku ? { ...c, quantity: add.toString(), ...ptr, ...(prov?.skuId === c.sku.id ? { sourceSnapshot: prov.snapshot } : {}) } : { ...c, quantity: add.toString(), ...ptr });
        }
      }
      if (next.length > DOCUMENT_PREPARE_MAX_LINES) throw Error();
    } catch { this.#publish({ notice: '原行数量无效或已达数量／200个规格上限，输入已保留。' }); return false; }
    this.#cancelSkuRead(); this.closePicker(); const ok = this.#edit({ ...draft, lines: next }, nextMat);
    if (ok) this.#publish({ pending: rep?.previousPending ?? emptyPending(), replacement: null, appendRequest: null, entry: { product: p.product, skus: p.skus, page: p.page, exactTotal: p.exactTotal } });
    return ok;
  }
  get canScan() { return !this.#state.disposed && !!this.#reader.readBarcode; }
  createScanner(): DocumentScanController {
    return new DocumentScanController({
      timeoutMs: 3_000, scope: this.#scope, ...(this.#onAccessFailure ? { onAccessFailure: this.#onAccessFailure } : {}),
      target: () => { const { from, to } = this.#state.draft; return this.canScan ? { key: String(this.#rev), context: from && to ? { kind: 'TRANSFER', fromWarehouseId: from.id, toWarehouseId: to.id } : { kind: 'TRANSFER_DRAFT' } } : null; },
      resolve: (q, s) => this.#reader.readBarcode!(q, s),
      apply: res => {
        const draft = this.#state.draft, mat = this.#state.matrixQuantities, sku = res.sku, coord = JSON.stringify([sku.productId, sku.colorId, sku.fitId, sku.sizeId]);
        const matching = draft.lines.filter(r => lineCoord(r) === coord), ex = matching[0], mk = JSON.stringify([transferProposalRowKey(sku), sku.sizeId]), cell = mat[mk];
        try {
          if (matching.length > 1 || ex && (transferProposalLineIdentity(ex).sizeGroupId !== sku.sizeGroupId || ex.sku && ex.sku.id !== sku.id) || draft.lines.some(r => r.sku?.id === sku.id && r !== ex)) throw Error();
          if (Object.entries(mat).some(([k, v]) => k !== mk && v.product.id === sku.productId && v.colorId === sku.colorId && v.fitId === sku.fitId && v.sizeId === sku.sizeId)) throw Error();
          let mQty = 0n;
          if (cell) {
            if (cell.rowKey !== transferProposalRowKey(sku) || cell.product.id !== sku.productId || cell.product.sizeGroupId !== sku.sizeGroupId || cell.colorId !== sku.colorId || cell.fitId !== sku.fitId || cell.sizeId !== sku.sizeId) throw Error();
            if (cell.quantity !== '') { if (!/^(?:0|[1-9]\d{0,18})$/.test(cell.quantity)) throw Error(); mQty = quantity(cell.quantity); }
          }
          if (ex && mQty !== 0n) return { ok: false, message: '同规格存在冲突输入，请先核对；未覆盖原输入。' };
          if (!ex && draft.lines.length >= DOCUMENT_PREPARE_MAX_LINES) return { ok: false, message: '本草稿最多 200 个实际规格，未新增明细。' };
          if (ex && !/^[1-9]\d{0,18}$/.test(ex.quantity)) throw Error();
          const next = quantity(((ex ? quantity(ex.quantity) : mQty) + 1n).toString()).toString(), prov = ex?.existingLineId ? this.#savedLines.get(ex.existingLineId) : undefined;
          const line: TransferProposalLine = ex ? ex.sku ? { ...ex, quantity: next } : { sku, product: ex.product, quantity: next, ...(ex.existingLineId ? { existingLineId: ex.existingLineId } : {}), ...(prov?.skuId === sku.id ? { sourceSnapshot: prov.snapshot } : {}) } : { sku, quantity: next, ...(cell ? { product: cell.product } : {}) };
          const nextMat = { ...mat }; delete nextMat[mk];
          const ok = this.#edit({ ...draft, lines: ex ? draft.lines.map(r => r === ex ? line : r) : [...draft.lines, line] }, nextMat);
          return { ok, message: ok ? `已录入 ${sku.skuCode}，数量 ${next}。` : '当前草稿已关闭，未录入。' };
        } catch { return { ok: false, message: '原数量或规格尚未有效、存在冲突或已达上限，请先核对；未覆盖输入。' }; }
      },
    });
  }
  async openPicker(kind: Exclude<TransferProposalPicker, 'SKU'>, search = '') { await this.#read(kind, search, 1, null); }
  async search(search: string) { const p = this.#state.picker; if (p && p.kind !== 'SKU') await this.#read(p.kind, search, 1, null); }
  async page(page: number) { const p = this.#state.picker; if (!p || p.phase !== 'ready' || !p.result || !Number.isSafeInteger(page) || page < 1 || BigInt(page - 1) * 20n >= p.result.exactTotal) return; await this.#read(p.kind, p.search, page, p.product); }
  loadMoreWarehouses() { return this.#loadMore('WAREHOUSE'); }
  loadMoreProducts() { return this.#loadMore('PRODUCT'); }
  async #loadMore(group: 'WAREHOUSE' | 'PRODUCT') { const p = this.#state.picker; if (!p || (group === 'WAREHOUSE' ? p.kind !== 'FROM' && p.kind !== 'TO' : p.kind !== 'PRODUCT') || p.phase !== 'ready' || !p.result || BigInt(p.page) * 20n >= p.result.exactTotal) return; await this.#read(p.kind, p.search, p.page + 1, null, p.result); }
  async retry() { const p = this.#state.picker; if (p?.phase === 'error') await this.#read(p.kind, p.search, p.page, p.product, p.appendingCandidates ? p.result : null); }
  closePicker() { const clearErr = this.#state.picker?.phase === 'error' && this.#state.notice === candidateReadFailure; this.#cancelRead(); if (!this.#state.disposed) this.#publish({ picker: null, ...(clearErr ? { notice: null } : {}) }); }
  async #read(kind: TransferProposalPicker, search: string, page: number, product: CurrentFormProduct | null, prev: CurrentFormPage<Candidate> | null = null) {
    if (this.#state.disposed) return;
    this.#cancelRead(); const seq = this.#seq, req = new AbortController(); this.#request = req;
    const signal = AbortSignal.any([req.signal, this.#scope.signal]);
    this.#publish({ picker: { kind, search, page, product, phase: 'loading', result: prev, ...(prev ? { appendingCandidates: true } : {}) }, notice: null, ...(kind === 'SKU' ? { entry: null } : {}) });
    try {
      const result: CurrentFormPage<Candidate> = kind === 'FROM' || kind === 'TO' ? await this.#reader.readTransferWarehouses({ direction: kind, search, page, pageSize: 20 }, signal) : kind === 'PRODUCT' ? await this.#reader.readProducts({ context: { kind: 'TRANSFER' }, search, page, pageSize: 20 }, signal) : await this.#reader.readProductSkus({ context: { kind: 'TRANSFER' }, productId: product!.id, page, pageSize: 20 }, signal);
      if (signal.aborted || seq !== this.#seq || this.#state.disposed) return;
      this.#publish({ picker: { kind, search, page, product, phase: 'ready', result: prev ? { ...result, items: [...new Map([...prev.items, ...result.items].map(r => [r.id, r])).values()] } : result }, ...(kind === 'SKU' && product ? { entry: { product, skus: result.items as readonly CurrentFormSku[], page, exactTotal: result.exactTotal } } : {}) });
    } catch (e) {
      if (signal.aborted || seq !== this.#seq || this.#state.disposed) return;
      if (e instanceof HttpQueryError && (e.kind === 'unauthenticated' || e.kind === 'forbidden')) { this.#scope.dispose(); try { this.#onAccessFailure?.(e); } catch {} return; }
      this.#publish({ picker: { kind, search, page, product, phase: 'error', result: prev, ...(prev ? { appendingCandidates: true } : {}) }, notice: candidateReadFailure });
    } finally { if (this.#request === req) this.#request = null; }
  }
  async select(id: string): Promise<boolean> {
    const p = this.#state.picker; if (this.#state.disposed || !p || (p.phase !== 'ready' && !p.appendingCandidates)) return false;
    const item = p.result?.items.find(r => r.id === id); if (!item) return false;
    if (p.kind === 'PRODUCT') { await this.#read('SKU', '', 1, item as CurrentFormProduct); return true; }
    const draft = this.#state.draft;
    if (p.kind === 'SKU') {
      if (draft.lines.some(r => r.sku?.id === id)) { this.#publish({ notice: '该实际规格已在明细中，请修改原行数量。' }); return false; }
      if (draft.lines.length >= DOCUMENT_PREPARE_MAX_LINES) { this.#publish({ notice: '本草稿最多选择 200 个实际规格。' }); return false; }
      return this.#edit({ ...draft, lines: [...draft.lines, { sku: item as CurrentFormSku, quantity: '1', ...(p.product ? { product: p.product } : {}) }] });
    }
    const sel = item as CurrentTransferWarehouse;
    if ((p.kind === 'FROM' ? draft.to : draft.from)?.id === id) { this.#publish({ notice: '调出和调入仓库不能相同。' }); return false; }
    this.closePicker(); return this.#edit({ ...draft, ...(p.kind === 'FROM' ? { from: sel } : { to: sel }) });
  }
  get hasSpecificationInputs() { return this.#state.draft.lines.some(r => r.sku === null) || !!this.#state.pending.product || !!this.#state.pending.query.trim() || Object.values(this.#state.matrixQuantities).some(c => c.quantity !== '' && c.quantity !== '0'); }
  saveProposal(transferId: string | null): NativeTransferSaveProposal | null {
    const { draft, pending: p, replacement: rep, matrixQuantities: mq } = this.#state;
    if (this.#state.disposed || !this.#scope.active) return null;
    if (!draft.from || !draft.to) { this.#publish({ errors: [`请选择${!draft.from && !draft.to ? '调出仓库和调入仓库' : !draft.from ? '调出仓库' : '调入仓库'}。`], notice: '还没保存，已保留你填的内容。' }); return null; }
    try {
      if (rep && rep.originals.some(r => !draft.lines.includes(r))) throw Error();
      const lines: NativeTransferSaveProposal['lines'][number][] = [], coords = new Set<string>(), ptrs = new Set<string>();
      const append = (line: NativeTransferSaveProposal['lines'][number], coord: readonly string[]) => { const k = JSON.stringify(coord); if (coords.has(k) || line.existingLineId !== null && ptrs.has(line.existingLineId)) throw Error(); coords.add(k); if (line.existingLineId !== null) ptrs.add(line.existingLineId); lines.push(line); };
      for (const r of draft.lines.filter(r => !rep?.originals.includes(r))) {
        const s = transferProposalLineIdentity(r), c = [s.productId, s.colorId, s.fitId, s.sizeId];
        if (r.sku) append({ existingLineId: r.existingLineId ?? null, skuId: r.sku.id, quantity: r.quantity }, c);
        else { const g = r.product.sizeGroupId ? this.#sizeGroups.get(r.product.sizeGroupId) : undefined; if (!g || g.id !== r.specification.sizeGroup.id || !g.sizes.some(sz => sz.id === s.sizeId)) throw Error(); append({ existingLineId: r.existingLineId ?? null, spec: { productId: s.productId, colorId: s.colorId, fitId: s.fitId, sizeId: s.sizeId }, quantity: r.quantity }, c); }
      }
      for (const cell of Object.values(mq)) if (cell.quantity !== '' && cell.quantity !== '0') {
        if (!cell.product.sizeGroupId || !draft.lines.some(r => transferProposalRowKey(transferProposalLineIdentity(r)) === cell.rowKey && r.product?.id === cell.product.id)) throw Error();
        const spec = { productId: cell.product.id, colorId: cell.colorId, fitId: cell.fitId, sizeId: cell.sizeId };
        append({ existingLineId: null, spec, quantity: cell.quantity }, Object.values(spec));
      }
      if (p.product || p.query.trim() || rep) {
        if (!p.product?.sizeGroupId || p.query !== p.product.code || !p.color || !p.fit || p.phase !== 'ready' || p.unmapped.length) throw Error();
        const ptr = (sid: string) => { const m = rep?.originals.filter(r => transferProposalLineIdentity(r).sizeId === sid && transferProposalLineIdentity(r).sizeGroupId === p.product!.sizeGroupId) ?? []; if (m.length > 1) throw Error(); return m[0]?.existingLineId ?? null; };
        let filled = false;
        for (const [skuId, raw] of Object.entries(p.quantities)) if (raw !== '' && raw !== '0') {
          const sku = p.skus.find(r => r.id === skuId && r.productId === p.product!.id && r.colorId === p.color!.id && r.fitId === p.fit!.id && r.sizeGroupId === p.product!.sizeGroupId); if (!sku) throw Error();
          append({ existingLineId: ptr(sku.sizeId), skuId, quantity: raw }, [sku.productId, sku.colorId, sku.fitId, sku.sizeId]); filled = true;
        }
        for (const [sid, raw] of Object.entries(p.sizeQuantities)) if (raw !== '' && raw !== '0') {
          const spec = { productId: p.product.id, colorId: p.color.id, fitId: p.fit.id, sizeId: sid };
          append({ existingLineId: ptr(sid), spec, quantity: raw }, Object.values(spec)); filled = true;
        }
        if (!filled && !rep) throw Error();
      }
      const proposal = parseNativeTransferSaveProposal({ ...(draft.responsible ? { responsibleStaffId: draft.responsible.id } : draft.responsible === null ? { responsibleStaffId: null } : {}), transferId, businessDate: draft.businessDate, note: draft.note === '' ? null : draft.note, fromWarehouseId: draft.from.id, toWarehouseId: draft.to.id, lines });
      this.#publish({ errors: [], notice: null }); return freeze(proposal);
    } catch { this.#publish({ errors: ['请核对当前尺码组、行改选和数量；重复规格请在原行调整，原输入已保留。'], notice: '保存资料未通过校验，请核对日期、仓库、负责人及原行数量；原输入已保留，未发送业务命令。' }); return null; }
  }
  reset(discardConfirmed = false): boolean {
    if (this.#state.disposed || (this.#state.dirty || !!this.#state.replacement) && !discardConfirmed) return false;
    this.#savedLines.clear(); this.#cancelRead(); this.#cancelSkuRead(); this.#appendBasis = null; this.#rev++;
    this.#publish({ draft: empty(), dirty: false, picker: null, entry: null, matrixQuantities: {}, pending: emptyPending(), replacement: null, appendRequest: null, errors: [], notice: null }); return true;
  }
  cancel(discardConfirmed = false) { if (!this.reset(discardConfirmed)) return false; this.dispose(); return true; }
  readonly dispose = () => { if (this.#state.disposed) return; this.#savedLines.clear(); this.#cancelRead(); this.#cancelSkuRead(); this.#appendBasis = null; this.#scope.signal.removeEventListener('abort', this.dispose); this.#sizeGroups.clear(); this.#publish({ draft: empty(), dirty: false, disposed: true, picker: null, entry: null, matrixQuantities: {}, pending: emptyPending(), replacement: null, appendRequest: null, errors: [], notice: null }); this.#listeners.clear(); };
}
