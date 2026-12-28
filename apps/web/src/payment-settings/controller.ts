import type { ReadScope } from '../loading/read-scope.ts';
import type { SettingsReference } from '../settings/stores/maintenance-contracts.ts';
import { initialPaymentSettingsQuery, isBankDetailPaymentMethod, PaymentClientError, type PaymentCommand, type PaymentCommandClient, type PaymentCommandResult, type PaymentSettingsDraft, type PaymentSettingsKind, type PaymentSettingsRecord, type PaymentSettingsQuery } from './contracts.ts';
import { validatePaymentCommand, validatePaymentResult, validatePaymentReceipt, validatePaymentSettingsDraft } from './response-validation.ts';

import { KindedMaintenanceEditorController, createKindedMaintenanceWorkspace, type MaintenanceOptions } from '../settings/maintenance-editor-core.ts';

type PaymentEditorOptions = MaintenanceOptions<PaymentSettingsKind, PaymentCommandClient, PaymentCommandResult>;

export class PaymentSettingsController extends KindedMaintenanceEditorController<
  PaymentSettingsKind, PaymentSettingsRecord, PaymentSettingsDraft, PaymentCommand, PaymentCommandResult, PaymentClientError
> {
  constructor(scope: ReadScope, kind: PaymentSettingsKind, record: PaymentSettingsRecord | null, options?: PaymentEditorOptions) {
    super(scope, kind, record, options, {
      mismatch: 'Payment form kind does not match its record',
      draft: record => ({
        name: record?.name ?? '',
        enabled: record?.enabled ?? true,
        method: record?.kind === 'accounts' ? record.paymentMethod : null,
        bankName: record?.kind === 'accounts' ? record.bankName ?? '' : '',
        bankAccountName: record?.kind === 'accounts' ? record.bankAccountName ?? '' : '',
        bankCardNumber: record?.kind === 'accounts' ? record.bankCardNumber ?? '' : '',
        note: record?.kind === 'accounts' ? record.note ?? '' : '',
        halls: record?.kind === 'accounts' ? record.halls : [],
      }),
      validate: validatePaymentSettingsDraft,
      command(kind, draft, record, newRequestKey) {
        const bank = isBankDetailPaymentMethod(draft.method?.name);
        const values = kind === 'methods' ? { name: draft.name, enabled: draft.enabled }
          : { name: draft.name, enabled: draft.enabled, paymentMethodId: draft.method?.id,
              hallIds: record?.kind === 'accounts' ? record.halls.map(hall => hall.id) : [],
              bankName: bank ? draft.bankName.trim() || null : null,
              bankAccountName: bank ? draft.bankAccountName.trim() || null : null,
              bankCardNumber: bank ? draft.bankCardNumber.trim() || null : null,
              note: bank ? null : draft.note.trim() || null };
        return validatePaymentCommand(kind, record
          ? { action: 'EDIT', requestKey: newRequestKey(), id: record.id, expectedVersion: record.version, values }
          : { action: 'CREATE', requestKey: newRequestKey(), values });
      },
      result: validatePaymentResult,
      receipt: validatePaymentReceipt,
      invalidCommand: () => new PaymentClientError('invalid-request', 'INVALID_PAYMENT_COMMAND', 'not-sent'),
      failure: (error, outcome) => error instanceof PaymentClientError
        ? error : new PaymentClientError('malformed-response', 'INVALID_RESPONSE', outcome),
    });
  }
}

interface PaymentSettingsViewState {
  tab: PaymentSettingsKind;
  drafts: Record<PaymentSettingsKind, PaymentSettingsQuery>;
  executed: Record<PaymentSettingsKind, PaymentSettingsQuery>;
  method: SettingsReference | null;
  readonly tableScroll: { top: number; left: number };
}
export function createPaymentSettingsViewState(tab: PaymentSettingsKind = 'methods'): PaymentSettingsViewState {
  return { tab, drafts: { methods: { ...initialPaymentSettingsQuery }, accounts: { ...initialPaymentSettingsQuery } },
    executed: { methods: { ...initialPaymentSettingsQuery }, accounts: { ...initialPaymentSettingsQuery } },
    method: null, tableScroll: { top: 0, left: 0 } };
}
interface PaymentWorkspaceOptions extends Omit<PaymentEditorOptions, 'hasOtherUnresolvedWrite'> { readonly scope: ReadScope }
export function createPaymentSettingsWorkspace(options: PaymentWorkspaceOptions): PaymentSettingsWorkspace {
  return createKindedMaintenanceWorkspace(
    options.scope, { methods: null, accounts: null }, createPaymentSettingsViewState,
    (kind, record: PaymentSettingsRecord | null, hasOtherUnresolvedWrite) =>
      new PaymentSettingsController(options.scope, kind, record, { ...options, hasOtherUnresolvedWrite }),
  );
}
export type PaymentSettingsWorkspace = ReturnType<typeof createKindedMaintenanceWorkspace<
  PaymentSettingsKind, PaymentSettingsRecord, PaymentSettingsController, PaymentSettingsViewState
>>;

export function paymentRejectionMessage(code: string): string {
  return ({ VERSION_CONFLICT: '资料已被他人修改，已填内容已保留；请关闭后重新打开查看最新资料，不能强制覆盖。',
    PAYMENT_METHOD_IN_USE: '仍有正常使用的资金账户引用此收款方式，不能停用。',
    PAYMENT_REFERENCE_UNAVAILABLE: '所选收款方式或新增营业厅已不可用，请重新选择。', PAYMENT_RELATION_IN_USE: '该营业厅关联已被业务单据引用，不能移除。',
    NO_PAYMENT_CHANGE: '资料没有变化，无需提交。', INVALID_PAYMENT_STATE: '使用状态已变化，请刷新列表后再试。', VERSION_STORAGE_OVERFLOW: '资料修改次数已达上限，请联系管理员。',
    IDEMPOTENCY_CONFLICT: '提交编号发生冲突，本次修改未保存；请关闭后重新打开再试。' } as Readonly<Record<string, string>>)[code] ?? '请求未通过，填写内容已保留，请检查后再提交。';
}
