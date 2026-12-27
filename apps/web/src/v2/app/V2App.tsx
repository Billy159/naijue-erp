import { recheckCatalog, setCatalogRoute } from '../../catalog/bootstrap-client.ts';
import type { UiNavigationGroup } from '../ui/shell.tsx';
import type { UnifiedPasswordFields } from './shell-components.tsx';
type Shell = typeof import('./shell-components.tsx');
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { ProductionHostConfiguration } from '../../production-host/configuration.ts';
import { isLabelPrintActive } from '../../labels/api.ts';
import { effectiveOperationalRole } from '../../../../../packages/domain/src/roles.ts';
import { ReminderContext, useReminderFeed } from '../pages/replenish/reminders.ts';
import { V2RouteWorkbenchSkeleton, preloadV2Component } from './lazy-page.tsx';
import {
  BRAND_MARK, BRAND_NAME, BRAND_SUBTITLE, BRAND_TITLE, ensureNavGroupExpanded, filterNavGroupsForSubject, formatRoleSummary,
  readInitialExpandedNavGroups, saveExpandedNavGroups,
} from './navigation-config.tsx';
import { V2_ROUTE_REGISTRY, type V2RegisteredRoute } from './registry.ts';
import { findV2RouteByKey, resolveDefaultV2Entry, resolveNavKeyForRoute, resolveV2Hash, type V2LeaveGuard } from './route-registry-core.ts';
import { watchSession, type V2Session } from './runtime.ts';
const DEFAULT_V2_ROUTE = resolveDefaultV2Entry(V2_ROUTE_REGISTRY) ?? V2_ROUTE_REGISTRY[0]!;
const MAX_KEEP_ALIVE_PAGES = 6;
interface ActiveV2Location {
  readonly entry: V2RegisteredRoute; readonly routeState: unknown; readonly canonicalHash: string;
  readonly fallbackCanonicalHash: string | null;
}
interface KeepAliveSlot {
  readonly entry: V2RegisteredRoute; readonly routeState: unknown; readonly currentHash: string;
  readonly mountRev: number; readonly lastActiveSeq: number;
}
function hasVisibleOverlayPortal(): boolean {
  if (typeof document === 'undefined') return false;
  for (const el of document.querySelectorAll<HTMLElement>('.arco-drawer-wrapper, .arco-modal-wrapper')) {
    if (el.style.display !== 'none' && getComputedStyle(el).display !== 'none') return true;
  }
  return false;
}
function readInitialV2Location(): ActiveV2Location {
  const resolved = resolveV2Hash(location.hash, V2_ROUTE_REGISTRY);
  if (resolved.kind === 'v2') {
    return { entry: resolved.entry, routeState: resolved.routeState, canonicalHash: resolved.canonicalHash, fallbackCanonicalHash: null };
  }
  const routeState = DEFAULT_V2_ROUTE.parseHash(DEFAULT_V2_ROUTE.defaultHash);
  const canonicalHash = DEFAULT_V2_ROUTE.formatHash(routeState);
  return {
    entry: DEFAULT_V2_ROUTE,
    routeState,
    canonicalHash,
    fallbackCanonicalHash: DEFAULT_V2_ROUTE.defaultHash,
  };
}
export function V2App(p: { shell: Shell; stopWatching?: () => void; session: V2Session; configuration: ProductionHostConfiguration }) {
  const { ForcedPasswordScreen } = p.shell;
  useEffect(() => p.stopWatching ?? watchSession(p.session), [p.session, p.stopWatching]);
  const state = useSyncExternalStore(p.session.auth.subscribe, p.session.auth.getSnapshot, p.session.auth.getSnapshot);
  return state.principal?.mustChangePassword === true ? <ForcedPasswordScreen auth={p.session.auth} /> : <UnrestrictedV2App {...p} />;
}
function UnrestrictedV2App(p: { shell: Shell; session: V2Session; configuration: ProductionHostConfiguration }) {
  const { Input, UiButton, UiCheckbox, UiModal, UiAlertBar, UiAppShell, UiSidebar, UnifiedAccountFooter, UnifiedPasswordModal } = p.shell;
  const authState = useSyncExternalStore(p.session.auth.subscribe, p.session.auth.getSnapshot, p.session.auth.getSnapshot);
  const accessSnapshot = useSyncExternalStore(
    p.session.subscribeAccess,
    () => {
      const s = p.session.getAccessState();
      return `${s.forbidden ? '1' : '0'}:${s.generation}:${s.mutationEpoch}`;
    },
    () => '0:0:0',
  );
  const [forbiddenFlag = '0', accessGeneration = '0', mutationEpochRaw = '0'] = accessSnapshot.split(':');
  const accessForbidden = forbiddenFlag === '1';
  const mutationEpoch = Number(mutationEpochRaw) || 0;
  const principal = authState.principal;
  const leaveGuardsRef = useRef<Map<string, V2LeaveGuard>>(new Map());
  const keepAliveSeqRef = useRef(1);
  const lastMutationEpochRef = useRef(mutationEpoch);
  const [pendingAction, setPendingAction] = useState<{ title: string; body: string; run: () => void } | null>(null);
  const [navBlocked, setNavBlocked] = useState<{ title: string; body: string } | null>(null);
  const [activeLoc, setActiveLoc] = useState<ActiveV2Location>(readInitialV2Location);
  const [keepAlive, setKeepAlive] = useState<{ readonly scopeKey: string; readonly items: readonly KeepAliveSlot[] }>(() => ({
    scopeKey: '',
    items: [{ entry: activeLoc.entry, routeState: activeLoc.routeState, currentHash: activeLoc.canonicalHash, mountRev: 0, lastActiveSeq: 1 }],
  }));
  const [expandedGroups, setExpandedGroups] = useState<string[]>(() => readInitialExpandedNavGroups(activeLoc.entry.key));
  const activeEntryRef = useRef<V2RegisteredRoute>(activeLoc.entry);
  activeEntryRef.current = activeLoc.entry;
  const lastHashRef = useRef<string>(location.hash || DEFAULT_V2_ROUTE.defaultHash);
  const [loginName, setLoginName] = useState(() => {
    try { return localStorage.getItem('erp-remember-name') ?? ''; } catch { return ''; }
  });
  const [rememberName, setRememberName] = useState(() => {
    try { return Boolean(localStorage.getItem('erp-remember-name')); } catch { return true; }
  });
  const [password, setPassword] = useState('');
  const [pwdOpen, setPwdOpen] = useState(false);
  const [pwdFields, setPwdFields] = useState<UnifiedPasswordFields>({ currentPassword: '', newPassword: '', confirmation: '' });
  const [pwdError, setPwdError] = useState('');
  const getActiveGuard = useCallback((): ReturnType<V2LeaveGuard> => {
    const fn = leaveGuardsRef.current.get(activeEntryRef.current.key);
    return fn ? fn() : { canLeave: true };
  }, []);
  const activateV2Route = useCallback((nextEntry: V2RegisteredRoute, nextRouteState: unknown, nextCanonicalHash: string, evictOutgoing = false) => {
    const prevKey = activeEntryRef.current.key;
    const overlayOpen = evictOutgoing || hasVisibleOverlayPortal();
    void preloadV2Component(nextEntry.component);
    setKeepAlive(prev => {
      const next = [...prev.items];
      if (prevKey !== nextEntry.key) {
        const prevIdx = next.findIndex(s => s.entry.key === prevKey);
        if (prevIdx >= 0 && (overlayOpen || next[prevIdx]!.currentHash !== next[prevIdx]!.entry.defaultHash)) {
          leaveGuardsRef.current.delete(prevKey);
          next.splice(prevIdx, 1);
        }
      }
      const seq = ++keepAliveSeqRef.current;
      const targetIdx = next.findIndex(s => s.entry.key === nextEntry.key);
      if (targetIdx >= 0) {
        const existing = next[targetIdx]!;
        if (!evictOutgoing && existing.currentHash === nextCanonicalHash) {
          next[targetIdx] = { ...existing, lastActiveSeq: seq };
        } else {
          leaveGuardsRef.current.delete(nextEntry.key);
          next[targetIdx] = { entry: nextEntry, routeState: nextRouteState, currentHash: nextCanonicalHash, mountRev: existing.mountRev + 1, lastActiveSeq: seq };
        }
      } else {
        if (next.length >= MAX_KEEP_ALIVE_PAGES) {
          let lruIdx = -1;
          for (let i = 0; i < next.length; i++) {
            if (next[i]!.entry.key === nextEntry.key) continue;
            if (lruIdx < 0 || next[i]!.lastActiveSeq < next[lruIdx]!.lastActiveSeq) lruIdx = i;
          }
          if (lruIdx >= 0) {
            leaveGuardsRef.current.delete(next[lruIdx]!.entry.key);
            next.splice(lruIdx, 1);
          }
        }
        next.push({ entry: nextEntry, routeState: nextRouteState, currentHash: nextCanonicalHash, mountRev: 0, lastActiveSeq: seq });
      }
      return { ...prev, items: next };
    });
    setActiveLoc({ entry: nextEntry, routeState: nextRouteState, canonicalHash: nextCanonicalHash, fallbackCanonicalHash: null });
  }, []);
  const principalAccountId = principal?.accountId ?? null;
  const activeScopeKey = !principal || accessForbidden ? '' : `${principal.accountId}:${accessGeneration}`;
  useEffect(() => {
    if (keepAlive.scopeKey === activeScopeKey) return;
    leaveGuardsRef.current.clear();
    const seq = ++keepAliveSeqRef.current;
    setKeepAlive({
      scopeKey: activeScopeKey,
      items: !activeScopeKey
        ? []
        : [{ entry: activeLoc.entry, routeState: activeLoc.routeState, currentHash: activeLoc.canonicalHash, mountRev: 0, lastActiveSeq: seq }],
    });
  }, [activeScopeKey, keepAlive.scopeKey, activeLoc]);
  useEffect(() => {
    if (lastMutationEpochRef.current === mutationEpoch) return;
    lastMutationEpochRef.current = mutationEpoch;
    const currentKey = activeEntryRef.current.key;
    setKeepAlive(prev => {
      if (prev.items.length <= 1) return prev;
      const retained = prev.items.filter(item => {
        const keep = item.entry.key === currentKey;
        if (!keep) leaveGuardsRef.current.delete(item.entry.key);
        return keep;
      });
      return retained.length === prev.items.length ? prev : { ...prev, items: retained };
    });
  }, [mutationEpoch]);
  useEffect(() => {
    setExpandedGroups(prev => {
      const next = ensureNavGroupExpanded(prev, activeLoc.entry.key);
      if (next.length !== prev.length) saveExpandedNavGroups(next);
      return next;
    });
  }, [activeLoc.entry.key]);
  useEffect(() => {
    const targetHash = activeLoc.fallbackCanonicalHash ?? (!location.hash ? activeLoc.entry.defaultHash : null);
    if (targetHash) {
      lastHashRef.current = targetHash;
      history.replaceState(null, '', targetHash);
    }
  }, [activeLoc.entry.defaultHash, activeLoc.fallbackCanonicalHash]);
  useEffect(() => {
    if (p.session.auth.getSnapshot().phase === 'unresolved') {
      void p.session.auth.resolveSession();
    }
  }, [p.session]);
  useEffect(() => {
    if (accessForbidden || !principal || !activeLoc.entry.canAccess(principal)) {
      leaveGuardsRef.current.delete(activeLoc.entry.key);
    }
  }, [accessForbidden, principal, activeLoc.entry]);
  useLayoutEffect(() => {
    const http = p.session.http;
    setCatalogRoute(http, principal && !accessForbidden && activeLoc.entry.canAccess(principal) ? activeLoc.entry.key : '');
    return () => setCatalogRoute(http, '');
  }, [principal, accessForbidden, activeLoc.entry, p.session.http]);
  useEffect(() => {
    if (!principalAccountId || accessForbidden) return;
    const check = () => { if (!document.hidden) recheckCatalog(p.session.http); };
    check();
    const timer = window.setInterval(check, 60_000);
    return () => window.clearInterval(timer);
  }, [principalAccountId, accessForbidden, activeLoc.entry.key, p.session.http]);
  useEffect(() => {
    setPendingAction(null);
    setNavBlocked(null);
  }, [principalAccountId, accessForbidden, accessGeneration, activeLoc.entry.key]);
  useEffect(() => {
    setPwdOpen(false);
    setPwdError('');
    setPwdFields({ currentPassword: '', newPassword: '', confirmation: '' });
  }, [principalAccountId]);
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (isLabelPrintActive() || !getActiveGuard().canLeave) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    const applyResolvedHash = (nextHash: string, evictOutgoing = false) => {
      const resolved = resolveV2Hash(nextHash, V2_ROUTE_REGISTRY);
      if (resolved.kind === 'legacy') {
        const fallbackHash = DEFAULT_V2_ROUTE.defaultHash;
        const fallbackState = DEFAULT_V2_ROUTE.parseHash(fallbackHash);
        lastHashRef.current = fallbackHash;
        history.replaceState(null, '', fallbackHash);
        activateV2Route(DEFAULT_V2_ROUTE, fallbackState, DEFAULT_V2_ROUTE.formatHash(fallbackState), true);
        return;
      }
      lastHashRef.current = nextHash;
      activateV2Route(resolved.entry, resolved.routeState, resolved.canonicalHash, evictOutgoing);
    };
    const onHash = () => {
      const nextHash = location.hash || DEFAULT_V2_ROUTE.defaultHash;
      if (nextHash === lastHashRef.current) return;
      if (isLabelPrintActive()) {
        history.pushState(null, '', lastHashRef.current);
        setNavBlocked({ title: '吊牌还在打印中', body: '请等这批吊牌打完，再切换或离开当前页面。' });
        return;
      }
      const guard = getActiveGuard();
      if (!guard.canLeave) {
        history.pushState(null, '', lastHashRef.current);
        if (guard.blockedReason) {
          setNavBlocked({ title: guard.blockedTitle ?? '请稍等片刻', body: guard.blockedReason });
          return;
        }
        const prompts = activeEntryRef.current.prompts;
        setPendingAction({
          title: prompts.leaveTitle,
          body: prompts.leaveBody,
          run: () => {
            guard.forceDiscard?.();
            history.replaceState(null, '', nextHash);
            applyResolvedHash(nextHash, true);
          },
        });
        return;
      }
      applyResolvedHash(nextHash);
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    window.addEventListener('hashchange', onHash);
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
      window.removeEventListener('hashchange', onHash);
    };
  }, [activateV2Route, getActiveGuard]);
  const role = principal && effectiveOperationalRole(principal);
  const reminders = useReminderFeed(p.session.http, role === 'ADMIN' || role === 'WAREHOUSE' ? activeScopeKey : '');
  const navGroups = useMemo<UiNavigationGroup[]>(() => {
    const groups = filterNavGroupsForSubject(principal);
    if (!reminders?.unprinted) return groups;
    const badge = { count: reminders.unprinted, description: `${reminders.unprinted} 张待打印，共 ${reminders.pending} 张待处理` };
    return groups.map(group => ({ ...group, items: group.items.map(item => item.key === 'replenish' ? { ...item, badge } : item) }));
  }, [principal, reminders]);
  if (authState.phase === 'unresolved' || authState.phase === 'resolving' || authState.phase === 'logging-out') {
    return (
      <div className="nj-theme nj-v2-root">
        <UiAppShell
          sidebar={
            <UiSidebar
              brandMark={BRAND_MARK}
              brandName={BRAND_NAME}
              selectedKey={resolveNavKeyForRoute(activeLoc.entry.key)}
              expandedGroups={expandedGroups}
              onExpandedGroupsChange={setExpandedGroups}
              onNavigate={() => {}}
              groups={[]}
            />
          }
        >
          <V2RouteWorkbenchSkeleton />
        </UiAppShell>
      </div>
    );
  }
  if (!principal) {
    const msg = authState.notice === 'password-changed'
      ? '密码已修改，请使用新密码重新登录。'
      : authState.notice === 'expired'
        ? '登录已失效，请重新登录。'
        : authState.error?.message ?? '';
    return (
      <div className="nj-theme nj-v2-login-wrap">
        <div className="nj-v2-login-card">
          <div className="nj-v2-login-head">
            <span className="nj-v2-login-mark">{BRAND_MARK}</span>
            <div>
              <strong>{BRAND_TITLE}</strong>
              <span>{BRAND_SUBTITLE}</span>
            </div>
          </div>
          {msg ? <UiAlertBar tone="danger" label="登录提示">{msg}</UiAlertBar> : null}
          <form
            className="nj-v2-login-form"
            onSubmit={e => {
              e.preventDefault();
              if (p.session.auth.busy) return;
              const name = loginName.trim();
              void p.session.auth.login({ loginName: name, password }).then(ok => {
                if (ok) {
                  setPassword('');
                  try {
                    if (rememberName && name) localStorage.setItem('erp-remember-name', name);
                    else localStorage.removeItem('erp-remember-name');
                  } catch { /* ignore */ }
                }
              });
            }}
          >
            <div className="nj-v2-login-field">
              <label htmlFor="v2-login-name">账号</label>
              <Input id="v2-login-name" name="username" value={loginName} onChange={setLoginName} placeholder="请输入登录账号" autoComplete="username" autoFocus={!loginName} />
            </div>
            <div className="nj-v2-login-field">
              <label htmlFor="v2-login-pwd">密码</label>
              <Input.Password id="v2-login-pwd" name="password" value={password} onChange={setPassword} placeholder="请输入密码" autoComplete="current-password" autoFocus={Boolean(loginName)} />
            </div>
            <div className="nj-v2-login-remember">
              <UiCheckbox checked={rememberName} onChange={setRememberName}>记住账号</UiCheckbox>
            </div>
            <UiButton type="primary" htmlType="submit" className="nj-v2-login-submit" loading={p.session.auth.busy}>
              {p.session.auth.busy ? '登录中…' : '登录'}
            </UiButton>
            <p className="nj-v2-login-note">忘记密码请联系管理员重置</p>
          </form>
        </div>
      </div>
    );
  }
  const staffName = (principal.staffName ?? principal.loginName).trim();
  const roleText = formatRoleSummary(principal);
  const activeEntry = activeLoc.entry;
  const activePrompts = activeEntry.prompts;
  const canViewActive = activeEntry.canAccess(principal);
  const defaultAllowedEntry = resolveDefaultV2Entry(V2_ROUTE_REGISTRY, principal) ?? DEFAULT_V2_ROUTE;
  const renderedSlots: readonly KeepAliveSlot[] = keepAlive.scopeKey === activeScopeKey && keepAlive.items.some(s => s.entry.key === activeEntry.key)
    ? keepAlive.items
    : [{ entry: activeEntry, routeState: activeLoc.routeState, currentHash: activeLoc.canonicalHash, mountRev: 0, lastActiveSeq: 1 }];
  const performNavigate = (route: string, evictOutgoing = false) => {
    const targetEntry = findV2RouteByKey(V2_ROUTE_REGISTRY, route);
    if (targetEntry) {
      const nextState = targetEntry.parseHash(targetEntry.defaultHash);
      const nextCanonicalHash = targetEntry.formatHash(nextState);
      lastHashRef.current = targetEntry.defaultHash;
      if (location.hash !== targetEntry.defaultHash) history.pushState(null, '', targetEntry.defaultHash);
      activateV2Route(targetEntry, nextState, nextCanonicalHash, evictOutgoing);
      return;
    }
    const fallback = DEFAULT_V2_ROUTE;
    const fallbackState = fallback.parseHash(fallback.defaultHash);
    lastHashRef.current = fallback.defaultHash;
    history.pushState(null, '', fallback.defaultHash);
    activateV2Route(fallback, fallbackState, fallback.formatHash(fallbackState), evictOutgoing);
  };
  const guardAction = (action: (discarded: boolean) => void, opts?: { title?: string; body?: string }) => {
    if (isLabelPrintActive()) {
      setNavBlocked({ title: '吊牌还在打印中', body: '请等这批吊牌打完，再离开页面或退出账号。' });
      return;
    }
    const guard = getActiveGuard();
    if (!guard.canLeave) {
      if (guard.blockedReason) {
        setNavBlocked({ title: guard.blockedTitle ?? '请稍等片刻', body: guard.blockedReason });
        return;
      }
      setPendingAction({
        title: opts?.title ?? activePrompts.leaveTitle,
        body: opts?.body ?? activePrompts.leaveBody,
        run: () => {
          guard.forceDiscard?.();
          action(true);
        },
      });
      return;
    }
    action(false);
  };
  const handleNavigate = (route: string) => {
    guardAction(discarded => performNavigate(route, discarded));
  };
  const handlePrefetch = (route: string) => {
    const target = findV2RouteByKey(V2_ROUTE_REGISTRY, route);
    if (target && target.canAccess(principal)) void preloadV2Component(target.component);
  };
  const handlePasswordSubmit = async () => {
    if (p.session.auth.busy) return;
    if (!pwdFields.currentPassword) { setPwdError('请输入原密码'); return; }
    if (pwdFields.newPassword.length < 8) { setPwdError('新密码至少 8 位'); return; }
    if (pwdFields.newPassword === '12345678') { setPwdError('新密码不能使用默认初始密码 12345678'); return; }
    if (pwdFields.confirmation !== pwdFields.newPassword) { setPwdError('两次输入的新密码不一致'); return; }
    setPwdError('');
    const ok = await p.session.auth.changeOwnPassword({
      currentPassword: pwdFields.currentPassword,
      newPassword: pwdFields.newPassword,
    });
    if (ok) {
      setPwdFields({ currentPassword: '', newPassword: '', confirmation: '' });
      setPwdOpen(false);
    } else {
      const snap = p.session.auth.getSnapshot();
      setPwdError(snap.error?.message ?? '修改密码未完成，请稍后重试');
    }
  };
  const handleExpandedGroupsChange = (keys: string[]) => {
    setExpandedGroups(keys);
    saveExpandedNavGroups(keys);
  };
  const handleOpenPassword = () => {
    guardAction(discarded => {
      performNavigate(activeEntry.key, discarded);
      setPwdError('');
      setPwdOpen(true);
    }, {
      title: activePrompts.passwordTitle,
      body: activePrompts.passwordBody,
    });
  };
  const handleRequestLogout = () => {
    guardAction(() => { void p.session.auth.logout(); }, {
      title: activePrompts.logoutTitle,
      body: activePrompts.logoutBody,
    });
  };
  return (
    <div className="nj-theme nj-v2-root">
      <ReminderContext.Provider value={reminders}>
      <UiAppShell
        sidebar={
          <UiSidebar
            brandMark={BRAND_MARK}
            brandName={BRAND_NAME}
            selectedKey={resolveNavKeyForRoute(activeEntry.key)}
            expandedGroups={expandedGroups}
            onExpandedGroupsChange={handleExpandedGroupsChange}
            onNavigate={handleNavigate}
            onPrefetch={handlePrefetch}
            getItemHref={key => {
              const target = findV2RouteByKey(V2_ROUTE_REGISTRY, key);
              return target ? `/v2/${target.defaultHash}` : `/#${key}`;
            }}
            groups={navGroups}
            account={
              <UnifiedAccountFooter
                name={staffName}
                roleText={roleText}
                onChangePassword={handleOpenPassword}
                onLogout={handleRequestLogout}
              />
            }
          />
        }
      >
        {accessForbidden ? (
          <div className="nj-v2-boot">
            <UiAlertBar
              tone="warning"
              label="权限已变化"
              actions={<UiButton type="primary" onClick={() => void p.session.recoverForbidden()}>重新核对权限</UiButton>}
            >
              当前账号权限可能已被调整，已中止读取。请点击“重新核对权限”刷新会话。
            </UiAlertBar>
          </div>
        ) : canViewActive ? (
          renderedSlots
            .filter(slot => slot.entry.canAccess(principal))
            .map(slot => {
              const PageComponent = slot.entry.component;
              const isActive = slot.entry.key === activeEntry.key;
              return (
                <div
                  key={`${slot.entry.key}:${principal.accountId}:${accessGeneration}:${slot.mountRev}`}
                  style={{ display: isActive ? 'contents' : 'none' }}
                  aria-hidden={!isActive || undefined}
                >
                  <PageComponent
                    active={isActive}
                    session={p.session}
                    principal={principal}
                    configuration={p.configuration}
                    initialRoute={slot.routeState}
                    registerLeaveGuard={fn => { leaveGuardsRef.current.set(slot.entry.key, fn); }}
                    onRouteChange={next => {
                      const targetHash = slot.entry.formatHash(next);
                      setKeepAlive(prev => {
                        const idx = prev.items.findIndex(s => s.entry.key === slot.entry.key);
                        if (idx < 0 || prev.items[idx]!.currentHash === targetHash) return prev;
                        const items = [...prev.items];
                        items[idx] = { ...items[idx]!, currentHash: targetHash };
                        return { ...prev, items };
                      });
                      if (slot.entry.key === activeEntryRef.current.key && location.hash !== targetHash) {
                        lastHashRef.current = targetHash;
                        history.pushState(null, '', targetHash);
                      }
                    }}
                  />
                </div>
              );
            })
        ) : (
          <div className="nj-v2-boot">
            <UiAlertBar tone="warning" label="无权访问" actions={<UiButton onClick={() => performNavigate(defaultAllowedEntry.key, true)}>返回工作台</UiButton>}>
              {activePrompts.forbiddenMessage}
            </UiAlertBar>
          </div>
        )}
      </UiAppShell>
      </ReminderContext.Provider>
      <UiModal
        visible={pendingAction !== null}
        title={pendingAction?.title ?? activePrompts.leaveTitle}
        width={420}
        onCancel={() => setPendingAction(null)}
        footer={
          <>
            <UiButton onClick={() => setPendingAction(null)}>继续编辑</UiButton>
            <UiButton
              type="primary"
              status="danger"
              onClick={() => {
                const target = pendingAction;
                setPendingAction(null);
                target?.run();
              }}
            >
              放弃修改
            </UiButton>
          </>
        }
      >
        <p style={{ margin: 0 }}>{pendingAction?.body}</p>
      </UiModal>
      <UiModal
        visible={navBlocked !== null}
        title={navBlocked?.title ?? '请稍等片刻'}
        width={420}
        onCancel={() => setNavBlocked(null)}
        footer={<UiButton type="primary" onClick={() => setNavBlocked(null)}>知道了</UiButton>}
      >
        <p style={{ margin: 0 }}>{navBlocked?.body}</p>
      </UiModal>
      <UnifiedPasswordModal
        visible={pwdOpen}
        busy={p.session.auth.busy}
        fields={pwdFields}
        error={pwdError}
        idPrefix="v2-pwd"
        onFieldChange={(key, value) => setPwdFields(s => ({ ...s, [key]: value }))}
        onCancel={() => setPwdOpen(false)}
        onSubmit={() => void handlePasswordSubmit()}
      />
    </div>
  );
}
