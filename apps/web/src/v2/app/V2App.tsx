import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Input } from '@arco-design/web-react';
import type { ProductionHostConfiguration } from '../../production-host/configuration.ts';
import { isLabelPrintActive } from '../../app/runtime/labels/api.ts';
import { UiAlertBar, UiAppShell, UiButton, UiCheckbox, UiModal, UiSidebar, type UiNavigationGroup } from '../ui/index.ts';
import {
  BRAND_MARK,
  BRAND_NAME,
  BRAND_SUBTITLE,
  BRAND_TITLE,
  UnifiedAccountFooter,
  UnifiedPasswordModal,
  ensureNavGroupExpanded,
  filterNavGroupsForSubject,
  formatRoleSummary,
  readInitialExpandedNavGroups,
  saveExpandedNavGroups,
  type UnifiedPasswordFields,
} from './navigation-config.tsx';
import { V2_ROUTE_REGISTRY, type V2RegisteredRoute } from './registry.ts';
import {
  findV2RouteByKey,
  resolveDefaultV2Entry,
  resolveV2Hash,
  type V2LeaveGuard,
} from './route-registry-core.ts';
import type { V2Session } from './runtime.ts';

const DEFAULT_V2_ROUTE = resolveDefaultV2Entry(V2_ROUTE_REGISTRY) ?? V2_ROUTE_REGISTRY[0]!;

interface ActiveV2Location {
  readonly entry: V2RegisteredRoute;
  readonly routeState: unknown;
  readonly legacyUrl: string | null;
}

function readInitialV2Location(): ActiveV2Location {
  const resolved = resolveV2Hash(location.hash, V2_ROUTE_REGISTRY);
  if (resolved.kind === 'v2') {
    return { entry: resolved.entry, routeState: resolved.routeState, legacyUrl: null };
  }
  return {
    entry: DEFAULT_V2_ROUTE,
    routeState: DEFAULT_V2_ROUTE.parseHash(DEFAULT_V2_ROUTE.defaultHash),
    legacyUrl: resolved.legacyUrl,
  };
}

export function V2App(p: { session: V2Session; configuration: ProductionHostConfiguration }) {
  const authState = useSyncExternalStore(p.session.auth.subscribe, p.session.auth.getSnapshot, p.session.auth.getSnapshot);
  const accessSnapshot = useSyncExternalStore(
    p.session.subscribeAccess,
    () => {
      const s = p.session.getAccessState();
      return `${s.forbidden ? '1' : '0'}:${s.generation}`;
    },
    () => '0:0',
  );
  const accessForbidden = accessSnapshot.startsWith('1:');
  const accessGeneration = accessSnapshot.slice(2);
  const principal = authState.principal;

  const canLeaveRef = useRef<V2LeaveGuard>(() => ({ canLeave: true }));
  const [pendingAction, setPendingAction] = useState<{ title: string; body: string; run: () => void } | null>(null);
  const [navBlocked, setNavBlocked] = useState<{ title: string; body: string } | null>(null);
  const [activeLoc, setActiveLoc] = useState<ActiveV2Location>(readInitialV2Location);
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

  useEffect(() => {
    setExpandedGroups(prev => {
      const next = ensureNavGroupExpanded(prev, activeLoc.entry.key);
      if (next.length !== prev.length) saveExpandedNavGroups(next);
      return next;
    });
  }, [activeLoc.entry.key]);

  useEffect(() => {
    if (!activeLoc.legacyUrl && !location.hash) {
      lastHashRef.current = activeLoc.entry.defaultHash;
      history.replaceState(null, '', activeLoc.entry.defaultHash);
    }
  }, [activeLoc.entry.defaultHash, activeLoc.legacyUrl]);

  useEffect(() => {
    if (activeLoc.legacyUrl) {
      window.location.replace(activeLoc.legacyUrl);
    }
  }, [activeLoc.legacyUrl]);

  useEffect(() => {
    void p.session.auth.resolveSession();
  }, [p.session]);

  const principalAccountId = principal?.accountId ?? null;

  useEffect(() => {
    if (accessForbidden || !principal || !activeLoc.entry.canAccess(principal)) {
      canLeaveRef.current = () => ({ canLeave: true });
    }
  }, [accessForbidden, principal, activeLoc.entry]);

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
      if (isLabelPrintActive() || !canLeaveRef.current().canLeave) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    const applyResolvedHash = (nextHash: string) => {
      const resolved = resolveV2Hash(nextHash, V2_ROUTE_REGISTRY);
      if (resolved.kind === 'legacy') {
        window.location.assign(resolved.legacyUrl);
        return;
      }
      if (resolved.entry.key !== activeEntryRef.current.key) {
        canLeaveRef.current = () => ({ canLeave: true });
      }
      lastHashRef.current = nextHash;
      setActiveLoc({ entry: resolved.entry, routeState: resolved.routeState, legacyUrl: null });
    };
    const onHash = () => {
      const nextHash = location.hash || DEFAULT_V2_ROUTE.defaultHash;
      if (nextHash === lastHashRef.current) return;
      if (isLabelPrintActive()) {
        history.pushState(null, '', lastHashRef.current);
        setNavBlocked({ title: '吊牌还在打印中', body: '请等这批吊牌打完，再切换或离开当前页面。' });
        return;
      }
      const guard = canLeaveRef.current();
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
            const resolved = resolveV2Hash(nextHash, V2_ROUTE_REGISTRY);
            if (resolved.kind === 'legacy') {
              window.location.assign(resolved.legacyUrl);
              return;
            }
            if (resolved.entry.key !== activeEntryRef.current.key) {
              canLeaveRef.current = () => ({ canLeave: true });
            }
            lastHashRef.current = nextHash;
            history.replaceState(null, '', nextHash);
            setActiveLoc({ entry: resolved.entry, routeState: resolved.routeState, legacyUrl: null });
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
  }, []);

  const navGroups = useMemo<UiNavigationGroup[]>(() => filterNavGroupsForSubject(principal), [principal]);

  if (activeLoc.legacyUrl) {
    return <div className="nj-theme nj-v2-boot">正在跳转页面…</div>;
  }

  if (authState.phase === 'unresolved' || authState.phase === 'resolving' || authState.phase === 'logging-out') {
    return <div className="nj-theme nj-v2-boot">正在核对登录状态…</div>;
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
  const ActivePageComponent = activeEntry.component;

  const performNavigate = (route: string) => {
    const targetEntry = findV2RouteByKey(V2_ROUTE_REGISTRY, route);
    if (targetEntry) {
      if (targetEntry.key !== activeEntryRef.current.key) {
        canLeaveRef.current = () => ({ canLeave: true });
      }
      lastHashRef.current = targetEntry.defaultHash;
      if (location.hash !== targetEntry.defaultHash) history.pushState(null, '', targetEntry.defaultHash);
      setActiveLoc({
        entry: targetEntry,
        routeState: targetEntry.parseHash(targetEntry.defaultHash),
        legacyUrl: null,
      });
      return;
    }
    window.location.assign(`/#${route}`);
  };

  const guardAction = (action: () => void, opts?: { title?: string; body?: string }) => {
    if (isLabelPrintActive()) {
      setNavBlocked({ title: '吊牌还在打印中', body: '请等这批吊牌打完，再离开页面或退出账号。' });
      return;
    }
    const guard = canLeaveRef.current();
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
          action();
        },
      });
      return;
    }
    action();
  };

  const handleNavigate = (route: string) => {
    guardAction(() => performNavigate(route));
  };

  const handlePasswordSubmit = async () => {
    if (p.session.auth.busy) return;
    if (!pwdFields.currentPassword) { setPwdError('请输入原密码'); return; }
    if (pwdFields.newPassword.length < 8) { setPwdError('新密码至少 8 位'); return; }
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
    guardAction(() => {
      performNavigate(activeEntry.key);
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
      <UiAppShell
        sidebar={
          <UiSidebar
            brandMark={BRAND_MARK}
            brandName={BRAND_NAME}
            selectedKey={
              activeEntry.key === 'product-categories'
              || activeEntry.key === 'product-settings'
              || activeEntry.key === 'barcode-schemes'
                ? 'products'
                : activeEntry.key
            }
            expandedGroups={expandedGroups}
            onExpandedGroupsChange={handleExpandedGroupsChange}
            onNavigate={handleNavigate}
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
          <ActivePageComponent
            key={`${activeEntry.key}:${principal.accountId}:${accessGeneration}`}
            session={p.session}
            principal={principal}
            configuration={p.configuration}
            initialRoute={activeLoc.routeState}
            registerLeaveGuard={fn => { canLeaveRef.current = fn; }}
            onRouteChange={next => {
              const targetHash = activeEntry.formatHash(next);
              if (location.hash !== targetHash) {
                lastHashRef.current = targetHash;
                history.pushState(null, '', targetHash);
              }
            }}
          />
        ) : (
          <div className="nj-v2-boot">
            <UiAlertBar tone="warning" label="无权访问" actions={<UiButton onClick={() => performNavigate(defaultAllowedEntry.key)}>返回工作台</UiButton>}>
              {activePrompts.forbiddenMessage}
            </UiAlertBar>
          </div>
        )}
      </UiAppShell>

      <UiModal
        visible={pendingAction !== null}
        title={pendingAction?.title ?? activePrompts.leaveTitle}
        width={420}
        onCancel={() => setPendingAction(null)}
        footer={
          <>
            <UiButton onClick={() => setPendingAction(null)}>留下来</UiButton>
            <UiButton
              type="primary"
              status="danger"
              onClick={() => {
                const target = pendingAction;
                setPendingAction(null);
                target?.run();
              }}
            >
              不保存并离开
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
