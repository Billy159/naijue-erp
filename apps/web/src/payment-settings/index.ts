import type { QueryRead } from '../loading/index.ts';
import type { ReadScope } from '../loading/index.ts';
import type { SettingsDirectoryReader, SettingsReference, SettingsErrors } from '../settings/stores/index.ts';
import { MaintenanceClientError, KeyedEditorController, validateMaintenanceCommandReceipt, validateMaintenanceMutationResult, createKeyedWorkspace, deepFreeze, type MaintenanceErrorKind, type KeyedEditorWriteState, type KeyedEditorSnapshot, type KeyedEditorOptions } from '../transport/index.ts';
import { validateSettingsName } from '../settings/stores/index.ts';
import { parsePaymentCommand } from '../../../../packages/application/src/payment-maintenance-service.ts';
import { HttpQueryError, type HttpQueryOptions } from '../transport/index.ts';
import { createCommandHttpTransport } from '../transport/index.ts';
import { createOrganizationMaintenanceReadClient } from '../settings/stores/index.ts';

export type PaymentSettingsKind = 'methods' | 'accounts';
interface PaymentSettingsBase { readonly id: string; readonly name: string; readonly enabled: boolean; readonly version: number }
export interface PaymentMethodRecord extends PaymentSettingsBase { readonly kind: 'methods' }
export interface PaymentAccountRecord extends PaymentSettingsBase { readonly kind: 'accounts'; readonly paymentMethod: SettingsReference; readonly halls: readonly SettingsReference[] }
export type PaymentSettingsRecord = PaymentMethodRecord | PaymentAccountRecord;
export interface PaymentSettingsQuery { readonly search: string; readonly status: 'normal' | 'disabled' | 'all'; readonly paymentMethodId: string | null; readonly page: number; readonly pageSize: 20 | 50 | 100 }
export interface PaymentSettingsPage { readonly items: readonly PaymentSettingsRecord[]; readonly total: number; readonly page: number; readonly pageSize: 20 | 50 | 100 }
export interface PaymentSettingsReader {
  readonly supportsPaymentMethodFilter?: true;
  readList(kind: PaymentSettingsKind, read: QueryRead<PaymentSettingsQuery>): Promise<PaymentSettingsPage>;
  readDetail(kind: PaymentSettingsKind, read: QueryRead<{ readonly id: string }>): Promise<PaymentSettingsRecord | null>;
}
export interface PaymentSettingsDraft { readonly name: string; readonly enabled: boolean; readonly method: SettingsReference | null; readonly halls: readonly SettingsReference[] }
export interface PaymentSettingsProps { readonly audit?: import('../settings/audit/index.ts').SettingsAuditCapability; readonly scope: ReadScope; readonly reader?: PaymentSettingsReader; readonly directory?: SettingsDirectoryReader; readonly canPrepare: boolean; readonly initialTab?: PaymentSettingsKind; readonly workspace?: PaymentSettingsWorkspace; readonly onAccessFailure: (kind: 'unauthenticated' | 'forbidden') => void }
export type PaymentCommand = import('../../../../packages/application/src/payment-maintenance-service.ts').PaymentMaintenanceCommand;
export interface PaymentCommandResult { readonly operationId: string; readonly kind: 'PAYMENT_METHOD' | 'PAYMENT_ACCOUNT'; readonly targetId: string; readonly version: number }
export interface PaymentCommandReceipt { readonly requestKey: string; readonly action: PaymentCommand['action']; readonly status: 'COMMITTED'; readonly completedAt: string; readonly result: PaymentCommandResult }
export interface PaymentCommandClient { execute(kind: PaymentSettingsKind, command: PaymentCommand, signal: AbortSignal): Promise<PaymentCommandResult>; receipt(kind: PaymentSettingsKind, originalCommand: PaymentCommand, signal: AbortSignal): Promise<PaymentCommandReceipt> }
export type PaymentErrorKind = MaintenanceErrorKind;
export class PaymentClientError extends MaintenanceClientError {
  constructor(kind: PaymentErrorKind, code: string, outcome: 'not-sent' | 'rejected' | 'uncertain' | 'read', status: number | null = null) { super(kind, code, outcome, status, 'PaymentClientError'); }
}
export const initialPaymentSettingsQuery: PaymentSettingsQuery = Object.freeze({ search: '', status: 'normal', paymentMethodId: null, page: 1, pageSize: 20 });
export function validatePaymentSettingsDraft(kind: PaymentSettingsKind, draft: Readonly<PaymentSettingsDraft>): SettingsErrors {
  const errors: Record<string, string> = {}, name = validateSettingsName(draft.name);
  if (name) errors.name = name;
  if (kind === 'accounts' && !draft.method?.id) errors.method = '请选择所属收款方式。';
  if (new Set(draft.halls.map(h => h.id)).size !== draft.halls.length) errors.halls = '营业厅不能重复。';
  return errors;
}
export function paymentNativeKind(kind: PaymentSettingsKind): 'PAYMENT_METHOD' | 'PAYMENT_ACCOUNT' {
  if (kind !== 'methods' && kind !== 'accounts') throw new TypeError('Invalid payment kind');
  return kind === 'methods' ? 'PAYMENT_METHOD' : 'PAYMENT_ACCOUNT';
}
export const validatePaymentCommand = (kind: PaymentSettingsKind, value: unknown): PaymentCommand => parsePaymentCommand(paymentNativeKind(kind), value);
export const validatePaymentResult = (value: unknown, kind: PaymentSettingsKind, original: PaymentCommand): PaymentCommandResult => validateMaintenanceMutationResult(value, paymentNativeKind(kind), original, { allowNullPrototype: true, message: 'Invalid result' });
export const validatePaymentReceipt = (value: unknown, kind: PaymentSettingsKind, original: PaymentCommand): PaymentCommandReceipt => validateMaintenanceCommandReceipt(value, original, raw => validatePaymentResult(raw, kind, original), { allowNullPrototype: true, message: 'Invalid receipt' });
export function projectPaymentSettingsRecord(item: import('../../../../packages/application/src/organization-maintenance-service.ts').OrganizationMaintenanceRecord): PaymentSettingsRecord {
  if (item.kind === 'PAYMENT_METHOD') return { kind: 'methods', id: item.id, name: item.name, enabled: item.enabled, version: item.version };
  if (item.kind === 'PAYMENT_ACCOUNT') return { kind: 'accounts', id: item.id, name: item.name, enabled: item.enabled, version: item.version, paymentMethod: { id: item.paymentMethod.id, name: item.paymentMethod.name }, halls: item.halls.map(h => ({ id: h.id, name: h.name })) };
  throw new TypeError('Expected native payment record');
}
const nativeKind = (k: PaymentSettingsKind) => { if (k !== 'methods' && k !== 'accounts') throw new HttpQueryError('invalid-request', 'INVALID_PAYMENT_KIND'); return k === 'methods' ? 'PAYMENT_METHOD' as const : 'PAYMENT_ACCOUNT' as const; };
export function createPaymentSettingsHttpReader(options: HttpQueryOptions): PaymentSettingsReader {
  const client = createOrganizationMaintenanceReadClient(options);
  return Object.freeze<PaymentSettingsReader>({
    supportsPaymentMethodFilter: true,
    async readList(kind, read) {
      const native = nativeKind(kind), q = read.parameters;
      if (kind === 'methods' && q.paymentMethodId !== null) throw new HttpQueryError('not-implemented', 'PAYMENT_METHOD_FILTER_NOT_AVAILABLE');
      const base = { search: q.search, status: q.status, hallId: null, page: q.page, pageSize: q.pageSize };
      const r = await client.readList(native, kind === 'accounts' ? { ...base, paymentMethodId: q.paymentMethodId } : base, read.signal);
      return { page: r.page, pageSize: r.pageSize, total: r.total, items: r.items.map(projectPaymentSettingsRecord) };
    },
    async readDetail(kind, read) { const r = await client.readDetail(nativeKind(kind), read.parameters.id, read.signal); return r === null ? null : projectPaymentSettingsRecord(r); },
  });
}
const commandCodes: Readonly<Record<number, readonly string[]>> = {
  400: ['INVALID_PAYMENT_COMMAND', 'INVALID_PARTY_INPUT', 'INVALID_ID', 'INVALID_HTTP_INPUT', 'INVALID_REQUEST', 'INVALID_JSON'], 401: ['UNAUTHENTICATED'], 403: ['FORBIDDEN'], 404: ['PAYMENT_NOT_FOUND'],
  409: ['VERSION_CONFLICT', 'IDEMPOTENCY_CONFLICT', 'IMMUTABLE_PAYMENT_METHOD', 'INVALID_PAYMENT_STATE', 'NO_PAYMENT_CHANGE', 'PAYMENT_METHOD_IN_USE', 'PAYMENT_REFERENCE_UNAVAILABLE', 'PAYMENT_RELATION_IN_USE', 'VERSION_STORAGE_OVERFLOW'],
  413: ['PAYMENT_RELATION_TOO_LARGE', 'BODY_TOO_LARGE'], 415: ['UNSUPPORTED_MEDIA_TYPE'], 500: ['INTERNAL_ERROR'],
};
const receiptCodes: Readonly<Record<number, readonly string[]>> = { 400: commandCodes[400]!, 401: ['UNAUTHENTICATED'], 403: ['FORBIDDEN'], 404: ['RECEIPT_NOT_FOUND'], 500: ['INTERNAL_ERROR'] };

export function createPaymentSettingsCommandClient(options: HttpQueryOptions): PaymentCommandClient {
  const { checked, request } = createCommandHttpTransport(options, {
    label: 'payment', defaultMaxResponseBytes: 8 * 1024 * 1024, maxMaxResponseBytes: 32 * 1024 * 1024, maxRequestBytes: 1_048_576,
    invalidInputCode: 'INVALID_PAYMENT_COMMAND', abortedCode: 'PAYMENT_ABORTED', timeoutCode: 'PAYMENT_TIMEOUT', commandCodes, receiptCodes,
    createError: (kind, code, outcome, status) => new PaymentClientError(kind, code, outcome, status), isError: (e): e is PaymentClientError => e instanceof PaymentClientError,
  });
  return Object.freeze<PaymentCommandClient>({
    async execute(kind, cmd, signal) { const input = checked(() => validatePaymentCommand(kind, cmd), true); return request(`/payment/${kind}/commands`, signal, v => validatePaymentResult(v, kind, input), input); },
    async receipt(kind, cmd, signal) { const orig = checked(() => validatePaymentCommand(kind, cmd)); return request(`/payment/${kind}/receipts/${encodeURIComponent(orig.requestKey)}`, signal, v => validatePaymentReceipt(v, kind, orig)); },
  });
}
export type PaymentWriteState = KeyedEditorWriteState<PaymentCommand, PaymentCommandResult, PaymentClientError>;
export type PaymentEditorSnapshot = KeyedEditorSnapshot<PaymentSettingsDraft, PaymentCommand, PaymentCommandResult, PaymentClientError>;
export type PaymentEditorOptions = KeyedEditorOptions<PaymentSettingsKind, PaymentCommand, PaymentCommandResult>;

export class PaymentSettingsController extends KeyedEditorController<PaymentSettingsKind, PaymentSettingsRecord, PaymentSettingsDraft, PaymentCommand, PaymentCommandResult, PaymentClientError> {
  declare readonly scope: ReadScope;
  protected readonly invalidCode = 'INVALID_PAYMENT_COMMAND';
  constructor(scope: ReadScope, kind: PaymentSettingsKind, record: PaymentSettingsRecord | null, options?: PaymentEditorOptions) { super(scope, kind, record, 'Payment form kind does not match its record', options); }
  protected makeDraft(r: PaymentSettingsRecord | null): PaymentSettingsDraft { return { name: r?.name ?? '', enabled: r?.enabled ?? true, method: r?.kind === 'accounts' ? r.paymentMethod : null, halls: r?.kind === 'accounts' ? r.halls : [] }; }
  protected validateDraft(d: Readonly<PaymentSettingsDraft>) { return validatePaymentSettingsDraft(this.kind, d); }
  protected buildCommand(d: Readonly<PaymentSettingsDraft>, r: PaymentSettingsRecord | null, requestKey: string) {
    const values = this.kind === 'methods' ? { name: d.name, enabled: d.enabled } : { name: d.name, enabled: d.enabled, paymentMethodId: d.method?.id, hallIds: r?.kind === 'accounts' ? r.halls.map(h => h.id) : [] };
    return validatePaymentCommand(this.kind, r ? { action: 'EDIT', requestKey, id: r.id, expectedVersion: r.version, values } : { action: 'CREATE', requestKey, values });
  }
  protected validateResult(v: unknown, c: PaymentCommand) { return validatePaymentResult(v, this.kind, c); }
  protected validateReceipt(v: unknown, c: PaymentCommand) { return validatePaymentReceipt(v, this.kind, c); }
  protected isErr(e: unknown): e is PaymentClientError { return e instanceof PaymentClientError; }
  protected makeErr(k: PaymentErrorKind, c: string, o: 'not-sent' | 'rejected' | 'uncertain' | 'read') { return new PaymentClientError(k, c, o); }
}
export interface PaymentSettingsViewState { tab: PaymentSettingsKind; drafts: Record<PaymentSettingsKind, PaymentSettingsQuery>; executed: Record<PaymentSettingsKind, PaymentSettingsQuery>; method: SettingsReference | null; readonly tableScroll: { top: number; left: number } }
export const createPaymentSettingsViewState = (tab: PaymentSettingsKind = 'methods'): PaymentSettingsViewState => ({ tab, drafts: { methods: { ...initialPaymentSettingsQuery }, accounts: { ...initialPaymentSettingsQuery } }, executed: { methods: { ...initialPaymentSettingsQuery }, accounts: { ...initialPaymentSettingsQuery } }, method: null, tableScroll: { top: 0, left: 0 } });
export interface PaymentWorkspaceOptions extends Omit<PaymentEditorOptions, 'hasOtherUnresolvedWrite'> { readonly scope: ReadScope }
export function createPaymentSettingsWorkspace(options: PaymentWorkspaceOptions) {
  const ws = createKeyedWorkspace(options.scope, ['methods', 'accounts'] as const, createPaymentSettingsViewState, (k, r, other) => new PaymentSettingsController(options.scope, k, r as PaymentSettingsRecord | null, { ...options, hasOtherUnresolvedWrite: other }));
  return Object.freeze({ ...ws, open: (kind: PaymentSettingsKind, record: PaymentSettingsRecord | null) => ws.open(kind, record) });
}
export type PaymentSettingsWorkspace = ReturnType<typeof createPaymentSettingsWorkspace>;
export const paymentRejectionMessage = (code: string): string => ({ VERSION_CONFLICT: '资料已被他人修改。输入已保留，请关闭并重新读取最新资料后再准备，不能强制覆盖。', IMMUTABLE_PAYMENT_METHOD: '资金账户不能更换所属收款方式，请新建账户。', PAYMENT_METHOD_IN_USE: '仍有正常使用的资金账户引用此收款方式，不能停用。', PAYMENT_REFERENCE_UNAVAILABLE: '所选收款方式或新增营业厅已不可用，请重新选择。', PAYMENT_RELATION_IN_USE: '该营业厅关联被来源记录引用，不能移除。', NO_PAYMENT_CHANGE: '资料没有变化，无需提交。', INVALID_PAYMENT_STATE: '使用状态已改变，请重新读取。', VERSION_STORAGE_OVERFLOW: '资料版本已达技术上限，不能变更。', IDEMPOTENCY_CONFLICT: '操作身份已被其他内容使用，请核实后重新准备。' } as Readonly<Record<string, string>>)[code] ?? '请求已被拒绝，填写内容已保留。请检查后再提交。';
