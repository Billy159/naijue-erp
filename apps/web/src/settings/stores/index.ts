import { LatestQuery, type QueryRead } from '../../loading/index.ts';
import { ReadScope } from '../../loading/index.ts';
import { parseStoreSettingsDetailQuery, type StoreSettingsDetail, type StoreSettingsDetailQuery, type StoreSettingsEntry, type StoreSettingsKind, type StoreSettingsListQuery, type StoreSettingsPage } from '../../../../../packages/application/src/settings-read-services.ts';
import { MaintenanceClientError, KeyedEditorController, validateMaintenanceCommandReceipt, validateMaintenanceMutationResult, createKeyedWorkspace, type MaintenanceErrorKind, type KeyedEditorWriteState, type KeyedEditorSnapshot, type KeyedEditorOptions } from '../../transport/index.ts';
import { parseOrganizationWriteCommand, parseOrganizationDetailQuery, parseOrganizationListQuery, projectOrganizationRecord, type OrganizationListQuery, type OrganizationMaintenanceKind, type OrganizationMaintenancePage, type OrganizationMaintenanceRecord, type OrganizationReadListQuery } from '../../../../../packages/application/src/organization-maintenance-service.ts';
import type { PartyClient } from '../../parties/index.ts';
import { createHttpJsonQuery, HttpQueryError, type HttpQueryOptions } from '../../transport/index.ts';
import { createCommandHttpTransport } from '../../transport/index.ts';
export type { StoreSettingsDetail, StoreSettingsDetailQuery, StoreSettingsEntry, StoreSettingsKind, StoreSettingsListQuery, StoreSettingsPage, StoreSettingsReference } from '../../../../../packages/application/src/settings-read-services.ts';

export interface StoreSettingsBrowserReader {
  readList(kind: StoreSettingsKind, read: QueryRead<StoreSettingsListQuery>): Promise<StoreSettingsPage>;
  readDetail(kind: StoreSettingsKind, read: QueryRead<StoreSettingsDetailQuery>): Promise<StoreSettingsDetail>;
}
export interface StoreSettingsPageProps {
  readonly audit?: import('../audit/index.ts').SettingsAuditCapability;
  readonly maintenance?: StoreMaintenancePreparation;
  readonly scope: ReadScope; readonly reader: StoreSettingsBrowserReader;
  readonly onAccessFailure: (kind: 'unauthenticated' | 'forbidden') => void;
  readonly onTab?: (kind: StoreSettingsKind) => void;
  readonly focusTab?: boolean;
  readonly allowedTabs?: readonly StoreSettingsKind[];
  readonly allowHallDirectoryRead?: boolean;
}
export interface SettingsReference { readonly id: string; readonly name: string | null }
export type SettingsDirectoryKind = 'halls' | 'customers' | 'warehouses' | 'payment-methods';
export interface SettingsDirectoryParameters { readonly search: string; readonly page: number; readonly pageSize: 20 | 50 | 100; readonly hallId: string | null }
export interface SettingsDirectoryPage { readonly items: readonly SettingsReference[]; readonly total: number; readonly page: number; readonly pageSize: 20 | 50 | 100 }
export interface SettingsDirectoryReader { read(kind: SettingsDirectoryKind, parameters: SettingsDirectoryParameters, signal: AbortSignal): Promise<SettingsDirectoryPage> }
export interface StoreMaintenanceDraft { readonly name: string; readonly enabled: boolean; readonly hall: SettingsReference | null; readonly customer: SettingsReference | null; readonly warehouse: SettingsReference | null }
export interface StoreMaintenancePreparation { readonly directory?: SettingsDirectoryReader; readonly workspace?: StoreMaintenanceWorkspace }
export interface StoreMaintenanceFormProps { readonly scope: ReadScope; readonly kind: StoreSettingsKind; readonly record: StoreSettingsEntry | null; readonly directory: SettingsDirectoryReader | undefined; readonly close: () => void }
export type SettingsErrors = Readonly<Record<string, string>>;
export type StoreCommand = import('../../../../../packages/application/src/organization-maintenance-service.ts').OrganizationWriteCommand;
export interface StoreCommandResult { readonly operationId: string; readonly kind: 'HALL' | 'WAREHOUSE'; readonly targetId: string; readonly version: number }
export interface StoreCommandReceipt { readonly requestKey: string; readonly action: StoreCommand['action']; readonly status: 'COMMITTED'; readonly completedAt: string; readonly result: StoreCommandResult }
export interface StoreCommandClient { execute(kind: StoreSettingsKind, command: StoreCommand, signal: AbortSignal): Promise<StoreCommandResult>; receipt(kind: StoreSettingsKind, originalCommand: StoreCommand, signal: AbortSignal): Promise<StoreCommandReceipt> }
export type StoreCommandErrorKind = MaintenanceErrorKind;
export class StoreCommandError extends MaintenanceClientError {
  constructor(kind: StoreCommandErrorKind, code: string, outcome: 'not-sent' | 'rejected' | 'uncertain' | 'read', status: number | null = null) { super(kind, code, outcome, status, 'StoreCommandError'); }
}
export const validateSettingsName = (name: string): string | null => !name.trim() ? '请输入名称。' : name.length > 2048 ? '名称过长。' : null;
export function validateStoreMaintenanceDraft(kind: StoreSettingsKind, draft: StoreMaintenanceDraft, record: StoreSettingsEntry | null): SettingsErrors {
  const errors: Record<string, string> = {}, name = validateSettingsName(draft.name);
  if (name) errors.name = name;
  if (kind === 'warehouses' && !draft.hall?.id) errors.hall = '请选择一个所属营业厅。';
  if (kind === 'stores' && draft.warehouse && !record?.id) errors.warehouse = '请先创建营业厅和本厅仓库，再设置默认出库仓。';
  return errors;
}
export function storeMaintenanceDraft(record: StoreSettingsEntry | null): StoreMaintenanceDraft {
  const ref = (v: SettingsReference | null) => v ? { ...v } : null;
  return { name: record?.name ?? '', enabled: record?.enabled ?? true, hall: record?.kind === 'warehouses' ? ref(record.hall) : null, customer: record?.kind === 'stores' ? ref(record.defaultCustomer) : null, warehouse: record?.kind === 'stores' ? ref(record.defaultWarehouse) : null };
}
export function storeNativeKind(kind: StoreSettingsKind): 'HALL' | 'WAREHOUSE' {
  if (kind !== 'stores' && kind !== 'warehouses') throw new TypeError('Invalid organization kind');
  return kind === 'stores' ? 'HALL' : 'WAREHOUSE';
}
export const validateStoreCommand = (kind: StoreSettingsKind, value: unknown): StoreCommand => parseOrganizationWriteCommand(storeNativeKind(kind), value);
export const validateStoreResult = (value: unknown, kind: StoreSettingsKind, original: StoreCommand): StoreCommandResult => validateMaintenanceMutationResult(value, storeNativeKind(kind), original, { allowNullPrototype: true, message: 'Invalid result' });
export const validateStoreReceipt = (value: unknown, kind: StoreSettingsKind, original: StoreCommand): StoreCommandReceipt => validateMaintenanceCommandReceipt(value, original, raw => validateStoreResult(raw, kind, original), { allowNullPrototype: true, message: 'Invalid receipt' });
const orgPaths: Readonly<Record<OrganizationMaintenanceKind, string>> = Object.freeze({ HALL: '/organization/halls', WAREHOUSE: '/organization/warehouses', STAFF: '/staff', ACCOUNT: '/accounts', PAYMENT_METHOD: '/payment/methods', PAYMENT_ACCOUNT: '/payment/accounts' });
export interface OrganizationSettingsReadClient {
  readList(kind: OrganizationMaintenanceKind, parameters: OrganizationReadListQuery, signal: AbortSignal): Promise<OrganizationMaintenancePage>;
  readDetail(kind: OrganizationMaintenanceKind, id: string, signal: AbortSignal): Promise<OrganizationMaintenanceRecord | null>;
}
const orgPath = (kind: OrganizationMaintenanceKind): string => { if (!Object.hasOwn(orgPaths, kind)) throw new HttpQueryError('invalid-request', 'INVALID_SETTINGS_KIND'); return orgPaths[kind]; };
const orgInput = <T>(fn: () => T): T => { try { return fn(); } catch (e) { if (e instanceof HttpQueryError) throw e; throw new HttpQueryError('invalid-request', 'INVALID_SETTINGS_QUERY'); } };
function orgPage(value: unknown, kind: OrganizationMaintenanceKind, q: OrganizationListQuery): OrganizationMaintenancePage {
  const p = value as Record<string, unknown>;
  if (!p || typeof p !== 'object' || Array.isArray(p) || p.kind !== kind || p.page !== q.page || p.pageSize !== q.pageSize || typeof p.total !== 'number' || !Number.isSafeInteger(p.total) || p.total < 0 || !Array.isArray(p.items) || p.items.length !== Math.min(q.pageSize, Math.max(0, p.total - (q.page - 1) * q.pageSize))) throw new Error('Invalid settings page');
  const items = p.items.map(item => projectOrganizationRecord(item, kind));
  if (new Set(items.map(i => i.id)).size !== items.length) throw new Error('Duplicate settings identity');
  return { kind, page: q.page, pageSize: q.pageSize, total: p.total, items };
}
export function createOrganizationMaintenanceReadClient(options: HttpQueryOptions): OrganizationSettingsReadClient {
  const http = createHttpJsonQuery(options);
  return Object.freeze<OrganizationSettingsReadClient>({
    readList(kind, params, signal) { const path = orgPath(kind), q = orgInput(() => parseOrganizationListQuery({ ...params }, kind)); return http.post(`${path}/query`, q, signal, v => orgPage(v, kind, q)); },
    readDetail(kind, id, signal) { const path = orgPath(kind), target = orgInput(() => parseOrganizationDetailQuery({ id })); return http.post(`${path}/detail/query`, { id: target }, signal, v => { if (v === null) return null; const item = projectOrganizationRecord(v, kind); if (item.id !== target) throw new Error('Wrong settings detail target'); return item; }); },
  });
}
function storeReadProjection(item: OrganizationMaintenanceRecord) {
  if (item.kind === 'HALL') return { kind: 'stores' as const, id: item.id, name: item.name, enabled: item.enabled, version: item.version, createdAt: null, updatedAt: null, defaultCustomer: item.defaultCustomer ? { id: item.defaultCustomer.id, name: item.defaultCustomer.name } : null, defaultWarehouse: item.defaultSalesWarehouse ? { id: item.defaultSalesWarehouse.id, name: item.defaultSalesWarehouse.name } : null };
  if (item.kind === 'WAREHOUSE') return { kind: 'warehouses' as const, id: item.id, name: item.name, enabled: item.enabled, version: item.version, createdAt: null, updatedAt: null, hall: { id: item.hall.id, name: item.hall.name }, stockFacts: null };
  throw new Error('Wrong native settings kind');
}
export function createOrganizationStoreSettingsReader(options: HttpQueryOptions): StoreSettingsBrowserReader {
  const client = createOrganizationMaintenanceReadClient(options);
  const toKind = (k: StoreSettingsKind) => { if (k !== 'stores' && k !== 'warehouses') throw new HttpQueryError('invalid-request', 'INVALID_SETTINGS_KIND'); return k === 'stores' ? 'HALL' as const : 'WAREHOUSE' as const; };
  return Object.freeze<StoreSettingsBrowserReader>({
    async readList(kind, read) { const p = await client.readList(toKind(kind), read.parameters, read.signal); return { page: p.page, pageSize: p.pageSize, total: p.total, items: p.items.map(storeReadProjection) }; },
    async readDetail(kind, read) { const item = await client.readDetail(toKind(kind), read.parameters.id, read.signal); return { item: item === null ? null : storeReadProjection(item) }; },
  });
}
export function createOrganizationSettingsDirectory(input: { readonly scope: ReadScope; readonly http: HttpQueryOptions; readonly customers?: Pick<PartyClient, 'candidates'> }): SettingsDirectoryReader {
  const client = createOrganizationMaintenanceReadClient(input.http);
  return Object.freeze<SettingsDirectoryReader>({ async read(kind, params, signal) {
    const combined = AbortSignal.any([input.scope.signal, signal]);
    if (!input.scope.active || combined.aborted) throw new HttpQueryError('aborted', 'QUERY_ABORTED');
    if (kind === 'customers') {
      if (!input.customers) throw new HttpQueryError('not-implemented', 'CUSTOMER_DIRECTORY_NOT_CONFIGURED');
      const r = await input.customers.candidates('CUSTOMER', { search: params.search, page: params.page, pageSize: params.pageSize }, combined);
      if (!input.scope.active || combined.aborted) throw new HttpQueryError('aborted', 'QUERY_ABORTED');
      return { ...r, items: r.items.map(i => ({ id: i.id, name: i.name })) };
    }
    if (kind === 'warehouses' && !params.hallId) throw new HttpQueryError('invalid-request', 'WAREHOUSE_HALL_REQUIRED');
    const native = kind === 'halls' ? 'HALL' : kind === 'warehouses' ? 'WAREHOUSE' : kind === 'payment-methods' ? 'PAYMENT_METHOD' : null;
    if (!native) throw new HttpQueryError('invalid-request', 'INVALID_SETTINGS_DIRECTORY');
    const p = await client.readList(native, { search: params.search, status: 'normal', hallId: kind === 'warehouses' ? params.hallId : null, page: params.page, pageSize: params.pageSize }, combined);
    if (!input.scope.active || combined.aborted) throw new HttpQueryError('aborted', 'QUERY_ABORTED');
    return { page: p.page, pageSize: p.pageSize, total: p.total, items: p.items.map(i => { if (i.kind !== 'HALL' && i.kind !== 'WAREHOUSE' && i.kind !== 'PAYMENT_METHOD') throw new Error('Wrong directory kind'); return { id: i.id, name: i.name }; }) };
  } });
}
const commandCodes: Readonly<Record<number, readonly string[]>> = {
  400: ['INVALID_ORGANIZATION_COMMAND', 'INVALID_PARTY_INPUT', 'INVALID_ID', 'INVALID_HTTP_INPUT', 'INVALID_REQUEST', 'INVALID_JSON'], 401: ['UNAUTHENTICATED'], 403: ['FORBIDDEN'], 404: ['ORGANIZATION_NOT_FOUND'],
  409: ['VERSION_CONFLICT', 'IDEMPOTENCY_CONFLICT', 'INVALID_ORGANIZATION_STATE', 'NO_ORGANIZATION_CHANGE', 'VERSION_STORAGE_OVERFLOW', 'ORGANIZATION_REFERENCE_UNAVAILABLE', 'WAREHOUSE_DEFAULT_IN_USE', 'LAST_AVAILABLE_ADMIN', 'CANNOT_DISABLE_CURRENT_HALL'],
  413: ['BODY_TOO_LARGE'], 415: ['UNSUPPORTED_MEDIA_TYPE'], 500: ['INTERNAL_ERROR'],
};
const receiptCodes: Readonly<Record<number, readonly string[]>> = { 400: commandCodes[400]!, 401: ['UNAUTHENTICATED'], 403: ['FORBIDDEN'], 404: ['RECEIPT_NOT_FOUND'], 500: ['INTERNAL_ERROR'] };
const commandPath = (kind: StoreSettingsKind): string => storeNativeKind(kind) === 'HALL' ? '/organization/halls' : '/organization/warehouses';

export function createStoreSettingsCommandClient(options: HttpQueryOptions): StoreCommandClient {
  const { checked, request } = createCommandHttpTransport(options, {
    label: 'organization', defaultMaxResponseBytes: 8 * 1024 * 1024, maxMaxResponseBytes: 32 * 1024 * 1024, maxRequestBytes: 8192,
    invalidInputCode: 'INVALID_ORGANIZATION_COMMAND', abortedCode: 'ORGANIZATION_ABORTED', timeoutCode: 'ORGANIZATION_TIMEOUT', commandCodes, receiptCodes,
    createError: (kind, code, outcome, status) => new StoreCommandError(kind, code, outcome, status), isError: (e): e is StoreCommandError => e instanceof StoreCommandError,
  });
  return Object.freeze<StoreCommandClient>({
    async execute(kind, cmd, signal) { const input = checked(() => validateStoreCommand(kind, cmd), true); return request(`${commandPath(kind)}/commands`, signal, v => validateStoreResult(v, kind, input), input); },
    async receipt(kind, cmd, signal) { const orig = checked(() => validateStoreCommand(kind, cmd)); return request(`${commandPath(kind)}/receipts/${encodeURIComponent(orig.requestKey)}`, signal, v => validateStoreReceipt(v, kind, orig)); },
  });
}
export const initialStoreSettingsQuery: StoreSettingsListQuery = Object.freeze({ search: '', status: 'normal', hallId: null, page: 1, pageSize: 20 });
let sequence = 0;
export class StoreSettingsReadController {
  readonly props: StoreSettingsPageProps; readonly kind: StoreSettingsKind; readonly scope: ReadScope;
  readonly list: LatestQuery<StoreSettingsListQuery, StoreSettingsPage>;
  readonly hallDirectory: LatestQuery<StoreSettingsListQuery, StoreSettingsPage>;
  detail: LatestQuery<StoreSettingsDetailQuery, StoreSettingsDetail> | null = null;
  #accessFailure: 'unauthenticated' | 'forbidden' | null = null;
  constructor(props: StoreSettingsPageProps, kind: StoreSettingsKind) {
    this.props = props; this.kind = kind;
    const parent = props.scope, aborted = () => this.scope.dispose();
    this.scope = new ReadScope(parent.identity, `${parent.routeInstanceId}:store-settings:${++sequence}`, null, () => parent.signal.removeEventListener('abort', aborted));
    parent.signal.addEventListener('abort', aborted, { once: true }); if (!parent.active) this.scope.dispose();
    this.list = new LatestQuery({ scope: this.scope, execute: read => this.guarded(read, () => props.reader.readList(kind, read)) });
    this.hallDirectory = new LatestQuery({ scope: this.scope, execute: read => this.guarded(read, () => props.reader.readList('stores', read)) });
  }
  get accessFailure() { return this.#accessFailure; }
  private async guarded<P, D>(read: QueryRead<P>, execute: () => Promise<D>): Promise<D> {
    try { return await execute(); } catch (error) {
      if (this.scope.active && !read.signal.aborted && error instanceof HttpQueryError && (error.kind === 'unauthenticated' || error.kind === 'forbidden')) {
        const ws = this.props.maintenance?.workspace;
        if (error.kind === 'forbidden' && ws?.matches(this.props.scope) && ws.hasUnresolvedWrite()) throw error;
        if (error.kind === 'unauthenticated' && ws?.matches(this.props.scope)) ws.dispose();
        this.#accessFailure = error.kind; this.dispose(); try { this.props.onAccessFailure(error.kind); } catch {}
      }
      throw error;
    }
  }
  queryList(parameters: StoreSettingsListQuery) { this.closeDetail(); this.hallDirectory.cancel(); return this.list.run(parameters); }
  queryHalls(parameters: StoreSettingsListQuery) { if (this.props.allowHallDirectoryRead && this.scope.active) return this.hallDirectory.run({ ...parameters, hallId: null, status: 'all' }); }
  openDetail(id: string) {
    const params = parseStoreSettingsDetailQuery({ id }); this.closeDetail();
    const query = new LatestQuery<StoreSettingsDetailQuery, StoreSettingsDetail>({ scope: this.scope, execute: read => this.guarded(read, () => this.props.reader.readDetail(this.kind, read)) });
    this.detail = query; void query.run(params); return query;
  }
  closeDetail() { this.detail?.dispose(); this.detail = null; }
  dispose() { this.scope.dispose(); this.list?.dispose(); this.hallDirectory?.dispose(); this.closeDetail(); }
}
export type StoreWriteState = KeyedEditorWriteState<StoreCommand, StoreCommandResult, StoreCommandError>;
export type StoreEditorSnapshot = KeyedEditorSnapshot<StoreMaintenanceDraft, StoreCommand, StoreCommandResult, StoreCommandError>;
export type StoreEditorOptions = KeyedEditorOptions<StoreSettingsKind, StoreCommand, StoreCommandResult>;

export class StoreMaintenanceController extends KeyedEditorController<StoreSettingsKind, StoreSettingsEntry, StoreMaintenanceDraft, StoreCommand, StoreCommandResult, StoreCommandError> {
  declare readonly scope: ReadScope;
  protected readonly invalidCode = 'INVALID_ORGANIZATION_COMMAND';
  constructor(scope: ReadScope, kind: StoreSettingsKind, record: StoreSettingsEntry | null, options?: StoreEditorOptions) { super(scope, kind, record, 'Store form kind does not match its record', options); }
  protected makeDraft(r: StoreSettingsEntry | null) { return storeMaintenanceDraft(r); }
  protected validateDraft(d: Readonly<StoreMaintenanceDraft>, r: StoreSettingsEntry | null) { return validateStoreMaintenanceDraft(this.kind, d, r); }
  protected buildCommand(d: Readonly<StoreMaintenanceDraft>, r: StoreSettingsEntry | null, requestKey: string) {
    const values = this.kind === 'stores' ? { name: d.name, enabled: d.enabled, defaultCustomerId: d.customer?.id ?? null, defaultSalesWarehouseId: d.warehouse?.id ?? null } : { name: d.name, enabled: d.enabled, hallId: d.hall?.id };
    return validateStoreCommand(this.kind, r ? { action: 'EDIT', requestKey, id: r.id, expectedVersion: r.version, values } : { action: 'CREATE', requestKey, values });
  }
  protected validateResult(v: unknown, c: StoreCommand) { return validateStoreResult(v, this.kind, c); }
  protected validateReceipt(v: unknown, c: StoreCommand) { return validateStoreReceipt(v, this.kind, c); }
  protected isErr(e: unknown): e is StoreCommandError { return e instanceof StoreCommandError; }
  protected makeErr(k: StoreCommandErrorKind, c: string, o: 'not-sent' | 'rejected' | 'uncertain' | 'read') { return new StoreCommandError(k, c, o); }
}
export interface StoreSettingsQueryUi { draft: StoreSettingsListQuery; applied: StoreSettingsListQuery; hallSelection: { id: string; name: string } | null; readonly tableScroll: { top: number; left: number } }
export interface StoreSettingsViewState { tab: StoreSettingsKind; readonly tabs: Record<StoreSettingsKind, StoreSettingsQueryUi> }
export function createStoreSettingsViewState(tab: StoreSettingsKind = 'stores'): StoreSettingsViewState {
  const empty = (): StoreSettingsQueryUi => ({ draft: { ...initialStoreSettingsQuery }, applied: { ...initialStoreSettingsQuery }, hallSelection: null, tableScroll: { top: 0, left: 0 } });
  return { tab, tabs: { stores: empty(), warehouses: empty() } };
}
export interface StoreWorkspaceOptions extends Omit<StoreEditorOptions, 'hasOtherUnresolvedWrite'> { readonly scope: ReadScope }
export function createStoreMaintenanceWorkspace(options: StoreWorkspaceOptions) {
  const ws = createKeyedWorkspace(options.scope, ['stores', 'warehouses'] as const, createStoreSettingsViewState, (k, r, other) => new StoreMaintenanceController(options.scope, k, r as StoreSettingsEntry | null, { ...options, hasOtherUnresolvedWrite: other }));
  return Object.freeze({ ...ws, writesEnabled: () => options.scope.active && options.writesEnabled() === true, open: (kind: StoreSettingsKind, record: StoreSettingsEntry | null) => ws.open(kind, record) });
}
export type StoreMaintenanceWorkspace = ReturnType<typeof createStoreMaintenanceWorkspace>;
export const storeRejectionMessage = (code: string): string => ({ VERSION_CONFLICT: '资料已被他人修改。输入已保留，请关闭并重新读取最新资料后再准备，不能强制覆盖。', ORGANIZATION_REFERENCE_UNAVAILABLE: '所选营业厅、默认客户或默认出库仓已不可用，或出库仓不属于本厅，请检查后重新选择。', WAREHOUSE_DEFAULT_IN_USE: '该仓库仍被营业厅作为默认出库仓引用，不能停用或移到其他营业厅。请先明确调整对应默认设置。', LAST_AVAILABLE_ADMIN: '停用该营业厅会导致系统没有可用管理员，请先保留至少一名总部或其他启用营业厅的在职管理员。', CANNOT_DISABLE_CURRENT_HALL: '不能停用当前登录账号所属的营业厅，请使用总部或其他营业厅管理员账号操作。', NO_ORGANIZATION_CHANGE: '资料没有变化，无需提交。', INVALID_ORGANIZATION_STATE: '使用状态已改变，请重新读取。', VERSION_STORAGE_OVERFLOW: '资料版本已达技术上限，不能变更。', IDEMPOTENCY_CONFLICT: '操作身份已被其他内容使用，请核实后重新准备。' } as Readonly<Record<string, string>>)[code] ?? '请求已被拒绝，填写内容已保留。请检查后再提交。';
