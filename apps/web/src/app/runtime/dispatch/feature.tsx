import { createRoot } from 'react-dom/client';
import { hasAnyStaffRole } from '../../../../../../packages/domain/src/roles.ts';
import type { ReadScope } from '../../../loading/read-scope.ts';
import type { MountedReplicaPage, Navigate, ReadyPageOptions } from '../common/feature-contracts.ts';
import { createDispatchReferenceHttpClient } from './api.ts';
import { DispatchReferencePage } from './dispatch-page.tsx';
import { ensureDispatchReferenceStyles } from './styles.ts';

export function createDispatchReferenceFeature(options: ReadyPageOptions, navigate: Navigate) {
  const { session } = options;
  let writing = false;

  async function mount(host: HTMLElement, _route: string, scope: ReadScope): Promise<MountedReplicaPage> {
    const principal = session.auth.getSnapshot().principal;
    if (!principal || principal.accountId !== scope.identity.accountId || !scope.active) {
      throw new Error('当前登录身份尚未确认。');
    }
    if (!hasAnyStaffRole(principal, 'ADMIN', 'WAREHOUSE', 'FINANCE')) {
      throw new Error('当前账号无权访问配货参考。');
    }
    const canWriteTransfer = hasAnyStaffRole(principal, 'ADMIN', 'WAREHOUSE');
    ensureDispatchReferenceStyles();
    writing = false;
    const client = createDispatchReferenceHttpClient(session.http);
    const notify = (msg: string) => options.notify?.(msg);
    const denied = session.onAccessFailure;
    const container = document.createElement('div');
    host.replaceChildren(container);
    const root = createRoot(container);
    root.render(
      <DispatchReferencePage
        accountId={principal.accountId}
        canWriteTransfer={canWriteTransfer}
        scope={scope}
        client={client}
        newRequestKey={options.newRequestKey}
        onWritingChange={v => { writing = v; }}
        openTransferEdit={tid => { writing = false; void navigate(`transfer/view/${encodeURIComponent(tid)}`); }}
        notify={notify}
        denied={denied}
      />,
    );
    return {
      canLeave: () => !writing,
      dispose() {
        writing = false;
        root.unmount();
        host.replaceChildren();
      },
    };
  }

  return {
    prepare: () => Promise.resolve(),
    mount,
    hasUnresolvedWrite: () => writing,
    dispose() { writing = false; },
  };
}
