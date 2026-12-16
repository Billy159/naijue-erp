import './transfer.css';
import { useEffect, useMemo, useState } from 'react';
import { effectiveOperationalRole } from '../../../../../../packages/domain/src/roles.ts';
import type { AuthenticationPrincipal } from '../../../authentication/contracts.ts';
import { createProductHttpReader } from '../../../transport/product-http-reader.ts';
import type { ProductionHostConfiguration } from '../../../production-host/configuration.ts';
import { transferParameters } from '../../../transfers/model.ts';
import { emptyTransferFilter } from '../../../transfers/contracts.ts';
import { createInventoryHttpReader } from '../../../transport/inventory-http-reader.ts';
import { createLazyV2Page, useIdlePreload } from '../../app/lazy-page.tsx';
import type { V2Session } from '../../app/runtime.ts';
import { canLeaveV2Transfer, createV2TransferSession } from './session.ts';
import { TransferListV2 } from './TransferListV2.tsx';

const TransferDetailDrawerV2 = createLazyV2Page(
  () => import('./TransferDetailDrawerV2.tsx').then(m => m.TransferDetailDrawerV2),
  { fallback: null },
);

export type TransferRouteState = { mode: 'list' } | { mode: 'create' } | { mode: 'view'; id: string };

export function TransferPageV2(p: {
  session: V2Session;
  principal: AuthenticationPrincipal;
  configuration: ProductionHostConfiguration;
  initialRoute: TransferRouteState;
  registerLeaveGuard?: (fn: () => { readonly canLeave: boolean; readonly blockedTitle?: string; readonly blockedReason?: string; readonly forceDiscard?: () => void }) => void;
  onRouteChange: (next: TransferRouteState) => void;
}) {
  useIdlePreload([TransferDetailDrawerV2]);
  const newRequestKey = useMemo(() => () => crypto.randomUUID(), []);
  const transferSession = useMemo(() => createV2TransferSession(p.session, {
    instanceId: `v2-transfer:${p.principal.accountId}`,
    newRequestKey,
    responsibleReady: p.configuration.routes.transfers,
    newTransferResponsibleReady: true,
    existingTransferResponsibleReady: true,
  }), [p.session, p.principal.accountId, newRequestKey, p.configuration.routes.transfers]);

  useEffect(() => () => transferSession.dispose(), [transferSession]);

  useEffect(() => {
    if (!p.registerLeaveGuard) return;
    p.registerLeaveGuard(() => {
      if (transferSession.workspace.hasUnresolvedWrite || transferSession.create.getSnapshot().preparing) {
        return {
          canLeave: false,
          blockedTitle: '单据正在同步中',
          blockedReason: '系统正在确认刚才的保存结果，请稍等几秒再离开或操作。',
        };
      }
      if (!canLeaveV2Transfer(transferSession)) {
        return {
          canLeave: false,
          forceDiscard: () => {
            if (!transferSession.workspace.hasUnresolvedWrite) {
              transferSession.workspace.discardEditor();
              transferSession.proposal.reset(true);
              transferSession.create.reset();
            }
          },
        };
      }
      return { canLeave: true };
    });
    return () => { p.registerLeaveGuard?.(() => ({ canLeave: true })); };
  }, [p.registerLeaveGuard, transferSession]);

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

  const opRole = effectiveOperationalRole(p.principal) ?? p.principal.role;
  const canCreate = opRole !== 'FINANCE';
  const canBatchApprove = opRole === 'ADMIN' || opRole === 'WAREHOUSE';
  const canApproveRow = () => canBatchApprove;

  const [resetFilterEpoch, setResetFilterEpoch] = useState(0);
  const refreshList = (resetFilters = false) => {
    if (resetFilters) {
      setResetFilterEpoch(n => n + 1);
      return;
    }
    const snap = transferSession.list.getSnapshot();
    const params = snap.success?.parameters ?? transferParameters(emptyTransferFilter(), 20);
    void transferSession.list.run({ ...params });
  };

  const openCreate = () => {
    if (transferSession.workspace.getSnapshot().editor && !transferSession.workspace.hasUnresolvedWrite) {
      transferSession.workspace.discardEditor();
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
      <TransferListV2
        session={transferSession}
        http={p.session.http}
        accountId={p.principal.accountId}
        hallId={p.principal.hallId}
        resetFilterEpoch={resetFilterEpoch}
        canCreate={canCreate}
        canBatchApprove={canBatchApprove}
        canApproveRow={canApproveRow}
        newRequestKey={newRequestKey}
        inventoryReader={inventoryReader}
        productReader={productReader}
        onCreate={openCreate}
        onOpen={row => openView(row.documentId)}
        denied={p.session.onAccessFailure}
      />
      {drawer !== null ? (
        <TransferDetailDrawerV2
          key={drawer.mode === 'create' ? 'create' : `view:${drawer.id}`}
          visible
          mode={drawer.mode}
          documentId={drawer.mode === 'view' ? drawer.id : null}
          {...(drawer.mode === 'view' && handoff?.id === drawer.id ? { initialNotice: handoff.notice } : {})}
          session={transferSession}
          principal={p.principal}
          http={p.session.http}
          productReader={productReader}
          existingEdit={opRole !== 'FINANCE'}
          onClose={closeDrawer}
          onOpenDocument={openView}
          onListChanged={refreshList}
          denied={p.session.onAccessFailure}
        />
      ) : null}
    </>
  );
}
