import { ConfirmDialog, LoginView, unsavedChanges, type ReadyPageOptions, type MountedReplicaPage } from './ui.tsx';
import { createRoutePresentationOwner, prepareRouteResources, type FeatureRuntime, type Navigate, type PrepareRoute, type ReplicaSession } from './core.ts';
import { createSalesFeature } from '../documents/features.ts';
import { createTransfersFeature } from '../documents/features.ts';
import { createInventoryFeature } from '../inventory/feature.ts';
import { createProductsFeature } from '../products/feature.ts';
import { createCatalogueFeature } from '../catalogue/feature.ts';
import { createSettingsFeature } from '../settings/feature.tsx';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { createPortal } from 'react-dom';
import type { OwnPasswordFields, OwnPasswordErrors } from './account.tsx';
import type { ReadScope } from '../../../loading/index.ts';
import type { InventoryLedgerEntry } from '../../../inventory/index.ts';
import { HttpQueryError } from '../../../transport/index.ts';

function createReadyPageMounts(options:ReadyPageOptions,navigate:Navigate,prepareRoute?:PrepareRoute){
 const catalogue=createCatalogueFeature(options),inventory=createInventoryFeature(options,navigate);
 const sales=createSalesFeature(options,navigate),transfers=createTransfersFeature(options,navigate);
 const products=createProductsFeature(options,navigate,prepareRoute,catalogue,inventory);
 const features:FeatureRuntime[]=[catalogue,inventory,sales,transfers,products];
 const hasUnresolvedWrite=()=>features.some(feature=>feature.hasUnresolvedWrite());
 const settings=createSettingsFeature(options,hasUnresolvedWrite);features.push(settings);
 const select=(route:string)=>route==='sales'||route.startsWith('sales/')?sales:route==='transfer'||route.startsWith('transfer/')?transfers:route==='inventory'?inventory:route==='products'||route.startsWith('products/')?products:['product-categories','product-settings','barcode-schemes'].includes(route)?catalogue:settings;
 return {prepare:(route:string)=>select(route).prepare(route),mount:(host:HTMLElement,route:string,scope:ReadScope)=>select(route).mount(host,route,scope),hasUnresolvedWrite,retainedCatalogueCommands:catalogue.retainedCommands,dispose(){for(const feature of features)feature.dispose();}};
}

const emptyPasswords = (): OwnPasswordFields => ({ currentPassword: '', newPassword: '', confirmation: '' });
const captions: Readonly<Record<string, string>> = {
  transfer: '库存管理 / 调拨单列表', 'transfer/new': '库存管理 / 新增调拨单', sales: '销售管理 / 销货单列表', 'sales/new': '销售管理 / 新增销货单', products: '商品管理 / 商品信息',
  inventory: '库存管理 / 库存状况表', 'product-categories': '商品管理 / 商品分类', 'product-settings': '商品管理 / 商品设置', 'barcode-schemes': '商品管理 / 条码方案',
  'settings/stores': '基础设置 / 营业厅与仓库', 'settings/warehouses': '基础设置 / 营业厅与仓库', 'settings/parties': '基础设置 / 往来单位', customers: '基础设置 / 往来单位', suppliers: '基础设置 / 往来单位',
  'settings/staff': '基础设置 / 员工与账号', 'settings/accounts': '基础设置 / 员工与账号', 'settings/payments': '基础设置 / 收款配置', 'settings/fundAccounts': '基础设置 / 收款配置',
};
function SessionChrome({ session, accountHost, mayChangeIdentity, notice }: { session: ReplicaSession; accountHost: HTMLElement; mayChangeIdentity: () => boolean; notice: (m: string) => void }) {
  const state = useSyncExternalStore(session.auth.subscribe, session.auth.getSnapshot, session.auth.getSnapshot);
  const [passwordVisible, setPasswordVisible] = useState(false), [passwordOpen, setPasswordOpen] = useState(false), passwordReq = useRef(0);
  const [fields, setFields] = useState<OwnPasswordFields>(emptyPasswords), [errors, setErrors] = useState<OwnPasswordErrors>({});
  const principal = state.principal, passwordBusy = state.phase === 'changing-password';
  const [passwordLoad, setPasswordLoad] = useState<{ principal: NonNullable<typeof principal>; phase: 'loading' | 'error' | 'ready'; view?: typeof import('./account.tsx')['ChangeOwnPasswordDialogView'] } | null>(null);
  const [accountAttempt, setAccountAttempt] = useState(0), [accountLoad, setAccountLoad] = useState<{ principal: NonNullable<typeof principal>; views: typeof import('./account.tsx') | null; failed: boolean } | null>(null);
  const autoVerified = useRef(false);
  useEffect(() => { if (state.notice !== 'uncertain') { autoVerified.current = false; return; } if (!autoVerified.current && !session.auth.busy) { autoVerified.current = true; void session.auth.resolveSession(); } }, [state.notice, session]);
  useEffect(() => { setPasswordOpen(false); setPasswordLoad(null); setFields(emptyPasswords()); setErrors({}); return () => { passwordReq.current++; }; }, [principal, session]);
  useEffect(() => {
    if (!principal) { setAccountLoad(null); return; }
    let active = true; setAccountLoad({ principal, views: null, failed: false });
    void import('./account.tsx').then(views => { if (active && session.auth.getSnapshot().principal === principal) setAccountLoad({ principal, views, failed: false }); }, () => { if (active && session.auth.getSnapshot().principal === principal) setAccountLoad({ principal, views: null, failed: true }); });
    return () => { active = false; };
  }, [principal, accountAttempt, session]);
  const accountViews = accountLoad?.principal === principal ? accountLoad.views : null, accountCurrent = () => session.auth.getSnapshot().principal === principal;
  const logout = () => { if (!accountCurrent()) return; if (mayChangeIdentity()) void session.auth.logout(); else notice('请先保存或取消当前业务编辑。'); };
  const closePassword = () => { if (passwordBusy) return; passwordReq.current++; setPasswordOpen(false); setPasswordLoad(null); setFields(emptyPasswords()); setErrors({}); queueMicrotask(() => { if (accountCurrent()) accountHost.querySelector<HTMLButtonElement>('button')?.focus(); }); };
  const openPassword = () => {
    if (!principal || !accountCurrent() || passwordBusy) return;
    const req = ++passwordReq.current, cur = () => req === passwordReq.current && accountCurrent();
    setFields(emptyPasswords()); setErrors({}); setPasswordOpen(true); setPasswordLoad({ principal, phase: 'loading' });
    void import('./account.tsx').then(({ ChangeOwnPasswordDialogView: view }) => { if (cur()) setPasswordLoad({ principal, phase: 'ready', view }); }, () => { if (cur()) setPasswordLoad({ principal, phase: 'error' }); });
  };
  const reloadPassword = () => { if (!accountCurrent()) return; if (mayChangeIdentity()) window.location.reload(); else notice('请先保存或取消当前业务编辑。'); };
  const submitPassword = async () => {
    if (session.auth.busy) return;
    const next: { currentPassword?: string; newPassword?: string; confirmation?: string } = {};
    if (!fields.currentPassword) next.currentPassword = '请输入原密码';
    if (!fields.newPassword) next.newPassword = '请输入新密码'; else if (fields.newPassword.length < 8 || new TextEncoder().encode(fields.newPassword).length > 1024) next.newPassword = '新密码至少 8 位';
    if (!fields.confirmation) next.confirmation = '请再次输入新密码'; else if (fields.confirmation !== fields.newPassword) next.confirmation = '两次新密码不一致';
    if (Object.keys(next).length) { setErrors(next); return; }
    if (!mayChangeIdentity()) { setErrors({ form: '请先保存或取消当前业务编辑，再修改密码。' }); return; }
    setErrors({});
    const ok = await session.auth.changeOwnPassword({ currentPassword: fields.currentPassword, newPassword: fields.newPassword });
    if (!accountCurrent()) return;
    if (ok) { setFields(emptyPasswords()); setPasswordOpen(false); }
    else { const snap = session.auth.getSnapshot(); if (snap.error?.kind === 'credentials') setFields(o => ({ ...o, currentPassword: '' })); setErrors({ form: snap.notice === 'uncertain' ? '网络响应较慢，请稍后使用新密码验证登录，无需重复提交。' : snap.error?.message ?? '修改未完成，请稍后重试' }); }
  };
  if (principal && !accountViews) return createPortal(<div role={accountLoad?.failed ? 'alert' : 'status'}>{accountLoad?.failed ? <><span>账号菜单加载失败。</span><button className="btn" onClick={() => setAccountAttempt(v => v + 1)}>重试账号菜单</button><button className="btn" onClick={logout}>退出登录</button></> : <span>正在加载账号菜单…</span>}</div>, accountHost);
  if (principal && accountViews) {
    const { AccountMenuView } = accountViews, ownLoad = passwordOpen && passwordLoad?.principal === principal ? passwordLoad : null, ChangeOwnPasswordDialogView = ownLoad?.view;
    return <>{createPortal(<><AccountMenuView employee={{ id: principal.accountId, name: principal.staffName ?? principal.loginName, role: principal.role }} onChangePassword={openPassword} onLogout={logout} />
      {ownLoad?.phase === 'loading' && <div><span role="status">正在加载修改密码…</span><button type="button" className="btn" onClick={closePassword}>取消加载</button></div>}
      {ownLoad?.phase === 'error' && <div><span role="alert">修改密码页面加载失败。</span><button type="button" className="btn" onClick={openPassword}>重试</button><button type="button" className="btn" onClick={reloadPassword}>重新加载页面</button><button type="button" className="btn" onClick={closePassword}>取消</button></div>}
    </>, accountHost)}{ChangeOwnPasswordDialogView && <ChangeOwnPasswordDialogView visible submitting={passwordBusy} fields={fields} errors={errors} onCancel={closePassword} onSubmit={() => void submitPassword()} onFieldChange={(k, v) => { setFields(o => ({ ...o, [k]: v })); setErrors({}); }} onAfterOpen={() => document.querySelector<HTMLInputElement>('.account-password-modal input[data-account-password="currentPassword"]')?.focus()} />}</>;
  }
  if (state.phase === 'unresolved' || state.phase === 'resolving' || state.phase === 'logging-out') return <section className="login-overlay iw-arco-controls"><div className="login-panel" role="status">正在核对登录状态…</div></section>;
  let remembered = ''; try { remembered = localStorage.getItem('erp-remember-name') ?? ''; } catch {}
  const message = state.notice === 'password-changed' ? '密码已修改，请使用新密码重新登录' : state.notice === 'uncertain' ? '网络响应较慢，正在自动核对登录状态…' : state.error?.message ?? (state.notice === 'expired' ? '登录已失效，请重新登录' : '');
  return <><LoginView username={remembered} remembered={!!remembered} message={message} passwordVisible={passwordVisible} busy={session.auth.busy} onTogglePassword={() => setPasswordVisible(v => !v)} onSubmit={e => {
    e.preventDefault(); if (session.auth.busy) return;
    const form = e.currentTarget, data = new FormData(form), loginName = String(data.get('username') ?? '').trim(), password = String(data.get('password') ?? ''), remember = data.get('remember') === 'on', input = form.elements.namedItem('password');
    void session.auth.login({ loginName, password }).then(ok => {
      if (ok) { if (input instanceof HTMLInputElement) input.value = ''; try { if (remember) localStorage.setItem('erp-remember-name', loginName); else localStorage.removeItem('erp-remember-name'); } catch {} }
      else if (session.auth.getSnapshot().error?.kind === 'credentials' && input instanceof HTMLInputElement) { input.value = ''; input.focus(); }
    });
  }} />{state.notice === 'uncertain' && <button className="btn" style={{ position: 'fixed', right: 24, bottom: 24, zIndex: 20000 }} onClick={() => void session.auth.resolveSession()}>重新检查登录状态</button>}</>;
}

export function mountNormalReplica(options: ReadyPageOptions & { readonly page: HTMLElement; readonly accountHost: HTMLElement; readonly app: HTMLElement; readonly breadcrumb: HTMLElement; readonly transportMode: 'same-origin-https' | 'approved-synthetic'; readonly prepareRoute?: (route: string, signal: AbortSignal) => Promise<void> }) {
  const { session, page, app, breadcrumb } = options, presentation = createRoutePresentationOwner(page);
  if (options.transportMode === 'same-origin-https' && (location.protocol !== 'https:' || location.origin !== session.http.origin)) throw new TypeError('正常运行需要已配置的同源 HTTPS。');
  app.dataset.replicaTransport = options.transportMode;
  const pages = createReadyPageMounts({ ...options, notify: m => toast(m), inventory: { ...options.inventory, onOpenSource: options.inventory.onOpenSource ?? openInventorySource } }, next => navigate(next), options.prepareRoute);
  const chromeHost = document.createElement('div'); chromeHost.dataset.replicaSession = ''; document.body.append(chromeHost); const chromeRoot = createRoot(chromeHost);
  let current: MountedReplicaPage | null = null, scope: ReadScope | null = null, route = '', serial = 0, disposed = false, identity: object | null = null, toastTimer: number | undefined, sourceNav: AbortController | null = null;
  async function openInventorySource(entry: InventoryLedgerEntry): Promise<boolean> {
    const activeScope = scope, activePage = current, activeSerial = serial, principal = session.auth.getSnapshot().principal, dialog = options.inventory.ledgerDialog;
    const kind = entry.source.kind === 'HISTORY_REVISION' ? entry.source.documentKind : entry.source.kind;
    if (!activeScope?.active || !activePage || route !== 'inventory' || !dialog.open || !principal || kind === 'SALES' && !options.routes.sales || kind === 'TRANSFER' && !options.routes.transfers || kind === 'CUTOFF_BASELINE') return false;
    sourceNav?.abort(); const ctrl = new AbortController(); sourceNav = ctrl;
    const active = () => !disposed && !ctrl.signal.aborted && activeScope.active && scope === activeScope && current === activePage && serial === activeSerial && route === 'inventory' && dialog.open && session.auth.getSnapshot().principal === principal;
    const close = () => ctrl.abort(); dialog.addEventListener('close', close, { once: true });
    try {
      const { resolveInventorySourceRoute } = await import('../documents/shared.tsx');
      if (!active()) return false;
      const next = await resolveInventorySourceRoute({ entry, scope: activeScope, http: session.http, signal: ctrl.signal });
      return active() && next !== null ? await navigate(next) : false;
    } catch (e) {
      if (!active()) return false;
      if (e instanceof HttpQueryError && (e.kind === 'unauthenticated' || e.kind === 'forbidden')) session.onAccessFailure(e);
      throw e;
    } finally { dialog.removeEventListener('close', close); if (sourceNav === ctrl) sourceNav = null; }
  }
  const toast = (m: string) => { let n = document.getElementById('toast'); if (!n) { n = document.createElement('div'); n.id = 'toast'; n.setAttribute('role', 'status'); document.body.append(n); } n.textContent = m; n.style.display = 'block'; window.clearTimeout(toastTimer); toastTimer = window.setTimeout(() => { if (n) n.style.display = 'none'; }, 4200); };
  const canLeave = () => !pages.hasUnresolvedWrite() && (current?.canLeave() ?? true);
  const leaveHost = document.createElement('div'); leaveHost.dataset.documentLeave = ''; document.body.append(leaveHost); const leaveRoot = createRoot(leaveHost);
  const routePos = () => { const v = history.state?.replicaRoutePosition; return Number.isSafeInteger(v) ? v as number : null; };
  let currentPos = routePos() ?? 0, pendingLeave: { next: string; replace: boolean; historyDelta: number | null; owner: MountedReplicaPage; scope: ReadScope | null } | null = null;
  const dismissLeave = () => { pendingLeave = null; leaveRoot.render(null); };
  const askLeave = (next: string, replace: boolean, historyDelta: number | null) => {
    if (pendingLeave || !current || !current.canDiscard?.() || pages.hasUnresolvedWrite()) return;
    pendingLeave = { next, replace, historyDelta, owner: current, scope };
    leaveRoot.render(<ConfirmDialog variant="transfer" tone="danger" title={unsavedChanges.leaveTitle} onCancel={dismissLeave} onConfirm={() => { const d = pendingLeave; if (!d || current !== d.owner || scope !== d.scope || !scope?.active) { dismissLeave(); return; } if (pages.hasUnresolvedWrite() || !current.canDiscard?.() || !current.discard?.()) { dismissLeave(); toast('当前操作尚未结束，输入已保留。'); return; } dismissLeave(); if (d.historyDelta !== null && routePos() === currentPos) history.go(d.historyDelta); else void navigate(d.next, d.replace); }}><p>{unsavedChanges.leaveBody}</p></ConfirmDialog>);
  };
  const clearPage = () => { sourceNav?.abort(); sourceNav = null; dismissLeave(); serial++; current?.dispose(); current = null; scope?.dispose(); scope = null; presentation.clear(); page.replaceChildren(); };
  const status = (m: string, retry?: () => void, retryLabel = '重试加载资料') => { page.replaceChildren(); const box = document.createElement('div'); box.className = 'iw-state'; box.setAttribute('role', retry ? 'alert' : 'status'); box.textContent = m; if (retry) { const btn = document.createElement('button'); btn.className = 'btn'; btn.textContent = retryLabel; btn.onclick = retry; box.append(' ', btn); } page.append(box); };
  const canAccess = (t: string, role: string) => role === 'SALESPERSON' ? !t.startsWith('settings/') && t !== 'customers' && t !== 'suppliers' : role === 'WAREHOUSE' ? t !== 'settings/staff' && t !== 'settings/accounts' : true;
  const syncSidebar = (role: string | null) => {
    const nav = document.querySelector<HTMLElement>('.sidebar nav'); if (!nav) return;
    nav.querySelectorAll<HTMLAnchorElement>('a[data-route]').forEach(a => { a.hidden = !!role && !canAccess(a.dataset.route ?? '', role); });
    nav.querySelectorAll<HTMLElement>('.nav.parent').forEach(p => { let c = p.nextElementSibling, vis = false; while (c && !c.classList.contains('parent')) { if (c instanceof HTMLAnchorElement && !c.hidden) { vis = true; break; } c = c.nextElementSibling; } p.hidden = !vis; });
  };
  async function navigate(next: string, replace = false, historyDelta: number | null = null): Promise<boolean> {
    const principal = session.auth.getSnapshot().principal; if (disposed || !principal) return false;
    if (!canAccess(next, principal.role)) { next = 'inventory'; replace = true; }
    if (next === route && current && scope?.active) { if (replace && location.hash !== '#' + next) history.replaceState({ replicaRoutePosition: currentPos }, '', '#' + next); return true; }
    if (!canLeave()) { if (!pages.hasUnresolvedWrite() && current?.canDiscard?.()) askLeave(next, replace, historyDelta); else toast('请先保存或取消当前编辑，当前输入已保留。'); return false; }
    clearPage(); route = next; presentation.activate(next); const request = serial;
    breadcrumb.textContent = captions[next] ?? (next.startsWith('transfer/') ? '库存管理 / 调拨单' : next.startsWith('sales/') ? '销售管理 / 销货单' : next.startsWith('products/') ? '商品管理 / 商品信息' : '业务页面');
    document.querySelectorAll<HTMLAnchorElement>('.sidebar a[data-route]').forEach(a => { const sel = a.dataset.route === next || (next === 'customers' || next === 'suppliers') && a.dataset.route === 'settings/parties' || next === 'settings/accounts' && a.dataset.route === 'settings/staff' || next.startsWith('transfer/') && a.dataset.route === 'transfer' || next.startsWith('sales/') && a.dataset.route === 'sales' || next.startsWith('products/') && a.dataset.route === 'products'; a.classList.toggle('selected', sel); if (sel) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
    if (replace) { currentPos = routePos() ?? currentPos; history.replaceState({ replicaRoutePosition: currentPos }, '', '#' + next); }
    else if (location.hash !== '#' + next) { currentPos++; history.pushState({ replicaRoutePosition: currentPos }, '', '#' + next); }
    else if (routePos() === null) history.replaceState({ replicaRoutePosition: currentPos }, '', '#' + next);
    status('正在加载页面…');
    try {
      scope = session.reads.createScope('replica-route:' + next + ':' + request); const active = scope;
      active.signal.addEventListener('abort', () => queueMicrotask(() => { if (disposed || request !== serial || scope !== active || !session.auth.getSnapshot().principal) return; dismissLeave(); current?.dispose(); current = null; status('当前页面的访问权限或资料范围已失效，请重新核验。', () => { void session.auth.resolveSession(); }, '重新核验访问权限'); }), { once: true });
      await prepareRouteResources(next, active.signal, pages.prepare, options.prepareRoute);
      if (disposed || request !== serial || !active.active) return false;
      const mounted = await pages.mount(page, next, active);
      if (disposed || request !== serial || !active.active) { mounted.dispose(); return false; }
      current = mounted; return true;
    } catch (e) {
      if (disposed || request !== serial) return false;
      const msg = e instanceof HttpQueryError ? ({ unauthenticated: '登录已失效，请重新登录。', forbidden: '当前账号无权查看此页面。', network: '无法连接服务器，请稍后重试。', timeout: '页面加载超时，请重试。' } as Readonly<Record<string, string>>)[e.kind] ?? '页面加载失败，请重试。' : e instanceof Error && /[\u4e00-\u9fff]/.test(e.message) ? e.message : '页面读取失败，请重试。';
      status(msg, () => { route = ''; if (scope?.active) void navigate(next, true); else void session.auth.resolveSession(); }); return false;
    }
  }
  const click = (e: MouseEvent) => { const t = e.target instanceof Element ? e.target.closest<HTMLAnchorElement>('.sidebar a[data-route]') : null; if (!t || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return; e.preventDefault(); void navigate(t.dataset.route!); };
  const hash = () => { const th = location.hash, next = th.slice(1) || 'inventory', pos = routePos(), delta = pos !== null && pos !== currentPos ? pos - currentPos : null; void navigate(next, true, delta).then(ok => { if (ok || !current || location.hash !== th) return; if (delta !== null) history.go(-delta); else history.replaceState({ replicaRoutePosition: currentPos }, '', '#' + route); }); };
  const beforeUnload = (e: BeforeUnloadEvent) => { if (!canLeave()) { e.preventDefault(); e.returnValue = ''; } };
  const authChanged = () => { const p = session.auth.getSnapshot().principal; app.inert = !p; syncSidebar(p?.role ?? null); if (!p) { identity = null; clearPage(); route = ''; return; } if (identity !== p) { identity = p; clearPage(); route = ''; void navigate(location.hash.slice(1) || 'inventory', true); } };
  const unsub = session.auth.subscribe(authChanged);
  chromeRoot.render(<SessionChrome session={session} accountHost={options.accountHost} mayChangeIdentity={canLeave} notice={toast} />);
  document.addEventListener('click', click); window.addEventListener('hashchange', hash); window.addEventListener('beforeunload', beforeUnload);
  authChanged(); if (session.auth.getSnapshot().phase === 'unresolved') void session.auth.resolveSession();
  return { navigate, session, dispose() { if (disposed) return; disposed = true; window.clearTimeout(toastTimer); unsub(); document.removeEventListener('click', click); window.removeEventListener('hashchange', hash); window.removeEventListener('beforeunload', beforeUnload); clearPage(); presentation.dispose(); pages.dispose(); leaveRoot.unmount(); leaveHost.remove(); chromeRoot.unmount(); chromeHost.remove(); app.inert = false; session.dispose(); } };
}
