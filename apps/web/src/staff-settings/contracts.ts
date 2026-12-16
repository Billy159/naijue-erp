import type { QueryRead } from '../loading/latest-query.ts';
import type { ReadScope } from '../loading/read-scope.ts';
import type { SettingsDirectoryReader, SettingsReference } from '../settings/stores/maintenance-contracts.ts';
export interface StaffSettingsRecord {
  readonly id: string; readonly name: string; readonly role: string; readonly roles?: readonly string[];
  readonly hall: SettingsReference | null; readonly contact: string | null;
  readonly employmentStatus: string; readonly version: number;
  readonly account: { readonly id: string; readonly staffId: string; readonly loginName: string; readonly loginEnabled: boolean; readonly version: number; readonly loginPassword?: string | null } | null;
}
export interface StaffSettingsQuery {
  readonly search: string; readonly role: string; readonly hallId: string | null;
  readonly employmentStatus: '在职' | '离职' | 'all'; readonly loginStatus: '' | 'open' | 'closed';
  readonly page: number; readonly pageSize: 20 | 50 | 100;
}
export interface StaffSettingsPage {
  readonly items: readonly StaffSettingsRecord[]; readonly total: number;
  readonly page: number; readonly pageSize: 20 | 50 | 100;
}
export interface StaffSettingsReader {
  readonly capabilities?: { readonly roleFilter?: true; readonly loginStatusFilter?: true | 'open-only'; readonly loginNameSearch?: true };
  readList(read: QueryRead<StaffSettingsQuery>): Promise<StaffSettingsPage>;
  readDetail(read: QueryRead<{ readonly id: string }>): Promise<StaffSettingsRecord | null>;
}
export interface StaffRoleOption { readonly value: string; readonly label: string; readonly requiresHall: boolean }
export interface StaffSettingsDraft {
  readonly name: string; readonly role: string; readonly roles: readonly string[]; readonly hall: SettingsReference | null;
  readonly contact: string; readonly loginName: string; readonly loginEnabled: boolean;
}
export interface StaffSettingsProps {
  readonly audit?: import('../settings/audit/contracts.ts').SettingsAuditCapability;
  readonly scope: ReadScope; readonly reader?: StaffSettingsReader;
  readonly directory?: SettingsDirectoryReader; readonly roles: readonly StaffRoleOption[];
  readonly canPrepare: boolean;
  readonly workspace?: import('./controller.ts').StaffSettingsWorkspace;
  readonly onAccessFailure: (kind: 'unauthenticated' | 'forbidden') => void;
}
export const initialStaffSettingsQuery: StaffSettingsQuery = Object.freeze({ search: '', role: '', hallId: null, employmentStatus: '在职', loginStatus: '', page: 1, pageSize: 20 });

export interface AccountSettingsRecord {
  readonly id: string; readonly version: number; readonly loginName: string; readonly loginEnabled: boolean; readonly loginPassword?: string | null;
  readonly createdAt: string; readonly updatedAt: string;
  readonly staff: { readonly id: string; readonly name: string; readonly role: string; readonly roles?: readonly string[]; readonly employmentStatus: string; readonly hallId: string | null };
}
export interface AccountSettingsReader {
  readList(read: QueryRead<import('../../../../packages/application/src/organization-maintenance-ports.ts').OrganizationListQuery>): Promise<{ readonly page: number; readonly pageSize: 20 | 50 | 100; readonly total: number; readonly items: readonly AccountSettingsRecord[] }>;
  readDetail(read: QueryRead<{ readonly id: string }>): Promise<AccountSettingsRecord | null>;
}

export type StaffCommand = import('../../../../packages/application/src/staff-maintenance-service.ts').StaffMaintenanceCommand;
export type StaffReceiptIdentity = { readonly requestKey: string; readonly action: 'CREATE' }
  | { readonly requestKey: string; readonly action: 'EDIT' | 'LEAVE' | 'REINSTATE'; readonly id: string; readonly expectedVersion: number };
export interface StaffCommandResult { readonly operationId: string; readonly kind: 'STAFF'; readonly targetId: string; readonly version: number }
export interface StaffCommandReceipt { readonly requestKey: string; readonly action: StaffCommand['action']; readonly status: 'COMMITTED'; readonly completedAt: string; readonly result: StaffCommandResult }
export interface StaffCommandClient {
  execute(command: StaffCommand, signal: AbortSignal): Promise<StaffCommandResult>;
  receipt(original: StaffReceiptIdentity, signal: AbortSignal): Promise<StaffCommandReceipt>;
}
export type StaffErrorKind = 'invalid-request' | 'unauthenticated' | 'forbidden' | 'not-found' | 'conflict' | 'network' | 'timeout' | 'aborted' | 'malformed-response' | 'server';
export class StaffClientError extends Error {
  readonly kind: StaffErrorKind; readonly code: string; readonly outcome: 'not-sent' | 'rejected' | 'uncertain' | 'read'; readonly status: number | null;
  constructor(kind: StaffErrorKind, code: string, outcome: 'not-sent' | 'rejected' | 'uncertain' | 'read', status: number | null = null) {
    super(({ 'invalid-request': '填写内容不符合要求，请检查后重试。', unauthenticated: '登录已失效。', forbidden: '无权访问当前资料。', 'not-found': '未找到这条资料或对应的保存记录。', conflict: '资料已改变或有关联限制。', network: '连接中断。', timeout: '请求超时。', aborted: '请求已中止。', 'malformed-response': '服务器返回无效。', server: '服务器暂未完成请求。' } as const)[kind]);
    this.name = kind === 'aborted' ? 'AbortError' : 'StaffClientError'; this.kind = kind; this.code = code; this.outcome = outcome; this.status = status;
  }
}
