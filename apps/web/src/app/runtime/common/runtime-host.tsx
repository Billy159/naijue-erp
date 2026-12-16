import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { createPortal } from 'react-dom';
import '@arco-design/web-react/es/_util/react-19-adapter';
import { ConfigProvider } from '@arco-design/web-react';
import zhCN from '@arco-design/web-react/es/locale/zh-CN';
import { hasAnyStaffRole } from '../../../../../../packages/domain/src/roles.ts';
import { createRoutePresentationOwner } from './route-presentation.ts';
import { prepareRouteResources } from './route-resources.ts';
import { BootLoadingCard, renderRouteLoadingSkeleton } from './loading-states.tsx';
import { LoginView } from './login-view.tsx';
import { createReadyPageMounts, type ReadyPageOptions, type MountedReplicaPage } from './ready-pages.tsx';
import type { ReadScope } from '../../../loading/read-scope.ts';
import type { ReplicaSession } from './session.ts';
import type { InventoryLedgerEntry } from '../../../inventory/ledger-contracts.ts';
import { HttpQueryError } from '../../../transport/http-query.ts';
import { isLabelPrintActive, setDefaultLabelApiBase } from '../../../labels/api.ts';
import { UiButton, UiModal } from '../../../v2/ui/controls.tsx';
import { UiSidebar } from '../../../v2/ui/shell.tsx';
import {
  BRAND_MARK,
  BRAND_NAME,
  UnifiedAccountFooter,
  UnifiedPasswordModal,
  ensureNavGroupExpanded,
  filterNavGroupsForSubject,
  formatRoleSummary,
  readInitialExpandedNavGroups,
  saveExpandedNavGroups,
  type UnifiedPasswordFields,
} from '../../../v2/app/navigation-config.tsx';
import {
  DEFAULT_HOME_ROUTE_KEY,
  canAccessRoute,
  isV2ManagedRoute,
  resolveNavKeyForRoute,
  resolveV2TargetUrl,
} from '../../../v2/app/route-registry-core.ts';

const emptyPasswords = (): UnifiedPasswordFields => ({ currentPassword: '', newPassword: '', confirmation: '' });

const captions: Readonly<Record<string, string>> = {
  transfer: '库存管理 / 调拨单列表', 'transfer/new': '库存管理 / 新增调拨单',
  purchase: '库存管理 / 进货单列表', 'purchase/new': '库存管理 / 新增进货单',
  stocktake: '库存管理 / 盘点单列表', 'stocktake/new': '库存管理 / 新增盘点单',
  replenish: '库存管理 / 补货表列表', 'replenish/new': '库存管理 / 新增补货单',
  sales: '销售管理 / 销货单列表', 'sales/new': '销售管理 / 新增销货单',
  'sales-performance': '销售管理 / 业绩报告',
  products: '商品管理 / 商品信息',
  inventory: '库存管理 / 库存状况表',
  'dispatch-reference': '库存管理 / 货品分析',
  'label-printing': '商品管理 / 标签打印',
  'product-categories': '商品管理 / 商品分类',
  'product-settings': '商品管理 / 商品设置',
  'barcode-schemes': '商品管理 / 条码方案',
  'settings/stores': '基础设置 / 营业厅与仓库', 'settings/warehouses': '基础设置 / 营业厅与仓库',
  'settings/parties': '基础设置 / 往来单位', customers: '基础设置 / 往来单位', suppliers: '基础设置 / 往来单位',
  'settings/staff': '基础设置 / 员工与账号', 'settings/accounts': '基础设置 / 员工与账号',
  'settings/payments': '基础设置 / 收款配置', 'settings/fundAccounts': '基础设置 / 收款配置',
  'settings/finance-categories': '基础设置 / 费用与收入项目',
  'finance/bookkeeping': '财务管理 / 财务记账',
  'finance/bookkeeping/expenses': '财务管理 / 财务记账 · 支出单',
  'finance/bookkeeping/receipts': '财务管理 / 财务记账 · 收款单',
  'finance/bookkeeping/transfers': '财务管理 / 财务记账 · 账户转账',
  'finance/profit': '财务管理 / 经营利润表',
  'finance/reconciliation': '财务管理 / 往来对账表',
  'finance/accounts': '财务管理 / 资金余额与流水',
};

interface PendingLeaveRequest {
  readonly title: string;
  readonly body: string;
  readonly confirm: () => void;
}

interface LegacyRouteChannel {
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => string;
}

function LegacyV2Chrome({
  session,
  sidebarHost,
  routeChannel,
  onNavigate,
  requestGuardedAction,
  mayChangeIdentity,
}: {
  session: ReplicaSession;
  sidebarHost: HTMLElement | null;
  routeChannel: LegacyRouteChannel;
  onNavigate: (route: string) => void;
  requestGuardedAction: (opts: { title: string; body: string; run: () => void }) => void;
  mayChangeIdentity: () => boolean;
}) {
  const state = useSyncExternalStore(session.auth.subscribe, session.auth.getSnapshot, session.auth.getSnapshot);
  const activeRoute = useSyncExternalStore(routeChannel.subscribe, routeChannel.getSnapshot, routeChannel.getSnapshot);
  const selectedKey = resolveNavKeyForRoute(activeRoute);

  const [passwordVisible, setPasswordVisible] = useState(false);
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [fields, setFields] = useState<UnifiedPasswordFields>(emptyPasswords);
  const [pwdError, setPwdError] = useState('');
  const [expandedGroups, setExpandedGroups] = useState<string[]>(() => readInitialExpandedNavGroups(selectedKey));
  const autoVerifiedUncertain = useRef(false);

  const principal = state.principal;
  const passwordBusy = state.phase === 'changing-password';

  useEffect(() => {
    setExpandedGroups(prev => {
      const next = ensureNavGroupExpanded(prev, selectedKey);
      if (next.length !== prev.length) saveExpandedNavGroups(next);
      return next;
    });
  }, [selectedKey]);

  useEffect(() => {
    if (state.notice !== 'uncertain') {
      autoVerifiedUncertain.current = false;
      return;
    }
    if (!autoVerifiedUncertain.current && !session.auth.busy) {
      autoVerifiedUncertain.current = true;
      void session.auth.resolveSession();
    }
  }, [state.notice, session]);

  useEffect(() => {
    setPasswordOpen(false);
    setFields(emptyPasswords());
    setPwdError('');
  }, [principal, session]);

  const navGroups = useMemo(() => filterNavGroupsForSubject(principal), [principal]);
  const accountCurrent = () => session.auth.getSnapshot().principal === principal;

  const handleExpandedGroupsChange = (keys: string[]) => {
    setExpandedGroups(keys);
    saveExpandedNavGroups(keys);
  };

  const openPassword = () => {
    if (!principal || !accountCurrent() || passwordBusy) return;
    requestGuardedAction({
      title: '修改密码前先确认',
      body: '当前页面还有未保存的内容，修改密码前将放弃未保存更改，要继续吗？',
      run: () => {
        if (!accountCurrent()) return;
        setFields(emptyPasswords());
        setPwdError('');
        setPasswordOpen(true);
      },
    });
  };

  const requestLogout = () => {
    if (!accountCurrent()) return;
    requestGuardedAction({
      title: '退出登录前先确认',
      body: '当前页面还有未保存的内容，退出后会丢失，要继续退出吗？',
      run: () => {
        if (accountCurrent()) void session.auth.logout();
      },
    });
  };

  const closePassword = () => {
    if (passwordBusy) return;
    setPasswordOpen(false);
    setFields(emptyPasswords());
    setPwdError('');
  };

  const submitPassword = async () => {
    if (session.auth.busy) return;
    if (!fields.currentPassword) { setPwdError('请输入原密码'); return; }
    if (fields.newPassword.length < 8 || new TextEncoder().encode(fields.newPassword).length > 1024) {
      setPwdError('新密码至少 8 位');
      return;
    }
    if (fields.confirmation !== fields.newPassword) { setPwdError('两次输入的新密码不一致'); return; }
    if (!mayChangeIdentity()) { setPwdError('当前有尚未保存或正在进行的业务操作，请先处理后再修改密码。'); return; }
    setPwdError('');
    const ok = await session.auth.changeOwnPassword({
      currentPassword: fields.currentPassword,
      newPassword: fields.newPassword,
    });
    if (!accountCurrent()) return;
    if (ok) {
      setFields(emptyPasswords());
      setPasswordOpen(false);
    } else {
      const snap = session.auth.getSnapshot();
      if (snap.error?.kind === 'credentials') setFields(old => ({ ...old, currentPassword: '' }));
      setPwdError(
        snap.notice === 'uncertain'
          ? '网络响应较慢，请稍后使用新密码验证登录，无需重复提交。'
          : snap.error?.message ?? '修改密码未完成，请稍后重试',
      );
    }
  };

  if (principal) {
    const staffName = (principal.staffName ?? principal.loginName).trim();
    const roleText = formatRoleSummary(principal);
    const sidebarNode = (
      <UiSidebar
        brandMark={BRAND_MARK}
        brandName={BRAND_NAME}
        selectedKey={selectedKey}
        expandedGroups={expandedGroups}
        onExpandedGroupsChange={handleExpandedGroupsChange}
        onNavigate={onNavigate}
        getItemHref={key => (isV2ManagedRoute(key) ? resolveV2TargetUrl(key) : `/#${key}`)}
        groups={navGroups}
        account={
          <UnifiedAccountFooter
            name={staffName}
            roleText={roleText}
            onChangePassword={openPassword}
            onLogout={requestLogout}
          />
        }
      />
    );
    return (
      <>
        {sidebarHost ? createPortal(sidebarNode, sidebarHost) : null}
        <UnifiedPasswordModal
          visible={passwordOpen}
          busy={passwordBusy}
          fields={fields}
          error={pwdError}
          idPrefix="legacy-pwd"
          onFieldChange={(key, value) => {
            setFields(old => ({ ...old, [key]: value }));
            setPwdError('');
          }}
          onCancel={closePassword}
          onSubmit={() => void submitPassword()}
        />
      </>
    );
  }

  if (state.phase === 'unresolved' || state.phase === 'resolving' || state.phase === 'logging-out') {
    return <BootLoadingCard label="正在核对登录状态…" />;
  }

  let remembered = '';
  try { remembered = localStorage.getItem('erp-remember-name') ?? ''; } catch { /* Display preference only. */ }
  const message = state.notice === 'password-changed'
    ? '密码已修改，请使用新密码重新登录'
    : state.notice === 'uncertain'
      ? '网络响应较慢，正在自动核对登录状态…'
      : state.error?.message ?? (state.notice === 'expired' ? '登录已失效，请重新登录' : '');

  return (
    <>
      <LoginView
        username={remembered}
        remembered={!!remembered}
        message={message}
        passwordVisible={passwordVisible}
        busy={session.auth.busy}
        onTogglePassword={() => setPasswordVisible(value => !value)}
        onSubmit={event => {
          event.preventDefault();
          if (session.auth.busy) return;
          const form = event.currentTarget;
          const data = new FormData(form);
          const loginName = String(data.get('username') ?? '').trim();
          const password = String(data.get('password') ?? '');
          const remember = data.get('remember') === 'on';
          const input = form.elements.namedItem('password');
          void session.auth.login({ loginName, password }).then(ok => {
            if (ok) {
              if (input instanceof HTMLInputElement) input.value = '';
              try {
                if (remember) localStorage.setItem('erp-remember-name', loginName);
                else localStorage.removeItem('erp-remember-name');
              } catch { /* Display preference only. */ }
            } else if (session.auth.getSnapshot().error?.kind === 'credentials' && input instanceof HTMLInputElement) {
              input.value = '';
              input.focus();
            }
          });
        }}
      />
      {state.notice === 'uncertain' && (
        <button
          className="btn"
          style={{ position: 'fixed', right: 24, bottom: 24, zIndex: 20000 }}
          onClick={() => void session.auth.resolveSession()}
        >
          重新检查登录状态
        </button>
      )}
    </>
  );
}

export function mountNormalReplica(
  options: ReadyPageOptions & {
    readonly page: HTMLElement;
    readonly app: HTMLElement;
    readonly sidebarHost?: HTMLElement;
    readonly accountHost?: HTMLElement;
    readonly breadcrumb?: HTMLElement;
    readonly transportMode: 'same-origin-https' | 'approved-synthetic';
    readonly prepareRoute?: (route: string, signal: AbortSignal) => Promise<void>;
  },
) {
  const { session, page, app } = options;
  const sidebarHost = options.sidebarHost ?? document.getElementById('v2-sidebar-host');
  const presentation = createRoutePresentationOwner(page);
  setDefaultLabelApiBase(session.http.basePath);
  if (options.transportMode === 'same-origin-https' && (location.protocol !== 'https:' || location.origin !== session.http.origin)) {
    throw new TypeError('正常运行需要已配置的同源 HTTPS。');
  }
  app.dataset.replicaTransport = options.transportMode;

  const pages = createReadyPageMounts(
    {
      ...options,
      notify: message => toast(message),
      inventory: { ...options.inventory, onOpenSource: options.inventory.onOpenSource ?? openInventorySource },
    },
    next => navigate(next),
    options.prepareRoute,
  );

  const chromeHost = document.createElement('div');
  chromeHost.dataset.replicaSession = '';
  document.body.append(chromeHost);
  const chromeRoot = createRoot(chromeHost);

  const leaveHost = document.createElement('div');
  leaveHost.dataset.documentLeave = '';
  document.body.append(leaveHost);
  const leaveRoot = createRoot(leaveHost);

  let current: MountedReplicaPage | null = null;
  let scope: ReadScope | null = null;
  let route = '';
  let serial = 0;
  let disposed = false;
  let identity: object | null = null;
  let toastTimer: number | undefined;
  let sourceNavigation: AbortController | null = null;

  const routeListeners = new Set<() => void>();
  const notifyRouteChange = () => {
    for (const listener of routeListeners) listener();
  };
  const routeChannel: LegacyRouteChannel = {
    subscribe: listener => {
      routeListeners.add(listener);
      return () => { routeListeners.delete(listener); };
    },
    getSnapshot: () => route || location.hash.slice(1) || DEFAULT_HOME_ROUTE_KEY,
  };

  async function openInventorySource(entry: InventoryLedgerEntry): Promise<boolean> {
    const activeScope = scope, activePage = current, activeSerial = serial, principal = session.auth.getSnapshot().principal;
    const dialog = options.inventory.ledgerDialog;
    const kind = entry.source.kind === 'HISTORY_REVISION' ? entry.source.documentKind : entry.source.kind;
    if (
      !activeScope?.active || !activePage || route !== 'inventory' || !dialog.open || !principal
      || (kind === 'SALES' && !options.routes.sales)
      || (kind === 'TRANSFER' && !options.routes.transfers)
      || (kind === 'PURCHASE' && (!options.routes.transfers || !hasAnyStaffRole(principal, 'ADMIN', 'WAREHOUSE')))
      || kind === 'STOCKTAKE'
      || kind === 'CUTOFF_BASELINE'
    ) {
      return false;
    }
    sourceNavigation?.abort();
    const controller = new AbortController();
    sourceNavigation = controller;
    const active = () => !disposed && !controller.signal.aborted && activeScope.active && scope === activeScope
      && current === activePage && serial === activeSerial && route === 'inventory' && dialog.open
      && session.auth.getSnapshot().principal === principal;
    const close = () => controller.abort();
    dialog.addEventListener('close', close, { once: true });
    try {
      const { resolveInventorySourceRoute } = await import('../../../documents/inventory-source-navigation.ts');
      if (!active()) return false;
      const next = await resolveInventorySourceRoute({ entry, scope: activeScope, http: session.http, signal: controller.signal });
      if (!active() || next === null) return false;
      return await navigate(next);
    } catch (error) {
      if (!active()) return false;
      if (error instanceof HttpQueryError && (error.kind === 'unauthenticated' || error.kind === 'forbidden')) session.onAccessFailure(error);
      throw error;
    } finally {
      dialog.removeEventListener('close', close);
      if (sourceNavigation === controller) sourceNavigation = null;
    }
  }

  const toast = (message: string) => {
    let node = document.getElementById('toast');
    if (!node) {
      node = document.createElement('div');
      node.id = 'toast';
      node.setAttribute('role', 'status');
      document.body.append(node);
    }
    node.textContent = message;
    node.style.display = 'block';
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => { if (node) node.style.display = 'none'; }, 4200);
  };

  const canLeave = () => !isLabelPrintActive() && !pages.hasUnresolvedWrite() && (current?.canLeave() ?? true);

  const routePosition = () => {
    const value = history.state?.replicaRoutePosition;
    return Number.isSafeInteger(value) ? value as number : null;
  };
  let currentPosition = routePosition() ?? 0;

  let pendingLeave: PendingLeaveRequest | null = null;
  const renderLeaveModal = () => {
    if (!pendingLeave) {
      leaveRoot.render(null);
      return;
    }
    const req = pendingLeave;
    leaveRoot.render(
      <ConfigProvider locale={zhCN} size="default">
        <UiModal
          visible
          title={req.title}
          width={420}
          className="nj-theme nj-v2-confirm-modal"
          onCancel={dismissLeave}
          footer={
            <>
              <UiButton onClick={dismissLeave}>继续编辑</UiButton>
              <UiButton type="primary" status="danger" onClick={req.confirm}>
                放弃修改
              </UiButton>
            </>
          }
        >
          <p style={{ margin: 0 }}>{req.body}</p>
        </UiModal>
      </ConfigProvider>,
    );
  };
  const dismissLeave = () => {
    pendingLeave = null;
    renderLeaveModal();
  };

  const reportBlockedLeave = () => {
    if (isLabelPrintActive()) {
      toast('吊牌还在打印中，请等待当前批次完成后再离开页面。');
      return;
    }
    const uncertainBanner = page.querySelector<HTMLElement>('[data-finance-uncertain="true"]');
    if (uncertainBanner) {
      uncertainBanner.scrollIntoView({ behavior: 'smooth', block: 'center' });
      toast('当前有待确认的财务提交，请先在页面顶部点击“重试保存”或“放弃待确认”后再切换菜单。');
      return;
    }
    toast('请先保存或取消当前编辑，当前输入已保留。');
  };

  const askConfirmDiscard = (opts: { title: string; body: string; run: () => void }) => {
    if (pendingLeave || !current || !current.canDiscard?.() || pages.hasUnresolvedWrite()) {
      reportBlockedLeave();
      return;
    }
    const owner = current;
    const activeScope = scope;
    pendingLeave = {
      title: opts.title,
      body: opts.body,
      confirm: () => {
        if (current !== owner || scope !== activeScope || !scope?.active) {
          dismissLeave();
          return;
        }
        if (pages.hasUnresolvedWrite() || !current.canDiscard?.() || !current.discard?.()) {
          dismissLeave();
          toast('当前操作尚未结束，输入已保留。');
          return;
        }
        dismissLeave();
        opts.run();
      },
    };
    renderLeaveModal();
  };

  const requestGuardedAction = (opts: { title: string; body: string; run: () => void }) => {
    if (canLeave()) {
      opts.run();
      return;
    }
    if (!isLabelPrintActive() && !pages.hasUnresolvedWrite() && current?.canDiscard?.()) {
      askConfirmDiscard(opts);
      return;
    }
    reportBlockedLeave();
  };

  const clearPage = () => {
    sourceNavigation?.abort();
    sourceNavigation = null;
    dismissLeave();
    serial++;
    current?.dispose();
    current = null;
    scope?.dispose();
    scope = null;
    presentation.clear();
    page.replaceChildren();
  };

  const status = (message: string, retry?: () => void, retryLabel = '重试加载资料') => {
    page.replaceChildren();
    const box = document.createElement('div');
    box.className = 'iw-state';
    box.setAttribute('role', retry ? 'alert' : 'status');
    box.textContent = message;
    if (retry) {
      const button = document.createElement('button');
      button.className = 'btn';
      button.textContent = retryLabel;
      button.onclick = retry;
      box.append(' ', button);
    }
    page.append(box);
  };

  const redirectToV2 = (target: string, replace: boolean) => {
    const targetUrl = resolveV2TargetUrl(target);
    if (replace) window.location.replace(targetUrl);
    else window.location.assign(targetUrl);
  };

  async function navigate(next: string, replace = false, historyDelta: number | null = null): Promise<boolean> {
    const principal = session.auth.getSnapshot().principal;
    if (disposed || !principal) return false;
    if (!canAccessRoute(next, principal)) {
      next = DEFAULT_HOME_ROUTE_KEY;
      replace = true;
    }
    if (isV2ManagedRoute(next)) {
      if (!canLeave()) {
        if (!isLabelPrintActive() && !pages.hasUnresolvedWrite() && current?.canDiscard?.()) {
          askConfirmDiscard({
            title: '当前内容还没保存',
            body: '刚才改的内容还没存，直接离开会丢失，要继续吗？',
            run: () => redirectToV2(next, replace),
          });
        } else {
          reportBlockedLeave();
        }
        return false;
      }
      redirectToV2(next, replace);
      return true;
    }
    if (next === route && current && scope?.active) {
      if (replace && location.hash !== '#' + next) {
        history.replaceState({ replicaRoutePosition: currentPosition }, '', '#' + next);
      }
      return true;
    }
    if (!canLeave()) {
      if (!isLabelPrintActive() && !pages.hasUnresolvedWrite() && current?.canDiscard?.()) {
        askConfirmDiscard({
          title: '当前内容还没保存',
          body: '刚才改的内容还没存，直接离开会丢失，要继续吗？',
          run: () => {
            if (historyDelta !== null && routePosition() === currentPosition) history.go(historyDelta);
            else void navigate(next, replace);
          },
        });
      } else {
        reportBlockedLeave();
      }
      return false;
    }
    clearPage();
    route = next;
    notifyRouteChange();
    presentation.activate(next);
    const request = serial;
    const baseNext = next.split('?')[0] ?? next;
    const pageCaption = (Object.hasOwn(captions, next) ? captions[next] : Object.hasOwn(captions, baseNext) ? captions[baseNext] : undefined)
      ?? (baseNext.startsWith('finance/bookkeeping/') ? '财务管理 / 财务记账'
        : baseNext.startsWith('finance/') ? '财务管理'
        : baseNext.startsWith('transfer/') ? '库存管理 / 调拨单'
        : baseNext.startsWith('purchase/') ? '库存管理 / 进货单'
        : baseNext.startsWith('stocktake/') ? '库存管理 / 盘点单'
        : baseNext.startsWith('replenish/') ? '库存管理 / 补货表'
        : baseNext.startsWith('sales/') ? '销售管理 / 销货单'
        : baseNext.startsWith('products/') ? '商品管理 / 商品信息' : '业务页面');
    if (options.breadcrumb) options.breadcrumb.textContent = pageCaption;
    if (replace) {
      currentPosition = routePosition() ?? currentPosition;
      history.replaceState({ replicaRoutePosition: currentPosition }, '', '#' + next);
    } else if (location.hash !== '#' + next) {
      currentPosition++;
      history.pushState({ replicaRoutePosition: currentPosition }, '', '#' + next);
    } else if (routePosition() === null) {
      history.replaceState({ replicaRoutePosition: currentPosition }, '', '#' + next);
    }
    renderRouteLoadingSkeleton(page, next, pageCaption, '正在加载页面…');
    try {
      scope = session.reads.createScope('replica-route:' + next + ':' + request);
      const active = scope;
      active.signal.addEventListener('abort', () => {
        queueMicrotask(() => {
          if (disposed || request !== serial || scope !== active || !session.auth.getSnapshot().principal) return;
          dismissLeave();
          current?.dispose();
          current = null;
          status('当前页面的访问权限或资料范围已失效，请重新核验。', () => { void session.auth.resolveSession(); }, '重新核验访问权限');
        });
      }, { once: true });
      await prepareRouteResources(next, active.signal, pages.prepare, options.prepareRoute);
      if (disposed || request !== serial || !active.active) return false;
      const mounted = await pages.mount(page, next, active);
      if (disposed || request !== serial || !active.active) {
        mounted.dispose();
        return false;
      }
      current = mounted;
      return true;
    } catch (error) {
      if (disposed || request !== serial) return false;
      const message = error instanceof HttpQueryError
        ? ({
            unauthenticated: '登录已失效，请重新登录。',
            forbidden: '当前账号无权查看此页面。',
            network: '无法连接服务器，请稍后重试。',
            timeout: '页面加载超时，请重试。',
          } as Readonly<Record<string, string>>)[error.kind] ?? '页面加载失败，请重试。'
        : error instanceof Error && /[\u4e00-\u9fff]/.test(error.message) ? error.message : '页面读取失败，请重试。';
      status(message, () => {
        route = '';
        if (scope?.active) void navigate(next, true);
        else void session.auth.resolveSession();
      });
      return false;
    }
  }

  const hash = () => {
    const targetHash = location.hash;
    const next = targetHash.slice(1) || DEFAULT_HOME_ROUTE_KEY;
    const position = routePosition();
    const delta = position !== null && position !== currentPosition ? position - currentPosition : null;
    void navigate(next, true, delta).then(ok => {
      if (ok || !current || location.hash !== targetHash) return;
      if (delta !== null) history.go(-delta);
      else history.replaceState({ replicaRoutePosition: currentPosition }, '', '#' + route);
    });
  };

  const beforeUnload = (event: BeforeUnloadEvent) => {
    if (!canLeave()) {
      event.preventDefault();
      event.returnValue = '';
    }
  };

  const authChanged = () => {
    const state = session.auth.getSnapshot();
    const principal = state.principal;
    app.inert = !principal;
    if (!principal) {
      identity = null;
      clearPage();
      route = '';
      notifyRouteChange();
      return;
    }
    if (identity !== principal) {
      identity = principal;
      clearPage();
      route = '';
      void navigate(location.hash.slice(1) || DEFAULT_HOME_ROUTE_KEY, true);
    }
  };

  const unsubscribe = session.auth.subscribe(authChanged);
  chromeRoot.render(
    <ConfigProvider locale={zhCN} size="default">
      <LegacyV2Chrome
        session={session}
        sidebarHost={sidebarHost}
        routeChannel={routeChannel}
        onNavigate={next => void navigate(next)}
        requestGuardedAction={requestGuardedAction}
        mayChangeIdentity={canLeave}
      />
    </ConfigProvider>,
  );

  window.addEventListener('hashchange', hash);
  window.addEventListener('beforeunload', beforeUnload);
  authChanged();
  if (session.auth.getSnapshot().phase === 'unresolved') void session.auth.resolveSession();

  return {
    navigate,
    session,
    dispose() {
      if (disposed) return;
      disposed = true;
      window.clearTimeout(toastTimer);
      unsubscribe();
      window.removeEventListener('hashchange', hash);
      window.removeEventListener('beforeunload', beforeUnload);
      clearPage();
      presentation.dispose();
      pages.dispose();
      leaveRoot.unmount();
      leaveHost.remove();
      chromeRoot.unmount();
      chromeHost.remove();
      app.inert = false;
      session.dispose();
    },
  };
}
