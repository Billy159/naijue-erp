import { isBankDetailPaymentMethod } from './contracts.ts';
import { validateSettingsName } from '../settings/stores/maintenance-validation.ts';
import type { SettingsErrors } from '../settings/stores/maintenance-contracts.ts';
import type { PaymentCommand, PaymentCommandReceipt, PaymentCommandResult, PaymentSettingsDraft, PaymentSettingsKind } from './contracts.ts';
import { parsePaymentCommand } from '../../../../packages/application/src/payment-maintenance-validation.ts';
import { validateMaintenanceCommandReceipt, validateMaintenanceMutationResult } from '../transport/response-validation.ts';
export function validatePaymentSettingsDraft(kind: PaymentSettingsKind, draft: Readonly<PaymentSettingsDraft>): SettingsErrors {
  const errors: Record<string, string> = {}, name = validateSettingsName(draft.name);
  if (name) errors.name = name;
  if (kind === 'accounts' && !draft.method?.id) errors.method = '请选择所属收款方式。';
  if (kind === 'accounts' && draft.method) {
    if (isBankDetailPaymentMethod(draft.method.name)) {
      for (const key of ['bankName', 'bankAccountName', 'bankCardNumber'] as const) {
        if (draft[key].trim().length > 200) errors[key] = '不能超过 200 字。';
      }
    } else if (draft.note.trim().length > 500) errors.note = '备注不能超过 500 字。';
  }
  if (new Set(draft.halls.map(hall => hall.id)).size !== draft.halls.length) errors.halls = '营业厅不能重复。';
  return errors;
}

function paymentNativeKind(kind: PaymentSettingsKind): 'PAYMENT_METHOD' | 'PAYMENT_ACCOUNT' {
  if (kind !== 'methods' && kind !== 'accounts') throw new TypeError('Invalid payment kind');
  return kind === 'methods' ? 'PAYMENT_METHOD' : 'PAYMENT_ACCOUNT';
}
export function validatePaymentCommand(kind: PaymentSettingsKind, value: unknown): PaymentCommand {
  return parsePaymentCommand(paymentNativeKind(kind), value);
}
export function validatePaymentResult(value: unknown, kind: PaymentSettingsKind, original: PaymentCommand): PaymentCommandResult {
  return validateMaintenanceMutationResult(value, paymentNativeKind(kind), original, { allowNullPrototype: true, message: 'Invalid result' });
}
export function validatePaymentReceipt(value: unknown, kind: PaymentSettingsKind, original: PaymentCommand): PaymentCommandReceipt {
  return validateMaintenanceCommandReceipt(value, original, raw => validatePaymentResult(raw, kind, original), { allowNullPrototype: true, message: 'Invalid receipt' });
}

export function projectPaymentSettingsRecord(item: import('../../../../packages/application/src/organization-maintenance-ports.ts').OrganizationMaintenanceRecord): import('./contracts.ts').PaymentSettingsRecord {
  if (item.kind === 'PAYMENT_METHOD') return { kind: 'methods', id: item.id, name: item.name, enabled: item.enabled, version: item.version };
  if (item.kind === 'PAYMENT_ACCOUNT') return { kind: 'accounts', id: item.id, name: item.name, enabled: item.enabled, version: item.version,
    bankName: item.bankName ?? null, bankAccountName: item.bankAccountName ?? null,
    bankCardNumber: item.bankCardNumber ?? null, note: item.note ?? null,
    paymentMethod: { id: item.paymentMethod.id, name: item.paymentMethod.name }, halls: item.halls.map(hall => ({ id: hall.id, name: hall.name })) };
  throw new TypeError('Expected native payment record');
}
