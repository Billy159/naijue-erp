import { initialStoreSettingsQuery } from './controller.ts';
import type { StoreSettingsListQuery } from './contracts.ts';
import type { ReadScope } from '../../loading/read-scope.ts';
import type { StoreSettingsEntry, StoreSettingsKind } from './contracts.ts';
import { StoreCommandError, type StoreCommand, type StoreCommandClient, type StoreCommandResult, type StoreMaintenanceDraft } from './maintenance-contracts.ts';
import { storeMaintenanceDraft, validateStoreMaintenanceDraft, validateStoreCommand, validateStoreResult, validateStoreReceipt } from './maintenance-validation.ts';
import { KindedMaintenanceEditorController, createKindedMaintenanceWorkspace, type MaintenanceOptions } from '../maintenance-editor-core.ts';

type StoreEditorOptions = MaintenanceOptions<StoreSettingsKind, StoreCommandClient, StoreCommandResult>;

export class StoreMaintenanceController extends KindedMaintenanceEditorController<
  StoreSettingsKind, StoreSettingsEntry, StoreMaintenanceDraft, StoreCommand, StoreCommandResult, StoreCommandError
> {
  constructor(scope: ReadScope, kind: StoreSettingsKind, record: StoreSettingsEntry | null, options?: StoreEditorOptions) {
    super(scope, kind, record, options, {
      mismatch: 'Store form kind does not match its record',
      draft: storeMaintenanceDraft,
      validate: validateStoreMaintenanceDraft,
      command(kind, draft, record, newRequestKey) {
        const values = kind === 'stores'
          ? {
              name: draft.name,
              enabled: draft.enabled,
              defaultCustomerId: draft.customer?.id ?? null,
              defaultSalesWarehouseId: draft.warehouse?.id ?? null,
              cashierMode: draft.cashierMode,
              allowNegativeStock: draft.allowNegativeStock,
            }
          : { name: draft.name, enabled: draft.enabled, hallId: draft.hall?.id };
        return validateStoreCommand(kind, record
          ? { action: 'EDIT', requestKey: newRequestKey(), id: record.id, expectedVersion: record.version, values }
          : { action: 'CREATE', requestKey: newRequestKey(), values });
      },
      result: validateStoreResult,
      receipt: validateStoreReceipt,
      invalidCommand: () => new StoreCommandError('invalid-request', 'INVALID_ORGANIZATION_COMMAND', 'not-sent'),
      failure: (error, outcome) => error instanceof StoreCommandError
        ? error : new StoreCommandError('malformed-response', 'INVALID_RESPONSE', outcome),
    });
  }
}

interface StoreSettingsQueryUi {
  draft: StoreSettingsListQuery; applied: StoreSettingsListQuery;
  hallSelection: { id: string; name: string } | null;
  readonly tableScroll: { top: number; left: number };
}
interface StoreSettingsViewState {
  tab: StoreSettingsKind;
  readonly tabs: Record<StoreSettingsKind, StoreSettingsQueryUi>;
}
export function createStoreSettingsViewState(tab: StoreSettingsKind = 'stores'): StoreSettingsViewState {
  const empty = (): StoreSettingsQueryUi => ({ draft: { ...initialStoreSettingsQuery }, applied: { ...initialStoreSettingsQuery }, hallSelection: null, tableScroll: { top: 0, left: 0 } });
  return { tab, tabs: { stores: empty(), warehouses: empty() } };
}
interface StoreWorkspaceOptions extends Omit<StoreEditorOptions, 'hasOtherUnresolvedWrite'> { readonly scope: ReadScope }
export function createStoreMaintenanceWorkspace(options: StoreWorkspaceOptions): StoreMaintenanceWorkspace {
  const workspace = createKindedMaintenanceWorkspace(
    options.scope, { stores: null, warehouses: null }, createStoreSettingsViewState,
    (kind, record: StoreSettingsEntry | null, hasOtherUnresolvedWrite) =>
      new StoreMaintenanceController(options.scope, kind, record, { ...options, hasOtherUnresolvedWrite }),
  );
  return Object.freeze({ ...workspace, writesEnabled: () => options.scope.active && options.writesEnabled() === true });
}
export type StoreMaintenanceWorkspace = ReturnType<typeof createKindedMaintenanceWorkspace<
  StoreSettingsKind, StoreSettingsEntry, StoreMaintenanceController, StoreSettingsViewState
>> & { readonly writesEnabled: () => boolean };

export function storeRejectionMessage(code: string): string {
  return ({ VERSION_CONFLICT: '资料已被他人修改，已填内容已保留；请关闭后重新打开查看最新资料，不能强制覆盖。',
    ORGANIZATION_REFERENCE_UNAVAILABLE: '所选营业厅、默认客户或默认出库仓已不可用，或出库仓不属于本厅，请检查后重新选择。',
    WAREHOUSE_DEFAULT_IN_USE: '该仓库仍被营业厅设为默认出库仓，不能停用或移到其他营业厅；请先调整对应营业厅的默认设置。',
    LAST_AVAILABLE_ADMIN: '停用该营业厅会导致系统没有可用管理员，请先保留至少一名总部或其他启用营业厅的在职管理员。',
    CANNOT_DISABLE_CURRENT_HALL: '不能停用当前登录账号所属的营业厅，请使用总部或其他营业厅管理员账号操作。',
    NO_ORGANIZATION_CHANGE: '资料没有变化，无需提交。', INVALID_ORGANIZATION_STATE: '使用状态已变化，请刷新列表后再试。', VERSION_STORAGE_OVERFLOW: '资料修改次数已达上限，请联系管理员。',
    IDEMPOTENCY_CONFLICT: '提交编号发生冲突，本次修改未保存；请关闭后重新打开再试。' } as Readonly<Record<string, string>>)[code] ?? '请求未通过，填写内容已保留，请检查后再提交。';
}
