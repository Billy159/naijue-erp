import type { SalesDraft, SalesPricingRule } from '../../../../../packages/domain/src/index.ts';
import type { SalesAction, SalesResult } from '../../../../../packages/application/src/sales-service.ts';
import { parseNativeSalesSaveProposal, type NativeSalesSaveProposal } from '../../../../../packages/application/src/native-sales-preparation.ts';
import type { SalesDetailDto, SalesReader } from '../index.ts';
import type { ReadScope } from '../../loading/index.ts';
import { deepFreeze, exactRecord, isIsoTimestamp, isLowercaseUuid, isRequestKey, sameReadScope, type MaintenanceErrorKind, type MaintenanceErrorOutcome } from '../../transport/index.ts';
import { businessDate, quantity, minorAmount, entityId } from '../../../../../packages/domain/src/index.ts';
import { DOCUMENT_COMMAND_MAX_REQUEST_BYTES } from '../../../../../packages/application/src/shared-primitives.ts';
import { HttpQueryError, type HttpQueryOptions } from '../../transport/index.ts';
import { createCommandHttpTransport } from '../../transport/index.ts';
import { allocateSalesDiscount, discountUnitPrice } from '../../../../../packages/domain/src/index.ts';
import { isLegacyExchangeSale } from '../../current-form/shared.ts';
import { SalesExistingDocumentSession } from '../../current-form/documents.ts';
import type { createCurrentFormHttpReader } from '../../current-form/shared.ts';
import type { AuthenticationPrincipal } from '../../authentication/index.ts';
import type { CurrentSalesReferenceItem } from '../../../../../packages/application/src/current-form-ports.ts';
import type { DocumentResponsibleStaffCapability } from '../../application/contracts.ts';
import { salesDetailResponse } from '../index.ts';
export type { HttpQueryOptions } from '../../transport/index.ts';

type Wire<T> = T extends bigint ? string : T extends string ? string : T extends number ? number : T extends readonly (infer Item)[] ? readonly Wire<Item>[] : T extends object ? { readonly [K in keyof T]: Wire<T[K]> } : T;
export type SalesDraftDto = Omit<Wire<SalesDraft>, 'lines'> & { readonly lines: readonly (Omit<Wire<SalesDraft['lines'][number]>, 'isCurrent' | 'pricingRule'> & { readonly isCurrent: true; readonly pricingRule: SalesPricingRule | null })[] };
export type SalesCommandDto = { readonly action: 'SAVE'; readonly requestKey: string; readonly expectedVersion: number | null; readonly draft: SalesDraftDto }
  | { readonly action: 'SAVE'; readonly requestKey: string; readonly expectedVersion: number | null; readonly proposal: NativeSalesSaveProposal }
  | { readonly action: Exclude<SalesAction, 'SAVE'>; readonly requestKey: string; readonly expectedVersion: number; readonly salesId: string };
export type SalesCommandResultDto = Wire<SalesResult>;
export interface SalesCommandReceiptDto { readonly requestKey: string; readonly action: SalesAction; readonly status: 'COMMITTED'; readonly completedAt: string; readonly result: SalesCommandResultDto }
export interface SalesCommandClient { execute(command: SalesCommandDto, signal: AbortSignal): Promise<SalesCommandResultDto>; receipt(command: SalesCommandDto, signal: AbortSignal): Promise<SalesCommandReceiptDto> }
export type SalesCommandErrorKind = MaintenanceErrorKind;
export type SalesCommandOutcome = MaintenanceErrorOutcome;
export interface SalesSettlementDiagnostic { readonly netDue: string; readonly settled: string; readonly difference: string }
export function validatedSettlementDiagnostic(value: unknown): SalesSettlementDiagnostic | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const r = value as Record<string, unknown>, keys = ['netDue', 'settled', 'difference'] as const;
  if (Object.keys(r).length !== 3 || !keys.every(k => Object.hasOwn(r, k) && typeof r[k] === 'string' && /^-?(0|[1-9][0-9]{0,39})$/.test(r[k] as string) && r[k] !== '-0')) return null;
  const netDue = r.netDue as string, settled = r.settled as string, difference = r.difference as string;
  return BigInt(netDue) - BigInt(settled) !== BigInt(difference) || difference === '0' ? null : Object.freeze({ netDue, settled, difference });
}
export class SalesCommandError extends Error {
  readonly kind: SalesCommandErrorKind; readonly code: string; readonly outcome: SalesCommandOutcome; readonly status: number | null; readonly settlement: SalesSettlementDiagnostic | null;
  constructor(kind: SalesCommandErrorKind, code: string, outcome: SalesCommandOutcome, status: number | null = null, settlement: unknown = null) {
    super(({ 'invalid-request': '销货请求未通过校验。', unauthenticated: '登录已失效。', forbidden: '无权执行当前操作。', 'not-found': '未找到单据或操作回执。', conflict: '单据版本或状态已改变。', network: '连接中断。', timeout: '请求超时。', aborted: '已停止等待请求。', 'malformed-response': '服务器返回无效。', server: '服务器暂未完成请求。' } as const)[kind]);
    this.name = kind === 'aborted' ? 'AbortError' : 'SalesCommandError'; this.kind = kind; this.code = code; this.outcome = outcome; this.status = status;
    this.settlement = code === 'SETTLEMENT_MISMATCH' ? validatedSettlementDiagnostic(settlement) : null;
  }
}
export interface SalesCommandWorkspaceOptions { readonly documentListProfile?: 'source-confirmed-ordinary-documents-v1'; readonly scope: ReadScope; readonly client: SalesCommandClient; readonly reader: Pick<SalesReader, 'readDetail'>; readonly newRequestKey: () => string; readonly onAccessFailure: (error: SalesCommandError) => void }
export interface SalesCommandWriteState { readonly phase: 'idle' | 'submitting' | 'checking' | 'replaying' | 'uncertain' | 'rejected' | 'committed'; readonly command: SalesCommandDto | null; readonly result: SalesCommandResultDto | null; readonly receipt: SalesCommandReceiptDto | null; readonly recovery: 'unqueried' | 'absent' | 'failed' | 'found'; readonly error: SalesCommandError | null }
export interface SalesCommandEditor { readonly mode: 'CREATE' | 'EXISTING'; readonly salesId: string; readonly phase: 'ready' | 'loading' | 'error'; readonly detail: SalesDetailDto | null; readonly draft: SalesDraftDto | null; readonly current: SalesDetailDto | null; readonly readError: SalesCommandError | null }
export interface SalesCommandSnapshot { readonly editor: SalesCommandEditor | null; readonly write: SalesCommandWriteState; readonly stale: boolean; readonly disposed: boolean; readonly notice: string | null }
export interface SalesManualCreateCapability { readonly open: () => Promise<import('../../current-form/documents.ts').SalesNewDocumentSession>; readonly canLeave: () => boolean }
function invalid(): never { throw new TypeError('Invalid native sales command contract.'); }
export const frozenSnapshot = deepFreeze;
const obj = (v: unknown, keys: readonly string[]) => exactRecord(v, keys, 'Invalid native sales command contract.');
export const validSalesId = isLowercaseUuid;
export const validRequestKey = (v: unknown): v is string => isRequestKey(v) && v !== '.' && v !== '..';
const ver = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 1;
const exact = (v: unknown, unsigned = false): v is string => typeof v === 'string' && v.length <= 100 && (unsigned ? /^(?:0|[1-9]\d*)$/ : /^(?:0|[1-9]\d*|-[1-9]\d*)$/).test(v);
export interface SalesDraftValidationContext { readonly previous?: SalesDraftDto; readonly existingWire?: true; readonly requireCompletePricing?: true; readonly historicalSaleOrigin?: SalesDetailDto['historicalSaleOrigin'] }

export function validateSalesDraft(value: unknown, context: SalesDraftValidationContext = {}): SalesDraftDto {
  const copy = structuredClone(value) as SalesDraftDto, root = obj(copy, ['header', 'lines', 'settlements']);
  const h = root.header as SalesDraftDto['header'];
  if (!h || typeof h !== 'object' || !validSalesId(h.id) || typeof h.number !== 'string' || !h.number.length || !['SALE', 'RETURN', 'EXCHANGE'].includes(h.businessType)) invalid();
  businessDate(h.businessDate);
  if ((h.hallId !== null && !validSalesId(h.hallId)) || (h.hallId === null && !context.existingWire && context.previous?.header.hallId !== null) || !validSalesId(h.customerId) || (h.salespersonId !== null && !validSalesId(h.salespersonId)) || !validSalesId(h.warehouseId) || !exact(h.grossAmount) || !exact(h.orderDiscount, true) || !exact(h.netDue)) invalid();
  if (!Array.isArray(root.lines) || !root.lines.length || root.lines.length > 2000 || !Array.isArray(root.settlements) || root.settlements.length > 2000) invalid();
  for (const l of root.lines as SalesDraftDto['lines']) {
    if (!l || typeof l !== 'object' || !validSalesId(l.id) || !validSalesId(l.skuId) || l.salesId !== h.id || l.isCurrent !== true || !ver(l.lineNo) || !exact(l.quantity) || quantity(l.quantity) === 0n || !exact(l.dealPrice, true) || !exact(l.lineAmount)) invalid();
    if (context.requireCompletePricing && (l.pricingRule === null || l.zeroConfirmed === null || l.isGift === null || l.allocatedDiscount === null)) invalid();
  }
  for (const s of root.settlements as SalesDraftDto['settlements']) {
    if (!s || typeof s !== 'object' || !validSalesId(s.id) || s.salesId !== h.id || !validSalesId(s.paymentAccountId) || (s.paymentMethodId !== null && !validSalesId(s.paymentMethodId)) || (s.paymentMethodId === null && context.requireCompletePricing) || !exact(s.amount, true)) invalid();
  }
  return frozenSnapshot(copy);
}
export function validateSalesCommand(value: unknown): SalesCommandDto {
  const copy = structuredClone(value) as Record<string, unknown>, action = copy?.action;
  if (!['SAVE', 'APPROVE', 'UNAPPROVE', 'VOID'].includes(action as string)) invalid();
  const proposal = action === 'SAVE' && Object.hasOwn(copy, 'proposal');
  const row = obj(copy, ['action', 'requestKey', 'expectedVersion', action === 'SAVE' ? (proposal ? 'proposal' : 'draft') : 'salesId']);
  if (!validRequestKey(row.requestKey)) invalid();
  if (action === 'SAVE') {
    if (row.expectedVersion !== null && !ver(row.expectedVersion)) invalid();
    if (proposal) { const parsed = parseNativeSalesSaveProposal(row.proposal); if ((parsed.salesId === null) !== (row.expectedVersion === null)) invalid(); row.proposal = parsed; }
    else row.draft = validateSalesDraft(row.draft, row.expectedVersion === null ? {} : { existingWire: true });
  } else if (!ver(row.expectedVersion) || !validSalesId(row.salesId)) invalid();
  return frozenSnapshot(copy as unknown as SalesCommandDto);
}
export function validateSalesResult(value: unknown, command: SalesCommandDto): SalesCommandResultDto {
  const r = obj(value, ['operationId', 'salesId', 'version', 'status', 'ledgerEntryIds']);
  const salesId = command.action === 'SAVE' ? ('proposal' in command ? command.proposal.salesId : command.draft.header.id) : command.salesId;
  const expected = command.expectedVersion === null ? 1 : command.expectedVersion + 1;
  if (!validSalesId(r.operationId) || !validSalesId(r.salesId) || !ver(r.version) || (salesId !== null && r.salesId !== salesId) || r.version !== expected || r.status !== ({ SAVE: 'DRAFT', APPROVE: 'APPROVED', UNAPPROVE: 'DRAFT', VOID: 'VOID' } as const)[command.action] || !Array.isArray(r.ledgerEntryIds) || !r.ledgerEntryIds.every(validSalesId)) invalid();
  return frozenSnapshot(value as SalesCommandResultDto);
}
export function validateSalesReceipt(value: unknown, command: SalesCommandDto): SalesCommandReceiptDto {
  const r = obj(value, ['requestKey', 'action', 'status', 'completedAt', 'result']);
  if (r.requestKey !== command.requestKey || r.action !== command.action || r.status !== 'COMMITTED' || !isIsoTimestamp(r.completedAt)) invalid();
  return frozenSnapshot({ requestKey: command.requestKey, action: command.action, status: 'COMMITTED', completedAt: r.completedAt, result: validateSalesResult(r.result, command) });
}
export function draftFromSalesDetail(detail: SalesDetailDto, requireCompletePricing = false): SalesDraftDto {
  const h = detail.document.header;
  if (h.hallId === null && detail.stockBasis !== 'CUTOFF_HISTORY') invalid();
  return validateSalesDraft({ header: { id: h.id, number: h.number, businessType: h.businessType, businessDate: h.businessDate, hallId: h.hallId, customerId: h.customerId, salespersonId: h.salespersonId, warehouseId: h.warehouseId, grossAmount: h.grossAmount, orderDiscount: h.orderDiscount, netDue: h.netDue, note: h.note }, lines: detail.document.lines, settlements: detail.document.settlements }, { existingWire: true, ...(detail.historicalSaleOrigin ? { historicalSaleOrigin: detail.historicalSaleOrigin } : {}), ...(requireCompletePricing ? { requireCompletePricing: true } : {}) });
}
export const settlementBalanced = (draft: SalesDraftDto): boolean => draft.settlements.reduce((sum, r) => sum + (r.direction === 'RECEIVE' ? BigInt(r.amount) : -BigInt(r.amount)), 0n) === BigInt(draft.header.netDue);
const commandCodes: Readonly<Record<number, readonly string[]>> = {
  400: ['INVALID_HTTP_INPUT', 'INVALID_ID', 'INVALID_QUANTITY', 'INVALID_MONEY', 'INVALID_VERSION', 'INVALID_BUSINESS_DATE', 'INVALID_JSON'], 401: ['UNAUTHENTICATED'], 403: ['FORBIDDEN', 'DESTINATION_SCOPE_FORBIDDEN'], 404: ['DOCUMENT_NOT_FOUND', 'PRODUCT_NOT_FOUND'],
  409: ['UNKNOWN_SETTLEMENT_FACTS', 'HISTORICAL_SETTLEMENT_FACTS_MISSING', 'HISTORICAL_HALL_PROVENANCE_REQUIRED', 'HISTORICAL_SALE_TYPE_CHANGED', 'HISTORICAL_DISCOUNT_CHANGED', 'SALES_DISPLAYED_PRICE_CHANGED', 'SALES_PRICE_QUOTE_REQUIRED', 'PRODUCT_REFERENCE_UNAVAILABLE', 'PRODUCT_SIZE_GROUP_MISMATCH', 'PRODUCT_SPEC_CONFLICT', 'PRODUCT_DELETED', 'VERSION_CONFLICT', 'IDEMPOTENCY_CONFLICT', 'INVALID_STATE', 'HISTORICAL_POSTING_NOT_IMPLEMENTED', 'INVENTORY_NOT_READY', 'MISSING_POSTING_PROVENANCE', 'UNKNOWN_PRICING_FACTS', 'PRODUCT_PRICING_UNAVAILABLE', 'SKU_UNAVAILABLE', 'SETTLEMENT_METHOD_MISMATCH', 'IMMUTABLE_SETTLEMENT_METHOD', 'NATIVE_CATALOGUE_FACTS_UNAVAILABLE', 'SALES_REFERENCE_UNAVAILABLE', 'SALES_SNAPSHOT_MISMATCH', 'BARCODE_UNAVAILABLE', 'NATIVE_TRANSFER_SNAPSHOT_UNAVAILABLE'],
  413: ['BODY_TOO_LARGE', 'SALES_PAYLOAD_TOO_LARGE', 'PRODUCT_MAINTENANCE_TOO_LARGE'], 415: ['UNSUPPORTED_MEDIA_TYPE'],
  422: ['VERSION_STORAGE_OVERFLOW', 'MONEY_STORAGE_OVERFLOW', 'MONEY_OVERFLOW', 'MONEY_PRECISION', 'QUANTITY_OVERFLOW', 'INVALID_NUMBER', 'INVALID_BUSINESS_TYPE', 'INVALID_DISCOUNT', 'INVALID_LINES', 'INVALID_LINE', 'INVALID_PRICE', 'SETTLEMENT_LIMIT', 'INVALID_SETTLEMENT', 'SETTLEMENT_MISMATCH', 'INVALID_STOCK_EFFECT', 'INVALID_SALES_QUANTITY', 'INVALID_LINE_DISCOUNT', 'INVALID_ORDER_DISCOUNT', 'MIXED_SALES_ORDER_DISCOUNT', 'DISCOUNT_PRICE_MISMATCH', 'INVALID_GIFT_PRICE', 'ZERO_PRICE_NOT_CONFIRMED', 'BELOW_MINIMUM_PRICE', 'LINE_AMOUNT_MISMATCH', 'INVALID_ALLOCATION_ORDER', 'INDEPENDENT_RETURN_DISCOUNT', 'DISCOUNT_ALLOCATION_MISMATCH', 'DOCUMENT_AMOUNT_MISMATCH'], 500: ['INTERNAL_ERROR'],
};
const receiptCodes: Readonly<Record<number, readonly string[]>> = { 400: ['INVALID_HTTP_INPUT'], 401: ['UNAUTHENTICATED'], 403: ['FORBIDDEN', 'DESTINATION_SCOPE_FORBIDDEN'], 404: ['DOCUMENT_NOT_FOUND', 'RECEIPT_NOT_FOUND'], 500: ['INTERNAL_ERROR'] };

export function createSalesCommandHttpClient(options: HttpQueryOptions): SalesCommandClient {
  const { checked, request } = createCommandHttpTransport(options, {
    label: 'sales command', defaultMaxResponseBytes: 512 * 1024, maxMaxResponseBytes: 2 * 1024 * 1024, maxRequestBytes: DOCUMENT_COMMAND_MAX_REQUEST_BYTES,
    invalidInputCode: 'INVALID_SALES_COMMAND_INPUT', abortedCode: 'SALES_COMMAND_ABORTED', timeoutCode: 'SALES_COMMAND_TIMEOUT', earlyAuthFail: true, commandCodes, receiptCodes,
    allowErrorPayload: (_s, err, write) => Object.keys(err).length === 3 && Object.hasOwn(err, 'settlement') && err.code === 'SETTLEMENT_MISMATCH' && write,
    createError: (k, c, o, s, body) => new SalesCommandError(k, c, o, s, (body as { error?: { settlement?: unknown } } | undefined)?.error?.settlement),
    isError: (e): e is SalesCommandError => e instanceof SalesCommandError,
  });
  return Object.freeze({
    async execute(cmd, signal) { const input = checked(() => validateSalesCommand(cmd), true); return request('/sales/commands', signal, v => validateSalesResult(v, input), input); },
    async receipt(cmd, signal) { const input = checked(() => validateSalesCommand(cmd)); return request(`/sales/receipts/${encodeURIComponent(input.requestKey)}`, signal, v => validateSalesReceipt(v, input)); },
  } satisfies SalesCommandClient);
}
export interface SalesFormInput {
  readonly businessDate: string; readonly note: string; readonly orderDiscount: string;
  readonly lines: readonly { readonly id: string; readonly quantity: string; readonly dealPrice: string; readonly pricingRule: 'UNIT_PRICE' | 'DISCOUNT' | null; readonly discount: string; readonly isGift: boolean | null; readonly zeroConfirmed: boolean | null }[];
  readonly settlements: readonly { readonly id: string; readonly direction: 'RECEIVE' | 'REFUND'; readonly amount: string }[];
}
export type SalesFormResult = { readonly ok: true; readonly draft: SalesDraftDto } | { readonly ok: false; readonly errors: Readonly<Record<string, string>> };

export function salesInputMoney(value: string): string {
  const signed = BigInt(value), mag = signed < 0n ? -signed : signed;
  return `${signed < 0n ? '-' : ''}${mag / 100n}.${(mag % 100n).toString().padStart(2, '0')}`;
}
export function salesFormInput(draft: SalesDraftDto): SalesFormInput {
  draft = validateSalesDraft(draft, { previous: draft });
  return frozenSnapshot({
    businessDate: draft.header.businessDate, note: draft.header.note ?? '', orderDiscount: salesInputMoney(draft.header.orderDiscount),
    lines: draft.lines.map(l => ({ id: l.id, quantity: l.quantity, dealPrice: salesInputMoney(l.dealPrice), pricingRule: l.pricingRule, discount: l.discountTenths === null ? '' : `${Math.trunc(l.discountTenths / 10)}.${l.discountTenths % 10}`, isGift: l.isGift, zeroConfirmed: l.zeroConfirmed })),
    settlements: draft.settlements.map(r => ({ id: r.id, direction: r.direction as 'RECEIVE' | 'REFUND', amount: salesInputMoney(r.amount) })),
  });
}
function amount(raw: string): string {
  const v = raw.trim(); if (v.length > 102 || !/^\d+(?:\.\d{1,2})?$/.test(v)) throw new Error();
  const [w, f = ''] = v.split('.'), res = (BigInt(w!) * 100n + BigInt(f.padEnd(2, '0'))).toString();
  if (res.length > 100) throw new Error(); return res;
}
function discount(raw: string): number {
  const v = raw.trim(); if (!/^\d{1,2}(?:\.\d)?$/.test(v)) throw new Error();
  const [w, f = '0'] = v.split('.'), tenths = Number(w) * 10 + Number(f);
  if (tenths > 100) throw new Error(); return tenths;
}
const LINE_KEYS = ['id', 'quantity', 'dealPrice', 'pricingRule', 'discount', 'isGift', 'zeroConfirmed'] as const;
export function compileSalesForm(base: SalesDraftDto, input: SalesFormInput): SalesFormResult {
  const errors: Record<string, string> = {};
  const retained = <T extends { readonly id: string }>(orig: readonly T[], rows: readonly { readonly id: string }[]) => {
    let prev = -1; const out: T[] = [];
    for (const r of rows) { const idx = orig.findIndex(i => i.id === r.id); if (idx <= prev) return null; out.push(orig[idx]!); prev = idx; }
    return out;
  };
  const retainedLines = retained(base.lines, input.lines), retainedSettlements = retained(base.settlements, input.settlements);
  if (!retainedLines || !retainedSettlements) return { ok: false, errors: Object.freeze({ form: '原行身份或顺序无效，请重新读取；不能合并、替换或伪造原行。' }) };
  if (!retainedLines.length) return { ok: false, errors: Object.freeze({ form: '请至少保留一条实际商品明细。' }) };
  const origIn = salesFormInput(base);
  if (base.header.hallId === null && (input.orderDiscount !== origIn.orderDiscount || JSON.stringify(input.lines) !== JSON.stringify(origIn.lines) || JSON.stringify(input.settlements) !== JSON.stringify(origIn.settlements)))
    return { ok: false, errors: Object.freeze({ form: '营业厅归属待核；当前仅可修改备注和日期，原仓库、商品、数量、价格及收退款须保持不变。' }) };
  const signedSale = base.header.businessType === 'SALE' && base.lines.some(l => l.quantity.startsWith('-'));
  const incomplete = signedSale || base.lines.some(l => l.pricingRule === null || l.zeroConfirmed === null || l.isGift === null || l.allocatedDiscount === null);
  const unchanged = incomplete && input.orderDiscount === origIn.orderDiscount && input.lines.length === origIn.lines.length && input.lines.every((r, i) => { const o = origIn.lines[i]; return o !== undefined && LINE_KEYS.every(k => r[k] === o[k]); });
  let orderDiscount = base.header.orderDiscount;
  try { orderDiscount = amount(input.orderDiscount); if ((signedSale && orderDiscount !== base.header.orderDiscount) || (base.header.businessType !== 'SALE' && orderDiscount !== '0')) throw new Error(); }
  catch { errors.orderDiscount = base.header.businessType === 'SALE' ? '请输入非负金额，最多两位小数。' : '独立退货 / 换货不能使用整单优惠。'; }
  const lines = retainedLines.map((line, i) => {
    const raw = input.lines[i]!, oldRaw = origIn.lines.find(r => r.id === raw.id);
    if (oldRaw && LINE_KEYS.every(k => raw[k] === oldRaw[k])) return line;
    if (typeof raw.isGift !== 'boolean') errors[`line:${line.id}:isGift`] = '请明确选择赠品或普通商品；未知状态不能当作普通商品。';
    if (typeof raw.zeroConfirmed !== 'boolean') errors[`line:${line.id}:zeroConfirmed`] = '请明确确认普通商品的零价意图；原未知事实不会自动补为否。';
    let q = line.quantity, price = line.dealPrice, tenths: number | null = null;
    try { if (raw.quantity.length > 21 || !/^-?\d+$/.test(raw.quantity.trim())) throw new Error(); q = quantity(BigInt(raw.quantity.trim()).toString()).toString(); if (q === '0') throw new Error(); }
    catch { errors[`line:${line.id}:quantity`] = '退回用负整数，售出用正整数，数量不能为零。'; }
    try {
      if (typeof raw.isGift !== 'boolean' || typeof raw.zeroConfirmed !== 'boolean' || (raw.pricingRule !== 'UNIT_PRICE' && raw.pricingRule !== 'DISCOUNT')) throw new Error();
      if (raw.pricingRule === 'DISCOUNT') { tenths = discount(raw.discount); if (!raw.isGift && line.referencePrice === null) throw new Error(); price = raw.isGift ? '0' : discountUnitPrice(minorAmount(line.referencePrice!), tenths).toString(); }
      else price = raw.isGift ? '0' : amount(raw.dealPrice);
      if (raw.isGift) price = '0';
      if (!raw.isGift && price === '0' && !raw.zeroConfirmed) errors[`line:${line.id}:zeroConfirmed`] = '普通商品零价须明确确认，仍须通过服务端最低价校验。';
    } catch { errors[`line:${line.id}:price`] = raw.pricingRule === 'DISCOUNT' ? '折扣须为 0～10 折、最多一位小数，并有明确参考价。' : '请输入非负成交单价，最多两位小数。'; }
    return { ...line, quantity: q, dealPrice: price, pricingRule: raw.pricingRule, discountTenths: tenths, zeroConfirmed: raw.zeroConfirmed, isGift: raw.isGift, lineAmount: (BigInt(q) * BigInt(price)).toString() };
  });
  const nextSigned = base.header.businessType === 'SALE' && lines.some(l => l.quantity.startsWith('-'));
  if (nextSigned && !signedSale) errors.form = '销售单只录正数量。换货请先开退货单，再另开销售单。';
  const settlements = retainedSettlements.map((row, i) => {
    const raw = input.settlements[i]!; let value = row.amount;
    try { value = amount(raw.amount); if (!['RECEIVE', 'REFUND'].includes(raw.direction)) throw new Error(); } catch { errors[`settlement:${row.id}`] = '请输入非负收退金额，最多两位小数。'; }
    if (row.paymentMethodId === null && (raw.direction !== row.direction || value !== row.amount)) errors[`settlement:${row.id}`] = '原付款方式未知；修改收退明细前须明确实际付款方式。';
    return { ...row, direction: raw.direction, amount: value };
  });
  if (Object.keys(errors).length) return { ok: false, errors: Object.freeze(errors) };
  try {
    const gross = unchanged ? BigInt(base.header.grossAmount) : lines.reduce((s, l) => s + BigInt(l.lineAmount), 0n);
    const shares = unchanged || (signedSale && orderDiscount !== '0') ? null : base.header.businessType === 'SALE' && !nextSigned ? allocateSalesDiscount(lines.map(l => minorAmount(l.lineAmount)), minorAmount(orderDiscount)) : lines.map(() => 0n);
    return { ok: true, draft: validateSalesDraft({ header: { ...base.header, businessDate: input.businessDate, note: input.note === '' ? null : input.note, orderDiscount, grossAmount: gross.toString(), netDue: unchanged ? base.header.netDue : (gross - BigInt(orderDiscount)).toString() }, lines: shares === null ? lines : lines.map((l, i) => retainedLines.includes(l) && l.allocatedDiscount === null ? l : { ...l, allocatedDiscount: shares[i]!.toString() }), settlements }, { previous: base }) };
  } catch { return { ok: false, errors: Object.freeze({ form: '请检查有效日期、整单优惠不超过销售金额，以及当前明细金额。' }) }; }
}
export interface SalesEditorSnapshot { readonly command: SalesCommandSnapshot; readonly input: SalesFormInput | null; readonly errors: Readonly<Record<string, string>>; readonly preparing: boolean; readonly notice: string | null; readonly commitRevision: number; readonly viewOnly: boolean }
export interface SalesEditorSessionOptions extends SalesCommandWorkspaceOptions { readonly responsibleStaff?: DocumentResponsibleStaffCapability; readonly principal: AuthenticationPrincipal; readonly existingReader?: ReturnType<typeof createCurrentFormHttpReader> }

export class SalesEditorSession {
  get responsibleStaff(): DocumentResponsibleStaffCapability | undefined { return this.#options.responsibleStaff; }
  readonly responsibleAccessFailure = (kind: 'unauthenticated' | 'forbidden'): void => { this.#options.scope.dispose(); try { this.#options.onAccessFailure(new SalesCommandError(kind, kind === 'unauthenticated' ? 'UNAUTHENTICATED' : 'FORBIDDEN', 'read', kind === 'unauthenticated' ? 401 : 403)); } catch {} };
  readonly commands: SalesCommandWorkspace;
  readonly #options: SalesEditorSessionOptions; readonly #listeners = new Set<() => void>();
  #state: SalesEditorSnapshot; #existing: SalesExistingDocumentSession | null = null; #existingUnsubscribe: (() => void) | null = null;
  #baseline: string | null = null; #preparing: AbortController | null = null; #sequence = 0; #committedOperation: string | null = null; #unsubscribe: () => void;
  constructor(options: SalesEditorSessionOptions) {
    if (!options.principal || options.principal.accountId !== options.scope.identity.accountId) throw new TypeError('Current sales principal must match its session scope.');
    this.#options = Object.freeze({ ...options, principal: Object.freeze({ ...options.principal }) });
    this.commands = new SalesCommandWorkspace(options);
    this.#state = Object.freeze({ command: this.commands.getSnapshot(), input: null, errors: Object.freeze({}), preparing: false, notice: null, commitRevision: 0, viewOnly: false });
    this.#unsubscribe = this.commands.subscribe(() => {
      const cmd = this.commands.getSnapshot(); let commitRevision = this.#state.commitRevision;
      if (cmd.write.phase === 'committed' && cmd.write.result && cmd.write.result.operationId !== this.#committedOperation) { this.#committedOperation = cmd.write.result.operationId; commitRevision++; }
      if (cmd.disposed) { this.#clearExisting(); this.#sequence++; this.#preparing?.abort(); this.#preparing = null; this.#baseline = null; }
      this.#publish({ ...this.#state, command: cmd, commitRevision, ...(cmd.disposed ? { input: null, errors: Object.freeze({}), preparing: false, notice: null } : {}) });
    });
  }
  readonly getSnapshot = (): SalesEditorSnapshot => this.#state;
  readonly subscribe = (l: () => void): (() => void) => { this.#listeners.add(l); return () => { this.#listeners.delete(l); }; };
  matchesIdentity(scope: ReadScope): boolean { return !this.#state.command.disposed && sameReadScope(this.#options.scope, scope); }
  get canUseExistingProposal(): boolean {
    const s = this.#state.command, e = s.editor;
    return !this.#state.viewOnly && !!this.#options.existingReader && !s.disposed && e?.mode === 'EXISTING' && !!e.detail && !!e.draft && !!this.#state.input && this.commands.allowsDocumentBasis(e.detail) && e.detail.document.header.status === 'DRAFT' && e.detail.document.header.hallId !== null;
  }
  get historicalHallReferenceReader() { return this.#state.command.editor?.detail?.stockBasis === 'CUTOFF_HISTORY' ? this.#options.existingReader : undefined; }
  applyHistoricalHallWarehouse(hall: CurrentSalesReferenceItem, warehouse: CurrentSalesReferenceItem): boolean {
    const e = this.#state.command.editor;
    if (!this.editable || e?.mode !== 'EXISTING' || e.detail?.stockBasis !== 'CUTOFF_HISTORY' || !e.draft || hall.hallId !== hall.id || warehouse.hallId !== hall.id) return false;
    return this.commands.replaceDraft({ ...e.draft, header: { ...e.draft.header, hallId: hall.id, warehouseId: warehouse.id } });
  }
  get hasDirtyDraft(): boolean { return this.#state.command.write.phase !== 'committed' && (this.commands.hasDirtyDraft || (!!this.#state.input && (this.#state.command.editor?.mode === 'CREATE' || JSON.stringify(this.#state.input) !== this.#baseline)) || this.#existing?.hasDirtyDraft === true); }
  canLeave(): boolean { return !this.#state.preparing && !this.hasDirtyDraft && this.commands.canLeave() && this.#existing?.canLeave() !== false; }
  get existingDocument(): SalesExistingDocumentSession | null { return this.#existing; }
  prepareExistingDocument(): SalesExistingDocumentSession | null {
    const e = this.#state.command.editor;
    if (this.#existing && this.#existing.original === e?.detail && !this.#existing.getSnapshot().disposed) return this.#existing;
    if (!this.canUseExistingProposal || !this.editable || !e?.detail || !this.#state.input) return null;
    const dirty = this.hasDirtyDraft; this.#clearExisting();
    const model = new SalesExistingDocumentSession({ owner: this, scope: this.#options.scope, reader: this.#options.existingReader!, original: e.detail, input: this.#state.input, dirty });
    this.#existing = model; this.#existingUnsubscribe = model.subscribe(() => { if (this.#existing === model && !this.#state.command.disposed) this.#publish({ ...this.#state }); }); return model;
  }
  expireExistingIdentity(): void { this.#options.scope.dispose(); try { this.#options.onAccessFailure(new SalesCommandError('unauthenticated', 'UNAUTHENTICATED', 'read', 401)); } catch {} }
  get editable(): boolean { return !this.#state.viewOnly && this.#canEdit(); }
  #canEdit(): boolean { const { editor, write, stale, disposed } = this.#state.command; return !disposed && !this.#state.preparing && !!editor?.draft && editor.phase === 'ready' && !editor.current && !stale && !['submitting', 'checking', 'replaying', 'uncertain', 'committed'].includes(write.phase) && this.actionAllowed('SAVE'); }
  get canBeginEditing(): boolean { return this.#state.viewOnly && this.#state.command.editor?.mode === 'EXISTING' && this.#canEdit(); }
  beginEditing(): boolean { if (!this.canBeginEditing) return false; this.#publish({ ...this.#state, viewOnly: false }); return true; }
  get canCancelEditing(): boolean { const { editor, write, stale, disposed } = this.#state.command; return !this.#state.viewOnly && !this.#state.preparing && !disposed && editor?.mode === 'EXISTING' && !!editor.detail && !!editor.draft && !editor.current && !stale && !this.commands.hasUnresolvedWrite && write.phase !== 'committed' && this.actionAllowed('SAVE'); }
  async cancelEditing(discardEdits = false): Promise<boolean> {
    if (!this.canCancelEditing || (this.hasDirtyDraft && !discardEdits)) return false;
    const seq = ++this.#sequence; this.#publish({ ...this.#state, preparing: true, notice: null });
    try { if (!(await this.commands.readCurrent()) || seq !== this.#sequence || !this.#options.scope.active || !this.adoptCurrent(true)) return false; this.#publish({ ...this.#state, viewOnly: true }); return true; }
    finally { if (seq === this.#sequence && !this.#state.command.disposed) this.#publish({ ...this.#state, preparing: false }); }
  }
  actionAllowed(action: SalesCommandDto['action']): boolean {
    const { editor, disposed } = this.#state.command, p = this.#options.principal;
    if (disposed || !editor || !['ADMIN', 'WAREHOUSE', 'SALESPERSON'].includes(p.role)) return false;
    const h = editor.detail?.document.header ?? editor.draft?.header;
    if (!h || (editor.detail && isLegacyExchangeSale(editor.detail.document))) return false;
    if (p.role !== 'SALESPERSON') return true;
    if (p.hallId === null || p.hallId !== h.hallId || action === 'UNAPPROVE') return false;
    if (editor.detail) return editor.detail.document.header.createdByAccountId === p.accountId;
    return action === 'SAVE';
  }
  async openExisting(salesId: string): Promise<boolean> {
    if (!this.canLeave()) return false;
    this.#clearExisting(); this.#publish({ ...this.#state, viewOnly: false });
    const seq = ++this.#sequence, ok = await this.commands.openExisting(salesId);
    if (seq !== this.#sequence || !this.#options.scope.active) return false;
    this.#adoptInput(); return ok;
  }
  updateInput(input: SalesFormInput): boolean { if (!this.editable) return false; this.#publish({ ...this.#state, input: frozenSnapshot(input), errors: Object.freeze({}), notice: null }); return true; }
  async save(): Promise<boolean> {
    if (this.#existing?.getSnapshot().phase === 'ready') return this.#existing.save();
    if (!this.editable || !this.#state.input) return false;
    const res = compileSalesForm(this.#state.command.editor!.draft!, this.#state.input);
    if (!res.ok) { this.#publish({ ...this.#state, errors: res.errors, notice: '请先修正表单里的错误项后再保存。' }); return false; }
    if (!this.commands.replaceDraft(res.draft)) return false;
    if (!this.commands.hasDirtyDraft) { this.#baseline = JSON.stringify(this.#state.input); this.#notice('业务内容未改变，无需保存。'); return false; }
    return this.commands.submit('SAVE');
  }
  submit(action: Exclude<SalesCommandDto['action'], 'SAVE'>): Promise<boolean> {
    if (!this.actionAllowed(action) || this.#state.preparing) return Promise.resolve(false);
    if (this.hasDirtyDraft) { this.#notice('请先保存本次输入并重新读取、采用后，再执行审核或作废。'); return Promise.resolve(false); }
    return this.commands.submit(action);
  }
  adoptCurrent(discardEdits = false): boolean { if (this.hasDirtyDraft && !discardEdits) return false; const ok = this.commands.adoptCurrent(); if (ok) this.#adoptInput(); return ok; }
  discardEditor(discardEdits = false): boolean { if (this.hasDirtyDraft && !discardEdits) return false; const ok = this.commands.discardEditor(); if (ok) this.#adoptInput(); return ok; }
  suspend(): void { this.#sequence++; this.#preparing?.abort(); this.#preparing = null; this.commands.suspend(); this.#publish({ ...this.#state, preparing: false }); }
  dispose(): void { this.#sequence++; this.#preparing?.abort(); this.#preparing = null; this.#clearExisting(); this.commands.dispose(); this.#unsubscribe(); this.#listeners.clear(); }
  #clearExisting(): void { const m = this.#existing; this.#existing = null; this.#existingUnsubscribe?.(); this.#existingUnsubscribe = null; m?.dispose(); }
  #adoptInput(preserveExisting = false): void { if (!preserveExisting) this.#clearExisting(); const d = this.commands.getSnapshot().editor?.draft, input = d ? salesFormInput(d) : null; this.#baseline = input ? JSON.stringify(input) : null; this.#publish({ ...this.#state, input, errors: Object.freeze({}), notice: null, viewOnly: false }); }
  #notice(notice: string): void { if (!this.#state.command.disposed) this.#publish({ ...this.#state, notice }); }
  #publish(state: SalesEditorSnapshot): void { this.#state = Object.freeze(state); for (const l of [...this.#listeners]) try { l(); } catch {} }
}
const idle = (): SalesCommandWriteState => Object.freeze({ phase: 'idle', command: null, result: null, receipt: null, recovery: 'unqueried', error: null });
const busy = (w: SalesCommandWriteState) => ['submitting', 'checking', 'replaying'].includes(w.phase);
const safeReadError = (e: unknown): SalesCommandError => e instanceof SalesCommandError ? e : e instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(e.kind) ? new SalesCommandError(e.kind as 'unauthenticated' | 'forbidden', e.code, 'read', e.status) : new SalesCommandError('server', 'DETAIL_READ_FAILED', 'read');
const REJECT_MSG: Readonly<Record<string, string>> = { VERSION_CONFLICT: '这张单刚被其他人改过，已保留您填的内容，请刷新查看最新单据后再保存。', BELOW_MINIMUM_PRICE: '有商品的成交单价低于最低限价，请调高单价后再保存。', SKU_UNAVAILABLE: '单据里有已停用或不存在的商品规格，请核对后重选。', SALES_REFERENCE_UNAVAILABLE: '所选营业厅、客户、仓库、营业员或收款账户已停用，请重新选择。', INSUFFICIENT_STOCK: '出库仓库存不足，暂时无法审核。', SETTLEMENT_METHOD_MISMATCH: '所选资金账户和支付方式不匹配，请重新选择。', UNKNOWN_SETTLEMENT_FACTS: '收退款缺少支付方式信息，请补全后再保存。', HISTORICAL_SETTLEMENT_FACTS_MISSING: '历史单据缺少收退款记录，请补录实际收退款后再审核。', HISTORICAL_SALE_TYPE_CHANGED: '历史销货单不能更改业务类型。', LINE_AMOUNT_MISMATCH: '明细金额与数量、单价不一致，请检查后重试。', UNKNOWN_PRICING_FACTS: '部分历史明细缺少价格或赠品信息，请核对后重试。', HISTORICAL_DISCOUNT_CHANGED: '历史销货单不能更改原优惠金额。', MIXED_SALES_ORDER_DISCOUNT: '同时含正负数量的单据不能填整单优惠，请清零后重试。', IMMUTABLE_SETTLEMENT_METHOD: '该笔历史收退款的支付方式不可直接替换，请删除重录或保留原方式。' };

export class SalesCommandWorkspace {
  readonly #options: SalesCommandWorkspaceOptions; readonly #listeners = new Set<() => void>(); readonly #usedKeys = new Set<string>();
  #state: SalesCommandSnapshot = Object.freeze({ editor: null, write: idle(), stale: false, disposed: false, notice: null });
  #baseline: string | null = null; #stockBasis: SalesDetailDto['stockBasis'] | null = null; #knownDocument: Pick<SalesCommandResultDto, 'version' | 'status'> | null = null;
  #generation = 0; #read: AbortController | null = null; #write: AbortController | null = null; #writeInvoked = false;
  readonly #abort = () => this.dispose();
  constructor(options: SalesCommandWorkspaceOptions) {
    if (!options?.scope?.active || typeof options.client?.execute !== 'function' || typeof options.client.receipt !== 'function' || typeof options.reader?.readDetail !== 'function' || typeof options.newRequestKey !== 'function' || typeof options.onAccessFailure !== 'function') throw new TypeError('Explicit current sales command workspace dependencies are required.');
    this.#options = Object.freeze({ ...options }); options.scope.signal.addEventListener('abort', this.#abort, { once: true });
  }
  readonly getSnapshot = (): SalesCommandSnapshot => this.#state;
  readonly subscribe = (l: () => void): (() => void) => { if (this.#state.disposed) return () => {}; this.#listeners.add(l); return () => { this.#listeners.delete(l); }; };
  get ordinaryDocuments(): boolean { return this.#options.documentListProfile === 'source-confirmed-ordinary-documents-v1'; }
  allowsDocumentBasis(detail: SalesDetailDto): boolean { return this.ordinaryDocuments || detail.stockBasis === 'RUNTIME_LEDGER'; }
  get hasUnresolvedWrite(): boolean { return ['submitting', 'checking', 'replaying', 'uncertain'].includes(this.#state.write.phase); }
  get hasDirtyDraft(): boolean { const e = this.#state.editor; return !!e?.draft && this.#state.write.phase !== 'committed' && (e.mode === 'CREATE' || JSON.stringify(e.draft) !== this.#baseline); }
  canLeave(): boolean { return !this.hasUnresolvedWrite && !this.hasDirtyDraft; }
  async openExisting(salesId: string): Promise<boolean> {
    if (!validSalesId(salesId) || !this.#canReplace()) return false;
    this.#detachRead(); this.#baseline = null; this.#stockBasis = null; this.#knownDocument = null;
    this.#publish({ editor: Object.freeze({ mode: 'EXISTING', salesId, phase: 'ready', detail: null, draft: null, current: null, readError: null }), write: idle(), stale: false, disposed: false, notice: null });
    return this.#loadDetail(false);
  }
  replaceDraft(value: SalesDraftDto): boolean {
    const e = this.#state.editor;
    if (!this.#active() || !e || e.phase !== 'ready' || this.hasUnresolvedWrite || this.#state.write.phase === 'committed' || e.current || (e.detail && (!this.allowsDocumentBasis(e.detail) || e.detail.document.header.status !== 'DRAFT'))) return false;
    let draft: SalesDraftDto; try { draft = validateSalesDraft(value, e.detail ? { previous: draftFromSalesDetail(e.detail) } : {}); } catch { this.#notice('草稿不符合现有合同，输入未提交。'); return false; }
    if (draft.header.id !== e.salesId) return false;
    const prevS = new Map<string, SalesDetailDto['document']['settlements'][number]>(e.detail?.document.settlements.map(r => [r.id, r]));
    if (draft.settlements.some(r => { const p = prevS.get(r.id); return p && p.paymentAccountId === r.paymentAccountId && p.paymentMethodId !== r.paymentMethodId; })) { this.#notice('保留原收退账户及明细时，不能替换原付款方式编号。'); return false; }
    this.#publish({ ...this.#state, editor: Object.freeze({ ...e, draft }), notice: null }); return true;
  }
  submit(action: SalesCommandDto['action']): Promise<boolean> { return this.#submit(action); }
  submitProposal(value: NativeSalesSaveProposal, beforeDispatch?: () => boolean): Promise<boolean> {
    const e = this.#state.editor, h = e?.detail?.document.header;
    if (!this.#active() || this.hasUnresolvedWrite || this.#state.write.phase === 'committed' || this.#state.stale || e?.current || (e && e.phase !== 'ready')) return Promise.resolve(false);
    let proposal: NativeSalesSaveProposal; try { proposal = parseNativeSalesSaveProposal(value); } catch { this.#notice('规格及保存资料未通过校验，输入已保留，未发送请求。'); return Promise.resolve(false); }
    if (proposal.salesId === null ? e !== null : !e || e.mode !== 'EXISTING' || proposal.salesId !== e.salesId || !h || h.status !== 'DRAFT' || !e.detail || !this.allowsDocumentBasis(e.detail) || h.version >= Number.MAX_SAFE_INTEGER) return Promise.resolve(false);
    const cmd = this.#buildCommand(requestKey => ({ action: 'SAVE', requestKey, expectedVersion: h?.version ?? null, proposal }));
    return cmd ? this.#send(cmd, false, beforeDispatch) : Promise.resolve(false);
  }
  #buildCommand(make: (requestKey: string) => unknown): SalesCommandDto | null {
    try { const k = this.#options.newRequestKey(); if (!validRequestKey(k) || this.#usedKeys.has(k) || this.#usedKeys.size >= 1024) throw new Error(); const cmd = validateSalesCommand(make(k)); this.#usedKeys.add(k); return cmd; }
    catch { this.#notice('无法准备新的操作身份或合同，未发送请求。'); return null; }
  }
  async #submit(action: SalesCommandDto['action'], beforeDispatch?: () => boolean): Promise<boolean> {
    const e = this.#state.editor;
    if (!this.#active() || !e || e.phase !== 'ready' || this.hasUnresolvedWrite || this.#state.write.phase === 'committed' || e.current || this.#state.stale) return false;
    const detail = e.detail, h = detail?.document.header;
    if (detail && !this.allowsDocumentBasis(detail)) { this.#notice('这是系统切换前的历史单据，暂不支持修改或弃审。'); return false; }
    if (h && h.version >= Number.MAX_SAFE_INTEGER) return false;
    if (action === 'SAVE') { if (!e.draft || (h && h.status !== 'DRAFT') || (e.mode === 'EXISTING' && (!h || !this.hasDirtyDraft))) return false; }
    else {
      if (!h || h.status !== (action === 'UNAPPROVE' ? 'APPROVED' : 'DRAFT')) return false;
      if (this.hasDirtyDraft) { this.#notice('请先保存草稿并重新读取，再执行状态操作。'); return false; }
      if (action === 'APPROVE') {
        let persisted: SalesDraftDto; try { persisted = draftFromSalesDetail(detail!, !this.ordinaryDocuments); } catch { this.#notice('已保存单据缺少明确价格事实或原付款方式编号，无法审核。'); return false; }
        const histMissing = this.ordinaryDocuments && detail!.stockBasis === 'CUTOFF_HISTORY' && persisted.settlements.length === 0;
        if (!histMissing && !settlementBalanced(persisted)) {
          const settled = persisted.settlements.reduce((s, r) => s + (r.direction === 'RECEIVE' ? BigInt(r.amount) : -BigInt(r.amount)), 0n);
          this.#notice(settlementNotice(new SalesCommandError('invalid-request', 'SETTLEMENT_MISMATCH', 'not-sent', null, { netDue: persisted.header.netDue, settled: settled.toString(), difference: (BigInt(persisted.header.netDue) - settled).toString() })));
          return false;
        }
      }
    }
    const cmd = this.#buildCommand(requestKey => action === 'SAVE' ? { action, requestKey, expectedVersion: h?.version ?? null, draft: e.draft! } : { action, requestKey, expectedVersion: h!.version, salesId: e.salesId });
    return cmd ? this.#send(cmd, false, beforeDispatch) : false;
  }
  async checkReceipt(): Promise<boolean> {
    const orig = this.#state.write; if (!this.#active() || orig.phase !== 'uncertain' || !orig.command) return false;
    const gen = ++this.#generation, req = new AbortController(); this.#write = req;
    this.#publish({ ...this.#state, write: Object.freeze({ ...orig, phase: 'checking', error: null }) });
    if (!this.#current(gen, req, 'write')) return false;
    try {
      const receipt = validateSalesReceipt(await this.#options.client.receipt(orig.command, AbortSignal.any([this.#options.scope.signal, req.signal])), orig.command);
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
    this.#publish({ ...this.#state, write: Object.freeze({ ...w, phase: uncertain ? 'uncertain' : 'rejected', error: new SalesCommandError('aborted', 'WAIT_CANCELLED', uncertain ? 'uncertain' : 'not-sent') }), notice: uncertain ? '已停止等待，服务端可能已提交。请核实原操作，勿另建重复操作。' : '请求尚未调用，已取消本次提交。' }); return true;
  }
  readCurrent(): Promise<boolean> { return this.#active() && !this.hasUnresolvedWrite && (this.#state.editor?.mode === 'EXISTING' || this.#state.write.phase === 'committed') ? this.#loadDetail(true) : Promise.resolve(false); }
  adoptCurrent(): boolean {
    const e = this.#state.editor; if (!this.#active() || this.hasUnresolvedWrite || !e?.current || e.phase !== 'ready') return false;
    const draft = this.#editableDraft(e.current); this.#baseline = draft ? JSON.stringify(draft) : null;
    this.#publish({ editor: Object.freeze({ ...e, mode: 'EXISTING', detail: e.current, draft, current: null }), write: idle(), stale: false, disposed: false, notice: '已采用最新单据；原操作回执不代表当前单据内容。' }); return true;
  }
  discardEditor(): boolean { if (!this.#active() || this.hasUnresolvedWrite) return false; this.#detachRead(); this.#baseline = null; this.#stockBasis = null; this.#knownDocument = null; this.#publish({ editor: null, write: idle(), stale: false, disposed: false, notice: null }); return true; }
  suspend(): void { if (!this.#active()) return; this.cancelWaiting(); this.#detachRead(); const e = this.#state.editor; if (e?.phase === 'loading') this.#publish({ ...this.#state, editor: Object.freeze({ ...e, phase: 'error', readError: new SalesCommandError('aborted', 'DETAIL_DETACHED', 'read') }) }); }
  dispose(): void {
    if (this.#state.disposed) return;
    this.#generation++; this.#read?.abort(); this.#write?.abort(); this.#read = null; this.#write = null; this.#baseline = null; this.#stockBasis = null; this.#knownDocument = null; this.#usedKeys.clear();
    this.#options.scope.signal.removeEventListener('abort', this.#abort);
    this.#publish({ editor: null, write: idle(), stale: false, disposed: true, notice: '身份或权限已改变，旧身份单据草稿已清除。' }); this.#listeners.clear();
  }
  async #loadDetail(preserve: boolean): Promise<boolean> {
    const e = this.#state.editor; if (!this.#active() || !e || this.hasUnresolvedWrite) return false;
    const gen = ++this.#generation; this.#read?.abort(); const req = new AbortController(); this.#read = req;
    this.#publish({ ...this.#state, editor: Object.freeze({ ...e, phase: 'loading', readError: null }) });
    if (!this.#current(gen, req, 'read')) return false;
    try {
      const parameters = { salesId: entityId('sales', e.salesId) };
      const value = await this.#options.reader.readDetail({ parameters, signal: AbortSignal.any([this.#options.scope.signal, req.signal]), identity: this.#options.scope.identity, routeInstanceId: this.#options.scope.routeInstanceId, entityId: e.salesId });
      if (!this.#current(gen, req, 'read')) return false;
      const detail = frozenSnapshot(salesDetailResponse(value, parameters));
      if (this.#stockBasis !== null && detail.stockBasis !== this.#stockBasis) throw new SalesCommandError('malformed-response', 'CHANGED_STOCK_BASIS', 'read');
      const minV = Math.max(e.detail?.document.header.version ?? 0, e.current?.document.header.version ?? 0, this.#state.write.result?.version ?? 0, this.#knownDocument?.version ?? 0);
      const h = detail.document.header, known = this.#knownDocument;
      if (h.version < minV) throw new SalesCommandError('malformed-response', 'REGRESSING_VERSION', 'read');
      if (known && ((h.version === known.version && h.status !== known.status) || (known.status === 'VOID' && (h.status !== 'VOID' || h.version !== known.version)))) throw new SalesCommandError('malformed-response', 'INCONSISTENT_DOCUMENT_STATE', 'read');
      this.#stockBasis = detail.stockBasis; this.#knownDocument = Object.freeze({ version: h.version, status: h.status });
      const draft = preserve ? e.draft : this.#editableDraft(detail); if (!preserve) this.#baseline = draft ? JSON.stringify(draft) : null;
      this.#publish({ ...this.#state, editor: Object.freeze({ ...e, phase: 'ready', detail: preserve ? e.detail : detail, draft, current: preserve ? detail : null, readError: null }), notice: preserve ? '已读取当前单据；请明确采用后再操作，原请求未改变。' : !this.allowsDocumentBasis(detail) ? '历史单据尚未开放写入。' : null }); return true;
    } catch (err) {
      if (!this.#current(gen, req, 'read')) return false;
      const safe = safeReadError(err); this.#access(safe); if (!this.#active()) return false;
      this.#publish({ ...this.#state, editor: Object.freeze({ ...e, phase: 'error', readError: safe }) }); return false;
    } finally { if (this.#read === req) this.#read = null; }
  }
  async #send(command: SalesCommandDto, replay: boolean, beforeDispatch?: () => boolean): Promise<boolean> {
    if (!this.#active() || busy(this.#state.write)) return false;
    const gen = ++this.#generation, req = new AbortController(); this.#write = req; this.#writeInvoked = false;
    this.#publish({ ...this.#state, write: Object.freeze({ ...idle(), command, phase: replay ? 'replaying' : 'submitting' }), notice: null });
    try {
      await Promise.resolve(); if (!this.#current(gen, req, 'write')) return false;
      if (beforeDispatch) { let ok = false; try { ok = beforeDispatch() === true; } catch {} if (!this.#current(gen, req, 'write')) return false; if (!ok) { this.#publish({ ...this.#state, write: Object.freeze({ ...idle(), phase: 'rejected', command, error: new SalesCommandError('invalid-request', 'PROPOSAL_CHANGED_BEFORE_SUBMIT', 'not-sent') }), notice: '输入已变化，未发送保存；请重新准备后保存。' }); return false; } }
      this.#writeInvoked = true;
      const result = validateSalesResult(await this.#options.client.execute(command, AbortSignal.any([this.#options.scope.signal, req.signal])), command);
      if (!this.#current(gen, req, 'write')) return false;
      this.#accept(result, command, null); return true;
    } catch (err) {
      if (!this.#current(gen, req, 'write')) return false;
      const safe = err instanceof SalesCommandError ? err : new SalesCommandError('malformed-response', 'UNCONFIRMED_RESPONSE', 'uncertain');
      this.#access(safe); if (!this.#active()) return false;
      const uncertain = replay || !['not-sent', 'rejected'].includes(safe.outcome);
      const notice = uncertain ? '网络响应较慢，正在自动确认保存结果，请稍候。' : safe.code === 'HISTORICAL_HALL_PROVENANCE_REQUIRED' ? (command.action === 'SAVE' ? '这张销货单的营业厅信息无法核实，本次未保存。' : '这张销货单的营业厅信息无法核实，本次操作未完成。') : safe.code === 'SETTLEMENT_MISMATCH' ? settlementNotice(safe) : REJECT_MSG[safe.code] ?? '本次操作未能完成，请检查单据信息（如单价、收款、状态）后重试。';
      this.#publish({ ...this.#state, write: Object.freeze({ ...this.#state.write, phase: uncertain ? 'uncertain' : 'rejected', error: safe }), notice }); return false;
    } finally { if (this.#write === req) this.#write = null; }
  }
  #accept(result: SalesCommandResultDto, command: SalesCommandDto, receipt: SalesCommandReceiptDto | null): void {
    const count = this.#state.editor?.detail?.document.lines.length;
    if ((command.action === 'APPROVE' || command.action === 'UNAPPROVE') && count !== undefined && result.ledgerEntryIds.length !== count) throw new SalesCommandError('malformed-response', 'UNCONFIRMED_POSTING_COUNT', 'uncertain');
    this.#knownDocument = Object.freeze({ version: result.version, status: result.status });
    const editor = this.#state.editor ?? Object.freeze({ mode: 'EXISTING' as const, salesId: result.salesId, phase: 'ready' as const, detail: null, draft: null, current: null, readError: null });
    if (!this.#state.editor) this.#stockBasis = 'RUNTIME_LEDGER';
    this.#publish({ ...this.#state, editor, write: Object.freeze({ phase: 'committed', command, result, receipt, recovery: receipt ? 'found' : 'unqueried', error: null }), stale: true, notice: '已保存，正在刷新最新单据…' });
  }
  #editableDraft(d: SalesDetailDto): SalesDraftDto | null { if (!this.allowsDocumentBasis(d) || d.document.header.status !== 'DRAFT') return null; try { return draftFromSalesDetail(d); } catch { return null; } }
  #canReplace(): boolean { return this.#active() && !this.hasUnresolvedWrite && !this.hasDirtyDraft; }
  #active(): boolean { return this.#options.scope.active && !this.#state.disposed; }
  #current(gen: number, req: AbortController, ch: 'read' | 'write'): boolean { return this.#active() && gen === this.#generation && !req.signal.aborted && (ch === 'read' ? this.#read : this.#write) === req; }
  #detachRead(): void { this.#generation++; this.#read?.abort(); this.#read = null; }
  #access(e: SalesCommandError): void { if (!this.#active() || !['unauthenticated', 'forbidden'].includes(e.kind)) return; this.#options.scope.dispose(); try { this.#options.onAccessFailure(e); } catch {} }
  #notice(notice: string): void { if (this.#active()) this.#publish({ ...this.#state, notice }); }
  #publish(state: SalesCommandSnapshot): void { this.#state = Object.freeze(state); for (const l of [...this.#listeners]) try { l(); } catch {} }
}
function settlementNotice(error: SalesCommandError): string {
  const f = error.settlement; if (!f) return '实际收款减退款与应结净额不一致，不能审核。草稿已保留，请核实真实收退款。';
  const money = (v: string): string => { const a = BigInt(v), abs = a < 0n ? -a : a; return `${a < 0n ? '-' : ''}${abs / 100n}.${String(abs % 100n).padStart(2, '0')}`; };
  return `应结净额 ${money(f.netDue)} 元，实际收款减退款 ${money(f.settled)} 元，差额（应结减实收）${money(f.difference)} 元，尚未配平，不能审核。草稿已保留，请核实输入或补录真实收退款，不会自动生成收退款。`;
}
