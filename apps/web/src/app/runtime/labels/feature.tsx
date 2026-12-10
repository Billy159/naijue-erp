import { createRoot } from 'react-dom/client';
import type { ReadScope } from '../../../loading/read-scope.ts';
import { createInventoryHttpReader } from '../../../transport/inventory-http-reader.ts';
import { createProductHttpReader } from '../../../transport/product-http-reader.ts';
import type { FeatureRuntime, MountedReplicaPage, ReadyPageOptions } from '../common/feature-contracts.ts';

export function createLabelsFeature(options: ReadyPageOptions): FeatureRuntime {
  let pageModulePromise: Promise<typeof import('./page.tsx')> | null = null;
  let printing = false;
  const loadModule = () => (pageModulePromise ??= import('./page.tsx'));

  return {
    prepare(_route: string) { return loadModule(); },
    async mount(host: HTMLElement, _route: string, scope: ReadScope): Promise<MountedReplicaPage> {
      const { LabelPrintingPage } = await loadModule();
      if (!scope.active) return { dispose() {}, canLeave: () => true };
      const role = options.session.auth.getSnapshot().principal?.role ?? '';
      const canManageTemplates = role === 'ADMIN' || role === 'WAREHOUSE';
      const root = createRoot(host);
      root.render(<LabelPrintingPage apiBase={options.session.http.basePath} scope={scope} inventoryReader={createInventoryHttpReader(options.session.http)} productReader={createProductHttpReader(options.session.http)} onAccessFailure={options.session.onAccessFailure} canManageTemplates={canManageTemplates} onPrintingChange={busy => { printing = busy; }} {...(options.notify ? { onToast: options.notify } : {})} />);
      return { dispose() { printing = false; root.unmount(); }, canLeave: () => !printing };
    },
    hasUnresolvedWrite: () => printing,
    dispose() { printing = false; },
  };
}
