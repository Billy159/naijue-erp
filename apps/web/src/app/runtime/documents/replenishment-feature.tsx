import { createRoot } from 'react-dom/client';
import type { ReplenishmentOrderDetailDto } from '../../../../../../packages/application/src/replenishment-contracts.ts';
import type { ReadScope } from '../../../loading/read-scope.ts';
import { createReplenishmentHttpClient } from '../../../replenishment/http-client.ts';
import type { MountedReplicaPage, Navigate, ReadyPageOptions } from '../common/feature-contracts.ts';
import { ReplenishmentDetail, ReplenishmentEditor } from './replenishment-detail.tsx';
import { newReplenishmentListViewState, ReplenishmentList, writeErpRetryWithdraws, type ReplenishmentListViewState } from './replenishment-list.tsx';

export function createReplenishmentFeature(options: ReadyPageOptions, navigate: Navigate) {
  const { session } = options;
  let listView: ReplenishmentListViewState | null = null, prefillOrder: ReplenishmentOrderDetailDto | null = null, writing = false;
  async function mount(host: HTMLElement, route: string, scope: ReadScope): Promise<MountedReplicaPage> {
    const principal = session.auth.getSnapshot().principal;
    if (!principal || principal.accountId !== scope.identity.accountId || !scope.active) throw new Error('当前登录身份尚未确认。');
    if (!listView || listView.accountId !== principal.accountId) listView = newReplenishmentListViewState(principal.accountId);
    writing = false;
    const client = createReplenishmentHttpClient(session.http), role = principal.role as 'ADMIN' | 'WAREHOUSE' | 'SALESPERSON';
    const notify = (msg: string) => options.notify?.(msg), denied = session.onAccessFailure;
    const container = document.createElement('div'); host.replaceChildren(container); const root = createRoot(container);
    const openWithdrawnEditor = (ord: ReplenishmentOrderDetailDto) => { writing = false; prefillOrder = ord; void navigate('replenish/new'); };
    if (route === 'replenish') {
      prefillOrder = null;
      root.render(<ReplenishmentList scope={scope} role={role} client={client} view={listView} onWritingChange={v => { writing = v; }} create={() => { if (!writing) { prefillOrder = null; void navigate('replenish/new'); } }} openDetail={id => { if (!writing) void navigate(`replenish/view/${encodeURIComponent(id)}`); }} onWithdrawnToEdit={openWithdrawnEditor} notify={notify} denied={denied} />);
    } else if (route === 'replenish/new') {
      const initial = prefillOrder; prefillOrder = null;
      root.render(<ReplenishmentEditor role={role} defaultHallId={principal.hallId} defaultAuthorName={principal.staffName ?? principal.loginName} initialPrefill={initial} scope={scope} client={client} onWritingChange={v => { writing = v; }} back={() => { if (!writing) void navigate('replenish'); }} onCreated={() => { writing = false; void navigate('replenish'); }} notify={notify} />);
    } else if (route.startsWith('replenish/view/')) {
      const lv = listView;
      root.render(<ReplenishmentDetail id={decodeURIComponent(route.slice('replenish/view/'.length))} role={role} scope={scope} httpOptions={session.http} client={client} newRequestKey={options.newRequestKey} onWritingChange={v => { writing = v; }} onWithdrawFailed={item => { if (!lv.retryWithdraws.some(x => x.id === item.id)) { lv.retryWithdraws = [...lv.retryWithdraws, item]; writeErpRetryWithdraws(lv.accountId, lv.retryWithdraws); } }} onWithdrawSucceeded={id => { lv.retryWithdraws = lv.retryWithdraws.filter(x => x.id !== id); writeErpRetryWithdraws(lv.accountId, lv.retryWithdraws); }} back={() => { if (!writing) void navigate('replenish'); }} openTransferEdit={tid => { writing = false; void navigate(`transfer/view/${encodeURIComponent(tid)}`); }} onWithdrawnToEdit={openWithdrawnEditor} notify={notify} denied={denied} />);
    } else void navigate('replenish');
    return { canLeave: () => !writing, dispose() { writing = false; root.unmount(); host.replaceChildren(); } };
  }
  return { prepare: () => Promise.resolve(), mount, hasUnresolvedWrite: () => writing, dispose() { writing = false; listView = null; prefillOrder = null; } };
}
