import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Dropdown, Input, Menu } from '@arco-design/web-react';
import { subjectRoles, type RoleSubject } from '../../../../../packages/domain/src/roles.ts';
import type { ProductionHostConfiguration } from '../../production-host/configuration.ts';
import { isLabelPrintActive } from '../../app/runtime/labels/api.ts';
import { UiAccountSummary, UiAlertBar, UiAppShell, UiButton, UiModal, UiSidebar, type UiNavigationGroup } from '../ui/index.ts';
import { TransferPageV2 } from '../pages/transfer/TransferPageV2.tsx';
import type { V2Session } from './runtime.ts';

const ROLE_LABELS: Readonly<Record<string, string>> = {
  ADMIN: '管理员',
  FINANCE: '财务人员',
  WAREHOUSE: '仓库人员',
  SALESPERSON: '营业员',
};

interface NavGroupSpec {
  readonly key: string;
  readonly title: string;
  readonly icon: ReactNode;
  readonly items: readonly { readonly key: string; readonly label: string }[];
}

const NAV_GROUPS: readonly NavGroupSpec[] = [
  {
    key: 'inventory',
    title: '库存管理',
    icon: (
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z" />
        <path d="m3.3 7 8.7 5 8.7-5" />
        <path d="M12 22V12" />
      </svg>
    ),
    items: [
      { key: 'inventory', label: '库存状况表' },
      { key: 'dispatch-reference', label: '货品分析' },
      { key: 'transfer', label: '调拨单' },
      { key: 'purchase', label: '进货单' },
      { key: 'stocktake', label: '盘点单' },
      { key: 'replenish', label: '补货表' },
    ],
  },
  {
    key: 'sales',
    title: '销售管理',
    icon: (
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4Z" />
        <path d="M3 6h18" />
        <path d="M16 10a4 4 0 0 1-8 0" />
      </svg>
    ),
    items: [
      { key: 'sales', label: '销货单' },
      { key: 'sales-performance', label: '业绩报告' },
    ],
  },
  {
    key: 'finance',
    title: '财务管理',
    icon: (
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect width="20" height="14" x="2" y="5" rx="2" />
        <line x1="2" x2="22" y1="10" y2="10" />
      </svg>
    ),
    items: [
      { key: 'finance/bookkeeping', label: '财务记账' },
      { key: 'finance/profit', label: '经营利润表' },
      { key: 'finance/reconciliation', label: '往来对账表' },
      { key: 'finance/accounts', label: '资金余额与流水' },
    ],
  },
  {
    key: 'products',
    title: '商品管理',
    icon: (
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M12 2H2v10l9.29 9.29c.94.94 2.48.94 3.42 0l6.58-6.58c.94-.94.94-2.48 0-3.42L12 2Z" />
        <path d="M7 7h.01" />
      </svg>
    ),
    items: [
      { key: 'products', label: '商品信息' },
      { key: 'label-printing', label: '标签打印' },
      { key: 'product-categories', label: '商品分类' },
      { key: 'product-settings', label: '商品设置' },
      { key: 'barcode-schemes', label: '条码方案' },
    ],
  },
  {
    key: 'settings',
    title: '基础设置',
    icon: (
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <circle cx="12" cy="12" r="3" />
        <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l-.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" />
      </svg>
    ),
    items: [
      { key: 'settings/stores', label: '营业厅与仓库' },
      { key: 'settings/parties', label: '往来单位' },
      { key: 'settings/staff', label: '员工与账号' },
      { key: 'settings/payments', label: '收款配置' },
      { key: 'settings/finance-categories', label: '费用与收入项目' },
    ],
  },
];

function canAccessRouteForRole(target: string, role: string): boolean {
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

function canAccessRoute(target: string, subject: RoleSubject): boolean {
  const roles = subjectRoles(subject);
  return roles.length > 0 && roles.some(role => canAccessRouteForRole(target, role));
}

function parseTransferHash(): { mode: 'list' } | { mode: 'create' } | { mode: 'view'; id: string } {
  const raw = (location.hash.slice(1) || 'transfer').split('?')[0] ?? 'transfer';
  if (raw === 'transfer/new') return { mode: 'create' };
  if (raw.startsWith('transfer/view/')) {
    try {
      const id = decodeURIComponent(raw.slice('transfer/view/'.length));
      if (id) return { mode: 'view', id };
    } catch {
      return { mode: 'list' };
    }
  }
  return { mode: 'list' };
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

  const canLeaveRef = useRef<() => { readonly canLeave: boolean; readonly blockedTitle?: string; readonly blockedReason?: string; readonly forceDiscard?: () => void }>(() => ({ canLeave: true }));
  const [pendingAction, setPendingAction] = useState<{ title: string; body: string; run: () => void } | null>(null);
  const [navBlocked, setNavBlocked] = useState<{ title: string; body: string } | null>(null);
  const [expandedGroups, setExpandedGroups] = useState<string[]>(['inventory', 'sales']);
  const [hashState, setHashState] = useState(parseTransferHash);
  const lastHashRef = useRef<string>(location.hash || '#transfer');
  const [loginName, setLoginName] = useState(() => {
    try { return localStorage.getItem('erp-remember-name') ?? ''; } catch { return ''; }
  });
  const [password, setPassword] = useState('');
  const [pwdOpen, setPwdOpen] = useState(false);
  const [pwdFields, setPwdFields] = useState({ currentPassword: '', newPassword: '', confirmation: '' });
  const [pwdError, setPwdError] = useState('');

  useEffect(() => {
    void p.session.auth.resolveSession();
  }, [p.session]);

  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (isLabelPrintActive() || !canLeaveRef.current().canLeave) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    const onHash = () => {
      const nextHash = location.hash || '#transfer';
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
        setPendingAction({
          title: '这张调拨单还没保存',
          body: '刚才改的内容还没存，直接离开会丢失，要继续吗？',
          run: () => {
            guard.forceDiscard?.();
            lastHashRef.current = nextHash;
            history.replaceState(null, '', nextHash);
            setHashState(parseTransferHash());
          },
        });
        return;
      }
      lastHashRef.current = nextHash;
      setHashState(parseTransferHash());
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    window.addEventListener('hashchange', onHash);
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
      window.removeEventListener('hashchange', onHash);
    };
  }, []);

  const navGroups = useMemo<UiNavigationGroup[]>(() => {
    if (!principal) return [];
    return NAV_GROUPS
      .map(group => ({
        key: group.key,
        title: group.title,
        icon: group.icon,
        items: group.items.filter(item => canAccessRoute(item.key, principal)),
      }))
      .filter(group => group.items.length > 0);
  }, [principal]);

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
            <span className="nj-v2-login-mark">奈</span>
            <div>
              <strong>奈爵服饰 ERP</strong>
              <span>新版工作台</span>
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
                  try { localStorage.setItem('erp-remember-name', name); } catch { /* ignore */ }
                }
              });
            }}
          >
            <div className="nj-v2-login-field">
              <label htmlFor="v2-login-name">账号</label>
              <Input id="v2-login-name" value={loginName} onChange={setLoginName} placeholder="请输入登录账号" autoComplete="username" />
            </div>
            <div className="nj-v2-login-field">
              <label htmlFor="v2-login-pwd">密码</label>
              <Input.Password id="v2-login-pwd" value={password} onChange={setPassword} placeholder="请输入密码" autoComplete="current-password" />
            </div>
            <UiButton type="primary" htmlType="submit" loading={p.session.auth.busy} style={{ width: '100%' }}>
              登录
            </UiButton>
          </form>
        </div>
      </div>
    );
  }

  const staffName = (principal.staffName ?? principal.loginName).trim();
  const roles = principal.roles && principal.roles.length > 0 ? principal.roles : [principal.role];
  const roleText = roles.map(r => ROLE_LABELS[r] ?? r).join(' / ');
  const canViewTransfer = canAccessRoute('transfer', principal);

  const performNavigate = (route: string) => {
    if (route === 'transfer') {
      lastHashRef.current = '#transfer';
      if (location.hash !== '#transfer') history.pushState(null, '', '#transfer');
      setHashState({ mode: 'list' });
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
        title: opts?.title ?? '这张调拨单还没保存',
        body: opts?.body ?? '刚才改的内容还没存，直接离开会丢失，要继续吗？',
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

  const accountMenu = (
    <Menu
      className="nj-theme nj-action-menu"
      onClickMenuItem={key => {
        if (key === 'password') {
          guardAction(() => {
            performNavigate('transfer');
            setPwdError('');
            setPwdOpen(true);
          }, {
            title: '修改密码前先确认',
            body: '当前调拨单还有未保存的内容，将先关闭当前编辑页并打开修改密码窗口，刚才改的内容会丢失，要继续吗？',
          });
        } else if (key === 'logout') {
          guardAction(() => { void p.session.auth.logout(); }, {
            title: '退出登录前先确认',
            body: '当前调拨单还有未保存的内容，退出后会丢失，要继续退出吗？',
          });
        }
      }}
    >
      <Menu.Item key="password">修改密码</Menu.Item>
      <Menu.Item key="logout" className="nj-action-menu__danger">退出登录</Menu.Item>
    </Menu>
  );

  return (
    <div className="nj-theme nj-v2-root">
      <UiAppShell
        sidebar={
          <UiSidebar
            brandMark="奈"
            brandName="奈爵服饰"
            selectedKey="transfer"
            expandedGroups={expandedGroups}
            onExpandedGroupsChange={setExpandedGroups}
            onNavigate={handleNavigate}
            groups={navGroups}
            account={
              <Dropdown trigger="click" position="tl" droplist={accountMenu}>
                <div>
                  <UiAccountSummary
                    avatar={Array.from(staffName)[0] ?? '员'}
                    name={staffName}
                    role={roleText}
                    onSettings={() => {}}
                  />
                </div>
              </Dropdown>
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
        ) : canViewTransfer ? (
          <TransferPageV2
            key={`${principal.accountId}:${accessGeneration}`}
            session={p.session}
            principal={principal}
            configuration={p.configuration}
            initialRoute={hashState}
            registerLeaveGuard={fn => { canLeaveRef.current = fn; }}
            onRouteChange={next => {
              const targetHash = next.mode === 'create' ? '#transfer/new' : next.mode === 'view' ? `#transfer/view/${encodeURIComponent(next.id)}` : '#transfer';
              if (location.hash !== targetHash) {
                lastHashRef.current = targetHash;
                if (next.mode === 'list') history.pushState(null, '', targetHash);
                else history.pushState(null, '', targetHash);
              }
            }}
          />
        ) : (
          <div className="nj-v2-boot">
            <UiAlertBar tone="warning" label="无权访问" actions={<UiButton onClick={() => window.location.assign('/#inventory')}>返回工作台</UiButton>}>
              当前账号无权查看调拨单。
            </UiAlertBar>
          </div>
        )}
      </UiAppShell>

      <UiModal
        visible={pendingAction !== null}
        title={pendingAction?.title ?? '这张调拨单还没保存'}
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

      <UiModal
        visible={pwdOpen}
        title="修改密码"
        width={420}
        onCancel={() => { if (!p.session.auth.busy) setPwdOpen(false); }}
        footer={
          <>
            <UiButton disabled={p.session.auth.busy} onClick={() => setPwdOpen(false)}>取消</UiButton>
            <UiButton type="primary" loading={p.session.auth.busy} onClick={() => void handlePasswordSubmit()}>确认修改</UiButton>
          </>
        }
      >
        <div className="nj-v2-login-form">
          {pwdError ? <UiAlertBar tone="danger" label="提示">{pwdError}</UiAlertBar> : null}
          <div className="nj-v2-login-field">
            <label htmlFor="v2-pwd-old">原密码</label>
            <Input.Password id="v2-pwd-old" value={pwdFields.currentPassword} onChange={v => setPwdFields(s => ({ ...s, currentPassword: v }))} />
          </div>
          <div className="nj-v2-login-field">
            <label htmlFor="v2-pwd-new">新密码（至少 8 位）</label>
            <Input.Password id="v2-pwd-new" value={pwdFields.newPassword} onChange={v => setPwdFields(s => ({ ...s, newPassword: v }))} />
          </div>
          <div className="nj-v2-login-field">
            <label htmlFor="v2-pwd-confirm">确认新密码</label>
            <Input.Password id="v2-pwd-confirm" value={pwdFields.confirmation} onChange={v => setPwdFields(s => ({ ...s, confirmation: v }))} />
          </div>
        </div>
      </UiModal>
    </div>
  );
}
