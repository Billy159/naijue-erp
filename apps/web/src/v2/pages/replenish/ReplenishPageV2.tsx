import './replenish.css';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReplenishmentOrderDetailDto } from '../../../../../../packages/application/src/replenishment-contracts.ts';
import type { AuthenticationPrincipal } from '../../../authentication/contracts.ts';
import type { ProductionHostConfiguration } from '../../../production-host/configuration.ts';
import { createReplenishmentHttpClient } from '../../../replenishment/http-client.ts';
import { createInventoryHttpReader } from '../../../transport/inventory-http-reader.ts';
import { createProductHttpReader } from '../../../transport/product-http-reader.ts';
import { createLazyV2Page, useIdlePreload } from '../../app/lazy-page.tsx';
import type { DocumentSubRouteState, V2LeaveGuard } from '../../app/route-registry-core.ts';
import type { V2Session } from '../../app/runtime.ts';
import { UiAlertBar, UiButton } from '../../ui/index.ts';
import { resolveReplenishCapabilities } from './model.ts';
import { ReplenishListV2 } from './ReplenishListV2.tsx';

const ReplenishCreateDrawerV2 = createLazyV2Page(
  () => import('./ReplenishCreateDrawerV2.tsx').then(m => m.ReplenishCreateDrawerV2),
  { fallback: null },
);
const ReplenishDetailDrawerV2 = createLazyV2Page(
  () => import('./ReplenishDetailDrawerV2.tsx').then(m => m.ReplenishDetailDrawerV2),
  { fallback: null },
);

export type ReplenishRouteState = DocumentSubRouteState;

export function ReplenishPageV2(p: {
  session: V2Session; principal: AuthenticationPrincipal; configuration: ProductionHostConfiguration; initialRoute: ReplenishRouteState;
  registerLeaveGuard?: (fn: V2LeaveGuard) => void; onRouteChange: (next: ReplenishRouteState) => void;
}) {
  useIdlePreload([ReplenishCreateDrawerV2, ReplenishDetailDrawerV2]);
  const caps = useMemo(() => resolveReplenishCapabilities(p.principal), [p.principal]);
  const client = useMemo(() => createReplenishmentHttpClient(p.session.http), [p.session.http]);
  const inventoryReader = useMemo(() => createInventoryHttpReader(p.session.http), [p.session.http]);
  const productReader = useMemo(() => createProductHttpReader(p.session.http), [p.session.http]);
  const newRequestKey = useMemo(() => () => crypto.randomUUID(), []);
  const scope = useMemo(() => p.session.reads.createScope(`v2-replenish:${p.principal.accountId}`), [p.session, p.principal.accountId]);
  useEffect(() => () => scope.dispose(), [scope]);

  const [drawer, setDrawer] = useState<{ mode: 'create' } | { mode: 'view'; id: string } | null>(() => (p.initialRoute.mode === 'list' ? null : p.initialRoute));
  const [prefillOrder, setPrefillOrder] = useState<ReplenishmentOrderDetailDto | null>(null);
  const [refreshEpoch, setRefreshEpoch] = useState(0), [retrySyncEpoch, setRetrySyncEpoch] = useState(0);
  const [createdNotice, setCreatedNotice] = useState<{ readonly order: ReplenishmentOrderDetailDto; readonly nonce: number } | null>(null);
  const createGuardRef = useRef({ dirty: false, writing: false }), detailWritingRef = useRef(false), listWritingRef = useRef(false), restoreFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => { setDrawer(p.initialRoute.mode === 'list' ? null : p.initialRoute); }, [p.initialRoute]);
  useEffect(() => {
    if (!p.registerLeaveGuard) return;
    p.registerLeaveGuard(() => {
      if (createGuardRef.current.writing || detailWritingRef.current || listWritingRef.current) return { canLeave: false, blockedTitle: '补货单正在同步中', blockedReason: '系统正在确认刚才的提交、撤回或转调拨结果，请稍等几秒再离开。' };
      if (drawer?.mode === 'create' && createGuardRef.current.dirty) return { canLeave: false, forceDiscard: () => { createGuardRef.current = { dirty: false, writing: false }; setPrefillOrder(null); } };
      return { canLeave: true };
    });
    return () => { p.registerLeaveGuard?.(() => ({ canLeave: true })); };
  }, [p.registerLeaveGuard, drawer?.mode]);

  const captureFocus = () => { if (document.activeElement instanceof HTMLElement) restoreFocusRef.current = document.activeElement; };
  const restoreFocus = () => { const el = restoreFocusRef.current; restoreFocusRef.current = null; if (el?.isConnected) requestAnimationFrame(() => el.focus({ preventScroll: true })); };

  const openCreate = useCallback(() => { captureFocus(); setPrefillOrder(null); createGuardRef.current = { dirty: false, writing: false }; setDrawer({ mode: 'create' }); p.onRouteChange({ mode: 'create' }); }, [p.onRouteChange]);
  const openDetail = useCallback((id: string) => { captureFocus(); setDrawer({ mode: 'view', id }); p.onRouteChange({ mode: 'view', id }); }, [p.onRouteChange]);
  const closeDrawer = useCallback(() => { createGuardRef.current = { dirty: false, writing: false }; detailWritingRef.current = false; setPrefillOrder(null); setDrawer(null); setRetrySyncEpoch(n => n + 1); p.onRouteChange({ mode: 'list' }); restoreFocus(); }, [p.onRouteChange]);
  const handleWithdrawnToEdit = useCallback((order: ReplenishmentOrderDetailDto) => { detailWritingRef.current = false; listWritingRef.current = false; setPrefillOrder(order); setRefreshEpoch(n => n + 1); setDrawer({ mode: 'create' }); p.onRouteChange({ mode: 'create' }); }, [p.onRouteChange]);
  const handleOpenTransfer = useCallback((transferId: string) => { detailWritingRef.current = false; window.location.hash = `#transfer/view/${encodeURIComponent(transferId)}`; }, []);

  if (!caps.canAccess) return <div className="nj-v2-boot"><UiAlertBar tone="warning" label="无权访问" actions={<UiButton onClick={() => { window.location.hash = '#inventory'; }}>返回库存状况表</UiButton>}>当前账号无权查看补货表。</UiAlertBar></div>;
  if (caps.missingSalesHall) return <div className="nj-v2-boot"><UiAlertBar tone="warning" label="未绑定营业厅">当前营业员账号尚未绑定所属营业厅，请联系管理员在「基础设置 → 员工与账号」中配置后再使用补货表。</UiAlertBar></div>;

  return (
    <>
      <ReplenishListV2 scope={scope} accountId={p.principal.accountId} hallId={p.principal.hallId} caps={caps} client={client} inventoryReader={inventoryReader} productReader={productReader} refreshEpoch={refreshEpoch} retrySyncEpoch={retrySyncEpoch} createdNotice={createdNotice} onCreate={openCreate} onOpenDetail={openDetail} onWithdrawnToEdit={handleWithdrawnToEdit} onWritingChange={w => { listWritingRef.current = w; }} denied={p.session.onAccessFailure} />
      {drawer?.mode === 'create' ? <ReplenishCreateDrawerV2 key={prefillOrder ? `prefill:${prefillOrder.id}` : 'create:fresh'} principal={p.principal} httpOptions={p.session.http} caps={caps} initialPrefill={prefillOrder} scope={scope} client={client} productReader={productReader} onGuardStateChange={st => { createGuardRef.current = st; }} onClose={closeDrawer} onCreated={order => { setCreatedNotice({ order, nonce: Date.now() }); setRefreshEpoch(n => n + 1); closeDrawer(); }} denied={p.session.onAccessFailure} /> : null}
      {drawer?.mode === 'view' ? <ReplenishDetailDrawerV2 key={`view:${drawer.id}`} orderId={drawer.id} accountId={p.principal.accountId} caps={caps} scope={scope} httpOptions={p.session.http} client={client} productReader={productReader} newRequestKey={newRequestKey} onWritingChange={w => { detailWritingRef.current = w; }} onClose={closeDrawer} onMutated={() => setRefreshEpoch(n => n + 1)} onRetrySync={() => setRetrySyncEpoch(n => n + 1)} onWithdrawnToEdit={handleWithdrawnToEdit} onOpenTransfer={handleOpenTransfer} denied={p.session.onAccessFailure} /> : null}
    </>
  );
}
