import { loadInventoryProductDrawerModule } from '../common/core.ts';
import { createInventoryProductActivation } from '../common/core.ts';
import type { ReadScope } from '../../../loading/index.ts';
import type { InventoryProductContext, InventoryQuerySnapshot } from './views.tsx';
import { snapshotQueryParameters } from '../../../loading/index.ts';
import type { ReadyPageOptions, MountedReplicaPage, Navigate } from '../common/core.ts';

export function createInventoryFeature(options: ReadyPageOptions, navigate: Navigate) {
  const { session } = options;
  let ctxScope: ReadScope | null = null, query: InventoryQuerySnapshot | null = null, productCtx: InventoryProductContext | null = null;
  const ctxOwner = () => {
    if (!ctxScope?.active) {
      query = null; productCtx = null; ctxScope = session.reads.createScope('replica-inventory-query-context');
      const own = ctxScope; own.signal.addEventListener('abort', () => { if (ctxScope === own) { query = null; productCtx = null; ctxScope = null; } }, { once: true });
    }
    return ctxScope;
  };
  const openProductInventory = async (scope: ReadScope, product: InventoryProductContext['product']) => {
    if (!scope.active) return false;
    const own = ctxOwner(), entry = snapshotQueryParameters({ identity: own.identity, product, previousQuery: query });
    productCtx = entry; let accepted = false;
    try { return (accepted = await navigate('inventory') === true); } finally { if (!accepted && productCtx === entry) productCtx = null; }
  };
  async function mount(host: HTMLElement, route: string, scope: ReadScope): Promise<MountedReplicaPage> {
    const principal = session.auth.getSnapshot().principal;
    if (!principal || principal.accountId !== scope.identity.accountId || !scope.active) throw new Error('当前登录身份尚未确认。');
    const http = session.http, config = options.routes;
    if (route !== 'inventory' || !config.inventory) throw new Error('此页面尚未接入当前版本。');
    const module = await import('./views.tsx');
    if (!scope.active) return { dispose: () => {}, canLeave: () => true };
    const own = ctxOwner(), curProd = productCtx, marker = 'inventory-product:' + scope.routeInstanceId;
    const activation = createInventoryProductActivation({
      scope, host,
      load: async mode => {
        const [drawer, reader] = await Promise.all([loadInventoryProductDrawerModule(mode), import('../../../transport/index.ts'), import('../../runtime-styles.ts').then(s => s.prepareInventoryProductDrawerStyles(scope.signal))]);
        return { open: ctx => drawer.openInventoryProductDrawer({ ...ctx, reader: reader.createProductHttpReader(http), onAccessFailure: session.onAccessFailure }) };
      },
      feedback: state => {
        const toast = host.ownerDocument.getElementById('toast'); if (!toast) return;
        if (state.phase === 'ready' || state.phase === 'disposed') { if (toast.dataset.inventoryProductOpen === marker) { toast.replaceChildren(); toast.style.display = 'none'; delete toast.dataset.inventoryProductOpen; } return; }
        toast.dataset.inventoryProductOpen = marker; toast.replaceChildren(state.phase === 'loading' ? '正在打开商品资料…' : '商品资料未能打开，请重试。'); toast.style.display = 'block';
        if (state.phase === 'error' && state.retry) { const btn = host.ownerDocument.createElement('button'); btn.type = 'button'; btn.className = 'btn'; btn.textContent = '重试'; btn.onclick = state.retry; toast.append(' ', btn); }
      },
    });
    let release: () => void;
    try { release = module.mountInventoryPage(host, { ...options.inventory, outputEnabled: config.inventoryOutput !== false, scope, http, ...(options.notify ? { notify: options.notify } : {}), ...(curProd ? { productContext: curProd } : {}), onQueryApplied: snap => { if (scope.active && own.active) query = snapshotQueryParameters(snap); }, onAccessFailure: session.onAccessFailure, onViewProduct: product => { void activation.open(product); } }); productCtx = null; } catch (e) { activation.dispose(); throw e; }
    return { dispose: () => { activation.dispose(); release(); }, canLeave: () => true };
  }
  return { prepare: (_route: string) => import('./views.tsx'), mount, openProductInventory, hasUnresolvedWrite: () => false, dispose() { ctxScope?.dispose(); ctxScope = null; query = null; productCtx = null; } };
}
