import type { AllocationRoute, AnalysisItem, AnalysisProduct, AnalysisRole, GroupFilter, Hall, HallAnalysis, Option, Spec, StockCell } from '../../../../../../packages/application/src/merchandise-analysis-contracts.ts';
import { donorPolicy, routeQuantity } from '../../../../../../packages/application/src/merchandise-analysis-engine.ts';
import { hasAnyStaffRole, type RoleSubject } from '../../../../../../packages/domain/src/roles.ts';
import type { Filters } from '../../../app/runtime/dispatch/api.ts';
import type { UiSelectChoice } from '../../ui/controls.tsx';
import { orderedWarehouses } from '../../ui/warehouse-order.ts';
import { findMainWarehouseId, inferWarehouseCity, inferWarehouseInitials, inferWarehouseProvince } from '../../ui/warehouse-region.ts';

export type DispatchRouteState = { readonly mode: 'list' };
export type DispatchFilters = Filters;
export type DispatchSortCol = DispatchFilters['sortCol'];
export type DispatchHallSortOrder = 'sold' | 'stock' | 'avgPrice';

export const ALL_HALLS_SENTINEL = '__ALL_HALLS__';
export const TREND_MIN_BASE = 5;

export const DEFAULT_DISPATCH_FILTERS: DispatchFilters = {
  hallId: null, seasonIds: [], period: '90d', startDate: '', endDate: '', keyword: '',
  role: 'best', catGroup: 'all', sortCol: '', page: 1, pageSize: 50,
};
export const ROLE_TABS: readonly { readonly key: AnalysisRole; readonly label: string }[] = [
  { key: 'best', label: '畅销款' }, { key: 'profit', label: '利润款' },
  { key: 'shortage', label: '缺货款' }, { key: 'overstock', label: '压货款' },
];
export const PROFIT_SORT_OPTIONS: readonly { readonly key: DispatchSortCol; readonly label: string; readonly storeLabel?: string }[] = [
  { key: '', label: '单件毛利' }, { key: 'margin', label: '毛利额', storeLabel: '本店毛利' }, { key: 'rate', label: '毛利率' },
];
export const HALL_DETAIL_TABS = ['已铺', '缺码', '可调', '未铺'] as const;
export const HALL_SORT_OPTIONS: readonly { readonly key: DispatchHallSortOrder; readonly label: string }[] = [
  { key: 'sold', label: '销量' }, { key: 'stock', label: '现货' }, { key: 'avgPrice', label: '均价' },
];

export const parseDispatchRouteHash = (_rawHash: string): DispatchRouteState => ({ mode: 'list' });
export const formatDispatchRouteHash = (_state: DispatchRouteState): string => '#dispatch-reference';
export const canAccessDispatchAnalysis = (subject: RoleSubject): boolean => hasAnyStaffRole(subject, 'ADMIN', 'WAREHOUSE', 'FINANCE');

export function sanitizeFiltersForProfit(filters: DispatchFilters, canViewProfit: boolean): DispatchFilters {
  if (canViewProfit) return filters;
  const role: AnalysisRole = filters.role === 'profit' ? 'best' : filters.role;
  const sortCol: DispatchSortCol = filters.sortCol === 'margin' || filters.sortCol === 'rate' ? '' : filters.sortCol;
  return role === filters.role && sortCol === filters.sortCol ? filters : { ...filters, role, sortCol };
}
export const applyHallFilter = (filters: DispatchFilters, hallId: string | null): DispatchFilters =>
  ({ ...filters, hallId: hallId === ALL_HALLS_SENTINEL ? null : hallId, keyword: '', sortCol: '', page: 1 });
export const applyRoleFilter = (filters: DispatchFilters, role: AnalysisRole, canViewProfit: boolean): DispatchFilters =>
  ({ ...filters, role: role === 'profit' && !canViewProfit ? 'best' : role, keyword: '', catGroup: 'all', sortCol: '', page: 1 });
export const applyCategoryFilter = (filters: DispatchFilters, catGroup: GroupFilter): DispatchFilters =>
  ({ ...filters, catGroup, page: 1 });
export const applyKeywordSearch = (filters: DispatchFilters, rawKeyword: string): DispatchFilters =>
  ({ ...filters, keyword: rawKeyword.trim(), sortCol: '', page: 1 });
export const exitKeywordSearch = (filters: DispatchFilters): DispatchFilters =>
  ({ ...filters, keyword: '', sortCol: '', page: 1 });

export const shouldShowTrendPct = (sold14d: number | null, prev14d: number | null, pct: number | null): boolean =>
  pct !== null && pct !== 0 && ((sold14d ?? 0) >= TREND_MIN_BASE || (prev14d ?? 0) >= TREND_MIN_BASE);

export function buildHallSelectChoices(
  halls: readonly Hall[],
  currentHallId?: string | null,
  mainWarehouseId?: string | null,
): readonly UiSelectChoice[] {
  const warehouseInputs = halls.map(h => {
    const province = inferWarehouseProvince(h.hallName, h.city);
    const city = h.city || inferWarehouseCity(h.hallName);
    return {
      id: h.hallId,
      name: h.hallName,
      ...(province ? { province } : {}),
      city,
      initials: inferWarehouseInitials(h.hallName, city),
    };
  });
  const resolvedMainId = mainWarehouseId || findMainWarehouseId(warehouseInputs);
  const ordered = orderedWarehouses({
    warehouses: warehouseInputs,
    ...(resolvedMainId ? { mainWarehouseId: resolvedMainId } : {}),
    ...(currentHallId ? { employeeWarehouseId: currentHallId } : {}),
  });
  return [
    { value: ALL_HALLS_SENTINEL, label: '全部营业厅', meta: '全盘', search: '全部营业厅 全盘 all' },
    ...ordered.map(w => ({
      value: w.id, label: w.name, ...(w.city ? { meta: w.city } : {}),
      ...(currentHallId && w.id === currentHallId ? { badge: '我的厅' } : {}),
      search: [w.name, w.province, w.city, w.initials].filter(Boolean).join(' '),
    })),
  ];
}

export const formatMoney = (value: number | null | undefined): string =>
  value == null ? '—' : `¥${value.toLocaleString('zh-CN', { maximumFractionDigits: 2 })}`;
export const formatTableMoney = (value: number | null | undefined): string =>
  value == null ? '—' : value.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const formatPct = (value: number | null | undefined): string => (value == null ? '—' : `${value.toFixed(1)}%`);
export const formatInt = (value: number | bigint | null | undefined): string => (value == null ? '—' : value.toLocaleString('zh-CN'));
export const optionName = (options: readonly Option[], id: string): string => options.find(o => o.id === id)?.name ?? '—';

export function sumCellsStock(cells: readonly StockCell[]): bigint | null {
  if (!cells.length) return null;
  let total = 0n;
  for (const c of cells) {
    if (c.stock === null) return null;
    total += BigInt(c.stock);
  }
  return total;
}
export const formatCellsStock = (cells: readonly StockCell[]): string => sumCellsStock(cells)?.toString() ?? '—';
export const sumCellsSold = (cells: readonly StockCell[]): bigint => cells.reduce((acc, c) => acc + BigInt(c.sold), 0n);

export type SpecMatcher = (spec: Spec) => boolean;
export function filterVisibleRoutes(routes: readonly AllocationRoute[], match: SpecMatcher, filtered: boolean): readonly AllocationRoute[] {
  if (!filtered) return routes;
  return routes.flatMap(r => {
    const lines = r.lines.filter(match);
    if (!lines.length) return [];
    const qty = routeQuantity(lines);
    if (r.type === 'WH' && qty === routeQuantity(r.lines)) return [{ ...r, lines }];
    const action = r.type === 'RETURN' ? '可退' : r.type === 'WH' ? '可补' : '可调';
    return [{ ...r, lines, isFullClear: false, note: `当前筛选${action} ${qty} 件（整款请切回全部）` }];
  });
}

export interface ComputedHallRow {
  readonly hall: HallAnalysis; readonly cells: readonly StockCell[]; readonly stock: bigint | null;
  readonly sold: number; readonly avgPrice: number | null; readonly full: boolean;
  readonly broken: boolean; readonly donor: boolean; readonly clearing: boolean;
  readonly isExcess: (cell: StockCell) => boolean;
}
export function computeProductHallRows(product: AnalysisProduct, match: SpecMatcher, order: DispatchHallSortOrder): readonly ComputedHallRow[] {
  const known = new Set(product.matrix.filter(c => c.transferable && c.stock !== null).map(c => c.skuId));
  const clearingSet = new Set(product.routes.filter(r => r.isFullClear).map(r => r.fromHallId));
  const rows: ComputedHallRow[] = product.halls.map(hall => {
    const cells = hall.cells.filter(match);
    const policy = donorPolicy(hall);
    const full = policy === 'full';
    const available = (c: StockCell) => (known.has(c.skuId) && c.stock !== null ? c.stock : 0);
    const isExcess = (c: StockCell) => policy !== 'protected' && available(c) > 1;
    return {
      hall, cells, stock: sumCellsStock(cells), sold: hall.sold, avgPrice: hall.avgPrice, full,
      broken: hall.isBroken && cells.some(c => c.isMissing),
      donor: full ? cells.some(c => available(c) > 0) : cells.some(isExcess),
      clearing: clearingSet.has(hall.hallId), isExcess,
    };
  });
  rows.sort((a, b) => {
    if (order === 'stock') return a.stock === b.stock ? 0 : a.stock === null ? 1 : b.stock === null ? -1 : a.stock < b.stock ? 1 : -1;
    const left = a[order] ?? -Infinity, right = b[order] ?? -Infinity;
    return left < right ? 1 : left > right ? -1 : 0;
  });
  return rows;
}
export function buildInventoryProductHash(item: Pick<AnalysisItem, 'productId' | 'productCode'>): string {
  const params = new URLSearchParams({ productId: item.productId });
  if (item.productCode && item.productCode !== item.productId) params.set('productLabel', item.productCode);
  return `#inventory?${params.toString()}`;
}
