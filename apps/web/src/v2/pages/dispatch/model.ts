import type { AllocationRoute, AnalysisItem, AnalysisProduct, AnalysisRole, GroupFilter, Hall, HallAnalysis, Option, Period, Spec, StockCell } from '../../../../../../packages/application/src/merchandise-analysis-contracts.ts';
import { donorPolicy, routeQuantity } from '../../../../../../packages/application/src/merchandise-analysis-engine.ts';
import { hasAnyStaffRole, type RoleSubject } from '../../../../../../packages/domain/src/roles.ts';
import type { Filters } from '../../../app/runtime/dispatch/api.ts';
import type { UiSelectChoice } from '../../ui/controls.tsx';
import { orderedWarehouses } from '../../ui/warehouse-order.ts';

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
export const PERIOD_PRESETS: readonly { readonly key: Exclude<Period, 'custom'>; readonly label: string; readonly hint: string }[] = [
  { key: '7d', label: '近 7 天', hint: '7日' }, { key: '14d', label: '近 14 天', hint: '14日' },
  { key: '30d', label: '近 30 天', hint: '30日' }, { key: '90d', label: '近 90 天', hint: '90日' },
  { key: 'this_month', label: '本月', hint: '当月' }, { key: 'last_month', label: '上月', hint: '上月' },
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

const REGION_RULES: readonly (readonly [RegExp, string, string, string])[] = [
  [/杭州|丁桥|多立方|下沙|临平|西湖|萧山|滨江|余杭|富阳|临安|建德|桐庐|淳安/, '浙江', '杭州', 'hz'],
  [/金华|义乌|兰溪|永康|东阳|浦江|武义|磐安|金义/, '浙江', '金华', 'jh'],
  [/宁波|余姚|宁海|慈溪|奉化|象山/, '浙江', '宁波', 'nb'], [/舟山|普陀|定海|岱山|嵊泗/, '浙江', '舟山', 'zs'],
  [/台州|临海|温岭|玉环|天台|仙居|三门|椒江|黄岩|路桥/, '浙江', '台州', 'tz'], [/温州|世贸|大西洋|乐清|瑞安|永嘉|苍南|平阳|龙港/, '浙江', '温州', 'wz'],
  [/绍兴|嵊州|诸暨|新昌|上虞|柯桥/, '浙江', '绍兴', 'sx'], [/嘉兴|海宁|桐乡|平湖|嘉善|海盐/, '浙江', '嘉兴', 'jx'],
  [/湖州|德清|长兴|安吉/, '浙江', '湖州', 'huz'], [/衢州|江山|龙游|常山|开化/, '浙江', '衢州', 'qz'],
  [/丽水|龙泉|青田|缙云|遂昌/, '浙江', '丽水', 'ls'], [/合肥|巢湖|肥东|肥西|长丰|庐江/, '安徽', '合肥', 'hf'],
  [/六安|舒城|霍邱|金寨|霍山/, '安徽', '六安', 'la'], [/无锡|宜兴|江阴/, '江苏', '无锡', 'wx'],
  [/苏州|昆山|常熟|张家港|太仓/, '江苏', '苏州', 'sz'], [/上海/, '上海', '上海', 'sh'],
];

export function buildHallSelectChoices(halls: readonly Hall[], currentHallId?: string | null): readonly UiSelectChoice[] {
  const ordered = orderedWarehouses({
    warehouses: halls.map(h => {
      const hit = REGION_RULES.find(([re]) => re.test(`${h.hallName} ${h.city}`));
      return { id: h.hallId, name: h.hallName, province: hit?.[1] ?? '', city: h.city || hit?.[2] || '', initials: hit?.[3] ?? '' };
    }),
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

export const resolvePeriodDisplay = (period: Period, startDate: string, endDate: string): string =>
  period === 'custom' ? (startDate && endDate ? `${startDate} 至 ${endDate}` : '自选日期') : (PERIOD_PRESETS.find(p => p.key === period)?.label ?? '近 90 天');
export const formatMoney = (value: number | null | undefined): string =>
  value == null ? '—' : `¥${value.toLocaleString('zh-CN', { maximumFractionDigits: 2 })}`;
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
