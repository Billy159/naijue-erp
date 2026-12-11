import type { AccountCommand, AccountCommandReceipt, AccountCommandResult, AccountReceiptIdentity, AccountSettingsRecord, AccountStaffCandidate } from './contracts.ts';
import type { StaffSettingsRecord } from '../staff-settings/contracts.ts';
import { exactRecord, isLowercaseUuid, isRequestKey, isSafeVersion, validateMaintenanceCommandReceipt, validateMaintenanceMutationResult } from '../transport/response-validation.ts';
const uuid = isLowercaseUuid;
const version = isSafeVersion;
const key = isRequestKey;
const bytes = (value: string) => new TextEncoder().encode(value).byteLength;
export const validLoginName = (value: unknown): value is string => typeof value === 'string' && !!value.trim() && !value.includes('\0') && bytes(value) <= 256;
export const validPassword = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && !/[\0\r\n]/.test(value) && bytes(value) <= 1024;
const exact = (value: unknown, keys: readonly string[]) => exactRecord(value, keys, 'Invalid account shape', true);
export function validateAccountCommand(value: unknown): AccountCommand {
  const action = (value as { action?: unknown } | null)?.action;
  if (action !== 'CREATE' && action !== 'EDIT' && action !== 'DISABLE' && action !== 'RESTORE' && action !== 'RESET_PASSWORD') throw new TypeError('Invalid account action');
  const row = exact(value, ['action', 'requestKey', ...(action === 'CREATE' ? [] : ['id', 'expectedVersion']), ...(action === 'CREATE' || action === 'EDIT' ? ['values'] : action === 'RESET_PASSWORD' ? ['password'] : [])]);
  if (!key(row.requestKey) || action !== 'CREATE' && (!uuid(row.id) || !version(row.expectedVersion))) throw new TypeError('Invalid account identity');
  if (action === 'CREATE' || action === 'EDIT') {
    const values = exact(row.values, action === 'CREATE' ? ['staffId', 'loginName', 'loginEnabled', 'password'] : ['loginName', 'loginEnabled']);
    if (!validLoginName(values.loginName) || typeof values.loginEnabled !== 'boolean') throw new TypeError('Invalid account values');
    const safe = { loginName: values.loginName, loginEnabled: values.loginEnabled };
    if (action === 'CREATE') {
      if (!uuid(values.staffId) || !validPassword(values.password)) throw new TypeError('Invalid account creation');
      return { action, requestKey: row.requestKey, values: { ...safe, staffId: values.staffId, password: values.password } };
    }
    return { action, requestKey: row.requestKey, id: row.id as string, expectedVersion: row.expectedVersion as number, values: safe };
  }
  const base = { requestKey: row.requestKey, id: row.id as string, expectedVersion: row.expectedVersion as number };
  if (action === 'RESET_PASSWORD') { if (!validPassword(row.password)) throw new TypeError('Invalid new password'); return { ...base, action, password: row.password }; }
  return { ...base, action };
}
export function accountReceiptIdentity(command: AccountCommand): AccountReceiptIdentity {
  return Object.freeze(command.action === 'CREATE' ? { action: command.action, requestKey: command.requestKey }
    : { action: command.action, requestKey: command.requestKey, id: command.id, expectedVersion: command.expectedVersion });
}
export function validateAccountReceiptIdentity(value: unknown): AccountReceiptIdentity {
  const action = (value as { action?: unknown } | null)?.action;
  if (action !== 'CREATE' && action !== 'EDIT' && action !== 'DISABLE' && action !== 'RESTORE' && action !== 'RESET_PASSWORD') throw new TypeError('Invalid account receipt action');
  const row = exact(value, action === 'CREATE' ? ['action', 'requestKey'] : ['action', 'requestKey', 'id', 'expectedVersion']);
  if (!key(row.requestKey) || action !== 'CREATE' && (!uuid(row.id) || !version(row.expectedVersion))) throw new TypeError('Invalid account receipt identity');
  return action === 'CREATE' ? { action, requestKey: row.requestKey } : { action, requestKey: row.requestKey, id: row.id as string, expectedVersion: row.expectedVersion as number };
}
export function validateAccountResult(value: unknown, original: AccountReceiptIdentity): AccountCommandResult {
  return validateMaintenanceMutationResult(value, 'ACCOUNT', original, { allowNullPrototype: true, message: 'Invalid account result' });
}
export function validateAccountReceipt(value: unknown, original: AccountReceiptIdentity): AccountCommandReceipt {
  return validateMaintenanceCommandReceipt(value, original, raw => validateAccountResult(raw, original), { allowNullPrototype: true, message: 'Invalid account receipt' });
}
export function accountStaffCandidate(row: StaffSettingsRecord): AccountStaffCandidate {
  return { id: row.id, name: row.name, role: row.role, employmentStatus: row.employmentStatus, hallId: row.hall?.id ?? null, hasAccount: row.account !== null };
}
export function safeAccountRecord(row: AccountSettingsRecord): AccountSettingsRecord {
  return { id: row.id, version: row.version, loginName: row.loginName, loginEnabled: row.loginEnabled, ...(Object.hasOwn(row, 'loginPassword') ? { loginPassword: row.loginPassword ?? null } : {}), createdAt: row.createdAt, updatedAt: row.updatedAt,
    staff: { id: row.staff.id, name: row.staff.name, role: row.staff.role, ...(row.staff.roles ? { roles: [...row.staff.roles] } : {}), employmentStatus: row.staff.employmentStatus, hallId: row.staff.hallId } };
}
export function validateAccountReadback(row: AccountSettingsRecord | null, result: AccountCommandResult, staffId: string): AccountSettingsRecord {
  if (!row || row.id !== result.targetId || !version(row.version) || row.version < result.version || row.staff.id !== staffId) throw new TypeError('Invalid account readback');
  return safeAccountRecord(row);
}
export function mayEnableLogin(staff: { readonly employmentStatus: string; readonly role: string; readonly roles?: readonly string[]; readonly hallId: string | null }): boolean {
  const roles = staff.roles && staff.roles.length > 0 ? staff.roles : [staff.role];
  const valid = roles.length > 0 && roles.every(r => r === 'ADMIN' || r === 'FINANCE' || r === 'WAREHOUSE' || r === 'SALESPERSON');
  return staff.employmentStatus === '在职' && valid && (!roles.includes('SALESPERSON') || staff.hallId !== null);
}
