import type { SalesDraft, SalesPricingRule } from '../../../../../packages/domain/src/documents.ts';
import type { SalesAction, SalesResult } from '../../../../../packages/application/src/ports.ts';
import type { NativeSalesSaveProposal } from '../../../../../packages/application/src/native-sales-preparation.ts';
import type { SalesDetailDto, SalesReader } from '../contracts.ts';
import type { ReadScope } from '../../loading/read-scope.ts';

type Wire<T> = T extends bigint ? string : T extends string ? string : T extends number ? number
  : T extends readonly (infer Item)[] ? readonly Wire<Item>[] : T extends object ? { readonly [K in keyof T]: Wire<T[K]> } : T;
export type SalesDraftDto = Omit<Wire<SalesDraft>, 'lines'> & { readonly lines: readonly (Omit<Wire<SalesDraft['lines'][number]>, 'isCurrent' | 'pricingRule'> & {
  readonly isCurrent: true; readonly pricingRule: SalesPricingRule | null;
})[] };

export type SalesCommandDto = { readonly action: 'SAVE'; readonly requestKey: string; readonly expectedVersion: number | null; readonly draft: SalesDraftDto }
  | { readonly action: 'SAVE'; readonly requestKey: string; readonly expectedVersion: number | null; readonly proposal: NativeSalesSaveProposal }
  | { readonly action: 'APPROVE'; readonly requestKey: string; readonly expectedVersion: number; readonly salesId: string; readonly confirmNegativeStock?: true }
  | { readonly action: 'UNAPPROVE' | 'VOID'; readonly requestKey: string; readonly expectedVersion: number; readonly salesId: string };
export type SalesCommandResultDto = Wire<SalesResult>;
export interface SalesCommandReceiptDto {
  readonly requestKey: string; readonly action: SalesAction; readonly status: 'COMMITTED'; readonly completedAt: string; readonly result: SalesCommandResultDto;
}
export interface SalesCommandClient {
  execute(command: SalesCommandDto, signal: AbortSignal): Promise<SalesCommandResultDto>;
  receipt(command: SalesCommandDto, signal: AbortSignal): Promise<SalesCommandReceiptDto>;
}
export type SalesCommandErrorKind = 'invalid-request' | 'unauthenticated' | 'forbidden' | 'not-found' | 'conflict' | 'network' | 'timeout' | 'aborted' | 'malformed-response' | 'server';
export type SalesCommandOutcome = 'not-sent' | 'rejected' | 'uncertain' | 'read';
export interface SalesSettlementDiagnostic { readonly netDue: string; readonly settled: string; readonly difference: string }
export function validatedSettlementDiagnostic(value: unknown): SalesSettlementDiagnostic | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const keys = ['netDue', 'settled', 'difference'] as const;
  if (Object.keys(row).length !== 3 || !keys.every(key => Object.hasOwn(row, key) && typeof row[key] === 'string' && /^-?(0|[1-9][0-9]{0,39})$/.test(row[key] as string) && row[key] !== '-0')) return null;
  const netDue = row.netDue as string, settled = row.settled as string, difference = row.difference as string;
  if (BigInt(netDue) - BigInt(settled) !== BigInt(difference) || difference === '0') return null;
  return Object.freeze({ netDue, settled, difference });
}
export interface SalesCreditLimitDiagnostic { readonly creditLimit: string }
export function validatedCreditLimitDiagnostic(value: unknown): SalesCreditLimitDiagnostic | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (Object.keys(row).length !== 1 || !Object.hasOwn(row, 'creditLimit')) return null;
  const raw = row.creditLimit;
  if (typeof raw !== 'string' || !/^-?(0|[1-9][0-9]{0,39})$/.test(raw) || raw === '-0') return null;
  return Object.freeze({ creditLimit: raw });
}
export interface NegativeStockShortageDiagnostic {
  readonly warehouseId: string;
  readonly skuId: string;
  readonly currentQuantity: string;
  readonly deltaQuantity: string;
  readonly afterQuantity: string;
}
export interface NegativeStockDiagnostic {
  readonly allowNegativeStock: boolean;
  readonly shortages: readonly NegativeStockShortageDiagnostic[];
}
export function validatedNegativeStockDiagnostic(value: unknown): NegativeStockDiagnostic | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (Object.keys(row).length !== 2 || typeof row.allowNegativeStock !== 'boolean' || !Array.isArray(row.shortages) || row.shortages.length === 0) return null;
  const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  const intRe = /^-?(?:0|[1-9][0-9]{0,20})$/;
  const shortages: NegativeStockShortageDiagnostic[] = [];
  for (const item of row.shortages) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
    const s = item as Record<string, unknown>;
    if (Object.keys(s).length !== 5
      || typeof s.warehouseId !== 'string' || !uuidRe.test(s.warehouseId)
      || typeof s.skuId !== 'string' || !uuidRe.test(s.skuId)
      || typeof s.currentQuantity !== 'string' || !intRe.test(s.currentQuantity)
      || typeof s.deltaQuantity !== 'string' || !intRe.test(s.deltaQuantity)
      || typeof s.afterQuantity !== 'string' || !intRe.test(s.afterQuantity)) return null;
    shortages.push(Object.freeze({
      warehouseId: s.warehouseId,
      skuId: s.skuId,
      currentQuantity: s.currentQuantity,
      deltaQuantity: s.deltaQuantity,
      afterQuantity: s.afterQuantity,
    }));
  }
  return Object.freeze({ allowNegativeStock: row.allowNegativeStock, shortages: Object.freeze(shortages) });
}
export class SalesCommandError extends Error {
  readonly kind: SalesCommandErrorKind; readonly code: string; readonly outcome: SalesCommandOutcome; readonly status: number | null; readonly settlement: SalesSettlementDiagnostic | null; readonly creditLimit: SalesCreditLimitDiagnostic | null; readonly negativeStock: NegativeStockDiagnostic | null;
  constructor(kind: SalesCommandErrorKind, code: string, outcome: SalesCommandOutcome, status: number | null = null, settlement: unknown = null, creditLimit: unknown = null, negativeStock: unknown = null) {
    super(({ 'invalid-request': '销货单填写内容有误，请检查后重试。', unauthenticated: '登录已失效。', forbidden: '无权执行当前操作。', 'not-found': '未找到该单据或对应的保存记录。', conflict: '单据版本或状态已改变。', network: '连接中断。', timeout: '请求超时。', aborted: '已停止等待请求。', 'malformed-response': '服务器返回无效。', server: '服务器暂未完成请求。' } as const)[kind]);
    this.name = kind === 'aborted' ? 'AbortError' : 'SalesCommandError';
    this.kind = kind; this.code = code; this.outcome = outcome; this.status = status;
    this.settlement = code === 'SETTLEMENT_MISMATCH' ? validatedSettlementDiagnostic(settlement) : null;
    this.creditLimit = code === 'CREDIT_LIMIT_EXCEEDED' ? validatedCreditLimitDiagnostic(creditLimit) : null;
    this.negativeStock = (code === 'INSUFFICIENT_STOCK' || code === 'NEGATIVE_STOCK_CONFIRMATION_REQUIRED') ? validatedNegativeStockDiagnostic(negativeStock) : null;
  }
}
export interface SalesFormPreparationProvider {
  prepareCreate(signal: AbortSignal): Promise<SalesDraftDto>;
  prepareEdit(detail: SalesDetailDto, signal: AbortSignal): Promise<SalesDraftDto>;
}
export const salesCommandUiActivation = Object.freeze({ available: false, reason: 'NATIVE_FORM_PROVIDERS_UNAVAILABLE' } as const);
export interface SalesCommandWorkspaceOptions {
  readonly documentListProfile?: 'source-confirmed-ordinary-documents-v1';
  readonly scope: ReadScope;
  readonly client: SalesCommandClient;
  readonly reader: Pick<SalesReader, 'readDetail'>;
  readonly newRequestKey: () => string;
  readonly onAccessFailure: (error: SalesCommandError) => void;
}
export interface SalesCommandWriteState {
  readonly phase: 'idle' | 'submitting' | 'checking' | 'replaying' | 'uncertain' | 'rejected' | 'committed';
  readonly command: SalesCommandDto | null; readonly result: SalesCommandResultDto | null;
  readonly receipt: SalesCommandReceiptDto | null;
  readonly recovery: 'unqueried' | 'absent' | 'failed' | 'found'; readonly error: SalesCommandError | null;
}
export interface SalesCommandEditor {
  readonly mode: 'CREATE' | 'EXISTING'; readonly salesId: string;
  readonly phase: 'ready' | 'loading' | 'error';
  readonly detail: SalesDetailDto | null; readonly draft: SalesDraftDto | null;
  readonly current: SalesDetailDto | null; readonly readError: SalesCommandError | null;
}
export interface SalesCommandSnapshot {
  readonly editor: SalesCommandEditor | null; readonly write: SalesCommandWriteState;
  readonly stale: boolean; readonly disposed: boolean; readonly notice: string | null;
}

export interface SalesManualCreateCapability {
  readonly open: () => Promise<import('../../current-form/sales-create.ts').SalesNewDocumentSession>;
  readonly canLeave: () => boolean;
}
