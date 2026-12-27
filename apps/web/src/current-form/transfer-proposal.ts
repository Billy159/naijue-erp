import { immutableClone } from '../settings/maintenance-editor-core.ts';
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
type TransferProposalPicker = 'FROM' | 'TO' | 'PRODUCT' | 'SKU';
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
type TransferWarehouseSelection = Pick<CurrentTransferWarehouse, 'id' | 'name'>;
export function transferProposalRowKey(sku: { readonly productId: string; readonly colorId: string; readonly fitId: string; readonly sizeGroupId: string }): string { return JSON.stringify([sku.productId, sku.colorId, sku.fitId, sku.sizeGroupId]); }
interface TransferPendingEntry {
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
export interface TransferPendingRow {
  readonly id: string; readonly product: CurrentFormProduct;
  readonly color: { readonly id: string; readonly name: string } | null; readonly fit: { readonly id: string; readonly name: string } | null;
  readonly defaultFit?: { readonly id: string; readonly name: string } | null; readonly defaultFitSkus?: readonly DocumentFitSku[];
  readonly skus: readonly CurrentFormSku[]; readonly phase: 'loading' | 'ready' | 'error'; readonly sizeQuantities: Readonly<Record<string, string>>;
}
export interface TransferProposalSnapshot {
  readonly draft: TransferProposal; readonly dirty: boolean; readonly disposed: boolean;
  readonly errors: readonly string[]; readonly notice: string | null;
  readonly matrixQuantities: Readonly<Record<string, { readonly rowKey: string; readonly product: CurrentFormProduct; readonly colorId: string; readonly fitId: string; readonly sizeId: string; readonly sizeName: string; readonly quantity: string }>>;
  readonly pending: TransferPendingEntry; readonly pendingRows: readonly TransferPendingRow[];
  readonly replacement: { readonly key: string; readonly originals: readonly TransferProposalLine[]; readonly previousPending: TransferPendingEntry } | null;
  readonly appendRequest: { readonly kind: 'entry' | 'replace'; readonly quantity: string } | null;
  readonly entry: { readonly product: CurrentFormProduct; readonly skus: readonly CurrentFormSku[]; readonly page: number; readonly exactTotal: bigint } | null;
  readonly picker: { readonly kind: TransferProposalPicker; readonly search: string; readonly page: number;
    readonly product: CurrentFormProduct | null; readonly phase: 'loading' | 'ready' | 'error';
    readonly result: CurrentFormPage<Candidate> | null; readonly appendingCandidates?: true } | null;
}
const empty = (): TransferProposal => ({ businessDate: currentBusinessDate(), note: '', from: null, to: null, lines: [] });
function freeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) { Object.values(value).forEach(freeze); Object.freeze(value); } return value;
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
  #skuRead: AbortController | null = null; #skuSequence = 0; #rowSkuSequence = 0;
  #nextPendingRow = 0;
  readonly #rowSkuReads = new Map<string, { seq: number; controller: AbortController }>();
  #appendBasis: { draft: TransferProposal; pending: TransferPendingEntry; replacement: TransferProposalSnapshot['replacement']; matrixQuantities: TransferProposalSnapshot['matrixQuantities'] } | null = null;
  #state: TransferProposalSnapshot = freeze({ draft: empty(), dirty: false, disposed: false, errors: [], notice: null, picker: null, entry: null, matrixQuantities: {}, pending: emptyPending(), pendingRows: [], replacement: null, appendRequest: null });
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
      for (const group of page.items) this.#sizeGroups.set(group.id, immutableClone(group));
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
    if (!this.#seeded || this.#state.disposed || this.#state.draft !== reference || this.#state.replacement || this.#state.pending.product || this.#state.pending.query.trim() || this.#state.pendingRows.length > 0 || Object.values(this.#state.matrixQuantities).some(cell => cell.quantity !== '')) return false;
    this.#publish({ dirty: false, notice: null }); return true;
  }
  #publish(patch: Partial<TransferProposalSnapshot>): void {
    if (patch.draft || patch.pendingRows || patch.matrixQuantities) this.#lastScan = null;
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
    this.#sizeGroups.set(group.id, immutableClone(group));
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
    this.#sizeGroups.set(group.id, immutableClone(group));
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
  #lastScan: { prior: TransferProposalSnapshot; expected: TransferProposalSnapshot; skuId: string } | null = null;
  #undoRestoredRows = new Set<string>();
  scanOrigin(draft: TransferProposal) { return this.#lastScan?.expected.draft === draft ? this.#lastScan : null; }
  undoScan(expected: TransferProposalSnapshot, before: TransferProposalSnapshot): boolean {
    const current = this.#state;
    if (current.disposed || current.replacement || current.draft !== expected.draft ||
        current.matrixQuantities !== expected.matrixQuantities || current.pendingRows !== expected.pendingRows) return false;
    this.#revision++; this.#appendBasis = null;
    this.#publish({ draft: before.draft, matrixQuantities: before.matrixQuantities, pendingRows: before.pendingRows,
      dirty: before.dirty, errors: before.errors, notice: before.notice, appendRequest: null });
    return true;
  }
  deleteRowWithUndo(target: { pendingId: string } | { group: string }): (() => boolean) | null {
    const before = this.#state;
    const index = 'pendingId' in target ? before.pendingRows.findIndex(r => r.id === target.pendingId) : -1;
    const pending = before.pendingRows[index];
    const group = 'group' in target ? target.group : pending?.color && pending.fit && pending.product.sizeGroupId
      ? transferProposalRowKey({ productId: pending.product.id, colorId: pending.color.id, fitId: pending.fit.id, sizeGroupId: pending.product.sizeGroupId }) : null;
    const belongs = (line: TransferProposalLine) => transferProposalRowKey(transferProposalLineIdentity(line)) === group;
    const removed = pending ? [] : before.draft.lines.map((line, pos) => ({ line, pos })).filter(({ line }) => belongs(line));
    const cells = pending ? [] : Object.entries(before.matrixQuantities).filter(([, cell]) => cell.rowKey === group);
    if (!('pendingId' in target ? this.removePendingRow(target.pendingId) : this.removeGroup(target.group))) return null;
    let used = false;
    const sum = (a: string, b: string) => {
      const x = quantity(a.trim() || '0'), y = quantity(b.trim() || '0');
      if (x < 0n || y < 0n) throw Error();
      return quantity((x + y).toString()).toString();
    };
    return () => {
      const { draft, matrixQuantities, pendingRows, disposed, replacement } = this.#state;
      if (used || disposed || replacement || !this.#scope.active) return false;
      const matches = pendingRows.filter(r => r.color && r.fit && r.product.sizeGroupId &&
        transferProposalRowKey({ productId: r.product.id, colorId: r.color.id, fitId: r.fit.id, sizeGroupId: r.product.sizeGroupId }) === group);
      if (matches.length > 1 || matches[0] && matches[0].phase !== 'ready') return false;
      const lines = [...draft.lines], matrix = { ...matrixQuantities }, rows = [...pendingRows];
      let row = matches[0];
      try {
        for (const { line, pos } of removed) {
          const at = lines.findIndex(item => lineCoordinate(item) === lineCoordinate(line));
          const current = lines[at];
          if (!current) lines.splice(pos, 0, line);
          else {
            if (!belongs(current) || (line.sku && current.sku && line.sku.id !== current.sku.id) ||
                (line.existingLineId && current.existingLineId && line.existingLineId !== current.existingLineId)) return false;
            lines[at] = { ...(line.existingLineId ? line : current), quantity: sum(line.quantity, current.quantity) };
          }
        }
        for (const [key, cell] of cells) matrix[key] = matrix[key] ? { ...cell, quantity: sum(cell.quantity, matrix[key].quantity) } : cell;
        for (const [key, cell] of Object.entries(matrix)) {
          if (cell.rowKey !== group) continue;
          const at = lines.findIndex(item => belongs(item) && transferProposalLineIdentity(item).sizeId === cell.sizeId);
          const line = lines[at];
          if (line) {
            lines[at] = { ...line, quantity: sum(line.quantity, cell.quantity) };
            delete matrix[key];
          } else if (!lines.some(item => belongs(item) && item.product)) {
            const anchor = lines.findIndex(belongs);
            if (anchor < 0) return false;
            lines[anchor] = { ...lines[anchor]!, product: cell.product };
          }
        }
        if (pending && row) {
          const sizeQuantities = { ...row.sizeQuantities };
          for (const [id, raw] of Object.entries(pending.sizeQuantities)) sizeQuantities[id] = sum(sizeQuantities[id] ?? '', raw);
          rows[rows.indexOf(row)] = row = { ...row, sizeQuantities };
        } else if (pending) {
          row = pending.phase === 'loading' ? { ...pending, phase: 'error' } : pending;
          rows.splice(index, 0, row);
          if (row.phase !== 'ready' || !row.color || !row.fit) this.#undoRestoredRows.add(row.id);
        }
      } catch { return false; }
      if (lines.length > DOCUMENT_PREPARE_MAX_LINES) return false;
      used = true;
      if (row && lines.some(belongs)) {
        used = this.#mergePendingRowIntoDraft(row, undefined, { ...draft, lines }, matrix).ok;
        return used;
      }
      this.#revision++; this.#appendBasis = null;
      this.#publish({ draft: { ...draft, lines }, matrixQuantities: matrix, pendingRows: rows, dirty: true, errors: [], notice: null, appendRequest: null });
      return true;
    };
  }
  restoreSnapshot(expectedDraft: TransferProposal, expectedMatrix: TransferProposalSnapshot['matrixQuantities'], previousDraft: TransferProposal, previousMatrix: TransferProposalSnapshot['matrixQuantities']): boolean {
    if (this.#state.disposed || this.#state.replacement || this.#state.draft !== expectedDraft || this.#state.matrixQuantities !== expectedMatrix) return false;
    return this.#edit(previousDraft, previousMatrix);
  }
  selectWarehouseDirect(direction: 'FROM' | 'TO', warehouse: CurrentTransferWarehouse): boolean {
    if (this.#state.disposed) return false;
    const draft = this.#state.draft;
    if ((direction === 'FROM' ? draft.to : draft.from)?.id === warehouse.id) {
      this.#publish({ notice: '调出和调入仓库不能相同。' });
      return false;
    }
    this.closePicker();
    return this.#edit({ ...draft, ...(direction === 'FROM' ? { from: structuredClone(warehouse) } : { to: structuredClone(warehouse) }) });
  }
  async addPendingRowDirect(product: CurrentFormProduct): Promise<{ readonly ok: boolean; readonly rowId: string | null; readonly readyForQty: boolean }> {
    if (this.#state.disposed) return { ok: false, rowId: null, readyForQty: false };
    this.closePicker(); this.#cancelSkuRead();
    const rowId = `pending-row-${++this.#nextPendingRow}`, row: TransferPendingRow = { id: rowId, product: structuredClone(product), color: null, fit: null, skus: [], phase: 'loading', sizeQuantities: {} };
    this.#revision++; this.#appendBasis = null;
    this.#publish({ pending: emptyPending(), pendingRows: [...this.#state.pendingRows, row], dirty: true, errors: [], notice: null, appendRequest: null });
    await this.readPendingRowSkus(rowId);
    if (this.#state.disposed) return { ok: false, rowId: null, readyForQty: false };
    const now = this.#state.pendingRows.find(item => item.id === rowId);
    if (!now) return { ok: false, rowId: null, readyForQty: false };
    if (now.phase === 'ready' && now.skus.length && !now.color) {
      const colors = [...new Map(now.skus.map(sku => [sku.colorId, { id: sku.colorId, name: sku.colorName }])).values()];
      if (colors.length === 1) {
        this.selectPendingRowSpec(rowId, 'color', colors[0]!.id);
        const afterColor = this.#state.pendingRows.find(item => item.id === rowId);
        if (afterColor?.color && !afterColor.fit) {
          const fits = [...new Map(afterColor.skus.filter(sku => sku.colorId === afterColor.color!.id).map(sku => [sku.fitId, { id: sku.fitId, name: sku.fitName }])).values()];
          if (fits.length === 1) this.selectPendingRowSpec(rowId, 'fit', fits[0]!.id);
        }
      }
    }
    const latest = this.#state.pendingRows.find(item => item.id === rowId);
    return { ok: true, rowId, readyForQty: !!(latest?.color && latest?.fit) };
  }
  async readProductSkusComplete(productId: string, sizeGroupId: string, signal: AbortSignal): Promise<readonly CurrentFormSku[]> {
    if (this.#state.disposed || !this.#scope.active) return [];
    const merged = AbortSignal.any([signal, this.#scope.signal]);
    const typedProductId = entityId('product', productId);
    const complete = await readCompleteSkuPages(
      this.#skuPool,
      merged,
      (nextPage, operationSignal) => this.#reader.readProductSkus({ context: { kind: 'TRANSFER' }, productId: typedProductId, page: nextPage, pageSize: 20 }, operationSignal),
      1,
      typedProductId,
      sizeGroupId,
    );
    const known = new Map<string, CurrentFormSku>();
    for (const sku of complete.items) {
      if (sku.productId !== productId) throw new TypeError('Foreign product SKU.');
      known.set(sku.id, sku);
    }
    return [...known.values()];
  }
  async replacePendingRowProduct(rowId: string, product: CurrentFormProduct): Promise<{ readonly ok: boolean; readonly rowId: string | null; readonly readyForQty: boolean; readonly clearedQuantities: boolean }> {
    const existing = this.#state.pendingRows.find(item => item.id === rowId);
    if (this.#state.disposed || !existing) return { ok: false, rowId: null, readyForQty: false, clearedQuantities: false };
    if (existing.product.id === product.id) return { ok: true, rowId, readyForQty: !!(existing.color && existing.fit), clearedQuantities: false };
    this.closePicker(); this.#cancelSkuRead(); this.#cancelRowSkuRead(rowId);
    const sameGroup = Boolean(existing.product.sizeGroupId && product.sizeGroupId && existing.product.sizeGroupId === product.sizeGroupId);
    const hadQty = Object.values(existing.sizeQuantities).some(raw => raw.trim() !== '' && raw.trim() !== '0');
    const replaced: TransferPendingRow = {
      id: rowId,
      product: structuredClone(product),
      color: null,
      fit: null,
      skus: [],
      phase: 'loading',
      sizeQuantities: sameGroup ? { ...existing.sizeQuantities } : {},
    };
    this.#revision++; this.#appendBasis = null;
    this.#publish({
      pending: emptyPending(),
      pendingRows: this.#state.pendingRows.map(item => item.id === rowId ? replaced : item),
      dirty: true,
      errors: [],
      notice: !sameGroup && hadQty ? `已更换为「${product.code}」（尺码组不同，原尺码数量已清空，请重新填写）。` : null,
      appendRequest: null,
    });
    await this.readPendingRowSkus(rowId, { kind: 'pending', row: existing });
    if (this.#state.disposed) return { ok: false, rowId: null, readyForQty: false, clearedQuantities: !sameGroup && hadQty };
    const now = this.#state.pendingRows.find(item => item.id === rowId);
    if (!now || now.product.id !== product.id) return { ok: false, rowId: null, readyForQty: false, clearedQuantities: false };
    if (now.phase === 'ready' && now.skus.length && !now.color) {
      const colors = [...new Map(now.skus.map(sku => [sku.colorId, { id: sku.colorId, name: sku.colorName }])).values()];
      if (colors.length === 1) {
        this.selectPendingRowSpec(rowId, 'color', colors[0]!.id);
        const afterColor = this.#state.pendingRows.find(item => item.id === rowId);
        if (afterColor?.color && !afterColor.fit) {
          const fits = [...new Map(afterColor.skus.filter(sku => sku.colorId === afterColor.color!.id).map(sku => [sku.fitId, { id: sku.fitId, name: sku.fitName }])).values()];
          if (fits.length === 1) this.selectPendingRowSpec(rowId, 'fit', fits[0]!.id);
        }
      }
    }
    const latest = this.#state.pendingRows.find(item => item.id === rowId);
    return { ok: true, rowId, readyForQty: !!(latest?.color && latest?.fit), clearedQuantities: !sameGroup && hadQty };
  }
  replaceCommittedRowSpec(
    rowKey: string,
    kind: 'color' | 'fit',
    nextId: string,
    skus: readonly CurrentFormSku[],
    group: DictionarySizeGroup | undefined,
    confirmMerge = false,
  ): {
    readonly status: 'updated' | 'noop' | 'needs-merge' | 'error'; readonly targetRowKey?: string;
    readonly nextColor?: { readonly id: string; readonly name: string };
    readonly nextFit?: { readonly id: string; readonly name: string }; readonly movingQuantity?: string;
  } {
    if (this.#state.disposed) return { status: 'error' };
    const originals = this.#state.draft.lines.filter(row => transferProposalRowKey(transferProposalLineIdentity(row)) === rowKey);
    if (!originals.length) return { status: 'error' };
    const anchor = transferProposalLineIdentity(originals[0]!);
    const validSkus = skus.filter(sku => sku.productId === anchor.productId && sku.sizeGroupId === anchor.sizeGroupId);
    let nextColor: { readonly id: string; readonly name: string };
    let nextFit: { readonly id: string; readonly name: string };
    if (kind === 'color') {
      if (nextId === anchor.colorId) return { status: 'noop' };
      const picked = validSkus.find(sku => sku.colorId === nextId);
      if (!picked) {
        this.#publish({ notice: '所选颜色不在当前商品可用规格中，原行未修改。' });
        return { status: 'error' };
      }
      nextColor = { id: picked.colorId, name: picked.colorName };
      const keepOldFit = validSkus.some(sku => sku.colorId === nextColor.id && sku.fitId === anchor.fitId);
      if (keepOldFit) {
        nextFit = { id: anchor.fitId, name: anchor.fitName };
      } else {
        const colorFits = [...new Map(validSkus.filter(sku => sku.colorId === nextColor.id).map(sku => [sku.fitId, { id: sku.fitId, name: sku.fitName }])).values()];
        const choice = colorFits.length === 1
          ? colorFits[0]!
          : defaultDocumentFit(standardDocumentFitSkus(validSkus), nextColor.id);
        if (!choice) { this.#publish({ notice: '该颜色有多个版型且无法确定标准版，请先选择版型或新增明细。原行未修改。' }); return { status: 'error' }; }
        nextFit = choice;
      }
    } else {
      if (nextId === anchor.fitId) return { status: 'noop' };
      const picked = validSkus.find(sku => sku.colorId === anchor.colorId && sku.fitId === nextId)
        ?? validSkus.find(sku => sku.fitId === nextId);
      if (!picked) {
        this.#publish({ notice: '所选版型不在当前商品可用规格中，原行未修改。' });
        return { status: 'error' };
      }
      nextColor = { id: anchor.colorId, name: anchor.colorName };
      nextFit = { id: picked.fitId, name: picked.fitName };
    }
    const targetRowKey = transferProposalRowKey({
      productId: anchor.productId,
      colorId: nextColor.id,
      fitId: nextFit.id,
      sizeGroupId: anchor.sizeGroupId,
    });
    if (targetRowKey === rowKey) return { status: 'noop' };
    if (group && group.id === anchor.sizeGroupId) {
      this.#sizeGroups.set(group.id, immutableClone(group));
    }
    const typedGroupId = entityId('sizeGroup', anchor.sizeGroupId);
    const typedProductId = entityId('product', anchor.productId);
    const anchorProduct: CurrentFormProduct = originals[0]!.product
      ? { ...originals[0]!.product, sizeGroupId: originals[0]!.product.sizeGroupId ?? typedGroupId }
      : { id: typedProductId, code: anchor.productCode, name: anchor.productName, sizeGroupId: typedGroupId, retailPrice: null, minimumPriceAvailability: 'UNAVAILABLE' };

    const sourceBySize = new Map<string, { readonly sizeId: string; readonly sizeName: string; readonly quantity: string; readonly existingLineId?: string; readonly isMatrixOnly?: boolean }>();
    for (const orig of originals) {
      const id = transferProposalLineIdentity(orig);
      sourceBySize.set(id.sizeId, {
        sizeId: id.sizeId,
        sizeName: id.sizeName,
        quantity: orig.quantity,
        ...(orig.existingLineId ? { existingLineId: orig.existingLineId } : {}),
      });
    }
    for (const cell of Object.values(this.#state.matrixQuantities)) {
      if (cell.rowKey !== rowKey) continue;
      const trimmed = cell.quantity.trim();
      if (trimmed === '' || trimmed === '0') continue;
      const prior = sourceBySize.get(cell.sizeId);
      if (prior && prior.quantity.trim() !== '' && prior.quantity.trim() !== '0') {
        this.#publish({ notice: '同尺码存在冲突输入，请核对后再修改规格。' });
        return { status: 'error' };
      }
      sourceBySize.set(cell.sizeId, {
        sizeId: cell.sizeId,
        sizeName: cell.sizeName,
        quantity: cell.quantity,
        ...(prior?.existingLineId ? { existingLineId: prior.existingLineId } : {}),
        isMatrixOnly: !prior,
      });
    }

    const retained = this.#state.draft.lines.filter(row => !originals.includes(row));
    const hasTargetCollision = retained.some(row => transferProposalRowKey(transferProposalLineIdentity(row)) === targetRowKey)
      || Object.values(this.#state.matrixQuantities).some(cell => cell.rowKey === targetRowKey && cell.quantity.trim() !== '' && cell.quantity.trim() !== '0');

    if (hasTargetCollision && !confirmMerge) {
      let sum = 0n;
      for (const entry of sourceBySize.values()) {
        const t = entry.quantity.trim();
        if (/^[1-9]\d{0,18}$/.test(t)) sum += BigInt(t);
      }
      return { status: 'needs-merge', targetRowKey, nextColor, nextFit, movingQuantity: sum.toString() };
    }

    const nextMatrix = Object.fromEntries(
      Object.entries(this.#state.matrixQuantities).filter(([, cell]) => cell.rowKey !== rowKey),
    );
    const usedLineIds = new Set<string>(retained.flatMap(row => row.existingLineId ? [row.existingLineId] : []));
    const resolveTargetSku = (sizeId: string): CurrentFormSku | null => {
      const matches = validSkus.filter(sku => sku.colorId === nextColor.id && sku.fitId === nextFit.id && sku.sizeId === sizeId);
      if (matches.length > 1) throw new Error('AMBIGUOUS_SKU');
      return matches[0] ?? null;
    };

    try {
      if (!hasTargetCollision) {
        const insertAt = Math.min(
          Math.max(0, this.#state.draft.lines.findIndex(row => originals.includes(row))),
          retained.length,
        );
        const replacedLines: TransferProposalLine[] = [];
        for (const entry of sourceBySize.values()) {
          const resolvedSku = resolveTargetSku(entry.sizeId);
          const pointer = entry.existingLineId && !usedLineIds.has(entry.existingLineId)
            ? { existingLineId: entry.existingLineId }
            : {};
          if (resolvedSku) {
            if (retained.some(row => row.sku?.id === resolvedSku.id) || replacedLines.some(row => row.sku?.id === resolvedSku.id)) {
              throw new Error('DUPLICATE_SKU');
            }
            if (pointer.existingLineId) usedLineIds.add(pointer.existingLineId);
            const provenance = pointer.existingLineId ? this.#savedLines.get(pointer.existingLineId) : undefined;
            replacedLines.push({
              sku: resolvedSku,
              product: anchorProduct,
              quantity: entry.quantity,
              ...pointer,
              ...(provenance?.skuId === resolvedSku.id ? { sourceSnapshot: provenance.snapshot } : {}),
            });
          } else {
            const sizeObj = group?.sizes.find(sz => sz.id === entry.sizeId);
            if (entry.isMatrixOnly) {
              const trimmed = entry.quantity.trim();
              if (trimmed !== '' && trimmed !== '0') {
                nextMatrix[JSON.stringify([targetRowKey, entry.sizeId])] = {
                  rowKey: targetRowKey,
                  product: anchorProduct,
                  colorId: nextColor.id,
                  fitId: nextFit.id,
                  sizeId: entry.sizeId,
                  sizeName: sizeObj?.name ?? entry.sizeName,
                  quantity: entry.quantity,
                };
              }
            } else {
              if (!group || !sizeObj) throw new Error('SIZE_GROUP_UNAVAILABLE');
              if (pointer.existingLineId) usedLineIds.add(pointer.existingLineId);
              replacedLines.push({
                sku: null,
                product: anchorProduct,
                quantity: entry.quantity,
                ...pointer,
                specification: {
                  color: nextColor,
                  fit: nextFit,
                  size: { id: sizeObj.id, name: sizeObj.name },
                  sizeGroup: { id: group.id, name: group.name },
                },
              });
            }
          }
        }
        const nextLines = [...retained.slice(0, insertAt), ...replacedLines, ...retained.slice(insertAt)];
        if (nextLines.length > DOCUMENT_PREPARE_MAX_LINES) throw new Error('LINE_LIMIT');
        this.closePicker();
        const ok = this.#edit({ ...this.#state.draft, lines: nextLines }, nextMatrix);
        return ok ? { status: 'updated', targetRowKey, nextColor, nextFit } : { status: 'error' };
      }

      let nextLines = [...retained];
      for (const entry of sourceBySize.values()) {
        const rawSrc = entry.quantity.trim();
        if (rawSrc === '' || rawSrc === '0') continue;
        if (!/^[1-9]\d{0,18}$/.test(rawSrc)) throw new Error('INVALID_QTY');
        let addQty = quantity(rawSrc);
        const targetMatrixKey = JSON.stringify([targetRowKey, entry.sizeId]);
        const targetCell = nextMatrix[targetMatrixKey];
        if (targetCell && targetCell.quantity.trim() !== '') {
          const rawCell = targetCell.quantity.trim();
          if (!/^(?:0|[1-9]\d{0,18})$/.test(rawCell)) throw new Error('INVALID_QTY');
          addQty = quantity((addQty + quantity(rawCell)).toString());
        }
        delete nextMatrix[targetMatrixKey];
        const existingTarget = nextLines.find(row =>
          transferProposalRowKey(transferProposalLineIdentity(row)) === targetRowKey
          && transferProposalLineIdentity(row).sizeId === entry.sizeId,
        );
        const resolvedSku = resolveTargetSku(entry.sizeId);
        if (existingTarget) {
          const rawExisting = existingTarget.quantity.trim();
          const baseQty = rawExisting === '' || rawExisting === '0'
            ? 0n
            : (/^[1-9]\d{0,18}$/.test(rawExisting) ? quantity(rawExisting) : (() => { throw new Error('INVALID_QTY'); })());
          const mergedStr = quantity((baseQty + addQty).toString()).toString();
          nextLines = nextLines.map(row => row === existingTarget ? { ...row, quantity: mergedStr } : row);
        } else {
          const mergedStr = addQty.toString();
          const pointer = entry.existingLineId && !usedLineIds.has(entry.existingLineId)
            ? { existingLineId: entry.existingLineId }
            : {};
          if (resolvedSku) {
            if (nextLines.some(row => row.sku?.id === resolvedSku.id)) throw new Error('DUPLICATE_SKU');
            if (pointer.existingLineId) usedLineIds.add(pointer.existingLineId);
            const provenance = pointer.existingLineId ? this.#savedLines.get(pointer.existingLineId) : undefined;
            nextLines.push({
              sku: resolvedSku,
              product: anchorProduct,
              quantity: mergedStr,
              ...pointer,
              ...(provenance?.skuId === resolvedSku.id ? { sourceSnapshot: provenance.snapshot } : {}),
            });
          } else {
            const sizeObj = group?.sizes.find(sz => sz.id === entry.sizeId);
            if (!group || !sizeObj) throw new Error('SIZE_GROUP_UNAVAILABLE');
            if (pointer.existingLineId) usedLineIds.add(pointer.existingLineId);
            nextLines.push({
              sku: null,
              product: anchorProduct,
              quantity: mergedStr,
              ...pointer,
              specification: {
                color: nextColor,
                fit: nextFit,
                size: { id: sizeObj.id, name: sizeObj.name },
                sizeGroup: { id: group.id, name: group.name },
              },
            });
          }
        }
      }
      if (nextLines.length > DOCUMENT_PREPARE_MAX_LINES) throw new Error('LINE_LIMIT');
      this.closePicker();
      const ok = this.#edit({ ...this.#state.draft, lines: nextLines }, nextMatrix);
      return ok ? { status: 'updated', targetRowKey, nextColor, nextFit } : { status: 'error' };
    } catch {
      this.#publish({ notice: '规格切换未完成（数量无效、存在重复规格或超出 200 条上限），已保留原行数据。' });
      return { status: 'error' };
    }
  }
  async replaceCommittedRowWithProduct(
    rowKey: string,
    nextProduct: CurrentFormProduct,
  ): Promise<{ readonly ok: boolean; readonly rowId: string | null; readonly readyForQty: boolean; readonly clearedQuantities: boolean }> {
    if (this.#state.disposed) return { ok: false, rowId: null, readyForQty: false, clearedQuantities: false };
    const originals = this.#state.draft.lines.filter(row => transferProposalRowKey(transferProposalLineIdentity(row)) === rowKey);
    if (!originals.length) return { ok: false, rowId: null, readyForQty: false, clearedQuantities: false };
    const anchor = transferProposalLineIdentity(originals[0]!);
    if (anchor.productId === nextProduct.id) return { ok: true, rowId: null, readyForQty: true, clearedQuantities: false };

    const carried: Record<string, string> = {};
    for (const orig of originals) {
      const id = transferProposalLineIdentity(orig);
      const t = orig.quantity.trim();
      if (t !== '' && t !== '0') carried[id.sizeId] = orig.quantity;
    }
    for (const cell of Object.values(this.#state.matrixQuantities)) {
      if (cell.rowKey !== rowKey) continue;
      const t = cell.quantity.trim();
      if (t !== '' && t !== '0' && !carried[cell.sizeId]) carried[cell.sizeId] = cell.quantity;
    }
    const sameSizeGroup = Boolean(anchor.sizeGroupId && nextProduct.sizeGroupId && anchor.sizeGroupId === nextProduct.sizeGroupId);
    const hadQty = Object.keys(carried).length > 0;
    const retained = this.#state.draft.lines.filter(row => !originals.includes(row));
    const removedMatrixEntries = Object.entries(this.#state.matrixQuantities).filter(([, cell]) => cell.rowKey === rowKey);
    const nextMatrix = Object.fromEntries(
      Object.entries(this.#state.matrixQuantities).filter(([, cell]) => cell.rowKey !== rowKey),
    );
    const rowId = `pending-row-${++this.#nextPendingRow}`;
    const newRow: TransferPendingRow = {
      id: rowId,
      product: structuredClone(nextProduct),
      color: null,
      fit: null,
      skus: [],
      phase: 'loading',
      sizeQuantities: sameSizeGroup ? carried : {},
    };
    this.closePicker(); this.#cancelSkuRead();
    this.#revision++; this.#appendBasis = null;
    this.#publish({
      draft: { ...this.#state.draft, lines: retained },
      matrixQuantities: nextMatrix,
      pending: emptyPending(),
      pendingRows: [...this.#state.pendingRows, newRow],
      dirty: true,
      errors: [],
      notice: !sameSizeGroup && hadQty ? `已更换为「${nextProduct.code}」（尺码组不同，原尺码数量已清空，请重新填写）。` : null,
      appendRequest: null,
    });
    await this.readPendingRowSkus(rowId, { kind: 'committed', lines: originals, matrixEntries: removedMatrixEntries });
    if (this.#state.disposed) return { ok: false, rowId: null, readyForQty: false, clearedQuantities: !sameSizeGroup && hadQty };
    const now = this.#state.pendingRows.find(item => item.id === rowId);
    if (!now || now.product.id !== nextProduct.id) return { ok: false, rowId: null, readyForQty: false, clearedQuantities: false };
    if (now.phase === 'ready' && now.skus.length && !now.color) {
      const colors = [...new Map(now.skus.map(sku => [sku.colorId, { id: sku.colorId, name: sku.colorName }])).values()];
      if (colors.length === 1) {
        this.selectPendingRowSpec(rowId, 'color', colors[0]!.id);
        const afterColor = this.#state.pendingRows.find(item => item.id === rowId);
        if (afterColor?.color && !afterColor.fit) {
          const fits = [...new Map(afterColor.skus.filter(sku => sku.colorId === afterColor.color!.id).map(sku => [sku.fitId, { id: sku.fitId, name: sku.fitName }])).values()];
          if (fits.length === 1) this.selectPendingRowSpec(rowId, 'fit', fits[0]!.id);
        }
      }
    }
    const latest = this.#state.pendingRows.find(item => item.id === rowId);
    return { ok: true, rowId, readyForQty: !!(latest?.color && latest?.fit), clearedQuantities: !sameSizeGroup && hadQty };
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
  #cancelRowSkuRead(rowId: string): void { const active = this.#rowSkuReads.get(rowId); if (active) { active.controller.abort(); this.#rowSkuReads.delete(rowId); } }
  #cancelAllRowSkuReads(): void { this.#undoRestoredRows.clear(); for (const active of this.#rowSkuReads.values()) active.controller.abort(); this.#rowSkuReads.clear(); }
  async addPendingRowWithAutoSpecs(id: string): Promise<{ readonly ok: boolean; readonly rowId: string | null; readonly readyForQty: boolean }> {
    const p = this.#state.picker, product = p?.kind === 'PRODUCT' && (p.phase === 'ready' || p.appendingCandidates) ? p.result?.items.find(row => row.id === id) as CurrentFormProduct | undefined : undefined;
    if (this.#state.disposed || !product) return { ok: false, rowId: null, readyForQty: false };
    this.closePicker(); this.#cancelSkuRead();
    const rowId = `pending-row-${++this.#nextPendingRow}`, row: TransferPendingRow = { id: rowId, product, color: null, fit: null, skus: [], phase: 'loading', sizeQuantities: {} };
    this.#revision++; this.#appendBasis = null;
    this.#publish({ pending: emptyPending(), pendingRows: [...this.#state.pendingRows, row], dirty: true, errors: [], notice: null, appendRequest: null });
    await this.readPendingRowSkus(rowId);
    if (this.#state.disposed) return { ok: false, rowId: null, readyForQty: false };
    const now = this.#state.pendingRows.find(item => item.id === rowId);
    if (!now) return { ok: false, rowId: null, readyForQty: false };
    if (now.phase === 'ready' && now.skus.length && !now.color) {
      const colors = [...new Map(now.skus.map(sku => [sku.colorId, { id: sku.colorId, name: sku.colorName }])).values()];
      if (colors.length === 1) {
        this.selectPendingRowSpec(rowId, 'color', colors[0]!.id);
        const afterColor = this.#state.pendingRows.find(item => item.id === rowId);
        if (afterColor?.color && !afterColor.fit) {
          const fits = [...new Map(afterColor.skus.filter(sku => sku.colorId === afterColor.color!.id).map(sku => [sku.fitId, { id: sku.fitId, name: sku.fitName }])).values()];
          if (fits.length === 1) this.selectPendingRowSpec(rowId, 'fit', fits[0]!.id);
        }
      }
    }
    const latest = this.#state.pendingRows.find(item => item.id === rowId);
    return { ok: true, rowId, readyForQty: !!(latest?.color && latest?.fit) };
  }
  async retryPendingRow(rowId: string): Promise<void> {
    const row = this.#state.pendingRows.find(item => item.id === rowId);
    if (row?.phase !== 'error') return;
    await this.readPendingRowSkus(rowId);
    const loaded = this.#state.pendingRows.find(item => item.id === rowId);
    if (loaded?.phase !== 'ready' || loaded.product.id !== row.product.id) return;
    if (!loaded.color) {
      const colors = new Set(loaded.skus.map(sku => sku.colorId));
      if (colors.size === 1) this.selectPendingRowSpec(rowId, 'color', loaded.skus[0]!.colorId);
    }
    this.#settleRestoredRow(rowId);
  }
  #settleRestoredRow(rowId: string): void {
    if (!this.#undoRestoredRows.has(rowId)) return;
    const settled = this.#state.pendingRows.find(item => item.id === rowId);
    if (!settled || settled.phase !== 'ready' || !settled.color || !settled.fit || !settled.product.sizeGroupId) return;
    this.#undoRestoredRows.delete(rowId);
    const key = transferProposalRowKey({ productId: settled.product.id, colorId: settled.color.id, fitId: settled.fit.id, sizeGroupId: settled.product.sizeGroupId });
    if (this.#state.draft.lines.some(l => transferProposalRowKey(transferProposalLineIdentity(l)) === key)) {
      this.#mergePendingRowIntoDraft(settled);
      return;
    }
    const peer = this.#state.pendingRows.find(r => r.id !== settled.id && r.phase === 'ready' && r.color && r.fit && r.product.sizeGroupId &&
      transferProposalRowKey({ productId: r.product.id, colorId: r.color.id, fitId: r.fit.id, sizeGroupId: r.product.sizeGroupId }) === key);
    if (peer) {
      const sizeQuantities = { ...peer.sizeQuantities };
      for (const [id, raw] of Object.entries(settled.sizeQuantities)) {
        const a = quantity(raw.trim() || '0'), b = quantity((sizeQuantities[id] ?? '').trim() || '0');
        if (a > 0n || b > 0n) sizeQuantities[id] = quantity((a + b).toString()).toString();
      }
      this.#revision++; this.#appendBasis = null;
      this.#publish({ pendingRows: this.#state.pendingRows.filter(r => r.id !== settled.id).map(r => r.id === peer.id ? { ...r, sizeQuantities } : r), dirty: true, errors: [], notice: null, appendRequest: null });
    }
  }
  async readPendingRowSkus(
    rowId: string,
    rollback?:
      | { readonly kind: 'pending'; readonly row: TransferPendingRow }
      | { readonly kind: 'committed'; readonly lines: TransferProposal['lines']; readonly matrixEntries: ReadonlyArray<readonly [string, TransferProposalSnapshot['matrixQuantities'][string]]> },
  ): Promise<void> {
    const initial = this.#state.pendingRows.find(item => item.id === rowId);
    if (this.#state.disposed || !initial) return;
    let product = initial.product;
    this.#cancelRowSkuRead(rowId);
    const seq = ++this.#rowSkuSequence, controller = new AbortController();
    this.#rowSkuReads.set(rowId, { seq, controller });
    const signal = AbortSignal.any([controller.signal, this.#scope.signal]);
    const isCurrent = () => !signal.aborted && !this.#state.disposed && this.#rowSkuReads.get(rowId)?.seq === seq && this.#state.pendingRows.some(item => item.id === rowId);
    this.#publish({ pendingRows: this.#state.pendingRows.map(item => item.id === rowId ? { ...item, phase: 'loading' as const } : item) });
    try {
      if (!product.sizeGroupId) {
        const expectedId = product.id, found = await this.#reader.readProducts({ context: { kind: 'TRANSFER' }, search: product.code, page: 1, pageSize: 20 }, signal);
        if (!isCurrent()) return;
        const current = found.items.find(row => row.id === expectedId);
        if (!current?.sizeGroupId) throw new Error('CURRENT_PRODUCT_SIZE_GROUP_MISSING');
        product = current;
        this.#publish({ pendingRows: this.#state.pendingRows.map(item => item.id === rowId ? { ...item, product } : item) });
      }
      const productId = product.id, sizeGroupId = product.sizeGroupId; if (!sizeGroupId) throw new Error('CURRENT_PRODUCT_SIZE_GROUP_MISSING');
      const complete = await readCompleteSkuPages(this.#skuPool, signal, (nextPage, operationSignal) => this.#reader.readProductSkus({ context: { kind: 'TRANSFER' }, productId, page: nextPage, pageSize: 20 }, operationSignal), 1, productId, sizeGroupId);
      if (!isCurrent()) return;
      const all = complete.items, known = new Map<string, CurrentFormSku>();
      for (const sku of all) { if (sku.productId !== product.id) throw new TypeError('Foreign product SKU.'); known.set(sku.id, sku); }
      const now = this.#state.pendingRows.find(item => item.id === rowId); if (!now) return;
      if (known.size === 0) {
        const notice = `「${product.code} ${product.name}」暂无可用规格，请先在商品信息中维护规格后再录入。`;
        if (!rollback && Object.values(now.sizeQuantities).some(raw => raw.trim() && raw.trim() !== '0')) {
          this.#publish({ pendingRows: this.#state.pendingRows.map(item => item.id === rowId ? { ...item, phase: 'error' as const } : item), notice });
        } else if (rollback?.kind === 'pending') {
          this.#publish({
            pendingRows: this.#state.pendingRows.map(item => item.id === rowId ? rollback.row : item),
            notice,
          });
        } else if (rollback?.kind === 'committed') {
          this.#publish({
            draft: { ...this.#state.draft, lines: [...this.#state.draft.lines, ...rollback.lines] },
            matrixQuantities: { ...this.#state.matrixQuantities, ...Object.fromEntries(rollback.matrixEntries) },
            pendingRows: this.#state.pendingRows.filter(item => item.id !== rowId),
            notice,
          });
        } else {
          this.#publish({
            pendingRows: this.#state.pendingRows.filter(item => item.id !== rowId),
            notice,
          });
        }
        return;
      }
      const refreshDefault = !now.fit || !!now.defaultFit, defaultFitSkus = refreshDefault ? standardDocumentFitSkus(all) : (now.defaultFitSkus ?? []), defaultFit = refreshDefault ? defaultDocumentFit(defaultFitSkus, now.color?.id) : (now.defaultFit ?? null);
      this.#publish({ pendingRows: this.#state.pendingRows.map(item => item.id === rowId ? { ...item, product, ...(refreshDefault ? { fit: defaultFit, defaultFit, defaultFitSkus } : {}), phase: 'ready' as const, skus: [...known.values()] } : item) });
    } catch (error) {
      if (!isCurrent()) return;
      if (error instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(error.kind)) { this.#scope.dispose(); try { this.#onAccessFailure?.(error); } catch { /* cleared first */ } return; }
      this.#publish({ pendingRows: this.#state.pendingRows.map(item => item.id === rowId ? { ...item, phase: 'error' as const } : item), notice: error instanceof Error && error.message.startsWith('CURRENT_PRODUCT_SIZE_GROUP_') ? '商品实际所属尺码组缺失或不一致，未使用其他组；输入已保留。' : '实际规格未能读取，输入仍保留，可明确重试。' });
    } finally { if (this.#rowSkuReads.get(rowId)?.controller === controller) this.#rowSkuReads.delete(rowId); }
  }
  #mergePendingRowIntoDraft(row: TransferPendingRow, extraSku?: CurrentFormSku, draft = this.#state.draft, matrix = this.#state.matrixQuantities): { readonly ok: boolean; readonly nextSkuQty?: string } {
    if (!row.color || !row.fit || !row.product.sizeGroupId) return { ok: false };
    const rowKey = transferProposalRowKey({ productId: row.product.id, colorId: row.color.id, fitId: row.fit.id, sizeGroupId: row.product.sizeGroupId }), group = this.#sizeGroups.get(row.product.sizeGroupId), additions = new Map<string, bigint>();
    let nextLines = [...draft.lines], nextSkuQty: string | undefined; const nextMatrix = { ...matrix };
    try {
      for (const [sizeId, raw] of Object.entries(row.sizeQuantities)) { const trimmed = raw.trim(); if (trimmed === '' || trimmed === '0') continue; if (!/^[1-9]\d{0,18}$/.test(trimmed)) return { ok: false }; additions.set(sizeId, quantity(trimmed)); }
      if (extraSku) additions.set(extraSku.sizeId, (additions.get(extraSku.sizeId) ?? 0n) + 1n);
      for (const [sizeId, addQty] of additions) {
        const coordinate = JSON.stringify([row.product.id, row.color.id, row.fit.id, sizeId]), existing = nextLines.find(line => lineCoordinate(line) === coordinate), matrixKey = JSON.stringify([rowKey, sizeId]), cell = nextMatrix[matrixKey];
        let totalAdd = addQty;
        if (cell && cell.quantity !== '') { if (!/^(?:0|[1-9]\d{0,18})$/.test(cell.quantity)) throw Error(); totalAdd = quantity((totalAdd + quantity(cell.quantity)).toString()); }
        delete nextMatrix[matrixKey];
        const matches = row.skus.filter(s => s.productId === row.product.id && s.colorId === row.color!.id && s.fitId === row.fit!.id && s.sizeId === sizeId && s.sizeGroupId === row.product.sizeGroupId);
        if (matches.length > 1) throw Error();
        const resolvedSku = sizeId === extraSku?.sizeId ? extraSku : matches[0];
        if (existing) {
          if (!/^[1-9]\d{0,18}$/.test(existing.quantity) || (existing.sku && resolvedSku && existing.sku.id !== resolvedSku.id)) throw Error();
          const merged = quantity((quantity(existing.quantity) + totalAdd).toString()).toString();
          const provenance = existing.existingLineId ? this.#savedLines.get(existing.existingLineId) : undefined;
          const promoted: TransferProposalLine = existing.sku ? { ...existing, product: existing.product ?? row.product, quantity: merged }
            : resolvedSku ? { sku: resolvedSku, product: existing.product, quantity: merged, ...(existing.existingLineId ? { existingLineId: existing.existingLineId } : {}), ...(provenance?.skuId === resolvedSku.id ? { sourceSnapshot: provenance.snapshot } : {}) }
            : { ...existing, quantity: merged };
          nextLines = nextLines.map(line => line === existing ? promoted : line);
          if (sizeId === extraSku?.sizeId) nextSkuQty = merged;
        } else {
          const mergedStr = quantity(totalAdd.toString()).toString();
          if (resolvedSku) nextLines.push({ sku: resolvedSku, product: row.product, quantity: mergedStr });
          else { const sizeObj = group?.sizes.find(s => s.id === sizeId); if (!group || !sizeObj) throw Error(); nextMatrix[matrixKey] = { rowKey, product: row.product, colorId: row.color.id, fitId: row.fit.id, sizeId, sizeName: sizeObj.name, quantity: mergedStr }; }
          if (sizeId === extraSku?.sizeId) nextSkuQty = mergedStr;
        }
      }
      const belongs = (l: TransferProposalLine) => transferProposalRowKey(transferProposalLineIdentity(l)) === rowKey;
      if (Object.values(nextMatrix).some(c => c.rowKey === rowKey) && !nextLines.some(l => belongs(l) && l.product?.id === row.product.id)) {
        const anchor = nextLines.findIndex(belongs);
        if (anchor < 0) throw Error();
        nextLines[anchor] = { ...nextLines[anchor]!, product: row.product };
      }
      if (nextLines.length > DOCUMENT_PREPARE_MAX_LINES) throw Error();
    } catch { return { ok: false }; }
    this.#cancelRowSkuRead(row.id); this.#revision++; this.#appendBasis = null;
    this.#publish({ draft: { ...draft, lines: nextLines }, matrixQuantities: nextMatrix, pendingRows: this.#state.pendingRows.filter(item => item.id !== row.id), dirty: true, errors: [], notice: null, appendRequest: null });
    return { ok: true, ...(nextSkuQty !== undefined ? { nextSkuQty } : {}) };
  }
  selectPendingRowSpec(rowId: string, kind: 'color' | 'fit', id: string): boolean {
    const row = this.#state.pendingRows.find(item => item.id === rowId); if (this.#state.disposed || this.#state.replacement || !row || row.phase !== 'ready') return false;
    const sku = row.skus.find(item => kind === 'color' ? item.colorId === id : item.fitId === id); if (!sku) return false;
    let next: TransferPendingRow;
    if (kind === 'color') {
      const manualFit = row.defaultFit ? null : row.fit, manualStillValid = manualFit && row.skus.some(s => s.colorId === sku.colorId && s.fitId === manualFit.id);
      const colorFits = [...new Map(row.skus.filter(s => s.colorId === sku.colorId).map(s => [s.fitId, { id: s.fitId, name: s.fitName }])).values()];
      const defaultFit = !manualStillValid ? (colorFits.length === 1 ? colorFits[0]! : defaultDocumentFit(row.defaultFitSkus ?? standardDocumentFitSkus(row.skus), sku.colorId)) : null;
      next = { ...row, color: { id: sku.colorId, name: sku.colorName }, fit: manualStillValid ? manualFit : defaultFit, defaultFit };
    } else next = { ...row, fit: { id: sku.fitId, name: sku.fitName }, defaultFit: null };
    this.closePicker();
    this.#revision++; this.#appendBasis = null;
    this.#publish({ pendingRows: this.#state.pendingRows.map(item => item.id === rowId ? next : item), dirty: true, errors: [], notice: null, appendRequest: null });
    this.#settleRestoredRow(rowId);
    return true;
  }
  setPendingRowSizeQuantity(rowId: string, group: DictionarySizeGroup, sizeId: string, raw: string): boolean {
    const row = this.#state.pendingRows.find(item => item.id === rowId);
    if (this.#state.disposed || !row || !group.sizes.some(size => size.id === sizeId) || (row.product.sizeGroupId && row.product.sizeGroupId !== group.id)) return false;
    this.#sizeGroups.set(group.id, immutableClone(group)); this.#revision++; this.#appendBasis = null;
    this.#publish({ pendingRows: this.#state.pendingRows.map(item => item.id === rowId ? { ...item, sizeQuantities: { ...item.sizeQuantities, [sizeId]: raw } } : item), dirty: true, errors: [], notice: null, appendRequest: null });
    return true;
  }
  removePendingRow(rowId: string): boolean {
    if (this.#state.disposed || !this.#state.pendingRows.some(item => item.id === rowId)) return false;
    this.#undoRestoredRows.delete(rowId);
    this.#cancelRowSkuRead(rowId); this.#revision++; this.#appendBasis = null;
    this.#publish({ pendingRows: this.#state.pendingRows.filter(item => item.id !== rowId), dirty: true, errors: [], notice: null, appendRequest: null });
    return true;
  }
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
  async selectPendingProductDirect(product: CurrentFormProduct): Promise<{ readonly ok: boolean; readonly readyForQty: boolean }> {
    if (this.#state.disposed) return { ok: false, readyForQty: false };
    this.closePicker(); this.#cancelSkuRead(); this.#pending({ ...emptyPending(), product, query: product.code });
    await this.readPendingSkus(1);
    if (this.#state.disposed || this.#state.pending.product?.id !== product.id) return { ok: false, readyForQty: false };
    const now = this.#state.pending;
    if (now.phase === 'ready' && now.product && now.skus.length && !now.color) {
      const colors = [...new Map(now.skus.map(sku => [sku.colorId, { id: sku.colorId, name: sku.colorName }])).values()];
      if (colors.length === 1) {
        this.selectPendingSpec('color', colors[0]!.id);
        const afterColor = this.#state.pending;
        if (afterColor.color && !afterColor.fit) {
          const fits = [...new Map(afterColor.skus.filter(sku => sku.colorId === afterColor.color!.id).map(sku => [sku.fitId, { id: sku.fitId, name: sku.fitName }])).values()];
          if (fits.length === 1) this.selectPendingSpec('fit', fits[0]!.id);
        }
      }
    }
    const latest = this.#state.pending;
    return { ok: latest.phase === 'ready', readyForQty: !!(latest.color && latest.fit) };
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
        const prior = this.#state, { draft, matrixQuantities: matrix, pendingRows } = prior, sku = result.sku;
        const remember = () => { this.#lastScan = { prior, expected: this.#state, skuId: sku.id }; };
        const matchingPending = pendingRows.filter(row => row.product.id === sku.productId && row.color?.id === sku.colorId && row.fit?.id === sku.fitId);
        if (matchingPending.length > 1) return { ok: false, message: '同规格存在多条待录入行，请先合并或删除重复行后再扫码。' };
        if (matchingPending.length === 1) {
          const targetRow = matchingPending[0]!;
          if (targetRow.product.sizeGroupId && targetRow.product.sizeGroupId !== sku.sizeGroupId) return { ok: false, message: '原数量或规格尚未有效、存在冲突或已达上限，请先核对；未覆盖输入。' };
          if (targetRow.phase === 'loading') return { ok: false, message: '商品规格正在加载，请稍后再扫。' };
          const promoted = this.#mergePendingRowIntoDraft(targetRow, sku);
          if (promoted.ok) remember();
          if (!promoted.ok || !promoted.nextSkuQty) return { ok: false, message: '原数量或规格尚未有效、存在冲突或已达上限，请先核对；未覆盖输入。' };
          return { ok: true, message: `已录入 ${sku.skuCode || sku.productCode}，数量 ${promoted.nextSkuQty}。` };
        }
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
            : { sku, quantity: next, ...(cell ? { product: cell.product } : 'product' in result ? { product: result.product } : {}) };
          const nextMatrix = { ...matrix }; delete nextMatrix[matrixKey];
          const ok = this.#edit({ ...draft, lines: existing ? draft.lines.map(row => row === existing ? line : row) : [...draft.lines, line] }, nextMatrix);
          if (ok) remember();
          return { ok, message: ok ? `已录入 ${sku.skuCode || sku.productCode}，数量 ${next}。` : '当前草稿已关闭，未录入。' };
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
  /** Capture coordinates for the approved original SAVE, never a prepared SKU. */
  saveProposal(transferId: string | null): NativeTransferSaveProposal | null {
    const { draft, pending, pendingRows, replacement, matrixQuantities } = this.#state;
    if (this.#state.disposed || !this.#scope.active) return null;
    if (!draft.from || !draft.to) {
      this.#publish({ errors: [`请选择${!draft.from && !draft.to ? '调出仓库和调入仓库' : !draft.from ? '调出仓库' : '调入仓库'}。`], notice: '还没保存，已保留你填的内容。' }); return null;
    }
    class PendingRowValidationError extends Error {}
    try {
      if (replacement && replacement.originals.some(row => !draft.lines.includes(row))) throw Error();
      const lines: NativeTransferSaveProposal['lines'][number][] = [], coordinates = new Set<string>(), pointers = new Set<string>();
      const append = (line: NativeTransferSaveProposal['lines'][number], coordinate: readonly string[], duplicateMessage?: string) => {
        const key = JSON.stringify(coordinate);
        if (coordinates.has(key)) throw duplicateMessage ? new PendingRowValidationError(duplicateMessage) : Error();
        if (line.existingLineId !== null && pointers.has(line.existingLineId)) throw Error();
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
      for (const row of pendingRows) {
        if (row.phase === 'loading') throw new PendingRowValidationError(`「${row.product.code}」规格正在读取，请稍候再保存。`);
        if (row.phase === 'error') throw new PendingRowValidationError(`「${row.product.code}」规格读取失败，请先重试或删除该行。`);
        const activeSizes: Array<{ sizeId: string; raw: string }> = [];
        for (const [sizeId, raw] of Object.entries(row.sizeQuantities)) {
          const trimmed = raw.trim();
          if (trimmed === '' || trimmed === '0') continue;
          if (!/^[1-9]\d{0,18}$/.test(trimmed) || quantity(trimmed) <= 0n) {
            throw new PendingRowValidationError(`「${row.product.code}」数量须为正整数，请修正后再保存。`);
          }
          activeSizes.push({ sizeId, raw: trimmed });
        }
        if (!activeSizes.length) throw new PendingRowValidationError(`「${row.product.code}」尚未填写数量，请填写数量或删除该行。`);
        if (!row.color || !row.fit) {
          throw new PendingRowValidationError(`请先为「${row.product.code}」选择${!row.color && !row.fit ? '颜色和版型' : !row.color ? '颜色' : '版型'}。`);
        }
        const group = row.product.sizeGroupId ? this.#sizeGroups.get(row.product.sizeGroupId) : undefined;
        if (!row.product.sizeGroupId || !group) throw Error();
        const dupMsg = `「${row.product.code} ${row.color.name}/${row.fit.name}」与已有明细重复，请合并到同一行后再保存。`;
        for (const { sizeId, raw } of activeSizes) {
          if (!group.sizes.some(size => size.id === sizeId)) throw Error();
          const matches = row.skus.filter(sku => sku.productId === row.product.id && sku.colorId === row.color!.id && sku.fitId === row.fit!.id && sku.sizeId === sizeId && sku.sizeGroupId === row.product.sizeGroupId);
          if (matches.length > 1) throw Error();
          if (matches.length === 1) {
            const sku = matches[0]!;
            append({ existingLineId: null, skuId: sku.id, quantity: raw }, [sku.productId, sku.colorId, sku.fitId, sku.sizeId], dupMsg);
          } else {
            const spec = { productId: row.product.id, colorId: row.color.id, fitId: row.fit.id, sizeId };
            append({ existingLineId: null, spec, quantity: raw }, Object.values(spec), dupMsg);
          }
        }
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
    } catch (error) {
      if (error instanceof PendingRowValidationError) {
        this.#publish({ errors: [error.message], notice: '还没保存，已保留你填的内容。' });
        return null;
      }
      this.#publish({ errors: ['请核对当前尺码组、行改选和数量；重复规格请在原行调整，已填内容已保留。'], notice: '部分填写内容不合要求，请核对日期、仓库、负责人及明细数量；已填内容已保留，未发送保存。' }); return null;
    }
  }
  /** Explicit local validation/handoff only. The caller receives proposals, not authority. */
  validate(): TransferProposal | null {
    if (Object.values(this.#state.matrixQuantities).some(cell => cell.quantity !== '' && cell.quantity !== '0')) { this.#publish({ notice: '组内新尺码尚无真实 SKU，矩阵数量草稿已保留；未发送保存。' }); return null; }
    if (this.#state.disposed) return null;
    if (this.#state.draft.lines.some(row => row.sku === null) || this.#state.pendingRows.length > 0) { this.#publish({ notice: '请点击顶部「保存」来保存新添加的规格。' }); return null; }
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
    this.#publish({ errors, notice: errors.length ? '请先修正上方提示的填写问题后再保存。' : null });
    return errors.length ? null : draft;
  }
  reset(discardConfirmed = false): boolean {
    if (this.#state.disposed || (this.#state.dirty || !!this.#state.replacement) && !discardConfirmed) return false;
    if (!this.#seeded) this.#responsibleDefaultClosed = false;
    this.#savedLines.clear(); this.#cancelRead(); this.#cancelSkuRead(); this.#cancelAllRowSkuReads(); this.#appendBasis = null; this.#revision++; this.#publish({ draft: empty(), dirty: false, picker: null, entry: null, matrixQuantities: {}, pending: emptyPending(), pendingRows: [], replacement: null, appendRequest: null, errors: [], notice: null }); return true;
  }
  cancel(discardConfirmed = false): boolean { if (!this.reset(discardConfirmed)) return false; this.dispose(); return true; }
  /** Route/session owner must dispose on exit; identity invalidation clears all data immediately. */
  readonly dispose = (): void => {
    if (this.#state.disposed) return;
    this.#savedLines.clear(); this.#cancelRead(); this.#cancelSkuRead(); this.#cancelAllRowSkuReads(); this.#appendBasis = null; this.#scope.signal.removeEventListener('abort', this.dispose);
    this.#sizeGroups.clear(); this.#publish({ draft: empty(), dirty: false, disposed: true, picker: null, entry: null, matrixQuantities: {}, pending: emptyPending(), pendingRows: [], replacement: null, appendRequest: null, errors: [], notice: null }); this.#listeners.clear();
  };
}
