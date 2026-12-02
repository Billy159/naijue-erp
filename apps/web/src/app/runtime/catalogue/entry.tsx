import type { ReadScope } from '../../../loading/read-scope.ts';
import type { HttpQueryOptions } from '../../../transport/http-query.ts';
import type { CatalogueMaintenanceCapability } from '../../../product-settings/colors/contracts.ts';
import { createCatalogueSettingsHttpReader } from '../../../product-settings/colors/http-reader.ts';
import { createDictionaryHttpReader } from '../../../product-settings/size-groups/http-reader.ts';
import type { ProductSettingTab } from '../../../product-settings/size-groups/contracts.ts';
import type { CatalogueEditorController } from '../../../product-settings/catalogue-maintenance-state.ts';

export interface CatalogueRuntimeOptions {
  readonly scope: ReadScope;
  readonly http: HttpQueryOptions;
  readonly initialSettingTab?: ProductSettingTab;
  readonly allowedSettingTabs?: readonly ProductSettingTab[];
  readonly maintenance?: Partial<Record<'CATEGORY' | 'COLOR' | 'FIT', CatalogueMaintenanceCapability>>;
  readonly commandOwners?: Partial<Record<'CATEGORY' | 'COLOR' | 'FIT', CatalogueEditorController>>;
  readonly onAccessFailure: (kind: 'unauthenticated' | 'forbidden') => void;
  readonly onCanLeaveChange: (guard: (() => boolean) | null) => void;
  readonly onCanDiscardChange?: (guard: (() => boolean) | null) => void;
  readonly onChanged: (kind: 'CATEGORY' | 'COLOR' | 'FIT') => void;
  readonly renderPager?: (options: Record<string, unknown>) => string;
  readonly categoryControlCss: string;
  readonly mountEmpty: (host: HTMLElement) => () => void;
}
export type CataloguePageOptions = CatalogueRuntimeOptions & {
  readonly catalogue: ReturnType<typeof createCatalogueSettingsHttpReader>;
  readonly dictionaries: ReturnType<typeof createDictionaryHttpReader>;
};

export async function mountCatalogue(host: HTMLElement, route: 'product-categories' | 'product-settings' | 'barcode-schemes', options: CatalogueRuntimeOptions): Promise<() => void> {
  if (route === 'product-settings') {
    const allowed = options.allowedSettingTabs ?? ['colors', 'groups', 'fits', 'seasons'];
    if (allowed.length === 0 || allowed.some(tab => !['colors', 'groups', 'fits', 'seasons'].includes(tab))
      || options.initialSettingTab !== undefined && !allowed.includes(options.initialSettingTab)) throw new TypeError('Initial product setting tab must belong to the allowed settings.');
    options = { ...options, allowedSettingTabs: [...allowed] };
  }
  for (const kind of ['CATEGORY', 'COLOR', 'FIT'] as const) {
    const capability = options.maintenance?.[kind];
    if (capability && (capability.kind !== kind || capability.client.kind !== kind)) throw new TypeError('Catalogue maintenance kind does not match this route capability.');
  }
  const page = route === 'product-categories' ? await import('./category-page.tsx')
    : route === 'product-settings' ? await import('./dictionary-page.tsx') : await import('./scheme-page.tsx');
  if (!options.scope.active) return () => {};
  let release: () => void;
  try {
    release = page.mount(host, { ...options, catalogue: createCatalogueSettingsHttpReader(options.http), dictionaries: createDictionaryHttpReader(options.http,{schemeSegments:true}) });
  } catch (error) {
    throw error;
  }
  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    release();
  };
  const abort = () => dispose();
  options.scope.signal.addEventListener('abort', abort, { once: true });
  return () => { options.scope.signal.removeEventListener('abort', abort); dispose(); };
}

export async function mountBarcodeSchemeDetail(host: HTMLElement, schemeId: string, options: Pick<CatalogueRuntimeOptions, 'scope' | 'http' | 'onAccessFailure'>, close: () => void): Promise<() => void> {
  const page = await import('./scheme-page.tsx');
  if (!options.scope.active) return () => {};
  const release = page.mountDetail(host, schemeId, { scope: options.scope, onAccessFailure: options.onAccessFailure, dictionaries: createDictionaryHttpReader(options.http,{schemeSegments:true}) }, close);
  let disposed = false;
  const dispose = () => { if (!disposed) { disposed = true; release(); } };
  options.scope.signal.addEventListener('abort', dispose, { once: true });
  return () => { options.scope.signal.removeEventListener('abort', dispose); dispose(); };
}
