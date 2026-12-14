import { subjectRoles, type RoleSubject } from '../../../../../packages/domain/src/roles.ts';

export interface V2LeaveGuardResult {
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

export type V2HashResolution<TEntry extends V2RouteDefinition<any, any>> =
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

export function canAccessRouteForRole(target: string, role: string): boolean {
  const base = target.split('?')[0] ?? target;
  if (base === 'stocktake' || base.startsWith('stocktake/')) return false;
  if (role === 'SALESPERSON') {
    return !target.startsWith('finance/')
      && !base.startsWith('settings/')
      && base !== 'sales-performance'
      && base !== 'dispatch-reference'
      && target !== 'customers'
      && target !== 'suppliers'
      && base !== 'purchase'
      && !base.startsWith('purchase/');
  }
  if (role === 'WAREHOUSE') {
    return !target.startsWith('finance/')
      && base !== 'settings/finance-categories'
      && base !== 'settings/staff'
      && base !== 'settings/accounts';
  }
  if (role === 'FINANCE') {
    return base.startsWith('finance/')
      || base === 'inventory'
      || base === 'dispatch-reference'
      || base === 'sales'
      || base === 'sales-performance'
      || base.startsWith('sales/view/')
      || base === 'settings/parties'
      || base === 'customers'
      || base === 'suppliers'
      || base === 'settings/payments'
      || base === 'settings/fundAccounts'
      || base === 'settings/finance-categories';
  }
  return true;
}

export function canAccessRoute(target: string, subject: RoleSubject): boolean {
  const roles = subjectRoles(subject);
  return roles.length > 0 && roles.some(role => canAccessRouteForRole(target, role));
}

export type DocumentSubRouteState = { mode: 'list' } | { mode: 'create' } | { mode: 'view'; id: string };

export function parseDocumentSubRouteHash(prefix: string, rawHash: string): DocumentSubRouteState {
  const clean = rawHash.replace(/^#/, '');
  const path = (clean.split('?')[0] ?? '').replace(/^\/+/, '');
  if (path === `${prefix}/new`) return { mode: 'create' };
  const viewPrefix = `${prefix}/view/`;
  if (path.startsWith(viewPrefix)) {
    try {
      const id = decodeURIComponent(path.slice(viewPrefix.length));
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
  const withoutHash = rawHash.replace(/^#/, '');
  const qIndex = withoutHash.indexOf('?');
  const pathPart = (qIndex >= 0 ? withoutHash.slice(0, qIndex) : withoutHash).replace(/^\/+/, '');
  const queryPart = qIndex >= 0 ? withoutHash.slice(qIndex) : '';

  if (!pathPart) {
    const fallback = registry[0];
    if (!fallback) {
      return { kind: 'legacy', legacyRoute: '', legacyUrl: '/' };
    }
    const routeState = fallback.parseHash(fallback.defaultHash);
    return {
      kind: 'v2',
      entry: fallback,
      routeState,
      canonicalHash: fallback.formatHash(routeState),
    };
  }

  for (const entry of registry) {
    if (entry.matchPath(pathPart)) {
      const routeState = entry.parseHash(rawHash);
      return {
        kind: 'v2',
        entry,
        routeState,
        canonicalHash: entry.formatHash(routeState),
      };
    }
  }

  const legacyRoute = `${pathPart}${queryPart}`;
  return {
    kind: 'legacy',
    legacyRoute,
    legacyUrl: `/#${legacyRoute}`,
  };
}
