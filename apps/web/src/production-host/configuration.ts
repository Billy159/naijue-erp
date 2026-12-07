import { entityId } from '../../../../packages/domain/src/index.ts';
export interface ProductionHostConfiguration {
  readonly kind: 'naijue-erp-production-host';
  readonly http: { readonly origin: string; readonly originMode?: 'same-origin'; readonly basePath: '/api' | '/__naijue_candidate/replica-private-01/api' };
  readonly assets: { readonly basePath: string };
  readonly session: { readonly verifyOnMount: true };
  readonly routes: {
    readonly inventory: boolean; readonly sales: boolean; readonly transfers: boolean; readonly inventoryLedger?: boolean; readonly inventoryOutput?: boolean;
    readonly staffSettings?: boolean; readonly paymentSettings?: boolean; readonly accountSettings?: boolean;
    readonly salesManualCreate?: boolean; readonly transferManualCreate?: boolean; readonly salesExistingEdit?: boolean; readonly transferExistingEdit?: boolean;
    readonly documentListProfile?: 'source-confirmed-ordinary-documents-v1'; readonly historyRevision?: Readonly<{ readonly sales?: boolean; readonly transfers?: boolean }>;
    readonly products?: boolean; readonly productCategories?: boolean; readonly barcodeSchemes?: boolean; readonly productViewer?: boolean; readonly productFullPage?: boolean; readonly salesProductFullPage?: boolean; readonly transferProductFullPage?: boolean; readonly transferInitialSizeGroupId?: string;
    readonly productStockOverview?: boolean; readonly productMediaReady?: boolean; readonly documentResponsibleReady?: boolean; readonly newTransferResponsibleReady?: boolean; readonly existingTransferResponsibleReady?: boolean;
    readonly parties?: false | { readonly readOnly: boolean };
    readonly maintenance?: { readonly products?: boolean; readonly storeSettings?: boolean; readonly staffSettings?: boolean; readonly paymentSettings?: boolean; readonly accountSettings?: boolean; readonly categories?: boolean; readonly colors?: boolean; readonly fits?: boolean; readonly categoryOrderReady?: boolean };
    readonly productSettings?: false | { readonly colors: boolean; readonly fits: boolean; readonly groups: boolean; readonly seasons: boolean; readonly initialTab: 'colors' | 'fits' | 'groups' | 'seasons' };
    readonly storeSettings?: false | { readonly allowedTabs: readonly ('stores' | 'warehouses')[]; readonly initialTab: 'stores' | 'warehouses'; readonly allowHallDirectoryRead: boolean };
  };
}
const requiredStyles = ['application', 'inventory', 'sales', 'sales-detail', 'parties', 'transfers', 'transfer-detail', 'transfer-product'] as const;
const optionalStyles = ['products', 'product-categories', 'product-settings', 'barcode-schemes', 'store-settings', 'product-full-page', 'staff-settings', 'payment-settings'] as const;
export interface ProductionHostAssets { readonly entry: string; readonly styles: Readonly<Record<typeof requiredStyles[number], string> & Partial<Record<typeof optionalStyles[number], string>>>; readonly productDrawerStyles: string }
const invalid = (): never => { throw new TypeError('Explicit public production-host configuration is required.'); };
function rec(v: unknown, req: readonly string[], opt: readonly string[] = []): Record<string, unknown> {
  if (!v || typeof v !== 'object' || Array.isArray(v) || req.some(k => !Object.hasOwn(v, k)) || Object.keys(v).some(k => !req.includes(k) && !opt.includes(k))) return invalid();
  return v as Record<string, unknown>;
}
export function parseProductionHostConfiguration(value: unknown, pageOrigin?: string): ProductionHostConfiguration {
  const row = rec(value, ['kind', 'http', 'assets', 'session', 'routes']), mode = rec(row.http, ['basePath'], ['origin', 'originMode']), portable = mode.originMode === 'same-origin';
  const http = rec(mode, portable ? ['originMode', 'basePath'] : ['origin', 'basePath']), assets = rec(row.assets, ['basePath']), session = rec(row.session, ['verifyOnMount']);
  const address = portable ? pageOrigin : http.origin; if (typeof address !== 'string') return invalid();
  let origin: URL; try { origin = new URL(address); } catch { return invalid(); }
  if (row.kind !== 'naijue-erp-production-host' || origin.protocol !== 'https:' || origin.origin !== address || origin.username || origin.password
    || portable && (http.basePath !== '/api' || typeof assets.basePath !== 'string' || !/^\/assets\/[A-Za-z0-9][A-Za-z0-9_-]{0,79}\/$/.test(assets.basePath))
    || (http.basePath !== '/api' && http.basePath !== '/__naijue_candidate/replica-private-01/api') || session.verifyOnMount !== true
    || typeof assets.basePath !== 'string' || !/^\/assets\/(?:[A-Za-z0-9_-]+\/)*$/.test(assets.basePath)) return invalid();
  const bools = ['inventory', 'sales', 'transfers', 'inventoryLedger', 'inventoryOutput', 'salesManualCreate', 'transferManualCreate', 'salesExistingEdit', 'transferExistingEdit', 'products', 'productCategories', 'barcodeSchemes', 'productViewer', 'productFullPage', 'salesProductFullPage', 'transferProductFullPage', 'staffSettings', 'paymentSettings', 'accountSettings', 'productStockOverview', 'productMediaReady', 'documentResponsibleReady', 'newTransferResponsibleReady', 'existingTransferResponsibleReady'] as const;
  const routes = rec(row.routes, ['inventory', 'sales', 'transfers'], [...bools.slice(3), 'parties', 'productSettings', 'storeSettings', 'transferInitialSizeGroupId', 'maintenance', 'historyRevision', 'documentListProfile']);
  for (const k of bools) if (Object.hasOwn(routes, k) && typeof routes[k] !== 'boolean') return invalid();
  for (const [c, p] of [['inventoryLedger', 'inventory'], ['inventoryOutput', 'inventory'], ['salesManualCreate', 'sales'], ['transferManualCreate', 'transfers'], ['salesExistingEdit', 'sales'], ['transferExistingEdit', 'transfers'], ['productViewer', 'products'], ['productFullPage', 'products'], ['salesProductFullPage', 'sales'], ['transferProductFullPage', 'transfers']] as const) if (routes[c] === true && routes[p] !== true) return invalid();
  if (routes.productStockOverview === true && !['productFullPage', 'salesProductFullPage', 'transferProductFullPage'].some(k => routes[k] === true)) return invalid();
  if (routes.existingTransferResponsibleReady === true && routes.transferExistingEdit !== true || routes.newTransferResponsibleReady === true && !routes.transferManualCreate || routes.documentResponsibleReady === true && !routes.salesManualCreate && !routes.salesExistingEdit && !routes.transferManualCreate && !routes.transferExistingEdit) return invalid();
  const switches = Object.fromEntries(bools.filter(k => Object.hasOwn(routes, k)).map(k => [k, routes[k]])), extras: Record<string, unknown> = {};
  if (Object.hasOwn(routes, 'documentListProfile')) { if (routes.documentListProfile !== 'source-confirmed-ordinary-documents-v1') return invalid(); extras.documentListProfile = routes.documentListProfile; }
  if (Object.hasOwn(routes, 'historyRevision')) { const h = rec(routes.historyRevision, [], ['sales', 'transfers']); for (const k of ['sales', 'transfers']) if (Object.hasOwn(h, k) && (typeof h[k] !== 'boolean' || h[k] === true && routes[k] !== true)) return invalid(); extras.historyRevision = Object.freeze({ ...h }); }
  if (Object.hasOwn(routes, 'transferInitialSizeGroupId')) { if (routes.transfers !== true || typeof routes.transferInitialSizeGroupId !== 'string') return invalid(); try { entityId('sizeGroup', routes.transferInitialSizeGroupId); } catch { return invalid(); } extras.transferInitialSizeGroupId = routes.transferInitialSizeGroupId; }
  if (Object.hasOwn(routes, 'parties')) extras.parties = routes.parties === false ? false : (() => { const ro = rec(routes.parties, ['readOnly']).readOnly; if (typeof ro !== 'boolean') return invalid(); return Object.freeze({ readOnly: ro }); })();
  if (Object.hasOwn(routes, 'maintenance')) {
    const names = ['products', 'storeSettings', 'staffSettings', 'paymentSettings', 'accountSettings'] as const, m = rec(routes.maintenance, [], [...names, 'categories', 'colors', 'fits', 'categoryOrderReady']);
    for (const n of names) if (Object.hasOwn(m, n) && (typeof m[n] !== 'boolean' || m[n] === true && !routes[n])) return invalid();
    for (const n of ['categories', 'colors', 'fits', 'categoryOrderReady']) if (Object.hasOwn(m, n) && typeof m[n] !== 'boolean') return invalid();
    if (m.categories === true && routes.productCategories !== true || m.categoryOrderReady === true && m.categories !== true) return invalid();
    if (m.colors === true || m.fits === true) { const ps = rec(routes.productSettings, ['colors', 'fits', 'groups', 'seasons', 'initialTab']); if (m.colors === true && ps.colors !== true || m.fits === true && ps.fits !== true) return invalid(); }
    extras.maintenance = Object.freeze({ ...m });
  }
  if (routes.productMediaReady === true && (routes.products !== true || (extras.maintenance as { readonly products?: boolean } | undefined)?.products !== true)) return invalid();
  if (Object.hasOwn(routes, 'productSettings')) extras.productSettings = routes.productSettings === false ? false : (() => { const s = rec(routes.productSettings, ['colors', 'fits', 'groups', 'seasons', 'initialTab']), tabs = ['colors', 'fits', 'groups', 'seasons']; if (tabs.some(k => typeof s[k] !== 'boolean') || typeof s.initialTab !== 'string' || !tabs.includes(s.initialTab) || s[s.initialTab] !== true) return invalid(); return Object.freeze({ ...s }); })();
  if (Object.hasOwn(routes, 'storeSettings')) extras.storeSettings = routes.storeSettings === false ? false : (() => { const s = rec(routes.storeSettings, ['allowedTabs', 'initialTab', 'allowHallDirectoryRead']), tabs = s.allowedTabs; if (!Array.isArray(tabs) || !tabs.length || tabs.some(t => t !== 'stores' && t !== 'warehouses') || new Set(tabs).size !== tabs.length || !tabs.includes(s.initialTab) || typeof s.allowHallDirectoryRead !== 'boolean') return invalid(); return Object.freeze({ ...s, allowedTabs: Object.freeze([...tabs]) }); })();
  return Object.freeze({ kind: row.kind, http: Object.freeze({ origin: address, basePath: http.basePath, ...(portable ? { originMode: 'same-origin' as const } : {}) }), assets: Object.freeze({ basePath: assets.basePath }), session: Object.freeze({ verifyOnMount: true as const }), routes: Object.freeze({ staffSettings: false, paymentSettings: false, ...switches, ...extras }) as unknown as ProductionHostConfiguration['routes'] });
}
export function parseProductionHostAssets(value: unknown): ProductionHostAssets {
  const row = rec(value, ['entry', 'styles', 'productDrawerStyles']), styles = rec(row.styles, requiredStyles, optionalStyles);
  const fn = (v: unknown, ext: string) => typeof v === 'string' && new RegExp(`^(?:[A-Za-z0-9_-]+/)*[A-Za-z0-9_-]+\\.${ext}$`).test(v) ? v : invalid();
  return Object.freeze({ entry: fn(row.entry, 'js'), productDrawerStyles: fn(row.productDrawerStyles, 'css'), styles: Object.freeze(Object.fromEntries(Object.entries(styles).map(([k, v]) => [k, fn(v, 'css')]))) as ProductionHostAssets['styles'] });
}
export const productionAssetUrl = (c: ProductionHostConfiguration, f: string) => new URL(`${c.assets.basePath}${f}`, c.http.origin).href;
export const BUILD_VALIDATION_ORIGIN = 'https://same-origin.invalid';
export const serializeHostConfiguration = (c: ProductionHostConfiguration) => c.http.originMode ? { ...c, http: { originMode: c.http.originMode, basePath: c.http.basePath } } : c;
export const releaseAssetReference = (c: ProductionHostConfiguration, f: string) => c.http.originMode ? c.assets.basePath + f : productionAssetUrl(c, f);
export function parseExact35ProductionHostConfiguration(value: unknown, pageOrigin?: string): ProductionHostConfiguration {
  const c = parseProductionHostConfiguration(value, pageOrigin);
  if (c.routes.documentListProfile !== 'source-confirmed-ordinary-documents-v1' || c.routes.historyRevision?.sales || c.routes.historyRevision?.transfers) throw new TypeError('Exact35 requires the ordinary document list profile with historical revisions disabled.');
  return c;
}
