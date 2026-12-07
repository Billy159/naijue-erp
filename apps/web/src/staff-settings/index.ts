import type { QueryRead } from '../loading/index.ts';
import type { ReadScope } from '../loading/index.ts';
import type { SettingsDirectoryReader, SettingsReference, SettingsErrors } from '../settings/stores/index.ts';
import { MaintenanceClientError, exactRecord, isLowercaseUuid as uuid, isRequestKey as key, isSafeVersion as version, validateMaintenanceCommandReceipt, validateMaintenanceMutationResult, createKeyedWorkspace, deepFreeze, type MaintenanceErrorKind } from '../transport/index.ts';
import { validateSettingsName } from '../settings/stores/index.ts';
import { HttpQueryError, type HttpQueryOptions } from '../transport/index.ts';
import { createCommandHttpTransport } from '../transport/index.ts';
import { createOrganizationMaintenanceReadClient } from '../settings/stores/index.ts';

export interface StaffSettingsRecord { readonly id: string; readonly name: string; readonly role: string; readonly hall: SettingsReference | null; readonly contact: string | null; readonly employmentStatus: string; readonly version: number; readonly account: { readonly id: string; readonly staffId: string; readonly loginName: string; readonly loginEnabled: boolean; readonly version: number } | null }
export interface StaffSettingsQuery { readonly search: string; readonly role: string; readonly hallId: string | null; readonly employmentStatus: '在职' | '离职' | 'all'; readonly loginStatus: '' | 'open' | 'closed'; readonly page: number; readonly pageSize: 20 | 50 | 100 }
export interface StaffSettingsPage { readonly items: readonly StaffSettingsRecord[]; readonly total: number; readonly page: number; readonly pageSize: 20 | 50 | 100 }
export interface StaffSettingsReader {
  readonly capabilities?: { readonly roleFilter?: true; readonly loginStatusFilter?: true | 'open-only'; readonly loginNameSearch?: true };
  readList(read: QueryRead<StaffSettingsQuery>): Promise<StaffSettingsPage>;
  readDetail(read: QueryRead<{ readonly id: string }>): Promise<StaffSettingsRecord | null>;
}
export interface StaffRoleOption { readonly value: string; readonly label: string; readonly requiresHall: boolean }
export interface StaffSettingsDraft { readonly name: string; readonly role: string; readonly hall: SettingsReference | null; readonly contact: string; readonly loginName: string; readonly loginEnabled: boolean }
export interface StaffSettingsProps { readonly audit?: import('../settings/audit/index.ts').SettingsAuditCapability; readonly scope: ReadScope; readonly reader?: StaffSettingsReader; readonly directory?: SettingsDirectoryReader; readonly roles: readonly StaffRoleOption[]; readonly canPrepare: boolean; readonly workspace?: StaffSettingsWorkspace; readonly onAccessFailure: (kind: 'unauthenticated' | 'forbidden') => void }
export const initialStaffSettingsQuery: StaffSettingsQuery = Object.freeze({ search: '', role: '', hallId: null, employmentStatus: '在职', loginStatus: '', page: 1, pageSize: 20 });
export type StaffCommand = import('../../../../packages/application/src/staff-maintenance-service.ts').StaffMaintenanceCommand;
export type StaffReceiptIdentity = { readonly requestKey: string; readonly action: 'CREATE' } | { readonly requestKey: string; readonly action: 'EDIT' | 'LEAVE' | 'REINSTATE'; readonly id: string; readonly expectedVersion: number };
export interface StaffCommandResult { readonly operationId: string; readonly kind: 'STAFF'; readonly targetId: string; readonly version: number }
export interface StaffCommandReceipt { readonly requestKey: string; readonly action: StaffCommand['action']; readonly status: 'COMMITTED'; readonly completedAt: string; readonly result: StaffCommandResult }
export interface StaffCommandClient { execute(command: StaffCommand, signal: AbortSignal): Promise<StaffCommandResult>; receipt(original: StaffReceiptIdentity, signal: AbortSignal): Promise<StaffCommandReceipt> }
export type StaffErrorKind = MaintenanceErrorKind;
export class StaffClientError extends MaintenanceClientError {
  constructor(kind: StaffErrorKind, code: string, outcome: 'not-sent' | 'rejected' | 'uncertain' | 'read', status: number | null = null) { super(kind, code, outcome, status, 'StaffClientError'); }
}
const exact = (v: unknown, keys: readonly string[]) => exactRecord(v, keys, 'Invalid staff shape', true);
const bytes = (v: string) => new TextEncoder().encode(v).byteLength;

export function validateStaffSettingsDraft(draft: Readonly<StaffSettingsDraft>, record: StaffSettingsRecord | null, roles: readonly StaffRoleOption[], hasPassword = false): SettingsErrors {
  const errors: Record<string, string> = {}, name = validateSettingsName(draft.name), role = roles.find(i => i.value === draft.role);
  if (name || draft.name.includes('\0')) errors.name = name ?? '名称包含不可用字符。';
  if (!role || !['ADMIN', 'WAREHOUSE', 'SALESPERSON'].includes(draft.role)) errors.role = '请选择已开放的角色。';
  if ((role?.requiresHall || draft.role === 'SALESPERSON') && !draft.hall) errors.hall = '请选择所属营业厅。';
  if ((record?.account || draft.loginEnabled) && !draft.loginName.trim()) errors.loginName = '请输入登录账号。';
  if (draft.contact.length > 2048 || draft.contact.includes('\0')) errors.contact = '联系方式过长或包含不可用字符。';
  if ((record?.account || draft.loginEnabled) && (bytes(draft.loginName) > 256 || draft.loginName.includes('\0'))) errors.loginName = '登录账号过长或包含不可用字符。';
  if (!record?.account && draft.loginEnabled && !hasPassword) errors.password = '请输入初始密码。';
  if (record?.employmentStatus === '离职' && draft.loginEnabled) errors.loginEnabled = '离职员工不能开通登录。';
  return errors;
}
export function projectStaffSettingsRecord(item: import('../../../../packages/application/src/organization-maintenance-service.ts').OrganizationMaintenanceRecord): StaffSettingsRecord {
  if (item.kind !== 'STAFF') throw new TypeError('Expected native staff record');
  return { id: item.id, name: item.name, role: item.role, hall: item.hall ? { id: item.hall.id, name: item.hall.name } : null, contact: item.contact, employmentStatus: item.employmentStatus, version: item.version, account: item.account ? { id: item.account.id, staffId: item.id, loginName: item.account.loginName, loginEnabled: item.account.loginEnabled, version: item.account.version } : null };
}
export function validateStaffCommand(value: unknown): StaffCommand {
  const action = (value as { action?: unknown } | null)?.action;
  if (action !== 'CREATE' && action !== 'EDIT' && action !== 'LEAVE' && action !== 'REINSTATE') throw new TypeError('Invalid staff action');
  const full = action === 'CREATE' || action === 'EDIT';
  const row = exact(value, ['action', 'requestKey', ...(action === 'CREATE' ? [] : ['id', 'expectedVersion']), ...(full ? ['values', 'account'] : [])]);
  if (!key(row.requestKey) || (action !== 'CREATE' && (!uuid(row.id) || !version(row.expectedVersion)))) throw new TypeError('Invalid staff identity');
  if (!full) return { action, requestKey: row.requestKey, id: row.id as string, expectedVersion: row.expectedVersion as number };
  const v = exact(row.values, ['name', 'role', 'hallId', 'contact']);
  if (typeof v.name !== 'string' || !v.name.trim() || v.name.length > 2048 || v.name.includes('\0') || !['ADMIN', 'WAREHOUSE', 'SALESPERSON'].includes(v.role as string) || (v.hallId !== null && !uuid(v.hallId)) || (v.role === 'SALESPERSON' && v.hallId === null) || (v.contact !== null && (typeof v.contact !== 'string' || v.contact.length > 2048 || v.contact.includes('\0')))) throw new TypeError('Invalid staff values');
  const values: Extract<StaffCommand, { action: 'CREATE' }>['values'] = { name: v.name, role: v.role as 'ADMIN' | 'WAREHOUSE' | 'SALESPERSON', hallId: v.hallId as string | null, contact: v.contact as string | null };
  let account: Extract<StaffCommand, { action: 'CREATE' }>['account'] = null;
  if (row.account !== null) {
    const a = exact(row.account, ['id', 'expectedVersion', 'loginName', 'loginEnabled', 'password']);
    if ((a.id !== null && !uuid(a.id)) || (a.expectedVersion !== null && !version(a.expectedVersion)) || (a.id === null) !== (a.expectedVersion === null) || (action === 'CREATE' && a.id !== null) || typeof a.loginName !== 'string' || !a.loginName.trim() || a.loginName.includes('\0') || bytes(a.loginName) > 256 || typeof a.loginEnabled !== 'boolean' || (a.password !== null && (typeof a.password !== 'string' || !a.password || bytes(a.password) > 1024)) || (a.id === null && a.password === null)) throw new TypeError('Invalid linked account');
    account = { id: a.id as string | null, expectedVersion: a.expectedVersion as number | null, loginName: a.loginName, loginEnabled: a.loginEnabled, password: a.password as string | null };
  }
  return action === 'CREATE' ? { action, requestKey: row.requestKey, values, account } : { action, requestKey: row.requestKey, id: row.id as string, expectedVersion: row.expectedVersion as number, values, account };
}
export const staffReceiptIdentity = (c: StaffCommand): StaffReceiptIdentity => Object.freeze(c.action === 'CREATE' ? { action: c.action, requestKey: c.requestKey } : { action: c.action, requestKey: c.requestKey, id: c.id, expectedVersion: c.expectedVersion });
export function validateStaffReceiptIdentity(value: unknown): StaffReceiptIdentity {
  const action = (value as { action?: unknown } | null)?.action;
  if (action !== 'CREATE' && action !== 'EDIT' && action !== 'LEAVE' && action !== 'REINSTATE') throw new TypeError('Invalid receipt action');
  const row = exact(value, action === 'CREATE' ? ['action', 'requestKey'] : ['action', 'requestKey', 'id', 'expectedVersion']);
  if (!key(row.requestKey) || (action !== 'CREATE' && (!uuid(row.id) || !version(row.expectedVersion)))) throw new TypeError('Invalid receipt identity');
  return action === 'CREATE' ? { action, requestKey: row.requestKey } : { action, requestKey: row.requestKey, id: row.id as string, expectedVersion: row.expectedVersion as number };
}
export const validateStaffResult = (v: unknown, orig: StaffReceiptIdentity): StaffCommandResult => validateMaintenanceMutationResult(v, 'STAFF', orig, { allowNullPrototype: true, message: 'Invalid staff result' });
export const validateStaffReceipt = (v: unknown, orig: StaffReceiptIdentity): StaffCommandReceipt => validateMaintenanceCommandReceipt(v, orig, raw => validateStaffResult(raw, orig), { allowNullPrototype: true, message: 'Invalid staff receipt' });
export const safeStaffEditorRecord = (r: StaffSettingsRecord): StaffSettingsRecord => ({ id: r.id, name: r.name, role: r.role, hall: r.hall ? { id: r.hall.id, name: r.hall.name } : null, contact: r.contact, employmentStatus: r.employmentStatus, version: r.version, account: r.account ? { id: r.account.id, staffId: r.account.staffId, loginName: r.account.loginName, loginEnabled: r.account.loginEnabled, version: r.account.version } : null });
export function validateStaffReadback(r: StaffSettingsRecord | null, res: StaffCommandResult): StaffSettingsRecord {
  if (!r || r.id !== res.targetId || !version(r.version) || r.version < res.version || (r.account && (!uuid(r.account.id) || r.account.staffId !== r.id || !version(r.account.version)))) throw new TypeError('Invalid staff readback');
  return safeStaffEditorRecord(r);
}
export function createStaffSettingsHttpReader(options: HttpQueryOptions): StaffSettingsReader {
  const client = createOrganizationMaintenanceReadClient(options);
  return Object.freeze<StaffSettingsReader>({
    capabilities: Object.freeze({ roleFilter: true, loginStatusFilter: true, loginNameSearch: true }),
    async readList(read) {
      const q = read.parameters;
      if (!['', 'open', 'closed'].includes(q.loginStatus) || !['在职', '离职', 'all'].includes(q.employmentStatus)) throw new HttpQueryError('invalid-request', 'INVALID_STAFF_QUERY');
      const r = await client.readList('STAFF', { search: q.search, status: q.employmentStatus === '在职' ? 'normal' : q.employmentStatus === '离职' ? 'disabled' : 'all', hallId: q.hallId, page: q.page, pageSize: q.pageSize, role: q.role as '' | 'ADMIN' | 'WAREHOUSE' | 'SALESPERSON', loginStatus: q.loginStatus }, read.signal);
      return { page: r.page, pageSize: r.pageSize, total: r.total, items: r.items.map(projectStaffSettingsRecord) };
    },
    async readDetail(read) { const r = await client.readDetail('STAFF', read.parameters.id, read.signal); return r === null ? null : projectStaffSettingsRecord(r); },
  });
}
const commandCodes: Readonly<Record<number, readonly string[]>> = {
  400: ['INVALID_STAFF_COMMAND', 'INVALID_ACCOUNT_COMMAND', 'INVALID_ACCOUNT_PASSWORD', 'INVALID_PARTY_INPUT', 'INVALID_ID', 'INVALID_HTTP_INPUT', 'INVALID_REQUEST', 'INVALID_JSON'],
  401: ['UNAUTHENTICATED'], 403: ['FORBIDDEN'], 404: ['STAFF_NOT_FOUND'],
  409: ['VERSION_CONFLICT', 'IDEMPOTENCY_CONFLICT', 'VERSION_STORAGE_OVERFLOW', 'NO_STAFF_CHANGE', 'INVALID_STAFF_STATE', 'INVALID_STAFF_ACCOUNT_STATE', 'STAFF_REFERENCE_UNAVAILABLE', 'LAST_AVAILABLE_ADMIN', 'ACCOUNT_LOGIN_CONFLICT'],
  429: ['AUTHENTICATION_BUSY'], 413: ['BODY_TOO_LARGE'], 415: ['UNSUPPORTED_MEDIA_TYPE'], 503: ['ACCOUNT_CREDENTIALS_NOT_READY'], 500: ['INTERNAL_ERROR'],
};
const receiptCodes: Readonly<Record<number, readonly string[]>> = { 400: commandCodes[400]!, 401: ['UNAUTHENTICATED'], 403: ['FORBIDDEN'], 404: ['RECEIPT_NOT_FOUND'], 500: ['INTERNAL_ERROR'] };

export function createStaffSettingsCommandClient(options: HttpQueryOptions): StaffCommandClient {
  const { base, checked, request } = createCommandHttpTransport(options, {
    label: 'staff', defaultMaxResponseBytes: 8 * 1024 * 1024, maxMaxResponseBytes: 32 * 1024 * 1024, maxRequestBytes: 16_384,
    invalidInputCode: 'INVALID_STAFF_COMMAND', abortedCode: 'STAFF_ABORTED', timeoutCode: 'STAFF_TIMEOUT', commandCodes, receiptCodes,
    isRejected: (s, c, w) => (s >= 400 && s < 500 && s !== 429) || (w && s === 429 && c === 'AUTHENTICATION_BUSY') || (s === 503 && c === 'ACCOUNT_CREDENTIALS_NOT_READY'),
    createError: (kind, code, outcome, status) => new StaffClientError(kind, code, outcome, status), isError: (e): e is StaffClientError => e instanceof StaffClientError,
  });
  return Object.freeze<StaffCommandClient>({
    execute(command, signal) {
      const input = checked(() => validateStaffCommand(command), true), orig = staffReceiptIdentity(input);
      if ((input.action === 'CREATE' || input.action === 'EDIT') && input.account?.password != null && new URL(base).protocol !== 'https:') return Promise.reject(new StaffClientError('invalid-request', 'HTTPS_REQUIRED', 'not-sent'));
      return request('/staff/commands', signal, v => validateStaffResult(v, orig), input);
    },
    receipt(identity, signal) { const orig = checked(() => validateStaffReceiptIdentity(identity)); return request(`/staff/receipts/${encodeURIComponent(orig.requestKey)}`, signal, v => validateStaffReceipt(v, orig)); },
  });
}
export type StaffEditorIntent = 'edit' | 'LEAVE' | 'REINSTATE';
export interface StaffWriteState { readonly phase: 'idle' | 'submitting' | 'uncertain' | 'recovering' | 'rejected' | 'committed'; readonly original: StaffReceiptIdentity | null; readonly result: StaffCommandResult | null; readonly error: StaffClientError | null }
export interface StaffEditorSnapshot { readonly draft: Readonly<StaffSettingsDraft> | null; readonly errors: SettingsErrors; readonly dirty: boolean; readonly closePrompt: boolean; readonly disposed: boolean; readonly write: StaffWriteState; readonly needsPasswordReentry: boolean; readonly passwordIntent: boolean; readonly readback: { readonly phase: 'idle' | 'loading' | 'ready' | 'error'; readonly record: StaffSettingsRecord | null; readonly error: StaffClientError | null } }
export interface StaffEditorOptions { readonly client: StaffCommandClient; readonly reader: StaffSettingsReader; readonly newRequestKey: () => string; readonly writesEnabled: () => boolean; readonly onAccessFailure: (kind: 'unauthenticated' | 'forbidden') => void; readonly onCommitted?: (result: StaffCommandResult) => void; readonly hasOtherUnresolvedWrite?: () => boolean }

const emptyWrite = (): StaffWriteState => ({ phase: 'idle', original: null, result: null, error: null });
const emptyReadback = (): StaffEditorSnapshot['readback'] => ({ phase: 'idle', record: null, error: null });

export class StaffSettingsController {
  readonly scope: ReadScope; readonly intent: StaffEditorIntent;
  readonly #roles: readonly StaffRoleOption[]; readonly #options: StaffEditorOptions | undefined;
  #record: StaffSettingsRecord | null; #baseline: Readonly<StaffSettingsDraft> | null; #snapshot: StaffEditorSnapshot;
  readonly #listeners = new Set<() => void>(); readonly #abort = () => this.dispose(); readonly #controller = new AbortController();
  constructor(scope: ReadScope, record: StaffSettingsRecord | null, roles: readonly StaffRoleOption[], options?: StaffEditorOptions, intent: StaffEditorIntent = 'edit') {
    if (intent !== 'edit' && !record) throw new TypeError('Employment action requires a current staff detail');
    this.scope = scope; this.intent = intent; this.#record = record ? deepFreeze(safeStaffEditorRecord(record)) : null; this.#roles = deepFreeze(roles); this.#options = options;
    this.#baseline = deepFreeze({ name: record?.name ?? '', role: record?.role ?? '', hall: record?.hall ?? null, contact: record?.contact ?? '', loginName: record?.account?.loginName ?? '', loginEnabled: record ? record.account?.loginEnabled ?? false : true });
    this.#snapshot = Object.freeze({ draft: this.#baseline, errors: Object.freeze({}), dirty: false, closePrompt: false, disposed: false, needsPasswordReentry: false, passwordIntent: false, write: Object.freeze(emptyWrite()), readback: Object.freeze(emptyReadback()) });
    scope.signal.addEventListener('abort', this.#abort, { once: true }); if (!scope.active) this.dispose();
  }
  get record(): StaffSettingsRecord | null { return this.#record; }
  getSnapshot = (): StaffEditorSnapshot => this.#snapshot;
  subscribe = (l: () => void): (() => void) => { if (this.#snapshot.disposed) return () => {}; this.#listeners.add(l); return () => { this.#listeners.delete(l); }; };
  get writesEnabled(): boolean { return this.#alive() && this.#options?.writesEnabled() === true; }
  get hasUnresolvedWrite(): boolean { return ['submitting', 'uncertain', 'recovering'].includes(this.#snapshot.write.phase); }
  get locked(): boolean { return this.hasUnresolvedWrite || this.#snapshot.write.phase === 'committed'; }
  update(patch: Partial<StaffSettingsDraft>): void {
    if (!this.#alive() || !this.#snapshot.draft || this.locked || this.intent !== 'edit') return;
    const old = this.#snapshot.draft, hall = patch.hall === undefined ? old.hall : patch.hall;
    const draft = deepFreeze({ name: patch.name ?? old.name, role: patch.role ?? old.role, hall: hall ? { id: hall.id, name: hall.name } : null, contact: patch.contact ?? old.contact, loginName: patch.loginName ?? old.loginName, loginEnabled: patch.loginEnabled ?? old.loginEnabled });
    const optOut = !this.record?.account && patch.loginEnabled === false, passwordIntent = !optOut && this.#snapshot.passwordIntent, needsPasswordReentry = !optOut && this.#snapshot.needsPasswordReentry;
    this.#publish({ ...this.#snapshot, draft, errors: Object.freeze({}), dirty: passwordIntent || JSON.stringify(draft) !== JSON.stringify(this.#baseline), passwordIntent, needsPasswordReentry, closePrompt: false });
  }
  setPasswordIntent(present: boolean): void { if (typeof present === 'boolean' && this.#alive() && this.#snapshot.draft && !this.locked && this.intent === 'edit') this.#publish({ ...this.#snapshot, passwordIntent: present, needsPasswordReentry: false, errors: Object.freeze({}), dirty: present || JSON.stringify(this.#snapshot.draft) !== JSON.stringify(this.#baseline) }); }
  passwordInputDetached(): void { if (this.#alive() && !this.locked && this.#snapshot.passwordIntent) this.#publish({ ...this.#snapshot, needsPasswordReentry: true }); }
  cancelPasswordReset(): void { if (this.record?.account && this.#snapshot.draft && !this.locked && !this.#snapshot.disposed) this.#publish({ ...this.#snapshot, passwordIntent: false, needsPasswordReentry: false, errors: Object.freeze({}), dirty: JSON.stringify(this.#snapshot.draft) !== JSON.stringify(this.#baseline) }); }
  validate(hasPassword = false): SettingsErrors {
    if (!this.#snapshot.draft || this.#snapshot.disposed) return Object.freeze({});
    const errors: Record<string, string> = this.intent === 'edit' ? { ...validateStaffSettingsDraft(this.#snapshot.draft, this.record, this.#roles, hasPassword) } : {};
    if (this.intent !== 'edit' && this.record?.employmentStatus !== (this.intent === 'LEAVE' ? '在职' : '离职')) errors.employment = '员工状态已改变，请关闭并重新读取。';
    if ((this.#snapshot.needsPasswordReentry || this.#snapshot.passwordIntent) && !hasPassword) errors.password = '上次密码已清除，请重新输入，或取消本次改密。';
    this.#publish({ ...this.#snapshot, errors: Object.freeze(errors) }); return errors;
  }
  submit(password = ''): Promise<void> {
    const options = this.#options;
    if (!options || !this.#snapshot.draft || !this.writesEnabled || this.locked || Object.keys(this.validate(typeof password === 'string' && password.length > 0)).length || (this.intent === 'edit' && this.record && !this.#snapshot.dirty && password === '')) return Promise.resolve();
    if (typeof password !== 'string' || new TextEncoder().encode(password).byteLength > 1024) { this.#publish({ ...this.#snapshot, errors: Object.freeze({ password: '密码过长或不可用，请重新输入。' }), needsPasswordReentry: true }); return Promise.resolve(); }
    let command: StaffCommand;
    try { command = this.#command(options.newRequestKey(), password); } catch { this.#publish({ ...this.#snapshot, write: { phase: 'rejected', original: null, result: null, error: new StaffClientError('invalid-request', 'INVALID_STAFF_COMMAND', 'not-sent') } }); return Promise.resolve(); }
    const original = staffReceiptIdentity(command), hadPassword = (command.action === 'CREATE' || command.action === 'EDIT') && command.account?.password != null;
    this.#publish({ ...this.#snapshot, needsPasswordReentry: hadPassword, passwordIntent: hadPassword, closePrompt: false, write: { phase: 'submitting', original, result: null, error: null } });
    let pending: Promise<StaffCommandResult>;
    try { pending = options.client.execute(command, this.#controller.signal); } catch (e: unknown) { pending = Promise.reject(e); }
    return pending.then(res => { if (this.#alive()) this.#commit(original, validateStaffResult(res, original)); }).catch((e: unknown) => {
      if (!this.#alive()) return;
      const safe = e instanceof StaffClientError ? e : new StaffClientError('malformed-response', 'INVALID_RESPONSE', 'uncertain');
      this.#publish({ ...this.#snapshot, write: { phase: ['not-sent', 'rejected'].includes(safe.outcome) ? 'rejected' : 'uncertain', original, result: null, error: safe } }); this.#accessFailure(safe);
    });
  }
  #command(requestKey: string, password: string): StaffCommand {
    const draft = this.#snapshot.draft!, r = this.record;
    if (this.intent !== 'edit') return validateStaffCommand({ action: this.intent, requestKey, id: r?.id, expectedVersion: r?.version });
    const accChg = r?.account ? draft.loginName !== r.account.loginName || draft.loginEnabled !== r.account.loginEnabled || password !== '' : draft.loginEnabled;
    const account = accChg ? { id: r?.account?.id ?? null, expectedVersion: r?.account?.version ?? null, loginName: draft.loginName, loginEnabled: draft.loginEnabled, password: password || null } : null;
    const values = { name: draft.name, role: draft.role, hallId: draft.hall?.id ?? null, contact: r && draft.contact === this.#baseline?.contact ? r.contact : draft.contact === '' ? null : draft.contact };
    return validateStaffCommand(r ? { action: 'EDIT', requestKey, id: r.id, expectedVersion: r.version, values, account } : { action: 'CREATE', requestKey, values, account });
  }
  async recover(): Promise<void> {
    const options = this.#options, original = this.#snapshot.write.original;
    if (!options || !original || !this.#alive() || this.#snapshot.write.phase !== 'uncertain') return;
    this.#publish({ ...this.#snapshot, write: { phase: 'recovering', original, result: null, error: null } });
    try { const receipt = await options.client.receipt(original, this.#controller.signal); if (this.#alive()) this.#commit(original, validateStaffReceipt(receipt, original).result); }
    catch (e: unknown) { if (!this.#alive()) return; const safe = e instanceof StaffClientError ? e : new StaffClientError('malformed-response', 'INVALID_RESPONSE', 'read'); this.#publish({ ...this.#snapshot, write: { phase: 'uncertain', original, result: null, error: safe } }); this.#accessFailure(safe); }
  }
  async readback(): Promise<void> {
    const options = this.#options, result = this.#snapshot.write.result;
    if (!options || !result || !this.#alive() || this.#snapshot.write.phase !== 'committed' || this.#snapshot.readback.phase === 'loading') return;
    this.#publish({ ...this.#snapshot, readback: { phase: 'loading', record: null, error: null } });
    try {
      const record = await options.reader.readDetail({ parameters: { id: result.targetId }, signal: this.#controller.signal, identity: this.scope.identity, routeInstanceId: this.scope.routeInstanceId, entityId: result.targetId });
      if (this.#alive()) this.#publish({ ...this.#snapshot, readback: { phase: 'ready', record: deepFreeze(validateStaffReadback(record, result)), error: null } });
    } catch (e: unknown) {
      if (!this.#alive()) return;
      const kind = e instanceof HttpQueryError && (e.kind === 'unauthenticated' || e.kind === 'forbidden') ? e.kind : 'malformed-response';
      const safe = new StaffClientError(kind, kind === 'unauthenticated' ? 'UNAUTHENTICATED' : kind === 'forbidden' ? 'FORBIDDEN' : 'READBACK_FAILED', 'read');
      this.#publish({ ...this.#snapshot, readback: { phase: 'error', record: null, error: safe } }); this.#accessFailure(safe);
    }
  }
  requestClose(): boolean { if (this.#snapshot.disposed) return true; if (this.hasUnresolvedWrite) return false; if (!this.#snapshot.dirty) { this.dispose(); return true; } this.#publish({ ...this.#snapshot, closePrompt: true }); return false; }
  keepEditing(): void { if (!this.#snapshot.disposed) this.#publish({ ...this.#snapshot, closePrompt: false }); }
  discard(): boolean { if (this.hasUnresolvedWrite) return false; this.dispose(); return true; }
  canLeave(): boolean { return !this.hasUnresolvedWrite && !this.#snapshot.dirty; }
  dispose(): void { if (this.#snapshot.disposed) return; this.scope.signal.removeEventListener('abort', this.#abort); this.#controller.abort(); this.#record = null; this.#baseline = null; this.#publish({ draft: null, errors: Object.freeze({}), dirty: false, closePrompt: false, disposed: true, needsPasswordReentry: false, passwordIntent: false, write: emptyWrite(), readback: emptyReadback() }); this.#listeners.clear(); }
  #alive(): boolean { return this.scope.active && !this.#snapshot.disposed; }
  #commit(original: StaffReceiptIdentity, result: StaffCommandResult): void { this.#publish({ ...this.#snapshot, dirty: false, closePrompt: false, needsPasswordReentry: false, passwordIntent: false, write: { phase: 'committed', original, result, error: null } }); try { this.#options?.onCommitted?.(result); } catch {} void this.readback(); }
  #accessFailure(error: StaffClientError): void { if ((error.kind !== 'unauthenticated' && error.kind !== 'forbidden') || (error.kind === 'forbidden' && (this.hasUnresolvedWrite || this.#options?.hasOtherUnresolvedWrite?.()))) return; this.scope.dispose(); try { this.#options?.onAccessFailure(error.kind); } catch {} }
  #publish(s: StaffEditorSnapshot): void { this.#snapshot = Object.freeze({ ...s, write: Object.freeze(s.write), readback: Object.freeze(s.readback) }); for (const l of [...this.#listeners]) try { l(); } catch {} }
}
export interface StaffSettingsViewState { draft: StaffSettingsQuery; executed: StaffSettingsQuery; hall: SettingsReference | null; readonly tableScroll: { top: number; left: number } }
export const createStaffSettingsViewState = (): StaffSettingsViewState => ({ draft: { ...initialStaffSettingsQuery }, executed: { ...initialStaffSettingsQuery }, hall: null, tableScroll: { top: 0, left: 0 } });
export interface StaffWorkspaceOptions extends StaffEditorOptions { readonly scope: ReadScope; readonly roles: readonly StaffRoleOption[] }
export function createStaffSettingsWorkspace(options: StaffWorkspaceOptions) {
  const ws = createKeyedWorkspace(options.scope, ['s'] as const, createStaffSettingsViewState, (_k, a) => { const [r, i] = a as [StaffSettingsRecord | null, StaffEditorIntent]; return new StaffSettingsController(options.scope, r, options.roles, options, i); });
  return Object.freeze({ scope: ws.scope, matches: ws.matches, subscribe: ws.subscribe, getSnapshot: () => ws.getSnapshot().s, getViewState: () => ws.getViewState(), open: (r: StaffSettingsRecord | null, i: StaffEditorIntent = 'edit') => ws.open('s', [r, i]), close: () => ws.close('s'), canLeave: ws.canLeave, hasUnresolvedWrite: ws.hasUnresolvedWrite, dispose: ws.dispose });
}
export type StaffSettingsWorkspace = ReturnType<typeof createStaffSettingsWorkspace>;
export const staffRejectionMessage = (code: string): string => ({ VERSION_CONFLICT: '资料已被他人修改，请关闭并重新读取后填写，不能强制覆盖。', ACCOUNT_LOGIN_CONFLICT: '登录账号已被使用，请更换账号名称。', LAST_AVAILABLE_ADMIN: '必须保留至少一名可正常登录的在职管理员。', INVALID_STAFF_STATE: '员工状态已改变，请重新读取。', INVALID_STAFF_ACCOUNT_STATE: '员工或关联账号状态已改变，请重新读取。', STAFF_REFERENCE_UNAVAILABLE: '所选营业厅已不可用，请重新选择。', NO_STAFF_CHANGE: '资料没有变化，无需提交。', VERSION_STORAGE_OVERFLOW: '资料版本已达技术上限，不能变更。', IDEMPOTENCY_CONFLICT: '操作身份已被其他内容使用，请核实后重新准备。', AUTHENTICATION_BUSY: '密码处理繁忙，本次未保存。请稍后重新输入密码并点击确定；也可取消本次编辑。', INVALID_ACCOUNT_PASSWORD: '密码不符合当前要求，请重新输入。', ACCOUNT_CREDENTIALS_NOT_READY: '账号服务暂未就绪，本次保存未执行。', STAFF_NOT_FOUND: '员工不存在或已不可访问，请重新读取。', HTTPS_REQUIRED: '请通过安全连接提交密码。' } as Readonly<Record<string, string>>)[code] ?? '请求未被接受，请检查填写内容后再提交。';
