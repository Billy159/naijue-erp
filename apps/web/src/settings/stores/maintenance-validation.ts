import type { SettingsErrors, SettingsReference, StoreMaintenanceDraft } from './maintenance-contracts.ts';
import type { StoreSettingsEntry, StoreSettingsKind } from './contracts.ts';
export function validateSettingsName(name: string): string | null {
  return !name.trim() ? '请输入名称。' : name.length > 2048 ? '名称过长。' : null;
}
export function validateStoreMaintenanceDraft(kind: StoreSettingsKind, draft: StoreMaintenanceDraft, record: StoreSettingsEntry | null): SettingsErrors {
  const errors: Record<string, string> = {}, name = validateSettingsName(draft.name);
  if (name) errors.name = name;
  if (kind === 'warehouses' && !draft.hall?.id) errors.hall = '请选择一个所属营业厅。';
  if (kind === 'stores' && draft.warehouse && !record?.id) errors.warehouse = '请先创建营业厅和本厅仓库，再设置默认出库仓。';
  return errors;
}
export function storeMaintenanceDraft(record: StoreSettingsEntry | null): StoreMaintenanceDraft {
  const reference = (value: SettingsReference | null) => value ? { ...value } : null;
  return { name: record?.name ?? '', enabled: record?.enabled ?? true,
    hall: record?.kind === 'warehouses' ? reference(record.hall) : null,
    customer: record?.kind === 'stores' ? reference(record.defaultCustomer) : null,
    warehouse: record?.kind === 'stores' ? reference(record.defaultWarehouse) : null,
    cashierMode: record?.kind === 'stores' ? (record.cashierMode ?? 'MALL') : 'MALL',
    allowNegativeStock: record?.kind === 'stores' ? (record.allowNegativeStock ?? false) : false };
}

import type { StoreCommand, StoreCommandReceipt, StoreCommandResult } from './maintenance-contracts.ts';
import { parseOrganizationWriteCommand } from '../../../../../packages/application/src/organization-maintenance-validation.ts';
import { validateMaintenanceCommandReceipt, validateMaintenanceMutationResult } from '../../transport/response-validation.ts';
export function storeNativeKind(kind: StoreSettingsKind): 'HALL' | 'WAREHOUSE' {
  if (kind !== 'stores' && kind !== 'warehouses') throw new TypeError('Invalid organization kind');
  return kind === 'stores' ? 'HALL' : 'WAREHOUSE';
}
export function validateStoreCommand(kind: StoreSettingsKind, value: unknown): StoreCommand {
  return parseOrganizationWriteCommand(storeNativeKind(kind), value);
}
export function validateStoreResult(value: unknown, kind: StoreSettingsKind, original: StoreCommand): StoreCommandResult {
  return validateMaintenanceMutationResult(value, storeNativeKind(kind), original, { allowNullPrototype: true, message: 'Invalid result' });
}
export function validateStoreReceipt(value: unknown, kind: StoreSettingsKind, original: StoreCommand): StoreCommandReceipt {
  return validateMaintenanceCommandReceipt(value, original, raw => validateStoreResult(raw, kind, original), { allowNullPrototype: true, message: 'Invalid receipt' });
}
