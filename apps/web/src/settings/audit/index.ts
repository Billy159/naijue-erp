import { LatestQuery, type QueryRead } from '../../loading/index.ts';
import { ReadScope } from '../../loading/index.ts';
import { createHttpJsonQuery, HttpQueryError, type HttpQueryOptions } from '../../transport/index.ts';
import { exactRecord, isLowercaseUuid as uuid } from '../../transport/index.ts';

export const auditModules = ['PRODUCT', 'CATEGORY', 'COLOR', 'FIT', 'HALL', 'WAREHOUSE', 'STAFF', 'ACCOUNT', 'PAYMENT_METHOD', 'PAYMENT_ACCOUNT', 'CUSTOMER', 'SUPPLIER'] as const;
export type SettingsAuditModule = typeof auditModules[number];
export const auditActions = ['CREATE', 'EDIT', 'DISABLE', 'RESTORE', 'DELETE', 'LEAVE', 'REINSTATE', 'RESET_PASSWORD', 'REORDER', 'UNDO_REORDER'] as const;
export type SettingsAuditAction = typeof auditActions[number];
export interface SettingsAuditQuery { readonly module: 'ALL' | SettingsAuditModule; readonly objectId: string | null; readonly objectSearch: string; readonly actorSearch: string; readonly action: 'ALL' | SettingsAuditAction; readonly dateFrom: string | null; readonly dateTo: string | null; readonly page: number; readonly pageSize: 20 | 50 | 100 }
export type SettingsAuditDraft = Omit<SettingsAuditQuery, 'page' | 'pageSize'>;
export type SettingsAuditValue = { readonly state: 'ABSENT' } | { readonly state: 'NULL' } | { readonly state: 'VALUE'; readonly value: string | boolean | number } | { readonly state: 'IDS'; readonly value: readonly string[] } | { readonly state: 'ROW_COUNT'; readonly value: number };
export interface SettingsAuditItem {
  readonly id: string; readonly operationId: string; readonly occurredAt: string | null; readonly module: SettingsAuditModule;
  readonly object: { readonly id: string; readonly name: string | null; readonly code: string | null };
  readonly actor: { readonly accountId: string | null; readonly staffId: string | null; readonly name: string | null; readonly loginName: string | null };
  readonly action: SettingsAuditAction | null; readonly oldVersion: number | null; readonly newVersion: number | null;
  readonly changes: readonly { readonly field: string; readonly label: string; readonly before: SettingsAuditValue; readonly after: SettingsAuditValue }[];
  readonly credentialActions: readonly ('CREATE' | 'RESET_PASSWORD')[];
}
export interface SettingsAuditPage { readonly items: readonly SettingsAuditItem[]; readonly total: number; readonly page: number; readonly pageSize: 20 | 50 | 100 }
export interface SettingsAuditReader { readQuery(read: QueryRead<SettingsAuditQuery>): Promise<SettingsAuditPage> }
export interface SettingsAuditCapability { readonly reader: SettingsAuditReader; readonly allowedModules: readonly SettingsAuditModule[]; readonly hasUnresolvedWrite: () => boolean }
export interface SettingsAuditTarget { readonly module: SettingsAuditModule; readonly objectId: string }
export interface SettingsAuditDrawerProps { readonly visible: boolean; readonly scope: ReadScope; readonly reader?: SettingsAuditReader; readonly allowedModules: readonly SettingsAuditModule[]; readonly target?: SettingsAuditTarget; readonly onClose: () => void; readonly onAccessFailure: (kind: 'unauthenticated' | 'forbidden') => void; readonly hasUnresolvedWrite?: () => boolean }
export const auditModuleLabels: Readonly<Record<SettingsAuditModule, string>> = Object.freeze({ PRODUCT: '商品', CATEGORY: '商品分类', COLOR: '颜色', FIT: '版型', HALL: '营业厅', WAREHOUSE: '仓库', STAFF: '员工', ACCOUNT: '登录账号', PAYMENT_METHOD: '收款方式', PAYMENT_ACCOUNT: '资金账户', CUSTOMER: '客户', SUPPLIER: '供应商' });
export const auditActionLabels: Readonly<Record<SettingsAuditAction, string>> = Object.freeze({ CREATE: '新增', EDIT: '修改', DISABLE: '停用', RESTORE: '恢复使用', DELETE: '删除', LEAVE: '办理离职', REINSTATE: '恢复在职', RESET_PASSWORD: '重置密码', REORDER: '调整排序', UNDO_REORDER: '撤销排序' });
export const blankAuditDraft: SettingsAuditDraft = Object.freeze({ module: 'ALL', objectId: null, objectSearch: '', actorSearch: '', action: 'ALL', dateFrom: null, dateTo: null });
export function validAuditDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`); return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}
export function parseSettingsAuditQuery(value: unknown): SettingsAuditQuery {
  const row = exactRecord(value, ['module', 'objectId', 'objectSearch', 'actorSearch', 'action', 'dateFrom', 'dateTo', 'page', 'pageSize'], 'Invalid audit shape', true);
  if ((row.module !== 'ALL' && !auditModules.includes(row.module as typeof auditModules[number])) || (row.objectId !== null && (!uuid(row.objectId) || row.module === 'ALL'))
    || typeof row.objectSearch !== 'string' || row.objectSearch.length > 200 || /[\x00-\x1f\x7f]/.test(row.objectSearch)
    || typeof row.actorSearch !== 'string' || row.actorSearch.length > 200 || /[\x00-\x1f\x7f]/.test(row.actorSearch)
    || (row.action !== 'ALL' && !auditActions.includes(row.action as typeof auditActions[number]))
    || (row.dateFrom !== null && !validAuditDate(row.dateFrom)) || (row.dateTo !== null && !validAuditDate(row.dateTo))
    || (typeof row.dateFrom === 'string' && typeof row.dateTo === 'string' && row.dateFrom > row.dateTo)
    || !Number.isSafeInteger(row.page) || (row.page as number) < 1 || ![20, 50, 100].includes(row.pageSize as number) || !Number.isSafeInteger(((row.page as number) - 1) * (row.pageSize as number))) throw new TypeError('Invalid settings audit query');
  return { module: row.module as SettingsAuditQuery['module'], objectId: row.objectId as string | null, objectSearch: row.objectSearch, actorSearch: row.actorSearch, action: row.action as SettingsAuditQuery['action'], dateFrom: row.dateFrom as string | null, dateTo: row.dateTo as string | null, page: row.page as number, pageSize: row.pageSize as 20 | 50 | 100 };
}
export function validateSettingsAuditPage(input: unknown, query: SettingsAuditQuery): SettingsAuditPage {
  const page = exactRecord(input, ['items', 'total', 'page', 'pageSize'], 'Invalid audit page', true);
  if (!Number.isSafeInteger(page.total) || (page.total as number) < 0 || page.page !== query.page || page.pageSize !== query.pageSize || !Array.isArray(page.items)) throw new TypeError('Invalid audit page');
  for (const item of page.items as SettingsAuditItem[]) {
    if ((item.action === 'REORDER' || item.action === 'UNDO_REORDER') && (item.module !== 'CATEGORY' || !Array.isArray(item.changes) || item.changes.length === 0)) throw new TypeError('Invalid audit item');
  }
  return input as SettingsAuditPage;
}
export function createSettingsAuditHttpReader(options: HttpQueryOptions): SettingsAuditReader {
  const http = createHttpJsonQuery(options, 8192);
  return Object.freeze<SettingsAuditReader>({ readQuery(read) {
    let query: SettingsAuditQuery;
    try { query = parseSettingsAuditQuery(read.parameters); } catch { return Promise.reject(new HttpQueryError('invalid-request', 'INVALID_SETTINGS_AUDIT_QUERY')); }
    return http.post('/settings/audit/query', query, read.signal, value => validateSettingsAuditPage(value, query));
  } });
}
export interface SettingsAuditControllerOptions { readonly scope: ReadScope; readonly reader?: SettingsAuditReader; readonly allowedModules: readonly SettingsAuditModule[]; readonly target?: SettingsAuditTarget; readonly onAccessFailure: (kind: 'unauthenticated' | 'forbidden') => void; readonly hasUnresolvedWrite?: () => boolean; readonly retainedView?: SettingsAuditViewState }
export interface SettingsAuditSnapshot { readonly draft: SettingsAuditDraft | null; readonly errors: Readonly<Record<string, string>>; readonly disposed: boolean; readonly readDenied: boolean }
export interface SettingsAuditViewState { readonly draft: SettingsAuditDraft; readonly applied: SettingsAuditQuery | null }

export class SettingsAuditController {
  readonly scope: ReadScope; readonly query: LatestQuery<SettingsAuditQuery, SettingsAuditPage>; readonly allowedModules: readonly SettingsAuditModule[];
  readonly #options: SettingsAuditControllerOptions; readonly #listeners = new Set<() => void>(); readonly #initial: SettingsAuditDraft; readonly #unwatchQuery: () => void; readonly #resumeQuery: SettingsAuditQuery | null;
  #snapshot: SettingsAuditSnapshot; #started = false;
  constructor(options: SettingsAuditControllerOptions) {
    if (new Set(options.allowedModules).size !== options.allowedModules.length || options.allowedModules.some(m => !auditModules.includes(m))) throw new TypeError('Invalid explicit audit presentation capabilities');
    this.#options = options; this.allowedModules = Object.freeze([...options.allowedModules]);
    this.scope = new ReadScope(options.scope.identity, `${options.scope.routeInstanceId}:settings-audit`, options.target?.objectId ?? null, () => {});
    this.#initial = Object.freeze({ ...blankAuditDraft, ...(options.target ? { module: options.target.module, objectId: options.target.objectId } : {}) });
    this.#resumeQuery = options.retainedView?.applied ?? null;
    this.#snapshot = Object.freeze({ draft: options.retainedView?.draft ?? this.#initial, errors: Object.freeze({}), disposed: false, readDenied: false });
    this.query = new LatestQuery({ scope: this.scope, execute: async read => {
      if (!options.reader) throw new HttpQueryError('not-implemented', 'SETTINGS_AUDIT_NOT_CONFIGURED');
      const page = validateSettingsAuditPage(await options.reader.readQuery(read), read.parameters);
      if (page.items.some(i => !this.allowedModules.includes(i.module))) throw new HttpQueryError('malformed-response', 'INVALID_RESPONSE');
      return page;
    } });
    this.#unwatchQuery = this.query.subscribe(() => {
      const read = this.query.getSnapshot();
      const readDenied = read.phase === 'success' ? false : read.phase === 'error' && read.error instanceof HttpQueryError && read.error.kind === 'forbidden' ? true : this.#snapshot.readDenied;
      if (!this.#snapshot.disposed && readDenied !== this.#snapshot.readDenied) this.#publish({ ...this.#snapshot, readDenied });
    });
    options.scope.signal.addEventListener('abort', this.dispose, { once: true }); if (!options.scope.active) this.dispose();
  }
  getSnapshot = (): SettingsAuditSnapshot => this.#snapshot;
  subscribe = (l: () => void): (() => void) => { if (this.#snapshot.disposed) return () => {}; this.#listeners.add(l); return () => { this.#listeners.delete(l); }; };
  get available(): boolean { return this.scope.active && this.#options.scope.active && !this.#snapshot.disposed && !!this.#options.reader && this.allowedModules.length > 0; }
  get targetLocked(): boolean { return this.#options.target !== undefined; }
  getViewState(): SettingsAuditViewState | null { if (!this.scope.active || this.#snapshot.disposed || !this.#snapshot.draft) return null; const r = this.query.getSnapshot(); return Object.freeze({ draft: this.#snapshot.draft, applied: r.request?.parameters ?? r.success?.parameters ?? null }); }
  update(patch: Partial<Omit<SettingsAuditDraft, 'objectId'>>): void {
    const old = this.#snapshot.draft; if (!old || !this.scope.active || this.#snapshot.disposed) return;
    const module = this.targetLocked ? old.module : patch.module ?? old.module;
    if (module !== 'ALL' && !this.allowedModules.includes(module)) return;
    this.#publish({ ...this.#snapshot, draft: Object.freeze({ module, objectId: old.objectId, objectSearch: patch.objectSearch ?? old.objectSearch, actorSearch: patch.actorSearch ?? old.actorSearch, action: patch.action ?? old.action, dateFrom: patch.dateFrom === undefined ? old.dateFrom : patch.dateFrom, dateTo: patch.dateTo === undefined ? old.dateTo : patch.dateTo }), errors: Object.freeze({}) });
  }
  start(): void { if (this.#started || !this.available) return; this.#started = true; if (this.#resumeQuery) void this.#run(this.#resumeQuery); else this.apply(); }
  apply(): void { const d = this.#snapshot.draft; if (!d || !this.available || !this.#valid(d)) return; const p = this.query.getSnapshot(); void this.#run({ ...d, page: 1, pageSize: p.success?.parameters.pageSize ?? p.request?.parameters.pageSize ?? 20 }); }
  reset(): void { if (!this.scope.active || this.#snapshot.disposed) return; this.#publish({ ...this.#snapshot, draft: this.#initial, errors: Object.freeze({}) }); this.apply(); }
  retry(): void { const s = this.query.getSnapshot(); if (this.available && s.phase === 'error' && s.request) void this.#run(s.request.parameters); }
  page(page: number): void { const s = this.query.getSnapshot(), ok = s.success; if (this.available && s.phase !== 'loading' && ok && Number.isSafeInteger(page) && page >= 1 && page <= Math.max(1, Math.ceil(ok.data.total / ok.parameters.pageSize))) void this.#run({ ...ok.parameters, page }); }
  pageSize(pageSize: 20 | 50 | 100): void { const s = this.query.getSnapshot(); if (this.available && s.phase !== 'loading' && [20, 50, 100].includes(pageSize)) void this.#run({ ...(s.success?.parameters ?? s.request?.parameters ?? { ...this.#initial, page: 1, pageSize: 20 }), page: 1, pageSize }); }
  readonly dispose = (): void => { if (this.#snapshot.disposed) return; this.#options.scope.signal.removeEventListener('abort', this.dispose); this.#unwatchQuery(); this.scope.dispose(); this.query.dispose(); this.#publish({ draft: null, errors: Object.freeze({}), disposed: true, readDenied: false }); this.#listeners.clear(); };
  #valid(d: SettingsAuditDraft): boolean {
    const errors: Record<string, string> = {};
    if (d.objectSearch.length > 200 || /[\x00-\x1f\x7f]/.test(d.objectSearch)) errors.objectSearch = '对象搜索最长200字，不能含不可用字符。';
    if (d.actorSearch.length > 200 || /[\x00-\x1f\x7f]/.test(d.actorSearch)) errors.actorSearch = '操作人搜索最长200字，不能含不可用字符。';
    if (d.dateFrom !== null && !validAuditDate(d.dateFrom)) errors.dateFrom = '请输入有效开始日期。';
    if (d.dateTo !== null && !validAuditDate(d.dateTo)) errors.dateTo = '请输入有效结束日期。';
    if (d.dateFrom && d.dateTo && !errors.dateFrom && !errors.dateTo && d.dateFrom > d.dateTo) errors.dateTo = '结束日期不能早于开始日期。';
    if (d.module !== 'ALL' && !this.allowedModules.includes(d.module)) errors.module = '当前未开放此模块的操作记录。';
    try { parseSettingsAuditQuery({ ...d, page: 1, pageSize: 20 }); } catch { if (!Object.keys(errors).length) errors.query = '筛选条件不可用，请检查后重试。'; }
    this.#publish({ ...this.#snapshot, errors: Object.freeze(errors) }); return !Object.keys(errors).length;
  }
  async #run(parameters: SettingsAuditQuery): Promise<void> {
    if (!this.available || (parameters.module !== 'ALL' && !this.allowedModules.includes(parameters.module))) return;
    const res = await this.query.run(parameters);
    if (res.status !== 'error' || !this.scope.active || !(res.error instanceof HttpQueryError) || (res.error.kind !== 'unauthenticated' && res.error.kind !== 'forbidden')) return;
    if (res.error.kind === 'forbidden' && this.#options.hasUnresolvedWrite?.()) return;
    const kind = res.error.kind;
    try { this.#options.onAccessFailure(kind); } catch {} finally { this.#options.scope.dispose(); }
  }
  #publish(s: SettingsAuditSnapshot): void { this.#snapshot = Object.freeze(s); for (const l of [...this.#listeners]) try { l(); } catch {} }
}
