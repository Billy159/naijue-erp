import { createRoot } from 'react-dom/client';
import type { ReadScope } from '../../../loading/read-scope.ts';
import { resolveV2TargetUrl } from '../../../v2/app/route-registry-core.ts';
import type { MountedReplicaPage, Navigate, ReadyPageOptions } from '../common/feature-contracts.ts';
import { ReplenishmentV2RedirectView } from './replenishment-detail.tsx';

export function createReplenishmentFeature(_options: ReadyPageOptions, _navigate: Navigate) {
  async function mount(host: HTMLElement, route: string, _scope: ReadScope): Promise<MountedReplicaPage> {
    const container = document.createElement('div'); host.replaceChildren(container); const root = createRoot(container);
    root.render(<ReplenishmentV2RedirectView />);
    if (typeof window !== 'undefined') window.location.replace(resolveV2TargetUrl(route));
    return { canLeave: () => true, dispose() { root.unmount(); host.replaceChildren(); } };
  }
  return { prepare: () => Promise.resolve(), mount, hasUnresolvedWrite: () => false, dispose() {} };
}
