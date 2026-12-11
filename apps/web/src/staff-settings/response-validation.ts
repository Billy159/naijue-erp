import type { SettingsErrors } from '../settings/stores/maintenance-contracts.ts';
import { validateSettingsName } from '../settings/stores/maintenance-validation.ts';
import { primaryStaffRole, requiresHallForRoles, tryNormalizeStaffRoles, type StaffRole } from '../../../../packages/domain/src/roles.ts';
import type { StaffRoleOption, StaffSettingsDraft, StaffSettingsRecord } from './contracts.ts';
export function validateStaffSettingsDraft(draft: Readonly<StaffSettingsDraft>, record: StaffSettingsRecord | null, roles: readonly StaffRoleOption[], hasPassword = false): SettingsErrors {
  const errors: Record<string, string> = {}, name = validateSettingsName(draft.name);
  if (name || draft.name.includes('\0')) errors.name = name ?? '名称包含不可用字符。';
  const selected = Array.isArray(draft.roles) && draft.roles.length > 0 ? draft.roles : (draft.role ? [draft.role] : []);
  const normalized = tryNormalizeStaffRoles(selected);
  const openSet = new Set(roles.map(item => item.value));
  if (!normalized || normalized.some(value => !openSet.has(value))) errors.role = '请至少选择一个已开放的角色。';
  const needsHall = selected.some(value => value === 'SALESPERSON' || roles.find(item => item.value === value)?.requiresHall === true);
  if (needsHall && !draft.hall) errors.hall = '请选择所属营业厅。';
  if ((record?.account || draft.loginEnabled) && !draft.loginName.trim()) errors.loginName = '请输入登录账号。';
  if (draft.contact.length > 2048 || draft.contact.includes('\0')) errors.contact = '联系方式过长或包含不可用字符。';
  if ((record?.account || draft.loginEnabled) && (new TextEncoder().encode(draft.loginName).byteLength > 256 || draft.loginName.includes('\0'))) errors.loginName = '登录账号过长或包含不可用字符。';
  if (!record?.account && draft.loginEnabled && !hasPassword) errors.password = '请输入初始密码。';
  if (record?.employmentStatus === '离职' && draft.loginEnabled) errors.loginEnabled = '离职员工不能开通登录。';
  return errors;
}

export function projectStaffSettingsRecord(item: import('../../../../packages/application/src/organization-maintenance-ports.ts').OrganizationMaintenanceRecord): StaffSettingsRecord {
  if (item.kind !== 'STAFF') throw new TypeError('Expected native staff record');
  const roles = tryNormalizeStaffRoles(item.roles) ?? tryNormalizeStaffRoles([item.role]) ?? [item.role];
  return { id: item.id, name: item.name, role: item.role, roles: [...roles], hall: item.hall ? { id: item.hall.id, name: item.hall.name } : null,
    contact: item.contact, employmentStatus: item.employmentStatus, version: item.version,
    account: item.account ? { id: item.account.id, staffId: item.id, loginName: item.account.loginName, loginEnabled: item.account.loginEnabled, version: item.account.version, ...(Object.hasOwn(item.account, 'loginPassword') ? { loginPassword: item.account.loginPassword ?? null } : {}) } : null };
}
export function projectAccountSettingsRecord(item: import('../../../../packages/application/src/organization-maintenance-ports.ts').OrganizationMaintenanceRecord): import('./contracts.ts').AccountSettingsRecord {
  if (item.kind !== 'ACCOUNT' || item.createdAt === null || item.updatedAt === null) throw new TypeError('Expected native account record');
  const roles = tryNormalizeStaffRoles(item.staff.roles) ?? tryNormalizeStaffRoles([item.staff.role]) ?? [item.staff.role];
  return { id: item.id, version: item.version, loginName: item.loginName, loginEnabled: item.loginEnabled, ...(Object.hasOwn(item, 'loginPassword') ? { loginPassword: item.loginPassword ?? null } : {}),
    createdAt: item.createdAt, updatedAt: item.updatedAt,
    staff: { id: item.staff.id, name: item.staff.name, role: item.staff.role, roles: [...roles], employmentStatus: item.staff.employmentStatus, hallId: item.staff.hallId } };
}

import type { StaffCommand, StaffCommandReceipt, StaffCommandResult, StaffReceiptIdentity } from './contracts.ts';
import { exactRecord, isLowercaseUuid, isRequestKey, isSafeVersion, validateMaintenanceCommandReceipt, validateMaintenanceMutationResult } from '../transport/response-validation.ts';
const uuid = isLowercaseUuid;
const version = isSafeVersion;
const key = isRequestKey;
const exact = (value: unknown, keys: readonly string[]) => exactRecord(value, keys, 'Invalid staff shape', true);
const bytes = (value: string) => new TextEncoder().encode(value).byteLength;
export function validateStaffCommand(value: unknown): StaffCommand {
  const action = (value as { action?: unknown } | null)?.action;
  if (action !== 'CREATE' && action !== 'EDIT' && action !== 'LEAVE' && action !== 'REINSTATE') throw new TypeError('Invalid staff action');
  const full = action === 'CREATE' || action === 'EDIT';
  const row = exact(value, ['action', 'requestKey', ...(action === 'CREATE' ? [] : ['id', 'expectedVersion']), ...(full ? ['values', 'account'] : [])]);
  if (!key(row.requestKey) || action !== 'CREATE' && (!uuid(row.id) || !version(row.expectedVersion))) throw new TypeError('Invalid staff identity');
  if (action === 'LEAVE' || action === 'REINSTATE') return { action, requestKey: row.requestKey, id: row.id as string, expectedVersion: row.expectedVersion as number };
  const rawValues = row.values;
  if (!rawValues || typeof rawValues !== 'object' || Array.isArray(rawValues)) throw new TypeError('Invalid staff values');
  const hasRole = Object.hasOwn(rawValues, 'role');
  const hasRoles = Object.hasOwn(rawValues, 'roles');
  if (!hasRole && !hasRoles) throw new TypeError('Invalid staff values');
  const v = exact(rawValues, ['name', ...(hasRole ? ['role'] : []), ...(hasRoles ? ['roles'] : []), 'hallId', 'contact']);
  const normalizedRoles = hasRoles ? tryNormalizeStaffRoles(v.roles) : tryNormalizeStaffRoles([v.role]);
  if (typeof v.name !== 'string' || !v.name.trim() || v.name.length > 2048 || v.name.includes('\0')
    || !normalizedRoles || (hasRole && typeof v.role === 'string' && !normalizedRoles.includes(v.role as StaffRole))
    || v.hallId !== null && !uuid(v.hallId) || requiresHallForRoles(normalizedRoles) && v.hallId === null
    || v.contact !== null && (typeof v.contact !== 'string' || v.contact.length > 2048 || v.contact.includes('\0'))) throw new TypeError('Invalid staff values');
  const values = { name: v.name, role: primaryStaffRole(normalizedRoles), ...(hasRoles ? { roles: normalizedRoles } : {}), hallId: v.hallId, contact: v.contact } as Extract<StaffCommand, { action: 'CREATE' }>['values'];
  let account: Extract<StaffCommand, { action: 'CREATE' }>['account'] = null;
  if (row.account !== null) {
    const a = exact(row.account, ['id', 'expectedVersion', 'loginName', 'loginEnabled', 'password']);
    if (a.id !== null && !uuid(a.id) || a.expectedVersion !== null && !version(a.expectedVersion)
      || (a.id === null) !== (a.expectedVersion === null) || action === 'CREATE' && a.id !== null
      || typeof a.loginName !== 'string' || !a.loginName.trim() || a.loginName.includes('\0') || bytes(a.loginName) > 256
      || typeof a.loginEnabled !== 'boolean' || a.password !== null && (typeof a.password !== 'string' || !a.password || /[\0\r\n]/.test(a.password) || bytes(a.password) > 1024)
      || a.id === null && a.password === null) throw new TypeError('Invalid linked account');
    account = { id: a.id, expectedVersion: a.expectedVersion, loginName: a.loginName, loginEnabled: a.loginEnabled, password: a.password };
  }
  return action === 'CREATE' ? { action, requestKey: row.requestKey, values, account }
    : { action, requestKey: row.requestKey, id: row.id as string, expectedVersion: row.expectedVersion as number, values, account };
}
export function staffReceiptIdentity(command: StaffCommand): StaffReceiptIdentity {
  return Object.freeze(command.action === 'CREATE' ? { action: command.action, requestKey: command.requestKey }
    : { action: command.action, requestKey: command.requestKey, id: command.id, expectedVersion: command.expectedVersion });
}
export function validateStaffReceiptIdentity(value: unknown): StaffReceiptIdentity {
  const action = (value as { action?: unknown } | null)?.action;
  if (action !== 'CREATE' && action !== 'EDIT' && action !== 'LEAVE' && action !== 'REINSTATE') throw new TypeError('Invalid receipt action');
  const row = exact(value, action === 'CREATE' ? ['action', 'requestKey'] : ['action', 'requestKey', 'id', 'expectedVersion']);
  if (!key(row.requestKey) || action !== 'CREATE' && (!uuid(row.id) || !version(row.expectedVersion))) throw new TypeError('Invalid receipt identity');
  return action === 'CREATE' ? { action, requestKey: row.requestKey } : { action, requestKey: row.requestKey, id: row.id as string, expectedVersion: row.expectedVersion as number };
}
export function validateStaffResult(value: unknown, original: StaffReceiptIdentity): StaffCommandResult {
  return validateMaintenanceMutationResult(value, 'STAFF', original, { allowNullPrototype: true, message: 'Invalid staff result' });
}
export function validateStaffReceipt(value: unknown, original: StaffReceiptIdentity): StaffCommandReceipt {
  return validateMaintenanceCommandReceipt(value, original, raw => validateStaffResult(raw, original), { allowNullPrototype: true, message: 'Invalid staff receipt' });
}
export function safeStaffEditorRecord(record: StaffSettingsRecord): StaffSettingsRecord {
  const roles = tryNormalizeStaffRoles(record.roles) ?? tryNormalizeStaffRoles([record.role]) ?? (record.role ? [record.role] : []);
  return { id: record.id, name: record.name, role: record.role, roles: [...roles], hall: record.hall ? { id: record.hall.id, name: record.hall.name } : null,
    contact: record.contact, employmentStatus: record.employmentStatus, version: record.version,
    account: record.account ? { id: record.account.id, staffId: record.account.staffId, loginName: record.account.loginName, loginEnabled: record.account.loginEnabled, version: record.account.version, ...(Object.hasOwn(record.account, 'loginPassword') ? { loginPassword: record.account.loginPassword ?? null } : {}) } : null };
}
export function validateStaffReadback(record: StaffSettingsRecord | null, result: StaffCommandResult): StaffSettingsRecord {
  if (!record || record.id !== result.targetId || !version(record.version) || record.version < result.version
    || record.account && (!uuid(record.account.id) || record.account.staffId !== record.id || !version(record.account.version))) throw new TypeError('Invalid staff readback');
  return safeStaffEditorRecord(record);
}
