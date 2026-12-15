import { hasAnyStaffRole, hasStaffRole } from '../../../../../../packages/domain/src/roles.ts';
import { settingsAuditModulesFor } from '../../../../../../packages/application/src/settings-audit-validation.ts';
import type { AuthenticationPrincipal } from '../../../authentication/contracts.ts';
import type { ProductionHostConfiguration } from '../../../production-host/configuration.ts';
import { blankAuditDraft, type SettingsAuditCapability, type SettingsAuditModule } from '../../../settings/audit/contracts.ts';
import { createSettingsAuditHttpReader } from '../../../settings/audit/http-reader.ts';
import type { StaffRoleOption } from '../../../staff-settings/contracts.ts';
import { HttpQueryError } from '../../../transport/http-query.ts';
import type { V2UnsavedPrompts } from '../../app/route-registry-core.ts';
import type { V2Session } from '../../app/runtime.ts';
import { orderedWarehouses } from '../../ui/warehouse-order.ts';
import { findMainWarehouseId, inferWarehouseCity, inferWarehouseInitials, inferWarehouseProvince } from '../../ui/warehouse-region.ts';
import { formatPlainTableAmount } from '../../ui/size-matrix-math.ts';

export const SETTINGS_ROLES: readonly StaffRoleOption[] = Object.freeze([{ value: 'ADMIN', label: '管理员', requiresHall: false }, { value: 'FINANCE', label: '财务人员', requiresHall: false }, { value: 'WAREHOUSE', label: '仓库人员', requiresHall: false }, { value: 'SALESPERSON', label: '营业员', requiresHall: true }]);
export type SettingsWriteDomain = 'stores' | 'parties' | 'staff' | 'payments' | 'finance-categories';
export const SETTINGS_PAGE_SIZES = [20, 50, 100] as const;
export const toSettingsPageSize = (size: number): 20 | 50 | 100 => (size === 50 || size === 100 ? size : 20);
export const makeRequestKey = (): string => typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
export const isAccessHttpError = (e: unknown): e is HttpQueryError & { readonly kind: 'unauthenticated' | 'forbidden' } => e instanceof HttpQueryError && (e.kind === 'unauthenticated' || e.kind === 'forbidden');
export function canWriteSettings(p: AuthenticationPrincipal, cfg: ProductionHostConfiguration, d: SettingsWriteDomain): boolean {
  const f = cfg.routes.maintenance;
  if (d === 'stores') return f?.storeSettings === true && hasAnyStaffRole(p, 'ADMIN', 'WAREHOUSE');
  if (d === 'parties') return cfg.routes.parties !== false && !(cfg.routes.parties && cfg.routes.parties.readOnly) && hasAnyStaffRole(p, 'ADMIN', 'WAREHOUSE', 'FINANCE');
  if (d === 'staff') return f?.staffSettings === true && hasStaffRole(p, 'ADMIN');
  if (d === 'payments') return f?.paymentSettings === true && hasAnyStaffRole(p, 'ADMIN', 'WAREHOUSE', 'FINANCE');
  return hasAnyStaffRole(p, 'ADMIN', 'FINANCE');
}
export function allowedSettingsAuditModules(p: AuthenticationPrincipal): readonly SettingsAuditModule[] {
  const role = hasStaffRole(p, 'ADMIN') ? 'ADMIN' : hasStaffRole(p, 'WAREHOUSE') ? 'WAREHOUSE' : hasStaffRole(p, 'FINANCE') ? 'FINANCE' : undefined;
  return role ? settingsAuditModulesFor(role, { ...blankAuditDraft, page: 1, pageSize: 20 }) : [];
}
export function createSettingsAuditCapability(session: V2Session, p: AuthenticationPrincipal, hasUnresolvedWrite: () => boolean): SettingsAuditCapability | undefined {
  const allowedModules = allowedSettingsAuditModules(p);
  return allowedModules.length ? { reader: createSettingsAuditHttpReader(session.http), allowedModules, hasUnresolvedWrite } : undefined;
}
export function createSettingsRoutePrompts(label: string): V2UnsavedPrompts {
  return { documentLabel: label, leaveTitle: `${label}还有未保存修改`, leaveBody: '刚才改的内容还没保存，直接离开会丢失，要继续吗？', passwordTitle: '修改密码前先确认', passwordBody: `当前${label}还有未保存的修改，将先放弃修改并打开修改密码窗口，要继续吗？`, logoutTitle: '退出登录前先确认', logoutBody: `当前${label}还有未保存的修改，退出后会丢失，要继续退出吗？`, forbiddenMessage: `当前账号无权查看${label}。` };
}
export function inferLocationRegion(name: string, hallName?: string | null) {
  const province = inferWarehouseProvince(name, hallName), city = province ? inferWarehouseCity(name, hallName) : '';
  return { province, city, label: province ? (province === city || !city ? province : `${province} · ${city}`) : '未识别地区' };
}
export function inferLocationInitials(name: string, hallName?: string | null): string {
  const info = inferLocationRegion(name, hallName);
  return inferWarehouseInitials(name, info.city, hallName);
}
export function resolveBinaryMultiFilter<TOn extends string, TOff extends string, TAll extends string>(
  values: readonly string[], onValue: TOn, offValue: TOff, allValue: TAll,
): { readonly next: TOn | TOff | TAll; readonly selectAll: boolean } {
  const hasOn = values.includes(onValue), hasOff = values.includes(offValue);
  if (hasOn && !hasOff) return { next: onValue, selectAll: false };
  if (!hasOn && hasOff) return { next: offValue, selectAll: false };
  return { next: allValue, selectAll: hasOn && hasOff };
}
export function shouldIgnoreRowClick(): boolean {
  return Boolean(typeof window !== 'undefined' && window.getSelection?.()?.toString().trim());
}
export function sortByRegionOrder<T extends { readonly id?: string; readonly name: string | null }>(
  items: readonly T[],
  options?: ((i: T) => string | null | undefined) | {
    readonly hallNameOf?: (i: T) => string | null | undefined;
    readonly employeeLocationId?: string | null | undefined;
  },
): T[] {
  const hallNameOf = typeof options === 'function' ? options : options?.hallNameOf;
  const employeeLocationId = typeof options === 'function' ? undefined : (options?.employeeLocationId ?? undefined);
  const entries = items.map((item, idx) => {
    const name = item.name?.trim() ?? '';
    const hall = hallNameOf?.(item)?.trim() ?? '';
    const info = inferLocationRegion(name, hall);
    return {
      id: item.id ?? `__idx_${idx}`,
      name,
      province: info.province,
      city: info.city,
    };
  });
  const byEntry = new Map<object, T>(entries.map((entry, idx) => [entry, items[idx]!]));
  const mainId = findMainWarehouseId(entries)
    || entries.find(e => e.name.includes('多立方'))?.id
    || '';
  return orderedWarehouses({
    warehouses: entries,
    ...(mainId ? { mainWarehouseId: mainId } : {}),
    ...(employeeLocationId ? { employeeWarehouseId: employeeLocationId } : {}),
  }).map(e => byEntry.get(e)!);
}
export function buildRolePermissionPreview(roles: readonly string[]) {
  const s = new Set(roles), a = s.has('ADMIN'), f = s.has('FINANCE'), w = s.has('WAREHOUSE'), sp = s.has('SALESPERSON');
  return [
    { module: '库存与调拨 / 补货', allowed: a || w || sp || f, note: a || w ? '可读写与审核' : sp ? '按所属营业厅操作' : f ? '库存只读查看' : '无权限' },
    { module: '进货单与商品档案', allowed: a || w, note: a || w ? '可管理与维护' : '不可访问' },
    { module: '销货单与业绩报告', allowed: a || w || f || sp, note: a || w ? '全部可看可办' : f ? '可看销货与业绩' : sp ? '仅销货开单' : '无权限' },
    { module: '财务记账与经营利润表', allowed: a || f, note: a || f ? '可记账与查报表' : '不可访问' },
    { module: '营业厅与仓库设置', allowed: a || w, note: a || w ? '可维护与查日志' : '不可访问' },
    { module: '往来单位与收款配置', allowed: a || w || f, note: a || w || f ? '可维护与查日志' : '不可访问' },
    { module: '员工与账号管理', allowed: a, note: a ? '仅管理员可维护' : '不可访问' },
  ];
}
export const formatCreditLimit = (value: string | null | undefined): string => formatPlainTableAmount(value, { empty: '不限' });
export function formatAuditTimestamp(value: string | null | undefined): string { if (!value) return '未知'; const d = new Date(value); return Number.isNaN(d.getTime()) ? '未知' : d.toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }); }
const SETTINGS_ERR_MSG: Readonly<Record<string, string>> = { unauthenticated: '登录已失效，请重新登录。', forbidden: '当前账号无权查看这项基础资料。', 'not-found': '找不到这条资料，可能已被移除。', timeout: '请求超时了，请稍后重试。', network: '网络连接中断，请检查网络后重试。', unavailable: '服务器正忙，请稍后重试。', server: '服务器临时繁忙，请稍后重试。' };
export function readSettingsErrorMessage(err: unknown): string {
  const o = err && typeof err === 'object' ? (err as { kind?: unknown; status?: unknown }) : null;
  if (typeof o?.kind === 'string') return SETTINGS_ERR_MSG[o.kind] ?? (o.kind === 'http' && typeof o.status === 'number' && o.status >= 500 ? '服务器临时繁忙，请稍后重试。' : '资料读取失败，请重试。');
  return err instanceof Error && err.message ? err.message : '资料读取失败，请重试。';
}
