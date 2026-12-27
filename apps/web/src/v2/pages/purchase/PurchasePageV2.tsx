import { useReactivation } from '../../app/use-reactivation.ts';
import './purchase.css';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createCurrentFormHttpReader } from '../../../current-form/http-reader.ts';
import { createPurchaseHttpClient } from '../../../purchases/http-client.ts';
import { createInventoryHttpReader } from '../../../transport/inventory-http-reader.ts';
import { createProductHttpReader } from '../../../transport/product-http-reader.ts';
import { createLazyV2Page, useIdlePreload } from '../../app/lazy-page.tsx';
import type { V2RegisteredPageProps } from '../../app/registry.ts';
import type { DocumentSubRouteState } from '../../app/route-registry-core.ts';
import type { PurchaseDrawerLeaveState } from './PurchaseDetailDrawerV2.tsx';
import { PurchaseListV2 } from './PurchaseListV2.tsx';

const PurchaseDetailDrawerV2 = createLazyV2Page(
  () => import('./PurchaseDetailDrawerV2.tsx').then(m => m.PurchaseDetailDrawerV2),
  { fallback: null },
);
export type PurchaseRouteState = DocumentSubRouteState;
const CLEAN_LEAVE: PurchaseDrawerLeaveState = { dirty: false, unresolvedWrite: false, scanBlocked: false, scanBlockedReason: '' };
export function PurchasePageV2(p: V2RegisteredPageProps<PurchaseRouteState>) {
  useIdlePreload([PurchaseDetailDrawerV2], 900, p.active);
  const newRequestKey = useMemo(() => () => crypto.randomUUID(), []);
  const scope = useMemo(() => p.session.reads.createScope(`v2-purchase:${p.principal.accountId}`), [p.session.reads, p.principal.accountId]);
  useEffect(() => () => scope.dispose(), [scope]);
  const client = useMemo(() => createPurchaseHttpClient(p.session.http), [p.session.http]);
  const currentForm = useMemo(() => createCurrentFormHttpReader(p.session.http), [p.session.http]);
  const inventoryReader = useMemo(() => createInventoryHttpReader(p.session.http), [p.session.http]);
  const productReader = useMemo(() => createProductHttpReader(p.session.http), [p.session.http]);
  const [drawer, setDrawer] = useState<{ mode: 'create' } | { mode: 'view'; id: string } | null>(() => (p.initialRoute.mode === 'list' ? null : p.initialRoute));
  const [handoff, setHandoff] = useState<{ readonly id: string; readonly error?: string; readonly notice?: string } | null>(null);
  useReactivation(p.active, () => setRefreshEpoch(n => n + 1));
  const [refreshEpoch, setRefreshEpoch] = useState(0);
  const [resetFilterEpoch, setResetFilterEpoch] = useState(0);
  const leaveStateRef = useRef<PurchaseDrawerLeaveState>(CLEAN_LEAVE);
  useEffect(() => {
    setDrawer(p.initialRoute.mode === 'list' ? null : p.initialRoute);
    if (p.initialRoute.mode === 'list') { leaveStateRef.current = CLEAN_LEAVE; setHandoff(null); }
  }, [p.initialRoute]);
  useEffect(() => {
    if (!p.registerLeaveGuard) return;
    p.registerLeaveGuard(() => {
      const st = leaveStateRef.current;
      if (st.unresolvedWrite) return { canLeave: false, blockedTitle: '单据正在同步中', blockedReason: '系统正在确认刚才的提交结果，请稍等几秒再离开或操作。' };
      if (st.scanBlocked) return { canLeave: false, blockedTitle: '扫码尚未完成', blockedReason: st.scanBlockedReason || '扫码区还有未核对完成或失败的条码，请先处理后再离开。' };
      if (st.dirty) return { canLeave: false, forceDiscard: () => { leaveStateRef.current = CLEAN_LEAVE; } };
      return { canLeave: true };
    });
    return () => { p.registerLeaveGuard?.(() => ({ canLeave: true })); };
  }, [p.registerLeaveGuard]);
  const handleListChanged = useCallback((resetFilters = false) => {
    if (resetFilters) setResetFilterEpoch(n => n + 1); else setRefreshEpoch(n => n + 1);
  }, []);
  const handleLeaveStateChange = useCallback((st: PurchaseDrawerLeaveState) => { leaveStateRef.current = st; }, []);
  const openCreate = useCallback(() => { setHandoff(null); setDrawer({ mode: 'create' }); p.onRouteChange({ mode: 'create' }); }, [p.onRouteChange]);
  const openView = useCallback((id: string, opts?: { readonly initialError?: string; readonly initialNotice?: string }) => {
    setHandoff(opts && (opts.initialError || opts.initialNotice) ? { id, ...(opts.initialError ? { error: opts.initialError } : {}), ...(opts.initialNotice ? { notice: opts.initialNotice } : {}) } : null);
    setDrawer({ mode: 'view', id }); p.onRouteChange({ mode: 'view', id });
  }, [p.onRouteChange]);
  const closeDrawer = useCallback(() => { leaveStateRef.current = CLEAN_LEAVE; setHandoff(null); setDrawer(null); p.onRouteChange({ mode: 'list' }); }, [p.onRouteChange]);
  return (
    <>
      <PurchaseListV2
        scope={scope} client={client} http={p.session.http} accountId={p.principal.accountId} hallId={p.principal.hallId}
        refreshEpoch={refreshEpoch} resetFilterEpoch={resetFilterEpoch} newRequestKey={newRequestKey}
        inventoryReader={inventoryReader} productReader={productReader} onCreate={openCreate} onOpen={row => openView(row.id)} denied={p.session.onAccessFailure}
      />
      {drawer !== null ? (
        <PurchaseDetailDrawerV2
          key={drawer.mode === 'create' ? 'create' : `view:${drawer.id}`}
          visible mode={drawer.mode} documentId={drawer.mode === 'view' ? drawer.id : null}
          {...(drawer.mode === 'view' && handoff?.id === drawer.id && handoff.error ? { initialBannerError: handoff.error } : {})}
          {...(drawer.mode === 'view' && handoff?.id === drawer.id && handoff.notice ? { initialNotice: handoff.notice } : {})}
          scope={scope} principal={p.principal} http={p.session.http} client={client} currentForm={currentForm} productReader={productReader}
          newRequestKey={newRequestKey} onClose={closeDrawer} onOpenDocument={openView}
          onListChanged={handleListChanged} onLeaveStateChange={handleLeaveStateChange} denied={p.session.onAccessFailure}
        />
      ) : null}
    </>
  );
}
