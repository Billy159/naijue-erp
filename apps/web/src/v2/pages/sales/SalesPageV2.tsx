import { useReactivation } from '../../app/use-reactivation.ts';
import './sales.css';
import '../../../sales/historical-hall-note.css';
import { useEffect, useMemo, useRef, useState } from 'react';
import { createInventoryHttpReader } from '../../../transport/inventory-http-reader.ts';
import { createProductHttpReader } from '../../../transport/product-http-reader.ts';
import { emptySalesFilter } from '../../../sales/contracts.ts';
import { salesParameters } from '../../../sales/model.ts';
import { createLazyV2Page, useIdlePreload } from '../../app/lazy-page.tsx';
import type { V2RegisteredPageProps } from '../../app/registry.ts';
import type { DocumentSubRouteState } from '../../app/route-registry-core.ts';
import { getSalesRoleCapabilities } from './sales-v2-core.ts';
import { SalesListV2 } from './SalesListV2.tsx';
import { canLeaveV2Sales, createV2SalesSession } from './session.ts';

const SalesDetailDrawerV2 = createLazyV2Page(
  () => import('./SalesDetailDrawerV2.tsx').then(m => m.SalesDetailDrawerV2),
  { fallback: null },
);

export type SalesRouteState = DocumentSubRouteState;

export function SalesPageV2(p: V2RegisteredPageProps<SalesRouteState>) {
  useIdlePreload([SalesDetailDrawerV2], 900, p.active);
  const newRequestKey = useMemo(() => () => crypto.randomUUID(), []);
  const salesSession = useMemo(
    () => createV2SalesSession(p.session, { instanceId: `v2-sales:${p.principal.accountId}`, newRequestKey }),
    [p.session, p.principal.accountId, newRequestKey],
  );

  useEffect(() => () => salesSession.dispose(), [salesSession]);

  const scanPendingRef = useRef(0);

  useEffect(() => {
    if (!p.registerLeaveGuard) return;
    p.registerLeaveGuard(() => {
      if (salesSession.editor.commands.hasUnresolvedWrite || salesSession.matrix.getSnapshot().customerRefreshing) {
        return {
          canLeave: false,
          blockedTitle: '单据正在同步中',
          blockedReason: '系统正在确认刚才的保存或价格更新结果，请稍等几秒再离开或操作。',
        };
      }
      if (scanPendingRef.current > 0 || salesSession.matrix.hasActiveScan) {
        return {
          canLeave: false,
          blockedTitle: '还有扫码正在核对',
          blockedReason: '请等待当前扫码核对完成，再切换或离开当前页面。',
        };
      }
      if (!canLeaveV2Sales(salesSession, scanPendingRef.current)) {
        return {
          canLeave: false,
          forceDiscard: () => {
            if (!salesSession.editor.commands.hasUnresolvedWrite) {
              salesSession.editor.discardEditor(true);
              salesSession.matrix.reset(true);
            }
          },
        };
      }
      return { canLeave: true };
    });
    return () => { p.registerLeaveGuard?.(() => ({ canLeave: true })); };
  }, [p.registerLeaveGuard, salesSession]);

  const inventoryReader = useMemo(() => createInventoryHttpReader(p.session.http), [p.session.http]);
  const productReader = useMemo(() => createProductHttpReader(p.session.http), [p.session.http]);

  const [drawer, setDrawer] = useState<{ mode: 'create' } | { mode: 'view'; id: string } | null>(() =>
    p.initialRoute.mode === 'list' ? null : p.initialRoute,
  );
  const [handoff, setHandoff] = useState<{ readonly id: string; readonly notice: string } | null>(null);

  useEffect(() => {
    setDrawer(p.initialRoute.mode === 'list' ? null : p.initialRoute);
    if (p.initialRoute.mode === 'list') setHandoff(null);
  }, [p.initialRoute]);

  const caps = useMemo(() => getSalesRoleCapabilities(p.principal), [p.principal]);

  const [resetFilterEpoch, setResetFilterEpoch] = useState(0);
  useReactivation(p.active, () => salesSession.list.refreshIfIdle());
  const refreshList = (resetFilters = false) => {
    if (resetFilters) {
      setResetFilterEpoch(n => n + 1);
      return;
    }
    const snap = salesSession.list.getSnapshot();
    const params = snap.success?.parameters ?? salesParameters(emptySalesFilter(), 20);
    void salesSession.list.run({ ...params });
  };

  const openCreate = () => {
    if (!caps.canCreate) return;
    if (salesSession.editor.getSnapshot().command.editor && !salesSession.editor.commands.hasUnresolvedWrite) {
      salesSession.editor.discardEditor(true);
    }
    setHandoff(null);
    setDrawer({ mode: 'create' });
    p.onRouteChange({ mode: 'create' });
  };

  const openView = (id: string, opts?: { readonly initialNotice?: string }) => {
    setHandoff(opts?.initialNotice ? { id, notice: opts.initialNotice } : null);
    setDrawer({ mode: 'view', id });
    p.onRouteChange({ mode: 'view', id });
  };

  const closeDrawer = () => {
    setHandoff(null);
    setDrawer(null);
    p.onRouteChange({ mode: 'list' });
  };

  return (
    <>
      <SalesListV2
        session={salesSession}
        http={p.session.http}
        accountId={p.principal.accountId}
        staffId={p.principal.staffId}
        hallId={p.principal.hallId}
        role={caps.role}
        resetFilterEpoch={resetFilterEpoch}
        canCreate={caps.canCreate}
        canBatchApprove={caps.canBatchApprove}
        canApproveRow={() => caps.canBatchApprove}
        newRequestKey={newRequestKey}
        inventoryReader={inventoryReader}
        productReader={productReader}
        onCreate={openCreate}
        onOpen={row => openView(row.documentId)}
        denied={p.session.onAccessFailure}
      />
      {drawer !== null ? (
        <SalesDetailDrawerV2
          key={drawer.mode === 'create' ? 'create' : `view:${drawer.id}`}
          visible
          mode={drawer.mode}
          documentId={drawer.mode === 'view' ? drawer.id : null}
          {...(drawer.mode === 'view' && handoff?.id === drawer.id ? { initialNotice: handoff.notice } : {})}
          session={salesSession}
          principal={p.principal}
          productReader={productReader}
          onClose={closeDrawer}
          onOpenDocument={openView}
          onListChanged={refreshList}
          onScanPendingChange={count => { scanPendingRef.current = count; }}
          denied={p.session.onAccessFailure}
        />
      ) : null}
    </>
  );
}
