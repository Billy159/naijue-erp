import { subjectRoles, type RoleSubject } from '../../../../../packages/domain/src/roles.ts';

interface V2LeaveGuardResult {
  readonly canLeave: boolean;
  readonly blockedTitle?: string;
  readonly blockedReason?: string;
  readonly forceDiscard?: () => void;
}

export type V2LeaveGuard = () => V2LeaveGuardResult;

export interface V2UnsavedPrompts {
  readonly documentLabel: string;
  readonly leaveTitle: string;
  readonly leaveBody: string;
  readonly passwordTitle: string;
  readonly passwordBody: string;
  readonly logoutTitle: string;
  readonly logoutBody: string;
  readonly forbiddenMessage: string;
}

export interface V2RouteDefinition<TRouteState = unknown, TComponent = unknown> {
  readonly key: string;
  readonly label: string;
  readonly defaultHash: string;
  readonly matchPath: (path: string) => boolean;
  readonly parseHash: (rawHash: string) => TRouteState;
  readonly formatHash: (state: TRouteState) => string;
  readonly canAccess: (subject: RoleSubject) => boolean;
  readonly prompts: V2UnsavedPrompts;
  readonly component: TComponent;
}

type V2HashResolution<TEntry extends V2RouteDefinition<any, any>> =
  | {
      readonly kind: 'v2';
      readonly entry: TEntry;
      readonly routeState: ReturnType<TEntry['parseHash']>;
      readonly canonicalHash: string;
    }
  | {
      readonly kind: 'legacy';
      readonly legacyRoute: string;
      readonly legacyUrl: string;
    };

export function createDocumentRoutePrompts(label: string): V2UnsavedPrompts {
  return {
    documentLabel: label,
    leaveTitle: `这张${label}还没保存`,
    leaveBody: '刚才改的内容还没存，直接离开会丢失，要继续吗？',
    passwordTitle: '修改密码前先确认',
    passwordBody: `当前${label}还有未保存的内容，将先关闭当前编辑页并打开修改密码窗口，刚才改的内容会丢失，要继续吗？`,
    logoutTitle: '退出登录前先确认',
    logoutBody: `当前${label}还有未保存的内容，退出后会丢失，要继续退出吗？`,
    forbiddenMessage: `当前账号无权查看${label}。`,
  };
}

export const DEFAULT_HOME_ROUTE_KEY = 'inventory';

const LEGACY_V2_ROUTE_ALIASES: Readonly<Record<string, { readonly path: string; readonly defaultTab?: string }>> = {
  customers: { path: 'settings/parties' }, suppliers: { path: 'settings/parties', defaultTab: 'SUPPLIER' },
  'settings/warehouses': { path: 'settings/stores', defaultTab: 'warehouses' }, 'settings/accounts': { path: 'settings/staff' },
  'settings/fundAccounts': { path: 'settings/payments', defaultTab: 'accounts' }, transfers: { path: 'transfer' },
  purchases: { path: 'purchase' }, dispatch: { path: 'dispatch-reference' }, replenishment: { path: 'replenish' },
  'finance-bookkeeping': { path: 'finance/bookkeeping' }, 'finance-profit': { path: 'finance/profit' },
  finance: { path: 'finance/bookkeeping' }, 'finance/bookkeeping/expenses': { path: 'finance/bookkeeping' },
  'finance-reconciliation': { path: 'finance/reconciliation' }, 'finance-accounts': { path: 'finance/accounts' },
  'settings-stores': { path: 'settings/stores' }, 'settings-parties': { path: 'settings/parties' },
  'settings-staff': { path: 'settings/staff' }, 'settings-payments': { path: 'settings/payments' },
  'settings-finance-categories': { path: 'settings/finance-categories' },
};
const getLegacyV2RouteAlias = (path: string) => Object.prototype.hasOwnProperty.call(LEGACY_V2_ROUTE_ALIASES, path) ? LEGACY_V2_ROUTE_ALIASES[path] : undefined;
const matchSeg = (base: string, seg: string) => base === seg || base.startsWith(`${seg}/`);
const splitHashPath = (raw: string) => { const s = raw.replace(/^#/, ''), q = s.indexOf('?'); return { path: (q >= 0 ? s.slice(0, q) : s).replace(/^\/+/, ''), query: q >= 0 ? s.slice(q) : '' }; };
const formatAliasHash = (alias: { readonly path: string; readonly defaultTab?: string }, query: string) => {
  const params = new URLSearchParams(query.startsWith('?') ? query.slice(1) : query);
  if (alias.defaultTab && !params.has('tab')) params.set('tab', alias.defaultTab);
  const qs = params.toString();
  return `${alias.path}${qs ? `?${qs}` : ''}`;
};

export function canAccessRouteForRole(target: string, role: string): boolean {
  const rawBase = splitHashPath(target).path, base = getLegacyV2RouteAlias(rawBase)?.path ?? rawBase;
  if (base === 'buying-scout') return role === 'ADMIN' || role === 'WAREHOUSE';
  if (base === 'stocktake' || base.startsWith('stocktake/')) return false;
  if (role === 'SALESPERSON') return base === 'inventory' || matchSeg(base, 'transfer') || matchSeg(base, 'replenish') || matchSeg(base, 'sales');
  if (role === 'WAREHOUSE') return base !== 'finance' && !base.startsWith('finance/') && base !== 'settings/finance-categories' && base !== 'settings/staff' && base !== 'settings/accounts';
  if (role === 'FINANCE') {
    if (base === 'finance/payroll' || base.startsWith('finance/payroll/')) return true;
    return matchSeg(base, 'finance') || base === 'inventory' || base === 'dispatch-reference' || base === 'sales' || base === 'sales-performance'
      || base.startsWith('sales/view/') || base === 'settings/parties' || base === 'customers' || base === 'suppliers'
      || base === 'settings/payments' || base === 'settings/fundAccounts' || base === 'settings/finance-categories';
  }
  return true;
}

export const canAccessRoute = (target: string, subject: RoleSubject): boolean => {
  const roles = subjectRoles(subject);
  return roles.length > 0 && roles.some(role => canAccessRouteForRole(target, role));
};

const V2_EXACT_PATHS = new Set(['buying-scout', 'inventory', 'dispatch-reference', 'sales-performance', 'product-categories', 'product-settings', 'barcode-schemes', 'label-printing', 'settings/stores', 'settings/warehouses', 'settings/parties', 'customers', 'suppliers', 'settings/staff', 'settings/accounts', 'settings/payments', 'settings/fundAccounts', 'settings/finance-categories']);
const V2_SEG_PREFIXES = ['transfer', 'purchase', 'sales', 'replenish', 'finance', 'products'] as const;

function isV2ManagedPath(rawPath: string): boolean {
  const raw = splitHashPath(rawPath).path;
  if (!raw) return true;
  const p = getLegacyV2RouteAlias(raw)?.path ?? raw;
  return V2_EXACT_PATHS.has(p) || V2_SEG_PREFIXES.some(seg => matchSeg(p, seg));
}
export const isV2ManagedRoute = (rawRouteOrHash: string): boolean => isV2ManagedPath(rawRouteOrHash);

export function resolveV2TargetUrl(rawRouteOrHash: string): string {
  const { path, query } = splitHashPath(rawRouteOrHash);
  if (!path) return `/v2/#${DEFAULT_HOME_ROUTE_KEY}`;
  const alias = getLegacyV2RouteAlias(path);
  return `/v2/#${alias ? formatAliasHash(alias, query) : `${path}${query}`}`;
}

export function resolveNavKeyForRoute(rawRoute: string): string {
  const rawBase = splitHashPath(rawRoute).path;
  if (!rawBase) return DEFAULT_HOME_ROUTE_KEY;
  const base = getLegacyV2RouteAlias(rawBase)?.path ?? rawBase;
  for (const seg of ['transfer', 'purchase', 'stocktake', 'replenish', 'sales'] as const) if (matchSeg(base, seg)) return seg;
  if (matchSeg(base, 'products') || base === 'product-categories' || base === 'product-settings' || base === 'barcode-schemes') return 'products';
  if (base === 'finance' || matchSeg(base, 'finance/bookkeeping')) return 'finance/bookkeeping';
  if (matchSeg(base, 'finance/reconciliation')) return 'finance/reconciliation';
  if (matchSeg(base, 'finance/accounts')) return 'finance/accounts';
  return base;
}

export function resolveDefaultV2Entry<TEntry extends V2RouteDefinition<any, any>>(
  registry: readonly TEntry[],
  subject?: RoleSubject | null,
): TEntry | undefined {
  const home = registry.find(entry => entry.key === DEFAULT_HOME_ROUTE_KEY);
  if (home && (!subject || home.canAccess(subject))) return home;
  if (subject) {
    const firstAllowed = registry.find(entry => entry.canAccess(subject));
    if (firstAllowed) return firstAllowed;
  }
  return home ?? registry[0];
}

export type DocumentSubRouteState = { mode: 'list' } | { mode: 'create' } | { mode: 'view'; id: string };

export function parseDocumentSubRouteHash(prefix: string, rawHash: string): DocumentSubRouteState {
  const clean = rawHash.replace(/^#/, '');
  const path = (clean.split('?')[0] ?? '').replace(/^\/+/, '');
  if (path === `${prefix}/new`) return { mode: 'create' };
  const viewPrefix = `${prefix}/view/`;
  const editPrefix = `${prefix}/edit/`;
  const rawId = path.startsWith(viewPrefix)
    ? path.slice(viewPrefix.length)
    : path.startsWith(editPrefix)
      ? path.slice(editPrefix.length)
      : '';
  if (rawId) {
    try {
      const id = decodeURIComponent(rawId);
      if (id) return { mode: 'view', id };
    } catch {
      return { mode: 'list' };
    }
  }
  return { mode: 'list' };
}

export function formatDocumentSubRouteHash(prefix: string, state: DocumentSubRouteState): string {
  if (state.mode === 'create') return `#${prefix}/new`;
  if (state.mode === 'view') return `#${prefix}/view/${encodeURIComponent(state.id)}`;
  return `#${prefix}`;
}

export function findV2RouteByKey<TEntry extends V2RouteDefinition<any, any>>(
  registry: readonly TEntry[],
  key: string,
): TEntry | undefined {
  return registry.find(entry => entry.key === key);
}

export function resolveV2Hash<TEntry extends V2RouteDefinition<any, any>>(
  rawHash: string,
  registry: readonly TEntry[],
): V2HashResolution<TEntry> {
  const { path: pathPart, query: queryPart } = splitHashPath(rawHash);
  if (!pathPart) {
    const fallback = resolveDefaultV2Entry(registry);
    if (!fallback) return { kind: 'legacy', legacyRoute: '', legacyUrl: '/' };
    const routeState = fallback.parseHash(fallback.defaultHash);
    return { kind: 'v2', entry: fallback, routeState, canonicalHash: fallback.formatHash(routeState) };
  }
  const alias = getLegacyV2RouteAlias(pathPart);
  const matchPathTarget = alias ? alias.path : pathPart;
  const matchRawHash = alias ? `#${formatAliasHash(alias, queryPart)}` : rawHash;
  for (const entry of registry) {
    if (entry.matchPath(matchPathTarget)) {
      const routeState = entry.parseHash(matchRawHash);
      return { kind: 'v2', entry, routeState, canonicalHash: entry.formatHash(routeState) };
    }
  }

  const legacyRoute = `${pathPart}${queryPart}`;
  return {
    kind: 'legacy',
    legacyRoute,
    legacyUrl: `/#${legacyRoute}`,
  };
}
