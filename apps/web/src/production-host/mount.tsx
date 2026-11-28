import { HttpQueryError } from '../transport/http-query.ts';
import { createAccountSettingsHttpReader } from '../account-settings/http-client.ts';
import { createSalesExistingPreparationHttpClient, createTransferExistingPreparationHttpClient } from '../current-form/existing-document-preparation.ts';
import { createCurrentFormHttpReader } from '../current-form/http-reader.ts';
import { createDictionaryHttpReader } from '../product-settings/size-groups/http-reader.ts';
import { createCatalogueMaintenanceHttpClient, type CatalogueMaintenanceAction } from '../product-settings/catalogue-maintenance-http-client.ts';
import type { CatalogueMaintenanceCapability } from '../product-settings/colors/contracts.ts';
import { UIButton } from '../components/standard-controls.tsx';
import { createApplication, createDemoFrameWorkspaceRenderer, createRouteStylesheet } from '../application/index.tsx';
import type { ApplicationConfiguration, ApplicationPresentation, DocumentResponsibleStaffCapability, DocumentResponsibleStaffPage } from '../application/contracts.ts';
import { createProductFullPageHttpReader } from '../products/product-page-http-reader.ts';
import { createProductHttpReader } from '../transport/product-http-reader.ts';
import { createProductMaintenanceHttpClientV2, createProductMaintenanceHttpReaderV2, createProductEditorMediaHttpReader, createProductMediaUploadHttpClient } from '../products/product-maintenance-http-client.ts';
import { createStaffSettingsHttpReader } from '../staff-settings/http-client.ts';
import { createPaymentSettingsHttpReader } from '../payment-settings/http-client.ts';
import { createSettingsAuditHttpReader } from '../settings/audit/http-reader.ts';
import { auditModules } from '../settings/audit/contracts.ts';
import { parseProductionHostAssets, parseProductionHostConfiguration, productionAssetUrl } from './configuration.ts';

export interface ProductionHostEnvironment {
  readonly document: Document;
  readonly location: Pick<Location, 'origin' | 'protocol'>;
  readonly fetch: ApplicationConfiguration['http']['fetch'];
  /** Trusted executable adapters, never serialized HTTP guesses or credentials. */
  readonly settingsViews?: {
    readonly accountSettings?: NonNullable<ApplicationConfiguration['routes']['accountSettings']>['view'];
    readonly staffSettings?: NonNullable<ApplicationConfiguration['routes']['staffSettings']>['view'];
    readonly paymentSettings?: NonNullable<ApplicationConfiguration['routes']['paymentSettings']>['view'];
  };
}
const mounted = new WeakSet<Element>();
// Display options for the existing three roles; never an authorization grant.
const staffRoles = Object.freeze([
  Object.freeze({ value: 'ADMIN', label: '管理员', requiresHall: false }),
  Object.freeze({ value: 'WAREHOUSE', label: '仓库', requiresHall: false }),
  Object.freeze({ value: 'SALESPERSON', label: '营业员', requiresHall: true }),
]);
const renderRouteState: ApplicationPresentation['renderRouteState'] = ({ controller, state }) => <section className="production-route-state" aria-label="页面状态">
  {state.phase === 'home' && <p role="status">请从左侧选择业务页面。</p>}
  {state.phase === 'loading' && <><p role="status">正在加载…</p><UIButton type="button" onClick={() => controller.cancelRoute()}>取消加载</UIButton></>}
  {state.phase === 'error' && <><p role="alert">页面加载失败，请重试。</p><UIButton type="button" onClick={() => { if (state.route) void controller.navigate(state.route); }}>重试加载</UIButton></>}
  {state.phase === 'cancelled' && <><p role="status">已取消加载。</p><UIButton type="button" onClick={() => { if (state.route) void controller.navigate(state.route); }}>重新加载</UIButton></>}
</section>;

/** One real application owner. Only the configured same-origin HTTP adapters can supply data. */
export function mountProductionHost(input: ProductionHostEnvironment & { readonly configuration: unknown; readonly assets: unknown }) {
  const configuration = parseProductionHostConfiguration(input.configuration, input.location.origin), assets = parseProductionHostAssets(input.assets);
  if (input.location.protocol !== 'https:' || input.location.origin !== configuration.http.origin
    || input.document.defaultView?.location.origin !== configuration.http.origin || typeof input.fetch !== 'function') {
    throw new TypeError('The production host requires its configured same-origin HTTPS location.');
  }
  const root = input.document.getElementById('naijue-erp-root');
  if (!root || mounted.has(root)) throw new TypeError('One unowned production application root is required.');
  const http = { ...configuration.http, fetch: input.fetch };
  const maintenance = configuration.routes.maintenance;
  let controller: ReturnType<typeof createApplication>['controller'] | null = null;
  const writesEnabled = (enabled: boolean | undefined, adminOnly = false) => () => {
    const authentication = controller?.authentication.getSnapshot(), role = authentication?.principal?.role;
    return enabled === true && authentication?.phase === 'authenticated' && (role === 'ADMIN' || !adminOnly && role === 'WAREHOUSE');
  };
  const settingsAudit = configuration.routes.staffSettings || configuration.routes.paymentSettings || configuration.routes.parties
    ? { reader: createSettingsAuditHttpReader(http), allowedModules: auditModules,
      hasUnresolvedWrite: () => controller?.hasRetainedUnresolvedWrite() ?? true } : undefined;
  const staffView = configuration.routes.staffSettings ? input.settingsViews?.staffSettings
    ?? { reader: createStaffSettingsHttpReader(http), roles: staffRoles, canPrepare: maintenance?.staffSettings === true, audit: settingsAudit! } : undefined;
  const paymentView = configuration.routes.paymentSettings ? input.settingsViews?.paymentSettings
    ?? { reader: createPaymentSettingsHttpReader(http), canPrepare: maintenance?.paymentSettings === true, audit: settingsAudit! } : undefined;
  const accountView = configuration.routes.accountSettings ? input.settingsViews?.accountSettings
    ?? { reader: createAccountSettingsHttpReader(http), staffReader: createStaffSettingsHttpReader(http), roles: staffRoles, canPrepare: maintenance?.accountSettings === true } : undefined;
  // A trusted existing workspace is a valid single owner. Otherwise only the
  // explicit presentation opt-in composes the original native session factory.
  if (staffView?.canPrepare && !staffView.workspace && maintenance?.staffSettings !== true
    || paymentView?.canPrepare && !paymentView.workspace && maintenance?.paymentSettings !== true
    || accountView?.canPrepare && !accountView.workspace && maintenance?.accountSettings !== true) throw new TypeError('Editable settings require a configured maintenance session owner.');
  const crypto = input.document.defaultView?.crypto;
  if ((maintenance?.products || maintenance?.categories || maintenance?.colors || maintenance?.fits || configuration.routes.salesManualCreate || configuration.routes.salesExistingEdit || configuration.routes.transferManualCreate || configuration.routes.transferExistingEdit || configuration.routes.parties || configuration.routes.storeSettings || configuration.routes.staffSettings && !staffView?.workspace || configuration.routes.paymentSettings && !paymentView?.workspace || configuration.routes.accountSettings && !accountView?.workspace)
    && typeof crypto?.randomUUID !== 'function') throw new TypeError('Secure request key generation is required.');
  const newRequestKey = () => { if (typeof crypto?.randomUUID !== 'function') throw new TypeError('Secure request key generation is unavailable.'); return crypto.randomUUID(); };
  const responsibleReader = configuration.routes.documentResponsibleReady === true ? createStaffSettingsHttpReader(http) : null;
  const responsibleReferenceReader = responsibleReader ? createCurrentFormHttpReader(http) : null;
  const responsibleStaff: DocumentResponsibleStaffCapability | undefined = responsibleReader ? Object.freeze({
    allowedRoles: Object.freeze(['ADMIN', 'WAREHOUSE', 'SALESPERSON'] as const),
    async readCandidates(read: Parameters<DocumentResponsibleStaffCapability['readCandidates']>[0]) {
      const currentRole = () => {
        if (read.signal.aborted) throw new HttpQueryError('aborted', 'QUERY_ABORTED');
        const authentication = controller?.authentication.getSnapshot(), current = controller?.getSnapshot().scope;
        if (authentication?.phase !== 'authenticated') throw new HttpQueryError('unauthenticated', 'UNAUTHENTICATED');
        const role = authentication.principal?.role;
        if ((role !== 'ADMIN' && role !== 'WAREHOUSE' && role !== 'SALESPERSON') || !current?.active || current.identity.accountId !== read.identity.accountId
          || current.identity.sessionRevision !== read.identity.sessionRevision || current.identity.permissionRevision !== read.identity.permissionRevision) throw new HttpQueryError('forbidden', 'FORBIDDEN');
        return role;
      };
      const role = currentRole();
      let page: DocumentResponsibleStaffPage;
      if (role === 'ADMIN') {
        const result = await responsibleReader.readList({ ...read, parameters: { search: read.parameters.search, page: read.parameters.page, pageSize: 20, employmentStatus: 'all', role: '', hallId: null, loginStatus: '' } });
        page = { page: result.page, pageSize: 20, total: result.total, items: result.items.map(row => ({ id: row.id, name: row.name })) };
      } else {
        const result = await responsibleReferenceReader!.readSalesReferences({ kind: 'salesperson', hallId: null, search: read.parameters.search, page: read.parameters.page, pageSize: 20 }, read.signal);
        const total = Number(result.exactTotal);
        if (!Number.isSafeInteger(total)) throw new TypeError('Employee reference count exceeds the document selector boundary.');
        page = { page: result.page, pageSize: 20, total, items: result.items.map(row => ({ id: row.id, name: row.name })) };
      }
      if (currentRole() !== role) throw new HttpQueryError('forbidden', 'FORBIDDEN');
      return page;
    },
  }) : undefined;
  const catalogue = (kind: CatalogueMaintenanceCapability['kind'], enabled: boolean | undefined): CatalogueMaintenanceCapability | undefined => {
    if (enabled !== true) return;
    const allowedActions: readonly CatalogueMaintenanceAction[] = kind === 'CATEGORY'
      ? ['CREATE', 'EDIT', 'DELETE', ...(maintenance?.categoryOrderReady === true ? ['REORDER', 'UNDO_REORDER'] as const : [])]
      : ['CREATE', 'EDIT', 'DELETE', 'DISABLE', 'RESTORE'];
    const common = { client: createCatalogueMaintenanceHttpClient(http, kind), allowedActions, newRequestKey,
      onRecoveryRequired: (command: Parameters<CatalogueMaintenanceCapability['onRecoveryRequired']>[0]) => {
        const scope = controller?.getSnapshot().scope;
        if (scope) controller?.catalogueRecovery.retain(kind, command, scope.identity);
      } };
    return kind === 'CATEGORY' ? { ...common, kind, ...(maintenance?.categoryOrderReady === true ? { categoryOrderReady: true as const } : {}) } : { ...common, kind };
  };
  const categoryMaintenance = catalogue('CATEGORY', maintenance?.categories), colorMaintenance = catalogue('COLOR', maintenance?.colors), fitMaintenance = catalogue('FIT', maintenance?.fits);
  const stylesheet = (name: keyof typeof assets.styles) => {
    const filename = assets.styles[name];
    if (!filename) throw new TypeError('An enabled page requires its emitted stylesheet.');
    return createRouteStylesheet({ document: input.document, origin: configuration.http.origin, href: productionAssetUrl(configuration, filename) });
  };
  const productStyles = configuration.routes.products ? stylesheet('products') : null;
  const dictionaryReader = configuration.routes.barcodeSchemes || maintenance?.products ? createDictionaryHttpReader(http) : null;
  const productFullPageReads = configuration.routes.productFullPage || configuration.routes.salesProductFullPage || configuration.routes.transferProductFullPage
    ? createProductFullPageHttpReader(http, ['prices', 'barcodes', 'stock'], configuration.routes.productStockOverview ? { stockOverview: true } : {}) : null;
  // A single explicitly composed readonly reader serves all enabled full-page
  // entrances. Maintenance alone never supplies its dictionary-description gate.
  const productFullPageReader = productFullPageReads?.barcodes && configuration.routes.barcodeSchemes && dictionaryReader
    ? { ...productFullPageReads, barcodes: { ...productFullPageReads.barcodes, schemeReader: { readBarcodeScheme: dictionaryReader.readBarcodeScheme } } } : productFullPageReads;
  const app = createApplication({ http, presentation: { renderRouteState, renderWorkspace: createDemoFrameWorkspaceRenderer() }, routes: {
    ...(configuration.routes.inventory ? { inventory: { stylesheet: stylesheet('inventory'), actions: {}, ...(configuration.routes.inventoryLedger ? { ledger: true as const } : {}) } } : {}),
    ...(configuration.routes.sales ? { sales: { stylesheet: stylesheet('sales'), detailStylesheet: stylesheet('sales-detail'),
      ...(configuration.routes.salesProductFullPage ? { productFullPage: { stylesheet: stylesheet('product-full-page'), allowedTabs: ['base', 'specs', 'barcodes', 'prices', 'images', 'stock'] as const, initialTab: 'base' as const, reader: productFullPageReader! } } : {}),
      ...(configuration.routes.salesManualCreate || configuration.routes.salesExistingEdit ? { commands: { newRequestKey, ...(responsibleStaff ? { responsibleStaff } : {}), ...(configuration.routes.salesManualCreate ? { manualCreate: true as const } : {}), ...(configuration.routes.salesExistingEdit ? { existingPreparation: createSalesExistingPreparationHttpClient(http) } : {}) } } : {}) } } : {}),
    ...(configuration.routes.transfers ? { transfers: { stylesheet: stylesheet('transfers'), detailStylesheet: stylesheet('transfer-detail'), product: { stylesheet: stylesheet('transfer-product') },
      ...(configuration.routes.transferProductFullPage ? { productFullPage: { stylesheet: stylesheet('product-full-page'), allowedTabs: ['base', 'specs', 'barcodes', 'prices', 'images', 'stock'] as const, initialTab: 'base' as const, reader: productFullPageReader! } } : {}),
      ...(configuration.routes.transferInitialSizeGroupId ? { initialSizeGroup: { id: configuration.routes.transferInitialSizeGroupId, reader: createDictionaryHttpReader(http) } } : {}),
      ...(configuration.routes.transferManualCreate || configuration.routes.transferExistingEdit ? { commands: { newRequestKey, ...(responsibleStaff ? { responsibleStaff } : {}), ...(configuration.routes.transferManualCreate ? { manualCreate: true as const } : {}), ...(configuration.routes.transferExistingEdit ? { existingPreparation: createTransferExistingPreparationHttpClient(http) } : {}) } } : {}) } } : {}),
    ...(configuration.routes.parties ? { parties: { stylesheet: stylesheet('parties'), newRequestKey, audit: settingsAudit!, ...(configuration.routes.parties.readOnly ? { readOnly: true as const } : {}) } } : {}),
    ...(configuration.routes.products ? { products: { stylesheet: productStyles!, ...(configuration.routes.productViewer ? { product: { stylesheet: createRouteStylesheet({ document: input.document, origin: configuration.http.origin, href: productionAssetUrl(configuration, assets.productDrawerStyles) }) } } : {}),
      ...(maintenance?.products ? { maintenance: { loadStyles: () => productStyles!.load(), reader: createProductMaintenanceHttpReaderV2(http), client: createProductMaintenanceHttpClientV2(http), newRequestKey,
        allowedActions: ['CREATE', 'EDIT', 'DISABLE', 'RESTORE', 'DELETE'] as const,
        // Whole-host disposal retires this owner before pending editors hand back.
        // The current Application still owns identity checks while it is mounted.
        onRecoveryRequired: (command, identity) => { controller?.productRecovery.retain(command, identity); },
        recovery: { read: (identity, productId) => controller?.productRecovery.read(identity, productId) ?? null,
          resolved: (identity, requestKey) => { controller?.productRecovery.resolved(identity, requestKey); } },
        productReader: createProductHttpReader(http), dictionaryReader: dictionaryReader!, media: createProductEditorMediaHttpReader(http),
        ...(configuration.routes.productMediaReady===true?{mediaUpload:createProductMediaUploadHttpClient(http)}:{}),
        ...(colorMaintenance || fitMaintenance ? { catalogueMaintenance: { ...(colorMaintenance ? { colors: colorMaintenance } : {}), ...(fitMaintenance ? { fits: fitMaintenance } : {}) } } : {}),
        ...(configuration.routes.productFullPage ? { stock: productFullPageReader!.stock } : {}),
      } } : {}),
      ...(configuration.routes.productFullPage ? { fullPage: { stylesheet: stylesheet('product-full-page'), allowedTabs: ['base', 'specs', 'barcodes', 'prices', 'images', 'stock'] as const, initialTab: 'base' as const, reader: productFullPageReader! } } : {}) } } : {}),
    ...(configuration.routes.productCategories ? { productCategories: { stylesheet: stylesheet('product-categories'), ...(categoryMaintenance ? { maintenance: categoryMaintenance } : {}) } } : {}),
    ...(configuration.routes.barcodeSchemes ? { barcodeSchemes: { stylesheet: stylesheet('barcode-schemes') } } : {}),
    ...(configuration.routes.productSettings ? { productSettings: { stylesheet: stylesheet('product-settings'), allowedTabs: [
      ...(configuration.routes.productSettings.colors ? ['colors' as const] : []), ...(configuration.routes.productSettings.fits ? ['fits' as const] : []),
      ...(configuration.routes.productSettings.groups ? ['groups' as const] : []), ...(configuration.routes.productSettings.seasons ? ['seasons' as const] : []),
    ], initialTab: configuration.routes.productSettings.initialTab,
      ...(colorMaintenance || fitMaintenance ? { maintenance: { ...(colorMaintenance ? { colors: colorMaintenance } : {}), ...(fitMaintenance ? { fits: fitMaintenance } : {}) } } : {}) } } : {}),
    ...(configuration.routes.storeSettings ? { storeSettings: { stylesheet: stylesheet('store-settings'), allowedTabs: configuration.routes.storeSettings.allowedTabs,
      initialTab: configuration.routes.storeSettings.initialTab, allowHallDirectoryRead: configuration.routes.storeSettings.allowHallDirectoryRead,
      audit: { reader: createSettingsAuditHttpReader(http), allowedModules: auditModules,
        hasUnresolvedWrite: () => controller?.hasRetainedUnresolvedWrite() ?? true },
      commands: { newRequestKey, writesEnabled: writesEnabled(maintenance?.storeSettings),
        customers: { candidates: async (kind, parameters, signal) => (await import('../parties/http-client.ts')).createPartyHttpClient(http).candidates(kind, parameters, signal) },
      } } } : {}),
    ...(accountView ? { accountSettings: { stylesheet: stylesheet('staff-settings'), view: accountView, ...(!accountView.workspace ? { commands: { newRequestKey, writesEnabled: writesEnabled(maintenance?.accountSettings, true) } } : {}) } } : {}),
    ...(staffView ? { staffSettings: { stylesheet: stylesheet('staff-settings'), view: staffView,
      ...(!staffView.workspace ? { commands: { newRequestKey, writesEnabled: writesEnabled(maintenance?.staffSettings, true) } } : {}) } } : {}),
    ...(paymentView ? { paymentSettings: { stylesheet: stylesheet('payment-settings'), view: paymentView,
      ...(!paymentView.workspace ? { commands: { newRequestKey, writesEnabled: writesEnabled(maintenance?.paymentSettings) } } : {}) } } : {}),
  } });
  controller = app.controller;
  mounted.add(root);
  try { app.mount(root); } catch { app.dispose(); mounted.delete(root); throw new Error('Production application could not mount.'); }
  void app.controller.authentication.resolveSession();
  let disposed = false;
  return Object.freeze({ controller: app.controller, dispose() { if (disposed) return; disposed = true; controller = null; app.dispose(); mounted.delete(root); } });
}
