import { createRoot } from 'react-dom/client';
import { hasAnyStaffRole } from '../../../../../../packages/domain/src/roles.ts';
import type { FeatureRuntime, ReadyPageOptions } from '../common/feature-contracts.ts';
import { createDispatchReferenceHttpClient } from '../../../dispatch/api.ts';
import { DispatchReferencePage } from './dispatch-page.tsx';
import { ensureDispatchReferenceStyles } from './styles.ts';

export function createDispatchReferenceFeature({ session }: ReadyPageOptions): FeatureRuntime {
  return {
    prepare: () => Promise.resolve(),
    async mount(host, _route, scope) {
      const principal = session.auth.getSnapshot().principal;
      if (!principal || principal.accountId !== scope.identity.accountId || !scope.active) throw new Error('当前登录身份尚未确认。');
      if (!hasAnyStaffRole(principal, 'ADMIN', 'WAREHOUSE', 'FINANCE')) throw new Error('当前账号无权访问货品分析。');
      ensureDispatchReferenceStyles();
      const container = document.createElement('div');
      container.className = 'ma';
      host.replaceChildren(container);
      const root = createRoot(container);
      root.render(<DispatchReferencePage client={createDispatchReferenceHttpClient(session.http)}
        scope={scope} denied={session.onAccessFailure} />);
      return { canLeave: () => true, dispose() { root.unmount(); container.remove(); } };
    },
    hasUnresolvedWrite: () => false,
    dispose() {},
  };
}
