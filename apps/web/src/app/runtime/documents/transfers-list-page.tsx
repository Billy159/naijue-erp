import { useMemo, useState } from 'react';
import { createInventoryHttpReader } from '../../../transport/inventory-http-reader.ts';
import { transferParameters } from '../../../transfers/model.ts';
import { TransfersList } from './transfers-list.tsx';
import { TransferV2Shell } from './transfer-v2-shell.tsx';
import { TransfersV2Drawer } from './transfers-v2-drawer.tsx';
import type { Options } from './transfers-page-contracts.ts';
import { effectiveOperationalRole } from '../../../../../../packages/domain/src/roles.ts';

export type InitialTransferDrawer = { mode: 'create' } | { mode: 'view'; id: string };

export default function ListPage(p: Options & { initialDrawer?: InitialTransferDrawer }) {
  const opRole = effectiveOperationalRole(p.principal) ?? p.principal.role;
  const inventoryReader = useMemo(() => createInventoryHttpReader(p.http), [p.http]);
  const [drawer, setDrawer] = useState<InitialTransferDrawer | null>(p.initialDrawer ?? null);

  const batchApprove = opRole !== 'FINANCE' ? {
    http: p.http,
    newRequestKey: p.newRequestKey,
    canApproveRow: (row: import('./normal-list-reader.ts').NormalTransferRow) =>
      opRole !== 'SALESPERSON' || row.createdByAccountId === p.principal.accountId,
  } : undefined;

  const refreshList = () => {
    p.view.reload = true;
    const snap = p.session.list.getSnapshot();
    const params = snap.success?.parameters ?? transferParameters(p.view.applied, p.view.size);
    void p.session.list.run({ ...params });
  };

  return (
    <TransferV2Shell selectedKey="transfer" onNavigate={p.navigate}>
      <TransfersList
        session={p.session}
        view={p.view}
        hallId={p.principal.hallId}
        canCreate={p.manualCreate}
        {...(batchApprove ? { batchApprove } : {})}
        productSearch={{ reader: inventoryReader, productReader: p.productReader }}
        yintaiExport={{ http: p.http }}
        create={() => {
          if (p.session.workspace.getSnapshot().editor && !p.session.workspace.hasUnresolvedWrite) {
            p.session.workspace.discardEditor();
          }
          setDrawer({ mode: 'create' });
        }}
        open={row => {
          p.session.selection.row = row;
          setDrawer({ mode: 'view', id: row.documentId });
        }}
        denied={p.denied}
      />
      {drawer !== null && (
        <TransfersV2Drawer
          key={drawer.mode === 'create' ? 'create' : `view:${drawer.id}`}
          visible
          mode={drawer.mode}
          documentId={drawer.mode === 'view' ? drawer.id : null}
          options={p}
          onClose={() => {
            setDrawer(null);
            if (p.initialDrawer) p.navigate('transfer');
          }}
          onOpenDocument={id => setDrawer({ mode: 'view', id })}
          onListChanged={refreshList}
        />
      )}
    </TransferV2Shell>
  );
}
