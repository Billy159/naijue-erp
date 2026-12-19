import type {
  AllocationRoute, AnalysisItem, AnalysisProduct, AnalysisRole, GroupFilter, Hall, HallAnalysis, Option,
  ProductTag, Spec, StockCell, WarehouseActionCode,
} from '../../../../../../packages/application/src/merchandise-analysis-contracts.ts';
import { donorPolicy, routeQuantity } from '../../../../../../packages/application/src/merchandise-analysis-engine.ts';
import { hasAnyStaffRole, type RoleSubject } from '../../../../../../packages/domain/src/roles.ts';
import type { Filters } from '../../../dispatch/api.ts';
import { formatDispatchRouteHash, parseDispatchRouteHash, type DispatchRouteState } from '../../app/route-specs.ts';
import type { UiSelectChoice } from '../../ui/controls.tsx';
import { orderedWarehouses } from '../../ui/warehouse-order.ts';
import { findMainWarehouseId, inferWarehouseCity, inferWarehouseInitials, inferWarehouseProvince } from '../../ui/warehouse-region.ts';

export { formatDispatchRouteHash, parseDispatchRouteHash, type DispatchRouteState };
export type DispatchFilters = Filters;
export type DispatchSortCol = DispatchFilters['sortCol'];
export type DispatchHallSortOrder = 'action' | 'sold' | 'stock' | 'avgPrice';
export type DispatchDeltaMetric = 'revenue' | 'sold';
export type DispatchDrawerScope = 'all' | 'stocked' | 'unstocked';
export type DrawerActionKey = WarehouseActionCode | 'can_stock';

export const ALL_HALLS_SENTINEL = '__ALL_HALLS__';
export const ALL_CATS_SENTINEL = '__ALL_CATS__';
export const TREND_MIN_BASE = 5;

export const DEFAULT_DISPATCH_FILTERS: DispatchFilters = {
  hallId: null, seasonIds: [], period: '30d', startDate: '', endDate: '', keyword: '',
  role: 'all', tags: [], actions: [], catGroup: 'all', sortCol: 'sold', page: 1, pageSize: 50,
};

export const PRODUCT_TAG_META: readonly { readonly key: ProductTag; readonly label: string; readonly tone: 'accent' | 'info' | 'success' | 'danger' | 'warning' }[] = [
  { key: 'new_arrival', label: '新货', tone: 'accent' },
  { key: 'best', label: '畅销款', tone: 'info' },
  { key: 'profit', label: '利润款', tone: 'success' },
  { key: 'shortage', label: '缺货款', tone: 'danger' },
  { key: 'overstock', label: '压货款', tone: 'warning' },
];

export const ACTION_META: readonly { readonly key: WarehouseActionCode; readonly label: string; readonly short: string; readonly tone: 'info' | 'success' | 'danger' | 'warning' }[] = [
  { key: 'reorder', label: '需要补单', short: '需补单', tone: 'danger' },
  { key: 'missing', label: '缺码待补', short: '缺码', tone: 'danger' },
  { key: 'slow', label: '滞销可调', short: '滞销', tone: 'warning' },
  { key: 'price', label: '低价预警', short: '低价', tone: 'danger' },
];

export const DRAWER_ACTION_META: readonly { readonly key: DrawerActionKey; readonly label: string; readonly tone: 'info' | 'success' | 'danger' | 'warning' }[] = [
  { key: 'missing', label: '缺码待补', tone: 'danger' },
  { key: 'slow', label: '滞销可调', tone: 'warning' },
  { key: 'price', label: '低价预警', tone: 'danger' },
  { key: 'can_stock', label: '可直接铺货', tone: 'success' },
];

export const ROLE_TABS: readonly { readonly key: AnalysisRole; readonly label: string }[] = [
  { key: 'best', label: '畅销款' }, { key: 'profit', label: '利润款' },
  { key: 'shortage', label: '缺货款' }, { key: 'overstock', label: '压货款' },
];

export const canAccessDispatchAnalysis = (subject: RoleSubject): boolean => hasAnyStaffRole(subject, 'ADMIN', 'WAREHOUSE', 'FINANCE');

export function sanitizeFiltersForProfit(filters: DispatchFilters, canViewProfit: boolean): DispatchFilters {
  if (canViewProfit) return filters;
  const role: AnalysisRole | 'all' = filters.role === 'profit' ? 'all' : filters.role;
  const tags = (filters.tags ?? []).filter(t => t !== 'profit');
  const sortCol: DispatchSortCol = filters.sortCol === 'margin' || filters.sortCol === 'rate' || filters.sortCol === 'capital' ? 'sold' : filters.sortCol;
  const tagsChanged = tags.length !== (filters.tags ?? []).length;
  return role === filters.role && sortCol === filters.sortCol && !tagsChanged ? filters : { ...filters, role, tags, sortCol };
}

export const applyHallFilter = (filters: DispatchFilters, hallId: string | null): DispatchFilters =>
  ({ ...filters, hallId: hallId === ALL_HALLS_SENTINEL ? null : hallId, keyword: '', page: 1 });
export const applyTagsFilter = (filters: DispatchFilters, tags: readonly ProductTag[], canViewProfit: boolean): DispatchFilters => {
  const safe = canViewProfit ? [...tags] : tags.filter(t => t !== 'profit');
  return { ...filters, role: 'all', tags: safe, keyword: '', page: 1 };
};
export const applyActionsFilter = (filters: DispatchFilters, actions: readonly WarehouseActionCode[]): DispatchFilters =>
  ({ ...filters, actions: [...actions], keyword: '', page: 1 });
export const applyCategoryFilter = (filters: DispatchFilters, catGroup: GroupFilter): DispatchFilters =>
  ({ ...filters, catGroup, page: 1 });
export const applyKeywordSearch = (filters: DispatchFilters, rawKeyword: string): DispatchFilters =>
  ({ ...filters, keyword: rawKeyword.trim(), page: 1 });
export const exitKeywordSearch = (filters: DispatchFilters): DispatchFilters =>
  ({ ...filters, keyword: '', page: 1 });

export const shouldShowTrendPct = (sold14d: number | null, prev14d: number | null, pct: number | null): boolean =>
  pct !== null && pct !== 0 && ((sold14d ?? 0) >= TREND_MIN_BASE || (prev14d ?? 0) >= TREND_MIN_BASE);

export function buildHallSelectChoices(
  halls: readonly Hall[], currentHallId?: string | null, mainWarehouseId?: string | null,
): readonly UiSelectChoice[] {
  const warehouseInputs = halls.map(h => {
    const province = inferWarehouseProvince(h.hallName, h.city);
    const city = h.city || inferWarehouseCity(h.hallName);
    return { id: h.hallId, name: h.hallName, ...(province ? { province } : {}), city, initials: inferWarehouseInitials(h.hallName, city) };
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
  value == null ? '—' : `¥${Math.round(value).toLocaleString('zh-CN')}`;
export const formatMoneyExact = (value: number | null | undefined): string =>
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
    return [{ ...r, lines, isFullClear: false, note: `当前筛选${action} ${qty} 件` }];
  });
}

function colorActivityScore(product: AnalysisProduct, colorId: string): number {
  const whCells = product.matrix.filter(c => c.colorId === colorId);
  const whStock = whCells.reduce((acc, c) => acc + Math.max(0, c.stock ?? 0), 0);
  const sold = whCells.reduce((acc, c) => acc + c.sold, 0);
  let storeStock = 0;
  for (const h of product.halls) {
    for (const c of h.cells) if (c.colorId === colorId) storeStock += Math.max(0, c.stock ?? 0);
  }
  const hasStock = whStock + storeStock > 0 ? 1 : 0;
  return hasStock * 10_000_000 + sold * 10_000 + whStock + storeStock;
}

export function sortColorsByActivity(product: AnalysisProduct): readonly Option[] {
  if (product.colors.length <= 1) return product.colors;
  return [...product.colors].sort((a, b) => colorActivityScore(product, b.id) - colorActivityScore(product, a.id));
}

export function pickDefaultColorId(product: AnalysisProduct): string {
  const ordered = sortColorsByActivity(product);
  if (ordered.length <= 1) return '';
  const cur = product.hallId ? product.halls.find(h => h.hallId === product.hallId) : undefined;
  const hit = cur ? (ordered.find(c => cur.cells.some(x => x.colorId === c.id && x.isMissing)) ?? ordered.find(c => cur.cells.some(x => x.colorId === c.id && (x.stock ?? 0) > 0))) : undefined;
  return (hit ?? ordered[0]!).id;
}

export interface ComputedHallRow {
  readonly kind: 'stocked'; readonly hall: HallAnalysis; readonly cells: readonly StockCell[]; readonly stock: bigint | null;
  readonly sold: number; readonly avgPrice: number | null; readonly broken: boolean; readonly actions: readonly DrawerActionKey[];
  readonly incomingRoutes: readonly AllocationRoute[]; readonly outgoingRoutes: readonly AllocationRoute[];
}
export interface ComputedUnstockedRow { readonly kind: 'unstocked'; readonly hall: AnalysisProduct['unstockedHalls'][number]; readonly actions: readonly DrawerActionKey[] }
export type UnifiedHallRow = ComputedHallRow | ComputedUnstockedRow;

function rowActionPriority(row: UnifiedHallRow): number {
  if (row.kind === 'unstocked') return row.hall.isCrowded ? 0 : 1;
  if (row.actions.includes('missing')) return 5;
  if (row.actions.includes('slow')) return 3;
  return row.actions.includes('price') ? 2 : 1;
}

export function computeUnifiedHallRows(product: AnalysisProduct, match: SpecMatcher, visibleRoutes: readonly AllocationRoute[], order: DispatchHallSortOrder): readonly UnifiedHallRow[] {
  const stockedRows: ComputedHallRow[] = product.halls.map(hall => {
    const cells = hall.cells.filter(match);
    const cellStock = sumCellsStock(cells);
    const isSpecFiltered = cells.length < hall.cells.length;
    const incomingRoutes = visibleRoutes.filter(r => r.toHallId === hall.hallId);
    const broken = hall.isBroken && cells.some(c => c.isMissing);
    const allowSlow = !isSpecFiltered || cellStock === null || cellStock >= 5n;
    const actions: DrawerActionKey[] = hall.actions.filter(a => (a !== 'missing' || broken) && (a !== 'slow' || allowSlow));
    if (broken && !actions.includes('missing')) actions.unshift('missing');
    const outgoingRoutes = visibleRoutes.filter(r => r.fromHallId === hall.hallId && (r.type !== 'RETURN' || allowSlow));
    return { kind: 'stocked', hall, cells, stock: cellStock, sold: hall.sold, avgPrice: hall.avgPrice, broken, actions, incomingRoutes, outgoingRoutes };
  });
  const unstockedRows: ComputedUnstockedRow[] = product.unstockedHalls.map(hall => ({ kind: 'unstocked', hall, actions: hall.isCrowded ? [] : ['can_stock'] }));
  const all: UnifiedHallRow[] = [...stockedRows, ...unstockedRows];
  all.sort((a, b) => {
    if (product.hallId && (a.hall.hallId === product.hallId) !== (b.hall.hallId === product.hallId)) return a.hall.hallId === product.hallId ? -1 : 1;
    const kindDiff = (a.kind === 'unstocked' ? 1 : 0) - (b.kind === 'unstocked' ? 1 : 0);
    if (kindDiff !== 0) return kindDiff;
    if (a.kind === 'stocked' && b.kind === 'stocked' && (a.stock === 0n && !a.actions.length) !== (b.stock === 0n && !b.actions.length)) return a.stock === 0n && !a.actions.length ? 1 : -1;
    if (order === 'action') return (rowActionPriority(b) - rowActionPriority(a)) || ((b.kind === 'stocked' ? b.sold : -1) - (a.kind === 'stocked' ? a.sold : -1));
    if (order === 'stock') {
      const la = a.kind === 'stocked' ? a.stock : -1n, lb = b.kind === 'stocked' ? b.stock : -1n;
      return la === lb ? 0 : la === null ? 1 : lb === null ? -1 : la < lb ? 1 : -1;
    }
    if (order === 'avgPrice') return (b.kind === 'stocked' ? (b.avgPrice ?? -Infinity) : -Infinity) - (a.kind === 'stocked' ? (a.avgPrice ?? -Infinity) : -Infinity);
    return (b.kind === 'stocked' ? b.sold : -1) - (a.kind === 'stocked' ? a.sold : -1);
  });
  return all;
}

export function buildInventoryProductHash(item: Pick<AnalysisItem, 'productId' | 'productCode'>): string {
  const params = new URLSearchParams({ productId: item.productId });
  if (item.productCode && item.productCode !== item.productId) params.set('productLabel', item.productCode);
  return `#inventory?${params.toString()}`;
}
