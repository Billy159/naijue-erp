import { DOCUMENT_PREPARE_MAX_REQUEST_BYTES, DOCUMENT_PREPARED_RESPONSE_MAX_BYTES, DOCUMENT_PREPARE_MAX_LINES, DOCUMENT_PREPARE_MAX_NOTE_LENGTH } from '../../../../packages/application/src/document-payload-budget.ts';
import type { NativeSalesCreateProposal } from '../../../../packages/application/src/native-sales-preparation.ts';
import { businessDate, entityId, minorAmount, quantity } from '../../../../packages/domain/src/values.ts';
import { discountUnitPrice } from '../../../../packages/domain/src/sales-money.ts';
import type { ReadScope } from '../loading/read-scope.ts';
import { createHttpJsonQuery, HttpQueryError, type HttpQueryOptions } from '../transport/http-query.ts';
import { SalesEditorSession } from '../sales/commands/editor-session.ts';
import type { SalesDraftDto } from '../sales/commands/contracts.ts';
import { validateSalesDraft, frozenSnapshot } from '../sales/commands/validation.ts';
import { salesInputMoney } from '../sales/commands/form-model.ts';
import { SalesProposalSession, type SalesProposal } from './sales-proposal.ts';
export interface SalesCreatePreparation { prepareCreate(proposal: NativeSalesCreateProposal, signal: AbortSignal): Promise<SalesDraftDto> }
function moneyMinor(raw: string): string {
  if (typeof raw !== 'string' || raw.length > 102 || !/^\d+(?:\.\d{1,2})?$/.test(raw.trim())) throw new TypeError('Invalid explicit yuan amount.');
  const [whole, fraction = ''] = raw.trim().split('.'); const value = BigInt(whole!) * 100n + BigInt(fraction.padEnd(2, '0'));
  if (value > 999999999999999999n) throw new TypeError('Amount exceeds native money boundary.'); return value.toString();
}
const yuan = (raw: string) => salesInputMoney(moneyMinor(raw));
function tenths(raw: string): number {
  if (!/^\d{1,2}(?:\.\d)?$/.test(raw.trim())) throw new TypeError('Invalid explicit discount.');
  const [whole, fraction = '0'] = raw.trim().split('.'); const result = Number(whole) * 10 + Number(fraction);
  if (result > 100) throw new TypeError('Invalid explicit discount.'); return result;
}
export function salesPreparationIntent(proposal: SalesProposal): NativeSalesCreateProposal {
  if (!proposal.hall || !proposal.customer || !proposal.warehouse || !proposal.salesperson) throw new TypeError('Required current references missing.');
  return checkedIntent({ businessType: proposal.businessType, businessDate: proposal.businessDate, note: proposal.note === '' ? null : proposal.note,
    hallId: proposal.hall.id, customerId: proposal.customer.id, salespersonId: proposal.salesperson.id, warehouseId: proposal.warehouse.id,
    orderDiscount: yuan(proposal.orderDiscount), lines: proposal.lines.map(row => { if (row.pricingRule === null || row.isGift === null || row.zeroConfirmed === null) throw new TypeError('Read-only create preparation requires explicit pricing facts; incomplete drafts use native SAVE.'); if (!row.sku) throw new TypeError('Local specifications use the original SAVE proposal, never read-only preparation.'); return ({ skuId: row.sku.id, quantity: row.quantity,
      dealPrice: row.pricingRule === 'DISCOUNT' ? null : row.isGift ? '0.00' : yuan(row.dealPrice), pricingRule: row.pricingRule,
      discountTenths: row.pricingRule === 'DISCOUNT' ? tenths(row.discount) : null, isGift: row.isGift, zeroConfirmed: row.zeroConfirmed }); }),
    settlements: proposal.settlements.filter(row => !(row.amount.trim() !== '' && moneyMinor(row.amount) === '0')).map(row => { if (!row.method || !row.account || row.account.paymentMethodId !== row.method.id) throw new TypeError('Incomplete settlement selection.'); return { paymentAccountId: row.account.id, paymentMethodId: row.method.id, direction: row.direction, amount: yuan(row.amount) }; }) });
}
function keys(value: unknown, expected: readonly string[]): void {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype || Object.keys(value).sort().join() !== expected.toSorted().join()) throw new TypeError('Invalid native sales intent.');
}
function checkedIntent(input: NativeSalesCreateProposal): NativeSalesCreateProposal {
  const value = structuredClone(input);
  keys(value, ['businessType', 'businessDate', 'note', 'hallId', 'customerId', 'salespersonId', 'warehouseId', 'orderDiscount', 'lines', 'settlements']);
  if (!['SALE', 'RETURN', 'EXCHANGE'].includes(value.businessType) || value.note !== null && (typeof value.note !== 'string' || value.note.length > DOCUMENT_PREPARE_MAX_NOTE_LENGTH)) throw new TypeError('Invalid SALE intent.');
  businessDate(value.businessDate); entityId('hall', value.hallId); entityId('customer', value.customerId); entityId('warehouse', value.warehouseId); if (value.salespersonId !== null) entityId('staff', value.salespersonId);
  if (value.businessType !== 'SALE' && moneyMinor(value.orderDiscount) !== '0' || yuan(value.orderDiscount) !== value.orderDiscount || !Array.isArray(value.lines) || !value.lines.length || value.lines.length > DOCUMENT_PREPARE_MAX_LINES || !Array.isArray(value.settlements) || value.settlements.length > 3) throw new TypeError('Invalid bounded sales intent.');
  for (const row of value.lines) {
    keys(row, ['skuId', 'quantity', 'dealPrice', 'pricingRule', 'discountTenths', 'isGift', 'zeroConfirmed']); entityId('sku', row.skuId);
    if (!/^-?[1-9]\d{0,18}$/.test(row.quantity) || quantity(row.quantity) === 0n || typeof row.isGift !== 'boolean' || typeof row.zeroConfirmed !== 'boolean') throw new TypeError('Invalid sales line.');
    if (row.pricingRule === 'UNIT_PRICE') { if (row.discountTenths !== null || row.dealPrice === null || yuan(row.dealPrice) !== row.dealPrice || row.isGift && row.dealPrice !== '0.00') throw new TypeError('Ambiguous direct price.'); }
    else if (row.pricingRule !== 'DISCOUNT' || row.dealPrice !== null || !Number.isInteger(row.discountTenths) || row.discountTenths! < 0 || row.discountTenths! > 100) throw new TypeError('Ambiguous discount intent.');
  }
  if (value.businessType === 'SALE' && value.lines.some(row => row.quantity.startsWith('-'))) throw new TypeError('销售单只录正数量。换货请先开退货单，再另开销售单。');
  for (const row of value.settlements) {
    keys(row, ['paymentAccountId', 'paymentMethodId', 'direction', 'amount']); entityId('paymentAccount', row.paymentAccountId); entityId('paymentMethod', row.paymentMethodId);
    if (!['RECEIVE', 'REFUND'].includes(row.direction) || yuan(row.amount) !== row.amount) throw new TypeError('Invalid settlement intent.');
  }
  return frozenSnapshot(value);
}
const salesPreparationErrorCodes: Readonly<Record<number, readonly string[]>> = {
  409: ['SALES_REFERENCE_UNAVAILABLE', 'SKU_UNAVAILABLE', 'PRODUCT_PRICING_UNAVAILABLE', 'SALES_DISPLAYED_PRICE_CHANGED', 'SALES_SNAPSHOT_MISMATCH', 'RESPONSIBLE_STAFF_UNAVAILABLE'],
  413: ['SALES_PAYLOAD_TOO_LARGE'],
  422: ['BELOW_MINIMUM_PRICE', 'SETTLEMENT_MISMATCH', 'CREDIT_LIMIT_EXCEEDED', 'ZERO_PRICE_NOT_CONFIRMED'],
};
function salesPreparationNotice(error: unknown): string {
  if (error instanceof HttpQueryError) {
    if (error.kind === 'network' || error.kind === 'timeout') return '网络连接异常，尚未发送保存，请稍后重试。';
    if (error.kind === 'too-large' || error.code === 'SALES_PAYLOAD_TOO_LARGE') return '销货单明细过多，超出单次保存限制，请分单保存。';
    const byCode: Readonly<Record<string, string>> = {
      SALES_REFERENCE_UNAVAILABLE: '所选客户、仓库、营业员或收款账户已停用或不可用，请核对后重选。',
      SKU_UNAVAILABLE: '单据里有已停用或不可用的商品规格，请核对后重选。',
      PRODUCT_PRICING_UNAVAILABLE: '商品价格资料暂不可用，请核对后重试。',
      SALES_DISPLAYED_PRICE_CHANGED: '商品参考价刚有变动，请重新核对价格后再保存。',
      SALES_SNAPSHOT_MISMATCH: '商品规格资料刚有变动，请核对后重试。',
      RESPONSIBLE_STAFF_UNAVAILABLE: '所选负责人已离职或不可用，请重新选择。',
      BELOW_MINIMUM_PRICE: '有商品成交单价低于最低售价，营业员无法审核，请先保存草稿并联系仓库人员或管理员审核。',
      SETTLEMENT_MISMATCH: '收退款金额与应收金额不一致，请核对后再保存。',
      CREDIT_LIMIT_EXCEEDED: '预计总欠款超出客户销售信用额度，请先收款或调高信用额度后再审核。',
      ZERO_PRICE_NOT_CONFIRMED: '存在未确认的零价商品，请确认后再保存。',
    };
    if (byCode[error.code]) return byCode[error.code]!;
  }
  return '保存未通过校验（可能商品价格刚有变动或低于最低限价），已保留当前输入，请核对后重试。';
}
function checkedPreparation(value: unknown, intent: NativeSalesCreateProposal): SalesDraftDto {
  const draft = validateSalesDraft(value), h = draft.header;
  if (h.businessType !== intent.businessType || h.businessDate !== intent.businessDate || h.note !== intent.note || h.hallId !== intent.hallId || h.customerId !== intent.customerId || h.salespersonId !== intent.salespersonId || h.warehouseId !== intent.warehouseId || h.orderDiscount !== moneyMinor(intent.orderDiscount)
    || draft.lines.length !== intent.lines.length || draft.settlements.length !== intent.settlements.length) throw new TypeError('Preparation header does not match intent.');
  draft.lines.forEach((row, index) => {
    const original = intent.lines[index]!;
    if (row.skuId !== original.skuId || row.quantity !== original.quantity || row.lineNo !== index + 1 || row.pricingRule !== original.pricingRule || row.discountTenths !== original.discountTenths || row.isGift !== original.isGift || row.zeroConfirmed !== original.zeroConfirmed
      || original.dealPrice !== null && row.dealPrice !== moneyMinor(original.dealPrice) || (row.snapshot.barcode !== null && (typeof row.snapshot.barcode !== 'string' || !row.snapshot.barcode.trim()))) throw new TypeError('Preparation line does not match intent.');
  });
  draft.settlements.forEach((row, index) => { const original = intent.settlements[index]!; if (row.lineNo !== index + 1 || row.paymentAccountId !== original.paymentAccountId || row.paymentMethodId !== original.paymentMethodId || row.direction !== original.direction || row.amount !== moneyMinor(original.amount)) throw new TypeError('Preparation settlement does not match intent.'); });
  return draft;
}
export function createSalesPreparationHttpClient(options: HttpQueryOptions): SalesCreatePreparation {
  const http = createHttpJsonQuery({ ...options, maxResponseBytes: Math.min(options.maxResponseBytes ?? DOCUMENT_PREPARED_RESPONSE_MAX_BYTES, DOCUMENT_PREPARED_RESPONSE_MAX_BYTES) }, DOCUMENT_PREPARE_MAX_REQUEST_BYTES, salesPreparationErrorCodes);
  return Object.freeze({ prepareCreate(input: NativeSalesCreateProposal, signal: AbortSignal) {
    const intent = checkedIntent(input); return http.post('/sales/prepare-create', intent, signal, value => checkedPreparation(value, intent));
  } });
}
export { createSalesExistingPreparationHttpClient } from './existing-document-preparation.ts';
export type { SalesExistingPreparation } from './existing-document-preparation.ts';
export interface SalesCreateSnapshot { readonly preparing: boolean; readonly notice: string | null; readonly disposed: boolean; readonly nativeHandoff: boolean }
export class SalesNewDocumentSession {
  readonly proposal: SalesProposalSession; readonly editor: SalesEditorSession;
  readonly #scope: ReadScope; readonly #preparation: SalesCreatePreparation; readonly #onAccessFailure: ((error: HttpQueryError) => void) | undefined;
  readonly #listeners = new Set<() => void>(); #unsubscribe: () => void; #request: AbortController | null = null; #sequence = 0;
  #state: SalesCreateSnapshot = Object.freeze({ preparing: false, notice: null, disposed: false, nativeHandoff: false });
  constructor(options: { readonly scope: ReadScope; readonly proposal: SalesProposalSession; readonly editor: SalesEditorSession; readonly preparation: SalesCreatePreparation; readonly onAccessFailure?: (error: HttpQueryError) => void }) {
    if (!options.proposal.matchesIdentity(options.scope) || !options.editor.matchesIdentity(options.scope)) throw new TypeError('Sales preparation and commands must share identity.');
    this.proposal = options.proposal; this.editor = options.editor; this.#scope = options.scope; this.#preparation = options.preparation; this.#onAccessFailure = options.onAccessFailure;
    let previous = this.proposal.getSnapshot();
    this.#unsubscribe = this.proposal.subscribe(() => {
      const state = this.proposal.getSnapshot();
      if (state.disposed) this.dispose();
      else if (state.draft !== previous.draft || state.entries !== previous.entries || state.lineEdit !== previous.lineEdit) {
        previous = state; this.cancelPreparation();
      }
    });
    this.#scope.signal.addEventListener('abort', this.dispose, { once: true });
  }
  readonly getSnapshot = (): SalesCreateSnapshot => this.#state;
  readonly subscribe = (listener: () => void): (() => void) => { this.#listeners.add(listener); return () => { this.#listeners.delete(listener); }; };
  #publish(patch: Partial<SalesCreateSnapshot>): void { this.#state = Object.freeze({ ...this.#state, ...patch }); for (const listener of [...this.#listeners]) { try { listener(); } catch { /* Preserve invalidation. */ } } }
  cancelPreparation(): void { this.#sequence++; this.#request?.abort(); this.#request = null; if (!this.#state.disposed) this.#publish({ preparing: false, notice: null }); }
  async save(): Promise<boolean> {
    const command = this.editor.getSnapshot().command, retryRejectedCreate = command.write.phase === 'rejected' && command.write.command?.action === 'SAVE' && command.editor?.mode === 'CREATE';
    if (this.#state.disposed || this.#state.preparing || !this.#scope.active || !retryRejectedCreate && (this.#state.nativeHandoff || command.editor || !this.editor.canLeave())) return false;
    if (retryRejectedCreate && !(this.proposal.hasSpecificationInputs ? this.proposal.saveProposal(null) : this.proposal.validate())) return false;
    if (retryRejectedCreate) {
      if (!this.editor.discardEditor(true)) return false;
      this.#publish({ nativeHandoff: false, notice: null });
    }
    if (this.proposal.hasSpecificationInputs) {
      const intent = this.proposal.saveProposal(null); if (!intent) return false;
      const captured = this.proposal.getSnapshot(), sequence = ++this.#sequence, request = new AbortController(); this.#request = request;
      this.#publish({ preparing: true, notice: null });
      try {
        return await this.editor.commands.submitProposal(intent, () => !this.#state.disposed && this.#scope.active && !request.signal.aborted && sequence === this.#sequence
          && this.proposal.getSnapshot().draft === captured.draft && this.proposal.getSnapshot().entries === captured.entries && this.proposal.getSnapshot().lineEdit === captured.lineEdit);
      } finally {
        if (this.#request === request) this.#request = null;
        if (!this.#request && !this.#state.disposed) this.#publish({ preparing: false, nativeHandoff: !!this.editor.getSnapshot().command.editor || this.editor.commands.hasUnresolvedWrite, notice: this.editor.getSnapshot().command.write.phase === 'rejected' ? this.editor.getSnapshot().command.notice : null });
      }
    }
    const proposal = this.proposal.validate(); if (!proposal) return false;
    let intent: NativeSalesCreateProposal;
    try { intent = salesPreparationIntent(proposal); } catch { this.#publish({ notice: '价格或收退金额格式不正确（最多 3 笔收退款），请核对后再保存。' }); return false; }
    const sequence = ++this.#sequence, request = new AbortController(); this.#request = request;
    this.#publish({ preparing: true, notice: null });
    try {
      const prepared = await this.#preparation.prepareCreate(intent, AbortSignal.any([request.signal, this.#scope.signal]));
      if (request.signal.aborted || sequence !== this.#sequence || this.#state.disposed || !this.#scope.active || this.proposal.getSnapshot().draft !== proposal) return false;
      const draft = checkedPreparation(prepared, intent);
      proposal.lines.forEach((row, index) => { if (!row.isGift && row.pricingRule === 'DISCOUNT') {
        const refPrice = row.product.customerPrice ?? row.product.retailPrice;
        if (refPrice === null || draft.lines[index]!.referencePrice !== moneyMinor(refPrice)
          || draft.lines[index]!.dealPrice !== discountUnitPrice(minorAmount(moneyMinor(refPrice)), tenths(row.discount)).toString()) throw new TypeError('Current reference price changed.');
      } });
      if (!this.editor.openPreparedCreate(draft)) { this.#publish({ notice: '已有未解决单据，未发送新的保存命令。' }); return false; }
      this.#publish({ preparing: false, notice: null, nativeHandoff: true }); return await this.editor.save();
    } catch (error) {
      if (request.signal.aborted || sequence !== this.#sequence || this.#state.disposed || !this.#scope.active) return false;
      if (error instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(error.kind)) { this.#scope.dispose(); try { this.#onAccessFailure?.(error); } catch { /* Cleared first. */ } return false; }
      this.#publish({ notice: salesPreparationNotice(error) }); return false;
    } finally { if (this.#request === request) { this.#request = null; if (!this.#state.disposed) this.#publish({ preparing: false }); } }
  }
  readonly dispose = (): void => { if (this.#state.disposed) return; this.cancelPreparation(); this.#unsubscribe(); this.#scope.signal.removeEventListener('abort', this.dispose); this.#publish({ disposed: true, preparing: false, notice: null }); this.#listeners.clear(); };
}
