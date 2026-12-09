import { unsavedChanges } from './dialog-copy.ts';
import {createRoutePresentationOwner} from './route-presentation.ts';
import {prepareRouteResources} from './route-resources.ts';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { hasAnyStaffRole, subjectRoles, type RoleSubject } from '../../../../../../packages/domain/src/roles.ts';
import { createPortal } from 'react-dom';
import {ConfirmDialog} from './confirm-dialog.tsx';
import {AccountMenuSkeleton,BootLoadingCard,InlineLoadingNotice,renderRouteLoadingSkeleton} from './loading-states.tsx';
import { LoginView } from './login-view.tsx';
import type { OwnPasswordFields, OwnPasswordErrors } from './account-change-dialog.tsx';
import { createReadyPageMounts, type ReadyPageOptions, type MountedReplicaPage } from './ready-pages.tsx';
import type { ReadScope } from '../../../loading/read-scope.ts';
import type { ReplicaSession } from './session.ts';
import type { InventoryLedgerEntry } from '../../../inventory/ledger-contracts.ts';
import { HttpQueryError } from '../../../transport/http-query.ts';
import { isLabelPrintActive, setDefaultLabelApiBase } from '../labels/api.ts';

const emptyPasswords = (): OwnPasswordFields => ({ currentPassword: '', newPassword: '', confirmation: '' });
const captions: Readonly<Record<string, string>> = {
 transfer:'库存管理 / 调拨单列表','transfer/new':'库存管理 / 新增调拨单',purchase:'库存管理 / 进货单列表','purchase/new':'库存管理 / 新增进货单',stocktake:'库存管理 / 盘点单列表','stocktake/new':'库存管理 / 新增盘点单',replenish:'库存管理 / 补货表列表','replenish/new':'库存管理 / 新增补货单',sales:'销售管理 / 销货单列表','sales/new':'销售管理 / 新增销货单','sales-performance':'销售管理 / 业绩报告',products:'商品管理 / 商品信息',
 inventory: '库存管理 / 库存状况表', 'dispatch-reference': '库存管理 / 配货参考', 'label-printing': '商品管理 / 标签打印', 'product-categories': '商品管理 / 商品分类', 'product-settings': '商品管理 / 商品设置', 'barcode-schemes': '商品管理 / 条码方案',
 'settings/stores': '基础设置 / 营业厅与仓库', 'settings/warehouses': '基础设置 / 营业厅与仓库', 'settings/parties': '基础设置 / 往来单位', customers: '基础设置 / 往来单位', suppliers: '基础设置 / 往来单位',
 'settings/staff': '基础设置 / 员工与账号', 'settings/accounts': '基础设置 / 员工与账号', 'settings/payments': '基础设置 / 收款配置', 'settings/fundAccounts': '基础设置 / 收款配置', 'settings/finance-categories': '基础设置 / 费用与收入项目',
 'finance/bookkeeping': '财务管理 / 财务记账',
 'finance/bookkeeping/expenses': '财务管理 / 财务记账 · 支出单',
 'finance/bookkeeping/receipts': '财务管理 / 财务记账 · 收款单',
 'finance/bookkeeping/transfers': '财务管理 / 财务记账 · 账户转账',
 'finance/profit': '财务管理 / 经营利润表',
 'finance/reconciliation': '财务管理 / 往来对账表',
 'finance/accounts': '财务管理 / 资金余额与流水',
};
function SessionChrome({ session, accountHost, mayChangeIdentity, notice }: { session: ReplicaSession; accountHost: HTMLElement; mayChangeIdentity: () => boolean; notice: (message: string) => void }) {
 const state = useSyncExternalStore(session.auth.subscribe, session.auth.getSnapshot, session.auth.getSnapshot);
 const [passwordVisible, setPasswordVisible] = useState(false), [passwordOpen, setPasswordOpen] = useState(false), passwordRequest = useRef(0);
 const [fields, setFields] = useState<OwnPasswordFields>(emptyPasswords), [errors, setErrors] = useState<OwnPasswordErrors>({});
 const principal = state.principal, passwordBusy = state.phase === 'changing-password';
 const [passwordLoad,setPasswordLoad] = useState<{principal:NonNullable<typeof principal>;phase:'loading'|'error'|'ready';view?:typeof import('./account-change-dialog.tsx')['ChangeOwnPasswordDialogView']}|null>(null);
 const [accountAttempt,setAccountAttempt]=useState(0),[accountLoad,setAccountLoad]=useState<{principal:NonNullable<typeof principal>;views:typeof import('./account-menu.tsx')|null;failed:boolean}|null>(null);
 const autoVerifiedUncertain = useRef(false);
 useEffect(()=>{
  if(state.notice!=='uncertain'){autoVerifiedUncertain.current=false;return;}
  if(!autoVerifiedUncertain.current&&!session.auth.busy){autoVerifiedUncertain.current=true;void session.auth.resolveSession();}
 },[state.notice,session]);
 useEffect(()=>{
  setPasswordOpen(false);setPasswordLoad(null);setFields(emptyPasswords());setErrors({});
  return()=>{passwordRequest.current++;};
 },[principal,session]);
 useEffect(()=>{
  if(!principal){setAccountLoad(null);return;}
  let active=true;setAccountLoad({principal,views:null,failed:false});
  void import('./account-menu.tsx').then(views=>{if(active&&session.auth.getSnapshot().principal===principal)setAccountLoad({principal,views,failed:false});},()=>{if(active&&session.auth.getSnapshot().principal===principal)setAccountLoad({principal,views:null,failed:true});});
  return()=>{active=false;};
 },[principal,accountAttempt,session]);
 const accountViews=accountLoad?.principal===principal?accountLoad.views:null;
 const accountCurrent=()=>session.auth.getSnapshot().principal===principal;
 const logout=()=>{if(!accountCurrent())return;if(mayChangeIdentity())void session.auth.logout();else notice('请先保存或取消当前业务编辑。');};
 const closePassword = () => {
  if (passwordBusy) return;
  passwordRequest.current++;
  setPasswordOpen(false); setPasswordLoad(null); setFields(emptyPasswords()); setErrors({});
  queueMicrotask(() => { if(accountCurrent())accountHost.querySelector<HTMLButtonElement>('button')?.focus(); });
 };
 const openPassword = () => {
  if(!principal||!accountCurrent()||passwordBusy)return;
  const request=++passwordRequest.current;
  const current=()=>request===passwordRequest.current&&accountCurrent();
  setFields(emptyPasswords());setErrors({});setPasswordOpen(true);
  setPasswordLoad({principal,phase:'loading'});
  void import('./account-change-dialog.tsx').then(({ChangeOwnPasswordDialogView:view})=>{
   if(current())setPasswordLoad({principal,phase:'ready',view});
  },()=>{if(current())setPasswordLoad({principal,phase:'error'});});
 };
 const reloadPassword = () => {
  if(!accountCurrent())return;
  if(mayChangeIdentity())window.location.reload();
  else notice('请先保存或取消当前业务编辑。');
 };
 const submitPassword = async () => {
  if (session.auth.busy) return;
  const next: { currentPassword?: string; newPassword?: string; confirmation?: string } = {};
  if (!fields.currentPassword) next.currentPassword = '请输入原密码';
  if (!fields.newPassword) next.newPassword = '请输入新密码';
  else if (fields.newPassword.length < 8 || new TextEncoder().encode(fields.newPassword).length > 1024) next.newPassword = '新密码至少 8 位';
  if (!fields.confirmation) next.confirmation = '请再次输入新密码';
  else if (fields.confirmation !== fields.newPassword) next.confirmation = '两次新密码不一致';
  if (Object.keys(next).length) { setErrors(next); return; }
  if (!mayChangeIdentity()) { setErrors({ form: '请先保存或取消当前业务编辑，再修改密码。' }); return; }
  setErrors({});
  const ok = await session.auth.changeOwnPassword({ currentPassword: fields.currentPassword, newPassword: fields.newPassword });
  if(!accountCurrent())return;
  if (ok) { setFields(emptyPasswords()); setPasswordOpen(false); }
  else {
   const snap = session.auth.getSnapshot();
   if (snap.error?.kind === 'credentials') setFields(old => ({ ...old, currentPassword: '' }));
   setErrors({ form: snap.notice === 'uncertain' ? '网络响应较慢，请稍后使用新密码验证登录，无需重复提交。' : snap.error?.message ?? '修改未完成，请稍后重试' });
  }
 };
 if(principal&&!accountViews)return createPortal(accountLoad?.failed?<div role="alert"><span>账号菜单加载失败。</span><button className="btn" onClick={()=>setAccountAttempt(value=>value+1)}>重试账号菜单</button><button className="btn" onClick={logout}>退出登录</button></div>:<AccountMenuSkeleton label="正在加载账号菜单…" />,accountHost);
 if (principal&&accountViews) {
  const {AccountMenuView}=accountViews;
  const ownLoad=passwordOpen&&passwordLoad?.principal===principal?passwordLoad:null;
  const ChangeOwnPasswordDialogView=ownLoad?.view;
  return <>
  {createPortal(<><AccountMenuView employee={{ id: principal.accountId, name: principal.staffName ?? principal.loginName, role: principal.role, ...(principal.roles ? { roles: principal.roles } : {}) }} onChangePassword={openPassword} onLogout={logout} />
   {ownLoad?.phase==='loading'&&<InlineLoadingNotice label="正在加载修改密码…" onCancel={closePassword} cancelLabel="取消加载" />}
   {ownLoad?.phase==='error'&&<div><span role="alert">修改密码页面加载失败。</span><button type="button" className="btn" onClick={openPassword}>重试</button><button type="button" className="btn" onClick={reloadPassword}>重新加载页面</button><button type="button" className="btn" onClick={closePassword}>取消</button></div>}
  </>, accountHost)}
  {ChangeOwnPasswordDialogView && <ChangeOwnPasswordDialogView visible submitting={passwordBusy} fields={fields} errors={errors} onCancel={closePassword} onSubmit={() => void submitPassword()} onFieldChange={(key, value) => { setFields(old => ({ ...old, [key]: value })); setErrors({}); }} onAfterOpen={() => document.querySelector<HTMLInputElement>('.account-password-modal input[data-account-password="currentPassword"]')?.focus()} />}
 </>;}
 if (state.phase === 'unresolved' || state.phase === 'resolving' || state.phase === 'logging-out') return <BootLoadingCard label="正在核对登录状态…" />;
 let remembered = ''; try { remembered = localStorage.getItem('erp-remember-name') ?? ''; } catch { /* Display preference only. */ }
 const message = state.notice === 'password-changed' ? '密码已修改，请使用新密码重新登录' : state.notice === 'uncertain' ? '网络响应较慢，正在自动核对登录状态…' : state.error?.message ?? (state.notice === 'expired' ? '登录已失效，请重新登录' : '');
 return <><LoginView username={remembered} remembered={!!remembered} message={message} passwordVisible={passwordVisible} busy={session.auth.busy} onTogglePassword={() => setPasswordVisible(value => !value)} onSubmit={event => {
  event.preventDefault(); if (session.auth.busy) return;
  const form = event.currentTarget, data = new FormData(form), loginName = String(data.get('username') ?? '').trim(), password = String(data.get('password') ?? ''), remember = data.get('remember') === 'on';
  const input = form.elements.namedItem('password');
  void session.auth.login({ loginName, password }).then(ok => {
   if (ok) {
    if (input instanceof HTMLInputElement) input.value = '';
    try { if (remember) localStorage.setItem('erp-remember-name', loginName); else localStorage.removeItem('erp-remember-name'); } catch { /* Display preference only. */ }
   } else if (session.auth.getSnapshot().error?.kind === 'credentials' && input instanceof HTMLInputElement) {
    input.value = ''; input.focus();
   }
  });
 }} />{state.notice === 'uncertain' && <button className="btn" style={{ position: 'fixed', right: 24, bottom: 24, zIndex: 20000 }} onClick={() => void session.auth.resolveSession()}>重新检查登录状态</button>}</>;
}

export function mountNormalReplica(options: ReadyPageOptions & { readonly page: HTMLElement; readonly accountHost: HTMLElement; readonly app: HTMLElement; readonly breadcrumb: HTMLElement; readonly transportMode: 'same-origin-https' | 'approved-synthetic'; readonly prepareRoute?: (route: string, signal: AbortSignal) => Promise<void> }) {
 const { session, page, app, breadcrumb } = options;
 const presentation=createRoutePresentationOwner(page);
 setDefaultLabelApiBase(session.http.basePath);
 if (options.transportMode === 'same-origin-https' && (location.protocol !== 'https:' || location.origin !== session.http.origin)) throw new TypeError('正常运行需要已配置的同源 HTTPS。');
 app.dataset.replicaTransport = options.transportMode;
 const pages = createReadyPageMounts({ ...options, notify: message => toast(message), inventory: { ...options.inventory, onOpenSource: options.inventory.onOpenSource ?? openInventorySource } }, next => navigate(next), options.prepareRoute), chromeHost = document.createElement('div');
 chromeHost.dataset.replicaSession = ''; document.body.append(chromeHost); const chromeRoot = createRoot(chromeHost);
 let current: MountedReplicaPage | null = null, scope: ReadScope | null = null, route = '', serial = 0, disposed = false;
 let identity: object | null = null, toastTimer: number | undefined;
 let sourceNavigation: AbortController | null = null;
 async function openInventorySource(entry: InventoryLedgerEntry): Promise<boolean> {
  const activeScope = scope, activePage = current, activeSerial = serial, principal = session.auth.getSnapshot().principal;
  const dialog = options.inventory.ledgerDialog;
  const kind = entry.source.kind === 'HISTORY_REVISION' ? entry.source.documentKind : entry.source.kind;
  if (!activeScope?.active || !activePage || route !== 'inventory' || !dialog.open || !principal
    || kind === 'SALES' && !options.routes.sales || kind === 'TRANSFER' && !options.routes.transfers || kind === 'PURCHASE' && (!options.routes.transfers || !hasAnyStaffRole(principal, 'ADMIN', 'WAREHOUSE')) || kind === 'STOCKTAKE' && (!options.routes.transfers || !hasAnyStaffRole(principal, 'ADMIN', 'WAREHOUSE')) || kind === 'CUTOFF_BASELINE') return false;
  sourceNavigation?.abort();
  const controller = new AbortController(); sourceNavigation = controller;
  const active = () => !disposed && !controller.signal.aborted && activeScope.active && scope === activeScope
    && current === activePage && serial === activeSerial && route === 'inventory' && dialog.open && session.auth.getSnapshot().principal === principal;
  const close = () => controller.abort();
  dialog.addEventListener('close', close, { once: true });
  try {
   const { resolveInventorySourceRoute } = await import('../documents/inventory-source-navigation.ts');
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
 const toast = (message: string) => { let node = document.getElementById('toast'); if (!node) { node = document.createElement('div'); node.id = 'toast'; node.setAttribute('role', 'status'); document.body.append(node); } node.textContent = message; node.style.display = 'block'; window.clearTimeout(toastTimer); toastTimer = window.setTimeout(() => { if (node) node.style.display = 'none'; }, 4200); };
 const canLeave = () => !isLabelPrintActive() && !pages.hasUnresolvedWrite() && (current?.canLeave() ?? true);
 const leaveHost=document.createElement('div');leaveHost.dataset.documentLeave='';document.body.append(leaveHost);const leaveRoot=createRoot(leaveHost);
 const routePosition=()=>{const value=history.state?.replicaRoutePosition;return Number.isSafeInteger(value)?value as number:null;};
 let currentPosition=routePosition()??0;
 let pendingLeave:{next:string;replace:boolean;historyDelta:number|null;owner:MountedReplicaPage;scope:ReadScope|null}|null=null;
 const dismissLeave=()=>{pendingLeave=null;leaveRoot.render(null);};
 const askLeave=(next:string,replace:boolean,historyDelta:number|null)=>{
  if(pendingLeave||!current||!current.canDiscard?.()||pages.hasUnresolvedWrite())return;
  pendingLeave={next,replace,historyDelta,owner:current,scope};
  leaveRoot.render(<ConfirmDialog variant="transfer" tone="danger" title={unsavedChanges.leaveTitle} onCancel={dismissLeave} onConfirm={()=>{const decision=pendingLeave;if(!decision||current!==decision.owner||scope!==decision.scope||!scope?.active){dismissLeave();return;}if(pages.hasUnresolvedWrite()||!current.canDiscard?.()||!current.discard?.()){dismissLeave();toast('当前操作尚未结束，输入已保留。');return;}dismissLeave();if(decision.historyDelta!==null&&routePosition()===currentPosition)history.go(decision.historyDelta);else void navigate(decision.next,decision.replace);}}><p>{unsavedChanges.leaveBody}</p></ConfirmDialog>);
 };
 const clearPage = () => { sourceNavigation?.abort(); sourceNavigation = null; dismissLeave();serial++; current?.dispose(); current = null; scope?.dispose(); scope = null; presentation.clear(); page.replaceChildren(); };
 const status = (message: string, retry?: () => void, retryLabel = '重试加载资料') => { page.replaceChildren(); const box = document.createElement('div'); box.className = 'iw-state'; box.setAttribute('role', retry ? 'alert' : 'status'); box.textContent = message; if (retry) { const button = document.createElement('button'); button.className = 'btn'; button.textContent = retryLabel; button.onclick = retry; box.append(' ', button); } page.append(box); };
 const canAccessRouteForRole = (target: string, role: string): boolean => {
  const base = target.split('?')[0] ?? target;
  if (role === 'SALESPERSON') return !target.startsWith('finance/') && !base.startsWith('settings/') && base !== 'sales-performance' && base !== 'dispatch-reference' && target !== 'customers' && target !== 'suppliers' && target !== 'purchase' && !target.startsWith('purchase/') && base !== 'stocktake' && !base.startsWith('stocktake/');
  if (role === 'WAREHOUSE') return !target.startsWith('finance/') && base !== 'settings/finance-categories' && base !== 'settings/staff' && base !== 'settings/accounts';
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
 };
 const canAccessRoute = (target: string, subject: RoleSubject): boolean => {
  const roles = subjectRoles(subject);
  return roles.length > 0 && roles.some(role => canAccessRouteForRole(target, role));
 };
 const syncSidebarVisibility = (subject: RoleSubject | null) => {
  const nav = document.querySelector<HTMLElement>('.sidebar nav');
  if (!nav) return;
  const links = Array.from(nav.querySelectorAll<HTMLAnchorElement>('a[data-route]'));
  for (const link of links) link.hidden = !!subject && !canAccessRoute(link.dataset.route ?? '', subject);
  const parents = Array.from(nav.querySelectorAll<HTMLElement>('.nav.parent'));
  for (const parent of parents) {
   let cursor = parent.nextElementSibling, hasVisible = false;
   while (cursor && !cursor.classList.contains('parent')) {
    if (cursor instanceof HTMLAnchorElement && !cursor.hidden) { hasVisible = true; break; }
    cursor = cursor.nextElementSibling;
   }
   parent.hidden = !hasVisible;
  }
 };
 async function navigate(next: string, replace = false, historyDelta:number|null=null): Promise<boolean> {
  const principal = session.auth.getSnapshot().principal;
  if (disposed || !principal) return false;
  if (!canAccessRoute(next, principal)) { next = 'inventory'; replace = true; }
  if (next === route && current && scope?.active) {
   if (replace && location.hash !== '#' + next) history.replaceState({ replicaRoutePosition: currentPosition }, '', '#' + next);
   return true;
  }
  if (!canLeave()) { if(isLabelPrintActive())toast('标签正在打印中，请等待当前批次完成后再离开页面。');else if(!pages.hasUnresolvedWrite()&&current?.canDiscard?.())askLeave(next,replace,historyDelta);else { const uncertainBanner = page.querySelector<HTMLElement>('[data-finance-uncertain="true"]'); if (uncertainBanner) { uncertainBanner.scrollIntoView({ behavior: 'smooth', block: 'center' }); toast('当前有待确认的财务提交，请先在页面顶部点击“重试保存”或“放弃待确认”后再切换菜单。'); } else toast('请先保存或取消当前编辑，当前输入已保留。'); } return false; }
  clearPage(); route = next; presentation.activate(next); const request = serial;
  const baseNext = next.split('?')[0] ?? next;
  const pageCaption = (Object.hasOwn(captions, next) ? captions[next] : Object.hasOwn(captions, baseNext) ? captions[baseNext] : undefined) ?? (baseNext.startsWith('finance/bookkeeping/')?'财务管理 / 财务记账':baseNext.startsWith('finance/')?'财务管理':baseNext.startsWith('transfer/')?'库存管理 / 调拨单':baseNext.startsWith('purchase/')?'库存管理 / 进货单':baseNext.startsWith('stocktake/')?'库存管理 / 盘点单':baseNext.startsWith('replenish/')?'库存管理 / 补货表':baseNext.startsWith('sales/')?'销售管理 / 销货单':baseNext.startsWith('products/')?'商品管理 / 商品信息':'业务页面');
  breadcrumb.textContent = pageCaption;
  document.querySelectorAll<HTMLAnchorElement>('.sidebar a[data-route]').forEach(link => { const selected = link.dataset.route === baseNext || (baseNext === 'customers' || baseNext === 'suppliers') && link.dataset.route === 'settings/parties' || baseNext === 'settings/accounts' && link.dataset.route === 'settings/staff' || baseNext.startsWith('transfer/') && link.dataset.route==='transfer' || baseNext.startsWith('purchase/') && link.dataset.route==='purchase' || baseNext.startsWith('stocktake/') && link.dataset.route==='stocktake' || baseNext.startsWith('replenish/') && link.dataset.route==='replenish' || baseNext.startsWith('sales/') && link.dataset.route==='sales' || baseNext.startsWith('products/') && link.dataset.route==='products' || (link.dataset.route === 'finance/bookkeeping' && (baseNext === 'finance' || baseNext.startsWith('finance/bookkeeping/'))); link.classList.toggle('selected', selected); if (selected) link.setAttribute('aria-current', 'page'); else link.removeAttribute('aria-current'); });
  if(replace){currentPosition=routePosition()??currentPosition;history.replaceState({replicaRoutePosition:currentPosition},'','#'+next);}
  else if(location.hash!=='#'+next){currentPosition++;history.pushState({replicaRoutePosition:currentPosition},'','#'+next);}
  else if(routePosition()===null)history.replaceState({replicaRoutePosition:currentPosition},'','#'+next);
  renderRouteLoadingSkeleton(page, next, pageCaption, '正在加载页面…');
  try {
   scope = session.reads.createScope('replica-route:' + next + ':' + request); const active = scope;
   active.signal.addEventListener('abort', () => {
    queueMicrotask(() => {
     if (disposed || request !== serial || scope !== active || !session.auth.getSnapshot().principal) return;
     dismissLeave();
     current?.dispose(); current = null;
     status('当前页面的访问权限或资料范围已失效，请重新核验。', () => { void session.auth.resolveSession(); }, '重新核验访问权限');
    });
   }, { once: true });
   await prepareRouteResources(next,active.signal,pages.prepare,options.prepareRoute);
   if (disposed || request !== serial || !active.active) return false;
   const mounted = await pages.mount(page, next, active);
   if (disposed || request !== serial || !active.active) { mounted.dispose(); return false; }
   current = mounted; return true;
  } catch (error) {
   if (disposed || request !== serial) return false;
   const message = error instanceof HttpQueryError
    ? ({ unauthenticated: '登录已失效，请重新登录。', forbidden: '当前账号无权查看此页面。', network: '无法连接服务器，请稍后重试。', timeout: '页面加载超时，请重试。' } as Readonly<Record<string, string>>)[error.kind] ?? '页面加载失败，请重试。'
    : error instanceof Error && /[\u4e00-\u9fff]/.test(error.message) ? error.message : '页面读取失败，请重试。';
   status(message, () => { route = ''; if (scope?.active) void navigate(next, true); else void session.auth.resolveSession(); }); return false;
  }
 }
 const click = (event: MouseEvent) => { const target = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('.sidebar a[data-route]') : null; if (!target || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return; event.preventDefault(); void navigate(target.dataset.route!); };
 const hash=()=>{
  const targetHash=location.hash,next=targetHash.slice(1)||'inventory',position=routePosition();
  const delta=position!==null&&position!==currentPosition?position-currentPosition:null;
  void navigate(next,true,delta).then(ok=>{
   if(ok||!current||location.hash!==targetHash)return;
   if(delta!==null)history.go(-delta);
   else history.replaceState({replicaRoutePosition:currentPosition},'','#'+route);
  });
 };
 const beforeUnload = (event: BeforeUnloadEvent) => { if (!canLeave()) { event.preventDefault(); event.returnValue = ''; } };
 const authChanged = () => {
  const state = session.auth.getSnapshot(), principal = state.principal;
  app.inert = !principal;
  syncSidebarVisibility(principal ?? null);
  if (!principal) { identity = null; clearPage(); route = ''; return; }
  if (identity !== principal) { identity = principal; clearPage(); route = ''; void navigate(location.hash.slice(1) || 'inventory', true); }
 };
 const unsubscribe = session.auth.subscribe(authChanged);
 chromeRoot.render(<SessionChrome session={session} accountHost={options.accountHost} mayChangeIdentity={canLeave} notice={toast} />);
 document.addEventListener('click', click); window.addEventListener('hashchange', hash); window.addEventListener('beforeunload', beforeUnload);
 authChanged(); if (session.auth.getSnapshot().phase === 'unresolved') void session.auth.resolveSession();
 return { navigate, session, dispose() { if (disposed) return; disposed = true; window.clearTimeout(toastTimer); unsubscribe(); document.removeEventListener('click', click); window.removeEventListener('hashchange', hash); window.removeEventListener('beforeunload', beforeUnload); clearPage(); presentation.dispose(); pages.dispose(); leaveRoot.unmount();leaveHost.remove();chromeRoot.unmount(); chromeHost.remove(); app.inert = false; session.dispose(); } };
}
